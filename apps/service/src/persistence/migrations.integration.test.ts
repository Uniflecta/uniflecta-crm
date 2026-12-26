import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { Pool } from "pg";
import { Type } from "@fastify/type-provider-typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "./database.js";
import type { ServiceConfig } from "../config.js";
import { createOperationContext } from "../security/operation-context.js";
import { DatabaseTenantMembershipResolver } from "../security/tenant-context.js";
import { AuditAppendService, AuditCaptureError, AuditEventRegistry } from "../modules/audit/append.js";
import * as schema from "./schema.js";

const databaseUrl = process.env.MIGRATION_TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const migrationFolder = new URL("../../drizzle/", import.meta.url).pathname;

async function applyMigrations(pool: Pool, startIndex: number, endIndex: number) {
  const migrationJournal = JSON.parse(
    await readFile(new URL("../../drizzle/meta/_journal.json", import.meta.url), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  const migrationCount = migrationJournal.entries.slice(startIndex, endIndex).length;
  const migrations = readMigrationFiles({ migrationsFolder: migrationFolder }).slice(
    startIndex,
    startIndex + migrationCount,
  );
  const migrationClient = await pool.connect();
  try {
    await migrationClient.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await migrationClient.query(`
      CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);
    for (const migration of migrations) {
      for (const statement of migration.sql) {
        if (statement.trim()) await migrationClient.query(statement);
      }
      await migrationClient.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        [migration.hash, migration.folderMillis],
      );
    }
  } finally {
    migrationClient.release();
  }
}

describeIfDatabase("PostgreSQL migrations", () => {
  const databaseName = `m02_migration_test_${randomUUID().replaceAll("-", "")}`;
  let adminPool: Pool;
  let cleanDatabasePool: Pool;
  let upgradeDatabasePool: Pool;

  beforeAll(async () => {
    if (!databaseUrl) return;

    adminPool = new Pool({ connectionString: databaseUrl, max: 1 });
    const isolatedDatabaseUrl = new URL(databaseUrl);
    isolatedDatabaseUrl.pathname = `/${databaseName}`;
    const upgradeDatabaseName = `${databaseName}_upgrade`;
    const upgradeDatabaseUrl = new URL(databaseUrl);
    upgradeDatabaseUrl.pathname = `/${upgradeDatabaseName}`;
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    await adminPool.query(`CREATE DATABASE "${upgradeDatabaseName}"`);
    cleanDatabasePool = new Pool({ connectionString: isolatedDatabaseUrl.toString(), max: 1 });
    upgradeDatabasePool = new Pool({ connectionString: upgradeDatabaseUrl.toString(), max: 1 });

    const database = drizzle(cleanDatabasePool, { schema });
    await migrate(database, { migrationsFolder: migrationFolder });
    const targetDatabase = await upgradeDatabasePool.query(
      "SELECT current_database() AS database_name, to_regclass('public.account_addresses') AS existing_table",
    );
    if (targetDatabase.rows[0].existing_table !== null) {
      throw new Error(`Upgrade database ${targetDatabase.rows[0].database_name} was not empty.`);
    }
      await applyMigrations(upgradeDatabasePool, 0, 2);
    const legacyTenantId = randomUUID();
    const legacyAccountTenantId = randomUUID();
    const legacyContactId = randomUUID();
    const legacyAccountId = randomUUID();
    await upgradeDatabasePool.query(
      "INSERT INTO contacts (id, tenant_id, given_name) VALUES ($1, $2, 'Legacy contact')",
      [legacyContactId, legacyTenantId],
    );
    await upgradeDatabasePool.query(
      "INSERT INTO accounts (id, tenant_id, legal_name) VALUES ($1, $2, 'Legacy account')",
      [legacyAccountId, legacyAccountTenantId],
    );
    const relatedContactId = randomUUID();
    await upgradeDatabasePool.query(
      "INSERT INTO contacts (id, tenant_id, given_name) VALUES ($1, $2, 'Legacy related contact')",
      [relatedContactId, legacyTenantId],
    );
    await upgradeDatabasePool.query(
      "INSERT INTO contact_relationships (tenant_id, source_contact_id, target_contact_id, relationship_type, valid_from) VALUES ($1, $2, $3, 'referral', current_date)",
      [legacyTenantId, legacyContactId, relatedContactId],
    );
    await applyMigrations(upgradeDatabasePool, 2, 14);
    await upgradeDatabasePool.query(
      "INSERT INTO leads (tenant_id, name, linked_contact_id) VALUES ($1, 'Legacy lead', $2)",
      [legacyTenantId, legacyContactId],
    );
    const legacyOpportunityId = randomUUID();
    await upgradeDatabasePool.query(
      "INSERT INTO opportunities (id, tenant_id, name) VALUES ($1, $2, 'Legacy opportunity')",
      [legacyOpportunityId, legacyTenantId],
    );
    await upgradeDatabasePool.query(
      "INSERT INTO opportunity_contacts (tenant_id, opportunity_id, contact_id, role_key) VALUES ($1, $2, $3, 'decision_maker')",
      [legacyTenantId, legacyOpportunityId, legacyContactId],
    );
    const legacyTerritoryId = randomUUID();
    const legacyTeamId = randomUUID();
    const legacyBusinessUnitId = randomUUID();
    await upgradeDatabasePool.query("UPDATE accounts SET territory_id = $1 WHERE id = $2", [legacyTerritoryId, legacyAccountId]);
    await upgradeDatabasePool.query("INSERT INTO teams (id, tenant_id, name) VALUES ($1, $2, 'Legacy team')", [legacyTeamId, legacyTenantId]);
    await upgradeDatabasePool.query("INSERT INTO business_units (id, tenant_id, name) VALUES ($1, $2, 'Legacy business unit')", [legacyBusinessUnitId, legacyTenantId]);
    await applyMigrations(upgradeDatabasePool, 14, 17);
    await applyMigrations(upgradeDatabasePool, 17, 22);
    const migrationTenant = randomUUID();
    const migrationActor = randomUUID();
    const migrationEvent = randomUUID();
    await upgradeDatabasePool.query("INSERT INTO tenants (id, name) VALUES ($1, 'M05 upgrade tenant')", [migrationTenant]);
    await upgradeDatabasePool.query("INSERT INTO actors (id, subject_id) VALUES ($1, $2)", [migrationActor, `m05-upgrade-${migrationActor}`]);
    await upgradeDatabasePool.query("INSERT INTO tenant_memberships (tenant_id, actor_id, status, effective_from) VALUES ($1, $2, 'active', now())", [migrationTenant, migrationActor]);
    await upgradeDatabasePool.query("INSERT INTO security_sessions (actor_id, issuer, expires_at) VALUES ($1, 'https://identity.example.test', now() + interval '1 day')", [migrationActor]);
    await upgradeDatabasePool.query(
      `INSERT INTO audit_events (event_id, schema_version, event_type, category, operation, scope_kind,
        tenant_id, subject_type, subject_id, occurred_at, actor_kind, actor_id, execution_kind,
        source_kind, outcome_status)
       VALUES ($1, 1, 'schema.created', 'configuration', 'created', 'tenant', $2, 'schema', $3,
        now(), 'user', $4, 'interactive', 'admin', 'success')`,
      [migrationEvent, migrationTenant, randomUUID(), migrationActor],
    );
    await applyMigrations(upgradeDatabasePool, 22, 24);
    expect((await upgradeDatabasePool.query("SELECT id FROM security_sessions WHERE actor_id = $1", [migrationActor])).rowCount).toBe(1);
    expect((await upgradeDatabasePool.query("SELECT event_id FROM audit_events WHERE event_id = $1", [migrationEvent])).rowCount).toBe(1);
    expect((await upgradeDatabasePool.query(
      "SELECT definition_metadata FROM schema_field_definitions LIMIT 1",
    )).rowCount).toBe(0);
    expect((await upgradeDatabasePool.query(
      "SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations",
    )).rows[0].count).toBe(25);
    // Existing organization rows and CRM references remain valid; hierarchy
    // fields are additive and the legacy territory is preserved as retired.
    expect((await upgradeDatabasePool.query("SELECT status FROM territories WHERE id = $1 AND tenant_id = $2", [legacyTerritoryId, legacyAccountTenantId])).rows[0]?.status).toBe("retired");
    expect((await upgradeDatabasePool.query("SELECT id FROM teams WHERE id = $1 AND tenant_id = $2", [legacyTeamId, legacyTenantId])).rowCount).toBe(1);
    expect((await upgradeDatabasePool.query("SELECT id FROM business_units WHERE id = $1 AND tenant_id = $2", [legacyBusinessUnitId, legacyTenantId])).rowCount).toBe(1);
  }, 30_000);

  afterAll(async () => {
    try {
      await cleanDatabasePool?.end();
      await upgradeDatabasePool?.end();
    } finally {
      if (adminPool) {
        try {
          await adminPool.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ($1, $2) AND pid <> pg_backend_pid()",
            [databaseName, `${databaseName}_upgrade`],
          );
          await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
          await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}_upgrade"`);
        } finally {
          await adminPool.end();
        }
      }
    }
  });

  it("applies all migrations into an isolated PostgreSQL database", async () => {
    const result = await cleanDatabasePool.query(
      "SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations",
    );
    expect(result.rows[0].count).toBe(25);

    const requiredTables = [
      "tenants",
      "actors",
      "tenant_memberships",
      "audit_events",
      "identity_provider_links",
      "recovery_challenges",
      "local_credentials",
      "authorization_roles",
      "authorization_permissions",
      "authorization_permission_sets",
      "permission_set_permissions",
      "role_permission_sets",
      "membership_role_assignments",
      "role_administration_delegations",
      "authorization_policies",
      "policy_revisions",
      "access_grants",
      "security_sessions",
      "browser_sessions",
      "browser_login_transactions",
      "mfa_factors",
      "mfa_recovery_codes",
      "step_up_grants",
      "service_identities",
      "departments",
      "territories",
      "organization_reporting_relationships",
      "membership_organization_assignments",
      "guest_membership_scopes",
      "team_memberships",
      "contacts",
      "accounts",
      "contact_emails",
      "contact_account_affiliations",
      "contact_relationships",
      "account_relationships",
      "leads",
      "opportunities",
      "opportunity_contacts",
      "sales_pipelines",
      "sales_pipeline_stages",
      "object_definitions",
      "object_definition_revisions",
      "object_records",
      "schema_definitions",
      "schema_definition_revisions",
      "schema_field_identities",
      "schema_field_definitions",
      "schema_field_localizations",
      "schema_field_constraints",
      "schema_field_expression_references",
      "relationship_definitions",
      "relationship_definition_revisions",
      "relationship_revision_targets",
      "object_record_relationships",
    ];
    const tables = await cleanDatabasePool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1",
      ["public"],
    );
    expect(tables.rows.map((row: { table_name: string }) => row.table_name)).toEqual(
      expect.arrayContaining(requiredTables),
    );
  });

  it("upgrades existing contact/account rows from migration 0002", async () => {
    const result = await upgradeDatabasePool.query(
      `SELECT c.tenant_id, t.name
       FROM contacts c
       JOIN tenants t ON t.id = c.tenant_id
       WHERE c.given_name = 'Legacy contact'`,
    );
    expect(result.rowCount).toBe(1);
    expect(result.rows[0].name).toBe(`Migrated tenant ${result.rows[0].tenant_id}`);
    const accountResult = await upgradeDatabasePool.query(
      `SELECT a.tenant_id, t.name
       FROM accounts a
       JOIN tenants t ON t.id = a.tenant_id
       WHERE a.legal_name = 'Legacy account'`,
    );
    expect(accountResult.rowCount).toBe(1);
    expect(accountResult.rows[0].name).toBe(`Migrated tenant ${accountResult.rows[0].tenant_id}`);
    const tenantCount = await upgradeDatabasePool.query(
      "SELECT count(*)::int AS count FROM tenants",
    );
    expect(tenantCount.rows[0].count).toBe(3);
    const preservedLead = await upgradeDatabasePool.query(
      "SELECT count(*)::int AS count FROM leads WHERE name = 'Legacy lead' AND linked_contact_id IS NOT NULL",
    );
    expect(preservedLead.rows[0].count).toBe(1);
    const preservedRelationship = await upgradeDatabasePool.query(
      "SELECT count(*)::int AS count FROM contact_relationships WHERE relationship_type = 'referral'",
    );
    expect(preservedRelationship.rows[0].count).toBe(1);
    const preservedOpportunity = await upgradeDatabasePool.query(
      "SELECT count(*)::int AS count FROM opportunities o JOIN opportunity_contacts oc ON oc.tenant_id = o.tenant_id AND oc.opportunity_id = o.id WHERE o.name = 'Legacy opportunity' AND oc.role_key = 'decision_maker'",
    );
    expect(preservedOpportunity.rows[0].count).toBe(1);
    const migrations = await upgradeDatabasePool.query(
      "SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations",
    );
    expect(migrations.rows[0].count).toBe(25);
  });

  it("enforces tenant-safe, revision-scoped M05 schema identities and immutable published content", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const schemaId = randomUUID();
    const revisionId = randomUUID();
    const fieldId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO tenants (id, name) VALUES ($1, 'M05 tenant'), ($2, 'M05 other tenant')", [tenantId, otherTenantId]);
    await cleanDatabasePool.query("INSERT INTO schema_definitions (id, tenant_id, namespace, schema_key) VALUES ($1, $2, 'crm', 'account')", [schemaId, tenantId]);
    await expect(cleanDatabasePool.query("INSERT INTO schema_definitions (tenant_id, namespace, schema_key) VALUES ($1, 'crm', 'account')", [tenantId])).rejects.toMatchObject({ code: "23505" });
    await expect(cleanDatabasePool.query("UPDATE schema_definitions SET schema_key = 'renamed' WHERE id = $1", [schemaId])).rejects.toMatchObject({ code: "23514" });
    await cleanDatabasePool.query("INSERT INTO schema_definitions (tenant_id, namespace, schema_key) VALUES ($1, 'crm', 'cross_tenant')", [otherTenantId]);
    await cleanDatabasePool.query("INSERT INTO schema_definition_revisions (id, tenant_id, schema_id, revision) VALUES ($1, $2, $3, 1)", [revisionId, tenantId, schemaId]);
    await expect(cleanDatabasePool.query("INSERT INTO schema_definition_revisions (tenant_id, schema_id, revision) VALUES ($1, $2, 1)", [tenantId, schemaId])).rejects.toMatchObject({ code: "23505" });
    await expect(cleanDatabasePool.query("INSERT INTO schema_definition_revisions (tenant_id, schema_id, revision) VALUES ($1, $2, 3)", [tenantId, schemaId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("INSERT INTO schema_definition_revisions (tenant_id, schema_id, revision) VALUES ($1, $2, 0)", [tenantId, schemaId])).rejects.toMatchObject({ code: "23514" });
    await cleanDatabasePool.query("INSERT INTO schema_definition_revisions (tenant_id, schema_id, revision) VALUES ($1, $2, 2)", [tenantId, schemaId]);
    await cleanDatabasePool.query("INSERT INTO schema_field_identities (id, tenant_id, schema_id) VALUES ($1, $2, $3)", [fieldId, tenantId, schemaId]);
    await cleanDatabasePool.query("INSERT INTO schema_field_definitions (tenant_id, schema_id, schema_revision, field_id, field_key, type_key) VALUES ($1, $2, 1, $3, 'display_name', 'text')", [tenantId, schemaId, fieldId]);
    const defaultFieldMetadata = await cleanDatabasePool.query(
      "SELECT definition_metadata FROM schema_field_definitions WHERE tenant_id = $1 AND schema_id = $2 AND schema_revision = 1 AND field_id = $3",
      [tenantId, schemaId, fieldId],
    );
    expect(defaultFieldMetadata.rows[0].definition_metadata).toEqual({});
    await expect(cleanDatabasePool.query(
      "UPDATE schema_field_definitions SET definition_metadata = '[]'::jsonb WHERE tenant_id = $1 AND schema_id = $2 AND schema_revision = 1 AND field_id = $3",
      [tenantId, schemaId, fieldId],
    )).rejects.toMatchObject({ code: "23514" });
    await cleanDatabasePool.query(
      "UPDATE schema_field_definitions SET definition_metadata = '{\"required\":true,\"nullable\":false,\"readOnly\":false,\"writeOnce\":false,\"hiddenByDefault\":false,\"deprecated\":false,\"protected\":false}'::jsonb WHERE tenant_id = $1 AND schema_id = $2 AND schema_revision = 1 AND field_id = $3",
      [tenantId, schemaId, fieldId],
    );
    await cleanDatabasePool.query("INSERT INTO schema_field_localizations (tenant_id, schema_id, schema_revision, field_id, locale, label) VALUES ($1, $2, 1, $3, 'en', 'Display name')", [tenantId, schemaId, fieldId]);
    await cleanDatabasePool.query("INSERT INTO schema_field_constraints (tenant_id, schema_id, schema_revision, field_id, constraint_key, constraint_kind, configuration) VALUES ($1, $2, 1, $3, 'required', 'required', '{\"enabled\":true}')", [tenantId, schemaId, fieldId]);
    await cleanDatabasePool.query("INSERT INTO schema_field_expression_references (tenant_id, schema_id, schema_revision, field_id, expression_id, expression_revision, reference_role) VALUES ($1, $2, 1, $3, $4, 1, 'calculation')", [tenantId, schemaId, fieldId, randomUUID()]);
    await expect(cleanDatabasePool.query("INSERT INTO schema_field_definitions (tenant_id, schema_id, schema_revision, field_id, field_key, type_key) VALUES ($1, $2, 1, $3, 'cross_tenant_field', 'text')", [otherTenantId, schemaId, fieldId])).rejects.toMatchObject({ code: "23503" });
    await expect(cleanDatabasePool.query("INSERT INTO schema_field_definitions (tenant_id, schema_id, schema_revision, field_id, field_key, type_key) VALUES ($1, $2, 1, $3, 'orphan', 'text')", [tenantId, schemaId, randomUUID()])).rejects.toMatchObject({ code: "23503" });
    await expect(cleanDatabasePool.query("INSERT INTO schema_field_localizations (tenant_id, schema_id, schema_revision, field_id, locale, label) VALUES ($1, $2, 1, $3, 'en', 'Duplicate')", [tenantId, schemaId, fieldId])).rejects.toMatchObject({ code: "23505" });

    await cleanDatabasePool.query("UPDATE schema_definition_revisions SET lifecycle_status = 'published', published_at = now() WHERE id = $1", [revisionId]);
    await expect(cleanDatabasePool.query("UPDATE schema_definition_revisions SET metadata = '{\"changed\":true}' WHERE id = $1", [revisionId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("DELETE FROM schema_definition_revisions WHERE id = $1", [revisionId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("INSERT INTO schema_field_definitions (tenant_id, schema_id, schema_revision, field_id, field_key, type_key) VALUES ($1, $2, 1, $3, 'late_field', 'text')", [tenantId, schemaId, randomUUID()])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("UPDATE schema_field_definitions SET field_key = 'changed' WHERE tenant_id = $1 AND schema_id = $2 AND schema_revision = 1 AND field_id = $3", [tenantId, schemaId, fieldId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("DELETE FROM schema_definitions WHERE id = $1", [schemaId])).rejects.toMatchObject({ code: "23503" });
    await expect(cleanDatabasePool.query("DELETE FROM schema_field_identities WHERE id = $1", [fieldId])).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces tenant-safe, acyclic organization hierarchies and effective periods", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO tenants (id, name) VALUES ($1, 'Org tenant'), ($2, 'Other tenant')", [tenantId, otherTenantId]);
    const rootId = randomUUID();
    const childId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO departments (id, tenant_id, name) VALUES ($1, $2, 'Root')", [rootId, tenantId]);
    await cleanDatabasePool.query("INSERT INTO departments (id, tenant_id, name, parent_department_id) VALUES ($1, $2, 'Child', $3)", [childId, tenantId, rootId]);
    await expect(cleanDatabasePool.query("UPDATE departments SET status = 'retired' WHERE id = $1", [rootId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("UPDATE departments SET parent_department_id = $1 WHERE id = $2", [childId, rootId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("INSERT INTO departments (tenant_id, name, parent_department_id) VALUES ($1, 'Cross tenant child', $2)", [otherTenantId, rootId])).rejects.toMatchObject({ code: "23503" });
    await expect(cleanDatabasePool.query("INSERT INTO territories (tenant_id, name, effective_from, effective_until) VALUES ($1, 'Bad period', now(), now())", [tenantId])).rejects.toMatchObject({ code: "23514" });
    const teamRoot = randomUUID();
    await cleanDatabasePool.query("INSERT INTO teams (id, tenant_id, name) VALUES ($1, $2, 'Team root')", [teamRoot, tenantId]);
    await expect(cleanDatabasePool.query("UPDATE teams SET parent_team_id = $1 WHERE id = $2", [teamRoot, teamRoot])).rejects.toMatchObject({ code: "23514" });

    const actorOne = randomUUID();
    const actorTwo = randomUUID();
    const membershipOne = randomUUID();
    const membershipTwo = randomUUID();
    await cleanDatabasePool.query("INSERT INTO actors (id, subject_id) VALUES ($1, $2), ($3, $4)", [actorOne, `org-${actorOne}`, actorTwo, `org-${actorTwo}`]);
    await cleanDatabasePool.query("INSERT INTO tenant_memberships (id, tenant_id, actor_id, status, effective_from) VALUES ($1, $2, $3, 'active', '2025-01-01Z'), ($4, $2, $5, 'active', '2025-01-01Z')", [membershipOne, tenantId, actorOne, membershipTwo, actorTwo]);
    await cleanDatabasePool.query("INSERT INTO organization_reporting_relationships (tenant_id, manager_membership_id, manager_actor_id, report_membership_id, report_actor_id, effective_from) VALUES ($1, $2, $3, $4, $5, now())", [tenantId, membershipOne, actorOne, membershipTwo, actorTwo]);
    await expect(cleanDatabasePool.query("INSERT INTO organization_reporting_relationships (tenant_id, manager_membership_id, manager_actor_id, report_membership_id, report_actor_id, effective_from) VALUES ($1, $2, $3, $4, $5, now())", [tenantId, membershipTwo, actorTwo, membershipOne, actorOne])).rejects.toMatchObject({ code: "23514" });

    const assignmentTeam = randomUUID();
    await cleanDatabasePool.query("INSERT INTO teams (id, tenant_id, name) VALUES ($1, $2, 'Assigned team')", [assignmentTeam, tenantId]);
    await cleanDatabasePool.query("INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'team', $3, '2026-01-01Z', '2026-02-01Z', $4)", [tenantId, membershipOne, assignmentTeam, actorOne]);
    await expect(cleanDatabasePool.query("INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'team', $3, '2026-01-15Z', '2026-03-01Z', $4)", [tenantId, membershipOne, assignmentTeam, actorOne])).rejects.toMatchObject({ code: "23P01" });
    await cleanDatabasePool.query("INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, created_by_actor_id) VALUES ($1, $2, 'team', $3, '2026-03-01Z', $4)", [tenantId, membershipOne, assignmentTeam, actorOne]);
    await expect(cleanDatabasePool.query("INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, created_by_actor_id) VALUES ($1, $2, 'team', $3, now(), $4)", [tenantId, membershipOne, randomUUID(), actorOne])).rejects.toMatchObject({ code: "23503" });

    const guestActor = randomUUID();
    const guestMembership = randomUUID();
    await cleanDatabasePool.query("INSERT INTO actors (id, subject_id) VALUES ($1, $2)", [guestActor, `guest-${guestActor}`]);
    await cleanDatabasePool.query("INSERT INTO tenant_memberships (id, tenant_id, actor_id, status, membership_type, effective_from, guest_expires_at) VALUES ($1, $2, $3, 'active', 'guest', '2025-01-01Z', '2027-01-01Z')", [guestMembership, tenantId, guestActor]);
    await cleanDatabasePool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'account', 'read', '2026-01-01Z', '2026-12-31Z', $3)", [tenantId, guestMembership, actorOne]);
    await cleanDatabasePool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'account', 'read', '2026-12-31Z', '2027-01-01Z', $3)", [tenantId, guestMembership, actorOne]);
    await expect(cleanDatabasePool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'account', 'read', '2026-12-30Z', '2027-01-01Z', $3)", [tenantId, guestMembership, actorOne])).rejects.toMatchObject({ code: "23P01" });
    await expect(cleanDatabasePool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, created_by_actor_id) VALUES ($1, $2, 'contact', 'read', '2026-01-01Z', $3)", [tenantId, membershipOne, actorOne])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'contact', 'read', '2026-12-31Z', '2027-01-02Z', $3)", [tenantId, guestMembership, actorOne])).rejects.toMatchObject({ code: "23514" });

    const membershipWriteTeam = randomUUID();
    await cleanDatabasePool.query("INSERT INTO teams (id, tenant_id, name) VALUES ($1, $2, 'Concurrent assignment target')", [membershipWriteTeam, tenantId]);
    const isolatedUrl = new URL(databaseUrl!);
    isolatedUrl.pathname = `/${databaseName}`;
    const membershipPool = new Pool({ connectionString: isolatedUrl.toString(), max: 2 });
    let assignmentResults: PromiseSettledResult<unknown>[];
    let scopeResults: PromiseSettledResult<unknown>[];
    try {
      assignmentResults = await Promise.allSettled([
        membershipPool.query("INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'team', $3, '2026-04-01Z', '2026-06-01Z', $4)", [tenantId, membershipOne, membershipWriteTeam, actorOne]),
        membershipPool.query("INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'team', $3, '2026-05-01Z', '2026-07-01Z', $4)", [tenantId, membershipOne, membershipWriteTeam, actorOne]),
      ]);
      scopeResults = await Promise.allSettled([
        membershipPool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'account', 'write', '2026-04-01Z', '2026-06-01Z', $3)", [tenantId, guestMembership, actorOne]),
        membershipPool.query("INSERT INTO guest_membership_scopes (tenant_id, membership_id, resource_type, action, effective_from, effective_until, created_by_actor_id) VALUES ($1, $2, 'account', 'write', '2026-05-01Z', '2026-07-01Z', $3)", [tenantId, guestMembership, actorOne]),
      ]);
    } finally {
      await membershipPool.end();
    }
    for (const results of [assignmentResults, scopeResults]) {
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      expect(rejected?.reason).toMatchObject({ code: "23P01" });
    }

    const concurrentOne = randomUUID();
    const concurrentTwo = randomUUID();
    await cleanDatabasePool.query("INSERT INTO departments (id, tenant_id, name) VALUES ($1, $2, 'Concurrent one'), ($3, $2, 'Concurrent two')", [concurrentOne, tenantId, concurrentTwo]);
    const concurrentPool = new Pool({ connectionString: isolatedUrl.toString(), max: 2 });
    let concurrentResults: PromiseSettledResult<unknown>[];
    try {
      concurrentResults = await Promise.allSettled([
        concurrentPool.query("UPDATE departments SET parent_department_id = $1 WHERE id = $2", [concurrentTwo, concurrentOne]),
        concurrentPool.query("UPDATE departments SET parent_department_id = $1 WHERE id = $2", [concurrentOne, concurrentTwo]),
      ]);
    } finally {
      await concurrentPool.end();
    }
    expect(concurrentResults.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(concurrentResults.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("enforces exact, bounded, tenant-safe sharing grants with immutable delegation attribution", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const grantorActorId = randomUUID();
    const recipientActorId = randomUUID();
    const performerActorId = randomUUID();
    const grantorMembershipId = randomUUID();
    const recipientMembershipId = randomUUID();
    const performerMembershipId = randomUUID();
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await cleanDatabasePool.query("INSERT INTO tenants (id, name) VALUES ($1, 'Grant tenant'), ($2, 'Other grant tenant')", [tenantId, otherTenantId]);
    await cleanDatabasePool.query("INSERT INTO actors (id, subject_id) VALUES ($1, $2), ($3, $4), ($5, $6)", [grantorActorId, `grantor-${grantorActorId}`, recipientActorId, `recipient-${recipientActorId}`, performerActorId, `performer-${performerActorId}`]);
    await cleanDatabasePool.query("INSERT INTO tenant_memberships (id, tenant_id, actor_id, status, effective_from) VALUES ($1, $2, $3, 'active', now() - interval '1 day'), ($4, $2, $5, 'active', now() - interval '1 day'), ($6, $2, $7, 'active', now() - interval '1 day')", [grantorMembershipId, tenantId, grantorActorId, recipientMembershipId, recipientActorId, performerMembershipId, performerActorId]);
    const insertGrant = (overrides: { resourceId?: string | null; effectiveUntil?: string | null; grantedBy?: string | null; performer?: string | null; tenant?: string } = {}) =>
      cleanDatabasePool.query("INSERT INTO access_grants (tenant_id, membership_id, resource_type, resource_id, action, effective_from, effective_until, granted_by_actor_id, performed_by_actor_id) VALUES ($1, $2, 'contact', $3, 'contacts:read', now(), $4, $5, $6)",
        [overrides.tenant ?? tenantId, recipientMembershipId, overrides.resourceId === undefined ? "contact-1" : overrides.resourceId, overrides.effectiveUntil === undefined ? tomorrow : overrides.effectiveUntil, overrides.grantedBy === undefined ? grantorActorId : overrides.grantedBy, overrides.performer === undefined ? grantorActorId : overrides.performer]);
    await expect(insertGrant({ resourceId: null })).rejects.toMatchObject({ code: "23514" });
    await expect(insertGrant({ effectiveUntil: null })).rejects.toMatchObject({ code: "23514" });
    await expect(insertGrant({ effectiveUntil: "2027-04-01T00:00:00Z" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertGrant({ tenant: otherTenantId })).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|23514)$/) });
    await expect(insertGrant({ performer: performerActorId })).rejects.toMatchObject({ code: "23514" });
    const roleDelegationId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO role_administration_delegations (id, tenant_id, delegator_actor_id, delegate_membership_id, scope_type, capabilities, effective_from, effective_until) VALUES ($1, $2, $3, $4, 'tenant', ARRAY['access_grant.create', 'access_grant.revoke'], now(), now() + interval '2 days')", [roleDelegationId, tenantId, grantorActorId, recipientMembershipId]);
    const delegatedGrantId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO access_grants (id, tenant_id, membership_id, resource_type, resource_id, action, effective_from, effective_until, granted_by_actor_id, performed_by_actor_id, delegation_id) VALUES ($1, $2, $3, 'contact', 'contact-2', 'contacts:read', now(), $4, $5, $6, $7)", [delegatedGrantId, tenantId, recipientMembershipId, tomorrow, grantorActorId, recipientActorId, roleDelegationId]);
    await expect(cleanDatabasePool.query("UPDATE access_grants SET granted_by_actor_id = $1 WHERE id = $2", [recipientActorId, delegatedGrantId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("UPDATE access_grants SET resource_id = 'rewritten' WHERE id = $1", [delegatedGrantId])).rejects.toMatchObject({ code: "23514" });
    await cleanDatabasePool.query("UPDATE access_grants SET status = 'revoked', effective_until = now(), version = version + 1 WHERE id = $1", [delegatedGrantId]);
    await expect(cleanDatabasePool.query("UPDATE access_grants SET status = 'active' WHERE id = $1", [delegatedGrantId])).rejects.toMatchObject({ code: "23514" });
    await expect(cleanDatabasePool.query("INSERT INTO access_grants (tenant_id, membership_id, resource_type, resource_id, action, effective_from, effective_until, granted_by_actor_id, performed_by_actor_id, delegation_id) VALUES ($1, $2, 'contact', 'cross', 'contacts:read', now(), now() + interval '1 day', $3, $4, $5)", [tenantId, recipientMembershipId, grantorActorId, performerActorId, randomUUID()])).rejects.toMatchObject({ code: "23514" });
  });

  it("resolves only the selected active, effective tenant membership for a verified identity", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const actorId = randomUUID();
    const expiredActorId = randomUUID();
    const futureActorId = randomUUID();
    const resolver = new DatabaseTenantMembershipResolver({
      orm: drizzle(cleanDatabasePool, { schema }),
    });
    const identity = {
      contractVersion: "m09.v1" as const,
      issuer: "https://identity.example.test",
      subjectId: `resolver-${randomUUID()}`,
    };

    await cleanDatabasePool.query(
      "INSERT INTO tenants (id, name) VALUES ($1, 'Resolver tenant'), ($2, 'Other resolver tenant')",
      [tenantId, otherTenantId],
    );
    await cleanDatabasePool.query(
      "INSERT INTO actors (id, subject_id) VALUES ($1, 'active'), ($2, 'expired'), ($3, 'future')",
      [actorId, expiredActorId, futureActorId],
    );
    await cleanDatabasePool.query(
      `INSERT INTO identity_provider_links (actor_id, issuer, subject, status)
       VALUES ($1, $2, $3, 'active'), ($4, $2, $5, 'active'), ($6, $2, $7, 'active')`,
      [actorId, identity.issuer, identity.subjectId, expiredActorId, `${identity.subjectId}-expired`, futureActorId, `${identity.subjectId}-future`],
    );
    await cleanDatabasePool.query(
      `INSERT INTO tenant_memberships (tenant_id, actor_id, status, effective_from, effective_until)
       VALUES ($1, $2, 'active', now() - interval '1 day', NULL),
              ($3, $2, 'active', now() - interval '1 day', NULL),
              ($1, $4, 'active', now() - interval '2 days', now() - interval '1 day'),
              ($1, $5, 'active', now() + interval '1 day', NULL)`,
      [tenantId, actorId, otherTenantId, expiredActorId, futureActorId],
    );

    const selected = await resolver.resolveMembership(identity, tenantId);
    expect(selected).toMatchObject({
      contractVersion: "m09.v1",
      issuer: identity.issuer,
      subjectId: identity.subjectId,
      actorId,
      tenantId,
      membershipVersion: 1,
    });
    expect(Object.isFrozen(selected)).toBe(false); // The request boundary creates the frozen public context.
    await expect(resolver.resolveMembership(identity, otherTenantId)).resolves.toMatchObject({
      actorId,
      tenantId: otherTenantId,
    });
    await expect(resolver.resolveMembership({ ...identity, subjectId: `${identity.subjectId}-expired` }, tenantId))
      .resolves.toBeNull();
    await expect(resolver.resolveMembership({ ...identity, subjectId: `${identity.subjectId}-future` }, tenantId))
      .resolves.toBeNull();

    await cleanDatabasePool.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [tenantId]);
    await expect(resolver.resolveMembership(identity, tenantId)).resolves.toBeNull();
  });

  it("enforces M04 exact revision pins, tenant-safe relationship targets, and restrictive deletion", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const objectId = randomUUID();
    const otherObjectId = randomUUID();
    const definitionRevisionId = randomUUID();
    const relationshipId = randomUUID();
    const relationshipRevisionId = randomUUID();
    const sourceRecordId = randomUUID();
    const targetRecordId = randomUUID();
    const schemaId = randomUUID();
    const otherSchemaId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO tenants (id, name) VALUES ($1, 'M04 tenant'), ($2, 'Other tenant')", [tenantId, otherTenantId]);
    await cleanDatabasePool.query(
      `INSERT INTO object_definitions (id, tenant_id, namespace, object_key) VALUES
       ($1, $2, 'core', 'person'), ($3, $2, 'core', 'company'), ($4, $5, 'core', 'foreign_object')`,
      [objectId, tenantId, otherObjectId, randomUUID(), otherTenantId],
    );
    await cleanDatabasePool.query(
      `INSERT INTO object_definition_revisions
        (id, tenant_id, object_id, revision, display_name, singular_label, plural_label, schema_id, schema_revision)
       VALUES ($1, $2, $3, 1, 'Person', 'Person', 'People', $4, 1),
              ($5, $2, $6, 1, 'Company', 'Company', 'Companies', $7, 1)`,
      [definitionRevisionId, tenantId, objectId, schemaId, randomUUID(), otherObjectId, otherSchemaId],
    );
    await cleanDatabasePool.query(
      `INSERT INTO object_records (id, tenant_id, object_id, object_revision_id, schema_id, schema_revision, payload)
       VALUES ($1, $2, $3, $4, $5, 1, '{"field-stable-id":"ok"}'::jsonb),
              ($6, $2, $7, $8, $9, 1, '{}'::jsonb)`,
      [sourceRecordId, tenantId, objectId, definitionRevisionId, schemaId, targetRecordId, otherObjectId, (await cleanDatabasePool.query("SELECT id FROM object_definition_revisions WHERE tenant_id = $1 AND object_id = $2", [tenantId, otherObjectId])).rows[0].id, otherSchemaId],
    );
    await expect(cleanDatabasePool.query(
      "INSERT INTO object_records (tenant_id, object_id, object_revision_id, schema_id, schema_revision) VALUES ($1, $2, $3, $4, 2)",
      [tenantId, objectId, definitionRevisionId, schemaId],
    )).rejects.toMatchObject({ code: "23503" });

    await cleanDatabasePool.query(
      `INSERT INTO relationship_definitions (id, tenant_id, namespace, relationship_key) VALUES ($1, $2, 'core', 'person_company')`,
      [relationshipId, tenantId],
    );
    await cleanDatabasePool.query(
      `INSERT INTO relationship_definition_revisions (id, tenant_id, relationship_id, revision, cardinality, label)
       VALUES ($1, $2, $3, 1, 'many_to_many', 'Person company')`,
      [relationshipRevisionId, tenantId, relationshipId],
    );
    await cleanDatabasePool.query(
      `INSERT INTO relationship_revision_targets (tenant_id, relationship_id, relationship_revision_id, source_object_id, target_object_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, relationshipId, relationshipRevisionId, objectId, otherObjectId],
    );
    const linkId = randomUUID();
    await cleanDatabasePool.query(
      `INSERT INTO object_record_relationships (id, tenant_id, relationship_id, relationship_revision_id, source_object_id, source_record_id, target_object_id, target_record_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [linkId, tenantId, relationshipId, relationshipRevisionId, objectId, sourceRecordId, otherObjectId, targetRecordId],
    );
    await expect(cleanDatabasePool.query(
      `INSERT INTO object_record_relationships (tenant_id, relationship_id, relationship_revision_id, source_object_id, source_record_id, target_object_id, target_record_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [otherTenantId, relationshipId, relationshipRevisionId, objectId, sourceRecordId, otherObjectId, targetRecordId],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(cleanDatabasePool.query(
      `INSERT INTO object_record_relationships (tenant_id, relationship_id, relationship_revision_id, source_object_id, source_record_id, target_object_id, target_record_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tenantId, relationshipId, relationshipRevisionId, objectId, sourceRecordId, objectId, targetRecordId],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(cleanDatabasePool.query("DELETE FROM object_records WHERE tenant_id = $1 AND id = $2", [tenantId, sourceRecordId]))
      .rejects.toMatchObject({ code: "23503" });
    const retainedLink = await cleanDatabasePool.query("SELECT id FROM object_record_relationships WHERE tenant_id = $1 AND id = $2", [tenantId, linkId]);
    expect(retainedLink.rowCount).toBe(1);
  });

  it("enforces tenant-scoped local username uniqueness and composite membership references", async () => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const otherActorId = randomUUID();
    await cleanDatabasePool.query("INSERT INTO tenants (id, name, local_authentication_enabled) VALUES ($1, 'Local auth tenant', true)", [tenantId]);
    await cleanDatabasePool.query("INSERT INTO actors (id, subject_id) VALUES ($1, 'local-actor'), ($2, 'other-actor')", [actorId, otherActorId]);
    await cleanDatabasePool.query("INSERT INTO tenant_memberships (tenant_id, actor_id) VALUES ($1, $2), ($1, $3)", [tenantId, actorId, otherActorId]);
    await cleanDatabasePool.query(
      "INSERT INTO local_credentials (tenant_id, actor_id, username, normalized_username, password_hash) VALUES ($1, $2, 'Alice', 'alice', '$argon2id$test')",
      [tenantId, actorId],
    );
    await expect(cleanDatabasePool.query(
      "INSERT INTO local_credentials (tenant_id, actor_id, username, normalized_username, password_hash) VALUES ($1, $2, 'ALICE', 'alice', '$argon2id$test')",
      [tenantId, otherActorId],
    )).rejects.toMatchObject({ code: "23505" });
    await expect(cleanDatabasePool.query(
      "INSERT INTO local_credentials (tenant_id, actor_id, username, normalized_username, password_hash) VALUES ($1, $2, 'Alice', 'alice', '$argon2id$test')",
      [randomUUID(), actorId],
    )).rejects.toMatchObject({ code: "23503" });
    const tenant = await cleanDatabasePool.query("SELECT local_authentication_enabled FROM tenants WHERE id = $1", [tenantId]);
    expect(tenant.rows[0].local_authentication_enabled).toBe(true);
  });

  it("commits and rolls back service transactions, including nested savepoints", async () => {
    const isolatedDatabaseUrl = new URL(databaseUrl!);
    isolatedDatabaseUrl.pathname = `/${databaseName}`;
    const config: ServiceConfig = {
      environment: "test",
      databaseUrl: isolatedDatabaseUrl.toString(),
      host: "127.0.0.1",
      port: 3001,
      poolMax: 1,
      connectionTimeoutMs: 5_000,
      healthCheckTimeoutMs: 2_000,
      shutdownTimeoutMs: 10_000,
      statementTimeoutMs: 30_000,
      lockTimeoutMs: 5_000,
      trustedProxyRanges: [],
      allowTestIdentityHeader: false,
      localAuthenticationEnabled: false,
      localAuthenticationMinimumPasswordLength: 15,
      browserSignInEnabled: false,
      oidc: null,
    };
    const database = createDatabase(config);
    const context = createOperationContext("transaction-integration-test");
    const tenantId = randomUUID();
    const committedTenantId = randomUUID();

    try {
      await database.transaction(context, async (transaction, operationContext) => {
        expect(operationContext).toBe(context);
        await transaction.insert(schema.tenants).values({ id: committedTenantId, name: "Committed" });
      });
      await expect(
        database.transaction(context, async (transaction) =>
          transaction.select({ id: schema.tenants.id }).from(schema.tenants)
            .where(eq(schema.tenants.id, committedTenantId)),
        ),
      ).resolves.toEqual([{ id: committedTenantId }]);

      await expect(
        database.transaction(context, async (transaction) => {
          await transaction.insert(schema.tenants).values({ id: tenantId, name: "Rolled back" });
          throw new Error("force rollback");
        }),
      ).rejects.toThrow("force rollback");
      await expect(
        database.transaction(context, async (transaction) =>
          transaction.select({ id: schema.tenants.id }).from(schema.tenants)
            .where(eq(schema.tenants.id, tenantId)),
        ),
      ).resolves.toEqual([]);

      // With a one-client pool this later transaction would block if a rejected
      // transaction failed to release its checked-out client.
      const nestedTenantId = randomUUID();
      await database.transaction(context, async (transaction) => {
        await transaction.insert(schema.tenants).values({ id: tenantId, name: "Outer" });
        await expect(
          transaction.transaction(async (savepoint) => {
            await savepoint.insert(schema.tenants).values({ id: nestedTenantId, name: "Nested" });
            throw new Error("rollback savepoint");
          }),
        ).rejects.toThrow("rollback savepoint");
        await transaction.update(schema.tenants)
          .set({ name: "Outer committed" })
          .where(eq(schema.tenants.id, tenantId));
      });
      const nestedResults = await database.transaction(context, (transaction) =>
        transaction.select({ id: schema.tenants.id, name: schema.tenants.name })
          .from(schema.tenants)
          .where(inArray(schema.tenants.id, [tenantId, nestedTenantId])),
      );
      expect(nestedResults).toEqual([{ id: tenantId, name: "Outer committed" }]);

      await database.transaction(context, async (transaction) => {
        const timeoutResult = await transaction.execute(
          sql`select current_setting('statement_timeout') as statement_timeout, current_setting('lock_timeout') as lock_timeout`,
        );
        expect(timeoutResult.rows[0]).toMatchObject({
          statement_timeout: "30s",
          lock_timeout: "5s",
        });
      });
    } finally {
      await database.close();
    }
  });

  it("commits audit evidence with its mutation and rolls both back on append failure", async () => {
    const isolatedDatabaseUrl = new URL(databaseUrl!);
    isolatedDatabaseUrl.pathname = `/${databaseName}`;
    const config: ServiceConfig = {
      environment: "test",
      databaseUrl: isolatedDatabaseUrl.toString(),
      host: "127.0.0.1",
      port: 3001,
      poolMax: 1,
      connectionTimeoutMs: 5_000,
      healthCheckTimeoutMs: 2_000,
      shutdownTimeoutMs: 10_000,
      statementTimeoutMs: 30_000,
      lockTimeoutMs: 5_000,
      trustedProxyRanges: [],
      allowTestIdentityHeader: false,
      localAuthenticationEnabled: false,
      localAuthenticationMinimumPasswordLength: 15,
      browserSignInEnabled: false,
      oidc: null,
    };
    const database = createDatabase(config);
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const committedMutationId = randomUUID();
    const rolledBackMutationId = randomUUID();
    const eventId = randomUUID();
    const rolledBackEventId = randomUUID();
    const context = createOperationContext("audit-append-integration-test", {
      contractVersion: "m09.v1",
      issuer: "integration-test-issuer",
      subjectId: "integration-test-subject",
      actorId,
      tenantId,
      membershipId: randomUUID(),
    });
    const append = new AuditAppendService(new AuditEventRegistry([{
      eventType: "test.recorded",
      category: "record",
      operation: "created",
      subjectType: "test_record",
      sourceKind: "api",
      detailsSchema: Type.Object({}, { additionalProperties: false }),
    }]));
    const createDraft = (subjectId: string) => ({
      eventType: "test.recorded",
      eventId,
      occurredAt: "2020-01-02T03:04:05.000Z",
      subjectId,
      outcomeStatus: "success" as const,
      details: {},
    });

    try {
      await database.transaction(context, async (transaction) => {
        await transaction.insert(schema.tenants).values({ id: tenantId, name: "Audit test scope" });
        await transaction.insert(schema.contacts).values({
          id: committedMutationId,
          tenantId,
          givenName: "Commit together",
        });
        await append.append(transaction, context, createDraft(committedMutationId));
      });

      const committedRows = await database.transaction(context, async (transaction) => {
        const [contact] = await transaction.select({ id: schema.contacts.id })
          .from(schema.contacts).where(eq(schema.contacts.id, committedMutationId));
        const [event] = await transaction.select({
          eventId: schema.auditEvents.eventId,
          recordedAt: schema.auditEvents.recordedAt,
          occurredAt: schema.auditEvents.occurredAt,
          tenantId: schema.auditEvents.tenantId,
          actorId: schema.auditEvents.actorId,
        }).from(schema.auditEvents).where(eq(schema.auditEvents.eventId, eventId));
        return { contact, event };
      });
      expect(committedRows.contact).toEqual({ id: committedMutationId });
      expect(committedRows.event).toMatchObject({ eventId, tenantId, actorId });
      expect(committedRows.event.recordedAt).toBeInstanceOf(Date);
      expect(committedRows.event.occurredAt.toISOString()).toBe("2020-01-02T03:04:05.000Z");
      expect(committedRows.event.recordedAt.getTime()).toBeGreaterThan(
        committedRows.event.occurredAt.getTime(),
      );

      await expect(database.transaction(context, async (transaction) => {
        await transaction.insert(schema.contacts).values({
          id: rolledBackMutationId,
          tenantId,
          givenName: "Rollback together",
        });
        await append.append(transaction, context, {
          ...createDraft(rolledBackMutationId),
          eventId: rolledBackEventId,
        });
        throw new Error("force test transaction rollback");
      })).rejects.toThrow("force test transaction rollback");

      const rolledBackRows = await database.transaction(context, async (transaction) => {
        const contacts = await transaction.select({ id: schema.contacts.id })
          .from(schema.contacts).where(eq(schema.contacts.id, rolledBackMutationId));
        const [committedEvent] = await transaction.select({ eventId: schema.auditEvents.eventId })
          .from(schema.auditEvents).where(eq(schema.auditEvents.eventId, eventId));
        const [rolledBackEventRow] = await transaction.select({ eventId: schema.auditEvents.eventId })
          .from(schema.auditEvents).where(eq(schema.auditEvents.eventId, rolledBackEventId));
        return { contacts, committedEvent, rolledBackEventRow };
      });
      expect(rolledBackRows.contacts).toEqual([]);
      expect(rolledBackRows.committedEvent).toEqual({ eventId });
      expect(rolledBackRows.rolledBackEventRow).toBeUndefined();
    } finally {
      await database.close();
    }
  });

  it("enforces tenant boundaries, active primary uniqueness, and relationship constraints", async () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const actorA = randomUUID();
    const actorB = randomUUID();
    const contactA = randomUUID();
    const contactB = randomUUID();
    const accountA = randomUUID();

    const connection = await cleanDatabasePool.connect();
    await connection.query("BEGIN");
    try {
      const expectConstraintError = async (
        code: string,
        query: string,
        parameters: readonly unknown[],
      ) => {
        await connection.query("SAVEPOINT expected_constraint_error");
        try {
          await connection.query(query, [...parameters]);
          throw new Error(`Expected PostgreSQL constraint error ${code}.`);
        } catch (error) {
          await connection.query("ROLLBACK TO SAVEPOINT expected_constraint_error");
          expect(error).toMatchObject({ code });
        }
        await connection.query("RELEASE SAVEPOINT expected_constraint_error");
      };

      await connection.query(
        "INSERT INTO tenants (id, name) VALUES ($1, 'tenant A'), ($2, 'tenant B')",
        [tenantA, tenantB],
      );
      await connection.query(
        "INSERT INTO actors (id, subject_id) VALUES ($1, 'actor A'), ($2, 'actor B'), ($3, 'actor C')",
        [actorA, actorB, randomUUID()],
      );
      const delegateActor = (await connection.query("SELECT id FROM actors WHERE subject_id = 'actor C'")).rows[0].id as string;
      await connection.query(
        "INSERT INTO tenant_memberships (tenant_id, actor_id) VALUES ($1, $2), ($1, $4), ($3, $5)",
        [tenantA, actorA, tenantB, delegateActor, actorB],
      );
      const membershipA = (await connection.query(
        "SELECT id FROM tenant_memberships WHERE tenant_id = $1 AND actor_id = $2",
        [tenantA, actorA],
      )).rows[0].id as string;
      const membershipB = (await connection.query(
        "SELECT id FROM tenant_memberships WHERE tenant_id = $1 AND actor_id = $2",
        [tenantA, delegateActor],
      )).rows[0].id as string;
      await connection.query(
        "INSERT INTO contacts (id, tenant_id, given_name) VALUES ($1, $2, 'A'), ($3, $4, 'B')",
        [contactA, tenantA, contactB, tenantB],
      );
      const additionalContact = randomUUID();
      await connection.query(
        "INSERT INTO contacts (id, tenant_id, given_name) VALUES ($1, $2, 'Additional')",
        [additionalContact, tenantA],
      );
      await connection.query(
        "INSERT INTO accounts (id, tenant_id, legal_name) VALUES ($1, $2, 'Account A')",
        [accountA, tenantA],
      );
      const pipelineId = randomUUID();
      const stageId = randomUUID();
      const opportunityId = randomUUID();
      await connection.query(
        "INSERT INTO sales_pipelines (id, tenant_id, pipeline_key, name) VALUES ($1, $2, 'direct', 'Direct sales')",
        [pipelineId, tenantA],
      );
      await connection.query(
        `INSERT INTO sales_pipeline_stages (id, tenant_id, pipeline_id, stage_key, name, position, default_probability)
         VALUES ($1, $2, $3, 'discovery', 'Discovery', 0, 25)`,
        [stageId, tenantA, pipelineId],
      );
      await connection.query(
        `INSERT INTO leads (tenant_id, name, owner_id, linked_contact_id, linked_account_id, expected_value, currency_code)
         VALUES ($1, 'Qualified prospect', $2, $3, $4, 1250.50, 'EUR')`,
        [tenantA, actorA, contactA, accountA],
      );
      await connection.query(
        `INSERT INTO opportunities (
           id, tenant_id, name, owner_id, account_id, primary_contact_id,
           pipeline_id, stage_id, expected_value, currency_code, probability
         ) VALUES ($1, $2, 'Initial opportunity', $3, $4, $5, $6, $7, 2500, 'USD', 35)`,
        [opportunityId, tenantA, actorA, accountA, contactA, pipelineId, stageId],
      );
      await connection.query(
        "INSERT INTO opportunity_contacts (tenant_id, opportunity_id, contact_id, role_key) VALUES ($1, $2, $3, 'decision_maker')",
        [tenantA, opportunityId, contactA],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO leads (tenant_id, name, linked_contact_id) VALUES ($1, 'Cross-tenant lead', $2)",
        [tenantB, contactA],
      );
      await expectConstraintError(
        "23503",
        `INSERT INTO opportunities (tenant_id, name, pipeline_id, stage_id)
         VALUES ($1, 'Cross-tenant stage', $2, $3)`,
        [tenantB, pipelineId, stageId],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO opportunities (tenant_id, name, probability) VALUES ($1, 'Invalid probability', 100.01)",
        [tenantA],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO sales_pipeline_stages (tenant_id, pipeline_id, stage_key, name, position, default_probability) VALUES ($1, $2, 'invalid', 'Invalid probability', 1, -1)",
        [tenantA, pipelineId],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO leads (tenant_id, name, version) VALUES ($1, 'Invalid version', 0)",
        [tenantA],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO leads (tenant_id, name) VALUES ($1, 'Unknown tenant')",
        [randomUUID()],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO account_addresses (tenant_id, account_id, purpose, line1) VALUES ($1, $2, 'billing', 'Example')",
        [tenantB, accountA],
      );

      await connection.query(
        "INSERT INTO contact_emails (tenant_id, contact_id, email, normalized_email, is_primary) VALUES ($1, $2, 'a@example.test', 'a@example.test', true)",
        [tenantA, contactA],
      );
      await expectConstraintError(
        "23505",
        "INSERT INTO contact_emails (tenant_id, contact_id, email, normalized_email, is_primary) VALUES ($1, $2, 'b@example.test', 'b@example.test', true)",
        [tenantA, contactA],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO contacts (tenant_id, owner_id) VALUES ($1, $2)",
        [tenantA, actorB],
      );

      const roleA = randomUUID();
      const roleB = randomUUID();
      const permissionSetA = randomUUID();
      const permissionSetB = randomUUID();
      const permissionId = randomUUID();
      await connection.query(
        "INSERT INTO authorization_roles (id, tenant_id, role_key, name) VALUES ($1, $2, 'sales', 'Sales'), ($3, $4, 'admin', 'Admin')",
        [roleA, tenantA, roleB, tenantB],
      );
      await connection.query(
        "INSERT INTO authorization_permission_sets (id, tenant_id, permission_set_key, name) VALUES ($1, $2, 'sales.read', 'Sales read'), ($3, $4, 'other.read', 'Other read')",
        [permissionSetA, tenantA, permissionSetB, tenantB],
      );
      await connection.query(
        "INSERT INTO authorization_permissions (id, permission_key) VALUES ($1, 'test:contacts-read')",
        [permissionId],
      );
      await connection.query(
        "INSERT INTO role_permissions (tenant_id, role_id, permission_id, scope_type, scope_id) VALUES ($1, $2, $3, 'resource', 'contact-1')",
        [tenantA, roleA, permissionId],
      );
      await connection.query(
        "INSERT INTO permission_set_permissions (tenant_id, permission_set_id, permission_id) VALUES ($1, $2, $3)",
        [tenantA, permissionSetA, permissionId],
      );
      await connection.query(
        "INSERT INTO role_permission_sets (tenant_id, role_id, permission_set_id) VALUES ($1, $2, $3)",
        [tenantA, roleA, permissionSetA],
      );
      await connection.query(
        "INSERT INTO permission_set_permissions (tenant_id, permission_set_id, permission_id, scope_type, scope_id) VALUES ($1, $2, $3, 'organization', 'team-1')",
        [tenantA, permissionSetA, permissionId],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)",
        [tenantA, roleB, permissionId],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO role_permission_sets (tenant_id, role_id, permission_set_id) VALUES ($1, $2, $3)",
        [tenantA, roleA, permissionSetB],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO role_permissions (tenant_id, role_id, permission_id, scope_type, scope_id) VALUES ($1, $2, $3, 'tenant', 'unexpected')",
        [tenantA, roleA, permissionId],
      );
      const seededReadPermission = await connection.query(
        "SELECT owner_module, resource_type, action, supported_scopes, is_system FROM authorization_permissions WHERE permission_key = 'contacts:read'",
      );
      expect(seededReadPermission.rows[0]).toMatchObject({
        owner_module: "M01",
        resource_type: "contact",
        action: "read",
        supported_scopes: ["tenant", "organization", "resource"],
        is_system: true,
      });
      await connection.query(
        "INSERT INTO membership_role_assignments (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)",
        [tenantA, membershipA, roleA],
      );
      const scopedTeamId = randomUUID();
      await connection.query("INSERT INTO teams (id, tenant_id, name) VALUES ($1, $2, 'Scoped team')", [scopedTeamId, tenantA]);
      await connection.query(
        "INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, created_by_actor_id) VALUES ($1, $2, 'team', $3, now(), $4)",
        [tenantA, membershipA, scopedTeamId, actorA],
      );
      await connection.query(
        "INSERT INTO membership_role_assignments (tenant_id, membership_id, role_id, scope_type, scope_id, effective_from, effective_until) VALUES ($1, $2, $3, 'team', $4, now() + interval '1 second', now() + interval '30 days')",
        [tenantA, membershipA, roleA, scopedTeamId],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO membership_role_assignments (tenant_id, membership_id, role_id, scope_type, scope_id) VALUES ($1, $2, $3, 'tenant', 'not-null')",
        [tenantA, membershipA, roleA],
      );
      await connection.query(
        "INSERT INTO role_administration_delegations (tenant_id, delegator_actor_id, delegate_membership_id, scope_type, capabilities, effective_from, effective_until) VALUES ($1, $2, $3, 'tenant', ARRAY['role.assign'], now(), now() + interval '30 days')",
        [tenantA, actorA, membershipB],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO role_administration_delegations (tenant_id, delegator_actor_id, delegate_membership_id, scope_type, capabilities, effective_from, effective_until) VALUES ($1, $2, $3, 'tenant', ARRAY['role.assign'], now(), now() + interval '91 days')",
        [tenantA, actorA, membershipB],
      );
      await connection.query(
        "INSERT INTO membership_organization_assignments (tenant_id, membership_id, organization_kind, organization_id, effective_from, created_by_actor_id) VALUES ($1, $2, 'team', $3, now(), $4)",
        [tenantA, membershipB, scopedTeamId, actorA],
      );
      await connection.query(
        "INSERT INTO role_administration_delegations (tenant_id, delegator_actor_id, delegate_membership_id, scope_type, scope_id, capabilities, effective_from, effective_until) VALUES ($1, $2, $3, 'team', $4, ARRAY['role.assign'], now(), now() + interval '30 days')",
        [tenantA, actorA, membershipB, scopedTeamId],
      );
      const delegation = await connection.query("SELECT id FROM role_administration_delegations WHERE tenant_id = $1 AND delegate_membership_id = $2 AND scope_type = 'team' AND scope_id = $3 AND status = 'active' ORDER BY created_at DESC LIMIT 1", [tenantA, membershipB, scopedTeamId]);
      const delegatedRoleId = randomUUID();
      await connection.query("INSERT INTO authorization_roles (id, tenant_id, role_key, name) VALUES ($1, $2, 'delegated-role', 'Delegated role')", [delegatedRoleId, tenantA]);
      const delegatedAssignmentId = randomUUID();
      await connection.query("INSERT INTO membership_role_assignments (id, tenant_id, membership_id, role_id, scope_type, scope_id, granted_by_actor_id, performed_by_actor_id, delegation_id, effective_from, effective_until) VALUES ($1, $2, $3, $4, 'team', $5, $6, $7, $8, now(), now() + interval '10 days')", [delegatedAssignmentId, tenantA, membershipB, delegatedRoleId, scopedTeamId, actorA, actorB, delegation.rows[0].id]);
      await expectConstraintError("23514", "UPDATE membership_role_assignments SET performed_by_actor_id = $1 WHERE id = $2", [actorA, delegatedAssignmentId]);
      await connection.query("UPDATE role_administration_delegations SET status = 'revoked', revoked_at = now(), version = version + 1 WHERE id = $1", [delegation.rows[0].id]);
      const revokedRoleAssignment = await connection.query("SELECT status FROM membership_role_assignments WHERE id = $1", [delegatedAssignmentId]);
      expect(revokedRoleAssignment.rows[0].status).toBe("revoked");
      await expectConstraintError(
        "23514",
        "INSERT INTO membership_role_assignments (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)",
        [tenantA, membershipA, roleB],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO membership_role_assignments (tenant_id, membership_id, role_id, scope_type, scope_id) VALUES ($1, $2, $3, 'team', $4)",
        [tenantA, membershipB, roleA, randomUUID()],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO tenant_memberships (tenant_id, actor_id, effective_from, effective_until) VALUES ($1, $2, now(), now())",
        [tenantA, randomUUID()],
      );
      await connection.query(
        "INSERT INTO authorization_policies (tenant_id, policy_key) VALUES ($1, 'default')",
        [tenantA],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO authorization_policies (tenant_id, policy_key, status) VALUES ($1, 'invalid', 'enabled')",
        [tenantA],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO tenant_memberships (tenant_id, actor_id, status) VALUES ($1, $2, 'disabled')",
        [tenantA, randomUUID()],
      );
      await expectConstraintError(
        "23503",
        "INSERT INTO contact_relationships (tenant_id, source_contact_id, target_contact_id, relationship_type, valid_from) VALUES ($1, $2, $3, 'referral', current_date)",
        [tenantA, contactA, contactB],
      );
      await expectConstraintError(
        "23514",
        "INSERT INTO contact_relationships (tenant_id, source_contact_id, target_contact_id, relationship_type, valid_from, valid_to) VALUES ($1, $2, $3, 'referral', current_date, current_date - 1)",
        [tenantA, contactA, additionalContact],
      );
    } finally {
      await connection.query("ROLLBACK");
      connection.release();
    }
  });

  it("enforces audit event scope, bounded shape, stable identity, and append-only behavior", async () => {
    const tenantId = randomUUID();
    const eventId = randomUUID();
    const event = {
      eventId,
      schemaVersion: 1,
      eventType: "record.updated",
      category: "record",
      operation: "updated",
      scopeKind: "tenant",
      tenantId,
      subjectType: "contact",
      subjectId: randomUUID(),
      occurredAt: new Date(),
      actorKind: "user",
      actorId: randomUUID(),
      executionKind: "interactive",
      sourceKind: "web",
      outcomeStatus: "success",
    };

    await cleanDatabasePool.query(
      "INSERT INTO tenants (id, name) VALUES ($1, 'Audit tenant')",
      [tenantId],
    );
    await cleanDatabasePool.query(
      `INSERT INTO audit_events (
        event_id, schema_version, event_type, category, operation, scope_kind,
        tenant_id, subject_type, subject_id, occurred_at, actor_kind, actor_id,
        execution_kind, source_kind, outcome_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      Object.values(event),
    );

    await expect(cleanDatabasePool.query(
      `INSERT INTO audit_events (
        event_id, schema_version, event_type, category, operation, scope_kind,
        tenant_id, subject_type, subject_id, occurred_at, actor_kind, actor_id,
        execution_kind, source_kind, outcome_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      Object.values(event),
    )).rejects.toMatchObject({ code: "23505" });

    const invalidEvents = [
      { ...event, eventId: randomUUID(), schemaVersion: 0 },
      { ...event, eventId: randomUUID(), category: "not_registered" },
      { ...event, eventId: randomUUID(), scopeKind: "tenant", tenantId: null },
      { ...event, eventId: randomUUID(), scopeKind: "platform", tenantId },
      { ...event, eventId: randomUUID(), actorKind: "anonymous", actorId: randomUUID() },
      { ...event, eventId: randomUUID(), details: JSON.stringify({ oversized: "x".repeat(33_000) }) },
    ];
    for (const invalid of invalidEvents) {
      await expect(cleanDatabasePool.query(
        `INSERT INTO audit_events (
          event_id, schema_version, event_type, category, operation, scope_kind,
          tenant_id, subject_type, subject_id, occurred_at, actor_kind, actor_id,
          execution_kind, source_kind, outcome_status, details
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb)`,
        [
          invalid.eventId,
          invalid.schemaVersion,
          invalid.eventType,
          invalid.category,
          invalid.operation,
          invalid.scopeKind,
          invalid.tenantId,
          invalid.subjectType,
          invalid.subjectId,
          invalid.occurredAt,
          invalid.actorKind,
          invalid.actorId,
          invalid.executionKind,
          invalid.sourceKind,
          invalid.outcomeStatus,
          "details" in invalid ? invalid.details : "{}",
        ],
      )).rejects.toMatchObject({ code: "23514" });
    }

    await expect(cleanDatabasePool.query(
      `INSERT INTO audit_events (
        event_id, schema_version, event_type, category, operation, scope_kind,
        tenant_id, subject_type, subject_id, occurred_at, actor_kind, actor_id,
        execution_kind, source_kind, outcome_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [randomUUID(), ...Object.values(event).slice(1).map((value, index) => index === 5 ? randomUUID() : value)],
    )).rejects.toMatchObject({ code: "23503" });

    // Historical actor IDs are opaque attribution, not FKs to mutable memberships.
    const stored = await cleanDatabasePool.query(
      "SELECT actor_id FROM audit_events WHERE event_id = $1",
      [eventId],
    );
    expect(stored.rows[0].actor_id).toBe(event.actorId);

    const connection = await cleanDatabasePool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query("SAVEPOINT audit_immutable_update");
      await expect(connection.query("UPDATE audit_events SET operation = 'deleted' WHERE event_id = $1", [eventId]))
        .rejects.toMatchObject({ code: "55000" });
      await connection.query("ROLLBACK TO SAVEPOINT audit_immutable_update");
      await connection.query("SAVEPOINT audit_immutable_delete");
      await expect(connection.query("DELETE FROM audit_events WHERE event_id = $1", [eventId]))
        .rejects.toMatchObject({ code: "55000" });
      await connection.query("ROLLBACK TO SAVEPOINT audit_immutable_delete");
      await connection.query("SAVEPOINT audit_immutable_truncate");
      await expect(connection.query("TRUNCATE audit_events"))
        .rejects.toMatchObject({ code: "55000" });
      await connection.query("ROLLBACK TO SAVEPOINT audit_immutable_truncate");
      await connection.query("COMMIT");
    } finally {
      connection.release();
    }
  });

  it("allows concurrent audit appends and uses an explicit deterministic tie-breaker", async () => {
    const tenantId = randomUUID();
    const occurredAt = new Date("2026-12-07T00:00:00.000Z");
    const eventIds = [
      "00000000-0000-4000-8000-00000000000b",
      "00000000-0000-4000-8000-00000000000a",
    ];
    await cleanDatabasePool.query(
      "INSERT INTO tenants (id, name) VALUES ($1, 'Concurrent audit tenant')",
      [tenantId],
    );

    const isolatedDatabaseUrl = new URL(databaseUrl!);
    isolatedDatabaseUrl.pathname = `/${databaseName}`;
    const concurrentPool = new Pool({ connectionString: isolatedDatabaseUrl.toString(), max: 2 });
    try {
      const append = (eventId: string) => concurrentPool.query(
        `INSERT INTO audit_events (
          event_id, schema_version, event_type, category, operation, scope_kind,
          tenant_id, subject_type, subject_id, occurred_at, recorded_at, actor_kind,
          execution_kind, source_kind, outcome_status
        ) VALUES ($1, 1, 'record.updated', 'record', 'updated', 'tenant', $2, 'contact', $3, $4, $5, 'anonymous', 'system', 'system', 'success')`,
        [eventId, tenantId, randomUUID(), occurredAt, occurredAt],
      );
      const concurrentResults = await Promise.all(eventIds.map(append));
      expect(concurrentResults.map((result) => result.rowCount)).toEqual([1, 1]);

      // Recorded timestamps can tie; consumers must request an explicit tie-breaker.
      // This does not claim global causal or commit ordering across transactions.
      const ordered = await concurrentPool.query(
        "SELECT event_id FROM audit_events WHERE event_id = ANY($1::uuid[]) ORDER BY recorded_at, event_id",
        [eventIds],
      );
      expect(ordered.rows.map((row: { event_id: string }) => row.event_id)).toEqual([...eventIds].sort());

      const duplicateId = randomUUID();
      const duplicateResults = await Promise.allSettled([append(duplicateId), append(duplicateId)]);
      expect(duplicateResults.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(duplicateResults.filter((result) => result.status === "rejected")).toHaveLength(1);
      const duplicateCount = await concurrentPool.query(
        "SELECT count(*)::int AS count FROM audit_events WHERE event_id = $1",
        [duplicateId],
      );
      expect(duplicateCount.rows[0].count).toBe(1);
    } finally {
      await concurrentPool.end();
    }
  });
});

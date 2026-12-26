import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServiceConfig } from "../../../config.js";
import { ConcurrencyError } from "../../../persistence/concurrency.js";
import { createDatabase } from "../../../persistence/database.js";
import * as schema from "../../../persistence/schema.js";
import {
  schemaDefinitions,
  schemaDefinitionRevisions,
  schemaFieldIdentities,
  schemaFieldConstraints,
  tenants,
} from "../../../persistence/schema.js";
import { createOperationContext } from "../../../security/operation-context.js";
import type { AuthorizationPolicy } from "../../../security/authorization.js";
import { M05Repository } from "./repository.js";

const databaseUrl = process.env.MIGRATION_TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;

describeIfDatabase("M05 repository PostgreSQL integration", () => {
  const databaseName = `m05_repository_test_${randomUUID().replaceAll("-", "")}`;
  let adminPool: Pool;
  let serviceDatabase: ReturnType<typeof createDatabase>;
  let repository: M05Repository;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: databaseUrl!, max: 1 });
    const isolatedUrl = new URL(databaseUrl!);
    isolatedUrl.pathname = `/${databaseName}`;
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    const migrationPool = new Pool({ connectionString: isolatedUrl.toString(), max: 1 });
    try {
      await migrate(drizzle(migrationPool, { schema }), {
        migrationsFolder: new URL("../../../../drizzle/", import.meta.url).pathname,
      });
    } finally {
      await migrationPool.end();
    }
    const config: ServiceConfig = {
      environment: "test",
      databaseUrl: isolatedUrl.toString(),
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
    serviceDatabase = createDatabase(config);
    const allowM05TestOperations: AuthorizationPolicy = {
      isAllowed: async (_actor, action) =>
        action.startsWith("schemas:") || action.startsWith("fields:"),
      decideField: async (_actor, input) => ({
        contractVersion: "m09.v1",
        field: input.field,
        operation: input.operation,
        effect: "allow",
        reason: "allowed",
      }),
    };
    repository = new M05Repository(serviceDatabase, allowM05TestOperations);
  }, 30_000);

  afterAll(async () => {
    await serviceDatabase?.close();
    if (adminPool) {
      await adminPool.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [databaseName],
      );
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await adminPool.end();
    }
  });

  it("derives tenant scope from verified context and hides foreign schemas", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const context = createTenantContext("m05-tenant-scope-test", tenantId);
    const otherContext = createTenantContext("m05-other-tenant-test", otherTenantId);
    await serviceDatabase.orm.insert(tenants).values([
      { id: tenantId, name: "M05 repository tenant" },
      { id: otherTenantId, name: "M05 repository other tenant" },
    ]);
    const schemaId = randomUUID();
    await serviceDatabase.orm.insert(schemaDefinitions).values({
      id: schemaId,
      tenantId,
      namespace: "core",
      schemaKey: "contact",
    });
    await serviceDatabase.orm.insert(schemaDefinitionRevisions).values({
      tenantId,
      schemaId,
      revision: 1,
    });

    await expect(repository.getSchemaIdentity({ context, schemaId })).resolves.toMatchObject({
      id: schemaId,
      namespace: "core",
      schemaKey: "contact",
      status: "active",
      version: 1,
    });
    await expect(repository.getSchemaIdentity({ context: otherContext, schemaId })).resolves.toBeNull();
    await expect(repository.getSchemaRevision({ context, schemaId, revision: 1 })).resolves.toMatchObject({
      schemaId,
      revision: 1,
      status: "draft",
    });
    await expect(repository.getSchemaRevision({ context: otherContext, schemaId, revision: 1 })).resolves.toBeNull();
    await expect(repository.getSchemaIdentity({
      context: createOperationContext("m05-anonymous-test"),
      schemaId,
    })).rejects.toThrow(TypeError);

    await serviceDatabase.orm.delete(schemaFieldIdentities).where(eq(schemaFieldIdentities.tenantId, tenantId));
    await serviceDatabase.orm.delete(schemaDefinitionRevisions).where(eq(schemaDefinitionRevisions.tenantId, tenantId));
    await serviceDatabase.orm.delete(schemaDefinitions).where(eq(schemaDefinitions.tenantId, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, otherTenantId));
  });

  it("reuses the caller transaction for rollback and maps uniqueness conflicts safely", async () => {
    const tenantId = randomUUID();
    const context = createTenantContext("m05-transaction-test", tenantId);
    await serviceDatabase.orm.insert(tenants).values({ id: tenantId, name: "M05 transaction tenant" });
    const schemaId = randomUUID();
    await serviceDatabase.orm.insert(schemaDefinitions).values({
      id: schemaId,
      tenantId,
      namespace: "core",
      schemaKey: "contact",
    });

    const rolledBackFieldId = randomUUID();
    await expect(serviceDatabase.transaction(context, async (transaction, operationContext) => {
      await repository.createFieldIdentity(transaction, {
        context: operationContext,
        schemaId,
        fieldId: rolledBackFieldId,
      });
      throw new Error("force M05 transaction rollback");
    })).rejects.toThrow("force M05 transaction rollback");
    await expect(serviceDatabase.orm.select().from(schemaFieldIdentities)
      .where(eq(schemaFieldIdentities.id, rolledBackFieldId))).resolves.toHaveLength(0);

    const fieldId = randomUUID();
    await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createFieldIdentity(transaction, { context: operationContext, schemaId, fieldId }),
    );
    await expect(serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createFieldIdentity(transaction, { context: operationContext, schemaId, fieldId }),
    )).rejects.toMatchObject({
      name: "ConcurrencyError",
      code: "UNIQUE_CONFLICT",
      message: "The requested change conflicts with an existing record.",
    } satisfies Partial<ConcurrencyError>);

    // Field identities are intentionally durable and cannot be deleted. This
    // entire disposable database is dropped by afterAll, so leave its rows intact.
  });

  it("authorizes before disclosing schema metadata and fails closed on policy outages", async () => {
    const tenantId = randomUUID();
    const context = createTenantContext("m05-authorization-test", tenantId);
    await serviceDatabase.orm.insert(tenants).values({ id: tenantId, name: "M05 authorization tenant" });
    const schemaId = randomUUID();
    await serviceDatabase.orm.insert(schemaDefinitions).values({
      id: schemaId,
      tenantId,
      namespace: "private",
      schemaKey: "restricted",
    });
    const policyCalls: Array<{ actorId: string; action: string; tenantId?: string }> = [];
    const deniedRepository = new M05Repository(serviceDatabase, {
      isAllowed: async (actor, action, resource) => {
        policyCalls.push({ actorId: actor.actorId, action, tenantId: resource?.tenantId });
        return false;
      },
    });

    await expect(deniedRepository.getSchemaIdentity({ context, schemaId })).resolves.toBeNull();
    expect(policyCalls).toEqual([{
      actorId: context.actor!.actorId,
      action: "schemas:read",
      tenantId,
    }]);

    const unavailableRepository = new M05Repository(serviceDatabase, {
      isAllowed: async () => { throw new Error("private policy implementation detail"); },
    });
    await expect(unavailableRepository.getSchemaIdentity({ context, schemaId })).rejects.toMatchObject({
      statusCode: 503,
      code: "DEPENDENCY_UNAVAILABLE",
      message: "The request could not be completed.",
    });

    await serviceDatabase.orm.delete(schemaDefinitions).where(eq(schemaDefinitions.tenantId, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, tenantId));
  });

  it("denies schema administration before creating a field identity", async () => {
    const tenantId = randomUUID();
    const context = createTenantContext("m05-admin-authorization-test", tenantId);
    await serviceDatabase.orm.insert(tenants).values({ id: tenantId, name: "M05 admin authorization tenant" });
    const schemaId = randomUUID();
    await serviceDatabase.orm.insert(schemaDefinitions).values({
      id: schemaId,
      tenantId,
      namespace: "private",
      schemaKey: "restricted_admin",
    });
    const deniedRepository = new M05Repository(serviceDatabase, { isAllowed: async () => false });

    await expect(serviceDatabase.transaction(context, (transaction, operationContext) =>
      deniedRepository.createFieldIdentity(transaction, {
        context: operationContext,
        schemaId,
        fieldId: randomUUID(),
      }),
    )).rejects.toMatchObject({ statusCode: 403, code: "FORBIDDEN" });
    await serviceDatabase.orm.delete(schemaDefinitions).where(eq(schemaDefinitions.tenantId, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, tenantId));
  });

  it("creates revision-scoped definitions with stable field IDs and reads authorized metadata", async () => {
    const tenantId = randomUUID();
    const context = createTenantContext("m05-definition-metadata-test", tenantId);
    await serviceDatabase.orm.insert(tenants).values({ id: tenantId, name: "M05 definition tenant" });
    const schemaId = randomUUID();
    const fieldId = randomUUID();
    await serviceDatabase.orm.insert(schemaDefinitions).values({
      id: schemaId,
      tenantId,
      namespace: "crm",
      schemaKey: "contact",
    });
    await serviceDatabase.orm.insert(schemaDefinitionRevisions).values([
      { tenantId, schemaId, revision: 1 },
      { tenantId, schemaId, revision: 2 },
    ]);

    await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createFieldDefinition(transaction, {
        context: operationContext,
        schemaId,
        revision: 1,
        fieldId,
        definition: {
          fieldKey: "display_name",
          typeKey: "text",
          typeConfiguration: { nullable: true, maxLength: 80 },
          sensitivity: "public",
          required: true,
          constraints: [{ kind: "length", configuration: { max: 30 } }],
          readOnly: false,
          writeOnce: false,
          hiddenByDefault: true,
          localizations: [{ locale: "en-us", label: "Display name", helpText: "Shown on records" }],
        },
      }),
    );
    await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createFieldDefinition(transaction, {
        context: operationContext,
        schemaId,
        revision: 2,
        fieldId,
        definition: {
          fieldKey: "preferred_name",
          typeKey: "text",
          typeConfiguration: { nullable: true, maxLength: 80 },
          sensitivity: "confidential",
          required: false,
          readOnly: false,
          writeOnce: true,
          hiddenByDefault: false,
          localizations: [{ locale: "en", label: "Preferred name" }],
        },
      }),
    );

    await expect(repository.getFieldDefinition({ context, schemaId, revision: 1, fieldId })).resolves.toMatchObject({
      fieldId,
      fieldKey: "display_name",
      sensitivity: "public",
      required: true,
      nullable: true,
      hiddenByDefault: true,
      localizations: [{ locale: "en-US", label: "Display name", helpText: "Shown on records" }],
    });
    await expect(repository.getFieldDefinition({ context, schemaId, revision: 2, fieldId })).resolves.toMatchObject({
      fieldId,
      fieldKey: "preferred_name",
      sensitivity: "confidential",
      required: false,
      writeOnce: true,
      localizations: [{ locale: "en", label: "Preferred name" }],
    });
    await expect(serviceDatabase.orm.select().from(schemaFieldIdentities)
      .where(eq(schemaFieldIdentities.id, fieldId))).resolves.toHaveLength(1);

    const deniedFieldRead = new M05Repository(serviceDatabase, {
      isAllowed: async () => true,
      decideField: async (_actor, input) => ({
        contractVersion: "m09.v1",
        field: input.field,
        operation: input.operation,
        effect: input.operation === "read" ? "omit" : "deny",
        reason: input.operation === "read" ? "explicit_deny" : "explicit_deny",
      }),
    });
    await expect(deniedFieldRead.getFieldDefinition({ context, schemaId, revision: 1, fieldId })).resolves.toBeNull();

    // Schema and field identities intentionally remain durable; the disposable
    // integration database is dropped by afterAll.
  });

  it("creates an exact draft snapshot atomically without changing its source revision", async () => {
    const tenantId = randomUUID();
    const context = createTenantContext("m05-revision-snapshot-test", tenantId);
    await serviceDatabase.orm.insert(tenants).values({ id: tenantId, name: "M05 revision tenant" });
    const schemaId = randomUUID();
    const fieldId = randomUUID();
    await serviceDatabase.orm.insert(schemaDefinitions).values({
      id: schemaId,
      tenantId,
      namespace: "crm",
      schemaKey: "revision_snapshot",
    });
    await serviceDatabase.orm.insert(schemaDefinitionRevisions).values({ tenantId, schemaId, revision: 1 });
    await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createFieldDefinition(transaction, {
        context: operationContext,
        schemaId,
        revision: 1,
        fieldId,
        definition: {
          fieldKey: "display_name",
          typeKey: "text",
          typeConfiguration: { nullable: true, maxLength: 80 },
          required: false,
          constraints: [{ kind: "length", configuration: { max: 30 } }],
          readOnly: false,
          writeOnce: false,
          hiddenByDefault: false,
          localizations: [{ locale: "en", label: "Display name" }],
        },
      }),
    );

    await expect(serviceDatabase.transaction(context, async (transaction, operationContext) => {
      await repository.createDraftRevision({ transaction, context: operationContext, schemaId, sourceRevision: 1 });
      throw new Error("force revision creation rollback");
    })).rejects.toThrow("force revision creation rollback");
    await expect(repository.getSchemaRevision({ context, schemaId, revision: 2 })).resolves.toBeNull();

    const draft = await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createDraftRevision({ transaction, context: operationContext, schemaId, sourceRevision: 1 }),
    );
    expect(draft).toMatchObject({ schemaId, revision: 2, status: "draft", version: 1 });
    await expect(repository.getSchemaRevision({ context, schemaId, revision: 1 })).resolves.toMatchObject({
      status: "draft",
      revision: 1,
    });
    await expect(repository.getSchemaRevision({ context, schemaId, revision: 2 })).resolves.toMatchObject({
      id: draft.id,
      status: "draft",
      revision: 2,
    });
    await expect(repository.assembleSchemaRevision({ context, schemaId, revision: 2 })).resolves.toMatchObject({
      revision: draft,
      valid: true,
      issues: [],
      fields: [{
        fieldId,
        fieldKey: "display_name",
        constraints: [{ kind: "length", configuration: { max: 30 } }],
        localizations: [{ locale: "en", label: "Display name" }],
      }],
    });
    await expect(repository.assembleSchemaRevision({ context, schemaId, revision: 99 })).resolves.toBeNull();

    await expect(serviceDatabase.orm.select().from(schemaFieldConstraints)
      .where(and(eq(schemaFieldConstraints.schemaId, schemaId), eq(schemaFieldConstraints.schemaRevision, 2))))
      .resolves.toMatchObject([{ constraintKey: "length", constraintKind: "length", configuration: { max: 30 } }]);
  });
});

function createTenantContext(requestId: string, tenantId: string) {
  return createOperationContext(requestId, {
    contractVersion: "m09.v1",
    issuer: "integration-test",
    subjectId: randomUUID(),
    actorId: randomUUID(),
    tenantId,
    membershipId: randomUUID(),
  });
}
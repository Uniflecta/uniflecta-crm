import { getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "./schema.js";

describe("service persistence schema", () => {
  it("registers foundational identity, M01, and M02 tables", () => {
    const names = Object.values(schema).map((table) => getTableName(table));

    expect(names).toEqual(
      expect.arrayContaining([
        "tenants",
        "actors",
        "tenant_memberships",
        "identity_provider_links",
        "identity_invitations",
        "recovery_challenges",
        "authorization_roles",
        "authorization_permissions",
        "authorization_permission_sets",
        "permission_set_permissions",
        "role_permissions",
        "role_permission_sets",
        "role_inheritance",
        "membership_role_assignments",
        "authorization_policies",
        "policy_revisions",
        "access_grants",
        "security_sessions",
        "service_identities",
        "audit_events",
        "teams",
        "business_units",
        "departments",
        "territories",
        "organization_reporting_relationships",
        "membership_organization_assignments",
        "guest_membership_scopes",
        "team_memberships",
        "accounts",
        "contacts",
        "account_addresses",
        "contact_addresses",
        "contact_emails",
        "contact_phones",
        "contact_profiles",
        "contact_account_affiliations",
        "contact_classifications",
        "account_classifications",
        "contact_tags",
        "account_tags",
        "contact_consent_events",
        "contact_external_identifiers",
        "account_external_identifiers",
        "contact_relationships",
        "account_relationships",
        "leads",
        "opportunities",
        "opportunity_contacts",
        "sales_pipelines",
        "sales_pipeline_stages",
      ]),
    );
  });
});

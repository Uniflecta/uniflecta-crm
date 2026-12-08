import { describe, expect, it } from "vitest";
import { M09_CONTRACT_VERSION } from "./contracts.js";
import {
  M09_POLICY_ATTRIBUTE_CATALOG,
  PolicyModelError,
  validatePolicyDefinition,
  type PolicyAttributeDefinition,
} from "./policy-model.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const baseDefinition = {
  contractVersion: M09_CONTRACT_VERSION,
  tenantId,
  policyId: "contact-owner-read",
  version: 1,
  status: "draft" as const,
  resourceType: "contact",
  action: "contacts:read",
  effect: "allow" as const,
  conditions: [{ kind: "compare" as const, attribute: "resource.ownerId", operator: "eq" as const, value: "actor-1" }],
  traversalBudget: { maxDepth: 3, maxNodes: 500, maxEdges: 1_000, maxFanOutPerStep: 100 },
};

const relationships = {
  tenantId,
  revision: "relationships-r4",
  relationships: [
    { relationKey: "contact.account", fromObjectType: "contact", toObjectType: "account", status: "published" as const, revision: "relationships-r4" },
    { relationKey: "account.owner", fromObjectType: "account", toObjectType: "actor", status: "published" as const, revision: "relationships-r4" },
  ],
};

function expectModelError(code: ConstructorParameters<typeof PolicyModelError>[0], run: () => unknown): void {
  try {
    run();
    throw new Error("Expected PolicyModelError");
  } catch (error) {
    if (!(error instanceof PolicyModelError)) throw error;
    expect(error).toBeInstanceOf(PolicyModelError);
    expect((error as PolicyModelError).code).toBe(code);
  }
}

describe("M09 typed policy model", () => {
  it("validates typed conditions against the trusted attribute catalog", () => {
    expect(validatePolicyDefinition({ definition: baseDefinition, attributes: M09_POLICY_ATTRIBUTE_CATALOG })).toEqual(baseDefinition);
    expectModelError("type_mismatch", () => validatePolicyDefinition({
      definition: { ...baseDefinition, conditions: [{ ...baseDefinition.conditions[0], value: false }] },
      attributes: M09_POLICY_ATTRIBUTE_CATALOG,
    }));
    expectModelError("unknown_attribute", () => validatePolicyDefinition({
      definition: { ...baseDefinition, conditions: [{ ...baseDefinition.conditions[0], attribute: "request.isAdmin" }] },
      attributes: M09_POLICY_ATTRIBUTE_CATALOG,
    }));
  });

  it("requires explicit null and missing semantics", () => {
    expectModelError("invalid_null_condition", () => validatePolicyDefinition({
      definition: { ...baseDefinition, conditions: [{ kind: "presence", attribute: "subject.actorId", test: "is_null" }] },
      attributes: M09_POLICY_ATTRIBUTE_CATALOG,
    }));
    expect(validatePolicyDefinition({
      definition: { ...baseDefinition, conditions: [{ kind: "presence", attribute: "subject.assurance", test: "is_missing" }] },
      attributes: M09_POLICY_ATTRIBUTE_CATALOG,
    }).conditions).toHaveLength(1);
  });

  it("pins relationship paths to the tenant and published revision", () => {
    const attributes: PolicyAttributeDefinition[] = [
      ...M09_POLICY_ATTRIBUTE_CATALOG,
      { key: "resource.field.name", category: "resource", valueType: "string", owner: "M05", trustSource: "m05_published_field_schema", tenantScope: "tenant_scoped_revision", freshness: "revision_pinned", privacy: "internal", nullSemantics: "never_null", allowedOperators: ["eq"] },
    ];
    const related = {
      ...baseDefinition,
      relationshipRevision: relationships.revision,
      fieldSchemaRevision: "account-schema-r2",
      conditions: [{
        kind: "related_exists" as const,
        path: [{ relationKey: "contact.account", direction: "outgoing" as const }],
        targetObjectType: "account",
        targetAttribute: "resource.field.name",
        operator: "eq" as const,
        value: "Acme",
      }],
    };
    const fieldCatalog = {
      tenantId,
      revision: "account-schema-r2",
      fields: [{ key: "name", objectType: "account", valueType: "string" as const, privacy: "internal" as const, nullable: false, schemaRevision: "account-schema-r2" }],
    };
    expect(validatePolicyDefinition({ definition: related, attributes, relationshipCatalog: relationships, fieldCatalog })).toEqual(related);
    expectModelError("cross_tenant_reference", () => validatePolicyDefinition({
      definition: related,
      attributes,
      relationshipCatalog: { ...relationships, tenantId: "20000000-0000-4000-8000-000000000002" },
      fieldCatalog: { ...fieldCatalog, tenantId: "20000000-0000-4000-8000-000000000002" },
    }));
    expectModelError("stale_revision", () => validatePolicyDefinition({
      definition: { ...related, relationshipRevision: "relationships-r3" },
      attributes,
      relationshipCatalog: relationships,
      fieldCatalog,
    }));
    expectModelError("relationship_path_mismatch", () => validatePolicyDefinition({
      definition: { ...related, conditions: [{ ...related.conditions[0], targetObjectType: "contact" }] },
      attributes,
      relationshipCatalog: relationships,
      fieldCatalog,
    }));
  });

  it("rejects paths and budgets that exceed hard traversal limits", () => {
    const attributes = [
      ...M09_POLICY_ATTRIBUTE_CATALOG,
      { key: "resource.field.name", category: "resource" as const, valueType: "string" as const, owner: "M05" as const, trustSource: "m05_published_field_schema" as const, tenantScope: "tenant_scoped_revision" as const, freshness: "revision_pinned" as const, privacy: "internal" as const, nullSemantics: "never_null" as const, allowedOperators: ["eq"] },
    ];
    const excessiveBudget = { ...baseDefinition, traversalBudget: { maxDepth: 3, maxNodes: 501, maxEdges: 1_000, maxFanOutPerStep: 100 } };
    expectModelError("invalid_definition", () => validatePolicyDefinition({ definition: excessiveBudget, attributes }));
    const deepPath = {
      ...baseDefinition,
      relationshipRevision: relationships.revision,
      conditions: [{ kind: "related_exists" as const, path: [
        { relationKey: "contact.account", direction: "outgoing" as const },
        { relationKey: "account.owner", direction: "outgoing" as const },
        { relationKey: "contact.account", direction: "outgoing" as const },
        { relationKey: "account.owner", direction: "outgoing" as const },
      ], targetObjectType: "actor", targetAttribute: "resource.field.name", operator: "eq" as const, value: "x" }],
    };
    expectModelError("invalid_definition", () => validatePolicyDefinition({ definition: deepPath, attributes, relationshipCatalog: relationships }));
  });

  it("rejects untrusted attribute sources and cross-tenant field metadata", () => {
    const untrusted = { ...M09_POLICY_ATTRIBUTE_CATALOG[0]!, trustSource: "owner_authorized_resource_projection" as const };
    expectModelError("unsafe_attribute_source", () => validatePolicyDefinition({ definition: baseDefinition, attributes: [untrusted] }));
    expectModelError("cross_tenant_reference", () => validatePolicyDefinition({
      definition: { ...baseDefinition, fieldSchemaRevision: "schema-r1" },
      attributes: M09_POLICY_ATTRIBUTE_CATALOG,
      fieldCatalog: { tenantId: "20000000-0000-4000-8000-000000000002", revision: "schema-r1", fields: [] },
    }));
  });
});

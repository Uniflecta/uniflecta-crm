import { describe, expect, it, vi } from "vitest";
import { M09_CONTRACT_VERSION } from "./contracts.js";
import { M09_POLICY_ATTRIBUTE_CATALOG } from "./policy-model.js";
import {
  evaluatePolicy,
  POLICY_EVALUATOR_LIMITS,
  type EvaluatePolicyInput,
  type PolicyRelationshipResolver,
} from "./policy-evaluator.js";
import type { TimedEffectivePermission } from "./policy-evaluator.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const membershipId = "30000000-0000-4000-8000-000000000003";
const now = "2026-12-08T12:00:00.000Z";
const baseRequest = {
  contractVersion: M09_CONTRACT_VERSION,
  actor: {
    contractVersion: M09_CONTRACT_VERSION,
    issuer: "https://identity.example.test",
    subjectId: "subject-1",
    actorId,
    tenantId,
    membershipId,
    membershipVersion: 4,
    membershipType: "standard" as const,
  },
  action: "contacts:read",
  resource: {
    contractVersion: M09_CONTRACT_VERSION,
    resourceType: "contact",
    resourceId: "contact-1",
    tenantId,
    attributes: {},
  },
  expectedPolicyVersion: 7,
  expectedMembershipVersion: 4,
};
const allowRead: TimedEffectivePermission = {
  permission: "contacts:read",
  effect: "allow",
  scope: { kind: "tenant" },
};
const denyRead: TimedEffectivePermission = { ...allowRead, effect: "deny" };

function policy(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: M09_CONTRACT_VERSION,
    tenantId,
    policyId: "contact-owner-policy",
    version: 1,
    status: "active",
    resourceType: "contact",
    action: "contacts:read",
    effect: "allow",
    conditions: [{ kind: "compare", attribute: "resource.ownerId", operator: "eq", value: actorId }],
    traversalBudget: { maxDepth: 3, maxNodes: 500, maxEdges: 1_000, maxFanOutPerStep: 100 },
    ...overrides,
  };
}

function fixture(overrides: Partial<EvaluatePolicyInput> = {}): EvaluatePolicyInput {
  return {
    request: baseRequest,
    permissions: [],
    policySnapshot: { tenantId, version: 7, status: "available", policies: [] },
    attributeSnapshot: { tenantId, capturedAt: now, values: {} },
    evaluatedAt: now,
    ...overrides,
  };
}

describe("M09 central policy evaluator", () => {
  it("applies RBAC allows and default-deny semantics", async () => {
    await expect(evaluatePolicy(fixture({ permissions: [allowRead] }))).resolves.toMatchObject({
      effect: "allow", reason: "allowed", internalReason: "allowed", policyVersion: 7, membershipVersion: 4,
    });
    await expect(evaluatePolicy(fixture())).resolves.toMatchObject({ effect: "deny", reason: "default_deny" });
  });

  it("applies explicit deny over role and policy allows regardless of input order", async () => {
    const snapshot = {
      tenantId,
      version: 7,
      status: "available" as const,
      policies: [
        { definition: policy() },
        { definition: policy({ policyId: "explicit-deny", effect: "deny" }) },
      ],
    };
    const input = fixture({
      permissions: [allowRead],
      policySnapshot: snapshot,
      attributeSnapshot: { tenantId, capturedAt: now, values: { "resource.ownerId": actorId } },
    });
    await expect(evaluatePolicy(input)).resolves.toMatchObject({ effect: "deny", reason: "explicit_deny" });
    await expect(evaluatePolicy({ ...input, policySnapshot: { ...snapshot, policies: [...snapshot.policies].reverse() } }))
      .resolves.toMatchObject({ effect: "deny", reason: "explicit_deny" });
    await expect(evaluatePolicy(fixture({ permissions: [denyRead], policySnapshot: { ...snapshot, policies: [snapshot.policies[0]!] }, attributeSnapshot: input.attributeSnapshot })))
      .resolves.toMatchObject({ effect: "deny", reason: "explicit_deny" });
  });

  it("allows explicit policy exceptions when conditions match, but not when they fail", async () => {
    const input = fixture({
      policySnapshot: { tenantId, version: 7, status: "available", policies: [{ definition: policy() }] },
      attributeSnapshot: { tenantId, capturedAt: now, values: { "resource.ownerId": actorId } },
    });
    await expect(evaluatePolicy(input)).resolves.toMatchObject({ effect: "allow", reason: "allowed" });
    await expect(evaluatePolicy({ ...input, attributeSnapshot: { ...input.attributeSnapshot, values: { "resource.ownerId": "someone-else" } } }))
      .resolves.toMatchObject({ effect: "deny", reason: "default_deny" });
  });

  it("supports owner, team-sharing, and organization-hierarchy facts from trusted snapshots", async () => {
    const ownerPolicy = policy();
    const teamPolicy = policy({ policyId: "team-visibility", conditions: [{ kind: "attribute_compare", leftAttribute: "subject.teamIds", operator: "overlaps", rightAttribute: "resource.teamIds" }] });
    const hierarchyPolicy = policy({ policyId: "hierarchy-visibility", conditions: [{ kind: "attribute_compare", leftAttribute: "subject.organizationIds", operator: "overlaps", rightAttribute: "resource.organizationIds" }] });
    const snapshot = (definition: unknown) => ({ tenantId, version: 7, status: "available" as const, policies: [{ definition }] });
    await expect(evaluatePolicy(fixture({ policySnapshot: snapshot(ownerPolicy), attributeSnapshot: { tenantId, capturedAt: now, values: { "resource.ownerId": actorId } } })) )
      .resolves.toMatchObject({ effect: "allow", reason: "allowed" });
    await expect(evaluatePolicy(fixture({ policySnapshot: snapshot(teamPolicy), attributeSnapshot: { tenantId, capturedAt: now, values: { "subject.teamIds": ["team-a"], "resource.teamIds": ["team-b", "team-a"] } } })) )
      .resolves.toMatchObject({ effect: "allow", reason: "allowed" });
    await expect(evaluatePolicy(fixture({ policySnapshot: snapshot(hierarchyPolicy), attributeSnapshot: { tenantId, capturedAt: now, values: { "subject.organizationIds": ["division-a"], "resource.organizationIds": ["division-a", "team-parent"] } } })) )
      .resolves.toMatchObject({ effect: "allow", reason: "allowed" });
    await expect(evaluatePolicy(fixture({ policySnapshot: snapshot(teamPolicy), attributeSnapshot: { tenantId, capturedAt: now, values: { "subject.teamIds": ["team-a"], "resource.teamIds": ["team-b"] } } })) )
      .resolves.toMatchObject({ effect: "deny", reason: "default_deny" });
  });

  it("applies only current exact-resource grants and never lets them bypass explicit denies", async () => {
    const grant = { tenantId, membershipId, resourceType: "contact", resourceId: "contact-1", action: "contacts:read", status: "active" as const, effectiveFrom: now, effectiveUntil: "2026-12-09T12:00:00.000Z" };
    await expect(evaluatePolicy(fixture({ accessGrants: [grant] }))).resolves.toMatchObject({ effect: "allow", reason: "allowed" });
    await expect(evaluatePolicy(fixture({ accessGrants: [{ ...grant, effectiveUntil: now }] }))).resolves.toMatchObject({ effect: "deny", reason: "invalid_policy_state" });
    await expect(evaluatePolicy(fixture({ accessGrants: [{ ...grant, status: "revoked" }] }))).resolves.toMatchObject({ effect: "deny", reason: "default_deny" });
    await expect(evaluatePolicy(fixture({ accessGrants: [{ ...grant, resourceId: "other-record" }] }))).resolves.toMatchObject({ effect: "deny", reason: "default_deny" });
    await expect(evaluatePolicy(fixture({ accessGrants: [{ ...grant, tenantId: "40000000-0000-4000-8000-000000000004" }] }))).resolves.toMatchObject({ effect: "deny", reason: "invalid_policy_state" });
    await expect(evaluatePolicy(fixture({ accessGrants: [{ ...grant, membershipId: "40000000-0000-4000-8000-000000000004" }], permissions: [denyRead] })))
      .resolves.toMatchObject({ effect: "deny", reason: "explicit_deny" });
    await expect(evaluatePolicy(fixture({ accessGrants: [grant], permissions: [denyRead] }))).resolves.toMatchObject({ effect: "deny", reason: "explicit_deny" });
  });

  it("uses typed null/missing semantics and never trusts request resource attributes", async () => {
    const missingPolicy = policy({ conditions: [{ kind: "presence", attribute: "subject.assurance", test: "is_missing" }] });
    const input = fixture({
      policySnapshot: { tenantId, version: 7, status: "available", policies: [{ definition: missingPolicy }] },
    });
    await expect(evaluatePolicy(input)).resolves.toMatchObject({ effect: "allow" });
    await expect(evaluatePolicy({ ...input, request: { ...baseRequest, resource: { ...baseRequest.resource, attributes: { ownerId: actorId } } }, policySnapshot: { ...input.policySnapshot, policies: [{ definition: policy() }] } }))
      .resolves.toMatchObject({ effect: "deny", reason: "default_deny" });
  });

  it("rejects stale versions, missing policies, unavailable facts, and cross-tenant snapshots", async () => {
    await expect(evaluatePolicy(fixture({ request: { ...baseRequest, expectedPolicyVersion: 6 } })))
      .resolves.toMatchObject({ reason: "stale_version" });
    await expect(evaluatePolicy(fixture({ policySnapshot: { tenantId, version: 7, status: "missing", policies: [] } })))
      .resolves.toMatchObject({ reason: "invalid_policy_state" });
    await expect(evaluatePolicy(fixture({
      policySnapshot: { tenantId, version: 7, status: "available", policies: [{ definition: policy() }] },
      attributeSnapshot: { tenantId, capturedAt: now, values: {}, unavailableAttributes: ["resource.ownerId"] },
    }))).resolves.toMatchObject({ reason: "dependency_unavailable", internalReason: "attribute_unavailable" });
    await expect(evaluatePolicy(fixture({ attributeSnapshot: { tenantId: "40000000-0000-4000-8000-000000000004", capturedAt: now, values: {} } })))
      .resolves.toMatchObject({ reason: "invalid_policy_state" });
  });

  it("checks grant/policy effective windows using a half-open interval", async () => {
    await expect(evaluatePolicy(fixture({ permissions: [{ ...allowRead, effectiveUntil: now }] })))
      .resolves.toMatchObject({ reason: "default_deny" });
    await expect(evaluatePolicy(fixture({ permissions: [{ ...allowRead, effectiveFrom: now }] })))
      .resolves.toMatchObject({ reason: "allowed" });
    const definition = policy();
    await expect(evaluatePolicy(fixture({
      permissions: [allowRead],
      policySnapshot: { tenantId, version: 7, status: "available", policies: [{ definition, effectiveUntil: now }] },
    }))).resolves.toMatchObject({ reason: "allowed" });
  });

  it("requires exact current guest scopes and prevents tenant-wide guest grants", async () => {
    const guestRequest = { ...baseRequest, actor: { ...baseRequest.actor, membershipType: "guest" as const, guestExpiresAt: "2027-01-01T00:00:00.000Z" } };
    const input = fixture({ request: guestRequest, permissions: [allowRead] });
    await expect(evaluatePolicy({ ...input, request: { ...guestRequest, actor: { ...guestRequest.actor, guestExpiresAt: undefined } }, guestScopes: [{ resourceType: "contact", action: "contacts:read", effectiveFrom: now, effectiveUntil: null }] }))
      .resolves.toMatchObject({ reason: "membership_inactive" });
    await expect(evaluatePolicy({ ...input, request: { ...guestRequest, actor: { ...guestRequest.actor, guestExpiresAt: now } }, guestScopes: [{ resourceType: "contact", action: "contacts:read", effectiveFrom: now, effectiveUntil: null }] }))
      .resolves.toMatchObject({ reason: "membership_inactive" });
    await expect(evaluatePolicy(input)).resolves.toMatchObject({ reason: "default_deny" });
    await expect(evaluatePolicy({ ...input, guestScopes: [{ resourceType: "contact", action: "contacts:read", effectiveFrom: now, effectiveUntil: null }] }))
      .resolves.toMatchObject({ reason: "allowed" });
    await expect(evaluatePolicy({ ...input, guestScopes: [{ resourceType: "account", action: "accounts:read", effectiveFrom: now, effectiveUntil: null }] }))
      .resolves.toMatchObject({ reason: "default_deny" });
  });

  it("bounds and tenant-binds related-record resolution, failing closed on errors or excess work", async () => {
    const definition = policy({
      conditions: [{
        kind: "related_exists",
        path: [{ relationKey: "contact.account", direction: "outgoing" }],
        targetObjectType: "account",
        targetAttribute: "resource.field.name",
        operator: "eq",
        value: "Acme",
      }],
      relationshipRevision: "relationships-r1",
      fieldSchemaRevision: "fields-r1",
    });
    const attributes = [
      ...M09_POLICY_ATTRIBUTE_CATALOG,
      { key: "resource.field.name", category: "resource" as const, valueType: "string" as const, owner: "M05" as const, trustSource: "m05_published_field_schema" as const, tenantScope: "tenant_scoped_revision" as const, freshness: "revision_pinned" as const, privacy: "internal" as const, nullSemantics: "never_null" as const, allowedOperators: ["eq"] },
    ];
    const relationshipCatalog = {
      tenantId,
      revision: "relationships-r1",
      relationships: [{ relationKey: "contact.account", fromObjectType: "contact", toObjectType: "account", status: "published" as const, revision: "relationships-r1" }],
    };
    const fieldCatalog = {
      tenantId,
      revision: "fields-r1",
      fields: [{ key: "name", objectType: "account", valueType: "string" as const, privacy: "internal" as const, nullable: false, schemaRevision: "fields-r1" }],
    };
    const input = fixture({
      permissions: [allowRead],
      attributes,
      relationshipCatalog,
      fieldCatalog,
      policySnapshot: { tenantId, version: 7, status: "available", policies: [{ definition }] },
    });
    const resolver: PolicyRelationshipResolver = { exists: vi.fn(async (call) => {
      expect(call.tenantId).toBe(tenantId);
      expect(call.budget.maxNodes).toBeLessThanOrEqual(POLICY_EVALUATOR_LIMITS.maxRelationshipNodes);
      return { exists: true, nodesVisited: 3, edgesVisited: 2 };
    }) };
    await expect(evaluatePolicy({ ...input, relationshipResolver: resolver })).resolves.toMatchObject({ reason: "allowed" });
    await expect(evaluatePolicy({ ...input, relationshipResolver: { exists: async () => { throw new Error("private detail"); } } }))
      .resolves.toMatchObject({ reason: "dependency_unavailable", internalReason: "dependency_unavailable" });
    await expect(evaluatePolicy({ ...input, relationshipResolver: { exists: async () => ({ exists: true, nodesVisited: 501, edgesVisited: 2 }) } }))
      .resolves.toMatchObject({ reason: "dependency_unavailable", internalReason: "evaluation_limit_exceeded" });
  });

  it("returns deterministic sanitized decisions for identical snapshots", async () => {
    const input = fixture({ permissions: [allowRead] });
    const first = await evaluatePolicy(input);
    const second = await evaluatePolicy(input);
    expect(first).toEqual(second);
    expect(first).not.toHaveProperty("attributeSnapshot");
    expect(first).not.toHaveProperty("matchedPolicy");
  });
});
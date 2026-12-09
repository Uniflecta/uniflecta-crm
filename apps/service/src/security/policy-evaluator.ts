/** Deterministic, bounded M09 policy evaluation over one trusted snapshot. */
import { Value } from "typebox/value";
import {
  M09_CONTRACT_VERSION,
  PolicyDecisionSchema,
  PermissionEvaluationRequestSchema,
  type PermissionEvaluationRequest,
  type PolicyDecision,
} from "./contracts.js";
import type { ActorContext } from "./identity-types.js";
import {
  M09_POLICY_ATTRIBUTE_CATALOG,
  POLICY_MODEL_LIMITS,
  PolicyModelError,
  validatePolicyAttributeCatalog,
  validatePolicyDefinition,
  type PolicyAttributeDefinition,
  type PolicyCondition,
  type PolicyDefinition,
  type PolicyFieldMetadataCatalog,
  type PolicyRelationshipCatalog,
} from "./policy-model.js";
import {
  PERMISSION_CATALOG,
  type EffectivePermission,
  type PermissionScope,
} from "./role-permissions.js";

export const POLICY_EVALUATOR_LIMITS = Object.freeze({
  maxPermissions: 1_000,
  maxPolicies: 100,
  maxAttributes: 500,
  maxRelationshipDefinitions: 1_000,
  maxFieldDefinitions: 2_000,
  maxConditions: 1_000,
  maxRelationshipChecks: 32,
  maxRelationshipNodes: POLICY_MODEL_LIMITS.maxRelationshipNodes,
  maxRelationshipEdges: POLICY_MODEL_LIMITS.maxRelationshipEdges,
  maxEvaluationMs: 1_000,
});

export interface PolicyAttributeSnapshot {
  /** Must be the same tenant as the verified actor and policy snapshot. */
  readonly tenantId: string;
  readonly capturedAt: string;
  /** Full catalog keys, e.g. subject.organizationIds or resource.ownerId. */
  readonly values: Readonly<Record<string, unknown>>;
  /** Distinguishes failed resolution from a legitimate null/missing value. */
  readonly unavailableAttributes?: readonly string[];
}

export interface EffectivePolicySnapshot {
  readonly tenantId: string;
  readonly version: number;
  readonly status: "available" | "missing" | "unavailable";
  /** Definitions must be tenant/revision-pinned and are revalidated here. */
  readonly policies: readonly {
    readonly definition: unknown;
    readonly effectiveFrom?: string;
    readonly effectiveUntil?: string | null;
  }[];
}

export interface TimedEffectivePermission extends EffectivePermission {
  readonly effectiveFrom?: string;
  readonly effectiveUntil?: string | null;
}

export interface GuestPolicyScope {
  readonly resourceType: string;
  readonly action: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
}

/** A server-loaded, tenant-pinned exact-record grant. Grant authority is checked when mutations are committed. */
export interface TimedAccessGrant {
  readonly tenantId: string;
  readonly membershipId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly action: string;
  readonly status: "active" | "revoked" | "expired";
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
}

export interface RelatedResourceResolution {
  readonly exists: boolean;
  readonly nodesVisited: number;
  readonly edgesVisited: number;
}

/** Owner-approved M04 traversal only; implementations must honor the abort signal and limits. */
export interface PolicyRelationshipResolver {
  exists(input: {
    readonly tenantId: string;
    readonly resourceType: string;
    readonly resourceId: string;
    readonly condition: Extract<PolicyCondition, { kind: "related_exists" }>;
    readonly relationshipRevision: string;
    readonly fieldSchemaRevision?: string;
    readonly budget: PolicyDefinition["traversalBudget"];
    readonly signal: AbortSignal;
  }): Promise<RelatedResourceResolution>;
}

export type PolicyEvaluationReason = PolicyDecision["reason"] | "attribute_unavailable" | "evaluation_limit_exceeded";

export interface PolicyEvaluationResult extends PolicyDecision {
  /** Internal-only category. Public error mapping must remain generic. */
  readonly internalReason: PolicyEvaluationReason;
}

export interface EvaluatePolicyInput {
  readonly request: unknown;
  readonly permissions: readonly TimedEffectivePermission[];
  /** Exact, separately-authorized M09-14 guest scopes; required for guest access. */
  readonly guestScopes?: readonly GuestPolicyScope[];
  /** Authoritative database grants; never supplied from request data. */
  readonly accessGrants?: readonly TimedAccessGrant[];
  readonly policySnapshot: EffectivePolicySnapshot;
  readonly attributeSnapshot: PolicyAttributeSnapshot;
  readonly attributes?: readonly PolicyAttributeDefinition[];
  readonly relationshipCatalog?: PolicyRelationshipCatalog;
  readonly fieldCatalog?: PolicyFieldMetadataCatalog;
  readonly relationshipResolver?: PolicyRelationshipResolver;
  /** Fixed UTC evaluation instant from the authoritative request snapshot. */
  readonly evaluatedAt: string;
}

const permissionDefinitionByAction = new Map(
  PERMISSION_CATALOG.map((permission) => [permission.key, permission]),
);
const unavailable = Symbol("unavailable");
const missing = Symbol("missing");
type ResolvedValue = unknown | typeof unavailable | typeof missing;

class EvaluationFailure extends Error {
  constructor(readonly reason: PolicyEvaluationReason) {
    super(reason);
  }
}

function result(
  reason: PolicyEvaluationReason,
  input: { readonly policyVersion?: number; readonly membershipVersion?: number } = {},
): PolicyEvaluationResult {
  const contractReason: PolicyDecision["reason"] = reason === "attribute_unavailable" || reason === "evaluation_limit_exceeded"
    ? "dependency_unavailable"
    : reason;
  const decision = {
    contractVersion: M09_CONTRACT_VERSION,
    effect: reason === "allowed" ? "allow" as const : "deny" as const,
    reason: contractReason,
    ...(input.policyVersion === undefined ? {} : { policyVersion: input.policyVersion }),
    ...(input.membershipVersion === undefined ? {} : { membershipVersion: input.membershipVersion }),
  };
  if (!Value.Check(PolicyDecisionSchema, decision)) {
    return {
      contractVersion: M09_CONTRACT_VERSION,
      effect: "deny",
      reason: "invalid_policy_state",
      ...(input.policyVersion === undefined ? {} : { policyVersion: input.policyVersion }),
      ...(input.membershipVersion === undefined ? {} : { membershipVersion: input.membershipVersion }),
      internalReason: "invalid_policy_state",
    };
  }
  return { ...decision, internalReason: reason };
}

function parseInstant(value: string): number | undefined {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isEffective(from: string | undefined, until: string | null | undefined, at: number): boolean {
  const start = from === undefined ? Number.NEGATIVE_INFINITY : parseInstant(from);
  const end = until == null ? Number.POSITIVE_INFINITY : parseInstant(until);
  return start !== undefined && end !== undefined && start <= at && at < end;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => sameValue(value, right[index]));
  }
  return left === right;
}

function compare(left: unknown, operator: string, right: unknown): boolean {
  if (operator === "eq") return sameValue(left, right);
  if (operator === "ne") return !sameValue(left, right);
  if (operator === "in" || operator === "not_in") {
    if (!Array.isArray(right)) return false;
    const values = Array.isArray(left) ? left : [left];
    const found = values.some((value) => right.some((candidate) => sameValue(value, candidate)));
    return operator === "in" ? found : !found;
  }
  if ((typeof left !== "number" && typeof left !== "string") || typeof right !== typeof left) return false;
  const leftNumber = left as number;
  const rightNumber = right as number;
  const leftString = left as string;
  const rightString = right as string;
  switch (operator) {
    case "gt": return typeof left === "number" ? leftNumber > rightNumber : leftString > rightString;
    case "gte": return typeof left === "number" ? leftNumber >= rightNumber : leftString >= rightString;
    case "lt": return typeof left === "number" ? leftNumber < rightNumber : leftString < rightString;
    case "lte": return typeof left === "number" ? leftNumber <= rightNumber : leftString <= rightString;
    default: return false;
  }
}

function matchesType(value: unknown, type: PolicyAttributeDefinition["valueType"]): boolean {
  if (type.endsWith("[]")) {
    if (!Array.isArray(value)) return false;
    const itemType = type.slice(0, -2) as PolicyAttributeDefinition["valueType"];
    return value.every((item) => matchesType(item, itemType));
  }
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === "boolean";
}

function scopeApplies(
  scope: PermissionScope,
  request: PermissionEvaluationRequest,
  values: ReadonlyMap<string, ResolvedValue>,
  guest: boolean,
): boolean {
  if (scope.kind === "tenant") return !guest;
  if (scope.kind === "resource") return request.resource.resourceId !== undefined && scope.id === request.resource.resourceId;
  const organizations = values.get("subject.organizationIds");
  if (organizations === undefined || organizations === unavailable || organizations === missing) {
    throw new EvaluationFailure("attribute_unavailable");
  }
  if (!Array.isArray(organizations)) return false;
  return organizations.includes(scope.id);
}

function validatePermissions(permissions: readonly TimedEffectivePermission[]): boolean {
  const definitions = new Map(PERMISSION_CATALOG.map((definition) => [definition.key, definition]));
  return permissions.every((permission) => {
    const definition = definitions.get(permission.permission);
    if (!definition || (permission.effect !== "allow" && permission.effect !== "deny")) return false;
    const { kind, id } = permission.scope;
    if (!definition.supportedScopes.includes(kind)) return false;
    if (kind === "tenant") return id === undefined;
    return typeof id === "string" && id.trim().length > 0;
  });
}

function setAttribute(
  target: Map<string, ResolvedValue>,
  key: string,
  value: unknown,
  catalog: ReadonlyMap<string, PolicyAttributeDefinition>,
): void {
  const definition = catalog.get(key);
  if (!definition || target.has(key)) throw new EvaluationFailure("invalid_policy_state");
  if (value === null) {
    if (!new Set(["nullable", "nullable_and_missing"]).has(definition.nullSemantics)) {
      throw new EvaluationFailure("attribute_unavailable");
    }
  } else if (!matchesType(value, definition.valueType) ||
    (Array.isArray(value) && value.length > POLICY_MODEL_LIMITS.maxCollectionItems) ||
    (typeof value === "string" && value.length > 2_048) ||
    (Array.isArray(value) && value.some((item) => typeof item === "string" && item.length > 2_048))) {
    throw new EvaluationFailure("attribute_unavailable");
  }
  target.set(key, value);
}

function resolveConditionValue(
  key: string,
  values: ReadonlyMap<string, ResolvedValue>,
  catalog: ReadonlyMap<string, PolicyAttributeDefinition>,
): ResolvedValue {
  const definition = catalog.get(key);
  if (!definition) throw new EvaluationFailure("invalid_policy_state");
  const value = values.get(key) ?? missing;
  if (value === unavailable) throw new EvaluationFailure("attribute_unavailable");
  if (value === missing && !new Set(["missing_possible", "nullable_and_missing"]).has(definition.nullSemantics)) {
    throw new EvaluationFailure("attribute_unavailable");
  }
  return value;
}

function remainingMs(startedAt: number): number {
  return POLICY_EVALUATOR_LIMITS.maxEvaluationMs - (Date.now() - startedAt);
}

async function evaluateConditions(input: {
  readonly definition: PolicyDefinition;
  readonly values: ReadonlyMap<string, ResolvedValue>;
  readonly catalog: ReadonlyMap<string, PolicyAttributeDefinition>;
  readonly resolver?: PolicyRelationshipResolver;
  readonly request: PermissionEvaluationRequest;
  readonly startedAt: number;
  readonly counters: { conditions: number; relationshipChecks: number; nodes: number; edges: number };
}): Promise<boolean> {
  for (const condition of input.definition.conditions) {
    input.counters.conditions += 1;
    if (input.counters.conditions > POLICY_EVALUATOR_LIMITS.maxConditions || remainingMs(input.startedAt) <= 0) {
      throw new EvaluationFailure("evaluation_limit_exceeded");
    }
    if (condition.kind === "related_exists") {
      if (!input.resolver || !input.request.resource.resourceId || !input.definition.relationshipRevision) {
        throw new EvaluationFailure("dependency_unavailable");
      }
      input.counters.relationshipChecks += 1;
      if (input.counters.relationshipChecks > POLICY_EVALUATOR_LIMITS.maxRelationshipChecks) {
        throw new EvaluationFailure("evaluation_limit_exceeded");
      }
      const timeout = remainingMs(input.startedAt);
      if (timeout <= 0) throw new EvaluationFailure("evaluation_limit_exceeded");
      const controller = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let resolution: RelatedResourceResolution;
      try {
        resolution = await Promise.race([
          input.resolver.exists({
            tenantId: input.request.actor.tenantId,
            resourceType: input.request.resource.resourceType,
            resourceId: input.request.resource.resourceId,
            condition,
            relationshipRevision: input.definition.relationshipRevision,
            ...(input.definition.fieldSchemaRevision === undefined ? {} : { fieldSchemaRevision: input.definition.fieldSchemaRevision }),
            budget: input.definition.traversalBudget,
            signal: controller.signal,
          }),
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => {
              controller.abort();
              reject(new EvaluationFailure("evaluation_limit_exceeded"));
            }, timeout);
          }),
        ]);
      } catch (error) {
        if (error instanceof EvaluationFailure) throw error;
        throw new EvaluationFailure("dependency_unavailable");
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }
      if (!Number.isSafeInteger(resolution.nodesVisited) || resolution.nodesVisited < 0 ||
        !Number.isSafeInteger(resolution.edgesVisited) || resolution.edgesVisited < 0) {
        throw new EvaluationFailure("invalid_policy_state");
      }
      input.counters.nodes += resolution.nodesVisited;
      input.counters.edges += resolution.edgesVisited;
      if (input.counters.nodes > POLICY_EVALUATOR_LIMITS.maxRelationshipNodes ||
        input.counters.edges > POLICY_EVALUATOR_LIMITS.maxRelationshipEdges) {
        throw new EvaluationFailure("evaluation_limit_exceeded");
      }
      if (!resolution.exists) return false;
      continue;
    }

    if (condition.kind === "attribute_compare") {
      const left = resolveConditionValue(condition.leftAttribute, input.values, input.catalog);
      const right = resolveConditionValue(condition.rightAttribute, input.values, input.catalog);
      if (left === missing || left === null || right === missing || right === null) return false;
      if (condition.operator === "overlaps") {
        if (!Array.isArray(left) || !Array.isArray(right)) throw new EvaluationFailure("attribute_unavailable");
        if (!left.some((value) => right.includes(value))) return false;
      } else if (!compare(left, condition.operator, right)) {
        return false;
      }
      continue;
    }

    const value = resolveConditionValue(condition.attribute, input.values, input.catalog);
    if (condition.kind === "presence") {
      const matched = condition.test === "is_null" ? value === null : value === missing;
      if (!matched) return false;
    } else {
      if (value === missing || value === null || !compare(value, condition.operator, condition.value)) return false;
    }
  }
  return true;
}

function makeAttributeValues(input: {
  readonly request: PermissionEvaluationRequest;
  readonly snapshot: PolicyAttributeSnapshot;
  readonly evaluatedAt: string;
  readonly catalog: ReadonlyMap<string, PolicyAttributeDefinition>;
  readonly startedAt: number;
}): Map<string, ResolvedValue> {
  const values = new Map<string, ResolvedValue>();
  const actor = input.request.actor;
  const fixed: Record<string, unknown> = {
    "subject.actorId": actor.actorId,
    "subject.membershipId": actor.membershipId,
    "subject.membershipType": actor.membershipType ?? "standard",
    "subject.assurance": actor.assurance,
    "resource.tenantId": input.request.resource.tenantId,
    "environment.evaluatedAt": input.evaluatedAt,
    "action.name": input.request.action,
  };
  for (const [key, value] of Object.entries(fixed)) {
    if (value !== undefined) setAttribute(values, key, value, input.catalog);
  }

  const capturedAt = parseInstant(input.snapshot.capturedAt);
  const evaluatedAt = parseInstant(input.evaluatedAt);
  if (capturedAt === undefined || evaluatedAt === undefined || capturedAt > evaluatedAt) {
    throw new EvaluationFailure("invalid_policy_state");
  }
  for (const [key, value] of Object.entries(input.snapshot.values)) {
    if (values.has(key)) throw new EvaluationFailure("invalid_policy_state");
    const definition = input.catalog.get(key);
    if (!definition) throw new EvaluationFailure("invalid_policy_state");
    if (definition.maxAgeSeconds !== undefined && evaluatedAt - capturedAt > definition.maxAgeSeconds * 1_000) {
      values.set(key, unavailable);
    } else {
      setAttribute(values, key, value, input.catalog);
    }
  }
  // request.resource.attributes are boundary data, never trusted policy facts.
  for (const key of input.snapshot.unavailableAttributes ?? []) {
    if (!input.catalog.has(key) || values.has(key)) throw new EvaluationFailure("invalid_policy_state");
    values.set(key, unavailable);
  }
  if (remainingMs(input.startedAt) <= 0) throw new EvaluationFailure("evaluation_limit_exceeded");
  return values;
}

function hasPermission(input: {
  readonly request: PermissionEvaluationRequest;
  readonly permissions: readonly TimedEffectivePermission[];
  readonly values: ReadonlyMap<string, ResolvedValue>;
  readonly evaluatedAt: number;
}): { allow: boolean; deny: boolean } {
  const definition = permissionDefinitionByAction.get(input.request.action);
  if (!definition || definition.resourceType !== input.request.resource.resourceType) return { allow: false, deny: false };
  const applicable = input.permissions.filter((permission) =>
    permission.permission === definition.key &&
    isEffective(permission.effectiveFrom, permission.effectiveUntil, input.evaluatedAt) &&
    scopeApplies(permission.scope, input.request, input.values, input.request.actor.membershipType === "guest"),
  );
  return {
    allow: applicable.some((permission) => permission.effect === "allow"),
    deny: applicable.some((permission) => permission.effect === "deny"),
  };
}

function hasAccessGrant(input: {
  readonly grants: readonly TimedAccessGrant[];
  readonly request: PermissionEvaluationRequest;
  readonly evaluatedAt: number;
}): boolean {
  return input.grants.some((grant) => {
    if (grant.tenantId !== input.request.actor.tenantId) throw new EvaluationFailure("invalid_policy_state");
    const start = parseInstant(grant.effectiveFrom);
    const end = grant.effectiveUntil === null ? Number.POSITIVE_INFINITY : parseInstant(grant.effectiveUntil);
    if (start === undefined || end === undefined || start >= end ||
      !["active", "revoked", "expired"].includes(grant.status)) {
      throw new EvaluationFailure("invalid_policy_state");
    }
    return grant.status === "active" &&
      grant.membershipId === input.request.actor.membershipId &&
      grant.resourceType === input.request.resource.resourceType &&
      grant.resourceId === input.request.resource.resourceId && grant.action === input.request.action &&
      start <= input.evaluatedAt && input.evaluatedAt < end;
  });
}

/**
 * Evaluate a validated policy/role snapshot. Precedence is fail-closed state checks,
 * explicit deny, explicit policy allow or RBAC allow, then default deny. Explicit
 * denies from either RBAC or policy always dominate all allows.
 */
export async function evaluatePolicy(input: EvaluatePolicyInput): Promise<PolicyEvaluationResult> {
  const startedAt = Date.now();
  let request: PermissionEvaluationRequest;
  try {
    if (!Value.Check(PermissionEvaluationRequestSchema, input.request)) return result("invalid_policy_state");
    request = input.request as PermissionEvaluationRequest;
    if (!Value.Check(PermissionEvaluationRequestSchema, request)) return result("invalid_policy_state");
    const evaluatedAt = parseInstant(input.evaluatedAt);
    if (evaluatedAt === undefined || !Number.isSafeInteger(input.policySnapshot.version) || input.policySnapshot.version < 1 ||
      input.policySnapshot.tenantId !== request.actor.tenantId ||
      input.attributeSnapshot.tenantId !== request.actor.tenantId ||
      request.resource.tenantId !== request.actor.tenantId) return result("invalid_policy_state");
    if ((request.expectedMembershipVersion !== undefined && request.expectedMembershipVersion !== request.actor.membershipVersion) ||
      (request.expectedPolicyVersion !== undefined && request.expectedPolicyVersion !== input.policySnapshot.version)) {
      return result("stale_version", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }
    if (request.actor.membershipType === "guest") {
      const guestExpiry = request.actor.guestExpiresAt === undefined
        ? undefined
        : parseInstant(request.actor.guestExpiresAt);
      if (guestExpiry === undefined || guestExpiry <= evaluatedAt) return result("membership_inactive", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }
    if (input.policySnapshot.status === "unavailable") return result("dependency_unavailable", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    if (input.policySnapshot.status === "missing") return result("invalid_policy_state", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    if (input.permissions.length > POLICY_EVALUATOR_LIMITS.maxPermissions || input.policySnapshot.policies.length > POLICY_EVALUATOR_LIMITS.maxPolicies ||
      (input.accessGrants?.length ?? 0) > POLICY_EVALUATOR_LIMITS.maxPermissions) {
      return result("evaluation_limit_exceeded", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }
    if (input.attributes && input.attributes.length > POLICY_EVALUATOR_LIMITS.maxAttributes ||
      (input.relationshipCatalog?.relationships.length ?? 0) > POLICY_EVALUATOR_LIMITS.maxRelationshipDefinitions ||
      (input.fieldCatalog?.fields.length ?? 0) > POLICY_EVALUATOR_LIMITS.maxFieldDefinitions) {
      return result("evaluation_limit_exceeded", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }
    const actionDefinition = permissionDefinitionByAction.get(request.action);
    if (!actionDefinition || actionDefinition.resourceType !== request.resource.resourceType) {
      return result("default_deny", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }
    for (const permission of input.permissions) {
      const start = permission.effectiveFrom === undefined ? Number.NEGATIVE_INFINITY : parseInstant(permission.effectiveFrom);
      const end = permission.effectiveUntil == null ? Number.POSITIVE_INFINITY : parseInstant(permission.effectiveUntil);
      if (start === undefined || end === undefined || start >= end) {
        return result("invalid_policy_state", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
      }
    }
    if (!validatePermissions(input.permissions)) {
      return result("invalid_policy_state", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }

    const definitions = validatePolicyAttributeCatalog(input.attributes ?? M09_POLICY_ATTRIBUTE_CATALOG);
    const catalog = new Map<string, PolicyAttributeDefinition>(definitions.map((attribute) => [attribute.key, attribute]));
    const values = makeAttributeValues({ request, snapshot: input.attributeSnapshot, evaluatedAt: input.evaluatedAt, catalog, startedAt });
    const permission = hasPermission({ request, permissions: input.permissions, values, evaluatedAt });
    const grantAllows = hasAccessGrant({ grants: input.accessGrants ?? [], request, evaluatedAt });
    const guestScopeAllows = request.actor.membershipType !== "guest" || (input.guestScopes ?? []).some((scope) => {
      const start = parseInstant(scope.effectiveFrom);
      const end = scope.effectiveUntil === null ? Number.POSITIVE_INFINITY : parseInstant(scope.effectiveUntil);
      if (start === undefined || end === undefined || start >= end) throw new EvaluationFailure("invalid_policy_state");
      return scope.resourceType === request.resource.resourceType && scope.action === request.action &&
        start <= evaluatedAt && evaluatedAt < end;
    });
    const counters = { conditions: 0, relationshipChecks: 0, nodes: 0, edges: 0 };
    let policyAllow = false;

    for (const candidate of input.policySnapshot.policies) {
      if (remainingMs(startedAt) <= 0) throw new EvaluationFailure("evaluation_limit_exceeded");
      let definition: PolicyDefinition;
      try {
        definition = validatePolicyDefinition({
          definition: candidate.definition,
          attributes: definitions,
          ...(input.relationshipCatalog === undefined ? {} : { relationshipCatalog: input.relationshipCatalog }),
          ...(input.fieldCatalog === undefined ? {} : { fieldCatalog: input.fieldCatalog }),
        });
      } catch (error) {
        if (error instanceof PolicyModelError) throw new EvaluationFailure("invalid_policy_state");
        throw error;
      }
      if (definition.tenantId !== request.actor.tenantId) throw new EvaluationFailure("invalid_policy_state");
      const policyStart = candidate.effectiveFrom === undefined ? Number.NEGATIVE_INFINITY : parseInstant(candidate.effectiveFrom);
      const policyEnd = candidate.effectiveUntil == null ? Number.POSITIVE_INFINITY : parseInstant(candidate.effectiveUntil);
      if (policyStart === undefined || policyEnd === undefined || policyStart >= policyEnd) throw new EvaluationFailure("invalid_policy_state");
      if (definition.status !== "active" || definition.resourceType !== request.resource.resourceType || definition.action !== request.action ||
        !isEffective(candidate.effectiveFrom, candidate.effectiveUntil, evaluatedAt)) continue;
      // An active, applicable policy must be evaluable in full before any allow is
      // returned. Missing facts therefore fail closed rather than becoming nonmatches.
      const matched = await evaluateConditions({
        definition,
        values,
        catalog,
        resolver: input.relationshipResolver,
        request,
        startedAt,
        counters,
      });
      if (!matched) continue;
      if (definition.effect === "deny") return result("explicit_deny", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
      policyAllow = true;
    }

    if (permission.deny) return result("explicit_deny", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    if (guestScopeAllows && (permission.allow || grantAllows || policyAllow || request.actor.membershipType === "guest")) {
      return result("allowed", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
    }
    return result("default_deny", { policyVersion: input.policySnapshot.version, membershipVersion: request.actor.membershipVersion });
  } catch (error) {
    const reason = error instanceof EvaluationFailure ? error.reason : "invalid_policy_state";
    return result(reason, {
      policyVersion: Number.isSafeInteger(input.policySnapshot.version) ? input.policySnapshot.version : undefined,
      membershipVersion: typeof (input.request as { actor?: ActorContext } | null)?.actor?.membershipVersion === "number"
        ? (input.request as { actor: ActorContext }).actor.membershipVersion
        : undefined,
    });
  }
}
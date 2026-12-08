/** Typed, bounded M09 policy-definition model. This module validates definitions only; it does not evaluate them. */
import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import { M09_CONTRACT_VERSION, M09ActionSchema, M09ResourceTypeSchema } from "./contracts.js";

const contractVersion = Type.Literal(M09_CONTRACT_VERSION);
const identifier = Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$" });
const revision = Type.String({ minLength: 1, maxLength: 128 });
const uuid = Type.String({ format: "uuid" });
const noAdditionalProperties = { additionalProperties: false } as const;

export const POLICY_MODEL_LIMITS = Object.freeze({
  maxConditions: 100,
  maxRelationshipDepth: 3,
  maxRelationshipNodes: 500,
  maxRelationshipEdges: 1_000,
  maxFanOutPerStep: 100,
  maxCollectionItems: 100,
});

export const PolicyValueTypeSchema = Type.Union([
  Type.Literal("string"),
  Type.Literal("number"),
  Type.Literal("boolean"),
  Type.Literal("string[]"),
  Type.Literal("number[]"),
  Type.Literal("boolean[]"),
]);
export type PolicyValueType = Static<typeof PolicyValueTypeSchema>;

export const PolicyAttributeCategorySchema = Type.Union([
  Type.Literal("subject"),
  Type.Literal("resource"),
  Type.Literal("action"),
  Type.Literal("environment"),
]);
export type PolicyAttributeCategory = Static<typeof PolicyAttributeCategorySchema>;

export const PolicyAttributeDefinitionSchema = Type.Object(
  {
    key: Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }),
    category: PolicyAttributeCategorySchema,
    valueType: PolicyValueTypeSchema,
    owner: Type.Union([Type.Literal("M01"), Type.Literal("M02"), Type.Literal("M04"), Type.Literal("M05"), Type.Literal("M09"), Type.Literal("M19")]),
    trustSource: Type.Union([
      Type.Literal("verified_identity"),
      Type.Literal("m09_membership_or_organization"),
      Type.Literal("owner_authorized_resource_projection"),
      Type.Literal("m04_published_relationship_revision"),
      Type.Literal("m05_published_field_schema"),
      Type.Literal("server_evaluation_context"),
      Type.Literal("m09_policy_operation"),
    ]),
    tenantScope: Type.Union([
      Type.Literal("verified_tenant"),
      Type.Literal("tenant_scoped_owner_projection"),
      Type.Literal("tenant_scoped_revision"),
      Type.Literal("server_only"),
    ]),
    freshness: Type.Union([
      Type.Literal("authoritative_request_read"),
      Type.Literal("owner_projection_versioned"),
      Type.Literal("revision_pinned"),
      Type.Literal("evaluation_snapshot"),
    ]),
    maxAgeSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 86_400 })),
    privacy: Type.Union([
      Type.Literal("public"),
      Type.Literal("internal"),
      Type.Literal("confidential"),
      Type.Literal("restricted"),
    ]),
    nullSemantics: Type.Union([
      Type.Literal("never_null"),
      Type.Literal("nullable"),
      Type.Literal("missing_possible"),
      Type.Literal("nullable_and_missing"),
    ]),
    allowedOperators: Type.Array(Type.String({ pattern: "^[a-z_]{1,32}$" }), { minItems: 1, maxItems: 12, uniqueItems: true }),
  },
  noAdditionalProperties,
);
export type PolicyAttributeDefinition = Static<typeof PolicyAttributeDefinitionSchema>;
const scalarValue = Type.Union([
  Type.String({ maxLength: 2_048 }),
  Type.Number(),
  Type.Boolean(),
]);
const collectionValue = Type.Array(scalarValue, { maxItems: POLICY_MODEL_LIMITS.maxCollectionItems });
const comparisonOperator = Type.Union([
  Type.Literal("eq"), Type.Literal("ne"), Type.Literal("gt"), Type.Literal("gte"),
  Type.Literal("lt"), Type.Literal("lte"), Type.Literal("in"), Type.Literal("not_in"),
]);

export const PolicyComparisonConditionSchema = Type.Object(
  {
    kind: Type.Literal("compare"),
    attribute: Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }),
    operator: comparisonOperator,
    value: Type.Union([scalarValue, collectionValue]),
  },
  noAdditionalProperties,
);
export const PolicyNullConditionSchema = Type.Object(
  {
    kind: Type.Literal("presence"),
    attribute: Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }),
    test: Type.Union([Type.Literal("is_null"), Type.Literal("is_missing")]),
  },
  noAdditionalProperties,
);

/** Compares two catalogued trusted facts, for example subject teamIds overlapping resource teamIds. */
export const PolicyAttributeComparisonConditionSchema = Type.Object(
  {
    kind: Type.Literal("attribute_compare"),
    leftAttribute: Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }),
    operator: Type.Union([Type.Literal("eq"), Type.Literal("ne"), Type.Literal("overlaps")]),
    rightAttribute: Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }),
  },
  noAdditionalProperties,
);

export const PolicyRelationshipPathSchema = Type.Object(
  {
    relationKey: identifier,
    direction: Type.Union([Type.Literal("outgoing"), Type.Literal("incoming")]),
  },
  noAdditionalProperties,
);
export const PolicyRelatedExistsConditionSchema = Type.Object(
  {
    kind: Type.Literal("related_exists"),
    path: Type.Array(PolicyRelationshipPathSchema, { minItems: 1, maxItems: POLICY_MODEL_LIMITS.maxRelationshipDepth }),
    targetObjectType: M09ResourceTypeSchema,
    targetAttribute: Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }),
    operator: comparisonOperator,
    value: Type.Union([scalarValue, collectionValue]),
  },
  noAdditionalProperties,
);

export const PolicyConditionSchema = Type.Union([
  PolicyComparisonConditionSchema,
  PolicyNullConditionSchema,
  PolicyAttributeComparisonConditionSchema,
  PolicyRelatedExistsConditionSchema,
]);
export type PolicyCondition = Static<typeof PolicyConditionSchema>;

export const PolicyTraversalBudgetSchema = Type.Object(
  {
    maxDepth: Type.Integer({ minimum: 1, maximum: POLICY_MODEL_LIMITS.maxRelationshipDepth }),
    maxNodes: Type.Integer({ minimum: 1, maximum: POLICY_MODEL_LIMITS.maxRelationshipNodes }),
    maxEdges: Type.Integer({ minimum: 1, maximum: POLICY_MODEL_LIMITS.maxRelationshipEdges }),
    maxFanOutPerStep: Type.Integer({ minimum: 1, maximum: POLICY_MODEL_LIMITS.maxFanOutPerStep }),
  },
  noAdditionalProperties,
);
export type PolicyTraversalBudget = Static<typeof PolicyTraversalBudgetSchema>;

export const PolicyDefinitionSchema = Type.Object(
  {
    contractVersion,
    tenantId: uuid,
    policyId: identifier,
    version: Type.Integer({ minimum: 1 }),
    status: Type.Union([Type.Literal("draft"), Type.Literal("active"), Type.Literal("retired")]),
    resourceType: M09ResourceTypeSchema,
    action: M09ActionSchema,
    effect: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
    /** Conditions have implicit ALL semantics; no arbitrary scripts or caller-defined operators. */
    conditions: Type.Array(PolicyConditionSchema, { maxItems: POLICY_MODEL_LIMITS.maxConditions }),
    traversalBudget: PolicyTraversalBudgetSchema,
    relationshipRevision: Type.Optional(revision),
    fieldSchemaRevision: Type.Optional(revision),
  },
  noAdditionalProperties,
);
export type PolicyDefinition = Static<typeof PolicyDefinitionSchema>;

/** Narrow, owner-approved metadata projection; not a persistence/table interface. */
export interface PolicyRelationshipDefinition {
  readonly relationKey: string;
  readonly fromObjectType: string;
  readonly toObjectType: string;
  readonly status: "published" | "retired";
  readonly revision: string;
}

/** Supplies published M04 relationship metadata already scoped to one verified tenant/revision. */
export interface PolicyRelationshipCatalog {
  readonly tenantId: string;
  readonly revision: string;
  readonly relationships: readonly PolicyRelationshipDefinition[];
}

/** M05 remains authoritative for field type and sensitivity; M09 consumes only this projection. */
export interface PolicyFieldAttributeMetadata {
  readonly key: string;
  readonly objectType: string;
  readonly valueType: PolicyValueType;
  readonly privacy: PolicyAttributeDefinition["privacy"];
  readonly nullable: boolean;
  readonly schemaRevision: string;
}

export interface PolicyFieldMetadataCatalog {
  readonly tenantId: string;
  readonly revision: string;
  readonly fields: readonly PolicyFieldAttributeMetadata[];
}

export type PolicyModelErrorCode =
  | "invalid_definition"
  | "invalid_attribute_catalog"
  | "unknown_attribute"
  | "type_mismatch"
  | "unsupported_operator"
  | "invalid_null_condition"
  | "unsafe_attribute_source"
  | "cross_tenant_reference"
  | "unknown_relationship"
  | "inactive_relationship"
  | "relationship_path_mismatch"
  | "traversal_limit_exceeded"
  | "stale_revision";

export class PolicyModelError extends Error {
  constructor(readonly code: PolicyModelErrorCode) {
    super(`Policy model is invalid (${code}).`);
    this.name = "PolicyModelError";
  }
}

const comparisonOperators = new Set(["eq", "ne", "gt", "gte", "lt", "lte", "in", "not_in"]);
const trustedSources = new Set([
  "verified_identity",
  "m09_membership_or_organization",
  "owner_authorized_resource_projection",
  "m04_published_relationship_revision",
  "m05_published_field_schema",
  "server_evaluation_context",
  "m09_policy_operation",
]);

function matchesValueType(value: unknown, type: PolicyValueType): boolean {
  if (type.endsWith("[]")) {
    if (!Array.isArray(value)) return false;
    const itemType = type.slice(0, -2);
    return value.every((item) => matchesValueType(item, itemType as PolicyValueType));
  }
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === "boolean";
}

function ensureConditionValue(
  condition: Extract<PolicyCondition, { kind: "compare" | "related_exists" }>,
  attribute: PolicyAttributeDefinition,
): void {
  const { operator, value } = condition;
  if (!attribute.allowedOperators.includes(operator)) throw new PolicyModelError("unsupported_operator");
  if (operator === "in" || operator === "not_in") {
    if (!Array.isArray(value) || value.length > POLICY_MODEL_LIMITS.maxCollectionItems || !value.every((item) => matchesValueType(item, attribute.valueType.endsWith("[]") ? attribute.valueType.slice(0, -2) as PolicyValueType : attribute.valueType))) {
      throw new PolicyModelError("type_mismatch");
    }
    return;
  }
  if (Array.isArray(value) || !matchesValueType(value, attribute.valueType)) throw new PolicyModelError("type_mismatch");
  if (["gt", "gte", "lt", "lte"].includes(operator) && !["string", "number"].includes(attribute.valueType)) {
    throw new PolicyModelError("type_mismatch");
  }
}

function relationshipPathTarget(
  startType: string,
  path: readonly { relationKey: string; direction: "incoming" | "outgoing" }[],
  catalog: PolicyRelationshipCatalog,
): string {
  let currentType = startType;
  const seenKeys = new Set<string>();
  for (const step of path) {
    if (seenKeys.has(step.relationKey)) throw new PolicyModelError("relationship_path_mismatch");
    seenKeys.add(step.relationKey);
    const relationship = catalog.relationships.find((candidate) => candidate.relationKey === step.relationKey);
    if (!relationship) throw new PolicyModelError("unknown_relationship");
    if (relationship.status !== "published") throw new PolicyModelError("inactive_relationship");
    if (relationship.revision !== catalog.revision) throw new PolicyModelError("stale_revision");
    const from = step.direction === "outgoing" ? relationship.fromObjectType : relationship.toObjectType;
    const to = step.direction === "outgoing" ? relationship.toObjectType : relationship.fromObjectType;
    if (from !== currentType) throw new PolicyModelError("relationship_path_mismatch");
    currentType = to;
  }
  return currentType;
}

function validateAttributeMetadata(attribute: PolicyAttributeDefinition): void {
  const validSource = (() => {
    switch (attribute.trustSource) {
      case "verified_identity":
      case "m09_membership_or_organization":
        return attribute.owner === "M09" && attribute.category === "subject" && attribute.tenantScope === "verified_tenant" && attribute.freshness === "authoritative_request_read";
      case "owner_authorized_resource_projection":
        return ["M01", "M02"].includes(attribute.owner) && attribute.category === "resource" && attribute.tenantScope === "tenant_scoped_owner_projection" && attribute.freshness === "owner_projection_versioned";
      case "m04_published_relationship_revision":
        return attribute.owner === "M04" && attribute.category === "resource" && attribute.tenantScope === "tenant_scoped_revision" && attribute.freshness === "revision_pinned";
      case "m05_published_field_schema":
        return attribute.owner === "M05" && attribute.category === "resource" && attribute.tenantScope === "tenant_scoped_revision" && attribute.freshness === "revision_pinned";
      case "server_evaluation_context":
        return attribute.owner === "M19" && ["environment", "action"].includes(attribute.category) && attribute.tenantScope === "server_only" && attribute.freshness === "evaluation_snapshot";
      case "m09_policy_operation":
        return attribute.owner === "M09" && attribute.category === "action" && attribute.tenantScope === "verified_tenant" && attribute.freshness === "authoritative_request_read";
    }
  })();
  if (!validSource) throw new PolicyModelError("unsafe_attribute_source");
}

/** Validate trusted-source metadata and uniqueness independently of any policy condition. */
export function validatePolicyAttributeCatalog(attributes: readonly unknown[]): readonly PolicyAttributeDefinition[] {
  if (attributes.length > 500) throw new PolicyModelError("traversal_limit_exceeded");
  const seen = new Set<string>();
  const validated: PolicyAttributeDefinition[] = [];
  for (const candidate of attributes) {
    if (!Value.Check(PolicyAttributeDefinitionSchema, candidate)) throw new PolicyModelError("invalid_attribute_catalog");
    const attribute = candidate as PolicyAttributeDefinition;
    if (seen.has(attribute.key)) throw new PolicyModelError("invalid_attribute_catalog");
    if (!trustedSources.has(attribute.trustSource)) throw new PolicyModelError("unsafe_attribute_source");
    validateAttributeMetadata(attribute);
    seen.add(attribute.key);
    validated.push(attribute);
  }
  return validated;
}

/** Validate a policy definition against trusted, owner-provided metadata snapshots. */
export function validatePolicyDefinition(input: {
  readonly definition: unknown;
  readonly attributes: readonly PolicyAttributeDefinition[];
  readonly relationshipCatalog?: PolicyRelationshipCatalog;
  readonly fieldCatalog?: PolicyFieldMetadataCatalog;
}): PolicyDefinition {
  if (!Value.Check(PolicyDefinitionSchema, input.definition)) throw new PolicyModelError("invalid_definition");
  const definition = input.definition as PolicyDefinition;
  if (definition.conditions.length > POLICY_MODEL_LIMITS.maxConditions) throw new PolicyModelError("traversal_limit_exceeded");

  const attributeMap = new Map(validatePolicyAttributeCatalog(input.attributes).map((attribute) => [attribute.key, attribute]));

  const relatedConditions = definition.conditions.filter((condition) => condition.kind === "related_exists");
  if (relatedConditions.length && (!input.relationshipCatalog || input.relationshipCatalog.tenantId !== definition.tenantId)) {
    throw new PolicyModelError("cross_tenant_reference");
  }
  if (relatedConditions.length && definition.relationshipRevision !== input.relationshipCatalog?.revision) {
    throw new PolicyModelError("stale_revision");
  }
  if (definition.fieldSchemaRevision && input.fieldCatalog && (
    input.fieldCatalog.tenantId !== definition.tenantId
  )) throw new PolicyModelError("cross_tenant_reference");
  if (definition.fieldSchemaRevision && input.fieldCatalog && input.fieldCatalog.revision !== definition.fieldSchemaRevision) {
    throw new PolicyModelError("stale_revision");
  }

  for (const condition of definition.conditions) {
    if (condition.kind === "attribute_compare") {
      const left = attributeMap.get(condition.leftAttribute);
      const right = attributeMap.get(condition.rightAttribute);
      if (!left || !right) throw new PolicyModelError("unknown_attribute");
      const compatible = condition.operator === "overlaps"
        ? left.valueType.endsWith("[]") && left.valueType === right.valueType
        : left.valueType === right.valueType && !left.valueType.endsWith("[]");
      if (!compatible || !left.allowedOperators.includes(condition.operator) || !right.allowedOperators.includes(condition.operator)) {
        throw new PolicyModelError("unsupported_operator");
      }
      continue;
    }
    if (condition.kind === "presence") {
      const attribute = attributeMap.get(condition.attribute);
      if (!attribute) throw new PolicyModelError("unknown_attribute");
      if (condition.test === "is_null" && !["nullable", "nullable_and_missing"].includes(attribute.nullSemantics)) {
        throw new PolicyModelError("invalid_null_condition");
      }
      if (condition.test === "is_missing" && !["missing_possible", "nullable_and_missing"].includes(attribute.nullSemantics)) throw new PolicyModelError("invalid_null_condition");
      if (!attribute.allowedOperators.includes(condition.test)) throw new PolicyModelError("unsupported_operator");
      continue;
    }

    if (condition.kind === "compare") {
      const attribute = attributeMap.get(condition.attribute);
      if (!attribute) throw new PolicyModelError("unknown_attribute");
      ensureConditionValue(condition, attribute);
      continue;
    }

    const relationships = input.relationshipCatalog!;
    if (condition.path.length > definition.traversalBudget.maxDepth) throw new PolicyModelError("traversal_limit_exceeded");
    const targetType = relationshipPathTarget(definition.resourceType, condition.path, relationships);
    if (targetType !== condition.targetObjectType) throw new PolicyModelError("relationship_path_mismatch");
    const targetAttribute = attributeMap.get(condition.targetAttribute);
    if (!targetAttribute || targetAttribute.category !== "resource") throw new PolicyModelError("unknown_attribute");
    ensureConditionValue(condition, targetAttribute);
    if (definition.traversalBudget.maxNodes > POLICY_MODEL_LIMITS.maxRelationshipNodes ||
      definition.traversalBudget.maxEdges > POLICY_MODEL_LIMITS.maxRelationshipEdges ||
      definition.traversalBudget.maxFanOutPerStep > POLICY_MODEL_LIMITS.maxFanOutPerStep) {
      throw new PolicyModelError("traversal_limit_exceeded");
    }
  }

  if (input.fieldCatalog) {
    if (input.fieldCatalog.tenantId !== definition.tenantId) throw new PolicyModelError("cross_tenant_reference");
    if (definition.fieldSchemaRevision && input.fieldCatalog.revision !== definition.fieldSchemaRevision) throw new PolicyModelError("stale_revision");
    for (const field of input.fieldCatalog.fields) {
      const key = `resource.field.${field.key}`;
      const definitionAttribute = attributeMap.get(key);
      if (definitionAttribute && field.objectType === definition.resourceType && (
        definitionAttribute.valueType !== field.valueType ||
        definitionAttribute.privacy !== field.privacy ||
        !definition.fieldSchemaRevision || field.schemaRevision !== definition.fieldSchemaRevision
      )) throw new PolicyModelError("stale_revision");
    }
  }

  for (const condition of definition.conditions) {
    const keys = condition.kind === "attribute_compare"
      ? [condition.leftAttribute, condition.rightAttribute]
      : [condition.kind === "related_exists" ? condition.targetAttribute : condition.attribute];
    for (const key of keys) {
      if (!key.startsWith("resource.field.")) continue;
      if (!input.fieldCatalog || !definition.fieldSchemaRevision) throw new PolicyModelError("stale_revision");
      const objectType = condition.kind === "related_exists" ? condition.targetObjectType : definition.resourceType;
      const fieldKey = key.slice("resource.field.".length);
      const field = input.fieldCatalog.fields.find((candidate) => candidate.objectType === objectType && candidate.key === fieldKey);
      const attribute = attributeMap.get(key);
      if (!field || !attribute) throw new PolicyModelError("unknown_attribute");
      if (field.schemaRevision !== definition.fieldSchemaRevision || field.valueType !== attribute.valueType || field.privacy !== attribute.privacy) {
        throw new PolicyModelError("stale_revision");
      }
    }
  }

  return definition;
}

/** Built-in facts only; dynamic resource fields must come from an exact M05 projection. */
export const M09_POLICY_ATTRIBUTE_CATALOG: readonly PolicyAttributeDefinition[] = Object.freeze([
  { key: "subject.actorId", category: "subject", valueType: "string", owner: "M09", trustSource: "verified_identity", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "confidential", nullSemantics: "never_null", allowedOperators: ["eq", "ne", "in", "not_in"] },
  { key: "subject.membershipId", category: "subject", valueType: "string", owner: "M09", trustSource: "m09_membership_or_organization", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "confidential", nullSemantics: "never_null", allowedOperators: ["eq", "ne", "in", "not_in"] },
  { key: "subject.membershipType", category: "subject", valueType: "string", owner: "M09", trustSource: "m09_membership_or_organization", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "internal", nullSemantics: "never_null", allowedOperators: ["eq", "ne", "in", "not_in"] },
  { key: "subject.membership.effectiveFrom", category: "subject", valueType: "string", owner: "M09", trustSource: "m09_membership_or_organization", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "confidential", nullSemantics: "never_null", allowedOperators: ["eq", "gt", "gte", "lt", "lte"] },
  { key: "subject.membership.effectiveUntil", category: "subject", valueType: "string", owner: "M09", trustSource: "m09_membership_or_organization", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "confidential", nullSemantics: "nullable", allowedOperators: ["eq", "gt", "gte", "lt", "lte", "is_null"] },
  { key: "subject.organizationIds", category: "subject", valueType: "string[]", owner: "M09", trustSource: "m09_membership_or_organization", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "confidential", nullSemantics: "never_null", allowedOperators: ["in", "not_in", "overlaps"] },
  { key: "subject.teamIds", category: "subject", valueType: "string[]", owner: "M09", trustSource: "m09_membership_or_organization", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "confidential", nullSemantics: "never_null", allowedOperators: ["in", "not_in", "overlaps"] },
  { key: "subject.assurance", category: "subject", valueType: "string", owner: "M09", trustSource: "verified_identity", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "restricted", nullSemantics: "nullable_and_missing", allowedOperators: ["eq", "ne", "in", "not_in", "is_null", "is_missing"] },
  { key: "resource.tenantId", category: "resource", valueType: "string", owner: "M01", trustSource: "owner_authorized_resource_projection", tenantScope: "tenant_scoped_owner_projection", freshness: "owner_projection_versioned", privacy: "internal", nullSemantics: "never_null", allowedOperators: ["eq", "ne"] },
  { key: "resource.ownerId", category: "resource", valueType: "string", owner: "M01", trustSource: "owner_authorized_resource_projection", tenantScope: "tenant_scoped_owner_projection", freshness: "owner_projection_versioned", privacy: "confidential", nullSemantics: "nullable_and_missing", allowedOperators: ["eq", "ne", "in", "not_in", "is_null", "is_missing"] },
  { key: "resource.teamIds", category: "resource", valueType: "string[]", owner: "M01", trustSource: "owner_authorized_resource_projection", tenantScope: "tenant_scoped_owner_projection", freshness: "owner_projection_versioned", privacy: "confidential", nullSemantics: "nullable_and_missing", allowedOperators: ["in", "not_in", "is_null", "is_missing", "overlaps"] },
  { key: "resource.organizationIds", category: "resource", valueType: "string[]", owner: "M01", trustSource: "owner_authorized_resource_projection", tenantScope: "tenant_scoped_owner_projection", freshness: "owner_projection_versioned", privacy: "confidential", nullSemantics: "nullable_and_missing", allowedOperators: ["in", "not_in", "is_null", "is_missing", "overlaps"] },
  { key: "resource.createdAt", category: "resource", valueType: "string", owner: "M01", trustSource: "owner_authorized_resource_projection", tenantScope: "tenant_scoped_owner_projection", freshness: "owner_projection_versioned", privacy: "internal", nullSemantics: "never_null", allowedOperators: ["eq", "ne", "gt", "gte", "lt", "lte"] },
  { key: "environment.evaluatedAt", category: "environment", valueType: "string", owner: "M19", trustSource: "server_evaluation_context", tenantScope: "server_only", freshness: "evaluation_snapshot", privacy: "internal", nullSemantics: "never_null", allowedOperators: ["eq", "gt", "gte", "lt", "lte"] },
  { key: "action.name", category: "action", valueType: "string", owner: "M09", trustSource: "m09_policy_operation", tenantScope: "verified_tenant", freshness: "authoritative_request_read", privacy: "internal", nullSemantics: "never_null", allowedOperators: ["eq", "in"] },
]);

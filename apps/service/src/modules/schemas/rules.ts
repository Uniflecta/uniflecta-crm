import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import type { M08RevisionReference } from "../expression-engine/contracts.js";
import { M08RevisionReferenceSchema } from "../expression-engine/contracts.js";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import { decideM05FieldAccess, requireM05Authorization } from "../../security/authorization.js";
import type { OperationContext } from "../../security/operation-context.js";
import { M05SchemaRevisionSnapshotSchema, type M05SchemaRevisionSnapshot } from "./contracts.js";
import type { M05FieldDefinition } from "./field-definitions.js";
import { normalizeM05FieldValue, type M05CanonicalValue } from "./type-system.js";

const MAX_DEPENDENCIES = 32;
const MAX_CHOICES = 256;
const UUID = { format: "uuid" } as const;

/** Opaque, immutable M08 rule pin; no expression source or executable content is accepted. */
export const M05ExpressionRuleSchema = Type.Object({
  version: Type.Literal(1),
  definition: M08RevisionReferenceSchema,
  dependencies: Type.Array(Type.String(UUID), { maxItems: MAX_DEPENDENCIES }),
}, { additionalProperties: false });
export type M05ExpressionRule = Static<typeof M05ExpressionRuleSchema>;

export const M05ChoiceResolutionSchema = Type.Object({
  schemaId: Type.String(UUID),
  revisionId: Type.String(UUID),
  revision: Type.Integer({ minimum: 1 }),
  fieldId: Type.String(UUID),
  options: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { maxItems: MAX_CHOICES }),
}, { additionalProperties: false });
export type M05ChoiceResolution = Static<typeof M05ChoiceResolutionSchema>;

export type M05RuleResultType = "boolean" | "choice_ids";

/** Narrow M08-owned adapter. M05 never interprets expression source or executes it itself. */
export interface M05ExpressionRuleOperations {
  validateDefinition(input: {
    readonly context: OperationContext;
    readonly definition: M08RevisionReference;
    readonly expectedResult: M05RuleResultType;
    readonly schemaId: string;
    readonly schemaRevisionId: string;
    readonly schemaRevision: number;
    readonly fieldId: string;
    readonly dependencyFieldIds: readonly string[];
  }): Promise<boolean>;
  evaluateBoolean(input: {
    readonly context: OperationContext;
    readonly definition: M08RevisionReference;
    readonly projection: Readonly<Record<string, M05CanonicalValue>>;
    readonly schemaId: string;
    readonly schemaRevisionId: string;
    readonly schemaRevision: number;
  }): Promise<boolean>;
  evaluateChoiceIds(input: {
    readonly context: OperationContext;
    readonly definition: M08RevisionReference;
    readonly projection: Readonly<Record<string, M05CanonicalValue>>;
    readonly schemaId: string;
    readonly schemaRevisionId: string;
    readonly schemaRevision: number;
  }): Promise<readonly string[]>;
}

export class M05RuleDependencyUnavailableError extends Error {
  constructor() {
    super("M05 rule dependency is unavailable.");
    this.name = "M05RuleDependencyUnavailableError";
  }
}

/** Canonicalize a closed rule definition before it is attached to a draft field. */
export function normalizeM05ExpressionRule(input: unknown): M05ExpressionRule {
  if (!Value.Check(M05ExpressionRuleSchema, input)) throw new TypeError("M05 expression rule definition is invalid.");
  const rule = input as M05ExpressionRule;
  const dependencies = rule.dependencies.map((id) => id.toLowerCase());
  if (new Set(dependencies).size !== dependencies.length) throw new TypeError("M05 expression rule definition is invalid.");
  return Object.freeze({
    version: 1,
    definition: Object.freeze({ ...rule.definition }),
    dependencies: Object.freeze([...dependencies].sort()),
  }) as M05ExpressionRule;
}

/**
 * Validate one rule against M08 before publication. A missing or malformed owner adapter is a
 * hard failure; callers must not treat a typed reference alone as a validated expression.
 */
export async function validateM05ExpressionRule(
  input: Parameters<M05ExpressionRuleOperations["validateDefinition"]>[0],
  operations: M05ExpressionRuleOperations | undefined,
): Promise<void> {
  if (!operations) throw new M05RuleDependencyUnavailableError();
  let valid: unknown;
  try { valid = await operations.validateDefinition(input); } catch { throw new M05RuleDependencyUnavailableError(); }
  if (valid !== true) throw new M05RuleDependencyUnavailableError();
}

/** Validate every typed rule pin and dependency against a candidate exact schema revision. */
export async function validateM05SchemaRules(input: {
  readonly context: OperationContext;
  readonly schema: M05SchemaRevisionSnapshot;
  readonly rules?: M05ExpressionRuleOperations;
}): Promise<void> {
  const { schema, context, rules } = input;
  if (!Value.Check(M05SchemaRevisionSnapshotSchema, schema) || !schema.valid) {
    throw new M05RuleDependencyUnavailableError();
  }
  const fields = new Map(schema.fields.map((field) => [field.fieldId.toLowerCase(), field]));
  for (const field of schema.fields) {
    for (const [rule, expectedResult] of [
      [field.choiceRule, "choice_ids"],
      [field.requiredRule, "boolean"],
    ] as const) {
      if (!rule) continue;
      if (rule.dependencies.includes(field.fieldId.toLowerCase()) ||
          rule.dependencies.some((id) => !fields.has(id.toLowerCase()))) {
        throw new M05RuleDependencyUnavailableError();
      }
      await validateM05ExpressionRule({
        context,
        definition: rule.definition,
        expectedResult,
        schemaId: schema.revision.schemaId,
        schemaRevisionId: schema.revision.id,
        schemaRevision: schema.revision.revision,
        fieldId: field.fieldId,
        dependencyFieldIds: rule.dependencies,
      }, rules);
    }
  }
}

/** Resolve static or M08-filtered choices against one authorized exact schema snapshot. */
export async function resolveM05FieldChoices(input: {
  readonly context: OperationContext;
  readonly policy: AuthorizationPolicy;
  readonly schema: M05SchemaRevisionSnapshot;
  readonly schemaId: string;
  readonly revision: number;
  readonly fieldId: string;
  /** Owner-resolved M04 values keyed by stable field ID; never caller-submitted option data. */
  readonly recordValues?: Readonly<Record<string, unknown>>;
  readonly rules?: M05ExpressionRuleOperations;
}): Promise<M05ChoiceResolution> {
  const { schema, context, policy, schemaId, revision } = input;
  if (!Value.Check(M05SchemaRevisionSnapshotSchema, schema) ||
      schema.revision.status !== "published" || !schema.valid ||
      schema.revision.schemaId.toLowerCase() !== schemaId.toLowerCase() || schema.revision.revision !== revision) {
    throw new M05RuleDependencyUnavailableError();
  }
  const actor = context.actor;
  if (!actor) throw new M05RuleDependencyUnavailableError();
  const field = schema.fields.find((item) => item.fieldId.toLowerCase() === input.fieldId.toLowerCase());
  if (!field || field.deprecated) throw new M05RuleDependencyUnavailableError();
  await requireM05Authorization(actor, policy, "fields:choices", "schema", { resourceId: schemaId });
  await requireM05Authorization(actor, policy, "fields:choices", "schema_field", { resourceId: field.fieldId });
  let targetDecision;
  try {
    targetDecision = await decideM05FieldAccess(actor, policy, { operation: "read", fieldId: field.fieldId, schemaId });
  } catch { throw new M05RuleDependencyUnavailableError(); }
  if (targetDecision.effect !== "allow") throw new M05RuleDependencyUnavailableError();
  const configured = configuredChoiceIds(field);
  if (!field.choiceRule) return choiceResult(schema, field, configured);
  if (!input.rules) throw new M05RuleDependencyUnavailableError();
  await validateM05ExpressionRule({
    context,
    definition: field.choiceRule.definition,
    expectedResult: "choice_ids",
    schemaId,
    schemaRevisionId: schema.revision.id,
    schemaRevision: revision,
    fieldId: field.fieldId,
    dependencyFieldIds: field.choiceRule.dependencies,
  }, input.rules);
  const projection = await authorizedProjection(input, field.choiceRule, input.recordValues ?? {});
  let resolved: unknown;
  try {
    resolved = await input.rules.evaluateChoiceIds({
      context,
      definition: field.choiceRule.definition,
      projection,
      schemaId,
      schemaRevisionId: schema.revision.id,
      schemaRevision: revision,
    });
  } catch { throw new M05RuleDependencyUnavailableError(); }
  if (!Array.isArray(resolved) || resolved.length > MAX_CHOICES ||
      resolved.some((item) => typeof item !== "string" || !configured.includes(item)) ||
      new Set(resolved).size !== resolved.length) {
    throw new M05RuleDependencyUnavailableError();
  }
  const selected = new Set(resolved as string[]);
  return choiceResult(schema, field, configured.filter((option) => selected.has(option)));
}

/** Static option IDs are the immutable allowlist; dynamic rules may only filter that set. */
export function configuredChoiceIds(field: Pick<M05FieldDefinition, "typeKey" | "typeConfiguration">): readonly string[] {
  const key = field.typeKey === "enumeration" ? "values" : "options";
  if (field.typeKey !== "enumeration" && field.typeKey !== "single_select" && field.typeKey !== "multi_select") {
    throw new M05RuleDependencyUnavailableError();
  }
  const values = field.typeConfiguration[key];
  if (!Array.isArray(values) || values.length > MAX_CHOICES || values.some((value) => typeof value !== "string")) {
    throw new M05RuleDependencyUnavailableError();
  }
  return values as string[];
}

/** Check a normalized selected value against the authoritative resolved option list. */
export function isM05ChoiceValueAllowed(field: Pick<M05FieldDefinition, "typeKey">, value: M05CanonicalValue, options: readonly string[]): boolean {
  if (value === null) return true;
  if (field.typeKey === "multi_select") return Array.isArray(value) && value.every((item) => typeof item === "string" && options.includes(item));
  return typeof value === "string" && options.includes(value);
}

async function authorizedProjection(
  input: Parameters<typeof resolveM05FieldChoices>[0],
  rule: M05ExpressionRule,
  recordValues: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, M05CanonicalValue>>> {
  const actor = input.context.actor;
  if (!actor) throw new M05RuleDependencyUnavailableError();
  const fields = new Map(input.schema.fields.map((field) => [field.fieldId.toLowerCase(), field]));
  if (!isPlainDataRecord(recordValues)) throw new M05RuleDependencyUnavailableError();
  const projection: Record<string, M05CanonicalValue> = {};
  for (const dependencyId of rule.dependencies) {
    const source = fields.get(dependencyId.toLowerCase());
    const descriptor = source ? Object.getOwnPropertyDescriptor(recordValues, source.fieldId) : undefined;
    if (!source || source.deprecated || !descriptor || !Object.hasOwn(descriptor, "value")) {
      throw new M05RuleDependencyUnavailableError();
    }
    let decision;
    try {
      decision = await decideM05FieldAccess(actor, input.policy, { operation: "read", fieldId: source.fieldId, schemaId: input.schemaId });
    } catch { throw new M05RuleDependencyUnavailableError(); }
    if (decision.effect !== "allow") throw new M05RuleDependencyUnavailableError();
    try {
      projection[source.fieldId] = normalizeM05FieldValue(source.typeKey, source.typeConfiguration, descriptor.value);
    } catch { throw new M05RuleDependencyUnavailableError(); }
  }
  return Object.freeze(projection);
}

function isPlainDataRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function choiceResult(schema: M05SchemaRevisionSnapshot, field: M05FieldDefinition, options: readonly string[]): M05ChoiceResolution {
  const result = {
    schemaId: schema.revision.schemaId,
    revisionId: schema.revision.id,
    revision: schema.revision.revision,
    fieldId: field.fieldId,
    options: [...options],
  };
  if (!Value.Check(M05ChoiceResolutionSchema, result)) throw new M05RuleDependencyUnavailableError();
  return Object.freeze({ ...result, options: Object.freeze([...options]) }) as M05ChoiceResolution;
}

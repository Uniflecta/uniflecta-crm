import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import { decideM05FieldAccess, requireM05Authorization } from "../../security/authorization.js";
import type { OperationContext } from "../../security/operation-context.js";
import { M05SchemaRevisionSnapshotSchema, type M05SchemaRevisionSnapshot } from "./contracts.js";
import {
  assertM05FieldWriteAllowed,
  type M05FieldDefinition,
  M05FieldDefinitionError,
} from "./field-definitions.js";
import { M05FieldTypeError, normalizeM05FieldValue, type M05CanonicalValue } from "./type-system.js";
import { validateM05FieldConstraints } from "./constraints.js";
import {
  configuredChoiceIds,
  isM05ChoiceValueAllowed,
  M05RuleDependencyUnavailableError,
  validateM05ExpressionRule,
  type M05ExpressionRuleOperations,
} from "./rules.js";

const MAX_PAYLOAD_FIELDS = 512;
const MAX_ISSUES = 128;
const MAX_VALUE_NODES = 10_000;
const MAX_VALUE_STRING_LENGTH = 1_000_000;
const MAX_VALUE_DEPTH = 32;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const M05ValueValidationIssueSchema = Type.Object({
  code: Type.Union([
    Type.Literal("M05_FIELD_INVALID"),
    Type.Literal("M05_FIELD_REQUIRED"),
    Type.Literal("M05_VALUE_INVALID"),
    Type.Literal("M05_RESOURCE_LIMIT_EXCEEDED"),
  ]),
  ruleId: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_.-]*$" }),
  path: Type.String({ minLength: 1, maxLength: 128 }),
  fieldId: Type.Optional(Type.String({ format: "uuid" })),
  message: Type.String({ minLength: 1, maxLength: 160 }),
}, { additionalProperties: false });

export type M05ValueValidationIssue = Static<typeof M05ValueValidationIssueSchema>;

export const M05ValueValidationResultSchema = Type.Object({
  valid: Type.Boolean(),
  revisionId: Type.String({ format: "uuid" }),
  schemaId: Type.String({ format: "uuid" }),
  revision: Type.Integer({ minimum: 1 }),
  values: Type.Optional(Type.Record(Type.String({ format: "uuid" }), Type.Unknown())),
  issues: Type.Array(M05ValueValidationIssueSchema, { maxItems: MAX_ISSUES }),
}, { additionalProperties: false });

export type M05ValueValidationResult = Static<typeof M05ValueValidationResultSchema>;
export type M05ValueValidationContext = "create" | "update";

export interface M05ValidateValuesInput {
  readonly context: OperationContext;
  readonly policy: AuthorizationPolicy;
  /** Snapshot returned for this exact revision by the owner-controlled resolver. */
  readonly schema: M05SchemaRevisionSnapshot;
  readonly schemaId: string;
  readonly revision: number;
  readonly operation: M05ValueValidationContext;
  /** Untrusted field-key/value object. Output values are keyed by stable field ID. */
  readonly values: unknown;
  /** IDs currently set on the record, from the authorized M04 record snapshot. */
  readonly previouslySetFieldIds?: ReadonlySet<string>;
  /** Existing values from the authorized M04 record snapshot, keyed by stable field ID. */
  readonly recordValues?: Readonly<Record<string, unknown>>;
  /** M08-owned execution adapter; required only by definitions that contain rules. */
  readonly rules?: M05ExpressionRuleOperations;
}

export class M05ValueValidationError extends Error {
  public constructor(public readonly code: "M05_SCHEMA_UNPUBLISHED" | "M05_DEPENDENCY_UNAVAILABLE") {
    super(code);
    this.name = "M05ValueValidationError";
  }
}

/**
 * Validate one create or partial update against an exact, owner-resolved schema snapshot.
 * This operation is side-effect-free and never persists record values.
 */
export async function validateM05Values(input: M05ValidateValuesInput): Promise<M05ValueValidationResult> {
  const { schema, context, policy, schemaId, revision, operation } = input;
  if (!isUuid(schemaId) || !Number.isSafeInteger(revision) || revision < 1 ||
      !Value.Check(M05SchemaRevisionSnapshotSchema, schema) ||
      schema.revision.schemaId.toLowerCase() !== schemaId.toLowerCase() ||
      schema.revision.revision !== revision) {
    throw new M05ValueValidationError("M05_DEPENDENCY_UNAVAILABLE");
  }
  if (schema.revision.status !== "published" || !schema.valid ||
      schema.fields.some((field) => field.schemaId.toLowerCase() !== schemaId.toLowerCase() || field.schemaRevision !== revision)) {
    throw new M05ValueValidationError("M05_SCHEMA_UNPUBLISHED");
  }

  const actor = context.actor;
  if (!actor) throw new M05ValueValidationError("M05_DEPENDENCY_UNAVAILABLE");
  await requireM05Authorization(actor, policy, "fields:validate", "schema", { resourceId: schemaId });

  const payload = asPayload(input.values);
  if (!payload) {
    return result(schema, [issue("M05_VALUE_INVALID", "payload.invalid", "fields", "The supplied field values are invalid.")]);
  }
  const keys = Object.keys(payload);
  if (keys.length > MAX_PAYLOAD_FIELDS || keys.some((key) => key.length === 0 || key.length > 64)) {
    return result(schema, [issue("M05_RESOURCE_LIMIT_EXCEEDED", "payload.limit", "fields", "The field values exceed supported limits.")]);
  }

  const fields = [...schema.fields].sort((left, right) => left.fieldId.localeCompare(right.fieldId));
  const fieldsByKey = new Map<string, M05FieldDefinition>();
  for (const field of fields) fieldsByKey.set(field.fieldKey, field);
  const supplied = new Map<string, M05FieldDefinition>();
  const unknownKeys: string[] = [];
  for (const key of [...keys].sort()) {
    const field = fieldsByKey.get(key);
    if (field) supplied.set(key, field);
    else unknownKeys.push(key);
  }

  // Authorize every supplied field, and every create-time field whose required/default
  // semantics may produce a field-specific result, before reading any candidate value.
  const authorizedFields = new Set<string>();
  const expressionDependencyIds = new Set<string>();
  for (const field of fields) {
    const needsCreateInspection = operation === "create" && !field.deprecated &&
      (field.required || Object.hasOwn(field, "defaultValue") || field.requiredRule !== undefined);
    if (!supplied.has(field.fieldKey) && !needsCreateInspection) continue;
    await decideM05FieldAccess(actor, policy, {
      operation: "write",
      fieldId: field.fieldId,
      schemaId,
    });
    authorizedFields.add(field.fieldId);
  }
  const hasRules = fields.some((field) => field.choiceRule || field.requiredRule);
  if (hasRules) {
    await requireM05Authorization(actor, policy, "fields:compute", "schema", { resourceId: schemaId });
    for (const field of fields) {
      for (const rule of [field.choiceRule, field.requiredRule]) {
        for (const dependencyId of rule?.dependencies ?? []) expressionDependencyIds.add(dependencyId.toLowerCase());
      }
    }
    const definitionsById = new Map(fields.map((field) => [field.fieldId.toLowerCase(), field]));
    const recordValues = input.recordValues ?? {};
    if (!isPlainDataRecord(recordValues)) throw new M05RuleDependencyUnavailableError();
    for (const dependencyId of expressionDependencyIds) {
      const dependency = definitionsById.get(dependencyId);
      if (!dependency || dependency.deprecated) throw new M05RuleDependencyUnavailableError();
      const property = Object.getOwnPropertyDescriptor(recordValues, dependency.fieldId);
      if (property && !Object.hasOwn(property, "value")) throw new M05RuleDependencyUnavailableError();
      const decision = await decideM05FieldAccess(actor, policy, {
        operation: "read",
        fieldId: dependency.fieldId,
        schemaId,
      });
      if (decision.effect !== "allow") throw new M05RuleDependencyUnavailableError();
    }
  }

  const issues: M05ValueValidationIssue[] = [];
  const normalized: Record<string, M05CanonicalValue> = {};
  const budget = { nodes: MAX_VALUE_NODES };
  for (const key of unknownKeys) {
    // Do not echo the caller's key: it may identify an inaccessible or retired field.
    issues.push(issue("M05_FIELD_INVALID", "field.unknown", "fields", "A supplied field is not available in this schema."));
    if (issues.length >= MAX_ISSUES) break;
  }

  for (const field of fields) {
    if (issues.length >= MAX_ISSUES) break;
    if (!authorizedFields.has(field.fieldId)) continue;
    const isSupplied = supplied.has(field.fieldKey);
    if (!isSupplied) {
      if (operation === "create" && !field.deprecated) {
        if (Object.hasOwn(field, "defaultValue")) {
          try {
            const value = normalizeM05FieldValue(field.typeKey, field.typeConfiguration, field.defaultValue);
            appendConstraintIssues(issues, field, value);
            normalized[field.fieldId] = value;
          } catch {
            issues.push(valueIssue(field, "value.invalid", "The field value is invalid."));
          }
        } else if (field.required && !field.requiredRule) {
          issues.push(valueIssue(field, "field.required", "A value is required for this field.", "M05_FIELD_REQUIRED"));
        }
      }
      continue;
    }

    try {
      assertM05FieldWriteAllowed(
        field,
        operation,
        input.previouslySetFieldIds?.has(field.fieldId) ?? false,
      );
    } catch (error) {
      const protectedField = error instanceof M05FieldDefinitionError && error.code === "M05_FIELD_PROTECTED";
      issues.push(valueIssue(field, protectedField ? "field.protected" : "field.write_denied", "This field cannot be written.", "M05_FIELD_INVALID"));
      continue;
    }

    const descriptor = Object.getOwnPropertyDescriptor(payload, field.fieldKey);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) {
      issues.push(valueIssue(field, "value.invalid", "The field value is invalid."));
      continue;
    }
    try {
      const safeValue = copyBoundedJsonValue(descriptor.value, budget, 0, new WeakSet());
      const value = normalizeM05FieldValue(field.typeKey, field.typeConfiguration, safeValue);
      appendConstraintIssues(issues, field, value);
      normalized[field.fieldId] = value;
    } catch (error) {
      if (error instanceof M05PayloadLimitError) {
        issues.push(issue("M05_RESOURCE_LIMIT_EXCEEDED", "value.limit", fieldPath(field), "The field value exceeds supported limits.", field.fieldId));
        continue;
      }
      if (error instanceof M05FieldTypeError && error.code === "M05_RESOURCE_LIMIT_EXCEEDED") {
        issues.push(issue("M05_RESOURCE_LIMIT_EXCEEDED", "value.limit", fieldPath(field), "The field value exceeds supported limits.", field.fieldId));
      } else {
        issues.push(valueIssue(field, "value.invalid", "The field value is invalid."));
      }
    }
  }

  if (hasRules && input.rules) {
    const fieldIds = new Map(fields.map((field) => [field.fieldId.toLowerCase(), field]));
    const projection: Record<string, M05CanonicalValue> = {};
    for (const dependencyId of expressionDependencyIds) {
      const dependency = fieldIds.get(dependencyId);
      if (!dependency) throw new M05RuleDependencyUnavailableError();
      const candidate = Object.hasOwn(normalized, dependency.fieldId)
        ? normalized[dependency.fieldId]
        : Object.getOwnPropertyDescriptor(input.recordValues ?? {}, dependency.fieldId)?.value;
      if (candidate === undefined) continue;
      try {
        projection[dependency.fieldId] = normalizeM05FieldValue(
          dependency.typeKey,
          dependency.typeConfiguration,
          candidate,
        );
      } catch {
        throw new M05RuleDependencyUnavailableError();
      }
    }
    const evaluationContext = Object.freeze({ ...projection });
    for (const field of fields) {
      if (issues.length >= MAX_ISSUES) break;
      const currentValue = normalized[field.fieldId] ?? input.recordValues?.[field.fieldId];
      if (field.requiredRule && currentValue === undefined) {
        const required = await evaluateRequiredRule(input, field, projectRuleProjection(field.requiredRule!.dependencies, evaluationContext));
        if (required) issues.push(valueIssue(field, "field.conditionally_required", "A value is required for this field.", "M05_FIELD_REQUIRED"));
      }
      if (field.choiceRule && currentValue !== undefined) {
        const allowed = await evaluateDynamicChoices(input, field, projectRuleProjection(field.choiceRule!.dependencies, evaluationContext));
        let canonicalCurrent: M05CanonicalValue;
        try {
          canonicalCurrent = normalizeM05FieldValue(field.typeKey, field.typeConfiguration, currentValue);
        } catch { throw new M05RuleDependencyUnavailableError(); }
        if (!isM05ChoiceValueAllowed(field, canonicalCurrent, allowed)) {
          issues.push(valueIssue(field, "choice.not_permitted", "The selected value is not available."));
        }
      }
    }
  } else if (hasRules) {
    throw new M05RuleDependencyUnavailableError();
  }

  if (issues.length > 0) return result(schema, issues.slice(0, MAX_ISSUES));
  return result(schema, [], normalized);
}

function projectRuleProjection(
  dependencyIds: readonly string[],
  projection: Readonly<Record<string, M05CanonicalValue>>,
): Readonly<Record<string, M05CanonicalValue>> {
  const scoped: Record<string, M05CanonicalValue> = {};
  for (const dependencyId of dependencyIds) {
    const key = dependencyId.toLowerCase();
    const fieldId = Object.keys(projection).find((candidate) => candidate.toLowerCase() === key);
    if (fieldId !== undefined) scoped[fieldId] = projection[fieldId]!;
  }
  return Object.freeze(scoped);
}

function isPlainDataRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

async function evaluateRequiredRule(
  input: M05ValidateValuesInput,
  field: M05FieldDefinition,
  projection: Readonly<Record<string, M05CanonicalValue>>,
): Promise<boolean> {
  const rule = field.requiredRule!;
  await validateM05ExpressionRule({
    context: input.context,
    definition: rule.definition,
    expectedResult: "boolean",
    schemaId: input.schemaId,
    schemaRevisionId: input.schema.revision.id,
    schemaRevision: input.revision,
    fieldId: field.fieldId,
    dependencyFieldIds: rule.dependencies,
  }, input.rules);
  try {
    return await input.rules!.evaluateBoolean({
      context: input.context,
      definition: rule.definition,
      projection,
      schemaId: input.schemaId,
      schemaRevisionId: input.schema.revision.id,
      schemaRevision: input.revision,
    });
  } catch { throw new M05RuleDependencyUnavailableError(); }
}

async function evaluateDynamicChoices(
  input: M05ValidateValuesInput,
  field: M05FieldDefinition,
  projection: Readonly<Record<string, M05CanonicalValue>>,
): Promise<readonly string[]> {
  const rule = field.choiceRule!;
  await validateM05ExpressionRule({
    context: input.context,
    definition: rule.definition,
    expectedResult: "choice_ids",
    schemaId: input.schemaId,
    schemaRevisionId: input.schema.revision.id,
    schemaRevision: input.revision,
    fieldId: field.fieldId,
    dependencyFieldIds: rule.dependencies,
  }, input.rules);
  try {
    const options = await input.rules!.evaluateChoiceIds({
      context: input.context,
      definition: rule.definition,
      projection,
      schemaId: input.schemaId,
      schemaRevisionId: input.schema.revision.id,
      schemaRevision: input.revision,
    });
    const configured = configuredChoiceIds(field);
    if (!Array.isArray(options) || options.length > 256 ||
        options.some((option) => typeof option !== "string" || !configured.includes(option)) ||
        new Set(options).size !== options.length) throw new M05RuleDependencyUnavailableError();
    const selected = new Set(options);
    return configured.filter((option) => selected.has(option));
  } catch { throw new M05RuleDependencyUnavailableError(); }
}

function appendConstraintIssues(
  issues: M05ValueValidationIssue[],
  field: M05FieldDefinition,
  value: M05CanonicalValue,
): void {
  if (issues.length >= MAX_ISSUES) return;
  for (const ruleId of validateM05FieldConstraints(field.constraints, value)) {
    issues.push(valueIssue(field, ruleId, "The field value does not satisfy a configured rule."));
    if (issues.length >= MAX_ISSUES) return;
  }
}

function result(
  schema: M05SchemaRevisionSnapshot,
  issues: readonly M05ValueValidationIssue[],
  values?: Readonly<Record<string, M05CanonicalValue>>,
): M05ValueValidationResult {
  return Object.freeze({
    valid: issues.length === 0,
    revisionId: schema.revision.id,
    schemaId: schema.revision.schemaId,
    revision: schema.revision.revision,
    ...(issues.length === 0 && values ? { values: Object.freeze({ ...values }) } : {}),
    issues: [...issues],
  });
}

function valueIssue(
  field: M05FieldDefinition,
  ruleId: string,
  message: string,
  code: M05ValueValidationIssue["code"] = "M05_VALUE_INVALID",
): M05ValueValidationIssue {
  return issue(code, ruleId, fieldPath(field), message, field.fieldId);
}

function issue(
  code: M05ValueValidationIssue["code"],
  ruleId: string,
  path: string,
  message: string,
  fieldId?: string,
): M05ValueValidationIssue {
  return Object.freeze({ code, ruleId, path, ...(fieldId ? { fieldId } : {}), message });
}

function fieldPath(field: M05FieldDefinition): string {
  return `fields.${field.fieldId}`;
}

function asPayload(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
}

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

class M05PayloadLimitError extends Error {}

/** Copy only bounded JSON data properties; never invoke caller-controlled accessors. */
function copyBoundedJsonValue(
  value: unknown,
  budget: { nodes: number },
  depth: number,
  ancestors: WeakSet<object>,
): unknown {
  budget.nodes -= 1;
  if (budget.nodes < 0 || depth > MAX_VALUE_DEPTH) throw new M05PayloadLimitError();
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.length > MAX_VALUE_STRING_LENGTH) throw new M05PayloadLimitError();
    return value;
  }
  if (typeof value === "number") return value;
  if (typeof value !== "object") throw new TypeError("Invalid JSON value.");
  if (ancestors.has(value)) throw new TypeError("Cyclic JSON value.");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > 1000 || Object.keys(value).length !== value.length) throw new M05PayloadLimitError();
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new TypeError("Invalid JSON array.");
        result.push(copyBoundedJsonValue(descriptor.value, budget, depth + 1, ancestors));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Invalid JSON object.");
    const keys = Object.keys(value);
    if (keys.length > MAX_PAYLOAD_FIELDS || keys.some((key) => key.length > 256)) throw new M05PayloadLimitError();
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new TypeError("Invalid JSON object.");
      result[key] = copyBoundedJsonValue(descriptor.value, budget, depth + 1, ancestors);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

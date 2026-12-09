import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import { M05FieldTypeError, normalizeM05FieldValue, type M05CanonicalValue, type M05SupportedFieldTypeKey } from "./type-system.js";

const MAX_CONSTRAINTS = 8;
const MAX_PERMITTED_VALUES = 256;
const MAX_UNIQUE_CONSTRAINTS = 64;

const rangeConfiguration = Type.Object({
  min: Type.Optional(Type.Unknown()),
  max: Type.Optional(Type.Unknown()),
}, { additionalProperties: false, minProperties: 1 });
const lengthConfiguration = Type.Object({
  min: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000_000 })),
  max: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000_000 })),
}, { additionalProperties: false, minProperties: 1 });
const precisionScaleConfiguration = Type.Object({
  precision: Type.Integer({ minimum: 1, maximum: 38 }),
  scale: Type.Integer({ minimum: 0, maximum: 38 }),
}, { additionalProperties: false });
const permittedValuesConfiguration = Type.Object({
  values: Type.Array(Type.Unknown(), { minItems: 1, maxItems: MAX_PERMITTED_VALUES }),
}, { additionalProperties: false });
const patternConfiguration = Type.Object({
  pattern: Type.String({ minLength: 1, maxLength: 256 }),
  caseInsensitive: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
const structuredConfiguration = Type.Object({
  requiredKeys: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 32 })),
}, { additionalProperties: false });
const uniqueConfiguration = Type.Object({
  scope: Type.Union([Type.Literal("tenant"), Type.Literal("object"), Type.Literal("declared")]),
  caseSensitive: Type.Optional(Type.Boolean()),
  nulls: Type.Optional(Type.Union([Type.Literal("distinct"), Type.Literal("equal")])),
  groupId: Type.Optional(Type.String({ minLength: 1, maxLength: 48, pattern: "^[a-z][a-z0-9_]*$" })),
  scopeFieldIds: Type.Optional(Type.Array(Type.String({ format: "uuid" }), { minItems: 1, maxItems: 8 })),
}, { additionalProperties: false });

export const M05FieldConstraintInputSchema = Type.Union([
  Type.Object({ kind: Type.Literal("range"), configuration: rangeConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("length"), configuration: lengthConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("precision_scale"), configuration: precisionScaleConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("permitted_values"), configuration: permittedValuesConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("pattern"), configuration: patternConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("structured"), configuration: structuredConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("unique"), configuration: uniqueConfiguration }, { additionalProperties: false }),
]);
export const M05FieldConstraintsInputSchema = Type.Array(M05FieldConstraintInputSchema, { maxItems: MAX_CONSTRAINTS + MAX_UNIQUE_CONSTRAINTS });

export const M05FieldConstraintSchema = Type.Union([
  Type.Object({ kind: Type.Literal("range"), configuration: rangeConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("length"), configuration: lengthConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("precision_scale"), configuration: precisionScaleConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("permitted_values"), configuration: Type.Object({ values: Type.Array(Type.Unknown(), { minItems: 1, maxItems: MAX_PERMITTED_VALUES }) }, { additionalProperties: false }) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("pattern"), configuration: patternConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("structured"), configuration: structuredConfiguration }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("unique"), configuration: uniqueConfiguration }, { additionalProperties: false }),
]);

export type M05FieldConstraintInput = Static<typeof M05FieldConstraintInputSchema>;
export type M05FieldConstraint = Static<typeof M05FieldConstraintSchema>;

export function m05FieldConstraintKey(constraint: M05FieldConstraint): string {
  if (constraint.kind !== "unique") return constraint.kind;
  const configuration: unknown = constraint.configuration;
  const groupId = typeof configuration === "object" && configuration !== null && !Array.isArray(configuration)
    ? (configuration as { groupId?: unknown }).groupId
    : undefined;
  if (groupId !== undefined && (typeof groupId !== "string" || !/^[a-z][a-z0-9_]*$/.test(groupId))) return "unique_invalid";
  return groupId === undefined ? "unique" : `unique_${groupId}`;
}

export class M05FieldConstraintError extends TypeError {
  constructor(public readonly path: string) {
    super(`M05_FIELD_CONSTRAINT_INVALID at ${path}`);
    this.name = "M05FieldConstraintError";
  }
}

/** Validate, type-check, and canonicalize static field-local constraints before draft persistence. */
export function normalizeM05FieldConstraints(
  input: unknown,
  type: M05SupportedFieldTypeKey,
  typeConfiguration: Readonly<Record<string, unknown>>,
): readonly M05FieldConstraint[] {
  if (input === undefined) return Object.freeze([]);
  if (!Value.Check(M05FieldConstraintsInputSchema, input)) throw new M05FieldConstraintError("constraints");
  const constraints = input as M05FieldConstraintInput[];
      if (new Set(constraints.filter(({ kind }) => kind !== "unique").map(({ kind }) => kind)).size !== constraints.filter(({ kind }) => kind !== "unique").length ||
          constraints.filter(({ kind }) => kind === "unique").length > MAX_UNIQUE_CONSTRAINTS) {
    throw new M05FieldConstraintError("constraints");
  }
      const uniqueGroupIds = constraints.filter(({ kind }) => kind === "unique")
        .map(({ configuration }) => (configuration as { groupId?: string }).groupId ?? "__single__");
      if (new Set(uniqueGroupIds).size !== uniqueGroupIds.length) throw new M05FieldConstraintError("constraints");

  const normalized = constraints.map((constraint) => normalizeConstraint(constraint, type, typeConfiguration));
  return Object.freeze(normalized
    .sort((left, right) => compareStrings(left.kind, right.kind) || compareStrings(JSON.stringify(left.configuration), JSON.stringify(right.configuration)))
    .map((constraint) => deepFreeze(constraint)));
}

/** Stable, deterministic local rule evaluation. Null skips value constraints; requiredness is separate. */
export function validateM05FieldConstraints(
  constraints: readonly M05FieldConstraint[],
  value: M05CanonicalValue,
): readonly string[] {
  if (value === null) return Object.freeze([]);
  const failures: string[] = [];
  for (const constraint of constraints) {
    const configuration = constraint.configuration as Record<string, unknown>;
    switch (constraint.kind) {
      case "range":
        if ((configuration.min !== undefined && compareCanonical(value, configuration.min as M05CanonicalValue) < 0) ||
            (configuration.max !== undefined && compareCanonical(value, configuration.max as M05CanonicalValue) > 0)) {
          failures.push("constraint.range");
        }
        break;
      case "length": {
        const length = typeof value === "string" ? Array.from(value).length : Array.isArray(value) ? value.length : -1;
        if (length < 0 || (configuration.min !== undefined && length < (configuration.min as number)) ||
            (configuration.max !== undefined && length > (configuration.max as number))) failures.push("constraint.length");
        break;
      }
      case "precision_scale": {
        const text = value as string;
        const [whole = "", fractional = ""] = text.replace(/^-/, "").split(".");
        const significantWhole = whole.replace(/^0+/, "").length;
        const significantDigits = Math.max(1, significantWhole) + fractional.length;
        if (significantDigits > (configuration.precision as number) ||
            fractional.length > (configuration.scale as number)) failures.push("constraint.precision_scale");
        break;
      }
      case "permitted_values":
        if (!(configuration.values as readonly M05CanonicalValue[]).some((candidate) => canonicalJson(candidate) === canonicalJson(value))) {
          failures.push("constraint.permitted_values");
        }
        break;
      case "pattern": {
        const flags = configuration.caseInsensitive === true ? "iu" : "u";
        if (typeof value !== "string" || !new RegExp(configuration.pattern as string, flags).test(value)) {
          failures.push("constraint.pattern");
        }
        break;
      }
      case "structured": {
        const requiredKeys = configuration.requiredKeys as readonly string[] | undefined;
        if (typeof value !== "object" || value === null || Array.isArray(value) ||
            requiredKeys?.some((key) => !Object.hasOwn(value, key))) failures.push("constraint.structured");
        break;
      }
      case "unique":
        // Record-set uniqueness is enforced by M04 inside the write transaction.
        break;
    }
  }
  return Object.freeze(failures);
}

function normalizeConstraint(
  constraint: M05FieldConstraintInput,
  type: M05SupportedFieldTypeKey,
  typeConfiguration: Readonly<Record<string, unknown>>,
): M05FieldConstraint {
  const configuration = constraint.configuration as Record<string, unknown>;
  switch (constraint.kind) {
    case "range": {
      if (!new Set(["integer", "floating_point", "decimal", "percentage", "duration", "date", "time", "date_time"]).has(type)) invalid("constraints.range");
      const min = configuration.min === undefined ? undefined : normalizeBound(type, typeConfiguration, configuration.min, "constraints.range.min");
      const max = configuration.max === undefined ? undefined : normalizeBound(type, typeConfiguration, configuration.max, "constraints.range.max");
      if (min !== undefined && max !== undefined && compareCanonical(min, max) > 0) invalid("constraints.range");
      return { kind: "range", configuration: { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) } };
    }
    case "length": {
      if (!new Set(["text", "long_text", "array"]).has(type)) invalid("constraints.length");
      const { min, max } = configuration as { min?: number; max?: number };
      if ((min === undefined && max === undefined) || (min !== undefined && max !== undefined && min > max)) invalid("constraints.length");
      if (type === "text" || type === "long_text") {
        const typeMax = typeConfiguration.maxLength as number;
        if ((min !== undefined && min > typeMax) || (max !== undefined && max > typeMax)) invalid("constraints.length");
      } else if (max !== undefined && max > (typeConfiguration.maxItems as number)) invalid("constraints.length");
      return { kind: "length", configuration: { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) } };
    }
    case "precision_scale": {
      if (type !== "decimal") invalid("constraints.precision_scale");
      const { precision, scale } = configuration as { precision: number; scale: number };
      if (scale > precision || precision > (typeConfiguration.precision as number) || scale > (typeConfiguration.scale as number)) invalid("constraints.precision_scale");
      return { kind: "precision_scale", configuration: { precision, scale } };
    }
    case "permitted_values": {
      const values = (configuration.values as unknown[]).map((value, index) => {
        if (value === null) invalid(`constraints.permitted_values[${index}]`);
        try { return normalizeM05FieldValue(type, typeConfiguration, value); }
        catch { return invalid(`constraints.permitted_values[${index}]`); }
      });
      if (new Set(values.map(canonicalJson)).size !== values.length) invalid("constraints.permitted_values");
      return { kind: "permitted_values", configuration: { values } };
    }
    case "pattern": {
      if (type !== "text" && type !== "long_text") invalid("constraints.pattern");
      const { pattern, caseInsensitive = false } = configuration as { pattern: string; caseInsensitive?: boolean };
      assertSafePattern(pattern);
      try { new RegExp(pattern, caseInsensitive ? "iu" : "u"); }
      catch { invalid("constraints.pattern"); }
      return { kind: "pattern", configuration: { pattern, caseInsensitive } };
    }
    case "structured": {
      if (type !== "nested_object") invalid("constraints.structured");
      const requiredKeys = (configuration.requiredKeys ?? []) as string[];
      const properties = typeConfiguration.properties as Record<string, unknown>;
      if (new Set(requiredKeys).size !== requiredKeys.length || requiredKeys.some((key) => !Object.hasOwn(properties, key))) invalid("constraints.structured");
      return { kind: "structured", configuration: { requiredKeys: [...requiredKeys].sort(compareStrings) } };
    }
    case "unique": {
      const { scope, caseSensitive = true, nulls = "distinct", groupId, scopeFieldIds = [] } = configuration as {
        scope: "tenant" | "object" | "declared";
        caseSensitive?: boolean;
        nulls?: "distinct" | "equal";
        groupId?: string;
        scopeFieldIds?: string[];
      };
      if (type !== "text" && type !== "long_text" && caseSensitive !== true) invalid("constraints.unique.caseSensitive");
      if ((scope === "declared") !== (scopeFieldIds.length > 0) || new Set(scopeFieldIds.map((id) => id.toLowerCase())).size !== scopeFieldIds.length) {
        invalid("constraints.unique.scopeFieldIds");
      }
      return {
        kind: "unique",
        configuration: {
          scope,
          caseSensitive,
          nulls,
          ...(groupId === undefined ? {} : { groupId }),
          ...(scopeFieldIds.length === 0 ? {} : { scopeFieldIds: scopeFieldIds.map((id) => id.toLowerCase()).sort(compareStrings) }),
        },
      };
    }
  }
}

function normalizeBound(type: M05SupportedFieldTypeKey, configuration: Readonly<Record<string, unknown>>, value: unknown, path: string): M05CanonicalValue {
  try {
    const normalizationConfiguration = type === "integer" || type === "floating_point"
      ? Object.fromEntries(Object.entries(configuration).filter(([key]) => key !== "min" && key !== "max"))
      : type === "duration"
        ? Object.fromEntries(Object.entries(configuration).filter(([key]) => key !== "minMilliseconds" && key !== "maxMilliseconds"))
        : configuration;
    const normalized = normalizeM05FieldValue(type, normalizationConfiguration, value);
    if (normalized === null) invalid(path);
    return normalized;
  } catch (error) {
    if (error instanceof M05FieldConstraintError) throw error;
    throw new M05FieldConstraintError(path);
  }
}

function assertSafePattern(pattern: string): void {
  let inCharacterClass = false;
  let escaped = false;
  let quantifiers = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]!;
    if (escaped) {
      if (/^[1-9]$/.test(character) || character === "k") invalid("constraints.pattern");
      escaped = false;
      continue;
    }
    if (character === "\\") { escaped = true; continue; }
    if (character === "[" && !inCharacterClass) { inCharacterClass = true; continue; }
    if (character === "]" && inCharacterClass) { inCharacterClass = false; continue; }
    if (!inCharacterClass && (character === "(" || character === ")" || character === "|")) invalid("constraints.pattern");
    if (!inCharacterClass && (character === "*" || character === "+" || character === "?" || character === "{")) {
      quantifiers += 1;
      if (quantifiers > 1) invalid("constraints.pattern");
      if (character === "{") {
        const close = pattern.indexOf("}", index + 1);
        if (close < 0) invalid("constraints.pattern");
        const range = pattern.slice(index + 1, close);
        const match = /^(\d+)(?:,(\d*))?$/.exec(range);
        if (!match) invalid("constraints.pattern");
        const minimum = Number(match[1]);
        const maximum = match[2] === undefined || match[2] === "" ? minimum : Number(match[2]);
        if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) || maximum > 256 || minimum > maximum) {
          invalid("constraints.pattern");
        }
        index = close;
      }
    }
  }
  if (escaped || inCharacterClass) invalid("constraints.pattern");
}

function compareCanonical(left: M05CanonicalValue, right: M05CanonicalValue): number {
  if (typeof left === "number" && typeof right === "number") return left < right ? -1 : left > right ? 1 : 0;
  if (typeof left === "string" && typeof right === "string") {
    if (/^-?\d+(?:\.\d+)?$/.test(left) && /^-?\d+(?:\.\d+)?$/.test(right)) return compareDecimal(left, right);
    return compareStrings(left, right);
  }
  throw new M05FieldConstraintError("constraints.range");
}

function compareDecimal(left: string, right: string): number {
  const parse = (value: string) => {
    const negative = value.startsWith("-");
    const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".");
    const digits = `${whole}${fraction}`.replace(/^0+/, "") || "0";
    return { negative: negative && digits !== "0", digits, scale: fraction.length };
  };
  const a = parse(left);
  const b = parse(right);
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const scale = Math.max(a.scale, b.scale);
  const x = `${a.digits}${"0".repeat(scale - a.scale)}`;
  const y = `${b.digits}${"0".repeat(scale - b.scale)}`;
  const magnitude = x.length !== y.length ? (x.length < y.length ? -1 : 1) : compareStrings(x, y);
  return a.negative ? -magnitude : magnitude;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value).sort(([left], [right]) => compareStrings(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalid(path: string): never {
  throw new M05FieldConstraintError(path);
}

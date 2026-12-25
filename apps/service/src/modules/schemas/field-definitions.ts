import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import { M08RevisionReferenceSchema } from "../expression-engine/contracts.js";
import {
  M05FieldConstraintsInputSchema,
  normalizeM05FieldConstraints,
  validateM05FieldConstraints,
  type M05FieldConstraint,
} from "./constraints.js";
import {
  getM05FieldTypeDescriptor,
  M05FieldTypeError,
  validateM05FieldTypeConfiguration,
  normalizeM05FieldValue,
  type M05CanonicalConfiguration,
  type M05CanonicalValue,
  type M05SupportedFieldTypeKey,
} from "./type-system.js";

const localeSchema = Type.String({ minLength: 2, maxLength: 35, pattern: "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$" });
const displayFormatSchema = Type.Record(
  Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-zA-Z0-9_.-]*$" }),
  Type.Union([
    Type.String({ maxLength: 256 }),
    Type.Number(),
    Type.Boolean(),
    Type.Null(),
  ]),
  { maxProperties: 16 },
);

const expressionRuleInputSchema = Type.Object({
  version: Type.Literal(1),
  definition: M08RevisionReferenceSchema,
  dependencies: Type.Array(Type.String({ format: "uuid" }), { maxItems: 32 }),
}, { additionalProperties: false });

export const M05FieldSensitivitySchema = Type.Union([
  Type.Literal("public"),
  Type.Literal("internal"),
  Type.Literal("confidential"),
  Type.Literal("restricted"),
]);
export type M05FieldSensitivity = Static<typeof M05FieldSensitivitySchema>;

export const M05FieldLocalizationInputSchema = Type.Object(
  {
    locale: localeSchema,
    label: Type.String({ minLength: 1, maxLength: 256 }),
    description: Type.Optional(Type.String({ maxLength: 2000 })),
    helpText: Type.Optional(Type.String({ maxLength: 2000 })),
    displayFormat: Type.Optional(displayFormatSchema),
  },
  { additionalProperties: false },
);

export const M05FieldDefinitionInputSchema = Type.Object(
  {
    fieldKey: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" }),
    typeKey: Type.String({ minLength: 1, maxLength: 64 }),
    typeConfiguration: Type.Record(Type.String(), Type.Unknown()),
    sensitivity: Type.Optional(M05FieldSensitivitySchema),
    required: Type.Boolean(),
    constraints: Type.Optional(M05FieldConstraintsInputSchema),
    choiceRule: Type.Optional(expressionRuleInputSchema),
    requiredRule: Type.Optional(expressionRuleInputSchema),
    readOnly: Type.Boolean(),
    writeOnce: Type.Boolean(),
    hiddenByDefault: Type.Boolean(),
    deprecated: Type.Optional(Type.Boolean()),
    defaultValue: Type.Optional(Type.Unknown()),
    localizations: Type.Array(M05FieldLocalizationInputSchema, { minItems: 1, maxItems: 16 }),
  },
  { additionalProperties: false },
);

export type M05FieldDefinitionInput = Static<typeof M05FieldDefinitionInputSchema>;

export const M05FieldLocalizationSchema = Type.Object(
  {
    locale: localeSchema,
    label: Type.String({ minLength: 1, maxLength: 256 }),
    description: Type.Optional(Type.String({ maxLength: 2000 })),
    helpText: Type.Optional(Type.String({ maxLength: 2000 })),
    displayFormat: displayFormatSchema,
  },
  { additionalProperties: false },
);

export const M05FieldDefinitionSchema = Type.Object(
  {
    schemaId: Type.String({ format: "uuid" }),
    schemaRevision: Type.Integer({ minimum: 1 }),
    fieldId: Type.String({ format: "uuid" }),
    fieldKey: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" }),
    typeKey: Type.String({ minLength: 1, maxLength: 64 }),
    typeConfiguration: Type.Record(Type.String(), Type.Unknown()),
    sensitivity: M05FieldSensitivitySchema,
    required: Type.Boolean(),
    constraints: M05FieldConstraintsInputSchema,
    choiceRule: Type.Optional(expressionRuleInputSchema),
    requiredRule: Type.Optional(expressionRuleInputSchema),
    nullable: Type.Boolean(),
    readOnly: Type.Boolean(),
    writeOnce: Type.Boolean(),
    hiddenByDefault: Type.Boolean(),
    protected: Type.Boolean(),
    deprecated: Type.Boolean(),
    defaultValue: Type.Optional(Type.Unknown()),
    localizations: Type.Array(M05FieldLocalizationSchema, { minItems: 1, maxItems: 16 }),
  },
  { additionalProperties: false },
);

export type M05FieldDefinition = Static<typeof M05FieldDefinitionSchema>;
export type M05FieldLocalization = Static<typeof M05FieldLocalizationSchema>;

const RESERVED_NAMESPACES = new Set([
  "information_schema",
  "pg_catalog",
  "postgres",
  "system",
  "uniflecta",
]);
const RESERVED_FIELD_KEYS = new Set([
  "id",
  "tenant_id",
  "schema_id",
  "schema_revision",
  "created_at",
  "updated_at",
  "deleted_at",
  "archived_at",
  "version",
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_DEFINITION_BYTES = 16_384;

export type M05FieldDefinitionErrorCode =
  | "M05_FIELD_DEFINITION_INVALID"
  | "M05_FIELD_NAME_RESERVED"
  | "M05_FIELD_NAMESPACE_RESERVED"
  | "M05_FIELD_LOCALIZATION_INVALID"
  | "M05_FIELD_PROTECTED"
  | "M05_FIELD_WRITE_DENIED"
  | "M05_FIELD_REQUIRED";

/** Safe definition error; it never includes submitted labels, values, or identifiers. */
export class M05FieldDefinitionError extends TypeError {
  constructor(
    public readonly code: M05FieldDefinitionErrorCode,
    public readonly path: string,
  ) {
    super(`${code} at ${path}`);
    this.name = "M05FieldDefinitionError";
  }
}

/** Validate metadata and type configuration before persisting a draft definition. */
export function normalizeM05FieldDefinition(
  input: unknown,
  namespace: unknown,
): Omit<M05FieldDefinitionInput, "localizations" | "deprecated" | "sensitivity"> & {
  readonly deprecated: boolean;
  readonly sensitivity: M05FieldSensitivity;
  readonly typeKey: M05SupportedFieldTypeKey;
  readonly typeConfiguration: M05CanonicalConfiguration;
  readonly constraints: readonly M05FieldConstraint[];
  readonly choiceRule?: Static<typeof expressionRuleInputSchema>;
  readonly requiredRule?: Static<typeof expressionRuleInputSchema>;
  readonly nullable: boolean;
  readonly defaultValue?: M05CanonicalValue;
  readonly localizations: M05FieldLocalization[];
} {
  if (!Value.Check(M05FieldDefinitionInputSchema, input)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "definition");
  }
  if (typeof namespace !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(namespace)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "namespace");
  }
  if (RESERVED_NAMESPACES.has(namespace.toLowerCase())) {
    throw new M05FieldDefinitionError("M05_FIELD_NAMESPACE_RESERVED", "namespace");
  }

  const definition = input as M05FieldDefinitionInput;
  if (isReservedFieldKey(definition.fieldKey)) {
    throw new M05FieldDefinitionError("M05_FIELD_NAME_RESERVED", "fieldKey");
  }
  const descriptor = getM05FieldTypeDescriptor(definition.typeKey);
  if (!descriptor || descriptor.status !== "supported") {
    throw new M05FieldTypeError("M05_FIELD_TYPE_UNSUPPORTED", "typeKey");
  }

  let typeConfiguration: M05CanonicalConfiguration;
  try {
    typeConfiguration = validateM05FieldTypeConfiguration(definition.typeKey, definition.typeConfiguration);
  } catch (error) {
    if (error instanceof M05FieldTypeError) throw error;
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "typeConfiguration");
  }
  const normalizedLocalizations = normalizeLocalizations(definition.localizations);
  const hasDefault = Object.hasOwn(definition, "defaultValue");
  const defaultValue = hasDefault
    ? normalizeDefault(definition.typeKey as M05SupportedFieldTypeKey, typeConfiguration, definition.defaultValue)
    : undefined;
  const nullable = typeConfiguration.nullable === true;
  let constraints: readonly M05FieldConstraint[];
  try {
    constraints = normalizeM05FieldConstraints(definition.constraints, definition.typeKey as M05SupportedFieldTypeKey, typeConfiguration);
  } catch {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "constraints");
  }
  if (Object.hasOwn(definition, "defaultValue") && validateDefaultConstraints(defaultValue, constraints)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "defaultValue");
  }
  const choiceRule = definition.choiceRule === undefined ? undefined : normalizeRuleReference(definition.choiceRule);
  const requiredRule = definition.requiredRule === undefined ? undefined : normalizeRuleReference(definition.requiredRule);
  if ((choiceRule || requiredRule) && !["enumeration", "single_select", "multi_select"].includes(definition.typeKey)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "rules");
  }
  const normalized = {
    fieldKey: definition.fieldKey,
    typeKey: definition.typeKey as M05SupportedFieldTypeKey,
    typeConfiguration,
    // Older schemas had no sensitivity metadata; classify them conservatively.
    sensitivity: definition.sensitivity ?? "restricted",
    required: definition.required,
    constraints,
    ...(choiceRule ? { choiceRule } : {}),
    ...(requiredRule ? { requiredRule } : {}),
    nullable,
    readOnly: definition.readOnly,
    writeOnce: definition.writeOnce,
    hiddenByDefault: definition.hiddenByDefault,
    deprecated: definition.deprecated ?? false,
    ...(hasDefault ? { defaultValue } : {}),
    localizations: normalizedLocalizations as M05FieldLocalization[],
  };
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > MAX_DEFINITION_BYTES) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "definition");
  }
  return Object.freeze({ ...normalized, constraints: [...constraints] });
}

/** Stable IDs are reused only by carrying them into a new revision; published rows are immutable. */
export function normalizeM05FieldId(fieldId: unknown): string {
  if (typeof fieldId !== "string" || !UUID_PATTERN.test(fieldId)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "fieldId");
  }
  return fieldId.toLowerCase();
}

/** A field is protected when reserved by the platform; callers cannot claim that status. */
export function isReservedFieldKey(fieldKey: string): boolean {
  return RESERVED_FIELD_KEYS.has(fieldKey) || /^(?:sys_|system_|__)/.test(fieldKey);
}

export type M05FieldWriteContext = "create" | "update";

/** Server-side write policy is intentionally independent of hidden-by-default presentation. */
export function assertM05FieldWriteAllowed(
  definition: Pick<M05FieldDefinition, "protected" | "readOnly" | "writeOnce" | "deprecated">,
  context: M05FieldWriteContext,
  wasPreviouslySet: boolean,
): void {
  if (definition.protected) throw new M05FieldDefinitionError("M05_FIELD_PROTECTED", "field");
  if (definition.deprecated) throw new M05FieldDefinitionError("M05_FIELD_WRITE_DENIED", "field");
  if (definition.readOnly || (definition.writeOnce && context === "update" && wasPreviouslySet)) {
    throw new M05FieldDefinitionError("M05_FIELD_WRITE_DENIED", "field");
  }
}

/** Requiredness, nullability, and defaults stay separate; missing is not null or empty. */
export function assertM05FieldPresence(
  definition: Pick<M05FieldDefinition, "required" | "nullable" | "defaultValue">,
  presence: "missing" | "null" | "value",
): void {
  if (presence === "missing" && definition.required && !Object.hasOwn(definition, "defaultValue")) {
    throw new M05FieldDefinitionError("M05_FIELD_REQUIRED", "field");
  }
  if (presence === "null" && !definition.nullable) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "field");
  }
}

export function createM05DefinitionMetadata(
  definition: ReturnType<typeof normalizeM05FieldDefinition>,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    required: definition.required,
    nullable: definition.nullable,
    sensitivity: definition.sensitivity,
    readOnly: definition.readOnly,
    writeOnce: definition.writeOnce,
    hiddenByDefault: definition.hiddenByDefault,
    deprecated: definition.deprecated ?? false,
    protected: false,
    ...(definition.choiceRule ? { choiceRule: definition.choiceRule } : {}),
    ...(definition.requiredRule ? { requiredRule: definition.requiredRule } : {}),
    ...(Object.hasOwn(definition, "defaultValue") ? { defaultValue: definition.defaultValue } : {}),
  });
}

export function normalizeM05FieldDefinitionView(input: {
  readonly schemaId: string;
  readonly schemaRevision: number;
  readonly fieldId: string;
  readonly fieldKey: string;
  readonly typeKey: unknown;
  readonly typeConfiguration: unknown;
  readonly lifecycleStatus: string;
  readonly definitionMetadata: unknown;
  readonly localizations: readonly unknown[];
  readonly constraints?: readonly unknown[];
  readonly choiceRule?: unknown;
  readonly requiredRule?: unknown;
}): M05FieldDefinition {
  const metadata = requireMetadata(input.definitionMetadata);
  const normalized = normalizeM05FieldDefinition({
    fieldKey: input.fieldKey,
    typeKey: input.typeKey,
    typeConfiguration: input.typeConfiguration,
    sensitivity: metadata.sensitivity as M05FieldSensitivity,
    required: metadata.required,
    constraints: input.constraints ?? metadata.constraints ?? [],
    ...(metadata.choiceRule === undefined ? {} : { choiceRule: metadata.choiceRule }),
    ...(metadata.requiredRule === undefined ? {} : { requiredRule: metadata.requiredRule }),
    readOnly: metadata.readOnly,
    writeOnce: metadata.writeOnce,
    hiddenByDefault: metadata.hiddenByDefault,
    deprecated: metadata.deprecated,
    ...(Object.hasOwn(metadata, "defaultValue") ? { defaultValue: metadata.defaultValue } : {}),
    localizations: input.localizations,
  }, "tenant");
  if (!UUID_PATTERN.test(input.schemaId) || !UUID_PATTERN.test(input.fieldId) || !Number.isSafeInteger(input.schemaRevision) || input.schemaRevision < 1) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "identity");
  }
  if (metadata.nullable !== normalized.nullable || metadata.protected !== false) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "metadata");
  }
  if (input.lifecycleStatus !== "active" && input.lifecycleStatus !== "deprecated" && input.lifecycleStatus !== "retired") {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "lifecycleStatus");
  }
  return Object.freeze({
    schemaId: input.schemaId.toLowerCase(),
    schemaRevision: input.schemaRevision,
    fieldId: input.fieldId.toLowerCase(),
    ...normalized,
    protected: false,
    deprecated: input.lifecycleStatus === "deprecated" || normalized.deprecated === true,
  });
}

function validateDefaultConstraints(
  value: M05CanonicalValue | undefined,
  constraints: readonly M05FieldConstraint[],
): boolean {
  return value !== undefined && validateM05FieldConstraints(constraints, value).length > 0;
}

function normalizeLocalizations(values: readonly unknown[]): readonly M05FieldLocalization[] {
  const locales = new Set<string>();
  const normalized = values.map((value) => {
    if (!Value.Check(M05FieldLocalizationInputSchema, value)) {
      throw new M05FieldDefinitionError("M05_FIELD_LOCALIZATION_INVALID", "localizations");
    }
    const item = value as M05FieldLocalization;
    const locale = canonicalLocale(item.locale);
    if (locales.has(locale)) throw new M05FieldDefinitionError("M05_FIELD_LOCALIZATION_INVALID", "localizations.locale");
    locales.add(locale);
    for (const [key, text] of [["label", item.label], ["description", item.description], ["helpText", item.helpText]] as const) {
      if (text !== undefined && (text.trim() !== text || text.length === 0 && key === "label")) {
        throw new M05FieldDefinitionError("M05_FIELD_LOCALIZATION_INVALID", `localizations.${key}`);
      }
      if (text !== undefined && !isWellFormedUnicode(text)) {
        throw new M05FieldDefinitionError("M05_FIELD_LOCALIZATION_INVALID", `localizations.${key}`);
      }
    }
    const displayFormat = item.displayFormat ?? {};
    for (const value of Object.values(displayFormat)) {
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new M05FieldDefinitionError("M05_FIELD_LOCALIZATION_INVALID", "localizations.displayFormat");
      }
    }
    return Object.freeze({
      locale,
      label: item.label,
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.helpText === undefined ? {} : { helpText: item.helpText }),
      displayFormat: Object.freeze({ ...displayFormat }),
    });
  });
  return Object.freeze(normalized.sort((a, b) => a.locale.localeCompare(b.locale)));
}

function canonicalLocale(locale: string): string {
  return locale.split("-").map((part, index) => {
    if (index === 0) return part.toLowerCase();
    if (part.length === 4) return `${part[0]!.toUpperCase()}${part.slice(1).toLowerCase()}`;
    if (part.length === 2 || /^\d{3}$/.test(part)) return part.toUpperCase();
    return part.toLowerCase();
  }).join("-");
}

function normalizeDefault(
  type: M05SupportedFieldTypeKey,
  configuration: M05CanonicalConfiguration,
  value: unknown,
): M05CanonicalValue {
  try {
    return normalizeM05FieldValue(type, configuration, value);
  } catch (error) {
    if (error instanceof M05FieldTypeError) {
      throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "defaultValue");
    }
    throw error;
  }
}

function requireMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "metadata");
  }
  const metadata = value as Record<string, unknown>;
  const keys = ["required", "nullable", "readOnly", "writeOnce", "hiddenByDefault", "deprecated", "protected"];
  if (keys.some((key) => typeof metadata[key] !== "boolean") ||
      Object.keys(metadata).some((key) => ![...keys, "defaultValue", "constraints", "choiceRule", "requiredRule", "sensitivity"].includes(key)) ||
      metadata.sensitivity !== undefined && !Value.Check(M05FieldSensitivitySchema, metadata.sensitivity) ||
      (metadata.constraints !== undefined && !Value.Check(M05FieldConstraintsInputSchema, metadata.constraints))) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "metadata");
  }
  return { ...metadata, sensitivity: metadata.sensitivity ?? "restricted" };
}

function normalizeRuleReference(value: unknown): Static<typeof expressionRuleInputSchema> {
  if (!Value.Check(expressionRuleInputSchema, value)) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "rules");
  }
  const rule = value as Static<typeof expressionRuleInputSchema>;
  const dependencies = rule.dependencies.map((id) => id.toLowerCase());
  if (new Set(dependencies).size !== dependencies.length) {
    throw new M05FieldDefinitionError("M05_FIELD_DEFINITION_INVALID", "rules");
  }
  return Object.freeze({
    version: 1,
    definition: Object.freeze({ ...rule.definition }),
    dependencies: Object.freeze([...dependencies].sort()),
  }) as Static<typeof expressionRuleInputSchema>;
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

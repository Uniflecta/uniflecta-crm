import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";

/** Increment when the closed expression type algebra changes incompatibly. */
export const M08_TYPE_SYSTEM_VERSION = 1 as const;
export const M08_CONTEXT_SCHEMA_VERSION = "m08.context.v1" as const;
export const M08_FUNCTION_SIGNATURE_VERSION = "m08.function-signature.v1" as const;

const noAdditionalProperties = { additionalProperties: false } as const;
const identifier = Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$" });
const revision = Type.String({ minLength: 1, maxLength: 128 });
const positiveInteger = Type.Integer({ minimum: 1 });
const nonNegativeInteger = Type.Integer({ minimum: 0 });

/** Closed expression type algebra; object/JSON/blob types are intentionally absent. */
export const M08ScalarTypeSchema = Type.Union([
  Type.Object({ kind: Type.Literal("null") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("boolean") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("integer") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("decimal"), precision: Type.Integer({ minimum: 1, maximum: 38 }), scale: Type.Integer({ minimum: 0, maximum: 38 }) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("floating") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("string"), maxLength: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("date") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("time") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("instant") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("duration") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("money"), currencies: Type.Array(Type.String({ minLength: 3, maxLength: 3, pattern: "^[A-Z]{3}$" }), { minItems: 1, maxItems: 64 }) }, noAdditionalProperties),
]);
export type M08ScalarType = Static<typeof M08ScalarTypeSchema>;

const arrayTypeSchema = Type.Object(
  {
    kind: Type.Literal("array"),
    item: Type.Union([
      Type.Object({ kind: Type.Literal("boolean") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("integer") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("decimal"), precision: Type.Integer({ minimum: 1, maximum: 38 }), scale: Type.Integer({ minimum: 0, maximum: 38 }) }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("floating") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("string"), maxLength: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })) }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("date") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("time") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("instant") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("duration") }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("money"), currencies: Type.Array(Type.String({ minLength: 3, maxLength: 3, pattern: "^[A-Z]{3}$" }), { minItems: 1, maxItems: 64 }) }, noAdditionalProperties),
    ]),
    maxItems: Type.Integer({ minimum: 1, maximum: 10_000 }),
  },
  noAdditionalProperties,
);
export const M08ExpressionTypeSchema = Type.Object(
  {
    typeSystemVersion: Type.Literal(M08_TYPE_SYSTEM_VERSION),
    value: Type.Union([M08ScalarTypeSchema, arrayTypeSchema]),
  },
  noAdditionalProperties,
);
export type M08ExpressionType = Static<typeof M08ExpressionTypeSchema>;

/** All runtime values are tagged and closed; nested arbitrary objects cannot enter evaluation. */
export const M08ScalarValueSchema = Type.Union([
  Type.Object({ kind: Type.Literal("null") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("boolean"), value: Type.Boolean() }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("integer"), value: Type.Integer() }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("decimal"), value: Type.String({ minLength: 1, maxLength: 128, pattern: "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$" }) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("floating"), value: Type.Number() }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("string"), value: Type.String({ maxLength: 100_000 }) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("date"), value: Type.String({ minLength: 10, maxLength: 10, pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("time"), value: Type.String({ minLength: 8, maxLength: 12 }) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("instant"), value: Type.String({ minLength: 20, maxLength: 30 }) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("duration"), value: Type.Integer() }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("money"), amount: Type.String({ minLength: 1, maxLength: 128, pattern: "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$" }), currency: Type.String({ minLength: 3, maxLength: 3, pattern: "^[A-Z]{3}$" }) }, noAdditionalProperties),
]);
export type M08ScalarValue = Static<typeof M08ScalarValueSchema>;

const arrayValueSchema = Type.Object(
  { kind: Type.Literal("array"), items: Type.Array(M08ScalarValueSchema, { maxItems: 10_000 }) },
  noAdditionalProperties,
);
export const M08ExpressionValueSchema = Type.Union([M08ScalarValueSchema, arrayValueSchema]);
export type M08ExpressionValue = Static<typeof M08ExpressionValueSchema>;

export const M08ContextRootSchema = Type.Union([
  Type.Literal("record"),
  Type.Literal("previous_record"),
  Type.Literal("actor"),
  Type.Literal("evaluation_time"),
  Type.Literal("variables"),
  Type.Literal("parameters"),
]);
export type M08ContextRoot = Static<typeof M08ContextRootSchema>;

export const M08ContextRootPolicySchema = Type.Object(
  {
    root: M08ContextRootSchema,
    availability: Type.Union([Type.Literal("required"), Type.Literal("optional"), Type.Literal("forbidden")]),
    visibility: Type.Union([Type.Literal("expression"), Type.Literal("internal")]),
    mutability: Type.Literal("read_only"),
  },
  noAdditionalProperties,
);
export type M08ContextRootPolicy = Static<typeof M08ContextRootPolicySchema>;

const declarationSchema = Type.Object(
  {
    id: identifier,
    type: M08ExpressionTypeSchema,
    optional: Type.Boolean(),
    nullable: Type.Boolean(),
    visibility: Type.Union([Type.Literal("expression"), Type.Literal("internal")]),
    mutability: Type.Literal("read_only"),
  },
  noAdditionalProperties,
);
export const M08ContextDeclarationSchema = declarationSchema;
export type M08ContextDeclaration = Static<typeof M08ContextDeclarationSchema>;

/** M04/M05-owned identifiers only; never accepts SQL columns or storage paths. */
export const M08FieldReferenceSchema = Type.Object(
  {
    owner: Type.Literal("m04"),
    objectId: identifier,
    objectRevision: revision,
    fieldId: identifier,
    fieldRevision: revision,
    relationshipPath: Type.Optional(Type.Array(Type.Object({ relationshipId: identifier, revision }, noAdditionalProperties), { maxItems: 16 })),
  },
  noAdditionalProperties,
);
export type M08FieldReference = Static<typeof M08FieldReferenceSchema>;

export const M08FieldResolutionRequestSchema = Type.Object(
  {
    contextRoot: Type.Union([Type.Literal("record"), Type.Literal("previous_record")]),
    reference: M08FieldReferenceSchema,
  },
  noAdditionalProperties,
);
export type M08FieldResolutionRequest = Static<typeof M08FieldResolutionRequestSchema>;

export const M08ContextDefinitionSchema = Type.Object(
  {
    contextSchemaVersion: Type.Literal(M08_CONTEXT_SCHEMA_VERSION),
    typeSystemVersion: Type.Literal(M08_TYPE_SYSTEM_VERSION),
    consumer: identifier,
    allowedRoots: Type.Array(M08ContextRootSchema, { minItems: 1, maxItems: 6 }),
    roots: Type.Array(M08ContextRootPolicySchema, { minItems: 1, maxItems: 6 }),
    variables: Type.Array(declarationSchema, { maxItems: 256 }),
    parameters: Type.Array(declarationSchema, { maxItems: 256 }),
    fieldReferences: Type.Array(M08FieldResolutionRequestSchema, { maxItems: 1_000 }),
  },
  noAdditionalProperties,
);
export type M08ContextDefinition = Static<typeof M08ContextDefinitionSchema>;

const contextBindingSchema = Type.Object(
  { id: identifier, value: M08ExpressionValueSchema },
  noAdditionalProperties,
);
const contextRootValuesSchema = Type.Object(
  {
    root: Type.Union([
      Type.Literal("record"),
      Type.Literal("previous_record"),
      Type.Literal("evaluation_time"),
      Type.Literal("variables"),
      Type.Literal("parameters"),
    ]),
    bindings: Type.Array(contextBindingSchema, { maxItems: 1_000 }),
  },
  noAdditionalProperties,
);
export const M08ContextProjectionSchema = Type.Object(
  {
    projectionVersion: revision,
    schemaVersion: revision,
    roots: Type.Array(contextRootValuesSchema, { maxItems: 6 }),
  },
  noAdditionalProperties,
);
export type M08ContextProjection = Static<typeof M08ContextProjectionSchema>;

export const M08FunctionParameterSchema = Type.Object(
  {
    id: identifier,
    type: M08ExpressionTypeSchema,
    optional: Type.Boolean(),
    nullable: Type.Boolean(),
  },
  noAdditionalProperties,
);
export type M08FunctionParameter = Static<typeof M08FunctionParameterSchema>;

export const M08FunctionSignatureSchema = Type.Object(
  {
    signatureContractVersion: Type.Literal(M08_FUNCTION_SIGNATURE_VERSION),
    id: identifier,
    version: revision,
    parameters: Type.Array(M08FunctionParameterSchema, { maxItems: 64 }),
    result: Type.Object({ type: M08ExpressionTypeSchema, optional: Type.Boolean(), nullable: Type.Boolean() }, noAdditionalProperties),
    purity: Type.Literal("pure"),
    deterministic: Type.Literal(true),
    resourceCost: Type.Object({
      baseOperations: positiveInteger,
      maxOperations: positiveInteger,
      maxOutputBytes: positiveInteger,
    }, noAdditionalProperties),
    compatibility: Type.Object({
      languageVersions: Type.Array(revision, { minItems: 1, maxItems: 16 }),
      typeSystemVersions: Type.Array(Type.Literal(M08_TYPE_SYSTEM_VERSION), { minItems: 1, maxItems: 8 }),
    }, noAdditionalProperties),
  },
  noAdditionalProperties,
);
export type M08FunctionSignature = Static<typeof M08FunctionSignatureSchema>;

export const M08ContextContractDiagnosticCodeSchema = Type.Union([
  Type.Literal("M08_UNKNOWN_TYPE_VERSION"),
  Type.Literal("M08_UNKNOWN_CONTEXT_VERSION"),
  Type.Literal("M08_UNDECLARED_CONTEXT_ROOT"),
  Type.Literal("M08_UNDECLARED_VARIABLE"),
  Type.Literal("M08_UNDECLARED_PARAMETER"),
  Type.Literal("M08_UNDECLARED_FUNCTION"),
  Type.Literal("M08_FUNCTION_SIGNATURE_INCOMPATIBLE"),
]);
export type M08ContextContractDiagnosticCode = Static<typeof M08ContextContractDiagnosticCodeSchema>;

/** Cross-validates closed schemas and declaration/value correspondence without echoing input. */
export function validateM08ContextDefinition(input: unknown): input is M08ContextDefinition {
  if (!Value.Check(M08ContextDefinitionSchema, input)) return false;
  if ([...input.variables, ...input.parameters].some(({ type }) => !isM08ExpressionType(type))) return false;
  const allowed = new Set(input.allowedRoots);
  const rootIds = input.roots.map(({ root }) => root);
  if (new Set(rootIds).size !== rootIds.length || rootIds.some((root) => !allowed.has(root))) return false;
  if (input.roots.some(({ root, availability }) => availability === "forbidden" && allowed.has(root))) return false;
  if (input.allowedRoots.some((root) => !input.roots.some((policy) => policy.root === root && policy.availability !== "forbidden"))) return false;
  return uniqueIds(input.variables) && uniqueIds(input.parameters) &&
    [...input.variables, ...input.parameters].every(({ id }) => !isAuthorityIdentifier(id)) &&
    uniqueReferences(input.fieldReferences);
}

export function validateM08ContextProjection(input: unknown, definitionInput: unknown): input is M08ContextProjection {
  if (!validateM08ContextDefinition(definitionInput) || !Value.Check(M08ContextProjectionSchema, input)) return false;
  const definition = definitionInput;
  const rootValues = new Map(input.roots.map((root) => [root.root, root.bindings]));
  if (rootValues.size !== input.roots.length) return false;
  for (const root of input.roots) {
    const policy = definition.roots.find((candidate) => candidate.root === root.root);
    if (!policy || policy.availability === "forbidden" || policy.visibility !== "expression" || !definition.allowedRoots.includes(root.root)) return false;
    if (!uniqueIds(root.bindings)) return false;
    const declarations = root.root === "variables" ? definition.variables
      : root.root === "parameters" ? definition.parameters
      : undefined;
    if (declarations) {
      if (root.bindings.some(({ id, value }) => {
        const declaration = declarations.find((candidate) => candidate.id === id);
        return !declaration || !valueMatchesDeclaration(value, declaration);
      })) return false;
      if (declarations.some(({ id, optional }) => !optional && !root.bindings.some((binding) => binding.id === id))) return false;
    }
  }
  return definition.allowedRoots.filter((root) => root !== "actor").every((root) => {
    const policy = definition.roots.find((candidate) => candidate.root === root);
    return policy?.availability !== "required" || rootValues.has(root);
  });
}

export function isM08FunctionSignature(input: unknown): input is M08FunctionSignature {
  if (!Value.Check(M08FunctionSignatureSchema, input)) return false;
  const ids = input.parameters.map(({ id }) => id);
  return new Set(ids).size === ids.length && !ids.some(isAuthorityIdentifier) &&
    input.parameters.every(({ type }) => isM08ExpressionType(type)) && isM08ExpressionType(input.result.type) &&
    input.resourceCost.baseOperations <= input.resourceCost.maxOperations &&
    uniqueStrings(input.compatibility.languageVersions) &&
    new Set(input.compatibility.typeSystemVersions).size === input.compatibility.typeSystemVersions.length;
}

export function isM08ExpressionType(input: unknown): input is M08ExpressionType {
  if (!Value.Check(M08ExpressionTypeSchema, input)) return false;
  const value = input.value;
  if (value.kind === "decimal" && value.scale > value.precision) return false;
  if (value.kind === "money" && new Set(value.currencies).size !== value.currencies.length) return false;
  if (value.kind === "array") {
    if (value.item.kind === "decimal" && value.item.scale > value.item.precision) return false;
    if (value.item.kind === "money" && new Set(value.item.currencies).size !== value.item.currencies.length) return false;
  }
  return true;
}

function valueMatchesDeclaration(value: M08ExpressionValue, declaration: M08ContextDeclaration): boolean {
  if (value.kind === "null") return declaration.nullable;
  const declared = declaration.type.value;
  if (declared.kind === "array") {
    return value.kind === "array" && value.items.length <= declared.maxItems && value.items.every((item) => scalarValueMatches(item, declared.item));
  }
  if (value.kind === "array") return false;
  return scalarValueMatches(value, declared);
}

function scalarValueMatches(value: M08ScalarValue, declared: M08ScalarType): boolean {
  if (value.kind !== declared.kind) return false;
  if (value.kind === "string" && declared.kind === "string") return declared.maxLength === undefined || value.value.length <= declared.maxLength;
  if (value.kind === "money" && declared.kind === "money") return declared.currencies.includes(value.currency);
  if (value.kind === "decimal" && declared.kind === "decimal") {
    const unsigned = value.value.startsWith("-") ? value.value.slice(1) : value.value;
    const [whole = "", fraction = ""] = unsigned.split(".");
    return whole.length + fraction.length <= declared.precision && fraction.length <= declared.scale;
  }
  return true;
}

function uniqueIds<T extends { readonly id: string }>(items: readonly T[]): boolean {
  return new Set(items.map(({ id }) => id)).size === items.length;
}
function uniqueReferences(items: readonly M08FieldResolutionRequest[]): boolean {
  const ids = items.map(({ contextRoot, reference }) => `${contextRoot}:${reference.objectId}:${reference.fieldId}:${reference.relationshipPath?.map(({ relationshipId }) => relationshipId).join("/") ?? ""}`);
  return new Set(ids).size === ids.length;
}
function uniqueStrings(items: readonly string[]): boolean {
  return items.every((item) => item.length > 0) && new Set(items).size === items.length;
}

function isAuthorityIdentifier(id: string): boolean {
  return new Set(["tenant", "tenant_id", "actor", "actor_id", "principal", "principal_id", "authorization", "permissions"]).has(id.toLowerCase());
}

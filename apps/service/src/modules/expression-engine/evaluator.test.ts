import { describe, expect, it, vi } from "vitest";
import {
  type M08ContextDefinition,
  type M08ExpressionType,
  type M08ExpressionValue,
  type M08FieldReference,
  type M08FunctionSignature,
} from "./context-contracts.js";
import { evaluateM08Expression, type M08FunctionImplementation, type M08FunctionRegistrySnapshot } from "./evaluator.js";
import { parseM08Expression } from "./parser.js";
import { M08_LANGUAGE_VERSION, type M08TypeCheckPins, type M08TypeResolutionPorts, type M08TypedExpressionPlan, typeCheckM08Expression } from "./type-checker.js";

const limits = {
  maxSourceLength: 4_096,
  maxTokens: 512,
  maxDepth: 64,
  maxReferences: 32,
  maxOperations: 10_000,
  maxCollectionItems: 128,
  maxOutputBytes: 16_384,
  maxDiagnostics: 8,
  maxBatchCases: 20,
} as const;
const pins: M08TypeCheckPins = { schemaRevision: "schema-7", contextRevision: "context-3", functionRegistryRevision: "functions-2" };
const integerType: M08ExpressionType = { typeSystemVersion: 1, value: { kind: "integer" } };
const decimalType: M08ExpressionType = { typeSystemVersion: 1, value: { kind: "decimal", precision: 12, scale: 2 } };
const fieldReference: M08FieldReference = {
  owner: "m04",
  objectId: "lead",
  objectRevision: "lead-5",
  fieldId: "score",
  fieldRevision: "field-3",
};
const definition: M08ContextDefinition = {
  contextSchemaVersion: "m08.context.v1",
  typeSystemVersion: 1,
  consumer: "m05.calculated-field",
  allowedRoots: ["variables", "parameters", "record", "previous_record", "evaluation_time"],
  roots: [
    { root: "variables", availability: "required", visibility: "expression", mutability: "read_only" },
    { root: "parameters", availability: "optional", visibility: "expression", mutability: "read_only" },
    { root: "record", availability: "required", visibility: "expression", mutability: "read_only" },
    { root: "previous_record", availability: "optional", visibility: "expression", mutability: "read_only" },
    { root: "evaluation_time", availability: "optional", visibility: "expression", mutability: "read_only" },
  ],
  variables: [
    { id: "amount", type: decimalType, optional: false, nullable: false, visibility: "expression", mutability: "read_only" },
    { id: "maybe", type: integerType, optional: true, nullable: true, visibility: "expression", mutability: "read_only" },
  ],
  parameters: [],
  fieldReferences: [{ contextRoot: "record", reference: fieldReference }],
};
const context = {
  projectionVersion: pins.contextRevision,
  schemaVersion: pins.schemaRevision,
  roots: [
    { root: "variables" as const, bindings: [{ id: "amount", value: { kind: "decimal" as const, value: "2.50" } }, { id: "maybe", value: { kind: "null" as const } }] },
    { root: "parameters" as const, bindings: [] },
    { root: "record" as const, bindings: [{ id: "score", value: { kind: "integer" as const, value: 5 } }] },
    { root: "previous_record" as const, bindings: [] },
    { root: "evaluation_time" as const, bindings: [] },
  ],
};

const roundSignature: M08FunctionSignature = {
  signatureContractVersion: "m08.function-signature.v1",
  id: "core.math.double",
  version: "1",
  parameters: [{ id: "value", type: integerType, optional: false, nullable: false }],
  result: { type: integerType, optional: false, nullable: false },
  purity: "pure",
  deterministic: true,
  resourceCost: { baseOperations: 1, maxOperations: 16, maxOutputBytes: 64 },
  compatibility: { languageVersions: [M08_LANGUAGE_VERSION], typeSystemVersions: [1] },
};

function typePorts(): M08TypeResolutionPorts {
  return {
    authorizeDefinition: async () => "authorized",
    resolveField: async ({ root, name }) => root === "record" && name === "score"
      ? { status: "resolved", authorization: "authorized", reference: fieldReference, schemaRevision: pins.schemaRevision, type: integerType, optional: false, nullable: false }
      : { status: "not_found" },
    resolveContextReference: async () => ({ status: "not_found" }),
    resolveFunctions: async ({ name }) => name === roundSignature.id ? { status: "resolved", signatures: [roundSignature] } : { status: "not_found" },
  };
}
async function plan(source: string): Promise<M08TypedExpressionPlan> {
  const parsed = parseM08Expression(source, limits);
  if (!parsed.ok) throw new Error("Test expression did not parse.");
  const result = await typeCheckM08Expression({ ast: parsed.ast, contextDefinition: definition, pins, limits, ports: typePorts() });
  if (!result.ok) throw new Error(`Test expression did not type-check: ${result.diagnostics[0]?.code ?? result.code}`);
  return result.plan;
}
function evaluate(expressionPlan: unknown, override: Record<string, unknown> = {}, registry?: M08FunctionRegistrySnapshot) {
  return evaluateM08Expression({ plan: expressionPlan, contextDefinition: definition, context, limits, ...override }, registry);
}
function success(result: ReturnType<typeof evaluateM08Expression>) {
  expect(result.status).toBe("success");
  if (result.status !== "success") throw new Error("Expected evaluation success.");
  return result.result;
}

describe("M08-08 deterministic bounded AST evaluation", () => {
  it("evaluates exact arithmetic and preserves deterministic replay", async () => {
    const expressionPlan = await plan("1 + 2 * 3");
    const first = evaluate(expressionPlan);
    const second = evaluate(expressionPlan);
    expect(success(first)).toEqual({ kind: "integer", value: 7 });
    expect(second).toEqual(first);
    expect(first).toMatchObject({ status: "success", revisionPins: { evaluatorVersion: "m08.evaluator.v1" } });
    expect(success(evaluate(await plan("1 / 8")))).toEqual({ kind: "decimal", value: "0.125" });
    expect(success(evaluate(await plan("1 / 3")))).toEqual({ kind: "decimal", value: "0.333333333333333333" });
    expect(success(evaluate(await plan("10 - 3 - 2")))).toEqual({ kind: "integer", value: 5 });
  });

  it("short-circuits logical operators and conditionals", async () => {
    expect(success(evaluate(await plan("true || (1 / 0 == 0)")))).toEqual({ kind: "boolean", value: true });
    expect(success(evaluate(await plan("false && (1 / 0 == 0)")))).toEqual({ kind: "boolean", value: false });
    expect(success(evaluate(await plan("true ? 4 : 1 % 0")))).toEqual({ kind: "integer", value: 4 });
    expect(evaluate(await plan("(variables.maybe == null) ? 1 : 2"))).toMatchObject({ status: "failure", code: "evaluation_failure", diagnostics: [{ code: "M08_UNKNOWN_CONDITION" }] });
    expect(success(evaluate(await plan('"𐀀" < ""')))).toEqual({ kind: "boolean", value: false });
  });

  it("uses the explicit authorized projection and distinguishes null from missing", async () => {
    expect(success(evaluate(await plan("variables.amount + 1.25")))).toEqual({ kind: "decimal", value: "3.75" });
    expect(success(evaluate(await plan("record.score + 1")))).toEqual({ kind: "integer", value: 6 });
    expect(evaluate(await plan("variables.maybe == null"))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_RESULT_NOT_SERIALIZABLE" }] });
    expect(evaluate(await plan("variables.maybe == variables.maybe"))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_RESULT_NOT_SERIALIZABLE" }] });
    const absent = { ...context, roots: context.roots.map((root) => root.root === "variables" ? { ...root, bindings: root.bindings.filter(({ id }) => id !== "maybe") } : root) };
    expect(evaluate(await plan("variables.maybe"), { context: absent })).toMatchObject({ status: "failure", code: "evaluation_failure" });
  });

  it("enforces runtime value validation, version pins, and evaluation budgets", async () => {
    const expressionPlan = await plan("1 + 2");
    expect(evaluate({ ...expressionPlan, pins: { ...pins, schemaRevision: "old" } })).toMatchObject({ status: "failure", code: "invalid_revision" });
    expect(evaluate(expressionPlan, { context: { ...context, schemaVersion: "old" } })).toMatchObject({ status: "failure", code: "invalid_revision" });
    expect(evaluate(expressionPlan, { limits: { ...limits, maxOperations: 1 } })).toMatchObject({ status: "failure", code: "limit_exceeded", diagnostics: [{ code: "M08_EVALUATION_OPERATION_LIMIT_EXCEEDED" }] });
    expect(evaluate(expressionPlan, { limits: { ...limits, maxDepth: 1 } })).toMatchObject({ status: "failure", code: "limit_exceeded" });
    const malformedContext = { ...context, roots: context.roots.map((root) => root.root === "variables" ? { ...root, bindings: root.bindings.map((binding) => binding.id === "amount" ? { ...binding, value: { kind: "integer", value: 2 } } : binding) } : root) };
    expect(evaluate(await plan("variables.amount"), { context: malformedContext })).toMatchObject({ status: "failure", code: "evaluation_failure" });
    const accessorInput = Object.defineProperty({ plan: expressionPlan, contextDefinition: definition, context, limits }, "context", { get: vi.fn(() => context), enumerable: true });
    expect(evaluateM08Expression(accessorInput)).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_INVALID_EVALUATION_INPUT" }] });
  });

  it("bounds output and rejects unsafe integer overflow", async () => {
    expect(evaluate(await plan("[1, 2, 3]"), { limits: { ...limits, maxOutputBytes: 8 } })).toMatchObject({ status: "failure", code: "limit_exceeded", diagnostics: [{ code: "M08_EVALUATION_OUTPUT_LIMIT_EXCEEDED" }] });
    expect(evaluate(await plan("9007199254740991 + 1"))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_NUMERIC_OVERFLOW" }] });
    expect(evaluate(await plan("1 / 0"))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_DIVISION_BY_ZERO" }] });
  });

  it("uses only the pinned trusted function snapshot and validates function output", async () => {
    const expressionPlan = await plan("core.math.double(3)");
    const evaluateFunction: M08FunctionImplementation["evaluate"] = vi.fn((args: readonly M08ExpressionValue[]) => {
      const first = args[0];
      if (!first || first.kind !== "integer") throw new Error("Unexpected test argument.");
      return { kind: "integer", value: first.value * 2 };
    });
    const functionRegistry: M08FunctionRegistrySnapshot = {
      revision: pins.functionRegistryRevision,
      implementations: [{ signature: roundSignature, evaluate: evaluateFunction }],
    };
    expect(success(evaluate(expressionPlan, {}, functionRegistry))).toEqual({ kind: "integer", value: 6 });
    expect(evaluateFunction).toHaveBeenCalledTimes(1);
    expect(evaluate(expressionPlan, {}, { ...functionRegistry, revision: "old" })).toMatchObject({ status: "failure", code: "dependency_failure" });
    const invalid = { ...functionRegistry, implementations: [{ signature: roundSignature, evaluate: () => ({ kind: "string", value: "wrong" }) }] };
    expect(evaluate(expressionPlan, {}, invalid)).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_INVALID_FUNCTION_RESULT" }] });
  });
});

import { describe, expect, it } from "vitest";
import {
  M08_BUILTIN_FUNCTION_REGISTRY_REVISION,
  createM08BuiltinFunctionRegistrySnapshot,
  listM08BuiltinFunctionDocumentation,
  listM08BuiltinFunctionSignatures,
  resolveM08BuiltinFunctions,
} from "./builtins.js";
import type { M08ContextDefinition } from "./context-contracts.js";
import { evaluateM08Expression } from "./evaluator.js";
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
const pins: M08TypeCheckPins = {
  schemaRevision: "schema-1",
  contextRevision: "context-1",
  functionRegistryRevision: M08_BUILTIN_FUNCTION_REGISTRY_REVISION,
};
const definition: M08ContextDefinition = {
  contextSchemaVersion: "m08.context.v1",
  typeSystemVersion: 1,
  consumer: "m08.test",
  allowedRoots: ["variables"],
  roots: [{ root: "variables", availability: "required", visibility: "expression", mutability: "read_only" }],
  variables: [],
  parameters: [],
  fieldReferences: [],
};
const context = {
  projectionVersion: pins.contextRevision,
  schemaVersion: pins.schemaRevision,
  roots: [{ root: "variables" as const, bindings: [] }],
};
const ports: M08TypeResolutionPorts = {
  authorizeDefinition: async () => "authorized",
  resolveField: async () => ({ status: "not_found" }),
  resolveContextReference: async () => ({ status: "not_found" }),
  resolveFunctions: async (input) => resolveM08BuiltinFunctions(input),
};

async function compile(source: string): Promise<M08TypedExpressionPlan> {
  const parsed = parseM08Expression(source, limits);
  if (!parsed.ok) throw new Error("Built-in test expression did not parse.");
  const checked = await typeCheckM08Expression({ ast: parsed.ast, contextDefinition: definition, pins, limits, ports });
  if (!checked.ok) throw new Error(`Built-in test expression did not type-check: ${checked.diagnostics[0]?.code ?? checked.code}`);
  return checked.plan;
}

function run(plan: M08TypedExpressionPlan) {
  return evaluateM08Expression({ plan, contextDefinition: definition, context, limits }, createM08BuiltinFunctionRegistrySnapshot());
}

describe("M08-09 closed built-in function registry", () => {
  it("publishes a fixed, immutable, version-pinned catalogue", () => {
    const signatures = listM08BuiltinFunctionSignatures();
    const keys = signatures.map(({ id, version }) => `${id}@${version}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(signatures.map(({ id }) => id).sort()).toEqual([
      "core.convert.decimalToInteger",
      "core.convert.integerToDecimal",
      "core.convert.stringToDecimal",
    ]);
    expect(signatures.every(({ purity, deterministic, version }) => purity === "pure" && deterministic && version === "1")).toBe(true);
    expect(listM08BuiltinFunctionDocumentation().map(({ id, version, example }) => ({ id, version, example }))).toEqual([
      { id: "core.convert.integerToDecimal", version: "1", example: "core.convert.integerToDecimal(42)" },
      { id: "core.convert.stringToDecimal", version: "1", example: 'core.convert.stringToDecimal("-12.34")' },
      { id: "core.convert.decimalToInteger", version: "1", example: "core.convert.decimalToInteger(12.000)" },
    ]);
    expect(Object.isFrozen(signatures)).toBe(true);
    expect(Object.isFrozen(createM08BuiltinFunctionRegistrySnapshot())).toBe(true);
    expect(createM08BuiltinFunctionRegistrySnapshot().revision).toBe(M08_BUILTIN_FUNCTION_REGISTRY_REVISION);
    expect(resolveM08BuiltinFunctions({
      name: "core.convert.stringToDecimal",
      languageVersion: M08_LANGUAGE_VERSION,
      typeSystemVersion: 1,
      registryRevision: "m08.functions.builtin.v0",
    })).toEqual({ status: "dependency_failure" });
    expect(resolveM08BuiltinFunctions({
      name: "core.convert.stringToDecimal",
      languageVersion: M08_LANGUAGE_VERSION,
      typeSystemVersion: 1,
      registryRevision: M08_BUILTIN_FUNCTION_REGISTRY_REVISION,
    })).toMatchObject({ status: "resolved", signatures: [{ version: "1" }] });
  });

  it("converts canonical decimals and exact integers deterministically", async () => {
    expect(run(await compile("core.convert.integerToDecimal(42)"))).toMatchObject({ status: "success", result: { kind: "decimal", value: "42" } });
    expect(run(await compile('core.convert.stringToDecimal("-12.3400")'))).toMatchObject({ status: "success", result: { kind: "decimal", value: "-12.34" } });
    expect(run(await compile('core.convert.stringToDecimal("0.000")'))).toMatchObject({ status: "success", result: { kind: "decimal", value: "0" } });
    expect(run(await compile("core.convert.decimalToInteger(12.000)"))).toMatchObject({ status: "success", result: { kind: "integer", value: 12 } });
    expect(run(await compile("core.convert.decimalToInteger(-0.0)"))).toMatchObject({ status: "success", result: { kind: "integer", value: 0 } });
  });

  it("rejects malformed, fractional, and out-of-range conversions with stable codes", async () => {
    expect(run(await compile('core.convert.stringToDecimal(" 1.2")'))).toMatchObject({ status: "failure", code: "evaluation_failure", diagnostics: [{ code: "M08_CONVERSION_FAILED" }] });
    expect(run(await compile('core.convert.stringToDecimal("1e2")'))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_CONVERSION_FAILED" }] });
    expect(run(await compile("core.convert.decimalToInteger(1.25)"))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_CONVERSION_FAILED" }] });
    expect(run(await compile("core.convert.decimalToInteger(9007199254740992.0)"))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_NUMERIC_OVERFLOW" }] });
    expect(run(await compile('core.convert.stringToDecimal("1.1234567890123456789")'))).toMatchObject({ status: "failure", diagnostics: [{ code: "M08_NUMERIC_OVERFLOW" }] });
  });
});

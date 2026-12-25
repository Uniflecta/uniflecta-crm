import { describe, expect, it } from "vitest";
import {
  type M08ContextDefinition,
  type M08ExpressionType,
  type M08FieldReference,
  type M08FunctionSignature,
} from "./context-contracts.js";
import { parseM08Expression } from "./parser.js";
import {
  M08_LANGUAGE_VERSION,
  type M08TypeCheckInput,
  type M08TypeResolutionPorts,
  type M08TypeCheckPins,
  typeCheckM08Expression,
} from "./type-checker.js";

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
  schemaRevision: "schema-7",
  contextRevision: "context-3",
  functionRegistryRevision: "functions-2",
};

const decimalType: M08ExpressionType = { typeSystemVersion: 1, value: { kind: "decimal", precision: 12, scale: 2 } };
const integerType: M08ExpressionType = { typeSystemVersion: 1, value: { kind: "integer" } };
const booleanType: M08ExpressionType = { typeSystemVersion: 1, value: { kind: "boolean" } };
const fieldReference: M08FieldReference = {
  owner: "m04",
  objectId: "lead",
  objectRevision: "lead-5",
  fieldId: "score",
  fieldRevision: "field-3",
};

const definition = {
  contextSchemaVersion: "m08.context.v1",
  typeSystemVersion: 1,
  consumer: "m05.calculated-field",
  allowedRoots: ["record", "previous_record", "variables", "parameters", "evaluation_time", "actor"],
  roots: [
    { root: "record", availability: "required", visibility: "expression", mutability: "read_only" },
    { root: "previous_record", availability: "optional", visibility: "expression", mutability: "read_only" },
    { root: "variables", availability: "required", visibility: "expression", mutability: "read_only" },
    { root: "parameters", availability: "optional", visibility: "expression", mutability: "read_only" },
    { root: "evaluation_time", availability: "required", visibility: "expression", mutability: "read_only" },
    { root: "actor", availability: "optional", visibility: "internal", mutability: "read_only" },
  ],
  variables: [
    { id: "adjustment", type: decimalType, optional: false, nullable: false, visibility: "expression", mutability: "read_only" },
    { id: "optional_value", type: integerType, optional: true, nullable: true, visibility: "expression", mutability: "read_only" },
  ],
  parameters: [],
  fieldReferences: [
    { contextRoot: "record", reference: fieldReference },
  ],
} as const satisfies M08ContextDefinition;

const roundSignature: M08FunctionSignature = {
  signatureContractVersion: "m08.function-signature.v1",
  id: "core.math.round",
  version: "2",
  parameters: [{ id: "value", type: decimalType, optional: false, nullable: false }],
  result: { type: integerType, optional: false, nullable: false },
  purity: "pure",
  deterministic: true,
  resourceCost: { baseOperations: 1, maxOperations: 16, maxOutputBytes: 64 },
  compatibility: { languageVersions: [M08_LANGUAGE_VERSION], typeSystemVersions: [1] },
};

function parsed(source: string) {
  const result = parseM08Expression(source, limits);
  if (!result.ok) throw new Error("Test expression did not parse.");
  return result.ast;
}

function ports(overrides: Partial<M08TypeResolutionPorts> = {}): M08TypeResolutionPorts {
  return {
    authorizeDefinition: async () => "authorized",
    resolveField: async ({ root, name }) => root === "record" && name === "score"
      ? { status: "resolved", authorization: "authorized", reference: fieldReference, schemaRevision: pins.schemaRevision, type: decimalType, optional: false, nullable: true }
      : { status: "not_found" },
    resolveContextReference: async () => ({ status: "not_found" }),
    resolveFunctions: async ({ name }) => name === "core.math.round"
      ? { status: "resolved", signatures: [roundSignature] }
      : { status: "not_found" },
    ...overrides,
  };
}

function input(source: string, override: Partial<M08TypeCheckInput> = {}): M08TypeCheckInput {
  return {
    ast: parsed(source),
    contextDefinition: definition,
    pins,
    limits,
    ports: ports(),
    ...override,
  };
}

describe("M08-06 pinned name resolution and expression type checking", () => {
  it("resolves owner field references and declared variable types into a typed plan", async () => {
    const result = await typeCheckM08Expression(input("record.score + variables.adjustment"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan).toMatchObject({
      typedAstVersion: "m08.typed-ast.v1",
      pins,
      result: { type: { value: { kind: "decimal" } }, optional: false, nullable: true },
      referenceCount: 2,
      functionCount: 0,
      root: {
        kind: "binary",
        operator: "+",
        left: { binding: fieldReference, type: { value: { kind: "decimal" } }, nullable: true },
        right: { binding: { root: "variables", id: "adjustment" }, type: decimalType },
      },
    });
  });

  it("infers literal, conditional, collection, and built-in overload result types", async () => {
    const literal = await typeCheckM08Expression(input("[1, 2, 3]"));
    expect(literal).toMatchObject({ ok: true, plan: { result: { type: { value: { kind: "array", item: { kind: "integer" }, maxItems: 3 } } } } });

    const conditional = await typeCheckM08Expression(input("true ? 1 : null"));
    expect(conditional).toMatchObject({ ok: true, plan: { result: { type: integerType, nullable: true } } });

    const call = await typeCheckM08Expression(input("core.math.round(variables.adjustment)"));
    expect(call).toMatchObject({ ok: true, plan: { functionCount: 1, result: { type: integerType }, root: { signature: roundSignature } } });
  });

  it("rejects undeclared, ambiguous, stale, and unauthorized references without leaking names", async () => {
    const missing = await typeCheckM08Expression(input("record.secret"));
    expect(missing).toMatchObject({ ok: false, code: "reference_error", diagnostics: [{ code: "M08_UNRESOLVED_REFERENCE" }] });

    const unauthorized = await typeCheckM08Expression(input("record.score", {
      ports: ports({ resolveField: async () => ({ status: "denied" }) }),
    }));
    expect(unauthorized).toMatchObject({ ok: false, code: "access_denied", diagnostics: [{ disclosure: "omitted" }] });
    if (!unauthorized.ok) {
      expect(JSON.stringify(unauthorized.diagnostics)).not.toContain("score");
      expect(unauthorized.diagnostics[0]).not.toHaveProperty("span");
    }

    const stale = await typeCheckM08Expression(input("record.score", {
      ports: ports({ resolveField: async () => ({ status: "resolved", authorization: "authorized", reference: fieldReference, schemaRevision: "schema-old", type: decimalType, optional: false, nullable: false }) }),
    }));
    expect(stale).toMatchObject({ ok: false, code: "invalid_revision", diagnostics: [{ code: "M08_STALE_SCHEMA_REFERENCE" }] });

    const ambiguous = await typeCheckM08Expression(input("record.score", {
      ports: ports({ resolveField: async () => ({ status: "ambiguous" }) }),
    }));
    expect(ambiguous).toMatchObject({ ok: false, code: "reference_error", diagnostics: [{ code: "M08_AMBIGUOUS_REFERENCE" }] });
  });

  it("enforces operators, branch compatibility, nullability, and declared result type", async () => {
    for (const source of ["true + 1", '"x" < 2', "[1] == [1]", "true ? 1 : false", "[]"]) {
      expect(await typeCheckM08Expression(input(source))).toMatchObject({ ok: false, code: "type_error" });
    }
    expect(await typeCheckM08Expression(input("variables.optional_value + 1"))).toMatchObject({ ok: true, plan: { result: { optional: true, nullable: true } } });
    expect(await typeCheckM08Expression(input("1", { expectedResult: { type: booleanType, optional: false, nullable: false } })))
      .toMatchObject({ ok: false, diagnostics: [{ code: "M08_DECLARED_RESULT_TYPE_MISMATCH" }] });
    expect(await typeCheckM08Expression(input("record.score", { expectedResult: { type: decimalType, optional: false, nullable: true } })))
      .toMatchObject({ ok: true });
    expect(await typeCheckM08Expression(input("record.score", { expectedResult: { type: decimalType, optional: false, nullable: false } })))
      .toMatchObject({ ok: false, diagnostics: [{ code: "M08_DECLARED_RESULT_TYPE_MISMATCH" }] });
    expect(await typeCheckM08Expression(input("variables.optional_value", { expectedResult: { type: integerType, optional: false, nullable: true } })))
      .toMatchObject({ ok: false, diagnostics: [{ code: "M08_DECLARED_RESULT_TYPE_MISMATCH" }] });

    const internalVariables = { ...definition, roots: definition.roots.map((root) => root.root === "variables" ? { ...root, visibility: "internal" as const } : root) };
    expect(await typeCheckM08Expression(input("variables.adjustment", { contextDefinition: internalVariables })))
      .toMatchObject({ ok: false, code: "reference_error", diagnostics: [{ code: "M08_UNDECLARED_CONTEXT_ROOT" }] });
  });

  it("selects exactly one applicable overload and fails closed on registry and owner-port failures", async () => {
    const ambiguous = await typeCheckM08Expression(input("core.math.round(1.0)", {
      ports: ports({ resolveFunctions: async () => ({ status: "resolved", signatures: [
        roundSignature,
        { ...roundSignature, version: "3" },
      ] }) }),
    }));
    expect(ambiguous).toMatchObject({ ok: false, diagnostics: [{ code: "M08_AMBIGUOUS_FUNCTION_OVERLOAD" }] });

    expect(await typeCheckM08Expression(input("record.score", {
      ports: ports({ authorizeDefinition: async () => "denied" }),
    }))).toMatchObject({ ok: false, code: "access_denied", diagnostics: [{ disclosure: "omitted" }] });

    expect(await typeCheckM08Expression(input("record.score", {
      ports: ports({ resolveField: async () => ({ status: "dependency_failure" }) }),
    }))).toMatchObject({ ok: false, code: "dependency_failure" });
  });

  it("enforces type-check work and reference budgets and validates untrusted AST shape", async () => {
    await expect(typeCheckM08Expression(null)).resolves.toMatchObject({ ok: false, diagnostics: [{ code: "M08_INVALID_TYPE_CHECK_INPUT" }] });
    expect(await typeCheckM08Expression(input("record.score + record.score", {
      limits: { ...limits, maxReferences: 1 },
    }))).toMatchObject({ ok: false, code: "limit_exceeded", diagnostics: [{ code: "M08_TYPE_CHECK_REFERENCE_LIMIT_EXCEEDED" }] });

    expect(await typeCheckM08Expression(input("1 + 2", {
      limits: { ...limits, maxOperations: 1 },
    }))).toMatchObject({ ok: false, code: "limit_exceeded", diagnostics: [{ code: "M08_TYPE_CHECK_WORK_LIMIT_EXCEEDED" }] });

    expect(await typeCheckM08Expression(input("1", {
      ast: { ...parsed("1"), extra: "untrusted" },
    }))).toMatchObject({ ok: false, diagnostics: [{ code: "M08_INVALID_TYPE_CHECK_INPUT" }] });
  });
});
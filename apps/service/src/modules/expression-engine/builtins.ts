import { isM08FunctionSignature, type M08FunctionSignature } from "./context-contracts.js";
import {
  M08FunctionEvaluationError,
  type M08FunctionImplementation,
  type M08FunctionRegistrySnapshot,
} from "./evaluator.js";
import { M08_LANGUAGE_VERSION, type M08FunctionResolution } from "./type-checker.js";

/** Bump when any built-in signature or behavior changes. */
export const M08_BUILTIN_FUNCTION_REGISTRY_REVISION = "m08.functions.builtin.v1" as const;

export interface M08BuiltinFunctionDocumentation {
  readonly id: string;
  readonly version: string;
  readonly summary: string;
  readonly example: string;
}

const integerType = { typeSystemVersion: 1, value: { kind: "integer" } } as const;
const decimalType = { typeSystemVersion: 1, value: { kind: "decimal", precision: 38, scale: 18 } } as const;
const stringType = { typeSystemVersion: 1, value: { kind: "string", maxLength: 100_000 } } as const;

const signatureBase = {
  signatureContractVersion: "m08.function-signature.v1",
  purity: "pure",
  deterministic: true,
} as const;

const integerToDecimal: M08FunctionSignature = {
  ...signatureBase,
  id: "core.convert.integerToDecimal",
  version: "1",
  parameters: [{ id: "value", type: integerType, optional: false, nullable: false }],
  result: { type: decimalType, optional: false, nullable: false },
  resourceCost: { baseOperations: 1, maxOperations: 2, maxOutputBytes: 128 },
  compatibility: { languageVersions: [M08_LANGUAGE_VERSION], typeSystemVersions: [1] },
};
const stringToDecimal: M08FunctionSignature = {
  ...signatureBase,
  id: "core.convert.stringToDecimal",
  version: "1",
  parameters: [{ id: "value", type: stringType, optional: false, nullable: false }],
  result: { type: decimalType, optional: false, nullable: false },
  resourceCost: { baseOperations: 1, maxOperations: 100_001, maxOutputBytes: 128 },
  compatibility: { languageVersions: [M08_LANGUAGE_VERSION], typeSystemVersions: [1] },
};
const decimalToInteger: M08FunctionSignature = {
  ...signatureBase,
  id: "core.convert.decimalToInteger",
  version: "1",
  parameters: [{ id: "value", type: decimalType, optional: false, nullable: false }],
  result: { type: integerType, optional: false, nullable: false },
  resourceCost: { baseOperations: 1, maxOperations: 129, maxOutputBytes: 64 },
  compatibility: { languageVersions: [M08_LANGUAGE_VERSION], typeSystemVersions: [1] },
};

const definitions: readonly M08FunctionImplementation[] = [
  {
    signature: integerToDecimal,
    evaluate(args, budget) {
      budget.chargeOperations();
      const value = args[0];
      if (!value || value.kind !== "integer" || !Number.isSafeInteger(value.value)) {
        throw new M08FunctionEvaluationError("M08_CONVERSION_FAILED");
      }
      return { kind: "decimal", value: String(value.value) };
    },
  },
  {
    signature: stringToDecimal,
    evaluate(args, budget) {
      const value = args[0];
      if (!value || value.kind !== "string") throw new M08FunctionEvaluationError("M08_CONVERSION_FAILED");
      budget.chargeOperations(value.value.length + 1);
      if (value.value.length > 100_000 || !/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value.value)) {
        throw new M08FunctionEvaluationError("M08_CONVERSION_FAILED");
      }
      const unsigned = value.value.startsWith("-") ? value.value.slice(1) : value.value;
      const [whole = "", rawFraction = ""] = unsigned.split(".");
      if (whole.length + rawFraction.length > 38 || rawFraction.length > 18) {
        throw new M08FunctionEvaluationError("M08_NUMERIC_OVERFLOW");
      }
      const fraction = rawFraction.replace(/0+$/, "");
      const magnitude = fraction.length === 0 ? whole : `${whole}.${fraction}`;
      const canonical = /^0(?:\.0*)?$/.test(magnitude) ? "0" : `${value.value.startsWith("-") ? "-" : ""}${magnitude}`;
      return { kind: "decimal", value: canonical };
    },
  },
  {
    signature: decimalToInteger,
    evaluate(args, budget) {
      const value = args[0];
      if (!value || value.kind !== "decimal") throw new M08FunctionEvaluationError("M08_CONVERSION_FAILED");
      budget.chargeOperations(value.value.length + 1);
      if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value.value)) {
        throw new M08FunctionEvaluationError("M08_CONVERSION_FAILED");
      }
      const [whole = "0", fraction = ""] = value.value.split(".");
      if (/[1-9]/.test(fraction)) throw new M08FunctionEvaluationError("M08_CONVERSION_FAILED");
      const number = Number(`${value.value.startsWith("-") ? "-" : ""}${whole}`);
      if (!Number.isSafeInteger(number)) throw new M08FunctionEvaluationError("M08_NUMERIC_OVERFLOW");
      return { kind: "integer", value: number };
    },
  },
];

const documentation: readonly M08BuiltinFunctionDocumentation[] = Object.freeze([
  Object.freeze({ id: "core.convert.integerToDecimal", version: "1", summary: "Convert an exact integer to a decimal without changing its value.", example: "core.convert.integerToDecimal(42)" }),
  Object.freeze({ id: "core.convert.stringToDecimal", version: "1", summary: "Parse a canonical, locale-independent decimal string; whitespace and exponent notation are rejected.", example: 'core.convert.stringToDecimal("-12.34")' }),
  Object.freeze({ id: "core.convert.decimalToInteger", version: "1", summary: "Convert an exact integral decimal within the safe integer range; fractional values are rejected.", example: "core.convert.decimalToInteger(12.000)" }),
]);

const signaturesByName = new Map<string, readonly M08FunctionSignature[]>();
for (const implementation of definitions) {
  if (!isM08FunctionSignature(implementation.signature)) throw new Error("Invalid built-in function signature.");
  const signatures = signaturesByName.get(implementation.signature.id) ?? [];
  if (definitions.filter(({ signature }) => signature.id === implementation.signature.id && signature.version === implementation.signature.version).length !== 1) {
    throw new Error("Duplicate built-in function ID/version.");
  }
  signaturesByName.set(implementation.signature.id, Object.freeze([...signatures, freezeData(implementation.signature)]));
}

/** A closed immutable snapshot; no caller-supplied registration or loader exists. */
export function createM08BuiltinFunctionRegistrySnapshot(): M08FunctionRegistrySnapshot {
  const implementations = definitions.map((implementation) => Object.freeze({
    signature: freezeData(implementation.signature),
    evaluate: implementation.evaluate,
  }));
  return Object.freeze({
    revision: M08_BUILTIN_FUNCTION_REGISTRY_REVISION,
    implementations: Object.freeze(implementations),
  });
}

/** Type-check lookup for the exact compiled-in registry revision. */
export function resolveM08BuiltinFunctions(input: {
  readonly name: string;
  readonly languageVersion: typeof M08_LANGUAGE_VERSION;
  readonly typeSystemVersion: 1;
  readonly registryRevision: string;
}): M08FunctionResolution {
  if (input.registryRevision !== M08_BUILTIN_FUNCTION_REGISTRY_REVISION ||
      input.languageVersion !== M08_LANGUAGE_VERSION || input.typeSystemVersion !== 1) {
    return { status: "dependency_failure" };
  }
  const signatures = signaturesByName.get(input.name);
  return signatures ? { status: "resolved", signatures } : { status: "not_found" };
}

/** Read-only documentation metadata for authoring clients and tests. */
export function listM08BuiltinFunctionSignatures(): readonly M08FunctionSignature[] {
  return Object.freeze([...signaturesByName.values()].flat());
}

/** Stable, version-matched descriptions and examples for the closed catalogue. */
export function listM08BuiltinFunctionDocumentation(): readonly M08BuiltinFunctionDocumentation[] {
  return documentation;
}

function freezeData<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeData(child);
    Object.freeze(value);
  }
  return value;
}


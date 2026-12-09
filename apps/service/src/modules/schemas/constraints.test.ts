import { describe, expect, it } from "vitest";
import {
  M05FieldConstraintError,
  normalizeM05FieldConstraints,
  validateM05FieldConstraints,
} from "./index.js";

describe("M05 static field constraints", () => {
  it("normalizes ranges and checks inclusive numeric boundaries without float conversion", () => {
    const constraints = normalizeM05FieldConstraints([
      { kind: "range", configuration: { min: "-10.25", max: "20" } },
    ], "decimal", { precision: 8, scale: 2 });
    expect(validateM05FieldConstraints(constraints, "-10.25")).toEqual([]);
    expect(validateM05FieldConstraints(constraints, "20.01")).toEqual(["constraint.range"]);
    expect(() => normalizeM05FieldConstraints([
      { kind: "range", configuration: { min: 20, max: 10 } },
    ], "integer", {})).toThrow(M05FieldConstraintError);
  });

  it("checks Unicode text length and array cardinality after normalization", () => {
    const text = normalizeM05FieldConstraints([
      { kind: "length", configuration: { min: 2, max: 3 } },
    ], "text", { maxLength: 10 });
    expect(validateM05FieldConstraints(text, "😀a")).toEqual([]);
    expect(validateM05FieldConstraints(text, "a")).toEqual(["constraint.length"]);

    const array = normalizeM05FieldConstraints([
      { kind: "length", configuration: { min: 1, max: 2 } },
    ], "array", { itemType: "integer", itemConfiguration: {}, maxItems: 5, uniqueItems: false });
    expect(validateM05FieldConstraints(array, [1, 2])).toEqual([]);
    expect(validateM05FieldConstraints(array, [])).toEqual(["constraint.length"]);
  });

  it("enforces decimal precision and scale after canonicalization", () => {
    const constraints = normalizeM05FieldConstraints([
      { kind: "precision_scale", configuration: { precision: 5, scale: 2 } },
    ], "decimal", { precision: 8, scale: 4 });
    expect(validateM05FieldConstraints(constraints, "123.45")).toEqual([]);
    expect(validateM05FieldConstraints(constraints, "12345.5")).toEqual(["constraint.precision_scale"]);
    expect(() => normalizeM05FieldConstraints([
      { kind: "precision_scale", configuration: { precision: 9, scale: 2 } },
    ], "decimal", { precision: 8, scale: 4 })).toThrow(M05FieldConstraintError);
  });

  it("normalizes permitted values through the declared type and validates closed object requirements", () => {
    const allowed = normalizeM05FieldConstraints([
      { kind: "permitted_values", configuration: { values: ["open", "closed"] } },
    ], "enumeration", { values: ["open", "closed", "pending"] });
    expect(validateM05FieldConstraints(allowed, "closed")).toEqual([]);
    expect(validateM05FieldConstraints(allowed, "pending")).toEqual(["constraint.permitted_values"]);

    const structured = normalizeM05FieldConstraints([
      { kind: "structured", configuration: { requiredKeys: ["code"] } },
    ], "nested_object", {
      properties: { code: { type: "text", configuration: {} }, label: { type: "text", configuration: {} } },
      required: [],
    });
    expect(validateM05FieldConstraints(structured, { code: "A" })).toEqual([]);
    expect(validateM05FieldConstraints(structured, { label: "A" })).toEqual(["constraint.structured"]);
    expect(() => normalizeM05FieldConstraints([
      { kind: "structured", configuration: { requiredKeys: ["missing"] } },
    ], "nested_object", { properties: { code: { type: "text", configuration: {} } }, required: [] }))
      .toThrow(M05FieldConstraintError);
  });

  it("bounds patterns to a deterministic non-backtracking subset", () => {
    const safe = normalizeM05FieldConstraints([
      { kind: "pattern", configuration: { pattern: "^[A-Z]{2,4}$" } },
    ], "text", { maxLength: 100 });
    expect(validateM05FieldConstraints(safe, "ABC")).toEqual([]);
    expect(validateM05FieldConstraints(safe, "ABCDE")).toEqual(["constraint.pattern"]);
    for (const pattern of ["(a+)+$", "(a|aa)+$", "(a)\\1", "a{1,999999}"]) {
      expect(() => normalizeM05FieldConstraints([
        { kind: "pattern", configuration: { pattern } },
      ], "text", { maxLength: 100 })).toThrow(M05FieldConstraintError);
    }
  });

  it("rejects duplicate rules, mismatched kinds, and invalid permitted values", () => {
    expect(() => normalizeM05FieldConstraints([
      { kind: "range", configuration: { min: 1 } },
      { kind: "range", configuration: { max: 10 } },
    ], "integer", {})).toThrow(M05FieldConstraintError);
    expect(() => normalizeM05FieldConstraints([
      { kind: "length", configuration: { min: 1 } },
    ], "integer", {})).toThrow(M05FieldConstraintError);
    expect(() => normalizeM05FieldConstraints([
      { kind: "permitted_values", configuration: { values: ["not-an-option"] } },
    ], "enumeration", { values: ["allowed"] })).toThrow(M05FieldConstraintError);
  });

  it("normalizes uniqueness scope, case, null policy, and composite membership", () => {
    expect(normalizeM05FieldConstraints([
      { kind: "unique", configuration: { scope: "tenant", caseSensitive: false } },
      { kind: "unique", configuration: { scope: "declared", groupId: "address", scopeFieldIds: ["00000000-0000-4000-8000-000000000001"] } },
    ], "text", {})).toEqual([
      { kind: "unique", configuration: {
        scope: "declared", caseSensitive: true, nulls: "distinct", groupId: "address",
        scopeFieldIds: ["00000000-0000-4000-8000-000000000001"],
      } },
      { kind: "unique", configuration: { scope: "tenant", caseSensitive: false, nulls: "distinct" } },
    ]);
    expect(() => normalizeM05FieldConstraints([
      { kind: "unique", configuration: { scope: "declared" } },
    ], "integer", {})).toThrow(M05FieldConstraintError);
    expect(() => normalizeM05FieldConstraints([
      { kind: "unique", configuration: { scope: "tenant", caseSensitive: false } },
    ], "integer", {})).toThrow(M05FieldConstraintError);
  });
});
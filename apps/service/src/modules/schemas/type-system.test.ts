import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import {
  M05_FIELD_TYPE_REGISTRY,
  M05_FIELD_TYPE_SYSTEM_VERSION,
  M05FieldTypeError,
  M05FieldTypeKeySchema,
  getM05FieldTypeDescriptor,
  normalizeM05FieldValue,
  parseM05FieldValue,
  serializeM05FieldValue,
  validateM05FieldTypeConfiguration,
} from "./index.js";

describe("M05 versioned field type system", () => {
  it("registers every planned type as supported or explicitly deferred", () => {
    expect(M05_FIELD_TYPE_SYSTEM_VERSION).toBe(1);
    expect(M05_FIELD_TYPE_REGISTRY).toHaveLength(30);
    expect(new Set(M05_FIELD_TYPE_REGISTRY.map(({ key }) => key)).size).toBe(30);
    for (const descriptor of M05_FIELD_TYPE_REGISTRY) {
      expect(Value.Check(M05FieldTypeKeySchema, descriptor.key)).toBe(true);
      expect(descriptor.version).toBe(1);
      if (descriptor.status === "deferred") {
        expect(descriptor.deferredReason).toBeTruthy();
        expect(descriptor.capabilities.write).toBe(false);
      }
    }
    expect(getM05FieldTypeDescriptor("reference")?.status).toBe("deferred");
    expect(getM05FieldTypeDescriptor("decimal")?.status).toBe("supported");
  });

  it("uses canonical decimal strings without float coercion or rounding", () => {
    const config = { precision: 8, scale: 3 };
    expect(normalizeM05FieldValue("decimal", config, "0012.3400")).toBe("12.34");
    expect(normalizeM05FieldValue("decimal", config, "-0.000")).toBe("0");
    expect(() => normalizeM05FieldValue("decimal", config, 12.34)).toThrow(M05FieldTypeError);
    expect(() => normalizeM05FieldValue("decimal", config, "1.0001")).toThrow(M05FieldTypeError);
    expect(() => normalizeM05FieldValue("decimal", config, "123456789.00")).toThrow(M05FieldTypeError);
    expect(() => validateM05FieldTypeConfiguration("decimal", { precision: 4, scale: 5 })).toThrow(M05FieldTypeError);
    expect(() => validateM05FieldTypeConfiguration("decimal", { precision: 4, scale: 2, rounding: "half_up" })).toThrow(M05FieldTypeError);
    expect(validateM05FieldTypeConfiguration("decimal", config).rounding).toBe("reject");
  });

  it("preserves nullability and strict scalar distinctions", () => {
    expect(normalizeM05FieldValue("text", { nullable: true }, null)).toBeNull();
    expect(normalizeM05FieldValue("text", {}, "")).toBe("");
    expect(normalizeM05FieldValue("integer", {}, 0)).toBe(0);
    expect(normalizeM05FieldValue("boolean", {}, false)).toBe(false);
    for (const invalid of [undefined, null, "0", 0.1, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => normalizeM05FieldValue("integer", {}, invalid)).toThrow(M05FieldTypeError);
    }
    expect(() => normalizeM05FieldValue("text", {}, "x".repeat(4097))).toThrow(M05FieldTypeError);
  });

  it("canonicalizes temporal values with M19 meanings", () => {
    expect(normalizeM05FieldValue("date", {}, "2024-02-29")).toBe("2024-02-29");
    expect(() => normalizeM05FieldValue("date", {}, "2023-02-29")).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("time", {}, "09:05")).toBe("09:05:00.000");
    expect(() => normalizeM05FieldValue("time", {}, "24:00")).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("date_time", {}, "2024-01-02T03:04:05Z")).toBe("2024-01-02T03:04:05.000Z");
    expect(() => normalizeM05FieldValue("date_time", {}, "2024-01-02T03:04:05.1234Z")).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("duration", {}, 0)).toBe(0);
  });

  it("enforces closed enum, money, quantity, selection and coordinate semantics", () => {
    const moneyConfig = { currencies: [{ code: "USD", scale: 2 }] };
    const quantityConfig = { units: [{ id: "kg", scale: 3 }] };
    expect(normalizeM05FieldValue("money", moneyConfig, { amount: "10.00", currency: "USD" })).toEqual({ amount: "10", currency: "USD" });
    expect(() => normalizeM05FieldValue("money", moneyConfig, { amount: "10.001", currency: "USD" })).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("quantity", quantityConfig, { amount: "1.250", unit: "kg" })).toEqual({ amount: "1.25", unit: "kg" });
    expect(() => normalizeM05FieldValue("quantity", quantityConfig, { amount: "1", unit: "lb" })).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("enumeration", { values: ["open", "closed"] }, "open")).toBe("open");
    expect(() => normalizeM05FieldValue("enumeration", { values: ["open"] }, "other")).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("multi_select", { options: ["z", "a"] }, ["z", "a"])).toEqual(["a", "z"]);
    expect(() => normalizeM05FieldValue("multi_select", { options: ["a"] }, ["a", "a"])).toThrow(M05FieldTypeError);
    expect(normalizeM05FieldValue("coordinates", {}, { latitude: -0, longitude: 180 })).toEqual({ latitude: 0, longitude: 180 });
    expect(() => normalizeM05FieldValue("coordinates", {}, { latitude: 91, longitude: 0 })).toThrow(M05FieldTypeError);
  });

  it("rejects unbounded shapes and canonicalizes closed nested values", () => {
    const config = {
      properties: {
        count: { type: "integer", configuration: {} },
        label: { type: "text", configuration: { maxLength: 10 } },
      },
      required: ["count"],
    };
    expect(normalizeM05FieldValue("nested_object", config, { label: "ok", count: 2 })).toEqual({ count: 2, label: "ok" });
    expect(() => normalizeM05FieldValue("nested_object", config, { count: 1, extra: true })).toThrow(M05FieldTypeError);
    expect(() => normalizeM05FieldValue("nested_object", config, { label: "missing required" })).toThrow(M05FieldTypeError);
    expect(() => validateM05FieldTypeConfiguration("array", { itemType: "nested_object", itemConfiguration: {}, maxItems: 2 })).toThrow(M05FieldTypeError);
    expect(() => normalizeM05FieldValue("array", { itemType: "integer", itemConfiguration: {}, maxItems: 2 }, [1, 2, 3])).toThrow(M05FieldTypeError);
  });

  it("round-trips through canonical JSON and rejects deferred types", () => {
    const config = { currencies: [{ code: "EUR", scale: 2 }] };
    const encoded = serializeM05FieldValue("money", config, { amount: "5.20", currency: "EUR" });
    expect(encoded).toBe('{"amount":"5.2","currency":"EUR"}');
    expect(parseM05FieldValue("money", config, encoded)).toEqual({ amount: "5.2", currency: "EUR" });
    expect(() => parseM05FieldValue("money", config, "not-json")).toThrow(M05FieldTypeError);
    for (const type of ["phone", "url", "address", "reference", "file", "structured", "generated", "calculated", "aggregate", "system_managed"]) {
      expect(() => normalizeM05FieldValue(type, {}, "anything")).toThrowError(expect.objectContaining({ code: "M05_FIELD_TYPE_UNSUPPORTED" }));
    }
  });

  it("normalizes email without altering the local part", () => {
    expect(normalizeM05FieldValue("email", {}, "Name+tag@EXAMPLE.COM")).toBe("Name+tag@example.com");
    expect(() => normalizeM05FieldValue("email", {}, "not-an-email")).toThrow(M05FieldTypeError);
  });
});

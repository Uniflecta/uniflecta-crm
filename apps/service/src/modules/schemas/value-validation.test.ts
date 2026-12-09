import { describe, expect, it, vi } from "vitest";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import { createOperationContext } from "../../security/operation-context.js";
import {
  M05ValueValidationError,
  M05ValueValidationResultSchema,
  normalizeM05FieldDefinition,
  validateM05Values,
  type M05FieldDefinition,
  type M05SchemaRevisionSnapshot,
} from "./index.js";

const schemaId = "00000000-0000-4000-8000-000000000001";
const revisionId = "00000000-0000-4000-8000-000000000002";
const fieldIds = {
  name: "00000000-0000-4000-8000-000000000011",
  count: "00000000-0000-4000-8000-000000000012",
  enabled: "00000000-0000-4000-8000-000000000013",
  nullable: "00000000-0000-4000-8000-000000000014",
  retired: "00000000-0000-4000-8000-000000000015",
};

const actor = {
  contractVersion: "m09.v1" as const,
  issuer: "test-issuer",
  subjectId: "subject",
  actorId: "00000000-0000-4000-8000-000000000021",
  tenantId: "00000000-0000-4000-8000-000000000022",
  membershipId: "00000000-0000-4000-8000-000000000023",
};
const context = createOperationContext("request-validation-test", actor);

function field(fieldId: string, fieldKey: string, typeKey: string, typeConfiguration: Record<string, unknown>, rest: Record<string, unknown> = {}): M05FieldDefinition {
  const { lifecycleStatus, ...definitionOverrides } = rest;
  const normalized = normalizeM05FieldDefinition({
    fieldKey,
    typeKey,
    typeConfiguration,
    required: false,
    readOnly: false,
    writeOnce: false,
    hiddenByDefault: false,
    localizations: [{ locale: "en", label: fieldKey }],
    ...definitionOverrides,
  }, "crm");
  return {
    schemaId,
    schemaRevision: 3,
    fieldId,
    ...normalized,
    protected: false,
    deprecated: lifecycleStatus === "retired" || normalized.deprecated,
  } as M05FieldDefinition;
}

const snapshot: M05SchemaRevisionSnapshot = {
  revision: { id: revisionId, schemaId, revision: 3, status: "published", version: 1 },
  fields: [
    field(fieldIds.name, "name", "text", { maxLength: 80 }, { required: true }),
    field(fieldIds.count, "count", "integer", {}, { defaultValue: 0 }),
    field(fieldIds.enabled, "enabled", "boolean", {}, { defaultValue: false }),
    field(fieldIds.nullable, "nullable_value", "text", { nullable: true }),
    field(fieldIds.retired, "old_value", "text", {}, { lifecycleStatus: "retired" }),
  ],
  valid: true,
  issues: [],
};

function policy(options: {
  denyField?: string;
  throwField?: string;
  fieldDecision?: (field: string) => unknown;
} = {}): AuthorizationPolicy {
  return {
    async isAllowed() { return true; },
    async decideField(_actor, input) {
      if (options.throwField === input.field) throw new Error("must not leak");
      if (options.fieldDecision) return options.fieldDecision(input.field);
      return {
        contractVersion: "m09.v1",
        field: input.field,
        operation: input.operation,
        effect: options.denyField === input.field ? "deny" : "allow",
        reason: options.denyField === input.field ? "explicit_deny" : "allowed",
      };
    },
  };
}

function validationInput(overrides: Partial<Parameters<typeof validateM05Values>[0]> = {}) {
  return {
    context,
    policy: policy(),
    schema: snapshot,
    schemaId,
    revision: 3,
    operation: "create" as const,
    values: { name: "Ada" },
    ...overrides,
  };
}

describe("M05 uniform value validation and normalization", () => {
  it("normalizes the supported value families through one exact-revision operation", async () => {
    const testSnapshot: M05SchemaRevisionSnapshot = {
      ...snapshot,
      fields: [
        field(fieldIds.name, "name", "text", { maxLength: 80 }),
        field(fieldIds.count, "count", "decimal", { precision: 8, scale: 2 }),
        field(fieldIds.enabled, "enabled", "date", {}),
        field(fieldIds.nullable, "nullable_value", "multi_select", { options: ["z", "a"] }),
        field(fieldIds.retired, "old_value", "money", { currencies: [{ code: "USD", scale: 2 }] }),
        field("00000000-0000-4000-8000-000000000016", "email", "email", {}),
        field("00000000-0000-4000-8000-000000000017", "coordinates", "coordinates", {}),
        field("00000000-0000-4000-8000-000000000018", "tags", "array", { itemType: "integer", itemConfiguration: {}, maxItems: 3 }),
        field("00000000-0000-4000-8000-000000000019", "details", "nested_object", {
          properties: { score: { type: "integer", configuration: {} } }, required: ["score"],
        }),
      ],
    };
    const result = await validateM05Values(validationInput({
      schema: testSnapshot,
      values: {
        name: " Ada ",
        count: "0012.30",
        enabled: "2024-02-29",
        nullable_value: ["z", "a"],
        old_value: { amount: "10.00", currency: "USD" },
        email: "Ada@EXAMPLE.COM",
        coordinates: { latitude: -0, longitude: 5 },
        tags: [2, 1],
        details: { score: 0 },
      },
    }));

    expect(result.valid).toBe(true);
    expect(result.values).toEqual({
      [fieldIds.name]: " Ada ",
      [fieldIds.count]: "12.3",
      [fieldIds.enabled]: "2024-02-29",
      [fieldIds.nullable]: ["a", "z"],
      [fieldIds.retired]: { amount: "10", currency: "USD" },
      "00000000-0000-4000-8000-000000000016": "Ada@example.com",
      "00000000-0000-4000-8000-000000000017": { latitude: 0, longitude: 5 },
      "00000000-0000-4000-8000-000000000018": [2, 1],
      "00000000-0000-4000-8000-000000000019": { score: 0 },
    });
    expect(M05ValueValidationResultSchema).toBeDefined();
  });

  it("routes every currently supported type through the shared validator", async () => {
    const cases: Array<{
      readonly key: string;
      readonly type: string;
      readonly configuration: Record<string, unknown>;
      readonly value: unknown;
      readonly expected: unknown;
    }> = [
      { key: "text_value", type: "text", configuration: {}, value: "text", expected: "text" },
      { key: "long_text_value", type: "long_text", configuration: {}, value: "long", expected: "long" },
      { key: "integer_value", type: "integer", configuration: {}, value: 0, expected: 0 },
      { key: "decimal_value", type: "decimal", configuration: { precision: 6, scale: 2 }, value: "1.20", expected: "1.2" },
      { key: "float_value", type: "floating_point", configuration: {}, value: -0, expected: 0 },
      { key: "boolean_value", type: "boolean", configuration: {}, value: false, expected: false },
      { key: "date_value", type: "date", configuration: {}, value: "2024-01-02", expected: "2024-01-02" },
      { key: "time_value", type: "time", configuration: {}, value: "09:05", expected: "09:05:00.000" },
      { key: "instant_value", type: "date_time", configuration: {}, value: "2024-01-02T03:04:05Z", expected: "2024-01-02T03:04:05.000Z" },
      { key: "duration_value", type: "duration", configuration: {}, value: 0, expected: 0 },
      { key: "enum_value", type: "enumeration", configuration: { values: ["open"] }, value: "open", expected: "open" },
      { key: "money_value", type: "money", configuration: { currencies: [{ code: "USD", scale: 2 }] }, value: { amount: "2.00", currency: "USD" }, expected: { amount: "2", currency: "USD" } },
      { key: "percentage_value", type: "percentage", configuration: {}, value: "25.00", expected: "25" },
      { key: "quantity_value", type: "quantity", configuration: { units: [{ id: "kg", scale: 3 }] }, value: { amount: "1.250", unit: "kg" }, expected: { amount: "1.25", unit: "kg" } },
      { key: "email_value", type: "email", configuration: {}, value: "a@EXAMPLE.COM", expected: "a@example.com" },
      { key: "coordinates_value", type: "coordinates", configuration: {}, value: { latitude: 1, longitude: 2 }, expected: { latitude: 1, longitude: 2 } },
      { key: "single_value", type: "single_select", configuration: { options: ["one"] }, value: "one", expected: "one" },
      { key: "multi_value", type: "multi_select", configuration: { options: ["one", "two"] }, value: ["two", "one"], expected: ["one", "two"] },
      { key: "array_value", type: "array", configuration: { itemType: "integer", itemConfiguration: {}, maxItems: 2 }, value: [1, 2], expected: [1, 2] },
      { key: "object_value", type: "nested_object", configuration: { properties: { count: { type: "integer", configuration: {} } }, required: ["count"] }, value: { count: 1 }, expected: { count: 1 } },
    ];
    const definitions = cases.map((entry, index) => field(
      `00000000-0000-4000-8000-${(100 + index).toString().padStart(12, "0")}`,
      entry.key,
      entry.type,
      entry.configuration,
    ));
    const allTypesSnapshot = { ...snapshot, fields: definitions };
    const values = Object.fromEntries(cases.map(({ key, value }) => [key, value]));
    const result = await validateM05Values(validationInput({ schema: allTypesSnapshot, values }));
    expect(result.valid).toBe(true);
    expect(Object.values(result.values ?? {})).toEqual(cases.map(({ expected }) => expected));
  });

  it("applies defaults only on create and preserves absent, null, empty, zero, and false distinctions", async () => {
    const created = await validateM05Values(validationInput({ values: { name: "", nullable_value: null } }));
    expect(created.valid).toBe(true);
    expect(created.values).toEqual({
      [fieldIds.name]: "",
      [fieldIds.count]: 0,
      [fieldIds.enabled]: false,
      [fieldIds.nullable]: null,
    });

    const updated = await validateM05Values(validationInput({ operation: "update", values: { count: 0, enabled: false } }));
    expect(updated).toMatchObject({ valid: true, values: { [fieldIds.count]: 0, [fieldIds.enabled]: false } });
    expect(updated.values).not.toHaveProperty(fieldIds.name);
    expect(updated.values).not.toHaveProperty(fieldIds.nullable);
  });

  it("evaluates static constraints after normalization for supplied values and defaults", async () => {
    const constrained = {
      ...snapshot,
      fields: [
        field(fieldIds.name, "name", "text", { nullable: true, maxLength: 20 }, {
          constraints: [
            { kind: "length", configuration: { min: 2, max: 8 } },
            { kind: "pattern", configuration: { pattern: "^[A-Z]+$" } },
          ],
        }),
        field(fieldIds.count, "count", "decimal", { precision: 8, scale: 3 }, {
          defaultValue: "12.30",
          constraints: [{ kind: "precision_scale", configuration: { precision: 4, scale: 2 } }],
        }),
        field(fieldIds.enabled, "enabled", "integer", {}, {
          constraints: [{ kind: "range", configuration: { min: 1, max: 5 } }],
        }),
        field(fieldIds.nullable, "nullable_value", "text", { nullable: true }, {
          constraints: [{ kind: "length", configuration: { min: 1 } }],
        }),
      ],
    };
    const accepted = await validateM05Values(validationInput({ schema: constrained, values: { name: "ABC", enabled: 3, nullable_value: null } }));
    expect(accepted.valid).toBe(true);
    expect(accepted.values?.[fieldIds.count]).toBe("12.3");

    const rejected = await validateM05Values(validationInput({ schema: constrained, values: { name: "lower", enabled: 8, nullable_value: "" } }));
    expect(rejected.valid).toBe(false);
    expect(rejected.issues.map(({ ruleId, fieldId }) => [ruleId, fieldId])).toEqual([
      ["constraint.pattern", fieldIds.name],
      ["constraint.range", fieldIds.enabled],
      ["constraint.length", fieldIds.nullable],
    ]);
    expect(rejected.issues.every(({ path }) => path === `fields.${fieldIds.name}` || path === `fields.${fieldIds.enabled}` || path === `fields.${fieldIds.nullable}`)).toBe(true);
  });

  it("returns bounded safe diagnostics without echoing values or unknown field names", async () => {
    const result = await validateM05Values(validationInput({ values: { name: "SECRET-VALUE", hidden_private_field: "secret" } }));
    expect(result.valid).toBe(false);
    expect(result.values).toBeUndefined();
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "M05_FIELD_INVALID", ruleId: "field.unknown", path: "fields", message: expect.any(String) }),
    ]));
    expect(JSON.stringify(result)).not.toContain("SECRET-VALUE");
    expect(JSON.stringify(result)).not.toContain("hidden_private_field");
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result.issues.length).toBeLessThanOrEqual(128);
  });

  it("rejects malformed types, explicit null for non-nullable fields, and retired or unknown fields", async () => {
    const result = await validateM05Values(validationInput({
      values: { name: "ok", nullable_value: null, count: "0", old_value: "x", unknown: true },
    }));
    expect(result.valid).toBe(false);
    expect(result.values).toBeUndefined();
    expect(result.issues.map(({ ruleId }) => ruleId)).toEqual(expect.arrayContaining([
      "value.invalid", "field.unknown",
    ]));
  });

  it("rejects read-only and previously-set write-once writes", async () => {
    const writeOnceId = "00000000-0000-4000-8000-000000000031";
    const readOnlyId = "00000000-0000-4000-8000-000000000032";
    const customSnapshot = {
      ...snapshot,
      fields: [
        field(writeOnceId, "once", "text", {}, { writeOnce: true }),
        field(readOnlyId, "readonly", "text", {}, { readOnly: true }),
      ],
    };
    const result = await validateM05Values(validationInput({
      schema: customSnapshot,
      operation: "update",
      values: { once: "new", readonly: "new" },
      previouslySetFieldIds: new Set([writeOnceId]),
    }));
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(2);
    expect(result.issues.every(({ code }) => code === "M05_FIELD_INVALID")).toBe(true);
  });

  it("authorizes supplied fields before inspecting payload accessors and fails closed on policy errors", async () => {
    const accessed = vi.fn();
    const payload = Object.defineProperty({}, "name", {
      enumerable: true,
      get() { accessed(); return "must-not-be-read"; },
    });
    await expect(validateM05Values(validationInput({
      values: payload,
      policy: policy({ denyField: fieldIds.name }),
    }))).rejects.toMatchObject({ statusCode: 403 });
    expect(accessed).not.toHaveBeenCalled();

    await expect(validateM05Values(validationInput({
      values: { name: "x" },
      policy: policy({ throwField: fieldIds.name }),
    }))).rejects.toThrow();
  });

  it("rejects accessor-backed values, cycles, and excessive nesting without invoking user code", async () => {
    const getter = vi.fn(() => "must-not-run");
    const nested = Object.defineProperty({}, "value", { enumerable: true, get: getter });
    const accessorResult = await validateM05Values(validationInput({ values: { name: nested } }));
    expect(accessorResult.valid).toBe(false);
    expect(getter).not.toHaveBeenCalled();

    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    const cyclicResult = await validateM05Values(validationInput({ values: { name: cyclic } }));
    expect(cyclicResult.valid).toBe(false);

    let deeplyNested: unknown = "end";
    for (let index = 0; index < 36; index += 1) deeplyNested = [deeplyNested];
    const depthResult = await validateM05Values(validationInput({ values: { name: deeplyNested } }));
    expect(depthResult.issues[0]).toMatchObject({ code: "M05_RESOURCE_LIMIT_EXCEEDED", ruleId: "value.limit" });
  });

  it("fails closed for missing identity, invalid pins, unpublished revisions, and deferred field writes", async () => {
    await expect(validateM05Values(validationInput({ context: createOperationContext("no-actor") })))
      .rejects.toBeInstanceOf(M05ValueValidationError);
    await expect(validateM05Values(validationInput({ revision: 4 })))
      .rejects.toMatchObject({ code: "M05_DEPENDENCY_UNAVAILABLE" });
    await expect(validateM05Values(validationInput({
      schema: { ...snapshot, revision: { ...snapshot.revision, status: "draft" } },
    }))).rejects.toMatchObject({ code: "M05_SCHEMA_UNPUBLISHED" });

    const unsupported = {
      ...snapshot,
      fields: [field(fieldIds.name, "name", "text", {})],
    };
    (unsupported.fields[0] as unknown as { typeKey: string }).typeKey = "reference";
    const deferredResult = await validateM05Values(validationInput({ schema: unsupported }));
    expect(deferredResult.valid).toBe(false);
    expect(deferredResult.issues[0]).toMatchObject({ code: "M05_VALUE_INVALID", ruleId: "value.invalid" });
  });

  it("bounds payload size and rejects non-plain input objects", async () => {
    const oversized = Object.fromEntries(Array.from({ length: 513 }, (_, index) => [`unknown_${index}`, 1]));
    const tooMany = await validateM05Values(validationInput({ values: oversized }));
    expect(tooMany.issues[0]).toMatchObject({ code: "M05_RESOURCE_LIMIT_EXCEEDED", ruleId: "payload.limit" });
    const malformed = await validateM05Values(validationInput({ values: ["not", "an", "object"] }));
    expect(malformed.issues[0]).toMatchObject({ code: "M05_VALUE_INVALID", ruleId: "payload.invalid" });
  });
});

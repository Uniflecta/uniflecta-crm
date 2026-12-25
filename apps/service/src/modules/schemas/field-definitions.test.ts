import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import {
  M05FieldDefinitionError,
  M05FieldDefinitionSchema,
  assertM05FieldPresence,
  assertM05FieldWriteAllowed,
  isReservedFieldKey,
  normalizeM05FieldDefinition,
  normalizeM05FieldDefinitionView,
  normalizeM05FieldId,
} from "./index.js";
import { createM05DefinitionMetadata } from "./field-definitions.js";

const fieldId = "00000000-0000-4000-8000-000000000001";
const schemaId = "00000000-0000-4000-8000-000000000002";

function input(overrides: Record<string, unknown> = {}) {
  return {
    fieldKey: "display_name",
    typeKey: "text",
    typeConfiguration: { nullable: true, maxLength: 80 },
    required: true,
    readOnly: false,
    writeOnce: false,
    hiddenByDefault: false,
    localizations: [{ locale: "en-us", label: "Display name" }],
    ...overrides,
  };
}

describe("M05 stable field identity and definition metadata", () => {
  it("canonicalizes bounded localizations and keeps stable ID separate from labels and keys", () => {
    const normalized = normalizeM05FieldDefinition(input({
      localizations: [
        { locale: "fr-fr", label: " Nom ".trim(), description: "A label", displayFormat: { style: "compact" } },
        { locale: "en-us", label: "Name" },
      ],
    }), "crm");
    expect(normalized.localizations.map(({ locale }) => locale)).toEqual(["en-US", "fr-FR"]);
    expect(normalizeM05FieldId(fieldId)).toBe(fieldId);
    expect(normalized.fieldKey).toBe("display_name");
    expect(normalized.sensitivity).toBe("restricted");
    expect(Value.Check(M05FieldDefinitionSchema, {
      schemaId,
      schemaRevision: 1,
      fieldId,
      ...normalized,
      protected: false,
      deprecated: normalized.deprecated,
    })).toBe(true);
  });

  it("stores explicit sensitivity and treats legacy field metadata as restricted", () => {
    const publicField = normalizeM05FieldDefinition(input({ sensitivity: "public" }), "crm");
    expect(publicField.sensitivity).toBe("public");
    const publicView = normalizeM05FieldDefinitionView({
      schemaId,
      schemaRevision: 1,
      fieldId,
      ...publicField,
      lifecycleStatus: "active",
      definitionMetadata: createM05DefinitionMetadata(publicField),
    });
    expect(publicView.sensitivity).toBe("public");
    expect(() => normalizeM05FieldDefinition(input({ sensitivity: "unknown" }), "crm"))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_DEFINITION_INVALID" }));

    const normalized = normalizeM05FieldDefinition(input(), "crm");
    const legacyView = normalizeM05FieldDefinitionView({
      schemaId,
      schemaRevision: 1,
      fieldId,
      ...normalized,
      lifecycleStatus: "active",
      definitionMetadata: {
        required: normalized.required,
        nullable: normalized.nullable,
        readOnly: normalized.readOnly,
        writeOnce: normalized.writeOnce,
        hiddenByDefault: normalized.hiddenByDefault,
        deprecated: normalized.deprecated,
        protected: false,
      },
    });
    expect(legacyView.sensitivity).toBe("restricted");
  });

  it("rejects reserved names, namespaces, duplicate locales, malformed localization, and unbounded metadata", () => {
    expect(isReservedFieldKey("id")).toBe(true);
    expect(isReservedFieldKey("system_owner")).toBe(true);
    expect(() => normalizeM05FieldDefinition(input({ fieldKey: "id" }), "crm"))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_NAME_RESERVED" }));
    expect(() => normalizeM05FieldDefinition(input(), "system"))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_NAMESPACE_RESERVED" }));
    expect(() => normalizeM05FieldDefinition(input({
      localizations: [
        { locale: "en-us", label: "One" },
        { locale: "en-US", label: "Two" },
      ],
    }), "crm")).toThrow(M05FieldDefinitionError);
    expect(() => normalizeM05FieldDefinition(input({
      localizations: [{ locale: "en", label: "Bad\uD800" }],
    }), "crm")).toThrow(M05FieldDefinitionError);
    expect(() => normalizeM05FieldDefinition(input({
      localizations: [{ locale: "en", label: "Name", displayFormat: Object.fromEntries(
        Array.from({ length: 17 }, (_, index) => [`key${index}`, "value"]),
      ) }],
    }), "crm")).toThrow(M05FieldDefinitionError);
  });

  it("normalizes typed defaults and rejects defaults that violate nullability or type semantics", () => {
    expect(normalizeM05FieldDefinition(input({
      defaultValue: "hello",
      typeConfiguration: { nullable: false, maxLength: 80 },
    }), "crm").defaultValue).toBe("hello");
    expect(() => normalizeM05FieldDefinition(input({
      defaultValue: null,
      typeConfiguration: { nullable: false, maxLength: 80 },
    }), "crm"))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_DEFINITION_INVALID" }));
    expect(() => normalizeM05FieldDefinition(input({ typeKey: "reference" }), "crm"))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_TYPE_UNSUPPORTED" }));
  });

  it("validates typed constraints against field types and rejects defaults that violate them", () => {
    const constrained = normalizeM05FieldDefinition(input({
      typeKey: "text",
      typeConfiguration: { maxLength: 20 },
      constraints: [
        { kind: "length", configuration: { min: 2, max: 10 } },
        { kind: "pattern", configuration: { pattern: "^[A-Z]+$" } },
      ],
    }), "crm");
    expect(constrained.constraints.map(({ kind }) => kind)).toEqual(["length", "pattern"]);
    expect(() => normalizeM05FieldDefinition(input({
      defaultValue: "outside",
      constraints: [{ kind: "length", configuration: { max: 3 } }],
    }), "crm")).toThrowError(expect.objectContaining({ code: "M05_FIELD_DEFINITION_INVALID", path: "defaultValue" }));
    expect(() => normalizeM05FieldDefinition(input({
      constraints: [{ kind: "pattern", configuration: { pattern: "(a+)+$" } }],
    }), "crm")).toThrowError(expect.objectContaining({ code: "M05_FIELD_DEFINITION_INVALID", path: "constraints" }));
    expect(() => normalizeM05FieldDefinition(input({
      typeKey: "integer",
      typeConfiguration: {},
      constraints: [{ kind: "pattern", configuration: { pattern: "^[0-9]+$" } }],
    }), "crm")).toThrowError(expect.objectContaining({ code: "M05_FIELD_DEFINITION_INVALID", path: "constraints" }));
  });

  it("keeps required, nullable, read-only, write-once, hidden, and deprecated semantics distinct", () => {
    const field = normalizeM05FieldDefinition(input({
      required: true,
      readOnly: false,
      writeOnce: true,
      hiddenByDefault: true,
      deprecated: true,
    }), "crm");
    expect(field).toMatchObject({ required: true, nullable: true, readOnly: false, writeOnce: true, hiddenByDefault: true, deprecated: true });
    expect(() => assertM05FieldPresence(field, "missing")).toThrowError(expect.objectContaining({ code: "M05_FIELD_REQUIRED" }));
    expect(() => assertM05FieldPresence(field, "null")).not.toThrow();
    expect(() => assertM05FieldWriteAllowed({ protected: false, readOnly: false, writeOnce: true, deprecated: false }, "create", false)).not.toThrow();
    expect(() => assertM05FieldWriteAllowed({ protected: false, readOnly: false, writeOnce: true, deprecated: false }, "update", true))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_WRITE_DENIED" }));
    expect(() => assertM05FieldWriteAllowed({ protected: false, readOnly: true, writeOnce: false, deprecated: false }, "create", false))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_WRITE_DENIED" }));
    expect(() => assertM05FieldWriteAllowed({ protected: false, readOnly: false, writeOnce: false, deprecated: true }, "create", false))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_WRITE_DENIED" }));
    expect(() => assertM05FieldWriteAllowed({ protected: true, readOnly: false, writeOnce: false, deprecated: false }, "create", false))
      .toThrowError(expect.objectContaining({ code: "M05_FIELD_PROTECTED" }));
  });

  it("builds a validated revision-specific view so rename and translated labels preserve the field ID", () => {
    const first = normalizeM05FieldDefinition(input(), "crm");
    const second = normalizeM05FieldDefinition(input({
      fieldKey: "preferred_name",
      localizations: [{ locale: "en", label: "Preferred name" }],
    }), "crm");
    const view1 = normalizeM05FieldDefinitionView({
      schemaId,
      schemaRevision: 1,
      fieldId,
      ...first,
      lifecycleStatus: "active",
      definitionMetadata: {
        required: first.required,
        nullable: first.nullable,
        readOnly: first.readOnly,
        writeOnce: first.writeOnce,
        hiddenByDefault: first.hiddenByDefault,
        deprecated: first.deprecated,
        protected: false,
      },
    });
    const view2 = normalizeM05FieldDefinitionView({
      schemaId,
      schemaRevision: 2,
      fieldId,
      ...second,
      lifecycleStatus: "active",
      definitionMetadata: {
        required: second.required,
        nullable: second.nullable,
        readOnly: second.readOnly,
        writeOnce: second.writeOnce,
        hiddenByDefault: second.hiddenByDefault,
        deprecated: second.deprecated,
        protected: false,
      },
    });
    expect(view1.fieldId).toBe(view2.fieldId);
    expect(view1.fieldKey).not.toBe(view2.fieldKey);
    expect(view1.localizations[0]?.label).not.toBe(view2.localizations[0]?.label);
    expect(Value.Check(M05FieldDefinitionSchema, view1)).toBe(true);
    expect(Value.Check(M05FieldDefinitionSchema, view2)).toBe(true);
  });
});

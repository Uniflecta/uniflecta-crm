import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import * as publicM05 from "./index.js";

describe("M05 public contracts", () => {
  it("exports and validates closed field-level constraint definitions", () => {
    expect(Value.Check(publicM05.M05FieldConstraintInputSchema, {
      kind: "range",
      configuration: { min: 1, max: 10 },
    })).toBe(true);
    expect(Value.Check(publicM05.M05FieldConstraintInputSchema, {
      kind: "range",
      configuration: { min: 1, sql: "not-allowed" },
    })).toBe(false);
    expect(publicM05.normalizeM05FieldConstraints(
      [{ kind: "range", configuration: { min: 1, max: 10 } }],
      "integer",
      {},
    )).toEqual([{ kind: "range", configuration: { min: 1, max: 10 } }]);
  });

  it("validates domain views and rejects persistence-shaped extras", () => {
    expect(Value.Check(publicM05.M05SchemaIdentitySchema, {
      id: "00000000-0000-4000-8000-000000000001",
      namespace: "core",
      schemaKey: "contact",
      status: "active",
      version: 1,
    })).toBe(true);
    expect(Value.Check(publicM05.M05SchemaIdentitySchema, {
      id: "00000000-0000-4000-8000-000000000001",
      namespace: "core",
      schemaKey: "contact",
      status: "active",
      version: 1,
      tenantId: "00000000-0000-4000-8000-000000000002",
    })).toBe(false);
    expect(Value.Check(publicM05.M05SchemaRevisionReferenceSchema, {
      id: "00000000-0000-4000-8000-000000000003",
      schemaId: "00000000-0000-4000-8000-000000000001",
      revision: 1,
      status: "published",
      version: 1,
    })).toBe(true);
    expect(Value.Check(publicM05.M05SchemaRevisionSnapshotSchema, {
      revision: {
        id: "00000000-0000-4000-8000-000000000003",
        schemaId: "00000000-0000-4000-8000-000000000001",
        revision: 1,
        status: "draft",
        version: 1,
      },
      fields: [],
      valid: true,
      issues: [],
    })).toBe(true);
    expect(Value.Check(publicM05.M05SchemaRevisionSnapshotSchema, {
      revision: {
        id: "00000000-0000-4000-8000-000000000003",
        schemaId: "00000000-0000-4000-8000-000000000001",
        revision: 1,
        status: "draft",
        version: 1,
      },
      fields: [],
      valid: false,
      issues: [{ code: "M05_FIELD_DEFINITION_INVALID", path: "fields" }],
      tenantId: "00000000-0000-4000-8000-000000000002",
    })).toBe(false);
  });

  it("does not export repositories or raw persistence tables", () => {
    for (const privateName of [
      "M05Repository",
      "schemaDefinitions",
      "schemaDefinitionRevisions",
      "schemaFieldIdentities",
      "schemaFieldDefinitions",
      "schemaFieldLocalizations",
      "schemaFieldConstraints",
      "schemaFieldExpressionReferences",
    ]) {
      expect(Object.keys(publicM05)).not.toContain(privateName);
    }
  });
});
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import * as publicM04 from "./index.js";

describe("M04 public contracts", () => {
  it("validates bounded domain views and rejects persistence-shaped extras", () => {
    expect(Value.Check(publicM04.M04ObjectDefinitionSummarySchema, {
      id: "00000000-0000-4000-8000-000000000001",
      namespace: "core",
      objectKey: "person",
      status: "draft",
      version: 1,
    })).toBe(true);
    expect(Value.Check(publicM04.M04ObjectDefinitionSummarySchema, {
      id: "00000000-0000-4000-8000-000000000001",
      namespace: "core",
      objectKey: "person",
      status: "draft",
      version: 1,
      tenantId: "00000000-0000-4000-8000-000000000002",
      payload: {},
    })).toBe(false);
    expect(Value.Check(publicM04.M04RecordIdentitySchema, {
      id: "00000000-0000-4000-8000-000000000001",
      objectId: "00000000-0000-4000-8000-000000000002",
      objectRevisionId: "00000000-0000-4000-8000-000000000003",
      schemaId: "00000000-0000-4000-8000-000000000004",
      schemaRevision: 1,
      version: 1,
    })).toBe(true);
  });

  it("does not export the persistence adapter or raw table definitions", () => {
    expect(Object.keys(publicM04)).not.toContain("M04Repository");
    expect(Object.keys(publicM04)).not.toContain("objectDefinitions");
    expect(Object.keys(publicM04)).not.toContain("objectRecords");
  });
});
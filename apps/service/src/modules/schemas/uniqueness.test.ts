import { describe, expect, it } from "vitest";
import {
  M05UniquenessDefinitionError,
  normalizeM05FieldDefinition,
  prepareM05UniquenessClaims,
  validateM05UniquenessDefinitions,
  type M05FieldDefinition,
  type M05SchemaRevisionSnapshot,
} from "./index.js";

const schemaId = "00000000-0000-4000-8000-000000000001";
const revisionId = "00000000-0000-4000-8000-000000000002";
const tenantA = "00000000-0000-4000-8000-000000000003";
const tenantB = "00000000-0000-4000-8000-000000000004";
const objectA = "00000000-0000-4000-8000-000000000005";
const objectB = "00000000-0000-4000-8000-000000000006";
const accountField = "00000000-0000-4000-8000-000000000011";
const regionField = "00000000-0000-4000-8000-000000000012";
const compositeGroup = "00000000-0000-4000-8000-000000000013";

function makeField(fieldId: string, fieldKey: string, constraints: unknown[], typeKey = "text"): M05FieldDefinition {
  const definition = normalizeM05FieldDefinition({
    fieldKey,
    typeKey,
    typeConfiguration: typeKey === "text" ? { maxLength: 80 } : {},
    required: false,
    constraints,
    readOnly: false,
    writeOnce: false,
    hiddenByDefault: false,
    localizations: [{ locale: "en", label: fieldKey }],
  }, "crm");
  return {
    schemaId,
    schemaRevision: 1,
    fieldId,
    ...definition,
    protected: false,
    deprecated: false,
  } as M05FieldDefinition;
}

const account = makeField(accountField, "account_code", [
  { kind: "unique", configuration: { scope: "object", caseSensitive: false } },
  { kind: "unique", configuration: { scope: "tenant", groupId: "region_code" } },
]);
const region = makeField(regionField, "region", [
  { kind: "unique", configuration: { scope: "tenant", groupId: "region_code" } },
]);
const snapshot: M05SchemaRevisionSnapshot = {
  revision: { id: revisionId, schemaId, revision: 1, status: "published", version: 1 },
  fields: [account, region],
  valid: true,
  issues: [],
};

describe("M05 uniqueness candidates", () => {
  it("creates isolated single-field and composite claims with normalized case", () => {
    const claims = prepareM05UniquenessClaims({
      schema: snapshot,
      tenantId: tenantA,
      objectId: objectA,
      values: { [accountField]: "AbC", [regionField]: "West" },
    });
    expect(claims).toHaveLength(2);
    expect(claims.find(({ fieldIds }) => fieldIds.length === 1)?.tuple).toEqual(["abc"]);
    expect(claims.find(({ fieldIds }) => fieldIds.length === 2)?.tuple).toEqual(["AbC", "West"]);
    expect(claims.every(({ lockKey }) => /^[a-f0-9]{64}$/.test(lockKey))).toBe(true);
    expect(claims.map(({ lockKey }) => lockKey).join(" ")).not.toContain("AbC");
  });

  it("partitions object scope and tenant scope without leaking candidate data", () => {
    const candidate = { [accountField]: "secret", [regionField]: "West" };
    const claimsA = prepareM05UniquenessClaims({ schema: snapshot, tenantId: tenantA, objectId: objectA, values: candidate });
    const claimsOtherTenant = prepareM05UniquenessClaims({ schema: snapshot, tenantId: tenantB, objectId: objectA, values: candidate });
    const claimsOtherObject = prepareM05UniquenessClaims({ schema: snapshot, tenantId: tenantA, objectId: objectB, values: candidate });
    const tenantScopedA = claimsA.find(({ fieldIds }) => fieldIds.length === 2)!.lockKey;
    const tenantScopedOtherTenant = claimsOtherTenant.find(({ fieldIds }) => fieldIds.length === 2)!.lockKey;
    const objectScopedA = claimsA.find(({ fieldIds }) => fieldIds.length === 1)!.lockKey;
    const objectScopedOtherObject = claimsOtherObject.find(({ fieldIds }) => fieldIds.length === 1)!.lockKey;
    expect(tenantScopedA).not.toBe(tenantScopedOtherTenant);
    expect(objectScopedA).not.toBe(objectScopedOtherObject);
  });

  it("ignores missing and distinct-null values, but handles equal-null explicitly", () => {
    const nullableField = makeField(accountField, "account_code", [
      { kind: "unique", configuration: { scope: "tenant", nulls: "equal" } },
    ]);
    const nullableSnapshot = { ...snapshot, fields: [nullableField] };
    expect(prepareM05UniquenessClaims({ schema: nullableSnapshot, tenantId: tenantA, objectId: objectA, values: {} })).toEqual([]);
    expect(prepareM05UniquenessClaims({ schema: nullableSnapshot, tenantId: tenantA, objectId: objectA, values: { [accountField]: null } })).toHaveLength(1);

    const distinctField = makeField(accountField, "account_code", [
      { kind: "unique", configuration: { scope: "tenant" } },
    ], "text");
    expect(prepareM05UniquenessClaims({ schema: { ...snapshot, fields: [distinctField] }, tenantId: tenantA, objectId: objectA, values: { [accountField]: null } })).toEqual([]);
  });

  it("requires complete composite values and consistent groups across the snapshot", () => {
    expect(prepareM05UniquenessClaims({
      schema: snapshot, tenantId: tenantA, objectId: objectA,
      values: { [accountField]: "AbC" },
    })).toHaveLength(1);
    expect(() => validateM05UniquenessDefinitions([
      account,
      makeField(regionField, "region", [{
        kind: "unique", configuration: { scope: "tenant", groupId: "region_code", caseSensitive: false },
      }]),
    ])).toThrow(M05UniquenessDefinitionError);
  });
});
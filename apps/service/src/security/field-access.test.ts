import { describe, expect, it, vi } from "vitest";
import type { AuthorizationPolicy } from "./authorization.js";
import {
  authorizeAndProjectFields,
  authorizeFieldDependencies,
  authorizeFieldWrites,
  getFieldCapabilities,
  M09FieldMetadataUnavailableError,
  M09_REDACTED_VALUE,
  type M09FieldCatalog,
} from "./field-access.js";
import type { ActorContext } from "./identity-types.js";

const actor: ActorContext = {
  contractVersion: "m09.v1",
  issuer: "https://identity.example.test",
  subjectId: "subject-1",
  actorId: "20000000-0000-4000-8000-000000000002",
  tenantId: "10000000-0000-4000-8000-000000000001",
  membershipId: "30000000-0000-4000-8000-000000000003",
  membershipVersion: 4,
};

const catalog: M09FieldCatalog = {
  contractVersion: "m09.v1",
  tenantId: actor.tenantId,
  resourceType: "contact",
  resourceId: "contact-123",
  schemaId: "40000000-0000-4000-8000-000000000004",
  schemaRevision: 3,
  metadataRevision: "schema-publication-3",
  fields: [
    {
      fieldId: "50000000-0000-4000-8000-000000000005",
      path: ["displayName"],
      sensitivity: "public",
    },
    {
      fieldId: "60000000-0000-4000-8000-000000000006",
      path: ["profile", "email"],
      sensitivity: "confidential",
    },
    {
      fieldId: "70000000-0000-4000-8000-000000000007",
      path: ["profile", "phone"],
      sensitivity: "restricted",
    },
    {
      fieldId: "80000000-0000-4000-8000-000000000008",
      path: ["derivedLabel"],
      sensitivity: "public",
      derivedFrom: ["60000000-0000-4000-8000-000000000006"],
    },
  ],
};

const ids = catalog.fields.map((field) => field.fieldId);
const baseInput = {
  actor,
  catalog,
  expectedResourceType: catalog.resourceType,
  expectedResourceId: catalog.resourceId,
  expectedSchemaId: catalog.schemaId,
  expectedSchemaRevision: catalog.schemaRevision,
  expectedMetadataRevision: catalog.metadataRevision,
};

function policyFor(
  decide: (fieldId: string, operation: string) => "allow" | "deny" | "mask" | "omit",
): AuthorizationPolicy & { readonly decideField: ReturnType<typeof vi.fn> } {
  const decideField = vi.fn(async (_actor, input) => ({
    contractVersion: "m09.v1",
    field: input.field,
    operation: input.operation,
    effect: decide(input.field, input.operation),
    reason: "allowed",
  }));
  return { isAllowed: async () => true, decideField };
}

describe("M09 field authorization and redaction", () => {
  it("independently authorizes reads and exports and safely projects nested fields", async () => {
    const policy = policyFor((fieldId, operation) => {
      if (fieldId === ids[0] && operation === "read") return "allow";
      if (fieldId === ids[1] && operation === "read") return "mask";
      if (fieldId === ids[2] && operation === "read") return "allow";
      if (fieldId === ids[2] && operation === "sensitive") return "deny";
      if (fieldId === ids[3] && operation === "read") return "allow";
      if (operation === "export" && fieldId === ids[0]) return "omit";
      return "deny";
    });

    const projected = await authorizeAndProjectFields({
      ...baseInput,
      policy,
      operation: "read",
      values: {
        [ids[0]]: "Ada",
        [ids[1]]: "ada@example.test",
        [ids[2]]: "+15555550123",
        [ids[3]]: "Ada Lovelace",
        unknownField: "must never escape",
      },
    });
    expect(projected).toEqual({
      displayName: "Ada",
      profile: { email: M09_REDACTED_VALUE },
    });
    expect(policy.decideField).toHaveBeenCalledWith(actor, expect.objectContaining({ operation: "sensitive", field: ids[2] }));

    const exported = await authorizeAndProjectFields({
      ...baseInput,
      policy: policyFor((fieldId, operation) =>
        fieldId === ids[1] && (operation === "export" || operation === "sensitive") ? "allow" : "omit"),
      operation: "export",
      values: { [ids[1]]: "ada@example.test" },
    });
    expect(exported).toEqual({ profile: { email: "ada@example.test" } });
  });

  it("authorizes every field before reading candidate values and rejects unauthorized bulk writes", async () => {
    let getterCalls = 0;
    const values = Object.defineProperties({}, {
      [ids[0]]: { enumerable: true, get() { getterCalls += 1; return "Ada"; } },
      [ids[1]]: { enumerable: true, value: "ada@example.test" },
    });
    const policy = policyFor((fieldId, operation) => operation === "write" && fieldId === ids[0] ? "allow" : "deny");

    await expect(authorizeFieldWrites({ ...baseInput, policy, values })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getterCalls).toBe(0);
    expect(policy.decideField).toHaveBeenCalledTimes(2);

    const allowed = await authorizeFieldWrites({
      ...baseInput,
      policy: policyFor((fieldId, operation) => operation === "write" && fieldId === ids[0] ? "allow" : "deny"),
      values: { [ids[0]]: "Ada" },
    });
    expect(allowed).toEqual({ [ids[0]]: "Ada" });

    await expect(authorizeFieldWrites({
      ...baseInput,
      policy: policyFor((_fieldId, operation) => operation === "write" ? "allow" : "deny"),
      values: { [ids[2]]: "+15555550123" },
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("fails closed for stale or invalid metadata and blocks derived-value leakage", async () => {
    await expect(authorizeAndProjectFields({
      ...baseInput,
      policy: policyFor(() => "allow"),
      operation: "read",
      expectedSchemaRevision: 2,
      values: { [ids[0]]: "Ada" },
    })).rejects.toBeInstanceOf(M09FieldMetadataUnavailableError);

    await expect(authorizeAndProjectFields({
      ...baseInput,
      policy: policyFor(() => "allow"),
      operation: "read",
      expectedMetadataRevision: "older-publication",
      values: { [ids[0]]: "Ada" },
    })).rejects.toBeInstanceOf(M09FieldMetadataUnavailableError);
    await expect(authorizeAndProjectFields({
      ...baseInput,
      policy: policyFor(() => "allow"),
      expectedPolicyVersion: 7,
      operation: "read",
      values: { [ids[0]]: "Ada" },
    })).rejects.toBeInstanceOf(M09FieldMetadataUnavailableError);

    const privateSourcePolicy = policyFor((fieldId, operation) => {
      if (fieldId === ids[1] && operation === "read") return "omit";
      return "allow";
    });
    const projection = await authorizeAndProjectFields({
      ...baseInput,
      policy: privateSourcePolicy,
      operation: "read",
      values: { [ids[1]]: "private", [ids[3]]: "Derived private content" },
    });
    expect(projection).toEqual({});
    await expect(authorizeFieldDependencies({
      ...baseInput,
      policy: privateSourcePolicy,
      fieldId: ids[3]!,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const invalidCatalog = { ...catalog, tenantId: "90000000-0000-4000-8000-000000000009" };
    await expect(authorizeAndProjectFields({
      ...baseInput,
      catalog: invalidCatalog,
      policy: policyFor(() => "allow"),
      operation: "read",
      values: {},
    })).rejects.toBeInstanceOf(M09FieldMetadataUnavailableError);
  });

  it("requires sensitive authorization in addition to confidential-field access", async () => {
    const confidentialRead = await authorizeAndProjectFields({
      ...baseInput,
      policy: policyFor((_fieldId, operation) => operation === "read" ? "allow" : "deny"),
      operation: "read",
      values: { [ids[1]]: "ada@example.test" },
    });
    expect(confidentialRead).toEqual({});

    const sensitiveRead = await authorizeAndProjectFields({
      ...baseInput,
      policy: policyFor((_fieldId, operation) => operation === "read" || operation === "sensitive" ? "allow" : "deny"),
      operation: "read",
      values: { [ids[1]]: "ada@example.test" },
    });
    expect(sensitiveRead).toEqual({ profile: { email: "ada@example.test" } });
  });

  it("returns server-derived UI hints without turning them into enforcement", async () => {
    const capabilities = await getFieldCapabilities({
      ...baseInput,
      policy: policyFor((fieldId, operation) => {
        if (fieldId === ids[0] && operation === "read") return "allow";
        if (fieldId === ids[0] && operation === "write") return "deny";
        if (fieldId === ids[0] && operation === "export") return "allow";
        return "omit";
      }),
    });
    expect(capabilities[0]).toEqual({
      fieldId: ids[0],
      read: "allow",
      write: false,
      export: "allow",
    });
    expect(capabilities.some((capability) => capability.fieldId === ids[1])).toBe(false);
    await expect(authorizeFieldWrites({
      ...baseInput,
      policy: policyFor(() => "deny"),
      values: { [ids[0]]: "UI-hidden is not enforcement" },
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

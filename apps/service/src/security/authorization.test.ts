import { describe, expect, it, vi } from "vitest";
import {
  AuthorizationDeniedError,
  denyAllAuthorization,
  requireAuthorization,
  type AuthorizationPolicy,
  createM02AuthorizationResource,
  requireM02Authorization,
  createM05AuthorizationResource,
  decideM05FieldAccess,
  requireM05Authorization,
} from "./authorization.js";

const actor = {
  contractVersion: "m09.v1",
  issuer: "https://identity.example.test",
  subjectId: "subject",
  actorId: "20000000-0000-4000-8000-000000000002",
  tenantId: "10000000-0000-4000-8000-000000000001",
  membershipId: "30000000-0000-4000-8000-000000000003",
} as const;

describe("authorization boundary", () => {
  it("denies by default", async () => {
    await expect(
      requireAuthorization(actor, denyAllAuthorization, "contacts:read"),
    ).rejects.toBeInstanceOf(AuthorizationDeniedError);
  });

  it("allows only when the injected policy explicitly allows the action", async () => {
    const isAllowed = vi.fn(async () => true);
    const policy: AuthorizationPolicy = { isAllowed };
    const resource = { objectType: "contact" as const, recordId: "contact-1" };

    await expect(
      requireAuthorization(actor, policy, "contacts:read", resource),
    ).resolves.toBeUndefined();
    expect(isAllowed).toHaveBeenCalledWith(actor, "contacts:read", resource);
  });

  it("maps policy adapter failures to a generic dependency error", async () => {
    await expect(requireAuthorization(actor, {
      isAllowed: async () => { throw new Error("sensitive policy internals"); },
    }, "contacts:read")).rejects.toMatchObject({
      statusCode: 503,
      code: "DEPENDENCY_UNAVAILABLE",
      message: "The request could not be completed.",
    });
  });

  it("fails closed on malformed policy results and cross-tenant resources", async () => {
    const malformed = { isAllowed: async () => "allow" as unknown as boolean };
    await expect(requireAuthorization(actor, malformed, "contacts:read"))
      .rejects.toBeInstanceOf(AuthorizationDeniedError);

    const isAllowed = vi.fn(async () => true);
    await expect(requireAuthorization(actor, { isAllowed }, "contacts:read", {
      objectType: "contact",
      tenantId: "90000000-0000-4000-8000-000000000009",
    })).rejects.toBeInstanceOf(AuthorizationDeniedError);
    expect(isAllowed).not.toHaveBeenCalled();
  });
  
    it("binds M02 policy resources to the verified actor tenant", () => {
      const resource = createM02AuthorizationResource(actor, "opportunity", {
        recordId: "opportunity-1",
        fieldName: "expectedValue",
        attributes: { ownerId: actor.actorId, teamId: "team-1" },
      });

      expect(resource).toEqual({
        objectType: "opportunity",
        tenantId: actor.tenantId,
        recordId: "opportunity-1",
        fieldName: "expectedValue",
        attributes: { ownerId: actor.actorId, teamId: "team-1" },
      });
      expect(Object.isFrozen(resource)).toBe(true);
      expect(Object.isFrozen(resource.attributes)).toBe(true);
    });

    it("applies central M09 policy to M02 actions and denies on false or adapter failure", async () => {
      const policy: AuthorizationPolicy = {
        isAllowed: vi.fn(async (_actor, action, resource) =>
          action === "opportunities:read" &&
          resource?.objectType === "opportunity" &&
          resource.tenantId === actor.tenantId),
      };

      await expect(requireM02Authorization(
        actor,
        policy,
        "opportunities:read",
        "opportunity",
        { recordId: "opportunity-1", attributes: { ownerId: actor.actorId } },
      )).resolves.toBeUndefined();
      await expect(requireM02Authorization(
        actor,
        policy,
        "opportunities:update",
        "opportunity",
      )).rejects.toBeInstanceOf(AuthorizationDeniedError);
      await expect(requireM02Authorization(
        actor,
        { isAllowed: async () => { throw new Error("secret policy detail"); } },
        "leads:read",
        "lead",
      )).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", statusCode: 503 });
    });

  it("binds M05 resources to verified tenant context and authorizes schema/field actions centrally", async () => {
    const resource = createM05AuthorizationResource(actor, "schema_field", {
      resourceId: "field-1",
      fieldName: "email",
    });
    expect(resource).toEqual({
      objectType: "schema_field",
      tenantId: actor.tenantId,
      recordId: "field-1",
      fieldName: "email",
    });

    const isAllowed = vi.fn(async (_actor, action, policyResource) =>
      action === "fields:read" &&
      policyResource?.objectType === "schema_field" &&
      policyResource.tenantId === actor.tenantId &&
      policyResource.fieldName === "email");
    await expect(requireM05Authorization(actor, { isAllowed }, "fields:read", "schema_field", {
      resourceId: "field-1",
      fieldName: "email",
    })).resolves.toBeUndefined();
    await expect(requireM05Authorization(actor, { isAllowed }, "fields:export", "schema_field", {
      resourceId: "field-1",
      fieldName: "email",
    })).rejects.toBeInstanceOf(AuthorizationDeniedError);
    expect(isAllowed).toHaveBeenLastCalledWith(actor, "fields:export", expect.objectContaining({ tenantId: actor.tenantId }));
  });

  it("fails closed when the M05 policy adapter throws", async () => {
    await expect(requireM05Authorization(actor, {
      isAllowed: async () => { throw new Error("private policy details"); },
    }, "schemas:manage", "schema", { resourceId: "schema-1" })).rejects.toMatchObject({
      statusCode: 503,
      code: "DEPENDENCY_UNAVAILABLE",
      message: "The request could not be completed.",
    });
  });

  it("honors M09 field allow, mask, and omit decisions and rejects malformed decisions", async () => {
    const makePolicy = (effect: "allow" | "mask" | "omit" | "deny"): AuthorizationPolicy => ({
      isAllowed: async () => false,
      decideField: vi.fn(async (_actor, input) => ({
        contractVersion: "m09.v1",
        field: input.field,
        operation: input.operation,
        effect,
        reason: "allowed",
      })),
    });

    await expect(decideM05FieldAccess(actor, makePolicy("allow"), {
      operation: "read", fieldId: "field-1", schemaId: "schema-1",
    })).resolves.toMatchObject({ effect: "allow", field: "field-1", operation: "read" });
    await expect(decideM05FieldAccess(actor, makePolicy("mask"), {
      operation: "read", fieldId: "field-1", schemaId: "schema-1",
    })).resolves.toMatchObject({ effect: "mask" });
    await expect(decideM05FieldAccess(actor, makePolicy("omit"), {
      operation: "export", fieldId: "field-1", schemaId: "schema-1",
    })).resolves.toMatchObject({ effect: "omit" });
    await expect(decideM05FieldAccess(actor, makePolicy("deny"), {
      operation: "write", fieldId: "field-1", schemaId: "schema-1",
    })).rejects.toBeInstanceOf(AuthorizationDeniedError);
    await expect(decideM05FieldAccess(actor, makePolicy("mask"), {
      operation: "write", fieldId: "field-1", schemaId: "schema-1",
    })).rejects.toBeInstanceOf(AuthorizationDeniedError);
    await expect(decideM05FieldAccess(actor, { isAllowed: async () => true }, {
      operation: "read", fieldId: "field-1", schemaId: "schema-1",
    })).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", statusCode: 503 });
    await expect(decideM05FieldAccess(actor, {
      isAllowed: async () => true,
      decideField: async () => ({ contractVersion: "m09.v1", effect: "allow" }),
    }, { operation: "read", fieldId: "field-1", schemaId: "schema-1" })).rejects.toMatchObject({
      code: "DEPENDENCY_UNAVAILABLE",
      statusCode: 503,
    });
  });
});

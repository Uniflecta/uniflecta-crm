import { describe, expect, it, vi } from "vitest";
import {
  AuthorizationDeniedError,
  denyAllAuthorization,
  requireAuthorization,
  type AuthorizationPolicy,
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
});

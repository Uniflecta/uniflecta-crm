import { describe, expect, it } from "vitest";
import { createOperationContext } from "./operation-context.js";
import { createDelegatedOperationContext } from "./operation-context.js";

const actor = {
  contractVersion: "m09.v1" as const,
  issuer: "https://identity.example.test",
  subjectId: "verified-subject",
  actorId: "20000000-0000-4000-8000-000000000002",
  tenantId: "10000000-0000-4000-8000-000000000001",
  membershipId: "30000000-0000-4000-8000-000000000003",
};

describe("createOperationContext", () => {
  it("freezes the operation context and a copy of verified actor context", () => {
    const context = createOperationContext("fastify-request-id", actor);

    expect(context).toEqual({ requestId: "fastify-request-id", actor });
    expect(Object.isFrozen(context)).toBe(true);
    expect(context.actor).not.toBe(actor);
    expect(Object.isFrozen(context.actor)).toBe(true);
  });

  it("allows non-tenant operations without actor context", () => {
    expect(createOperationContext("health-check")).toEqual({
      requestId: "health-check",
      actor: null,
    });
  });

  it("creates trusted delegated contexts without replacing the acting actor", () => {
    const original = createOperationContext("delegated-request", actor);
    const delegatedByActorId = "40000000-0000-4000-8000-000000000004";
    const delegationId = "50000000-0000-4000-8000-000000000005";
    const delegated = createDelegatedOperationContext(original, delegatedByActorId, delegationId);
    expect(delegated.actor?.actorId).toBe(actor.actorId);
    expect(delegated.delegatedByActorId).toBe(delegatedByActorId);
    expect(delegated.delegationId).toBe(delegationId);
    expect(Object.isFrozen(delegated)).toBe(true);
    expect(() => createDelegatedOperationContext(original, actor.actorId, delegationId)).toThrow(TypeError);
  });

  it.each(["", "  ", "x".repeat(129), "bad\nrequest-id"]) (
    "rejects malformed request IDs: %j",
    (requestId) => {
      expect(() => createOperationContext(requestId)).toThrow(TypeError);
    },
  );
});

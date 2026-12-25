import { describe, expect, it } from "vitest";
import { Type } from "@fastify/type-provider-typebox";
import {
  createMockConnector,
  createTestClock,
  createTestFixtures,
} from "./test-support.js";

const RequestSchema = Type.Object({ idempotencyKey: Type.String({ minLength: 1 }) }, { additionalProperties: false });
const ResponseSchema = Type.Object({ accepted: Type.Boolean(), reference: Type.String() }, { additionalProperties: false });

describe("shared test support", () => {
  it("builds internally consistent synthetic actor and tenant contexts without shared state", () => {
    const fixtures = createTestFixtures(20);
    const firstTenant = fixtures.tenant();
    const firstTenantId = firstTenant.tenantId;
    const identity = fixtures.identity();
    const actor = fixtures.actor({ identity, tenantId: firstTenantId });
    const secondTenantActor = fixtures.actor();
    const context = fixtures.operationContext(actor);
    const otherTestFixtures = createTestFixtures(500);

    expect(actor).toMatchObject({
      contractVersion: "m09.v1",
      issuer: identity.issuer,
      subjectId: identity.subjectId,
      tenantId: firstTenantId,
    });
    expect(context.actor?.tenantId).toBe(firstTenantId);
    expect(secondTenantActor.tenantId).not.toBe(firstTenantId);
    expect(otherTestFixtures.tenant().tenantId).not.toBe(firstTenantId);
    expect(createTestFixtures(20).tenant().tenantId).toBe(firstTenantId);
    expect(fixtures.actor({ tenantId: secondTenantActor.tenantId }).actorId).not.toBe(actor.actorId);
  });

  it("controls time through an injected local clock and returns defensive Date values", () => {
    const clock = createTestClock("2026-12-25T10:00:00.000Z");
    const leakedDate = clock.now();
    leakedDate.setUTCFullYear(2000);

    expect(clock.now().toISOString()).toBe("2026-12-25T10:00:00.000Z");
    expect(clock.advance(1_500).toISOString()).toBe("2026-12-25T10:00:01.500Z");
    clock.set(new Date("2027-01-01T00:00:00.000Z"));
    expect(clock.now().toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(() => clock.advance(Number.NaN)).toThrow(RangeError);
    expect(() => createTestClock("not-a-date")).toThrow(TypeError);
    const maximumDate = createTestClock(8.64e15);
    expect(() => maximumDate.advance(1)).toThrow(RangeError);
    expect(maximumDate.now().getTime()).toBe(8.64e15);
  });

  it("validates connector requests, responses and failures while simulating replay and failures", async () => {
    const connector = createMockConnector({ requestSchema: RequestSchema, responseSchema: ResponseSchema });
    const request = { idempotencyKey: "request-1" };
    const response = { accepted: true, reference: "provider-ref-1" };

    connector.enqueueResponse(response);
    response.reference = "mutated-after-enqueue";
    connector.enqueueReplay();
    connector.enqueueFailure({ kind: "timeout" });
    connector.enqueueFailure({ kind: "rate_limit", retryAfterMs: 250 });
    connector.enqueueFailure({ kind: "ambiguous_outcome" });
    connector.enqueueFailure({ kind: "unavailable" });

    await expect(connector.send(request)).resolves.toEqual({ accepted: true, reference: "provider-ref-1" });
    await expect(connector.send(request)).resolves.toEqual({ accepted: true, reference: "provider-ref-1" });
    await expect(connector.send(request)).rejects.toMatchObject({
      name: "MockConnectorError",
      failure: { kind: "timeout" },
    });
    await expect(connector.send(request)).rejects.toMatchObject({
      failure: { kind: "rate_limit", retryAfterMs: 250 },
    });
    await expect(connector.send(request)).rejects.toMatchObject({
      failure: { kind: "ambiguous_outcome" },
    });
    await expect(connector.send(request)).rejects.toMatchObject({
      failure: { kind: "unavailable" },
    });
    expect(connector.requests).toHaveLength(6);
    expect(connector.requests).not.toBe(connector.requests);

    expect(() => connector.enqueueResponse({ accepted: "yes", reference: "bad" })).toThrow(TypeError);
    expect(() => connector.enqueueFailure({ kind: "provider_exception", payload: "secret" })).toThrow(TypeError);
    await expect(connector.send({} as { idempotencyKey: string })).rejects.toThrow(
      "Mock connector request does not match its contract.",
    );
  });

  it("fails strictly on an unscripted outcome or replay without a response", async () => {
    const connector = createMockConnector({ requestSchema: RequestSchema, responseSchema: ResponseSchema });
    const request = { idempotencyKey: "request-2" };
    await expect(connector.send(request)).rejects.toThrow("no scripted outcome");

    connector.enqueueReplay();
    await expect(connector.send(request)).rejects.toThrow("replay requires a prior successful response");

    connector.enqueueResponse({ accepted: true, reference: "saved" });
    await connector.send(request);
    connector.enqueueReplay();
    await expect(connector.send({ idempotencyKey: "different-request" })).rejects.toThrow(
      "replay requires the same request",
    );
  });
});

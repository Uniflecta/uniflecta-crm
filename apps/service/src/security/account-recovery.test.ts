import { Algorithm, hash, verify } from "@node-rs/argon2";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOperationContext } from "./operation-context.js";
import { createTestClock } from "../testing/test-support.js";
import {
  AccountRecoveryError,
  AccountRecoveryService,
  type AccountRecoveryStore,
  type RecoveryNotificationDelivery,
  type RecoveryRateLimiter,
} from "./account-recovery.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const context = createOperationContext("recovery-test-request");
const originalPassword = "correct horse battery staple";
const newPassword = "a newly recovered passphrase";
const fixedInstant = new Date("2026-12-25T10:00:00.000Z");
const argonOptions = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

function challengeRecord(passwordHash: string, expiresAt = new Date(fixedInstant.getTime() + 60_000)) {
  return {
    challengeId: "30000000-0000-4000-8000-000000000003",
    tenantId,
    actorId,
    credentialVersion: 4,
    actorSecurityVersion: 2,
    membershipVersion: 3,
    tenantAuthorizationVersion: 1,
    passwordHash,
    expiresAt,
  };
}

function makeHarness() {
  const clock = createTestClock(fixedInstant);
  const state: {
    challenge: ReturnType<typeof challengeRecord> | null;
    used: boolean;
    deliveredSecret: string | null;
    deliveryFails: boolean;
    rateAllowed: boolean;
  } = {
    challenge: null,
    used: false,
    deliveredSecret: null,
    deliveryFails: false,
    rateAllowed: true,
  };
  const store: AccountRecoveryStore = {
    createChallenge: vi.fn(async () => state.challenge
      ? { challengeId: state.challenge.challengeId, actorId }
      : null),
    recordRequestAttempt: vi.fn(async () => undefined),
    activateChallenge: vi.fn(async () => undefined),
    invalidateChallenge: vi.fn(async () => { state.used = true; }),
    inspectChallenge: vi.fn(async (secretHash) => state.used || !state.challenge ? null : {
      ...state.challenge,
      secretHash,
    }),
    completeRecovery: vi.fn(async () => {
      if (state.used) throw new AccountRecoveryError("INVALID_CHALLENGE");
      state.used = true;
    }),
  };
  const rateLimiter: RecoveryRateLimiter = {
    consume: vi.fn(async () => state.rateAllowed),
  };
  const delivery: RecoveryNotificationDelivery = {
    sendRecovery: vi.fn(async ({ secret }) => {
      if (state.deliveryFails) throw new Error("delivery outcome ambiguous");
      state.deliveredSecret = secret;
    }),
  };
  const service = new AccountRecoveryService(store, rateLimiter, delivery, true, 15, "r".repeat(32), clock.now);
  return { state, store, rateLimiter, delivery, service, clock };
}

let storedPasswordHash: string;
beforeEach(async () => {
  storedPasswordHash = await hash(originalPassword, argonOptions);
});

describe("M09 account recovery", () => {
  it("returns the same response for eligible, missing, federated-only, and throttled accounts", async () => {
    const eligible = makeHarness();
    eligible.state.challenge = challengeRecord(storedPasswordHash);
    const eligibleReceipt = await eligible.service.initiate(context, { tenantId, username: "Alice" });

    const missing = makeHarness();
    const missingReceipt = await missing.service.initiate(context, { tenantId, username: "unknown" });

    const federatedOnly = makeHarness();
    const federatedReceipt = await federatedOnly.service.initiate(context, { tenantId, username: "federated" });

    const throttled = makeHarness();
    throttled.state.rateAllowed = false;
    const throttledReceipt = await throttled.service.initiate(context, { tenantId, username: "Alice" });

    expect(eligibleReceipt).toEqual(missingReceipt);
    expect(eligibleReceipt).toEqual(federatedReceipt);
    expect(eligibleReceipt).toEqual(throttledReceipt);
    expect(eligibleReceipt.message).toContain("identity provider");
    expect(eligible.delivery.sendRecovery).toHaveBeenCalledOnce();
    const challengeEvent = vi.mocked(eligible.store.createChallenge).mock.calls[0][0].event;
    expect(challengeEvent.eventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(challengeEvent.eventType).toBe("m09.recovery.requested");
    expect(challengeEvent).not.toHaveProperty("tenantId");
    expect(challengeEvent).not.toHaveProperty("requestId");
    expect(challengeEvent).not.toHaveProperty("subjectActorId");
    expect(vi.mocked(missing.store.recordRequestAttempt).mock.calls[0][0].event.eventType)
      .toBe("m09.recovery.requested");
    expect(vi.mocked(missing.store.recordRequestAttempt).mock.calls[0][0].event)
      .not.toHaveProperty("subjectActorId");
    expect(vi.mocked(missing.store.recordRequestAttempt).mock.calls[0][0].event)
      .not.toHaveProperty("tenantId");
    expect(missing.delivery.sendRecovery).not.toHaveBeenCalled();
    expect(federatedOnly.delivery.sendRecovery).not.toHaveBeenCalled();
    expect(throttled.delivery.sendRecovery).not.toHaveBeenCalled();
  });

  it("creates a random challenge and never returns it in the initiation response", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    const receipt = await harness.service.initiate(context, { tenantId, username: "Alice" });
    expect(receipt).not.toHaveProperty("secret");
    expect(harness.state.deliveredSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(harness.state.deliveredSecret).not.toBe(receipt.message);
    expect(harness.store.activateChallenge).toHaveBeenCalledOnce();
    const activation = vi.mocked(harness.store.activateChallenge).mock.calls[0][0];
    expect(activation.event.eventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(activation.event.eventType).toBe("m09.recovery.notification_sent");
    expect(activation.event.subjectActorId).toBe(actorId);
    expect(activation.event).not.toHaveProperty("secret");
    expect(activation.event).not.toHaveProperty("tenantId");
  });

  it("invalidates an unactivated challenge when delivery fails ambiguously", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    harness.state.deliveryFails = true;
    await harness.service.initiate(context, { tenantId, username: "Alice" });
    expect(harness.store.invalidateChallenge).toHaveBeenCalledOnce();
    const failureEvent = vi.mocked(harness.store.invalidateChallenge).mock.calls[0][0].event;
    expect(failureEvent.eventType).toBe("m09.recovery.delivery_failed");
    expect(failureEvent.outcome).toBe("failure");
    expect(failureEvent.subjectActorId).toBe(actorId);
    expect(harness.store.activateChallenge).not.toHaveBeenCalled();
  });

  it("does not claim notification failure when delivery succeeded but activation/audit fails", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    vi.mocked(harness.store.activateChallenge).mockRejectedValue(new Error("audit append failed"));
    await expect(harness.service.initiate(context, { tenantId, username: "Alice" }))
      .rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    expect(harness.store.invalidateChallenge).not.toHaveBeenCalled();
  });

  it("does not suppress challenge invalidation or audit failure after ambiguous delivery", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    harness.state.deliveryFails = true;
    vi.mocked(harness.store.invalidateChallenge).mockRejectedValue(new Error("audit append failed"));
    await expect(harness.service.initiate(context, { tenantId, username: "Alice" }))
      .rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  });

  it("maps request-attempt capture outage to a generic dependency error", async () => {
    const harness = makeHarness();
    vi.mocked(harness.store.recordRequestAttempt).mockRejectedValue(new Error("audit unavailable"));
    await expect(harness.service.initiate(context, { tenantId, username: "unknown" }))
      .rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  });

  it("resets a password with a valid challenge, then rejects replay", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    harness.state.deliveredSecret = "A".repeat(43);
    await harness.service.complete(context, {
      tenantId,
      secret: harness.state.deliveredSecret,
      newPassword,
    });
    expect(harness.store.completeRecovery).toHaveBeenCalledOnce();
    const call = vi.mocked(harness.store.completeRecovery).mock.calls[0][0];
    expect(await verify(call.passwordHash, newPassword)).toBe(true);
    expect(call.event.eventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(call.event.eventType).toBe("m09.recovery.completed");
    expect(call.event.subjectActorId).toBe(actorId);
    expect(call.event).not.toHaveProperty("tenantId");
    expect(call.event).not.toHaveProperty("secret");
    await expect(harness.service.complete(context, {
      tenantId,
      secret: harness.state.deliveredSecret,
      newPassword: "another new passphrase",
    })).rejects.toMatchObject({ code: "INVALID_CHALLENGE" });
  });

  it("rejects malformed, wrong-tenant, and expired challenges safely", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    await expect(harness.service.complete(context, { tenantId, secret: "bad", newPassword }))
      .rejects.toMatchObject({ code: "INVALID_CHALLENGE" });
    await expect(harness.service.complete(context, {
      tenantId: "40000000-0000-4000-8000-000000000004",
      secret: "A".repeat(43),
      newPassword,
    })).rejects.toMatchObject({ code: "INVALID_CHALLENGE" });

    harness.state.challenge = challengeRecord(
      storedPasswordHash,
      new Date(harness.clock.now().getTime() + 1_000),
    );
    harness.clock.advance(1_001);
    await expect(harness.service.complete(context, { tenantId, secret: "A".repeat(43), newPassword }))
      .rejects.toMatchObject({ code: "EXPIRED_CHALLENGE" });
  });

  it("enforces completion throttling and configured password policy", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    harness.state.rateAllowed = false;
    await expect(harness.service.complete(context, { tenantId, secret: "A".repeat(43), newPassword }))
      .rejects.toMatchObject({ code: "THROTTLED" });
    harness.state.rateAllowed = true;
    await expect(harness.service.complete(context, { tenantId, secret: "A".repeat(43), newPassword: "short" }))
      .rejects.toMatchObject({ code: "PASSWORD_POLICY" });
  });

  it("allows only one concurrent reset to consume the challenge", async () => {
    const harness = makeHarness();
    harness.state.challenge = challengeRecord(storedPasswordHash);
    harness.state.deliveredSecret = "B".repeat(43);
    let consumed = false;
    vi.mocked(harness.store.completeRecovery).mockImplementation(async () => {
      await Promise.resolve();
      if (consumed) throw new AccountRecoveryError("INVALID_CHALLENGE");
      consumed = true;
    });
    const result = await Promise.allSettled([
      harness.service.complete(context, { tenantId, secret: harness.state.deliveredSecret, newPassword }),
      harness.service.complete(context, { tenantId, secret: harness.state.deliveredSecret, newPassword: "yet another passphrase" }),
    ]);
    expect(result.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(result.filter((item) => item.status === "rejected")).toHaveLength(1);
  });
});

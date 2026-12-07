import { describe, expect, it, vi } from "vitest";
import { createOperationContext } from "./operation-context.js";
import { createTotpCode, MfaError, MfaService, totpCounterAt, type MfaStore } from "./mfa.js";
import type { ActorContext } from "./identity-types.js";

const fixedNow = new Date("2026-12-07T12:00:00.000Z");
const actor: ActorContext = Object.freeze({
  contractVersion: "m09.v1",
  issuer: "https://identity.example.test",
  subjectId: "user-123",
  actorId: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  membershipId: "33333333-3333-4333-8333-333333333333",
  authenticatedAt: fixedNow.toISOString(),
});
const context = createOperationContext("mfa-test-request", actor);
const actorWithoutRecentAuth: ActorContext = Object.freeze({ ...actor, authenticatedAt: undefined, assurance: undefined });
const secret = "JBSWY3DPEHPK3PXP";
const key = Buffer.alloc(32, 7);

function createStore(overrides: Partial<MfaStore> = {}): MfaStore {
  return {
    beginEnrollment: vi.fn(async () => undefined),
    getFactor: vi.fn(async () => ({ encryptedSecret: "encrypted", status: "active" as const, enrollmentExpiresAt: new Date(fixedNow.getTime() + 60_000), lastAcceptedCounter: null })),
    activateFactor: vi.fn(async () => true),
    completeStepUp: vi.fn(async () => true),
    disableFactor: vi.fn(async () => true),
    hasStepUp: vi.fn(async () => false),
    getTenantMfaRequired: vi.fn(async () => false),
    ...overrides,
  } as MfaStore;
}

describe("M09 MFA and step-up", () => {
  it("generates deterministic RFC-style six-digit TOTP values", () => {
    expect(createTotpCode(secret, 1)).toBe("996554");
    expect(totpCounterAt(fixedNow)).toBe(Math.floor(fixedNow.getTime() / 30_000));
  });

  it("accepts one clock-skew step and persists a bounded action-scoped elevation", async () => {
    const store = createStore({
      getFactor: vi.fn(async () => ({ encryptedSecret: "ciphertext", status: "active" as const, enrollmentExpiresAt: fixedNow, lastAcceptedCounter: null })),
    });
    const service = new MfaService(store, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    const counter = totpCounterAt(fixedNow) + 1;
    await service.verifyForStepUp({ context, sessionId: "A".repeat(43), action: "credentials:change", code: createTotpCode(secret, counter) });
    expect(store.completeStepUp).toHaveBeenCalledWith(expect.objectContaining({ action: "credentials:change", assurance: "urn:uniflecta:assurance:mfa", counter }));
  });

  it("rejects replayed counters and invalid factors", async () => {
    const store = createStore({ completeStepUp: vi.fn(async () => false) });
    const service = new MfaService(store, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    await expect(service.verifyForStepUp({ context, sessionId: "A".repeat(43), action: "policy:publish", code: createTotpCode(secret, totpCounterAt(fixedNow)) })).rejects.toMatchObject({ code: "INVALID_FACTOR" });
  });

  it("requires per-action recent authentication or a live matching step-up grant", async () => {
    const store = createStore({ hasStepUp: vi.fn(async () => true) });
    const service = new MfaService(store, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    const requirement = { contractVersion: "m09.v1", required: true, action: "policy:publish", maxAuthenticationAgeSeconds: 120 } as const;
    await service.requireStepUp({ actor: actorWithoutRecentAuth, sessionId: "B".repeat(43), requirement });
    expect(store.hasStepUp).toHaveBeenCalledWith(expect.objectContaining({ action: requirement.action }));
    const freshActor = Object.freeze({ ...actor, authenticatedAt: new Date(fixedNow.getTime() - 60_000).toISOString(), assurance: "mfa" });
    await expect(service.requireStepUp({ actor: freshActor, sessionId: "B".repeat(43), requirement })).resolves.toBeUndefined();
  });

  it("denies unauthorized enrollment and throttled attempts", async () => {
    const store = createStore();
    const service = new MfaService(store, { consume: async () => false }, { authorize: async () => false }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    await expect(service.beginEnrollment(context)).rejects.toMatchObject({ code: "AUTHORIZATION_DENIED" });
    await expect(service.verifyForStepUp({ context, sessionId: "C".repeat(43), action: "ownership:transfer", code: "000000" })).rejects.toBeInstanceOf(MfaError);
    expect(store.beginEnrollment).not.toHaveBeenCalled();
    const requirement = { contractVersion: "m09.v1", required: true, action: "policy:publish", requiredAssurance: "mfa", maxAuthenticationAgeSeconds: 120 } as const;
    await expect(service.requireStepUp({ actor: actorWithoutRecentAuth, sessionId: "B".repeat(43), requirement })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(store.hasStepUp).toHaveBeenCalledWith(expect.objectContaining({ action: requirement.action, requiredAssurance: requirement.requiredAssurance }));
  });

  it("fails closed for required MFA and permits optional policy", async () => {
    const requiredStore = createStore({ getTenantMfaRequired: vi.fn(async () => true), getFactor: vi.fn(async () => null) });
    const requiredService = new MfaService(requiredStore, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    await expect(requiredService.requireTenantMfa({ actor, identityMode: "local" })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(requiredService.requireTenantMfa({ actor, identityMode: "federated" })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(requiredService.requireTenantMfa({ actor, identityMode: "federated", federatedAssuranceAccepted: () => true })).resolves.toBeUndefined();

    const optionalStore = createStore();
    const optionalService = new MfaService(optionalStore, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    await expect(optionalService.requireTenantMfa({ actor, identityMode: "local" })).resolves.toBeUndefined();
  });

  it("requires recent authentication and authorization to confirm enrollment", async () => {
    const store = createStore({ getFactor: vi.fn(async () => ({ encryptedSecret: "ciphertext", status: "pending" as const, enrollmentExpiresAt: new Date(fixedNow.getTime() + 60_000), lastAcceptedCounter: null })) });
    const service = new MfaService(store, { consume: async () => true }, { authorize: async () => false }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    const staleActor = Object.freeze({ ...actor, authenticatedAt: new Date(fixedNow.getTime() - 11 * 60_000).toISOString() });
    const staleContext = createOperationContext("mfa-stale-request", staleActor);
    await expect(service.confirmEnrollment(staleContext, createTotpCode(secret, totpCounterAt(fixedNow)))).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(service.confirmEnrollment(context, createTotpCode(secret, totpCounterAt(fixedNow)))).rejects.toMatchObject({ code: "AUTHORIZATION_DENIED" });
    expect(store.activateFactor).not.toHaveBeenCalled();
  });

  it("activates only after a valid enrollment proof and returns recovery codes once", async () => {
    const store = createStore({ getFactor: vi.fn(async () => ({ encryptedSecret: "ciphertext", status: "pending" as const, enrollmentExpiresAt: new Date(fixedNow.getTime() + 60_000), lastAcceptedCounter: null })) });
    const service = new MfaService(store, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    const staleActor = Object.freeze({ ...actor, authenticatedAt: new Date(fixedNow.getTime() - 11 * 60_000).toISOString() });
    const staleContext = createOperationContext("mfa-stale-request", staleActor);
    await expect(service.confirmEnrollment(staleContext, "bad-code")).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(service.confirmEnrollment(context, "bad-code")).rejects.toMatchObject({ code: "INVALID_FACTOR" });
    expect(store.activateFactor).not.toHaveBeenCalled();
    const result = await service.confirmEnrollment(context, createTotpCode(secret, totpCounterAt(fixedNow)));
    expect(result.recoveryCodes).toHaveLength(10);
    expect(new Set(result.recoveryCodes).size).toBe(10);
    expect(store.activateFactor).toHaveBeenCalledWith(expect.objectContaining({ recoveryCodeHashes: expect.arrayContaining([expect.stringMatching(/^[0-9a-f]{64}$/)]) }));
  });

  it("denies expired or absent step-up grants", async () => {
    const store = createStore({ hasStepUp: vi.fn(async () => false) });
    const service = new MfaService(store, { consume: async () => true }, { authorize: async () => true }, {
      encrypt: () => "ciphertext",
      decrypt: () => secret,
    } as never, "k".repeat(32), () => fixedNow);
    const requirement = { contractVersion: "m09.v1", required: true, action: "ownership:transfer", maxAuthenticationAgeSeconds: 30 } as const;
    await expect(service.requireStepUp({ actor: actorWithoutRecentAuth, sessionId: "D".repeat(43), requirement })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
  });
});
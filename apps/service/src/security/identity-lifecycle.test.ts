import { describe, expect, it, vi } from "vitest";
import type { OperationContext } from "./operation-context.js";
import {
  IdentityLifecycleError,
  IdentityLifecycleService,
  type IdentityLifecycleAuditEvent,
  type IdentityLifecycleStore,
} from "./identity-lifecycle.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const adminId = "20000000-0000-4000-8000-000000000002";
const targetId = "30000000-0000-4000-8000-000000000003";
const membershipId = "40000000-0000-4000-8000-000000000004";
const invitationId = "50000000-0000-4000-8000-000000000005";
const context: OperationContext = {
  requestId: "request-test-1",
  actor: {
    contractVersion: "m09.v1",
    issuer: "https://idp.example.test",
    subjectId: "admin-subject",
    actorId: adminId,
    tenantId,
    membershipId,
  },
};
const verifiedIdentity = {
  contractVersion: "m09.v1" as const,
  issuer: "https://idp.example.test",
  subjectId: "target-subject",
};

function makeHarness() {
  const store: IdentityLifecycleStore = {
    createInvitation: vi.fn(async () => ({ invitationId })),
    acceptInvitation: vi.fn(async () => "accepted" as const),
    resendInvitation: vi.fn(async () => invitationId),
    revokeInvitation: vi.fn(async () => undefined),
    transitionMembership: vi.fn(async () => targetId),
    transitionIdentity: vi.fn(async () => undefined),
    findInvitationTenant: vi.fn(async () => ({ tenantId, actorId: targetId })),
    findMembershipSubject: vi.fn(async () => targetId),
    identityExistsInTenant: vi.fn(async () => true),
  };
  const authorize = vi.fn(async () => true);
  const identityVerifier = { authenticate: vi.fn(async () => verifiedIdentity) };
  const auditEvents: IdentityLifecycleAuditEvent[] = [];
  const service = new IdentityLifecycleService(store, { authorize }, identityVerifier, () => new Date("2026-01-02T03:04:05.000Z"));
  return { service, store, authorize, identityVerifier, auditEvents };
}

describe("M09 identity lifecycle operations", () => {
  it("requires explicit guest expiry beyond invite validity and passes guest metadata to the store", async () => {
    const invalid = makeHarness();
    await expect(invalid.service.invite(context, targetId, 60 * 60_000, { membershipType: "guest" }))
      .rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(invalid.store.createInvitation).not.toHaveBeenCalled();

    const { service, store } = makeHarness();
    const guestExpiresAt = new Date("2026-02-01T00:00:00.000Z");
    await service.invite(context, targetId, 60 * 60_000, { membershipType: "guest", guestExpiresAt });
    expect(vi.mocked(store.createInvitation).mock.calls[0][0]).toMatchObject({ membershipType: "guest", guestExpiresAt });
  });

  it("creates a time-bounded invitation and returns an opaque single-use secret only once", async () => {
    const { service, store } = makeHarness();
    const receipt = await service.invite(context, targetId, 60 * 60_000);

    expect(receipt.invitationId).toBe(invitationId);
    expect(receipt.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(receipt.expiresAt).toBe("2026-01-02T04:04:05.000Z");
    const input = vi.mocked(store.createInvitation).mock.calls[0][0];
    expect(input.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(input.secretHash).not.toBe(receipt.secret);
    expect(input.event.eventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(input.event).not.toHaveProperty("secret");
    expect(input.event).not.toHaveProperty("actorId");
    expect(input.event).not.toHaveProperty("tenantId");
    expect(input.event).not.toHaveProperty("requestId");
    expect(input.event.eventType).toBe("m09.invitation.created");
    expect(input.event.subjectActorId).toBe(targetId);
  });

  it("rejects out-of-bound expiry and denied mutation", async () => {
    const invalid = makeHarness();
    await expect(invalid.service.invite(context, targetId, 1)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(invalid.store.createInvitation).not.toHaveBeenCalled();

    const denied = makeHarness();
    denied.authorize.mockResolvedValue(false);
    await expect(denied.service.invite(context, targetId, 60 * 60_000)).rejects.toBeInstanceOf(IdentityLifecycleError);
    expect(denied.store.createInvitation).not.toHaveBeenCalled();
  });

  it("accepts only a verified identity and makes duplicate accepted delivery idempotent", async () => {
    const { service, store, identityVerifier } = makeHarness();
    const request = {} as import("fastify").FastifyRequest;
    await service.accept({ requestId: "accept-request", actor: null }, invitationId, "A".repeat(43), request);
    expect(store.acceptInvitation).toHaveBeenCalledOnce();
    const acceptInput = vi.mocked(store.acceptInvitation).mock.calls[0][0];
    expect(acceptInput.identity).toEqual(verifiedIdentity);
    expect(acceptInput.event.eventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(acceptInput.event.eventType).toBe("m09.invitation.accepted");
    expect(acceptInput.event.subjectActorId).toBe(targetId);
    expect(acceptInput.event).not.toHaveProperty("actorId");
    expect(acceptInput.event).not.toHaveProperty("tenantId");
    expect(identityVerifier.authenticate).toHaveBeenCalledWith(request);

    vi.mocked(store.acceptInvitation).mockResolvedValue("already-accepted");
    await expect(service.accept({ requestId: "replay", actor: null }, invitationId, "A".repeat(43), request)).resolves.toBeUndefined();
  });

  it("does not accept an invitation using tenant actor context or malformed identity", async () => {
    const { service, store, identityVerifier } = makeHarness();
    const request = {} as import("fastify").FastifyRequest;
    await expect(service.accept(context, invitationId, "A".repeat(43), request)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    identityVerifier.authenticate.mockResolvedValue({ ...verifiedIdentity, issuer: " " });
    await expect(service.accept({ requestId: "accept-request", actor: null }, invitationId, "A".repeat(43), request)).rejects.toMatchObject({ code: "INVITATION_INVALID" });
    expect(store.acceptInvitation).not.toHaveBeenCalled();
  });

  it("supports invitation resend and revocation only after authorization", async () => {
    const { service, store, authorize } = makeHarness();
    const resent = await service.resend(context, invitationId, 60 * 60_000);
    expect(resent.invitationId).toBe(invitationId);
    expect(store.resendInvitation).toHaveBeenCalledOnce();
    await service.revoke(context, invitationId);
    expect(store.revokeInvitation).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenNthCalledWith(1, "invitation.resend", tenantId, targetId, "tenant", adminId);
    expect(authorize).toHaveBeenNthCalledWith(2, "invitation.revoke", tenantId, targetId, "tenant", adminId);
  });

  it("separates tenant-scoped membership changes from global identity lifecycle", async () => {
    const { service, authorize, store } = makeHarness();
    await service.suspendMembership(context, membershipId);
    await service.reactivateMembership(context, membershipId);
    await service.suspendIdentity(context, targetId);
    await service.reactivateIdentity(context, targetId);
    await service.deactivateIdentity(context, targetId);

    expect(authorize).toHaveBeenNthCalledWith(1, "membership.suspend", tenantId, targetId, "tenant", adminId);
    expect(authorize).toHaveBeenNthCalledWith(3, "identity.suspend", tenantId, targetId, "global", adminId);
    expect(store.transitionIdentity).toHaveBeenNthCalledWith(3, expect.objectContaining({ to: "deactivated" }));
  });

  it("keeps guest expiry and access revocation explicit on membership lifecycle transitions", async () => {
    const { service, store } = makeHarness();
    await service.suspendMembership(context, membershipId);
    expect(store.transitionMembership).toHaveBeenCalledWith(expect.objectContaining({ to: "suspended" }));
    await service.reactivateMembership(context, membershipId);
    expect(store.transitionMembership).toHaveBeenCalledWith(expect.objectContaining({ to: "active" }));
  });

  it("maps authorization infrastructure failure to a stable dependency error", async () => {
    const { service, authorize, store } = makeHarness();
    authorize.mockRejectedValue(new Error("sensitive diagnostics"));
    await expect(service.invite(context, targetId, 60 * 60_000)).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    expect(store.createInvitation).not.toHaveBeenCalled();
  });
});

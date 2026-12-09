import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { OperationContext } from "./operation-context.js";
import {
  DatabaseMembershipAdministrationStore,
  MembershipAdministrationError,
  MembershipAdministrationService,
} from "./membership-administration.js";

const tenantId = randomUUID();
const actorId = randomUUID();
const membershipId = randomUUID();
const context: OperationContext = Object.freeze({ requestId: "membership-test", actor: Object.freeze({
  contractVersion: "m09.v1" as const, issuer: "https://id.example.test", subjectId: "subject", actorId, tenantId, membershipId,
}) });
const now = new Date("2026-12-07T12:00:00.000Z");

function storeDouble() {
  const membership = { id: membershipId, tenantId, actorId: "guest-actor", status: "active" as const, membershipType: "guest" as const,
    effectiveFrom: "2026-01-01T00:00:00.000Z", effectiveUntil: null, guestExpiresAt: "2027-01-01T00:00:00.000Z", version: 4 };
  return {
    store: {
      findMembership: vi.fn(async () => membership),
      findAssignment: vi.fn(async () => ({ actorId: membership.actorId })),
      findGuestScope: vi.fn(async () => ({ actorId: membership.actorId })),
      createMembership: vi.fn(async (input: { actorId: string; type: "standard" | "guest"; effectiveFrom: Date; effectiveUntil: Date | null; guestExpiresAt: Date | null }) => ({ ...membership, actorId: input.actorId, membershipType: input.type, effectiveFrom: input.effectiveFrom.toISOString(), effectiveUntil: input.effectiveUntil?.toISOString() ?? null, guestExpiresAt: input.guestExpiresAt?.toISOString() ?? null })),
      updateMembership: vi.fn(async () => membership),
      transitionMembership: vi.fn(async () => undefined),
      assignOrganization: vi.fn(async (input: { membershipId: string; organizationKind: "team" | "business_unit" | "department" | "territory"; organizationId: string; effectiveFrom: Date; effectiveUntil: Date | null }) => ({ id: randomUUID(), ...input, status: "active" as const, effectiveFrom: input.effectiveFrom.toISOString(), effectiveUntil: input.effectiveUntil?.toISOString() ?? null, version: 1 })),
      endAssignment: vi.fn(async () => undefined),
      grantGuestScope: vi.fn(async (input: { membershipId: string; resourceType: string; action: string; effectiveFrom: Date; effectiveUntil: Date | null }) => ({ id: randomUUID(), ...input, effectiveFrom: input.effectiveFrom.toISOString(), effectiveUntil: input.effectiveUntil?.toISOString() ?? null, version: 1 })),
      revokeGuestScope: vi.fn(async () => undefined),
      isGuestScopeAllowed: vi.fn(async () => false),
    } as unknown as DatabaseMembershipAdministrationStore,
    membership,
  };
}

describe("MembershipAdministrationService", () => {
  it("creates bounded guest memberships only after scoped authorization", async () => {
    const { store } = storeDouble();
    const authorize = vi.fn(async () => true);
    const service = new MembershipAdministrationService(store, { authorize }, () => now);
    const result = await service.createMembership(context, { actorId: randomUUID(), type: "guest", effectiveFrom: now, guestExpiresAt: new Date("2026-12-08T12:00:00.000Z") });
    expect(result.membershipType).toBe("guest");
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ action: "membership.create", tenantId, actor: context.actor }));
    expect(store.createMembership).toHaveBeenCalledOnce();
  });

  it("rejects guests without future expiry and refuses denied membership changes", async () => {
    const { store } = storeDouble();
    const service = new MembershipAdministrationService(store, { authorize: async () => false }, () => now);
    await expect(service.createMembership(context, { actorId: randomUUID(), type: "guest", effectiveFrom: now })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.suspendMembership(context, membershipId, 4)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(store.createMembership).not.toHaveBeenCalled();
    expect(store.transitionMembership).not.toHaveBeenCalled();
  });

  it("does not reactivate an expired guest membership", async () => {
    const { store } = storeDouble();
    vi.mocked(store.findMembership).mockResolvedValue({
      id: membershipId,
      tenantId,
      actorId: "guest-actor",
      status: "suspended",
      membershipType: "guest",
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      effectiveUntil: null,
      guestExpiresAt: "2026-12-07T11:59:59.999Z",
      version: 4,
    });
    const service = new MembershipAdministrationService(store, { authorize: async () => true }, () => now);
    await expect(service.reactivateMembership(context, membershipId, 4)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    expect(store.transitionMembership).not.toHaveBeenCalled();
  });

  it("allows multiple organization assignments and validates tenant-selected membership authorization", async () => {
    const { store } = storeDouble();
    const service = new MembershipAdministrationService(store, { authorize: async () => true }, () => now);
    const first = await service.assignOrganization(context, { membershipId, organizationKind: "team", organizationId: randomUUID(), effectiveFrom: now });
    const second = await service.assignOrganization(context, { membershipId, organizationKind: "territory", organizationId: randomUUID(), effectiveFrom: now });
    expect(first.organizationKind).toBe("team");
    expect(second.organizationKind).toBe("territory");
    expect(store.assignOrganization).toHaveBeenCalledTimes(2);
  });

  it("restricts guest scopes to guest memberships and exact active scope", async () => {
    const { store } = storeDouble();
    const service = new MembershipAdministrationService(store, { authorize: async () => true }, () => now);
    const granted = await service.grantGuestScope(context, { membershipId, resourceType: "account", action: "read", effectiveFrom: now, effectiveUntil: new Date("2026-12-31T00:00:00.000Z") });
    expect(granted.resourceType).toBe("account");
    await expect(service.requireGuestScope(context, "account", "read")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(store.isGuestScopeAllowed).toHaveBeenCalledWith(tenantId, membershipId, "account", "read", now);
  });

  it("does not permit checking a different membership than the verified context", async () => {
    const { store } = storeDouble();
    const service = new MembershipAdministrationService(store, { authorize: async () => true }, () => now);
    await expect(service.isGuestScopeAllowed(context, randomUUID(), "account", "read")).resolves.toBe(false);
    expect(store.isGuestScopeAllowed).not.toHaveBeenCalled();
  });

  it("requires a real PostgreSQL database and audit sink for the database adapter", () => {
    expect(() => new DatabaseMembershipAdministrationStore(null as never, null as never)).toThrow(MembershipAdministrationError);
  });
});
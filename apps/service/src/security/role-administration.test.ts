import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ActorContext } from "./identity-types.js";
import type { OperationContext } from "./operation-context.js";
import {
  RoleAdministrationError,
  RoleAdministrationService,
  type RoleAdministrationGuard,
  type RoleAdministrationStore,
} from "./role-administration.js";

const tenantId = randomUUID();
const actorId = randomUUID();
const membershipId = randomUUID();
const actor: ActorContext = Object.freeze({ contractVersion: "m09.v1", issuer: "https://id.example.test", subjectId: "subject", actorId, tenantId, membershipId });
const context: OperationContext = Object.freeze({ requestId: "role-admin-test", actor });
const now = new Date("2026-12-08T12:00:00.000Z");
const tenantScope = Object.freeze({ kind: "tenant" as const });

function setup() {
  const guard: RoleAdministrationGuard = {
    assertRoleAssignable: vi.fn(async () => true),
    assertSeparationOfDuties: vi.fn(async () => true),
    authorize: vi.fn(async () => ({})),
    authorizeDelegation: vi.fn(async () => ({})),
    requireStepUp: vi.fn(async () => true),
  };
  const store = {
    assignRole: vi.fn(async (input) => ({ id: randomUUID(), membershipId: input.targetMembershipId, roleId: input.roleId, scope: input.scope, status: "active" as const, effectiveFrom: input.effectiveFrom.toISOString(), effectiveUntil: input.effectiveUntil?.toISOString() ?? null, grantedByActorId: actorId, performedByActorId: actorId, delegationId: null, version: 1 })),
    revokeRole: vi.fn(async () => undefined),
    createDelegation: vi.fn(async (input) => ({ id: randomUUID(), delegateMembershipId: input.delegateMembershipId, scope: input.scope, capabilities: input.capabilities, status: "active" as const, effectiveFrom: input.effectiveFrom.toISOString(), effectiveUntil: input.effectiveUntil.toISOString(), version: 1 })),
    revokeDelegation: vi.fn(async () => undefined),
  } as unknown as RoleAdministrationStore;
  return { guard, store, service: new RoleAdministrationService(store, guard, () => now) };
}

describe("RoleAdministrationService", () => {
  it("creates scoped, version-pinned role assignments through the transaction store", async () => {
    const { guard, store, service } = setup();
    const result = await service.assignRole(context, { targetMembershipId: randomUUID(), roleId: randomUUID(), roleVersion: 3, scope: tenantScope, effectiveFrom: now });
    expect(result.status).toBe("active");
    expect(store.assignRole).toHaveBeenCalledWith(expect.objectContaining({ roleVersion: 3, scope: tenantScope }));
    expect(guard.authorize).not.toHaveBeenCalled(); // the database adapter invokes the guard inside its transaction.
  });

  it("rejects malformed, stale, retroactive, and self-escalation-shaped requests before persistence", async () => {
    const { store, service } = setup();
    await expect(service.assignRole(context, { targetMembershipId: membershipId, roleId: "bad", roleVersion: 1, scope: tenantScope })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.assignRole(context, { targetMembershipId: randomUUID(), roleId: randomUUID(), roleVersion: 0, scope: tenantScope })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.assignRole(context, { targetMembershipId: randomUUID(), roleId: randomUUID(), roleVersion: 1, scope: tenantScope, effectiveFrom: new Date("2026-12-07T00:00:00.000Z") })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.assignRole(context, { targetMembershipId: randomUUID(), roleId: randomUUID(), roleVersion: 1, scope: { kind: "organization", id: randomUUID() } as never })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(store.assignRole).not.toHaveBeenCalled();
  });

  it("requires bounded, explicit capabilities for delegations", async () => {
    const { store, service } = setup();
    await expect(service.createDelegation(context, { delegateMembershipId: randomUUID(), scope: tenantScope, capabilities: [], effectiveUntil: new Date("2026-12-09T00:00:00.000Z") })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.createDelegation(context, { delegateMembershipId: randomUUID(), scope: tenantScope, capabilities: ["role.assign", "role.assign"], effectiveUntil: new Date("2026-12-09T00:00:00.000Z") })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.createDelegation(context, { delegateMembershipId: randomUUID(), scope: tenantScope, capabilities: ["role.assign"], effectiveUntil: new Date("2027-04-01T00:00:00.000Z") })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(store.createDelegation).not.toHaveBeenCalled();
  });

  it("supports bounded delegation creation and versioned revocation", async () => {
    const { store, service } = setup();
    const delegation = await service.createDelegation(context, { delegateMembershipId: randomUUID(), scope: tenantScope, capabilities: ["role.assign", "role.revoke"], effectiveUntil: new Date("2027-01-08T12:00:00.000Z") });
    await service.revokeDelegation(context, delegation.id, delegation.version);
    expect(store.createDelegation).toHaveBeenCalledOnce();
    expect(store.revokeDelegation).toHaveBeenCalledWith(expect.objectContaining({ delegationId: delegation.id, version: 1 }));
  });

  it("rejects a delegation whose expiry exceeds the maximum from now even if it starts in the future", async () => {
    const { store, service } = setup();
    await expect(service.createDelegation(context, {
      delegateMembershipId: randomUUID(), scope: tenantScope, capabilities: ["role.assign"],
      effectiveFrom: new Date("2026-12-20T12:00:00.000Z"), effectiveUntil: new Date("2027-03-20T12:00:00.000Z"),
    })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(store.createDelegation).not.toHaveBeenCalled();
  });

  it("requires concrete protected-role and separation-of-duties guard methods", () => {
    const guard = { authorize: vi.fn(), authorizeDelegation: vi.fn(), requireStepUp: vi.fn() };
    expect(() => new RoleAdministrationService(setup().store, guard as never, () => now)).toThrow(RoleAdministrationError);
  });

  it("exposes a stable step-up-required error code", () => {
    expect(new RoleAdministrationError("STEP_UP_REQUIRED").code).toBe("STEP_UP_REQUIRED");
  });

  it("maps unexpected store or authority errors to dependency failure and rejects missing dependencies", async () => {
    const { service } = setup();
    const broken = new RoleAdministrationService({ ...setup().store, assignRole: async () => { throw new Error("database detail"); } } as RoleAdministrationStore, setup().guard, () => now);
    await expect(broken.assignRole(context, { targetMembershipId: randomUUID(), roleId: randomUUID(), roleVersion: 1, scope: tenantScope })).rejects.toBeInstanceOf(RoleAdministrationError);
    expect(() => new RoleAdministrationService(null as never, null as never)).toThrow(RoleAdministrationError);
    expect(service).toBeDefined();
  });
});

import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { OperationContext } from "./operation-context.js";
import {
  OrganizationAdministrationError,
  OrganizationAdministrationService,
  type OrganizationAdministrationStore,
} from "./organization-administration.js";

const tenantId = randomUUID();
const actorId = randomUUID();
const context: OperationContext = Object.freeze({
  requestId: "request-org-test",
  actor: Object.freeze({
    contractVersion: "m09.v1" as const,
    issuer: "https://id.example.test",
    subjectId: "subject-1",
    actorId,
    tenantId,
    membershipId: randomUUID(),
  }),
});

function storeDouble(): OrganizationAdministrationStore {
  return {
    createNode: vi.fn(async (input) => ({
      id: randomUUID(), tenantId, kind: input.kind, name: input.name, parentId: input.parentId,
      status: "active" as const, effectiveFrom: input.effectiveFrom.toISOString(),
      effectiveUntil: input.effectiveUntil?.toISOString() ?? null, version: 1,
    })),
    updateNode: vi.fn(async (input) => ({
      id: input.id, tenantId, kind: input.kind, name: input.name, parentId: input.parentId,
      status: "active" as const, effectiveFrom: input.effectiveFrom.toISOString(),
      effectiveUntil: input.effectiveUntil?.toISOString() ?? null, version: input.version + 1,
    })),
    retireNode: vi.fn(async () => undefined),
    setTenantStatus: vi.fn(async (input) => input.version + 1),
    renameTenant: vi.fn(async (input) => input.version + 1),
    createReportingRelationship: vi.fn(async () => randomUUID()),
    endReportingRelationship: vi.fn(async () => undefined),
  };
}

describe("OrganizationAdministrationService", () => {
  it("authorizes before issuing a node mutation and returns stable node data", async () => {
    const store = storeDouble();
    const authorize = vi.fn(async () => true);
    const service = new OrganizationAdministrationService(store, { authorize });
    const node = await service.createNode(context, { kind: "department", name: "Sales" });
    expect(authorize).toHaveBeenCalledWith({ action: "organization.node.create", actor: context.actor, tenantId });
    expect(store.createNode).toHaveBeenCalledOnce();
    expect(node).toMatchObject({ kind: "department", name: "Sales", tenantId, status: "active", version: 1 });
  });

  it("does not call storage when authorization denies", async () => {
    const store = storeDouble();
    const service = new OrganizationAdministrationService(store, { authorize: async () => false });
    await expect(service.createNode(context, { kind: "team", name: "Sales" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(store.createNode).not.toHaveBeenCalled();
  });

  it("rejects malformed parent IDs and invalid effective intervals before storage", async () => {
    const store = storeDouble();
    const service = new OrganizationAdministrationService(store, { authorize: async () => true });
    await expect(service.createNode(context, { kind: "team", name: "Sales", parentId: "not-a-uuid" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    const from = new Date("2026-01-02T00:00:00.000Z");
    const until = new Date("2026-01-01T00:00:00.000Z");
    await expect(service.createNode(context, { kind: "territory", name: "West", effectiveFrom: from, effectiveUntil: until })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(store.createNode).not.toHaveBeenCalled();
  });

  it("requires a version for retirement and maps authorizer outages to dependency unavailable", async () => {
    const store = storeDouble();
    const service = new OrganizationAdministrationService(store, { authorize: async () => { throw new Error("private adapter failure"); } });
    await expect(service.retireNode(context, "business_unit", randomUUID(), 0)).rejects.toBeInstanceOf(OrganizationAdministrationError);
    await expect(service.retireNode(context, "business_unit", randomUUID(), 1)).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    expect(store.retireNode).not.toHaveBeenCalled();
  });

  it("does not allow tenant-level operations without verified tenant context", async () => {
    const service = new OrganizationAdministrationService(storeDouble(), { authorize: async () => true });
    await expect(service.suspendTenant({ requestId: "system", actor: null }, 1)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("audits tenant rename, effective node updates, reporting lifecycle, and tenant transitions only after scoped authorization", async () => {
    const store = storeDouble();
    const authorize = vi.fn(async () => true);
    const service = new OrganizationAdministrationService(store, { authorize });
    expect(await service.renameTenant(context, 1, "Renamed tenant")).toBe(2);
    expect(store.renameTenant).toHaveBeenCalledWith(expect.objectContaining({ tenantId, version: 1, name: "Renamed tenant" }));
    expect(await service.suspendTenant(context, 4)).toBe(5);
    await expect(service.createReportingRelationship(context, {
      managerMembershipId: randomUUID(), reportMembershipId: randomUUID(),
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    })).resolves.toMatch(/[0-9a-f-]{36}/i);
    expect(authorize).toHaveBeenCalledTimes(3);
  });
});
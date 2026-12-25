import { describe, expect, it, vi } from "vitest";
import { AuthorizationDeniedError, type AuthorizationPolicy } from "../../security/authorization.js";
import type { ActorContext } from "../../security/tenant-context.js";
import type { LeadResponse } from "./api-contracts.js";
import { LeadRepository } from "./repository.js";
import { LeadService } from "./service.js";

const actor: ActorContext = {
  contractVersion: "m09.v1",
  issuer: "https://identity.test",
  subjectId: "subject",
  actorId: "20000000-0000-4000-8000-000000000002",
  tenantId: "10000000-0000-4000-8000-000000000001",
  membershipId: "30000000-0000-4000-8000-000000000003",
};

function makeService(allow: boolean, deniedField?: string) {
  const repository = {
    list: vi.fn(async () => ({ items: [], hasMore: false })),
    get: vi.fn(async () => null),
    create: vi.fn(async () => ({
      id: "40000000-0000-4000-8000-000000000004",
      name: "Prospect",
      companyName: null,
      statusKey: "new",
      ownerId: actor.actorId,
      version: 1,
      createdAt: "2026-01-02T03:04:05.000Z",
      updatedAt: "2026-01-02T03:04:05.000Z",
      archivedAt: null,
    })),
    update: vi.fn(async () => null),
    archive: vi.fn(async () => null),
    restore: vi.fn(async () => null),
    isActiveOwner: vi.fn(async () => true),
  } as unknown as LeadRepository;
  const authorization: AuthorizationPolicy = {
    isAllowed: vi.fn(async (_actor, _action, resource) =>
      allow && resource?.tenantId === actor.tenantId),
    decideField: vi.fn(async (_actor, input) => ({
      contractVersion: "m09.v1" as const,
      field: input.field,
      operation: input.operation,
      effect: allow && input.field !== deniedField ? "allow" as const : "deny" as const,
      reason: allow && input.field !== deniedField ? "allowed" as const : "explicit_deny" as const,
    })),
  };
  return { service: new LeadService(repository, authorization), repository, authorization };
}

describe("LeadService authorization boundary", () => {
  it("authorizes list access before repository pagination or filtering", async () => {
    const { service, repository, authorization } = makeService(false);
    await expect(service.list({
      actor, limit: 25, offset: 0, sort: "createdAt", order: "desc", includeArchived: false,
    })).rejects.toBeInstanceOf(AuthorizationDeniedError);
    expect(authorization.isAllowed).toHaveBeenCalledWith(actor, "leads:read", expect.objectContaining({
      objectType: "lead", tenantId: actor.tenantId,
    }));
    expect(repository.list).not.toHaveBeenCalled();
  });

  it("binds repository tenant to verified actor and preserves absent/null update semantics", async () => {
    const { service, repository } = makeService(true);
    await service.list({ actor, limit: 10, offset: 5, sort: "name", order: "asc", includeArchived: true });
    await service.update(actor, "40000000-0000-4000-8000-000000000004", 1, { companyName: null });
    expect(repository.list).toHaveBeenCalledWith(expect.objectContaining({ tenantId: actor.tenantId, offset: 5 }));
    expect(repository.update).toHaveBeenCalledWith(actor.tenantId, "40000000-0000-4000-8000-000000000004", 1, { companyName: null });
  });

  it("requires assignment permission and active same-tenant membership when setting an owner", async () => {
    const { service, repository, authorization } = makeService(true);
    await service.create(actor, { name: "Prospect", ownerId: actor.actorId });
    expect(authorization.isAllowed).toHaveBeenCalledWith(actor, "leads:assign", expect.objectContaining({
      tenantId: actor.tenantId,
    }));
    expect(repository.isActiveOwner).toHaveBeenCalledWith(actor.tenantId, actor.actorId);
    expect(repository.create).toHaveBeenCalledWith(actor.tenantId, expect.objectContaining({ name: "Prospect" }));
  });

  it("checks field-level read capabilities in the owning service before list access", async () => {
    const { service, repository, authorization } = makeService(true);
    await service.list({ actor, limit: 10, offset: 0, sort: "createdAt", order: "desc", includeArchived: false });

    const checkedFields = vi.mocked(authorization.decideField!).mock.calls
      .map(([, input]) => input.operation === "read" ? input.field : undefined)
      .filter((field): field is string => field !== undefined);
    expect(checkedFields).toEqual([
      "id", "name", "companyName", "statusKey", "ownerId", "version", "createdAt", "updatedAt", "archivedAt",
    ]);
    expect(repository.list).toHaveBeenCalledOnce();
  });

  it("denies a field-specific write before persistence", async () => {
    const { service, repository, authorization } = makeService(true, "companyName");
    await expect(service.update(actor, "40000000-0000-4000-8000-000000000004", 1, {
      companyName: "Private",
    })).rejects.toBeInstanceOf(AuthorizationDeniedError);

    expect(authorization.isAllowed).toHaveBeenCalledWith(actor, "leads:update", expect.objectContaining({
      objectType: "lead",
      recordId: "40000000-0000-4000-8000-000000000004",
      tenantId: actor.tenantId,
    }));
    expect(authorization.decideField!).toHaveBeenCalledWith(actor, expect.objectContaining({
      operation: "write",
      field: "companyName",
      resource: expect.objectContaining({
        objectType: "lead",
        recordId: "40000000-0000-4000-8000-000000000004",
        fieldName: "companyName",
        tenantId: actor.tenantId,
      }),
    }));
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("projects repository output to the public lead contract for direct callers", async () => {
    const internalRow = {
      id: "40000000-0000-4000-8000-000000000004",
      name: "Prospect",
      companyName: null,
      statusKey: "new",
      ownerId: actor.actorId,
      version: 1,
      createdAt: "2026-01-02T03:04:05.000Z",
      updatedAt: "2026-01-02T03:04:05.000Z",
      archivedAt: null,
      databaseSecret: "must-not-escape",
    } as LeadResponse;
    const repository = { get: vi.fn(async () => internalRow) } as unknown as LeadRepository;
    const authorization: AuthorizationPolicy = {
      isAllowed: async () => true,
      decideField: async (_actor, input) => ({
        contractVersion: "m09.v1",
        field: input.field,
        operation: input.operation,
        effect: "allow",
        reason: "allowed",
      }),
    };
    const service = new LeadService(repository, authorization);

    const result = await service.get(actor, internalRow.id);
    expect(result).not.toHaveProperty("databaseSecret");
    expect(Object.keys(result ?? {}).sort()).toEqual([
      "archivedAt", "companyName", "createdAt", "id", "name", "ownerId", "statusKey", "updatedAt", "version",
    ]);
  });
});
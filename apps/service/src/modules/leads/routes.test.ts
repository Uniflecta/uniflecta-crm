import { describe, expect, it, vi } from "vitest";
import type { FastifyPluginAsync } from "fastify";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import type { IdentityProvider, TenantMembershipResolver } from "../../security/tenant-context.js";
import { createApplication } from "../../server.js";
import { LeadRepository } from "./repository.js";
import { LeadService } from "./service.js";
import type { LeadResponse } from "./api-contracts.js";
import { createLeadRoutes, type LeadOperations } from "./routes.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const membershipId = "30000000-0000-4000-8000-000000000003";
const leadId = "40000000-0000-4000-8000-000000000004";
const lead: LeadResponse = {
  id: leadId,
  name: "Ada Lovelace",
  companyName: "Analytical Engines",
  statusKey: "new",
  ownerId: null,
  version: 1,
  createdAt: "2026-01-02T03:04:05.000Z",
  updatedAt: "2026-01-02T03:04:05.000Z",
  archivedAt: null,
};

function makeHarness(options: { allow?: boolean; exists?: boolean; ready?: boolean } = {}) {
  const identityProvider: IdentityProvider = {
    authenticate: async () => ({ contractVersion: "m09.v1", issuer: "https://identity.test", subjectId: "subject" }),
  };
  const membershipResolver: TenantMembershipResolver = {
    resolveMembership: async (identity, resolvedTenant) => ({
      contractVersion: "m09.v1", issuer: identity.issuer, subjectId: identity.subjectId,
      actorId, tenantId: resolvedTenant, membershipId,
    }),
  };
  const authorization: AuthorizationPolicy = {
    isAllowed: vi.fn(async (_actor, _action, resource) => options.allow === true && resource?.tenantId === tenantId),
  };
  const operations: LeadOperations = {
    list: vi.fn(async () => ({ items: [lead], hasMore: false })),
    get: vi.fn(async () => options.exists === false ? null : lead),
    create: vi.fn(async () => lead),
    update: vi.fn(async () => lead),
    archive: vi.fn(async () => ({ ...lead, archivedAt: "2026-02-01T00:00:00.000Z", version: 2 })),
    restore: vi.fn(async () => ({ ...lead, version: 3 })),
  };
  const routes: FastifyPluginAsync = createLeadRoutes({ operations });
  const app = createApplication({
    database: { ping: async () => undefined, close: async () => undefined },
    security: {
      identityProvider,
      membershipResolver,
      authorization,
      ...(options.ready === false ? {} : { m02Readiness: {
        identityProviderConfigured: true,
        activeMembershipResolverConfigured: true,
        authorizationPolicyConfigured: true,
      } }),
    },
    m02Routes: routes,
    logger: false,
  });
  return { app, operations };
}

const headers = { "x-tenant-id": tenantId };

describe("M02 lead API contracts", () => {
  it("supports the lead lifecycle through bounded versioned contracts", async () => {
    const harness = makeHarness({ allow: true });
    const list = await harness.app.inject({ method: "GET", url: "/api/v1/leads?limit=10&sort=name&order=asc", headers });
    const created = await harness.app.inject({ method: "POST", url: "/api/v1/leads", headers, payload: { name: "Ada" } });
    const detail = await harness.app.inject({ method: "GET", url: `/api/v1/leads/${leadId}`, headers });
    const updated = await harness.app.inject({
      method: "PATCH", url: `/api/v1/leads/${leadId}`, headers: { ...headers, "if-match": '"1"' },
      payload: { companyName: null, ownerId: null },
    });
    const archived = await harness.app.inject({ method: "POST", url: `/api/v1/leads/${leadId}/archive`, headers: { ...headers, "if-match": '"1"' } });
    const restored = await harness.app.inject({ method: "POST", url: `/api/v1/leads/${leadId}/restore`, headers: { ...headers, "if-match": '"2"' } });

    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ items: [lead], limit: 10, offset: 0, hasMore: false });
    expect(created.statusCode).toBe(201);
    expect(detail.statusCode).toBe(200);
    expect(updated.statusCode).toBe(200);
    expect(archived.statusCode).toBe(200);
    expect(restored.statusCode).toBe(200);
    expect(harness.operations.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 10, sort: "name" }));
    expect(harness.operations.update).toHaveBeenCalledWith(expect.anything(), leadId, 1, { companyName: null, ownerId: null });
    await harness.app.close();
  });

  it("rejects malformed, unbounded, and extra fields before calling operations", async () => {
    const harness = makeHarness({ allow: true });
    const extraField = await harness.app.inject({ method: "POST", url: "/api/v1/leads", headers, payload: { name: "Ada", tenantId } });
    const excessiveLimit = await harness.app.inject({ method: "GET", url: "/api/v1/leads?limit=1000", headers });
    const invalidSort = await harness.app.inject({ method: "GET", url: "/api/v1/leads?sort=ownerId", headers });
    const missingVersion = await harness.app.inject({ method: "PATCH", url: `/api/v1/leads/${leadId}`, headers, payload: { name: "New" } });
    expect(extraField.statusCode).toBe(400);
    expect(excessiveLimit.statusCode).toBe(400);
    expect(invalidSort.statusCode).toBe(400);
    expect(missingVersion.statusCode).toBe(400);
    expect(harness.operations.create).not.toHaveBeenCalled();
    expect(harness.operations.update).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("publishes reviewed M02 routes and keeps production readiness fail-closed", async () => {
    const harness = makeHarness({ allow: true });
    const openapi = await harness.app.inject({ method: "GET", url: "/openapi.json" });
    expect(Object.keys(openapi.json().paths).filter((path: string) => path.startsWith("/api/v1/leads")).sort()).toEqual([
      "/api/v1/leads", "/api/v1/leads/{leadId}", "/api/v1/leads/{leadId}/archive", "/api/v1/leads/{leadId}/restore",
    ]);
    expect(openapi.json().paths["/api/v1/leads"].get.operationId).toBe("listLeads");
    await harness.app.close();

    const notReady = makeHarness({ allow: true, ready: false });
    const response = await notReady.app.inject({ method: "GET", url: "/api/v1/leads", headers });
    expect(response.statusCode).toBe(404);
    expect(notReady.operations.list).not.toHaveBeenCalled();
    await notReady.app.close();
  });

  it("keeps missing records non-disclosing", async () => {
    const harness = makeHarness({ allow: true, exists: false });
    const response = await harness.app.inject({ method: "GET", url: `/api/v1/leads/${leadId}`, headers });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "NOT_FOUND", category: "not_found" });
    expect(response.body).not.toContain(leadId);
    await harness.app.close();
  });

  it("enforces authorization in LeadService for both HTTP and direct callers", async () => {
    const repository = {
      get: vi.fn(async () => lead),
      list: vi.fn(async () => ({ items: [lead], hasMore: false })),
    } as unknown as LeadRepository;
    const authorization: AuthorizationPolicy = {
      isAllowed: vi.fn(async () => false),
    };
    const service = new LeadService(repository, authorization);
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: {
        identityProvider: {
          authenticate: async () => ({ contractVersion: "m09.v1", issuer: "https://identity.test", subjectId: "subject" }),
        },
        membershipResolver: {
          resolveMembership: async (identity, resolvedTenant) => ({
            contractVersion: "m09.v1", issuer: identity.issuer, subjectId: identity.subjectId,
            actorId, tenantId: resolvedTenant, membershipId,
          }),
        },
        authorization,
        m02Readiness: {
          identityProviderConfigured: true,
          activeMembershipResolverConfigured: true,
          authorizationPolicyConfigured: true,
        },
      },
      m02Routes: createLeadRoutes({ operations: service }),
      logger: false,
    });

    const response = await app.inject({ method: "GET", url: `/api/v1/leads/${leadId}`, headers });
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain(leadId);
    expect(repository.get).not.toHaveBeenCalled();
    await expect(service.get({
      contractVersion: "m09.v1", issuer: "https://identity.test", subjectId: "subject",
      actorId, tenantId, membershipId,
    }, leadId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(repository.get).not.toHaveBeenCalled();
    await app.close();
  });
});

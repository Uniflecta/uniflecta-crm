import { describe, expect, it, vi } from "vitest";
import type { FastifyPluginAsync } from "fastify";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import type { IdentityProvider, TenantMembershipResolver } from "../../security/tenant-context.js";
import { createApplication } from "../../server.js";
import { createTestFixtures } from "../../testing/test-support.js";
import type { AccountResponse, ContactResponse } from "./api-contracts.js";
import { createContactAccountRoutes, type ContactAccountOperations } from "./routes.js";

const fixtures = createTestFixtures(1_000);
const defaultActor = fixtures.actor();
const identity = fixtures.identity({ issuer: defaultActor.issuer, subjectId: defaultActor.subjectId });
const { tenantId, actorId, membershipId } = defaultActor;
const otherTenantId = fixtures.tenantId();
const contactId = fixtures.id();
const accountId = fixtures.id();

const contact: ContactResponse = {
  id: contactId, givenName: "Ada", middleName: null, familyName: "Lovelace",
  preferredName: null, professionalTitle: null, jobRole: null, department: null,
  status: "active", source: null, preferredChannel: null, language: null,
  timeZone: null, version: 1, archivedAt: null,
};
const account: AccountResponse = {
  id: accountId, legalName: "Analytical Engines", tradingName: null,
  registrationIdentifier: null, taxIdentifier: null, industry: null, size: null,
  website: null, region: null, status: "prospect", parentAccountId: null,
  health: null, strategicImportance: null, customerTier: null, version: 1, archivedAt: null,
};

function makeHarness(options: { allow?: boolean; exists?: boolean; ready?: boolean } = {}) {
  const identityProvider: IdentityProvider = {
    authenticate: async () => identity,
  };
  const membershipResolver: TenantMembershipResolver = {
    resolveMembership: async (resolvedIdentity, resolvedTenant) => resolvedTenant === tenantId
      ? fixtures.actor({
          identity: resolvedIdentity,
          tenantId: resolvedTenant,
          actorId,
          membershipId,
        })
      : null,
  };
  const authorization: AuthorizationPolicy = {
    isAllowed: vi.fn(async (_actor, _action, resource) => options.allow === true && resource?.tenantId === tenantId),
  };
  const operations: ContactAccountOperations = {
    listContacts: vi.fn(async () => ({ items: [contact], hasMore: false })),
    getContact: vi.fn(async () => options.exists === false ? null : contact),
    createContact: vi.fn(async () => contact),
    updateContact: vi.fn(async () => contact),
    archiveContact: vi.fn(async () => contact),
    restoreContact: vi.fn(async () => contact),
    listAccounts: vi.fn(async () => ({ items: [account], hasMore: false })),
    getAccount: vi.fn(async () => options.exists === false ? null : account),
    createAccount: vi.fn(async () => account),
    updateAccount: vi.fn(async () => account),
    archiveAccount: vi.fn(async () => account),
    restoreAccount: vi.fn(async () => account),
  };
  const routes: FastifyPluginAsync = createContactAccountRoutes({ authorization, operations });
  const app = createApplication({
    database: { ping: async () => undefined, close: async () => undefined },
    security: {
      identityProvider,
      membershipResolver,
      authorization,
      ...(options.ready === false ? {} : { m01Readiness: {
        identityProviderConfigured: true,
        activeMembershipResolverConfigured: true,
        authorizationPolicyConfigured: true,
      } }),
    },
    m01Routes: routes,
    logger: false,
  });
  return { app, authorization, operations };
}

const headers = { "x-tenant-id": tenantId };

describe("M01 contact and account API contracts", () => {
  it("provides bounded list and CRUD lifecycle contracts for contacts and accounts", async () => {
    const harness = makeHarness({ allow: true });
    const contactList = await harness.app.inject({ method: "GET", url: "/api/v1/contacts?limit=10&sort=familyName&order=asc", headers });
    const accountList = await harness.app.inject({ method: "GET", url: "/api/v1/accounts", headers });
    const createdContact = await harness.app.inject({
      method: "POST", url: "/api/v1/contacts", headers,
      payload: { givenName: "Ada", familyName: "Lovelace" },
    });
    const createdAccount = await harness.app.inject({
      method: "POST", url: "/api/v1/accounts", headers, payload: { legalName: "Analytical Engines" },
    });
    const getContact = await harness.app.inject({ method: "GET", url: `/api/v1/contacts/${contactId}`, headers });
    const updateContact = await harness.app.inject({
      method: "PATCH", url: `/api/v1/contacts/${contactId}`,
      headers: { ...headers, "if-match": '"1"' }, payload: { preferredName: null },
    });
    const archiveContact = await harness.app.inject({
      method: "POST", url: `/api/v1/contacts/${contactId}/archive`, headers: { ...headers, "if-match": '"1"' },
    });
    const restoreContact = await harness.app.inject({
      method: "POST", url: `/api/v1/contacts/${contactId}/restore`, headers: { ...headers, "if-match": '"1"' },
    });
    const getAccount = await harness.app.inject({ method: "GET", url: `/api/v1/accounts/${accountId}`, headers });
    const updateAccount = await harness.app.inject({
      method: "PATCH", url: `/api/v1/accounts/${accountId}`,
      headers: { ...headers, "if-match": '"1"' }, payload: { tradingName: null },
    });
    const archiveAccount = await harness.app.inject({
      method: "POST", url: `/api/v1/accounts/${accountId}/archive`, headers: { ...headers, "if-match": '"1"' },
    });
    const restoreAccount = await harness.app.inject({
      method: "POST", url: `/api/v1/accounts/${accountId}/restore`, headers: { ...headers, "if-match": '"1"' },
    });

    expect(contactList.statusCode).toBe(200);
    expect(contactList.json()).toMatchObject({ items: [contact], limit: 10, offset: 0, hasMore: false });
    expect(accountList.statusCode).toBe(200);
    expect(createdContact.statusCode).toBe(201);
    expect(createdAccount.statusCode).toBe(201);
    expect(getContact.statusCode).toBe(200);
    expect(updateContact.statusCode).toBe(200);
    expect(archiveContact.statusCode).toBe(200);
    expect(restoreContact.statusCode).toBe(200);
    expect(getAccount.statusCode).toBe(200);
    expect(updateAccount.statusCode).toBe(200);
    expect(archiveAccount.statusCode).toBe(200);
    expect(restoreAccount.statusCode).toBe(200);
    expect(harness.operations.listContacts).toHaveBeenCalledWith(expect.objectContaining({ limit: 10, offset: 0, sort: "familyName" }));
    expect(harness.operations.updateContact).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 1, data: { preferredName: null } }));
    await harness.app.close();
  });

  it("rejects malformed, unbounded, and extra fields before invoking operations", async () => {
    const harness = makeHarness({ allow: true });
    const invalidBody = await harness.app.inject({
      method: "POST", url: "/api/v1/accounts", headers,
      payload: { legalName: "A", tenantId, ownerId: actorId },
    });
    const invalidLimit = await harness.app.inject({ method: "GET", url: "/api/v1/contacts?limit=1000", headers });
    const invalidSort = await harness.app.inject({ method: "GET", url: "/api/v1/accounts?sort=taxIdentifier", headers });
    const missingVersion = await harness.app.inject({
      method: "PATCH", url: `/api/v1/contacts/${contactId}`, headers,
      payload: { familyName: "Byron" },
    });
    expect(invalidBody.statusCode).toBe(400);
    expect(invalidLimit.statusCode).toBe(400);
    expect(invalidSort.statusCode).toBe(400);
    expect(missingVersion.statusCode).toBe(400);
    expect(invalidBody.body).not.toContain(actorId);
    expect(harness.operations.createAccount).not.toHaveBeenCalled();
    expect(harness.operations.updateContact).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("denies before module operations and uses non-enumerating 404 responses", async () => {
    const denied = makeHarness({ allow: false });
    const forbidden = await denied.app.inject({ method: "GET", url: `/api/v1/contacts/${contactId}`, headers });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body).not.toContain(contactId);
    expect(denied.operations.getContact).not.toHaveBeenCalled();
    await denied.app.close();

    const missing = makeHarness({ allow: true, exists: false });
    const notFound = await missing.app.inject({ method: "GET", url: `/api/v1/contacts/${contactId}`, headers });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json()).toMatchObject({ code: "NOT_FOUND", category: "not_found" });
    expect(notFound.body).not.toContain(contactId);
    await missing.app.close();
  });

  it("keeps authorization scoped to the selected tenant", async () => {
    const harness = makeHarness({ allow: true });
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/v1/contacts",
      headers: { "x-tenant-id": otherTenantId },
    });

    expect(response.statusCode).toBe(403);
    expect(harness.authorization.isAllowed).not.toHaveBeenCalled();
    expect(harness.operations.listContacts).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("does not register routes until M09 identity, membership, and policy are ready", async () => {
    const harness = makeHarness({ allow: true, ready: false });
    const response = await harness.app.inject({ method: "GET", url: "/api/v1/contacts", headers });
    expect(response.statusCode).toBe(404);
    expect(harness.operations.listContacts).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("publishes only the reviewed M01 contracts in OpenAPI", async () => {
    const harness = makeHarness({ allow: true });
    const response = await harness.app.inject({ method: "GET", url: "/openapi.json" });
    const contract = response.json();
    expect(response.statusCode).toBe(200);
    expect(Object.keys(contract.paths).sort()).toEqual([
      "/api/v1/accounts", "/api/v1/accounts/{accountId}", "/api/v1/accounts/{accountId}/archive",
      "/api/v1/accounts/{accountId}/restore", "/api/v1/contacts", "/api/v1/contacts/{contactId}",
      "/api/v1/contacts/{contactId}/archive", "/api/v1/contacts/{contactId}/restore",
      "/health/live", "/health/ready",
    ]);
    expect(contract.paths["/api/v1/contacts"].get.operationId).toBe("listContacts");
    expect(contract.paths["/api/v1/accounts"].post.responses["201"]).toBeDefined();
    await harness.app.close();
  });
});

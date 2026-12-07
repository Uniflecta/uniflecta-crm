import type { FastifyPluginAsync } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { ConcurrencyError } from "../../persistence/concurrency.js";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import type { IdentityProvider, TenantMembershipResolver } from "../../security/tenant-context.js";
import { createApplication } from "../../server.js";
import {
  ADMINISTRATION_OPERATIONS,
  AdministrationAuditUnavailableError,
  type AdministrationAuditAdapter,
  type AdministrationAuditFacts,
} from "./contracts.js";
import { createAdministrationRoutes, type AdministrationOperations } from "./routes.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const otherTenantId = "10000000-0000-4000-8000-000000000099";
const actorId = "20000000-0000-4000-8000-000000000002";
const membershipId = "30000000-0000-4000-8000-000000000003";

function makeHarness(options: {
  readonly allow?: boolean;
  readonly policyFailure?: boolean;
  readonly auditFailure?: boolean;
  readonly staleWrite?: boolean;
  readonly membershipTenant?: string;
  readonly ready?: boolean;
} = {}) {
  const identityProvider: IdentityProvider = {
    authenticate: async () => ({
      contractVersion: "m09.v1",
      issuer: "https://identity.example.test",
      subjectId: "verified-subject",
    }),
  };
  const membershipResolver: TenantMembershipResolver = {
    resolveMembership: async (identity, selectedTenant) => ({
      contractVersion: "m09.v1",
      issuer: identity.issuer,
      subjectId: identity.subjectId,
      actorId,
      tenantId: options.membershipTenant ?? selectedTenant,
      membershipId,
    }),
  };
  const isAllowed = vi.fn(async (_actor, _action, resource) => {
    if (options.policyFailure) throw new Error("private policy details");
    return options.allow === true && resource?.tenantId === tenantId;
  });
  const authorization: AuthorizationPolicy = { isAllowed };
  const readConfiguration = vi.fn(async ({ actor, namespace, key }) => ({
    contractVersion: "m18.administration.v1" as const,
    namespace,
    key,
    revision: "revision-1",
    version: 1,
    value: { enabled: true },
  }));
  const writeConfiguration = vi.fn(async () => {
    if (options.staleWrite) {
      throw new ConcurrencyError("VERSION_CONFLICT", false, "The record changed or is no longer available. Reload and retry.");
    }
    return {
      contractVersion: "m18.administration.v1" as const,
      outcome: "completed" as const,
      version: 2,
    };
  });
  const receipt = async () => ({
    contractVersion: "m18.administration.v1" as const,
    outcome: "accepted" as const,
    operationReference: "op-1",
  });
  const operations: AdministrationOperations = {
    readConfiguration,
    writeConfiguration,
    runOrganizationCommand: receipt,
    runGovernanceAction: receipt,
    runOperationalCommand: receipt,
  };
  const auditRun = vi.fn(async (_facts, operation: () => Promise<unknown>) => {
    if (options.auditFailure) throw new AdministrationAuditUnavailableError();
    return operation();
  });
  const audit: AdministrationAuditAdapter = {
    async runWithEvidence<T>(facts: AdministrationAuditFacts, operation: () => Promise<T>) {
      return await auditRun(facts, operation) as T;
    },
  };
  const routes: FastifyPluginAsync = createAdministrationRoutes({ authorization, audit, operations });
  const app = createApplication({
    database: { ping: async () => undefined, close: async () => undefined },
    security: {
      identityProvider,
      membershipResolver,
      authorization,
      ...(options.ready === false ? {} : {
        m18Readiness: {
          identityProviderConfigured: true,
          activeMembershipResolverConfigured: true,
          authorizationPolicyConfigured: true,
          requiredAuditAdapterConfigured: true,
        },
      }),
    },
    m18Routes: routes,
    logger: false,
  });
  return { app, isAllowed, readConfiguration, writeConfiguration, auditRun };
}

const selectedTenantHeaders = { "x-tenant-id": tenantId };

describe("M18 protected administration API contract", () => {
  it("authorizes and audits a tenant-scoped read before disclosing the value", async () => {
    const harness = makeHarness({ allow: true });
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: selectedTenantHeaders,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      contractVersion: "m18.administration.v1",
      namespace: "locale",
      key: "timezone",
      value: { enabled: true },
    });
    expect(harness.isAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ actorId, tenantId }),
      ADMINISTRATION_OPERATIONS["configuration.read"].permission,
      { objectType: "administration", tenantId },
    );
    expect(harness.auditRun).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: "configuration.read", actorId, tenantId }),
      expect.any(Function),
    );
    expect(harness.readConfiguration).toHaveBeenCalledWith(expect.objectContaining({
      actor: expect.objectContaining({ tenantId }),
      namespace: "locale",
      key: "timezone",
    }));
    await harness.app.close();
  });

  it("denies authorization without invoking the owner operation or audit adapter", async () => {
    const harness = makeHarness({ allow: false });
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: selectedTenantHeaders,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN", category: "authorization" });
    expect(harness.readConfiguration).not.toHaveBeenCalled();
    expect(harness.auditRun).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("rejects malformed, extra, and client-tenant payload fields at the boundary", async () => {
    const harness = makeHarness({ allow: true });
    const response = await harness.app.inject({
      method: "PUT",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: {
        ...selectedTenantHeaders,
        "if-match": '"1"',
        "idempotency-key": "change-1",
      },
      payload: { value: { enabled: true }, tenantId: otherTenantId, secret: "not-echoed" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "VALIDATION_ERROR", category: "validation" });
    expect(response.body).not.toContain(otherTenantId);
    expect(response.body).not.toContain("not-echoed");
    expect(harness.writeConfiguration).not.toHaveBeenCalled();
    expect(harness.auditRun).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("rejects a membership resolved to a different tenant before policy or disclosure", async () => {
    const harness = makeHarness({ allow: true, membershipTenant: otherTenantId });
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: selectedTenantHeaders,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "TENANT_ACCESS_DENIED" });
    expect(harness.isAllowed).not.toHaveBeenCalled();
    expect(harness.readConfiguration).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("returns a stable stale-version conflict and requires idempotency and If-Match", async () => {
    const harness = makeHarness({ allow: true, staleWrite: true });
    const stale = await harness.app.inject({
      method: "PUT",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: {
        ...selectedTenantHeaders,
        "if-match": '"1"',
        "idempotency-key": "change-2",
      },
      payload: { value: { enabled: false } },
    });
    const missingPrecondition = await harness.app.inject({
      method: "PUT",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: { ...selectedTenantHeaders, "idempotency-key": "change-3" },
      payload: { value: { enabled: false } },
    });

    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "VERSION_CONFLICT", category: "conflict" });
    expect(missingPrecondition.statusCode).toBe(400);
    await harness.app.close();
  });

  it("fails closed and sanitizes policy and required-audit outages", async () => {
    const policyHarness = makeHarness({ policyFailure: true });
    const policyFailure = await policyHarness.app.inject({
      method: "GET",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: selectedTenantHeaders,
    });
    expect(policyFailure.statusCode).toBe(503);
    expect(policyFailure.json()).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    expect(policyFailure.body).not.toContain("private policy details");
    await policyHarness.app.close();

    const auditHarness = makeHarness({ allow: true, auditFailure: true });
    const auditFailure = await auditHarness.app.inject({
      method: "PUT",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: {
        ...selectedTenantHeaders,
        "if-match": '"1"',
        "idempotency-key": "change-4",
      },
      payload: { value: { enabled: false } },
    });
    expect(auditFailure.statusCode).toBe(503);
    expect(auditFailure.json()).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", category: "dependency_failure" });
    expect(auditHarness.writeConfiguration).not.toHaveBeenCalled();
    await auditHarness.app.close();
  });

  it("does not register protected routes until all explicit readiness gates pass", async () => {
    const harness = makeHarness({ allow: true, ready: false });
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/v1/admin/configuration/locale/timezone",
      headers: selectedTenantHeaders,
    });

    expect(response.statusCode).toBe(404);
    expect(harness.isAllowed).not.toHaveBeenCalled();
    await harness.app.close();
  });
});
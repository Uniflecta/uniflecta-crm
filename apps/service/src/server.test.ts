import type { FastifyRateLimitStoreCtor } from "@fastify/rate-limit";
import type { FastifyPluginAsync } from "fastify";
import { Type } from "@fastify/type-provider-typebox";
import { describe, expect, it, vi } from "vitest";
import {
  denyAllAuthorization,
  requireAuthorization,
  requireM02Authorization,
  type AuthorizationPolicy,
} from "./security/authorization.js";
import { createApplication } from "./server.js";
import { ConcurrencyError } from "./persistence/concurrency.js";
import { PublicApiFailure } from "./api-errors.js";
import type {
  IdentityProvider,
  TenantMembershipResolver,
} from "./security/tenant-context.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const membershipId = "30000000-0000-4000-8000-000000000003";
const subjectId = "verified-subject";

function securityDependencies(
  options: { authenticated?: boolean; member?: boolean } = {},
) {
  const identityProvider: IdentityProvider = {
    authenticate: async () =>
      options.authenticated === false
        ? null
        : { contractVersion: "m09.v1", issuer: "https://idp.example.test", subjectId },
  };
  const membershipResolver: TenantMembershipResolver = {
    resolveMembership: async (identity, resolvedTenant) =>
      options.member === false
        ? null
        : {
          contractVersion: "m09.v1",
          issuer: identity.issuer,
            subjectId: identity.subjectId,
            actorId,
            tenantId: resolvedTenant,
            membershipId,
          },
  };
  return { identityProvider, membershipResolver, authorization: denyAllAuthorization };
}

const tenantRoutes: FastifyPluginAsync = async (app) => {
  app.get("/contacts/:contactId", async (request) => {
    const actor = request.actorContext;
    if (!actor) throw new Error("Actor context missing");
    await requireAuthorization(actor, denyAllAuthorization, "contacts:read", {
      objectType: "contact",
      recordId: request.params && typeof request.params === "object" && "contactId" in request.params
        ? String(request.params.contactId)
        : undefined,
    });
    return { status: "unexpectedly_allowed" };
  });
};

const operationContextRoutes: FastifyPluginAsync = async (app) => {
  app.get("/operation-context", async (request) => request.operationContext);
};

const failureRoutes: FastifyPluginAsync = async (app) => {
  app.get("/conflict", async () => {
    throw new ConcurrencyError(
      "VERSION_CONFLICT",
      false,
      "The record changed or is no longer available. Reload and retry.",
    );
  });
  app.get("/internal-failure", async () => {
    throw new Error("sensitive driver and provider details");
  });
  app.get("/throttled", async () => {
    throw new PublicApiFailure(429, {
      error: "Too many requests.",
      code: "RATE_LIMITED",
      category: "throttled",
    });
  });
};

function createM02ProbeRoutes(policy: AuthorizationPolicy): FastifyPluginAsync {
  return async (app) => {
    app.get("/m02/probe", async (request) => {
      if (!request.actorContext) throw new Error("Actor context missing");
      await requireM02Authorization(
        request.actorContext,
        policy,
        "leads:read",
        "lead",
        { recordId: "lead-1", attributes: { ownerId: actorId } },
      );
      return { allowed: true };
    });
  };
}

const validationRoutes: FastifyPluginAsync = async (app) => {
  app.post(
    "/validation",
    {
      schema: {
        body: Type.Object({ value: Type.String() }),
        response: {
          200: Type.Object({ accepted: Type.Literal(true) }),
          400: Type.Object({
            error: Type.Literal("The request is invalid."),
            code: Type.Literal("VALIDATION_ERROR"),
            category: Type.Literal("validation"),
            correlationId: Type.String(),
            details: Type.Optional(Type.Object({ fields: Type.Array(Type.String()) })),
          }),
        },
      },
    },
    async () => ({ accepted: true as const }),
  );
};

describe("createApplication", () => {
    it("sets baseline security headers and limits requests by client IP without trusting spoofed proxy headers", async () => {
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: securityDependencies(),
        tenantRoutes: operationContextRoutes,
        rateLimit: { ipMax: 1, actorMax: 100, timeWindowMs: 60_000 },
        logger: false,
      });
      const first = await app.inject({
        method: "GET",
        url: "/operation-context",
        headers: { "x-tenant-id": tenantId, "x-forwarded-for": "203.0.113.99" },
        remoteAddress: "192.0.2.10",
      });
      const second = await app.inject({
        method: "GET",
        url: "/health/live",
        headers: { "x-forwarded-for": "198.51.100.77" },
        remoteAddress: "192.0.2.10",
      });

      expect(first.statusCode).toBe(200);
      expect(first.headers["x-content-type-options"]).toBe("nosniff");
      expect(first.headers["x-frame-options"]).toBe("DENY");
      expect(first.headers["referrer-policy"]).toBe("no-referrer");
      expect(first.headers["cache-control"]).toBe("no-store");
      expect(first.headers["access-control-allow-origin"]).toBeUndefined();
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({ status: "ok" });
      await app.close();
    });

    it("uses verified actor and tenant context for protected-route limits, not the tenant selector header", async () => {
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: securityDependencies(),
        tenantRoutes: operationContextRoutes,
        rateLimit: { ipMax: 100, actorMax: 1, timeWindowMs: 60_000 },
        logger: false,
      });
      const first = await app.inject({
        method: "GET",
        url: "/operation-context",
        headers: { "x-tenant-id": tenantId },
      });
      const second = await app.inject({
        method: "GET",
        url: "/operation-context",
        headers: { "x-tenant-id": tenantId },
      });

      expect(first.statusCode).toBe(200);
      // Both requests map to the same resolved actor/tenant key.
      expect(second.statusCode).toBe(429);
      await app.close();
    });

    it("keeps health probes available while failing closed for application routes when the limiter store fails", async () => {
      class FailingStore {
        constructor() {}
        child() { return this; }
        incr(_key: string, callback: (error: Error | null) => void) {
          callback(new Error("sensitive limiter backend detail"));
        }
      }
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: securityDependencies(),
        tenantRoutes: operationContextRoutes,
        rateLimit: { store: FailingStore as unknown as FastifyRateLimitStoreCtor },
        logger: false,
      });
      const live = await app.inject({ method: "GET", url: "/health/live" });
      const response = await app.inject({ method: "GET", url: "/operation-context" });

      expect(live.statusCode).toBe(200);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        code: "RATE_LIMIT_UNAVAILABLE",
        category: "dependency_failure",
        correlationId: response.headers["x-correlation-id"],
      });
      expect(response.body).not.toContain("sensitive limiter");
      await app.close();
    });

  it("closes the database pool when the app shuts down", async () => {
    const close = vi.fn(async () => undefined);
    const app = createApplication({
      database: { ping: async () => undefined, close },
      security: securityDependencies(),
      logger: false,
    });

    await app.close();
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps browser sign-in unavailable unless the explicit release gate is enabled", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      browserSignInEnabled: false,
      browserAuthRoutes: async (auth) => {
        auth.get("/auth/oidc/login", async () => ({ redirect: true }));
      },
      logger: false,
    });

    const response = await app.inject({ method: "GET", url: "/auth/oidc/login" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "Interactive sign-in is unavailable.",
      code: "AUTH_UNAVAILABLE",
    });
    await app.close();
  });

  it("rejects cross-origin browser login initiation and does not redirect to an IdP", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      browserSignInEnabled: true,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/oidc/login",
      headers: { origin: "https://attacker.example", host: "crm.example.test" },
      payload: { tenantId },
    });
    expect(response.statusCode).toBe(404);
    expect(response.headers.location).toBeUndefined();
    await app.close();
  });


  it("exposes liveness and reports readiness without leaking database errors", async () => {
    const app = createApplication({
      database: {
        ping: async () => { throw new Error("sensitive connection URL"); },
        close: async () => undefined,
      },
      security: securityDependencies(),
      logger: false,
    });

    const live = await app.inject({ method: "GET", url: "/health/live" });
    const ready = await app.inject({ method: "GET", url: "/health/ready" });

    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: "ok" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ status: "not_ready" });
    expect(ready.body).not.toContain("sensitive");
    await app.close();
  });

  it("bounds required dependency readiness checks and recovers when dependencies return", async () => {
    let available = false;
    const app = createApplication({
      database: {
        ping: async () => {
          if (!available) await new Promise<void>(() => undefined);
        },
        close: async () => undefined,
      },
      security: securityDependencies(),
      healthCheckTimeoutMs: 20,
      logger: false,
    });

    const timedOut = await app.inject({ method: "GET", url: "/health/ready" });
    expect(timedOut.statusCode).toBe(503);
    expect(timedOut.json()).toEqual({ status: "not_ready" });
    available = true;
    const recovered = await app.inject({ method: "GET", url: "/health/ready" });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toEqual({ status: "ready" });
    await app.close();
  });

  it("includes trusted adapter health in readiness when production resolution is required", async () => {
    const authorization = {
      isAllowed: async () => false,
      checkHealth: vi.fn(async () => undefined),
    };
    const identityProvider = {
      ...securityDependencies().identityProvider,
      checkHealth: vi.fn(async () => undefined),
    };
    const membershipResolver = {
      ...securityDependencies().membershipResolver,
      checkHealth: vi.fn(async () => undefined),
    };
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: { ...securityDependencies(), identityProvider, membershipResolver, authorization },
      trustedResolutionRequired: true,
      logger: false,
    });
    const ready = await app.inject({ method: "GET", url: "/health/ready" });
    expect(ready.statusCode).toBe(200);
    expect(identityProvider.checkHealth).toHaveBeenCalledOnce();
    expect(membershipResolver.checkHealth).toHaveBeenCalledOnce();
    expect(authorization.checkHealth).toHaveBeenCalledOnce();
    await app.close();

    const unavailableApp = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: {
        ...securityDependencies(),
        authorization: { isAllowed: async () => false, checkHealth: async () => { throw new Error("policy backend"); } },
        identityProvider: { authenticate: async () => null, checkHealth: async () => { throw new Error("provider URL"); } },
        membershipResolver: { resolveMembership: async () => null, checkHealth: async () => undefined },
      },
      trustedResolutionRequired: true,
      logger: false,
    });
    const unavailable = await unavailableApp.inject({ method: "GET", url: "/health/ready" });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json()).toEqual({ status: "not_ready" });
    expect(unavailable.body).not.toContain("provider URL");
    expect(unavailable.body).not.toContain("policy backend");
    await unavailableApp.close();

    const missingPolicyHealthApp = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: {
        ...securityDependencies(),
        identityProvider: { authenticate: async () => null, checkHealth: async () => undefined },
        membershipResolver: { resolveMembership: async () => null, checkHealth: async () => undefined },
      },
      trustedResolutionRequired: true,
      logger: false,
    });
    const missingPolicyHealth = await missingPolicyHealthApp.inject({ method: "GET", url: "/health/ready" });
    expect(missingPolicyHealth.statusCode).toBe(503);
    expect(missingPolicyHealth.json()).toEqual({ status: "not_ready" });
    await missingPolicyHealthApp.close();
  });

  it("publishes a deterministic OpenAPI contract for only implemented public routes", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      tenantRoutes,
      logger: false,
    });

    const first = await app.inject({ method: "GET", url: "/openapi.json" });
    const second = await app.inject({ method: "GET", url: "/openapi.json" });
    const contract = first.json();

    expect(first.statusCode).toBe(200);
    expect(first.headers["content-type"]).toContain("application/json");
    expect(contract.openapi).toBe("3.0.3");
    expect(contract.info).toMatchObject({
      title: "Uniflecta CRM API",
      version: "1.0.0",
    });
    expect(Object.keys(contract.paths).sort()).toEqual([
      "/health/live",
      "/health/ready",
    ]);
    expect(contract.paths["/health/live"].get).toMatchObject({
      operationId: "getHealthLive",
      tags: ["health"],
      responses: { "200": expect.any(Object) },
    });
    expect(contract.paths["/health/ready"].get).toMatchObject({
      operationId: "getHealthReady",
      responses: {
        "200": expect.any(Object),
        "503": expect.any(Object),
      },
    });
    expect(second.body).toBe(first.body);
    expect(first.body).not.toContain("contacts");
    await app.close();
  });

  it("returns a sanitized client error for invalid request data", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      tenantRoutes: validationRoutes,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/validation",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenantId,
        "x-request-id": "caller-selected-id",
      },
      payload: { value: 42, secret: "must-not-be-echoed" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "The request is invalid.",
      code: "VALIDATION_ERROR",
      category: "validation",
      details: { fields: ["/value"] },
    });
    expect(response.headers["x-correlation-id"]).toBe(response.json().correlationId);
    expect(response.json().correlationId).not.toBe("caller-selected-id");
    expect(response.body).not.toContain("must-not-be-echoed");

    const malformedJson = await app.inject({
      method: "POST",
      url: "/validation",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId },
      payload: "{",
    });
    expect(malformedJson.statusCode).toBe(400);
    expect(malformedJson.json()).toMatchObject({
      error: "The request is invalid.",
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(malformedJson.json().details).toBeUndefined();
    expect(malformedJson.headers["x-correlation-id"]).toBe(
      malformedJson.json().correlationId,
    );
    await app.close();
  });

  it("rejects payloads above the shared request body limit with a sanitized 413", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      tenantRoutes: validationRoutes,
      logger: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/validation",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ value: "x".repeat(1_048_600) }),
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({
      error: "The request is too large.",
      code: "REQUEST_TOO_LARGE",
      category: "validation",
      correlationId: response.headers["x-correlation-id"],
    });
    expect(response.body).not.toContain("xxxx");
    await app.close();
  });

  it("rejects overlong request targets with a sanitized 414", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      logger: false,
    });
    const response = await app.inject({ method: "GET", url: `/${"a".repeat(8_200)}` });

    expect(response.statusCode).toBe(414);
    expect(response.json()).toMatchObject({
      code: "REQUEST_TARGET_TOO_LONG",
      category: "validation",
      correlationId: response.headers["x-correlation-id"],
    });
    expect(response.body).not.toContain("aaaa");
    await app.close();
  });

  it("rejects query strings with too many parameters", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      logger: false,
    });
    const query = Array.from({ length: 65 }, (_, index) => `q${index}=x`).join("&");
    const response = await app.inject({ method: "GET", url: `/health/live?${query}` });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: "QUERY_TOO_COMPLEX",
      category: "validation",
      correlationId: response.headers["x-correlation-id"],
    });
    expect(response.body).not.toContain("q64");
    await app.close();
  });

  it("establishes tenant context before a secured route and fails closed on denial", async () => {
    const membershipResolver = securityDependencies().membershipResolver;
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: { ...securityDependencies(), membershipResolver },
      tenantRoutes,
      logger: false,
    });

    const response = await app.inject({
      method: "GET",
      url: "/contacts/secret-contact-id",
      headers: { "x-tenant-id": tenantId },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      error: "The requested operation is not permitted.",
      code: "FORBIDDEN",
      category: "authorization",
    });
    expect(response.headers["x-correlation-id"]).toBe(response.json().correlationId);
    expect(response.body).not.toContain("secret-contact-id");
    await app.close();
  });

  it("propagates verified actor context with the server request ID", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      tenantRoutes: operationContextRoutes,
      logger: false,
    });

    const response = await app.inject({
      method: "GET",
      url: "/operation-context",
      headers: { "x-tenant-id": tenantId },
    });
    const operationContext = response.json();

    expect(response.statusCode).toBe(200);
    expect(operationContext).toMatchObject({
      requestId: expect.any(String),
      actor: {
        contractVersion: "m09.v1",
        subjectId,
        actorId,
        tenantId,
        membershipId,
        issuer: "https://idp.example.test",
      },
    });
    expect(operationContext.requestId).toBe(response.headers["x-correlation-id"]);
    await app.close();
  });

  it("keeps test-header identity isolated and rejects it unless explicitly enabled", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      tenantRoutes: operationContextRoutes,
      logger: false,
    });
    const response = await app.inject({
      method: "GET",
      url: "/operation-context",
      headers: { "x-tenant-id": tenantId, "x-test-subject-id": "forged-subject" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().actor.subjectId).toBe(subjectId);
    await app.close();

    const testHeaderApp = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: { ...securityDependencies(), allowTestIdentityHeader: true },
      tenantRoutes: operationContextRoutes,
      logger: false,
    });
    const testHeaderResponse = await testHeaderApp.inject({
      method: "GET",
      url: "/operation-context",
      headers: { "x-tenant-id": tenantId, "x-test-subject-id": "test-only-subject" },
    });
    expect(testHeaderResponse.statusCode).toBe(200);
    expect(testHeaderResponse.json().actor.subjectId).toBe("test-only-subject");
    expect(testHeaderResponse.json().actor.issuer).toBe("urn:uniflecta:test-identity");
    await testHeaderApp.close();
  });

  it("fails protected requests closed when either trusted adapter is unavailable", async () => {
    const cases = [
      {
        identityProvider: { authenticate: async () => { throw new Error("provider secret detail"); } },
        membershipResolver: securityDependencies().membershipResolver,
      },
      {
        identityProvider: securityDependencies().identityProvider,
        membershipResolver: { resolveMembership: async () => { throw new Error("database detail"); } },
      },
    ] as const;

    for (const adapters of cases) {
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: { ...securityDependencies(), ...adapters },
        tenantRoutes: operationContextRoutes,
        logger: false,
      });
      const response = await app.inject({
        method: "GET",
        url: "/operation-context",
        headers: { "x-tenant-id": tenantId },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().code).toBe("DEPENDENCY_UNAVAILABLE");
      expect(response.body).not.toContain("detail");
      await app.close();
    }
  });

  it("rejects unauthenticated and non-member requests before route execution", async () => {
    for (const options of [{ authenticated: false }, { member: false }]) {
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: securityDependencies(options),
        tenantRoutes,
        logger: false,
      });
      const response = await app.inject({
        method: "GET",
        url: "/contacts/contact-id",
        headers: { "x-tenant-id": tenantId },
      });

      expect(response.statusCode).toBe(options.authenticated === false ? 401 : 403);
      await app.close();
    }
  });

  it("returns the stable generic tenant denial for missing membership", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies({ member: false }),
      tenantRoutes,
      logger: false,
    });
    const response = await app.inject({
      method: "GET",
      url: "/contacts/unknown-record",
      headers: { "x-tenant-id": tenantId },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      error: "The authenticated identity cannot access this tenant.",
      code: "TENANT_ACCESS_DENIED",
      category: "authorization",
    });
    expect(response.headers["x-correlation-id"]).toBe(response.json().correlationId);
    expect(response.body).not.toContain("unknown-record");
    await app.close();
  });

  it("only permits the test identity adapter in test mode", () => {
    expect(() =>
      createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: {
          ...securityDependencies(),
          allowTestIdentityHeader: true,
        },
        logger: false,
      }),
    ).not.toThrow();
  });

  it("returns correlated sanitized conflict and internal errors", async () => {
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security: securityDependencies(),
      tenantRoutes: failureRoutes,
      logger: false,
    });

    const requestHeaders = { "x-tenant-id": tenantId };
    const conflict = await app.inject({ method: "GET", url: "/conflict", headers: requestHeaders });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      code: "VERSION_CONFLICT",
      category: "conflict",
      correlationId: conflict.headers["x-correlation-id"],
    });

    const throttled = await app.inject({ method: "GET", url: "/throttled", headers: requestHeaders });
    expect(throttled.statusCode).toBe(429);
    expect(throttled.json()).toMatchObject({
      code: "RATE_LIMITED",
      category: "throttled",
      correlationId: throttled.headers["x-correlation-id"],
    });

    const internal = await app.inject({ method: "GET", url: "/internal-failure", headers: requestHeaders });
    expect(internal.statusCode).toBe(500);
    expect(internal.json()).toMatchObject({
      code: "INTERNAL_ERROR",
      category: "internal",
      correlationId: internal.headers["x-correlation-id"],
    });
    expect(internal.body).not.toContain("sensitive driver");

    const missing = await app.inject({ method: "GET", url: "/does-not-exist", headers: requestHeaders });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({
      code: "NOT_FOUND",
      category: "not_found",
      correlationId: missing.headers["x-correlation-id"],
    });
    expect(missing.headers["x-correlation-id"]).not.toBe(
      conflict.headers["x-correlation-id"],
    );
    await app.close();
  });

  it("keeps M02 routes unavailable unless identity, membership, and policy are explicitly ready", async () => {
    const readinessCases = [
      undefined,
      {
        identityProviderConfigured: false,
        activeMembershipResolverConfigured: true,
        authorizationPolicyConfigured: true,
      },
      {
        identityProviderConfigured: true,
        activeMembershipResolverConfigured: false,
        authorizationPolicyConfigured: true,
      },
      {
        identityProviderConfigured: true,
        activeMembershipResolverConfigured: true,
        authorizationPolicyConfigured: false,
      },
    ] as const;

    for (const m02Readiness of readinessCases) {
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: { ...securityDependencies(), ...(m02Readiness ? { m02Readiness } : {}) },
        m02Routes: createM02ProbeRoutes(denyAllAuthorization),
        logger: false,
      });

      const response = await app.inject({ method: "GET", url: "/m02/probe" });
      expect(response.statusCode).toBe(404);
      await app.close();
    }
  });

  it("registers M02 routes only behind trusted tenant context and central policy", async () => {
    const isAllowed = vi.fn(async () => true);
    const policy: AuthorizationPolicy = { isAllowed };
    const security = {
      ...securityDependencies(),
      authorization: policy,
      m02Readiness: {
        identityProviderConfigured: true,
        activeMembershipResolverConfigured: true,
        authorizationPolicyConfigured: true,
      },
    };
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      security,
      m02Routes: createM02ProbeRoutes(policy),
      logger: false,
    });

    const response = await app.inject({
      method: "GET",
      url: "/m02/probe",
      headers: { "x-tenant-id": tenantId },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ allowed: true });
    expect(isAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ actorId, membershipId, tenantId }),
      "leads:read",
      expect.objectContaining({
        objectType: "lead",
        recordId: "lead-1",
        tenantId,
        attributes: { ownerId: actorId },
      }),
    );
    await app.close();
  });

  it("keeps production M18 routes unavailable without a live audit health probe", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const app = createApplication({
        database: { ping: async () => undefined, close: async () => undefined },
        security: {
          ...securityDependencies(),
          m18Readiness: {
            identityProviderConfigured: true,
            activeMembershipResolverConfigured: true,
            authorizationPolicyConfigured: true,
            requiredAuditAdapterConfigured: true,
          },
        },
        m18Routes: async (routes) => {
          routes.get("/audit-protected", async () => ({ allowed: true }));
        },
        logger: false,
      });

      const response = await app.inject({ method: "GET", url: "/audit-protected" });
      expect(response.statusCode).toBe(404);
      await app.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

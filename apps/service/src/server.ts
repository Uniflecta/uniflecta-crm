import Fastify, {
  type FastifyInstance,
  type FastifyPluginAsync,
} from "fastify";
import { randomUUID } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyRateLimitStoreCtor } from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import {
  Type,
  TypeBoxValidatorCompiler,
} from "@fastify/type-provider-typebox";
import type { ServiceDatabase } from "./persistence/database.js";
import {
  checkAuthorizationPolicyHealth,
  type AuthorizationPolicy,
} from "./security/authorization.js";
import { denyAllAuthorization } from "./security/authorization.js";
import {
  DatabaseTenantMembershipResolver,
  resolveActorContext,
  type IdentityProvider,
  type TenantMembershipResolver,
} from "./security/tenant-context.js";
import { OidcIdentityProvider } from "./security/oidc-identity-provider.js";
import { createOperationContext } from "./security/operation-context.js";
import { registerApplicationDrain, runHealthChecks } from "./runtime-lifecycle.js";
import {
  mapPublicApiError,
  publicValidationFields,
} from "./api-errors.js";

export interface ServerSecurityDependencies {
  readonly identityProvider: IdentityProvider;
  readonly membershipResolver: TenantMembershipResolver;
  readonly authorization: AuthorizationPolicy;
  readonly m01Readiness?: {
    readonly identityProviderConfigured: boolean;
    readonly activeMembershipResolverConfigured: boolean;
    readonly authorizationPolicyConfigured: boolean;
  };
  /**
   * Explicit composition-root assertion. M02 routes remain absent unless all
   * production M09 adapter classes are actually configured; object presence
   * alone is not evidence because deny-all placeholders are valid objects.
   */
  readonly m02Readiness?: {
    readonly identityProviderConfigured: boolean;
    readonly activeMembershipResolverConfigured: boolean;
    readonly authorizationPolicyConfigured: boolean;
  };
  /** Production readiness assertion; M18 routes are absent unless all M09/M15 adapters are ready. */
  readonly m18Readiness?: {
    readonly identityProviderConfigured: boolean;
    readonly activeMembershipResolverConfigured: boolean;
    readonly authorizationPolicyConfigured: boolean;
    readonly requiredAuditAdapterConfigured: boolean;
    readonly checkRequiredAuditAdapterHealth?: (signal?: AbortSignal) => Promise<void>;
  };
  readonly allowTestIdentityHeader?: boolean;
  /** Exact trusted proxy addresses/CIDRs. Empty means forwarded headers are ignored. */
  readonly trustedProxyRanges?: readonly string[];
  readonly browserSignInEnabled?: boolean;
}

export interface ApplicationOptions {
  readonly database: Pick<ServiceDatabase, "ping" | "close">;
  /** Required external resources are closed with the database during shutdown. */
  readonly resources?: readonly { close(): Promise<void> }[];
  readonly healthCheckTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly security: ServerSecurityDependencies;
  readonly tenantRoutes?: FastifyPluginAsync;
  readonly m01Routes?: FastifyPluginAsync;
  readonly m02Routes?: FastifyPluginAsync;
  readonly m18Routes?: FastifyPluginAsync;
  readonly logger?: boolean;
  readonly rateLimit?: {
    readonly ipMax?: number;
    readonly actorMax?: number;
    readonly timeWindowMs?: number;
    readonly store?: FastifyRateLimitStoreCtor;
  };
  readonly browserAuthRoutes?: FastifyPluginAsync;
  readonly browserSignInEnabled?: boolean;
  /** Require live identity and active-membership adapter probes for readiness. */
  readonly trustedResolutionRequired?: boolean;
}

const liveResponse = Type.Object({ status: Type.Literal("ok") });
const readinessResponse = Type.Object({
  status: Type.Union([Type.Literal("ready"), Type.Literal("not_ready")]),
});
export function createApplication(options: ApplicationOptions): FastifyInstance {
  const healthCheckTimeoutMs = options.healthCheckTimeoutMs ?? 2_000;
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000;
  let isDraining = false;
  const rateLimitPolicy = {
    ipMax: options.rateLimit?.ipMax ?? 120,
    actorMax: options.rateLimit?.actorMax ?? 60,
    timeWindowMs: options.rateLimit?.timeWindowMs ?? 60_000,
  };
  const app = Fastify({
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    trustProxy: options.security.trustedProxyRanges?.length
      ? [...options.security.trustedProxyRanges]
      : false,
    http: { maxHeaderSize: 16_384 },
    bodyLimit: 1_048_576,
    routerOptions: { maxParamLength: 256 },
    requestTimeout: 30_000,
    logger: options.logger ?? {
      redact: [
        "req.headers.authorization",
        "req.headers.cookie",
        'req.headers["x-api-key"]',
        'req.headers["x-auth-token"]',
      ],
    },
  }).setValidatorCompiler(TypeBoxValidatorCompiler);

  void app.register(rateLimit, {
    global: false,
    ...(options.rateLimit?.store ? { store: options.rateLimit.store } : {}),
  });

  type RateLimitCheck = (request: unknown) => Promise<{
    isAllowed: boolean;
    isExceeded?: boolean;
    ttlInSeconds?: number;
  }>;
  let ipRateLimit: RateLimitCheck | undefined;
  let actorRateLimit: RateLimitCheck | undefined;
  let protectedRoutesRegistered = false;
  let requiredAuditHealthCheck: ((signal: AbortSignal) => Promise<void>) | undefined;
  app.addHook("onReady", async () => {
    ipRateLimit = app.createRateLimit({
      max: rateLimitPolicy.ipMax,
      timeWindow: rateLimitPolicy.timeWindowMs,
    }) as unknown as RateLimitCheck;
    actorRateLimit = app.createRateLimit({
      max: rateLimitPolicy.actorMax,
      timeWindow: rateLimitPolicy.timeWindowMs,
      keyGenerator: (request) => {
        const actor = request.actorContext;
        // This limiter runs only after M09 has resolved a verified actor and tenant.
        return actor ? `actor:${actor.tenantId}:${actor.actorId}` : "actor:unresolved";
      },
    }) as unknown as RateLimitCheck;

    if (protectedRoutesRegistered && process.env.NODE_ENV !== "test") {
      const { identityProvider, membershipResolver, authorization } = options.security;
      if (!identityProvider.checkHealth || !membershipResolver.checkHealth) {
        throw new Error("Protected route security dependencies are unavailable.");
      }
      const securityReady = await runHealthChecks([
        (signal) => identityProvider.checkHealth!(signal),
        (signal) => membershipResolver.checkHealth!(signal),
        (signal) => checkAuthorizationPolicyHealth(authorization, signal),
        ...(requiredAuditHealthCheck ? [requiredAuditHealthCheck] : []),
      ], healthCheckTimeoutMs);
      if (!securityReady) {
        throw new Error("Protected route security dependencies are unavailable.");
      }
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    const requestPath = (request.raw.url ?? "").split("?", 1)[0];
    const liveProbe = requestPath === "/health/live";
    const readyProbe = requestPath === "/health/ready";
    if (isDraining && !liveProbe && !readyProbe) {
      return reply.status(503).send({
        error: "The service is shutting down.",
        code: "SERVICE_DRAINING",
        category: "dependency_failure",
        correlationId: request.id,
      });
    }
    // Health probes must remain reachable when the limiter is saturated or
    // unavailable; the endpoints expose only fixed, non-sensitive statuses.
    if ((request.raw.url?.length ?? 0) > 8_192) {
      return reply.status(414).send({
        error: "The request target is too long.",
        code: "REQUEST_TARGET_TOO_LONG",
        category: "validation",
        correlationId: request.id,
      });
    }
    const queryStart = request.raw.url?.indexOf("?") ?? -1;
    if (
      queryStart >= 0 &&
      request.raw.url!.slice(queryStart + 1).split("&").length > 64
    ) {
      return reply.status(400).send({
        error: "The request query is too complex.",
        code: "QUERY_TOO_COMPLEX",
        category: "validation",
        correlationId: request.id,
      });
    }
    if (!liveProbe && !readyProbe) {
      if (!ipRateLimit) {
        return sendRateLimitUnavailable(reply, request.id);
      }
      try {
        const result = await ipRateLimit(request as unknown);
        if (!result.isAllowed && result.isExceeded) {
          return sendRateLimited(reply, result.ttlInSeconds ?? 1, request.id);
        }
      } catch {
        return sendRateLimitUnavailable(reply, request.id);
      }
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-correlation-id", request.id);
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
    reply.header("content-security-policy", "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests");
    reply.header("cache-control", "no-store");
    return payload;
  });
  app.addHook("onResponse", (request, reply, done) => {
    request.log.info(
      { correlationId: request.id, statusCode: reply.statusCode },
      "Request completed",
    );
    done();
  });

  void app.register(swagger, {
    openapi: {
      info: {
        title: "Uniflecta CRM API",
        version: "1.0.0",
        description:
          "Runtime-generated contract. Business API operations use the /api/v1 path prefix; operational health endpoints are unversioned.",
      },
      servers: [{ url: "/", description: "Current service origin" }],
      tags: [{ name: "health", description: "Service health operations" }],
    },
    transform: ({ schema, url }) => {
      const live = url.endsWith("/health/live");
      const ready = url.endsWith("/health/ready");
      const m01 = /^\/api\/v1\/(?:contacts|accounts)(?:\/|$)/u.test(url);
      const m02 = /^\/api\/v1\/leads(?:\/|$)/u.test(url);
      if (!live && !ready && !m01 && !m02) {
        // Do not publish arbitrary internal/plugin routes without explicit
        // public-contract and security review.
        return { schema: { ...schema, hide: true }, url };
      }

      return {
        schema: {
          ...schema,
          ...(!m01 && !m02 ? {
            tags: ["health"],
            operationId: live ? "getHealthLive" : "getHealthReady",
          } : {}),
        },
        url,
      };
    },
  });

  app.decorateRequest("actorContext", null);
  app.decorateRequest("operationContext", null);

  if (options.security.allowTestIdentityHeader) {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("Test identity headers can only be enabled in test mode.");
    }
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof RateLimitError) {
      if (error.statusCode === 429) {
        reply.header("retry-after", String(Math.max(1, error.retryAfterSeconds)));
        return reply.status(429).send({
          error: "Too many requests.",
          code: "RATE_LIMITED",
          category: "throttled",
          correlationId: request.id,
        });
      }
      return reply.status(503).send({
        error: "Request protection is temporarily unavailable.",
        code: "RATE_LIMIT_UNAVAILABLE",
        category: "dependency_failure",
        correlationId: request.id,
      });
    }

    if (isPayloadTooLargeError(error)) {
      return reply.status(413).send({
        error: "The request is too large.",
        code: "REQUEST_TOO_LARGE",
        category: "validation",
        correlationId: request.id,
      });
    }

    if (isRequestValidationError(error)) {
      const fields = publicValidationFields(error);
      return reply.status(400).send({
        error: "The request is invalid.",
        code: "VALIDATION_ERROR",
        category: "validation",
        ...(fields.length > 0 ? { details: { fields } } : {}),
        correlationId: request.id,
      });
    }

    const mappedError = mapPublicApiError(error);
    if (mappedError) {
      return reply.status(mappedError.statusCode).send({
        ...mappedError.body,
        correlationId: request.id,
      });
    }

    app.log.error(
      {
        errorName: error instanceof Error ? error.name : "UnknownError",
        correlationId: request.id,
      },
      "Unhandled request error",
    );
    return reply.status(500).send({
      error: "The request could not be completed.",
      code: "INTERNAL_ERROR",
      category: "internal",
      correlationId: request.id,
    });
  });

  app.addHook("onClose", async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const closures = Promise.allSettled([
      Promise.resolve().then(() => options.database.close()),
      ...(options.resources ?? []).map((resource) =>
        Promise.resolve().then(() => resource.close()),
      ),
    ]);
    const deadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), shutdownTimeoutMs);
    });
    const closeResults = await Promise.race([closures, deadline]);
    if (timer !== undefined) clearTimeout(timer);
    if (
      closeResults === "timeout" ||
      closeResults.some((result) => result.status === "rejected")
    ) {
      app.log.error("One or more service resources failed to close cleanly.");
      throw new Error("Service resource cleanup failed.");
    }
  });

  registerApplicationDrain(app, () => {
    isDraining = true;
  });

  if (options.browserAuthRoutes) {
    app.register(async (auth) => {
      auth.addHook("onRequest", async (request, reply) => {
        if (options.browserSignInEnabled !== true) {
          return reply.status(503).send({
            error: "Interactive sign-in is unavailable.",
            code: "AUTH_UNAVAILABLE",
          });
        }
        if ((request.headers.cookie?.length ?? 0) > 8_192) {
          return reply.status(400).send({ error: "The request is invalid.", code: "AUTH_REQUEST_INVALID" });
        }
      });
      await auth.register(options.browserAuthRoutes!);
    });
  }

  app.register(async (api) => {
    api.get(
      "/health/live",
      {
        schema: {
          tags: ["health"],
          operationId: "getHealthLive",
          summary: "Check whether the service process is alive",
          description:
            "Unauthenticated liveness probe; no application data is returned.",
          response: { 200: liveResponse },
        },
      },
      async () => ({ status: "ok" as const }),
    );

    api.get(
      "/health/ready",
      {
        schema: {
          tags: ["health"],
          operationId: "getHealthReady",
          summary: "Check whether the service is ready",
          description:
            "Unauthenticated readiness probe; database errors are not exposed.",
          response: {
            200: readinessResponse,
            503: readinessResponse,
          },
        },
      },
      async (_request, reply) => {
        if (isDraining) return reply.status(503).send({ status: "not_ready" as const });
        const checks = [
          (_signal: AbortSignal) => options.database.ping(),
        ];
        const securityReadinessRequired = options.trustedResolutionRequired === true ||
          (protectedRoutesRegistered && process.env.NODE_ENV !== "test");
        if (securityReadinessRequired) {
          const { identityProvider, membershipResolver } = options.security;
          if (!identityProvider.checkHealth || !membershipResolver.checkHealth) {
            return reply.status(503).send({ status: "not_ready" as const });
          }
          checks.push(
            (signal: AbortSignal) => identityProvider.checkHealth!(signal),
            (signal: AbortSignal) => membershipResolver.checkHealth!(signal),
            (signal: AbortSignal) => checkAuthorizationPolicyHealth(options.security.authorization, signal),
            ...(requiredAuditHealthCheck ? [requiredAuditHealthCheck] : []),
          );
        }
        const ready = await runHealthChecks(checks, healthCheckTimeoutMs);
        return ready
          ? reply.status(200).send({ status: "ready" as const })
          : reply.status(503).send({ status: "not_ready" as const });
      },
    );

    const registerTenantRoutes = (routes: FastifyPluginAsync) => {
      protectedRoutesRegistered = true;
      api.register(async (secured) => {
        secured.addHook("preHandler", async (request) => {
          request.actorContext = await resolveActorContext(
            request,
            options.security.allowTestIdentityHeader
              ? {
                  async authenticate(testRequest) {
                    const subject = testRequest.headers["x-test-subject-id"];
                    if (typeof subject !== "string") return null;
                    return {
                      contractVersion: "m09.v1",
                      issuer: "urn:uniflecta:test-identity",
                      subjectId: subject,
                    };
                  },
                }
              : options.security.identityProvider,
            options.security.membershipResolver,
          );
          request.operationContext = createOperationContext(
            request.id,
            request.actorContext,
          );

          if (!actorRateLimit || !request.actorContext) {
            throw rateLimitDependencyFailure();
          }
          try {
            const result = await actorRateLimit(request as unknown);
            if (!result.isAllowed && result.isExceeded) {
              throw rateLimitExceeded(result.ttlInSeconds ?? 1);
            }
          } catch (error) {
            if (isRateLimitError(error)) throw error;
            throw rateLimitDependencyFailure();
          }
        });
        await secured.register(routes);
      });
    };

    if (options.tenantRoutes) {
      if (process.env.NODE_ENV !== "test") {
        throw new Error("Generic tenant routes are available only as a test seam; production routes require an explicitly gated module plugin.");
      }
      registerTenantRoutes(options.tenantRoutes);
    }

    const m01Readiness = options.security.m01Readiness;
    if (
      options.m01Routes &&
      m01Readiness?.identityProviderConfigured === true &&
      m01Readiness.activeMembershipResolverConfigured === true &&
      m01Readiness.authorizationPolicyConfigured === true &&
      canRegisterProtectedRoutes(options.security)
    ) {
      registerTenantRoutes(options.m01Routes);
    }

    const m02Readiness = options.security.m02Readiness;
    if (
      options.m02Routes &&
      m02Readiness?.identityProviderConfigured === true &&
      m02Readiness.activeMembershipResolverConfigured === true &&
      m02Readiness.authorizationPolicyConfigured === true &&
      canRegisterProtectedRoutes(options.security)
    ) {
      registerTenantRoutes(options.m02Routes);
    }

    const m18Readiness = options.security.m18Readiness;
    if (
      options.m18Routes &&
      m18Readiness?.identityProviderConfigured === true &&
      m18Readiness.activeMembershipResolverConfigured === true &&
      m18Readiness.authorizationPolicyConfigured === true &&
      m18Readiness.requiredAuditAdapterConfigured === true &&
      (process.env.NODE_ENV === "test" || typeof m18Readiness.checkRequiredAuditAdapterHealth === "function") &&
      canRegisterProtectedRoutes(options.security)
    ) {
      if (m18Readiness.checkRequiredAuditAdapterHealth) {
        requiredAuditHealthCheck = (signal) => m18Readiness.checkRequiredAuditAdapterHealth!(signal);
      }
      registerTenantRoutes(options.m18Routes);
    }

    api.setNotFoundHandler((request, reply) =>
      reply.status(404).send({
        error: "The requested resource was not found.",
        code: "NOT_FOUND",
        category: "not_found",
        correlationId: request.id,
      }),
    );

    api.get(
      "/openapi.json",
      { schema: { hide: true } },
      async () => app.swagger(),
    );
  });

  return app;
}

function canRegisterProtectedRoutes(security: ServerSecurityDependencies): boolean {
  if (process.env.NODE_ENV === "test") return true;
  return security.allowTestIdentityHeader !== true &&
    security.identityProvider instanceof OidcIdentityProvider &&
    security.membershipResolver instanceof DatabaseTenantMembershipResolver &&
    security.authorization !== denyAllAuthorization &&
    typeof security.authorization.checkHealth === "function";
}

function isRequestValidationError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as Record<string, unknown>;
  if (
    candidate.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
    candidate.code === "FST_ERR_CTP_EMPTY_JSON_BODY"
  ) {
    return true;
  }
  return (
    candidate.statusCode === 400 &&
    Array.isArray(candidate.validation) &&
    ["body", "params", "querystring", "headers"].includes(
      String(candidate.validationContext),
    )
  );
}

function isPayloadTooLargeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as Record<string, unknown>;
  return candidate.code === "FST_ERR_CTP_BODY_TOO_LARGE" || candidate.statusCode === 413;
}

interface SecurityReply {
  header(name: string, value: string): unknown;
  status(code: number): { send(body: unknown): unknown };
}

function sendRateLimited(reply: SecurityReply, retryAfterSeconds: number, correlationId: string) {
  reply.header("retry-after", String(Math.max(1, retryAfterSeconds)));
  return reply.status(429).send({
    error: "Too many requests.",
    code: "RATE_LIMITED",
    category: "throttled",
    correlationId,
  });
}

function sendRateLimitUnavailable(reply: SecurityReply, correlationId: string) {
  return reply.status(503).send({
    error: "Request protection is temporarily unavailable.",
    code: "RATE_LIMIT_UNAVAILABLE",
    category: "dependency_failure",
    correlationId,
  });
}

class RateLimitError extends Error {
  constructor(readonly statusCode: 429 | 503, readonly retryAfterSeconds = 1) {
    super("Request rate limit outcome.");
  }
}

function rateLimitExceeded(retryAfterSeconds: number): RateLimitError {
  return new RateLimitError(429, retryAfterSeconds);
}

function rateLimitDependencyFailure(): RateLimitError {
  return new RateLimitError(503);
}

function isRateLimitError(error: unknown): error is RateLimitError {
  return error instanceof RateLimitError;
}

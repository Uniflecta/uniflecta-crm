import Fastify, {
  type FastifyInstance,
  type FastifyPluginAsync,
} from "fastify";
import { randomUUID } from "node:crypto";
import swagger from "@fastify/swagger";
import {
  Type,
  TypeBoxValidatorCompiler,
} from "@fastify/type-provider-typebox";
import type { ServiceDatabase } from "./persistence/database.js";
import type { AuthorizationPolicy } from "./security/authorization.js";
import {
  resolveActorContext,
  type IdentityProvider,
  type TenantMembershipResolver,
} from "./security/tenant-context.js";
import { createOperationContext } from "./security/operation-context.js";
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
  };
  readonly allowTestIdentityHeader?: boolean;
}

export interface ApplicationOptions {
  readonly database: Pick<ServiceDatabase, "ping" | "close">;
  readonly security: ServerSecurityDependencies;
  readonly tenantRoutes?: FastifyPluginAsync;
  readonly m01Routes?: FastifyPluginAsync;
  readonly m02Routes?: FastifyPluginAsync;
  readonly m18Routes?: FastifyPluginAsync;
  readonly logger?: boolean;
}

const liveResponse = Type.Object({ status: Type.Literal("ok") });
const readinessResponse = Type.Object({
  status: Type.Union([Type.Literal("ready"), Type.Literal("not_ready")]),
});
export function createApplication(options: ApplicationOptions): FastifyInstance {
  const app = Fastify({
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    logger: options.logger ?? {
      redact: [
        "req.headers.authorization",
        "req.headers.cookie",
        'req.headers["x-api-key"]',
        'req.headers["x-auth-token"]',
      ],
    },
  }).setValidatorCompiler(TypeBoxValidatorCompiler);

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-correlation-id", request.id);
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
    await options.database.close();
  });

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
        try {
          await options.database.ping();
          return reply.status(200).send({ status: "ready" as const });
        } catch {
          return reply.status(503).send({ status: "not_ready" as const });
        }
      },
    );

    const registerTenantRoutes = (routes: FastifyPluginAsync) => {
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
        });
        await secured.register(routes);
      });
    };

    if (options.tenantRoutes) {
      registerTenantRoutes(options.tenantRoutes);
    }

    const m01Readiness = options.security.m01Readiness;
    if (
      options.m01Routes &&
      m01Readiness?.identityProviderConfigured === true &&
      m01Readiness.activeMembershipResolverConfigured === true &&
      m01Readiness.authorizationPolicyConfigured === true
    ) {
      registerTenantRoutes(options.m01Routes);
    }

    const m02Readiness = options.security.m02Readiness;
    if (
      options.m02Routes &&
      m02Readiness?.identityProviderConfigured === true &&
      m02Readiness.activeMembershipResolverConfigured === true &&
      m02Readiness.authorizationPolicyConfigured === true
    ) {
      registerTenantRoutes(options.m02Routes);
    }

    const m18Readiness = options.security.m18Readiness;
    if (
      options.m18Routes &&
      m18Readiness?.identityProviderConfigured === true &&
      m18Readiness.activeMembershipResolverConfigured === true &&
      m18Readiness.authorizationPolicyConfigured === true &&
      m18Readiness.requiredAuditAdapterConfigured === true
    ) {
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

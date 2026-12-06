import Fastify, {
  type FastifyInstance,
  type FastifyPluginAsync,
} from "fastify";
import swagger from "@fastify/swagger";
import {
  Type,
  TypeBoxValidatorCompiler,
} from "@fastify/type-provider-typebox";
import type { ServiceDatabase } from "./persistence/database.js";
import {
  AuthorizationDeniedError,
  type AuthorizationPolicy,
} from "./security/authorization.js";
import { M09SecurityError } from "./security/contracts.js";
import {
  RequestContextError,
  resolveActorContext,
  type IdentityProvider,
  type TenantMembershipResolver,
} from "./security/tenant-context.js";
import { createOperationContext } from "./security/operation-context.js";

export interface ServerSecurityDependencies {
  readonly identityProvider: IdentityProvider;
  readonly membershipResolver: TenantMembershipResolver;
  readonly authorization: AuthorizationPolicy;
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
  readonly allowTestIdentityHeader?: boolean;
}

export interface ApplicationOptions {
  readonly database: Pick<ServiceDatabase, "ping" | "close">;
  readonly security: ServerSecurityDependencies;
  readonly tenantRoutes?: FastifyPluginAsync;
  readonly m02Routes?: FastifyPluginAsync;
  readonly logger?: boolean;
}

const liveResponse = Type.Object({ status: Type.Literal("ok") });
const readinessResponse = Type.Object({
  status: Type.Union([Type.Literal("ready"), Type.Literal("not_ready")]),
});
export function createApplication(options: ApplicationOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? {
      redact: [
        "req.headers.authorization",
        "req.headers.cookie",
        'req.headers["x-api-key"]',
        'req.headers["x-auth-token"]',
      ],
    },
  }).setValidatorCompiler(TypeBoxValidatorCompiler);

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
      if (!live && !ready) {
        // Do not publish arbitrary internal/plugin routes without explicit
        // public-contract and security review.
        return { schema: { ...schema, hide: true }, url };
      }

      return {
        schema: {
          ...schema,
          tags: ["health"],
          operationId: live ? "getHealthLive" : "getHealthReady",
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
      return reply.status(400).send({
        error: "The request is invalid.",
        code: "VALIDATION_ERROR",
      });
    }

    if (error instanceof RequestContextError) {
      return reply.status(error.statusCode).send({
        error: error.message,
        code: error.code,
      });
    }

    if (error instanceof AuthorizationDeniedError) {
      return reply.status(403).send({
        error: "The requested operation is not permitted.",
        code: error.code,
      });
    }

    if (error instanceof M09SecurityError) {
      return reply.status(error.statusCode).send(error.publicError);
    }

    app.log.error(
      {
        errorName: error instanceof Error ? error.name : "UnknownError",
        requestId: request.id,
      },
      "Unhandled request error",
    );
    return reply.status(500).send({
      error: "The request could not be completed.",
      code: "INTERNAL_ERROR",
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

    const m02Readiness = options.security.m02Readiness;
    if (
      options.m02Routes &&
      m02Readiness?.identityProviderConfigured === true &&
      m02Readiness.activeMembershipResolverConfigured === true &&
      m02Readiness.authorizationPolicyConfigured === true
    ) {
      registerTenantRoutes(options.m02Routes);
    }

    api.setNotFoundHandler((_request, reply) =>
      reply.status(404).send({
        error: "The requested resource was not found.",
        code: "NOT_FOUND",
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

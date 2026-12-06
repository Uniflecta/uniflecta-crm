import Fastify, {
  type FastifyInstance,
  type FastifyPluginAsync,
} from "fastify";
import {
  Type,
  TypeBoxValidatorCompiler,
} from "@fastify/type-provider-typebox";
import type { ServiceDatabase } from "./persistence/database.js";
import {
  AuthorizationDeniedError,
  type AuthorizationPolicy,
} from "./security/authorization.js";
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
  readonly allowTestIdentityHeader?: boolean;
}

export interface ApplicationOptions {
  readonly database: Pick<ServiceDatabase, "ping" | "close">;
  readonly security: ServerSecurityDependencies;
  readonly tenantRoutes?: FastifyPluginAsync;
  readonly logger?: boolean;
}

const liveResponse = Type.Object({ status: Type.Literal("ok") });
const readinessResponse = Type.Object({
  status: Type.Union([Type.Literal("ready"), Type.Literal("not_ready")]),
});
export function createApplication(options: ApplicationOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? {
      redact: ["req.headers.authorization", "req.headers.cookie"],
    },
  }).setValidatorCompiler(TypeBoxValidatorCompiler);

  app.decorateRequest("actorContext", null);
  app.decorateRequest("operationContext", null);

  if (options.security.allowTestIdentityHeader) {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("Test identity headers can only be enabled in test mode.");
    }
  }

  app.setErrorHandler((error, request, reply) => {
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

  app.get(
    "/health/live",
    { schema: { response: { 200: liveResponse } } },
    async () => ({ status: "ok" as const }),
  );

  app.get(
    "/health/ready",
    {
      schema: {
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

  if (options.tenantRoutes) {
    app.register(async (secured) => {
      secured.addHook("preHandler", async (request) => {
        request.actorContext = await resolveActorContext(
          request,
          options.security.allowTestIdentityHeader
            ? {
                async authenticate(testRequest) {
                  const subject = testRequest.headers["x-test-subject-id"];
                  if (typeof subject !== "string") return null;
                  return { subjectId: subject };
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
      await secured.register(options.tenantRoutes!);
    });
  }

  app.setNotFoundHandler((_request, reply) =>
    reply.status(404).send({
      error: "The requested resource was not found.",
      code: "NOT_FOUND",
    }),
  );

  return app;
}

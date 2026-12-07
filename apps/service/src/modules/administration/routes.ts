import type { FastifyPluginAsync } from "fastify";
import { Type, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { PublicApiFailure, PublicApiErrorSchema } from "../../api-errors.js";
import {
  requireM18Authorization,
  type AuthorizationPolicy,
} from "../../security/authorization.js";
import type { ActorContext } from "../../security/tenant-context.js";
import {
  ADMINISTRATION_CONTRACT_VERSION,
  ADMINISTRATION_OPERATIONS,
  AdministrationReceiptSchema,
  ConfigurationPathSchema,
  ConfigurationReadHeadersSchema,
  ConfigurationReadQuerySchema,
  ConfigurationReadResponseSchema,
  ConfigurationWriteBodySchema,
  ConfigurationWriteHeadersSchema,
  GovernanceActionBodySchema,
  GovernanceActionParamsSchema,
  GovernanceHeadersSchema,
  OperationsCommandBodySchema,
  OperationsCommandParamsSchema,
  OrganizationCommandBodySchema,
  OrganizationCommandParamsSchema,
  type AdministrationAuditAdapter,
  type AdministrationAuditFacts,
  AdministrationAuditUnavailableError,
  type AdministrationReceipt,
  type ConfigurationReadResponse,
} from "./contracts.js";

const responses = {
  200: Type.Union([ConfigurationReadResponseSchema, AdministrationReceiptSchema]),
  202: AdministrationReceiptSchema,
  400: PublicApiErrorSchema,
  401: PublicApiErrorSchema,
  403: PublicApiErrorSchema,
  409: PublicApiErrorSchema,
  503: PublicApiErrorSchema,
};

export interface AdministrationCommandInput {
  readonly actor: ActorContext;
  readonly command: string;
  readonly targetId: string;
  readonly input: unknown;
  readonly idempotencyKey: string;
  readonly expectedVersion?: number;
}

export interface AdministrationGovernanceInput {
  readonly actor: ActorContext;
  readonly action: string;
  readonly candidateId: string;
  readonly input: unknown;
  readonly idempotencyKey: string;
  readonly expectedVersion: number;
}

/** Owner-facing operations are deliberately narrow and never receive tenant selectors. */
export interface AdministrationOperations {
  readConfiguration(input: {
    readonly actor: ActorContext;
    readonly namespace: string;
    readonly key: string;
    readonly revision?: string;
  }): Promise<ConfigurationReadResponse>;
  writeConfiguration(input: {
    readonly actor: ActorContext;
    readonly namespace: string;
    readonly key: string;
    readonly value: unknown;
    readonly expectedVersion: number;
    readonly idempotencyKey: string;
  }): Promise<AdministrationReceipt>;
  runOrganizationCommand(input: AdministrationCommandInput): Promise<AdministrationReceipt>;
  runGovernanceAction(input: AdministrationGovernanceInput): Promise<AdministrationReceipt>;
  runOperationalCommand(input: AdministrationCommandInput): Promise<AdministrationReceipt>;
}

export interface AdministrationRouteDependencies {
  readonly authorization: AuthorizationPolicy;
  readonly audit: AdministrationAuditAdapter;
  readonly operations: AdministrationOperations;
}

/**
 * Protected M18-03 contract harness. Application composition must additionally
 * gate registration on independently verified production readiness adapters.
 */
export function createAdministrationRoutes(
  dependencies: AdministrationRouteDependencies,
): FastifyPluginAsync {
  return async (app) => {
    const routes = app.withTypeProvider<TypeBoxTypeProvider>();
    const auditRun = <T>(
      actor: ActorContext,
      operationId: AdministrationAuditFacts["operationId"],
      requestId: string,
      operation: () => Promise<T>,
    ) => dependencies.audit.runWithEvidence({
        contractVersion: ADMINISTRATION_CONTRACT_VERSION,
        operationId,
        actorId: actor.actorId,
        tenantId: actor.tenantId,
        requestId,
        outcome: "success",
      }, operation).catch((error: unknown) => {
        if (error instanceof AdministrationAuditUnavailableError) {
          throw new PublicApiFailure(503, {
            error: "The request could not be completed.",
            code: "DEPENDENCY_UNAVAILABLE",
            category: "dependency_failure",
          });
        }
        throw error;
      });

    const requireActor = (actor: ActorContext | null): ActorContext => {
      if (!actor) {
        throw new PublicApiFailure(503, {
          error: "The request could not be completed.",
          code: "DEPENDENCY_UNAVAILABLE",
          category: "dependency_failure",
        });
      }
      return actor;
    };

    routes.get(
      "/api/v1/admin/configuration/:namespace/:key",
      {
        schema: {
          operationId: "readTenantAdministrationConfiguration",
          params: ConfigurationPathSchema,
          querystring: ConfigurationReadQuerySchema,
          headers: ConfigurationReadHeadersSchema,
          response: responses,
        },
      },
      async (request) => {
        const actor = requireActor(request.actorContext);
        await requireM18Authorization(
          actor,
          dependencies.authorization,
          ADMINISTRATION_OPERATIONS["configuration.read"].permission,
        );
        return auditRun(actor, "configuration.read", request.id, () =>
          dependencies.operations.readConfiguration({
            actor,
            namespace: request.params.namespace,
            key: request.params.key,
            ...(request.query.revision === undefined ? {} : { revision: request.query.revision }),
          }));
      },
    );

    routes.put(
      "/api/v1/admin/configuration/:namespace/:key",
      {
        schema: {
          operationId: "writeTenantAdministrationConfiguration",
          params: ConfigurationPathSchema,
          headers: ConfigurationWriteHeadersSchema,
          body: ConfigurationWriteBodySchema,
          response: responses,
        },
      },
      async (request) => {
        const actor = requireActor(request.actorContext);
        await requireM18Authorization(
          actor,
          dependencies.authorization,
          ADMINISTRATION_OPERATIONS["configuration.write"].permission,
        );
        const expectedVersion = parseVersion(request.headers["if-match"]);
        return auditRun(actor, "configuration.write", request.id, () =>
          dependencies.operations.writeConfiguration({
            actor,
            namespace: request.params.namespace,
            key: request.params.key,
            value: request.body.value,
            expectedVersion,
            idempotencyKey: request.headers["idempotency-key"],
          }));
      },
    );

    routes.post(
      "/api/v1/admin/organization/:command",
      {
        schema: {
          operationId: "runTenantOrganizationAdministrationCommand",
          params: OrganizationCommandParamsSchema,
          headers: ConfigurationWriteHeadersSchema,
          body: OrganizationCommandBodySchema,
          response: responses,
        },
      },
      async (request) => {
        const actor = requireActor(request.actorContext);
        await requireM18Authorization(
          actor,
          dependencies.authorization,
          ADMINISTRATION_OPERATIONS["organization.command"].permission,
        );
        return auditRun(actor, "organization.command", request.id, () =>
          dependencies.operations.runOrganizationCommand({
            actor,
            command: request.params.command,
            targetId: request.body.targetId,
            input: request.body.input,
            idempotencyKey: request.headers["idempotency-key"],
            expectedVersion: parseVersion(request.headers["if-match"]),
          }));
      },
    );

    routes.post(
      "/api/v1/admin/governance/:action",
      {
        schema: {
          operationId: "runTenantAdministrationGovernanceAction",
          params: GovernanceActionParamsSchema,
          headers: GovernanceHeadersSchema,
          body: GovernanceActionBodySchema,
          response: responses,
        },
      },
      async (request) => {
        const actor = requireActor(request.actorContext);
        await requireM18Authorization(
          actor,
          dependencies.authorization,
          ADMINISTRATION_OPERATIONS["governance.action"].permission,
        );
        return auditRun(actor, "governance.action", request.id, () =>
          dependencies.operations.runGovernanceAction({
            actor,
            action: request.params.action,
            candidateId: request.body.candidateId,
            input: request.body.input,
            idempotencyKey: request.headers["idempotency-key"],
            expectedVersion: parseVersion(request.headers["if-match"]),
          }));
      },
    );

    routes.post(
      "/api/v1/admin/operations/:command",
      {
        schema: {
          operationId: "runTenantAdministrationOperationalCommand",
          params: OperationsCommandParamsSchema,
          headers: ConfigurationWriteHeadersSchema,
          body: OperationsCommandBodySchema,
          response: responses,
        },
      },
      async (request) => {
        const actor = requireActor(request.actorContext);
        await requireM18Authorization(
          actor,
          dependencies.authorization,
          ADMINISTRATION_OPERATIONS["operations.command"].permission,
        );
        return auditRun(actor, "operations.command", request.id, () =>
          dependencies.operations.runOperationalCommand({
            actor,
            command: request.params.command,
            targetId: request.body.targetId,
            input: request.body.input,
            idempotencyKey: request.headers["idempotency-key"],
            expectedVersion: parseVersion(request.headers["if-match"]),
          }));
      },
    );
  };
}

function parseVersion(value: string): number {
  const parsed = Number(value.slice(1, -1));
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new PublicApiFailure(400, {
      error: "The request is invalid.",
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  }
  return parsed;
}
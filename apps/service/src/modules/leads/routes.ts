import type { FastifyPluginAsync } from "fastify";
import { Type, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { PublicApiErrorSchema, PublicApiFailure } from "../../api-errors.js";
import type { ActorContext } from "../../security/tenant-context.js";
import type { LeadCreate, LeadListQuery, LeadResponse, LeadUpdate } from "./api-contracts.js";
import {
  LeadCreateSchema,
  LeadListQuerySchema,
  LeadPathSchema,
  LeadResponseSchema,
  LeadUpdateSchema,
  TenantHeaderSchema,
  VersionedTenantHeaderSchema,
} from "./api-contracts.js";
import type { LeadSort } from "./repository.js";

export interface LeadOperations {
  list(input: {
    readonly actor: ActorContext;
    readonly limit: number;
    readonly offset: number;
    readonly search?: string;
    readonly statusKey?: string;
    readonly ownerId?: string | null;
    readonly sort: LeadSort;
    readonly order: "asc" | "desc";
    readonly includeArchived: boolean;
  }): Promise<{ readonly items: readonly LeadResponse[]; readonly hasMore: boolean }>;
  get(actor: ActorContext, leadId: string): Promise<LeadResponse | null>;
  create(actor: ActorContext, data: LeadCreate): Promise<LeadResponse>;
  update(actor: ActorContext, leadId: string, expectedVersion: number, data: LeadUpdate): Promise<LeadResponse | null>;
  archive(actor: ActorContext, leadId: string, expectedVersion: number): Promise<LeadResponse | null>;
  restore(actor: ActorContext, leadId: string, expectedVersion: number): Promise<LeadResponse | null>;
}

export interface LeadRouteDependencies {
  readonly operations: LeadOperations;
}

const commonErrors = {
  400: PublicApiErrorSchema,
  401: PublicApiErrorSchema,
  403: PublicApiErrorSchema,
  404: PublicApiErrorSchema,
  409: PublicApiErrorSchema,
  503: PublicApiErrorSchema,
};
const listResponse = Type.Object({
  items: Type.Array(LeadResponseSchema, { maxItems: 100 }),
  limit: Type.Integer({ minimum: 1, maximum: 100 }),
  offset: Type.Integer({ minimum: 0 }),
  hasMore: Type.Boolean(),
}, { additionalProperties: false });

function requireActor(actor: ActorContext | null): ActorContext {
  if (!actor) {
    throw new PublicApiFailure(503, {
      error: "The request could not be completed.",
      code: "DEPENDENCY_UNAVAILABLE",
      category: "dependency_failure",
    });
  }
  return actor;
}

function requireLead(value: LeadResponse | null): LeadResponse {
  if (value) return value;
  throw new PublicApiFailure(404, {
    error: "The requested resource was not found.",
    code: "NOT_FOUND",
    category: "not_found",
  });
}

function parseVersion(header: string): number {
  const version = Number(header.slice(1, -1));
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new PublicApiFailure(400, {
      error: "The request is invalid.",
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  }
  return version;
}

function listInput(query: LeadListQuery) {
  return {
    limit: query.limit ?? 25,
    offset: query.offset ?? 0,
    ...(query.search === undefined ? {} : { search: query.search }),
    ...(query.statusKey === undefined ? {} : { statusKey: query.statusKey }),
    ...(query.ownerId === undefined ? {} : { ownerId: query.ownerId }),
    sort: query.sort ?? "createdAt" as const,
    order: query.order ?? "desc" as const,
    includeArchived: query.includeArchived ?? false,
  };
}

/** Versioned M02 lead API. All business authorization and persistence remain in LeadService. */
export function createLeadRoutes(dependencies: LeadRouteDependencies): FastifyPluginAsync {
  return async (app) => {
    const routes = app.withTypeProvider<TypeBoxTypeProvider>();

    routes.get("/api/v1/leads", {
      schema: {
        tags: ["leads"], operationId: "listLeads", summary: "List authorized leads",
        headers: TenantHeaderSchema, querystring: LeadListQuerySchema,
        response: { 200: listResponse, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      const query = listInput(request.query);
      const result = await dependencies.operations.list({ actor, ...query });
      return { items: [...result.items], limit: query.limit, offset: query.offset, hasMore: result.hasMore };
    });

    routes.post("/api/v1/leads", {
      schema: {
        tags: ["leads"], operationId: "createLead", summary: "Create a lead",
        headers: TenantHeaderSchema, body: LeadCreateSchema,
        response: { 201: LeadResponseSchema, ...commonErrors },
      },
    }, async (request, reply) => {
      const actor = requireActor(request.actorContext);
      return reply.code(201).send(await dependencies.operations.create(actor, request.body));
    });

    routes.get("/api/v1/leads/:leadId", {
      schema: {
        tags: ["leads"], operationId: "getLead", summary: "Get a lead",
        headers: TenantHeaderSchema, params: LeadPathSchema,
        response: { 200: LeadResponseSchema, ...commonErrors },
      },
    }, async (request) => requireLead(await dependencies.operations.get(
      requireActor(request.actorContext), request.params.leadId,
    )));

    routes.patch("/api/v1/leads/:leadId", {
      schema: {
        tags: ["leads"], operationId: "updateLead", summary: "Update a lead",
        headers: VersionedTenantHeaderSchema, params: LeadPathSchema, body: LeadUpdateSchema,
        response: { 200: LeadResponseSchema, ...commonErrors },
      },
    }, async (request) => requireLead(await dependencies.operations.update(
      requireActor(request.actorContext), request.params.leadId,
      parseVersion(request.headers["if-match"]), request.body,
    )));

    routes.post("/api/v1/leads/:leadId/archive", {
      schema: {
        tags: ["leads"], operationId: "archiveLead", summary: "Archive a lead",
        headers: VersionedTenantHeaderSchema, params: LeadPathSchema,
        response: { 200: LeadResponseSchema, ...commonErrors },
      },
    }, async (request) => requireLead(await dependencies.operations.archive(
      requireActor(request.actorContext), request.params.leadId,
      parseVersion(request.headers["if-match"]),
    )));

    routes.post("/api/v1/leads/:leadId/restore", {
      schema: {
        tags: ["leads"], operationId: "restoreLead", summary: "Restore a lead",
        headers: VersionedTenantHeaderSchema, params: LeadPathSchema,
        response: { 200: LeadResponseSchema, ...commonErrors },
      },
    }, async (request) => requireLead(await dependencies.operations.restore(
      requireActor(request.actorContext), request.params.leadId,
      parseVersion(request.headers["if-match"]),
    )));
  };
}

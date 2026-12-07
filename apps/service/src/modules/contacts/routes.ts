import type { FastifyPluginAsync } from "fastify";
import { Type, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { PublicApiErrorSchema, PublicApiFailure } from "../../api-errors.js";
import {
  requireAuthorization,
  type AuthorizationPolicy,
} from "../../security/authorization.js";
import type { ActorContext } from "../../security/tenant-context.js";
import {
  AccountCreateSchema,
  AccountListQuerySchema,
  AccountPathSchema,
  AccountResponseSchema,
  AccountUpdateSchema,
  ContactCreateSchema,
  ContactListQuerySchema,
  ContactPathSchema,
  ContactResponseSchema,
  ContactUpdateSchema,
  TenantHeaderSchema,
  VersionedTenantHeaderSchema,
  type AccountCreate,
  type AccountResponse,
  type AccountUpdate,
  type ContactCreate,
  type ContactResponse,
  type ContactUpdate,
} from "./api-contracts.js";

export class ContactAccountNotFoundError extends Error {
  constructor() {
    super("The requested resource was not found.");
    this.name = "ContactAccountNotFoundError";
  }
}

export interface ContactAccountOperations {
  listContacts(input: {
    readonly actor: ActorContext;
    readonly limit: number;
    readonly offset: number;
    readonly search?: string;
    readonly sort: "familyName" | "givenName" | "createdAt";
    readonly order: "asc" | "desc";
    readonly includeArchived: boolean;
  }): Promise<{ readonly items: readonly ContactResponse[]; readonly hasMore: boolean }>;
  getContact(input: { readonly actor: ActorContext; readonly contactId: string }): Promise<ContactResponse | null>;
  createContact(input: { readonly actor: ActorContext; readonly data: ContactCreate }): Promise<ContactResponse>;
  updateContact(input: { readonly actor: ActorContext; readonly contactId: string; readonly expectedVersion: number; readonly data: ContactUpdate }): Promise<ContactResponse | null>;
  archiveContact(input: { readonly actor: ActorContext; readonly contactId: string; readonly expectedVersion: number }): Promise<ContactResponse | null>;
  restoreContact(input: { readonly actor: ActorContext; readonly contactId: string; readonly expectedVersion: number }): Promise<ContactResponse | null>;
  listAccounts(input: {
    readonly actor: ActorContext;
    readonly limit: number;
    readonly offset: number;
    readonly search?: string;
    readonly sort: "legalName" | "createdAt";
    readonly order: "asc" | "desc";
    readonly includeArchived: boolean;
  }): Promise<{ readonly items: readonly AccountResponse[]; readonly hasMore: boolean }>;
  getAccount(input: { readonly actor: ActorContext; readonly accountId: string }): Promise<AccountResponse | null>;
  createAccount(input: { readonly actor: ActorContext; readonly data: AccountCreate }): Promise<AccountResponse>;
  updateAccount(input: { readonly actor: ActorContext; readonly accountId: string; readonly expectedVersion: number; readonly data: AccountUpdate }): Promise<AccountResponse | null>;
  archiveAccount(input: { readonly actor: ActorContext; readonly accountId: string; readonly expectedVersion: number }): Promise<AccountResponse | null>;
  restoreAccount(input: { readonly actor: ActorContext; readonly accountId: string; readonly expectedVersion: number }): Promise<AccountResponse | null>;
}

export interface ContactAccountRouteDependencies {
  readonly authorization: AuthorizationPolicy;
  readonly operations: ContactAccountOperations;
}

const commonErrors = {
  400: PublicApiErrorSchema,
  401: PublicApiErrorSchema,
  403: PublicApiErrorSchema,
  404: PublicApiErrorSchema,
  409: PublicApiErrorSchema,
  503: PublicApiErrorSchema,
};

const listContactsResponse = Type.Object({
  items: Type.Array(ContactResponseSchema, { maxItems: 100 }),
  limit: Type.Integer({ minimum: 1, maximum: 100 }),
  offset: Type.Integer({ minimum: 0 }),
  hasMore: Type.Boolean(),
}, { additionalProperties: false });
const listAccountsResponse = Type.Object({
  items: Type.Array(AccountResponseSchema, { maxItems: 100 }),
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

async function authorize(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  action: Parameters<typeof requireAuthorization>[2],
  objectType: "contact" | "account",
  recordId?: string,
): Promise<void> {
  await requireAuthorization(actor, policy, action, {
    objectType,
    tenantId: actor.tenantId,
    ...(recordId === undefined ? {} : { recordId }),
  });
}

function notFound(): never {
  throw new PublicApiFailure(404, {
    error: "The requested resource was not found.",
    code: "NOT_FOUND",
    category: "not_found",
  });
}

function parseVersion(header: string): number {
  const value = Number(header.slice(1, -1));
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new PublicApiFailure(400, {
      error: "The request is invalid.",
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  }
  return value;
}

/** M01 contract routes. Owner operations must apply row visibility before pagination and projection. */
export function createContactAccountRoutes(
  dependencies: ContactAccountRouteDependencies,
): FastifyPluginAsync {
  return async (app) => {
    const routes = app.withTypeProvider<TypeBoxTypeProvider>();

    routes.get("/api/v1/contacts", {
      schema: {
        tags: ["contacts"], operationId: "listContacts", summary: "List authorized contacts",
        headers: TenantHeaderSchema, querystring: ContactListQuerySchema,
        response: { 200: listContactsResponse, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "contacts:read", "contact");
      const limit = request.query.limit ?? 25;
      const offset = request.query.offset ?? 0;
      const result = await dependencies.operations.listContacts({
        actor, limit, offset,
        ...(request.query.search === undefined ? {} : { search: request.query.search }),
        sort: request.query.sort ?? "familyName", order: request.query.order ?? "asc",
        includeArchived: request.query.includeArchived ?? false,
      });
      return { items: [...result.items], limit, offset, hasMore: result.hasMore };
    });

    routes.post("/api/v1/contacts", {
      schema: {
        tags: ["contacts"], operationId: "createContact", summary: "Create a contact",
        headers: TenantHeaderSchema, body: ContactCreateSchema,
        response: { 201: ContactResponseSchema, ...commonErrors },
      },
    }, async (request, reply) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "contacts:create", "contact");
      return reply.code(201).send(await dependencies.operations.createContact({ actor, data: request.body }));
    });

    routes.get("/api/v1/contacts/:contactId", {
      schema: {
        tags: ["contacts"], operationId: "getContact", summary: "Get a contact",
        headers: TenantHeaderSchema, params: ContactPathSchema,
        response: { 200: ContactResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "contacts:read", "contact", request.params.contactId);
      const value = await dependencies.operations.getContact({ actor, contactId: request.params.contactId });
      if (!value) notFound();
      return value;
    });

    routes.patch("/api/v1/contacts/:contactId", {
      schema: {
        tags: ["contacts"], operationId: "updateContact", summary: "Update a contact",
        headers: VersionedTenantHeaderSchema, params: ContactPathSchema, body: ContactUpdateSchema,
        response: { 200: ContactResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "contacts:update", "contact", request.params.contactId);
      const value = await dependencies.operations.updateContact({ actor, contactId: request.params.contactId, expectedVersion: parseVersion(request.headers["if-match"]), data: request.body });
      if (!value) notFound();
      return value;
    });

    routes.post("/api/v1/contacts/:contactId/archive", {
      schema: {
        tags: ["contacts"], operationId: "archiveContact", summary: "Archive a contact",
        headers: VersionedTenantHeaderSchema, params: ContactPathSchema,
        response: { 200: ContactResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "contacts:archive", "contact", request.params.contactId);
      const value = await dependencies.operations.archiveContact({ actor, contactId: request.params.contactId, expectedVersion: parseVersion(request.headers["if-match"]) });
      if (!value) notFound();
      return value;
    });

    routes.post("/api/v1/contacts/:contactId/restore", {
      schema: {
        tags: ["contacts"], operationId: "restoreContact", summary: "Restore a contact",
        headers: VersionedTenantHeaderSchema, params: ContactPathSchema,
        response: { 200: ContactResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "contacts:restore", "contact", request.params.contactId);
      const value = await dependencies.operations.restoreContact({ actor, contactId: request.params.contactId, expectedVersion: parseVersion(request.headers["if-match"]) });
      if (!value) notFound();
      return value;
    });

    routes.get("/api/v1/accounts", {
      schema: {
        tags: ["accounts"], operationId: "listAccounts", summary: "List authorized accounts",
        headers: TenantHeaderSchema, querystring: AccountListQuerySchema,
        response: { 200: listAccountsResponse, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "accounts:read", "account");
      const limit = request.query.limit ?? 25;
      const offset = request.query.offset ?? 0;
      const result = await dependencies.operations.listAccounts({
        actor, limit, offset,
        ...(request.query.search === undefined ? {} : { search: request.query.search }),
        sort: request.query.sort ?? "legalName", order: request.query.order ?? "asc",
        includeArchived: request.query.includeArchived ?? false,
      });
      return { items: [...result.items], limit, offset, hasMore: result.hasMore };
    });

    routes.post("/api/v1/accounts", {
      schema: {
        tags: ["accounts"], operationId: "createAccount", summary: "Create an account",
        headers: TenantHeaderSchema, body: AccountCreateSchema,
        response: { 201: AccountResponseSchema, ...commonErrors },
      },
    }, async (request, reply) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "accounts:create", "account");
      return reply.code(201).send(await dependencies.operations.createAccount({ actor, data: request.body }));
    });

    routes.get("/api/v1/accounts/:accountId", {
      schema: {
        tags: ["accounts"], operationId: "getAccount", summary: "Get an account",
        headers: TenantHeaderSchema, params: AccountPathSchema,
        response: { 200: AccountResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "accounts:read", "account", request.params.accountId);
      const value = await dependencies.operations.getAccount({ actor, accountId: request.params.accountId });
      if (!value) notFound();
      return value;
    });

    routes.patch("/api/v1/accounts/:accountId", {
      schema: {
        tags: ["accounts"], operationId: "updateAccount", summary: "Update an account",
        headers: VersionedTenantHeaderSchema, params: AccountPathSchema, body: AccountUpdateSchema,
        response: { 200: AccountResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "accounts:update", "account", request.params.accountId);
      const value = await dependencies.operations.updateAccount({ actor, accountId: request.params.accountId, expectedVersion: parseVersion(request.headers["if-match"]), data: request.body });
      if (!value) notFound();
      return value;
    });

    routes.post("/api/v1/accounts/:accountId/archive", {
      schema: {
        tags: ["accounts"], operationId: "archiveAccount", summary: "Archive an account",
        headers: VersionedTenantHeaderSchema, params: AccountPathSchema,
        response: { 200: AccountResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "accounts:archive", "account", request.params.accountId);
      const value = await dependencies.operations.archiveAccount({ actor, accountId: request.params.accountId, expectedVersion: parseVersion(request.headers["if-match"]) });
      if (!value) notFound();
      return value;
    });

    routes.post("/api/v1/accounts/:accountId/restore", {
      schema: {
        tags: ["accounts"], operationId: "restoreAccount", summary: "Restore an account",
        headers: VersionedTenantHeaderSchema, params: AccountPathSchema,
        response: { 200: AccountResponseSchema, ...commonErrors },
      },
    }, async (request) => {
      const actor = requireActor(request.actorContext);
      await authorize(actor, dependencies.authorization, "accounts:restore", "account", request.params.accountId);
      const value = await dependencies.operations.restoreAccount({ actor, accountId: request.params.accountId, expectedVersion: parseVersion(request.headers["if-match"] ) });
      if (!value) notFound();
      return value;
    });
  };
}

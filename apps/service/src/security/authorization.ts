import type { ActorContext } from "./identity-types.js";
import {
  createM09SecurityError,
  FieldDecisionSchema,
  type FieldDecision,
  type InternalSecurityReason,
} from "./contracts.js";
import { Value } from "typebox/value";

export type AuthorizationAction =
  | "contacts:create"
  | "contacts:read"
  | "contacts:update"
  | "contacts:archive"
  | "contacts:restore"
  | "contacts:delete"
  | "accounts:create"
  | "accounts:read"
  | "accounts:update"
  | "accounts:archive"
  | "accounts:restore"
  | "accounts:delete"
  | "relationships:read"
  | "relationships:write"
  | "leads:create"
  | "leads:read"
  | "leads:update"
  | "leads:archive"
  | "leads:restore"
  | "leads:delete"
  | "leads:assign"
  | "leads:convert"
  | "opportunities:create"
  | "opportunities:read"
  | "opportunities:update"
  | "opportunities:archive"
  | "opportunities:restore"
  | "opportunities:delete"
  | "opportunities:transition"
  | "pipelines:read"
  | "pipelines:manage"
  | "catalogue:read"
  | "catalogue:manage"
  | "quotes:read"
  | "quotes:manage"
  | "forecasts:read"
  | "forecasts:manage"
  | "administration:configuration.read"
  | "administration:configuration.write"
  | "administration:organization.manage"
  | "administration:role.manage"
  | "administration:permission.manage"
  | "administration:governance.act"
  | "administration:operations.command"
  | "schemas:read"
  | "schemas:manage"
  | "fields:read"
  | "fields:write"
  | "fields:export"
  | "fields:choices"
  | "fields:validate"
  | "fields:compute";

export type M02AuthorizationResourceType =
  | "lead"
  | "opportunity"
  | "pipeline"
  | "catalogue"
  | "quote"
  | "assignment"
  | "forecast";

export type M05AuthorizationAction =
  | "schemas:read"
  | "schemas:manage"
  | "fields:read"
  | "fields:write"
  | "fields:export"
  | "fields:choices"
  | "fields:validate"
  | "fields:compute";

export type AuthorizationAttributeValue =
  | string
  | number
  | boolean
  | null
  | readonly (string | number | boolean | null)[];

export interface AuthorizationResource {
  readonly objectType:
    | "contact"
    | "account"
    | "relationship"
    | "administration"
    | "schema"
    | "schema_field"
    | M02AuthorizationResourceType;
  readonly recordId?: string;
  readonly fieldName?: string;
  /** Derived from trusted ActorContext, never from request input. */
  readonly tenantId?: string;
  /** Values must be loaded/derived by the owning service, not copied from input. */
  readonly attributes?: Readonly<Record<string, AuthorizationAttributeValue>>;
}

export interface AuthorizationPolicy {
  isAllowed(
    actor: ActorContext,
    action: AuthorizationAction,
    resource?: AuthorizationResource,
  ): Promise<boolean>;
  /** A live adapter probe required before production protected routes are enabled. */
  checkHealth?(signal?: AbortSignal): Promise<void>;
  /** Optional M09 field-level decision contract; missing configuration fails closed. */
  decideField?(actor: ActorContext, input: {
    readonly operation: FieldDecision["operation"];
    readonly field: string;
    readonly resource: AuthorizationResource;
  }): Promise<unknown>;
}

export class AuthorizationDeniedError extends Error {
  readonly statusCode = 403;
  readonly code = "FORBIDDEN";
  readonly reason: InternalSecurityReason = "action_denied";

  constructor() {
    super("The requested operation is not permitted.");
    this.name = "AuthorizationDeniedError";
  }
}

/** Explicit deny-by-default policy for unconfigured security wiring. */
export const denyAllAuthorization: AuthorizationPolicy = {
  async isAllowed() {
    return false;
  },
};

export async function requireAuthorization(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  action: AuthorizationAction,
  resource?: AuthorizationResource,
): Promise<void> {
  if (resource?.tenantId !== undefined && resource.tenantId !== actor.tenantId) {
    throw new AuthorizationDeniedError();
  }
  let allowed: boolean;
  try {
    allowed = await policy.isAllowed(actor, action, resource);
  } catch {
    throw createM09SecurityError("dependency_unavailable");
  }
  // Treat malformed adapter output as a denial rather than relying on its TS type.
  if (allowed !== true) {
    throw new AuthorizationDeniedError();
  }
}

/** Verify the live central policy dependency without exposing adapter details. */
export async function checkAuthorizationPolicyHealth(
  policy: AuthorizationPolicy,
  signal?: AbortSignal,
): Promise<void> {
  if (typeof policy.checkHealth !== "function") {
    throw createM09SecurityError("dependency_unavailable");
  }
  try {
    await policy.checkHealth(signal);
  } catch {
    throw createM09SecurityError("dependency_unavailable");
  }
}

/**
 * Creates an M02 policy resource whose tenant is bound to the verified actor.
 * The caller may supply only owner-resolved attributes and identifiers; this
 * input intentionally has no tenant field to accidentally trust request data.
 */
export function createM02AuthorizationResource(
  actor: ActorContext,
  objectType: M02AuthorizationResourceType,
  details: {
    readonly recordId?: string;
    readonly fieldName?: string;
    readonly attributes?: Readonly<Record<string, AuthorizationAttributeValue>>;
  } = {},
): AuthorizationResource {
  return Object.freeze({
    objectType,
    tenantId: actor.tenantId,
    ...(details.recordId === undefined ? {} : { recordId: details.recordId }),
    ...(details.fieldName === undefined ? {} : { fieldName: details.fieldName }),
    ...(details.attributes === undefined ? {} : { attributes: Object.freeze({ ...details.attributes }) }),
  });
}

/** Central M09 authorization entry point for M02 owning-service operations. */
export async function requireM02Authorization(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  action: AuthorizationAction,
  objectType: M02AuthorizationResourceType,
  details: {
    readonly recordId?: string;
    readonly fieldName?: string;
    readonly attributes?: Readonly<Record<string, AuthorizationAttributeValue>>;
  } = {},
): Promise<void> {
  await requireAuthorization(
    actor,
    policy,
    action,
    createM02AuthorizationResource(actor, objectType, details),
  );
}

/** Construct an M05 resource using only tenant authority from the verified actor. */
export function createM05AuthorizationResource(
  actor: ActorContext,
  objectType: "schema" | "schema_field",
  details: { readonly resourceId?: string; readonly fieldName?: string } = {},
): AuthorizationResource {
  return Object.freeze({
    objectType,
    tenantId: actor.tenantId,
    ...(details.resourceId === undefined ? {} : { recordId: details.resourceId }),
    ...(details.fieldName === undefined ? {} : { fieldName: details.fieldName }),
  });
}

/** M05's owning operation must call this before metadata, values, or diagnostics are read. */
export async function requireM05Authorization(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  action: M05AuthorizationAction,
  objectType: "schema" | "schema_field",
  details: { readonly resourceId?: string; readonly fieldName?: string } = {},
): Promise<void> {
  await requireAuthorization(
    actor,
    policy,
    action,
    createM05AuthorizationResource(actor, objectType, details),
  );
}

/**
 * Resolve one M09 field decision before inspecting values or constructing output.
 * Callers must omit masked fields or apply the M09-approved mask before serialization.
 */
export async function decideM05FieldAccess(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  input: {
    readonly operation: FieldDecision["operation"];
    readonly fieldId: string;
    readonly schemaId: string;
  },
): Promise<FieldDecision> {
  const resource = createM05AuthorizationResource(actor, "schema_field", {
    resourceId: input.fieldId,
    fieldName: input.fieldId,
  });
  const decision = await decideFieldAccess(actor, policy, {
    operation: input.operation,
    fieldId: input.fieldId,
    resource: Object.freeze({ ...resource, attributes: Object.freeze({ schemaId: input.schemaId }) }),
  });
  if (decision.effect === "deny" ||
      (input.operation === "write" && decision.effect !== "allow")) {
    throw new AuthorizationDeniedError();
  }
  return decision;
}

/**
 * Ask M09 for one field/action decision using an owner-resolved resource snapshot.
 * Tenant identity is always rebound to the verified actor, never caller metadata.
 */
export async function decideFieldAccess(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  input: {
    readonly operation: FieldDecision["operation"];
    readonly fieldId: string;
    readonly resource: AuthorizationResource;
  },
): Promise<FieldDecision> {
  if (!policy.decideField || input.resource.tenantId !== undefined && input.resource.tenantId !== actor.tenantId) {
    throw createM09SecurityError("dependency_unavailable");
  }
  const resource = Object.freeze({
    ...input.resource,
    tenantId: actor.tenantId,
    fieldName: input.resource.fieldName ?? input.fieldId,
    ...(input.resource.attributes === undefined ? {} : {
      attributes: Object.freeze({ ...input.resource.attributes }),
    }),
  });
  let decision: unknown;
  try {
    decision = await policy.decideField(actor, {
      operation: input.operation,
      field: input.fieldId,
      resource,
    });
  } catch {
    throw createM09SecurityError("dependency_unavailable");
  }
  if (!Value.Check(FieldDecisionSchema, decision) ||
      decision.contractVersion !== "m09.v1" ||
      decision.field !== input.fieldId ||
      decision.operation !== input.operation) {
    throw createM09SecurityError("dependency_unavailable");
  }
  return decision;
}

/**
 * Creates an M18 authorization resource bound to verified request context.
 * Request-supplied target IDs and tenant IDs are deliberately not policy facts.
 */
export function createM18AuthorizationResource(
  actor: ActorContext,
): AuthorizationResource {
  return Object.freeze({
    objectType: "administration",
    tenantId: actor.tenantId,
  });
}

/** M09 remains the sole policy authority for protected M18 operations. */
export async function requireM18Authorization(
  actor: ActorContext,
  policy: AuthorizationPolicy,
  action: Extract<AuthorizationAction, `administration:${string}`>,
): Promise<void> {
  await requireAuthorization(
    actor,
    policy,
    action,
    createM18AuthorizationResource(actor),
  );
}

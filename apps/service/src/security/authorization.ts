import type { ActorContext } from "./identity-types.js";
import { createM09SecurityError, type InternalSecurityReason } from "./contracts.js";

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
  | "administration:operations.command";

export type M02AuthorizationResourceType =
  | "lead"
  | "opportunity"
  | "pipeline"
  | "catalogue"
  | "quote"
  | "assignment"
  | "forecast";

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
  let allowed: boolean;
  try {
    allowed = await policy.isAllowed(actor, action, resource);
  } catch {
    throw createM09SecurityError("dependency_unavailable");
  }
  if (!allowed) {
    throw new AuthorizationDeniedError();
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

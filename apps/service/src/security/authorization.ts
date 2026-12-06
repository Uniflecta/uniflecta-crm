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
  | "relationships:write";

export interface AuthorizationResource {
  readonly objectType: "contact" | "account" | "relationship";
  readonly recordId?: string;
  readonly fieldName?: string;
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

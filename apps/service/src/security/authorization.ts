import type { ActorContext } from "./tenant-context.js";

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
  if (!(await policy.isAllowed(actor, action, resource))) {
    throw new AuthorizationDeniedError();
  }
}

import type { ActorContext } from "./identity-types.js";

export interface OperationContext {
  /** Server-generated Fastify request ID; diagnostic correlation only. */
  readonly requestId: string;
  /** Verified actor/tenant context, or null for a non-tenant operation. */
  readonly actor: ActorContext | null;
}

const MAX_REQUEST_ID_LENGTH = 128;

export function createOperationContext(
  requestId: string,
  actor: ActorContext | null = null,
): OperationContext {
  if (
    requestId.trim() === "" ||
    requestId.length > MAX_REQUEST_ID_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(requestId)
  ) {
    throw new TypeError("A valid server request ID is required for operation context.");
  }

  const verifiedActor = actor
    ? Object.freeze({
        subjectId: actor.subjectId,
        actorId: actor.actorId,
        tenantId: actor.tenantId,
        membershipId: actor.membershipId,
      })
    : null;

  return Object.freeze({ requestId, actor: verifiedActor });
}

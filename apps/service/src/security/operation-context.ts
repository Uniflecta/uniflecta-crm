import type { ActorContext } from "./identity-types.js";

export interface OperationContext {
  /** Server-generated Fastify request ID; diagnostic correlation only. */
  readonly requestId: string;
  /** Verified actor/tenant context, or null for a non-tenant operation. */
  readonly actor: ActorContext | null;
  /** Set only by trusted server-side delegation dispatch, never from request data. */
  readonly delegatedByActorId?: string;
  readonly delegationId?: string;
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
        contractVersion: actor.contractVersion,
        subjectId: actor.subjectId,
        issuer: actor.issuer,
        actorId: actor.actorId,
        tenantId: actor.tenantId,
        membershipId: actor.membershipId,
        ...(actor.authenticatedAt ? { authenticatedAt: actor.authenticatedAt } : {}),
        ...(actor.assurance ? { assurance: actor.assurance } : {}),
      })
    : null;

  return Object.freeze({ requestId, actor: verifiedActor });
}

/** Preserve the acting delegate as actor while recording the original administrator. */
export function createDelegatedOperationContext(
  context: OperationContext,
  delegatedByActorId: string,
  delegationId: string,
): OperationContext {
  if (!context.actor || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(delegatedByActorId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(delegationId) || delegatedByActorId === context.actor.actorId) {
    throw new TypeError("A valid delegation identity is required.");
  }
  return Object.freeze({ requestId: context.requestId, actor: context.actor, delegatedByActorId, delegationId });
}

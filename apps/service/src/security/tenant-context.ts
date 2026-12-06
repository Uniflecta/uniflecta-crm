import type { FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import type { ServiceDatabase } from "../persistence/database.js";
import { actors, tenantMemberships, tenants } from "../persistence/schema.js";
import { createM09SecurityError, type InternalSecurityReason, type PublicSecurityErrorCode } from "./contracts.js";
import type { ActorContext, VerifiedIdentity } from "./identity-types.js";

export type { ActorContext, VerifiedIdentity } from "./identity-types.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface IdentityProvider {
  authenticate(request: FastifyRequest): Promise<VerifiedIdentity | null>;
}

export interface TenantMembershipResolver {
  resolveMembership(
    subjectId: string,
    tenantId: string,
  ): Promise<ActorContext | null>;
}

/** Resolves only active tenant/actor memberships from the authoritative DB. */
export class DatabaseTenantMembershipResolver
  implements TenantMembershipResolver
{
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async resolveMembership(
    subjectId: string,
    tenantId: string,
  ): Promise<ActorContext | null> {
    const [membership] = await this.database.orm
      .select({
        actorId: actors.id,
        tenantId: tenantMemberships.tenantId,
        membershipId: tenantMemberships.id,
      })
      .from(tenantMemberships)
      .innerJoin(actors, eq(tenantMemberships.actorId, actors.id))
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(
        and(
          eq(tenantMemberships.tenantId, tenantId),
          eq(actors.subjectId, subjectId),
          eq(actors.status, "active"),
          eq(tenantMemberships.status, "active"),
          eq(tenants.status, "active"),
        ),
      )
      .limit(1);

    if (!membership) return null;

    return {
      subjectId,
      actorId: membership.actorId,
      tenantId: membership.tenantId,
      membershipId: membership.membershipId,
    };
  }
}

export class RequestContextError extends Error {
  constructor(
    readonly statusCode: 400 | 401 | 403 | 409 | 503,
    readonly code: PublicSecurityErrorCode,
    message: string,
    readonly reason: InternalSecurityReason,
  ) {
    super(message);
    this.name = "RequestContextError";
  }
}

/** Use for expected inactive-identity outcomes from a trusted identity adapter. */
export class InactiveIdentityError extends Error {
  constructor() {
    super("The authenticated identity is not active.");
    this.name = "InactiveIdentityError";
  }
}

function contextError(reason: InternalSecurityReason): RequestContextError {
  const error = createM09SecurityError(reason);
  return new RequestContextError(error.statusCode, error.code, error.message, reason);
}

/**
 * Resolves tenant context from a verified identity and a membership lookup.
 * The tenant header is an untrusted selector; it never grants membership.
 */
export async function resolveActorContext(
  request: FastifyRequest,
  identityProvider: IdentityProvider,
  membershipResolver: TenantMembershipResolver,
): Promise<ActorContext> {
  const tenantHeader = request.headers["x-tenant-id"];
  if (typeof tenantHeader !== "string" || !UUID_PATTERN.test(tenantHeader)) {
    throw contextError("invalid_tenant_selection");
  }

  let identity: VerifiedIdentity | null;
  try {
    identity = await identityProvider.authenticate(request);
  } catch (error) {
    if (error instanceof InactiveIdentityError) {
      throw contextError("identity_inactive");
    }
    throw contextError("dependency_unavailable");
  }
  if (!identity || identity.subjectId.trim() === "") {
    throw contextError("unauthenticated");
  }

  let membership: ActorContext | null;
  try {
    membership = await membershipResolver.resolveMembership(
      identity.subjectId,
      tenantHeader,
    );
  } catch {
    throw contextError("dependency_unavailable");
  }
  if (
    !membership ||
    membership.subjectId !== identity.subjectId ||
    membership.tenantId.toLowerCase() !== tenantHeader.toLowerCase() ||
    !UUID_PATTERN.test(membership.actorId) ||
    !UUID_PATTERN.test(membership.membershipId)
  ) {
    throw contextError("membership_inactive");
  }

  return Object.freeze({
    subjectId: membership.subjectId,
    actorId: membership.actorId,
    tenantId: membership.tenantId,
    membershipId: membership.membershipId,
  });
}

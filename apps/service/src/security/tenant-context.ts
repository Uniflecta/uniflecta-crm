import type { FastifyRequest } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import type { ServiceDatabase } from "../persistence/database.js";
import {
  actors,
  identityProviderLinks,
  tenantMemberships,
  tenants,
} from "../persistence/schema.js";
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
    identity: VerifiedIdentity,
    tenantId: string,
    request?: FastifyRequest,
  ): Promise<ActorContext | null>;
}

export interface AuthenticatedIdentityProvider {
  authenticate(request: FastifyRequest): Promise<VerifiedIdentity>;
}

/** Resolves only active tenant/actor memberships from the authoritative DB. */
export class DatabaseTenantMembershipResolver
  implements TenantMembershipResolver
{
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async resolveMembership(
    identity: VerifiedIdentity,
    tenantId: string,
  ): Promise<ActorContext | null> {
    try {
      const linkedActors = await this.database.orm
        .select({ actorId: identityProviderLinks.actorId })
        .from(identityProviderLinks)
        .where(
          and(
            eq(identityProviderLinks.issuer, identity.issuer),
            eq(identityProviderLinks.subject, identity.subjectId),
            eq(identityProviderLinks.status, "active"),
          ),
        )
        .limit(2);

      if (linkedActors.length !== 1) return null;
      const [linkedActor] = linkedActors;

      const memberships = await this.database.orm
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
            eq(actors.id, linkedActor.actorId),
            eq(tenantMemberships.tenantId, tenantId),
            eq(actors.status, "active"),
            eq(tenantMemberships.status, "active"),
            sql`${tenantMemberships.effectiveFrom} <= now()`,
            sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
            eq(tenants.status, "active"),
          ),
        )
        .limit(2);

      // Multiple active links for one issuer+subject indicate corrupt/ambiguous
      // mapping; never select an arbitrary local actor.
      if (memberships.length !== 1) return null;

      const [resolved] = memberships;
      return {
        contractVersion: "m09.v1",
        issuer: identity.issuer,
        subjectId: identity.subjectId,
        actorId: resolved.actorId,
        tenantId: resolved.tenantId,
        membershipId: resolved.membershipId,
      };
    } catch {
      throw new MembershipResolutionUnavailableError();
    }
  }
}

export class MembershipResolutionUnavailableError extends Error {
  constructor() {
    super("M09 identity membership resolution is unavailable.");
    this.name = "MembershipResolutionUnavailableError";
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
    if (error instanceof InvalidCredentialError) {
      throw contextError("unauthenticated");
    }
    throw contextError("dependency_unavailable");
  }
  if (
    !identity ||
    identity.contractVersion !== "m09.v1" ||
    identity.issuer.trim() === "" ||
    identity.subjectId.trim() === ""
  ) {
    throw contextError("unauthenticated");
  }

  let membership: ActorContext | null;
  try {
    membership = await membershipResolver.resolveMembership(identity, tenantHeader, request);
  } catch (error) {
    if (error instanceof MembershipResolutionUnavailableError) {
      throw contextError("dependency_unavailable");
    }
    throw contextError("dependency_unavailable");
  }
  if (
    !membership ||
    membership.contractVersion !== "m09.v1" ||
    membership.issuer !== identity.issuer ||
    membership.subjectId !== identity.subjectId ||
    membership.tenantId.toLowerCase() !== tenantHeader.toLowerCase() ||
    !UUID_PATTERN.test(membership.actorId) ||
    !UUID_PATTERN.test(membership.membershipId)
  ) {
    throw contextError("membership_inactive");
  }

  return Object.freeze({
    contractVersion: "m09.v1",
    issuer: identity.issuer,
    subjectId: membership.subjectId,
    actorId: membership.actorId,
    tenantId: membership.tenantId,
    membershipId: membership.membershipId,
    ...(identity.authenticatedAt ? { authenticatedAt: identity.authenticatedAt } : {}),
    ...(identity.assurance ? { assurance: identity.assurance } : {}),
  });
}

/** Expected malformed/invalid credentials from a trusted protocol adapter. */
export class InvalidCredentialError extends Error {
  constructor() {
    super("The supplied credential is invalid.");
    this.name = "InvalidCredentialError";
  }
}

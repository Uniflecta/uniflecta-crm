import type { FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import type { ServiceDatabase } from "../persistence/database.js";
import { actors, tenantMemberships, tenants } from "../persistence/schema.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifiedIdentity {
  /** Stable subject from a credential already verified by the identity adapter. */
  readonly subjectId: string;
}

export interface ActorContext {
  readonly subjectId: string;
  readonly actorId: string;
  readonly tenantId: string;
  readonly membershipId: string;
}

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
    readonly statusCode: 400 | 401 | 403,
    readonly code: "TENANT_REQUIRED" | "UNAUTHENTICATED" | "TENANT_ACCESS_DENIED",
    message: string,
  ) {
    super(message);
    this.name = "RequestContextError";
  }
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
    throw new RequestContextError(
      400,
      "TENANT_REQUIRED",
      "A valid tenant context is required.",
    );
  }

  const identity = await identityProvider.authenticate(request);
  if (!identity || identity.subjectId.trim() === "") {
    throw new RequestContextError(
      401,
      "UNAUTHENTICATED",
      "Authentication is required.",
    );
  }

  const membership = await membershipResolver.resolveMembership(
    identity.subjectId,
    tenantHeader,
  );
  if (
    !membership ||
    membership.subjectId !== identity.subjectId ||
    membership.tenantId.toLowerCase() !== tenantHeader.toLowerCase() ||
    !UUID_PATTERN.test(membership.actorId) ||
    !UUID_PATTERN.test(membership.membershipId)
  ) {
    throw new RequestContextError(
      403,
      "TENANT_ACCESS_DENIED",
      "The authenticated identity is not a member of this tenant.",
    );
  }

  return Object.freeze({
    subjectId: membership.subjectId,
    actorId: membership.actorId,
    tenantId: membership.tenantId,
    membershipId: membership.membershipId,
  });
}

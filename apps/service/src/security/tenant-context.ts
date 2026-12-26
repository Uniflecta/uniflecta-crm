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
  checkHealth?(signal?: AbortSignal): Promise<void>;
}

export interface TenantMembershipResolver {
  resolveMembership(
    identity: VerifiedIdentity,
    tenantId: string,
    request: FastifyRequest,
  ): Promise<ActorContext | null>;
  checkHealth?(signal?: AbortSignal): Promise<void>;
}

export interface AuthenticatedIdentityProvider {
  authenticate(request: FastifyRequest): Promise<VerifiedIdentity>;
}

/** Resolves only active tenant/actor memberships from the authoritative DB. */
export class DatabaseTenantMembershipResolver
  implements TenantMembershipResolver
{
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async checkHealth(): Promise<void> {
    try {
      await this.database.orm.select({ tenantId: tenants.id }).from(tenants).limit(1);
    } catch {
      throw new MembershipResolutionUnavailableError();
    }
  }

  async resolveMembership(
    identity: VerifiedIdentity,
    tenantId: string,
  ): Promise<ActorContext | null> {
    try {
      const memberships = await this.database.orm
        .select({
          actorId: actors.id,
          tenantId: tenantMemberships.tenantId,
          membershipId: tenantMemberships.id,
          membershipVersion: tenantMemberships.version,
          membershipType: tenantMemberships.membershipType,
          guestExpiresAt: tenantMemberships.guestExpiresAt,
        })
        .from(tenantMemberships)
        .innerJoin(actors, eq(tenantMemberships.actorId, actors.id))
        .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
        .innerJoin(identityProviderLinks, eq(identityProviderLinks.actorId, actors.id))
        .where(
          and(
            eq(identityProviderLinks.issuer, identity.issuer),
            eq(identityProviderLinks.subject, identity.subjectId),
            eq(identityProviderLinks.status, "active"),
            eq(tenantMemberships.tenantId, tenantId),
            eq(actors.status, "active"),
            eq(tenantMemberships.status, "active"),
            sql`(${tenantMemberships.effectiveFrom} <= now())`,
            sql`(${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now())`,
            sql`(${tenantMemberships.membershipType} <> 'guest' OR ${tenantMemberships.guestExpiresAt} > now())`,
            eq(tenants.status, "active"),
          ),
        )
        .limit(2);

      // Resolve identity mapping and membership in one statement so the
      // authority check uses one database snapshot. Never choose an arbitrary
      // actor or membership if the authoritative state is ambiguous.
      if (memberships.length !== 1) return null;

      const [resolved] = memberships;
      return {
        contractVersion: "m09.v1",
        issuer: identity.issuer,
        subjectId: identity.subjectId,
        actorId: resolved.actorId,
        tenantId: resolved.tenantId,
        membershipId: resolved.membershipId,
        membershipVersion: resolved.membershipVersion,
        membershipType: resolved.membershipType as "standard" | "guest",
        ...(resolved.membershipType === "guest" && resolved.guestExpiresAt
          ? { guestExpiresAt: resolved.guestExpiresAt.toISOString() }
          : {}),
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

function isBoundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value === value.trim() && value.length <= maximum &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}

function isVerifiedIdentity(value: unknown): value is VerifiedIdentity {
  if (typeof value !== "object" || value === null) return false;
  const identity = value as Partial<VerifiedIdentity>;
  return identity.contractVersion === "m09.v1" &&
    isBoundedText(identity.issuer, 2048) &&
    isBoundedText(identity.subjectId, 256) &&
    (identity.authenticatedAt === undefined ||
      (typeof identity.authenticatedAt === "string" &&
        Number.isFinite(Date.parse(identity.authenticatedAt)))) &&
    (identity.assurance === undefined || isBoundedText(identity.assurance, 128));
}

function isActorContext(value: unknown): value is ActorContext {
  if (typeof value !== "object" || value === null) return false;
  const membership = value as Partial<ActorContext>;
  return membership.contractVersion === "m09.v1" &&
    isBoundedText(membership.issuer, 2048) &&
    isBoundedText(membership.subjectId, 256) &&
    typeof membership.tenantId === "string" && UUID_PATTERN.test(membership.tenantId) &&
    typeof membership.actorId === "string" && UUID_PATTERN.test(membership.actorId) &&
    typeof membership.membershipId === "string" && UUID_PATTERN.test(membership.membershipId) &&
    (membership.membershipVersion === undefined ||
      (Number.isInteger(membership.membershipVersion) && membership.membershipVersion >= 0)) &&
    (membership.membershipType === undefined || membership.membershipType === "standard" || membership.membershipType === "guest") &&
    (membership.guestExpiresAt === undefined || (typeof membership.guestExpiresAt === "string" && Number.isFinite(Date.parse(membership.guestExpiresAt))));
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
  if (!isVerifiedIdentity(identity)) {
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
    !isActorContext(membership) ||
    membership.issuer !== identity.issuer ||
    membership.subjectId !== identity.subjectId ||
    membership.tenantId.toLowerCase() !== tenantHeader.toLowerCase()
  ) {
    throw contextError("membership_inactive");
  }

  return Object.freeze({
    contractVersion: "m09.v1",
    issuer: identity.issuer,
    subjectId: identity.subjectId,
    actorId: membership.actorId,
    tenantId: membership.tenantId,
    membershipId: membership.membershipId,
    ...(membership.membershipVersion === undefined
      ? {}
      : { membershipVersion: membership.membershipVersion }),
    ...(membership.membershipType === undefined ? {} : { membershipType: membership.membershipType }),
    ...(membership.membershipType === "guest" && membership.guestExpiresAt
      ? { guestExpiresAt: membership.guestExpiresAt }
      : {}),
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

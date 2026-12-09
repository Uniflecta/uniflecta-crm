import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import {
  actors,
  browserSessions,
  guestMembershipScopes,
  identityInvitations,
  identityProviderLinks,
  localCredentials,
  membershipOrganizationAssignments,
  securitySessions,
  tenantMemberships,
  tenants,
} from "../persistence/schema.js";
import type { OperationContext } from "./operation-context.js";
import type { VerifiedIdentity } from "./identity-types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MIN_INVITATION_TTL_MS = 5 * 60_000;
const MAX_INVITATION_TTL_MS = 14 * 24 * 60 * 60_000;

export type IdentityLifecycleAction =
  | "invitation.create"
  | "invitation.accept"
  | "invitation.resend"
  | "invitation.revoke"
  | "membership.suspend"
  | "membership.reactivate"
  | "identity.suspend"
  | "identity.reactivate"
  | "identity.deactivate";

export type IdentityLifecycleEventType =
  | "m09.invitation.created"
  | "m09.invitation.accepted"
  | "m09.invitation.expired"
  | "m09.invitation.resent"
  | "m09.invitation.revoked"
  | "m09.membership.suspended"
  | "m09.membership.reactivated"
  | "m09.identity.suspended"
  | "m09.identity.reactivated"
  | "m09.identity.deactivated";

/** Minimized producer facts. Attribution and scope are supplied separately from trusted context. */
export interface IdentityLifecycleAuditEvent {
  readonly eventId: string;
  readonly eventType: IdentityLifecycleEventType;
  readonly occurredAt: Date;
  readonly subjectActorId: string;
  readonly outcome: "success";
}

export interface IdentityLifecycleAuditSink {
  append(transaction: ServiceTransaction, context: OperationContext, event: IdentityLifecycleAuditEvent): Promise<void>;
}

/** Must evaluate current M09 administration authority for the named tenant/action. */
export interface IdentityLifecycleAuthorizer {
  authorize(
    action: IdentityLifecycleAction,
    tenantId: string,
    subjectActorId: string,
    scope: "tenant" | "global",
    requesterActorId: string,
  ): Promise<boolean>;
}

/** Trusted M09 adapter boundary; client-supplied subject/issuer fields are never accepted here. */
export interface InvitationIdentityVerifier {
  authenticate(request: FastifyRequest): Promise<VerifiedIdentity | null>;
}

export interface InvitationReceipt {
  readonly invitationId: string;
  /** Returned once. Never persist, log, or include this value in an audit event. */
  readonly secret: string;
  readonly expiresAt: string;
}

export class IdentityLifecycleError extends Error {
  constructor(readonly code:
    | "FORBIDDEN"
    | "INVALID_REQUEST"
    | "INVITATION_INVALID"
    | "INVITATION_EXPIRED"
    | "INVITATION_REVOKED"
    | "INVITATION_ALREADY_ACCEPTED"
    | "IDENTITY_NOT_FOUND"
    | "INVALID_TRANSITION"
    | "VERSION_CONFLICT"
    | "DEPENDENCY_UNAVAILABLE") {
    super(code);
    this.name = "IdentityLifecycleError";
  }
}

export interface IdentityLifecycleStore {
  createInvitation(input: {
    readonly context: OperationContext;
    readonly tenantId: string;
    readonly actorId: string;
    readonly secretHash: string;
    readonly expiresAt: Date;
    readonly membershipType?: "standard" | "guest";
    readonly guestExpiresAt?: Date | null;
    readonly event: IdentityLifecycleAuditEvent;
  }): Promise<{ readonly invitationId: string }>;
  acceptInvitation(input: {
    readonly context: OperationContext;
    readonly invitationId: string;
    readonly secretHash: string;
    readonly identity: VerifiedIdentity;
    readonly event: IdentityLifecycleAuditEvent;
  }): Promise<"accepted" | "already-accepted" | "expired">;
  resendInvitation(input: {
    readonly context: OperationContext;
    readonly invitationId: string;
    readonly secretHash: string;
    readonly expiresAt: Date;
    readonly event: IdentityLifecycleAuditEvent;
  }): Promise<string>;
  revokeInvitation(input: {
    readonly context: OperationContext;
    readonly invitationId: string;
    readonly event: IdentityLifecycleAuditEvent;
  }): Promise<void>;
  transitionMembership(input: {
    readonly context: OperationContext;
    readonly tenantId: string;
    readonly membershipId: string;
    readonly to: "suspended" | "active";
    readonly event: IdentityLifecycleAuditEvent;
  }): Promise<string>;
  transitionIdentity(input: {
    readonly context: OperationContext;
    readonly tenantId: string;
    readonly actorId: string;
    readonly to: "suspended" | "active" | "deactivated";
    readonly event: IdentityLifecycleAuditEvent;
  }): Promise<void>;
  findInvitationTenant(invitationId: string): Promise<{ readonly tenantId: string; readonly actorId: string } | null>;
  findMembershipSubject(tenantId: string, membershipId: string): Promise<string | null>;
  identityExistsInTenant(actorId: string, tenantId: string): Promise<boolean>;
}

function ensureUuid(value: string): void {
  if (!UUID_PATTERN.test(value)) throw new IdentityLifecycleError("INVALID_REQUEST");
}

function tokenHash(secret: string): string {
  if (!TOKEN_PATTERN.test(secret)) throw new IdentityLifecycleError("INVALID_REQUEST");
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

function safeHashEqual(actual: string, expected: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(actual) || !/^[0-9a-f]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function validateLifecycleEvent(
  event: IdentityLifecycleAuditEvent,
  expectedType: IdentityLifecycleEventType,
  expectedSubjectActorId: string,
): void {
  if (!event || !UUID_PATTERN.test(event.eventId) || event.eventType !== expectedType ||
    event.subjectActorId !== expectedSubjectActorId || event.outcome !== "success" ||
    !(event.occurredAt instanceof Date) || !Number.isFinite(event.occurredAt.getTime())) {
    throw new IdentityLifecycleError("INVALID_REQUEST");
  }
}

export class IdentityLifecycleService {
  constructor(
    private readonly store: IdentityLifecycleStore,
    private readonly authorizer: IdentityLifecycleAuthorizer,
    private readonly identityVerifier: InvitationIdentityVerifier,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!store || !authorizer || typeof authorizer.authorize !== "function" ||
      !identityVerifier || typeof identityVerifier.authenticate !== "function") {
      throw new IdentityLifecycleError("DEPENDENCY_UNAVAILABLE");
    }
  }

  async invite(context: OperationContext, actorId: string, ttlMs: number, options: { readonly membershipType?: "standard" | "guest"; readonly guestExpiresAt?: Date } = {}): Promise<InvitationReceipt> {
    ensureUuid(actorId);
    const tenantId = requireTenant(context);
    const expiresAt = this.expiry(ttlMs);
    const membershipType = options.membershipType ?? "standard";
    if ((membershipType !== "standard" && membershipType !== "guest") ||
      (membershipType === "guest" && (!(options.guestExpiresAt instanceof Date) || !Number.isFinite(options.guestExpiresAt.getTime()) || options.guestExpiresAt <= expiresAt)) ||
      (membershipType === "standard" && options.guestExpiresAt !== undefined)) throw new IdentityLifecycleError("INVALID_REQUEST");
    await this.authorize(context, "invitation.create", tenantId, actorId);
    const secret = newSecret();
    const event = this.event("m09.invitation.created", actorId);
    const created = await this.callStore(() => this.store.createInvitation({
      context,
      tenantId,
      actorId,
      secretHash: tokenHash(secret),
      expiresAt,
      membershipType,
      guestExpiresAt: options.guestExpiresAt ?? null,
      event,
    }));
    return { invitationId: created.invitationId, secret, expiresAt: expiresAt.toISOString() };
  }

  /** Acceptance can only activate a pre-existing actor's membership after its linked IdP verifies. */
  async accept(
    context: OperationContext,
    invitationId: string,
    secret: string,
    request: FastifyRequest,
  ): Promise<void> {
    ensureUuid(invitationId);
    if (context.actor) throw new IdentityLifecycleError("INVALID_REQUEST");
    const hash = tokenHash(secret);
    let identity: VerifiedIdentity | null;
    try {
      identity = await this.identityVerifier.authenticate(request);
    } catch {
      throw new IdentityLifecycleError("DEPENDENCY_UNAVAILABLE");
    }
    if (!identity || identity.contractVersion !== "m09.v1" || !identity.issuer.trim() || !identity.subjectId.trim()) {
      throw new IdentityLifecycleError("INVITATION_INVALID");
    }
    const target = await this.callStore(() => this.store.findInvitationTenant(invitationId));
    if (!target) throw new IdentityLifecycleError("INVITATION_INVALID");
    const event = this.event("m09.invitation.accepted", target.actorId);
    const result = await this.callStore(() => this.store.acceptInvitation({
      context,
      invitationId,
      secretHash: hash,
      identity,
      event,
    }));
    if (result === "expired") throw new IdentityLifecycleError("INVITATION_EXPIRED");
    // Replayed delivery of the same already-consumed invitation is deliberately idempotent.
    void result;
  }

  async resend(context: OperationContext, invitationId: string, ttlMs: number): Promise<InvitationReceipt> {
    ensureUuid(invitationId);
    const target = await this.callStore(() => this.store.findInvitationTenant(invitationId));
    if (!target) throw new IdentityLifecycleError("INVITATION_INVALID");
    await this.authorize(context, "invitation.resend", target.tenantId, target.actorId);
    const expiresAt = this.expiry(ttlMs);
    const secret = newSecret();
    const newInvitationId = await this.callStore(() => this.store.resendInvitation({
      context,
      invitationId,
      secretHash: tokenHash(secret),
      expiresAt,
      event: this.event("m09.invitation.resent", target.actorId),
    }));
    return { invitationId: newInvitationId, secret, expiresAt: expiresAt.toISOString() };
  }

  async revoke(context: OperationContext, invitationId: string): Promise<void> {
    ensureUuid(invitationId);
    const target = await this.callStore(() => this.store.findInvitationTenant(invitationId));
    if (!target) throw new IdentityLifecycleError("INVITATION_INVALID");
    await this.authorize(context, "invitation.revoke", target.tenantId, target.actorId);
    await this.callStore(() => this.store.revokeInvitation({
      context,
      invitationId,
      event: this.event("m09.invitation.revoked", target.actorId),
    }));
  }

  async suspendMembership(context: OperationContext, membershipId: string): Promise<void> {
    await this.transitionMembership(context, membershipId, "suspended", "membership.suspend", "m09.membership.suspended");
  }

  async reactivateMembership(context: OperationContext, membershipId: string): Promise<void> {
    await this.transitionMembership(context, membershipId, "active", "membership.reactivate", "m09.membership.reactivated");
  }

  async suspendIdentity(context: OperationContext, actorId: string): Promise<void> {
    await this.transitionIdentity(context, actorId, "suspended", "identity.suspend", "m09.identity.suspended");
  }

  async reactivateIdentity(context: OperationContext, actorId: string): Promise<void> {
    await this.transitionIdentity(context, actorId, "active", "identity.reactivate", "m09.identity.reactivated");
  }

  async deactivateIdentity(context: OperationContext, actorId: string): Promise<void> {
    await this.transitionIdentity(context, actorId, "deactivated", "identity.deactivate", "m09.identity.deactivated");
  }

  private async transitionMembership(
    context: OperationContext,
    membershipId: string,
    to: "suspended" | "active",
    action: IdentityLifecycleAction,
    eventType: IdentityLifecycleEventType,
  ): Promise<void> {
    ensureUuid(membershipId);
    const tenantId = requireTenant(context);
    const actorId = await this.callStore(() => this.store.findMembershipSubject(tenantId, membershipId));
    if (!actorId) throw new IdentityLifecycleError("INVALID_TRANSITION");
    await this.authorize(context, action, tenantId, actorId);
    await this.callStore(() => this.store.transitionMembership({
      context,
      tenantId,
      membershipId,
      to,
      event: this.event(eventType, actorId),
    }));
  }

  private async transitionIdentity(
    context: OperationContext,
    actorId: string,
    to: "suspended" | "active" | "deactivated",
    action: IdentityLifecycleAction,
    eventType: IdentityLifecycleEventType,
  ): Promise<void> {
    ensureUuid(actorId);
    const tenantId = requireTenant(context);
    const exists = await this.callStore(() => this.store.identityExistsInTenant(actorId, tenantId));
    if (!exists) throw new IdentityLifecycleError("IDENTITY_NOT_FOUND");
    await this.authorize(context, action, tenantId, actorId);
    await this.callStore(() => this.store.transitionIdentity({
      context,
      tenantId,
      actorId,
      to,
      event: this.event(eventType, actorId),
    }));
  }

  private expiry(ttlMs: number): Date {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < MIN_INVITATION_TTL_MS || ttlMs > MAX_INVITATION_TTL_MS) {
      throw new IdentityLifecycleError("INVALID_REQUEST");
    }
    return new Date(this.clock().getTime() + ttlMs);
  }

  private async authorize(context: OperationContext, action: IdentityLifecycleAction, tenantId: string, actorId: string): Promise<void> {
    try {
      const scope = action === "identity.suspend" || action === "identity.reactivate" || action === "identity.deactivate"
        ? "global"
        : "tenant";
      const requesterActorId = context.actor?.actorId;
      if (!requesterActorId || !await this.authorizer.authorize(action, tenantId, actorId, scope, requesterActorId)) {
        throw new IdentityLifecycleError("FORBIDDEN");
      }
    } catch (error) {
      if (error instanceof IdentityLifecycleError) throw error;
      throw new IdentityLifecycleError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private async callStore<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof IdentityLifecycleError) throw error;
      throw new IdentityLifecycleError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private event(
    eventType: IdentityLifecycleEventType,
    subjectActorId: string,
  ): IdentityLifecycleAuditEvent {
    return Object.freeze({
      eventId: randomUUID(),
      eventType,
      occurredAt: this.clock(),
      subjectActorId,
      outcome: "success",
    });
  }

}

function requireTenant(context: OperationContext): string {
  const tenantId = context.actor?.tenantId;
  if (!tenantId || !UUID_PATTERN.test(tenantId)) throw new IdentityLifecycleError("FORBIDDEN");
  return tenantId;
}

/** PostgreSQL implementation. Audit writes are part of the same transaction as each mutation. */
export class DatabaseIdentityLifecycleStore implements IdentityLifecycleStore {
  constructor(
    private readonly database: ServiceDatabase,
    private readonly audit: IdentityLifecycleAuditSink,
  ) {
    if (!database || !audit || typeof audit.append !== "function") {
      throw new IdentityLifecycleError("DEPENDENCY_UNAVAILABLE");
    }
  }

  async createInvitation(input: Parameters<IdentityLifecycleStore["createInvitation"]>[0]): Promise<{ invitationId: string }> {
    return this.database.transaction(input.context, async (tx) => {
      const creatorActorId = input.context.actor?.actorId;
      if (!creatorActorId || input.context.actor.tenantId !== input.tenantId) throw new IdentityLifecycleError("FORBIDDEN");
      validateLifecycleEvent(input.event, "m09.invitation.created", input.actorId);
      const target = await tx.select({ actorId: actors.id })
        .from(actors)
        .innerJoin(identityProviderLinks, and(
          eq(identityProviderLinks.actorId, actors.id),
          eq(identityProviderLinks.status, "active"),
        ))
        .where(and(eq(actors.id, input.actorId), eq(actors.status, "active")))
        .limit(1);
      if (target.length !== 1) throw new IdentityLifecycleError("IDENTITY_NOT_FOUND");

      const [tenant] = await tx.select({ id: tenants.id }).from(tenants)
        .where(and(eq(tenants.id, input.tenantId), eq(tenants.status, "active"))).limit(1);
      if (!tenant) throw new IdentityLifecycleError("IDENTITY_NOT_FOUND");

      const [creatorMembership] = await tx.select({ id: tenantMemberships.id }).from(tenantMemberships)
        .where(and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.actorId, creatorActorId),
          eq(tenantMemberships.status, "active"),
          sql`${tenantMemberships.effectiveFrom} <= now()`,
          sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
        )).limit(1);
      if (!creatorMembership) throw new IdentityLifecycleError("FORBIDDEN");

      const existing = await tx.select({ id: tenantMemberships.id, status: tenantMemberships.status, version: tenantMemberships.version })
        .from(tenantMemberships)
        .where(and(eq(tenantMemberships.tenantId, input.tenantId), eq(tenantMemberships.actorId, input.actorId)))
        .for("update")
        .limit(1);
      let membershipId: string;
      if (existing.length === 0) {
        const [membership] = await tx.insert(tenantMemberships).values({
          tenantId: input.tenantId,
          actorId: input.actorId,
          status: "invited",
          effectiveFrom: new Date(),
          membershipType: input.membershipType ?? "standard",
          guestExpiresAt: input.guestExpiresAt ?? null,
        }).returning({ id: tenantMemberships.id });
        membershipId = membership.id;
      } else {
        const prior = existing[0];
        if (prior.status !== "invited" && prior.status !== "revoked" && prior.status !== "expired") {
          throw new IdentityLifecycleError("INVALID_TRANSITION");
        }
        const [membership] = await tx.update(tenantMemberships).set({
          status: "invited",
          effectiveFrom: new Date(),
          effectiveUntil: null,
          membershipType: input.membershipType ?? "standard",
          guestExpiresAt: input.guestExpiresAt ?? null,
          version: sql`${tenantMemberships.version} + 1`,
        }).where(and(
          eq(tenantMemberships.tenantId, input.tenantId),
          eq(tenantMemberships.id, prior.id),
          eq(tenantMemberships.status, prior.status),
          eq(tenantMemberships.version, prior.version),
        )).returning({ id: tenantMemberships.id });
        if (!membership) throw new IdentityLifecycleError("VERSION_CONFLICT");
        membershipId = membership.id;
      }
      await tx.update(membershipOrganizationAssignments).set({ status: "revoked", version: sql`${membershipOrganizationAssignments.version} + 1`, updatedAt: new Date() })
        .where(and(
          eq(membershipOrganizationAssignments.tenantId, input.tenantId),
          eq(membershipOrganizationAssignments.membershipId, membershipId),
          eq(membershipOrganizationAssignments.status, "active"),
        ));
      await tx.update(guestMembershipScopes).set({ status: "revoked", version: sql`${guestMembershipScopes.version} + 1`, updatedAt: new Date() })
        .where(and(
          eq(guestMembershipScopes.tenantId, input.tenantId),
          eq(guestMembershipScopes.membershipId, membershipId),
          eq(guestMembershipScopes.status, "active"),
        ));
      await tx.update(identityInvitations).set({ status: "expired", version: sql`${identityInvitations.version} + 1`, updatedAt: new Date() })
        .where(and(eq(identityInvitations.tenantId, input.tenantId), eq(identityInvitations.membershipId, membershipId), eq(identityInvitations.status, "pending")));
      const [invitation] = await tx.insert(identityInvitations).values({
        tenantId: input.tenantId,
        actorId: input.actorId,
        membershipId,
        secretHash: input.secretHash,
        expiresAt: input.expiresAt,
        createdByActorId: creatorActorId,
      }).returning({ id: identityInvitations.id });
      await this.audit.append(tx, input.context, { ...input.event, eventType: "m09.invitation.created" });
      return { invitationId: invitation.id };
    });
  }

  async acceptInvitation(input: Parameters<IdentityLifecycleStore["acceptInvitation"]>[0]): Promise<"accepted" | "already-accepted" | "expired"> {
    return this.database.transaction(input.context, async (tx) => {
      const [row] = await tx.select({
        invitation: identityInvitations,
        tenantStatus: tenants.status,
        actorStatus: actors.status,
      }).from(identityInvitations)
        .innerJoin(tenants, eq(tenants.id, identityInvitations.tenantId))
        .innerJoin(actors, eq(actors.id, identityInvitations.actorId))
        .where(eq(identityInvitations.id, input.invitationId)).for("update").limit(1);
      if (!row || !safeHashEqual(row.invitation.secretHash, input.secretHash)) throw new IdentityLifecycleError("INVITATION_INVALID");
      const invitation = row.invitation;
      if (invitation.status === "accepted") return "already-accepted";
      if (invitation.status === "revoked") throw new IdentityLifecycleError("INVITATION_REVOKED");
      if (invitation.status !== "pending") throw new IdentityLifecycleError("INVITATION_EXPIRED");
      if (invitation.expiresAt <= new Date()) {
        validateLifecycleEvent(input.event, "m09.invitation.accepted", invitation.actorId);
        await tx.update(identityInvitations).set({ status: "expired", version: sql`${identityInvitations.version} + 1`, updatedAt: new Date() })
          .where(and(eq(identityInvitations.id, invitation.id), eq(identityInvitations.status, "pending")));
        await tx.update(tenantMemberships).set({ status: "expired", version: sql`${tenantMemberships.version} + 1` })
          .where(and(
            eq(tenantMemberships.tenantId, invitation.tenantId),
            eq(tenantMemberships.id, invitation.membershipId),
            eq(tenantMemberships.status, "invited"),
          ));
        await this.audit.append(tx, input.context, {
          ...input.event,
          eventId: randomUUID(),
          eventType: "m09.invitation.expired",
          occurredAt: new Date(),
        });
        return "expired";
      }
      if (row.tenantStatus !== "active" || row.actorStatus !== "active") {
        throw new IdentityLifecycleError("INVITATION_INVALID");
      }
      const [invitedMembership] = await tx.select({ membershipType: tenantMemberships.membershipType, guestExpiresAt: tenantMemberships.guestExpiresAt })
        .from(tenantMemberships)
        .where(and(
          eq(tenantMemberships.tenantId, invitation.tenantId),
          eq(tenantMemberships.id, invitation.membershipId),
          eq(tenantMemberships.status, "invited"),
        ))
        .for("share")
        .limit(1);
      if (!invitedMembership || (invitedMembership.membershipType === "guest" && (!invitedMembership.guestExpiresAt || invitedMembership.guestExpiresAt <= new Date()))) {
        throw new IdentityLifecycleError("INVITATION_EXPIRED");
      }
      const matchingLink = await tx.select({ actorId: identityProviderLinks.actorId })
        .from(identityProviderLinks)
        .innerJoin(actors, eq(actors.id, identityProviderLinks.actorId))
        .where(and(
          eq(identityProviderLinks.actorId, invitation.actorId),
          eq(identityProviderLinks.issuer, input.identity.issuer),
          eq(identityProviderLinks.subject, input.identity.subjectId),
          eq(identityProviderLinks.status, "active"),
          eq(actors.status, "active"),
        )).limit(1);
      if (matchingLink.length !== 1) throw new IdentityLifecycleError("INVITATION_INVALID");
      validateLifecycleEvent(input.event, "m09.invitation.accepted", invitation.actorId);
      const [membership] = await tx.update(tenantMemberships).set({
        status: "active",
        effectiveFrom: new Date(),
        effectiveUntil: null,
        version: sql`${tenantMemberships.version} + 1`,
      }).where(and(
        eq(tenantMemberships.tenantId, invitation.tenantId),
        eq(tenantMemberships.id, invitation.membershipId),
        eq(tenantMemberships.actorId, invitation.actorId),
        eq(tenantMemberships.status, "invited"),
      )).returning({ id: tenantMemberships.id });
      if (!membership) throw new IdentityLifecycleError("INVALID_TRANSITION");
      const accepted = await tx.update(identityInvitations).set({
        status: "accepted",
        acceptedAt: new Date(),
        version: sql`${identityInvitations.version} + 1`,
        updatedAt: new Date(),
      }).where(and(eq(identityInvitations.id, invitation.id), eq(identityInvitations.status, "pending")))
        .returning({ id: identityInvitations.id });
      if (accepted.length !== 1) throw new IdentityLifecycleError("VERSION_CONFLICT");
      await this.audit.append(tx, input.context, input.event);
      return "accepted";
    });
  }

  async resendInvitation(input: Parameters<IdentityLifecycleStore["resendInvitation"]>[0]): Promise<string> {
    return this.database.transaction(input.context, async (tx) => {
      const creatorActorId = input.context.actor?.actorId;
      if (!creatorActorId) throw new IdentityLifecycleError("FORBIDDEN");
      const [invitation] = await tx.select().from(identityInvitations).where(eq(identityInvitations.id, input.invitationId)).for("update").limit(1);
      if (!invitation || invitation.status === "revoked") throw new IdentityLifecycleError("INVITATION_INVALID");
      if (input.context.actor?.tenantId !== invitation.tenantId) throw new IdentityLifecycleError("FORBIDDEN");
      if (invitation.status === "accepted") throw new IdentityLifecycleError("INVITATION_ALREADY_ACCEPTED");
      if (invitation.status === "expired" && invitation.expiresAt > new Date()) {
        throw new IdentityLifecycleError("INVALID_TRANSITION");
      }
      const [membership] = await tx.select({ status: tenantMemberships.status }).from(tenantMemberships)
        .where(and(eq(tenantMemberships.tenantId, invitation.tenantId), eq(tenantMemberships.id, invitation.membershipId))).limit(1);
      if (membership?.status !== "invited") throw new IdentityLifecycleError("INVALID_TRANSITION");
      validateLifecycleEvent(input.event, "m09.invitation.resent", invitation.actorId);
      await tx.update(identityInvitations).set({ status: "expired", version: sql`${identityInvitations.version} + 1`, updatedAt: new Date() })
        .where(and(eq(identityInvitations.tenantId, invitation.tenantId), eq(identityInvitations.membershipId, invitation.membershipId), eq(identityInvitations.status, "pending")));
      const [created] = await tx.insert(identityInvitations).values({
        tenantId: invitation.tenantId,
        actorId: invitation.actorId,
        membershipId: invitation.membershipId,
        secretHash: input.secretHash,
        expiresAt: input.expiresAt,
        createdByActorId: creatorActorId,
      }).returning({ id: identityInvitations.id });
      await this.audit.append(tx, input.context, input.event);
      return created.id;
    });
  }

  async revokeInvitation(input: Parameters<IdentityLifecycleStore["revokeInvitation"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const [invitation] = await tx.select().from(identityInvitations).where(eq(identityInvitations.id, input.invitationId)).for("update").limit(1);
      if (!invitation || invitation.status !== "pending") throw new IdentityLifecycleError("INVALID_TRANSITION");
      if (input.context.actor?.tenantId !== invitation.tenantId) throw new IdentityLifecycleError("FORBIDDEN");
      validateLifecycleEvent(input.event, "m09.invitation.revoked", invitation.actorId);
      const [revoked] = await tx.update(identityInvitations).set({
        status: "revoked",
        revokedAt: new Date(),
        version: sql`${identityInvitations.version} + 1`,
        updatedAt: new Date(),
      }).where(and(eq(identityInvitations.id, invitation.id), eq(identityInvitations.status, "pending"))).returning({ id: identityInvitations.id });
      if (!revoked) throw new IdentityLifecycleError("VERSION_CONFLICT");
      await tx.update(tenantMemberships).set({ status: "revoked", version: sql`${tenantMemberships.version} + 1` })
        .where(and(eq(tenantMemberships.tenantId, invitation.tenantId), eq(tenantMemberships.id, invitation.membershipId), eq(tenantMemberships.status, "invited")));
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async transitionMembership(input: Parameters<IdentityLifecycleStore["transitionMembership"]>[0]): Promise<string> {
    return this.database.transaction(input.context, async (tx) => {
      if (input.context.actor?.tenantId !== input.tenantId) throw new IdentityLifecycleError("FORBIDDEN");
      const from = input.to === "suspended" ? "active" : "suspended";
      const [membership] = await tx.update(tenantMemberships).set({
        status: input.to,
        version: sql`${tenantMemberships.version} + 1`,
      }).where(and(
        eq(tenantMemberships.tenantId, input.tenantId),
        eq(tenantMemberships.id, input.membershipId),
        eq(tenantMemberships.status, from),
        ...(input.to === "active"
          ? [
            or(isNull(tenantMemberships.effectiveUntil), gt(tenantMemberships.effectiveUntil, new Date()))!,
            sql`(${tenantMemberships.membershipType} <> 'guest' OR ${tenantMemberships.guestExpiresAt} > now())`,
          ]
          : []),
      )).returning({ actorId: tenantMemberships.actorId });
      if (!membership) throw new IdentityLifecycleError("INVALID_TRANSITION");
      validateLifecycleEvent(
        input.event,
        input.to === "suspended" ? "m09.membership.suspended" : "m09.membership.reactivated",
        membership.actorId,
      );
      if (input.to === "suspended") {
        await tx.update(guestMembershipScopes).set({ status: "revoked", version: sql`${guestMembershipScopes.version} + 1`, updatedAt: new Date() })
          .where(and(
            eq(guestMembershipScopes.tenantId, input.tenantId),
            eq(guestMembershipScopes.membershipId, input.membershipId),
            eq(guestMembershipScopes.status, "active"),
          ));
        // Provider-session references are actor-wide, while browser sessions
        // bind the tenant membership and can be revoked narrowly.
        await tx.update(securitySessions).set({ status: "revoked", revokedAt: new Date(), version: sql`${securitySessions.version} + 1` })
          .where(and(eq(securitySessions.actorId, membership.actorId), eq(securitySessions.status, "active")));
        await tx.update(browserSessions).set({ revokedAt: new Date() })
          .where(and(
            eq(browserSessions.actorId, membership.actorId),
            eq(browserSessions.tenantId, input.tenantId),
            eq(browserSessions.membershipId, input.membershipId),
            isNull(browserSessions.revokedAt),
          ));
      }
      await this.audit.append(tx, input.context, input.event);
      return membership.actorId;
    });
  }

  async transitionIdentity(input: Parameters<IdentityLifecycleStore["transitionIdentity"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      if (input.context.actor?.tenantId !== input.tenantId) throw new IdentityLifecycleError("FORBIDDEN");
      const allowedFrom = input.to === "active"
        ? eq(actors.status, "suspended")
        : input.to === "deactivated"
          ? or(eq(actors.status, "active"), eq(actors.status, "suspended"))
          : eq(actors.status, "active");
      const [actor] = await tx.update(actors).set({
        status: input.to,
        securityVersion: sql`${actors.securityVersion} + 1`,
      }).where(and(eq(actors.id, input.actorId), allowedFrom)).returning({ id: actors.id });
      if (!actor) throw new IdentityLifecycleError("INVALID_TRANSITION");
      validateLifecycleEvent(
        input.event,
        input.to === "suspended" ? "m09.identity.suspended" : input.to === "active" ? "m09.identity.reactivated" : "m09.identity.deactivated",
        input.actorId,
      );
      if (input.to === "deactivated") {
        await tx.update(tenantMemberships).set({ status: "revoked", version: sql`${tenantMemberships.version} + 1` })
          .where(and(eq(tenantMemberships.actorId, input.actorId), or(eq(tenantMemberships.status, "active"), eq(tenantMemberships.status, "suspended"), eq(tenantMemberships.status, "invited"))));
        await tx.update(localCredentials).set({ status: "revoked", version: sql`${localCredentials.version} + 1`, updatedAt: new Date() })
          .where(and(eq(localCredentials.actorId, input.actorId), eq(localCredentials.status, "active")));
      }
      if (input.to !== "active") {
        await tx.update(securitySessions).set({ status: "revoked", revokedAt: new Date(), version: sql`${securitySessions.version} + 1` })
          .where(and(eq(securitySessions.actorId, input.actorId), eq(securitySessions.status, "active")));
        await tx.update(browserSessions).set({ revokedAt: new Date() })
          .where(and(eq(browserSessions.actorId, input.actorId), isNull(browserSessions.revokedAt)));
      }
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async findInvitationTenant(invitationId: string): Promise<{ tenantId: string; actorId: string } | null> {
    const [row] = await this.database.orm.select({ tenantId: identityInvitations.tenantId, actorId: identityInvitations.actorId })
      .from(identityInvitations).where(eq(identityInvitations.id, invitationId)).limit(1);
    return row ?? null;
  }

  async findMembershipSubject(tenantId: string, membershipId: string): Promise<string | null> {
    const [row] = await this.database.orm.select({ actorId: tenantMemberships.actorId }).from(tenantMemberships)
      .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.id, membershipId))).limit(1);
    return row?.actorId ?? null;
  }

  async identityExistsInTenant(actorId: string, tenantId: string): Promise<boolean> {
    const [row] = await this.database.orm.select({ actorId: tenantMemberships.actorId }).from(tenantMemberships)
      .where(and(eq(tenantMemberships.actorId, actorId), eq(tenantMemberships.tenantId, tenantId))).limit(1);
    return row !== undefined;
  }
}

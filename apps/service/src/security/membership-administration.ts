import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { AuditAppendService, AuditEventRegistry } from "../modules/audit/append.js";
import { Type } from "@fastify/type-provider-typebox";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import {
  businessUnits,
  departments,
  guestMembershipScopes,
  membershipOrganizationAssignments,
  tenantMemberships,
  tenants,
  teams,
  territories,
} from "../persistence/schema.js";
import type { OperationContext } from "./operation-context.js";
import type { ActorContext } from "./identity-types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORGANIZATION_KINDS = ["team", "business_unit", "department", "territory"] as const;
const GUEST_SCOPE_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
const ACTION_PATTERN = /^[a-z][a-z0-9._:-]{0,63}$/;
export type MembershipOrganizationKind = typeof ORGANIZATION_KINDS[number];
export type MembershipKind = "standard" | "guest";

export interface ManagedMembership {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly status: "invited" | "active" | "suspended" | "expired" | "revoked";
  readonly membershipType: MembershipKind;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly guestExpiresAt: string | null;
  readonly version: number;
}

export interface MembershipOrganizationAssignment {
  readonly id: string;
  readonly membershipId: string;
  readonly organizationKind: MembershipOrganizationKind;
  readonly organizationId: string;
  readonly status: "active" | "ended" | "revoked" | "expired";
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly version: number;
}

export interface GuestMembershipScope {
  readonly id: string;
  readonly membershipId: string;
  readonly resourceType: string;
  readonly action: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly version: number;
}

export type MembershipAdministrationAction =
  | "membership.create"
  | "membership.update"
  | "membership.suspend"
  | "membership.reactivate"
  | "membership.assignment.create"
  | "membership.assignment.end"
  | "membership.guest_scope.create"
  | "membership.guest_scope.revoke";

export interface MembershipAdministrationAuthorizer {
  authorize(input: { readonly action: MembershipAdministrationAction; readonly actor: ActorContext; readonly tenantId: string; readonly subjectActorId: string }): Promise<boolean>;
}

export interface MembershipAuditEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: Date;
  readonly subjectId: string;
}

export interface MembershipAuditSink {
  append(transaction: ServiceTransaction, context: OperationContext, event: MembershipAuditEvent): Promise<void>;
}

const membershipEventTypes = [
  "m09.membership.created", "m09.membership.updated", "m09.membership.suspended", "m09.membership.reactivated",
  "m09.membership.assignment.created", "m09.membership.assignment.ended",
  "m09.membership.guest_scope.created", "m09.membership.guest_scope.revoked",
] as const;

export const membershipAdministrationAuditRegistry = new AuditEventRegistry(membershipEventTypes.map((eventType) => ({
  eventType,
  category: "administration" as const,
  operation: eventType.split(".").slice(-2).join("_"),
  subjectType: eventType.includes("assignment") ? "membership_organization_assignment" : eventType.includes("guest_scope") ? "guest_membership_scope" : "tenant_membership",
  sourceKind: "api" as const,
  detailsSchema: Type.Object({}, { additionalProperties: false }),
})));

export class DatabaseMembershipAuditSink implements MembershipAuditSink {
  constructor(private readonly appendService: AuditAppendService) {
    if (!appendService || typeof appendService.append !== "function") throw new MembershipAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  async append(transaction: ServiceTransaction, context: OperationContext, event: MembershipAuditEvent): Promise<void> {
    await this.appendService.append(transaction, context, {
      eventType: event.eventType, eventId: event.eventId, occurredAt: event.occurredAt.toISOString(),
      subjectId: event.subjectId, outcomeStatus: "success", details: {},
    });
  }
}

export class MembershipAdministrationError extends Error {
  constructor(readonly code: "FORBIDDEN" | "INVALID_REQUEST" | "NOT_FOUND" | "INVALID_TRANSITION" | "VERSION_CONFLICT" | "DEPENDENCY_UNAVAILABLE") {
    super(code);
    this.name = "MembershipAdministrationError";
  }
}

function requireActor(context: OperationContext): ActorContext {
  const actor = context.actor;
  if (!actor || !UUID_PATTERN.test(actor.actorId) || !UUID_PATTERN.test(actor.tenantId)) throw new MembershipAdministrationError("FORBIDDEN");
  return actor;
}

function validatePeriod(from: Date, until: Date | null): void {
  if (!Number.isFinite(from.getTime()) || (until !== null && (!Number.isFinite(until.getTime()) || until <= from))) {
    throw new MembershipAdministrationError("INVALID_REQUEST");
  }
}

function validateVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1) throw new MembershipAdministrationError("INVALID_REQUEST");
}

function validateEvent(event: MembershipAuditEvent, expectedType: string, subjectId: string): void {
  if (!event || !UUID_PATTERN.test(event.eventId) || event.eventType !== expectedType || event.subjectId !== subjectId || !Number.isFinite(event.occurredAt.getTime())) {
    throw new MembershipAdministrationError("INVALID_REQUEST");
  }
}

function mapMembership(row: typeof tenantMemberships.$inferSelect): ManagedMembership {
  return Object.freeze({
    id: row.id, tenantId: row.tenantId, actorId: row.actorId,
    status: row.status as ManagedMembership["status"], membershipType: row.membershipType as MembershipKind,
    effectiveFrom: row.effectiveFrom.toISOString(), effectiveUntil: row.effectiveUntil?.toISOString() ?? null,
    guestExpiresAt: row.guestExpiresAt?.toISOString() ?? null, version: row.version,
  });
}

function mapAssignment(row: typeof membershipOrganizationAssignments.$inferSelect): MembershipOrganizationAssignment {
  return Object.freeze({ id: row.id, membershipId: row.membershipId, organizationKind: row.organizationKind as MembershipOrganizationKind,
    organizationId: row.organizationId, status: row.status as MembershipOrganizationAssignment["status"],
    effectiveFrom: row.effectiveFrom.toISOString(), effectiveUntil: row.effectiveUntil?.toISOString() ?? null, version: row.version });
}

function mapGuestScope(row: typeof guestMembershipScopes.$inferSelect): GuestMembershipScope {
  return Object.freeze({ id: row.id, membershipId: row.membershipId, resourceType: row.resourceType, action: row.action,
    effectiveFrom: row.effectiveFrom.toISOString(), effectiveUntil: row.effectiveUntil?.toISOString() ?? null, version: row.version });
}

function organizationTable(kind: MembershipOrganizationKind) {
  switch (kind) {
    case "team": return teams;
    case "business_unit": return businessUnits;
    case "department": return departments;
    case "territory": return territories;
  }
}

export class MembershipAdministrationService {
  constructor(
    private readonly store: DatabaseMembershipAdministrationStore,
    private readonly authorizer: MembershipAdministrationAuthorizer,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!store || !authorizer || typeof authorizer.authorize !== "function") throw new MembershipAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  async createMembership(context: OperationContext, input: { actorId: string; type?: MembershipKind; effectiveFrom: Date; effectiveUntil?: Date | null; guestExpiresAt?: Date }): Promise<ManagedMembership> {
    const actor = requireActor(context);
    const type = input.type ?? "standard";
    const until = input.effectiveUntil ?? null;
    validatePeriod(input.effectiveFrom, until);
    if (!UUID_PATTERN.test(input.actorId) || (type !== "standard" && type !== "guest") ||
      (type === "guest" && (!(input.guestExpiresAt instanceof Date) || !Number.isFinite(input.guestExpiresAt.getTime()) || input.guestExpiresAt <= this.clock() || input.guestExpiresAt <= input.effectiveFrom || (until !== null && input.guestExpiresAt > until))) ||
      (type === "standard" && input.guestExpiresAt !== undefined)) throw new MembershipAdministrationError("INVALID_REQUEST");
    await this.authorize(context, "membership.create", input.actorId);
    return this.call(() => this.store.createMembership({ context, actorId: input.actorId, type, effectiveFrom: input.effectiveFrom, effectiveUntil: until,
      guestExpiresAt: input.guestExpiresAt ?? null, event: this.event("m09.membership.created", input.actorId) }));
  }

  async updateMembership(context: OperationContext, input: { membershipId: string; version: number; effectiveFrom: Date; effectiveUntil: Date | null; guestExpiresAt?: Date | null }): Promise<ManagedMembership> {
    requireActor(context);
    if (!UUID_PATTERN.test(input.membershipId)) throw new MembershipAdministrationError("INVALID_REQUEST");
    validateVersion(input.version);
    validatePeriod(input.effectiveFrom, input.effectiveUntil);
    const target = await this.call(() => this.store.findMembership(context.actor!.tenantId, input.membershipId));
    if (!target) throw new MembershipAdministrationError("NOT_FOUND");
    const guestExpiresAt = input.guestExpiresAt ?? null;
    if ((target.membershipType === "guest" && (!guestExpiresAt || guestExpiresAt <= this.clock() || guestExpiresAt <= input.effectiveFrom || (input.effectiveUntil && guestExpiresAt > input.effectiveUntil))) ||
      (target.membershipType === "standard" && input.guestExpiresAt !== undefined)) throw new MembershipAdministrationError("INVALID_REQUEST");
    await this.authorize(context, "membership.update", target.actorId);
    return this.call(() => this.store.updateMembership({ context, membershipId: input.membershipId, version: input.version, effectiveFrom: input.effectiveFrom,
      effectiveUntil: input.effectiveUntil, guestExpiresAt, event: this.event("m09.membership.updated", target.actorId) }));
  }

  async suspendMembership(context: OperationContext, membershipId: string, version: number): Promise<void> {
    await this.transition(context, membershipId, version, "suspended", "membership.suspend");
  }

  async reactivateMembership(context: OperationContext, membershipId: string, version: number): Promise<void> {
    await this.transition(context, membershipId, version, "active", "membership.reactivate");
  }

  async assignOrganization(context: OperationContext, input: { membershipId: string; organizationKind: MembershipOrganizationKind; organizationId: string; effectiveFrom: Date; effectiveUntil?: Date | null }): Promise<MembershipOrganizationAssignment> {
    requireActor(context);
    const until = input.effectiveUntil ?? null;
    validatePeriod(input.effectiveFrom, until);
    if (!UUID_PATTERN.test(input.membershipId) || !UUID_PATTERN.test(input.organizationId) || !(ORGANIZATION_KINDS as readonly string[]).includes(input.organizationKind)) throw new MembershipAdministrationError("INVALID_REQUEST");
    const target = await this.call(() => this.store.findMembership(context.actor!.tenantId, input.membershipId));
    if (!target) throw new MembershipAdministrationError("NOT_FOUND");
    await this.authorize(context, "membership.assignment.create", target.actorId);
    return this.call(() => this.store.assignOrganization({ context, membershipId: input.membershipId, organizationKind: input.organizationKind,
      organizationId: input.organizationId, effectiveFrom: input.effectiveFrom, effectiveUntil: until,
      event: this.event("m09.membership.assignment.created", input.membershipId) }));
  }

  async endOrganizationAssignment(context: OperationContext, assignmentId: string, version: number, effectiveUntil = this.clock()): Promise<void> {
    const actor = requireActor(context);
    if (!UUID_PATTERN.test(assignmentId) || !Number.isFinite(effectiveUntil.getTime())) throw new MembershipAdministrationError("INVALID_REQUEST");
    validateVersion(version);
    const target = await this.call(() => this.store.findAssignment(actor.tenantId, assignmentId));
    if (!target) throw new MembershipAdministrationError("NOT_FOUND");
    await this.authorize(context, "membership.assignment.end", target.actorId);
    await this.call(() => this.store.endAssignment({ context, assignmentId, version, effectiveUntil, event: this.event("m09.membership.assignment.ended", assignmentId) }));
  }

  async grantGuestScope(context: OperationContext, input: { membershipId: string; resourceType: string; action: string; effectiveFrom: Date; effectiveUntil?: Date | null }): Promise<GuestMembershipScope> {
    requireActor(context);
    const until = input.effectiveUntil ?? null;
    validatePeriod(input.effectiveFrom, until);
    if (!UUID_PATTERN.test(input.membershipId) || !GUEST_SCOPE_PATTERN.test(input.resourceType) || !ACTION_PATTERN.test(input.action)) throw new MembershipAdministrationError("INVALID_REQUEST");
    const target = await this.call(() => this.store.findMembership(context.actor!.tenantId, input.membershipId));
    if (!target) throw new MembershipAdministrationError("NOT_FOUND");
    if (target.membershipType !== "guest") throw new MembershipAdministrationError("INVALID_TRANSITION");
    await this.authorize(context, "membership.guest_scope.create", target.actorId);
    return this.call(() => this.store.grantGuestScope({ context, membershipId: input.membershipId, resourceType: input.resourceType, action: input.action,
      effectiveFrom: input.effectiveFrom, effectiveUntil: until, event: this.event("m09.membership.guest_scope.created", input.membershipId) }));
  }

  async revokeGuestScope(context: OperationContext, scopeId: string, version: number): Promise<void> {
    const actor = requireActor(context);
    if (!UUID_PATTERN.test(scopeId)) throw new MembershipAdministrationError("INVALID_REQUEST");
    validateVersion(version);
    const target = await this.call(() => this.store.findGuestScope(actor.tenantId, scopeId));
    if (!target) throw new MembershipAdministrationError("NOT_FOUND");
    await this.authorize(context, "membership.guest_scope.revoke", target.actorId);
    await this.call(() => this.store.revokeGuestScope({ context, scopeId, version, event: this.event("m09.membership.guest_scope.revoked", scopeId) }));
  }

  /** Guest authorization is an exact resource/action match; missing scope always denies. */
  async isGuestScopeAllowed(context: OperationContext, membershipId: string, resourceType: string, action: string): Promise<boolean> {
    const actor = requireActor(context);
    if (membershipId !== actor.membershipId || !UUID_PATTERN.test(membershipId) || !GUEST_SCOPE_PATTERN.test(resourceType) || !ACTION_PATTERN.test(action)) return false;
    try { return await this.store.isGuestScopeAllowed(actor.tenantId, membershipId, resourceType, action, this.clock()); }
    catch { throw new MembershipAdministrationError("DEPENDENCY_UNAVAILABLE"); }
  }

  async requireGuestScope(context: OperationContext, resourceType: string, action: string): Promise<void> {
    const membershipId = requireActor(context).membershipId;
    if (!await this.isGuestScopeAllowed(context, membershipId, resourceType, action)) throw new MembershipAdministrationError("FORBIDDEN");
  }

  private async transition(context: OperationContext, membershipId: string, version: number, to: "active" | "suspended", action: "membership.suspend" | "membership.reactivate"): Promise<void> {
    const actor = requireActor(context);
    if (!UUID_PATTERN.test(membershipId)) throw new MembershipAdministrationError("INVALID_REQUEST");
    validateVersion(version);
    const target = await this.call(() => this.store.findMembership(actor.tenantId, membershipId));
    if (!target) throw new MembershipAdministrationError("NOT_FOUND");
    if (to === "active" && (target.effectiveUntil !== null && Date.parse(target.effectiveUntil) <= this.clock().getTime() ||
      target.membershipType === "guest" && (!target.guestExpiresAt || Date.parse(target.guestExpiresAt) <= this.clock().getTime()))) {
      throw new MembershipAdministrationError("INVALID_TRANSITION");
    }
    await this.authorize(context, action, target.actorId);
    await this.call(() => this.store.transitionMembership({ context, membershipId, version, to, event: this.event(to === "active" ? "m09.membership.reactivated" : "m09.membership.suspended", target.actorId) }));
  }

  private async authorize(context: OperationContext, action: MembershipAdministrationAction, subjectActorId: string): Promise<void> {
    const actor = requireActor(context);
    try {
      if (!await this.authorizer.authorize({ action, actor, tenantId: actor.tenantId, subjectActorId })) throw new MembershipAdministrationError("FORBIDDEN");
    } catch (error) {
      if (error instanceof MembershipAdministrationError) throw error;
      throw new MembershipAdministrationError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) { if (error instanceof MembershipAdministrationError) throw error; throw new MembershipAdministrationError("DEPENDENCY_UNAVAILABLE"); }
  }

  private event(eventType: string, subjectId: string): MembershipAuditEvent {
    return Object.freeze({ eventId: randomUUID(), eventType, occurredAt: this.clock(), subjectId });
  }
}

/** PostgreSQL store. Every mutation and the required M15 append share one transaction. */
export class DatabaseMembershipAdministrationStore {
  constructor(private readonly database: ServiceDatabase, private readonly audit: MembershipAuditSink) {
    if (!database || !audit || typeof audit.append !== "function") throw new MembershipAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  async findMembership(tenantId: string, membershipId: string): Promise<(ManagedMembership & { readonly actorId: string }) | null> {
    const [row] = await this.database.orm.select().from(tenantMemberships).where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.id, membershipId))).limit(1);
    return row ? { ...mapMembership(row), actorId: row.actorId } : null;
  }

  async findAssignment(tenantId: string, assignmentId: string): Promise<{ readonly actorId: string } | null> {
    const [row] = await this.database.orm.select({ actorId: tenantMemberships.actorId }).from(membershipOrganizationAssignments)
      .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, membershipOrganizationAssignments.tenantId), eq(tenantMemberships.id, membershipOrganizationAssignments.membershipId)))
      .where(and(eq(membershipOrganizationAssignments.tenantId, tenantId), eq(membershipOrganizationAssignments.id, assignmentId))).limit(1);
    return row ?? null;
  }

  async findGuestScope(tenantId: string, scopeId: string): Promise<{ readonly actorId: string } | null> {
    const [row] = await this.database.orm.select({ actorId: tenantMemberships.actorId }).from(guestMembershipScopes)
      .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, guestMembershipScopes.tenantId), eq(tenantMemberships.id, guestMembershipScopes.membershipId)))
      .where(and(eq(guestMembershipScopes.tenantId, tenantId), eq(guestMembershipScopes.id, scopeId))).limit(1);
    return row ?? null;
  }

  async createMembership(input: { context: OperationContext; actorId: string; type: MembershipKind; effectiveFrom: Date; effectiveUntil: Date | null; guestExpiresAt: Date | null; event: MembershipAuditEvent }): Promise<ManagedMembership> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId: requester } = requireActor(input.context);
      validateEvent(input.event, "m09.membership.created", input.actorId);
      await this.assertTenant(tx, tenantId);
      await this.assertActiveRequester(tx, tenantId, requester);
      const [row] = await tx.insert(tenantMemberships).values({ tenantId, actorId: input.actorId, status: "invited", membershipType: input.type,
        effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil, guestExpiresAt: input.guestExpiresAt })
        .returning();
      await this.audit.append(tx, input.context, input.event);
      return mapMembership(row);
    });
  }

  async updateMembership(input: { context: OperationContext; membershipId: string; version: number; effectiveFrom: Date; effectiveUntil: Date | null; guestExpiresAt: Date | null; event: MembershipAuditEvent }): Promise<ManagedMembership> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId } = requireActor(input.context);
      validateEvent(input.event, "m09.membership.updated", input.event.subjectId);
      await this.assertActiveRequester(tx, tenantId, actorId);
      const current = await this.lockMembership(tx, tenantId, input.membershipId);
      if (!current) throw new MembershipAdministrationError("NOT_FOUND");
      if (input.event.subjectId !== current.actorId) throw new MembershipAdministrationError("INVALID_REQUEST");
      if (current.version !== input.version) throw new MembershipAdministrationError("VERSION_CONFLICT");
      if (current.membershipType === "guest" && input.guestExpiresAt) {
        const invalidGuestScopeBounds = [
          sql`${guestMembershipScopes.effectiveFrom} < ${input.effectiveFrom}`,
          sql`${guestMembershipScopes.effectiveFrom} >= ${input.guestExpiresAt}`,
          or(isNull(guestMembershipScopes.effectiveUntil), gt(guestMembershipScopes.effectiveUntil, input.guestExpiresAt))!,
          ...(input.effectiveUntil ? [or(
            sql`${guestMembershipScopes.effectiveFrom} >= ${input.effectiveUntil}`,
            isNull(guestMembershipScopes.effectiveUntil),
            gt(guestMembershipScopes.effectiveUntil, input.effectiveUntil),
          )!] : []),
        ];
        await tx.update(guestMembershipScopes).set({ status: "revoked", version: sql`${guestMembershipScopes.version} + 1`, updatedAt: new Date() })
          .where(and(eq(guestMembershipScopes.tenantId, tenantId), eq(guestMembershipScopes.membershipId, input.membershipId), eq(guestMembershipScopes.status, "active"),
            or(...invalidGuestScopeBounds)));
      }
      const invalidAssignmentBounds = [
        sql`${membershipOrganizationAssignments.effectiveFrom} < ${input.effectiveFrom}`,
        ...(input.effectiveUntil ? [or(
          sql`${membershipOrganizationAssignments.effectiveFrom} >= ${input.effectiveUntil}`,
          isNull(membershipOrganizationAssignments.effectiveUntil),
          gt(membershipOrganizationAssignments.effectiveUntil, input.effectiveUntil),
        )!] : []),
      ];
      await tx.update(membershipOrganizationAssignments).set({ status: "revoked", version: sql`${membershipOrganizationAssignments.version} + 1`, updatedAt: new Date() })
        .where(and(eq(membershipOrganizationAssignments.tenantId, tenantId), eq(membershipOrganizationAssignments.membershipId, input.membershipId), eq(membershipOrganizationAssignments.status, "active"),
          or(...invalidAssignmentBounds)));
      const [row] = await tx.update(tenantMemberships).set({ effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil,
        guestExpiresAt: input.guestExpiresAt, version: sql`${tenantMemberships.version} + 1` })
        .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.id, input.membershipId), eq(tenantMemberships.version, input.version)))
        .returning();
      if (!row) throw new MembershipAdministrationError("VERSION_CONFLICT");
      await this.audit.append(tx, input.context, input.event);
      return mapMembership(row);
    });
  }

  async transitionMembership(input: { context: OperationContext; membershipId: string; version: number; to: "active" | "suspended"; event: MembershipAuditEvent }): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId } = requireActor(input.context);
      const from = input.to === "active" ? "suspended" : "active";
      validateEvent(input.event, input.to === "active" ? "m09.membership.reactivated" : "m09.membership.suspended", input.event.subjectId);
      await this.assertActiveRequester(tx, tenantId, actorId);
      const current = await this.lockMembership(tx, tenantId, input.membershipId);
      if (!current) throw new MembershipAdministrationError("NOT_FOUND");
      if (current.actorId !== input.event.subjectId) throw new MembershipAdministrationError("INVALID_REQUEST");
      const [changed] = await tx.update(tenantMemberships).set({ status: input.to, version: sql`${tenantMemberships.version} + 1` })
        .where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.id, input.membershipId), eq(tenantMemberships.status, from), eq(tenantMemberships.version, input.version),
          ...(input.to === "active" ? [
            or(isNull(tenantMemberships.effectiveUntil), gt(tenantMemberships.effectiveUntil, new Date()))!,
            sql`(${tenantMemberships.membershipType} <> 'guest' OR ${tenantMemberships.guestExpiresAt} > now())`,
          ] : [])))
        .returning({ id: tenantMemberships.id });
      if (!changed) throw new MembershipAdministrationError("VERSION_CONFLICT");
      if (input.to === "suspended") {
        await tx.update(guestMembershipScopes).set({ status: "revoked", version: sql`${guestMembershipScopes.version} + 1`, updatedAt: new Date() })
          .where(and(eq(guestMembershipScopes.tenantId, tenantId), eq(guestMembershipScopes.membershipId, input.membershipId), eq(guestMembershipScopes.status, "active")));
      }
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async assignOrganization(input: { context: OperationContext; membershipId: string; organizationKind: MembershipOrganizationKind; organizationId: string; effectiveFrom: Date; effectiveUntil: Date | null; event: MembershipAuditEvent }): Promise<MembershipOrganizationAssignment> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId } = requireActor(input.context);
      validateEvent(input.event, "m09.membership.assignment.created", input.membershipId);
      await this.assertActiveRequester(tx, tenantId, actorId);
      const membership = await this.lockMembership(tx, tenantId, input.membershipId);
      if (!membership || membership.status === "revoked" || membership.status === "expired") throw new MembershipAdministrationError("INVALID_TRANSITION");
      if (input.effectiveFrom < membership.effectiveFrom || (membership.effectiveUntil && (!input.effectiveUntil || input.effectiveUntil > membership.effectiveUntil))) {
        throw new MembershipAdministrationError("INVALID_REQUEST");
      }
      const organization = organizationTable(input.organizationKind);
      const [node] = await tx.select({ id: organization.id }).from(organization).where(and(eq(organization.tenantId, tenantId), eq(organization.id, input.organizationId), eq(organization.status, "active"))).limit(1);
      if (!node) throw new MembershipAdministrationError("NOT_FOUND");
      const [row] = await tx.insert(membershipOrganizationAssignments).values({ tenantId, membershipId: input.membershipId, organizationKind: input.organizationKind,
        organizationId: input.organizationId, effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil, createdByActorId: actorId }).returning();
      await this.audit.append(tx, input.context, input.event);
      return mapAssignment(row);
    });
  }

  async endAssignment(input: { context: OperationContext; assignmentId: string; version: number; effectiveUntil: Date; event: MembershipAuditEvent }): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId } = requireActor(input.context);
      validateEvent(input.event, "m09.membership.assignment.ended", input.assignmentId);
      await this.assertActiveRequester(tx, tenantId, actorId);
      const [current] = await tx.select({ effectiveFrom: membershipOrganizationAssignments.effectiveFrom }).from(membershipOrganizationAssignments)
        .where(and(eq(membershipOrganizationAssignments.tenantId, tenantId), eq(membershipOrganizationAssignments.id, input.assignmentId))).for("update").limit(1);
      if (!current) throw new MembershipAdministrationError("NOT_FOUND");
      if (input.effectiveUntil <= current.effectiveFrom) throw new MembershipAdministrationError("INVALID_REQUEST");
      const [row] = await tx.update(membershipOrganizationAssignments).set({ status: "ended", effectiveUntil: input.effectiveUntil,
        version: sql`${membershipOrganizationAssignments.version} + 1`, updatedAt: new Date() })
        .where(and(eq(membershipOrganizationAssignments.tenantId, tenantId), eq(membershipOrganizationAssignments.id, input.assignmentId), eq(membershipOrganizationAssignments.status, "active"), eq(membershipOrganizationAssignments.version, input.version))).returning({ id: membershipOrganizationAssignments.id });
      if (!row) throw new MembershipAdministrationError("VERSION_CONFLICT");
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async grantGuestScope(input: { context: OperationContext; membershipId: string; resourceType: string; action: string; effectiveFrom: Date; effectiveUntil: Date | null; event: MembershipAuditEvent }): Promise<GuestMembershipScope> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId } = requireActor(input.context);
      validateEvent(input.event, "m09.membership.guest_scope.created", input.membershipId);
      await this.assertActiveRequester(tx, tenantId, actorId);
      const membership = await this.lockMembership(tx, tenantId, input.membershipId);
      if (!membership || membership.membershipType !== "guest" || membership.status === "revoked" || membership.status === "expired" || !membership.guestExpiresAt ||
        input.effectiveFrom < membership.effectiveFrom || membership.guestExpiresAt <= input.effectiveFrom ||
        (membership.effectiveUntil && (!input.effectiveUntil || input.effectiveUntil > membership.effectiveUntil)) ||
        (input.effectiveUntil && input.effectiveUntil > membership.guestExpiresAt)) throw new MembershipAdministrationError("INVALID_TRANSITION");
      const [row] = await tx.insert(guestMembershipScopes).values({ tenantId, membershipId: input.membershipId, resourceType: input.resourceType, action: input.action,
        effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil, createdByActorId: actorId }).returning();
      await this.audit.append(tx, input.context, input.event);
      return mapGuestScope(row);
    });
  }

  async revokeGuestScope(input: { context: OperationContext; scopeId: string; version: number; event: MembershipAuditEvent }): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const { tenantId, actorId } = requireActor(input.context);
      validateEvent(input.event, "m09.membership.guest_scope.revoked", input.scopeId);
      await this.assertActiveRequester(tx, tenantId, actorId);
      const [row] = await tx.update(guestMembershipScopes).set({ status: "revoked", version: sql`${guestMembershipScopes.version} + 1`, updatedAt: new Date() })
        .where(and(eq(guestMembershipScopes.tenantId, tenantId), eq(guestMembershipScopes.id, input.scopeId), eq(guestMembershipScopes.status, "active"), eq(guestMembershipScopes.version, input.version))).returning({ id: guestMembershipScopes.id });
      if (!row) throw new MembershipAdministrationError("VERSION_CONFLICT");
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async isGuestScopeAllowed(tenantId: string, membershipId: string, resourceType: string, action: string, now: Date): Promise<boolean> {
    const [row] = await this.database.orm.select({ id: guestMembershipScopes.id }).from(guestMembershipScopes)
      .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, guestMembershipScopes.tenantId), eq(tenantMemberships.id, guestMembershipScopes.membershipId)))
      .innerJoin(tenants, eq(tenants.id, tenantMemberships.tenantId))
      .where(and(eq(guestMembershipScopes.tenantId, tenantId), eq(guestMembershipScopes.membershipId, membershipId), eq(guestMembershipScopes.resourceType, resourceType), eq(guestMembershipScopes.action, action), eq(guestMembershipScopes.status, "active"),
        eq(tenantMemberships.membershipType, "guest"), eq(tenantMemberships.status, "active"), eq(tenants.status, "active"),
        sql`${guestMembershipScopes.effectiveFrom} <= ${now}`, or(isNull(guestMembershipScopes.effectiveUntil), gt(guestMembershipScopes.effectiveUntil, now)),
        sql`${tenantMemberships.effectiveFrom} <= ${now}`, or(isNull(tenantMemberships.effectiveUntil), gt(tenantMemberships.effectiveUntil, now)), gt(tenantMemberships.guestExpiresAt, now))).limit(1);
    return !!row;
  }

  private async lockMembership(tx: ServiceTransaction, tenantId: string, membershipId: string) {
    const [row] = await tx.select().from(tenantMemberships).where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.id, membershipId))).for("update").limit(1);
    return row;
  }

  private async assertTenant(tx: ServiceTransaction, tenantId: string): Promise<void> {
    const [row] = await tx.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, "active"))).for("share").limit(1);
    if (!row) throw new MembershipAdministrationError("INVALID_TRANSITION");
  }

  private async assertActiveRequester(tx: ServiceTransaction, tenantId: string, actorId: string): Promise<void> {
    await this.assertTenant(tx, tenantId);
    const [row] = await tx.select({ id: tenantMemberships.id }).from(tenantMemberships).where(and(eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.actorId, actorId), eq(tenantMemberships.status, "active"), sql`${tenantMemberships.effectiveFrom} <= now()`, or(isNull(tenantMemberships.effectiveUntil), gt(tenantMemberships.effectiveUntil, new Date())))).for("share").limit(1);
    if (!row) throw new MembershipAdministrationError("FORBIDDEN");
  }
}
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Type } from "@fastify/type-provider-typebox";
import { AuditAppendService, AuditEventRegistry } from "../modules/audit/append.js";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import {
  actors,
  authorizationRoles,
  businessUnits,
  departments,
  membershipRoleAssignments,
  membershipOrganizationAssignments,
  roleAdministrationDelegations,
  teams,
  tenantMemberships,
  tenants,
  territories,
} from "../persistence/schema.js";
import { createDelegatedOperationContext } from "./operation-context.js";
import type { OperationContext } from "./operation-context.js";
import type { ActorContext } from "./identity-types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DELEGATION_CAPABILITIES = ["role.assign", "role.revoke", "delegation.create", "delegation.revoke", "access_grant.create", "access_grant.revoke"] as const;
const MAX_DELEGATION_MS = 90 * 24 * 60 * 60 * 1000;
export type RoleAdministrationCapability = typeof DELEGATION_CAPABILITIES[number];
export type RoleAdministrationScope = { readonly kind: "tenant" } | { readonly kind: "team" | "business_unit" | "department" | "territory"; readonly id: string };
export type RoleAdministrationAction = RoleAdministrationCapability;

export interface RoleAssignment {
  readonly id: string;
  readonly membershipId: string;
  readonly roleId: string;
  readonly scope: RoleAdministrationScope;
  readonly status: "active" | "revoked" | "expired";
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly grantedByActorId: string | null;
  readonly performedByActorId: string | null;
  readonly delegationId: string | null;
  readonly version: number;
}

export interface RoleAdministrationDelegation {
  readonly id: string;
  readonly delegateMembershipId: string;
  readonly scope: RoleAdministrationScope;
  readonly capabilities: readonly RoleAdministrationCapability[];
  readonly status: "active" | "revoked" | "expired";
  readonly effectiveFrom: string;
  readonly effectiveUntil: string;
  readonly version: number;
}

export interface RoleAdministrationDecision {
  /** Populated only when a live, bounded delegation authorized this operation. */
  readonly delegatedByActorId?: string;
  readonly delegationId?: string;
}

/** Must evaluate effective permissions/delegations from authoritative state in this transaction. */
export interface RoleAdministrationGuard {
  /** Reject protected/system roles unless the policy explicitly permits assignment. */
  assertRoleAssignable(input: {
    readonly transaction: ServiceTransaction;
    readonly actor: ActorContext;
    readonly roleId: string;
    readonly protectedRole: boolean;
    readonly targetActorId: string;
    readonly scope: RoleAdministrationScope;
  }): Promise<boolean>;
  /** Enforce configured mutually-exclusive role/capability rules against current state. */
  assertSeparationOfDuties(input: {
    readonly transaction: ServiceTransaction;
    readonly actor: ActorContext;
    readonly targetActorId: string;
    readonly roleId?: string;
    readonly capabilities?: readonly RoleAdministrationCapability[];
    readonly scope: RoleAdministrationScope;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date | null;
  }): Promise<boolean>;
  authorize(input: {
    readonly transaction: ServiceTransaction;
    readonly actor: ActorContext;
    readonly action: RoleAdministrationAction;
    readonly targetActorId: string;
    readonly roleId?: string;
    readonly scope: RoleAdministrationScope;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date | null;
    readonly requestedCapabilities?: readonly RoleAdministrationCapability[];
  }): Promise<RoleAdministrationDecision | null>;
  /** Verify delegated authority is a strict subset of the delegator's own effective authority. */
  authorizeDelegation(input: {
    readonly transaction: ServiceTransaction;
    readonly actor: ActorContext;
    readonly targetActorId: string;
    readonly scope: RoleAdministrationScope;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date;
    readonly capabilities: readonly RoleAdministrationCapability[];
  }): Promise<RoleAdministrationDecision | null>;
  requireStepUp(input: {
    readonly transaction: ServiceTransaction;
    readonly actor: ActorContext;
    readonly action: RoleAdministrationAction;
    readonly context: OperationContext;
  }): Promise<boolean>;
}

export interface RoleAdministrationAuditEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: Date;
  readonly subjectId: string;
}

export interface RoleAdministrationAuditSink {
  append(transaction: ServiceTransaction, context: OperationContext, event: RoleAdministrationAuditEvent): Promise<void>;
}

const EVENT_TYPES = [
  "m09.role.assignment.created", "m09.role.assignment.revoked",
  "m09.role.delegation.created", "m09.role.delegation.revoked",
] as const;

export const roleAdministrationAuditRegistry = new AuditEventRegistry(EVENT_TYPES.map((eventType) => ({
  eventType,
  category: "authorization" as const,
  operation: eventType.split(".").slice(-2).join("_"),
  subjectType: eventType.includes("assignment") ? "membership_role_assignment" : "role_administration_delegation",
  sourceKind: "api" as const,
  detailsSchema: Type.Object({}, { additionalProperties: false }),
})));

export class DatabaseRoleAdministrationAuditSink implements RoleAdministrationAuditSink {
  constructor(private readonly appendService: AuditAppendService) {
    if (!appendService || typeof appendService.append !== "function") throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
  }
  async append(transaction: ServiceTransaction, context: OperationContext, event: RoleAdministrationAuditEvent): Promise<void> {
    await this.appendService.append(transaction, context, {
      eventType: event.eventType, eventId: event.eventId, occurredAt: event.occurredAt.toISOString(),
      subjectId: event.subjectId, outcomeStatus: "success", details: {},
    });
  }
}

export class RoleAdministrationError extends Error {
  constructor(readonly code: "FORBIDDEN" | "STEP_UP_REQUIRED" | "INVALID_REQUEST" | "NOT_FOUND" | "INVALID_TRANSITION" | "VERSION_CONFLICT" | "DEPENDENCY_UNAVAILABLE") {
    super(code);
    this.name = "RoleAdministrationError";
  }
}

function requireActor(context: OperationContext): ActorContext {
  const actor = context.actor;
  if (!actor || !UUID_PATTERN.test(actor.actorId) || !UUID_PATTERN.test(actor.tenantId) || !UUID_PATTERN.test(actor.membershipId)) throw new RoleAdministrationError("FORBIDDEN");
  return actor;
}
function validateVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1) throw new RoleAdministrationError("INVALID_REQUEST");
}
function validatePeriod(from: Date, until: Date | null): void {
  if (!(from instanceof Date) || !Number.isFinite(from.getTime()) || (until !== null && (!(until instanceof Date) || !Number.isFinite(until.getTime()) || until <= from))) throw new RoleAdministrationError("INVALID_REQUEST");
}
function validateScope(scope: RoleAdministrationScope): void {
  if (!scope || (scope.kind === "tenant" && "id" in scope) || (scope.kind !== "tenant" && (!UUID_PATTERN.test(scope.id) || !["team", "business_unit", "department", "territory"].includes(scope.kind)))) throw new RoleAdministrationError("INVALID_REQUEST");
}
function mapScope(scopeType: string, scopeId: string | null): RoleAdministrationScope {
  if (scopeType === "tenant") return Object.freeze({ kind: "tenant" });
  if (!["team", "business_unit", "department", "territory"].includes(scopeType) || !scopeId) throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
  return Object.freeze({ kind: scopeType as "team" | "business_unit" | "department" | "territory", id: scopeId });
}
function mapAssignment(row: typeof membershipRoleAssignments.$inferSelect): RoleAssignment {
  return Object.freeze({ id: row.id, membershipId: row.membershipId, roleId: row.roleId, scope: mapScope(row.scopeType, row.scopeId), status: row.status as RoleAssignment["status"], effectiveFrom: row.effectiveFrom.toISOString(), effectiveUntil: row.effectiveUntil?.toISOString() ?? null, grantedByActorId: row.grantedByActorId, performedByActorId: row.performedByActorId, delegationId: row.delegationId, version: row.version });
}
function mapDelegation(row: typeof roleAdministrationDelegations.$inferSelect): RoleAdministrationDelegation {
  return Object.freeze({ id: row.id, delegateMembershipId: row.delegateMembershipId, scope: mapScope(row.scopeType, row.scopeId), capabilities: Object.freeze([...row.capabilities] as RoleAdministrationCapability[]), status: row.status as RoleAdministrationDelegation["status"], effectiveFrom: row.effectiveFrom.toISOString(), effectiveUntil: row.effectiveUntil.toISOString(), version: row.version });
}

export interface RoleAdministrationStore {
  assignRole(input: { context: OperationContext; targetMembershipId: string; roleId: string; roleVersion: number; scope: RoleAdministrationScope; effectiveFrom: Date; effectiveUntil: Date | null; guard: RoleAdministrationGuard; event: RoleAdministrationAuditEvent }): Promise<RoleAssignment>;
  revokeRole(input: { context: OperationContext; assignmentId: string; version: number; guard: RoleAdministrationGuard; event: RoleAdministrationAuditEvent }): Promise<void>;
  createDelegation(input: { context: OperationContext; delegateMembershipId: string; scope: RoleAdministrationScope; capabilities: readonly RoleAdministrationCapability[]; effectiveFrom: Date; effectiveUntil: Date; guard: RoleAdministrationGuard; event: RoleAdministrationAuditEvent }): Promise<RoleAdministrationDelegation>;
  revokeDelegation(input: { context: OperationContext; delegationId: string; version: number; guard: RoleAdministrationGuard; event: RoleAdministrationAuditEvent }): Promise<void>;
}

export class RoleAdministrationService {
  constructor(private readonly store: RoleAdministrationStore, private readonly guard: RoleAdministrationGuard, private readonly clock: () => Date = () => new Date()) {
    if (!store || !guard || typeof guard.authorize !== "function" || typeof guard.assertRoleAssignable !== "function" || typeof guard.assertSeparationOfDuties !== "function" || typeof guard.authorizeDelegation !== "function" || typeof guard.requireStepUp !== "function") throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  async assignRole(context: OperationContext, input: { targetMembershipId: string; roleId: string; roleVersion: number; scope: RoleAdministrationScope; effectiveFrom?: Date; effectiveUntil?: Date | null }): Promise<RoleAssignment> {
    const actor = requireActor(context);
    if (!UUID_PATTERN.test(input.targetMembershipId) || !UUID_PATTERN.test(input.roleId)) throw new RoleAdministrationError("INVALID_REQUEST");
    validateVersion(input.roleVersion); validateScope(input.scope);
    const effectiveFrom = input.effectiveFrom ?? this.clock();
    const effectiveUntil = input.effectiveUntil ?? null;
    validatePeriod(effectiveFrom, effectiveUntil);
    if (effectiveFrom < this.clock()) throw new RoleAdministrationError("INVALID_REQUEST");
    return this.call(() => this.store.assignRole({ context, targetMembershipId: input.targetMembershipId, roleId: input.roleId, roleVersion: input.roleVersion, scope: input.scope, effectiveFrom, effectiveUntil, guard: this.guard, event: this.event("m09.role.assignment.created", randomUUID()) }));
  }

  async revokeRole(context: OperationContext, assignmentId: string, version: number): Promise<void> {
    requireActor(context);
    if (!UUID_PATTERN.test(assignmentId)) throw new RoleAdministrationError("INVALID_REQUEST"); validateVersion(version);
    await this.call(() => this.store.revokeRole({ context, assignmentId, version, guard: this.guard, event: this.event("m09.role.assignment.revoked", assignmentId) }));
  }

  async createDelegation(context: OperationContext, input: { delegateMembershipId: string; scope: RoleAdministrationScope; capabilities: readonly RoleAdministrationCapability[]; effectiveFrom?: Date; effectiveUntil: Date }): Promise<RoleAdministrationDelegation> {
    requireActor(context);
    if (!UUID_PATTERN.test(input.delegateMembershipId) || !Array.isArray(input.capabilities) || input.capabilities.length === 0 || new Set(input.capabilities).size !== input.capabilities.length || input.capabilities.some((capability) => !(DELEGATION_CAPABILITIES as readonly string[]).includes(capability))) throw new RoleAdministrationError("INVALID_REQUEST");
    validateScope(input.scope);
    const effectiveFrom = input.effectiveFrom ?? this.clock();
    validatePeriod(effectiveFrom, input.effectiveUntil);
    const now = this.clock().getTime();
    if (effectiveFrom.getTime() < now - 2_000 || effectiveFrom.getTime() > now + MAX_DELEGATION_MS || input.effectiveUntil.getTime() - now > MAX_DELEGATION_MS) throw new RoleAdministrationError("INVALID_REQUEST");
    return this.call(() => this.store.createDelegation({ context, delegateMembershipId: input.delegateMembershipId, scope: input.scope, capabilities: input.capabilities, effectiveFrom, effectiveUntil: input.effectiveUntil, guard: this.guard, event: this.event("m09.role.delegation.created", randomUUID()) }));
  }

  async revokeDelegation(context: OperationContext, delegationId: string, version: number): Promise<void> {
    requireActor(context);
    if (!UUID_PATTERN.test(delegationId)) throw new RoleAdministrationError("INVALID_REQUEST"); validateVersion(version);
    await this.call(() => this.store.revokeDelegation({ context, delegationId, version, guard: this.guard, event: this.event("m09.role.delegation.revoked", delegationId) }));
  }

  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); } catch (error) { if (error instanceof RoleAdministrationError) throw error; throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE"); }
  }
  private event(eventType: string, subjectId: string): RoleAdministrationAuditEvent { return Object.freeze({ eventId: randomUUID(), eventType, occurredAt: this.clock(), subjectId }); }
}

/** PostgreSQL implementation; authority, step-up, mutation, and M15 append share one transaction. */
export class DatabaseRoleAdministrationStore implements RoleAdministrationStore {
  constructor(private readonly database: ServiceDatabase, private readonly audit: RoleAdministrationAuditSink) {
    if (!database || !audit || typeof audit.append !== "function") throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  async assignRole(input: Parameters<RoleAdministrationStore["assignRole"]>[0]): Promise<RoleAssignment> {
    return this.database.transaction(input.context, async (tx) => {
      const actor = requireActor(input.context); const now = new Date();
      this.validateEvent(input.event, "m09.role.assignment.created", input.event.subjectId);
      await this.lockActiveTenant(tx, actor.tenantId);
      const [grantor] = await tx.select({ membership: tenantMemberships, actorStatus: actors.status }).from(tenantMemberships).innerJoin(actors, eq(actors.id, tenantMemberships.actorId)).where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, actor.membershipId), eq(tenantMemberships.actorId, actor.actorId))).for("update", { of: tenantMemberships }).limit(1);
      const [target] = await tx.select({ membership: tenantMemberships, actorStatus: actors.status }).from(tenantMemberships).innerJoin(actors, eq(actors.id, tenantMemberships.actorId)).where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, input.targetMembershipId))).for("update", { of: tenantMemberships }).limit(1);
      const [role] = await tx.select({ id: authorizationRoles.id, status: authorizationRoles.status, isSystem: authorizationRoles.isSystem, version: authorizationRoles.version }).from(authorizationRoles).where(and(eq(authorizationRoles.tenantId, actor.tenantId), eq(authorizationRoles.id, input.roleId))).for("update").limit(1);
      if (!grantor || !target || !role) throw new RoleAdministrationError("NOT_FOUND");
      if (grantor.membership.status !== "active" || grantor.actorStatus !== "active" || !this.effective(grantor.membership.effectiveFrom, grantor.membership.effectiveUntil, now) || target.membership.status !== "active" || target.actorStatus !== "active" || !this.effective(target.membership.effectiveFrom, target.membership.effectiveUntil, now) || role.status !== "active") throw new RoleAdministrationError("INVALID_TRANSITION");
      if (grantor.membership.membershipType === "guest" || grantor.membership.effectiveFrom > input.effectiveFrom || (grantor.membership.effectiveUntil && (!input.effectiveUntil || input.effectiveUntil > grantor.membership.effectiveUntil))) throw new RoleAdministrationError("FORBIDDEN");
      if (target.membership.actorId === actor.actorId) throw new RoleAdministrationError("FORBIDDEN");
      if (role.version !== input.roleVersion) throw new RoleAdministrationError("VERSION_CONFLICT");
      if (input.effectiveFrom < target.membership.effectiveFrom || (target.membership.effectiveUntil && (!input.effectiveUntil || input.effectiveUntil > target.membership.effectiveUntil))) throw new RoleAdministrationError("INVALID_REQUEST");
      if (target.membership.membershipType === "guest" && (!target.membership.guestExpiresAt || !input.effectiveUntil || input.effectiveUntil > target.membership.guestExpiresAt)) throw new RoleAdministrationError("INVALID_REQUEST");
      await this.assertScope(tx, actor.tenantId, input.scope);
      if (input.scope.kind !== "tenant") {
        const [membershipScope] = await tx.select({ id: membershipOrganizationAssignments.id }).from(membershipOrganizationAssignments)
          .where(and(eq(membershipOrganizationAssignments.tenantId, actor.tenantId), eq(membershipOrganizationAssignments.membershipId, target.membership.id), eq(membershipOrganizationAssignments.organizationKind, input.scope.kind), eq(membershipOrganizationAssignments.organizationId, input.scope.id), eq(membershipOrganizationAssignments.status, "active"), sql`${membershipOrganizationAssignments.effectiveFrom} <= ${input.effectiveFrom}`, sql`${membershipOrganizationAssignments.effectiveUntil} IS NULL OR ${input.effectiveUntil ?? new Date("9999-12-31T23:59:59.999Z")} <= ${membershipOrganizationAssignments.effectiveUntil}`))
          .for("share").limit(1);
        if (!membershipScope) throw new RoleAdministrationError("FORBIDDEN");
      }
      const assignable = await this.guardResult(() => input.guard.assertRoleAssignable({ transaction: tx, actor, roleId: role.id, protectedRole: role.isSystem, targetActorId: target.membership.actorId, scope: input.scope }));
      if (!assignable) throw new RoleAdministrationError("FORBIDDEN");
      const separationOfDutiesSatisfied = await this.guardResult(() => input.guard.assertSeparationOfDuties({ transaction: tx, actor, targetActorId: target.membership.actorId, roleId: role.id, scope: input.scope, effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil }));
      if (!separationOfDutiesSatisfied) throw new RoleAdministrationError("FORBIDDEN");
      const decision = await this.authorizeAndStepUp(tx, input.guard, input.context, actor, "role.assign", target.membership.actorId, input.scope, input.roleId, input.effectiveFrom, input.effectiveUntil);
      const grantedByActorId = decision.delegatedByActorId ?? actor.actorId;
      const [row] = await tx.insert(membershipRoleAssignments).values({ id: input.event.subjectId, tenantId: actor.tenantId, membershipId: target.membership.id, roleId: role.id, scopeType: input.scope.kind, scopeId: input.scope.kind === "tenant" ? null : input.scope.id, status: "active", effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil, grantedByActorId, performedByActorId: actor.actorId, delegationId: decision.delegationId ?? null }).returning();
      await tx.update(tenantMemberships).set({ version: sql`${tenantMemberships.version} + 1` }).where(eq(tenantMemberships.id, target.membership.id));
      await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` }).where(eq(tenants.id, actor.tenantId));
      await this.auditEvent(tx, input.context, decision, input.event);
      return mapAssignment(row);
    });
  }

  async revokeRole(input: Parameters<RoleAdministrationStore["revokeRole"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const actor = requireActor(input.context); const now = new Date();
      this.validateEvent(input.event, "m09.role.assignment.revoked", input.assignmentId);
      await this.lockActiveTenant(tx, actor.tenantId);
      const [row] = await tx.select({ assignment: membershipRoleAssignments, targetActorId: tenantMemberships.actorId, isSystemRole: authorizationRoles.isSystem }).from(membershipRoleAssignments).innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, membershipRoleAssignments.tenantId), eq(tenantMemberships.id, membershipRoleAssignments.membershipId))).innerJoin(authorizationRoles, and(eq(authorizationRoles.tenantId, membershipRoleAssignments.tenantId), eq(authorizationRoles.id, membershipRoleAssignments.roleId))).where(and(eq(membershipRoleAssignments.tenantId, actor.tenantId), eq(membershipRoleAssignments.id, input.assignmentId))).for("update", { of: membershipRoleAssignments }).limit(1);
      if (!row) throw new RoleAdministrationError("NOT_FOUND");
      if (row.assignment.version !== input.version) throw new RoleAdministrationError("VERSION_CONFLICT");
      if (row.assignment.status !== "active") throw new RoleAdministrationError("INVALID_TRANSITION");
      if (row.targetActorId === actor.actorId) throw new RoleAdministrationError("FORBIDDEN");
      const scope = mapScope(row.assignment.scopeType, row.assignment.scopeId);
      const decision = await this.authorizeAndStepUp(tx, input.guard, input.context, actor, "role.revoke", row.targetActorId, scope, row.assignment.roleId, now, null);
      const changed = await tx.update(membershipRoleAssignments).set({ status: "revoked", version: sql`${membershipRoleAssignments.version} + 1` }).where(and(eq(membershipRoleAssignments.tenantId, actor.tenantId), eq(membershipRoleAssignments.id, input.assignmentId), eq(membershipRoleAssignments.version, input.version), eq(membershipRoleAssignments.status, "active"))).returning({ id: membershipRoleAssignments.id });
      if (changed.length !== 1) throw new RoleAdministrationError("VERSION_CONFLICT");
      await tx.update(tenantMemberships).set({ version: sql`${tenantMemberships.version} + 1` }).where(eq(tenantMemberships.id, row.assignment.membershipId));
      await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` }).where(eq(tenants.id, actor.tenantId));
      await this.auditEvent(tx, input.context, decision, input.event);
    });
  }

  async createDelegation(input: Parameters<RoleAdministrationStore["createDelegation"]>[0]): Promise<RoleAdministrationDelegation> {
    return this.database.transaction(input.context, async (tx) => {
      const actor = requireActor(input.context); const now = new Date();
      this.validateEvent(input.event, "m09.role.delegation.created", input.event.subjectId);
      await this.lockActiveTenant(tx, actor.tenantId);
      const [grantor] = await tx.select({ membership: tenantMemberships, actorStatus: actors.status }).from(tenantMemberships).innerJoin(actors, eq(actors.id, tenantMemberships.actorId)).where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, actor.membershipId), eq(tenantMemberships.actorId, actor.actorId))).for("update", { of: tenantMemberships }).limit(1);
      const [delegate] = await tx.select({ membership: tenantMemberships, actorStatus: actors.status }).from(tenantMemberships).innerJoin(actors, eq(actors.id, tenantMemberships.actorId)).where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, input.delegateMembershipId))).for("update", { of: tenantMemberships }).limit(1);
      if (!grantor || !delegate) throw new RoleAdministrationError("NOT_FOUND");
      if (grantor.membership.status !== "active" || grantor.actorStatus !== "active" || !this.effective(grantor.membership.effectiveFrom, grantor.membership.effectiveUntil, now) || delegate.membership.status !== "active" || delegate.actorStatus !== "active" || !this.effective(delegate.membership.effectiveFrom, delegate.membership.effectiveUntil, now)) throw new RoleAdministrationError("INVALID_TRANSITION");
      if (grantor.membership.membershipType === "guest" || grantor.membership.effectiveFrom > input.effectiveFrom || (grantor.membership.effectiveUntil && input.effectiveUntil > grantor.membership.effectiveUntil)) throw new RoleAdministrationError("FORBIDDEN");
      if (delegate.membership.actorId === actor.actorId || input.effectiveUntil > (delegate.membership.effectiveUntil ?? input.effectiveUntil)) throw new RoleAdministrationError("FORBIDDEN");
      if (delegate.membership.membershipType === "guest" && (!delegate.membership.guestExpiresAt || input.effectiveUntil > delegate.membership.guestExpiresAt)) throw new RoleAdministrationError("INVALID_REQUEST");
      await this.assertScope(tx, actor.tenantId, input.scope);
      if (actor.actorId === delegate.membership.actorId) throw new RoleAdministrationError("FORBIDDEN");
      if (input.scope.kind !== "tenant") {
        const [delegatorScope] = await tx.select({ id: membershipOrganizationAssignments.id }).from(membershipOrganizationAssignments)
          .where(and(eq(membershipOrganizationAssignments.tenantId, actor.tenantId), eq(membershipOrganizationAssignments.membershipId, grantor.membership.id), eq(membershipOrganizationAssignments.organizationKind, input.scope.kind), eq(membershipOrganizationAssignments.organizationId, input.scope.id), eq(membershipOrganizationAssignments.status, "active"), sql`${membershipOrganizationAssignments.effectiveFrom} <= ${input.effectiveFrom}`, sql`${membershipOrganizationAssignments.effectiveUntil} IS NULL OR ${input.effectiveUntil} <= ${membershipOrganizationAssignments.effectiveUntil}`))
          .for("share").limit(1);
        const [delegateScope] = await tx.select({ id: membershipOrganizationAssignments.id }).from(membershipOrganizationAssignments)
          .where(and(eq(membershipOrganizationAssignments.tenantId, actor.tenantId), eq(membershipOrganizationAssignments.membershipId, delegate.membership.id), eq(membershipOrganizationAssignments.organizationKind, input.scope.kind), eq(membershipOrganizationAssignments.organizationId, input.scope.id), eq(membershipOrganizationAssignments.status, "active"), sql`${membershipOrganizationAssignments.effectiveFrom} <= ${input.effectiveFrom}`, sql`${membershipOrganizationAssignments.effectiveUntil} IS NULL OR ${input.effectiveUntil} <= ${membershipOrganizationAssignments.effectiveUntil}`))
          .for("share").limit(1);
        if (!delegatorScope || !delegateScope) throw new RoleAdministrationError("FORBIDDEN");
      }
      const separationOfDutiesSatisfied = await this.guardResult(() => input.guard.assertSeparationOfDuties({ transaction: tx, actor, targetActorId: delegate.membership.actorId, capabilities: input.capabilities, scope: input.scope, effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil }));
      if (!separationOfDutiesSatisfied) throw new RoleAdministrationError("FORBIDDEN");
      let delegationDecision: RoleAdministrationDecision | null;
      try {
        delegationDecision = await input.guard.authorizeDelegation({ transaction: tx, actor, targetActorId: delegate.membership.actorId, scope: input.scope, effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil, capabilities: input.capabilities });
      } catch { throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE"); }
      if (!delegationDecision) throw new RoleAdministrationError("FORBIDDEN");
      await this.requireStepUp(input.guard, { transaction: tx, actor, action: "delegation.create", context: input.context });
      if (delegationDecision.delegatedByActorId) throw new RoleAdministrationError("FORBIDDEN");
      const decision = delegationDecision;
      const [row] = await tx.insert(roleAdministrationDelegations).values({ id: input.event.subjectId, tenantId: actor.tenantId, delegatorActorId: actor.actorId, delegateMembershipId: delegate.membership.id, scopeType: input.scope.kind, scopeId: input.scope.kind === "tenant" ? null : input.scope.id, capabilities: [...input.capabilities], status: "active", effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil }).returning();
      await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` }).where(eq(tenants.id, actor.tenantId));
      await this.auditEvent(tx, input.context, decision, input.event);
      return mapDelegation(row);
    });
  }

  async revokeDelegation(input: Parameters<RoleAdministrationStore["revokeDelegation"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const actor = requireActor(input.context); const now = new Date();
      this.validateEvent(input.event, "m09.role.delegation.revoked", input.delegationId);
      await this.lockActiveTenant(tx, actor.tenantId);
      const [row] = await tx.select().from(roleAdministrationDelegations).where(and(eq(roleAdministrationDelegations.tenantId, actor.tenantId), eq(roleAdministrationDelegations.id, input.delegationId))).for("update").limit(1);
      if (!row) throw new RoleAdministrationError("NOT_FOUND");
      if (row.version !== input.version) throw new RoleAdministrationError("VERSION_CONFLICT");
      if (row.status !== "active") throw new RoleAdministrationError("INVALID_TRANSITION");
      const [delegate] = await tx.select({ actorId: tenantMemberships.actorId }).from(tenantMemberships).where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, row.delegateMembershipId))).limit(1);
      const scope = mapScope(row.scopeType, row.scopeId);
      const decision = await this.authorizeAndStepUp(tx, input.guard, input.context, actor, "delegation.revoke", delegate?.actorId ?? row.delegatorActorId, scope, undefined, now, null);
      const changed = await tx.update(roleAdministrationDelegations).set({ status: "revoked", revokedAt: now, version: sql`${roleAdministrationDelegations.version} + 1`, updatedAt: now }).where(and(eq(roleAdministrationDelegations.tenantId, actor.tenantId), eq(roleAdministrationDelegations.id, row.id), eq(roleAdministrationDelegations.version, input.version), eq(roleAdministrationDelegations.status, "active"))).returning({ id: roleAdministrationDelegations.id });
      if (changed.length !== 1) throw new RoleAdministrationError("VERSION_CONFLICT");
      await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` }).where(eq(tenants.id, actor.tenantId));
      await this.auditEvent(tx, input.context, decision, input.event);
    });
  }

  private async authorizeAndStepUp(tx: ServiceTransaction, guard: RoleAdministrationGuard, context: OperationContext, actor: ActorContext, action: RoleAdministrationAction, targetActorId: string, scope: RoleAdministrationScope, roleId: string | undefined, effectiveFrom: Date, effectiveUntil: Date | null, requestedCapabilities?: readonly RoleAdministrationCapability[]): Promise<RoleAdministrationDecision> {
    let decision: RoleAdministrationDecision | null;
    try {
      decision = await guard.authorize({ transaction: tx, actor, action, targetActorId, scope, effectiveFrom, effectiveUntil, ...(roleId ? { roleId } : {}), ...(requestedCapabilities ? { requestedCapabilities } : {}) });
    } catch (error) { if (error instanceof RoleAdministrationError) throw error; throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE"); }
    if (!decision) throw new RoleAdministrationError("FORBIDDEN");
    await this.requireStepUp(guard, { transaction: tx, actor, action, context });
    if (decision.delegatedByActorId) {
      if (!decision.delegationId || !UUID_PATTERN.test(decision.delegatedByActorId) || !UUID_PATTERN.test(decision.delegationId) || decision.delegatedByActorId === actor.actorId) throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
      if (action === "role.assign" && effectiveUntil === null) throw new RoleAdministrationError("FORBIDDEN");
      const authorityUntil = effectiveUntil ?? new Date();
      const capability: RoleAdministrationCapability = action === "role.assign" ? "role.assign" : action === "role.revoke" ? "role.revoke" : action === "delegation.create" ? "delegation.create" : "delegation.revoke";
      const [delegation] = await tx.select().from(roleAdministrationDelegations).where(and(
        eq(roleAdministrationDelegations.tenantId, actor.tenantId),
        eq(roleAdministrationDelegations.id, decision.delegationId),
        eq(roleAdministrationDelegations.delegatorActorId, decision.delegatedByActorId),
        eq(roleAdministrationDelegations.delegateMembershipId, actor.membershipId),
        eq(roleAdministrationDelegations.status, "active"),
        sql`${roleAdministrationDelegations.effectiveFrom} <= now()`,
        sql`${roleAdministrationDelegations.effectiveUntil} > now()`,
        sql`${roleAdministrationDelegations.effectiveFrom} <= ${effectiveFrom}`,
        sql`${roleAdministrationDelegations.effectiveUntil} >= ${authorityUntil}`,
        sql`${roleAdministrationDelegations.capabilities} @> ARRAY[${capability}]::text[]`,
        sql`(${roleAdministrationDelegations.scopeType} = 'tenant' OR (${roleAdministrationDelegations.scopeType} = ${scope.kind} AND ${roleAdministrationDelegations.scopeId} = ${scope.kind === "tenant" ? null : scope.id}))`,
      )).for("share").limit(1);
      if (!delegation) throw new RoleAdministrationError("FORBIDDEN");
    } else if (decision.delegationId) {
      throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
    }
    return decision;
  }
  private async guardResult(operation: () => Promise<boolean>): Promise<boolean> {
    try { return await operation(); } catch { throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE"); }
  }
  private async requireStepUp(guard: RoleAdministrationGuard, input: Parameters<RoleAdministrationGuard["requireStepUp"]>[0]): Promise<void> {
    try {
      if (await guard.requireStepUp(input)) return;
      throw new RoleAdministrationError("STEP_UP_REQUIRED");
    } catch (error) {
      if (error instanceof RoleAdministrationError) throw error;
      if (typeof error === "object" && error !== null && "code" in error && error.code === "STEP_UP_REQUIRED") throw new RoleAdministrationError("STEP_UP_REQUIRED");
      throw new RoleAdministrationError("DEPENDENCY_UNAVAILABLE");
    }
  }
  private async auditEvent(tx: ServiceTransaction, context: OperationContext, decision: RoleAdministrationDecision, event: RoleAdministrationAuditEvent): Promise<void> {
    const auditContext = decision.delegatedByActorId && decision.delegationId ? createDelegatedOperationContext(context, decision.delegatedByActorId, decision.delegationId) : context;
    await this.audit.append(tx, auditContext, event);
  }
  private async lockActiveTenant(tx: ServiceTransaction, tenantId: string): Promise<void> {
    const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, "active"))).for("update").limit(1);
    if (!tenant) throw new RoleAdministrationError("INVALID_TRANSITION");
  }
  private async assertScope(tx: ServiceTransaction, tenantId: string, scope: RoleAdministrationScope): Promise<void> {
    if (scope.kind === "tenant") return;
    const table = scope.kind === "team" ? teams : scope.kind === "business_unit" ? businessUnits : scope.kind === "department" ? departments : territories;
    const [row] = await tx.select({ id: table.id }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, scope.id), eq(table.status, "active"))).limit(1);
    if (!row) throw new RoleAdministrationError("NOT_FOUND");
  }
  private effective(from: Date, until: Date | null, now: Date): boolean { return from <= now && (until === null || until > now); }
  private validateEvent(event: RoleAdministrationAuditEvent, expectedType: string, subjectId: string): void {
    if (!event || !UUID_PATTERN.test(event.eventId) || !UUID_PATTERN.test(event.subjectId) || event.eventType !== expectedType || event.subjectId !== subjectId || !Number.isFinite(event.occurredAt.getTime())) throw new RoleAdministrationError("INVALID_REQUEST");
  }
}

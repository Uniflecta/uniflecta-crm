import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Type } from "@fastify/type-provider-typebox";
import { AuditAppendService, AuditEventRegistry } from "../modules/audit/append.js";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import { accessGrants, actors, roleAdministrationDelegations, tenantMemberships, tenants } from "../persistence/schema.js";
import { createDelegatedOperationContext } from "./operation-context.js";
import type { OperationContext } from "./operation-context.js";
import type { ActorContext } from "./identity-types.js";
import type { TimedAccessGrant } from "./policy-evaluator.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_GRANT_MS = 90 * 24 * 60 * 60 * 1_000;
const MAX_GRANTS_PER_RESOURCE = 1_000;

export interface RecordAccessGrant {
  readonly id: string;
  readonly tenantId: string;
  readonly membershipId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly action: string;
  readonly status: "active" | "revoked" | "expired";
  readonly effectiveFrom: string;
  readonly effectiveUntil: string;
  /** Original authority principal; remains stable when a delegate performs the mutation. */
  readonly grantedByActorId: string;
  readonly performedByActorId: string;
  readonly delegationId?: string;
  readonly version: number;
}

export interface AccessGrantDecision {
  readonly delegatedByActorId?: string;
  readonly delegationId?: string;
}

/** Must verify the grantor's effective resource/action authority in the same DB transaction. */
export interface AccessGrantGuard {
  authorize(input: {
    readonly transaction: ServiceTransaction;
    readonly context: OperationContext;
    readonly actor: ActorContext;
    readonly operation: "access_grant.create" | "access_grant.revoke";
    readonly targetMembershipId: string;
    readonly resourceType: string;
    readonly resourceId: string;
    readonly action: string;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date;
  }): Promise<AccessGrantDecision | null>;
}

export interface AccessGrantAuditEvent {
  readonly eventId: string;
  readonly eventType: "m09.access_grant.created" | "m09.access_grant.revoked";
  readonly occurredAt: Date;
  readonly subjectId: string;
}

export interface AccessGrantAuditSink {
  append(transaction: ServiceTransaction, context: OperationContext, event: AccessGrantAuditEvent): Promise<void>;
}

export const accessGrantAuditRegistry = new AuditEventRegistry([
  "m09.access_grant.created",
  "m09.access_grant.revoked",
].map((eventType) => ({
  eventType,
  category: "authorization" as const,
  operation: eventType.endsWith("created") ? "access_grant_created" : "access_grant_revoked",
  subjectType: "access_grant",
  sourceKind: "api" as const,
  detailsSchema: Type.Object({}, { additionalProperties: false }),
})));

export class AccessGrantError extends Error {
  constructor(readonly code: "FORBIDDEN" | "INVALID_REQUEST" | "NOT_FOUND" | "INVALID_TRANSITION" | "VERSION_CONFLICT" | "DEPENDENCY_UNAVAILABLE") {
    super(code);
    this.name = "AccessGrantError";
  }
}

function actorFrom(context: OperationContext): ActorContext {
  const actor = context.actor;
  if (!actor || !UUID.test(actor.actorId) || !UUID.test(actor.tenantId) || !UUID.test(actor.membershipId)) throw new AccessGrantError("FORBIDDEN");
  return actor;
}
function validateScope(resourceType: string, resourceId: string, action: string): void {
  if (!/^[a-z][a-z0-9._-]{0,63}$/.test(resourceType) || resourceId.trim().length === 0 || resourceId.length > 256 || /[\u0000-\u001f\u007f]/.test(resourceId) || !/^[a-z][a-z0-9._:-]{0,63}$/.test(action)) throw new AccessGrantError("INVALID_REQUEST");
}
function validateWindow(from: Date, until: Date, now: Date): void {
  if (!(from instanceof Date) || !(until instanceof Date) || !Number.isFinite(from.getTime()) || !Number.isFinite(until.getTime()) ||
    from.getTime() < now.getTime() - 2_000 || until <= from || until.getTime() - from.getTime() > MAX_GRANT_MS) throw new AccessGrantError("INVALID_REQUEST");
}
function mapGrant(row: typeof accessGrants.$inferSelect): RecordAccessGrant {
  if (!row.resourceId || !row.grantedByActorId || !row.performedByActorId || !row.effectiveUntil) throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
  return Object.freeze({ id: row.id, tenantId: row.tenantId, membershipId: row.membershipId, resourceType: row.resourceType, resourceId: row.resourceId, action: row.action,
    status: row.status as RecordAccessGrant["status"], effectiveFrom: row.effectiveFrom.toISOString(), effectiveUntil: row.effectiveUntil.toISOString(),
    grantedByActorId: row.grantedByActorId, performedByActorId: row.performedByActorId, ...(row.delegationId ? { delegationId: row.delegationId } : {}), version: row.version });
}

export class DatabaseAccessGrantAuditSink implements AccessGrantAuditSink {
  constructor(private readonly appendService: AuditAppendService) {
    if (!appendService || typeof appendService.append !== "function") throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
  }
  async append(transaction: ServiceTransaction, context: OperationContext, event: AccessGrantAuditEvent): Promise<void> {
    await this.appendService.append(transaction, context, { eventType: event.eventType, eventId: event.eventId, occurredAt: event.occurredAt.toISOString(), subjectId: event.subjectId, outcomeStatus: "success", details: {} });
  }
}

/** Load only current grants for one verified subject and exact record/action; never use as a list filter after pagination. */
export async function loadCurrentAccessGrants(input: {
  readonly transaction: ServiceTransaction;
  readonly tenantId: string;
  readonly membershipId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly action: string;
  readonly evaluatedAt: Date;
}): Promise<readonly TimedAccessGrant[]> {
  if (!UUID.test(input.tenantId) || !UUID.test(input.membershipId) || !input.resourceType || !input.resourceId || !input.action || !Number.isFinite(input.evaluatedAt.getTime())) {
    throw new AccessGrantError("INVALID_REQUEST");
  }
  const rows = await input.transaction.select({
    tenantId: accessGrants.tenantId,
    membershipId: accessGrants.membershipId,
    resourceType: accessGrants.resourceType,
    resourceId: accessGrants.resourceId,
    action: accessGrants.action,
    status: accessGrants.status,
    effectiveFrom: accessGrants.effectiveFrom,
    effectiveUntil: accessGrants.effectiveUntil,
  }).from(accessGrants).where(and(
    eq(accessGrants.tenantId, input.tenantId),
    eq(accessGrants.membershipId, input.membershipId),
    eq(accessGrants.resourceType, input.resourceType),
    eq(accessGrants.resourceId, input.resourceId),
    eq(accessGrants.action, input.action),
    eq(accessGrants.status, "active"),
    sql`${accessGrants.effectiveFrom} <= ${input.evaluatedAt}`,
    sql`${accessGrants.effectiveUntil} > ${input.evaluatedAt}`,
  )).limit(MAX_GRANTS_PER_RESOURCE + 1);
  if (rows.length > MAX_GRANTS_PER_RESOURCE || rows.some((row) => row.resourceId === null || row.effectiveUntil === null)) {
    throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
  }
  return Object.freeze(rows.map((row) => Object.freeze({
    tenantId: row.tenantId,
    membershipId: row.membershipId,
    resourceType: row.resourceType,
    resourceId: row.resourceId!,
    action: row.action,
    status: row.status as TimedAccessGrant["status"],
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveUntil: row.effectiveUntil!.toISOString(),
  })));
}

export class AccessGrantService {
  constructor(private readonly database: ServiceDatabase, private readonly guard: AccessGrantGuard, private readonly audit: AccessGrantAuditSink, private readonly clock: () => Date = () => new Date()) {
    if (!database || !guard || typeof guard.authorize !== "function" || !audit || typeof audit.append !== "function") throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
  }

  async grant(context: OperationContext, input: { membershipId: string; resourceType: string; resourceId: string; action: string; effectiveFrom?: Date; effectiveUntil: Date }): Promise<RecordAccessGrant> {
    const actor = actorFrom(context);
    if (!UUID.test(input.membershipId)) throw new AccessGrantError("INVALID_REQUEST");
    validateScope(input.resourceType, input.resourceId, input.action);
    const now = this.clock();
    const effectiveFrom = input.effectiveFrom ?? now;
    validateWindow(effectiveFrom, input.effectiveUntil, now);
    return this.invoke(() => this.database.transaction(context, async (tx) => {
      await this.lockTenant(tx, actor.tenantId);
      const [grantor] = await tx.select({ membership: tenantMemberships, actorStatus: actors.status }).from(tenantMemberships).innerJoin(actors, eq(actors.id, tenantMemberships.actorId))
        .where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, actor.membershipId), eq(tenantMemberships.actorId, actor.actorId))).for("update", { of: tenantMemberships }).limit(1);
      const [recipient] = await tx.select({ membership: tenantMemberships, actorStatus: actors.status }).from(tenantMemberships).innerJoin(actors, eq(actors.id, tenantMemberships.actorId))
        .where(and(eq(tenantMemberships.tenantId, actor.tenantId), eq(tenantMemberships.id, input.membershipId))).for("update", { of: tenantMemberships }).limit(1);
      if (!grantor || !recipient) throw new AccessGrantError("NOT_FOUND");
      this.requireActiveMembership(grantor.membership, grantor.actorStatus, now);
      this.requireActiveMembership(recipient.membership, recipient.actorStatus, now);
      if (grantor.membership.membershipType === "guest" || grantor.membership.effectiveFrom > effectiveFrom ||
        (grantor.membership.effectiveUntil && input.effectiveUntil > grantor.membership.effectiveUntil) ||
        effectiveFrom < recipient.membership.effectiveFrom || (recipient.membership.effectiveUntil && input.effectiveUntil > recipient.membership.effectiveUntil) ||
        (recipient.membership.membershipType === "guest" && (!recipient.membership.guestExpiresAt || input.effectiveUntil > recipient.membership.guestExpiresAt))) throw new AccessGrantError("FORBIDDEN");
      const decision = await this.authorize(tx, context, actor, "access_grant.create", input.membershipId, input.resourceType, input.resourceId, input.action, effectiveFrom, input.effectiveUntil);
      const [row] = await tx.insert(accessGrants).values({ tenantId: actor.tenantId, membershipId: input.membershipId, resourceType: input.resourceType, resourceId: input.resourceId,
        action: input.action, status: "active", effectiveFrom, effectiveUntil: input.effectiveUntil, grantedByActorId: decision.delegatedByActorId ?? actor.actorId,
        performedByActorId: actor.actorId, delegationId: decision.delegationId ?? null }).returning();
      if (!row) throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
      await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` }).where(eq(tenants.id, actor.tenantId));
      await this.appendAudit(tx, context, decision, this.event("m09.access_grant.created", row.id));
      return mapGrant(row);
    }));
  }

  async revoke(context: OperationContext, grantId: string, version: number): Promise<void> {
    const actor = actorFrom(context);
    if (!UUID.test(grantId) || !Number.isSafeInteger(version) || version < 1) throw new AccessGrantError("INVALID_REQUEST");
    await this.invoke(() => this.database.transaction(context, async (tx) => {
      const now = this.clock();
      await this.lockTenant(tx, actor.tenantId);
      const [row] = await tx.select().from(accessGrants).where(and(eq(accessGrants.tenantId, actor.tenantId), eq(accessGrants.id, grantId))).for("update").limit(1);
      if (!row) throw new AccessGrantError("NOT_FOUND");
      if (row.version !== version) throw new AccessGrantError("VERSION_CONFLICT");
      if (row.status !== "active" || !row.resourceId || !row.effectiveUntil) throw new AccessGrantError("INVALID_TRANSITION");
      const decision = await this.authorize(tx, context, actor, "access_grant.revoke", row.membershipId, row.resourceType, row.resourceId, row.action, now, row.effectiveUntil > now ? row.effectiveUntil : now);
      const revokedUntil = now > row.effectiveFrom && now < row.effectiveUntil ? now : row.effectiveUntil;
      const changed = await tx.update(accessGrants).set({ status: "revoked", effectiveUntil: revokedUntil, version: sql`${accessGrants.version} + 1` })
        .where(and(eq(accessGrants.tenantId, actor.tenantId), eq(accessGrants.id, grantId), eq(accessGrants.version, version), eq(accessGrants.status, "active"))).returning({ id: accessGrants.id });
      if (changed.length !== 1) throw new AccessGrantError("VERSION_CONFLICT");
      await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` }).where(eq(tenants.id, actor.tenantId));
      await this.appendAudit(tx, context, decision, this.event("m09.access_grant.revoked", grantId));
    }));
  }

  private async authorize(tx: ServiceTransaction, context: OperationContext, actor: ActorContext, operation: "access_grant.create" | "access_grant.revoke", targetMembershipId: string, resourceType: string, resourceId: string, action: string, effectiveFrom: Date, effectiveUntil: Date): Promise<AccessGrantDecision> {
    let decision: AccessGrantDecision | null;
    try { decision = await this.guard.authorize({ transaction: tx, context, actor, operation, targetMembershipId, resourceType, resourceId, action, effectiveFrom, effectiveUntil }); }
    catch { throw new AccessGrantError("DEPENDENCY_UNAVAILABLE"); }
    if (!decision) throw new AccessGrantError("FORBIDDEN");
    const delegatedByActorId = decision.delegatedByActorId;
    if (delegatedByActorId !== undefined) {
      if (!UUID.test(delegatedByActorId) || delegatedByActorId === actor.actorId || !decision.delegationId || !UUID.test(decision.delegationId)) throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
      const capability = operation === "access_grant.create" ? "access_grant.create" : "access_grant.revoke";
      const [delegation] = await tx.select().from(roleAdministrationDelegations).where(and(
        eq(roleAdministrationDelegations.tenantId, actor.tenantId),
        eq(roleAdministrationDelegations.id, decision.delegationId),
        eq(roleAdministrationDelegations.delegatorActorId, delegatedByActorId),
        eq(roleAdministrationDelegations.delegateMembershipId, actor.membershipId),
        eq(roleAdministrationDelegations.status, "active"),
        sql`${roleAdministrationDelegations.effectiveFrom} <= ${effectiveFrom}`,
        sql`${roleAdministrationDelegations.effectiveFrom} <= now()`,
        sql`${roleAdministrationDelegations.effectiveUntil} > now()`,
        sql`${roleAdministrationDelegations.effectiveUntil} >= ${effectiveUntil}`,
        sql`${roleAdministrationDelegations.capabilities} @> ARRAY[${capability}]::text[]`,
      )).for("share").limit(1);
      if (!delegation) throw new AccessGrantError("FORBIDDEN");
    } else if (decision.delegationId !== undefined) throw new AccessGrantError("DEPENDENCY_UNAVAILABLE");
    return decision;
  }
  private async lockTenant(tx: ServiceTransaction, tenantId: string): Promise<void> {
    const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, "active"))).for("update").limit(1);
    if (!tenant) throw new AccessGrantError("INVALID_TRANSITION");
  }
  private requireActiveMembership(membership: typeof tenantMemberships.$inferSelect, actorStatus: string, now: Date): void {
    if (membership.status !== "active" || actorStatus !== "active" || membership.effectiveFrom > now || (membership.effectiveUntil && membership.effectiveUntil <= now) ||
      (membership.membershipType === "guest" && (!membership.guestExpiresAt || membership.guestExpiresAt <= now))) throw new AccessGrantError("INVALID_TRANSITION");
  }
  private async appendAudit(tx: ServiceTransaction, context: OperationContext, decision: AccessGrantDecision, event: AccessGrantAuditEvent): Promise<void> {
    const auditContext = decision.delegatedByActorId && decision.delegationId ? createDelegatedOperationContext(context, decision.delegatedByActorId, decision.delegationId) : context;
    await this.audit.append(tx, auditContext, event);
  }
  private event(eventType: AccessGrantAuditEvent["eventType"], subjectId: string): AccessGrantAuditEvent { return Object.freeze({ eventId: randomUUID(), eventType, occurredAt: this.clock(), subjectId }); }
  private async invoke<T>(operation: () => Promise<T>): Promise<T> { try { return await operation(); } catch (error) { if (error instanceof AccessGrantError) throw error; throw new AccessGrantError("DEPENDENCY_UNAVAILABLE"); } }
}

import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Type } from "@fastify/type-provider-typebox";
import { AuditAppendService, AuditEventRegistry } from "../modules/audit/append.js";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import {
  businessUnits,
  departments,
  organizationReportingRelationships,
  teams,
  tenantMemberships,
  tenants,
  territories,
} from "../persistence/schema.js";
import type { OperationContext } from "./operation-context.js";
import type { ActorContext } from "./identity-types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE_KINDS = ["business_unit", "department", "team", "territory"] as const;
export type OrganizationNodeKind = typeof NODE_KINDS[number];
export type OrganizationNodeStatus = "active" | "retired";

export interface OrganizationNode {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: OrganizationNodeKind;
  readonly name: string;
  readonly parentId: string | null;
  readonly status: OrganizationNodeStatus;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly version: number;
}

export type OrganizationAdministrationAction =
  | "organization.node.create"
  | "organization.node.update"
  | "organization.node.retire"
  | "organization.reporting.create"
  | "organization.reporting.end"
  | "tenant.update"
  | "tenant.suspend"
  | "tenant.reactivate";

export interface OrganizationAdministrationAuthorizer {
  authorize(input: {
    readonly action: OrganizationAdministrationAction;
    readonly actor: ActorContext;
    readonly tenantId: string;
  }): Promise<boolean>;
}

export interface OrganizationAuditEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: Date;
  readonly subjectId: string;
  readonly outcomeStatus: "success";
}

export interface OrganizationAuditSink {
  append(transaction: ServiceTransaction, context: OperationContext, event: OrganizationAuditEvent): Promise<void>;
}

const organizationEventTypes = [
  ...NODE_KINDS.flatMap((kind) => [
    `m09.organization.${kind}.created`,
    `m09.organization.${kind}.updated`,
    `m09.organization.${kind}.retired`,
  ]),
  "m09.organization.reporting.created",
  "m09.organization.reporting.ended",
  "m09.tenant.suspended",
  "m09.tenant.reactivated",
  "m09.tenant.renamed",
] as const;

/** Registry to compose with the service's complete M15 registry. */
export const organizationAdministrationAuditRegistry = new AuditEventRegistry(
  organizationEventTypes.map((eventType) => ({
    eventType,
    category: "administration" as const,
    operation: eventType.split(".").slice(-2).join("_"),
    subjectType: eventType.includes("reporting") ? "organization_reporting_relationship" : eventType.includes("tenant") ? "tenant" : "organization_node",
    sourceKind: "api" as const,
    detailsSchema: Type.Object({}, { additionalProperties: false }),
  })),
);

/** Maps minimized organization facts to the accepted M15 append envelope. */
export class DatabaseOrganizationAuditSink implements OrganizationAuditSink {
  constructor(private readonly appendService: AuditAppendService) {
    if (!appendService || typeof appendService.append !== "function") throw new OrganizationAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  async append(transaction: ServiceTransaction, context: OperationContext, event: OrganizationAuditEvent): Promise<void> {
    await this.appendService.append(transaction, context, {
      eventType: event.eventType,
      eventId: event.eventId,
      occurredAt: event.occurredAt.toISOString(),
      subjectId: event.subjectId,
      outcomeStatus: event.outcomeStatus,
      details: {},
    });
  }
}

export interface OrganizationAdministrationStore {
  createNode(input: {
    readonly context: OperationContext;
    readonly kind: OrganizationNodeKind;
    readonly name: string;
    readonly parentId: string | null;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date | null;
    readonly event: OrganizationAuditEvent;
  }): Promise<OrganizationNode>;
  updateNode(input: {
    readonly context: OperationContext;
    readonly kind: OrganizationNodeKind;
    readonly id: string;
    readonly version: number;
    readonly name: string;
    readonly parentId: string | null;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date | null;
    readonly event: OrganizationAuditEvent;
  }): Promise<OrganizationNode>;
  retireNode(input: {
    readonly context: OperationContext;
    readonly kind: OrganizationNodeKind;
    readonly id: string;
    readonly version: number;
    readonly event: OrganizationAuditEvent;
  }): Promise<void>;
  setTenantStatus(input: {
    readonly context: OperationContext;
    readonly tenantId: string;
    readonly version: number;
    readonly status: "active" | "suspended";
    readonly event: OrganizationAuditEvent;
  }): Promise<number>;
  renameTenant(input: {
    readonly context: OperationContext;
    readonly tenantId: string;
    readonly version: number;
    readonly name: string;
    readonly event: OrganizationAuditEvent;
  }): Promise<number>;
  createReportingRelationship(input: {
    readonly context: OperationContext;
    readonly managerMembershipId: string;
    readonly reportMembershipId: string;
    readonly effectiveFrom: Date;
    readonly effectiveUntil: Date | null;
    readonly event: OrganizationAuditEvent;
  }): Promise<string>;
  endReportingRelationship(input: {
    readonly context: OperationContext;
    readonly id: string;
    readonly version: number;
    readonly effectiveUntil: Date;
    readonly event: OrganizationAuditEvent;
  }): Promise<void>;
}

export class OrganizationAdministrationError extends Error {
  constructor(readonly code:
    | "FORBIDDEN"
    | "INVALID_REQUEST"
    | "NOT_FOUND"
    | "INVALID_TRANSITION"
    | "VERSION_CONFLICT"
    | "DEPENDENCY_UNAVAILABLE") {
    super(code);
    this.name = "OrganizationAdministrationError";
  }
}

function requireTenantActor(context: OperationContext): { actor: ActorContext; tenantId: string } {
  const actor = context.actor;
  if (!actor || !UUID_PATTERN.test(actor.tenantId) || !UUID_PATTERN.test(actor.actorId)) {
    throw new OrganizationAdministrationError("FORBIDDEN");
  }
  return { actor, tenantId: actor.tenantId };
}

function validateDateRange(from: Date, until: Date | null): void {
  if (!Number.isFinite(from.getTime()) || (until !== null && (!Number.isFinite(until.getTime()) || until <= from))) {
    throw new OrganizationAdministrationError("INVALID_REQUEST");
  }
}

function validateName(name: string): void {
  if (typeof name !== "string" || name.trim().length === 0 || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new OrganizationAdministrationError("INVALID_REQUEST");
  }
}

function validateVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1) throw new OrganizationAdministrationError("INVALID_REQUEST");
}

function validNodeKind(kind: OrganizationNodeKind): boolean {
  return (NODE_KINDS as readonly string[]).includes(kind);
}

export class OrganizationAdministrationService {
  constructor(
    private readonly store: OrganizationAdministrationStore,
    private readonly authorizer: OrganizationAdministrationAuthorizer,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!store || !authorizer || typeof authorizer.authorize !== "function") {
      throw new OrganizationAdministrationError("DEPENDENCY_UNAVAILABLE");
    }
  }

  async createNode(context: OperationContext, input: {
    readonly kind: OrganizationNodeKind;
    readonly name: string;
    readonly parentId?: string | null;
    readonly effectiveFrom?: Date;
    readonly effectiveUntil?: Date | null;
  }): Promise<OrganizationNode> {
    const { actor, tenantId } = requireTenantActor(context);
    validateName(input.name);
    const parentId = input.parentId ?? null;
    if (!validNodeKind(input.kind) || (parentId !== null && !UUID_PATTERN.test(parentId))) throw new OrganizationAdministrationError("INVALID_REQUEST");
    const effectiveFrom = input.effectiveFrom ?? this.clock();
    const effectiveUntil = input.effectiveUntil ?? null;
    validateDateRange(effectiveFrom, effectiveUntil);
    await this.authorize("organization.node.create", actor, tenantId);
    return this.callStore(() => this.store.createNode({
      context, kind: input.kind, name: input.name.trim(), parentId, effectiveFrom, effectiveUntil,
      event: this.event(`m09.organization.${input.kind}.created`, "new"),
    }));
  }

  async updateNode(context: OperationContext, input: {
    readonly kind: OrganizationNodeKind;
    readonly id: string;
    readonly version: number;
    readonly name: string;
    readonly parentId?: string | null;
    readonly effectiveFrom: Date;
    readonly effectiveUntil?: Date | null;
  }): Promise<OrganizationNode> {
    const { actor, tenantId } = requireTenantActor(context);
    if (!validNodeKind(input.kind) || !UUID_PATTERN.test(input.id) || (input.parentId != null && !UUID_PATTERN.test(input.parentId))) throw new OrganizationAdministrationError("INVALID_REQUEST");
    validateVersion(input.version);
    validateName(input.name);
    const effectiveUntil = input.effectiveUntil ?? null;
    validateDateRange(input.effectiveFrom, effectiveUntil);
    await this.authorize("organization.node.update", actor, tenantId);
    return this.callStore(() => this.store.updateNode({
      context, kind: input.kind, id: input.id, version: input.version, name: input.name.trim(),
      parentId: input.parentId ?? null, effectiveFrom: input.effectiveFrom, effectiveUntil,
      event: this.event(`m09.organization.${input.kind}.updated`, input.id),
    }));
  }

  async retireNode(context: OperationContext, kind: OrganizationNodeKind, id: string, version: number): Promise<void> {
    const { actor, tenantId } = requireTenantActor(context);
    if (!validNodeKind(kind) || !UUID_PATTERN.test(id)) throw new OrganizationAdministrationError("INVALID_REQUEST");
    validateVersion(version);
    await this.authorize("organization.node.retire", actor, tenantId);
    return this.callStore(() => this.store.retireNode({
      context, kind, id, version,
      event: this.event(`m09.organization.${kind}.retired`, id),
    }));
  }

  async suspendTenant(context: OperationContext, expectedVersion: number): Promise<number> {
    return this.transitionTenant(context, expectedVersion, "suspended", "tenant.suspend");
  }

  async reactivateTenant(context: OperationContext, expectedVersion: number): Promise<number> {
    return this.transitionTenant(context, expectedVersion, "active", "tenant.reactivate");
  }

  async renameTenant(context: OperationContext, expectedVersion: number, name: string): Promise<number> {
    const { actor, tenantId } = requireTenantActor(context);
    validateVersion(expectedVersion);
    validateName(name);
    await this.authorize("tenant.update", actor, tenantId);
    return this.callStore(() => this.store.renameTenant({
      context, tenantId, version: expectedVersion, name: name.trim(),
      event: this.event("m09.tenant.renamed", tenantId),
    }));
  }

  async createReportingRelationship(context: OperationContext, input: {
    readonly managerMembershipId: string;
    readonly reportMembershipId: string;
    readonly effectiveFrom: Date;
    readonly effectiveUntil?: Date | null;
  }): Promise<string> {
    const { actor, tenantId } = requireTenantActor(context);
    if (!UUID_PATTERN.test(input.managerMembershipId) || !UUID_PATTERN.test(input.reportMembershipId) || input.managerMembershipId === input.reportMembershipId) throw new OrganizationAdministrationError("INVALID_REQUEST");
    const effectiveUntil = input.effectiveUntil ?? null;
    validateDateRange(input.effectiveFrom, effectiveUntil);
    await this.authorize("organization.reporting.create", actor, tenantId);
    return this.callStore(() => this.store.createReportingRelationship({
      context, managerMembershipId: input.managerMembershipId, reportMembershipId: input.reportMembershipId,
      effectiveFrom: input.effectiveFrom, effectiveUntil,
      event: this.event("m09.organization.reporting.created", "new"),
    }));
  }

  async endReportingRelationship(context: OperationContext, id: string, version: number, effectiveUntil = this.clock()): Promise<void> {
    const { actor, tenantId } = requireTenantActor(context);
    if (!UUID_PATTERN.test(id) || !Number.isFinite(effectiveUntil.getTime())) throw new OrganizationAdministrationError("INVALID_REQUEST");
    validateVersion(version);
    await this.authorize("organization.reporting.end", actor, tenantId);
    return this.callStore(() => this.store.endReportingRelationship({
      context, id, version, effectiveUntil,
      event: this.event("m09.organization.reporting.ended", id),
    }));
  }

  private async transitionTenant(context: OperationContext, version: number, status: "active" | "suspended", action: "tenant.suspend" | "tenant.reactivate"): Promise<number> {
    const { actor, tenantId } = requireTenantActor(context);
    validateVersion(version);
    await this.authorize(action, actor, tenantId);
    return this.callStore(() => this.store.setTenantStatus({
      context, tenantId, version, status,
      event: this.event(status === "active" ? "m09.tenant.reactivated" : "m09.tenant.suspended", tenantId),
    }));
  }

  private async authorize(action: OrganizationAdministrationAction, actor: ActorContext, tenantId: string): Promise<void> {
    try {
      if (!await this.authorizer.authorize({ action, actor, tenantId })) throw new OrganizationAdministrationError("FORBIDDEN");
    } catch (error) {
      if (error instanceof OrganizationAdministrationError) throw error;
      throw new OrganizationAdministrationError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private async callStore<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof OrganizationAdministrationError) throw error;
      throw new OrganizationAdministrationError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private event(eventType: string, subjectId: string): OrganizationAuditEvent {
    return Object.freeze({ eventId: randomUUID(), eventType, occurredAt: this.clock(), subjectId, outcomeStatus: "success" });
  }
}

function tableFor(kind: OrganizationNodeKind) {
  switch (kind) {
    case "business_unit": return { table: businessUnits, parent: businessUnits.parentBusinessUnitId, parentKey: "parentBusinessUnitId" as const };
    case "department": return { table: departments, parent: departments.parentDepartmentId, parentKey: "parentDepartmentId" as const };
    case "team": return { table: teams, parent: teams.parentTeamId, parentKey: "parentTeamId" as const };
    case "territory": return { table: territories, parent: territories.parentTerritoryId, parentKey: "parentTerritoryId" as const };
  }
}

function parentColumnFor(kind: OrganizationNodeKind) {
  switch (kind) {
    case "business_unit": return businessUnits.parentBusinessUnitId;
    case "department": return departments.parentDepartmentId;
    case "team": return teams.parentTeamId;
    case "territory": return territories.parentTerritoryId;
  }
}

function mapNode(kind: OrganizationNodeKind, row: {
  id: string; tenantId: string; name: string; status: string; effectiveFrom: Date;
  effectiveUntil: Date | null; version: number; parentId: string | null;
}): OrganizationNode {
  return Object.freeze({
    id: row.id, tenantId: row.tenantId, kind, name: row.name, parentId: row.parentId,
    status: row.status as OrganizationNodeStatus, effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveUntil: row.effectiveUntil?.toISOString() ?? null, version: row.version,
  });
}

function validateEvent(event: OrganizationAuditEvent, expectedType: string, expectedSubjectId: string): void {
  if (!UUID_PATTERN.test(event.eventId) || event.eventType !== expectedType || event.subjectId !== expectedSubjectId ||
    event.outcomeStatus !== "success" || !Number.isFinite(event.occurredAt.getTime())) {
    throw new OrganizationAdministrationError("INVALID_REQUEST");
  }
}

/** PostgreSQL implementation. Every mutation and its required M15 append are atomic. */
export class DatabaseOrganizationAdministrationStore implements OrganizationAdministrationStore {
  constructor(private readonly database: ServiceDatabase, private readonly audit: OrganizationAuditSink) {
    if (!database || !audit || typeof audit.append !== "function") throw new OrganizationAdministrationError("DEPENDENCY_UNAVAILABLE");
  }

  createNode(input: Parameters<OrganizationAdministrationStore["createNode"]>[0]): Promise<OrganizationNode> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      const { table, parent, parentKey } = tableFor(input.kind);
      validateEvent(input.event, `m09.organization.${input.kind}.created`, "new");
      await this.assertActiveTenant(tx, tenantId);
      if (input.parentId) await this.assertActiveParent(tx, table, tenantId, input.parentId);
      const [row] = await tx.insert(table).values({
        tenantId, name: input.name, [parentKey]: input.parentId,
        effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil,
      }).returning({ id: table.id, tenantId: table.tenantId, name: table.name, status: table.status,
        effectiveFrom: table.effectiveFrom, effectiveUntil: table.effectiveUntil, version: table.version, parentId: parent });
      await this.audit.append(tx, input.context, input.event);
      return mapNode(input.kind, row);
    });
  }

  updateNode(input: Parameters<OrganizationAdministrationStore["updateNode"]>[0]): Promise<OrganizationNode> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      const { table, parent, parentKey } = tableFor(input.kind);
      validateEvent(input.event, `m09.organization.${input.kind}.updated`, input.id);
      await this.assertActiveTenant(tx, tenantId);
      if (input.parentId) await this.assertActiveParent(tx, table, tenantId, input.parentId);
      const [row] = await tx.update(table).set({
        name: input.name, [parentKey]: input.parentId, effectiveFrom: input.effectiveFrom,
        effectiveUntil: input.effectiveUntil, updatedAt: new Date(), version: sql`${table.version} + 1`,
      }).where(and(eq(table.tenantId, tenantId), eq(table.id, input.id), eq(table.status, "active"), eq(table.version, input.version)))
        .returning({ id: table.id, tenantId: table.tenantId, name: table.name, status: table.status,
          effectiveFrom: table.effectiveFrom, effectiveUntil: table.effectiveUntil, version: table.version, parentId: parent });
      if (!row) await this.classifyNodeConflict(tx, table, tenantId, input.id, input.version);
      await this.audit.append(tx, input.context, input.event);
      return mapNode(input.kind, row!);
    });
  }

  async retireNode(input: Parameters<OrganizationAdministrationStore["retireNode"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      const { table } = tableFor(input.kind);
      const parentColumn = parentColumnFor(input.kind);
      validateEvent(input.event, `m09.organization.${input.kind}.retired`, input.id);
      await this.assertActiveTenant(tx, tenantId);
      const [child] = await tx.select({ id: table.id }).from(table)
        .where(and(eq(table.tenantId, tenantId), eq(parentColumn, input.id), eq(table.status, "active"))).limit(1);
      if (child) throw new OrganizationAdministrationError("INVALID_TRANSITION");
      const [row] = await tx.update(table).set({ status: "retired", effectiveUntil: sql`greatest(${table.effectiveFrom}, now()) + interval '1 microsecond'`, updatedAt: new Date(), version: sql`${table.version} + 1` })
        .where(and(eq(table.tenantId, tenantId), eq(table.id, input.id), eq(table.status, "active"), eq(table.version, input.version)))
        .returning({ id: table.id });
      if (!row) await this.classifyNodeConflict(tx, table, tenantId, input.id, input.version);
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async setTenantStatus(input: Parameters<OrganizationAdministrationStore["setTenantStatus"]>[0]): Promise<number> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      validateEvent(input.event, input.status === "active" ? "m09.tenant.reactivated" : "m09.tenant.suspended", tenantId);
      const from = input.status === "active" ? "suspended" : "active";
      const [row] = await tx.update(tenants).set({ status: input.status })
        .where(and(eq(tenants.id, tenantId), eq(tenants.status, from), eq(tenants.authorizationVersion, input.version)))
        .returning({ version: tenants.authorizationVersion });
      if (!row) {
        const [current] = await tx.select({ id: tenants.id, status: tenants.status, version: tenants.authorizationVersion }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
        if (!current) throw new OrganizationAdministrationError("NOT_FOUND");
        throw new OrganizationAdministrationError(current.version !== input.version ? "VERSION_CONFLICT" : "INVALID_TRANSITION");
      }
      await this.audit.append(tx, input.context, input.event);
      return row.version;
    });
  }

  async renameTenant(input: Parameters<OrganizationAdministrationStore["renameTenant"]>[0]): Promise<number> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      validateEvent(input.event, "m09.tenant.renamed", tenantId);
      const [row] = await tx.update(tenants).set({ name: input.name, authorizationVersion: sql`${tenants.authorizationVersion} + 1` })
        .where(and(eq(tenants.id, tenantId), eq(tenants.authorizationVersion, input.version), eq(tenants.status, "active")))
        .returning({ version: tenants.authorizationVersion });
      if (!row) {
        const [current] = await tx.select({ version: tenants.authorizationVersion }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
        if (!current) throw new OrganizationAdministrationError("NOT_FOUND");
        throw new OrganizationAdministrationError("VERSION_CONFLICT");
      }
      await this.audit.append(tx, input.context, input.event);
      return row.version;
    });
  }

  createReportingRelationship(input: Parameters<OrganizationAdministrationStore["createReportingRelationship"]>[0]): Promise<string> {
    return this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      validateEvent(input.event, "m09.organization.reporting.created", "new");
      await this.assertActiveTenant(tx, tenantId);
      const memberships = await tx.select({ id: tenantMemberships.id, actorId: tenantMemberships.actorId })
        .from(tenantMemberships)
        .where(and(eq(tenantMemberships.tenantId, tenantId), inArray(tenantMemberships.id, [input.managerMembershipId, input.reportMembershipId]), eq(tenantMemberships.status, "active"), sql`${tenantMemberships.effectiveFrom} <= now()`, sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`))
        .for("share");
      if (memberships.length !== 2) throw new OrganizationAdministrationError("NOT_FOUND");
      const manager = memberships.find((membership) => membership.id === input.managerMembershipId);
      const report = memberships.find((membership) => membership.id === input.reportMembershipId);
      if (!manager || !report) throw new OrganizationAdministrationError("NOT_FOUND");
      const [row] = await tx.insert(organizationReportingRelationships).values({
        tenantId, managerMembershipId: input.managerMembershipId, managerActorId: manager.actorId,
        reportMembershipId: input.reportMembershipId, reportActorId: report.actorId,
        effectiveFrom: input.effectiveFrom, effectiveUntil: input.effectiveUntil,
      }).returning({ id: organizationReportingRelationships.id });
      await this.audit.append(tx, input.context, input.event);
      return row.id;
    });
  }

  async endReportingRelationship(input: Parameters<OrganizationAdministrationStore["endReportingRelationship"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      const { tenantId } = requireTenantActor(input.context);
      validateEvent(input.event, "m09.organization.reporting.ended", input.id);
      const [row] = await tx.update(organizationReportingRelationships).set({ status: "ended", effectiveUntil: input.effectiveUntil, updatedAt: new Date(), version: sql`${organizationReportingRelationships.version} + 1` })
        .where(and(eq(organizationReportingRelationships.tenantId, tenantId), eq(organizationReportingRelationships.id, input.id), eq(organizationReportingRelationships.status, "active"), eq(organizationReportingRelationships.version, input.version), sql`${organizationReportingRelationships.effectiveFrom} < ${input.effectiveUntil}`))
        .returning({ id: organizationReportingRelationships.id });
      if (!row) {
        const [current] = await tx.select({ version: organizationReportingRelationships.version }).from(organizationReportingRelationships).where(and(eq(organizationReportingRelationships.tenantId, tenantId), eq(organizationReportingRelationships.id, input.id))).limit(1);
        if (!current) throw new OrganizationAdministrationError("NOT_FOUND");
        throw new OrganizationAdministrationError(current.version !== input.version ? "VERSION_CONFLICT" : "INVALID_TRANSITION");
      }
      await this.audit.append(tx, input.context, input.event);
    });
  }

  private async assertActiveTenant(tx: ServiceTransaction, tenantId: string): Promise<void> {
    const [row] = await tx.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, "active"))).for("share").limit(1);
    if (!row) throw new OrganizationAdministrationError("INVALID_TRANSITION");
  }

  private async assertActiveParent(tx: ServiceTransaction, table: ReturnType<typeof tableFor>["table"], tenantId: string, parentId: string): Promise<void> {
    const [parent] = await tx.select({ id: table.id }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, parentId), eq(table.status, "active"))).limit(1);
    if (!parent) throw new OrganizationAdministrationError("NOT_FOUND");
  }

  private async classifyNodeConflict(tx: ServiceTransaction, table: ReturnType<typeof tableFor>["table"], tenantId: string, id: string, version: number): Promise<never> {
    const [current] = await tx.select({ id: table.id, version: table.version }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id))).limit(1);
    if (!current) throw new OrganizationAdministrationError("NOT_FOUND");
    throw new OrganizationAdministrationError(current.version !== version ? "VERSION_CONFLICT" : "INVALID_TRANSITION");
  }
}
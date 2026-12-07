import { and, asc, desc, eq, ilike, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import type { ServiceDatabase } from "../../persistence/database.js";
import { leads, tenantMemberships } from "../../persistence/schema.js";
import { ConcurrencyError, classifyPostgresWriteError, nextRowVersion } from "../../persistence/concurrency.js";
import type { LeadCreate, LeadResponse, LeadUpdate } from "./api-contracts.js";

export type LeadSort = "name" | "statusKey" | "createdAt" | "updatedAt";

export interface LeadListInput {
  readonly tenantId: string;
  readonly limit: number;
  readonly offset: number;
  readonly search?: string;
  readonly statusKey?: string;
  readonly ownerId?: string | null;
  readonly sort: LeadSort;
  readonly order: "asc" | "desc";
  readonly includeArchived: boolean;
}

/** Persistence adapter. Every query is explicitly constrained by trusted tenant scope. */
export class LeadRepository {
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async list(input: LeadListInput): Promise<{ readonly items: readonly LeadResponse[]; readonly hasMore: boolean }> {
    const where = this.buildListWhere(input);
    const sortColumn = {
      name: leads.name,
      statusKey: leads.statusKey,
      createdAt: leads.createdAt,
      updatedAt: leads.updatedAt,
    }[input.sort];
    const direction = input.order === "asc" ? asc : desc;
    const rows = await this.database.orm.select().from(leads)
      .where(where)
      .orderBy(direction(sortColumn), direction(leads.id))
      .limit(input.limit + 1)
      .offset(input.offset);
    const hasMore = rows.length > input.limit;
    return {
      items: rows.slice(0, input.limit).map(toLeadResponse),
      hasMore,
    };
  }

  async get(tenantId: string, leadId: string): Promise<LeadResponse | null> {
    const [row] = await this.database.orm.select().from(leads)
      .where(and(eq(leads.tenantId, tenantId), eq(leads.id, leadId), isNull(leads.archivedAt)))
      .limit(1);
    return row ? toLeadResponse(row) : null;
  }

  async create(tenantId: string, data: LeadCreate): Promise<LeadResponse> {
    try {
      const [row] = await this.database.orm.insert(leads).values({
        tenantId,
        name: data.name.trim(),
        companyName: data.companyName?.trim() || null,
        statusKey: data.statusKey?.trim() || "new",
        ownerId: data.ownerId ?? null,
      }).returning();
      if (!row) throw new Error("Lead insert returned no row.");
      return toLeadResponse(row);
    } catch (error) {
      throw classifyPostgresWriteError(error) ?? error;
    }
  }

  async update(tenantId: string, leadId: string, expectedVersion: number, data: LeadUpdate): Promise<LeadResponse | null> {
    const values: Partial<typeof leads.$inferInsert> = {
      updatedAt: new Date(),
      version: nextRowVersion(expectedVersion),
    };
    if (data.name !== undefined) values.name = data.name.trim();
    if (data.companyName !== undefined) values.companyName = data.companyName?.trim() || null;
    if (data.statusKey !== undefined) values.statusKey = data.statusKey.trim();
    if (data.ownerId !== undefined) values.ownerId = data.ownerId;

    try {
      const [row] = await this.database.orm.update(leads).set(values)
        .where(and(
          eq(leads.tenantId, tenantId),
          eq(leads.id, leadId),
          eq(leads.version, expectedVersion),
          isNull(leads.archivedAt),
        ))
        .returning();
      if (row) return toLeadResponse(row);
      await this.assertNoStaleActiveLead(tenantId, leadId);
      return null;
    } catch (error) {
      throw classifyPostgresWriteError(error) ?? error;
    }
  }

  async archive(tenantId: string, leadId: string, expectedVersion: number): Promise<LeadResponse | null> {
    return this.changeArchiveState(tenantId, leadId, expectedVersion, true);
  }

  async restore(tenantId: string, leadId: string, expectedVersion: number): Promise<LeadResponse | null> {
    return this.changeArchiveState(tenantId, leadId, expectedVersion, false);
  }

  async isActiveOwner(tenantId: string, ownerId: string): Promise<boolean> {
    const [membership] = await this.database.orm.select({ actorId: tenantMemberships.actorId })
      .from(tenantMemberships)
      .where(and(
        eq(tenantMemberships.tenantId, tenantId),
        eq(tenantMemberships.actorId, ownerId),
        eq(tenantMemberships.status, "active"),
      ))
      .limit(1);
    return membership !== undefined;
  }

  private buildListWhere(input: LeadListInput): SQL | undefined {
    const filters: SQL[] = [eq(leads.tenantId, input.tenantId)];
    if (!input.includeArchived) filters.push(isNull(leads.archivedAt));
    if (input.statusKey !== undefined) filters.push(eq(leads.statusKey, input.statusKey));
    if (input.ownerId !== undefined) {
      filters.push(input.ownerId === null ? isNull(leads.ownerId) : eq(leads.ownerId, input.ownerId));
    }
    if (input.search !== undefined) {
      const escaped = input.search.replace(/[\\%_]/gu, "\\$&");
      const pattern = `%${escaped}%`;
      const search = or(ilike(leads.name, pattern), ilike(leads.companyName, pattern));
      if (search) filters.push(search);
    }
    return and(...filters);
  }

  private async assertNoStaleActiveLead(tenantId: string, leadId: string): Promise<void> {
    const [existing] = await this.database.orm.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.tenantId, tenantId), eq(leads.id, leadId), isNull(leads.archivedAt)))
      .limit(1);
    if (existing) {
      throw new ConcurrencyError("VERSION_CONFLICT", false, "The lead changed. Reload and retry.");
    }
  }

  private async changeArchiveState(
    tenantId: string,
    leadId: string,
    expectedVersion: number,
    archive: boolean,
  ): Promise<LeadResponse | null> {
    const previousState = archive ? isNull(leads.archivedAt) : isNotNull(leads.archivedAt);
    const targetState = archive ? new Date() : null;
    try {
      const [row] = await this.database.orm.update(leads).set({
        archivedAt: targetState,
        updatedAt: new Date(),
        version: nextRowVersion(expectedVersion),
      }).where(and(
        eq(leads.tenantId, tenantId),
        eq(leads.id, leadId),
        eq(leads.version, expectedVersion),
        previousState,
      )).returning();
      if (row) return toLeadResponse(row);
      const [sameTenantRecord] = await this.database.orm.select({
        id: leads.id,
        version: leads.version,
        archivedAt: leads.archivedAt,
      }).from(leads).where(and(eq(leads.tenantId, tenantId), eq(leads.id, leadId))).limit(1);
      if (sameTenantRecord && sameTenantRecord.version !== expectedVersion) {
        throw new ConcurrencyError("VERSION_CONFLICT", false, "The lead changed. Reload and retry.");
      }
      return null;
    } catch (error) {
      throw classifyPostgresWriteError(error) ?? error;
    }
  }
}

function toLeadResponse(row: typeof leads.$inferSelect): LeadResponse {
  return {
    id: row.id,
    name: row.name,
    companyName: row.companyName,
    statusKey: row.statusKey,
    ownerId: row.ownerId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

import { PublicApiFailure } from "../../api-errors.js";
import {
  requireM02Authorization,
  type AuthorizationPolicy,
} from "../../security/authorization.js";
import type { ActorContext } from "../../security/tenant-context.js";
import type { LeadCreate, LeadResponse, LeadUpdate } from "./api-contracts.js";
import { LeadRepository, type LeadListInput } from "./repository.js";

export interface LeadListOperation {
  readonly actor: ActorContext;
  readonly limit: number;
  readonly offset: number;
  readonly search?: string;
  readonly statusKey?: string;
  readonly ownerId?: string | null;
  readonly sort: LeadListInput["sort"];
  readonly order: "asc" | "desc";
  readonly includeArchived: boolean;
}

/** M02 owning service: authorization precedes repository access and list pagination. */
export class LeadService {
  constructor(
    private readonly repository: LeadRepository,
    private readonly authorization: AuthorizationPolicy,
  ) {}

  async list(input: LeadListOperation): Promise<{ readonly items: readonly LeadResponse[]; readonly hasMore: boolean }> {
    await this.authorize(input.actor, "leads:read");
    return this.repository.list({ ...input, tenantId: input.actor.tenantId });
  }

  async get(actor: ActorContext, leadId: string): Promise<LeadResponse | null> {
    await this.authorize(actor, "leads:read", leadId);
    return this.repository.get(actor.tenantId, leadId);
  }

  async create(actor: ActorContext, data: LeadCreate): Promise<LeadResponse> {
    await this.authorize(actor, "leads:create");
    if (data.ownerId !== undefined) {
      await this.authorize(actor, "leads:assign");
      if (data.ownerId !== null) await this.assertActiveOwner(actor.tenantId, data.ownerId);
    }
    const normalized = {
      ...data,
      name: data.name.trim(),
      ...(data.companyName === undefined ? {} : { companyName: data.companyName?.trim() || null }),
      statusKey: data.statusKey === undefined ? "new" : data.statusKey.trim(),
    };
    if (normalized.name.length === 0 || normalized.statusKey.length === 0) invalidInput();
    return this.repository.create(actor.tenantId, normalized);
  }

  async update(actor: ActorContext, leadId: string, expectedVersion: number, data: LeadUpdate): Promise<LeadResponse | null> {
    await this.authorize(actor, "leads:update", leadId);
    if (data.ownerId !== undefined) {
      await this.authorize(actor, "leads:assign", leadId);
      if (data.ownerId !== null) await this.assertActiveOwner(actor.tenantId, data.ownerId);
    }
    const normalized = {
      ...data,
      ...(data.name === undefined ? {} : { name: data.name.trim() }),
      ...(data.companyName === undefined ? {} : { companyName: data.companyName?.trim() || null }),
      ...(data.statusKey === undefined ? {} : { statusKey: data.statusKey.trim() }),
    };
    if (normalized.name?.length === 0 || normalized.statusKey?.length === 0) invalidInput();
    return this.repository.update(actor.tenantId, leadId, expectedVersion, normalized);
  }

  async archive(actor: ActorContext, leadId: string, expectedVersion: number): Promise<LeadResponse | null> {
    await this.authorize(actor, "leads:archive", leadId);
    return this.repository.archive(actor.tenantId, leadId, expectedVersion);
  }

  async restore(actor: ActorContext, leadId: string, expectedVersion: number): Promise<LeadResponse | null> {
    await this.authorize(actor, "leads:restore", leadId);
    return this.repository.restore(actor.tenantId, leadId, expectedVersion);
  }

  private async assertActiveOwner(tenantId: string, ownerId: string): Promise<void> {
    if (!(await this.repository.isActiveOwner(tenantId, ownerId))) {
      throw new PublicApiFailure(409, {
        error: "The requested change conflicts with current tenant membership.",
        code: "REFERENCE_CONFLICT",
        category: "conflict",
      });
    }
  }

  private authorize(
    actor: ActorContext,
    action: "leads:create" | "leads:read" | "leads:update" | "leads:archive" | "leads:restore" | "leads:assign",
    recordId?: string,
  ): Promise<void> {
    return requireM02Authorization(actor, this.authorization, action, "lead", {
      ...(recordId === undefined ? {} : { recordId }),
    });
  }
}


function invalidInput(): never {
  throw new PublicApiFailure(400, {
    error: "The request is invalid.",
    code: "VALIDATION_ERROR",
    category: "validation",
  });
}

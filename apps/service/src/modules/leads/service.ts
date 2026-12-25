import { PublicApiFailure } from "../../api-errors.js";
import {
  AuthorizationDeniedError,
  createM02AuthorizationResource,
  decideFieldAccess,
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
    await this.authorizeFields(input.actor, "leads:read", undefined, LEAD_RESPONSE_FIELDS);
    const result = await this.repository.list({ ...input, tenantId: input.actor.tenantId });
    return { items: result.items.map(toPublicLead), hasMore: result.hasMore };
  }

  async get(actor: ActorContext, leadId: string): Promise<LeadResponse | null> {
    await this.authorizeFields(actor, "leads:read", leadId, LEAD_RESPONSE_FIELDS);
    const result = await this.repository.get(actor.tenantId, leadId);
    return result === null ? null : toPublicLead(result);
  }

  async create(actor: ActorContext, data: LeadCreate): Promise<LeadResponse> {
    await this.authorizeFields(actor, "leads:create", undefined, ownDataKeys(data));
    await this.authorizeFields(actor, "leads:read", undefined, LEAD_RESPONSE_FIELDS);
    if (data.ownerId !== undefined) {
      await this.authorizeFields(actor, "leads:assign", undefined, ["ownerId"]);
      if (data.ownerId !== null) await this.assertActiveOwner(actor.tenantId, data.ownerId);
    }
    const normalized = {
      ...data,
      name: data.name.trim(),
      ...(data.companyName === undefined ? {} : { companyName: data.companyName?.trim() || null }),
      statusKey: data.statusKey === undefined ? "new" : data.statusKey.trim(),
    };
    if (normalized.name.length === 0 || normalized.statusKey.length === 0) invalidInput();
    return toPublicLead(await this.repository.create(actor.tenantId, normalized));
  }

  async update(actor: ActorContext, leadId: string, expectedVersion: number, data: LeadUpdate): Promise<LeadResponse | null> {
    await this.authorizeFields(actor, "leads:update", leadId, ownDataKeys(data));
    await this.authorizeFields(actor, "leads:read", leadId, LEAD_RESPONSE_FIELDS);
    if (data.ownerId !== undefined) {
      await this.authorizeFields(actor, "leads:assign", leadId, ["ownerId"]);
      if (data.ownerId !== null) await this.assertActiveOwner(actor.tenantId, data.ownerId);
    }
    const normalized = {
      ...data,
      ...(data.name === undefined ? {} : { name: data.name.trim() }),
      ...(data.companyName === undefined ? {} : { companyName: data.companyName?.trim() || null }),
      ...(data.statusKey === undefined ? {} : { statusKey: data.statusKey.trim() }),
    };
    if (normalized.name?.length === 0 || normalized.statusKey?.length === 0) invalidInput();
    const result = await this.repository.update(actor.tenantId, leadId, expectedVersion, normalized);
    return result === null ? null : toPublicLead(result);
  }

  async archive(actor: ActorContext, leadId: string, expectedVersion: number): Promise<LeadResponse | null> {
    await this.authorizeFields(actor, "leads:archive", leadId, ["archivedAt"]);
    await this.authorizeFields(actor, "leads:read", leadId, LEAD_RESPONSE_FIELDS);
    const result = await this.repository.archive(actor.tenantId, leadId, expectedVersion);
    return result === null ? null : toPublicLead(result);
  }

  async restore(actor: ActorContext, leadId: string, expectedVersion: number): Promise<LeadResponse | null> {
    await this.authorizeFields(actor, "leads:restore", leadId, ["archivedAt"]);
    await this.authorizeFields(actor, "leads:read", leadId, LEAD_RESPONSE_FIELDS);
    const result = await this.repository.restore(actor.tenantId, leadId, expectedVersion);
    return result === null ? null : toPublicLead(result);
  }

  private async authorizeFields(
    actor: ActorContext,
    action: "leads:create" | "leads:read" | "leads:update" | "leads:assign" | "leads:archive" | "leads:restore",
    recordId: string | undefined,
    fields: readonly string[],
  ): Promise<void> {
    await this.authorize(actor, action, recordId);
    for (const fieldName of fields) {
      const decision = await decideFieldAccess(actor, this.authorization, {
        operation: action === "leads:read" ? "read" : "write",
        fieldId: fieldName,
        resource: createM02AuthorizationResource(actor, "lead", {
          ...(recordId === undefined ? {} : { recordId }),
          fieldName,
        }),
      });
      // This fixed TypeBox response cannot represent per-field masking/omission;
      // deny the operation rather than disclose a partially authorized projection.
      if (decision.effect !== "allow") {
        throw new AuthorizationDeniedError();
      }
    }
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

const LEAD_RESPONSE_FIELDS = [
  "id", "name", "companyName", "statusKey", "ownerId", "version", "createdAt", "updatedAt", "archivedAt",
] as const;

function ownDataKeys(value: object): readonly string[] {
  return Object.keys(value);
}

function toPublicLead(value: LeadResponse): LeadResponse {
  return Object.freeze({
    id: value.id,
    name: value.name,
    companyName: value.companyName,
    statusKey: value.statusKey,
    ownerId: value.ownerId,
    version: value.version,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    archivedAt: value.archivedAt,
  });
}

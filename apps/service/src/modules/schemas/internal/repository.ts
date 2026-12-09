import { and, eq } from "drizzle-orm";
import type { ServiceDatabase, ServiceTransaction } from "../../../persistence/database.js";
import { classifyPostgresWriteError } from "../../../persistence/concurrency.js";
import {
  schemaDefinitions,
  schemaDefinitionRevisions,
  schemaFieldIdentities,
} from "../../../persistence/schema.js";
import type { OperationContext } from "../../../security/operation-context.js";
import {
  AuthorizationDeniedError,
  denyAllAuthorization,
  requireM05Authorization,
  type AuthorizationPolicy,
} from "../../../security/authorization.js";
import type {
  M05SchemaIdentity,
  M05SchemaRevisionReference,
} from "../contracts.js";

/** Private M05 persistence adapter. All tenant scope is derived from verified context. */
export class M05Repository {
  constructor(
    private readonly database: Pick<ServiceDatabase, "orm">,
    private readonly authorization: AuthorizationPolicy = denyAllAuthorization,
  ) {}

  async getSchemaIdentity(input: {
    readonly context: OperationContext;
    readonly schemaId: string;
  }): Promise<M05SchemaIdentity | null> {
    const tenantId = requireTenantId(input.context);
    if (!await mayReadSchema(input.context, this.authorization, input.schemaId)) return null;
    const [row] = await this.database.orm
      .select({
        id: schemaDefinitions.id,
        namespace: schemaDefinitions.namespace,
        schemaKey: schemaDefinitions.schemaKey,
        status: schemaDefinitions.lifecycleStatus,
        version: schemaDefinitions.version,
      })
      .from(schemaDefinitions)
      .where(and(
        eq(schemaDefinitions.tenantId, tenantId),
        eq(schemaDefinitions.id, input.schemaId),
      ))
      .limit(1);

    return row ? toSchemaIdentity(row) : null;
  }

  async getSchemaRevision(input: {
    readonly context: OperationContext;
    readonly schemaId: string;
    readonly revision: number;
  }): Promise<M05SchemaRevisionReference | null> {
    const tenantId = requireTenantId(input.context);
    if (!await mayReadSchema(input.context, this.authorization, input.schemaId)) return null;
    const [row] = await this.database.orm
      .select({
        id: schemaDefinitionRevisions.id,
        schemaId: schemaDefinitionRevisions.schemaId,
        revision: schemaDefinitionRevisions.revision,
        status: schemaDefinitionRevisions.lifecycleStatus,
        version: schemaDefinitionRevisions.version,
      })
      .from(schemaDefinitionRevisions)
      .where(and(
        eq(schemaDefinitionRevisions.tenantId, tenantId),
        eq(schemaDefinitionRevisions.schemaId, input.schemaId),
        eq(schemaDefinitionRevisions.revision, input.revision),
      ))
      .limit(1);

    return row ? toSchemaRevisionReference(row) : null;
  }

  /**
   * Create a durable field identity inside the caller-owned transaction.
   * Definitions, drafts, and publication lifecycle remain outside this adapter.
   */
  async createFieldIdentity(
    transaction: ServiceTransaction,
    input: {
      readonly context: OperationContext;
      readonly schemaId: string;
      readonly fieldId: string;
    },
  ): Promise<void> {
    const tenantId = requireTenantId(input.context);
    await requireM05Authorization(
      requireActor(input.context),
      this.authorization,
      "schemas:manage",
      "schema",
      { resourceId: input.schemaId },
    );
    try {
      await transaction.insert(schemaFieldIdentities).values({
        id: input.fieldId,
        tenantId,
        schemaId: input.schemaId,
      });
    } catch (error) {
      throw classifyPostgresWriteError(error) ?? error;
    }
  }
}

async function mayReadSchema(
  context: OperationContext,
  authorization: AuthorizationPolicy,
  schemaId: string,
): Promise<boolean> {
  try {
    await requireM05Authorization(
      requireActor(context),
      authorization,
      "schemas:read",
      "schema",
      { resourceId: schemaId },
    );
    return true;
  } catch (error) {
    if (error instanceof AuthorizationDeniedError) return false;
    throw error;
  }
}

function requireActor(context: OperationContext) {
  const actor = context.actor;
  if (!actor || actor.contractVersion !== "m09.v1" || !actor.tenantId || !actor.actorId || !actor.membershipId) {
    throw new TypeError("A verified tenant actor is required for M05 authorization.");
  }
  return actor;
}

function requireTenantId(context: OperationContext): string {
  const tenantId = context.actor?.tenantId;
  if (!tenantId || tenantId.trim() === "") {
    throw new TypeError("A verified tenant actor is required for M05 persistence.");
  }
  return tenantId;
}

function toSchemaIdentity(row: {
  readonly id: string;
  readonly namespace: string;
  readonly schemaKey: string;
  readonly status: string;
  readonly version: number;
}): M05SchemaIdentity {
  if (row.status !== "active" && row.status !== "deprecated" && row.status !== "retired") {
    throw new Error("M05 schema identity has an unsupported persisted status.");
  }
  return {
    id: row.id,
    namespace: row.namespace,
    schemaKey: row.schemaKey,
    status: row.status,
    version: row.version,
  };
}

function toSchemaRevisionReference(row: {
  readonly id: string;
  readonly schemaId: string;
  readonly revision: number;
  readonly status: string;
  readonly version: number;
}): M05SchemaRevisionReference {
  if (
    row.status !== "draft" && row.status !== "published" &&
    row.status !== "deprecated" && row.status !== "retired"
  ) {
    throw new Error("M05 schema revision has an unsupported persisted status.");
  }
  return {
    id: row.id,
    schemaId: row.schemaId,
    revision: row.revision,
    status: row.status,
    version: row.version,
  };
}
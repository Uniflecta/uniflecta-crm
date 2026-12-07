import { and, eq } from "drizzle-orm";
import type { ServiceDatabase, ServiceTransaction } from "../../../persistence/database.js";
import { classifyPostgresWriteError } from "../../../persistence/concurrency.js";
import { objectDefinitions, objectRecords } from "../../../persistence/schema.js";
import type { OperationContext } from "../../../security/operation-context.js";
import type {
  M04ObjectDefinitionSummary,
  M04RecordIdentity,
} from "../contracts.js";

export interface CreateObjectIdentityInput {
  readonly context: OperationContext;
  readonly namespace: string;
  readonly objectKey: string;
}

/** Persistence adapter. Kept private to the M04 module by architecture rules. */
export class M04Repository {
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async getObjectDefinition(input: {
    readonly context: OperationContext;
    readonly objectId: string;
  }): Promise<M04ObjectDefinitionSummary | null> {
    const tenantId = requireTenantId(input.context);
    const [row] = await this.database.orm
      .select({
        id: objectDefinitions.id,
        namespace: objectDefinitions.namespace,
        objectKey: objectDefinitions.objectKey,
        status: objectDefinitions.status,
        version: objectDefinitions.version,
      })
      .from(objectDefinitions)
      .where(and(eq(objectDefinitions.tenantId, tenantId), eq(objectDefinitions.id, input.objectId)))
      .limit(1);

    return row ? toObjectDefinitionSummary(row) : null;
  }

  async getRecordIdentity(input: {
    readonly context: OperationContext;
    readonly objectId: string;
    readonly recordId: string;
  }): Promise<M04RecordIdentity | null> {
    const tenantId = requireTenantId(input.context);
    const [row] = await this.database.orm
      .select({
        id: objectRecords.id,
        objectId: objectRecords.objectId,
        objectRevisionId: objectRecords.objectRevisionId,
        schemaId: objectRecords.schemaId,
        schemaRevision: objectRecords.schemaRevision,
        version: objectRecords.version,
      })
      .from(objectRecords)
      .where(and(
        eq(objectRecords.tenantId, tenantId),
        eq(objectRecords.objectId, input.objectId),
        eq(objectRecords.id, input.recordId),
      ))
      .limit(1);

    return row ? row as M04RecordIdentity : null;
  }

  /** Writes always use the caller's transaction; nested work must pass it through. */
  async createObjectIdentity(
    transaction: ServiceTransaction,
    input: CreateObjectIdentityInput,
  ): Promise<M04ObjectDefinitionSummary> {
    const tenantId = requireTenantId(input.context);
    try {
      const [row] = await transaction
        .insert(objectDefinitions)
        .values({ tenantId, namespace: input.namespace, objectKey: input.objectKey })
        .returning({
          id: objectDefinitions.id,
          namespace: objectDefinitions.namespace,
          objectKey: objectDefinitions.objectKey,
          status: objectDefinitions.status,
          version: objectDefinitions.version,
        });
      if (!row) throw new Error("M04 object identity insert returned no row.");
      return toObjectDefinitionSummary(row);
    } catch (error) {
      throw classifyPostgresWriteError(error) ?? error;
    }
  }
}

function requireTenantId(context: OperationContext): string {
  const tenantId = context.actor?.tenantId;
  if (!tenantId || tenantId.trim() === "") {
    throw new TypeError("A verified tenant actor is required for M04 persistence.");
  }
  return tenantId;
}

function toObjectDefinitionSummary(row: {
  readonly id: string;
  readonly namespace: string;
  readonly objectKey: string;
  readonly status: string;
  readonly version: number;
}): M04ObjectDefinitionSummary {
  if (
    row.status !== "draft" &&
    row.status !== "published" &&
    row.status !== "deprecated" &&
    row.status !== "retired"
  ) {
    throw new Error("M04 object definition has an unsupported persisted status.");
  }
  return {
    id: row.id,
    namespace: row.namespace,
    objectKey: row.objectKey,
    status: row.status,
    version: row.version,
  };
}
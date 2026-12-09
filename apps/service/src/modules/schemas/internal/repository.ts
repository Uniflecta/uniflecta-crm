import { and, eq } from "drizzle-orm";
import type { ServiceDatabase, ServiceTransaction } from "../../../persistence/database.js";
import { classifyPostgresWriteError } from "../../../persistence/concurrency.js";
import {
  schemaDefinitions,
  schemaDefinitionRevisions,
  schemaFieldIdentities,
  schemaFieldDefinitions,
  schemaFieldLocalizations,
} from "../../../persistence/schema.js";
import type { OperationContext } from "../../../security/operation-context.js";
import {
  AuthorizationDeniedError,
  decideM05FieldAccess,
  denyAllAuthorization,
  requireM05Authorization,
  type AuthorizationPolicy,
} from "../../../security/authorization.js";
import type {
  M05SchemaIdentity,
  M05SchemaRevisionReference,
} from "../contracts.js";
import {
  createM05DefinitionMetadata,
  normalizeM05FieldDefinition,
  normalizeM05FieldId,
  normalizeM05FieldDefinitionView,
  type M05FieldDefinition,
  type M05FieldDefinitionInput,
} from "../field-definitions.js";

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

  async getFieldDefinition(input: {
    readonly context: OperationContext;
    readonly schemaId: string;
    readonly revision: number;
    readonly fieldId: string;
  }): Promise<M05FieldDefinition | null> {
    const tenantId = requireTenantId(input.context);
    if (!await mayReadSchema(input.context, this.authorization, input.schemaId)) return null;
    const decision = await decideM05FieldAccess(requireActor(input.context), this.authorization, {
      operation: "read",
      fieldId: input.fieldId,
      schemaId: input.schemaId,
    });
    if (decision.effect !== "allow") return null;
    const [row] = await this.database.orm.select({
      schemaId: schemaFieldDefinitions.schemaId,
      schemaRevision: schemaFieldDefinitions.schemaRevision,
      fieldId: schemaFieldDefinitions.fieldId,
      fieldKey: schemaFieldDefinitions.fieldKey,
      typeKey: schemaFieldDefinitions.typeKey,
      typeConfiguration: schemaFieldDefinitions.typeConfiguration,
      lifecycleStatus: schemaFieldDefinitions.lifecycleStatus,
      definitionMetadata: schemaFieldDefinitions.definitionMetadata,
    })
      .from(schemaFieldDefinitions)
      .where(and(
        eq(schemaFieldDefinitions.tenantId, tenantId),
        eq(schemaFieldDefinitions.schemaId, input.schemaId),
        eq(schemaFieldDefinitions.schemaRevision, input.revision),
        eq(schemaFieldDefinitions.fieldId, input.fieldId),
      ))
      .limit(1);
    if (!row) return null;
    const localizations = await this.database.orm.select({
      locale: schemaFieldLocalizations.locale,
      label: schemaFieldLocalizations.label,
      description: schemaFieldLocalizations.description,
      helpText: schemaFieldLocalizations.helpText,
      displayFormat: schemaFieldLocalizations.displayFormat,
    })
      .from(schemaFieldLocalizations)
      .where(and(
        eq(schemaFieldLocalizations.tenantId, tenantId),
        eq(schemaFieldLocalizations.schemaId, input.schemaId),
        eq(schemaFieldLocalizations.schemaRevision, input.revision),
        eq(schemaFieldLocalizations.fieldId, input.fieldId),
      ));
    return normalizeM05FieldDefinitionView({ ...row, localizations });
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

  /**
   * Create a field snapshot in a draft revision. Reusing an existing stable ID
   * permits an explicit rename/localization change in a later revision; IDs
   * themselves remain immutable and are never deleted or reassigned.
   */
  async createFieldDefinition(
    transaction: ServiceTransaction,
    input: {
      readonly context: OperationContext;
      readonly schemaId: string;
      readonly revision: number;
      readonly fieldId: string;
      readonly definition: M05FieldDefinitionInput;
    },
  ): Promise<void> {
    const tenantId = requireTenantId(input.context);
    const actor = requireActor(input.context);
    const fieldId = normalizeM05FieldId(input.fieldId);
    await requireM05Authorization(actor, this.authorization, "schemas:manage", "schema", {
      resourceId: input.schemaId,
    });

    const [revision] = await transaction
      .select({ status: schemaDefinitionRevisions.lifecycleStatus, namespace: schemaDefinitions.namespace })
      .from(schemaDefinitionRevisions)
      .innerJoin(schemaDefinitions, and(
        eq(schemaDefinitions.tenantId, schemaDefinitionRevisions.tenantId),
        eq(schemaDefinitions.id, schemaDefinitionRevisions.schemaId),
      ))
      .where(and(
        eq(schemaDefinitionRevisions.tenantId, tenantId),
        eq(schemaDefinitionRevisions.schemaId, input.schemaId),
        eq(schemaDefinitionRevisions.revision, input.revision),
      ))
      .limit(1);
    if (!revision) throw new TypeError("M05 schema revision is unavailable.");
    if (revision.status !== "draft") throw new TypeError("M05 field definitions can only be added to drafts.");

    const definition = normalizeM05FieldDefinition(input.definition, revision.namespace);
    try {
      const [identity] = await transaction.select({ id: schemaFieldIdentities.id })
        .from(schemaFieldIdentities)
        .where(and(
          eq(schemaFieldIdentities.tenantId, tenantId),
          eq(schemaFieldIdentities.schemaId, input.schemaId),
          eq(schemaFieldIdentities.id, fieldId),
        ))
        .limit(1);
      if (!identity) {
        await transaction.insert(schemaFieldIdentities).values({
          id: fieldId,
          tenantId,
          schemaId: input.schemaId,
        });
      }

      await transaction.insert(schemaFieldDefinitions).values({
        tenantId,
        schemaId: input.schemaId,
        schemaRevision: input.revision,
        fieldId,
        fieldKey: definition.fieldKey,
        typeKey: definition.typeKey,
        typeConfiguration: definition.typeConfiguration,
        definitionMetadata: createM05DefinitionMetadata(definition),
      });
      await transaction.insert(schemaFieldLocalizations).values(definition.localizations.map((localization) => ({
        tenantId,
        schemaId: input.schemaId,
        schemaRevision: input.revision,
        fieldId,
        locale: localization.locale,
        label: localization.label,
        description: localization.description ?? null,
        helpText: localization.helpText ?? null,
        displayFormat: localization.displayFormat,
      })));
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
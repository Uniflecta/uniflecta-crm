import { and, asc, desc, eq } from "drizzle-orm";
import type { ServiceDatabase, ServiceTransaction } from "../../../persistence/database.js";
import { classifyPostgresWriteError } from "../../../persistence/concurrency.js";
import {
  schemaDefinitions,
  schemaDefinitionRevisions,
  schemaFieldIdentities,
  schemaFieldDefinitions,
  schemaFieldLocalizations,
  schemaFieldConstraints,
  schemaFieldExpressionReferences,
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
  M05SchemaRevisionSnapshot,
} from "../contracts.js";
import { m05FieldConstraintKey, type M05FieldConstraint } from "../constraints.js";
import { validateM05UniquenessDefinitions } from "../uniqueness.js";
import {
  M05FieldDefinitionError,
  createM05DefinitionMetadata,
  normalizeM05FieldDefinition,
  normalizeM05FieldId,
  normalizeM05FieldDefinitionView,
  type M05FieldDefinition,
  type M05FieldDefinitionInput,
} from "../field-definitions.js";
import { M05FieldTypeError } from "../type-system.js";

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
    const constraints = await this.database.orm.select({
      constraintKey: schemaFieldConstraints.constraintKey,
      constraintKind: schemaFieldConstraints.constraintKind,
      configuration: schemaFieldConstraints.configuration,
    })
      .from(schemaFieldConstraints)
      .where(and(
        eq(schemaFieldConstraints.tenantId, tenantId),
        eq(schemaFieldConstraints.schemaId, input.schemaId),
        eq(schemaFieldConstraints.schemaRevision, input.revision),
        eq(schemaFieldConstraints.fieldId, input.fieldId),
      ))
      .orderBy(asc(schemaFieldConstraints.constraintKey));
    return normalizeM05FieldDefinitionView({
      ...row,
      constraints: constraints.map(({ constraintKey, constraintKind, configuration }) =>
        constraintKey === m05FieldConstraintKey({ kind: constraintKind, configuration } as M05FieldConstraint)
          ? { kind: constraintKind, configuration }
          : { kind: constraintKind, configuration: null }),
      localizations: localizations.map((localization) => ({
        ...localization,
        ...(localization.description === null ? { description: undefined } : {}),
        ...(localization.helpText === null ? { helpText: undefined } : {}),
      })),
    });
  }

  /**
   * Create a new draft by copying an exact source snapshot. This does not
   * publish, activate, or resolve an operational revision; M18 owns those acts.
   */
  async createDraftRevision(input: {
    readonly transaction: ServiceTransaction;
    readonly context: OperationContext;
    readonly schemaId: string;
    readonly sourceRevision: number;
  }): Promise<M05SchemaRevisionReference> {
    const tenantId = requireTenantId(input.context);
    const actor = requireActor(input.context);
    await requireM05Authorization(actor, this.authorization, "schemas:manage", "schema", {
      resourceId: input.schemaId,
    });

    try {
      const transaction = input.transaction;
      const [schema] = await transaction.select({ id: schemaDefinitions.id, status: schemaDefinitions.lifecycleStatus })
        .from(schemaDefinitions)
        .where(and(
          eq(schemaDefinitions.tenantId, tenantId),
          eq(schemaDefinitions.id, input.schemaId),
        ))
        .for("update")
        .limit(1);
      if (!schema || schema.status === "retired") throw new TypeError("M05 schema is unavailable.");

      const [source] = await transaction.select()
        .from(schemaDefinitionRevisions)
        .where(and(
          eq(schemaDefinitionRevisions.tenantId, tenantId),
          eq(schemaDefinitionRevisions.schemaId, input.schemaId),
          eq(schemaDefinitionRevisions.revision, input.sourceRevision),
        ))
        .for("update")
        .limit(1);
      if (!source || source.lifecycleStatus === "retired") {
        throw new TypeError("M05 source schema revision is unavailable.");
      }

      const [latest] = await transaction.select({ revision: schemaDefinitionRevisions.revision })
        .from(schemaDefinitionRevisions)
        .where(and(
          eq(schemaDefinitionRevisions.tenantId, tenantId),
          eq(schemaDefinitionRevisions.schemaId, input.schemaId),
        ))
        .orderBy(desc(schemaDefinitionRevisions.revision))
        .limit(1);
      const nextRevision = (latest?.revision ?? 0) + 1;

      const definitions = await transaction.select()
        .from(schemaFieldDefinitions)
        .where(and(
          eq(schemaFieldDefinitions.tenantId, tenantId),
          eq(schemaFieldDefinitions.schemaId, input.schemaId),
          eq(schemaFieldDefinitions.schemaRevision, input.sourceRevision),
        ));
      const localizations = await transaction.select()
        .from(schemaFieldLocalizations)
        .where(and(
          eq(schemaFieldLocalizations.tenantId, tenantId),
          eq(schemaFieldLocalizations.schemaId, input.schemaId),
          eq(schemaFieldLocalizations.schemaRevision, input.sourceRevision),
        ));
      const constraints = await transaction.select()
        .from(schemaFieldConstraints)
        .where(and(
          eq(schemaFieldConstraints.tenantId, tenantId),
          eq(schemaFieldConstraints.schemaId, input.schemaId),
          eq(schemaFieldConstraints.schemaRevision, input.sourceRevision),
        ));
      const expressions = await transaction.select()
        .from(schemaFieldExpressionReferences)
        .where(and(
          eq(schemaFieldExpressionReferences.tenantId, tenantId),
          eq(schemaFieldExpressionReferences.schemaId, input.schemaId),
          eq(schemaFieldExpressionReferences.schemaRevision, input.sourceRevision),
        ));

      const [createdRevision] = await transaction.insert(schemaDefinitionRevisions).values({
        tenantId,
        schemaId: input.schemaId,
        revision: nextRevision,
        metadata: source.metadata,
      }).returning({ id: schemaDefinitionRevisions.id, version: schemaDefinitionRevisions.version });
      if (!createdRevision) throw new Error("M05 draft revision creation returned no result.");
      if (definitions.length > 0) {
        await transaction.insert(schemaFieldDefinitions).values(definitions.map((row) => ({
          tenantId,
          schemaId: input.schemaId,
          schemaRevision: nextRevision,
          fieldId: row.fieldId,
          fieldKey: row.fieldKey,
          typeKey: row.typeKey,
          lifecycleStatus: row.lifecycleStatus,
          typeConfiguration: row.typeConfiguration,
          definitionMetadata: row.definitionMetadata,
        })));
      }
      if (localizations.length > 0) {
        await transaction.insert(schemaFieldLocalizations).values(localizations.map((row) => ({
          tenantId,
          schemaId: input.schemaId,
          schemaRevision: nextRevision,
          fieldId: row.fieldId,
          locale: row.locale,
          label: row.label,
          description: row.description,
          helpText: row.helpText,
          displayFormat: row.displayFormat,
        })));
      }
      if (constraints.length > 0) {
        await transaction.insert(schemaFieldConstraints).values(constraints.map((row) => ({
          tenantId,
          schemaId: input.schemaId,
          schemaRevision: nextRevision,
          fieldId: row.fieldId,
          constraintKey: row.constraintKey,
          constraintKind: row.constraintKind,
          configuration: row.configuration,
        })));
      }
      if (expressions.length > 0) {
        await transaction.insert(schemaFieldExpressionReferences).values(expressions.map((row) => ({
          tenantId,
          schemaId: input.schemaId,
          schemaRevision: nextRevision,
          fieldId: row.fieldId,
          expressionId: row.expressionId,
          expressionRevision: row.expressionRevision,
          referenceRole: row.referenceRole,
        })));
      }

      return {
        id: createdRevision.id,
        schemaId: input.schemaId,
        revision: nextRevision,
        status: "draft",
        version: createdRevision.version,
      };
    } catch (error) {
      throw classifyPostgresWriteError(error) ?? error;
    }
  }

  /** Assemble and validate one explicit revision; it never falls back to latest. */
  async assembleSchemaRevision(input: {
    readonly context: OperationContext;
    readonly schemaId: string;
    readonly revision: number;
  }): Promise<M05SchemaRevisionSnapshot | null> {
    const tenantId = requireTenantId(input.context);
    await requireM05Authorization(requireActor(input.context), this.authorization, "schemas:manage", "schema", {
      resourceId: input.schemaId,
    });
    const [revisionRow] = await this.database.orm.select({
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
    if (!revisionRow) return null;
    const reference = toSchemaRevisionReference(revisionRow);

    const rows = await this.database.orm.select({ fieldId: schemaFieldDefinitions.fieldId })
      .from(schemaFieldDefinitions)
      .where(and(
        eq(schemaFieldDefinitions.tenantId, tenantId),
        eq(schemaFieldDefinitions.schemaId, input.schemaId),
        eq(schemaFieldDefinitions.schemaRevision, input.revision),
      ))
      .orderBy(asc(schemaFieldDefinitions.fieldId))
      .limit(513);
    const storedConstraints = await this.database.orm.select({
      fieldId: schemaFieldConstraints.fieldId,
      constraintKey: schemaFieldConstraints.constraintKey,
      constraintKind: schemaFieldConstraints.constraintKind,
      configuration: schemaFieldConstraints.configuration,
    })
      .from(schemaFieldConstraints)
      .where(and(
        eq(schemaFieldConstraints.tenantId, tenantId),
        eq(schemaFieldConstraints.schemaId, input.schemaId),
        eq(schemaFieldConstraints.schemaRevision, input.revision),
      ))
      .limit(4097);
    const storedExpressions = await this.database.orm.select({ id: schemaFieldExpressionReferences.id })
      .from(schemaFieldExpressionReferences)
      .where(and(
        eq(schemaFieldExpressionReferences.tenantId, tenantId),
        eq(schemaFieldExpressionReferences.schemaId, input.schemaId),
        eq(schemaFieldExpressionReferences.schemaRevision, input.revision),
      ))
      .limit(1);
    const fields: M05FieldDefinition[] = [];
    const issues: Array<{ code: string; path: string; fieldId?: string }> = [];
    const constraintsByField = new Map<string, Array<{ kind: string; configuration: unknown }>>();
    if (storedConstraints.length > 4096) issues.push({ code: "M05_SCHEMA_CONSTRAINT_LIMIT_EXCEEDED", path: "constraints" });
    for (const constraint of storedConstraints.slice(0, 4096)) {
      const fieldConstraints = constraintsByField.get(constraint.fieldId) ?? [];
      fieldConstraints.push({ kind: constraint.constraintKind, configuration: constraint.configuration });
      constraintsByField.set(constraint.fieldId, fieldConstraints);
    }
    if (storedExpressions.length > 0) {
      issues.push({ code: "M05_SCHEMA_EXPRESSION_VALIDATION_UNAVAILABLE", path: "expressions" });
    }
    for (const { fieldId } of rows.slice(0, 512)) {
      try {
        const definition = await this.getFieldDefinition({ ...input, fieldId });
        if (definition) {
          const persistedConstraints = (constraintsByField.get(fieldId) ?? [])
            .map(({ kind, configuration }) => ({ kind, configuration }))
            .sort((left, right) => left.kind.localeCompare(right.kind));
          if (JSON.stringify(definition.constraints) !== JSON.stringify(persistedConstraints)) {
            issues.push({ code: "M05_FIELD_CONSTRAINT_INVALID", path: "fields", fieldId });
          }
          fields.push(definition);
        }
        else issues.push({ code: "M05_SCHEMA_FIELD_ACCESS_INCOMPLETE", path: "fields" });
      } catch (error) {
        if (!(error instanceof M05FieldDefinitionError) && !(error instanceof M05FieldTypeError)) {
          throw error;
        }
        issues.push(toSafeValidationIssue(error));
      }
    }
    if (rows.length > 512) {
      issues.push({ code: "M05_SCHEMA_FIELD_LIMIT_EXCEEDED", path: "fields" });
    }
    try {
      validateM05UniquenessDefinitions(fields);
    } catch {
      issues.push({ code: "M05_UNIQUENESS_DEFINITION_INVALID", path: "constraints" });
    }
    return {
      revision: reference,
      fields,
      valid: issues.length === 0 && rows.length <= 512,
      issues: issues.slice(0, 256),
    };
  }

  /**
   * Create a durable field identity inside the caller-owned transaction.
    * Revision publication lifecycle remains outside this adapter and belongs to M18.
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
    * permits explicit renames/localization changes; IDs are never reassigned.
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
      .for("update")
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
      if (definition.constraints.length > 0) {
        await transaction.insert(schemaFieldConstraints).values(definition.constraints.map((constraint) => ({
          tenantId,
          schemaId: input.schemaId,
          schemaRevision: input.revision,
          fieldId,
          constraintKey: m05FieldConstraintKey(constraint),
          constraintKind: constraint.kind,
          configuration: constraint.configuration,
        })));
      }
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

function toSafeValidationIssue(_error: unknown): { code: string; path: string } {
  return { code: "M05_FIELD_DEFINITION_INVALID", path: "fields" };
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
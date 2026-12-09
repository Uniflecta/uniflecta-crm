import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ServiceTransaction } from "../../persistence/database.js";
import { ConcurrencyError } from "../../persistence/concurrency.js";
import type { M05SchemaRevisionSnapshot } from "./contracts.js";
import type { M05FieldDefinition } from "./field-definitions.js";
import type { M05CanonicalValue } from "./type-system.js";

export type M05UniqueScope = "tenant" | "object" | "declared";

/** Internal M04 handoff. Treat tuple values as sensitive and never expose/log them. */
export interface M05UniquenessClaim {
  /** Opaque digest suitable for lock acquisition; contains no candidate value. */
  readonly lockKey: string;
  readonly scope: M05UniqueScope;
  readonly fieldIds: readonly string[];
  readonly scopeFieldIds: readonly string[];
  readonly scopeValues: readonly M05CanonicalValue[];
  readonly tuple: readonly M05CanonicalValue[];
}

export class M05UniquenessDefinitionError extends TypeError {
  constructor() {
    super("M05_UNIQUENESS_DEFINITION_INVALID");
    this.name = "M05UniquenessDefinitionError";
  }
}

/** Stable, non-disclosing business conflict used by the M04 record-write adapter. */
export class M05UniquenessConflictError extends ConcurrencyError {
  constructor() {
    super("M05_UNIQUENESS_CONFLICT", false, "The request could not be completed.");
    this.name = "M05UniquenessConflictError";
  }
}

/** Fail-closed candidate issue, with no field/value details. */
export class M05UniquenessCandidateError extends TypeError {
  readonly code = "M05_UNIQUENESS_CANDIDATE_INVALID" as const;

  constructor() {
    super("M05_UNIQUENESS_CANDIDATE_INVALID");
    this.name = "M05UniquenessCandidateError";
  }
}

/**
 * Prepare candidate keys from a complete proposed record payload. M04 must
 * acquire transaction-scoped locks for these keys, then compare active record
 * payloads and write in the same transaction. This helper deliberately does
 * not query M04 storage or mistake a precheck for enforcement.
 */
export function prepareM05UniquenessClaims(input: {
  readonly schema: M05SchemaRevisionSnapshot;
  readonly tenantId: string;
  readonly objectId: string;
  /** Full proposed payload keyed by stable field ID, after M05 normalization. */
  readonly values: Readonly<Record<string, M05CanonicalValue>>;
}): readonly M05UniquenessClaim[] {
  const { schema, tenantId, objectId, values } = input;
  if (!schema.valid || schema.revision.status !== "published" || !isUuid(tenantId) || !isUuid(objectId)) {
    throw new M05UniquenessDefinitionError();
  }

  const fields = new Map(schema.fields.map((field) => [field.fieldId.toLowerCase(), field]));
  const singles: Array<{ field: M05FieldDefinition; configuration: UniqueConfiguration }> = [];
  const groups = new Map<string, Array<{ field: M05FieldDefinition; configuration: UniqueConfiguration }>>();
  for (const field of schema.fields) {
    for (const constraint of field.constraints) {
      if (constraint.kind !== "unique") continue;
      const configuration = constraint.configuration as UniqueConfiguration;
      const groupId = configuration.groupId;
      if (groupId === undefined) singles.push({ field, configuration });
      else {
        const group = groups.get(groupId) ?? [];
        group.push({ field, configuration });
        groups.set(groupId, group);
      }
    }
  }

  const claims: M05UniquenessClaim[] = [];
  for (const { field, configuration } of singles) {
    const fieldId = field.fieldId.toLowerCase();
    const value = getValue(values, fieldId);
    if (value === undefined || (value === null && configuration.nulls !== "equal")) continue;
    claims.push(makeClaim({
      tenantId,
      objectId,
      schemaId: schema.revision.schemaId,
      scope: configuration.scope,
      fields: [field],
      scopeFieldIds: validateScopeFields(configuration, fields),
      values,
      caseSensitive: configuration.caseSensitive,
    }));
  }

  for (const [groupId, members] of groups) {
    if (members.length < 2) throw new M05UniquenessDefinitionError();
    const first = members[0]!.configuration;
    if (members.some(({ configuration }) => !sameUniqueConfiguration(first, configuration))) {
      throw new M05UniquenessDefinitionError();
    }
    const memberFields = members.map(({ field }) => field).sort((a, b) => a.fieldId.localeCompare(b.fieldId));
    if (new Set(memberFields.map(({ fieldId }) => fieldId.toLowerCase())).size !== memberFields.length) {
      throw new M05UniquenessDefinitionError();
    }
    const memberValues = memberFields.map(({ fieldId }) => getValue(values, fieldId.toLowerCase()));
    if (memberValues.some((value) => value === undefined) ||
        (first.nulls !== "equal" && memberValues.some((value) => value === null))) continue;
    claims.push(makeClaim({
      tenantId,
      objectId,
      schemaId: schema.revision.schemaId,
      scope: first.scope,
      fields: memberFields,
      scopeFieldIds: validateScopeFields(first, fields),
      values,
      caseSensitive: first.caseSensitive,
      groupId,
    }));
  }

  return Object.freeze(claims.sort((a, b) => a.lockKey.localeCompare(b.lockKey)));
}

/**
 * Acquire all candidate locks in stable order. M04 must then check non-archived
 * records and mutate in this exact transaction; locks release on commit/rollback.
 */
export async function acquireM05UniquenessLocks(
  transaction: ServiceTransaction,
  claims: readonly M05UniquenessClaim[],
): Promise<void> {
  const keys = [...new Set(claims.map(({ lockKey }) => lockKey))].sort();
  for (const key of keys) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new M05UniquenessCandidateError();
    await transaction.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
}

/** Execute M04's record-set conflict check only after candidate locks are held. */
export async function enforceM05UniquenessAtomically<T>(input: {
  readonly transaction: ServiceTransaction;
  readonly claims: readonly M05UniquenessClaim[];
  /** M04 must establish write authority and any required field-read policy before probing records. */
  readonly authorizeConflictCheck: () => Promise<void>;
  /** Must query M04-owned active records using this transaction and exclude the updated record. */
  readonly hasConflict: (transaction: ServiceTransaction, claims: readonly M05UniquenessClaim[]) => Promise<boolean>;
  /** Must perform the record mutation using the same transaction. */
  readonly write: (transaction: ServiceTransaction) => Promise<T>;
}): Promise<T> {
  await input.authorizeConflictCheck();
  await acquireM05UniquenessLocks(input.transaction, input.claims);
  if (input.claims.length > 0 && await input.hasConflict(input.transaction, input.claims)) {
    throw new M05UniquenessConflictError();
  }
  return input.write(input.transaction);
}

/** Cross-field checks which require the complete immutable schema snapshot. */
export function validateM05UniquenessDefinitions(fields: readonly M05FieldDefinition[]): void {
  const byId = new Map(fields.map((field) => [field.fieldId.toLowerCase(), field]));
  const groups = new Map<string, Array<{ field: M05FieldDefinition; configuration: UniqueConfiguration }>>();
  for (const field of fields) {
    for (const constraint of field.constraints) {
      if (constraint.kind !== "unique") continue;
      const configuration = constraint.configuration as UniqueConfiguration;
      validateScopeFields(configuration, byId);
      if (!configuration.caseSensitive && field.typeKey !== "text" && field.typeKey !== "long_text") {
        throw new M05UniquenessDefinitionError();
      }
      if (configuration.groupId !== undefined) {
        const group = groups.get(configuration.groupId) ?? [];
        group.push({ field, configuration });
        groups.set(configuration.groupId, group);
      }
    }
  }
  for (const members of groups.values()) {
    if (members.length < 2 || members.some(({ configuration }) => !sameUniqueConfiguration(members[0]!.configuration, configuration))) {
      throw new M05UniquenessDefinitionError();
    }
  }
}

interface UniqueConfiguration {
  readonly scope: M05UniqueScope;
  readonly caseSensitive: boolean;
  readonly nulls: "distinct" | "equal";
  readonly groupId?: string;
  readonly scopeFieldIds?: readonly string[];
}

function makeClaim(input: {
  tenantId: string;
  objectId: string;
  schemaId: string;
  scope: M05UniqueScope;
  fields: readonly M05FieldDefinition[];
  scopeFieldIds: readonly string[];
  values: Readonly<Record<string, M05CanonicalValue>>;
  caseSensitive: boolean;
  groupId?: string;
}): M05UniquenessClaim {
  const fieldIds = input.fields.map(({ fieldId }) => fieldId.toLowerCase());
  const tuple = input.fields.map(({ fieldId }) => canonicalUniqueValue(
    getValue(input.values, fieldId.toLowerCase())!,
    input.caseSensitive,
  ));
  const scopeValues = input.scopeFieldIds.map((fieldId) => getValue(input.values, fieldId));
  if (scopeValues.some((value) => value === undefined || value === null)) throw new M05UniquenessCandidateError();
  const canonicalScopeValues = scopeValues as M05CanonicalValue[];
  const definitionKey = {
    tenantId: input.tenantId.toLowerCase(),
    schemaId: input.schemaId.toLowerCase(),
    ...(input.scope === "object" ? { objectId: input.objectId.toLowerCase() } : {}),
    scope: input.scope,
    fieldIds,
    groupId: input.groupId ?? null,
    scopeFieldIds: input.scopeFieldIds,
  };
  const match = stableJson({ definitionKey, scopeValues: canonicalScopeValues, tuple });
  const lockKey = createHash("sha256").update(match).digest("hex");
  return Object.freeze({
    lockKey,
    scope: input.scope,
    fieldIds: Object.freeze(fieldIds),
    scopeFieldIds: input.scopeFieldIds,
    scopeValues: Object.freeze(canonicalScopeValues),
    tuple: Object.freeze(tuple),
  });
}

function canonicalUniqueValue(value: M05CanonicalValue, caseSensitive: boolean): M05CanonicalValue {
  if (typeof value === "string" && !caseSensitive) return value.normalize("NFC").toLowerCase().normalize("NFC");
  return value;
}

function validateScopeFields(configuration: UniqueConfiguration, fields: ReadonlyMap<string, M05FieldDefinition>): readonly string[] {
  const ids = (configuration.scopeFieldIds ?? []).map((id) => id.toLowerCase());
  if ((configuration.scope === "declared") !== (ids.length > 0) ||
      ids.some((id) => !fields.has(id)) || new Set(ids).size !== ids.length) {
    throw new M05UniquenessDefinitionError();
  }
  return Object.freeze(ids.sort());
}

function sameUniqueConfiguration(left: UniqueConfiguration, right: UniqueConfiguration): boolean {
  return left.scope === right.scope && left.caseSensitive === right.caseSensitive && left.nulls === right.nulls &&
    stableJson([...(left.scopeFieldIds ?? [])].sort()) === stableJson([...(right.scopeFieldIds ?? [])].sort());
}

function getValue(values: Readonly<Record<string, M05CanonicalValue>>, fieldId: string): M05CanonicalValue | undefined {
  const direct = Object.getOwnPropertyDescriptor(values, fieldId);
  if (direct && Object.hasOwn(direct, "value")) return direct.value as M05CanonicalValue;
  const match = Object.keys(values).find((key) => key.toLowerCase() === fieldId.toLowerCase());
  if (match === undefined) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(values, match);
  if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new M05UniquenessDefinitionError();
  return descriptor.value as M05CanonicalValue;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
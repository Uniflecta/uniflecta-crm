import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import type { ActorContext } from "./identity-types.js";
import {
  AuthorizationDeniedError,
  decideFieldAccess,
  type AuthorizationPolicy,
  type AuthorizationResource,
} from "./authorization.js";
import {
  M09_CONTRACT_VERSION,
  M09ResourceTypeSchema,
  type FieldDecision,
} from "./contracts.js";

const uuid = { format: "uuid" } as const;
const fieldPathSegment = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: "^[a-z][a-zA-Z0-9_]*$",
});
const sensitivitySchema = Type.Union([
  Type.Literal("public"),
  Type.Literal("internal"),
  Type.Literal("confidential"),
  Type.Literal("restricted"),
]);

export const M09FieldMetadataSchema = Type.Object({
  fieldId: Type.String(uuid),
  /** Public output location; values are sourced by stable field ID, never by this path. */
  path: Type.Array(fieldPathSegment, { minItems: 1, maxItems: 16 }),
  sensitivity: sensitivitySchema,
  /** Every input to a calculated field; authorization is checked before its value is returned. */
  derivedFrom: Type.Optional(Type.Array(Type.String(uuid), { maxItems: 64 })),
}, { additionalProperties: false });

export const M09FieldCatalogSchema = Type.Object({
  contractVersion: Type.Literal(M09_CONTRACT_VERSION),
  tenantId: Type.String(uuid),
  resourceType: M09ResourceTypeSchema,
  resourceId: Type.String({ minLength: 1, maxLength: 128 }),
  schemaId: Type.String(uuid),
  schemaRevision: Type.Integer({ minimum: 1 }),
  metadataRevision: Type.String({ minLength: 1, maxLength: 128 }),
  fields: Type.Array(M09FieldMetadataSchema, { maxItems: 512 }),
}, { additionalProperties: false });

export type M09FieldMetadata = Static<typeof M09FieldMetadataSchema>;
export type M09FieldCatalog = Static<typeof M09FieldCatalogSchema>;
export type M09FieldEffect = FieldDecision["effect"];

/** Redaction is deliberately a fixed marker; callers cannot provide a value-derived mask. */
export const M09_REDACTED_VALUE = "[REDACTED]" as const;

export interface M09FieldCapability {
  readonly fieldId: string;
  readonly read: M09FieldEffect;
  readonly write: boolean;
  readonly export: M09FieldEffect;
}

export class M09FieldMetadataUnavailableError extends Error {
  readonly code = "DEPENDENCY_UNAVAILABLE";
  readonly statusCode = 503;

  constructor() {
    super("The request could not be completed.");
    this.name = "M09FieldMetadataUnavailableError";
  }
}

interface FieldAccessBase {
  readonly actor: ActorContext;
  readonly policy: AuthorizationPolicy;
  readonly catalog: unknown;
  readonly expectedResourceType: string;
  readonly expectedResourceId: string;
  readonly expectedSchemaId: string;
  readonly expectedSchemaRevision: number;
  readonly expectedMetadataRevision: string;
  readonly expectedPolicyVersion?: number;
  /** Optional, trusted owner-resolved attributes; tenant authority is always actor-derived. */
  readonly resourceAttributes?: AuthorizationResource["attributes"];
}

/**
 * Apply independent field decisions to an owner-projected record. Every decision is
 * resolved before any field value is read. Unknown values are never copied to output.
 */
export async function authorizeAndProjectFields(input: FieldAccessBase & {
  readonly operation: "read" | "export";
  readonly values: unknown;
}): Promise<Readonly<Record<string, unknown>>> {
  const catalog = validateCatalog(input);
  const decisions = await resolveCatalogDecisions(input, catalog, input.operation);
  const source = requireDataRecord(input.values);
  const output: Record<string, unknown> = {};
  const budget = { nodes: 10_000 };

  for (const field of catalog.fields) {
    const decision = decisions.get(field.fieldId)!;
    if (decision === "omit") continue;
    if (decision === "mask") {
      setPath(output, field.path, M09_REDACTED_VALUE);
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(source, field.fieldId);
    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, "value")) throw new M09FieldMetadataUnavailableError();
    setPath(output, field.path, copyBoundedJsonValue(descriptor.value, budget, 0, new WeakSet()));
  }
  return Object.freeze(output);
}

/**
 * Validate field writes against the exact catalog before inspecting candidate values.
 * Input keys are stable field IDs; output keys remain stable IDs for the M05/M04 adapter.
 */
export async function authorizeFieldWrites(input: FieldAccessBase & {
  readonly values: unknown;
}): Promise<Readonly<Record<string, unknown>>> {
  const catalog = validateCatalog(input);
  const payload = requireDataRecord(input.values);
  let keys: string[];
  try {
    keys = Object.keys(payload);
  } catch {
    throw new M09FieldMetadataUnavailableError();
  }
  const byId = new Map(catalog.fields.map((field) => [field.fieldId, field]));
  if (keys.length > 512 || keys.some((key) => !byId.has(key))) {
    throw new AuthorizationDeniedError();
  }

  // Authorize the full field set first. No candidate value or accessor is inspected here.
  for (const fieldId of keys) {
    const field = byId.get(fieldId)!;
    const decision = await resolveOne(input, catalog, field, "write");
    if (decision.effect !== "allow" ||
      requiresSensitiveAction(field) && !(await sensitiveAllowed(input, catalog, field))) {
      throw new AuthorizationDeniedError();
    }
  }

  const output: Record<string, unknown> = {};
  const budget = { nodes: 10_000 };
  for (const fieldId of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(payload, fieldId);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new AuthorizationDeniedError();
    Object.defineProperty(output, fieldId, {
      value: copyBoundedJsonValue(descriptor.value, budget, 0, new WeakSet()),
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
  return Object.freeze(output);
}

/**
 * Derived/aggregate consumers must call this before computing. Any inaccessible input
 * makes the derived result unavailable; checking only the result field is insufficient.
 */
export async function authorizeFieldDependencies(input: FieldAccessBase & {
  readonly fieldId: string;
}): Promise<void> {
  const catalog = validateCatalog(input);
  const field = catalog.fields.find((candidate) => candidate.fieldId === input.fieldId);
  if (!field) throw new M09FieldMetadataUnavailableError();
  const resultDecision = await resolveOne(input, catalog, field, "read");
  if (resultDecision.effect !== "allow" ||
      requiresSensitiveAction(field) && !(await sensitiveAllowed(input, catalog, field))) {
    throw new AuthorizationDeniedError();
  }
  for (const dependencyId of field.derivedFrom ?? []) {
    const dependency = catalog.fields.find((candidate) => candidate.fieldId === dependencyId);
    if (!dependency) throw new M09FieldMetadataUnavailableError();
    const decision = await resolveOne(input, catalog, dependency, "read");
    if (decision.effect !== "allow" ||
      requiresSensitiveAction(dependency) && !(await sensitiveAllowed(input, catalog, dependency))) {
      throw new AuthorizationDeniedError();
    }
  }
}

/** Server capability hints for UI state; service operations must still authorize. */
export async function getFieldCapabilities(input: FieldAccessBase): Promise<readonly M09FieldCapability[]> {
  const catalog = validateCatalog(input);
  const capabilities: M09FieldCapability[] = [];
  for (const field of catalog.fields) {
    const [read, write, exportDecision] = await Promise.all([
      resolveOne(input, catalog, field, "read"),
      resolveOne(input, catalog, field, "write"),
      resolveOne(input, catalog, field, "export"),
    ]);
    const readEffect = requiresSensitiveAction(field) && read.effect === "allow" &&
      !(await sensitiveAllowed(input, catalog, field)) ? "omit" : read.effect;
    const canWrite = write.effect === "allow" &&
      (!requiresSensitiveAction(field) || await sensitiveAllowed(input, catalog, field));
    const exportEffect = requiresSensitiveAction(field) && exportDecision.effect === "allow" &&
      !(await sensitiveAllowed(input, catalog, field)) ? "omit" : exportDecision.effect;
    if (readEffect !== "allow" && readEffect !== "mask" && !canWrite &&
        exportEffect !== "allow" && exportEffect !== "mask") continue;
    capabilities.push(Object.freeze({
      fieldId: field.fieldId,
      read: readEffect,
      write: canWrite,
      export: exportEffect,
    }));
  }
  return Object.freeze(capabilities);
}

function validateCatalog(input: FieldAccessBase): M09FieldCatalog {
  const { catalog } = input;
  if (!Value.Check(M09FieldCatalogSchema, catalog)) throw new M09FieldMetadataUnavailableError();
  const checked = catalog as M09FieldCatalog;
  if (checked.tenantId !== input.actor.tenantId ||
      checked.resourceType !== input.expectedResourceType ||
      checked.resourceId !== input.expectedResourceId ||
      checked.schemaId.toLowerCase() !== input.expectedSchemaId.toLowerCase() ||
      checked.schemaRevision !== input.expectedSchemaRevision ||
      checked.metadataRevision !== input.expectedMetadataRevision) {
    throw new M09FieldMetadataUnavailableError();
  }
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const field of checked.fields) {
    const path = field.path.join(".");
    if (ids.has(field.fieldId) || paths.has(path)) throw new M09FieldMetadataUnavailableError();
    ids.add(field.fieldId);
    paths.add(path);
  }
  for (const field of checked.fields) {
    for (const dependencyId of field.derivedFrom ?? []) {
      if (!ids.has(dependencyId) || dependencyId === field.fieldId) throw new M09FieldMetadataUnavailableError();
    }
  }
  assertNoPathCollisions(paths);
  assertNoDerivedCycles(checked.fields);
  return checked;
}

async function resolveCatalogDecisions(
  input: FieldAccessBase,
  catalog: M09FieldCatalog,
  operation: "read" | "export",
): Promise<Map<string, "allow" | "mask" | "omit">> {
  const decisions = new Map<string, "allow" | "mask" | "omit">();
  const rawDecisions = new Map<string, FieldDecision>();
  for (const field of catalog.fields) rawDecisions.set(field.fieldId, await resolveOne(input, catalog, field, operation));

  // A calculated value is never returned when any of its declared inputs is not readable.
  for (const field of catalog.fields) {
    const decision = rawDecisions.get(field.fieldId)!;
    if (decision.effect === "deny") throw new AuthorizationDeniedError();
    if (decision.effect === "omit") {
      decisions.set(field.fieldId, "omit");
      continue;
    }
    if (decision.effect === "mask") {
      decisions.set(field.fieldId, "mask");
      continue;
    }
    let omitDerived = false;
    for (const dependencyId of field.derivedFrom ?? []) {
      const dependency = catalog.fields.find((candidate) => candidate.fieldId === dependencyId)!;
      const dependencyDecision = await resolveOne(input, catalog, dependency, "read");
        if (dependencyDecision.effect !== "allow" ||
          requiresSensitiveAction(dependency) && !(await sensitiveAllowed(input, catalog, dependency))) {
        omitDerived = true;
        break;
      }
    }
    if (requiresSensitiveAction(field) && !(await sensitiveAllowed(input, catalog, field))) {
      omitDerived = true;
    }
    decisions.set(field.fieldId, omitDerived ? "omit" : "allow");
  }
  return decisions;
}

async function resolveOne(
  input: FieldAccessBase,
  catalog: M09FieldCatalog,
  field: M09FieldMetadata,
  operation: FieldDecision["operation"],
): Promise<FieldDecision> {
  const attributes = Object.freeze({
    ...(input.resourceAttributes ?? {}),
    schemaId: catalog.schemaId,
    schemaRevision: catalog.schemaRevision,
    metadataRevision: catalog.metadataRevision,
    resourceType: catalog.resourceType,
    fieldPath: field.path.join("."),
    sensitivity: field.sensitivity,
  });
  const decision = await decideFieldAccess(input.actor, input.policy, {
    operation,
    fieldId: field.fieldId,
    resource: Object.freeze({
      objectType: "schema_field",
      recordId: catalog.resourceId,
      fieldName: field.path.join("."),
      tenantId: input.actor.tenantId,
      attributes,
    }),
  });
  if (input.expectedPolicyVersion !== undefined && decision.policyVersion !== input.expectedPolicyVersion) {
    throw new M09FieldMetadataUnavailableError();
  }
  return decision;
}

async function sensitiveAllowed(
  input: FieldAccessBase,
  catalog: M09FieldCatalog,
  field: M09FieldMetadata,
): Promise<boolean> {
  return (await resolveOne(input, catalog, field, "sensitive")).effect === "allow";
}

function requiresSensitiveAction(field: M09FieldMetadata): boolean {
  return field.sensitivity === "confidential" || field.sensitivity === "restricted";
}

function requireDataRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new M09FieldMetadataUnavailableError();
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new M09FieldMetadataUnavailableError();
  } catch {
    throw new M09FieldMetadataUnavailableError();
  }
  return value as Record<string, unknown>;
}

function copyBoundedJsonValue(value: unknown, budget: { nodes: number }, depth: number, ancestors: WeakSet<object>): unknown {
  budget.nodes -= 1;
  if (budget.nodes < 0 || depth > 32) throw new M09FieldMetadataUnavailableError();
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new M09FieldMetadataUnavailableError();
    return value;
  }
  if (typeof value === "string") {
    if (value.length > 1_000_000) throw new M09FieldMetadataUnavailableError();
    return value;
  }
  if (typeof value !== "object") throw new M09FieldMetadataUnavailableError();
  if (ancestors.has(value)) throw new M09FieldMetadataUnavailableError();
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > 10_000) throw new M09FieldMetadataUnavailableError();
      return value.map((entry) => copyBoundedJsonValue(entry, budget, depth + 1, ancestors));
    }
    const object = requireDataRecord(value);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(object)) {
      if (key.length > 256 || key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new M09FieldMetadataUnavailableError();
      }
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new M09FieldMetadataUnavailableError();
      Object.defineProperty(result, key, {
        value: copyBoundedJsonValue(descriptor.value, budget, depth + 1, ancestors),
        enumerable: true,
        configurable: false,
        writable: false,
      });
    }
    return Object.freeze(result);
  } catch (error) {
    if (error instanceof M09FieldMetadataUnavailableError) throw error;
    throw new M09FieldMetadataUnavailableError();
  } finally {
    ancestors.delete(value);
  }
}

function setPath(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let cursor = target;
  for (const segment of path.slice(0, -1)) {
    const descriptor = Object.getOwnPropertyDescriptor(cursor, segment);
    if (!descriptor) {
      Object.defineProperty(cursor, segment, {
        value: {}, enumerable: true, configurable: true, writable: true,
      });
    }
    const next = Object.getOwnPropertyDescriptor(cursor, segment)?.value;
    if (next === null || typeof next !== "object" || Array.isArray(next)) {
      throw new M09FieldMetadataUnavailableError();
    }
    cursor = next as Record<string, unknown>;
  }
  Object.defineProperty(cursor, path[path.length - 1]!, {
    value, enumerable: true, configurable: false, writable: false,
  });
}

function assertNoPathCollisions(paths: Set<string>): void {
  for (const path of paths) {
    const segments = path.split(".");
    for (let index = 1; index < segments.length; index += 1) {
      if (paths.has(segments.slice(0, index).join("."))) throw new M09FieldMetadataUnavailableError();
    }
  }
}

function assertNoDerivedCycles(fields: readonly M09FieldMetadata[]): void {
  const byId = new Map(fields.map((field) => [field.fieldId, field]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new M09FieldMetadataUnavailableError();
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id)?.derivedFrom ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const field of fields) visit(field.fieldId);
}

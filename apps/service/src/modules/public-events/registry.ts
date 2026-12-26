import { Value } from "typebox/value";
import {
  createPublicDomainEventSchema,
  type ParsedPublicDomainEvent,
  type PublicDomainEvent,
  type PublicDomainEventDefinition,
} from "./contracts.js";
import { parseUtcInstant, parseUuid } from "../../shared/value-conventions.js";
import type { TSchema } from "@fastify/type-provider-typebox";

export type PublicDomainEventErrorCode =
  | "invalid_envelope"
  | "invalid_definition"
  | "duplicate_definition"
  | "unsupported_type"
  | "unsupported_version"
  | "invalid_payload";

/** A stable, value-free validation error suitable for internal contract handling. */
export class PublicDomainEventValidationError extends TypeError {
  constructor(readonly code: PublicDomainEventErrorCode, message: string) {
    super(message);
    this.name = "PublicDomainEventValidationError";
  }
}

type AnyPublicDomainEventDefinition = PublicDomainEventDefinition<TSchema>;

/**
 * Validate and freeze a definition when it enters a registry. Schemas must be
 * closed objects recursively so accidental fields cannot widen disclosure.
 */
export function definePublicDomainEvent<TPayloadSchema extends TSchema>(
  definition: PublicDomainEventDefinition<TPayloadSchema>,
): PublicDomainEventDefinition<TPayloadSchema> {
  validateDefinition(definition);
  deepFreeze(definition);
  return definition;
}

export class PublicDomainEventRegistry<
  const TDefinitions extends readonly AnyPublicDomainEventDefinition[],
> {
  readonly #byTypeAndVersion: ReadonlyMap<string, AnyPublicDomainEventDefinition>;
  readonly #definitions: readonly AnyPublicDomainEventDefinition[];

  constructor(definitions: TDefinitions) {
    const byTypeAndVersion = new Map<string, AnyPublicDomainEventDefinition>();
    const frozenDefinitions: AnyPublicDomainEventDefinition[] = [];

    for (const input of definitions) {
      const definition = definePublicDomainEvent(input);
      const key = definitionKey(definition.type, definition.schemaVersion);
      if (byTypeAndVersion.has(key)) {
        throw new PublicDomainEventValidationError(
          "duplicate_definition",
          "A public event type and schema version may be registered only once.",
        );
      }
      byTypeAndVersion.set(key, definition);
      frozenDefinitions.push(definition);
    }

    this.#byTypeAndVersion = byTypeAndVersion;
    this.#definitions = Object.freeze(frozenDefinitions);
    Object.freeze(this);
  }

  get(type: string, schemaVersion: number): AnyPublicDomainEventDefinition | undefined {
    return this.#byTypeAndVersion.get(definitionKey(type, schemaVersion));
  }

  list(): readonly AnyPublicDomainEventDefinition[] {
    return this.#definitions;
  }

  parse(value: unknown): ParsedPublicDomainEvent<TDefinitions[number]> {
    if (!isRecord(value)) {
      throw invalidEnvelope();
    }

    const type = value.type;
    const schemaVersion = value.schemaVersion;
    if (!isEventType(type) || !Number.isSafeInteger(schemaVersion) || (schemaVersion as number) < 1) {
      throw invalidEnvelope();
    }

    const definition = this.#byTypeAndVersion.get(definitionKey(type, schemaVersion as number));
    if (!definition) {
      const hasType = this.#definitions.some((registered) => registered.type === type);
      if (!hasType) {
        throw new PublicDomainEventValidationError(
          "unsupported_type",
          "The public event type is not registered.",
        );
      }
      throw new PublicDomainEventValidationError(
        "unsupported_version",
        "The public event schema version is not registered.",
      );
    }

    const schema = createPublicDomainEventSchema(definition.payloadSchema);
    if (!Value.Check(schema, value)) {
      throw new PublicDomainEventValidationError(
        "invalid_payload",
        "The public event does not match its registered schema.",
      );
    }

    let id: string;
    let occurredAt: string;
    try {
      id = parseUuid(value.id);
      occurredAt = parseUtcInstant(value.occurredAt);
    } catch {
      throw invalidEnvelope();
    }

    const subject = value.subject;
    if (
      !isRecord(subject) ||
      subject.type !== definition.subject.type ||
      typeof subject.id !== "string" ||
      subject.id.trim() !== subject.id
    ) {
      throw invalidEnvelope();
    }

    const event = {
      id,
      type: definition.type,
      schemaVersion: definition.schemaVersion,
      tenantScope: "tenant" as const,
      occurredAt,
      subject: {
        type: definition.subject.type,
        id: subject.id,
      },
      payload: cloneJsonValue(value.payload),
    };
    deepFreeze(event);
    return event as ParsedPublicDomainEvent<TDefinitions[number]>;
  }
}

export function createPublicDomainEventRegistry<
  const TDefinitions extends readonly AnyPublicDomainEventDefinition[],
>(definitions: TDefinitions): PublicDomainEventRegistry<TDefinitions> {
  return new PublicDomainEventRegistry(definitions);
}

/** Parse one value using a particular owner-approved definition. */
export function parsePublicDomainEvent<TPayloadSchema extends TSchema>(
  value: unknown,
  definition: PublicDomainEventDefinition<TPayloadSchema>,
): PublicDomainEvent<import("@fastify/type-provider-typebox").Static<TPayloadSchema>, string, number> {
  return createPublicDomainEventRegistry([definition]).parse(value);
}

function validateDefinition(definition: AnyPublicDomainEventDefinition): void {
  if (
    !isRecord(definition) ||
    !isEventType(definition.type) ||
    !Number.isSafeInteger(definition.schemaVersion) ||
    definition.schemaVersion < 1 ||
    typeof definition.ownerModule !== "string" ||
    !/^M0[1-8]$/.test(definition.ownerModule) ||
    !isNonEmptyText(definition.description, 2000) ||
    definition.tenantScope !== "tenant" ||
    !isNonEmptyText(definition.subject?.type, 64) ||
    !/^[a-z][a-z0-9_.-]*$/.test(definition.subject.type) ||
    !isNonEmptyText(definition.subject?.idMeaning, 2000) ||
    !isNonEmptyText(definition.semantics?.trigger, 2000) ||
    !isNonEmptyText(definition.semantics?.commit, 2000) ||
    !isNonEmptyText(definition.privacy?.classification, 128) ||
    !isNonEmptyText(definition.privacy?.purpose, 2000) ||
    !isNonEmptyText(definition.privacy?.minimization, 2000) ||
    !isNonEmptyText(definition.privacy?.retention, 2000) ||
    definition.compatibility?.policy !== "m16-13" ||
    definition.compatibility?.versioning !== "immutable-schema-version" ||
    definition.compatibility?.breakingChange !== "register-new-version" ||
    !isClosedObjectSchema(definition.payloadSchema)
  ) {
    throw new PublicDomainEventValidationError(
      "invalid_definition",
      "The public event definition is incomplete or has an open payload schema.",
    );
  }
}

function isClosedObjectSchema(value: unknown): value is TSchema {
  if (!isRecord(value) || value.type !== "object" || value.additionalProperties !== false) {
    return false;
  }
  return allObjectSchemasAreClosed(value, new Set<object>());
}

function allObjectSchemasAreClosed(value: unknown, visited: Set<object>): boolean {
  if (typeof value !== "object" || value === null || visited.has(value)) {
    return true;
  }
  visited.add(value);
  if (Array.isArray(value)) {
    return value.every((entry) => allObjectSchemasAreClosed(entry, visited));
  }

  const record = value as Record<string, unknown>;
  if (record.type === "object" && record.additionalProperties !== false) {
    return false;
  }
  return Object.values(record).every((entry) => allObjectSchemasAreClosed(entry, visited));
}

function isEventType(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    value.trim() === value &&
    /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/.test(value)
  );
}

function isNonEmptyText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value.trim() === value
  );
}

function definitionKey(type: string, version: number): string {
  return `${type}@${version}`;
}

function invalidEnvelope(): PublicDomainEventValidationError {
  return new PublicDomainEventValidationError(
    "invalid_envelope",
    "The public event envelope is invalid.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJsonValue<TValue>(value: TValue): TValue {
  return structuredClone(value);
}

function deepFreeze<TValue>(value: TValue, visited: Set<object> = new Set()): TValue {
  if (typeof value !== "object" || value === null || visited.has(value)) {
    return value;
  }
  visited.add(value);
  for (const child of Object.values(value)) {
    deepFreeze(child, visited);
  }
  return Object.freeze(value);
}
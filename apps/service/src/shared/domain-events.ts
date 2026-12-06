import {
  parseUtcInstant,
  parseUuid,
  type UtcInstant,
  type Uuid,
} from "./value-conventions.js";

export interface DomainEventSubject {
  readonly type: string;
  readonly id: string;
}

/**
 * Internal tenant-scoped domain-event envelope. This type does not imply a
 * publisher, persistence, delivery, replay, ordering, or authorization grant.
 */
export interface DomainEventEnvelope<TPayload = unknown> {
  readonly eventId: Uuid;
  readonly type: string;
  readonly schemaVersion: number;
  readonly tenantId: Uuid;
  readonly occurredAt: UtcInstant;
  readonly subject: DomainEventSubject;
  readonly payload: TPayload;
}

export type DomainEventPayloadValidator<TPayload> = (
  value: unknown,
) => TPayload;

export interface DomainEventDefinition<TPayload> {
  readonly type: string;
  readonly schemaVersion: number;
  readonly validatePayload: DomainEventPayloadValidator<TPayload>;
}

/**
 * Validate the shared envelope and invoke the event owner's payload validator.
 * Payload schema and semantics remain owned by the event's domain module.
 */
export function parseDomainEvent<TPayload>(
  value: unknown,
  definition: DomainEventDefinition<TPayload>,
): DomainEventEnvelope<TPayload> {
  if (!isRecord(value)) {
    throw new TypeError("Expected a domain event envelope.");
  }
  if (value.type !== definition.type) {
    throw new TypeError("Domain event type does not match its definition.");
  }
  if (
    !Number.isSafeInteger(definition.schemaVersion) ||
    definition.schemaVersion < 1 ||
    value.schemaVersion !== definition.schemaVersion
  ) {
    throw new TypeError("Domain event schema version is unsupported.");
  }
  if (typeof value.subject !== "object" || value.subject === null || Array.isArray(value.subject)) {
    throw new TypeError("Expected a domain event subject reference.");
  }
  const subject = value.subject as Record<string, unknown>;
  const subjectType = parseNonEmptyText(subject.type, "subject type", 64);
  const subjectId = parseNonEmptyText(subject.id, "subject ID", 256);
  const payload = definition.validatePayload(value.payload);

  return Object.freeze({
    eventId: parseUuid(value.eventId),
    type: parseEventType(value.type),
    schemaVersion: definition.schemaVersion,
    tenantId: parseUuid(value.tenantId),
    occurredAt: parseUtcInstant(value.occurredAt),
    subject: Object.freeze({ type: subjectType, id: subjectId }),
    payload,
  });
}

function parseEventType(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/.test(value) ||
    value.length > 128
  ) {
    throw new TypeError("Expected a namespaced domain event type.");
  }
  return value;
}

function parseNonEmptyText(value: unknown, label: string, maximumLength: number): string {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    value.length === 0 ||
    value.length > maximumLength
  ) {
    throw new TypeError(`Expected a valid domain event ${label}.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

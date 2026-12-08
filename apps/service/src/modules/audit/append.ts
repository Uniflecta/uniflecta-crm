import { Type, type TSchema } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import { auditEvents } from "../../persistence/schema.js";
import type { ServiceTransaction } from "../../persistence/database.js";
import type { OperationContext } from "../../security/operation-context.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const MAX_EVENT_BYTES = 32_768;

export const AUDIT_CATEGORIES = [
  "record", "relationship", "lifecycle", "identity", "authorization",
  "administration", "configuration", "integration", "bulk", "workflow",
  "approval", "rule", "audit_access", "security",
] as const;

export const AUDIT_SOURCE_KINDS = [
  "web", "api", "import", "integration", "workflow", "admin", "system",
] as const;

export type AuditCaptureErrorCode =
  | "AUDIT_EVENT_INVALID"
  | "AUDIT_EVENT_VERSION_UNSUPPORTED"
  | "AUDIT_EVENT_TYPE_UNREGISTERED"
  | "AUDIT_EVENT_POLICY_REJECTED"
  | "AUDIT_EVENT_DUPLICATE_CONFLICT"
  | "AUDIT_CAPTURE_UNAVAILABLE"
  | "AUDIT_CAPTURE_INTERNAL";

/** Sanitized internal failure; never carries the rejected event or driver error. */
export class AuditCaptureError extends Error {
  constructor(readonly code: AuditCaptureErrorCode) {
    super(code);
    this.name = "AuditCaptureError";
  }
}

export interface AuditEventRegistration {
  readonly eventType: string;
  readonly category: (typeof AUDIT_CATEGORIES)[number];
  readonly operation: string;
  readonly subjectType: string;
  readonly sourceKind: (typeof AUDIT_SOURCE_KINDS)[number];
  /** Closed, event-specific schema owned by the registering producer. */
  readonly detailsSchema: TSchema;
}

interface RegisteredEvent extends AuditEventRegistration {
  readonly draftSchema: TSchema;
}

const noAdditionalProperties = { additionalProperties: false } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isClosedObjectSchema(schema: TSchema): boolean {
  return isRecord(schema) && schema.type === "object" && schema.additionalProperties === false;
}

function isCanonicalInstant(value: unknown): value is string {
  if (typeof value !== "string" || !INSTANT_PATTERN.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function eventDraftSchema(event: AuditEventRegistration): TSchema {
  return Type.Object({
    eventType: Type.Literal(event.eventType),
    eventId: Type.String({ format: "uuid" }),
    schemaVersion: Type.Optional(Type.Literal(1)),
    occurredAt: Type.String({ format: "date-time" }),
    effectiveAt: Type.Optional(Type.Union([Type.String({ format: "date-time" }), Type.Null()])),
    subjectId: Type.String({ minLength: 1, maxLength: 256 }),
    outcomeStatus: Type.Union([
      Type.Literal("success"), Type.Literal("failure"), Type.Literal("denied"),
    ]),
    reasonCode: Type.Optional(Type.Union([
      Type.String({ maxLength: 96, pattern: "^[a-z][a-z0-9_.-]*$" }), Type.Null(),
    ])),
    details: event.detailsSchema,
  }, noAdditionalProperties);
}

/** Explicit event allowlist. An empty registry enables no event types. */
export class AuditEventRegistry {
  private readonly events: ReadonlyMap<string, RegisteredEvent>;

  constructor(registrations: readonly AuditEventRegistration[]) {
    const events = new Map<string, RegisteredEvent>();
    for (const registration of registrations) {
      if (
        !EVENT_TYPE_PATTERN.test(registration.eventType) ||
        !IDENTIFIER_PATTERN.test(registration.operation) ||
        registration.operation.length > 128 ||
        registration.subjectType.length < 1 || registration.subjectType.length > 128 ||
        !isClosedObjectSchema(registration.detailsSchema) ||
        !["web", "api"].includes(registration.sourceKind) ||
        events.has(registration.eventType)
      ) {
        throw new TypeError("Invalid or duplicate audit event registration.");
      }
      events.set(registration.eventType, Object.freeze({
        ...registration,
        draftSchema: eventDraftSchema(registration),
      }));
    }
    this.events = events;
  }

  get(eventType: string): RegisteredEvent | undefined {
    return this.events.get(eventType);
  }
}

export interface AuditAppendReceipt {
  readonly eventId: string;
}

/**
 * Transaction-bound audit append. The caller supplies only producer facts;
 * trusted attribution, tenant scope, channel, recording time and envelope
 * version are derived or fixed at this boundary.
 */
export class AuditAppendService {
  constructor(private readonly registry: AuditEventRegistry) {}

  async append(
    transaction: ServiceTransaction,
    context: OperationContext,
    input: unknown,
  ): Promise<AuditAppendReceipt> {
    if (!isRecord(input) || typeof input.eventType !== "string") {
      throw new AuditCaptureError("AUDIT_EVENT_INVALID");
    }
    const registration = this.registry.get(input.eventType);
    if (!registration) throw new AuditCaptureError("AUDIT_EVENT_TYPE_UNREGISTERED");
    if (input.schemaVersion !== undefined && input.schemaVersion !== 1) {
      throw new AuditCaptureError("AUDIT_EVENT_VERSION_UNSUPPORTED");
    }
    let validDraft: boolean;
    try {
      validDraft = Value.Check(registration.draftSchema, input);
    } catch {
      throw new AuditCaptureError("AUDIT_EVENT_INVALID");
    }
    if (!validDraft) {
      throw new AuditCaptureError("AUDIT_EVENT_INVALID");
    }
    if (!this.hasTrustedTenantActor(context)) {
      throw new AuditCaptureError("AUDIT_EVENT_POLICY_REJECTED");
    }
    if (
      !UUID_PATTERN.test(input.eventId as string) ||
      !isCanonicalInstant(input.occurredAt) ||
      (input.effectiveAt !== undefined && input.effectiveAt !== null && !isCanonicalInstant(input.effectiveAt))
    ) {
      throw new AuditCaptureError("AUDIT_EVENT_INVALID");
    }

    const details = input.details;
    let payloadSize: number;
    try {
      const envelope = JSON.stringify({
        ...input,
        schemaVersion: 1,
        tenantId: context.actor!.tenantId,
        actorId: context.actor!.actorId,
        requestId: context.requestId,
        category: registration.category,
        operation: registration.operation,
        sourceKind: registration.sourceKind,
      });
      if (envelope === undefined) throw new Error();
      payloadSize = Buffer.byteLength(envelope, "utf8");
    } catch {
      throw new AuditCaptureError("AUDIT_EVENT_INVALID");
    }
    if (payloadSize > MAX_EVENT_BYTES) throw new AuditCaptureError("AUDIT_EVENT_INVALID");

    try {
      await transaction.insert(auditEvents).values({
        eventId: input.eventId as string,
        schemaVersion: 1,
        eventType: registration.eventType,
        category: registration.category,
        operation: registration.operation,
        scopeKind: "tenant",
        tenantId: context.actor!.tenantId,
        subjectType: registration.subjectType,
        subjectId: input.subjectId as string,
        occurredAt: new Date(input.occurredAt as string),
        effectiveAt: input.effectiveAt == null ? null : new Date(input.effectiveAt as string),
        actorKind: "user",
        actorId: context.actor!.actorId,
        executionKind: context.delegatedByActorId ? "delegated" : "interactive",
        executionId: context.delegationId ?? null,
        delegatedByActorId: context.delegatedByActorId ?? null,
        sourceKind: registration.sourceKind,
        outcomeStatus: input.outcomeStatus as "success" | "failure" | "denied",
        reasonCode: input.reasonCode == null ? null : input.reasonCode as string,
        definitionVersions: [],
        causationId: null,
        correlationId: null,
        requestId: context.requestId,
        changes: [],
        details: details as Record<string, unknown>,
      });
    } catch (error) {
      if (isRecord(error) && error.code === "23505") {
        throw new AuditCaptureError("AUDIT_EVENT_DUPLICATE_CONFLICT");
      }
      throw new AuditCaptureError("AUDIT_CAPTURE_UNAVAILABLE");
    }

    return Object.freeze({ eventId: input.eventId as string });
  }

  private hasTrustedTenantActor(context: OperationContext): boolean {
    const actor = context?.actor;
    return Boolean(
      context && Object.isFrozen(context) && actor && Object.isFrozen(actor) &&
      actor.contractVersion === "m09.v1" &&
      UUID_PATTERN.test(actor.tenantId) && UUID_PATTERN.test(actor.actorId) &&
      UUID_PATTERN.test(actor.membershipId) &&
      typeof actor.issuer === "string" && actor.issuer.length > 0 && actor.issuer.length <= 512 &&
      typeof actor.subjectId === "string" && actor.subjectId.length > 0 && actor.subjectId.length <= 512 &&
      typeof context.requestId === "string" && context.requestId.length > 0 &&
      context.requestId.length <= 128,
    );
  }
}
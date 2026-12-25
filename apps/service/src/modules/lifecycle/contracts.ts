import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import type { OperationContext } from "../../security/operation-context.js";

/** Internal M06 domain contract. This is not a public HTTP/API version. */
export const M06_CONTRACT_VERSION = "m06.lifecycle.v2" as const;

const noAdditionalProperties = { additionalProperties: false } as const;
const identifier = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]*$" });
const revision = Type.String({ minLength: 1, maxLength: 128 });
const positiveVersion = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const boundedLimit = Type.Integer({ minimum: 1, maximum: 100 });

/** Stable M06-owned identity and exact immutable revision; never a storage key. */
export const M06LifecycleRevisionReferenceSchema = Type.Object({
  definitionId: identifier,
  objectId: identifier,
  revision,
}, noAdditionalProperties);
export type M06LifecycleRevisionReference = Static<typeof M06LifecycleRevisionReferenceSchema>;

export const M06RevisionSelectionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("operational") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("pinned"), revision }, noAdditionalProperties),
]);
export type M06RevisionSelection = Static<typeof M06RevisionSelectionSchema>;

export const M06OperationRequestSchema = Type.Union([
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("resolve_definition"),
    definitionId: identifier, objectId: identifier, selection: M06RevisionSelectionSchema,
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("validate_definition"),
    candidate: Type.Unknown(),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("list_available_transitions"),
    definition: M06LifecycleRevisionReferenceSchema, recordId: identifier,
    dimensionId: identifier, expectedStateId: identifier, expectedRecordVersion: positiveVersion,
    limit: Type.Optional(boundedLimit),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("execute_transition"),
    definition: M06LifecycleRevisionReferenceSchema, recordId: identifier,
    dimensionId: identifier, transitionId: identifier, expectedStateId: identifier,
    targetStateId: identifier, expectedRecordVersion: positiveVersion,
    reason: Type.Optional(Type.String({ maxLength: 512 })),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("read_history"),
    definition: M06LifecycleRevisionReferenceSchema, recordId: identifier,
    dimensionId: identifier, limit: Type.Optional(boundedLimit), cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("override_transition"),
    definition: M06LifecycleRevisionReferenceSchema, recordId: identifier,
    dimensionId: identifier, transitionId: identifier, expectedStateId: identifier,
    targetStateId: identifier, expectedRecordVersion: positiveVersion,
    justification: Type.String({ minLength: 1, maxLength: 512 }),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("simulate_transition"),
    definition: M06LifecycleRevisionReferenceSchema, recordId: identifier,
    dimensionId: identifier, transitionId: identifier,
    expectedStateId: identifier, targetStateId: identifier, expectedRecordVersion: positiveVersion,
    sample: Type.Optional(Type.Unknown()),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), operation: Type.Literal("migrate_record"),
    mode: Type.Union([Type.Literal("preview"), Type.Literal("execute")]),
    recordId: identifier, objectId: identifier, dimensionId: identifier,
    source: M06LifecycleRevisionReferenceSchema, target: M06LifecycleRevisionReferenceSchema,
    expectedStateId: identifier, targetStateId: identifier,
    expectedRecordVersion: Type.Optional(positiveVersion),
  }, noAdditionalProperties),
]);
export type M06OperationRequest = Static<typeof M06OperationRequestSchema>;

export const M06ValidationIssueSchema = Type.Object({
  code: Type.String({ pattern: "^M06_[A-Z0-9_]{1,72}$", maxLength: 77 }),
  severity: Type.Union([Type.Literal("error"), Type.Literal("warning")]),
  /** Stable structural path only; never includes rejected values or protected names. */
  path: Type.Optional(Type.Array(identifier, { maxItems: 16 })),
}, noAdditionalProperties);
export type M06ValidationIssue = Static<typeof M06ValidationIssueSchema>;

export const M06RejectionReasonSchema = Type.Object({
  category: Type.Union([
    Type.Literal("guard_rejected"), Type.Literal("requirement_unmet"),
    Type.Literal("actor_not_permitted"), Type.Literal("reason_required"),
    Type.Literal("constraint_conflict"), Type.Literal("approval_required"),
    Type.Literal("policy_rejected"),
  ]),
  /** Fixed localization key; adapters map it to safe static text without interpolation. */
  messageCode: Type.Union([
    Type.Literal("lifecycle.guard_rejected"), Type.Literal("lifecycle.requirement_unmet"),
    Type.Literal("lifecycle.actor_not_permitted"), Type.Literal("lifecycle.reason_required"),
    Type.Literal("lifecycle.constraint_conflict"), Type.Literal("lifecycle.approval_required"),
    Type.Literal("lifecycle.policy_rejected"),
  ]),
}, noAdditionalProperties);
export type M06RejectionReason = Static<typeof M06RejectionReasonSchema>;

export const M06OperationFailureCodeSchema = Type.Union([
  Type.Literal("invalid_or_unpublished_definition"),
  Type.Literal("unavailable_or_denied"),
  Type.Literal("state_or_transition_unavailable"),
  Type.Literal("stale_state_or_record_version"),
  Type.Literal("conflicting_state_dimensions"),
  Type.Literal("migration_incompatible"),
  Type.Literal("dependency_unavailable"),
  Type.Literal("conflict"),
  Type.Literal("ambiguous_outcome"),
  Type.Literal("limit_exceeded"),
  Type.Literal("invalid_input"),
]);
export type M06OperationFailureCode = Static<typeof M06OperationFailureCodeSchema>;

export const M06RetryAdviceSchema = Type.Union([
  Type.Literal("do_not_retry"),
  Type.Literal("refresh_state_then_retry"),
  Type.Literal("retry_after_dependency_recovery"),
  Type.Literal("reconcile_before_retry"),
]);
export type M06RetryAdvice = Static<typeof M06RetryAdviceSchema>;

export const M06ResolvedDefinitionSchema = Type.Object({
  revision: M06LifecycleRevisionReferenceSchema,
  resolution: Type.Union([Type.Literal("pinned"), Type.Literal("operational")]),
  lifecycleStatus: Type.Literal("published"),
}, noAdditionalProperties);
export type M06ResolvedDefinition = Static<typeof M06ResolvedDefinitionSchema>;

export const M06DefinitionValidationResultSchema = Type.Object({
  valid: Type.Boolean(),
  issues: Type.Array(M06ValidationIssueSchema, { maxItems: 256 }),
}, noAdditionalProperties);
export type M06DefinitionValidationResult = Static<typeof M06DefinitionValidationResultSchema>;

export const M06AvailableTransitionSchema = Type.Object({
  transitionId: identifier,
  label: Type.String({ minLength: 1, maxLength: 160 }),
  order: Type.Integer({ minimum: 0, maximum: 100_000 }),
  destinationStateIds: Type.Array(identifier, { minItems: 1, maxItems: 32, uniqueItems: true }),
}, noAdditionalProperties);
export type M06AvailableTransition = Static<typeof M06AvailableTransitionSchema>;

export const M06AvailableTransitionsResultSchema = Type.Object({
  advisory: Type.Literal(true),
  definition: M06LifecycleRevisionReferenceSchema,
  observedStateId: identifier,
  observedRecordVersion: positiveVersion,
  transitions: Type.Array(M06AvailableTransitionSchema, { maxItems: 100 }),
  truncated: Type.Boolean(),
}, noAdditionalProperties);
export type M06AvailableTransitionsResult = Static<typeof M06AvailableTransitionsResultSchema>;

export const M06TransitionReceiptSchema = Type.Object({
  definition: M06LifecycleRevisionReferenceSchema,
  recordId: identifier,
  dimensionId: identifier,
  transitionId: identifier,
  fromStateId: identifier,
  toStateId: identifier,
  recordVersion: positiveVersion,
}, noAdditionalProperties);
export type M06TransitionReceipt = Static<typeof M06TransitionReceiptSchema>;

export const M06HistoryEntrySchema = Type.Object({
  definition: M06LifecycleRevisionReferenceSchema,
  dimensionId: identifier,
  transitionId: identifier,
  fromStateId: identifier,
  toStateId: identifier,
  recordVersion: positiveVersion,
  occurredAt: Type.String({ format: "date-time", maxLength: 40 }),
  actorReference: Type.Optional(identifier),
}, noAdditionalProperties);
export type M06HistoryEntry = Static<typeof M06HistoryEntrySchema>;

export const M06HistoryResultSchema = Type.Object({
  entries: Type.Array(M06HistoryEntrySchema, { maxItems: 100 }),
  nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
}, noAdditionalProperties);
export type M06HistoryResult = Static<typeof M06HistoryResultSchema>;

export const M06SimulationResultSchema = Type.Object({
  accepted: Type.Boolean(),
  reasons: Type.Array(M06RejectionReasonSchema, { maxItems: 32 }),
  wouldTransitionTo: Type.Optional(identifier),
}, noAdditionalProperties);
export type M06SimulationResult = Static<typeof M06SimulationResultSchema>;

/** Migration receipt avoids implying multi-record/batch atomicity not yet contracted. */
export const M06RecordMigrationResultSchema = Type.Object({
  mode: Type.Union([Type.Literal("preview"), Type.Literal("execute")]),
  compatible: Type.Boolean(),
  recordId: identifier,
  source: M06LifecycleRevisionReferenceSchema,
  target: M06LifecycleRevisionReferenceSchema,
  fromStateId: identifier,
  toStateId: identifier,
  recordVersion: Type.Optional(positiveVersion),
}, noAdditionalProperties);
export type M06RecordMigrationResult = Static<typeof M06RecordMigrationResultSchema>;

export const M06OperationResultSchema = Type.Union([
  M06ResolvedDefinitionSchema,
  M06DefinitionValidationResultSchema,
  M06AvailableTransitionsResultSchema,
  M06TransitionReceiptSchema,
  M06HistoryResultSchema,
  M06SimulationResultSchema,
  M06RecordMigrationResultSchema,
]);
export type M06OperationResult = Static<typeof M06OperationResultSchema>;

export const M06OutcomeSchema = Type.Union([
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), status: Type.Literal("success"),
    result: M06OperationResultSchema,
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), status: Type.Literal("rejected"),
    reasons: Type.Array(M06RejectionReasonSchema, { minItems: 1, maxItems: 32 }),
  }, noAdditionalProperties),
  Type.Object({
    contractVersion: Type.Literal(M06_CONTRACT_VERSION), status: Type.Literal("failure"),
    code: M06OperationFailureCodeSchema, retryAdvice: M06RetryAdviceSchema,
  }, noAdditionalProperties),
]);

export type M06Outcome<TResult = M06OperationResult> =
  | { readonly contractVersion: typeof M06_CONTRACT_VERSION; readonly status: "success"; readonly result: TResult }
  | { readonly contractVersion: typeof M06_CONTRACT_VERSION; readonly status: "rejected"; readonly reasons: readonly M06RejectionReason[] }
  | { readonly contractVersion: typeof M06_CONTRACT_VERSION; readonly status: "failure"; readonly code: M06OperationFailureCode; readonly retryAdvice: M06RetryAdvice };

/**
 * Authorization, revision resolution, and mutation are owner ports, not caller fields.
 * Implementations must satisfy M06_OPERATION_REQUIREMENTS and keep unavailable paths gated.
 */
export interface M06TenantOperation {
  readonly context: OperationContext;
}

export interface M06LifecycleOperations {
  resolveDefinition(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "resolve_definition" }>): Promise<M06Outcome<M06ResolvedDefinition>>;
  validateDefinition(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "validate_definition" }>): Promise<M06Outcome<M06DefinitionValidationResult>>;
  listAvailableTransitions(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "list_available_transitions" }>): Promise<M06Outcome<M06AvailableTransitionsResult>>;
  executeTransition(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "execute_transition" }>): Promise<M06Outcome<M06TransitionReceipt>>;
  readHistory(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "read_history" }>): Promise<M06Outcome<M06HistoryResult>>;
  overrideTransition(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "override_transition" }>): Promise<M06Outcome<M06TransitionReceipt>>;
  simulateTransition(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "simulate_transition" }>): Promise<M06Outcome<M06SimulationResult>>;
  migrateRecord(input: M06TenantOperation & Extract<M06OperationRequest, { operation: "migrate_record" }>): Promise<M06Outcome<M06RecordMigrationResult>>;
}

/**
 * Contract policy: actor/tenant authority comes only from M09 OperationContext;
 * authorize before existence, metadata, history, guard/requirement evaluation or mutation.
 * Every public availability result is advisory. Mutations recheck persisted state and
 * record version atomically through the M04/M19-owned boundary; no transaction handle is
 * exposed here, and a missing atomic mutation port blocks enablement.
 */
export const M06_OPERATION_REQUIREMENTS = Object.freeze({
  resolve_definition: { authorization: "definition_read_before_resolution", transaction: "none", revision: "exact_pin_or_m18_operational_resolution" },
  validate_definition: { authorization: "definition_write_before_diagnostics", transaction: "none", revision: "candidate_revision_explicit" },
  list_available_transitions: { authorization: "record_read_before_projection_and_disclosure", transaction: "owner_snapshot_read", revision: "exact_published_pin" },
  execute_transition: { authorization: "record_transition_before_guard_or_mutation", transaction: "atomic_m04_m19_mutation_and_required_m15_capture", revision: "exact_published_pin" },
  read_history: { authorization: "history_read_before_disclosure", transaction: "owner_snapshot_read", revision: "history_pinned_revision" },
  override_transition: { authorization: "distinct_override_authorization_before_evaluation", transaction: "atomic_m04_m19_mutation_and_required_m15_capture", revision: "exact_published_pin" },
  simulate_transition: { authorization: "record_and_definition_read_before_projection", transaction: "read_snapshot_only_no_writes", revision: "exact_candidate_or_published_pin" },
  migrate_record: { authorization: "migration_authorization_before_discovery_or_mutation", transaction: "per_record_m04_m19_atomic_mutation", revision: "exact_source_and_target_pins" },
} as const);

/** Bounded generic JSON admission for candidates/samples before owner-level semantic validation. */
export function isM06BoundedJsonValue(input: unknown): boolean {
  let nodes = 0;
  let bytes = 0;
  const active = new WeakSet<object>();
  const visit = (value: unknown, depth: number): boolean => {
    nodes += 1;
    if (nodes > 10_000 || depth > 16) return false;
    if (value === null || typeof value === "boolean") return true;
    if (typeof value === "string") {
      bytes += new TextEncoder().encode(value).length;
      return value.length <= 8_192 && bytes <= 65_536;
    }
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object") return false;
    if (active.has(value)) return false;
    active.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > 1_000 || Reflect.ownKeys(value).length !== value.length + 1) return false;
        for (let index = 0; index < value.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor || !("value" in descriptor) || !visit(descriptor.value, depth + 1)) return false;
        }
        return true;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) return false;
      const keys = Reflect.ownKeys(value);
      if (keys.length > 1_000 || keys.some((key) => typeof key !== "string")) return false;
      for (const key of keys as string[]) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !("value" in descriptor) || key.length < 1 || key.length > 128) return false;
        bytes += new TextEncoder().encode(key).length;
        if (bytes > 65_536 || !visit(descriptor.value, depth + 1)) return false;
      }
      return true;
    } catch {
      return false;
    } finally {
      active.delete(value);
    }
  };
  return visit(input, 0) && bytes <= 65_536;
}

/** Fixed safe text for UI adapters; never include rejected values or policy details. */
export const M06_SAFE_REJECTION_MESSAGES = Object.freeze({
  "lifecycle.guard_rejected": "The transition is not available.",
  "lifecycle.requirement_unmet": "Required information is incomplete.",
  "lifecycle.actor_not_permitted": "The transition is not available to this actor.",
  "lifecycle.reason_required": "A transition reason is required.",
  "lifecycle.constraint_conflict": "The transition conflicts with the current lifecycle state.",
  "lifecycle.approval_required": "Approval is required before this transition.",
  "lifecycle.policy_rejected": "The transition is not available.",
} as const);

/** Decode bounded operation input; validate_definition retains invalid candidates for safe M06 diagnostics. */
export function decodeM06OperationRequest(input: unknown): M06OperationRequest {
  if (!isM06BoundedJsonValue(input) || !Value.Check(M06OperationRequestSchema, input)) {
    throw new M06ContractInputError();
  }
  if ((input.operation === "validate_definition" && !isM06JsonObject(input.candidate)) ||
      (input.operation === "simulate_transition" && input.sample !== undefined && !isM06JsonObject(input.sample))) {
    throw new M06ContractInputError();
  }
  if (input.operation === "migrate_record" && input.mode === "execute" && input.expectedRecordVersion === undefined) {
    throw new M06ContractInputError();
  }
  if (input.operation === "migrate_record" &&
      (input.objectId !== input.source.objectId || input.objectId !== input.target.objectId ||
       input.dimensionId.length === 0)) {
    throw new M06ContractInputError();
  }
  return input as M06OperationRequest;
}

export class M06ContractInputError extends Error {
  constructor() {
    super("The lifecycle operation request is invalid.");
    this.name = "M06ContractInputError";
  }
}

/** Reject malformed owner results before crossing internal service boundaries. */
export function isM06Outcome(input: unknown, operation: M06OperationRequest["operation"]): input is M06Outcome {
  if (!Value.Check(M06OutcomeSchema, input)) return false;
  if (input.status === "failure") {
    const expectedAdvice = input.code === "ambiguous_outcome" ? "reconcile_before_retry"
      : input.code === "dependency_unavailable" ? "retry_after_dependency_recovery"
      : input.code === "stale_state_or_record_version" ? "refresh_state_then_retry"
      : "do_not_retry";
    return input.retryAdvice === expectedAdvice;
  }
  if (input.status === "rejected") return true;
  {
    const schema = resultSchemaForOperation[operation];
    if (!Value.Check(schema, input.result)) return false;
  }
  if ("accepted" in input.result &&
      ((input.result.accepted && input.result.reasons.length > 0) || (!input.result.accepted && input.result.reasons.length === 0))) {
    return false;
  }
  if ("valid" in input.result) {
    const hasErrors = input.result.issues.some(({ severity }) => severity === "error");
    if ((input.result.valid && hasErrors) || (!input.result.valid && !hasErrors)) return false;
  }
  if ("mode" in input.result && input.result.mode === "execute" && input.result.recordVersion === undefined) {
    return false;
  }
  return true;
}

const resultSchemaForOperation = {
  resolve_definition: M06ResolvedDefinitionSchema,
  validate_definition: M06DefinitionValidationResultSchema,
  list_available_transitions: M06AvailableTransitionsResultSchema,
  execute_transition: M06TransitionReceiptSchema,
  read_history: M06HistoryResultSchema,
  override_transition: M06TransitionReceiptSchema,
  simulate_transition: M06SimulationResultSchema,
  migrate_record: M06RecordMigrationResultSchema,
} as const;

function isM06JsonObject(input: unknown): boolean {
  return input !== null && typeof input === "object" && !Array.isArray(input) &&
    (Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null);
}

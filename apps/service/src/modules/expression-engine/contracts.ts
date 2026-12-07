import { Type, type Static, type TSchema } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";

/** Internal M08 contracts only; these schemas are not public HTTP contracts. */
export const M08_CONTRACT_VERSION = "m08.domain.v1" as const;

const contractVersion = Type.Literal(M08_CONTRACT_VERSION);
const identifier = Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$" });
const revision = Type.String({ minLength: 1, maxLength: 128 });
const nonNegativeInteger = Type.Integer({ minimum: 0 });
const positiveInteger = Type.Integer({ minimum: 1 });
const noAdditionalProperties = { additionalProperties: false } as const;

/** Stable owner identity and immutable revision; never a database key or path. */
export const M08RevisionReferenceSchema = Type.Object(
  { owner: identifier, id: identifier, revision },
  noAdditionalProperties,
);
export type M08RevisionReference = Static<typeof M08RevisionReferenceSchema>;

/** Evaluation pins needed for replay. Owner modules define the meaning of each pin. */
export const M08RevisionPinsSchema = Type.Object(
  {
    expression: Type.Optional(M08RevisionReferenceSchema),
    schema: Type.Optional(M08RevisionReferenceSchema),
    context: Type.Optional(M08RevisionReferenceSchema),
    functionRegistry: Type.Optional(M08RevisionReferenceSchema),
    policy: Type.Optional(M08RevisionReferenceSchema),
    evaluatorVersion: Type.Optional(revision),
  },
  noAdditionalProperties,
);
export type M08RevisionPins = Static<typeof M08RevisionPinsSchema>;

/** Explicit, caller-selected budgets. Counters are semantic limits, not wall-clock promises. */
export const M08ResourceBudgetSchema = Type.Object(
  {
    maxSourceLength: Type.Integer({ minimum: 1, maximum: 65_536 }),
    maxTokens: Type.Integer({ minimum: 1, maximum: 10_000 }),
    maxDepth: Type.Integer({ minimum: 1, maximum: 128 }),
    maxReferences: Type.Integer({ minimum: 1, maximum: 1_000 }),
    maxOperations: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
    maxCollectionItems: Type.Integer({ minimum: 1, maximum: 10_000 }),
    maxOutputBytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
    maxDiagnostics: Type.Integer({ minimum: 1, maximum: 100 }),
    maxBatchCases: Type.Integer({ minimum: 1, maximum: 1_000 }),
  },
  noAdditionalProperties,
);
export type M08ResourceBudget = Static<typeof M08ResourceBudgetSchema>;

/** Owner-projected context. Authority and value semantics remain with M09/M04/M05. */
export const M08ContextProjectionSchema = Type.Object(
  {
    projectionVersion: revision,
    schemaVersion: revision,
    value: Type.Unknown(),
  },
  noAdditionalProperties,
);
export type M08ContextProjection = Static<typeof M08ContextProjectionSchema>;

export const M08OperationKindSchema = Type.Union([
  Type.Literal("parse"),
  Type.Literal("validate"),
  Type.Literal("type_check"),
  Type.Literal("analyze_dependencies"),
  Type.Literal("resolve_expression"),
  Type.Literal("evaluate_expression"),
  Type.Literal("evaluate_rule_set"),
  Type.Literal("evaluate_decision_table"),
  Type.Literal("evaluate_test"),
  Type.Literal("explain"),
  Type.Literal("evaluate_batch"),
]);
export type M08OperationKind = Static<typeof M08OperationKindSchema>;

/**
 * Cross-module execution expectations. Authorization decisions remain M09-owned;
 * `owner_authorized_*` means M08 consumes a projection already approved by its owner.
 * M08 never opens a transaction or reads persistence directly.
 */
export const M08_OPERATION_REQUIREMENTS: Readonly<Record<
  M08OperationKind,
  {
    readonly authorization:
      | "owner_authorized_definition"
      | "owner_authorized_input"
      | "owner_authorized_explanation";
    readonly transaction: "none" | "owner_snapshot_before_projection";
    readonly revisionSelection: "explicit_pin" | "published_owner_resolution";
  }
>> = Object.freeze({
  parse: { authorization: "owner_authorized_input", transaction: "none", revisionSelection: "explicit_pin" },
  validate: { authorization: "owner_authorized_definition", transaction: "none", revisionSelection: "explicit_pin" },
  type_check: { authorization: "owner_authorized_definition", transaction: "none", revisionSelection: "explicit_pin" },
  analyze_dependencies: { authorization: "owner_authorized_definition", transaction: "none", revisionSelection: "explicit_pin" },
  resolve_expression: { authorization: "owner_authorized_definition", transaction: "none", revisionSelection: "published_owner_resolution" },
  evaluate_expression: { authorization: "owner_authorized_input", transaction: "owner_snapshot_before_projection", revisionSelection: "explicit_pin" },
  evaluate_rule_set: { authorization: "owner_authorized_input", transaction: "owner_snapshot_before_projection", revisionSelection: "explicit_pin" },
  evaluate_decision_table: { authorization: "owner_authorized_input", transaction: "owner_snapshot_before_projection", revisionSelection: "explicit_pin" },
  evaluate_test: { authorization: "owner_authorized_definition", transaction: "owner_snapshot_before_projection", revisionSelection: "explicit_pin" },
  explain: { authorization: "owner_authorized_explanation", transaction: "none", revisionSelection: "explicit_pin" },
  evaluate_batch: { authorization: "owner_authorized_definition", transaction: "owner_snapshot_before_projection", revisionSelection: "explicit_pin" },
});

/** Server-established context is injected by the adapter, never decoded from request payloads. */
export interface M08TrustedExecutionContext {
  readonly requestId: string;
  /** Opaque M09-owned actor context; the M08 contract does not redefine its semantics. */
  readonly actor: unknown | null;
}

const sourcePayload = Type.Object(
  {
    source: Type.String({ minLength: 1, maxLength: 65_536 }),
    languageVersion: revision,
    expectedResultType: Type.Optional(identifier),
    contextDefinition: Type.Optional(M08RevisionReferenceSchema),
  },
  noAdditionalProperties,
);
const definitionPayload = Type.Object(
  {
    definition: M08RevisionReferenceSchema,
    selection: Type.Union([
      Type.Object({ kind: Type.Literal("pinned"), revision }, noAdditionalProperties),
      Type.Object({ kind: Type.Literal("operational") }, noAdditionalProperties),
    ]),
  },
  noAdditionalProperties,
);
const analysisPayload = Type.Object(
  { roots: Type.Array(M08RevisionReferenceSchema, { minItems: 1, maxItems: 1_000 }) },
  noAdditionalProperties,
);
const evaluationPayload = Type.Object(
  {
    definition: M08RevisionReferenceSchema,
    context: M08ContextProjectionSchema,
    expectedInputRevision: Type.Optional(revision),
  },
  noAdditionalProperties,
);
const testPayload = Type.Object(
  {
    definition: M08RevisionReferenceSchema,
    context: M08ContextProjectionSchema,
    expectedResult: Type.Optional(Type.Unknown()),
  },
  noAdditionalProperties,
);
const batchPayload = Type.Object(
  {
    definition: M08RevisionReferenceSchema,
    cases: Type.Array(
      Type.Object(
        {
          caseId: identifier,
          context: M08ContextProjectionSchema,
          expectedResult: Type.Optional(Type.Unknown()),
        },
        noAdditionalProperties,
      ),
      { minItems: 1, maxItems: 1_000 },
    ),
  },
  noAdditionalProperties,
);

const operationRequest = <const TOperation extends M08OperationKind, TPayload extends TSchema>(
  operation: TOperation,
  payload: TPayload,
) => Type.Object(
  {
    contractVersion,
    operation: Type.Literal(operation),
    revisionPins: Type.Optional(M08RevisionPinsSchema),
    limits: M08ResourceBudgetSchema,
    payload,
  },
  noAdditionalProperties,
);

/**
 * Internal operation request union. The payload is operation-specific and runtime-validated;
 * trusted actor/tenant authority is deliberately not represented as caller-supplied data.
 */
export const M08OperationRequestSchema = Type.Union([
  operationRequest("parse", sourcePayload),
  operationRequest("validate", sourcePayload),
  operationRequest("type_check", sourcePayload),
  operationRequest("analyze_dependencies", analysisPayload),
  operationRequest("resolve_expression", definitionPayload),
  operationRequest("evaluate_expression", evaluationPayload),
  operationRequest("evaluate_rule_set", evaluationPayload),
  operationRequest("evaluate_decision_table", evaluationPayload),
  operationRequest("evaluate_test", testPayload),
  operationRequest("explain", evaluationPayload),
  operationRequest("evaluate_batch", batchPayload),
]);
export type M08OperationRequest = Static<typeof M08OperationRequestSchema>;

export const M08SourceSpanSchema = Type.Object(
  {
    start: nonNegativeInteger,
    end: nonNegativeInteger,
  },
  noAdditionalProperties,
);
export type M08SourceSpan = Static<typeof M08SourceSpanSchema>;

const diagnosticPathSegment = Type.Union([
  Type.String({ minLength: 1, maxLength: 128 }),
  nonNegativeInteger,
]);
export const M08DiagnosticSchema = Type.Object(
  {
    code: Type.String({ pattern: "^M08_[A-Z0-9_]{1,80}$", maxLength: 84 }),
    severity: Type.Union([Type.Literal("error"), Type.Literal("warning"), Type.Literal("info")]),
    message: Type.String({ minLength: 1, maxLength: 256 }),
    path: Type.Optional(Type.Array(diagnosticPathSegment, { maxItems: 16 })),
    span: Type.Optional(M08SourceSpanSchema),
    disclosure: Type.Union([
      Type.Literal("safe"),
      Type.Literal("generalized"),
      Type.Literal("omitted"),
    ]),
  },
  noAdditionalProperties,
);
export type M08Diagnostic = Static<typeof M08DiagnosticSchema>;

export const M08FailureCodeSchema = Type.Union([
  Type.Literal("syntax_error"),
  Type.Literal("type_error"),
  Type.Literal("reference_error"),
  Type.Literal("invalid_revision"),
  Type.Literal("revision_unavailable"),
  Type.Literal("access_denied"),
  Type.Literal("evaluation_failure"),
  Type.Literal("limit_exceeded"),
  Type.Literal("unsupported_operation"),
  Type.Literal("stale_input"),
  Type.Literal("conflict"),
  Type.Literal("dependency_failure"),
]);
export type M08FailureCode = Static<typeof M08FailureCodeSchema>;

export const M08OutcomeSchema = Type.Union([
  Type.Object(
    {
      contractVersion,
      status: Type.Literal("success"),
      diagnostics: Type.Array(M08DiagnosticSchema, { maxItems: 100 }),
      result: Type.Unknown(),
      revisionPins: M08RevisionPinsSchema,
    },
    noAdditionalProperties,
  ),
  Type.Object(
    {
      contractVersion,
      status: Type.Literal("failure"),
      code: M08FailureCodeSchema,
      diagnostics: Type.Array(M08DiagnosticSchema, { maxItems: 100 }),
      retryable: Type.Boolean(),
    },
    noAdditionalProperties,
  ),
  Type.Object(
    {
      contractVersion,
      status: Type.Literal("incomplete"),
      code: Type.Literal("incomplete_analysis"),
      diagnostics: Type.Array(M08DiagnosticSchema, { minItems: 1, maxItems: 100 }),
    },
    noAdditionalProperties,
  ),
]);
export type M08Outcome<TResult = unknown> =
  | {
      readonly contractVersion: typeof M08_CONTRACT_VERSION;
      readonly status: "success";
      readonly diagnostics: readonly M08Diagnostic[];
      readonly result: TResult;
      readonly revisionPins: M08RevisionPins;
    }
  | {
      readonly contractVersion: typeof M08_CONTRACT_VERSION;
      readonly status: "failure";
      readonly code: M08FailureCode;
      readonly diagnostics: readonly M08Diagnostic[];
      readonly retryable: boolean;
    }
  | {
      readonly contractVersion: typeof M08_CONTRACT_VERSION;
      readonly status: "incomplete";
      readonly code: "incomplete_analysis";
      readonly diagnostics: readonly M08Diagnostic[];
    };

/** Narrow internal port; concrete operation ownership and persistence stay with M08 adapters. */
export interface M08DomainOperations {
  parse(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  validate(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  typeCheck(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  analyzeDependencies(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  resolveExpression(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  evaluateExpression(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  evaluateRuleSet(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  evaluateDecisionTable(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  evaluateTest(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  explain(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
  evaluateBatch(input: unknown, context: M08TrustedExecutionContext): Promise<M08Outcome>;
}

/** Safe boundary error; no rejected input, value, storage detail, or runtime message is retained. */
export class M08ContractInputError extends Error {
  constructor() {
    super("The expression operation request is invalid.");
    this.name = "M08ContractInputError";
  }
}

/** Validate an untrusted request before dispatch. Invalid payload details are intentionally omitted. */
export function decodeM08OperationRequest(input: unknown): M08OperationRequest {
  if (!Value.Check(M08OperationRequestSchema, input)) {
    throw new M08ContractInputError();
  }
  if (!isWithinM08RequestBudgets(input)) {
    throw new M08ContractInputError();
  }
  return input as M08OperationRequest;
}

/** Validate a result from an adapter before it crosses an internal module boundary. */
export function isM08Outcome(input: unknown): input is Static<typeof M08OutcomeSchema> {
  if (!Value.Check(M08OutcomeSchema, input)) return false;
  const diagnostics = input.diagnostics;
  return diagnostics.every(validateM08Diagnostic);
}

export function createM08Failure(
  code: M08FailureCode,
  options: { readonly diagnostics?: readonly M08Diagnostic[]; readonly retryable?: boolean } = {},
): M08Outcome<never> {
  return {
    contractVersion: M08_CONTRACT_VERSION,
    status: "failure",
    code,
    diagnostics: [...(options.diagnostics ?? [])].slice(0, 100),
    retryable: options.retryable ?? false,
  };
}

export function createM08IncompleteAnalysis(
  diagnostics: readonly M08Diagnostic[],
): M08Outcome<never> {
  return {
    contractVersion: M08_CONTRACT_VERSION,
    status: "incomplete",
    code: "incomplete_analysis",
    diagnostics: diagnostics.slice(0, 100),
  };
}

/** Guards cross-field invariants that JSON Schema cannot express. */
export function validateM08Diagnostic(diagnostic: M08Diagnostic): boolean {
  if (diagnostic.span === undefined) return true;
  return (
    diagnostic.span.start <= diagnostic.span.end &&
    diagnostic.span.end <= 65_536
  );
}

function isWithinM08RequestBudgets(request: Static<typeof M08OperationRequestSchema>): boolean {
  const { limits, operation, payload } = request;
  if (limits.maxBatchCases > limits.maxCollectionItems) return false;

  switch (operation) {
    case "parse":
    case "validate":
    case "type_check":
      return payload.source.length <= limits.maxSourceLength;
    case "analyze_dependencies":
      return payload.roots.length <= limits.maxReferences;
    case "evaluate_batch":
      return payload.cases.length <= limits.maxBatchCases;
    default:
      return true;
  }
}

import { Type, type Static, type TSchema } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import type { OperationContext } from "../../security/operation-context.js";

/** Persistence-independent M10 domain contracts. These are not public HTTP schemas. */
export const M10_CONTRACT_VERSION = "m10.domain.v1" as const;

const contractVersion = Type.Literal(M10_CONTRACT_VERSION);
const identifier = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$",
});
const opaqueRevision = Type.Union([
  Type.String({ minLength: 1, maxLength: 128 }),
  Type.Integer({ minimum: 1 }),
]);
const noAdditionalProperties = { additionalProperties: false } as const;
const nonNegativeInteger = Type.Integer({ minimum: 0 });
const positiveInteger = Type.Integer({ minimum: 1 });

/** Owner-issued logical identity and exact revision; not a storage key or authority. */
export const M10RevisionReferenceSchema = Type.Object(
  { owner: identifier, id: identifier, revision: opaqueRevision },
  noAdditionalProperties,
);
export type M10RevisionReference = Static<typeof M10RevisionReferenceSchema>;

/** All reproducibility pins are explicit; tenant/actor scope is intentionally absent. */
export const M10RevisionPinsSchema = Type.Object(
  {
    object: M10RevisionReferenceSchema,
    schema: M10RevisionReferenceSchema,
    expression: Type.Optional(Type.Array(M10RevisionReferenceSchema, { maxItems: 64 })),
    configuration: Type.Optional(Type.Array(M10RevisionReferenceSchema, { maxItems: 64 })),
    policy: Type.Optional(M10RevisionReferenceSchema),
    querySemanticsVersion: Type.String({ minLength: 1, maxLength: 64 }),
  },
  noAdditionalProperties,
);
export type M10RevisionPins = Static<typeof M10RevisionPinsSchema>;

/** Bounded semantic costs. Effective budgets must be selected by trusted service code. */
export const M10ResourceBudgetSchema = Type.Object(
  {
    maxInputBytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
    maxAstNodes: Type.Integer({ minimum: 1, maximum: 10_000 }),
    maxDepth: Type.Integer({ minimum: 1, maximum: 64 }),
    maxParameters: Type.Integer({ minimum: 0, maximum: 1_000 }),
    maxPageSize: Type.Integer({ minimum: 1, maximum: 1_000 }),
    maxResultItems: Type.Integer({ minimum: 1, maximum: 100_000 }),
    maxFacets: Type.Integer({ minimum: 0, maximum: 100 }),
    maxFacetBuckets: Type.Integer({ minimum: 1, maximum: 10_000 }),
    maxSearchTextLength: Type.Integer({ minimum: 1, maximum: 4_096 }),
    maxSegmentReferences: Type.Integer({ minimum: 1, maximum: 1_000 }),
    maxSegmentMembers: Type.Integer({ minimum: 1, maximum: 100_000 }),
    maxDiagnostics: Type.Integer({ minimum: 1, maximum: 100 }),
  },
  noAdditionalProperties,
);
export type M10ResourceBudget = Static<typeof M10ResourceBudgetSchema>;

/** Values are JSON data only and are revalidated against the pinned M05 field type. */
const jsonData: TSchema = Type.Unknown();

export const M10FieldReferenceSchema = Type.Object(
  { owner: identifier, id: identifier, revision: opaqueRevision },
  noAdditionalProperties,
);
export type M10FieldReference = Static<typeof M10FieldReferenceSchema>;

/** Logical M04 relationship identity with both endpoint objects explicitly pinned. */
export const M10RelationshipReferenceSchema = Type.Object(
  {
    owner: identifier,
    id: identifier,
    revision: opaqueRevision,
    sourceObject: M10RevisionReferenceSchema,
    targetObject: M10RevisionReferenceSchema,
  },
  noAdditionalProperties,
);
export type M10RelationshipReference = Static<typeof M10RelationshipReferenceSchema>;

export const M10FilterOperandSchema = Type.Union([
  Type.Object({ kind: Type.Literal("literal"), value: jsonData }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("parameter"), name: identifier }, noAdditionalProperties),
]);
export type M10FilterOperand = Static<typeof M10FilterOperandSchema>;

export const M10FilterOperatorSchema = Type.Union([
  Type.Literal("equal"),
  Type.Literal("not_equal"),
  Type.Literal("less_than"),
  Type.Literal("less_than_or_equal"),
  Type.Literal("greater_than"),
  Type.Literal("greater_than_or_equal"),
  Type.Literal("between"),
  Type.Literal("in"),
  Type.Literal("contains"),
  Type.Literal("starts_with"),
  Type.Literal("text_contains"),
  Type.Literal("is_null"),
  Type.Literal("is_not_null"),
  Type.Literal("is_missing"),
  Type.Literal("is_present"),
]);
export type M10FilterOperator = Static<typeof M10FilterOperatorSchema>;

/**
 * One AST node schema. Children are unknown at the JSON-schema layer because
 * TypeBox 1.x has no Recursive builder; the decoder validates them recursively.
 */
export const M10FilterNodeSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("all"), children: Type.Array(Type.Unknown(), { minItems: 1, maxItems: 1_000 }) },
    noAdditionalProperties,
  ),
  Type.Object(
    { kind: Type.Literal("any"), children: Type.Array(Type.Unknown(), { minItems: 1, maxItems: 1_000 }) },
    noAdditionalProperties,
  ),
  Type.Object({ kind: Type.Literal("not"), child: Type.Unknown() }, noAdditionalProperties),
  Type.Object(
    {
      kind: Type.Literal("predicate"),
      field: M10FieldReferenceSchema,
      relationshipPath: Type.Optional(Type.Array(M10RelationshipReferenceSchema, { maxItems: 8 })),
      operator: M10FilterOperatorSchema,
      operands: Type.Array(M10FilterOperandSchema, { maxItems: 100 }),
    },
    noAdditionalProperties,
  ),
]);
export type M10FilterNode =
  | { readonly kind: "all"; readonly children: readonly M10FilterNode[] }
  | { readonly kind: "any"; readonly children: readonly M10FilterNode[] }
  | { readonly kind: "not"; readonly child: M10FilterNode }
  | {
      readonly kind: "predicate";
      readonly field: M10FieldReference;
      readonly relationshipPath?: readonly M10RelationshipReference[];
      readonly operator: M10FilterOperator;
      readonly operands: readonly M10FilterOperand[];
    };

export const M10ParameterDefinitionSchema = Type.Object(
  {
    name: identifier,
    field: M10FieldReferenceSchema,
    required: Type.Boolean(),
    allowNull: Type.Boolean(),
  },
  noAdditionalProperties,
);
export type M10ParameterDefinition = Static<typeof M10ParameterDefinitionSchema>;

export const M10SortTermSchema = Type.Object(
  {
    field: M10FieldReferenceSchema,
    direction: Type.Union([Type.Literal("ascending"), Type.Literal("descending")]),
    nulls: Type.Union([Type.Literal("first"), Type.Literal("last")]),
  },
  noAdditionalProperties,
);
export type M10SortTerm = Static<typeof M10SortTermSchema>;

/** Absence means the default authorized projection; null is not a projection value. */
export const M10QueryDefinitionSchema = Type.Object(
  {
    contractVersion,
    definitionId: identifier,
    revision: opaqueRevision,
    object: M10RevisionReferenceSchema,
    schema: M10RevisionReferenceSchema,
    filter: Type.Optional(M10FilterNodeSchema),
    parameters: Type.Array(M10ParameterDefinitionSchema, { maxItems: 1_000 }),
    projection: Type.Optional(Type.Array(M10FieldReferenceSchema, { maxItems: 1_000, uniqueItems: true })),
    orderBy: Type.Array(M10SortTermSchema, { maxItems: 100 }),
    pins: M10RevisionPinsSchema,
  },
  noAdditionalProperties,
);
export type M10QueryDefinition = Static<typeof M10QueryDefinitionSchema>;

export const M10ParameterBindingSchema = Type.Object(
  { name: identifier, value: jsonData },
  noAdditionalProperties,
);
export type M10ParameterBinding = Static<typeof M10ParameterBindingSchema>;

export const M10CountModeSchema = Type.Union([
  Type.Literal("not_requested"),
  Type.Literal("exact"),
  Type.Literal("approximate"),
]);
export type M10CountMode = Static<typeof M10CountModeSchema>;

export const M10FacetRequestSchema = Type.Object(
  { field: M10FieldReferenceSchema, maxBuckets: Type.Integer({ minimum: 1, maximum: 10_000 }) },
  noAdditionalProperties,
);
export type M10FacetRequest = Static<typeof M10FacetRequestSchema>;

/** Cursor is opaque continuation state, bound by the implementation to its execution context. */
export const M10PageRequestSchema = Type.Object(
  {
    size: Type.Integer({ minimum: 1, maximum: 1_000 }),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
  },
  noAdditionalProperties,
);
export type M10PageRequest = Static<typeof M10PageRequestSchema>;

export const M10QueryExecutionRequestSchema = Type.Object(
  {
    contractVersion,
    operation: Type.Literal("execute_query"),
    definition: M10QueryDefinitionSchema,
    bindings: Type.Array(M10ParameterBindingSchema, { maxItems: 1_000 }),
    page: M10PageRequestSchema,
    count: M10CountModeSchema,
    facets: Type.Array(M10FacetRequestSchema, { maxItems: 100 }),
  },
  noAdditionalProperties,
);
export type M10QueryExecutionRequest = Static<typeof M10QueryExecutionRequestSchema>;

export const M10SearchRequestSchema = Type.Object(
  {
    contractVersion,
    operation: Type.Literal("search"),
    text: Type.String({ minLength: 1, maxLength: 4_096 }),
    mode: Type.Union([
      Type.Literal("exact"),
      Type.Literal("prefix"),
      Type.Literal("full_text"),
      Type.Literal("fuzzy"),
    ]),
    objects: Type.Optional(Type.Array(M10RevisionReferenceSchema, { minItems: 1, maxItems: 100 })),
    page: M10PageRequestSchema,
    count: M10CountModeSchema,
  },
  noAdditionalProperties,
);
export type M10SearchRequest = Static<typeof M10SearchRequestSchema>;

export const M10QueryPlanSchema = Type.Object(
  {
    contractVersion,
    planId: identifier,
    object: M10RevisionReferenceSchema,
    pins: M10RevisionPinsSchema,
    filter: Type.Optional(M10FilterNodeSchema),
    projection: Type.Array(M10FieldReferenceSchema, { maxItems: 1_000 }),
    orderBy: Type.Array(M10SortTermSchema, { maxItems: 100 }),
    page: M10PageRequestSchema,
    deterministicTieBreaker: Type.Literal("stable_record_identity"),
    authorization: Type.Object(
      {
        boundary: Type.Literal("owner_authorized_candidate_selection"),
        beforeFilteringAndObservableShaping: Type.Literal(true),
      },
      noAdditionalProperties,
    ),
  },
  noAdditionalProperties,
);
export type M10QueryPlan = Static<typeof M10QueryPlanSchema>;

export const M10CountResultSchema = Type.Object(
  {
    value: nonNegativeInteger,
    accuracy: Type.Union([Type.Literal("exact"), Type.Literal("approximate")]),
    boundary: Type.Union([Type.Literal("single_operation"), Type.Literal("best_effort")]),
  },
  noAdditionalProperties,
);
export type M10CountResult = Static<typeof M10CountResultSchema>;

export const M10FacetBucketSchema = Type.Object(
  { value: jsonData, count: nonNegativeInteger },
  noAdditionalProperties,
);
export const M10FacetResultSchema = Type.Object(
  {
    field: M10FieldReferenceSchema,
    buckets: Type.Array(M10FacetBucketSchema, { maxItems: 10_000 }),
    complete: Type.Boolean(),
  },
  noAdditionalProperties,
);
export type M10FacetResult = Static<typeof M10FacetResultSchema>;

export const M10RecordReferenceSchema = Type.Object(
  { object: M10RevisionReferenceSchema, recordId: identifier },
  noAdditionalProperties,
);
export type M10RecordReference = Static<typeof M10RecordReferenceSchema>;

export const M10QueryResultPageSchema = Type.Object(
  {
    contractVersion,
    items: Type.Array(
      Type.Object(
        {
          record: M10RecordReferenceSchema,
          values: Type.Record(identifier, jsonData),
        },
        noAdditionalProperties,
      ),
      { maxItems: 1_000 },
    ),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
    count: Type.Optional(M10CountResultSchema),
    facets: Type.Array(M10FacetResultSchema, { maxItems: 100 }),
    completeness: Type.Literal("complete"),
    consistency: Type.Union([Type.Literal("single_operation"), Type.Literal("best_effort")]),
    pins: M10RevisionPinsSchema,
  },
  noAdditionalProperties,
);
export type M10QueryResultPage = Static<typeof M10QueryResultPageSchema>;

export const M10SearchResultSchema = Type.Object(
  {
    contractVersion,
    groups: Type.Array(
      Type.Object(
        {
          object: M10RevisionReferenceSchema,
          hits: Type.Array(
            Type.Object(
              {
                record: M10RecordReferenceSchema,
                rank: positiveInteger,
                highlights: Type.Array(Type.String({ maxLength: 4_096 }), { maxItems: 20 }),
              },
              noAdditionalProperties,
            ),
            { maxItems: 1_000 },
          ),
        },
        noAdditionalProperties,
      ),
      { maxItems: 100 },
    ),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
    count: Type.Optional(M10CountResultSchema),
    freshness: Type.Union([
      Type.Object({ kind: Type.Literal("source_read") }, noAdditionalProperties),
      Type.Object(
        { kind: Type.Literal("derived"), asOf: Type.String({ format: "date-time" }), state: Type.Literal("current"), sourceRevision: M10RevisionReferenceSchema },
        noAdditionalProperties,
      ),
    ]),
    completeness: Type.Literal("complete"),
  },
  noAdditionalProperties,
);
export type M10SearchResult = Static<typeof M10SearchResultSchema>;

export const M10SavedViewDefinitionSchema = Type.Object(
  {
    contractVersion,
    id: identifier,
    revision: opaqueRevision,
    ownership: Type.Literal("personal"),
    name: Type.String({ minLength: 1, maxLength: 128 }),
    query: M10QueryDefinitionSchema,
    createdAt: Type.Optional(Type.String({ format: "date-time" })),
    updatedAt: Type.Optional(Type.String({ format: "date-time" })),
  },
  noAdditionalProperties,
);
export type M10SavedViewDefinition = Static<typeof M10SavedViewDefinitionSchema>;

export const M10SavedViewReferenceSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("personal"), id: identifier, expectedRevision: Type.Optional(opaqueRevision) },
    noAdditionalProperties,
  ),
  Type.Object(
    { kind: Type.Literal("published_configuration"), reference: M10RevisionReferenceSchema },
    noAdditionalProperties,
  ),
]);
export type M10SavedViewReference = Static<typeof M10SavedViewReferenceSchema>;

export const M10SegmentReferenceSchema = Type.Object(
  { id: identifier, revision: opaqueRevision },
  noAdditionalProperties,
);
export type M10SegmentReference = Static<typeof M10SegmentReferenceSchema>;

export const M10SegmentCompositionSchema = Type.Object(
  {
    operator: Type.Union([Type.Literal("union"), Type.Literal("intersection"), Type.Literal("exclude")]),
    segments: Type.Array(M10SegmentReferenceSchema, { minItems: 2, maxItems: 1_000 }),
  },
  noAdditionalProperties,
);
export type M10SegmentComposition = Static<typeof M10SegmentCompositionSchema>;

export const M10SegmentDefinitionSchema = Type.Object(
  {
    contractVersion,
    id: identifier,
    revision: opaqueRevision,
    object: M10RevisionReferenceSchema,
    schema: M10RevisionReferenceSchema,
    membership: Type.Union([
      Type.Object(
        {
          kind: Type.Literal("static"),
          recordIds: Type.Array(identifier, { maxItems: 100_000, uniqueItems: true }),
        },
        noAdditionalProperties,
      ),
      Type.Object(
        { kind: Type.Literal("dynamic"), filter: M10FilterNodeSchema },
        noAdditionalProperties,
      ),
    ]),
    composition: Type.Optional(M10SegmentCompositionSchema),
    pins: M10RevisionPinsSchema,
  },
  noAdditionalProperties,
);
export type M10SegmentDefinition = Static<typeof M10SegmentDefinitionSchema>;

export const M10FreshnessSchema = Type.Union([
  Type.Object({ kind: Type.Literal("evaluated_now") }, noAdditionalProperties),
  Type.Object(
    {
      kind: Type.Literal("derived"),
      asOf: Type.String({ format: "date-time" }),
      state: Type.Union([Type.Literal("current"), Type.Literal("stale"), Type.Literal("unknown")]),
    },
    noAdditionalProperties,
  ),
]);
export type M10Freshness = Static<typeof M10FreshnessSchema>;

export const M10SegmentEvaluationResultSchema = Type.Object(
  {
    contractVersion,
    segment: M10SegmentReferenceSchema,
    members: Type.Array(M10RecordReferenceSchema, { maxItems: 1_000 }),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
    count: Type.Optional(M10CountResultSchema),
    freshness: M10FreshnessSchema,
    completeness: Type.Literal("complete"),
    pins: M10RevisionPinsSchema,
  },
  noAdditionalProperties,
);
export type M10SegmentEvaluationResult = Static<typeof M10SegmentEvaluationResultSchema>;

/** One logical membership fact; it conveys no access right and may be stale. */
export const M10SegmentMembershipSchema = Type.Object(
  {
    contractVersion,
    segment: M10SegmentReferenceSchema,
    record: M10RecordReferenceSchema,
    membershipKind: Type.Union([Type.Literal("static"), Type.Literal("dynamic"), Type.Literal("composed")]),
    state: Type.Union([Type.Literal("member"), Type.Literal("not_member")]),
    freshness: M10FreshnessSchema,
    sourceRevision: M10RevisionReferenceSchema,
  },
  noAdditionalProperties,
);
export type M10SegmentMembership = Static<typeof M10SegmentMembershipSchema>;

export const M10SnapshotSchema = Type.Object(
  {
    contractVersion,
    id: identifier,
    revision: opaqueRevision,
    segment: M10SegmentReferenceSchema,
    capturedAt: Type.String({ format: "date-time" }),
    members: Type.Array(M10RecordReferenceSchema, { maxItems: 100_000 }),
    completeness: Type.Literal("complete"),
    freshness: M10FreshnessSchema,
    pins: M10RevisionPinsSchema,
    authorizationAtCaptureOnly: Type.Literal(false),
  },
  noAdditionalProperties,
);
export type M10Snapshot = Static<typeof M10SnapshotSchema>;

export const M10MembershipChangeSchema = Type.Object(
  {
    contractVersion,
    changeId: identifier,
    deduplicationKey: Type.String({ minLength: 1, maxLength: 256 }),
    segment: M10SegmentReferenceSchema,
    record: M10RecordReferenceSchema,
    transition: Type.Union([Type.Literal("entered"), Type.Literal("exited")]),
    observedAt: Type.String({ format: "date-time" }),
    sourceRevision: M10RevisionReferenceSchema,
  },
  noAdditionalProperties,
);
export type M10MembershipChange = Static<typeof M10MembershipChangeSchema>;

export const M10DiagnosticSchema = Type.Object(
  {
    code: Type.String({ pattern: "^M10_[A-Z0-9_]{1,80}$", maxLength: 85 }),
    severity: Type.Union([Type.Literal("error"), Type.Literal("warning"), Type.Literal("info")]),
    message: Type.String({ minLength: 1, maxLength: 256 }),
    path: Type.Optional(Type.Array(Type.Union([identifier, nonNegativeInteger]), { maxItems: 16 })),
    disclosure: Type.Union([Type.Literal("safe"), Type.Literal("generalized"), Type.Literal("omitted")]),
  },
  noAdditionalProperties,
);
export type M10Diagnostic = Static<typeof M10DiagnosticSchema>;

export const M10FailureCodeSchema = Type.Union([
  Type.Literal("invalid_query"),
  Type.Literal("unsupported_query"),
  Type.Literal("invalid_field"),
  Type.Literal("invalid_operator"),
  Type.Literal("access_denied"),
  Type.Literal("not_disclosed"),
  Type.Literal("stale_definition"),
  Type.Literal("stale_schema"),
  Type.Literal("complexity_limit"),
  Type.Literal("timeout"),
  Type.Literal("result_limit"),
  Type.Literal("conflict"),
  Type.Literal("dependency_unavailable"),
  Type.Literal("derived_data_incomplete"),
  Type.Literal("derived_data_stale"),
  Type.Literal("invalid_cursor"),
  Type.Literal("invalid_segment_reference"),
  Type.Literal("segment_cycle"),
]);
export type M10FailureCode = Static<typeof M10FailureCodeSchema>;

const failureOutcome = Type.Object(
  {
    contractVersion,
    status: Type.Literal("failure"),
    code: M10FailureCodeSchema,
    diagnostics: Type.Array(M10DiagnosticSchema, { maxItems: 100 }),
    retryable: Type.Boolean(),
  },
  noAdditionalProperties,
);
const incompleteOutcome = Type.Object(
  {
    contractVersion,
    status: Type.Literal("incomplete"),
    code: Type.Union([Type.Literal("derived_data_incomplete"), Type.Literal("evaluation_incomplete")]),
    diagnostics: Type.Array(M10DiagnosticSchema, { minItems: 1, maxItems: 100 }),
  },
  noAdditionalProperties,
);
const successOutcome = (result: TSchema) => Type.Object(
  { contractVersion, status: Type.Literal("success"), result },
  noAdditionalProperties,
);

export const M10OutcomeSchema = Type.Union([
  successOutcome(M10QueryResultPageSchema),
  successOutcome(M10SearchResultSchema),
  successOutcome(M10SavedViewDefinitionSchema),
  successOutcome(M10SegmentEvaluationResultSchema),
  successOutcome(M10SegmentMembershipSchema),
  successOutcome(M10SnapshotSchema),
  successOutcome(M10MembershipChangeSchema),
  failureOutcome,
  incompleteOutcome,
]);
export type M10Outcome = Static<typeof M10OutcomeSchema>;

/** Operation payloads are internal domain values; public TypeBox API schemas belong to M16. */
export const M10OperationRequestSchema = Type.Union([
  Type.Object(
    { contractVersion, operation: Type.Literal("validate_query"), definition: M10QueryDefinitionSchema },
    noAdditionalProperties,
  ),
  M10QueryExecutionRequestSchema,
  M10SearchRequestSchema,
  Type.Object(
    { contractVersion, operation: Type.Literal("save_personal_view"), definition: M10SavedViewDefinitionSchema, expectedRevision: Type.Optional(opaqueRevision) },
    noAdditionalProperties,
  ),
  Type.Object(
    { contractVersion, operation: Type.Literal("validate_segment"), definition: M10SegmentDefinitionSchema },
    noAdditionalProperties,
  ),
  Type.Object(
    { contractVersion, operation: Type.Literal("save_segment"), definition: M10SegmentDefinitionSchema, expectedRevision: Type.Optional(opaqueRevision) },
    noAdditionalProperties,
  ),
  Type.Object(
    { contractVersion, operation: Type.Literal("evaluate_segment"), segment: M10SegmentReferenceSchema, page: M10PageRequestSchema, count: M10CountModeSchema },
    noAdditionalProperties,
  ),
  Type.Object(
    { contractVersion, operation: Type.Literal("create_snapshot"), segment: M10SegmentReferenceSchema },
    noAdditionalProperties,
  ),
]);
export type M10OperationRequest = Static<typeof M10OperationRequestSchema>;

/** Trusted, server-established operation scope. No request field can establish tenant authority. */
export interface M10TrustedOperationContext {
  readonly operation: OperationContext;
  readonly budget: M10ResourceBudget;
}

/** Safe boundary error; rejected caller data and internals are deliberately not retained. */
export class M10ContractInputError extends Error {
  constructor() {
    super("The query operation request is invalid.");
    this.name = "M10ContractInputError";
  }
}

/** Decode and bound untrusted operation input. Trusted budgets are checked separately. */
export function decodeM10OperationRequest(input: unknown): M10OperationRequest {
  try {
    if (!Value.Check(M10OperationRequestSchema, input) || !isBoundedM10Request(input)) {
      throw new M10ContractInputError();
    }
    return input as M10OperationRequest;
  } catch (error) {
    if (error instanceof M10ContractInputError) throw error;
    throw new M10ContractInputError();
  }
}

export function isM10Outcome(input: unknown): input is M10Outcome {
  try {
    return Value.Check(M10OutcomeSchema, input) && isSafeM10Json(input, 32, 100_000);
  } catch {
    return false;
  }
}

export function createM10Failure(
  code: M10FailureCode,
  options: { readonly diagnostics?: readonly M10Diagnostic[]; readonly retryable?: boolean } = {},
): M10Outcome {
  return {
    contractVersion: M10_CONTRACT_VERSION,
    status: "failure",
    code,
    diagnostics: [...(options.diagnostics ?? [])].slice(0, 100),
    retryable: options.retryable ?? false,
  };
}

/** Cross-field and recursive checks not expressible by the JSON schemas alone. */
export function validateM10QueryDefinition(input: unknown, budget: M10ResourceBudget): boolean {
  try {
    if (!Value.Check(M10QueryDefinitionSchema, input)) return false;
    const definition = input as M10QueryDefinition;
    const filter = definition.filter;
    if (!isValidM10Budget(budget)) return false;
    if (definition.parameters.length > budget.maxParameters) return false;
    if (filter && !isM10FilterShapeWithinHardLimits(filter)) return false;
    if (filter && !isWithinFilterBudget(filter, budget)) return false;
    if (filter && !validatePredicateArity(filter)) return false;
    if (!uniqueBy(definition.parameters, (parameter) => parameter.name)) return false;
    if (!uniqueBy(definition.orderBy, (term) => referenceKey(term.field))) return false;
    if (definition.projection && !uniqueBy(definition.projection, referenceKey)) return false;
    return filterParametersAreDeclared(filter, new Set(definition.parameters.map((item) => item.name))) &&
      filterOperandsAreSafeJson(filter, budget);
  } catch {
    return false;
  }
}

export function validateM10OperationRequest(input: unknown, budget: M10ResourceBudget): input is M10OperationRequest {
  try {
    const request = decodeM10OperationRequest(input);
    if (!isValidM10Budget(budget) || !isInputWithinM10Budget(request, budget)) return false;
    switch (request.operation) {
      case "validate_query":
        return validateM10QueryDefinition(request.definition, budget);
      case "execute_query":
        return validateM10QueryDefinition(request.definition, budget) &&
          request.page.size <= budget.maxPageSize &&
          request.bindings.length <= budget.maxParameters &&
          request.facets.length <= budget.maxFacets &&
          request.facets.every((facet) => facet.maxBuckets <= budget.maxFacetBuckets) &&
          uniqueBy(request.bindings, (binding) => binding.name) &&
          bindingsMatchParameters(request.bindings, request.definition.parameters) &&
          request.bindings.every((binding) => isSafeM10Json(binding.value, budget.maxDepth, budget.maxAstNodes));
      case "search":
        return request.text.length <= budget.maxSearchTextLength && request.page.size <= budget.maxPageSize;
      case "save_personal_view":
        return validateM10QueryDefinition(request.definition.query, budget);
      case "validate_segment":
      case "save_segment":
        return validateM10SegmentDefinition(request.definition, budget);
      case "evaluate_segment":
        return request.page.size <= budget.maxPageSize;
      case "create_snapshot":
        return true;
    }
  } catch {
    return false;
  }
}

export function validateM10SegmentDefinition(input: unknown, budget: M10ResourceBudget): boolean {
  try {
    if (!Value.Check(M10SegmentDefinitionSchema, input) || !isValidM10Budget(budget)) return false;
    const definition = input as M10SegmentDefinition;
    if (definition.composition && definition.composition.segments.length > budget.maxSegmentReferences) return false;
    if (definition.composition?.operator === "exclude" && definition.composition.segments.length !== 2) return false;
    if (definition.membership.kind === "static" && definition.membership.recordIds.length > budget.maxSegmentMembers) return false;
    if (definition.membership.kind === "static") return definition.membership.recordIds.length <= budget.maxSegmentMembers;
    const filter: unknown = definition.membership.filter;
    if (!isM10FilterShapeWithinHardLimits(filter)) return false;
    return isWithinFilterBudget(filter, budget) &&
      validatePredicateArity(filter) &&
      filterParametersAreDeclared(filter, new Set()) &&
      filterOperandsAreSafeJson(filter, budget);
  } catch {
    return false;
  }
}

export function isValidM10Budget(input: unknown): input is M10ResourceBudget {
  try {
    return Value.Check(M10ResourceBudgetSchema, input) &&
      input.maxFacetBuckets <= input.maxResultItems &&
      input.maxPageSize <= input.maxResultItems &&
      input.maxAstNodes >= input.maxDepth;
  } catch {
    return false;
  }
}

function isBoundedM10Request(input: unknown): boolean {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false;
  const request = input as M10OperationRequest;
  switch (request.operation) {
    case "validate_query":
      return isM10QueryShapeWithinHardLimits(request.definition);
    case "execute_query":
      return isM10QueryShapeWithinHardLimits(request.definition) &&
        request.bindings.every((binding) => isSafeM10Json(binding.value, 32, 100_000));
    case "search":
      return Buffer.byteLength(request.text, "utf8") <= 16_384;
    case "save_personal_view":
      return isM10QueryShapeWithinHardLimits(request.definition.query);
    case "validate_segment":
    case "save_segment":
      return request.definition.membership.kind !== "dynamic" ||
        isM10FilterShapeWithinHardLimits(request.definition.membership.filter);
    case "evaluate_segment":
    case "create_snapshot":
      return true;
  }
}

function isInputWithinM10Budget(request: M10OperationRequest, budget: M10ResourceBudget): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(request), "utf8") <= budget.maxInputBytes;
  } catch {
    return false;
  }
}

function isM10QueryShapeWithinHardLimits(definition: M10QueryDefinition): boolean {
  return definition.filter === undefined || isM10FilterShapeWithinHardLimits(definition.filter);
}

function isM10FilterShapeWithinHardLimits(filter: unknown): filter is M10FilterNode {
  let nodeCount = 0;
  const visit = (input: unknown, depth: number): input is M10FilterNode => {
    if (depth > 64 || ++nodeCount > 10_000 || !Value.Check(M10FilterNodeSchema, input)) return false;
    const node = input as M10FilterNode;
    if (node.kind === "all" || node.kind === "any") return node.children.every((child) => visit(child, depth + 1));
    if (node.kind === "not") return visit(node.child, depth + 1);
    return node.kind === "predicate" && (node.relationshipPath?.length ?? 0) <= 8 &&
      node.operands.every((operand) => operand.kind !== "literal" || isSafeM10Json(operand.value, 32, 100_000));
  };
  return visit(filter, 1);
}

function isWithinFilterBudget(node: M10FilterNode, budget: M10ResourceBudget): boolean {
  let nodes = 0;
  const visit = (item: M10FilterNode, depth: number): boolean => {
    if (++nodes > budget.maxAstNodes || depth > budget.maxDepth) return false;
    if (item.kind === "all" || item.kind === "any") return item.children.every((child) => visit(child, depth + 1));
    if (item.kind === "not") return visit(item.child, depth + 1);
    return true;
  };
  return visit(node, 1);
}

function validatePredicateArity(node: M10FilterNode): boolean {
  if (node.kind === "all" || node.kind === "any") return node.children.every(validatePredicateArity);
  if (node.kind === "not") return validatePredicateArity(node.child);
  const arity = node.operands.length;
  switch (node.operator) {
    case "is_null":
    case "is_not_null":
    case "is_missing":
    case "is_present":
      return arity === 0;
    case "between":
      return arity === 2;
    case "in":
      return arity >= 1;
    default:
      return arity === 1;
  }
}

function filterParametersAreDeclared(node: M10FilterNode | undefined, declared: ReadonlySet<string>): boolean {
  if (!node) return true;
  if (node.kind === "all" || node.kind === "any") return node.children.every((child) => filterParametersAreDeclared(child, declared));
  if (node.kind === "not") return filterParametersAreDeclared(node.child, declared);
  return node.operands.every((operand) => operand.kind !== "parameter" || declared.has(operand.name));
}

function filterOperandsAreSafeJson(node: M10FilterNode | undefined, budget: M10ResourceBudget): boolean {
  if (!node) return true;
  if (node.kind === "all" || node.kind === "any") return node.children.every((child) => filterOperandsAreSafeJson(child, budget));
  if (node.kind === "not") return filterOperandsAreSafeJson(node.child, budget);
  return node.operands.every((operand) => operand.kind !== "literal" || isSafeM10Json(operand.value, budget.maxDepth, budget.maxAstNodes));
}

function bindingsMatchParameters(
  bindings: readonly M10ParameterBinding[],
  parameters: readonly M10ParameterDefinition[],
): boolean {
  const bindingByName = new Map(bindings.map((binding) => [binding.name, binding]));
  const parameterByName = new Map(parameters.map((parameter) => [parameter.name, parameter]));
  if (bindingByName.size !== bindings.length || bindingByName.size !== parameters.filter((parameter) => bindingByName.has(parameter.name)).length) {
    return false;
  }
  for (const parameter of parameters) {
    const binding = bindingByName.get(parameter.name);
    if (!binding && parameter.required) return false;
    if (binding && binding.value === null && !parameter.allowNull) return false;
  }
  return [...bindingByName.keys()].every((name) => parameterByName.has(name));
}

function isSafeM10Json(value: unknown, maxDepth: number, maxNodes: number): boolean {
  const seen = new WeakSet<object>();
  let nodes = 0;
  const visit = (item: unknown, depth: number): boolean => {
    if (++nodes > maxNodes || depth > maxDepth) return false;
    if (item === null || typeof item === "boolean") return true;
    if (typeof item === "string") return item.length <= 65_536;
    if (typeof item === "number") return Number.isFinite(item);
    if (typeof item !== "object") return false;
    if (seen.has(item)) return false;
    seen.add(item);
    if (Array.isArray(item)) return item.length <= 10_000 && item.every((child) => visit(child, depth + 1));
    const prototype = Object.getPrototypeOf(item);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const entries = Object.entries(item);
    return entries.length <= 1_000 && entries.every(([key, child]) =>
      key.length <= 128 && key !== "__proto__" && key !== "prototype" && key !== "constructor" && visit(child, depth + 1));
  };
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): boolean {
  const keys = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

function referenceKey(reference: M10FieldReference): string {
  return `${reference.owner}\u0000${reference.id}\u0000${reference.revision}`;
}
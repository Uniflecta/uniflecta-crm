import { Type, type Static, type TSchema } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import type { OperationContext } from "../../security/operation-context.js";

/** Persistence-independent M11 domain contracts; public API schemas belong to M16. */
export const M11_CONTRACT_VERSION = "m11.domain.v1" as const;

const contractVersion = Type.Literal(M11_CONTRACT_VERSION);
const identifier = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$",
});
const revision = Type.Union([
  Type.String({ minLength: 1, maxLength: 128 }),
  Type.Integer({ minimum: 1 }),
]);
const noAdditionalProperties = { additionalProperties: false } as const;
const nonNegativeInteger = Type.Integer({ minimum: 0 });
const jsonValue = Type.Unknown();

/** Owner-issued logical identity and exact revision; never a storage key. */
export const M11RevisionReferenceSchema = Type.Object(
  { owner: identifier, id: identifier, revision },
  noAdditionalProperties,
);
export type M11RevisionReference = Static<typeof M11RevisionReferenceSchema>;

export const M11FieldReferenceSchema = Type.Object(
  { owner: identifier, id: identifier, revision },
  noAdditionalProperties,
);
export type M11FieldReference = Static<typeof M11FieldReferenceSchema>;

/** Reproducibility pins are exact; no implicit "latest" lookup is represented. */
export const M11RevisionPinsSchema = Type.Object(
  {
    object: M11RevisionReferenceSchema,
    schema: M11RevisionReferenceSchema,
    source: M11RevisionReferenceSchema,
    dimensions: Type.Array(M11RevisionReferenceSchema, { maxItems: 64, uniqueItems: true }),
    metrics: Type.Array(M11RevisionReferenceSchema, { maxItems: 128, uniqueItems: true }),
    expressions: Type.Array(M11RevisionReferenceSchema, { maxItems: 128, uniqueItems: true }),
    configurations: Type.Array(M11RevisionReferenceSchema, { maxItems: 64, uniqueItems: true }),
    policy: Type.Optional(M11RevisionReferenceSchema),
    selection: Type.Optional(M11RevisionReferenceSchema),
  },
  noAdditionalProperties,
);
export type M11RevisionPins = Static<typeof M11RevisionPinsSchema>;

export const M11ReportTypeSchema = Type.Union([
  Type.Literal("tabular"),
  Type.Literal("grouped"),
  Type.Literal("summary"),
  Type.Literal("matrix"),
  Type.Literal("time_series"),
  Type.Literal("funnel"),
  Type.Literal("cohort"),
]);
export type M11ReportType = Static<typeof M11ReportTypeSchema>;

/** Grain is logical and explicit; it contains no inferred join or storage path. */
export const M11ReportGrainSchema = Type.Object(
  {
    object: M11RevisionReferenceSchema,
    keyFields: Type.Array(M11FieldReferenceSchema, { minItems: 1, maxItems: 32, uniqueItems: true }),
  },
  noAdditionalProperties,
);
export type M11ReportGrain = Static<typeof M11ReportGrainSchema>;

/** Logical description consumed from M04/M05; it conveys neither access nor readiness. */
export const M11ReportableObjectSchema = Type.Object(
  {
    contractVersion,
    object: M11RevisionReferenceSchema,
    schema: M11RevisionReferenceSchema,
    fields: Type.Array(M11FieldReferenceSchema, { maxItems: 1_000, uniqueItems: true }),
  },
  noAdditionalProperties,
);
export type M11ReportableObject = Static<typeof M11ReportableObjectSchema>;

export const M11SourceSchema = Type.Object(
  {
    contractVersion,
    source: M11RevisionReferenceSchema,
    object: M11RevisionReferenceSchema,
    schema: M11RevisionReferenceSchema,
    grain: M11ReportGrainSchema,
  },
  noAdditionalProperties,
);
export type M11Source = Static<typeof M11SourceSchema>;

/** Type meaning and value validation remain owned by the referenced M05 type. */
export const M11DimensionSchema = Type.Object(
  {
    contractVersion,
    dimension: M11RevisionReferenceSchema,
    source: M11RevisionReferenceSchema,
    field: M11FieldReferenceSchema,
    valueType: M11RevisionReferenceSchema,
  },
  noAdditionalProperties,
);
export type M11Dimension = Static<typeof M11DimensionSchema>;

export const M11AggregationSchema = Type.Union([
  Type.Literal("count"),
  Type.Literal("count_distinct"),
  Type.Literal("sum"),
  Type.Literal("average"),
  Type.Literal("minimum"),
  Type.Literal("maximum"),
  Type.Literal("ratio"),
  Type.Literal("derived"),
]);
export type M11Aggregation = Static<typeof M11AggregationSchema>;

/** M08 expression meaning and M02-owned business metrics are referenced, not redefined. */
export const M11MetricSchema = Type.Object(
  {
    contractVersion,
    metric: M11RevisionReferenceSchema,
    source: M11RevisionReferenceSchema,
    grain: M11ReportGrainSchema,
    aggregation: M11AggregationSchema,
    inputs: Type.Array(M11FieldReferenceSchema, { maxItems: 64, uniqueItems: true }),
    valueType: M11RevisionReferenceSchema,
    expression: Type.Optional(M11RevisionReferenceSchema),
  },
  noAdditionalProperties,
);
export type M11Metric = Static<typeof M11MetricSchema>;

export const M11ParameterDefinitionSchema = Type.Object(
  {
    name: identifier,
    valueType: M11RevisionReferenceSchema,
    required: Type.Boolean(),
    allowNull: Type.Boolean(),
    defaultValue: Type.Optional(jsonValue),
  },
  noAdditionalProperties,
);
export type M11ParameterDefinition = Static<typeof M11ParameterDefinitionSchema>;

export const M11ParameterBindingSchema = Type.Object(
  { name: identifier, value: jsonValue },
  noAdditionalProperties,
);
export type M11ParameterBinding = Static<typeof M11ParameterBindingSchema>;

export const M11ReportDefinitionSchema = Type.Object(
  {
    contractVersion,
    report: M11RevisionReferenceSchema,
    reportType: M11ReportTypeSchema,
    source: M11RevisionReferenceSchema,
    grain: M11ReportGrainSchema,
    dimensions: Type.Array(M11RevisionReferenceSchema, { maxItems: 64, uniqueItems: true }),
    measures: Type.Array(M11RevisionReferenceSchema, { maxItems: 64, uniqueItems: true }),
    parameters: Type.Array(M11ParameterDefinitionSchema, { maxItems: 64 }),
    projection: Type.Array(M11RevisionReferenceSchema, { maxItems: 128, uniqueItems: true }),
    selection: Type.Optional(M11RevisionReferenceSchema),
    pins: M11RevisionPinsSchema,
  },
  noAdditionalProperties,
);
export type M11ReportDefinition = Static<typeof M11ReportDefinitionSchema>;

export const M11ResourceBudgetSchema = Type.Object(
  {
    maxInputBytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
    maxValueNodes: Type.Integer({ minimum: 1, maximum: 100_000 }),
    maxValueDepth: Type.Integer({ minimum: 1, maximum: 64 }),
    maxDimensions: Type.Integer({ minimum: 0, maximum: 64 }),
    maxMeasures: Type.Integer({ minimum: 1, maximum: 64 }),
    maxParameters: Type.Integer({ minimum: 0, maximum: 64 }),
    maxResultRows: Type.Integer({ minimum: 1, maximum: 10_000 }),
    maxResultCells: Type.Integer({ minimum: 1, maximum: 100_000 }),
    maxDrillThroughRows: Type.Integer({ minimum: 1, maximum: 1_000 }),
    maxDashboardWidgets: Type.Integer({ minimum: 1, maximum: 100 }),
    maxDiagnostics: Type.Integer({ minimum: 1, maximum: 100 }),
  },
  noAdditionalProperties,
);
export type M11ResourceBudget = Static<typeof M11ResourceBudgetSchema>;

/** Effective budgets are chosen by trusted service code, never by request input. */
export interface M11TrustedOperationContext {
  readonly operation: OperationContext;
  readonly budget: M11ResourceBudget;
}

export const M11ValidateReportRequestSchema = Type.Object(
  { contractVersion, operation: Type.Literal("validate_report"), definition: M11ReportDefinitionSchema },
  noAdditionalProperties,
);
export type M11ValidateReportRequest = Static<typeof M11ValidateReportRequestSchema>;

export const M11ExecuteReportRequestSchema = Type.Object(
  {
    contractVersion,
    operation: Type.Literal("execute_report"),
    definition: M11ReportDefinitionSchema,
    bindings: Type.Array(M11ParameterBindingSchema, { maxItems: 64 }),
    maxRows: Type.Integer({ minimum: 1, maximum: 10_000 }),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
  },
  noAdditionalProperties,
);
export type M11ExecuteReportRequest = Static<typeof M11ExecuteReportRequestSchema>;

/** A value filter used for drill-through is data, never query syntax or authority. */
export const M11DrillThroughFilterSchema = Type.Object(
  { dimension: M11RevisionReferenceSchema, value: jsonValue },
  noAdditionalProperties,
);
export type M11DrillThroughFilter = Static<typeof M11DrillThroughFilterSchema>;

export const M11DrillThroughRequestSchema = Type.Object(
  {
    contractVersion,
    operation: Type.Literal("drill_through"),
    report: M11RevisionReferenceSchema,
    measure: M11RevisionReferenceSchema,
    filters: Type.Array(M11DrillThroughFilterSchema, { maxItems: 64 }),
    maxRows: Type.Integer({ minimum: 1, maximum: 1_000 }),
  },
  noAdditionalProperties,
);
export type M11DrillThroughRequest = Static<typeof M11DrillThroughRequestSchema>;

export const M11OperationRequestSchema = Type.Union([
  M11ValidateReportRequestSchema,
  M11ExecuteReportRequestSchema,
  M11DrillThroughRequestSchema,
]);
export type M11OperationRequest = Static<typeof M11OperationRequestSchema>;

export const M11FreshnessSchema = Type.Union([
  Type.Object({ kind: Type.Literal("source_read") }, noAdditionalProperties),
  Type.Object(
    {
      kind: Type.Literal("derived"),
      asOf: Type.String({ format: "date-time" }),
      state: Type.Union([Type.Literal("current"), Type.Literal("stale"), Type.Literal("unknown")]),
      sourceRevision: M11RevisionReferenceSchema,
    },
    noAdditionalProperties,
  ),
]);
export type M11Freshness = Static<typeof M11FreshnessSchema>;

export const M11CoverageSchema = Type.Object(
  {
    mode: Type.Union([Type.Literal("current_state"), Type.Literal("historical")]),
    completeness: Type.Union([Type.Literal("complete"), Type.Literal("incomplete"), Type.Literal("unknown")]),
    asOf: Type.Optional(Type.String({ format: "date-time" })),
    coveredFrom: Type.Optional(Type.String({ format: "date-time" })),
    coveredThrough: Type.Optional(Type.String({ format: "date-time" })),
  },
  noAdditionalProperties,
);
export type M11Coverage = Static<typeof M11CoverageSchema>;

export const M11ResultColumnSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("dimension"), Type.Literal("measure")]),
    reference: M11RevisionReferenceSchema,
    valueType: M11RevisionReferenceSchema,
  },
  noAdditionalProperties,
);
export type M11ResultColumn = Static<typeof M11ResultColumnSchema>;

export const M11ReportResultSchema = Type.Object(
  {
    contractVersion,
    report: M11RevisionReferenceSchema,
    pins: M11RevisionPinsSchema,
    executedAt: Type.String({ format: "date-time" }),
    freshness: M11FreshnessSchema,
    coverage: M11CoverageSchema,
    completeness: Type.Union([Type.Literal("complete"), Type.Literal("incomplete")]),
    columns: Type.Array(M11ResultColumnSchema, { maxItems: 128 }),
    rows: Type.Array(Type.Array(jsonValue, { maxItems: 128 }), { maxItems: 10_000 }),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
  },
  noAdditionalProperties,
);
export type M11ReportResult = Static<typeof M11ReportResultSchema>;

/** No queued/running state is defined here; durable run lifecycle belongs to M19. */
export const M11RunStatusSchema = Type.Union([
  Type.Literal("succeeded"),
  Type.Literal("incomplete"),
  Type.Literal("failed"),
]);
export type M11RunStatus = Static<typeof M11RunStatusSchema>;

export const M11DashboardWidgetKindSchema = Type.Union([
  Type.Literal("chart"),
  Type.Literal("table"),
  Type.Literal("kpi"),
  Type.Literal("progress"),
  Type.Literal("text"),
]);
export type M11DashboardWidgetKind = Static<typeof M11DashboardWidgetKindSchema>;

export const M11DashboardWidgetSchema = Type.Object(
  {
    widgetId: identifier,
    kind: M11DashboardWidgetKindSchema,
    component: M11RevisionReferenceSchema,
    report: M11RevisionReferenceSchema,
    bindings: Type.Array(M11ParameterBindingSchema, { maxItems: 64 }),
    layout: Type.Object(
      {
        x: nonNegativeInteger,
        y: nonNegativeInteger,
        width: Type.Integer({ minimum: 1, maximum: 24 }),
        height: Type.Integer({ minimum: 1, maximum: 100 }),
      },
      noAdditionalProperties,
    ),
  },
  noAdditionalProperties,
);
export type M11DashboardWidget = Static<typeof M11DashboardWidgetSchema>;

export const M11DashboardDefinitionSchema = Type.Object(
  {
    contractVersion,
    dashboard: M11RevisionReferenceSchema,
    widgets: Type.Array(M11DashboardWidgetSchema, { maxItems: 100 }),
  },
  noAdditionalProperties,
);
export type M11DashboardDefinition = Static<typeof M11DashboardDefinitionSchema>;

export const M11DrillThroughRecordSchema = Type.Object(
  { object: M11RevisionReferenceSchema, recordId: identifier },
  noAdditionalProperties,
);
export type M11DrillThroughRecord = Static<typeof M11DrillThroughRecordSchema>;

/** Record identities are references only; consumers must reauthorize every read. */
export const M11DrillThroughResultSchema = Type.Object(
  {
    contractVersion,
    report: M11RevisionReferenceSchema,
    executedAt: Type.String({ format: "date-time" }),
    records: Type.Array(M11DrillThroughRecordSchema, { maxItems: 1_000 }),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 4_096 })),
    completeness: Type.Literal("complete"),
  },
  noAdditionalProperties,
);
export type M11DrillThroughResult = Static<typeof M11DrillThroughResultSchema>;

export const M11DiagnosticCodeSchema = Type.Union([
  Type.Literal("definition_invalid"),
  Type.Literal("capability_unsupported"),
  Type.Literal("revision_stale"),
  Type.Literal("access_denied"),
  Type.Literal("dependency_unavailable"),
  Type.Literal("resource_limit"),
  Type.Literal("execution_timeout"),
  Type.Literal("operation_cancelled"),
  Type.Literal("execution_conflict"),
  Type.Literal("historical_coverage_incomplete"),
  Type.Literal("execution_failed"),
]);
export type M11DiagnosticCode = Static<typeof M11DiagnosticCodeSchema>;

/** Codes only: no caller-controlled message, path, row, SQL, or provider detail. */
export const M11DiagnosticSchema = Type.Object(
  {
    code: M11DiagnosticCodeSchema,
    severity: Type.Union([Type.Literal("error"), Type.Literal("warning"), Type.Literal("info")]),
    disclosure: Type.Union([Type.Literal("safe"), Type.Literal("generalized"), Type.Literal("omitted")]),
  },
  noAdditionalProperties,
);
export type M11Diagnostic = Static<typeof M11DiagnosticSchema>;

export const M11FailureCodeSchema = Type.Union([
  Type.Literal("invalid_definition"),
  Type.Literal("unsupported_definition"),
  Type.Literal("stale_definition"),
  Type.Literal("access_denied"),
  Type.Literal("not_disclosed"),
  Type.Literal("dependency_unavailable"),
  Type.Literal("resource_limit"),
  Type.Literal("timeout"),
  Type.Literal("cancelled"),
  Type.Literal("conflict"),
  Type.Literal("execution_failed"),
]);
export type M11FailureCode = Static<typeof M11FailureCodeSchema>;

export const M11ValidationResultSchema = Type.Object(
  {
    contractVersion,
    valid: Type.Literal(true),
    report: M11RevisionReferenceSchema,
    pins: M11RevisionPinsSchema,
    diagnostics: Type.Array(M11DiagnosticSchema, { maxItems: 100 }),
  },
  noAdditionalProperties,
);
export type M11ValidationResult = Static<typeof M11ValidationResultSchema>;

const successOutcome = (result: TSchema) => Type.Object(
  { contractVersion, status: Type.Literal("success"), result },
  noAdditionalProperties,
);
const incompleteOutcome = Type.Object(
  {
    contractVersion,
    status: Type.Literal("incomplete"),
    code: Type.Literal("historical_coverage_incomplete"),
    diagnostics: Type.Array(M11DiagnosticSchema, { minItems: 1, maxItems: 100 }),
    result: Type.Optional(M11ReportResultSchema),
  },
  noAdditionalProperties,
);
const failureOutcome = Type.Object(
  {
    contractVersion,
    status: Type.Literal("failure"),
    code: M11FailureCodeSchema,
    diagnostics: Type.Array(M11DiagnosticSchema, { maxItems: 100 }),
  },
  noAdditionalProperties,
);

export const M11OutcomeSchema = Type.Union([
  successOutcome(M11ValidationResultSchema),
  successOutcome(M11ReportResultSchema),
  successOutcome(M11DrillThroughResultSchema),
  incompleteOutcome,
  failureOutcome,
]);
export type M11Outcome = Static<typeof M11OutcomeSchema>;

/** Versioned, non-authoritative export handoff; M14 must recheck current access. */
export const M11ExportHandoffSchema = Type.Object(
  {
    contractVersion,
    consumer: Type.Literal("m14"),
    report: M11RevisionReferenceSchema,
    result: M11ReportResultSchema,
  },
  noAdditionalProperties,
);
export type M11ExportHandoff = Static<typeof M11ExportHandoffSchema>;

/** Safe boundary error: rejected input and exception details are not retained. */
export class M11ContractInputError extends Error {
  constructor() {
    super("The reporting operation request is invalid.");
    this.name = "M11ContractInputError";
  }
}

export function decodeM11OperationRequest(input: unknown): M11OperationRequest {
  try {
    if (!isSafeM11Json(input, 64, 100_000) ||
        !Value.Check(M11OperationRequestSchema, input) ||
        Buffer.byteLength(JSON.stringify(input), "utf8") > 1_048_576 ||
        !hasValidM11RequestRelations(input as M11OperationRequest)) {
      throw new M11ContractInputError();
    }
    return input as M11OperationRequest;
  } catch {
    throw new M11ContractInputError();
  }
}

export function validateM11OperationRequest(
  input: unknown,
  budget: M11ResourceBudget,
): input is M11OperationRequest {
  try {
    if (!isValidM11ResourceBudget(budget)) return false;
    const request = decodeM11OperationRequest(input);
    if (Buffer.byteLength(JSON.stringify(request), "utf8") > budget.maxInputBytes) return false;
    if (request.operation === "validate_report") {
      return validateM11ReportDefinition(request.definition, budget);
    }
    if (request.operation === "execute_report") {
      return validateM11ReportDefinition(request.definition, budget) &&
        request.maxRows <= budget.maxResultRows &&
        request.bindings.length <= budget.maxParameters &&
        request.bindings.every((binding) => isSafeM11Json(binding.value, budget.maxValueDepth, budget.maxValueNodes)) &&
        bindingsMatchParameters(request.bindings, request.definition.parameters);
    }
    return request.maxRows <= budget.maxDrillThroughRows &&
      request.filters.length <= budget.maxDimensions &&
      request.filters.every((filter) => isSafeM11Json(filter.value, budget.maxValueDepth, budget.maxValueNodes));
  } catch {
    return false;
  }
}

export function validateM11ReportDefinition(
  input: unknown,
  budget: M11ResourceBudget,
): input is M11ReportDefinition {
  try {
    if (!isValidM11ResourceBudget(budget) ||
        !isSafeM11Json(input, budget.maxValueDepth, budget.maxValueNodes) ||
        !Value.Check(M11ReportDefinitionSchema, input)) return false;
    const definition = input as M11ReportDefinition;
    if (definition.dimensions.length > budget.maxDimensions ||
        definition.measures.length > budget.maxMeasures ||
        definition.parameters.length > budget.maxParameters ||
        definition.projection.length > budget.maxResultCells ||
        !uniqueBy(definition.parameters, (parameter) => parameter.name)) return false;
    if (!definition.parameters.every((parameter) =>
      parameter.defaultValue === undefined ||
      (parameter.defaultValue !== null || parameter.allowNull) &&
        isSafeM11Json(parameter.defaultValue, budget.maxValueDepth, budget.maxValueNodes))) return false;
    return reportPinsMatchDefinition(definition);
  } catch {
    return false;
  }
}

export function isValidM11ResourceBudget(input: unknown): input is M11ResourceBudget {
  try {
    return isSafeM11Json(input, 8, 128) &&
      Value.Check(M11ResourceBudgetSchema, input) &&
      input.maxResultRows <= input.maxResultCells &&
      input.maxMeasures <= input.maxResultCells &&
      input.maxDrillThroughRows <= input.maxResultRows &&
      input.maxValueNodes >= input.maxValueDepth;
  } catch {
    return false;
  }
}

export function isM11Outcome(input: unknown): input is M11Outcome {
  try {
    if (!isSafeM11Json(input, 64, 100_000) || !Value.Check(M11OutcomeSchema, input)) return false;
    const outcome = input as Record<string, unknown>;
    if (outcome.status === "success") {
      if (Value.Check(M11ReportResultSchema, outcome.result)) {
        const result = outcome.result as M11ReportResult;
        return result.completeness === "complete" &&
          result.coverage.completeness === "complete" &&
          validResultShape(result, 10_000, 100_000);
      }
      return true;
    }
    if (outcome.status === "incomplete") {
      if (outcome.result === undefined) return true;
      if (!Value.Check(M11ReportResultSchema, outcome.result)) return false;
      const result = outcome.result as M11ReportResult;
      return result.completeness === "incomplete" &&
        result.coverage.completeness !== "complete" &&
        validResultShape(result, 10_000, 100_000);
    }
    return true;
  } catch {
    return false;
  }
}

export function validateM11ReportResult(input: unknown, budget: M11ResourceBudget): input is M11ReportResult {
  try {
    if (!isValidM11ResourceBudget(budget) ||
        !isSafeM11Json(input, budget.maxValueDepth, budget.maxValueNodes) ||
        !Value.Check(M11ReportResultSchema, input)) return false;
    const result = input as M11ReportResult;
    return result.rows.length <= budget.maxResultRows &&
      result.columns.length <= budget.maxResultCells &&
      result.rows.length * result.columns.length <= budget.maxResultCells &&
      result.rows.every((row) => row.length === result.columns.length) &&
      (result.completeness !== "complete" || result.coverage.completeness === "complete");
  } catch {
    return false;
  }
}

export function validateM11DashboardDefinition(
  input: unknown,
  budget: M11ResourceBudget,
): input is M11DashboardDefinition {
  try {
    if (!isValidM11ResourceBudget(budget) ||
        !isSafeM11Json(input, budget.maxValueDepth, budget.maxValueNodes) ||
        !Value.Check(M11DashboardDefinitionSchema, input)) return false;
    const dashboard = input as M11DashboardDefinition;
    return dashboard.widgets.length <= budget.maxDashboardWidgets &&
      uniqueBy(dashboard.widgets, (widget) => widget.widgetId) &&
      dashboard.widgets.every((widget) => uniqueBy(widget.bindings, (binding) => binding.name));
  } catch {
    return false;
  }
}

export function validateM11ExportHandoff(input: unknown, budget: M11ResourceBudget): input is M11ExportHandoff {
  try {
    if (!isValidM11ResourceBudget(budget) ||
        !isSafeM11Json(input, budget.maxValueDepth, budget.maxValueNodes) ||
        !Value.Check(M11ExportHandoffSchema, input)) return false;
    const handoff = input as M11ExportHandoff;
    return sameReference(handoff.report, handoff.result.report) &&
      handoff.result.completeness === "complete" &&
      handoff.result.coverage.completeness === "complete" &&
      validateM11ReportResult(handoff.result, budget);
  } catch {
    return false;
  }
}

export function createM11Failure(
  code: M11FailureCode,
  diagnostics: readonly M11Diagnostic[] = [],
): M11Outcome {
  return {
    contractVersion: M11_CONTRACT_VERSION,
    status: "failure",
    code,
    diagnostics: diagnostics.filter((diagnostic) => Value.Check(M11DiagnosticSchema, diagnostic)).slice(0, 100),
  };
}

function hasValidM11RequestRelations(request: M11OperationRequest): boolean {
  if (request.operation === "drill_through") {
    return uniqueBy(request.filters, (filter) => referenceKey(filter.dimension));
  }
  if (!reportPinsMatchDefinition(request.definition)) return false;
  if (request.operation === "execute_report") {
    return bindingsMatchParameters(request.bindings, request.definition.parameters);
  }
  return true;
}

function reportPinsMatchDefinition(definition: M11ReportDefinition): boolean {
  const pins = definition.pins;
  return sameReference(definition.source, pins.source) &&
    sameReference(definition.grain.object, pins.object) &&
    definition.dimensions.every((dimension) => pins.dimensions.some((pin) => sameReference(pin, dimension))) &&
    definition.measures.every((measure) => pins.metrics.some((pin) => sameReference(pin, measure))) &&
    (definition.selection === undefined
      ? pins.selection === undefined
      : pins.selection !== undefined && sameReference(definition.selection, pins.selection));
}

function bindingsMatchParameters(
  bindings: readonly M11ParameterBinding[],
  parameters: readonly M11ParameterDefinition[],
): boolean {
  if (!uniqueBy(bindings, (binding) => binding.name)) return false;
  const declared = new Map(parameters.map((parameter) => [parameter.name, parameter]));
  if (bindings.some((binding) => {
    const parameter = declared.get(binding.name);
    return !parameter || binding.value === null && !parameter.allowNull;
  })) return false;
  return parameters.every((parameter) =>
    !parameter.required || parameter.defaultValue !== undefined || bindings.some((binding) => binding.name === parameter.name));
}

function validResultShape(result: M11ReportResult, maxRows: number, maxCells: number): boolean {
  return result.rows.length <= maxRows &&
    result.columns.length <= 128 &&
    result.rows.every((row) => row.length === result.columns.length) &&
    result.rows.length * result.columns.length <= maxCells;
}

function sameReference(left: M11RevisionReference, right: M11RevisionReference): boolean {
  return left.owner === right.owner && left.id === right.id && left.revision === right.revision;
}

function referenceKey(reference: M11RevisionReference): string {
  return `${reference.owner}:${reference.id}:${String(reference.revision)}`;
}

function uniqueBy<T>(items: readonly T[], key: (item: T) => string): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) return false;
    seen.add(value);
  }
  return true;
}

/** JSON-only, cycle/accessor/prototype-safe bounded input inspection. */
function isSafeM11Json(input: unknown, maxDepth: number, maxNodes: number): boolean {
  let nodes = 0;
  const ancestors = new WeakSet<object>();
  const visit = (value: unknown, depth: number): boolean => {
    nodes += 1;
    if (nodes > maxNodes || depth > maxDepth) return false;
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object") return false;
    if (ancestors.has(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) return false;
    } else if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
    ancestors.add(value);
    try {
      const keys = Reflect.ownKeys(value);
      for (const key of keys) {
        if (typeof key !== "string") return false;
        if (Array.isArray(value) && key === "length") continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return false;
        if (Array.isArray(value) && !/^(0|[1-9]\d*)$/u.test(key)) return false;
        if (!Array.isArray(value) && (key === "__proto__" || key.length > 1_024)) return false;
        if (!visit(descriptor.value, depth + 1)) return false;
      }
      return !Array.isArray(value) || keys.filter((key) => key !== "length").length === value.length;
    } finally {
      ancestors.delete(value);
    }
  };
  try {
    return visit(input, 0);
  } catch {
    return false;
  }
}
import { describe, expect, it } from "vitest";
import {
  M11_CONTRACT_VERSION,
  M11ContractInputError,
  M11DashboardDefinitionSchema,
  M11FailureCodeSchema,
  M11FreshnessSchema,
  M11MetricSchema,
  M11OperationRequestSchema,
  M11OutcomeSchema,
  M11ReportResultSchema,
  M11ResourceBudgetSchema,
  M11RunStatusSchema,
  M11SourceSchema,
  M11ExportHandoffSchema,
  createM11Failure,
  decodeM11OperationRequest,
  isM11Outcome,
  validateM11DashboardDefinition,
  validateM11ExportHandoff,
  validateM11OperationRequest,
  validateM11ReportDefinition,
} from "./contracts.js";

const budget = {
  maxInputBytes: 65_536,
  maxValueNodes: 10_000,
  maxValueDepth: 32,
  maxDimensions: 12,
  maxMeasures: 12,
  maxParameters: 20,
  maxResultRows: 1_000,
  maxResultCells: 10_000,
  maxDrillThroughRows: 100,
  maxDashboardWidgets: 20,
  maxDiagnostics: 20,
};

const object = { owner: "m04", id: "contact", revision: "r2" };
const schema = { owner: "m05", id: "contact-schema", revision: 3 };
const source = { owner: "m11", id: "contacts", revision: 1 };
const dimension = { owner: "m11", id: "contact-status", revision: 2 };
const metric = { owner: "m02", id: "qualified-count", revision: 4 };
const field = { owner: "m05", id: "status", revision: 3 };
const valueType = { owner: "m05", id: "enum", revision: 1 };
const report = { owner: "m11", id: "contact-summary", revision: 1 };
const pins = {
  object,
  schema,
  source,
  dimensions: [dimension],
  metrics: [metric],
  expressions: [],
  configurations: [],
};
const definition = {
  contractVersion: M11_CONTRACT_VERSION,
  report,
  reportType: "grouped" as const,
  source,
  grain: { object, keyFields: [field] },
  dimensions: [dimension],
  measures: [metric],
  parameters: [{ name: "status", valueType, required: true, allowNull: false }],
  projection: [dimension, metric],
  pins,
};
const result = {
  contractVersion: M11_CONTRACT_VERSION,
  report,
  pins,
  executedAt: "2026-12-25T10:00:00.000Z",
  freshness: { kind: "source_read" as const },
  coverage: { mode: "current_state" as const, completeness: "complete" as const },
  completeness: "complete" as const,
  columns: [
    { kind: "dimension" as const, reference: dimension, valueType },
    { kind: "measure" as const, reference: metric, valueType },
  ],
  rows: [["open", 3]],
};

describe("M11 internal domain contract v1", () => {
  it("decodes a closed request without accepting tenant authority or executable/storage details", () => {
    const request = {
      contractVersion: M11_CONTRACT_VERSION,
      operation: "execute_report",
      definition,
      bindings: [{ name: "status", value: "open" }],
      maxRows: 25,
    };
    expect(decodeM11OperationRequest(request)).toEqual(request);
    expect(validateM11OperationRequest(request, budget)).toBe(true);
    expect(() => decodeM11OperationRequest({ ...request, tenantId: "tenant-from-input" })).toThrow(M11ContractInputError);
    expect(() => decodeM11OperationRequest({ ...request, contractVersion: "m11.domain.v2" })).toThrow(M11ContractInputError);
    expect(() => decodeM11OperationRequest({ ...request, definition: { ...definition, sql: "select *" } })).toThrow(M11ContractInputError);
    expect(() => decodeM11OperationRequest({ ...request, definition: { ...definition, tableName: "physical_table" } })).toThrow(M11ContractInputError);
    expect(validateM11OperationRequest({ ...request, maxRows: 1_001 }, budget)).toBe(false);
  });

  it("enforces exact revision pins, declared parameters, and value constraints", () => {
    expect(validateM11ReportDefinition(definition, budget)).toBe(true);
    expect(validateM11ReportDefinition({ ...definition, pins: { ...pins, source: { ...source, revision: 2 } } }, budget)).toBe(false);
    expect(validateM11ReportDefinition({ ...definition, pins: { ...pins, dimensions: [] } }, budget)).toBe(false);
    expect(validateM11ReportDefinition({
      ...definition,
      parameters: [definition.parameters[0], definition.parameters[0]],
    }, budget)).toBe(false);
    expect(validateM11OperationRequest({
      contractVersion: M11_CONTRACT_VERSION,
      operation: "execute_report",
      definition,
      bindings: [{ name: "undeclared", value: 1 }],
      maxRows: 20,
    }, budget)).toBe(false);
    expect(validateM11OperationRequest({
      contractVersion: M11_CONTRACT_VERSION,
      operation: "execute_report",
      definition,
      bindings: [{ name: "status", value: null }],
      maxRows: 20,
    }, budget)).toBe(false);
  });

  it("rejects cycles, accessors, exotic values, and over-budget JSON", () => {
    const cyclic: { [key: string]: unknown } = {};
    cyclic.self = cyclic;
    expect(() => decodeM11OperationRequest(cyclic)).toThrow(M11ContractInputError);

    const accessor = Object.defineProperty({}, "contractVersion", { enumerable: true, get: () => M11_CONTRACT_VERSION });
    expect(() => decodeM11OperationRequest(accessor)).toThrow(M11ContractInputError);

    const request = {
      contractVersion: M11_CONTRACT_VERSION,
      operation: "execute_report",
      definition,
      bindings: [{ name: "status", value: Number.POSITIVE_INFINITY }],
      maxRows: 25,
    };
    expect(validateM11OperationRequest(request, budget)).toBe(false);
    expect(validateM11OperationRequest({
      contractVersion: M11_CONTRACT_VERSION,
      operation: "execute_report",
      definition,
      bindings: [{ name: "status", value: "open" }],
      maxRows: 25,
    }, { ...budget, maxInputBytes: 32 })).toBe(false);
  });

  it("keeps outcomes stable and incomplete history distinct from success", () => {
    const failure = createM11Failure("not_disclosed");
    expect(isM11Outcome(failure)).toBe(true);
    expect(failure).toMatchObject({ contractVersion: M11_CONTRACT_VERSION, status: "failure", code: "not_disclosed" });
    expect(JSON.stringify(failure)).not.toMatch(/stack|sql|database|provider|secret value/i);

    const success = { contractVersion: M11_CONTRACT_VERSION, status: "success", result };
    expect(isM11Outcome(success)).toBe(true);
    expect(isM11Outcome({
      ...success,
      result: { ...result, completeness: "incomplete", coverage: { mode: "historical", completeness: "incomplete" } },
    })).toBe(false);
    expect(isM11Outcome({
      contractVersion: M11_CONTRACT_VERSION,
      status: "incomplete",
      code: "historical_coverage_incomplete",
      diagnostics: [{ code: "historical_coverage_incomplete", severity: "warning", disclosure: "generalized" }],
      result: { ...result, completeness: "incomplete", coverage: { mode: "historical", completeness: "incomplete" } },
    })).toBe(true);
    expect(isM11Outcome({ ...failure, stack: "private stack" })).toBe(false);
  });

  it("bounds dashboards and keeps the export handoff non-authoritative", () => {
    const dashboard = {
      contractVersion: M11_CONTRACT_VERSION,
      dashboard: { owner: "m11", id: "sales-home", revision: 1 },
      widgets: [{
        widgetId: "pipeline-kpi",
        kind: "kpi",
        component: { owner: "m17", id: "kpi-card", revision: 2 },
        report,
        bindings: [],
        layout: { x: 0, y: 0, width: 4, height: 2 },
      }],
    };
    expect(validateM11DashboardDefinition(dashboard, budget)).toBe(true);
    expect(validateM11DashboardDefinition({ ...dashboard, widgets: Array.from({ length: 21 }, (_, index) => ({ ...dashboard.widgets[0], widgetId: `w${index}` })) }, budget)).toBe(false);
    expect(validateM11DashboardDefinition({ ...dashboard, widgets: [{ ...dashboard.widgets[0], rawCode: "alert(1)" }] }, budget)).toBe(false);

    const handoff = { contractVersion: M11_CONTRACT_VERSION, consumer: "m14", report, result };
    expect(validateM11ExportHandoff(handoff, budget)).toBe(true);
    expect(validateM11ExportHandoff({ ...handoff, report: { ...report, revision: 2 } }, budget)).toBe(false);
    expect(validateM11ExportHandoff({ ...handoff, result: { ...result, completeness: "incomplete" } }, budget)).toBe(false);
  });

  it("exports the logical contract surfaces without defining runtime readiness", () => {
    expect(M11OperationRequestSchema).toBeDefined();
    expect(M11OutcomeSchema).toBeDefined();
    expect(M11ReportResultSchema).toBeDefined();
    expect(M11ResourceBudgetSchema).toBeDefined();
    expect(M11SourceSchema).toBeDefined();
    expect(M11MetricSchema).toBeDefined();
    expect(M11DashboardDefinitionSchema).toBeDefined();
    expect(M11FreshnessSchema).toBeDefined();
    expect(M11RunStatusSchema).toBeDefined();
    expect(M11FailureCodeSchema).toBeDefined();
    expect(M11ExportHandoffSchema).toBeDefined();
  });
});
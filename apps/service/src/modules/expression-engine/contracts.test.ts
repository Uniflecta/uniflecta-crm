import { describe, expect, it } from "vitest";
import {
  M08_CONTRACT_VERSION,
  M08DiagnosticSchema,
  M08FailureCodeSchema,
  M08OperationRequestSchema,
  M08OutcomeSchema,
  M08ResourceBudgetSchema,
  M08RevisionPinsSchema,
  M08_OPERATION_REQUIREMENTS,
  M08ContractInputError,
  createM08Failure,
  createM08IncompleteAnalysis,
  decodeM08OperationRequest,
  isM08Outcome,
  validateM08Diagnostic,
} from "./contracts.js";

const limits = {
  maxSourceLength: 1000,
  maxTokens: 200,
  maxDepth: 32,
  maxReferences: 100,
  maxOperations: 10_000,
  maxCollectionItems: 100,
  maxOutputBytes: 16_384,
  maxDiagnostics: 20,
  maxBatchCases: 20,
};

const expressionRevision = { owner: "m08", id: "eligibility", revision: "3" };
const diagnostic = {
  code: "M08_SYNTAX_ERROR",
  severity: "error" as const,
  message: "The expression could not be parsed.",
  span: { start: 4, end: 9 },
  disclosure: "safe" as const,
};

describe("M08 internal domain contract v1", () => {
  it("validates typed requests from unknown and rejects extra or malformed data safely", () => {
    const request = {
      contractVersion: M08_CONTRACT_VERSION,
      operation: "evaluate_expression",
      revisionPins: { expression: expressionRevision, schema: { owner: "m05", id: "lead", revision: "8" } },
      limits,
      payload: {
        definition: expressionRevision,
        context: {
          projectionVersion: "context.v2",
          schemaVersion: "schema.v8",
          roots: [{ root: "record", bindings: [{ id: "score", value: { kind: "integer", value: 2 } }] }],
        },
      },
    };
    expect(decodeM08OperationRequest(request)).toEqual(request);
    expect(() => decodeM08OperationRequest({ ...request, tenantId: "caller-controlled" })).toThrow(M08ContractInputError);
    expect(() => decodeM08OperationRequest({ ...request, limits: { ...limits, maxOperations: -1 } })).toThrow(M08ContractInputError);
    expect(() => decodeM08OperationRequest({ ...request, payload: { ...request.payload, source: "secret" } })).toThrow(M08ContractInputError);
  });

  it("supports all documented operation families without making HTTP schemas", () => {
    const base = { contractVersion: M08_CONTRACT_VERSION, limits };
    const context = { projectionVersion: "context.v1", schemaVersion: "schema.v1", roots: [] };
    const requests = [
      { ...base, operation: "parse", payload: { source: "1 + 1", languageVersion: "expr.v1" } },
      { ...base, operation: "validate", payload: { source: "1 + 1", languageVersion: "expr.v1" } },
      { ...base, operation: "type_check", payload: { source: "1 + 1", languageVersion: "expr.v1" } },
      { ...base, operation: "analyze_dependencies", payload: { roots: [expressionRevision] } },
      { ...base, operation: "resolve_expression", payload: { definition: expressionRevision, selection: { kind: "pinned", revision: "3" } } },
      { ...base, operation: "evaluate_expression", payload: { definition: expressionRevision, context } },
      { ...base, operation: "evaluate_rule_set", payload: { definition: expressionRevision, context } },
      { ...base, operation: "evaluate_decision_table", payload: { definition: expressionRevision, context } },
      { ...base, operation: "evaluate_test", payload: { definition: expressionRevision, context } },
      { ...base, operation: "explain", payload: { definition: expressionRevision, context } },
      { ...base, operation: "evaluate_batch", payload: { definition: expressionRevision, cases: [{ caseId: "case-1", context }] } },
    ];
    for (const request of requests) expect(decodeM08OperationRequest(request)).toEqual(request);
  });

  it("models stable distinct failure and incomplete outcomes without internal details", () => {
    const codes = [
      "syntax_error", "type_error", "reference_error", "invalid_revision", "revision_unavailable",
      "access_denied", "evaluation_failure", "limit_exceeded", "unsupported_operation", "stale_input",
      "conflict", "dependency_failure",
    ] as const;
    for (const code of codes) {
      const outcome = createM08Failure(code, { diagnostics: [diagnostic] });
      expect(isM08Outcome(outcome)).toBe(true);
      expect(outcome).toMatchObject({ contractVersion: M08_CONTRACT_VERSION, status: "failure", code });
      expect(JSON.stringify(outcome)).not.toMatch(/stack|sql|database|secret value/i);
    }

    const incomplete = createM08IncompleteAnalysis([diagnostic]);
    expect(incomplete).toMatchObject({ status: "incomplete", code: "incomplete_analysis" });
    expect(isM08Outcome(incomplete)).toBe(true);
  });

  it("bounds and validates stable diagnostics and revision pins", () => {
    expect(validateM08Diagnostic(diagnostic)).toBe(true);
    expect(validateM08Diagnostic({ ...diagnostic, span: { start: 10, end: 9 } })).toBe(false);
    expect(validateM08Diagnostic({ ...diagnostic, span: { start: 0, end: 65_537 } })).toBe(false);
    expect(validateM08Diagnostic({ ...diagnostic, disclosure: "omitted" })).toBe(true);
  });

  it("pins authorization, snapshot, and revision selection expectations by operation", () => {
    expect(M08_OPERATION_REQUIREMENTS.evaluate_expression).toEqual({
      authorization: "owner_authorized_input",
      transaction: "owner_snapshot_before_projection",
      revisionSelection: "explicit_pin",
    });
    expect(M08_OPERATION_REQUIREMENTS.resolve_expression.revisionSelection).toBe("published_owner_resolution");
    expect(M08_OPERATION_REQUIREMENTS.parse.transaction).toBe("none");
  });

  it("rejects malformed schemas and outcome shapes", () => {
    expect(M08ResourceBudgetSchema).toBeDefined();
    expect(M08RevisionPinsSchema).toBeDefined();
    expect(M08FailureCodeSchema).toBeDefined();
    expect(M08DiagnosticSchema).toBeDefined();
    expect(M08OutcomeSchema).toBeDefined();
    expect(M08OperationRequestSchema).toBeDefined();
    expect(isM08Outcome({ contractVersion: M08_CONTRACT_VERSION, status: "success", result: {}, diagnostics: [] })).toBe(false);
  });
});

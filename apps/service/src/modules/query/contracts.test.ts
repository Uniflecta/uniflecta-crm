import { describe, expect, it } from "vitest";
import {
  M10_CONTRACT_VERSION,
  M10FailureCodeSchema,
  M10FilterNodeSchema,
  M10OperationRequestSchema,
  M10OutcomeSchema,
  M10QueryPlanSchema,
  M10ResourceBudgetSchema,
  M10RelationshipReferenceSchema,
  M10SavedViewReferenceSchema,
  M10SegmentDefinitionSchema,
  M10SnapshotSchema,
  M10SegmentMembershipSchema,
  M10ContractInputError,
  createM10Failure,
  decodeM10OperationRequest,
  isM10Outcome,
  validateM10OperationRequest,
  validateM10QueryDefinition,
  validateM10SegmentDefinition,
} from "./contracts.js";

const budget = {
  maxInputBytes: 65_536,
  maxAstNodes: 1_000,
  maxDepth: 32,
  maxParameters: 20,
  maxPageSize: 100,
  maxResultItems: 10_000,
  maxFacets: 8,
  maxFacetBuckets: 100,
  maxSearchTextLength: 256,
  maxSegmentReferences: 50,
  maxSegmentMembers: 5_000,
  maxDiagnostics: 20,
};

const object = { owner: "m04", id: "contact", revision: "r2" };
const schema = { owner: "m05", id: "contact-schema", revision: 3 };
const field = { owner: "m05", id: "email", revision: 3 };
const pins = {
  object,
  schema,
  querySemanticsVersion: M10_CONTRACT_VERSION,
};
const queryDefinition = {
  contractVersion: M10_CONTRACT_VERSION,
  definitionId: "contacts-by-email",
  revision: 1,
  object,
  schema,
  parameters: [{ name: "email", field, required: true, allowNull: false }],
  orderBy: [{ field, direction: "ascending" as const, nulls: "last" as const }],
  pins,
  filter: {
    kind: "predicate" as const,
    field,
    operator: "equal" as const,
    operands: [{ kind: "parameter" as const, name: "email" }],
  },
};

describe("M10 internal domain contract v1", () => {
  it("decodes closed operation requests from unknown without taking tenant authority", () => {
    const request = {
      contractVersion: M10_CONTRACT_VERSION,
      operation: "execute_query",
      definition: queryDefinition,
      bindings: [{ name: "email", value: "person@example.test" }],
      page: { size: 25 },
      count: "exact",
      facets: [],
    };
    expect(decodeM10OperationRequest(request)).toEqual(request);
    expect(validateM10OperationRequest(request, budget)).toBe(true);
    expect(() => decodeM10OperationRequest({ ...request, tenantId: "tenant-from-input" })).toThrow(M10ContractInputError);
    expect(() => decodeM10OperationRequest({ ...request, contractVersion: "m10.domain.v2" })).toThrow(M10ContractInputError);
    expect(() => decodeM10OperationRequest({ ...request, definition: { ...queryDefinition, sql: "select *" } })).toThrow(M10ContractInputError);
    expect(validateM10OperationRequest({ ...request, page: { size: 101 } }, budget)).toBe(false);
  });

  it("distinguishes absent filters, explicit null operands, and missing/null operators", () => {
    const withoutFilter = { ...queryDefinition, filter: undefined };
    delete (withoutFilter as { filter?: unknown }).filter;
    expect(validateM10QueryDefinition(withoutFilter, budget)).toBe(true);
    expect(validateM10QueryDefinition({ ...queryDefinition, filter: null }, budget)).toBe(false);
    expect(validateM10QueryDefinition({
      ...queryDefinition,
      filter: { kind: "predicate", field, operator: "equal", operands: [{ kind: "literal", value: null }] },
    }, budget)).toBe(true);
    expect(validateM10QueryDefinition({
      ...queryDefinition,
      filter: { kind: "predicate", field, operator: "is_missing", operands: [] },
    }, budget)).toBe(true);
    expect(validateM10QueryDefinition({
      ...queryDefinition,
      filter: { kind: "predicate", field, operator: "is_null", operands: [{ kind: "literal", value: null }] },
    }, budget)).toBe(false);
    expect(validateM10QueryDefinition({
      ...queryDefinition,
      filter: { kind: "all", children: [{ kind: "unknown-node", children: [] }] },
    }, budget)).toBe(false);
  });

  it("rejects invalid parameter bindings, duplicate fields, and query complexity over budget", () => {
    const request = {
      contractVersion: M10_CONTRACT_VERSION,
      operation: "execute_query",
      definition: queryDefinition,
      bindings: [{ name: "unknown", value: 1 }],
      page: { size: 25 },
      count: "not_requested",
      facets: [],
    };
    expect(validateM10OperationRequest(request, budget)).toBe(false);
    expect(validateM10QueryDefinition({
      ...queryDefinition,
      parameters: [...queryDefinition.parameters, queryDefinition.parameters[0]],
    }, budget)).toBe(false);
    expect(validateM10QueryDefinition({
      ...queryDefinition,
      filter: { kind: "all", children: [queryDefinition.filter, queryDefinition.filter] },
    }, { ...budget, maxAstNodes: 1 })).toBe(false);
  });

  it("represents logical relationship paths without exposing storage paths", () => {
    const relationship = {
      owner: "m04",
      id: "contact-account",
      revision: 2,
      sourceObject: object,
      targetObject: { owner: "m04", id: "account", revision: 1 },
    };
    const definition = {
      ...queryDefinition,
      filter: { ...queryDefinition.filter, relationshipPath: [relationship] },
    };
    expect(validateM10QueryDefinition(definition, budget)).toBe(true);
    expect(validateM10QueryDefinition({
      ...definition,
      filter: { ...definition.filter, relationshipPath: Array.from({ length: 9 }, () => relationship) },
    }, budget)).toBe(false);
    expect(M10RelationshipReferenceSchema).toBeDefined();
    expect(M10SegmentMembershipSchema).toBeDefined();
  });

  it("validates static/dynamic segment contracts and set-operation cardinality", () => {
    const staticSegment = {
      contractVersion: M10_CONTRACT_VERSION,
      id: "vip-contacts",
      revision: 1,
      object,
      schema,
      membership: { kind: "static", recordIds: ["record-1", "record-2"] },
      composition: { operator: "exclude", segments: [{ id: "base", revision: 1 }, { id: "blocked", revision: 2 }] },
      pins,
    };
    expect(validateM10SegmentDefinition(staticSegment, budget)).toBe(true);
    expect(validateM10SegmentDefinition({
      ...staticSegment,
      composition: { operator: "exclude", segments: [{ id: "base", revision: 1 }, { id: "a", revision: 1 }, { id: "b", revision: 1 }] },
    }, budget)).toBe(false);
    expect(validateM10SegmentDefinition({
      ...staticSegment,
      membership: { kind: "dynamic", filter: queryDefinition.filter },
    }, budget)).toBe(false);
    expect(validateM10SegmentDefinition({
      ...staticSegment,
      membership: { kind: "dynamic", filter: { ...queryDefinition.filter, operands: [{ kind: "literal", value: "vip" }] } },
      composition: undefined,
    }, budget)).toBe(true);
  });

  it("models non-disclosing stable failures and never represents partial results as complete", () => {
    const failure = createM10Failure("not_disclosed");
    expect(isM10Outcome(failure)).toBe(true);
    expect(failure).toMatchObject({ contractVersion: M10_CONTRACT_VERSION, status: "failure", code: "not_disclosed" });
    expect(isM10Outcome({
      contractVersion: M10_CONTRACT_VERSION,
      status: "incomplete",
      code: "evaluation_incomplete",
      diagnostics: [{ code: "M10_EVALUATION_LIMIT", severity: "warning", message: "Evaluation did not complete.", disclosure: "generalized" }],
    })).toBe(true);
    expect(isM10Outcome({
      contractVersion: M10_CONTRACT_VERSION,
      status: "success",
      result: { contractVersion: M10_CONTRACT_VERSION, items: [], facets: [], completeness: "partial" },
    })).toBe(false);
    expect(JSON.stringify(failure)).not.toMatch(/stack|sql|database|secret value/i);
  });

  it("exposes typed schemas for the plan and derived membership artifacts", () => {
    expect(M10ResourceBudgetSchema).toBeDefined();
    expect(M10FilterNodeSchema).toBeDefined();
    expect(M10OperationRequestSchema).toBeDefined();
    expect(M10FailureCodeSchema).toBeDefined();
    expect(M10OutcomeSchema).toBeDefined();
    expect(M10QueryPlanSchema).toBeDefined();
    expect(M10SegmentDefinitionSchema).toBeDefined();
    expect(M10SnapshotSchema).toBeDefined();
    expect(M10SegmentMembershipSchema).toBeDefined();
    expect(M10SavedViewReferenceSchema).toBeDefined();
    expect(decodeM10OperationRequest({
      contractVersion: M10_CONTRACT_VERSION,
      operation: "search",
      text: "sample",
      mode: "prefix",
      page: { size: 20 },
      count: "not_requested",
    })).toMatchObject({ operation: "search", mode: "prefix" });
  });
});
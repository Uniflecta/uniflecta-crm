import { describe, expect, it, vi } from "vitest";
import type { M08DependencyNode, M08DependencyAnalysisPorts } from "./dependency-analyzer.js";
import { analyzeM08Dependencies } from "./dependency-analyzer.js";
import type { M08RevisionReference, M08ResourceBudget } from "./contracts.js";

const limits: M08ResourceBudget = {
  maxSourceLength: 4_096,
  maxTokens: 512,
  maxDepth: 64,
  maxReferences: 32,
  maxOperations: 10_000,
  maxCollectionItems: 128,
  maxOutputBytes: 16_384,
  maxDiagnostics: 8,
  maxBatchCases: 20,
};

const reference = (owner: string, id: string, revision = "1"): M08RevisionReference => ({ owner, id, revision });
const root = reference("m08", "expr-a");

function node(
  owner: string,
  id: string,
  kind: M08DependencyNode["kind"],
  dependencies: M08DependencyNode["dependencies"] = [],
  revision = "1",
  lifecycle: M08DependencyNode["lifecycle"] = "active",
): M08DependencyNode {
  return { reference: reference(owner, id, revision), kind, lifecycle, dependencies };
}

function dependency(
  owner: string,
  id: string,
  kind: M08DependencyNode["dependencies"][number]["kind"],
  targetRevision: string | null = "1",
  resolution: M08DependencyNode["dependencies"][number]["resolution"] = "resolved",
) {
  return {
    kind,
    target: { owner, id, ...(targetRevision === null ? {} : { revision: targetRevision }) },
    resolution,
  } as M08DependencyNode["dependencies"][number];
}

function ports(nodes: readonly unknown[], overrides: Partial<M08DependencyAnalysisPorts> = {}): M08DependencyAnalysisPorts {
  return {
    authorizeRoots: async () => "authorized",
    loadAuthorizedGraph: async () => ({ status: "available", completeness: "complete", nodes }),
    ...overrides,
  };
}

async function analyze(nodes: readonly unknown[], overrides: Partial<M08DependencyAnalysisPorts> = {}, options: {
  readonly roots?: readonly M08RevisionReference[];
  readonly budget?: M08ResourceBudget;
  readonly ports?: Partial<M08DependencyAnalysisPorts>;
} = {}) {
  return analyzeM08Dependencies({
    roots: options.roots ?? [root],
    limits: options.budget ?? limits,
    ports: ports(nodes, { ...overrides, ...options.ports }),
  });
}

describe("M08-07 bounded dependency analysis", () => {
  it("reports stable direct/transitive dependencies and downstream impacts", async () => {
    const rule = reference("m08", "rule-1");
    const table = reference("m08", "table-1");
    const result = await analyze([
      node("m08", "expr-a", "expression", [dependency("m08", "expr-b", "expression_reference")]),
      node("m08", "expr-b", "expression", [dependency("m05", "score", "calculated_field_reference")]),
      node("m05", "score", "calculated_field"),
      node("m08", "rule-1", "rule", [dependency("m08", "expr-a", "expression_reference")]),
      node("m08", "table-1", "decision_table", [dependency("m08", "rule-1", "rule_reference")]),
      node("m16", "function-round", "function"),
    ]);

    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.result.dependencies[0]).toEqual({
      root,
      items: [
        { reference: reference("m05", "score"), relation: "transitive" },
        { reference: reference("m08", "expr-b"), relation: "direct" },
      ],
    });
    expect(result.result.impacts[0]).toEqual({
      root,
      consumers: [
        { reference: rule, relation: "direct" },
        { reference: table, relation: "transitive" },
      ],
    });
    expect(result.result.graphNodeCount).toBe(6);
    expect(result.result.graphEdgeCount).toBe(4);
  });

  it("detects multi-node and self cycles deterministically", async () => {
    const result = await analyze([
      node("m08", "expr-a", "expression", [dependency("m08", "expr-b", "expression_reference")]),
      node("m08", "expr-b", "expression", [dependency("m08", "expr-c", "expression_reference")]),
      node("m08", "expr-c", "expression", [
        dependency("m08", "expr-a", "expression_reference"),
        dependency("m08", "expr-c", "expression_reference"),
      ]),
    ]);
    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.result.cycles).toEqual([
      [reference("m08", "expr-a"), reference("m08", "expr-b"), reference("m08", "expr-c")],
    ]);
  });

  it("reports missing, deprecated, and mismatched pinned revisions without hiding complete findings", async () => {
    const result = await analyze([
      node("m08", "expr-a", "expression", [
        dependency("m08", "gone", "expression_reference", "4"),
        dependency("m08", "old", "function_version", "2"),
        dependency("m05", "score", "field_dependency", "7"),
      ]),
      node("m08", "old", "function", [], "2", "deprecated"),
      node("m05", "score", "field", [], "8"),
    ]);
    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.result.unresolved).toEqual([
      { source: root, target: { owner: "m05", id: "score", revision: "7" }, kind: "field_dependency", reason: "invalid_revision" },
      { source: root, target: { owner: "m08", id: "gone", revision: "4" }, kind: "expression_reference", reason: "missing" },
      { source: root, target: { owner: "m08", id: "old", revision: "2" }, kind: "function_version", reason: "deprecated" },
    ]);
  });

  it("uses owner-provided unresolved states and catches a changed dependency pin", async () => {
    const result = await analyze([
      node("m08", "expr-a", "expression", [
        dependency("m08", "expr-b", "expression_reference", "1"),
        dependency("m04", "account-link", "relationship_dependency", null, "unavailable"),
      ]),
      node("m08", "expr-b", "expression", [], "2"),
    ]);
    expect(result.status).toBe("success");
    if (result.status !== "success") return;
    expect(result.result.unresolved).toEqual([
      { source: root, target: { owner: "m04", id: "account-link" }, kind: "relationship_dependency", reason: "unavailable" },
      { source: root, target: { owner: "m08", id: "expr-b", revision: "1" }, kind: "expression_reference", reason: "invalid_revision" },
    ]);
  });

  it("returns incomplete rather than success for graph truncation and exhausted limits", async () => {
    const nodes = [node("m08", "expr-a", "expression", [dependency("m08", "expr-b", "expression_reference")]), node("m08", "expr-b", "expression")];
    const truncated = await analyze(nodes, {}, {
      ports: { loadAuthorizedGraph: async () => ({ status: "available", completeness: "partial", nodes }) },
    });
    expect(truncated).toMatchObject({ status: "incomplete", code: "incomplete_analysis" });

    const nodeLimit = await analyze(nodes, {}, { budget: { ...limits, maxReferences: 1 } });
    expect(nodeLimit).toMatchObject({ status: "incomplete", code: "incomplete_analysis" });

    const operationLimit = await analyze(nodes, {}, { budget: { ...limits, maxOperations: 1 } });
    expect(operationLimit).toMatchObject({ status: "incomplete", code: "incomplete_analysis" });

    const outputLimit = await analyze(nodes, {}, { budget: { ...limits, maxOutputBytes: 1 } });
    expect(outputLimit).toMatchObject({ status: "incomplete", code: "incomplete_analysis" });
  });

  it("authorizes before loading and returns a non-disclosing denial", async () => {
    const loadAuthorizedGraph = vi.fn(async () => ({ status: "available" as const, completeness: "complete" as const, nodes: [] }));
    const result = await analyze([], {
      authorizeRoots: async () => "denied",
      loadAuthorizedGraph,
    });
    expect(result).toMatchObject({ status: "failure", code: "access_denied", diagnostics: [{ disclosure: "omitted" }] });
    expect(loadAuthorizedGraph).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("expr-a");
  });

  it("fails closed on malformed graph records and unavailable owner metadata", async () => {
    expect(await analyze([{ privateRow: "not a domain node" }])).toMatchObject({ status: "failure", code: "dependency_failure" });
    expect(await analyze([], { loadAuthorizedGraph: async () => ({ status: "unavailable" }) }))
      .toMatchObject({ status: "failure", code: "dependency_failure", diagnostics: [{ disclosure: "omitted" }] });
  });
});

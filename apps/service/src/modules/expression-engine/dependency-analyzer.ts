import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import {
  M08_CONTRACT_VERSION,
  M08ResourceBudgetSchema,
  M08RevisionReferenceSchema,
  createM08Failure,
  createM08IncompleteAnalysis,
  type M08Diagnostic,
  type M08Outcome,
  type M08ResourceBudget,
  type M08RevisionReference,
} from "./contracts.js";

const identifier = Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$" });
const revision = Type.String({ minLength: 1, maxLength: 128 });
const noAdditionalProperties = { additionalProperties: false } as const;

export const M08DependencyNodeKindSchema = Type.Union([
  Type.Literal("expression"),
  Type.Literal("calculated_field"),
  Type.Literal("rule"),
  Type.Literal("decision_table"),
  Type.Literal("function"),
  Type.Literal("schema"),
  Type.Literal("object"),
  Type.Literal("field"),
  Type.Literal("relationship"),
]);
export type M08DependencyNodeKind = Static<typeof M08DependencyNodeKindSchema>;

export const M08DependencyKindSchema = Type.Union([
  Type.Literal("expression_reference"),
  Type.Literal("calculated_field_reference"),
  Type.Literal("rule_reference"),
  Type.Literal("decision_table_reference"),
  Type.Literal("function_version"),
  Type.Literal("schema_dependency"),
  Type.Literal("object_dependency"),
  Type.Literal("field_dependency"),
  Type.Literal("relationship_dependency"),
]);
export type M08DependencyKind = Static<typeof M08DependencyKindSchema>;

const targetReference = Type.Object(
  { owner: identifier, id: identifier, revision: Type.Optional(revision) },
  noAdditionalProperties,
);
const resolvedDependencySchema = Type.Object(
  {
    kind: M08DependencyKindSchema,
    target: Type.Object({ owner: identifier, id: identifier, revision }, noAdditionalProperties),
    resolution: Type.Literal("resolved"),
  },
  noAdditionalProperties,
);
const unresolvedDependencySchema = Type.Object(
  {
    kind: M08DependencyKindSchema,
    target: targetReference,
    resolution: Type.Union([
      Type.Literal("missing"),
      Type.Literal("deprecated"),
      Type.Literal("invalid_revision"),
      Type.Literal("unavailable"),
    ]),
  },
  noAdditionalProperties,
);
export const M08DependencyDeclarationSchema = Type.Union([
  resolvedDependencySchema,
  unresolvedDependencySchema,
]);
export type M08DependencyDeclaration = Static<typeof M08DependencyDeclarationSchema>;

export const M08DependencyNodeSchema = Type.Object(
  {
    reference: M08RevisionReferenceSchema,
    kind: M08DependencyNodeKindSchema,
    lifecycle: Type.Union([Type.Literal("active"), Type.Literal("deprecated")]),
    dependencies: Type.Array(M08DependencyDeclarationSchema, { maxItems: 10_000 }),
  },
  noAdditionalProperties,
);
export type M08DependencyNode = Static<typeof M08DependencyNodeSchema>;

const analysisInputSchema = Type.Object(
  {
    roots: Type.Array(M08RevisionReferenceSchema, { minItems: 1, maxItems: 1_000 }),
    limits: M08ResourceBudgetSchema,
  },
  noAdditionalProperties,
);

export interface M08DependencyImpact {
  readonly reference: M08RevisionReference;
  readonly relation: "direct" | "transitive";
}

const impactSchema = Type.Object(
  { reference: M08RevisionReferenceSchema, relation: Type.Union([Type.Literal("direct"), Type.Literal("transitive")]) },
  noAdditionalProperties,
);
const findingSchema = Type.Object(
  {
    source: M08RevisionReferenceSchema,
    target: targetReference,
    kind: M08DependencyKindSchema,
    reason: Type.Union([
      Type.Literal("missing"),
      Type.Literal("deprecated"),
      Type.Literal("invalid_revision"),
      Type.Literal("unavailable"),
    ]),
  },
  noAdditionalProperties,
);
export const M08DependencyAnalysisSchema = Type.Object(
  {
    roots: Type.Array(M08RevisionReferenceSchema, { minItems: 1, maxItems: 1_000 }),
    dependencies: Type.Array(Type.Object({
      root: M08RevisionReferenceSchema,
      items: Type.Array(impactSchema, { maxItems: 1_000 }),
    }, noAdditionalProperties), { maxItems: 1_000 }),
    impacts: Type.Array(Type.Object({
      root: M08RevisionReferenceSchema,
      consumers: Type.Array(impactSchema, { maxItems: 1_000 }),
    }, noAdditionalProperties), { maxItems: 1_000 }),
    cycles: Type.Array(Type.Array(M08RevisionReferenceSchema, { minItems: 1, maxItems: 1_000 }), { maxItems: 1_000 }),
    unresolved: Type.Array(findingSchema, { maxItems: 1_000_000 }),
    graphNodeCount: Type.Integer({ minimum: 0, maximum: 1_000 }),
    graphEdgeCount: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
  },
  noAdditionalProperties,
);
export type M08DependencyAnalysis = Static<typeof M08DependencyAnalysisSchema>;
export type M08DependencyFinding = Static<typeof findingSchema>;

export type M08DependencyAnalysisResult = M08Outcome<M08DependencyAnalysis>;

export type M08DependencyAuthorization = "authorized" | "denied" | "dependency_failure";

/**
 * Owner adapters must authorize the roots before lookup, then return only the graph
 * projection the caller may inspect. `complete` means the snapshot covers both the
 * reachable dependency closure and the permitted downstream-impact scope for all roots.
 */
export interface M08DependencyAnalysisPorts {
  authorizeRoots(input: { readonly roots: readonly M08RevisionReference[] }): Promise<M08DependencyAuthorization>;
  loadAuthorizedGraph(input: {
    readonly roots: readonly M08RevisionReference[];
    readonly limits: M08ResourceBudget;
  }): Promise<
    | { readonly status: "available"; readonly completeness: "complete" | "partial"; readonly nodes: readonly unknown[] }
    | { readonly status: "unavailable" }
  >;
}

export interface M08DependencyAnalysisInput {
  readonly roots: readonly M08RevisionReference[];
  readonly limits: M08ResourceBudget;
  readonly ports: M08DependencyAnalysisPorts;
}

const zeroSpan = { start: 0, end: 0 } as const;

/** Analyze an authorized, owner-provided dependency snapshot without persistence access. */
export async function analyzeM08Dependencies(input: unknown): Promise<M08DependencyAnalysisResult> {
  if (!isInput(input)) return invalidInput();
  const analysisInput = input as M08DependencyAnalysisInput;
  const roots = analysisInput.roots;
  const limits = analysisInput.limits;
  const ports = analysisInput.ports;

  try {
    const authorization = await ports.authorizeRoots({ roots });
    if (authorization === "denied") {
      return createM08Failure("access_denied", { diagnostics: [diagnostic("M08_DEPENDENCY_ANALYSIS_UNAVAILABLE", "omitted")] });
    }
    if (authorization !== "authorized") {
      return createM08Failure("dependency_failure", { diagnostics: [diagnostic("M08_DEPENDENCY_AUTHORIZATION_UNAVAILABLE", "omitted")] });
    }

    const snapshot = await ports.loadAuthorizedGraph({ roots, limits });
    if (snapshot.status !== "available") {
      return createM08Failure("dependency_failure", { diagnostics: [diagnostic("M08_DEPENDENCY_GRAPH_UNAVAILABLE", "omitted")] });
    }
    if (snapshot.completeness !== "complete") {
      return incomplete("M08_DEPENDENCY_GRAPH_TRUNCATED");
    }
    if (!Array.isArray(snapshot.nodes) || snapshot.nodes.length > limits.maxReferences) {
      return incomplete("M08_DEPENDENCY_NODE_LIMIT_EXCEEDED");
    }

    const nodes = new Map<string, M08DependencyNode>();
    const nodesByIdentity = new Map<string, M08DependencyNode[]>();
    let inputEdgeCount = 0;
    for (const candidate of snapshot.nodes) {
      if (!isRecord(candidate) || !Array.isArray(candidate.dependencies)) return invalidGraph();
      inputEdgeCount += candidate.dependencies.length;
      if (inputEdgeCount > limits.maxOperations) return incomplete("M08_DEPENDENCY_EDGE_LIMIT_EXCEEDED");
      if (!Value.Check(M08DependencyNodeSchema, candidate)) return invalidGraph();
      const node = candidate as M08DependencyNode;
      const key = referenceKey(node.reference);
      if (nodes.has(key)) return invalidGraph();
      nodes.set(key, node);
      const identity = identityKey(node.reference);
      const versions = nodesByIdentity.get(identity) ?? [];
      versions.push(node);
      nodesByIdentity.set(identity, versions);
    }
    for (const versions of nodesByIdentity.values()) versions.sort((left, right) => compareReferences(left.reference, right.reference));

    const rootKeys = roots.map(referenceKey);
    if (rootKeys.some((key) => !nodes.has(key))) return incomplete("M08_DEPENDENCY_ROOT_UNAVAILABLE");

    const budget = new AnalysisBudget(limits);
    const adjacency = new Map<string, string[]>();
    const unresolved: M08DependencyFinding[] = [];
    for (const node of [...nodes.values()].sort((left, right) => compareReferences(left.reference, right.reference))) {
      const sourceKey = referenceKey(node.reference);
      const targets: string[] = [];
      for (const dependency of node.dependencies) {
        budget.chargeOperation();
        const finding = resolveDependency(node, dependency, nodes, nodesByIdentity);
        if (finding !== undefined) {
          unresolved.push(finding);
          budget.chargeOutput(finding);
        } else {
          targets.push(referenceKey(dependency.target as M08RevisionReference));
        }
      }
      targets.sort();
      adjacency.set(sourceKey, targets);
    }

    const reachable = new Set<string>();
    for (const rootKey of rootKeys) collectReachable(rootKey, adjacency, reachable, budget);

    budget.chargeOutput(roots);
    const dependencyGroups: M08DependencyAnalysis["dependencies"][number][] = [];
    const impacts: M08DependencyAnalysis["impacts"][number][] = [];
    for (let index = 0; index < roots.length; index += 1) {
      const dependencyGroup = {
        root: roots[index]!,
        items: walk(rootKeys[index]!, adjacency, nodes, budget, rootKeys[index]!),
      };
      budget.chargeOutput(dependencyGroup);
      dependencyGroups.push(dependencyGroup);

      const impactGroup = {
        root: roots[index]!,
        consumers: collectImpacts(rootKeys[index]!, nodes, adjacency, budget),
      };
      budget.chargeOutput(impactGroup);
      impacts.push(impactGroup);
    }
    const cycles = findCycles(reachable, adjacency, nodes, budget);
    budget.chargeOutput(cycles);

    const result: M08DependencyAnalysis = {
      roots: roots.map((root) => ({ ...root })),
      dependencies: dependencyGroups,
      impacts,
      cycles,
      unresolved: unresolved.sort(compareFindings),
      graphNodeCount: nodes.size,
      graphEdgeCount: inputEdgeCount,
    };
    if (!Value.Check(M08DependencyAnalysisSchema, result)) return invalidGraph();

    return {
      contractVersion: M08_CONTRACT_VERSION,
      status: "success",
      diagnostics: [],
      result,
      revisionPins: {},
    };
  } catch (error) {
    if (error instanceof AnalysisLimit) return incomplete(error.diagnosticCode);
    return createM08Failure("dependency_failure", { diagnostics: [diagnostic("M08_DEPENDENCY_ANALYSIS_UNAVAILABLE", "omitted")] });
  }
}

class AnalysisLimit extends Error {
  constructor(readonly diagnosticCode: string) {
    super("Analysis budget exceeded.");
  }
}

class AnalysisBudget {
  private operations = 0;
  private outputBytes = 0;
  private readonly encoder = new TextEncoder();

  constructor(private readonly limits: M08ResourceBudget) {}

  chargeOperation(): void {
    this.operations += 1;
    if (this.operations > this.limits.maxOperations) throw new AnalysisLimit("M08_DEPENDENCY_OPERATION_LIMIT_EXCEEDED");
  }

  chargeOutput(value: unknown): void {
    this.outputBytes += this.encoder.encode(JSON.stringify(value)).byteLength;
    if (this.outputBytes > this.limits.maxOutputBytes) throw new AnalysisLimit("M08_DEPENDENCY_OUTPUT_LIMIT_EXCEEDED");
  }
}

function collectReachable(
  start: string,
  adjacency: ReadonlyMap<string, readonly string[]>,
  reachable: Set<string>,
  budget: AnalysisBudget,
): void {
  const pending = [start];
  while (pending.length > 0) {
    budget.chargeOperation();
    const key = pending.pop()!;
    if (reachable.has(key)) continue;
    reachable.add(key);
    for (const target of adjacency.get(key) ?? []) {
      budget.chargeOperation();
      if (!reachable.has(target)) pending.push(target);
    }
  }
}

function walk(
  start: string,
  adjacency: ReadonlyMap<string, readonly string[]>,
  nodes: ReadonlyMap<string, M08DependencyNode>,
  budget: AnalysisBudget,
  rootKey: string,
): M08DependencyImpact[] {
  const distance = new Map<string, number>();
  const queue = [start];
  distance.set(start, 0);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    budget.chargeOperation();
    const source = queue[cursor]!;
    const nextDistance = distance.get(source)! + 1;
    for (const target of adjacency.get(source) ?? []) {
      budget.chargeOperation();
      if (!distance.has(target)) {
        distance.set(target, nextDistance);
        queue.push(target);
      }
    }
  }
  return [...distance.entries()]
    .filter(([key, depth]) => key !== rootKey && depth > 0)
    .map(([key, depth]) => ({ reference: nodes.get(key)!.reference, relation: depth === 1 ? "direct" as const : "transitive" as const }))
    .sort((left, right) => compareReferences(left.reference, right.reference));
}

function collectImpacts(
  rootKey: string,
  nodes: ReadonlyMap<string, M08DependencyNode>,
  adjacency: ReadonlyMap<string, readonly string[]>,
  budget: AnalysisBudget,
): M08DependencyImpact[] {
  const reverse = new Map<string, string[]>();
  for (const [source, targets] of adjacency) {
    for (const target of targets) {
      budget.chargeOperation();
      const consumers = reverse.get(target) ?? [];
      consumers.push(source);
      reverse.set(target, consumers);
    }
  }
  for (const consumers of reverse.values()) consumers.sort();

  const distances = new Map<string, number>();
  const queue = [rootKey];
  distances.set(rootKey, 0);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    budget.chargeOperation();
    const target = queue[cursor]!;
    const nextDistance = distances.get(target)! + 1;
    for (const consumer of reverse.get(target) ?? []) {
      budget.chargeOperation();
      if (!distances.has(consumer)) {
        distances.set(consumer, nextDistance);
        queue.push(consumer);
      }
    }
  }
  return [...distances.entries()]
    .filter(([key, depth]) => key !== rootKey && depth > 0)
    .map(([key, depth]) => ({ reference: nodes.get(key)!.reference, relation: depth === 1 ? "direct" as const : "transitive" as const }))
    .sort((left, right) => compareReferences(left.reference, right.reference));
}

function findCycles(
  reachable: ReadonlySet<string>,
  adjacency: ReadonlyMap<string, readonly string[]>,
  nodes: ReadonlyMap<string, M08DependencyNode>,
  budget: AnalysisBudget,
): M08RevisionReference[][] {
  let nextIndex = 0;
  const indexes = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: M08RevisionReference[][] = [];

  const visit = (key: string): void => {
    budget.chargeOperation();
    indexes.set(key, nextIndex);
    lowLinks.set(key, nextIndex);
    nextIndex += 1;
    stack.push(key);
    onStack.add(key);

    for (const target of adjacency.get(key) ?? []) {
      budget.chargeOperation();
      if (!reachable.has(target)) continue;
      if (!indexes.has(target)) {
        visit(target);
        lowLinks.set(key, Math.min(lowLinks.get(key)!, lowLinks.get(target)!));
      } else if (onStack.has(target)) {
        lowLinks.set(key, Math.min(lowLinks.get(key)!, indexes.get(target)!));
      }
    }

    if (lowLinks.get(key) !== indexes.get(key)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
    } while (member !== key);

    const selfCycle = component.length === 1 && (adjacency.get(key) ?? []).includes(key);
    if (component.length > 1 || selfCycle) {
      components.push(component.map((nodeKey) => nodes.get(nodeKey)!.reference).sort(compareReferences));
    }
  };

  for (const key of [...reachable].sort()) {
    if (!indexes.has(key)) visit(key);
  }
  return components.sort((left, right) => compareReferences(left[0]!, right[0]!));
}

function resolveDependency(
  source: M08DependencyNode,
  dependency: M08DependencyDeclaration,
  nodes: ReadonlyMap<string, M08DependencyNode>,
  nodesByIdentity: ReadonlyMap<string, readonly M08DependencyNode[]>,
): M08DependencyFinding | undefined {
  if (dependency.resolution !== "resolved") {
    return finding(source, dependency, dependency.resolution);
  }
  const target = dependency.target as M08RevisionReference;
  const targetNode = nodes.get(referenceKey(target));
  if (targetNode === undefined) {
    const candidates = nodesByIdentity.get(identityKey(target)) ?? [];
    return finding(source, dependency, candidates.length > 0 ? "invalid_revision" : "missing");
  }
  if (targetNode.lifecycle === "deprecated") return finding(source, dependency, "deprecated");
  return undefined;
}

function finding(
  source: M08DependencyNode,
  dependency: M08DependencyDeclaration,
  reason: M08DependencyFinding["reason"],
): M08DependencyFinding {
  const target = dependency.target;
  return {
    source: source.reference,
    target: { owner: target.owner, id: target.id, ...(target.revision === undefined ? {} : { revision: target.revision }) },
    kind: dependency.kind,
    reason,
  };
}

function compareFindings(left: M08DependencyFinding, right: M08DependencyFinding): number {
  return compareReferences(left.source, right.source) ||
    compareStrings(left.target.owner, right.target.owner) ||
    compareStrings(left.target.id, right.target.id) ||
    compareStrings(left.target.revision ?? "", right.target.revision ?? "") ||
    compareStrings(left.kind, right.kind) ||
    compareStrings(left.reason, right.reason);
}

function compareReferences(left: M08RevisionReference, right: M08RevisionReference): number {
  return compareStrings(referenceKey(left), referenceKey(right));
}

function referenceKey(reference: M08RevisionReference): string {
  return JSON.stringify([reference.owner, reference.id, reference.revision]);
}

function identityKey(reference: Pick<M08RevisionReference, "owner" | "id">): string {
  return JSON.stringify([reference.owner, reference.id]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isInput(input: unknown): input is M08DependencyAnalysisInput {
  if (!isRecord(input) || !hasOnlyKeys(input, ["roots", "limits", "ports"])) return false;
  if (!Array.isArray(input.roots) || !Value.Check(M08ResourceBudgetSchema, input.limits)) return false;
  if (input.roots.length < 1 || input.roots.length > 1_000 || input.roots.length > input.limits.maxReferences) return false;
  if (!input.roots.every((root) => Value.Check(M08RevisionReferenceSchema, root))) return false;
  if (!Value.Check(analysisInputSchema, { roots: input.roots, limits: input.limits })) return false;
  return isPorts(input.ports);
}

function isPorts(value: unknown): value is M08DependencyAnalysisPorts {
  if (!isRecord(value) || !hasOnlyKeys(value, ["authorizeRoots", "loadAuthorizedGraph"])) return false;
  return typeof value.authorizeRoots === "function" && typeof value.loadAuthorizedGraph === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function invalidInput(): M08DependencyAnalysisResult {
  return createM08Failure("type_error", { diagnostics: [diagnostic("M08_INVALID_DEPENDENCY_ANALYSIS_INPUT")] });
}

function invalidGraph(): M08DependencyAnalysisResult {
  return createM08Failure("dependency_failure", { diagnostics: [diagnostic("M08_INVALID_DEPENDENCY_GRAPH", "omitted")] });
}

function incomplete(code: string): M08DependencyAnalysisResult {
  return createM08IncompleteAnalysis([diagnostic(code, "generalized")]);
}

function diagnostic(code: string, disclosure: M08Diagnostic["disclosure"] = "safe"): M08Diagnostic {
  return {
    code,
    severity: "warning",
    message: "Dependency analysis could not be completed for the full authorized graph.",
    span: zeroSpan,
    disclosure,
  };
}


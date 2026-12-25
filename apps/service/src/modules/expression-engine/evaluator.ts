import { Value } from "typebox/value";
import {
  M08ExpressionValueSchema,
  M08FieldReferenceSchema,
  isM08ExpressionType,
  isM08FunctionSignature,
  validateM08ContextDefinition,
  validateM08ContextProjection,
  type M08ContextDefinition,
  type M08ContextProjection,
  type M08ExpressionType,
  type M08ExpressionValue,
  type M08FunctionSignature,
} from "./context-contracts.js";
import {
  M08_CONTRACT_VERSION,
  M08RevisionPinsSchema,
  M08ResourceBudgetSchema,
  type M08Diagnostic,
  type M08ResourceBudget,
  type M08RevisionPins,
  type M08SourceSpan,
} from "./contracts.js";
import { M08_AST_VERSION } from "./parser.js";
import {
  M08_TYPED_AST_VERSION,
  type M08TypedExpressionNode,
  type M08TypedExpressionPlan,
} from "./type-checker.js";

export const M08_EVALUATOR_VERSION = "m08.evaluator.v1" as const;

/** Stable, non-disclosing error codes available to trusted built-in functions. */
export type M08FunctionEvaluationErrorCode = "M08_CONVERSION_FAILED" | "M08_NUMERIC_OVERFLOW";

export class M08FunctionEvaluationError extends Error {
  constructor(readonly code: M08FunctionEvaluationErrorCode) {
    super(code);
    this.name = "M08FunctionEvaluationError";
  }
}

/**
 * A function implementation is trusted, compiled-in service code selected from an
 * immutable function-registry snapshot. Caller input, persisted definitions, and
 * extension-provided code must never populate this registry.
 */
export interface M08FunctionImplementation {
  readonly signature: M08FunctionSignature;
  evaluate(
    args: readonly M08ExpressionValue[],
    budget: { readonly chargeOperations: (count?: number) => void },
  ): unknown;
}

export interface M08FunctionRegistrySnapshot {
  readonly revision: string;
  readonly implementations: readonly M08FunctionImplementation[];
}

export interface M08EvaluationInput {
  readonly plan: unknown;
  readonly contextDefinition: unknown;
  readonly context: unknown;
  readonly limits: unknown;
  readonly revisionPins?: unknown;
}

export type M08EvaluationResult =
  | {
      readonly contractVersion: typeof M08_CONTRACT_VERSION;
      readonly status: "success";
      readonly result: M08ExpressionValue;
      readonly diagnostics: readonly M08Diagnostic[];
      readonly revisionPins: M08RevisionPins;
    }
  | {
      readonly contractVersion: typeof M08_CONTRACT_VERSION;
      readonly status: "failure";
      readonly code: "evaluation_failure" | "limit_exceeded" | "invalid_revision" | "access_denied" | "dependency_failure";
      readonly diagnostics: readonly M08Diagnostic[];
      readonly retryable: boolean;
    };

type InternalValue = M08ExpressionValue | { readonly kind: "missing" } | { readonly kind: "unknown" };

class EvaluationFault {
  constructor(
    readonly category: "evaluation_failure" | "limit_exceeded" | "invalid_revision" | "access_denied" | "dependency_failure",
    readonly code: string,
    readonly span: M08SourceSpan,
    readonly disclosure: M08Diagnostic["disclosure"] = "safe",
  ) {}
}

/** Evaluate only a validated typed plan over an explicit owner-projected snapshot. */
export function evaluateM08Expression(input: unknown, registry?: M08FunctionRegistrySnapshot): M08EvaluationResult {
  let safe: unknown;
  try {
    safe = copyEvaluationData(input);
  } catch {
    return failure("evaluation_failure", "M08_INVALID_EVALUATION_INPUT", zeroSpan);
  }
  if (!isRecord(safe) || !exactKeys(safe, ["plan", "contextDefinition", "context", "limits"], ["functionRegistry", "revisionPins"])) {
    return failure("evaluation_failure", "M08_INVALID_EVALUATION_INPUT", zeroSpan);
  }
  if (!Value.Check(M08ResourceBudgetSchema, safe.limits)) {
    return failure("evaluation_failure", "M08_INVALID_EVALUATION_INPUT", zeroSpan);
  }
  const limits = safe.limits as M08ResourceBudget;
  if (!isPlan(safe.plan, { ...limits, maxDepth: 128, maxTokens: 10_000, maxReferences: 1_000, maxCollectionItems: 10_000 }) || !validateM08ContextDefinition(safe.contextDefinition) ||
      !validateM08ContextProjection(safe.context, safe.contextDefinition)) {
    return failure("evaluation_failure", "M08_INVALID_EVALUATION_INPUT", zeroSpan, limits.maxDiagnostics);
  }

  const plan = safe.plan as M08TypedExpressionPlan;
  const planMetrics = measurePlan(plan.root);
  if (planMetrics.depth > limits.maxDepth || planMetrics.nodes > limits.maxTokens ||
      plan.referenceCount > limits.maxReferences || planMetrics.maxCollectionItems > limits.maxCollectionItems) {
    return failure("limit_exceeded", "M08_EVALUATION_PLAN_LIMIT_EXCEEDED", plan.root.span, limits.maxDiagnostics);
  }
  const definition = safe.contextDefinition as M08ContextDefinition;
  const context = safe.context as M08ContextProjection;
  if (!validPins(plan.pins) || context.schemaVersion !== plan.pins.schemaRevision ||
      context.projectionVersion !== plan.pins.contextRevision) {
    return failure("invalid_revision", "M08_EVALUATION_REVISION_MISMATCH", plan.root.span, limits.maxDiagnostics);
  }
  if (safe.revisionPins !== undefined && !sameRevisionPins(safe.revisionPins, plan.pins)) {
    return failure("invalid_revision", "M08_EVALUATION_REVISION_MISMATCH", plan.root.span, limits.maxDiagnostics);
  }

  if (plan.functionCount > 0) {
    if (!registry || registry.revision !== plan.pins.functionRegistryRevision || !isRegistrySnapshot(registry)) {
      return failure("dependency_failure", "M08_FUNCTION_REGISTRY_UNAVAILABLE", plan.root.span, limits.maxDiagnostics, "omitted");
    }
  } else if (registry && (!isRegistrySnapshot(registry) || registry.revision !== plan.pins.functionRegistryRevision)) {
    return failure("invalid_revision", "M08_FUNCTION_REGISTRY_REVISION_MISMATCH", plan.root.span, limits.maxDiagnostics);
  }

  try {
    const interpreter = new Interpreter(plan, definition, context, limits, registry);
    const result = interpreter.evaluate(plan.root);
    if (result.kind === "missing" || result.kind === "unknown") {
      throw new EvaluationFault("evaluation_failure", "M08_RESULT_NOT_SERIALIZABLE", plan.root.span);
    }
    if (!runtimeNodeValueMatchesType(result, plan.result.type, plan.result.nullable)) {
      throw new EvaluationFault("evaluation_failure", "M08_TYPED_RESULT_MISMATCH", plan.root.span);
    }
    interpreter.checkOutput(result, plan.root.span);
    const revisionPins: M08RevisionPins = {
      schema: { owner: "m05", id: "schema", revision: plan.pins.schemaRevision },
      context: { owner: "m08", id: "context", revision: plan.pins.contextRevision },
      functionRegistry: { owner: "m08", id: "functions", revision: plan.pins.functionRegistryRevision },
      evaluatorVersion: M08_EVALUATOR_VERSION,
      ...(safe.revisionPins && isRecord(safe.revisionPins) ? copyRevisionPinExtras(safe.revisionPins) : {}),
    };
    return { contractVersion: M08_CONTRACT_VERSION, status: "success", result, diagnostics: [], revisionPins };
  } catch (error) {
    if (error instanceof EvaluationFault) {
      return failure(error.category, error.code, error.span, limits.maxDiagnostics, error.disclosure);
    }
    return failure("evaluation_failure", "M08_EVALUATION_FAILED", plan.root.span, limits.maxDiagnostics, "omitted");
  }
}

class Interpreter {
  private operations = 0;
  private readonly roots: Map<string, Map<string, M08ExpressionValue>>;
  private readonly functionMap = new Map<string, M08FunctionImplementation>();

  constructor(
    private readonly plan: M08TypedExpressionPlan,
    private readonly definition: M08ContextDefinition,
    private readonly context: M08ContextProjection,
    private readonly limits: M08ResourceBudget,
    private readonly registry?: M08FunctionRegistrySnapshot,
  ) {
    this.roots = new Map(contextRoots(context));
    for (const implementation of registry?.implementations ?? []) {
      const signature = deepFreezeData(copyPlainData(implementation.signature, 0, { count: 0, bytes: 0, seen: new WeakSet<object>() })) as M08FunctionSignature;
      this.functionMap.set(functionKey(signature.id, signature.version), Object.freeze({ signature, evaluate: implementation.evaluate }));
    }
  }

  evaluate(node: M08TypedExpressionNode, depth = 1): InternalValue {
    this.charge(node.span);
    if (depth > this.limits.maxDepth) throw new EvaluationFault("limit_exceeded", "M08_EVALUATION_DEPTH_LIMIT_EXCEEDED", node.span);
    switch (node.kind) {
      case "boolean_literal": return { kind: "boolean", value: node.value };
      case "null_literal": return { kind: "null" };
      case "number_literal": return numericLiteral(node.raw, node.span);
      case "string_literal": {
        const value = { kind: "string" as const, value: node.value };
        this.checkOutput(value, node.span);
        return value;
      }
      case "reference": return this.resolve(node);
      case "array_literal": {
        if (node.items.length > this.limits.maxCollectionItems) throw new EvaluationFault("limit_exceeded", "M08_EVALUATION_COLLECTION_LIMIT_EXCEEDED", node.span);
        const items = node.items.map((item) => this.requireValue(this.evaluate(item, depth + 1), item.span));
        if (items.some((item) => item.kind === "array" || item.kind === "null")) throw new EvaluationFault("evaluation_failure", "M08_INVALID_RUNTIME_VALUE", node.span);
        const value: M08ExpressionValue = { kind: "array", items: items as Exclude<M08ExpressionValue, { kind: "array" }>[] };
        this.checkOutput(value, node.span);
        return value;
      }
      case "function_call": return this.evaluateFunction(node, depth);
      case "unary": return this.evaluateUnary(node, depth);
      case "binary": return this.evaluateBinary(node, depth);
      case "conditional": return this.evaluateConditional(node, depth);
    }
  }

  checkOutput(value: M08ExpressionValue, span: M08SourceSpan): void {
    if (!Value.Check(M08ExpressionValueSchema, value)) throw new EvaluationFault("evaluation_failure", "M08_INVALID_RUNTIME_VALUE", span);
    const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
    if (bytes > this.limits.maxOutputBytes) throw new EvaluationFault("limit_exceeded", "M08_EVALUATION_OUTPUT_LIMIT_EXCEEDED", span);
  }

  private resolve(node: Extract<M08TypedExpressionNode, { kind: "reference" }>): InternalValue {
    const binding = node.binding;
    const root = "root" in binding ? binding.root : node.path[0]!;
    const id = "root" in binding ? binding.id : binding.fieldId;
    if (!("root" in binding)) {
      const declared = node.path.length === 2 && node.path[0] === root && this.definition.fieldReferences.some((entry) => entry.contextRoot === root &&
        stableJson(entry.reference) === stableJson(binding));
      if (!declared) throw new EvaluationFault("access_denied", "M08_REFERENCE_UNAVAILABLE", node.span, "omitted");
    } else {
      if (node.path.length !== 2 || node.path[0] !== root || node.path[1] !== id) {
        throw new EvaluationFault("evaluation_failure", "M08_INVALID_TYPED_BINDING", node.span);
      }
      const declarations = root === "variables" ? this.definition.variables : root === "parameters" ? this.definition.parameters : undefined;
      const declaration = declarations?.find((candidate) => candidate.id === id && candidate.visibility === "expression");
      if (!declaration || stableJson(declaration.type) !== stableJson(node.type) ||
          declaration.optional !== node.optional || declaration.nullable !== node.nullable) {
        throw new EvaluationFault("evaluation_failure", "M08_INVALID_TYPED_BINDING", node.span);
      }
    }
    const map = this.roots.get(root);
    const value = map?.get(id);
    if (!value) {
      if (node.optional) return { kind: "missing" };
      throw new EvaluationFault("dependency_failure", "M08_REQUIRED_INPUT_UNAVAILABLE", node.span, "omitted");
    }
    if (!runtimeNodeValueMatchesType(value, node.type, node.nullable)) throw new EvaluationFault("evaluation_failure", "M08_INVALID_RUNTIME_VALUE", node.span);
    if (value.kind === "array" && value.items.length > this.limits.maxCollectionItems) {
      throw new EvaluationFault("limit_exceeded", "M08_EVALUATION_COLLECTION_LIMIT_EXCEEDED", node.span);
    }
    this.checkOutput(value, node.span);
    return canonicalValue(value);
  }

  private evaluateUnary(node: Extract<M08TypedExpressionNode, { kind: "unary" }>, depth: number): InternalValue {
    const operand = this.evaluate(node.operand, depth + 1);
    if (node.operator === "!") {
      const truth = truthOf(operand, node.span);
      return truth === "unknown" ? { kind: "unknown" } : { kind: "boolean", value: !truth };
    }
    if (operand.kind === "missing" || operand.kind === "unknown" || operand.kind === "null") {
      throw new EvaluationFault("evaluation_failure", "M08_NULL_OPERAND_UNSUPPORTED", node.span);
    }
    const number = numericOf(operand, node.span);
    return fromNumeric(node.operator === "-" ? negate(number) : number, node.type, node.span);
  }

  private evaluateBinary(node: Extract<M08TypedExpressionNode, { kind: "binary" }>, depth: number): InternalValue {
    const left = this.evaluate(node.left, depth + 1);
    if (node.operator === "&&") {
      const a = truthOf(left, node.left.span);
      if (a === false) return { kind: "boolean", value: false };
      const b = truthOf(this.evaluate(node.right, depth + 1), node.right.span);
      return truthResult(a === true ? b : b === false ? false : "unknown");
    }
    if (node.operator === "||") {
      const a = truthOf(left, node.left.span);
      if (a === true) return { kind: "boolean", value: true };
      const b = truthOf(this.evaluate(node.right, depth + 1), node.right.span);
      return truthResult(a === false ? b : b === true ? true : "unknown");
    }
    const right = this.evaluate(node.right, depth + 1);
    if (["==", "!="].includes(node.operator)) {
      const equal = equalValues(left, right, node.span);
      return equal === "unknown" ? { kind: "unknown" } : { kind: "boolean", value: node.operator === "==" ? equal : !equal };
    }
    if (["<", "<=", ">", ">="].includes(node.operator)) {
      const comparison = compareValues(left, right, node.span);
      if (comparison === "unknown") return { kind: "unknown" };
      const value = node.operator === "<" ? comparison < 0 : node.operator === "<=" ? comparison <= 0 : node.operator === ">" ? comparison > 0 : comparison >= 0;
      return { kind: "boolean", value };
    }
    if (left.kind === "null" || right.kind === "null" || left.kind === "missing" || right.kind === "missing") {
      throw new EvaluationFault("evaluation_failure", "M08_NULL_OPERAND_UNSUPPORTED", node.span);
    }
    const leftNumber = numericOf(left, node.span);
    const rightNumber = numericOf(right, node.span);
    return fromNumeric(arithmetic(node.operator, leftNumber, rightNumber, node.span), node.type, node.span);
  }

  private evaluateConditional(node: Extract<M08TypedExpressionNode, { kind: "conditional" }>, depth: number): InternalValue {
    const condition = truthOf(this.evaluate(node.condition, depth + 1), node.condition.span);
    if (condition === "unknown") throw new EvaluationFault("evaluation_failure", "M08_UNKNOWN_CONDITION", node.condition.span);
    return this.evaluate(condition ? node.whenTrue : node.whenFalse, depth + 1);
  }

  private evaluateFunction(node: Extract<M08TypedExpressionNode, { kind: "function_call" }>, depth: number): InternalValue {
    const signature = node.signature;
    const implementation = this.functionMap.get(functionKey(signature.id, signature.version));
    if (!implementation || !isM08FunctionSignature(signature) ||
        stableJson(signature) !== stableJson(implementation.signature)) {
      throw new EvaluationFault("dependency_failure", "M08_FUNCTION_UNAVAILABLE", node.span, "omitted");
    }
    const args = node.arguments.map((argument) => this.requireValue(this.evaluate(argument, depth + 1), argument.span));
    let minimumArity = signature.parameters.length;
    while (minimumArity > 0 && signature.parameters[minimumArity - 1]!.optional) minimumArity -= 1;
    if (args.length < minimumArity || args.length > signature.parameters.length || args.some((value, index) => {
      const parameter = signature.parameters[index];
      return !parameter || !runtimeNodeValueMatchesType(value, parameter.type, parameter.nullable);
    })) {
      throw new EvaluationFault("evaluation_failure", "M08_INVALID_FUNCTION_ARGUMENT", node.span);
    }
    this.charge(node.span, signature.resourceCost.baseOperations);
    let functionOperations = 0;
    const frozenArgs = Object.freeze(args.map((argument) => freezeValue(argument)));
    let rawResult: unknown;
    try {
      rawResult = implementation.evaluate(frozenArgs, {
      chargeOperations: (count = 1) => {
        if (!Number.isInteger(count) || count < 0) throw new EvaluationFault("evaluation_failure", "M08_INVALID_FUNCTION_COST", node.span);
        functionOperations += count;
        if (functionOperations + signature.resourceCost.baseOperations > signature.resourceCost.maxOperations) {
          throw new EvaluationFault("limit_exceeded", "M08_FUNCTION_OPERATION_LIMIT_EXCEEDED", node.span);
        }
        this.charge(node.span, count);
      },
      });
      rawResult = copyPlainData(rawResult, 0, { count: 0, bytes: 0, seen: new WeakSet<object>() });
    } catch (error) {
      if (error instanceof EvaluationFault) throw error;
      if (error instanceof M08FunctionEvaluationError) {
        throw new EvaluationFault("evaluation_failure", error.code, node.span);
      }
      throw new EvaluationFault("evaluation_failure", "M08_INVALID_FUNCTION_RESULT", node.span);
    }
    if (!runtimeNodeValueMatchesType(rawResult, node.type, node.nullable)) throw new EvaluationFault("evaluation_failure", "M08_INVALID_FUNCTION_RESULT", node.span);
    const value = canonicalValue(rawResult);
    if (value.kind === "null" && !node.nullable) throw new EvaluationFault("evaluation_failure", "M08_INVALID_FUNCTION_RESULT", node.span);
    const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
    if (bytes > signature.resourceCost.maxOutputBytes) throw new EvaluationFault("limit_exceeded", "M08_FUNCTION_OUTPUT_LIMIT_EXCEEDED", node.span);
    return value;
  }

  private requireValue(value: InternalValue, span: M08SourceSpan): M08ExpressionValue {
    if (value.kind === "missing" || value.kind === "unknown") throw new EvaluationFault("evaluation_failure", "M08_VALUE_NOT_AVAILABLE", span);
    return value;
  }

  private charge(span: M08SourceSpan, amount = 1): void {
    this.operations += amount;
    if (this.operations > this.limits.maxOperations) throw new EvaluationFault("limit_exceeded", "M08_EVALUATION_OPERATION_LIMIT_EXCEEDED", span);
  }
}

function isRegistrySnapshot(input: unknown): input is M08FunctionRegistrySnapshot {
  if (!isRecord(input) || !exactKeys(input, ["revision", "implementations"]) ||
      typeof input.revision !== "string" || input.revision.length === 0 || input.revision.length > 128 ||
      !Array.isArray(input.implementations) || input.implementations.length > 1_000) return false;
  const keys = new Set<string>();
  return input.implementations.every((candidate) => {
    if (!isRecord(candidate) || !exactKeys(candidate, ["signature", "evaluate"]) ||
        !isM08FunctionSignature(candidate.signature) || typeof candidate.evaluate !== "function") return false;
    const key = functionKey(candidate.signature.id, candidate.signature.version);
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

function isPlan(input: unknown, limits: M08ResourceBudget): input is M08TypedExpressionPlan {
  if (!isRecord(input) || !exactKeys(input, ["typedAstVersion", "astVersion", "pins", "root", "result", "referenceCount", "functionCount"]) ||
      input.typedAstVersion !== M08_TYPED_AST_VERSION || input.astVersion !== M08_AST_VERSION ||
      !isRecord(input.result) || !isM08ExpressionType(input.result.type) || typeof input.result.optional !== "boolean" || typeof input.result.nullable !== "boolean" ||
      !Number.isInteger(input.referenceCount) || (input.referenceCount as number) < 0 || (input.referenceCount as number) > limits.maxReferences ||
      !Number.isInteger(input.functionCount) || (input.functionCount as number) < 0 || (input.functionCount as number) > limits.maxTokens) return false;
  let count = 0;
  let refs = 0;
  let functions = 0;
  const visit = (candidate: unknown, depth: number): candidate is M08TypedExpressionNode => {
    count += 1;
    if (count > limits.maxTokens || depth > limits.maxDepth || !isRecord(candidate) || !isSpan(candidate.span, Number.MAX_SAFE_INTEGER) ||
        !isM08ExpressionType(candidate.type) || typeof candidate.optional !== "boolean" || typeof candidate.nullable !== "boolean") return false;
    switch (candidate.kind) {
      case "boolean_literal": return exactKeys(candidate, ["kind", "value", "span", "type", "optional", "nullable"]) && typeof candidate.value === "boolean" && candidate.type.value.kind === "boolean";
      case "null_literal": return exactKeys(candidate, ["kind", "span", "type", "optional", "nullable"]) && candidate.type.value.kind === "null" && candidate.nullable;
      case "number_literal": return exactKeys(candidate, ["kind", "raw", "span", "type", "optional", "nullable"]) && typeof candidate.raw === "string" && /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(candidate.raw) && ["integer", "decimal"].includes(candidate.type.value.kind);
      case "string_literal": return exactKeys(candidate, ["kind", "value", "span", "type", "optional", "nullable"]) && typeof candidate.value === "string" && candidate.type.value.kind === "string";
      case "reference": {
        refs += 1;
        return exactKeys(candidate, ["kind", "path", "binding", "span", "type", "optional", "nullable"]) && Array.isArray(candidate.path) && candidate.path.length >= 1 && candidate.path.length <= 2 &&
          candidate.path.every((part) => typeof part === "string") && isRecord(candidate.binding) &&
          ((exactKeys(candidate.binding, ["root", "id"]) && typeof candidate.binding.root === "string" && typeof candidate.binding.id === "string") ||
            (isFieldReference(candidate.binding) && candidate.path.length === 2)) && isM08ExpressionType(candidate.type);
      }
      case "array_literal": return exactKeys(candidate, ["kind", "items", "span", "type", "optional", "nullable"]) && candidate.type.value.kind === "array" && Array.isArray(candidate.items) && candidate.items.length <= limits.maxCollectionItems && candidate.items.every((child) => visit(child, depth + 1));
      case "function_call": {
        functions += 1;
        return exactKeys(candidate, ["kind", "name", "signature", "arguments", "span", "type", "optional", "nullable"]) && typeof candidate.name === "string" &&
          isM08FunctionSignature(candidate.signature) && candidate.name === candidate.signature.id && stableJson(candidate.type) === stableJson(candidate.signature.result.type) &&
          candidate.optional === candidate.signature.result.optional && candidate.nullable === candidate.signature.result.nullable &&
          Array.isArray(candidate.arguments) && candidate.arguments.length <= 64 && candidate.arguments.every((child) => visit(child, depth + 1));
      }
      case "unary": return exactKeys(candidate, ["kind", "operator", "operand", "span", "type", "optional", "nullable"]) && ["!", "+", "-"].includes(candidate.operator as string) && visit(candidate.operand, depth + 1);
      case "binary": return exactKeys(candidate, ["kind", "operator", "left", "right", "span", "type", "optional", "nullable"]) && ["*", "/", "%", "+", "-", "<", "<=", ">", ">=", "==", "!=", "&&", "||"].includes(candidate.operator as string) && visit(candidate.left, depth + 1) && visit(candidate.right, depth + 1);
      case "conditional": return exactKeys(candidate, ["kind", "condition", "whenTrue", "whenFalse", "span", "type", "optional", "nullable"]) && visit(candidate.condition, depth + 1) && visit(candidate.whenTrue, depth + 1) && visit(candidate.whenFalse, depth + 1);
      default: return false;
    }
  };
  if (!visit(input.root, 1)) return false;
  return refs === input.referenceCount && functions === input.functionCount &&
    stableJson(input.result) === stableJson({ type: (input.root as M08TypedExpressionNode).type, optional: (input.root as M08TypedExpressionNode).optional, nullable: (input.root as M08TypedExpressionNode).nullable });
}

function runtimeValueMatchesType(value: unknown, type: M08ExpressionType): value is M08ExpressionValue {
  if (!Value.Check(M08ExpressionValueSchema, value) || !isM08ExpressionType(type)) return false;
  const declared = type.value;
  if (declared.kind === "null") return value.kind === "null";
  if (declared.kind === "array") return value.kind === "array" && value.items.length <= declared.maxItems && value.items.every((item) => scalarMatchesType(item, declared.item));
  if (value.kind === "array" || value.kind !== declared.kind) return false;
  return scalarMatchesType(value, declared);
}
function runtimeNodeValueMatchesType(value: unknown, type: M08ExpressionType, nullable: boolean): value is M08ExpressionValue {
  return value !== null && typeof value === "object" && (value as { readonly kind?: unknown }).kind === "null"
    ? nullable && Value.Check(M08ExpressionValueSchema, value)
    : runtimeValueMatchesType(value, type);
}

function scalarMatchesType(value: Exclude<M08ExpressionValue, { kind: "array" }>, declared: Exclude<M08ExpressionType["value"], { kind: "array" } | { kind: "null" }>): boolean {
  if (value.kind !== declared.kind) return false;
  if (value.kind === "integer") return Number.isSafeInteger(value.value);
  if (value.kind === "decimal" && declared.kind === "decimal") return validDecimal(value.value, declared.precision, declared.scale);
  if (value.kind === "money" && declared.kind === "money") return declared.currencies.includes(value.currency) && validDecimal(value.amount, 38, 18);
  if (value.kind === "floating") return Number.isFinite(value.value);
  if (value.kind === "date") return validDate(value.value);
  if (value.kind === "instant") return validInstant(value.value);
  if (value.kind === "time") return false;
  if (value.kind === "string" && declared.kind === "string") return declared.maxLength === undefined || value.value.length <= declared.maxLength;
  return true;
}

function numericLiteral(raw: string, span: M08SourceSpan): M08ExpressionValue {
  const number = parseNumeric(raw, span);
  return number.kind === "integer" ? { kind: "integer", value: safeInteger(number.coefficient, span) } : { kind: "decimal", value: formatDecimal(number) };
}

type Numeric = { readonly kind: "integer" | "decimal"; readonly coefficient: bigint; readonly scale: number };
function parseNumeric(raw: string, span: M08SourceSpan): Numeric {
  const [whole = "0", fraction = ""] = raw.split(".");
  const coefficient = BigInt(`${whole}${fraction}`);
  const value = normalize({ kind: fraction.length ? "decimal" : "integer", coefficient, scale: fraction.length });
  assertNumericBounds(value, span);
  return value;
}
function numericOf(value: InternalValue, span: M08SourceSpan): Numeric {
  if (value.kind === "integer") {
    if (!Number.isSafeInteger(value.value)) throw new EvaluationFault("evaluation_failure", "M08_INVALID_RUNTIME_VALUE", span);
    return { kind: "integer", coefficient: BigInt(value.value), scale: 0 };
  }
  if (value.kind === "decimal") return parseNumeric(value.value, span);
  throw new EvaluationFault("evaluation_failure", "M08_UNSUPPORTED_NUMERIC_VALUE", span);
}
function arithmetic(operator: string, a: Numeric, b: Numeric, span: M08SourceSpan): Numeric {
  if ((operator === "+" || operator === "-") && a.kind === "integer" && b.kind === "integer") {
    const value = { kind: "integer" as const, coefficient: operator === "+" ? a.coefficient + b.coefficient : a.coefficient - b.coefficient, scale: 0 };
    assertNumericBounds(value, span);
    safeInteger(value.coefficient, span);
    return value;
  }
  if (operator === "*" && a.kind === "integer" && b.kind === "integer") {
    const value = { kind: "integer" as const, coefficient: a.coefficient * b.coefficient, scale: 0 };
    assertNumericBounds(value, span);
    safeInteger(value.coefficient, span);
    return value;
  }
  if (operator === "%") {
    if (a.kind !== "integer" || b.kind !== "integer") throw new EvaluationFault("evaluation_failure", "M08_UNSUPPORTED_NUMERIC_OPERATION", span);
    if (b.coefficient === 0n) throw new EvaluationFault("evaluation_failure", "M08_DIVISION_BY_ZERO", span);
    const value = { kind: "integer" as const, coefficient: a.coefficient % b.coefficient, scale: 0 };
    safeInteger(value.coefficient, span);
    return value;
  }
  const scale = Math.max(a.scale, b.scale);
  const left = a.coefficient * ten(scale - a.scale);
  const right = b.coefficient * ten(scale - b.scale);
  if (operator === "+" || operator === "-") return checkedDecimal(operator === "+" ? left + right : left - right, scale, span);
  if (operator === "*") return checkedDecimal(a.coefficient * b.coefficient, a.scale + b.scale, span);
  if (operator === "/") {
    if (b.coefficient === 0n) throw new EvaluationFault("evaluation_failure", "M08_DIVISION_BY_ZERO", span);
    return divideHalfEven(a, b, span);
  }
  throw new EvaluationFault("evaluation_failure", "M08_UNSUPPORTED_OPERATION", span);
}
function divideHalfEven(a: Numeric, b: Numeric, span: M08SourceSpan): Numeric {
  const targetScale = 18;
  const exponent = targetScale + b.scale - a.scale;
  const numerator = exponent >= 0 ? a.coefficient * ten(exponent) : a.coefficient;
  const denominator = exponent >= 0 ? b.coefficient : b.coefficient * ten(-exponent);
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const twice = abs(remainder) * 2n;
  const divisor = abs(denominator);
  if (twice > divisor || (twice === divisor && abs(quotient) % 2n === 1n)) quotient += (numerator < 0n) !== (denominator < 0n) ? -1n : 1n;
  return checkedDecimal(quotient, targetScale, span);
}
function fromNumeric(number: Numeric, type: M08ExpressionType, span: M08SourceSpan): M08ExpressionValue {
  if (type.value.kind === "integer") {
    if (number.scale !== 0) throw new EvaluationFault("evaluation_failure", "M08_TYPED_RESULT_MISMATCH", span);
    return { kind: "integer", value: safeInteger(number.coefficient, span) };
  }
  if (type.value.kind === "decimal") {
    const normalized = normalize({ ...number, kind: "decimal" });
    const value = formatDecimal(normalized);
    if (!validDecimal(value, type.value.precision, type.value.scale)) throw new EvaluationFault("evaluation_failure", "M08_NUMERIC_OVERFLOW", span);
    return { kind: "decimal", value };
  }
  throw new EvaluationFault("evaluation_failure", "M08_TYPED_RESULT_MISMATCH", span);
}
function negate(number: Numeric): Numeric { return { ...number, coefficient: -number.coefficient }; }
function checkedDecimal(coefficient: bigint, scale: number, span: M08SourceSpan): Numeric {
  const value = normalize({ kind: "decimal", coefficient, scale });
  assertNumericBounds(value, span);
  return value;
}
function normalize(value: Numeric): Numeric {
  let { coefficient, scale } = value;
  while (scale > 0 && coefficient % 10n === 0n) { coefficient /= 10n; scale -= 1; }
  return { kind: scale === 0 && value.kind === "integer" ? "integer" : "decimal", coefficient, scale };
}
function assertNumericBounds(value: Numeric, span: M08SourceSpan): void {
  const digits = abs(value.coefficient).toString().length;
  if (digits > 38 || value.scale > 18) throw new EvaluationFault("evaluation_failure", "M08_NUMERIC_OVERFLOW", span);
}
function safeInteger(value: bigint, span: M08SourceSpan): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || BigInt(result) !== value) throw new EvaluationFault("evaluation_failure", "M08_NUMERIC_OVERFLOW", span);
  return result;
}
function formatDecimal(value: Numeric): string {
  const negative = value.coefficient < 0n;
  const digits = abs(value.coefficient).toString().padStart(value.scale + 1, "0");
  const formatted = value.scale === 0 ? digits : `${digits.slice(0, -value.scale)}.${digits.slice(-value.scale)}`;
  return `${negative ? "-" : ""}${formatted}`;
}
function ten(exponent: number): bigint { return 10n ** BigInt(exponent); }
function abs(value: bigint): bigint { return value < 0n ? -value : value; }

function truthOf(value: InternalValue, span: M08SourceSpan): boolean | "unknown" {
  if (value.kind === "missing" || value.kind === "unknown" || value.kind === "null") return "unknown";
  if (value.kind !== "boolean") throw new EvaluationFault("evaluation_failure", "M08_INVALID_RUNTIME_VALUE", span);
  return value.value;
}
function truthResult(value: boolean | "unknown"): InternalValue { return value === "unknown" ? { kind: "unknown" } : { kind: "boolean", value }; }
function equalValues(left: InternalValue, right: InternalValue, span: M08SourceSpan): boolean | "unknown" {
  if (left.kind === "null" || right.kind === "null" || left.kind === "missing" || right.kind === "missing" || left.kind === "unknown" || right.kind === "unknown") return "unknown";
  if ((left.kind === "integer" || left.kind === "decimal") && (right.kind === "integer" || right.kind === "decimal")) return compareNumeric(numericOf(left, span), numericOf(right, span)) === 0;
  if (left.kind !== right.kind) return false;
  if (left.kind === "boolean" && right.kind === "boolean") return left.value === right.value;
  if (left.kind === "string" && right.kind === "string") return left.value === right.value;
  if (left.kind === "date" && right.kind === "date") return left.value === right.value;
  if (left.kind === "instant" && right.kind === "instant") return left.value === right.value;
  if (left.kind === "duration" && right.kind === "duration") return left.value === right.value;
  if (left.kind === "money" && right.kind === "money") {
    if (left.currency !== right.currency) throw new EvaluationFault("evaluation_failure", "M08_INCOMPATIBLE_CURRENCY", span);
    return compareNumeric(parseNumeric(left.amount, span), parseNumeric(right.amount, span)) === 0;
  }
  throw new EvaluationFault("evaluation_failure", "M08_UNSUPPORTED_EQUALITY", span);
}
function compareValues(left: InternalValue, right: InternalValue, span: M08SourceSpan): number | "unknown" {
  if (left.kind === "null" || right.kind === "null" || left.kind === "missing" || right.kind === "missing" || left.kind === "unknown" || right.kind === "unknown") return "unknown";
  if ((left.kind === "integer" || left.kind === "decimal") && (right.kind === "integer" || right.kind === "decimal")) return compareNumeric(numericOf(left, span), numericOf(right, span));
  if (left.kind !== right.kind) throw new EvaluationFault("evaluation_failure", "M08_UNSUPPORTED_COMPARISON", span);
  if (left.kind === "string" && right.kind === "string") return compareUnicodeScalars(left.value, right.value);
  if (left.kind === "date" && right.kind === "date") return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
  if (left.kind === "instant" && right.kind === "instant") return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
  if (left.kind === "duration" && right.kind === "duration") return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
  throw new EvaluationFault("evaluation_failure", "M08_UNSUPPORTED_COMPARISON", span);
}
function compareNumeric(a: Numeric, b: Numeric): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.coefficient * ten(scale - a.scale);
  const right = b.coefficient * ten(scale - b.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}
function compareUnicodeScalars(left: string, right: string): number {
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftPoint = left.codePointAt(leftIndex)!;
    const rightPoint = right.codePointAt(rightIndex)!;
    if (leftPoint !== rightPoint) return leftPoint < rightPoint ? -1 : 1;
    leftIndex += leftPoint > 0xffff ? 2 : 1;
    rightIndex += rightPoint > 0xffff ? 2 : 1;
  }
  return leftIndex < left.length ? 1 : rightIndex < right.length ? -1 : 0;
}

function canonicalValue(value: M08ExpressionValue): M08ExpressionValue {
  switch (value.kind) {
    case "null": return { kind: "null" };
    case "boolean": case "integer": case "decimal": case "floating": case "string":
    case "date": case "time": case "instant": case "duration":
      return { kind: value.kind, value: value.value } as M08ExpressionValue;
    case "money": return { kind: "money", amount: value.amount, currency: value.currency };
    case "array": return { kind: "array", items: value.items.map((item) => canonicalValue(item) as Exclude<M08ExpressionValue, { kind: "array" }>) };
  }
}

function validDecimal(value: string, precision: number, scale: number): boolean {
  if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) return false;
  const unsigned = value.startsWith("-") ? value.slice(1) : value;
  const [whole = "", fraction = ""] = unsigned.split(".");
  return whole.length + fraction.length <= precision && fraction.length <= scale && whole.length + fraction.length <= 38 && fraction.length <= 18;
}
function validDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1]!;
}
function validInstant(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !validDate(value.slice(0, 10))) return false;
  const hour = Number(value.slice(11, 13)); const minute = Number(value.slice(14, 16)); const second = Number(value.slice(17, 19));
  return hour <= 23 && minute <= 59 && second <= 59 && Number.isFinite(Date.parse(value));
}

function contextRoots(context: M08ContextProjection): [string, Map<string, M08ExpressionValue>][] {
  return context.roots.map(({ root, bindings }) => [root, new Map(bindings.map(({ id, value }) => [id, value]))]);
}
function measurePlan(root: M08TypedExpressionNode): { nodes: number; depth: number; maxCollectionItems: number } {
  let nodes = 0;
  let maximumDepth = 0;
  let maxCollectionItems = 0;
  const visit = (node: M08TypedExpressionNode, depth: number): void => {
    nodes += 1;
    maximumDepth = Math.max(maximumDepth, depth);
    if (node.kind === "array_literal") maxCollectionItems = Math.max(maxCollectionItems, node.items.length);
    if (node.kind === "array_literal") node.items.forEach((child) => visit(child, depth + 1));
    if (node.kind === "function_call") node.arguments.forEach((child) => visit(child, depth + 1));
    if (node.kind === "unary") visit(node.operand, depth + 1);
    if (node.kind === "binary") { visit(node.left, depth + 1); visit(node.right, depth + 1); }
    if (node.kind === "conditional") { visit(node.condition, depth + 1); visit(node.whenTrue, depth + 1); visit(node.whenFalse, depth + 1); }
  };
  visit(root, 1);
  return { nodes, depth: maximumDepth, maxCollectionItems };
}
function isFieldReference(input: Record<string, unknown>): boolean {
  return Value.Check(M08FieldReferenceSchema, input);
}
function isSpan(input: unknown, sourceLength: number): input is M08SourceSpan {
  return isRecord(input) && exactKeys(input, ["start", "end"]) && Number.isInteger(input.start) && Number.isInteger(input.end) &&
    (input.start as number) >= 0 && (input.end as number) >= (input.start as number) && (input.end as number) <= sourceLength;
}
function validPins(input: unknown): input is M08TypedExpressionPlan["pins"] {
  return isRecord(input) && exactKeys(input, ["schemaRevision", "contextRevision", "functionRegistryRevision"]) &&
    [input.schemaRevision, input.contextRevision, input.functionRegistryRevision].every((value) => typeof value === "string" && value.length > 0 && value.length <= 128);
}
function sameRevisionPins(input: unknown, pins: M08TypedExpressionPlan["pins"]): boolean {
  if (!Value.Check(M08RevisionPinsSchema, input) || !isRecord(input)) return false;
  const schema = input.schema; const context = input.context; const functions = input.functionRegistry;
  return (schema === undefined || (isRecord(schema) && schema.revision === pins.schemaRevision)) &&
    (context === undefined || (isRecord(context) && context.revision === pins.contextRevision)) &&
    (functions === undefined || (isRecord(functions) && functions.revision === pins.functionRegistryRevision));
}
function copyRevisionPinExtras(input: Record<string, unknown>): Partial<M08RevisionPins> {
  const result: Partial<M08RevisionPins> = {};
  for (const key of ["expression", "policy"] as const) {
    const pin = input[key];
    if (isRecord(pin) && typeof pin.owner === "string" && typeof pin.id === "string" && typeof pin.revision === "string") result[key] = { owner: pin.owner, id: pin.id, revision: pin.revision };
  }
  return result;
}
function exactKeys(input: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(input);
  return required.every((key) => keys.includes(key)) && keys.every((key) => required.includes(key) || optional.includes(key));
}
function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}
function copyPlainData(input: unknown, depth: number, state: { count: number; bytes: number; seen: WeakSet<object> }): unknown {
  if (input === null || typeof input === "string" || typeof input === "boolean" || typeof input === "number") {
    state.count += 1;
    state.bytes += typeof input === "string" ? new TextEncoder().encode(input).length : 8;
    if (state.bytes > 8_388_608) throw new Error("input too large");
    return input;
  }
  if (typeof input !== "object" || depth > 128 || state.seen.has(input)) throw new Error("invalid data");
  state.count += 1;
  if (state.count > 200_000) throw new Error("invalid data");
  state.seen.add(input);
  try {
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("invalid data");
      const descriptors = Object.getOwnPropertyDescriptors(input);
      if (Object.keys(descriptors).some((key) => key !== "length" && !/^(0|[1-9][0-9]*)$/.test(key))) throw new Error("invalid data");
      const result: unknown[] = [];
      for (let index = 0; index < input.length; index += 1) {
        const descriptor = descriptors[String(index)];
        if (!descriptor || !("value" in descriptor)) throw new Error("invalid data");
        result.push(copyPlainData(descriptor.value, depth + 1, state));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("invalid data");
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (!("value" in descriptor) || !descriptor.enumerable) throw new Error("invalid data");
      result[key] = copyPlainData(descriptor.value, depth + 1, state);
    }
    return result;
  } finally {
    state.seen.delete(input);
  }
}
function copyEvaluationData(input: unknown): unknown {
  if (!isRecord(input)) throw new Error("invalid input");
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = Object.keys(descriptors);
  if (!exactKeys(input, ["plan", "contextDefinition", "context", "limits"], ["revisionPins"])) {
    throw new Error("invalid input");
  }
  const state = { count: 0, bytes: 0, seen: new WeakSet<object>() };
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("invalid input");
    result[key] = copyPlainData(descriptor.value, 0, state);
  }
  return result;
}
function freezeValue<T extends M08ExpressionValue>(value: T): T {
  if (value.kind === "array") value.items.forEach((item) => Object.freeze(item));
  return Object.freeze(value);
}
function deepFreezeData<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreezeData(child);
  return Object.freeze(value);
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}
function functionKey(id: string, version: string): string { return `${id}@${version}`; }
function failure(
  category: M08EvaluationResult extends infer _T ? "evaluation_failure" | "limit_exceeded" | "invalid_revision" | "access_denied" | "dependency_failure" : never,
  code: string,
  span: M08SourceSpan,
  maxDiagnostics = 1,
  disclosure: M08Diagnostic["disclosure"] = "safe",
): M08EvaluationResult {
  const message = disclosure === "omitted" ? "The requested evaluation dependency is unavailable." :
    category === "limit_exceeded" ? "The expression exceeds an evaluation resource limit." : "The expression could not be evaluated.";
  return {
    contractVersion: M08_CONTRACT_VERSION,
    status: "failure",
    code: category,
    diagnostics: maxDiagnostics > 0 ? [{ code, severity: "error", message, ...(disclosure === "omitted" ? {} : { span }), disclosure }] : [],
    retryable: category === "dependency_failure",
  };
}
const zeroSpan = { start: 0, end: 0 } as const;

import { Value } from "typebox/value";
import {
  M08ExpressionTypeSchema,
  isM08ExpressionType,
  isM08FunctionSignature,
  validateM08ContextDefinition,
  type M08ContextDefinition,
  type M08ContextRoot,
  type M08ExpressionType,
  type M08FieldReference,
  type M08FunctionSignature,
} from "./context-contracts.js";
import {
  M08ResourceBudgetSchema,
  type M08Diagnostic,
  type M08ResourceBudget,
  type M08SourceSpan,
} from "./contracts.js";
import {
  M08_AST_VERSION,
  type M08ExpressionAst,
  type M08ExpressionNode,
  type M08BinaryOperator,
  type M08UnaryOperator,
} from "./parser.js";

/** Compatibility identifier passed to the owner-pinned function registry. */
export const M08_LANGUAGE_VERSION = "m08-expr/1" as const;
export const M08_TYPED_AST_VERSION = "m08.typed-ast.v1" as const;

export interface M08TypeCheckPins {
  readonly schemaRevision: string;
  readonly contextRevision: string;
  readonly functionRegistryRevision: string;
}

export interface M08AuthorizedFieldResolution {
  readonly status: "resolved";
  /** The owner port guarantees authorization happened before metadata lookup. */
  readonly authorization: "authorized";
  readonly reference: M08FieldReference;
  readonly schemaRevision: string;
  readonly type: M08ExpressionType;
  readonly optional: boolean;
  readonly nullable: boolean;
}

export type M08FieldResolution = M08AuthorizedFieldResolution | {
  readonly status: "not_found" | "ambiguous" | "stale" | "denied" | "dependency_failure";
};

export interface M08AuthorizedContextResolution {
  readonly status: "resolved";
  readonly authorization: "authorized";
  readonly type: M08ExpressionType;
  readonly optional: boolean;
  readonly nullable: boolean;
}

export type M08ContextResolution = M08AuthorizedContextResolution | {
  readonly status: "not_found" | "denied" | "dependency_failure";
};

export type M08FunctionResolution =
  | { readonly status: "resolved"; readonly signatures: readonly unknown[] }
  | { readonly status: "not_found" | "denied" | "dependency_failure" };

/**
 * M04/M05/M09/M16 adapters implement these ports using pinned owner contracts.
 * They must authorize before returning any metadata; the checker has no storage
 * access and never attempts to infer authorization from expression inputs.
 */
export interface M08TypeResolutionPorts {
  authorizeDefinition(input: {
    readonly definition: M08ContextDefinition;
    readonly pins: M08TypeCheckPins;
  }): Promise<"authorized" | "denied" | "dependency_failure">;
  resolveField(input: {
    readonly root: "record" | "previous_record";
    readonly name: string;
    readonly definition: M08ContextDefinition;
    readonly pins: M08TypeCheckPins;
  }): Promise<M08FieldResolution>;
  resolveContextReference(input: {
    readonly root: Exclude<M08ContextRoot, "record" | "previous_record" | "variables" | "parameters">;
    readonly name: string;
    readonly definition: M08ContextDefinition;
    readonly pins: M08TypeCheckPins;
  }): Promise<M08ContextResolution>;
  resolveFunctions(input: {
    readonly name: string;
    readonly languageVersion: typeof M08_LANGUAGE_VERSION;
    readonly typeSystemVersion: 1;
    readonly registryRevision: string;
  }): Promise<M08FunctionResolution>;
}

export interface M08TypeCheckInput {
  readonly ast: unknown;
  readonly contextDefinition: unknown;
  readonly pins: M08TypeCheckPins;
  readonly limits: unknown;
  readonly expectedResult?: unknown;
  readonly ports: M08TypeResolutionPorts;
}

export interface M08ExpectedResult {
  readonly type: M08ExpressionType;
  readonly optional: boolean;
  readonly nullable: boolean;
}

export interface M08InferredType {
  readonly type: M08ExpressionType;
  readonly optional: boolean;
  readonly nullable: boolean;
}

export type M08TypedExpressionNode =
  | (M08InferredType & { readonly kind: "boolean_literal"; readonly value: boolean; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "null_literal"; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "number_literal"; readonly raw: string; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "string_literal"; readonly value: string; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "reference"; readonly path: readonly string[]; readonly binding: M08FieldReference | { readonly root: string; readonly id: string }; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "array_literal"; readonly items: readonly M08TypedExpressionNode[]; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "function_call"; readonly name: string; readonly signature: M08FunctionSignature; readonly arguments: readonly M08TypedExpressionNode[]; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "unary"; readonly operator: M08UnaryOperator; readonly operand: M08TypedExpressionNode; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "binary"; readonly operator: M08BinaryOperator; readonly left: M08TypedExpressionNode; readonly right: M08TypedExpressionNode; readonly span: M08SourceSpan })
  | (M08InferredType & { readonly kind: "conditional"; readonly condition: M08TypedExpressionNode; readonly whenTrue: M08TypedExpressionNode; readonly whenFalse: M08TypedExpressionNode; readonly span: M08SourceSpan });

export interface M08TypedExpressionPlan {
  readonly typedAstVersion: typeof M08_TYPED_AST_VERSION;
  readonly astVersion: typeof M08_AST_VERSION;
  readonly pins: M08TypeCheckPins;
  readonly root: M08TypedExpressionNode;
  readonly result: M08InferredType;
  readonly referenceCount: number;
  readonly functionCount: number;
}

export type M08TypeCheckResult =
  | { readonly ok: true; readonly plan: M08TypedExpressionPlan }
  | {
      readonly ok: false;
      readonly code: "type_error" | "reference_error" | "invalid_revision" | "access_denied" | "dependency_failure" | "limit_exceeded";
      readonly diagnostics: readonly M08Diagnostic[];
    };

type TypeCheckFailureCode = Exclude<M08TypeCheckResult, { readonly ok: true }> ["code"];

class TypeCheckFault {
  constructor(
    readonly code: TypeCheckFailureCode,
    readonly diagnosticCode: string,
    readonly span: M08SourceSpan,
    readonly disclosure: M08Diagnostic["disclosure"] = "safe",
  ) {}
}

/** Resolve all source names and produce a bounded typed AST, or a safe failure. */
export async function typeCheckM08Expression(input: unknown): Promise<M08TypeCheckResult> {
  if (!record(input) || !hasTypeCheckInputKeys(input)) {
    return typeFailure("type_error", "M08_INVALID_TYPE_CHECK_INPUT", zeroSpan, 1);
  }
    const { ast, contextDefinition, pins, limits, expectedResult, ports } = input as unknown as M08TypeCheckInput;
  if (!isPins(pins) || !Value.Check(M08ResourceBudgetSchema, limits) ||
      !validateM08ContextDefinition(contextDefinition) || !isM08Ast(ast, limits as M08ResourceBudget) ||
      (expectedResult !== undefined && !isExpectedResult(expectedResult)) || !isTypeResolutionPorts(ports)) {
    return typeFailure("type_error", "M08_INVALID_TYPE_CHECK_INPUT", zeroSpan, 1);
  }

  const context = contextDefinition as M08ContextDefinition;
  const budget = limits as M08ResourceBudget;
  try {
    const authorization = await ports.authorizeDefinition({ definition: context, pins });
    if (authorization === "denied") throw new TypeCheckFault("access_denied", "M08_DEFINITION_UNAVAILABLE", zeroSpan, "omitted");
    if (authorization !== "authorized") throw new TypeCheckFault("dependency_failure", "M08_AUTHORIZATION_DEPENDENCY_UNAVAILABLE", zeroSpan, "omitted");

    const checker = new Checker(context, pins, budget, ports);
    const typedRoot = await checker.check((ast as M08ExpressionAst).root);
    if (expectedResult !== undefined && !resultMatches(typedRoot, expectedResult as M08ExpectedResult)) {
      throw new TypeCheckFault("type_error", "M08_DECLARED_RESULT_TYPE_MISMATCH", typedRoot.span);
    }
    return {
      ok: true,
      plan: {
        typedAstVersion: M08_TYPED_AST_VERSION,
        astVersion: M08_AST_VERSION,
        pins: { ...pins },
        root: typedRoot,
        result: inferred(typedRoot.type, typedRoot.optional, typedRoot.nullable),
        referenceCount: checker.referenceCount,
        functionCount: checker.functionCount,
      },
    };
  } catch (error) {
    if (error instanceof TypeCheckFault) return typeFailure(error.code, error.diagnosticCode, error.span, budget.maxDiagnostics, error.disclosure);
    return typeFailure("dependency_failure", "M08_TYPE_RESOLUTION_DEPENDENCY_UNAVAILABLE", zeroSpan, budget.maxDiagnostics, "omitted");
  }
}

class Checker {
  referenceCount = 0;
  functionCount = 0;
  private operations = 0;

  constructor(
    private readonly definition: M08ContextDefinition,
    private readonly pins: M08TypeCheckPins,
    private readonly limits: M08ResourceBudget,
    private readonly ports: M08TypeResolutionPorts,
  ) {}

  async check(node: M08ExpressionNode, depth = 1): Promise<M08TypedExpressionNode> {
    this.charge(node.span);
    if (depth > this.limits.maxDepth) throw new TypeCheckFault("limit_exceeded", "M08_TYPE_CHECK_DEPTH_LIMIT_EXCEEDED", node.span);
    switch (node.kind) {
      case "boolean_literal":
        return { ...node, ...inferred(booleanType, false, false) };
      case "null_literal":
        return { ...node, ...inferred(nullType, false, true) };
      case "number_literal":
        return { ...node, ...inferred(numberType(node.raw, node.span), false, false) };
      case "string_literal":
        return { ...node, ...inferred(stringType(node.value.length), false, false) };
      case "reference":
        return this.checkReference(node);
      case "array_literal":
        return this.checkArray(node, depth);
      case "function_call":
        return this.checkFunction(node, depth);
      case "unary":
        return this.checkUnary(node, depth);
      case "binary":
        return this.checkBinary(node, depth);
      case "conditional":
        return this.checkConditional(node, depth);
    }
  }

  private async checkReference(node: Extract<M08ExpressionNode, { kind: "reference" }>): Promise<M08TypedExpressionNode> {
    this.referenceCount += 1;
    if (this.referenceCount > this.limits.maxReferences) throw new TypeCheckFault("limit_exceeded", "M08_TYPE_CHECK_REFERENCE_LIMIT_EXCEEDED", node.span);
    const [root, member] = node.path;
    if (node.path.length === 2 && member !== undefined && (root === "record" || root === "previous_record")) {
      const ownerRoot = root;
      const rootPolicy = this.expressionRootPolicy(ownerRoot, node.span);
      const declared = this.definition.fieldReferences.filter(({ contextRoot }) => contextRoot === ownerRoot);
      if (declared.length === 0) throw new TypeCheckFault("reference_error", "M08_UNRESOLVED_REFERENCE", node.span);
      const resolution = await this.ports.resolveField({ root: ownerRoot, name: member, definition: this.definition, pins: this.pins });
      if (resolution.status !== "resolved") throw resolutionFault(resolution.status, node.span, "field");
      if (resolution.authorization !== "authorized") throw new TypeCheckFault("access_denied", "M08_REFERENCE_UNAVAILABLE", node.span, "omitted");
      if (resolution.schemaRevision !== this.pins.schemaRevision || !isM08ExpressionType(resolution.type)) {
        throw new TypeCheckFault("invalid_revision", "M08_STALE_SCHEMA_REFERENCE", node.span);
      }
      const matches = declared.filter(({ reference }) => sameFieldReference(reference, resolution.reference));
      if (matches.length !== 1) throw new TypeCheckFault("reference_error", matches.length > 1 ? "M08_AMBIGUOUS_REFERENCE" : "M08_UNDECLARED_REFERENCE", node.span);
      const optional = resolution.optional || rootPolicy?.availability === "optional";
      return {
        kind: "reference", path: node.path, binding: resolution.reference, span: node.span,
        ...inferred(resolution.type, optional, resolution.nullable),
      };
    }

    if (node.path.length === 2 && member !== undefined && (root === "variables" || root === "parameters")) {
      const rootPolicy = this.expressionRootPolicy(root, node.span);
      const declaration = (root === "variables" ? this.definition.variables : this.definition.parameters).find(({ id }) => id === member);
      if (!declaration || declaration.visibility !== "expression") throw new TypeCheckFault("reference_error", root === "variables" ? "M08_UNDECLARED_VARIABLE" : "M08_UNDECLARED_PARAMETER", node.span);
      return {
        kind: "reference", path: node.path, binding: { root, id: declaration.id }, span: node.span,
        ...inferred(declaration.type, declaration.optional || rootPolicy?.availability === "optional", declaration.nullable),
      };
    }

    if (node.path.length === 1 && root === "evaluation_time") {
      const policy = this.expressionRootPolicy(root, node.span);
      return {
        kind: "reference", path: node.path, binding: { root, id: root }, span: node.span,
        ...inferred(instantType, policy.availability === "optional", false),
      };
    }

    if (node.path.length === 2 && member !== undefined && isContextRoot(root)) {
      const policy = this.expressionRootPolicy(root, node.span);
      if (root === "record" || root === "previous_record" || root === "variables" || root === "parameters") {
        throw new TypeCheckFault("reference_error", "M08_UNRESOLVED_REFERENCE", node.span);
      }
      const resolution = await this.ports.resolveContextReference({ root, name: member, definition: this.definition, pins: this.pins });
      if (resolution.status !== "resolved") throw resolutionFault(resolution.status, node.span, "context");
      if (resolution.authorization !== "authorized") throw new TypeCheckFault("access_denied", "M08_REFERENCE_UNAVAILABLE", node.span, "omitted");
      if (!isM08ExpressionType(resolution.type)) throw new TypeCheckFault("dependency_failure", "M08_INVALID_CONTEXT_TYPE_METADATA", node.span, "omitted");
      return {
        kind: "reference", path: node.path, binding: { root, id: member }, span: node.span,
        ...inferred(resolution.type, resolution.optional || policy.availability === "optional", resolution.nullable),
      };
    }

    if (node.path.length === 1 && isContextRoot(root)) {
      this.expressionRootPolicy(root, node.span);
      throw new TypeCheckFault("reference_error", "M08_CONTEXT_ROOT_IS_NOT_A_VALUE", node.span);
    }
    throw new TypeCheckFault("reference_error", "M08_UNDECLARED_CONTEXT_ROOT", node.span);
  }

  private async checkArray(node: Extract<M08ExpressionNode, { kind: "array_literal" }>, depth: number): Promise<M08TypedExpressionNode> {
    if (node.items.length === 0) throw new TypeCheckFault("type_error", "M08_EMPTY_ARRAY_TYPE_AMBIGUOUS", node.span);
    if (node.items.length > this.limits.maxCollectionItems) throw new TypeCheckFault("limit_exceeded", "M08_TYPE_CHECK_COLLECTION_LIMIT_EXCEEDED", node.span);
    const items: M08TypedExpressionNode[] = [];
    for (const item of node.items) items.push(await this.check(item, depth + 1));
    const first = items[0]!;
    if (first.nullable || first.optional || first.type.value.kind === "null" || first.type.value.kind === "array") {
      throw new TypeCheckFault("type_error", "M08_ARRAY_ITEM_TYPE_UNSUPPORTED", first.span);
    }
    if (items.some((item) => item.nullable || item.optional || !sameType(item.type, first.type))) {
      throw new TypeCheckFault("type_error", "M08_ARRAY_ITEM_TYPE_MISMATCH", node.span);
    }
    const type: M08ExpressionType = {
      typeSystemVersion: 1,
      value: { kind: "array", item: first.type.value as Exclude<M08ExpressionType["value"], { kind: "array" } | { kind: "null" }>, maxItems: Math.max(1, node.items.length) },
    };
    return { kind: "array_literal", items, span: node.span, ...inferred(type, false, false) };
  }

  private async checkFunction(node: Extract<M08ExpressionNode, { kind: "function_call" }>, depth: number): Promise<M08TypedExpressionNode> {
    const args: M08TypedExpressionNode[] = [];
    for (const argument of node.arguments) args.push(await this.check(argument, depth + 1));
    this.functionCount += 1;
    const resolution = await this.ports.resolveFunctions({
      name: node.name,
      languageVersion: M08_LANGUAGE_VERSION,
      typeSystemVersion: 1,
      registryRevision: this.pins.functionRegistryRevision,
    });
    if (resolution.status !== "resolved") throw resolutionFault(resolution.status, node.span, "function");
    if (resolution.signatures.length > 64) throw new TypeCheckFault("limit_exceeded", "M08_FUNCTION_OVERLOAD_LIMIT_EXCEEDED", node.span);
    const signatures = resolution.signatures.filter(isM08FunctionSignature);
    if (signatures.length !== resolution.signatures.length) throw new TypeCheckFault("dependency_failure", "M08_INVALID_FUNCTION_SIGNATURE_METADATA", node.span, "omitted");
    const compatible = signatures.filter((signature) =>
      signature.compatibility.languageVersions.includes(M08_LANGUAGE_VERSION) &&
      signature.compatibility.typeSystemVersions.includes(1),
    );
    if (compatible.length === 0) throw new TypeCheckFault("dependency_failure", "M08_FUNCTION_SIGNATURE_INCOMPATIBLE", node.span, "omitted");
    const matches = compatible.filter((signature) => signatureMatches(signature, args));
    if (matches.length === 0) throw new TypeCheckFault("type_error", "M08_NO_MATCHING_FUNCTION_OVERLOAD", node.span);
    if (matches.length !== 1) throw new TypeCheckFault("type_error", "M08_AMBIGUOUS_FUNCTION_OVERLOAD", node.span);
    const signature = matches[0]!;
    return { kind: "function_call", name: node.name, signature, arguments: args, span: node.span,
      ...inferred(signature.result.type, signature.result.optional, signature.result.nullable) };
  }

  private async checkUnary(node: Extract<M08ExpressionNode, { kind: "unary" }>, depth: number): Promise<M08TypedExpressionNode> {
    const operand = await this.check(node.operand, depth + 1);
    const kind = operand.type.value.kind;
    if (node.operator === "!" && kind !== "boolean") throw new TypeCheckFault("type_error", "M08_UNARY_OPERATOR_TYPE_MISMATCH", node.span);
    if ((node.operator === "+" || node.operator === "-") && kind !== "integer" && kind !== "decimal") {
      throw new TypeCheckFault("type_error", "M08_UNARY_OPERATOR_TYPE_MISMATCH", node.span);
    }
    return { kind: "unary", operator: node.operator, operand, span: node.span,
      ...inferred(operand.type, operand.optional, operand.nullable) };
  }

  private async checkBinary(node: Extract<M08ExpressionNode, { kind: "binary" }>, depth: number): Promise<M08TypedExpressionNode> {
    const left = await this.check(node.left, depth + 1);
    const right = await this.check(node.right, depth + 1);
    const leftKind = left.type.value.kind;
    const rightKind = right.type.value.kind;
    const optional = left.optional || right.optional;
    const nullable = left.nullable || right.nullable;
    let resultType: M08ExpressionType;

    if (node.operator === "&&" || node.operator === "||") {
      if (leftKind !== "boolean" || rightKind !== "boolean") throw new TypeCheckFault("type_error", "M08_BINARY_OPERATOR_TYPE_MISMATCH", node.span);
      resultType = booleanType;
    } else if (node.operator === "==" || node.operator === "!=") {
      if (leftKind === "array" || rightKind === "array") throw new TypeCheckFault("type_error", "M08_EQUALITY_TYPE_UNSUPPORTED", node.span);
      resultType = booleanType;
    } else if (isRelational(node.operator)) {
      if (!isOrderedPair(left.type, right.type)) throw new TypeCheckFault("type_error", "M08_BINARY_OPERATOR_TYPE_MISMATCH", node.span);
      resultType = booleanType;
    } else {
      resultType = arithmeticResult(node.operator, left.type, right.type, node.span);
    }
    return { kind: "binary", operator: node.operator, left, right, span: node.span,
      ...inferred(resultType, optional, nullable) };
  }

  private async checkConditional(node: Extract<M08ExpressionNode, { kind: "conditional" }>, depth: number): Promise<M08TypedExpressionNode> {
    const condition = await this.check(node.condition, depth + 1);
    const whenTrue = await this.check(node.whenTrue, depth + 1);
    const whenFalse = await this.check(node.whenFalse, depth + 1);
    if (condition.type.value.kind !== "boolean") throw new TypeCheckFault("type_error", "M08_CONDITIONAL_REQUIRES_BOOLEAN", condition.span);
    const unified = unifyBranches(whenTrue, whenFalse, node.span);
    return { kind: "conditional", condition, whenTrue, whenFalse, span: node.span,
      ...inferred(unified.type, unified.optional || whenTrue.optional || whenFalse.optional, unified.nullable || whenTrue.nullable || whenFalse.nullable) };
  }

  private expressionRootPolicy(root: M08ContextRoot, span: M08SourceSpan) {
    const policy = this.definition.roots.find((candidate) => candidate.root === root);
    if (!this.definition.allowedRoots.includes(root) || !policy || policy.availability === "forbidden" || policy.visibility !== "expression") {
      throw new TypeCheckFault("reference_error", "M08_UNDECLARED_CONTEXT_ROOT", span);
    }
    return policy;
  }

  private charge(span: M08SourceSpan): void {
    this.operations += 1;
    if (this.operations > this.limits.maxOperations) throw new TypeCheckFault("limit_exceeded", "M08_TYPE_CHECK_WORK_LIMIT_EXCEEDED", span);
  }
}

function signatureMatches(signature: M08FunctionSignature, args: readonly M08TypedExpressionNode[]): boolean {
  let minimumArity = signature.parameters.length;
  while (minimumArity > 0 && signature.parameters[minimumArity - 1]!.optional) minimumArity -= 1;
  if (signature.parameters.slice(0, minimumArity).some(({ optional }) => optional) ||
      args.length < minimumArity || args.length > signature.parameters.length) return false;
  return args.every((argument, index) => {
    const parameter = signature.parameters[index];
    if (!parameter || !isAssignableType(argument.type, parameter.type)) return false;
    if (argument.optional && !parameter.optional) return false;
    if (argument.nullable && !parameter.nullable) return false;
    return true;
  });
}

function unifyBranches(left: M08TypedExpressionNode, right: M08TypedExpressionNode, span: M08SourceSpan): M08InferredType {
  if (left.type.value.kind === "null" && right.type.value.kind !== "null") return inferred(right.type, right.optional, true);
  if (right.type.value.kind === "null" && left.type.value.kind !== "null") return inferred(left.type, left.optional, true);
  if (!sameType(left.type, right.type)) throw new TypeCheckFault("type_error", "M08_CONDITIONAL_BRANCH_TYPE_MISMATCH", span);
  return inferred(left.type, left.optional || right.optional, left.nullable || right.nullable);
}

function arithmeticResult(operator: M08BinaryOperator, left: M08ExpressionType, right: M08ExpressionType, span: M08SourceSpan): M08ExpressionType {
  const leftKind = left.value.kind;
  const rightKind = right.value.kind;
  const integerPair = leftKind === "integer" && rightKind === "integer";
  const numericPair = (leftKind === "integer" || leftKind === "decimal") && (rightKind === "integer" || rightKind === "decimal");
  if (operator === "%") {
    if (!integerPair) throw new TypeCheckFault("type_error", "M08_BINARY_OPERATOR_TYPE_MISMATCH", span);
    return integerType;
  }
  if (!numericPair) throw new TypeCheckFault("type_error", "M08_BINARY_OPERATOR_TYPE_MISMATCH", span);
  if (operator === "/") return decimalType(38, 18);
  return integerPair ? integerType : decimalType(38, 18);
}

function isOrderedPair(left: M08ExpressionType, right: M08ExpressionType): boolean {
  const leftKind = left.value.kind;
  const rightKind = right.value.kind;
  if ((leftKind === "integer" || leftKind === "decimal") && (rightKind === "integer" || rightKind === "decimal")) return true;
  if (leftKind !== rightKind) return false;
  return ["string", "date", "instant", "duration"].includes(leftKind);
}

function numberType(raw: string, span: M08SourceSpan): M08ExpressionType {
  const [whole = "", fraction] = raw.split(".");
  if (fraction === undefined) {
    if (whole.length > 38) throw new TypeCheckFault("type_error", "M08_NUMERIC_LITERAL_OUT_OF_RANGE", span);
    return integerType;
  }
  const precision = whole.length + fraction.length;
  if (precision > 38 || fraction.length > 18) throw new TypeCheckFault("type_error", "M08_NUMERIC_LITERAL_OUT_OF_RANGE", span);
  return decimalType(Math.max(1, precision), fraction.length);
}

function typeFailure(
  code: TypeCheckFailureCode,
  diagnosticCode: string,
  span: M08SourceSpan,
  maxDiagnostics: number,
  disclosure: M08Diagnostic["disclosure"] = "safe",
): M08TypeCheckResult {
  const message = disclosure === "omitted" ? "The requested expression metadata is unavailable." :
    code === "limit_exceeded" ? "The expression exceeds a type-check resource limit." :
      "The expression could not be resolved and type-checked.";
  return { ok: false, code, diagnostics: maxDiagnostics > 0 ? [{
    code: diagnosticCode,
    severity: "error",
    message,
    ...(disclosure === "omitted" ? {} : { span }),
    disclosure,
  }] : [] };
}

function resolutionFault(status: string, span: M08SourceSpan, kind: "field" | "context" | "function"): TypeCheckFault {
  if (status === "denied") return new TypeCheckFault("access_denied", "M08_REFERENCE_UNAVAILABLE", span, "omitted");
  if (status === "stale") return new TypeCheckFault("invalid_revision", "M08_STALE_SCHEMA_REFERENCE", span);
  if (status === "ambiguous") return new TypeCheckFault("reference_error", "M08_AMBIGUOUS_REFERENCE", span);
  if (status === "not_found") return new TypeCheckFault("reference_error", kind === "function" ? "M08_UNDECLARED_FUNCTION" : "M08_UNRESOLVED_REFERENCE", span);
  return new TypeCheckFault("dependency_failure", "M08_REFERENCE_DEPENDENCY_UNAVAILABLE", span, "omitted");
}

function isM08Ast(input: unknown, limits: M08ResourceBudget): input is M08ExpressionAst {
  if (!record(input) || !exactKeys(input, ["astVersion", "sourceLength", "root"]) || input.astVersion !== M08_AST_VERSION ||
      !Number.isInteger(input.sourceLength) || (input.sourceLength as number) < 0 || (input.sourceLength as number) > limits.maxSourceLength) return false;
  let count = 0;
  const visit = (node: unknown, depth: number): node is M08ExpressionNode => {
    count += 1;
    if (count > limits.maxTokens || depth > limits.maxDepth || !record(node) || !isSpan(node.span, input.sourceLength as number)) return false;
    switch (node.kind) {
      case "boolean_literal": return exactKeys(node, ["kind", "value", "span"]) && typeof node.value === "boolean";
      case "null_literal": return exactKeys(node, ["kind", "span"]);
      case "number_literal": return exactKeys(node, ["kind", "raw", "span"]) && typeof node.raw === "string" && /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(node.raw);
      case "string_literal": return exactKeys(node, ["kind", "value", "span"]) && typeof node.value === "string" && node.value.length <= limits.maxOutputBytes;
      case "reference": return exactKeys(node, ["kind", "path", "span"]) && Array.isArray(node.path) && node.path.length >= 1 && node.path.length <= 2 && node.path.every((part) => typeof part === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(part));
      case "array_literal": return exactKeys(node, ["kind", "items", "span"]) && Array.isArray(node.items) && node.items.length <= limits.maxCollectionItems && node.items.every((child) => visit(child, depth + 1));
      case "function_call": return exactKeys(node, ["kind", "name", "arguments", "span"]) && typeof node.name === "string" && /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(node.name) && Array.isArray(node.arguments) && node.arguments.length <= 64 && node.arguments.every((child) => visit(child, depth + 1));
      case "unary": return exactKeys(node, ["kind", "operator", "operand", "span"]) && ["!", "+", "-"].includes(node.operator as string) && visit(node.operand, depth + 1);
      case "binary": return exactKeys(node, ["kind", "operator", "left", "right", "span"]) && ["*", "/", "%", "+", "-", "<", "<=", ">", ">=", "==", "!=", "&&", "||"].includes(node.operator as string) && visit(node.left, depth + 1) && visit(node.right, depth + 1);
      case "conditional": return exactKeys(node, ["kind", "condition", "whenTrue", "whenFalse", "span"]) && visit(node.condition, depth + 1) && visit(node.whenTrue, depth + 1) && visit(node.whenFalse, depth + 1);
      default: return false;
    }
  };
  return visit(input.root, 1);
}

function isPins(input: unknown): input is M08TypeCheckPins {
  return record(input) && exactKeys(input, ["schemaRevision", "contextRevision", "functionRegistryRevision"]) &&
    [input.schemaRevision, input.contextRevision, input.functionRegistryRevision].every((value) => typeof value === "string" && value.length > 0 && value.length <= 128);
}

function isSpan(input: unknown, sourceLength: number): input is M08SourceSpan {
  return record(input) && exactKeys(input, ["start", "end"]) && Number.isInteger(input.start) && Number.isInteger(input.end) &&
    (input.start as number) >= 0 && (input.end as number) >= (input.start as number) && (input.end as number) <= sourceLength;
}

function sameType(left: M08ExpressionType, right: M08ExpressionType): boolean {
  return Value.Check(M08ExpressionTypeSchema, left) && Value.Check(M08ExpressionTypeSchema, right) && stableJson(left) === stableJson(right);
}

function isAssignableType(actual: M08ExpressionType, expected: M08ExpressionType): boolean {
  if (sameType(actual, expected)) return true;
  const actualValue = actual.value;
  const expectedValue = expected.value;
  if (actualValue.kind === "decimal" && expectedValue.kind === "decimal") {
    return actualValue.precision <= expectedValue.precision && actualValue.scale <= expectedValue.scale;
  }
  if (actualValue.kind === "string" && expectedValue.kind === "string") {
    return expectedValue.maxLength === undefined || (actualValue.maxLength ?? Number.MAX_SAFE_INTEGER) <= expectedValue.maxLength;
  }
  if (actualValue.kind === "money" && expectedValue.kind === "money") {
    return actualValue.currencies.every((currency) => expectedValue.currencies.includes(currency));
  }
  if (actualValue.kind === "array" && expectedValue.kind === "array") {
    return actualValue.maxItems <= expectedValue.maxItems &&
      isAssignableScalar(actualValue.item, expectedValue.item);
  }
  return false;
}

function isAssignableScalar(
  actual: Exclude<M08ExpressionType["value"], { kind: "array" } | { kind: "null" }>,
  expected: Exclude<M08ExpressionType["value"], { kind: "array" } | { kind: "null" }>,
): boolean {
  if (actual.kind !== expected.kind) return false;
  if (actual.kind === "decimal" && expected.kind === "decimal") {
    return actual.precision <= expected.precision && actual.scale <= expected.scale;
  }
  if (actual.kind === "string" && expected.kind === "string") {
    return expected.maxLength === undefined || (actual.maxLength ?? Number.MAX_SAFE_INTEGER) <= expected.maxLength;
  }
  if (actual.kind === "money" && expected.kind === "money") {
    return actual.currencies.every((currency) => expected.currencies.includes(currency));
  }
  return true;
}

function sameFieldReference(left: M08FieldReference, right: M08FieldReference): boolean {
  return left.owner === right.owner && left.objectId === right.objectId && left.objectRevision === right.objectRevision &&
    left.fieldId === right.fieldId && left.fieldRevision === right.fieldRevision &&
    stableJson(left.relationshipPath ?? []) === stableJson(right.relationshipPath ?? []);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (record(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

function hasTypeCheckInputKeys(input: Record<string, unknown>): boolean {
  const keys = Object.keys(input);
  return ["ast", "contextDefinition", "pins", "limits", "ports"].every((key) => keys.includes(key)) &&
    keys.every((key) => ["ast", "contextDefinition", "pins", "limits", "expectedResult", "ports"].includes(key));
}

function isExpectedResult(input: unknown): input is M08ExpectedResult {
  return record(input) && exactKeys(input, ["type", "optional", "nullable"]) &&
    isM08ExpressionType(input.type) && typeof input.optional === "boolean" && typeof input.nullable === "boolean";
}

function resultMatches(actual: M08InferredType, expected: M08ExpectedResult): boolean {
  if (actual.optional && !expected.optional) return false;
  if (actual.nullable && !expected.nullable) return false;
  if (actual.type.value.kind === "null") return expected.nullable;
  return isAssignableType(actual.type, expected.type);
}

function isTypeResolutionPorts(input: unknown): input is M08TypeResolutionPorts {
  return record(input) && ["authorizeDefinition", "resolveField", "resolveContextReference", "resolveFunctions"]
    .every((key) => typeof input[key] === "function");
}

function inferred(type: M08ExpressionType, optional: boolean, nullable: boolean): M08InferredType {
  return { type, optional, nullable };
}

function scalarType(kind: "boolean" | "integer" | "instant" | "null"): M08ExpressionType {
  return { typeSystemVersion: 1, value: { kind } };
}
function decimalType(precision: number, scale: number): M08ExpressionType {
  return { typeSystemVersion: 1, value: { kind: "decimal", precision, scale } };
}
function stringType(length: number): M08ExpressionType {
  return { typeSystemVersion: 1, value: { kind: "string", maxLength: Math.max(1, length) } };
}

const booleanType = scalarType("boolean");
const integerType = scalarType("integer");
const instantType = scalarType("instant");
const nullType = scalarType("null");
const zeroSpan = { start: 0, end: 0 } as const;

function isRelational(operator: M08BinaryOperator): boolean {
  return operator === "<" || operator === "<=" || operator === ">" || operator === ">=";
}

function isContextRoot(value: string | undefined): value is M08ContextRoot {
  return value === "record" || value === "previous_record" || value === "actor" || value === "evaluation_time" || value === "variables" || value === "parameters";
}

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function exactKeys(input: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(input).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(input, key));
}
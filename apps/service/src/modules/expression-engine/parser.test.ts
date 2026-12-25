import { describe, expect, it } from "vitest";
import { M08_AST_VERSION, parseM08Expression, type M08ExpressionNode } from "./parser.js";

const limits = {
  maxSourceLength: 4_096,
  maxTokens: 512,
  maxDepth: 64,
  maxReferences: 128,
  maxOperations: 10_000,
  maxCollectionItems: 128,
  maxOutputBytes: 16_384,
  maxDiagnostics: 8,
  maxBatchCases: 20,
};

function parse(source: string) {
  const result = parseM08Expression(source, limits);
  if (!result.ok) throw new Error(`Expected parse success, got ${result.diagnostics[0]?.code ?? result.code}`);
  return result.ast.root;
}

function failure(source: unknown, budget = limits) {
  const result = parseM08Expression(source, budget);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected parse failure");
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject({
    severity: "error",
    disclosure: "safe",
    span: { start: expect.any(Number), end: expect.any(Number) },
  });
  expect(result.diagnostics[0]!.span!.end).toBeGreaterThanOrEqual(result.diagnostics[0]!.span!.start);
  if (typeof source === "string" && source.length > 0) {
    expect(result.diagnostics[0]!.message).not.toContain(source);
  }
  return result;
}

function binary(node: M08ExpressionNode, operator: string): Extract<M08ExpressionNode, { kind: "binary" }> {
  expect(node.kind).toBe("binary");
  if (node.kind !== "binary") throw new Error("Expected binary node");
  expect(node.operator).toBe(operator);
  return node;
}

describe("M08-05 bounded expression parser", () => {
  it("returns a versioned typed AST with UTF-16 source spans", () => {
    const result = parseM08Expression('record.score + 2.5', limits);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast).toMatchObject({ astVersion: M08_AST_VERSION, sourceLength: 18 });
    expect(result.ast.root).toMatchObject({
      kind: "binary",
      operator: "+",
      span: { start: 0, end: 18 },
      left: { kind: "reference", path: ["record", "score"], span: { start: 0, end: 12 } },
      right: { kind: "number_literal", raw: "2.5", span: { start: 15, end: 18 } },
    });
  });

  it("respects precedence and left/right associativity", () => {
    const precedence = binary(parse("1 + 2 * 3"), "+");
    expect(precedence.right).toMatchObject({ kind: "binary", operator: "*" });
    const subtraction = binary(parse("10 - 3 - 2"), "-");
    expect(subtraction.left).toMatchObject({ kind: "binary", operator: "-" });
    const unary = parse("!-2");
    expect(unary).toMatchObject({ kind: "unary", operator: "!", operand: { kind: "unary", operator: "-" } });
    const conditional = parse("a ? b : c ? d : e");
    expect(conditional).toMatchObject({ kind: "conditional", whenFalse: { kind: "conditional" } });
    expect(parse("(a < b) < c")).toMatchObject({ kind: "binary", operator: "<" });
  });

  it("parses literals, explicit references, arrays, and namespaced function calls", () => {
    expect(parse('true && !false')).toMatchObject({ kind: "binary", left: { kind: "boolean_literal", value: true } });
    expect(parse('null')).toMatchObject({ kind: "null_literal" });
    expect(parse('"line\\nquote\\\""')).toMatchObject({ kind: "string_literal", value: 'line\nquote"' });
    expect(parse("variables.discount")).toMatchObject({ kind: "reference", path: ["variables", "discount"] });
    expect(parse("core.math.round(1, 2)")).toMatchObject({
      kind: "function_call",
      name: "core.math.round",
      arguments: [{ kind: "number_literal", raw: "1" }, { kind: "number_literal", raw: "2" }],
    });
    expect(parse("[1, 2, 3]")).toMatchObject({ kind: "array_literal", items: [{ raw: "1" }, { raw: "2" }, { raw: "3" }] });
  });

  it("rejects malformed, unsupported, ambiguous, and trailing syntax with safe diagnostics", () => {
    for (const source of [
      "",
      "1; 2",
      "a < b < c",
      "a == b == c",
      "record.owner.name",
      "customer.name",
      "1e3",
      "01",
      "1.",
      '"unterminated',
      '"bad\\x"',
      '"raw\nnewline"',
      "f(1,)",
      "[1,]",
      "a ? b",
    ]) {
      const result = failure(source);
      expect(result.diagnostics[0]!.code).toMatch(/^M08_[A-Z0-9_]+$/);
    }
  });

  it("enforces source, token, nesting, reference, collection, and work limits", () => {
    expect(failure("12345", { ...limits, maxSourceLength: 4 })).toMatchObject({ code: "limit_exceeded" });
    expect(failure("1 + 2", { ...limits, maxTokens: 2 })).toMatchObject({ code: "limit_exceeded" });
    expect(failure("((((1))))", { ...limits, maxDepth: 3 })).toMatchObject({ code: "limit_exceeded" });
    expect(failure("a + b", { ...limits, maxReferences: 1 })).toMatchObject({ code: "limit_exceeded" });
    expect(failure("[1, 2]", { ...limits, maxCollectionItems: 1 })).toMatchObject({ code: "limit_exceeded" });
    expect(failure("1 + 2", { ...limits, maxOperations: 1 })).toMatchObject({ code: "limit_exceeded" });
    expect(parseM08Expression("1", { ...limits, maxTokens: 0 })).toMatchObject({ ok: false, code: "syntax_error" });
  });

  it("terminates predictably for bounded generated inputs without throwing", () => {
    const atoms = ["a", "true", "null", "12", '"x"', "[1,2]", "f(a)", "(", ")", "?", ":"];
    for (let seed = 0; seed < 400; seed += 1) {
      let state = seed + 1;
      let source = "";
      const count = seed % 24;
      for (let index = 0; index < count; index += 1) {
        state = (state * 48271) % 2_147_483_647;
        source += `${atoms[state % atoms.length]} `;
      }
      expect(() => parseM08Expression(source, { ...limits, maxSourceLength: 256, maxTokens: 64, maxDepth: 16, maxOperations: 512 })).not.toThrow();
    }
  });
});

import { Value } from "typebox/value";
import {
  M08ResourceBudgetSchema,
  type M08Diagnostic,
  type M08ResourceBudget,
  type M08SourceSpan,
} from "./contracts.js";

/** Internal parser/AST compatibility version; not a public wire or persistence format. */
export const M08_AST_VERSION = "m08.ast.v1" as const;

export type M08UnaryOperator = "!" | "+" | "-";
export type M08BinaryOperator =
  | "*" | "/" | "%" | "+" | "-"
  | "<" | "<=" | ">" | ">=" | "==" | "!="
  | "&&" | "||";

interface M08AstNodeBase {
  readonly span: M08SourceSpan;
}

export type M08ExpressionNode =
  | (M08AstNodeBase & { readonly kind: "boolean_literal"; readonly value: boolean })
  | (M08AstNodeBase & { readonly kind: "null_literal" })
  | (M08AstNodeBase & { readonly kind: "number_literal"; readonly raw: string })
  | (M08AstNodeBase & { readonly kind: "string_literal"; readonly value: string })
  | (M08AstNodeBase & { readonly kind: "reference"; readonly path: readonly string[] })
  | (M08AstNodeBase & { readonly kind: "array_literal"; readonly items: readonly M08ExpressionNode[] })
  | (M08AstNodeBase & { readonly kind: "function_call"; readonly name: string; readonly arguments: readonly M08ExpressionNode[] })
  | (M08AstNodeBase & { readonly kind: "unary"; readonly operator: M08UnaryOperator; readonly operand: M08ExpressionNode })
  | (M08AstNodeBase & { readonly kind: "binary"; readonly operator: M08BinaryOperator; readonly left: M08ExpressionNode; readonly right: M08ExpressionNode })
  | (M08AstNodeBase & { readonly kind: "conditional"; readonly condition: M08ExpressionNode; readonly whenTrue: M08ExpressionNode; readonly whenFalse: M08ExpressionNode });

export interface M08ExpressionAst {
  readonly astVersion: typeof M08_AST_VERSION;
  readonly sourceLength: number;
  readonly root: M08ExpressionNode;
}

export type M08ParseResult =
  | { readonly ok: true; readonly ast: M08ExpressionAst }
  | { readonly ok: false; readonly code: "syntax_error" | "limit_exceeded"; readonly diagnostics: readonly M08Diagnostic[] };

type TokenKind = "identifier" | "number" | "string" | "boolean_literal" | "null_literal" | "operator" | "punctuation" | "eof";
interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly value?: string | boolean;
  readonly span: M08SourceSpan;
}

const ROOT_NAMES = new Set(["record", "previous_record", "actor", "evaluation_time", "variables", "parameters"]);
const NON_ASSOCIATIVE_PRECEDENCE = new Set([4, 5]);
const BINARY_PRECEDENCE: Readonly<Record<M08BinaryOperator, number>> = {
  "||": 2,
  "&&": 3,
  "==": 4,
  "!=": 4,
  "<": 5,
  "<=": 5,
  ">": 5,
  ">=": 5,
  "+": 6,
  "-": 6,
  "*": 7,
  "/": 7,
  "%": 7,
};
const OPERATOR_TEXT = ["&&", "||", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "!"] as const;

class ParseFault {
  constructor(
    readonly code: string,
    readonly category: "syntax_error" | "limit_exceeded",
    readonly span: M08SourceSpan,
  ) {}
}

/**
 * Parse the closed M08 expression grammar without evaluating or resolving names.
 * Spans are zero-based UTF-16 offsets into the original source. Parsing is bounded
 * by source length, token count, nesting depth, and a deterministic work budget.
 */
export function parseM08Expression(sourceInput: unknown, limitsInput: unknown): M08ParseResult {
  if (typeof sourceInput !== "string" || !Value.Check(M08ResourceBudgetSchema, limitsInput)) {
    return failure("syntax_error", "M08_INVALID_PARSE_INPUT", { start: 0, end: 0 }, 1);
  }
  const limits = limitsInput as M08ResourceBudget;
  if (sourceInput.length > limits.maxSourceLength) {
    return failure("limit_exceeded", "M08_SOURCE_LENGTH_LIMIT_EXCEEDED", {
      start: limits.maxSourceLength,
      end: limits.maxSourceLength,
    }, limits.maxDiagnostics);
  }

  try {
    const parser = new Parser(sourceInput, limits);
    const root = parser.parse();
    return { ok: true, ast: { astVersion: M08_AST_VERSION, sourceLength: sourceInput.length, root } };
  } catch (error) {
    if (error instanceof ParseFault) {
      return failure(error.category, error.code, error.span, limits.maxDiagnostics);
    }
    // Never return parser implementation details, input text, or host stack traces.
    return failure("syntax_error", "M08_SYNTAX_ERROR", { start: 0, end: 0 }, limits.maxDiagnostics);
  }
}

function failure(
  category: "syntax_error" | "limit_exceeded",
  code: string,
  span: M08SourceSpan,
  maxDiagnostics: number,
): M08ParseResult {
  const diagnostic: M08Diagnostic = {
    code,
    severity: "error",
    message: category === "limit_exceeded" ? "The expression exceeds a parser resource limit." : "The expression could not be parsed.",
    span,
    disclosure: "safe",
  };
  return { ok: false, code: category, diagnostics: maxDiagnostics > 0 ? [diagnostic] : [] };
}

class Parser {
  private readonly tokens: Token[];
  private cursor = 0;
  private operations: number;
  private depth = 0;
  private references = 0;
  private readonly grouped = new WeakSet<M08ExpressionNode>();

  constructor(private readonly source: string, private readonly limits: M08ResourceBudget) {
    const lexer = new Lexer(source, limits);
    this.tokens = lexer.tokenize();
    this.operations = lexer.workCount();
  }

  parse(): M08ExpressionNode {
    const expression = this.parseExpression(0);
    const trailing = this.peek();
    if (trailing.kind !== "eof") this.fail("M08_TRAILING_TOKEN", trailing.span);
    return expression;
  }

  private parseExpression(minimumPrecedence: number): M08ExpressionNode {
    this.enter(this.peek().span);
    try {
      let left = this.parsePrefix();
      while (true) {
        const token = this.peek();
        if (token.text === "?" && minimumPrecedence <= 1) {
          this.consume();
          const whenTrue = this.parseExpression(0);
          this.expect(":", "M08_EXPECTED_CONDITIONAL_COLON");
          const whenFalse = this.parseExpression(1);
          left = { kind: "conditional", condition: left, whenTrue, whenFalse, span: joinSpans(left.span, whenFalse.span) };
          continue;
        }
        if (!isBinaryOperator(token.text)) break;
        const precedence = BINARY_PRECEDENCE[token.text];
        if (precedence < minimumPrecedence) break;
        if (NON_ASSOCIATIVE_PRECEDENCE.has(precedence) && this.isUnparenthesizedOperatorAt(left, precedence)) {
          this.fail("M08_NON_ASSOCIATIVE_OPERATOR_CHAIN", token.span);
        }
        this.consume();
        const right = this.parseExpression(precedence + 1);
        left = {
          kind: "binary",
          operator: token.text,
          left,
          right,
          span: joinSpans(left.span, right.span),
        };
        this.charge(token.span);
      }
      return left;
    } finally {
      this.depth -= 1;
    }
  }

  private parsePrefix(): M08ExpressionNode {
    const token = this.peek();
    if (token.text === "!" || token.text === "+" || token.text === "-") {
      this.consume();
      this.enter(token.span);
      let operand: M08ExpressionNode;
      try {
        operand = this.parsePrefix();
      } finally {
        this.depth -= 1;
      }
      this.charge(token.span);
      return { kind: "unary", operator: token.text, operand, span: joinSpans(token.span, operand.span) };
    }
    if (token.kind === "boolean_literal") {
      this.consume();
      return { kind: "boolean_literal", value: token.value as boolean, span: token.span };
    }
    if (token.kind === "null_literal") {
      this.consume();
      return { kind: "null_literal", span: token.span };
    }
    if (token.kind === "number") {
      this.consume();
      return { kind: "number_literal", raw: token.text, span: token.span };
    }
    if (token.kind === "string") {
      this.consume();
      return { kind: "string_literal", value: token.value as string, span: token.span };
    }
    if (token.kind === "identifier") return this.parseIdentifierExpression();
    if (token.text === "(") {
      const opening = this.consume();
      const expression = this.parseExpression(0);
      const closing = this.expect(")", "M08_EXPECTED_CLOSING_PARENTHESIS");
      const grouped: M08ExpressionNode = { ...expression, span: joinSpans(opening.span, closing.span) } as M08ExpressionNode;
      this.grouped.add(grouped);
      return grouped;
    }
    if (token.text === "[") return this.parseArrayLiteral();
    if (token.kind === "eof") this.fail("M08_EXPECTED_EXPRESSION", token.span);
    this.fail("M08_UNSUPPORTED_SYNTAX", token.span);
  }

  private parseIdentifierExpression(): M08ExpressionNode {
    const first = this.consume();
    const functionParts = [first.text];
    while (this.peek().text === "." && this.tokens[this.cursor + 1]?.kind === "identifier") {
      this.consume();
      functionParts.push(this.consume().text);
    }
    if (this.peek().text === "(") {
      this.consume();
      const args: M08ExpressionNode[] = [];
      if (this.peek().text !== ")") {
        do {
          args.push(this.parseExpression(0));
          if (this.peek().text !== ",") break;
          this.consume();
          if (this.peek().text === ")") this.fail("M08_EXPECTED_FUNCTION_ARGUMENT", this.peek().span);
        } while (true);
      }
      const closing = this.expect(")", "M08_EXPECTED_CLOSING_PARENTHESIS");
      return { kind: "function_call", name: functionParts.join("."), arguments: args, span: joinSpans(first.span, closing.span) };
    }

    if (functionParts.length > 2 || (functionParts.length > 1 && !ROOT_NAMES.has(first.text))) {
      this.fail("M08_UNSUPPORTED_PROPERTY_ACCESS", joinSpans(first.span, this.tokens[this.cursor - 1]!.span));
    }

    const path = [first.text];
    if (functionParts.length > 1) {
      const member = this.peek();
      path.push(functionParts[1]!);
      if (this.peek().text === ".") this.fail("M08_UNSUPPORTED_PROPERTY_ACCESS", this.peek().span);
      this.countReference(member.span);
      return { kind: "reference", path, span: joinSpans(first.span, this.tokens[this.cursor - 1]!.span) };
    }
    this.countReference(first.span);
    return { kind: "reference", path, span: first.span };
  }

  private parseArrayLiteral(): M08ExpressionNode {
    const opening = this.consume();
    const items: M08ExpressionNode[] = [];
    if (this.peek().text !== "]") {
      do {
        items.push(this.parseExpression(0));
        if (items.length > this.limits.maxCollectionItems) {
          throw new ParseFault("M08_COLLECTION_LITERAL_LIMIT_EXCEEDED", "limit_exceeded", items[items.length - 1]!.span);
        }
        if (this.peek().text !== ",") break;
        this.consume();
        if (this.peek().text === "]") this.fail("M08_EXPECTED_ARRAY_ITEM", this.peek().span);
      } while (true);
    }
    const closing = this.expect("]", "M08_EXPECTED_CLOSING_BRACKET");
    return { kind: "array_literal", items, span: joinSpans(opening.span, closing.span) };
  }

  private isUnparenthesizedOperatorAt(node: M08ExpressionNode, precedence: number): boolean {
    if (this.grouped.has(node)) return false;
    return node.kind === "binary" && BINARY_PRECEDENCE[node.operator] === precedence;
  }

  private countReference(span: M08SourceSpan): void {
    this.references += 1;
    if (this.references > this.limits.maxReferences) {
      throw new ParseFault("M08_REFERENCE_LIMIT_EXCEEDED", "limit_exceeded", span);
    }
  }

  private enter(span: M08SourceSpan): void {
    this.depth += 1;
    this.charge(span);
    if (this.depth > this.limits.maxDepth) {
      throw new ParseFault("M08_PARSE_DEPTH_LIMIT_EXCEEDED", "limit_exceeded", span);
    }
  }

  private charge(span: M08SourceSpan): void {
    this.operations += 1;
    if (this.operations > this.limits.maxOperations) {
      throw new ParseFault("M08_PARSE_WORK_LIMIT_EXCEEDED", "limit_exceeded", span);
    }
  }

  private peek(): Token {
    return this.tokens[this.cursor] ?? this.tokens[this.tokens.length - 1]!;
  }

  private consume(): Token {
    const token = this.peek();
    this.cursor += 1;
    this.charge(token.span);
    return token;
  }

  private expect(text: string, code: string): Token {
    const token = this.peek();
    if (token.text !== text) this.fail(code, token.span);
    return this.consume();
  }

  private fail(code: string, span: M08SourceSpan): never {
    throw new ParseFault(code, "syntax_error", span);
  }
}

class Lexer {
  private position = 0;
  private tokenCount = 0;
  private work = 0;

  constructor(private readonly source: string, private readonly limits: M08ResourceBudget) {}

  workCount(): number {
    return this.work;
  }

  tokenize(): Token[] {
    const tokens: Token[] = [];
    while (this.position < this.source.length) {
      this.charge({ start: this.position, end: this.position + 1 });
      const current = this.source[this.position]!;
      if (isWhitespace(current)) {
        this.position += 1;
        continue;
      }
      const start = this.position;
      let token: Token;
      if (isIdentifierStart(current)) token = this.readIdentifier();
      else if (isDigit(current)) token = this.readNumber();
      else if (current === '"') token = this.readString();
      else token = this.readPunctuationOrOperator();
      this.tokenCount += 1;
      if (this.tokenCount > this.limits.maxTokens) {
        throw new ParseFault("M08_TOKEN_LIMIT_EXCEEDED", "limit_exceeded", { start, end: this.position });
      }
      tokens.push(token);
    }
    tokens.push({ kind: "eof", text: "", span: { start: this.source.length, end: this.source.length } });
    return tokens;
  }

  private readIdentifier(): Token {
    const start = this.position++;
    while (this.position < this.source.length && isIdentifierContinue(this.source[this.position]!)) this.position += 1;
    const text = this.source.slice(start, this.position);
    if (text === "true" || text === "false") {
      return { kind: "boolean_literal", text, value: text === "true", span: { start, end: this.position } } as Token;
    }
    if (text === "null") return { kind: "null_literal", text, span: { start, end: this.position } } as Token;
    return { kind: "identifier", text, span: { start, end: this.position } };
  }

  private readNumber(): Token {
    const start = this.position;
    if (this.source[this.position] === "0" && isDigit(this.source[this.position + 1] ?? "")) {
      this.position += 1;
      throw new ParseFault("M08_INVALID_NUMBER_LITERAL", "syntax_error", { start, end: this.position + 1 });
    }
    while (isDigit(this.source[this.position] ?? "")) this.position += 1;
    if (this.source[this.position] === ".") {
      this.position += 1;
      if (!isDigit(this.source[this.position] ?? "")) {
        throw new ParseFault("M08_INVALID_NUMBER_LITERAL", "syntax_error", { start, end: this.position });
      }
      while (isDigit(this.source[this.position] ?? "")) this.position += 1;
    }
    return { kind: "number", text: this.source.slice(start, this.position), span: { start, end: this.position } };
  }

  private readString(): Token {
    const start = this.position++;
    let escaped = false;
    while (this.position < this.source.length) {
      const character = this.source[this.position]!;
      if (!escaped && character === '"') {
        this.position += 1;
        const raw = this.source.slice(start, this.position);
        try {
          const value: unknown = JSON.parse(raw);
          if (typeof value !== "string") throw new Error();
          return { kind: "string", text: raw, value, span: { start, end: this.position } };
        } catch {
          throw new ParseFault("M08_INVALID_STRING_ESCAPE", "syntax_error", { start, end: this.position });
        }
      }
      if (!escaped && character.charCodeAt(0) < 0x20) {
        throw new ParseFault("M08_INVALID_STRING_ESCAPE", "syntax_error", { start, end: this.position + 1 });
      }
      if (!escaped && character === "\\") escaped = true;
      else escaped = false;
      this.position += 1;
    }
    throw new ParseFault("M08_UNTERMINATED_STRING", "syntax_error", { start, end: this.source.length });
  }

  private readPunctuationOrOperator(): Token {
    const start = this.position;
    const operator = OPERATOR_TEXT.find((candidate) => this.source.startsWith(candidate, this.position));
    if (operator) {
      this.position += operator.length;
      return { kind: "operator", text: operator, span: { start, end: this.position } };
    }
    const character = this.source[this.position]!;
    if ("()[],.? :".includes(character) && character !== " ") {
      this.position += 1;
      return { kind: "punctuation", text: character, span: { start, end: this.position } };
    }
    throw new ParseFault("M08_INVALID_CHARACTER", "syntax_error", { start, end: start + 1 });
  }

  private charge(span: M08SourceSpan): void {
    this.work += 1;
    if (this.work > this.limits.maxOperations) {
      throw new ParseFault("M08_PARSE_WORK_LIMIT_EXCEEDED", "limit_exceeded", span);
    }
  }
}

function isBinaryOperator(text: string): text is M08BinaryOperator {
  return Object.prototype.hasOwnProperty.call(BINARY_PRECEDENCE, text);
}

function isWhitespace(value: string): boolean {
  return value === " " || value === "\t" || value === "\n" || value === "\r";
}

function isDigit(value: string): boolean {
  return value >= "0" && value <= "9";
}

function isIdentifierStart(value: string): boolean {
  return (value >= "a" && value <= "z") || (value >= "A" && value <= "Z") || value === "_";
}

function isIdentifierContinue(value: string): boolean {
  return isIdentifierStart(value) || isDigit(value);
}

function joinSpans(left: M08SourceSpan, right: M08SourceSpan): M08SourceSpan {
  return { start: left.start, end: right.end };
}

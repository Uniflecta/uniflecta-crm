import { describe, expect, it, vi } from "vitest";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import { createOperationContext } from "../../security/operation-context.js";
import {
  M05RuleDependencyUnavailableError,
  normalizeM05FieldDefinition,
  normalizeM05ExpressionRule,
  resolveM05FieldChoices,
  validateM05Values,
  type M05ExpressionRuleOperations,
  type M05FieldDefinition,
  type M05SchemaRevisionSnapshot,
} from "./index.js";

const schemaId = "00000000-0000-4000-8000-000000000001";
const revisionId = "00000000-0000-4000-8000-000000000002";
const fieldId = "00000000-0000-4000-8000-000000000011";
const sourceId = "00000000-0000-4000-8000-000000000012";
const actor = {
  contractVersion: "m09.v1" as const,
  issuer: "test-issuer",
  subjectId: "subject",
  actorId: "00000000-0000-4000-8000-000000000021",
  tenantId: "00000000-0000-4000-8000-000000000022",
  membershipId: "00000000-0000-4000-8000-000000000023",
};
const context = createOperationContext("m05-rules-test", actor);
const expression = { owner: "crm", id: "rule.options", revision: "4" };
const rule = { version: 1 as const, definition: expression, dependencies: [sourceId] };

function field(id: string, key: string, typeKey: string, typeConfiguration: Record<string, unknown>, extras: Record<string, unknown> = {}): M05FieldDefinition {
  const normalized = normalizeM05FieldDefinition({
    fieldKey: key,
    typeKey,
    typeConfiguration,
    required: false,
    readOnly: false,
    writeOnce: false,
    hiddenByDefault: false,
    localizations: [{ locale: "en", label: key }],
    ...extras,
  }, "crm");
  return { schemaId, schemaRevision: 7, fieldId: id, ...normalized, protected: false, deprecated: false } as M05FieldDefinition;
}

function snapshot(fields: M05FieldDefinition[]): M05SchemaRevisionSnapshot {
  return {
    revision: { id: revisionId, schemaId, revision: 7, status: "published", version: 1 },
    fields,
    valid: true,
    issues: [],
  };
}

function policy(options: { readonly deny?: string } = {}): AuthorizationPolicy {
  return {
    async isAllowed() { return true; },
    async decideField(_actor, input) {
      return {
        contractVersion: "m09.v1",
        field: input.field,
        operation: input.operation,
        effect: options.deny === input.field ? "deny" : "allow",
        reason: options.deny === input.field ? "explicit_deny" : "allowed",
      };
    },
  };
}

function adapters(choices: readonly string[], required = false): M05ExpressionRuleOperations {
  return {
    async validateDefinition() { return true; },
    async evaluateBoolean() { return required; },
    async evaluateChoiceIds() { return choices; },
  };
}

describe("M05 dynamic choices and conditional rules", () => {
  it("normalizes typed opaque expression references and rejects executable payloads", () => {
    expect(normalizeM05ExpressionRule({ version: 1, definition: expression, dependencies: [sourceId.toUpperCase()] }))
      .toEqual({ version: 1, definition: expression, dependencies: [sourceId] });
    expect(() => normalizeM05ExpressionRule({ ...rule, source: "return true" })).toThrow();
    expect(() => normalizeM05ExpressionRule({ ...rule, dependencies: [sourceId, sourceId] })).toThrow();
  });

  it("resolves static choices deterministically against a pinned published revision", async () => {
    const select = field(fieldId, "status", "single_select", { options: ["z", "a"] });
    const result = await resolveM05FieldChoices({
      context, policy: policy(), schema: snapshot([select]), schemaId, revision: 7, fieldId,
    });
    expect(result).toMatchObject({ revisionId, revision: 7, fieldId, options: ["z", "a"] });
    await expect(resolveM05FieldChoices({
      context, policy: policy(), schema: snapshot([select]), schemaId, revision: 8, fieldId,
    })).rejects.toBeInstanceOf(M05RuleDependencyUnavailableError);
  });

  it("dynamic results only filter the pinned allowlist and ignore client-provided options", async () => {
    const select = field(fieldId, "status", "single_select", { options: ["z", "a"] }, { choiceRule: rule });
    const schema = snapshot([field(sourceId, "region", "text", {}), select]);
    const operation = adapters(["a"]);
    const result = await resolveM05FieldChoices({
      context, policy: policy(), schema, schemaId, revision: 7, fieldId, recordValues: { [sourceId]: "west" }, rules: operation,
    });
    expect(result.options).toEqual(["a"]);
    await expect(resolveM05FieldChoices({
      context, policy: policy(), schema, schemaId, revision: 7, fieldId,
      recordValues: { [sourceId]: "west" }, rules: adapters(["client-injected"]),
    })).rejects.toBeInstanceOf(M05RuleDependencyUnavailableError);
  });

  it("authorizes every dependency before projecting values and fails closed on inaccessible inputs", async () => {
    const select = field(fieldId, "status", "single_select", { options: ["a"] }, { choiceRule: rule });
    const schema = snapshot([field(sourceId, "region", "text", {}), select]);
    const evaluate = vi.fn(async () => ["a"]);
    const operations = { ...adapters(["a"]), evaluateChoiceIds: evaluate };
    await expect(resolveM05FieldChoices({
      context, policy: policy({ deny: sourceId }), schema, schemaId, revision: 7, fieldId,
      recordValues: { [sourceId]: "secret" }, rules: operations,
    })).rejects.toBeInstanceOf(M05RuleDependencyUnavailableError);
    expect(evaluate).not.toHaveBeenCalled();

    const getter = vi.fn(() => "must-not-run");
    const unsafeRecord = Object.defineProperty({}, sourceId, { enumerable: true, get: getter });
    await expect(resolveM05FieldChoices({
      context, policy: policy(), schema, schemaId, revision: 7, fieldId,
      recordValues: unsafeRecord, rules: operations,
    })).rejects.toBeInstanceOf(M05RuleDependencyUnavailableError);
    expect(getter).not.toHaveBeenCalled();
  });

  it("revalidates submitted selections and enforces conditional requiredness through M08", async () => {
    const select = field(fieldId, "status", "single_select", { options: ["a", "b"] }, {
      choiceRule: rule,
      requiredRule: { version: 1, definition: { owner: "crm", id: "rule.required", revision: "2" }, dependencies: [sourceId] },
    });
    const schema = snapshot([field(sourceId, "region", "text", {}), select]);
    const input = {
      context,
      policy: policy(),
      schema,
      schemaId,
      revision: 7,
      operation: "create" as const,
      values: { region: "west", status: "b" },
      rules: adapters(["a"], true),
    };
    const invalidChoice = await validateM05Values(input);
    expect(invalidChoice.issues.map(({ ruleId }) => ruleId)).toContain("choice.not_permitted");
    expect(invalidChoice.issues.map(({ ruleId }) => ruleId)).not.toContain("field.conditionally_required");

    const missingChoice = await validateM05Values({ ...input, values: { region: "west" } });
    expect(missingChoice.issues.map(({ ruleId }) => ruleId)).toContain("field.conditionally_required");
  });

  it("fails closed when M08 is missing, rejects invalid output, and handles changed dependencies on update", async () => {
    const select = field(fieldId, "status", "single_select", { options: ["a", "b"] }, { choiceRule: rule });
    const schema = snapshot([field(sourceId, "region", "text", {}), select]);
    await expect(validateM05Values({
      context, policy: policy(), schema, schemaId, revision: 7, operation: "create",
      values: { region: "west", status: "a" },
    })).rejects.toBeInstanceOf(M05RuleDependencyUnavailableError);

    const malformed = adapters(["outside-allowlist"]);
    await expect(validateM05Values({
      context, policy: policy(), schema, schemaId, revision: 7, operation: "create",
      values: { region: "west", status: "a" }, rules: malformed,
    })).rejects.toBeInstanceOf(M05RuleDependencyUnavailableError);

    const update = await validateM05Values({
      context, policy: policy(), schema, schemaId, revision: 7, operation: "update",
      values: { region: "west" }, recordValues: { [fieldId]: "b", [sourceId]: "east" }, rules: adapters(["a"]),
    });
    expect(update.issues.map(({ ruleId }) => ruleId)).toContain("choice.not_permitted");
  });
});

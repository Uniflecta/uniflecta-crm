import { describe, expect, it } from "vitest";
import {
  M08ContextDefinitionSchema,
  M08ContextProjectionSchema,
  M08ExpressionTypeSchema,
  M08ExpressionValueSchema,
  M08FieldResolutionRequestSchema,
  M08FunctionSignatureSchema,
  type M08ContextDefinition,
  isM08ExpressionType,
  isM08FunctionSignature,
  validateM08ContextDefinition,
  validateM08ContextProjection,
} from "./context-contracts.js";

const decimalType = {
  typeSystemVersion: 1,
  value: { kind: "decimal", precision: 12, scale: 2 },
} as const;

const definition = {
  contextSchemaVersion: "m08.context.v1",
  typeSystemVersion: 1,
  consumer: "m05.calculated-field",
  allowedRoots: ["record", "variables", "parameters", "actor"],
  roots: [
    { root: "record", availability: "required", visibility: "expression", mutability: "read_only" },
    { root: "variables", availability: "optional", visibility: "expression", mutability: "read_only" },
    { root: "parameters", availability: "optional", visibility: "expression", mutability: "read_only" },
    { root: "actor", availability: "optional", visibility: "internal", mutability: "read_only" },
  ],
  variables: [
    { id: "discount", type: decimalType, optional: false, nullable: true, visibility: "expression", mutability: "read_only" },
  ],
  parameters: [],
  fieldReferences: [
    {
      contextRoot: "record",
      reference: {
        owner: "m04",
        objectId: "lead",
        objectRevision: "5",
        fieldId: "score",
        fieldRevision: "3",
      },
    },
  ],
} as const satisfies M08ContextDefinition;

describe("M08-04 typed context and function contracts", () => {
  it("accepts only versioned closed expression types and bounded scalar values", () => {
    expect(isM08ExpressionType(decimalType)).toBe(true);
    expect(isM08ExpressionType({ typeSystemVersion: 2, value: { kind: "boolean" } })).toBe(false);
    expect(isM08ExpressionType({ typeSystemVersion: 1, value: { kind: "object", properties: {} } })).toBe(false);
    expect(isM08ExpressionType({ typeSystemVersion: 1, value: { kind: "decimal", precision: 2, scale: 3 } })).toBe(false);
    expect(isM08ExpressionType({ typeSystemVersion: 1, value: { kind: "array", item: { kind: "null" }, maxItems: 10 } })).toBe(false);
    expect(isM08ExpressionType({ ...decimalType, arbitrary: "extra" })).toBe(false);

    expect(M08ExpressionValueSchema).toBeDefined();
    expect(M08ExpressionValueSchema).toBeDefined();
    expect(M08ExpressionTypeSchema).toBeDefined();
  });

  it("keeps optionality independent from nullability and validates declared values", () => {
    expect(validateM08ContextDefinition(definition)).toBe(true);
    const projection = {
      projectionVersion: "projection.v1",
      schemaVersion: "schema.v5",
      roots: [
        { root: "record", bindings: [] },
        { root: "variables", bindings: [{ id: "discount", value: { kind: "null" } }] },
      ],
    };
    expect(validateM08ContextProjection(projection, definition)).toBe(true);
    expect(validateM08ContextProjection({ ...projection, roots: [{ root: "variables", bindings: [] }] }, definition)).toBe(false);
    expect(validateM08ContextProjection({
      ...projection,
      roots: [{ root: "variables", bindings: [{ id: "discount", value: { kind: "decimal", value: "1.234" } }] }],
    }, definition)).toBe(false);
    expect(validateM08ContextProjection({
      ...projection,
      roots: [{ root: "variables", bindings: [{ id: "discount", value: { kind: "boolean", value: true } }] }],
    }, definition)).toBe(false);
    expect(validateM08ContextProjection({
      ...projection,
      roots: [{ root: "actor", bindings: [{ id: "actor_id", value: { kind: "string", value: "untrusted" } }] }],
    }, definition)).toBe(false);
  });

  it("rejects undeclared roots, duplicate declarations, unknown versions and authority variables", () => {
    expect(validateM08ContextDefinition({ ...definition, contextSchemaVersion: "m08.context.v2" })).toBe(false);
    expect(validateM08ContextDefinition({ ...definition, allowedRoots: ["record", "actor"], roots: [definition.roots[0], definition.roots[3]], variables: [{ ...definition.variables[0], id: "tenant_id" }] })).toBe(false);
    expect(validateM08ContextDefinition({ ...definition, allowedRoots: ["record", "actor"], roots: [definition.roots[0], definition.roots[3], { root: "variables", availability: "optional", visibility: "expression", mutability: "read_only" }] })).toBe(false);
    expect(validateM08ContextDefinition({ ...definition, variables: [definition.variables[0], definition.variables[0]] })).toBe(false);
    expect(M08ContextDefinitionSchema).toBeDefined();
    expect(M08ContextProjectionSchema).toBeDefined();
  });

  it("uses stable owner IDs for fields and relationships, never storage paths", () => {
    const request = {
      contextRoot: "record",
      reference: {
        owner: "m04",
        objectId: "lead",
        objectRevision: "5",
        fieldId: "score",
        fieldRevision: "3",
        relationshipPath: [{ relationshipId: "account", revision: "2" }],
      },
    };
    expect(M08FieldResolutionRequestSchema).toBeDefined();
    expect(validateM08ContextDefinition({ ...definition, fieldReferences: [request] })).toBe(true);
    expect(validateM08ContextDefinition({ ...definition, fieldReferences: [{ ...request, reference: { ...request.reference, fieldId: "public.score" } }] })).toBe(true);
    expect(validateM08ContextDefinition({ ...definition, fieldReferences: [{ ...request, reference: { ...request.reference, storagePath: "leads.score" } }] })).toBe(false);
    expect(validateM08ContextDefinition({ ...definition, fieldReferences: [{ ...request, contextRoot: "actor" }] })).toBe(false);
  });

  it("validates versioned pure deterministic signatures and resource bounds", () => {
    const signature = {
      signatureContractVersion: "m08.function-signature.v1",
      id: "core.math.round",
      version: "1",
      parameters: [{ id: "value", type: decimalType, optional: false, nullable: false }],
      result: { type: decimalType, optional: false, nullable: false },
      purity: "pure",
      deterministic: true,
      resourceCost: { baseOperations: 1, maxOperations: 10, maxOutputBytes: 32 },
      compatibility: { languageVersions: ["expr.v1"], typeSystemVersions: [1] },
    } as const;
    expect(isM08FunctionSignature(signature)).toBe(true);
    expect(isM08FunctionSignature({ ...signature, purity: "impure" })).toBe(false);
    expect(isM08FunctionSignature({ ...signature, resourceCost: { ...signature.resourceCost, baseOperations: 11 } })).toBe(false);
    expect(isM08FunctionSignature({ ...signature, parameters: [{ ...signature.parameters[0], id: "actor_id" }] })).toBe(false);
    expect(isM08FunctionSignature({ ...signature, compatibility: { ...signature.compatibility, typeSystemVersions: [2] } })).toBe(false);
    expect(M08FunctionSignatureSchema).toBeDefined();
  });
});

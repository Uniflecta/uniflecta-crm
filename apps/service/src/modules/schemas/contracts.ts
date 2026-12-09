import { Type, type Static } from "@fastify/type-provider-typebox";
import type { OperationContext } from "../../security/operation-context.js";
import { M05FieldDefinitionSchema, type M05FieldDefinition } from "./field-definitions.js";

const UUID = { format: "uuid" } as const;

/** Domain view of an M05 schema identity; persistence columns are not exposed. */
export const M05SchemaIdentitySchema = Type.Object(
  {
    id: Type.String(UUID),
    namespace: Type.String({ minLength: 1 }),
    schemaKey: Type.String({ pattern: "^[a-z][a-z0-9_]*$" }),
    status: Type.Union([
      Type.Literal("active"),
      Type.Literal("deprecated"),
      Type.Literal("retired"),
    ]),
    version: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export type M05SchemaIdentity = Static<typeof M05SchemaIdentitySchema>;

/** Exact immutable revision reference; consumers must not infer a newer revision. */
export const M05SchemaRevisionReferenceSchema = Type.Object(
  {
    id: Type.String(UUID),
    schemaId: Type.String(UUID),
    revision: Type.Integer({ minimum: 1 }),
    status: Type.Union([
      Type.Literal("draft"),
      Type.Literal("published"),
      Type.Literal("deprecated"),
      Type.Literal("retired"),
    ]),
    version: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export type M05SchemaRevisionReference = Static<typeof M05SchemaRevisionReferenceSchema>;

export const M05SchemaRevisionValidationIssueSchema = Type.Object(
  {
    code: Type.String({ pattern: "^M05_[A-Z0-9_]+$" }),
    path: Type.String({ minLength: 1, maxLength: 128 }),
    fieldId: Type.Optional(Type.String(UUID)),
  },
  { additionalProperties: false },
);

export type M05SchemaRevisionValidationIssue = Static<typeof M05SchemaRevisionValidationIssueSchema>;

/** An exact revision snapshot; it carries no persistence or publication authority. */
export const M05SchemaRevisionSnapshotSchema = Type.Object(
  {
    revision: M05SchemaRevisionReferenceSchema,
    fields: Type.Array(M05FieldDefinitionSchema, { maxItems: 512 }),
    valid: Type.Boolean(),
    issues: Type.Array(M05SchemaRevisionValidationIssueSchema, { maxItems: 256 }),
  },
  { additionalProperties: false },
);

/** Tenant authority comes only from the verified actor in this operation context. */
export interface M05TenantOperation {
  readonly context: OperationContext;
}

/** Internal consumer-facing operations; implementations must authorize before disclosure. */
export interface M05SchemaOperations {
  getSchemaIdentity(
    input: M05TenantOperation & { readonly schemaId: string },
  ): Promise<M05SchemaIdentity | null>;
  getSchemaRevision(
    input: M05TenantOperation & {
      readonly schemaId: string;
      readonly revision: number;
    },
  ): Promise<M05SchemaRevisionReference | null>;
  getFieldDefinition(input: M05TenantOperation & {
    readonly schemaId: string;
    readonly revision: number;
    readonly fieldId: string;
  }): Promise<M05FieldDefinition | null>;
  createDraftRevision(input: M05TenantOperation & {
    readonly schemaId: string;
    readonly sourceRevision: number;
  }): Promise<M05SchemaRevisionReference>;
  assembleSchemaRevision(input: M05TenantOperation & {
    readonly schemaId: string;
    readonly revision: number;
  }): Promise<M05SchemaRevisionSnapshot>;
}

export type M05SchemaRevisionSnapshot = Static<typeof M05SchemaRevisionSnapshotSchema>;
import { Type, type Static } from "@fastify/type-provider-typebox";
import type { OperationContext } from "../../security/operation-context.js";

const UUID = { format: "uuid" } as const;

export const M04ObjectDefinitionSummarySchema = Type.Object(
  {
    id: Type.String(UUID),
    namespace: Type.String({ minLength: 1 }),
    objectKey: Type.String({ pattern: "^[a-z][a-z0-9_]*$" }),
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

export type M04ObjectDefinitionSummary = Static<typeof M04ObjectDefinitionSummarySchema>;

export const M04RecordIdentitySchema = Type.Object(
  {
    id: Type.String(UUID),
    objectId: Type.String(UUID),
    objectRevisionId: Type.String(UUID),
    schemaId: Type.String(UUID),
    schemaRevision: Type.Integer({ minimum: 1 }),
    version: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export type M04RecordIdentity = Static<typeof M04RecordIdentitySchema>;

export interface M04TenantOperation {
  /** Authority is derived from the verified actor; selectors never grant tenant access. */
  readonly context: OperationContext;
}

export interface M04ObjectOperations {
  getObjectDefinition(
    input: M04TenantOperation & { readonly objectId: string },
  ): Promise<M04ObjectDefinitionSummary | null>;
  getRecordIdentity(
    input: M04TenantOperation & {
      readonly objectId: string;
      readonly recordId: string;
    },
  ): Promise<M04RecordIdentity | null>;
}
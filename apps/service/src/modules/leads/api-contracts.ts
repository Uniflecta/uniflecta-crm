import { Type, type Static } from "@fastify/type-provider-typebox";

const noAdditionalProperties = { additionalProperties: false } as const;
const uuid = Type.String({ format: "uuid" });
const nullableText = (maxLength: number) => Type.Union([
  Type.String({ maxLength }),
  Type.Null(),
]);
const versionHeader = Type.String({ pattern: '^"[1-9][0-9]{0,15}"$' });

export const LeadPathSchema = Type.Object({ leadId: uuid }, noAdditionalProperties);
export const TenantHeaderSchema = Type.Object(
  { "x-tenant-id": uuid },
  { additionalProperties: true },
);
export const VersionedTenantHeaderSchema = Type.Object(
  { "x-tenant-id": uuid, "if-match": versionHeader },
  { additionalProperties: true },
);

export const LeadCreateSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 256 }),
  companyName: Type.Optional(nullableText(256)),
  statusKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  ownerId: Type.Optional(Type.Union([uuid, Type.Null()])),
}, noAdditionalProperties);
export type LeadCreate = Static<typeof LeadCreateSchema>;

export const LeadUpdateSchema = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  companyName: Type.Optional(nullableText(256)),
  statusKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  ownerId: Type.Optional(Type.Union([uuid, Type.Null()])),
}, { ...noAdditionalProperties, minProperties: 1 });
export type LeadUpdate = Static<typeof LeadUpdateSchema>;

export const LeadResponseSchema = Type.Object({
  id: uuid,
  name: Type.String(),
  companyName: Type.Union([Type.String(), Type.Null()]),
  statusKey: Type.String(),
  ownerId: Type.Union([uuid, Type.Null()]),
  version: Type.Integer({ minimum: 1 }),
  createdAt: Type.String({ format: "date-time" }),
  updatedAt: Type.String({ format: "date-time" }),
  archivedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
}, noAdditionalProperties);
export type LeadResponse = Static<typeof LeadResponseSchema>;

export const LeadListQuerySchema = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 25 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  search: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  statusKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  ownerId: Type.Optional(Type.Union([uuid, Type.Null()])),
  sort: Type.Optional(Type.Union([
    Type.Literal("name"), Type.Literal("statusKey"), Type.Literal("createdAt"), Type.Literal("updatedAt"),
  ])),
  order: Type.Optional(Type.Union([Type.Literal("asc"), Type.Literal("desc")])),
  includeArchived: Type.Optional(Type.Boolean()),
}, noAdditionalProperties);
export type LeadListQuery = Static<typeof LeadListQuerySchema>;

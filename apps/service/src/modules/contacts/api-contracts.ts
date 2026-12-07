import { Type, type Static } from "@fastify/type-provider-typebox";

const noAdditionalProperties = { additionalProperties: false } as const;
const uuid = Type.String({ format: "uuid" });
const nullableText = (maxLength = 256) => Type.Union([Type.String({ maxLength }), Type.Null()]);
const versionHeader = Type.String({ pattern: '^"[1-9][0-9]{0,15}"$' });

export const ContactPathSchema = Type.Object({ contactId: uuid }, noAdditionalProperties);
export const AccountPathSchema = Type.Object({ accountId: uuid }, noAdditionalProperties);
export const TenantHeaderSchema = Type.Object(
  { "x-tenant-id": uuid },
  { additionalProperties: true },
);
export const VersionedTenantHeaderSchema = Type.Object(
  { "x-tenant-id": uuid, "if-match": versionHeader },
  { additionalProperties: true },
);

export const ContactCreateSchema = Type.Object({
  givenName: nullableText(128),
  middleName: Type.Optional(nullableText(128)),
  familyName: nullableText(128),
  preferredName: Type.Optional(nullableText(128)),
  professionalTitle: Type.Optional(nullableText(128)),
  jobRole: Type.Optional(nullableText(128)),
  department: Type.Optional(nullableText(128)),
  status: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  source: Type.Optional(nullableText(128)),
  preferredChannel: Type.Optional(nullableText(32)),
  language: Type.Optional(nullableText(35)),
  timeZone: Type.Optional(nullableText(64)),
}, noAdditionalProperties);
export type ContactCreate = Static<typeof ContactCreateSchema>;

export const ContactUpdateSchema = Type.Object({
  givenName: Type.Optional(nullableText(128)),
  middleName: Type.Optional(nullableText(128)),
  familyName: Type.Optional(nullableText(128)),
  preferredName: Type.Optional(nullableText(128)),
  professionalTitle: Type.Optional(nullableText(128)),
  jobRole: Type.Optional(nullableText(128)),
  department: Type.Optional(nullableText(128)),
  status: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  source: Type.Optional(nullableText(128)),
  preferredChannel: Type.Optional(nullableText(32)),
  language: Type.Optional(nullableText(35)),
  timeZone: Type.Optional(nullableText(64)),
}, { ...noAdditionalProperties, minProperties: 1 });
export type ContactUpdate = Static<typeof ContactUpdateSchema>;

export const AccountCreateSchema = Type.Object({
  legalName: Type.String({ minLength: 1, maxLength: 256 }),
  tradingName: Type.Optional(nullableText(256)),
  registrationIdentifier: Type.Optional(nullableText(128)),
  taxIdentifier: Type.Optional(nullableText(128)),
  industry: Type.Optional(nullableText(128)),
  size: Type.Optional(nullableText(32)),
  website: Type.Optional(nullableText(2048)),
  region: Type.Optional(nullableText(128)),
  status: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  parentAccountId: Type.Optional(Type.Union([uuid, Type.Null()])),
  health: Type.Optional(nullableText(32)),
  strategicImportance: Type.Optional(nullableText(32)),
  customerTier: Type.Optional(nullableText(64)),
}, noAdditionalProperties);
export type AccountCreate = Static<typeof AccountCreateSchema>;

export const AccountUpdateSchema = Type.Object({
  legalName: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  tradingName: Type.Optional(nullableText(256)),
  registrationIdentifier: Type.Optional(nullableText(128)),
  taxIdentifier: Type.Optional(nullableText(128)),
  industry: Type.Optional(nullableText(128)),
  size: Type.Optional(nullableText(32)),
  website: Type.Optional(nullableText(2048)),
  region: Type.Optional(nullableText(128)),
  status: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  parentAccountId: Type.Optional(Type.Union([uuid, Type.Null()])),
  health: Type.Optional(nullableText(32)),
  strategicImportance: Type.Optional(nullableText(32)),
  customerTier: Type.Optional(nullableText(64)),
}, { ...noAdditionalProperties, minProperties: 1 });
export type AccountUpdate = Static<typeof AccountUpdateSchema>;

export const ContactResponseSchema = Type.Object({
  id: uuid,
  givenName: Type.Union([Type.String(), Type.Null()]),
  middleName: Type.Union([Type.String(), Type.Null()]),
  familyName: Type.Union([Type.String(), Type.Null()]),
  preferredName: Type.Union([Type.String(), Type.Null()]),
  professionalTitle: Type.Union([Type.String(), Type.Null()]),
  jobRole: Type.Union([Type.String(), Type.Null()]),
  department: Type.Union([Type.String(), Type.Null()]),
  status: Type.String(),
  source: Type.Union([Type.String(), Type.Null()]),
  preferredChannel: Type.Union([Type.String(), Type.Null()]),
  language: Type.Union([Type.String(), Type.Null()]),
  timeZone: Type.Union([Type.String(), Type.Null()]),
  version: Type.Integer({ minimum: 1 }),
  archivedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
}, noAdditionalProperties);
export type ContactResponse = Static<typeof ContactResponseSchema>;

export const AccountResponseSchema = Type.Object({
  id: uuid,
  legalName: Type.String(),
  tradingName: Type.Union([Type.String(), Type.Null()]),
  registrationIdentifier: Type.Union([Type.String(), Type.Null()]),
  taxIdentifier: Type.Union([Type.String(), Type.Null()]),
  industry: Type.Union([Type.String(), Type.Null()]),
  size: Type.Union([Type.String(), Type.Null()]),
  website: Type.Union([Type.String(), Type.Null()]),
  region: Type.Union([Type.String(), Type.Null()]),
  status: Type.String(),
  parentAccountId: Type.Union([uuid, Type.Null()]),
  health: Type.Union([Type.String(), Type.Null()]),
  strategicImportance: Type.Union([Type.String(), Type.Null()]),
  customerTier: Type.Union([Type.String(), Type.Null()]),
  version: Type.Integer({ minimum: 1 }),
  archivedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
}, noAdditionalProperties);
export type AccountResponse = Static<typeof AccountResponseSchema>;

export const ContactListQuerySchema = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 25 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  search: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  sort: Type.Optional(Type.Union([
    Type.Literal("familyName"), Type.Literal("givenName"), Type.Literal("createdAt"),
  ])),
  order: Type.Optional(Type.Union([Type.Literal("asc"), Type.Literal("desc")])),
  includeArchived: Type.Optional(Type.Boolean()),
}, noAdditionalProperties);
export const AccountListQuerySchema = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 25 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  search: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  sort: Type.Optional(Type.Union([
    Type.Literal("legalName"), Type.Literal("createdAt"),
  ])),
  order: Type.Optional(Type.Union([Type.Literal("asc"), Type.Literal("desc")])),
  includeArchived: Type.Optional(Type.Boolean()),
}, noAdditionalProperties);


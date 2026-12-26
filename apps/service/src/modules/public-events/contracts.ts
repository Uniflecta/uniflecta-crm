import { Type, type Static, type TSchema } from "@fastify/type-provider-typebox";

export const PublicDomainEventOwnerSchema = Type.Union([
  Type.Literal("M01"),
  Type.Literal("M02"),
  Type.Literal("M03"),
  Type.Literal("M04"),
  Type.Literal("M05"),
  Type.Literal("M06"),
  Type.Literal("M07"),
  Type.Literal("M08"),
]);

export type PublicDomainEventOwner = Static<typeof PublicDomainEventOwnerSchema>;

export const PublicDomainEventSubjectSchema = Type.Object(
  {
    type: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_.-]*$" }),
    // This is a public opaque subject reference, never an unreviewed storage ID.
    id: Type.String({ minLength: 1, maxLength: 256 }),
  },
  { additionalProperties: false },
);

/**
 * Build the public wire schema for one event version. Tenant authority and
 * routing are supplied out-of-band by the authenticated subscription context;
 * this envelope deliberately carries no internal tenant identifier.
 */
export function createPublicDomainEventSchema<TPayloadSchema extends TSchema>(
  payloadSchema: TPayloadSchema,
) {
  return Type.Object(
    {
      id: Type.String({ format: "uuid" }),
      type: Type.String({ minLength: 1, maxLength: 128, pattern: "^[a-z][a-z0-9]*(?:\\.[a-z][a-z0-9]*)+$" }),
      schemaVersion: Type.Integer({ minimum: 1 }),
      tenantScope: Type.Literal("tenant"),
      occurredAt: Type.String({ format: "date-time" }),
      subject: PublicDomainEventSubjectSchema,
      payload: payloadSchema,
    },
    { additionalProperties: false },
  );
}

export interface PublicDomainEventSemantics {
  /** The domain-level condition that causes this event to exist. */
  readonly trigger: string;
  /** Describes the producer's commit boundary; it is not a delivery promise. */
  readonly commit: string;
}

export interface PublicDomainEventPrivacy {
  /** Classification name supplied by the applicable M15/domain owner policy. */
  readonly classification: string;
  readonly purpose: string;
  readonly minimization: string;
  /** Retention policy reference/meaning; no retention mechanism is implied. */
  readonly retention: string;
}

export interface PublicDomainEventSubjectDefinition {
  readonly type: string;
  readonly idMeaning: string;
}

export interface PublicDomainEventDefinition<TPayloadSchema extends TSchema = TSchema> {
  readonly type: string;
  readonly schemaVersion: number;
  readonly ownerModule: PublicDomainEventOwner;
  readonly description: string;
  readonly semantics: PublicDomainEventSemantics;
  readonly subject: PublicDomainEventSubjectDefinition;
  readonly tenantScope: "tenant";
  readonly privacy: PublicDomainEventPrivacy;
  readonly compatibility: {
    readonly policy: "m16-13";
    readonly versioning: "immutable-schema-version";
    readonly breakingChange: "register-new-version";
  };
  readonly payloadSchema: TPayloadSchema;
}

export interface PublicDomainEvent<
  TPayload = unknown,
  TType extends string = string,
  TVersion extends number = number,
> {
  /** Stable opaque identifier for this event occurrence; not a delivery guarantee. */
  readonly id: string;
  readonly type: TType;
  readonly schemaVersion: TVersion;
  readonly tenantScope: "tenant";
  /** Canonical UTC instant at millisecond precision. */
  readonly occurredAt: string;
  readonly subject: Static<typeof PublicDomainEventSubjectSchema>;
  readonly payload: TPayload;
}

export type ParsedPublicDomainEvent<TDefinition> =
  TDefinition extends PublicDomainEventDefinition<infer TPayloadSchema>
    ? PublicDomainEvent<
        Static<TPayloadSchema>,
        TDefinition["type"],
        TDefinition["schemaVersion"]
      >
    : never;
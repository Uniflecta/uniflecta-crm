import { Type, type Static } from "@fastify/type-provider-typebox";
import { describe, expect, it } from "vitest";
import {
  createPublicDomainEventRegistry,
  definePublicDomainEvent,
  parsePublicDomainEvent,
  PublicDomainEventValidationError,
  type PublicDomainEventDefinition,
} from "./index.js";

const fixturePayloadSchema = Type.Object(
  {
    changedFields: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
      minItems: 1,
      maxItems: 8,
    }),
  },
  { additionalProperties: false },
);

type FixturePayload = Static<typeof fixturePayloadSchema>;

const fixtureDefinition: PublicDomainEventDefinition<typeof fixturePayloadSchema> = {
  type: "fixture.record.updated",
  schemaVersion: 1,
  ownerModule: "M04",
  description: "Test fixture only; not a production event definition.",
  semantics: {
    trigger: "A fixture record update is accepted by the test.",
    commit: "Fixture semantics only; no production commit or delivery guarantee.",
  },
  subject: {
    type: "record",
    idMeaning: "Opaque public reference used only by this test fixture.",
  },
  tenantScope: "tenant",
  privacy: {
    classification: "fixture-only",
    purpose: "Exercise schema validation.",
    minimization: "Include only the changed field names in this fixture.",
    retention: "No retention; test data only.",
  },
  compatibility: {
    policy: "m16-13",
    versioning: "immutable-schema-version",
    breakingChange: "register-new-version",
  },
  payloadSchema: fixturePayloadSchema,
};

const fixtureEvent = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  type: "fixture.record.updated",
  schemaVersion: 1,
  tenantScope: "tenant",
  occurredAt: "2026-12-26T12:30:00Z",
  subject: { type: "record", id: "public-record-ref" },
  payload: { changedFields: ["displayName"] },
};

describe("public domain-event registry", () => {
  it("validates untrusted events and returns a canonical immutable typed value", () => {
    const registry = createPublicDomainEventRegistry([fixtureDefinition] as const);
    const parsed = registry.parse(fixtureEvent);
    const payload: FixturePayload = parsed.payload;

    expect(payload.changedFields).toEqual(["displayName"]);
    expect(parsed).toEqual({
      ...fixtureEvent,
      occurredAt: "2026-12-26T12:30:00.000Z",
    });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.subject)).toBe(true);
    expect(Object.isFrozen(parsed.payload)).toBe(true);
    expect(Object.isFrozen(fixturePayloadSchema)).toBe(true);
    expect(Object.isFrozen(fixtureDefinition)).toBe(true);
  });

  it("rejects unregistered types and unsupported versions", () => {
    const registry = createPublicDomainEventRegistry([fixtureDefinition] as const);

    expect(() => registry.parse({ ...fixtureEvent, type: "other.record.updated" })).toThrowError(
      expect.objectContaining({ code: "unsupported_type" }),
    );
    expect(() => registry.parse({ ...fixtureEvent, schemaVersion: 2 })).toThrowError(
      expect.objectContaining({ code: "unsupported_version" }),
    );
  });

  it.each([
    { ...fixtureEvent, id: "not-a-uuid" },
    { ...fixtureEvent, schemaVersion: 0 },
    { ...fixtureEvent, occurredAt: "2026-12-26T12:30:00+00:00" },
    { ...fixtureEvent, subject: { type: "contact", id: "public-record-ref" } },
    { ...fixtureEvent, subject: { type: "record", id: " " } },
    { ...fixtureEvent, tenantId: "internal-tenant-id" },
    { ...fixtureEvent, causationId: "unreviewed-metadata" },
    { ...fixtureEvent, payload: { changedFields: ["displayName"], rawProviderPayload: {} } },
    { ...fixtureEvent, payload: { changedFields: [1] } },
  ])("rejects malformed, mismatched, or overbroad event values", (value) => {
    const registry = createPublicDomainEventRegistry([fixtureDefinition] as const);
    expect(() => registry.parse(value)).toThrow(PublicDomainEventValidationError);
  });

  it("allows multiple immutable versions but not duplicate type/version pairs", () => {
    const versionTwo = {
      ...fixtureDefinition,
      schemaVersion: 2,
      payloadSchema: Type.Object(
        {
          changedFields: Type.Array(Type.String(), { minItems: 1, maxItems: 8 }),
          changeCount: Type.Integer({ minimum: 1 }),
        },
        { additionalProperties: false },
      ),
    } as const;
    const registry = createPublicDomainEventRegistry([fixtureDefinition, versionTwo] as const);

    expect(registry.list()).toHaveLength(2);
    expect(registry.get(fixtureDefinition.type, 1)).toBe(fixtureDefinition);
    expect(registry.get(fixtureDefinition.type, 2)).toBe(versionTwo);
    expect(() => createPublicDomainEventRegistry([fixtureDefinition, fixtureDefinition] as const))
      .toThrowError(expect.objectContaining({ code: "duplicate_definition" }));
  });

  it("requires complete semantics and recursively closed object payloads", () => {
    expect(() => definePublicDomainEvent({
      ...fixtureDefinition,
      semantics: { trigger: "", commit: "" },
    })).toThrowError(expect.objectContaining({ code: "invalid_definition" }));

    const nestedOpenSchema = Type.Object(
      {
        data: Type.Object({ value: Type.String() }),
      },
      { additionalProperties: false },
    );
    expect(() => definePublicDomainEvent({
      ...fixtureDefinition,
      payloadSchema: nestedOpenSchema,
    })).toThrowError(expect.objectContaining({ code: "invalid_definition" }));
  });

  it("does not make the M19 internal envelope a public event or imply delivery", () => {
    expect(() => parsePublicDomainEvent(fixtureEvent, fixtureDefinition)).not.toThrow();
    expect(() => createPublicDomainEventRegistry([] as const).parse(fixtureEvent)).toThrowError(
      expect.objectContaining({ code: "unsupported_type" }),
    );
  });
});
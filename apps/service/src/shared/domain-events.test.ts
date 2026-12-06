import { describe, expect, it, vi } from "vitest";
import {
  parseDomainEvent,
  type DomainEventDefinition,
} from "./domain-events.js";

interface ContactUpdatedPayload {
  readonly changedFields: readonly string[];
}

const definition: DomainEventDefinition<ContactUpdatedPayload> = {
  type: "contacts.updated",
  schemaVersion: 1,
  validatePayload(value) {
    const changedFields =
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>).changedFields
        : undefined;
    if (
      !Array.isArray(changedFields) ||
      !changedFields.every((field: unknown) => typeof field === "string")
    ) {
      throw new TypeError("Invalid contacts.updated payload.");
    }
    return value as ContactUpdatedPayload;
  },
};

const envelope = {
  eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  type: "contacts.updated",
  schemaVersion: 1,
  tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  occurredAt: "2026-12-06T12:30:00Z",
  subject: { type: "contact", id: "contact-123" },
  payload: { changedFields: ["displayName"] },
};

describe("parseDomainEvent", () => {
  it("validates and canonicalizes the shared envelope", () => {
    const parsed = parseDomainEvent(envelope, definition);

    expect(parsed).toEqual({
      ...envelope,
      eventId: envelope.eventId,
      tenantId: envelope.tenantId,
      occurredAt: "2026-12-06T12:30:00.000Z",
    });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.subject)).toBe(true);
  });

  it("delegates payload validation to the owning event definition", () => {
    const validatePayload = vi.fn(definition.validatePayload);
    parseDomainEvent(envelope, { ...definition, validatePayload });
    expect(validatePayload).toHaveBeenCalledWith(envelope.payload);

    expect(() =>
      parseDomainEvent(
        { ...envelope, payload: { changedFields: [1] } },
        definition,
      ),
    ).toThrow(/Invalid contacts.updated payload/);
  });

  it.each([
    [null, definition],
    [{ ...envelope, eventId: "not-a-uuid" }, definition],
    [{ ...envelope, tenantId: "tenant-a" }, definition],
    [{ ...envelope, occurredAt: "2026-12-06T12:30:00+00:00" }, definition],
    [{ ...envelope, type: "contacts.deleted" }, definition],
    [{ ...envelope, schemaVersion: 2 }, definition],
    [{ ...envelope, schemaVersion: 0 }, { ...definition, schemaVersion: 0 }],
    [{ ...envelope, type: "Contacts.Updated" }, { ...definition, type: "Contacts.Updated" }],
    [{ ...envelope, subject: { type: "contact", id: " " } }, definition],
    [{ ...envelope, subject: { type: "contact", id: "x".repeat(257) } }, definition],
  ])("rejects malformed or mismatched envelope %#", (input, eventDefinition) => {
    expect(() => parseDomainEvent(input, eventDefinition)).toThrow();
  });
});

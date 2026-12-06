import { describe, expect, it } from "vitest";
import {
  parseIanaTimeZone,
  parseIsoDate,
  parseLocaleTag,
  parseUtcInstant,
  parseUuid,
} from "./value-conventions.js";

describe("shared value conventions", () => {
  it("normalizes valid UUIDs and rejects malformed identifiers", () => {
    expect(parseUuid("A0000000-0000-4000-8000-000000000001")).toBe(
      "a0000000-0000-4000-8000-000000000001",
    );
    expect(() => parseUuid("external-system-id")).toThrow(TypeError);
    expect(() => parseUuid(null)).toThrow(TypeError);
  });

  it.each([
    ["2024-02-29", true],
    ["2023-02-29", false],
    ["0001-01-01", true],
    ["0000-01-01", false],
    ["2024-1-01", false],
    ["2024-12-31T00:00:00Z", false],
  ])("validates ISO calendar dates: %s", (value, isValid) => {
    if (isValid) {
      expect(parseIsoDate(value)).toBe(value);
    } else {
      expect(() => parseIsoDate(value)).toThrow(TypeError);
    }
  });

  it.each([
    ["2026-12-06T12:34:56Z", "2026-12-06T12:34:56.000Z"],
    ["2024-02-29T23:59:59.1Z", "2024-02-29T23:59:59.100Z"],
    ["2026-12-06T12:34:56.123Z", "2026-12-06T12:34:56.123Z"],
  ])("canonicalizes UTC instants: %s", (value, canonical) => {
    expect(parseUtcInstant(value)).toBe(canonical);
  });

  it.each([
    "2026-12-06T12:34:56+00:00",
    "2026-12-06T12:34:60Z",
    "2026-02-30T12:34:56Z",
    "2026-12-06T12:34:56.1234Z",
    "2026-12-06T12:34:56",
  ])("rejects non-canonical or invalid UTC instant %s", (value) => {
    expect(() => parseUtcInstant(value)).toThrow(TypeError);
  });

  it("validates IANA timezone identifiers without interpreting local times", () => {
    expect(parseIanaTimeZone("Europe/Paris")).toBe("Europe/Paris");
    expect(() => parseIanaTimeZone("Mars/Olympus")).toThrow(TypeError);
    expect(() => parseIanaTimeZone("UTC ")).toThrow(TypeError);
  });

  it("canonicalizes valid BCP 47 locale tags", () => {
    expect(parseLocaleTag("en-us")).toBe("en-US");
    expect(() => parseLocaleTag("not_a_locale")).toThrow(TypeError);
    expect(() => parseLocaleTag(" ")).toThrow(TypeError);
  });
});

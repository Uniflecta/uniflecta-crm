import { describe, expect, it } from "vitest";
import {
  AccountHierarchyError,
  assertAccountParentChangeIsAcyclic,
  isValidEffectivePeriod,
} from "./relationships.js";

describe("account hierarchy validation", () => {
  it("allows a root account and a valid parent change", () => {
    expect(() =>
      assertAccountParentChangeIsAcyclic("child", null, new Map()),
    ).not.toThrow();
    expect(() =>
      assertAccountParentChangeIsAcyclic(
        "child",
        "parent",
        new Map([["parent", null]]),
      ),
    ).not.toThrow();
  });

  it("rejects self-parenting", () => {
    expect(() =>
      assertAccountParentChangeIsAcyclic("account", "account", new Map()),
    ).toThrowError(AccountHierarchyError);
  });

  it("rejects a parent change that makes a cycle", () => {
    expect(() =>
      assertAccountParentChangeIsAcyclic(
        "account-a",
        "account-c",
        new Map([
          ["account-b", "account-a"],
          ["account-c", "account-b"],
        ]),
      ),
    ).toThrowError(/cycle/i);
  });

  it("detects a pre-existing cycle in the candidate ancestry", () => {
    expect(() =>
      assertAccountParentChangeIsAcyclic(
        "new-account",
        "account-a",
        new Map([
          ["account-a", "account-b"],
          ["account-b", "account-a"],
        ]),
      ),
    ).toThrowError(/cycle/i);
  });
});

describe("effective date validation", () => {
  it("accepts open and correctly ordered periods", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(isValidEffectivePeriod(from, null)).toBe(true);
    expect(isValidEffectivePeriod(from, new Date("2026-01-01T00:00:00.000Z"))).toBe(
      true,
    );
    expect(isValidEffectivePeriod(from, new Date("2026-12-31T00:00:00.000Z"))).toBe(
      true,
    );
  });

  it("rejects invalid dates and end dates before the start", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(isValidEffectivePeriod(new Date(Number.NaN), null)).toBe(false);
    expect(isValidEffectivePeriod(from, new Date(Number.NaN))).toBe(false);
    expect(isValidEffectivePeriod(from, new Date("2025-12-31T00:00:00.000Z"))).toBe(
      false,
    );
  });
});

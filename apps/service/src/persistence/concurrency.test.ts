import { describe, expect, it } from "vitest";
import {
  assertUpdatedExactlyOneRow,
  classifyPostgresWriteError,
  ConcurrencyError,
  nextRowVersion,
} from "./concurrency.js";

describe("optimistic concurrency helpers", () => {
  it("increments a valid expected version", () => {
    expect(nextRowVersion(1)).toBe(2);
    expect(() => nextRowVersion(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
    expect(() => nextRowVersion(0)).toThrow(RangeError);
    expect(() => nextRowVersion(1.5)).toThrow(RangeError);
  });

  it("accepts exactly one conditional update and maps zero rows to a stable conflict", () => {
    expect(() => assertUpdatedExactlyOneRow(1)).not.toThrow();
    expect(() => assertUpdatedExactlyOneRow(0)).toThrowError(
      expect.objectContaining({
        name: ConcurrencyError.name,
        code: "VERSION_CONFLICT",
        retryable: false,
      }),
    );
    expect(() => assertUpdatedExactlyOneRow(2)).toThrow(/unexpected number/);
  });

  it.each([
    ["23505", "UNIQUE_CONFLICT", false],
    ["23503", "REFERENCE_CONFLICT", false],
    ["40001", "RETRYABLE_TRANSACTION_CONFLICT", true],
    ["40P01", "RETRYABLE_TRANSACTION_CONFLICT", true],
    ["08006", "DATABASE_FAILURE", false],
  ] as const)("classifies SQLSTATE %s without exposing driver details", (sqlState, code, retryable) => {
    const classified = classifyPostgresWriteError({
      code: sqlState,
      message: "contains sensitive sql and constraint detail",
      constraint: "private_constraint_name",
    });

    expect(classified).toMatchObject({ code, retryable });
    expect(classified?.message).not.toContain("sensitive");
    expect(classified?.message).not.toContain("private_constraint_name");
  });

  it("classifies wrapped PostgreSQL errors without exposing wrapper details", () => {
    const classified = classifyPostgresWriteError({
      message: "ORM wrapper with private SQL",
      cause: {
        code: "23505",
        message: "duplicate key in private_constraint",
        constraint: "private_constraint",
      },
    });

    expect(classified).toMatchObject({
      name: ConcurrencyError.name,
      code: "UNIQUE_CONFLICT",
      retryable: false,
      message: "The requested change conflicts with an existing record.",
    });
    expect(classified?.message).not.toContain("private");
  });

  it("does not reinterpret unknown failures as a known concurrency conflict", () => {
    expect(classifyPostgresWriteError(new Error("unknown"))).toBeNull();
    expect(classifyPostgresWriteError({ code: "ZZ999" })).toMatchObject({
      code: "DATABASE_FAILURE",
      retryable: false,
    });
  });
});

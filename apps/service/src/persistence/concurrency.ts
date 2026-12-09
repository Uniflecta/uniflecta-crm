export type ConcurrencyErrorCode =
  | "VERSION_CONFLICT"
  | "UNIQUE_CONFLICT"
  | "M05_UNIQUENESS_CONFLICT"
  | "REFERENCE_CONFLICT"
  | "RETRYABLE_TRANSACTION_CONFLICT"
  | "DATABASE_FAILURE";

export class ConcurrencyError extends Error {
  constructor(
    readonly code: ConcurrencyErrorCode,
    readonly retryable: boolean,
    message: string,
  ) {
    super(message);
    this.name = "ConcurrencyError";
  }
}

/**
 * Returns the next row version for a successful optimistic update.
 * Expected versions must be positive safe integers.
 */
export function nextRowVersion(expectedVersion: number): number {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new RangeError("Expected row version must be a positive safe integer.");
  }
  if (expectedVersion === Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Expected row version cannot be incremented safely.");
  }
  return expectedVersion + 1;
}

/**
 * Map a zero-row tenant-scoped compare-and-swap update to the shared stale
 * version result. Do not query another tenant to distinguish not-found cases.
 */
export function assertUpdatedExactlyOneRow(rowCount: number): void {
  if (rowCount === 1) return;
  if (rowCount === 0) {
    throw new ConcurrencyError(
      "VERSION_CONFLICT",
      false,
      "The record changed or is no longer available. Reload and retry.",
    );
  }
  throw new Error("An optimistic update affected an unexpected number of rows.");
}

/**
 * Classify PostgreSQL concurrency/constraint failures without exposing driver
 * messages, SQL, constraint names, or payloads. Retries remain caller-owned.
 */
export function classifyPostgresWriteError(error: unknown): ConcurrencyError | null {
  const postgresError = findPostgresError(error);
  if (!postgresError || typeof postgresError.code !== "string") return null;

  switch (postgresError.code) {
    case "23505":
      return new ConcurrencyError(
        "UNIQUE_CONFLICT",
        false,
        "The requested change conflicts with an existing record.",
      );
    case "23503":
      return new ConcurrencyError(
        "REFERENCE_CONFLICT",
        false,
        "The requested change references a record that is unavailable.",
      );
    case "40001":
    case "40P01":
      return new ConcurrencyError(
        "RETRYABLE_TRANSACTION_CONFLICT",
        true,
        "The operation conflicted with another transaction. Retry the complete operation if it is safe.",
      );
    default:
      return new ConcurrencyError(
        "DATABASE_FAILURE",
        false,
        "The database operation could not be completed.",
      );
  }
}

function findPostgresError(error: unknown): Record<string, unknown> | null {
  let current: unknown = error;
  const visited = new Set<object>();

  while (isRecord(current) && !visited.has(current)) {
    visited.add(current);
    if (typeof current.code === "string") return current;
    current = current.cause;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
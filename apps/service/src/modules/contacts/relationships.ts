export type AccountId = string;

export class AccountHierarchyError extends Error {
  constructor(
    readonly code: "SELF_PARENT" | "HIERARCHY_CYCLE",
    message: string,
  ) {
    super(message);
    this.name = "AccountHierarchyError";
  }
}

/**
 * Validates an account-parent change against the current parent map.
 * The caller must load this map within the same transaction used to persist
 * the change, and must lock/version the affected hierarchy to prevent races.
 */
export function assertAccountParentChangeIsAcyclic(
  accountId: AccountId,
  proposedParentId: AccountId | null,
  parentByAccountId: ReadonlyMap<AccountId, AccountId | null>,
): void {
  if (proposedParentId === null) return;

  if (proposedParentId === accountId) {
    throw new AccountHierarchyError(
      "SELF_PARENT",
      "An account cannot be its own parent.",
    );
  }

  const visited = new Set<AccountId>([accountId]);
  let current: AccountId | null | undefined = proposedParentId;

  while (current !== null && current !== undefined) {
    if (visited.has(current)) {
      throw new AccountHierarchyError(
        "HIERARCHY_CYCLE",
        "The parent change would create or preserve an account hierarchy cycle.",
      );
    }

    visited.add(current);
    current = parentByAccountId.get(current);
  }
}

/** End dates are inclusive; an end before the start is invalid. */
export function isValidEffectivePeriod(
  validFrom: Date,
  validTo: Date | null,
): boolean {
  return (
    Number.isFinite(validFrom.getTime()) &&
    (validTo === null ||
      (Number.isFinite(validTo.getTime()) && validTo >= validFrom))
  );
}

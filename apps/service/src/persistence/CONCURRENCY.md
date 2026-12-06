# Database concurrency conventions

These conventions help owning modules keep mutations atomic without moving business policy into shared persistence code. M19 supplies low-level mechanics only; each module defines its invariant, authorized scope, input contract, and user-visible resolution.

## Choose the narrowest database guarantee

1. **Constraints first:** Use PostgreSQL `NOT NULL`, unique, foreign-key, check, and composite tenant constraints for invariants the database can express. A preflight query is not a substitute for a constraint under concurrent writes.
2. **Optimistic version check:** Use for edits to a known row where clients can detect/recover from stale state. Require a positive expected version from the owning operation. In one statement, scope by record ID, verified tenant ID, and expected version; update fields, increment `version`, set `updated_at`, and return the new version/row. A zero-row result is a stable `VERSION_CONFLICT` unless the owner has a tenant-safe way to distinguish absence. Do not query another tenant to distinguish stale from not-found.
3. **Transaction:** Pass the M19-03 transaction explicitly for multi-step changes. A failure at any step must throw so the whole transaction rolls back. Keep authorization at the owning operation; a transaction is not authorization.
4. **Row lock/isolation/serialization:** Use only when an invariant spans rows or a read-then-write decision cannot be enforced by a constraint or single-row compare-and-swap. Lock the smallest stable set of rows in a deterministic order, document lock order and bounded timeout behavior, and use the owning module's transaction. Predicate/hierarchy invariants need a serialization strategy; locking one arbitrary row or validating in memory alone is insufficient.

## Error mapping and retries

`persistence/concurrency.ts` provides `nextRowVersion()`, `assertUpdatedExactlyOneRow()`, and SQLSTATE classification. They do not execute SQL, authorize access, choose fields, or decide domain policy.

- A stale/failed conditional update maps to a non-sensitive `VERSION_CONFLICT`; the future HTTP adapter should return `409` with stable code `VERSION_CONFLICT`. The API owner chooses whether expected version is in the request body or an HTTP precondition such as `If-Match`.
- Expected `23505` and `23503` database conflicts map to generic unique/reference conflict categories. Expose a more specific code only when an owning operation has identified the relevant named constraint and confirmed the disclosure is safe.
- `40001` serialization failures and `40P01` deadlocks are potentially retryable, but no shared helper retries them automatically. An owner may retry the **entire** transaction only when it is bounded, idempotent, and contains no unrepeatable external side effect; otherwise return a safe conflict/dependency outcome for explicit caller resolution.
- Unknown driver failures remain internal and must not expose SQL, constraint names, driver messages, parameters, or stack traces to public callers.
- A stale-version conflict normally requires the caller to reload, reconcile its intended changes, and submit again. Do not silently overwrite or merge unless the domain owner specifies and tests that behavior.

## Testing requirements

For an owner-approved PostgreSQL mutation, use two independent transactions/connections synchronized after both read the same initial version. Assert exactly one compare-and-swap succeeds, the other yields the stable conflict, the final row has the expected state/version, and related writes roll back atomically. Include competing tenant IDs and prove no cross-tenant read/write is possible. Test named constraint conflict mapping and confirm unexpected database diagnostics are not exposed.

The repository's disposable PostgreSQL integration setup is the required place for database race/constraint evidence. Unit tests for shared helpers do not prove transaction isolation, constraints, or race behavior.

## Adoption status

No database-backed business mutation is currently registered, and no M01–M06 owner approval for a representative mutation is recorded. Do not add a new product operation just to satisfy this shared-infrastructure ticket. Apply these conventions with the first owner-approved mutation and close the remaining M19-04 acceptance criteria with its PostgreSQL concurrency evidence.

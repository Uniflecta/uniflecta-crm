# Service database migrations

## Supported PostgreSQL versions

The service's minimum supported major is PostgreSQL 19, matching the project's selected local and deployment baseline. The local Docker image is pinned to PostgreSQL 19. Keep instances on that major and a current minor release; assess any major-version change explicitly and run the migration suite against the proposed version before adopting it.

## Deployment sequence

1. Take and verify a restorable database backup. Confirm the application database URL, current migration ledger, current schema, and the tenant IDs already present in `contacts` and `accounts`.
2. Before deploying migration `0003_brown_tyrannus`, verify the deployed application tolerates the new tenant tables and constraints. Migration 0003 backfills one tenant row for every distinct existing contact/account `tenant_id`, using that UUID as the tenant ID and a placeholder name `Migrated tenant <UUID>`. Review and replace placeholder names through an approved tenant-provisioning process; this migration cannot infer business tenant names. A contact/account tenant ID is now required to resolve to a row in `tenants`.
3. Run `pnpm --filter @uniflecta-crm/service db:migrate` as a controlled deployment step using the target `DATABASE_URL`, and require success before deploying code that depends on the new schema. Do not run this command against a different environment by mistake.
4. Confirm the migration ledger contains all expected entries, the service passes readiness, and tenant-scoped smoke checks succeed. Keep the previous application artifact available until checks pass.

## Compatibility and recovery

The checked-in chain is proven to install from empty and to upgrade a database at migration 0002 containing legacy contact and account rows with distinct tenant IDs. This does not establish compatibility with an unknown production schema, historical data outside these tables, or every previous application binary. Do not proceed when the actual migration ledger/schema differs from the checked-in 0002 baseline; investigate and make a data-preserving migration plan first.

Migrations are forward-only operationally: Drizzle does not provide automatic down migrations here. Do not attempt to reverse migration 0003 by dropping tenant tables/constraints, or migration 0002 by recreating its previous uniqueness indexes. Restoring earlier uniqueness rules can fail if data has since been written that satisfies the new archived-row semantics. After migration succeeds, an application rollback is permitted only if the previous binary is verified to tolerate the additive tenant tables/constraints and backfilled tenant rows; otherwise keep the new application version and roll forward with a corrective migration. If migration fails, stop deployment, preserve the failed database for diagnosis, capture the database error and migration ledger (without credentials or customer data), and restore the verified pre-deployment backup or apply a reviewed forward fix. Never manually delete migration ledger rows to force a retry.

The migration test suite creates uniquely named temporary databases and drops them after the run. Run it only with `MIGRATION_TEST_DATABASE_URL` pointed at a disposable PostgreSQL instance where the role can create/drop databases; it does not migrate the named database itself. The test covers clean install, an upgrade from migration 0002 with pre-existing contact and account data, tenant isolation constraints, uniqueness, and relationship-date checks.

## Service transaction behavior

`ServiceDatabase.transaction(context, operation)` supplies a schema-typed Drizzle transaction and immutable operation context to the callback. Successful callbacks commit; thrown/rejected callbacks roll back and rethrow. Nested work must reuse the passed transaction; if an explicit savepoint is needed, call `transaction()` on that transaction handle. Do not start a second root transaction for work that belongs to the same atomic operation.

Each service transaction sets PostgreSQL transaction-local `statement_timeout` and `lock_timeout` before invoking application code. Defaults are 30 seconds and 5 seconds respectively and can be changed through `PG_STATEMENT_TIMEOUT_MS` and `PG_LOCK_TIMEOUT_MS`; the configured lock timeout must be positive and less than the statement timeout. These bound individual statements and lock waits, not total transaction duration. The connection timeout (`PG_CONNECT_TIMEOUT_MS`) is separate. Integration coverage for commit, rollback, nested savepoints, timeout settings, and pool reuse is part of the migration integration suite and runs only when `MIGRATION_TEST_DATABASE_URL` targets a disposable PostgreSQL server.

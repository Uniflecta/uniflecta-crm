# Uniflecta Copilot Instructions

## Project Shape

- Use Node.js 22+, pnpm workspaces, and strict TypeScript.
- Preserve the modular monolith: `apps/web`, `apps/service`, one PostgreSQL database, and synchronous analysis until an approved architecture decision says otherwise.
- Keep changes focused. Do not add packages, services, queues, caches, workers, object storage, or cross-cutting frameworks speculatively.
- Respect workspace ownership:
  - `apps/web`: Next.js UI and typed API adapters; no authoritative business rules.
  - `apps/service`: Fastify API and authoritative product logic.
- Shared packages must not depend on applications. Backend modules communicate through deliberate exported interfaces, not another module's internals or persistence code.

## Implementation Rules

- Derive types from TypeBox and Drizzle definitions where appropriate; do not maintain duplicate DTO types and validators.
- Accept `unknown` at untrusted boundaries and narrow it with runtime validation. Avoid `any` and do not weaken the base TypeScript settings.
- Keep Fastify route handlers thin: authenticate, validate, invoke the owning module, and map a schema-defined response.
- Define TypeBox schemas for applicable request bodies, path parameters, queries, headers, public responses, and stable machine-readable errors.
- Do not expose database rows, provider payloads, stack traces, secrets, or internal identifiers through public contracts.
- Put storage invariants in PostgreSQL constraints and transactions where possible. Make migrations safe across partial deployment and application rollback.
- Add dependencies only when they remove substantial work, enforce an important invariant, or provide a security-sensitive or operationally expensive capability.

## Testing and Validation

- Add the lowest-level deterministic test that proves each behavior change.
- New tenant-owned resources require positive authorization and cross-workspace negative tests.
- Entitlement changes require allowed and denied cases. Billing changes require duplicate, replay, out-of-order, and lifecycle-state tests.
- Keep unit and integration tests with the owning project.
- Before completing a change, run focused tests first, then the applicable project checks. Repository commands include:

```sh
pnpm test
pnpm typecheck
pnpm build
pnpm --filter <package> test
pnpm --filter @uniflecta/web lint
```

- Report which checks ran and disclose checks that could not run. Do not fix unrelated failures or rewrite unrelated user changes.

## Documentation and Review

- Update documentation with changes to contracts, analyzer support, limits, data lifecycle, deployment, or operational procedures.
- Propose a focused architecture decision before introducing a new deployment unit, data store, queue, cache, major framework, or provider replacement.
- In review, prioritize correctness, tenant isolation, boundary integrity, failure behavior, data exposure, migration safety, and test evidence over stylistic preference.

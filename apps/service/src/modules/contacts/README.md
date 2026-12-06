# Contacts and accounts foundation

This module contains the first M01 implementation increment, not a complete contacts/accounts feature.

## Persistence scope

The Drizzle schema currently covers tenant-scoped contacts and accounts, addresses, contact emails/phones/profiles, classifications, tags, external identifiers, contact-account affiliations, consent events, and effective-dated person-to-person/account-to-account relationships. Generated PostgreSQL migrations are in `apps/service/drizzle/`.

Multi-valued details are normalized into child tables. Composite `(tenant_id, record_id)` foreign keys prevent links from crossing tenant boundaries. Archived addresses and contact methods are excluded from active uniqueness and primary-value indexes. Account names, relationship endpoints/strength, and date ordering have database checks.

## Runtime and security boundary

- The service validates database/runtime configuration, manages a PostgreSQL pool, and exposes liveness/readiness checks without returning connection details.
- Tenant-scoped plugins resolve a validated `x-tenant-id` selector only after an injected identity provider verifies the caller and the database membership resolver finds an active actor and tenant membership. The selector itself never grants access.
- Identity-provider and authorization-policy adapters are intentionally unconfigured in the production entrypoint. The service denies unauthenticated requests and the policy defaults to deny; no contact or account data routes are registered yet.
- The `x-test-subject-id` adapter is available only when explicitly enabled in test mode. Never use client-supplied identity headers in production.
- The latest tenant/org schema and composite ownership constraints are captured by the generated migration, but it has not been applied to a database as part of this increment.

## Important constraints

- Account hierarchy validation is provided by `assertAccountParentChangeIsAcyclic()`. Callers must read the hierarchy and persist the parent update in a transaction with suitable locking or optimistic concurrency; the helper alone cannot prevent races.
- Effective dates are inclusive. Primary-affiliation overlap beyond the open-ended uniqueness index must be checked transactionally by the owning service.
- Consent events preserve policy inputs and evidence fields, but do not by themselves establish lawful basis, consent validity, suppression behavior, immutable audit, or retention compliance.
- Deletion, audit/history, domain event publication, duplicate merge, enrichment, activity timelines, attachments, ownership access control, and favorites/recent/follow features still require their owning-module contracts.

## Next step

Configure the approved verified-identity and authorization adapters, then add tenant-scoped repositories and TypeBox-validated contact/account operations before wiring UI data access. Keep route handlers thin and test tenant isolation with both permitted and cross-tenant denied cases.

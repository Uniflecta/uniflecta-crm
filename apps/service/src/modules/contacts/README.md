# Contacts and accounts foundation

This module contains the first M01 implementation increment, not a complete contacts/accounts feature.

## Persistence scope

The Drizzle schema currently covers tenant-scoped contacts and accounts, addresses, contact emails/phones/profiles, classifications, tags, external identifiers, contact-account affiliations, consent events, and effective-dated person-to-person/account-to-account relationships. Generated PostgreSQL migrations are in `apps/service/drizzle/`.

Multi-valued details are normalized into child tables. Composite `(tenant_id, record_id)` foreign keys prevent links from crossing tenant boundaries. Archived addresses and contact methods are excluded from active uniqueness and primary-value indexes. Account names, relationship endpoints/strength, and date ordering have database checks.

## Important constraints

- M09 identity/tenant authorization is not implemented. Tenant IDs are required but must come from validated request context; owner and actor IDs await the shared identity contract. Do not expose these tables through routes until authorization is in place.
- Account hierarchy validation is provided by `assertAccountParentChangeIsAcyclic()`. Callers must read the hierarchy and persist the parent update in a transaction with suitable locking or optimistic concurrency; the helper alone cannot prevent races.
- Effective dates are inclusive. Primary-affiliation overlap beyond the open-ended uniqueness index must be checked transactionally by the owning service.
- Consent events preserve policy inputs and evidence fields, but do not by themselves establish lawful basis, consent validity, suppression behavior, immutable audit, or retention compliance.
- Deletion, audit/history, domain event publication, duplicate merge, enrichment, activity timelines, attachments, ownership access control, and favorites/recent/follow features still require their owning-module contracts.

## Next step

Implement the minimum tenant/actor/authorization boundary, then add repositories and TypeBox-validated contact/account operations before wiring UI data access.

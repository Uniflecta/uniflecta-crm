# Validation, errors, retries, and idempotency

The shared baseline and approval gates are recorded in [ADR-0006](../../../../design-docs/adr/0006-validation-error-retry-idempotency-contract.md).

## Validate at boundaries

Treat request data, database-driver errors, and provider responses as `unknown`. Validate with the owning TypeBox/domain schema or narrow properties through runtime checks before use. Do not cast untrusted values to domain types, use `any`, or echo invalid values in errors. Owning modules define field-level validation and response contracts.

The service currently maps recognized Fastify request validation and malformed JSON to a generic HTTP 400 response: `VALIDATION_ERROR`. It intentionally omits the validator's issue list and input. This is a safe interim baseline, not a complete endpoint error contract.

## Internal categories and public disclosure

Classify outcomes as validation, authorization, not-found/non-disclosure, conflict, dependency failure, retryable transaction conflict, permanent failure, ambiguous outcome, or internal failure. Categories are for control flow and operational reasoning; they do not prescribe a public HTTP status/code for every endpoint. Preserve existing non-disclosing authorization and not-found behavior. Public responses must not contain stack traces, SQL or constraint names, credentials, provider payloads, raw rejected input, or unapproved internal IDs.

## Retry safety

`classifyPostgresWriteError` identifies selected SQLSTATE outcomes. It does not execute retries. Retry only at an owning operation boundary after proving the complete operation is safe to replay. Replay the entire bounded transaction, keep external effects outside retryable work unless they have an approved idempotency contract, and do not retry permanent failures. A retryable database code alone is not proof that the business operation is replay-safe.

If the caller loses a response after an external side effect may have occurred, classify the result as ambiguous. Do not assume failure and repeat the side effect. The owning module must define an authoritative query, idempotent provider operation, reconciliation/manual-review path, or remain disabled.

## Idempotency is consumer-gated

There is no shared durable idempotency implementation today. Do not invent a header or use an in-memory cache as replay protection. Before adding persistence, an owning consumer must define key scope (including tenant, actor, and operation as applicable), key validation, request fingerprint/payload mismatch, duplicate and concurrent-in-progress behavior, response replay, atomicity with the business effect, crash recovery, expiry/retention/cleanup, late retries, and M15 audit/data-lifecycle obligations.

Add deterministic tests for duplicate and concurrent requests, malformed keys, expiry, and ambiguous outcomes at the consumer boundary. Prove that duplicate attempts do not repeat business effects. Use PostgreSQL integration tests when correctness depends on durable transactions or unique constraints.
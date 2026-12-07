import { Type, type Static } from "@fastify/type-provider-typebox";
import type { AuthorizationAction } from "../../security/authorization.js";

export const ADMINISTRATION_CONTRACT_VERSION = "m18.administration.v1" as const;

/** JSON-only, bounded values; owner adapters still validate semantic schemas. */
const AdministrationJsonScalarSchema = Type.Union([
  Type.Null(),
  Type.Boolean(),
  Type.Number(),
  Type.String({ maxLength: 8192 }),
]);
export const AdministrationJsonValueSchema = Type.Union([
  AdministrationJsonScalarSchema,
  Type.Array(AdministrationJsonScalarSchema, { maxItems: 100 }),
  Type.Record(
    Type.String({ minLength: 1, maxLength: 128 }),
    AdministrationJsonScalarSchema,
    { maxProperties: 100 },
  ),
]);
export type AdministrationJsonValue = Static<typeof AdministrationJsonValueSchema>;

const noAdditionalProperties = { additionalProperties: false } as const;
const uuid = Type.String({ format: "uuid" });
const segment = Type.String({ pattern: "^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$", maxLength: 128 });
const commandName = Type.String({ pattern: "^[a-z][a-z0-9.-]{0,127}$" });
const idempotencyKey = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._~-]+$" });
const versionHeader = Type.String({ pattern: '^"[0-9]{1,16}"$' });

export const AdministrationOperationIdSchema = Type.Union([
  Type.Literal("configuration.read"),
  Type.Literal("configuration.write"),
  Type.Literal("organization.command"),
  Type.Literal("governance.action"),
  Type.Literal("operations.command"),
]);
export type AdministrationOperationId = Static<typeof AdministrationOperationIdSchema>;

export interface AdministrationOperationContract {
  readonly id: AdministrationOperationId;
  readonly permission: Extract<AuthorizationAction, `administration:${string}`>;
  readonly tenantScope: "verified_actor_context";
  readonly disclosure: string;
  readonly concurrency: string;
  readonly idempotency: string;
  readonly reauthentication: "M09_policy_required; deny_if_unavailable";
  readonly audit: string;
}

/**
 * Contract inventory for the first M18 API boundary. It names only operation
 * families; owner modules continue to define the supported commands and data.
 */
export const ADMINISTRATION_OPERATIONS = {
  "configuration.read": {
    id: "configuration.read",
    permission: "administration:configuration.read",
    tenantScope: "verified_actor_context",
    disclosure: "Return only the requested published owner-projected value; no drafts, counts, or cross-tenant existence signals.",
    concurrency: "An explicit revision or owner-defined default; never infer latest and never resolve drafts.",
    idempotency: "Not applicable to a read.",
    reauthentication: "M09_policy_required; deny_if_unavailable",
    audit: "Required successful-access evidence before disclosure; denied-attempt capture follows the approved M15 category policy.",
  },
  "configuration.write": {
    id: "configuration.write",
    permission: "administration:configuration.write",
    tenantScope: "verified_actor_context",
    disclosure: "Return only a safe revision/version receipt; never echo storage rows, credentials, or rejected values.",
    concurrency: "Required If-Match version; stale versions return the stable conflict error.",
    idempotency: "Required Idempotency-Key passed to the owner; replay guarantees belong to that owner contract.",
    reauthentication: "M09_policy_required; deny_if_unavailable",
    audit: "Required successful-mutation evidence coupled by the approved M15/M19 transaction contract; missing capture prevents success.",
  },
  "organization.command": {
    id: "organization.command",
    permission: "administration:organization.manage",
    tenantScope: "verified_actor_context",
    disclosure: "Return a safe owner-defined outcome only after authorization; no membership enumeration or cross-tenant existence signal.",
    concurrency: "The owner command declares and enforces any target version/precondition.",
    idempotency: "Required Idempotency-Key passed to M09; M18 provides no replay guarantee.",
    reauthentication: "M09_policy_required; deny_if_unavailable",
    audit: "Required successful-mutation evidence coupled by the approved M15/M19 transaction contract; missing capture prevents success.",
  },
  "governance.action": {
    id: "governance.action",
    permission: "administration:governance.act",
    tenantScope: "verified_actor_context",
    disclosure: "Return a safe governance receipt for the authorized candidate only; no hidden candidate metadata is disclosed.",
    concurrency: "Required If-Match version on the reviewed candidate; decisions on changed candidates conflict.",
    idempotency: "Required Idempotency-Key; duplicate-decision behavior is defined by the M18 governance owner contract.",
    reauthentication: "M09_policy_required; deny_if_unavailable",
    audit: "Required successful-decision evidence; missing M15 capture prevents success.",
  },
  "operations.command": {
    id: "operations.command",
    permission: "administration:operations.command",
    tenantScope: "verified_actor_context",
    disclosure: "Return a bounded owner-defined status/reference; do not expose diagnostics, provider payloads, or unrelated tenant state.",
    concurrency: "Owner-defined target precondition, limit, and retry-safety rules are mandatory before a command is enabled.",
    idempotency: "Required Idempotency-Key passed to the owner; M18 never blindly retries ambiguous external effects.",
    reauthentication: "M09_policy_required; deny_if_unavailable",
    audit: "Required invocation/result evidence according to the owner contract; missing required M15 capture prevents success.",
  },
} as const satisfies Record<AdministrationOperationId, AdministrationOperationContract>;

export const ConfigurationPathSchema = Type.Object(
  { namespace: segment, key: segment },
  noAdditionalProperties,
);
export type ConfigurationPath = Static<typeof ConfigurationPathSchema>;

export const ConfigurationReadQuerySchema = Type.Object(
  { revision: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })) },
  noAdditionalProperties,
);
export type ConfigurationReadQuery = Static<typeof ConfigurationReadQuerySchema>;

export const ConfigurationWriteBodySchema = Type.Object(
  { value: AdministrationJsonValueSchema },
  noAdditionalProperties,
);
export type ConfigurationWriteBody = Static<typeof ConfigurationWriteBodySchema>;

export const ConfigurationReadResponseSchema = Type.Object(
  {
    contractVersion: Type.Literal(ADMINISTRATION_CONTRACT_VERSION),
    namespace: segment,
    key: segment,
    revision: Type.String({ minLength: 1, maxLength: 128 }),
    version: Type.Integer({ minimum: 0 }),
    value: AdministrationJsonValueSchema,
  },
  noAdditionalProperties,
);
export type ConfigurationReadResponse = Static<typeof ConfigurationReadResponseSchema>;

export const AdministrationReceiptSchema = Type.Object(
  {
    contractVersion: Type.Literal(ADMINISTRATION_CONTRACT_VERSION),
    outcome: Type.Union([Type.Literal("completed"), Type.Literal("accepted")]),
    version: Type.Optional(Type.Integer({ minimum: 0 })),
    operationReference: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  noAdditionalProperties,
);
export type AdministrationReceipt = Static<typeof AdministrationReceiptSchema>;

const tenantHeaders = {
  "x-tenant-id": uuid,
};
const transportHeaders = { additionalProperties: true } as const;
export const ConfigurationReadHeadersSchema = Type.Object(tenantHeaders, transportHeaders);
export const ConfigurationWriteHeadersSchema = Type.Object(
  { ...tenantHeaders, "if-match": versionHeader, "idempotency-key": idempotencyKey },
  transportHeaders,
);
export const CommandHeadersSchema = Type.Object(
  { ...tenantHeaders, "idempotency-key": idempotencyKey, "if-match": Type.Optional(versionHeader) },
  transportHeaders,
);
export const GovernanceHeadersSchema = Type.Object(
  { ...tenantHeaders, "if-match": versionHeader, "idempotency-key": idempotencyKey },
  transportHeaders,
);

export const OrganizationCommandParamsSchema = Type.Object(
  { command: commandName },
  noAdditionalProperties,
);
export const OrganizationCommandBodySchema = Type.Object(
  { targetId: Type.String({ minLength: 1, maxLength: 128 }), input: AdministrationJsonValueSchema },
  noAdditionalProperties,
);
export const GovernanceActionParamsSchema = Type.Object(
  { action: commandName },
  noAdditionalProperties,
);
export const GovernanceActionBodySchema = Type.Object(
  { candidateId: Type.String({ minLength: 1, maxLength: 128 }), input: AdministrationJsonValueSchema },
  noAdditionalProperties,
);
export const OperationsCommandParamsSchema = Type.Object(
  { command: commandName },
  noAdditionalProperties,
);
export const OperationsCommandBodySchema = Type.Object(
  { targetId: Type.String({ minLength: 1, maxLength: 128 }), input: AdministrationJsonValueSchema },
  noAdditionalProperties,
);

export interface AdministrationAuditFacts {
  readonly contractVersion: typeof ADMINISTRATION_CONTRACT_VERSION;
  readonly operationId: AdministrationOperationId;
  readonly actorId: string;
  readonly tenantId: string;
  readonly requestId: string;
  readonly outcome: "success";
}

export interface AdministrationAuditAdapter {
  /**
   * Must enforce the operation's M15 capture/failure semantics. For mutations,
   * evidence and the owning mutation share the approved transaction boundary.
   * It must not persist input values, secrets, or provider payloads.
   */
  runWithEvidence<T>(
    facts: AdministrationAuditFacts,
    operation: () => Promise<T>,
  ): Promise<T>;
}

/** Adapter signal used when required M15 evidence cannot be captured. */
export class AdministrationAuditUnavailableError extends Error {
  constructor() {
    super("Required administration audit evidence is unavailable.");
    this.name = "AdministrationAuditUnavailableError";
  }
}
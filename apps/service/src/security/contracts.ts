import { Type, type Static } from "@fastify/type-provider-typebox";

/** Versioned, persistence-independent contracts owned by M09. */
export const M09_CONTRACT_VERSION = "m09.v1" as const;

const contractVersion = Type.Literal(M09_CONTRACT_VERSION);
const identifier = Type.String({ minLength: 1, maxLength: 256 });
const uuid = Type.String({ format: "uuid" });
const timestamp = Type.String({ format: "date-time" });
const noAdditionalProperties = { additionalProperties: false } as const;

/** An authenticated, adapter-verified principal; not a tenant authorization context. */
export const AuthenticationPrincipalSchema = Type.Object(
  {
    contractVersion,
    issuer: Type.String({ minLength: 1, maxLength: 2048 }),
    subjectId: identifier,
    authenticatedAt: Type.Optional(timestamp),
    assurance: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  noAdditionalProperties,
);
export type AuthenticationPrincipal = Static<typeof AuthenticationPrincipalSchema>;

export const AuthenticationOutcomeSchema = Type.Union([
  Type.Object(
    { contractVersion, outcome: Type.Literal("authenticated"), principal: AuthenticationPrincipalSchema },
    noAdditionalProperties,
  ),
  Type.Object(
    {
      contractVersion,
      outcome: Type.Literal("rejected"),
      reason: Type.Union([
        Type.Literal("unauthenticated"),
        Type.Literal("identity_inactive"),
        Type.Literal("provider_unavailable"),
        Type.Literal("invalid_credential"),
      ]),
    },
    noAdditionalProperties,
  ),
]);
export type AuthenticationOutcome = Static<typeof AuthenticationOutcomeSchema>;

/** Client input only selects a tenant; it never establishes authority. */
export const TenantSelectionSchema = Type.Object(
  { contractVersion, tenantId: uuid },
  noAdditionalProperties,
);
export type TenantSelection = Static<typeof TenantSelectionSchema>;

/** Effective membership is produced by M09 after authoritative validation. */
export const EffectiveMembershipSchema = Type.Object(
  {
    contractVersion,
    principal: AuthenticationPrincipalSchema,
    actorId: uuid,
    tenantId: uuid,
    membershipId: uuid,
    status: Type.Literal("active"),
    version: Type.Integer({ minimum: 0 }),
  },
  noAdditionalProperties,
);
export type EffectiveMembership = Static<typeof EffectiveMembershipSchema>;

/** Server-established request actor; never parsed from caller data. */
export const EffectiveActorContextSchema = Type.Object(
  {
    contractVersion,
    issuer: Type.String({ minLength: 1, maxLength: 2048 }),
    subjectId: identifier,
    actorId: uuid,
    tenantId: uuid,
    membershipId: uuid,
    membershipVersion: Type.Optional(Type.Integer({ minimum: 0 })),
    membershipType: Type.Optional(Type.Union([Type.Literal("standard"), Type.Literal("guest")])),
    guestExpiresAt: Type.Optional(timestamp),
    authenticatedAt: Type.Optional(timestamp),
    assurance: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  noAdditionalProperties,
);
export type EffectiveActorContext = Static<typeof EffectiveActorContextSchema>;

export const M09ResourceTypeSchema = Type.String({ pattern: "^[a-z][a-z0-9._-]{0,127}$" });
export const M09ActionSchema = Type.String({ pattern: "^[a-z][a-z0-9._:-]{0,127}$" });
export const ResourceAttributeValueSchema = Type.Union([
  Type.String({ maxLength: 2048 }),
  Type.Number(),
  Type.Boolean(),
  Type.Null(),
  Type.Array(Type.Union([Type.String({ maxLength: 2048 }), Type.Number(), Type.Boolean(), Type.Null()]), { maxItems: 100 }),
]);

/** Attributes must be assembled from verified/owner-approved sources, not request payloads. */
export const ResourceAttributesSchema = Type.Object(
  {
    contractVersion,
    resourceType: M09ResourceTypeSchema,
    resourceId: Type.Optional(identifier),
    tenantId: uuid,
    attributes: Type.Record(Type.String({ pattern: "^[a-z][a-zA-Z0-9_.-]{0,127}$" }), ResourceAttributeValueSchema),
  },
  noAdditionalProperties,
);
export type ResourceAttributes = Static<typeof ResourceAttributesSchema>;

export const PermissionEvaluationRequestSchema = Type.Object(
  {
    contractVersion,
    actor: EffectiveActorContextSchema,
    action: M09ActionSchema,
    resource: ResourceAttributesSchema,
    expectedPolicyVersion: Type.Optional(Type.Integer({ minimum: 0 })),
    expectedMembershipVersion: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  noAdditionalProperties,
);
export type PermissionEvaluationRequest = Static<typeof PermissionEvaluationRequestSchema>;

export const DecisionReasonSchema = Type.Union([
  Type.Literal("allowed"),
  Type.Literal("default_deny"),
  Type.Literal("explicit_deny"),
  Type.Literal("identity_inactive"),
  Type.Literal("tenant_inactive"),
  Type.Literal("membership_inactive"),
  Type.Literal("invalid_tenant_selection"),
  Type.Literal("step_up_required"),
  Type.Literal("stale_version"),
  Type.Literal("dependency_unavailable"),
  Type.Literal("invalid_policy_state"),
]);

export const PolicyDecisionSchema = Type.Object(
  {
    contractVersion,
    effect: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
    reason: DecisionReasonSchema,
    policyVersion: Type.Optional(Type.Integer({ minimum: 0 })),
    membershipVersion: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  noAdditionalProperties,
);
export type PolicyDecision = Static<typeof PolicyDecisionSchema>;

export const FieldDecisionSchema = Type.Object(
  {
    contractVersion,
    field: Type.String({ minLength: 1, maxLength: 128 }),
    operation: Type.Union([
      Type.Literal("read"),
      Type.Literal("write"),
      Type.Literal("export"),
      Type.Literal("sensitive"),
    ]),
    effect: Type.Union([Type.Literal("allow"), Type.Literal("deny"), Type.Literal("mask"), Type.Literal("omit")]),
    reason: DecisionReasonSchema,
    policyVersion: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  noAdditionalProperties,
);
export type FieldDecision = Static<typeof FieldDecisionSchema>;

export const StepUpRequirementSchema = Type.Object(
  {
    contractVersion,
    required: Type.Literal(true),
    action: M09ActionSchema,
    requiredAssurance: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    maxAuthenticationAgeSeconds: Type.Integer({ minimum: 0, maximum: 86_400 }),
  },
  noAdditionalProperties,
);
export type StepUpRequirement = Static<typeof StepUpRequirementSchema>;

/** Minimal audit handoff; secrets and provider payloads have no fields in this contract. */
export const SecurityAuditEventSchema = Type.Object(
  {
    contractVersion,
    eventType: Type.String({ pattern: "^m09\\.[a-z][a-z0-9_.-]{0,95}$" }),
    occurredAt: timestamp,
    outcome: Type.Union([Type.Literal("success"), Type.Literal("failure"), Type.Literal("denied")]),
    requestId: identifier,
    actorId: Type.Optional(uuid),
    subjectId: Type.Optional(identifier),
    tenantId: Type.Optional(uuid),
    reason: Type.Optional(Type.String({ pattern: "^[a-z][a-z0-9_.-]{0,95}$" })),
    policyVersion: Type.Optional(Type.Integer({ minimum: 0 })),
    membershipVersion: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  noAdditionalProperties,
);
export type SecurityAuditEvent = Static<typeof SecurityAuditEventSchema>;

export type InternalSecurityReason =
  | "unauthenticated"
  | "identity_inactive"
  | "invalid_tenant_selection"
  | "tenant_inactive"
  | "membership_inactive"
  | "action_denied"
  | "step_up_required"
  | "stale_version"
  | "dependency_unavailable";

export type PublicSecurityErrorCode =
  | "UNAUTHENTICATED"
  | "IDENTITY_INACTIVE"
  | "TENANT_SELECTION_INVALID"
  | "TENANT_ACCESS_DENIED"
  | "FORBIDDEN"
  | "STEP_UP_REQUIRED"
  | "STALE_VERSION"
  | "DEPENDENCY_UNAVAILABLE";

export interface PublicSecurityError {
  readonly error: string;
  readonly code: PublicSecurityErrorCode;
}

const publicStatusCodes: Record<PublicSecurityErrorCode, 400 | 401 | 403 | 409 | 503> = {
  UNAUTHENTICATED: 401,
  IDENTITY_INACTIVE: 401,
  TENANT_SELECTION_INVALID: 400,
  TENANT_ACCESS_DENIED: 403,
  FORBIDDEN: 403,
  STEP_UP_REQUIRED: 403,
  STALE_VERSION: 409,
  DEPENDENCY_UNAVAILABLE: 503,
};

/** Safe exception shape for service handlers; internal detail stays out of JSON. */
export class M09SecurityError extends Error {
  readonly statusCode: 400 | 401 | 403 | 409 | 503;

  constructor(
    readonly publicError: PublicSecurityError,
    readonly reason: InternalSecurityReason,
  ) {
    super(publicError.error);
    this.name = "M09SecurityError";
    this.statusCode = publicStatusCodes[publicError.code];
  }

  get code(): PublicSecurityErrorCode {
    return this.publicError.code;
  }
}

export const PublicSecurityErrorSchema = Type.Object(
  {
    error: Type.String({ minLength: 1, maxLength: 128 }),
    code: Type.Union([
      Type.Literal("UNAUTHENTICATED"),
      Type.Literal("IDENTITY_INACTIVE"),
      Type.Literal("TENANT_SELECTION_INVALID"),
      Type.Literal("TENANT_ACCESS_DENIED"),
      Type.Literal("FORBIDDEN"),
      Type.Literal("STEP_UP_REQUIRED"),
      Type.Literal("STALE_VERSION"),
      Type.Literal("DEPENDENCY_UNAVAILABLE"),
    ]),
  },
  noAdditionalProperties,
);

const publicErrorDetails: Record<PublicSecurityErrorCode, PublicSecurityError> = {
  UNAUTHENTICATED: { error: "Authentication is required.", code: "UNAUTHENTICATED" },
  IDENTITY_INACTIVE: { error: "The authenticated identity is not active.", code: "IDENTITY_INACTIVE" },
  TENANT_SELECTION_INVALID: { error: "A valid tenant selection is required.", code: "TENANT_SELECTION_INVALID" },
  // Deliberately identical for inactive tenants and missing/inactive memberships.
  TENANT_ACCESS_DENIED: { error: "The authenticated identity cannot access this tenant.", code: "TENANT_ACCESS_DENIED" },
  FORBIDDEN: { error: "The requested operation is not permitted.", code: "FORBIDDEN" },
  STEP_UP_REQUIRED: { error: "Additional authentication is required.", code: "STEP_UP_REQUIRED" },
  STALE_VERSION: { error: "The security state has changed. Retry the request.", code: "STALE_VERSION" },
  DEPENDENCY_UNAVAILABLE: { error: "The request could not be completed.", code: "DEPENDENCY_UNAVAILABLE" },
};

/** Maps detailed internal outcomes to stable, non-sensitive public responses. */
export function toPublicSecurityError(reason: InternalSecurityReason): PublicSecurityError {
  const code: PublicSecurityErrorCode = reason === "tenant_inactive" || reason === "membership_inactive"
    ? "TENANT_ACCESS_DENIED"
    : reason === "invalid_tenant_selection"
      ? "TENANT_SELECTION_INVALID"
      : reason === "action_denied"
        ? "FORBIDDEN"
        : reason === "step_up_required"
          ? "STEP_UP_REQUIRED"
          : reason === "stale_version"
            ? "STALE_VERSION"
            : reason === "dependency_unavailable"
              ? "DEPENDENCY_UNAVAILABLE"
              : reason === "identity_inactive"
                ? "IDENTITY_INACTIVE"
                : "UNAUTHENTICATED";
  return publicErrorDetails[code];
}

export function createM09SecurityError(reason: InternalSecurityReason): M09SecurityError {
  return new M09SecurityError(toPublicSecurityError(reason), reason);
}

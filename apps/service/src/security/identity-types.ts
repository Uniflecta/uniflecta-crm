/** Minimal verified actor identity shared by request and transaction contexts. */
export interface ActorContext {
  readonly contractVersion: "m09.v1";
  readonly issuer: string;
  readonly subjectId: string;
  readonly actorId: string;
  readonly tenantId: string;
  readonly membershipId: string;
  /** Authoritative membership revision used by downstream policy checks. */
  readonly membershipVersion?: number;
  readonly authenticatedAt?: string;
  readonly assurance?: string;
}

/** Stable subject established by a trusted identity adapter. */
export interface VerifiedIdentity {
  readonly contractVersion: "m09.v1";
  readonly issuer: string;
  readonly subjectId: string;
  readonly authenticatedAt?: string;
  readonly assurance?: string;
}

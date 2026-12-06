/** Minimal verified actor identity shared by request and transaction contexts. */
export interface ActorContext {
  readonly subjectId: string;
  readonly actorId: string;
  readonly tenantId: string;
  readonly membershipId: string;
}

/** Stable subject established by a trusted identity adapter. */
export interface VerifiedIdentity {
  readonly subjectId: string;
}

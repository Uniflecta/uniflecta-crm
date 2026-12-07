import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Algorithm, hash, verify } from "@node-rs/argon2";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import {
  actors,
  browserSessions,
  localCredentials,
  recoveryChallenges,
  securitySessions,
  tenantMemberships,
  tenants,
} from "../persistence/schema.js";
import type { OperationContext } from "./operation-context.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_PASSWORD_LENGTH = 1_024;
const RECOVERY_TTL_MS = 15 * 60_000;
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export interface RecoveryAuditEvent {
  readonly eventId: string;
  readonly eventType: "m09.recovery.requested" | "m09.recovery.notification_sent" | "m09.recovery.delivery_failed" | "m09.recovery.completed";
  readonly occurredAt: Date;
  readonly outcome: "success" | "failure";
  /** Authoritative subject reference; never used to derive actor or tenant scope. */
  readonly subjectActorId?: string;
}

/** M15 adapter; append must use the supplied transaction and must not persist secrets. */
export interface RecoveryAuditSink {
  append(transaction: ServiceTransaction, context: OperationContext, event: RecoveryAuditEvent): Promise<void>;
}

/** M19 abuse-control adapter. `key` is a one-way digest, never the submitted username/token. */
export interface RecoveryRateLimiter {
  consume(input: { readonly operation: "initiate" | "complete"; readonly tenantId: string; readonly key: string }): Promise<boolean>;
}

/** M16 adapter resolves a verified delivery address internally; no address is passed to this module. */
export interface RecoveryNotificationDelivery {
  sendRecovery(input: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly challengeId: string;
    readonly secret: string;
    readonly expiresAt: string;
  }): Promise<void>;
}

export interface AccountRecoveryStore {
  createChallenge(input: {
    readonly context: OperationContext;
    readonly tenantId: string;
    readonly normalizedUsername: string;
    readonly secretHash: string;
    readonly expiresAt: Date;
    readonly event: RecoveryAuditEvent;
  }): Promise<{ readonly challengeId: string; readonly actorId: string } | null>;
  recordRequestAttempt(input: { readonly context: OperationContext; readonly event: RecoveryAuditEvent }): Promise<void>;
  activateChallenge(input: {
    readonly context: OperationContext;
    readonly challengeId: string;
    readonly event: RecoveryAuditEvent;
  }): Promise<void>;
  invalidateChallenge(input: {
    readonly context: OperationContext;
    readonly challengeId: string;
    readonly event: RecoveryAuditEvent;
  }): Promise<void>;
  inspectChallenge(secretHash: string): Promise<{
    readonly challengeId: string;
    readonly tenantId: string;
    readonly actorId: string;
    readonly secretHash: string;
    readonly credentialVersion: number;
    readonly actorSecurityVersion: number;
    readonly membershipVersion: number;
    readonly tenantAuthorizationVersion: number;
    readonly passwordHash: string;
    readonly expiresAt: Date;
  } | null>;
  completeRecovery(input: {
    readonly context: OperationContext;
    readonly challengeId: string;
    readonly secretHash: string;
    readonly expectedCredentialVersion: number;
    readonly passwordHash: string;
    readonly event: RecoveryAuditEvent;
  }): Promise<void>;
}

export type AccountRecoveryErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_CHALLENGE"
  | "EXPIRED_CHALLENGE"
  | "THROTTLED"
  | "PASSWORD_POLICY"
  | "DEPENDENCY_UNAVAILABLE";

export class AccountRecoveryError extends Error {
  constructor(readonly code: AccountRecoveryErrorCode) {
    super(code);
    this.name = "AccountRecoveryError";
  }
}

export interface RecoveryInitiationReceipt {
  readonly accepted: true;
  readonly message: "If this is a local account, recovery instructions will be sent. For federated sign-in, use your identity provider's recovery process.";
}

const GENERIC_RECEIPT: RecoveryInitiationReceipt = Object.freeze({
  accepted: true,
  message: "If this is a local account, recovery instructions will be sent. For federated sign-in, use your identity provider's recovery process.",
});

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function validUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

function validArgon2idHash(value: string): boolean {
  return /^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function digestEqual(actual: string, expected: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(actual) || !/^[0-9a-f]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function validateRecoveryEvent(event: RecoveryAuditEvent, expectedType: RecoveryAuditEvent["eventType"]): void {
  if (!event || !UUID_PATTERN.test(event.eventId) || event.eventType !== expectedType ||
    !(event.occurredAt instanceof Date) || !Number.isFinite(event.occurredAt.getTime()) ||
    (event.outcome !== "success" && event.outcome !== "failure") ||
    (event.subjectActorId !== undefined && !UUID_PATTERN.test(event.subjectActorId))) {
    throw new AccountRecoveryError("INVALID_REQUEST");
  }
}

function recoveryRateKey(secret: string, tenantId: string, identifier: string): string {
  return createHmac("sha256", secret).update(`${tenantId}\u0000${identifier}`, "utf8").digest("hex");
}

function normalizeRecoveryUsername(username: string): string | null {
  const normalized = username.normalize("NFKC").trim().toLowerCase();
  if ([...normalized].length < 3 || [...normalized].length > 128 ||
    !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(normalized)) return null;
  return normalized;
}

export class AccountRecoveryService {
  constructor(
    private readonly store: AccountRecoveryStore,
    private readonly rateLimiter: RecoveryRateLimiter,
    private readonly delivery: RecoveryNotificationDelivery,
    private readonly enabled: boolean,
    private readonly minimumPasswordLength: number,
    private readonly rateLimitKeySecret: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!store || !rateLimiter || typeof rateLimiter.consume !== "function" ||
      !delivery || typeof delivery.sendRecovery !== "function" || typeof enabled !== "boolean" ||
      !Number.isInteger(minimumPasswordLength) || minimumPasswordLength < 12 || minimumPasswordLength > 128 ||
      typeof rateLimitKeySecret !== "string" || Buffer.byteLength(rateLimitKeySecret, "utf8") < 32) {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
  }

  /** Always returns the same receipt for eligible, federated-only, disabled, absent, and throttled accounts. */
  async initiate(context: OperationContext, input: { readonly tenantId: string; readonly username: string }): Promise<RecoveryInitiationReceipt> {
    if (!input || typeof input.tenantId !== "string" || input.tenantId.length > 64 || typeof input.username !== "string" ||
      input.username.length > 512 || !validUnicode(input.username)) throw new AccountRecoveryError("INVALID_REQUEST");
    const normalizedUsername = normalizeRecoveryUsername(input.username);
    const rateIdentity = normalizedUsername ?? digest(input.username);
    let allowed: boolean;
    try {
      allowed = await this.rateLimiter.consume({
        operation: "initiate",
        tenantId: isUuid(input.tenantId) ? input.tenantId : "00000000-0000-4000-8000-000000000000",
        key: recoveryRateKey(this.rateLimitKeySecret, input.tenantId, rateIdentity),
      });
    } catch {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
    if (!allowed || !this.enabled || !normalizedUsername || !isUuid(input.tenantId)) return GENERIC_RECEIPT;

    const secret = randomBytes(32).toString("base64url");
    const expiresAt = new Date(this.clock().getTime() + RECOVERY_TTL_MS);
    const event: RecoveryAuditEvent = Object.freeze({
      eventId: randomUUID(),
      eventType: "m09.recovery.requested",
      occurredAt: this.clock(),
      outcome: "success",
    });
    let challenge: { readonly challengeId: string; readonly actorId: string } | null;
    try {
      challenge = await this.store.createChallenge({
        context,
        tenantId: input.tenantId,
        normalizedUsername,
        secretHash: digest(secret),
        expiresAt,
        event,
      });
    } catch {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
    if (!challenge) {
      try {
        await this.store.recordRequestAttempt({ context, event });
      } catch {
        throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
      }
      return GENERIC_RECEIPT;
    }

    try {
      await this.delivery.sendRecovery({
        tenantId: input.tenantId,
        actorId: challenge.actorId,
        challengeId: challenge.challengeId,
        secret,
        expiresAt: expiresAt.toISOString(),
      });
    } catch {
      // A timeout can mean the message was delivered. Invalidate regardless; a failed/ambiguous delivery never leaves a usable secret.
      try {
        await this.store.invalidateChallenge({
          context,
          challengeId: challenge.challengeId,
          event: Object.freeze({
            eventId: randomUUID(),
            eventType: "m09.recovery.delivery_failed",
            occurredAt: this.clock(),
            outcome: "failure",
            subjectActorId: challenge.actorId,
          }),
        });
      } catch {
        // The challenge remains unusable while delivery_pending, but failure to
        // invalidate or capture the outcome must not be reported as a clean path.
        throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
      }
      return GENERIC_RECEIPT;
    }
    // Delivery and database activation are separate systems. If activation or
    // required audit capture fails, leave the challenge unusable and do not
    // misreport the delivery itself as failed or ambiguous.
    try {
      await this.store.activateChallenge({
        context,
        challengeId: challenge.challengeId,
        event: Object.freeze({
          eventId: randomUUID(),
          eventType: "m09.recovery.notification_sent",
          occurredAt: this.clock(),
          outcome: "success",
          subjectActorId: challenge.actorId,
        }),
      });
    } catch {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
    return GENERIC_RECEIPT;
  }

  async complete(context: OperationContext, input: { readonly tenantId: string; readonly secret: string; readonly newPassword: string }): Promise<void> {
    if (!input || !isUuid(input.tenantId) || typeof input.secret !== "string" || !TOKEN_PATTERN.test(input.secret) ||
      typeof input.newPassword !== "string" || input.newPassword.length > MAX_PASSWORD_LENGTH * 4 ||
      !validUnicode(input.newPassword) || input.newPassword.includes("\0")) {
      throw new AccountRecoveryError("INVALID_CHALLENGE");
    }
    const secretHash = digest(input.secret);
    let allowed: boolean;
    try {
      allowed = await this.rateLimiter.consume({
        operation: "complete",
        tenantId: input.tenantId,
        key: createHmac("sha256", this.rateLimitKeySecret).update(secretHash, "utf8").digest("hex"),
      });
    } catch {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
    if (!allowed) throw new AccountRecoveryError("THROTTLED");
    if (!this.enabled) throw new AccountRecoveryError("INVALID_CHALLENGE");
    const codePoints = [...input.newPassword].length;
    if (codePoints < this.minimumPasswordLength || codePoints > MAX_PASSWORD_LENGTH ||
      Buffer.byteLength(input.newPassword, "utf8") > MAX_PASSWORD_LENGTH * 4) {
      throw new AccountRecoveryError("PASSWORD_POLICY");
    }

    let challenge: Awaited<ReturnType<AccountRecoveryStore["inspectChallenge"]>>;
    try {
      challenge = await this.store.inspectChallenge(secretHash);
    } catch {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
    if (!challenge || challenge.tenantId !== input.tenantId) {
      throw new AccountRecoveryError("INVALID_CHALLENGE");
    }
    if (!digestEqual(challenge.secretHash, secretHash)) throw new AccountRecoveryError("INVALID_CHALLENGE");
    if (challenge.expiresAt <= this.clock()) throw new AccountRecoveryError("EXPIRED_CHALLENGE");
    if (!validArgon2idHash(challenge.passwordHash)) throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    try {
      if (await verify(challenge.passwordHash, input.newPassword)) throw new AccountRecoveryError("PASSWORD_POLICY");
    } catch (error) {
      if (error instanceof AccountRecoveryError) throw error;
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }

    let passwordHash: string;
    try {
      passwordHash = await hash(input.newPassword, ARGON2_OPTIONS);
      if (!validArgon2idHash(passwordHash)) throw new Error("invalid verifier result");
    } catch {
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
    try {
      await this.store.completeRecovery({
        context,
        challengeId: challenge.challengeId,
        secretHash,
        expectedCredentialVersion: challenge.credentialVersion,
        passwordHash,
        event: Object.freeze({
          eventId: randomUUID(),
          eventType: "m09.recovery.completed",
          occurredAt: this.clock(),
          outcome: "success",
          subjectActorId: challenge.actorId,
        }),
      });
    } catch (error) {
      if (error instanceof AccountRecoveryError) throw error;
      throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
    }
  }
}

/** PostgreSQL implementation. Challenge consumption, credential update, revocation and M15 handoff are atomic. */
export class DatabaseAccountRecoveryStore implements AccountRecoveryStore {
  constructor(private readonly database: ServiceDatabase, private readonly audit: RecoveryAuditSink) {
    if (!database || !audit || typeof audit.append !== "function") throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
  }

  async createChallenge(input: Parameters<AccountRecoveryStore["createChallenge"]>[0]): Promise<{ challengeId: string; actorId: string } | null> {
    return this.database.transaction(input.context, async (tx) => {
      validateRecoveryEvent(input.event, "m09.recovery.requested");
      if (input.event.outcome !== "success" || input.event.subjectActorId !== undefined) {
        throw new AccountRecoveryError("INVALID_REQUEST");
      }
      const [credential] = await tx.select({ actorId: localCredentials.actorId })
        .from(localCredentials)
        .innerJoin(actors, eq(actors.id, localCredentials.actorId))
        .innerJoin(tenants, eq(tenants.id, localCredentials.tenantId))
        .innerJoin(tenantMemberships, and(
          eq(tenantMemberships.tenantId, localCredentials.tenantId),
          eq(tenantMemberships.actorId, localCredentials.actorId),
        ))
        .where(and(
          eq(localCredentials.tenantId, input.tenantId),
          eq(localCredentials.normalizedUsername, input.normalizedUsername),
          eq(localCredentials.status, "active"),
          eq(actors.status, "active"),
          eq(tenants.status, "active"),
          eq(tenants.localAuthenticationEnabled, true),
          eq(tenantMemberships.status, "active"),
          sql`${tenantMemberships.effectiveFrom} <= now()`,
          sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
        )).for("update").limit(1);

      if (!credential) return null;
      await tx.update(recoveryChallenges).set({
        status: "expired",
        version: sql`${recoveryChallenges.version} + 1`,
      }).where(and(
        eq(recoveryChallenges.tenantId, input.tenantId),
        eq(recoveryChallenges.actorId, credential.actorId),
        eq(recoveryChallenges.status, "pending"),
        sql`${recoveryChallenges.expiresAt} <= now()`,
      ));
      await tx.update(recoveryChallenges).set({
        status: "invalidated",
        invalidatedAt: new Date(),
        version: sql`${recoveryChallenges.version} + 1`,
      }).where(and(
        eq(recoveryChallenges.tenantId, input.tenantId),
        eq(recoveryChallenges.actorId, credential.actorId),
        or(eq(recoveryChallenges.status, "pending"), eq(recoveryChallenges.status, "delivery_pending"))!,
      ));
      const [versionState] = await tx.select({
        credentialVersion: localCredentials.version,
        actorSecurityVersion: actors.securityVersion,
        membershipVersion: tenantMemberships.version,
        tenantAuthorizationVersion: tenants.authorizationVersion,
      }).from(localCredentials)
        .innerJoin(actors, eq(actors.id, localCredentials.actorId))
        .innerJoin(tenants, eq(tenants.id, localCredentials.tenantId))
        .innerJoin(tenantMemberships, and(
          eq(tenantMemberships.tenantId, localCredentials.tenantId),
          eq(tenantMemberships.actorId, localCredentials.actorId),
        ))
        .where(and(eq(localCredentials.tenantId, input.tenantId), eq(localCredentials.actorId, credential.actorId)))
        .limit(1);
      if (!versionState) throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
      const [created] = await tx.insert(recoveryChallenges).values({
        tenantId: input.tenantId,
        actorId: credential.actorId,
        credentialVersion: versionState.credentialVersion,
        actorSecurityVersion: versionState.actorSecurityVersion,
        membershipVersion: versionState.membershipVersion,
        tenantAuthorizationVersion: versionState.tenantAuthorizationVersion,
        secretHash: input.secretHash,
        expiresAt: input.expiresAt,
        status: "delivery_pending",
      }).returning({ id: recoveryChallenges.id });
      await this.audit.append(tx, input.context, {
        ...input.event,
      });
      return { challengeId: created.id, actorId: credential.actorId };
    });
  }

  async recordRequestAttempt(input: Parameters<AccountRecoveryStore["recordRequestAttempt"]>[0]): Promise<void> {
    validateRecoveryEvent(input.event, "m09.recovery.requested");
    if (input.event.outcome !== "success" || input.event.subjectActorId !== undefined) {
      throw new AccountRecoveryError("INVALID_REQUEST");
    }
    await this.database.transaction(input.context, async (tx) => {
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async invalidateChallenge(input: Parameters<AccountRecoveryStore["invalidateChallenge"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      validateRecoveryEvent(input.event, "m09.recovery.delivery_failed");
      if (input.event.outcome !== "failure" || !input.event.subjectActorId) throw new AccountRecoveryError("INVALID_REQUEST");
      const [row] = await tx.update(recoveryChallenges).set({
        status: "invalidated",
        invalidatedAt: new Date(),
        version: sql`${recoveryChallenges.version} + 1`,
      }).where(and(
        eq(recoveryChallenges.id, input.challengeId),
        or(eq(recoveryChallenges.status, "pending"), eq(recoveryChallenges.status, "delivery_pending"))!,
      ))
        .returning({ tenantId: recoveryChallenges.tenantId, actorId: recoveryChallenges.actorId });
        if (!row || input.event.subjectActorId !== row.actorId) throw new AccountRecoveryError("INVALID_CHALLENGE");
        await this.audit.append(tx, input.context, input.event);
    });
  }

  async activateChallenge(input: Parameters<AccountRecoveryStore["activateChallenge"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      validateRecoveryEvent(input.event, "m09.recovery.notification_sent");
      if (input.event.outcome !== "success" || !input.event.subjectActorId) throw new AccountRecoveryError("INVALID_REQUEST");
      const [activated] = await tx.update(recoveryChallenges).set({ status: "pending" })
        .where(and(
          eq(recoveryChallenges.id, input.challengeId),
          eq(recoveryChallenges.status, "delivery_pending"),
        ))
        .returning({ id: recoveryChallenges.id, tenantId: recoveryChallenges.tenantId, actorId: recoveryChallenges.actorId });
      if (!activated || input.event.subjectActorId !== activated.actorId ||
        input.event.eventType !== "m09.recovery.notification_sent" || input.event.outcome !== "success") {
        throw new AccountRecoveryError("DEPENDENCY_UNAVAILABLE");
      }
      await this.audit.append(tx, input.context, input.event);
    });
  }

  async inspectChallenge(secretHash: string): Promise<{
    challengeId: string; tenantId: string; actorId: string; credentialVersion: number;
    actorSecurityVersion: number; membershipVersion: number; tenantAuthorizationVersion: number;
    secretHash: string; passwordHash: string; expiresAt: Date;
  } | null> {
    const [row] = await this.database.orm.select({
      challengeId: recoveryChallenges.id,
      tenantId: recoveryChallenges.tenantId,
      actorId: recoveryChallenges.actorId,
      credentialVersion: recoveryChallenges.credentialVersion,
      actorSecurityVersion: recoveryChallenges.actorSecurityVersion,
      membershipVersion: recoveryChallenges.membershipVersion,
      tenantAuthorizationVersion: recoveryChallenges.tenantAuthorizationVersion,
      passwordHash: localCredentials.passwordHash,
      expiresAt: recoveryChallenges.expiresAt,
      storedHash: recoveryChallenges.secretHash,
      challengeStatus: recoveryChallenges.status,
      credentialStatus: localCredentials.status,
      actorStatus: actors.status,
      tenantStatus: tenants.status,
      localAuthenticationEnabled: tenants.localAuthenticationEnabled,
      membershipStatus: tenantMemberships.status,
      effectiveFrom: tenantMemberships.effectiveFrom,
      effectiveUntil: tenantMemberships.effectiveUntil,
      credentialCurrentVersion: localCredentials.version,
      actorSecurityCurrentVersion: actors.securityVersion,
      membershipCurrentVersion: tenantMemberships.version,
      tenantAuthorizationCurrentVersion: tenants.authorizationVersion,
    }).from(recoveryChallenges)
      .innerJoin(localCredentials, and(
        eq(localCredentials.tenantId, recoveryChallenges.tenantId),
        eq(localCredentials.actorId, recoveryChallenges.actorId),
      ))
      .innerJoin(actors, eq(actors.id, recoveryChallenges.actorId))
      .innerJoin(tenants, eq(tenants.id, recoveryChallenges.tenantId))
      .innerJoin(tenantMemberships, and(
        eq(tenantMemberships.tenantId, recoveryChallenges.tenantId),
        eq(tenantMemberships.actorId, recoveryChallenges.actorId),
      ))
      .where(eq(recoveryChallenges.secretHash, secretHash)).limit(1);
    const eligible = row && digestEqual(row.storedHash, secretHash) && row.challengeStatus === "pending" &&
      row.credentialStatus === "active" && row.actorStatus === "active" && row.tenantStatus === "active" &&
      row.localAuthenticationEnabled && row.membershipStatus === "active" &&
      row.effectiveFrom <= new Date() && (row.effectiveUntil === null || row.effectiveUntil > new Date()) &&
      row.credentialVersion === row.credentialCurrentVersion &&
      row.actorSecurityVersion === row.actorSecurityCurrentVersion &&
      row.membershipVersion === row.membershipCurrentVersion &&
      row.tenantAuthorizationVersion === row.tenantAuthorizationCurrentVersion;
    if (!eligible || !row) return null;
    if (row.expiresAt <= new Date()) {
      return {
        challengeId: row.challengeId,
        tenantId: row.tenantId,
        actorId: row.actorId,
        secretHash: row.storedHash,
        credentialVersion: row.credentialVersion,
        actorSecurityVersion: row.actorSecurityVersion,
        membershipVersion: row.membershipVersion,
        tenantAuthorizationVersion: row.tenantAuthorizationVersion,
        passwordHash: row.passwordHash,
        expiresAt: row.expiresAt,
      };
    }
    return {
      challengeId: row.challengeId,
      tenantId: row.tenantId,
      actorId: row.actorId,
      secretHash: row.storedHash,
      credentialVersion: row.credentialVersion,
      actorSecurityVersion: row.actorSecurityVersion,
      membershipVersion: row.membershipVersion,
      tenantAuthorizationVersion: row.tenantAuthorizationVersion,
      passwordHash: row.passwordHash,
      expiresAt: row.expiresAt,
    };
  }

  async completeRecovery(input: Parameters<AccountRecoveryStore["completeRecovery"]>[0]): Promise<void> {
    await this.database.transaction(input.context, async (tx) => {
      validateRecoveryEvent(input.event, "m09.recovery.completed");
      if (input.event.outcome !== "success" || !input.event.subjectActorId) throw new AccountRecoveryError("INVALID_REQUEST");
      const [challenge] = await tx.select().from(recoveryChallenges)
        .where(eq(recoveryChallenges.id, input.challengeId)).for("update").limit(1);
      if (!challenge || challenge.status !== "pending" || challenge.expiresAt <= new Date() ||
        challenge.actorId !== input.event.subjectActorId ||
        !digestEqual(challenge.secretHash, input.secretHash)) {
        throw new AccountRecoveryError(challenge && challenge.expiresAt <= new Date() ? "EXPIRED_CHALLENGE" : "INVALID_CHALLENGE");
      }
      const [credential] = await tx.select({ version: localCredentials.version })
        .from(localCredentials).where(and(
          eq(localCredentials.tenantId, challenge.tenantId),
          eq(localCredentials.actorId, challenge.actorId),
          eq(localCredentials.status, "active"),
          eq(localCredentials.version, input.expectedCredentialVersion),
          eq(localCredentials.version, challenge.credentialVersion),
        )).for("update").limit(1);
      if (!credential) throw new AccountRecoveryError("INVALID_CHALLENGE");
      const eligible = await tx.select({ actorId: actors.id })
        .from(actors)
        .innerJoin(tenants, eq(tenants.id, challenge.tenantId))
        .innerJoin(tenantMemberships, and(
          eq(tenantMemberships.tenantId, challenge.tenantId),
          eq(tenantMemberships.actorId, challenge.actorId),
        ))
        .where(and(
          eq(actors.id, challenge.actorId),
          eq(actors.status, "active"),
          eq(tenants.status, "active"),
          eq(tenants.localAuthenticationEnabled, true),
          eq(tenantMemberships.status, "active"),
          sql`${tenantMemberships.effectiveFrom} <= now()`,
          sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
        )).for("update").limit(1);
      if (eligible.length !== 1) throw new AccountRecoveryError("INVALID_CHALLENGE");
      const [currentState] = await tx.select({
        actorSecurityVersion: actors.securityVersion,
        membershipVersion: tenantMemberships.version,
        tenantAuthorizationVersion: tenants.authorizationVersion,
      }).from(actors)
        .innerJoin(tenantMemberships, and(
          eq(tenantMemberships.actorId, actors.id),
          eq(tenantMemberships.tenantId, challenge.tenantId),
        ))
        .innerJoin(tenants, eq(tenants.id, challenge.tenantId))
        .where(eq(actors.id, challenge.actorId)).limit(1);
      if (currentState.actorSecurityVersion !== challenge.actorSecurityVersion ||
        currentState.membershipVersion !== challenge.membershipVersion ||
        currentState.tenantAuthorizationVersion !== challenge.tenantAuthorizationVersion) {
        throw new AccountRecoveryError("INVALID_CHALLENGE");
      }
      const [updatedCredential] = await tx.update(localCredentials).set({
        passwordHash: input.passwordHash,
        passwordChangedAt: new Date(),
        updatedAt: new Date(),
        version: sql`${localCredentials.version} + 1`,
      }).where(and(
        eq(localCredentials.tenantId, challenge.tenantId),
        eq(localCredentials.actorId, challenge.actorId),
        eq(localCredentials.status, "active"),
        eq(localCredentials.version, input.expectedCredentialVersion),
      )).returning({ id: localCredentials.id });
      if (!updatedCredential) throw new AccountRecoveryError("INVALID_CHALLENGE");
      await tx.update(recoveryChallenges).set({
        status: "consumed",
        consumedAt: new Date(),
        version: sql`${recoveryChallenges.version} + 1`,
      }).where(and(eq(recoveryChallenges.id, challenge.id), eq(recoveryChallenges.status, "pending")));
      await tx.update(recoveryChallenges).set({
        status: "invalidated",
        invalidatedAt: new Date(),
        version: sql`${recoveryChallenges.version} + 1`,
      }).where(and(
        eq(recoveryChallenges.tenantId, challenge.tenantId),
        eq(recoveryChallenges.actorId, challenge.actorId),
        or(eq(recoveryChallenges.status, "pending"), eq(recoveryChallenges.status, "delivery_pending"))!,
      ));
      await tx.update(actors).set({ securityVersion: sql`${actors.securityVersion} + 1` })
        .where(eq(actors.id, challenge.actorId));
      await tx.update(securitySessions).set({ status: "revoked", revokedAt: new Date(), version: sql`${securitySessions.version} + 1` })
        .where(and(eq(securitySessions.actorId, challenge.actorId), eq(securitySessions.status, "active")));
      await tx.update(browserSessions).set({ revokedAt: new Date() })
        .where(and(eq(browserSessions.actorId, challenge.actorId), isNull(browserSessions.revokedAt)));
      await this.audit.append(tx, input.context, input.event);
    });
  }
}

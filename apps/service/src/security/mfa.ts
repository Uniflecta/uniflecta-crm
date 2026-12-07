import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { Type } from "@fastify/type-provider-typebox";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import { actors, browserSessions, mfaFactors, mfaRecoveryCodes, stepUpGrants, tenantMemberships, tenants } from "../persistence/schema.js";
import { AuditAppendService, AuditEventRegistry } from "../modules/audit/append.js";
import type { ActorContext } from "./identity-types.js";
import type { OperationContext } from "./operation-context.js";
import type { StepUpRequirement } from "./contracts.js";

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const OTP_PATTERN = /^\d{6}$/u;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_WINDOW = 1;
const ENROLLMENT_TTL_MS = 10 * 60_000;
const STEP_UP_TTL_MS = 5 * 60_000;

export const mfaAuditRegistry = new AuditEventRegistry([
  ["m09.mfa.enrollment_started", "mfa_enrollment_started"],
  ["m09.mfa.enrollment_completed", "mfa_enrollment_completed"],
  ["m09.mfa.factor_disabled", "mfa_factor_disabled"],
  ["m09.mfa.recovery_code_used", "mfa_recovery_code_used"],
  ["m09.mfa.step_up_succeeded", "mfa_step_up_succeeded"],
].map(([eventType, operation]) => ({
  eventType: eventType as string,
  category: "security" as const,
  operation: operation as string,
  subjectType: "actor",
  sourceKind: "web" as const,
  detailsSchema: Type.Object({ method: Type.Union([Type.Literal("totp"), Type.Literal("recovery_code")]), ...(operation === "mfa_step_up_succeeded" ? { action: Type.String({ minLength: 1, maxLength: 128 }) } : {}) }, { additionalProperties: false }),
})));

export function createMfaAuditAppendService(): AuditAppendService {
  return new AuditAppendService(mfaAuditRegistry);
}

export interface MfaAuditInput {
  readonly eventType: string;
  readonly actorId: string;
  readonly occurredAt: Date;
  readonly details: { readonly method: "totp" | "recovery_code"; readonly action?: string };
}

export interface MfaRateLimiter {
  consume(input: { readonly operation: "verify"; readonly tenantId: string; readonly key: string }): Promise<boolean>;
}

export interface MfaFactorSnapshot {
  readonly encryptedSecret: string;
  readonly status: "pending" | "active" | "disabled";
  readonly enrollmentExpiresAt: Date;
  readonly lastAcceptedCounter: number | null;
}

export interface MfaStore {
  beginEnrollment(input: { readonly context: OperationContext; readonly encryptedSecret: string; readonly expiresAt: Date; readonly event: MfaAuditInput }): Promise<void>;
  getFactor(actor: ActorContext): Promise<MfaFactorSnapshot | null>;
  activateFactor(input: { readonly context: OperationContext; readonly expectedCounter: number; readonly recoveryCodeHashes: readonly string[]; readonly event: MfaAuditInput }): Promise<boolean>;
  completeStepUp(input: { readonly context: OperationContext; readonly sessionIdHash: string; readonly action: string; readonly assurance: string; readonly authenticatedAt: Date; readonly expiresAt: Date; readonly counter?: number; readonly recoveryCodeHash?: string; readonly event: MfaAuditInput }): Promise<boolean>;
  disableFactor(input: { readonly context: OperationContext; readonly counter?: number; readonly recoveryCodeHash?: string; readonly event: MfaAuditInput }): Promise<boolean>;
  hasStepUp(input: { readonly actor: ActorContext; readonly sessionIdHash: string; readonly action: string; readonly requiredAssurance?: string; readonly now: Date }): Promise<boolean>;
  getTenantMfaRequired(tenantId: string): Promise<boolean>;
}

export type MfaErrorCode = "INVALID_REQUEST" | "INVALID_FACTOR" | "FACTOR_NOT_ENROLLED" | "ENROLLMENT_EXPIRED" | "THROTTLED" | "AUTHORIZATION_DENIED" | "STEP_UP_REQUIRED" | "DEPENDENCY_UNAVAILABLE";
export class MfaError extends Error {
  constructor(readonly code: MfaErrorCode) {
    super(code);
    this.name = "MfaError";
  }
}

export interface MfaAuthorization {
  authorize(actor: ActorContext, operation: "enroll" | "disable"): Promise<boolean>;
}

/** Fail-closed policy adapter: federated assurance is interpreted by the reviewed IdP-specific mapper. */
export function enforceMfaPolicy(input: {
  readonly required: boolean;
  readonly identityMode: "local" | "federated";
  readonly localFactorActive: boolean;
  readonly assurance?: string;
  readonly federatedAssuranceAccepted?: (assurance: string | undefined) => boolean;
}): void {
  if (!input.required) return;
  if (input.identityMode === "local" && input.localFactorActive) return;
  if (input.identityMode === "federated" && input.federatedAssuranceAccepted?.(input.assurance) === true) return;
  throw new MfaError("STEP_UP_REQUIRED");
}

function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) result += BASE32[(value << (5 - bits)) & 31];
  return result;
}

function decodeBase32(value: string): Buffer {
  let bits = 0;
  let buffer = 0;
  const output: number[] = [];
  for (const character of value.replace(/=+$/u, "").toUpperCase()) {
    const digit = BASE32.indexOf(character);
    if (digit < 0) throw new MfaError("INVALID_FACTOR");
    buffer = (buffer << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      output.push((buffer >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function totpCounterAt(time: Date): number {
  return Math.floor(time.getTime() / 1000 / TOTP_PERIOD_SECONDS);
}

export function createTotpCode(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeBase32(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
  return String(binary % 1_000_000).padStart(6, "0");
}

function matchingCounter(secret: string, code: string, now: Date): number | null {
  if (!OTP_PATTERN.test(code)) return null;
  const current = totpCounterAt(now);
  for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset += 1) {
    const candidate = current + offset;
    const expected = createTotpCode(secret, candidate);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return candidate;
  }
  return null;
}

function recoveryHash(secret: string, code: string): string {
  return createHmac("sha256", secret).update(code, "utf8").digest("hex");
}

function issueRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const value = randomBytes(10).toString("hex").toUpperCase();
    return `${value.slice(0, 5)}-${value.slice(5, 10)}-${value.slice(10, 15)}-${value.slice(15, 20)}`;
  });
}

function normalizeRecoveryCode(value: string): string {
  return value.replaceAll("-", "").replaceAll(" ", "").toUpperCase();
}

export class AesGcmMfaSecretProtector {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new TypeError("MFA secret encryption key must be 256 bits.");
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
  }

  decrypt(value: string): string {
    const [version, iv, tag, body, extra] = value.split(".");
    if (version !== "v1" || !iv || !tag || !body || extra !== undefined) throw new MfaError("DEPENDENCY_UNAVAILABLE");
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    } catch {
      throw new MfaError("DEPENDENCY_UNAVAILABLE");
    }
  }
}

export class MfaService {
  constructor(
    private readonly store: MfaStore,
    private readonly limiter: MfaRateLimiter,
    private readonly authorization: MfaAuthorization,
    private readonly protector: AesGcmMfaSecretProtector,
    private readonly rateLimitKeySecret: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!store || !limiter || !authorization || Buffer.byteLength(rateLimitKeySecret, "utf8") < 32) throw new MfaError("DEPENDENCY_UNAVAILABLE");
  }

  async beginEnrollment(context: OperationContext): Promise<{ secret: string; otpauthUri: string }> {
    const actor = this.requireActor(context);
    this.requireRecent(actor, 10 * 60);
    if (!(await this.authorize(actor, "enroll"))) throw new MfaError("AUTHORIZATION_DENIED");
    const existing = await this.getOptionalFactor(actor);
    if (existing?.status === "active") throw new MfaError("AUTHORIZATION_DENIED");
    const secret = encodeBase32(randomBytes(20));
    const now = this.clock();
    const event = this.event("m09.mfa.enrollment_started", actor, { method: "totp" });
    try {
      await this.store.beginEnrollment({ context, encryptedSecret: this.protector.encrypt(secret), expiresAt: new Date(now.getTime() + ENROLLMENT_TTL_MS), event });
    } catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
    const label = encodeURIComponent(`${actor.issuer}:${actor.subjectId}`);
    const issuer = encodeURIComponent("Uniflecta CRM");
    return Object.freeze({ secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` });
  }

  async confirmEnrollment(context: OperationContext, code: string): Promise<{ recoveryCodes: readonly string[] }> {
    const actor = this.requireActor(context);
    this.requireRecent(actor, 10 * 60);
    if (!(await this.authorize(actor, "enroll"))) throw new MfaError("AUTHORIZATION_DENIED");
    const factor = await this.getActiveOrPending(actor);
    if (factor.status !== "pending") throw new MfaError("INVALID_REQUEST");
    if (factor.enrollmentExpiresAt <= this.clock()) throw new MfaError("ENROLLMENT_EXPIRED");
    const secret = this.protector.decrypt(factor.encryptedSecret);
    const counter = matchingCounter(secret, code, this.clock());
    if (counter === null) throw new MfaError("INVALID_FACTOR");
    const recoveryCodes = issueRecoveryCodes();
    const hashes = recoveryCodes.map((item) => recoveryHash(this.rateLimitKeySecret, normalizeRecoveryCode(item)));
    const event = this.event("m09.mfa.enrollment_completed", actor, { method: "totp" });
    try {
      if (!(await this.store.activateFactor({ context, expectedCounter: counter, recoveryCodeHashes: hashes, event }))) throw new MfaError("INVALID_FACTOR");
    } catch (error) {
      if (error instanceof MfaError) throw error;
      throw new MfaError("DEPENDENCY_UNAVAILABLE");
    }
    return Object.freeze({ recoveryCodes: Object.freeze(recoveryCodes) });
  }

  async verifyForStepUp(input: { readonly context: OperationContext; readonly sessionId: string; readonly action: string; readonly code: string }): Promise<void> {
    const actor = this.requireActor(input.context);
    if (!SESSION_ID_PATTERN.test(input.sessionId) || !/^[a-z][a-z0-9._:-]{0,127}$/u.test(input.action)) throw new MfaError("INVALID_REQUEST");
    let allowed: boolean;
    try {
      allowed = await this.limiter.consume({ operation: "verify", tenantId: actor.tenantId, key: createHmac("sha256", this.rateLimitKeySecret).update(`${actor.tenantId}\0${actor.actorId}`, "utf8").digest("hex") });
    } catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
    if (!allowed) throw new MfaError("THROTTLED");

    const factor = await this.getActiveOrPending(actor);
    if (factor.status !== "active") throw new MfaError("FACTOR_NOT_ENROLLED");
    const now = this.clock();
    const authenticatedAt = now;
    let assurance = "urn:uniflecta:assurance:mfa";
    let method: MfaAuditInput["details"]["method"] = "totp";
    const counter = matchingCounter(this.protector.decrypt(factor.encryptedSecret), input.code, now);
    let codeHash: string | undefined;
    try {
      if (counter === null && /^[A-F0-9 -]{20,23}$/iu.test(input.code)) {
        codeHash = recoveryHash(this.rateLimitKeySecret, normalizeRecoveryCode(input.code));
        assurance = "urn:uniflecta:assurance:mfa-recovery";
        method = "recovery_code";
      }
    } catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
    try {
      const event = this.event("m09.mfa.step_up_succeeded", actor, { method, action: input.action });
      const accepted = await this.store.completeStepUp({ context: input.context, sessionIdHash: hashSession(input.sessionId), action: input.action, assurance, authenticatedAt, expiresAt: new Date(now.getTime() + STEP_UP_TTL_MS), ...(counter === null ? {} : { counter }), ...(codeHash ? { recoveryCodeHash: codeHash } : {}), event });
      if (!accepted) throw new MfaError("INVALID_FACTOR");
    } catch (error) {
      if (error instanceof MfaError) throw error;
      throw new MfaError("DEPENDENCY_UNAVAILABLE");
    }
  }

  async requireStepUp(input: { readonly actor: ActorContext; readonly sessionId: string; readonly requirement: StepUpRequirement }): Promise<void> {
    const { actor, requirement } = input;
    if (requirement.contractVersion !== "m09.v1" || requirement.required !== true || !SESSION_ID_PATTERN.test(input.sessionId)) throw new MfaError("INVALID_REQUEST");
    const now = this.clock();
    const authenticatedAt = input.actor.authenticatedAt ? new Date(input.actor.authenticatedAt) : null;
    if (authenticatedAt && Number.isFinite(authenticatedAt.getTime()) && now.getTime() - authenticatedAt.getTime() >= 0 && now.getTime() - authenticatedAt.getTime() <= requirement.maxAuthenticationAgeSeconds * 1000 &&
      (!requirement.requiredAssurance || input.actor.assurance === requirement.requiredAssurance)) return;
    try {
      if (await this.store.hasStepUp({ actor, sessionIdHash: hashSession(input.sessionId), action: requirement.action, ...(requirement.requiredAssurance ? { requiredAssurance: requirement.requiredAssurance } : {}), now })) return;
    } catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
    throw new MfaError("STEP_UP_REQUIRED");
  }

  async requireTenantMfa(input: { readonly actor: ActorContext; readonly identityMode: "local" | "federated"; readonly localMfaVerified?: boolean; readonly federatedAssuranceAccepted?: (assurance: string | undefined) => boolean }): Promise<void> {
    let required: boolean;
    try { required = await this.store.getTenantMfaRequired(input.actor.tenantId); }
    catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
    if (!required) return;
    enforceMfaPolicy({ required, identityMode: input.identityMode, localFactorActive: input.localMfaVerified === true, assurance: input.actor.assurance, federatedAssuranceAccepted: input.federatedAssuranceAccepted });
  }

  async disable(context: OperationContext, currentCode: string): Promise<void> {
    const actor = this.requireActor(context);
    this.requireRecent(actor, 5 * 60);
    if (!(await this.authorize(actor, "disable"))) throw new MfaError("AUTHORIZATION_DENIED");
    const factor = await this.getActiveOrPending(actor);
    if (factor.status !== "active") throw new MfaError("FACTOR_NOT_ENROLLED");
    const counter = matchingCounter(this.protector.decrypt(factor.encryptedSecret), currentCode, this.clock());
    let codeHash: string | undefined;
    try {
      if (counter === null && /^[A-F0-9 -]{20,23}$/iu.test(currentCode)) codeHash = recoveryHash(this.rateLimitKeySecret, normalizeRecoveryCode(currentCode));
      const event = this.event("m09.mfa.factor_disabled", actor, { method: "totp" });
      if (!(await this.store.disableFactor({ context, ...(counter === null ? {} : { counter }), ...(codeHash ? { recoveryCodeHash: codeHash } : {}), event }))) throw new MfaError("INVALID_FACTOR");
    } catch (error) {
      if (error instanceof MfaError) throw error;
      throw new MfaError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private requireActor(context: OperationContext): ActorContext {
    const actor = context?.actor;
    if (!actor || !Object.isFrozen(context) || !Object.isFrozen(actor) || actor.contractVersion !== "m09.v1") throw new MfaError("INVALID_REQUEST");
    return actor;
  }

  private requireRecent(actor: ActorContext, maxAgeSeconds: number): void {
    const authenticatedAt = actor.authenticatedAt ? new Date(actor.authenticatedAt) : null;
    const age = authenticatedAt ? this.clock().getTime() - authenticatedAt.getTime() : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(age) || age < 0 || age > maxAgeSeconds * 1000) throw new MfaError("STEP_UP_REQUIRED");
  }

  private async authorize(actor: ActorContext, operation: "enroll" | "disable"): Promise<boolean> {
    try { return await this.authorization.authorize(actor, operation); }
    catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
  }

  private async getActiveOrPending(actor: ActorContext): Promise<MfaFactorSnapshot> {
    try {
      const factor = await this.store.getFactor(actor);
      if (!factor) throw new MfaError("FACTOR_NOT_ENROLLED");
      return factor;
    } catch (error) {
      if (error instanceof MfaError) throw error;
      throw new MfaError("DEPENDENCY_UNAVAILABLE");
    }
  }

  private async getOptionalFactor(actor: ActorContext): Promise<MfaFactorSnapshot | null> {
    try { return await this.store.getFactor(actor); }
    catch { throw new MfaError("DEPENDENCY_UNAVAILABLE"); }
  }

  private event(eventType: string, actor: ActorContext, details: MfaAuditInput["details"]): MfaAuditInput {
    return Object.freeze({ eventType, actorId: actor.actorId, occurredAt: this.clock(), details: Object.freeze(details) });
  }

}

function hashSession(sessionId: string): string {
  return createHash("sha256").update(sessionId, "utf8").digest("base64url");
}

/** PostgreSQL implementation. Required audit writes share each factor mutation transaction. */
export class MfaDatabaseStore implements MfaStore {
  constructor(private readonly database: Pick<ServiceDatabase, "orm" | "transaction">, private readonly audit: AuditAppendService) {}

  async beginEnrollment(input: { context: OperationContext; encryptedSecret: string; expiresAt: Date; event: MfaAuditInput }): Promise<void> {
    await this.database.transaction(input.context, async (tx, context) => {
      const actorId = context.actor!.actorId;
      await tx.select({ id: actors.id }).from(actors).where(eq(actors.id, actorId)).for("update");
      const activeFactor = await tx.select({ id: mfaFactors.id }).from(mfaFactors).where(and(eq(mfaFactors.tenantId, context.actor!.tenantId), eq(mfaFactors.actorId, actorId), eq(mfaFactors.status, "active"))).limit(1);
      if (activeFactor.length) throw new MfaError("AUTHORIZATION_DENIED");
      await tx.insert(mfaFactors).values({ tenantId: context.actor!.tenantId, actorId: context.actor!.actorId, encryptedSecret: input.encryptedSecret, status: "pending", enrollmentExpiresAt: input.expiresAt, verifiedAt: null, lastAcceptedCounter: null, updatedAt: new Date() }).onConflictDoUpdate({
        target: [mfaFactors.tenantId, mfaFactors.actorId],
        set: { encryptedSecret: input.encryptedSecret, status: "pending", enrollmentExpiresAt: input.expiresAt, verifiedAt: null, lastAcceptedCounter: null, version: sql`${mfaFactors.version} + 1`, updatedAt: new Date() },
      });
      await this.append(tx, context, input.event);
    });
  }

  async getFactor(actor: ActorContext): Promise<MfaFactorSnapshot | null> {
    const rows = await this.database.orm.select({ encryptedSecret: mfaFactors.encryptedSecret, status: mfaFactors.status, enrollmentExpiresAt: mfaFactors.enrollmentExpiresAt, lastAcceptedCounter: mfaFactors.lastAcceptedCounter }).from(mfaFactors).where(and(eq(mfaFactors.tenantId, actor.tenantId), eq(mfaFactors.actorId, actor.actorId))).limit(1);
    const row = rows[0];
    return row && (row.status === "pending" || row.status === "active" || row.status === "disabled") ? row as MfaFactorSnapshot : null;
  }

  async activateFactor(input: { context: OperationContext; expectedCounter: number; recoveryCodeHashes: readonly string[]; event: MfaAuditInput }): Promise<boolean> {
    return this.database.transaction(input.context, async (tx, context) => {
      const rows = await tx.update(mfaFactors).set({ status: "active", verifiedAt: new Date(), lastAcceptedCounter: input.expectedCounter, updatedAt: new Date(), version: sql`${mfaFactors.version} + 1` }).where(and(eq(mfaFactors.tenantId, context.actor!.tenantId), eq(mfaFactors.actorId, context.actor!.actorId), eq(mfaFactors.status, "pending"), gt(mfaFactors.enrollmentExpiresAt, new Date()), sql`${mfaFactors.lastAcceptedCounter} IS NULL OR ${mfaFactors.lastAcceptedCounter} < ${input.expectedCounter}`)).returning({ actorId: mfaFactors.actorId });
      if (!rows.length) return false;
      await tx.insert(mfaRecoveryCodes).values(input.recoveryCodeHashes.map((codeHash) => ({ tenantId: context.actor!.tenantId, actorId: context.actor!.actorId, codeHash })));
      await this.append(tx, context, input.event);
      return true;
    });
  }

  async completeStepUp(input: { context: OperationContext; sessionIdHash: string; action: string; assurance: string; authenticatedAt: Date; expiresAt: Date; counter?: number; recoveryCodeHash?: string; event: MfaAuditInput }): Promise<boolean> {
    return this.database.transaction(input.context, async (tx, context) => {
      const actor = context.actor!;
      const now = new Date();
      const sessions = await tx.select({
        expiresAt: browserSessions.expiresAt,
        idleExpiresAt: browserSessions.idleExpiresAt,
        tokenExpiresAt: browserSessions.tokenExpiresAt,
      }).from(browserSessions).innerJoin(actors, eq(actors.id, browserSessions.actorId)).innerJoin(tenantMemberships, and(
        eq(tenantMemberships.id, browserSessions.membershipId),
        eq(tenantMemberships.actorId, browserSessions.actorId),
        eq(tenantMemberships.tenantId, browserSessions.tenantId),
      )).innerJoin(tenants, eq(tenants.id, browserSessions.tenantId)).where(and(
        eq(browserSessions.sessionIdHash, input.sessionIdHash),
        eq(browserSessions.actorId, actor.actorId),
        eq(browserSessions.tenantId, actor.tenantId),
        eq(browserSessions.membershipId, actor.membershipId),
        eq(browserSessions.actorSecurityVersion, actors.securityVersion),
        eq(actors.status, "active"),
        eq(tenantMemberships.status, "active"),
        eq(tenants.status, "active"),
        isNull(browserSessions.revokedAt),
        gt(browserSessions.expiresAt, now),
        gt(browserSessions.idleExpiresAt, now),
        gt(browserSessions.tokenExpiresAt, now),
        sql`${tenantMemberships.effectiveFrom} <= ${now}`,
        sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > ${now}`,
      )).limit(1);
      if (!sessions.length) return false;
      const expiresAt = new Date(Math.min(input.expiresAt.getTime(), sessions[0].expiresAt.getTime(), sessions[0].idleExpiresAt.getTime(), sessions[0].tokenExpiresAt.getTime()));
      if (expiresAt <= now) return false;
      let accepted = false;
      if (input.counter !== undefined) {
        const rows = await tx.update(mfaFactors).set({ lastAcceptedCounter: input.counter, updatedAt: new Date() }).where(and(eq(mfaFactors.tenantId, actor.tenantId), eq(mfaFactors.actorId, actor.actorId), eq(mfaFactors.status, "active"), sql`${mfaFactors.lastAcceptedCounter} IS NULL OR ${mfaFactors.lastAcceptedCounter} < ${input.counter}`)).returning({ actorId: mfaFactors.actorId });
        accepted = rows.length === 1;
      } else if (input.recoveryCodeHash) {
        const rows = await tx.update(mfaRecoveryCodes).set({ consumedAt: new Date() }).where(and(eq(mfaRecoveryCodes.tenantId, actor.tenantId), eq(mfaRecoveryCodes.actorId, actor.actorId), eq(mfaRecoveryCodes.codeHash, input.recoveryCodeHash), isNull(mfaRecoveryCodes.consumedAt))).returning({ id: mfaRecoveryCodes.id });
        accepted = rows.length === 1;
      }
      if (!accepted) return false;
      await tx.insert(stepUpGrants).values({ sessionIdHash: input.sessionIdHash, tenantId: actor.tenantId, actorId: actor.actorId, membershipId: actor.membershipId, action: input.action, assurance: input.assurance, authenticatedAt: input.authenticatedAt, expiresAt }).onConflictDoUpdate({ target: [stepUpGrants.sessionIdHash, stepUpGrants.action], set: { tenantId: actor.tenantId, actorId: actor.actorId, membershipId: actor.membershipId, assurance: input.assurance, authenticatedAt: input.authenticatedAt, expiresAt } });
      await this.append(tx, context, input.event);
      return true;
    });
  }

  async disableFactor(input: { context: OperationContext; counter?: number; recoveryCodeHash?: string; event: MfaAuditInput }): Promise<boolean> {
    return this.database.transaction(input.context, async (tx, context) => {
      const actor = context.actor!;
      let accepted = false;
      if (input.counter !== undefined) {
        const consumed = await tx.update(mfaFactors).set({ lastAcceptedCounter: input.counter, updatedAt: new Date() }).where(and(eq(mfaFactors.tenantId, actor.tenantId), eq(mfaFactors.actorId, actor.actorId), eq(mfaFactors.status, "active"), sql`${mfaFactors.lastAcceptedCounter} IS NULL OR ${mfaFactors.lastAcceptedCounter} < ${input.counter}`)).returning({ actorId: mfaFactors.actorId });
        accepted = consumed.length === 1;
      } else if (input.recoveryCodeHash) {
        const consumed = await tx.update(mfaRecoveryCodes).set({ consumedAt: new Date() }).where(and(eq(mfaRecoveryCodes.tenantId, actor.tenantId), eq(mfaRecoveryCodes.actorId, actor.actorId), eq(mfaRecoveryCodes.codeHash, input.recoveryCodeHash), isNull(mfaRecoveryCodes.consumedAt))).returning({ id: mfaRecoveryCodes.id });
        accepted = consumed.length === 1;
      }
      if (!accepted) return false;
      const rows = await tx.update(mfaFactors).set({ status: "disabled", verifiedAt: null, encryptedSecret: randomBytes(48).toString("base64url"), updatedAt: new Date(), version: sql`${mfaFactors.version} + 1` }).where(and(eq(mfaFactors.tenantId, actor.tenantId), eq(mfaFactors.actorId, actor.actorId), eq(mfaFactors.status, "active"))).returning({ actorId: mfaFactors.actorId });
      if (!rows.length) return false;
      await tx.delete(mfaRecoveryCodes).where(and(eq(mfaRecoveryCodes.tenantId, actor.tenantId), eq(mfaRecoveryCodes.actorId, actor.actorId)));
      await this.append(tx, context, input.event);
      return true;
    });
  }

  async hasStepUp(input: { actor: ActorContext; sessionIdHash: string; action: string; requiredAssurance?: string; now: Date }): Promise<boolean> {
    const rows = await this.database.orm.select({ id: stepUpGrants.id }).from(stepUpGrants).innerJoin(browserSessions, and(eq(browserSessions.sessionIdHash, stepUpGrants.sessionIdHash), eq(browserSessions.actorId, stepUpGrants.actorId), eq(browserSessions.tenantId, stepUpGrants.tenantId), eq(browserSessions.membershipId, stepUpGrants.membershipId))).innerJoin(actors, eq(actors.id, browserSessions.actorId)).innerJoin(tenantMemberships, and(eq(tenantMemberships.id, browserSessions.membershipId), eq(tenantMemberships.actorId, browserSessions.actorId), eq(tenantMemberships.tenantId, browserSessions.tenantId))).innerJoin(tenants, eq(tenants.id, browserSessions.tenantId)).where(and(eq(stepUpGrants.sessionIdHash, input.sessionIdHash), eq(stepUpGrants.tenantId, input.actor.tenantId), eq(stepUpGrants.actorId, input.actor.actorId), eq(stepUpGrants.membershipId, input.actor.membershipId), eq(stepUpGrants.action, input.action), ...(input.requiredAssurance ? [eq(stepUpGrants.assurance, input.requiredAssurance)] : []), gt(stepUpGrants.expiresAt, input.now), isNull(browserSessions.revokedAt), gt(browserSessions.expiresAt, input.now), gt(browserSessions.idleExpiresAt, input.now), gt(browserSessions.tokenExpiresAt, input.now), eq(browserSessions.actorSecurityVersion, actors.securityVersion), eq(actors.status, "active"), eq(tenantMemberships.status, "active"), eq(tenants.status, "active"), sql`${tenantMemberships.effectiveFrom} <= ${input.now}`, sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > ${input.now}`)).limit(1);
    return rows.length === 1;
  }

  async getTenantMfaRequired(tenantId: string): Promise<boolean> {
    const rows = await this.database.orm.select({ required: tenants.localMfaRequired }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!rows[0]) throw new MfaError("DEPENDENCY_UNAVAILABLE");
    return rows[0].required;
  }

  private async append(tx: ServiceTransaction, context: OperationContext, event: MfaAuditInput): Promise<void> {
    await this.audit.append(tx, context, { eventType: event.eventType, eventId: randomUUID(), occurredAt: event.occurredAt.toISOString(), subjectId: event.actorId, outcomeStatus: "success", details: event.details });
  }
}

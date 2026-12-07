import { Algorithm, hash, verify } from "@node-rs/argon2";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { ServiceDatabase } from "../persistence/database.js";
import { actors, browserSessions, localCredentials, securitySessions, tenantMemberships, tenants } from "../persistence/schema.js";
import type { VerifiedIdentity } from "./identity-types.js";

const MAX_USERNAME_LENGTH = 128;
const MAX_PASSWORD_LENGTH = 1_024;
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;
const DUMMY_HASH_PROMISE = hash("M09 dummy password verification", ARGON2_OPTIONS);

export interface LocalAuthenticationPolicy {
  readonly enabled: boolean;
  readonly minimumPasswordLength: number;
}

export interface LocalCredentialRecord {
  readonly actorId: string;
  readonly tenantId: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly version: number;
  readonly credentialStatus: string;
  readonly actorStatus: string;
  readonly tenantStatus: string;
  readonly membershipStatus: string;
  readonly membershipEffectiveFrom: Date;
  readonly membershipEffectiveUntil: Date | null;
  readonly tenantLocalAuthenticationEnabled: boolean;
}

export interface LocalCredentialStore {
  findForAuthentication(tenantId: string, normalizedUsername: string): Promise<LocalCredentialRecord | null>;
  findForActor(tenantId: string, actorId: string): Promise<LocalCredentialRecord | null>;
  updatePassword(tenantId: string, actorId: string, expectedVersion: number, passwordHash: string): Promise<boolean>;
  create(tenantId: string, actorId: string, username: string, passwordHash: string): Promise<void>;
}

/** Must be implemented by the calling M09 administration boundary; no public endpoint bypasses authorization. */
export interface CredentialMutationAuthorizer {
  authorizeEnrollment(tenantId: string, actorId: string): Promise<boolean>;
  authorizePasswordChange(tenantId: string, actorId: string): Promise<boolean>;
}

export class LocalAuthenticationRejectedError extends Error {
  constructor() {
    super("The username or password is invalid.");
    this.name = "LocalAuthenticationRejectedError";
  }
}

export class LocalAuthenticationDisabledError extends Error {
  constructor() {
    super("Local authentication is unavailable.");
    this.name = "LocalAuthenticationDisabledError";
  }
}

export class LocalCredentialPolicyError extends Error {
  constructor() {
    super("The credential does not meet the configured policy.");
    this.name = "LocalCredentialPolicyError";
  }
}

export class LocalCredentialConflictError extends Error {
  constructor() {
    super("The credential cannot be created or changed.");
    this.name = "LocalCredentialConflictError";
  }
}

export class LocalAuthenticationUnavailableError extends Error {
  constructor() {
    super("Local authentication is temporarily unavailable.");
    this.name = "LocalAuthenticationUnavailableError";
  }
}

export function normalizeUsername(username: string): string {
  return username.normalize("NFKC").trim().toLowerCase();
}

export function validateUsername(username: string): string {
  const normalized = normalizeUsername(username);
  if (
    normalized.length < 3 ||
    [...normalized].length > MAX_USERNAME_LENGTH ||
    !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(normalized)
  ) {
    throw new LocalCredentialPolicyError();
  }
  return normalized;
}

function validatePassword(password: string, minimumLength: number): void {
  const codePoints = [...password].length;
  if (codePoints < minimumLength || codePoints > MAX_PASSWORD_LENGTH || password.includes("\0") || !isWellFormedUnicode(password) ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_LENGTH * 4) {
    throw new LocalCredentialPolicyError();
  }
}

export class DatabaseLocalCredentialStore implements LocalCredentialStore {
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async findForAuthentication(tenantId: string, normalizedUsername: string): Promise<LocalCredentialRecord | null> {
    try {
      if (!isUuid(tenantId)) return null;
      if (typeof normalizedUsername !== "string" || normalizedUsername.length < 3 || [...normalizedUsername].length > MAX_USERNAME_LENGTH) return null;
      if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(normalizedUsername)) return null;
      if (normalizeUsername(normalizedUsername) !== normalizedUsername) return null;
      const [row] = await this.baseQuery()
        .where(and(
          eq(localCredentials.tenantId, tenantId),
          eq(localCredentials.normalizedUsername, normalizedUsername),
        ))
        .limit(1);
      return row ?? null;
    } catch {
      throw new LocalAuthenticationUnavailableError();
    }
  }

  async findForActor(tenantId: string, actorId: string): Promise<LocalCredentialRecord | null> {
    try {
      if (!isUuid(tenantId) || !isUuid(actorId)) return null;
      const [row] = await this.baseQuery()
        .where(and(
          eq(localCredentials.tenantId, tenantId),
          eq(localCredentials.actorId, actorId),
        ))
        .limit(1);
      return row ?? null;
    } catch {
      throw new LocalAuthenticationUnavailableError();
    }
  }

  async create(tenantId: string, actorId: string, username: string, passwordHash: string): Promise<void> {
    try {
      if (!isUuid(tenantId) || !isUuid(actorId)) throw new LocalCredentialConflictError();
      if (typeof username !== "string" || typeof passwordHash !== "string" || !isArgon2idHash(passwordHash) ||
        !isWellFormedUnicode(username) || [...username].length > MAX_USERNAME_LENGTH) {
        throw new LocalCredentialPolicyError();
      }
      if (!isWellFormedUnicode(username)) throw new LocalCredentialPolicyError();
      const usernameNormalized = validateUsername(username);
      await this.database.orm.transaction(async (transaction) => {
        const membership = await transaction.select({ actorId: tenantMemberships.actorId })
          .from(tenantMemberships)
          .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
          .innerJoin(actors, eq(tenantMemberships.actorId, actors.id))
          .where(and(
            eq(tenantMemberships.tenantId, tenantId),
            eq(tenantMemberships.actorId, actorId),
            eq(tenantMemberships.status, "active"),
            sql`${tenantMemberships.effectiveFrom} <= now()`,
            sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
            eq(tenants.status, "active"),
            eq(tenants.localAuthenticationEnabled, true),
            eq(actors.status, "active"),
          ))
          .limit(1);
        if (membership.length !== 1) throw new LocalCredentialConflictError();
        await transaction.insert(localCredentials).values({
          tenantId,
          actorId,
          username: usernameNormalized,
          normalizedUsername: usernameNormalized,
          passwordHash,
        });
      });
    } catch (error) {
      if (error instanceof LocalCredentialConflictError || error instanceof LocalCredentialPolicyError) throw error;
      if (isUniqueViolation(error)) throw new LocalCredentialConflictError();
      throw new LocalAuthenticationUnavailableError();
    }
  }

  async updatePassword(tenantId: string, actorId: string, expectedVersion: number, passwordHash: string): Promise<boolean> {
    try {
      if (!isUuid(tenantId) || !isUuid(actorId) || !Number.isInteger(expectedVersion) || expectedVersion < 1 ||
        typeof passwordHash !== "string" || !isArgon2idHash(passwordHash)) return false;
      return await this.database.orm.transaction(async (transaction) => {
        const eligibility = await transaction.select({ actorId: actors.id })
          .from(localCredentials)
          .innerJoin(tenantMemberships, and(
            eq(tenantMemberships.tenantId, localCredentials.tenantId),
            eq(tenantMemberships.actorId, localCredentials.actorId),
          ))
          .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
          .innerJoin(actors, eq(tenantMemberships.actorId, actors.id))
          .where(and(
            eq(localCredentials.tenantId, tenantId),
            eq(localCredentials.actorId, actorId),
            eq(localCredentials.status, "active"),
            eq(localCredentials.version, expectedVersion),
            eq(tenantMemberships.status, "active"),
            eq(tenants.status, "active"),
            eq(tenants.localAuthenticationEnabled, true),
            eq(actors.status, "active"),
            sql`${tenantMemberships.effectiveFrom} <= now()`,
            sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
          ))
          .limit(1);
        if (eligibility.length !== 1) return false;
        const result = await transaction.update(localCredentials)
          .set({
            passwordHash,
            passwordChangedAt: new Date(),
            updatedAt: new Date(),
            version: sql`${localCredentials.version} + 1`,
          })
          .where(and(
            eq(localCredentials.tenantId, tenantId),
            eq(localCredentials.actorId, actorId),
            eq(localCredentials.status, "active"),
            eq(localCredentials.version, expectedVersion),
          ))
          .returning({ id: localCredentials.id });
        if (result.length !== 1) return false;

        // A password change is an actor-wide credential lifecycle event. Keep
        // version invalidation and provider-session revocation atomic with the
        // credential update so no successful change leaves stale sessions active.
        await transaction.update(actors)
          .set({ securityVersion: sql`${actors.securityVersion} + 1` })
          .where(eq(actors.id, actorId));
        await transaction.update(securitySessions)
          .set({
            status: "revoked",
            revokedAt: new Date(),
            version: sql`${securitySessions.version} + 1`,
          })
          .where(and(
            eq(securitySessions.actorId, actorId),
            eq(securitySessions.status, "active"),
          ));
        await transaction.update(browserSessions)
          .set({ revokedAt: new Date() })
          .where(and(
            eq(browserSessions.actorId, actorId),
            isNull(browserSessions.revokedAt),
          ));
        return true;
      });
    } catch {
      throw new LocalAuthenticationUnavailableError();
    }
  }

  private baseQuery() {
    return this.database.orm
      .select({
        actorId: actors.id,
        tenantId: tenants.id,
        username: localCredentials.username,
        passwordHash: localCredentials.passwordHash,
        version: localCredentials.version,
        credentialStatus: localCredentials.status,
        actorStatus: actors.status,
        tenantStatus: tenants.status,
        membershipStatus: tenantMemberships.status,
        membershipEffectiveFrom: tenantMemberships.effectiveFrom,
        membershipEffectiveUntil: tenantMemberships.effectiveUntil,
        tenantLocalAuthenticationEnabled: tenants.localAuthenticationEnabled,
      })
      .from(localCredentials)
      .innerJoin(tenants, eq(localCredentials.tenantId, tenants.id))
      .innerJoin(actors, eq(localCredentials.actorId, actors.id))
      .innerJoin(tenantMemberships, and(
        eq(tenantMemberships.tenantId, localCredentials.tenantId),
        eq(tenantMemberships.actorId, localCredentials.actorId),
      ));
  }
}

export class DefaultLocalAuthenticationService {
  constructor(
    private readonly store: LocalCredentialStore,
    private readonly policy: LocalAuthenticationPolicy,
    private readonly mutationAuthorizer: CredentialMutationAuthorizer,
  ) {
    if (!store || !policy || !mutationAuthorizer) throw new LocalAuthenticationUnavailableError();
    if (typeof policy.enabled !== "boolean" || !Number.isInteger(policy.minimumPasswordLength) ||
      policy.minimumPasswordLength < 12 || policy.minimumPasswordLength > 128) {
      throw new LocalAuthenticationUnavailableError();
    }
    if (!store || typeof store.findForAuthentication !== "function" || typeof store.findForActor !== "function" ||
      typeof store.create !== "function" || typeof store.updatePassword !== "function") {
      throw new LocalAuthenticationUnavailableError();
    }
  }

  private ensureMutationAuthorizer(): void {
    if (!this.mutationAuthorizer || typeof this.mutationAuthorizer.authorizeEnrollment !== "function" ||
      typeof this.mutationAuthorizer.authorizePasswordChange !== "function") {
      throw new LocalAuthenticationUnavailableError();
    }
  }

  private async isAuthorizedMutation(action: "enrollment" | "password-change", tenantId: string, actorId: string): Promise<boolean> {
    try {
      return action === "enrollment"
        ? await this.mutationAuthorizer.authorizeEnrollment(tenantId, actorId)
        : await this.mutationAuthorizer.authorizePasswordChange(tenantId, actorId);
    } catch {
      throw new LocalAuthenticationUnavailableError();
    }
  }

  private hashPassword(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS).then((passwordHash) => {
      if (!isArgon2idHash(passwordHash)) throw new LocalAuthenticationUnavailableError();
      return passwordHash;
    }).catch(() => {
      throw new LocalAuthenticationUnavailableError();
    });
  }

  private isBoundedUsername(username: string): boolean {
    return [...username].length <= MAX_USERNAME_LENGTH && Buffer.byteLength(username, "utf8") <= MAX_USERNAME_LENGTH * 4;
  }

  private isWellFormedUsername(username: string): boolean {
    return isWellFormedUnicode(username);
  }

  private isWellFormedPassword(password: string): boolean {
    return !password.includes("\0") && isWellFormedUnicode(password);
  }

  private validateRecord(record: LocalCredentialRecord): boolean {
    return typeof record.actorId === "string" && isUuid(record.actorId) &&
      typeof record.tenantId === "string" && isUuid(record.tenantId) &&
      isArgon2idHash(record.passwordHash) && Number.isInteger(record.version) && record.version > 0 &&
      typeof record.credentialStatus === "string" && typeof record.actorStatus === "string" &&
      typeof record.tenantStatus === "string" && typeof record.membershipStatus === "string" &&
      typeof record.tenantLocalAuthenticationEnabled === "boolean" &&
      record.membershipEffectiveFrom instanceof Date &&
      (record.membershipEffectiveUntil === null || record.membershipEffectiveUntil instanceof Date);
  }

  private validatePasswordInput(password: string): void {
    if (!isWellFormedUnicode(password) || password.includes("\0")) throw new LocalCredentialPolicyError();
    validatePassword(password, this.policy.minimumPasswordLength);
  }

  private async verifyPassword(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  private async performDummyVerification(password: string): Promise<void> {
    const characters = [...password];
    const boundedPassword = characters.length <= MAX_PASSWORD_LENGTH && Buffer.byteLength(password, "utf8") <= MAX_PASSWORD_LENGTH * 4
      ? password
      : characters.slice(0, MAX_PASSWORD_LENGTH).join("");
    try {
      const dummyHash = await DUMMY_HASH_PROMISE;
      await this.verifyPassword(dummyHash, boundedPassword);
    } catch {
      // The public result remains generic even if the dummy verifier is unavailable.
    }
  }

  private async dummyVerifyForUnknownAccount(password: string): Promise<void> {
    await this.performDummyVerification(password);
  }

  private isWellFormedPasswordInput(password: string): boolean {
    return !password.includes("\0") && isWellFormedUnicode(password);
  }

  private isBoundedPassword(password: string): boolean {
    return [...password].length <= MAX_PASSWORD_LENGTH && Buffer.byteLength(password, "utf8") <= MAX_PASSWORD_LENGTH * 4;
  }

  private isUsableCredential(record: LocalCredentialRecord): boolean {
    return this.validateRecord(record) && isActiveCredential(record);
  }

  private async lookupCredential(operation: () => Promise<LocalCredentialRecord | null>): Promise<LocalCredentialRecord | null> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof LocalAuthenticationUnavailableError) throw error;
      throw new LocalAuthenticationUnavailableError();
    }
  }

  private async credentialForActor(tenantId: string, actorId: string): Promise<LocalCredentialRecord | null> {
    return this.store.findForActor(tenantId, actorId);
  }

  private async credentialForUsername(tenantId: string, normalizedUsername: string): Promise<LocalCredentialRecord | null> {
    return this.store.findForAuthentication(tenantId, normalizedUsername);
  }

  private async createCredential(tenantId: string, actorId: string, username: string, passwordHash: string): Promise<void> {
    try {
      await this.store.create(tenantId, actorId, username, passwordHash);
    } catch (error) {
      if (error instanceof LocalCredentialConflictError || error instanceof LocalCredentialPolicyError ||
        error instanceof LocalAuthenticationUnavailableError) throw error;
      throw new LocalAuthenticationUnavailableError();
    }
  }

  private async updateCredentialPassword(tenantId: string, actorId: string, version: number, passwordHash: string): Promise<boolean> {
    try {
      return await this.store.updatePassword(tenantId, actorId, version, passwordHash);
    } catch (error) {
      if (error instanceof LocalAuthenticationUnavailableError) throw error;
      throw new LocalAuthenticationUnavailableError();
    }
  }

  async authenticate(input: { tenantId: string; username: string; password: string }): Promise<VerifiedIdentity> {
    if (!this.policy.enabled) {
      if (input && typeof input.username === "string" && typeof input.password === "string" &&
        this.isBoundedUsername(input.username) && this.isBoundedPassword(input.password)) {
        await this.performDummyVerification(input.password);
      }
      throw new LocalAuthenticationDisabledError();
    }
    if (!input || typeof input.tenantId !== "string" || typeof input.username !== "string" || typeof input.password !== "string") {
      await this.performDummyVerification("bounded-invalid-input");
      throw new LocalAuthenticationRejectedError();
    }
    if (!this.isBoundedUsername(input.username) || !this.isBoundedPassword(input.password)) {
      await this.performDummyVerification(input.password);
      throw new LocalAuthenticationRejectedError();
    }
    if (!isUuid(input.tenantId)) {
      await this.performDummyVerification(input.password);
      throw new LocalAuthenticationRejectedError();
    }
    let normalizedUsername: string;
    try {
      normalizedUsername = validateUsername(input.username);
    } catch {
      await this.performDummyVerification(input.password);
      throw new LocalAuthenticationRejectedError();
    }
    const record = await this.lookupCredential(() => this.credentialForUsername(input.tenantId, normalizedUsername));
    let passwordMatches = false;
    if (record) {
      passwordMatches = await this.verifyPassword(record.passwordHash, input.password);
    } else {
      await this.dummyVerifyForUnknownAccount(input.password);
    }
    if (!record || !passwordMatches || !this.isUsableCredential(record)) {
      throw new LocalAuthenticationRejectedError();
    }
    return Object.freeze({
      contractVersion: "m09.v1",
      issuer: `urn:uniflecta:local:${record.tenantId}`,
      subjectId: record.actorId,
    });
  }

  async enroll(input: { tenantId: string; actorId: string; username: string; password: string }): Promise<void> {
    this.ensureMutationAuthorizer();
    if (!this.policy.enabled) throw new LocalAuthenticationDisabledError();
    if (!input || typeof input.username !== "string" || typeof input.password !== "string") throw new LocalCredentialPolicyError();
    validateEnrollmentInput(input);
    if (!this.isBoundedUsername(input.username) || !this.isWellFormedUsername(input.username)) throw new LocalCredentialPolicyError();
    const normalizedUsername = validateUsername(input.username);
    if (!this.isBoundedPassword(input.password) || !this.isWellFormedPasswordInput(input.password)) {
      throw new LocalCredentialPolicyError();
    }
    this.validatePasswordInput(input.password);
    if (!(await this.isAuthorizedMutation("enrollment", input.tenantId, input.actorId))) {
      throw new LocalCredentialConflictError();
    }
    const passwordHash = await this.hashPassword(input.password);
    await this.createCredential(input.tenantId, input.actorId, normalizedUsername, passwordHash);
  }

  async changePassword(input: { tenantId: string; actorId: string; currentPassword: string; newPassword: string }): Promise<void> {
    this.ensureMutationAuthorizer();
    if (!this.policy.enabled) throw new LocalAuthenticationDisabledError();
    if (!input || typeof input.currentPassword !== "string" || typeof input.newPassword !== "string" ||
      typeof input.tenantId !== "string" || typeof input.actorId !== "string" ||
      !isUuid(input.tenantId) || !isUuid(input.actorId)) {
      await this.performDummyVerification("bounded-invalid-input");
      throw new LocalAuthenticationRejectedError();
    }
    if (!this.isBoundedPassword(input.currentPassword) || !this.isBoundedPassword(input.newPassword) ||
      !this.isWellFormedPassword(input.currentPassword) || !this.isWellFormedPassword(input.newPassword)) {
      await this.performDummyVerification(input.currentPassword);
      throw new LocalAuthenticationRejectedError();
    }
    const record = await this.lookupCredential(() => this.credentialForActor(input.tenantId, input.actorId));
    let validCurrentPassword = false;
    if (record) {
      validCurrentPassword = await this.verifyPassword(record.passwordHash, input.currentPassword);
    } else {
      await this.dummyVerifyForUnknownAccount(input.currentPassword);
    }
    if (!record || !this.isUsableCredential(record) || !validCurrentPassword) {
      throw new LocalAuthenticationRejectedError();
    }
    if (!(await this.isAuthorizedMutation("password-change", input.tenantId, input.actorId))) {
      throw new LocalCredentialConflictError();
    }
    this.validatePasswordInput(input.newPassword);
    const samePassword = await this.verifyPassword(record.passwordHash, input.newPassword);
    if (samePassword) throw new LocalCredentialPolicyError();
    const updated = await this.updateCredentialPassword(
      input.tenantId,
      input.actorId,
      record.version,
      await this.hashPassword(input.newPassword),
    );
    if (!updated) throw new LocalCredentialConflictError();
  }
}

function isActiveCredential(record: LocalCredentialRecord): boolean {
  const now = Date.now();
  return record.credentialStatus === "active" &&
    record.actorStatus === "active" &&
    record.tenantStatus === "active" &&
    record.membershipStatus === "active" &&
    record.tenantLocalAuthenticationEnabled &&
    record.membershipEffectiveFrom.getTime() <= now &&
    (record.membershipEffectiveUntil === null || record.membershipEffectiveUntil.getTime() > now);
}

function validateEnrollmentInput(input: { tenantId: string; actorId: string }): void {
  if (!input || typeof input.tenantId !== "string" || typeof input.actorId !== "string" ||
    !isUuid(input.tenantId) || !isUuid(input.actorId)) throw new LocalCredentialPolicyError();
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (!(nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff)) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function isArgon2idHash(value: string): boolean {
  return /^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { Type } from "@fastify/type-provider-typebox";
import type { ServiceDatabase, ServiceTransaction } from "../persistence/database.js";
import { actors, browserLoginTransactions, browserSessions, identityProviderLinks, tenantMemberships, tenants } from "../persistence/schema.js";
import type { OidcLoginTransaction, OidcLoginTransactionStore } from "./oidc-browser-flow.js";
import type { ActorContext, VerifiedIdentity } from "./identity-types.js";
import { AuditAppendService, AuditEventRegistry } from "../modules/audit/append.js";
import { createOperationContext } from "./operation-context.js";

export const BROWSER_SESSION_ABSOLUTE_LIFETIME_SECONDS = 24 * 60 * 60;
const ABSOLUTE_LIFETIME_MS = BROWSER_SESSION_ABSOLUTE_LIFETIME_SECONDS * 1_000;
const IDLE_LIFETIME_MS = 30 * 60_000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export function isBrowserSessionExpired(input: {
  readonly now: Date;
  readonly idleExpiresAt: Date;
  readonly absoluteExpiresAt: Date;
  readonly tokenExpiresAt: Date;
}): boolean {
  return input.idleExpiresAt <= input.now ||
    input.absoluteExpiresAt <= input.now ||
    input.tokenExpiresAt <= input.now;
}

export function nextBrowserSessionIdleExpiry(now: Date, absoluteExpiresAt: Date): Date {
  return new Date(Math.min(now.getTime() + IDLE_LIFETIME_MS, absoluteExpiresAt.getTime()));
}

export const interactiveLoginAuditRegistry = new AuditEventRegistry([{
  eventType: "m09.interactive_login.succeeded",
  category: "identity",
  operation: "interactive_login_succeeded",
  subjectType: "actor",
  sourceKind: "web",
  detailsSchema: Type.Object({ identityProvider: Type.Literal("oidc") }, { additionalProperties: false }),
}, {
  eventType: "m09.browser_session.signed_out",
  category: "identity",
  operation: "browser_session_signed_out",
  subjectType: "actor",
  sourceKind: "web",
  detailsSchema: Type.Object({}, { additionalProperties: false }),
}]);

export function createBrowserSessionAuditAppendService(): AuditAppendService {
  return new AuditAppendService(interactiveLoginAuditRegistry);
}

export function opaqueSessionId(): string {
  return randomBytes(32).toString("base64url");
}

export class AesGcmTokenProtector {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new TypeError("Session encryption key must be 256 bits.");
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
  }

  decrypt(value: string): string {
    const [version, ivText, tagText, ciphertextText, extra] = value.split(".");
    if (version !== "v1" || !ivText || !tagText || !ciphertextText || extra !== undefined) {
      throw new Error("Encrypted session token is invalid.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextText, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }
}

export class DatabaseOidcLoginTransactionStore implements OidcLoginTransactionStore {
  constructor(private readonly database: Pick<ServiceDatabase, "orm">) {}

  async put(cookieId: string, transaction: OidcLoginTransaction, tenantId: string): Promise<void> {
    if (!SESSION_ID_PATTERN.test(cookieId)) throw new TypeError("Login transaction cookie is invalid.");
    const cookieIdHash = hashBrowserSessionId(cookieId);
    await this.database.orm.insert(browserLoginTransactions).values({
      cookieIdHash,
      state: transaction.state,
      nonce: transaction.nonce,
      codeVerifier: transaction.codeVerifier,
      tenantId,
      returnTo: transaction.returnTo,
      expiresAt: new Date(transaction.expiresAt),
    }).onConflictDoUpdate({
      target: browserLoginTransactions.cookieIdHash,
      set: {
        state: transaction.state,
        nonce: transaction.nonce,
        codeVerifier: transaction.codeVerifier,
        tenantId,
        returnTo: transaction.returnTo,
        expiresAt: new Date(transaction.expiresAt),
      },
    });
  }

  async consume(cookieId: string): Promise<(OidcLoginTransaction & { tenantId: string }) | null> {
    if (!SESSION_ID_PATTERN.test(cookieId)) return null;
    const rows = await this.database.orm.delete(browserLoginTransactions)
      .where(and(
        eq(browserLoginTransactions.cookieIdHash, hashBrowserSessionId(cookieId)),
        gt(browserLoginTransactions.expiresAt, new Date()),
      ))
      .returning({
        state: browserLoginTransactions.state,
        nonce: browserLoginTransactions.nonce,
        codeVerifier: browserLoginTransactions.codeVerifier,
        returnTo: browserLoginTransactions.returnTo,
        expiresAt: browserLoginTransactions.expiresAt,
        tenantId: browserLoginTransactions.tenantId,
      });
    const row = rows[0];
    return row ? Object.freeze({ ...row, expiresAt: row.expiresAt.getTime() }) : null;
  }
}

export interface BrowserSessionCreated {
  readonly sessionId: string;
  readonly actorContext: ActorContext;
}

export class DatabaseBrowserSessionStore {
  constructor(
    private readonly database: Pick<ServiceDatabase, "orm" | "transaction">,
    private readonly tokenProtector: AesGcmTokenProtector,
    private readonly audit: AuditAppendService,
  ) {}

  async checkHealth(): Promise<void> {
    try {
      await this.database.orm.select({ tenantId: tenants.id }).from(tenants).limit(1);
    } catch {
      throw new Error("Browser session storage is unavailable.");
    }
  }

  async create(
    sessionId: string,
    tenantId: string,
    identity: VerifiedIdentity,
    accessToken: string,
    tokenExpiresAt: Date,
    requestId: string,
    transaction: ServiceTransaction,
  ): Promise<BrowserSessionCreated> {
    if (!SESSION_ID_PATTERN.test(sessionId)) throw new TypeError("Browser session identifier is invalid.");
    const linked = await transaction.select({ actorId: identityProviderLinks.actorId })
      .from(identityProviderLinks)
      .innerJoin(actors, eq(identityProviderLinks.actorId, actors.id))
      .where(and(
        eq(identityProviderLinks.issuer, identity.issuer),
        eq(identityProviderLinks.subject, identity.subjectId),
        eq(identityProviderLinks.status, "active"),
        eq(actors.status, "active"),
      )).limit(2);
    if (linked.length !== 1) throw new InvalidBrowserIdentityError();
    const actorId = linked[0].actorId;
    const actorRows = await transaction.select({ securityVersion: actors.securityVersion })
      .from(actors).where(eq(actors.id, actorId)).limit(1);
    const actor = actorRows[0];
    if (!actor) throw new InvalidBrowserIdentityError();
    const membershipRows = await transaction.select({
      membershipId: tenantMemberships.id,
      membershipVersion: tenantMemberships.version,
      membershipType: tenantMemberships.membershipType,
      guestExpiresAt: tenantMemberships.guestExpiresAt,
    }).from(tenantMemberships)
      .innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(and(
        eq(tenantMemberships.actorId, actorId),
        eq(tenantMemberships.tenantId, tenantId),
        eq(tenantMemberships.status, "active"),
        eq(tenants.status, "active"),
        sql`${tenantMemberships.effectiveFrom} <= now()`,
        sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
        sql`(${tenantMemberships.membershipType} <> 'guest' OR ${tenantMemberships.guestExpiresAt} > now())`,
      )).limit(2);
    if (membershipRows.length !== 1) throw new InvalidBrowserIdentityError();
    const membershipId = membershipRows[0].membershipId;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + ABSOLUTE_LIFETIME_MS);
    const idleExpiresAt = new Date(Math.min(now.getTime() + IDLE_LIFETIME_MS, expiresAt.getTime()));
    await transaction.insert(browserSessions).values({
      sessionIdHash: hashBrowserSessionId(sessionId),
      actorId,
      tenantId,
      membershipId,
      issuer: identity.issuer,
      subject: identity.subjectId,
      actorSecurityVersion: actor.securityVersion,
      encryptedAccessToken: this.tokenProtector.encrypt(accessToken),
      tokenExpiresAt,
      createdAt: now,
      lastSeenAt: now,
      idleExpiresAt,
      expiresAt,
    });

    const actorContext: ActorContext = Object.freeze({
      contractVersion: "m09.v1",
      issuer: identity.issuer,
      subjectId: identity.subjectId,
      actorId,
      tenantId,
      membershipId,
      membershipVersion: membershipRows[0].membershipVersion,
      membershipType: membershipRows[0].membershipType as "standard" | "guest",
      ...(membershipRows[0].membershipType === "guest" && membershipRows[0].guestExpiresAt
        ? { guestExpiresAt: membershipRows[0].guestExpiresAt.toISOString() }
        : {}),
      ...(identity.authenticatedAt ? { authenticatedAt: identity.authenticatedAt } : {}),
      ...(identity.assurance ? { assurance: identity.assurance } : {}),
    });
    const requestContext = createOperationContext(requestId, actorContext);
    await this.audit.append(transaction, requestContext, {
      eventType: "m09.interactive_login.succeeded",
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      subjectId: actorId,
      outcomeStatus: "success",
      details: { identityProvider: "oidc" },
    });
    return Object.freeze({ sessionId, actorContext });
  }

  async authenticate(sessionId: string, tenantId: string): Promise<{ identity: VerifiedIdentity; accessToken: string; actorContext: ActorContext } | null> {
    if (!SESSION_ID_PATTERN.test(sessionId)) return null;
    const rows = await this.database.orm.select({
      sessionIdHash: browserSessions.sessionIdHash,
      actorId: browserSessions.actorId,
      tenantId: browserSessions.tenantId,
      membershipId: browserSessions.membershipId,
      issuer: browserSessions.issuer,
      subject: browserSessions.subject,
      actorSecurityVersion: browserSessions.actorSecurityVersion,
      encryptedAccessToken: browserSessions.encryptedAccessToken,
      tokenExpiresAt: browserSessions.tokenExpiresAt,
      idleExpiresAt: browserSessions.idleExpiresAt,
      expiresAt: browserSessions.expiresAt,
      securityVersion: actors.securityVersion,
    }).from(browserSessions).innerJoin(actors, eq(browserSessions.actorId, actors.id))
      .innerJoin(identityProviderLinks, and(
        eq(identityProviderLinks.actorId, browserSessions.actorId),
        eq(identityProviderLinks.issuer, browserSessions.issuer),
        eq(identityProviderLinks.subject, browserSessions.subject),
      ))
      .where(and(
        eq(browserSessions.sessionIdHash, hashBrowserSessionId(sessionId)),
        eq(browserSessions.tenantId, tenantId),
        eq(actors.status, "active"),
        eq(identityProviderLinks.status, "active"),
        eq(browserSessions.actorSecurityVersion, actors.securityVersion),
        sql`${browserSessions.revokedAt} IS NULL`,
        gt(browserSessions.idleExpiresAt, new Date()),
        gt(browserSessions.expiresAt, new Date()),
      )).limit(1);
    const row = rows[0];
    if (!row) return null;

    const now = new Date();
    if (isBrowserSessionExpired({
      now,
      idleExpiresAt: row.idleExpiresAt,
      absoluteExpiresAt: row.expiresAt,
      tokenExpiresAt: row.tokenExpiresAt,
    })) {
      if (row.tokenExpiresAt > now) return null;
      await this.database.orm.update(browserSessions)
        .set({ revokedAt: now })
        .where(and(
          eq(browserSessions.sessionIdHash, row.sessionIdHash),
          isNull(browserSessions.revokedAt),
        ));
      return null;
    }

    const memberships = await this.database.orm.select({
      id: tenantMemberships.id,
      version: tenantMemberships.version,
      membershipType: tenantMemberships.membershipType,
      guestExpiresAt: tenantMemberships.guestExpiresAt,
    })
      .from(tenantMemberships).innerJoin(tenants, eq(tenantMemberships.tenantId, tenants.id))
      .where(and(
        eq(tenantMemberships.id, row.membershipId), eq(tenantMemberships.actorId, row.actorId),
        eq(tenantMemberships.tenantId, tenantId), eq(tenantMemberships.status, "active"), eq(tenants.status, "active"),
        sql`${tenantMemberships.effectiveFrom} <= now()`,
        sql`${tenantMemberships.effectiveUntil} IS NULL OR ${tenantMemberships.effectiveUntil} > now()`,
        sql`(${tenantMemberships.membershipType} <> 'guest' OR ${tenantMemberships.guestExpiresAt} > now())`,
      ))
      .limit(2);
    if (memberships.length !== 1) return null;

    const nextIdle = nextBrowserSessionIdleExpiry(now, row.expiresAt);
    const touched = await this.database.orm.update(browserSessions)
      .set({ lastSeenAt: now, idleExpiresAt: nextIdle })
      .where(and(
        eq(browserSessions.sessionIdHash, row.sessionIdHash),
        isNull(browserSessions.revokedAt),
        gt(browserSessions.idleExpiresAt, now),
        gt(browserSessions.expiresAt, now),
        gt(browserSessions.tokenExpiresAt, now),
      ))
      .returning({ sessionIdHash: browserSessions.sessionIdHash });
    if (touched.length !== 1) return null;

    const identity: VerifiedIdentity = Object.freeze({
      contractVersion: "m09.v1", issuer: row.issuer, subjectId: row.subject,
    });
    const actorContext: ActorContext = Object.freeze({
      contractVersion: "m09.v1", issuer: row.issuer, subjectId: row.subject,
      actorId: row.actorId, tenantId, membershipId: memberships[0].id,
      membershipVersion: memberships[0].version,
      membershipType: memberships[0].membershipType as "standard" | "guest",
      ...(memberships[0].membershipType === "guest" && memberships[0].guestExpiresAt
        ? { guestExpiresAt: memberships[0].guestExpiresAt.toISOString() }
        : {}),
    });
    return {
      identity,
      accessToken: this.tokenProtector.decrypt(row.encryptedAccessToken),
      actorContext,
    };
  }

  async revoke(sessionId: string, requestId: string): Promise<void> {
    if (!SESSION_ID_PATTERN.test(sessionId)) return;
    await this.database.transaction(createOperationContext(requestId), async (transaction) => {
      const now = new Date();
      const [session] = await transaction.update(browserSessions)
        .set({ revokedAt: now })
        .where(and(
          eq(browserSessions.sessionIdHash, hashBrowserSessionId(sessionId)),
          isNull(browserSessions.revokedAt),
        ))
        .returning({
          actorId: browserSessions.actorId,
          tenantId: browserSessions.tenantId,
          membershipId: browserSessions.membershipId,
          issuer: browserSessions.issuer,
          subject: browserSessions.subject,
        });
      if (!session) return;
      const actorContext: ActorContext = Object.freeze({
        contractVersion: "m09.v1",
        issuer: session.issuer,
        subjectId: session.subject,
        actorId: session.actorId,
        tenantId: session.tenantId,
        membershipId: session.membershipId,
      });
      await this.audit.append(transaction, createOperationContext(requestId, actorContext), {
        eventType: "m09.browser_session.signed_out",
        eventId: randomUUID(),
        occurredAt: now.toISOString(),
        subjectId: session.actorId,
        outcomeStatus: "success",
        details: {},
      });
    });
  }

}

export class InvalidBrowserIdentityError extends Error {
  constructor() {
    super("No unique active local identity is linked to this OIDC subject.");
    this.name = "InvalidBrowserIdentityError";
  }
}

export function hashBrowserSessionId(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

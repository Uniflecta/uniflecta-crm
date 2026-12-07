import { createHash, randomBytes } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import { Type } from "@fastify/type-provider-typebox";
import type { ServiceDatabase } from "../persistence/database.js";
import { actors, browserSessions } from "../persistence/schema.js";
import type { OidcBrowserFlow } from "./oidc-browser-flow.js";
import {
  BROWSER_SESSION_COOKIE,
  LOGIN_TRANSACTION_COOKIE,
  OIDC_CALLBACK_PATH,
  OIDC_LOGIN_PATH,
} from "./oidc-browser-flow.js";
import {
  AesGcmTokenProtector,
  DatabaseBrowserSessionStore,
  DatabaseOidcLoginTransactionStore,
  opaqueSessionId,
} from "./browser-session-store.js";

const COOKIE_MAX_AGE_SECONDS = 30 * 60;
const TENANT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface BrowserAuthRoutesOptions {
  readonly database: Pick<ServiceDatabase, "orm" | "transaction">;
  readonly flow: OidcBrowserFlow;
  readonly sessions: DatabaseBrowserSessionStore;
  readonly tokenProtector: AesGcmTokenProtector;
  readonly transactionStore: DatabaseOidcLoginTransactionStore;
  readonly enabled: boolean;
  readonly environment: "development" | "test" | "production";
}

export function createBrowserAuthRoutes(options: BrowserAuthRoutesOptions): FastifyPluginAsync {
  return async (app) => {
    app.post(OIDC_LOGIN_PATH, {
      schema: {
        hide: true,
        body: Type.Object({
          tenantId: Type.String({ format: "uuid" }),
          returnTo: Type.Optional(Type.String({ maxLength: 512 })),
        }, { additionalProperties: false }),
        response: {
          302: Type.Null(),
          400: Type.Object({ error: Type.Literal("The request is invalid."), code: Type.Literal("AUTH_REQUEST_INVALID") }),
          503: Type.Object({ error: Type.Literal("Interactive sign-in is unavailable."), code: Type.Literal("AUTH_UNAVAILABLE") }),
        },
      },
    }, async (request, reply) => {
      if (!options.enabled) return unavailable(reply);
      if (!isSameOrigin(request, options.flow.publicOrigin)) return reply.status(400).send({ error: "The request is invalid.", code: "AUTH_REQUEST_INVALID" });
      const body = request.body as { tenantId: string; returnTo?: string };
      if (!TENANT_ID_PATTERN.test(body.tenantId)) return reply.status(400).send({ error: "The request is invalid.", code: "AUTH_REQUEST_INVALID" });
      const cookieId = opaqueSessionId();
      try {
        const { url } = await options.flow.authorizationUrl(
          options.transactionStore,
          cookieId,
          body.tenantId,
          body.returnTo ?? "/",
        );
        appendCookie(reply, `${LOGIN_TRANSACTION_COOKIE}=${cookieId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=300; Secure`);
        return reply.redirect(url, 302);
      } catch {
        clearCookie(reply, LOGIN_TRANSACTION_COOKIE);
        return unavailable(reply);
      }
    });

    app.get(OIDC_CALLBACK_PATH, {
      schema: {
        hide: true,
        response: {
          303: Type.Null(),
          401: Type.Object({ error: Type.Literal("Sign-in could not be completed."), code: Type.Literal("UNAUTHENTICATED") }),
          503: Type.Object({ error: Type.Literal("Interactive sign-in is unavailable."), code: Type.Literal("AUTH_UNAVAILABLE") }),
        },
      },
    }, async (request, reply) => {
      if (!options.enabled) return unavailable(reply);
      const cookieId = readCookie(request, LOGIN_TRANSACTION_COOKIE);
      clearCookie(reply, LOGIN_TRANSACTION_COOKIE);
      if (!cookieId) return invalidCallback(reply);
      try {
        const callbackState = singleQueryValue(request, "state");
        if (!callbackState) return invalidCallback(reply);
        const storedTransaction = await options.transactionStore.consume(cookieId);
        if (!storedTransaction) return invalidCallback(reply);
        if (callbackState !== storedTransaction.state) return invalidCallback(reply);
        const { tenantId, ...transaction } = storedTransaction;
        const authorization = await options.flow.complete(request, transaction);
        const sessionId = opaqueSessionId();
        await options.database.transaction(
          { requestId: request.id, actor: null },
          async (databaseTransaction) => options.sessions.create(
            sessionId,
            tenantId,
            authorization.identity,
            authorization.accessToken,
            authorization.accessTokenExpiresAt,
            request.id,
            databaseTransaction,
          ),
        );
        setCookie(reply, BROWSER_SESSION_COOKIE, sessionId, COOKIE_MAX_AGE_SECONDS);
        return reply.redirect(safeReturnTo(transaction.returnTo), 303);
      } catch {
        return invalidCallback(reply);
      }
    });

    app.post("/auth/logout", {
      schema: {
        hide: true,
        response: {
          303: Type.Null(),
          403: Type.Object({ error: Type.Literal("The request is invalid."), code: Type.Literal("AUTH_REQUEST_INVALID") }),
          503: Type.Object({ error: Type.Literal("Interactive sign-in is unavailable."), code: Type.Literal("AUTH_UNAVAILABLE") }),
        },
      },
    }, async (request, reply) => {
      if (!options.enabled) return unavailable(reply);
      if (!isSameOrigin(request, options.flow.publicOrigin)) return reply.status(403).send({ error: "The request is invalid.", code: "AUTH_REQUEST_INVALID" });
      const sessionId = readCookie(request, BROWSER_SESSION_COOKIE);
      clearCookie(reply, BROWSER_SESSION_COOKIE);
      if (sessionId) {
        try {
          await options.database.orm.transaction(async (transaction) => {
            const rows = await transaction.update(browserSessions)
              .set({ revokedAt: new Date() })
              .where(and(
                eq(browserSessions.sessionIdHash, hashId(sessionId)),
                sql`${browserSessions.revokedAt} IS NULL`,
              )).returning({ actorId: browserSessions.actorId });
            if (rows[0]) {
              await transaction.update(actors)
                .set({ securityVersion: sql`${actors.securityVersion} + 1` })
                .where(eq(actors.id, rows[0].actorId));
            }
          });
        } catch {
          return unavailable(reply);
        }
      }
      return reply.redirect("/", 303);
    });
  };
}

export function browserSessionIdentityProvider(options: {
  readonly sessions: DatabaseBrowserSessionStore;
}): {
  authenticate(request: FastifyRequest): Promise<import("./identity-types.js").VerifiedIdentity | null>;
} {
  return {
    async authenticate(request) {
      const sessionId = readCookie(request, BROWSER_SESSION_COOKIE);
      const tenantId = singleHeader(request, "x-tenant-id");
      if (!sessionId || !tenantId || !TENANT_ID_PATTERN.test(tenantId)) return null;
      const session = await options.sessions.authenticate(sessionId, tenantId);
      return session?.identity ?? null;
    },
  };
}

export function browserSessionMembershipResolver(options: {
  readonly sessions: DatabaseBrowserSessionStore;
}): {
  resolveMembership(
    identity: import("./identity-types.js").VerifiedIdentity,
    tenantId: string,
    request: FastifyRequest,
  ): Promise<import("./identity-types.js").ActorContext | null>;
} {
  return {
    async resolveMembership(identity, tenantId, request) {
      const sessionId = readCookie(request, BROWSER_SESSION_COOKIE);
      if (!sessionId) return null;
      const session = await options.sessions.authenticate(sessionId, tenantId);
      if (!session || session.identity.issuer !== identity.issuer || session.identity.subjectId !== identity.subjectId) return null;
      return session.actorContext;
    },
  };
}

function isSameOrigin(request: FastifyRequest, publicOrigin: string): boolean {
  const origin = request.headers.origin;
  if (typeof origin !== "string") return false;
  try {
    return new URL(origin).origin === publicOrigin;
  } catch {
    return false;
  }
}

function readCookie(request: FastifyRequest, name: string): string | null {
  const raw = request.headers.cookie;
  if (typeof raw !== "string" || raw.length > 8_192) return null;
  for (const part of raw.split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key === name) return valueParts.join("=");
  }
  return null;
}

function setCookie(reply: FastifyReply, name: string, value: string, maxAge: number): void {
  appendCookie(reply, `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}; Secure`);
}

function clearCookie(reply: FastifyReply, name: string): void {
  appendCookie(reply, `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`);
}

function appendCookie(reply: FastifyReply, cookie: string): void {
  const existing = reply.getHeader("set-cookie");
  const values = Array.isArray(existing) ? existing : typeof existing === "string" ? [existing] : [];
  reply.header("set-cookie", [...values, cookie]);
}

function invalidCallback(reply: FastifyReply) {
  return reply.status(401).send({ error: "Sign-in could not be completed.", code: "UNAUTHENTICATED" });
}

function unavailable(reply: FastifyReply) {
  return reply.status(503).send({ error: "Interactive sign-in is unavailable.", code: "AUTH_UNAVAILABLE" });
}

function safeReturnTo(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f]/u.test(value)) return "/";
  return value.slice(0, 512);
}

function singleHeader(request: FastifyRequest, name: string): string | null {
  const value = request.headers[name];
  return typeof value === "string" ? value : null;
}

function singleQueryValue(request: FastifyRequest, name: string): string | null {
  const rawUrl = request.raw.url;
  if (!rawUrl) return null;
  const values = new URL(rawUrl, "https://callback.invalid").searchParams.getAll(name);
  return values.length === 1 && values[0].length <= 512 ? values[0] : null;
}

function hashId(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

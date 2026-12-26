import type { FastifyRequest } from "fastify";
import {
  createRemoteJWKSet,
  customFetch,
  errors as joseErrors,
  jwtVerify,
  decodeProtectedHeader,
  type RemoteJWKSetOptions,
} from "jose";
import type { ServiceConfig } from "../config.js";
import { InvalidCredentialError, type IdentityProvider } from "./tenant-context.js";
import type { VerifiedIdentity } from "./identity-types.js";

const MAX_BEARER_TOKEN_LENGTH = 16_384;
const MAX_TOKEN_LIFETIME_SECONDS = 300;
const CLOCK_TOLERANCE_SECONDS = 30;
const ACCEPTED_ALGORITHMS = ["RS256"] as const;
const CREDENTIAL_REJECTION_CODES = new Set([
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWT_EXPIRED",
  "ERR_JWT_INVALID",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
]);

export class IdentityProviderUnavailableError extends Error {
  constructor() {
    super("The identity provider is unavailable.");
    this.name = "IdentityProviderUnavailableError";
  }
}

export interface OidcIdentityProviderOptions {
  readonly issuer: string;
  readonly audience: string;
  readonly jwksUri: string;
  readonly environment: ServiceConfig["environment"];
  /** Test seam for bounded JWKS behavior; production uses JOSE defaults. */
  readonly jwksOptions?: Pick<RemoteJWKSetOptions, "timeoutDuration" | "cooldownDuration" | "cacheMaxAge">;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Validates signed OIDC access JWTs against one explicitly configured issuer,
 * audience, HTTPS JWKS endpoint, and fixed algorithm allowlist. It does not
 * implement the browser authorization-code callback/state/nonce flow.
 */
export class OidcIdentityProvider implements IdentityProvider {
  private readonly keySet: ReturnType<typeof createRemoteJWKSet>;

  constructor(private readonly options: OidcIdentityProviderOptions) {
    validateEndpoint(options.issuer, options.environment, "issuer");
    validateEndpoint(options.jwksUri, options.environment, "JWKS URI");
    if (options.audience.trim() === "" || options.audience.length > 512) {
      throw new TypeError("OIDC audience must be configured and bounded.");
    }
    this.keySet = createRemoteJWKSet(new URL(options.jwksUri), {
      timeoutDuration: 3_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 300_000,
      ...options.jwksOptions,
      [customFetch]: options.fetch ?? globalThis.fetch,
    });
  }

  async authenticate(request: FastifyRequest): Promise<VerifiedIdentity | null> {
    const authorization = request.headers.authorization;
    if (typeof authorization !== "string") return null;

    const match = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(authorization);
    if (!match || match[1].length > MAX_BEARER_TOKEN_LENGTH) return null;

    try {
      let protectedHeader: ReturnType<typeof decodeProtectedHeader>;
      try {
        protectedHeader = decodeProtectedHeader(match[1]);
      } catch {
        throw new InvalidCredentialError();
      }
      if (
        protectedHeader.typ !== "at+jwt" ||
        typeof protectedHeader.alg !== "string" ||
        !ACCEPTED_ALGORITHMS.includes(protectedHeader.alg as "RS256")
      ) {
        throw new InvalidCredentialError();
      }
      if (
        typeof protectedHeader.kid !== "string" ||
        protectedHeader.kid.trim() === "" ||
        protectedHeader.kid.length > 256
      ) {
        throw new InvalidCredentialError();
      }
      const { payload } = await jwtVerify(match[1], this.keySet, {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: [...ACCEPTED_ALGORITHMS],
        requiredClaims: ["exp", "iat", "iss", "sub"],
        maxTokenAge: `${MAX_TOKEN_LIFETIME_SECONDS}s`,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      });

      if (
        typeof payload.sub !== "string" ||
        payload.sub.trim() === "" ||
        payload.sub.length > 256 ||
        typeof payload.iat !== "number" ||
        !Number.isFinite(payload.iat) ||
        typeof payload.exp !== "number" ||
        !Number.isFinite(payload.exp) ||
        payload.exp <= payload.iat ||
        payload.exp - payload.iat > MAX_TOKEN_LIFETIME_SECONDS
      ) {
        throw new InvalidCredentialError();
      }
      if (payload.token_use !== undefined && payload.token_use !== "access") {
        throw new InvalidCredentialError();
      }
      if (
        payload.auth_time !== undefined &&
        (typeof payload.auth_time !== "number" ||
          !Number.isFinite(payload.auth_time) ||
          payload.auth_time < 0 ||
          payload.auth_time > (Date.now() / 1_000) + CLOCK_TOLERANCE_SECONDS)
      ) {
        throw new InvalidCredentialError();
      }
      if (payload.acr !== undefined && typeof payload.acr !== "string") {
        throw new InvalidCredentialError();
      }
      if (typeof payload.acr === "string" && (payload.acr.trim() === "" || payload.acr.length > 128)) {
        throw new InvalidCredentialError();
      }

      const result: VerifiedIdentity = {
        contractVersion: "m09.v1",
        issuer: this.options.issuer,
        subjectId: payload.sub,
        ...(typeof payload.auth_time === "number"
          ? { authenticatedAt: new Date(payload.auth_time * 1_000).toISOString() }
          : {}),
        ...(typeof payload.acr === "string" ? { assurance: payload.acr } : {}),
      };
      return Object.freeze(result);
    } catch (error) {
      if (error instanceof InvalidCredentialError) throw error;
      // Unknown signing keys can occur during legitimate rotation. JOSE's
      // remote set refreshes once outside its cooldown; after that, keep the
      // failure generic rather than revealing key inventory details.
      if (isCredentialRejection(error)) throw new InvalidCredentialError();
      throw new IdentityProviderUnavailableError();
    }
  }

  /** Readiness probe: verify the configured signing-key endpoint is reachable. */
  async checkHealth(signal?: AbortSignal): Promise<void> {
    try {
      const requestSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(3_000)])
        : AbortSignal.timeout(3_000);
      const response = await (this.options.fetch ?? globalThis.fetch)(this.options.jwksUri, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: requestSignal,
      });
      if (!response.ok) throw new Error("JWKS endpoint is unavailable.");
      const payload: unknown = await response.json();
      if (
        typeof payload !== "object" || payload === null ||
        !Array.isArray((payload as { keys?: unknown }).keys) ||
        (payload as { keys: unknown[] }).keys.length === 0
      ) {
        throw new Error("JWKS endpoint returned an invalid key set.");
      }
    } catch {
      throw new IdentityProviderUnavailableError();
    }
  }
}

function isCredentialRejection(error: unknown): boolean {
  if (!(error instanceof joseErrors.JOSEError)) return false;
  return CREDENTIAL_REJECTION_CODES.has(error.code);
}

function validateEndpoint(
  rawValue: string,
  environment: ServiceConfig["environment"],
  label: string,
): void {
  let url: URL;
  try {
    url = new URL(rawValue);
  } catch {
    throw new TypeError(`OIDC ${label} must be a valid URL.`);
  }

  const localHttpAllowed = environment !== "production" &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !localHttpAllowed) {
    throw new TypeError(`OIDC ${label} must use HTTPS.`);
  }
  if (url.username || url.password || url.hash) {
    throw new TypeError(`OIDC ${label} must not contain credentials or a fragment.`);
  }
}

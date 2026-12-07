import {
  ClientSecretBasic,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  customFetch,
  discovery,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
  type Configuration,
  type CustomFetch,
} from "openid-client";
import type { FastifyRequest } from "fastify";
import type { OidcServiceConfig } from "../config.js";
import { InvalidCredentialError } from "./tenant-context.js";
import { IdentityProviderUnavailableError, OidcIdentityProvider } from "./oidc-identity-provider.js";
import type { VerifiedIdentity } from "./identity-types.js";

export const OIDC_LOGIN_PATH = "/auth/oidc/login";
export const OIDC_CALLBACK_PATH = "/auth/oidc/callback";
export const BROWSER_SESSION_COOKIE = "__Host-uniflecta-session";
export const LOGIN_TRANSACTION_COOKIE = "__Host-uniflecta-oidc-tx";
const TRANSACTION_LIFETIME_MS = 5 * 60_000;

export interface OidcLoginTransaction {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly returnTo: string;
  readonly expiresAt: number;
}

export interface OidcLoginTransactionStore {
  put(cookieId: string, transaction: OidcLoginTransaction, tenantId: string): Promise<void>;
  consume(cookieId: string): Promise<(OidcLoginTransaction & { tenantId: string }) | null>;
}

export interface OidcAuthorizationResult {
  readonly identity: VerifiedIdentity;
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
}

export interface OidcBrowserFlowOptions {
  readonly config: OidcServiceConfig;
  readonly environment: "development" | "test" | "production";
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
}

export class OidcBrowserFlow {
  private configurationPromise: Promise<Configuration> | undefined;
  private readonly accessTokenVerifier: OidcIdentityProvider;
  private readonly now: () => number;

  constructor(private readonly options: OidcBrowserFlowOptions) {
    this.now = options.now ?? Date.now;
    this.accessTokenVerifier = new OidcIdentityProvider({
      issuer: options.config.issuer,
      audience: options.config.audience,
      jwksUri: options.config.jwksUri,
      environment: options.environment,
      fetch: options.fetch,
    });
  }

  get publicOrigin(): string {
    return this.options.config.publicOrigin;
  }

  async authorizationUrl(
    transactions: OidcLoginTransactionStore,
    cookieId: string,
    tenantId: string,
    returnTo: string,
  ): Promise<{ url: string; transaction: OidcLoginTransaction }> {
    const state = randomState();
    const nonce = randomNonce();
    const codeVerifier = randomPKCECodeVerifier();
    const transaction: OidcLoginTransaction = Object.freeze({
      state,
      nonce,
      codeVerifier,
      returnTo: safeReturnTo(returnTo),
      expiresAt: this.now() + TRANSACTION_LIFETIME_MS,
    });
    await transactions.put(cookieId, transaction, tenantId);
    const config = await this.configuration();
    const url = buildAuthorizationUrl(config, {
      redirect_uri: this.options.config.redirectUri,
      response_type: "code",
      scope: "openid",
      state,
      nonce,
      code_challenge: await calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
    });
    return { url: url.href, transaction };
  }

  async complete(
    request: FastifyRequest,
    transaction: OidcLoginTransaction,
  ): Promise<OidcAuthorizationResult> {
    if (transaction.expiresAt <= this.now()) throw new InvalidCredentialError();
    const callbackUrl = new URL(request.url, this.options.config.redirectUri);
    const expectedCallback = new URL(this.options.config.redirectUri);
    if (callbackUrl.origin !== expectedCallback.origin || callbackUrl.pathname !== expectedCallback.pathname) {
      throw new InvalidCredentialError();
    }
    const config = await this.configuration();
    try {
      const tokenSet = await authorizationCodeGrant(config, callbackUrl, {
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.codeVerifier,
        idTokenExpected: true,
      });
      const claims = tokenSet.claims();
      const accessToken = tokenSet.access_token;
      const expiresIn = tokenSet.expiresIn();
      if (
        !claims || typeof claims.sub !== "string" || claims.sub.trim() === "" || claims.sub.length > 256 ||
        typeof accessToken !== "string" || accessToken.length < 1 || accessToken.length > 16_384 ||
        typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 300
      ) {
        throw new InvalidCredentialError();
      }
      const identity = await this.accessTokenVerifier.authenticate({
        headers: { authorization: `Bearer ${accessToken}` },
      } as FastifyRequest);
      if (!identity || identity.subjectId !== claims.sub) throw new InvalidCredentialError();
      const verifiedIdentity: VerifiedIdentity = Object.freeze({
        ...identity,
        ...(typeof claims.auth_time === "number" && Number.isFinite(claims.auth_time) && claims.auth_time >= 0
          ? { authenticatedAt: new Date(claims.auth_time * 1_000).toISOString() }
          : {}),
        ...(typeof claims.acr === "string" && claims.acr.trim() !== "" && claims.acr.length <= 128
          ? { assurance: claims.acr }
          : {}),
      });
      return Object.freeze({
        identity: verifiedIdentity,
        accessToken,
        accessTokenExpiresAt: new Date(this.now() + Math.min(expiresIn, 300) * 1_000),
      });
    } catch (error) {
      if (error instanceof InvalidCredentialError) throw error;
      if (isOidcProtocolFailure(error)) throw new InvalidCredentialError();
      throw new IdentityProviderUnavailableError();
    }
  }

  private configuration(): Promise<Configuration> {
    this.configurationPromise ??= discovery(
      new URL(this.options.config.issuer),
      this.options.config.clientId,
      { token_endpoint_auth_method: "client_secret_basic" },
      ClientSecretBasic(this.options.config.clientSecret),
      {
        [customFetch]: (this.options.fetch ?? globalThis.fetch) as unknown as CustomFetch,
      },
    );
    return this.configurationPromise;
  }
}

export function safeReturnTo(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f]/u.test(value)) {
    return "/";
  }
  return value.slice(0, 512);
}

function isOidcProtocolFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "AuthorizationResponseError" || error.name === "OperationProcessingError" ||
    error.name === "ClientError" || error.name === "ResponseBodyError" || error.name === "TypeError";
}

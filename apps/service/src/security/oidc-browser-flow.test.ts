import { describe, expect, it, vi } from "vitest";
import {
  ClientSecretBasic,
  type CustomFetch,
} from "openid-client";
import { OidcBrowserFlow, safeReturnTo, type OidcLoginTransaction, type OidcLoginTransactionStore } from "./oidc-browser-flow.js";
import { InvalidCredentialError } from "./tenant-context.js";

const issuer = "https://idp.example.test";
const clientId = "crm-web";
const clientSecret = "test-client-secret";
const redirectUri = "https://crm.example.test/auth/oidc/callback";
const now = Date.now();
const config = {
  issuer,
  audience: "crm-service",
  jwksUri: `${issuer}/jwks`,
  clientId,
  clientSecret,
  redirectUri,
  publicOrigin: "https://crm.example.test",
  sessionEncryptionKey: Buffer.alloc(32, 7),
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeFetch(options: { code?: string; accessToken?: string; idToken?: string } = {}): CustomFetch {
  return (async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/.well-known/openid-configuration") {
      return jsonResponse({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        grant_types_supported: ["authorization_code"],
        scopes_supported: ["openid"],
      });
    }
    if (url.pathname === "/token") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      expect(body.get("code_verifier")).toMatch(/^[A-Za-z0-9._~-]{43,128}$/u);
      expect(body.get("code")).toBe(options.code ?? "auth-code");
      return jsonResponse({
        access_token: options.accessToken ?? "opaque-access-token",
        token_type: "Bearer",
        expires_in: 240,
        id_token: options.idToken ?? "signed-id-token-placeholder",
      });
    }
    if (url.pathname === "/jwks") return jsonResponse({ keys: [] });
    return new Response("not found", { status: 404 });
  }) as CustomFetch;
}

describe("OidcBrowserFlow", () => {
  it("creates a state/nonce/S256-PKCE authorization request and stores transaction first", async () => {
    const fetch = makeFetch() as unknown as typeof globalThis.fetch;
    const flow = new OidcBrowserFlow({ config, environment: "test", fetch, now: () => now });
    const put = vi.fn(async (_cookieId: string, _transaction: OidcLoginTransaction, _tenantId: string) => undefined);
    const transactions: OidcLoginTransactionStore = { put, consume: async () => null };
    const result = await flow.authorizationUrl(transactions, "cookie-id", "10000000-0000-4000-8000-000000000001", "/contacts?tab=recent");
    expect(put).toHaveBeenCalledOnce();
    expect(put.mock.calls[0][2]).toBe("10000000-0000-4000-8000-000000000001");
    const transaction = put.mock.calls[0][1];
    expect(transaction.expiresAt).toBe(now + 5 * 60_000);
    expect(transaction.returnTo).toBe("/contacts?tab=recent");
    const url = new URL(result.url);
    expect(url.origin).toBe(issuer);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe(transaction.state);
    expect(url.searchParams.get("nonce")).toBe(transaction.nonce);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
  });

  it.each(["//evil.example", "https://evil.example", "/\\evil", "/a\u0000b"])(
    "normalizes unsafe local return path %s",
    (value) => expect(safeReturnTo(value)).toBe("/"),
  );
});

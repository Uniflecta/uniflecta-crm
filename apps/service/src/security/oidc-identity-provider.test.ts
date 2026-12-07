import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
} from "jose";
import { describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import { InvalidCredentialError } from "./tenant-context.js";
import {
  IdentityProviderUnavailableError,
  OidcIdentityProvider,
} from "./oidc-identity-provider.js";

const issuer = "https://identity.example.test";
const audience = "uniflecta-service";
const jwksUri = "https://identity.example.test/keys";
const now = Math.floor(Date.now() / 1_000);

function request(token: string): FastifyRequest {
  return { headers: { authorization: `Bearer ${token}` } } as unknown as FastifyRequest;
}

async function makeSigningKey(kid: string) {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  return {
    privateKey,
    jwk: { ...jwk, kid, alg: "RS256", use: "sig" } as JWK,
  };
}

function makeProvider(
  fetch: typeof globalThis.fetch,
  jwksOptions?: { cooldownDuration?: number },
) {
  return new OidcIdentityProvider({
    issuer,
    audience,
    jwksUri,
    environment: "test",
    jwksOptions: { timeoutDuration: 100, cooldownDuration: 0, ...jwksOptions },
    fetch,
  });
}

async function signToken(
  privateKey: Awaited<ReturnType<typeof makeSigningKey>>["privateKey"],
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
): Promise<string> {
  return new SignJWT({
    sub: "provider-subject-17",
    iat: now,
    exp: now + 180,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "key-1", ...header })
    .setIssuer(issuer)
    .setAudience(audience)
    .sign(privateKey);
}

function jwksResponse(keys: readonly JWK[]): Response {
  return new Response(JSON.stringify({ keys }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
  });
}

describe("OidcIdentityProvider", () => {
  it("verifies a bounded access JWT and returns only stable identity claims", async () => {
    const signingKey = await makeSigningKey("key-1");
    const fetch = vi.fn(async () => jwksResponse([signingKey.jwk])) as typeof globalThis.fetch;
    const provider = makeProvider(fetch);
    const token = await signToken(signingKey.privateKey, { auth_time: now - 60, acr: "urn:example:mfa" });
    await expect(provider.authenticate(request(token))).resolves.toEqual({
      contractVersion: "m09.v1",
      issuer,
      subjectId: "provider-subject-17",
      authenticatedAt: new Date((now - 60) * 1_000).toISOString(),
      assurance: "urn:example:mfa",
    });
  });

  it("rejects invalid signatures, issuer/audience, expiry, token lifetime, and unsafe headers", async () => {
    const signingKey = await makeSigningKey("key-1");
    const otherKey = await makeSigningKey("other-key");
    const fetch = vi.fn(async () => jwksResponse([signingKey.jwk])) as typeof globalThis.fetch;
    const provider = makeProvider(fetch);
    const invalid = [
      await signToken(otherKey.privateKey),
      await new SignJWT({ sub: "subject", iat: now, exp: now + 60 })
        .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "key-1" })
        .setIssuer("https://wrong.example.test")
        .setAudience(audience)
        .sign(signingKey.privateKey),
      await new SignJWT({ sub: "subject", iat: now, exp: now + 60 })
        .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "key-1" })
        .setIssuer(issuer)
        .setAudience("wrong-audience")
        .sign(signingKey.privateKey),
      await signToken(signingKey.privateKey, { exp: now - 60 }),
      await signToken(signingKey.privateKey, { iat: now - 200, exp: now + 150 }),
      await signToken(signingKey.privateKey, {}, { typ: "JWT" }),
      await signToken(signingKey.privateKey, {}, { kid: "" }),
    ];
    for (const [index, token] of invalid.entries()) {
      const actual = await provider.authenticate(request(token)).then(
        () => "accepted",
        (error: unknown) => error instanceof Error ? error.name : "unknown",
      );
      if (actual !== "InvalidCredentialError") {
        throw new Error(`Invalid token case ${index} produced ${actual}.`);
      }
    }
    await expect(provider.authenticate(request("not.a.jwt"))).rejects.toMatchObject({ name: "InvalidCredentialError" });
    const unsupportedAlgorithm = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "at+jwt", kid: "key-1" })).toString("base64url")}.${Buffer.from("{}").toString("base64url")}.signature`;
    await expect(provider.authenticate(request(unsupportedAlgorithm))).rejects.toMatchObject({ name: "InvalidCredentialError" });
  });

  it("fails closed and reports a generic dependency error when JWKS is unavailable", async () => {
    const fetch = vi.fn(async () => { throw new Error("private network details"); }) as typeof globalThis.fetch;
    const provider = makeProvider(fetch);
    const token = await signToken((await makeSigningKey("key-1")).privateKey);
    await expect(provider.authenticate(request(token))).rejects.toBeInstanceOf(IdentityProviderUnavailableError);
  });

  it("reports readiness only when the configured JWKS endpoint serves a non-empty key set", async () => {
    const healthKey = await makeSigningKey("health-key");
    const fetch = vi.fn(async () => jwksResponse([healthKey.jwk])) as typeof globalThis.fetch;
    const provider = makeProvider(fetch);
    await expect(provider.checkHealth()).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(jwksUri, expect.objectContaining({ method: "GET" }));

    const unavailableProvider = makeProvider(
      vi.fn(async () => new Response("private detail", { status: 503 })) as typeof globalThis.fetch,
    );
    await expect(unavailableProvider.checkHealth()).rejects.toBeInstanceOf(IdentityProviderUnavailableError);
  });

  it("rejects malformed optional claims instead of silently dropping them", async () => {
    const signingKey = await makeSigningKey("key-1");
    const fetch = vi.fn(async () => jwksResponse([signingKey.jwk])) as typeof globalThis.fetch;
    const provider = makeProvider(fetch);
    const malformedAuthTime = await signToken(signingKey.privateKey, { auth_time: "recently" });
    const malformedAssurance = await signToken(signingKey.privateKey, { acr: 42 });
    const oversizedAssurance = await signToken(signingKey.privateKey, { acr: "a".repeat(129) });
    await expect(provider.authenticate(request(malformedAuthTime))).rejects.toBeInstanceOf(InvalidCredentialError);
    await expect(provider.authenticate(request(malformedAssurance))).rejects.toBeInstanceOf(InvalidCredentialError);
    await expect(provider.authenticate(request(oversizedAssurance))).rejects.toBeInstanceOf(InvalidCredentialError);
  });

  it("refreshes the remote JWKS after an unknown key during the configured cooldown", async () => {
    const oldKey = await makeSigningKey("key-1");
    const newKey = await makeSigningKey("key-2");
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      return jwksResponse(calls === 1 ? [oldKey.jwk] : [oldKey.jwk, newKey.jwk]);
    }) as typeof globalThis.fetch;
    const provider = makeProvider(fetch, { cooldownDuration: 0 });
    await provider.authenticate(request(await signToken(oldKey.privateKey)));
    await expect(provider.authenticate(request(await signToken(newKey.privateKey, {}, { kid: "key-2" })))).resolves.toMatchObject({ subjectId: "provider-subject-17" });
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("maps an unresolved key after a JWKS refresh to a generic dependency error", async () => {
    const signingKey = await makeSigningKey("key-1");
    const fetch = vi.fn(async () => jwksResponse([signingKey.jwk])) as typeof globalThis.fetch;
    const provider = makeProvider(fetch, { cooldownDuration: 0 });
    await expect(provider.authenticate(request(await signToken(signingKey.privateKey, {}, { kid: "not-published" }))))
      .rejects.toBeInstanceOf(IdentityProviderUnavailableError);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

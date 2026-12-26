import { describe, expect, it } from "vitest";
import { ConfigurationError, parseServiceConfig } from "./config.js";

const validEnvironment = {
  DATABASE_URL: "postgresql://crm_user:local-only@localhost:5432/crm",
};

describe("parseServiceConfig", () => {
  it("applies safe defaults and parses configured bounds", () => {
    expect(parseServiceConfig(validEnvironment)).toEqual({
      environment: "development",
      databaseUrl: validEnvironment.DATABASE_URL,
      host: "127.0.0.1",
      port: 3001,
      poolMax: 10,
      connectionTimeoutMs: 5_000,
      healthCheckTimeoutMs: 2_000,
      shutdownTimeoutMs: 10_000,
      statementTimeoutMs: 30_000,
      lockTimeoutMs: 5_000,
      trustedProxyRanges: [],
      allowTestIdentityHeader: false,
      localAuthenticationEnabled: false,
      localAuthenticationMinimumPasswordLength: 15,
      browserSignInEnabled: false,
      oidc: null,
    });

    expect(
      parseServiceConfig({
        ...validEnvironment,
        HOST: "0.0.0.0",
        PORT: "8080",
        PG_POOL_MAX: "24",
        PG_CONNECT_TIMEOUT_MS: "8000",
        PG_STATEMENT_TIMEOUT_MS: "45000",
        PG_LOCK_TIMEOUT_MS: "2500",
      }),
    ).toMatchObject({
      host: "0.0.0.0",
      port: 8080,
      poolMax: 24,
      statementTimeoutMs: 45_000,
      lockTimeoutMs: 2_500,
    });
  });

  it("accepts only explicit literal proxy IP/CIDR trust ranges", () => {
    expect(parseServiceConfig({
      ...validEnvironment,
      TRUSTED_PROXY_RANGES: "127.0.0.1,10.20.0.0/16,2001:db8::/32",
    }).trustedProxyRanges).toEqual(["127.0.0.1", "10.20.0.0/16", "2001:db8::/32"]);
    expect(() => parseServiceConfig({
      ...validEnvironment,
      TRUSTED_PROXY_RANGES: "true",
    })).toThrow(/valid IPs or CIDRs/);
    expect(() => parseServiceConfig({
      ...validEnvironment,
      TRUSTED_PROXY_RANGES: "10.0.0.0/33",
    })).toThrow(/valid IPs or CIDRs/);
  });

  it("bounds health-check and graceful-shutdown deadlines", () => {
    expect(parseServiceConfig({
      ...validEnvironment,
      HEALTH_CHECK_TIMEOUT_MS: "750",
      SHUTDOWN_TIMEOUT_MS: "15000",
    })).toMatchObject({ healthCheckTimeoutMs: 750, shutdownTimeoutMs: 15_000 });
    expect(() => parseServiceConfig({
      ...validEnvironment,
      HEALTH_CHECK_TIMEOUT_MS: "50",
    })).toThrow(/HEALTH_CHECK_TIMEOUT_MS/);
    expect(() => parseServiceConfig({
      ...validEnvironment,
      SHUTDOWN_TIMEOUT_MS: "70000",
    })).toThrow(/SHUTDOWN_TIMEOUT_MS/);
  });

  it("allows the test identity adapter only in the test environment", () => {
    expect(
      parseServiceConfig({
        ...validEnvironment,
        NODE_ENV: "test",
        ALLOW_TEST_IDENTITY_HEADER: "true",
      }).allowTestIdentityHeader,
    ).toBe(true);

    expect(() =>
      parseServiceConfig({
        ...validEnvironment,
        NODE_ENV: "production",
        HOST: "0.0.0.0",
        PORT: "3001",
        ALLOW_TEST_IDENTITY_HEADER: "true",
      }),
    ).toThrow(/only be enabled in the test environment/);
  });

  it("keeps local authentication disabled by default and enables it only explicitly", () => {
    expect(parseServiceConfig(validEnvironment).localAuthenticationEnabled).toBe(false);
    expect(parseServiceConfig({
      ...validEnvironment,
      LOCAL_AUTHENTICATION_ENABLED: "true",
    }).localAuthenticationEnabled).toBe(true);
    expect(parseServiceConfig({
      ...validEnvironment,
      BROWSER_SIGN_IN_ENABLED: "true",
    }).browserSignInEnabled).toBe(true);
  });

  it("bounds the configurable local password minimum length", () => {
    expect(parseServiceConfig({
      ...validEnvironment,
      LOCAL_AUTHENTICATION_MIN_PASSWORD_LENGTH: "20",
    }).localAuthenticationMinimumPasswordLength).toBe(20);
    expect(() => parseServiceConfig({
      ...validEnvironment,
      LOCAL_AUTHENTICATION_MIN_PASSWORD_LENGTH: "8",
    })).toThrow(/between 12 and 128/);
  });

  it.each(["HOST", "PORT"])(
    "requires %s to be explicit in production",
    (key) => {
      const productionEnvironment = {
        ...validEnvironment,
        NODE_ENV: "production",
        HOST: "0.0.0.0",
        PORT: "3001",
      };
      delete productionEnvironment[key as "HOST" | "PORT"];

      expect(() => parseServiceConfig(productionEnvironment)).toThrow(
        new RegExp(`${key} must be explicitly configured in production`),
      );
    },
  );

  it.each([
    [{}, /DATABASE_URL/],
    [{ DATABASE_URL: "postgres://user:secret@localhost/db", PORT: "0" }, /PORT/],
    [{ DATABASE_URL: "postgres://localhost/db", PG_POOL_MAX: "101" }, /PG_POOL_MAX/],
    [{ ...validEnvironment, PG_LOCK_TIMEOUT_MS: "30000" }, /must be less than/],
    [{ ...validEnvironment, PG_LOCK_TIMEOUT_MS: "0" }, /PG_LOCK_TIMEOUT_MS/],
    [{ ...validEnvironment, PG_STATEMENT_TIMEOUT_MS: "99" }, /PG_STATEMENT_TIMEOUT_MS/],
    [{ DATABASE_URL: "https://localhost/db" }, /PostgreSQL/],
    [{ DATABASE_URL: "not a url" }, /valid PostgreSQL URL/],
    [{ ...validEnvironment, NODE_ENV: "staging" }, /NODE_ENV/],
    [{ ...validEnvironment, ALLOW_TEST_IDENTITY_HEADER: "yes" }, /ALLOW_TEST_IDENTITY_HEADER/],
    [{ ...validEnvironment, LOCAL_AUTHENTICATION_ENABLED: "yes" }, /must be true or false/],
  ])("rejects unsafe or invalid configuration %#", (environment, expected) => {
    expect(() => parseServiceConfig(environment)).toThrowError(
      expect.objectContaining({
        name: ConfigurationError.name,
        message: expect.stringMatching(expected),
      }),
    );
  });

  it("parses complete OIDC BFF config and a 256-bit injected session key", () => {
    const parsed = parseServiceConfig({
      ...validEnvironment,
      OIDC_ISSUER: "https://identity.example.test/",
      OIDC_AUDIENCE: "uniflecta-service",
      OIDC_JWKS_URI: "https://identity.example.test/keys",
      OIDC_CLIENT_ID: "crm-web",
      OIDC_CLIENT_SECRET: "client-secret-placeholder",
      OIDC_REDIRECT_URI: "https://crm.example.test/auth/oidc/callback",
      OIDC_PUBLIC_ORIGIN: "https://crm.example.test",
      OIDC_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64url"),
    });
    expect(parsed.oidc).toMatchObject({
      issuer: "https://identity.example.test/",
      audience: "uniflecta-service",
      jwksUri: "https://identity.example.test/keys",
      clientId: "crm-web",
      clientSecret: "client-secret-placeholder",
      redirectUri: "https://crm.example.test/auth/oidc/callback",
      publicOrigin: "https://crm.example.test",
    });
    expect(parsed.oidc?.sessionEncryptionKey).toEqual(Buffer.alloc(32, 1));
  });

  it.each([
    [{ OIDC_ISSUER: "https://identity.example.test" }, /configured together/],
    [{ OIDC_ISSUER: "https://identity.example.test?tenant=unsafe", OIDC_AUDIENCE: "service", OIDC_JWKS_URI: "https://identity.example.test/keys", OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret", OIDC_REDIRECT_URI: "https://crm.example.test/callback", OIDC_PUBLIC_ORIGIN: "https://crm.example.test", OIDC_SESSION_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64url") }, /query string/],
    [{ OIDC_ISSUER: "http://identity.example.test", OIDC_AUDIENCE: "service", OIDC_JWKS_URI: "https://identity.example.test/keys", OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret", OIDC_REDIRECT_URI: "https://crm.example.test/callback", OIDC_PUBLIC_ORIGIN: "https://crm.example.test", OIDC_SESSION_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64url") }, /OIDC_ISSUER must use HTTPS/],
    [{ OIDC_ISSUER: "https://user:pass@identity.example.test", OIDC_AUDIENCE: "service", OIDC_JWKS_URI: "https://identity.example.test/keys", OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret", OIDC_REDIRECT_URI: "https://crm.example.test/callback", OIDC_PUBLIC_ORIGIN: "https://crm.example.test", OIDC_SESSION_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64url") }, /credentials or a fragment/],
    [{ NODE_ENV: "production", HOST: "0.0.0.0", PORT: "3001", OIDC_ISSUER: "https://identity.example.test", OIDC_AUDIENCE: "service" }, /configured together/],
    [{ NODE_ENV: "production", HOST: "0.0.0.0", PORT: "3001" }, /must be configured in production/],
    [{ ...validEnvironment, BROWSER_SIGN_IN_ENABLED: "true", NODE_ENV: "production", HOST: "0.0.0.0", PORT: "3001" }, /cannot be enabled in production/],
  ])("rejects incomplete or unsafe OIDC config %#", (oidcValues, expected) => {
    expect(() => parseServiceConfig({ ...validEnvironment, ...oidcValues })).toThrow(expected);
  });
});

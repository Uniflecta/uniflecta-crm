import { isIP } from "node:net";

export interface ServiceConfig {
  readonly environment: "development" | "test" | "production";
  readonly databaseUrl: string;
  readonly host: string;
  readonly port: number;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly trustedProxyRanges: readonly string[];
  readonly allowTestIdentityHeader: boolean;
  readonly localAuthenticationEnabled: boolean;
  readonly localAuthenticationMinimumPasswordLength: number;
  readonly oidc: OidcServiceConfig | null;
}

export interface OidcServiceConfig {
  readonly issuer: string;
  readonly audience: string;
  readonly jwksUri: string;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function parseServiceConfig(
  values: Readonly<Record<string, string | undefined>>,
): ServiceConfig {
  const environment = parseEnvironment(values.NODE_ENV);
  const isProduction = environment === "production";
  const rawHost = environmentValue(values, "HOST");
  const rawPort = environmentValue(values, "PORT");
  if (isProduction && !rawHost) {
    throw new ConfigurationError("HOST must be explicitly configured in production.");
  }
  if (isProduction && !rawPort) {
    throw new ConfigurationError("PORT must be explicitly configured in production.");
  }

  const databaseUrl = values.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new ConfigurationError("DATABASE_URL must be configured.");
  }

  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new ConfigurationError("DATABASE_URL must be a valid PostgreSQL URL.");
  }

  if (
    parsedDatabaseUrl.protocol !== "postgres:" &&
    parsedDatabaseUrl.protocol !== "postgresql:"
  ) {
    throw new ConfigurationError("DATABASE_URL must use PostgreSQL.");
  }

  const port = parseInteger(rawPort, 3001, 1, 65_535, "PORT");
  const poolMax = parseInteger(values.PG_POOL_MAX, 10, 1, 100, "PG_POOL_MAX");
  const connectionTimeoutMs = parseInteger(
    values.PG_CONNECT_TIMEOUT_MS,
    5_000,
    100,
    120_000,
    "PG_CONNECT_TIMEOUT_MS",
  );
  const statementTimeoutMs = parseInteger(
    values.PG_STATEMENT_TIMEOUT_MS,
    30_000,
    100,
    120_000,
    "PG_STATEMENT_TIMEOUT_MS",
  );
  const lockTimeoutMs = parseInteger(
    values.PG_LOCK_TIMEOUT_MS,
    5_000,
    1,
    30_000,
    "PG_LOCK_TIMEOUT_MS",
  );
  if (lockTimeoutMs >= statementTimeoutMs) {
    throw new ConfigurationError(
      "PG_LOCK_TIMEOUT_MS must be less than PG_STATEMENT_TIMEOUT_MS.",
    );
  }
  const trustedProxyRanges = parseTrustedProxyRanges(values.TRUSTED_PROXY_RANGES);
  const host = rawHost || "127.0.0.1";
  const allowTestIdentityHeader = parseBoolean(
    values.ALLOW_TEST_IDENTITY_HEADER,
    "ALLOW_TEST_IDENTITY_HEADER",
  );
  if (allowTestIdentityHeader && environment !== "test") {
    throw new ConfigurationError(
      "ALLOW_TEST_IDENTITY_HEADER may only be enabled in the test environment.",
    );
  }
  const localAuthenticationEnabled = parseBoolean(
    values.LOCAL_AUTHENTICATION_ENABLED,
    "LOCAL_AUTHENTICATION_ENABLED",
  );
  const localAuthenticationMinimumPasswordLength = parseInteger(
    values.LOCAL_AUTHENTICATION_MIN_PASSWORD_LENGTH,
    15,
    12,
    128,
    "LOCAL_AUTHENTICATION_MIN_PASSWORD_LENGTH",
  );

  const oidcIssuer = values.OIDC_ISSUER?.trim();
  const oidcAudience = values.OIDC_AUDIENCE?.trim();
  const oidcJwksUri = values.OIDC_JWKS_URI?.trim();
  const oidcValues = [oidcIssuer, oidcAudience, oidcJwksUri];
  const oidcConfigured = oidcValues.some(Boolean);
  if (oidcConfigured && !oidcValues.every(Boolean)) {
    throw new ConfigurationError(
      "OIDC_ISSUER, OIDC_AUDIENCE, and OIDC_JWKS_URI must be configured together.",
    );
  }
  if (isProduction && !oidcConfigured) {
    throw new ConfigurationError(
      "OIDC_ISSUER, OIDC_AUDIENCE, and OIDC_JWKS_URI must be configured in production.",
    );
  }
  const oidc = oidcConfigured
    ? {
        issuer: validateOidcUrl(oidcIssuer!, "OIDC_ISSUER", environment),
        audience: oidcAudience!,
        jwksUri: validateOidcUrl(oidcJwksUri!, "OIDC_JWKS_URI", environment),
      }
    : null;
  if (oidc && oidc.audience.length > 512) {
    throw new ConfigurationError("OIDC_AUDIENCE must not exceed 512 characters.");
  }

  return {
    environment,
    databaseUrl,
    host,
    port,
    poolMax,
    connectionTimeoutMs,
    statementTimeoutMs,
    lockTimeoutMs,
    trustedProxyRanges,
    allowTestIdentityHeader,
    localAuthenticationEnabled,
    localAuthenticationMinimumPasswordLength,
    oidc,
  };
}

function parseTrustedProxyRanges(rawValue: string | undefined): readonly string[] {
  if (!rawValue?.trim()) return [];
  const ranges = rawValue.split(",").map((range) => range.trim());
  if (
    ranges.length > 32 ||
    ranges.some((range) => range.length === 0 || range.length > 64 || /\s/u.test(range))
  ) {
    throw new ConfigurationError("TRUSTED_PROXY_RANGES must be a comma-separated list of valid IPs or CIDRs.");
  }
  if (ranges.some((range) => !isValidIpRange(range))) {
    throw new ConfigurationError("TRUSTED_PROXY_RANGES must contain valid IPs or CIDRs.");
  }
  return ranges;
}

function isValidIpRange(value: string): boolean {
  const [address, prefix, extra] = value.split("/");
  if (extra !== undefined) return false;
  const version = isIP(address);
  if (version === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/u.test(prefix)) return false;
  const bits = Number(prefix);
  return bits <= (version === 4 ? 32 : 128);
}

function validateOidcUrl(
  rawValue: string,
  name: "OIDC_ISSUER" | "OIDC_JWKS_URI",
  environment: ServiceConfig["environment"],
): string {
  let url: URL;
  try {
    url = new URL(rawValue);
  } catch {
    throw new ConfigurationError(`${name} must be a valid URL.`);
  }
  const localHttpAllowed = environment !== "production" &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !localHttpAllowed) {
    throw new ConfigurationError(`${name} must use HTTPS.`);
  }
  if (url.username || url.password || url.hash) {
    throw new ConfigurationError(`${name} must not contain credentials or a fragment.`);
  }
  if (name === "OIDC_ISSUER" && url.search) {
    throw new ConfigurationError("OIDC_ISSUER must not contain a query string.");
  }
  // The issuer claim is compared as an exact identifier; preserve the operator's
  // configured trailing slash rather than silently canonicalizing it.
  return rawValue;
}

function parseEnvironment(
  rawValue: string | undefined,
): ServiceConfig["environment"] {
  const value = rawValue?.trim() || "development";
  if (value === "development" || value === "test" || value === "production") {
    return value;
  }
  throw new ConfigurationError(
    "NODE_ENV must be development, test, or production.",
  );
}

function environmentValue(
  values: Readonly<Record<string, string | undefined>>,
  key: "HOST" | "PORT",
): string | undefined {
  const value = values[key]?.trim();
  return value || undefined;
}

function parseBoolean(rawValue: string | undefined, name: string): boolean {
  if (rawValue === undefined || rawValue.trim() === "false") return false;
  if (rawValue.trim() === "true") return true;
  throw new ConfigurationError(`${name} must be true or false.`);
}

function parseInteger(
  rawValue: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (rawValue === undefined || rawValue.trim() === "") return fallback;

  const value = Number(rawValue);
  if (
    !Number.isInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new ConfigurationError(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }

  return value;
}

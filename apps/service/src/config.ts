export interface ServiceConfig {
  readonly environment: "development" | "test" | "production";
  readonly databaseUrl: string;
  readonly host: string;
  readonly port: number;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly allowTestIdentityHeader: boolean;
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

  return {
    environment,
    databaseUrl,
    host,
    port,
    poolMax,
    connectionTimeoutMs,
    statementTimeoutMs,
    lockTimeoutMs,
    allowTestIdentityHeader,
  };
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

export interface ServiceConfig {
  readonly databaseUrl: string;
  readonly host: string;
  readonly port: number;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function parseServiceConfig(
  environment: Readonly<Record<string, string | undefined>>,
): ServiceConfig {
  const databaseUrl = environment.DATABASE_URL?.trim();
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

  const port = parseInteger(environment.PORT, 3001, 1, 65_535, "PORT");
  const poolMax = parseInteger(environment.PG_POOL_MAX, 10, 1, 100, "PG_POOL_MAX");
  const connectionTimeoutMs = parseInteger(
    environment.PG_CONNECT_TIMEOUT_MS,
    5_000,
    100,
    120_000,
    "PG_CONNECT_TIMEOUT_MS",
  );
  const statementTimeoutMs = parseInteger(
    environment.PG_STATEMENT_TIMEOUT_MS,
    30_000,
    100,
    120_000,
    "PG_STATEMENT_TIMEOUT_MS",
  );
  const lockTimeoutMs = parseInteger(
    environment.PG_LOCK_TIMEOUT_MS,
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
  const host = environment.HOST?.trim() || "127.0.0.1";

  return {
    databaseUrl,
    host,
    port,
    poolMax,
    connectionTimeoutMs,
    statementTimeoutMs,
    lockTimeoutMs,
  };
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

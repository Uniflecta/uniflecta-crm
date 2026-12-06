import { describe, expect, it } from "vitest";
import { ConfigurationError, parseServiceConfig } from "./config.js";

const validEnvironment = {
  DATABASE_URL: "postgresql://crm_user:local-only@localhost:5432/crm",
};

describe("parseServiceConfig", () => {
  it("applies safe defaults and parses configured bounds", () => {
    expect(parseServiceConfig(validEnvironment)).toEqual({
      databaseUrl: validEnvironment.DATABASE_URL,
      host: "127.0.0.1",
      port: 3001,
      poolMax: 10,
      connectionTimeoutMs: 5_000,
      statementTimeoutMs: 30_000,
      lockTimeoutMs: 5_000,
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

  it.each([
    [{}, /DATABASE_URL/],
    [{ DATABASE_URL: "postgres://user:secret@localhost/db", PORT: "0" }, /PORT/],
    [{ DATABASE_URL: "postgres://localhost/db", PG_POOL_MAX: "101" }, /PG_POOL_MAX/],
    [{ ...validEnvironment, PG_LOCK_TIMEOUT_MS: "30000" }, /must be less than/],
    [{ ...validEnvironment, PG_LOCK_TIMEOUT_MS: "0" }, /PG_LOCK_TIMEOUT_MS/],
    [{ ...validEnvironment, PG_STATEMENT_TIMEOUT_MS: "99" }, /PG_STATEMENT_TIMEOUT_MS/],
    [{ DATABASE_URL: "https://localhost/db" }, /PostgreSQL/],
    [{ DATABASE_URL: "not a url" }, /valid PostgreSQL URL/],
  ])("rejects unsafe or invalid configuration %#", (environment, expected) => {
    expect(() => parseServiceConfig(environment)).toThrowError(
      expect.objectContaining({
        name: ConfigurationError.name,
        message: expect.stringMatching(expected),
      }),
    );
  });
});

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import * as schema from "./schema.js";

export interface ServiceDatabase {
  readonly pool: Pool;
  readonly orm: NodePgDatabase<typeof schema>;
  ping(): Promise<void>;
  close(): Promise<void>;
  transaction<T>(operation: (database: NodePgDatabase<typeof schema>) => Promise<T>): Promise<T>;
}

export function createDatabase(config: ServiceConfig): ServiceDatabase {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    application_name: "uniflecta-crm-service",
  });

  pool.on("error", () => {
    // Pool-level errors can contain driver details. Do not log them here; the
    // application health endpoint reports only readiness, never credentials.
  });

  const orm = drizzle(pool, { schema });

  return {
    pool,
    orm,
    async ping() {
      await pool.query("SELECT 1");
    },
    async transaction(operation) {
      return orm.transaction((transaction) =>
        operation(transaction as unknown as NodePgDatabase<typeof schema>),
      );
    },
    async close() {
      await pool.end();
    },
  };
}

import { sql } from "drizzle-orm";
import {
  drizzle,
  type NodePgDatabase,
  type NodePgTransaction,
} from "drizzle-orm/node-postgres";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import type { OperationContext } from "../security/operation-context.js";
import * as schema from "./schema.js";

export type ServiceTransaction = NodePgTransaction<
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;

export interface ServiceDatabase {
  readonly pool: Pool;
  readonly orm: NodePgDatabase<typeof schema>;
  ping(): Promise<void>;
  close(): Promise<void>;
  transaction<T>(
    context: OperationContext,
    operation: (
      transaction: ServiceTransaction,
      context: OperationContext,
    ) => Promise<T>,
  ): Promise<T>;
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
    async transaction(context, operation) {
      // Context is explicit at the service boundary; PostgreSQL session state
      // is intentionally not used for actor/tenant authority.
      return orm.transaction(async (transaction) => {
        await transaction.execute(
          sql`select set_config('statement_timeout', ${`${config.statementTimeoutMs}ms`}, true)`,
        );
        await transaction.execute(
          sql`select set_config('lock_timeout', ${`${config.lockTimeoutMs}ms`}, true)`,
        );
        return operation(transaction, context);
      });
    },
    async close() {
      await pool.end();
    },
  };
}

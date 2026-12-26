import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServiceConfig } from "../../../config.js";
import { ConcurrencyError } from "../../../persistence/concurrency.js";
import { createDatabase } from "../../../persistence/database.js";
import * as schema from "../../../persistence/schema.js";
import { objectDefinitions, tenants } from "../../../persistence/schema.js";
import { createOperationContext } from "../../../security/operation-context.js";
import { M04Repository } from "./repository.js";

const databaseUrl = process.env.MIGRATION_TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;

describeIfDatabase("M04 repository PostgreSQL integration", () => {
  const databaseName = `m04_repository_test_${randomUUID().replaceAll("-", "")}`;
  let adminPool: Pool;
  let serviceDatabase: ReturnType<typeof createDatabase>;
  let repository: M04Repository;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: databaseUrl!, max: 1 });
    const isolatedUrl = new URL(databaseUrl!);
    isolatedUrl.pathname = `/${databaseName}`;
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    const migrationPool = new Pool({ connectionString: isolatedUrl.toString(), max: 1 });
    try {
      await migrate(drizzle(migrationPool, { schema }), {
        migrationsFolder: new URL("../../../../drizzle/", import.meta.url).pathname,
      });
    } finally {
      await migrationPool.end();
    }
    const config: ServiceConfig = {
      environment: "test",
      databaseUrl: isolatedUrl.toString(),
      host: "127.0.0.1",
      port: 3001,
      poolMax: 1,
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
    };
    serviceDatabase = createDatabase(config);
    repository = new M04Repository(serviceDatabase);
  }, 30_000);

  afterAll(async () => {
    await serviceDatabase?.close();
    if (adminPool) {
      await adminPool.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [databaseName],
      );
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await adminPool.end();
    }
  });

  it("derives tenant scope from verified context and hides other-tenant definitions", async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const context = createOperationContext("m04-tenant-scope-test", {
      contractVersion: "m09.v1",
      issuer: "integration-test",
      subjectId: randomUUID(),
      actorId: randomUUID(),
      tenantId,
      membershipId: randomUUID(),
    });
    const otherContext = createOperationContext("m04-other-tenant-test", {
      contractVersion: "m09.v1",
      issuer: "integration-test",
      subjectId: randomUUID(),
      actorId: randomUUID(),
      tenantId: otherTenantId,
      membershipId: randomUUID(),
    });

    await serviceDatabase.orm.insert(tenants).values([
      { id: tenantId, name: "M04 repository tenant" },
      { id: otherTenantId, name: "M04 repository other tenant" },
    ]);
    const definition = await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createObjectIdentity(transaction, {
        context: operationContext,
        namespace: "core",
        objectKey: "person",
      }),
    );

    await expect(repository.getObjectDefinition({ context, objectId: definition.id }))
      .resolves.toEqual(definition);
    await expect(repository.getObjectDefinition({ context: otherContext, objectId: definition.id }))
      .resolves.toBeNull();
    await expect(repository.getObjectDefinition({
      context: createOperationContext("m04-anonymous-test"),
      objectId: definition.id,
    })).rejects.toThrow(TypeError);

    await serviceDatabase.orm.delete(objectDefinitions).where(eq(objectDefinitions.tenantId, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, otherTenantId));
  });

  it("uses the explicit transaction for rollback and maps uniqueness conflicts safely", async () => {
    const tenantId = randomUUID();
    const context = createOperationContext("m04-transaction-test", {
      contractVersion: "m09.v1",
      issuer: "integration-test",
      subjectId: randomUUID(),
      actorId: randomUUID(),
      tenantId,
      membershipId: randomUUID(),
    });
    await serviceDatabase.orm.insert(tenants).values({ id: tenantId, name: "M04 transaction tenant" });

    let rolledBackObjectId = "";
    await expect(serviceDatabase.transaction(context, async (transaction, operationContext) => {
      const created = await repository.createObjectIdentity(transaction, {
        context: operationContext,
        namespace: "core",
        objectKey: "rolled_back",
      });
      rolledBackObjectId = created.id;
      throw new Error("force M04 transaction rollback");
    })).rejects.toThrow("force M04 transaction rollback");
    await expect(repository.getObjectDefinition({ context, objectId: rolledBackObjectId })).resolves.toBeNull();

    const created = await serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createObjectIdentity(transaction, {
        context: operationContext,
        namespace: "core",
        objectKey: "unique_object",
      }),
    );
    expect(created.status).toBe("draft");
    await expect(serviceDatabase.transaction(context, (transaction, operationContext) =>
      repository.createObjectIdentity(transaction, {
        context: operationContext,
        namespace: "core",
        objectKey: "unique_object",
      }),
    )).rejects.toMatchObject({
      name: "ConcurrencyError",
      code: "UNIQUE_CONFLICT",
      message: "The requested change conflicts with an existing record.",
    } satisfies Partial<ConcurrencyError>);

    await serviceDatabase.orm.delete(objectDefinitions).where(eq(objectDefinitions.tenantId, tenantId));
    await serviceDatabase.orm.delete(tenants).where(eq(tenants.id, tenantId));
  });
});
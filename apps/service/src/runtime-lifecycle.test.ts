import { describe, expect, it, vi } from "vitest";
import { createApplication } from "./server.js";
import { checkStartupDatabase, runHealthChecks, shutdownApplication } from "./runtime-lifecycle.js";

const security = {
  identityProvider: { authenticate: async () => null },
  membershipResolver: { resolveMembership: async () => null },
  authorization: { isAllowed: async () => false },
};

describe("runtime lifecycle", () => {
  it("bounds slow health checks and aborts their signal", async () => {
    let receivedSignal: AbortSignal | undefined;
    const ready = await runHealthChecks([
      async (signal) => {
        receivedSignal = signal;
        await new Promise<void>(() => undefined);
      },
    ], 10);

    expect(ready).toBe(false);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it("starts every required health check and reports rejection without details", async () => {
    const probe = vi.fn(async () => undefined);
    const ready = await runHealthChecks([
      async () => probe(),
      async () => { throw new Error("private dependency detail"); },
    ], 100);

    expect(ready).toBe(false);
    expect(probe).toHaveBeenCalledOnce();
  });

  it("keeps startup closed when the required database probe fails or times out", async () => {
    await expect(checkStartupDatabase(async () => {
      throw new Error("sensitive connection details");
    }, 100)).resolves.toBe(false);
    await expect(checkStartupDatabase(
      async () => new Promise<void>(() => undefined),
      10,
    )).resolves.toBe(false);
  });

  it("closes the application and resources exactly once", async () => {
    const databaseClose = vi.fn(async () => undefined);
    const providerClose = vi.fn(async () => undefined);
    const app = createApplication({
      database: { ping: async () => undefined, close: databaseClose },
      resources: [{ close: providerClose }],
      security,
      logger: false,
    });

    const first = shutdownApplication(app, 100);
    const second = shutdownApplication(app, 100);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(databaseClose).toHaveBeenCalledOnce();
    expect(providerClose).toHaveBeenCalledOnce();
  });

  it("forces shutdown at the deadline when a resource does not close", async () => {
    const forceExit = vi.fn();
    const app = createApplication({
      database: { ping: async () => undefined, close: async () => undefined },
      resources: [{ close: async () => new Promise<void>(() => undefined) }],
      security,
      logger: false,
    });

    await expect(shutdownApplication(app, 10, forceExit)).resolves.toBe(false);
    expect(forceExit).toHaveBeenCalledWith(1);
  });
});
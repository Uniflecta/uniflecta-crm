import type { FastifyInstance } from "fastify";

export type HealthCheck = (signal: AbortSignal) => Promise<void>;

export function checkStartupDatabase(
  ping: () => Promise<void>,
  timeoutMs: number,
): Promise<boolean> {
  return runHealthChecks([() => ping()], timeoutMs);
}

/** Run required dependency probes concurrently under one bounded deadline. */
export async function runHealthChecks(
  checks: readonly HealthCheck[],
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, timeoutMs);
  });
  const probes = Promise.all(checks.map((check) =>
    Promise.resolve().then(() => check(controller.signal)),
  ))
    .then(() => true as const, () => false as const);

  try {
    return await Promise.race([probes, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

interface ShutdownState {
  readonly beginDrain: () => void;
  promise?: Promise<boolean>;
}

const shutdownStates = new WeakMap<FastifyInstance, ShutdownState>();

/** Register the synchronous drain switch used by shutdownApplication(). */
export function registerApplicationDrain(
  app: FastifyInstance,
  beginDrain: () => void,
): void {
  shutdownStates.set(app, { beginDrain });
}

/**
 * Stop new work, let Fastify drain active requests, and force-close sockets if
 * the application does not close before the configured hard deadline.
 */
export function shutdownApplication(
  app: FastifyInstance,
  timeoutMs: number,
  forceExit: (exitCode: number) => void = () => undefined,
): Promise<boolean> {
  const state = shutdownStates.get(app);
  if (!state) throw new Error("Application lifecycle is not registered.");
  if (state.promise) return state.promise;

  state.beginDrain();
  state.promise = new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      app.server.closeAllConnections?.();
      forceExit(1);
      resolve(false);
    }, timeoutMs);

    void app.close().then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        forceExit(1);
        resolve(false);
      },
    );
  });
  return state.promise;
}
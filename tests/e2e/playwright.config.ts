import { defineConfig } from "@playwright/test";

const webPort = Number(process.env.E2E_WEB_PORT ?? 3000);
const servicePort = Number(process.env.E2E_SERVICE_PORT ?? 3001);
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${webPort}`;
const useManagedServers = process.env.E2E_BASE_URL === undefined;

export default defineConfig({
  testDir: "./test",
  fullyParallel: true,
  // Journeys wait on Clerk dev-instance round trips, which regularly exceed the 30s default.
  timeout: 90_000,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? "line" : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "clerk-setup", testMatch: /clerk\.setup\.ts/ },
    { name: "chromium", dependencies: ["clerk-setup"], testIgnore: /clerk\.setup\.ts/ },
  ],
  webServer: useManagedServers
    ? [
        {
          command: "pnpm --filter @schemvia/service dev",
          url: `http://127.0.0.1:${servicePort}/health`,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          env: {
            ...process.env,
            CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY ?? "e2e-test-secret",
            DATABASE_URL:
              process.env.DATABASE_URL ??
              "postgresql://schemvia:schemvia@127.0.0.1:5432/schemvia",
            PADDLE_API_KEY: process.env.PADDLE_API_KEY ?? "e2e-paddle-api-key",
            PADDLE_PRICE_ID: process.env.PADDLE_PRICE_ID ?? "pri_pro_monthly",
            PADDLE_NOTIFICATION_WEBHOOK_SECRET:
              process.env.PADDLE_NOTIFICATION_WEBHOOK_SECRET ?? "e2e-webhook-secret",
            PORT: String(servicePort),
          },
        },
        {
          command: `pnpm --filter @schemvia/web exec next dev --port ${webPort}`,
          url: baseURL,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          env: {
            ...process.env,
            SERVICE_URL: `http://127.0.0.1:${servicePort}`,
          },
        },
      ]
    : undefined,
});
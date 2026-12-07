import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { BROWSER_SESSION_COOKIE } from "./oidc-browser-flow.js";
import { createBrowserAuthRoutes } from "./browser-auth-routes.js";
import { BROWSER_SESSION_ABSOLUTE_LIFETIME_SECONDS } from "./browser-session-store.js";

describe("browser authentication routes", () => {
  it("revokes only the presented session on same-origin logout and clears its secure cookie", async () => {
    const revoke = vi.fn(async () => undefined);
    const database = { transaction: vi.fn() };
    const app = Fastify();
    await app.register(createBrowserAuthRoutes({
      database: database as never,
      flow: { publicOrigin: "https://crm.example.test" } as never,
      sessions: { revoke } as never,
      tokenProtector: {} as never,
      transactionStore: {} as never,
      enabled: true,
      environment: "test",
    }));

    const sessionId = "A".repeat(43);
    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        origin: "https://crm.example.test",
        cookie: `${BROWSER_SESSION_COOKIE}=${sessionId}`,
      },
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/");
    expect(revoke).toHaveBeenCalledWith(sessionId, expect.any(String));
    expect(database.transaction).not.toHaveBeenCalled();
    expect(response.headers["set-cookie"]).toContainEqual(
      `${BROWSER_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`,
    );
    await app.close();
  });

  it("sets the approved 24-hour absolute browser-cookie lifetime", () => {
    expect(BROWSER_SESSION_ABSOLUTE_LIFETIME_SECONDS).toBe(24 * 60 * 60);
  });
});
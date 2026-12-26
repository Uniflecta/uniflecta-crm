import { parseServiceConfig } from "./config.js";
import { createDatabase } from "./persistence/database.js";
import { denyAllAuthorization } from "./security/authorization.js";
import { OidcBrowserFlow } from "./security/oidc-browser-flow.js";
import { createBrowserAuthRoutes } from "./security/browser-auth-routes.js";
import { OidcIdentityProvider } from "./security/oidc-identity-provider.js";
import {
  AesGcmTokenProtector,
  createBrowserSessionAuditAppendService,
  DatabaseBrowserSessionStore,
  DatabaseOidcLoginTransactionStore,
} from "./security/browser-session-store.js";
import {
  type IdentityProvider,
  type TenantMembershipResolver,
  DatabaseTenantMembershipResolver,
} from "./security/tenant-context.js";
import { createApplication } from "./server.js";
import { browserSessionIdentityProvider, browserSessionMembershipResolver } from "./security/browser-auth-routes.js";
import { checkStartupDatabase, shutdownApplication } from "./runtime-lifecycle.js";

// Non-production instances without configured OIDC remain fail-closed. The
// production config parser requires OIDC configuration, so these adapters
// cannot be selected by a production startup.
const unconfiguredIdentityProvider: IdentityProvider = {
  async authenticate() {
    return null;
  },
};

const unconfiguredMembershipResolver: TenantMembershipResolver = {
  async resolveMembership() {
    return null;
  },
};

export async function start(): Promise<void> {
  const config = parseServiceConfig(process.env);
  const database = createDatabase(config);
  const oidcBrowserFlow = config.oidc
    ? new OidcBrowserFlow({ config: config.oidc, environment: config.environment })
    : null;
  const tokenProtector = config.oidc
    ? new AesGcmTokenProtector(config.oidc.sessionEncryptionKey)
    : null;
  const browserSessions = tokenProtector
    ? new DatabaseBrowserSessionStore(database, tokenProtector, createBrowserSessionAuditAppendService())
    : null;
  const identityProvider: IdentityProvider = config.browserSignInEnabled && browserSessions
    ? browserSessionIdentityProvider({ sessions: browserSessions })
    : config.oidc
      ? new OidcIdentityProvider({
          issuer: config.oidc.issuer,
          audience: config.oidc.audience,
          jwksUri: config.oidc.jwksUri,
          environment: config.environment,
        })
      : unconfiguredIdentityProvider;
  const membershipResolver: TenantMembershipResolver = config.browserSignInEnabled && browserSessions
    ? browserSessionMembershipResolver({ sessions: browserSessions })
    : config.oidc
      ? new DatabaseTenantMembershipResolver(database)
      : unconfiguredMembershipResolver;
  const app = createApplication({
    database,
    healthCheckTimeoutMs: config.healthCheckTimeoutMs,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    trustedResolutionRequired: config.environment === "production",
    security: {
      identityProvider,
      membershipResolver,
      authorization: denyAllAuthorization,
      allowTestIdentityHeader: config.allowTestIdentityHeader,
      trustedProxyRanges: config.trustedProxyRanges,
    },
    ...(oidcBrowserFlow && tokenProtector && browserSessions ? {
      browserAuthRoutes: createBrowserAuthRoutes({
        database,
        flow: oidcBrowserFlow,
        sessions: browserSessions,
        tokenProtector,
        transactionStore: new DatabaseOidcLoginTransactionStore(database),
        enabled: config.browserSignInEnabled,
        environment: config.environment,
      }),
      browserSignInEnabled: config.browserSignInEnabled,
    } : {}),
  });

  try {
    const databaseReady = await checkStartupDatabase(
      database.ping,
      config.healthCheckTimeoutMs,
    );
    if (!databaseReady) {
      throw new Error("Required startup dependencies are unavailable.");
    }
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await shutdownApplication(
      app,
      config.shutdownTimeoutMs,
      (exitCode) => process.exit(exitCode),
    );
    throw error;
  }

  const handleShutdown = () => {
    process.off("SIGTERM", handleShutdown);
    process.off("SIGINT", handleShutdown);
    void shutdownApplication(
      app,
      config.shutdownTimeoutMs,
      (exitCode) => process.exit(exitCode),
    ).then((closed) => {
      if (closed) process.exitCode = 0;
      else process.exitCode = 1;
    });
  };
  process.on("SIGTERM", handleShutdown);
  process.on("SIGINT", handleShutdown);
}

if (process.argv[1]?.endsWith("/src/index.ts") || process.argv[1]?.endsWith("/dist/index.js")) {
  start().catch(() => {
    // Avoid logging the configuration or driver error, which may contain URLs.
    console.error("Service startup failed. Check service configuration and database availability.");
    process.exitCode = 1;
  });
}

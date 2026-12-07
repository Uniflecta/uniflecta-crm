import { parseServiceConfig } from "./config.js";
import { createDatabase } from "./persistence/database.js";
import { denyAllAuthorization } from "./security/authorization.js";
import { OidcBrowserFlow } from "./security/oidc-browser-flow.js";
import { createBrowserAuthRoutes } from "./security/browser-auth-routes.js";
import {
  AesGcmTokenProtector,
  createInteractiveLoginAuditAppendService,
  DatabaseBrowserSessionStore,
  DatabaseOidcLoginTransactionStore,
} from "./security/browser-session-store.js";
import {
  type IdentityProvider,
  type TenantMembershipResolver,
} from "./security/tenant-context.js";
import { createApplication } from "./server.js";
import { browserSessionIdentityProvider, browserSessionMembershipResolver } from "./security/browser-auth-routes.js";

// Deliberately fail closed until a verified identity provider and tenant
// membership adapter are supplied by the M09 implementation.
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
    ? new DatabaseBrowserSessionStore(database, tokenProtector, createInteractiveLoginAuditAppendService())
    : null;
  const identityProvider: IdentityProvider = config.browserSignInEnabled && browserSessions
    ? browserSessionIdentityProvider({ sessions: browserSessions })
    : unconfiguredIdentityProvider;
  const membershipResolver: TenantMembershipResolver = config.browserSignInEnabled && browserSessions
    ? browserSessionMembershipResolver({ sessions: browserSessions })
    : unconfiguredMembershipResolver;
  const app = createApplication({
    database,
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
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await app.close();
    throw error;
  }
}

if (process.argv[1]?.endsWith("/src/index.ts") || process.argv[1]?.endsWith("/dist/index.js")) {
  start().catch(() => {
    // Avoid logging the configuration or driver error, which may contain URLs.
    console.error("Service startup failed. Check service configuration and database availability.");
    process.exitCode = 1;
  });
}

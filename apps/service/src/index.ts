import { parseServiceConfig } from "./config.js";
import { createDatabase } from "./persistence/database.js";
import { denyAllAuthorization } from "./security/authorization.js";
import type {
  IdentityProvider,
  TenantMembershipResolver,
} from "./security/tenant-context.js";
import { createApplication } from "./server.js";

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
  const app = createApplication({
    database,
    security: {
      identityProvider: unconfiguredIdentityProvider,
      membershipResolver: unconfiguredMembershipResolver,
      authorization: denyAllAuthorization,
      allowTestIdentityHeader: config.allowTestIdentityHeader,
      trustedProxyRanges: config.trustedProxyRanges,
    },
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

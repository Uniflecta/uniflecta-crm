import { describe, expect, it, vi } from "vitest";
import type { ActorContext } from "../../security/tenant-context.js";
import {
  ConfigurationResolutionError,
  TENANT_CONFIGURATION_CONTRACT_VERSION,
  createTenantConfigurationConsumer,
  type ConfigurationIdentity,
  type PublishedConfiguration,
  type PublishedConfigurationSource,
} from "./consumer-contract.js";

const tenantA = "10000000-0000-4000-8000-000000000001";
const tenantB = "20000000-0000-4000-8000-000000000002";
const identity: ConfigurationIdentity = {
  namespace: "crm.locale",
  key: "default-timezone",
};
const actor: ActorContext = {
  contractVersion: "m09.v1",
  issuer: "https://identity.example.test",
  subjectId: "verified-subject",
  actorId: "30000000-0000-4000-8000-000000000003",
  tenantId: tenantA,
  membershipId: "40000000-0000-4000-8000-000000000004",
};

interface TimezoneValue {
  readonly timezone: string;
}

function configuration(
  overrides: Partial<PublishedConfiguration<unknown>> = {},
): PublishedConfiguration<unknown> {
  return {
    contractVersion: TENANT_CONFIGURATION_CONTRACT_VERSION,
    kind: "shared_setting",
    identity,
    revisionId: "revision-1",
    schemaVersion: "timezone.v1",
    compatibilityVersion: "1",
    ownerModule: "M18",
    sourceRevision: "settings-12",
    releaseId: "release-1",
    tenantId: tenantA,
    resolutionOrigin: "owner_default",
    value: { timezone: "UTC" },
    ...overrides,
  };
}

function consumer(source: PublishedConfigurationSource) {
  return createTenantConfigurationConsumer({
    authorizer: { requireRead: async () => undefined },
    source,
  });
}

const valueContract = {
  schemaVersion: "timezone.v1",
  maxEncodedBytes: 128,
  decode(value: unknown): TimezoneValue {
    if (
      typeof value !== "object" ||
      value === null ||
      !("timezone" in value) ||
      typeof value.timezone !== "string"
    ) {
      throw new Error("invalid value");
    }
    return { timezone: value.timezone };
  },
};

describe("M18 tenant configuration consumer contract v1", () => {
  it("resolves the selected tenant's owner default with typed bounded output", async () => {
    const resolvePublished = vi.fn(async (input: Parameters<PublishedConfigurationSource["resolvePublished"]>[0]) => {
      expect(input).toEqual({
        tenantId: tenantA,
        identity,
        selection: { kind: "default" },
      });
      return configuration();
    });

    await expect(
      consumer({ resolvePublished }).resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "default" },
        valueContract,
      }),
    ).resolves.toMatchObject({
      contractVersion: TENANT_CONFIGURATION_CONTRACT_VERSION,
      tenantId: tenantA,
      revisionId: "revision-1",
      resolutionOrigin: "owner_default",
      value: { timezone: "UTC" },
    });
    expect(resolvePublished).toHaveBeenCalledTimes(1);
  });

  it("fails safely for an unknown or mismatched pinned revision", async () => {
    const unknownConsumer = consumer({ resolvePublished: async () => null });
    await expect(
      unknownConsumer.resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "revision", revisionId: "missing" },
        valueContract,
      }),
    ).rejects.toMatchObject({ code: "not_available" });

    const mismatchedConsumer = consumer({
      resolvePublished: async () => configuration({ revisionId: "other" }),
    });
    await expect(
      mismatchedConsumer.resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "revision", revisionId: "missing" },
        valueContract,
      }),
    ).rejects.toMatchObject({ code: "incompatible" });
  });

  it("does not resolve another tenant's configuration or disclose its existence", async () => {
    const resolvePublished = vi.fn(async () => configuration({ tenantId: tenantB }));
    const result = await consumer({ resolvePublished })
      .resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "default" },
        valueContract,
      })
      .catch((error: unknown) => error);

    expect(result).toBeInstanceOf(ConfigurationResolutionError);
    expect(result).toMatchObject({ code: "not_available" });
    expect((result as Error).message).not.toContain(tenantB);
    expect(resolvePublished).toHaveBeenCalledWith({
      tenantId: tenantA,
      identity,
      selection: { kind: "default" },
    });
  });

  it("authorizes before lookup and never makes drafts available to consumers", async () => {
    const resolvePublished = vi.fn(async () => configuration());
    const deniedConsumer = createTenantConfigurationConsumer({
      authorizer: { requireRead: async () => { throw new Error("denied"); } },
      source: { resolvePublished },
    });

    await expect(
      deniedConsumer.resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "default" },
        valueContract,
      }),
    ).rejects.toMatchObject({ code: "not_available" });
    expect(resolvePublished).not.toHaveBeenCalled();
  });

  it("rejects incompatible schema versions and oversized or invalid owner values", async () => {
    const schemaMismatch = consumer({
      resolvePublished: async () => configuration({ schemaVersion: "timezone.v2" }),
    });
    await expect(
      schemaMismatch.resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "default" },
        valueContract,
      }),
    ).rejects.toMatchObject({ code: "incompatible" });

    const oversizedContract = { ...valueContract, maxEncodedBytes: 2 };
    await expect(
      consumer({ resolvePublished: async () => configuration() }).resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "default" },
        valueContract: oversizedContract,
      }),
    ).rejects.toMatchObject({ code: "invalid_value" });

    await expect(
      consumer({ resolvePublished: async () => configuration({ value: { timezone: 42 } }) }).resolve({
        actor,
        identity,
        kind: "shared_setting",
        selection: { kind: "default" },
        valueContract,
      }),
    ).rejects.toMatchObject({ code: "invalid_value" });
  });
});

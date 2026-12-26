import { describe, expect, it, vi } from "vitest";
import {
  AuthorizationDeniedError,
  requireAuthorization,
} from "../security/authorization.js";
import type { ActorContext } from "../security/tenant-context.js";
import {
  evaluateFeatureAvailability,
  type FeatureGateSources,
} from "./feature-flags.js";

const flag = "contacts.bulk-import";
const tenantA = "10000000-0000-4000-8000-000000000001";
const registeredFlags = new Set([flag]);

function sources(overrides: Partial<FeatureGateSources> = {}): FeatureGateSources {
  return {
    getReleaseGate: async () => "enabled",
    getKillSwitch: async () => "inactive",
    getTenantAvailability: async () => "enabled",
    ...overrides,
  };
}

describe("evaluateFeatureAvailability", () => {
  it("requires release, inactive kill switch, and tenant availability", async () => {
    await expect(
      evaluateFeatureAvailability(flag, tenantA, registeredFlags, sources()),
    ).resolves.toEqual({ enabled: true, reason: "enabled" });

    await expect(
      evaluateFeatureAvailability(
        flag,
        tenantA,
        registeredFlags,
        sources({ getReleaseGate: async () => "disabled" }),
      ),
    ).resolves.toEqual({ enabled: false, reason: "release_gate_disabled" });

    await expect(
      evaluateFeatureAvailability(
        flag,
        tenantA,
        registeredFlags,
        sources({ getKillSwitch: async () => "active" }),
      ),
    ).resolves.toEqual({ enabled: false, reason: "kill_switch_active" });

    await expect(
      evaluateFeatureAvailability(
        flag,
        tenantA,
        registeredFlags,
        sources({ getTenantAvailability: async () => "disabled" }),
      ),
    ).resolves.toEqual({ enabled: false, reason: "tenant_unavailable" });
  });

  it("fails closed for unknown flags, invalid values, and missing tenant context", async () => {
    const source = sources({
      getReleaseGate: vi.fn(async () => "enabled"),
    });
    await expect(
      evaluateFeatureAvailability("new.unregistered", tenantA, registeredFlags, source),
    ).resolves.toEqual({ enabled: false, reason: "unknown_flag" });
    await expect(
      evaluateFeatureAvailability(" ", tenantA, registeredFlags, source),
    ).resolves.toEqual({ enabled: false, reason: "unknown_flag" });
    await expect(
      evaluateFeatureAvailability(flag, "", registeredFlags, source),
    ).resolves.toEqual({ enabled: false, reason: "source_unavailable" });
    expect(source.getReleaseGate).not.toHaveBeenCalled();

    await expect(
      evaluateFeatureAvailability(
        flag,
        tenantA,
        registeredFlags,
        sources({ getReleaseGate: async () => true }),
      ),
    ).resolves.toEqual({ enabled: false, reason: "invalid_source_value" });
  });

  it.each([
    ["release", sources({ getReleaseGate: async () => "unavailable" })],
    ["stale release", sources({ getReleaseGate: async () => "stale" })],
    ["kill switch", sources({ getKillSwitch: async () => "unavailable" })],
    ["tenant publication", sources({ getTenantAvailability: async () => "stale" })],
    ["release source exception", sources({ getReleaseGate: async () => { throw new Error("secret"); } })],
    ["kill source exception", sources({ getKillSwitch: async () => { throw new Error("secret"); } })],
    ["tenant source exception", sources({ getTenantAvailability: async () => { throw new Error("secret"); } })],
  ])("fails closed when %s is unavailable", async (_label, source) => {
    await expect(
      evaluateFeatureAvailability(flag, tenantA, registeredFlags, source),
    ).resolves.toMatchObject({ enabled: false });
  });

  it.each([
    ["missing", "tenant_availability_missing"],
    ["expired", "tenant_availability_expired"],
  ] as const)("fails closed for %s tenant availability", async (state, reason) => {
    await expect(
      evaluateFeatureAvailability(
        flag,
        tenantA,
        registeredFlags,
        sources({ getTenantAvailability: async () => state }),
      ),
    ).resolves.toEqual({ enabled: false, reason });
  });

  it("uses only the verified tenant passed by the caller and does not cache", async () => {
    const getTenantAvailability = vi.fn(async (_flag: string, tenantId: string) =>
      tenantId === tenantA ? "enabled" : "disabled",
    );
    const source = sources({ getTenantAvailability });

    await expect(
      evaluateFeatureAvailability(flag, tenantA, registeredFlags, source),
    ).resolves.toMatchObject({ enabled: true });
    await expect(
      evaluateFeatureAvailability(
        flag,
        "20000000-0000-4000-8000-000000000002",
        registeredFlags,
        source,
      ),
    ).resolves.toEqual({ enabled: false, reason: "tenant_unavailable" });
    expect(getTenantAvailability).toHaveBeenNthCalledWith(1, flag, tenantA);
    expect(getTenantAvailability).toHaveBeenCalledTimes(2);
  });

  it("does not replace authorization when availability is enabled", async () => {
    const availability = await evaluateFeatureAvailability(
      flag,
      tenantA,
      registeredFlags,
      sources(),
    );
    const actor: ActorContext = {
      contractVersion: "m09.v1",
      issuer: "https://identity.example.test",
      subjectId: "verified-subject",
      actorId: "20000000-0000-4000-8000-000000000002",
      tenantId: tenantA,
      membershipId: "30000000-0000-4000-8000-000000000003",
    };

    expect(availability.enabled).toBe(true);
    await expect(
      requireAuthorization(actor, { isAllowed: async () => false }, "contacts:read"),
    ).rejects.toBeInstanceOf(AuthorizationDeniedError);
  });
});

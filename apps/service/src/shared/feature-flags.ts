export type FeatureGateState = "enabled" | "disabled" | "unavailable" | "stale";
export type TenantAvailabilityState = FeatureGateState | "missing" | "expired";
export type FeatureKillSwitchState = "active" | "inactive" | "unavailable" | "stale";

export interface FeatureGateSources {
  getReleaseGate(flag: string): Promise<unknown>;
  getKillSwitch(flag: string): Promise<unknown>;
  getTenantAvailability(flag: string, verifiedTenantId: string): Promise<unknown>;
}

export type FeatureAvailabilityReason =
  | "enabled"
  | "unknown_flag"
  | "release_gate_disabled"
  | "kill_switch_active"
  | "tenant_unavailable"
  | "tenant_availability_missing"
  | "tenant_availability_expired"
  | "source_unavailable"
  | "invalid_source_value";

export interface FeatureAvailability {
  readonly enabled: boolean;
  readonly reason: FeatureAvailabilityReason;
}

/**
 * Evaluate a registered feature as an availability gate, never as permission.
 * `verifiedTenantId` must come from the server's verified actor context, not a
 * request header/body or browser-provided flag state. No source result is cached.
 */
export async function evaluateFeatureAvailability(
  flag: unknown,
  verifiedTenantId: string,
  registeredFlags: ReadonlySet<string>,
  sources: FeatureGateSources,
): Promise<FeatureAvailability> {
  if (
    typeof flag !== "string" ||
    flag.trim() !== flag ||
    flag.length === 0 ||
    !registeredFlags.has(flag)
  ) {
    return { enabled: false, reason: "unknown_flag" };
  }
  if (verifiedTenantId.length === 0) {
    return { enabled: false, reason: "source_unavailable" };
  }

  let releaseGate: unknown;
  try {
    releaseGate = await sources.getReleaseGate(flag);
  } catch {
    return { enabled: false, reason: "source_unavailable" };
  }
  if (releaseGate === "disabled") {
    return { enabled: false, reason: "release_gate_disabled" };
  }
  if (releaseGate !== "enabled") {
    return {
      enabled: false,
      reason: isGateState(releaseGate)
        ? "source_unavailable"
        : "invalid_source_value",
    };
  }

  let killSwitch: unknown;
  try {
    killSwitch = await sources.getKillSwitch(flag);
  } catch {
    return { enabled: false, reason: "source_unavailable" };
  }
  if (killSwitch === "active") {
    return { enabled: false, reason: "kill_switch_active" };
  }
  if (killSwitch !== "inactive") {
    return {
      enabled: false,
      reason: isKillSwitchState(killSwitch)
        ? "source_unavailable"
        : "invalid_source_value",
    };
  }

  let tenantAvailability: unknown;
  try {
    tenantAvailability = await sources.getTenantAvailability(
      flag,
      verifiedTenantId,
    );
  } catch {
    return { enabled: false, reason: "source_unavailable" };
  }
  if (tenantAvailability === "missing") {
    return { enabled: false, reason: "tenant_availability_missing" };
  }
  if (tenantAvailability === "expired") {
    return { enabled: false, reason: "tenant_availability_expired" };
  }
  if (tenantAvailability === "disabled") {
    return { enabled: false, reason: "tenant_unavailable" };
  }
  if (tenantAvailability !== "enabled") {
    return {
      enabled: false,
      reason: isTenantAvailabilityState(tenantAvailability)
        ? "source_unavailable"
        : "invalid_source_value",
    };
  }

  return { enabled: true, reason: "enabled" };
}

function isGateState(value: unknown): value is FeatureGateState {
  return (
    value === "enabled" ||
    value === "disabled" ||
    value === "unavailable" ||
    value === "stale"
  );
}

function isTenantAvailabilityState(value: unknown): value is TenantAvailabilityState {
  return (
    isGateState(value) ||
    value === "missing" ||
    value === "expired"
  );
}

function isKillSwitchState(value: unknown): value is FeatureKillSwitchState {
  return (
    value === "active" ||
    value === "inactive" ||
    value === "unavailable" ||
    value === "stale"
  );
}

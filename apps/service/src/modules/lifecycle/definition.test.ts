import { describe, expect, it } from "vitest";
import {
  M06_LIFECYCLE_DEFINITION_SCHEMA_VERSION,
  M06LifecycleDefinitionSchema,
  compareM06DisplayOrder,
  resolveM06LocalizedText,
  validateM06LifecycleDefinition,
} from "./definition.js";
import { Value } from "typebox/value";

const baseDefinition = {
  schemaVersion: M06_LIFECYCLE_DEFINITION_SCHEMA_VERSION,
  definitionId: "sales.lead",
  objectId: "crm.lead",
  dimensionId: "sales",
  defaultLocale: "en",
  states: [
    { id: "new", kind: "initial", label: { en: "New" }, order: 0 },
    { id: "qualified", kind: "intermediate", label: { en: "Qualified", fr: "Qualifié" }, order: 1 },
    { id: "won", kind: "terminal", label: { en: "Won" }, order: 2 },
    { id: "cancelled", kind: "terminal", label: { en: "Cancelled" }, order: 3 },
    { id: "archived", kind: "archived", label: { en: "Archived" }, order: 4 },
  ],
  transitions: [
    {
      id: "qualify", fromStateId: "new", destinationStateIds: ["qualified"],
      label: { en: "Qualify" }, command: { en: "Move to qualified" },
      reason: { required: false, prompt: { en: "Reason (optional)" } },
      description: { en: "Qualify this lead." }, order: 10,
      initiatingActors: { kind: "any_authorized_initiator" },
      reopens: false, cancels: false, archives: false, restores: false,
    },
    {
      id: "close", fromStateId: "qualified", destinationStateIds: ["won", "cancelled"],
      label: { en: "Close" }, order: 20,
      initiatingActors: { kind: "actor_allowlist", actorReferences: ["principal:sales-manager"] },
      reopens: false, cancels: false, archives: false, restores: false,
    },
    {
      id: "reopen", fromStateId: "won", destinationStateIds: ["qualified"],
      label: { en: "Reopen" }, order: 30,
      initiatingActors: { kind: "any_authorized_initiator" },
      reopens: true, cancels: false, archives: false, restores: false,
    },
    {
      id: "cancel", fromStateId: "qualified", destinationStateIds: ["cancelled"],
      label: { en: "Cancel" }, order: 40,
      initiatingActors: { kind: "any_authorized_initiator" },
      reopens: false, cancels: true, archives: false, restores: false,
    },
    {
      id: "archive", fromStateId: "qualified", destinationStateIds: ["archived"],
      label: { en: "Archive" }, order: 50,
      initiatingActors: { kind: "any_authorized_initiator" },
      reopens: false, cancels: false, archives: true, restores: false,
    },
    {
      id: "restore", fromStateId: "archived", destinationStateIds: ["qualified"],
      label: { en: "Restore" }, order: 60,
      initiatingActors: { kind: "any_authorized_initiator" },
      reopens: false, cancels: false, archives: false, restores: true,
    },
  ],
} as const;

describe("M06-03 lifecycle definition semantics", () => {
  it("accepts typed definition content with stable identifiers and explicit lifecycle flags", () => {
    expect(Value.Check(M06LifecycleDefinitionSchema, baseDefinition)).toBe(true);
    expect(validateM06LifecycleDefinition(baseDefinition)).toEqual({ valid: true, issues: [] });
  });

  it("requires exactly one initial state and unique IDs within each identity kind", () => {
    const noInitial = {
      ...baseDefinition,
      states: baseDefinition.states.map((state) => state.kind === "initial" ? { ...state, kind: "intermediate" } : state),
    };
    expect(validateM06LifecycleDefinition(noInitial).issues.map(({ code }) => code)).toContain("M06_INITIAL_STATE_CARDINALITY");

    const duplicateState = { ...baseDefinition, states: [...baseDefinition.states, baseDefinition.states[0]] };
    expect(validateM06LifecycleDefinition(duplicateState).issues.map(({ code }) => code)).toContain("M06_STATE_ID_DUPLICATE");

    const duplicateTransition = {
      ...baseDefinition,
      transitions: [...baseDefinition.transitions, baseDefinition.transitions[0]],
    };
    expect(validateM06LifecycleDefinition(duplicateTransition).issues.map(({ code }) => code)).toContain("M06_TRANSITION_ID_DUPLICATE");
  });

  it("rejects unknown endpoints, missing default-localized labels, and noncanonical locale tags", () => {
    const invalid = {
      ...baseDefinition,
      defaultLocale: "en-us",
      states: baseDefinition.states.map((state) => state.id === "new" ? { ...state, label: { fr: "Nouveau" } } : state),
      transitions: baseDefinition.transitions.map((transition) => transition.id === "qualify"
        ? { ...transition, fromStateId: "missing", label: { en: "Qualify", "en-us": "Qualify" } }
        : transition),
    };
    const codes = validateM06LifecycleDefinition(invalid).issues.map(({ code }) => code);
    expect(codes).toContain("M06_LOCALIZED_DEFAULT_REQUIRED");
    expect(codes).toContain("M06_LOCALE_TAG_NOT_CANONICAL");
    expect(codes).toContain("M06_DEFAULT_LOCALE_NOT_CANONICAL");
    expect(codes).toContain("M06_TRANSITION_SOURCE_UNKNOWN");
  });

  it("requires explicit terminal reopening and archive/restore endpoints", () => {
    const invalid = {
      ...baseDefinition,
      transitions: baseDefinition.transitions.map((transition) => {
        if (transition.id === "reopen") return { ...transition, reopens: false };
        if (transition.id === "archive") return { ...transition, archives: false };
        if (transition.id === "restore") return { ...transition, restores: false };
        return transition;
      }),
    };
    const codes = validateM06LifecycleDefinition(invalid).issues.map(({ code }) => code);
    expect(codes).toContain("M06_TERMINAL_EXIT_REQUIRES_REOPEN");
    expect(codes).toContain("M06_ARCHIVE_DESTINATION_REQUIRES_ARCHIVE_TRANSITION");
    expect(codes).toContain("M06_ARCHIVED_STATE_REQUIRES_RESTORE");
  });

  it("allows terminal archival without classifying it as a reopen", () => {
    const definition = {
      ...baseDefinition,
      transitions: [...baseDefinition.transitions, {
        id: "archive-won", fromStateId: "won", destinationStateIds: ["archived"],
        label: { en: "Archive" }, order: 70,
        initiatingActors: { kind: "any_authorized_initiator" },
        reopens: false, cancels: false, archives: true, restores: false,
      }],
    };
    expect(validateM06LifecycleDefinition(definition)).toEqual({ valid: true, issues: [] });
  });

  it("resolves localized labels through requested parents and the required default", () => {
    const labels = { en: "Default", fr: "Français", "fr-CA": "Québécois" };
    expect(resolveM06LocalizedText(labels, "fr-CA", "en")).toBe("Québécois");
    expect(resolveM06LocalizedText(labels, "fr-CA-u-nu-latn", "en")).toBe("Québécois");
    expect(resolveM06LocalizedText(labels, "de-DE", "en")).toBe("Default");
  });

  it("uses stable IDs as the deterministic display-order tie-breaker", () => {
    expect([
      { id: "zeta", order: 4 },
      { id: "beta", order: 4 },
      { id: "alpha", order: 1 },
    ].sort(compareM06DisplayOrder)).toEqual([
      { id: "alpha", order: 1 },
      { id: "beta", order: 4 },
      { id: "zeta", order: 4 },
    ]);
  });

  it("rejects unknown fields so unsupported semantics cannot be silently accepted", () => {
    expect(validateM06LifecycleDefinition({ ...baseDefinition, executableGuard: "arbitrary code" }).issues).toEqual([
      { code: "M06_DEFINITION_SHAPE_INVALID", severity: "error" },
    ]);
    expect(validateM06LifecycleDefinition({ ...baseDefinition, revision: "latest" }).valid).toBe(false);
  });

  it("rejects accessor-backed input and bounds structural diagnostics", () => {
    const accessorInput = Object.defineProperty({ ...baseDefinition }, "extra", {
      enumerable: true,
      get: () => "unsafe",
    });
    expect(validateM06LifecycleDefinition(accessorInput).valid).toBe(false);

    const repeatedInvalidEndpoints = Array.from({ length: 270 }, (_, index) => ({
      id: `invalid-${index}`,
      fromStateId: "missing",
      destinationStateIds: ["qualified"],
      label: { en: "Invalid" },
      order: index,
      initiatingActors: { kind: "any_authorized_initiator" },
      reopens: false,
      cancels: false,
      archives: false,
      restores: false,
    }));
    const result = validateM06LifecycleDefinition({ ...baseDefinition, transitions: repeatedInvalidEndpoints });
    expect(result.issues).toHaveLength(256);
    expect(result.issues.at(-1)?.code).toBe("M06_VALIDATION_ISSUES_TRUNCATED");
  });
});

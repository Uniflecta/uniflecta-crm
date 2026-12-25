import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import {
  isM06BoundedJsonValue,
  M06ValidationIssueSchema,
  type M06DefinitionValidationResult,
  type M06ValidationIssue,
} from "./contracts.js";

export const M06_LIFECYCLE_DEFINITION_SCHEMA_VERSION = "m06.lifecycle-definition.v1" as const;

const noAdditionalProperties = { additionalProperties: false } as const;
const identifier = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]*$",
});
const localeTag = Type.String({
  minLength: 2,
  maxLength: 64,
  pattern: "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$",
});
const localizedText = Type.Record(localeTag, Type.String({ minLength: 1, maxLength: 2_000 }), {
  minProperties: 1,
  maxProperties: 32,
});
const localizedLabel = Type.Record(localeTag, Type.String({ minLength: 1, maxLength: 160 }), {
  minProperties: 1,
  maxProperties: 32,
});
const displayOrder = Type.Integer({ minimum: 0, maximum: 100_000 });

export const M06LocalizedTextSchema = localizedText;
export type M06LocalizedText = Static<typeof M06LocalizedTextSchema>;
export const M06LocalizedLabelSchema = localizedLabel;
export type M06LocalizedLabel = Static<typeof M06LocalizedLabelSchema>;

export const M06LifecycleStateKindSchema = Type.Union([
  Type.Literal("initial"),
  Type.Literal("intermediate"),
  Type.Literal("terminal"),
  Type.Literal("archived"),
]);
export type M06LifecycleStateKind = Static<typeof M06LifecycleStateKindSchema>;

export const M06LifecycleStateSchema = Type.Object({
  id: identifier,
  kind: M06LifecycleStateKindSchema,
  label: localizedLabel,
  order: displayOrder,
}, noAdditionalProperties);
export type M06LifecycleState = Static<typeof M06LifecycleStateSchema>;

export const M06InitiatingActorRestrictionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("any_authorized_initiator") }, noAdditionalProperties),
  Type.Object({
    kind: Type.Literal("actor_allowlist"),
    actorReferences: Type.Array(identifier, { minItems: 1, maxItems: 100, uniqueItems: true }),
  }, noAdditionalProperties),
]);
export type M06InitiatingActorRestriction = Static<typeof M06InitiatingActorRestrictionSchema>;

export const M06TransitionReasonSchema = Type.Object({
  required: Type.Boolean(),
  prompt: Type.Optional(localizedLabel),
}, noAdditionalProperties);
export type M06TransitionReason = Static<typeof M06TransitionReasonSchema>;

export const M06LifecycleTransitionSchema = Type.Object({
  id: identifier,
  fromStateId: identifier,
  destinationStateIds: Type.Array(identifier, { minItems: 1, maxItems: 32, uniqueItems: true }),
  label: localizedLabel,
  command: Type.Optional(localizedLabel),
  reason: Type.Optional(M06TransitionReasonSchema),
  description: Type.Optional(localizedText),
  order: displayOrder,
  initiatingActors: M06InitiatingActorRestrictionSchema,
  reopens: Type.Boolean(),
  cancels: Type.Boolean(),
  archives: Type.Boolean(),
  restores: Type.Boolean(),
}, noAdditionalProperties);
export type M06LifecycleTransition = Static<typeof M06LifecycleTransitionSchema>;

/**
 * One lifecycle definition governs exactly one state dimension. Multiple dimensions
 * are separate definitions bound by the M04 record contract; M06-13 owns their
 * cross-dimension constraints and atomic coordination.
 */
export const M06LifecycleDefinitionSchema = Type.Object({
  schemaVersion: Type.Literal(M06_LIFECYCLE_DEFINITION_SCHEMA_VERSION),
  definitionId: identifier,
  objectId: identifier,
  dimensionId: identifier,
  defaultLocale: localeTag,
  states: Type.Array(M06LifecycleStateSchema, { minItems: 1, maxItems: 100 }),
  transitions: Type.Array(M06LifecycleTransitionSchema, { maxItems: 500 }),
}, noAdditionalProperties);
export type M06LifecycleDefinition = Static<typeof M06LifecycleDefinitionSchema>;

export const M06LifecycleDefinitionValidationIssueSchema = M06ValidationIssueSchema;
export type M06LifecycleDefinitionValidationIssue = M06ValidationIssue;
export type M06LifecycleDefinitionValidationResult = M06DefinitionValidationResult;

export interface M06OrderedIdentity {
  readonly id: string;
  readonly order: number;
}

/** Stable presentation order; IDs are compared by code unit when order ties. */
export function compareM06DisplayOrder(left: M06OrderedIdentity, right: M06OrderedIdentity): number {
  return left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/** Validate untrusted lifecycle content without echoing rejected values. */
export function validateM06LifecycleDefinition(input: unknown): M06DefinitionValidationResult {
  if (!isM06BoundedJsonValue(input) || !Value.Check(M06LifecycleDefinitionSchema, input)) {
    return { valid: false, issues: [{ code: "M06_DEFINITION_SHAPE_INVALID", severity: "error" }] };
  }

  const definition = input as M06LifecycleDefinition;
  const issues: M06ValidationIssue[] = [];
  let issuesTruncated = false;
  const addIssue = (code: string, ...path: string[]): void => {
    if (issues.length >= 255) {
      issuesTruncated = true;
      return;
    }
    issues.push({ code, severity: "error", ...(path.length > 0 ? { path } : {}) });
  };
  const stateById = new Map<string, M06LifecycleState>();
  const transitionIds = new Set<string>();
  let initialCount = 0;

  if (canonicalLocale(definition.defaultLocale) !== definition.defaultLocale) {
    addIssue("M06_DEFAULT_LOCALE_NOT_CANONICAL", "defaultLocale");
  }

  for (const state of definition.states) {
    if (stateById.has(state.id)) addIssue("M06_STATE_ID_DUPLICATE", "states", state.id);
    else stateById.set(state.id, state);
    if (state.kind === "initial") initialCount += 1;
    validateLocalizedFields(state.label, definition.defaultLocale, addIssue, "states", state.id, "label");
  }
  if (initialCount !== 1) addIssue("M06_INITIAL_STATE_CARDINALITY", "states");

  for (const transition of definition.transitions) {
    if (transitionIds.has(transition.id)) addIssue("M06_TRANSITION_ID_DUPLICATE", "transitions", transition.id);
    transitionIds.add(transition.id);
    validateLocalizedFields(transition.label, definition.defaultLocale, addIssue, "transitions", transition.id, "label");
    if (transition.command) validateLocalizedFields(transition.command, definition.defaultLocale, addIssue, "transitions", transition.id, "command");
    if (transition.description) validateLocalizedFields(transition.description, definition.defaultLocale, addIssue, "transitions", transition.id, "description");
    if (transition.reason?.prompt) validateLocalizedFields(transition.reason.prompt, definition.defaultLocale, addIssue, "transitions", transition.id, "reason", "prompt");

    const source = stateById.get(transition.fromStateId);
    if (!source) {
      addIssue("M06_TRANSITION_SOURCE_UNKNOWN", "transitions", transition.id, "fromStateId");
      continue;
    }
    const destinations = transition.destinationStateIds.map((stateId) => stateById.get(stateId));
    for (const [index, destination] of destinations.entries()) {
      if (!destination) addIssue("M06_TRANSITION_DESTINATION_UNKNOWN", "transitions", transition.id, "destinationStateIds", String(index));
    }
    const knownDestinations = destinations.filter((state): state is M06LifecycleState => state !== undefined);

    if (source.kind === "archived" && !transition.restores) {
      addIssue("M06_ARCHIVED_STATE_REQUIRES_RESTORE", "transitions", transition.id);
    }
    if (source.kind !== "archived" && transition.restores) {
      addIssue("M06_RESTORE_SOURCE_MUST_BE_ARCHIVED", "transitions", transition.id);
    }
    if (transition.restores && knownDestinations.some(({ kind }) => kind === "archived")) {
      addIssue("M06_RESTORE_DESTINATION_MUST_BE_ACTIVE", "transitions", transition.id);
    }
    if (knownDestinations.some(({ kind }) => kind === "archived") && !transition.archives) {
      addIssue("M06_ARCHIVE_DESTINATION_REQUIRES_ARCHIVE_TRANSITION", "transitions", transition.id);
    }
    if (transition.archives && (source.kind === "archived" || knownDestinations.length !== destinations.length || knownDestinations.some(({ kind }) => kind !== "archived"))) {
      addIssue("M06_ARCHIVE_DESTINATIONS_MUST_BE_ARCHIVED", "transitions", transition.id);
    }
    if (source.kind === "terminal" && !transition.reopens && !transition.archives) {
      addIssue("M06_TERMINAL_EXIT_REQUIRES_REOPEN", "transitions", transition.id);
    }
    if (transition.reopens && (source.kind !== "terminal" || knownDestinations.some(({ kind }) => kind === "terminal" || kind === "archived"))) {
      addIssue("M06_REOPEN_MUST_LEAVE_TERMINAL", "transitions", transition.id);
    }
    if (transition.cancels && (source.kind === "terminal" || source.kind === "archived" ||
      knownDestinations.length !== destinations.length || knownDestinations.some(({ kind }) => kind !== "terminal"))) {
      addIssue("M06_CANCEL_DESTINATIONS_MUST_BE_TERMINAL", "transitions", transition.id);
    }
    if ((transition.cancels && (transition.reopens || transition.archives || transition.restores)) ||
      (transition.archives && (transition.reopens || transition.cancels || transition.restores)) ||
      (transition.restores && (transition.reopens || transition.cancels || transition.archives))) {
      addIssue("M06_TRANSITION_LIFECYCLE_FLAGS_CONFLICT", "transitions", transition.id);
    }
  }

  if (issuesTruncated) issues.push({ code: "M06_VALIDATION_ISSUES_TRUNCATED", severity: "error" });
  return { valid: issues.length === 0, issues };
}

/** Resolve labels deterministically: exact locale, progressively less-specific tags, then default. */
export function resolveM06LocalizedText(
  text: M06LocalizedText,
  requestedLocale: string,
  defaultLocale: string,
): string {
  const requested = canonicalLocale(requestedLocale);
  const fallback = canonicalLocale(defaultLocale);
  if (!requested || !fallback) return text[fallback ?? defaultLocale] ?? text[defaultLocale] ?? "";

  const parts = requested.split("-");
  while (parts.length > 0) {
    const candidate = parts.join("-");
    if (text[candidate] !== undefined) return text[candidate];
    parts.pop();
  }
  return text[fallback] ?? text[defaultLocale] ?? "";
}

function validateLocalizedFields(
  localized: M06LocalizedText,
  defaultLocale: string,
  addIssue: (code: string, ...path: string[]) => void,
  ...path: string[]
): void {
  if (localized[defaultLocale] === undefined) {
    addIssue("M06_LOCALIZED_DEFAULT_REQUIRED", ...path);
  }
  for (const locale of Object.keys(localized)) {
    if (canonicalLocale(locale) !== locale) addIssue("M06_LOCALE_TAG_NOT_CANONICAL", ...path);
  }
}

function canonicalLocale(locale: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(locale)[0];
  } catch {
    return undefined;
  }
}

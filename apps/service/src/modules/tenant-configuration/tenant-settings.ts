import { Type, type Static } from "@fastify/type-provider-typebox";
import { Value } from "typebox/value";
import {
  parseIanaTimeZone,
  parseIsoDate,
  parseLocaleTag,
} from "../../shared/value-conventions.js";

const noAdditionalProperties = { additionalProperties: false } as const;

export const M18_TENANT_PRESENTATION_SETTINGS_SCHEMA_VERSION =
  "m18.tenant-presentation.v1" as const;
export const M18_TENANT_PRESENTATION_SETTINGS_IDENTITY = Object.freeze({
  namespace: "tenant.presentation",
  key: "regional-settings",
});

const localeTagSchema = Type.String({
  minLength: 2,
  maxLength: 64,
  pattern: "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$",
});

/**
 * Presentation settings only. Formatting derives from formatLocale through
 * locale-aware APIs; this contract does not define custom display patterns or
 * alter canonical dates, instants, decimals, or money values.
 */
export const M18TenantPresentationSettingsSchema = Type.Object({
  schemaVersion: Type.Literal(M18_TENANT_PRESENTATION_SETTINGS_SCHEMA_VERSION),
  enabledLocales: Type.Array(localeTagSchema, {
    minItems: 1,
    maxItems: 32,
    uniqueItems: true,
  }),
  defaultLocale: localeTagSchema,
  fallbackLocale: localeTagSchema,
  formatLocale: localeTagSchema,
  timeZone: Type.String({ minLength: 1, maxLength: 128 }),
}, noAdditionalProperties);
type M18TenantPresentationSettingsShape = Static<typeof M18TenantPresentationSettingsSchema>;
export type M18TenantPresentationSettings = Readonly<
  Omit<M18TenantPresentationSettingsShape, "enabledLocales">
> & {
  readonly enabledLocales: readonly M18TenantPresentationSettingsShape["enabledLocales"][number][];
};

export const M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION = "m18.base-currency.v1" as const;
export const M18_BASE_CURRENCY_SETTING_IDENTITY = Object.freeze({
  namespace: "tenant.regional",
  key: "base-currency",
});

/**
 * A proposed effective-dated currency value. The schema is not approval to
 * change M02 commercial or historical interpretation.
 */
export const M18BaseCurrencySettingSchema = Type.Object({
  schemaVersion: Type.Literal(M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION),
  currencyCode: Type.String({ minLength: 3, maxLength: 3, pattern: "^[A-Z]{3}$" }),
  effectiveFrom: Type.String({
    minLength: 10,
    maxLength: 10,
    pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
  }),
}, noAdditionalProperties);
export type M18BaseCurrencySetting = Static<typeof M18BaseCurrencySettingSchema>;

export type M18TenantSettingsValidationCode =
  | "M18_PRESENTATION_SETTINGS_INVALID"
  | "M18_BASE_CURRENCY_SETTING_INVALID";

/** Does not include rejected input, so callers can safely map this to a public error. */
export class M18TenantSettingsValidationError extends Error {
  constructor(readonly code: M18TenantSettingsValidationCode) {
    super("The tenant setting is invalid.");
    this.name = "M18TenantSettingsValidationError";
  }
}

/**
 * Validate and canonicalize presentation settings from an untrusted boundary.
 * Locale support is checked against the Node runtime's Intl data; the timezone
 * must be recognized by that runtime as an IANA timezone.
 */
export function parseM18TenantPresentationSettings(
  input: unknown,
): M18TenantPresentationSettings {
  if (!Value.Check(M18TenantPresentationSettingsSchema, input)) {
    throw new M18TenantSettingsValidationError("M18_PRESENTATION_SETTINGS_INVALID");
  }

  try {
    const settings = input as M18TenantPresentationSettings;
    const enabledLocales = settings.enabledLocales.map(parseSupportedLocale);
    if (new Set(enabledLocales).size !== enabledLocales.length) {
      throw new TypeError("Duplicate canonical locale.");
    }

    const defaultLocale = parseSupportedLocale(settings.defaultLocale);
    const fallbackLocale = parseSupportedLocale(settings.fallbackLocale);
    const formatLocale = parseSupportedLocale(settings.formatLocale);
    if (!enabledLocales.includes(defaultLocale) || !enabledLocales.includes(fallbackLocale)) {
      throw new TypeError("Default and fallback locales must be enabled.");
    }

    return Object.freeze({
      schemaVersion: M18_TENANT_PRESENTATION_SETTINGS_SCHEMA_VERSION,
      enabledLocales: Object.freeze(enabledLocales),
      defaultLocale,
      fallbackLocale,
      formatLocale,
      timeZone: parseIanaTimeZone(settings.timeZone),
    });
  } catch {
    throw new M18TenantSettingsValidationError("M18_PRESENTATION_SETTINGS_INVALID");
  }
}

/**
 * Select a requested UI locale only when enabled; malformed, unknown, and
 * disabled requests use the explicitly configured fallback locale.
 */
export function resolveM18PresentationLocale(
  requestedLocale: unknown,
  settingsInput: unknown,
): string {
  const settings = parseM18TenantPresentationSettings(settingsInput);
  try {
    const requested = parseSupportedLocale(requestedLocale);
    return settings.enabledLocales.includes(requested) ? requested : settings.fallbackLocale;
  } catch {
    return settings.fallbackLocale;
  }
}

/**
 * Validate a bounded effective-dated base-currency proposal. Currency identity
 * is checked against the runtime's Intl currency data; M02 must still approve
 * commercial precision, rounding, effective-date, and historical semantics.
 */
export function parseM18BaseCurrencySetting(input: unknown): M18BaseCurrencySetting {
  if (!Value.Check(M18BaseCurrencySettingSchema, input)) {
    throw new M18TenantSettingsValidationError("M18_BASE_CURRENCY_SETTING_INVALID");
  }

  try {
    const setting = input as M18BaseCurrencySetting;
    if (!Intl.supportedValuesOf("currency").includes(setting.currencyCode)) {
      throw new TypeError("Unsupported currency code.");
    }
    return Object.freeze({
      schemaVersion: M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION,
      currencyCode: setting.currencyCode,
      effectiveFrom: parseIsoDate(setting.effectiveFrom),
    });
  } catch {
    throw new M18TenantSettingsValidationError("M18_BASE_CURRENCY_SETTING_INVALID");
  }
}

function parseSupportedLocale(value: unknown): string {
  const canonical = parseLocaleTag(value);
  if (Intl.DateTimeFormat.supportedLocalesOf([canonical], { localeMatcher: "lookup" }).length !== 1) {
    throw new TypeError("Locale is not supported by the runtime.");
  }
  return canonical;
}
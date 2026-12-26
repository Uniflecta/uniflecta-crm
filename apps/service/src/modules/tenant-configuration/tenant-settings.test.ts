import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import {
  M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION,
  M18_TENANT_PRESENTATION_SETTINGS_SCHEMA_VERSION,
  M18BaseCurrencySettingSchema,
  M18TenantPresentationSettingsSchema,
  M18TenantSettingsValidationError,
  parseM18BaseCurrencySetting,
  parseM18TenantPresentationSettings,
  resolveM18PresentationLocale,
} from "./tenant-settings.js";

const presentationSettings = {
  schemaVersion: M18_TENANT_PRESENTATION_SETTINGS_SCHEMA_VERSION,
  enabledLocales: ["en-us", "fr-FR"],
  defaultLocale: "en-US",
  fallbackLocale: "fr-fr",
  formatLocale: "en-GB",
  timeZone: "Europe/Paris",
};

describe("M18 tenant presentation settings contract", () => {
  it("declares a closed, bounded schema and canonicalizes locale tags", () => {
    expect(Value.Check(M18TenantPresentationSettingsSchema, presentationSettings)).toBe(true);
    expect(Value.Check(M18TenantPresentationSettingsSchema, {
      ...presentationSettings,
      unreviewed: true,
    })).toBe(false);
    expect(parseM18TenantPresentationSettings(presentationSettings)).toEqual({
      ...presentationSettings,
      enabledLocales: ["en-US", "fr-FR"],
      defaultLocale: "en-US",
      fallbackLocale: "fr-FR",
      formatLocale: "en-GB",
    });
  });

  it("requires enabled default and fallback locales and rejects canonical duplicates", () => {
    expect(() => parseM18TenantPresentationSettings({
      ...presentationSettings,
      defaultLocale: "de-DE",
    })).toThrow(M18TenantSettingsValidationError);
    expect(() => parseM18TenantPresentationSettings({
      ...presentationSettings,
      enabledLocales: ["en-us", "en-US"],
    })).toThrow(M18TenantSettingsValidationError);
  });

  it("rejects unknown locales and timezones rather than guessing", () => {
    expect(() => parseM18TenantPresentationSettings({
      ...presentationSettings,
      defaultLocale: "zz-ZZ",
      enabledLocales: ["zz-ZZ", "fr-FR"],
    })).toThrow(M18TenantSettingsValidationError);
    expect(() => parseM18TenantPresentationSettings({
      ...presentationSettings,
      timeZone: "Mars/Olympus",
    })).toThrow(M18TenantSettingsValidationError);
  });

  it("uses the explicit fallback for malformed, unsupported, or disabled requests", () => {
    expect(resolveM18PresentationLocale("en-us", presentationSettings)).toBe("en-US");
    expect(resolveM18PresentationLocale("de-DE", presentationSettings)).toBe("fr-FR");
    expect(resolveM18PresentationLocale("zz-ZZ", presentationSettings)).toBe("fr-FR");
    expect(resolveM18PresentationLocale(null, presentationSettings)).toBe("fr-FR");
  });
});

describe("M18 effective-dated base currency setting contract", () => {
  it("accepts a runtime-supported currency and valid effective date", () => {
    const value = {
      schemaVersion: M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION,
      currencyCode: "USD",
      effectiveFrom: "2027-01-01",
    };
    expect(Value.Check(M18BaseCurrencySettingSchema, value)).toBe(true);
    expect(parseM18BaseCurrencySetting(value)).toEqual(value);
  });

  it("rejects unsupported currency codes and invalid calendar dates", () => {
    expect(() => parseM18BaseCurrencySetting({
      schemaVersion: M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION,
      currencyCode: "ZZZ",
      effectiveFrom: "2027-01-01",
    })).toThrow(M18TenantSettingsValidationError);
    expect(() => parseM18BaseCurrencySetting({
      schemaVersion: M18_BASE_CURRENCY_SETTING_SCHEMA_VERSION,
      currencyCode: "USD",
      effectiveFrom: "2027-02-30",
    })).toThrow(M18TenantSettingsValidationError);
  });
});
import { Type, type Static } from "@fastify/type-provider-typebox";
import { parseIsoDate, parseUtcInstant } from "../../shared/value-conventions.js";

/** Increment whenever a canonical encoding or type's validation semantics change. */
export const M05_FIELD_TYPE_SYSTEM_VERSION = 1 as const;

export const M05FieldTypeKeySchema = Type.Union([
  Type.Literal("text"),
  Type.Literal("long_text"),
  Type.Literal("integer"),
  Type.Literal("decimal"),
  Type.Literal("floating_point"),
  Type.Literal("boolean"),
  Type.Literal("date"),
  Type.Literal("time"),
  Type.Literal("date_time"),
  Type.Literal("duration"),
  Type.Literal("enumeration"),
  Type.Literal("money"),
  Type.Literal("percentage"),
  Type.Literal("quantity"),
  Type.Literal("email"),
  Type.Literal("phone"),
  Type.Literal("url"),
  Type.Literal("address"),
  Type.Literal("coordinates"),
  Type.Literal("single_select"),
  Type.Literal("multi_select"),
  Type.Literal("reference"),
  Type.Literal("file"),
  Type.Literal("structured"),
  Type.Literal("array"),
  Type.Literal("nested_object"),
  Type.Literal("generated"),
  Type.Literal("calculated"),
  Type.Literal("aggregate"),
  Type.Literal("system_managed"),
]);

export type M05FieldTypeKey = Static<typeof M05FieldTypeKeySchema>;
export type M05SupportedFieldTypeKey =
  | "text"
  | "long_text"
  | "integer"
  | "decimal"
  | "floating_point"
  | "boolean"
  | "date"
  | "time"
  | "date_time"
  | "duration"
  | "enumeration"
  | "money"
  | "percentage"
  | "quantity"
  | "email"
  | "coordinates"
  | "single_select"
  | "multi_select"
  | "array"
  | "nested_object";

export interface M05FieldTypeCapabilities {
  readonly read: boolean;
  readonly write: boolean;
  readonly filter: boolean;
  readonly sort: boolean;
  readonly index: boolean;
  readonly expression: boolean;
}

export interface M05FieldTypeDescriptor {
  readonly key: M05FieldTypeKey;
  readonly version: 1;
  readonly status: "supported" | "deferred";
  readonly configuration: string;
  readonly canonicalValue: string;
  readonly capabilities: M05FieldTypeCapabilities;
  readonly deferredReason?: string;
}

const SUPPORTED_CAPABILITIES: M05FieldTypeCapabilities = Object.freeze({
  read: true,
  write: true,
  filter: false,
  sort: false,
  index: false,
  expression: false,
});
const DEFERRED_CAPABILITIES: M05FieldTypeCapabilities = Object.freeze({
  read: false,
  write: false,
  filter: false,
  sort: false,
  index: false,
  expression: false,
});

const supportedDescriptors = [
  ["text", "nullable?, maxLength? (default 4096; max 10000)", "A Unicode string; exact content is preserved; no trimming."],
  ["long_text", "nullable?, maxLength? (default/max 100000)", "A Unicode string; exact content is preserved; no markup interpretation."],
  ["integer", "nullable?, min?, max? (safe integers)", "A JavaScript-safe integer JSON number; no string coercion."],
  ["decimal", "nullable?, precision (1..38), scale (0..precision), rounding: reject", "A canonical base-10 string; excess scale is rejected, never rounded."],
  ["floating_point", "nullable?, min?, max?", "A finite IEEE-754 JSON number; -0 canonicalizes to 0."],
  ["boolean", "nullable?", "A JSON boolean."],
  ["date", "nullable?", "A valid YYYY-MM-DD calendar date; no timezone or instant conversion."],
  ["time", "nullable?", "A local wall-clock time, canonical HH:mm:ss.SSS; no timezone."],
  ["date_time", "nullable?", "A UTC instant using M19 millisecond precision and canonical Z serialization."],
  ["duration", "nullable?, minMilliseconds?, maxMilliseconds?", "A safe-integer count of elapsed milliseconds; not a calendar period."],
  ["enumeration", "nullable?, values (1..256 unique strings)", "An exact configured string value."],
  ["money", "nullable?, currencies (ISO-like uppercase code and explicit scale)", "{amount: canonical decimal string, currency: configured code}; no conversion or rounding."],
  ["percentage", "nullable?, scale? (0..4; default 2)", "A decimal string in percentage points, inclusive range 0..100; never a ratio."],
  ["quantity", "nullable?, units (1..128 unique IDs with explicit scale)", "{amount: canonical decimal string, unit: configured ID}; no conversion."],
  ["email", "nullable?", "A bounded unquoted addr-spec; local-part case preserved, domain lowercased."],
  ["coordinates", "nullable?", "{latitude, longitude} finite numbers in WGS84 bounds; -0 canonicalizes to 0."],
  ["single_select", "nullable?, options (1..256 unique IDs)", "One exact configured option ID string."],
  ["multi_select", "nullable?, options (1..256 unique IDs)", "A unique list of configured IDs, canonicalized in ascending code-point order."],
  ["array", "nullable?, itemType/itemConfiguration, maxItems (1..1000), uniqueItems?", "A bounded list of supported scalar values; item order is preserved."],
  ["nested_object", "nullable?, properties (1..32 scalar properties), required?", "A closed object with only declared scalar properties; no recursive/open shape."],
] as const satisfies readonly (readonly [M05SupportedFieldTypeKey, string, string])[];

const deferredDescriptors: readonly (readonly [Exclude<M05FieldTypeKey, M05SupportedFieldTypeKey>, string, string])[] = [
  ["phone", "No country/extension or normalization contract is approved.", "Phone normalization needs explicit region and international-number policy."],
  ["url", "No URL scheme/host normalization or safety contract is approved.", "URL parsing can change meaning and requires an owner-approved allowlist."],
  ["address", "No address component/localization contract is approved.", "Address shape and regional postal semantics are not standardized."],
  ["reference", "Requires M04 relationship target and authorized existence contract.", "A raw identifier is not authoritative relationship state."],
  ["file", "Requires the approved M19 content/attachment service.", "Upload, malware, access, and lifecycle semantics belong to content ownership."],
  ["structured", "Requires a field-owned bounded schema; no arbitrary JSON is accepted.", "Open-ended nested JSON would violate bounded-shape guarantees."],
  ["generated", "Requires M04/M18 numbering and replay contract.", "Generation is unavailable without an atomic owner service."],
  ["calculated", "Requires M08 expression/type/evaluation contracts.", "M05 does not implement an expression parser or evaluator."],
  ["aggregate", "Requires M04/M08/M09/M10 aggregate contracts.", "Authorized source selection and aggregate semantics are not yet available."],
  ["system_managed", "Requires the owning field creator/mutability contract.", "Client writes must remain unavailable until ownership is declared."],
] as const;

export const M05_FIELD_TYPE_REGISTRY: readonly M05FieldTypeDescriptor[] = Object.freeze([
  ...supportedDescriptors.map(([key, configuration, canonicalValue]) => Object.freeze({
    key,
    version: 1 as const,
    status: "supported" as const,
    configuration,
    canonicalValue,
    capabilities: SUPPORTED_CAPABILITIES,
  })),
  ...deferredDescriptors.map(([key, configuration, deferredReason]) => Object.freeze({
    key,
    version: 1 as const,
    status: "deferred" as const,
    configuration,
    canonicalValue: "Unavailable; validation and serialization are rejected.",
    capabilities: DEFERRED_CAPABILITIES,
    deferredReason,
  })),
]);

export type M05CanonicalValue = null | string | number | boolean | readonly M05CanonicalValue[] | { readonly [key: string]: M05CanonicalValue };
export type M05CanonicalConfiguration = Readonly<Record<string, unknown>>;

/** Canonical JSON serialization for an already validated field value. */
export function serializeM05FieldValue(
  type: unknown,
  configuration: unknown,
  value: unknown,
): string {
  return JSON.stringify(normalizeM05FieldValue(type, configuration, value));
}

/** Parse JSON at an untrusted boundary and revalidate it against the pinned field type. */
export function parseM05FieldValue(
  type: unknown,
  configuration: unknown,
  serialized: unknown,
): M05CanonicalValue {
  if (typeof serialized !== "string" || serialized.length > 1_000_000) {
    throw new M05FieldTypeError("M05_FIELD_VALUE_INVALID", "serialized");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized) as unknown;
  } catch {
    throw new M05FieldTypeError("M05_FIELD_VALUE_INVALID", "serialized");
  }
  return normalizeM05FieldValue(type, configuration, parsed);
}

export type M05FieldTypeErrorCode =
  | "M05_FIELD_TYPE_UNSUPPORTED"
  | "M05_FIELD_CONFIGURATION_INVALID"
  | "M05_FIELD_VALUE_INVALID"
  | "M05_RESOURCE_LIMIT_EXCEEDED";

/** Safe, non-value-echoing error for type configuration and value validation. */
export class M05FieldTypeError extends TypeError {
  public constructor(
    public readonly code: M05FieldTypeErrorCode,
    public readonly path: string,
  ) {
    super(`${code} at ${path}`);
    this.name = "M05FieldTypeError";
  }
}

const SUPPORTED_KEYS = new Set<M05FieldTypeKey>(supportedDescriptors.map(([key]) => key));
const SCALAR_TYPES = new Set<M05SupportedFieldTypeKey>([
  "text", "integer", "decimal", "floating_point", "boolean", "date", "time", "date_time", "duration", "enumeration",
]);
const EMPTY_CONFIG_TYPES = new Set<M05SupportedFieldTypeKey>([
  "boolean", "date", "time", "date_time", "email",
]);
const MAX_OPTIONS = 256;

export function getM05FieldTypeDescriptor(type: unknown): M05FieldTypeDescriptor | null {
  if (typeof type !== "string") return null;
  return M05_FIELD_TYPE_REGISTRY.find((descriptor) => descriptor.key === type) ?? null;
}

/** Validate and freeze a type configuration; defaults are made explicit. */
export function validateM05FieldTypeConfiguration(
  type: unknown,
  configuration: unknown,
): M05CanonicalConfiguration {
  const key = requireSupportedType(type, "type");
  const input = requireObject(configuration, "configuration", "M05_FIELD_CONFIGURATION_INVALID");
  const nullable = optionalBoolean(input.nullable, false, "configuration.nullable");
  let normalized: Record<string, unknown>;

  switch (key) {
    case "text":
    case "long_text": {
      assertOnlyKeys(input, ["nullable", "maxLength"], "configuration");
      const limit = key === "text" ? 10_000 : 100_000;
      normalized = { nullable, maxLength: boundedInteger(input.maxLength, key === "text" ? 4096 : limit, 1, limit, "configuration.maxLength") };
      break;
    }
    case "integer":
    case "floating_point": {
      assertOnlyKeys(input, ["nullable", "min", "max"], "configuration");
      const min = input.min === undefined ? undefined : (key === "integer" ? safeInteger(input.min, "configuration.min") : finiteNumber(input.min, "configuration.min"));
      const max = input.max === undefined ? undefined : (key === "integer" ? safeInteger(input.max, "configuration.max") : finiteNumber(input.max, "configuration.max"));
      if (min !== undefined && max !== undefined && min > max) invalidConfig("configuration");
      normalized = { nullable, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
      break;
    }
    case "decimal": {
      assertOnlyKeys(input, ["nullable", "precision", "scale", "rounding"], "configuration");
      const precision = boundedInteger(input.precision, Number.NaN, 1, 38, "configuration.precision");
      const scale = boundedInteger(input.scale, Number.NaN, 0, precision, "configuration.scale");
      if (input.rounding !== undefined && input.rounding !== "reject") invalidConfig("configuration.rounding");
      normalized = { nullable, precision, scale, rounding: "reject" };
      break;
    }
    case "percentage": {
      assertOnlyKeys(input, ["nullable", "scale"], "configuration");
      normalized = { nullable, scale: boundedInteger(input.scale, 2, 0, 4, "configuration.scale") };
      break;
    }
    case "duration": {
      assertOnlyKeys(input, ["nullable", "minMilliseconds", "maxMilliseconds"], "configuration");
      const min = input.minMilliseconds === undefined ? undefined : safeInteger(input.minMilliseconds, "configuration.minMilliseconds");
      const max = input.maxMilliseconds === undefined ? undefined : safeInteger(input.maxMilliseconds, "configuration.maxMilliseconds");
      if (min !== undefined && max !== undefined && min > max) invalidConfig("configuration");
      normalized = { nullable, ...(min === undefined ? {} : { minMilliseconds: min }), ...(max === undefined ? {} : { maxMilliseconds: max }) };
      break;
    }
    case "enumeration":
    case "single_select":
    case "multi_select": {
      assertOnlyKeys(input, ["nullable", key === "enumeration" ? "values" : "options"], "configuration");
      const listKey = key === "enumeration" ? "values" : "options";
      const values = stringList(input[listKey], `configuration.${listKey}`, MAX_OPTIONS, key === "enumeration" ? 256 : 128);
      if (values.length === 0 || new Set(values).size !== values.length) invalidConfig(`configuration.${listKey}`);
      normalized = { nullable, [listKey]: Object.freeze([...values]) };
      break;
    }
    case "money": {
      assertOnlyKeys(input, ["nullable", "currencies"], "configuration");
      const currencies = requireArray(input.currencies, "configuration.currencies", "M05_FIELD_CONFIGURATION_INVALID");
      if (currencies.length === 0 || currencies.length > 64) invalidConfig("configuration.currencies");
      const normalizedCurrencies = currencies.map((entry, index) => {
        const path = `configuration.currencies[${index}]`;
        const currency = requireObject(entry, path, "M05_FIELD_CONFIGURATION_INVALID");
        assertOnlyKeys(currency, ["code", "scale"], path);
        if (typeof currency.code !== "string" || !/^[A-Z]{3}$/.test(currency.code)) invalidConfig(`${path}.code`);
        return Object.freeze({ code: currency.code, scale: boundedInteger(currency.scale, Number.NaN, 0, 18, `${path}.scale`) });
      });
      if (new Set(normalizedCurrencies.map(({ code }) => code)).size !== normalizedCurrencies.length) invalidConfig("configuration.currencies");
      normalized = { nullable, currencies: Object.freeze(normalizedCurrencies) };
      break;
    }
    case "quantity": {
      assertOnlyKeys(input, ["nullable", "units"], "configuration");
      const units = requireArray(input.units, "configuration.units", "M05_FIELD_CONFIGURATION_INVALID");
      if (units.length === 0 || units.length > 128) invalidConfig("configuration.units");
      const normalizedUnits = units.map((entry, index) => {
        const path = `configuration.units[${index}]`;
        const unit = requireObject(entry, path, "M05_FIELD_CONFIGURATION_INVALID");
        assertOnlyKeys(unit, ["id", "scale"], path);
        if (typeof unit.id !== "string" || !/^[A-Za-z][A-Za-z0-9._:-]{0,63}$/.test(unit.id)) invalidConfig(`${path}.id`);
        return Object.freeze({ id: unit.id, scale: boundedInteger(unit.scale, Number.NaN, 0, 18, `${path}.scale`) });
      });
      if (new Set(normalizedUnits.map(({ id }) => id)).size !== normalizedUnits.length) invalidConfig("configuration.units");
      normalized = { nullable, units: Object.freeze(normalizedUnits) };
      break;
    }
    case "coordinates":
      assertOnlyKeys(input, ["nullable"], "configuration");
      normalized = { nullable };
      break;
    case "array": {
      assertOnlyKeys(input, ["nullable", "itemType", "itemConfiguration", "maxItems", "uniqueItems"], "configuration");
      const itemType = requireSupportedType(input.itemType, "configuration.itemType");
      if (!SCALAR_TYPES.has(itemType)) invalidConfig("configuration.itemType");
      const itemConfiguration = validateScalarConfiguration(itemType, input.itemConfiguration, "configuration.itemConfiguration");
      const maxItems = boundedInteger(input.maxItems, Number.NaN, 1, 1000, "configuration.maxItems");
      const uniqueItems = optionalBoolean(input.uniqueItems, false, "configuration.uniqueItems");
      normalized = { nullable, itemType, itemConfiguration, maxItems, uniqueItems };
      break;
    }
    case "nested_object": {
      assertOnlyKeys(input, ["nullable", "properties", "required"], "configuration");
      const properties = requireObject(input.properties, "configuration.properties", "M05_FIELD_CONFIGURATION_INVALID");
      const entries = Object.entries(properties);
      if (entries.length === 0 || entries.length > 32) invalidConfig("configuration.properties");
      const normalizedProperties: Record<string, unknown> = {};
      for (const [name, rawProperty] of entries.sort(([a], [b]) => compareStrings(a, b))) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)) invalidConfig("configuration.properties");
        const property = requireObject(rawProperty, `configuration.properties.${name}`, "M05_FIELD_CONFIGURATION_INVALID");
        assertOnlyKeys(property, ["type", "configuration"], `configuration.properties.${name}`);
        const propertyType = requireSupportedType(property.type, `configuration.properties.${name}.type`);
        if (!SCALAR_TYPES.has(propertyType)) invalidConfig(`configuration.properties.${name}.type`);
        normalizedProperties[name] = Object.freeze({
          type: propertyType,
          configuration: validateScalarConfiguration(propertyType, property.configuration, `configuration.properties.${name}.configuration`),
        });
      }
      const required = input.required === undefined ? [] : stringList(input.required, "configuration.required", 32, 64);
      if (new Set(required).size !== required.length || required.some((name) => !(name in normalizedProperties))) invalidConfig("configuration.required");
      normalized = { nullable, properties: Object.freeze(normalizedProperties), required: Object.freeze([...required].sort(compareStrings)) };
      break;
    }
    case "boolean":
    case "date":
    case "time":
    case "date_time":
    case "email":
      assertOnlyKeys(input, ["nullable"], "configuration");
      normalized = { nullable };
      break;
    default:
      return assertNever(key);
  }

  return Object.freeze(normalized);
}

/** Validate and return the canonical JSON value; never coerces between JSON types. */
export function normalizeM05FieldValue(
  type: unknown,
  configuration: unknown,
  value: unknown,
): M05CanonicalValue {
  const key = requireSupportedType(type, "type");
  const config = validateM05FieldTypeConfiguration(key, configuration);
  if (value === null) {
    if (config.nullable !== true) invalidValue("value");
    return null;
  }
  if (value === undefined) invalidValue("value");

  switch (key) {
    case "text":
    case "long_text":
      if (typeof value !== "string") invalidValue("value");
      assertWellFormedUnicode(value, "value");
      if (Array.from(value).length > (config.maxLength as number)) limitExceeded("value");
      return value;
    case "integer": {
      const number = safeInteger(value, "value", "M05_FIELD_VALUE_INVALID");
      inBounds(number, config.min as number | undefined, config.max as number | undefined);
      return number;
    }
    case "floating_point": {
      const number = finiteNumber(value, "value", "M05_FIELD_VALUE_INVALID");
      inBounds(number, config.min as number | undefined, config.max as number | undefined);
      return Object.is(number, -0) ? 0 : number;
    }
    case "decimal":
      return canonicalDecimal(value, config.precision as number, config.scale as number, "value");
    case "percentage": {
      const amount = canonicalDecimal(value, 6, config.scale as number, "value");
      if (compareDecimal(amount, "0") < 0 || compareDecimal(amount, "100") > 0) invalidValue("value");
      return amount;
    }
    case "boolean":
      if (typeof value !== "boolean") invalidValue("value");
      return value;
    case "date":
      try { return parseIsoDate(value); } catch { return invalidValue("value"); }
    case "date_time":
      try { return parseUtcInstant(value); } catch { return invalidValue("value"); }
    case "time":
      return canonicalLocalTime(value);
    case "duration": {
      const milliseconds = safeInteger(value, "value", "M05_FIELD_VALUE_INVALID");
      inBounds(milliseconds, config.minMilliseconds as number | undefined, config.maxMilliseconds as number | undefined);
      return milliseconds;
    }
    case "enumeration":
    case "single_select": {
      if (typeof value !== "string") invalidValue("value");
      const options = (key === "enumeration" ? config.values : config.options) as readonly string[];
      if (!options.includes(value)) invalidValue("value");
      return value;
    }
    case "multi_select": {
      const values = requireArray(value, "value", "M05_FIELD_VALUE_INVALID");
      const options = config.options as readonly string[];
      if (values.length > options.length || values.some((entry) => typeof entry !== "string" || !options.includes(entry))) invalidValue("value");
      if (new Set(values).size !== values.length) invalidValue("value");
      return Object.freeze([...values as string[]].sort(compareStrings));
    }
    case "money": {
      const money = requireObject(value, "value", "M05_FIELD_VALUE_INVALID");
      assertOnlyKeys(money, ["amount", "currency"], "value", "M05_FIELD_VALUE_INVALID");
      if (typeof money.currency !== "string") invalidValue("value");
      const currency = (config.currencies as readonly { code: string; scale: number }[]).find((candidate) => candidate.code === money.currency);
      if (!currency) invalidValue("value");
      return Object.freeze({ amount: canonicalDecimal(money.amount, 38, currency.scale, "value.amount"), currency: currency.code });
    }
    case "quantity": {
      const quantity = requireObject(value, "value", "M05_FIELD_VALUE_INVALID");
      assertOnlyKeys(quantity, ["amount", "unit"], "value", "M05_FIELD_VALUE_INVALID");
      if (typeof quantity.unit !== "string") invalidValue("value");
      const unit = (config.units as readonly { id: string; scale: number }[]).find((candidate) => candidate.id === quantity.unit);
      if (!unit) invalidValue("value");
      return Object.freeze({ amount: canonicalDecimal(quantity.amount, 38, unit.scale, "value.amount"), unit: unit.id });
    }
    case "email":
      return canonicalEmail(value);
    case "coordinates": {
      const coordinates = requireObject(value, "value", "M05_FIELD_VALUE_INVALID");
      assertOnlyKeys(coordinates, ["latitude", "longitude"], "value", "M05_FIELD_VALUE_INVALID");
      const latitude = finiteNumber(coordinates.latitude, "value.latitude", "M05_FIELD_VALUE_INVALID");
      const longitude = finiteNumber(coordinates.longitude, "value.longitude", "M05_FIELD_VALUE_INVALID");
      if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) invalidValue("value");
      return Object.freeze({ latitude: Object.is(latitude, -0) ? 0 : latitude, longitude: Object.is(longitude, -0) ? 0 : longitude });
    }
    case "array": {
      const values = requireArray(value, "value", "M05_FIELD_VALUE_INVALID");
      if (values.length > (config.maxItems as number)) limitExceeded("value");
      const normalized = values.map((entry) => normalizeM05FieldValue(config.itemType, config.itemConfiguration, entry));
      if (config.uniqueItems === true && new Set(normalized.map(canonicalJson)).size !== normalized.length) invalidValue("value");
      return Object.freeze(normalized);
    }
    case "nested_object": {
      const object = requireObject(value, "value", "M05_FIELD_VALUE_INVALID");
      const properties = config.properties as Record<string, { type: M05SupportedFieldTypeKey; configuration: M05CanonicalConfiguration }>;
      assertOnlyKeys(object, Object.keys(properties), "value", "M05_FIELD_VALUE_INVALID");
      const required = config.required as readonly string[];
      if (required.some((name) => !Object.hasOwn(object, name))) invalidValue("value");
      const normalized: Record<string, M05CanonicalValue> = {};
      for (const name of Object.keys(object).sort(compareStrings)) {
        const property = properties[name];
        if (!property) invalidValue("value");
        normalized[name] = normalizeM05FieldValue(property.type, property.configuration, object[name]);
      }
      return Object.freeze(normalized);
    }
    default:
      return assertNever(key);
  }
}

function validateScalarConfiguration(type: M05SupportedFieldTypeKey, input: unknown, path: string): M05CanonicalConfiguration {
  const config = validateM05FieldTypeConfiguration(type, input);
  if (!(config.nullable === false || config.nullable === true)) invalidConfig(path);
  return config;
}

function requireSupportedType(value: unknown, path: string): M05SupportedFieldTypeKey {
  if (typeof value !== "string" || !SUPPORTED_KEYS.has(value as M05FieldTypeKey)) {
    const descriptor = getM05FieldTypeDescriptor(value);
    if (descriptor?.status === "deferred") throw new M05FieldTypeError("M05_FIELD_TYPE_UNSUPPORTED", path);
    throw new M05FieldTypeError("M05_FIELD_TYPE_UNSUPPORTED", path);
  }
  return value as M05SupportedFieldTypeKey;
}

function requireObject(value: unknown, path: string, code: M05FieldTypeErrorCode = "M05_FIELD_CONFIGURATION_INVALID"): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new M05FieldTypeError(code, path);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new M05FieldTypeError(code, path);
  return value as Record<string, unknown>;
}

function requireArray(value: unknown, path: string, code: M05FieldTypeErrorCode): unknown[] {
  if (!Array.isArray(value)) throw new M05FieldTypeError(code, path);
  return value;
}

function assertOnlyKeys(object: Record<string, unknown>, allowed: readonly string[], path: string, code: M05FieldTypeErrorCode = "M05_FIELD_CONFIGURATION_INVALID"): void {
  if (Object.keys(object).some((key) => !allowed.includes(key))) throw new M05FieldTypeError(code, path);
}

function optionalBoolean(value: unknown, fallback: boolean, path: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") return invalidConfig(path);
  return value;
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number, path: string): number {
  if (value === undefined && !Number.isNaN(fallback)) return fallback;
  const number = safeInteger(value, path);
  if (number < minimum || number > maximum) return invalidConfig(path);
  return number;
}

function safeInteger(value: unknown, path: string, code: M05FieldTypeErrorCode = "M05_FIELD_CONFIGURATION_INVALID"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new M05FieldTypeError(code, path);
  return value;
}

function finiteNumber(value: unknown, path: string, code: M05FieldTypeErrorCode = "M05_FIELD_CONFIGURATION_INVALID"): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new M05FieldTypeError(code, path);
  return value;
}

function stringList(value: unknown, path: string, maximum: number, maxLength: number): string[] {
  const values = requireArray(value, path, "M05_FIELD_CONFIGURATION_INVALID");
  if (values.length > maximum || values.some((entry) => typeof entry !== "string" || entry.length < 1 || entry.length > maxLength || entry.trim() !== entry)) invalidConfig(path);
  for (const entry of values) assertWellFormedUnicode(entry as string, path, "M05_FIELD_CONFIGURATION_INVALID");
  return values as string[];
}

function canonicalDecimal(value: unknown, precision: number, scale: number, path: string): string {
  if (typeof value !== "string" || value.length > 80 || !/^-?[0-9]+(?:\.[0-9]+)?$/.test(value)) invalidValue(path);
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [rawWhole, fraction = ""] = unsigned.split(".");
  const whole = rawWhole.replace(/^0+(?=[0-9])/, "");
  const canonicalFraction = fraction.replace(/0+$/, "");
  if (canonicalFraction.length > scale) invalidValue(path);
  const significantDigits = `${whole}${canonicalFraction}`.replace(/^0+/, "").length || 1;
  if (significantDigits > precision) invalidValue(path);
  const zero = /^0+$/.test(whole) && canonicalFraction === "";
  return `${negative && !zero ? "-" : ""}${whole}${canonicalFraction ? `.${canonicalFraction}` : ""}`;
}

function compareDecimal(left: string, right: string): number {
  const toParts = (value: string) => {
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
    return { negative, whole: whole.replace(/^0+(?=[0-9])/, ""), fraction };
  };
  const a = toParts(left);
  const b = toParts(right);
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const direction = a.negative ? -1 : 1;
  if (a.whole.length !== b.whole.length) return (a.whole.length < b.whole.length ? -1 : 1) * direction;
  if (a.whole !== b.whole) return (a.whole < b.whole ? -1 : 1) * direction;
  const fractionLength = Math.max(a.fraction.length, b.fraction.length);
  const af = a.fraction.padEnd(fractionLength, "0");
  const bf = b.fraction.padEnd(fractionLength, "0");
  return (af === bf ? 0 : af < bf ? -1 : 1) * direction;
}

function canonicalLocalTime(value: unknown): string {
  if (typeof value !== "string") return invalidValue("value");
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match) return invalidValue("value");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? "0");
  if (hour > 23 || minute > 59 || second > 59) return invalidValue("value");
  const milliseconds = (match[4] ?? "").padEnd(3, "0");
  return `${match[1]}:${match[2]}:${String(second).padStart(2, "0")}.${milliseconds}`;
}

function canonicalEmail(value: unknown): string {
  if (typeof value !== "string" || value.length > 254 || value.trim() !== value || /\s/.test(value)) return invalidValue("value");
  const split = value.lastIndexOf("@");
  if (split < 1 || split !== value.indexOf("@")) return invalidValue("value");
  const local = value.slice(0, split);
  const domain = value.slice(split + 1);
  if (local.length > 64 || domain.length > 253 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return invalidValue("value");
  if (!/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(domain)) return invalidValue("value");
  return `${local}@${domain.toLowerCase()}`;
}

function inBounds(value: number, minimum: number | undefined, maximum: number | undefined): void {
  if ((minimum !== undefined && value < minimum) || (maximum !== undefined && value > maximum)) invalidValue("value");
}

function assertWellFormedUnicode(value: string, path: string, code: M05FieldTypeErrorCode = "M05_FIELD_VALUE_INVALID"): void {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new M05FieldTypeError(code, path);
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new M05FieldTypeError(code, path);
    }
  }
}

function canonicalJson(value: M05CanonicalValue): string {
  return JSON.stringify(value);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalidConfig(path: string): never {
  throw new M05FieldTypeError("M05_FIELD_CONFIGURATION_INVALID", path);
}

function invalidValue(path: string): never {
  throw new M05FieldTypeError("M05_FIELD_VALUE_INVALID", path);
}

function limitExceeded(path: string): never {
  throw new M05FieldTypeError("M05_RESOURCE_LIMIT_EXCEEDED", path);
}

function assertNever(value: never): never {
  throw new M05FieldTypeError("M05_FIELD_TYPE_UNSUPPORTED", String(value));
}

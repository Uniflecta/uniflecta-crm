declare const uuidBrand: unique symbol;
declare const isoDateBrand: unique symbol;
declare const utcInstantBrand: unique symbol;
declare const ianaTimeZoneBrand: unique symbol;
declare const localeTagBrand: unique symbol;

/** Internal UUID identifier; external-system identifiers are separate values. */
export type Uuid = string & { readonly [uuidBrand]: true };
/** Gregorian calendar date, with no timezone or time-of-day. */
export type IsoDate = string & { readonly [isoDateBrand]: true };
/** UTC instant serialized as RFC 3339 with millisecond precision and Z suffix. */
export type UtcInstant = string & { readonly [utcInstantBrand]: true };
/** Runtime-validated IANA timezone identifier. */
export type IanaTimeZone = string & { readonly [ianaTimeZoneBrand]: true };
/** Canonicalized BCP 47 language tag for presentation. */
export type LocaleTag = string & { readonly [localeTagBrand]: true };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const UTC_INSTANT_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

export function parseUuid(value: unknown): Uuid {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new TypeError("Expected a UUID identifier.");
  }
  return value.toLowerCase() as Uuid;
}

export function parseIsoDate(value: unknown): IsoDate {
  if (typeof value !== "string") {
    throw new TypeError("Expected an ISO calendar date.");
  }
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match || !isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new TypeError("Expected a valid ISO calendar date in YYYY-MM-DD form.");
  }
  return value as IsoDate;
}

/**
 * Parse a UTC RFC 3339 instant. Inputs must use `Z` and no more than
 * millisecond precision; output is canonical ISO with exactly 3 fractional digits.
 */
export function parseUtcInstant(value: unknown): UtcInstant {
  if (typeof value !== "string") {
    throw new TypeError("Expected a UTC RFC 3339 instant.");
  }
  const match = UTC_INSTANT_PATTERN.exec(value);
  if (!match || !isValidCalendarDate(...match[1].split("-").map(Number) as [number, number, number])) {
    throw new TypeError("Expected a valid UTC instant with a Z suffix.");
  }

  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  if (hour > 23 || minute > 59 || second > 59) {
    throw new TypeError("Expected a valid UTC instant with a Z suffix.");
  }

  const milliseconds = (match[5] ?? "").padEnd(3, "0");
  const canonical = `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${milliseconds}Z`;
  const parsed = new Date(canonical);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== canonical) {
    throw new TypeError("Expected a valid UTC instant with a Z suffix.");
  }
  return canonical as UtcInstant;
}

export function parseIanaTimeZone(value: unknown): IanaTimeZone {
  if (typeof value !== "string" || value.trim() !== value || value === "") {
    throw new TypeError("Expected an IANA timezone identifier.");
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
  } catch {
    throw new TypeError("Expected a supported IANA timezone identifier.");
  }
  return value as IanaTimeZone;
}

export function parseLocaleTag(value: unknown): LocaleTag {
  if (typeof value !== "string" || value.trim() !== value || value === "") {
    throw new TypeError("Expected a BCP 47 locale tag.");
  }
  try {
    const [canonical] = Intl.getCanonicalLocales(value);
    if (!canonical) throw new RangeError("Locale tag is empty.");
    return canonical as LocaleTag;
  } catch {
    throw new TypeError("Expected a valid BCP 47 locale tag.");
  }
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

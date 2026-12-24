import {
  CHILD_LOCK_POLICIES,
  END_RULES,
  OVERRIDE_DURATION_RANGE_MS,
  OVERRIDE_UNTIL_MAX_MS,
  PRESET_NAMES,
} from "../model.ts";
import type { ChildLockPolicy, EndRule, PresetName, WindowTarget } from "../model.ts";

/** A `rooms` key: a Home Assistant area id (a slug; old ones are 32 hex digits). */
export const AREA_ID_PATTERN = /^[a-z0-9_]{1,64}$/;

const ID_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

export const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const CONTROL_PATTERN = /\p{Cc}/u;

const MIN_TEMPERATURE = 4;
const MAX_TEMPERATURE = 35;
/** How many room entries a config may hold. */
export const MAX_ROOMS = 64;
/** How many sensors a room entry may list. */
export const MAX_SENSORS = 16;
/** How many contacts a room entry may list. */
export const MAX_CONTACTS = 16;
/** The most start dates `settings.seasons.starts` holds. */
export const MAX_SEASON_STARTS = 24;
/** The most refs each of `presence.trackers`, `home_zones`, `near_zones` and `keep_home` holds. */
export const MAX_PRESENCE_REFS = 32;
export const MAX_NAME_LENGTH = 64;

export const MS_PER_MINUTE = 60 * 1000;
export const MS_PER_SECOND = 1000;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;

export type Report = (path: string, code: string, message: string) => void;

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function at(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

export function atIndex(path: string, index: number): string {
  return `${path}[${String(index)}]`;
}

/** The value under `key`, or undefined when the key is absent or holds undefined. */
export function read(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function typeInvalid(report: Report, path: string, expected: string): void {
  report(path, "type_invalid", `expected ${expected}`);
}

/** Stand-ins returned for a value that is not an object; they have no keys to complain about. */
const NOT_AN_OBJECT = new WeakSet<object>();

export function asObject(
  report: Report,
  path: string,
  value: unknown,
  allowed: readonly string[],
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    typeInvalid(report, path, "an object");
    const stand: Record<string, unknown> = {};
    NOT_AN_OBJECT.add(stand);
    return stand;
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) report(at(path, key), "key_unknown", `unknown key "${key}"`);
  }
  return value;
}

export function requiredKey(
  report: Report,
  path: string,
  obj: Readonly<Record<string, unknown>>,
  key: string,
): unknown {
  const value = read(obj, key);
  if (value === undefined && !NOT_AN_OBJECT.has(obj))
    report(at(path, key), "key_missing", `missing required key "${key}"`);
  return value;
}

export function parseId(report: Report, path: string, value: unknown): string {
  if (typeof value !== "string") {
    if (value !== undefined) typeInvalid(report, path, "a text");
    return "";
  }
  if (value.length < 1 || value.length > 32 || !ID_PATTERN.test(value)) {
    report(path, "id_invalid", "an id is a lowercase slug of 1 to 32 characters");
  }
  return value;
}

export function parseName(report: Report, path: string, value: unknown): string {
  if (typeof value !== "string") {
    if (value !== undefined) typeInvalid(report, path, "a text");
    return "";
  }
  const length = Array.from(value).length;
  if (length < 1 || length > MAX_NAME_LENGTH || CONTROL_PATTERN.test(value)) {
    report(path, "name_invalid", "a name is 1 to 64 characters without control characters");
  }
  return value;
}

export function parseText(report: Report, path: string, value: unknown): string {
  if (typeof value !== "string") {
    if (value !== undefined) typeInvalid(report, path, "a text");
    return "";
  }
  return value;
}

export function parseTemperature(report: Report, path: string, value: unknown): number {
  if (typeof value !== "number") {
    typeInvalid(report, path, "a number");
    return MIN_TEMPERATURE;
  }
  if (!(value >= MIN_TEMPERATURE && value <= MAX_TEMPERATURE && Number.isInteger(value * 2))) {
    report(path, "temperature_invalid", "a temperature is 4 to 35 in steps of 0.5");
  }
  return value;
}

export function parseWholeMinutes(
  report: Report,
  path: string,
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number") {
    typeInvalid(report, path, "a number");
    return fallback;
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    report(
      path,
      "setting_out_of_range",
      `expected a whole number from ${String(min)} to ${String(max)}`,
    );
  }
  return value;
}

/** An end rule, or undefined when the key is missing (or reported). */
export function parseEndRule(report: Report, path: string, value: unknown): EndRule | undefined {
  return optionalChoice(report, path, value, END_RULES, "override_end_unsupported");
}

/** A child-lock policy, or undefined when the key is missing (or reported). */
export function parseChildLock(
  report: Report,
  path: string,
  value: unknown,
): ChildLockPolicy | undefined {
  return optionalChoice(report, path, value, CHILD_LOCK_POLICIES, "child_lock_unsupported");
}

/** Whole minutes of an override duration, or undefined when the key is missing. */
export function parseOverrideMinutes(
  report: Report,
  path: string,
  value: unknown,
): number | undefined {
  if (value === undefined) return undefined;
  const [min, max] = OVERRIDE_DURATION_RANGE_MS;
  return parseWholeMinutes(report, path, value, min / MS_PER_MINUTE, max / MS_PER_MINUTE, 0);
}

/**
 * The longest override (`override_max_h`, whole hours 1–168) in milliseconds, or undefined when
 * the key is missing.
 */
export function parseOverrideMax(report: Report, path: string, value: unknown): number | undefined {
  const hours = optionalWhole(report, path, value, 1, OVERRIDE_UNTIL_MAX_MS / MS_PER_HOUR);
  return hours === undefined ? undefined : hours * MS_PER_HOUR;
}

/** A whole number in `[min, max]`, or undefined when the key is missing. */
export function optionalWhole(
  report: Report,
  path: string,
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  return parseWholeMinutes(report, path, value, min, max, min);
}

export function optionalBoolean(report: Report, path: string, value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  typeInvalid(report, path, "true or false");
  return undefined;
}

/**
 * One of `choices`, or undefined when the key is missing (or reported; a text that is none of them
 * as `code`).
 */
export function optionalChoice<T extends string>(
  report: Report,
  path: string,
  value: unknown,
  choices: readonly T[],
  code = "window_value_unsupported",
): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    typeInvalid(report, path, "a text");
    return undefined;
  }
  const found = choices.find((choice) => choice === value);
  if (found === undefined) {
    report(path, code, `expected one of ${choices.join(", ")}`);
  }
  return found;
}

/** Milliseconds of a whole number of `unit` in `[min, max]`, or undefined. */
export function optionalDuration(
  report: Report,
  path: string,
  value: unknown,
  range: readonly [number, number],
  unit: number,
): number | undefined {
  const n = optionalWhole(report, path, value, range[0], range[1]);
  return n === undefined ? undefined : n * unit;
}

export function parseWindowTarget(
  report: Report,
  path: string,
  value: unknown,
): WindowTarget | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    return { kind: "celsius", celsius: parseTemperature(report, path, value) };
  }
  const preset = optionalChoice(report, path, value, PRESET_NAMES);
  return preset === undefined ? undefined : { kind: "preset", preset };
}

/** A number in `[min, max]` that is a multiple of 0.1; undefined when the key is missing. */
export function optionalTenths(
  report: Report,
  path: string,
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") {
    typeInvalid(report, path, "a number");
    return undefined;
  }
  const tenths = Math.round(value * 10);
  if (!(value >= min && value <= max && Math.abs(value * 10 - tenths) < 1e-9)) {
    report(
      path,
      "setting_out_of_range",
      `expected a number from ${String(min)} to ${String(max)} in steps of 0.1`,
    );
  }
  return value;
}

export function parseList(
  report: Report,
  path: string,
  value: unknown,
  max: number,
): readonly unknown[] {
  if (value === undefined) return [];
  if (!isList(value)) {
    typeInvalid(report, path, "a list");
    return [];
  }
  if (value.length > max) report(path, "too_many", `at most ${String(max)} entries`);
  return value;
}

export function windowTargetToRaw(target: WindowTarget): number | PresetName {
  return target.kind === "celsius" ? target.celsius : target.preset;
}

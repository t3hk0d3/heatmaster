import {
  NO_SEASON_OFF_PATCH,
  NO_WINDOW_PATCH,
  mergeSeasonOff,
  mergeWindow,
  scheduleLabelId,
} from "./house.ts";
import {
  AFTER_LIMITS,
  CHILD_LOCK_POLICIES,
  ConfigError,
  DEFAULT_FROST_FLOOR_C,
  DEFAULT_HEAT_DEMAND,
  DEFAULT_HEAT_OUTPUT,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_HOUSE_MODES,
  DEFAULT_PRESETS,
  DEFAULT_SEASON_OFF,
  DEFAULT_SEASON_SETTINGS,
  DEFAULT_SETTINGS,
  DEFAULT_WINDOW_SETTINGS,
  END_RULES,
  FORCED_UNTILS,
  HEAT_REQUEST_MODES,
  IMPLICIT_HEAT_NETWORK,
  MANUAL_CHANGES,
  MAX_HEAT_NETWORKS,
  MAX_HEAT_OUTPUTS,
  MAX_VALVE_ENTRIES,
  OUTDOOR_FALLBACKS,
  OUTDOOR_METHODS,
  OVERRIDE_DURATION_RANGE_MS,
  PRESET_NAMES,
  SEASONS,
  SEASON_OFF_ACTIONS,
  VALVE_DETECTIONS,
  WEEKDAYS,
  WINDOW_ACTIONS,
  WINDOW_ENDS,
} from "./model.ts";
import type {
  AbsenceMode,
  AwaySettings,
  ChildLockPolicy,
  Config,
  ConfigIssue,
  ContactRef,
  EndRule,
  ForcedUntil,
  HeatDemandSettings,
  HeatNetwork,
  HeatOutputDefaults,
  HeatOutputRef,
  HeatTimingPatch,
  NotificationSettings,
  HouseModeSetting,
  HouseModeSettings,
  OutdoorSettings,
  PresenceSettings,
  PresetName,
  Presets,
  QuietHours,
  RoomEntry,
  RoomPresets,
  Schedule,
  Season,
  SeasonOffPatch,
  SeasonOffSettings,
  SeasonSetting,
  SeasonSettings,
  SeasonStart,
  SensorRef,
  Settings,
  SetPoint,
  TemperaturePatch,
  VacationSettings,
  ValveEntry,
  Week,
  Weekday,
  WindowPatch,
  WindowSettings,
  WindowTarget,
} from "./model.ts";
import { ABSENCE_MODES, contactId, sensorId } from "./model.ts";
import { MAX_DAY_POINTS } from "./schedule.ts";

export const CONFIG_VERSION = 3;

/** A `rooms` key: a Home Assistant area id (a slug; old ones are 32 hex digits). */
export const AREA_ID_PATTERN = /^[a-z0-9_]{1,64}$/;

export type RawPresets = Readonly<{
  comfort?: number;
  eco?: number;
  frost?: number;
  boost?: number;
}>;

/** The `temperature` part of a window object; the keys of `RawWindow.temperature`. */
export type RawWindowTemperature = Readonly<{
  enabled?: boolean;
  /** 0.1 to 3 in steps of 0.1. */
  drop_c?: number;
  /** Whole minutes. */
  within_min?: number;
  end?: "fixed" | "stopped_falling";
  /** Whole minutes. */
  fixed_min?: number;
  /** Whole minutes. */
  still_min?: number;
  /** Whole minutes. */
  rejoin_min?: number;
}>;

/** Window settings: the house's in full, a room's sparse. Times are whole seconds or minutes. */
export type RawWindow = Readonly<{
  enabled?: boolean;
  action?: "frost_heat" | "off";
  /** A preset name or degrees. */
  target?: number | PresetName;
  open_debounce_s?: number;
  close_debounce_s?: number;
  contact_unavailable_min?: number;
  temperature?: RawWindowTemperature;
  /** Whole minutes, or `"none"`. */
  limit_min?: number | "none";
  after_limit?: "heat" | "stay";
  notify?: boolean;
  manual_change?: "resume_heating" | "ignore";
  valve_detection?: "off_when_watched" | "always_off" | "leave";
}>;

/** A season's first date, `"MM-DD"`. */
export type RawSeasonStart = Readonly<{ from: string; season: Season }>;

/** The outdoor gate's rule: the keys of `RawSeasons.outdoor`. */
export type RawOutdoor = Readonly<{
  /** `ha:weather.<id>` or `ha:sensor.<id>`. */
  source?: string;
  /** -10 to 25 in steps of 0.1. */
  threshold_c?: number;
  /** 0.5 to 10 in steps of 0.1. */
  hysteresis_c?: number;
  /** Whole hours, 1 to 72. */
  window_h?: number;
  method?: "average" | "min";
  fallback?: "on" | "off" | "keep";
}>;

export type RawSeasons = Readonly<{ starts?: readonly RawSeasonStart[]; outdoor?: RawOutdoor }>;

/** Season-off settings: the house's in full, a room's sparse. */
export type RawSeasonOff = Readonly<{
  action?: "frost_heat" | "off";
  /** A preset name or degrees. */
  target?: number | PresetName;
  manual_change?: "resume_heating" | "ignore";
}>;

/** Who counts as home: `ha:<entity id>` refs. */
export type RawPresence = Readonly<{
  trackers?: readonly string[];
  home_zones?: readonly string[];
  keep_home?: readonly string[];
}>;

export type RawAway = Readonly<{
  /** Whole minutes. */
  delay_min?: number;
  quiet_hours?: Readonly<{ from: string; to: string }>;
  /** A preset name or degrees. */
  target?: number | PresetName;
  notify?: boolean;
}>;

export type RawVacation = Readonly<{
  /** Whole hours, or `"off"`. */
  after_away_h?: number | "off";
  /** A preset name or degrees. */
  target?: number | PresetName;
}>;

export type RawHouseModes = Readonly<{
  presence?: RawPresence;
  away?: RawAway;
  vacation?: RawVacation;
  forced_until?: ForcedUntil;
}>;

/** What a schedule does in an absence mode: `"follow"`, `"ignore"`, a preset name or degrees. */
export type RawScheduleHouseModes = Readonly<
  Partial<Record<AbsenceMode, "follow" | "ignore" | number | PresetName>>
>;

export type RawContact = Readonly<{ ref: string }>;

export type RawHeatDemand = Readonly<{
  /** 0.1 to 2 in steps of 0.1. */
  threshold_c?: number;
  /** Whole minutes, 0 to 15. */
  running_debounce_min?: number;
}>;

/** The timing keys of `settings.heat_output` and of a network; whole numbers in the units named. */
export type RawHeatTiming = Readonly<{
  /** 1 to 20. */
  min_rooms?: number;
  /** 0 to 600. */
  on_delay_s?: number;
  /** 0 to 60. */
  min_on_min?: number;
  /** 0 to 60. */
  min_off_min?: number;
  /** 30 to 1440, not below min_on_min. */
  max_on_min?: number;
}>;

export type RawHeatOutputDefaults = RawHeatTiming &
  Readonly<{
    /** Whole minutes, 15 to 60. */
    stale_after_min?: number;
  }>;

/** `entity` is `ha:switch.<id>` or `ha:input_boolean.<id>`. */
export type RawHeatOutput = Readonly<{ entity: string; invert?: boolean }>;

export type RawHeatNetwork = RawHeatTiming &
  Readonly<{
    id: string;
    name: string;
    outputs?: readonly RawHeatOutput[];
    armed?: boolean;
  }>;

export type RawValveEntry = Readonly<{ heat_network?: string }>;

export type RawSettings = Readonly<{
  external_write_interval_min?: number;
  sensor_stale_min?: number;
  hold_writes?: boolean;
  timezone?: string;
  language?: "en" | "ru";
  override_end?: EndRule;
  /** Whole minutes. */
  override_duration_min?: number;
  window?: RawWindow;
  seasons?: RawSeasons;
  season_off?: RawSeasonOff;
  house_modes?: RawHouseModes;
  house_mode_change?: "resume_heating" | "ignore";
  child_lock?: ChildLockPolicy;
  heat_demand?: RawHeatDemand;
  frost_floor_c?: number;
  heat_network?: string;
  heat_output?: RawHeatOutputDefaults;
  notifications?: RawNotifications;
}>;

export type RawNotifications = Readonly<{
  enabled?: boolean;
  delay_min?: number;
  push?: readonly string[];
}>;

/** A day plan: "HH:MM" to a temperature or a preset name. */
export type RawDayPlan = Readonly<Record<string, number | PresetName>>;

/** A list of weekday names, or the single string `all`, `weekdays` or `weekend`. */
export type RawDays = string | readonly string[];

/** Days that share one day plan. */
export type RawWeekBlock = Readonly<{ days: RawDays; temperature: RawDayPlan }>;

/** What a schedule does in a season: `"default"`, `"off"` or a week of blocks. */
export type RawScheduleSeasons = Readonly<
  Partial<Record<Season, "default" | "off" | readonly RawWeekBlock[]>>
>;

export type RawSchedule = Readonly<{
  id: string;
  name: string;
  week: readonly RawWeekBlock[];
  seasons?: RawScheduleSeasons;
  house_modes?: RawScheduleHouseModes;
  child_lock?: ChildLockPolicy;
}>;

export type RawSensor = Readonly<{ ref: string; weight?: number }>;

/** A room entry; `schedule` absent: the room follows `default_schedule`. */
export type RawRoomEntry = Readonly<{
  schedule?: string;
  sensors?: readonly RawSensor[];
  presets?: RawPresets;
  override_end?: EndRule;
  /** Whole minutes. */
  override_duration_min?: number;
  contacts?: readonly RawContact[];
  window?: RawWindow;
  season_off?: RawSeasonOff;
  house_mode_change?: "resume_heating" | "ignore";
  child_lock?: ChildLockPolicy;
  heat_network?: string;
  heat_request?: "count" | "ignore";
}>;

/** `rooms` is keyed by Home Assistant area id. */
export type RawConfig = Readonly<{
  version: 3;
  settings?: RawSettings;
  presets?: RawPresets;
  schedules?: readonly RawSchedule[];
  default_schedule?: string;
  rooms?: Readonly<Record<string, RawRoomEntry>>;
  heat_networks?: readonly RawHeatNetwork[];
  /** Keyed by valve id, `<transport>:<address>`. */
  valves?: Readonly<Record<string, RawValveEntry>>;
}>;

const ID_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const HA_ENTITY_PATTERN = /^sensor\.[a-z0-9_]+$/;
const HA_OUTDOOR_PATTERN = /^(?:weather|sensor)\.[a-z0-9_]+$/;
const SEASON_DATE_PATTERN = /^(\d{2})-(\d{2})$/;
const HA_CONTACT_PATTERN = /^binary_sensor\.[a-z0-9_]+$/;
/** An id ending in `-<digits>` or `_<digits>` after something else. */
const NUMBERED_ID_PATTERN = /^.+[-_][0-9]+$/;
/** The part of a ref after `ha:`: `<domain>.<object id>`. */
const HA_REF_PATTERN = /^([a-z_]+)\.[a-z0-9_]+$/;
const TRACKER_DOMAINS: readonly string[] = [
  "person",
  "device_tracker",
  "group",
  "binary_sensor",
  "input_boolean",
];
const ZONE_DOMAINS: readonly string[] = ["zone"];
const KEEP_HOME_DOMAINS: readonly string[] = ["input_boolean", "binary_sensor", "switch"];
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const CONTROL_PATTERN = /\p{Cc}/u;
const HEAT_NETWORK_ID_PATTERN = /^[a-z0-9_]{1,32}$/;
/** The part of an output ref after `ha:`; the object id may not start with `heatmaster_`. */
const HEAT_OUTPUT_PATTERN = /^(?:switch|input_boolean)\.(?!heatmaster_)[a-z0-9_]+$/;
/** A `valves` key: `<transport>:<address>`, without spaces. */
const VALVE_ID_PATTERN = /^[^\s:]+:\S+$/;
const MAX_VALVE_ID_LENGTH = 128;

const MIN_TEMPERATURE = 4;
const MAX_TEMPERATURE = 35;
/** How many room entries a config may hold. */
export const MAX_ROOMS = 64;
const MAX_SCHEDULES = 64;
/** How many sensors a room entry may list. */
export const MAX_SENSORS = 16;
/** How many contacts a room entry may list. */
export const MAX_CONTACTS = 16;
/** The most start dates `settings.seasons.starts` holds. */
export const MAX_SEASON_STARTS = 24;
/** The most refs each of `presence.trackers`, `home_zones` and `keep_home` holds. */
export const MAX_PRESENCE_REFS = 32;
const MAX_NAME_LENGTH = 64;
const MAX_SENSOR_WEIGHT = 10;
const WEEKDAY_WORDS: readonly Weekday[] = WEEKDAYS;
const ALIASES: Readonly<Record<string, readonly Weekday[]>> = {
  all: WEEKDAYS,
  weekdays: ["mon", "tue", "wed", "thu", "fri"],
  weekend: ["sat", "sun"],
};
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_SECOND = 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MIDNIGHT = Temporal.PlainTime.from("00:00");

type Report = (path: string, code: string, message: string) => void;

/**
 * Brings an older document up to CONFIG_VERSION. Version 3 is the current one, so it returns the
 * document unchanged; older documents are refused by `validateConfig`, and only the stored file
 * is upgraded.
 */
export function migrateRaw(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return { ...raw };
}

type DayGroup = Readonly<{ days: readonly Weekday[] }>;

/** Groups the weekdays that share a key, in the order of each group's first day. */
function groupDays(keys: Readonly<Record<Weekday, string>>): readonly DayGroup[] {
  const groups = new Map<string, Weekday[]>();
  for (const day of WEEKDAYS) {
    const key = keys[day];
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [day]);
    else group.push(day);
  }
  return [...groups.values()].map((days) => ({ days }));
}

/** The `days` of a block: `all`, `weekdays`, `weekend`, or the day names in week order. */
function daysToRaw(days: readonly Weekday[]): RawDays {
  const same = (names: readonly Weekday[]): boolean =>
    days.length === names.length && names.every((name, i) => days[i] === name);
  if (same(WEEKDAYS)) return "all";
  if (same(ALIASES.weekdays ?? [])) return "weekdays";
  if (same(ALIASES.weekend ?? [])) return "weekend";
  return days;
}

function dayPlanKey(plan: readonly [string, number | PresetName][]): string {
  return JSON.stringify(plan);
}

/** A raw version 1 day as sorted `[time, value]` pairs; undefined when it is not well formed. */
function v1DayPlan(day: unknown): [string, number | PresetName][] | undefined {
  if (!isList(day)) return undefined;
  const plan: [string, number | PresetName][] = [];
  for (const item of day) {
    if (!isRecord(item) || typeof item.time !== "string") return undefined;
    const { temperature, preset } = item;
    let value: number | PresetName;
    if (typeof temperature === "number" && preset === undefined) value = temperature;
    else if (typeof preset === "string" && temperature === undefined) {
      const known = PRESET_NAMES.find((name) => name === preset);
      if (known === undefined) return undefined;
      value = known;
    } else return undefined;
    if (plan.some(([time]) => time === item.time)) return undefined;
    plan.push([item.time, value]);
  }
  return plan.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function v1WeekToBlocks(week: unknown): readonly RawWeekBlock[] | undefined {
  if (!isRecord(week)) return undefined;
  const plans = new Map<Weekday, [string, number | PresetName][]>();
  for (const day of WEEKDAYS) {
    const plan = v1DayPlan(week[day]);
    if (plan === undefined) return undefined;
    plans.set(day, plan);
  }
  const plan = (day: Weekday): [string, number | PresetName][] => plans.get(day) ?? [];
  const keys = Object.fromEntries(WEEKDAYS.map((day) => [day, dayPlanKey(plan(day))])) as Record<
    Weekday,
    string
  >;
  return groupDays(keys).map((group) => ({
    days: daysToRaw(group.days),
    temperature: Object.fromEntries(plan(group.days[0] ?? "mon")),
  }));
}

/**
 * Upgrades a stored version 1 config document (a week per schedule under `default_week`) to
 * version 2 (blocks of days under `week`). A schedule that is not well formed is left as it is, so
 * that validation reports it; any other document is returned unchanged.
 */
export function upgradeRawV1(raw: unknown): unknown {
  if (!isRecord(raw) || raw.version !== 1) return raw;
  const schedules = isList(raw.schedules)
    ? raw.schedules.map((schedule: unknown) => {
        if (!isRecord(schedule) || !Object.hasOwn(schedule, "default_week")) return schedule;
        const blocks = v1WeekToBlocks(schedule.default_week);
        if (blocks === undefined) return schedule;
        return {
          ...Object.fromEntries(Object.entries(schedule).filter(([key]) => key !== "default_week")),
          week: blocks,
        };
      })
    : raw.schedules;
  return { ...raw, version: 2, ...(schedules === undefined ? {} : { schedules }) };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function at(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

function atIndex(path: string, index: number): string {
  return `${path}[${String(index)}]`;
}

/** The value under `key`, or undefined when the key is absent or holds undefined. */
function read(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function typeInvalid(report: Report, path: string, expected: string): void {
  report(path, "type_invalid", `expected ${expected}`);
}

/** Stand-ins returned for a value that is not an object; they have no keys to complain about. */
const NOT_AN_OBJECT = new WeakSet<object>();

function asObject(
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

function requiredKey(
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

function parseId(report: Report, path: string, value: unknown): string {
  if (typeof value !== "string") {
    if (value !== undefined) typeInvalid(report, path, "a text");
    return "";
  }
  if (value.length < 1 || value.length > 32 || !ID_PATTERN.test(value)) {
    report(path, "id_invalid", "an id is a lowercase slug of 1 to 32 characters");
  }
  return value;
}

function parseName(report: Report, path: string, value: unknown): string {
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

function parseText(report: Report, path: string, value: unknown): string {
  if (typeof value !== "string") {
    if (value !== undefined) typeInvalid(report, path, "a text");
    return "";
  }
  return value;
}

function parseTemperature(report: Report, path: string, value: unknown): number {
  if (typeof value !== "number") {
    typeInvalid(report, path, "a number");
    return MIN_TEMPERATURE;
  }
  if (!(value >= MIN_TEMPERATURE && value <= MAX_TEMPERATURE && Number.isInteger(value * 2))) {
    report(path, "temperature_invalid", "a temperature is 4 to 35 in steps of 0.5");
  }
  return value;
}

const PRESET_KEYS: readonly string[] = PRESET_NAMES;

function parsePresetValues(
  report: Report,
  path: string,
  value: unknown,
): Partial<Record<PresetName, number>> {
  const obj = asObject(report, path, value, PRESET_KEYS);
  const out: Partial<Record<PresetName, number>> = {};
  for (const name of PRESET_NAMES) {
    const item = read(obj, name);
    if (item !== undefined) out[name] = parseTemperature(report, at(path, name), item);
  }
  return out;
}

function parseWholeMinutes(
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

/** The canonical id of a named IANA zone, or undefined for anything else (offsets, ISO strings). */
function canonicalTimezone(zone: string): string | undefined {
  if (zone === "" || zone.startsWith("+") || zone.startsWith("-")) return undefined;
  try {
    const id = Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone).timeZoneId;
    return id.toLowerCase() === zone.toLowerCase() ? id : undefined;
  } catch {
    return undefined;
  }
}

/** An end rule, or undefined when the key is missing (or reported). */
function parseEndRule(report: Report, path: string, value: unknown): EndRule | undefined {
  return optionalChoice(report, path, value, END_RULES, "override_end_unsupported");
}

/** A child-lock policy, or undefined when the key is missing (or reported). */
function parseChildLock(report: Report, path: string, value: unknown): ChildLockPolicy | undefined {
  return optionalChoice(report, path, value, CHILD_LOCK_POLICIES, "child_lock_unsupported");
}

/** Whole minutes of an override duration, or undefined when the key is missing. */
function parseOverrideMinutes(report: Report, path: string, value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const [min, max] = OVERRIDE_DURATION_RANGE_MS;
  return parseWholeMinutes(report, path, value, min / MS_PER_MINUTE, max / MS_PER_MINUTE, 0);
}

/** A whole number in `[min, max]`, or undefined when the key is missing. */
function optionalWhole(
  report: Report,
  path: string,
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  return parseWholeMinutes(report, path, value, min, max, min);
}

function optionalBoolean(report: Report, path: string, value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  typeInvalid(report, path, "true or false");
  return undefined;
}

/**
 * One of `choices`, or undefined when the key is missing (or reported; a text that is none of them
 * as `code`).
 */
function optionalChoice<T extends string>(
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
function optionalDuration(
  report: Report,
  path: string,
  value: unknown,
  range: readonly [number, number],
  unit: number,
): number | undefined {
  const n = optionalWhole(report, path, value, range[0], range[1]);
  return n === undefined ? undefined : n * unit;
}

function parseWindowTarget(report: Report, path: string, value: unknown): WindowTarget | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    return { kind: "celsius", celsius: parseTemperature(report, path, value) };
  }
  const preset = optionalChoice(report, path, value, PRESET_NAMES);
  return preset === undefined ? undefined : { kind: "preset", preset };
}

/** The drop, 0.1 to 3 in steps of 0.1. */
function parseDrop(report: Report, path: string, value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") {
    typeInvalid(report, path, "a number");
    return undefined;
  }
  const tenths = Math.round(value * 10);
  if (!(value >= 0.1 && value <= 3 && Math.abs(value * 10 - tenths) < 1e-9)) {
    report(path, "setting_out_of_range", "expected a number from 0.1 to 3 in steps of 0.1");
  }
  return value;
}

function parseLimit(report: Report, path: string, value: unknown): number | "none" | undefined {
  if (value === "none") return "none";
  return optionalDuration(report, path, value, [10, 1440], MS_PER_MINUTE);
}

function parseTemperaturePatch(report: Report, path: string, value: unknown): TemperaturePatch {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "enabled",
    "drop_c",
    "within_min",
    "end",
    "fixed_min",
    "still_min",
    "rejoin_min",
  ]);
  const minutes = (key: string, min: number, max: number): number | undefined =>
    optionalDuration(report, at(path, key), read(obj, key), [min, max], MS_PER_MINUTE);
  return {
    enabled: optionalBoolean(report, at(path, "enabled"), read(obj, "enabled")),
    dropC: parseDrop(report, at(path, "drop_c"), read(obj, "drop_c")),
    withinMs: minutes("within_min", 5, 120),
    end: optionalChoice(report, at(path, "end"), read(obj, "end"), WINDOW_ENDS),
    fixedMs: minutes("fixed_min", 5, 240),
    stillMs: minutes("still_min", 5, 120),
    rejoinMs: minutes("rejoin_min", 0, 240),
  };
}

/** The window keys a document holds; the ones missing stay undefined. */
function parseWindowPatch(report: Report, path: string, value: unknown): WindowPatch {
  if (value === undefined) return NO_WINDOW_PATCH;
  const obj = asObject(report, path, value, [
    "enabled",
    "action",
    "target",
    "open_debounce_s",
    "close_debounce_s",
    "contact_unavailable_min",
    "temperature",
    "limit_min",
    "after_limit",
    "notify",
    "manual_change",
    "valve_detection",
  ]);
  const key = (name: string): string => at(path, name);
  return {
    enabled: optionalBoolean(report, key("enabled"), read(obj, "enabled")),
    action: optionalChoice(report, key("action"), read(obj, "action"), WINDOW_ACTIONS),
    target: parseWindowTarget(report, key("target"), read(obj, "target")),
    openDebounceMs: optionalDuration(
      report,
      key("open_debounce_s"),
      read(obj, "open_debounce_s"),
      [0, 600],
      MS_PER_SECOND,
    ),
    closeDebounceMs: optionalDuration(
      report,
      key("close_debounce_s"),
      read(obj, "close_debounce_s"),
      [0, 1800],
      MS_PER_SECOND,
    ),
    contactUnavailableMs: optionalDuration(
      report,
      key("contact_unavailable_min"),
      read(obj, "contact_unavailable_min"),
      [1, 1440],
      MS_PER_MINUTE,
    ),
    temperature: parseTemperaturePatch(report, key("temperature"), read(obj, "temperature")),
    limitMs: parseLimit(report, key("limit_min"), read(obj, "limit_min")),
    afterLimit: optionalChoice(report, key("after_limit"), read(obj, "after_limit"), AFTER_LIMITS),
    notify: optionalBoolean(report, key("notify"), read(obj, "notify")),
    manualChange: optionalChoice(
      report,
      key("manual_change"),
      read(obj, "manual_change"),
      MANUAL_CHANGES,
    ),
    valveDetection: optionalChoice(
      report,
      key("valve_detection"),
      read(obj, "valve_detection"),
      VALVE_DETECTIONS,
    ),
  };
}

/** A date `"MM-DD"` of the year; undefined when it is no date (or is 29 February). */
function parseSeasonDate(value: string): Temporal.PlainMonthDay | undefined {
  const match = SEASON_DATE_PATTERN.exec(value);
  if (match === null) return undefined;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month === 2 && day === 29) return undefined;
  try {
    return Temporal.PlainMonthDay.from({ month, day }, { overflow: "reject" });
  } catch {
    return undefined;
  }
}

function seasonDateToRaw(date: Temporal.PlainMonthDay): string {
  return `${date.monthCode.slice(1)}-${String(date.day).padStart(2, "0")}`;
}

function parseSeasonStarts(report: Report, path: string, value: unknown): readonly SeasonStart[] {
  if (value === undefined) return DEFAULT_SEASON_SETTINGS.starts;
  if (!isList(value)) {
    typeInvalid(report, path, "a list");
    return DEFAULT_SEASON_SETTINGS.starts;
  }
  if (value.length < 1) report(path, "season_starts_empty", "at least one start date is needed");
  if (value.length > MAX_SEASON_STARTS) {
    report(path, "season_starts_too_many", `at most ${String(MAX_SEASON_STARTS)} start dates`);
  }
  const seen = new Set<string>();
  const starts: SeasonStart[] = [];
  value.forEach((item, index) => {
    const itemPath = atIndex(path, index);
    const obj = asObject(report, itemPath, item, ["from", "season"]);
    const fromPath = at(itemPath, "from");
    const rawFrom = requiredKey(report, itemPath, obj, "from");
    const rawSeason = requiredKey(report, itemPath, obj, "season");
    let from: Temporal.PlainMonthDay | undefined;
    if (typeof rawFrom === "string") {
      from = parseSeasonDate(rawFrom);
      if (from === undefined) {
        report(fromPath, "season_date_invalid", 'a start date is "MM-DD", never "02-29"');
      } else if (seen.has(rawFrom)) {
        report(fromPath, "season_date_duplicate", `"${rawFrom}" starts two seasons`);
      } else seen.add(rawFrom);
    } else if (rawFrom !== undefined) typeInvalid(report, fromPath, "a text");
    let season: Season | undefined;
    if (typeof rawSeason === "string") {
      season = SEASONS.find((name) => name === rawSeason);
      if (season === undefined) {
        report(
          at(itemPath, "season"),
          "season_unknown",
          `the season is ${SEASONS.map((name) => `"${name}"`).join(", ")}`,
        );
      }
    } else if (rawSeason !== undefined) typeInvalid(report, at(itemPath, "season"), "a text");
    if (from !== undefined && season !== undefined) starts.push({ from, season });
  });
  return starts;
}

/** A number in `[min, max]` that is a multiple of 0.1; undefined when the key is missing. */
function optionalTenths(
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

function parseOutdoor(report: Report, path: string, value: unknown): OutdoorSettings {
  const defaults = DEFAULT_SEASON_SETTINGS.outdoor;
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "source",
    "threshold_c",
    "hysteresis_c",
    "window_h",
    "method",
    "fallback",
  ]);
  let source: string | undefined;
  const sourcePath = at(path, "source");
  const rawSource = read(obj, "source");
  if (typeof rawSource === "string") {
    source = rawSource;
    if (!(rawSource.startsWith("ha:") && HA_OUTDOOR_PATTERN.test(rawSource.slice(3)))) {
      report(sourcePath, "outdoor_source_invalid", "a source is ha:weather.<id> or ha:sensor.<id>");
    }
  } else if (rawSource !== undefined) typeInvalid(report, sourcePath, "a text");
  const hours = optionalWhole(report, at(path, "window_h"), read(obj, "window_h"), 1, 72);
  return {
    source,
    thresholdC:
      optionalTenths(report, at(path, "threshold_c"), read(obj, "threshold_c"), -10, 25) ??
      defaults.thresholdC,
    hysteresisC:
      optionalTenths(report, at(path, "hysteresis_c"), read(obj, "hysteresis_c"), 0.5, 10) ??
      defaults.hysteresisC,
    windowMs: hours === undefined ? defaults.windowMs : hours * MS_PER_HOUR,
    method:
      optionalChoice(report, at(path, "method"), read(obj, "method"), OUTDOOR_METHODS) ??
      defaults.method,
    fallback:
      optionalChoice(report, at(path, "fallback"), read(obj, "fallback"), OUTDOOR_FALLBACKS) ??
      defaults.fallback,
  };
}

function parseSeasonSettings(report: Report, path: string, value: unknown): SeasonSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, ["starts", "outdoor"]);
  return {
    starts: parseSeasonStarts(report, at(path, "starts"), read(obj, "starts")),
    outdoor: parseOutdoor(report, at(path, "outdoor"), read(obj, "outdoor")),
  };
}

/** The season-off keys a document holds; the ones missing stay undefined. */
function parseSeasonOffPatch(report: Report, path: string, value: unknown): SeasonOffPatch {
  if (value === undefined) return NO_SEASON_OFF_PATCH;
  const obj = asObject(report, path, value, ["action", "target", "manual_change"]);
  const key = (name: string): string => at(path, name);
  return {
    action: optionalChoice(report, key("action"), read(obj, "action"), SEASON_OFF_ACTIONS),
    target: parseWindowTarget(report, key("target"), read(obj, "target")),
    manualChange: optionalChoice(
      report,
      key("manual_change"),
      read(obj, "manual_change"),
      MANUAL_CHANGES,
    ),
  };
}

/** `ha:<domain>.<id>` with the domain one of `domains`. */
function validRef(value: string, domains: readonly string[]): boolean {
  if (!value.startsWith("ha:")) return false;
  const match = HA_REF_PATTERN.exec(value.slice(3));
  return match !== null && domains.includes(match[1] ?? "");
}

/** A list of refs: each of an allowed domain, no duplicates, at most `MAX_PRESENCE_REFS`. */
function parseRefs(
  report: Report,
  path: string,
  value: unknown,
  domains: readonly string[],
  code: string,
  message: string,
): readonly string[] {
  if (value === undefined) return [];
  if (!isList(value)) {
    typeInvalid(report, path, "a list");
    return [];
  }
  if (value.length > MAX_PRESENCE_REFS) {
    report(path, "presence_refs_too_many", `at most ${String(MAX_PRESENCE_REFS)} entries`);
  }
  const seen = new Set<string>();
  const refs: string[] = [];
  value.forEach((item, index) => {
    const itemPath = atIndex(path, index);
    if (typeof item !== "string") {
      typeInvalid(report, itemPath, "a text");
      return;
    }
    if (!validRef(item, domains)) {
      report(itemPath, code, message);
      return;
    }
    if (seen.has(item)) {
      report(itemPath, "presence_ref_duplicate", `"${item}" is listed twice`);
      return;
    }
    seen.add(item);
    refs.push(item);
  });
  return refs;
}

function parsePresence(report: Report, path: string, value: unknown): PresenceSettings {
  const defaults = DEFAULT_HOUSE_MODES.presence;
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "trackers",
    "home_zones",
    "keep_home",
  ]);
  const zones = read(obj, "home_zones");
  return {
    trackers: parseRefs(
      report,
      at(path, "trackers"),
      read(obj, "trackers"),
      TRACKER_DOMAINS,
      "tracker_ref_invalid",
      "a tracker is ha:person.<id>, ha:device_tracker.<id>, ha:group.<id>, ha:binary_sensor.<id> or ha:input_boolean.<id>",
    ),
    homeZones:
      zones === undefined
        ? defaults.homeZones
        : parseRefs(
            report,
            at(path, "home_zones"),
            zones,
            ZONE_DOMAINS,
            "zone_ref_invalid",
            "a home zone is ha:zone.<id>",
          ),
    keepHome: parseRefs(
      report,
      at(path, "keep_home"),
      read(obj, "keep_home"),
      KEEP_HOME_DOMAINS,
      "keep_home_ref_invalid",
      "a keep-home entity is ha:input_boolean.<id>, ha:binary_sensor.<id> or ha:switch.<id>",
    ),
  };
}

/** A time of day `"HH:MM"`, or undefined (reported as `quiet_hours_invalid`). */
function parseQuietTime(
  report: Report,
  path: string,
  value: unknown,
): Temporal.PlainTime | undefined {
  if (typeof value !== "string") {
    typeInvalid(report, path, "a text");
    return undefined;
  }
  if (!TIME_PATTERN.test(value)) {
    report(path, "quiet_hours_invalid", 'a time is "HH:MM"');
    return undefined;
  }
  return Temporal.PlainTime.from(value);
}

function parseQuietHours(report: Report, path: string, value: unknown): QuietHours | undefined {
  if (value === undefined) return undefined;
  const obj = asObject(report, path, value, ["from", "to"]);
  const from = parseQuietTime(report, at(path, "from"), requiredKey(report, path, obj, "from"));
  const to = parseQuietTime(report, at(path, "to"), requiredKey(report, path, obj, "to"));
  if (from === undefined || to === undefined) return undefined;
  if (from.equals(to)) {
    report(path, "quiet_hours_invalid", "the quiet hours start and end at different times");
    return undefined;
  }
  return { from, to };
}

function parseAway(report: Report, path: string, value: unknown): AwaySettings {
  const defaults = DEFAULT_HOUSE_MODES.away;
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "delay_min",
    "quiet_hours",
    "target",
    "notify",
  ]);
  const delay = optionalDuration(
    report,
    at(path, "delay_min"),
    read(obj, "delay_min"),
    [0, 240],
    MS_PER_MINUTE,
  );
  return {
    delayMs: delay ?? defaults.delayMs,
    quietHours: parseQuietHours(report, at(path, "quiet_hours"), read(obj, "quiet_hours")),
    target: parseWindowTarget(report, at(path, "target"), read(obj, "target")) ?? defaults.target,
    notify: optionalBoolean(report, at(path, "notify"), read(obj, "notify")) ?? defaults.notify,
  };
}

function parseVacation(report: Report, path: string, value: unknown): VacationSettings {
  const defaults = DEFAULT_HOUSE_MODES.vacation;
  const obj = asObject(report, path, value === undefined ? {} : value, ["after_away_h", "target"]);
  const afterPath = at(path, "after_away_h");
  const rawAfter = read(obj, "after_away_h");
  const after =
    rawAfter === "off"
      ? undefined
      : (optionalDuration(report, afterPath, rawAfter, [1, 336], MS_PER_HOUR) ??
        defaults.afterAwayMs);
  return {
    afterAwayMs: after,
    target: parseWindowTarget(report, at(path, "target"), read(obj, "target")) ?? defaults.target,
  };
}

function parseHouseModes(report: Report, path: string, value: unknown): HouseModeSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "presence",
    "away",
    "vacation",
    "forced_until",
  ]);
  return {
    presence: parsePresence(report, at(path, "presence"), read(obj, "presence")),
    away: parseAway(report, at(path, "away"), read(obj, "away")),
    vacation: parseVacation(report, at(path, "vacation"), read(obj, "vacation")),
    forcedUntil:
      optionalChoice(report, at(path, "forced_until"), read(obj, "forced_until"), FORCED_UNTILS) ??
      DEFAULT_HOUSE_MODES.forcedUntil,
  };
}

function parseHeatDemand(report: Report, path: string, value: unknown): HeatDemandSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "threshold_c",
    "running_debounce_min",
  ]);
  return {
    thresholdC:
      optionalTenths(report, at(path, "threshold_c"), read(obj, "threshold_c"), 0.1, 2) ??
      DEFAULT_HEAT_DEMAND.thresholdC,
    runningDebounceMs:
      parseWholeMinutes(
        report,
        at(path, "running_debounce_min"),
        read(obj, "running_debounce_min"),
        0,
        15,
        DEFAULT_HEAT_DEMAND.runningDebounceMs / MS_PER_MINUTE,
      ) * MS_PER_MINUTE,
  };
}

const HEAT_TIMING_KEYS: readonly string[] = [
  "min_rooms",
  "on_delay_s",
  "min_on_min",
  "min_off_min",
  "max_on_min",
];

/** The timing keys of an object, each a whole number in its range or undefined when missing. */
function parseHeatTimingPatch(
  report: Report,
  path: string,
  obj: Readonly<Record<string, unknown>>,
): HeatTimingPatch {
  const ms = (value: number | undefined, unit: number): number | undefined =>
    value === undefined ? undefined : value * unit;
  return {
    minRooms: optionalWhole(report, at(path, "min_rooms"), read(obj, "min_rooms"), 1, 20),
    onDelayMs: ms(
      optionalWhole(report, at(path, "on_delay_s"), read(obj, "on_delay_s"), 0, 600),
      MS_PER_SECOND,
    ),
    minOnMs: ms(
      optionalWhole(report, at(path, "min_on_min"), read(obj, "min_on_min"), 0, 60),
      MS_PER_MINUTE,
    ),
    minOffMs: ms(
      optionalWhole(report, at(path, "min_off_min"), read(obj, "min_off_min"), 0, 60),
      MS_PER_MINUTE,
    ),
    maxOnMs: ms(
      optionalWhole(report, at(path, "max_on_min"), read(obj, "max_on_min"), 30, 1440),
      MS_PER_MINUTE,
    ),
  };
}

function parseHeatOutputDefaults(report: Report, path: string, value: unknown): HeatOutputDefaults {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    ...HEAT_TIMING_KEYS,
    "stale_after_min",
  ]);
  const patch = parseHeatTimingPatch(report, path, obj);
  const defaults = DEFAULT_HEAT_OUTPUT;
  const stale = optionalWhole(
    report,
    at(path, "stale_after_min"),
    read(obj, "stale_after_min"),
    15,
    240,
  );
  const out: HeatOutputDefaults = {
    minRooms: patch.minRooms ?? defaults.minRooms,
    onDelayMs: patch.onDelayMs ?? defaults.onDelayMs,
    minOnMs: patch.minOnMs ?? defaults.minOnMs,
    minOffMs: patch.minOffMs ?? defaults.minOffMs,
    maxOnMs: patch.maxOnMs ?? defaults.maxOnMs,
    staleAfterMs: stale === undefined ? defaults.staleAfterMs : stale * MS_PER_MINUTE,
  };
  if (out.maxOnMs < out.minOnMs) {
    report(
      at(path, "max_on_min"),
      "heat_output_times_invalid",
      "max_on_min may not be below min_on_min",
    );
  }
  return out;
}

const NOTIFY_SERVICE_PATTERN = /^notify\.[a-z0-9_]+$/;

function parseNotifications(report: Report, path: string, value: unknown): NotificationSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "enabled",
    "delay_min",
    "push",
  ]);
  const defaults = DEFAULT_NOTIFICATIONS;
  const delay = optionalWhole(report, at(path, "delay_min"), read(obj, "delay_min"), 0, 60);
  const push: string[] = [];
  const rawPush = read(obj, "push");
  if (Array.isArray(rawPush)) {
    rawPush.forEach((item: unknown, index) => {
      const itemPath = atIndex(at(path, "push"), index);
      if (typeof item !== "string") typeInvalid(report, itemPath, "a text");
      else if (!NOTIFY_SERVICE_PATTERN.test(item)) {
        report(
          itemPath,
          "type_invalid",
          "expected a notify service such as notify.mobile_app_phone",
        );
      } else if (push.includes(item)) {
        report(itemPath, "notify_service_duplicate", `"${item}" is listed twice`);
      } else push.push(item);
    });
  } else if (rawPush !== undefined) typeInvalid(report, at(path, "push"), "a list");
  return {
    enabled: optionalBoolean(report, at(path, "enabled"), read(obj, "enabled")) ?? defaults.enabled,
    delayMs: delay === undefined ? defaults.delayMs : delay * MS_PER_MINUTE,
    push,
  };
}

function parseSettings(report: Report, path: string, value: unknown): Settings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "external_write_interval_min",
    "sensor_stale_min",
    "hold_writes",
    "timezone",
    "language",
    "override_end",
    "override_duration_min",
    "window",
    "seasons",
    "season_off",
    "house_modes",
    "house_mode_change",
    "child_lock",
    "heat_demand",
    "frost_floor_c",
    "heat_network",
    "heat_output",
    "notifications",
  ]);
  const interval = parseWholeMinutes(
    report,
    at(path, "external_write_interval_min"),
    read(obj, "external_write_interval_min"),
    1,
    60,
    DEFAULT_SETTINGS.externalWriteIntervalMs / MS_PER_MINUTE,
  );
  const stale = parseWholeMinutes(
    report,
    at(path, "sensor_stale_min"),
    read(obj, "sensor_stale_min"),
    10,
    1440,
    DEFAULT_SETTINGS.sensorStaleAfterMs / MS_PER_MINUTE,
  );

  let holdWrites = DEFAULT_SETTINGS.holdWrites;
  const hold = read(obj, "hold_writes");
  if (typeof hold === "boolean") holdWrites = hold;
  else if (hold !== undefined) typeInvalid(report, at(path, "hold_writes"), "true or false");

  let timezone: string | undefined;
  const zone = read(obj, "timezone");
  if (typeof zone === "string") {
    timezone = canonicalTimezone(zone);
    if (timezone === undefined)
      report(at(path, "timezone"), "timezone_invalid", "unknown time zone");
  } else if (zone !== undefined) typeInvalid(report, at(path, "timezone"), "a text");

  let language = DEFAULT_SETTINGS.language;
  const lang = read(obj, "language");
  if (lang === "en" || lang === "ru") language = lang;
  else if (typeof lang === "string") {
    report(at(path, "language"), "language_unsupported", 'the language is "en" or "ru"');
  } else if (lang !== undefined) typeInvalid(report, at(path, "language"), "a text");

  const overrideEnd = parseEndRule(report, at(path, "override_end"), read(obj, "override_end"));
  const overrideMinutes = parseOverrideMinutes(
    report,
    at(path, "override_duration_min"),
    read(obj, "override_duration_min"),
  );
  const window = mergeWindow(
    DEFAULT_WINDOW_SETTINGS,
    parseWindowPatch(report, at(path, "window"), read(obj, "window")),
  );
  const seasons = parseSeasonSettings(report, at(path, "seasons"), read(obj, "seasons"));
  const seasonOff = mergeSeasonOff(
    DEFAULT_SEASON_OFF,
    parseSeasonOffPatch(report, at(path, "season_off"), read(obj, "season_off")),
  );

  const houseModes = parseHouseModes(report, at(path, "house_modes"), read(obj, "house_modes"));
  const houseModeChange = optionalChoice(
    report,
    at(path, "house_mode_change"),
    read(obj, "house_mode_change"),
    MANUAL_CHANGES,
  );
  const childLock = parseChildLock(report, at(path, "child_lock"), read(obj, "child_lock"));
  const heatDemand = parseHeatDemand(report, at(path, "heat_demand"), read(obj, "heat_demand"));
  const frostFloorC =
    optionalTenths(report, at(path, "frost_floor_c"), read(obj, "frost_floor_c"), 3, 10) ??
    DEFAULT_FROST_FLOOR_C;
  const rawHeatNetwork = read(obj, "heat_network");
  const heatNetwork =
    rawHeatNetwork === undefined
      ? undefined
      : parseText(report, at(path, "heat_network"), rawHeatNetwork);
  const heatOutput = parseHeatOutputDefaults(
    report,
    at(path, "heat_output"),
    read(obj, "heat_output"),
  );
  const notifications = parseNotifications(
    report,
    at(path, "notifications"),
    read(obj, "notifications"),
  );

  return {
    externalWriteIntervalMs: interval * MS_PER_MINUTE,
    sensorStaleAfterMs: stale * MS_PER_MINUTE,
    holdWrites,
    timezone,
    language,
    overrideEnd: overrideEnd ?? DEFAULT_SETTINGS.overrideEnd,
    overrideDurationMs:
      overrideMinutes === undefined
        ? DEFAULT_SETTINGS.overrideDurationMs
        : overrideMinutes * MS_PER_MINUTE,
    window,
    seasons,
    seasonOff,
    houseModes,
    houseModeChange: houseModeChange ?? DEFAULT_SETTINGS.houseModeChange,
    childLock: childLock ?? DEFAULT_SETTINGS.childLock,
    heatDemand,
    frostFloorC,
    heatNetwork: typeof rawHeatNetwork === "string" ? heatNetwork : undefined,
    heatOutput,
    notifications,
  };
}

function timeKeyMessage(key: string): string {
  return /^(0|[1-9]\d*)$/.test(key)
    ? `the key "${key}" is not a time; an unquoted 07:00 is read as a number, write "HH:MM" in quotes`
    : 'a time is "HH:MM"';
}

function parseDayPlan(report: Report, path: string, value: unknown): readonly SetPoint[] {
  if (value === undefined) return [];
  if (!isRecord(value)) {
    typeInvalid(report, path, 'an object of "HH:MM" times');
    return [];
  }
  const keys = Object.keys(value);
  if (keys.length < 1 || keys.length > MAX_DAY_POINTS) {
    report(path, "set_point_count", "a day has 1 to 6 set points");
  }
  const points: SetPoint[] = [];
  let timesValid = true;
  for (const key of keys) {
    const keyPath = at(path, key);
    if (!TIME_PATTERN.test(key)) {
      report(keyPath, "time_invalid", timeKeyMessage(key));
      timesValid = false;
      continue;
    }
    const time = Temporal.PlainTime.from(key);
    const item = value[key];
    if (typeof item === "number") {
      points.push({
        time,
        preset: undefined,
        temperature: parseTemperature(report, keyPath, item),
      });
    } else if (typeof item === "string") {
      const known = PRESET_NAMES.find((name) => name === item);
      if (known === undefined) report(keyPath, "preset_unknown", "unknown preset name");
      else points.push({ time, preset: known, temperature: undefined });
    } else typeInvalid(report, keyPath, "a number or a preset name");
  }
  points.sort((a, b) => Temporal.PlainTime.compare(a.time, b.time));
  const first = points[0];
  if (timesValid && first !== undefined && !first.time.equals(MIDNIGHT)) {
    report(
      at(path, first.time.toString({ smallestUnit: "minute" })),
      "first_set_point_not_midnight",
      "the first set point is 00:00",
    );
  }
  return points;
}

/**
 * The weekdays a `days` value names, in the order written: a list of day names, or the single
 * string `all`, `weekdays` or `weekend`. Undefined when it is not usable.
 */
function parseDays(report: Report, path: string, value: unknown): readonly Weekday[] | undefined {
  if (isList(value)) {
    if (value.length < 1) {
      report(path, "days_empty", "a block needs at least one day");
      return undefined;
    }
    const days: Weekday[] = [];
    const state = { usable: true };
    value.forEach((item, index) => {
      const itemPath = atIndex(path, index);
      if (typeof item !== "string") {
        typeInvalid(report, itemPath, "a day name");
        state.usable = false;
        return;
      }
      const day = WEEKDAY_WORDS.find((name) => name === item);
      if (day === undefined) {
        report(itemPath, "day_invalid", `unknown day "${item}"; use mon to sun`);
        state.usable = false;
      } else days.push(day);
    });
    return state.usable ? days : undefined;
  }
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    typeInvalid(report, path, "a list of day names, all, weekdays or weekend");
    return undefined;
  }
  const alias = Object.hasOwn(ALIASES, value) ? ALIASES[value] : undefined;
  if (alias === undefined) {
    report(
      path,
      "day_invalid",
      `"${value}" is not all, weekdays or weekend; list single days as [mon, tue, ...]`,
    );
    return undefined;
  }
  return alias;
}

function parseWeek(report: Report, path: string, value: unknown): Week {
  const week: Record<Weekday, readonly SetPoint[]> = {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  };
  if (value === undefined) return week;
  if (!isList(value)) {
    typeInvalid(report, path, "a list");
    return week;
  }
  if (value.length < 1) {
    report(path, "week_empty", "a week needs at least one block of days");
    return week;
  }
  const covered = new Set<Weekday>();
  const owner = new Map<Weekday, number>();
  const blocks: { path: string; days: readonly Weekday[] }[] = [];
  const state = { complete: true };
  value.forEach((item, index) => {
    const blockPath = atIndex(path, index);
    const obj = asObject(report, blockPath, item, ["days", "temperature"]);
    const daysPath = at(blockPath, "days");
    const rawDays = requiredKey(report, blockPath, obj, "days");
    const days = parseDays(report, daysPath, rawDays);
    const plan = parseDayPlan(
      report,
      at(blockPath, "temperature"),
      requiredKey(report, blockPath, obj, "temperature"),
    );
    if (days === undefined) {
      state.complete = false;
      return;
    }
    const repeated = days.filter((day, i) => days.indexOf(day) !== i);
    if (repeated.length > 0) {
      const names = [...new Set(repeated)].join(", ");
      report(daysPath, "day_repeated", `listed twice in this block: ${names}`);
      state.complete = false;
    }
    blocks.push({ path: blockPath, days });
    for (const day of days) {
      covered.add(day);
      owner.set(day, blocks.length - 1);
      week[day] = plan;
    }
  });
  blocks.forEach((block, index) => {
    if (block.days.every((day) => owner.get(day) !== index)) {
      report(block.path, "block_unused", "later blocks override every day of this block");
    }
  });
  if (state.complete) {
    for (const day of WEEKDAYS) {
      if (!covered.has(day)) report(path, "day_missing", `missing weekday "${day}"`);
    }
  }
  return week;
}

function parseList(report: Report, path: string, value: unknown, max: number): readonly unknown[] {
  if (value === undefined) return [];
  if (!isList(value)) {
    typeInvalid(report, path, "a list");
    return [];
  }
  if (value.length > max) report(path, "too_many", `at most ${String(max)} entries`);
  return value;
}

/** The seasons a schedule sets; a missing key is not in the result. */
function parseScheduleSeasons(
  report: Report,
  path: string,
  value: unknown,
): Readonly<Partial<Record<Season, SeasonSetting>>> {
  if (value === undefined) return {};
  const obj = asObject(report, path, value, SEASONS);
  const out: Partial<Record<Season, SeasonSetting>> = {};
  for (const season of SEASONS) {
    const raw = read(obj, season);
    if (raw === undefined) continue;
    const seasonPath = at(path, season);
    if (raw === "default" || raw === "off") out[season] = { kind: raw };
    else if (isList(raw)) out[season] = { kind: "week", week: parseWeek(report, seasonPath, raw) };
    else {
      report(
        seasonPath,
        "season_setting_invalid",
        'a season is "default", "off" or a list of blocks of days',
      );
    }
  }
  return out;
}

/** The absence-mode settings a schedule sets; a missing key is not in the result. */
function parseScheduleHouseModes(
  report: Report,
  path: string,
  value: unknown,
): Readonly<Partial<Record<AbsenceMode, HouseModeSetting>>> {
  if (value === undefined) return {};
  const obj = asObject(report, path, value, ABSENCE_MODES);
  const out: Partial<Record<AbsenceMode, HouseModeSetting>> = {};
  for (const mode of ABSENCE_MODES) {
    const raw = read(obj, mode);
    if (raw === undefined) continue;
    const modePath = at(path, mode);
    if (raw === "follow" || raw === "ignore") out[mode] = { kind: raw };
    else if (typeof raw === "number") {
      out[mode] = {
        kind: "target",
        target: { kind: "celsius", celsius: parseTemperature(report, modePath, raw) },
      };
    } else if (typeof raw === "string") {
      const preset = PRESET_NAMES.find((name) => name === raw);
      if (preset === undefined) {
        report(
          modePath,
          "house_mode_setting_invalid",
          'a house-mode setting is "follow", "ignore", a preset name or degrees',
        );
      } else out[mode] = { kind: "target", target: { kind: "preset", preset } };
    } else typeInvalid(report, modePath, "a text or a number");
  }
  return out;
}

function parseSchedules(
  report: Report,
  path: string,
  value: unknown,
): Readonly<{ schedules: readonly Schedule[]; ids: ReadonlySet<string>; complete: boolean }> {
  const list = parseList(report, path, value, MAX_SCHEDULES);
  const ids = new Set<string>();
  const labelIds = new Set<string>();
  const names = new Set<string>();
  let complete = isList(value) || value === undefined;
  const schedules = list.map((item, index): Schedule => {
    const itemPath = atIndex(path, index);
    const obj = asObject(report, itemPath, item, [
      "id",
      "name",
      "week",
      "seasons",
      "house_modes",
      "child_lock",
    ]);
    const rawId = requiredKey(report, itemPath, obj, "id");
    const id = parseId(report, at(itemPath, "id"), rawId);
    if (typeof rawId !== "string") complete = false;
    else if (ids.has(id))
      report(at(itemPath, "id"), "id_duplicate", `duplicate schedule id "${id}"`);
    else {
      ids.add(id);
      // Home Assistant slugs a label's name into its id, so "-" and "_" give one label.
      const labelId = scheduleLabelId(id);
      if (NUMBERED_ID_PATTERN.test(id)) {
        // Home Assistant numbers a label whose id is taken (`_2`): such ids are always foreign.
        report(
          at(itemPath, "id"),
          "schedule_id_reserved",
          "a schedule id may not end in a dash or underscore followed by digits",
        );
      } else if (labelIds.has(labelId)) {
        report(
          at(itemPath, "id"),
          "label_id_duplicate",
          `another schedule id gives the label id "${labelId}"`,
        );
      } else labelIds.add(labelId);
    }
    const rawName = requiredKey(report, itemPath, obj, "name");
    const name = parseName(report, at(itemPath, "name"), rawName);
    if (typeof rawName === "string") {
      // Home Assistant label names are unique ignoring case.
      const folded = rawName.toLowerCase();
      if (names.has(folded)) {
        report(at(itemPath, "name"), "name_duplicate", `another schedule is named "${rawName}"`);
      } else names.add(folded);
    }
    const defaultWeek = parseWeek(
      report,
      at(itemPath, "week"),
      requiredKey(report, itemPath, obj, "week"),
    );
    const seasons = parseScheduleSeasons(report, at(itemPath, "seasons"), read(obj, "seasons"));
    const houseModes = parseScheduleHouseModes(
      report,
      at(itemPath, "house_modes"),
      read(obj, "house_modes"),
    );
    const childLock = parseChildLock(report, at(itemPath, "child_lock"), read(obj, "child_lock"));
    return { id, name, defaultWeek, seasons, houseModes, childLock };
  });
  return { schedules, ids, complete };
}

function parseSensor(report: Report, path: string, value: unknown): SensorRef {
  const obj = asObject(report, path, value, ["ref", "weight"]);
  const refPath = at(path, "ref");
  const rawRef = requiredKey(report, path, obj, "ref");
  let ref = "";
  if (typeof rawRef === "string") {
    ref = rawRef;
    if (!(rawRef.startsWith("ha:") && HA_ENTITY_PATTERN.test(rawRef.slice(3)))) {
      report(refPath, "sensor_ref_invalid", "a sensor is ha:sensor.<id>");
    }
  } else if (rawRef !== undefined) typeInvalid(report, refPath, "a text");

  let weight = 1;
  const rawWeight = read(obj, "weight");
  if (typeof rawWeight === "number") {
    if (!(rawWeight > 0 && rawWeight <= MAX_SENSOR_WEIGHT)) {
      report(at(path, "weight"), "weight_invalid", "a weight is above 0 and at most 10");
    }
    weight = rawWeight;
  } else if (rawWeight !== undefined) typeInvalid(report, at(path, "weight"), "a number");
  return { ref, weight };
}

function parseSensors(report: Report, path: string, value: unknown): readonly SensorRef[] {
  const list = parseList(report, path, value, MAX_SENSORS);
  const seen = new Set<string>();
  return list.map((item, index) => {
    const itemPath = atIndex(path, index);
    let faults = 0;
    const sensor = parseSensor(
      (p, code, message) => {
        if (p === itemPath || p.endsWith(".ref")) faults += 1;
        report(p, code, message);
      },
      itemPath,
      item,
    );
    if (faults === 0) {
      const id = sensorId(sensor);
      if (seen.has(id)) {
        report(at(itemPath, "ref"), "sensor_duplicate", `sensor "${id}" is listed twice`);
      } else seen.add(id);
    }
    return sensor;
  });
}

function parseContact(report: Report, path: string, value: unknown): ContactRef {
  const obj = asObject(report, path, value, ["ref"]);
  const refPath = at(path, "ref");
  const rawRef = requiredKey(report, path, obj, "ref");
  let ref = "";
  if (typeof rawRef === "string") {
    ref = rawRef;
    if (!(rawRef.startsWith("ha:") && HA_CONTACT_PATTERN.test(rawRef.slice(3)))) {
      report(refPath, "contact_ref_invalid", "a contact is ha:binary_sensor.<id>");
    }
  } else if (rawRef !== undefined) typeInvalid(report, refPath, "a text");
  return { ref };
}

function parseContacts(report: Report, path: string, value: unknown): readonly ContactRef[] {
  const list = parseList(report, path, value, MAX_CONTACTS);
  const seen = new Set<string>();
  return list.map((item, index) => {
    const itemPath = atIndex(path, index);
    let faults = 0;
    const contact = parseContact(
      (p, code, message) => {
        if (p === itemPath || p.endsWith(".ref")) faults += 1;
        report(p, code, message);
      },
      itemPath,
      item,
    );
    if (faults === 0) {
      const id = contactId(contact);
      if (seen.has(id)) {
        report(at(itemPath, "ref"), "contact_duplicate", `contact "${id}" is listed twice`);
      } else seen.add(id);
    }
    return contact;
  });
}

function parseDefaultSchedule(
  report: Report,
  path: string,
  value: unknown,
  schedules: readonly Schedule[],
  scheduleIds: ReadonlySet<string>,
  schedulesComplete: boolean,
): string | undefined {
  if (value === undefined) {
    if (schedules.length > 0) {
      report(path, "key_missing", `missing required key "${path}"`);
    }
    return undefined;
  }
  const id = parseText(report, path, value);
  if (typeof value === "string" && schedulesComplete && !scheduleIds.has(id)) {
    report(path, "schedule_unknown", `no schedule "${id}"`);
  }
  return typeof value === "string" ? id : undefined;
}

function parseEntry(
  report: Report,
  path: string,
  value: unknown,
  scheduleIds: ReadonlySet<string>,
  schedulesComplete: boolean,
  networks: NetworkIds,
): RoomEntry {
  const obj = asObject(report, path, value, [
    "schedule",
    "sensors",
    "presets",
    "override_end",
    "override_duration_min",
    "contacts",
    "window",
    "season_off",
    "house_mode_change",
    "child_lock",
    "heat_network",
    "heat_request",
  ]);
  const rawSchedule = read(obj, "schedule");
  let scheduleId: string | undefined;
  if (rawSchedule !== undefined) {
    const schedulePath = at(path, "schedule");
    const id = parseText(report, schedulePath, rawSchedule);
    if (typeof rawSchedule === "string") {
      scheduleId = id;
      if (schedulesComplete && !scheduleIds.has(id)) {
        report(schedulePath, "schedule_unknown", `no schedule "${id}"`);
      }
    }
  }
  const sensors = parseSensors(report, at(path, "sensors"), read(obj, "sensors"));
  const rawPresets = read(obj, "presets");
  const partial = parsePresetValues(
    report,
    at(path, "presets"),
    rawPresets === undefined ? {} : rawPresets,
  );
  const presets: RoomPresets = {
    comfort: partial.comfort,
    eco: partial.eco,
    frost: partial.frost,
    boost: partial.boost,
  };
  const overrideEnd = parseEndRule(report, at(path, "override_end"), read(obj, "override_end"));
  const minutes = parseOverrideMinutes(
    report,
    at(path, "override_duration_min"),
    read(obj, "override_duration_min"),
  );
  return {
    scheduleId,
    sensors,
    presets,
    overrideEnd,
    overrideDurationMs: minutes === undefined ? undefined : minutes * MS_PER_MINUTE,
    contacts: parseContacts(report, at(path, "contacts"), read(obj, "contacts")),
    window: parseWindowPatch(report, at(path, "window"), read(obj, "window")),
    seasonOff: parseSeasonOffPatch(report, at(path, "season_off"), read(obj, "season_off")),
    houseModeChange: optionalChoice(
      report,
      at(path, "house_mode_change"),
      read(obj, "house_mode_change"),
      MANUAL_CHANGES,
    ),
    childLock: parseChildLock(report, at(path, "child_lock"), read(obj, "child_lock")),
    heatNetwork: parseNetworkRef(
      report,
      at(path, "heat_network"),
      read(obj, "heat_network"),
      networks,
    ),
    heatRequest: optionalChoice(
      report,
      at(path, "heat_request"),
      read(obj, "heat_request"),
      HEAT_REQUEST_MODES,
      "heat_request_unsupported",
    ),
  };
}

/** The entries, keyed by area id, in the document's order. */
function parseRooms(
  report: Report,
  path: string,
  value: unknown,
  scheduleIds: ReadonlySet<string>,
  schedulesComplete: boolean,
  networks: NetworkIds,
): ReadonlyMap<string, RoomEntry> {
  const rooms = new Map<string, RoomEntry>();
  if (value === undefined) return rooms;
  if (!isRecord(value)) {
    typeInvalid(report, path, "an object of area ids");
    return rooms;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_ROOMS) report(path, "too_many", `at most ${String(MAX_ROOMS)} entries`);
  for (const key of keys) {
    const entryPath = at(path, key);
    if (!AREA_ID_PATTERN.test(key)) {
      report(
        entryPath,
        "area_id_invalid",
        "a rooms key is a Home Assistant area id: 1 to 64 of a-z, 0-9 and _",
      );
    }
    rooms.set(
      key,
      parseEntry(report, entryPath, value[key], scheduleIds, schedulesComplete, networks),
    );
  }
  return rooms;
}

/** The configured network ids, and whether every network's id was read without a fault. */
type NetworkIds = Readonly<{ ids: ReadonlySet<string>; complete: boolean }>;

function parseNetworkRef(
  report: Report,
  path: string,
  value: unknown,
  networks: NetworkIds,
): string | undefined {
  if (value === undefined) return undefined;
  const id = parseText(report, path, value);
  if (typeof value !== "string") return undefined;
  if (networks.complete && !networks.ids.has(id)) {
    report(path, "heat_network_unknown", `no heat network "${id}"`);
  }
  return id;
}

function parseHeatOutputs(
  report: Report,
  path: string,
  value: unknown,
  seen: Set<string>,
): readonly HeatOutputRef[] {
  const list = parseList(report, path, value, MAX_HEAT_OUTPUTS);
  return list.map((item, index) => {
    const itemPath = atIndex(path, index);
    const obj = asObject(report, itemPath, item, ["entity", "invert"]);
    const entityPath = at(itemPath, "entity");
    const rawEntity = requiredKey(report, itemPath, obj, "entity");
    let entity = "";
    if (typeof rawEntity === "string") {
      entity = rawEntity;
      if (!(rawEntity.startsWith("ha:") && HEAT_OUTPUT_PATTERN.test(rawEntity.slice(3)))) {
        report(
          entityPath,
          "heat_output_entity_invalid",
          "an output is ha:switch.<id> or ha:input_boolean.<id>, not heatmaster_…",
        );
      } else if (seen.has(rawEntity)) {
        report(entityPath, "heat_output_entity_duplicate", `output "${rawEntity}" is listed twice`);
      } else seen.add(rawEntity);
    } else if (rawEntity !== undefined) typeInvalid(report, entityPath, "a text");
    const invert = optionalBoolean(report, at(itemPath, "invert"), read(obj, "invert")) ?? false;
    return { entity, invert };
  });
}

function parseHeatNetworks(
  report: Report,
  path: string,
  value: unknown,
): Readonly<{ networks: readonly HeatNetwork[]; ids: NetworkIds }> {
  const list = parseList(report, path, value, MAX_HEAT_NETWORKS);
  const ids = new Set<string>();
  const seenOutputs = new Set<string>();
  let complete = true;
  const networks = list.map((item, index): HeatNetwork => {
    const itemPath = atIndex(path, index);
    const obj = asObject(report, itemPath, item, [
      "id",
      "name",
      "outputs",
      "armed",
      ...HEAT_TIMING_KEYS,
    ]);
    const idPath = at(itemPath, "id");
    const rawId = requiredKey(report, itemPath, obj, "id");
    let id = "";
    if (typeof rawId === "string") {
      id = rawId;
      if (rawId === IMPLICIT_HEAT_NETWORK) {
        complete = false;
        report(idPath, "heat_network_id_reserved", `"${IMPLICIT_HEAT_NETWORK}" is reserved`);
      } else if (!HEAT_NETWORK_ID_PATTERN.test(rawId)) {
        complete = false;
        report(idPath, "heat_network_id_invalid", "an id is 1 to 32 of a-z, 0-9 and _");
      } else if (ids.has(rawId)) {
        complete = false;
        report(idPath, "heat_network_id_duplicate", `heat network "${rawId}" is listed twice`);
      } else ids.add(rawId);
    } else {
      complete = false;
      if (rawId !== undefined) typeInvalid(report, idPath, "a text");
    }

    const namePath = at(itemPath, "name");
    const rawName = requiredKey(report, itemPath, obj, "name");
    let name = "";
    if (typeof rawName === "string") {
      name = rawName;
      const length = Array.from(rawName).length;
      if (length < 1 || length > MAX_NAME_LENGTH || CONTROL_PATTERN.test(rawName)) {
        report(
          namePath,
          "heat_network_name_invalid",
          "a name is 1 to 64 characters without control characters",
        );
      }
    } else if (rawName !== undefined) typeInvalid(report, namePath, "a text");

    const outputs = parseHeatOutputs(
      report,
      at(itemPath, "outputs"),
      read(obj, "outputs"),
      seenOutputs,
    );
    const armed = optionalBoolean(report, at(itemPath, "armed"), read(obj, "armed")) ?? false;
    const timing = parseHeatTimingPatch(report, itemPath, obj);
    return { id, name, outputs, armed, timing };
  });
  return { networks, ids: { ids, complete } };
}

/** Reports a network whose resolved `max_on` falls below its resolved `min_on`. */
function checkNetworkTimes(
  report: Report,
  path: string,
  networks: readonly HeatNetwork[],
  defaults: HeatOutputDefaults,
): void {
  networks.forEach((network, index) => {
    const { minOnMs, maxOnMs } = network.timing;
    if (minOnMs === undefined && maxOnMs === undefined) return;
    if ((maxOnMs ?? defaults.maxOnMs) >= (minOnMs ?? defaults.minOnMs)) return;
    report(
      at(atIndex(path, index), maxOnMs === undefined ? "min_on_min" : "max_on_min"),
      "heat_output_times_invalid",
      "max_on_min may not be below min_on_min",
    );
  });
}

function parseValves(
  report: Report,
  path: string,
  value: unknown,
  networks: NetworkIds,
): ReadonlyMap<string, ValveEntry> {
  const valves = new Map<string, ValveEntry>();
  if (value === undefined) return valves;
  if (!isRecord(value)) {
    typeInvalid(report, path, "an object of valve ids");
    return valves;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_VALVE_ENTRIES) {
    report(path, "too_many", `at most ${String(MAX_VALVE_ENTRIES)} entries`);
  }
  for (const key of keys) {
    const entryPath = at(path, key);
    if (key.length > MAX_VALVE_ID_LENGTH || !VALVE_ID_PATTERN.test(key)) {
      report(
        entryPath,
        "valve_id_invalid",
        "a valves key is <transport>:<address>, without spaces, at most 128 characters",
      );
    }
    const obj = asObject(report, entryPath, value[key], ["heat_network"]);
    valves.set(key, {
      heatNetwork: parseNetworkRef(
        report,
        at(entryPath, "heat_network"),
        read(obj, "heat_network"),
        networks,
      ),
    });
  }
  return valves;
}

function versionMessage(version: unknown): string {
  const wanted = `the document version must be ${String(CONFIG_VERSION)}`;
  if (version === 1) {
    return `${wanted}: the week format changed (write each schedule's week as blocks of days), and rooms now come from Home Assistant areas`;
  }
  if (version === 2) {
    return `${wanted}: rooms now come from Home Assistant areas; list an entry per area id under rooms, with no valves`;
  }
  return wanted;
}

/** Turns a raw document into a Config; throws ConfigError listing every issue. */
export function validateConfig(raw: unknown): Config {
  if (!isRecord(raw)) {
    throw new ConfigError([
      { path: "", code: "type_invalid", message: "the document must be an object" },
    ]);
  }
  const doc = migrateRaw(raw);
  if (doc.version !== CONFIG_VERSION) {
    throw new ConfigError([
      { path: "version", code: "version_unsupported", message: versionMessage(doc.version) },
    ]);
  }

  const issues: ConfigIssue[] = [];
  const report: Report = (path, code, message) => {
    issues.push({ path, code, message });
  };
  asObject(report, "", doc, [
    "version",
    "settings",
    "presets",
    "schedules",
    "default_schedule",
    "rooms",
    "heat_networks",
    "valves",
  ]);

  const settings = parseSettings(report, "settings", read(doc, "settings"));
  const rawPresets = read(doc, "presets");
  const presetValues = parsePresetValues(
    report,
    "presets",
    rawPresets === undefined ? {} : rawPresets,
  );
  const presets: Presets = { ...DEFAULT_PRESETS, ...presetValues };
  const { schedules, ids, complete } = parseSchedules(report, "schedules", read(doc, "schedules"));
  const defaultScheduleId = parseDefaultSchedule(
    report,
    "default_schedule",
    read(doc, "default_schedule"),
    schedules,
    ids,
    complete,
  );
  const { networks: heatNetworks, ids: networkIds } = parseHeatNetworks(
    report,
    "heat_networks",
    read(doc, "heat_networks"),
  );
  checkNetworkTimes(report, "heat_networks", heatNetworks, settings.heatOutput);
  if (settings.heatNetwork !== undefined) {
    parseNetworkRef(report, "settings.heat_network", settings.heatNetwork, networkIds);
  }
  const rooms = parseRooms(report, "rooms", read(doc, "rooms"), ids, complete, networkIds);
  const valves = parseValves(report, "valves", read(doc, "valves"), networkIds);

  if (issues.length > 0) throw new ConfigError(issues);
  return { settings, presets, schedules, defaultScheduleId, rooms, heatNetworks, valves };
}

function setPointValue(point: SetPoint): number | PresetName {
  if (point.temperature !== undefined) return point.temperature;
  if (point.preset === undefined) throw new Error("a set point holds a preset or a temperature");
  return point.preset;
}

function weekToRaw(week: Week): readonly RawWeekBlock[] {
  const plans = Object.fromEntries(
    WEEKDAYS.map((day) => [
      day,
      week[day].map((point): [string, number | PresetName] => [
        point.time.toString({ smallestUnit: "minute" }),
        setPointValue(point),
      ]),
    ]),
  ) as Record<Weekday, [string, number | PresetName][]>;
  const keys = Object.fromEntries(WEEKDAYS.map((day) => [day, dayPlanKey(plans[day])])) as Record<
    Weekday,
    string
  >;
  return groupDays(keys).map((group) => ({
    days: daysToRaw(group.days),
    temperature: Object.fromEntries(plans[group.days[0] ?? "mon"]),
  }));
}

function presetsToRaw(presets: Readonly<Record<PresetName, number | undefined>>): RawPresets {
  const out: Partial<Record<PresetName, number>> = {};
  for (const name of PRESET_NAMES) {
    const value = presets[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** The keys of a window patch that are set; the temperature object only when one of its keys is. */
function windowPatchToRaw(patch: WindowPatch): RawWindow {
  const t = patch.temperature;
  const temperature: RawWindowTemperature = {
    ...(t.enabled === undefined ? {} : { enabled: t.enabled }),
    ...(t.dropC === undefined ? {} : { drop_c: t.dropC }),
    ...(t.withinMs === undefined ? {} : { within_min: t.withinMs / MS_PER_MINUTE }),
    ...(t.end === undefined ? {} : { end: t.end }),
    ...(t.fixedMs === undefined ? {} : { fixed_min: t.fixedMs / MS_PER_MINUTE }),
    ...(t.stillMs === undefined ? {} : { still_min: t.stillMs / MS_PER_MINUTE }),
    ...(t.rejoinMs === undefined ? {} : { rejoin_min: t.rejoinMs / MS_PER_MINUTE }),
  };
  return {
    ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
    ...(patch.action === undefined ? {} : { action: patch.action }),
    ...(patch.target === undefined ? {} : { target: windowTargetToRaw(patch.target) }),
    ...(patch.openDebounceMs === undefined
      ? {}
      : { open_debounce_s: patch.openDebounceMs / MS_PER_SECOND }),
    ...(patch.closeDebounceMs === undefined
      ? {}
      : { close_debounce_s: patch.closeDebounceMs / MS_PER_SECOND }),
    ...(patch.contactUnavailableMs === undefined
      ? {}
      : { contact_unavailable_min: patch.contactUnavailableMs / MS_PER_MINUTE }),
    ...(Object.keys(temperature).length === 0 ? {} : { temperature }),
    ...(patch.limitMs === undefined
      ? {}
      : { limit_min: patch.limitMs === "none" ? "none" : patch.limitMs / MS_PER_MINUTE }),
    ...(patch.afterLimit === undefined ? {} : { after_limit: patch.afterLimit }),
    ...(patch.notify === undefined ? {} : { notify: patch.notify }),
    ...(patch.manualChange === undefined ? {} : { manual_change: patch.manualChange }),
    ...(patch.valveDetection === undefined ? {} : { valve_detection: patch.valveDetection }),
  };
}

function contactToRaw(contact: ContactRef): RawContact {
  return { ref: contact.ref };
}

function windowTargetToRaw(target: WindowTarget): number | PresetName {
  return target.kind === "celsius" ? target.celsius : target.preset;
}

/** The house's window settings, every key written. */
function windowToRaw(window: WindowSettings): RawWindow {
  return windowPatchToRaw({ ...window, limitMs: window.limitMs ?? "none" });
}

function seasonOffPatchToRaw(patch: SeasonOffPatch): RawSeasonOff {
  return {
    ...(patch.action === undefined ? {} : { action: patch.action }),
    ...(patch.target === undefined ? {} : { target: windowTargetToRaw(patch.target) }),
    ...(patch.manualChange === undefined ? {} : { manual_change: patch.manualChange }),
  };
}

function seasonOffToRaw(seasonOff: SeasonOffSettings): RawSeasonOff {
  return seasonOffPatchToRaw(seasonOff);
}

function seasonsToRaw(seasons: SeasonSettings): RawSeasons {
  const { outdoor } = seasons;
  return {
    starts: seasons.starts.map((start) => ({
      from: seasonDateToRaw(start.from),
      season: start.season,
    })),
    outdoor: {
      ...(outdoor.source === undefined ? {} : { source: outdoor.source }),
      threshold_c: outdoor.thresholdC,
      hysteresis_c: outdoor.hysteresisC,
      window_h: outdoor.windowMs / MS_PER_HOUR,
      method: outdoor.method,
      fallback: outdoor.fallback,
    },
  };
}

function scheduleSeasonsToRaw(
  seasons: Readonly<Partial<Record<Season, SeasonSetting>>>,
): RawScheduleSeasons {
  const out: Partial<Record<Season, "default" | "off" | readonly RawWeekBlock[]>> = {};
  for (const season of SEASONS) {
    const setting = seasons[season];
    if (setting === undefined) continue;
    out[season] = setting.kind === "week" ? weekToRaw(setting.week) : setting.kind;
  }
  return out;
}

function houseModesToRaw(houseModes: HouseModeSettings): RawHouseModes {
  const { presence, away, vacation } = houseModes;
  return {
    presence: {
      trackers: [...presence.trackers],
      home_zones: [...presence.homeZones],
      keep_home: [...presence.keepHome],
    },
    away: {
      delay_min: away.delayMs / MS_PER_MINUTE,
      ...(away.quietHours === undefined
        ? {}
        : {
            quiet_hours: {
              from: away.quietHours.from.toString({ smallestUnit: "minute" }),
              to: away.quietHours.to.toString({ smallestUnit: "minute" }),
            },
          }),
      target: windowTargetToRaw(away.target),
      notify: away.notify,
    },
    vacation: {
      after_away_h: vacation.afterAwayMs === undefined ? "off" : vacation.afterAwayMs / MS_PER_HOUR,
      target: windowTargetToRaw(vacation.target),
    },
    forced_until: houseModes.forcedUntil,
  };
}

function scheduleHouseModesToRaw(
  houseModes: Readonly<Partial<Record<AbsenceMode, HouseModeSetting>>>,
): RawScheduleHouseModes {
  const out: Partial<Record<AbsenceMode, "follow" | "ignore" | number | PresetName>> = {};
  for (const mode of ABSENCE_MODES) {
    const setting = houseModes[mode];
    if (setting === undefined) continue;
    out[mode] = setting.kind === "target" ? windowTargetToRaw(setting.target) : setting.kind;
  }
  return out;
}

function sensorToRaw(sensor: SensorRef): RawSensor {
  return { ref: sensor.ref, weight: sensor.weight };
}

function heatTimingToRaw(timing: HeatTimingPatch): RawHeatTiming {
  return {
    ...(timing.minRooms === undefined ? {} : { min_rooms: timing.minRooms }),
    ...(timing.onDelayMs === undefined ? {} : { on_delay_s: timing.onDelayMs / MS_PER_SECOND }),
    ...(timing.minOnMs === undefined ? {} : { min_on_min: timing.minOnMs / MS_PER_MINUTE }),
    ...(timing.minOffMs === undefined ? {} : { min_off_min: timing.minOffMs / MS_PER_MINUTE }),
    ...(timing.maxOnMs === undefined ? {} : { max_on_min: timing.maxOnMs / MS_PER_MINUTE }),
  };
}

function heatNetworkToRaw(network: HeatNetwork): RawHeatNetwork {
  return {
    id: network.id,
    name: network.name,
    ...(network.outputs.length === 0
      ? {}
      : {
          outputs: network.outputs.map((output) => ({
            entity: output.entity,
            ...(output.invert ? { invert: true } : {}),
          })),
        }),
    ...(network.armed ? { armed: true } : {}),
    ...heatTimingToRaw(network.timing),
  };
}

function valveEntryToRaw(entry: ValveEntry): RawValveEntry {
  return entry.heatNetwork === undefined ? {} : { heat_network: entry.heatNetwork };
}

/** Leaves out a missing schedule, empty sensors, empty presets and missing override keys: an entry with none is `{}`. */
function entryToRaw(entry: RoomEntry): RawRoomEntry {
  const presets = presetsToRaw(entry.presets);
  const window = windowPatchToRaw(entry.window);
  const seasonOff = seasonOffPatchToRaw(entry.seasonOff);
  return {
    ...(entry.scheduleId === undefined ? {} : { schedule: entry.scheduleId }),
    ...(entry.sensors.length === 0 ? {} : { sensors: entry.sensors.map(sensorToRaw) }),
    ...(Object.keys(presets).length === 0 ? {} : { presets }),
    ...(entry.overrideEnd === undefined ? {} : { override_end: entry.overrideEnd }),
    ...(entry.overrideDurationMs === undefined
      ? {}
      : { override_duration_min: entry.overrideDurationMs / MS_PER_MINUTE }),
    ...(entry.contacts.length === 0 ? {} : { contacts: entry.contacts.map(contactToRaw) }),
    ...(Object.keys(window).length === 0 ? {} : { window }),
    ...(Object.keys(seasonOff).length === 0 ? {} : { season_off: seasonOff }),
    ...(entry.houseModeChange === undefined ? {} : { house_mode_change: entry.houseModeChange }),
    ...(entry.childLock === undefined ? {} : { child_lock: entry.childLock }),
    ...(entry.heatNetwork === undefined ? {} : { heat_network: entry.heatNetwork }),
    ...(entry.heatRequest === undefined ? {} : { heat_request: entry.heatRequest }),
  };
}

/** Defaults are left out of the raw document, so a config that never set them stays readable by 0.8.x. */
function notificationsAreDefault(n: NotificationSettings): boolean {
  const d = DEFAULT_NOTIFICATIONS;
  return n.enabled === d.enabled && n.delayMs === d.delayMs && n.push.length === 0;
}

/** The raw document of a Config; it holds only JSON types. */
export function configToRaw(config: Config): RawConfig {
  const { settings } = config;
  return {
    version: CONFIG_VERSION,
    settings: {
      external_write_interval_min: settings.externalWriteIntervalMs / MS_PER_MINUTE,
      sensor_stale_min: settings.sensorStaleAfterMs / MS_PER_MINUTE,
      hold_writes: settings.holdWrites,
      ...(settings.timezone === undefined ? {} : { timezone: settings.timezone }),
      language: settings.language,
      override_end: settings.overrideEnd,
      override_duration_min: settings.overrideDurationMs / MS_PER_MINUTE,
      window: windowToRaw(settings.window),
      seasons: seasonsToRaw(settings.seasons),
      season_off: seasonOffToRaw(settings.seasonOff),
      house_modes: houseModesToRaw(settings.houseModes),
      house_mode_change: settings.houseModeChange,
      child_lock: settings.childLock,
      heat_demand: {
        threshold_c: settings.heatDemand.thresholdC,
        running_debounce_min: settings.heatDemand.runningDebounceMs / MS_PER_MINUTE,
      },
      frost_floor_c: settings.frostFloorC,
      ...(settings.heatNetwork === undefined ? {} : { heat_network: settings.heatNetwork }),
      heat_output: {
        ...heatTimingToRaw(settings.heatOutput),
        stale_after_min: settings.heatOutput.staleAfterMs / MS_PER_MINUTE,
      },
      ...(notificationsAreDefault(settings.notifications)
        ? {}
        : {
            notifications: {
              enabled: settings.notifications.enabled,
              delay_min: settings.notifications.delayMs / MS_PER_MINUTE,
              push: settings.notifications.push,
            },
          }),
    },
    presets: presetsToRaw(config.presets),
    schedules: config.schedules.map((schedule) => ({
      id: schedule.id,
      name: schedule.name,
      week: weekToRaw(schedule.defaultWeek),
      ...(Object.keys(schedule.seasons).length === 0
        ? {}
        : { seasons: scheduleSeasonsToRaw(schedule.seasons) }),
      ...(Object.keys(schedule.houseModes).length === 0
        ? {}
        : { house_modes: scheduleHouseModesToRaw(schedule.houseModes) }),
      ...(schedule.childLock === undefined ? {} : { child_lock: schedule.childLock }),
    })),
    ...(config.defaultScheduleId === undefined
      ? {}
      : { default_schedule: config.defaultScheduleId }),
    rooms: Object.fromEntries(
      [...config.rooms].map(([areaId, entry]) => [areaId, entryToRaw(entry)]),
    ),
    ...(config.heatNetworks.length === 0
      ? {}
      : { heat_networks: config.heatNetworks.map(heatNetworkToRaw) }),
    ...(config.valves.size === 0
      ? {}
      : {
          valves: Object.fromEntries(
            [...config.valves].map(([valveId, entry]) => [valveId, valveEntryToRaw(entry)]),
          ),
        }),
  };
}

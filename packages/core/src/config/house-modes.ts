import { DEFAULT_HOUSE_MODES, FORCED_UNTILS, UNREPORTINGS, VACATION_ENDS } from "../model.ts";
import type {
  AwaySettings,
  ForcedUntil,
  HouseModeSettings,
  PresenceSettings,
  PresetName,
  QuietHours,
  Unreporting,
  VacationEnd,
  VacationSettings,
} from "../model.ts";
import {
  asObject,
  at,
  atIndex,
  isList,
  MAX_PRESENCE_REFS,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  optionalBoolean,
  optionalChoice,
  optionalDuration,
  parseName,
  parseWindowTarget,
  read,
  requiredKey,
  TIME_PATTERN,
  typeInvalid,
  windowTargetToRaw,
} from "./read.ts";
import type { Report } from "./read.ts";

/** Who counts as home: `ha:<entity id>` refs. */
export type RawPresence = Readonly<{
  trackers?: readonly string[];
  home_zones?: readonly string[];
  near_zones?: readonly string[];
  keep_home?: readonly string[];
  /** What a tracker that has not reported for 10 minutes counts as. */
  unreporting?: Unreporting;
}>;

export type RawAway = Readonly<{
  /** Whole minutes. */
  delay_min?: number;
  quiet_hours?: Readonly<{ from: string; to: string }>;
  /** A preset name or degrees. */
  target?: number | PresetName;
  notify?: boolean;
  /** Whole minutes that Away goes on after somebody arrived. */
  end_delay_min?: number;
}>;

export type RawVacation = Readonly<{
  /** Whole hours, or `"off"`. */
  after_away_h?: number | "off";
  /** A preset name or degrees. */
  target?: number | PresetName;
  /** When a planned vacation ends. */
  end?: VacationEnd;
  /** A calendar whose events plan a vacation: `ha:calendar.<id>`. */
  calendar?: string;
  /** The text that such an event's title contains, ignoring case. */
  calendar_match?: string;
}>;

export type RawHouseModes = Readonly<{
  presence?: RawPresence;
  away?: RawAway;
  vacation?: RawVacation;
  forced_until?: ForcedUntil;
}>;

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
/** The zone whose state is `home`, so it is home whether or not `home_zones` lists it. */
const HOME_ZONE = "ha:zone.home";
const KEEP_HOME_DOMAINS: readonly string[] = ["input_boolean", "binary_sensor", "switch"];
const CALENDAR_DOMAINS: readonly string[] = ["calendar"];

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

/** The near-home zones; one that is also a home zone, or `HOME_ZONE`, is reported. */
function parseNearZones(
  report: Report,
  path: string,
  value: unknown,
  homeZones: readonly string[],
): readonly string[] {
  if (isList(value)) {
    value.forEach((item, index) => {
      if (item !== HOME_ZONE && !homeZones.some((ref) => ref === item)) return;
      report(atIndex(path, index), "zone_in_both", `"${String(item)}" is a home zone`);
    });
  }
  return parseRefs(
    report,
    path,
    value,
    ZONE_DOMAINS,
    "zone_ref_invalid",
    "a near-home zone is ha:zone.<id>",
  );
}

function parsePresence(report: Report, path: string, value: unknown): PresenceSettings {
  const defaults = DEFAULT_HOUSE_MODES.presence;
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "trackers",
    "home_zones",
    "near_zones",
    "keep_home",
    "unreporting",
  ]);
  const zones = read(obj, "home_zones");
  const homeZones =
    zones === undefined
      ? defaults.homeZones
      : parseRefs(
          report,
          at(path, "home_zones"),
          zones,
          ZONE_DOMAINS,
          "zone_ref_invalid",
          "a home zone is ha:zone.<id>",
        );
  return {
    trackers: parseRefs(
      report,
      at(path, "trackers"),
      read(obj, "trackers"),
      TRACKER_DOMAINS,
      "tracker_ref_invalid",
      "a tracker is ha:person.<id>, ha:device_tracker.<id>, ha:group.<id>, ha:binary_sensor.<id> or ha:input_boolean.<id>",
    ),
    homeZones,
    nearZones: parseNearZones(report, at(path, "near_zones"), read(obj, "near_zones"), homeZones),
    keepHome: parseRefs(
      report,
      at(path, "keep_home"),
      read(obj, "keep_home"),
      KEEP_HOME_DOMAINS,
      "keep_home_ref_invalid",
      "a keep-home entity is ha:input_boolean.<id>, ha:binary_sensor.<id> or ha:switch.<id>",
    ),
    unreporting:
      optionalChoice(report, at(path, "unreporting"), read(obj, "unreporting"), UNREPORTINGS) ??
      defaults.unreporting,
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
    "end_delay_min",
  ]);
  const delay = optionalDuration(
    report,
    at(path, "delay_min"),
    read(obj, "delay_min"),
    [0, 240],
    MS_PER_MINUTE,
  );
  const endDelay = optionalDuration(
    report,
    at(path, "end_delay_min"),
    read(obj, "end_delay_min"),
    [0, 30],
    MS_PER_MINUTE,
  );
  return {
    delayMs: delay ?? defaults.delayMs,
    quietHours: parseQuietHours(report, at(path, "quiet_hours"), read(obj, "quiet_hours")),
    target: parseWindowTarget(report, at(path, "target"), read(obj, "target")) ?? defaults.target,
    notify: optionalBoolean(report, at(path, "notify"), read(obj, "notify")) ?? defaults.notify,
    endDelayMs: endDelay ?? defaults.endDelayMs,
  };
}

/** The text that an event's title contains: a name, without the spaces around it. */
function parseCalendarMatch(report: Report, path: string, value: unknown): string {
  if (value === undefined) return DEFAULT_HOUSE_MODES.vacation.calendarMatch;
  return parseName(report, path, typeof value === "string" ? value.trim() : value);
}

/** The calendar that plans a vacation, or undefined for none. */
function parseCalendar(report: Report, path: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    typeInvalid(report, path, "a text");
    return undefined;
  }
  if (!validRef(value, CALENDAR_DOMAINS)) {
    report(path, "calendar_ref_invalid", "a calendar is ha:calendar.<id>");
    return undefined;
  }
  return value;
}

function parseVacation(report: Report, path: string, value: unknown): VacationSettings {
  const defaults = DEFAULT_HOUSE_MODES.vacation;
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "after_away_h",
    "target",
    "end",
    "calendar",
    "calendar_match",
  ]);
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
    end: optionalChoice(report, at(path, "end"), read(obj, "end"), VACATION_ENDS) ?? defaults.end,
    calendar: parseCalendar(report, at(path, "calendar"), read(obj, "calendar")),
    calendarMatch: parseCalendarMatch(
      report,
      at(path, "calendar_match"),
      read(obj, "calendar_match"),
    ),
  };
}

export function parseHouseModes(report: Report, path: string, value: unknown): HouseModeSettings {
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

export function houseModesToRaw(houseModes: HouseModeSettings): RawHouseModes {
  const { presence, away, vacation } = houseModes;
  return {
    presence: {
      trackers: [...presence.trackers],
      home_zones: [...presence.homeZones],
      near_zones: [...presence.nearZones],
      keep_home: [...presence.keepHome],
      unreporting: presence.unreporting,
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
      end_delay_min: away.endDelayMs / MS_PER_MINUTE,
    },
    vacation: {
      after_away_h: vacation.afterAwayMs === undefined ? "off" : vacation.afterAwayMs / MS_PER_HOUR,
      target: windowTargetToRaw(vacation.target),
      end: vacation.end,
      ...(vacation.calendar === undefined ? {} : { calendar: vacation.calendar }),
      calendar_match: vacation.calendarMatch,
    },
    forced_until: houseModes.forcedUntil,
  };
}

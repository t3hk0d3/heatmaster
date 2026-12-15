import { scheduleLabelId } from "../house.ts";
import { ABSENCE_MODES, PRESET_NAMES, SEASONS, WEEKDAYS } from "../model.ts";
import type {
  AbsenceMode,
  ChildLockPolicy,
  HouseModeSetting,
  PresetName,
  Schedule,
  Season,
  SeasonSetting,
  SetPoint,
  Week,
  Weekday,
} from "../model.ts";
import { MAX_DAY_POINTS } from "../schedule.ts";
import {
  asObject,
  at,
  atIndex,
  isList,
  isRecord,
  parseChildLock,
  parseId,
  parseList,
  parseName,
  parseTemperature,
  read,
  requiredKey,
  TIME_PATTERN,
  typeInvalid,
  windowTargetToRaw,
} from "./read.ts";
import type { Report } from "./read.ts";

export type RawPresets = Readonly<{
  comfort?: number;
  eco?: number;
  frost?: number;
  boost?: number;
}>;

/** What a schedule does in an absence mode: `"follow"`, `"ignore"`, a preset name or degrees. */
export type RawScheduleHouseModes = Readonly<
  Partial<Record<AbsenceMode, "follow" | "ignore" | number | PresetName>>
>;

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

/** An id ending in `-<digits>` or `_<digits>` after something else. */
const NUMBERED_ID_PATTERN = /^.+[-_][0-9]+$/;

const MAX_SCHEDULES = 64;

const WEEKDAY_WORDS: readonly Weekday[] = WEEKDAYS;
const ALIASES: Readonly<Record<string, readonly Weekday[]>> = {
  all: WEEKDAYS,
  weekdays: ["mon", "tue", "wed", "thu", "fri"],
  weekend: ["sat", "sun"],
};

const MIDNIGHT = Temporal.PlainTime.from("00:00");

type DayGroup = Readonly<{ days: readonly Weekday[] }>;

/** Groups the weekdays that share a key, in the order of each group's first day. */
export function groupDays(keys: Readonly<Record<Weekday, string>>): readonly DayGroup[] {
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
export function daysToRaw(days: readonly Weekday[]): RawDays {
  const same = (names: readonly Weekday[]): boolean =>
    days.length === names.length && names.every((name, i) => days[i] === name);
  if (same(WEEKDAYS)) return "all";
  if (same(ALIASES.weekdays ?? [])) return "weekdays";
  if (same(ALIASES.weekend ?? [])) return "weekend";
  return days;
}

export function dayPlanKey(plan: readonly [string, number | PresetName][]): string {
  return JSON.stringify(plan);
}

const PRESET_KEYS: readonly string[] = PRESET_NAMES;

export function parsePresetValues(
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

export function parseSchedules(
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

export function presetsToRaw(
  presets: Readonly<Record<PresetName, number | undefined>>,
): RawPresets {
  const out: Partial<Record<PresetName, number>> = {};
  for (const name of PRESET_NAMES) {
    const value = presets[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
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

/** The raw document of a schedule: `configToRaw`'s schedules part. */
export function scheduleToRaw(schedule: Schedule): RawSchedule {
  return {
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
  };
}

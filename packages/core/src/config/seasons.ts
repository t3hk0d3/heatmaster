import { NO_SEASON_OFF_PATCH } from "../house.ts";
import {
  DEFAULT_SEASON_SETTINGS,
  MANUAL_CHANGES,
  OUTDOOR_FALLBACKS,
  OUTDOOR_METHODS,
  SEASON_OFF_ACTIONS,
  SEASONS,
} from "../model.ts";
import type {
  OutdoorSettings,
  PresetName,
  Season,
  SeasonOffPatch,
  SeasonOffSettings,
  SeasonSettings,
  SeasonStart,
} from "../model.ts";
import {
  asObject,
  at,
  atIndex,
  isList,
  MAX_SEASON_STARTS,
  MS_PER_HOUR,
  optionalChoice,
  optionalTenths,
  optionalWhole,
  parseWindowTarget,
  read,
  requiredKey,
  typeInvalid,
  windowTargetToRaw,
} from "./read.ts";
import type { Report } from "./read.ts";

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

const HA_OUTDOOR_PATTERN = /^(?:weather|sensor)\.[a-z0-9_]+$/;
const SEASON_DATE_PATTERN = /^(\d{2})-(\d{2})$/;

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

export function parseSeasonSettings(report: Report, path: string, value: unknown): SeasonSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, ["starts", "outdoor"]);
  return {
    starts: parseSeasonStarts(report, at(path, "starts"), read(obj, "starts")),
    outdoor: parseOutdoor(report, at(path, "outdoor"), read(obj, "outdoor")),
  };
}

/** The season-off keys a document holds; the ones missing stay undefined. */
export function parseSeasonOffPatch(report: Report, path: string, value: unknown): SeasonOffPatch {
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

export function seasonOffPatchToRaw(patch: SeasonOffPatch): RawSeasonOff {
  return {
    ...(patch.action === undefined ? {} : { action: patch.action }),
    ...(patch.target === undefined ? {} : { target: windowTargetToRaw(patch.target) }),
    ...(patch.manualChange === undefined ? {} : { manual_change: patch.manualChange }),
  };
}

export function seasonOffToRaw(seasonOff: SeasonOffSettings): RawSeasonOff {
  return seasonOffPatchToRaw(seasonOff);
}

export function seasonsToRaw(seasons: SeasonSettings): RawSeasons {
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

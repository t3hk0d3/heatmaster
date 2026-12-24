import { mergeSeasonOff, mergeWindow } from "../house.ts";
import {
  DEFAULT_FROST_FLOOR_C,
  DEFAULT_SEASON_OFF,
  DEFAULT_SETTINGS,
  DEFAULT_WINDOW_SETTINGS,
  MANUAL_CHANGES,
} from "../model.ts";
import type { ChildLockPolicy, EndRule, Language, Settings } from "../model.ts";
import { heatTimingToRaw, parseHeatDemand, parseHeatOutputDefaults } from "./heat.ts";
import type { RawHeatDemand, RawHeatOutputDefaults } from "./heat.ts";
import { houseModesToRaw, parseHouseModes } from "./house-modes.ts";
import type { RawHouseModes } from "./house-modes.ts";
import { parseNotifications } from "./notifications.ts";
import type { RawNotifications } from "./notifications.ts";
import {
  asObject,
  at,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  optionalChoice,
  optionalTenths,
  parseChildLock,
  parseEndRule,
  parseOverrideMax,
  parseOverrideMinutes,
  parseText,
  parseWholeMinutes,
  read,
  typeInvalid,
} from "./read.ts";
import type { Report } from "./read.ts";
import {
  parseSeasonOffPatch,
  parseSeasonSettings,
  seasonOffToRaw,
  seasonsToRaw,
} from "./seasons.ts";
import type { RawSeasonOff, RawSeasons } from "./seasons.ts";
import { parseWindowPatch, windowToRaw } from "./window.ts";
import type { RawWindow } from "./window.ts";

export type RawSettings = Readonly<{
  external_write_interval_min?: number;
  sensor_stale_min?: number;
  hold_writes?: boolean;
  timezone?: string;
  language?: Language;
  override_end?: EndRule;
  /** Whole minutes. */
  override_duration_min?: number;
  /** Whole hours; absent: no longest override. */
  override_max_h?: number;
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

export function parseSettings(report: Report, path: string, value: unknown): Settings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "external_write_interval_min",
    "sensor_stale_min",
    "hold_writes",
    "timezone",
    "language",
    "override_end",
    "override_duration_min",
    "override_max_h",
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
  const overrideMaxMs = parseOverrideMax(
    report,
    at(path, "override_max_h"),
    read(obj, "override_max_h"),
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
    overrideMaxMs,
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

/**
 * The parts of the raw `settings` that the page of the seasons and modes shows to everybody (H19), as
 * `configToRaw` writes them.
 */
export type RawSeasonsAndModes = Readonly<{
  seasons: RawSeasons;
  season_off: RawSeasonOff;
  house_modes: RawHouseModes;
}>;

export function seasonsAndModesToRaw(settings: Settings): RawSeasonsAndModes {
  return {
    seasons: seasonsToRaw(settings.seasons),
    season_off: seasonOffToRaw(settings.seasonOff),
    house_modes: houseModesToRaw(settings.houseModes),
  };
}

/** The raw `settings` of a Config: `configToRaw`'s settings part. */
export function settingsToRaw(settings: Settings): RawSettings {
  return {
    external_write_interval_min: settings.externalWriteIntervalMs / MS_PER_MINUTE,
    sensor_stale_min: settings.sensorStaleAfterMs / MS_PER_MINUTE,
    hold_writes: settings.holdWrites,
    ...(settings.timezone === undefined ? {} : { timezone: settings.timezone }),
    language: settings.language,
    override_end: settings.overrideEnd,
    override_duration_min: settings.overrideDurationMs / MS_PER_MINUTE,
    ...(settings.overrideMaxMs === undefined
      ? {}
      : { override_max_h: settings.overrideMaxMs / MS_PER_HOUR }),
    window: windowToRaw(settings.window),
    ...seasonsAndModesToRaw(settings),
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
    notifications: {
      enabled: settings.notifications.enabled,
      delay_min: settings.notifications.delayMs / MS_PER_MINUTE,
      push: settings.notifications.push,
    },
  };
}

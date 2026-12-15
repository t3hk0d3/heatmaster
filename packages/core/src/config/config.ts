import { ConfigError, DEFAULT_PRESETS, PRESET_NAMES, WEEKDAYS } from "../model.ts";
import type { Config, ConfigIssue, PresetName, Presets, Weekday } from "../model.ts";
import { checkNetworkTimes, heatNetworkToRaw, parseHeatNetworks, parseNetworkRef } from "./heat.ts";
import type { RawHeatNetwork } from "./heat.ts";
import { asObject, isList, isRecord, read } from "./read.ts";
import type { Report } from "./read.ts";
import { entryToRaw, parseDefaultSchedule, parseRooms } from "./rooms.ts";
import type { RawRoomEntry } from "./rooms.ts";
import {
  dayPlanKey,
  daysToRaw,
  groupDays,
  parsePresetValues,
  parseSchedules,
  presetsToRaw,
  scheduleToRaw,
} from "./schedules.ts";
import type { RawPresets, RawSchedule, RawWeekBlock } from "./schedules.ts";
import { parseSettings, settingsToRaw } from "./settings.ts";
import type { RawSettings } from "./settings.ts";
import { parseValves, valveEntryToRaw } from "./valves.ts";
import type { RawValveEntry } from "./valves.ts";

export const CONFIG_VERSION = 3;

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

/**
 * Brings an older document up to CONFIG_VERSION. Version 3 is the current one, so it returns the
 * document unchanged; older documents are refused by `validateConfig`, and only the stored file
 * is upgraded.
 */
export function migrateRaw(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return { ...raw };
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

/** The raw document of a Config; it holds only JSON types. */
export function configToRaw(config: Config): RawConfig {
  const { settings } = config;
  return {
    version: CONFIG_VERSION,
    settings: settingsToRaw(settings),
    presets: presetsToRaw(config.presets),
    schedules: config.schedules.map(scheduleToRaw),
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

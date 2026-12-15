import { ConfigError, DEFAULT_PRESETS } from "../model.ts";
import type { Config, ConfigIssue, Presets } from "../model.ts";
import { checkNetworkTimes, heatNetworkToRaw, parseHeatNetworks, parseNetworkRef } from "./heat.ts";
import type { RawHeatNetwork } from "./heat.ts";
import { asObject, isRecord, read } from "./read.ts";
import type { Report } from "./read.ts";
import { entryToRaw, parseDefaultSchedule, parseRooms } from "./rooms.ts";
import type { RawRoomEntry } from "./rooms.ts";
import { parsePresetValues, parseSchedules, presetsToRaw, scheduleToRaw } from "./schedules.ts";
import type { RawPresets, RawSchedule } from "./schedules.ts";
import { parseSettings, settingsToRaw } from "./settings.ts";
import type { RawSettings } from "./settings.ts";
import { parseValves, valveEntryToRaw } from "./valves.ts";
import type { RawValveEntry } from "./valves.ts";

/**
 * `rooms` is keyed by Home Assistant area id. A `version` key, written by 0.9.0 and before, is
 * accepted with any value and ignored.
 */
export type RawConfig = Readonly<{
  settings?: RawSettings;
  presets?: RawPresets;
  schedules?: readonly RawSchedule[];
  default_schedule?: string;
  rooms?: Readonly<Record<string, RawRoomEntry>>;
  heat_networks?: readonly RawHeatNetwork[];
  /** Keyed by valve id, `<transport>:<address>`. */
  valves?: Readonly<Record<string, RawValveEntry>>;
}>;

/** Turns a raw document into a Config; throws ConfigError listing every issue. */
export function validateConfig(raw: unknown): Config {
  if (!isRecord(raw)) {
    throw new ConfigError([
      { path: "", code: "type_invalid", message: "the document must be an object" },
    ]);
  }
  const issues: ConfigIssue[] = [];
  const report: Report = (path, code, message) => {
    issues.push({ path, code, message });
  };
  asObject(report, "", raw, [
    "version",
    "settings",
    "presets",
    "schedules",
    "default_schedule",
    "rooms",
    "heat_networks",
    "valves",
  ]);

  const settings = parseSettings(report, "settings", read(raw, "settings"));
  const rawPresets = read(raw, "presets");
  const presetValues = parsePresetValues(
    report,
    "presets",
    rawPresets === undefined ? {} : rawPresets,
  );
  const presets: Presets = { ...DEFAULT_PRESETS, ...presetValues };
  const { schedules, ids, complete } = parseSchedules(report, "schedules", read(raw, "schedules"));
  const defaultScheduleId = parseDefaultSchedule(
    report,
    "default_schedule",
    read(raw, "default_schedule"),
    schedules,
    ids,
    complete,
  );
  const { networks: heatNetworks, ids: networkIds } = parseHeatNetworks(
    report,
    "heat_networks",
    read(raw, "heat_networks"),
  );
  checkNetworkTimes(report, "heat_networks", heatNetworks, settings.heatOutput);
  if (settings.heatNetwork !== undefined) {
    parseNetworkRef(report, "settings.heat_network", settings.heatNetwork, networkIds);
  }
  const rooms = parseRooms(report, "rooms", read(raw, "rooms"), ids, complete, networkIds);
  const valves = parseValves(report, "valves", read(raw, "valves"), networkIds);

  if (issues.length > 0) throw new ConfigError(issues);
  return { settings, presets, schedules, defaultScheduleId, rooms, heatNetworks, valves };
}

/** The raw document of a Config; it holds only JSON types. */
export function configToRaw(config: Config): RawConfig {
  const { settings } = config;
  return {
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

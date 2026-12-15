import { NO_WINDOW_PATCH } from "../house.ts";
import {
  AFTER_LIMITS,
  MANUAL_CHANGES,
  VALVE_DETECTIONS,
  WINDOW_ACTIONS,
  WINDOW_ENDS,
} from "../model.ts";
import type { PresetName, TemperaturePatch, WindowPatch, WindowSettings } from "../model.ts";
import {
  asObject,
  at,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  optionalBoolean,
  optionalChoice,
  optionalDuration,
  parseWindowTarget,
  read,
  typeInvalid,
  windowTargetToRaw,
} from "./read.ts";
import type { Report } from "./read.ts";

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
export function parseWindowPatch(report: Report, path: string, value: unknown): WindowPatch {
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

/** The keys of a window patch that are set; the temperature object only when one of its keys is. */
export function windowPatchToRaw(patch: WindowPatch): RawWindow {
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

/** The house's window settings, every key written. */
export function windowToRaw(window: WindowSettings): RawWindow {
  return windowPatchToRaw({ ...window, limitMs: window.limitMs ?? "none" });
}

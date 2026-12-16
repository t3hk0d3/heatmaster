import {
  CONTACT_ROLES,
  contactId,
  HEAT_REQUEST_MODES,
  MANUAL_CHANGES,
  ROOM_HOUSE_MODES,
  sensorId,
} from "../model.ts";
import type {
  ChildLockPolicy,
  ContactRef,
  ContactRole,
  EndRule,
  OverrideLimits,
  RoomEntry,
  RoomHouseModes,
  RoomPresets,
  Schedule,
  SensorRef,
} from "../model.ts";
import { parseNetworkRef } from "./heat.ts";
import type { NetworkIds } from "./heat.ts";
import {
  AREA_ID_PATTERN,
  asObject,
  at,
  atIndex,
  isRecord,
  MAX_CONTACTS,
  MAX_ROOMS,
  MAX_SENSORS,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  optionalChoice,
  parseChildLock,
  parseEndRule,
  parseList,
  parseOverrideMax,
  parseOverrideMinutes,
  parseTemperature,
  parseText,
  read,
  requiredKey,
  typeInvalid,
} from "./read.ts";
import type { Report } from "./read.ts";
import { parsePresetValues, presetsToRaw } from "./schedules.ts";
import type { RawPresets } from "./schedules.ts";
import { parseSeasonOffPatch, seasonOffPatchToRaw } from "./seasons.ts";
import type { RawSeasonOff } from "./seasons.ts";
import { parseWindowPatch, windowPatchToRaw } from "./window.ts";
import type { RawWindow } from "./window.ts";

export type RawContact = Readonly<{ ref: string; role: ContactRole }>;

export type RawSensor = Readonly<{ ref: string; weight?: number }>;

/** A room's override limits, in °C. */
export type RawLimits = Readonly<{ min_c: number; max_c: number }>;

/** A room entry; `schedule` absent: the room follows `default_schedule`. */
export type RawRoomEntry = Readonly<{
  schedule?: string;
  sensors?: readonly RawSensor[];
  presets?: RawPresets;
  override_end?: EndRule;
  /** Whole minutes. */
  override_duration_min?: number;
  /** Whole hours; absent: the house value. */
  override_max_h?: number;
  contacts?: readonly RawContact[];
  window?: RawWindow;
  season_off?: RawSeasonOff;
  house_mode_change?: "resume_heating" | "ignore";
  child_lock?: ChildLockPolicy;
  heat_network?: string;
  heat_request?: "count" | "ignore";
  limits?: RawLimits;
  house_modes?: RoomHouseModes;
}>;

const HA_ENTITY_PATTERN = /^sensor\.[a-z0-9_]+$/;

const HA_CONTACT_PATTERN = /^binary_sensor\.[a-z0-9_]+$/;

const MAX_SENSOR_WEIGHT = 10;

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
  const obj = asObject(report, path, value, ["ref", "role"]);
  const refPath = at(path, "ref");
  const rawRef = requiredKey(report, path, obj, "ref");
  let ref = "";
  if (typeof rawRef === "string") {
    ref = rawRef;
    if (!(rawRef.startsWith("ha:") && HA_CONTACT_PATTERN.test(rawRef.slice(3)))) {
      report(refPath, "contact_ref_invalid", "a contact is ha:binary_sensor.<id>");
    }
  } else if (rawRef !== undefined) typeInvalid(report, refPath, "a text");
  const role = optionalChoice(report, at(path, "role"), read(obj, "role"), CONTACT_ROLES);
  return { ref, role: role ?? "window" };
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

/**
 * The override limits, or undefined when the key is missing; `limits_invalid` when `min_c` is
 * above `max_c`.
 */
function parseLimits(report: Report, path: string, value: unknown): OverrideLimits | undefined {
  if (value === undefined) return undefined;
  const obj = asObject(report, path, value, ["min_c", "max_c"]);
  const rawMin = requiredKey(report, path, obj, "min_c");
  const rawMax = requiredKey(report, path, obj, "max_c");
  const minC =
    rawMin === undefined ? undefined : parseTemperature(report, at(path, "min_c"), rawMin);
  const maxC =
    rawMax === undefined ? undefined : parseTemperature(report, at(path, "max_c"), rawMax);
  if (minC === undefined || maxC === undefined) return undefined;
  // A key of the wrong type is reported on its own; its stand-in value is not compared.
  if (typeof rawMin === "number" && typeof rawMax === "number" && minC > maxC) {
    report(path, "limits_invalid", "min_c is at most max_c");
  }
  return { minC, maxC };
}

export function parseDefaultSchedule(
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
    "override_max_h",
    "contacts",
    "window",
    "season_off",
    "house_mode_change",
    "child_lock",
    "heat_network",
    "heat_request",
    "limits",
    "house_modes",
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
    heatRequest:
      optionalChoice(
        report,
        at(path, "heat_request"),
        read(obj, "heat_request"),
        HEAT_REQUEST_MODES,
        "heat_request_unsupported",
      ) ?? "count",
    limits: parseLimits(report, at(path, "limits"), read(obj, "limits")),
    overrideMaxMs: parseOverrideMax(
      report,
      at(path, "override_max_h"),
      read(obj, "override_max_h"),
    ),
    houseModes:
      optionalChoice(report, at(path, "house_modes"), read(obj, "house_modes"), ROOM_HOUSE_MODES) ??
      "follow",
  };
}

/** The entries, keyed by area id, in the document's order. */
export function parseRooms(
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

function contactToRaw(contact: ContactRef): RawContact {
  return { ref: contact.ref, role: contact.role };
}

function sensorToRaw(sensor: SensorRef): RawSensor {
  return { ref: sensor.ref, weight: sensor.weight };
}

/**
 * Leaves out what the entry inherits or does not have (a missing schedule, empty sensors, empty
 * presets, missing override keys and the like); `heat_request` and `house_modes`, defaults, are always written.
 */
export function entryToRaw(entry: RoomEntry): RawRoomEntry {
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
    ...(entry.overrideMaxMs === undefined
      ? {}
      : { override_max_h: entry.overrideMaxMs / MS_PER_HOUR }),
    ...(entry.contacts.length === 0 ? {} : { contacts: entry.contacts.map(contactToRaw) }),
    ...(Object.keys(window).length === 0 ? {} : { window }),
    ...(Object.keys(seasonOff).length === 0 ? {} : { season_off: seasonOff }),
    ...(entry.houseModeChange === undefined ? {} : { house_mode_change: entry.houseModeChange }),
    ...(entry.childLock === undefined ? {} : { child_lock: entry.childLock }),
    ...(entry.heatNetwork === undefined ? {} : { heat_network: entry.heatNetwork }),
    heat_request: entry.heatRequest,
    ...(entry.limits === undefined
      ? {}
      : { limits: { min_c: entry.limits.minC, max_c: entry.limits.maxC } }),
    house_modes: entry.houseModes ?? "follow",
  };
}

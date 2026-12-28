/**
 * The optional Home Assistant link: the house's settings, the registries, the states of the room
 * sensors, the window contacts, the outdoor source and the presence entities (trackers, keep-home
 * entities, home and near-home zones), and the recorder history
 * (`history/history_during_period`) of the outdoor source and of the trackers, the states of the
 * heat outputs, over Home Assistant's websocket and, for liveness, its REST API. Its only writes
 * are the five label commands of `writeLabels`
 * (`LABEL_COMMANDS`) and the service calls `persistent_notification.create` and
 * `persistent_notification.dismiss` (`notify`, `dismiss`), `notify.<name>` (`push`, `clearPush`),
 * and `switch.turn_on`/`turn_off` and `input_boolean.turn_on`/`turn_off` on a heat output
 * (`switchHeatOutput`). It also reads the `notify` services Home Assistant offers
 * (`get_services`) and the events of the Vacation calendar (`calendar.get_events`, a service that
 * only answers). It is never used for valves.
 */

import type {
  CalendarReading,
  ContactInfo,
  ContactReading,
  HaArea,
  HaEntity,
  HaSnapshot,
  HeatOutputReading,
  LabelOp,
  OutdoorReading,
  OutdoorSample,
  PresenceInput,
  SensorInfo,
  TrackerReading,
} from "@heatmaster/core";
import { IGNORE_LABEL, trackerHome } from "@heatmaster/core";
import {
  createConnection,
  createLongLivedTokenAuth,
  ERR_CANNOT_CONNECT,
  ERR_INVALID_AUTH,
  isConnectionLost,
  type Connection,
  type HaWebSocket,
} from "home-assistant-js-websocket";
import type { Clock } from "./clock.ts";
import { HeatmasterError } from "./errors.ts";
import { createCalendarWatch, type CalendarQuestion } from "./ha-calendar.ts";

/** `url` is Home Assistant's base address; the library adds `/api/websocket`, REST is `<url>/api`. */
export type HaOptions = Readonly<{ url: string; token: string }> | undefined;

export const HA_POLL_MS = 2 * 60 * 1000;
export const HA_RETRY_MS = 5 * 1000;
/** How long a connection may take, from its first packet to the end of the login. */
export const HA_CONNECT_TIMEOUT_MS = 20 * 1000;
/** How often Home Assistant is asked for a sign of life while a socket is connected. */
export const HA_PING_MS = 60 * 1000;
/** After so many pings in a row without an answer the connection counts as dead. */
export const HA_PING_MISSES = 2;
export const Z2M_IDENTIFIER_PREFIX = "zigbee2mqtt_";
const HA_REQUEST_TIMEOUT_MS = 10 * 1000;
/**
 * How long a label write, a registry reload of the write queue, or a history read (the outdoor
 * source's, the trackers') waits for its answer.
 */
export const HA_LABEL_TIMEOUT_MS = 10 * 1000;

export type HaLinkState = "connecting" | "up" | "down" | "auth_invalid";
export type HaHouse = Readonly<{ timeZone: string; language: string }>;
export type HaSensor = Readonly<{
  celsius: number | undefined;
  lastReportedAt: number | undefined;
  observable: boolean;
}>;
/** One entity of Home Assistant's registry, as the panel's pickers list it. */
export type HaEntityInfo = Readonly<{
  entityId: string;
  name: string;
  /** The entity's own area, else its device's. */
  areaId: string | undefined;
  state: string | undefined;
  deviceClass: string | undefined;
}>;
/** What `entities` keeps: an undefined field keeps everything; the device classes are any-of. */
export type HaEntityFilter = Readonly<{
  domain: string | undefined;
  deviceClass: readonly string[] | undefined;
}>;
/** `ignored`: the area carries the label `heatmaster_ignore`. */
export type HaAreaInfo = Readonly<{ areaId: string; name: string; ignored: boolean }>;

export type HaEvent =
  | Readonly<{ kind: "link_up" }>
  | Readonly<{ kind: "link_down" }>
  | Readonly<{ kind: "changed" }>
  | Readonly<{ kind: "registries_changed" }>;

/**
 * What a `writeLabels` batch did. `error` is Home Assistant's error code (`unauthorized`,
 * `invalid_info`, …), `link_down`, `timeout`, `not_found` (the link knows no such area or entity)
 * or `label_clash` (a create was answered with another id). `created` maps each created name to
 * the `label_id` Home Assistant answered. `unanswered` lists the failed ops that were sent but got
 * no answer (`timeout`, or the connection dropped): Home Assistant may have carried them out. An op
 * never sent is never in it. `settled` is true when the batch's last reload answered: Home
 * Assistant handles one connection's commands in order, so `snapshot()` then shows what it did
 * with every op sent.
 */
export type LabelWriteResult = Readonly<{
  done: readonly LabelOp[];
  failed: readonly Readonly<{ op: LabelOp; error: string }>[];
  created: ReadonlyMap<string, string>;
  unanswered: readonly LabelOp[];
  settled: boolean;
}>;

export type HaLog = Readonly<{
  warn(message: string, data?: Readonly<Record<string, unknown>>): void;
}>;

export type HaLink = Readonly<{
  start(listener: (event: HaEvent) => void): void;
  stop(): Promise<void>;
  state(): HaLinkState;
  up(): boolean;
  ready(): boolean;
  house(): HaHouse | undefined;
  watch(entityIds: ReadonlySet<string>): void;
  sensor(entityId: string): HaSensor | undefined;
  sensorInfo(entityId: string, valveAddresses: ReadonlySet<string>): SensorInfo;
  /** `exists`: Home Assistant has a state or a registry entry for the entity; `isBinary`: a `binary_sensor`. */
  contactInfo(entityId: string): ContactInfo;
  /**
   * A watched contact as Home Assistant shows it: `open` is true for `on`, false for `off`, else
   * undefined; `changedAt` is `last_changed`; `lastOpen` and `lastAt` are the last `on`/`off` and
   * its instant, kept through `unavailable` and `unknown`. Undefined while there is no state.
   */
  contact(entityId: string): ContactReading | undefined;
  /**
   * `persistent_notification.create`; rejects with a `HeatmasterError` whose code is `link_down`,
   * `timeout` or Home Assistant's own.
   */
  notify(id: string, title: string, message: string): Promise<void>;
  /** `persistent_notification.dismiss`; rejects as `notify` does. */
  dismiss(id: string): Promise<void>;
  /**
   * A phone push: `notify.<name>` (`service` is `notify.<name>`) with the title, the message and
   * `data.tag`. Rejects with `service_invalid` for a service outside the `notify` domain, sending
   * nothing; otherwise rejects as `notify` does.
   */
  push(service: string, title: string, message: string, tag: string): Promise<void>;
  /** Takes the push of that tag back: `notify.<name>` with `message: clear_notification`. */
  clearPush(service: string, tag: string): Promise<void>;
  /**
   * The `notify` services Home Assistant offers, as `notify.<name>`: read at each load and again
   * when Home Assistant registers or removes one. Undefined before the first load; the last list
   * while the link is down.
   */
  notifyServices(): ReadonlySet<string> | undefined;
  entityName(entityId: string): string | undefined;
  areaName(areaId: string): string | undefined;
  /**
   * Sets the outdoor source (an entity id without `ha:`; undefined: none) and its window. A new
   * source starts with no sample and is watched from now; when the source or the window changes,
   * and at each load, the window's history is read from the recorder (S14).
   */
  watchOutdoor(entityId: string | undefined, windowMs: number): void;
  /**
   * The outdoor source as held (S9): its samples in time order, inside the window plus the newest
   * older one, never saved; `missing` while loaded and the entity is absent or has no temperature,
   * `unavailable` from the instant it showed `unavailable` or `unknown`, `unknown` from the link's
   * loss until the next load. `watchedAt` is the start or the last source change. Undefined while no
   * source is watched.
   */
  outdoor(): OutdoorReading | undefined;
  /**
   * Sets the presence entities (entity ids without `ha:`): the trackers, the keep-home entities,
   * the home zones and the near-home zones. Of a near-home zone only the name is read: it is no home
   * for `lastAt`. The link watches them beside the entities given to `watch`, which leaves them
   * watched.
   */
  watchPresence(
    trackers: readonly string[],
    keepHome: readonly string[],
    zones: readonly string[],
    nearZones: readonly string[],
  ): void;
  /**
   * The presence entities as read (H3), keyed by ref (`ha:<entity id>`); undefined while none is
   * watched. A reading's `lastState` and `lastAt` are kept through `unavailable` and `unknown`;
   * `lastAt` moves only when the home value changes, and starts from `last_changed` at the first
   * load. `up` is false until the first load, and after a loss until the trackers' history since
   * `lostAt` has been read (H15); `lostAt` is the loss's instant while `up` is false after one.
   */
  presence(): PresenceInput | undefined;
  /**
   * Sets the heat output entities (entity ids without `ha:`). The link watches them beside the
   * entities given to `watch`, which leaves them watched.
   */
  watchHeatOutputs(entityIds: ReadonlySet<string>): void;
  /**
   * The watched heat outputs as Home Assistant shows them, by entity id: `on` or `off`; `missing`
   * with neither a state nor a registry entry; `unavailable` for a registry entry without a state
   * and for any other state (`unavailable`, `unknown`, …). Empty before the first load and while
   * the link is not up (D26).
   */
  heatOutputs(): ReadonlyMap<string, HeatOutputReading>;
  /**
   * `<switch|input_boolean>.turn_on` or `turn_off` with `target: { entity_id }`. Rejects with
   * `entity_invalid` for another domain, sending nothing; otherwise rejects as `notify` does.
   */
  switchHeatOutput(entityId: string, on: boolean): Promise<void>;
  /**
   * Sets the calendar that plans a Vacation (an entity id without `ha:`; undefined: none), the
   * house's zone, in which an all-day event runs from midnight to midnight, and how far to read when
   * that is more than `CALENDAR_AHEAD_MS` ahead (H13), at most `CALENDAR_MAX_AHEAD_MS`. The calendar
   * is asked for its events (`calendar.get_events`, which changes nothing) at each load, every
   * `CALENDAR_READ_MS`, when its entity starts to show a value, and at once when the calendar or the
   * zone changes or `readTo` moves past what was asked for last; never while its entity shows no
   * value (H15). Calling it again with nothing changed asks nothing.
   */
  watchCalendar(entityId: string | undefined, timeZone: string, readTo?: number): void;
  /**
   * The calendar as last read; undefined while none is watched. `state` is `unknown` while the link
   * is not up, `missing` with neither a state nor a registry entry, `available` while the entity is
   * `on` or `off`, else `unavailable`. The events of a failed or unanswered question are those read
   * before it; so are they from when the entity stops showing a value, then without `readAt` until
   * the next answer. `unreadSince` is when either began, until the next answer or a lost link. The
   * events hold titles, which are private (H16): never log them.
   */
  calendar(): CalendarReading | undefined;
  /** Areas, device areas and labels as loaded; undefined before `ready()`, the last value while down. */
  snapshot(): HaSnapshot | undefined;
  /**
   * Counts the loads and registry reloads Home Assistant answered: a `snapshot()` read after it
   * rose past a value was loaded after that moment.
   */
  loads(): number;
  /** Sends the ops to Home Assistant, in order; never rejects. */
  writeLabels(ops: readonly LabelOp[]): Promise<LabelWriteResult>;
  /**
   * The groups of the Home Assistant user (`config/auth/list`): none for a user who is not listed
   * or not active (`is_active` not true). Undefined only when Home Assistant could not be asked:
   * the link is down, or the command fails or gets no answer in HA_LABEL_TIMEOUT_MS.
   */
  userGroups(userId: string): Promise<readonly string[] | undefined>;
  /**
   * The enabled entities that match the filter, sorted by name. Throws `ha_link_missing` while the
   * link is not up.
   */
  entities(filter: HaEntityFilter): readonly HaEntityInfo[];
  /** Home Assistant's areas, sorted by name. Throws `ha_link_missing` while the link is not up. */
  areas(): readonly HaAreaInfo[];
  /**
   * The battery level (0 to 100) that a `battery` entity on the contact's device shows; undefined
   * when there is none, it is not a number, or the link is not up.
   */
  contactBattery(entityId: string): number | undefined;
  /**
   * Puts the device of the valve (`z2m:<address>`) in the area (`config/device_registry/update`).
   * Rejects with `ha_link_missing` (link not up), `valve_unknown` (no such device) or
   * `ha_write_failed` with `{ code }`: Home Assistant's own, or `timeout`.
   */
  assignValveArea(valveId: string, areaId: string): Promise<void>;
  /**
   * Creates an area (`config/area_registry/create`) and answers its id; `areas()` lists it at once. Rejects as
   * `assignValveArea` does, less `valve_unknown`.
   */
  createArea(name: string): Promise<string>;
}>;

const consoleLog: HaLog = {
  warn(message, data) {
    console.warn(JSON.stringify({ level: "warn", component: "ha-link", msg: message, ...data }));
  },
};

type Raw = Readonly<Record<string, unknown>>;

type EntityEntry = Readonly<{
  deviceId: string | undefined;
  areaId: string | undefined;
  labels: readonly string[];
  disabled: boolean;
  name: string | undefined;
  originalName: string | undefined;
}>;
type DeviceEntry = Readonly<{
  identifiers: readonly (readonly [string, string])[];
  areaId: string | undefined;
}>;
type AreaEntry = HaArea;
type StateRecord = Readonly<{
  state: string;
  unit: string | undefined;
  deviceClass: string | undefined;
  friendlyName: string | undefined;
  reportedAt: number | undefined;
  changedAt: number | undefined;
  updatedAt: number | undefined;
  /** The state as an outdoor source reads it (`outdoorCelsius`). */
  outdoorCelsius: number | null | undefined;
}>;
type Kept = Readonly<{ celsius: number | undefined; lastReportedAt: number | undefined }>;
type RegistryKind = "config" | "entities" | "devices" | "areas" | "labels" | "services";

const EVENT_TYPES: readonly [string, RegistryKind | "state"][] = [
  ["state_changed", "state"],
  ["entity_registry_updated", "entities"],
  ["device_registry_updated", "devices"],
  ["area_registry_updated", "areas"],
  ["label_registry_updated", "labels"],
  ["core_config_updated", "config"],
  ["service_registered", "services"],
  ["service_removed", "services"],
];

/** The domain whose services `notifyServices` lists, and its prefix. */
const NOTIFY_DOMAIN = "notify";
const NOTIFY_PREFIX = `${NOTIFY_DOMAIN}.`;
/** What `clearPush` sends as the message: the mobile app takes the tagged push back. */
const CLEAR_NOTIFICATION = "clear_notification";

/** The only writes the link ever sends, one per `LabelOp` kind. */
const LABEL_COMMANDS: Readonly<Record<LabelOp["kind"], string>> = {
  createLabel: "config/label_registry/create",
  renameLabel: "config/label_registry/update",
  deleteLabel: "config/label_registry/delete",
  labelArea: "config/area_registry/update",
  labelEntity: "config/entity_registry/update",
};

/** The registries a label batch reloads at its end; their events during the batch fold into it. */
const BATCH_REGISTRIES: readonly RegistryKind[] = ["labels", "areas", "entities"];
/** The registries a label batch reloads before its first op, for the labels R17 merges with. */
const PRE_BATCH_REGISTRIES: readonly RegistryKind[] = ["areas", "entities"];

/** The domains a heat output may have, the only ones `switchHeatOutput` calls services of. */
const HEAT_OUTPUT_DOMAINS: readonly string[] = ["switch", "input_boolean"];
const NO_HEAT_OUTPUTS: ReadonlyMap<string, HeatOutputReading> = new Map();

const LINK_DOWN = "link_down";
const TIMEOUT = "timeout";
const LABEL_CLASH = "label_clash";
const NOT_FOUND = "not_found";
const LINK_MISSING = "ha_link_missing";
const WRITE_FAILED = "ha_write_failed";
const UNKNOWN_ERROR = "unknown_error";
/** What a timed command rejects with when it gives up. */
const TIMED_OUT = new Error("no answer within HA_LABEL_TIMEOUT_MS");

/** The service name of `notify.<name>`; throws `service_invalid` for anything else. */
function notifyName(service: string): string {
  const name = service.startsWith(NOTIFY_PREFIX) ? service.slice(NOTIFY_PREFIX.length) : "";
  if (name === "") throw new HeatmasterError("service_invalid", { service });
  return name;
}

/** The code of a failed command: Home Assistant's own, `link_down` or `timeout`. */
function errorCode(error: unknown): string {
  if (error === TIMED_OUT) return TIMEOUT;
  if (isConnectionLost(error)) return LINK_DOWN;
  if (isRecord(error) && typeof error.code === "string") return error.code;
  return UNKNOWN_ERROR;
}

/** The labels a target wears after the op: `remove` dropped, `add` added, sorted (R17). */
function merged(
  current: readonly string[],
  add: readonly string[],
  remove: readonly string[],
): string[] {
  return [...new Set([...current.filter((label) => !remove.includes(label)), ...add])].sort();
}

/** The labels an op relies on: a create earlier in its batch may have failed to give one. */
function reliesOn(op: LabelOp): readonly string[] {
  switch (op.kind) {
    case "renameLabel":
      return [op.labelId];
    case "labelArea":
    case "labelEntity":
      return op.add;
    default:
      return [];
  }
}

/** A websocket command as sent, without its id. */
type Command = Readonly<{ type: string } & Record<string, unknown>>;

type Job =
  | Readonly<{ kind: "reload"; registry: RegistryKind }>
  | Readonly<{ kind: "batch"; run: () => Promise<void> }>;

const REGISTRY_COMMANDS: Readonly<Record<Exclude<RegistryKind, "config">, string>> = {
  entities: "config/entity_registry/list",
  devices: "config/device_registry/list",
  areas: "config/area_registry/list",
  labels: "config/label_registry/list",
  services: "get_services",
};

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `giveUp` closes the socket and rejects `socket`; it does nothing once that has settled. */
type Login = Readonly<{ socket: Promise<HaWebSocket>; giveUp: () => void }>;

/**
 * Opens a socket to Home Assistant and logs in, in place of the library's `createSocket`: that one
 * stops counting when the socket opens, so a login that is never answered would hang for good, and
 * it keeps the socket to itself. Rejects as the library's does, with ERR_INVALID_AUTH for a refused
 * login and ERR_CANNOT_CONNECT for the rest, HA_CONNECT_TIMEOUT_MS included. An error never holds
 * the token.
 */
function logIn(url: string, token: string, clock: Clock): Login {
  const { promise, resolve, reject } = Promise.withResolvers<HaWebSocket>();
  const socket = new WebSocket(url);
  const listening = new AbortController();
  let settled = false;

  /** True for the first caller only; from then on the socket's events are no longer heard here. */
  function settle(): boolean {
    if (settled) return false;
    settled = true;
    cancelLimit();
    listening.abort();
    return true;
  }

  function fail(error: number): void {
    if (!settle()) return;
    socket.close();
    // The library's callers compare the bare number.
    reject(error);
  }

  const giveUp = (): void => {
    fail(ERR_CANNOT_CONNECT);
  };
  const cancelLimit = clock.after(HA_CONNECT_TIMEOUT_MS, giveUp);
  const options = { signal: listening.signal };
  socket.addEventListener("error", giveUp, options);
  socket.addEventListener("close", giveUp, options);
  socket.addEventListener(
    "open",
    () => {
      socket.send(JSON.stringify({ type: "auth", access_token: token }));
    },
    options,
  );
  socket.addEventListener(
    "message",
    (event) => {
      let message: unknown;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        giveUp();
        return;
      }
      if (!isRecord(message)) return;
      if (message.type === "auth_invalid") fail(ERR_INVALID_AUTH);
      if (message.type !== "auth_ok" || !settle()) return;
      // The library keeps the id 1 for this message: Home Assistant may then send several at once.
      socket.send(
        JSON.stringify({ id: 1, type: "supported_features", features: { coalesce_messages: 1 } }),
      );
      resolve(Object.assign(socket, { haVersion: text(message.ha_version) ?? "" }));
    },
    options,
  );
  return { socket: promise, giveUp };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function list(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`);
  return value as unknown[];
}

function strings(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? (value as unknown[]).filter((item): item is string => typeof item === "string")
    : [];
}

function parseConfig(raw: unknown): HaHouse {
  if (!isRecord(raw)) throw new Error("get_config answered no object");
  const timeZone = text(raw.time_zone);
  const language = text(raw.language);
  if (timeZone === undefined || language === undefined) {
    throw new Error("get_config has no time_zone or language");
  }
  return { timeZone, language };
}

/** The `notify` services of a `get_services` answer, as `notify.<name>`. */
function parseNotifyServices(raw: unknown): ReadonlySet<string> {
  if (!isRecord(raw)) throw new Error("get_services answered no object");
  const notify = raw[NOTIFY_DOMAIN];
  if (!isRecord(notify)) return new Set();
  return new Set(Object.keys(notify).map((name) => `${NOTIFY_PREFIX}${name}`));
}

/** A `service_registered` or `service_removed` event of the `notify` domain. */
function isNotifyEvent(event: unknown): boolean {
  return isRecord(event) && isRecord(event.data) && event.data.domain === NOTIFY_DOMAIN;
}

function parseEntities(raw: unknown): ReadonlyMap<string, EntityEntry> {
  const map = new Map<string, EntityEntry>();
  for (const item of list(raw, "the entity registry")) {
    if (!isRecord(item)) continue;
    const id = text(item.entity_id);
    if (id === undefined) continue;
    map.set(id, {
      deviceId: text(item.device_id),
      areaId: text(item.area_id),
      labels: strings(item.labels),
      disabled: typeof item.disabled_by === "string",
      name: text(item.name),
      originalName: text(item.original_name),
    });
  }
  return map;
}

function parseDevices(raw: unknown): ReadonlyMap<string, DeviceEntry> {
  const map = new Map<string, DeviceEntry>();
  for (const item of list(raw, "the device registry")) {
    if (!isRecord(item)) continue;
    const id = text(item.id);
    if (id === undefined) continue;
    const identifiers: (readonly [string, string])[] = [];
    if (Array.isArray(item.identifiers)) {
      for (const pair of item.identifiers as unknown[]) {
        if (!Array.isArray(pair)) continue;
        const [a, b] = pair as unknown[];
        if (typeof a === "string" && typeof b === "string") identifiers.push([a, b]);
      }
    }
    map.set(id, { identifiers, areaId: text(item.area_id) });
  }
  return map;
}

function parseAreas(raw: unknown): ReadonlyMap<string, AreaEntry> {
  const map = new Map<string, AreaEntry>();
  for (const item of list(raw, "the area registry")) {
    if (!isRecord(item)) continue;
    const id = text(item.area_id);
    const name = text(item.name);
    if (id !== undefined && name !== undefined) map.set(id, { name, labels: strings(item.labels) });
  }
  return map;
}

function parseLabels(raw: unknown): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const item of list(raw, "the label registry")) {
    if (!isRecord(item)) continue;
    const id = text(item.label_id);
    const name = text(item.name);
    if (id !== undefined && name !== undefined) map.set(id, name);
  }
  return map;
}

/** `z2m:<address>` for a device that Zigbee2MQTT announced to Home Assistant. */
function valveIdOf(device: DeviceEntry): string | undefined {
  for (const [domain, value] of device.identifiers) {
    if (domain === "mqtt" && value.startsWith(Z2M_IDENTIFIER_PREFIX)) {
      return `z2m:${value.slice(Z2M_IDENTIFIER_PREFIX.length)}`;
    }
  }
  return undefined;
}

function buildSnapshot(
  entities: ReadonlyMap<string, EntityEntry>,
  devices: ReadonlyMap<string, DeviceEntry>,
  areas: ReadonlyMap<string, AreaEntry>,
  labels: ReadonlyMap<string, string>,
): HaSnapshot {
  const valveAreas = new Map<string, string | null>();
  for (const device of devices.values()) {
    const valveId = valveIdOf(device);
    if (valveId !== undefined) valveAreas.set(valveId, device.areaId ?? null);
  }
  const held = new Map<string, HaEntity>();
  for (const [id, entry] of entities) {
    const deviceArea =
      entry.deviceId === undefined ? undefined : devices.get(entry.deviceId)?.areaId;
    held.set(id, { areaId: entry.areaId ?? deviceArea, labels: entry.labels });
  }
  return { areas, valveAreas, entities: held, labels };
}

function snapshotKey(value: HaSnapshot): string {
  return JSON.stringify([
    [...value.areas],
    [...value.valveAreas],
    [...value.entities],
    [...value.labels],
  ]);
}

function parseTime(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** A full state object; `last_reported` is missing from some, then `last_updated` stands in. */
function parseState(raw: unknown): { entityId: string; record: StateRecord } | undefined {
  if (!isRecord(raw)) return undefined;
  const entityId = text(raw.entity_id);
  const state = text(raw.state);
  if (entityId === undefined || state === undefined) return undefined;
  const attributes = isRecord(raw.attributes) ? raw.attributes : {};
  return {
    entityId,
    record: {
      state,
      unit: text(attributes.unit_of_measurement),
      deviceClass: text(attributes.device_class),
      friendlyName: text(attributes.friendly_name),
      reportedAt: parseTime(raw.last_reported) ?? parseTime(raw.last_updated),
      changedAt: parseTime(raw.last_changed),
      updatedAt: parseTime(raw.last_updated),
      outdoorCelsius: outdoorCelsius(entityId, state, attributes),
    },
  };
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** A value in `unit` as °C; undefined for a unit that is no temperature unit. Nothing is rounded. */
function inCelsius(value: number, unit: unknown): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  switch (unit) {
    case "°C":
      return value;
    case "°F":
      return ((value - 32) * 5) / 9;
    case "K":
      return value - 273.15;
    default:
      return undefined;
  }
}

/** The state text as °C; nothing is rounded. */
function toCelsius(record: StateRecord): number | undefined {
  if (!NUMBER.test(record.state)) return undefined;
  return inCelsius(Number(record.state), record.unit);
}

/**
 * An outdoor source's state in °C: a `weather` entity's `temperature` attribute in its
 * `temperature_unit`, a `sensor`'s state in its `unit_of_measurement`, °F and K converted.
 * Undefined while the state is `unavailable` or `unknown`; null when it holds no temperature.
 */
export function outdoorCelsius(
  entityId: string,
  state: string,
  attributes: Readonly<Record<string, unknown>>,
): number | null | undefined {
  if (state === "unavailable" || state === "unknown") return undefined;
  if (entityId.startsWith("weather.")) {
    const value = attributes.temperature;
    if (typeof value !== "number") return null;
    return inCelsius(value, attributes.temperature_unit) ?? null;
  }
  if (entityId.startsWith("sensor.") && NUMBER.test(state)) {
    return inCelsius(Number(state), attributes.unit_of_measurement) ?? null;
  }
  return null;
}

/**
 * The samples of `entityId` in a `history/history_during_period` answer, in time order. Home
 * Assistant answers in its compressed form: per entity a list of `{ s, a, lu }`, `lu` in seconds
 * (M23). A row without a temperature gives no sample; a malformed answer gives none.
 */
export function parseOutdoorHistory(raw: unknown, entityId: string): readonly OutdoorSample[] {
  if (!isRecord(raw)) return [];
  const rows = raw[entityId];
  if (!Array.isArray(rows)) return [];
  const samples: OutdoorSample[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row) || typeof row.s !== "string") continue;
    if (typeof row.lu !== "number" || !Number.isFinite(row.lu)) continue;
    const celsius = outdoorCelsius(entityId, row.s, isRecord(row.a) ? row.a : {});
    if (typeof celsius === "number") samples.push({ celsius, at: historyInstant(row.lu) });
  }
  return samples.sort((a, b) => a.at - b.at);
}

/**
 * A history `lu` (seconds) as the live state's `last_updated` gives it: `Date.parse` truncates its
 * microseconds to the millisecond. `lu` is first rounded to the microsecond, so a float a step
 * below a whole millisecond is not truncated to the one before.
 */
function historyInstant(lu: number): number {
  return Math.floor(Math.round(lu * 1e6) / 1000);
}

/** What the history says of one tracker: its last reporting state and last home-value change. */
export type PresenceHistory = Readonly<{ lastState: string; lastAt: number | undefined }>;

const NOT_REPORTING: readonly string[] = ["unavailable", "unknown"];

/** Whether a tracker in this state counts as home (H3); undefined while it does not report. */
function homeValue(
  ref: string,
  state: string,
  zoneNames: ReadonlyMap<string, string | undefined>,
): boolean | undefined {
  return trackerHome(ref, { state, lastState: state, lastAt: undefined }, zoneNames);
}

/**
 * The trackers in a `history/history_during_period` answer (H15, variant B), keyed by tracker ref
 * (`ha:<entity id>`). Consecutive reporting states are compared by home value (`trackerHome`
 * against `zoneNames`): the first row (the window's start state) is no change, nor is a state
 * repeated with a new time (a Home Assistant restart, device-notes item 28), a pass through
 * `unavailable`/`unknown`, or a move between two not-home states. `lastAt` is the last change, or
 * undefined when there is none. A tracker with no reporting row is left out; a malformed answer
 * gives none.
 */
export function parsePresenceHistory(
  raw: unknown,
  zoneNames: ReadonlyMap<string, string | undefined>,
): ReadonlyMap<string, PresenceHistory> {
  const found = new Map<string, PresenceHistory>();
  if (!isRecord(raw)) return found;
  for (const [entityId, rows] of Object.entries(raw)) {
    if (!Array.isArray(rows)) continue;
    const ref = `ha:${entityId}`;
    const ordered = (rows as unknown[])
      .filter(
        (row): row is Readonly<{ s: string; lu: number }> =>
          isRecord(row) &&
          typeof row.s === "string" &&
          typeof row.lu === "number" &&
          Number.isFinite(row.lu),
      )
      .filter((row) => !NOT_REPORTING.includes(row.s))
      .sort((a, b) => a.lu - b.lu);
    let last: PresenceHistory | undefined;
    for (const row of ordered) {
      const changed =
        last !== undefined &&
        homeValue(ref, row.s, zoneNames) !== homeValue(ref, last.lastState, zoneNames);
      last = { lastState: row.s, lastAt: changed ? historyInstant(row.lu) : last?.lastAt };
    }
    if (last !== undefined) found.set(ref, last);
  }
  return found;
}

function sameNames(
  a: ReadonlyMap<string, string | undefined>,
  b: ReadonlyMap<string, string | undefined>,
): boolean {
  return a.size === b.size && [...a].every(([ref, name]) => b.get(ref) === name);
}

function sameSensor(a: HaSensor | undefined, b: HaSensor | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.celsius === b.celsius &&
    a.lastReportedAt === b.lastReportedAt &&
    a.observable === b.observable
  );
}

export function createHaLink(
  options: NonNullable<HaOptions>,
  clock: Clock,
  log: HaLog = consoleLog,
): HaLink {
  const baseUrl = options.url.replace(/\/+$/, "");
  const stopController = new AbortController();

  let listener: ((event: HaEvent) => void) | undefined;
  let started = false;
  let stopped = false;
  let state: HaLinkState = "connecting";
  let loadedOnce = false;
  let house: HaHouse | undefined;
  let entities: ReadonlyMap<string, EntityEntry> = new Map();
  let devices: ReadonlyMap<string, DeviceEntry> = new Map();
  let areas: ReadonlyMap<string, AreaEntry> = new Map();
  let labels: ReadonlyMap<string, string> = new Map();
  let notifyServices: ReadonlySet<string> | undefined;
  let current: HaSnapshot | undefined;
  let loads = 0;
  let snapshotSeen = "";
  let byDevice: ReadonlyMap<string, readonly string[]> = new Map();
  // Private and changed in place: one websocket event must not copy the whole house.
  let states = new Map<string, StateRecord>();
  let watched: ReadonlySet<string> = new Set();
  const kept = new Map<string, Kept>();
  let view: ReadonlyMap<string, HaSensor> = new Map();
  // The last `on`/`off` of each watched contact and its `last_changed`, through `unavailable`.
  const keptContacts = new Map<string, Readonly<{ open: boolean; at: number | undefined }>>();
  let contactView: ReadonlyMap<string, ContactReading> = new Map();
  const warnedNoDevice = new Set<string>();
  // The outdoor source (S9, S14). The samples array is replaced, never changed in place.
  let outdoorId: string | undefined;
  let outdoorWindowMs = 0;
  let outdoorWatchedAt = 0;
  let outdoorSamples: readonly OutdoorSample[] = [];
  let outdoorState: OutdoorReading["state"] = "unknown";
  let outdoorSince: number | undefined;
  // The load whose failed history read was logged: one warning per load.
  let historyWarnedFor: number | undefined;
  // The presence entities (H3, H15), entity ids without `ha:`, kept apart from `watched`.
  let presenceTrackers: readonly string[] = [];
  let presenceKeepHome: readonly string[] = [];
  let presenceZones: readonly string[] = [];
  let presenceNearZones: readonly string[] = [];
  // The last reporting state of each tracker and keep-home entity and its last home-value change.
  const keptPresence = new Map<string, PresenceHistory>();
  let presenceView: ReadonlyMap<string, TrackerReading> = new Map();
  // The names of the home zones, which say what counts as home, and of the near-home zones.
  let zoneView: ReadonlyMap<string, string | undefined> = new Map();
  let nearZoneView: ReadonlyMap<string, string | undefined> = new Map();
  // When the link was lost, until the trackers' history since then has been read (H15).
  let presenceLostAt: number | undefined;
  // A load after a loss waits for that history; meanwhile the kept values do not move.
  let presenceBackfilling = false;
  // The heat outputs (entity ids without `ha:`), kept apart from `watched`, and their readings.
  let heatOutputIds: ReadonlySet<string> = new Set();
  let heatOutputView: ReadonlyMap<string, HeatOutputReading> = new Map();

  // The calendar that plans a Vacation (H15).
  const calendar = createCalendarWatch({
    clock,
    stateOf: calendarState,
    send: askCalendar,
    changed,
    failed(code) {
      log.warn("reading the vacation calendar failed", { error: code });
    },
  });

  let connection: Connection | undefined;
  // The last connect: at most one is on its way.
  let login: Login | undefined;
  let cancelPings: (() => void) | undefined;
  let loadId = 0;
  let cancelRetry: (() => void) | undefined;
  let cancelPoll: (() => void) | undefined;
  let polling = false;
  // A subscription is recorded when it is asked for, not when it is answered: the library renews
  // one that was in flight when the connection dropped, so asking again would double it.
  const subscriptions = new Map<string, Promise<unknown>>();
  const pendingReloads = new Set<RegistryKind>();
  // One queue holds registry reloads and label batches; one job runs at a time.
  const jobs: Job[] = [];
  let working = false;
  // The registries whose events the running batch's final reload takes in.
  const folded = new Set<RegistryKind>();
  // The registries whose failed reload is asked for again, with the cancel of its timer.
  const retries = new Map<RegistryKind, () => void>();

  function emit(event: HaEvent): void {
    if (!stopped) listener?.(event);
  }

  function registriesChanged(): void {
    if (state === "up") emit({ kind: "registries_changed" });
  }

  function changed(): void {
    if (state === "up") emit({ kind: "changed" });
  }

  function reindex(): void {
    const index = new Map<string, string[]>();
    for (const [id, entry] of entities) {
      if (entry.deviceId === undefined) continue;
      const members = index.get(entry.deviceId);
      if (members === undefined) index.set(entry.deviceId, [id]);
      else members.push(id);
    }
    byDevice = index;
  }

  /** The entities whose `last_reported` says whether this sensor is alive, itself included. */
  function deviceMembers(entityId: string): readonly string[] {
    const deviceId = entities.get(entityId)?.deviceId;
    if (deviceId === undefined) return [entityId];
    const members = (byDevice.get(deviceId) ?? []).filter(
      (id) => entities.get(id)?.disabled !== true,
    );
    return members.includes(entityId) ? members : [...members, entityId];
  }

  function computeSensor(entityId: string): HaSensor | undefined {
    const own = states.get(entityId);
    if (own === undefined) return undefined;
    const before = kept.get(entityId);
    const celsius = toCelsius(own) ?? before?.celsius;
    let newest: number | undefined;
    for (const member of deviceMembers(entityId)) {
      const record = states.get(member);
      if (record === undefined || record.state === "unavailable") continue;
      if (record.reportedAt === undefined) continue;
      newest = newest === undefined ? record.reportedAt : Math.max(newest, record.reportedAt);
    }
    const previous = before?.lastReportedAt;
    const lastReportedAt =
      newest === undefined
        ? previous
        : previous === undefined
          ? newest
          : Math.max(previous, newest);
    kept.set(entityId, { celsius, lastReportedAt });
    const observable = entities.get(entityId)?.deviceId !== undefined;
    if (!observable && !warnedNoDevice.has(entityId)) {
      warnedNoDevice.add(entityId);
      log.warn("the sensor entity has no device; it is used as if it were live", { entityId });
    }
    return { celsius, lastReportedAt, observable };
  }

  function computeContact(entityId: string): ContactReading | undefined {
    const own = states.get(entityId);
    if (own === undefined) return undefined;
    if (own.state === "on" || own.state === "off") {
      keptContacts.set(entityId, { open: own.state === "on", at: own.changedAt });
    }
    const last = keptContacts.get(entityId);
    return {
      open: own.state === "on" ? true : own.state === "off" ? false : undefined,
      changedAt: own.changedAt,
      lastOpen: last?.open,
      lastAt: last?.at,
    };
  }

  function sameContact(a: ContactReading | undefined, b: ContactReading | undefined): boolean {
    return (
      a === b ||
      (a !== undefined &&
        b !== undefined &&
        a.open === b.open &&
        a.changedAt === b.changedAt &&
        a.lastOpen === b.lastOpen &&
        a.lastAt === b.lastAt)
    );
  }

  function presenceIds(): readonly string[] {
    return [...new Set([...presenceTrackers, ...presenceKeepHome])];
  }

  /**
   * Takes in a reporting state of a tracker or keep-home entity (H3): the first one seen keeps its
   * `at`; after that `lastAt` moves to `at` only when the home value changes.
   */
  function takePresence(entityId: string, state: string, at: number | undefined): void {
    const before = keptPresence.get(entityId);
    if (before === undefined) {
      keptPresence.set(entityId, { lastState: state, lastAt: at });
      return;
    }
    if (before.lastState === state) return;
    const ref = `ha:${entityId}`;
    const changed = homeValue(ref, state, zoneView) !== homeValue(ref, before.lastState, zoneView);
    keptPresence.set(entityId, { lastState: state, lastAt: changed ? at : before.lastAt });
  }

  /** The zones' names by ref; undefined for one Home Assistant does not have. */
  function zoneNamesOf(ids: readonly string[]): ReadonlyMap<string, string | undefined> {
    return new Map(ids.map((id) => [`ha:${id}`, states.get(id)?.friendlyName]));
  }

  /** Recomputes the presence readings and zone names; true when any of them differs. */
  function refreshPresence(): boolean {
    const zones = zoneNamesOf(presenceZones);
    const nearZones = zoneNamesOf(presenceNearZones);
    let differs = !sameNames(zones, zoneView) || !sameNames(nearZones, nearZoneView);
    zoneView = zones;
    nearZoneView = nearZones;
    const next = new Map<string, TrackerReading>();
    for (const id of presenceIds()) {
      const record = states.get(id);
      if (record !== undefined && !presenceBackfilling && !NOT_REPORTING.includes(record.state)) {
        takePresence(id, record.state, record.changedAt ?? clock.nowMs());
      }
      const kept = keptPresence.get(id);
      const reading: TrackerReading = {
        state: record?.state,
        lastState: kept?.lastState,
        lastAt: kept?.lastAt,
      };
      const ref = `ha:${id}`;
      const old = presenceView.get(ref);
      if (
        old === undefined ||
        old.state !== reading.state ||
        old.lastState !== reading.lastState ||
        old.lastAt !== reading.lastAt
      ) {
        differs = true;
      }
      next.set(ref, reading);
    }
    if (next.size !== presenceView.size) differs = true;
    presenceView = next;
    return differs;
  }

  /** One heat output as Home Assistant shows it now. */
  function heatOutputReading(entityId: string): HeatOutputReading {
    const record = states.get(entityId);
    if (record === undefined) {
      return { entityId, state: entities.has(entityId) ? "unavailable" : "missing" };
    }
    const state = record.state === "on" || record.state === "off" ? record.state : "unavailable";
    return { entityId, state };
  }

  /** Recomputes the heat output readings; true when any of them differs. */
  function refreshHeatOutputs(): boolean {
    const next = new Map<string, HeatOutputReading>();
    let differs = false;
    for (const id of heatOutputIds) {
      const reading = heatOutputReading(id);
      if (heatOutputView.get(id)?.state !== reading.state) differs = true;
      next.set(id, reading);
    }
    if (next.size !== heatOutputView.size) differs = true;
    heatOutputView = next;
    return differs;
  }

  /** The calendar's state; it shows a value while an event runs (`on`) or none does (`off`). */
  function calendarState(entityId: string): CalendarReading["state"] {
    if (state !== "up") return "unknown";
    const record = states.get(entityId);
    if (record === undefined) return entities.has(entityId) ? "unavailable" : "missing";
    return record.state === "on" || record.state === "off" ? "available" : "unavailable";
  }

  async function askCalendar(question: CalendarQuestion): Promise<unknown> {
    const conn = connection;
    if (conn === undefined || state !== "up") throw new HeatmasterError(LINK_DOWN);
    try {
      return await conn.sendMessagePromise<unknown>(question);
    } catch (error) {
      throw new HeatmasterError(errorCode(error));
    }
  }

  /**
   * Recomputes every watched sensor, contact, presence entity, heat output and the calendar's
   * state; true when any of them differs.
   */
  function refresh(): boolean {
    const next = new Map<string, HaSensor>();
    const nextContacts = new Map<string, ContactReading>();
    let differs = false;
    for (const id of watched) {
      if (isContact(id)) {
        const contact = computeContact(id);
        if (contact !== undefined) nextContacts.set(id, contact);
        if (!sameContact(contact, contactView.get(id))) differs = true;
        continue;
      }
      const sensor = computeSensor(id);
      if (sensor !== undefined) next.set(id, sensor);
      if (!sameSensor(sensor, view.get(id))) differs = true;
    }
    for (const id of contactView.keys()) if (!nextContacts.has(id)) differs = true;
    view = next;
    contactView = nextContacts;
    const presenceDiffers = refreshPresence();
    const outputsDiffer = refreshHeatOutputs();
    const calendarDiffers = calendar.refresh();
    return presenceDiffers || outputsDiffer || calendarDiffers || differs;
  }

  // ---- the outdoor source --------------------------------------------------------------------

  function enterOutdoor(next: OutdoorReading["state"], at: number | undefined): void {
    if (outdoorState === next) return;
    outdoorState = next;
    outdoorSince = at;
  }

  /** Keeps the samples inside the window and the newest older one. */
  function trimSamples(nowMs: number): void {
    const start = nowMs - outdoorWindowMs;
    const inside = outdoorSamples.findIndex((sample) => sample.at >= start);
    const from = inside === -1 ? outdoorSamples.length - 1 : inside - 1;
    if (from > 0) outdoorSamples = outdoorSamples.slice(from);
  }

  /** Adds samples in time order, one per instant (the added one wins); true when any was new. */
  function addSamples(added: readonly OutdoorSample[]): boolean {
    const byAt = new Map(outdoorSamples.map((sample) => [sample.at, sample]));
    let differs = false;
    for (const sample of added) {
      if (byAt.get(sample.at)?.celsius === sample.celsius) continue;
      byAt.set(sample.at, sample);
      differs = true;
    }
    if (!differs) return false;
    outdoorSamples = [...byAt.values()].sort((a, b) => a.at - b.at);
    trimSamples(clock.nowMs());
    return true;
  }

  /** Takes in the source's state as Home Assistant shows it; true when the reading changed. */
  function takeOutdoor(record: StateRecord | undefined): boolean {
    const nowMs = clock.nowMs();
    const [before, since] = [outdoorState, outdoorSince];
    let added = false;
    if (record === undefined || record.outdoorCelsius === null) {
      enterOutdoor("missing", nowMs);
    } else if (record.outdoorCelsius === undefined) {
      enterOutdoor("unavailable", record.changedAt ?? record.updatedAt ?? nowMs);
    } else {
      const at = record.updatedAt ?? nowMs;
      enterOutdoor("available", at);
      added = addSamples([{ celsius: record.outdoorCelsius, at }]);
    }
    return added || outdoorState !== before || outdoorSince !== since;
  }

  /**
   * Reads the source's recorder history over the window, with the state in force at its start,
   * and adds its samples (S14). A failure is logged once per load; the samples are then the
   * current state and the changes that follow.
   */
  async function backfill(): Promise<void> {
    const conn = connection;
    const entityId = outdoorId;
    const id = loadId;
    if (conn === undefined || entityId === undefined || state !== "up") return;
    let samples: readonly OutdoorSample[];
    try {
      const raw = await timed(
        conn.sendMessagePromise<unknown>({
          type: "history/history_during_period",
          start_time: new Date(clock.nowMs() - outdoorWindowMs).toISOString(),
          entity_ids: [entityId],
          include_start_time_state: true,
          significant_changes_only: false,
          minimal_response: false,
          no_attributes: false,
        }),
      );
      samples = parseOutdoorHistory(raw, entityId);
    } catch (error) {
      if (stale(id) || historyWarnedFor === id) return;
      historyWarnedFor = id;
      log.warn("reading the outdoor source's history failed", {
        entityId,
        error: errorCode(error),
      });
      return;
    }
    if (stale(id) || entityId !== outdoorId) return;
    if (addSamples(samples)) changed();
  }

  /**
   * At a load after a loss: reads the trackers' recorder history since the loss and sets each
   * tracker's last state and last home-value change from it (H15, variant B), never from the
   * reloaded `last_changed`, which a Home Assistant restart resets. A tracker with no change in the
   * history keeps its `lastAt` from before the loss. A failure is logged once; then each tracker's
   * `lastAt` is the load time. Either way the presence is up afterwards.
   */
  async function backfillPresence(): Promise<void> {
    const conn = connection;
    const id = loadId;
    const from = presenceLostAt;
    const trackers = presenceTrackers;
    if (conn === undefined || from === undefined || state !== "up") return;
    const loadedAt = clock.nowMs();
    let history: ReadonlyMap<string, PresenceHistory> | undefined;
    try {
      const raw = await timed(
        conn.sendMessagePromise<unknown>({
          type: "history/history_during_period",
          start_time: new Date(from).toISOString(),
          entity_ids: [...trackers],
          include_start_time_state: true,
          significant_changes_only: false,
          no_attributes: true,
        }),
      );
      history = parsePresenceHistory(raw, zoneView);
    } catch (error) {
      if (stale(id)) return;
      log.warn("reading the trackers' history failed", { error: errorCode(error) });
    }
    if (stale(id)) return;
    for (const entityId of trackers) {
      const before = keptPresence.get(entityId);
      if (history === undefined) {
        const record = states.get(entityId);
        const lastState =
          record !== undefined && !NOT_REPORTING.includes(record.state)
            ? record.state
            : before?.lastState;
        if (lastState !== undefined) keptPresence.set(entityId, { lastState, lastAt: loadedAt });
        continue;
      }
      const found = history.get(`ha:${entityId}`);
      if (found === undefined) continue;
      // A home value that differs from before the loss with no change in the history (no start
      // row): the change is somewhere in the outage, so it counts from the load.
      const ref = `ha:${entityId}`;
      const unseen =
        before !== undefined &&
        homeValue(ref, found.lastState, zoneView) !== homeValue(ref, before.lastState, zoneView);
      keptPresence.set(entityId, {
        lastState: found.lastState,
        lastAt: found.lastAt ?? (unseen ? loadedAt : before?.lastAt),
      });
    }
    presenceBackfilling = false;
    presenceLostAt = undefined;
    refresh();
    changed();
  }

  function setLinkState(next: HaLinkState): void {
    state = next;
  }

  function isStopped(): boolean {
    return stopped;
  }

  /** The state read anew: an await may have changed it. */
  function isUp(): boolean {
    return state === "up";
  }

  function stale(id: number): boolean {
    return stopped || id !== loadId;
  }

  // ---- REST ----------------------------------------------------------------------------------

  async function fetchOne(entityId: string): Promise<StateRecord | null | undefined> {
    try {
      const response = await fetch(`${baseUrl}/api/states/${encodeURIComponent(entityId)}`, {
        headers: { Authorization: `Bearer ${options.token}` },
        signal: AbortSignal.any([
          stopController.signal,
          AbortSignal.timeout(HA_REQUEST_TIMEOUT_MS),
        ]),
      });
      if (response.status === 404) return null;
      if (!response.ok) {
        log.warn("a state request failed", { entityId, status: response.status });
        return undefined;
      }
      const parsed = parseState(await response.json());
      if (parsed?.entityId !== entityId) {
        log.warn("a state request answered something else", { entityId });
        return undefined;
      }
      return parsed.record;
    } catch (error) {
      if (!stopped) log.warn("a state request failed", { entityId, error: String(error) });
      return undefined;
    }
  }

  /** Asks for the states of these entities; nothing changes for one that fails. */
  async function fetchStates(ids: ReadonlySet<string>): Promise<void> {
    if (ids.size === 0) return;
    const answers = await Promise.all(
      [...ids].map(async (id) => [id, await fetchOne(id)] as const),
    );
    if (stopped || state !== "up") return;
    for (const [id, answer] of answers) {
      if (answer === null) {
        states.delete(id);
        continue;
      }
      if (answer === undefined) continue;
      // An event that arrived while the request was in flight is newer than this answer.
      const known = states.get(id)?.reportedAt;
      if (known !== undefined && answer.reportedAt !== undefined && answer.reportedAt < known) {
        continue;
      }
      states.set(id, answer);
    }
    if (refresh()) changed();
  }

  function isContact(entityId: string): boolean {
    return entityId.startsWith("binary_sensor.");
  }

  function entitiesToAsk(sensorIds: Iterable<string>): Set<string> {
    const ids = new Set<string>();
    for (const sensorId of sensorIds) for (const id of deviceMembers(sensorId)) ids.add(id);
    return ids;
  }

  /** Polls the watched sensors' liveness; contacts are left out, their events say it all. */
  async function poll(): Promise<void> {
    if (polling || state !== "up" || watched.size === 0) return;
    polling = true;
    try {
      await fetchStates(entitiesToAsk([...watched].filter((id) => !isContact(id))));
    } finally {
      polling = false;
    }
  }

  // ---- loading -------------------------------------------------------------------------------

  function onStateChanged(event: unknown): void {
    if (!isRecord(event) || !isRecord(event.data)) return;
    const entityId = text(event.data.entity_id);
    if (entityId === undefined) return;
    if (event.data.new_state === null) states.delete(entityId);
    else {
      const parsed = parseState(event.data.new_state);
      if (parsed === undefined) return;
      states.set(entityId, parsed.record);
    }
    const differs = refresh();
    // Before the load ends the source stays `unknown`; the load reads its state.
    const outdoorDiffers = entityId === outdoorId && isUp() && takeOutdoor(states.get(entityId));
    if (differs || outdoorDiffers) changed();
  }

  function snapshot(kind: RegistryKind): string {
    switch (kind) {
      case "config":
        return JSON.stringify(house ?? null);
      case "entities":
        return JSON.stringify([...entities]);
      case "devices":
        return JSON.stringify([...devices]);
      case "areas":
        return JSON.stringify([...areas]);
      case "labels":
        return JSON.stringify([...labels]);
      case "services":
        return JSON.stringify([...(notifyServices ?? [])].sort());
    }
  }

  /** Settles as `pending` does within HA_LABEL_TIMEOUT_MS, or rejects with TIMED_OUT. */
  function timed<T>(pending: Promise<T>): Promise<T> {
    let cancel: () => void = () => undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      cancel = clock.after(HA_LABEL_TIMEOUT_MS, () => {
        reject(TIMED_OUT);
      });
    });
    return Promise.race([pending, timeout]).finally(() => {
      cancel();
    });
  }

  async function fetchRegistry(
    conn: Connection,
    kind: RegistryKind,
    withTimeout = false,
  ): Promise<() => void> {
    const ask = (type: string): Promise<unknown> => {
      const pending = conn.sendMessagePromise<unknown>({ type });
      return withTimeout ? timed(pending) : pending;
    };
    switch (kind) {
      case "config": {
        const value = parseConfig(await ask("get_config"));
        return () => {
          house = value;
        };
      }
      case "entities": {
        const value = parseEntities(await ask(REGISTRY_COMMANDS.entities));
        return () => {
          entities = value;
        };
      }
      case "devices": {
        const value = parseDevices(await ask(REGISTRY_COMMANDS.devices));
        return () => {
          devices = value;
        };
      }
      case "areas": {
        const value = parseAreas(await ask(REGISTRY_COMMANDS.areas));
        return () => {
          areas = value;
        };
      }
      case "labels": {
        const value = parseLabels(await ask(REGISTRY_COMMANDS.labels));
        return () => {
          labels = value;
        };
      }
      case "services": {
        const value = parseNotifyServices(await ask(REGISTRY_COMMANDS.services));
        return () => {
          notifyServices = value;
        };
      }
    }
  }

  /**
   * Reloads these registries, one after the other, each command timed out, and applies them
   * together: at most one event is sent. `sending` hears each registry just before its command is
   * sent. A failure is logged and changes nothing. Returns undefined, or the code of the failure.
   */
  async function reload(
    conn: Connection,
    kinds: readonly RegistryKind[],
    id: number,
    sending?: (kind: RegistryKind) => void,
  ): Promise<string | undefined> {
    try {
      const applies: (() => void)[] = [];
      for (const kind of kinds) {
        sending?.(kind);
        applies.push(await fetchRegistry(conn, kind, true));
      }
      if (stale(id) || state !== "up") return LINK_DOWN;
      loads += 1;
      const before = kinds.map(snapshot);
      const keyBefore = snapshotSeen;
      for (const apply of applies) apply();
      if (kinds.every((kind, i) => snapshot(kind) === before[i])) return undefined;
      reindex();
      refresh();
      const held = buildSnapshot(entities, devices, areas, labels);
      const key = snapshotKey(held);
      current = held;
      snapshotSeen = key;
      if (key === keyBefore) changed();
      else registriesChanged();
      return undefined;
    } catch (error) {
      if (stale(id)) return LINK_DOWN;
      log.warn("a registry reload failed", { kind: kinds.join(","), error: String(error) });
      return errorCode(error);
    }
  }

  // ---- the write queue -----------------------------------------------------------------------

  function enqueue(job: Job): void {
    const queued =
      job.kind === "reload" &&
      jobs.some((other) => other.kind === "reload" && other.registry === job.registry);
    if (!queued) jobs.push(job);
    void work();
  }

  async function work(): Promise<void> {
    if (working) return;
    working = true;
    try {
      for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) {
        if (job.kind === "batch") await job.run();
        else if (connection !== undefined && state === "up") {
          // A reload the link missed while it was not up comes with the next loading.
          const failure = await reload(connection, [job.registry], loadId);
          if (failure !== undefined && failure !== LINK_DOWN) retryLater(job.registry);
        }
      }
    } finally {
      working = false;
    }
  }

  /**
   * A reload that failed or timed out while the link was up is asked for again after HA_RETRY_MS,
   * once per registry: else its change would wait for the next change of the same registry. A
   * reload lost to a dropped link needs none: the next loading reloads everything.
   */
  function retryLater(kind: RegistryKind): void {
    if (retries.has(kind) || stopped) return;
    retries.set(
      kind,
      clock.after(HA_RETRY_MS, () => {
        retries.delete(kind);
        enqueue({ kind: "reload", registry: kind });
      }),
    );
  }

  function cancelRetries(): void {
    for (const cancel of retries.values()) cancel();
    retries.clear();
  }

  /** Takes queued reloads of these registries out: the running batch does them. */
  function dropQueued(kinds: readonly RegistryKind[]): void {
    for (let i = jobs.length - 1; i >= 0; i -= 1) {
      const job = jobs[i];
      if (job?.kind === "reload" && kinds.includes(job.registry)) jobs.splice(i, 1);
    }
  }

  /**
   * The message for one op, or the code it fails with unsent. An area's or entity's labels are
   * those last sent for it in this batch, else the link's copy, without the labels this batch
   * deleted (Home Assistant drops a deleted label from its wearers).
   */
  function messageFor(
    op: LabelOp,
    sent: ReadonlyMap<string, readonly string[]>,
    deleted: ReadonlySet<string>,
  ): Command | string {
    const live = (labels: readonly string[]): readonly string[] =>
      labels.filter((label) => !deleted.has(label));
    const type = LABEL_COMMANDS[op.kind];
    switch (op.kind) {
      case "createLabel":
        return { type, name: op.name };
      case "renameLabel":
        return { type, label_id: op.labelId, name: op.name };
      case "deleteLabel":
        return { type, label_id: op.labelId };
      case "labelArea": {
        const current = sent.get(`area:${op.areaId}`) ?? areas.get(op.areaId)?.labels;
        if (current === undefined) return NOT_FOUND;
        return { type, area_id: op.areaId, labels: merged(live(current), op.add, op.remove) };
      }
      case "labelEntity": {
        const current = sent.get(`entity:${op.entityId}`) ?? entities.get(op.entityId)?.labels;
        if (current === undefined) return NOT_FOUND;
        return { type, entity_id: op.entityId, labels: merged(live(current), op.add, op.remove) };
      }
    }
  }

  /** One label batch; see `writeLabels`. */
  async function runBatch(ops: readonly LabelOp[]): Promise<LabelWriteResult> {
    const done: LabelOp[] = [];
    const failed: { op: LabelOp; error: string }[] = [];
    const created = new Map<string, string>();
    const unanswered: LabelOp[] = [];
    let settled = false;
    const conn = connection;
    const id = loadId;
    if (conn === undefined || state !== "up") {
      const all = ops.map((op) => ({ op, error: LINK_DOWN }));
      return { done, failed: all, created, unanswered, settled };
    }
    for (const kind of BATCH_REGISTRIES) folded.add(kind);
    dropQueued(BATCH_REGISTRIES);
    try {
      // A fresh copy of the labels R17 merges with. Known limit: a user edit that lands between
      // this reload and the op is overwritten, because Home Assistant has no compare-and-set.
      const unloaded = await reload(conn, PRE_BATCH_REGISTRIES, id);
      // The labels each area and entity was last sent in this batch, keyed `area:`/`entity:`.
      const sent = new Map<string, readonly string[]>();
      // The labels whose create in this batch did not give them, with the create's error.
      const missing = new Map<string, string>();
      // The labels this batch deleted. `mirrorLabels` puts every delete last; this keeps a label op
      // after one from sending the deleted label back all the same.
      const deleted = new Set<string>();
      for (const op of ops) {
        const blocked =
          unloaded ??
          (stale(id) || !isUp() ? LINK_DOWN : undefined) ??
          reliesOn(op)
            .map((label) => missing.get(label))
            .find((error) => error !== undefined);
        if (blocked !== undefined) {
          failed.push({ op, error: blocked });
          continue;
        }
        const message = messageFor(op, sent, deleted);
        if (typeof message === "string") {
          failed.push({ op, error: message });
          continue;
        }
        let answer: unknown;
        try {
          answer = await timed(conn.sendMessagePromise<unknown>(message));
        } catch (error) {
          const code = errorCode(error);
          failed.push({ op, error: code });
          if (code === TIMEOUT || code === LINK_DOWN) unanswered.push(op);
          if (op.kind === "createLabel") missing.set(op.name, code);
          continue;
        }
        if (op.kind === "createLabel") {
          const labelId = isRecord(answer) ? text(answer.label_id) : undefined;
          if (labelId !== undefined) created.set(op.name, labelId);
          if (labelId !== op.name) {
            // Another id (a `_2` of a taken one) is a numbered, foreign label: nothing may use it.
            const error = labelId === undefined ? UNKNOWN_ERROR : LABEL_CLASH;
            failed.push({ op, error });
            missing.set(op.name, error);
            continue;
          }
        }
        if (op.kind === "labelArea" || op.kind === "labelEntity") {
          const key = op.kind === "labelArea" ? `area:${op.areaId}` : `entity:${op.entityId}`;
          sent.set(key, message.labels as readonly string[]);
        }
        if (op.kind === "deleteLabel") deleted.add(op.labelId);
        done.push(op);
      }
      if (!stale(id)) {
        // A registry stops folding as its command is sent: its answer may predate an event that
        // arrives before it (in the same coalesced frame), and that event needs its own reload.
        const unreloaded = await reload(conn, BATCH_REGISTRIES, id, (kind) => folded.delete(kind));
        settled = unreloaded === undefined && !stale(id);
        // The events folded into a reload that failed still need theirs.
        if (unreloaded !== undefined && !stale(id)) {
          for (const kind of BATCH_REGISTRIES) enqueue({ kind: "reload", registry: kind });
        }
      }
    } finally {
      folded.clear();
    }
    return { done, failed, created, unanswered, settled };
  }

  function onRegistryEvent(kind: RegistryKind): void {
    const conn = connection;
    if (conn === undefined || stopped) return;
    if (state !== "up") {
      pendingReloads.add(kind);
      return;
    }
    if (folded.has(kind)) return;
    enqueue({ kind: "reload", registry: kind });
  }

  async function subscribeAll(conn: Connection): Promise<void> {
    for (const [type, what] of EVENT_TYPES) {
      let pending = subscriptions.get(type);
      if (pending === undefined) {
        pending = conn.subscribeEvents(
          what === "state"
            ? onStateChanged
            : (event: unknown) => {
                // Only the notify domain's services are read: the others' come and go unheard.
                if (what !== "services" || isNotifyEvent(event)) onRegistryEvent(what);
              },
          type,
        );
        subscriptions.set(type, pending);
        // An error result means nothing was subscribed: the next loading asks again.
        pending.catch(() => subscriptions.delete(type));
      }
      await pending;
    }
  }

  /**
   * A service call: `fields` (`service_data`, `target`) are sent beside the domain and service.
   * Rejects with a `HeatmasterError` whose code is `link_down`, `timeout` or Home Assistant's own.
   */
  async function callService(
    domain: string,
    service: string,
    fields: Readonly<{
      service_data?: Readonly<Record<string, unknown>>;
      target?: Readonly<Record<string, unknown>>;
    }>,
  ): Promise<void> {
    const conn = connection;
    if (conn === undefined || stopped || state !== "up") throw new HeatmasterError(LINK_DOWN);
    try {
      await timed(
        conn.sendMessagePromise<unknown>({ type: "call_service", domain, service, ...fields }),
      );
    } catch (error) {
      throw new HeatmasterError(errorCode(error));
    }
  }

  /**
   * One registry write outside the label batches. Rejects with `ha_link_missing` while the link is
   * not up, and with `ha_write_failed` and Home Assistant's code (or `timeout`) when it fails.
   */
  async function writeRegistry(message: Readonly<Record<string, unknown> & { type: string }>) {
    const conn = connection;
    if (conn === undefined || stopped || state !== "up") throw new HeatmasterError(LINK_MISSING);
    try {
      return await timed(conn.sendMessagePromise<unknown>(message));
    } catch (error) {
      throw new HeatmasterError(WRITE_FAILED, { code: errorCode(error) });
    }
  }

  async function load(conn: Connection, id: number): Promise<void> {
    try {
      await subscribeAll(conn);
      if (stale(id)) return;
      const applyConfig = await fetchRegistry(conn, "config");
      if (stale(id)) return;
      const applyEntities = await fetchRegistry(conn, "entities");
      if (stale(id)) return;
      const applyDevices = await fetchRegistry(conn, "devices");
      if (stale(id)) return;
      const applyAreas = await fetchRegistry(conn, "areas");
      if (stale(id)) return;
      const applyLabels = await fetchRegistry(conn, "labels");
      if (stale(id)) return;
      const applyServices = await fetchRegistry(conn, "services");
      if (stale(id)) return;
      const raw = list(
        await conn.sendMessagePromise<unknown>({ type: "get_states" }),
        "get_states",
      );
      if (stale(id)) return;
      const loaded = new Map<string, StateRecord>();
      for (const item of raw) {
        const parsed = parseState(item);
        if (parsed !== undefined) loaded.set(parsed.entityId, parsed.record);
      }
      applyConfig();
      applyEntities();
      applyDevices();
      applyAreas();
      applyLabels();
      applyServices();
      current = buildSnapshot(entities, devices, areas, labels);
      snapshotSeen = snapshotKey(current);
      loads += 1;
      states = loaded;
      // After a loss the trackers' kept values come from the history, not the reloaded states.
      presenceBackfilling = presenceLostAt !== undefined && presenceTrackers.length > 0;
      if (!presenceBackfilling) presenceLostAt = undefined;
      reindex();
      refresh();
      if (outdoorId !== undefined) takeOutdoor(states.get(outdoorId));
      loadedOnce = true;
      setLinkState("up");
      cancelPoll?.();
      cancelPoll = clock.every(HA_POLL_MS, () => {
        void poll();
      });
      emit({ kind: "link_up" });
      // After the listener, which knows the house's zone only now.
      calendar.refresh();
      for (const kind of pendingReloads) enqueue({ kind: "reload", registry: kind });
      pendingReloads.clear();
      void backfill();
      if (presenceBackfilling) void backfillPresence();
    } catch (error) {
      if (stale(id)) return;
      log.warn("loading from Home Assistant failed", { error: String(error) });
      // A lost connection comes back through the library's `ready` event, which loads again.
      if (isConnectionLost(error) || !conn.connected) return;
      cancelRetry?.();
      cancelRetry = clock.after(HA_RETRY_MS, () => {
        cancelRetry = undefined;
        loadId += 1;
        void load(conn, loadId);
      });
    }
  }

  /**
   * Asks Home Assistant for a sign of life every HA_PING_MS for as long as this connection lasts:
   * a socket can be dead without a close. HA_PING_MISSES pings in a row without an answer in
   * HA_REQUEST_TIMEOUT_MS force a new connection; one alone does not, as a busy Home Assistant can
   * be slow. The count is this connection's own.
   */
  function startPings(conn: Connection): void {
    let misses = 0;
    let cancelLimit: (() => void) | undefined;
    const cancelEvery = clock.every(HA_PING_MS, () => {
      let late = false;
      const cancel = clock.after(HA_REQUEST_TIMEOUT_MS, () => {
        late = true;
        misses += 1;
        if (misses < HA_PING_MISSES) return;
        log.warn("Home Assistant does not answer; connecting again");
        // Fires `disconnected` at once, which stops the pings.
        conn.reconnect(true);
      });
      cancelLimit = cancel;
      conn.ping().then(
        () => {
          if (late) return;
          cancel();
          misses = 0;
        },
        // A ping that could not be sent or was cut off is no answer: its limit counts it, unless
        // the connection's end has cancelled that.
        () => undefined,
      );
    });
    cancelPings = () => {
      cancelEvery();
      cancelLimit?.();
      cancelPings = undefined;
    };
  }

  /** A socket is connected and logged in: at the first connect and at every reconnect. */
  function onConnected(conn: Connection): void {
    cancelPings?.();
    startPings(conn);
    beginLoad(conn);
  }

  function beginLoad(conn: Connection): void {
    loadId += 1;
    cancelRetry?.();
    cancelRetry = undefined;
    void load(conn, loadId);
  }

  function onDisconnected(): void {
    loadId += 1;
    cancelPings?.();
    cancelRetry?.();
    cancelRetry = undefined;
    cancelRetries();
    cancelPoll?.();
    cancelPoll = undefined;
    if (stopped) return;
    if (outdoorId !== undefined) enterOutdoor("unknown", clock.nowMs());
    if (loadedOnce) presenceLostAt ??= clock.nowMs();
    const wasUp = state === "up";
    setLinkState(loadedOnce ? "down" : "connecting");
    calendar.refresh();
    if (wasUp) emit({ kind: "link_down" });
  }

  async function connectLoop(): Promise<void> {
    const auth = createLongLivedTokenAuth(baseUrl, options.token);
    while (!stopped) {
      let conn: Connection;
      try {
        conn = await createConnection({
          auth,
          setupRetry: 0,
          // The library calls it for every reconnect too.
          createSocket: () => {
            login = logIn(auth.wsUrl, auth.accessToken, clock);
            return login.socket;
          },
        });
      } catch (error) {
        if (isStopped()) return;
        if (error === ERR_INVALID_AUTH) {
          // Repeated failed logins make Home Assistant warn its user, so nothing more is tried.
          setLinkState("auth_invalid");
          return;
        }
        await new Promise<void>((resolve) => {
          cancelRetry = clock.after(HA_RETRY_MS, () => {
            cancelRetry = undefined;
            resolve();
          });
        });
        continue;
      }
      if (isStopped()) {
        conn.close();
        return;
      }
      connection = conn;
      conn.addEventListener("disconnected", onDisconnected);
      conn.addEventListener("ready", () => {
        onConnected(conn);
      });
      conn.addEventListener("reconnect-error", (_conn, error) => {
        if (error === ERR_INVALID_AUTH && !stopped) setLinkState("auth_invalid");
      });
      onConnected(conn);
      return;
    }
  }

  // ---- the public value ----------------------------------------------------------------------

  return {
    start(next) {
      if (started) return;
      started = true;
      listener = next;
      void connectLoop();
    },
    /**
     * Closes the connection, or the one on its way, and cancels the Clock's timers. The library keeps
     * at most one of its own reconnect timers (5 s) alive, which then connects nothing; the process's
     * shutdown must end with `process.exit` and not wait for it.
     */
    async stop() {
      if (stopped) return;
      stopped = true;
      setLinkState("down");
      calendar.refresh();
      loadId += 1;
      cancelRetry?.();
      cancelRetry = undefined;
      cancelRetries();
      cancelPoll?.();
      cancelPoll = undefined;
      cancelPings?.();
      stopController.abort();
      // First the connection, so the library does not take the login given up for one to retry.
      connection?.close();
      login?.giveUp();
      await Promise.resolve();
    },
    state: () => state,
    up: () => state === "up",
    ready: () => loadedOnce,
    house: () => house,
    watch(entityIds) {
      const added = [...entityIds].filter((id) => !watched.has(id));
      watched = new Set(entityIds);
      for (const id of kept.keys()) if (!watched.has(id)) kept.delete(id);
      for (const id of keptContacts.keys()) if (!watched.has(id)) keptContacts.delete(id);
      refresh();
      if (state === "up" && added.length > 0) void fetchStates(entitiesToAsk(added));
    },
    watchOutdoor(entityId, windowMs) {
      if (entityId === outdoorId && windowMs === outdoorWindowMs) return;
      outdoorWindowMs = windowMs;
      if (entityId !== outdoorId) {
        outdoorId = entityId;
        outdoorWatchedAt = clock.nowMs();
        outdoorSamples = [];
        outdoorState = "unknown";
        outdoorSince = outdoorWatchedAt;
        if (entityId !== undefined && state === "up") takeOutdoor(states.get(entityId));
      }
      void backfill();
    },
    watchPresence(trackers, keepHome, zones, nearZones) {
      presenceTrackers = [...trackers];
      presenceKeepHome = [...keepHome];
      presenceZones = [...zones];
      presenceNearZones = [...nearZones];
      const ids = new Set(presenceIds());
      for (const id of keptPresence.keys()) if (!ids.has(id)) keptPresence.delete(id);
      refreshPresence();
    },
    presence() {
      const zones = [...presenceZones, ...presenceNearZones];
      if (presenceIds().length === 0 && zones.length === 0) return undefined;
      const up = state === "up" && !presenceBackfilling;
      return {
        up,
        lostAt: up ? undefined : presenceLostAt,
        readings: presenceView,
        zoneNames: new Map([...zoneView, ...nearZoneView]),
      };
    },
    watchCalendar(entityId, timeZone, readTo) {
      calendar.watch(entityId, timeZone, readTo);
    },
    calendar: () => calendar.reading(),
    outdoor() {
      if (outdoorId === undefined) return undefined;
      trimSamples(clock.nowMs());
      return {
        samples: outdoorSamples,
        state: outdoorState,
        since: outdoorSince,
        watchedAt: outdoorWatchedAt,
      };
    },
    sensor: (entityId) => view.get(entityId),
    sensorInfo(entityId, valveAddresses) {
      const none = { exists: false, isTemperature: false, onValve: false };
      if (!loadedOnce) return none;
      const entry = entities.get(entityId);
      const record = states.get(entityId);
      const deviceId = entry?.deviceId;
      const identifiers = deviceId === undefined ? [] : (devices.get(deviceId)?.identifiers ?? []);
      return {
        exists: entry !== undefined || record !== undefined,
        isTemperature: entityId.startsWith("sensor.") && record?.deviceClass === "temperature",
        onValve: identifiers.some(
          ([domain, value]) =>
            domain === "mqtt" &&
            value.startsWith(Z2M_IDENTIFIER_PREFIX) &&
            valveAddresses.has(value.slice(Z2M_IDENTIFIER_PREFIX.length)),
        ),
      };
    },
    contactInfo(entityId) {
      if (!loadedOnce) return { exists: false, isBinary: false };
      return {
        exists: entities.has(entityId) || states.has(entityId),
        isBinary: entityId.startsWith("binary_sensor."),
      };
    },
    contact: (entityId) => contactView.get(entityId),
    async notify(id, title, message) {
      await callService("persistent_notification", "create", {
        service_data: { notification_id: id, title, message },
      });
    },
    async dismiss(id) {
      await callService("persistent_notification", "dismiss", {
        service_data: { notification_id: id },
      });
    },
    async push(service, title, message, tag) {
      await callService(NOTIFY_DOMAIN, notifyName(service), {
        service_data: { title, message, data: { tag } },
      });
    },
    async clearPush(service, tag) {
      await callService(NOTIFY_DOMAIN, notifyName(service), {
        service_data: { message: CLEAR_NOTIFICATION, data: { tag } },
      });
    },
    notifyServices: () => notifyServices,
    watchHeatOutputs(entityIds) {
      heatOutputIds = new Set(entityIds);
      refreshHeatOutputs();
    },
    heatOutputs: () => (state === "up" ? heatOutputView : NO_HEAT_OUTPUTS),
    async switchHeatOutput(entityId, on) {
      const dot = entityId.indexOf(".");
      if (dot <= 0 || !HEAT_OUTPUT_DOMAINS.includes(entityId.slice(0, dot))) {
        throw new HeatmasterError("entity_invalid", { entityId });
      }
      await callService(entityId.slice(0, dot), on ? "turn_on" : "turn_off", {
        target: { entity_id: entityId },
      });
    },
    entityName(entityId) {
      return (
        states.get(entityId)?.friendlyName ??
        entities.get(entityId)?.name ??
        entities.get(entityId)?.originalName
      );
    },
    areaName: (areaId) => areas.get(areaId)?.name,
    async userGroups(userId) {
      const conn = connection;
      if (conn === undefined || stopped || state !== "up") return undefined;
      try {
        const users = await timed(conn.sendMessagePromise<unknown>({ type: "config/auth/list" }));
        for (const user of list(users, "the user list")) {
          if (!isRecord(user) || user.id !== userId) continue;
          // A deactivated user keeps its groups but may not sign in: it has none here.
          return user.is_active === true ? strings(user.group_ids) : [];
        }
        return [];
      } catch {
        // A refusal and a missing answer both mean the groups are not known.
        return undefined;
      }
    },
    entities(filter) {
      if (state !== "up") throw new HeatmasterError(LINK_MISSING);
      const classes = filter.deviceClass;
      const found: HaEntityInfo[] = [];
      for (const entityId of new Set([...entities.keys(), ...states.keys()])) {
        const entry = entities.get(entityId);
        if (entry?.disabled === true) continue;
        if (filter.domain !== undefined && !entityId.startsWith(`${filter.domain}.`)) continue;
        const record = states.get(entityId);
        if (classes !== undefined && !classes.includes(record?.deviceClass ?? "")) continue;
        const deviceArea =
          entry?.deviceId === undefined ? undefined : devices.get(entry.deviceId)?.areaId;
        found.push({
          entityId,
          name: record?.friendlyName ?? entry?.name ?? entry?.originalName ?? entityId,
          areaId: entry?.areaId ?? deviceArea,
          state: record?.state,
          deviceClass: record?.deviceClass,
        });
      }
      return found.sort(
        (a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId),
      );
    },
    areas() {
      if (state !== "up") throw new HeatmasterError(LINK_MISSING);
      return [...areas]
        .map(([areaId, area]) => ({
          areaId,
          name: area.name,
          ignored: area.labels.includes(IGNORE_LABEL),
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.areaId.localeCompare(b.areaId));
    },
    contactBattery(entityId) {
      if (state !== "up") return undefined;
      for (const member of deviceMembers(entityId)) {
        if (member === entityId) continue;
        const record = states.get(member);
        if (record?.deviceClass !== "battery") continue;
        const level = Number(record.state);
        if (record.state.trim() !== "" && Number.isFinite(level) && level >= 0 && level <= 100) {
          return level;
        }
      }
      return undefined;
    },
    async assignValveArea(valveId, areaId) {
      if (state !== "up") throw new HeatmasterError(LINK_MISSING);
      const deviceId = [...devices].find(([, device]) => valveIdOf(device) === valveId)?.[0];
      if (deviceId === undefined) throw new HeatmasterError("valve_unknown", { valveId });
      await writeRegistry({
        type: "config/device_registry/update",
        device_id: deviceId,
        area_id: areaId,
      });
    },
    async createArea(name) {
      const created = await writeRegistry({ type: "config/area_registry/create", name });
      const areaId = isRecord(created) ? text(created.area_id) : undefined;
      if (areaId === undefined) throw new HeatmasterError(WRITE_FAILED, { code: UNKNOWN_ERROR });
      // Held at once; the reload that `area_registry_updated` queues replaces the map with HA's.
      areas = new Map(areas).set(areaId, {
        name: (isRecord(created) ? text(created.name) : undefined) ?? name,
        labels: [],
      });
      return areaId;
    },
    snapshot: () => current,
    loads: () => loads,
    /**
     * Queues the ops as one batch behind the reloads and batches asked for before. The batch
     * reloads the area and entity registries, sends one command per op with no reload between
     * them, then reloads the label, area and entity registries once, so `snapshot()` shows every
     * done op when it resolves. Label, area and entity events that arrive meanwhile fold into that
     * last reload, until its command for their registry is sent; later ones, and device and config
     * events, queue their reload behind the batch. A queued reload that fails is asked again
     * HA_RETRY_MS later. When the first reload fails, no op is sent and each fails with that
     * reload's code. An op that relies on a label whose create in the batch failed, or was
     * answered with another id (`label_clash`), is not sent and fails with the create's code.
     */
    writeLabels(ops) {
      if (ops.length === 0) {
        return Promise.resolve({
          done: [],
          failed: [],
          created: new Map(),
          unanswered: [],
          settled: false,
        });
      }
      return new Promise((resolve) => {
        enqueue({
          kind: "batch",
          run: async () => {
            try {
              resolve(await runBatch(ops));
            } catch (error) {
              log.warn("a label batch failed", { error: String(error) });
              resolve({
                done: [],
                failed: ops.map((op) => ({ op, error: UNKNOWN_ERROR })),
                created: new Map(),
                unanswered: [],
                settled: false,
              });
            }
          },
        });
      });
    },
  };
}

export function buildHaLink(options: HaOptions, clock: Clock, log?: HaLog): HaLink | undefined {
  return options === undefined ? undefined : createHaLink(options, clock, log);
}

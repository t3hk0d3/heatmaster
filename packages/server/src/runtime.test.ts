import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BUCKET,
  ChangeRefused,
  ConfigError,
  EMPTY_CONFIG,
  EMPTY_LEDGER,
  EMPTY_THERMOSTAT_STATE,
  FRESH_STORED,
  NOTICE_START_GRACE_MS,
  REFILL_MS,
  configToRaw,
  findProfile,
  ledgerToRaw,
  storedFromRaw,
  storedToRaw,
  THERMOSTAT_SETTLE_MS,
  thermostatStateToRaw,
  validateConfig,
} from "@heatmaster/core";
import type {
  AreaMembership,
  Language,
  AreaRoom,
  Binding,
  CalendarEvent,
  CalendarReading,
  Effect,
  HaArea,
  HaSnapshot,
  Ledger,
  Origin,
  PresenceInput,
  Problem,
  RawConfig,
  SettingValues,
  StoredConfig,
  ThermostatCommand,
  ThermostatState,
  VacationEnd,
  ValveRecord,
  World,
} from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createManualClock, type ManualClock } from "../test/manual-clock.ts";
import { rejectionOf } from "../test/rejection.ts";
import { createStubHaLink, type StubHaLink } from "../test/stub-ha-link.ts";
import { createStubTransport, type StubTransport } from "../test/stub-transport.ts";
import { HeatmasterError } from "./errors.ts";
import { HA_LABEL_TIMEOUT_MS } from "./ha-link.ts";
import { windowNotice } from "./notice-sender.ts";
import {
  CLOCK_JUMP_MS,
  DIRECT_ASK_SPACING_MS,
  EVENT_DEBOUNCE_MS,
  HA_SETTLE_MS,
  TICK_INTERVAL_MS,
  createRuntime,
  executeEffects,
  type ApplyOptions,
  type EffectContext,
  type HeatmasterRuntime,
  type RoomStatusSnapshot,
  type RuntimeLog,
  type Snapshot,
} from "./runtime.ts";
import {
  createConfigStore,
  createLedgerStore,
  createPacingStore,
  createThermostatStore,
  type ConfigStore,
  type LedgerStore,
  type PacingStore,
  type ThermostatStore,
} from "./stores.ts";
import type { DeviceInfo } from "./transport.ts";
import { noticeText, stateView } from "./views.ts";

// ---- profile override ----------------------------------------------------------------------------

/** A binding the runtime gets instead of the real one, for the model ids named here. */
const bindingOverrides = new Map<string, Binding>();
/** While set, core's `tick` throws an Error with this message. */
const tickFault: { message: string | undefined } = { message: undefined };
/** Every world core's `tick` was given, oldest first. */
const tickWorlds: World[] = [];
/** The effects the next ticks add at the end of their own, one list per tick, oldest first. */
const tickExtras: Effect[][] = [];

vi.mock("@heatmaster/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@heatmaster/core")>();
  return {
    ...core,
    findProfile: (modelId: string, transport: string) => {
      const found = core.findProfile(modelId === "TRVZB-NOREAD" ? "TRVZB" : modelId, transport);
      const binding = bindingOverrides.get(modelId);
      return found === undefined || binding === undefined ? found : { ...found, binding };
    },
    tick: (world: Parameters<typeof core.tick>[0]) => {
      tickWorlds.push(world);
      if (tickFault.message !== undefined) throw new Error(tickFault.message);
      const result = core.tick(world);
      const extra = tickExtras.shift();
      return extra === undefined ? result : { ...result, effects: [...result.effects, ...extra] };
    },
  };
});

// ---- fixtures ------------------------------------------------------------------------------------

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Monday 2026-11-16, 10:00 in Amsterdam. */
const T = Date.UTC(2026, 10, 16, 9, 0, 0);
const ZONE = "Europe/Amsterdam";
const A = "z2m:0xa1";
const B = "z2m:0xb2";
const C = "z2m:0xc3";
const S = "z2m:0x5e";
const ROOM_SENSOR = "ha:sensor.living";
const TRVZB = findProfile("TRVZB", "z2m");
if (TRVZB === undefined) throw new Error("no TRVZB profile");
const TRVZB_BINDING = TRVZB.binding;
/** The groups of the TRVZB spec, sorted. */
const TRVZB_GROUPS = TRVZB.spec.groups.map((g) => g.group).sort();

/** The same mark on every group of the TRVZB spec. */
function everyGroup<T>(mark: T): Readonly<Record<string, T>> {
  return Object.fromEntries(TRVZB_GROUPS.map((group) => [group, mark]));
}

function trvzb(id: string, modelId = "TRVZB"): DeviceInfo {
  const address = id.slice(4);
  return {
    deviceId: id,
    transport: "z2m",
    address,
    modelId,
    manufacturer: "SONOFF",
    firmware: "1.0",
    name: `valve ${address}`,
  };
}

function sensorDevice(id: string): DeviceInfo {
  return { ...trvzb(id), modelId: "SNZB-02", name: `sensor ${id.slice(4)}` };
}

type RoomSpec = Readonly<{
  id?: string;
  valves?: readonly string[];
  sensors?: readonly string[];
  /** Entity ids of window contacts, listed as `ha:<entity id>`. */
  contacts?: readonly string[];
  /** Entity ids of inner-door contacts, listed after the window contacts. */
  innerDoors?: readonly string[];
}>;

/** Area id to the valves Home Assistant puts in it, in any order. */
type House = Readonly<Record<string, readonly string[]>>;

/** The house of `raw()` without options: valve A in the area `living`. */
const DEFAULT_HOUSE: House = { living: [A] };

/**
 * The house each document built by `raw` was written for: its room specs' areas and valves. A
 * version 3 document names no valve, so the rig puts them in Home Assistant (and in the saved
 * membership) from here.
 */
const housesOf = new WeakMap<RawConfig, House>();

function areaName(areaId: string): string {
  return `Area ${areaId}`;
}

/** What Home Assistant says about `house`: one area per key, each valve's device in its area. */
function haSnapshot(house: House): HaSnapshot {
  const areas = new Map<string, HaArea>();
  const valveAreas = new Map<string, string | null>();
  for (const [areaId, valves] of Object.entries(house)) {
    areas.set(areaId, { name: areaName(areaId), labels: [] });
    for (const valveId of valves) valveAreas.set(valveId, areaId);
  }
  return { areas, valveAreas, entities: new Map(), labels: new Map() };
}

/** The saved membership of `house`: its areas that hold a valve. */
function membershipOf(house: House): AreaMembership {
  const rooms = new Map<string, AreaRoom>();
  for (const areaId of Object.keys(house).sort()) {
    const valveIds = [...(house[areaId] ?? [])].sort();
    if (valveIds.length > 0) rooms.set(areaId, { name: areaName(areaId), valveIds });
  }
  return { rooms, ignored: [] };
}

function week(temperature = 20): NonNullable<RawConfig["schedules"]> {
  const day = { "00:00": 16, "07:00": temperature };
  return [
    {
      id: "main",
      name: "Main",
      week: [{ days: "all", temperature: day }],
    },
  ];
}

/**
 * A version 3 document with schedule `main` as the default and one entry per room spec (`living`,
 * then `room1`, `room2`… unless named), holding the spec's sensors. Its house puts each spec's
 * valves (A unless given) in the spec's area.
 */
function raw(
  options: Readonly<{
    rooms?: readonly RoomSpec[];
    hold?: boolean;
    timezone?: string | null;
    temperature?: number;
    /** False: a document without schedules. */
    schedules?: boolean;
    notifications?: NonNullable<RawConfig["settings"]>["notifications"];
  }> = {},
): RawConfig {
  const timezone = options.timezone === undefined ? ZONE : options.timezone;
  const specs = (options.rooms ?? [{}]).map((room, i) => ({
    ...room,
    id: room.id ?? (i === 0 ? "living" : `room${String(i)}`),
  }));
  const document: RawConfig = {
    settings: {
      hold_writes: options.hold ?? false,
      ...(timezone === null ? {} : { timezone }),
      ...(options.notifications === undefined ? {} : { notifications: options.notifications }),
    },
    ...(options.schedules === false
      ? {}
      : { schedules: week(options.temperature), default_schedule: "main" }),
    rooms: Object.fromEntries(
      specs.map((room) => [
        room.id,
        {
          ...(room.sensors === undefined || room.sensors.length === 0
            ? {}
            : { sensors: room.sensors.map((ref) => ({ ref })) }),
          ...((room.contacts ?? []).length + (room.innerDoors ?? []).length === 0
            ? {}
            : {
                contacts: [
                  ...(room.contacts ?? []).map((entity) => ({
                    ref: `ha:${entity}`,
                    role: "window" as const,
                  })),
                  ...(room.innerDoors ?? []).map((entity) => ({
                    ref: `ha:${entity}`,
                    role: "inner_door" as const,
                  })),
                ],
              }),
        },
      ]),
    ),
  };
  housesOf.set(document, Object.fromEntries(specs.map((room) => [room.id, room.valves ?? [A]])));
  return document;
}

function record(valveId: string, source: "internal" | "external" = "internal"): ValveRecord {
  return {
    valveId,
    profile: "sonoff_trvzb",
    adoptedAt: T - HOUR,
    originals: { sensor_source: source },
  };
}

function ledgerOf(records: readonly ValveRecord[]): Ledger {
  return { records: new Map(records.map((r) => [r.valveId, r])), released: [] };
}

function trvzbMessage(
  token: string,
  source = "local_temperature",
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    temperature_sensor_select: source,
    system_mode: "auto",
    occupied_heating_setpoint: 17,
    frost_protection_temperature: 7,
    open_window: "OFF",
    last_seen: token,
    ...extra,
  };
}

// ---- files ---------------------------------------------------------------------------------------

const folders: string[] = [];
function folder(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "heatmaster-runtime-"));
  folders.push(dir);
  return dir;
}

type Seed = Readonly<{
  /** A pacing file: valve id to bucketFullAt, or one that cannot be read. */
  pacing?: Readonly<Record<string, number>> | "unreadable";
  config?: RawConfig | "unreadable";
  /** The saved membership: by default the house of `config`; null for none. */
  membership?: House | null;
  /** The text of the config file, written as it is (in place of `config`). */
  configFile?: string;
  revision?: number;
  releasing?: Readonly<Record<string, number>>;
  ledger?: readonly ValveRecord[] | "unreadable";
  copy?: readonly ValveRecord[];
  /** The state file: the room states and valve expectations, or one that cannot be read. */
  state?: ThermostatState | "unreadable";
  /** The text of the state file, written as it is (in place of `state`). */
  stateFile?: string;
}>;

function seedFiles(dataDir: string, publicDir: string, seed: Seed): void {
  if (seed.configFile !== undefined) {
    writeFileSync(path.join(dataDir, "config.json"), seed.configFile);
  } else if (seed.config === "unreadable") {
    writeFileSync(path.join(dataDir, "config.json"), "{ not json");
  } else if (seed.config !== undefined) {
    const house = seed.membership === undefined ? housesOf.get(seed.config) : seed.membership;
    const stored: StoredConfig = {
      ...FRESH_STORED,
      config: validateConfig(seed.config),
      revision: seed.revision ?? 1,
      releasing: new Map(Object.entries(seed.releasing ?? {})),
      membership: house === null || house === undefined ? undefined : membershipOf(house),
      // As a running install: every area of its house has had its sensor import.
      importedAreas: house === null || house === undefined ? [] : Object.keys(house).sort(),
    };
    writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ data: storedToRaw(stored) }));
  }
  if (seed.ledger === "unreadable") {
    writeFileSync(path.join(dataDir, "ledger.json"), "{ not json");
  } else if (seed.ledger !== undefined) {
    writeFileSync(
      path.join(dataDir, "ledger.json"),
      JSON.stringify({ data: ledgerToRaw(ledgerOf(seed.ledger)) }),
    );
  }
  if (seed.pacing === "unreadable") {
    writeFileSync(path.join(dataDir, "pacing.json"), "{ not json");
  } else if (seed.pacing !== undefined) {
    const valves = Object.fromEntries(
      Object.entries(seed.pacing).map(([id, bucketFullAt]) => [id, { bucketFullAt }]),
    );
    writeFileSync(path.join(dataDir, "pacing.json"), JSON.stringify({ valves }));
  }
  if (seed.stateFile !== undefined) {
    writeFileSync(path.join(dataDir, "state.json"), seed.stateFile);
  } else if (seed.state === "unreadable") {
    writeFileSync(path.join(dataDir, "state.json"), "{ not json");
  } else if (seed.state !== undefined) {
    writeFileSync(
      path.join(dataDir, "state.json"),
      JSON.stringify(thermostatStateToRaw(seed.state)),
    );
  }
  if (seed.copy !== undefined) {
    writeFileSync(
      path.join(publicDir, "originals.json"),
      JSON.stringify({
        written_at: new Date(T).toISOString(),
        heatmaster: "test",
        data: ledgerToRaw(ledgerOf(seed.copy)),
      }),
    );
  }
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

// ---- wrapped stores ------------------------------------------------------------------------------

interface StoreControl {
  calls: string[];
  /** How many sends the transport had attempted when each call in `calls` was made. */
  sendsAtCall: number[];
  sendsSoFar: () => number;
  expected: boolean[];
  overwrite: boolean[];
  /** `mark`: the mark of an unsaved state cannot be set; `marker`: it cannot be taken back. */
  fail: Record<"config" | "ledger" | "copy" | "pacing" | "state" | "mark" | "marker", number>;
  /**
   * The state file's saves ("state.save", "state.fail"), apart from `calls`: ticks save the valve
   * expectations, which the other stores' checks do not expect.
   */
  stateCalls: string[];
  /** Every state written to state.json, with the sends attempted when it was written. */
  stateSaves: { state: ThermostatState; sends: number }[];
  /** One entry per save of the pacing file that reached it, with the sends made so far. */
  pacingSaves: number[];
  /**
   * While set, the ledger store's save or copyRecords, or the mark of an unsaved state, waits for
   * it; `reached` notes the call.
   */
  gates: { ledgerSave?: Promise<void>; copyRecords?: Promise<void>; mark?: Promise<void> };
  reached: string[];
}

function failure(): HeatmasterError {
  return new HeatmasterError("io_failed");
}

function note(control: StoreControl, call: string): void {
  control.calls.push(call);
  control.sendsAtCall.push(control.sendsSoFar());
}

function wrapConfig(store: ConfigStore, control: StoreControl): ConfigStore {
  return {
    load: () => store.load(),
    async save(stored, overwriteUnreadable) {
      control.overwrite.push(overwriteUnreadable === true);
      if (control.fail.config > 0) {
        control.fail.config -= 1;
        note(control, "config.fail");
        throw failure();
      }
      await store.save(stored, overwriteUnreadable);
      note(control, "config.save");
    },
    remove: () => store.remove(),
  };
}

function wrapPacing(store: PacingStore, control: StoreControl): PacingStore {
  return {
    load: () => store.load(),
    async save(stamps, freeAsks) {
      if (control.fail.pacing > 0) {
        control.fail.pacing -= 1;
        throw failure();
      }
      await store.save(stamps, freeAsks);
      control.pacingSaves.push(control.sendsSoFar());
    },
  };
}

function wrapThermostats(store: ThermostatStore, control: StoreControl): ThermostatStore {
  return {
    load: () => store.load(),
    async save(thermostats) {
      if (control.fail.state > 0) {
        control.fail.state -= 1;
        control.stateCalls.push("state.fail");
        throw failure();
      }
      await store.save(thermostats);
      control.stateCalls.push("state.save");
      control.stateSaves.push({ state: thermostats, sends: control.sendsSoFar() });
    },
    async markAhead() {
      if (control.fail.mark > 0) {
        control.fail.mark -= 1;
        throw failure();
      }
      if (control.gates.mark !== undefined) {
        control.reached.push("mark");
        await control.gates.mark;
      }
      await store.markAhead();
    },
    async clearAhead() {
      if (control.fail.marker > 0) {
        control.fail.marker -= 1;
        throw failure();
      }
      await store.clearAhead();
    },
    async reset() {
      if (control.fail.state > 0) {
        control.fail.state -= 1;
        throw failure();
      }
      await store.reset();
    },
  };
}

function wrapLedger(store: LedgerStore, control: StoreControl): LedgerStore {
  return {
    load(expected) {
      control.expected.push(expected);
      return store.load(expected);
    },
    async save(ledger) {
      if (control.gates.ledgerSave !== undefined) {
        control.reached.push("ledger.save");
        await control.gates.ledgerSave;
      }
      if (control.fail.ledger > 0) {
        control.fail.ledger -= 1;
        note(control, "ledger.fail");
        throw failure();
      }
      await store.save(ledger);
      note(control, "ledger.save");
    },
    async writeCopy(ledger) {
      if (control.fail.copy > 0) {
        control.fail.copy -= 1;
        throw failure();
      }
      await store.writeCopy(ledger);
      note(control, "copy.write");
    },
    importCopy: (acceptEmpty) => store.importCopy(acceptEmpty),
    async copyRecords() {
      if (control.gates.copyRecords !== undefined) {
        control.reached.push("copyRecords");
        await control.gates.copyRecords;
      }
      return store.copyRecords();
    },
    remove: () => store.remove(),
  };
}

// ---- a runtime under test ------------------------------------------------------------------------

type Logged = Readonly<{
  level: "debug" | "info" | "warn" | "error";
  message: string;
  data: Readonly<Record<string, unknown>> | undefined;
}>;

type Rig = Readonly<{
  rt: HeatmasterRuntime;
  clock: ManualClock;
  z2m: StubTransport;
  ha: StubHaLink | undefined;
  stores: StoreControl;
  dataDir: string;
  publicDir: string;
  logs: string[];
  /** Every log line with its level and data. */
  logged: Logged[];
  snapshots: Snapshot[];
  /** Moves both clocks and waits until the runtime has settled. */
  advance(ms: number): Promise<void>;
  say(deviceId: string, token: string, payload?: Readonly<Record<string, unknown>>): void;
  memory(valveId: string): Record<string, unknown> | undefined;
  marks(valveId: string): Record<string, Record<string, number | undefined>>;
}>;

const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.rt.stop();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
  bindingOverrides.clear();
  tickFault.message = undefined;
  tickWorlds.length = 0;
  tickExtras.length = 0;
});

async function boot(
  options: Readonly<{
    devices?: readonly DeviceInfo[];
    seed?: Seed;
    ha?: StubHaLink | null;
    start?: boolean;
    processTimeZone?: string;
    /** The transport's start waits for this. */
    gate?: Promise<void>;
    /** A restart: the same folders and clock as this earlier rig, which is stopped first. */
    after?: Rig;
    /** Home Assistant's areas: by default the house of the seed's config, else DEFAULT_HOUSE. */
    house?: House;
    /** Home Assistant's snapshot, in place of the one of `house`. */
    snapshot?: HaSnapshot;
    onHaUp?: () => void;
  }> = {},
): Promise<Rig> {
  if (options.after !== undefined) await options.after.rt.stop();
  const dataDir = options.after?.dataDir ?? folder();
  const publicDir = options.after?.publicDir ?? folder();
  if (options.after === undefined) seedFiles(dataDir, publicDir, options.seed ?? {});
  const clock = options.after?.clock ?? createManualClock(T);
  const z2m = createStubTransport("z2m");
  const stores: StoreControl = {
    calls: [],
    sendsAtCall: [],
    sendsSoFar: () => z2m.attempts().length,
    expected: [],
    overwrite: [],
    fail: { config: 0, ledger: 0, copy: 0, pacing: 0, state: 0, mark: 0, marker: 0 },
    stateCalls: [],
    stateSaves: [],
    pacingSaves: [],
    gates: {},
    reached: [],
  };
  z2m.setDevices(options.devices ?? [trvzb(A)]);
  const ha = options.ha === null ? undefined : (options.ha ?? createStubHaLink());
  const seeded = options.seed?.config;
  const house =
    options.house ??
    (seeded === undefined || seeded === "unreadable" ? undefined : housesOf.get(seeded)) ??
    DEFAULT_HOUSE;
  ha?.setSnapshot(options.snapshot ?? haSnapshot(house));
  const logs: string[] = [];
  const logged: Logged[] = [];
  const logAt =
    (level: Logged["level"]) =>
    (message: string, data?: Readonly<Record<string, unknown>>): void => {
      logs.push(`${level} ${message}`);
      logged.push({ level, message, data });
    };
  const log: RuntimeLog = {
    debug: logAt("debug"),
    info: logAt("info"),
    warn: logAt("warn"),
    error: logAt("error"),
  };
  const rt = createRuntime({
    configStore: wrapConfig(createConfigStore(dataDir, clock), stores),
    ledgerStore: wrapLedger(createLedgerStore({ dataDir, publicDir }, clock, "test"), stores),
    pacingStore: wrapPacing(createPacingStore(dataDir), stores),
    thermostatStore: wrapThermostats(createThermostatStore(dataDir, clock), stores),
    transports: {
      z2m:
        options.gate === undefined
          ? z2m
          : {
              ...z2m,
              start: (next) => (options.gate ?? Promise.resolve()).then(() => z2m.start(next)),
            },
    },
    ha,
    onHaUp: options.onHaUp ?? (() => undefined),
    clock,
    processTimeZone: options.processTimeZone ?? "UTC",
    log,
  });
  const snapshots: Snapshot[] = [];
  rt.subscribe((snapshot) => snapshots.push(snapshot));
  const diagnosticsOf = (): Readonly<Record<string, unknown>> => rt.diagnostics();
  const rig: Rig = {
    rt,
    clock,
    z2m,
    ha,
    stores,
    dataDir,
    publicDir,
    logs,
    logged,
    snapshots,
    async advance(ms) {
      // In steps of at most one tick interval, so every timer's tick runs at its own time.
      for (let left = ms; left > 0; left -= TICK_INTERVAL_MS) {
        clock.advance(Math.min(left, TICK_INTERVAL_MS));
        await rt.settled();
      }
    },
    say(deviceId, token, payload) {
      z2m.emit({
        kind: "message",
        deviceId,
        payload: payload ?? trvzbMessage(token),
        lifeToken: token,
      });
    },
    memory(valveId) {
      const memory = diagnosticsOf().memory as Record<string, Record<string, unknown>>;
      return memory[valveId];
    },
    marks(valveId) {
      return (rig.memory(valveId)?.marks ?? {}) as Record<
        string,
        Record<string, number | undefined>
      >;
    },
  };
  rigs.push(rig);
  if (options.start !== false) {
    await rt.start();
    await rt.settled();
  }
  return rig;
}

/**
 * A fresh install, booted. Its start saved the empty config (writes held) and its first tick the
 * membership; those store calls are dropped, so the test sees only its own.
 */
async function bootFresh(options: Parameters<typeof boot>[0] = {}): Promise<Rig> {
  const rig = await boot(options);
  rig.stores.calls.length = 0;
  rig.stores.sendsAtCall.length = 0;
  rig.stores.overwrite.length = 0;
  return rig;
}

/** Valves in one room, with ledger records, hold off. */
function managedSeed(valves: readonly string[], sensors: readonly string[] = []): Seed {
  return {
    config: raw({ rooms: [{ valves, sensors }] }),
    ledger: valves.map((id) => record(id)),
  };
}

/**
 * Makes each valve heard: a first message, one second, a second message. The next tick then
 * publishes each valve's seven days.
 */
async function hear(rig: Rig, valves: readonly string[]): Promise<void> {
  for (const id of valves) rig.say(id, `${id}-1`);
  await rig.advance(1000);
  for (const id of valves) rig.say(id, `${id}-2`);
}

/** Heard, days published, heard again: no group is marked any more. */
async function inSync(rig: Rig, valves: readonly string[]): Promise<void> {
  await hear(rig, valves);
  await rig.advance(1000);
  await rig.advance(1000);
  for (const id of valves) rig.say(id, `${id}-3`);
  await rig.advance(1000);
}

/**
 * Waits until the events queued behind a tick's effects were applied (they arm the debounce timer
 * beside the tick interval), then runs the tick they asked for.
 */
async function drained(rig: Rig): Promise<void> {
  await vi.waitFor(() => {
    expect(rig.clock.pending()).toBe(2);
  });
  await rig.advance(EVENT_DEBOUNCE_MS);
}

/** Moves the clock and waits until a send matching `match` is attempted after the move. */
async function stepUntilAttempt(
  rig: Rig,
  ms: number,
  match: (send: ReturnType<StubTransport["attempts"]>[number]) => boolean,
): Promise<void> {
  const before = rig.z2m.attempts().length;
  rig.clock.advance(ms);
  await vi.waitFor(() => {
    expect(rig.z2m.attempts().slice(before).some(match)).toBe(true);
  });
}

function sends(rig: Rig, deviceId?: string): ReturnType<StubTransport["sent"]> {
  return rig.z2m.sent().filter((s) => deviceId === undefined || s.deviceId === deviceId);
}

function haSensor(
  ha: StubHaLink,
  entity: string,
  celsius: number,
  at: number,
  observable = true,
): void {
  ha.setSensor(entity, { celsius, lastReportedAt: at, observable });
  ha.setSensorInfo(entity, { exists: true, isTemperature: true, onValve: false });
}

function problemKinds(snapshot: Snapshot): string[] {
  return snapshot.problems.map((p) => p.kind);
}

function codeOf(error: unknown): string | undefined {
  return error instanceof HeatmasterError || error instanceof ChangeRefused
    ? error.code
    : undefined;
}

// ---- executeEffects ------------------------------------------------------------------------------

type ExecRig = Readonly<{
  context: EffectContext;
  order: string[];
  publishes: { deviceId: string; payload: unknown }[];
  reads: { deviceId: string; payload: unknown }[];
  overwrite: boolean[];
}>;

/** A failed state save whose mark cannot be set either: everything behind it is held. */
const UNMARKED = { saveThermostats: "state_failed", markAhead: "mark_failed" };

const STORED: StoredConfig = { ...FRESH_STORED, config: EMPTY_CONFIG, revision: 1 };

/** An error problem a tick's notice effects can carry. */
const SILENT_A: Problem = {
  kind: "valve_silent",
  subject: { kind: "valve", id: A },
  severity: "error",
  data: {},
};

function execRig(
  options: Readonly<{
    fail?: Readonly<Record<string, string>>;
    bindings?: Readonly<Record<string, Binding | undefined>>;
    overwriteUnreadable?: boolean;
    /** The ledger and the config on the disk before the effects; a save that works replaces its. */
    ledger?: Ledger;
    stored?: StoredConfig;
  }> = {},
): ExecRig {
  let ledger = options.ledger ?? EMPTY_LEDGER;
  let stored = options.stored ?? STORED;
  const order: string[] = [];
  const publishes: { deviceId: string; payload: unknown }[] = [];
  const reads: { deviceId: string; payload: unknown }[] = [];
  const overwrite: boolean[] = [];
  const fail = options.fail ?? {};
  const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  async function step(name: string): Promise<void> {
    order.push(`start ${name}`);
    await tick();
    const code = fail[name];
    if (code !== undefined) {
      order.push(`fail ${name}`);
      throw new HeatmasterError(code);
    }
    order.push(`end ${name}`);
  }
  const configStore: ConfigStore = {
    load: () =>
      Promise.resolve({
        state: "empty",
        stored: undefined,
        reason: undefined,
      }),
    async save(_stored, overwriteUnreadable) {
      overwrite.push(overwriteUnreadable === true);
      await step("saveConfig");
    },
    remove: () => Promise.resolve(),
  };
  const ledgerStore: LedgerStore = {
    load: () => Promise.resolve(EMPTY_LEDGER),
    save: () => step("saveLedger"),
    writeCopy: () => step("writeOriginalsCopy"),
    importCopy: () => Promise.resolve(EMPTY_LEDGER),
    copyRecords: () => Promise.resolve(0),
    remove: () => Promise.resolve(),
  };
  const thermostatStore: ThermostatStore = {
    load: () =>
      Promise.resolve({
        state: "ok",
        thermostats: EMPTY_THERMOSTAT_STATE,
        reason: undefined,
        dropped: [],
        ahead: false,
      }),
    save: () => step("saveThermostats"),
    markAhead: () => Promise.resolve(),
    clearAhead: () => Promise.resolve(),
    reset: () => Promise.resolve(),
  };
  const transport = createStubTransport("z2m");
  const z2m = {
    ...transport,
    async publish(deviceId: string, payload: Readonly<Record<string, unknown>>) {
      await step(`publish ${deviceId}`);
      publishes.push({ deviceId, payload });
    },
    async read(deviceId: string, payload: Readonly<Record<string, unknown>>) {
      await step(`read ${deviceId}`);
      reads.push({ deviceId, payload });
    },
  };
  const bindings = options.bindings ?? {};
  const context: EffectContext = {
    configStore,
    ledgerStore,
    thermostatStore,
    transports: { z2m },
    bindingOf: (valveId) => (Object.hasOwn(bindings, valveId) ? bindings[valveId] : TRVZB_BINDING),
    overwriteUnreadable: options.overwriteUnreadable ?? false,
    savedLedger: () => ledger,
    savedConfig: () => stored,
    onLedgerSaved: (saved) => {
      ledger = saved;
      order.push("onLedgerSaved");
    },
    onConfigSaved: (saved) => {
      stored = saved;
      order.push("onConfigSaved");
    },
    onThermostatsSaved: () => order.push("onThermostatsSaved"),
    onThermostatsKept: () => order.push("onThermostatsKept"),
    markAhead: () =>
      step("markAhead").then(
        () => true,
        () => false,
      ),
    clearAhead: () => step("clearAhead"),
    onSent: (valveId, what) => order.push(`onSent ${valveId} ${what}`),
    notify: (roomId) => {
      order.push(`notify ${roomId}`);
      return Promise.resolve();
    },
    dismiss: (roomId) => {
      order.push(`dismiss ${roomId}`);
      return Promise.resolve();
    },
    notifyAway: () => {
      order.push("notifyAway");
      return Promise.resolve();
    },
    dismissAway: () => {
      order.push("dismissAway");
      return Promise.resolve();
    },
    switchHeatOutput: (entity, on) => {
      order.push(`switchHeatOutput ${entity} ${on ? "on" : "off"}`);
      return Promise.resolve();
    },
    notice: (effect) => {
      order.push(`${effect.kind} ${effect.id}`);
      return Promise.resolve();
    },
  };
  return { context, order, publishes, reads, overwrite };
}

const DAY = [
  { time: Temporal.PlainTime.from("00:00"), temperature: 16 },
  { time: Temporal.PlainTime.from("07:00"), temperature: 20 },
];

const APPLY: ApplyOptions = {
  expectedRevision: undefined,
  overwriteUnreadable: false,
};

const NO_READ: Binding = { ...TRVZB_BINDING, encodeRefresh: () => undefined };

// ---- room thermostats ----------------------------------------------------------------------------

const API: Origin = { source: "api", valveId: undefined };

function setTarget(celsius: number): ThermostatCommand {
  return { kind: "set_target", celsius, end: undefined };
}

/** What a TRVZB reports back once it holds the days of `week()`. */
const DAYS_ECHO: Readonly<Record<string, string>> = Object.fromEntries(
  ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((day) => [
    `weekly_schedule_${day}`,
    "00:00/16 07:00/20 07:00/20 07:00/20 07:00/20 07:00/20",
  ]),
);

/** A TRVZB on its schedule that shows the 20 °C of `week()` from 07:00 on. */
const WARM_ECHO = { ...DAYS_ECHO, occupied_heating_setpoint: 20 };

/** A TRVZB set to heat at `celsius` by hand. */
function heatMessage(token: string, celsius = 23): Readonly<Record<string, unknown>> {
  return trvzbMessage(token, "local_temperature", {
    system_mode: "heat",
    occupied_heating_setpoint: celsius,
  });
}

/** As `inSync`, every message made by `message`. */
async function inSyncWith(
  rig: Rig,
  valves: readonly string[],
  message: (token: string) => Readonly<Record<string, unknown>>,
): Promise<void> {
  for (const step of [1, 2]) {
    for (const id of valves) rig.say(id, `${id}-${String(step)}`, message(`${id}-${String(step)}`));
    await rig.advance(1000);
  }
  await rig.advance(1000);
  for (const id of valves) rig.say(id, `${id}-3`, message(`${id}-3`));
  await rig.advance(1000);
}

/** The index in the transport's attempts of the first mode or setpoint publish to `valveId`; -1 if none. */
function firstThermostatWrite(rig: Rig, valveId: string): number {
  return rig.z2m
    .attempts()
    .findIndex(
      (send) =>
        send.kind === "publish" &&
        send.deviceId === valveId &&
        (Object.hasOwn(send.payload as object, "system_mode") ||
          Object.hasOwn(send.payload as object, "occupied_heating_setpoint")),
    );
}

function stateText(rig: Rig): string {
  return readFileSync(path.join(rig.dataDir, "state.json"), "utf8");
}

/**
 * The next `times` saves of the state fail and its mark cannot be set either, so that everything
 * behind the save is held and the earlier state stays (R20).
 */
function holdState(rig: Rig, times: number): void {
  rig.stores.fail.state = times;
  rig.stores.fail.mark = times;
}

/** The `rooms` of state.json, as written. */
function savedRooms(rig: Rig): Record<string, unknown> {
  return readJson(path.join(rig.dataDir, "state.json")).rooms as Record<string, unknown>;
}

/** The `valves` of state.json, as written. */
function savedValves(rig: Rig): Record<string, unknown> {
  return readJson(path.join(rig.dataDir, "state.json")).valves as Record<string, unknown>;
}

function roomStatus(rig: Rig, roomId: string): RoomStatusSnapshot | undefined {
  return rig.rt.snapshot().rooms.find((room) => room.roomId === roomId)?.status;
}

/** The `season` of state.json, as written. */
function savedSeason(rig: Rig): Record<string, unknown> {
  return readJson(path.join(rig.dataDir, "state.json")).season as Record<string, unknown>;
}

const OUTDOOR_SOURCE = "ha:weather.home";

/** Valve A managed in the living room; the house reads its outdoor value from `source`. */
function outdoorSeed(source = OUTDOOR_SOURCE): Seed {
  const config = raw();
  const document = {
    ...config,
    settings: { ...config.settings, seasons: { outdoor: { source } } },
  } as RawConfig;
  housesOf.set(document, housesOf.get(config) ?? DEFAULT_HOUSE);
  return { config: document, ledger: [record(A)] };
}

// ---- heat networks -------------------------------------------------------------------------------

/** Fake output entities only: tests never name a real one. */
const HEAT_OUTPUT = "input_boolean.test_heat";
const HEAT_OUTPUT_B = "switch.test_heat_b";
const LIVING_SENSOR = "sensor.living";

/**
 * Valve A managed in the living room, read by its room sensor. Network `a` is the house default,
 * with the output HEAT_OUTPUT and no on-delay, armed unless `armed` is false; network `n` has no
 * output; with `b`, network `b` has the output HEAT_OUTPUT_B. `push` lists the notify services.
 */
function heatSeed(
  options: Readonly<{ armed?: boolean; b?: boolean; push?: readonly string[] }> = {},
): Seed {
  const config = raw({
    rooms: [{ valves: [A], sensors: [ROOM_SENSOR] }],
    ...(options.push === undefined ? {} : { notifications: { push: [...options.push] } }),
  });
  const document = {
    ...config,
    settings: { ...config.settings, heat_network: "a" },
    heat_networks: [
      {
        id: "a",
        name: "A",
        outputs: [{ entity: `ha:${HEAT_OUTPUT}` }],
        armed: options.armed ?? true,
        on_delay_s: 0,
      },
      { id: "n", name: "N" },
      ...(options.b === true
        ? [{ id: "b", name: "B", outputs: [{ entity: `ha:${HEAT_OUTPUT_B}` }] }]
        : []),
    ],
  } as RawConfig;
  housesOf.set(document, housesOf.get(config) ?? DEFAULT_HOUSE);
  return { config: document, ledger: [record(A)] };
}

/**
 * Booted on `heatSeed`, the living room at `celsius` (21 °C unless given: no demand) and the output
 * showing off. Network `a` holds from the start until valve A is heard; unless `heard` is false,
 * valve A is in sync, so the hold is over.
 */
async function heatRig(
  options: Readonly<{ armed?: boolean; celsius?: number; heard?: boolean }> = {},
): Promise<Rig & { stub: StubHaLink }> {
  const stub = createStubHaLink();
  stub.setHeatOutput(HEAT_OUTPUT, "off");
  haSensor(stub, LIVING_SENSOR, options.celsius ?? 21, T);
  const rig = await boot({ seed: heatSeed(options), ha: stub });
  if (options.heard !== false) await inSync(rig, [A]);
  return Object.assign(rig, { stub });
}

/**
 * The living room at 15 °C, below its target 20 °C, from the start: once valve A is heard (and the
 * start hold ends), network a's demand turns on.
 */
function coldLiving(): Promise<Rig & { stub: StubHaLink }> {
  return heatRig({ celsius: 15, heard: false });
}

function networkOf(snapshot: Snapshot, networkId: string): unknown {
  return snapshot.heat?.find((network) => network.networkId === networkId);
}

// ---- house modes ---------------------------------------------------------------------------------

const IGOR_REF = "ha:person.igor";
const YULIA_REF = "ha:person.yulia";
const SITTER_REF = "ha:input_boolean.sitter";

/**
 * Valve A managed in the living room; the house tracks Igor and Yulia (and with `keepHome` the
 * sitter's switch), with the Away notice on when `notify`.
 */
function houseSeed(
  options: Readonly<{
    notify?: boolean;
    language?: Language;
    keepHome?: boolean;
    nearZones?: readonly string[];
    away?: Readonly<Record<string, number>>;
    vacation?: Readonly<{ end: VacationEnd; calendar?: string; calendar_match?: string }>;
  }> = {},
): Seed {
  const config = raw();
  const document = {
    ...config,
    settings: {
      ...config.settings,
      ...(options.language === undefined ? {} : { language: options.language }),
      house_modes: {
        presence: {
          trackers: [IGOR_REF, YULIA_REF],
          ...(options.keepHome === true ? { keep_home: [SITTER_REF] } : {}),
          ...(options.nearZones === undefined ? {} : { near_zones: options.nearZones }),
        },
        away: { notify: options.notify ?? false, ...options.away },
        ...(options.vacation === undefined ? {} : { vacation: options.vacation }),
      },
    },
  } as RawConfig;
  housesOf.set(document, housesOf.get(config) ?? DEFAULT_HOUSE);
  return { config: document, ledger: [record(A)] };
}

/** What the link reads: each ref in its state since `at`, zone.home named Home. */
function presenceOf(
  states: Readonly<Record<string, string>>,
  at: number,
  link: Readonly<{ up: boolean; lostAt: number | undefined }> = { up: true, lostAt: undefined },
): PresenceInput {
  return {
    ...link,
    readings: new Map(
      Object.entries(states).map(([ref, state]) => [ref, { state, lastState: state, lastAt: at }]),
    ),
    zoneNames: new Map([["ha:zone.home", "Home"]]),
  };
}

const CALENDAR_REF = "ha:calendar.family";

/** The family's calendar as the link reads it: these events, read at `readAt`. */
function calendarOf(
  events: readonly CalendarEvent[],
  readAt: number | undefined,
  state: CalendarReading["state"] = "available",
): CalendarReading {
  return { ref: CALENDAR_REF, state, readAt, unreadSince: undefined, events };
}

/** The `house` of state.json, as written. */
function savedHouse(rig: Rig): Record<string, unknown> {
  return readJson(path.join(rig.dataDir, "state.json")).house as Record<string, unknown>;
}

describe("runtime", () => {
  describe("executeEffects", () => {
    describe("With saveLedger, writeOriginalsCopy, saveConfig, publish", () => {
      const effects: Effect[] = [
        { kind: "saveLedger", ledger: EMPTY_LEDGER },
        { kind: "writeOriginalsCopy", ledger: EMPTY_LEDGER },
        { kind: "saveConfig", stored: STORED },
        { kind: "publish", valveId: A, values: { day_mon: DAY } },
      ];

      it("they run in that order, each finished before the next starts", async () => {
        const rig = execRig();
        await executeEffects(effects, rig.context);
        expect(rig.order.filter((line) => !line.startsWith("on"))).toEqual([
          "start saveLedger",
          "end saveLedger",
          "start writeOriginalsCopy",
          "end writeOriginalsCopy",
          "start saveConfig",
          "end saveConfig",
          `start publish ${A}`,
          `end publish ${A}`,
        ]);
      });

      it("onLedgerSaved and onConfigSaved are called right after their saves", async () => {
        const rig = execRig();
        await executeEffects(effects, rig.context);
        expect(rig.order.indexOf("onLedgerSaved")).toBe(rig.order.indexOf("end saveLedger") + 1);
        expect(rig.order.indexOf("onConfigSaved")).toBe(rig.order.indexOf("end saveConfig") + 1);
      });

      it("error is undefined, unsent, unpushed, waiting and held are empty, and stores is { ledger: true, copy: true, config: true }", async () => {
        const outcome = await executeEffects(effects, execRig().context);
        expect(outcome).toEqual({
          error: undefined,
          storeErrors: {},
          sendError: undefined,
          unsent: [],
          unpushed: [],
          waiting: [],
          held: new Map(),
          stores: { ledger: true, copy: true, config: true },
        });
      });
    });

    describe("With saveThermostats, notifyWindowOpen and dismissWindowOpen", () => {
      const effects: Effect[] = [
        { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
        { kind: "notifyWindowOpen", roomId: "bath" },
        { kind: "dismissWindowOpen", roomId: "hall" },
      ];

      it("each runs after the save, in order", async () => {
        const rig = execRig();
        await executeEffects(effects, rig.context);
        expect(rig.order.filter((line) => !line.startsWith("on"))).toEqual([
          "start saveThermostats",
          "end saveThermostats",
          "start clearAhead",
          "end clearAhead",
          "notify bath",
          "dismiss hall",
        ]);
      });
    });

    describe("With a notify that never answers, before a thermostat publish", () => {
      it("the publish goes out and the run finishes", async () => {
        const rig = execRig();
        const context: EffectContext = {
          ...rig.context,
          notify: () => new Promise(() => undefined),
        };
        await executeEffects(
          [
            { kind: "notifyWindowOpen", roomId: "bath" },
            { kind: "publishSetpoint", valveId: A, celsius: 7 },
          ],
          context,
        );
        expect(rig.publishes).toEqual([{ deviceId: A, payload: TRVZB_BINDING.encodeSetpoint(7) }]);
      });
    });

    describe("With a setHeatOutput that never answers, before a thermostat publish", () => {
      it("the publish goes out and the run finishes", async () => {
        const rig = execRig();
        const context: EffectContext = {
          ...rig.context,
          switchHeatOutput: () => new Promise(() => undefined),
        };
        await executeEffects(
          [
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: true, heat: true },
            { kind: "publishSetpoint", valveId: A, celsius: 7 },
          ],
          context,
        );
        expect(rig.publishes).toEqual([{ deviceId: A, payload: TRVZB_BINDING.encodeSetpoint(7) }]);
      });
    });

    describe("With a failed saveThermostats whose mark is set, before a thermostat publish", () => {
      const effects: Effect[] = [
        { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
        { kind: "publishSetpoint", valveId: A, celsius: 7 },
      ];

      it("marks, keeps the state, and then the publish goes out", async () => {
        const rig = execRig({ fail: { saveThermostats: "state_failed" } });
        await executeEffects(effects, rig.context);
        expect(rig.order).toEqual([
          "start saveThermostats",
          "fail saveThermostats",
          "start markAhead",
          "end markAhead",
          "onThermostatsKept",
          `start publish ${A}`,
          `end publish ${A}`,
        ]);
      });

      it("error is undefined and stores is { state: false }", async () => {
        const rig = execRig({ fail: { saveThermostats: "state_failed" } });
        expect(await executeEffects(effects, rig.context)).toEqual({
          error: undefined,
          storeErrors: {},
          sendError: undefined,
          unsent: [],
          unpushed: [],
          waiting: [],
          held: new Map(),
          stores: { state: false },
        });
      });
    });

    describe("With a failed save before setHeatOutput on", () => {
      it("the output is not switched", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(
          [
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: true, heat: true },
          ],
          rig.context,
        );
        expect(rig.order.some((line) => line.startsWith("switchHeatOutput"))).toBe(false);
      });
    });

    describe("With a failed save before setHeatOutput off", () => {
      it("the off command still goes out", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(
          [
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: false, heat: false },
          ],
          rig.context,
        );
        expect(rig.order).toContain(`switchHeatOutput ${HEAT_OUTPUT} off`);
      });
    });

    describe("With a failed save before setHeatOutput off for one output and on for another", () => {
      it("only the off command goes out", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(
          [
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: false, heat: false },
            {
              kind: "setHeatOutput",
              networkId: "b",
              entity: "switch.pump_b",
              on: true,
              heat: true,
            },
          ],
          rig.context,
        );
        expect(rig.order.filter((line) => line.startsWith("switchHeatOutput"))).toEqual([
          `switchHeatOutput ${HEAT_OUTPUT} off`,
        ]);
      });
    });

    describe("With a failed save before an inverted output's command that turns heating off (on true, heat false)", () => {
      it("the command goes out", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(
          [
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: true, heat: false },
          ],
          rig.context,
        );
        expect(rig.order).toContain(`switchHeatOutput ${HEAT_OUTPUT} on`);
      });
    });

    describe("With a failed save before an inverted output's command that turns heating on (on false, heat true)", () => {
      it("the output is not switched", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(
          [
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: false, heat: true },
          ],
          rig.context,
        );
        expect(rig.order.some((line) => line.startsWith("switchHeatOutput"))).toBe(false);
      });
    });

    describe("With a publish failing with mqtt_not_connected before setHeatOutput off and on", () => {
      it("only the off command goes out", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "mqtt_not_connected" } });
        await executeEffects(
          [
            { kind: "publishSetpoint", valveId: A, celsius: 7 },
            { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: false, heat: false },
            {
              kind: "setHeatOutput",
              networkId: "b",
              entity: "switch.pump_b",
              on: true,
              heat: true,
            },
          ],
          rig.context,
        );
        expect(rig.order.filter((line) => line.startsWith("switchHeatOutput"))).toEqual([
          `switchHeatOutput ${HEAT_OUTPUT} off`,
        ]);
      });
    });

    describe("With a failed save before notifyWindowOpen and dismissWindowOpen", () => {
      it("neither notice goes out", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(
          [
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
            { kind: "notifyWindowOpen", roomId: "bath" },
            { kind: "dismissWindowOpen", roomId: "hall" },
          ],
          rig.context,
        );
        expect(
          rig.order.some((line) => line.startsWith("notify") || line.startsWith("dismiss")),
        ).toBe(false);
      });
    });

    describe("With saveThermostats and the four notice effects", () => {
      const effects: Effect[] = [
        { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
        { kind: "noticeShow", id: "n1", problem: SILENT_A },
        { kind: "noticePush", id: "n1", problem: SILENT_A, services: ["notify.phone"] },
        { kind: "noticeDismiss", id: "n2" },
        { kind: "noticeClearPush", id: "n2", services: ["notify.phone"] },
      ];

      it("each runs after the save, in order", async () => {
        const rig = execRig();
        await executeEffects(effects, rig.context);
        expect(rig.order.filter((line) => !line.startsWith("on"))).toEqual([
          "start saveThermostats",
          "end saveThermostats",
          "start clearAhead",
          "end clearAhead",
          "noticeShow n1",
          "noticePush n1",
          "noticeDismiss n2",
          "noticeClearPush n2",
        ]);
      });

      it("none goes out behind a failed save", async () => {
        const rig = execRig({ fail: UNMARKED });
        await executeEffects(effects, rig.context);
        expect(rig.order.some((line) => line.startsWith("notice"))).toBe(false);
      });
    });

    describe("With a notice that never answers, before a thermostat publish", () => {
      it("the publish goes out and the run finishes", async () => {
        const rig = execRig();
        const context: EffectContext = {
          ...rig.context,
          notice: () => new Promise(() => undefined),
        };
        await executeEffects(
          [
            { kind: "noticeShow", id: "n1", problem: SILENT_A },
            { kind: "publishSetpoint", valveId: A, celsius: 7 },
          ],
          context,
        );
        expect(rig.publishes).toEqual([{ deviceId: A, payload: TRVZB_BINDING.encodeSetpoint(7) }]);
      });
    });

    describe("With a publish of one TRVZB day", () => {
      it("the transport's publish receives binding.encode of that day, for that valve", async () => {
        const rig = execRig();
        await executeEffects(
          [{ kind: "publish", valveId: A, values: { day_mon: DAY } }],
          rig.context,
        );
        expect(rig.publishes).toEqual([
          { deviceId: A, payload: TRVZB_BINDING.encode({ day_mon: DAY }) },
        ]);
      });
    });

    describe("With publishSetpoint 20.5 and pushTemperature 19.6", () => {
      it("the transport's publish receives binding.encodeSetpoint(20.5), then binding.encodeTemperature(19.6)", async () => {
        const rig = execRig();
        await executeEffects(
          [
            { kind: "publishSetpoint", valveId: A, celsius: 20.5 },
            { kind: "pushTemperature", valveId: A, celsius: 19.6 },
          ],
          rig.context,
        );
        expect(rig.publishes).toEqual([
          { deviceId: A, payload: TRVZB_BINDING.encodeSetpoint(20.5) },
          { deviceId: A, payload: TRVZB_BINDING.encodeTemperature(19.6) },
        ]);
      });
    });

    describe("With a refresh for a TRVZB", () => {
      it("the transport's read receives binding.encodeRefresh(false)", async () => {
        const rig = execRig();
        await executeEffects([{ kind: "refresh", valveId: A, days: false }], rig.context);
        expect(rig.reads).toEqual([{ deviceId: A, payload: TRVZB_BINDING.encodeRefresh(false) }]);
      });
    });

    describe("With a refresh with days for a TRV-ZBT", () => {
      it("the transport's read receives binding.encodeRefresh(true)", async () => {
        const zbt = findProfile("TRV-ZBT", "z2m")?.binding;
        if (zbt === undefined) throw new Error("no TRV-ZBT binding");
        const rig = execRig({ bindings: { [A]: zbt } });
        await executeEffects([{ kind: "refresh", valveId: A, days: true }], rig.context);
        expect(rig.reads).toEqual([{ deviceId: A, payload: zbt.encodeRefresh(true) }]);
      });
    });

    describe("With a refresh for a valve whose binding returns nothing to read", () => {
      it("nothing is sent and the valve is not in unsent", async () => {
        const rig = execRig({ bindings: { [A]: NO_READ } });
        const outcome = await executeEffects(
          [{ kind: "refresh", valveId: A, days: false }],
          rig.context,
        );
        expect(rig.reads).toEqual([]);
        expect(outcome.unsent).toEqual([]);
      });

      it("onSent is not called", async () => {
        const rig = execRig({ bindings: { [A]: NO_READ } });
        await executeEffects([{ kind: "refresh", valveId: A, days: false }], rig.context);
        expect(rig.order.filter((line) => line.startsWith("onSent"))).toEqual([]);
      });
    });

    describe("With a refresh for A and a publish for B that both go out", () => {
      it('onSent is called with (A, "refresh") right after A\'s read and before B\'s publish starts, then with (B, "publish")', async () => {
        const rig = execRig();
        await executeEffects(
          [
            { kind: "refresh", valveId: A, days: false },
            { kind: "publish", valveId: B, values: { day_mon: DAY } },
          ],
          rig.context,
        );
        expect(rig.order).toEqual([
          `start read ${A}`,
          `end read ${A}`,
          `onSent ${A} refresh`,
          `start publish ${B}`,
          `end publish ${B}`,
          `onSent ${B} publish`,
        ]);
      });
    });

    describe("With a publish that rejects, a publishSetpoint and a pushTemperature", () => {
      it("onSent is called for none of them", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "mqtt_timeout" } });
        await executeEffects(
          [
            { kind: "publish", valveId: A, values: { day_mon: DAY } },
            { kind: "publishSetpoint", valveId: B, celsius: 20 },
            { kind: "pushTemperature", valveId: B, celsius: 19 },
          ],
          rig.context,
        );
        expect(rig.order.filter((line) => line.startsWith("onSent"))).toEqual([]);
      });
    });

    describe("With saveConfig while overwriteUnreadable is true", () => {
      it("the config store's save receives overwriteUnreadable true", async () => {
        const rig = execRig({ overwriteUnreadable: true });
        await executeEffects([{ kind: "saveConfig", stored: STORED }], rig.context);
        expect(rig.overwrite).toEqual([true]);
      });
    });

    describe("With a saveLedger of valve A's new record that rejects, followed by saveConfig, a pushTemperature for A and a publish for A", () => {
      const effects: Effect[] = [
        { kind: "saveLedger", ledger: ledgerOf([record(A)]) },
        { kind: "saveConfig", stored: STORED },
        { kind: "pushTemperature", valveId: A, celsius: 19 },
        { kind: "publish", valveId: A, values: { day_mon: DAY } },
      ];

      it("saveConfig, the push and the publish are not executed", async () => {
        const rig = execRig({ fail: { saveLedger: "io_failed" } });
        await executeEffects(effects, rig.context);
        expect(rig.order).toEqual(["start saveLedger", "fail saveLedger"]);
      });

      it("error is the rejection, waiting is [A], and unsent and unpushed are empty", async () => {
        const outcome = await executeEffects(
          effects,
          execRig({ fail: { saveLedger: "io_failed" } }).context,
        );
        expect(codeOf(outcome.error)).toBe("io_failed");
        expect(outcome).toMatchObject({ waiting: [A], unsent: [], unpushed: [] });
      });

      it("stores is { ledger: false }", async () => {
        const outcome = await executeEffects(
          effects,
          execRig({ fail: { saveLedger: "io_failed" } }).context,
        );
        expect(outcome.stores).toEqual({ ledger: false });
      });
    });

    const LOCKED: SettingValues = { child_lock: "locked" };
    const AUTO: SettingValues = { system_mode: "auto" };
    const HEATING: SettingValues = { system_mode: "heat", setpoint: 21 };
    const publish = (valveId: string, values: SettingValues): Effect => ({
      kind: "publish",
      valveId,
      values,
    });
    /** On the disk: B and C with their records, all in the living room with A. */
    const LEDGER = ledgerOf([record(B), record(C)]);
    const CONFIG: StoredConfig = { ...STORED, membership: membershipOf({ living: [B, C] }) };
    /** A joins the living room, and B's child lock is captured. */
    const NEXT_LEDGER = ledgerOf([
      record(A),
      { ...record(B), originals: { ...record(B).originals, child_lock: "unlocked" } },
      record(C),
    ]);
    const NEXT_CONFIG: StoredConfig = {
      ...STORED,
      membership: membershipOf({ living: [A, B, C] }),
    };
    const saves: Effect[] = [
      { kind: "saveLedger", ledger: NEXT_LEDGER },
      { kind: "writeOriginalsCopy", ledger: NEXT_LEDGER },
      { kind: "saveConfig", stored: NEXT_CONFIG },
    ];
    /** The rest of the tick, in the order of `orderEffects`. */
    const rest: Effect[] = [
      { kind: "pushTemperature", valveId: A, celsius: 19 },
      publish(A, { day_mon: DAY }),
      publish(A, LOCKED),
      publish(A, { sensor_source: "external" }),
      publish(B, LOCKED),
      { kind: "pushTemperature", valveId: B, celsius: 19 },
      publish(B, { day_mon: DAY }),
      publish(C, LOCKED),
      { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
      { kind: "notifyWindowOpen", roomId: "bath" },
      { kind: "notifyAway" },
      { kind: "setHeatOutput", networkId: "a", entity: HEAT_OUTPUT, on: true, heat: true },
      { kind: "noticeShow", id: "n1", problem: SILENT_A },
      publish(A, AUTO),
      publish(B, HEATING),
      publish(C, AUTO),
    ];
    const run = async (
      fail: Readonly<Record<string, string>>,
      effects: readonly Effect[] = [...saves, ...rest],
    ): Promise<ExecRig & { outcome: Awaited<ReturnType<typeof executeEffects>> }> => {
      const rig = execRig({ fail, ledger: LEDGER, stored: CONFIG });
      return Object.assign(rig, { outcome: await executeEffects(effects, rig.context) });
    };
    const FULL = { saveLedger: "io_failed", saveThermostats: "io_failed" };
    /** What went out to each valve but A, in order. */
    const TO_OTHERS = [
      { deviceId: B, payload: TRVZB_BINDING.encodeTemperature(19) },
      { deviceId: B, payload: TRVZB_BINDING.encode({ day_mon: DAY }) },
      { deviceId: C, payload: TRVZB_BINDING.encode(LOCKED) },
      { deviceId: B, payload: TRVZB_BINDING.encode(HEATING) },
      { deviceId: C, payload: TRVZB_BINDING.encode(AUTO) },
    ];

    describe("a failed save of the ledger", () => {
      it("does not try the copy, so no older copy is lost", async () => {
        const { order, outcome } = await run({ saveLedger: "io_failed" });
        expect(order).not.toContain("start writeOriginalsCopy");
        expect(outcome.stores).not.toHaveProperty("copy");
      });

      it("does not try the config save of the same tick", async () => {
        const { order, outcome } = await run({ saveLedger: "io_failed" });
        expect(order).not.toContain("start saveConfig");
        expect(outcome.stores).toEqual({ ledger: false, state: true });
      });

      it("sends nothing to the valves that rest on it: no week, mode, lock or sensor source", async () => {
        const { publishes, outcome } = await run({ saveLedger: "io_failed" });
        expect(publishes.filter((p) => p.deviceId === A)).toEqual([]);
        expect(publishes).not.toContainEqual({
          deviceId: B,
          payload: TRVZB_BINDING.encode(LOCKED),
        });
        expect(outcome).toMatchObject({
          waiting: [A],
          unsent: [],
          unpushed: [],
          held: new Map([[B, new Set(["child_lock"])]]),
        });
        expect(codeOf(outcome.error)).toBe("io_failed");
      });

      it.each([
        ["went out", {}],
        ["was tried", { [`publish ${A}`]: "mqtt_timeout" }],
      ])(
        "owes a valve what it holds when a send to that valve %s earlier in the list",
        async (_, fail) => {
          const { outcome } = await run({ saveLedger: "io_failed", ...fail }, [
            publish(A, { day_mon: DAY }),
            { kind: "saveLedger", ledger: NEXT_LEDGER },
            { kind: "pushTemperature", valveId: A, celsius: 19 },
            publish(A, { sensor_source: "external" }),
            publish(A, AUTO),
          ]);
          expect(outcome).toMatchObject({
            waiting: [],
            unsent: [A],
            unpushed: [A],
            held: new Map([[A, new Set(["thermostat"])]]),
          });
        },
      );

      it.each([
        ["with room for the state", { saveLedger: "io_failed" }, "onThermostatsSaved"],
        ["with the state's save failing too, and its mark set", FULL, "onThermostatsKept"],
      ])(
        "saves the state, and sends the notices, the heat commands and the other valves' writes (%s)",
        async (_, fail, taken) => {
          const { order, publishes } = await run(fail);
          expect(order).toEqual(
            expect.arrayContaining([
              taken,
              "notify bath",
              "notifyAway",
              `switchHeatOutput ${HEAT_OUTPUT} on`,
              "noticeShow n1",
            ]),
          );
          expect(publishes).toEqual(TO_OTHERS);
        },
      );

      it("holds everything behind the state's save when that fails and its mark too", async () => {
        const { order, publishes, outcome } = await run({ ...FULL, markAhead: "mark_failed" });
        expect(order.at(-1)).toBe("fail markAhead");
        expect(publishes).toEqual(TO_OTHERS.slice(0, 3));
        expect(outcome).toMatchObject({
          waiting: [A],
          unsent: [],
          unpushed: [],
          held: new Map([
            [B, new Set(["child_lock", "thermostat"])],
            [C, new Set(["thermostat"])],
          ]),
        });
      });

      it("tries no later save of the ledger in the same tick, and holds what rests on that too", async () => {
        const later = ledgerOf([
          ...NEXT_LEDGER.records.values(),
          { ...record("z2m:0xd4"), originals: {} },
        ]);
        const { order, publishes } = await run({ saveLedger: "io_failed" }, [
          ...saves,
          { kind: "saveLedger", ledger: later },
          { kind: "writeOriginalsCopy", ledger: later },
          publish("z2m:0xd4", AUTO),
          publish(C, AUTO),
        ]);
        expect(order.filter((line) => line.startsWith("start save"))).toEqual(["start saveLedger"]);
        expect(publishes.map((p) => p.deviceId)).toEqual([C]);
      });

      it("holds the valves that rest on the config save it does not try", async () => {
        const moved: StoredConfig = {
          ...STORED,
          membership: membershipOf({ living: [A, B], hall: [C] }),
        };
        const { publishes } = await run({ saveLedger: "io_failed" }, [
          { kind: "saveLedger", ledger: NEXT_LEDGER },
          { kind: "saveConfig", stored: moved },
          publish(B, AUTO),
          publish(C, AUTO),
        ]);
        expect(publishes.map((p) => p.deviceId)).toEqual([B]);
      });
    });

    describe("a release that ends while the ledger cannot be saved", () => {
      const releasingIn = (rig: Rig): ReadonlyMap<string, number> =>
        storedFromRaw(readJson(path.join(rig.dataDir, "config.json")).data).releasing;
      const speak = async (rig: Rig, minutes: number): Promise<void> => {
        for (let minute = 0; minute < minutes; minute += 1) {
          rig.say(A, String(rig.clock.nowMs()));
          await rig.advance(MINUTE);
        }
      };
      /** Valve A is in no room since the start, and its release has run its time. */
      async function ended(): Promise<Rig> {
        const rig = await boot({
          seed: { config: raw({ rooms: [{ valves: [] }] }), ledger: [record(A)] },
          house: { living: [] },
        });
        expect(releasingIn(rig)).toEqual(new Map([[A, T]]));
        rig.stores.fail.ledger = Number.POSITIVE_INFINITY;
        rig.stores.calls.length = 0;
        await speak(rig, 30);
        expect(rig.stores.calls).toContain("ledger.fail");
        return rig;
      }

      it("keeps the release in the config, and does not start it again", async () => {
        const rig = await ended();
        expect(new Set(rig.stores.calls)).toEqual(new Set(["ledger.fail"]));
        expect(releasingIn(rig)).toEqual(new Map([[A, T]]));
        expect(rig.rt.snapshot().memberships[A]).toBe("releasing");
      });

      it("ends it in the first tick after the disk has room", async () => {
        const rig = await ended();
        rig.stores.fail.ledger = 0;
        rig.stores.calls.length = 0;
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.stores.calls).toEqual(["ledger.save", "copy.write", "config.save"]);
        expect(releasingIn(rig)).toEqual(new Map());
        expect(rig.rt.snapshot().memberships[A]).toBeUndefined();
      });
    });

    describe("a failed copy after a saved ledger", () => {
      it("holds these valves for this tick only", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A, B] },
          seed: { config: raw(), ledger: [record(A)] },
        });
        const before = sends(rig, B).length;
        rig.stores.fail.copy = 1;
        rig.say(B, "b-1");
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.stores.fail.copy).toBe(0);
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
        expect(sends(rig, B)).toHaveLength(before);
        rig.say(B, "b-2");
        await rig.advance(TICK_INTERVAL_MS);
        expect(sends(rig, B).length).toBeGreaterThan(before);
      });

      it("sends nothing to the valves that rest on it, and saves the config", async () => {
        const { order, publishes, outcome } = await run({ writeOriginalsCopy: "io_failed" });
        expect(order).toContain("onConfigSaved");
        expect(publishes).toEqual(TO_OTHERS);
        expect(outcome.stores).toEqual({ ledger: true, copy: false, config: true, state: true });
      });

      it("holds only what the second save added when the first one's copy worked", async () => {
        const joined = ledgerOf([record(A), record(B), record(C)]);
        const rig = execRig({ ledger: LEDGER, stored: CONFIG });
        const { ledgerStore } = rig.context;
        const context: EffectContext = {
          ...rig.context,
          ledgerStore: {
            ...ledgerStore,
            writeCopy: (ledger) =>
              ledger === joined
                ? ledgerStore.writeCopy(ledger)
                : Promise.reject(new HeatmasterError("io_failed")),
          },
        };
        const outcome = await executeEffects(
          [
            { kind: "saveLedger", ledger: joined },
            { kind: "writeOriginalsCopy", ledger: joined },
            { kind: "saveLedger", ledger: NEXT_LEDGER },
            { kind: "writeOriginalsCopy", ledger: NEXT_LEDGER },
            publish(A, { day_mon: DAY }),
            publish(B, LOCKED),
          ],
          context,
        );
        expect(outcome.stores).toEqual({ ledger: true, copy: false });
        expect(rig.publishes.map((p) => p.deviceId)).toEqual([A]);
        expect(outcome).toMatchObject({
          waiting: [],
          held: new Map([[B, new Set(["child_lock"])]]),
        });
      });
    });

    describe("a failed save of the config", () => {
      it("holds the valve that joined, and nothing else", async () => {
        const { publishes, outcome } = await run({ saveConfig: "io_failed" });
        expect(publishes.map((p) => p.deviceId)).toEqual([B, B, B, C, B, C]);
        expect(outcome.stores).toEqual({ ledger: true, copy: true, config: false, state: true });
      });
    });

    describe("a lost broker", () => {
      it("drops the rest, as today", async () => {
        const { order, publishes, outcome } = await run({
          saveLedger: "io_failed",
          [`publish ${B}`]: "mqtt_not_connected",
        });
        expect(order.at(-1)).toBe(`fail publish ${B}`);
        expect(publishes).toEqual([]);
        expect(outcome).toMatchObject({
          waiting: [A],
          unsent: [B, C],
          unpushed: [B],
          held: new Map([[B, new Set(["child_lock"])]]),
        });
      });
    });

    const abc: Effect[] = [A, B, C].map((valveId) => ({
      kind: "publish",
      valveId,
      values: { day_mon: DAY },
    }));

    describe("With publishes for A, B and C, A's rejecting with mqtt_not_connected", () => {
      it("B's and C's are not executed", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "mqtt_not_connected" } });
        await executeEffects(abc, rig.context);
        expect(rig.order).toEqual([`start publish ${A}`, `fail publish ${A}`]);
      });

      it("unsent is [A, B, C]", async () => {
        const outcome = await executeEffects(
          abc,
          execRig({ fail: { [`publish ${A}`]: "mqtt_not_connected" } }).context,
        );
        expect(outcome.unsent).toEqual([A, B, C]);
      });
    });

    describe("With publishes for A, B and C, A's rejecting with device_unknown", () => {
      it("B's and C's are executed", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "device_unknown" } });
        await executeEffects(abc, rig.context);
        expect(rig.publishes.map((p) => p.deviceId)).toEqual([B, C]);
      });

      it("error is the rejection and unsent is [A]", async () => {
        const outcome = await executeEffects(
          abc,
          execRig({ fail: { [`publish ${A}`]: "device_unknown" } }).context,
        );
        expect(codeOf(outcome.error)).toBe("device_unknown");
        expect(outcome.unsent).toEqual([A]);
      });
    });

    describe("With publishes for A, B and C, A's rejecting with mqtt_refused", () => {
      it("B's and C's are executed", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "mqtt_refused" } });
        await executeEffects(abc, rig.context);
        expect(rig.publishes.map((p) => p.deviceId)).toEqual([B, C]);
      });

      it("error is the rejection and unsent is [A]", async () => {
        const outcome = await executeEffects(
          abc,
          execRig({ fail: { [`publish ${A}`]: "mqtt_refused" } }).context,
        );
        expect(codeOf(outcome.error)).toBe("mqtt_refused");
        expect(outcome.unsent).toEqual([A]);
      });
    });

    describe("With a binding whose encode throws for A, followed by a publish for B", () => {
      it("B's publish is executed, error is the thrown value and unsent is [A]", async () => {
        const thrown = new RangeError("unknown sensor source");
        const throwing: Binding = {
          ...TRVZB_BINDING,
          encode: () => {
            throw thrown;
          },
        };
        const rig = execRig({ bindings: { [A]: throwing } });
        const outcome = await executeEffects(
          [
            { kind: "publish", valveId: A, values: { day_mon: DAY } },
            { kind: "publish", valveId: B, values: { day_mon: DAY } },
          ],
          rig.context,
        );
        expect(rig.publishes.map((p) => p.deviceId)).toEqual([B]);
        expect(outcome.error).toBe(thrown);
        expect(outcome.unsent).toEqual([A]);
      });
    });

    describe("With a pushTemperature for A that rejects with mqtt_timeout, followed by a publish for A and a refresh for B", () => {
      const effects: Effect[] = [
        { kind: "pushTemperature", valveId: A, celsius: 19 },
        { kind: "publish", valveId: A, values: { day_mon: DAY } },
        { kind: "refresh", valveId: B, days: false },
      ];

      it("A's publish is not executed and B's refresh is", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "mqtt_timeout" } });
        await executeEffects(effects, rig.context);
        expect(rig.order.filter((line) => line.startsWith("start"))).toEqual([
          `start publish ${A}`,
          `start read ${B}`,
        ]);
      });

      it("unpushed is [A] and unsent is [A]", async () => {
        const outcome = await executeEffects(
          effects,
          execRig({ fail: { [`publish ${A}`]: "mqtt_timeout" } }).context,
        );
        expect(outcome.unpushed).toEqual([A]);
        expect(outcome.unsent).toEqual([A]);
      });
    });

    describe("With a pushTemperature for A that rejects with mqtt_not_connected, followed by a pushTemperature and a refresh for B", () => {
      it("nothing more is executed; unpushed is [A, B] and unsent is [B]", async () => {
        const rig = execRig({ fail: { [`publish ${A}`]: "mqtt_not_connected" } });
        const outcome = await executeEffects(
          [
            { kind: "pushTemperature", valveId: A, celsius: 19 },
            { kind: "pushTemperature", valveId: B, celsius: 19 },
            { kind: "refresh", valveId: B, days: false },
          ],
          rig.context,
        );
        expect(rig.order.filter((line) => line.startsWith("start"))).toEqual([
          `start publish ${A}`,
        ]);
        expect(outcome.unpushed).toEqual([A, B]);
        expect(outcome.unsent).toEqual([B]);
      });
    });

    describe("With a pushTemperature that rejects as the last effect", () => {
      it("error is the rejection, unpushed holds the valve and unsent is empty", async () => {
        const outcome = await executeEffects(
          [{ kind: "pushTemperature", valveId: A, celsius: 19 }],
          execRig({ fail: { [`publish ${A}`]: "mqtt_timeout" } }).context,
        );
        expect(codeOf(outcome.error)).toBe("mqtt_timeout");
        expect(outcome.unpushed).toEqual([A]);
        expect(outcome.unsent).toEqual([]);
      });
    });

    describe("With failures for A and for C", () => {
      it("error is A's", async () => {
        const outcome = await executeEffects(
          abc,
          execRig({
            fail: { [`publish ${A}`]: "mqtt_timeout", [`publish ${C}`]: "device_unknown" },
          }).context,
        );
        expect(codeOf(outcome.error)).toBe("mqtt_timeout");
      });
    });

    describe("With a publish for a valve that has no binding", () => {
      it("error has code device_unknown and unsent holds the valve", async () => {
        const outcome = await executeEffects(
          [{ kind: "publish", valveId: A, values: { day_mon: DAY } }],
          execRig({ bindings: { [A]: undefined } }).context,
        );
        expect(codeOf(outcome.error)).toBe("device_unknown");
        expect(outcome.unsent).toEqual([A]);
      });
    });

    describe("Always", () => {
      it("the returned promise does not reject", async () => {
        const context: EffectContext = {
          ...execRig().context,
          onSent: () => {
            throw new Error("a listener failed");
          },
          bindingOf: () => {
            throw new Error("lookup failed");
          },
        };
        await expect(
          executeEffects(
            [
              { kind: "refresh", valveId: A, days: false },
              { kind: "publish", valveId: B, values: { day_mon: DAY } },
            ],
            context,
          ),
        ).resolves.toBeDefined();
      });
    });
  });

  describe("house", () => {
    const roomIds = (rig: Rig): string[] => rig.rt.snapshot().rooms.map((room) => room.roomId);
    const valvesOf = (rig: Rig, roomId: string): readonly string[] | undefined =>
      rig.rt.snapshot().rooms.find((room) => room.roomId === roomId)?.valveIds;

    describe("Without a Home Assistant link", () => {
      it("start resolves", async () => {
        const rig = await boot({ ha: null, seed: managedSeed([A]) });
        expect(rig.rt.snapshot().tickedAt).toBe(T);
      });

      it("the snapshot's house is unlinked", async () => {
        const rig = await boot({ ha: null, seed: managedSeed([A]) });
        expect(rig.rt.snapshot().house).toBe("unlinked");
      });

      it("rooms lists the stored membership's rooms, none of them managed (none are listed when no membership is saved)", async () => {
        const rig = await boot({ ha: null, seed: managedSeed([A]) });
        expect(rig.rt.snapshot().rooms.map((room) => [room.roomId, room.managed])).toEqual([
          ["living", false],
        ]);
        const bare = await boot({ ha: null, seed: { ...managedSeed([A]), membership: null } });
        expect(bare.rt.snapshot().rooms).toEqual([]);
      });

      it("every recorded valve is frozen", async () => {
        const rig = await boot({
          ha: null,
          devices: [trvzb(A), trvzb(B)],
          seed: { config: raw({ rooms: [{ valves: [A] }] }), ledger: [record(A), record(B)] },
        });
        expect(rig.rt.snapshot().memberships).toEqual({ [A]: "frozen", [B]: "frozen" });
      });
    });

    describe("Before the link has loaded", () => {
      async function loading(): Promise<Rig> {
        const ha = createStubHaLink();
        ha.setState("connecting");
        return boot({ ha, seed: managedSeed([A]), house: { office: [A] } });
      }

      it("rooms come from the stored membership and house is frozen", async () => {
        const rig = await loading();
        expect(roomIds(rig)).toEqual(["living"]);
        expect(rig.rt.snapshot().house).toBe("frozen");
      });

      it("frozenReason is not_loaded", async () => {
        const rig = await loading();
        expect(rig.rt.snapshot().houseFrozenReason).toBe("not_loaded");
      });
    });

    describe("After the first load", () => {
      async function loaded(): Promise<Rig> {
        const ha = createStubHaLink();
        ha.setState("connecting");
        const rig = await boot({ ha, seed: managedSeed([A]), house: { office: [A] } });
        ha.setState("up");
        ha.emit({ kind: "link_up" });
        await vi.waitFor(() => {
          expect(rig.rt.snapshot().house).toBe("live");
        });
        return rig;
      }

      it("rooms come from Home Assistant at once and house is live", async () => {
        const rig = await loaded();
        expect(roomIds(rig)).toEqual(["office"]);
        expect(rig.rt.snapshot().house).toBe("live");
        expect(rig.clock.nowMs()).toBe(T);
      });

      it("frozenReason is absent", async () => {
        const rig = await loaded();
        expect(rig.rt.snapshot().houseFrozenReason).toBeUndefined();
      });
    });

    describe("When a device moves to another area", () => {
      async function moved(): Promise<Rig> {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.ha?.setSnapshot(haSnapshot({ office: [A] }));
        rig.ha?.emit({ kind: "registries_changed" });
        return rig;
      }

      it("rooms are unchanged until HA_SETTLE_MS has passed without another registry change", async () => {
        const rig = await moved();
        await rig.advance(3000);
        rig.ha?.emit({ kind: "registries_changed" });
        await rig.advance(HA_SETTLE_MS - 1);
        expect(roomIds(rig)).toEqual(["living"]);
        await rig.advance(1);
        expect(roomIds(rig)).toEqual(["office"]);
      });

      it("after that the valve is in the new room", async () => {
        const rig = await moved();
        await rig.advance(HA_SETTLE_MS);
        expect(valvesOf(rig, "office")).toEqual([A]);
        expect(valvesOf(rig, "living")).toBeUndefined();
      });
    });

    describe("With three registries_changed 2 s apart", () => {
      it("the membership is taken once, HA_SETTLE_MS after the last", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: managedSeed([A]) });
        const before = ha.snapshotReads();
        const ticks = rig.snapshots.length;
        for (const areaId of ["office", "hall", "kitchen"]) {
          if (areaId !== "office") await rig.advance(2000);
          ha.setSnapshot(haSnapshot({ [areaId]: [A] }));
          ha.emit({ kind: "registries_changed" });
        }
        await rig.advance(HA_SETTLE_MS - 1);
        expect(ha.snapshotReads()).toBe(before);
        await rig.advance(1);
        // One settle: it reads the snapshot (for the membership, the label pull and the snapshot's
        // label problems) and runs one tick.
        expect(ha.snapshotReads()).toBeGreaterThan(before);
        expect(rig.snapshots.length).toBe(ticks + 1);
        expect(roomIds(rig)).toEqual(["kitchen"]);
      });
    });

    describe("When the link goes down", () => {
      async function down(): Promise<Rig> {
        const rig = await boot({ seed: managedSeed([A]), house: { office: [A] } });
        rig.ha?.setReady(true);
        rig.ha?.setState("down");
        rig.ha?.emit({ kind: "link_down" });
        return rig;
      }

      it("rooms are those Home Assistant last reported, saved with the config, and house is frozen", async () => {
        const rig = await down();
        expect(roomIds(rig)).toEqual(["office"]);
        expect(rig.rt.snapshot().house).toBe("frozen");
        const file = readJson(path.join(rig.dataDir, "config.json"));
        expect(file).toMatchObject({
          data: { membership: { rooms: { office: { valves: [A] } } } },
        });
      });

      it("those rooms stay managed, so their Home Assistant room devices stay published", async () => {
        const rig = await down();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().rooms.map((room) => [room.roomId, room.managed])).toEqual([
          ["office", true],
        ]);
      });

      it("frozenReason is link_down", async () => {
        const rig = await down();
        expect(rig.rt.snapshot().houseFrozenReason).toBe("link_down");
      });

      it("no settle runs while it is down", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: managedSeed([A]) });
        ha.emit({ kind: "registries_changed" });
        await rig.advance(1000);
        ha.setReady(true);
        ha.setState("down");
        ha.emit({ kind: "link_down" });
        const before = ha.snapshotReads();
        await rig.advance(HA_SETTLE_MS);
        ha.emit({ kind: "registries_changed" });
        await rig.advance(HA_SETTLE_MS);
        expect(ha.snapshotReads()).toBe(before);
      });
    });

    describe("With Home Assistant loaded before Zigbee2MQTT has listed a recorded valve", () => {
      it("the valve stays in its room", async () => {
        const rig = await boot({ devices: [], seed: managedSeed([A]) });
        expect(rig.rt.snapshot().house).toBe("live");
        expect(valvesOf(rig, "living")).toEqual([A]);
      });
    });

    describe("With Home Assistant loaded before Zigbee2MQTT lists a new valve that Home Assistant puts in a room", () => {
      it("once Zigbee2MQTT lists it, the snapshot lists it in that room, with no settle wait", async () => {
        const rig = await boot({ seed: managedSeed([A]), house: { living: [A], office: [B] } });
        expect(roomIds(rig)).toEqual(["living"]);
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(valvesOf(rig, "office")).toEqual([B]);
      });
    });

    describe("At each link_up of Home Assistant", () => {
      it("calls onHaUp at once", async () => {
        const onHaUp = vi.fn();
        const ha = createStubHaLink();
        ha.setState("connecting");
        await boot({ ha, seed: managedSeed([A]), onHaUp });
        expect(onHaUp).not.toHaveBeenCalled();
        for (const times of [1, 2]) {
          ha.setState("up");
          ha.emit({ kind: "link_up" });
          expect(onHaUp).toHaveBeenCalledTimes(times);
          ha.setState("down");
          ha.emit({ kind: "link_down" });
          expect(onHaUp).toHaveBeenCalledTimes(times);
        }
      });
    });

    describe("On a reconnect, between ha.up() and the link_up handler", () => {
      it("house is frozen with reason link_down", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.ha?.setReady(true);
        rig.ha?.setState("down");
        rig.ha?.emit({ kind: "link_down" });
        rig.ha?.setState("up");
        const snapshot = rig.rt.snapshot();
        expect(snapshot.house).toBe("frozen");
        expect(snapshot.houseFrozenReason).toBe("link_down");
      });
    });
  });

  describe("automatic join", () => {
    const recordsOf = (rig: Rig): string[] =>
      Object.keys(
        (readJson(path.join(rig.dataDir, "ledger.json")).data as { records: object }).records,
      ).sort();
    const publishes = (rig: Rig, valveId: string): ReturnType<StubTransport["sent"]> =>
      sends(rig, valveId).filter((s) => s.kind === "publish");
    const scheduleWritten = (rig: Rig, valveId: string): boolean =>
      publishes(rig, valveId).some((s) =>
        Object.hasOwn(s.payload as object, "weekly_schedule_monday"),
      );
    /** Home Assistant's registries change to `house`; the settle has not passed yet. */
    const moveTo = (rig: Rig, house: House): void => {
      rig.ha?.setSnapshot(haSnapshot(house));
      rig.ha?.emit({ kind: "registries_changed" });
    };

    describe("With writes released and a new area holding an observable valve", () => {
      async function joined(): Promise<Rig> {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A]) });
        rig.say(B, "b-1");
        await rig.advance(1000);
        moveTo(rig, { living: [A], office: [B] });
        return rig;
      }

      it("after the settle the valve's record is saved", async () => {
        const rig = await joined();
        await rig.advance(HA_SETTLE_MS - 1);
        expect(recordsOf(rig)).toEqual([A]);
        await rig.advance(1);
        expect(recordsOf(rig)).toEqual([A, B]);
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
      });

      it("its schedule is written with no apply", async () => {
        const rig = await joined();
        await rig.advance(HA_SETTLE_MS);
        await hear(rig, [B]);
        await rig.advance(2 * MINUTE);
        expect(scheduleWritten(rig, B)).toBe(true);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("With a schedule applied on a fresh install by a document that does not set hold_writes", () => {
      it("the records are saved and nothing is written to a valve until writes are released", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], house: { living: [A, B] } });
        rig.say(A, "a-1");
        rig.say(B, "b-1");
        // The fresh install's hold, not the document, keeps the writes held.
        const document = raw();
        await rig.rt.apply({ ...document, settings: { timezone: ZONE } }, APPLY);
        expect(rig.rt.snapshot().held).toBe(true);
        expect(recordsOf(rig)).toEqual([A, B]);
        await hear(rig, [A, B]);
        await rig.advance(10 * MINUTE);
        expect(publishes(rig, A)).toEqual([]);
        expect(publishes(rig, B)).toEqual([]);
        await rig.rt.setHold(false);
        await rig.advance(2 * MINUTE);
        expect(scheduleWritten(rig, A)).toBe(true);
        expect(scheduleWritten(rig, B)).toBe(true);
      });
    });

    describe("With a joining valve that never reports", () => {
      async function waiting(): Promise<Rig> {
        return boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A, B] },
          seed: { config: raw(), ledger: [record(A)] },
        });
      }
      const readsOf = (rig: Rig): number => sends(rig, B).filter((s) => s.kind === "read").length;

      it("it is pending and asked to report, paced", async () => {
        const rig = await waiting();
        expect(rig.rt.snapshot().memberships[B]).toBe("pending");
        expect(rig.rt.snapshot().pending).toEqual([
          { valveId: B, roomId: "living", reason: "valve_not_observed", unreadable: [] },
        ]);
        expect(readsOf(rig)).toBe(1);
        await rig.advance(TICK_INTERVAL_MS);
        expect(readsOf(rig)).toBe(1);
        await rig.advance(30 * MINUTE);
        // Sixty ticks have run since; the asks are paced, not one per tick.
        expect(readsOf(rig)).toBeGreaterThanOrEqual(2);
        expect(readsOf(rig)).toBeLessThan(10);
        expect(rig.rt.snapshot().memberships[B]).toBe("pending");
      });

      it("the other valve of its room is managed", async () => {
        const rig = await waiting();
        expect(rig.rt.snapshot().memberships[A]).toBe("managed");
        await hear(rig, [A]);
        await rig.advance(2 * MINUTE);
        expect(scheduleWritten(rig, A)).toBe(true);
      });
    });

    describe("With Home Assistant loaded before Zigbee2MQTT lists a new valve in a room", () => {
      it("once Zigbee2MQTT lists it, it joins", async () => {
        const rig = await boot({ seed: managedSeed([A]), house: { living: [A, B] } });
        expect(rig.rt.snapshot().memberships[B]).toBeUndefined();
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        rig.say(B, "b-1");
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(recordsOf(rig)).toEqual([A, B]);
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
      });
    });

    describe("With a valve whose device is taken out of its area", () => {
      it("after the settle it is releasing and its originals are written", async () => {
        const rig = await boot({
          seed: { config: raw(), ledger: [record(A, "external")] },
          house: { living: [A] },
        });
        await inSync(rig, [A]);
        const before = publishes(rig, A).length;
        rig.ha?.setSnapshot({ ...haSnapshot({ living: [] }), valveAreas: new Map([[A, null]]) });
        rig.ha?.emit({ kind: "registries_changed" });
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().memberships[A]).toBe("releasing");
        rig.say(A, "a-9");
        await rig.advance(2 * MINUTE);
        expect(
          publishes(rig, A)
            .slice(before)
            .map((s) => s.payload),
        ).toContainEqual(TRVZB_BINDING.encode({ sensor_source: "external" }));
      });
    });

    describe("With a membership change", () => {
      it("the saved config holds the new membership and its revision is unchanged", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        moveTo(rig, { office: [A] });
        await rig.advance(HA_SETTLE_MS);
        const file = readJson(path.join(rig.dataDir, "config.json"));
        expect(file).toMatchObject({
          data: { revision: 1, membership: { rooms: { office: { valves: [A] } } } },
        });
        expect(
          Object.keys((file.data as { membership: { rooms: object } }).membership.rooms),
        ).toEqual(["office"]);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("With a device moved while the link is down", () => {
      async function movedWhileDown(): Promise<Rig> {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          seed: { config: raw(), ledger: [record(A)] },
          house: { living: [A] },
        });
        rig.say(B, "b-1");
        rig.ha?.setReady(true);
        rig.ha?.setState("down");
        rig.ha?.emit({ kind: "link_down" });
        // A leaves its area for none, B is put in the room.
        rig.ha?.setSnapshot({
          ...haSnapshot({ living: [B] }),
          valveAreas: new Map([
            [A, null],
            [B, "living"],
          ]),
        });
        rig.ha?.emit({ kind: "registries_changed" });
        await rig.advance(HA_SETTLE_MS + TICK_INTERVAL_MS);
        return rig;
      }

      it("nothing joins or releases while it is down", async () => {
        const rig = await movedWhileDown();
        expect(recordsOf(rig)).toEqual([A]);
        expect(rig.rt.snapshot().memberships).toEqual({ [A]: "managed" });
        const file = readJson(path.join(rig.dataDir, "config.json")) as {
          data: { releasing?: Record<string, unknown> };
        };
        expect(file.data.releasing?.[A]).toBeUndefined();
      });

      it("after link_up the move is acted on", async () => {
        const rig = await movedWhileDown();
        rig.ha?.setState("up");
        rig.ha?.emit({ kind: "link_up" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(recordsOf(rig)).toEqual([A, B]);
        expect(rig.rt.snapshot().memberships).toEqual({ [A]: "releasing", [B]: "managed" });
      });
    });
  });

  describe("start", () => {
    describe("With an unreadable state file", () => {
      /** Valve A by hand in heat at 23 °C, the state file unreadable. */
      async function unreadable(): Promise<Rig> {
        const rig = await boot({ seed: { ...managedSeed([A]), state: "unreadable" } });
        await inSyncWith(rig, [A], heatMessage);
        return rig;
      }

      it("the reason is logged at error level", async () => {
        const rig = await unreadable();
        expect(rig.logged).toContainEqual({
          level: "error",
          message: "the saved room states cannot be read; no mode or setpoint is written",
          data: { reason: expect.stringMatching(/^SyntaxError: /) as unknown },
        });
      });

      it("the world's thermostats are undefined and problem state_unreadable shows", async () => {
        const rig = await unreadable();
        expect(tickWorlds.length).toBeGreaterThan(0);
        expect(tickWorlds.every((world) => world.thermostats === undefined)).toBe(true);
        expect(problemKinds(rig.rt.snapshot())).toContain("state_unreadable");
      });

      it("no publish carries system_mode or setpoint", async () => {
        const rig = await unreadable();
        await rig.advance(10 * MINUTE);
        expect(sends(rig, A).some((send) => send.kind === "publish")).toBe(true);
        expect(firstThermostatWrite(rig, A)).toBe(-1);
      });
    });

    describe("With a state.json holding a malformed calendar part", () => {
      const TITLE = "Vacation Rome";
      const event = { title: TITLE, from: T - HOUR, until: T - 2 * HOUR };
      const calendar = { ref: "ha:calendar.family", match: "Vacation", event };
      const damaged = async (): Promise<Rig> => {
        const raw = thermostatStateToRaw(EMPTY_THERMOSTAT_STATE) as { house: object };
        const stateFile = JSON.stringify({ ...raw, house: { ...raw.house, calendar } });
        return boot({ seed: { ...managedSeed([A]), stateFile } });
      };

      it('logs "state.json calendar dropped" at warn once, without the title', async () => {
        const rig = await damaged();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.logged.filter((line) => line.message.startsWith("state.json"))).toEqual([
          {
            level: "warn",
            message: "state.json calendar dropped",
            data: { paths: ["house.calendar"] },
          },
        ]);
        expect(JSON.stringify(rig.logged)).not.toContain(TITLE);
      });

      it("raises no state_unreadable, and a mode is saved without the calendar part", async () => {
        const rig = await damaged();
        expect(problemKinds(rig.rt.snapshot())).not.toContain("state_unreadable");
        await rig.rt.houseModeCommand("away");
        expect(savedHouse(rig).mode).toBe("away");
        expect(savedHouse(rig)).not.toHaveProperty("calendar");
      });
    });

    describe("With a state.json holding a malformed notice entry", () => {
      const GOOD_ID = "valve_silent:valve:gone";
      const BAD_ID = "sensor_stale:sensor:ha:sensor.gone";
      const GOOD = { severity: "warning", since: T - HOUR };
      const CLEAN = { [GOOD_ID]: GOOD };
      const MALFORMED = { [GOOD_ID]: GOOD, [BAD_ID]: { severity: "fatal", since: T - HOUR } };

      /**
       * Booted on `heatSeed` with the living room at 15 °C and held at 22 °C by hand, state.json
       * holding `notices`; valve A in sync, so network a's start hold is over.
       */
      async function bootWith(
        notices: Readonly<Record<string, unknown>>,
      ): Promise<Rig & { stub: StubHaLink }> {
        const stub = createStubHaLink();
        stub.setHeatOutput(HEAT_OUTPUT, "off");
        haSensor(stub, LIVING_SENSOR, 15, T);
        const state: ThermostatState = {
          ...EMPTY_THERMOSTAT_STATE,
          rooms: new Map([
            [
              "living",
              {
                kind: "override",
                target: 22,
                preset: undefined,
                rule: "manual",
                endsAt: undefined,
                origin: API,
                since: T - HOUR,
              },
            ],
          ]),
        };
        const stateFile = JSON.stringify({ ...thermostatStateToRaw(state), notices });
        const rig = await boot({ seed: { ...heatSeed(), stateFile }, ha: stub });
        await inSync(rig, [A]);
        return Object.assign(rig, { stub });
      }

      it('logs "state.json notices dropped" at warn once, with its path', async () => {
        const rig = await bootWith(MALFORMED);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.logged.filter((line) => line.message === "state.json notices dropped")).toEqual([
          {
            level: "warn",
            message: "state.json notices dropped",
            data: { paths: [`notices.${BAD_ID}`] },
          },
        ]);
      });

      it("switches heat outputs and follows room overrides as with a clean file", async () => {
        const clean = await bootWith(CLEAN);
        const seen = (rig: Rig & { stub: StubHaLink }) => ({
          switches: rig.stub.switches(),
          payloads: sends(rig, A).map((send) => send.payload),
        });
        const expected = seen(clean);
        expect(expected.switches).toEqual([{ entityId: HEAT_OUTPUT, on: true }]);
        expect(expected.payloads).toContainEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 22,
        });
        await clean.rt.stop();
        expect(seen(await bootWith(MALFORMED))).toEqual(expected);
      });
    });

    describe("With no config file, no ledger and an empty readable copy", () => {
      it("FRESH_STORED is saved and configState is ok", async () => {
        // Without a Home Assistant link the first tick saves no membership after it.
        const rig = await boot({ ha: null });
        expect(rig.stores.calls).toEqual(["config.save"]);
        expect(readJson(path.join(rig.dataDir, "config.json"))).toEqual(
          JSON.parse(JSON.stringify({ data: storedToRaw(FRESH_STORED) })),
        );
        expect(rig.rt.snapshot().configState).toBe("ok");
        expect(rig.rt.snapshot().revision).toBe(0);
      });

      it("writes are held", async () => {
        const rig = await boot();
        expect(rig.rt.snapshot().held).toBe(true);
      });

      it("snapshot has revision 0, no rooms and no problems", async () => {
        const rig = await boot({ house: {} });
        const snapshot = rig.rt.snapshot();
        expect(snapshot.revision).toBe(0);
        expect(snapshot.rooms).toEqual([]);
        expect(snapshot.problems).toEqual([]);
      });

      it("one tick has run after the save: tickedAt is set", async () => {
        const rig = await boot();
        expect(rig.rt.snapshot().tickedAt).toBe(T);
      });
    });

    describe("With no config file, no ledger and an empty copy, and the first save of the config failing", () => {
      async function failedFresh(): Promise<Rig> {
        const rig = await boot({ start: false });
        rig.stores.fail.config = 1;
        await rig.rt.start();
        await rig.rt.settled();
        rig.say(A, "a-1");
        await rig.advance(TICK_INTERVAL_MS);
        return rig;
      }

      it("store_write_failed shows, the config stays empty and nothing is written to a valve", async () => {
        const rig = await failedFresh();
        expect(rig.stores.calls[0]).toBe("config.fail");
        const snapshot = rig.rt.snapshot();
        expect(snapshot.configState).toBe("empty");
        expect(snapshot.problems.map((problem) => problem.kind)).toContain("store_write_failed");
        expect(sends(rig, A).filter((sent) => sent.kind === "publish")).toEqual([]);
      });

      it("a later apply saves revision 1, with writes held by the document's default", async () => {
        const rig = await failedFresh();
        const document = raw();
        await rig.rt.apply({ ...document, settings: { timezone: ZONE } }, APPLY);
        expect(readJson(path.join(rig.dataDir, "config.json"))).toMatchObject({
          data: { revision: 1, config: { settings: { hold_writes: true } } },
        });
        expect(rig.rt.snapshot().held).toBe(true);
      });
    });

    describe("With no config file and a ledger with a record", () => {
      it("nothing is saved and the recorded valve is frozen", async () => {
        const rig = await boot({ seed: { ledger: [record(A)] } });
        expect(rig.stores.calls).toEqual([]);
        expect(rig.rt.snapshot().configState).toBe("empty");
        expect(rig.rt.snapshot().memberships).toEqual({ [A]: "frozen" });
      });
    });

    describe("With a config file as the current build writes it", () => {
      it("nothing is saved at start", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        expect(rig.stores.calls.filter((call) => call.startsWith("config."))).toEqual([]);
      });
    });

    describe("With no ledger file and a stored membership that holds a valve", () => {
      it("the ledger counts as expected and its absence is handled as plan 1 handles a missing ledger", async () => {
        const rig = await boot({ seed: { config: raw() } });
        expect(rig.stores.expected).toEqual([true]);
        expect(rig.rt.snapshot().ledgerReadable).toBe(false);
        expect(problemKinds(rig.rt.snapshot())).toContain("ledger_unreadable");
      });
    });

    describe("With no ledger file, entries in the config, an empty membership and nothing releasing", () => {
      it("the ledger does not count as expected", async () => {
        const rig = await boot({ seed: { config: raw(), membership: {} } });
        expect(rig.stores.expected).toEqual([false]);
      });
    });

    describe("With a stored config that has a valve in a room", () => {
      it("the ledger store was loaded with expected true", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        expect(rig.stores.expected).toEqual([true]);
      });
    });

    describe("With a stored config that has no rooms and nothing releasing", () => {
      it("the ledger store was loaded with expected false", async () => {
        const rig = await boot({ seed: { config: raw({ rooms: [] }) } });
        expect(rig.stores.expected).toEqual([false]);
      });
    });

    describe("With a stored config that has no rooms and one valve in releasing", () => {
      it("the ledger store was loaded with expected true", async () => {
        const rig = await boot({
          seed: { config: raw({ rooms: [] }), releasing: { [A]: T - HOUR }, ledger: [record(A)] },
        });
        expect(rig.stores.expected).toEqual([true]);
      });
    });

    describe("With an unreadable config file", () => {
      it("the ledger store was loaded with expected true", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        expect(rig.stores.expected).toEqual([true]);
      });

      it("snapshot has configState unreadable and a config_unreadable problem", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        const snapshot = rig.rt.snapshot();
        expect(snapshot.configState).toBe("unreadable");
        expect(problemKinds(snapshot)).toContain("config_unreadable");
      });

      it("the reason is logged at error level", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        expect(rig.logged).toContainEqual({
          level: "error",
          message: "the config cannot be read",
          data: { reason: expect.any(String) as unknown },
        });
      });
    });

    describe("With no stored files and a readable copy that holds a record", () => {
      const seed: Seed = { copy: [record(A, "external")] };

      it("snapshot has ledgerReadable false, originalsCopyRecords 1 and a ledger_unreadable problem", async () => {
        const rig = await boot({ seed });
        const snapshot = rig.rt.snapshot();
        expect(snapshot.ledgerReadable).toBe(false);
        expect(snapshot.originalsCopyRecords).toBe(1);
        expect(problemKinds(snapshot)).toContain("ledger_unreadable");
      });

      it("apply of a config whose room holds that valve lists it pending with ledger_unreadable, and no record is made", async () => {
        const rig = await boot({ seed });
        rig.say(A, "a1");
        const plan = await rig.rt.apply(raw(), APPLY);
        expect(plan.joining).toEqual([]);
        expect(plan.pending).toEqual([
          { valveId: A, roomId: "living", reason: "ledger_unreadable", unreadable: [] },
        ]);
        expect(rig.stores.calls).not.toContain("ledger.save");
      });

      it("after importOriginals(false) and the same apply, nothing joins and the valve is managed on the copy's record", async () => {
        const rig = await boot({ seed });
        rig.say(A, "a1");
        await rig.rt.importOriginals(false);
        const plan = await rig.rt.apply(raw(), APPLY);
        expect(plan.joining).toEqual([]);
        expect(plan.pending).toEqual([]);
        expect(rig.rt.snapshot().memberships[A]).toBe("managed");
        const ledger = readJson(path.join(rig.dataDir, "ledger.json"));
        expect((ledger.data as { records: Record<string, unknown> }).records[A]).toEqual(
          (ledgerToRaw(ledgerOf([record(A, "external")])) as { records: Record<string, unknown> })
            .records[A],
        );
      });
    });

    describe("With a transport listing a TRVZB in a room, a TRVZB in no room, a room's sensor and a sensor of no room", () => {
      it("follow receives both valves and neither sensor (room sensors are read through Home Assistant only)", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B), sensorDevice(S), sensorDevice("z2m:0x5f")],
          seed: {
            config: raw({ rooms: [{ valves: [A], sensors: [ROOM_SENSOR] }] }),
            ledger: [record(A)],
          },
        });
        expect([...rig.z2m.followed()].sort()).toEqual([A, B]);
      });
    });

    describe("With a managed valve its transport does not list", () => {
      it("follow still holds its id", async () => {
        const rig = await boot({ devices: [], seed: managedSeed([A]) });
        expect([...rig.z2m.followed()]).toEqual([A]);
      });
    });

    describe("With a room sensor ha:sensor.x", () => {
      it("the Home Assistant link is told to watch sensor.x", async () => {
        const ha = createStubHaLink();
        await boot({
          ha,
          seed: {
            config: raw({ rooms: [{ valves: [A], sensors: ["ha:sensor.x"] }] }),
            ledger: [record(A)],
          },
        });
        expect(ha.watched().at(-1)).toEqual(new Set(["sensor.x"]));
      });
    });

    describe("With a managed valve that sends no message for 2 h after the start", () => {
      it("it is asked to report while the tick decides so, and after 2 h the tick reports it silent", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        expect(sends(rig, A).map((s) => s.kind)).toEqual(["read"]);
        await rig.advance(2 * MINUTE);
        expect(sends(rig, A).map((s) => s.kind)).toEqual(["read", "read"]);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("valve_silent");
        await rig.advance(2 * HOUR - 2 * MINUTE + TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).toContain("valve_silent");
      });
    });

    describe("With a Home Assistant link that is not up yet", () => {
      it("start resolves without waiting and snapshot has links.ha false", async () => {
        const ha = createStubHaLink();
        ha.setState("connecting");
        const rig = await boot({ ha });
        expect(rig.rt.snapshot().links.ha).toBe(false);
      });
    });

    describe("With no Home Assistant link", () => {
      it("snapshot's links has no ha entry", async () => {
        const rig = await boot({ ha: null });
        expect(Object.hasOwn(rig.rt.snapshot().links, "ha")).toBe(false);
      });
    });

    describe("With a valve whose friendly name holds + or #", () => {
      it("a warning that names the valve is logged", async () => {
        const rig = await boot({ devices: [{ ...trvzb(A), name: "hall/valve+1" }] });
        expect(rig.logs.some((line) => line.startsWith("warn") && line.includes("topic"))).toBe(
          true,
        );
      });

      it("the valve is not in the follow set, and a managed one is reported unsupported", async () => {
        const rig = await boot({
          devices: [{ ...trvzb(A), name: "hall/valve+1" }, trvzb(B)],
          seed: managedSeed([A]),
        });
        expect([...rig.z2m.followed()]).toEqual([B]);
        expect(rig.rt.snapshot().problems).toContainEqual(
          expect.objectContaining({ kind: "valve_unsupported", subject: { kind: "valve", id: A } }),
        );
      });
    });
  });

  describe("events", () => {
    describe("With a message for a TRVZB that is in no room", () => {
      it("diagnostics show its decoded values", async () => {
        const rig = await boot();
        rig.say(A, "a1", trvzbMessage("a1", "remote_temperature"));
        const devices = rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>;
        expect(devices[A]?.values).toMatchObject({ sensor_source: "external" });
      });
    });

    describe("With a message for a managed valve", () => {
      it("a tick runs EVENT_DEBOUNCE_MS later", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.advance(5000);
        // The echo of the start's label mirror settles at T + 5 s, with a tick.
        const before = rig.rt.snapshot().tickedAt;
        rig.say(A, "a1");
        rig.clock.advance(EVENT_DEBOUNCE_MS - 1);
        expect(rig.rt.snapshot().tickedAt).toBe(before);
        await rig.advance(1);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000 + EVENT_DEBOUNCE_MS);
      });
    });

    describe("With ten messages inside one second", () => {
      it("one tick runs", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const before = rig.snapshots.length;
        for (let i = 0; i < 10; i += 1) {
          rig.say(A, `a${String(i)}`);
          rig.clock.advance(90);
        }
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.snapshots.length - before).toBe(1);
      });
    });

    describe("With bridge_restarted from a transport", () => {
      it("every group of every valve of that transport is marked", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A, B]) });
        await inSync(rig, [A, B]);
        expect(rig.marks(A)).toEqual({});
        const at = rig.clock.nowMs();
        rig.z2m.emit({ kind: "bridge_restarted" });
        for (const id of [A, B]) {
          expect(rig.marks(id).schedule?.at).toBe(at);
          expect(rig.marks(id).sensor_source?.at).toBe(at);
        }
      });
    });

    describe("With rejoined for one valve", () => {
      it("every group of that valve is marked and other valves are untouched", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A, B]) });
        await inSync(rig, [A, B]);
        const at = rig.clock.nowMs();
        rig.z2m.emit({ kind: "rejoined", deviceId: A });
        expect(Object.keys(rig.marks(A)).sort()).toEqual(TRVZB_GROUPS);
        expect(rig.marks(A).schedule?.at).toBe(at);
        expect(rig.marks(B)).toEqual({});
      });
    });

    describe("With link_down", () => {
      it("a tick runs EVENT_DEBOUNCE_MS later", async () => {
        const rig = await boot();
        await rig.advance(5000);
        rig.z2m.setLink(false);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000 + EVENT_DEBOUNCE_MS);
      });

      it("the next snapshot has that transport's link false", async () => {
        const rig = await boot();
        rig.z2m.setLink(false);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.snapshots.at(-1)?.links.z2m).toBe(false);
      });
    });

    describe("With link_up", () => {
      it("every group of every valve of that transport is marked", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A, B]) });
        await inSync(rig, [A, B]);
        const at = rig.clock.nowMs();
        rig.z2m.emit({ kind: "link_up" });
        for (const id of [A, B]) {
          expect(rig.marks(id).schedule?.at).toBe(at);
          expect(rig.marks(id).sensor_source?.at).toBe(at);
        }
      });
    });

    describe("With devices_changed after a TRVZB was added", () => {
      it("follow is called again and holds the new valve", async () => {
        const rig = await boot();
        const calls = rig.z2m.followCalls().length;
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        expect(rig.z2m.followCalls().length).toBe(calls + 1);
        expect(rig.z2m.followed().has(B)).toBe(true);
      });

      it("a tick runs EVENT_DEBOUNCE_MS later", async () => {
        const rig = await boot();
        await rig.advance(5000);
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000 + EVENT_DEBOUNCE_MS);
      });
    });

    describe("With bridge_restarted arriving while a tick is awaiting a publish", () => {
      it("the valves' groups are still marked after the tick has finished", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        const release = rig.z2m.holdSends();
        await stepUntilAttempt(rig, EVENT_DEBOUNCE_MS, (s) => s.kind === "publish");
        const at = rig.clock.nowMs();
        rig.z2m.emit({ kind: "bridge_restarted" });
        release();
        // Not settled(): the queued event arms a debounce, and that tick would ask the valve.
        await vi.waitFor(() => {
          expect(rig.marks(A).schedule).toEqual({ at, askedAt: undefined, writtenAt: undefined });
          expect(rig.marks(A).sensor_source).toEqual({
            at,
            askedAt: undefined,
            writtenAt: undefined,
          });
        });
      });
    });

    describe("With an event of the Home Assistant link", () => {
      it("a tick runs EVENT_DEBOUNCE_MS later", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha });
        await rig.advance(5000);
        ha.emit({ kind: "changed" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000 + EVENT_DEBOUNCE_MS);
      });
    });
  });

  describe("sensor readings", () => {
    const seed = managedSeed([A], [ROOM_SENSOR]);
    const sensorOf = (rig: Rig) =>
      rig.rt.snapshot().sensors.find((s) => s.sensorId === ROOM_SENSOR);

    describe("With an ha: sensor and no Home Assistant link configured", () => {
      it("it has no value and pending is false", async () => {
        const rig = await boot({ ha: null, seed });
        expect(sensorOf(rig)).toMatchObject({
          celsius: undefined,
          seenAt: undefined,
          pending: false,
        });
      });
    });

    describe("With an ha: sensor and the link down, a value having been known before", () => {
      it("it has no value and pending is true", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({ ha, seed });
        expect(sensorOf(rig)?.celsius).toBe(19.6);
        ha.setState("down");
        expect(sensorOf(rig)).toMatchObject({
          celsius: undefined,
          seenAt: undefined,
          pending: true,
        });
      });
    });

    describe("With an ha: sensor, the link up, 19.6 reported at time T", () => {
      it("value is 19.6, seenAt is T and pending is false", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T - MINUTE);
        const rig = await boot({ ha, seed });
        expect(sensorOf(rig)).toMatchObject({ celsius: 19.6, seenAt: T - MINUTE, pending: false });
      });
    });

    describe("With an ha: sensor whose own entity reported at T and another entity of its device at U later than T", () => {
      it("seenAt is U", async () => {
        // The link folds the device's entities into lastReportedAt; the runtime takes that time.
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T - 30 * 1000);
        const rig = await boot({ ha, seed });
        expect(sensorOf(rig)?.seenAt).toBe(T - 30 * 1000);
      });
    });

    describe("With an ha: sensor that reported 19.6 at T and then turns unavailable", () => {
      it("value is 19.6 and seenAt is T", async () => {
        const ha = createStubHaLink();
        // The link keeps the last value and time of an entity that turned unavailable.
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({ ha, seed });
        await rig.advance(HOUR);
        expect(sensorOf(rig)).toMatchObject({ celsius: 19.6, seenAt: T });
      });

      it("the room is fresh until the staleness timeout has passed since T, and stale after it", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({ ha, seed });
        await rig.advance(2 * HOUR);
        expect(rig.rt.snapshot().rooms[0]?.status?.degraded).toBe(false);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("room_no_temperature");
        await rig.advance(TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).toContain("room_no_temperature");
      });
    });

    describe("With an ha: sensor the link calls not observable", () => {
      it("seenAt is now and the sensor is in unobservableSensors", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T - HOUR, false);
        const rig = await boot({ ha, seed });
        expect(sensorOf(rig)).toMatchObject({ seenAt: T, unobservable: true });
        expect(rig.rt.diagnostics().sensors).toMatchObject({
          [ROOM_SENSOR]: { seenAt: T, unobservable: true },
        });
      });

      it("the tick raises sensor_liveness_unobservable for it", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T - HOUR, false);
        const rig = await boot({ ha, seed });
        expect(
          rig.rt.snapshot().problems.find((p) => p.kind === "sensor_liveness_unobservable")?.subject
            .id,
        ).toBe(ROOM_SENSOR);
      });
    });

    describe("With an ha: sensor that has no state while the link is up", () => {
      it("it has no value and pending is false", async () => {
        const rig = await boot({ seed });
        expect(sensorOf(rig)).toMatchObject({
          celsius: undefined,
          seenAt: undefined,
          pending: false,
        });
      });
    });
  });

  describe("time zone", () => {
    const tokyo = (): StubHaLink => {
      const ha = createStubHaLink();
      ha.setHouse({ timeZone: "Asia/Tokyo", language: "en" });
      return ha;
    };

    describe('With timezone "Europe/Amsterdam" in the config and a Home Assistant house in "Asia/Tokyo"', () => {
      it("snapshot's timeZone is Europe/Amsterdam", async () => {
        const rig = await boot({ ha: tokyo(), seed: managedSeed([A]) });
        expect(rig.rt.snapshot().timeZone).toBe("Europe/Amsterdam");
      });
    });

    describe('With no timezone in the config and a Home Assistant house in "Asia/Tokyo"', () => {
      it("snapshot's timeZone is Asia/Tokyo", async () => {
        const rig = await boot({
          ha: tokyo(),
          seed: { config: raw({ timezone: null }), ledger: [record(A)] },
        });
        expect(rig.rt.snapshot().timeZone).toBe("Asia/Tokyo");
      });
    });

    describe("With no timezone in the config and a Home Assistant link that has never connected", () => {
      it("snapshot's timeZone is processTimeZone", async () => {
        const ha = createStubHaLink();
        ha.setState("connecting");
        const rig = await boot({
          ha,
          processTimeZone: "America/New_York",
          seed: { config: raw({ timezone: null }), ledger: [record(A)] },
        });
        expect(rig.rt.snapshot().timeZone).toBe("America/New_York");
      });
    });

    describe("With no timezone in the config and no Home Assistant link", () => {
      it("snapshot's timeZone is processTimeZone", async () => {
        const rig = await boot({
          ha: null,
          processTimeZone: "America/New_York",
          seed: { config: raw({ timezone: null }), ledger: [record(A)] },
        });
        expect(rig.rt.snapshot().timeZone).toBe("America/New_York");
      });
    });

    describe("With a Home Assistant zone name Temporal does not accept", () => {
      it("snapshot's timeZone is processTimeZone", async () => {
        const ha = createStubHaLink();
        ha.setHouse({ timeZone: "Mars/Olympus", language: "en" });
        const rig = await boot({
          ha,
          processTimeZone: "America/New_York",
          seed: { config: raw({ timezone: null }), ledger: [record(A)] },
        });
        expect(rig.rt.snapshot().timeZone).toBe("America/New_York");
      });
    });
  });

  describe("ticks", () => {
    describe("Every TICK_INTERVAL_MS", () => {
      it("a tick runs", async () => {
        const rig = await boot();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + TICK_INTERVAL_MS);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 2 * TICK_INTERVAL_MS);
      });
    });

    /** Managed A, observed; returns once the tick at T + 2 min is awaiting its held read of A. */
    async function heldAsk(rig: Rig): Promise<() => void> {
      rig.say(A, "a-1");
      await rig.advance(90 * 1000);
      const release = rig.z2m.holdSends(A);
      const before = rig.z2m.attempts().length;
      rig.clock.advance(TICK_INTERVAL_MS);
      await vi.waitFor(() => {
        expect(rig.z2m.attempts().length).toBe(before + 1);
      });
      return release;
    }

    describe("With two ticks requested while one is executing effects", () => {
      it("exactly one more tick runs after it", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: managedSeed([A]) });
        const release = await heldAsk(rig);
        const before = rig.snapshots.length;
        rig.clock.advance(TICK_INTERVAL_MS);
        ha.emit({ kind: "changed" });
        rig.clock.advance(EVENT_DEBOUNCE_MS);
        release();
        await rig.rt.settled();
        expect(rig.snapshots.length - before).toBe(2);
      });
    });

    describe("With apply called while a tick is executing effects", () => {
      it("apply starts after the tick has finished", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({ ha, devices: [trvzb(A), trvzb(B)], seed: managedSeed([A]) });
        rig.say(B, "b-1");
        const release = await heldAsk(rig);
        const applied = rig.rt.apply(
          raw({ rooms: [{ valves: [A] }, { id: "kitchen", valves: [B], sensors: [ROOM_SENSOR] }] }),
          APPLY,
        );
        await new Promise((resolve) => setImmediate(resolve));
        expect(ha.infoCalls()).toEqual([]);
        release();
        await applied;
        expect(ha.infoCalls()).toEqual(["sensor.living"]);
      });
    });

    describe("After each tick", () => {
      it("every listener receives a snapshot with that tick's rooms and problems", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const second: Snapshot[] = [];
        rig.rt.subscribe((snapshot) => second.push(snapshot));
        await rig.advance(TICK_INTERVAL_MS);
        const now = rig.rt.snapshot();
        for (const received of [rig.snapshots.at(-1), second.at(-1)]) {
          expect(received?.tickedAt).toBe(T + TICK_INTERVAL_MS);
          expect(received?.rooms).toEqual(now.rooms);
          expect(received?.problems).toEqual(now.problems);
        }
      });
    });

    describe("With a listener that throws", () => {
      it("the other listeners still receive the snapshot", async () => {
        const rig = await boot();
        rig.rt.subscribe(() => {
          throw new Error("listener failed");
        });
        const after: Snapshot[] = [];
        rig.rt.subscribe((snapshot) => after.push(snapshot));
        await rig.advance(TICK_INTERVAL_MS);
        expect(after).toHaveLength(1);
        expect(rig.logs.some((line) => line.startsWith("error"))).toBe(true);
      });
    });

    describe("With a tick that throws after the start", () => {
      /** Started and ticked once; the next two interval ticks throw the same error. */
      async function failing(): Promise<Rig> {
        const rig = await boot({ seed: managedSeed([A]) });
        tickFault.message = "tick broke";
        await rig.advance(TICK_INTERVAL_MS);
        return rig;
      }
      it("the error is logged once, however often the same error repeats", async () => {
        const rig = await failing();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.logs.filter((line) => line.startsWith("error a tick failed"))).toHaveLength(1);
      });
      it("the listeners still receive a snapshot, and its problems hold tick_failed", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const before = rig.snapshots.length;
        tickFault.message = "tick broke";
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.snapshots.length).toBe(before + 1);
        expect(problemKinds(rig.snapshots.at(-1) ?? rig.rt.snapshot())).toContain("tick_failed");
        expect(problemKinds(rig.rt.snapshot())).toContain("tick_failed");
      });
      it("the next interval tick still runs, and once it succeeds tick_failed is gone", async () => {
        const rig = await failing();
        tickFault.message = undefined;
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 2 * TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("tick_failed");
      });
      it("an error that comes back after a good tick is logged again", async () => {
        const rig = await failing();
        tickFault.message = undefined;
        await rig.advance(TICK_INTERVAL_MS);
        tickFault.message = "tick broke";
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.logs.filter((line) => line.startsWith("error a tick failed"))).toHaveLength(2);
      });
    });

    describe("After the function returned by subscribe was called", () => {
      it("that listener receives no further snapshot", async () => {
        const rig = await boot();
        const got: Snapshot[] = [];
        const unsubscribe = rig.rt.subscribe((snapshot) => got.push(snapshot));
        await rig.advance(TICK_INTERVAL_MS);
        unsubscribe();
        await rig.advance(TICK_INTERVAL_MS);
        expect(got).toHaveLength(1);
      });
    });

    describe("With settled awaited while an event's tick is waiting for its debounce", () => {
      it("it resolves only after that tick has run", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.advance(5000);
        rig.say(A, "a-1");
        let resolved = false;
        const settled = rig.rt.settled().then(() => {
          resolved = true;
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(resolved).toBe(false);
        rig.clock.advance(EVENT_DEBOUNCE_MS);
        await settled;
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000 + EVENT_DEBOUNCE_MS);
      });
    });

    describe("With settled awaited while a tick is executing effects and another is waiting", () => {
      it("it resolves only after both have finished", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const release = await heldAsk(rig);
        const before = rig.snapshots.length;
        rig.clock.advance(TICK_INTERVAL_MS);
        let resolved = false;
        const settled = rig.rt.settled().then(() => {
          resolved = true;
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(resolved).toBe(false);
        release();
        await settled;
        expect(rig.snapshots.length - before).toBe(2);
      });
    });
  });

  describe("clock jump", () => {
    const seed = managedSeed([A], [ROOM_SENSOR]);
    async function jumped(by: number): Promise<Rig & { at: number }> {
      const ha = createStubHaLink();
      haSensor(ha, "sensor.living", 19.6, T);
      const rig = await boot({ ha, seed });
      await inSync(rig, [A]);
      await rig.advance(TICK_INTERVAL_MS);
      rig.clock.jump(by);
      await rig.advance(TICK_INTERVAL_MS);
      return Object.assign(rig, { at: rig.rt.snapshot().tickedAt ?? 0 });
    }

    describe("With the wall clock stepping forward 3 h between two ticks (the monotonic clock moves 30 s)", () => {
      it("link_up is applied for every transport before the tick: no valve is reported silent and no sensor stale", async () => {
        const rig = await jumped(3 * HOUR);
        const kinds = problemKinds(rig.rt.snapshot());
        expect(kinds).not.toContain("valve_silent");
        expect(kinds).not.toContain("sensor_stale");
        expect(kinds).not.toContain("room_no_temperature");
        expect(rig.rt.snapshot().devices.find((d) => d.deviceId === A)?.heardAt).toBeUndefined();
      });

      it("every group of every valve is marked", async () => {
        const rig = await jumped(3 * HOUR);
        expect(rig.marks(A).schedule?.at).toBe(rig.at);
        expect(rig.marks(A).sensor_source?.at).toBe(rig.at);
      });

      it("the jump is logged", async () => {
        const rig = await jumped(3 * HOUR);
        expect(rig.logs.some((line) => line.startsWith("warn") && line.includes("clock"))).toBe(
          true,
        );
      });
    });

    describe("With an ha: sensor last reported before a forward jump of 3 h", () => {
      it("its seenAt is the time the jump was seen and the room stays fresh", async () => {
        const rig = await jumped(3 * HOUR);
        const sensor = rig.rt.snapshot().sensors.find((s) => s.sensorId === ROOM_SENSOR);
        expect(sensor?.seenAt).toBe(rig.at);
        expect(rig.rt.snapshot().rooms[0]?.status?.degraded).toBe(false);
      });

      it("the room turns stale one staleness timeout after the jump if nothing new is reported", async () => {
        const rig = await jumped(3 * HOUR);
        await rig.advance(2 * HOUR);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("room_no_temperature");
        await rig.advance(TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).toContain("room_no_temperature");
      });
    });

    describe("With the wall clock stepping back 3 h between two ticks", () => {
      it("the same is applied", async () => {
        const rig = await jumped(-3 * HOUR);
        expect(rig.marks(A).schedule?.at).toBe(rig.at);
        expect(rig.marks(A).sensor_source?.at).toBe(rig.at);
        expect(rig.logs.some((line) => line.startsWith("warn") && line.includes("clock"))).toBe(
          true,
        );
      });
    });

    describe("With both clocks moving 30 s, or differing by 4 min", () => {
      it("nothing is applied", async () => {
        const rig = await jumped(0);
        expect(rig.marks(A)).toEqual({});
        rig.clock.jump(CLOCK_JUMP_MS - MINUTE);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.marks(A)).toEqual({});
        expect(rig.logs.some((line) => line.includes("clock"))).toBe(false);
      });
    });
  });

  describe("send times and events during effects", () => {
    describe("With a refresh for valve B sent 3 s after the tick decided it (the clock advanced while A's publish was awaited)", () => {
      it("the askedAt of B's readable marks is the time of the send, not of the tick", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          seed: managedSeed([A, B]),
          start: false,
        });
        const release = rig.z2m.holdSends(A);
        const started = rig.rt.start();
        await vi.waitFor(() => {
          expect(rig.z2m.attempts()).toHaveLength(1);
        });
        rig.clock.advance(3000);
        release();
        await started;
        await rig.rt.settled();
        expect(rig.marks(B).sensor_source?.askedAt).toBe(T + 3000);
      });
    });

    /** A and B (and C) managed and observed; the tick at T + 2 min asks each of them. */
    async function askingAt2Min(valves: readonly string[]): Promise<Rig> {
      const rig = await boot({ devices: valves.map((id) => trvzb(id)), seed: managedSeed(valves) });
      for (const id of valves) rig.say(id, `${id}-1`);
      await rig.advance(90 * 1000);
      return rig;
    }

    describe("With a heard device message from B arriving after the tick decided B's refresh and before the refresh was sent", () => {
      it("B's readable marks are still set after the tick has finished", async () => {
        const rig = await askingAt2Min([A, B]);
        const release = rig.z2m.holdSends(B);
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.deviceId === B);
        rig.say(B, `${B}-2`, trvzbMessage(`${B}-2`, "remote_temperature"));
        rig.clock.advance(1000);
        release();
        await drained(rig);
        expect(rig.marks(B).sensor_source).toBeDefined();
      });

      it("the state holds the message's values", async () => {
        const rig = await askingAt2Min([A, B]);
        const release = rig.z2m.holdSends(B);
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.deviceId === B);
        rig.say(B, `${B}-2`, trvzbMessage(`${B}-2`, "remote_temperature"));
        rig.clock.advance(1000);
        release();
        await drained(rig);
        const devices = rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>;
        expect(devices[B]?.values).toMatchObject({ sensor_source: "external" });
      });
    });

    describe("With a heard device message from B arriving after B's refresh was sent, while a later effect is awaited", () => {
      it("B's readable marks are cleared after the tick has finished", async () => {
        const rig = await askingAt2Min([B, C]);
        const release = rig.z2m.holdSends(C);
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.deviceId === C);
        rig.clock.advance(1000);
        rig.say(B, `${B}-2`);
        release();
        await drained(rig);
        expect(rig.marks(B).sensor_source).toBeUndefined();
      });
    });

    describe("With a heard device message arriving after a schedule publish for its mark was sent", () => {
      it("the schedule mark is cleared", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        await rig.advance(1000);
        expect(sends(rig, A).at(-1)?.kind).toBe("publish");
        expect(rig.marks(A).schedule).toBeDefined();
        await rig.advance(1000);
        rig.say(A, "a-3");
        expect(rig.marks(A).schedule).toBeUndefined();
      });
    });

    describe("With three transport events arriving while effects run", () => {
      async function threeDuringEffects(): Promise<Rig & { arrivals: number[]; seen: unknown[] }> {
        const rig = await askingAt2Min([A]);
        const release = rig.z2m.holdSends(A);
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.kind === "read");
        const arrivals: number[] = [];
        const seen: unknown[] = [];
        const messageAt = (): unknown =>
          (rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>)[A]?.messageAt;
        for (const [i, source] of [
          "local_temperature",
          "local_temperature",
          "remote_temperature",
        ].entries()) {
          arrivals.push(rig.clock.nowMs());
          rig.say(A, `a-x${String(i)}`, trvzbMessage(`a-x${String(i)}`, source));
          seen.push(messageAt());
          rig.clock.advance(1000);
        }
        release();
        await drained(rig);
        return Object.assign(rig, { arrivals, seen });
      }

      it("none is applied before the last effect and its sent event", async () => {
        const rig = await threeDuringEffects();
        expect(rig.seen).toEqual([T, T, T]);
      });

      it("they are applied in arrival order, each with its arrival time as nowMs", async () => {
        const rig = await threeDuringEffects();
        const device = (rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>)[A];
        expect(device?.messageAt).toBe(rig.arrivals[2]);
        expect(device?.heardAt).toBe(rig.arrivals[2]);
        expect(device?.values).toMatchObject({ sensor_source: "external" });
      });
    });

    describe("With transport events arriving while a save is awaited and while the copy's record count is read after the saves", () => {
      async function duringSaves(): Promise<Rig & { arrivals: number[]; seen: unknown[] }> {
        const rig = await boot();
        rig.say(A, "a-1");
        let openSave: () => void = () => undefined;
        let openCount: () => void = () => undefined;
        rig.stores.gates.ledgerSave = new Promise((resolve) => {
          openSave = resolve;
        });
        rig.stores.gates.copyRecords = new Promise((resolve) => {
          openCount = resolve;
        });
        const applied = rig.rt.apply(raw(), APPLY);
        const arrivals: number[] = [];
        const seen: unknown[] = [];
        const messageAt = (): unknown =>
          (rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>)[A]?.messageAt;
        await vi.waitFor(() => {
          expect(rig.stores.reached).toContain("ledger.save");
        });
        arrivals.push(rig.clock.nowMs());
        rig.say(A, "a-x1", trvzbMessage("a-x1", "local_temperature"));
        seen.push(messageAt());
        rig.clock.advance(1000);
        openSave();
        await vi.waitFor(() => {
          expect(rig.stores.reached).toContain("copyRecords");
        });
        arrivals.push(rig.clock.nowMs());
        rig.say(A, "a-x2", trvzbMessage("a-x2", "remote_temperature"));
        seen.push(messageAt());
        rig.clock.advance(1000);
        openCount();
        await applied;
        return Object.assign(rig, { arrivals, seen });
      }

      it("none is applied before the copy's count has been read", async () => {
        const rig = await duringSaves();
        expect(rig.seen).toEqual([T, T]);
      });

      it("they are applied in arrival order, each with its arrival time as nowMs", async () => {
        const rig = await duringSaves();
        const device = (rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>)[A];
        expect(device?.messageAt).toBe(rig.arrivals[1]);
        expect(device?.values).toMatchObject({ sensor_source: "external" });
      });
    });

    describe("With a transport event arriving while no effects run", () => {
      it("it is applied at once", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.advance(5000);
        rig.say(A, "a-1");
        const device = (rig.rt.diagnostics().devices as Record<string, Record<string, unknown>>)[A];
        expect(device?.messageAt).toBe(T + 5000);
      });
    });
  });

  describe("failed sends", () => {
    const fresh = { at: expect.any(Number) as unknown, askedAt: undefined, writtenAt: undefined };

    describe("With the transport rejecting a publish", () => {
      it("the tick's memory is kept: the valve's token was taken", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        const tokens = rig.memory(A)?.tokens as number;
        rig.z2m.failNext(1);
        await rig.advance(1000);
        expect(rig.z2m.attempts().at(-1)?.kind).toBe("publish");
        expect(rig.memory(A)?.tokens as number).toBeLessThan(tokens);
      });

      it("every group of that valve is marked, and none of its marks carries a writtenAt or an askedAt", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        rig.z2m.failNext(1);
        await rig.advance(1000);
        expect(rig.marks(A)).toEqual(everyGroup(fresh));
      });
    });

    describe("With the first of three valves' publishes rejected with mqtt_not_connected", () => {
      it("all three valves are marked in that way", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B), trvzb(C)],
          seed: managedSeed([A, B, C]),
        });
        await hear(rig, [A, B, C]);
        rig.z2m.failNext(1, "mqtt_not_connected");
        await rig.advance(1000);
        expect(sends(rig).filter((s) => s.kind === "publish")).toEqual([]);
        for (const id of [A, B, C]) {
          expect(rig.marks(id)).toEqual(everyGroup(fresh));
        }
      });
    });

    describe("With the first of three valves' publishes rejected with device_unknown", () => {
      async function failedA(): Promise<Rig> {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B), trvzb(C)],
          seed: managedSeed([A, B, C]),
        });
        await hear(rig, [A, B, C]);
        rig.z2m.failNext(1, "device_unknown");
        await rig.advance(1000);
        return rig;
      }

      it("that valve is marked in that way", async () => {
        const rig = await failedA();
        expect(rig.marks(A)).toEqual(everyGroup(fresh));
      });

      it("the other two publishes went out, and their valves are not marked again", async () => {
        const rig = await failedA();
        expect(
          sends(rig)
            .filter((s) => s.kind === "publish")
            .map((s) => s.deviceId),
        ).toEqual([B, C]);
        for (const id of [B, C]) {
          expect(rig.marks(id).sensor_source).toBeUndefined();
          expect(rig.marks(id).schedule?.writtenAt).toBeDefined();
        }
      });
    });

    describe("With a refresh rejected", () => {
      it("the valve's readable groups are marked and carry no askedAt", async () => {
        const rig = await boot({ seed: managedSeed([A]), start: false });
        rig.z2m.failNext(1);
        await rig.rt.start();
        await rig.rt.settled();
        expect(rig.z2m.attempts()[0]?.kind).toBe("read");
        expect(rig.marks(A).sensor_source).toEqual({
          at: T,
          askedAt: undefined,
          writtenAt: undefined,
        });
      });
    });

    describe("With a temperature push rejected and nothing after it", () => {
      async function failedPush(): Promise<Rig & { before: unknown }> {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({ ha, seed: managedSeed([A], [ROOM_SENSOR]) });
        rig.say(A, "a-1");
        const before = rig.marks(A);
        rig.z2m.failNext(1);
        await rig.advance(1000);
        expect(rig.z2m.attempts().at(-1)?.payload).toEqual(TRVZB_BINDING.encodeTemperature(19.6));
        return Object.assign(rig, { before });
      }

      it("nothing is marked", async () => {
        const rig = await failedPush();
        expect(rig.marks(A)).toEqual(rig.before);
      });

      it('the valve\'s feedValue and feedAt are forgotten (push_failed), so that push does not count towards "external"', async () => {
        const rig = await failedPush();
        expect(rig.memory(A)?.feedValue).toBeUndefined();
        expect(rig.memory(A)?.feedAt).toBeUndefined();
      });

      it("the next push goes out once the write interval has passed since the failed one", async () => {
        const rig = await failedPush();
        const pushes = (): number =>
          sends(rig, A).filter((s) =>
            JSON.stringify(s.payload).includes("external_temperature_input"),
          ).length;
        await rig.advance(5 * MINUTE - 1000);
        expect(pushes()).toBe(0);
        await rig.advance(TICK_INTERVAL_MS);
        expect(pushes()).toBe(1);
      });
    });

    describe("With a config store save that rejects inside a tick", () => {
      const D = "z2m:0xdd";
      const seed: Seed = {
        config: raw({ rooms: [{ valves: [A] }] }),
        releasing: { [D]: T - HOUR },
        ledger: [record(A)],
      };
      async function failing(): Promise<Rig> {
        const rig = await boot({ seed, start: false });
        rig.stores.fail.config = 2;
        await rig.rt.start();
        await rig.rt.settled();
        return rig;
      }

      it("the valves that do not rest on it are served in that tick", async () => {
        const rig = await failing();
        expect(rig.stores.calls).toEqual(["config.fail"]);
        expect(rig.z2m.attempts().map(({ kind, deviceId }) => [kind, deviceId])).toEqual([
          ["read", A],
        ]);
      });

      it("the next tick returns the save again", async () => {
        const rig = await failing();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.stores.calls).toEqual(["config.fail", "config.fail"]);
      });

      it('snapshot\'s problems hold store_write_failed with data.store "config", and the listeners received it', async () => {
        const rig = await failing();
        const match = { kind: "store_write_failed", data: { store: "config" } };
        expect(rig.rt.snapshot().problems).toContainEqual(expect.objectContaining(match));
        expect(rig.snapshots.at(-1)?.problems).toContainEqual(expect.objectContaining(match));
      });

      describe("When that save succeeds at a later tick", () => {
        it("the store_write_failed problem is gone", async () => {
          const rig = await failing();
          await rig.advance(2 * TICK_INTERVAL_MS);
          expect(rig.stores.calls).toEqual(["config.fail", "config.fail", "config.save"]);
          expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
        });
      });
    });
  });

  describe("apply", () => {
    describe("With a valid first config naming one TRVZB that is in no room and has sent a message", () => {
      async function applied(): Promise<
        Rig & { plan: Awaited<ReturnType<HeatmasterRuntime["apply"]>> }
      > {
        const rig = await bootFresh();
        rig.say(A, "a-1");
        const plan = await rig.rt.apply(raw(), APPLY);
        return Object.assign(rig, { plan });
      }

      it("the config file is written, then the tick after it saves the valve's record and its copy", async () => {
        const rig = await applied();
        // The membership Home Assistant reports was saved at the start, and the change keeps it.
        expect(rig.stores.calls).toEqual(["config.save", "ledger.save", "copy.write"]);
        const ledger = readJson(path.join(rig.dataDir, "ledger.json"));
        expect(Object.keys((ledger.data as { records: object }).records)).toEqual([A]);
      });

      it("the returned plan lists the valve as joining, with its captured originals and the planned writes", async () => {
        const rig = await applied();
        expect(rig.plan.joining).toEqual([
          {
            valveId: A,
            originals: {
              sensor_source: "internal",
              frost_protection: 7,
              system_mode: "auto",
              setpoint: 17,
              open_window: "off",
            },
            unreadable: [],
          },
        ]);
        expect(rig.plan.writes.map((w) => w.valveId)).toContain(A);
        expect(rig.plan.writes.length).toBeGreaterThan(0);
      });

      it("the transport received one read for the joining valve before the plan's effects ran (the direct ask)", async () => {
        const rig = await applied();
        const reads = rig.z2m.attempts().filter((s) => s.kind === "read" && s.deviceId === A);
        expect(reads.length).toBeGreaterThanOrEqual(1);
        expect(rig.z2m.attempts()[0]).toEqual({
          kind: "read",
          deviceId: A,
          payload: TRVZB_BINDING.encodeRefresh(false),
        });
        expect(rig.stores.sendsAtCall[0]).toBe(1);
      });

      it("snapshot has revision 1, the room with a status and the valve as managed", async () => {
        const rig = await applied();
        const snapshot = rig.rt.snapshot();
        expect(snapshot.revision).toBe(1);
        expect(snapshot.rooms.map((r) => r.roomId)).toEqual(["living"]);
        expect(snapshot.rooms[0]?.status).toBeDefined();
        expect(snapshot.memberships[A]).toBe("managed");
      });

      it("the listeners received that snapshot", async () => {
        const rig = await applied();
        expect(rig.snapshots.at(-1)?.revision).toBe(1);
        expect(rig.snapshots.at(-1)?.memberships[A]).toBe("managed");
      });
    });

    describe("With hold on in the config", () => {
      it("the tick publishes nothing on the transport; it still asks the valve to report", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        await rig.rt.apply(raw({ hold: true }), APPLY);
        await rig.advance(1000);
        rig.say(A, "a-2");
        await rig.advance(5 * MINUTE);
        expect(sends(rig, A).filter((s) => s.kind === "publish")).toEqual([]);
        expect(sends(rig, A).filter((s) => s.kind === "read").length).toBeGreaterThanOrEqual(2);
      });
    });

    describe("With hold off in the config", () => {
      it("the transport receives what the tick decided", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        await rig.rt.apply(raw({ hold: false }), APPLY);
        await rig.advance(1000);
        rig.say(A, "a-2");
        await rig.advance(EVENT_DEBOUNCE_MS);
        // The tick right after the apply kept the direct ask's spacing, so the valve was asked
        // once more before its first write.
        await rig.advance(1000);
        rig.say(A, "a-3");
        await rig.advance(TICK_INTERVAL_MS);
        const publish = sends(rig, A).find((s) => s.kind === "publish");
        expect(Object.keys(publish?.payload as object)).toContain("weekly_schedule_monday");
      });
    });

    describe("With an invalid document", () => {
      it("rejects with ConfigError, nothing is saved, and no sensor was looked up", async () => {
        const ha = createStubHaLink();
        const rig = await bootFresh({ ha });
        rig.say(A, "a-1");
        const bad = { ...raw({ rooms: [{ sensors: [ROOM_SENSOR] }] }), default_schedule: "nope" };
        const error = await rejectionOf(rig.rt.apply(bad, APPLY));
        expect(error).toBeInstanceOf(ConfigError);
        expect(rig.stores.calls).toEqual([]);
        expect(ha.infoCalls()).toEqual([]);
      });
    });

    // A preview asks as an apply does; it is used here because the tick after an apply asks a
    // pending valve too.
    describe("With a new valve that has sent no message", () => {
      it("returns a plan that lists it pending with valve_not_observed", async () => {
        const rig = await boot();
        const plan = await rig.rt.preview(raw(), APPLY);
        expect(plan.joining).toEqual([]);
        expect(plan.pending).toEqual([
          { valveId: A, roomId: "living", reason: "valve_not_observed", unreadable: [] },
        ]);
      });

      it("the transport received one read for that valve, holding binding.encodeRefresh(false)", async () => {
        const rig = await boot();
        await rig.rt.preview(raw(), APPLY);
        expect(rig.z2m.sent()).toEqual([
          { kind: "read", deviceId: A, payload: TRVZB_BINDING.encodeRefresh(false) },
        ]);
      });

      it("the tick right after an apply sends no second read: the direct ask counts for the valve's spacing", async () => {
        const rig = await boot();
        await rig.rt.apply(raw(), APPLY);
        const reads = (): number => sends(rig, A).filter((s) => s.kind === "read").length;
        expect(reads()).toBe(1);
        expect(rig.memory(A)?.lastWriteAt).toBe(T);
        await rig.advance(TICK_INTERVAL_MS);
        expect(reads()).toBe(2);
      });

      it("an apply sends that read before the config is saved", async () => {
        const rig = await bootFresh();
        await rig.rt.apply(raw(), APPLY);
        expect(rig.stores.calls[0]).toBe("config.save");
        expect(rig.stores.sendsAtCall[0]).toBe(1);
        expect(rig.z2m.attempts()[0]).toEqual({
          kind: "read",
          deviceId: A,
          payload: TRVZB_BINDING.encodeRefresh(false),
        });
      });
    });

    describe("With two new valves that have sent no message", () => {
      it("the transport received one read for each", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], house: { living: [A, B] } });
        await rig.rt.preview(raw(), APPLY);
        expect(rig.z2m.sent().map((s) => [s.kind, s.deviceId])).toEqual([
          ["read", A],
          ["read", B],
        ]);
      });
    });

    const readsOf = (rig: Rig): number => sends(rig, A).filter((s) => s.kind === "read").length;

    describe("With the same call repeated 30 s later", () => {
      it("no second read is sent, and the plan still lists the valve pending", async () => {
        const rig = await boot();
        await rig.rt.preview(raw(), APPLY);
        await rig.advance(30 * 1000);
        const plan = await rig.rt.preview(raw(), APPLY);
        expect(plan.pending.map((p) => p.reason)).toEqual(["valve_not_observed"]);
        expect(readsOf(rig)).toBe(1);
      });
    });

    describe("With the same call repeated 61 s after the first", () => {
      it("a second read is sent", async () => {
        const rig = await boot();
        await rig.rt.preview(raw(), APPLY);
        await rig.advance(61 * 1000);
        await rig.rt.preview(raw(), APPLY);
        expect(readsOf(rig)).toBe(2);
      });
    });

    describe("With the same call repeated every 61 s", () => {
      it("the seventh call within the hour sends no read", async () => {
        const rig = await boot();
        for (let i = 0; i < 7; i += 1) {
          if (i > 0) await rig.advance(61 * 1000);
          await rig.rt.preview(raw(), APPLY);
        }
        expect(readsOf(rig)).toBe(6);
      });

      it("a call made 61 min after the first sends one again", async () => {
        const rig = await boot();
        for (let i = 0; i < 7; i += 1) {
          if (i > 0) await rig.advance(61 * 1000);
          await rig.rt.preview(raw(), APPLY);
        }
        await rig.advance(61 * MINUTE - 6 * 61 * 1000);
        await rig.rt.preview(raw(), APPLY);
        expect(readsOf(rig)).toBe(7);
      });
    });

    describe("With a change whose valves all have a record", () => {
      it("no direct ask is sent", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A, B] },
          seed: { ledger: [record(A), record(B)] },
        });
        rig.say(A, "a-1");
        rig.say(B, "b-1");
        const before = rig.z2m.attempts().length;
        const plan = await rig.rt.apply(raw(), APPLY);
        expect(plan.joining).toEqual([]);
        expect(plan.pending).toEqual([]);
        expect(rig.stores.sendsAtCall.at(-1)).toBe(before);
        const again = rig.z2m.attempts().length;
        await rig.rt.apply(raw({ temperature: 21 }), APPLY);
        expect(rig.stores.sendsAtCall.at(-1)).toBe(again);
      });
    });

    describe("With the valve having answered and the call repeated", () => {
      it("the plan lists it joining", async () => {
        const rig = await boot();
        await rig.rt.preview(raw(), APPLY);
        rig.say(A, "a-1");
        const plan = await rig.rt.preview(raw(), APPLY);
        expect(plan.joining.map((c) => c.valveId)).toEqual([A]);
        expect(plan.pending).toEqual([]);
      });
    });

    describe("With a transport read that rejects during that ask", () => {
      it("the caller still gets the plan", async () => {
        const rig = await boot();
        rig.z2m.failNext(1);
        const plan = await rig.rt.preview(raw(), APPLY);
        expect(plan.pending.map((p) => p.valveId)).toEqual([A]);
        expect(rig.z2m.attempts()).toHaveLength(1);
      });
    });

    const withSensor = raw({ rooms: [{ valves: [A], sensors: [ROOM_SENSOR] }] });

    describe("With an ha: sensor and no Home Assistant link configured", () => {
      it("rejects with ChangeRefused ha_link_missing", async () => {
        const rig = await boot({ ha: null });
        rig.say(A, "a-1");
        expect(codeOf(await rejectionOf(rig.rt.apply(withSensor, APPLY)))).toBe("ha_link_missing");
      });
    });

    describe("With an ha: sensor and a Home Assistant link that is not ready", () => {
      it("rejects with ChangeRefused ha_link_missing", async () => {
        const ha = createStubHaLink();
        ha.setState("connecting");
        const rig = await boot({ ha });
        rig.say(A, "a-1");
        expect(codeOf(await rejectionOf(rig.rt.apply(withSensor, APPLY)))).toBe("ha_link_missing");
      });
    });

    describe("With a stored config that has an ha: sensor, the Home Assistant link down, and only a schedule edit", () => {
      it("returns a plan", async () => {
        const ha = createStubHaLink();
        ha.setState("down");
        ha.setReady(false);
        const rig = await boot({ ha, seed: managedSeed([A], [ROOM_SENSOR]) });
        const plan = await rig.rt.apply(
          raw({ rooms: [{ valves: [A], sensors: [ROOM_SENSOR] }], temperature: 22 }),
          APPLY,
        );
        expect(plan.stored.revision).toBe(2);
      });
    });

    describe("With an ha: sensor the link reports as a humidity sensor", () => {
      it("rejects with ChangeRefused sensor_not_temperature", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo("sensor.living", { exists: true, isTemperature: false, onValve: false });
        const rig = await boot({ ha });
        rig.say(A, "a-1");
        expect(codeOf(await rejectionOf(rig.rt.apply(withSensor, APPLY)))).toBe(
          "sensor_not_temperature",
        );
      });
    });

    describe("With an ha: sensor Home Assistant does not know", () => {
      it("rejects with ChangeRefused sensor_unknown", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        expect(codeOf(await rejectionOf(rig.rt.apply(withSensor, APPLY)))).toBe("sensor_unknown");
      });
    });

    describe("With an ha: sensor on a device that is a valve of the transport", () => {
      it("rejects with ChangeRefused sensor_on_valve", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo("sensor.living", { exists: true, isTemperature: true, onValve: true });
        const rig = await boot({ ha, devices: [trvzb(A), sensorDevice(S)] });
        rig.say(A, "a-1");
        expect(codeOf(await rejectionOf(rig.rt.apply(withSensor, APPLY)))).toBe("sensor_on_valve");
        expect(ha.infoAddresses().at(-1)).toEqual(new Set(["0xa1"]));
      });
    });

    describe("With a document that has a z2m: sensor", () => {
      it("rejects with ConfigError sensor_ref_invalid", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        const error = await rejectionOf(
          rig.rt.apply(raw({ rooms: [{ valves: [A], sensors: ["z2m:0x5e"] }] }), APPLY),
        );
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).issues.map((i) => i.code)).toContain("sensor_ref_invalid");
      });
    });

    describe("With overwriteUnreadable over an unreadable config", () => {
      it("the old file is set aside and the new config is saved", async () => {
        const rig = await boot({ seed: { config: "unreadable", ledger: [] } });
        rig.say(A, "a-1");
        await rig.rt.apply(raw({ rooms: [] }), { ...APPLY, overwriteUnreadable: true });
        const { readdirSync } = await import("node:fs");
        expect(readdirSync(rig.dataDir).some((name) => name.startsWith("config.unreadable."))).toBe(
          true,
        );
        // The apply overwrites; the tick after it saves the membership as an ordinary save.
        expect(rig.stores.overwrite).toEqual([true, false]);
        expect(rig.rt.snapshot().configState).toBe("ok");
      });
    });

    describe("With overwriteUnreadable over an unreadable config and a recorded valve in no room", () => {
      it("the next tick releases it", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A] },
          seed: { config: "unreadable", ledger: [record(A), record(B, "external")] },
        });
        rig.say(A, "a-1");
        rig.say(B, "b-1");
        const plan = await rig.rt.apply(raw(), { ...APPLY, overwriteUnreadable: true });
        expect(plan.writes.map((w) => w.valveId)).toContain(B);
        expect(rig.rt.snapshot().memberships).toEqual({ [A]: "managed", [B]: "releasing" });
        const file = readJson(path.join(rig.dataDir, "config.json")) as {
          data: { releasing: Record<string, unknown> };
        };
        expect(Object.keys(file.data.releasing)).toEqual([B]);
      });
    });

    describe("With an out-of-date expectedRevision", () => {
      it("rejects with ChangeRefused revision_conflict and nothing is saved", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), revision: 3 } });
        const error = await rejectionOf(rig.rt.apply(raw(), { ...APPLY, expectedRevision: 2 }));
        expect(codeOf(error)).toBe("revision_conflict");
        expect(rig.stores.calls).toEqual([]);
      });
    });

    describe("With a store save that rejects", () => {
      it("the rejection reaches the caller", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        rig.stores.fail.config = 1;
        expect(codeOf(await rejectionOf(rig.rt.apply(raw(), APPLY)))).toBe("io_failed");
      });

      it("one tick still ran before it did, and the listeners received its snapshot", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        await rig.advance(5000);
        rig.stores.fail.config = 1;
        const before = rig.snapshots.length;
        let ticksAtRejection = -1;
        await rig.rt.apply(raw(), APPLY).catch(() => {
          ticksAtRejection = rig.snapshots.length - before;
        });
        expect(ticksAtRejection).toBe(1);
        expect(rig.snapshots.at(-1)?.tickedAt).toBe(T + 5000);
        expect(rig.snapshots.at(-1)?.problems.map((p) => p.kind)).not.toContain(
          "store_write_failed",
        );
      });
    });

    describe("With a config that has no timezone, and no Home Assistant link configured", () => {
      it("rejects with ChangeRefused timezone_missing and nothing is saved", async () => {
        const rig = await bootFresh({ ha: null });
        rig.say(A, "a-1");
        const error = await rejectionOf(rig.rt.apply(raw({ timezone: null }), APPLY));
        expect(codeOf(error)).toBe("timezone_missing");
        expect(rig.stores.calls).toEqual([]);
      });
    });

    describe("With a config changing the source", () => {
      it("watches the new source", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ seed: outdoorSeed(), ha });
        expect(ha.outdoorWatches().at(-1)?.entityId).toBe("weather.home");
        await rig.rt.apply(outdoorSeed("ha:sensor.outside").config, APPLY);
        expect(ha.outdoorWatches().at(-1)).toEqual({
          entityId: "sensor.outside",
          windowMs: 24 * HOUR,
        });
      });
    });

    describe("With a config adding a tracker", () => {
      it("watches it", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ seed: managedSeed([A]), ha });
        await rig.rt.apply(houseSeed({ keepHome: true }).config, APPLY);
        expect(ha.presenceWatches().at(-1)).toEqual({
          trackers: ["person.igor", "person.yulia"],
          keepHome: ["input_boolean.sitter"],
          zones: ["zone.home"],
          nearZones: [],
        });
      });
    });

    describe("With a config adding a near-home zone", () => {
      it("watches it, apart from the home zones", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ seed: managedSeed([A]), ha });
        await rig.rt.apply(houseSeed({ nearZones: ["ha:zone.near_home"] }).config, APPLY);
        expect(ha.presenceWatches().at(-1)).toMatchObject({
          zones: ["zone.home"],
          nearZones: ["zone.near_home"],
        });
      });
    });

    describe("With a config naming a calendar, then none", () => {
      it("watches it in the house's zone, then none", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ seed: managedSeed([A]), ha });
        expect(ha.calendarWatches().at(-1)?.entityId).toBeUndefined();
        const seed = houseSeed({ vacation: { end: "date", calendar: CALENDAR_REF } });
        await rig.rt.apply(seed.config, APPLY);
        expect(ha.calendarWatches().at(-1)).toEqual({
          entityId: "calendar.family",
          timeZone: ZONE,
          readTo: undefined,
        });
        await rig.rt.apply(houseSeed().config, APPLY);
        expect(ha.calendarWatches().at(-1)?.entityId).toBeUndefined();
      });
    });

    describe("With a config naming two networks' outputs", () => {
      it("watches every output entity", async () => {
        const ha = createStubHaLink();
        haSensor(ha, LIVING_SENSOR, 21, T);
        const rig = await boot({ seed: managedSeed([A]), ha });
        await rig.rt.apply(heatSeed({ armed: false, b: true }).config, APPLY);
        expect(ha.heatOutputWatches().at(-1)).toEqual(new Set([HEAT_OUTPUT, HEAT_OUTPUT_B]));
      });
    });
  });

  describe("apply (schedules)", () => {
    describe("With a renamed schedule", () => {
      it("the next state sent has the new revision, name and document", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const before = rig.rt.snapshot().revision;
        const renamed = week().map((schedule) => ({ ...schedule, name: "Winter days" }));
        await rig.rt.apply({ ...raw(), schedules: renamed }, APPLY);
        const sent = rig.snapshots.at(-1);
        if (sent === undefined) throw new Error("no snapshot");
        const state = stateView(sent);
        expect(state.revision).toBe(before + 1);
        expect(state.schedules).toEqual([
          { id: "main", name: "Winter days", document: renamed[0] },
        ]);
      });
    });
  });

  describe("snapshot (schedules and presets)", () => {
    describe("With an unreadable config", () => {
      const unreadable = async () => {
        const rig = await boot({ seed: { config: "unreadable" }, house: DEFAULT_HOUSE });
        const snapshot = rig.rt.snapshot();
        expect(snapshot.configState).toBe("unreadable");
        return snapshot;
      };

      it("has no schedule", async () => {
        expect((await unreadable()).schedules).toEqual([]);
      });

      it("has no default schedule", async () => {
        expect((await unreadable()).defaultScheduleId).toBeUndefined();
      });

      it("has no presets for the house", async () => {
        expect((await unreadable()).presets).toBeUndefined();
      });

      it("has no presets for a room", async () => {
        const { rooms } = await unreadable();
        expect(rooms.map(({ roomId, presets }) => [roomId, presets])).toEqual([
          ["living", undefined],
        ]);
      });
    });

    describe("With house Comfort 20 and a room with its own Comfort 21", () => {
      const own = async () => {
        const config: RawConfig = { ...raw(), rooms: { living: { presets: { comfort: 21 } } } };
        const rig = await boot({ seed: { config }, house: DEFAULT_HOUSE });
        return rig.rt.snapshot();
      };

      it("has the default schedule", async () => {
        expect((await own()).defaultScheduleId).toBe("main");
      });

      it("has the house's presets", async () => {
        expect((await own()).presets).toEqual({ comfort: 20, eco: 17, frost: 7, boost: 23 });
      });

      it("has no preset targets for a room without a managed valve", async () => {
        const [living] = (await own()).rooms;
        expect(living?.presetTargets).toBeUndefined();
      });

      it("has the room's own presets over the house's", async () => {
        const [living] = (await own()).rooms;
        expect(living?.presets).toEqual({ comfort: 21, eco: 17, frost: 7, boost: 23 });
      });
    });
  });

  describe("snapshot (preset targets)", () => {
    describe("With Frost 4 and Boost 35 and a managed valve that goes from 5 to 30", () => {
      it("holds them to that range and leaves the presets as configured", async () => {
        const seed = managedSeed([A]);
        const presets = { comfort: 20, eco: 17, frost: 4, boost: 35 };
        const config: RawConfig = { ...raw(), presets };
        const rig = await boot({
          seed: { ...seed, config },
          devices: [trvzb(A, "TRV-ZBT")],
          house: DEFAULT_HOUSE,
        });
        const [living] = rig.rt.snapshot().rooms;
        expect(living?.presets).toEqual(presets);
        expect(living?.presetTargets).toEqual({ comfort: 20, eco: 17, frost: 5, boost: 30 });
        await rig.rt.roomCommand(
          "living",
          { kind: "set_preset", preset: "boost", end: undefined },
          API,
        );
        const change = rig.rt.snapshot().rooms[0]?.status?.thermostat;
        expect(change?.kind === "override" ? change.target : undefined).toBe(30);
      });
    });
  });

  describe("snapshot (preset targets of a room with two valves)", () => {
    const targets = async (managed: readonly string[], devices: readonly DeviceInfo[]) => {
      const presets = { comfort: 20, eco: 17, frost: 4, boost: 35 };
      const rig = await boot({
        seed: { ...managedSeed(managed), config: { ...raw(), presets } },
        devices,
        house: { living: [A, B] },
      });
      return rig.rt.snapshot().rooms[0]?.presetTargets;
    };
    const both = [trvzb(A), trvzb(B, "TRV-ZBT")];

    it("holds them to the range that both have", async () => {
      expect(await targets([A, B], both)).toMatchObject({ frost: 5, boost: 30 });
    });

    it("leaves out one that is not managed, and one that is not there", async () => {
      expect(await targets([A], both)).toMatchObject({ frost: 4, boost: 35 });
      expect(await targets([A, B], [trvzb(A)])).toMatchObject({ frost: 4, boost: 35 });
    });
  });

  describe("preview", () => {
    describe("With a valid first config", () => {
      it("returns the plan apply would return", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        const previewed = await rig.rt.preview(raw(), APPLY);
        const applied = await rig.rt.apply(raw(), APPLY);
        expect({ ...previewed, effects: [] }).toEqual({ ...applied, effects: [] });
        expect(applied.effects.length).toBeGreaterThan(0);
      });

      it("no file is written, snapshot is unchanged and no listener is called", async () => {
        const rig = await bootFresh();
        rig.say(A, "a-1");
        const { readdirSync } = await import("node:fs");
        const files = readdirSync(rig.dataDir);
        const config = readFileSync(path.join(rig.dataDir, "config.json"), "utf8");
        const before = rig.rt.snapshot();
        const heard = rig.snapshots.length;
        await rig.rt.preview(raw(), APPLY);
        expect(rig.stores.calls).toEqual([]);
        expect(readdirSync(rig.dataDir)).toEqual(files);
        expect(readFileSync(path.join(rig.dataDir, "config.json"), "utf8")).toBe(config);
        expect(rig.rt.snapshot()).toEqual(before);
        expect(rig.snapshots.length).toBe(heard);
      });

      it("the transport received one read for the joining valve", async () => {
        const rig = await boot();
        rig.say(A, "a-1");
        await rig.rt.preview(raw(), APPLY);
        expect(rig.z2m.sent()).toEqual([
          { kind: "read", deviceId: A, payload: TRVZB_BINDING.encodeRefresh(false) },
        ]);
      });
    });

    describe("With apply called 30 s after that preview", () => {
      it("the apply sends no second direct ask", async () => {
        const rig = await bootFresh();
        rig.say(A, "a-1");
        await rig.rt.preview(raw(), APPLY);
        await rig.advance(30 * 1000);
        await rig.rt.apply(raw(), APPLY);
        expect(rig.stores.sendsAtCall[0]).toBe(1);
      });
    });

    describe("With a new valve that has sent no message", () => {
      it("returns a plan listing it pending with valve_not_observed, and one read is sent", async () => {
        const rig = await boot();
        const plan = await rig.rt.preview(raw(), APPLY);
        expect(plan.pending.map((p) => [p.valveId, p.reason])).toEqual([[A, "valve_not_observed"]]);
        expect(rig.z2m.sent().map((s) => [s.kind, s.deviceId])).toEqual([["read", A]]);
      });
    });
    describe("With a valve pending with valve_not_observed", () => {
      it("the valve is asked to report", async () => {
        // B waits in a room the change does not touch; the change only edits the schedule.
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A, B] },
          seed: { config: raw(), ledger: [record(A)] },
        });
        await rig.advance(DIRECT_ASK_SPACING_MS);
        const before = sends(rig, B).filter((s) => s.kind === "read").length;
        const plan = await rig.rt.preview(raw({ temperature: 21 }), APPLY);
        expect(plan.pending.map((p) => [p.valveId, p.reason])).toEqual([[B, "valve_not_observed"]]);
        expect(sends(rig, B).filter((s) => s.kind === "read")).toHaveLength(before + 1);
      });
    });

    describe("With a pending valve whose direct ask its limit refuses", () => {
      it("the refusal is logged below warn level", async () => {
        const rig = await boot();
        await rig.rt.preview(raw(), APPLY);
        await rig.rt.preview(raw(), APPLY);
        expect(rig.logged.filter((line) => line.level !== "info")).toEqual([]);
        expect(rig.logged).toContainEqual({
          level: "info",
          message: "a direct ask was not sent",
          data: { valveId: A, error: expect.stringContaining("ask_limited") as unknown },
        });
      });
    });
  });

  describe("exportConfig", () => {
    describe("With a stored config at revision 3 and one valve releasing", () => {
      const seed: Seed = {
        config: raw(),
        revision: 3,
        releasing: { [B]: T - HOUR },
        ledger: [record(A), record(B)],
      };

      it("returns revision 3 and configToRaw of the config", async () => {
        const rig = await boot({ seed });
        expect(rig.rt.exportConfig()).toEqual({
          revision: 3,
          config: configToRaw(validateConfig(raw())),
        });
      });

      it("the result holds no releasing key", async () => {
        const rig = await boot({ seed });
        expect(JSON.stringify(rig.rt.exportConfig())).not.toContain("releasing");
      });
    });

    describe("With no config", () => {
      it("returns revision 0 and the raw form of EMPTY_CONFIG", async () => {
        const rig = await boot();
        expect(rig.rt.exportConfig()).toEqual({ revision: 0, config: configToRaw(EMPTY_CONFIG) });
      });
    });

    describe("With an unreadable config", () => {
      it("throws HeatmasterError config_unreadable", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        let thrown: unknown;
        try {
          rig.rt.exportConfig();
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(HeatmasterError);
        expect(codeOf(thrown)).toBe("config_unreadable");
      });
    });

    describe("Always", () => {
      it("returns a document without a version key", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        expect(rig.rt.exportConfig().config).not.toHaveProperty("version");
      });
    });
  });

  describe("resync", () => {
    const seed: Seed = {
      config: raw({ rooms: [{ valves: [A] }, { id: "kitchen", valves: [B] }] }),
      ledger: [record(A), record(B)],
    };

    describe("With a room id", () => {
      it("every group of that room's valves is marked and other rooms' valves are untouched", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed });
        await inSync(rig, [A, B]);
        await rig.rt.resync("living");
        expect(Object.keys(rig.marks(A)).sort()).toEqual(TRVZB_GROUPS);
        expect(rig.marks(B)).toEqual({});
      });

      it("a tick is requested", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed });
        await rig.advance(5000);
        await rig.rt.resync("living");
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000 + EVENT_DEBOUNCE_MS);
      });
    });

    describe("With no room id", () => {
      it("every group of every valve in memberships is marked", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed });
        await inSync(rig, [A, B]);
        await rig.rt.resync(undefined);
        for (const id of [A, B]) {
          expect(Object.keys(rig.marks(id)).sort()).toEqual(TRVZB_GROUPS);
        }
      });
    });

    describe("With an unknown room id", () => {
      it("rejects with HeatmasterError room_unknown", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed });
        const error = await rejectionOf(rig.rt.resync("attic"));
        expect(error).toBeInstanceOf(HeatmasterError);
        expect(codeOf(error)).toBe("room_unknown");
        expect((error as HeatmasterError).data).toEqual({ roomId: "attic" });
      });
    });
  });

  describe("refreshValve", () => {
    const held: Seed = { config: raw({ rooms: [], hold: true }) };

    describe("With a followed TRVZB that is in no room, while hold is on", () => {
      it("the transport receives one read holding binding.encodeRefresh(false)", async () => {
        const rig = await boot({ seed: held });
        await rig.rt.refreshValve(A);
        expect(rig.z2m.sent()).toEqual([
          { kind: "read", deviceId: A, payload: TRVZB_BINDING.encodeRefresh(false) },
        ]);
      });
    });

    describe("With a direct ask 1 s before the tick that would refresh the same valve", () => {
      const silent: Seed = {
        config: raw({ rooms: [{ valves: [A] }], hold: true }),
        ledger: [record(A)],
      };
      const reads = (rig: Rig): number => sends(rig, A).filter((s) => s.kind === "read").length;

      async function askedBeforeTick(): Promise<Rig> {
        const rig = await boot({ seed: silent });
        await rig.advance(119 * 1000);
        await rig.rt.refreshValve(A);
        return rig;
      }

      it("the tick sends no refresh to that valve before SPACING_MS has passed", async () => {
        const rig = await askedBeforeTick();
        const before = reads(rig);
        await rig.advance(1000);
        expect(rig.clock.nowMs()).toBe(T + 120 * 1000);
        expect(reads(rig)).toBe(before);
      });

      it("a refresh follows at the next tick, and not before the tick at 150 s", async () => {
        const rig = await askedBeforeTick();
        await rig.advance(1000);
        const before = reads(rig);
        await rig.advance(TICK_INTERVAL_MS - 1000);
        expect(reads(rig)).toBe(before);
        await rig.advance(1000);
        expect(reads(rig)).toBe(before + 1);
      });

      it("a tick that runs while the ask's read is still awaited sends nothing to that valve", async () => {
        const rig = await boot({ seed: silent });
        await rig.advance(119 * 1000);
        const release = rig.z2m.holdSends(A);
        const before = rig.z2m.attempts().length;
        const asking = rig.rt.refreshValve(A);
        await vi.waitFor(() => {
          expect(rig.z2m.attempts().length).toBe(before + 1);
        });
        rig.clock.advance(1000);
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        expect(rig.z2m.attempts().length).toBe(before + 1);
        release();
        await asking;
        await rig.rt.settled();
      });
    });

    describe("Called twice within 60 s", () => {
      it("one read is sent", async () => {
        const rig = await boot({ seed: held });
        await rig.rt.refreshValve(A);
        await rig.advance(59 * 1000);
        await rejectionOf(rig.rt.refreshValve(A));
        expect(rig.z2m.sent()).toHaveLength(1);
      });

      it("the second call rejects with HeatmasterError ask_limited naming the valve", async () => {
        const rig = await boot({ seed: held });
        await rig.rt.refreshValve(A);
        await rig.advance(59 * 1000);
        const error = await rejectionOf(rig.rt.refreshValve(A));
        expect(error).toBeInstanceOf(HeatmasterError);
        expect(codeOf(error)).toBe("ask_limited");
        expect((error as HeatmasterError).data).toEqual({ valveId: A });
      });
    });

    describe("Called again 61 s after the first", () => {
      it("a second read is sent", async () => {
        const rig = await boot({ seed: held });
        await rig.rt.refreshValve(A);
        await rig.advance(DIRECT_ASK_SPACING_MS + 1000);
        await rig.rt.refreshValve(A);
        expect(rig.z2m.sent()).toHaveLength(2);
      });
    });

    describe("Called every 61 s", () => {
      it("the seventh call within the hour rejects with HeatmasterError ask_limited and sends nothing", async () => {
        const rig = await boot({ seed: held });
        for (let i = 0; i < 6; i += 1) {
          if (i > 0) await rig.advance(61 * 1000);
          await rig.rt.refreshValve(A);
        }
        await rig.advance(61 * 1000);
        expect(codeOf(await rejectionOf(rig.rt.refreshValve(A)))).toBe("ask_limited");
        expect(rig.z2m.sent()).toHaveLength(6);
      });
    });

    describe("With an id no transport lists", () => {
      it("rejects with HeatmasterError valve_unknown", async () => {
        const rig = await boot();
        expect(codeOf(await rejectionOf(rig.rt.refreshValve("z2m:0xffff")))).toBe("valve_unknown");
      });
    });

    describe("With a device that has no profile", () => {
      it("rejects with HeatmasterError valve_unsupported", async () => {
        const rig = await boot({ devices: [trvzb(A), sensorDevice(S)] });
        expect(codeOf(await rejectionOf(rig.rt.refreshValve(S)))).toBe("valve_unsupported");
      });
    });

    describe("With a valve whose friendly name holds + or #", () => {
      it("rejects with HeatmasterError valve_unsupported and nothing is sent", async () => {
        const rig = await boot({ devices: [{ ...trvzb(A), name: "hall/valve+1" }] });
        expect(codeOf(await rejectionOf(rig.rt.refreshValve(A)))).toBe("valve_unsupported");
        expect(rig.z2m.attempts()).toEqual([]);
      });
    });

    describe("With the transport's link down, or the transport faulty", () => {
      it("rejects with HeatmasterError transport_unusable and nothing is sent", async () => {
        const rig = await boot();
        rig.z2m.setLink(false);
        const down = await rejectionOf(rig.rt.refreshValve(A));
        rig.z2m.setLink(true);
        rig.z2m.setFault("last_seen_disabled");
        const faulty = await rejectionOf(rig.rt.refreshValve(A));
        expect(codeOf(down)).toBe("transport_unusable");
        expect(codeOf(faulty)).toBe("transport_unusable");
        expect((faulty as HeatmasterError).data).toEqual({ valveId: A });
        expect(rig.z2m.sent()).toEqual([]);
      });
    });

    describe("With a binding that returns nothing to read", () => {
      it("resolves and nothing is sent", async () => {
        bindingOverrides.set("TRVZB-NOREAD", NO_READ);
        const rig = await boot({ devices: [trvzb(A, "TRVZB-NOREAD")] });
        await expect(rig.rt.refreshValve(A)).resolves.toBeUndefined();
        expect(rig.z2m.attempts()).toEqual([]);
      });
    });

    describe("With a transport read that rejects", () => {
      it("the rejection reaches the caller", async () => {
        const rig = await boot();
        rig.z2m.failNext(1, "mqtt_timeout");
        expect(codeOf(await rejectionOf(rig.rt.refreshValve(A)))).toBe("mqtt_timeout");
      });
    });
  });

  describe("restoreValve / forgetValve", () => {
    // Without a schedule nothing is released, so a recorded valve in no room stays an orphan.
    const orphan: Seed = { config: raw({ rooms: [], schedules: false }), ledger: [record(A)] };

    describe("For an orphan", () => {
      it("the core function's effects are executed and one tick runs", async () => {
        const rig = await boot({ seed: orphan });
        await rig.advance(5000);
        await rig.rt.restoreValve(A);
        expect(rig.stores.calls).toEqual(["config.save"]);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000);
        await rig.rt.forgetValve(A);
        expect(rig.stores.calls).toEqual([
          "config.save",
          "ledger.save",
          "copy.write",
          "config.save",
        ]);
      });

      it("the listeners receive a snapshot with the valve's new membership", async () => {
        const rig = await boot({ seed: orphan });
        expect(rig.snapshots.at(-1)?.memberships[A]).toBe("orphan");
        await rig.rt.restoreValve(A);
        expect(rig.snapshots.at(-1)?.memberships[A]).toBe("releasing");
        await rig.rt.forgetValve(A);
        expect(rig.snapshots.at(-1)?.memberships[A]).toBeUndefined();
      });
    });

    describe("For a managed valve that Home Assistant and Zigbee2MQTT no longer have", () => {
      // A and B were in living; A's device is gone from Home Assistant and from Zigbee2MQTT.
      const strandedRig = (): Promise<Rig> =>
        boot({ seed: managedSeed([A, B]), devices: [trvzb(B)], house: { living: [B] } });

      it("the snapshot lists it as stranded, still managed", async () => {
        const rig = await strandedRig();
        expect(rig.rt.snapshot().memberships[A]).toBe("managed");
        expect(rig.rt.snapshot().stranded).toEqual([A]);
      });

      it("forgetValve drops its record and it leaves the room", async () => {
        const rig = await strandedRig();
        await rig.rt.forgetValve(A);
        await rig.rt.settled();
        expect(rig.stores.calls.slice(0, 2)).toEqual(["ledger.save", "copy.write"]);
        const snapshot = rig.rt.snapshot();
        expect(snapshot.memberships[A]).toBeUndefined();
        expect(snapshot.stranded).toEqual([]);
        expect(snapshot.rooms.find((room) => room.roomId === "living")?.valveIds).toEqual([B]);
      });

      it("forgetValve of the listed valve beside it is refused with valve_managed", async () => {
        const rig = await strandedRig();
        expect(codeOf(await rejectionOf(rig.rt.forgetValve(B)))).toBe("valve_managed");
      });
    });

    describe("With a recorded notInHa valve and the broker down at start", () => {
      it("the valve is not in stranded; Forget not offered", async () => {
        const rig = await boot({ seed: managedSeed([A, B]), house: { living: [B] }, start: false });
        rig.z2m.setHasDeviceList(false);
        rig.z2m.setFault("mqtt_unavailable");
        rig.z2m.setLink(false);
        await rig.rt.start();
        await rig.rt.settled();
        expect(rig.rt.snapshot().stranded).toEqual([]);
        expect(codeOf(await rejectionOf(rig.rt.forgetValve(A)))).toBe("valve_managed");
      });
    });

    describe("With a recorded notInHa valve before bridge/devices arrived", () => {
      it("the valve is not in stranded", async () => {
        const rig = await boot({ seed: managedSeed([A, B]), house: { living: [B] }, start: false });
        rig.z2m.setHasDeviceList(false);
        await rig.rt.start();
        await rig.rt.settled();
        expect(rig.rt.snapshot().stranded).toEqual([]);
      });
    });

    describe("After bridge/devices arrives without the valve", () => {
      it("the valve is in stranded", async () => {
        const rig = await boot({ seed: managedSeed([A, B]), house: { living: [B] }, start: false });
        rig.z2m.setHasDeviceList(false);
        await rig.rt.start();
        await rig.rt.settled();
        rig.z2m.setDevices([trvzb(B)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().stranded).toEqual([A]);
      });
    });

    describe("With a recorded notInHa valve its transport lists but Heatmaster cannot follow", () => {
      it("the valve is not in stranded and forgetValve is refused with valve_managed", async () => {
        const unfollowable = { ...trvzb(A), name: "living/valve+1" };
        const rig = await boot({
          seed: managedSeed([A, B]),
          devices: [unfollowable, trvzb(B)],
          house: { living: [B] },
        });
        expect(rig.rt.snapshot().stranded).toEqual([]);
        expect(codeOf(await rejectionOf(rig.rt.forgetValve(A)))).toBe("valve_managed");
      });
    });

    describe("When the core refuses", () => {
      it("the ChangeRefused reaches the caller and nothing is saved", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const error = await rejectionOf(rig.rt.restoreValve(A));
        expect(error).toBeInstanceOf(ChangeRefused);
        expect(codeOf(error)).toBe("valve_not_orphan");
        expect(codeOf(await rejectionOf(rig.rt.forgetValve(A)))).toBe("valve_managed");
        expect(rig.stores.calls).toEqual([]);
      });
    });

    describe("Called while a tick is executing effects", () => {
      it("it starts after the tick has finished", async () => {
        // No schedule: A stays an orphan, and B is releasing, so the ticks write to it.
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          seed: {
            config: raw({ rooms: [], schedules: false }),
            releasing: { [B]: T - MINUTE },
            ledger: [record(A), record(B, "external")],
          },
        });
        rig.say(B, "b-1");
        await rig.advance(90 * 1000);
        const release = rig.z2m.holdSends(B);
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.deviceId === B);
        const restored = rig.rt.restoreValve(A);
        await new Promise((resolve) => setImmediate(resolve));
        expect(rig.stores.calls).toEqual([]);
        release();
        await restored;
        expect(rig.stores.calls).toEqual(["config.save"]);
      });
    });
  });

  describe("importOriginals", () => {
    describe("With an unreadable ledger and a good copy", () => {
      it("snapshot has ledgerReadable true and one tick has run", async () => {
        const rig = await boot({ seed: { ledger: "unreadable", copy: [record(A)] } });
        expect(rig.rt.snapshot().ledgerReadable).toBe(false);
        await rig.advance(5000);
        const before = rig.snapshots.length;
        await rig.rt.importOriginals(false);
        expect(rig.rt.snapshot().ledgerReadable).toBe(true);
        expect(rig.snapshots.length - before).toBe(1);
        expect(rig.rt.snapshot().tickedAt).toBe(T + 5000);
      });
    });

    describe("With no readable copy", () => {
      it("rejects with HeatmasterError no_originals_copy and snapshot still has ledgerReadable false", async () => {
        const rig = await boot({ seed: { ledger: "unreadable" } });
        const error = await rejectionOf(rig.rt.importOriginals(false));
        expect(error).toBeInstanceOf(HeatmasterError);
        expect(codeOf(error)).toBe("no_originals_copy");
        expect(rig.rt.snapshot().ledgerReadable).toBe(false);
      });
    });

    describe("After an import", () => {
      it("snapshot's originalsCopyRecords is the number the store reports", async () => {
        const rig = await boot({ seed: { ledger: "unreadable", copy: [record(A), record(B)] } });
        await rig.rt.importOriginals(false);
        expect(rig.rt.snapshot().originalsCopyRecords).toBe(2);
      });
    });
  });

  describe("acceptOriginals", () => {
    /** B is in the room with A and has reported without its sensor source. */
    async function unreadable(): Promise<Rig> {
      const rig = await boot({
        devices: [trvzb(A), trvzb(B)],
        house: { living: [A, B] },
        seed: { config: raw(), ledger: [record(A)] },
      });
      rig.say(B, "b-1", {
        system_mode: "auto",
        occupied_heating_setpoint: 17,
        frost_protection_temperature: 7,
        open_window: "OFF",
        last_seen: "b-1",
      });
      await rig.advance(EVENT_DEBOUNCE_MS);
      return rig;
    }

    describe("For a valve pending with originals_unreadable", () => {
      it("its record is saved with null originals and it is managed at the next tick", async () => {
        const rig = await unreadable();
        expect(rig.rt.snapshot().pending).toEqual([
          {
            valveId: B,
            roomId: "living",
            reason: "originals_unreadable",
            unreadable: ["sensor_source"],
          },
        ]);
        await rig.rt.acceptOriginals(B);
        const ledger = readJson(path.join(rig.dataDir, "ledger.json")) as {
          data: { records: Record<string, { originals: Record<string, unknown> }> };
        };
        expect(ledger.data.records[B]?.originals).toEqual({
          sensor_source: null,
          frost_protection: 7,
          system_mode: "auto",
          setpoint: 17,
          open_window: "off",
        });
        expect(rig.stores.calls.slice(-2)).toEqual(["ledger.save", "copy.write"]);
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
        expect(rig.rt.snapshot().pending).toEqual([]);
      });
    });

    describe("For any other valve", () => {
      it("rejects with valve_not_pending", async () => {
        const rig = await unreadable();
        for (const valveId of [A, C]) {
          const error = await rejectionOf(rig.rt.acceptOriginals(valveId));
          expect(error).toBeInstanceOf(ChangeRefused);
          expect(codeOf(error)).toBe("valve_not_pending");
        }
        expect(rig.stores.calls).not.toContain("ledger.save");
      });
    });
  });

  describe("setHold", () => {
    describe("With hold off and on true", () => {
      it("the stored config has hold on, the revision is one higher and nothing else in the config changed", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const before = rig.rt.exportConfig();
        await rig.rt.setHold(true);
        const after = rig.rt.exportConfig();
        expect(after.revision).toBe(before.revision + 1);
        expect(after.config).toEqual({
          ...before.config,
          settings: { ...(before.config.settings as object), hold_writes: true },
        });
        const file = readJson(path.join(rig.dataDir, "config.json"));
        expect(file).toMatchObject({
          data: { revision: 2, config: { settings: { hold_writes: true } } },
        });
      });

      it("the next tick publishes nothing", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        await rig.rt.setHold(true);
        await rig.advance(5 * MINUTE);
        expect(sends(rig, A).filter((s) => s.kind === "publish")).toEqual([]);
      });
    });

    describe("With the value hold already has", () => {
      it("nothing is saved and the revision is unchanged", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.setHold(false);
        expect(rig.stores.calls).toEqual([]);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("With a config whose room sensor no longer exists in Home Assistant, and on true", () => {
      it("hold is saved", async () => {
        const rig = await boot({ seed: managedSeed([A], ["ha:sensor.gone"]) });
        await rig.rt.setHold(true);
        expect(rig.stores.calls).toEqual(["config.save"]);
        expect(rig.rt.snapshot().held).toBe(true);
      });
    });

    describe("With a config store save that rejects, and on true", () => {
      async function failedHold(): Promise<Rig & { error: unknown }> {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        rig.stores.fail.config = 1;
        const error = await rejectionOf(rig.rt.setHold(true));
        return Object.assign(rig, { error });
      }

      it("the rejection reaches the caller", async () => {
        const rig = await failedHold();
        expect(codeOf(rig.error)).toBe("io_failed");
      });

      it("the next ticks publish nothing: writes count as held although the file says otherwise", async () => {
        const rig = await failedHold();
        await rig.advance(5 * MINUTE);
        expect(sends(rig, A).filter((s) => s.kind === "publish")).toEqual([]);
        const file = readJson(path.join(rig.dataDir, "config.json"));
        expect(file).toMatchObject({ data: { config: { settings: { hold_writes: false } } } });
      });

      it("snapshot's held is true", async () => {
        const rig = await failedHold();
        expect(rig.rt.snapshot().held).toBe(true);
      });

      it('snapshot\'s problems hold store_write_failed with data.store "config"', async () => {
        const rig = await failedHold();
        expect(rig.rt.snapshot().problems).toContainEqual(
          expect.objectContaining({ kind: "store_write_failed", data: { store: "config" } }),
        );
      });

      it.each([
        ["saved after all", true],
        ["ended", false],
      ])("that problem ends when the hold is %s", async (_, on) => {
        const rig = await failedHold();
        await rig.advance(5 * MINUTE);
        expect(problemKinds(rig.rt.snapshot())).toContain("store_write_failed");
        await rig.rt.setHold(on);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });
    });

    // A ledger record: not a fresh install, so no config is saved at the start.
    const noConfig: Seed = { ledger: [record(A)] };

    describe("With no config and on true", () => {
      it("resolves and nothing is saved", async () => {
        const rig = await boot({ seed: noConfig });
        await expect(rig.rt.setHold(true)).resolves.toBeUndefined();
        expect(rig.stores.calls).toEqual([]);
      });
    });

    describe("With no config and on false", () => {
      it("rejects with HeatmasterError config_missing", async () => {
        const rig = await boot({ seed: noConfig });
        expect(codeOf(await rejectionOf(rig.rt.setHold(false)))).toBe("config_missing");
      });
    });

    describe("With an unreadable config", () => {
      it("rejects with HeatmasterError config_unreadable", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        expect(codeOf(await rejectionOf(rig.rt.setHold(true)))).toBe("config_unreadable");
      });
    });
  });

  describe("snapshot", () => {
    describe("Before the first tick", () => {
      it("rooms come from the stored config with status undefined; problems is empty; tickedAt is undefined", async () => {
        let open: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          open = resolve;
        });
        const rig = await boot({ seed: managedSeed([A]), start: false, gate });
        const started = rig.rt.start();
        await vi.waitFor(() => {
          expect(rig.rt.snapshot().rooms).toHaveLength(1);
        });
        const snapshot = rig.rt.snapshot();
        expect(snapshot.rooms[0]).toMatchObject({
          roomId: "living",
          valveIds: [A],
          status: undefined,
        });
        expect(snapshot.problems).toEqual([]);
        expect(snapshot.tickedAt).toBeUndefined();
        open();
        await started;
      });
    });

    describe("With membership {office: [v1], hall: [v2]} and entries for office and attic", () => {
      async function office(): Promise<Rig> {
        const house: House = { office: [A], hall: [B] };
        return boot({
          devices: [trvzb(A), trvzb(B)],
          house,
          seed: {
            config: raw({ rooms: [{ id: "office" }, { id: "attic" }] }),
            membership: house,
            ledger: [record(A), record(B)],
          },
        });
      }

      it("rooms lists office and hall as managed, each with its area's name", async () => {
        const rig = await office();
        expect(
          rig.rt.snapshot().rooms.map((room) => [room.roomId, room.name, room.managed]),
        ).toEqual([
          ["hall", "Area hall", true],
          ["office", "Area office", true],
        ]);
      });

      it("unusedEntries lists attic", async () => {
        const rig = await office();
        expect(rig.rt.snapshot().unusedEntries).toEqual(["attic"]);
      });
    });

    describe("With a config that has no schedule", () => {
      it("rooms are listed with managed false", async () => {
        const rig = await boot({
          seed: { config: raw({ schedules: false }), ledger: [record(A)] },
        });
        expect(rig.rt.snapshot().rooms.map((room) => [room.roomId, room.managed])).toEqual([
          ["living", false],
        ]);
      });
    });

    describe("With a room entry childLock always", () => {
      it("gives the room childLockSetting always", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.roomChoice("living", { kind: "child_lock", policy: "always" });
        expect(rig.rt.snapshot().rooms.map((room) => room.childLockSetting)).toEqual(["always"]);
      });
    });

    describe("With settings.childLock when_away", () => {
      it("gives childLock when_away", async () => {
        const config = raw();
        const document = {
          ...config,
          settings: { ...config.settings, child_lock: "when_away" },
        } as RawConfig;
        housesOf.set(document, DEFAULT_HOUSE);
        const rig = await boot({ seed: { config: document, ledger: [record(A)] } });
        expect(rig.rt.snapshot().childLock).toBe("when_away");
      });
    });

    describe("With an unreadable config", () => {
      it("gives childLock undefined", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        expect(rig.rt.snapshot().configState).toBe("unreadable");
        expect(rig.rt.snapshot().childLock).toBeUndefined();
      });
      it("gives no seasons and modes, and no names of what they set", async () => {
        const ha = createStubHaLink();
        ha.setEntityName("zone.home", "Home");
        const rig = await boot({ seed: { config: "unreadable" }, ha });
        expect(rig.rt.snapshot().seasonsAndModes).toBeUndefined();
        expect(rig.rt.snapshot().settingNames).toEqual({});
      });
    });

    describe("With seasons and house modes that name entities and zones", () => {
      it("gives their settings, and the names Home Assistant has for them", async () => {
        const near = "ha:zone.near_home";
        const base = houseSeed({
          keepHome: true,
          nearZones: [near],
          vacation: { end: "date", calendar: CALENDAR_REF },
        });
        const { settings } = outdoorSeed().config as RawConfig;
        const document = base.config as RawConfig;
        const config = {
          ...document,
          settings: { ...document.settings, seasons: settings?.seasons },
        };
        housesOf.set(config as RawConfig, DEFAULT_HOUSE);
        const ha = createStubHaLink();
        for (const [entity, name] of [
          ["weather.home", "Forecast"],
          ["person.igor", "Igor"],
          ["input_boolean.sitter", "Sitter"],
          ["zone.home", "Home"],
          ["zone.near_home", "Near Home"],
          ["calendar.family", "Family"],
          ["person.other", "Other"],
        ] as const) {
          ha.setEntityName(entity, name);
        }
        const rig = await boot({ seed: { ...base, config: config as RawConfig }, ha });
        const snapshot = rig.rt.snapshot();
        const written = rig.rt.exportConfig().config.settings as Record<string, unknown>;
        expect(snapshot.seasonsAndModes).toEqual({
          seasons: written.seasons,
          season_off: written.season_off,
          house_modes: written.house_modes,
        });
        // Yulia's tracker has no name in Home Assistant, and nobody set `person.other`.
        expect(snapshot.settingNames).toEqual({
          [OUTDOOR_SOURCE]: "Forecast",
          [IGOR_REF]: "Igor",
          [SITTER_REF]: "Sitter",
          "ha:zone.home": "Home",
          [near]: "Near Home",
          [CALENDAR_REF]: "Family",
        });
      });
    });

    describe("With a valve whose device has no area", () => {
      it("unassigned lists it with reason no_area", async () => {
        const house = haSnapshot({ living: [A] });
        const snapshot: HaSnapshot = {
          ...house,
          valveAreas: new Map([...house.valveAreas, [B, null]]),
        };
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A]), snapshot });
        expect(rig.rt.snapshot().unassigned).toEqual([
          expect.objectContaining({ valveId: B, reason: "no_area" }),
        ]);
      });
    });

    describe("With a listed TRVZB in no room and a listed sensor", () => {
      it("devices holds both; the TRVZB has supported true and no membership; the sensor has supported false", async () => {
        const rig = await boot({ devices: [trvzb(A), sensorDevice(S)] });
        const devices = rig.rt.snapshot().devices;
        expect(devices.map((d) => d.deviceId).sort()).toEqual([A, S].sort());
        expect(devices.find((d) => d.deviceId === A)).toMatchObject({
          supported: true,
          membership: undefined,
        });
        expect(devices.find((d) => d.deviceId === S)?.supported).toBe(false);
      });
    });

    describe("With a followed TRVZB in no room that has sent no message", () => {
      it('unassigned lists it with observed false, liveness "unknown" and no values', async () => {
        const rig = await boot();
        expect(rig.rt.snapshot().unassigned).toEqual([
          {
            valveId: A,
            name: "valve 0xa1",
            observed: false,
            liveness: "unknown",
            heardAt: undefined,
            values: {},
          },
        ]);
      });
    });

    describe("With that valve having sent a message", () => {
      it("unassigned lists it with observed true and its values in the describeValue form", async () => {
        const rig = await boot();
        rig.say(
          A,
          "a-1",
          trvzbMessage("a-1", "remote_temperature", {
            weekly_schedule_monday: "00:00/16 07:00/20 07:00/20 07:00/20 07:00/20 07:00/20",
          }),
        );
        const entry = rig.rt.snapshot().unassigned[0];
        expect(entry?.observed).toBe(true);
        expect(entry?.values).toEqual({
          sensor_source: "external",
          frost_protection: 7,
          system_mode: "auto",
          setpoint: 17,
          open_window: "off",
          day_mon: ["00:00/16", "07:00/20", "07:00/20", "07:00/20", "07:00/20", "07:00/20"],
        });
      });
    });

    describe("With a managed valve, a recorded valve in no room and a releasing valve", () => {
      it("the valve in no room is released at once, so unassigned lists none of the three", async () => {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B), trvzb(C)],
          seed: {
            config: raw({ rooms: [{ valves: [A] }] }),
            releasing: { [C]: T - MINUTE },
            ledger: [record(A), record(B), record(C)],
          },
        });
        expect(rig.rt.snapshot().memberships[B]).toBe("releasing");
        expect(rig.rt.snapshot().unassigned.map((u) => u.valveId)).toEqual([]);
      });
    });

    describe("With an orphan valve and a releasing valve, under a config with no schedule", () => {
      it("unassigned lists the orphan and not the releasing valve", async () => {
        const rig = await boot({
          devices: [trvzb(B), trvzb(C)],
          seed: {
            config: raw({ rooms: [], schedules: false }),
            releasing: { [C]: T - MINUTE },
            ledger: [record(B), record(C)],
          },
        });
        expect(rig.rt.snapshot().unassigned.map((u) => u.valveId)).toEqual([B]);
      });
    });

    describe("With a readable copy of the originals that holds two records", () => {
      it("originalsCopyRecords is 2", async () => {
        const rig = await boot({ seed: { copy: [record(A), record(B)] } });
        expect(rig.rt.snapshot().originalsCopyRecords).toBe(2);
      });
    });

    describe("Always", () => {
      it("the snapshot survives JSON.stringify and JSON.parse unchanged", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({
          ha,
          devices: [trvzb(A), trvzb(B), sensorDevice(S)],
          seed: managedSeed([A], [ROOM_SENSOR]),
        });
        await hear(rig, [A]);
        await rig.advance(1000);
        const snapshot = rig.rt.snapshot();
        expect(snapshot.rooms[0]?.status).toBeDefined();
        expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
      });
    });

    describe("With a room calling for heat", () => {
      it("gives its status the heat request with networks as a plain record", async () => {
        const rig = await heatRig({ celsius: 15 });
        const request = roomStatus(rig, "living")?.heatRequest;
        expect(request).toMatchObject({
          calling: true,
          reason: "below_target",
          networks: { a: "below_target" },
        });
        expect(JSON.parse(JSON.stringify(request)) as unknown).toEqual(request);
      });
    });
  });

  describe("diagnostics", () => {
    describe("With one room configured", () => {
      const KEYS = [
        "revision",
        "configState",
        "config",
        "ledger",
        "memberships",
        "devices",
        "sensors",
        "memory",
        "house",
        "houseMode",
        "rooms",
        "unusedEntries",
        "problems",
        "preview",
        "links",
        "transports",
        "ha",
        "timeZone",
        "notices",
      ];

      async function diagnosed(): Promise<Readonly<Record<string, unknown>>> {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living", 19.6, T);
        const rig = await boot({ ha, seed: managedSeed([A], [ROOM_SENSOR]) });
        await hear(rig, [A]);
        return rig.rt.diagnostics();
      }

      it("returns every listed key", async () => {
        expect(Object.keys(await diagnosed()).sort()).toEqual([...KEYS].sort());
      });

      it("the result can be serialised to JSON", async () => {
        const result = await diagnosed();
        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
      });

      it("the result holds neither the MQTT password nor the Home Assistant token", async () => {
        // The runtime is never given either; the check guards against a later change.
        const text = JSON.stringify(await diagnosed());
        expect(text).not.toMatch(/"(password|token|access_token)"/i);
      });
    });

    describe("With trackers, a verdict and a planned range", () => {
      it("redacts the tracker ids, the home list, emptySince and the range", async () => {
        const ha = createStubHaLink();
        // The sitter's switch is configured but absent: a tracker_missing problem names it.
        ha.setPresence(presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - HOUR));
        const rig = await boot({ seed: houseSeed({ keepHome: true }), ha });
        await rig.rt.vacationCommand({ from: T + HOUR, until: T + 3 * 24 * HOUR });
        const empty = rig.rt.diagnostics();
        ha.setPresence(presenceOf({ [IGOR_REF]: "home", [YULIA_REF]: "not_home" }, T));
        ha.emit({ kind: "changed" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        const occupied = rig.rt.diagnostics();

        for (const result of [empty, occupied]) {
          expect(JSON.stringify(result)).not.toMatch(/igor|yulia|sitter/);
        }
        const presence = (
          (empty.config as { config: { settings: Record<string, unknown> } }).config.settings
            .house_modes as { presence: Record<string, unknown> }
        ).presence;
        expect(presence).toMatchObject({
          trackers: ["ha:person.<redacted>", "ha:person.<redacted>"],
          keep_home: ["ha:input_boolean.<redacted>"],
        });
        expect(empty.problems).toContainEqual(
          expect.objectContaining({
            kind: "tracker_missing",
            subject: { kind: "sensor", id: "ha:input_boolean.<redacted>" },
          }),
        );
        expect(empty.houseMode).toMatchObject({
          emptySince: "<redacted>",
          planned: "<redacted>",
          verdict: {
            occupied: false,
            home: [],
            latestChangeAt: "<redacted>",
            lastLeftAt: "<redacted>",
          },
        });
        expect(occupied.houseMode).toMatchObject({
          mode: "home",
          planned: "<redacted>",
          verdict: { occupied: true, home: ["ha:person.<redacted>"] },
        });
      });
    });

    describe("With somebody back after a short absence while a range runs", () => {
      it("does not tell when", async () => {
        const ha = createStubHaLink();
        const show = (igor: string, at: number): void => {
          ha.setPresence(presenceOf({ [IGOR_REF]: igor, [YULIA_REF]: "not_home" }, at));
        };
        show("not_home", T);
        const rig = await boot({ seed: houseSeed({ vacation: { end: "either" } }), ha });
        await rig.rt.vacationCommand({ from: T, until: T + 7 * 24 * HOUR });
        await rig.advance(5 * MINUTE);
        show("home", rig.clock.nowMs());
        ha.emit({ kind: "changed" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        const { returned_at } = savedHouse(rig);
        expect(returned_at).toBeGreaterThanOrEqual(T + 5 * MINUTE);
        expect(JSON.stringify(rig.rt.diagnostics().houseMode)).not.toContain(String(returned_at));
      });
    });

    describe("With an event taken from the calendar", () => {
      it("redacts it in the house status", async () => {
        const calendar = "ha:calendar.family";
        const event = { title: "Vacation of Igor", from: T + HOUR, until: T + 24 * HOUR };
        const memo = {
          ref: calendar,
          match: "Vacation",
          event,
          startedAt: undefined,
          missedAt: undefined,
          next: undefined,
          arrivedAt: undefined,
          dismissed: [],
        };
        const house = { ...EMPTY_THERMOSTAT_STATE.house, calendar: memo };
        const seed = houseSeed({ vacation: { end: "date", calendar } });
        const rig = await boot({
          seed: { ...seed, state: { ...EMPTY_THERMOSTAT_STATE, house } },
          ha: createStubHaLink(),
        });
        const { houseMode } = rig.rt.diagnostics();
        expect(houseMode).toMatchObject({ calendar: "<redacted>", calendarRead: "unread" });
        expect(JSON.stringify(houseMode)).not.toContain(event.title);
      });
    });

    describe("With an arrival that waits for the end delay, or a pause after somebody came near", () => {
      it("redacts when it ends", async () => {
        const near = "ha:zone.near_home";
        const ha = createStubHaLink();
        const show = (igor: string): void => {
          const presence = presenceOf({ [IGOR_REF]: igor, [YULIA_REF]: "not_home" }, T - HOUR);
          const zoneNames = new Map([...presence.zoneNames, [near, "Near Home"]]);
          ha.setPresence({ ...presence, zoneNames });
        };
        const seen = async (igor: string): Promise<unknown> => {
          show("not_home");
          const away = { delay_min: 0, end_delay_min: 15 };
          const rig = await boot({ seed: houseSeed({ nearZones: [near], away }), ha });
          show(igor);
          ha.emit({ kind: "changed" });
          await rig.advance(EVENT_DEBOUNCE_MS);
          return rig.rt.diagnostics().houseMode;
        };
        expect(await seen("home")).toMatchObject({ mode: "away", awayEndsAt: "<redacted>" });
        expect(await seen("Near Home")).toMatchObject({
          reason: "near_home",
          pausedUntil: "<redacted>",
        });
      });
    });

    describe("With a house that stays warm after a Vacation that ended on its date", () => {
      it("redacts until when", async () => {
        const ha = createStubHaLink();
        const gone = { [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" };
        ha.setPresence(presenceOf(gone, T - 40 * HOUR));
        const house = {
          ...EMPTY_THERMOSTAT_STATE.house,
          mode: "vacation" as const,
          reason: "planned" as const,
          emptySince: T - 40 * HOUR,
          planned: { from: T - 40 * HOUR, until: T - HOUR },
        };
        const state = { ...EMPTY_THERMOSTAT_STATE, house };
        const rig = await boot({ seed: { ...houseSeed(), state }, ha });
        expect(rig.rt.snapshot().houseMode).toMatchObject({
          mode: "home",
          warmUntil: T + 3 * HOUR,
        });
        const { houseMode } = rig.rt.diagnostics();
        expect(houseMode).toMatchObject({ mode: "home", warmUntil: "<redacted>" });
        expect(JSON.stringify(rig.rt.diagnostics())).not.toContain(String(T + 3 * HOUR));
      });
    });

    describe("With an event taken, one dismissed, an arrival waiting and a pause", () => {
      it("holds no title, no dates of an event, and none of the instants of an absence", async () => {
        const DAY_MS = 24 * HOUR;
        const event = { title: "Vacation Igor", from: T - 22 * HOUR, until: T + 3 * DAY_MS };
        const ignored = { title: "Vacation Yulia", from: T - 23 * HOUR, until: T + 4 * DAY_MS };
        const next = { title: "Vacation Rome", from: T + 2 * DAY_MS, until: T + 5 * DAY_MS };
        // Every instant of its own, so that one found tells what leaked.
        const house = {
          ...EMPTY_THERMOSTAT_STATE.house,
          mode: "vacation" as const,
          reason: "planned" as const,
          since: T - 19 * HOUR,
          emptySince: T - 20 * HOUR,
          goneSince: T - 21 * HOUR,
          calendar: {
            ref: CALENDAR_REF,
            match: "Vacation",
            event,
            startedAt: T - 18 * HOUR,
            missedAt: undefined,
            next,
            arrivedAt: T - 90 * HOUR,
            dismissed: [ignored],
          },
        };
        const near = "ha:zone.near_home";
        const instants = [
          ...[event, ignored, next].flatMap(({ from, until }) => [from, until]),
          ...[house.since, house.emptySince, house.goneSince],
          ...[house.calendar.startedAt, house.calendar.arrivedAt],
        ];
        const derived: number[] = [];
        /** The diagnostics after Igor went to `place`, from a Vacation (or Away) that ran. */
        const seen = async (
          place: string,
          saved: typeof EMPTY_THERMOSTAT_STATE.house,
          events: readonly CalendarEvent[] = [event, ignored, next],
        ): Promise<Readonly<Record<string, unknown>>> => {
          const ha = createStubHaLink();
          const show = (igor: string, at: number): void => {
            const presence = presenceOf({ [IGOR_REF]: igor, [YULIA_REF]: "not_home" }, at);
            const zoneNames = new Map([...presence.zoneNames, [near, "Near Home"]]);
            ha.setPresence({ ...presence, zoneNames });
          };
          show("not_home", T - 20 * HOUR);
          ha.setCalendar(calendarOf(events, T));
          const seed = houseSeed({
            nearZones: [near],
            away: { end_delay_min: 15 },
            vacation: { end: "either", calendar: CALENDAR_REF },
          });
          const rig = await boot({
            seed: { ...seed, state: { ...EMPTY_THERMOSTAT_STATE, house: saved } },
            ha,
          });
          await hear(rig, [A]);
          await rig.rt.roomCommand(
            "living",
            { kind: "set_preset", preset: "boost", end: undefined },
            API,
          );
          await rig.advance(MINUTE);
          // Not at a tick, when a valve may be written.
          const moved = rig.clock.nowMs() - 500;
          show(place, moved);
          instants.push(moved);
          ha.emit({ kind: "changed" });
          await rig.advance(EVENT_DEBOUNCE_MS);
          const shown = rig.rt.snapshot().houseMode;
          for (const at of [shown?.since, shown?.awayEndsAt, shown?.pausedUntil]) {
            if (at !== undefined) derived.push(at);
          }
          return rig.rt.diagnostics();
        };
        const away = { ...house, mode: "away" as const, reason: "presence" as const };
        const none = { ...house.calendar, event: undefined, next: undefined, startedAt: undefined };
        const results = [
          await seen("not_home", house),
          await seen("Near Home", house),
          await seen("home", { ...away, calendar: none }, [ignored]),
        ];
        expect(results.map(({ houseMode }) => houseMode)).toEqual([
          expect.objectContaining({ mode: "vacation", calendar: "<redacted>" }),
          expect.objectContaining({ reason: "near_home", pausedUntil: "<redacted>" }),
          expect.objectContaining({ mode: "away", awayEndsAt: "<redacted>" }),
        ]);
        for (const result of results) {
          const text = JSON.stringify(result);
          expect(text).not.toMatch(/Igor|Yulia|Rome/i);
          for (const at of instants) expect(text).not.toContain(String(at));
          // When a valve was written stays: that is what the diagnostics are for.
          const rest = JSON.stringify({ ...result, memory: undefined, devices: undefined });
          for (const at of derived) expect(rest).not.toContain(String(at));
        }
      });
    });

    describe("With a forced Vacation, with and without a pause over it", () => {
      it("does not tell when it was forced, but its mode, rule and whether somebody was home", async () => {
        const near = "ha:zone.near_home";
        const ha = createStubHaLink();
        const show = (igor: string, at: number): void => {
          const presence = presenceOf({ [IGOR_REF]: igor, [YULIA_REF]: "not_home" }, at);
          const zoneNames = new Map([...presence.zoneNames, [near, "Near Home"]]);
          ha.setPresence({ ...presence, zoneNames });
        };
        show("not_home", T - HOUR);
        const rig = await boot({ seed: houseSeed({ nearZones: [near] }), ha });
        await rig.advance(5 * MINUTE + 7);
        const at = rig.clock.nowMs();
        await rig.rt.houseModeCommand("vacation");
        expect(rig.rt.snapshot().houseMode?.forced?.at).toBe(at);
        const plain = rig.rt.diagnostics();
        await rig.advance(MINUTE);
        show("Near Home", rig.clock.nowMs());
        ha.emit({ kind: "changed" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        const paused = rig.rt.diagnostics();

        const forced = { mode: "vacation", rule: "change", occupied: false, at: "<redacted>" };
        expect(plain.houseMode).toMatchObject({ mode: "vacation", reason: "forced", forced });
        expect(paused.houseMode).toMatchObject({ mode: "home", reason: "near_home", forced });
        for (const result of [plain, paused]) {
          const rest = JSON.stringify({ ...result, memory: undefined, devices: undefined });
          expect(rest).not.toContain(String(at));
        }
      });
    });

    describe("With an absence ahead, or one that runs", () => {
      const DAY_MS = 24 * HOUR;
      /** The next schedule step after T, 10:00 in Amsterdam: tonight's midnight. */
      const TONIGHT = T + 14 * HOUR;

      type Told = Readonly<{
        mode: unknown;
        next: unknown;
        nextEnd: unknown;
        overrideEnd: unknown;
      }>;
      /**
       * What the diagnostics tell of the living room, with an override until the next change, while
       * somebody is home (or `away`: nobody for an hour) and `events` are in the calendar. After the
       * override was made, `range` is planned by hand, and the calendar has the `moved` events.
       */
      async function told(
        options: Readonly<{
          away?: boolean;
          events?: readonly CalendarEvent[];
          moved?: readonly CalendarEvent[];
          range?: Readonly<{ from: number; until: number }>;
        }>,
      ): Promise<Told> {
        const ha = createStubHaLink();
        const igor = options.away === true ? "not_home" : "home";
        ha.setPresence(presenceOf({ [IGOR_REF]: igor, [YULIA_REF]: "not_home" }, T - HOUR));
        ha.setCalendar(calendarOf(options.events ?? [], T));
        const seed = houseSeed({ vacation: { end: "date", calendar: CALENDAR_REF } });
        const rig = await boot({ seed, ha });
        await hear(rig, [A]);
        if (options.away === true) await rig.advance(HOUR);
        await rig.rt.roomCommand("living", setTarget(22), API);
        if (options.range !== undefined) await rig.rt.vacationCommand(options.range);
        if (options.moved !== undefined) {
          await rig.advance(MINUTE);
          ha.setCalendar(calendarOf(options.moved, rig.clock.nowMs()));
          ha.emit({ kind: "changed" });
          await rig.advance(EVENT_DEBOUNCE_MS);
          const { event, startedAt } = rig.rt.snapshot().houseMode?.calendar ?? {};
          expect(event).toEqual(options.moved[0]);
          expect(startedAt).toEqual(expect.any(Number));
        }
        const room = (rig.rt.diagnostics().rooms as Record<string, unknown>[])[0];
        const status = room?.status as Record<string, unknown>;
        return {
          mode: rig.rt.snapshot().houseMode?.mode,
          next: status.nextChangeAt,
          nextEnd: room?.nextChangeEndAt,
          overrideEnd: (status.thermostat as Record<string, unknown>).endsAt,
        };
      }

      it("tells tonight's schedule step with an event 10 days ahead", async () => {
        const event = { title: "Vacation", from: T + 10 * DAY_MS, until: T + 17 * DAY_MS };
        expect(await told({ events: [event] })).toMatchObject({ next: TONIGHT, nextEnd: TONIGHT });
      });

      it("tells the end of an override before the event", async () => {
        const event = { title: "Vacation", from: T + 10 * DAY_MS, until: T + 17 * DAY_MS };
        expect(await told({ events: [event] })).toMatchObject({ overrideEnd: TONIGHT });
      });

      it("hides the edge of the absence itself, and all after it", async () => {
        const range = { from: T + 5 * HOUR, until: T + 3 * DAY_MS };
        expect(await told({ range })).toMatchObject({ next: "<redacted>", nextEnd: "<redacted>" });
      });

      it("hides a step in the minute in which an absence begins", async () => {
        const event = { title: "Vacation", from: TONIGHT + 30_000, until: T + 3 * DAY_MS };
        expect(await told({ events: [event] })).toMatchObject({
          next: "<redacted>",
          nextEnd: "<redacted>",
        });
      });

      it("hides the end of an absence that runs", async () => {
        const event = { title: "Vacation", from: T - HOUR, until: T + 3 * DAY_MS };
        const range = { from: T, until: T + 2 * DAY_MS };
        for (const options of [{ away: true, events: [event] }, { range }]) {
          expect(await told(options)).toEqual({
            mode: "vacation",
            next: "<redacted>",
            nextEnd: "<redacted>",
            overrideEnd: "<redacted>",
          });
        }
      });

      it("hides the end of an absence that runs when its event was moved to later", async () => {
        const event = { title: "Vacation", from: T - HOUR, until: T + 3 * DAY_MS };
        const moved = { ...event, from: T + 2 * DAY_MS };
        expect(await told({ away: true, events: [event], moved: [moved] })).toMatchObject({
          mode: "vacation",
          next: "<redacted>",
        });
      });

      it("counts from the earlier of a range by hand and an event", async () => {
        const event = { title: "Vacation", from: T + 10 * DAY_MS, until: T + 17 * DAY_MS };
        const range = { from: T + 5 * HOUR, until: T + 3 * DAY_MS };
        expect(await told({ events: [event], range })).toMatchObject({
          next: "<redacted>",
          nextEnd: "<redacted>",
        });
      });

      it("hides the end of a pause, and what comes after the end of a wait", async () => {
        const near = "ha:zone.near_home";
        /** The house status and the living room's next change after Igor went to `place`. */
        const after = async (
          place: string,
          forced: boolean,
        ): Promise<Readonly<{ house: Snapshot["houseMode"]; at: unknown; shown: unknown }>> => {
          const ha = createStubHaLink();
          const show = (igor: string, at: number): void => {
            const presence = presenceOf({ [IGOR_REF]: igor, [YULIA_REF]: "not_home" }, at);
            const zoneNames = new Map([...presence.zoneNames, [near, "Near Home"]]);
            ha.setPresence({ ...presence, zoneNames });
          };
          show("not_home", T - HOUR);
          const away = { delay_min: 0, end_delay_min: 15 };
          const rig = await boot({ seed: houseSeed({ nearZones: [near], away }), ha });
          await hear(rig, [A]);
          if (forced) await rig.rt.houseModeCommand("vacation");
          await rig.advance(MINUTE);
          show(place, rig.clock.nowMs());
          ha.emit({ kind: "changed" });
          await rig.advance(EVENT_DEBOUNCE_MS);
          const { houseMode: house, rooms } = rig.rt.snapshot();
          const room = (rig.rt.diagnostics().rooms as Record<string, unknown>[])[0];
          const shown = (room?.status as Record<string, unknown>).nextChangeAt;
          return { house, at: rooms[0]?.status?.nextChangeAt, shown };
        };

        const paused = await after("Near Home", true);
        const end = paused.house?.pausedUntil ?? Number.NaN;
        // The pause ends on a whole minute for the room: this is its end, not a schedule step.
        expect(paused.at).toBe(Math.ceil(end / MINUTE) * MINUTE);
        expect(paused.shown).toBe("<redacted>");

        const waits = await after("home", false);
        expect(waits.house).toMatchObject({
          mode: "away",
          awayEndsAt: expect.any(Number) as number,
        });
        expect(waits.at).toEqual(expect.any(Number));
        expect(waits.shown).toBe("<redacted>");
      });

      it("hides the end of the event that takes the place of the one that runs", async () => {
        const event = { title: "Vacation", from: T - HOUR, until: T + DAY_MS };
        const next = { title: "Vacation", from: T + DAY_MS, until: T + 3 * DAY_MS };
        expect(await told({ away: true, events: [event, next] })).toMatchObject({
          mode: "vacation",
          next: "<redacted>",
          nextEnd: "<redacted>",
        });
      });
    });

    describe("With an absence in the saved state that the last good tick did not see", () => {
      /** The end of an override made now, as the diagnostics and as the snapshot tell it. */
      const ends = (rig: Rig): Readonly<{ shown: unknown; real: unknown }> => ({
        shown: (rig.rt.diagnostics().rooms as Record<string, unknown>[])[0]?.nextChangeEndAt,
        real: rig.rt.snapshot().rooms[0]?.nextChangeEndAt,
      });

      it("hides the start of a range whose tick failed", async () => {
        const ha = createStubHaLink();
        ha.setPresence(presenceOf({ [IGOR_REF]: "home", [YULIA_REF]: "home" }, T - HOUR));
        const rig = await boot({ seed: houseSeed(), ha });
        await hear(rig, [A]);
        const range = { from: T + 5 * HOUR, until: T + 72 * HOUR };
        tickFault.message = "broken";
        await rig.rt.vacationCommand(range).catch(() => undefined);
        expect(rig.rt.snapshot().houseMode?.planned).toBeUndefined();
        expect(ends(rig)).toEqual({ shown: "<redacted>", real: range.from });
      });

      it("hides the end of an event when no tick could save its state", async () => {
        const ha = createStubHaLink();
        ha.setPresence(
          presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - 3 * HOUR),
        );
        const event = { title: "Vacation", from: T - 2 * HOUR, until: T + 5 * HOUR };
        const house = {
          ...EMPTY_THERMOSTAT_STATE.house,
          mode: "vacation" as const,
          reason: "planned" as const,
          since: T - HOUR,
          emptySince: T - 3 * HOUR,
          calendar: {
            ref: CALENDAR_REF,
            match: "Vacation",
            event,
            startedAt: T - HOUR,
            missedAt: undefined,
            next: undefined,
            arrivedAt: undefined,
            dismissed: [],
          },
        };
        const seed = houseSeed({ vacation: { end: "date", calendar: CALENDAR_REF } });
        const state = { ...EMPTY_THERMOSTAT_STATE, house };
        const rig = await boot({ seed: { ...seed, state }, ha, start: false });
        holdState(rig, Number.POSITIVE_INFINITY);
        await rig.rt.start();
        expect(rig.rt.snapshot().houseMode).toBeUndefined();
        expect(ends(rig)).toEqual({ shown: "<redacted>", real: event.until });
      });

      it("hides the end of a pause when no tick could save its state", async () => {
        const ha = createStubHaLink();
        ha.setPresence(
          presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - 72 * HOUR),
        );
        const house = {
          ...EMPTY_THERMOSTAT_STATE.house,
          mode: "home" as const,
          reason: "near_home" as const,
          since: T - MINUTE,
          emptySince: T - 72 * HOUR,
          paused: { at: T - MINUTE, mode: "vacation" as const, reason: "after_away" as const },
        };
        const state = { ...EMPTY_THERMOSTAT_STATE, house };
        const rig = await boot({ seed: { ...houseSeed(), state }, ha, start: false });
        holdState(rig, Number.POSITIVE_INFINITY);
        await rig.rt.start();
        expect(rig.rt.snapshot().houseMode).toBeUndefined();
        expect(ends(rig)).toEqual({ shown: "<redacted>", real: T + 29 * MINUTE });
      });
    });

    describe("With a calendar and a match text in the config", () => {
      it("redacts both", async () => {
        const ha = createStubHaLink();
        ha.setCalendar(calendarOf([], undefined, "missing"));
        const vacation = {
          end: "date" as const,
          calendar: CALENDAR_REF,
          calendar_match: "Grandma's",
        };
        const rig = await boot({ seed: houseSeed({ vacation }), ha });
        const result = rig.rt.diagnostics();
        expect(result.config).toMatchObject({
          config: {
            settings: {
              house_modes: {
                vacation: { calendar: "ha:calendar.<redacted>", calendar_match: "<redacted>" },
              },
            },
          },
        });
        expect(result.problems).toContainEqual(
          expect.objectContaining({
            kind: "vacation_calendar_missing",
            subject: { kind: "sensor", id: "ha:calendar.<redacted>" },
          }),
        );
        expect(JSON.stringify(result)).not.toMatch(/calendar\.family|Grandma/);
      });

      it("redacts the calendar in a problem that outlives its setting", async () => {
        const ha = createStubHaLink();
        ha.setCalendar(calendarOf([], undefined, "missing"));
        const seed = houseSeed({ vacation: { end: "date", calendar: CALENDAR_REF } });
        const rig = await boot({ seed, ha });
        // The tick after the apply fails, so the problems are those of the tick before.
        tickFault.message = "broken";
        await rig.rt.apply(houseSeed().config, APPLY).catch(() => undefined);
        const result = rig.rt.diagnostics();
        expect(result.problems).toContainEqual(
          expect.objectContaining({ kind: "vacation_calendar_missing" }),
        );
        expect(JSON.stringify(result)).not.toContain("calendar.family");
      });
    });

    describe("With a calendar that gives no reading", () => {
      it("redacts its name in the problem", async () => {
        const ha = createStubHaLink();
        ha.setCalendar({ ...calendarOf([], undefined, "unavailable"), unreadSince: T - HOUR });
        const seed = houseSeed({ vacation: { end: "date", calendar: CALENDAR_REF } });
        const rig = await boot({ seed, ha });
        // As above, so that the config no longer names the calendar.
        tickFault.message = "broken";
        await rig.rt.apply(houseSeed().config, APPLY).catch(() => undefined);
        const result = rig.rt.diagnostics();
        expect(result.problems).toContainEqual(
          expect.objectContaining({
            kind: "vacation_calendar_unread",
            subject: { kind: "sensor", id: "ha:calendar.<redacted>" },
          }),
        );
        expect(JSON.stringify(result)).not.toContain("calendar.family");
      });
    });

    describe("With the trackers taken out of the config and the verdict still of the tick before", () => {
      it("redacts them in the verdict, and the keep-home entities", async () => {
        const ha = createStubHaLink();
        ha.setPresence(presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - HOUR));
        const rig = await boot({ seed: houseSeed({ keepHome: true }), ha });
        // A tick whose state is not taken keeps the verdict of the tick before.
        holdState(rig, Number.POSITIVE_INFINITY);
        await rig.rt.apply(managedSeed([A]).config, APPLY);
        const result = rig.rt.diagnostics();
        expect(result.houseMode).toMatchObject({
          verdict: {
            trackers: [
              { ref: "ha:person.<redacted>", status: "away" },
              { ref: "ha:person.<redacted>", status: "away" },
            ],
            keepHome: [{ ref: "ha:input_boolean.<redacted>" }],
          },
        });
        expect(JSON.stringify(result)).not.toMatch(/igor|yulia|sitter/);
      });
    });
  });

  describe("notices", () => {
    const ID = "heatmaster_problem_test";

    /** Managed A, booted; the tick after the boot also returns `effects`. */
    async function noticed(
      effects: readonly Effect[],
      ha: StubHaLink | null = createStubHaLink(),
    ): Promise<Rig> {
      const rig = await boot({ ha, seed: managedSeed([A]) });
      tickExtras.push([...effects]);
      await rig.advance(TICK_INTERVAL_MS);
      return rig;
    }

    /** The outcomes the latest tick was given. */
    function outcomes(): World["noticeOutcomes"] | undefined {
      return tickWorlds.at(-1)?.noticeOutcomes;
    }

    describe("With noticeShow", () => {
      it("calls notify with the notice id and the problem's title and message", async () => {
        const ha = createStubHaLink();
        const rig = await noticed([{ kind: "noticeShow", id: ID, problem: SILENT_A }], ha);
        const text = noticeText(SILENT_A, rig.rt.snapshot());
        expect(ha.notices()).toContainEqual({
          service: "create",
          id: ID,
          title: text.title,
          message: text.message,
        });
      });

      it("passes an ok outcome in the next World", async () => {
        const rig = await noticed([{ kind: "noticeShow", id: ID, problem: SILENT_A }]);
        await rig.advance(TICK_INTERVAL_MS);
        expect(outcomes()).toEqual([
          { id: ID, channel: "show", ok: true, at: T + TICK_INTERVAL_MS },
        ]);
      });

      it("passes it in that World only", async () => {
        const rig = await noticed([{ kind: "noticeShow", id: ID, problem: SILENT_A }]);
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(outcomes()).toEqual([]);
      });
    });

    describe("With noticeShow and no Home Assistant link", () => {
      it("passes a failed outcome", async () => {
        const rig = await noticed([{ kind: "noticeShow", id: ID, problem: SILENT_A }], null);
        await rig.advance(TICK_INTERVAL_MS);
        expect(outcomes()).toEqual([
          { id: ID, channel: "show", ok: false, at: T + TICK_INTERVAL_MS },
        ]);
      });
    });

    describe("With noticePush", () => {
      it("pushes the title and message to each service, tagged with the notice id", async () => {
        const ha = createStubHaLink();
        const rig = await noticed(
          [{ kind: "noticePush", id: ID, problem: SILENT_A, services: ["notify.a", "notify.b"] }],
          ha,
        );
        const { title, message } = noticeText(SILENT_A, rig.rt.snapshot());
        expect(ha.pushes()).toEqual([
          { call: "push", service: "notify.a", tag: ID, title, message },
          { call: "push", service: "notify.b", tag: ID, title, message },
        ]);
      });

      it("passes one ok outcome in the next World", async () => {
        const rig = await noticed([
          { kind: "noticePush", id: ID, problem: SILENT_A, services: ["notify.a", "notify.b"] },
        ]);
        await rig.advance(TICK_INTERVAL_MS);
        expect(outcomes()).toEqual([
          { id: ID, channel: "push", ok: true, at: T + TICK_INTERVAL_MS },
        ]);
      });
    });

    describe("With noticePush and a rejected call", () => {
      const push: Effect = {
        kind: "noticePush",
        id: ID,
        problem: SILENT_A,
        services: ["notify.phone"],
      };

      it("logs one warn and passes a failed outcome", async () => {
        const ha = createStubHaLink();
        ha.failPushes("link_down");
        const rig = await boot({ ha, seed: managedSeed([A]) });
        tickExtras.push([push]);
        await rig.advance(TICK_INTERVAL_MS);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.logged.filter((l) => l.level === "warn" && l.data?.id === ID)).toHaveLength(1);
        expect(outcomes()).toEqual([
          { id: ID, channel: "push", ok: false, at: T + TICK_INTERVAL_MS },
        ]);
      });

      it("logs no further warn for the same failure again", async () => {
        const ha = createStubHaLink();
        ha.failPushes("link_down");
        const rig = await boot({ ha, seed: managedSeed([A]) });
        tickExtras.push([push], [push]);
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(ha.pushes()).toHaveLength(2);
        expect(rig.logged.filter((l) => l.level === "warn" && l.data?.id === ID)).toHaveLength(1);
      });
    });

    describe("With noticeDismiss and noticeClearPush", () => {
      it("calls dismiss, and clearPush for each service", async () => {
        const ha = createStubHaLink();
        await noticed(
          [
            { kind: "noticeDismiss", id: ID },
            { kind: "noticeClearPush", id: ID, services: ["notify.a", "notify.b"] },
          ],
          ha,
        );
        expect(ha.notices()).toEqual([{ service: "dismiss", id: ID }]);
        expect(ha.pushes()).toEqual([
          { call: "clear", service: "notify.a", tag: ID },
          { call: "clear", service: "notify.b", tag: ID },
        ]);
      });

      it("passes no outcome", async () => {
        const rig = await noticed([
          { kind: "noticeDismiss", id: ID },
          { kind: "noticeClearPush", id: ID, services: ["notify.a"] },
        ]);
        await rig.advance(TICK_INTERVAL_MS);
        expect(outcomes()).toEqual([]);
      });
    });

    describe("With notify services known to Home Assistant", () => {
      it("passes them in the World", async () => {
        const ha = createStubHaLink();
        ha.setNotifyServices(new Set(["notify.phone"]));
        const rig = await boot({ ha, seed: managedSeed([A]) });
        await rig.advance(TICK_INTERVAL_MS);
        expect(tickWorlds.at(-1)?.notifyServices).toEqual(new Set(["notify.phone"]));
      });
    });

    const LINK = "heatmaster_problem_link_down_system_z2m";
    /** The start grace, then the delay, then a tick for the show. */
    const SHOWN_AFTER = NOTICE_START_GRACE_MS + 6 * MINUTE;
    const creates = (ha: StubHaLink, id: string): ReturnType<StubHaLink["notices"]> =>
      ha.notices().filter((n) => n.service === "create" && n.id === id);
    /** Managed A with pushes to notify.phone, which Home Assistant offers. */
    const pushSeed = (): Seed => ({
      config: raw({ notifications: { push: ["notify.phone"] } }),
      ledger: [record(A)],
    });
    const pushLink = (): StubHaLink => {
      const ha = createStubHaLink();
      ha.setNotifyServices(new Set(["notify.phone"]));
      return ha;
    };

    describe("With a problem that lasts longer than the delay", () => {
      it("shows it once", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: managedSeed([A]) });
        rig.z2m.setLink(false);
        await rig.advance(SHOWN_AFTER + 10 * MINUTE);
        expect(creates(ha, LINK)).toHaveLength(1);
      });
    });

    describe("With a shown notice whose next state is neither saved nor marked (T10-2)", () => {
      it("is not shown again", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: managedSeed([A]) });
        rig.z2m.setLink(false);
        for (let i = 0; i < 100 && creates(ha, LINK).length === 0; i += 1) {
          await rig.advance(TICK_INTERVAL_MS);
        }
        expect(creates(ha, LINK)).toHaveLength(1);
        // The tick that takes the show's outcome cannot save it.
        holdState(rig, 1);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.stores.fail.state).toBe(0);
        await rig.advance(15 * MINUTE);
        expect(creates(ha, LINK)).toHaveLength(1);
      });
    });

    describe("With the state file unreadable and ticks running (T10-3)", () => {
      const UNREADABLE = "heatmaster_problem_state_unreadable_system_heatmaster";

      it("shows state_unreadable once after the delay", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: { ...managedSeed([A]), state: "unreadable" } });
        await rig.advance(4 * MINUTE);
        expect(creates(ha, UNREADABLE)).toEqual([]);
        await rig.advance(10 * MINUTE);
        expect(creates(ha, UNREADABLE)).toHaveLength(1);
      });

      it("dismisses it once the state is readable again and the problem has gone", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: { ...managedSeed([A]), state: "unreadable" } });
        await rig.advance(NOTICE_START_GRACE_MS);
        expect(creates(ha, UNREADABLE)).toHaveLength(1);
        await rig.rt.resetThermostats();
        await rig.advance(TICK_INTERVAL_MS);
        expect(ha.notices()).toContainEqual({ service: "dismiss", id: UNREADABLE });
      });
    });

    describe("restart (Review Focus 2, T10-4)", () => {
      /** The Zigbee2MQTT link down long enough for its notice to be shown, pushed and saved. */
      async function notified(): Promise<Rig> {
        const ha = pushLink();
        const rig = await boot({ ha, seed: pushSeed() });
        rig.z2m.setLink(false);
        await rig.advance(SHOWN_AFTER);
        expect(creates(ha, LINK)).toHaveLength(1);
        expect(ha.pushes().filter((p) => p.call === "push" && p.tag === LINK)).toHaveLength(1);
        await rig.advance(TICK_INTERVAL_MS);
        expect(stateText(rig)).toContain("link_down:system:z2m");
        return rig;
      }

      describe("With a saved notice whose problem is present after the start", () => {
        it("calls notify no more", async () => {
          const first = await notified();
          const ha = pushLink();
          const rig = await boot({ after: first, ha, start: false });
          rig.z2m.setLink(false);
          await rig.rt.start();
          await rig.rt.settled();
          await rig.advance(20 * MINUTE);
          expect(ha.notices().filter((n) => n.id === LINK)).toEqual([]);
        });
      });

      describe("With Home Assistant loading after the first tick and the problem back then", () => {
        it("sends no second show or push and no dismiss", async () => {
          const first = await notified();
          const ha = pushLink();
          ha.setReady(false);
          // The problem is not seen yet at the first tick, as a frost floor before the sensors.
          const rig = await boot({ after: first, ha });
          await rig.advance(MINUTE);
          rig.z2m.setLink(false);
          ha.setReady(true);
          ha.emit({ kind: "link_up" });
          await rig.advance(20 * MINUTE);
          expect(ha.notices().filter((n) => n.id === LINK)).toEqual([]);
          expect(ha.pushes().filter((p) => p.tag === LINK)).toEqual([]);
        });
      });

      describe("With a saved notice whose problem was gone during the downtime", () => {
        it("dismisses it only after the start grace", async () => {
          const first = await notified();
          const ha = pushLink();
          const rig = await boot({ after: first, ha });
          await rig.advance(NOTICE_START_GRACE_MS - MINUTE);
          expect(ha.notices().filter((n) => n.id === LINK)).toEqual([]);
          await rig.advance(2 * MINUTE);
          expect(ha.notices()).toContainEqual({ service: "dismiss", id: LINK });
          expect(ha.pushes()).toContainEqual({ call: "clear", service: "notify.phone", tag: LINK });
        });
      });
    });

    describe("a Home Assistant link drop (I1, F2)", () => {
      const MISSING = "heatmaster_problem_heat_output_missing_entity_input_boolean_test_heat";
      const pushesOf = (ha: StubHaLink, call: "push" | "clear") =>
        ha.pushes().filter((p) => p.call === call && p.tag === MISSING);

      /** Armed network a's output unavailable long enough to be shown, pushed and saved. */
      async function notifiedOutput(): Promise<Rig & { stub: StubHaLink }> {
        const stub = pushLink();
        stub.setHeatOutput(HEAT_OUTPUT, "unavailable");
        haSensor(stub, LIVING_SENSOR, 21, T);
        const rig = await boot({ seed: heatSeed({ push: ["notify.phone"] }), ha: stub });
        await inSync(rig, [A]);
        await rig.advance(SHOWN_AFTER);
        expect(creates(stub, MISSING)).toHaveLength(1);
        expect(pushesOf(stub, "push")).toHaveLength(1);
        await rig.advance(TICK_INTERVAL_MS);
        return Object.assign(rig, { stub });
      }

      /** The link down for 30 min, its calls failing, `during` run, then back for 30 min. */
      async function dropped(
        rig: Rig & { stub: StubHaLink },
        during?: () => void,
      ): Promise<number> {
        // As the real link: loaded once, it stays ready while down.
        rig.stub.setReady(true);
        rig.stub.setState("down");
        rig.stub.failNotices("link_down");
        rig.stub.failPushes("link_down");
        rig.stub.emit({ kind: "link_down" });
        await rig.advance(30 * MINUTE);
        during?.();
        const back = rig.stub.notices().length;
        rig.stub.failNotices(undefined);
        rig.stub.failPushes(undefined);
        rig.stub.setState("up");
        rig.stub.emit({ kind: "link_up" });
        await rig.advance(30 * MINUTE);
        return back;
      }

      describe("With the fault still present when the link is back", () => {
        it("pushes no second time, shows the bell again once and dismisses nothing", async () => {
          const rig = await notifiedOutput();
          const back = await dropped(rig);
          expect(pushesOf(rig.stub, "push")).toHaveLength(1);
          expect(pushesOf(rig.stub, "clear")).toEqual([]);
          const after = rig.stub
            .notices()
            .slice(back)
            .filter((n) => n.id === MISSING);
          expect(after.map((n) => n.service)).toEqual(["create"]);
          expect(
            rig.stub.notices().filter((n) => n.id === MISSING && n.service === "dismiss"),
          ).toEqual([]);
        });
      });

      describe("With the fault cleared during the outage", () => {
        it("dismisses and clears the push once the link is back", async () => {
          const rig = await notifiedOutput();
          const back = await dropped(rig, () => {
            rig.stub.setHeatOutput(HEAT_OUTPUT, "off");
          });
          const after = rig.stub.notices().slice(back);
          expect(after).toContainEqual({ service: "dismiss", id: MISSING });
          expect(pushesOf(rig.stub, "clear")).toEqual([
            { call: "clear", service: "notify.phone", tag: MISSING },
          ]);
          expect(pushesOf(rig.stub, "push")).toHaveLength(1);
        });
      });
    });

    describe("a runtime problem (I2)", () => {
      const FAILED = "heatmaster_problem_store_write_failed_system_heatmaster_pacing";

      describe("With the pacing save failing for longer than the start grace and the delay", () => {
        it("shows store_write_failed, and dismisses it once a save works", async () => {
          const ha = createStubHaLink();
          const rig = await boot({ ha, seed: managedSeed([A]), start: false });
          rig.stores.fail.pacing = 1_000_000;
          await rig.rt.start();
          await rig.rt.settled();
          await rig.advance(SHOWN_AFTER);
          expect(creates(ha, FAILED)).toHaveLength(1);
          rig.stores.fail.pacing = 0;
          await rig.advance(2 * TICK_INTERVAL_MS);
          expect(ha.notices()).toContainEqual({ service: "dismiss", id: FAILED });
        });
      });
    });

    describe("With the state file unreadable and its notices failing to plan (T10)", () => {
      it("logs the failure, and the tick neither fails nor skips its listeners", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha, seed: { ...managedSeed([A]), state: "unreadable" } });
        // The tick's World reads the services first; the notices planned after it read them next.
        let calls = 0;
        const services = ha.notifyServices;
        Object.assign(ha, {
          notifyServices: () => {
            calls += 1;
            if (calls === 2) throw new Error("services broke");
            return services();
          },
        });
        const heard = rig.snapshots.length;
        await rig.advance(TICK_INTERVAL_MS);
        expect(calls).toBeGreaterThanOrEqual(2);
        expect(rig.logs).toContain("error the notices outside the core could not be planned");
        expect(rig.logs.some((line) => line.startsWith("error a tick failed"))).toBe(false);
        expect(rig.snapshots.length).toBeGreaterThan(heard);
      });
    });

    describe("a clock set forward after the start (F7)", () => {
      it("does not end the start grace: the World's startedAt counts on the monotonic clock", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.advance(TICK_INTERVAL_MS);
        rig.clock.jump(3 * HOUR);
        await rig.advance(TICK_INTERVAL_MS);
        const world = tickWorlds.at(-1);
        expect(world).toBeDefined();
        if (world === undefined) return;
        expect(world.now.epochMilliseconds - world.startedAt).toBeLessThan(NOTICE_START_GRACE_MS);
      });
    });

    describe("a failed tick (T3-2)", () => {
      const FAILED = "heatmaster_problem_tick_failed_system_heatmaster";

      /** Ticks failing from T + 30 s for `ms`. */
      async function failing(ha: StubHaLink, ms: number): Promise<Rig> {
        const rig = await boot({ ha, seed: managedSeed([A]) });
        tickFault.message = "tick broke";
        await rig.advance(ms);
        return rig;
      }

      describe("With ticks failing for less than the delay", () => {
        it("shows nothing", async () => {
          const ha = createStubHaLink();
          await failing(ha, 4 * MINUTE);
          expect(ha.notices()).toEqual([]);
        });
      });

      describe("With ticks failing for longer than the delay", () => {
        it("shows tick_failed once", async () => {
          const ha = createStubHaLink();
          await failing(ha, 10 * MINUTE);
          expect(ha.notices().filter((n) => n.service === "create")).toEqual([
            expect.objectContaining({ id: FAILED }),
          ]);
        });

        it("saves its notice state", async () => {
          const ha = createStubHaLink();
          const rig = await failing(ha, 10 * MINUTE);
          expect(stateText(rig)).toContain("tick_failed:system:heatmaster");
        });
      });

      describe("With a good tick after tick_failed was shown", () => {
        it("dismisses it", async () => {
          const ha = createStubHaLink();
          const rig = await failing(ha, 10 * MINUTE);
          tickFault.message = undefined;
          await rig.advance(TICK_INTERVAL_MS);
          expect(ha.notices()).toContainEqual({ service: "dismiss", id: FAILED });
        });
      });

      describe("With the state file unreadable", () => {
        it("still shows tick_failed once, keeping its notice state in memory", async () => {
          const ha = createStubHaLink();
          const rig = await boot({ ha, seed: { ...managedSeed([A]), state: "unreadable" } });
          tickFault.message = "tick broke";
          await rig.advance(15 * MINUTE);
          expect(
            ha.notices().filter((n) => n.service === "create" && n.id === FAILED),
          ).toHaveLength(1);
        });
      });
    });

    describe("diagnostics", () => {
      it("show the notice state with the push service names redacted", async () => {
        const ha = createStubHaLink();
        ha.setNotifyServices(new Set(["notify.mobile_app_phone"]));
        const rig = await boot({
          ha,
          seed: {
            config: raw({
              notifications: { push: ["notify.mobile_app_phone", "notify.mobile_app_gone"] },
            }),
            ledger: [record(A)],
          },
        });
        rig.z2m.setLink(false);
        await rig.advance(NOTICE_START_GRACE_MS + MINUTE);
        const result = rig.rt.diagnostics();
        expect(JSON.stringify(result)).not.toMatch(/mobile_app/);
        expect(result.notices).toMatchObject({ "link_down:system:z2m": { severity: "critical" } });
        expect(result.problems).toContainEqual(
          expect.objectContaining({
            kind: "notify_service_missing",
            subject: { kind: "entity", id: "notify.<redacted>" },
          }),
        );
      });
    });
  });

  describe("stop", () => {
    describe("Always", () => {
      it("no timer remains and nothing is sent afterwards", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.say(A, "a-1");
        await rig.rt.stop();
        expect(rig.clock.pending()).toBe(0);
        const sent = rig.z2m.attempts().length;
        rig.clock.advance(HOUR);
        await new Promise((resolve) => setImmediate(resolve));
        expect(rig.z2m.attempts().length).toBe(sent);
      });

      it("the transports and the Home Assistant link were stopped", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ ha });
        await rig.rt.stop();
        expect(rig.z2m.stopped()).toBe(true);
        expect(ha.stopped()).toBe(true);
      });
    });

    describe("With a tick executing effects", () => {
      it("stop resolves after the tick has finished", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.say(A, "a-1");
        await rig.advance(90 * 1000);
        const release = rig.z2m.holdSends();
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.kind === "read");
        let stopped = false;
        const stopping = rig.rt.stop().then(() => {
          stopped = true;
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(stopped).toBe(false);
        release();
        await stopping;
        expect(rig.z2m.sent().at(-1)?.kind).toBe("read");
      });
    });

    describe("With a transport event queued behind that tick's effects", () => {
      it("no tick runs and no timer remains after stop has resolved", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.say(A, "a-1");
        await rig.advance(90 * 1000);
        const release = rig.z2m.holdSends();
        await stepUntilAttempt(rig, TICK_INTERVAL_MS, (s) => s.kind === "read");
        rig.say(A, "a-2");
        const stopping = rig.rt.stop();
        release();
        await stopping;
        const tickedAt = rig.rt.snapshot().tickedAt;
        expect(rig.clock.pending()).toBe(0);
        rig.clock.advance(HOUR);
        await new Promise((resolve) => setImmediate(resolve));
        expect(rig.rt.snapshot().tickedAt).toBe(tickedAt);
      });
    });

    describe("After stop, or before start", () => {
      it("apply rejects with HeatmasterError not_started", async () => {
        const before = await boot({ start: false });
        expect(codeOf(await rejectionOf(before.rt.apply(raw(), APPLY)))).toBe("not_started");
        const after = await boot();
        await after.rt.stop();
        const error = await rejectionOf(after.rt.apply(raw(), APPLY));
        expect(error).toBeInstanceOf(HeatmasterError);
        expect(codeOf(error)).toBe("not_started");
        expect(() => after.rt.exportConfig()).toThrow(HeatmasterError);
      });
    });
  });

  describe("pacing.json", () => {
    const requests = (rig: Rig): number => sends(rig, A).length;
    const stampOf = (rig: Rig): number | undefined => {
      const file = readJson(path.join(rig.dataDir, "pacing.json")) as {
        valves: Record<string, { bucketFullAt: number }>;
      };
      return file.valves[A]?.bucketFullAt;
    };

    describe("On start with stamps saved by a previous run", () => {
      it("a valve whose bucket was empty is asked to report once, free, and gets nothing else until its token refills", async () => {
        const rig = await boot({
          seed: { ...managedSeed([A]), pacing: { [A]: T + BUCKET * REFILL_MS } },
        });
        await rig.advance(REFILL_MS - 2 * MINUTE);
        expect(sends(rig, A).map((s) => s.kind)).toEqual(["read"]);
        await rig.advance(3 * MINUTE);
        expect(requests(rig)).toBe(2);
      });
      it("the free ask is saved in pacing.json as freeAskAt, so a restart within 30 min makes none", async () => {
        const rig = await boot({
          seed: { ...managedSeed([A]), pacing: { [A]: T + BUCKET * REFILL_MS } },
        });
        const file = readJson(path.join(rig.dataDir, "pacing.json")) as {
          valves: Record<string, { freeAskAt?: number }>;
        };
        expect(file.valves[A]?.freeAskAt).toBe(T);
        const again = await boot({ after: rig });
        await again.advance(10 * MINUTE);
        expect(requests(again)).toBe(0);
      });
      it("with a free ask saved 10 min before the start, the valve's free ask waits until 30 min after that one", async () => {
        const rig = await boot({
          seed: { ...managedSeed([A]), pacing: { [A]: T + BUCKET * REFILL_MS } },
          start: false,
        });
        const file = path.join(rig.dataDir, "pacing.json");
        writeFileSync(
          file,
          JSON.stringify({
            valves: { [A]: { bucketFullAt: T + BUCKET * REFILL_MS, freeAskAt: T - 10 * MINUTE } },
          }),
        );
        await rig.rt.start();
        await rig.rt.settled();
        await rig.advance(REFILL_MS - 10 * MINUTE - TICK_INTERVAL_MS);
        expect(requests(rig)).toBe(0);
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(sends(rig, A).map((s) => s.kind)).toEqual(["read"]);
      });
    });

    describe("With an unreadable config and a free ask saved 5 min before the start", () => {
      it("the free ask stays in pacing.json, so a restart once the config is fixed makes none before 30 min", async () => {
        const rig = await boot({ seed: { config: "unreadable" }, start: false });
        writeFileSync(
          path.join(rig.dataDir, "pacing.json"),
          JSON.stringify({
            valves: { [A]: { bucketFullAt: T + BUCKET * REFILL_MS, freeAskAt: T - 5 * MINUTE } },
          }),
        );
        await rig.rt.start();
        await rig.rt.settled();
        await rig.advance(TICK_INTERVAL_MS);
        const file = readJson(path.join(rig.dataDir, "pacing.json")) as {
          valves: Record<string, { freeAskAt?: number }>;
        };
        expect(file.valves[A]?.freeAskAt).toBe(T - 5 * MINUTE);
      });
    });

    describe("Restart loop (start, ask until empty, stop, start again, repeat)", () => {
      it("total requests to one valve over 24 h of simulated time <= BUCKET + 24 h / REFILL_MS, plus one free ask per REFILL_MS", async () => {
        let rig = await boot({ seed: managedSeed([A]) });
        await rig.advance(14 * MINUTE);
        for (let run = 1; run < (24 * HOUR) / (15 * MINUTE); run++) {
          rig = await boot({ after: rig });
          await rig.advance(14 * MINUTE);
        }
        const total = rigs.reduce((sum, each) => sum + requests(each), 0);
        expect(total).toBeLessThanOrEqual(BUCKET + (2 * 24 * HOUR) / REFILL_MS);
        // Not vacuous: the valve did use its budget.
        expect(total).toBeGreaterThanOrEqual(BUCKET);
      }, 120_000);
    });

    describe("On a tick that charged a valve", () => {
      it("pacing.json is saved once, with the time the bucket is full again", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        // The start tick asked the valve to report: one token of a full bucket.
        expect(rig.stores.pacingSaves).toHaveLength(1);
        expect(stampOf(rig)).toBe(T + REFILL_MS);
        // The second ask waits for its 2 min backoff, then is the next charge.
        await rig.advance(2 * MINUTE);
        expect(requests(rig)).toBe(2);
        expect(rig.stores.pacingSaves).toHaveLength(2);
      });
    });

    describe("On a tick that charged nothing", () => {
      it("pacing.json is not written", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const saved = rig.stores.pacingSaves.length;
        const before = readFileSync(path.join(rig.dataDir, "pacing.json"), "utf8");
        await rig.advance(TICK_INTERVAL_MS);
        await rig.advance(TICK_INTERVAL_MS);
        expect(requests(rig)).toBe(1);
        expect(rig.stores.pacingSaves).toHaveLength(saved);
        expect(readFileSync(path.join(rig.dataDir, "pacing.json"), "utf8")).toBe(before);
      });
    });

    describe("On start with an unreadable pacing.json", () => {
      it("a pacing_unreadable problem is shown", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), pacing: "unreadable" } });
        expect(problemKinds(rig.rt.snapshot())).toContain("pacing_unreadable");
      });
      it("no valve write goes out before REFILL_MS", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), pacing: "unreadable" } });
        await rig.advance(REFILL_MS - MINUTE);
        expect(rig.z2m.attempts()).toEqual([]);
        await rig.advance(2 * MINUTE);
        expect(requests(rig)).toBe(1);
      });
      it("the file is rewritten with the empty buckets", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), pacing: "unreadable" } });
        expect(stampOf(rig)).toBe(T + BUCKET * REFILL_MS);
      });
    });

    describe("On a failing pacing save", () => {
      it("a store_write_failed problem for pacing is shown and control continues", async () => {
        const rig = await boot({ seed: managedSeed([A]), start: false });
        rig.stores.fail.pacing = 1;
        await rig.rt.start();
        await rig.rt.settled();
        const problem = rig.rt.snapshot().problems.find((p) => p.kind === "store_write_failed");
        expect(problem?.data).toEqual({ store: "pacing" });
        expect(requests(rig)).toBe(1);
        await rig.advance(2 * MINUTE);
        expect(requests(rig)).toBe(2);
      });
      it("the next tick saves again and the problem goes", async () => {
        const rig = await boot({ seed: managedSeed([A]), start: false });
        rig.stores.fail.pacing = 1;
        await rig.rt.start();
        await rig.rt.settled();
        await rig.advance(TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
        expect(stampOf(rig)).toBe(T + REFILL_MS);
      });
    });

    describe("With an entry for a valve that is no longer configured", () => {
      it("it is dropped on the next save", async () => {
        const rig = await boot({
          seed: { ...managedSeed([A]), pacing: { "z2m:0xgone": T + 3 * REFILL_MS } },
        });
        const file = readJson(path.join(rig.dataDir, "pacing.json")) as {
          valves: Record<string, unknown>;
        };
        expect(Object.keys(file.valves)).toEqual([A]);
      });
    });

    describe("With an unreadable file and no device listed before the first tick", () => {
      it("the file is rewritten with an empty bucket for every configured valve, so a restart stays empty", async () => {
        const rig = await boot({
          devices: [],
          seed: { ...managedSeed([A]), pacing: "unreadable" },
        });
        expect(stampOf(rig)).toBe(T + BUCKET * REFILL_MS);
        const again = await boot({ after: rig, devices: [trvzb(A)] });
        await again.advance(REFILL_MS - MINUTE);
        expect(again.z2m.attempts()).toEqual([]);
        await again.advance(2 * MINUTE);
        expect(requests(again)).toBe(1);
      });
    });

    describe("With a file holding an entry of a valve that is gone and no bucket changing", () => {
      it("the entry counts as a change: the file is rewritten without it", async () => {
        const rig = await boot({
          seed: {
            ...managedSeed([A]),
            pacing: { [A]: T + BUCKET * REFILL_MS, "z2m:0xgone": T + 3 * REFILL_MS },
          },
        });
        expect(rig.stores.pacingSaves).toHaveLength(1);
        const file = readJson(path.join(rig.dataDir, "pacing.json")) as {
          valves: Record<string, unknown>;
        };
        expect(Object.keys(file.valves)).toEqual([A]);
      });
    });

    describe("With a stamp later than a whole empty bucket away", () => {
      it("it counts as an empty bucket: after the free ask at the start, the first token comes after REFILL_MS", async () => {
        const rig = await boot({
          seed: { ...managedSeed([A]), pacing: { [A]: T + 100 * REFILL_MS } },
        });
        await rig.advance(REFILL_MS - MINUTE);
        expect(requests(rig)).toBe(1);
        await rig.advance(2 * MINUTE);
        expect(requests(rig)).toBe(2);
      });
    });
  });

  describe("a hold forced after a failed setHold(true)", () => {
    describe("With a release finishing while the hold is forced and the user has applied hold_writes false", () => {
      it("the config tick saves keeps hold_writes false in config.json", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await hear(rig, [A]);
        rig.stores.fail.config = 1;
        await rejectionOf(rig.rt.setHold(true));
        // The device leaves its area: after the settle the tick releases the valve.
        rig.ha?.setSnapshot(haSnapshot({}));
        rig.ha?.emit({ kind: "registries_changed" });
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().memberships[A]).toBe("releasing");
        await rig.rt.apply(raw(), APPLY);
        for (let minute = 0; minute < 20; minute++) {
          rig.say(A, `a-r${String(minute)}`);
          await rig.advance(MINUTE);
        }
        expect(
          (readJson(path.join(rig.dataDir, "ledger.json")).data as { records: object }).records,
        ).toEqual({});
        expect(readJson(path.join(rig.dataDir, "config.json"))).toMatchObject({
          data: { config: { settings: { hold_writes: false } } },
        });
        expect(rig.rt.snapshot().held).toBe(true);
      });
    });
  });

  describe("a release ordered in the future while config saves fail", () => {
    it("release_stalled is measured from the first clamp, not from the latest tick", async () => {
      const rig = await boot({
        start: false,
        seed: {
          config: raw({ rooms: [] }),
          releasing: { [A]: T + HOUR },
          ledger: [record(A, "external")],
        },
      });
      rig.stores.fail.config = 100_000;
      await rig.rt.start();
      await rig.rt.settled();
      await rig.advance(6 * HOUR - MINUTE);
      expect(problemKinds(rig.rt.snapshot())).not.toContain("release_stalled");
      await rig.advance(2 * MINUTE);
      expect(problemKinds(rig.rt.snapshot())).toContain("release_stalled");
    });
  });

  describe("label sync", () => {
    const MAIN = "heatmaster_schedule_main";
    const NIGHT = "heatmaster_schedule_night";
    const SENSOR_LABEL = "heatmaster_temp_sensor";
    const LIVING_T = "sensor.living_t";
    const NIGHT_SCHEDULE = {
      id: "night",
      name: "Night",
      week: [{ days: "all", temperature: { "00:00": 17 } }],
    } as const;

    /** `document` with schedule night after main, and these entries when given; same house. */
    function withNight(document: RawConfig, rooms?: RawConfig["rooms"]): RawConfig {
      const next: RawConfig = {
        ...document,
        schedules: [...(document.schedules ?? []), NIGHT_SCHEDULE],
        ...(rooms === undefined ? {} : { rooms }),
      };
      const house = housesOf.get(document);
      if (house !== undefined) housesOf.set(next, house);
      return next;
    }

    function labelsOf(ha: StubHaLink | undefined): HaSnapshot {
      const snapshot = ha?.snapshot();
      if (snapshot === undefined) throw new Error("no snapshot");
      return snapshot;
    }

    function areaLabels(rig: Rig, areaId: string): readonly string[] | undefined {
      return labelsOf(rig.ha).areas.get(areaId)?.labels;
    }

    function entityLabels(rig: Rig, entityId: string): readonly string[] | undefined {
      return labelsOf(rig.ha).entities.get(entityId)?.labels;
    }

    /** The user changes an area's labels in Home Assistant, which announces it. */
    function relabelArea(rig: Rig, areaId: string, labels: readonly string[]): void {
      const snapshot = labelsOf(rig.ha);
      const area = snapshot.areas.get(areaId);
      if (area === undefined) throw new Error(`no area ${areaId}`);
      rig.ha?.setSnapshot({
        ...snapshot,
        areas: new Map([...snapshot.areas, [areaId, { ...area, labels }]]),
      });
      rig.ha?.emit({ kind: "registries_changed" });
    }

    /** The user changes an entity's labels in Home Assistant, which announces it. */
    function relabelEntity(rig: Rig, entityId: string, labels: readonly string[]): void {
      const snapshot = labelsOf(rig.ha);
      const entity = snapshot.entities.get(entityId);
      if (entity === undefined) throw new Error(`no entity ${entityId}`);
      rig.ha?.setSnapshot({
        ...snapshot,
        entities: new Map([...snapshot.entities, [entityId, { ...entity, labels }]]),
      });
      rig.ha?.emit({ kind: "registries_changed" });
    }

    /** Home Assistant's snapshot of `house` with these labels named and these entities. */
    function labelled(
      house: House,
      options: Readonly<{
        labels?: Readonly<Record<string, string>>;
        areaLabels?: Readonly<Record<string, readonly string[]>>;
        entities?: Readonly<
          Record<string, Readonly<{ areaId: string; labels: readonly string[] }>>
        >;
      }>,
    ): HaSnapshot {
      const base = haSnapshot(house);
      const areas = new Map(base.areas);
      for (const [areaId, labels] of Object.entries(options.areaLabels ?? {})) {
        areas.set(areaId, { name: areaName(areaId), labels });
      }
      return {
        ...base,
        areas,
        labels: new Map(Object.entries(options.labels ?? {})),
        entities: new Map(Object.entries(options.entities ?? {})),
      };
    }

    /** Booted, its start's mirror written and its echo settled. */
    async function mirrored(options: Parameters<typeof boot>[0]): Promise<Rig> {
      const rig = await boot(options);
      await vi.waitFor(() => {
        expect(rig.ha?.labelBatches().length).toBeGreaterThan(0);
      });
      await rig.advance(HA_SETTLE_MS);
      return rig;
    }

    const stored = (rig: Rig): Record<string, unknown> =>
      readJson(path.join(rig.dataDir, "config.json")).data as Record<string, unknown>;

    const OK_SENSOR = { exists: true, isTemperature: true, onValve: false };

    describe("At start, once Home Assistant has loaded", () => {
      async function movedWhileDown(): Promise<Rig> {
        const config = withNight(raw());
        return mirrored({
          seed: { config, ledger: [record(A)] },
          snapshot: labelled(DEFAULT_HOUSE, {
            labels: { [MAIN]: "Heatmaster: Main", [NIGHT]: "Heatmaster: Night" },
            areaLabels: { living: [NIGHT] },
          }),
        });
      }

      it("a schedule label moved while Heatmaster was down is moved back", async () => {
        const rig = await movedWhileDown();
        expect(areaLabels(rig, "living")).toEqual([MAIN]);
      });

      it("no revision is made", async () => {
        const rig = await movedWhileDown();
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(1);
        expect(rig.rt.snapshot().haChanges).toEqual([]);
      });
    });

    describe("On a reconnect", () => {
      it("labels are set to match the config", async () => {
        const rig = await mirrored({ seed: { config: withNight(raw()), ledger: [record(A)] } });
        expect(areaLabels(rig, "living")).toEqual([MAIN]);
        rig.ha?.setReady(true);
        rig.ha?.setState("down");
        rig.ha?.emit({ kind: "link_down" });
        relabelArea(rig, "living", [NIGHT]);
        await rig.advance(HA_SETTLE_MS);
        rig.ha?.setState("up");
        rig.ha?.emit({ kind: "link_up" });
        await vi.waitFor(() => {
          expect(areaLabels(rig, "living")).toEqual([MAIN]);
        });
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("After an apply", () => {
      it("labels follow the new config", async () => {
        const rig = await mirrored({ seed: managedSeed([A]) });
        expect(labelsOf(rig.ha).labels.has(NIGHT)).toBe(false);
        await rig.rt.apply(withNight(raw(), { living: { schedule: "night" } }), APPLY);
        await vi.waitFor(() => {
          expect(areaLabels(rig, "living")).toEqual([NIGHT]);
        });
        expect(labelsOf(rig.ha).labels.get(NIGHT)).toBe("Heatmaster: Night");
      });
    });

    describe("When the user moves a schedule label onto a room while running", () => {
      async function moved(): Promise<Rig> {
        const rig = await mirrored({ seed: { config: withNight(raw()), ledger: [record(A)] } });
        relabelArea(rig, "living", [MAIN, NIGHT]);
        return rig;
      }

      it("after HA_SETTLE_MS one revision is saved and haChanges names it", async () => {
        const rig = await moved();
        await rig.advance(HA_SETTLE_MS - 1);
        expect(rig.rt.snapshot().revision).toBe(1);
        await rig.advance(1);
        expect(rig.rt.snapshot().revision).toBe(2);
        expect(rig.rt.snapshot().haChanges).toEqual([
          {
            revision: 2,
            at: rig.clock.nowMs(),
            items: [
              { kind: "schedule", areaId: "living", entityId: undefined, scheduleId: "night" },
            ],
          },
        ]);
        expect(rig.rt.exportConfig().config).toMatchObject({
          rooms: { living: { schedule: "night" } },
        });
      });

      it("the room's other schedule label is removed", async () => {
        const rig = await moved();
        await rig.advance(HA_SETTLE_MS);
        await vi.waitFor(() => {
          expect(areaLabels(rig, "living")).toEqual([NIGHT]);
        });
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(2);
      });

      it("the room's valves get the new schedule with no apply", async () => {
        const rig = await moved();
        await inSync(rig, [A]);
        const before = sends(rig, A).length;
        await rig.advance(HA_SETTLE_MS);
        rig.say(A, "a-9");
        await rig.advance(2 * MINUTE);
        expect(
          sends(rig, A)
            .slice(before)
            .filter((s) => s.kind === "publish")
            .map((s) => (s.payload as Record<string, unknown>).weekly_schedule_monday),
        ).toContain("00:00/17 00:00/17 00:00/17 00:00/17 00:00/17 00:00/17");
      });
    });

    describe("With a label moved as a remove and an add 1 s apart", () => {
      it("exactly one revision is saved", async () => {
        const rig = await mirrored({ seed: { config: withNight(raw()), ledger: [record(A)] } });
        relabelArea(rig, "living", []);
        await rig.advance(1000);
        relabelArea(rig, "living", [NIGHT]);
        await rig.advance(3 * HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(2);
        expect(rig.rt.snapshot().haChanges.map((change) => change.revision)).toEqual([2]);
        expect(rig.rt.exportConfig().config).toMatchObject({
          rooms: { living: { schedule: "night" } },
        });
      });
    });

    describe("When the user adds heatmaster_temp_sensor to an entity in a room", () => {
      it("one revision adds it to that room with weight 1", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        const rig = await mirrored({
          ha,
          seed: managedSeed([A]),
          snapshot: labelled(DEFAULT_HOUSE, {
            entities: { [LIVING_T]: { areaId: "living", labels: [] } },
          }),
        });
        relabelEntity(rig, LIVING_T, [SENSOR_LABEL]);
        await rig.advance(3 * HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(2);
        expect(rig.rt.exportConfig().config).toMatchObject({
          rooms: { living: { sensors: [{ ref: `ha:${LIVING_T}`, weight: 1 }] } },
        });
      });
    });

    describe("When the user removes it", () => {
      it("one revision removes it from every room", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        const rig = await mirrored({
          ha,
          seed: managedSeed([A], [`ha:${LIVING_T}`]),
          snapshot: labelled(DEFAULT_HOUSE, {
            entities: { [LIVING_T]: { areaId: "living", labels: [] } },
          }),
        });
        expect(entityLabels(rig, LIVING_T)).toEqual([SENSOR_LABEL]);
        relabelEntity(rig, LIVING_T, []);
        await rig.advance(3 * HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(2);
        expect(JSON.stringify(rig.rt.exportConfig().config)).not.toContain(LIVING_T);
        expect(entityLabels(rig, LIVING_T)).toEqual([]);
      });
    });

    describe("When the user adds it to an entity in an area that is no room", () => {
      async function unused(): Promise<Rig> {
        const ha = createStubHaLink();
        ha.setSensorInfo("sensor.garage_t", OK_SENSOR);
        const rig = await mirrored({
          ha,
          seed: managedSeed([A]),
          snapshot: labelled(
            { living: [A], garage: [] },
            { entities: { "sensor.garage_t": { areaId: "garage", labels: [] } } },
          ),
        });
        relabelEntity(rig, "sensor.garage_t", [SENSOR_LABEL]);
        await rig.advance(3 * HA_SETTLE_MS);
        return rig;
      }

      it("no revision; sensor_label_unused is shown; the label stays", async () => {
        const rig = await unused();
        expect(rig.rt.snapshot().revision).toBe(1);
        expect(rig.rt.snapshot().problems).toContainEqual({
          kind: "sensor_label_unused",
          subject: { kind: "sensor", id: "ha:sensor.garage_t" },
          severity: "warning",
          data: { reason: "area_not_room" },
        });
        expect(entityLabels(rig, "sensor.garage_t")).toEqual([SENSOR_LABEL]);
      });
    });

    describe("When a new area becomes a room", () => {
      it("it gets the default's label", async () => {
        const rig = await mirrored({
          devices: [trvzb(A), trvzb(B)],
          seed: managedSeed([A]),
          house: { living: [A], office: [] },
        });
        expect(areaLabels(rig, "office")).toEqual([]);
        const snapshot = labelsOf(rig.ha);
        rig.ha?.setSnapshot({
          ...snapshot,
          valveAreas: new Map([...snapshot.valveAreas, [B, "office"]]),
        });
        rig.ha?.emit({ kind: "registries_changed" });
        await rig.advance(HA_SETTLE_MS);
        await vi.waitFor(() => {
          expect(areaLabels(rig, "office")).toEqual([MAIN]);
        });
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("When Zigbee2MQTT lists a valve that makes an area a room", () => {
      it("it gets the default's label with no settle", async () => {
        const rig = await mirrored({ seed: managedSeed([A]), house: { living: [A], office: [B] } });
        expect(areaLabels(rig, "office")).toEqual([]);
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        await vi.waitFor(() => {
          expect(areaLabels(rig, "office")).toEqual([MAIN]);
        });
      });
    });

    describe("When the user removes the default's label from a room on the default", () => {
      it("it is put back and no revision is saved", async () => {
        const rig = await mirrored({ seed: managedSeed([A]) });
        relabelArea(rig, "living", []);
        await rig.advance(HA_SETTLE_MS);
        await vi.waitFor(() => {
          expect(areaLabels(rig, "living")).toEqual([MAIN]);
        });
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("With a label write failing", () => {
      async function failing(fail: boolean): Promise<Rig> {
        const ha = createStubHaLink();
        if (fail) ha.failLabels(() => "unauthorized");
        const rig = await boot({ ha, seed: managedSeed([A]) });
        await vi.waitFor(() => {
          expect(ha.labelBatches().length).toBeGreaterThan(0);
        });
        await rig.advance(HA_SETTLE_MS);
        return rig;
      }

      it("ha_label_failed is shown", async () => {
        const rig = await failing(true);
        expect(rig.rt.snapshot().problems).toContainEqual({
          kind: "ha_label_failed",
          subject: { kind: "area", id: "living" },
          severity: "warning",
          data: { op: "labelArea", error: "unauthorized" },
        });
      });

      it("the valves are written in the same tick as without the failure", async () => {
        const firstScheduleAt = async (rig: Rig): Promise<number | undefined> => {
          await hear(rig, [A]);
          for (let i = 0; i < 180; i += 1) {
            if (
              sends(rig, A).some((s) =>
                Object.hasOwn(s.payload as object, "weekly_schedule_monday"),
              )
            ) {
              return rig.clock.nowMs();
            }
            await rig.advance(1000);
          }
          return undefined;
        };
        const failed = await firstScheduleAt(await failing(true));
        const clean = await firstScheduleAt(await failing(false));
        expect(failed).toBeDefined();
        expect(failed).toBe(clean);
      });

      it("while the link is down, ha_label_failed is not shown", async () => {
        const rig = await failing(true);
        expect(problemKinds(rig.rt.snapshot())).toContain("ha_label_failed");
        // The link is down; its link_down event (which also resets the label sync) is still due.
        rig.ha?.setState("down");
        expect(rig.rt.snapshot().house).toBe("frozen");
        expect(problemKinds(rig.rt.snapshot())).not.toContain("ha_label_failed");
      });

      it("after the link_down event and the link coming back with labels writable, none is shown", async () => {
        const rig = await failing(true);
        rig.ha?.setState("down");
        rig.ha?.emit({ kind: "link_down" });
        rig.ha?.failLabels(undefined);
        rig.ha?.setState("up");
        rig.ha?.emit({ kind: "link_up" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        await vi.waitFor(() => {
          expect(rig.ha?.labelBatches().length).toBeGreaterThan(1);
        });
        expect(problemKinds(rig.rt.snapshot())).not.toContain("ha_label_failed");
      });

      it("a label problem that names an area carries the area's name in areaNames", async () => {
        const ha = createStubHaLink();
        ha.setAreaName("living", "Living room");
        ha.failLabels(() => "unauthorized");
        const rig = await boot({ ha, seed: managedSeed([A]) });
        await vi.waitFor(() => {
          expect(problemKinds(rig.rt.snapshot())).toContain("ha_label_failed");
        });
        expect(rig.rt.snapshot().areaNames).toEqual({ living: "Living room" });
      });
    });

    describe("With a label write that never answers", () => {
      async function stalled(): Promise<Rig> {
        const rig = await boot({ seed: managedSeed([A]), start: false });
        rig.ha?.stallLabels(rig.clock);
        await rig.rt.start();
        await rig.rt.settled();
        await vi.waitFor(() => {
          expect(rig.ha?.labelBatches().length).toBe(1);
        });
        return rig;
      }

      it("ticks keep running", async () => {
        const rig = await stalled();
        rig.say(A, "a-1");
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + EVENT_DEBOUNCE_MS);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(T + EVENT_DEBOUNCE_MS + TICK_INTERVAL_MS);
      });

      it("ha_label_failed with error timeout is shown after HA_LABEL_TIMEOUT_MS", async () => {
        const rig = await stalled();
        await rig.advance(HA_LABEL_TIMEOUT_MS - 1);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("ha_label_failed");
        await rig.advance(1);
        await vi.waitFor(() => {
          expect(rig.rt.snapshot().problems).toContainEqual({
            kind: "ha_label_failed",
            subject: { kind: "area", id: "living" },
            severity: "warning",
            data: { op: "labelArea", error: "timeout" },
          });
        });
      });
    });

    describe("After a Home Assistant stall that timed out an apply's label writes", () => {
      const ECO_LABEL = "heatmaster_schedule_eco";
      const ECO = { id: "eco", name: "Eco", week: [{ days: "all", temperature: { "00:00": 15 } }] };
      /** Schedules main (the default), night and eco, with these entries; living holds A. */
      const three = (rooms: RawConfig["rooms"] = { living: {} }): RawConfig => {
        const next = withNight(raw(), rooms);
        const document: RawConfig = { ...next, schedules: [...(next.schedules ?? []), ECO] };
        housesOf.set(document, DEFAULT_HOUSE);
        return document;
      };

      async function stalledApply(): Promise<Rig> {
        const rig = await mirrored({ seed: { config: three(), ledger: [record(A)] } });
        rig.ha?.stallLabels(rig.clock);
        await rig.rt.apply(three({ living: { schedule: "night" } }), APPLY);
        await vi.waitFor(() => {
          expect(rig.ha?.labelBatches()).toHaveLength(2);
        });
        await rig.advance(HA_LABEL_TIMEOUT_MS);
        rig.ha?.stallLabels(undefined);
        expect(areaLabels(rig, "living")).toEqual([MAIN]);
        // Home Assistant has recovered; the user moves living onto eco.
        relabelArea(rig, "living", [ECO_LABEL]);
        await rig.advance(HA_SETTLE_MS);
        return rig;
      }

      it("a later user edit to the same target becomes a revision", async () => {
        const rig = await stalledApply();
        expect(rig.rt.snapshot().revision).toBe(3);
        expect(rig.rt.exportConfig().config).toMatchObject({
          rooms: { living: { schedule: "eco" } },
        });
      });

      it("the edit is not reverted", async () => {
        const rig = await stalledApply();
        await rig.advance(3 * HA_SETTLE_MS);
        expect(areaLabels(rig, "living")).toEqual([ECO_LABEL]);
        expect(rig.rt.snapshot().revision).toBe(3);
      });
    });

    describe("With a label pull that throws", () => {
      it("the settle still accepts the membership, and the failure is logged", async () => {
        const stub = createStubHaLink();
        let armed = false;
        const ha: StubHaLink = {
          ...stub,
          sensorInfo: (entityId, addresses) => {
            if (!armed) return stub.sensorInfo(entityId, addresses);
            armed = false;
            throw new Error("sensor info failed");
          },
        };
        const rig = await mirrored({
          ha,
          seed: managedSeed([A]),
          snapshot: labelled(DEFAULT_HOUSE, {
            entities: { [LIVING_T]: { areaId: "living", labels: [] } },
          }),
        });
        const snapshot = labelsOf(rig.ha);
        rig.ha?.setSnapshot({
          ...snapshot,
          areas: new Map([...snapshot.areas, ["office", { name: areaName("office"), labels: [] }]]),
          valveAreas: new Map([[A, "office"]]),
          entities: new Map([[LIVING_T, { areaId: "living", labels: [SENSOR_LABEL] }]]),
        });
        rig.ha?.emit({ kind: "registries_changed" });
        // The pull is the first to look the labelled sensor up.
        armed = true;
        await rig.advance(HA_SETTLE_MS);
        expect(armed).toBe(false);
        expect(rig.rt.snapshot().rooms.map((room) => room.roomId)).toEqual(["office"]);
        expect(rig.logs).toContain("error a label pull failed");
      });
    });

    describe("With writes held", () => {
      it("labels are still mirrored", async () => {
        const rig = await mirrored({ seed: { config: raw({ hold: true }), ledger: [record(A)] } });
        expect(rig.rt.snapshot().held).toBe(true);
        expect(areaLabels(rig, "living")).toEqual([MAIN]);
      });
    });

    describe("With the config unreadable", () => {
      it("no mirror and no pull run", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        // Live, so the settle does run and reaches the pull's guard.
        expect(rig.rt.snapshot().house).toBe("live");
        relabelArea(rig, "living", [MAIN]);
        await rig.advance(2 * HA_SETTLE_MS);
        expect(rig.ha?.labelBatches()).toEqual([]);
        expect(readFileSync(path.join(rig.dataDir, "config.json"), "utf8")).toBe("{ not json");
      });
    });

    describe("With a label edit while the user changes the hold before the settle", () => {
      it("the revision holds the label edit and the user's hold: an HA label edit never changes hold_writes", async () => {
        const rig = await mirrored({ seed: { config: withNight(raw()), ledger: [record(A)] } });
        relabelArea(rig, "living", [NIGHT]);
        await rig.rt.setHold(true);
        await rig.advance(HA_SETTLE_MS);
        expect(rig.rt.snapshot().revision).toBe(3);
        expect(stored(rig)).toMatchObject({
          revision: 3,
          config: { settings: { hold_writes: true }, rooms: { living: { schedule: "night" } } },
        });
        expect(rig.rt.snapshot().held).toBe(true);
      });
    });
  });

  describe("sensor import", () => {
    const LEGACY = "room_temperature_sensor";
    const SENSOR_LABEL = "heatmaster_temp_sensor";
    const LIVING_T = "sensor.living_t";
    const OK_SENSOR = { exists: true, isTemperature: true, onValve: false };

    /**
     * A config file of revision 3, writes held, whose room in area living holds valve A, has no
     * sensors and has not had its sensor import.
     */
    function notImported(): string {
      const stored: StoredConfig = {
        ...FRESH_STORED,
        config: validateConfig(raw({ hold: true })),
        revision: 3,
        membership: membershipOf(DEFAULT_HOUSE),
        importedAreas: [],
      };
      return JSON.stringify({ data: storedToRaw(stored) });
    }

    function legacyHouse(): HaSnapshot {
      return {
        ...haSnapshot(DEFAULT_HOUSE),
        entities: new Map([[LIVING_T, { areaId: "living", labels: [LEGACY] }]]),
      };
    }

    const storedData = (rig: Rig): Record<string, unknown> =>
      readJson(path.join(rig.dataDir, "config.json")).data as Record<string, unknown>;

    describe("On a start with a room without sensors that has not had its import, whose temperature entity carries room_temperature_sensor", () => {
      async function notYetImported(): Promise<Rig> {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        return boot({
          ha,
          seed: { configFile: notImported(), ledger: [record(A)] },
          snapshot: legacyHouse(),
        });
      }

      it("the room gets that sensor, it is marked imported and one revision is saved", async () => {
        const rig = await notYetImported();
        expect(storedData(rig)).toMatchObject({
          revision: 4,
          sensor_import: ["living"],
          config: { rooms: { living: { sensors: [{ ref: `ha:${LIVING_T}`, weight: 1 }] } } },
        });
        expect(rig.rt.snapshot().haChanges).toEqual([
          {
            revision: 4,
            at: T,
            items: [
              {
                kind: "sensors_imported",
                areaId: "living",
                entityId: undefined,
                scheduleId: undefined,
              },
            ],
          },
        ]);
      });

      it("the entity gets heatmaster_temp_sensor", async () => {
        const rig = await notYetImported();
        await vi.waitFor(() => {
          expect(rig.ha?.snapshot()?.entities.get(LIVING_T)?.labels).toEqual([
            LEGACY,
            SENSOR_LABEL,
          ]);
        });
      });

      it("legacy_label_present names the room", async () => {
        const rig = await notYetImported();
        expect(rig.rt.snapshot().problems).toContainEqual({
          kind: "legacy_label_present",
          subject: { kind: "room", id: "living" },
          severity: "warning",
          data: { entities: LIVING_T },
        });
      });
    });

    describe("With a room that has not had its import, and a second room whose valve Zigbee2MQTT lists only after Home Assistant has loaded", () => {
      const OFFICE_T = "sensor.office_t";

      async function lateListing(): Promise<Rig> {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        ha.setSensorInfo(OFFICE_T, OK_SENSOR);
        const snapshot = haSnapshot({ living: [A], office: [B] });
        const rig = await boot({
          ha,
          devices: [trvzb(A)],
          seed: { configFile: notImported(), ledger: [record(A)] },
          snapshot: {
            ...snapshot,
            entities: new Map([
              [LIVING_T, { areaId: "living", labels: [LEGACY] }],
              [OFFICE_T, { areaId: "office", labels: [LEGACY] }],
            ]),
          },
        });
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        await rig.rt.settled();
        return rig;
      }

      it("the second room gets its legacy sensor when it joins, and both rooms are marked imported", async () => {
        const rig = await lateListing();
        await vi.waitFor(() => {
          expect(storedData(rig)).toMatchObject({
            sensor_import: ["living", "office"],
            config: {
              rooms: {
                living: { sensors: [{ ref: `ha:${LIVING_T}`, weight: 1 }] },
                office: { sensors: [{ ref: `ha:${OFFICE_T}`, weight: 1 }] },
              },
            },
          });
        });
      });

      it("each room's import is one HA change of its own", async () => {
        const rig = await lateListing();
        await vi.waitFor(() => {
          expect(
            rig.rt.snapshot().haChanges.map((change) => change.items.map((item) => item.areaId)),
          ).toEqual([["living"], ["office"]]);
        });
      });
    });

    describe("With a running install's stored sensor_import done", () => {
      it("every area of its saved membership counts as imported, and nothing is imported", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        const stored: StoredConfig = {
          ...FRESH_STORED,
          config: validateConfig(raw()),
          revision: 1,
          membership: membershipOf(DEFAULT_HOUSE),
        };
        const data = { ...storedToRaw(stored), sensor_import: "done" };
        const rig = await boot({
          ha,
          seed: {
            configFile: JSON.stringify({ data }),
            ledger: [record(A)],
          },
          snapshot: legacyHouse(),
        });
        expect(JSON.stringify(rig.rt.exportConfig().config)).not.toContain(LIVING_T);
        expect(rig.rt.snapshot().haChanges).toEqual([]);
      });
    });

    describe("On a later start", () => {
      it("nothing is imported", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        const rig = await boot({ ha, seed: managedSeed([A]), snapshot: legacyHouse() });
        expect(storedData(rig)).toMatchObject({ revision: 1, sensor_import: ["living"] });
        expect(JSON.stringify(rig.rt.exportConfig().config)).not.toContain(LIVING_T);
      });
    });

    describe("On a fresh install with Home Assistant loaded before Zigbee2MQTT lists the room's valve", () => {
      it("the import waits for the room, then runs", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        const rig = await boot({ ha, devices: [], snapshot: legacyHouse() });
        expect(rig.rt.snapshot().house).toBe("live");
        expect(storedData(rig)).toMatchObject({ sensor_import: [] });
        rig.z2m.setDevices([trvzb(A)]);
        await rig.advance(EVENT_DEBOUNCE_MS);
        await vi.waitFor(() => {
          expect(storedData(rig)).toMatchObject({
            sensor_import: ["living"],
            config: { rooms: { living: { sensors: [{ ref: `ha:${LIVING_T}`, weight: 1 }] } } },
          });
        });
      });
    });

    describe("On a fresh install", () => {
      it("the import runs once Home Assistant has loaded", async () => {
        const ha = createStubHaLink();
        ha.setSensorInfo(LIVING_T, OK_SENSOR);
        ha.setState("connecting");
        const rig = await boot({ ha, snapshot: legacyHouse() });
        expect(storedData(rig)).toMatchObject({ sensor_import: [] });
        ha.setState("up");
        ha.emit({ kind: "link_up" });
        await vi.waitFor(() => {
          expect(storedData(rig)).toMatchObject({
            sensor_import: ["living"],
            config: { rooms: { living: { sensors: [{ ref: `ha:${LIVING_T}`, weight: 1 }] } } },
          });
        });
      });
    });
  });

  describe("window contacts", () => {
    const CONTACT = "binary_sensor.window";
    const CONTACT_REF = "ha:binary_sensor.window";
    const windowSeed = (state?: ThermostatState): Seed => ({
      config: raw({ rooms: [{ valves: [A], contacts: [CONTACT] }] }),
      ledger: [record(A)],
      ...(state === undefined ? {} : { state }),
    });
    const opened = (ha: StubHaLink, at: number): void => {
      ha.setContact(CONTACT, { open: true, changedAt: at, lastOpen: true, lastAt: at });
    };
    const savedWindows = (rig: Rig): Record<string, Record<string, unknown>> =>
      readJson(path.join(rig.dataDir, "state.json")).windows as Record<
        string,
        Record<string, unknown>
      >;
    /** The valve in sync, then the window opens now and stays open for the given time. */
    async function openFor(ms: number, ha = createStubHaLink()): Promise<Rig> {
      const rig = await boot({ devices: [trvzb(A)], seed: windowSeed(), ha });
      await inSync(rig, [A]);
      opened(ha, rig.clock.nowMs());
      await rig.advance(ms);
      return rig;
    }
    const roomName = areaName("living");
    /** The window notices only: a valve that is not heard also raises problem notices. */
    const windowNotices = (ha: StubHaLink): ReturnType<StubHaLink["notices"]> =>
      ha.notices().filter((notice) => notice.id.startsWith("heatmaster_window_"));

    describe("With a contact open in Home Assistant for a minute", () => {
      it("publishes freeze protection to the room's valve", async () => {
        const rig = await openFor(MINUTE + 30 * 1000);
        expect(sends(rig, A).map((send) => send.payload)).toContainEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 7,
        });
      });

      it("saves the opening in state.json", async () => {
        const rig = await openFor(MINUTE + 30 * 1000);
        expect(savedWindows(rig).living?.started_at).toBeTypeOf("number");
      });
    });

    describe("With an opening reaching its limit", () => {
      it("calls notify with heatmaster_window_<room> and the English text", async () => {
        const ha = createStubHaLink();
        await openFor(2 * HOUR + 5 * MINUTE, ha);
        expect(windowNotices(ha)).toEqual([
          {
            service: "create",
            id: "heatmaster_window_living",
            title: `Window open in ${roomName}`,
            message: `A window has been open for 2 h in ${roomName}; heating resumed.`,
          },
        ]);
      });
    });

    describe("With notify failing", () => {
      it("logs a warning", async () => {
        const ha = createStubHaLink();
        ha.failNotices("link_down");
        const rig = await openFor(2 * HOUR + 5 * MINUTE, ha);
        expect(
          rig.logged.some((line) => line.level === "warn" && /notif/i.test(line.message)),
        ).toBe(true);
      });

      it("still saves the state", async () => {
        const ha = createStubHaLink();
        ha.failNotices("link_down");
        const rig = await openFor(2 * HOUR + 5 * MINUTE, ha);
        expect(savedWindows(rig).living?.notified_at).toBeTypeOf("number");
      });
    });

    describe("With the opening ending after its limit", () => {
      it("calls dismiss", async () => {
        const ha = createStubHaLink();
        const rig = await openFor(2 * HOUR + 5 * MINUTE, ha);
        const closedAt = rig.clock.nowMs();
        ha.setContact(CONTACT, {
          open: false,
          changedAt: closedAt,
          lastOpen: false,
          lastAt: closedAt,
        });
        await rig.advance(3 * MINUTE);
        expect(windowNotices(ha).at(-1)).toEqual({
          service: "dismiss",
          id: "heatmaster_window_living",
        });
      });
    });

    describe("With the language set to Russian", () => {
      it("the notification is in Russian", async () => {
        const ha = createStubHaLink();
        const config = raw({ rooms: [{ valves: [A], contacts: [CONTACT] }] });
        const russian = {
          ...config,
          settings: { ...config.settings, language: "ru" },
        } as RawConfig;
        housesOf.set(russian, DEFAULT_HOUSE);
        const rig = await boot({
          devices: [trvzb(A)],
          seed: { config: russian, ledger: [record(A)] },
          ha,
        });
        await inSync(rig, [A]);
        opened(ha, rig.clock.nowMs());
        await rig.advance(2 * HOUR + 5 * MINUTE);
        const notice = windowNotices(ha).at(0);
        expect(notice?.title).toBe(`Окно открыто: ${roomName}`);
        expect(notice?.message).toBe(
          `Окно открыто уже 2 ч: ${roomName}; отопление снова включено.`,
        );
      });
    });

    describe("windowNotice in Russian with afterLimit stay", () => {
      it("names the room after a colon, so its name is not declined", () => {
        expect(windowNotice("ru", "Кабинет", 30 * MINUTE, "stay")).toEqual({
          title: "Окно открыто: Кабинет",
          message: "Окно открыто уже 30 мин: Кабинет; защита от замерзания сохранена.",
        });
      });
    });

    describe("With HA down at start", () => {
      it("reads every contact as unknown", async () => {
        const ha = createStubHaLink();
        opened(ha, T - HOUR);
        ha.setState("down");
        await boot({ devices: [trvzb(A)], seed: windowSeed(), ha });
        expect(tickWorlds.at(-1)?.contacts.get(CONTACT_REF)).toEqual({
          open: undefined,
          changedAt: undefined,
          lastOpen: undefined,
          lastAt: undefined,
        });
      });
    });

    describe("With a saved opening and its contact open in Home Assistant at the start", () => {
      const opening = {
        startedAt: T - 10 * MINUTE,
        temperatureSince: undefined,
        temperatureEndedAt: undefined,
        suspendedAt: undefined,
        limitAt: undefined,
        notifiedAt: undefined,
        droppedAt: undefined,
        endedAt: undefined,
      };
      const saved: ThermostatState = {
        ...EMPTY_THERMOSTAT_STATE,
        windows: new Map([["living", opening]]),
      };

      it("the opening survives the start with its start kept", async () => {
        const ha = createStubHaLink();
        opened(ha, T - 10 * MINUTE);
        const rig = await boot({ devices: [trvzb(A)], seed: windowSeed(saved), ha });
        await rig.advance(TICK_INTERVAL_MS);
        expect(savedWindows(rig).living?.started_at).toBe(T - 10 * MINUTE);
        expect(savedWindows(rig).living?.ended_at).toBeUndefined();
      });

      it("nothing is written back to the schedule", async () => {
        const ha = createStubHaLink();
        opened(ha, T - 10 * MINUTE);
        const rig = await boot({ devices: [trvzb(A)], seed: windowSeed(saved), ha });
        await inSync(rig, [A]);
        await rig.advance(TICK_INTERVAL_MS);
        const setpoints = sends(rig, A).map(
          (send) => (send.payload as Record<string, unknown>).occupied_heating_setpoint,
        );
        expect(setpoints).not.toContain(20);
      });

      it("while Home Assistant is not loaded the house stays frozen and the opening is kept", async () => {
        const ha = createStubHaLink();
        ha.setReady(false);
        const rig = await boot({ devices: [trvzb(A)], seed: windowSeed(saved), ha });
        await rig.advance(5 * TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().houseFrozenReason).toBe("not_loaded");
        expect(tickWorlds.at(-1)?.contacts.get(CONTACT_REF)?.open).toBeUndefined();
        expect(savedWindows(rig).living?.ended_at).toBeUndefined();
      });
    });
  });

  describe("tick (contact batteries)", () => {
    const CONTACT = "binary_sensor.window";
    const CONTACT_REF = "ha:binary_sensor.window";
    const batterySeed = (): Seed => ({
      config: raw({ rooms: [{ valves: [A], contacts: [CONTACT] }] }),
      ledger: [record(A)],
    });
    const batteryLow = (snapshot: Snapshot) =>
      snapshot.problems.filter(
        (p) =>
          p.kind === "contact_battery_low" &&
          p.subject.kind === "sensor" &&
          p.subject.id === CONTACT_REF,
      );

    describe("With a configured contact whose HA device has a battery entity at 15", () => {
      it("raises contact_battery_low for that contact", async () => {
        const ha = createStubHaLink();
        ha.setContactBattery(CONTACT, 15);
        const rig = await boot({ devices: [trvzb(A)], seed: batterySeed(), ha });
        await rig.advance(TICK_INTERVAL_MS);
        expect(tickWorlds.at(-1)?.contactBatteries.get(CONTACT_REF)).toBe(15);
        expect(batteryLow(rig.rt.snapshot())).toHaveLength(1);
      });
    });

    describe("With the HA link down", () => {
      it("passes no reading, so the problem clears and is not raised anew", async () => {
        const ha = createStubHaLink();
        ha.setContactBattery(CONTACT, 15);
        const rig = await boot({ devices: [trvzb(A)], seed: batterySeed(), ha });
        await rig.advance(TICK_INTERVAL_MS);
        expect(batteryLow(rig.rt.snapshot())).toHaveLength(1);
        ha.setReady(true);
        ha.setState("down");
        await rig.advance(3 * TICK_INTERVAL_MS);
        const world = tickWorlds.at(-1);
        expect(world?.contactBatteries.has(CONTACT_REF)).toBe(true);
        expect(world?.contactBatteries.get(CONTACT_REF)).toBeUndefined();
        expect(batteryLow(rig.rt.snapshot())).toEqual([]);
      });
    });
  });

  describe("tick (calendar)", () => {
    const DAY_MS = 24 * HOUR;
    const SKI: CalendarEvent = { title: "Vacation", from: T + DAY_MS, until: T + 5 * DAY_MS };
    const seed = houseSeed({ vacation: { end: "date", calendar: CALENDAR_REF } });

    describe("With a new reading", () => {
      it("ticks, and the state has the event", async () => {
        const ha = createStubHaLink();
        ha.setCalendar(calendarOf([], undefined));
        const rig = await boot({ seed, ha });
        expect(rig.rt.snapshot().houseMode?.calendar).toBeUndefined();
        const before = rig.snapshots.length;
        ha.setCalendar(calendarOf([SKI], T));
        ha.emit({ kind: "changed" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.snapshots.length).toBe(before + 1);
        expect(rig.rt.snapshot().houseMode?.calendar).toEqual({
          event: SKI,
          startedAt: undefined,
          until: SKI.until,
        });
      });
    });

    describe("With a calendar saved, read, and unavailable after that", () => {
      it("says so in the house mode, with the event taken kept", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ seed: houseSeed(), ha });
        const read = (): unknown => rig.rt.snapshot().houseMode?.calendarRead;
        const show = async (reading: CalendarReading): Promise<void> => {
          ha.setCalendar(reading);
          ha.emit({ kind: "changed" });
          await rig.advance(EVENT_DEBOUNCE_MS);
        };
        expect(read()).toBeUndefined();
        ha.setCalendar(calendarOf([], undefined));
        await rig.rt.apply(seed.config, APPLY);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(read()).toBe("unread");
        await show(calendarOf([SKI], T));
        expect(read()).toBe("read");
        await show(calendarOf([SKI], undefined, "unavailable"));
        expect(rig.rt.snapshot().houseMode).toMatchObject({
          calendarRead: "unavailable",
          calendar: { event: SKI },
        });
      });
    });

    describe("With a range by hand saved, made longer and cleared", () => {
      it("has the calendar read up to its end", async () => {
        const ha = createStubHaLink();
        const rig = await boot({ seed, ha });
        const readTo = (): number | undefined => ha.calendarWatches().at(-1)?.readTo;
        expect(readTo()).toBeUndefined();
        await rig.rt.vacationCommand({ from: T + 40 * DAY_MS, until: T + 50 * DAY_MS });
        expect(readTo()).toBe(T + 50 * DAY_MS);
        await rig.rt.vacationCommand({ from: T + 40 * DAY_MS, until: T + 60 * DAY_MS });
        expect(readTo()).toBe(T + 60 * DAY_MS);
        await rig.rt.vacationCommand(undefined);
        expect(readTo()).toBeUndefined();
      });

      it("has it read so again after a restart", async () => {
        const rig = await boot({ seed, ha: createStubHaLink() });
        await rig.rt.vacationCommand({ from: T + 40 * DAY_MS, until: T + 50 * DAY_MS });
        const ha = createStubHaLink();
        await boot({ after: rig, ha, house: DEFAULT_HOUSE });
        expect(ha.calendarWatches()[0]?.readTo).toBe(T + 50 * DAY_MS);
      });
    });

    describe("With no timezone in the config and Home Assistant's known at its first load", () => {
      it("has the calendar read in that zone as soon as the link is up", async () => {
        const ha = createStubHaLink();
        ha.setState("connecting");
        const document = { ...(seed.config as RawConfig) };
        const settings = { ...document.settings };
        delete settings.timezone;
        const config: RawConfig = { ...document, settings };
        housesOf.set(config, DEFAULT_HOUSE);
        await boot({ seed: { ...seed, config }, ha });
        expect(ha.calendarWatches().at(-1)?.timeZone).toBe("UTC");
        ha.setHouse({ timeZone: ZONE, language: "en" });
        ha.setState("up");
        ha.emit({ kind: "link_up" });
        expect(ha.calendarWatches().at(-1)?.timeZone).toBe(ZONE);
      });
    });

    describe("With a calendar that answers with nothing while Home Assistant starts, twice, during a Vacation", () => {
      it("goes on with the Vacation", async () => {
        const ha = createStubHaLink();
        const event = { ...SKI, from: T - DAY_MS };
        const lost = T - 2 * HOUR;
        ha.setPresence(presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, lost));
        ha.setCalendar(calendarOf([event], T));
        const rig = await boot({ seed, ha });
        await rig.advance(HOUR);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "vacation", reason: "planned" });
        const show = async (reading: CalendarReading): Promise<void> => {
          ha.setCalendar(reading);
          ha.emit({ kind: "changed" });
          await rig.advance(EVENT_DEBOUNCE_MS);
        };
        for (let restart = 0; restart < 2; restart += 1) {
          await show(calendarOf([event], undefined, "unknown"));
          await show(calendarOf([event], undefined));
          await show(calendarOf([], rig.clock.nowMs()));
          await rig.advance(20 * MINUTE);
        }
        expect(rig.rt.snapshot().houseMode).toMatchObject({
          mode: "vacation",
          calendar: { event },
        });
      });
    });
  });

  describe("snapshot (rooms)", () => {
    const WINDOW = "binary_sensor.bedroom_window";
    const DOOR = "binary_sensor.hall_door";

    describe("With a window contact and an inner_door contact open in HA, the door at 30 %", () => {
      async function doors(): Promise<Snapshot> {
        const ha = createStubHaLink();
        ha.setContact(DOOR, { open: true, changedAt: T, lastOpen: true, lastAt: T });
        ha.setContact(WINDOW, { open: false, changedAt: T, lastOpen: false, lastAt: T });
        ha.setContactBattery(DOOR, 30);
        ha.setEntityName(DOOR, "Hall door");
        ha.setEntityName(WINDOW, "Bedroom window");
        const rig = await boot({
          devices: [trvzb(A)],
          seed: {
            config: raw({ rooms: [{ valves: [A], contacts: [WINDOW], innerDoors: [DOOR] }] }),
            ledger: [record(A)],
          },
          ha,
        });
        await rig.advance(TICK_INTERVAL_MS);
        return rig.rt.snapshot();
      }

      it("gives the room both contacts with their roles", async () => {
        expect((await doors()).rooms[0]?.contacts).toEqual([
          { ref: `ha:${WINDOW}`, role: "window" },
          { ref: `ha:${DOOR}`, role: "inner_door" },
        ]);
      });

      it("reads the inner door's state and battery", async () => {
        expect((await doors()).contacts).toContainEqual({
          contactId: `ha:${DOOR}`,
          ref: `ha:${DOOR}`,
          open: true,
          battery: 30,
        });
      });

      it("names both contacts in entityNames", async () => {
        expect((await doors()).entityNames).toMatchObject({
          [DOOR]: "Hall door",
          [WINDOW]: "Bedroom window",
        });
      });
    });

    describe("With a room sensor HA names Living temperature", () => {
      it("names it in entityNames and gives the room the sensor with its weight", async () => {
        const ha = createStubHaLink();
        haSensor(ha, "sensor.living_t", 21, T);
        ha.setEntityName("sensor.living_t", "Living temperature");
        const rig = await boot({
          seed: managedSeed([A], ["ha:sensor.living_t"]),
          ha,
        });
        const snapshot = rig.rt.snapshot();
        expect(snapshot.entityNames["sensor.living_t"]).toBe("Living temperature");
        expect(snapshot.rooms[0]?.sensors).toEqual([{ ref: "ha:sensor.living_t", weight: 1 }]);
      });
    });

    describe("With an armed network whose output HA names Test heat is unavailable", () => {
      it("names the problem's entity in entityNames", async () => {
        const stub = createStubHaLink();
        stub.setHeatOutput(HEAT_OUTPUT, "unavailable");
        stub.setEntityName(HEAT_OUTPUT, "Test heat");
        haSensor(stub, LIVING_SENSOR, 21, T);
        const rig = await boot({ seed: heatSeed(), ha: stub });
        await inSync(rig, [A]);
        await rig.advance(TICK_INTERVAL_MS);
        const snapshot = rig.rt.snapshot();
        expect(snapshot.problems.map((p) => p.subject)).toContainEqual({
          kind: "entity",
          id: HEAT_OUTPUT,
        });
        expect(snapshot.entityNames[HEAT_OUTPUT]).toBe("Test heat");
      });
    });

    describe("With a room entry with limits 17–24, override_max_h 6 and house_modes ignore", () => {
      it("gives the room those limits, 6 h as overrideMaxMs and houseModes ignore", async () => {
        const config = raw();
        const document = {
          ...config,
          rooms: {
            living: { limits: { min_c: 17, max_c: 24 }, override_max_h: 6, house_modes: "ignore" },
          },
        } as RawConfig;
        housesOf.set(document, DEFAULT_HOUSE);
        const rig = await boot({ seed: { config: document, ledger: [record(A)] } });
        expect(rig.rt.snapshot().rooms[0]).toMatchObject({
          limits: { minC: 17, maxC: 24 },
          overrideMaxMs: 6 * HOUR,
          houseModes: "ignore",
        });
      });
    });

    describe("With valve A showing temperature_sensor_select remote_temperature", () => {
      it("gives its device sensorSource external", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.say(A, "a-remote", trvzbMessage("a-remote", "remote_temperature"));
        await rig.advance(1000);
        const device = rig.rt.snapshot().devices.find((d) => d.deviceId === A);
        expect(device?.sensorSource).toBe("external");
      });
    });

    describe("With valve A showing temperature_sensor_select local_temperature", () => {
      it("gives its device sensorSource internal", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.say(A, "a-local", trvzbMessage("a-local", "local_temperature"));
        await rig.advance(1000);
        const device = rig.rt.snapshot().devices.find((d) => d.deviceId === A);
        expect(device?.sensorSource).toBe("internal");
      });
    });

    describe("With a managed room on its schedule", () => {
      it("gives the room the nextChangeEndAt a set_target until the next change then saves", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await inSync(rig, [A]);
        const shown = rig.rt.snapshot().rooms[0]?.nextChangeEndAt;
        expect(shown).toBeTypeOf("number");
        await rig.rt.roomCommand(
          "living",
          {
            kind: "set_target",
            celsius: 22,
            end: { rule: "next_change", durationMs: undefined, until: undefined },
          },
          API,
        );
        await rig.advance(TICK_INTERVAL_MS);
        const saved = rig.rt.snapshot().rooms[0]?.status?.thermostat;
        expect(saved?.kind === "override" ? saved.endsAt : undefined).toBe(shown);
      });
    });

    describe("With a room that is not managed", () => {
      it("leaves nextChangeEndAt undefined", async () => {
        const rig = await boot({
          seed: { config: raw({ schedules: false }), ledger: [record(A)] },
        });
        expect(rig.rt.snapshot().rooms[0]?.nextChangeEndAt).toBeUndefined();
      });
    });
  });

  describe("roomCommand", () => {
    describe("With set_target 22 for a managed room", () => {
      async function overridden(): Promise<Rig> {
        const rig = await boot({ seed: managedSeed([A]) });
        await inSync(rig, [A]);
        await rig.rt.roomCommand("living", setTarget(22), API);
        // The room settles for THERMOSTAT_SETTLE_MS; the next tick writes the valve.
        await rig.advance(TICK_INTERVAL_MS);
        return rig;
      }

      it("state.json holds the override before the first valve publish", async () => {
        const rig = await overridden();
        const first = firstThermostatWrite(rig, A);
        expect(first).toBeGreaterThanOrEqual(0);
        expect(rig.z2m.attempts()[first]?.payload).toEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 22,
        });
        const saved = rig.stores.stateSaves.find(
          (save) => save.state.rooms.get("living")?.kind === "override",
        );
        expect(saved?.sends).toBeLessThanOrEqual(first);
        expect(savedRooms(rig)).toMatchObject({ living: { kind: "override", target: 22 } });
      });

      it("the snapshot's room status shows the override", async () => {
        const rig = await overridden();
        expect(roomStatus(rig, "living")?.thermostat).toMatchObject({
          kind: "override",
          target: 22,
          origin: API,
        });
      });
    });

    describe("With an unknown room", () => {
      it("rejects with ChangeRefused room_unknown and nothing is saved", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await inSync(rig, [A]);
        const saves = rig.stores.stateCalls.length;
        const error = await rejectionOf(rig.rt.roomCommand("attic", setTarget(22), API));
        expect(error).toBeInstanceOf(ChangeRefused);
        expect(codeOf(error)).toBe("room_unknown");
        expect(rig.stores.stateCalls.length).toBe(saves);
      });
    });

    describe("With the state unreadable", () => {
      it("rejects with ChangeRefused state_unreadable", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), state: "unreadable" } });
        await inSync(rig, [A]);
        const error = await rejectionOf(rig.rt.roomCommand("living", setTarget(22), API));
        expect(error).toBeInstanceOf(ChangeRefused);
        expect(codeOf(error)).toBe("state_unreadable");
      });
    });

    describe("With the state save and its mark failing", () => {
      it("rejects, store_write_failed for state shows, no valve is written", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await inSync(rig, [A]);
        // The command's save, and that of the tick after it.
        holdState(rig, 2);
        const error = await rejectionOf(rig.rt.roomCommand("living", setTarget(22), API));
        expect(codeOf(error)).toBe("io_failed");
        expect(rig.rt.snapshot().problems).toContainEqual(
          expect.objectContaining({
            kind: "store_write_failed",
            data: { store: "state", writes: "held" },
          }),
        );
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(firstThermostatWrite(rig, A)).toBe(-1);
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
      });
    });
  });

  describe("roomChoice", () => {
    describe("With override_end manual", () => {
      async function chosen(): Promise<Rig> {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.roomChoice("living", { kind: "override_end", rule: "manual" });
        return rig;
      }

      it("config.json's revision rises and the entry holds manual", async () => {
        const rig = await chosen();
        const saved = storedFromRaw(readJson(path.join(rig.dataDir, "config.json")).data);
        expect(saved.revision).toBe(2);
        expect(saved.config.rooms.get("living")?.overrideEnd).toBe("manual");
      });

      it("haChanges lists an override_end item", async () => {
        const rig = await chosen();
        expect(rig.rt.snapshot().haChanges.flatMap((change) => change.items)).toContainEqual(
          expect.objectContaining({ kind: "override_end", areaId: "living", rule: "manual" }),
        );
      });
    });

    describe("With the schedule the room already has", () => {
      it("no save", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.roomChoice("living", { kind: "schedule", scheduleId: "main" });
        expect(rig.stores.calls).toEqual([]);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });
  });

  describe("houseChildLock", () => {
    describe("With a readable config", () => {
      it("saves a new revision with settings.childLock set", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.houseChildLock("always");
        const saved = storedFromRaw(readJson(path.join(rig.dataDir, "config.json")).data);
        expect(saved.revision).toBe(2);
        expect(saved.config.settings.childLock).toBe("always");
      });

      it("ticks", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        expect(roomStatus(rig, "living")?.childLock).toBe("off");
        await rig.rt.houseChildLock("always");
        expect(roomStatus(rig, "living")?.childLock).toBe("always");
      });
    });

    describe("With the same value", () => {
      it("saves nothing", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.houseChildLock("off");
        expect(rig.stores.calls).toEqual([]);
        expect(rig.rt.snapshot().revision).toBe(1);
      });
    });

    describe("With an unreadable config", () => {
      it("refuses with config_unreadable", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        const error = await rejectionOf(rig.rt.houseChildLock("always"));
        expect(error).toBeInstanceOf(ChangeRefused);
        expect(codeOf(error)).toBe("config_unreadable");
      });
    });
  });

  describe("entities", () => {
    describe("With the HA link up", () => {
      it("lists the matching entities with their area's name", async () => {
        const ha = createStubHaLink();
        ha.setAreas([{ areaId: "hall", name: "Hall", ignored: false }]);
        ha.setEntities([
          {
            entityId: "binary_sensor.hall_window",
            name: "Hall window",
            areaId: "hall",
            state: "off",
            deviceClass: "window",
          },
          {
            entityId: "binary_sensor.motion",
            name: "Motion",
            areaId: undefined,
            state: undefined,
            deviceClass: "motion",
          },
          {
            entityId: "sensor.hall",
            name: "Hall temperature",
            areaId: "hall",
            state: "20.5",
            deviceClass: "temperature",
          },
        ]);
        const rig = await boot({ seed: managedSeed([A]), ha });
        expect(
          rig.rt.entities({ domain: "binary_sensor", deviceClass: ["window", "motion"] }),
        ).toEqual([
          {
            entityId: "binary_sensor.hall_window",
            name: "Hall window",
            areaId: "hall",
            areaName: "Hall",
            state: "off",
            deviceClass: "window",
          },
          { entityId: "binary_sensor.motion", name: "Motion", deviceClass: "motion" },
        ]);
      });
    });

    describe("With the HA link down", () => {
      it("throws ha_link_missing", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.ha?.setState("down");
        expect(() => rig.rt.entities({ domain: undefined, deviceClass: undefined })).toThrow(
          expect.objectContaining({ code: "ha_link_missing" }),
        );
      });
    });

    describe("With no HA link", () => {
      it("throws ha_link_missing", async () => {
        const rig = await boot({ seed: managedSeed([A]), ha: null });
        expect(() => rig.rt.entities({ domain: undefined, deviceClass: undefined })).toThrow(
          expect.objectContaining({ code: "ha_link_missing" }),
        );
      });
    });
  });

  describe("notifyServices", () => {
    describe("With the HA link up", () => {
      it("lists the push services, sorted", async () => {
        const ha = createStubHaLink();
        ha.setNotifyServices(new Set(["notify.tablet", "notify.phone"]));
        const rig = await boot({ seed: managedSeed([A]), ha });
        expect(rig.rt.notifyServices()).toEqual(["notify.phone", "notify.tablet"]);
      });
      it("lists none when Home Assistant has none", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        expect(rig.rt.notifyServices()).toEqual([]);
      });
    });

    describe("With the HA link down", () => {
      it("throws ha_link_missing", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.ha?.setState("down");
        expect(() => rig.rt.notifyServices()).toThrow(
          expect.objectContaining({ code: "ha_link_missing" }),
        );
      });
    });
  });

  describe("areas", () => {
    describe("With the HA link up", () => {
      it("lists Home Assistant's areas", async () => {
        const ha = createStubHaLink();
        ha.setAreas([{ areaId: "hall", name: "Hall", ignored: false }]);
        const rig = await boot({ seed: managedSeed([A]), ha });
        expect(rig.rt.areas()).toEqual([{ areaId: "hall", name: "Hall", ignored: false }]);
      });
    });

    describe("With the HA link down", () => {
      it("throws ha_link_missing", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.ha?.setState("down");
        expect(() => rig.rt.areas()).toThrow(expect.objectContaining({ code: "ha_link_missing" }));
      });
    });
  });

  /** Valve A managed in `living`; valve B listed, followed, and in no area. */
  async function withUnassigned(ha = createStubHaLink()): Promise<Rig> {
    const house = haSnapshot({ living: [A] });
    const snapshot: HaSnapshot = {
      ...house,
      valveAreas: new Map([...house.valveAreas, [B, null]]),
    };
    ha.setAreas([{ areaId: "living", name: "Area living", ignored: false }]);
    const rig = await boot({
      devices: [trvzb(A), trvzb(B)],
      seed: managedSeed([A]),
      snapshot,
      ha,
    });
    expect(rig.rt.snapshot().unassigned.map((u) => u.valveId)).toEqual([B]);
    return rig;
  }

  describe("addValve", () => {
    describe("With an unassigned valve and a room", () => {
      it("assigns the valve's device to the room's area", async () => {
        const rig = await withUnassigned();
        await rig.rt.addValve("living", B);
        expect(rig.ha?.areaAssignments()).toEqual([{ valveId: B, areaId: "living" }]);
      });
    });

    describe("With a valve that is already in a room", () => {
      it("refuses valve_not_unassigned and writes nothing", async () => {
        const rig = await withUnassigned();
        const error = await rejectionOf(rig.rt.addValve("living", A));
        expect(error).toMatchObject({ code: "valve_not_unassigned", data: { valveId: A } });
        expect(rig.ha?.areaAssignments()).toEqual([]);
      });
    });

    describe("With a room that does not exist", () => {
      it("refuses room_unknown and writes nothing", async () => {
        const rig = await withUnassigned();
        const error = await rejectionOf(rig.rt.addValve("attic", B));
        expect(error).toMatchObject({ code: "room_unknown", data: { roomId: "attic" } });
        expect(rig.ha?.areaAssignments()).toEqual([]);
      });
    });

    describe("With the HA link down", () => {
      it("refuses ha_link_missing and writes nothing", async () => {
        const rig = await withUnassigned();
        rig.ha?.setState("down");
        const error = await rejectionOf(rig.rt.addValve("living", B));
        expect(codeOf(error)).toBe("ha_link_missing");
        expect(rig.ha?.areaAssignments()).toEqual([]);
      });
    });

    describe("With Home Assistant refusing the write", () => {
      it("throws ha_write_failed with its code", async () => {
        const rig = await withUnassigned();
        rig.ha?.failRegistryWrites("not_found");
        const error = await rejectionOf(rig.rt.addValve("living", B));
        expect(error).toMatchObject({ code: "ha_write_failed", data: { code: "not_found" } });
      });
    });
  });

  describe("addRoom", () => {
    describe("With a name", () => {
      it("creates the area, then assigns the valve to it", async () => {
        const ha = createStubHaLink();
        const order: string[] = [];
        const create = ha.createArea.bind(ha);
        const assign = ha.assignValveArea.bind(ha);
        const rig = await withUnassigned({
          ...ha,
          createArea: (name) => {
            order.push(`create ${name}`);
            return create(name);
          },
          assignValveArea: (valveId, areaId) => {
            order.push(`assign ${valveId} ${areaId}`);
            return assign(valveId, areaId);
          },
        });
        await rig.rt.addRoom({ name: "Study" }, B);
        expect(order).toEqual(["create Study", `assign ${B} study`]);
        expect(ha.createdAreas()).toEqual(["Study"]);
        expect(ha.areaAssignments()).toEqual([{ valveId: B, areaId: "study" }]);
      });
    });

    describe("With an areaId HA has", () => {
      it("assigns the valve to that area and creates none", async () => {
        const rig = await withUnassigned();
        rig.ha?.setAreas([
          { areaId: "living", name: "Area living", ignored: false },
          { areaId: "study", name: "Study", ignored: false },
        ]);
        await rig.rt.addRoom({ areaId: "study" }, B);
        expect(rig.ha?.createdAreas()).toEqual([]);
        expect(rig.ha?.areaAssignments()).toEqual([{ valveId: B, areaId: "study" }]);
      });
    });

    describe("With an areaId HA does not have", () => {
      it("refuses area_unknown", async () => {
        const rig = await withUnassigned();
        const error = await rejectionOf(rig.rt.addRoom({ areaId: "attic" }, B));
        expect(error).toMatchObject({ code: "area_unknown", data: { areaId: "attic" } });
        expect(rig.ha?.areaAssignments()).toEqual([]);
      });
    });

    describe("With a valve that is already in a room", () => {
      it("refuses valve_not_unassigned and writes nothing", async () => {
        const rig = await withUnassigned();
        const error = await rejectionOf(rig.rt.addRoom({ name: "Study" }, A));
        expect(error).toMatchObject({ code: "valve_not_unassigned", data: { valveId: A } });
        expect(rig.ha?.createdAreas()).toEqual([]);
        expect(rig.ha?.areaAssignments()).toEqual([]);
      });
    });

    describe("With the HA link down", () => {
      it("refuses ha_link_missing and writes nothing", async () => {
        const rig = await withUnassigned();
        rig.ha?.setState("down");
        const error = await rejectionOf(rig.rt.addRoom({ name: "Study" }, B));
        expect(codeOf(error)).toBe("ha_link_missing");
        expect(rig.ha?.createdAreas()).toEqual([]);
      });
    });

    describe("With no HA link", () => {
      it("refuses ha_link_missing", async () => {
        const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A]), ha: null });
        const error = await rejectionOf(rig.rt.addRoom({ name: "Study" }, B));
        expect(codeOf(error)).toBe("ha_link_missing");
      });
    });

    describe("With the area created but the assignment refused", () => {
      it("throws ha_write_failed and leaves the created area (reported in the error data as areaId)", async () => {
        const ha = createStubHaLink();
        const rig = await withUnassigned({
          ...ha,
          assignValveArea: () =>
            Promise.reject(new HeatmasterError("ha_write_failed", { code: "timeout" })),
        });
        const error = await rejectionOf(rig.rt.addRoom({ name: "Study" }, B));
        expect(error).toMatchObject({
          code: "ha_write_failed",
          data: { code: "timeout", areaId: "study" },
        });
        expect(ha.createdAreas()).toEqual(["Study"]);
        expect(ha.areas()).toContainEqual({ areaId: "study", name: "Study", ignored: false });
      });
    });
  });

  describe("resetThermostats", () => {
    describe("With the state unreadable", () => {
      it("every room follows its schedule and the problem clears", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), state: "unreadable" } });
        await inSync(rig, [A]);
        expect(problemKinds(rig.rt.snapshot())).toContain("state_unreadable");
        await rig.rt.resetThermostats();
        expect(problemKinds(rig.rt.snapshot())).not.toContain("state_unreadable");
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
      });
    });

    describe("With the state unreadable and a valve in heat 23", () => {
      it("the valve is written auto in the next tick and nothing is adopted", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), state: "unreadable" } });
        await inSyncWith(rig, [A], heatMessage);
        expect(firstThermostatWrite(rig, A)).toBe(-1);
        await rig.rt.resetThermostats();
        const first = firstThermostatWrite(rig, A);
        expect(rig.z2m.attempts()[first]?.payload).toEqual({ system_mode: "auto" });
        expect(savedRooms(rig)).toEqual({});
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
      });
    });

    describe("With the state readable", () => {
      it("rejects with HeatmasterError state_readable", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const error = await rejectionOf(rig.rt.resetThermostats());
        expect(error).toBeInstanceOf(HeatmasterError);
        expect(codeOf(error)).toBe("state_readable");
      });
    });
  });

  describe("tick", () => {
    /** Valves A and B in the living room, in sync, the room on its schedule. */
    async function twoValves(): Promise<Rig> {
      const rig = await boot({ devices: [trvzb(A), trvzb(B)], seed: managedSeed([A, B]) });
      await inSync(rig, [A, B]);
      return rig;
    }

    /** Someone sets valve A to heat 23 °C; the debounced tick runs. */
    async function knob(rig: Rig): Promise<void> {
      rig.say(A, "a-knob", heatMessage("a-knob"));
      await rig.advance(1000);
    }

    describe("With an adopted knob change", () => {
      it("state.json holds the override before the other valve is written", async () => {
        const rig = await twoValves();
        await knob(rig);
        await rig.advance(TICK_INTERVAL_MS);
        const first = firstThermostatWrite(rig, B);
        expect(rig.z2m.attempts()[first]?.payload).toEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 23,
        });
        const saved = rig.stores.stateSaves.find(
          (save) => save.state.rooms.get("living")?.kind === "override",
        );
        expect(saved?.sends).toBeLessThanOrEqual(first);
        expect(savedRooms(rig)).toMatchObject({
          living: { kind: "override", target: 23, origin: { source: "valve", valve_id: A } },
        });
      });
    });

    describe("With the state save and its mark failing after an adopted knob change", () => {
      it("no valve is written and the runtime's thermostats are unchanged", async () => {
        const rig = await twoValves();
        const before = stateText(rig);
        holdState(rig, 99);
        await knob(rig);
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(rig.stores.stateCalls).toContain("state.fail");
        expect(firstThermostatWrite(rig, B)).toBe(-1);
        expect(stateText(rig)).toBe(before);
        expect(tickWorlds.at(-1)?.thermostats?.rooms.get("living")).toBeUndefined();
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
      });

      it("the next tick adopts the same change again and saves it before any write", async () => {
        const rig = await twoValves();
        holdState(rig, 1);
        await knob(rig);
        expect(rig.stores.stateCalls.at(-1)).toBe("state.fail");
        await rig.advance(2 * TICK_INTERVAL_MS);
        const first = firstThermostatWrite(rig, B);
        expect(rig.z2m.attempts()[first]?.payload).toEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 23,
        });
        const saved = rig.stores.stateSaves.find(
          (save) => save.state.rooms.get("living")?.kind === "override",
        );
        expect(saved?.sends).toBeLessThanOrEqual(first);
        expect(savedRooms(rig)).toMatchObject({
          living: { kind: "override", target: 23, origin: { source: "valve", valve_id: A } },
        });
      });
    });

    /** A in sync and B waiting to join the living room until it is first heard. */
    async function bWaiting(): Promise<Rig> {
      const rig = await boot({
        devices: [trvzb(A), trvzb(B)],
        house: { living: [A, B] },
        seed: { config: raw(), ledger: [record(A)] },
      });
      await inSync(rig, [A]);
      expect(rig.rt.snapshot().memberships[B]).toBe("pending");
      return rig;
    }

    describe("With the ledger save failing in the tick that adopts a knob change", () => {
      /** B is heard and A turned in one tick, whose ledger save (B's join) fails. */
      async function failedJoin(): Promise<Rig & { sent: number }> {
        const rig = await bWaiting();
        const sent = rig.z2m.attempts().length;
        rig.stores.fail.ledger = 1;
        rig.say(B, "b-1");
        await knob(rig);
        expect(rig.stores.calls).toContain("ledger.fail");
        return Object.assign(rig, { sent });
      }

      it("the change is saved in that tick, and nothing is sent to the joining valve", async () => {
        const rig = await failedJoin();
        expect(savedRooms(rig)).toMatchObject({ living: { kind: "override", target: 23 } });
        expect(rig.rt.snapshot().memberships[B]).toBe("pending");
        const attempts = rig.z2m.attempts().slice(rig.sent);
        expect(attempts.filter((send) => send.deviceId === B)).toEqual([]);
      });

      it("the next tick joins the valve and keeps the change", async () => {
        const rig = await failedJoin();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
        expect(savedRooms(rig)).toMatchObject({
          living: { kind: "override", target: 23, origin: { source: "valve", valve_id: A } },
        });
      });
    });

    describe("With a valve joining and the state save and its mark failing in that tick", () => {
      it("the next tick still takes the valve over and adopts nothing", async () => {
        const rig = await bWaiting();
        holdState(rig, 1);
        rig.say(B, "b-1", heatMessage("b-1"));
        await rig.advance(1000);
        expect(rig.stores.calls).toContain("ledger.save");
        expect(rig.stores.stateCalls.at(-1)).toBe("state.fail");
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
        rig.say(B, "b-2", heatMessage("b-2"));
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(savedRooms(rig)).toEqual({});
        expect(savedValves(rig)[B]).toMatchObject({ room: "living" });
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
        const first = firstThermostatWrite(rig, B);
        expect(rig.z2m.attempts()[first]?.payload).toEqual({ system_mode: "auto" });
      });
    });

    describe("With the state save and its mark failing while another valve has a push and a schedule write due", () => {
      /**
       * Valve A (living, with a room sensor) and valve B (office) while writes are held: B in sync
       * and its room overridden at 22, A heard twice, its days not written, the sensor fresh. The
       * release's tick pushes to A, writes A's days, and its state save (B's write) fails.
       */
      async function released(): Promise<
        Rig & { memoryBefore: Record<string, unknown> | undefined; roomsBefore: unknown }
      > {
        const ha = createStubHaLink();
        const rig = await boot({
          ha,
          devices: [trvzb(A), trvzb(B)],
          seed: {
            config: raw({
              rooms: [
                { valves: [A], sensors: [ROOM_SENSOR] },
                { id: "office", valves: [B] },
              ],
            }),
            ledger: [record(A, "external"), record(B)],
          },
        });
        await inSync(rig, [B]);
        rig.say(B, "b-4", trvzbMessage("b-4", "local_temperature", DAYS_ECHO));
        await rig.rt.setHold(true);
        rig.say(A, "a-1", trvzbMessage("a-1", "external"));
        await rig.advance(1000);
        rig.say(A, "a-2", trvzbMessage("a-2", "external"));
        await rig.advance(1000);
        await rig.rt.roomCommand("office", setTarget(22), API);
        await rig.advance(2 * THERMOSTAT_SETTLE_MS);
        haSensor(ha, "sensor.living", 19.6, rig.clock.nowMs());
        const memoryBefore = rig.memory(B);
        const roomsBefore = rig.rt.snapshot().rooms;
        holdState(rig, 99);
        await rig.rt.setHold(false);
        return Object.assign(rig, { memoryBefore, roomsBefore });
      }
      const pushes = (rig: Rig): number =>
        sends(rig, A).filter((s) =>
          Object.hasOwn(s.payload as object, "external_temperature_input"),
        ).length;
      const dayWrites = (rig: Rig, valveId: string): number =>
        sends(rig, valveId).filter((s) =>
          Object.hasOwn(s.payload as object, "weekly_schedule_monday"),
        ).length;

      it("the push and the schedule write go out; only mode and setpoint writes are dropped", async () => {
        const rig = await released();
        expect(pushes(rig)).toBe(1);
        expect(dayWrites(rig, A)).toBe(1);
        expect(firstThermostatWrite(rig, B)).toBe(-1);
        expect(rig.logged.find((line) => line.message === "an effect failed")?.data).toMatchObject({
          unsent: [],
          held: [B],
        });
      });

      it("no resync_requested for the held valves, no schedule rewrite, and no setting_not_holding after three ticks", async () => {
        const rig = await released();
        rig.say(A, "a-3", trvzbMessage("a-3", "external", DAYS_ECHO));
        await rig.advance(3 * TICK_INTERVAL_MS);
        expect(rig.marks(B)).toEqual({});
        expect(dayWrites(rig, A)).toBe(1);
        expect(dayWrites(rig, B)).toBe(1);
        expect(firstThermostatWrite(rig, B)).toBe(-1);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("setting_not_holding");
      });

      it("each held valve's tokens are as before the tick", async () => {
        const rig = await released();
        const tokensOf = (memory: Record<string, unknown> | undefined): unknown[] => [
          memory?.tokens,
          memory?.tokensAt,
          memory?.lastWriteAt,
        ];
        expect(tokensOf(rig.memory(B))).toEqual(tokensOf(rig.memoryBefore));
        expect((rig.memory(B)?.writes24h as Record<string, number>).thermostat).toBe(0);
      });

      it("the pushed valve is not pushed again in the next tick", async () => {
        const rig = await released();
        await rig.advance(TICK_INTERVAL_MS);
        expect(pushes(rig)).toBe(1);
      });

      it("the snapshot shows the state before the failed save", async () => {
        const rig = await released();
        expect(rig.rt.snapshot().rooms).toEqual(rig.roomsBefore);
      });
    });

    describe("With the ledger save failing in a tick that also publishes a thermostat write", () => {
      it("the publish goes out to the valve that does not rest on it", async () => {
        const rig = await bWaiting();
        await rig.rt.roomCommand("living", setTarget(22), API);
        // The ticks already asked for run while the room settles; B's tick is the first after it.
        await rig.advance(1000);
        await rig.advance(THERMOSTAT_SETTLE_MS - 2000);
        expect(firstThermostatWrite(rig, A)).toBe(-1);
        rig.stores.fail.ledger = 1;
        rig.say(B, "b-1");
        await rig.advance(1000);
        expect(rig.stores.calls).toContain("ledger.fail");
        expect(modeWrites(rig)).toEqual([{ system_mode: "heat", occupied_heating_setpoint: 22 }]);
        expect(rig.marks(A)).toEqual({});
      });
    });

    describe("With a sent write's at and a since later than the clock at start (the clock went back)", () => {
      it("both are clamped to now in the first tick's world", async () => {
        const later = T + HOUR;
        const state: ThermostatState = {
          ...EMPTY_THERMOSTAT_STATE,
          rooms: new Map([
            [
              "living",
              {
                kind: "override",
                target: 22,
                preset: undefined,
                rule: "manual",
                endsAt: undefined,
                origin: API,
                since: later,
              },
            ],
          ]),
          valves: new Map([
            [
              A,
              {
                roomId: "living",
                confirmed: { mode: "auto", setpoint: undefined, scheduled: true },
                sent: [
                  {
                    wanted: { mode: "heat", setpoint: 22, scheduled: false },
                    at: later,
                    from: { mode: "auto", setpoint: 17 },
                  },
                ],
                week: undefined,
                written: undefined,
                previous: undefined,
              },
            ],
          ]),
          windows: new Map(),
        };
        await boot({ seed: { ...managedSeed([A]), state } });
        const world = tickWorlds[0];
        expect(world?.now.epochMilliseconds).toBe(T);
        expect(world?.thermostats?.rooms.get("living")).toMatchObject({ since: T });
        expect(world?.thermostats?.valves.get(A)?.sent[0]?.at).toBe(T);
      });
    });

    describe("With a weather source at 14 °C for a day in autumn_spring", () => {
      /** 16 Nov is in autumn_spring; the source has read 14 °C since a day ago. */
      async function warmDay(): Promise<Rig> {
        const ha = createStubHaLink();
        const dayAgo = T - 24 * HOUR;
        ha.setOutdoor({
          samples: [{ celsius: 14, at: dayAgo }],
          state: "available",
          since: dayAgo,
          watchedAt: dayAgo,
        });
        const rig = await boot({ seed: outdoorSeed(), ha });
        await inSync(rig, [A]);
        await rig.advance(TICK_INTERVAL_MS);
        return rig;
      }

      it("saves the gate closed", async () => {
        const rig = await warmDay();
        expect(savedSeason(rig).gate).toMatchObject({ state: "closed" });
      });

      it("publishes freeze protection to the room's valve", async () => {
        const rig = await warmDay();
        expect(sends(rig, A).map((send) => send.payload)).toContainEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 7,
        });
      });
    });

    describe("With HA down at start", () => {
      async function downAtStart(): Promise<Rig> {
        const ha = createStubHaLink();
        ha.setState("down");
        const rig = await boot({ seed: outdoorSeed(), ha });
        await rig.advance(5 * TICK_INTERVAL_MS);
        return rig;
      }

      it("reads the outdoor source as unknown", async () => {
        await downAtStart();
        expect(tickWorlds.at(-1)?.outdoor?.state).toBe("unknown");
      });

      it("raises no outdoor problem", async () => {
        const rig = await downAtStart();
        expect(problemKinds(rig.rt.snapshot())).not.toContain("outdoor_unavailable");
        expect(problemKinds(rig.rt.snapshot())).not.toContain("outdoor_source_missing");
      });
    });

    describe("With trackers configured and both not_home for 30 min", () => {
      /** Both left an hour ago; the valve in sync; 31 min pass. */
      async function bothAway(seed = houseSeed(), ha = createStubHaLink()): Promise<Rig> {
        ha.setPresence(presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - HOUR));
        const rig = await boot({ devices: [trvzb(A)], seed, ha });
        await inSync(rig, [A]);
        await rig.advance(31 * MINUTE);
        return rig;
      }

      it("saves the house away in state.json", async () => {
        const rig = await bothAway();
        expect(savedHouse(rig)).toMatchObject({ mode: "away", reason: "presence" });
      });

      it("publishes the Away hold", async () => {
        const rig = await bothAway();
        expect(sends(rig, A).map((send) => send.payload)).toContainEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 17,
        });
      });
    });

    describe("With notify on when away starts", () => {
      it.each([
        [
          "en",
          "Away",
          "Everyone has left. Rooms are lowered to the Away target. Set House mode to Home to cancel.",
        ],
        [
          "ru",
          "Никого нет дома",
          "Все ушли. Комнаты переведены на температуру «Нет дома». Чтобы отменить, выберите режим «Дома».",
        ],
      ] as const)(
        "calls ha.notify with heatmaster_away in the house language (%s)",
        async (language, title, message) => {
          const ha = createStubHaLink();
          ha.setPresence(presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - HOUR));
          const rig = await boot({
            devices: [trvzb(A)],
            seed: houseSeed({ notify: true, language }),
            ha,
          });
          await inSync(rig, [A]);
          await rig.advance(31 * MINUTE);
          expect(ha.notices()).toEqual([
            { service: "create", id: "heatmaster_away", title, message },
          ]);
        },
      );
    });

    describe("When away ends", () => {
      it("calls ha.dismiss with heatmaster_away", async () => {
        const ha = createStubHaLink();
        ha.setPresence(presenceOf({ [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" }, T - HOUR));
        const rig = await boot({ devices: [trvzb(A)], seed: houseSeed({ notify: true }), ha });
        await inSync(rig, [A]);
        await rig.advance(31 * MINUTE);
        expect(savedHouse(rig).mode).toBe("away");
        const arrivedAt = rig.clock.nowMs();
        ha.setPresence(presenceOf({ [IGOR_REF]: "home", [YULIA_REF]: "not_home" }, arrivedAt));
        ha.emit({ kind: "changed" });
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(ha.notices().at(-1)).toEqual({ service: "dismiss", id: "heatmaster_away" });
      });
    });

    describe("With a sitter's keep-home switch on inside a planned range and the link lost for 11 min", () => {
      it("keeps the house home", async () => {
        const ha = createStubHaLink();
        const away = { [IGOR_REF]: "not_home", [YULIA_REF]: "not_home", [SITTER_REF]: "on" };
        ha.setPresence(presenceOf(away, T - HOUR));
        const rig = await boot({ devices: [trvzb(A)], seed: houseSeed({ keepHome: true }), ha });
        await rig.rt.vacationCommand({ from: T, until: T + 7 * 24 * HOUR });
        expect(savedHouse(rig)).toMatchObject({ mode: "home", reason: "keep_home" });
        // The link keeps the last readings through the loss, the switch's `on` among them.
        ha.setPresence(presenceOf(away, T - HOUR, { up: false, lostAt: rig.clock.nowMs() }));
        await rig.advance(11 * MINUTE);
        expect(savedHouse(rig)).toMatchObject({ mode: "home", reason: "keep_home" });
      });
    });

    describe("With network a armed and demand turning on", () => {
      it("saves state.json before calling switchHeatOutput", async () => {
        const rig = await coldLiving();
        const seen: unknown[] = [];
        rig.stub.onSwitch(() => {
          seen.push(readJson(path.join(rig.dataDir, "state.json")).heat_outputs);
        });
        await inSync(rig, [A]);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ a: { on: true } });
      });

      it("calls switchHeatOutput with a's entity and on", async () => {
        const rig = await coldLiving();
        await inSync(rig, [A]);
        expect(rig.stub.switches()).toEqual([{ entityId: HEAT_OUTPUT, on: true }]);
      });

      it("gives the snapshot a on with reason demand", async () => {
        const rig = await coldLiving();
        await inSync(rig, [A]);
        expect(networkOf(rig.rt.snapshot(), "a")).toMatchObject({ on: true, reason: "demand" });
      });
    });

    describe("With the state save and its mark failing", () => {
      /** Network a off in its start hold; then the state file fails and valve A is heard. */
      async function unsaved(): Promise<Rig & { stub: StubHaLink; before: Snapshot["heat"] }> {
        const rig = await coldLiving();
        const before = rig.rt.snapshot().heat;
        expect(networkOf(rig.rt.snapshot(), "a")).toMatchObject({ on: false });
        holdState(rig, 99);
        await inSync(rig, [A]);
        expect(rig.stores.stateCalls).toContain("state.fail");
        return Object.assign(rig, { before });
      }

      it("does not call switchHeatOutput", async () => {
        const rig = await unsaved();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.stub.switches()).toEqual([]);
      });

      it("keeps the previous heat in the snapshot", async () => {
        const rig = await unsaved();
        expect(rig.rt.snapshot().heat).toEqual(rig.before);
      });
    });

    describe("With switchHeatOutput failing", () => {
      async function failing(): Promise<Rig & { stub: StubHaLink }> {
        const rig = await coldLiving();
        rig.stub.failSwitches("timeout");
        await inSync(rig, [A]);
        expect(rig.stub.switches()).toHaveLength(1);
        return rig;
      }

      it("logs a warning with the entity", async () => {
        const rig = await failing();
        await vi.waitFor(() => {
          expect(rig.logged).toContainEqual(
            expect.objectContaining({
              level: "warn",
              data: expect.objectContaining({ entity: HEAT_OUTPUT }) as unknown,
            }),
          );
        });
      });

      it("ticks on", async () => {
        const rig = await failing();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().tickedAt).toBe(rig.clock.nowMs());
        expect(problemKinds(rig.rt.snapshot())).not.toContain("tick_failed");
      });
    });
  });

  describe("setHeatNetworkArmed", () => {
    describe("With a readable config and network a", () => {
      it("saves a new revision with a armed", async () => {
        const rig = await heatRig({ armed: false });
        const before = rig.rt.exportConfig();
        await rig.rt.setHeatNetworkArmed("a", true);
        const after = rig.rt.exportConfig();
        expect(after.revision).toBe(before.revision + 1);
        expect(after.config.heat_networks).toMatchObject([{ id: "a", armed: true }, { id: "n" }]);
        expect(readJson(path.join(rig.dataDir, "config.json"))).toMatchObject({
          data: {
            revision: before.revision + 1,
            config: { heat_networks: [{ id: "a", armed: true }, { id: "n" }] },
          },
        });
      });

      it("ticks", async () => {
        const rig = await heatRig({ armed: false });
        const ticks = tickWorlds.length;
        await rig.rt.setHeatNetworkArmed("a", true);
        expect(tickWorlds.length).toBe(ticks + 1);
        expect(tickWorlds.at(-1)?.stored?.config.heatNetworks[0]?.armed).toBe(true);
      });
    });

    describe("With the same value", () => {
      it("saves nothing", async () => {
        const rig = await heatRig({ armed: true });
        const revision = rig.rt.snapshot().revision;
        rig.stores.calls.length = 0;
        await rig.rt.setHeatNetworkArmed("a", true);
        expect(rig.stores.calls).toEqual([]);
        expect(rig.rt.snapshot().revision).toBe(revision);
      });
    });

    describe("With network c, which does not exist", () => {
      it("refuses with heat_network_unknown", async () => {
        const rig = await heatRig();
        const error = await rejectionOf(rig.rt.setHeatNetworkArmed("c", true));
        expect(codeOf(error)).toBe("heat_network_unknown");
      });
    });

    describe("With arming a network without outputs", () => {
      it("refuses with heat_network_no_outputs", async () => {
        const rig = await heatRig();
        const error = await rejectionOf(rig.rt.setHeatNetworkArmed("n", true));
        expect(codeOf(error)).toBe("heat_network_no_outputs");
      });
    });

    describe("With an unreadable config", () => {
      it("refuses with config_unreadable", async () => {
        const rig = await boot({ seed: { config: "unreadable" } });
        const error = await rejectionOf(rig.rt.setHeatNetworkArmed("a", false));
        expect(codeOf(error)).toBe("config_unreadable");
      });
    });

    describe("With no config file", () => {
      it("refuses with config_missing", async () => {
        // A ledger record: not a fresh install, so no config is saved at the start.
        const rig = await boot({ seed: { ledger: [record(A)] } });
        const error = await rejectionOf(rig.rt.setHeatNetworkArmed("a", true));
        expect(codeOf(error)).toBe("config_missing");
      });
    });

    /**
     * Network a armed and off, its output switched on by hand; the disarm's save fails. Without
     * the forced disarm the armed network would switch the output off at once.
     */
    async function failedDisarm(): Promise<Rig & { stub: StubHaLink; error: unknown }> {
      const rig = await heatRig({ armed: true });
      rig.stub.setHeatOutput(HEAT_OUTPUT, "on");
      rig.stores.fail.config = 1;
      const error = await rejectionOf(rig.rt.setHeatNetworkArmed("a", false));
      return Object.assign(rig, { error });
    }

    describe("With a disarm and the save failing", () => {
      it("rejects", async () => {
        const rig = await failedDisarm();
        expect(codeOf(rig.error)).toBe("io_failed");
      });

      it("emits no setHeatOutput for a at the next tick", async () => {
        const rig = await failedDisarm();
        await rig.advance(2 * MINUTE);
        expect(rig.stub.switches()).toEqual([]);
        expect(readJson(path.join(rig.dataDir, "config.json"))).toMatchObject({
          data: { config: { heat_networks: [{ id: "a", armed: true }, { id: "n" }] } },
        });
      });
    });

    describe("With the forced disarm set, which the file does not hold", () => {
      it("store_write_failed shows until a save holds it", async () => {
        const rig = await failedDisarm();
        await rig.advance(2 * MINUTE);
        expect(problemKinds(rig.rt.snapshot())).toContain("store_write_failed");
        await rig.rt.setHeatNetworkArmed("a", false);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });
    });

    describe("With the forced disarm set and a later save succeeding", () => {
      it("clears the forced disarm", async () => {
        const rig = await failedDisarm();
        await rig.rt.setHeatNetworkArmed("a", false);
        await rig.rt.setHeatNetworkArmed("a", true);
        expect(rig.stub.switches()).toEqual([{ entityId: HEAT_OUTPUT, on: false }]);
      });
    });

    describe("With the forced disarm set and arming the network the file holds armed", () => {
      it("saves nothing and switches as armed again", async () => {
        const rig = await failedDisarm();
        rig.stores.calls.length = 0;
        await rig.rt.setHeatNetworkArmed("a", true);
        expect(rig.stores.calls).toEqual([]);
        expect(rig.stub.switches()).toEqual([{ entityId: HEAT_OUTPUT, on: false }]);
      });
    });
  });

  describe("seasonCommand", () => {
    describe("With summer", () => {
      it("saves the force in state.json", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const at = rig.clock.nowMs();
        await rig.rt.seasonCommand("summer");
        expect(savedSeason(rig).forced).toMatchObject({ season: "summer", at });
      });

      it("ticks", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const before = tickWorlds.length;
        await rig.rt.seasonCommand("summer");
        expect(tickWorlds.length).toBe(before + 1);
        expect(rig.rt.snapshot().season?.season).toBe("summer");
      });
    });

    describe("With the state save and its mark failing", () => {
      it("rejects", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        holdState(rig, 1);
        const error = await rejectionOf(rig.rt.seasonCommand("summer"));
        expect(codeOf(error)).toBe("io_failed");
      });

      it("keeps the season as it was", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        holdState(rig, 1);
        await rejectionOf(rig.rt.seasonCommand("summer"));
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().season).toMatchObject({
          season: "autumn_spring",
          forced: undefined,
        });
      });
    });
  });

  describe("houseModeCommand", () => {
    describe("With away", () => {
      it("saves the force", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const at = rig.clock.nowMs();
        await rig.rt.houseModeCommand("away");
        expect(savedHouse(rig).forced).toMatchObject({ mode: "away", at, rule: "change" });
      });

      it("saves the rule given with it", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await rig.rt.houseModeCommand("away", "cleared");
        expect(savedHouse(rig).forced).toMatchObject({ mode: "away", rule: "cleared" });
      });

      it("ticks", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const before = tickWorlds.length;
        await rig.rt.houseModeCommand("away");
        expect(tickWorlds.length).toBe(before + 1);
        expect(rig.rt.snapshot().houseMode?.mode).toBe("away");
      });
    });

    describe("With the state save and its mark failing", () => {
      it("rejects", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        holdState(rig, 1);
        const error = await rejectionOf(rig.rt.houseModeCommand("away"));
        expect(codeOf(error)).toBe("io_failed");
      });

      it("keeps the mode as it was", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        holdState(rig, 1);
        await rejectionOf(rig.rt.houseModeCommand("away"));
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "home", forced: undefined });
      });
    });
  });

  describe("vacationCommand", () => {
    describe("With a valid range", () => {
      it("saves the planned range", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const range = { from: T + HOUR, until: T + 3 * 24 * HOUR };
        await rig.rt.vacationCommand(range);
        expect(savedHouse(rig).planned).toEqual(range);
      });
    });

    describe("With an invalid range", () => {
      it("rejects with vacation_range_invalid", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        const error = await rejectionOf(
          rig.rt.vacationCommand({ from: T + HOUR, until: T + HOUR }),
        );
        expect(codeOf(error)).toBe("vacation_range_invalid");
      });
    });
  });

  describe("ignoreEventCommand", () => {
    describe("With an event taken", () => {
      it("dismisses it, and saves that", async () => {
        const event = { title: "Vacation in Rome", from: T + 24 * HOUR, until: T + 72 * HOUR };
        const ha = createStubHaLink();
        ha.setCalendar(calendarOf([event], T));
        const vacation = { end: "date" as const, calendar: CALENDAR_REF };
        const rig = await boot({ seed: houseSeed({ vacation }), ha });
        expect(rig.rt.snapshot().houseMode?.calendar?.event).toEqual(event);
        await rig.rt.ignoreEventCommand({ title: event.title, from: event.from });
        expect(rig.rt.snapshot().houseMode?.calendar).toBeUndefined();
        expect(savedHouse(rig).calendar).toMatchObject({ dismissed: [event] });
      });
    });

    describe("With two events, and the first one ignored twice", () => {
      const first = { title: "Vacation in Rome", from: T + 24 * HOUR, until: T + 72 * HOUR };
      const second = { title: "Vacation in Oslo", from: T + 96 * HOUR, until: T + 120 * HOUR };
      const twoEvents = async (): Promise<Rig> => {
        const ha = createStubHaLink();
        ha.setCalendar(calendarOf([first, second], T));
        const vacation = { end: "date" as const, calendar: CALENDAR_REF };
        return boot({ seed: houseSeed({ vacation }), ha });
      };
      it("changes nothing the second time: the other event stays taken", async () => {
        const rig = await twoEvents();
        await rig.rt.ignoreEventCommand(first);
        expect(rig.rt.snapshot().houseMode?.calendar?.event).toEqual(second);
        const saved = savedHouse(rig);
        await rig.rt.ignoreEventCommand(first);
        expect(rig.rt.snapshot().houseMode?.calendar?.event).toEqual(second);
        expect(savedHouse(rig)).toEqual(saved);
      });
      it("refuses vacation_event_changed for one that is not taken, and dismisses nothing", async () => {
        const rig = await twoEvents();
        const saved = savedHouse(rig);
        const error = await rejectionOf(rig.rt.ignoreEventCommand(second));
        expect(codeOf(error)).toBe("vacation_event_changed");
        expect(rig.rt.snapshot().houseMode?.calendar?.event).toEqual(first);
        expect(savedHouse(rig)).toEqual(saved);
      });
    });
  });

  /** Which marker files stand beside state.json. */
  function markers(rig: Rig): string[] {
    return ["state.ahead", "state.saved"].filter((name) =>
      existsSync(path.join(rig.dataDir, name)),
    );
  }

  /** From now on no save of the state works; the mark can be set. */
  function fillDisk(rig: Rig): void {
    rig.stores.fail.state = Number.POSITIVE_INFINITY;
  }

  const FILES = ["state", "ledger", "copy", "config", "pacing"] as const;

  /** From now on no file can be saved, as on a disk that is really full; the mark can be set. */
  function fillDiskForAll(rig: Rig): void {
    for (const file of FILES) rig.stores.fail[file] = Number.POSITIVE_INFINITY;
  }

  function freeDisk(rig: Rig): void {
    for (const file of FILES) rig.stores.fail[file] = 0;
  }

  /** The payloads of the mode and setpoint publishes to valve A, oldest first. */
  function modeWrites(rig: Rig): Record<string, unknown>[] {
    return sends(rig, A)
      .filter((send) => send.kind === "publish")
      .map((send) => send.payload as Record<string, unknown>)
      .filter(
        (payload) =>
          Object.hasOwn(payload, "system_mode") ||
          Object.hasOwn(payload, "occupied_heating_setpoint"),
      );
  }

  const EVERYBODY_OUT = { [IGOR_REF]: "not_home", [YULIA_REF]: "not_home" };
  const WEEK_NOW = { system_mode: "auto" };

  /**
   * Valve A in a house that went to Away by presence, saved, and shows the Away target; then the
   * disk is full.
   */
  async function savedAway(
    more: Pick<NonNullable<Parameters<typeof boot>[0]>, "devices" | "house" | "seed"> = {},
  ): Promise<Rig & { stub: StubHaLink }> {
    const stub = createStubHaLink();
    stub.setPresence(presenceOf(EVERYBODY_OUT, T - HOUR));
    const rig = await boot({ seed: houseSeed(), ...more, ha: stub });
    await inSync(rig, [A]);
    await rig.advance(31 * MINUTE);
    rig.say(A, "a-away", heatMessage("a-away", 17));
    await rig.advance(TICK_INTERVAL_MS);
    expect(savedHouse(rig).mode).toBe("away");
    expect(modeWrites(rig).at(-1)).toEqual({ system_mode: "heat", occupied_heating_setpoint: 17 });
    fillDisk(rig);
    return Object.assign(rig, { stub });
  }

  function comeHome(rig: Rig & { stub: StubHaLink }): void {
    const states = { ...EVERYBODY_OUT, [IGOR_REF]: "home" };
    rig.stub.setPresence(presenceOf(states, rig.clock.nowMs()));
    rig.stub.emit({ kind: "changed" });
  }

  /** Valve A in sync and the disk full, with a command's state kept in memory. */
  async function unsavedOverride(): Promise<Rig> {
    const rig = await boot({ seed: managedSeed([A]) });
    await inSync(rig, [A]);
    fillDisk(rig);
    await rig.rt.roomCommand("living", setTarget(22), API);
    return rig;
  }

  describe("a tick with a failing state save", () => {
    describe("With the house in Away and somebody coming home", () => {
      it("the state view shows Home", async () => {
        const rig = await savedAway();
        comeHome(rig);
        await rig.advance(EVENT_DEBOUNCE_MS);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "home" });
        expect(savedHouse(rig).mode).toBe("away");
      });

      it("the valves get the week's temperature", async () => {
        const rig = await savedAway();
        comeHome(rig);
        await rig.advance(TICK_INTERVAL_MS);
        expect(modeWrites(rig).at(-1)).toEqual(WEEK_NOW);
      });
    });

    describe("With the mark not set", () => {
      it("no mode or setpoint goes out before the rename is done", async () => {
        const rig = await savedAway();
        const before = modeWrites(rig).length;
        let release = (): void => undefined;
        rig.stores.gates.mark = new Promise((resolve) => {
          release = resolve;
        });
        comeHome(rig);
        const moved = rig.advance(TICK_INTERVAL_MS);
        await vi.waitFor(() => {
          expect(rig.stores.reached).toContain("mark");
        });
        expect(markers(rig)).toEqual(["state.saved"]);
        expect(modeWrites(rig)).toHaveLength(before);
        release();
        await moved;
        expect(markers(rig)).toEqual(["state.ahead"]);
        expect(modeWrites(rig).at(-1)).toEqual(WEEK_NOW);
      });
    });

    describe("With a rename that fails too", () => {
      it("keeps the earlier state and sends no mode or setpoint", async () => {
        const rig = await savedAway();
        holdState(rig, Number.POSITIVE_INFINITY);
        const before = modeWrites(rig).length;
        comeHome(rig);
        await rig.advance(5 * TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "away" });
        expect(modeWrites(rig)).toHaveLength(before);
      });
    });

    describe("With no change since the failed save", () => {
      it("tries the save again on the next tick", async () => {
        const rig = await unsavedOverride();
        await rig.advance(5 * MINUTE);
        const world = tickWorlds.at(-1)?.thermostats;
        const tries = rig.stores.stateCalls.length;
        await rig.advance(TICK_INTERVAL_MS);
        expect(tickWorlds.at(-1)?.thermostats).toBe(world);
        expect(rig.stores.stateCalls.slice(tries)).toEqual(["state.fail"]);
      });

      it("tries it also in a tick that fails", async () => {
        const rig = await unsavedOverride();
        tickFault.message = "broken";
        rig.stores.fail.state = 0;
        await rig.advance(TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).toContain("tick_failed");
        expect(savedRooms(rig)).toMatchObject({ living: { kind: "override", target: 22 } });
      });
    });

    describe("With many failures in a row", () => {
      it("logs the first one and the end, not each", async () => {
        const rig = await unsavedOverride();
        await rig.advance(5 * MINUTE);
        expect(
          rig.stores.stateCalls.filter((call) => call === "state.fail").length,
        ).toBeGreaterThan(9);
        rig.stores.fail.state = 0;
        await rig.advance(5 * MINUTE);
        const about = rig.logged.filter(
          ({ level, message }) =>
            message.includes("room states") || level === "error" || level === "warn",
        );
        expect(about.map(({ level }) => level)).toEqual(["error", "info"]);
        expect(about[0]?.data).toMatchObject({
          error: expect.stringContaining("io_failed") as unknown,
        });
      });
    });

    describe("With a mark that fails first and works at a later try", () => {
      it("logs that writes are held, that the state is in force, and the end, each once", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        await inSync(rig, [A]);
        fillDisk(rig);
        // Each command's save, and that of the tick after it.
        rig.stores.fail.mark = 6;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const refused = await rejectionOf(rig.rt.roomCommand("living", setTarget(22), API));
          expect(codeOf(refused)).toBe("io_failed");
        }
        await rig.rt.roomCommand("living", setTarget(22), API);
        await rig.advance(5 * MINUTE);
        rig.stores.fail.state = 0;
        await rig.advance(5 * MINUTE);
        const about = rig.logged.filter(({ message }) => message.includes("room states"));
        expect(about.map(({ message }) => message)).toEqual([
          "the mark of unsaved room states could not be set; valve writes are held",
          "the room states cannot be saved; they stay in force in memory only",
          "the room states are saved again",
        ]);
      });
    });

    const LINK = "heatmaster_problem_link_down_system_z2m";
    const creates = (rig: Rig, id: string): number =>
      (rig.ha?.notices() ?? []).filter((n) => n.service === "create" && n.id === id).length;

    describe("With a delivered notice", () => {
      it("counts the delivery once", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        fillDisk(rig);
        rig.z2m.setLink(false);
        await rig.advance(NOTICE_START_GRACE_MS + 20 * MINUTE);
        expect(creates(rig, LINK)).toBe(1);
        const given = tickWorlds.filter((world) =>
          world.noticeOutcomes.some((outcome) => outcome.id === LINK),
        );
        expect(given).toHaveLength(1);
        expect(tickWorlds.at(-1)?.thermostats?.notices.get("link_down:system:z2m")).toMatchObject({
          shownAt: expect.any(Number) as unknown,
        });
      });
    });

    describe("With an error that lasts longer than the notification delay", () => {
      it("store_write_failed for the state reaches the bell", async () => {
        const rig = await unsavedOverride();
        await rig.advance(NOTICE_START_GRACE_MS + 6 * MINUTE);
        expect(creates(rig, "heatmaster_problem_store_write_failed_system_heatmaster_state")).toBe(
          1,
        );
      });
    });

    describe("With the state in force in memory", () => {
      it("the problem does not say that writes are held", async () => {
        const rig = await unsavedOverride();
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().problems).toContainEqual(
          expect.objectContaining({ kind: "store_write_failed", data: { store: "state" } }),
        );
      });
    });

    describe("When the save works again", () => {
      async function recovered(): Promise<Rig> {
        const rig = await unsavedOverride();
        await rig.advance(TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).toContain("store_write_failed");
        expect(markers(rig)).toEqual(["state.ahead"]);
        rig.stores.fail.state = 0;
        await rig.advance(TICK_INTERVAL_MS);
        return rig;
      }

      it("clears store_write_failed", async () => {
        const rig = await recovered();
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });

      it("the file holds the state in force, and the mark is gone", async () => {
        const rig = await recovered();
        expect(savedRooms(rig)).toMatchObject({ living: { kind: "override", target: 22 } });
        expect(markers(rig)).toEqual(["state.saved"]);
      });

      it("tries with the next save again when the marker could not be put back", async () => {
        const rig = await unsavedOverride();
        rig.stores.fail.state = 0;
        rig.stores.fail.marker = 1;
        await rig.advance(TICK_INTERVAL_MS);
        expect(markers(rig)).toEqual(["state.ahead"]);
        expect(rig.logged.filter(({ level }) => level === "warn")).toHaveLength(1);
        await rig.rt.roomCommand("living", setTarget(21), API);
        expect(markers(rig)).toEqual(["state.saved"]);
      });
    });
  });

  /** `seed` with this child-lock policy for the house. */
  function lockSeed(seed: Seed, child_lock: "always" | "when_away"): Seed {
    const config = seed.config as RawConfig;
    const document = { ...config, settings: { ...config.settings, child_lock } } as RawConfig;
    housesOf.set(document, housesOf.get(config) ?? DEFAULT_HOUSE);
    return { ...seed, config: document };
  }

  /** The originals of the valve's record in ledger.json; undefined without a record. */
  function savedOriginals(rig: Rig, valveId: string): unknown {
    const { records } = readJson(path.join(rig.dataDir, "ledger.json")).data as {
      records: Record<string, { originals: unknown }>;
    };
    return records[valveId]?.originals;
  }

  /** The payloads published to the valve, oldest first. */
  function payloadsTo(rig: Rig, valveId: string): Record<string, unknown>[] {
    return sends(rig, valveId)
      .filter((send) => send.kind === "publish")
      .map((send) => send.payload as Record<string, unknown>);
  }

  function keysTo(rig: Rig, valveId: string): Set<string> {
    return new Set(payloadsTo(rig, valveId).flatMap((payload) => Object.keys(payload)));
  }

  describe("an original waits on a full disk", () => {
    /** What valves show, by id. */
    type Shown = ReadonlyMap<string, Record<string, unknown>>;

    /** The valves report every minute and show what they were sent, until `until`; the minutes. */
    async function live(
      rig: Rig,
      shown: Shown,
      minutes: number,
      until: () => boolean = () => false,
    ): Promise<number> {
      for (let minute = 0; minute < minutes; minute += 1) {
        if (until()) return minute;
        for (const [valveId, state] of shown) {
          const token = String(rig.clock.nowMs());
          Object.assign(state, ...payloadsTo(rig, valveId), { last_seen: token });
          rig.say(valveId, token, { ...state });
        }
        await rig.advance(MINUTE);
      }
      return minutes;
    }

    describe("With the house in Away and somebody coming home", () => {
      /** Valve B, in the office, reports for the first time when the disk is full already. */
      async function joinOnFullDisk(): Promise<Rig & { stub: StubHaLink }> {
        const rig = await savedAway({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A], office: [B] },
        });
        fillDiskForAll(rig);
        rig.say(B, "b-1", heatMessage("b-1"));
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.stores.calls.at(-1)).toBe("ledger.fail");
        return rig;
      }

      it("the other rooms get warm", async () => {
        const rig = await joinOnFullDisk();
        comeHome(rig);
        await rig.advance(TICK_INTERVAL_MS);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "home" });
        expect(modeWrites(rig).at(-1)).toEqual(WEEK_NOW);
        expect(rig.stores.calls.at(-1)).toBe("ledger.fail");
        expect(markers(rig)).toEqual(["state.ahead"]);
        expect(rig.z2m.attempts().filter((send) => send.deviceId === B)).toEqual(
          sends(rig, B).filter((send) => send.kind === "read"),
        );
      });

      it("store_write_failed for the ledger reaches the bell", async () => {
        const rig = await joinOnFullDisk();
        await rig.advance(NOTICE_START_GRACE_MS + 6 * MINUTE);
        const id = "heatmaster_problem_store_write_failed_system_heatmaster_ledger";
        const notices = rig.stub.notices().filter((n) => n.service === "create" && n.id === id);
        expect(notices).toHaveLength(1);
      });

      it("a direct ask that goes out while the save is tried still spaces the next request", async () => {
        const rig = await joinOnFullDisk();
        rig.say(B, "b-2", heatMessage("b-2"));
        await rig.advance(TICK_INTERVAL_MS);
        const before = rig.memory(B);
        let release: () => void = () => undefined;
        rig.stores.gates.ledgerSave = new Promise((resolve) => {
          release = resolve;
        });
        rig.clock.advance(TICK_INTERVAL_MS);
        await vi.waitFor(() => {
          expect(rig.stores.reached).toHaveLength(1);
        });
        rig.clock.advance(500);
        await rig.rt.refreshValve(B);
        const askedAt = rig.clock.nowMs();
        rig.stores.gates = {};
        release();
        await rig.rt.settled();
        const failed = rig.logged.filter((line) => line.message === "an effect failed").at(-1);
        expect(failed?.data).toMatchObject({ waiting: [B], unsent: [], unpushed: [] });
        expect(rig.memory(B)).toEqual({ ...before, lastWriteAt: askedAt });
      });
    });

    describe("With a valve that moved to a room with another week while the house was in Away", () => {
      /** Valve A, which shows the Away target, moves when the disk is full; somebody comes home. */
      async function movedOnFullDisk(): Promise<Rig & { shown: Shown; before: unknown }> {
        const seed = houseSeed();
        const config = seed.config as RawConfig;
        const [main] = week();
        const night = { id: "night", name: "Night", week: week(22)[0]?.week ?? [] };
        const document = {
          ...config,
          schedules: [main, night],
          rooms: { ...config.rooms, office: { schedule: "night" } },
        } as RawConfig;
        housesOf.set(document, { living: [A] });
        const rig = await savedAway({ seed: { ...seed, config: document } });
        const shown: Shown = new Map([[A, { ...heatMessage("", 17), ...DAYS_ECHO }]]);
        fillDiskForAll(rig);
        const sent = payloadsTo(rig, A).length;
        const before = rig.memory(A);
        rig.stub.setSnapshot(haSnapshot({ office: [A] }));
        rig.stub.emit({ kind: "registries_changed" });
        await live(rig, shown, 1);
        expect(rig.stores.calls.at(-1)).toBe("config.fail");
        comeHome(rig);
        await live(rig, shown, 60);
        expect(payloadsTo(rig, A)).toHaveLength(sent);
        return Object.assign(rig, { shown, before });
      }

      it("it gets its week and its mode within minutes once there is room", async () => {
        const rig = await movedOnFullDisk();
        freeDisk(rig);
        const warm = (): boolean => modeWrites(rig).at(-1)?.system_mode === "auto";
        expect(await live(rig, rig.shown, 60, warm)).toBeLessThanOrEqual(5);
        expect(keysTo(rig, A)).toContain("weekly_schedule_monday");
      });

      it("an hour of tries costs it no token and marks nothing to be sent again", async () => {
        const rig = await movedOnFullDisk();
        expect(rig.memory(A)).toEqual(rig.before);
      });
    });

    describe("With a valve that is put into its first room, never asked before", () => {
      async function placedOnFullDisk(): Promise<Rig & { shown: Shown }> {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A] },
          seed: managedSeed([A]),
        });
        const shown: Shown = new Map([
          [A, { ...trvzbMessage(""), ...DAYS_ECHO }],
          [B, { ...heatMessage("") }],
        ]);
        await live(rig, shown, 5);
        expect(rig.memory(B)).toBeUndefined();
        fillDiskForAll(rig);
        rig.ha?.setSnapshot(haSnapshot({ living: [A], office: [B] }));
        rig.ha?.emit({ kind: "registries_changed" });
        await live(rig, shown, 10);
        expect(rig.rt.snapshot().memberships[B]).toBe("pending");
        expect(sends(rig, B)).toEqual([]);
        return Object.assign(rig, { shown });
      }

      it("nothing counts as asked or paid while the disk is full", async () => {
        const rig = await placedOnFullDisk();
        expect(rig.memory(B)?.tokens).toBe(BUCKET);
        expect(rig.memory(B)).not.toHaveProperty("lastWriteAt");
        expect(Object.values(rig.marks(B)).filter((mark) => mark.askedAt !== undefined)).toEqual(
          [],
        );
      });

      it("it gets its week and its mode within minutes once there is room", async () => {
        const rig = await placedOnFullDisk();
        freeDisk(rig);
        await live(rig, rig.shown, 5);
        expect(keysTo(rig, B)).toContain("weekly_schedule_monday");
        expect(payloadsTo(rig, B)).toContainEqual(WEEK_NOW);
      });
    });

    describe("With the open-window detection's original waiting on a valve", () => {
      const CONTACT = "binary_sensor.window";

      /** The valve's record is from before that original was kept; the disk is full at the start. */
      async function detectionWaiting(): Promise<Rig & { shown: Shown }> {
        const config = raw({ rooms: [{ valves: [A], contacts: [CONTACT] }] });
        const rig = await boot({ seed: { config, ledger: [record(A)] }, start: false });
        fillDiskForAll(rig);
        await rig.rt.start();
        await rig.rt.settled();
        const shown: Shown = new Map([
          [A, { ...trvzbMessage(""), ...DAYS_ECHO, open_window: "ON" }],
        ]);
        await live(rig, shown, 30);
        await rig.rt.roomCommand("living", setTarget(22), API);
        await live(rig, shown, 5);
        return Object.assign(rig, { shown });
      }

      it("only that setting is not written; the room gets its target", async () => {
        const rig = await detectionWaiting();
        expect(rig.stores.calls).toContain("ledger.fail");
        expect(keysTo(rig, A)).not.toContain("open_window");
        expect(savedOriginals(rig, A)).toEqual({ sensor_source: "internal" });
        expect(modeWrites(rig).at(-1)).toEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 22,
        });
      });

      it("once there is room the original is saved, and then it is written", async () => {
        const rig = await detectionWaiting();
        freeDisk(rig);
        await live(rig, rig.shown, 12 * 60, () => keysTo(rig, A).has("open_window"));
        expect(savedOriginals(rig, A)).toMatchObject({ open_window: "on" });
        expect(payloadsTo(rig, A)).toContainEqual({ open_window: "OFF" });
      });
    });

    describe("With the child lock's original waiting on a valve", () => {
      /** The disk is full from the start, before the valve first shows its lock. */
      async function lockWaiting(): Promise<Rig> {
        const rig = await boot({ seed: lockSeed(managedSeed([A]), "always"), start: false });
        fillDiskForAll(rig);
        await rig.rt.start();
        await rig.rt.settled();
        const unlocked = { child_lock: "UNLOCK" };
        await inSyncWith(rig, [A], (token) => trvzbMessage(token, "local_temperature", unlocked));
        await rig.rt.roomCommand("living", setTarget(22), API);
        await rig.advance(5 * TICK_INTERVAL_MS);
        expect(rig.stores.calls).toContain("ledger.fail");
        return rig;
      }

      it("that valve's lock is not written", async () => {
        const rig = await lockWaiting();
        await rig.advance(3 * HOUR);
        expect(keysTo(rig, A)).not.toContain("child_lock");
        expect(savedOriginals(rig, A)).toEqual({ sensor_source: "internal" });
      });

      it("its week, mode and setpoint are", async () => {
        const rig = await lockWaiting();
        expect(keysTo(rig, A)).toContain("weekly_schedule_monday");
        expect(modeWrites(rig).at(-1)).toEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 22,
        });
      });

      it("the valve is not said to refuse the lock, and the tries stay spaced", async () => {
        const rig = await lockWaiting();
        const shown: Shown = new Map([
          [A, { ...trvzbMessage(""), ...DAYS_ECHO, child_lock: "UNLOCK" }],
        ]);
        const refused = (): boolean =>
          problemKinds(rig.rt.snapshot()).includes("setting_not_holding");
        expect(await live(rig, shown, 3 * 60, refused)).toBe(3 * 60);
        // The first try, and those 2 min, 10 min and an hour after the one before.
        expect(rig.memory(A)).toMatchObject({ writes24h: { child_lock: 4 } });
      });

      it("a restart before the save works still saves what the valve showed", async () => {
        const rig = await boot({ after: await lockWaiting() });
        expect(savedOriginals(rig, A)).toEqual({ sensor_source: "internal" });
        const unlocked = { child_lock: "UNLOCK" };
        await inSyncWith(rig, [A], (token) => trvzbMessage(token, "local_temperature", unlocked));
        await rig.advance(HOUR);
        expect(savedOriginals(rig, A)).toMatchObject({ child_lock: "unlocked" });
        expect(payloadsTo(rig, A)).toContainEqual({ child_lock: "LOCK" });
      });

      it("the tries take nothing from what its mode write needs when somebody comes home", async () => {
        const seed = lockSeed(houseSeed(), "when_away");
        const rig = await savedAway({ seed });
        fillDiskForAll(rig);
        const locked = { ...heatMessage("", 17), ...DAYS_ECHO, child_lock: "UNLOCK" };
        await live(rig, new Map([[A, locked]]), 15);
        expect(rig.memory(A)).toMatchObject({ writes24h: { child_lock: 3 } });
        const sent = sends(rig, A).length;
        comeHome(rig);
        await rig.advance(TICK_INTERVAL_MS);
        expect(sends(rig, A).slice(sent)).toMatchObject([{ kind: "publish", payload: WEEK_NOW }]);
        expect(keysTo(rig, A)).not.toContain("child_lock");
      });
    });

    describe("With a save that a person asked for", () => {
      it("rejects, and the record stays", async () => {
        const rig = await boot({
          seed: { config: raw({ rooms: [{ valves: [] }] }), ledger: [record(A)] },
          house: { living: [] },
        });
        fillDiskForAll(rig);
        expect(codeOf(await rejectionOf(rig.rt.forgetValve(A)))).toBe("io_failed");
        expect(savedOriginals(rig, A)).toEqual({ sensor_source: "internal" });
        expect(rig.rt.snapshot().memberships[A]).toBe("releasing");
      });
    });

    describe("When the disk has room again", () => {
      /**
       * Valve A's lock and all of valve B, which is new, wait for ten minutes; then there is room.
       */
      async function roomAgain(): Promise<Rig & { shown: Shown }> {
        const rig = await boot({
          devices: [trvzb(A), trvzb(B)],
          house: { living: [A], office: [B] },
          seed: lockSeed(managedSeed([A]), "always"),
          start: false,
        });
        fillDiskForAll(rig);
        await rig.rt.start();
        await rig.rt.settled();
        const shown = new Map<string, Record<string, unknown>>([
          [A, { ...trvzbMessage(""), child_lock: "UNLOCK" }],
          [
            B,
            {
              ...heatMessage(""),
              temperature_sensor_select: "remote_temperature",
              child_lock: "LOCK",
            },
          ],
        ]);
        await live(rig, shown, 10);
        expect(payloadsTo(rig, B)).toEqual([]);
        expect(keysTo(rig, A)).not.toContain("child_lock");
        expect(savedOriginals(rig, B)).toBeUndefined();
        freeDisk(rig);
        return Object.assign(rig, { shown });
      }

      it("the original saved is what the valve showed before any write", async () => {
        const rig = await roomAgain();
        await live(rig, rig.shown, 3 * 60);
        expect(savedOriginals(rig, A)).toMatchObject({ child_lock: "unlocked" });
        expect(savedOriginals(rig, B)).toEqual({
          sensor_source: "external",
          frost_protection: 7,
          system_mode: "heat",
          setpoint: 23,
          open_window: "off",
          child_lock: "locked",
        });
      });

      it("the valve that joined gets its week and its mode within minutes", async () => {
        const rig = await roomAgain();
        await live(rig, rig.shown, 5);
        expect(keysTo(rig, B)).toContain("weekly_schedule_monday");
        expect(payloadsTo(rig, B)).toContainEqual(WEEK_NOW);
      });

      it("the held writes go out", async () => {
        const rig = await roomAgain();
        await live(rig, rig.shown, 3 * 60);
        expect(payloadsTo(rig, A)).toContainEqual({ child_lock: "LOCK" });
        expect(keysTo(rig, B)).toContain("weekly_schedule_monday");
        expect(payloadsTo(rig, B)).toContainEqual(WEEK_NOW);
        expect(rig.rt.snapshot().memberships[B]).toBe("managed");
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });
    });
  });

  describe("the child lock while Home Assistant is gone", () => {
    describe("With a planned Vacation, the lock of when_away and the link lost", () => {
      /** Lets a minute pass at a time; valve A reports in each and shows what it was sent. */
      async function pass(rig: Rig, minutes: number): Promise<void> {
        for (let minute = 0; minute < minutes; minute += 1) {
          const token = String(rig.clock.nowMs());
          const sent = Object.assign({}, ...payloadsTo(rig, A)) as Record<string, unknown>;
          rig.say(A, token, { ...trvzbMessage(token), child_lock: "UNLOCK", ...sent });
          await rig.advance(MINUTE);
        }
      }

      /** The child-lock payloads published to valve A, oldest first. */
      function locks(rig: Rig): unknown[] {
        return payloadsTo(rig, A)
          .filter((payload) => Object.hasOwn(payload, "child_lock"))
          .map((payload) => payload.child_lock);
      }

      /** Valve A, locked in a planned Vacation; then Home Assistant goes. */
      async function lockedAndLost(): Promise<Rig & { stub: StubHaLink }> {
        const stub = createStubHaLink();
        stub.setPresence(presenceOf(EVERYBODY_OUT, T - HOUR));
        const rig = await boot({ seed: lockSeed(houseSeed(), "when_away"), ha: stub });
        await rig.rt.vacationCommand({ from: T, until: T + 7 * 24 * HOUR });
        await pass(rig, 15);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "vacation", reason: "planned" });
        expect(locks(rig)).toEqual(["LOCK"]);
        const lost = { up: false, lostAt: rig.clock.nowMs() };
        stub.setReady(true);
        stub.setPresence(presenceOf(EVERYBODY_OUT, T - HOUR, lost));
        stub.setState("down");
        stub.emit({ kind: "link_down" });
        return Object.assign(rig, { stub });
      }

      it("publishes the unlock after 10 minutes, and not before, while the Vacation goes on", async () => {
        const rig = await lockedAndLost();
        await pass(rig, 9);
        expect(rig.rt.snapshot().house).toBe("frozen");
        expect(locks(rig)).toEqual(["LOCK"]);
        await pass(rig, 3);
        expect(locks(rig)).toEqual(["LOCK", "UNLOCK"]);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "vacation" });
      });

      it("publishes the lock again once Home Assistant is back and nobody is home", async () => {
        const rig = await lockedAndLost();
        await pass(rig, 15);
        expect(locks(rig)).toEqual(["LOCK", "UNLOCK"]);
        rig.stub.setPresence(presenceOf(EVERYBODY_OUT, T - HOUR));
        rig.stub.setState("up");
        rig.stub.emit({ kind: "link_up" });
        await pass(rig, 5);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "vacation" });
        expect(locks(rig)).toEqual(["LOCK", "UNLOCK", "LOCK"]);
      });
    });
  });

  describe("a failed save of the copy of the originals", () => {
    const COPY_FAILED = expect.objectContaining({
      kind: "store_write_failed",
      data: { store: "copy" },
    }) as unknown;

    /** Valve A joins and its original is saved, but the public copy is not, `times` times. */
    async function joinedWithoutCopy(times: number): Promise<Rig> {
      const rig = await boot({ seed: { config: raw(), ledger: [] }, start: false });
      rig.stores.fail.copy = times;
      await rig.rt.start();
      await hear(rig, [A]);
      await rig.advance(1000);
      expect(rig.stores.calls).toContain("ledger.save");
      expect(rig.rt.snapshot().problems).toContainEqual(COPY_FAILED);
      return rig;
    }

    describe("While it goes on failing", () => {
      it("each tick tries again, the problem stays, and no valve waits for it", async () => {
        const rig = await joinedWithoutCopy(1000);
        const left = rig.stores.fail.copy;
        await rig.advance(3 * TICK_INTERVAL_MS);
        expect(rig.stores.fail.copy).toBe(left - 3);
        expect(rig.rt.snapshot().problems).toContainEqual(COPY_FAILED);
        expect(sends(rig, A).filter((send) => send.kind === "publish")).not.toEqual([]);
      });

      it("is not tried behind a save of the ledger that failed", async () => {
        const rig = await joinedWithoutCopy(1000);
        rig.stores.fail.ledger = Number.POSITIVE_INFINITY;
        rig.ha?.setSnapshot(haSnapshot({ living: [A, B] }));
        rig.z2m.setDevices([trvzb(A), trvzb(B)]);
        rig.ha?.emit({ kind: "registries_changed" });
        rig.say(B, "b-1");
        await rig.advance(MINUTE);
        const left = rig.stores.fail.copy;
        const calls = rig.stores.calls.length;
        await rig.advance(3 * TICK_INTERVAL_MS);
        expect(rig.stores.calls.slice(calls)).toEqual([
          "ledger.fail",
          "ledger.fail",
          "ledger.fail",
        ]);
        expect(rig.stores.fail.copy).toBe(left);
      });
    });

    describe("When it works again", () => {
      it("the copy holds the saved ledger, the problem ends, and nothing more is written", async () => {
        const rig = await joinedWithoutCopy(3);
        await rig.advance(5 * TICK_INTERVAL_MS);
        const copy = readJson(path.join(rig.publicDir, "originals.json")).data;
        expect(copy).toEqual(readJson(path.join(rig.dataDir, "ledger.json")).data);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
        expect(rig.stores.calls.filter((call) => call === "copy.write")).toHaveLength(1);
      });
    });
  });

  describe("a save that a person asked for and that failed", () => {
    describe("With the config, of an apply or a room's choice", () => {
      it("the person gets the error, and no problem is raised or left behind", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.stores.fail.config = 2;
        const applied = rig.rt.apply(raw({ temperature: 21 }), APPLY);
        expect(codeOf(await rejectionOf(applied))).toBe("io_failed");
        const chosen = rig.rt.roomChoice("living", { kind: "child_lock", policy: "always" });
        expect(codeOf(await rejectionOf(chosen))).toBe("io_failed");
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
        await rig.advance(HOUR);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });
    });

    describe("With the ledger, of a valve to be forgotten", () => {
      it("the person gets the error, and no problem is raised or left behind", async () => {
        const rig = await boot({
          seed: { config: raw({ rooms: [{ valves: [] }] }), ledger: [record(A)] },
          house: { living: [] },
        });
        rig.stores.fail.ledger = 1;
        expect(codeOf(await rejectionOf(rig.rt.forgetValve(A)))).toBe("io_failed");
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });
    });

    describe("With a config save of the ticks failing already", () => {
      it("the ticks' problem stays, and ends when theirs works", async () => {
        const seed: Seed = {
          config: raw({ rooms: [{ valves: [A] }] }),
          releasing: { "z2m:0xdd": T - HOUR },
          ledger: [record(A)],
        };
        const rig = await boot({ seed, start: false });
        rig.stores.fail.config = Number.POSITIVE_INFINITY;
        await rig.rt.start();
        await rejectionOf(rig.rt.apply(raw({ temperature: 21 }), APPLY));
        expect(problemKinds(rig.rt.snapshot())).toContain("store_write_failed");
        rig.stores.fail.config = 0;
        await rig.advance(TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
      });
    });

    describe("With the room states, whose mark could not be set, and notifications off", () => {
      async function refusedCommand(times: number): Promise<Rig> {
        const rooms = [{ valves: [A], sensors: [ROOM_SENSOR] }];
        const config = raw({ rooms, notifications: { enabled: false } });
        const stub = createStubHaLink();
        haSensor(stub, ROOM_SENSOR.slice(3), 21, T);
        const rig = await boot({ seed: { config, ledger: [record(A)] }, ha: stub });
        await inSync(rig, [A]);
        await rig.advance(MINUTE);
        holdState(rig, times);
        const refused = await rejectionOf(rig.rt.roomCommand("living", setTarget(22), API));
        expect(codeOf(refused)).toBe("io_failed");
        expect(problemKinds(rig.rt.snapshot())).toContain("store_write_failed");
        return rig;
      }

      it("the tries hold nothing that goes to the valves", async () => {
        const rig = await refusedCommand(Number.POSITIVE_INFINITY);
        const sent = payloadsTo(rig, A).length;
        rig.ha?.setSensor(ROOM_SENSOR.slice(3), {
          celsius: 22,
          lastReportedAt: rig.clock.nowMs(),
          observable: true,
        });
        await rig.advance(HOUR);
        expect(problemKinds(rig.rt.snapshot())).toContain("store_write_failed");
        expect(payloadsTo(rig, A).slice(sent)).toContainEqual({ external_temperature_input: 22 });
      });

      it("the problem ends with the next tick that can save", async () => {
        const rig = await refusedCommand(3);
        await rig.advance(2 * TICK_INTERVAL_MS);
        expect(problemKinds(rig.rt.snapshot())).not.toContain("store_write_failed");
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
      });
    });
  });

  describe("the log of a file that cannot be saved", () => {
    const about = (rig: Rig): unknown[] =>
      rig.logged
        .filter(({ message }) => /an effect failed|can be saved again/.test(message))
        .map(({ level, data }) => [level, data?.store]);

    describe("With a valve that joins on a full disk", () => {
      it("tells the beginning and the end once, not each try", async () => {
        const rig = await boot({ seed: { config: raw(), ledger: [] }, start: false });
        rig.stores.fail.ledger = Number.POSITIVE_INFINITY;
        await rig.rt.start();
        await hear(rig, [A]);
        await rig.advance(HOUR);
        expect(rig.stores.calls.filter((call) => call === "ledger.fail").length).toBeGreaterThan(
          99,
        );
        expect(about(rig)).toEqual([["error", "ledger"]]);
        rig.stores.fail.ledger = 0;
        await rig.advance(HOUR);
        expect(about(rig)).toEqual([
          ["error", "ledger"],
          ["info", "ledger"],
        ]);
      });
    });

    describe("With saves that a person asked for", () => {
      it("tells each of them", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        rig.stores.fail.config = 2;
        await rejectionOf(rig.rt.apply(raw({ temperature: 21 }), APPLY));
        await rejectionOf(rig.rt.apply(raw({ temperature: 21 }), APPLY));
        await rig.advance(HOUR);
        expect(about(rig)).toEqual([
          ["error", "config"],
          ["error", "config"],
        ]);
      });
    });
  });

  describe("a full disk, Home Assistant gone and a restart, all at once", () => {
    describe("With the house in Away and somebody coming home", () => {
      it("the rooms get warm, also after the restart, and the child lock opens", async () => {
        const rig = await savedAway({ seed: lockSeed(houseSeed(), "when_away") });
        fillDiskForAll(rig);
        const shown: Record<string, unknown> = {
          ...heatMessage("", 17),
          ...DAYS_ECHO,
          child_lock: "UNLOCK",
        };
        /** Valve A reports every minute and shows what it was sent. */
        const live = async (on: Rig, minutes: number): Promise<void> => {
          for (let minute = 0; minute < minutes; minute += 1) {
            const token = String(on.clock.nowMs());
            Object.assign(shown, ...payloadsTo(on, A), { last_seen: token });
            on.say(A, token, { ...shown });
            await on.advance(MINUTE);
          }
        };
        comeHome(rig);
        await live(rig, 5);
        expect(rig.rt.snapshot().houseMode).toMatchObject({ mode: "home" });
        expect(shown).toMatchObject(WEEK_NOW);
        expect(savedHouse(rig).mode).toBe("away");

        const stub = createStubHaLink();
        const lost = { up: false, lostAt: rig.clock.nowMs() };
        stub.setPresence(presenceOf({}, rig.clock.nowMs(), lost));
        stub.setState("down");
        const again = await boot({ after: rig, ha: stub, start: false });
        fillDiskForAll(again);
        await again.rt.start();
        await again.rt.settled();
        expect(again.rt.snapshot().houseMode).toMatchObject({ mode: "away" });
        await live(again, 15);
        expect(again.rt.snapshot().houseMode).toMatchObject({ mode: "home" });
        expect(roomStatus(again, "living")?.thermostat).toEqual({ kind: "schedule" });
        expect(shown).toMatchObject({ ...WEEK_NOW, child_lock: "UNLOCK" });
        expect(savedHouse(again).mode).toBe("away");

        freeDisk(again);
        await live(again, 2);
        expect(savedHouse(again).mode).toBe("home");
        expect(markers(again)).toEqual(["state.saved"]);
        expect(problemKinds(again.rt.snapshot())).not.toContain("store_write_failed");
      });
    });
  });

  describe("a command with a failing state save", () => {
    describe("With a room's temperature set", () => {
      it("accepts it", async () => {
        const rig = await boot({ seed: managedSeed([A]) });
        fillDisk(rig);
        await expect(rig.rt.roomCommand("living", setTarget(22), API)).resolves.toBeUndefined();
      });

      it("the state view shows it in force", async () => {
        const rig = await unsavedOverride();
        expect(roomStatus(rig, "living")?.thermostat).toMatchObject({
          kind: "override",
          target: 22,
        });
        await rig.advance(TICK_INTERVAL_MS);
        expect(modeWrites(rig).at(-1)).toEqual({
          system_mode: "heat",
          occupied_heating_setpoint: 22,
        });
      });
    });

    describe("With the room states reset", () => {
      it("refuses it, as today", async () => {
        const rig = await boot({ seed: { ...managedSeed([A]), state: "unreadable" } });
        fillDisk(rig);
        expect(codeOf(await rejectionOf(rig.rt.resetThermostats()))).toBe("io_failed");
        expect(problemKinds(rig.rt.snapshot())).toContain("state_unreadable");
      });
    });
  });

  describe("stop", () => {
    describe("With an unsaved state", () => {
      it("tries the save once more, and ends also when it fails", async () => {
        const works = await unsavedOverride();
        works.stores.fail.state = 0;
        await works.rt.stop();
        expect(savedRooms(works)).toMatchObject({ living: { kind: "override", target: 22 } });
        expect(markers(works)).toEqual(["state.saved"]);

        const fails = await unsavedOverride();
        const tries = fails.stores.stateCalls.length;
        await fails.rt.stop();
        expect(fails.stores.stateCalls.slice(tries)).toEqual(["state.fail"]);
        expect(markers(fails)).toEqual(["state.ahead"]);
        expect(fails.z2m.stopped()).toBe(true);
      });
    });
  });

  describe("a start that finds the mark", () => {
    /**
     * The saved state says Home and the week; the house went to Away on a full disk and valve A was
     * sent 17 °C, which it shows. Then the process ended.
     */
    async function unsavedAway(): Promise<Rig> {
      const rig = await boot({ seed: managedSeed([A]) });
      await inSync(rig, [A]);
      await rig.advance(TICK_INTERVAL_MS);
      fillDisk(rig);
      await rig.rt.houseModeCommand("away");
      await rig.advance(TICK_INTERVAL_MS);
      expect(modeWrites(rig).at(-1)).toEqual({
        system_mode: "heat",
        occupied_heating_setpoint: 17,
      });
      expect(savedHouse(rig).mode).toBe("home");
      expect(savedValves(rig)[A]).toMatchObject({ confirmed: { mode: "auto" } });
      return rig;
    }

    /**
     * Valve A says every five minutes that it still holds the Away target, until its mode is
     * written: the asks of the starts may have used up its write budget, and its week goes first.
     */
    async function sayCold(rig: Rig): Promise<void> {
      for (let round = 0; round < 20 && modeWrites(rig).length === 0; round += 1) {
        const token = `cold-${String(round)}`;
        rig.say(A, token, heatMessage(token, 17));
        await rig.advance(5 * MINUTE);
      }
    }

    function expectNothingAdopted(rig: Rig): void {
      expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
      expect(tickWorlds.at(-1)?.thermostats?.rooms).toEqual(new Map());
      expect(modeWrites(rig).at(-1)).toEqual(WEEK_NOW);
    }

    describe("With a save that works", () => {
      it("puts the marker back in the first tick", async () => {
        const crashed = await unsavedAway();
        expect(markers(crashed)).toEqual(["state.ahead"]);
        const rig = await boot({ after: crashed });
        expect(rig.rt.snapshot().tickedAt).toBe(rig.clock.nowMs());
        expect(markers(rig)).toEqual(["state.saved"]);
      });
    });

    describe("With a valve that is silent at the start", () => {
      it("adopts nothing from its first report and writes the wanted state", async () => {
        const rig = await boot({ after: await unsavedAway() });
        await rig.advance(3 * HOUR);
        expect(modeWrites(rig)).toEqual([]);
        await sayCold(rig);
        expectNothingAdopted(rig);
      });

      it("does so also after another restart, with the marker back", async () => {
        const first = await boot({ after: await unsavedAway() });
        await first.advance(HOUR);
        expect(markers(first)).toEqual(["state.saved"]);
        const rig = await boot({ after: first });
        await rig.advance(HOUR);
        await sayCold(rig);
        expectNothingAdopted(rig);
      });
    });

    describe("With a second crash before any save worked", () => {
      it("takes every valve over again", async () => {
        const first = await boot({ after: await unsavedAway(), start: false });
        fillDisk(first);
        await first.rt.start();
        await first.advance(TICK_INTERVAL_MS);
        expect(savedValves(first)[A]).toMatchObject({ confirmed: { mode: "auto" } });
        const rig = await boot({ after: first, start: false });
        fillDisk(rig);
        await rig.rt.start();
        await rig.rt.settled();
        await sayCold(rig);
        expectNothingAdopted(rig);
      });
    });

    describe("With a valve that has shown the wanted state", () => {
      it("adopts a knob turn after that", async () => {
        const rig = await boot({ after: await unsavedAway() });
        await sayCold(rig);
        rig.say(A, "back", trvzbMessage("back", "local_temperature", DAYS_ECHO));
        await rig.advance(TICK_INTERVAL_MS);
        rig.say(A, "warm", trvzbMessage("warm", "local_temperature", WARM_ECHO));
        await rig.advance(TICK_INTERVAL_MS);
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
        rig.say(A, "knob", heatMessage("knob", 23));
        await rig.advance(TICK_INTERVAL_MS);
        expect(roomStatus(rig, "living")?.thermostat).toMatchObject({
          kind: "override",
          target: 23,
          origin: { source: "valve", valveId: A },
        });
      });
    });
  });

  describe("a start that finds no mark", () => {
    describe("With a knob turned while Heatmaster was down", () => {
      it.each([
        ["the marker there", ["state.saved"]],
        ["neither file, as after an update", []],
      ] as const)("adopts it and takes nothing over (%s)", async (_, files) => {
        const before = await boot({ seed: managedSeed([A]) });
        await inSync(before, [A]);
        await before.advance(TICK_INTERVAL_MS);
        const rig = await boot({ after: before, start: false });
        if (files.length === 0) rmSync(path.join(rig.dataDir, "state.saved"));
        expect(markers(rig)).toEqual(files);
        await rig.rt.start();
        await rig.rt.settled();
        expect(tickWorlds.at(-1)?.thermostats?.valves.get(A)).toMatchObject({
          confirmed: { mode: "auto" },
        });
        rig.say(A, "knob", heatMessage("knob", 23));
        await rig.advance(TICK_INTERVAL_MS);
        expect(roomStatus(rig, "living")?.thermostat).toMatchObject({
          kind: "override",
          target: 23,
          origin: { source: "valve", valveId: A },
        });
        expect(modeWrites(rig)).toEqual([]);
        expect(markers(rig)).toEqual(["state.saved"]);
      });
    });
  });

  describe("a restart loop with the state and the pacing file both failing", () => {
    it("never holds a room below its week in a house that is Home", async () => {
      /** Valve A as it answers: it shows what it was last sent. The week's value now is 20. */
      const shown = { system_mode: "auto", occupied_heating_setpoint: 20 };
      let token = 0;
      const heard = new Map<Rig, number>();
      const live = async (rig: Rig, ms: number): Promise<void> => {
        for (let left = ms; left > 0; left -= 5 * SECOND) {
          await rig.advance(5 * SECOND);
          const all = sends(rig, A);
          const fresh = all.slice(heard.get(rig) ?? 0);
          heard.set(rig, all.length);
          if (fresh.length === 0) continue;
          for (const { kind, payload } of fresh) {
            if (kind !== "publish") continue;
            Object.assign(
              shown,
              Object.fromEntries(
                Object.entries(payload as object).filter(([key]) => Object.hasOwn(shown, key)),
              ),
            );
          }
          if (shown.system_mode === "auto") shown.occupied_heating_setpoint = 20;
          token += 1;
          const id = `loop-${String(token)}`;
          rig.say(A, id, trvzbMessage(id, "local_temperature", { ...DAYS_ECHO, ...shown }));
        }
      };
      let rig = await boot({ seed: managedSeed([A]) });
      rig.say(A, "loop-0", trvzbMessage("loop-0", "local_temperature", { ...DAYS_ECHO, ...shown }));
      await live(rig, 5 * MINUTE);
      const full = (): void => {
        fillDisk(rig);
        rig.stores.fail.pacing = Number.POSITIVE_INFINITY;
      };
      full();
      await rig.rt.houseModeCommand("away");
      await live(rig, 5 * MINUTE);
      expect(shown).toEqual({ system_mode: "heat", occupied_heating_setpoint: 17 });
      for (let restart = 0; restart < 8; restart += 1) {
        rig = await boot({ after: rig, start: false });
        full();
        await rig.rt.start();
        await rig.rt.settled();
        await live(rig, 3 * MINUTE);
        expect(rig.rt.snapshot().houseMode?.mode).toBe("home");
        expect(roomStatus(rig, "living")?.thermostat).toEqual({ kind: "schedule" });
        expect(shown).toEqual({ system_mode: "auto", occupied_heating_setpoint: 20 });
        expect(modeWrites(rig).filter((payload) => payload.system_mode !== "auto")).toEqual([]);
      }
    });
  });
});

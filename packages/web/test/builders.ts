import type {
  ApiError,
  AreaView,
  ConfigView,
  ContactView,
  EntityView,
  HeatNetworkView,
  HeatRequestView,
  HouseHoldView,
  HouseView,
  PlanView,
  ProblemView,
  RoomView,
  ScheduleView,
  SeasonView,
  SensorView,
  StateView,
  UnassignedValveView,
  ValveView,
  WindowSettingsView,
} from "@heatmaster/core";
import { vi } from "vitest";
import type { ApiClient, Result } from "../src/api.ts";

export function stateView(over: Partial<StateView> = {}): StateView {
  return {
    revision: 3,
    configState: "ok",
    house: "live",
    ledgerReadable: true,
    originalsCopyRecords: 0,
    held: false,
    language: "en",
    timeZone: "Europe/Amsterdam",
    links: { z2m: true },
    transportFaults: {},
    rooms: [],
    unusedEntries: [],
    valves: [],
    unassigned: [],
    pending: [],
    problems: [],
    haChanges: [],
    schedules: [],
    settingNames: {},
    ...over,
  };
}

export function scheduleView(over: Partial<ScheduleView> = {}): ScheduleView {
  const id = over.id ?? "home";
  const name = over.name ?? "Home";
  const week = [{ days: "all", temperature: { "00:00": 16, "07:00": "comfort" } }] as const;
  return { id, name, document: { id, name, week }, ...over };
}

export function houseView(over: Partial<HouseView> = {}): HouseView {
  return {
    mode: "home",
    since: 0,
    reason: "presence",
    forced: false,
    occupied: true,
    tracked: true,
    home: [],
    trackers: [],
    keepHome: [],
    vacationEnd: "date",
    ...over,
  };
}

export function houseHoldView(over: Partial<HouseHoldView> = {}): HouseHoldView {
  return { state: "held", mode: "away", since: 0, holdsValves: true, celsius: 16, ...over };
}

export function roomView(over: Partial<RoomView> = {}): RoomView {
  return {
    roomId: "living",
    name: "Living room",
    managed: true,
    sync: "in_sync",
    degraded: false,
    hasProblem: false,
    valveIds: [],
    thermostat: { kind: "schedule" },
    minTemp: 5,
    maxTemp: 30,
    overrideEnd: "next_change",
    overrideDurationMs: 7200000,
    sensors: [],
    contacts: [],
    ...over,
  };
}

export function sensorView(over: Partial<SensorView> = {}): SensorView {
  return {
    ref: "ha:sensor.living_temperature",
    name: "Living room temperature",
    weight: 1,
    celsius: 21.4,
    seenAt: 0,
    leftOut: false,
    ...over,
  };
}

export function contactView(over: Partial<ContactView> = {}): ContactView {
  return {
    ref: "ha:binary_sensor.living_window",
    name: "Living room window",
    role: "window",
    open: false,
    ...over,
  };
}

export function windowSettingsView(over: Partial<WindowSettingsView> = {}): WindowSettingsView {
  return {
    enabled: true,
    action: "frost_heat",
    target: { kind: "preset", preset: "frost" },
    openDebounceMs: 0,
    closeDebounceMs: 0,
    contactUnavailableMs: 0,
    temperature: {
      enabled: false,
      dropC: 1,
      withinMs: 0,
      end: "fixed",
      fixedMs: 0,
      stillMs: 0,
      rejoinMs: 0,
    },
    limitMs: 60 * 60_000,
    afterLimit: "heat",
    notify: false,
    manualChange: "resume_heating",
    valveDetection: "leave",
    ...over,
  };
}

export function valveView(over: Partial<ValveView> = {}): ValveView {
  return { valveId: "z2m:0x00124b0012345678", name: "Hall valve", supported: true, ...over };
}

export function unassignedView(over: Partial<UnassignedValveView> = {}): UnassignedValveView {
  return {
    valveId: "z2m:0x00124b00aabbccdd",
    name: "0x00124b00aabbccdd",
    observed: true,
    liveness: "live",
    values: {},
    reason: "no_area",
    ...over,
  };
}

export function entityView(over: Partial<EntityView> = {}): EntityView {
  return { entityId: "sensor.bookshelf", name: "Bookshelf", ...over };
}

export function areaView(over: Partial<AreaView> = {}): AreaView {
  return { areaId: "pantry", name: "Pantry", ignored: false, ...over };
}

export function problemView(over: Partial<ProblemView> = {}): ProblemView {
  return {
    kind: "valve_silent",
    subject: { kind: "valve", id: "z2m:0x00124b0012345678" },
    severity: "error",
    name: "Hall",
    data: {},
    id: "valve_silent:valve:z2m:0x00124b0012345678",
    fix: "refresh_valve",
    ...over,
  };
}

export function planView(over: Partial<PlanView> = {}): PlanView {
  return {
    applied: false,
    revision: 4,
    held: false,
    joining: [],
    pending: [],
    writes: [],
    ...over,
  };
}

export function configView(over: Partial<ConfigView> = {}): ConfigView {
  return { revision: 3, config: {}, yaml: "version: 1\n", ...over };
}

export function seasonView(over: Partial<SeasonView> = {}): SeasonView {
  return {
    season: "winter",
    forced: false,
    heatingAllowed: true,
    reason: "winter",
    since: 0,
    outdoor: { samples: 0, method: "average", windowMs: 24 * 60 * 60 * 1000 },
    ...over,
  };
}

export function apiError(code: string, data: Readonly<Record<string, unknown>> = {}): ApiError {
  return { code, message: `server says ${code}`, data };
}

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail(code: string, data: Readonly<Record<string, unknown>> = {}): Result<never> {
  return { ok: false, status: 409, error: apiError(code, data) };
}

export function heatNetworkView(over: Partial<HeatNetworkView> = {}): HeatNetworkView {
  return {
    id: "a",
    name: "Wing A",
    implicit: false,
    armed: false,
    on: false,
    reason: "idle",
    since: 0,
    stale: false,
    rooms: [],
    outputs: [],
    ...over,
  };
}

export function heatRequestView(over: Partial<HeatRequestView> = {}): HeatRequestView {
  return {
    calling: false,
    counted: true,
    undecided: false,
    networks: {},
    implausible: [],
    ...over,
  };
}

/** Each client method as a mock; `ClientMocks` lets a test replace some. */
export type ClientMocks = {
  [K in keyof ApiClient]: ReturnType<typeof vi.fn<ApiClient[K]>>;
};

/** A client whose every call succeeds (state, config and me answer with the builders' values). */
export function fakeClient(over: Partial<ClientMocks> = {}): ClientMocks {
  const done = (): Promise<Result<undefined>> => Promise.resolve(ok(undefined));
  return {
    me: vi.fn<ApiClient["me"]>(() => Promise.resolve(ok({ role: "admin" }))),
    state: vi.fn<ApiClient["state"]>(() => Promise.resolve(ok(stateView()))),
    config: vi.fn<ApiClient["config"]>(() => Promise.resolve(ok(configView()))),
    preview: vi.fn<ApiClient["preview"]>(() => Promise.resolve(ok(planView()))),
    apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(ok(planView({ revision: 4 })))),
    hold: vi.fn<ApiClient["hold"]>(done),
    refresh: vi.fn<ApiClient["refresh"]>(done),
    restore: vi.fn<ApiClient["restore"]>(done),
    forget: vi.fn<ApiClient["forget"]>(done),
    importOriginals: vi.fn<ApiClient["importOriginals"]>(done),
    acceptOriginals: vi.fn<ApiClient["acceptOriginals"]>(done),
    resume: vi.fn<ApiClient["resume"]>(done),
    setVacation: vi.fn<ApiClient["setVacation"]>(done),
    clearVacation: vi.fn<ApiClient["clearVacation"]>(done),
    ignoreEvent: vi.fn<ApiClient["ignoreEvent"]>(done),
    resetThermostats: vi.fn<ApiClient["resetThermostats"]>(done),
    heatNetworkArmed: vi.fn<ApiClient["heatNetworkArmed"]>(done),
    override: vi.fn<ApiClient["override"]>(done),
    off: vi.fn<ApiClient["off"]>(done),
    heat: vi.fn<ApiClient["heat"]>(done),
    roomChoice: vi.fn<ApiClient["roomChoice"]>(done),
    season: vi.fn<ApiClient["season"]>(done),
    houseMode: vi.fn<ApiClient["houseMode"]>(done),
    houseChildLock: vi.fn<ApiClient["houseChildLock"]>(done),
    stopWriting: vi.fn<ApiClient["stopWriting"]>(done),
    entities: vi.fn<ApiClient["entities"]>(() => Promise.resolve(ok({ entities: [] }))),
    areas: vi.fn<ApiClient["areas"]>(() => Promise.resolve(ok({ areas: [] }))),
    notifyServices: vi.fn<ApiClient["notifyServices"]>(() => Promise.resolve(ok({ services: [] }))),
    addRoom: vi.fn<ApiClient["addRoom"]>(done),
    addValve: vi.fn<ApiClient["addValve"]>(done),
    resync: vi.fn<ApiClient["resync"]>(done),
    ...over,
  };
}

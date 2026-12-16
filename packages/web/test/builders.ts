import type {
  ApiError,
  ConfigView,
  ContactView,
  HeatNetworkView,
  HeatRequestView,
  HouseHoldView,
  HouseView,
  PlanView,
  ProblemView,
  RoomView,
  SensorView,
  StateView,
  ValveView,
} from "@heatmaster/core";
import type { Result } from "../src/api.ts";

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
    ...over,
  };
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

export function valveView(over: Partial<ValveView> = {}): ValveView {
  return { valveId: "z2m:0x00124b0012345678", name: "Hall valve", supported: true, ...over };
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

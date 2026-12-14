import type { HeatDemandSettings, HeatRequestMode } from "./model.ts";
import type { Liveness } from "./observation.ts";
import { roundHalfUp } from "./rounding.ts";

/** Why a room calls for heat. */
export type HeatRequestReason = "frost_floor" | "below_target" | "valve_heating";

/** The reasons in their order of precedence: a network's call takes the first that applies. */
export const HEAT_REQUEST_REASONS: readonly HeatRequestReason[] = [
  "frost_floor",
  "below_target",
  "valve_heating",
];

/** Why a room may not call for heat (except for `frost_floor`). */
export type HeatHeldOff = "window" | "season" | "off" | "no_live_valve";

/** The band above the frost floor that every source must reach before a frost call ends, in °C. */
export const FROST_FLOOR_HYSTERESIS_C = 0.5;

/**
 * A live valve whose own reading is more than this below the room's fresh temperature is
 * implausible (spec, Amendment 0.8.1), in °C.
 */
export const VALVE_IMPLAUSIBLE_BELOW_C = 8;

/** One of a room's managed valves; `network` undefined: the valve belongs to no network. */
export type HeatValveInput = Readonly<{
  valveId: string;
  network: string | undefined;
  liveness: Liveness;
  localTemperature: number | undefined;
  running: boolean | undefined;
}>;

/**
 * What a room's heat request is judged on. `temperature` is the room's fresh temperature (undefined:
 * the room is degraded); `target` is the `below_target` target (undefined while `off`); `heldOff`
 * the hold on the room's valves, if any; `holding`: a network of the room's valves is in its hold
 * (D8).
 */
export type RoomHeatInput = Readonly<{
  temperature: number | undefined;
  target: number | undefined;
  heldOff: HeatHeldOff | undefined;
  mode: HeatRequestMode;
  holding: boolean;
  valves: readonly HeatValveInput[];
}>;

/**
 * A room's call for heat. `reason` is the first reason across `networks`; `counted`: the call
 * counts toward its networks (`frost_floor`, or the room's mode is `count`); `undecided`: no valve
 * is live and at least one is not decided yet; `temperature` is the judged temperature;
 * `implausible` the ids of the live valves whose own reading is implausible, sorted.
 */
export type HeatRequest = Readonly<{
  calling: boolean;
  reason: HeatRequestReason | undefined;
  counted: boolean;
  heldOff: HeatHeldOff | undefined;
  undecided: boolean;
  temperature: number | undefined;
  networks: ReadonlyMap<string, HeatRequestReason>;
  implausible: readonly string[];
}>;

/**
 * What a room's heat request keeps between ticks: the networks with a frost latch, the
 * `below_target` latch, when each live valve started running (by valve id), and the last request.
 */
export type RoomHeatMemory = Readonly<{
  frost: ReadonlySet<string>;
  below: boolean;
  runningSince: ReadonlyMap<string, number>;
  last: HeatRequest | undefined;
}>;

export const EMPTY_ROOM_HEAT: RoomHeatMemory = {
  frost: new Set(),
  below: false,
  runningSince: new Map(),
  last: undefined,
};

/** Comparison edges are rounded to this step, so binary fractions do not move them. */
const EDGE_STEP_C = 0.01;

/** The judged temperature step (D3), as the room temperature's. */
const JUDGED_STEP_C = 0.1;

/**
 * A room's heat request and its next memory (spec "Room heat request", D3, D5, D8, D30, Amendment
 * 0.8.1). Frost is judged per network from the judged temperature, and, only while the room has no
 * fresh temperature, each live valve's own reading; an implausible valve's running state does not
 * count. An undecided room replays its last request while a network of its valves holds, except
 * while held off, when only frost calls.
 */
export function roomHeatRequest(
  input: RoomHeatInput,
  memory: RoomHeatMemory,
  settings: HeatDemandSettings,
  frostFloorC: number,
  nowMs: number,
): Readonly<{ request: HeatRequest; memory: RoomHeatMemory }> {
  const live = input.valves.filter((valve) => valve.liveness === "live");
  const pending = input.valves.filter((valve) => valve.liveness === "unknown");
  const undecided = live.length === 0 && pending.length > 0;
  const heldOff =
    input.heldOff ?? (live.length === 0 && pending.length === 0 ? "no_live_valve" : undefined);
  const temperature = judgedTemperature(input.temperature, live);
  const implausible = implausibleValves(input.temperature, live);
  const roomNetworks = networksOf([...live, ...pending]);
  const frost = frostLatches(
    memory.frost,
    temperature,
    roomNetworks.size > 0 ? roomNetworks : networksOf(input.valves),
    input.temperature === undefined ? live : [],
    frostFloorC,
  );
  const calls = new Map<string, HeatRequestReason>();
  for (const network of frost) calls.set(network, "frost_floor");

  if (undecided && input.holding) {
    const replayed = heldOff === undefined ? (memory.last?.networks ?? []) : [];
    for (const [network, reason] of replayed) {
      if (reason !== "frost_floor" && !calls.has(network)) calls.set(network, reason);
    }
    const request = requestOf(calls, input.mode, heldOff, true, temperature, implausible);
    return { request, memory: { ...memory, frost, last: request } };
  }

  const below =
    heldOff === undefined &&
    input.target !== undefined &&
    temperature !== undefined &&
    temperature < (memory.below ? input.target : edge(input.target - settings.thresholdC));
  if (below) {
    for (const network of roomNetworks) if (!calls.has(network)) calls.set(network, "below_target");
  }

  const runningSince = new Map<string, number>();
  for (const valve of runningValves(input.temperature, input.valves)) {
    const since = memory.runningSince.get(valve.valveId) ?? nowMs;
    runningSince.set(valve.valveId, since);
    const heating = heldOff === undefined && nowMs - since >= settings.runningDebounceMs;
    if (heating && valve.network !== undefined && !calls.has(valve.network)) {
      calls.set(valve.network, "valve_heating");
    }
  }

  const request = requestOf(calls, input.mode, heldOff, undecided, temperature, implausible);
  return { request, memory: { frost, below, runningSince, last: request } };
}

/** The room temperature, else the rounded mean reading of the live valves that report one (D3). */
function judgedTemperature(
  room: number | undefined,
  live: readonly HeatValveInput[],
): number | undefined {
  if (room !== undefined) return room;
  const readings = live.flatMap((valve) =>
    valve.localTemperature === undefined ? [] : [valve.localTemperature],
  );
  if (readings.length === 0) return undefined;
  const sum = readings.reduce((total, reading) => total + reading, 0);
  return roundHalfUp(sum / readings.length, JUDGED_STEP_C);
}

/**
 * The valves of `valves` whose running state counts (Amendment 0.8.1): live, running, and not
 * implausible against the room's fresh temperature `room` (undefined: none).
 */
export function runningValves(
  room: number | undefined,
  valves: readonly HeatValveInput[],
): readonly HeatValveInput[] {
  const live = valves.filter((valve) => valve.liveness === "live");
  const implausible = implausibleValves(room, live);
  return live.filter((valve) => valve.running === true && !implausible.includes(valve.valveId));
}

/**
 * The ids of the live valves whose own reading is more than `VALVE_IMPLAUSIBLE_BELOW_C` below the
 * room's fresh temperature, sorted; none without a fresh temperature.
 */
function implausibleValves(
  room: number | undefined,
  live: readonly HeatValveInput[],
): readonly string[] {
  if (room === undefined) return [];
  const limit = edge(room - VALVE_IMPLAUSIBLE_BELOW_C);
  return live
    .filter((valve) => valve.localTemperature !== undefined && valve.localTemperature < limit)
    .map((valve) => valve.valveId)
    .sort();
}

/** The networks of `valves`, without the valves that belong to none. */
function networksOf(valves: readonly HeatValveInput[]): ReadonlySet<string> {
  const networks = new Set<string>();
  for (const valve of valves) if (valve.network !== undefined) networks.add(valve.network);
  return networks;
}

/**
 * The networks latched for `frost_floor`. Each network's sources are the judged temperature (for
 * `judgedNetworks`) and the own reading of each valve of `valves` (for its network): the live
 * valves of a room without a fresh temperature, none otherwise. A latch starts when a source is
 * below the floor, and holds while a source is below floor + hysteresis; a network with no source
 * has no latch.
 */
function frostLatches(
  latched: ReadonlySet<string>,
  judged: number | undefined,
  judgedNetworks: ReadonlySet<string>,
  valves: readonly HeatValveInput[],
  floorC: number,
): ReadonlySet<string> {
  const sources = new Map<string, number[]>();
  const add = (network: string, celsius: number): void => {
    const known = sources.get(network);
    if (known === undefined) sources.set(network, [celsius]);
    else known.push(celsius);
  };
  if (judged !== undefined) for (const network of judgedNetworks) add(network, judged);
  for (const valve of valves) {
    if (valve.network !== undefined && valve.localTemperature !== undefined) {
      add(valve.network, valve.localTemperature);
    }
  }
  const release = edge(floorC + FROST_FLOOR_HYSTERESIS_C);
  const frost = new Set<string>();
  for (const [network, readings] of sources) {
    const limit = latched.has(network) ? release : floorC;
    if (readings.some((celsius) => celsius < limit)) frost.add(network);
  }
  return frost;
}

function requestOf(
  networks: ReadonlyMap<string, HeatRequestReason>,
  mode: HeatRequestMode,
  heldOff: HeatHeldOff | undefined,
  undecided: boolean,
  temperature: number | undefined,
  implausible: readonly string[],
): HeatRequest {
  const present = new Set(networks.values());
  const reason = HEAT_REQUEST_REASONS.find((candidate) => present.has(candidate));
  return {
    calling: networks.size > 0,
    reason,
    counted: reason === "frost_floor" || mode === "count",
    heldOff,
    undecided,
    temperature,
    networks,
    implausible,
  };
}

function edge(celsius: number): number {
  return roundHalfUp(celsius, EDGE_STEP_C);
}

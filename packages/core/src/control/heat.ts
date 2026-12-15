import { EMPTY_ROOM_HEAT, roomHeatRequest } from "../heat-demand.ts";
import type {
  HeatHeldOff,
  HeatRequest,
  HeatValveInput,
  RoomHeatInput,
  RoomHeatMemory,
} from "../heat-demand.ts";
import { heatNetworksOf, networkTiming } from "../heat-network.ts";
import {
  INITIAL_HEAT_OUTPUT,
  entityIdOf,
  heatHold,
  heatOutputCommand,
  heatOutputStep,
  inputsStale,
} from "../heat-output.ts";
import type { HeatNetworkMemory, HeatOutputState, OutputMemory } from "../heat-output.ts";
import type { Membership } from "../ledger.ts";
import type { HeatMemory } from "../memory.ts";
import type { Config } from "../model.ts";
import {
  problemFrostFloor,
  HA_LINK_KEY,
  problemHeatFailSafe,
  problemHeatOutputMaxOn,
  problemHeatOutputNotArmed,
  problemValveTemperatureImplausible,
  roomTarget,
} from "../status.ts";
import type { HeatNetworkStatus, Problem, SeasonStatus, ValveStatus } from "../status.ts";
import type { ThermostatState } from "../thermostat.ts";
import type { RoomPlan } from "./rooms.ts";
import { linkUp } from "./world.ts";
import type { Effect, World } from "./world.ts";

// Heat demand -----------------------------------------------------------------------------------

/** A network's memory outside its hold, wanting nothing. */
const NO_HOLD: HeatNetworkMemory = { holdSince: undefined, wantSince: undefined };

/**
 * The heat step's result. `requests` holds each planned room's request; `networks` is undefined
 * while the config or the state file is unreadable, and so is `heatOutputs`, the networks' saved
 * states after the step (the state's own map when unchanged).
 */
type HeatStep = Readonly<{
  requests: ReadonlyMap<string, HeatRequest>;
  networks: readonly HeatNetworkStatus[] | undefined;
  heatOutputs: ReadonlyMap<string, HeatOutputState> | undefined;
  memory: HeatMemory;
  effects: readonly Effect[];
  problems: readonly Problem[];
}>;

/** What holds the room's valves off, in order: the window, the season hold, the room off. */
function heatHeldOff(plan: RoomPlan): HeatHeldOff | undefined {
  if (plan.window.holdsValves) return "window";
  if (plan.season.holdsValves) return "season";
  if (plan.thermostat?.kind === "off") return "off";
  return undefined;
}

/**
 * The `below_target` target (D4): undefined while the room is off, the Away °C while the Away hold
 * holds the valves, otherwise the room's target.
 */
function heatTarget(plan: RoomPlan, now: Temporal.ZonedDateTime): number | undefined {
  if (plan.thermostat?.kind === "off") return undefined;
  if (plan.house.holdsValves) return plan.house.celsius;
  return roomTarget(plan.week, now, plan.thermostat);
}

/** The room's managed valves as its heat request reads them: liveness, readings and network. */
export function heatValves(
  world: World,
  plan: RoomPlan,
  kinds: ReadonlyMap<string, Membership>,
  statuses: ReadonlyMap<string, ValveStatus>,
): readonly HeatValveInput[] {
  return plan.room.valves.flatMap(({ valveId }): HeatValveInput[] => {
    if (kinds.get(valveId) !== "managed") return [];
    const status = statuses.get(valveId);
    const readings = world.devices.get(valveId)?.state?.readings;
    return [
      {
        valveId,
        network: status?.heatNetwork,
        liveness: status?.liveness ?? "unknown",
        localTemperature: readings?.localTemperature,
        running: readings?.running,
      },
    ];
  });
}

/**
 * The room's latest observation (D6): its used sensors' `seenAt`, unobservable sensors left out,
 * and its managed valves' `heardAt`; undefined when there is none.
 */
function observedAt(
  world: World,
  plan: RoomPlan,
  kinds: ReadonlyMap<string, Membership>,
): number | undefined {
  const instants: number[] = [];
  for (const id of plan.temperature.used) {
    const seenAt = world.sensors.get(id)?.seenAt;
    if (!world.unobservableSensors.has(id) && seenAt !== undefined) instants.push(seenAt);
  }
  for (const { valveId } of plan.room.valves) {
    const heardAt = world.devices.get(valveId)?.state?.heardAt;
    if (kinds.get(valveId) === "managed" && heardAt !== undefined) instants.push(heardAt);
  }
  return instants.length === 0 ? undefined : Math.max(...instants);
}

/** The map with only the given keys; `map` itself when it holds no other. */
function onlyKeys<V>(
  map: ReadonlyMap<string, V>,
  keys: ReadonlySet<string>,
): ReadonlyMap<string, V> {
  if ([...map.keys()].every((key) => keys.has(key))) return map;
  return new Map([...map].filter(([key]) => keys.has(key)));
}

/**
 * Heat demand in the tick (plan 4a), after the valve loop. While the config and the state file are
 * readable, each network's hold runs first (D8); then each planned room's request, its `holding`
 * from its valves' networks; then each network's output step over the rooms it counts (D35) and
 * each output's command (D11). Networks and output entities that are gone are dropped from the
 * memory and the saved states (D14, D32). With the config unreadable the memory is kept; with the
 * state file unreadable the rooms are judged (holding nothing) and the networks' memory is kept.
 */
export function stepHeat(
  world: World,
  config: Config | undefined,
  state: ThermostatState | undefined,
  plans: ReadonlyMap<string, RoomPlan>,
  kinds: ReadonlyMap<string, Membership>,
  statuses: ReadonlyMap<string, ValveStatus>,
  season: SeasonStatus | undefined,
  held: boolean,
  nowMs: number,
): HeatStep {
  const memory = world.memory.heat;
  if (config === undefined) {
    return {
      requests: new Map(),
      networks: undefined,
      heatOutputs: undefined,
      memory,
      effects: [],
      problems: [],
    };
  }
  const { heatDemand, frostFloorC, heatOutput } = config.settings;
  const networks = heatNetworksOf(config);
  const valves = new Map<string, readonly HeatValveInput[]>();
  for (const [roomId, plan] of plans) valves.set(roomId, heatValves(world, plan, kinds, statuses));
  const roomValves = (roomId: string): readonly HeatValveInput[] => valves.get(roomId) ?? [];
  const networkValves = (networkId: string): readonly HeatValveInput[] =>
    [...valves.values()].flat().filter((valve) => valve.network === networkId);

  // Each network's hold (D8), over the rooms with a managed valve in it (D6).
  const holds = new Map<string, Readonly<{ holding: boolean; memory: HeatNetworkMemory }>>();
  const stale = new Map<string, boolean>();
  if (state !== undefined) {
    for (const network of networks) {
      const observations = [...plans].flatMap(([roomId, plan]) =>
        roomValves(roomId).some((valve) => valve.network === network.id)
          ? [{ seasonHeld: plan.season.holdsValves, observedAt: observedAt(world, plan, kinds) }]
          : [],
      );
      const isStale = inputsStale(observations, heatOutput.staleAfterMs, nowMs);
      const undecided = networkValves(network.id).some((valve) => valve.liveness === "unknown");
      stale.set(network.id, isStale);
      holds.set(
        network.id,
        heatHold(
          memory.networks.get(network.id),
          isStale,
          undecided,
          heatOutput.staleAfterMs,
          nowMs,
        ),
      );
    }
  }

  // Each planned room's request.
  const requests = new Map<string, HeatRequest>();
  const rooms = new Map<string, RoomHeatMemory>();
  const problems: Problem[] = [];
  for (const [roomId, plan] of plans) {
    const inputs = roomValves(roomId);
    const input: RoomHeatInput = {
      temperature: plan.temperature.value,
      target: heatTarget(plan, world.now),
      heldOff: heatHeldOff(plan),
      mode: plan.room.heatRequest,
      holding: inputs.some(
        (valve) => valve.network !== undefined && holds.get(valve.network)?.holding === true,
      ),
      valves: inputs,
    };
    const judged = roomHeatRequest(
      input,
      memory.rooms.get(roomId) ?? EMPTY_ROOM_HEAT,
      heatDemand,
      frostFloorC,
      nowMs,
    );
    requests.set(roomId, judged.request);
    rooms.set(roomId, judged.memory);
    if (judged.request.reason === "frost_floor") problems.push(problemFrostFloor(roomId));
    for (const valveId of judged.request.implausible) {
      problems.push(problemValveTemperatureImplausible(valveId));
    }
  }
  if (state === undefined) {
    return {
      requests,
      networks: undefined,
      heatOutputs: undefined,
      memory: { ...memory, rooms },
      effects: [],
      problems,
    };
  }

  // Each network's output step and its outputs' commands.
  const ids = new Set(networks.map((network) => network.id));
  const saved = onlyKeys(state.heatOutputs, ids);
  const heatOutputs = new Map(saved);
  let outputsChanged = saved !== state.heatOutputs;
  const networkMemory = new Map<string, HeatNetworkMemory>();
  const outputMemory = new Map<string, OutputMemory>();
  const effects: Effect[] = [];
  const statusList: HeatNetworkStatus[] = [];
  const gates = { held, linkUp: linkUp(world, HA_LINK_KEY) };
  for (const network of networks) {
    const id = network.id;
    const hold = holds.get(id) ?? { holding: false, memory: NO_HOLD };
    // D35: a network counts a room that calls it for `frost_floor`, or whose mode is `count`.
    const counted = [...plans].flatMap(([roomId, plan]) => {
      const reason = requests.get(roomId)?.networks.get(id);
      if (reason === undefined) return [];
      const counts = reason === "frost_floor" || plan.room.heatRequest === "count";
      return counts ? [{ roomId, reason }] : [];
    });
    const frost = [...requests.values()].some((r) => r.networks.get(id) === "frost_floor");
    // D7: the season allows heating and a valve of the network shows a mode that is not off.
    const failSafeOn =
      season?.heating.allowed === true &&
      networkValves(id).some((valve) => {
        const mode = world.devices.get(valve.valveId)?.state?.readings.mode;
        return mode !== undefined && mode !== "off";
      });
    const before = saved.get(id) ?? INITIAL_HEAT_OUTPUT;
    const isStale = stale.get(id) ?? false;
    const step = heatOutputStep(
      before,
      hold.memory,
      { counted: counted.length, frost, stale: isStale, holding: hold.holding, failSafeOn },
      networkTiming(network, heatOutput),
      nowMs,
    );
    networkMemory.set(id, step.memory);
    if (step.state !== before) {
      heatOutputs.set(id, step.state);
      outputsChanged = true;
    }
    const hasOutputs = network.outputs.length > 0;
    // Whenever the fail-safe decides (stale outside the hold), whatever the shown reason: the
    // network may be held off, or waiting on a timer, while there is no fresh input.
    if (isStale && !hold.holding) problems.push(problemHeatFailSafe(id, hasOutputs));
    if (step.reason === "max_on" && hasOutputs) problems.push(problemHeatOutputMaxOn(id));
    if (hasOutputs && !network.armed) problems.push(problemHeatOutputNotArmed(id));
    for (const output of network.outputs) {
      const entity = entityIdOf(output.entity);
      const command = heatOutputCommand(
        id,
        output,
        network.armed,
        step.state.on,
        world.heatOutputs.get(entity),
        gates,
        memory.outputs.get(entity),
        nowMs,
      );
      outputMemory.set(entity, command.memory);
      problems.push(...command.problems);
      if (command.command !== undefined) {
        effects.push({
          kind: "setHeatOutput",
          networkId: id,
          ...command.command,
          heat: step.state.on,
        });
      }
    }
    statusList.push({
      networkId: id,
      name: network.name,
      implicit: config.heatNetworks.length === 0,
      on: step.state.on,
      since: step.state.since,
      reason: step.reason,
      want: step.want,
      stale: isStale,
      armed: network.armed,
      rooms: counted,
      outputs: network.outputs.map((output) => {
        const entity = entityIdOf(output.entity);
        return {
          entity,
          invert: output.invert,
          entityState: world.heatOutputs.get(entity)?.state,
        };
      }),
    });
  }
  return {
    requests,
    networks: statusList,
    heatOutputs: outputsChanged ? heatOutputs : state.heatOutputs,
    memory: { rooms, networks: networkMemory, outputs: outputMemory },
    effects,
    problems,
  };
}

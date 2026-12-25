import { describe, it } from "vitest";
import {
  entityIdOf,
  HEAT_OUTPUT_MIN_PULSE_MS,
  INITIAL_HEAT_OUTPUT,
  networkTiming,
} from "../../src/index.ts";
import { HEAT_NETS } from "./driver.ts";
import { createRig, faultPlan, quiesce } from "./faults.ts";
import { findings, memoized, holds, SLOW_MS } from "./properties.ts";
import type { HeatOutputState, HeatTiming, World } from "../../src/index.ts";
import type { FaultPlan, Rig } from "./faults.ts";

// Heat networks (plan 4a) ---------------------------------------------------------------------------

/** The heat properties: they check the networks and their outputs, over plans of their own (`heat` subset). */
type HeatId =
  | "heat.times.minOn"
  | "heat.times.minOff"
  | "heat.times.maxOn"
  | "heat.commands.armed"
  | "heat.commands.waterSupply"
  | "heat.commands.network"
  | "heat.following"
  | "heat.frost.calls"
  | "heat.frost.want";

/** The entity no test may ever switch (spec, anti-goals). */
const WATER_SUPPLY = "switch.valve_water_supply";

/** Each configured network's timings in a world whose config is readable; undefined otherwise. */
function heatTimings(world: World): ReadonlyMap<string, HeatTiming> | undefined {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) return undefined;
  return new Map(
    config.heatNetworks.map((network) => [
      network.id,
      networkTiming(network, config.settings.heatOutput),
    ]),
  );
}

/**
 * An on span the ticks decided: on since `since`, last seen on at `lastTick`; `watched` while every
 * tick since `since` stepped its network.
 */
interface OnSpan {
  since: number;
  lastTick: number;
  watched: boolean;
}

/**
 * The minimum times, per network. Over the saved states (`thermostats().heatOutputs`, after every
 * step): an on→off that is not a `max_on` pulse comes at least `min_on` after the on, and an off→on
 * at least `min_off` after the off, and at least the pulse after a pulse. Over the states the ticks
 * decide (`TickResult.heat`): an on span that every tick stepped the network through ends within
 * `max_on` plus the step that ended it. A tick that cannot step the network (the config or the
 * state unreadable, the network deleted) cannot end a span, so such a span is not judged. A saved
 * state that disappears (its network deleted) is forgotten.
 */
function watchHeatTimes(rig: Rig, found: (id: HeatId, text: string) => void): void {
  const { sim } = rig;
  const saved = new Map<string, HeatOutputState>();
  /** When each network's last saved pulse began. */
  const pulses = new Map<string, number>();
  const spans = new Map<string, OnSpan>();
  let timings: ReadonlyMap<string, HeatTiming> = new Map();
  rig.onStep(({ world, result }) => {
    timings = heatTimings(world) ?? timings;
    const nowMs = world.now.epochMilliseconds;
    const at = `${String(sim.elapsed() / 1000)}s`;
    const states = sim.thermostats().heatOutputs;
    for (const id of [...saved.keys()]) if (!states.has(id)) saved.delete(id);
    for (const [id, next] of states) {
      const before = saved.get(id);
      saved.set(id, next);
      if (next.pulse && !next.on) pulses.set(id, next.since);
      const timing = timings.get(id);
      if (before === undefined || timing === undefined || before.since === next.since) continue;
      const span = next.since - before.since;
      if (before.on && !next.on && !next.pulse && span < timing.minOnMs) {
        found("heat.times.minOn", `${id} went off at ${at} after ${String(span / 1000)}s on`);
      }
      if (!before.on && next.on) {
        const pulse = pulses.get(id) === before.since;
        const least = pulse ? Math.max(timing.minOffMs, HEAT_OUTPUT_MIN_PULSE_MS) : timing.minOffMs;
        if (span < least) {
          found(
            "heat.times.minOff",
            `${id} went on at ${at} after ${String(span / 1000)}s off${pulse ? " (a pulse)" : ""}`,
          );
        }
      }
    }
    const decided = new Map((result.heat ?? []).map((status) => [status.networkId, status]));
    for (const [id, span] of spans) if (!decided.has(id)) span.watched = false;
    for (const [id, status] of decided) {
      const span = spans.get(id);
      if (status.on && span?.since === status.since) {
        span.lastTick = nowMs;
        continue;
      }
      if (span !== undefined) {
        spans.delete(id);
        const length = nowMs - span.since;
        const maxOnMs = timings.get(id)?.maxOnMs;
        if (span.watched && maxOnMs !== undefined && length > maxOnMs + (nowMs - span.lastTick)) {
          found("heat.times.maxOn", `${id} was on ${String(length / 1000)}s until ${at}`);
        }
      }
      if (status.on) spans.set(id, { since: status.since, lastTick: nowMs, watched: true });
    }
  });
}

/**
 * Every `setHeatOutput` a tick decides: its world has the network, armed, writes not held, the
 * `ha` link up and the state file readable; it never names the water supply; and it names an
 * output of its own network. `stop` also reports one that went out outside a tick.
 */
function watchHeatCommands(
  rig: Rig,
  found: (id: HeatId, text: string) => void,
): Readonly<{ stop: () => void }> {
  const { sim } = rig;
  let seen = 0;
  rig.onStep(({ world, effects }) => {
    const at = `${String(sim.elapsed() / 1000)}s`;
    const config = world.configState === "ok" ? world.stored?.config : undefined;
    for (const { effect } of effects) {
      if (effect.kind !== "setHeatOutput") continue;
      seen += 1;
      const sent = `${effect.entity} ${effect.on ? "on" : "off"} for ${effect.networkId} at ${at}`;
      const network = config?.heatNetworks.find((n) => n.id === effect.networkId);
      const why = [
        network === undefined ? "the network missing" : undefined,
        network?.armed === false ? "not armed" : undefined,
        config?.settings.holdWrites === true ? "writes held" : undefined,
        world.links.ha !== true ? "the ha link down" : undefined,
        world.thermostats === undefined ? "the state file unreadable" : undefined,
      ].filter((reason) => reason !== undefined);
      if (why.length > 0) found("heat.commands.armed", `${sent} with ${why.join(", ")}`);
      if (effect.entity === WATER_SUPPLY) found("heat.commands.waterSupply", sent);
      const own = network?.outputs.some((output) => entityIdOf(output.entity) === effect.entity);
      if (network !== undefined && own !== true) found("heat.commands.network", sent);
    }
  });
  return {
    stop: () => {
      const all = sim.log().filter(({ effect }) => effect.kind === "setHeatOutput").length;
      if (all !== seen) {
        found("heat.commands.armed", `${String(all - seen)} setHeatOutput went out outside a tick`);
      }
    },
  };
}

/**
 * At every tick that steps the networks, for each network past its hold (its reason is not
 * `start_hold`) with fresh inputs: a planned room whose used sensor reads below the frost floor,
 * with a managed valve in that network (among its live or undecided valves, or among all of them
 * when none is, D30), calls that network for `frost_floor`, and the network wants heat.
 */
function watchFrost(rig: Rig, found: (id: HeatId, text: string) => void): void {
  rig.onStep(({ world, result }) => {
    const config = world.configState === "ok" ? world.stored?.config : undefined;
    if (config === undefined || result.heat === undefined) return;
    const floor = config.settings.frostFloorC;
    const at = `${String(rig.sim.elapsed() / 1000)}s`;
    for (const room of result.rooms.values()) {
      const temperature = room.currentTemperature;
      if (temperature === undefined || temperature >= floor) continue;
      const managed = room.valves.filter(
        (valve) => valve.membership === "managed" && valve.heatNetwork !== undefined,
      );
      const decided = managed.filter((valve) => valve.liveness !== "silent");
      const networks = new Set((decided.length > 0 ? decided : managed).map((v) => v.heatNetwork));
      for (const status of result.heat) {
        const id = status.networkId;
        if (status.stale || status.reason === "start_hold" || !networks.has(id)) continue;
        const where = `${room.roomId} at ${String(temperature)} °C for ${id} at ${at}`;
        const reason = room.heatRequest?.networks.get(id);
        if (reason !== "frost_floor") found("heat.frost.calls", `${where}: ${String(reason)}`);
        if (!status.want) found("heat.frost.want", `${where}: ${status.reason}`);
      }
    }
  });
}

/**
 * After quiesce: each armed network, with writes not held, the config and the state readable, the
 * `ha` link up, its output's fault `ok` and no `outputHand` since quiesce began, has its entity
 * showing its saved state (inverted when its output is).
 */
function checkFollowing(
  rig: Rig,
  quiescedAt: number,
  found: (id: HeatId, text: string) => void,
): void {
  const { sim } = rig;
  const world = sim.world();
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  const states = world.thermostats?.heatOutputs;
  if (config === undefined || states === undefined) return;
  if (config.settings.holdWrites || world.links.ha !== true) return;
  for (const network of config.heatNetworks) {
    const net = HEAT_NETS.find((candidate) => candidate === network.id);
    const output = network.outputs[0];
    if (!network.armed || net === undefined || output === undefined) continue;
    const entity = sim.heatOutput(net);
    const hand = rig.applied.some(
      ({ at, fault }) => at >= quiescedAt && fault.k === "outputHand" && fault.net === net,
    );
    if (entity.fault !== "ok" || hand) continue;
    const on = (states.get(network.id) ?? INITIAL_HEAT_OUTPUT).on !== output.invert;
    if (entity.state !== (on ? "on" : "off")) {
      found(
        "heat.following",
        `${net}'s entity shows ${entity.state}, its network wants it ${on ? "on" : "off"}`,
      );
    }
  }
}

/** Runs a plan over `modelConfig` with the plan's heat networks, then quiesces. */
function runHeat(plan: FaultPlan): ReadonlyMap<HeatId, readonly string[]> {
  const { found, add } = findings<HeatId>();
  const heat = plan.initial.heat;
  const rig = createRig(plan.initial, heat === undefined ? {} : { heatNetworks: heat });
  watchHeatTimes(rig, add);
  const commands = watchHeatCommands(rig, add);
  watchFrost(rig, add);
  rig.run(plan);
  const quiescedAt = rig.sim.now();
  quiesce(rig.sim);
  commands.stop();
  checkFollowing(rig, quiescedAt, add);
  return found;
}

const heatReportOf = memoized(runHeat);

describe("simulator", () => {
  /** A property over the `heat` plans; the first one runs them, the others read the memo. */
  function heatPropertyTest(name: string, id: HeatId): void {
    it(
      name,
      () => {
        holds(faultPlan({ subset: "heat" }), [id], heatReportOf);
      },
      SLOW_MS,
    );
  }

  describe("minimum times (heat subset, networks configured)", () => {
    describe("Over every run, per network", () => {
      heatPropertyTest(
        "each saved on→off not ended by max_on follows an on span of at least min_on",
        "heat.times.minOn",
      );
      heatPropertyTest(
        "each saved off→on follows an off span of at least min_off, and at least the pulse after a max_on off",
        "heat.times.minOff",
      );
      heatPropertyTest("no on span lasts longer than max_on plus one step", "heat.times.maxOn");
    });
  });

  describe("no command unless armed (heat subset)", () => {
    describe("Over every run", () => {
      heatPropertyTest(
        "no setHeatOutput at a tick whose world has that network missing, not armed, writes held, the ha link down, or the state file unreadable",
        "heat.commands.armed",
      );
      heatPropertyTest(
        "no setHeatOutput names switch.valve_water_supply",
        "heat.commands.waterSupply",
      );
      heatPropertyTest(
        "no setHeatOutput names an entity of another network than its networkId",
        "heat.commands.network",
      );
    });
  });

  describe("following (heat subset)", () => {
    describe("After quiesce with a network armed, writes not held, config and state readable, the ha link up, its output fault ok, and no outputHand since quiesce began", () => {
      heatPropertyTest(
        "its entity shows the network's saved state (inverted when invert is set)",
        "heat.following",
      );
    });
  });

  describe("frost floor wants heat (heat subset)", () => {
    describe("At every tick with config and state readable, past the network's hold, inputs fresh, and a planned room with a valve in that network whose used sensor reads below the floor", () => {
      heatPropertyTest("the room calls that network for frost_floor", "heat.frost.calls");
      heatPropertyTest("that network's want is true", "heat.frost.want");
    });
  });
});

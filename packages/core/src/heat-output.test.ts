import { describe, expect, it } from "vitest";
import {
  INITIAL_HEAT_OUTPUT,
  heatHold,
  heatOutputCommand,
  heatOutputStep,
  inputsStale,
} from "./heat-output.ts";
import type {
  HeatCommandGates,
  HeatNetworkMemory,
  HeatOutputReading,
  HeatOutputState,
  HouseHeatInput,
  OutputMemory,
  RoomObservation,
} from "./heat-output.ts";
import type { HeatOutputRef, HeatTiming } from "./model.ts";
import { problemHeatOutputMissing, problemHeatOutputNotFollowing } from "./status.ts";

const NOW = 1_800_000_000_000;
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const STALE_AFTER_MS = 120 * MINUTE_MS;
/** A short stale_after, so a hold that outlasts it can be walked minute by minute. */
const SHORT_STALE_AFTER_MS = 15 * MINUTE_MS;
const TIMING: HeatTiming = {
  minRooms: 1,
  onDelayMs: 30 * SECOND_MS,
  minOnMs: 5 * MINUTE_MS,
  minOffMs: 5 * MINUTE_MS,
  maxOnMs: 6 * HOUR_MS,
};
const ENTITY = "switch.boiler";
const OUTPUT: HeatOutputRef = { entity: `ha:${ENTITY}`, invert: false };
const INVERTED: HeatOutputRef = { entity: `ha:${ENTITY}`, invert: true };
const OPEN: HeatCommandGates = { held: false, linkUp: true };

function observed(
  agoMs: number | undefined,
  options: { seasonHeld?: boolean } = {},
): RoomObservation {
  return {
    seasonHeld: options.seasonHeld ?? false,
    observedAt: agoMs === undefined ? undefined : NOW - agoMs,
  };
}

function network(
  options: { holdSince?: number | undefined; wantSince?: number | undefined } = {},
): HeatNetworkMemory {
  return { holdSince: options.holdSince, wantSince: options.wantSince };
}

function output(on: boolean, sinceAgoMs: number, pulse = false): HeatOutputState {
  return { on, since: NOW - sinceAgoMs, pulse };
}

function house(options: Partial<HouseHeatInput> = {}): HouseHeatInput {
  return {
    counted: 0,
    frost: false,
    stale: false,
    holding: false,
    failSafeOn: false,
    ...options,
  };
}

/** One step with one counted call (want) or none, as `TIMING` with `timing` over it. */
function step(
  saved: HeatOutputState,
  input: HouseHeatInput,
  memory: HeatNetworkMemory = network(),
  timing: Partial<HeatTiming> = {},
  nowMs: number = NOW,
): ReturnType<typeof heatOutputStep> {
  return heatOutputStep(saved, memory, input, { ...TIMING, ...timing }, nowMs);
}

/** Wanting since long before `NOW`, past any on-delay. */
const WANTING = network({ wantSince: NOW - HOUR_MS });

function reading(state: HeatOutputReading["state"], entityId = ENTITY): HeatOutputReading {
  return { entityId, state };
}

function remembered(on: boolean, agoMs: number, unfollowed: number): OutputMemory {
  return { lastCommand: { on, at: NOW - agoMs }, unfollowed };
}

function command(
  options: {
    output?: HeatOutputRef;
    armed?: boolean;
    on?: boolean;
    reading?: HeatOutputReading | undefined;
    gates?: HeatCommandGates;
    memory?: OutputMemory | undefined;
  } = {},
): ReturnType<typeof heatOutputCommand> {
  return heatOutputCommand(
    "a",
    options.output ?? OUTPUT,
    options.armed ?? true,
    options.on ?? true,
    "reading" in options ? options.reading : reading("off"),
    options.gates ?? OPEN,
    options.memory,
    NOW,
  );
}

describe("heat-output", () => {
  describe("inputsStale", () => {
    describe("With one room observed 119 min ago, stale_after 120 min", () => {
      it("is false", () => {
        expect(inputsStale([observed(119 * MINUTE_MS)], STALE_AFTER_MS, NOW)).toBe(false);
      });
    });
    describe("With every room observed 121 min ago", () => {
      it("is true", () => {
        const rooms = [observed(121 * MINUTE_MS), observed(121 * MINUTE_MS)];
        expect(inputsStale(rooms, STALE_AFTER_MS, NOW)).toBe(true);
      });
    });
    describe("With a room never observed and another 121 min ago", () => {
      it("is true", () => {
        const rooms = [observed(undefined), observed(121 * MINUTE_MS)];
        expect(inputsStale(rooms, STALE_AFTER_MS, NOW)).toBe(true);
      });
    });
    describe("With a season-held room observed now and the other 121 min ago", () => {
      it("is true", () => {
        const rooms = [observed(0, { seasonHeld: true }), observed(121 * MINUTE_MS)];
        expect(inputsStale(rooms, STALE_AFTER_MS, NOW)).toBe(true);
      });
    });
    describe("With every room season-held", () => {
      it("is false", () => {
        const rooms = [
          observed(121 * MINUTE_MS, { seasonHeld: true }),
          observed(undefined, { seasonHeld: true }),
        ];
        expect(inputsStale(rooms, STALE_AFTER_MS, NOW)).toBe(false);
      });
    });
    describe("With no room", () => {
      it("is false", () => {
        expect(inputsStale([], STALE_AFTER_MS, NOW)).toBe(false);
      });
    });
  });

  describe("heatHold", () => {
    describe("At a start with inputs stale", () => {
      it("holds", () => {
        expect(heatHold(undefined, true, false, STALE_AFTER_MS, NOW).holding).toBe(true);
      });
      it("starts holdSince at now", () => {
        expect(heatHold(undefined, true, false, STALE_AFTER_MS, NOW).memory.holdSince).toBe(NOW);
      });
    });
    describe("At a start with a sensor fresh and every valve unknown", () => {
      it("holds", () => {
        expect(heatHold(undefined, false, true, STALE_AFTER_MS, NOW).holding).toBe(true);
      });
    });
    describe("At a start with inputs fresh and no valve undecided", () => {
      it("does not hold in the same tick", () => {
        expect(heatHold(undefined, false, false, STALE_AFTER_MS, NOW).holding).toBe(false);
      });
      it("clears holdSince", () => {
        const { memory } = heatHold(undefined, false, false, STALE_AFTER_MS, NOW);
        expect(memory.holdSince).toBeUndefined();
      });
    });
    describe("With inputs stale for stale_after since holdSince", () => {
      it("stops holding", () => {
        const memory = network({ holdSince: NOW - STALE_AFTER_MS });
        expect(heatHold(memory, true, false, STALE_AFTER_MS, NOW).holding).toBe(false);
      });
    });
    describe("After a z2m link_up 3 min ago with every valve unknown", () => {
      it("holds", () => {
        const memory = network({ holdSince: NOW - 3 * MINUTE_MS });
        expect(heatHold(memory, false, true, STALE_AFTER_MS, NOW).holding).toBe(true);
      });
    });
    describe("After a z2m link_up 15 min ago with a valve still unknown", () => {
      it("stops holding", () => {
        const memory = network({ holdSince: NOW - 15 * MINUTE_MS });
        expect(heatHold(memory, false, true, SHORT_STALE_AFTER_MS, NOW).holding).toBe(false);
      });
    });
    describe("With the link flapping every 5 min, never fully decided, for 20 min, stale_after 15 min", () => {
      it("stops holding after stale_after from the first holdSince", () => {
        let memory: HeatNetworkMemory = network();
        const holding: boolean[] = [];
        for (let minute = 0; minute <= 20; minute++) {
          // Each link-up (every 5 min) makes every valve unknown; in between some stay unknown.
          const result = heatHold(
            memory,
            false,
            true,
            SHORT_STALE_AFTER_MS,
            NOW + minute * MINUTE_MS,
          );
          holding.push(result.holding);
          memory = result.memory;
        }
        expect(holding).toEqual([
          ...Array<boolean>(15).fill(true),
          ...Array<boolean>(6).fill(false),
        ]);
      });
    });
    describe("With a fully decided, fresh tick between two link-ups", () => {
      it("clears holdSince, so the next link-up holds again", () => {
        const memory = network({ holdSince: NOW - 20 * MINUTE_MS });
        const first = heatHold(memory, false, false, STALE_AFTER_MS, NOW);
        const next = heatHold(first.memory, false, true, STALE_AFTER_MS, NOW + MINUTE_MS);
        expect([first.memory.holdSince, next.holding, next.memory.holdSince]).toEqual([
          undefined,
          true,
          NOW + MINUTE_MS,
        ]);
      });
    });
    describe("With a fresh decided tick before, then inputs stale", () => {
      it("does not hold (fail-safe applies)", () => {
        const fresh = heatHold(network(), false, false, STALE_AFTER_MS, NOW);
        const stale = heatHold(fresh.memory, true, false, STALE_AFTER_MS, NOW + 121 * MINUTE_MS);
        const input = house({ stale: true, holding: stale.holding, failSafeOn: true });
        const step = heatOutputStep(
          output(true, 10 * MINUTE_MS),
          stale.memory,
          input,
          TIMING,
          NOW + 121 * MINUTE_MS,
        );
        expect([stale.holding, stale.memory.holdSince, step.reason]).toEqual([
          false,
          undefined,
          "fail_safe",
        ]);
      });
    });
  });

  describe("heatOutputStep", () => {
    describe("With holding, saved on since 2 h", () => {
      const saved = output(true, 2 * HOUR_MS);
      const result = step(saved, house({ holding: true }));
      it("keeps the saved state", () => {
        expect(result.state).toBe(saved);
      });
      it("gives reason start_hold and want true", () => {
        expect([result.reason, result.want]).toEqual(["start_hold", true]);
      });
    });
    describe("With holding, saved on for max_on", () => {
      it("turns off with pulse and reason max_on", () => {
        const result = step(output(true, 6 * HOUR_MS), house({ holding: true, counted: 1 }));
        expect([result.state, result.reason]).toEqual([
          { on: false, since: NOW, pulse: true },
          "max_on",
        ]);
      });
    });
    describe("With one counted call, min_rooms 1, off for 10 min, wanting for 29 s, on_delay 30 s", () => {
      it("stays off with reason on_delay", () => {
        const saved = output(false, 10 * MINUTE_MS);
        const result = step(saved, house({ counted: 1 }), network({ wantSince: NOW - 29_000 }));
        expect([result.state, result.reason]).toEqual([saved, "on_delay"]);
      });
    });
    describe("With the same call wanting for 30 s", () => {
      it("turns on since now with reason demand", () => {
        const saved = output(false, 10 * MINUTE_MS);
        const result = step(saved, house({ counted: 1 }), network({ wantSince: NOW - 30_000 }));
        expect([result.state, result.reason]).toEqual([
          { on: true, since: NOW, pulse: false },
          "demand",
        ]);
      });
    });
    describe("With on_delay 0 and want starting now, off for 10 min", () => {
      it("turns on at once", () => {
        const result = step(output(false, 10 * MINUTE_MS), house({ counted: 1 }), network(), {
          onDelayMs: 0,
        });
        expect([result.state, result.memory.wantSince]).toEqual([
          { on: true, since: NOW, pulse: false },
          NOW,
        ]);
      });
    });
    describe("With frost, no counted call, off for 10 min, wanting past on_delay", () => {
      it("turns on with reason frost_floor", () => {
        const result = step(output(false, 10 * MINUTE_MS), house({ frost: true }), WANTING);
        expect([result.state.on, result.reason]).toEqual([true, "frost_floor"]);
      });
    });
    describe("With two counted calls and min_rooms 3", () => {
      it("stays off with reason idle", () => {
        const saved = output(false, 10 * MINUTE_MS);
        const result = step(saved, house({ counted: 2 }), WANTING, { minRooms: 3 });
        expect([result.state, result.reason, result.want]).toEqual([saved, "idle", false]);
      });
    });
    describe("With want and off for 4 min, min_off 5 min", () => {
      it("stays off with reason min_off", () => {
        const saved = output(false, 4 * MINUTE_MS);
        const result = step(saved, house({ counted: 1 }), WANTING);
        expect([result.state, result.reason]).toEqual([saved, "min_off"]);
      });
    });
    describe("With want ended and on for 4 min, min_on 5 min", () => {
      it("stays on with reason min_on", () => {
        const saved = output(true, 4 * MINUTE_MS);
        const result = step(saved, house());
        expect([result.state, result.reason]).toEqual([saved, "min_on"]);
      });
    });
    describe("With want ended and on for 5 min", () => {
      it("turns off since now with reason idle, no pulse", () => {
        const result = step(output(true, 5 * MINUTE_MS), house());
        expect([result.state, result.reason]).toEqual([
          { on: false, since: NOW, pulse: false },
          "idle",
        ]);
      });
    });
    describe("With want and on for max_on", () => {
      it("turns off since now with pulse and reason max_on", () => {
        const result = step(output(true, 6 * HOUR_MS), house({ counted: 1 }), WANTING);
        expect([result.state, result.reason]).toEqual([
          { on: false, since: NOW, pulse: true },
          "max_on",
        ]);
      });
    });
    describe("With pulse and off for 4 min, min_off 5 min, want", () => {
      it("stays off with reason max_on", () => {
        const saved = output(false, 4 * MINUTE_MS, true);
        const result = step(saved, house({ counted: 1 }), WANTING);
        expect([result.state, result.reason]).toEqual([saved, "max_on"]);
      });
    });
    describe("With pulse and off for 5 min, want held past on_delay", () => {
      it("turns on with no pulse", () => {
        const result = step(output(false, 5 * MINUTE_MS, true), house({ counted: 1 }), WANTING);
        expect(result.state).toEqual({ on: true, since: NOW, pulse: false });
      });
    });
    describe("With pulse, min_off 0 and off for 30 s", () => {
      it("stays off with reason max_on", () => {
        const saved = output(false, 30 * SECOND_MS, true);
        const result = step(saved, house({ counted: 1 }), WANTING, { minOffMs: 0 });
        expect([result.state, result.reason]).toEqual([saved, "max_on"]);
      });
    });
    describe("With pulse, min_off 0 and off for 60 s, want past on_delay", () => {
      it("turns on", () => {
        const result = step(output(false, 60 * SECOND_MS, true), house({ counted: 1 }), WANTING, {
          minOffMs: 0,
        });
        expect(result.state).toEqual({ on: true, since: NOW, pulse: false });
      });
    });
    describe("With pulse ended and no want", () => {
      const saved = output(false, 10 * MINUTE_MS, true);
      const result = step(saved, house());
      it("clears the pulse", () => {
        expect(result.state).toEqual({ ...saved, pulse: false });
      });
      it("gives reason idle", () => {
        expect(result.reason).toBe("idle");
      });
    });
    describe("With inputs stale, no valve undecided past the hold, fail-safe on, off for 10 min, wanting past on_delay", () => {
      it("turns on with reason fail_safe", () => {
        const input = house({ stale: true, failSafeOn: true });
        const result = step(output(false, 10 * MINUTE_MS), input, WANTING);
        expect([result.state.on, result.reason]).toEqual([true, "fail_safe"]);
      });
    });
    describe("With inputs stale and fail-safe off, on for 10 min", () => {
      it("turns off with reason idle", () => {
        const input = house({ stale: true, failSafeOn: false, counted: 1 });
        const result = step(output(true, 10 * MINUTE_MS), input, WANTING);
        expect([result.state, result.reason]).toEqual([
          { on: false, since: NOW, pulse: false },
          "idle",
        ]);
      });
    });
    describe("With want flickering off for one tick", () => {
      it("restarts wantSince", () => {
        const saved = output(false, 10 * MINUTE_MS);
        const first = step(saved, house({ counted: 1 }), network({ wantSince: NOW - 10_000 }));
        const gap = step(saved, house(), first.memory, {}, NOW + 1000);
        const again = step(saved, house({ counted: 1 }), gap.memory, {}, NOW + 2000);
        expect([first.memory.wantSince, gap.memory.wantSince, again.memory.wantSince]).toEqual([
          NOW - 10_000,
          undefined,
          NOW + 2000,
        ]);
      });
    });
    describe("With since after now (clock went back), on, want ended", () => {
      it("stays on with reason min_on", () => {
        const saved = output(true, -10 * MINUTE_MS);
        const result = step(saved, house());
        expect([result.state, result.reason]).toEqual([saved, "min_on"]);
      });
    });
    describe("With nothing changing", () => {
      it("returns the saved state itself", () => {
        const saved = INITIAL_HEAT_OUTPUT;
        expect(step(saved, house()).state).toBe(saved);
      });
    });
  });

  describe("heatOutputCommand (after a Home Assistant restart)", () => {
    describe("Guard (passes before): with the link back, an armed network decided on and the entity reading off", () => {
      // After a restart the memory holds no command and the saved network `on` is what is compared.
      const saved = output(true, 2 * MINUTE_MS);
      const decided = step(saved, house({ counted: 1 }), WANTING);
      const result = command({ memory: undefined, reading: reading("off") });
      it("commands on at the first tick with the reading", () => {
        expect(result.command).toEqual({ entity: ENTITY, on: decided.state.on });
        expect(result.command?.on).toBe(true);
      });
      it("leaves the network's since and min_on unchanged", () => {
        expect(decided.state).toBe(saved);
      });
    });
    describe("Guard (passes before): with the network not armed", () => {
      it("commands nothing", () => {
        expect(command({ armed: false, memory: undefined, reading: reading("off") }).command).toBe(
          undefined,
        );
      });
    });
  });
  describe("heatOutputCommand", () => {
    describe("With an output, not armed, the entity off and the network on", () => {
      it("gives no command", () => {
        expect(command({ armed: false }).command).toBeUndefined();
      });
    });
    describe("With armed, the network on, the entity off", () => {
      const result = command();
      it("commands the entity id (without ha:) on", () => {
        expect(result.command).toEqual({ entity: ENTITY, on: true });
      });
      it("records lastCommand on at now and unfollowed 1", () => {
        expect(result.memory).toEqual({ lastCommand: { on: true, at: NOW }, unfollowed: 1 });
      });
    });
    describe("With armed, invert, the network on, the entity on", () => {
      it("commands entity off", () => {
        const result = command({ output: INVERTED, reading: reading("on") });
        expect(result.command).toEqual({ entity: ENTITY, on: false });
      });
    });
    describe("With armed, invert, the network on, the entity off", () => {
      const result = command({ output: INVERTED, memory: remembered(false, 90_000, 2) });
      it("gives no command", () => {
        expect(result.command).toBeUndefined();
      });
      it("resets unfollowed", () => {
        expect(result.memory.unfollowed).toBe(0);
      });
    });
    describe("With the same value commanded 59 s ago and the entity still differing", () => {
      it("gives no command", () => {
        expect(command({ memory: remembered(true, 59_000, 1) }).command).toBeUndefined();
      });
    });
    describe("With the same value commanded 60 s ago and the entity still differing", () => {
      const result = command({ memory: remembered(true, 60_000, 1) });
      it("commands again", () => {
        expect(result.command).toEqual({ entity: ENTITY, on: true });
      });
      it("counts unfollowed 2", () => {
        expect(result.memory).toEqual({ lastCommand: { on: true, at: NOW }, unfollowed: 2 });
      });
    });
    describe("With a new value and a command 10 s ago", () => {
      const result = command({ memory: remembered(false, 10_000, 2) });
      it("commands at once", () => {
        expect(result.command).toEqual({ entity: ENTITY, on: true });
      });
      it("counts unfollowed 1", () => {
        expect(result.memory.unfollowed).toBe(1);
      });
    });
    describe("With the third command sent", () => {
      it("raises nothing yet", () => {
        const result = command({ memory: remembered(true, 60_000, 2) });
        expect([result.memory.unfollowed, result.problems]).toEqual([3, []]);
      });
    });
    describe("With unfollowed reaching 3", () => {
      it("raises heat_output_not_following with subject entity and data network", () => {
        const result = command({ memory: remembered(true, 60_000, 3) });
        expect([result.memory.unfollowed, result.problems]).toEqual([
          4,
          [problemHeatOutputNotFollowing(ENTITY, "a", true)],
        ]);
        expect(result.problems[0]?.subject).toEqual({ kind: "entity", id: ENTITY });
        expect(result.problems[0]?.data).toEqual({ network: "a" });
      });
    });
    describe("With heat_output_not_following raised and the next repeat waiting", () => {
      it("keeps raising it", () => {
        const result = command({ memory: remembered(true, 30_000, 4) });
        expect([result.command, result.problems]).toEqual([
          undefined,
          [problemHeatOutputNotFollowing(ENTITY, "a", true)],
        ]);
      });
    });
    describe("With the entity matching after 3 unfollowed", () => {
      const result = command({ reading: reading("on"), memory: remembered(true, 30_000, 3) });
      it("raises nothing", () => {
        expect(result.problems).toEqual([]);
      });
      it("resets unfollowed", () => {
        expect(result.memory.unfollowed).toBe(0);
      });
    });
    describe("With writes held", () => {
      const result = command({
        gates: { held: true, linkUp: true },
        memory: remembered(true, 60_000, 2),
      });
      it("gives no command", () => {
        expect(result.command).toBeUndefined();
      });
      it("resets unfollowed", () => {
        expect(result.memory.unfollowed).toBe(0);
      });
    });
    describe("With the entity missing while writes are held", () => {
      it("raises heat_output_missing", () => {
        const result = command({
          gates: { held: true, linkUp: true },
          reading: reading("missing"),
        });
        expect(result.problems).toEqual([problemHeatOutputMissing(ENTITY, "a", "missing", true)]);
      });
    });
    describe("With the link down", () => {
      it("gives no command and no problem", () => {
        const result = command({
          gates: { held: false, linkUp: false },
          reading: reading("unavailable"),
        });
        expect([result.command, result.problems]).toEqual([undefined, []]);
      });
    });
    describe("With the entity unavailable while armed", () => {
      const result = command({ reading: reading("unavailable") });
      it("gives no command", () => {
        expect(result.command).toBeUndefined();
      });
      it("raises heat_output_missing with state unavailable", () => {
        expect(result.problems).toEqual([
          problemHeatOutputMissing(ENTITY, "a", "unavailable", true),
        ]);
        expect(result.problems[0]?.data.state).toBe("unavailable");
      });
    });
    describe("With an armed network whose entity reads unavailable", () => {
      it("raises heat_output_missing at critical", () => {
        const result = command({ reading: reading("unavailable") });
        expect(result.problems[0]).toMatchObject({
          kind: "heat_output_missing",
          severity: "critical",
        });
      });
    });
    describe("With the same network not armed", () => {
      it("raises heat_output_missing at error", () => {
        const result = command({ armed: false, reading: reading("unavailable") });
        expect(result.problems[0]).toMatchObject({
          kind: "heat_output_missing",
          severity: "error",
        });
      });
    });
    describe("With an armed network past the not-following count", () => {
      it("raises heat_output_not_following at critical", () => {
        const result = command({ memory: remembered(true, 60_000, 3) });
        expect(result.problems[0]).toMatchObject({
          kind: "heat_output_not_following",
          severity: "critical",
        });
      });
    });
    describe("With the entity missing while not armed", () => {
      it("raises heat_output_missing with state missing", () => {
        const result = command({ armed: false, reading: reading("missing") });
        expect(result.problems).toEqual([problemHeatOutputMissing(ENTITY, "a", "missing", false)]);
        expect(result.problems[0]?.data.state).toBe("missing");
      });
    });
    describe("With the entity missing while armed", () => {
      it("gives no command", () => {
        expect(command({ reading: reading("missing") }).command).toBeUndefined();
      });
    });
    describe("With a reading whose entityId is not the output's entity", () => {
      it("gives no command and no problem", () => {
        const result = command({ reading: reading("unavailable", "switch.other") });
        expect([result.command, result.problems]).toEqual([undefined, []]);
      });
    });
    describe("With the reading undefined (not loaded)", () => {
      it("gives no command and no problem", () => {
        const result = command({ reading: undefined });
        expect([result.command, result.problems]).toEqual([undefined, []]);
      });
    });
  });
});

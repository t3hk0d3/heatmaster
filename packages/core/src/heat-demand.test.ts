import { describe, expect, it } from "vitest";
import { EMPTY_ROOM_HEAT, roomHeatRequest } from "./heat-demand.ts";
import type {
  HeatHeldOff,
  HeatRequest,
  HeatRequestReason,
  HeatValveInput,
  RoomHeatInput,
  RoomHeatMemory,
} from "./heat-demand.ts";
import type { HeatDemandSettings, HeatRequestMode } from "./model.ts";
import type { Liveness } from "./observation.ts";

const NOW = 1_800_000_000_000;
const MINUTE_MS = 60 * 1000;
const FLOOR_C = 5;
const SETTINGS: HeatDemandSettings = { thresholdC: 0.3, runningDebounceMs: 2 * MINUTE_MS };
const V1 = "z2m:0x0000000000000001";
const V2 = "z2m:0x0000000000000002";
const V3 = "z2m:0x0000000000000003";

function valve(
  options: {
    valveId?: string;
    network?: string | undefined;
    liveness?: Liveness;
    localTemperature?: number;
    running?: boolean;
  } = {},
): HeatValveInput {
  return {
    valveId: options.valveId ?? V1,
    network: "network" in options ? options.network : "a",
    liveness: options.liveness ?? "live",
    localTemperature: options.localTemperature,
    running: options.running ?? false,
  };
}

function room(
  options: {
    temperature?: number;
    target?: number;
    heldOff?: HeatHeldOff;
    mode?: HeatRequestMode;
    holding?: boolean;
    valves?: readonly HeatValveInput[];
  } = {},
): RoomHeatInput {
  return {
    temperature: options.temperature,
    target: options.target,
    heldOff: options.heldOff,
    mode: options.mode ?? "count",
    holding: options.holding ?? false,
    valves: options.valves ?? [valve()],
  };
}

function remembered(
  options: {
    frost?: readonly string[];
    below?: boolean;
    runningSince?: readonly [string, number][];
    last?: HeatRequest;
  } = {},
): RoomHeatMemory {
  return {
    frost: new Set(options.frost ?? []),
    below: options.below ?? false,
    runningSince: new Map(options.runningSince ?? []),
    last: options.last,
  };
}

function step(
  input: RoomHeatInput,
  memory: RoomHeatMemory = EMPTY_ROOM_HEAT,
  settings: HeatDemandSettings = SETTINGS,
): ReturnType<typeof roomHeatRequest> {
  return roomHeatRequest(input, memory, settings, FLOOR_C, NOW);
}

function calls(entries: readonly [string, HeatRequestReason][]): Map<string, HeatRequestReason> {
  return new Map(entries);
}

const UNKNOWN = [valve({ liveness: "unknown" })];
const SPLIT = [valve({ valveId: V1, network: "a" }), valve({ valveId: V2, network: "b" })];
const SPLIT_UNKNOWN = SPLIT.map((each) => ({ ...each, liveness: "unknown" as const }));
const LAST_SPLIT: HeatRequest = {
  calling: true,
  reason: "below_target",
  counted: true,
  heldOff: undefined,
  undecided: false,
  temperature: 19.0,
  networks: calls([
    ["a", "below_target"],
    ["b", "valve_heating"],
  ]),
  implausible: [],
};

describe("heat-demand", () => {
  describe("roomHeatRequest", () => {
    describe("With 19.0 against a target 20, threshold 0.3", () => {
      const { request } = step(room({ temperature: 19.0, target: 20 }));

      it("calls for below_target", () => {
        expect(request.calling).toBe(true);
        expect(request.reason).toBe("below_target");
      });

      it("is counted", () => {
        expect(request.counted).toBe(true);
      });
    });

    describe("With 19.8 against 20 and not latched", () => {
      it("does not call", () => {
        expect(step(room({ temperature: 19.8, target: 20 })).request.calling).toBe(false);
      });
    });

    describe("With 19.8 against 20 and below latched", () => {
      it("calls for below_target", () => {
        const { request } = step(
          room({ temperature: 19.8, target: 20 }),
          remembered({ below: true }),
        );
        expect(request.reason).toBe("below_target");
      });
    });

    describe("With 20.0 against 20 and below latched", () => {
      const result = step(room({ temperature: 20.0, target: 20 }), remembered({ below: true }));

      it("does not call", () => {
        expect(result.request.calling).toBe(false);
      });

      it("clears below", () => {
        expect(result.memory.below).toBe(false);
      });
    });

    describe("With below latched and then an opening holding the valves", () => {
      const result = step(
        room({ temperature: 19.0, target: 20, heldOff: "window" }),
        remembered({ below: true }),
      );

      it("does not call for below_target", () => {
        expect(result.request.reason).not.toBe("below_target");
        expect([...result.request.networks.values()]).not.toContain("below_target");
      });

      it("clears below", () => {
        expect(result.memory.below).toBe(false);
      });
    });

    describe("With below latched and the temperature unknown", () => {
      it("clears below", () => {
        const result = step(room({ target: 20 }), remembered({ below: true }));
        expect(result.memory.below).toBe(false);
      });
    });

    describe("With no target (thermostat off) and 15.0", () => {
      const { request } = step(room({ temperature: 15.0, heldOff: "off" }));

      it("does not call", () => {
        expect(request.calling).toBe(false);
      });

      it("gives heldOff off", () => {
        expect(request.heldOff).toBe("off");
      });
    });

    describe("With an opening holding the valves and 15.0", () => {
      it("gives heldOff window", () => {
        const { request } = step(room({ temperature: 15.0, target: 20, heldOff: "window" }));
        expect(request.heldOff).toBe("window");
      });
    });

    describe("With the season hold holding the valves and 15.0", () => {
      const { request } = step(room({ temperature: 15.0, target: 20, heldOff: "season" }));

      it("does not call", () => {
        expect(request.calling).toBe(false);
      });

      it("gives heldOff season", () => {
        expect(request.heldOff).toBe("season");
      });
    });

    describe("With every valve silent and 15.0", () => {
      const { request } = step(
        room({ temperature: 15.0, target: 20, valves: [valve({ liveness: "silent" })] }),
      );

      it("does not call", () => {
        expect(request.calling).toBe(false);
      });

      it("gives heldOff no_live_valve", () => {
        expect(request.heldOff).toBe("no_live_valve");
      });
    });

    describe("With every valve unknown, holding, last calling below_target and below latched", () => {
      const first = step(room({ temperature: 19.0, target: 20 }));
      const result = step(
        room({ temperature: 20.5, target: 20, holding: true, valves: UNKNOWN }),
        first.memory,
      );

      it("calls for below_target", () => {
        expect(first.memory.below).toBe(true);
        expect(result.request.reason).toBe("below_target");
        expect(result.request.networks).toEqual(calls([["a", "below_target"]]));
      });

      it("gives undecided true", () => {
        expect(result.request.undecided).toBe(true);
      });

      it("keeps below latched", () => {
        expect(result.memory.below).toBe(true);
      });
    });

    describe("With every valve unknown, holding, last calling below_target and valve_heating, and an opening now holding the valves", () => {
      it("does not replay below_target or valve_heating", () => {
        const { request } = step(
          room({
            temperature: 20.5,
            target: 20,
            heldOff: "window",
            holding: true,
            valves: SPLIT_UNKNOWN,
          }),
          remembered({ below: true, last: LAST_SPLIT }),
        );
        expect(request.calling).toBe(false);
        expect(request.networks.size).toBe(0);
      });
    });

    describe("With every valve unknown, holding, last calling below_target, an opening now holding the valves and the room at 4.9", () => {
      it("calls for frost_floor", () => {
        const { request } = step(
          room({
            temperature: 4.9,
            target: 20,
            heldOff: "window",
            holding: true,
            valves: SPLIT_UNKNOWN,
          }),
          remembered({ below: true, last: LAST_SPLIT }),
        );
        expect(request.networks).toEqual(
          calls([
            ["a", "frost_floor"],
            ["b", "frost_floor"],
          ]),
        );
      });
    });

    describe("With every valve unknown, holding, and no last request", () => {
      const { request } = step(
        room({ temperature: 15.0, target: 20, holding: true, valves: UNKNOWN }),
      );

      it("does not call", () => {
        expect(request.calling).toBe(false);
      });

      it("gives undecided true", () => {
        expect(request.undecided).toBe(true);
      });
    });

    describe("With every valve unknown, not holding, below latched and the room at its target", () => {
      const result = step(
        room({ temperature: 20.0, target: 20, valves: UNKNOWN }),
        remembered({ below: true }),
      );

      it("does not call", () => {
        expect(result.request.calling).toBe(false);
      });

      it("clears below", () => {
        expect(result.memory.below).toBe(false);
      });
    });

    describe("With every valve unknown, not holding, and 19.0 against 20", () => {
      const { request } = step(room({ temperature: 19.0, target: 20, valves: UNKNOWN }));

      it("calls for below_target", () => {
        expect(request.reason).toBe("below_target");
        expect(request.networks).toEqual(calls([["a", "below_target"]]));
      });

      it("gives heldOff undefined", () => {
        expect(request.heldOff).toBeUndefined();
      });
    });

    describe("With every valve unknown, not holding, and a runningSince from before", () => {
      const result = step(
        room({
          temperature: 20.5,
          target: 20,
          valves: [valve({ liveness: "unknown", running: true })],
        }),
        remembered({ runningSince: [[V1, NOW - 10 * MINUTE_MS]] }),
      );

      it("does not call for valve_heating", () => {
        expect(result.request.reason).not.toBe("valve_heating");
        expect(result.request.calling).toBe(false);
      });

      it("drops the runningSince", () => {
        expect(result.memory.runningSince.size).toBe(0);
      });
    });

    describe("With every valve unknown and the room at 4.9", () => {
      it("calls for frost_floor", () => {
        const { request } = step(room({ temperature: 4.9, holding: true, valves: UNKNOWN }));
        expect(request.reason).toBe("frost_floor");
        expect(request.networks).toEqual(calls([["a", "frost_floor"]]));
      });
    });

    describe("With one live valve and one unknown valve at 4.0", () => {
      const { request } = step(
        room({
          target: 20,
          valves: [
            valve({ valveId: V1, localTemperature: 18.0 }),
            valve({ valveId: V2, liveness: "unknown", localTemperature: 4.0 }),
          ],
        }),
      );

      it("judges only the live valve", () => {
        expect(request.temperature).toBe(18.0);
        expect(request.reason).toBe("below_target");
      });

      it("gives undecided false", () => {
        expect(request.undecided).toBe(false);
      });
    });

    describe("With no room temperature and live valves at 18.0 and 18.5, target 20", () => {
      const { request } = step(
        room({
          target: 20,
          valves: [
            valve({ valveId: V1, localTemperature: 18.0 }),
            valve({ valveId: V2, localTemperature: 18.5 }),
          ],
        }),
      );

      it("judges 18.3", () => {
        expect(request.temperature).toBe(18.3);
      });

      it("calls for below_target", () => {
        expect(request.reason).toBe("below_target");
      });
    });

    describe("With no room temperature and no live valve reporting", () => {
      const { request } = step(
        room({
          target: 20,
          valves: [
            valve({ valveId: V1 }),
            valve({ valveId: V2, liveness: "silent", localTemperature: 15.0 }),
          ],
        }),
      );

      it("judges undefined", () => {
        expect(request.temperature).toBeUndefined();
      });

      it("does not call for below_target", () => {
        expect(request.reason).not.toBe("below_target");
        expect(request.calling).toBe(false);
      });
    });

    describe("With a live valve running since 1 min 59 s, debounce 2 min", () => {
      const since = NOW - (MINUTE_MS + 59 * 1000);
      const result = step(
        room({ temperature: 20.5, target: 20, valves: [valve({ running: true })] }),
        remembered({ runningSince: [[V1, since]] }),
      );

      it("does not call", () => {
        expect(result.request.calling).toBe(false);
      });

      it("keeps its runningSince", () => {
        expect(result.memory.runningSince).toEqual(new Map([[V1, since]]));
      });
    });

    describe("With a live valve running since 2 min", () => {
      it("calls for valve_heating", () => {
        const { request } = step(
          room({ temperature: 20.5, target: 20, valves: [valve({ running: true })] }),
          remembered({ runningSince: [[V1, NOW - 2 * MINUTE_MS]] }),
        );
        expect(request.reason).toBe("valve_heating");
        expect(request.networks).toEqual(calls([["a", "valve_heating"]]));
      });
    });

    describe("With a valve running for 2 min and the season hold holding the valves", () => {
      it("does not call for valve_heating", () => {
        const { request } = step(
          room({
            temperature: 20.5,
            target: 20,
            heldOff: "season",
            valves: [valve({ running: true })],
          }),
          remembered({ runningSince: [[V1, NOW - 2 * MINUTE_MS]] }),
        );
        expect(request.reason).not.toBe("valve_heating");
        expect(request.calling).toBe(false);
      });
    });

    describe("With a valve that stopped running", () => {
      it("drops its runningSince", () => {
        const result = step(
          room({ temperature: 20.5, target: 20, valves: [valve({ running: false })] }),
          remembered({ runningSince: [[V1, NOW - 10 * MINUTE_MS]] }),
        );
        expect(result.memory.runningSince.has(V1)).toBe(false);
      });
    });

    describe("With a silent valve running", () => {
      const result = step(
        room({
          temperature: 20.5,
          target: 20,
          valves: [
            valve({ valveId: V1 }),
            valve({ valveId: V2, liveness: "silent", running: true }),
          ],
        }),
        remembered({ runningSince: [[V2, NOW - 10 * MINUTE_MS]] }),
      );

      it("does not call for valve_heating", () => {
        expect(result.request.reason).not.toBe("valve_heating");
        expect(result.request.calling).toBe(false);
      });

      it("keeps no runningSince for it", () => {
        expect(result.memory.runningSince.has(V2)).toBe(false);
      });
    });

    describe("With debounce 0 and a valve running now", () => {
      it("calls for valve_heating", () => {
        const { request } = step(
          room({ temperature: 20.5, target: 20, valves: [valve({ running: true })] }),
          EMPTY_ROOM_HEAT,
          { ...SETTINGS, runningDebounceMs: 0 },
        );
        expect(request.reason).toBe("valve_heating");
      });
    });

    describe("With a room at 4.9, floor 5", () => {
      it("calls for frost_floor", () => {
        const { request } = step(room({ temperature: 4.9 }));
        expect(request.reason).toBe("frost_floor");
        expect(request.networks).toEqual(calls([["a", "frost_floor"]]));
      });
    });

    describe("With a room at exactly 5.0, floor 5, not latched", () => {
      it("does not call for frost_floor", () => {
        const { request } = step(room({ temperature: 5.0 }));
        expect(request.reason).not.toBe("frost_floor");
        expect(request.calling).toBe(false);
      });
    });

    describe("With a room at 5.4 and frost latched", () => {
      it("calls for frost_floor", () => {
        const { request } = step(room({ temperature: 5.4 }), remembered({ frost: ["a"] }));
        expect(request.reason).toBe("frost_floor");
      });
    });

    describe("With a room at 5.5, valves at 5.6 and frost latched", () => {
      const result = step(
        room({
          temperature: 5.5,
          valves: [
            valve({ valveId: V1, localTemperature: 5.6 }),
            valve({ valveId: V2, localTemperature: 5.6 }),
          ],
        }),
        remembered({ frost: ["a"] }),
      );

      it("does not call for frost_floor", () => {
        expect(result.request.reason).not.toBe("frost_floor");
        expect(result.request.calling).toBe(false);
      });

      it("clears frost", () => {
        expect(result.memory.frost.size).toBe(0);
      });
    });

    describe("With a room at 12 and a live valve's local temperature 4.8", () => {
      it("does not call for frost_floor (the fresh room temperature decides)", () => {
        const { request } = step(
          room({ temperature: 12, target: 10, valves: [valve({ localTemperature: 4.8 })] }),
        );
        expect(request.reason).not.toBe("frost_floor");
        expect(request.calling).toBe(false);
      });
    });

    describe("With a silent valve at 4.8 and the room at 12", () => {
      it("does not call for frost_floor", () => {
        const { request } = step(
          room({
            temperature: 12,
            target: 10,
            valves: [
              valve({ valveId: V1 }),
              valve({ valveId: V2, liveness: "silent", localTemperature: 4.8 }),
            ],
          }),
        );
        expect(request.reason).not.toBe("frost_floor");
        expect(request.calling).toBe(false);
      });
    });

    describe("With an opening holding the valves and the room at 4.9", () => {
      const { request } = step(room({ temperature: 4.9, target: 20, heldOff: "window" }));

      it("calls for frost_floor", () => {
        expect(request.reason).toBe("frost_floor");
      });

      it("gives heldOff window", () => {
        expect(request.heldOff).toBe("window");
      });
    });

    describe("With mode ignore and 19.0 against 20", () => {
      const { request } = step(room({ temperature: 19.0, target: 20, mode: "ignore" }));

      it("calls for below_target", () => {
        expect(request.reason).toBe("below_target");
      });

      it("is not counted", () => {
        expect(request.counted).toBe(false);
      });
    });

    describe("With mode ignore and the room at 4.9", () => {
      const { request } = step(room({ temperature: 4.9, target: 20, mode: "ignore" }));

      it("calls for frost_floor", () => {
        expect(request.reason).toBe("frost_floor");
      });

      it("is counted", () => {
        expect(request.counted).toBe(true);
      });
    });

    describe("With frost latched and no source known", () => {
      it("clears frost", () => {
        const result = step(room(), remembered({ frost: ["a"] }));
        expect(result.memory.frost.size).toBe(0);
      });
    });

    describe("With no fresh temperature, valve 1 (a) at 4.9 and valve 2 (b) at 19.0, against 20", () => {
      it("gives the reason frost_floor", () => {
        const { request } = step(
          room({
            target: 20,
            valves: [
              valve({ valveId: V1, network: "a", localTemperature: 4.9 }),
              valve({ valveId: V2, network: "b", localTemperature: 19.0 }),
            ],
          }),
        );
        expect(request.networks).toEqual(
          calls([
            ["a", "frost_floor"],
            ["b", "below_target"],
          ]),
        );
        expect(request.reason).toBe("frost_floor");
      });
    });

    describe("With any call", () => {
      it("stores the returned request as last", () => {
        const result = step(room({ temperature: 19.0, target: 20 }));
        expect(result.memory.last).toBe(result.request);
      });
    });

    describe("With a room split across a (valve 1) and b (valve 2), 19.0 against 20", () => {
      it("calls a and b for below_target", () => {
        const { request } = step(room({ temperature: 19.0, target: 20, valves: SPLIT }));
        expect(request.networks).toEqual(
          calls([
            ["a", "below_target"],
            ["b", "below_target"],
          ]),
        );
      });
    });

    describe("With the same room, only valve 2 running for 2 min, at 20.5", () => {
      it("calls b for valve_heating and not a", () => {
        const { request } = step(
          room({
            temperature: 20.5,
            target: 20,
            valves: [
              valve({ valveId: V1, network: "a" }),
              valve({ valveId: V2, network: "b", running: true }),
            ],
          }),
          remembered({ runningSince: [[V2, NOW - 2 * MINUTE_MS]] }),
        );
        expect(request.networks).toEqual(calls([["b", "valve_heating"]]));
      });
    });

    describe("With the same room without a fresh temperature, valve 1 reading 4.8 and valve 2 12", () => {
      it("calls a for frost_floor and not b", () => {
        const { request } = step(
          room({
            valves: [
              valve({ valveId: V1, network: "a", localTemperature: 4.8 }),
              valve({ valveId: V2, network: "b", localTemperature: 12 }),
            ],
          }),
        );
        expect(request.networks).toEqual(calls([["a", "frost_floor"]]));
      });
    });

    describe("With the same room at 4.9", () => {
      it("calls a and b for frost_floor", () => {
        const { request } = step(room({ temperature: 4.9, target: 20, valves: SPLIT }));
        expect(request.networks).toEqual(
          calls([
            ["a", "frost_floor"],
            ["b", "frost_floor"],
          ]),
        );
      });
    });

    describe("With valve 2 silent and the room at 19.0 against 20", () => {
      it("calls a only", () => {
        const { request } = step(
          room({
            temperature: 19.0,
            target: 20,
            valves: [
              valve({ valveId: V1, network: "a" }),
              valve({ valveId: V2, network: "b", liveness: "silent" }),
            ],
          }),
        );
        expect(request.networks).toEqual(calls([["a", "below_target"]]));
      });
    });

    describe("With every valve silent, valves in a and b, and the room at 4.9", () => {
      it("calls a and b for frost_floor", () => {
        const { request } = step(
          room({
            temperature: 4.9,
            target: 20,
            valves: [
              valve({ valveId: V1, network: "a", liveness: "silent" }),
              valve({ valveId: V2, network: "b", liveness: "silent" }),
            ],
          }),
        );
        expect(request.networks).toEqual(
          calls([
            ["a", "frost_floor"],
            ["b", "frost_floor"],
          ]),
        );
      });
    });

    describe("With valve 2 in no network and 19.0 against 20", () => {
      it("calls a only", () => {
        const { request } = step(
          room({
            temperature: 19.0,
            target: 20,
            valves: [
              valve({ valveId: V1, network: "a" }),
              valve({ valveId: V2, network: undefined }),
            ],
          }),
        );
        expect(request.networks).toEqual(calls([["a", "below_target"]]));
      });
    });

    describe("With a fresh room temperature of 21.2 and a live valve reading 4 (floor 5)", () => {
      const { request } = step(
        room({ temperature: 21.2, valves: [valve({ localTemperature: 4 })] }),
      );

      it("does not call for frost_floor", () => {
        expect(request.reason).not.toBe("frost_floor");
        expect(request.calling).toBe(false);
      });

      it("lists the valve as implausible", () => {
        expect(request.implausible).toEqual([V1]);
      });
    });

    describe("With a fresh room temperature of 4.5 and a live valve reading 21 (floor 5)", () => {
      const { request } = step(
        room({
          temperature: 4.5,
          valves: [
            valve({ valveId: V1, network: "a", localTemperature: 21 }),
            valve({ valveId: V2, network: "b", localTemperature: 21 }),
          ],
        }),
      );

      it("calls frost_floor for the networks of the room's live valves", () => {
        expect(request.networks).toEqual(
          calls([
            ["a", "frost_floor"],
            ["b", "frost_floor"],
          ]),
        );
      });

      it("lists no valve as implausible", () => {
        expect(request.implausible).toEqual([]);
      });
    });

    describe("With a fresh room temperature of 21 and a live valve reading 12.9", () => {
      it("lists the valve as implausible (more than 8 °C below)", () => {
        const { request } = step(
          room({ temperature: 21, valves: [valve({ localTemperature: 12.9 })] }),
        );
        expect(request.implausible).toEqual([V1]);
      });
    });

    describe("With a fresh room temperature of 21 and a live valve reading 13", () => {
      it("lists no valve as implausible (exactly 8 °C below is plausible)", () => {
        const { request } = step(
          room({ temperature: 21, valves: [valve({ localTemperature: 13 })] }),
        );
        expect(request.implausible).toEqual([]);
      });
    });

    describe("With a fresh room temperature of 21 and live valves 2 and 1 reading 4", () => {
      it("lists both, sorted by id", () => {
        const { request } = step(
          room({
            temperature: 21,
            valves: [
              valve({ valveId: V2, localTemperature: 4 }),
              valve({ valveId: V1, localTemperature: 4 }),
            ],
          }),
        );
        expect(request.implausible).toEqual([V1, V2]);
      });
    });

    describe("With no fresh room temperature and a live valve reading 4 (floor 5)", () => {
      const { request } = step(
        room({
          valves: [
            valve({ valveId: V1, network: "a", localTemperature: 4 }),
            valve({ valveId: V2, network: "b", localTemperature: 20 }),
          ],
        }),
      );

      it("calls frost_floor for that valve's network (degraded room, as before)", () => {
        expect(request.networks).toEqual(calls([["a", "frost_floor"]]));
      });

      it("lists no valve as implausible", () => {
        expect(request.implausible).toEqual([]);
      });
    });

    describe("With a frost latch held by a valve reading, then the room gets a fresh temperature of 20", () => {
      it("releases the frost latch", () => {
        const valves = [
          valve({ valveId: V1, network: "a", localTemperature: 4 }),
          valve({ valveId: V2, network: "b", localTemperature: 20 }),
        ];
        const latched = step(room({ valves }));
        expect(latched.memory.frost).toEqual(new Set(["a"]));
        const result = step(room({ temperature: 20, valves }), latched.memory);
        expect(result.memory.frost.size).toBe(0);
        expect(result.request.reason).not.toBe("frost_floor");
      });
    });

    describe("With an implausible valve reporting running heat past the debounce", () => {
      const result = step(
        room({
          temperature: 20.5,
          target: 20,
          valves: [valve({ localTemperature: 4, running: true })],
        }),
        remembered({ runningSince: [[V1, NOW - 10 * MINUTE_MS]] }),
      );

      it("does not call valve_heating", () => {
        expect(result.request.reason).not.toBe("valve_heating");
        expect(result.request.calling).toBe(false);
      });

      it("keeps no runningSince for that valve", () => {
        expect(result.memory.runningSince.has(V1)).toBe(false);
      });
    });

    describe("With a plausible valve reporting running heat past the debounce (guard)", () => {
      it("calls valve_heating", () => {
        const { request } = step(
          room({
            temperature: 20.5,
            target: 20,
            valves: [valve({ localTemperature: 20, running: true })],
          }),
          remembered({ runningSince: [[V1, NOW - 10 * MINUTE_MS]] }),
        );
        expect(request.reason).toBe("valve_heating");
      });
    });

    describe("With an undecided or non-live valve reading 4 beside a fresh room temperature", () => {
      it("lists no valve as implausible (only live valves are judged)", () => {
        const { request } = step(
          room({
            temperature: 21,
            valves: [
              valve({ valveId: V1, localTemperature: 21 }),
              valve({ valveId: V2, liveness: "unknown", localTemperature: 4 }),
              valve({ valveId: V3, liveness: "silent", localTemperature: 4 }),
            ],
          }),
        );
        expect(request.implausible).toEqual([]);
      });
    });
  });
});

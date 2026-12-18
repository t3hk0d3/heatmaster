import { describe, expect, it } from "vitest";
import { BUILDER_VALVE, makeConfig } from "../test/builders.ts";
import { heatNetworksOf, networkTiming, valveHeatNetwork } from "./heat-network.ts";
import { DEFAULT_HEAT_OUTPUT, IMPLICIT_HEAT_NETWORK } from "./model.ts";
import type { Config, HeatNetwork, HeatTimingPatch, Room, ValveEntry } from "./model.ts";

const NO_PATCH: HeatTimingPatch = {
  minRooms: undefined,
  onDelayMs: undefined,
  minOnMs: undefined,
  minOffMs: undefined,
  maxOnMs: undefined,
};

function network(id: string, timing = NO_PATCH): HeatNetwork {
  return { id, name: id, outputs: [], armed: false, timing };
}

function configOf(
  options: {
    networks?: readonly string[];
    defaultNetwork?: string;
    valves?: readonly [string, string | undefined][];
  } = {},
): Config {
  const base = makeConfig();
  return {
    ...base,
    settings: { ...base.settings, heatNetwork: options.defaultNetwork },
    heatNetworks: (options.networks ?? []).map((id) => network(id)),
    valves: new Map(
      (options.valves ?? []).map(([id, heatNetwork]): [string, ValveEntry] => [
        id,
        { heatNetwork },
      ]),
    ),
  };
}

function roomOf(heatNetwork: string | undefined): Room {
  const config = makeConfig();
  const room = {
    id: "living",
    name: "Living room",
    scheduleId: "default",
    valves: [{ valveId: BUILDER_VALVE }],
    sensors: [],
    presets: { comfort: undefined, eco: undefined, frost: undefined, boost: undefined },
    overrideEnd: config.settings.overrideEnd,
    overrideDurationMs: config.settings.overrideDurationMs,
    contacts: [],
    window: config.settings.window,
    seasonOff: config.settings.seasonOff,
    houseModeChange: config.settings.houseModeChange,
    childLock: config.settings.childLock,
    childLockSource: "house",
    heatNetwork,
    heatRequest: "count",
    limits: undefined,
    overrideMaxMs: config.settings.overrideMaxMs,
    houseModes: "follow",
  } satisfies Room;
  return room;
}

describe("heat-network", () => {
  describe("heatNetworksOf", () => {
    describe("With no network configured", () => {
      it("gives one network house with no outputs, not armed, no timing patch", () => {
        expect(heatNetworksOf(configOf())).toEqual([
          { id: IMPLICIT_HEAT_NETWORK, name: "House", outputs: [], armed: false, timing: NO_PATCH },
        ]);
      });
    });

    describe("With networks b and a", () => {
      it("gives b then a, and no house network", () => {
        const ids = heatNetworksOf(configOf({ networks: ["b", "a"] })).map((n) => n.id);
        expect(ids).toEqual(["b", "a"]);
      });
    });
  });

  describe("networkTiming", () => {
    describe("With a network setting min_on 10 min only", () => {
      it("gives min_on 10 min and the house defaults for the rest", () => {
        const minOnMs = 10 * 60 * 1000;
        expect(networkTiming(network("a", { ...NO_PATCH, minOnMs }), DEFAULT_HEAT_OUTPUT)).toEqual({
          minRooms: DEFAULT_HEAT_OUTPUT.minRooms,
          onDelayMs: DEFAULT_HEAT_OUTPUT.onDelayMs,
          minOnMs,
          minOffMs: DEFAULT_HEAT_OUTPUT.minOffMs,
          maxOnMs: DEFAULT_HEAT_OUTPUT.maxOnMs,
        });
      });
    });
  });

  describe("valveHeatNetwork", () => {
    describe("With no network configured", () => {
      it("gives house from house", () => {
        expect(valveHeatNetwork(BUILDER_VALVE, roomOf(undefined), configOf())).toEqual({
          networkId: "house",
          source: "house",
        });
      });
    });

    describe("With a valve entry b, a room entry a and default a", () => {
      it("gives b from valve", () => {
        const config = configOf({
          networks: ["a", "b"],
          defaultNetwork: "a",
          valves: [[BUILDER_VALVE, "b"]],
        });
        expect(valveHeatNetwork(BUILDER_VALVE, roomOf("a"), config)).toEqual({
          networkId: "b",
          source: "valve",
        });
      });
    });

    describe("With no valve entry, a room entry b and default a", () => {
      it("gives b from room", () => {
        const config = configOf({ networks: ["a", "b"], defaultNetwork: "a" });
        expect(valveHeatNetwork(BUILDER_VALVE, roomOf("b"), config)).toEqual({
          networkId: "b",
          source: "room",
        });
      });
    });

    describe("With neither entry and default a", () => {
      it("gives a from house", () => {
        const config = configOf({ networks: ["a", "b"], defaultNetwork: "a" });
        expect(valveHeatNetwork(BUILDER_VALVE, roomOf(undefined), config)).toEqual({
          networkId: "a",
          source: "house",
        });
      });
    });

    describe("With networks configured, no entry and no default", () => {
      it("gives undefined", () => {
        const config = configOf({ networks: ["a"] });
        expect(valveHeatNetwork(BUILDER_VALVE, roomOf(undefined), config)).toBeUndefined();
      });
    });

    describe("With a valve entry for another valve only", () => {
      it("ignores it", () => {
        const config = configOf({
          networks: ["a", "b"],
          defaultNetwork: "a",
          valves: [["z2m:0x00124b0000000002", "b"]],
        });
        expect(valveHeatNetwork(BUILDER_VALVE, roomOf(undefined), config)).toEqual({
          networkId: "a",
          source: "house",
        });
      });
    });
  });
});

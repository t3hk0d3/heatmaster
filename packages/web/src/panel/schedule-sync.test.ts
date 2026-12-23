import { describe, expect, it } from "vitest";
import { translator } from "../i18n.ts";
import { roomView, stateView, valveView } from "../../test/builders.ts";
import { scheduleSync, waitingText } from "./schedule-sync.ts";

const valves = [
  valveView({ valveId: "a", name: "A", sync: "in_sync" }),
  valveView({ valveId: "b", name: "B", sync: "in_sync" }),
  valveView({ valveId: "c", name: "C", sync: "pending", syncReason: "valve_silent" }),
];

const room = roomView({ roomId: "living", scheduleId: "home", valveIds: ["a", "b", "c"] });

describe("schedule-sync", () => {
  describe("scheduleSync", () => {
    describe("With one of three valves silent", () => {
      it("counts 2 in sync and lists the silent one with its reason", () => {
        const sync = scheduleSync(stateView({ rooms: [room], valves }), "home");
        expect(sync).toMatchObject({ valves: 3, inSync: 2, worst: "pending" });
        expect(sync.rooms).toEqual([room]);
        expect(sync.waiting).toEqual([
          { valveId: "c", name: "C", sync: "pending", reason: "valve_silent" },
        ]);
      });
    });

    describe("With no room on the schedule", () => {
      it("has no worst state", () => {
        const sync = scheduleSync(stateView({ rooms: [room], valves }), "other");
        expect(sync).toEqual({ rooms: [], valves: 0, inSync: 0, waiting: [], worst: undefined });
      });
    });

    describe("With a room that is not managed", () => {
      it("leaves its valves out", () => {
        const idle = roomView({
          roomId: "attic",
          scheduleId: "home",
          managed: false,
          valveIds: ["c"],
        });
        const sync = scheduleSync(
          stateView({ rooms: [{ ...room, valveIds: ["a"] }, idle], valves }),
          "home",
        );
        expect(sync).toMatchObject({ valves: 1, inSync: 1, waiting: [], worst: "in_sync" });
        expect(sync.rooms).toHaveLength(2);
      });
    });

    describe("With a valve the state names no sync for", () => {
      it("counts it as not checked", () => {
        const sync = scheduleSync(
          stateView({ rooms: [{ ...room, valveIds: ["d"] }], valves: [] }),
          "home",
        );
        expect(sync).toMatchObject({ valves: 1, inSync: 0, worst: "unverified" });
        expect(sync.waiting).toEqual([
          { valveId: "d", name: "d", sync: "unverified", reason: undefined },
        ]);
      });
    });

    describe("With valves in different states", () => {
      it("gives the worst in the core's order", () => {
        const mixed = [
          valveView({ valveId: "a", sync: "pending" }),
          valveView({ valveId: "b", sync: "held" }),
          valveView({ valveId: "c", sync: "not_holding" }),
        ];
        expect(scheduleSync(stateView({ rooms: [room], valves: mixed }), "home").worst).toBe(
          "not_holding",
        );
      });
    });
  });

  describe("waitingText", () => {
    const waits = { valveId: "c", name: "C", sync: "pending" } as const;
    describe("With a reason", () => {
      it("names the valve and the reason", () => {
        expect(waitingText({ ...waits, reason: "valve_silent" }, translator("en"))).toBe(
          "C: the valve is not responding",
        );
      });
    });
    describe("With no reason", () => {
      it("names the valve and its sync state", () => {
        expect(waitingText({ ...waits, reason: undefined }, translator("en"))).toBe(
          "C: waiting for the valve",
        );
      });
    });
  });
});

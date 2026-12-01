import { describe, expect, it } from "vitest";
import { BUILDER_NOW, makeThermostat, markedWeek } from "../test/builders.ts";
import { DEFAULT_SEASON_OFF } from "./model.ts";
import type { SeasonOffSettings } from "./model.ts";
import {
  heldReason,
  holdExempt,
  pruneHolds,
  seasonHoldStep,
  seasonHoldValue,
} from "./season-hold.ts";
import type { SeasonHoldInput, SeasonHoldStatus } from "./season-hold.ts";
import { SCHEDULE } from "./thermostat.ts";
import type { GateState, SeasonHold } from "./thermostat.ts";

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_MS = BUILDER_NOW.epochMilliseconds;

const OPEN: GateState = { state: "open", since: NOW_MS - HOUR_MS };
const CLOSED: GateState = { state: "closed", since: NOW_MS - HOUR_MS };

const IGNORE: SeasonOffSettings = { ...DEFAULT_SEASON_OFF, manualChange: "ignore" };
const RESUME: SeasonOffSettings = { ...DEFAULT_SEASON_OFF, manualChange: "resume_heating" };

/** A hold that began an hour ago, nothing dropped. */
const HOLD: SeasonHold = { since: NOW_MS - HOUR_MS, droppedAt: undefined };

/** A summer hold of a room on its schedule, with no person's change. */
function input(over: Partial<SeasonHoldInput> = {}): SeasonHoldInput {
  return {
    reason: "season_off",
    season: "summer",
    settings: RESUME,
    thermostat: SCHEDULE,
    previous: SCHEDULE,
    personChange: false,
    windowHeld: false,
    ...over,
  };
}

function statusOf(over: Partial<SeasonHoldStatus>): SeasonHoldStatus {
  return {
    state: "held",
    reason: "season_off",
    season: "summer",
    since: HOLD.since,
    holdsValves: true,
    ...over,
  };
}

describe("season-hold", () => {
  describe("heldReason", () => {
    describe("With summer off in summer", () => {
      it("returns season_off", () => {
        expect(heldReason({ kind: "off" }, "summer", OPEN)).toBe("season_off");
      });
    });
    describe("With a summer week in summer", () => {
      it("returns undefined", () => {
        expect(heldReason({ kind: "week", week: markedWeek(10) }, "summer", OPEN)).toBeUndefined();
      });
    });
    describe("In autumn_spring with the gate closed", () => {
      it("returns warm", () => {
        expect(heldReason({ kind: "default" }, "autumn_spring", CLOSED)).toBe("warm");
      });
    });
    describe("With autumn_spring off and the gate open", () => {
      it("returns season_off", () => {
        expect(heldReason({ kind: "off" }, "autumn_spring", OPEN)).toBe("season_off");
      });
    });
  });

  describe("holdExempt", () => {
    describe("With an override started before the hold, under ignore", () => {
      it("returns true", () => {
        const override = makeThermostat({ since: HOLD.since - MINUTE_MS });
        expect(holdExempt(override, HOLD, "ignore")).toBe(true);
      });
    });
    describe("With an override started during the hold, under resume_heating", () => {
      it("returns true", () => {
        const override = makeThermostat({ since: HOLD.since + MINUTE_MS });
        expect(holdExempt(override, HOLD, "resume_heating")).toBe(true);
      });
    });
    describe("With an override started during the hold, under ignore", () => {
      it("returns false", () => {
        const override = makeThermostat({ since: HOLD.since + MINUTE_MS });
        expect(holdExempt(override, HOLD, "ignore")).toBe(false);
      });
    });
  });

  describe("seasonHoldStep", () => {
    describe("With no saved hold and the room held", () => {
      const step = seasonHoldStep(undefined, input(), NOW_MS);
      it("starts a hold since now", () => {
        expect(step.hold).toEqual({ since: NOW_MS, droppedAt: undefined });
      });
      it("holds the valves", () => {
        expect(step.holdsValves).toBe(true);
      });
      it("shows held", () => {
        expect(step.status).toEqual(statusOf({ since: NOW_MS }));
      });
    });

    describe("With the room no longer held", () => {
      it("drops the hold", () => {
        const step = seasonHoldStep(HOLD, input({ reason: undefined }), NOW_MS);
        expect(step).toEqual({
          hold: undefined,
          thermostat: SCHEDULE,
          holdsValves: false,
          status: undefined,
        });
      });
    });

    describe("With an override running when the hold begins", () => {
      const override = makeThermostat({ since: NOW_MS - MINUTE_MS });
      const step = seasonHoldStep(
        undefined,
        input({ settings: IGNORE, thermostat: override, previous: override }),
        NOW_MS,
      );
      it("does not hold the valves", () => {
        expect(step.holdsValves).toBe(false);
      });
      it("shows resumed", () => {
        expect(step.status?.state).toBe("resumed");
      });
    });

    describe("With a person's change under resume_heating", () => {
      const adopted = makeThermostat({
        since: NOW_MS,
        origin: { source: "valve", valveId: "z2m:1" },
      });
      const step = seasonHoldStep(
        HOLD,
        input({ thermostat: adopted, previous: SCHEDULE, personChange: true }),
        NOW_MS,
      );
      it("keeps the adopted override", () => {
        expect(step.thermostat).toBe(adopted);
      });
      it("does not hold the valves", () => {
        expect(step.holdsValves).toBe(false);
      });
    });

    describe("With a person's change under ignore", () => {
      const adopted = makeThermostat({
        since: NOW_MS,
        origin: { source: "valve", valveId: "z2m:1" },
      });
      const step = seasonHoldStep(
        HOLD,
        input({ settings: IGNORE, thermostat: adopted, previous: SCHEDULE, personChange: true }),
        NOW_MS,
      );
      it("keeps the previous thermostat", () => {
        expect(step.thermostat).toBe(SCHEDULE);
      });
      it("sets droppedAt", () => {
        expect(step.hold).toEqual({ ...HOLD, droppedAt: NOW_MS });
      });
      it("shows ignored", () => {
        expect(step.status).toEqual(statusOf({ state: "ignored" }));
      });
    });

    describe("With a person's change under ignore during an exempt override", () => {
      const running = makeThermostat({ since: HOLD.since - MINUTE_MS });
      const adopted = makeThermostat({
        target: 25,
        since: NOW_MS,
        origin: { source: "valve", valveId: "z2m:1" },
      });
      const change = input({
        settings: IGNORE,
        thermostat: adopted,
        previous: running,
        personChange: true,
      });
      const step = seasonHoldStep(HOLD, change, NOW_MS);
      it("keeps the exempt override", () => {
        expect(step.thermostat).toBe(running);
      });
      it("sets droppedAt", () => {
        expect(step.hold).toEqual({ ...HOLD, droppedAt: NOW_MS });
      });
      it("does not hold the valves", () => {
        expect(step.holdsValves).toBe(false);
      });
      it("shows ignored while the dropped change settles, then resumed", () => {
        expect(step.status?.state).toBe("ignored");
        const settled = seasonHoldStep(
          step.hold,
          input({ settings: IGNORE, thermostat: running, previous: running }),
          NOW_MS + 11 * SECOND_MS,
        );
        expect(settled.status?.state).toBe("resumed");
      });
    });

    describe("With a person's change under resume_heating during an exempt override", () => {
      const running = makeThermostat({ since: HOLD.since - MINUTE_MS });
      const adopted = makeThermostat({
        target: 25,
        since: NOW_MS,
        origin: { source: "valve", valveId: "z2m:1" },
      });
      const step = seasonHoldStep(
        HOLD,
        input({ thermostat: adopted, previous: running, personChange: true }),
        NOW_MS,
      );
      it("adopts the change", () => {
        expect([step.thermostat, step.hold]).toEqual([adopted, HOLD]);
      });
      it("keeps it exempt", () => {
        expect([step.holdsValves, step.status?.state]).toEqual([false, "resumed"]);
      });
    });

    describe("With a person's change while the window held the valves", () => {
      it("leaves it to the window step", () => {
        const step = seasonHoldStep(
          HOLD,
          input({ settings: IGNORE, personChange: true, windowHeld: true }),
          NOW_MS,
        );
        expect([step.hold, step.thermostat]).toEqual([HOLD, SCHEDULE]);
      });
    });

    describe("With a room command override saved under ignore", () => {
      const command = makeThermostat({ since: HOLD.since + MINUTE_MS });
      const step = seasonHoldStep(
        HOLD,
        input({ settings: IGNORE, thermostat: command, previous: command }),
        NOW_MS,
      );
      it("holds the valves", () => {
        expect(step.holdsValves).toBe(true);
      });
      it("shows ignored", () => {
        expect(step.status?.state).toBe("ignored");
      });
    });

    describe("With the thermostat off", () => {
      const off = makeThermostat({ kind: "off", since: HOLD.since + MINUTE_MS });
      const step = seasonHoldStep(HOLD, input({ thermostat: off, previous: off }), NOW_MS);
      it("keeps the hold", () => {
        expect(step.hold).toBe(HOLD);
      });
      it("does not hold the valves", () => {
        expect(step.holdsValves).toBe(false);
      });
    });
  });

  describe("seasonHoldValue", () => {
    describe("For each status", () => {
      it("maps held season_off in summer to summer, warm to warm, resumed and ignored to themselves, none to null", () => {
        expect(
          [
            statusOf({}),
            statusOf({ reason: "warm", season: "autumn_spring" }),
            statusOf({ state: "resumed", holdsValves: false }),
            statusOf({ state: "ignored" }),
            undefined,
          ].map(seasonHoldValue),
        ).toEqual(["summer", "warm", "resumed", "ignored", null]);
      });
    });
  });

  describe("pruneHolds", () => {
    describe("With a hold of a room not listed", () => {
      it("drops it", () => {
        const holds = new Map([
          ["living", HOLD],
          ["gone", HOLD],
        ]);
        expect(pruneHolds(holds, new Set(["living"]))).toEqual(new Map([["living", HOLD]]));
      });
    });
    describe("With every room listed", () => {
      it("returns the same map", () => {
        const holds = new Map([["living", HOLD]]);
        expect(pruneHolds(holds, new Set(["living"]))).toBe(holds);
      });
    });
  });
});

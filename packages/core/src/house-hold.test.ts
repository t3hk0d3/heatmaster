import { describe, expect, it } from "vitest";
import { BUILDER_NOW, makeThermostat } from "../test/builders.ts";
import { houseHoldStep, houseHoldValue, roomMode } from "./house-hold.ts";
import type { HouseHoldInput, HouseHoldStatus } from "./house-hold.ts";
import type { HouseModeSetting } from "./model.ts";
import { SCHEDULE } from "./thermostat.ts";
import type { SeasonHold } from "./thermostat.ts";

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_MS = BUILDER_NOW.epochMilliseconds;

const FOLLOW: HouseModeSetting = { kind: "follow" };
const IGNORE: HouseModeSetting = { kind: "ignore" };

/** A hold that began an hour ago, nothing dropped. */
const HOLD: SeasonHold = { since: NOW_MS - HOUR_MS, droppedAt: undefined };

/** A room in Away at 16 °C on its schedule, with no person's change. */
function input(over: Partial<HouseHoldInput> = {}): HouseHoldInput {
  return {
    mode: "away",
    celsius: 16,
    manualChange: "resume_heating",
    thermostat: SCHEDULE,
    previous: SCHEDULE,
    personChange: false,
    aboveHeld: false,
    ...over,
  };
}

function statusOf(over: Partial<HouseHoldStatus>): HouseHoldStatus {
  return {
    state: "held",
    mode: "away",
    since: HOLD.since,
    holdsValves: true,
    celsius: 16,
    ...over,
  };
}

describe("house-hold", () => {
  describe("roomMode", () => {
    describe("In away with away follow", () => {
      it("returns away", () => {
        expect(roomMode("away", false, FOLLOW, FOLLOW)).toBe("away");
      });
    });
    describe("In away with away ignore", () => {
      it("returns undefined", () => {
        expect(roomMode("away", false, IGNORE, FOLLOW)).toBeUndefined();
      });
    });
    describe("In vacation with vacation follow", () => {
      it("returns vacation", () => {
        expect(roomMode("vacation", true, IGNORE, FOLLOW)).toBe("vacation");
      });
    });
    describe("In vacation with vacation ignore and the house empty", () => {
      it("returns away", () => {
        expect(roomMode("vacation", false, FOLLOW, IGNORE)).toBe("away");
      });
    });
    describe("In vacation with vacation ignore and the house occupied (tracker left home)", () => {
      it("returns undefined", () => {
        expect(roomMode("vacation", true, FOLLOW, IGNORE)).toBeUndefined();
      });
    });
    describe("In vacation with vacation ignore and away ignore, house empty", () => {
      it("returns undefined", () => {
        expect(roomMode("vacation", false, IGNORE, IGNORE)).toBeUndefined();
      });
    });
    describe("In home", () => {
      it("returns undefined", () => {
        expect(roomMode("home", false, FOLLOW, FOLLOW)).toBeUndefined();
      });
    });
  });

  describe("houseHoldStep", () => {
    describe("With no saved hold and the room in away", () => {
      const step = houseHoldStep(undefined, input(), NOW_MS);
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

    describe("With the room in vacation", () => {
      const step = houseHoldStep(HOLD, input({ mode: "vacation", celsius: 7 }), NOW_MS);
      it("does not hold the valves", () => {
        expect(step.holdsValves).toBe(false);
      });
      it("shows held with mode vacation", () => {
        expect(step.status).toEqual(statusOf({ mode: "vacation", celsius: 7, holdsValves: false }));
      });
    });

    describe("With an override running when away begins", () => {
      const override = makeThermostat({ since: NOW_MS - MINUTE_MS });
      const step = houseHoldStep(
        undefined,
        input({ manualChange: "ignore", thermostat: override, previous: override }),
        NOW_MS,
      );
      it("does not hold the valves", () => {
        expect(step.holdsValves).toBe(false);
      });
      it("shows resumed", () => {
        expect(step.status?.state).toBe("resumed");
      });
    });

    describe("With a person's change under ignore in away", () => {
      const adopted = makeThermostat({
        since: NOW_MS,
        origin: { source: "valve", valveId: "z2m:1" },
      });
      const step = houseHoldStep(
        HOLD,
        input({ manualChange: "ignore", thermostat: adopted, personChange: true }),
        NOW_MS,
      );
      it("keeps the previous thermostat", () => {
        expect(step.thermostat).toBe(SCHEDULE);
      });
      it("sets droppedAt", () => {
        expect(step.hold).toEqual({ since: HOLD.since, droppedAt: NOW_MS });
      });
      it("shows ignored", () => {
        expect(step.status?.state).toBe("ignored");
      });
    });

    describe("With a person's change while the season hold held the valves", () => {
      const adopted = makeThermostat({
        since: NOW_MS,
        origin: { source: "valve", valveId: "z2m:1" },
      });
      const step = houseHoldStep(
        HOLD,
        input({ manualChange: "ignore", thermostat: adopted, personChange: true, aboveHeld: true }),
        NOW_MS,
      );
      it("returns the given thermostat", () => {
        expect(step.thermostat).toBe(adopted);
      });
      it("leaves droppedAt unchanged", () => {
        expect(step.hold).toBe(HOLD);
      });
    });

    describe("With the room no longer in a mode", () => {
      it("drops the hold", () => {
        const step = houseHoldStep(HOLD, input({ mode: undefined }), NOW_MS);
        expect(step).toEqual({
          hold: undefined,
          thermostat: SCHEDULE,
          holdsValves: false,
          status: undefined,
        });
      });
    });
  });

  describe("houseHoldValue", () => {
    describe("For each status", () => {
      it("maps held away to away, held vacation to vacation, resumed and ignored to themselves, none to null", () => {
        expect([
          houseHoldValue(statusOf({})),
          houseHoldValue(statusOf({ mode: "vacation", holdsValves: false })),
          houseHoldValue(statusOf({ state: "resumed" })),
          houseHoldValue(statusOf({ state: "ignored", mode: "vacation" })),
          houseHoldValue(undefined),
        ]).toEqual(["away", "vacation", "resumed", "ignored", null]);
      });
    });
  });
});

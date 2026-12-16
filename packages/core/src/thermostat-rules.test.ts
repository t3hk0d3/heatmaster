import { describe, expect, it } from "vitest";
import { makeThermostat, points } from "../test/builders.ts";
import { simRoom } from "../test/sim/driver.ts";
import type { Room } from "./model.ts";
import type { ResolvedWeek } from "./schedule.ts";
import {
  ended,
  endsAt,
  newOverrideEndsAt,
  overrideEndsAt,
  overrideLimits,
} from "./thermostat-rules.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** A Monday in Amsterdam at the given wall time. */
function monday(time: string): Temporal.ZonedDateTime {
  return Temporal.ZonedDateTime.from(`2026-11-16T${time}:00+01:00[Europe/Amsterdam]`);
}

function resolvedWeek(text: string): ResolvedWeek {
  const day = points(text);
  return { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
}

/** A room whose longest override is `overrideMaxMs` (undefined: none). */
function cappedRoom(overrideMaxMs: number | undefined): Room {
  return { ...simRoom("living", ["z2m:0x00124b0000000001"]), overrideMaxMs };
}

describe("thermostat-rules", () => {
  describe("overrideLimits", () => {
    describe("With valves 4–35 and limits 17–24", () => {
      it("gives 17–24", () => {
        expect(overrideLimits({ min: 4, max: 35 }, { minC: 17, maxC: 24 })).toEqual({
          min: 17,
          max: 24,
        });
      });
    });

    describe("With valves 5–30 and limits 4–35", () => {
      it("gives 5–30", () => {
        expect(overrideLimits({ min: 5, max: 30 }, { minC: 4, maxC: 35 })).toEqual({
          min: 5,
          max: 30,
        });
      });
    });

    describe("With valves 5–30 and limits 31–35 (no overlap)", () => {
      it("gives 5–30", () => {
        expect(overrideLimits({ min: 5, max: 30 }, { minC: 31, maxC: 35 })).toEqual({
          min: 5,
          max: 30,
        });
      });
    });

    describe("With valves 5–30 and no limits", () => {
      it("gives 5–30", () => {
        expect(overrideLimits({ min: 5, max: 30 }, undefined)).toEqual({ min: 5, max: 30 });
      });
    });

    describe("With no valves", () => {
      it("gives undefined", () => {
        expect(overrideLimits(undefined, { minC: 17, maxC: 24 })).toBeUndefined();
      });
    });
  });

  describe("endsAt", () => {
    const week = resolvedWeek("00:00/17 13:00/20 22:00/17");
    const now = monday("10:00");

    // F1: the cap is an override's (`overrideEndsAt`), so `endsAt` never applies it.
    describe("With rule manual and a 12 h cap", () => {
      it("gives undefined (the cap is applied to overrides only)", () => {
        const choice = { rule: "manual", durationMs: undefined, until: undefined } as const;
        expect(endsAt(choice, cappedRoom(12 * HOUR_MS), week, now)).toBeUndefined();
      });
    });

    describe("With next_change 3 h ahead and a 12 h cap", () => {
      it("gives the next change (guard)", () => {
        const choice = { rule: "next_change", durationMs: undefined, until: undefined } as const;
        expect(endsAt(choice, cappedRoom(12 * HOUR_MS), week, now)).toBe(
          monday("13:00").epochMilliseconds,
        );
      });
    });

    describe("With until set", () => {
      it("gives until", () => {
        const until = monday("15:30").epochMilliseconds;
        const choice = { rule: "timer", durationMs: undefined, until } as const;
        expect(endsAt(choice, cappedRoom(undefined), week, now)).toBe(until);
      });
    });
  });

  describe("overrideEndsAt", () => {
    const since = monday("10:00").epochMilliseconds;

    describe("With an override since 10:00, endsAt undefined, cap 4 h", () => {
      it("gives 14:00", () => {
        const override = makeThermostat({ rule: "manual", endsAt: undefined, since });
        expect(overrideEndsAt(override, cappedRoom(4 * HOUR_MS))).toBe(
          monday("14:00").epochMilliseconds,
        );
      });
    });

    describe("With an override since 10:00, rule timer 24 h and a 12 h cap", () => {
      it("gives 22:00", () => {
        const override = makeThermostat({ rule: "timer", endsAt: since + 24 * HOUR_MS, since });
        expect(overrideEndsAt(override, cappedRoom(12 * HOUR_MS))).toBe(
          monday("22:00").epochMilliseconds,
        );
      });
    });

    describe("With an override since 10:00 ending at 13:00 and a 12 h cap", () => {
      it("gives 13:00 (guard)", () => {
        const end = monday("13:00").epochMilliseconds;
        const override = makeThermostat({ endsAt: end, since });
        expect(overrideEndsAt(override, cappedRoom(12 * HOUR_MS))).toBe(end);
      });
    });

    describe("With an override and no cap", () => {
      it("gives its own endsAt", () => {
        const end = since + 30 * HOUR_MS;
        const override = makeThermostat({ rule: "timer", endsAt: end, since });
        expect(overrideEndsAt(override, cappedRoom(undefined))).toBe(end);
      });
    });

    describe("With an off thermostat and cap 4 h", () => {
      it("gives its own endsAt", () => {
        // Later than since + cap, so a capped end would differ.
        const end = since + 6 * HOUR_MS;
        const off = makeThermostat({ kind: "off", rule: "timer", endsAt: end, since });
        expect(overrideEndsAt(off, cappedRoom(4 * HOUR_MS))).toBe(end);
      });
    });
  });

  describe("newOverrideEndsAt", () => {
    const week = resolvedWeek("00:00/17 13:00/20 22:00/17");
    const now = monday("10:00");
    const nextChange = { rule: "next_change", durationMs: undefined, until: undefined } as const;
    const manual = { rule: "manual", durationMs: undefined, until: undefined } as const;

    describe("With next_change 3 h ahead and no cap", () => {
      it("gives the next change", () => {
        expect(newOverrideEndsAt(nextChange, cappedRoom(undefined), week, now)).toBe(
          monday("13:00").epochMilliseconds,
        );
      });
    });

    describe("With next_change 3 h ahead and a 2 h cap", () => {
      it("gives now plus 2 h", () => {
        expect(newOverrideEndsAt(nextChange, cappedRoom(2 * HOUR_MS), week, now)).toBe(
          monday("12:00").epochMilliseconds,
        );
      });
    });

    describe("With rule manual and a 6 h cap", () => {
      it("gives now plus 6 h", () => {
        expect(newOverrideEndsAt(manual, cappedRoom(6 * HOUR_MS), week, now)).toBe(
          monday("16:00").epochMilliseconds,
        );
      });
    });

    describe("With rule manual and no cap", () => {
      it("gives undefined", () => {
        expect(newOverrideEndsAt(manual, cappedRoom(undefined), week, now)).toBeUndefined();
      });
    });
  });

  describe("ended", () => {
    const since = monday("10:00").epochMilliseconds;

    describe("With an override since 10:00, endsAt undefined, cap 4 h, at 14:00", () => {
      it("gives true", () => {
        const override = makeThermostat({ rule: "manual", endsAt: undefined, since });
        expect(ended(override, cappedRoom(4 * HOUR_MS), monday("14:00").epochMilliseconds)).toBe(
          true,
        );
      });
    });

    describe("With that override at 13:59", () => {
      it("gives false", () => {
        const override = makeThermostat({ rule: "manual", endsAt: undefined, since });
        expect(ended(override, cappedRoom(4 * HOUR_MS), monday("13:59").epochMilliseconds)).toBe(
          false,
        );
      });
    });

    describe("With an off thermostat since 10:00, endsAt undefined, cap 4 h, at 14:00", () => {
      it("gives false (a room turned off stays off)", () => {
        const off = makeThermostat({ kind: "off", rule: "manual", endsAt: undefined, since });
        expect(ended(off, cappedRoom(4 * HOUR_MS), monday("14:00").epochMilliseconds)).toBe(false);
      });
    });
  });
});

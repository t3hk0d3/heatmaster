import { describe, expect, it } from "vitest";
import { roomView } from "../../test/builders.ts";
import {
  defaultPick,
  endRequest,
  fitTarget,
  nextTimeOfDay,
  resolvedEnd,
  stepTarget,
  untilDay,
} from "./end-choice.ts";

const HOUR = 3_600_000;
const ZONE = "Europe/Amsterdam";

/** 17 December 2026 at `hour`:`minute` in Amsterdam (UTC+1 in winter). */
function local(hour: number, minute = 0): number {
  return Date.UTC(2026, 11, 17, hour - 1, minute);
}

describe("end-choice", () => {
  describe("resolvedEnd", () => {
    describe("With next_change and nextChangeEndAt 17:10", () => {
      it("gives 17:10", () => {
        const room = roomView({ nextChangeAt: local(17), nextChangeEndAt: local(17, 10) });
        expect(resolvedEnd({ kind: "next_change" }, room, local(10))).toEqual({
          kind: "at",
          at: local(17, 10),
        });
      });
    });

    describe("With next_change and no nextChangeEndAt", () => {
      it("gives none", () => {
        expect(resolvedEnd({ kind: "next_change" }, roomView(), local(10))).toEqual({
          kind: "none",
        });
      });
    });

    describe("With hours 3 at 10:00", () => {
      it("gives 13:00", () => {
        expect(resolvedEnd({ kind: "hours", hours: 3 }, roomView(), local(10))).toEqual({
          kind: "at",
          at: local(13),
        });
      });
    });

    describe("With hours 12 and overrideMaxMs 6 h at 10:00", () => {
      it("gives 16:00", () => {
        const room = roomView({ overrideMaxMs: 6 * HOUR });
        expect(resolvedEnd({ kind: "hours", hours: 12 }, room, local(10))).toEqual({
          kind: "at",
          at: local(16),
        });
      });
    });

    describe("With until 18:00 at 10:00", () => {
      it("gives 18:00", () => {
        expect(resolvedEnd({ kind: "until", at: local(18) }, roomView(), local(10))).toEqual({
          kind: "at",
          at: local(18),
        });
      });
    });

    describe("With until 16:00 and a 6 h cap at 10:00", () => {
      it("gives 16:00", () => {
        const room = roomView({ overrideMaxMs: 6 * HOUR });
        expect(resolvedEnd({ kind: "until", at: local(16) }, room, local(10))).toEqual({
          kind: "at",
          at: local(16),
        });
      });
    });

    describe("With until 18:00 and a 6 h cap at 10:00", () => {
      it("reports it too late, at most 6 h", () => {
        const room = roomView({ overrideMaxMs: 6 * HOUR });
        expect(resolvedEnd({ kind: "until", at: local(18) }, room, local(10))).toEqual({
          kind: "too_late",
          limitMs: 6 * HOUR,
        });
      });
    });

    describe("With until 8 days ahead and no cap", () => {
      it("reports it too late, at most 7 days", () => {
        const at = local(10) + 8 * 24 * HOUR;
        expect(resolvedEnd({ kind: "until", at }, roomView(), local(10))).toEqual({
          kind: "too_late",
          limitMs: 7 * 24 * HOUR,
        });
      });
    });

    describe("With cancel and no cap", () => {
      it("gives none", () => {
        expect(resolvedEnd({ kind: "cancel" }, roomView(), local(10))).toEqual({ kind: "none" });
      });
    });

    describe("With cancel and a 6 h cap at 10:00", () => {
      it("gives 16:00", () => {
        const room = roomView({ overrideMaxMs: 6 * HOUR });
        expect(resolvedEnd({ kind: "cancel" }, room, local(10))).toEqual({
          kind: "at",
          at: local(16),
        });
      });
    });
  });

  describe("endRequest", () => {
    describe("With next_change", () => {
      it("gives { rule: next_change }", () => {
        expect(endRequest({ kind: "next_change" })).toEqual({ rule: "next_change" });
      });
    });

    describe("With hours 3", () => {
      it("gives { rule: timer, durationMs: 3 h }", () => {
        expect(endRequest({ kind: "hours", hours: 3 })).toEqual({
          rule: "timer",
          durationMs: 3 * HOUR,
        });
      });
    });

    describe("With until 18:00", () => {
      it("gives { rule: timer, until: <ISO> }", () => {
        expect(endRequest({ kind: "until", at: local(18) })).toEqual({
          rule: "timer",
          until: "2026-12-17T17:00:00.000Z",
        });
      });
    });

    describe("With cancel", () => {
      it("gives { rule: manual }", () => {
        expect(endRequest({ kind: "cancel" })).toEqual({ rule: "manual" });
      });
    });
  });

  describe("defaultPick", () => {
    describe("With the room's rule next_change", () => {
      it("gives next_change", () => {
        const room = roomView({ overrideEnd: "next_change" });
        expect(defaultPick(room, undefined)).toEqual({ kind: "next_change" });
      });
    });

    describe("With the room's rule timer and 90 minutes", () => {
      it("gives hours 1.5", () => {
        const room = roomView({ overrideEnd: "timer", overrideDurationMs: 90 * 60_000 });
        expect(defaultPick(room, undefined)).toEqual({ kind: "hours", hours: 1.5 });
      });
    });

    describe("With the room's rule manual", () => {
      it("gives cancel", () => {
        const room = roomView({ overrideEnd: "manual" });
        expect(defaultPick(room, undefined)).toEqual({ kind: "cancel" });
      });
    });

    describe("With Boost", () => {
      it("gives Boost's own 30 minutes", () => {
        const room = roomView({ overrideEnd: "manual" });
        expect(defaultPick(room, "boost")).toEqual({ kind: "hours", hours: 0.5 });
      });
    });

    describe("With Eco", () => {
      it("gives the room's rule", () => {
        const room = roomView({ overrideEnd: "manual" });
        expect(defaultPick(room, "eco")).toEqual({ kind: "cancel" });
      });
    });
  });

  describe("stepTarget", () => {
    describe("With 23.5 up and maxTemp 24", () => {
      it("gives 24", () => {
        expect(stepTarget(23.5, 1, roomView({ maxTemp: 24 }))).toBe(24);
      });
    });

    describe("With 24 up and maxTemp 24", () => {
      it("gives 24", () => {
        expect(stepTarget(24, 1, roomView({ maxTemp: 24 }))).toBe(24);
      });
    });

    describe("With 16 down and minTemp 16", () => {
      it("gives 16", () => {
        expect(stepTarget(16, -1, roomView({ minTemp: 16 }))).toBe(16);
      });
    });

    describe("With 21 down", () => {
      it("gives 20.5", () => {
        expect(stepTarget(21, -1, roomView())).toBe(20.5);
      });
    });
  });

  describe("fitTarget", () => {
    describe("With 21.3", () => {
      it("gives 21.5", () => {
        expect(fitTarget(21.3, roomView())).toBe(21.5);
      });
    });

    describe("With 35 and maxTemp 30", () => {
      it("gives 30", () => {
        expect(fitTarget(35, roomView({ maxTemp: 30 }))).toBe(30);
      });
    });
  });

  describe("nextTimeOfDay", () => {
    describe("With 18:00 at 10:00", () => {
      it("gives 18:00 today", () => {
        expect(nextTimeOfDay("18:00", local(10), ZONE)).toBe(local(18));
      });
    });

    describe("With 08:00 at 10:00", () => {
      it("gives 08:00 tomorrow", () => {
        expect(nextTimeOfDay("08:00", local(10), ZONE)).toBe(local(8) + 24 * HOUR);
      });
    });

    describe("With 10:00 at 10:00", () => {
      it("gives 10:00 tomorrow", () => {
        expect(nextTimeOfDay("10:00", local(10), ZONE)).toBe(local(10) + 24 * HOUR);
      });
    });

    describe("With an empty field", () => {
      it("gives undefined", () => {
        expect(nextTimeOfDay("", local(10), ZONE)).toBeUndefined();
      });
    });
  });

  describe("untilDay", () => {
    describe("With 18:00 at 10:00", () => {
      it("gives today", () => {
        expect(untilDay(local(18), local(10), ZONE)).toBe("today");
      });
    });

    describe("With 08:00 the next day at 10:00", () => {
      it("gives tomorrow", () => {
        expect(untilDay(local(8) + 24 * HOUR, local(10), ZONE)).toBe("tomorrow");
      });
    });
  });
});

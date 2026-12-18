import { describe, expect, it } from "vitest";
import {
  BATTERY_ERROR_BELOW,
  BATTERY_ERROR_CLEARS_AT,
  BATTERY_WARNING_BELOW,
  BATTERY_WARNING_CLEARS_AT,
  EMPTY_HEALTH_MEMORY,
  WARMING_RISE_C,
  SCHEDULE_JUDGE_AFTER_MS,
  WARMING_WINDOW_MS,
  batteryStep,
  clampHealthToNow,
  pointChangeBetween,
  scheduleStep,
  warmingStep,
} from "./health.ts";
import type { ScheduleCheck, ScheduleInput } from "./health.ts";
import { points } from "../test/builders.ts";
import {
  problemRoomNotWarming,
  problemContactBatteryLow,
  problemValveBatteryLow,
  problemValveOffSchedule,
} from "./status.ts";
import type { ResolvedWeek } from "./schedule.ts";

const MINUTE_MS = 60 * 1000;
const T0 = 1_000_000_000;
const RUNNING = { judged: true, running: true } as const;

describe("health", () => {
  describe("thresholds", () => {
    it("are 20, 10, 22 and 12", () => {
      expect([
        BATTERY_WARNING_BELOW,
        BATTERY_ERROR_BELOW,
        BATTERY_WARNING_CLEARS_AT,
        BATTERY_ERROR_CLEARS_AT,
      ]).toEqual([20, 10, 22, 12]);
    });
  });

  describe("EMPTY_HEALTH_MEMORY", () => {
    it("holds an empty map for battery, contact battery, schedule and warming", () => {
      expect([
        EMPTY_HEALTH_MEMORY.battery.size,
        EMPTY_HEALTH_MEMORY.contactBattery.size,
        EMPTY_HEALTH_MEMORY.schedule.size,
        EMPTY_HEALTH_MEMORY.warming.size,
      ]).toEqual([0, 0, 0, 0]);
    });
  });

  describe("batteryStep", () => {
    describe("With no level and battery 25, 19, 9", () => {
      it("gives undefined, warning, error", () => {
        expect([25, 19, 9].map((b) => batteryStep(undefined, b))).toEqual([
          undefined,
          "warning",
          "error",
        ]);
      });
    });
    describe("With no level and battery 20 or 10", () => {
      it("gives undefined, warning (the bounds are exclusive)", () => {
        expect([20, 10].map((b) => batteryStep(undefined, b))).toEqual([undefined, "warning"]);
      });
    });
    describe("With warning and battery 21", () => {
      it("keeps warning", () => {
        expect(batteryStep("warning", 21)).toBe("warning");
      });
    });
    describe("With warning and battery 22", () => {
      it("gives undefined", () => {
        expect(batteryStep("warning", 22)).toBeUndefined();
      });
    });
    describe("With warning and battery 9", () => {
      it("gives error", () => {
        expect(batteryStep("warning", 9)).toBe("error");
      });
    });
    describe("With error and battery 11, 12", () => {
      it("keeps error; gives warning", () => {
        expect(batteryStep("error", 11)).toBe("error");
        expect(batteryStep("error", 12)).toBe("warning");
      });
    });
    describe("With error and battery 22", () => {
      it("gives undefined", () => {
        expect(batteryStep("error", 22)).toBeUndefined();
      });
    });
    describe("With battery undefined", () => {
      it("keeps the level", () => {
        expect(batteryStep(undefined, undefined)).toBeUndefined();
        expect(batteryStep("warning", undefined)).toBe("warning");
        expect(batteryStep("error", undefined)).toBe("error");
      });
    });
  });

  describe("problemValveBatteryLow", () => {
    describe("With a valve, a level and a battery", () => {
      const problem = problemValveBatteryLow("z2m:v1", "error", 8);
      it("is valve_battery_low on the valve at that severity with data battery", () => {
        expect(problem.kind).toBe("valve_battery_low");
        expect(problem.subject).toEqual({ kind: "valve", id: "z2m:v1" });
        expect(problem.severity).toBe("error");
        expect(problem.data).toEqual({ battery: "8" });
      });
    });
  });

  describe("problemContactBatteryLow", () => {
    describe("With a contact, a level and a battery", () => {
      const problem = problemContactBatteryLow("ha:binary_sensor.window", "warning", 15);
      it("is contact_battery_low on the sensor at that severity with data battery", () => {
        expect(problem.kind).toBe("contact_battery_low");
        expect(problem.subject).toEqual({ kind: "sensor", id: "ha:binary_sensor.window" });
        expect(problem.severity).toBe("warning");
        expect(problem.data).toEqual({ battery: "15" });
      });
    });
  });

  describe("warming thresholds", () => {
    it("are 60 min and 0.3 °C", () => {
      expect([WARMING_WINDOW_MS, WARMING_RISE_C]).toEqual([60 * MINUTE_MS, 0.3]);
    });
  });

  describe("warmingStep", () => {
    const window = { since: T0, startC: 20 };
    describe("With no window and a valve running", () => {
      const out = warmingStep(undefined, { ...RUNNING, temperature: 20 }, T0);
      it("starts a window at now and the current temperature", () => {
        expect(out).toEqual({ warming: { since: T0, startC: 20 }, problem: false });
      });
    });
    describe("With a valve running 59 min and a rise of 0.1", () => {
      const out = warmingStep(window, { ...RUNNING, temperature: 20.1 }, T0 + 59 * MINUTE_MS);
      it("problem is false", () => {
        expect(out.problem).toBe(false);
      });
      it("keeps the window", () => {
        expect(out.warming).toEqual(window);
      });
    });
    describe("With 60 min and a rise of 0.2", () => {
      const out = warmingStep(window, { ...RUNNING, temperature: 20.2 }, T0 + 60 * MINUTE_MS);
      it("problem is true", () => {
        expect(out.problem).toBe(true);
      });
      it("keeps the window, so the problem holds", () => {
        expect(out.warming).toEqual(window);
        expect(
          warmingStep(out.warming, { ...RUNNING, temperature: 20.1 }, T0 + 70 * MINUTE_MS).problem,
        ).toBe(true);
      });
    });
    describe("With 60 min and a rise of 0.3", () => {
      const out = warmingStep(window, { ...RUNNING, temperature: 20.3 }, T0 + 60 * MINUTE_MS);
      it("problem is false and the window restarts", () => {
        expect(out).toEqual({
          warming: { since: T0 + 60 * MINUTE_MS, startC: 20.3 },
          problem: false,
        });
      });
    });
    describe("With a held problem and the rise reaching 0.3", () => {
      const out = warmingStep(window, { ...RUNNING, temperature: 20.3 }, T0 + 90 * MINUTE_MS);
      it("clears it and restarts the window", () => {
        expect(out).toEqual({
          warming: { since: T0 + 90 * MINUTE_MS, startC: 20.3 },
          problem: false,
        });
      });
    });
    describe("With running turning false", () => {
      const out = warmingStep(
        window,
        { judged: true, running: false, temperature: 20 },
        T0 + 90 * MINUTE_MS,
      );
      it("clears the window and the problem", () => {
        expect(out).toEqual({ warming: undefined, problem: false });
      });
    });
    describe("With judged false", () => {
      const out = warmingStep(
        window,
        { judged: false, running: true, temperature: 20 },
        T0 + 90 * MINUTE_MS,
      );
      it("clears the window and the problem", () => {
        expect(out).toEqual({ warming: undefined, problem: false });
      });
    });
    describe("With no temperature", () => {
      const out = warmingStep(
        window,
        { judged: true, running: true, temperature: undefined },
        T0 + 90 * MINUTE_MS,
      );
      it("clears the window and the problem", () => {
        expect(out).toEqual({ warming: undefined, problem: false });
      });
    });
  });

  describe("problemRoomNotWarming", () => {
    describe("With a room and a rise of 0.1 (floating point noise 0.1000000000000014)", () => {
      const problem = problemRoomNotWarming("living", 0.1000000000000014);
      it("is room_not_warming on the room, a warning with data rise 0.1", () => {
        expect(problem.kind).toBe("room_not_warming");
        expect(problem.subject).toEqual({ kind: "room", id: "living" });
        expect(problem.severity).toBe("warning");
        expect(problem.data).toEqual({ rise: "0.1" });
      });
    });
    describe("With a rise below zero", () => {
      it("shows the fall as given, to a tenth", () => {
        expect(problemRoomNotWarming("living", -0.24).data).toEqual({ rise: "-0.2" });
      });
    });
  });

  describe("clampHealthToNow", () => {
    describe("With a window that began in the future", () => {
      const health = {
        ...EMPTY_HEALTH_MEMORY,
        warming: new Map([
          ["a", { since: T0 + 5 * MINUTE_MS, startC: 19 }],
          ["b", { since: T0 - 5 * MINUTE_MS, startC: 18 }],
        ]),
      };
      const out = clampHealthToNow(health, T0);
      it("brings it back to now and keeps the start temperature", () => {
        expect(out.warming.get("a")).toEqual({ since: T0, startC: 19 });
      });
      it("leaves a past window alone", () => {
        expect(out.warming.get("b")).toEqual({ since: T0 - 5 * MINUTE_MS, startC: 18 });
      });
    });
  });

  describe("pointChangeBetween", () => {
    const day = points("00:00/18 07:00/22 22:00/18");
    const week: ResolvedWeek = {
      mon: day,
      tue: day,
      wed: day,
      thu: day,
      fri: day,
      sat: day,
      sun: day,
    };
    const flat = points("00:00/18 07:00/18 22:00/18");
    const flatWeek: ResolvedWeek = {
      mon: flat,
      tue: flat,
      wed: flat,
      thu: flat,
      fri: flat,
      sat: flat,
      sun: flat,
    };
    const at = (time: string): Temporal.ZonedDateTime =>
      Temporal.ZonedDateTime.from(`2026-11-16T${time}+01:00[Europe/Amsterdam]`);

    describe("With a point at 07:00 from 18 to 22 inside the span", () => {
      const change = pointChangeBetween(week, at("06:59:00"), at("07:00:30"));
      it("gives 07:00 and 22", () => {
        expect(change).toEqual({ at: at("07:00:00").epochMilliseconds, value: 22 });
      });
    });
    describe("With the point exactly at the start of the span", () => {
      it("gives undefined, as the span is open at its start", () => {
        expect(pointChangeBetween(week, at("07:00:00"), at("07:01:00"))).toBeUndefined();
      });
    });
    describe("With the point exactly at the end of the span", () => {
      it("gives it, as the span is closed at its end", () => {
        expect(pointChangeBetween(week, at("06:59:00"), at("07:00:00"))?.value).toBe(22);
      });
    });
    describe("With a span holding two points", () => {
      it("gives the latest", () => {
        expect(pointChangeBetween(week, at("06:00:00"), at("23:00:00"))).toEqual({
          at: at("22:00:00").epochMilliseconds,
          value: 18,
        });
      });
    });
    describe("With a point whose value equals the previous one (Review Focus 4)", () => {
      it("gives undefined", () => {
        expect(pointChangeBetween(flatWeek, at("06:59:00"), at("07:00:30"))).toBeUndefined();
      });
    });
    describe("With no point in the span", () => {
      it("gives undefined", () => {
        expect(pointChangeBetween(week, at("08:00:00"), at("09:00:00"))).toBeUndefined();
      });
    });
  });

  describe("scheduleStep", () => {
    const POINT = { at: T0, value: 22 };
    const JUDGE_AT = T0 + SCHEDULE_JUDGE_AFTER_MS;
    const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
      change: undefined,
      heardAt: undefined,
      setpoint: undefined,
      mode: "auto",
      judged: true,
      deferred: false,
      echo: false,
      ...over,
    });
    const base = { raised: false, lastMiss: undefined } as const;
    const due: ScheduleCheck = { ...base, due: POINT, misses: [], checkedAt: T0 };
    const DAY_MS = 24 * 60 * MINUTE_MS;

    describe("With a new point and nothing else yet", () => {
      const out = scheduleStep(undefined, input({ change: POINT }), T0 + 5 * 1000);
      it("makes the point due and records nothing", () => {
        expect(out.check).toEqual({ ...base, due: POINT, misses: [], checkedAt: T0 + 5 * 1000 });
        expect(out.problem).toBe(false);
      });
    });
    describe("With a point due and the valve showing the new value 40 s later", () => {
      const out = scheduleStep(
        due,
        input({ heardAt: T0 + 40 * 1000, setpoint: 22 }),
        T0 + 41 * 1000,
      );
      it("records no miss", () => {
        expect(out.check.misses).toEqual([]);
        expect(out.problem).toBe(false);
      });
      it("is done with the point", () => {
        expect(out.check.due).toBeUndefined();
      });
    });
    describe("With the valve showing the old value before point + 5 min", () => {
      const out = scheduleStep(
        due,
        input({ heardAt: T0 + 40 * 1000, setpoint: 18 }),
        JUDGE_AT - 1000,
      );
      it("records no miss yet and keeps the point due", () => {
        expect(out.check.misses).toEqual([]);
        expect(out.check.due).toEqual(POINT);
      });
    });
    describe("With a report heard 3 min after the point showing the old value", () => {
      const out = scheduleStep(
        due,
        input({ heardAt: T0 + 3 * MINUTE_MS, setpoint: 18 }),
        T0 + 3 * MINUTE_MS + 1000,
      );
      it("records a miss at once, as the adapter would correct it from here", () => {
        expect(out.check.misses).toEqual([T0]);
        expect(out.check.due).toBeUndefined();
      });
    });
    describe("With the valve showing the old value at point + 5 min", () => {
      const out = scheduleStep(due, input({ heardAt: T0 + 40 * 1000, setpoint: 18 }), JUDGE_AT);
      it("records a miss", () => {
        expect(out.check.misses).toEqual([T0]);
        expect(out.check.due).toBeUndefined();
      });
    });
    describe("With the valve showing the new value at point + 5 min but another mode", () => {
      const out = scheduleStep(
        due,
        input({ heardAt: T0 + 40 * 1000, setpoint: 22, mode: "heat" }),
        JUDGE_AT,
      );
      it("records a miss", () => {
        expect(out.check.misses).toEqual([T0]);
      });
    });
    describe("With nothing heard since the point", () => {
      const out = scheduleStep(due, input({ heardAt: T0 - 3 * MINUTE_MS, setpoint: 22 }), JUDGE_AT);
      it("records a miss", () => {
        expect(out.check.misses).toEqual([T0]);
      });
    });
    describe("With the valve never heard", () => {
      const out = scheduleStep(due, input({ heardAt: undefined, setpoint: undefined }), JUDGE_AT);
      it("records a miss", () => {
        expect(out.check.misses).toEqual([T0]);
      });
    });
    describe("With the point inside the schedule-write grace (Review Focus 4)", () => {
      // The caller leaves judged false inside a grace; the point the tick found is not kept.
      const out = scheduleStep(
        undefined,
        input({ change: POINT, judged: false, heardAt: T0 + 1000, setpoint: 18 }),
        JUDGE_AT + MINUTE_MS,
      );
      it("records nothing", () => {
        expect(out.check).toEqual({
          ...base,
          due: undefined,
          misses: [],
          checkedAt: JUDGE_AT + MINUTE_MS,
        });
        expect(out.problem).toBe(false);
      });
    });
    describe("With a point due and a write grace running (deferred)", () => {
      const out = scheduleStep(
        due,
        input({ deferred: true, heardAt: T0 + 3 * MINUTE_MS, setpoint: 18 }),
        JUDGE_AT + MINUTE_MS,
      );
      it("keeps the due point and records no miss", () => {
        expect(out.check.due).toEqual(POINT);
        expect(out.check.misses).toEqual([]);
      });
    });
    describe("With an echo before the point is old enough to be judged", () => {
      const out = scheduleStep(
        due,
        input({ echo: true, heardAt: T0 + 40 * 1000, setpoint: 22 }),
        T0 + MINUTE_MS,
      );
      it("keeps the point and decides nothing", () => {
        expect(out.check.due).toEqual(POINT);
        expect(out.check.misses).toEqual([]);
      });
    });
    describe("With an echo at point + 5 min and the valve having reported the old value", () => {
      const out = scheduleStep(
        due,
        input({ echo: true, heardAt: T0 + 30 * 1000, setpoint: 18 }),
        JUDGE_AT,
      );
      it("records a miss", () => {
        expect(out.check.misses).toEqual([T0]);
      });
    });
    describe("With an echo at point + 5 min and the valve having reported the new value", () => {
      const out = scheduleStep(
        due,
        input({ echo: true, heardAt: T0 + 30 * 1000, setpoint: 22 }),
        JUDGE_AT,
      );
      it("records no miss", () => {
        expect(out.check.misses).toEqual([]);
        expect(out.check.due).toBeUndefined();
      });
    });
    describe("With a new point found while deferred", () => {
      const out = scheduleStep(undefined, input({ deferred: true, change: POINT }), T0 + 1000);
      it("makes it due without judging", () => {
        expect(out.check.due).toEqual(POINT);
        expect(out.check.misses).toEqual([]);
      });
    });
    describe("With judged false", () => {
      const out = scheduleStep(due, input({ judged: false, setpoint: 18 }), JUDGE_AT);
      it("drops the due point and records nothing", () => {
        expect(out.check.due).toBeUndefined();
        expect(out.check.misses).toEqual([]);
      });
    });
    describe("With judged false and an old miss", () => {
      const out = scheduleStep(
        { ...base, due: undefined, misses: [T0 - MINUTE_MS], checkedAt: T0 },
        input({ judged: false }),
        T0 + MINUTE_MS,
      );
      it("keeps the miss", () => {
        expect(out.check.misses).toEqual([T0 - MINUTE_MS]);
      });
    });
    describe("With two misses within 24 h", () => {
      const out = scheduleStep(
        { ...base, due: POINT, misses: [T0 - 3 * 60 * MINUTE_MS], checkedAt: T0 },
        input({ heardAt: T0 + 1000, setpoint: 18 }),
        JUDGE_AT,
      );
      it("problem is true", () => {
        expect(out.check.misses).toEqual([T0 - 3 * 60 * MINUTE_MS, T0]);
        expect(out.problem).toBe(true);
      });
    });
    describe("With one miss", () => {
      it("problem is false", () => {
        const out = scheduleStep(due, input({ heardAt: T0 + 1000, setpoint: 18 }), JUDGE_AT);
        expect(out.problem).toBe(false);
      });
    });
    describe("With the last miss 24 h old", () => {
      const nowMs = T0 + DAY_MS;
      const out = scheduleStep(
        { ...base, due: undefined, misses: [T0 - 60 * MINUTE_MS, T0], checkedAt: nowMs - 1000 },
        input({ judged: true }),
        nowMs,
      );
      it("drops it and problem is false", () => {
        expect(out.check.misses).toEqual([]);
        expect(out.problem).toBe(false);
      });
    });
    describe("With misses at T0 and T0 + 12 h that raised the problem", () => {
      const raised: ScheduleCheck = {
        ...base,
        due: undefined,
        misses: [T0, T0 + 12 * 60 * MINUTE_MS],
        checkedAt: T0,
        raised: true,
        lastMiss: { at: T0 + 12 * 60 * MINUTE_MS, expected: 22, shown: 18 },
      };
      it("still holds it 24 h and a millisecond after the first", () => {
        expect(scheduleStep(raised, input({ judged: false }), T0 + DAY_MS + 1).problem).toBe(true);
      });
      it("clears it 24 h and a millisecond after the newest", () => {
        const out = scheduleStep(raised, input({ judged: false }), T0 + 36 * 60 * MINUTE_MS + 1);
        expect(out.problem).toBe(false);
        expect(out.check.raised).toBe(false);
      });
    });
    describe("With one miss and a partner more than 24 h before it", () => {
      const out = scheduleStep(
        { ...base, due: POINT, misses: [T0 - 25 * 60 * MINUTE_MS], checkedAt: T0 },
        input({ heardAt: T0 + 1000, setpoint: 18 }),
        JUDGE_AT,
      );
      it("raises nothing", () => {
        expect(out.check.misses).toEqual([T0]);
        expect(out.problem).toBe(false);
      });
    });
    describe("With a miss recorded", () => {
      const out = scheduleStep(
        { ...base, due: POINT, misses: [T0 - MINUTE_MS], checkedAt: T0 },
        input({ heardAt: T0 + 1000, setpoint: 18 }),
        JUDGE_AT,
      );
      it("keeps the point's value and what the valve showed", () => {
        expect(out.check.lastMiss).toEqual({ at: T0, expected: 22, shown: 18 });
      });
      it("still has them a day later while judged false", () => {
        const later = scheduleStep(out.check, input({ judged: false }), T0 + 20 * 60 * MINUTE_MS);
        expect(later.check.lastMiss).toEqual({ at: T0, expected: 22, shown: 18 });
        expect(later.problem).toBe(true);
      });
    });
    describe("With a report 5 s before the point already showing its value", () => {
      const out = scheduleStep(due, input({ heardAt: T0 - 5000, setpoint: 22 }), T0 + 10 * 1000);
      it("counts the point as taken", () => {
        expect(out.check.due).toBeUndefined();
        expect(out.check.misses).toEqual([]);
      });
    });
    describe("With the last miss just under 24 h old", () => {
      const nowMs = T0 + DAY_MS - 1;
      const out = scheduleStep(
        {
          due: undefined,
          misses: [T0, T0 + MINUTE_MS],
          checkedAt: nowMs - 1000,
          raised: true,
          lastMiss: { at: T0 + MINUTE_MS, expected: 22, shown: 18 },
        },
        input({ judged: true }),
        nowMs,
      );
      it("keeps the problem", () => {
        expect(out.problem).toBe(true);
      });
    });
  });

  describe("problemValveOffSchedule", () => {
    describe("With a valve showing 17 where its week has 20", () => {
      const problem = problemValveOffSchedule("z2m:a", 20, 17);
      it("is valve_off_schedule on the valve, a warning with data expected and shown", () => {
        expect(problem.kind).toBe("valve_off_schedule");
        expect(problem.subject).toEqual({ kind: "valve", id: "z2m:a" });
        expect(problem.severity).toBe("warning");
        expect(problem.data).toEqual({ expected: "20", shown: "17" });
      });
    });
  });

  describe("clampHealthToNow (schedule)", () => {
    describe("With a check whose instants lie in the future", () => {
      const health = {
        ...EMPTY_HEALTH_MEMORY,
        schedule: new Map([
          [
            "a",
            {
              due: { at: T0 + 5 * MINUTE_MS, value: 22 },
              misses: [T0 - MINUTE_MS, T0 + 2 * MINUTE_MS],
              checkedAt: T0 + MINUTE_MS,
              raised: true,
              lastMiss: { at: T0 + 2 * MINUTE_MS, expected: 22, shown: 18 },
            },
          ],
        ]),
      };
      const out = clampHealthToNow(health, T0).schedule.get("a");
      it("brings the due point, each miss and the last tick back to now", () => {
        expect(out).toEqual({
          due: { at: T0, value: 22 },
          misses: [T0 - MINUTE_MS, T0],
          checkedAt: T0,
          raised: true,
          lastMiss: { at: T0, expected: 22, shown: 18 },
        });
      });
    });
    describe("With a check wholly in the past", () => {
      it("leaves it alone", () => {
        const check: ScheduleCheck = {
          due: { at: T0 - 1, value: 20 },
          misses: [T0 - 5],
          checkedAt: T0 - 1,
          raised: false,
          lastMiss: undefined,
        };
        const out = clampHealthToNow(
          { ...EMPTY_HEALTH_MEMORY, schedule: new Map([["a", check]]) },
          T0,
        );
        expect(out.schedule.get("a")).toEqual(check);
      });
    });
  });
});

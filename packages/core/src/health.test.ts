import { describe, expect, it } from "vitest";
import {
  BATTERY_ERROR_BELOW,
  BATTERY_ERROR_CLEARS_AT,
  BATTERY_WARNING_BELOW,
  BATTERY_WARNING_CLEARS_AT,
  EMPTY_HEALTH_MEMORY,
  WARMING_RISE_C,
  WARMING_WINDOW_MS,
  batteryStep,
  clampHealthToNow,
  warmingStep,
} from "./health.ts";
import { problemRoomNotWarming, problemValveBatteryLow } from "./status.ts";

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
    it("holds an empty map for battery, schedule and warming", () => {
      expect([
        EMPTY_HEALTH_MEMORY.battery.size,
        EMPTY_HEALTH_MEMORY.schedule.size,
        EMPTY_HEALTH_MEMORY.warming.size,
      ]).toEqual([0, 0, 0]);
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
});

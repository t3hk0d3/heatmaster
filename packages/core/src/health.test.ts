import { describe, expect, it } from "vitest";
import {
  BATTERY_ERROR_BELOW,
  BATTERY_ERROR_CLEARS_AT,
  BATTERY_WARNING_BELOW,
  BATTERY_WARNING_CLEARS_AT,
  EMPTY_HEALTH_MEMORY,
  batteryStep,
} from "./health.ts";
import { problemValveBatteryLow } from "./status.ts";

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
});

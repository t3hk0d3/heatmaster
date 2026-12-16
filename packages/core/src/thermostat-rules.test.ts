import { describe, expect, it } from "vitest";
import { overrideLimits } from "./thermostat-rules.ts";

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
});

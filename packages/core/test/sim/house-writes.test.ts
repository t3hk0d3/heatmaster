import { describe, it } from "vitest";
import { faultPlan } from "./faults.ts";
import { SLOW_MS, holds, propertyTest, runCleared } from "./properties.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("house.writes", () => {
    describe("Without a fate or compete fault", () => {
      propertyTest(
        "no unmarked day write carries a day the valve's slot already holds",
        ["house.writes.held"],
        { subset: "house" },
      );
      propertyTest(
        "an arrival reaches every valve's mode and setpoint within one tick plus pacing",
        ["house.writes.arrival"],
        { subset: "house" },
      );
    });
  });

  describe("house.cleared", () => {
    describe("With Home forced until it is cleared while a vacation of a few hours runs", () => {
      it(
        "it never ends by itself, also past the end of the vacation",
        () => {
          holds(faultPlan({ subset: "stay" }), ["house.cleared"], runCleared);
        },
        SLOW_MS,
      );
    });
  });
});

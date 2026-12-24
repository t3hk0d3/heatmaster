import { describe } from "vitest";
import { propertyTest } from "./properties.ts";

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
    describe("At every moment", () => {
      propertyTest(
        "a mode forced until it is cleared, a Home over a vacation too, never ends by itself",
        ["house.cleared"],
        { subset: "house" },
      );
    });
  });
});

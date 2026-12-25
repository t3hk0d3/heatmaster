import { describe } from "vitest";
import { propertyTest } from "./properties.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("P-keep", () => {
    propertyTest(
      "holds over the fault plans without knob or person faults after the turn",
      ["keep.value"],
      { subset: "keep" },
    );
  });
});

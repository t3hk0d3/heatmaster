import { describe } from "vitest";
import { propertyTest } from "./properties.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("P-own", () => {
    propertyTest("holds over its fault subset", ["own.schedule"], { subset: "own" });
  });
});

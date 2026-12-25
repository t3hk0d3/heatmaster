import { describe } from "vitest";
import { runWithoutPolicy, lockPropertyTest } from "./properties.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("child lock", () => {
    describe("no policy (modelConfig's default)", () => {
      describe("With a config where every level is unset", () => {
        lockPropertyTest(
          "Heatmaster publishes no child_lock in the whole run",
          "lock.noPolicy",
          runWithoutPolicy,
          { crashy: true },
        );
      });
    });
  });
});

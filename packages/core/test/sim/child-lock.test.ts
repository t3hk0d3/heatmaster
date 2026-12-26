import { describe } from "vitest";
import { lockReportOf, lockPropertyTest } from "./properties.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("child lock", () => {
    describe("convergence (modelConfig with childLocks)", () => {
      describe("After quiesce, with writes not held and both stores readable", () => {
        lockPropertyTest("every valve of a room on always shows LOCK", "lock.always", lockReportOf);
        lockPropertyTest(
          "every valve of a room on when_away shows LOCK while the house is away or vacation and a tracker reports, else UNLOCK",
          "lock.whenAway",
          lockReportOf,
        );
      });
      describe("With every area ignored after that", () => {
        lockPropertyTest(
          "every released valve ends with its lock original",
          "lock.released",
          lockReportOf,
        );
      });
      describe("While a valve is in a room on off", () => {
        lockPropertyTest(
          "Heatmaster publishes no child_lock to it",
          "lock.off.writes",
          lockReportOf,
        );
        lockPropertyTest(
          "it shows the lock it held when it entered the off room, or the lock the last unlock fault set",
          "lock.off.shows",
          lockReportOf,
        );
      });
    });
  });
});

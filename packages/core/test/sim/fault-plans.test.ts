import { describe, expect, it } from "vitest";
import { faultPlan } from "./faults.ts";
import { noticeActivity, heldIds, reportOf, holds, SLOW_MS, propertyTest } from "./properties.ts";
import type { FaultPlan } from "./faults.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("convergence", () => {
    describe("After quiesce, with writes not held and both stores readable", () => {
      propertyTest(
        "every managed, reachable valve's true days, active group and sensor source equal the desired ones",
        ["convergence.values"],
      );
      propertyTest("a TRV-ZBT's true days in group 3 are the desired ones", [
        "convergence.zbtDays",
      ]);
      propertyTest("no valve is left in releasing unless it is unreachable", [
        "convergence.releasing",
      ]);
      propertyTest("every valve's slots equal the room's overlaid week at quiesce", [
        "convergence.overlaid",
      ]);
      propertyTest(
        "every valve of a room in away (not exempt, not held above) is in heat at the Away °C",
        ["convergence.away"],
      );
    });
  });

  describe("season.slots", () => {
    describe("At every quiesced moment", () => {
      propertyTest("each valve's slot d holds the day of the season of the next date that is a d", [
        "season.slots",
      ]);
    });
  });

  describe("season.writes", () => {
    describe("Without a fate or compete fault", () => {
      propertyTest("no unmarked day write carries a day the valve's slot already holds", [
        "season.writes.held",
      ]);
      propertyTest("no tick writes more than one slot per valve for a date change alone", [
        "season.writes.dateChange",
      ]);
    });
  });

  describe("heldIds", () => {
    const initial = {
      trvzbSelect: "local_temperature",
      zbtSelect: "local_temperature",
      zbtGroup: 1,
      intervalMin: 5,
      offsets: [0, 0],
    } as const;
    describe("With a plan without house faults", () => {
      it("reports held writes under season.writes.held", () => {
        const plan: FaultPlan = { initial, steps: [{ k: "wait", seconds: 60 }] };
        expect(heldIds(plan)).toEqual(["season.writes.held"]);
      });
    });
    describe("With a plan with a house fault", () => {
      it("reports held writes under season.writes.held and house.writes.held", () => {
        const plan: FaultPlan = { initial, steps: [{ k: "house", choice: "away" }] };
        expect(heldIds(plan)).toEqual(["season.writes.held", "house.writes.held"]);
      });
    });
  });

  describe("budget", () => {
    describe("At every moment", () => {
      propertyTest(
        "the refreshes, publishes and setpoint writes decided for one valve in any 24 h number at most 54 + 4 per creation of its memory",
        ["budget.perValve"],
      );
      propertyTest(
        "publishes of one group number at most 7 in any 24 h while its desired value stays the same and the memory is not created anew",
        ["budget.perGroup"],
      );
      propertyTest(
        "refreshes to a valve that is not heard in between come no sooner than 2 min, 10 min, 1 h and then 6 h after the one before",
        ["budget.refreshBackoff"],
      );
      propertyTest(
        "temperature pushes to a valve number at most one per min(configured interval, 30 min), plus one per creation of its memory",
        ["budget.pushes"],
      );
    });
  });

  describe("originals", () => {
    describe("At every moment", () => {
      propertyTest(
        "a ledger original equals the value the bridge's cache held when the valve joined",
        ["originals.cache"],
      );
      propertyTest(
        "in a plan with no battery swap it also equals the valve's true value at that moment",
        ["originals.truth"],
      );
      propertyTest("no ledger record holds a day", ["originals.noDays"]);
      propertyTest("a ledger entry never changes once written", ["originals.immutable"]);
    });
    describe("After a release finished", () => {
      propertyTest(
        "the bridge's cache holds the record's originals for the captured settings (unknown originals aside)",
        ["release.cache"],
      );
      propertyTest(
        "in a plan with no battery swap the valve's true captured settings equal them too, the setpoint only where the captured mode is heat",
        ["release.truth"],
      );
      propertyTest("no day was published to the valve while it was releasing", ["release.noDays"]);
    });
  });

  describe("intent", () => {
    describe("At every moment", () => {
      propertyTest(
        "no publish, setpoint write, temperature push or refresh reaches a valve that is not managed or releasing after the tick's reconcile, except a refresh to a pending valve (the driver's own `get` after a valve_not_observed refusal aside)",
        ["intent.unmanaged"],
      );
      propertyTest(
        "no publish, setpoint write or temperature push reaches a valve while holdWrites is true",
        ["intent.hold"],
      );
      propertyTest(
        "none of those four reaches a valve while the config or the ledger is unreadable",
        ["intent.unreadable"],
      );
      propertyTest("nothing but a refresh reaches a valve before its first message after a start", [
        "intent.firstMessage",
      ]);
      propertyTest("no write reaches groups 1 or 2 of a TRV-ZBT", ["intent.zbtGroups"]);
    });
  });

  describe("mode.managed", () => {
    describe("At every moment", () => {
      propertyTest(
        "holds over the fault plans: system_mode and occupied_heating_setpoint are written only to valves that are managed or releasing, a setpoint only after the mode, to a releasing valve only where its record captured them, and after quiesce every managed valve is in auto",
        ["mode.managed"],
      );
    });
  });

  describe("notices", () => {
    describe("With any run", () => {
      propertyTest(
        "every noticeShow is followed by a noticeDismiss once its problem is absent at a complete tick",
        ["notices.dismissed"],
      );
      propertyTest(
        "no problem present for less than delay ever gets a noticeShow (Review Focus 1)",
        ["notices.delay"],
      );
      propertyTest("a restart mid-run never re-emits noticeShow for a problem already shown", [
        "notices.restart",
      ]);
      propertyTest("no noticePush for a problem below critical", ["notices.push"]);
      it(
        "the runs emitted at least one noticeShow and one noticePush",
        () => {
          // The same plans as the properties above: the memo answers when they ran already.
          holds(faultPlan(), [], reportOf);
          expect(noticeActivity.shows).toBeGreaterThan(0);
          expect(noticeActivity.pushes).toBeGreaterThan(0);
        },
        SLOW_MS,
      );
    });
  });

  describe("P-one", () => {
    propertyTest("holds over its fault subset", ["one.matches"]);
  });
});

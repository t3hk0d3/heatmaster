import { describe, expect, it } from "vitest";
import { makeConfig, weekOf } from "../test/builders.ts";
import { childLockStep, effectiveChildLock } from "./child-lock.ts";
import { EMPTY_ENTRY } from "./labels.ts";
import type { ChildLockPolicy, RoomEntry, Schedule, Settings } from "./model.ts";

const SCHEDULE: Schedule = {
  id: "default",
  name: "Default",
  defaultWeek: weekOf([]),
  seasons: {},
  houseModes: {},
  childLock: undefined,
};

function schedule(childLock: ChildLockPolicy | undefined): Schedule {
  return { ...SCHEDULE, childLock };
}

function entry(childLock: ChildLockPolicy | undefined): RoomEntry {
  return { ...EMPTY_ENTRY, childLock };
}

function house(childLock: ChildLockPolicy): Settings {
  return { ...makeConfig().settings, childLock };
}

describe("child-lock", () => {
  describe("effectiveChildLock", () => {
    describe("With the room off, the schedule always, the house when_away", () => {
      it("gives off from room", () => {
        expect(effectiveChildLock(entry("off"), schedule("always"), house("when_away"))).toEqual({
          policy: "off",
          source: "room",
        });
      });
    });
    describe("With the room unset, the schedule always", () => {
      it("gives always from schedule", () => {
        expect(
          effectiveChildLock(entry(undefined), schedule("always"), house("when_away")),
        ).toEqual({ policy: "always", source: "schedule" });
      });
    });
    describe("With the room and the schedule unset, the house when_away", () => {
      it("gives when_away from house", () => {
        expect(
          effectiveChildLock(entry(undefined), schedule(undefined), house("when_away")),
        ).toEqual({ policy: "when_away", source: "house" });
      });
    });
    describe("With everything unset", () => {
      it("gives off from house", () => {
        expect(effectiveChildLock(entry(undefined), schedule(undefined), house("off"))).toEqual({
          policy: "off",
          source: "house",
        });
      });
    });
    describe("With no entry for the room and the schedule always", () => {
      it("gives always from schedule", () => {
        expect(effectiveChildLock(undefined, schedule("always"), house("off"))).toEqual({
          policy: "always",
          source: "schedule",
        });
      });
    });
    describe("With no entry for the room, the schedule unset, the house when_away", () => {
      it("gives when_away from house", () => {
        expect(effectiveChildLock(undefined, schedule(undefined), house("when_away"))).toEqual({
          policy: "when_away",
          source: "house",
        });
      });
    });
  });

  describe("childLockStep", () => {
    describe("With off and no original", () => {
      const step = childLockStep("off", "home", true, "locked", undefined);
      it("wants nothing", () => {
        expect(step.wanted).toBeUndefined();
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With off and original locked", () => {
      const step = childLockStep("off", "home", true, "locked", "locked");
      it("wants nothing", () => {
        expect(step.wanted).toBeUndefined();
      });
      it("drops the original", () => {
        expect(step.edit).toEqual({ kind: "drop" });
      });
    });
    describe("With always, no original, shown locked", () => {
      const step = childLockStep("always", "home", true, "locked", undefined);
      it("wants locked", () => {
        expect(step.wanted).toBe("locked");
      });
      it("captures locked", () => {
        expect(step.edit).toEqual({ kind: "capture", value: "locked" });
      });
    });
    describe("With always, no original, shown unlocked", () => {
      const step = childLockStep("always", "home", true, "unlocked", undefined);
      it("wants locked", () => {
        expect(step.wanted).toBe("locked");
      });
      it("captures unlocked", () => {
        expect(step.edit).toEqual({ kind: "capture", value: "unlocked" });
      });
    });
    describe("With always, no original, nothing shown", () => {
      const step = childLockStep("always", "home", true, undefined, undefined);
      it("wants nothing", () => {
        expect(step.wanted).toBeUndefined();
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With always and original unlocked", () => {
      const step = childLockStep("always", "home", true, "unlocked", "unlocked");
      it("wants locked", () => {
        expect(step.wanted).toBe("locked");
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With always, the house mode unknown, original locked", () => {
      const step = childLockStep("always", undefined, true, "unlocked", "locked");
      it("wants locked", () => {
        expect(step.wanted).toBe("locked");
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With when_away, the house away, original unlocked, shown unlocked", () => {
      const step = childLockStep("when_away", "away", true, "unlocked", "unlocked");
      it("wants locked", () => {
        expect(step.wanted).toBe("locked");
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With when_away, the house vacation, original locked, shown unlocked", () => {
      const step = childLockStep("when_away", "vacation", true, "unlocked", "locked");
      it("wants locked", () => {
        expect(step.wanted).toBe("locked");
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With when_away, the house home, original locked, shown locked", () => {
      const step = childLockStep("when_away", "home", true, "locked", "locked");
      it("wants unlocked", () => {
        expect(step.wanted).toBe("unlocked");
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With when_away, the house mode unknown, no original, shown locked", () => {
      const step = childLockStep("when_away", undefined, true, "locked", undefined);
      it("wants nothing", () => {
        expect(step.wanted).toBeUndefined();
      });
      it("captures locked", () => {
        expect(step.edit).toEqual({ kind: "capture", value: "locked" });
      });
    });
    describe("With when_away, the house mode unknown, original unlocked", () => {
      const step = childLockStep("when_away", undefined, true, "locked", "unlocked");
      it("wants nothing", () => {
        expect(step.wanted).toBeUndefined();
      });
      it("keeps the ledger", () => {
        expect(step.edit).toEqual({ kind: "keep" });
      });
    });
    describe("With when_away", () => {
      describe("In Away, and presence can be seen", () => {
        it("wants locked", () => {
          expect(childLockStep("when_away", "away", true, "unlocked", "unlocked").wanted).toBe(
            "locked",
          );
        });
      });
      describe("In Away or Vacation, and presence cannot be seen", () => {
        it.each(["away", "vacation"] as const)("wants unlocked (%s)", (mode) => {
          expect(childLockStep("when_away", mode, false, "locked", "unlocked").wanted).toBe(
            "unlocked",
          );
        });
      });
      describe("In Home", () => {
        it.each([true, false])("wants unlocked (seen: %s)", (seen) => {
          expect(childLockStep("when_away", "home", seen, "locked", "unlocked").wanted).toBe(
            "unlocked",
          );
        });
      });
      describe("With the house mode unknown, and presence cannot be seen", () => {
        it("wants unlocked", () => {
          expect(childLockStep("when_away", undefined, false, "locked", "unlocked").wanted).toBe(
            "unlocked",
          );
        });
      });
    });
    describe("With always", () => {
      describe("And presence cannot be seen", () => {
        it("wants locked", () => {
          expect(childLockStep("always", "away", false, "locked", "unlocked").wanted).toBe(
            "locked",
          );
        });
      });
    });
    describe("With no original yet, and presence cannot be seen", () => {
      it("captures what the valve shows before it wants anything", () => {
        expect(childLockStep("when_away", "away", false, undefined, undefined)).toEqual({
          wanted: undefined,
          edit: { kind: "keep" },
        });
        expect(childLockStep("when_away", "away", false, "locked", undefined)).toEqual({
          wanted: "unlocked",
          edit: { kind: "capture", value: "locked" },
        });
      });
    });
  });
});

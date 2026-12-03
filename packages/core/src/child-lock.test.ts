import { describe, expect, it } from "vitest";
import { makeConfig, weekOf } from "../test/builders.ts";
import { effectiveChildLock } from "./child-lock.ts";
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
});

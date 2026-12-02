import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { BUILDER_NOW, makePresenceInput, makeTrackerReading } from "../test/builders.ts";
import {
  PRESENCE_HOLD_MS,
  presenceProblems,
  presenceStep,
  trackerHome,
  type PresenceMemo,
  type TrackerReading,
} from "./presence.ts";
import type { PresenceSettings } from "./model.ts";
import { problemTrackerMissing, problemZoneMissing } from "./status.ts";

const NOW = BUILDER_NOW.epochMilliseconds;
const MINUTE_MS = 60 * 1000;
const IGOR = "ha:person.igor";
const YULIA = "ha:person.yulia";
const KEEP = "ha:input_boolean.guests";
const NEAR_HOME = "ha:zone.near_home";

const SETTINGS: PresenceSettings = {
  trackers: [IGOR, YULIA],
  homeZones: ["ha:zone.home"],
  keepHome: [],
};
const WITH_KEEP: PresenceSettings = { ...SETTINGS, keepHome: [KEEP] };

const zones = new Map<string, string | undefined>([["ha:zone.home", "Home"]]);
const zonesWithNear = new Map<string, string | undefined>([
  ["ha:zone.home", "Home"],
  [NEAR_HOME, "Near Home"],
]);

function reading(state: string | undefined): TrackerReading {
  return makeTrackerReading(state);
}

function input(states: Record<string, string | undefined>, lastAt?: Record<string, number>) {
  return makePresenceInput({
    readings: new Map(
      Object.entries(states).map(([ref, state]) => [
        ref,
        makeTrackerReading(state, lastAt?.[ref] ?? NOW - 60 * MINUTE_MS),
      ]),
    ),
  });
}

const EMPTY_MEMO: PresenceMemo = { occupied: false, unknownSince: undefined, lostAt: undefined };

describe("presence", () => {
  describe("trackerHome", () => {
    describe('With person state "home"', () => {
      it("returns true", () => {
        expect(trackerHome(IGOR, reading("home"), zones)).toBe(true);
      });
    });
    describe('With person state "not_home"', () => {
      it("returns false", () => {
        expect(trackerHome(IGOR, reading("not_home"), zones)).toBe(false);
      });
    });
    describe('With person state "Near Home" and zone.near_home named "Near Home" listed', () => {
      it("returns true", () => {
        expect(trackerHome(IGOR, reading("Near Home"), zonesWithNear)).toBe(true);
      });
    });
    describe('With person state "Near Home" and that zone not listed', () => {
      it("returns false", () => {
        expect(trackerHome(IGOR, reading("Near Home"), zones)).toBe(false);
      });
    });
    describe('With person state "unavailable" or "unknown"', () => {
      it("returns undefined", () => {
        expect(trackerHome(IGOR, reading("unavailable"), zones)).toBeUndefined();
        expect(trackerHome(IGOR, reading("unknown"), zones)).toBeUndefined();
      });
    });
    describe("With the entity absent", () => {
      it("returns undefined", () => {
        expect(trackerHome(IGOR, reading(undefined), zones)).toBeUndefined();
      });
    });
    describe('With binary_sensor state "on"', () => {
      it("returns true", () => {
        expect(trackerHome("ha:binary_sensor.phone", reading("on"), zones)).toBe(true);
      });
    });
    describe('With input_boolean state "off"', () => {
      it("returns false", () => {
        expect(trackerHome("ha:input_boolean.home", reading("off"), zones)).toBe(false);
      });
    });
    describe('With group state "home"', () => {
      it("returns true", () => {
        expect(trackerHome("ha:group.family", reading("home"), zones)).toBe(true);
      });
    });
  });

  describe("presenceStep", () => {
    describe("With no trackers configured", () => {
      const { verdict } = presenceStep(
        { trackers: [], homeZones: [], keepHome: [] },
        input({}),
        undefined,
        NOW,
      );
      it("gives untracked, occupied, tracked false", () => {
        expect(verdict).toMatchObject({ reason: "untracked", occupied: true, tracked: false });
      });
    });
    describe("With no trackers configured and a keep-home entity on", () => {
      it("gives occupied by keep_home", () => {
        const { verdict } = presenceStep(
          { trackers: [], homeZones: [], keepHome: [KEEP] },
          input({ [KEEP]: "on" }),
          undefined,
          NOW,
        );
        expect(verdict).toMatchObject({ reason: "keep_home", occupied: true, home: [KEEP] });
      });
    });
    describe("With igor home and yulia not_home", () => {
      it("gives occupied by trackers with home [ha:person.igor]", () => {
        const { verdict } = presenceStep(
          SETTINGS,
          input({ [IGOR]: "home", [YULIA]: "not_home" }),
          undefined,
          NOW,
        );
        expect(verdict).toMatchObject({ reason: "trackers", occupied: true, home: [IGOR] });
      });
    });
    describe("With both not_home", () => {
      it("gives empty by trackers", () => {
        const { verdict } = presenceStep(
          SETTINGS,
          input({ [IGOR]: "not_home", [YULIA]: "not_home" }),
          undefined,
          NOW,
        );
        expect(verdict).toMatchObject({ reason: "trackers", occupied: false, home: [] });
      });
    });
    describe('With person state "Near Home" and zone.near_home known but not in homeZones', () => {
      it("gives empty (only the listed home zones count)", () => {
        const live = makePresenceInput({
          readings: new Map([
            [IGOR, reading("Near Home")],
            [YULIA, reading("not_home")],
          ]),
          zoneNames: zonesWithNear,
        });
        expect(presenceStep(SETTINGS, live, undefined, NOW).verdict.occupied).toBe(false);
      });
    });
    describe("With igor unavailable and yulia not_home", () => {
      const { verdict } = presenceStep(
        SETTINGS,
        input({ [IGOR]: "unavailable", [YULIA]: "not_home" }),
        undefined,
        NOW,
      );
      it("gives empty (igor ignored)", () => {
        expect(verdict).toMatchObject({ reason: "trackers", occupied: false });
      });
      it("counts one reporting tracker", () => {
        expect(verdict.reporting).toBe(1);
      });
    });
    describe("With both not_home and keep-home input_boolean on", () => {
      it("gives occupied by keep_home", () => {
        const { verdict } = presenceStep(
          WITH_KEEP,
          input({ [IGOR]: "not_home", [YULIA]: "not_home", [KEEP]: "on" }),
          undefined,
          NOW,
        );
        expect(verdict).toMatchObject({ reason: "keep_home", occupied: true });
      });
    });
    describe("With yulia not_home since 09:00 by lastAt, her state not_home again after a pass through unavailable", () => {
      it("gives latestChangeAt 09:00 (from lastAt)", () => {
        const at = NOW - 3 * 60 * MINUTE_MS;
        const { verdict } = presenceStep(
          SETTINGS,
          input(
            { [IGOR]: "not_home", [YULIA]: "not_home" },
            { [YULIA]: at, [IGOR]: at - 60 * MINUTE_MS },
          ),
          undefined,
          NOW,
        );
        expect(verdict.latestChangeAt).toBe(at);
      });
    });
    describe("With every tracker unavailable for 9 min after an empty verdict", () => {
      it("gives empty, reason held", () => {
        const memo = { ...EMPTY_MEMO, unknownSince: NOW - 9 * MINUTE_MS };
        const { verdict } = presenceStep(
          SETTINGS,
          input({ [IGOR]: "unavailable", [YULIA]: "unknown" }),
          memo,
          NOW,
        );
        expect(verdict).toMatchObject({ occupied: false, reason: "held" });
      });
    });
    describe("With every tracker unavailable for 11 min", () => {
      it("gives occupied, reason no_report", () => {
        const memo = { ...EMPTY_MEMO, unknownSince: NOW - 11 * MINUTE_MS };
        const { verdict } = presenceStep(
          SETTINGS,
          input({ [IGOR]: "unavailable", [YULIA]: "unknown" }),
          memo,
          NOW,
        );
        expect(verdict).toMatchObject({ occupied: true, reason: "no_report" });
      });
    });
    describe("With the link up, an old lostAt from yesterday and every tracker unavailable since now", () => {
      const live = makePresenceInput({
        lostAt: NOW - 24 * 60 * MINUTE_MS,
        readings: new Map([
          [IGOR, reading("unavailable")],
          [YULIA, reading("unavailable")],
        ]),
      });
      const result = presenceStep(SETTINGS, live, EMPTY_MEMO, NOW);
      it("gives the last verdict, reason held", () => {
        expect(result.verdict).toMatchObject({ occupied: false, reason: "held" });
      });
      it("saves unknownSince now", () => {
        expect(result.memo?.unknownSince).toBe(NOW);
      });
      it("leaves the memo's lostAt undefined", () => {
        expect(result.memo?.lostAt).toBeUndefined();
      });
    });
    describe("With the link lost 3 min ago after an empty verdict", () => {
      it("gives empty, reason held", () => {
        const down = makePresenceInput({ up: false, lostAt: NOW - 3 * MINUTE_MS });
        const { verdict, memo } = presenceStep(SETTINGS, down, EMPTY_MEMO, NOW);
        expect(verdict).toMatchObject({ occupied: false, reason: "held" });
        expect(memo).toMatchObject({
          unknownSince: NOW - 3 * MINUTE_MS,
          lostAt: NOW - 3 * MINUTE_MS,
        });
      });
    });
    describe("With the link lost 11 min ago", () => {
      it("gives occupied, reason link_lost", () => {
        const down = makePresenceInput({ up: false, lostAt: NOW - 11 * MINUTE_MS });
        const { verdict } = presenceStep(SETTINGS, down, EMPTY_MEMO, NOW);
        expect(verdict).toMatchObject({ occupied: true, reason: "link_lost" });
      });
    });
    describe("With no link configured and trackers set", () => {
      it("gives occupied, reason link_lost, at the first step (no hold)", () => {
        const { verdict, memo } = presenceStep(SETTINGS, undefined, undefined, NOW);
        expect(verdict).toMatchObject({ occupied: true, reason: "link_lost" });
        expect(memo).toBeUndefined();
      });
    });
    describe("With keep-home turned off while no tracker reports, after a keep_home verdict", () => {
      it("gives occupied, reason held", () => {
        const first = presenceStep(
          WITH_KEEP,
          input({ [IGOR]: "not_home", [YULIA]: "not_home" }),
          undefined,
          NOW,
        );
        const on = presenceStep(
          WITH_KEEP,
          input({ [IGOR]: "not_home", [YULIA]: "not_home", [KEEP]: "on" }),
          first.memo,
          NOW + MINUTE_MS,
        );
        const off = presenceStep(
          WITH_KEEP,
          input({ [IGOR]: "unavailable", [YULIA]: "unavailable", [KEEP]: "off" }),
          on.memo,
          NOW + 2 * MINUTE_MS,
        );
        expect(off.verdict).toMatchObject({ occupied: true, reason: "held" });
      });
    });
    describe("With nothing changed", () => {
      it("returns the same memo object", () => {
        const live = input({ [IGOR]: "not_home", [YULIA]: "not_home" });
        const first = presenceStep(SETTINGS, live, undefined, NOW);
        const second = presenceStep(SETTINGS, live, first.memo, NOW + MINUTE_MS);
        expect(second.memo).toBe(first.memo);
        const down = makePresenceInput({ up: false, lostAt: NOW });
        const held = presenceStep(SETTINGS, down, first.memo, NOW);
        expect(presenceStep(SETTINGS, down, held.memo, NOW + MINUTE_MS).memo).toBe(held.memo);
      });
    });
    describe("For any readings", () => {
      fcTest.prop([
        fc.array(fc.constantFrom("home", "not_home", "unavailable", "unknown", "Work"), {
          minLength: 2,
          maxLength: 2,
        }),
        fc.option(fc.integer({ min: 0, max: 3 * PRESENCE_HOLD_MS }), { nil: undefined }),
      ])("is occupied whenever some reporting tracker is home (property)", (states, ago) => {
        const live = input({ [IGOR]: states[0], [YULIA]: states[1] });
        const memo = ago === undefined ? undefined : { ...EMPTY_MEMO, unknownSince: NOW - ago };
        const { verdict } = presenceStep(SETTINGS, live, memo, NOW);
        if (states.includes("home")) expect(verdict.occupied).toBe(true);
      });
    });
  });

  describe("presenceProblems", () => {
    describe("With a tracker absent while the link is up", () => {
      it("raises tracker_missing for its ref", () => {
        const live = input({ [IGOR]: undefined, [YULIA]: "home" });
        expect(presenceProblems(SETTINGS, live, false)).toEqual([problemTrackerMissing(IGOR)]);
      });
    });
    describe("With a tracker ref absent from readings while the link is up", () => {
      it("raises tracker_missing for its ref", () => {
        const live = input({ [YULIA]: "home" });
        expect(presenceProblems(SETTINGS, live, false)).toEqual([problemTrackerMissing(IGOR)]);
      });
    });
    describe("With no trackers configured and a home zone absent", () => {
      it("raises nothing", () => {
        const live = makePresenceInput({ zoneNames: new Map([["ha:zone.home", undefined]]) });
        const none: PresenceSettings = { ...SETTINGS, trackers: [] };
        expect(presenceProblems(none, live, false)).toEqual([]);
      });
    });
    describe("With a home zone absent", () => {
      it("raises zone_missing for its ref", () => {
        const live = makePresenceInput({
          readings: new Map([
            [IGOR, reading("home")],
            [YULIA, reading("home")],
          ]),
          zoneNames: new Map([["ha:zone.home", undefined]]),
        });
        expect(presenceProblems(SETTINGS, live, false)).toEqual([
          problemZoneMissing("ha:zone.home"),
        ]);
      });
    });
    describe("With a keep-home entity absent", () => {
      it("raises tracker_missing for its ref", () => {
        const live = input({ [IGOR]: "home", [YULIA]: "home", [KEEP]: undefined });
        expect(presenceProblems(WITH_KEEP, live, false)).toEqual([problemTrackerMissing(KEEP)]);
      });
    });
    describe("With the link down", () => {
      it("raises nothing", () => {
        const down = makePresenceInput({
          up: false,
          readings: new Map([[IGOR, reading(undefined)]]),
          zoneNames: new Map([["ha:zone.home", undefined]]),
        });
        expect(presenceProblems(SETTINGS, down, false)).toEqual([]);
      });
    });
    describe("With the house frozen", () => {
      it("raises nothing", () => {
        const live = input({ [IGOR]: undefined, [YULIA]: undefined });
        expect(presenceProblems(SETTINGS, live, true)).toEqual([]);
      });
    });
  });
});

import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import {
  BUILDER_NOW,
  makePresenceInput,
  makePresenceMemo,
  makeTrackerReading,
} from "../test/builders.ts";
import {
  PRESENCE_HOLD_MS,
  presenceProblems,
  presenceStep,
  presenceUnseen,
  trackerHome,
  type PresenceInput,
  type PresenceMemo,
  type PresenceVerdict,
  type TrackerReading,
} from "./presence.ts";
import { DEFAULT_HOUSE_MODES } from "./model.ts";
import type { PresenceSettings } from "./model.ts";
import { problemTrackerMissing, problemZoneMissing } from "./status.ts";

const NOW = BUILDER_NOW.epochMilliseconds;
const MINUTE_MS = 60 * 1000;
const IGOR = "ha:person.igor";
const YULIA = "ha:person.yulia";
const KEEP = "ha:input_boolean.guests";
const NEAR_HOME = "ha:zone.near_home";

const SETTINGS: PresenceSettings = {
  ...DEFAULT_HOUSE_MODES.presence,
  trackers: [IGOR, YULIA],
};
const UNTRACKED: PresenceSettings = { ...SETTINGS, trackers: [], homeZones: [] };
const WITH_KEEP: PresenceSettings = { ...SETTINGS, keepHome: [KEEP] };
const WITH_NEAR: PresenceSettings = { ...SETTINGS, nearZones: [NEAR_HOME] };
const COUNT_HOME: PresenceSettings = { ...SETTINGS, unreporting: "home" };
const COUNT_AWAY: PresenceSettings = { ...SETTINGS, unreporting: "away" };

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

const EMPTY_MEMO: PresenceMemo = makePresenceMemo();

/**
 * One step of a run: the minutes after `NOW`, and either the trackers' states, `lost` (the minute
 * the link went down) or `starting`: Heatmaster was started again and its link has not loaded. A
 * tracker's last reporting state is the one an earlier step showed, as the link keeps it, else the
 * one in `last`; its `lastAt` is an hour before `NOW` unless `changed` gives its minute.
 * `zoneNames` stays as given until the next step that gives it.
 */
type RunStep = Readonly<{
  at: number;
  states: Record<string, string | undefined> | { lost: number } | "starting";
  last?: Record<string, string>;
  changed?: Record<string, number>;
  zoneNames?: ReadonlyMap<string, string | undefined>;
}>;

const isLost = (states: Exclude<RunStep["states"], string>): states is { lost: number } =>
  typeof states.lost === "number";

/** The results of `presenceStep` over the steps, each on the memo of the one before. */
function run(
  settings: PresenceSettings,
  steps: readonly RunStep[],
  from?: PresenceMemo,
): readonly Readonly<{ verdict: PresenceVerdict; memo: PresenceMemo | undefined }>[] {
  const last = new Map<string, string>();
  let readings: ReadonlyMap<string, TrackerReading> = new Map();
  let zoneNames: ReadonlyMap<string, string | undefined> = zonesWithNear;
  let memo = from;
  return steps.map(({ at, states, ...step }) => {
    zoneNames = step.zoneNames ?? zoneNames;
    let lostAt: number | undefined;
    if (states === "starting") {
      last.clear();
      readings = new Map();
    } else if (isLost(states)) {
      lostAt = NOW + states.lost * MINUTE_MS;
    } else {
      for (const [ref, state] of Object.entries(step.last ?? {})) last.set(ref, state);
      readings = new Map(
        Object.entries(states).map(([ref, state]) => {
          if (state !== undefined && state !== "unavailable" && state !== "unknown") {
            last.set(ref, state);
          }
          const changedAt = NOW + (step.changed?.[ref] ?? -60) * MINUTE_MS;
          return [ref, makeTrackerReading(state, changedAt, { lastState: last.get(ref) })];
        }),
      );
    }
    const live: PresenceInput = makePresenceInput({
      up: states !== "starting" && lostAt === undefined,
      lostAt,
      readings,
      zoneNames,
    });
    const result = presenceStep(settings, live, memo, NOW + at * MINUTE_MS);
    memo = result.memo;
    return result;
  });
}

/** The last verdict of such a run. */
function lastOf(
  settings: PresenceSettings,
  steps: readonly RunStep[],
  from?: PresenceMemo,
): PresenceVerdict {
  const result = run(settings, steps, from).at(-1);
  if (result === undefined) throw new Error("no step");
  return result.verdict;
}

/** What the verdict says of one tracker. */
const trackerOf = (verdict: PresenceVerdict | undefined, ref: string) =>
  verdict?.trackers.find((tracker) => tracker.ref === ref);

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
      const { verdict } = presenceStep(UNTRACKED, input({}), undefined, NOW);
      it("gives untracked, occupied, tracked false", () => {
        expect(verdict).toMatchObject({ reason: "untracked", occupied: true, tracked: false });
      });
    });
    describe("With no trackers configured and a keep-home entity on", () => {
      it("gives occupied by keep_home", () => {
        const { verdict } = presenceStep(
          { ...UNTRACKED, keepHome: [KEEP] },
          input({ [KEEP]: "on" }),
          undefined,
          NOW,
        );
        expect(verdict).toMatchObject({ reason: "keep_home", occupied: true, home: [KEEP] });
      });
    });
    describe("With keep-home entities on, off, silent and missing", () => {
      it("says of each whether it is on, and nothing of one that is not known", () => {
        const refs = ["on", "off", "unavailable", "unknown"].map((state) => `ha:switch.${state}`);
        const settings = { ...SETTINGS, keepHome: [...refs, KEEP] };
        const states = Object.fromEntries(refs.map((ref) => [ref, ref.slice("ha:switch.".length)]));
        const known = input({ ...states, [KEEP]: undefined });
        const { keepHome } = presenceStep(settings, known, undefined, NOW).verdict;
        expect(keepHome).toEqual([
          { ref: "ha:switch.on", on: true },
          { ref: "ha:switch.off", on: false },
          { ref: "ha:switch.unavailable", on: undefined },
          { ref: "ha:switch.unknown", on: undefined },
          { ref: KEEP, on: undefined },
        ]);
      });
      it("with the link lost knows only the one that was on, as it still counts", () => {
        const settings = { ...SETTINGS, keepHome: ["ha:switch.on", "ha:switch.off"] };
        const lost = {
          ...input({ "ha:switch.on": "on", "ha:switch.off": "off" }),
          up: false,
          lostAt: NOW,
        };
        const { verdict } = presenceStep(settings, lost, undefined, NOW);
        expect(verdict.reason).toBe("keep_home");
        expect(verdict.keepHome).toEqual([
          { ref: "ha:switch.on", on: true },
          { ref: "ha:switch.off", on: undefined },
        ]);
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

  describe("presenceStep (near-home zones)", () => {
    const NEAR = "Near Home";

    describe("With a tracker that was far and is now in a near zone", () => {
      const steps = run(WITH_NEAR, [
        { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
        { at: 1, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
        { at: 2, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
      ]);
      it("says entered, once", () => {
        expect(steps.map(({ verdict }) => verdict.entered)).toEqual([false, true, false]);
      });
      it("gives the tracker the status near, and it does not count as home", () => {
        expect(trackerOf(steps[1]?.verdict, IGOR)).toEqual({
          ref: IGOR,
          status: "near",
          countsHome: false,
        });
        expect(steps[1]?.verdict).toMatchObject({ occupied: false, home: [], reason: "trackers" });
      });
    });

    describe("With a tracker that goes from home into a near zone", () => {
      it("does not say entered", () => {
        const verdict = lastOf(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "home", [YULIA]: "not_home" } },
          { at: 2, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
        ]);
        expect(trackerOf(verdict, IGOR)?.status).toBe("near");
        expect(verdict.entered).toBe(false);
      });
    });

    describe("With a tracker whose first reading is a near zone", () => {
      it("does not say entered", () => {
        const verdict = lastOf(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
        ]);
        expect(trackerOf(verdict, IGOR)?.status).toBe("near");
        expect(verdict.entered).toBe(false);
      });
    });

    describe("With a tracker that was far before a lost link and is near after it", () => {
      it("says entered at the first step with the link back", () => {
        const steps = run(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { lost: 1 } },
          { at: 12, states: { lost: 1 } },
          { at: 13, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
          { at: 14, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
        ]);
        expect(steps.map(({ verdict }) => verdict.entered)).toEqual([
          false,
          false,
          false,
          true,
          false,
        ]);
      });
    });

    describe("With a tracker that is unavailable between far and near", () => {
      it("says entered", () => {
        const verdict = lastOf(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "Work", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 30, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
        ]);
        expect(verdict.entered).toBe(true);
      });
    });

    describe("With a tracker whose home value changed during a lost link and that is near after it", () => {
      const lost = [
        { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
        { at: 1, states: { lost: 1 } },
      ];
      it("does not say entered", () => {
        const verdict = lastOf(WITH_NEAR, [
          ...lost,
          { at: 9, states: { [IGOR]: NEAR, [YULIA]: "not_home" }, changed: { [IGOR]: 5 } },
        ]);
        expect(trackerOf(verdict, IGOR)?.status).toBe("near");
        expect(verdict.entered).toBe(false);
      });
      it("does not say entered later either, when it was unavailable first", () => {
        const [, , back] = run({ ...WITH_NEAR, unreporting: "home" }, [
          ...lost,
          {
            at: 9,
            states: { [IGOR]: "unavailable", [YULIA]: "not_home" },
            last: { [IGOR]: NEAR },
            changed: { [IGOR]: 5 },
          },
        ]);
        if (back?.memo === undefined) throw new Error("no memo");
        // The house step has cleared `lostAt` by then.
        const memo = { ...back.memo, lostAt: undefined };
        const verdict = lastOf(
          { ...WITH_NEAR, unreporting: "home" },
          [{ at: 11, states: { [IGOR]: NEAR, [YULIA]: "not_home" }, changed: { [IGOR]: 5 } }],
          memo,
        );
        expect(verdict.entered).toBe(false);
      });
    });

    describe("With a tracker that came near during a lost link, its home value the same, unavailable first", () => {
      it("says entered when it reports", () => {
        const steps = run(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { lost: 1 } },
          {
            at: 9,
            states: { [IGOR]: "unavailable", [YULIA]: "not_home" },
            last: { [IGOR]: NEAR },
          },
          { at: 10, states: { [IGOR]: NEAR, [YULIA]: "not_home" } },
        ]);
        expect(steps.map(({ verdict }) => verdict.entered)).toEqual([false, false, false, true]);
      });
    });

    describe("With a near zone that has no name yet", () => {
      const nameless = new Map([...zones, [NEAR_HOME, undefined] as const]);
      it("does not say entered of a tracker that came from home, once the name is known", () => {
        const verdict = lastOf(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: NEAR, [YULIA]: "not_home" }, zoneNames: nameless },
          { at: 2, states: { [IGOR]: NEAR, [YULIA]: "not_home" }, zoneNames: zonesWithNear },
        ]);
        expect(trackerOf(verdict, IGOR)?.status).toBe("near");
        expect(verdict.entered).toBe(false);
      });
      it("keeps a tracker that was far before", () => {
        const verdict = lastOf(WITH_NEAR, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "not_home", [YULIA]: "not_home" }, zoneNames: nameless },
          { at: 2, states: { [IGOR]: NEAR, [YULIA]: "not_home" }, zoneNames: zonesWithNear },
        ]);
        expect(verdict.entered).toBe(true);
      });
    });

    describe("With no near zones", () => {
      it("keeps the memo object of today's shape, without far", () => {
        const far = { [IGOR]: "not_home", [YULIA]: "not_home" };
        const steps = run(SETTINGS, [{ at: 0, states: far }], EMPTY_MEMO);
        expect(steps[0]?.memo).toBe(EMPTY_MEMO);
        expect(run(SETTINGS, [{ at: 0, states: far }])[0]?.memo).toEqual(EMPTY_MEMO);
      });
    });

    describe("With the near zones or the trackers taken out of the config", () => {
      it("forgets who was far", () => {
        const far = { [IGOR]: "not_home", [YULIA]: "not_home" };
        const memo = run(WITH_NEAR, [{ at: 0, states: far }])[0]?.memo;
        expect(memo?.far).toEqual([IGOR, YULIA]);
        for (const settings of [SETTINGS, { ...WITH_NEAR, trackers: [] }]) {
          expect(run(settings, [{ at: 1, states: far }], memo)[0]?.memo?.far).toEqual([]);
        }
      });
    });
  });

  describe("presenceStep (silent trackers)", () => {
    describe("With `ignore`", () => {
      it("leaves a silent tracker out at once", () => {
        const verdict = lastOf(SETTINGS, [
          { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
        ]);
        expect(trackerOf(verdict, IGOR)).toEqual({
          ref: IGOR,
          status: "not_reporting",
          countsHome: undefined,
        });
        expect(verdict.occupied).toBe(false);
      });
    });

    describe("With `home` and a tracker silent for less than 10 minutes, away before", () => {
      it("counts it as away", () => {
        const both = lastOf(COUNT_HOME, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 10, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
        ]);
        expect(trackerOf(both, IGOR)).toMatchObject({ status: "not_reporting", countsHome: false });
        expect(both.occupied).toBe(false);
        // Also when no other tracker reports, and after a lost link: a restart ends no Away.
        const none = lastOf(COUNT_HOME, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { lost: 1 } },
          { at: 4, states: { [IGOR]: "unavailable", [YULIA]: "unknown" } },
          { at: 13, states: { [IGOR]: "unavailable", [YULIA]: "unknown" } },
        ]);
        expect(none.occupied).toBe(false);
      });
    });

    describe("With `home` and a tracker silent for 10 minutes", () => {
      it("counts it as home, and the house is occupied", () => {
        const verdict = lastOf(COUNT_HOME, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 11, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
        ]);
        expect(trackerOf(verdict, IGOR)?.countsHome).toBe(true);
        expect(verdict).toMatchObject({ occupied: true, reason: "trackers", home: [IGOR] });
      });
    });

    describe("With `away` and one of two trackers silent for 10 minutes, the other away", () => {
      it("the house is empty", () => {
        const steps = run(COUNT_AWAY, [
          { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 10, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 11, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
        ]);
        expect(steps.map(({ verdict }) => verdict.occupied)).toEqual([true, true, true, false]);
      });
    });

    describe("With `away` and every tracker silent", () => {
      it("holds the last verdict for 10 minutes, then says no_report, occupied", () => {
        const silent = { [IGOR]: "unavailable", [YULIA]: "unavailable" };
        const steps = run(COUNT_AWAY, [
          { at: 0, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
          { at: 1, states: silent },
          { at: 10, states: silent },
          { at: 11, states: silent },
        ]);
        expect(steps.map(({ verdict }) => [verdict.reason, verdict.occupied])).toEqual([
          ["trackers", false],
          ["held", false],
          ["held", false],
          ["no_report", true],
        ]);
        // None of them counts, so none is said to.
        expect(trackerOf(steps[3]?.verdict, IGOR)?.countsHome).toBeUndefined();
      });
    });

    describe("With a tracker Home Assistant does not have", () => {
      it("leaves it out under every setting, with the status missing", () => {
        for (const unreporting of ["ignore", "home", "away"] as const) {
          const verdict = lastOf({ ...SETTINGS, unreporting }, [
            { at: 0, states: { [IGOR]: undefined, [YULIA]: "not_home" } },
            { at: 20, states: { [IGOR]: undefined, [YULIA]: "not_home" } },
          ]);
          expect(trackerOf(verdict, IGOR), unreporting).toEqual({
            ref: IGOR,
            status: "missing",
            countsHome: undefined,
          });
          expect(verdict.occupied, unreporting).toBe(false);
        }
      });
    });

    describe("With a silent tracker that reports again", () => {
      it("counts it by its state at once", () => {
        const steps = run(COUNT_HOME, [
          { at: 0, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 20, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          { at: 21, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
        ]);
        expect(trackerOf(steps[1]?.verdict, IGOR)?.countsHome).toBe(true);
        expect(trackerOf(steps[2]?.verdict, IGOR)).toMatchObject({
          status: "away",
          countsHome: false,
        });
        expect(steps[2]?.memo?.trackers.get(IGOR)).toEqual({ home: false, silentSince: undefined });
      });
    });

    describe("With `home` and only a silent tracker counted as home", () => {
      it("is occupied, and homeReported is false", () => {
        const silent = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const verdict = lastOf(COUNT_HOME, [
          { at: 0, states: silent },
          { at: 10, states: silent },
        ]);
        expect(verdict).toMatchObject({ occupied: true, homeReported: false });
        // The same when no other tracker reports.
        const alone = lastOf({ ...COUNT_HOME, trackers: [IGOR] }, [
          { at: 0, states: { [IGOR]: "unavailable" } },
          { at: 10, states: { [IGOR]: "unavailable" } },
        ]);
        expect(alone).toMatchObject({ occupied: true, reason: "trackers", homeReported: false });
      });
    });

    describe("With a silent tracker that last reported home, and one that reports away", () => {
      it("silentAtHome is true whatever `unreporting` is, and false once that tracker reports away", () => {
        for (const settings of [SETTINGS, COUNT_HOME, COUNT_AWAY]) {
          const steps = run(settings, [
            { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
            { at: 1, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
            { at: 2, states: { [IGOR]: "not_home", [YULIA]: "not_home" } },
            { at: 3, states: { [IGOR]: "unavailable", [YULIA]: "not_home" } },
          ]);
          expect(steps.map(({ verdict }) => verdict.silentAtHome)).toEqual([
            false,
            true,
            false,
            false,
          ]);
        }
      });
      it("is false while the link is down", () => {
        const verdict = lastOf(COUNT_HOME, [
          { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
          { at: 1, states: { lost: 1 } },
        ]);
        expect(verdict.silentAtHome).toBe(false);
      });
    });

    describe("With a keep-home entity on and a tracker at home", () => {
      it("says keep_home, and homeReported is true", () => {
        const verdict = lastOf(WITH_KEEP, [
          { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home", [KEEP]: "on" } },
        ]);
        expect(verdict).toMatchObject({ reason: "keep_home", homeReported: true });
      });
    });

    describe("With a 12-minute lost link and a tracker still silent after it", () => {
      it("counts its 10 minutes from the return of the link", () => {
        const silent = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const lossOf = (before: Record<string, string>, after: Record<string, string>) =>
          run({ ...COUNT_HOME, keepHome: [KEEP] }, [
            { at: 0, states: { ...before, [IGOR]: "not_home" } },
            { at: 1, states: before },
            { at: 2, states: { lost: 2 } },
            { at: 13, states: { lost: 2 } },
            { at: 14, states: after },
            { at: 23, states: after },
            { at: 24, states: after },
          ])
            .slice(4)
            .map(({ verdict }) => trackerOf(verdict, IGOR)?.countsHome);
        expect(lossOf(silent, silent)).toEqual([false, false, true]);
        // Also with a keep-home entity on, under which the house step keeps no `lostAt`.
        const kept = { ...silent, [KEEP]: "on" };
        expect(lossOf(kept, kept)).toEqual([false, false, true]);
      });
    });

    describe("With `away`, a tracker silent for 20 hours and last home, and a 2-minute lost link", () => {
      const DAY = 20 * 60;
      const dead = { [IGOR]: "unavailable", [YULIA]: "not_home" };
      const before = [
        { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
        { at: 1, states: dead },
        { at: DAY, states: dead },
        { at: DAY + 1, states: { lost: DAY + 1 } },
        { at: DAY + 2, states: { lost: DAY + 1 } },
      ];
      it("still counts it as away", () => {
        const verdict = lastOf(COUNT_AWAY, [...before, { at: DAY + 3, states: dead }]);
        expect(trackerOf(verdict, IGOR)?.countsHome).toBe(false);
        expect(verdict.occupied).toBe(false);
      });
      it("starts its time again when it reported another value meanwhile", () => {
        // It was on, and away, for a while during the loss: it counts by that value first.
        const changed = { at: DAY + 3, states: dead, last: { [IGOR]: "not_home" } };
        const verdict = lastOf(COUNT_HOME, [...before, changed]);
        expect(trackerOf(verdict, IGOR)?.countsHome).toBe(false);
      });
    });

    describe("With one person home and one away, and the first one's phone unavailable after a restart of the host", () => {
      it("the house stays occupied for 10 minutes, and then as set", () => {
        const after = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const occupiedOf = (settings: PresenceSettings) =>
          run(settings, [
            { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
            { at: 5, states: "starting" },
            { at: 6, states: after },
            { at: 15, states: after },
            { at: 16, states: after },
          ]).map(({ verdict }) => verdict.occupied);
        expect(occupiedOf(COUNT_AWAY)).toEqual([true, true, true, true, false]);
        expect(occupiedOf(COUNT_HOME)).toEqual([true, true, true, true, true]);
      });
    });

    describe("With `home` or `away`", () => {
      it("saves the last reported home value of every tracker, also of one missing now", () => {
        const steps = run(COUNT_AWAY, [
          { at: 0, states: { [IGOR]: "home", [YULIA]: "not_home" } },
          { at: 1, states: { [IGOR]: undefined, [YULIA]: "not_home" } },
        ]);
        const saved = new Map([
          [IGOR, { home: true, silentSince: undefined }],
          [YULIA, { home: false, silentSince: undefined }],
        ]);
        expect(steps[0]?.memo?.trackers).toEqual(saved);
        expect(steps[1]?.memo?.trackers).toEqual(saved);
      });
    });

    describe("With `ignore`, or a tracker taken out of the config", () => {
      it("saves no value for it", () => {
        const states = { [IGOR]: "home", [YULIA]: "not_home" };
        const memo = run(COUNT_AWAY, [{ at: 0, states }])[0]?.memo;
        const savedWith = (settings: PresenceSettings) =>
          run(settings, [{ at: 1, states }], memo)[0]?.memo?.trackers;
        expect(savedWith(SETTINGS)).toEqual(new Map());
        expect([...(savedWith({ ...COUNT_AWAY, trackers: [YULIA] })?.keys() ?? [])]).toEqual([
          YULIA,
        ]);
      });
    });

    describe("With a silent tracker whose home value changed at 12:05", () => {
      const noon = { [IGOR]: "unavailable", [YULIA]: "not_home" };
      const latestOf = (settings: PresenceSettings, last: string, at: number) =>
        lastOf(settings, [
          { at: 6, states: noon, last: { [IGOR]: last }, changed: { [IGOR]: 5 } },
          { at, states: noon, last: { [IGOR]: last }, changed: { [IGOR]: 5 } },
        ]).latestChangeAt;
      it("gives latestChangeAt 12:05 while it counts by its last value", () => {
        expect(latestOf(COUNT_HOME, "not_home", 7)).toBe(NOW + 5 * MINUTE_MS);
        expect(latestOf(COUNT_AWAY, "home", 7)).toBe(NOW + 5 * MINUTE_MS);
      });
      it("leaves it out when it counts as set instead, and with `ignore`", () => {
        const others = NOW - 60 * MINUTE_MS;
        expect(latestOf(COUNT_HOME, "not_home", 16)).toBe(others);
        expect(latestOf(SETTINGS, "not_home", 7)).toBe(others);
      });
    });

    describe("With a tracker that never reported", () => {
      it("leaves it out for 10 minutes, then counts it as set", () => {
        const silent = { [IGOR]: "unknown", [YULIA]: "not_home" };
        const countsOf = (settings: PresenceSettings) =>
          run(settings, [
            { at: 0, states: silent },
            { at: 9, states: silent },
            { at: 10, states: silent },
          ]).map(({ verdict }) => trackerOf(verdict, IGOR)?.countsHome);
        expect(countsOf(COUNT_HOME)).toEqual([undefined, undefined, true]);
        expect(countsOf(COUNT_AWAY)).toEqual([undefined, undefined, false]);
      });
    });

    describe("With a silent tracker's saved value and a link that kept none (a restart)", () => {
      it("counts it by the saved value for the rest of its 10 minutes", () => {
        const memo = makePresenceMemo({
          occupied: true,
          trackers: new Map([[IGOR, { home: true, silentSince: NOW - 3 * MINUTE_MS }]]),
        });
        const silent = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const steps = run(
          COUNT_AWAY,
          [
            { at: 6, states: silent },
            { at: 7, states: silent },
          ],
          memo,
        );
        expect(steps.map(({ verdict }) => verdict.occupied)).toEqual([true, false]);
      });
    });

    describe("With nothing changed", () => {
      it("returns the same memo object", () => {
        const settings = { ...WITH_NEAR, unreporting: "home" } as const;
        const silent = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const steps = run(settings, [
          { at: 0, states: silent },
          { at: 1, states: silent },
          { at: 2, states: { lost: 2 } },
          { at: 3, states: { lost: 2 } },
        ]);
        expect(steps[0]?.memo).toMatchObject({ far: [YULIA] });
        expect(steps[0]?.memo?.trackers.get(IGOR)?.silentSince).toBe(NOW);
        expect(steps[1]?.memo).toBe(steps[0]?.memo);
        expect(steps[3]?.memo).toBe(steps[2]?.memo);
      });
    });
  });

  describe("presenceStep (silent trackers, a home zone without a name)", () => {
    const COTTAGE = "ha:zone.cottage";
    const settings = { ...COUNT_AWAY, homeZones: ["ha:zone.home", COTTAGE] };
    const named = new Map<string, string | undefined>([
      ["ha:zone.home", "Home"],
      [COTTAGE, "Cottage"],
    ]);
    const nameless = new Map<string, string | undefined>([...named, [COTTAGE, undefined]]);

    describe("With a home zone that has no name for one step", () => {
      it("keeps the last value and the time of a silent tracker", () => {
        const silent = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const results = run(settings, [
          { at: 0, states: { [IGOR]: "Cottage", [YULIA]: "not_home" }, zoneNames: named },
          { at: 1, states: silent },
          { at: 5, states: silent, zoneNames: nameless },
          { at: 6, states: silent, zoneNames: named },
          { at: 10, states: silent },
          { at: 11, states: silent },
        ]);
        const kept = { home: true, silentSince: NOW + MINUTE_MS };
        expect(results.slice(1).map(({ memo }) => memo?.trackers.get(IGOR))).toEqual(
          results.slice(1).map(() => kept),
        );
        expect(results.map(({ verdict }) => verdict.occupied)).toEqual([
          true,
          true,
          true,
          true,
          true,
          false,
        ]);
      });
      it("still knows that `not_home` is not home", () => {
        const states = { [IGOR]: "unavailable", [YULIA]: "not_home" };
        const [result] = run(settings, [
          { at: 0, states, last: { [IGOR]: "not_home" }, zoneNames: nameless },
        ]);
        expect(result?.memo?.trackers.get(IGOR)?.home).toBe(false);
      });
    });
  });

  describe("presenceStep (the latest leaving)", () => {
    const left = { [IGOR]: -30, [YULIA]: -20 };
    const at = (minute: number): number => NOW + minute * MINUTE_MS;

    describe("With two trackers that left", () => {
      it("gives the later instant", () => {
        const states = { [IGOR]: "not_home", [YULIA]: "Work" };
        const verdict = lastOf(SETTINGS, [{ at: 0, states, changed: left }]);
        expect(verdict.lastLeftAt).toBe(at(-20));
      });
    });

    describe("With the later one home now, or missing", () => {
      it("gives the instant of the other", () => {
        for (const state of ["home", undefined]) {
          const states = { [IGOR]: "not_home", [YULIA]: state };
          const verdict = lastOf(SETTINGS, [{ at: 0, states, changed: left }]);
          expect(verdict.lastLeftAt).toBe(at(-30));
        }
      });
    });

    describe("With the later one silent, last seen away", () => {
      const steps: readonly RunStep[] = [
        {
          at: 0,
          states: { [IGOR]: "not_home", [YULIA]: "unavailable" },
          last: { [YULIA]: "not_home" },
          changed: left,
        },
      ];
      it("gives its instant, and with `ignore` that of the other", () => {
        expect([COUNT_HOME, COUNT_AWAY, SETTINGS].map((s) => lastOf(s, steps).lastLeftAt)).toEqual([
          at(-20),
          at(-20),
          at(-30),
        ]);
      });
      it("gives it also when the silent one counts as home by the setting", () => {
        const verdict = lastOf(COUNT_HOME, [
          ...steps,
          { at: 10, states: { [IGOR]: "not_home", [YULIA]: "unavailable" }, changed: left },
        ]);
        expect([verdict.occupied, verdict.lastLeftAt]).toEqual([true, at(-20)]);
      });
    });

    describe("With the link lost", () => {
      it("gives none", () => {
        const states = { [IGOR]: "not_home", [YULIA]: "not_home" };
        const verdict = lastOf(SETTINGS, [
          { at: 0, states, changed: left },
          { at: 1, states: { lost: 1 } },
        ]);
        expect(verdict.lastLeftAt).toBeUndefined();
      });
    });
  });

  describe("presenceUnseen", () => {
    const EARLIER = NOW - 4 * MINUTE_MS;
    const silent = input({ [IGOR]: "unavailable", [YULIA]: "unknown" });
    describe("With no trackers set", () => {
      it("gives undefined, also with the link lost", () => {
        const lost = makePresenceInput({ up: false, lostAt: EARLIER });
        expect(presenceUnseen(UNTRACKED, lost, EARLIER, NOW)).toBeUndefined();
      });
    });
    describe("With the link up and one of two trackers reporting", () => {
      it("gives undefined, wherever that tracker is", () => {
        for (const state of ["home", "not_home"]) {
          const seen = input({ [IGOR]: "unavailable", [YULIA]: state });
          expect(presenceUnseen(SETTINGS, seen, EARLIER, NOW)).toBeUndefined();
        }
      });
    });
    describe("With the link lost", () => {
      const readings = input({ [IGOR]: "home", [YULIA]: "home" }).readings;
      it("gives when it was lost", () => {
        const lost = makePresenceInput({ up: false, lostAt: EARLIER, readings });
        expect(presenceUnseen(SETTINGS, lost, undefined, NOW)).toBe(EARLIER);
      });
      it("gives now where it has not loaded since the start", () => {
        const starting = makePresenceInput({ up: false, readings });
        expect(presenceUnseen(SETTINGS, starting, undefined, NOW)).toBe(NOW);
      });
    });
    describe("With the link up and every tracker silent or missing", () => {
      it("gives now at the first step, and keeps that time after it", () => {
        for (const now of [silent, input({})]) {
          expect(presenceUnseen(SETTINGS, now, undefined, NOW)).toBe(NOW);
          expect(presenceUnseen(SETTINGS, now, EARLIER, NOW)).toBe(EARLIER);
        }
      });
      it("gives the same where silent trackers count as home", () => {
        expect(presenceUnseen(COUNT_HOME, silent, EARLIER, NOW)).toBe(EARLIER);
      });
    });
    describe("With silent trackers and then the link lost", () => {
      it("keeps the time from the silence", () => {
        const lost = makePresenceInput({ up: false, lostAt: NOW - MINUTE_MS });
        expect(presenceUnseen(SETTINGS, lost, EARLIER, NOW)).toBe(EARLIER);
      });
    });
    describe("With no Home Assistant link configured", () => {
      it("gives now at the first step", () => {
        expect(presenceUnseen(SETTINGS, undefined, undefined, NOW)).toBe(NOW);
      });
    });
    describe("With a kept time later than now, as after a clock set back", () => {
      it("gives now", () => {
        expect(presenceUnseen(SETTINGS, silent, NOW + 60 * MINUTE_MS, NOW)).toBe(NOW);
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
          problemZoneMissing("ha:zone.home", "home"),
        ]);
      });
    });
    describe("With a near zone Home Assistant does not have", () => {
      it("reports zone_missing for it, as a near-home zone", () => {
        const live = input({ [IGOR]: "home", [YULIA]: "home" });
        expect(presenceProblems(WITH_NEAR, live, false)).toEqual([
          problemZoneMissing(NEAR_HOME, "near_home"),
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

import { describe, expect, it } from "vitest";
import {
  makeHouseState,
  makePresenceInput,
  makePresenceMemo,
  makeTrackerReading,
  makeVerdict,
} from "../test/builders.ts";
import { houseStep, vacationSpans } from "./house-mode.ts";
import type { HouseState } from "./house-mode.ts";
import { DEFAULT_HOUSE_MODES } from "./model.ts";
import type { HouseModeSettings } from "./model.ts";
import { presenceStep } from "./presence.ts";
import type { PresenceMemo, PresenceVerdict } from "./presence.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const IGOR = "ha:person.igor";
const YULIA = "ha:person.yulia";
const KEEP = "ha:input_boolean.guests";

/** A wall time in Amsterdam, `YYYY-MM-DDTHH:MM`. */
function wall(text: string): Temporal.ZonedDateTime {
  return Temporal.PlainDateTime.from(text).toZonedDateTime("Europe/Amsterdam");
}

function ms(text: string): number {
  return wall(text).epochMilliseconds;
}

/** Two trackers, the default Away delay (30 min) and Vacation after 24 h. */
const SETTINGS: HouseModeSettings = {
  ...DEFAULT_HOUSE_MODES,
  presence: { ...DEFAULT_HOUSE_MODES.presence, trackers: [IGOR, YULIA], keepHome: [KEEP] },
};

function withAway(away: Partial<HouseModeSettings["away"]>): HouseModeSettings {
  return { ...SETTINGS, away: { ...SETTINGS.away, ...away } };
}

const QUIET_NIGHT = withAway({
  quietHours: { from: Temporal.PlainTime.from("23:00"), to: Temporal.PlainTime.from("06:00") },
});
const NOTIFY = withAway({ notify: true });

const EMPTY: PresenceVerdict = makeVerdict({ occupied: false, reporting: 2 });
const OCCUPIED: PresenceVerdict = makeVerdict({ occupied: true, home: [IGOR], reporting: 2 });
const KEEP_HOME: PresenceVerdict = makeVerdict({
  occupied: true,
  reason: "keep_home",
  home: [KEEP],
});

/** The memo a verdict by trackers saves. */
function memoOf(verdict: PresenceVerdict, lostAt?: number): PresenceMemo {
  return makePresenceMemo({ occupied: verdict.occupied, lostAt });
}

function step(
  state: HouseState,
  verdict: PresenceVerdict,
  now: Temporal.ZonedDateTime,
  settings: HouseModeSettings = SETTINGS,
  memo: PresenceMemo | undefined = memoOf(verdict),
): Readonly<{ state: HouseState; notice: "notify" | "dismiss" | undefined }> {
  return houseStep(state, verdict, memo, settings, now);
}

/** Home by presence since a day before 12:00 on Monday 2026-11-16. */
const HOME = makeHouseState({ mode: "home", since: ms("2026-11-15T12:00"), reason: "presence" });

describe("house-mode", () => {
  describe("houseStep", () => {
    const noon = wall("2026-11-16T12:00");

    describe("With the house empty for 29 min", () => {
      it("stays home", () => {
        const state = { ...HOME, emptySince: noon.epochMilliseconds - 29 * MINUTE_MS };
        expect(step(state, EMPTY, noon).state.mode).toBe("home");
      });
    });

    describe("With the house empty for 30 min", () => {
      it("goes away since now with reason presence", () => {
        const state = { ...HOME, emptySince: noon.epochMilliseconds - 30 * MINUTE_MS };
        expect(step(state, EMPTY, noon).state).toMatchObject({
          mode: "away",
          since: noon.epochMilliseconds,
          reason: "presence",
        });
      });
    });

    describe("With the house empty for 30 min at 23:30 and quiet hours 23:00–06:00", () => {
      it("stays home", () => {
        const state = { ...HOME, emptySince: ms("2026-11-16T23:00") };
        expect(step(state, EMPTY, wall("2026-11-16T23:30"), QUIET_NIGHT).state.mode).toBe("home");
      });
    });

    describe("At 06:00 after an empty night inside the quiet hours", () => {
      it("goes away", () => {
        const state = { ...HOME, emptySince: ms("2026-11-16T23:00") };
        expect(step(state, EMPTY, wall("2026-11-17T06:00"), QUIET_NIGHT).state.mode).toBe("away");
      });
    });

    describe("With quiet hours 09:00–17:00 at 12:00 (no wrap)", () => {
      it("stays home", () => {
        const settings = withAway({
          quietHours: {
            from: Temporal.PlainTime.from("09:00"),
            to: Temporal.PlainTime.from("17:00"),
          },
        });
        const state = { ...HOME, emptySince: ms("2026-11-16T11:00") };
        expect(step(state, EMPTY, noon, settings).state.mode).toBe("home");
      });
    });

    describe("In away and someone home", () => {
      it("goes home since now with reason presence", () => {
        const state = makeHouseState({
          mode: "away",
          since: ms("2026-11-16T09:30"),
          reason: "presence",
          emptySince: ms("2026-11-16T09:00"),
        });
        expect(step(state, OCCUPIED, noon).state).toMatchObject({
          mode: "home",
          since: noon.epochMilliseconds,
          reason: "presence",
        });
      });
    });

    describe("Empty for 30 min + 24 h", () => {
      it("goes vacation with reason after_away", () => {
        const state = makeHouseState({
          mode: "away",
          since: noon.epochMilliseconds - DAY_MS,
          reason: "presence",
          emptySince: noon.epochMilliseconds - DAY_MS - 30 * MINUTE_MS,
        });
        expect(step(state, EMPTY, noon).state).toMatchObject({
          mode: "vacation",
          reason: "after_away",
        });
      });
    });

    describe("With after_away off and away for a week", () => {
      it("stays away", () => {
        const settings = {
          ...SETTINGS,
          vacation: { ...SETTINGS.vacation, afterAwayMs: undefined },
        };
        const state = makeHouseState({
          mode: "away",
          since: noon.epochMilliseconds - 7 * DAY_MS,
          reason: "presence",
          emptySince: noon.epochMilliseconds - 7 * DAY_MS - 30 * MINUTE_MS,
        });
        expect(step(state, EMPTY, noon, settings).state.mode).toBe("away");
      });
    });

    describe("In vacation after_away and someone home", () => {
      it("goes home", () => {
        const state = makeHouseState({
          mode: "vacation",
          since: noon.epochMilliseconds - HOUR_MS,
          reason: "after_away",
          emptySince: noon.epochMilliseconds - 26 * HOUR_MS,
        });
        expect(step(state, OCCUPIED, noon).state.mode).toBe("home");
      });
    });

    describe("Empty since Monday 07:00, link lost Tuesday 07:50 for 15 min (home, link_lost), back at 08:05 still empty", () => {
      it("goes vacation with reason after_away (the threshold counts from Monday 07:00)", () => {
        const lostAt = ms("2026-11-17T07:50");
        const state = makeHouseState({
          mode: "home",
          since: ms("2026-11-17T08:00"),
          reason: "link_lost",
          emptySince: ms("2026-11-16T07:00"),
          presence: makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt }),
        });
        const back = makeVerdict({ occupied: false, latestChangeAt: ms("2026-11-16T06:58") });
        expect(
          step(state, back, wall("2026-11-17T08:05"), SETTINGS, memoOf(back, lostAt)).state,
        ).toMatchObject({ mode: "vacation", reason: "after_away" });
      });
    });

    describe("With vacation forced (rule change) during a link_lost verdict (occupied), emptySince 25 h old, and the link back with the house empty", () => {
      const lostAt = noon.epochMilliseconds - 75 * MINUTE_MS;
      const since = noon.epochMilliseconds - HOUR_MS;
      const state = makeHouseState({
        mode: "vacation",
        since,
        reason: "forced",
        emptySince: noon.epochMilliseconds - 25 * HOUR_MS,
        presence: makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt }),
        forced: { mode: "vacation", at: since, rule: "change", occupied: true },
      });
      const back = makeVerdict({
        occupied: false,
        latestChangeAt: noon.epochMilliseconds - 26 * HOUR_MS,
      });
      const next = step(state, back, noon, SETTINGS, memoOf(back, lostAt)).state;
      it("drops the force", () => {
        expect(next.forced).toBeUndefined();
      });
      it("stays vacation with reason after_away", () => {
        expect([next.mode, next.reason]).toEqual(["vacation", "after_away"]);
      });
      it("keeps since", () => {
        expect(next.since).toBe(since);
      });
    });

    describe("With vacation forced (rule change) while occupied, then everyone leaves", () => {
      const since = noon.epochMilliseconds - 10 * MINUTE_MS;
      const state = makeHouseState({
        mode: "vacation",
        since,
        reason: "forced",
        forced: { mode: "vacation", at: since, rule: "change", occupied: true },
      });
      const next = step(state, EMPTY, noon).state;
      it("drops the force", () => {
        expect(next.forced).toBeUndefined();
      });
      it("stays vacation with reason forced (rule 4)", () => {
        expect([next.mode, next.reason]).toEqual(["vacation", "forced"]);
      });
      it("keeps since", () => {
        expect(next.since).toBe(since);
      });
    });

    describe("In home by presence with the link lost 3 min (held, occupied)", () => {
      it("stays home with reason presence", () => {
        const lostAt = noon.epochMilliseconds - 3 * MINUTE_MS;
        const held = makeVerdict({ occupied: true, reason: "held" });
        const memo = makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt });
        const next = step(HOME, held, noon, SETTINGS, memo).state;
        expect([next.mode, next.reason]).toEqual(["home", "presence"]);
      });
    });

    describe("With a planned range active and the trackers home", () => {
      it("is vacation with reason planned", () => {
        const state = {
          ...HOME,
          planned: { from: ms("2026-11-16T10:00"), until: ms("2026-11-20T18:00") },
        };
        const next = step(state, OCCUPIED, noon).state;
        expect([next.mode, next.reason]).toEqual(["vacation", "planned"]);
      });
    });

    const ENDED_AT_1800 = makeHouseState({
      mode: "vacation",
      since: ms("2026-11-14T10:00"),
      reason: "planned",
      emptySince: ms("2026-11-14T10:00"),
      planned: { from: ms("2026-11-14T10:00"), until: ms("2026-11-16T18:00") },
    });
    const at1810 = step(ENDED_AT_1800, EMPTY, wall("2026-11-16T18:10")).state;

    describe("With a planned range ended at 18:00 and the house empty since 10:00, at 18:10", () => {
      it("is home (the delay counts from 18:00)", () => {
        expect(at1810.mode).toBe("home");
      });
    });

    describe("At 18:30", () => {
      it("is away", () => {
        expect(step(at1810, EMPTY, wall("2026-11-16T18:30")).state.mode).toBe("away");
      });
    });

    describe("With a planned range ended at 18:00, the house empty since 10:00 and Heatmaster down from 17:50 to 18:05", () => {
      const at1805 = step(ENDED_AT_1800, EMPTY, wall("2026-11-16T18:05")).state;
      it("sets emptySince 18:00 before dropping the range", () => {
        expect([at1805.emptySince, at1805.planned]).toEqual([ms("2026-11-16T18:00"), undefined]);
      });
      it("is home at 18:05", () => {
        expect(at1805.mode).toBe("home");
      });
      it("is away at 18:30", () => {
        expect(step(at1805, EMPTY, wall("2026-11-16T18:30")).state.mode).toBe("away");
      });
    });

    describe("With a planned range and keep-home on", () => {
      it("is home with reason keep_home", () => {
        const state = {
          ...HOME,
          planned: { from: ms("2026-11-16T10:00"), until: ms("2026-11-20T18:00") },
        };
        const next = step(state, KEEP_HOME, noon).state;
        expect([next.mode, next.reason]).toEqual(["home", "keep_home"]);
      });
    });

    const FORCED_AWAY = {
      ...HOME,
      forced: { mode: "away", at: noon.epochMilliseconds, rule: "change", occupied: true },
    } as const;
    const forcedAway = step(FORCED_AWAY, OCCUPIED, noon).state;

    describe("With away forced (rule change) and the house occupied", () => {
      it("is away with reason forced", () => {
        expect([forcedAway.mode, forcedAway.reason]).toEqual(["away", "forced"]);
      });
    });

    describe("When someone leaves after the force", () => {
      it("drops the force", () => {
        const later = wall("2026-11-16T12:20");
        expect(step(forcedAway, EMPTY, later).state.forced).toBeUndefined();
      });
    });

    const SUSPENDING = {
      mode: "home",
      at: ms("2026-11-16T11:00"),
      rule: "change",
      occupied: false,
    } as const;
    const suspended = step(
      makeHouseState({
        mode: "home",
        since: ms("2026-11-16T11:00"),
        reason: "forced",
        emptySince: ms("2026-11-16T09:00"),
        forced: SUSPENDING,
        planned: { from: ms("2026-11-16T10:00"), until: ms("2026-11-16T18:00") },
      }),
      OCCUPIED,
      noon,
    ).state;

    describe("With home forced inside a planned range and an arrival", () => {
      it("keeps the force", () => {
        expect(suspended.forced).toEqual(SUSPENDING);
      });
    });

    describe("When the range ends", () => {
      it("drops the force", () => {
        // The verdict matches the force's occupied value, so only the range's end can drop it.
        expect(step(suspended, EMPTY, wall("2026-11-16T18:00")).state.forced).toBeUndefined();
      });
    });

    describe("With home forced within the skew after the range's until", () => {
      it("keeps the force", () => {
        const late = { ...SUSPENDING, at: ms("2026-11-16T18:01") };
        const state = makeHouseState({
          mode: "home",
          since: ms("2026-11-16T18:00"),
          reason: "presence",
          emptySince: ms("2026-11-16T18:00"),
          forced: late,
          planned: { from: ms("2026-11-16T10:00"), until: ms("2026-11-16T18:00") },
        });
        expect(step(state, EMPTY, wall("2026-11-16T18:01")).state.forced).toEqual(late);
      });
    });

    describe("With away forced (rule change) and everyone gone, the force dropped", () => {
      it("stays away, reason presence", () => {
        const at = noon.epochMilliseconds - 10 * MINUTE_MS;
        const state = makeHouseState({
          mode: "away",
          since: at,
          reason: "forced",
          forced: { mode: "away", at, rule: "change", occupied: true },
        });
        const next = step(state, EMPTY, noon).state;
        expect([next.forced, next.mode, next.reason]).toEqual([undefined, "away", "presence"]);
      });
    });

    describe("With home by reason forced, the force cleared, and a held verdict (occupied)", () => {
      it("is home with reason presence", () => {
        const lostAt = noon.epochMilliseconds - 3 * MINUTE_MS;
        const state = makeHouseState({
          mode: "home",
          since: noon.epochMilliseconds - HOUR_MS,
          reason: "forced",
        });
        const held = makeVerdict({ occupied: true, reason: "held" });
        const memo = makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt });
        const next = step(state, held, noon, SETTINGS, memo).state;
        expect([next.mode, next.reason]).toEqual(["home", "presence"]);
      });
    });

    describe("With vacation forced (rule cleared) and arrivals and departures", () => {
      it("keeps vacation", () => {
        const settings: HouseModeSettings = { ...SETTINGS, forcedUntil: "cleared" };
        let state = makeHouseState({
          mode: "vacation",
          since: noon.epochMilliseconds,
          reason: "forced",
          forced: {
            mode: "vacation",
            at: noon.epochMilliseconds,
            rule: "cleared",
            occupied: false,
          },
        });
        const modes: string[] = [];
        [OCCUPIED, EMPTY, OCCUPIED, EMPTY].forEach((verdict, i) => {
          state = step(state, verdict, noon.add({ minutes: 10 * (i + 1) }), settings).state;
          modes.push(state.mode);
        });
        expect(modes).toEqual(["vacation", "vacation", "vacation", "vacation"]);
      });
    });

    describe("With the link back, the house empty and no tracker's home value changed since the loss", () => {
      it("keeps the old emptySince", () => {
        const lostAt = noon.epochMilliseconds - 20 * MINUTE_MS;
        const state = makeHouseState({
          mode: "home",
          since: noon.epochMilliseconds - 10 * MINUTE_MS,
          reason: "link_lost",
          emptySince: noon.epochMilliseconds - 2 * HOUR_MS,
          presence: makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt }),
        });
        const back = makeVerdict({
          occupied: false,
          latestChangeAt: noon.epochMilliseconds - 3 * HOUR_MS,
        });
        expect(step(state, back, noon, SETTINGS, memoOf(back, lostAt)).state.emptySince).toBe(
          noon.epochMilliseconds - 2 * HOUR_MS,
        );
      });
    });

    describe("With the link back and a tracker changed during the loss, then empty", () => {
      it("sets emptySince to that change", () => {
        const lostAt = noon.epochMilliseconds - 20 * MINUTE_MS;
        const state = makeHouseState({
          mode: "home",
          since: noon.epochMilliseconds - 10 * MINUTE_MS,
          reason: "link_lost",
          emptySince: noon.epochMilliseconds - 2 * HOUR_MS,
          presence: makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt }),
        });
        const back = makeVerdict({
          occupied: false,
          latestChangeAt: noon.epochMilliseconds - 15 * MINUTE_MS,
        });
        expect(step(state, back, noon, SETTINGS, memoOf(back, lostAt)).state.emptySince).toBe(
          noon.epochMilliseconds - 15 * MINUTE_MS,
        );
      });
    });

    // Link-back continuity never moves emptySince earlier than a raise made during the loss.
    // The link is lost Monday 08:00, a tracker's home value changes at 09:00 (the latest change),
    // and the link is back Tuesday 10:00 with the house empty: 09:00 + 30 min + 24 h has passed,
    // 10:00 + 30 min + 24 h has not.
    const LOST = ms("2026-11-16T08:00");
    const CHANGED = ms("2026-11-16T09:00");
    const ENDED = ms("2026-11-16T10:00");
    const BACK = wall("2026-11-17T10:00");
    const LINK_LOST = makeVerdict({ occupied: true, reason: "link_lost" });
    const LOST_MEMO = makePresenceMemo({ occupied: true, unknownSince: LOST, lostAt: LOST });
    const EMPTY_BACK = makeVerdict({ occupied: false, latestChangeAt: CHANGED });
    const backStep = (state: HouseState): HouseState =>
      step(state, EMPTY_BACK, BACK, SETTINGS, memoOf(EMPTY_BACK, LOST)).state;
    /** In a planned vacation since Sunday, everyone away since before it. */
    const RANGE_FROM = ms("2026-11-15T07:00");

    describe("With a running range cleared at 10:00 during a loss (emptySince raised to 10:00), the link back Tuesday 10:00 empty", () => {
      // The state the outage's ticks leave after the clear: home by link_lost, emptySince 10:00.
      const cleared = makeHouseState({
        mode: "home",
        since: ENDED,
        reason: "link_lost",
        emptySince: ENDED,
        presence: LOST_MEMO,
      });
      it("does not go to vacation after_away", () => {
        expect(backStep(cleared)).toMatchObject({ mode: "away", reason: "presence" });
      });
      it("keeps emptySince at the clear", () => {
        expect(backStep(cleared).emptySince).toBe(ENDED);
      });
    });

    describe("With a planned range ending on its own at 10:00 during a loss, the link back Tuesday 10:00 empty", () => {
      const inRange = makeHouseState({
        mode: "vacation",
        since: RANGE_FROM,
        reason: "planned",
        emptySince: RANGE_FROM - HOUR_MS,
        presence: LOST_MEMO,
        planned: { from: RANGE_FROM, until: ENDED },
      });
      // The outage's ticks at 10:01 (emptySince raised to until) and 10:05 (range dropped).
      const atEnd = step(inRange, LINK_LOST, wall("2026-11-16T10:01"), SETTINGS, LOST_MEMO).state;
      const dropped = step(atEnd, LINK_LOST, wall("2026-11-16T10:05"), SETTINGS, LOST_MEMO).state;
      it("drops the range with emptySince at its until", () => {
        expect(dropped).toMatchObject({ planned: undefined, emptySince: ENDED });
      });
      it("does not go to vacation after_away", () => {
        expect(backStep(dropped)).toMatchObject({ mode: "away", reason: "presence" });
      });
      it("keeps emptySince at the range's until", () => {
        expect(backStep(dropped).emptySince).toBe(ENDED);
      });
    });

    describe("With a tracker changed at 09:00 during a loss and nothing raised, the link back Tuesday 10:00 empty", () => {
      const away = makeHouseState({
        mode: "home",
        since: LOST + 10 * MINUTE_MS,
        reason: "link_lost",
        emptySince: RANGE_FROM,
        presence: LOST_MEMO,
      });
      it("sets emptySince to that change", () => {
        expect(backStep(away).emptySince).toBe(CHANGED);
      });
      it("goes to vacation after_away (counted from the change)", () => {
        expect(backStep(away)).toMatchObject({ mode: "vacation", reason: "after_away" });
      });
    });

    describe("With the link lost 11 min (occupied, link_lost) in away", () => {
      const lostAt = noon.epochMilliseconds - 11 * MINUTE_MS;
      const emptySince = noon.epochMilliseconds - 3 * HOUR_MS;
      const state = makeHouseState({
        mode: "away",
        since: noon.epochMilliseconds - 2 * HOUR_MS,
        reason: "presence",
        emptySince,
        presence: makePresenceMemo({ occupied: false, unknownSince: lostAt, lostAt }),
      });
      const lost = makeVerdict({ occupied: true, reason: "link_lost", reporting: 0 });
      const memo = makePresenceMemo({ occupied: true, unknownSince: lostAt, lostAt });
      const next = step(state, lost, noon, SETTINGS, memo).state;
      it("goes home with reason link_lost", () => {
        expect([next.mode, next.reason]).toEqual(["home", "link_lost"]);
      });
      it("keeps emptySince", () => {
        expect(next.emptySince).toBe(emptySince);
      });
    });

    describe("When away starts by presence with notify on", () => {
      const state = { ...HOME, emptySince: noon.epochMilliseconds - 30 * MINUTE_MS };
      const result = step(state, EMPTY, noon, NOTIFY);
      it("returns notice notify", () => {
        expect(result.notice).toBe("notify");
      });
      it("saves notifiedAt", () => {
        expect(result.state.notifiedAt).toBe(noon.epochMilliseconds);
      });
    });

    describe("When away ends after a notice", () => {
      const state = makeHouseState({
        mode: "away",
        since: noon.epochMilliseconds - HOUR_MS,
        reason: "presence",
        emptySince: noon.epochMilliseconds - 90 * MINUTE_MS,
        notifiedAt: noon.epochMilliseconds - HOUR_MS,
      });
      const result = step(state, OCCUPIED, noon, NOTIFY);
      it("returns notice dismiss", () => {
        expect(result.notice).toBe("dismiss");
      });
      it("clears notifiedAt", () => {
        expect(result.state.notifiedAt).toBeUndefined();
      });
    });

    describe("When away starts by force with notify on", () => {
      it("returns no notice", () => {
        const state = {
          ...HOME,
          forced: { mode: "away", at: noon.epochMilliseconds, rule: "change", occupied: true },
        } as const;
        expect(step(state, OCCUPIED, noon, NOTIFY).notice).toBeUndefined();
      });
    });

    describe("With nothing changed", () => {
      it("returns the same state object", () => {
        const memo = memoOf(OCCUPIED);
        const state = { ...HOME, presence: memo };
        expect(step(state, OCCUPIED, noon, SETTINGS, memo).state).toBe(state);
      });
    });
  });

  describe("houseStep (a force by change and silent trackers)", () => {
    const noon = wall("2026-11-16T12:00");
    const forced = {
      mode: "vacation",
      at: noon.epochMilliseconds - HOUR_MS,
      rule: "change",
      occupied: false,
    } as const;
    const state = makeHouseState({
      mode: "vacation",
      since: forced.at,
      reason: "forced",
      emptySince: forced.at - HOUR_MS,
      forced,
    });
    const SILENT_HOME = makeVerdict({ home: [IGOR], reporting: 1, homeReported: false });

    describe("With a silent tracker that comes to count as home", () => {
      it("keeps the force", () => {
        expect(step(state, SILENT_HOME, noon).state).toMatchObject({ mode: "vacation", forced });
      });
      it("ends it when a tracker then reports home", () => {
        const kept = step(state, SILENT_HOME, noon).state;
        const next = step(kept, OCCUPIED, noon.add({ minutes: 1 })).state;
        expect([next.mode, next.forced]).toEqual(["home", undefined]);
      });
      it("ends it when a keep-home entity is turned on", () => {
        expect(step(state, KEEP_HOME, noon).state.forced).toBeUndefined();
      });
    });

    describe("With the force made while only a silent tracker counted as home, and the house empty now", () => {
      it("ends the force", () => {
        const made = { ...state, forced: { ...forced, occupied: true } };
        expect(step(made, EMPTY, noon).state.forced).toBeUndefined();
      });
    });
  });

  describe("presenceStep, then houseStep", () => {
    type Shown = Readonly<{ state: string; last?: string; changed?: string }>;
    /** The link at a wall time: lost since another one, or what it shows of Igor and Yulia. */
    type LinkStep = Readonly<{ at: string } & ({ lost: string } | { igor: Shown; yulia: Shown })>;
    const EARLIER = "2026-11-14T12:00";
    const AWAY = { state: "not_home" };

    /** The house after each step, both steps of the core run on what the step before saved. */
    function run(
      unreporting: "ignore" | "home" | "away",
      from: HouseState,
      steps: readonly LinkStep[],
    ): readonly HouseState[] {
      const presence = { ...SETTINGS.presence, unreporting };
      let state = from;
      return steps.map((link) => {
        const shown = (tracker: Shown) =>
          makeTrackerReading(tracker.state, ms(tracker.changed ?? EARLIER), {
            ...(tracker.last === undefined ? {} : { lastState: tracker.last }),
          });
        const input =
          "lost" in link
            ? makePresenceInput({ up: false, lostAt: ms(link.lost) })
            : makePresenceInput({
                readings: new Map([
                  [IGOR, shown(link.igor)],
                  [YULIA, shown(link.yulia)],
                ]),
              });
        const now = wall(link.at);
        const { verdict, memo } = presenceStep(
          presence,
          input,
          state.presence,
          now.epochMilliseconds,
        );
        state = houseStep(state, verdict, memo, { ...SETTINGS, presence }, now).state;
        return state;
      });
    }

    /** Away since 07:30, the house empty since 07:00, on 2026-11-15. */
    const SINCE_SEVEN = makeHouseState({
      mode: "away",
      since: ms("2026-11-15T07:30"),
      reason: "presence",
      emptySince: ms("2026-11-15T07:00"),
      presence: makePresenceMemo(),
    });
    const DAY_1 = "2026-11-16T";

    describe("With somebody home until 07:30 during a lost link, and silent when it is back", () => {
      const lost = `${DAY_1}06:00`;
      const visitor = { state: "unavailable", last: "not_home", changed: `${DAY_1}07:30` };
      const yulia = { state: "unavailable", last: "not_home" };
      const before = [
        { at: `${DAY_1}05:59`, igor: AWAY, yulia: AWAY },
        { at: lost, lost },
        { at: `${DAY_1}06:11`, lost },
        { at: `${DAY_1}07:41`, lost },
      ];
      it("counts the house empty since 07:30 with `home`, no tracker reporting for 2 minutes", () => {
        const after = run("home", SINCE_SEVEN, [
          ...before,
          { at: `${DAY_1}07:42`, igor: visitor, yulia },
          {
            at: `${DAY_1}07:44`,
            igor: { state: "not_home", changed: `${DAY_1}07:30` },
            yulia: AWAY,
          },
        ]).slice(-2);
        expect(after.map(({ mode, emptySince }) => [mode, emptySince])).toEqual([
          ["home", ms(`${DAY_1}07:30`)],
          ["home", ms(`${DAY_1}07:30`)],
        ]);
      });
      it("does so with `away`, the other tracker reporting", () => {
        const [last] = run("away", SINCE_SEVEN, [
          ...before,
          { at: `${DAY_1}07:42`, igor: visitor, yulia: AWAY },
        ]).slice(-1);
        expect([last?.mode, last?.emptySince]).toEqual(["home", ms(`${DAY_1}07:30`)]);
      });
    });

    describe("With `home` and Home Assistant restarting while the house is Away", () => {
      it("the mode stays Away, since when it was", () => {
        const silent = { state: "unavailable", last: "not_home" };
        const lost = `${DAY_1}03:00`;
        const states = run("home", SINCE_SEVEN, [
          { at: `${DAY_1}02:59`, igor: AWAY, yulia: AWAY },
          { at: lost, lost },
          { at: `${DAY_1}03:03`, lost },
          { at: `${DAY_1}03:04`, igor: silent, yulia: silent },
          { at: `${DAY_1}03:11`, igor: silent, yulia: silent },
          { at: `${DAY_1}03:13`, igor: silent, yulia: silent },
          { at: `${DAY_1}03:14`, igor: AWAY, yulia: AWAY },
        ]);
        expect(states.map(({ mode, since }) => [mode, since])).toEqual(
          states.map(() => ["away", SINCE_SEVEN.since]),
        );
      });
    });

    describe("With `away`, Away for 20 hours, a phone dead at home and a 2-minute restart", () => {
      it("Away goes on, and the house is empty since the same instant", () => {
        const dead = { state: "unavailable", last: "home" };
        const lost = `${DAY_1}03:00`;
        const states = run("away", { ...HOME, since: ms("2026-11-15T06:00") }, [
          { at: "2026-11-15T06:48", igor: { state: "home" }, yulia: AWAY },
          { at: "2026-11-15T06:50", igor: dead, yulia: AWAY },
          { at: "2026-11-15T07:00", igor: dead, yulia: AWAY },
          { at: "2026-11-15T07:30", igor: dead, yulia: AWAY },
          { at: `${DAY_1}02:59`, igor: dead, yulia: AWAY },
          { at: lost, lost },
          { at: `${DAY_1}03:01`, lost },
          { at: `${DAY_1}03:02`, igor: dead, yulia: { state: "unavailable", last: "not_home" } },
          { at: `${DAY_1}03:03`, igor: dead, yulia: AWAY },
          { at: `${DAY_1}03:20`, igor: dead, yulia: AWAY },
        ]);
        expect(states.slice(3).map(({ mode, emptySince }) => [mode, emptySince])).toEqual(
          states.slice(3).map(() => ["away", ms("2026-11-15T07:00")]),
        );
      });
    });
  });

  describe("houseStep (saved memo)", () => {
    const noon = wall("2026-11-16T12:00");
    const trackers = new Map([[YULIA, { home: true, silentSince: noon.epochMilliseconds }]]);
    const memo = makePresenceMemo({ far: [IGOR], trackers });
    const state = { ...HOME, emptySince: noon.epochMilliseconds, presence: memo };

    describe("With only a tracker's last place changed", () => {
      it("gives a new state, so that it is saved", () => {
        const next = { ...memo, far: [] };
        const result = step(state, EMPTY, noon, SETTINGS, next).state;
        expect(result).not.toBe(state);
        expect(result.presence?.far).toEqual([]);
      });
    });

    describe("With only the time a tracker is silent since, or its last value, changed", () => {
      it("gives a new state, so that it is saved", () => {
        const at = noon.epochMilliseconds;
        for (const entry of [
          { home: true, silentSince: at + MINUTE_MS },
          { home: true, silentSince: undefined },
          { home: false, silentSince: at },
        ]) {
          const next = { ...memo, trackers: new Map([[YULIA, entry]]) };
          const result = step(state, EMPTY, noon, SETTINGS, next).state;
          expect(result.presence?.trackers.get(YULIA)).toEqual(entry);
        }
      });
    });

    describe("With an equal memo", () => {
      it("returns the same state object", () => {
        const equal = { ...memo, far: [IGOR], trackers: new Map(trackers) };
        expect(step(state, EMPTY, noon, SETTINGS, equal).state).toBe(state);
      });
    });
  });

  describe("vacationSpans", () => {
    const now = ms("2026-11-16T12:00");
    const nextWeek = { from: ms("2026-11-23T14:00"), until: ms("2026-11-27T18:00") };
    const thisWeek = { from: ms("2026-11-16T09:00"), until: ms("2026-11-18T18:00") };

    describe("With a planned range saved for next week", () => {
      it("returns the range", () => {
        expect(vacationSpans({ ...HOME, planned: nextWeek }, now)).toEqual([nextWeek]);
      });
    });

    describe("With a planned range for next week and vacation after_away since 15:12 today", () => {
      it("returns both spans", () => {
        const since = ms("2026-11-16T15:12");
        const state = makeHouseState({
          mode: "vacation",
          since,
          reason: "after_away",
          planned: nextWeek,
        });
        expect(vacationSpans(state, ms("2026-11-16T16:00"))).toEqual([
          nextWeek,
          { from: since, until: undefined },
        ]);
      });
    });

    describe("With the range ended 1 min ago", () => {
      it("returns the range", () => {
        const state = { ...HOME, planned: thisWeek };
        expect(vacationSpans(state, thisWeek.until + MINUTE_MS)).toEqual([thisWeek]);
      });
    });

    describe("With the range ended 3 min ago", () => {
      it("returns no span", () => {
        const state = { ...HOME, planned: thisWeek };
        expect(vacationSpans(state, thisWeek.until + 3 * MINUTE_MS)).toEqual([]);
      });
    });

    describe("With the house home by keep_home inside the range", () => {
      it("returns no span", () => {
        const state = { ...HOME, reason: "keep_home", planned: thisWeek } as const;
        expect(vacationSpans(state, now)).toEqual([]);
      });
    });

    describe("With home forced inside the range", () => {
      it("returns no span", () => {
        const state = makeHouseState({
          mode: "home",
          since: now - HOUR_MS,
          reason: "forced",
          forced: { mode: "home", at: now - HOUR_MS, rule: "change", occupied: false },
          planned: thisWeek,
        });
        expect(vacationSpans(state, now)).toEqual([]);
      });
    });

    describe("With the house home by keep_home before the range's from", () => {
      it("returns no span", () => {
        const state = { ...HOME, reason: "keep_home", planned: nextWeek } as const;
        expect(vacationSpans(state, now)).toEqual([]);
      });
    });

    const KEPT_HOME = makeHouseState({
      mode: "home",
      since: ms("2026-11-16T08:00"),
      reason: "keep_home",
      planned: thisWeek,
      presence: memoOf(KEEP_HOME),
    });
    const at1500 = step(KEPT_HOME, EMPTY, wall("2026-11-16T15:00")).state;
    const spansAt1500 = vacationSpans(at1500, ms("2026-11-16T15:00"));

    describe("With keep-home turned off inside the range at 15:00", () => {
      it("returns the range with its saved from", () => {
        expect(spansAt1500).toEqual([thisWeek]);
      });
    });

    describe("At 15:05, the same", () => {
      it("returns the same span as at 15:00", () => {
        const at1505 = step(at1500, EMPTY, wall("2026-11-16T15:05")).state;
        expect(vacationSpans(at1505, ms("2026-11-16T15:05"))).toEqual(spansAt1500);
      });
    });

    describe("With vacation after_away since 15:12", () => {
      it("returns from 15:12, open", () => {
        const since = ms("2026-11-16T15:12");
        const state = makeHouseState({ mode: "vacation", since, reason: "after_away" });
        expect(vacationSpans(state, ms("2026-11-16T16:00"))).toEqual([
          { from: since, until: undefined },
        ]);
      });
    });

    describe("With vacation by reason forced since 09:00 and no force left (rule 4)", () => {
      it("returns from 09:00, open", () => {
        const since = ms("2026-11-16T09:00");
        const state = makeHouseState({ mode: "vacation", since, reason: "forced" });
        expect(vacationSpans(state, now)).toEqual([{ from: since, until: undefined }]);
      });
    });

    describe("In home or away with no planned range", () => {
      it("returns no span", () => {
        const away = makeHouseState({ mode: "away", since: now - HOUR_MS, reason: "presence" });
        expect([vacationSpans(HOME, now), vacationSpans(away, now)]).toEqual([[], []]);
      });
    });
  });
});

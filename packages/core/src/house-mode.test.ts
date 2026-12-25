import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import {
  BUILDER_CALENDAR,
  makeCalendarMemo,
  makeConfig,
  makeHouseState,
  makePresenceInput,
  makePresenceMemo,
  makeTrackerReading,
  makeVerdict,
  makeWorld,
  points,
} from "../test/builders.ts";
import {
  houseForced,
  housePlanned,
  houseStep as houseStepOf012,
  vacationSpans as vacationSpansOf012,
} from "../test/fixtures/house-mode-0-12.ts";
import type { HouseState as HouseStateOf012 } from "../test/fixtures/house-mode-0-12.ts";
import { clampThermostatState } from "./adopt.ts";
import type { Effect } from "./control/world.ts";
import {
  awayEndsAt,
  houseStep,
  pausedUntil,
  rangeRuns,
  vacationSpans,
  warmEndsAt,
} from "./house-mode.ts";
import type { HouseChoice, HouseState, PlannedVacation } from "./house-mode.ts";
import { DEFAULT_HOUSE_MODES, HOUSE_MODES, VACATION_ENDS } from "./model.ts";
import type { ForcedUntil, HouseModeSettings, VacationEnd } from "./model.ts";
import { presenceStep } from "./presence.ts";
import type { PresenceInput, PresenceMemo, PresenceVerdict, TrackerReading } from "./presence.ts";
import type { ResolvedWeek } from "./schedule.ts";
import {
  EMPTY_THERMOSTAT_STATE,
  houseModeCommand,
  ignoreEventCommand,
  thermostatStateFromRaw,
  thermostatStateToRaw,
  vacationCommand,
} from "./thermostat.ts";
import { calendarStep } from "./vacation-calendar.ts";
import type { CalendarEvent, CalendarReading } from "./vacation-calendar.ts";
import { vacationWeek } from "./vacation.ts";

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

/**
 * Two trackers, the default Away delay (30 min) and Vacation after 24 h. A range by hand ends on its
 * `date`, unless a test says otherwise.
 */
const SETTINGS: HouseModeSettings = {
  ...DEFAULT_HOUSE_MODES,
  presence: { ...DEFAULT_HOUSE_MODES.presence, trackers: [IGOR, YULIA], keepHome: [KEEP] },
  vacation: { ...DEFAULT_HOUSE_MODES.vacation, end: "date" },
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
  return houseStep(state, verdict, memo, undefined, settings, now);
}

/** Home by presence since a day before 12:00 on Monday 2026-11-16. */
const HOME = makeHouseState({ mode: "home", since: ms("2026-11-15T12:00"), reason: "presence" });

const NEAR = "ha:zone.near_home";
const START = "2026-12-24T07:00";

/** What Home Assistant shows of the two trackers and the guest switch, and what the link makes of it. */
type LinkChange = Readonly<{
  igor?: string | undefined;
  yulia?: string | undefined;
  guests?: boolean | undefined;
  /** `starting`: Heatmaster was started again, and its link has not loaded yet. */
  link?: "up" | "lost" | "starting" | undefined;
  /** With `starting`: Home Assistant was started again too. */
  haToo?: boolean | undefined;
}>;

/**
 * The Home Assistant link as the server's: a tracker's last reporting state is kept while it is
 * silent, `lastAt` moves with its home value, also in the history read after a loss, and while the
 * link is not up the readings are the last ones. After a start of Heatmaster `lastAt` is Home
 * Assistant's `last_changed`: the last move between any two places, or the start of Home Assistant.
 * Igor starts at home and Yulia away.
 */
function makeLink() {
  const live = new Map<string, TrackerReading>([
    [IGOR, makeTrackerReading("home", ms("2026-12-23T12:00"))],
    [YULIA, makeTrackerReading("not_home", ms("2026-12-23T12:00"))],
    [KEEP, makeTrackerReading("off", ms("2026-12-23T12:00"))],
  ]);
  const changedAt = new Map<string, number>();
  let shown: ReadonlyMap<string, TrackerReading> = new Map(live);
  let link: "up" | "lost" | "starting" = "up";
  let lostAt: number | undefined;
  const show = (ref: string, state: string | undefined, nowMs: number): void => {
    const before = live.get(ref);
    if (state === undefined || before === undefined) return;
    if (state === "unavailable") {
      live.set(ref, { ...before, state });
      return;
    }
    if (state !== before.state) changedAt.set(ref, nowMs);
    const moved = (state === "home") !== (before.lastState === "home");
    live.set(ref, { state, lastState: state, lastAt: moved ? nowMs : before.lastAt });
  };
  return {
    change(change: LinkChange, nowMs: number): void {
      show(IGOR, change.igor, nowMs);
      show(YULIA, change.yulia, nowMs);
      if (change.guests !== undefined) show(KEEP, change.guests ? "on" : "off", nowMs);
      if (change.link === "lost" && link === "up") lostAt = nowMs;
      if (change.link === "starting") {
        lostAt = undefined;
        for (const [ref, reading] of live) {
          if (change.haToo === true) changedAt.set(ref, nowMs);
          live.set(ref, { ...reading, lastAt: changedAt.get(ref) ?? reading.lastAt });
        }
      }
      link = change.link ?? link;
      if (link === "up") lostAt = undefined;
    },
    input(): PresenceInput {
      if (link === "up") shown = new Map(live);
      return makePresenceInput({
        up: link === "up",
        lostAt,
        readings: link === "starting" ? new Map() : shown,
        zoneNames: new Map([
          ["ha:zone.home", "Home"],
          [NEAR, "Near Home"],
        ]),
      });
    },
  };
}

/** The house a command saves over `house`; `house` itself when it has no effect. */
function commanded(
  settings: HouseModeSettings,
  house: HouseState,
  presence: PresenceInput,
  now: Temporal.ZonedDateTime,
  command: (world: ReturnType<typeof makeWorld>) => readonly Effect[],
): HouseState {
  const base = makeConfig();
  const config = { ...base, settings: { ...base.settings, houseModes: settings } };
  const thermostats = { ...EMPTY_THERMOSTAT_STATE, house };
  const [effect] = command(makeWorld({ config, presence, now, thermostats }));
  if (effect === undefined) return house;
  if (effect.kind !== "saveThermostats") throw new Error("expected saveThermostats");
  return effect.state.house;
}

/** The house as `state.json` gives it back, with `calendar` in place of its calendar part if given. */
function restarted(house: HouseState, calendar?: unknown): HouseState {
  const raw = thermostatStateToRaw({ ...EMPTY_THERMOSTAT_STATE, house });
  const file = JSON.parse(JSON.stringify(raw)) as { house: object };
  if (calendar !== undefined) file.house = { ...file.house, calendar };
  const read = thermostatStateFromRaw(file);
  if (read === undefined) throw new Error("the state is unreadable");
  return read.house;
}

type HouseholdOptions = Readonly<{
  presence?: Partial<HouseModeSettings["presence"]>;
  away?: Partial<HouseModeSettings["away"]>;
  vacation?: Partial<HouseModeSettings["vacation"]>;
  forcedUntil?: HouseModeSettings["forcedUntil"];
}>;

/** How often the server reads the calendar. */
const CALENDAR_EVERY_MS = 30 * MINUTE_MS;

/** An event in December, its times `DDTHH:MM`. */
function december(from: string, until: string, title = "Vacation"): CalendarEvent {
  return { title, from: ms(`2026-12-${from}`), until: ms(`2026-12-${until}`) };
}

/**
 * A house that runs the steps of the core every minute from Thursday 2026-12-24 07:00, over what
 * the step before saved. Times are `DDTHH:MM` in December. Igor is home at the start, Yulia is not.
 * The Away delay is 30 minutes and Vacation follows after 24 hours, unless the options say
 * otherwise; one near-home zone is set, and trackers in it show `Near Home`. The calendar is read
 * when it changes, and every 30 minutes, once it holds something and the setting names it.
 */
function household(options: HouseholdOptions = {}) {
  const settings: HouseModeSettings = {
    presence: { ...SETTINGS.presence, nearZones: [NEAR], ...options.presence },
    away: { ...SETTINGS.away, ...options.away },
    vacation: { ...SETTINGS.vacation, ...options.vacation },
    forcedUntil: options.forcedUntil ?? "change",
  };
  const link = makeLink();
  const modes: string[] = [];
  const notices: string[] = [];
  let state: HouseState = { ...HOME, since: ms("2026-12-23T12:00") };
  let now = wall(START);
  let shown: readonly CalendarEvent[] | undefined;
  let reading: CalendarReading | undefined;
  const readCalendar = (): void => {
    reading =
      shown === undefined
        ? { ref: BUILDER_CALENDAR, state: "unavailable", readAt: undefined, events: [] }
        : {
            ref: BUILDER_CALENDAR,
            state: "available",
            readAt: now.epochMilliseconds,
            events: shown,
          };
  };
  const stamp = (): string =>
    `${String(now.day)}T${now.toPlainTime().toString({ smallestUnit: "minute" })}`;
  const tick = (): void => {
    const input = link.input();
    const nowMs = now.epochMilliseconds;
    const { verdict, memo } = presenceStep(settings.presence, input, state.presence, nowMs);
    if (reading?.readAt !== undefined && nowMs - reading.readAt >= CALENDAR_EVERY_MS) {
      readCalendar();
    }
    const { calendar: saved, planned } = state;
    const calendar = calendarStep(saved, reading, settings.vacation, planned, now);
    const result = houseStep(state, verdict, memo, calendar, settings, now);
    if (result.state.mode !== state.mode || result.state.reason !== state.reason) {
      modes.push(`${stamp()} ${result.state.mode} ${result.state.reason}`);
    }
    if (result.notice !== undefined) notices.push(`${stamp()} ${result.notice}`);
    state = result.state;
  };
  /** Ticks every minute up to a time, and at it unless `last` is false. */
  const pass = (text: string, last = true): void => {
    const until = wall(`2026-12-${text}`);
    if (Temporal.ZonedDateTime.compare(until, now) < 0) throw new Error(`${text} is over`);
    for (;;) {
      const left = until.epochMilliseconds - now.epochMilliseconds;
      if (left <= 0) break;
      now = now.add({ minutes: 1 });
      if (left > MINUTE_MS || last) tick();
    }
  };
  /** Heatmaster starts; its link is up a minute later, and nothing is read of the calendar yet. */
  const start = (haToo: boolean): void => {
    reading = undefined;
    link.change({ link: "starting", haToo }, now.epochMilliseconds);
    tick();
    link.change({ link: "up" }, now.epochMilliseconds);
  };
  tick();
  const house = {
    settings,
    /** The mode's changes, `DDTHH:MM <mode> <reason>`. */
    modes: modes as readonly string[],
    notices: notices as readonly string[],
    state: (): HouseState => state,
    now: () => now,
    /** Passes to a time, where Home Assistant or the link changes in the tick. */
    at(text: string, change: LinkChange = {}): HouseState {
      pass(text, false);
      link.change(change, now.epochMilliseconds);
      tick();
      return state;
    },
    /** Passes to a time, where a mode is chosen by hand, with or without its own rule. */
    choose(text: string, choice: HouseChoice, until?: ForcedUntil): HouseState {
      pass(text, false);
      state = commanded(settings, state, link.input(), now, (w) =>
        houseModeCommand(w, choice, until),
      );
      tick();
      return state;
    },
    /** Passes to a time, where a range is saved by hand or, with none, cleared. */
    plan(text: string, from?: string, until = ""): HouseState {
      pass(text, false);
      const range: PlannedVacation | undefined =
        from === undefined
          ? undefined
          : { from: ms(`2026-12-${from}`), until: ms(`2026-12-${until}`) };
      state = commanded(settings, state, link.input(), now, (w) => vacationCommand(w, range));
      tick();
      return state;
    },
    /** Passes to a time, where the calendar holds these events and is read; undefined: it is unavailable. */
    calendar(text: string, events: readonly CalendarEvent[] | undefined): HouseState {
      pass(text, false);
      shown = events;
      readCalendar();
      tick();
      return state;
    },
    /** Passes to a time, where the event taken is ignored by a person. */
    ignore(text: string): HouseState {
      pass(text, false);
      const event = state.calendar?.event;
      if (event === undefined) throw new Error("no event to ignore");
      state = commanded(settings, state, link.input(), now, (w) => ignoreEventCommand(w, event));
      tick();
      return state;
    },
    /**
     * Passes to a time, where Heatmaster is started again, with `haToo` Home Assistant as well; the
     * link is up a minute later, and nothing is read of the calendar yet. `calendar`: what
     * `state.json` holds then in place of its calendar part.
     */
    restart(text: string, haToo = false, calendar?: unknown): HouseState {
      pass(text, false);
      state = restarted(state, calendar);
      start(haToo);
      return state;
    },
    /** Passes to `from`, where Heatmaster stops, with what changes meanwhile; it starts at `until`. */
    stopped(from: string, until: string, meanwhile: LinkChange = {}): HouseState {
      pass(from);
      state = restarted(state);
      link.change(meanwhile, now.epochMilliseconds + MINUTE_MS);
      now = wall(`2026-12-${until}`);
      start(false);
      return state;
    },
  };
  return house;
}

/** The spans of a household now, and what they make of a normal week. */
const DAY = "00:00/18 07:00/21 22:00/18";
const NORMAL_WEEK: ResolvedWeek = {
  mon: points(DAY),
  tue: points(DAY),
  wed: points(DAY),
  thu: points(DAY),
  fri: points(DAY),
  sat: points(DAY),
  sun: points(DAY),
};
function weekNow(house: ReturnType<typeof household>): ResolvedWeek {
  const spans = vacationSpans(house.state(), house.settings, house.now().epochMilliseconds);
  return vacationWeek(NORMAL_WEEK, spans, 7, house.now());
}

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

    describe("At 22:00", () => {
      it("is away", () => {
        expect(step(at1810, EMPTY, wall("2026-11-16T21:59")).state.mode).toBe("home");
        expect(step(at1810, EMPTY, wall("2026-11-16T22:00")).state.mode).toBe("away");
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
      it("is away at 22:00", () => {
        expect(step(at1805, EMPTY, wall("2026-11-16T21:59")).state.mode).toBe("home");
        expect(step(at1805, EMPTY, wall("2026-11-16T22:00")).state.mode).toBe("away");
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
        state = houseStep(state, verdict, memo, undefined, { ...SETTINGS, presence }, now).state;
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

  describe("houseStep (force)", () => {
    describe("With a tracker that came home during a lost link and is silent after it", () => {
      it("ends a Vacation forced until presence changes", () => {
        const house = household({ presence: { unreporting: "home" } });
        house.at("24T08:00", { igor: "not_home" });
        house.choose("24T08:10", "vacation");
        house.at("24T12:00", { link: "lost" });
        house.at("24T12:15", { igor: "home" });
        house.at("24T12:16", { igor: "unavailable" });
        expect(house.at("24T12:19")).toMatchObject({ mode: "vacation", reason: "forced" });
        const back = house.at("24T12:20", { link: "up" });
        expect([back.mode, back.reason, back.forced]).toEqual(["home", "presence", undefined]);
      });
      it("ends it also when the first verdict comes after its 10 minutes", () => {
        const now = wall("2026-12-24T12:00");
        const at = now.epochMilliseconds - HOUR_MS;
        const forced = { mode: "vacation", at, rule: "change", occupied: false } as const;
        const state = makeHouseState({ mode: "vacation", since: at, reason: "forced", forced });
        const verdict = makeVerdict({
          home: [IGOR],
          homeReported: false,
          trackers: [{ ref: IGOR, status: "not_reporting", countsHome: true }],
        });
        const memoWith = (home: boolean): PresenceMemo =>
          makePresenceMemo({
            occupied: true,
            trackers: new Map([[IGOR, { home, silentSince: at }]]),
          });
        expect(step(state, verdict, now, SETTINGS, memoWith(true)).state.forced).toBeUndefined();
        expect(step(state, verdict, now, SETTINGS, memoWith(false)).state.forced).toEqual(forced);
      });
    });

    describe("With silent trackers that count as home by the setting only", () => {
      it("keeps it", () => {
        const house = household({ presence: { unreporting: "home" } });
        house.at("24T08:00", { igor: "not_home" });
        house.choose("24T08:10", "vacation");
        house.at("24T09:00", { igor: "unavailable", yulia: "unavailable" });
        const later = house.at("24T12:00");
        expect(later.presence?.occupied).toBe(true);
        expect([later.mode, later.forced?.mode]).toEqual(["vacation", "vacation"]);
      });
    });
  });

  describe("houseStep (end delay)", () => {
    const QUARTER = { away: { endDelayMs: 15 * MINUTE_MS } };
    const AWAY = "24T08:30 away presence";
    /** A house that is Away since 08:30, empty since 08:00. */
    const away = (options: HouseholdOptions = QUARTER) => {
      const house = household(options);
      house.at("24T08:00", { igor: "not_home" });
      return house;
    };

    describe("With no delay and an arrival", () => {
      it("Home at once", () => {
        const house = away({});
        house.at("24T10:00", { igor: "home" });
        expect(house.modes).toEqual([AWAY, "24T10:00 home presence"]);
      });
    });

    describe("With 15 minutes and an arrival", () => {
      const house = away();
      house.at("24T10:00", { igor: "home" });
      const waiting = house.at("24T10:14");
      house.at("24T12:00");
      it("stays Away, and is Home 15 minutes after the arrival", () => {
        expect(house.modes).toEqual([AWAY, "24T10:15 home presence"]);
        expect(house.state()).toMatchObject({ arrivedAt: undefined, emptySince: undefined });
      });
      it("keeps the instant Away began", () => {
        expect(waiting).toMatchObject({
          since: ms("2026-12-24T08:30"),
          arrivedAt: ms("2026-12-24T10:00"),
        });
      });
    });

    describe("With the house empty again after 10 minutes", () => {
      it('stays Away, and "empty since" is the old one', () => {
        const house = away();
        house.at("24T10:00", { igor: "home" });
        house.at("24T10:10", { igor: "not_home" });
        const later = house.at("24T11:00");
        expect(house.modes).toEqual([AWAY]);
        expect(later).toMatchObject({
          since: ms("2026-12-24T08:30"),
          emptySince: ms("2026-12-24T08:00"),
          arrivedAt: undefined,
        });
      });
    });

    describe("With a keep-home entity turned on, a mode chosen by hand, or a lost link", () => {
      it("Home at once, or the chosen mode", () => {
        const waiting = () => {
          const house = away();
          house.at("24T10:00", { igor: "home" });
          house.at("24T10:04");
          return house;
        };
        const kept = waiting();
        kept.at("24T10:05", { guests: true });
        const chosen = waiting();
        chosen.choose("24T10:05", "vacation");
        const lost = waiting();
        lost.at("24T10:05", { link: "lost" });
        expect([kept, chosen, lost].map((house) => house.modes.slice(1))).toEqual([
          ["24T10:05 home keep_home"],
          ["24T10:05 vacation forced"],
          ["24T10:05 home presence"],
        ]);
        for (const house of [kept, chosen, lost]) {
          expect(house.state()).toMatchObject({ arrivedAt: undefined, emptySince: undefined });
        }
      });
    });

    describe("With an arrival that waits while the absence grows past the after-Away limit", () => {
      it("does not turn into Vacation", () => {
        const house = away({ ...QUARTER, vacation: { afterAwayMs: 2 * HOUR_MS } });
        house.at("24T10:20", { igor: "home" });
        house.at("24T12:00");
        expect(house.modes).toEqual([AWAY, "24T10:35 home presence"]);
      });
    });

    describe("With a silent tracker that comes to count as home", () => {
      it("Home at once", () => {
        const house = away({ ...QUARTER, presence: { unreporting: "home" } });
        house.at("24T09:00", { yulia: "unavailable" });
        house.at("24T10:00");
        expect(house.modes).toEqual([AWAY, "24T09:10 home presence"]);
      });
    });

    describe("With an arrival that waits when an `either` range starts", () => {
      it("Vacation, and the range is kept", () => {
        const house = away({ ...QUARTER, vacation: { end: "either" } });
        house.plan("24T09:00", "24T10:05", "26T18:00");
        house.at("24T10:00", { igor: "home" });
        const later = house.at("24T11:00");
        expect(house.modes).toEqual([AWAY, "24T10:05 vacation planned"]);
        expect(later).toMatchObject({
          planned: { from: ms("2026-12-24T10:05"), until: ms("2026-12-26T18:00") },
          arrivedAt: undefined,
          emptySince: undefined,
        });
      });
    });

    describe("With a Vacation after Away, or an Away forced by hand", () => {
      it("Home at once: only an Away by presence waits", () => {
        const after = away({ ...QUARTER, vacation: { afterAwayMs: HOUR_MS } });
        after.at("24T10:00", { igor: "home" });
        const forced = away();
        forced.choose("24T08:10", "away");
        forced.at("24T10:00", { igor: "home" });
        expect([after.modes.at(-1), forced.modes.at(-1)]).toEqual([
          "24T10:00 home presence",
          "24T10:00 home presence",
        ]);
      });
    });
  });

  describe("houseStep (near-home entry)", () => {
    const AWAY = "24T08:30 away presence";
    /** A house empty since 08:00, both trackers far, that somebody comes near to at 10:00. */
    const entered = (options: HouseholdOptions = {}) => {
      const house = household(options);
      house.at("24T08:00", { igor: "not_home" });
      house.at("24T10:00", { igor: "Near Home" });
      return house;
    };

    describe("With Away, also with an end delay set", () => {
      it("Home at once", () => {
        for (const endDelayMs of [0, 15 * MINUTE_MS]) {
          const house = entered({ away: { endDelayMs } });
          expect(house.modes).toEqual([AWAY, "24T10:00 home near_home"]);
        }
      });
    });

    describe("With nobody home one Away delay after the entry", () => {
      const house = household({
        away: {
          quietHours: {
            from: Temporal.PlainTime.from("22:00"),
            to: Temporal.PlainTime.from("06:00"),
          },
        },
      });
      house.at("24T20:00", { igor: "not_home" });
      house.at("24T23:00", { igor: "Near Home" });
      const later = house.at("25T01:00");
      it("Away again, also inside the quiet hours", () => {
        expect(house.modes).toEqual([
          "24T20:30 away presence",
          "24T23:00 home near_home",
          "24T23:30 away presence",
        ]);
        expect(later.paused).toBeUndefined();
      });
      it('"empty since" is what it was before the entry', () => {
        expect(later.emptySince).toBe(ms("2026-12-24T20:00"));
      });
    });

    describe("With an Away delay of 0", () => {
      it("pauses for 10 minutes", () => {
        const house = entered({ away: { delayMs: 0 } });
        house.at("24T11:00");
        expect(house.modes).toEqual([
          "24T08:00 away presence",
          "24T10:00 home near_home",
          "24T10:10 away presence",
        ]);
      });
    });

    describe("With somebody home during the pause", () => {
      it("Home, and no Away after the pause, also with an end delay set", () => {
        for (const endDelayMs of [0, 15 * MINUTE_MS]) {
          const house = entered({ away: { endDelayMs } });
          house.at("24T10:10", { igor: "home" });
          const later = house.at("24T12:00");
          expect(house.modes).toEqual([AWAY, "24T10:00 home near_home", "24T10:10 home presence"]);
          expect(later).toMatchObject({ paused: undefined, arrivedAt: undefined });
        }
      });
    });

    describe("With a keep-home entity turned on during the pause", () => {
      it("Home, and the pause is over", () => {
        const house = entered();
        expect(house.at("24T10:10", { guests: true }).paused).toBeUndefined();
        expect(house.modes.at(-1)).toBe("24T10:10 home keep_home");
      });
    });

    describe("With the link lost, or no tracker reporting, for longer than 10 minutes during the pause", () => {
      const lost = { link: "lost" } as const;
      const silent = { igor: "unavailable", yulia: "unavailable" };
      it("the pause goes on to its own end, then the mode is what the verdict gives", () => {
        for (const [change, reason] of [
          [lost, "link_lost"],
          [silent, "no_report"],
        ] as const) {
          const house = entered();
          house.at("24T10:05", change);
          house.at("24T11:00");
          expect(house.modes).toEqual([AWAY, "24T10:00 home near_home", `24T10:30 home ${reason}`]);
          expect(house.state().paused).toBeUndefined();
        }
      });
      it("a force until presence changes is back after the pause", () => {
        const house = household();
        house.at("24T08:00", { igor: "not_home" });
        house.choose("24T08:10", "away");
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T10:05", lost);
        house.at("24T11:00");
        expect(house.modes.slice(1)).toEqual(["24T10:00 home near_home", "24T10:30 away forced"]);
      });
      it("Away again when the link is back before its end, also inside the quiet hours", () => {
        const house = household({ away: { ...QUIET_NIGHT.away, notify: true } });
        house.at("24T20:00", { igor: "not_home" });
        house.at("24T23:00", { igor: "Near Home" });
        house.at("24T23:05", lost);
        house.at("24T23:20", { link: "up" });
        house.at("25T01:00");
        expect(house.modes.slice(1)).toEqual(["24T23:00 home near_home", "24T23:30 away presence"]);
        expect(house.notices).toEqual(["24T20:30 notify"]);
      });
      it("dismisses the notice at its end when the link is still lost", () => {
        const house = entered({ away: { notify: true } });
        house.at("24T10:05", lost);
        house.at("24T11:00");
        expect(house.notices).toEqual(["24T08:30 notify", "24T10:30 dismiss"]);
      });
      it("drops an `arrival` range past its end date, and the pause goes on", () => {
        const house = household({ vacation: { end: "arrival" } });
        house.plan("24T07:10", "24T09:00", "24T09:30");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T10:05", lost);
        expect(house.at("24T10:15").planned).toBeUndefined();
        house.at("24T11:00");
        expect(house.modes.slice(2)).toEqual([
          "24T10:00 home near_home",
          "24T10:30 home link_lost",
        ]);
      });
    });

    describe("With a silent tracker that comes to count as home during the pause", () => {
      it("the pause goes on, then Vacation again", () => {
        const house = household({
          presence: { unreporting: "home" },
          vacation: { end: "either" },
        });
        house.plan("24T07:10", "24T09:00", "26T18:00");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T09:55", { yulia: "unavailable" });
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T11:00");
        expect(house.modes.slice(2)).toEqual([
          "24T10:00 home near_home",
          "24T10:30 vacation planned",
        ]);
      });
    });

    describe("With Away notices on", () => {
      it("neither dismisses the notice nor sends a second one", () => {
        const house = entered({ away: { notify: true } });
        house.at("24T12:00");
        expect(house.modes.at(-1)).toBe("24T10:30 away presence");
        expect(house.notices).toEqual(["24T08:30 notify"]);
        expect(house.state().notifiedAt).toBe(ms("2026-12-24T08:30"));
      });
      it("dismisses it when somebody comes home during the pause", () => {
        const house = entered({ away: { notify: true } });
        house.at("24T10:10", { igor: "home" });
        expect(house.notices).toEqual(["24T08:30 notify", "24T10:10 dismiss"]);
      });
      it("sends no second one when a choice by hand ends the pause", () => {
        const house = entered({ away: { notify: true } });
        house.plan("24T10:10", "28T09:00", "30T18:00");
        house.at("24T12:00");
        expect(house.modes.at(-1)).toBe("24T10:10 away presence");
        expect(house.notices).toEqual(["24T08:30 notify"]);
      });
    });

    describe("With the reason read during the pause", () => {
      it("says near_home", () => {
        const house = entered();
        expect(house.at("24T10:29")).toMatchObject({
          mode: "home",
          reason: "near_home",
          since: ms("2026-12-24T10:00"),
          paused: { at: ms("2026-12-24T10:00"), mode: "away", reason: "presence" },
        });
      });
    });

    describe("With a second person's entry while an arrival waits for the end delay", () => {
      it("Home at once", () => {
        const house = household({ away: { endDelayMs: 15 * MINUTE_MS } });
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T10:00", { igor: "home" });
        house.at("24T10:05", { yulia: "Near Home" });
        expect(house.modes).toEqual([AWAY, "24T10:05 home presence"]);
      });
    });

    describe("With a range by hand and `date` that starts during the pause", () => {
      it("Vacation at its start", () => {
        const house = household();
        house.plan("24T07:10", "24T10:10", "26T18:00");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T11:00");
        expect(house.modes).toEqual([AWAY, "24T10:00 home near_home", "24T10:10 vacation planned"]);
      });
    });

    describe("With a mode or a range set by hand during the pause", () => {
      it("ends the pause", () => {
        const mode = entered();
        mode.choose("24T10:10", "vacation");
        const range = entered({ vacation: { end: "either" } });
        range.plan("24T10:10", "24T10:00", "26T18:00");
        const later = entered();
        later.plan("24T10:10", "28T09:00", "30T18:00");
        expect([mode, range, later].map((house) => house.modes.at(-1))).toEqual([
          "24T10:10 vacation forced",
          "24T10:10 vacation planned",
          "24T10:10 away presence",
        ]);
        for (const house of [mode, range, later]) expect(house.state().paused).toBeUndefined();
      });
    });

    describe("With a second entry during the pause", () => {
      it("starts the pause again", () => {
        const house = entered();
        house.at("24T10:10", { igor: "not_home" });
        house.at("24T10:20", { igor: "Near Home" });
        house.at("24T12:00");
        expect(house.modes).toEqual([AWAY, "24T10:00 home near_home", "24T10:50 away presence"]);
      });
    });

    describe("With an after-Away Vacation and nobody home after the pause", () => {
      it("Vacation again", () => {
        const house = entered({ vacation: { afterAwayMs: HOUR_MS } });
        house.at("24T12:00");
        expect(house.modes.slice(1)).toEqual([
          "24T09:30 vacation after_away",
          "24T10:00 home near_home",
          "24T10:30 vacation after_away",
        ]);
      });
    });

    describe("With Away forced until presence changes, made in an empty house", () => {
      it("pauses it, and it is back after the pause", () => {
        const house = household();
        house.at("24T08:00", { igor: "not_home" });
        house.choose("24T08:10", "away");
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T12:00");
        expect(house.modes).toEqual([
          "24T08:10 away forced",
          "24T10:00 home near_home",
          "24T10:30 away forced",
        ]);
        expect(house.state().forced).toMatchObject({ mode: "away", occupied: false });
      });
    });

    describe("With Away or Vacation forced until cleared", () => {
      it("leaves the mode", () => {
        for (const mode of ["away", "vacation"] as const) {
          const house = household({ forcedUntil: "cleared" });
          house.at("24T08:00", { igor: "not_home" });
          house.choose("24T08:10", mode);
          house.at("24T10:00", { igor: "Near Home" });
          house.at("24T11:00");
          expect(house.modes).toEqual([`24T08:10 ${mode} forced`]);
        }
      });
    });

    describe("With a range by hand and `date`", () => {
      it("stays Vacation", () => {
        const house = household();
        house.plan("24T07:10", "24T09:00", "26T18:00");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T11:00");
        expect(house.modes).toEqual([AWAY, "24T09:00 vacation planned"]);
      });
    });

    describe("With a range by hand and `date`, and a mode forced until presence changes, made in an empty house", () => {
      const forcedModes = ["away", "vacation"] as const;
      it("leaves the mode, and the valves at the Vacation temperature", () => {
        for (const mode of forcedModes) {
          const house = household();
          house.plan("24T07:10", "24T09:00", "26T18:00");
          house.at("24T08:00", { igor: "not_home" });
          house.choose("24T10:00", mode);
          expect(house.at("25T10:00", { igor: "Near Home" }).paused).toBeUndefined();
          expect(weekNow(house).fri).toEqual(points("00:00/7"));
          house.at("25T11:00");
          expect(house.modes.slice(2)).toEqual([`24T10:00 ${mode} forced`]);
        }
      });
      it("ends a pause of that mode when the range starts", () => {
        for (const mode of forcedModes) {
          const house = household();
          house.plan("24T07:10", "24T10:10", "26T18:00");
          house.at("24T08:00", { igor: "not_home" });
          house.choose("24T08:10", mode);
          house.at("24T10:00", { igor: "Near Home" });
          house.at("24T11:00");
          expect(house.modes).toEqual([
            `24T08:10 ${mode} forced`,
            "24T10:00 home near_home",
            `24T10:10 ${mode} forced`,
          ]);
        }
      });
    });

    describe("With a range by hand and `either` or `arrival`", () => {
      it("Home for the pause, then Vacation again, and the range is kept", () => {
        for (const end of ["either", "arrival"] as const) {
          const house = household({ vacation: { end } });
          house.plan("24T07:10", "24T09:00", "26T18:00");
          house.at("24T08:00", { igor: "not_home" });
          house.at("24T10:00", { igor: "Near Home" });
          house.at("24T11:00");
          expect(house.modes).toEqual([
            AWAY,
            "24T09:00 vacation planned",
            "24T10:00 home near_home",
            "24T10:30 vacation planned",
          ]);
          expect(house.state().planned).toEqual({
            from: ms("2026-12-24T09:00"),
            until: ms("2026-12-26T18:00"),
          });
        }
      });
    });

    describe("With a range by hand and `either`, and a silent tracker that counts as home", () => {
      it("stays Vacation: the house is not empty", () => {
        const house = household({
          presence: { unreporting: "home" },
          vacation: { end: "either" },
        });
        house.plan("24T07:10", "24T09:00", "26T18:00");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T09:30", { yulia: "unavailable" });
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T11:00");
        expect(house.modes).toEqual([AWAY, "24T09:00 vacation planned"]);
      });
    });

    describe("With a pause ended by hand in the quiet hours, and the link just lost", () => {
      it("does not say near_home any more", () => {
        const now = wall("2026-12-24T23:10");
        const emptySince = ms("2026-12-24T20:00");
        const state = makeHouseState({ mode: "home", since: 0, reason: "near_home", emptySince });
        const held = makeVerdict({ occupied: false, reason: "held" });
        expect(step(state, held, now, QUIET_NIGHT).state).toMatchObject({
          mode: "home",
          reason: "presence",
        });
      });
    });

    describe("With Heatmaster started again during the pause", () => {
      it("the pause goes on and ends when it would have", () => {
        const house = entered();
        house.restart("24T10:10");
        house.at("24T11:00");
        expect(house.modes.slice(1)).toEqual(["24T10:00 home near_home", "24T10:30 away presence"]);
      });
    });
  });

  describe("houseStep (end of a range by hand)", () => {
    const AWAY = "24T08:30 away presence";
    const VACATION = "24T09:00 vacation planned";
    const RANGE = { from: ms("2026-12-24T09:00"), until: ms("2026-12-24T18:00") };
    /** A range from 09:00 to 18:00 on Thursday, in a house empty since 08:00. */
    const onVacation = (end: VacationEnd, options: HouseholdOptions = {}) => {
      const house = household({ ...options, vacation: { end } });
      house.plan("24T07:10", "24T09:00", "24T18:00");
      house.at("24T08:00", { igor: "not_home" });
      return house;
    };

    describe("With `date` and an arrival", () => {
      it("stays Vacation until the end date", () => {
        const house = onVacation("date");
        house.at("24T12:00", { igor: "home" });
        house.at("24T19:00");
        expect(house.modes).toEqual([AWAY, VACATION, "24T18:00 home presence"]);
      });
    });

    describe("With `either` and an arrival after an hour's absence", () => {
      it("Home, and the range is gone", () => {
        const house = onVacation("either", { away: { endDelayMs: 15 * MINUTE_MS } });
        const home = house.at("24T09:01", { igor: "home" });
        expect(house.modes).toEqual([AWAY, VACATION, "24T09:01 home presence"]);
        expect(home.planned).toBeUndefined();
        house.at("24T10:00", { igor: "not_home" });
        house.at("24T11:00");
        expect(house.modes.at(-1)).toBe("24T10:30 away presence");
      });
    });

    describe("With `either` and no arrival", () => {
      it("ends at the end date", () => {
        const house = onVacation("either");
        house.at("24T23:00");
        expect(house.modes).toEqual([
          AWAY,
          VACATION,
          "24T18:00 home presence",
          "24T22:00 away presence",
        ]);
        expect(house.state().planned).toBeUndefined();
      });
    });

    describe("With `either` and a return after 10 minutes, the Away delay being 30", () => {
      it("stays Vacation", () => {
        const house = household({ vacation: { end: "either" } });
        house.plan("24T07:10", "24T09:00", "24T18:00");
        house.at("24T09:05", { igor: "not_home" });
        house.at("24T09:15", { igor: "home" });
        house.at("24T09:20", { igor: "not_home" });
        house.at("24T12:00");
        expect(house.modes).toEqual([VACATION]);
        expect(house.state()).toMatchObject({
          planned: RANGE,
          goneSince: ms("2026-12-24T09:20"),
        });
      });
    });

    describe("With `either` and people at home when it starts", () => {
      it("stays Vacation while they are at home", () => {
        const house = household({ vacation: { end: "either" } });
        house.plan("24T07:10", "24T09:00", "24T18:00");
        house.at("24T12:00");
        expect(house.modes).toEqual([VACATION]);
        expect(house.state().planned).toEqual(RANGE);
      });
    });

    describe("With `either` or `arrival` and a silent tracker that comes to count as home", () => {
      const silentHouses = () =>
        (["either", "arrival"] as const).map((end) => {
          const house = onVacation(end, { presence: { unreporting: "home" } });
          house.at("24T10:00", { yulia: "unavailable" });
          house.at("24T11:59");
          return house;
        });
      it("stays Vacation", () => {
        for (const house of silentHouses()) {
          expect(house.state().presence?.occupied).toBe(true);
          expect(house.modes).toEqual([AWAY, VACATION]);
        }
      });
      describe("With another person's reporting tracker home after that", () => {
        it("Home, and the range is gone", () => {
          for (const house of silentHouses()) {
            expect(house.at("24T12:00", { igor: "home" }).planned).toBeUndefined();
            expect(house.modes.at(-1)).toBe("24T12:00 home presence");
          }
        });
      });
    });

    describe("With an arrival while a keep-home entity is on, and the entity off an hour later", () => {
      it("Home, and the range is gone", () => {
        for (const end of ["either", "arrival"] as const) {
          const house = onVacation(end);
          house.at("24T10:00", { guests: true });
          expect(house.at("24T11:00", { igor: "home" }).planned).toBeUndefined();
          house.at("24T12:00", { guests: false });
          house.at("24T13:00");
          expect(house.modes.slice(2)).toEqual([
            "24T10:00 home keep_home",
            "24T12:00 home presence",
          ]);
        }
      });
    });

    describe("With a restart between the start of the absence and the arrival", () => {
      it("Home, and the range is gone", () => {
        for (const end of ["either", "arrival"] as const) {
          const house = onVacation(end);
          house.restart("24T10:00");
          house.at("24T10:20", { igor: "home" });
          expect(house.modes).toEqual([AWAY, VACATION, "24T10:20 home presence"]);
          expect(house.state().planned).toBeUndefined();
        }
      });
    });

    describe("With a visit during a lost link beside a dead phone that counts as home, and the visitor back 15 minutes after leaving", () => {
      it("stays Vacation, until the visitor has been there for half an hour", () => {
        const house = onVacation("either", { presence: { unreporting: "home" } });
        house.at("24T09:30", { yulia: "unavailable" });
        house.at("24T12:00", { link: "lost" });
        house.at("24T12:30", { igor: "home" });
        house.at("24T12:40", { igor: "not_home" });
        expect(house.at("24T12:50", { link: "up" }).goneSince).toBe(ms("2026-12-24T12:40"));
        house.at("24T12:55", { igor: "home" });
        expect(house.at("24T13:24").planned).toEqual(RANGE);
        house.at("24T14:00");
        expect(house.modes).toEqual([AWAY, VACATION, "24T13:25 home presence"]);
      });
    });

    describe("With a visit during a lost link while a keep-home entity is on, the entity then off, and the visitor back 15 minutes after leaving", () => {
      it("stays Vacation, until the visitor has been there for half an hour", () => {
        const house = onVacation("either");
        house.at("24T11:00", { guests: true });
        house.at("24T12:00", { link: "lost" });
        house.at("24T12:30", { igor: "home" });
        house.at("24T12:40", { igor: "not_home" });
        house.at("24T12:45", { link: "up" });
        house.at("24T12:50", { guests: false });
        house.at("24T12:55", { igor: "home" });
        expect(house.at("24T13:24").planned).toEqual(RANGE);
        house.at("24T14:00");
        expect(house.modes.slice(2)).toEqual([
          "24T11:00 home keep_home",
          "24T12:50 vacation planned",
          "24T13:25 home presence",
        ]);
      });
    });

    describe("With `arrival` and the end date passed in an empty house", () => {
      it("stays Vacation until somebody arrives", () => {
        const house = onVacation("arrival");
        house.at("25T10:00", { igor: "home" });
        expect(house.modes).toEqual([AWAY, VACATION, "25T10:00 home presence"]);
        expect(house.state().planned).toBeUndefined();
      });
    });

    describe("With `arrival`, the end date passed, and the link lost for 5 minutes", () => {
      it("stays Vacation", () => {
        const house = onVacation("arrival");
        house.at("24T20:00", { link: "lost" });
        house.at("24T20:05", { link: "up" });
        house.at("24T21:00");
        expect(house.modes).toEqual([AWAY, VACATION]);
      });
    });

    describe("With `arrival` and the end date passed with no trackers, link_lost, no_report or people at home", () => {
      it("ends", () => {
        const untracked = household({
          presence: { trackers: [] },
          vacation: { end: "arrival" },
        });
        untracked.plan("24T07:10", "24T09:00", "24T18:00");
        untracked.at("24T18:00");
        const lost = onVacation("arrival");
        lost.at("24T20:00", { link: "lost" });
        lost.at("24T20:10");
        const silent = onVacation("arrival");
        silent.at("24T20:00", { igor: "unavailable", yulia: "unavailable" });
        silent.at("24T20:10");
        const occupied = household({ vacation: { end: "arrival" } });
        occupied.plan("24T07:10", "24T09:00", "24T18:00");
        occupied.at("24T18:00");
        const ended = [untracked, lost, silent, occupied];
        expect(ended.map((house) => house.modes.at(-1))).toEqual([
          "24T18:00 home untracked",
          "24T20:10 home link_lost",
          "24T20:10 home no_report",
          "24T18:00 home presence",
        ]);
        expect(ended.map((house) => house.state().planned)).toEqual(ended.map(() => undefined));
      });
      it("counts the Away delay from there once the trackers say that the house is empty", () => {
        const house = onVacation("arrival");
        house.at("25T20:00", { link: "lost" });
        house.at("25T20:20", { link: "up" });
        house.at("25T21:00");
        expect(house.modes.slice(2)).toEqual([
          "25T20:10 home link_lost",
          "25T20:20 home presence",
          "25T20:40 away presence",
        ]);
      });
    });

    describe("With `arrival`, people at home at the end date who leave a minute later", () => {
      it("does not start again", () => {
        const house = household({ vacation: { end: "arrival" } });
        house.plan("24T07:10", "24T09:00", "24T18:00");
        house.at("24T18:01", { igor: "not_home" });
        house.at("24T20:00");
        expect(house.modes).toEqual([VACATION, "24T18:00 home presence", "24T18:31 away presence"]);
      });
    });

    describe("With `arrival` and Home forced until cleared, past the end date in an empty house", () => {
      const homeForced = () => {
        const house = onVacation("arrival", { forcedUntil: "cleared" });
        house.choose("24T12:00", "home");
        return house;
      };
      it("stays Home", () => {
        const house = homeForced();
        const later = house.at("25T12:00");
        expect(house.modes).toEqual([AWAY, VACATION, "24T12:00 home forced"]);
        expect(later).toMatchObject({ planned: RANGE, forced: { mode: "home" } });
      });
      it("the range ends when somebody arrives, and the Home stays", () => {
        const home = homeForced().at("25T13:00", { igor: "home" });
        expect([home.planned, home.forced?.mode, home.reason]).toEqual([
          undefined,
          "home",
          "forced",
        ]);
      });
      it("cleared after that, nothing of the range comes back", () => {
        const house = homeForced();
        house.at("25T13:00", { igor: "home" });
        house.choose("25T14:00", "auto");
        house.at("25T15:00", { igor: "not_home" });
        house.at("25T16:00");
        expect(house.modes.slice(3)).toEqual(["25T14:00 home presence", "25T15:30 away presence"]);
      });
      it("cleared before anybody arrived, the range goes on, as it has not ended", () => {
        const waiting = homeForced();
        waiting.choose("25T12:00", "auto");
        waiting.at("25T13:00", { igor: "home" });
        expect(waiting.modes.slice(3)).toEqual([
          "25T12:00 vacation planned",
          "25T13:00 home presence",
        ]);
      });
    });

    describe("With `date` or `either` and Home forced until cleared", () => {
      const eachEnd = (check: (end: VacationEnd) => void): void => {
        for (const end of ["date", "either"] as const) check(end);
      };
      /** Home until cleared from noon on, over the range that ends at 18:00. */
      const forced = (end: VacationEnd) => {
        const house = onVacation(end, { forcedUntil: "cleared" });
        house.choose("24T12:00", "home");
        return house;
      };
      it("stays Home past the end date, and the range is gone", () => {
        eachEnd((end) => {
          const house = forced(end);
          const state = house.at("26T12:00");
          expect(house.modes).toEqual([AWAY, VACATION, "24T12:00 home forced"]);
          expect(state).toMatchObject({
            planned: undefined,
            forced: { mode: "home", rule: "cleared" },
          });
          expect(weekNow(house)).toEqual(NORMAL_WEEK);
        });
      });
      it("cleared after the end date, nothing of the range comes back, on the valves neither", () => {
        eachEnd((end) => {
          for (const at of ["24T18:01", "24T18:02", "24T18:20", "24T22:00"]) {
            const house = forced(end);
            const state = house.choose(at, "auto");
            expect([state.mode, state.planned]).toEqual([
              at === "24T22:00" ? "away" : "home",
              undefined,
            ]);
            expect(weekNow(house)).toEqual(NORMAL_WEEK);
            house.at("25T12:00");
            expect(house.modes.slice(2).filter((mode) => mode.includes("vacation"))).toEqual([]);
          }
        });
      });
      it("cleared after the end date, the four warm hours count from that date", () => {
        eachEnd((end) => {
          const house = forced(end);
          house.choose("24T18:10", "auto");
          house.at("24T23:00");
          expect(house.modes.slice(3)).toEqual([
            "24T18:10 home presence",
            "24T22:00 away presence",
          ]);
        });
      });
      it("cleared before the end date, the range goes on to it", () => {
        eachEnd((end) => {
          const house = forced(end);
          house.choose("24T14:00", "auto");
          house.at("24T18:00");
          expect(house.modes.slice(3)).toEqual([
            "24T14:00 vacation planned",
            "24T18:00 home presence",
          ]);
        });
      });
      it("stays through a lost link and through a restart at the end date", () => {
        eachEnd((end) => {
          const lost = forced(end);
          lost.at("24T17:55", { link: "lost" });
          lost.at("24T18:20", { link: "up" });
          const restart = forced(end);
          restart.restart("24T17:58", true);
          for (const house of [lost, restart]) {
            house.at("24T22:00");
            expect(house.modes).toEqual([AWAY, VACATION, "24T12:00 home forced"]);
          }
        });
      });
      it("stays past a range that starts after it", () => {
        eachEnd((end) => {
          const house = household({ vacation: { end }, forcedUntil: "cleared" });
          house.plan("24T07:10", "24T09:00", "24T18:00");
          house.choose("24T07:30", "home");
          house.at("24T08:00", { igor: "not_home" });
          house.at("24T22:00");
          expect(house.modes).toEqual(["24T07:30 home forced"]);
        });
      });
    });

    describe("With Home forced over a running range, with a rule of its own", () => {
      const ends = ["24T18:00 home presence", "24T22:00 away presence"];
      it("by `change` it ends with the range, also when the setting says until cleared", () => {
        for (const end of ["date", "either"] as const) {
          const house = onVacation(end, { forcedUntil: "cleared" });
          house.choose("24T12:00", "home", "change");
          house.at("24T23:00");
          expect(house.modes.slice(3)).toEqual(ends);
        }
      });
      it("until cleared it stays, also when the setting says `change`", () => {
        const house = onVacation("date");
        house.choose("24T12:00", "home", "cleared");
        house.at("24T23:00");
        expect(house.modes.slice(3)).toEqual([]);
      });
      it("sent again with the other rule, that one holds", () => {
        const stays = onVacation("date");
        stays.choose("24T12:00", "home", "change");
        stays.choose("24T13:00", "home", "cleared");
        stays.at("24T23:00");
        const over = onVacation("date");
        over.choose("24T12:00", "home", "cleared");
        over.choose("24T13:00", "home", "change");
        over.at("24T23:00");
        expect([stays.modes.slice(3), over.modes.slice(3)]).toEqual([[], ends]);
      });
    });

    describe("With Home forced until cleared for somebody without a phone, and the others leaving", () => {
      it("stays Home", () => {
        const house = household();
        house.choose("24T07:30", "home", "cleared");
        house.at("24T08:00", { igor: "not_home" });
        house.at("26T12:00");
        expect(house.modes).toEqual(["24T07:30 home forced"]);
      });
      it("stays Home when an automation sends Home again with no rule", () => {
        const house = household();
        house.choose("24T07:30", "home", "cleared");
        house.choose("24T07:45", "home");
        house.at("24T08:00", { igor: "not_home" });
        house.choose("24T09:00", "home");
        house.at("26T12:00");
        expect(house.modes).toEqual(["24T07:30 home forced"]);
      });
    });

    describe("With Home forced at the very end date", () => {
      it("keeps the force: it suspended no range", () => {
        for (const end of ["date", "either"] as const) {
          const house = onVacation(end);
          house.choose("24T18:00", "home");
          expect(house.at("24T19:00").forced?.mode).toBe("home");
        }
      });
    });

    describe("With a keep-home entity on", () => {
      it("is suspended as today, under every rule", () => {
        for (const end of VACATION_ENDS) {
          const house = onVacation(end);
          house.at("24T10:00", { guests: true });
          expect(house.at("24T10:30").planned).toEqual(RANGE);
          house.at("24T11:00", { guests: false });
          expect(house.modes.slice(2)).toEqual([
            "24T10:00 home keep_home",
            "24T11:00 vacation planned",
          ]);
        }
      });
    });
  });

  describe("houseStep (a return after a short absence)", () => {
    const VACATION = "24T09:00 vacation planned";
    const RANGE = { from: ms("2026-12-24T09:00"), until: ms("2026-12-26T18:00") };
    const ENDS = ["either", "arrival"] as const;
    /** A range from 09:00 on Thursday to 18:00 on Saturday, with Igor still at home. */
    const planned = (end: VacationEnd, options: HouseholdOptions = {}) => {
      const house = household({ ...options, vacation: { end } });
      house.plan("24T07:10", "24T09:00", "26T18:00");
      return house;
    };
    /** The same, with Igor gone at 09:05 and back at 09:20. */
    const calledOff = (end: VacationEnd, options: HouseholdOptions = {}) => {
      const house = planned(end, options);
      house.at("24T09:05", { igor: "not_home" });
      house.at("24T09:20", { igor: "home" });
      return house;
    };

    describe("With a dead phone switched on again far away 20 minutes before the family arrives", () => {
      it("ends the range half an hour after the arrival", () => {
        for (const end of ENDS) {
          const house = planned(end);
          house.at("24T07:20", { yulia: "home" });
          house.at("24T07:30", { yulia: "unavailable" });
          house.at("24T08:00", { igor: "not_home" });
          expect(house.at("25T12:00", { yulia: "not_home" }).goneSince).toBe(
            ms("2026-12-25T12:00"),
          );
          house.at("25T12:20", { igor: "home" });
          expect(house.at("25T12:49").planned).toEqual(RANGE);
          expect(house.at("25T12:50")).toMatchObject({
            mode: "home",
            reason: "presence",
            planned: undefined,
            returnedAt: undefined,
          });
        }
      });
    });

    describe("With Heatmaster started again after a move from one place to another, and the family home 25 minutes after the move", () => {
      it("ends the range half an hour after the arrival", () => {
        for (const end of ENDS) {
          const house = planned(end);
          house.at("24T08:00", { igor: "not_home" });
          house.at("25T12:00", { igor: "Work" });
          house.restart("25T12:10");
          expect(house.at("25T12:11").goneSince).toBe(ms("2026-12-25T12:00"));
          house.at("25T12:25", { igor: "home" });
          house.at("25T14:00");
          expect(house.modes.slice(2)).toEqual(["25T12:55 home presence"]);
        }
      });
    });

    describe("With Heatmaster and Home Assistant started again 20 minutes before the family arrives", () => {
      it("ends the range half an hour after the arrival", () => {
        for (const end of ENDS) {
          const house = planned(end);
          house.at("24T08:00", { igor: "not_home" });
          house.restart("25T12:00", true);
          expect(house.at("25T12:01").goneSince).toBe(ms("2026-12-25T12:00"));
          house.at("25T12:20", { igor: "home" });
          house.at("25T14:00");
          expect(house.modes.slice(2)).toEqual(["25T12:50 home presence"]);
        }
      });
    });

    describe("With somebody back for keys after 10 minutes, and gone again after 15", () => {
      it("ends nothing, and forgets the return", () => {
        for (const end of ENDS) {
          const house = planned(end);
          house.at("24T09:05", { igor: "not_home" });
          house.at("24T09:15", { igor: "home" });
          expect(house.at("24T09:29").returnedAt).toBe(ms("2026-12-24T09:15"));
          expect(house.at("24T09:30", { igor: "not_home" }).returnedAt).toBeUndefined();
          house.at("24T12:00");
          expect(house.modes).toEqual([VACATION]);
          expect(house.state().planned).toEqual(RANGE);
        }
      });
    });

    describe("With a trip called off", () => {
      it("ends the range half an hour after the return", () => {
        for (const end of ENDS) {
          const house = calledOff(end);
          house.at("24T12:00");
          expect(house.modes).toEqual([VACATION, "24T09:50 home presence"]);
          expect(house.state().planned).toBeUndefined();
        }
      });
      it("with `date` it does not", () => {
        // The end delay needs `goneSince` too, so the return is seen.
        const house = calledOff("date", { away: { endDelayMs: 15 * MINUTE_MS } });
        expect(house.at("24T12:00")).toMatchObject({ planned: RANGE, returnedAt: undefined });
      });
    });

    describe("With the link lost, or no tracker reporting, in the half hour", () => {
      const back = { link: "up", igor: "home", yulia: "not_home" } as const;
      const gaps: readonly LinkChange[] = [
        { link: "lost" },
        { igor: "unavailable", yulia: "unavailable" },
      ];
      it("ends the range half an hour after the return when it is back before that", () => {
        for (const gap of gaps) {
          const house = calledOff("either");
          house.at("24T09:25", gap);
          house.at("24T09:40", back);
          house.at("24T12:00");
          expect(house.modes).toEqual([VACATION, "24T09:50 home presence"]);
        }
      });
      it("ends it in the first step that knows somebody home when it is back later", () => {
        for (const gap of gaps) {
          const house = calledOff("either");
          house.at("24T09:25", gap);
          expect(house.at("24T09:59").planned).toEqual(RANGE);
          house.at("24T10:00", back);
          expect(house.modes).toEqual([VACATION, "24T10:00 home presence"]);
        }
      });
    });

    describe("With the tracker that came back silent for some minutes, and another one reporting away", () => {
      it("ends the range half an hour after the return", () => {
        for (const unreporting of ["home", "away"] as const) {
          const house = calledOff("either", { presence: { unreporting } });
          house.at("24T09:25", { igor: "unavailable" });
          house.at("24T09:35", { igor: "home" });
          house.at("24T12:00");
          expect(house.modes).toEqual([VACATION, "24T09:50 home presence"]);
        }
      });
    });

    describe("With `ignore`, and the phone that came home silent for two minutes in the half hour while another tracker reports away", () => {
      it("ends the range half an hour after the return", () => {
        for (const end of ENDS) {
          const house = calledOff(end, { presence: { unreporting: "ignore" } });
          house.at("24T09:25", { igor: "unavailable" });
          house.at("24T09:27", { igor: "home" });
          house.at("24T12:00");
          expect(house.modes).toEqual([VACATION, "24T09:50 home presence"]);
        }
      });
      it("still forgets the return once that phone reports away", () => {
        const house = calledOff("either", { presence: { unreporting: "ignore" } });
        house.at("24T09:25", { igor: "unavailable" });
        expect(house.at("24T09:27", { igor: "not_home" }).returnedAt).toBeUndefined();
      });
    });

    describe("With Heatmaster started again in the half hour", () => {
      it("ends the range half an hour after the return", () => {
        for (const haToo of [false, true]) {
          const house = calledOff("either");
          house.restart("24T09:30", haToo);
          house.at("24T12:00");
          expect(house.modes).toEqual([VACATION, "24T09:50 home presence"]);
        }
      });
    });

    describe("With a keep-home entity on when somebody comes back", () => {
      it("ends the range half an hour after the return", () => {
        const house = planned("either");
        house.at("24T09:02", { guests: true });
        house.at("24T09:05", { igor: "not_home" });
        house.at("24T09:20", { igor: "home" });
        expect(house.at("24T09:49").planned).toEqual(RANGE);
        expect(house.at("24T09:50").planned).toBeUndefined();
        house.at("24T11:00", { guests: false });
        expect(house.modes.slice(1)).toEqual(["24T09:02 home keep_home", "24T11:00 home presence"]);
      });
    });

    describe("With a return just before the range starts", () => {
      it("ends nothing: they are at home when it starts", () => {
        const house = planned("either");
        house.at("24T08:45", { igor: "not_home" });
        house.at("24T08:55", { igor: "home" });
        expect(house.at("24T12:00")).toMatchObject({ planned: RANGE, returnedAt: undefined });
      });
    });

    describe("With the range cleared after a return, and another one set that starts now", () => {
      it("ends nothing: they were at home when it was set", () => {
        const house = calledOff("either");
        house.plan("24T09:40");
        house.plan("24T09:41", "24T09:41", "26T18:00");
        house.at("24T12:00");
        expect(house.modes.at(-1)).toBe("24T09:41 vacation planned");
      });
    });
  });

  describe("houseStep (what is kept of the arrivals)", () => {
    describe("With none of the settings that need it", () => {
      it("keeps no `goneSince`", () => {
        const house = household();
        expect(house.at("24T10:00", { igor: "not_home" }).goneSince).toBeUndefined();
      });
    });

    describe("With a setting that needs it set while the house is empty", () => {
      it("starts it from `emptySince`", () => {
        const empty = household();
        empty.at("24T08:00", { igor: "not_home" });
        const state = empty.at("24T10:00");
        const vacation = { ...empty.settings.vacation, end: "either" } as const;
        const settings = { ...empty.settings, vacation };
        const verdict = makeVerdict({ occupied: false });
        const next = step(state, verdict, empty.now(), settings, state.presence).state;
        expect(next.goneSince).toBe(ms("2026-12-24T08:00"));
      });
    });

    describe("With nothing changed while the house is empty, and while an arrival or a pause lasts", () => {
      it("returns the same state object", () => {
        const options = { away: { endDelayMs: 15 * MINUTE_MS } };
        const empty = household(options);
        empty.at("24T08:00", { igor: "not_home" });
        const waiting = household(options);
        waiting.at("24T08:00", { igor: "not_home" });
        waiting.at("24T10:00", { igor: "home" });
        const paused = household(options);
        paused.at("24T08:00", { igor: "not_home" });
        paused.at("24T10:00", { igor: "Near Home" });
        for (const house of [empty, waiting, paused]) {
          const before = house.at("24T10:05");
          expect(house.at("24T10:06")).toBe(before);
        }
      });
    });
  });

  describe("vacationSpans", () => {
    const now = ms("2026-11-16T12:00");
    const nextWeek = { from: ms("2026-11-23T14:00"), until: ms("2026-11-27T18:00") };
    const thisWeek = { from: ms("2026-11-16T09:00"), until: ms("2026-11-18T18:00") };

    describe("With a planned range saved for next week", () => {
      it("returns the range", () => {
        expect(vacationSpans({ ...HOME, planned: nextWeek }, SETTINGS, now)).toEqual([nextWeek]);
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
        expect(vacationSpans(state, SETTINGS, ms("2026-11-16T16:00"))).toEqual([
          nextWeek,
          { from: since, until: undefined },
        ]);
      });
    });

    describe("With the range ended 1 min ago", () => {
      it("returns the range", () => {
        const state = { ...HOME, planned: thisWeek };
        expect(vacationSpans(state, SETTINGS, thisWeek.until + MINUTE_MS)).toEqual([thisWeek]);
      });
    });

    describe("With the range ended 3 min ago", () => {
      it("returns no span", () => {
        const state = { ...HOME, planned: thisWeek };
        expect(vacationSpans(state, SETTINGS, thisWeek.until + 3 * MINUTE_MS)).toEqual([]);
      });
    });

    describe("With the house home by keep_home inside the range", () => {
      it("returns no span", () => {
        const state = { ...HOME, reason: "keep_home", planned: thisWeek } as const;
        expect(vacationSpans(state, SETTINGS, now)).toEqual([]);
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
        expect(vacationSpans(state, SETTINGS, now)).toEqual([]);
      });
    });

    describe("With the house home by keep_home before the range's from", () => {
      it("returns no span", () => {
        const state = { ...HOME, reason: "keep_home", planned: nextWeek } as const;
        expect(vacationSpans(state, SETTINGS, now)).toEqual([]);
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
    const spansAt1500 = vacationSpans(at1500, SETTINGS, ms("2026-11-16T15:00"));

    describe("With keep-home turned off inside the range at 15:00", () => {
      it("returns the range with its saved from", () => {
        expect(spansAt1500).toEqual([thisWeek]);
      });
    });

    describe("At 15:05, the same", () => {
      it("returns the same span as at 15:00", () => {
        const at1505 = step(at1500, EMPTY, wall("2026-11-16T15:05")).state;
        expect(vacationSpans(at1505, SETTINGS, ms("2026-11-16T15:05"))).toEqual(spansAt1500);
      });
    });

    describe("With vacation after_away since 15:12", () => {
      it("returns from 15:12, open", () => {
        const since = ms("2026-11-16T15:12");
        const state = makeHouseState({ mode: "vacation", since, reason: "after_away" });
        expect(vacationSpans(state, SETTINGS, ms("2026-11-16T16:00"))).toEqual([
          { from: since, until: undefined },
        ]);
      });
    });

    describe("With vacation by reason forced since 09:00 and no force left (rule 4)", () => {
      it("returns from 09:00, open", () => {
        const since = ms("2026-11-16T09:00");
        const state = makeHouseState({ mode: "vacation", since, reason: "forced" });
        expect(vacationSpans(state, SETTINGS, now)).toEqual([{ from: since, until: undefined }]);
      });
    });

    describe("In home or away with no planned range", () => {
      it("returns no span", () => {
        const away = makeHouseState({ mode: "away", since: now - HOUR_MS, reason: "presence" });
        expect([vacationSpans(HOME, SETTINGS, now), vacationSpans(away, SETTINGS, now)]).toEqual([
          [],
          [],
        ]);
      });
    });
  });

  describe("houseStep (warm after a planned Vacation)", () => {
    const AWAY = "24T08:30 away presence";
    const VACATION = "24T09:00 vacation planned";
    const HOME_AGAIN = "24T18:00 home presence";
    const ENDED = ms("2026-12-24T18:00");
    const WARM = ENDED + 4 * HOUR_MS;
    const BY_DATE = ["date", "either"] as const;
    /** A range from 09:00 to 18:00 on Thursday, in a house empty since 08:00. */
    const byHand = (options: HouseholdOptions = {}) => {
      const house = household(options);
      house.plan("24T07:10", "24T09:00", "24T18:00");
      house.at("24T08:00", { igor: "not_home" });
      return house;
    };
    /** An event with the same times and those that follow it, in the same house. */
    const byEvent = (options: HouseholdOptions = {}, others: readonly CalendarEvent[] = []) => {
      const vacation = { calendar: BUILDER_CALENDAR, ...options.vacation };
      const house = household({ ...options, vacation });
      house.calendar("24T07:10", [december("24T09:00", "24T18:00"), ...others]);
      house.at("24T08:00", { igor: "not_home" });
      return house;
    };
    /** What the house says of the warm time now, `DDTHH:MM`. */
    const said = (house: ReturnType<typeof household>): string | undefined => {
      const at = warmEndsAt(house.state(), house.settings, house.now());
      if (at === undefined) return undefined;
      const there =
        Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO("Europe/Amsterdam");
      return `${String(there.day)}T${there.toPlainTime().toString({ smallestUnit: "minute" })}`;
    };

    describe("After a planned Vacation ends on its date, nobody home", () => {
      it("Home for four hours, then Away", () => {
        for (const end of BY_DATE) {
          const house = byHand({ vacation: { end } });
          expect(house.at("24T18:00")).toMatchObject({ emptySince: ENDED, warmUntil: WARM });
          house.at("24T21:59");
          expect(weekNow(house)).toEqual(NORMAL_WEEK);
          expect(house.modes).toEqual([AWAY, VACATION, HOME_AGAIN]);
          expect(house.at("24T22:00").warmUntil).toBeUndefined();
          expect(house.modes.slice(3)).toEqual(["24T22:00 away presence"]);
        }
      });
      it("the same for a calendar event", () => {
        for (const end of BY_DATE) {
          const house = byEvent({ vacation: { end } });
          expect(house.at("24T18:00")).toMatchObject({ emptySince: ENDED, warmUntil: WARM });
          house.at("24T22:00");
          expect(weekNow(house)).toEqual(NORMAL_WEEK);
          expect(house.modes).toEqual([AWAY, VACATION, HOME_AGAIN, "24T22:00 away presence"]);
        }
      });
      it("Away after the Away delay when that is longer than four hours", () => {
        const house = byHand({ away: { delayMs: 5 * HOUR_MS } });
        house.at("24T23:00");
        expect(house.modes).toEqual([VACATION, HOME_AGAIN, "24T23:00 away presence"]);
      });
      it("quiet hours hold Away back at the end of the four hours", () => {
        const { quietHours } = QUIET_NIGHT.away;
        const house = household({ away: { quietHours } });
        house.plan("24T07:10", "24T09:00", "24T20:00");
        house.at("24T08:00", { igor: "not_home" });
        house.at("25T07:00");
        expect(house.modes.slice(2)).toEqual(["24T20:00 home presence", "25T06:00 away presence"]);
      });
      it("Vacation after Away starts when it did before", () => {
        const later = byHand();
        later.at("25T19:00");
        expect(later.modes.slice(3)).toEqual([
          "24T22:00 away presence",
          "25T18:30 vacation after_away",
        ]);
      });
      it("Vacation after Away that is due sooner starts at the end of the four hours", () => {
        const HELD = "24T22:00 vacation after_away";
        const sooner = (): ReturnType<typeof household> =>
          byHand({ vacation: { afterAwayMs: HOUR_MS } });
        const house = sooner();
        house.at("24T18:00");
        expect(said(house)).toBe("24T22:00");
        expect(house.at("24T23:00").warmUntil).toBeUndefined();
        expect(house.modes.slice(2)).toEqual([HOME_AGAIN, HELD]);
        const lost = sooner();
        lost.at("24T19:00", { link: "lost" });
        lost.at("24T21:00", { link: "up" });
        lost.at("24T23:00");
        expect(lost.modes.slice(-2)).toEqual(["24T21:00 home presence", HELD]);
        const home = sooner();
        home.choose("24T19:00", "home");
        home.choose("24T21:00", "auto");
        home.at("24T23:00");
        expect(home.modes.slice(-2)).toEqual(["24T21:00 home presence", HELD]);
      });
      it("also when Heatmaster was stopped from before its start until after its end", () => {
        const LATE = "24T22:00 away presence";
        for (const end of BY_DATE) {
          const away = byHand({ vacation: { end } });
          expect(away.stopped("24T08:45", "24T19:00")).toMatchObject({
            mode: "home",
            warmUntil: WARM,
          });
          const afterAway = byHand({ vacation: { end, afterAwayMs: 5 * MINUTE_MS } });
          expect(afterAway.at("24T08:35").reason).toBe("after_away");
          expect(afterAway.stopped("24T08:45", "24T19:00").mode).toBe("home");
          const left = household({ vacation: { end } });
          left.plan("24T07:10", "24T09:00", "24T18:00");
          left.stopped("24T07:30", "24T19:00", { igor: "not_home" });
          for (const house of [away, afterAway, left]) {
            house.at("24T21:59");
            expect(house.state()).toMatchObject({ mode: "home", reason: "presence" });
            expect(said(house)).toBe("24T22:00");
          }
          for (const house of [away, left]) {
            house.at("24T22:00");
            expect(house.modes.at(-1)).toBe(LATE);
          }
        }
      });
      it("not when Heatmaster starts after the four hours, or somebody is home then", () => {
        const late = byHand();
        late.stopped("24T08:45", "24T22:00");
        late.at("24T22:10");
        expect(late.modes).toEqual([AWAY]);
        const back = byHand();
        back.stopped("24T08:45", "24T19:00", { igor: "home" });
        expect(back.at("24T19:01").warmUntil).toBeUndefined();
      });
      it("the four hours count from the end when the first step after it comes late", () => {
        const vacation = makeHouseState({
          mode: "vacation",
          since: ms("2026-12-24T09:00"),
          reason: "planned",
          emptySince: ms("2026-12-24T08:00"),
        });
        const planned = { from: ms("2026-12-24T09:00"), until: ENDED };
        const event = december("24T09:00", "24T18:00");
        const calendar = makeCalendarMemo({ event, startedAt: event.from });
        const settings = {
          ...SETTINGS,
          vacation: { ...SETTINGS.vacation, end: "either" as const },
        };
        for (const state of [
          { ...vacation, planned },
          { ...vacation, calendar },
        ]) {
          const late = (at: string): HouseState =>
            houseStep(state, EMPTY, memoOf(EMPTY), state.calendar, settings, wall(at)).state;
          expect(late("2026-12-24T19:00")).toMatchObject({ mode: "home", warmUntil: WARM });
          expect(late("2026-12-24T22:00")).toMatchObject({ mode: "away", warmUntil: undefined });
        }
      });
      it("they count from now for an event whose end was moved into the past", () => {
        const house = byEvent();
        house.calendar("24T12:00", [december("24T09:00", "24T11:00")]);
        house.at("24T16:00");
        expect(house.modes.slice(2)).toEqual(["24T12:00 home presence", "24T16:00 away presence"]);
      });
      it("also when the link to Home Assistant is lost over the end, and after a restart", () => {
        const lost = byHand();
        lost.at("24T17:55", { link: "lost" });
        lost.at("24T19:00", { link: "up" });
        lost.at("24T22:00");
        expect(lost.modes.slice(-2)).toEqual(["24T19:00 home presence", "24T22:00 away presence"]);
        const again = byHand();
        again.restart("24T20:00", true);
        again.at("24T22:00");
        expect(again.modes.at(-1)).toBe("24T22:00 away presence");
      });
      it("also when the trackers were silent at the end and count as home by the setting", () => {
        const house = byHand({ presence: { unreporting: "home" } });
        house.at("24T12:00", { igor: "unavailable", yulia: "unavailable" });
        house.at("24T20:00", { igor: "not_home", yulia: "not_home" });
        house.at("24T22:00");
        expect(house.modes).toEqual([AWAY, VACATION, HOME_AGAIN, "24T22:00 away presence"]);
      });
      it("no pause is left of one that began before the end", () => {
        for (const delayMs of [30 * MINUTE_MS, 0]) {
          const house = byEvent({ away: { delayMs } });
          house.at("24T17:55", { igor: "Near Home" });
          expect(pausedUntil(house.state(), house.settings, house.now())).toBeUndefined();
          expect(house.at("24T18:00").paused).toBeUndefined();
          house.at("24T22:00");
          expect(house.modes.slice(-3)).toEqual([
            "24T17:55 home near_home",
            HOME_AGAIN,
            "24T22:00 away presence",
          ]);
        }
      });
    });

    describe("With somebody home at the end, who leaves a minute later", () => {
      it("Away after the normal delay", () => {
        for (const back of ["24T12:00", "24T18:00"]) {
          const house = byHand();
          house.at(back, { igor: "home" });
          expect(house.at("24T18:00").warmUntil).toBeUndefined();
          house.at("24T18:01", { igor: "not_home" });
          house.at("24T19:00");
          expect(house.modes.at(-1)).toBe("24T18:31 away presence");
        }
      });
    });

    describe("When someone comes home in that time", () => {
      it("Home by presence; when they leave, Away after the normal delay", () => {
        for (const [back, gone, away] of [
          ["24T18:01", "24T18:02", "24T18:32"],
          ["24T19:00", "24T20:00", "24T20:30"],
        ] as const) {
          const house = byHand();
          expect(house.at(back, { igor: "home" }).warmUntil).toBeUndefined();
          expect(said(house)).toBeUndefined();
          house.at(gone, { igor: "not_home" });
          house.at("24T22:00");
          expect(house.modes.slice(2)).toEqual([HOME_AGAIN, `${away} away presence`]);
        }
      });
    });

    describe("When another planned Vacation begins in that time", () => {
      const NEXT = "24T20:00 vacation planned";
      it("it runs at once (an event: by its own rule)", () => {
        const range = byHand();
        range.plan("24T19:00", "24T20:00", "24T21:00");
        const event = byEvent({}, [december("24T20:00", "24T21:00")]);
        for (const house of [range, event]) {
          expect(house.at("24T20:00").warmUntil).toBeUndefined();
          expect(house.modes.at(-1)).toBe(NEXT);
        }
        const soon = byEvent({}, [december("24T18:10", "24T21:00")]);
        soon.at("24T18:30");
        expect(soon.modes.at(-1)).toBe("24T18:30 vacation planned");
      });
      it("after its end the four hours count anew", () => {
        const house = byHand();
        house.plan("24T19:00", "24T20:00", "24T21:00");
        house.at("25T01:00");
        expect(house.modes.slice(-2)).toEqual(["24T21:00 home presence", "25T01:00 away presence"]);
      });
      it("cleared, it leaves the normal delay", () => {
        const house = byHand();
        house.plan("24T19:00", "24T20:00", "24T23:00");
        house.plan("24T20:30");
        house.at("24T21:00");
        expect(house.modes.slice(-2)).toEqual(["24T20:30 home presence", "24T21:00 away presence"]);
        const suspended = byHand();
        suspended.choose("24T19:00", "home", "cleared");
        suspended.plan("24T19:30", "24T20:00", "24T23:00");
        suspended.plan("24T20:30");
        suspended.choose("24T20:40", "auto");
        suspended.at("24T21:00");
        expect(suspended.modes.at(-1)).toBe("24T21:00 away presence");
      });
    });

    describe("When a mode is set by hand in that time", () => {
      it("it holds", () => {
        for (const mode of HOUSE_MODES) {
          const house = byHand();
          house.choose("24T19:00", mode);
          expect(said(house)).toBeUndefined();
          house.at("24T23:00");
          expect(house.modes.at(-1)).toBe(`24T19:00 ${mode} forced`);
        }
      });
      it("cleared again, Home goes on to the end of the four hours, and Away stays", () => {
        const home = byHand();
        home.choose("24T19:00", "home");
        home.choose("24T20:00", "auto");
        home.at("24T22:00");
        expect(home.modes.slice(-2)).toEqual(["24T20:00 home presence", "24T22:00 away presence"]);
        const away = byHand();
        expect(away.choose("24T19:00", "away").warmUntil).toBeUndefined();
        expect(away.choose("24T20:00", "auto").warmUntil).toBeUndefined();
        expect(away.modes.at(-1)).toBe("24T20:00 away presence");
      });
    });

    describe("When the range is cleared, or the event ignored or deleted", () => {
      it("Away after the Away delay, as before", () => {
        const cleared = byHand();
        cleared.plan("24T12:00");
        const ignored = byEvent();
        ignored.ignore("24T12:00");
        const deleted = byEvent();
        deleted.calendar("24T11:50", []);
        deleted.calendar("24T12:00", []);
        for (const house of [cleared, ignored, deleted]) {
          expect(house.state().warmUntil).toBeUndefined();
          house.at("24T19:00");
          expect(house.modes.slice(2)).toEqual([
            "24T12:00 home presence",
            "24T12:30 away presence",
          ]);
        }
      });
    });

    describe("When an arrival ended the Vacation", () => {
      it("as before", () => {
        const house = byHand({ vacation: { end: "either" } });
        house.at("24T12:00", { igor: "home" });
        house.at("24T17:50", { igor: "not_home" });
        house.at("24T19:00");
        expect(house.modes.slice(2)).toEqual(["24T12:00 home presence", "24T18:20 away presence"]);
      });
      it("with `arrival`, also when a lost link ended it past its end date", () => {
        const house = byHand({ vacation: { end: "arrival" } });
        house.at("24T18:30", { link: "lost" });
        house.at("24T19:00", { link: "up" });
        expect(house.state().warmUntil).toBeUndefined();
        house.at("24T20:00");
        expect(house.modes.at(-1)).toMatch(/^24T19:\d\d away presence$/);
      });
    });

    describe("When Home by hand suspended the Vacation", () => {
      it("by `change`: ends with it, then four hours", () => {
        for (const house of [byHand(), byEvent()]) {
          house.choose("24T12:00", "home", "change");
          expect(house.at("24T18:00").forced).toBeUndefined();
          house.at("24T22:00");
          expect(house.modes.slice(2)).toEqual([
            "24T12:00 home forced",
            HOME_AGAIN,
            "24T22:00 away presence",
          ]);
        }
      });
      it("by `cleared`: stays", () => {
        for (const house of [byHand(), byEvent()]) {
          house.choose("24T12:00", "home", "cleared");
          house.at("24T19:00");
          expect(said(house)).toBeUndefined();
          house.at("25T12:00");
          expect(house.modes.slice(2)).toEqual(["24T12:00 home forced"]);
        }
      });
    });

    describe("What the house says of it", () => {
      it("when the four hours end, only while they hold an empty house in Home", () => {
        const house = byHand();
        house.at("24T17:59");
        expect(said(house)).toBeUndefined();
        for (const at of ["24T18:00", "24T18:30", "24T21:59"]) {
          house.at(at);
          expect(said(house)).toBe("24T22:00");
        }
        house.at("24T22:00");
        expect(said(house)).toBeUndefined();
      });
      it("the same after an event, also in the two minutes that it stays for the valves", () => {
        for (const delayMs of [30 * MINUTE_MS, 0]) {
          const house = byEvent({ away: { delayMs } });
          for (const at of ["24T18:00", "24T18:01", "24T18:02", "24T19:00"]) {
            house.at(at);
            expect(said(house)).toBe("24T22:00");
          }
        }
      });
      it("nothing of an event that is over before its Vacation can start", () => {
        const house = byEvent({}, [december("24T18:05", "24T18:20")]);
        house.at("24T18:10");
        expect(house.state().calendar?.event).toBeDefined();
        expect(said(house)).toBe("24T22:00");
      });
      it("nothing while the link is lost or a keep-home entity is on", () => {
        const lost = byHand();
        lost.at("24T18:30", { link: "lost" });
        lost.at("24T18:45");
        expect(said(lost)).toBeUndefined();
        const kept = byHand();
        kept.at("24T18:30", { guests: true });
        expect(said(kept)).toBeUndefined();
      });
      it("nothing when the Away delay is as long or longer", () => {
        for (const hours of [4, 5]) {
          const house = byHand({ away: { delayMs: hours * HOUR_MS } });
          house.at("24T18:00");
          expect(said(house)).toBeUndefined();
        }
      });
      it("the start of a range by hand that comes sooner", () => {
        const house = byHand();
        house.plan("24T19:00", "24T20:00", "24T21:00");
        expect(said(house)).toBe("24T20:00");
      });
      it("the start of an event's Vacation that comes sooner", () => {
        for (const [from, starts] of [
          ["24T20:00", "24T20:00"],
          ["24T18:10", "24T18:30"],
        ] as const) {
          const house = byEvent({}, [december(from, "24T23:00")]);
          house.at("24T18:10");
          expect(said(house)).toBe(starts);
          house.at(starts);
          expect(house.modes.at(-1)).toBe(`${starts} vacation planned`);
        }
      });
    });
  });

  describe("awayEndsAt and pausedUntil", () => {
    const AWAY = "24T08:30 away presence";
    /** The instants the house says that its wait and its pause end at, `DDTHH:MM`. */
    const said = (house: ReturnType<typeof household>): readonly (string | undefined)[] => {
      const state = house.state();
      return [awayEndsAt, pausedUntil].map((endOf) => {
        const at = endOf(state, house.settings, house.now());
        if (at === undefined) return undefined;
        const there =
          Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO("Europe/Amsterdam");
        return `${String(there.day)}T${there.toPlainTime().toString({ smallestUnit: "minute" })}`;
      });
    };
    /** Away since 08:30, with an end delay of 15 minutes. */
    const away = (end: VacationEnd, range?: readonly [string, string], checked = true) => {
      const house = household({ away: { endDelayMs: 15 * MINUTE_MS }, vacation: { end } });
      if (range !== undefined) house.plan("24T07:10", ...range);
      house.at("24T08:00", { igor: "not_home" });
      house.at("24T09:59");
      if (checked) expect(said(house)).toEqual([undefined, undefined]);
      return house;
    };

    describe("With an arrival that waits for the end delay", () => {
      it("says when Away ends, and it ends then", () => {
        const house = away("date");
        house.at("24T10:00", { igor: "home" });
        expect(said(house)).toEqual(["24T10:15", undefined]);
        house.at("24T10:14");
        expect(said(house)).toEqual(["24T10:15", undefined]);
        house.at("24T10:15");
        expect(house.modes).toEqual([AWAY, "24T10:15 home presence"]);
        expect(said(house)).toEqual([undefined, undefined]);
      });
    });

    describe("With an arrival that waits, and a range by hand that starts before the end delay is over", () => {
      it("says the start of the range, and Away ends then", () => {
        for (const end of VACATION_ENDS) {
          const house = away(end, ["24T10:10", "26T18:00"]);
          house.at("24T10:00", { igor: "home" });
          expect(said(house)).toEqual(["24T10:10", undefined]);
          house.at("24T10:10");
          expect(house.modes).toEqual([AWAY, "24T10:10 vacation planned"]);
          expect(said(house)).toEqual([undefined, undefined]);
        }
      });
    });

    describe("With a pause after somebody came near", () => {
      it("says when it ends, and it ends then", () => {
        const house = away("date");
        house.at("24T10:00", { igor: "Near Home" });
        expect(said(house)).toEqual([undefined, "24T10:30"]);
        house.at("24T10:30");
        expect(house.modes).toEqual([AWAY, "24T10:00 home near_home", "24T10:30 away presence"]);
        expect(said(house)).toEqual([undefined, undefined]);
      });
    });

    describe("With a pause, and a range by hand that starts during it", () => {
      it("says the start of a range with `date`, which ends the pause, and its own end with the others", () => {
        for (const end of VACATION_ENDS) {
          const house = away(end, ["24T10:10", "26T18:00"]);
          house.at("24T10:00", { igor: "Near Home" });
          const at = end === "date" ? "24T10:10" : "24T10:30";
          expect(said(house)).toEqual([undefined, at]);
          house.at("24T10:31");
          expect(house.modes).toEqual([AWAY, "24T10:00 home near_home", `${at} vacation planned`]);
        }
      });
    });

    describe("With a range by hand that is just over", () => {
      it("does not say its start, which is in the past", () => {
        const state = makeHouseState({
          mode: "away",
          reason: "presence",
          arrivedAt: ms("2026-12-24T10:00"),
          paused: { at: ms("2026-12-24T10:00"), mode: "away", reason: "presence" },
          planned: { from: ms("2026-12-24T09:00"), until: ms("2026-12-24T10:00") },
        });
        const settings = withAway({ endDelayMs: 15 * MINUTE_MS });
        const now = wall("2026-12-24T10:01");
        expect(awayEndsAt(state, settings, now)).toBe(ms("2026-12-24T10:15"));
        expect(pausedUntil(state, settings, now)).toBe(ms("2026-12-24T10:30"));
      });
    });

    describe("With a pause in a Vacation that is over before the pause", () => {
      it("says no end: the pause is dropped then, and the house stays Home", () => {
        for (const end of ["date", "either"] as const) {
          const vacation = { end, calendar: BUILDER_CALENDAR };
          const house = household({ vacation });
          house.calendar("24T07:05", [december("24T08:00", "24T12:10")]);
          house.at("24T08:00", { igor: "not_home" });
          house.at("24T12:00", { igor: "Near Home" });
          expect(said(house)).toEqual([undefined, undefined]);
          expect(house.state().paused).toBeDefined();
          expect(house.at("24T12:10").paused).toBeUndefined();
          house.at("24T16:11");
          expect(house.modes.slice(1)).toEqual([
            "24T12:00 home near_home",
            "24T12:10 home presence",
            "24T16:10 away presence",
          ]);
        }
        const byHand = away("either", ["24T09:00", "24T10:10"], false);
        byHand.at("24T10:00", { igor: "Near Home" });
        expect(said(byHand)).toEqual([undefined, undefined]);
        expect(byHand.at("24T10:10").paused).toBeUndefined();
      });
      it("says it with `arrival`, or when an event or a range takes over at that end", () => {
        const paused = (end: VacationEnd, events: CalendarEvent[], range?: [string, string]) => {
          const house = household({ vacation: { end, calendar: BUILDER_CALENDAR } });
          house.calendar("24T07:05", events);
          if (range !== undefined) house.plan("24T07:10", ...range);
          house.at("24T08:00", { igor: "not_home" });
          house.at("24T12:00", { igor: "Near Home" });
          return house;
        };
        const first = december("24T08:00", "24T12:10");
        const second = december("24T12:10", "26T00:00", "Vacation Yulia");
        for (const [house, at] of [
          [paused("arrival", [first]), "24T12:30"],
          [paused("date", [first, second]), "24T12:30"],
          [paused("either", [first], ["24T12:10", "26T00:00"]), "24T12:30"],
          [paused("date", [first], ["24T12:10", "26T00:00"]), "24T12:10"],
        ] as const) {
          expect(said(house)[1]).toBe(at);
          house.at("24T12:31");
          expect(house.modes.slice(-2)).toEqual([
            "24T12:00 home near_home",
            `${at} vacation planned`,
          ]);
        }
      });
    });

    describe("With no Away delay, in the quiet hours, and an event that begins at the end of the range by hand", () => {
      it("says when the pause ends by itself, as the event starts its Vacation at once", () => {
        const quietHours = {
          from: Temporal.PlainTime.from("10:00"),
          to: Temporal.PlainTime.from("11:30"),
        };
        const house = household({
          away: { delayMs: 0, quietHours },
          vacation: { end: "either", calendar: BUILDER_CALENDAR },
        });
        house.calendar("24T07:05", [december("24T10:40", "24T10:50")]);
        house.plan("24T07:10", "24T08:00", "24T10:40");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T10:31", { igor: "Near Home" });
        expect(said(house)).toEqual([undefined, "24T10:41"]);
        expect(house.at("24T10:40").paused).toBeDefined();
        expect(house.at("24T10:41").paused).toBeUndefined();
      });
    });

    describe("With any event, range by hand and delays, and nobody moving after the entry", () => {
      /** A time on the 24th, minutes after 08:00. */
      const clock = (minutes: number): string =>
        `24T${wall("2026-12-24T08:00").add({ minutes }).toPlainTime().toString({ smallestUnit: "minute" })}`;
      const span = fc.record({
        from: fc.integer({ min: 0, max: 24 }).map((n) => n * 10),
        minutes: fc.integer({ min: 1, max: 24 }).map((n) => n * 10),
      });
      fcTest.prop(
        [
          fc.record({
            end: fc.constantFrom(...VACATION_ENDS),
            delay: fc.constantFrom(0, 10, 30, 60),
            quiet: fc.boolean(),
            events: fc.array(span, { maxLength: 2 }),
            range: fc.option(span, { nil: undefined }),
            entry: fc.integer({ min: 61, max: 240 }),
          }),
        ],
        { numRuns: 150 },
      )("the pause ends when it says, or sooner when it says nothing", (any) => {
        const [from, to] = [Temporal.PlainTime.from("10:00"), Temporal.PlainTime.from("11:30")];
        const quietHours = any.quiet ? { from, to } : undefined;
        const house = household({
          away: { delayMs: any.delay * MINUTE_MS, quietHours },
          vacation: { end: any.end, calendar: BUILDER_CALENDAR },
        });
        house.calendar(
          "24T07:05",
          any.events.map(({ from, minutes }, i) =>
            december(clock(from), clock(from + minutes), `Vacation ${String(i)}`),
          ),
        );
        if (any.range !== undefined) {
          const { from, minutes } = any.range;
          house.plan("24T07:10", clock(from), clock(from + minutes));
        }
        house.at("24T08:00", { igor: "not_home" });
        house.at(clock(any.entry), { igor: "Near Home" });
        if (house.state().paused === undefined) return;
        const saying = said(house)[1];
        const longest = any.entry + Math.max(any.delay, 10);
        for (let minute = any.entry + 1; minute <= longest; minute += 1) {
          const { paused, mode } = house.at(clock(minute));
          if (paused !== undefined) {
            expect(said(house)[1]).toBe(saying);
            continue;
          }
          if (saying === undefined) {
            expect(minute).toBeLessThan(longest);
            expect(mode).toBe("home");
          } else expect(clock(minute)).toBe(saying);
          return;
        }
        throw new Error("the pause did not end");
      });
    });
  });

  describe("vacationSpans (end and pause)", () => {
    const RANGE = { from: ms("2026-12-24T09:00"), until: ms("2026-12-26T18:00") };
    const onVacation = (end: VacationEnd) => {
      const house = household({ vacation: { end } });
      house.plan("24T07:10", "24T09:00", "26T18:00");
      house.at("24T08:00", { igor: "not_home" });
      return house;
    };
    const spansOf = (house: ReturnType<typeof household>) =>
      vacationSpans(house.state(), house.settings, house.now().epochMilliseconds);
    const flat = points("00:00/7");
    const normal = points(DAY);

    describe("With `arrival`", () => {
      it("gives one span from the start with no end, also past the end date", () => {
        const house = onVacation("arrival");
        const open = [{ from: RANGE.from, until: undefined }];
        house.at("24T08:10");
        expect(spansOf(house)).toEqual(open);
        house.at("24T10:00");
        expect(spansOf(house)).toEqual(open);
        house.at("27T10:00");
        expect(spansOf(house)).toEqual(open);
      });
      it("flattens today from its start on, tomorrow an hour ahead, and nothing once it is over", () => {
        const house = onVacation("arrival");
        house.at("24T08:10");
        const fromNine = { ...NORMAL_WEEK, thu: points("00:00/18 07:00/21 09:00/7") };
        expect(weekNow(house)).toEqual(fromNine);
        house.at("24T12:00");
        expect(weekNow(house)).toEqual(fromNine);
        house.at("24T23:00");
        expect(weekNow(house)).toEqual({ ...fromNine, fri: flat });
        // Past the end date, 26T18:00.
        house.at("27T10:00");
        expect(weekNow(house)).toEqual({ ...NORMAL_WEEK, sun: flat });
        house.at("27T10:30", { igor: "home" });
        expect([spansOf(house), weekNow(house)]).toEqual([[], NORMAL_WEEK]);
      });
      it("flattens nothing for a range that starts in three days", () => {
        const house = household({ vacation: { end: "arrival" } });
        house.plan("24T07:10", "27T09:00", "29T18:00");
        expect(weekNow(house)).toEqual(NORMAL_WEEK);
      });
    });

    describe("With `date` or `either`", () => {
      it("gives the span of the range, as today", () => {
        for (const end of ["date", "either"] as const) {
          const house = onVacation(end);
          house.at("24T08:10");
          expect(spansOf(house)).toEqual([RANGE]);
          house.at("24T10:00");
          expect(spansOf(house)).toEqual([RANGE]);
        }
      });
    });

    describe("With a pause", () => {
      it("gives the span from the end of the pause", () => {
        const pauseEnd = ms("2026-12-24T10:30");
        const either = onVacation("either");
        either.at("24T10:00", { igor: "Near Home" });
        expect(spansOf(either)).toEqual([{ from: pauseEnd, until: RANGE.until }]);
        const arrival = onVacation("arrival");
        arrival.at("24T10:00", { igor: "Near Home" });
        expect(spansOf(arrival)).toEqual([{ from: pauseEnd, until: undefined }]);
        const afterAway = household({ vacation: { afterAwayMs: HOUR_MS } });
        afterAway.at("24T08:00", { igor: "not_home" });
        afterAway.at("24T10:00", { igor: "Near Home" });
        expect(spansOf(afterAway)).toEqual([{ from: pauseEnd, until: undefined }]);
      });
      it("changes only today on the valves, and leaves the days after it as they are", () => {
        const house = onVacation("either");
        house.at("24T09:59");
        const before = weekNow(house);
        house.at("24T10:00", { igor: "Near Home" });
        const during = weekNow(house);
        expect(during).toEqual({ ...before, thu: points("00:00/18 07:00/21 10:30/7") });
        house.at("24T10:20");
        expect(weekNow(house)).toEqual(during);
        house.at("24T10:30");
        expect(weekNow(house)).toEqual(before);
        expect(before.fri).toEqual(flat);
      });
      it("gives the normal week once somebody is home", () => {
        const house = onVacation("either");
        house.at("24T10:00", { igor: "Near Home" });
        house.at("24T10:10", { igor: "home" });
        expect(weekNow(house)).toEqual(NORMAL_WEEK);
      });
      it("gives none for a range that ends before the pause does", () => {
        const house = onVacation("either");
        house.at("26T17:45", { igor: "Near Home" });
        expect([spansOf(house), weekNow(house).sat]).toEqual([[], normal]);
      });
      it("leaves a `date` range that starts during it as it is", () => {
        const house = household();
        house.plan("24T07:10", "24T10:10", "26T18:00");
        house.at("24T08:00", { igor: "not_home" });
        house.at("24T10:00", { igor: "Near Home" });
        expect(spansOf(house)).toEqual([
          { from: ms("2026-12-24T10:10"), until: ms("2026-12-26T18:00") },
        ]);
      });
    });
  });

  describe("houseStep (calendar)", () => {
    const ENDS = VACATION_ENDS;
    /** All of Christmas Day to the end of the 28th. */
    const EVENT = december("25T00:00", "29T00:00");
    /** A house whose calendar holds `events` from the start on. */
    const withEvents = (
      events: readonly CalendarEvent[],
      options: HouseholdOptions = {},
    ): ReturnType<typeof household> => {
      const vacation = { calendar: BUILDER_CALENDAR, ...options.vacation };
      const house = household({ ...options, vacation });
      house.calendar("24T07:05", events);
      return house;
    };
    /** The house on Vacation by `EVENT` from 08:30 on the 25th, empty since 08:00. */
    const onVacation = (options: HouseholdOptions = {}, events = [EVENT]) => {
      const house = withEvents(events, options);
      house.at("25T08:00", { igor: "not_home" });
      expect(house.at("25T09:00").calendar?.startedAt).toBe(ms("2026-12-25T08:30"));
      return house;
    };
    const STARTED = "25T08:30 vacation planned";
    const eachEnd = (check: (end: VacationEnd) => void): void => {
      for (const end of ENDS) check(end);
    };

    describe("With an event that begins in a house empty for longer than the Away delay", () => {
      it("Vacation, planned", () => {
        eachEnd((end) => {
          const house = withEvents([EVENT], { vacation: { end } });
          house.at("24T20:00", { igor: "not_home" });
          const state = house.at("25T00:00");
          expect(house.modes).toEqual(["24T20:30 away presence", "25T00:00 vacation planned"]);
          expect(state.calendar).toMatchObject({ event: EVENT, startedAt: EVENT.from });
        });
      });
      it("also in the quiet hours", () => {
        const quietHours = QUIET_NIGHT.away.quietHours;
        const house = withEvents([EVENT], { away: { quietHours } });
        house.at("24T22:50", { igor: "not_home" });
        house.at("25T00:00");
        expect(house.modes).toEqual(["25T00:00 vacation planned"]);
      });
    });

    describe("With an event that begins in a house empty for a shorter time", () => {
      it("Vacation once it has been empty for the Away delay", () => {
        const house = withEvents([EVENT]);
        house.at("24T23:50", { igor: "not_home" });
        house.at("25T01:00");
        expect(house.modes).toEqual(["25T00:20 vacation planned"]);
      });
    });

    describe("With an event that begins while the family sleeps at home", () => {
      it("Home; Vacation once they have been gone for the Away delay", () => {
        const house = withEvents([EVENT]);
        house.at("25T07:59");
        expect(house.modes).toEqual([]);
        house.at("25T08:00", { igor: "not_home" });
        house.at("25T10:00");
        expect(house.modes).toEqual([STARTED]);
      });
    });

    describe("With an event over before the house was empty", () => {
      it("no Vacation, also with `arrival`", () => {
        eachEnd((end) => {
          const house = withEvents([december("24T10:00", "24T12:00")], { vacation: { end } });
          house.at("24T11:45", { igor: "not_home" });
          const state = house.at("24T16:00");
          expect(house.modes).toEqual(["24T12:15 away presence"]);
          expect(state.calendar?.event).toBeUndefined();
        });
      });
    });

    describe("With an arrival on the day it starts, and the house empty again in the afternoon", () => {
      it("Home, then Vacation again", () => {
        eachEnd((end) => {
          const house = onVacation({ vacation: { end } });
          const home = house.at("25T10:00", { igor: "home" });
          expect(home.calendar).toEqual(makeCalendarMemo({ event: EVENT }));
          house.at("25T14:00", { igor: "not_home" });
          house.at("25T16:00");
          expect(house.modes).toEqual([
            STARTED,
            "25T10:00 home presence",
            "25T14:30 vacation planned",
          ]);
        });
      });
      it("drops an event that ran past its end already", () => {
        const house = withEvents([december("24T10:00", "24T12:00")], {
          vacation: { end: "arrival" },
        });
        house.at("24T09:00", { igor: "not_home" });
        house.at("24T15:00", { igor: "home" });
        expect(house.modes.slice(1)).toEqual([
          "24T10:00 vacation planned",
          "24T15:00 home presence",
        ]);
        expect(house.state().calendar).toEqual(makeCalendarMemo());
      });
    });

    describe("With an arrival on a later day before its end, `vacation.end` being `date`", () => {
      it("Home, and no Vacation again while the event is in the calendar", () => {
        eachEnd((end) => {
          const yulia = { ...EVENT, title: "Vacation Yulia", until: EVENT.until + DAY_MS };
          const house = onVacation({ vacation: { end } }, [yulia, EVENT]);
          const home = house.at("26T00:00", { igor: "home" });
          expect(home.calendar).toEqual(makeCalendarMemo({ arrivedAt: ms("2026-12-26T00:00") }));
          house.at("26T10:00", { igor: "not_home" });
          house.at("26T20:00");
          expect(house.modes).toEqual([
            STARTED,
            "26T00:00 home presence",
            "26T10:30 away presence",
          ]);
        });
      });
      it("ends at once after an absence that looks short", () => {
        const house = onVacation();
        house.restart("27T12:00", true);
        house.at("27T12:10", { igor: "home" });
        expect(house.modes).toEqual([STARTED, "27T12:10 home presence"]);
      });
    });

    describe("With a family back early from a range by hand that overlapped the event", () => {
      it("Home, and no Vacation again for the rest of the event", () => {
        for (const end of ["either", "arrival"] as const) {
          const house = withEvents([EVENT], { vacation: { end } });
          house.plan("24T07:10", "24T18:00", "27T18:00");
          house.at("24T17:00", { igor: "not_home" });
          house.at("25T12:00", { igor: "home" });
          house.at("25T14:00", { igor: "not_home" });
          const state = house.at("26T08:00");
          expect(house.modes.slice(1)).toEqual([
            "24T18:00 vacation planned",
            "25T12:00 home presence",
            "25T14:30 away presence",
          ]);
          expect(state.calendar).toEqual(makeCalendarMemo({ dismissed: [EVENT] }));
        }
      });
    });

    describe("With `arrival` and the event over in an empty house", () => {
      it("stays Vacation until somebody arrives", () => {
        const house = onVacation({ vacation: { end: "arrival" } });
        house.calendar("29T00:30", []);
        house.at("31T12:00", { igor: "home" });
        expect(house.modes).toEqual([STARTED, "31T12:00 home presence"]);
        expect(house.state().calendar).toEqual(
          makeCalendarMemo({ arrivedAt: ms("2026-12-31T12:00") }),
        );
      });
      it("ends once the link has been lost for 10 minutes, and does not start again", () => {
        const house = onVacation({ vacation: { end: "arrival" } });
        house.at("30T10:00", { link: "lost" });
        house.at("30T10:20", { link: "up" });
        house.at("30T12:00");
        expect(house.modes).toEqual([
          STARTED,
          "30T10:10 home link_lost",
          "30T10:20 home presence",
          "30T10:40 away presence",
        ]);
      });
    });

    describe("With `date` or `either` and the event over in an empty house", () => {
      it("ends, and the four warm hours count from its end", () => {
        for (const end of ["date", "either"] as const) {
          const house = onVacation({ vacation: { end } });
          expect(house.at("29T00:00").emptySince).toBe(EVENT.until);
          expect(house.at("29T00:02").calendar).toEqual(makeCalendarMemo());
          house.at("29T05:00");
          expect(house.modes).toEqual([
            STARTED,
            "29T00:00 home presence",
            "29T04:00 away presence",
          ]);
        }
      });
    });

    describe("With no trackers", () => {
      it("runs from the event's start to its end", () => {
        eachEnd((end) => {
          const house = withEvents([EVENT], { presence: { trackers: [] }, vacation: { end } });
          house.at("29T12:00");
          expect(house.modes.slice(-2)).toEqual([
            "25T00:00 vacation planned",
            "29T00:00 home untracked",
          ]);
        });
      });
    });

    describe("With a keep-home entity on", () => {
      it("is suspended, and an arrival meanwhile ends it", () => {
        const suspended = onVacation();
        suspended.at("26T10:00", { guests: true });
        suspended.at("26T12:00", { guests: false });
        expect(suspended.modes).toEqual([
          STARTED,
          "26T10:00 home keep_home",
          "26T12:00 vacation planned",
        ]);
        const ended = onVacation();
        ended.at("26T10:00", { guests: true });
        ended.at("26T11:00", { igor: "home" });
        ended.at("26T11:30", { igor: "not_home" });
        ended.at("26T12:00", { guests: false });
        ended.at("26T18:00");
        expect(ended.modes).toEqual([
          STARTED,
          "26T10:00 home keep_home",
          "26T12:00 home presence",
          "26T12:30 away presence",
        ]);
      });
    });

    describe("With Home forced until cleared, past the event's end with `arrival`", () => {
      it("stays Home", () => {
        const house = onVacation({ vacation: { end: "arrival" }, forcedUntil: "cleared" });
        house.choose("26T10:00", "home");
        const later = house.at("30T12:00");
        expect(house.modes).toEqual([STARTED, "26T10:00 home forced"]);
        expect(later.calendar?.event).toEqual(EVENT);
      });
    });

    describe("With Home forced until cleared, past the event's end with `date` or `either`", () => {
      const forced = (end: VacationEnd, until?: ForcedUntil) => {
        const house = onVacation({ vacation: { end }, forcedUntil: "cleared" });
        house.choose("26T10:00", "home", until);
        return house;
      };
      it("stays Home, and the event is gone", () => {
        for (const end of ["date", "either"] as const) {
          const house = forced(end);
          const state = house.at("30T12:00");
          expect(house.modes).toEqual([STARTED, "26T10:00 home forced"]);
          expect(state.calendar).toEqual(makeCalendarMemo());
        }
      });
      it("cleared then, nothing of the event comes back, on the valves neither", () => {
        for (const end of ["date", "either"] as const) {
          for (const at of ["29T00:01", "29T00:02", "29T00:20", "29T04:00"]) {
            const house = forced(end);
            const state = house.choose(at, "auto");
            expect(state.mode).toBe(at === "29T04:00" ? "away" : "home");
            expect(state.calendar).toEqual(makeCalendarMemo());
            expect(weekNow(house)).toEqual(NORMAL_WEEK);
            house.at("29T12:00");
            expect(house.modes.slice(1).filter((mode) => mode.includes("vacation"))).toEqual([]);
          }
        }
      });
      it("stays through a restart at that moment, with the calendar not read yet", () => {
        for (const end of ["date", "either"] as const) {
          const house = forced(end);
          house.restart("28T23:58", true);
          house.calendar("29T00:05", [EVENT]);
          house.at("30T12:00");
          expect(house.modes).toEqual([STARTED, "26T10:00 home forced"]);
        }
      });
      it("by `change` it ends at the event's end", () => {
        for (const end of ["date", "either"] as const) {
          const house = forced(end, "change");
          house.at("29T05:00");
          expect(house.modes.slice(1)).toEqual([
            "26T10:00 home forced",
            "29T00:00 home presence",
            "29T04:00 away presence",
          ]);
        }
      });
    });

    describe("With Home forced until cleared over a range by hand that ends before an event, and the calendar unavailable", () => {
      it("the event still counts once the Home is cleared", () => {
        eachEnd((end) => {
          const house = withEvents([EVENT], { vacation: { end } });
          house.plan("24T07:10", "24T09:00", "24T18:00");
          house.at("24T08:00", { igor: "not_home" });
          house.choose("24T12:00", "home", "cleared");
          house.calendar("24T17:00", undefined);
          house.choose("25T12:00", "auto");
          expect(house.state().calendar?.event).toEqual(EVENT);
          expect(house.modes.at(-1)).toBe("25T12:00 vacation planned");
        });
      });
    });

    describe("With Home forced over a range by hand that ends when an event starts", () => {
      const between = (end: VacationEnd, until: ForcedUntil) => {
        const house = withEvents([EVENT], { vacation: { end } });
        house.plan("24T07:10", "24T09:00", "25T00:00");
        house.at("24T08:00", { igor: "not_home" });
        house.choose("24T12:00", "home", until);
        return house;
      };
      it("until cleared it stays past both", () => {
        eachEnd((end) => {
          const house = between(end, "cleared");
          house.at("30T12:00");
          expect(house.modes.at(-1)).toBe("24T12:00 home forced");
        });
      });
      it("until cleared, and cleared during the event, that one's Vacation goes on", () => {
        eachEnd((end) => {
          const house = between(end, "cleared");
          house.choose("26T12:00", "auto");
          expect(house.modes.at(-1)).toBe("26T12:00 vacation planned");
        });
      });
      it("by `change` it ends with the range", () => {
        for (const end of ["date", "either"] as const) {
          const house = between(end, "change");
          house.at("25T12:00");
          expect(house.modes.slice(-2)).toEqual([
            "25T00:00 home presence",
            "25T00:30 vacation planned",
          ]);
        }
      });
    });

    describe("With Home forced until cleared, and the event ignored by a person or replaced by a range by hand", () => {
      it("stays Home, and the event does not come back once it is cleared", () => {
        const ignored = onVacation({ forcedUntil: "cleared" });
        ignored.choose("26T10:00", "home");
        ignored.ignore("26T12:00");
        const replaced = onVacation({ forcedUntil: "cleared" });
        replaced.choose("26T10:00", "home");
        replaced.plan("26T12:00", "26T12:00", "26T18:00");
        for (const house of [ignored, replaced]) {
          house.at("26T19:00");
          expect(house.modes).toEqual([STARTED, "26T10:00 home forced"]);
          // By then the warm hours after the range, which ended on its date, are over too.
          house.choose("26T22:00", "auto");
          expect(house.state().calendar?.event).toBeUndefined();
          expect(house.modes.slice(2)).toEqual(["26T22:00 away presence"]);
        }
      });
    });

    describe("With Home forced until cleared, a range by hand that runs, and the event before it over", () => {
      it("stays Home", () => {
        const vacation = { end: "arrival" } as const;
        const house = onVacation({ vacation, forcedUntil: "cleared" });
        house.plan("26T09:00", "29T10:00", "31T00:00");
        house.choose("26T10:00", "home");
        // Past its end the event ends with the link: nothing says that the house is empty.
        house.at("29T12:00", { link: "lost" });
        const state = house.at("29T13:00");
        expect(state.calendar?.event).toBeUndefined();
        expect(state.planned).toBeDefined();
        expect(house.modes).toEqual([STARTED, "26T10:00 home forced"]);
      });
    });

    describe("With Home forced until cleared, and the event deleted before its end", () => {
      it("stays Home", () => {
        const house = onVacation({ forcedUntil: "cleared" });
        house.choose("26T10:00", "home");
        house.calendar("26T12:00", []);
        const state = house.at("30T12:00");
        expect(state.calendar?.event).toBeUndefined();
        expect(house.modes).toEqual([STARTED, "26T10:00 home forced"]);
      });
    });

    describe("With an arrival a minute after the event's end with `date` or `either`", () => {
      it("ends nothing", () => {
        for (const end of ["date", "either"] as const) {
          const house = onVacation({ vacation: { end } });
          house.at("29T00:01", { igor: "home" });
          expect(house.at("29T00:10").calendar).toEqual(makeCalendarMemo());
        }
      });
    });

    describe("With a lost link when the event begins", () => {
      it("does not start before trackers say that the house is empty", () => {
        const house = withEvents([EVENT]);
        house.at("24T20:00", { igor: "not_home" });
        house.at("24T23:55", { link: "lost" });
        house.at("25T00:04");
        expect(house.modes).toEqual(["24T20:30 away presence"]);
        house.at("25T01:00", { link: "up" });
        expect(house.modes.slice(1)).toEqual([
          "25T00:05 home link_lost",
          "25T01:00 vacation planned",
        ]);
      });
    });

    describe("With a near-home entry", () => {
      it("Home for the pause, then Vacation again", () => {
        eachEnd((end) => {
          const house = onVacation({ vacation: { end } });
          house.at("26T10:00", { igor: "Near Home" });
          house.at("26T12:00");
          expect(house.modes).toEqual([
            STARTED,
            "26T10:00 home near_home",
            "26T10:30 vacation planned",
          ]);
        });
      });
    });

    describe("With its event deleted while it runs", () => {
      it("ends, and Away's delay counts from now", () => {
        const house = onVacation();
        house.calendar("26T10:00", []);
        expect(house.at("26T10:29").mode).toBe("vacation");
        const ended = house.at("26T10:30");
        expect(ended.emptySince).toBe(ms("2026-12-26T10:30"));
        expect(weekNow(house)).toEqual(NORMAL_WEEK);
        house.at("26T12:00");
        expect(house.modes).toEqual([STARTED, "26T10:30 home presence", "26T11:00 away presence"]);
        expect(house.state().calendar).toEqual(makeCalendarMemo());
      });
    });

    describe("With its event deleted while it runs, and another that has begun", () => {
      const SHORT = december("24T00:00", "25T00:00", "Vacation Igor");
      const MIDDLE = december("24T00:00", "28T00:00", "Vacation");
      const LONG = december("25T00:00", "30T00:00", "Vacation Yulia");
      const BEGUN = "24T08:30 vacation planned";
      /** In the Vacation of `LONG`, which took over from `SHORT`; `MIDDLE` was planned later too. */
      const inLong = (options: HouseholdOptions = {}) => {
        const house = withEvents([SHORT], options);
        house.at("24T08:00", { igor: "not_home" });
        house.calendar("24T12:00", [SHORT, MIDDLE, LONG]);
        expect(house.at("25T12:00").calendar?.event).toEqual(LONG);
        return house;
      };
      it("goes on by that one without a break, on the valves too", () => {
        eachEnd((end) => {
          const house = inLong({ vacation: { end } });
          house.calendar("26T10:00", [SHORT, MIDDLE]);
          for (const at of ["26T10:29", "26T10:30", "26T10:31"]) {
            house.at(at);
            expect(weekNow(house).sat).toEqual(points("00:00/7"));
          }
          expect(house.state().calendar).toEqual(
            makeCalendarMemo({ event: MIDDLE, startedAt: ms("2026-12-24T08:30") }),
          );
          house.at("28T00:00");
          expect(house.modes).toEqual(
            end === "arrival" ? [BEGUN] : [BEGUN, "28T00:00 home presence"],
          );
        });
      });
      it("Home forced until cleared stays", () => {
        eachEnd((end) => {
          const house = inLong({ vacation: { end }, forcedUntil: "cleared" });
          house.choose("26T09:00", "home");
          house.calendar("26T10:00", [SHORT, MIDDLE]);
          house.at("27T23:59");
          expect(house.modes).toEqual([BEGUN, "26T09:00 home forced"]);
        });
      });
      it("ignored by a person it ends, and the other one waits for an Away delay", () => {
        const house = inLong();
        house.ignore("26T10:00");
        house.at("26T12:00");
        expect(house.modes).toEqual([BEGUN, "26T10:00 home presence", "26T10:30 vacation planned"]);
        expect(house.state().calendar).toMatchObject({ event: MIDDLE, dismissed: [LONG] });
      });
    });

    describe("With a range by hand that overlaps the event that runs, and not another that has begun", () => {
      const LONG = december("24T00:00", "30T00:00", "Vacation Yulia");
      const SHORT = december("25T00:00", "28T00:00", "Vacation Igor");
      const BEGUN = "24T08:30 vacation planned";
      const inLong = (options: HouseholdOptions = {}) => {
        const house = withEvents([LONG, SHORT], options);
        house.at("24T08:00", { igor: "not_home" });
        return house;
      };
      it("goes on by that one without a break, on the valves too", () => {
        eachEnd((end) => {
          const house = inLong({ vacation: { end } });
          const state = house.plan("26T10:00", "29T00:00", "29T12:00");
          expect(state.calendar).toEqual(
            makeCalendarMemo({
              event: SHORT,
              startedAt: ms("2026-12-24T08:30"),
              dismissed: [LONG],
            }),
          );
          for (const at of ["26T10:00", "26T10:01", "26T10:30"]) {
            house.at(at);
            expect(weekNow(house).sat).toEqual(points("00:00/7"));
          }
          house.at("28T00:00");
          expect(house.modes).toEqual(
            end === "arrival" ? [BEGUN] : [BEGUN, "28T00:00 home presence"],
          );
        });
      });
      it("also without trackers, and without an Away delay", () => {
        eachEnd((end) => {
          for (const options of [{ presence: { trackers: [] } }, { away: { delayMs: 0 } }]) {
            const house = inLong({ ...options, vacation: { end } });
            house.at("26T09:59");
            const before = [...house.modes];
            house.plan("26T10:00", "29T00:00", "29T12:00");
            house.at("27T23:59");
            expect(house.modes).toEqual(before);
            expect(house.state().mode).toBe("vacation");
          }
        });
      });
      it("Home forced meanwhile stays, and once cleared the Vacation goes on by that one", () => {
        eachEnd((end) => {
          for (const until of ["change", "cleared"] as const) {
            const house = inLong({ vacation: { end } });
            house.choose("26T09:00", "home", until);
            house.plan("26T10:00", "29T00:00", "29T12:00");
            house.at("27T09:59");
            expect(house.modes).toEqual([BEGUN, "26T09:00 home forced"]);
            house.choose("27T10:00", "auto");
            expect(house.modes.at(-1)).toBe("27T10:00 vacation planned");
            expect(house.state().calendar?.event).toEqual(SHORT);
          }
        });
      });
      it("ends when a person ignored that one, or the range overlaps it too", () => {
        eachEnd((end) => {
          const ignored = withEvents([SHORT], { vacation: { end } });
          ignored.at("25T08:00", { igor: "not_home" });
          ignored.ignore("25T10:00");
          ignored.calendar("25T12:00", [LONG, SHORT]);
          ignored.plan("26T10:00", "29T00:00", "29T12:00");
          const both = inLong({ vacation: { end } });
          both.plan("26T10:00", "27T00:00", "29T12:00");
          for (const house of [ignored, both]) {
            house.at("26T12:00");
            expect(house.state().calendar?.event).toBeUndefined();
            expect(house.modes.slice(-2)).toEqual([
              "26T10:00 home presence",
              "26T10:30 away presence",
            ]);
          }
        });
      });
    });

    describe("With the calendar part of `state.json` damaged at a restart while the event runs", () => {
      const DAMAGED = { ref: BUILDER_CALENDAR, match: "Vacation", event: EVENT, started_at: -1 };
      it("no Vacation until the calendar is read, then it goes on", () => {
        eachEnd((end) => {
          const house = onVacation({ vacation: { end } });
          house.restart("25T12:00", false, DAMAGED);
          expect(house.at("25T12:04").calendar?.event).toBeUndefined();
          expect(weekNow(house)).toEqual(NORMAL_WEEK);
          house.calendar("25T12:05", [EVENT]);
          house.at("25T14:00");
          expect(house.modes).toEqual([
            STARTED,
            "25T12:00 away presence",
            "25T12:05 vacation planned",
          ]);
        });
      });
      it("without trackers the same", () => {
        const house = withEvents([EVENT], { presence: { trackers: [] } });
        house.at("25T11:59");
        house.restart("25T12:00", false, DAMAGED);
        house.calendar("25T12:05", [EVENT]);
        expect(house.modes.slice(-3)).toEqual([
          "25T00:00 vacation planned",
          "25T12:00 home untracked",
          "25T12:05 vacation planned",
        ]);
      });
    });

    describe("With its event ignored by a person while it runs, or no calendar set any more", () => {
      it("ends, and Away's delay counts from now", () => {
        const ignored = onVacation();
        ignored.ignore("26T10:00");
        expect(weekNow(ignored)).toEqual(NORMAL_WEEK);
        ignored.at("26T12:00");
        expect(ignored.modes).toEqual([
          STARTED,
          "26T10:00 home presence",
          "26T10:30 away presence",
        ]);
        const house = onVacation();
        const verdict = makeVerdict({ occupied: false });
        const unset = step(house.at("26T10:00"), verdict, house.now(), house.settings).state;
        expect(unset).toMatchObject({
          mode: "home",
          calendar: undefined,
          emptySince: ms("2026-12-26T10:00"),
        });
      });
    });

    describe("With its end moved to a day that is over", () => {
      it("ends, and the four warm hours count from now", () => {
        const house = onVacation();
        house.calendar("28T10:00", [december("25T00:00", "26T00:00")]);
        house.at("28T15:00");
        expect(house.modes).toEqual([STARTED, "28T10:00 home presence", "28T14:00 away presence"]);
      });
    });

    describe("With its event moved by a day, or made longer, while it runs", () => {
      it("goes on, to the new end", () => {
        for (const from of ["24T00:00", "25T00:00", "26T00:00"]) {
          const house = onVacation();
          house.calendar("25T10:00", [december(from, "30T00:00")]);
          house.at("30T00:00");
          expect(house.modes).toEqual([STARTED, "30T00:00 home presence"]);
        }
      });
      it("moved to tomorrow, an arrival today only stops it", () => {
        const house = onVacation();
        house.calendar("25T10:00", [december("26T00:00", "30T00:00")]);
        house.at("25T12:00", { igor: "home" });
        house.at("26T08:00", { igor: "not_home" });
        house.at("26T10:00");
        expect(house.modes.slice(1)).toEqual([
          "25T12:00 home presence",
          "26T08:30 vacation planned",
        ]);
      });
    });

    describe("With the calendar empty while Home Assistant starts, and Heatmaster started again too", () => {
      it("stays Vacation", () => {
        const house = onVacation();
        house.restart("26T10:00", true);
        house.at("26T10:01");
        house.calendar("26T10:02", []);
        house.restart("26T10:04");
        house.calendar("26T10:06", undefined);
        house.calendar("26T10:09", [EVENT]);
        const state = house.at("26T18:00");
        expect(house.modes).toEqual([STARTED]);
        expect(state.calendar).toEqual(
          makeCalendarMemo({ event: EVENT, startedAt: ms("2026-12-25T08:30") }),
        );
      });
    });

    describe("With a range by hand after the event, saved while it runs", () => {
      it("leaves the Vacation, and the range runs in its turn", () => {
        const house = onVacation();
        house.plan("26T10:00", "30T00:00", "31T00:00");
        house.at("31T05:00");
        expect(house.modes).toEqual([
          STARTED,
          "29T00:00 home presence",
          "29T04:00 away presence",
          "30T00:00 vacation planned",
          "31T00:00 home presence",
          "31T04:00 away presence",
        ]);
      });
    });

    describe("With a range by hand past its end with `arrival`, and an event that starts meanwhile", () => {
      it("an arrival ends the range, and on the event's first day only stops the event", () => {
        const house = withEvents([EVENT], {
          vacation: { end: "arrival" },
        });
        house.plan("24T07:10", "24T09:00", "24T18:00");
        house.at("24T08:00", { igor: "not_home" });
        const both = house.at("25T10:00");
        expect(both.planned).toBeDefined();
        expect(both.calendar?.startedAt).toBe(EVENT.from);
        const home = house.at("25T11:00", { igor: "home" });
        expect(home).toMatchObject({ mode: "home", planned: undefined });
        expect(home.calendar).toEqual(makeCalendarMemo({ event: EVENT }));
        expect(weekNow(house)).toEqual(NORMAL_WEEK);
      });
    });

    describe("With two events that overlap, touch or lie one inside the other", () => {
      const FIRST = december("25T00:00", "28T00:00", "Vacation Igor");
      const yulia = (from: string): CalendarEvent => december(from, "31T00:00", "Vacation Yulia");
      const PAIRS = [
        [FIRST, yulia("26T00:00")],
        [FIRST, yulia("28T00:00")],
        [december("25T00:00", "31T00:00"), december("26T00:00", "28T00:00", "Vacation Yulia")],
        [december("25T00:00", "28T00:00"), december("25T00:00", "31T00:00", "Vacation Yulia")],
      ];
      const UNTRACKED = { presence: { trackers: [] } };
      const eachPair = (check: (end: VacationEnd, events: CalendarEvent[]) => void): void => {
        eachEnd((end) => {
          for (const events of PAIRS) check(end, events);
        });
      };
      /** The same Vacation still, begun on the 25th, and frost on the valves now. */
      const expectNoBreak = (house: ReturnType<typeof household>): void => {
        const { calendar, emptySince } = house.state();
        expect(house.modes).toEqual([STARTED]);
        expect(calendar?.startedAt).toBe(ms("2026-12-25T08:30"));
        expect(calendar?.event?.until).toBe(ms("2026-12-31T00:00"));
        expect(emptySince).toBe(ms("2026-12-25T08:00"));
      };
      it("the Vacation goes on without a break, and ends with the last one", () => {
        eachPair((end, events) => {
          const house = onVacation({ vacation: { end } }, events);
          house.at("28T00:00");
          expectNoBreak(house);
          house.at("30T23:59");
          expectNoBreak(house);
          house.at("31T04:10");
          const over = ["31T00:00 home presence", "31T04:00 away presence"];
          expect(house.modes).toEqual(end === "arrival" ? [STARTED] : [STARTED, ...over]);
        });
      });
      it("also without trackers", () => {
        eachPair((end, events) => {
          const house = withEvents(events, { ...UNTRACKED, vacation: { end } });
          house.at("31T01:00");
          expect(house.modes.slice(1)).toEqual([
            "25T00:00 vacation planned",
            "31T00:00 home untracked",
          ]);
        });
      });
      it("Home forced until cleared stays, with trackers and without", () => {
        eachPair((end, events) => {
          for (const presence of [{}, UNTRACKED.presence]) {
            const options = { presence, vacation: { end }, forcedUntil: "cleared" } as const;
            const house = withEvents(events, options);
            house.at("25T08:00", { igor: "not_home" });
            house.choose("25T12:00", "home");
            const { emptySince } = house.state();
            const state = house.at("30T23:59");
            expect(house.modes.at(-1)).toBe("25T12:00 home forced");
            expect(state.emptySince).toBe(emptySince);
          }
        });
      });
      it("the valves have the Vacation past the first one's end before it comes", () => {
        for (const end of ["date", "either"] as const) {
          for (const events of PAIRS) {
            const house = onVacation({ vacation: { end } }, events);
            const until = ms("2026-12-31T00:00");
            const spans = [{ from: ms("2026-12-25T08:30"), until }];
            for (const at of ["27T23:59", "28T00:00", "28T00:01"]) {
              house.at(at);
              expect(
                vacationSpans(house.state(), house.settings, house.now().epochMilliseconds),
              ).toEqual(spans);
            }
          }
        }
      });
      it("goes on through a restart of Home Assistant at that moment, and of Heatmaster too", () => {
        eachPair((end, events) => {
          const ofHa = onVacation({ vacation: { end } }, events);
          ofHa.calendar("27T23:57", undefined);
          ofHa.calendar("27T23:59", []);
          ofHa.calendar("28T00:06", events);
          ofHa.at("28T12:00");
          expectNoBreak(ofHa);
          const unread = onVacation({ vacation: { end } }, events);
          unread.calendar("27T23:57", undefined);
          unread.calendar("28T00:06", []);
          unread.calendar("28T00:12", events);
          unread.at("28T12:00");
          expectNoBreak(unread);
          const ofBoth = onVacation({ vacation: { end } }, events);
          ofBoth.restart("27T23:58", true);
          ofBoth.calendar("28T00:05", events);
          ofBoth.at("28T12:00");
          expectNoBreak(ofBoth);
        });
      });
      it("Home forced until cleared stays through such a restart", () => {
        eachPair((end, events) => {
          const house = onVacation({ vacation: { end }, forcedUntil: "cleared" }, events);
          house.choose("25T12:00", "home");
          house.restart("27T23:58", true);
          house.calendar("28T00:05", events);
          house.at("30T23:59");
          expect(house.modes).toEqual([STARTED, "25T12:00 home forced"]);
        });
      });
      it("of three it lasts to the end of the last one, also when the calendar cannot be read any more", () => {
        eachEnd((end) => {
          const second = december("26T00:00", "29T00:00", "Vacation Yulia");
          const third = december("27T00:00", "31T00:00", "Vacation Rome");
          const house = onVacation({ vacation: { end } }, [FIRST, second, third]);
          house.calendar("25T12:00", undefined);
          house.at("28T12:00");
          expectNoBreak(house);
          house.at("30T23:59");
          expectNoBreak(house);
          house.at("31T00:00");
          expect(house.modes.slice(1)).toEqual(end === "arrival" ? [] : ["31T00:00 home presence"]);
        });
      });
      it("an arrival before the first one's end drops both", () => {
        const house = onVacation({}, [FIRST, yulia("26T00:00")]);
        expect(house.at("27T12:00", { igor: "home" }).calendar).toEqual(
          makeCalendarMemo({ arrivedAt: ms("2026-12-27T12:00") }),
        );
      });
      it("an arrival after the first one's end ends the Vacation for good", () => {
        const house = onVacation({}, [FIRST, yulia("26T00:00")]);
        house.at("28T00:01", { igor: "home" });
        house.at("28T10:00", { igor: "not_home" });
        house.at("30T00:00");
        expect(house.modes.slice(0, 3)).toEqual([
          STARTED,
          "28T00:01 home presence",
          "28T10:30 away presence",
        ]);
        expect(house.state().calendar?.event).toBeUndefined();
      });
    });

    describe("With an event that begins only after the one that ran", () => {
      it("ends at the first one's end with `date`, and starts once the house has been empty for the Away delay", () => {
        const second = december("29T06:00", "31T00:00", "Vacation Yulia");
        const house = onVacation({}, [EVENT, second]);
        house.at("29T08:00");
        expect(house.modes).toEqual([
          STARTED,
          "29T00:00 home presence",
          "29T04:00 away presence",
          "29T06:00 vacation planned",
        ]);
      });
    });

    describe("With `arrival`, a trip that ended on the 28th, one that starts that day, and somebody home from 10:00 to 14:00", () => {
      it("the second one runs from 14:30", () => {
        for (const from of ["28T00:00", "28T08:00"]) {
          const trips = [
            december("25T00:00", "28T00:00"),
            december(from, "31T00:00", "Vacation B"),
          ];
          const house = onVacation({ vacation: { end: "arrival" } }, trips);
          house.at("28T10:00", { igor: "home" });
          house.at("28T14:00", { igor: "not_home" });
          house.at("28T16:00");
          expect(house.modes).toEqual([
            STARTED,
            "28T10:00 home presence",
            "28T14:30 vacation planned",
          ]);
        }
      });
    });

    describe("With an event from 00:00 and an arrival at 23:59 that day", () => {
      it("only stops it", () => {
        const house = onVacation();
        house.at("25T23:59", { igor: "home" });
        house.at("26T08:00", { igor: "not_home" });
        house.at("26T10:00");
        expect(house.modes).toEqual([
          STARTED,
          "25T23:59 home presence",
          "26T08:30 vacation planned",
        ]);
      });
    });

    describe("With an event from 23:50 and a visit at 00:05", () => {
      const LATE = december("25T23:50", "29T00:00");
      const visited = (at: string, gone: string) => {
        const house = withEvents([LATE]);
        house.at("25T22:00", { igor: "not_home" });
        house.at(at, { igor: "home" });
        house.at(gone, { igor: "not_home" });
        house.at("26T16:00");
        return house.modes.slice(2);
      };
      it("only stops it", () => {
        expect(visited("26T00:05", "26T00:20")).toEqual([
          "26T00:05 home presence",
          "26T00:50 vacation planned",
        ]);
      });
      it("ends it for good from 12 hours after its start on", () => {
        expect(visited("26T11:49", "26T12:00")).toEqual([
          "26T11:49 home presence",
          "26T12:30 vacation planned",
        ]);
        expect(visited("26T11:50", "26T12:00")).toEqual([
          "26T11:50 home presence",
          "26T12:30 away presence",
        ]);
      });
    });

    describe("With two restarts of Home Assistant, each with one empty list", () => {
      it("stays Vacation", () => {
        const house = onVacation();
        house.calendar("26T10:00", undefined);
        house.calendar("26T10:02", []);
        house.calendar("26T10:20", undefined);
        house.calendar("26T10:22", []);
        house.calendar("26T10:30", [EVENT]);
        house.at("26T18:00");
        expect(house.modes).toEqual([STARTED]);
      });
    });

    describe("With people at home whom no tracker reported when it started", () => {
      it("ends in the step in which one of them does", () => {
        const house = withEvents([EVENT]);
        house.at("25T08:00", { igor: "unavailable" });
        house.at("26T10:00", { igor: "home" });
        expect(house.modes).toEqual(["25T08:30 vacation planned", "26T10:00 home presence"]);
      });
    });
  });

  describe("vacationSpans (calendar)", () => {
    const EVENT = december("25T00:00", "28T00:00");
    const started = ms("2026-12-25T08:30");
    const spansOf = (house: ReturnType<typeof household>) =>
      vacationSpans(house.state(), house.settings, house.now().epochMilliseconds);
    const houseWith = (end: VacationEnd) => {
      const house = household({ vacation: { end, calendar: BUILDER_CALENDAR } });
      house.calendar("24T07:05", [EVENT]);
      return house;
    };

    describe("With an event that has not started its Vacation", () => {
      it("gives none for it", () => {
        for (const end of VACATION_ENDS) {
          const house = houseWith(end);
          expect(spansOf(house)).toEqual([]);
          house.at("25T08:10", { igor: "not_home" });
          expect([spansOf(house), weekNow(house)]).toEqual([[], NORMAL_WEEK]);
        }
      });
    });

    describe("With one that has", () => {
      const running = (end: VacationEnd) => {
        const house = houseWith(end);
        house.at("25T08:00", { igor: "not_home" });
        house.at("25T10:00");
        return house;
      };
      it("gives a span to its end, or an open one with `arrival`", () => {
        for (const end of ["date", "either"] as const) {
          expect(spansOf(running(end))).toEqual([{ from: started, until: EVENT.until }]);
        }
        expect(spansOf(running("arrival"))).toEqual([{ from: started, until: undefined }]);
      });
      it("keeps it for the two minutes after its end, as a range by hand", () => {
        const house = running("date");
        house.at("28T00:01");
        expect(spansOf(house)).toEqual([{ from: started, until: EVENT.until }]);
        house.at("28T00:02");
        expect(spansOf(house)).toEqual([]);
      });
      it("starts it at the end of a pause, whatever `vacation.end` says", () => {
        for (const end of VACATION_ENDS) {
          const house = running(end);
          house.at("25T12:00", { igor: "Near Home" });
          const until = end === "arrival" ? undefined : EVENT.until;
          expect(spansOf(house)).toEqual([{ from: ms("2026-12-25T12:30"), until }]);
        }
      });
      it("gives none while a keep-home entity or a forced Home suspends it", () => {
        const kept = running("date");
        kept.at("25T12:00", { guests: true });
        const forced = running("date");
        forced.choose("25T12:00", "home");
        expect([spansOf(kept), spansOf(forced)]).toEqual([[], []]);
      });
      it("gives a later range by hand beside it", () => {
        const house = running("date");
        house.plan("25T12:00", "29T00:00", "30T00:00");
        expect(spansOf(house)).toEqual([
          { from: ms("2026-12-29T00:00"), until: ms("2026-12-30T00:00") },
          { from: started, until: EVENT.until },
        ]);
      });
      it("gives none once somebody is home", () => {
        const house = running("arrival");
        house.at("25T12:00", { igor: "home" });
        expect([spansOf(house), weekNow(house)]).toEqual([[], NORMAL_WEEK]);
      });
    });
  });

  describe("houseStep (properties)", () => {
    const place = fc.constantFrom("home", "not_home", "not_home", "Near Home", "unavailable");
    const maybe = <T>(value: fc.Arbitrary<T>, freq = 2): fc.Arbitrary<T | undefined> =>
      fc.option(value, { nil: undefined, freq });
    /** Seconds to the next step: ticks, waits about as long as the delays, and long absences. */
    const seconds = fc.oneof(
      { weight: 3, arbitrary: fc.integer({ min: 1, max: 180 }) },
      { weight: 4, arbitrary: fc.integer({ min: 5 * 60, max: 45 * 60 }) },
      { weight: 1, arbitrary: fc.integer({ min: 3600, max: 30 * 3600 }) },
    );
    const choice = fc.constantFrom<HouseChoice>("home", "away", "vacation", "auto", "auto");
    /** Minutes from now to a range's start, and its length; undefined clears the range. */
    const rangeAhead = maybe(
      fc.record({
        fromMin: fc.integer({ min: -90, max: 180 }),
        lengthMin: fc.oneof(
          fc.integer({ min: 1, max: 120 }),
          fc.integer({ min: 120, max: 3 * 24 * 60 }),
        ),
      }),
      4,
    );
    /** An event of the calendar: minutes from now to its start, its length and its title. */
    const eventAhead = fc.record({
      fromMin: fc.integer({ min: -24 * 60, max: 24 * 60 }),
      lengthMin: fc.oneof(
        fc.integer({ min: 1, max: 12 * 60 }),
        fc.integer({ min: 24 * 60, max: 9 * 24 * 60 }),
      ),
      title: fc.constantFrom("Vacation", "Vacation", "Vacation Igor", "Dentist"),
    });
    const move = fc.record({
      seconds,
      /** The clock goes back by the seconds instead. */
      back: fc.integer({ min: 0, max: 19 }).map((n) => n === 0),
      igor: maybe(place),
      yulia: maybe(place),
      guests: maybe(fc.boolean(), 8),
      link: maybe(fc.constantFrom("up", "up", "lost"), 5),
      restart: fc.integer({ min: 0, max: 14 }).map((n) => n === 0),
      choose: maybe(choice, 8),
      /** The rule sent with the mode; undefined: the setting's. */
      until: maybe(fc.constantFrom<ForcedUntil>("change", "cleared"), 2),
      plan: maybe(fc.record({ range: rangeAhead }), 6),
      /** The calendar holds these events from now on. */
      events: maybe(fc.array(eventAhead, { maxLength: 3 }), 8),
      /** What the calendar's entity shows; the link reads it in each step in which it is available. */
      calendar: fc.constantFrom("available", "available", "available", "unavailable"),
      ignore: fc.integer({ min: 0, max: 19 }).map((n) => n === 0),
      /** Seconds from the end of the saved range or event, when ahead: the time goes there instead. */
      toEnd: maybe(fc.constantFrom(-60, -1, 0, 1, 60, 119, 120, 121), 4),
    });
    type Move = typeof move extends fc.Arbitrary<infer T> ? T : never;
    const moves = (constraints: Partial<Move> = {}): fc.Arbitrary<readonly Move[]> =>
      fc
        .array(move, { minLength: 20, maxLength: 80, size: "max" })
        .map((list) => list.map((item) => ({ ...item, ...constraints })));
    /** The same, mostly with one range by hand from the start on, for two days or longer. */
    const trips = fc.oneof(
      { weight: 1, arbitrary: moves({ back: false }) },
      {
        weight: 3,
        arbitrary: fc
          .tuple(
            moves({ back: false, plan: undefined, toEnd: undefined }),
            fc.record({
              fromMin: fc.integer({ min: 0, max: 180 }),
              lengthMin: fc.integer({ min: 2 * 24 * 60, max: 9 * 24 * 60 }),
            }),
          )
          .map(([list, range]) =>
            list.map((item, i) =>
              i === 0 ? { ...item, choose: undefined, plan: { range } } : item,
            ),
          ),
      },
    );
    /** The same with no range by hand, mostly with one long event from the start on. */
    const calendarTrips = fc.oneof(
      { weight: 1, arbitrary: moves({ plan: undefined, back: false }) },
      {
        weight: 3,
        arbitrary: fc
          .tuple(
            moves({ back: false, plan: undefined, events: undefined, ignore: false }),
            eventAhead.map((ahead) => ({
              ...ahead,
              title: "Vacation" as const,
              lengthMin: 5 * 24 * 60,
            })),
          )
          .map(([list, ahead]) =>
            list.map((item, i) => (i === 0 ? { ...item, events: [ahead] } : item)),
          ),
      },
    );
    /**
     * A vacation of a few hours, by hand or by an event in a house that empties as it begins, a Home
     * until cleared set while it runs, and moves past its end that give no command.
     */
    const stays = fc
      .record({
        byHand: fc.boolean(),
        list: moves({ back: false, choose: undefined, plan: undefined, events: undefined }),
        lengthMin: fc.integer({ min: 100, max: 8 * 60 }),
        /** Longer than any Away delay, and shorter than the vacation. */
        afterMin: fc.integer({ min: 61, max: 90 }),
      })
      .map(({ byHand, list, lengthMin, afterMin }): readonly Move[] => {
        const quiet = { guests: false, link: undefined, restart: false, ignore: false } as const;
        const away = { igor: "not_home", yulia: "not_home", toEnd: undefined } as const;
        const range = { fromMin: 0, lengthMin };
        const event = { ...range, title: "Vacation" as const };
        const start = byHand ? { plan: { range } } : { events: [event] };
        return list.map((item, i): Move => {
          const calm: Move = { ...item, ...quiet, ...away, calendar: "available" };
          if (i === 0) return { ...calm, ...start };
          if (i === 1) return { ...calm, seconds: afterMin * 60 };
          if (i === 2) return { ...calm, seconds: 60, choose: "home", until: "cleared" };
          return { ...item, ignore: false };
        });
      });
    const minutesOf = (...values: readonly number[]) =>
      fc.constantFrom(...values).map((n) => n * MINUTE_MS);
    const arbSettings: fc.Arbitrary<HouseModeSettings> = fc.record({
      presence: fc.record({
        trackers: fc.constantFrom([IGOR, YULIA], [IGOR, YULIA], [IGOR, YULIA], [IGOR], []),
        homeZones: fc.constant(["ha:zone.home"]),
        nearZones: fc.constantFrom([NEAR], []),
        keepHome: fc.constant([KEEP]),
        unreporting: fc.constantFrom("ignore", "home", "away"),
      }),
      away: fc.record({
        delayMs: minutesOf(0, 10, 30, 60),
        quietHours: maybe(fc.constant(QUIET_NIGHT.away.quietHours), 2),
        target: fc.constant(SETTINGS.away.target),
        notify: fc.boolean(),
        endDelayMs: minutesOf(0, 15, 30),
      }),
      vacation: fc.record({
        afterAwayMs: maybe(minutesOf(60, 24 * 60), 4),
        target: fc.constant(SETTINGS.vacation.target),
        end: fc.constantFrom(...VACATION_ENDS),
        calendar: maybe(fc.constant(BUILDER_CALENDAR), 2),
        calendarMatch: fc.constant("vacation"),
      }),
      forcedUntil: fc.constantFrom("change", "cleared"),
    });

    /** What each step of a run gives: the house before and after it, and what the step read. */
    type RunStep = Readonly<{
      before: HouseState;
      input: PresenceInput;
      now: Temporal.ZonedDateTime;
      verdict: PresenceVerdict;
      result: ReturnType<typeof houseStep>;
      reading: CalendarReading | undefined;
      command:
        | { choice: HouseChoice; rule: ForcedUntil }
        | { range: PlannedVacation | undefined }
        | undefined;
      restart: boolean;
      back: boolean;
    }>;
    const clamped = (house: HouseState, nowMs: number): HouseState =>
      clampThermostatState({ ...EMPTY_THERMOSTAT_STATE, house }, nowMs).house;

    /** Runs the moves; a command comes before the step of its move, as in Heatmaster. */
    function runMoves(
      settings: HouseModeSettings,
      list: readonly Move[],
      each: (run: RunStep) => void,
    ): void {
      const link = makeLink();
      let house = HOME;
      let now = wall(START);
      let started = false;
      let events: readonly CalendarEvent[] = [];
      for (const item of list) {
        const until = house.planned?.until ?? house.calendar?.event?.until ?? 0;
        const end = until + (item.toEnd ?? 0) * 1000;
        if (item.back) now = now.subtract({ seconds: item.seconds });
        else if (item.toEnd !== undefined && end > now.epochMilliseconds) {
          now = now.add({ milliseconds: end - now.epochMilliseconds });
        } else now = now.add({ seconds: item.seconds });
        const nowMs = now.epochMilliseconds;
        const back = started ? "up" : undefined;
        link.change({ ...item, link: item.restart ? "starting" : (item.link ?? back) }, nowMs);
        started = item.restart;
        const input = link.input();
        if (item.restart) house = restarted(house);
        const before = clamped(house, nowMs);
        const minute = Math.ceil(nowMs / MINUTE_MS) * MINUTE_MS;
        let command: RunStep["command"];
        let given = before;
        if (item.choose !== undefined) {
          const chosen = item.choose;
          given = commanded(settings, before, input, now, (w) =>
            houseModeCommand(w, chosen, item.until),
          );
          command = { choice: chosen, rule: given.forced?.rule ?? settings.forcedUntil };
        } else if (item.plan !== undefined) {
          const { range } = item.plan;
          const from = minute + (range?.fromMin ?? 0) * MINUTE_MS;
          const until = Math.max(from, minute) + (range?.lengthMin ?? 0) * MINUTE_MS;
          const saved = range === undefined ? undefined : { from, until };
          command = { range: saved };
          given = commanded(settings, before, input, now, (w) => vacationCommand(w, saved));
        } else if (item.ignore) {
          const event = before.calendar?.event;
          if (event !== undefined) {
            given = commanded(settings, before, input, now, (w) => ignoreEventCommand(w, event));
          }
        }
        events =
          item.events?.map(({ fromMin, lengthMin, title }) => {
            const from = minute + fromMin * MINUTE_MS;
            return { title, from, until: from + lengthMin * MINUTE_MS };
          }) ?? events;
        const reading: CalendarReading | undefined = item.restart
          ? undefined
          : { ref: BUILDER_CALENDAR, state: item.calendar, readAt: nowMs, events };
        const { verdict, memo } = presenceStep(settings.presence, input, given.presence, nowMs);
        const { calendar: taken, planned } = given;
        const calendar = calendarStep(taken, reading, settings.vacation, planned, now);
        const result = houseStep(given, verdict, memo, calendar, settings, now);
        house = result.state;
        each({
          before,
          input,
          now,
          verdict,
          reading,
          result,
          command,
          restart: item.restart,
          back: item.back,
        });
      }
    }

    describe("Over random presence, clocks and settings", () => {
      fcTest.prop([arbSettings, moves()])(
        "with `date`, no near zones, no delay and `ignore`, gives what the step of 0.12.0 gives, until a range ends on its date in a house that stays Home after it",
        (any, list) => {
          const settings: HouseModeSettings = {
            ...any,
            presence: { ...any.presence, nearZones: [], unreporting: "ignore" },
            away: { ...any.away, endDelayMs: 0 },
            vacation: { ...any.vacation, end: "date", calendar: undefined },
          };
          const none = {
            goneSince: undefined,
            arrivedAt: undefined,
            returnedAt: undefined,
            paused: undefined,
            warmUntil: undefined,
            calendar: undefined,
          };
          const { goneSince, arrivedAt, returnedAt, paused, warmUntil, calendar, ...start } = HOME;
          expect({ goneSince, arrivedAt, returnedAt, paused, warmUntil, calendar }).toEqual(none);
          let old = start as HouseStateOf012;
          let outlasted = false;
          runMoves(settings, list, ({ input, now, verdict, result, command, restart }) => {
            if (outlasted) return;
            const nowMs = now.epochMilliseconds;
            old = clamped(
              { ...(restart ? restarted({ ...old, ...none }) : old), ...none },
              nowMs,
            ) as HouseStateOf012;
            if (command !== undefined && "choice" in command) {
              const { choice: mode, rule } = command;
              const { occupied } = verdict;
              old = houseForced(
                old,
                mode === "auto" ? undefined : { mode, at: nowMs, rule, occupied },
              );
            } else if (command !== undefined) {
              old = housePlanned(old, command.range, nowMs);
            }
            const seen = presenceStep(settings.presence, input, old.presence, nowMs);
            const expected = houseStepOf012(old, seen.verdict, seen.memo, settings, now);
            const { forced, planned } = old;
            old = expected.state;
            // H24: at the end of a range 0.12.0 dropped a Home until cleared too. From there on
            // the two houses differ.
            if (forced?.mode === "home" && forced.rule === "cleared" && old.forced === undefined) {
              expect(nowMs).toBeGreaterThanOrEqual(planned?.until ?? Infinity);
              expect(result.state).toMatchObject({ mode: "home", reason: "forced", forced });
              outlasted = true;
              return;
            }
            // 0.12.0 had no warm hours after a range that ended on its date in an empty house.
            if (result.state.warmUntil !== undefined) {
              const until = planned?.until ?? Infinity;
              expect(nowMs).toBeGreaterThanOrEqual(until);
              expect(result.state.warmUntil).toBe(until + 4 * HOUR_MS);
              outlasted = true;
              return;
            }
            expect(result.state).toEqual({ ...old, ...none });
            expect(result.notice).toBe(expected.notice);
            expect(vacationSpans(result.state, settings, nowMs)).toEqual(
              vacationSpansOf012(old, nowMs),
            );
            const saved = thermostatStateToRaw({ ...EMPTY_THERMOSTAT_STATE, house: result.state });
            expect(Object.keys(saved.house as object)).not.toEqual(
              expect.arrayContaining([
                expect.stringMatching(
                  /^(gone_since|arrived_at|returned_at|paused|warm_until|calendar)$/,
                ),
              ]),
            );
          });
        },
      );

      fcTest.prop([arbSettings, moves({ choose: undefined, plan: undefined, back: false })])(
        "with no force and no range, a house with a reporting tracker at home for longer than the end delay is Home",
        (settings, list) => {
          let homeSince: number | undefined;
          runMoves(settings, list, ({ now, verdict, result }) => {
            const nowMs = now.epochMilliseconds;
            homeSince = verdict.homeReported ? (homeSince ?? nowMs) : undefined;
            if (homeSince === undefined || nowMs - homeSince < settings.away.endDelayMs) return;
            expect(result.state.mode).toBe("home");
          });
        },
      );

      fcTest.prop([arbSettings, moves()])(
        "a forced Home gives neither Away nor Vacation",
        (settings, list) => {
          runMoves(settings, list, ({ now, result: { state } }) => {
            if (state.forced?.mode !== "home") return;
            expect(state.mode).toBe("home");
            expect(vacationSpans(state, settings, now.epochMilliseconds)).toEqual([]);
          });
        },
      );

      const anyOrStays = fc.oneof(
        { weight: 1, arbitrary: fc.oneof(moves(), trips, calendarTrips) },
        { weight: 3, arbitrary: stays },
      );
      fcTest.prop([arbSettings, anyOrStays])(
        "a mode forced until it is cleared ends only by hand",
        (any, list) => {
          const settings: HouseModeSettings = {
            ...any,
            vacation: { ...any.vacation, calendar: BUILDER_CALENDAR },
          };
          runMoves(settings, list, ({ before, command, result: { state } }) => {
            if (before.forced?.rule !== "cleared") return;
            if (command !== undefined && "choice" in command) return;
            expect(state.forced).toEqual(before.forced);
            expect([state.mode, state.reason]).toEqual([before.forced.mode, "forced"]);
          });
        },
      );

      fcTest.prop([arbSettings, fc.oneof(trips, calendarTrips)])(
        "Home never goes with a Vacation span that covers now",
        (settings, list) => {
          runMoves(settings, list, ({ now, result: { state } }) => {
            if (state.mode !== "home") return;
            const nowMs = now.epochMilliseconds;
            const covering = vacationSpans(state, settings, nowMs).filter(
              ({ from, until }) => from <= nowMs && (until === undefined || nowMs < until),
            );
            expect(covering).toEqual([]);
          });
        },
      );

      fcTest.prop([arbSettings, fc.constantFrom("either", "arrival"), minutesOf(30, 60), trips])(
        "nobody is reported home for longer than 30 minutes in an `either` or `arrival` range that began before they arrived",
        (any, end, delayMs, list) => {
          const settings: HouseModeSettings = {
            ...any,
            away: { ...any.away, delayMs },
            vacation: { ...any.vacation, end },
          };
          let empty = false;
          let arrivedAt: number | undefined;
          runMoves(settings, list, ({ now, verdict, result: { state } }) => {
            const nowMs = now.epochMilliseconds;
            if (verdict.homeReported) {
              if (empty) arrivedAt = nowMs;
              empty = false;
            } else if (verdict.reporting > 0) {
              empty = true;
              arrivedAt = undefined;
            }
            const { planned } = state;
            if (!verdict.homeReported || arrivedAt === undefined || planned === undefined) return;
            if (arrivedAt < planned.from) return;
            if (nowMs - arrivedAt > 30 * MINUTE_MS) {
              expect(rangeRuns(planned, end, verdict, nowMs)).toBe(false);
            }
          });
        },
      );

      fcTest.prop([arbSettings, calendarTrips])(
        "nobody is reported home in the Vacation of an event, and it runs only in a house that was empty for the Away delay",
        (any, list) => {
          const settings: HouseModeSettings = {
            ...any,
            vacation: { ...any.vacation, calendar: BUILDER_CALENDAR },
          };
          runMoves(settings, list, ({ now, verdict, before, result: { state } }) => {
            const { startedAt, event } = state.calendar ?? {};
            if (startedAt === undefined || event === undefined) return;
            // Without `arrival` it stays for the two minutes after its end, for the valves only.
            const over = now.epochMilliseconds >= event.until;
            if (over && settings.vacation.end !== "arrival") return;
            expect(verdict.homeReported).toBe(false);
            if (before.calendar?.startedAt !== undefined) return;
            expect(startedAt).toBe(now.epochMilliseconds);
            expect(["trackers", "untracked"]).toContain(verdict.reason);
            if (!verdict.tracked) return;
            const { delayMs } = settings.away;
            expect(state.emptySince).toBeLessThanOrEqual(startedAt - delayMs);
          });
        },
      );

      fcTest.prop([arbSettings, moves()])(
        "a second step at the same instant changes nothing",
        (settings, list) => {
          runMoves(settings, list, ({ input, now, before, reading, result: { state } }) => {
            const { verdict, memo } = presenceStep(
              settings.presence,
              input,
              state.presence,
              now.epochMilliseconds,
            );
            // An event that ended or stopped makes room for another, which a second step takes.
            const { event, startedAt } = state.calendar ?? {};
            const { calendar } = before;
            if (event === undefined && calendar?.event !== undefined) return;
            if (startedAt === undefined && calendar?.startedAt !== undefined) return;
            const again = calendarStep(
              state.calendar,
              reading,
              settings.vacation,
              state.planned,
              now,
            );
            expect(houseStep(state, verdict, memo, again, settings, now).state).toBe(state);
          });
        },
      );
    });
  });
});

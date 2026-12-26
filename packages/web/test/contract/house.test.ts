import { fc, test as fcTest } from "@fast-check/vitest";
import {
  INITIAL_HOUSE_STATE,
  WARM_AFTER_VACATION_MS,
  houseStep,
  seasonsAndModesToRaw,
  validateConfig,
  warmEndsAt,
} from "@heatmaster/core";
import type { CalendarEvent, HouseState, PresenceVerdict } from "@heatmaster/core";
import { describe, expect } from "vitest";
import { eventStart, followsHome } from "../../src/panel/house-notes.ts";
import { stateView } from "../builders.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Every time here is on a quarter of an hour, and so is every step of the core's house. */
const QUARTER_MS = 15 * MINUTE_MS;

const ZONES = ["Europe/Amsterdam", "America/New_York", "America/Havana", "Asia/Kolkata"] as const;

const NOBODY: PresenceVerdict = {
  tracked: true,
  occupied: false,
  reason: "trackers",
  home: [],
  reporting: 1,
  latestChangeAt: undefined,
  trackers: [{ ref: "ha:person.ada", status: "away", countsHome: false }],
  keepHome: [],
  entered: false,
  homeReported: false,
  silentAtHome: false,
  lastLeftAt: undefined,
};

type Range = Readonly<{ from: number; until: number }>;
type Case = Readonly<{
  timeZone: string;
  delay_min: number;
  after_away_h: number | "off";
  quiet_hours: Readonly<{ from: string; to: string }> | undefined;
  /** What comes next, from the end of the Vacation that is over. */
  planned: Range | undefined;
  event: Range | undefined;
}>;

const zoned = (at: number, timeZone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone);

const shifted = (range: Range, by: number): Range => ({
  from: range.from + by,
  until: range.until + by,
});

const eventOf = (range: Range): CalendarEvent => ({ title: "Trip", ...range });

/** The core's house, empty, once a Vacation by hand has ended on its date, with what comes next. */
function afterVacation(over: number, { planned, event }: Case, config: Config): HouseState {
  const { state } = houseStep(
    {
      ...INITIAL_HOUSE_STATE,
      mode: "vacation",
      reason: "planned",
      emptySince: over - DAY_MS,
      planned: { from: over - DAY_MS, until: over },
    },
    NOBODY,
    undefined,
    undefined,
    config.settings.houseModes,
    zoned(over, config.settings.timezone ?? "UTC"),
  );
  return {
    ...state,
    planned: planned && shifted(planned, over),
    calendar: event && {
      ref: "ha:calendar.family",
      match: "Trip",
      event: eventOf(shifted(event, over)),
      startedAt: undefined,
      missedAt: undefined,
      next: undefined,
      arrivedAt: undefined,
      dismissed: [],
    },
  };
}

type Config = ReturnType<typeof validateConfig>;

const configOf = ({ timeZone, delay_min, after_away_h, quiet_hours }: Case): Config =>
  validateConfig({
    settings: {
      timezone: timeZone,
      house_modes: {
        away: { delay_min, ...(quiet_hours === undefined ? {} : { quiet_hours }) },
        vacation: { after_away_h },
      },
    },
  });

/** The mode that the core's house leaves Home for, and when, stepped with nobody coming home. */
function leavesHome(start: HouseState, from: number, config: Config): object {
  const { houseModes, timezone = "UTC" } = config.settings;
  let state = start;
  for (let at = from; at <= from + 3 * DAY_MS; at += QUARTER_MS) {
    const now = zoned(at, timezone);
    ({ state } = houseStep(state, NOBODY, undefined, state.calendar, houseModes, now));
    if (state.mode !== "home") return { mode: state.mode, at };
  }
  throw new Error("the house stays Home");
}

/** Whether the clock shows this time once on the day of the instant and on the next one. */
function shownOnce(time: string, at: number, timeZone: string): boolean {
  const today = zoned(at, timeZone).toPlainDate();
  return [today, today.add({ days: 1 })].every((day) => {
    const local = day.toPlainDateTime(Temporal.PlainTime.from(time));
    const [earlier, later] = (["earlier", "later"] as const).map(
      (disambiguation) => local.toZonedDateTime(timeZone, { disambiguation }).epochMilliseconds,
    );
    return earlier === later;
  });
}

/**
 * Instants when a Vacation ends: any, and those whose warm hours end where the clock changes, at
 * one of the `times` of that day, or at midnight or a quarter before it, and `near` each of them.
 */
function endings(
  any: number,
  near: number,
  times: readonly string[],
  timeZone: string,
): readonly number[] {
  const first = zoned(any, timeZone).getTimeZoneTransition("next");
  const turns = [first, first?.getTimeZoneTransition("next")].flatMap((change) =>
    change
      ? [
          change,
          change.startOfDay().subtract({ minutes: 15 }),
          ...["00:00", ...times].map((plainTime) =>
            change.toPlainDate().toZonedDateTime({ timeZone, plainTime }),
          ),
        ]
      : [],
  );
  return [
    any,
    ...turns
      .map((turn) => turn.epochMilliseconds - WARM_AFTER_VACATION_MS)
      .flatMap((over) => [over, over + near]),
  ];
}

const quarters = (min: number, max: number) =>
  fc.integer({ min: min * 4, max: max * 4 }).map((n) => n * QUARTER_MS);
const range = (min: number) =>
  fc
    .record({ from: quarters(min, 30), length: quarters(0.25, 48) })
    .map(({ from, length }) => ({ from, until: from + length }));
const time = quarters(0, 23.75).map((ms) => new Date(ms).toISOString().slice(11, 16));
const maybe = <T>(one: fc.Arbitrary<T>) => fc.option(one, { nil: undefined, freq: 2 });

const CASE: fc.Arbitrary<Case> = fc.record({
  timeZone: fc.constantFrom(...ZONES),
  delay_min: fc.constantFrom(0, 15, 30, 60, 240),
  after_away_h: fc.oneof(fc.constant("off" as const), fc.integer({ min: 1, max: 30 })),
  quiet_hours: maybe(fc.record({ from: time, to: time }).filter(({ from, to }) => from !== to)),
  planned: maybe(range(0.25)),
  event: maybe(range(-24)),
});
const INSTANT = fc
  .integer({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2032, 0, 1) })
  .map((at) => at - (at % QUARTER_MS));

describe("contract: house", () => {
  describe("followsHome", () => {
    describe("For an empty house after a Vacation, over a change to summer time too", () => {
      fcTest.prop([CASE, INSTANT, quarters(-2, 2)])(
        "the panel names the mode that the core leaves Home for, and when",
        (one, any, near) => {
          const { timeZone, quiet_hours } = one;
          const config = configOf(one);
          const times = quiet_hours === undefined ? [] : [quiet_hours.from, quiet_hours.to];
          for (const over of endings(any, near, times, timeZone)) {
            const house = afterVacation(over, one, config);
            const until = warmEndsAt(house, config.settings.houseModes, zoned(over, timeZone));
            // An Away delay as long as the warm hours leaves none, and the panel has no note.
            if (until === undefined) continue;
            // On the nights when the clock changes it shows an hour twice, or not at all. Quiet
            // hours that begin or end in that hour are left out: the core compares the time on the
            // clock at each step, and the panel looks for one instant, which may be the other one.
            if (!times.every((text) => shownOnce(text, until, timeZone))) continue;
            const view = stateView({
              timeZone,
              seasonsAndModes: seasonsAndModesToRaw(config.settings),
            });
            const shown = {
              emptySince: over,
              ...(house.planned && { planned: house.planned }),
              ...(house.calendar?.event && { calendar: house.calendar.event }),
            };
            expect(
              followsHome(view, shown, until),
              `warm until ${zoned(until, timeZone).toString()}`,
            ).toEqual(leavesHome(house, over, config));
          }
        },
      );
    });
  });

  describe("eventStart", () => {
    describe("For any event and Away delay", () => {
      fcTest.prop([CASE, range(-24), INSTANT])(
        "the panel starts its Vacation when the core ends the warm hours for it",
        (one, event, over) => {
          const config = configOf(one);
          const delayMs = one.delay_min * MINUTE_MS;
          // The event, and one with its start that ends together with the Away delay.
          for (const { from, until } of [event, { from: event.from, until: delayMs }]) {
            if (from >= until) continue;
            const next = shifted({ from, until }, over);
            // Warm hours without an end, so that only the event ends them.
            const house: HouseState = {
              ...afterVacation(
                over,
                { ...one, planned: undefined, event: { from, until } },
                config,
              ),
              warmUntil: Infinity,
            };
            const ends = warmEndsAt(house, config.settings.houseModes, zoned(over, one.timeZone));
            expect(eventStart(eventOf(next), over + delayMs) ?? Infinity).toBe(ends);
          }
        },
      );
    });
  });
});

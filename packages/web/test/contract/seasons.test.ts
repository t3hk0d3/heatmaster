import { fc, test as fcTest } from "@fast-check/vitest";
import {
  MAX_SEASON_STARTS,
  SEASONS,
  forcedUntil,
  heldReason,
  seasonByDates,
  seasonSetting,
  validateConfig,
} from "@heatmaster/core";
import type { RawSchedule, RawSeasonStart, SeasonStart } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import * as dates from "../../src/panel/season-dates.ts";
import { heldBy } from "../../src/panel/season-effect.ts";
import { roomView, scheduleView, seasonView, stateView } from "../builders.ts";
import { withValue } from "../settings-sample.ts";
import { WHOLE, refusedPaths } from "./core-config.ts";

const withStarts = (starts: readonly RawSeasonStart[]) =>
  withValue(WHOLE, "settings.seasons.starts", starts);

const coreStarts = (starts: readonly RawSeasonStart[]): readonly SeasonStart[] =>
  validateConfig(withStarts(starts)).settings.seasons.starts;

/** The day `n` from the start of 2028, a leap year; from 366 on, of 2029. */
const dateAt = (n: number): Temporal.PlainDate =>
  Temporal.PlainDate.from("2028-01-01").add({ days: n });
const monthDay = (date: Temporal.PlainDate): string => date.toString().slice(5);

const anyStarts = fc.uniqueArray(
  fc.record({
    from: fc.integer({ min: 0, max: dates.YEAR_DAYS - 1 }).map(dates.rawDate),
    season: fc.constantFrom(...SEASONS),
  }),
  { selector: ({ from }) => from, minLength: 1, maxLength: MAX_SEASON_STARTS },
);
const anyDate = fc.oneof(
  fc.integer({ min: 0, max: 730 }).map(dateAt),
  fc
    .constantFrom("2028-02-28", "2028-02-29", "2028-03-01", "2028-12-31")
    .map((date) => Temporal.PlainDate.from(date)),
);
/** The date, and the days on which these starts begin, with the ones before and after. */
const datesFor = (
  starts: readonly RawSeasonStart[],
  date: Temporal.PlainDate,
): readonly Temporal.PlainDate[] => [
  date,
  ...starts
    .map(({ from }) => Temporal.PlainDate.from(`2028-${from}`))
    .flatMap((day) => [day.subtract({ days: 1 }), day, day.add({ days: 1 })]),
];

describe("contract: seasons", () => {
  describe("MAX_SEASON_STARTS", () => {
    it("is the core's", () => {
      expect(dates.MAX_SEASON_STARTS).toBe(MAX_SEASON_STARTS);
    });
  });

  describe("setDate", () => {
    it("takes just the dates that the core does", () => {
      const one: readonly RawSeasonStart[] = [{ from: "07-15", season: "winter" }];
      const text = (n: number): string => String(n).padStart(2, "0");
      for (let month = 1; month <= 12; month++) {
        for (let day = 0; day <= 32; day++) {
          const from = `${text(month)}-${text(day)}`;
          expect("starts" in dates.setDate(one, 0, month, day), from).toBe(
            refusedPaths(withStarts([{ from, season: "winter" }])).length === 0,
          );
        }
      }
    });
  });

  describe("seasonOn", () => {
    fcTest.prop([anyStarts, anyDate])("gives the season that the core does", (starts, any) => {
      const core = coreStarts(starts);
      for (const date of datesFor(starts, any)) {
        expect(dates.seasonOn(starts, monthDay(date)), monthDay(date)).toBe(
          seasonByDates(core, date),
        );
      }
    });
  });

  describe("nextStart", () => {
    fcTest.prop([anyStarts, anyDate])(
      "is the date on which the core ends a season set by hand",
      (starts, any) => {
        const core = coreStarts(starts);
        for (const date of datesFor(starts, any)) {
          const noon = date.toZonedDateTime({ timeZone: "UTC", plainTime: "12:00" });
          const until = forcedUntil(core, noon.epochMilliseconds, "UTC");
          const end = Temporal.Instant.fromEpochMilliseconds(until).toZonedDateTimeISO("UTC");
          expect(dates.nextStart(starts, monthDay(date)).from, monthDay(date)).toBe(
            monthDay(end.toPlainDate()),
          );
        }
      },
    );
  });

  describe("heldBy", () => {
    const setting = fc.constantFrom(
      undefined,
      "default" as const,
      "off" as const,
      [{ days: "all", temperature: { "00:00": 16 } }] as const,
    );
    fcTest.prop([
      fc.constantFrom(...SEASONS),
      setting,
      fc.constantFrom("open" as const, "closed" as const),
    ])("is why the core turns the heating off", (season, own, gate) => {
      const document: RawSchedule = {
        ...scheduleView().document,
        ...(own === undefined ? {} : { seasons: { [season]: own } }),
      };
      const state = stateView({
        schedules: [scheduleView({ document })],
        season: seasonView({ gate }),
      });
      const [schedule] = validateConfig({ ...WHOLE, schedules: [document] }).schedules;
      if (schedule === undefined) throw new Error("the core read no schedule");
      const reason = heldReason(seasonSetting(schedule, season), season, { state: gate, since: 0 });
      expect(heldBy(roomView({ scheduleId: "home" }), season, state)).toBe(
        reason === "season_off" ? "schedule" : reason,
      );
    });
  });
});

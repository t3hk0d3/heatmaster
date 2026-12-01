import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { arbSeasonStarts, markedWeek, seasonSchedule, startsOf } from "../test/builders.ts";
import { SCHEDULE_SKEW_MS } from "./desired.ts";
import { DEFAULT_SEASON_STARTS, SEASONS, WEEKDAYS } from "./model.ts";
import {
  activeForce,
  forcedUntil,
  nextSeasonChange,
  seasonByDates,
  seasonOf,
  seasonSetting,
  seasonSince,
  seasonWeek,
  type ForcedSeason,
} from "./season.ts";
import type { Season, SeasonSetting, SeasonStart, Week } from "./model.ts";

const AMS = "Europe/Amsterdam";
const MINUTE_MS = 60 * 1000;

/** A local date and time in the zone (Amsterdam unless told). */
function at(iso: string, zone = AMS): Temporal.ZonedDateTime {
  return Temporal.PlainDateTime.from(iso).toZonedDateTime(zone);
}

function ms(iso: string, zone = AMS): number {
  return at(iso, zone).epochMilliseconds;
}

function date(iso: string): Temporal.PlainDate {
  return Temporal.PlainDate.from(iso);
}

/** Autumn week A, winter week W, summer week S, default week D: no two share a day. */
const D = markedWeek(0);
const A = markedWeek(10);
const W = markedWeek(20);
const S = markedWeek(30);

/** A schedule's setting for a season in the property: missing, or one of the three kinds. */
const settingKind = fc.constantFrom<"missing" | SeasonSetting["kind"]>(
  "missing",
  "default",
  "off",
  "week",
);

const AUTUMN_AND_WINTER = seasonSchedule({
  autumn_spring: { kind: "week", week: A },
  winter: { kind: "week", week: W },
});

/** Summer forced at 2026-11-30 12:00 until 2026-12-01 00:00 (the next start date). */
const SUMMER_FORCED: ForcedSeason = {
  season: "summer",
  at: ms("2026-11-30T12:00"),
  until: ms("2026-12-01T00:00"),
};

describe("season", () => {
  describe("seasonByDates", () => {
    describe("With the default starts on 2026-11-30", () => {
      it("returns autumn_spring", () => {
        expect(seasonByDates(DEFAULT_SEASON_STARTS, date("2026-11-30"))).toBe("autumn_spring");
      });
    });
    describe("On 2026-12-01", () => {
      it("returns winter", () => {
        expect(seasonByDates(DEFAULT_SEASON_STARTS, date("2026-12-01"))).toBe("winter");
      });
    });
    describe("On 2027-01-15 (over the year end)", () => {
      it("returns winter", () => {
        expect(seasonByDates(DEFAULT_SEASON_STARTS, date("2027-01-15"))).toBe("winter");
      });
    });
    describe("On 2028-02-29", () => {
      it("returns winter", () => {
        expect(seasonByDates(DEFAULT_SEASON_STARTS, date("2028-02-29"))).toBe("winter");
      });
    });
    describe("With one start only, on any date", () => {
      fcTest.prop([
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.constantFrom(...SEASONS),
        fc.integer({ min: 0, max: 20 * 366 }),
      ])("returns its season (property)", (month, day, season, offset) => {
        const starts = [{ from: Temporal.PlainMonthDay.from({ month, day }), season }];
        expect(seasonByDates(starts, date("2020-01-01").add({ days: offset }))).toBe(season);
      });
    });
  });

  describe("forcedUntil", () => {
    describe("Forcing at 2026-11-30 12:00 with the default starts", () => {
      it("returns 2026-12-01 00:00 Europe/Amsterdam", () => {
        expect(forcedUntil(DEFAULT_SEASON_STARTS, ms("2026-11-30T12:00"), AMS)).toBe(
          ms("2026-12-01T00:00"),
        );
      });
    });
    describe("Forcing at 2026-12-01 00:00", () => {
      it("returns 2027-03-01 00:00", () => {
        expect(forcedUntil(DEFAULT_SEASON_STARTS, ms("2026-12-01T00:00"), AMS)).toBe(
          ms("2027-03-01T00:00"),
        );
      });
    });
    describe("On the DST night (start 10-25, forcing on 2026-10-24 in Europe/Amsterdam)", () => {
      it("returns 2026-10-25 00:00 +02:00", () => {
        const starts = startsOf("09-01 autumn_spring", "10-25 winter");
        expect(forcedUntil(starts, ms("2026-10-24T18:00"), AMS)).toBe(
          Temporal.Instant.from("2026-10-25T00:00+02:00").epochMilliseconds,
        );
      });
    });
    describe("With a start 09-06 in America/Santiago (midnight skipped on 2026-09-06)", () => {
      it("returns 2026-09-06 01:00 -03:00", () => {
        const zone = "America/Santiago";
        const starts = startsOf("06-01 winter", "09-06 autumn_spring");
        expect(forcedUntil(starts, ms("2026-09-05T12:00", zone), zone)).toBe(
          Temporal.Instant.from("2026-09-06T01:00-03:00").epochMilliseconds,
        );
      });
    });
  });

  describe("seasonOf", () => {
    describe("With summer forced at 2026-11-30 12:00 until 2026-12-01", () => {
      it("returns summer for 2026-11-30", () => {
        expect(seasonOf(date("2026-11-30"), DEFAULT_SEASON_STARTS, SUMMER_FORCED, AMS)).toBe(
          "summer",
        );
      });
      it("returns winter for 2026-12-01", () => {
        expect(seasonOf(date("2026-12-01"), DEFAULT_SEASON_STARTS, SUMMER_FORCED, AMS)).toBe(
          "winter",
        );
      });
      it("returns autumn_spring for 2026-11-29", () => {
        expect(seasonOf(date("2026-11-29"), DEFAULT_SEASON_STARTS, SUMMER_FORCED, AMS)).toBe(
          "autumn_spring",
        );
      });
    });
  });

  describe("activeForce", () => {
    describe("With until 1 min before now", () => {
      it("returns the force", () => {
        const nowMs = SUMMER_FORCED.until + MINUTE_MS;
        expect(activeForce(SUMMER_FORCED, nowMs)).toEqual(SUMMER_FORCED);
      });
    });
    describe("With until 2 min before now", () => {
      it("returns undefined", () => {
        const nowMs = SUMMER_FORCED.until + 2 * MINUTE_MS;
        expect(activeForce(SUMMER_FORCED, nowMs)).toBeUndefined();
      });
    });
  });

  describe("seasonSince", () => {
    describe("On 2026-12-05 with the default starts", () => {
      it("returns 2026-12-01 00:00", () => {
        expect(seasonSince(DEFAULT_SEASON_STARTS, undefined, at("2026-12-05T12:00"))).toBe(
          ms("2026-12-01T00:00"),
        );
      });
    });
    describe("With a force made at 2026-11-30 12:00", () => {
      it("returns its at", () => {
        expect(seasonSince(DEFAULT_SEASON_STARTS, SUMMER_FORCED, at("2026-11-30T15:00"))).toBe(
          SUMMER_FORCED.at,
        );
      });
    });
    describe("With starts 09-01 and 10-01 both autumn_spring, on 2026-10-15", () => {
      it("returns 2026-09-01 00:00", () => {
        const starts = startsOf(
          "12-01 winter",
          "03-01 autumn_spring",
          "06-01 summer",
          "09-01 autumn_spring",
          "10-01 autumn_spring",
        );
        expect(seasonSince(starts, undefined, at("2026-10-15T12:00"))).toBe(ms("2026-09-01T00:00"));
      });
    });
  });

  describe("nextSeasonChange", () => {
    describe("On 2026-11-30 with the default starts", () => {
      it("returns 2026-12-01 00:00 and winter", () => {
        expect(nextSeasonChange(DEFAULT_SEASON_STARTS, undefined, at("2026-11-30T12:00"))).toEqual({
          at: ms("2026-12-01T00:00"),
          season: "winter",
        });
      });
    });
    describe("With winter forced on 2026-11-30", () => {
      it("returns 2027-03-01 00:00 and autumn_spring", () => {
        const forced: ForcedSeason = { ...SUMMER_FORCED, season: "winter" };
        expect(nextSeasonChange(DEFAULT_SEASON_STARTS, forced, at("2026-11-30T12:00"))).toEqual({
          at: ms("2027-03-01T00:00"),
          season: "autumn_spring",
        });
      });
    });
    describe("With one season only", () => {
      it("returns undefined", () => {
        const starts = startsOf("03-01 winter", "09-01 winter");
        expect(nextSeasonChange(starts, undefined, at("2026-11-30T12:00"))).toBeUndefined();
      });
    });
    describe("For any instant, starts and force", () => {
      fcTest.prop([
        fc.integer({ min: ms("2020-01-01T00:00"), max: ms("2032-12-31T00:00") }),
        fc.constantFrom(AMS, "America/Santiago", "UTC", "Australia/Lord_Howe"),
        arbSeasonStarts,
        fc.option(
          fc.record({
            season: fc.constantFrom(...SEASONS),
            agoMs: fc.integer({ min: -2 * 24 * 60, max: 400 * 24 * 60 }).map((m) => m * MINUTE_MS),
          }),
          { nil: undefined },
        ),
      ])(
        "returns the first date after today, within 367 days, whose season differs from today's (property)",
        (nowMs, zone, starts, force) => {
          const forced: ForcedSeason | undefined =
            force === undefined
              ? undefined
              : {
                  season: force.season,
                  at: nowMs - force.agoMs,
                  until: forcedUntil(starts, nowMs - force.agoMs, zone),
                };
          const now = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(zone);
          const today = now.toPlainDate();
          const current = seasonOf(today, starts, forced, zone);
          let expected: Readonly<{ at: number; season: Season }> | undefined;
          for (let n = 1; n <= 367 && expected === undefined; n++) {
            const day = today.add({ days: n });
            const season = seasonOf(day, starts, forced, zone);
            if (season !== current) {
              const begins = day.toZonedDateTime({ timeZone: zone }).startOfDay();
              expected = { at: begins.epochMilliseconds, season };
            }
          }
          expect(nextSeasonChange(starts, forced, now)).toEqual(expected);
        },
      );
    });
  });

  describe("seasonSetting", () => {
    describe("With no seasons on the schedule", () => {
      const schedule = seasonSchedule({});
      it("returns default for winter", () => {
        expect(seasonSetting(schedule, "winter")).toEqual({ kind: "default" });
      });
      it("returns default for autumn_spring", () => {
        expect(seasonSetting(schedule, "autumn_spring")).toEqual({ kind: "default" });
      });
      it("returns off for summer", () => {
        expect(seasonSetting(schedule, "summer")).toEqual({ kind: "off" });
      });
    });
    describe('With summer "default"', () => {
      it("returns default", () => {
        const schedule = seasonSchedule({ summer: { kind: "default" } });
        expect(seasonSetting(schedule, "summer")).toEqual({ kind: "default" });
      });
    });
  });

  describe("seasonWeek", () => {
    const week = (iso: string, forced?: ForcedSeason, starts = DEFAULT_SEASON_STARTS): Week =>
      seasonWeek(AUTUMN_AND_WINTER, starts, forced, at(iso));

    describe("On Monday 2026-11-30 12:00, autumn week A, winter week W", () => {
      it("gives Monday A's Monday", () => {
        expect(week("2026-11-30T12:00").mon).toEqual(A.mon);
      });
      it("gives Tuesday W's Tuesday", () => {
        expect(week("2026-11-30T12:00").tue).toEqual(W.tue);
      });
      it("gives Sunday W's Sunday", () => {
        expect(week("2026-11-30T12:00").sun).toEqual(W.sun);
      });
    });
    describe("On Wednesday 2026-11-25 12:00", () => {
      it("gives Tuesday W's Tuesday", () => {
        expect(week("2026-11-25T12:00").tue).toEqual(W.tue);
      });
      it("gives every other weekday A's", () => {
        const result = week("2026-11-25T12:00");
        const others = WEEKDAYS.filter((d) => d !== "tue");
        expect(others.map((d) => result[d])).toEqual(others.map((d) => A[d]));
      });
    });
    describe("On Tuesday 2026-12-01 00:01", () => {
      it("gives Monday A's Monday (anchor 30 Nov)", () => {
        expect(week("2026-12-01T00:01").mon).toEqual(A.mon);
      });
    });
    describe("On Tuesday 2026-12-01 00:03", () => {
      it("gives Monday W's Monday", () => {
        expect(week("2026-12-01T00:03").mon).toEqual(W.mon);
      });
    });
    describe("With summer off on the schedule, in summer", () => {
      it("gives the default week's days", () => {
        const schedule = seasonSchedule({
          winter: { kind: "week", week: W },
          autumn_spring: { kind: "week", week: A },
          summer: { kind: "off" },
        });
        expect(
          seasonWeek(schedule, DEFAULT_SEASON_STARTS, undefined, at("2026-07-01T12:00")),
        ).toEqual(D);
      });
    });
    describe("With summer forced today and a summer week S", () => {
      it("gives today's slot S's day", () => {
        const schedule = seasonSchedule({
          autumn_spring: { kind: "week", week: A },
          winter: { kind: "week", week: W },
          summer: { kind: "week", week: S },
        });
        const now = at("2026-11-30T12:00");
        expect(seasonWeek(schedule, DEFAULT_SEASON_STARTS, SUMMER_FORCED, now).mon).toEqual(S.mon);
      });
    });
    describe("On 2026-10-25 00:01 (the DST night) with a start 10-25", () => {
      it("gives Saturday the old season's day", () => {
        const starts = startsOf("09-01 autumn_spring", "10-25 winter");
        expect(week("2026-10-25T00:01", undefined, starts).sat).toEqual(A.sat);
      });
    });
    describe("On 2026-10-25 00:03", () => {
      it("gives Saturday the new season's day", () => {
        const starts = startsOf("09-01 autumn_spring", "10-25 winter");
        expect(week("2026-10-25T00:03", undefined, starts).sat).toEqual(W.sat);
      });
    });
    describe("For any instant, starts and force", () => {
      fcTest.prop([
        fc.integer({ min: ms("2020-01-01T00:00"), max: ms("2032-12-31T00:00") }),
        fc.constantFrom(AMS, "America/Santiago", "UTC", "Australia/Lord_Howe"),
        arbSeasonStarts,
        fc.option(
          fc.record({
            season: fc.constantFrom(...SEASONS),
            agoMs: fc.integer({ min: -2 * 24 * 60, max: 14 * 24 * 60 }).map((m) => m * MINUTE_MS),
          }),
          { nil: undefined },
        ),
        fc.record({ winter: settingKind, autumn_spring: settingKind, summer: settingKind }),
      ])(
        "gives slot d the day of the season of the first date from the anchor that is a d (property)",
        (nowMs, zone, starts, force, kinds) => {
          const weeks: Readonly<Record<Season, Week>> = { winter: W, autumn_spring: A, summer: S };
          const seasons: Partial<Record<Season, SeasonSetting>> = {};
          for (const season of SEASONS) {
            const kind = kinds[season];
            if (kind === "default" || kind === "off") seasons[season] = { kind };
            if (kind === "week") seasons[season] = { kind, week: weeks[season] };
          }
          const schedule = seasonSchedule(seasons);
          const forced: ForcedSeason | undefined =
            force === undefined
              ? undefined
              : {
                  season: force.season,
                  at: nowMs - force.agoMs,
                  until: forcedUntil(starts, nowMs - force.agoMs, zone),
                };
          const now = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(zone);
          const result = seasonWeek(schedule, starts, forced, now);

          const anchor = Temporal.Instant.fromEpochMilliseconds(nowMs - SCHEDULE_SKEW_MS)
            .toZonedDateTimeISO(zone)
            .toPlainDate();
          for (const [i, d] of WEEKDAYS.entries()) {
            let day = anchor;
            while (day.dayOfWeek !== i + 1) day = day.add({ days: 1 });
            const season = oracleSeason(day, starts, forced, zone);
            // "missing", "default" and "off" all run the default week's day.
            expect(result[d]).toEqual(kinds[season] === "week" ? weeks[season][d] : D[d]);
          }
        },
      );
    });
  });
});

/**
 * The season of a date found another way: walk back day by day to the latest start date; the
 * force wins from the date it was made until its end.
 */
function oracleSeason(
  day: Temporal.PlainDate,
  starts: readonly SeasonStart[],
  forced: ForcedSeason | undefined,
  zone: string,
): Season {
  if (forced !== undefined) {
    const madeOn = Temporal.Instant.fromEpochMilliseconds(forced.at)
      .toZonedDateTimeISO(zone)
      .toPlainDate();
    const begins = day.toZonedDateTime({ timeZone: zone }).epochMilliseconds;
    if (Temporal.PlainDate.compare(madeOn, day) <= 0 && begins < forced.until) {
      return forced.season;
    }
  }
  for (let back = day, n = 0; n <= 366; back = back.subtract({ days: 1 }), n++) {
    const start = starts.find((s) => s.from.equals(back.toPlainMonthDay()));
    if (start !== undefined) return start.season;
  }
  throw new Error("no start within a year");
}

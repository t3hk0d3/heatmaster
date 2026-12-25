import { fc, test as fcTest } from "@fast-check/vitest";
import type { RawSeasonStart, Season } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import {
  MAX_SEASON_STARTS,
  YEAR_DAYS,
  addStart,
  dateText,
  dayOf,
  monthNames,
  moveStart,
  nextStart,
  rawDate,
  rawDateText,
  removeStart,
  seasonOn,
  segments,
  setDate,
  setSeason,
} from "./season-dates.ts";

const start = (from: string, season: Season): RawSeasonStart => ({ from, season });

/** The core's default dates, in its order. */
const DEFAULTS = [
  start("12-01", "winter"),
  start("03-01", "autumn_spring"),
  start("06-01", "summer"),
  start("09-01", "autumn_spring"),
];
const MARCH = 1;

const dates = (starts: readonly RawSeasonStart[] | undefined) => starts?.map(({ from }) => from);

/** So many starts, 15 days apart. */
const many = (count: number): readonly RawSeasonStart[] =>
  Array.from({ length: count }, (_, n) => start(rawDate(n * 15), n % 2 ? "summer" : "winter"));

const anyStarts: fc.Arbitrary<readonly RawSeasonStart[]> = fc
  .uniqueArray(
    fc.record({
      day: fc.integer({ min: 0, max: YEAR_DAYS - 1 }),
      season: fc.constantFrom<Season>("winter", "autumn_spring", "summer"),
    }),
    { minLength: 1, maxLength: MAX_SEASON_STARTS, selector: ({ day }) => day },
  )
  .map((items) => items.map(({ day, season }) => start(rawDate(day), season)));

describe("season-dates", () => {
  describe("dayOf / rawDate", () => {
    describe("With each day of a year of 365 days", () => {
      it("gives its date, and back", () => {
        expect([0, 58, 59, 364].map(rawDate)).toEqual(["01-01", "02-28", "03-01", "12-31"]);
        const days = Array.from({ length: YEAR_DAYS }, (_, day) => day);
        expect(days.map((day) => dayOf(rawDate(day)))).toEqual(days);
      });
    });
    describe("With 29 February", () => {
      it("shows it with the 28th", () => {
        expect([dayOf("02-28"), dayOf("02-29"), dayOf("03-01")]).toEqual([58, 58, 59]);
      });
    });
  });

  describe("segments", () => {
    describe("With the default dates", () => {
      it("gives Winter at both ends of the year", () => {
        expect(segments(DEFAULTS)).toEqual([
          { start: 0, from: 0, to: 59, season: "winter" },
          { start: 1, from: 59, to: 151, season: "autumn_spring" },
          { start: 2, from: 151, to: 243, season: "summer" },
          { start: 3, from: 243, to: 334, season: "autumn_spring" },
          { start: 0, from: 334, to: 365, season: "winter" },
        ]);
      });
    });
    describe("With one start", () => {
      it("gives one season all year", () => {
        expect(segments([start("06-01", "summer")])).toEqual([
          { start: 0, from: 0, to: 151, season: "summer" },
          { start: 0, from: 151, to: 365, season: "summer" },
        ]);
        expect(segments([start("01-01", "winter")])).toEqual([
          { start: 0, from: 0, to: 365, season: "winter" },
        ]);
      });
    });
    describe("With dates out of order in the config", () => {
      it("gives them in order", () => {
        const mixed = [start("09-01", "autumn_spring"), start("01-01", "winter")];
        expect(segments(mixed)).toEqual([
          { start: 1, from: 0, to: 243, season: "winter" },
          { start: 0, from: 243, to: 365, season: "autumn_spring" },
        ]);
      });
    });
    describe("With any dates", () => {
      fcTest.prop([anyStarts])("covers each day of the year once", (starts) => {
        const pieces = segments(starts);
        expect(pieces[0]?.from).toBe(0);
        expect(pieces.at(-1)?.to).toBe(YEAR_DAYS);
        for (const [n, piece] of pieces.entries()) {
          expect(piece.to).toBeGreaterThan(piece.from);
          expect(piece.season).toBe(starts[piece.start]?.season);
          if (n > 0) expect(piece.from).toBe(pieces[n - 1]?.to);
        }
      });
    });
  });

  describe("moveStart", () => {
    describe("With a move past the next start", () => {
      it("stops one day before it", () => {
        expect(dates(moveStart(DEFAULTS, MARCH, 200))).toEqual([
          "12-01",
          "05-31",
          "06-01",
          "09-01",
        ]);
      });
    });
    describe("With a move past the start before it", () => {
      it("stops one day after it", () => {
        expect(dates(moveStart(DEFAULTS, 3, 10))).toEqual(["12-01", "03-01", "06-01", "06-02"]);
      });
    });
    describe("With the first start moved back over New Year", () => {
      it("goes on from 31 December, up to a day after the last one", () => {
        const march = (day: number) => dates(moveStart(DEFAULTS, MARCH, day))?.[MARCH];
        expect([march(0), march(-1), march(-2)]).toEqual(["01-01", "12-31", "12-30"]);
        expect(march(-300)).toBe("12-02");
      });
    });
    describe("With the last start moved on over New Year", () => {
      it("goes on from 1 January, up to a day before the first one", () => {
        const december = (day: number) => dates(moveStart(DEFAULTS, 0, day))?.[0];
        expect([december(364), december(365)]).toEqual(["12-31", "01-01"]);
        expect(december(600)).toBe("02-28");
      });
    });
    describe("With the only start", () => {
      it("goes to any day", () => {
        const only = [start("06-01", "summer")];
        expect(dates(moveStart(only, 0, 0))).toEqual(["01-01"]);
        expect(dates(moveStart(only, 0, 364))).toEqual(["12-31"]);
      });
    });
    describe("To where it is", () => {
      it("gives the same starts", () => {
        expect(moveStart(DEFAULTS, MARCH, 59)).toBe(DEFAULTS);
      });
    });
    describe("With any dates and any move", () => {
      fcTest.prop([anyStarts, fc.nat(), fc.integer({ min: -800, max: 800 })])(
        "keeps the order around the year, and no date twice",
        (starts, any, day) => {
          const moved = moveStart(starts, any % starts.length, day);
          expect(new Set(dates(moved)).size).toBe(starts.length);
          // The same circle of starts, from any of them on.
          const circle = (all: readonly RawSeasonStart[]) => {
            const order = all
              .map(({ from }, index) => ({ from, index }))
              .sort((a, b) => dayOf(a.from) - dayOf(b.from))
              .map(({ index }) => index);
            const first = order.indexOf(0);
            return [...order.slice(first), ...order.slice(0, first)];
          };
          expect(circle(moved)).toEqual(circle(starts));
        },
      );
    });
  });

  describe("setDate", () => {
    describe("With a date between its neighbours", () => {
      it("moves the start there, over New Year too", () => {
        const set = (month: number, day: number) => {
          const result = setDate(DEFAULTS, MARCH, month, day);
          return "starts" in result ? dates(result.starts)?.[MARCH] : result;
        };
        expect([set(4, 15), set(1, 10), set(12, 20)]).toEqual(["04-15", "01-10", "12-20"]);
      });
    });
    describe("With a day its month does not have", () => {
      it("refuses it, with the month's last day", () => {
        expect(setDate(DEFAULTS, MARCH, 2, 30)).toEqual({ refused: "no_day", last: 28 });
        expect(setDate(DEFAULTS, MARCH, 4, 31)).toEqual({ refused: "no_day", last: 30 });
        expect(setDate(DEFAULTS, MARCH, 4, 0)).toEqual({ refused: "no_day", last: 30 });
        expect(setDate(DEFAULTS, MARCH, 4, undefined)).toEqual({ refused: "no_day", last: 30 });
      });
    });
    describe("With 29 February", () => {
      it("refuses it for a reason of its own", () => {
        expect(setDate(DEFAULTS, MARCH, 2, 29)).toEqual({ refused: "leap_day", last: 28 });
      });
    });
    describe("With a date past a neighbour", () => {
      it("refuses it, with the first and the last day it can have", () => {
        expect(setDate(DEFAULTS, MARCH, 7, 1)).toEqual({
          refused: "out_of_order",
          min: dayOf("12-02"),
          max: dayOf("05-31"),
        });
      });
    });
  });

  describe("setSeason", () => {
    it("changes the season of that start only", () => {
      expect(setSeason(DEFAULTS, 2, "winter")).toEqual([
        ...DEFAULTS.slice(0, 2),
        start("06-01", "winter"),
        ...DEFAULTS.slice(3),
      ]);
    });
  });

  describe("addStart / removeStart", () => {
    describe("With 24 starts, or with one", () => {
      it("cannot add, or cannot remove", () => {
        expect(MAX_SEASON_STARTS).toBe(24);
        expect(addStart(many(24))).toBeUndefined();
        expect(removeStart(many(1), 0)).toBeUndefined();
      });
    });
    describe("With one start fewer, or one more", () => {
      it("adds, or removes that one", () => {
        expect(addStart(many(23))).toHaveLength(24);
        expect(removeStart(DEFAULTS, 2)).toEqual([DEFAULTS[0], DEFAULTS[1], DEFAULTS[3]]);
      });
    });
    describe("With the longest segment over New Year", () => {
      it("adds in its middle, with the season that comes next", () => {
        const early = [start("03-01", "summer"), start("06-01", "winter")];
        const late = [start("06-01", "summer"), start("10-01", "winter")];
        expect(addStart(early)?.at(-1)).toEqual(start("10-15", "summer"));
        expect(addStart(late)?.at(-1)).toEqual(start("01-30", "summer"));
      });
    });
    describe("With one season all year", () => {
      it("adds another season, half a year on", () => {
        expect(addStart([start("12-01", "winter")])).toEqual([
          start("12-01", "winter"),
          start("06-01", "autumn_spring"),
        ]);
        expect(addStart([start("12-01", "autumn_spring")])?.at(-1)?.season).toBe("winter");
      });
    });
    describe("With any dates", () => {
      fcTest.prop([anyStarts])("adds no date twice, and a season that differs", (starts) => {
        const next = addStart(starts);
        fc.pre(next !== undefined);
        const added = next.at(-1);
        expect(next.slice(0, -1)).toEqual(starts);
        expect(new Set(dates(next)).size).toBe(next.length);
        const day = dayOf(added?.from ?? "");
        const before = segments(starts).find(({ from, to }) => from <= day && day < to);
        expect(added?.season).not.toBe(before?.season);
      });
    });
  });

  describe("seasonOn", () => {
    it("gives the season of the last start before the date", () => {
      expect(seasonOn(DEFAULTS, "06-17")).toBe("summer");
    });
    it("gives that of the start on the day itself", () => {
      expect(seasonOn(DEFAULTS, "03-01")).toBe("autumn_spring");
    });
    it("gives last year's before the first start of the year", () => {
      expect(seasonOn(DEFAULTS, "01-15")).toBe("winter");
    });
  });

  describe("nextStart", () => {
    describe("With a start later in the year", () => {
      it("gives it", () => {
        expect(nextStart(DEFAULTS, "01-15")).toEqual(start("03-01", "autumn_spring"));
        expect(nextStart(DEFAULTS, "02-29")).toEqual(start("03-01", "autumn_spring"));
      });
    });
    describe("After the last start of the year", () => {
      it("gives the first one of the next year", () => {
        expect(nextStart(DEFAULTS, "12-24")).toEqual(start("03-01", "autumn_spring"));
      });
    });
    describe("On the day of a start", () => {
      it("gives the one after it", () => {
        expect(nextStart(DEFAULTS, "03-01")).toEqual(start("06-01", "summer"));
        const only = [start("06-01", "summer")];
        expect(nextStart(only, "06-01")).toEqual(only[0]);
      });
    });
  });

  describe("dateText / rawDateText / monthNames", () => {
    it("names a date in the language, also in short", () => {
      const day = dayOf("12-01");
      expect(dateText(day, "en")).toBe("1 December");
      expect(dateText(day, "ru")).toBe("1 декабря");
      expect([dateText(day, "en", "short"), dateText(day, "ru", "short")]).toEqual([
        "1 Dec",
        "1 дек",
      ]);
    });
    it("names a date of the config or the calendar, 29 February too", () => {
      expect([rawDateText("02-29", "en"), rawDateText("03-01", "ru")]).toEqual([
        "29 February",
        "1 марта",
      ]);
    });
    it("names the months as they stand in a date", () => {
      expect(monthNames("ru", "long").slice(0, 3)).toEqual(["января", "февраля", "марта"]);
      expect(monthNames("en", "narrow").join("")).toBe("JFMAMJJASOND");
    });
  });
});

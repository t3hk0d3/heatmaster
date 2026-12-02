import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { points } from "../test/builders.ts";
import { SCHEDULE_SKEW_MS } from "./desired.ts";
import type { VacationSpan } from "./house-mode.ts";
import { WEEKDAYS } from "./model.ts";
import type { Weekday } from "./model.ts";
import { MAX_DAY_POINTS } from "./schedule.ts";
import type { ResolvedDay, ResolvedWeek } from "./schedule.ts";
import { VACATION_LEAD_MS, vacationWeek } from "./vacation.ts";

const AMS = "Europe/Amsterdam";
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DAY_MINUTES = 24 * 60;

/** A wall time in Amsterdam, `YYYY-MM-DDTHH:MM[:SS]`. */
function wall(text: string): Temporal.ZonedDateTime {
  return Temporal.PlainDateTime.from(text).toZonedDateTime(AMS);
}

function ms(text: string): number {
  return wall(text).epochMilliseconds;
}

function everyDay(day: ResolvedDay): ResolvedWeek {
  return { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
}

/** The valves' normal day in D2. */
const NORMAL = points("00:00/18 07:00/21 22:00/18");
const WEEK = everyDay(NORMAL);
const FLAT = points("00:00/7");
/** A normal day that already holds six points. */
const SIX = points("00:00/18 06:00/21 08:00/18 12:00/20 17:00/21 22:00/18");
/** The normal week with Tuesday holding six points. */
const SIX_TUESDAY: ResolvedWeek = { ...WEEK, tue: SIX };

/** D2's planned range: Fri 2026-12-18 14:00 to Sun 2026-12-27 18:00. */
const D2: VacationSpan = { from: ms("2026-12-18T14:00"), until: ms("2026-12-27T18:00") };
/** An open span from Tuesday 2026-12-15 15:12:30. */
const OPEN: VacationSpan = { from: ms("2026-12-15T15:12:30"), until: undefined };

// The property's own reading of H9, in UTC (no DST, so a date is 1440 minutes) --------------------

const BASE_MS = Date.UTC(2026, 11, 1);

/** The minute of the day of a point. */
function minuteOf(time: Temporal.PlainTime): number {
  return time.hour * 60 + time.minute;
}

/** The temperature a day holds at minute `m` (its days start at 00:00). */
function valueAt(day: ResolvedDay, m: number): number {
  const point = day.findLast((p) => minuteOf(p.time) <= m);
  if (point === undefined) throw new Error("the day does not start at 00:00");
  return point.temperature;
}

/**
 * The flat parts, in minutes of the day, each span leaves on slot `i` from the anchor: the span's
 * covered minutes on that date, shrunk by H9 while the day the span is composed onto would hold
 * more than six points. The day's point minutes are tracked span by span.
 */
function flatParts(
  week: ResolvedWeek,
  spans: readonly VacationSpan[],
  nowMs: number,
): ReadonlyMap<Weekday, readonly (readonly [number, number])[]> {
  const anchor = Math.floor((nowMs - SCHEDULE_SKEW_MS) / DAY_MS) * DAY_MS;
  const parts = new Map<Weekday, (readonly [number, number])[]>();
  for (let i = 0; i < 7; i++) {
    const s = anchor + i * DAY_MS;
    const e = s + DAY_MS;
    const weekday = WEEKDAYS[(new Date(s).getUTCDay() + 6) % 7] ?? "mon";
    let times = week[weekday].map((p) => minuteOf(p.time));
    const applied: (readonly [number, number])[] = [];
    for (const span of spans) {
      const end = span.until ?? (i === 0 || nowMs >= s - VACATION_LEAD_MS ? e : s);
      const a = Math.max(Math.ceil(span.from / MINUTE_MS) * MINUTE_MS, s);
      const b = Math.min(Math.floor(end / MINUTE_MS) * MINUTE_MS, e);
      let start = (a - s) / MINUTE_MS;
      let stop = (b - s) / MINUTE_MS;
      while (start < stop) {
        const before = times.filter((t) => t < start);
        const after = stop < DAY_MINUTES ? [stop, ...times.filter((t) => t > stop)] : [];
        if (before.length + 1 + after.length <= MAX_DAY_POINTS) {
          applied.push([start, stop]);
          times = [...before, start, ...after];
          break;
        }
        if (start > 0) start = times.find((t) => t > start) ?? DAY_MINUTES;
        else stop = times.findLast((t) => t < stop) ?? 0;
      }
    }
    parts.set(weekday, applied);
  }
  return parts;
}

const arbTemperature = fc.constantFrom(7, 16, 18, 21);

/** A day of 1 to 6 points, the first at 00:00, at whole minutes. */
const arbDay: fc.Arbitrary<ResolvedDay> = fc
  .uniqueArray(fc.integer({ min: 1, max: DAY_MINUTES - 1 }), { maxLength: MAX_DAY_POINTS - 1 })
  .chain((minutes) => {
    const times = [0, ...minutes.sort((x, y) => x - y)];
    return fc
      .array(arbTemperature, { minLength: times.length, maxLength: times.length })
      .map((temperatures) =>
        times.map((m, i) => ({
          time: Temporal.PlainTime.from({ hour: Math.floor(m / 60), minute: m % 60 }),
          temperature: temperatures[i] ?? 18,
        })),
      );
  });

const arbWeek: fc.Arbitrary<ResolvedWeek> = fc
  .array(arbDay, { minLength: 7, maxLength: 7 })
  .map(
    (days) => Object.fromEntries(WEEKDAYS.map((day, i) => [day, days[i] ?? []])) as ResolvedWeek,
  );

/** A span from 3 days before the base to 17 days after it, to the second, open or up to 10 days. */
const arbSpan: fc.Arbitrary<VacationSpan> = fc
  .record({
    from: fc.integer({ min: -3 * 86_400, max: 17 * 86_400 }),
    length: fc.option(fc.integer({ min: 1, max: 10 * 86_400 }), { nil: undefined }),
  })
  .map(({ from, length }) => ({
    from: BASE_MS + from * 1000,
    until: length === undefined ? undefined : BASE_MS + (from + length) * 1000,
  }));

const arbNow = fc
  .integer({ min: 0, max: 14 * 86_400 })
  .map((second) => Temporal.Instant.fromEpochMilliseconds(BASE_MS + second * 1000))
  .map((instant) => instant.toZonedDateTimeISO("UTC"));

const arbSpans = fc.array(arbSpan, { maxLength: 2 });

describe("vacation", () => {
  describe("vacationWeek", () => {
    describe("With D2's range on Fri 2026-12-18 12:00 (normal day 00:00/18 07:00/21 22:00/18, 7 °C)", () => {
      const week = vacationWeek(WEEK, [D2], 7, wall("2026-12-18T12:00"));
      it("gives Friday 00:00/18 07:00/21 14:00/7", () => {
        expect(week.fri).toEqual(points("00:00/18 07:00/21 14:00/7"));
      });
      it("gives Saturday through Thursday 00:00/7", () => {
        const days: readonly Weekday[] = ["sat", "sun", "mon", "tue", "wed", "thu"];
        expect(days.map((day) => week[day])).toEqual(days.map(() => FLAT));
      });
    });

    describe("On Sat 2026-12-19 00:03", () => {
      it("gives Friday 00:00/7 (its next date is 25 Dec)", () => {
        expect(vacationWeek(WEEK, [D2], 7, wall("2026-12-19T00:03")).fri).toEqual(FLAT);
      });
    });

    describe("On Mon 2026-12-21 00:03", () => {
      it("gives Sunday 00:00/7 18:00/21 22:00/18 (its next date is 27 Dec)", () => {
        expect(vacationWeek(WEEK, [D2], 7, wall("2026-12-21T00:03")).sun).toEqual(
          points("00:00/7 18:00/21 22:00/18"),
        );
      });
    });

    describe("With an open span from Tuesday 15:12:30 at 16:00", () => {
      const week = vacationWeek(WEEK, [OPEN], 7, wall("2026-12-15T16:00"));
      it("gives Tuesday 00:00/18 07:00/21 15:13/7", () => {
        expect(week.tue).toEqual(points("00:00/18 07:00/21 15:13/7"));
      });
      it("keeps Wednesday normal", () => {
        expect(week.wed).toEqual(NORMAL);
      });
    });

    describe("With the same span at 23:00", () => {
      it("gives Wednesday 00:00/7", () => {
        expect(vacationWeek(WEEK, [OPEN], 7, wall("2026-12-15T23:00")).wed).toEqual(FLAT);
      });
    });

    describe("With an end at 18:00:40", () => {
      it("ends the flat part at 18:00 (rounded down)", () => {
        const span = { from: ms("2026-12-15T10:00"), until: ms("2026-12-15T18:00:40") };
        expect(vacationWeek(WEEK, [span], 7, wall("2026-12-15T09:00")).tue).toEqual(
          points("00:00/18 07:00/21 10:00/7 18:00/21 22:00/18"),
        );
      });
    });

    describe("With a planned span next week and an open span today", () => {
      const planned = { from: ms("2026-12-20T10:00"), until: ms("2026-12-21T08:00") };
      const week = vacationWeek(WEEK, [planned, OPEN], 7, wall("2026-12-15T16:00"));
      it("flattens today's slot from the open span's from", () => {
        expect(week.tue).toEqual(points("00:00/18 07:00/21 15:13/7"));
      });
      it("flattens the planned dates' slots", () => {
        expect([week.sun, week.mon]).toEqual([
          points("00:00/18 07:00/21 10:00/7"),
          points("00:00/7 08:00/21 22:00/18"),
        ]);
      });
    });

    describe("With an end at 07:00 exactly", () => {
      it("gives that day 00:00/7 07:00/21 22:00/18", () => {
        const span = { from: ms("2026-12-14T20:00"), until: ms("2026-12-15T07:00") };
        expect(vacationWeek(WEEK, [span], 7, wall("2026-12-14T12:00")).tue).toEqual(
          points("00:00/7 07:00/21 22:00/18"),
        );
      });
    });

    describe("With a six-point normal day 00:00/18 06:00/21 08:00/18 12:00/20 17:00/21 22:00/18 and a range starting there at 23:00 (7 points)", () => {
      const span = { from: ms("2026-12-15T23:00"), until: ms("2026-12-17T12:00") };
      const week = vacationWeek(SIX_TUESDAY, [span], 7, wall("2026-12-14T12:00"));
      it("moves the start later to the next date's 00:00, so the start date keeps its normal day", () => {
        expect(week.tue).toEqual(SIX);
      });
      it("gives the next date 00:00/7", () => {
        expect(week.wed).toEqual(FLAT);
      });
    });

    describe("With that six-point day and a range ending there at 05:00 (7 points)", () => {
      const span = { from: ms("2026-12-14T20:00"), until: ms("2026-12-15T05:00") };
      const week = vacationWeek(SIX_TUESDAY, [span], 7, wall("2026-12-14T12:00"));
      it("moves the end earlier to that date's 00:00, so the end date keeps its normal day", () => {
        expect(week.tue).toEqual(SIX);
      });
      it("keeps the date before flat to its end", () => {
        expect(week.mon).toEqual(points("00:00/18 07:00/21 20:00/7"));
      });
    });

    describe("With that six-point day and a range inside it, 07:00–09:00 (7 points)", () => {
      const span = { from: ms("2026-12-15T07:00"), until: ms("2026-12-15T09:00") };
      const week = vacationWeek(SIX_TUESDAY, [span], 7, wall("2026-12-14T12:00"));
      it("finds no start or end that fits", () => {
        expect(week).toBe(SIX_TUESDAY);
      });
      it("keeps the normal day", () => {
        expect(week.tue).toEqual(SIX);
      });
    });

    describe("With a range inside one day, 10:00–12:00", () => {
      it("gives 00:00/18 07:00/21 10:00/7 12:00/21 22:00/18", () => {
        const span = { from: ms("2026-12-15T10:00"), until: ms("2026-12-15T12:00") };
        expect(vacationWeek(WEEK, [span], 7, wall("2026-12-15T09:00")).tue).toEqual(
          points("00:00/18 07:00/21 10:00/7 12:00/21 22:00/18"),
        );
      });
    });

    describe("On the DST night (range 2026-10-24 18:00 to 2026-10-25 02:30 Europe/Amsterdam)", () => {
      it("gives Sunday 00:00/7 02:30/18 07:00/21 22:00/18", () => {
        const span = { from: ms("2026-10-24T18:00"), until: ms("2026-10-25T02:30") };
        expect(vacationWeek(WEEK, [span], 7, wall("2026-10-24T12:00")).sun).toEqual(
          points("00:00/7 02:30/18 07:00/21 22:00/18"),
        );
      });
    });

    describe("For any span and instant", () => {
      fcTest.prop([arbWeek, arbSpans, fc.constantFrom(7, 12), arbNow])(
        "every covered minute of the next seven dates is at the target, and every other minute is at the normal week's value, where a span's part on a date over six points counts as shrunk by H9 (property)",
        (week, spans, celsius, now) => {
          const result = vacationWeek(week, spans, celsius, now);
          const parts = flatParts(week, spans, now.epochMilliseconds);
          const wrong: string[] = [];
          for (const day of WEEKDAYS) {
            const flat = parts.get(day) ?? [];
            for (let m = 0; m < DAY_MINUTES; m++) {
              const covered = flat.some(([a, b]) => a <= m && m < b);
              const wanted = covered ? celsius : valueAt(week[day], m);
              if (valueAt(result[day], m) !== wanted) wrong.push(`${day} ${String(m)}`);
            }
          }
          expect(wrong).toEqual([]);
        },
      );
      fcTest.prop([arbWeek, arbSpans, fc.constantFrom(7, 12), arbNow])(
        "no composed day has more than MAX_DAY_POINTS points (property)",
        (week, spans, celsius, now) => {
          const result = vacationWeek(week, spans, celsius, now);
          for (const day of WEEKDAYS) {
            expect(result[day].length).toBeLessThanOrEqual(MAX_DAY_POINTS);
          }
        },
      );
    });
  });
});

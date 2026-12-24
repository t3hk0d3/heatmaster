import { describe, expect, it } from "vitest";
import { makeCalendarMemo, makeCalendarReading } from "../test/builders.ts";
import type { PlannedVacation } from "./house-mode.ts";
import { DEFAULT_HOUSE_MODES } from "./model.ts";
import type { VacationSettings } from "./model.ts";
import { problemVacationCalendarMissing } from "./status.ts";
import { calendarProblems, calendarStep } from "./vacation-calendar.ts";
import type { CalendarEvent, CalendarMemo, CalendarReading } from "./vacation-calendar.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const REF = "ha:calendar.family";
const NOW_MS = Date.UTC(2026, 11, 1, 9);

const SETTINGS: VacationSettings = { ...DEFAULT_HOUSE_MODES.vacation, calendar: REF };

/** An event from `fromDay` to `untilDay` days from now. */
function event(fromDay: number, untilDay: number, title = "Vacation"): CalendarEvent {
  return { title, from: NOW_MS + fromDay * DAY_MS, until: NOW_MS + untilDay * DAY_MS };
}

/** The calendar with these events, read `minutes` after now. */
function read(events: readonly CalendarEvent[], minutes = 0): CalendarReading {
  return makeCalendarReading({ readAt: NOW_MS + minutes * MINUTE_MS, events });
}

type Options = Readonly<{
  settings?: Partial<VacationSettings>;
  planned?: PlannedVacation;
  minutes?: number;
}>;

/** The step `minutes` after now, by default when the calendar was read. */
function step(
  memo: CalendarMemo | undefined,
  reading: CalendarReading | undefined,
  options: Options = {},
): CalendarMemo | undefined {
  const readAt = reading?.readAt ?? NOW_MS;
  const nowMs = options.minutes === undefined ? readAt : NOW_MS + options.minutes * MINUTE_MS;
  return calendarStep(memo, reading, { ...SETTINGS, ...options.settings }, options.planned, nowMs);
}

/** `E` taken; with `ran` its Vacation began an hour ago. */
const taken = (e: CalendarEvent, options: Partial<CalendarMemo> = {}): CalendarMemo =>
  makeCalendarMemo({ event: e, ...options });
const RAN = { startedAt: NOW_MS - HOUR_MS };

describe("vacation-calendar", () => {
  describe("calendarStep", () => {
    describe("With a matching event in 13 days", () => {
      it("takes it", () => {
        const ahead = event(13, 16);
        expect(step(undefined, read([ahead]))).toEqual(taken(ahead));
      });
      it("keeps the same object while nothing changes", () => {
        const memo = step(undefined, read([event(13, 16), event(14, 20)]));
        expect(step(memo, read([event(14, 20), event(13, 16)], 30))).toBe(memo);
      });
    });

    describe("With a matching event in 15 days, one that is over, or one with another title", () => {
      it("takes none", () => {
        for (const other of [event(15, 16), event(-2, 0), event(1, 2, "Dentist")]) {
          expect(step(undefined, read([other]))).toEqual(makeCalendarMemo());
        }
      });
    });

    describe("With an event that ends before it starts, or an instant that is no number", () => {
      it("takes none", () => {
        const broken = [event(2, 1), { ...event(1, 2), until: Number.NaN }, event(-30_000, 2)];
        expect(step(undefined, read(broken))).toEqual(makeCalendarMemo());
      });
    });

    describe('With "family VACATION in the mountains" and the text "Vacation"', () => {
      it("matches", () => {
        const mountains = event(1, 5, "family VACATION in the mountains");
        expect(step(undefined, read([mountains]))?.event).toEqual(mountains);
      });
    });

    describe("With two matching events", () => {
      const first = event(2, 4, "Vacation Igor");
      it("takes the one that starts first", () => {
        expect(step(undefined, read([event(3, 9), first]))?.event).toEqual(first);
      });
      it("of two that start together takes the one that ends last", () => {
        const longer = event(2, 7, "Vacation Yulia");
        expect(step(undefined, read([first, longer]))?.event).toEqual(longer);
      });
      it("takes one that starts earlier in place of one whose Vacation has not begun", () => {
        expect(step(taken(event(3, 9)), read([event(3, 9), first]))).toEqual(taken(first));
      });
      it("counts no missed reading against the one it takes instead", () => {
        const memo = taken(event(3, 9), { missedAt: NOW_MS });
        expect(step(memo, read([first], 5))).toEqual(taken(first));
      });
      it("keeps the one whose Vacation runs", () => {
        const memo = taken(event(-1, 9), RAN);
        const earlier = event(-2, 1, "Vacation Igor");
        expect(step(memo, read([earlier, event(-1, 9)]))).toBe(memo);
      });
    });

    describe("With an event whose end was changed", () => {
      it("takes the new end at once", () => {
        for (const options of [{}, RAN]) {
          for (const until of [3, 9]) {
            const memo = taken(event(-1, 5), options);
            expect(step(memo, read([event(-1, until)]))).toEqual(taken(event(-1, until), options));
          }
        }
      });
    });

    describe("With one reading that lacks the event, or two less than 10 minutes apart", () => {
      const memo = taken(event(-1, 5), RAN);
      const missed = step(memo, read([]));
      it("keeps it", () => {
        expect(missed).toEqual({ ...memo, missedAt: NOW_MS });
        expect(step(missed, read([], 9))).toBe(missed);
      });
      it("keeps it however long that one reading stands", () => {
        expect(step(missed, read([]), { minutes: 60 })).toBe(missed);
      });
      it("forgets the reading that lacked it once one has it again", () => {
        expect(step(missed, read([event(-1, 5)], 9))).toEqual(memo);
      });
      it("counts anew after the clock moved back, over the same reading", () => {
        // The saved instant is moved to now with the clock, an hour before the reading.
        const back = NOW_MS - HOUR_MS;
        const reading = read([]);
        const atBack = calendarStep(
          { ...memo, missedAt: back },
          reading,
          SETTINGS,
          undefined,
          back,
        );
        expect(atBack).toEqual(memo);
        expect(step(atBack, reading)).toEqual(missed);
      });
    });

    describe("With two readings that lack it, 10 minutes apart or more", () => {
      it("drops it", () => {
        for (const options of [{}, RAN]) {
          const missed = step(taken(event(-1, 5), options), read([]));
          const dropped = step(missed, read([], 10));
          expect([dropped?.event, dropped?.missedAt]).toEqual([undefined, undefined]);
        }
      });
    });

    describe("With an event past its end that still runs, and readings without it", () => {
      it("keeps it, also when a later event matches", () => {
        const memo = taken(event(-5, -1), RAN);
        for (const events of [[], [event(0, 4)], [event(3, 9)]]) {
          expect(step(step(memo, read(events)), read(events, 30))).toBe(memo);
        }
      });
    });

    describe("With an unavailable, missing or unknown calendar", () => {
      it("keeps the memo as it is", () => {
        const memo = taken(event(-1, 5), {
          ...RAN,
          missedAt: NOW_MS - DAY_MS,
          dismissed: [event(-3, -2)],
        });
        for (const state of ["unavailable", "missing", "unknown"] as const) {
          for (const readAt of [undefined, NOW_MS]) {
            expect(step(memo, makeCalendarReading({ state, readAt }))).toBe(memo);
          }
        }
        expect(step(memo, undefined)).toBe(memo);
        expect(step(memo, makeCalendarReading({ readAt: undefined }))).toBe(memo);
      });
    });

    describe("With another calendar set", () => {
      const settings = { calendar: "ha:calendar.work" };
      const memo = taken(event(1, 5), { dismissed: [event(2, 3)], arrivedAt: NOW_MS - DAY_MS });
      it("drops the event and the dismissed ones, and takes nothing from a reading of the old one", () => {
        const next = step(memo, read([event(1, 5)]), { settings });
        expect(next).toEqual(
          makeCalendarMemo({ ref: "ha:calendar.work", arrivedAt: NOW_MS - DAY_MS }),
        );
      });
      it("takes an event of the new one", () => {
        const reading = { ...read([event(2, 3)]), ref: "ha:calendar.work" };
        expect(step(memo, reading, { settings })?.event).toEqual(event(2, 3));
      });
    });

    describe("With no calendar set", () => {
      it("gives none", () => {
        const settings = { calendar: undefined };
        expect(step(undefined, read([event(1, 5)]), { settings })).toBeUndefined();
        expect(step(taken(event(1, 5)), read([event(1, 5)]), { settings })).toBeUndefined();
      });
    });

    describe("With another text to look for", () => {
      const settings = { calendarMatch: "Trip" };
      it("drops an event that no longer matches at once", () => {
        for (const options of [{}, RAN]) {
          const next = step(taken(event(-1, 5), options), undefined, { settings });
          expect([next?.match, next?.event]).toEqual(["Trip", undefined]);
        }
      });
      it("keeps one that still matches", () => {
        const both = event(-1, 5, "Vacation trip");
        expect(step(taken(both, RAN), undefined, { settings })?.event).toEqual(both);
      });
    });

    describe("With a dismissed event, also when its end is later now", () => {
      it("does not take it", () => {
        const memo = makeCalendarMemo({ dismissed: [event(-1, 5)] });
        expect(step(memo, read([event(-1, 5)]))).toBe(memo);
        expect(step(memo, read([event(-1, 8)]))).toEqual({ ...memo, dismissed: [event(-1, 8)] });
      });
    });

    describe("With a dismissed event moved to another start", () => {
      it("takes it", () => {
        const memo = makeCalendarMemo({ dismissed: [event(1, 5)] });
        expect(step(memo, read([event(2, 6)]))?.event).toEqual(event(2, 6));
      });
    });

    describe("With a dismissed event made longer, after its old end", () => {
      it("does not take it", () => {
        // It was over half an hour ago; the calendar is read again only now.
        const until = NOW_MS - 30 * MINUTE_MS;
        const short = { ...event(-2, 0), until };
        const memo = makeCalendarMemo({ dismissed: [short] });
        const waiting = step(memo, read([short], -40), { minutes: -1 });
        expect(waiting).toBe(memo);
        expect(step(waiting, read([event(-2, 3)]))).toEqual(
          makeCalendarMemo({ dismissed: [event(-2, 3)] }),
        );
      });
    });

    describe("With a dismissed event over for less than 10 minutes, and a reading without it", () => {
      it("keeps it, as the calendar may show late that it is longer", () => {
        const memo = makeCalendarMemo({ dismissed: [event(-2, 0)] });
        expect(step(memo, read([], 9))).toBe(memo);
        expect(step(memo, read([], 10))).toEqual(makeCalendarMemo());
      });
    });

    describe("With two matching events that had begun when somebody arrived", () => {
      const memo = makeCalendarMemo({ arrivedAt: NOW_MS - HOUR_MS });
      const begun = [event(-3, 4, "Vacation Igor"), event(-2, 6, "Vacation Yulia")];
      it("takes neither", () => {
        expect(step(memo, read(begun))).toBe(memo);
      });
      it("takes one that begins after that", () => {
        expect(step(memo, read([...begun, event(5, 7)]))?.event).toEqual(event(5, 7));
      });
    });

    describe("With the start of the event taken moved by a day while its Vacation runs", () => {
      it("takes the changed event, and the Vacation goes on", () => {
        for (const [from, until] of [
          [-2, 5],
          [0, 6],
          [1, 6],
        ] as const) {
          const next = step(taken(event(-1, 5), RAN), read([event(from, until)]));
          expect(next).toEqual(taken(event(from, until), RAN));
        }
      });
      it("takes it also when it begins before the last arrival now", () => {
        const options = { ...RAN, arrivedAt: NOW_MS - 2 * DAY_MS };
        const next = step(taken(event(-1, 5), options), read([event(-3, 5)]));
        expect(next).toEqual(taken(event(-3, 5), options));
      });
      it("does not take an event with another title for it, nor one that does not overlap it", () => {
        const memo = taken(event(-1, 5), RAN);
        for (const other of [event(0, 6, "Vacation Yulia"), event(5, 8)]) {
          expect(step(memo, read([other]))).toEqual({ ...memo, missedAt: NOW_MS });
        }
      });
      it("does not take a dismissed event with its title for it", () => {
        const memo = taken(event(-1, 5), { ...RAN, dismissed: [event(-3, 2)] });
        expect(step(memo, read([event(-3, 2)]))?.event).toEqual(event(-1, 5));
      });
    });

    describe("With two dismissed events, one of them over", () => {
      it("forgets the one that is over and keeps the other", () => {
        const memo = makeCalendarMemo({ dismissed: [event(-3, -1), event(1, 5)] });
        expect(step(memo, read([event(1, 5)]))).toEqual(
          makeCalendarMemo({ dismissed: [event(1, 5)] }),
        );
      });
    });

    describe("With a range by hand that overlaps the event", () => {
      const planned = { from: NOW_MS + 4 * DAY_MS, until: NOW_MS + 9 * DAY_MS };
      it("dismisses the event", () => {
        const memo = taken(event(-1, 5));
        for (const reading of [read([event(-1, 5)]), undefined]) {
          expect(step(memo, reading, { planned })).toEqual(
            makeCalendarMemo({ dismissed: [event(-1, 5)] }),
          );
        }
      });
      it("dismisses every matching event it overlaps, and takes the one after it", () => {
        const events = [event(1, 5), event(4, 6, "Vacation Yulia"), event(9, 10)];
        expect(step(undefined, read(events), { planned })).toEqual(
          taken(event(9, 10), { dismissed: [event(1, 5), event(4, 6, "Vacation Yulia")] }),
        );
      });
    });

    describe("With a range by hand after the event", () => {
      it("keeps the event", () => {
        const planned = { from: NOW_MS + 5 * DAY_MS, until: NOW_MS + 9 * DAY_MS };
        const memo = taken(event(-1, 5), RAN);
        expect(step(memo, read([event(-1, 5)]), { planned })).toBe(memo);
      });
    });
  });

  describe("calendarProblems", () => {
    const missing = makeCalendarReading({ state: "missing", readAt: undefined });
    describe("With the calendar missing in Home Assistant", () => {
      it("raises vacation_calendar_missing for its ref", () => {
        expect(calendarProblems(SETTINGS, missing, false)).toEqual([
          problemVacationCalendarMissing(REF),
        ]);
      });
    });
    describe("With the house frozen, no reading, one of another calendar, or none set", () => {
      it("raises none", () => {
        expect([
          ...calendarProblems(SETTINGS, missing, true),
          ...calendarProblems(SETTINGS, undefined, false),
          ...calendarProblems(SETTINGS, { ...missing, ref: "ha:calendar.work" }, false),
          ...calendarProblems({ ...SETTINGS, calendar: undefined }, missing, false),
          ...calendarProblems(SETTINGS, { ...missing, state: "unavailable" }, false),
          ...calendarProblems(SETTINGS, { ...missing, state: "unknown" }, false),
        ]).toEqual([]);
      });
    });
  });
});

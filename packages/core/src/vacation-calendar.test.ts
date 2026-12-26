import { describe, expect, it } from "vitest";
import { makeCalendarMemo, makeCalendarReading } from "../test/builders.ts";
import type { PlannedVacation } from "./house-mode.ts";
import { DEFAULT_HOUSE_MODES } from "./model.ts";
import type { VacationSettings } from "./model.ts";
import { problemVacationCalendarMissing, problemVacationCalendarUnread } from "./status.ts";
import {
  CALENDAR_UNREAD_AFTER_MS,
  calendarProblems,
  calendarRead,
  calendarStep,
} from "./vacation-calendar.ts";
import type { CalendarEvent, CalendarMemo, CalendarReading } from "./vacation-calendar.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const REF = "ha:calendar.family";
const NOW_MS = Date.UTC(2026, 11, 1, 9);

const SETTINGS: VacationSettings = { ...DEFAULT_HOUSE_MODES.vacation, calendar: REF };

function inUtc(at: number): Temporal.ZonedDateTime {
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO("UTC");
}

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
  return calendarStep(
    memo,
    reading,
    { ...SETTINGS, ...options.settings },
    options.planned,
    inUtc(nowMs),
  );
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

    describe("With a matching event that begins in 14 days to the millisecond", () => {
      const at = Date.UTC(2026, 11, 1, 8);
      const takenAt = (nowMs: number): CalendarEvent | undefined => {
        const trip = {
          title: "Vacation",
          from: Date.UTC(2026, 11, 15, 8),
          until: Date.UTC(2026, 11, 20, 8),
        };
        const reading = makeCalendarReading({ readAt: nowMs, events: [trip] });
        return calendarStep(undefined, reading, SETTINGS, undefined, inUtc(nowMs))?.event;
      };
      it("takes it, and not a millisecond before", () => {
        expect(takenAt(at)).toBeDefined();
        expect(takenAt(at - 1)).toBeUndefined();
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
        expect(step(taken(event(3, 9)), read([event(3, 9), first]))?.event).toEqual(first);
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
          inUtc(back),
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

    describe("With two readings that lack the event that runs, and another that has begun", () => {
      const A = event(-1, 5, "Vacation Igor");
      const drop = (events: readonly CalendarEvent[], options = {}): CalendarMemo | undefined =>
        step(step(taken(A, { ...RAN, ...options }), read(events)), read(events, 10));
      it("lets that one take its place, of several the one that ends last, and the Vacation goes on", () => {
        const [b, c, later] = [event(-3, 2), event(-2, 4, "Vacation C"), event(3, 9)];
        expect(drop([b])).toEqual(taken(b, RAN));
        expect(drop([b, c, later])).toEqual(taken(c, { ...RAN, next: later }));
      });
      it("takes none that has not begun, is dismissed, or was there at the last arrival", () => {
        const b = event(-3, 6, "Vacation Yulia");
        expect(drop([event(1, 6)])).toEqual(makeCalendarMemo(RAN));
        expect(drop([b], { dismissed: [b] })).toEqual(makeCalendarMemo({ ...RAN, dismissed: [b] }));
        const arrivedAt = NOW_MS - 36 * HOUR_MS;
        expect(drop([b], { arrivedAt })).toEqual(makeCalendarMemo({ ...RAN, arrivedAt }));
      });
      it("does not take the next one, which the readings lack too", () => {
        expect(drop([], { next: event(-1, 9, "Vacation Yulia") })?.event).toBeUndefined();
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
      const memo = taken(event(-1, 5), {
        ...RAN,
        next: event(3, 8, "Vacation Yulia"),
        dismissed: [event(-3, -2)],
      });
      it("keeps the memo as it is", () => {
        for (const state of ["unavailable", "missing", "unknown"] as const) {
          for (const readAt of [undefined, NOW_MS]) {
            expect(step(memo, makeCalendarReading({ state, readAt }))).toBe(memo);
          }
        }
        expect(step(memo, undefined)).toBe(memo);
        expect(step(memo, makeCalendarReading({ readAt: undefined }))).toBe(memo);
      });
      it("forgets the reading that lacked the event", () => {
        const missed = { ...memo, missedAt: NOW_MS - DAY_MS };
        for (const state of ["unavailable", "missing", "unknown"] as const) {
          expect(step(missed, makeCalendarReading({ state, readAt: undefined }))).toEqual(memo);
        }
        expect(step(missed, undefined)).toEqual(memo);
        // It shows a value again, and was not read yet.
        expect(step(missed, makeCalendarReading({ readAt: undefined }))).toBe(missed);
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
          expect(step(memo, read([other]))).toEqual({ ...memo, next: other, missedAt: NOW_MS });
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

    describe("With a range by hand over two events of one title and start", () => {
      const planned = { from: NOW_MS + 2 * DAY_MS, until: NOW_MS + 9 * DAY_MS };
      const [short, long] = [event(1, 4), event(1, 6)];
      it("dismisses them as one, the one that ends last, and a second step changes nothing", () => {
        for (const events of [
          [short, long],
          [long, short],
        ]) {
          const memo = step(undefined, read(events), { planned });
          expect(memo).toEqual(makeCalendarMemo({ dismissed: [long] }));
          expect(step(memo, read(events), { planned })).toBe(memo);
          expect(step(memo, read(events))).toBe(memo);
        }
      });
      it("does so with one of them taken before", () => {
        const memo = step(taken(short), read([short, long]), { planned });
        expect(memo).toEqual(makeCalendarMemo({ dismissed: [long] }));
      });
      it("makes one of two that were saved, also without a reading", () => {
        const memo = makeCalendarMemo({ dismissed: [short, event(2, 3), long] });
        const tidy = makeCalendarMemo({ dismissed: [long, event(2, 3)] });
        expect(step(memo, undefined)).toEqual(tidy);
        expect(step(memo, read([short, event(2, 3), long]))).toEqual(tidy);
      });
    });

    describe("With a range by hand that overlaps the event while its Vacation runs", () => {
      const planned = { from: NOW_MS + 4 * DAY_MS, until: NOW_MS + 9 * DAY_MS };
      const memo = taken(event(-2, 5), RAN);
      it("takes another that has begun in the same step, of several the one that ends last", () => {
        const others = [event(-1, 2, "Vacation Igor"), event(-1, 3, "Vacation Yulia")];
        expect(step(memo, read([event(-2, 5), ...others]), { planned })).toEqual(
          taken(event(-1, 3, "Vacation Yulia"), { ...RAN, dismissed: [event(-2, 5)] }),
        );
      });
      it("takes none that has not begun, had begun before the last arrival, or is dismissed", () => {
        const igor = event(-1, 3, "Vacation Igor");
        const none = (options: Partial<CalendarMemo>, other: CalendarEvent): void => {
          const next = step({ ...memo, ...options }, read([event(-2, 5), other]), { planned });
          expect(next?.event).toBeUndefined();
        };
        none({}, event(1, 3, "Vacation Igor"));
        none({ arrivedAt: NOW_MS - HOUR_MS / 2 }, event(-3, 3, "Vacation Igor"));
        none({ dismissed: [igor] }, igor);
      });
    });

    describe("With a range by hand that overlaps an event more than 14 days ahead", () => {
      it("dismisses it as soon as a reading shows it, so it is not taken once the range is over", () => {
        // From 25 December to 20 January, and the family back on the 27th.
        const day = (month: number, date: number): number => Date.UTC(2026, month, date);
        const planned = { from: day(11, 25), until: day(11, 51) };
        const later = { title: "Vacation", from: day(11, 43), until: day(11, 51) };
        const readOn = (at: number): CalendarReading =>
          makeCalendarReading({ readAt: at, events: [later] });
        const onDay = (memo: CalendarMemo | undefined, at: number, range?: PlannedVacation) =>
          calendarStep(memo, readOn(at), SETTINGS, range, inUtc(at));
        const saved = onDay(undefined, day(11, 25), planned);
        expect(saved).toEqual(makeCalendarMemo({ dismissed: [later] }));
        expect(onDay(saved, day(11, 27))).toBe(saved);
        expect(onDay(saved, day(11, 44))).toBe(saved);
      });
    });

    describe("With another event that has begun by the end of the one taken", () => {
      const A = event(-3, 2);
      const B = event(-1, 6, "Vacation Yulia");
      const both = taken(A, { ...RAN, next: B });
      const atEnd = { minutes: 2 * 24 * 60 };
      it("keeps it as the next one, of several the one that ends last", () => {
        const c = event(1, 9, "Vacation C");
        expect(step(taken(A, RAN), read([A, B]))).toEqual(both);
        expect(step(taken(A, RAN), read([c, B, A]))?.next).toEqual(c);
        expect(step(both, read([A, B, c]))?.next).toEqual(c);
        expect(step(taken(A, RAN), read([A, event(2, 6)]))?.next).toEqual(event(2, 6));
      });
      it("of two that end together keeps the one that starts first", () => {
        const c = event(1, 6, "Vacation C");
        for (const events of [
          [A, B, c],
          [c, B, A],
        ]) {
          expect(step(taken(A, RAN), read(events))?.next).toEqual(B);
        }
      });
      it("has no next one that begins later, ends before it, or was there at the last arrival", () => {
        const others = [event(3, 6), event(-2, 1, "Vacation C"), event(-2, 2, "Vacation D")];
        const alone = taken(A, RAN);
        expect(step(alone, read([A, ...others]))).toBe(alone);
        const arrivedAt = NOW_MS - 2 * DAY_MS;
        const memo = taken(event(-1, 2), { ...RAN, arrivedAt });
        expect(step(memo, read([event(-1, 2), event(-9, 9, "Vacation E")]))).toBe(memo);
      });
      it("takes its place at that end, also when the calendar cannot be read", () => {
        expect(step(both, undefined, atEnd)).toEqual(taken(B, RAN));
        expect(step(both, read([B], atEnd.minutes))).toEqual(taken(B, RAN));
      });
      it("counts the first reading that lacks it there as one missed", () => {
        expect(step(both, read([], atEnd.minutes))).toEqual(
          taken(B, { ...RAN, missedAt: NOW_MS + 2 * DAY_MS }),
        );
      });
      it("counts no reading from before its turn against it", () => {
        const missed = { ...both, missedAt: NOW_MS + 2 * DAY_MS - 30 * MINUTE_MS };
        expect(step(missed, makeCalendarReading({ readAt: undefined }), atEnd)).toEqual(
          taken(B, RAN),
        );
        expect(step(missed, read([], atEnd.minutes))).toEqual(
          taken(B, { ...RAN, missedAt: NOW_MS + 2 * DAY_MS }),
        );
      });
      it("keeps the next one through a reading that lacks both, not through one that lacks only it", () => {
        expect(step(both, read([]))).toEqual({ ...both, missedAt: NOW_MS });
        expect(step(both, read([A]))).toEqual(taken(A, RAN));
      });
      it("follows the next one's end, and drops it once it was moved past that end or a range by hand overlaps it", () => {
        const longer = event(-1, 9, "Vacation Yulia");
        expect(step(both, read([A, longer]))?.next).toEqual(longer);
        const moved = event(3, 9, "Vacation Yulia");
        expect(step(both, read([moved], atEnd.minutes))?.event).toEqual(A);
        const planned = { from: B.until - DAY_MS, until: B.until + DAY_MS };
        expect(step(both, undefined, { planned })).toEqual(taken(A, { ...RAN, dismissed: [B] }));
      });
      it("does not take its place once it is over too, or its title does not match any more", () => {
        expect(step(both, undefined, { minutes: 6 * 24 * 60 })?.event).toEqual(A);
        const igor = taken(event(-3, 2, "Vacation Igor"), { ...RAN, next: B });
        const settings = { calendarMatch: "igor" };
        expect(step(igor, undefined, { settings })?.next).toBeUndefined();
      });
      it("does not take its place while its Vacation has not begun", () => {
        const waiting = taken(A, { next: B });
        expect(step(waiting, undefined, atEnd)?.event).toEqual(A);
      });
    });

    describe("With an arrival that ended one event for good, and another on its first day then", () => {
      it("takes the other one, not one whose first day was over", () => {
        const memo = makeCalendarMemo({ arrivedAt: NOW_MS });
        const morning = { ...event(0, 4), from: NOW_MS - 2 * HOUR_MS };
        const evening = { ...event(0, 4), from: NOW_MS - 13 * HOUR_MS };
        expect(step(memo, read([morning], 60))?.event).toEqual(morning);
        expect(step(memo, read([morning], 3 * 24 * 60))?.event).toEqual(morning);
        expect(step(memo, read([evening], 60))).toBe(memo);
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

  describe("calendarRead", () => {
    const of = (reading: CalendarReading | undefined, settings = SETTINGS) =>
      calendarRead(settings, reading);
    describe("With no calendar set", () => {
      it("is undefined", () => {
        expect(of(read([]), { ...SETTINGS, calendar: undefined })).toBeUndefined();
      });
    });
    describe("With the calendar set read, with events or none", () => {
      it("is `read`", () => {
        expect([of(read([])), of(read([event(1, 2)]))]).toEqual(["read", "read"]);
      });
    });
    describe("With it not read yet, one of another calendar, or the link down", () => {
      it("is `unread`", () => {
        expect([
          of(undefined),
          of(makeCalendarReading({ readAt: undefined })),
          of({ ...read([]), ref: "ha:calendar.work" }),
          of(makeCalendarReading({ state: "unknown", readAt: undefined })),
        ]).toEqual(["unread", "unread", "unread", "unread"]);
      });
    });
    describe("With questions that failed since the last reading", () => {
      it("is `unread`, until one is answered", () => {
        const failing = { ...read([event(1, 2)]), unreadSince: NOW_MS + 30 * MINUTE_MS };
        expect(of(failing)).toBe("unread");
        expect(of({ ...failing, unreadSince: undefined })).toBe("read");
      });
    });
    describe("With one that shows no value, or that Home Assistant does not have", () => {
      it("is `unavailable`, also with events of an earlier reading", () => {
        for (const state of ["unavailable", "missing"] as const) {
          const reading = makeCalendarReading({ state, readAt: undefined, events: [event(1, 2)] });
          expect(of(reading)).toBe("unavailable");
        }
      });
    });
  });

  describe("calendarProblems", () => {
    const missing = makeCalendarReading({ state: "missing", readAt: undefined });
    /** The calendar with no reading for so long, by failed questions or as it shows no value. */
    const unread = (ms: number): readonly CalendarReading[] => {
      const unreadSince = NOW_MS - ms;
      return [
        makeCalendarReading({ readAt: unreadSince - HOUR_MS, unreadSince }),
        makeCalendarReading({ readAt: undefined, unreadSince }),
        makeCalendarReading({ state: "unavailable", readAt: undefined, unreadSince }),
      ];
    };
    describe("With the calendar missing in Home Assistant", () => {
      it("raises vacation_calendar_missing for its ref", () => {
        expect(calendarProblems(SETTINGS, missing, false, NOW_MS)).toEqual([
          problemVacationCalendarMissing(REF),
        ]);
      });
    });
    describe("With no reading for less than an hour", () => {
      it("no problem", () => {
        for (const reading of unread(CALENDAR_UNREAD_AFTER_MS - 1)) {
          expect(calendarProblems(SETTINGS, reading, false, NOW_MS)).toEqual([]);
        }
      });
    });
    describe("With no reading for an hour", () => {
      it("vacation_calendar_unread, a warning", () => {
        expect(CALENDAR_UNREAD_AFTER_MS).toBe(HOUR_MS);
        for (const reading of unread(HOUR_MS)) {
          const problems = calendarProblems(SETTINGS, reading, false, NOW_MS);
          expect(problems).toEqual([problemVacationCalendarUnread(REF)]);
          expect(problems[0]?.severity).toBe("warning");
        }
      });
    });
    describe("With a calendar that Home Assistant does not have", () => {
      it("only vacation_calendar_missing", () => {
        const reading = { ...missing, unreadSince: NOW_MS - 2 * HOUR_MS };
        expect(calendarProblems(SETTINGS, reading, false, NOW_MS)).toEqual([
          problemVacationCalendarMissing(REF),
        ]);
      });
    });
    describe("With the house frozen, or no calendar set", () => {
      it("no problem", () => {
        for (const reading of unread(2 * HOUR_MS)) {
          expect(calendarProblems(SETTINGS, reading, true, NOW_MS)).toEqual([]);
          const none = { ...SETTINGS, calendar: undefined };
          expect(calendarProblems(none, reading, false, NOW_MS)).toEqual([]);
        }
      });
    });
    describe("With the house frozen, no reading, one of another calendar, or none set", () => {
      it("raises none", () => {
        expect([
          ...calendarProblems(SETTINGS, missing, true, NOW_MS),
          ...calendarProblems(SETTINGS, undefined, false, NOW_MS),
          ...calendarProblems(SETTINGS, { ...missing, ref: "ha:calendar.work" }, false, NOW_MS),
          ...calendarProblems({ ...SETTINGS, calendar: undefined }, missing, false, NOW_MS),
          ...calendarProblems(SETTINGS, { ...missing, state: "unavailable" }, false, NOW_MS),
          ...calendarProblems(SETTINGS, { ...missing, state: "unknown" }, false, NOW_MS),
        ]).toEqual([]);
      });
    });
  });
});

import type { CalendarReading } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { createManualClock } from "../test/manual-clock.ts";
import { CALENDAR_READ_MS, createCalendarWatch, parseEvents } from "./ha-calendar.ts";

const FAMILY = "calendar.family";
const ZONE = "Europe/Amsterdam";

/** What Home Assistant answers `calendar.get_events` with. */
function answer(events: unknown, entityId = FAMILY): unknown {
  return { context: { id: "x" }, response: { [entityId]: { events } } };
}

const read = (events: unknown, zone = ZONE): ReturnType<typeof parseEvents> =>
  parseEvents(answer(events), FAMILY, zone);

const allDay = (start: string, end: string, summary: unknown = "Vacation"): unknown => ({
  start,
  end,
  summary,
});

const TRIP = allDay("2026-12-25", "2026-12-29", "Trip");
/** `TRIP` as read in Amsterdam (UTC+1). */
const TRIP_READ = {
  title: "Trip",
  from: Date.UTC(2026, 11, 24, 23),
  until: Date.UTC(2026, 11, 28, 23),
};

const T = Date.UTC(2026, 11, 1, 9);
const MINUTE_MS = 60 * 1000;

/** A watch of the family's calendar, whose entity is in `state`. */
function watching(state: CalendarReading["state"] = "available") {
  const clock = createManualClock(T);
  const entity = { state, answers: true };
  let heard = (): void => undefined;
  const watch = createCalendarWatch({
    clock,
    stateOf: () => entity.state,
    send: () =>
      entity.answers ? Promise.resolve(answer([TRIP])) : Promise.reject(new Error("no answer")),
    changed: () => {
      heard();
    },
    failed: () => {
      heard();
    },
  });
  /** Does `act`, which leads to a question, and waits until it was answered or failed. */
  const asked = async (act: () => void): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    heard = () => {
      resolve(undefined);
    };
    act();
    await promise;
  };
  return {
    clock,
    watch,
    since: () => watch.reading()?.unreadSince,
    /** The watch starts, with a question that is answered or not. */
    starts: (answers: boolean) =>
      asked(() => {
        entity.answers = answers;
        watch.watch(FAMILY, ZONE, undefined);
      }),
    /** The next question, half an hour after the last. */
    next: (answers: boolean) =>
      asked(() => {
        entity.answers = answers;
        clock.advance(CALENDAR_READ_MS);
      }),
    /** The entity shows a value again, so that it is asked at once. */
    returns: (answers: boolean) =>
      asked(() => {
        entity.answers = answers;
        entity.state = "available";
        watch.refresh();
      }),
    /** The entity's state changes to one that asks nothing. */
    shows: (next: Exclude<CalendarReading["state"], "available">) => {
      entity.state = next;
      watch.refresh();
    },
  };
}

describe("ha-calendar", () => {
  describe("createCalendarWatch", () => {
    describe("With a question that fails", () => {
      it("gives unreadSince from the first failure", async () => {
        const w = watching();
        await w.starts(true);
        expect(w.since()).toBeUndefined();
        await w.next(false);
        expect(w.since()).toBe(T + CALENDAR_READ_MS);
      });
      it("keeps it over the next failures", async () => {
        const w = watching();
        await w.starts(false);
        await w.next(false);
        await w.next(false);
        expect(w.since()).toBe(T);
      });
    });

    describe("With an entity that shows unavailable", () => {
      it("gives unreadSince from then on", async () => {
        const w = watching();
        await w.starts(true);
        w.clock.advance(5 * MINUTE_MS);
        w.shows("unavailable");
        w.clock.advance(MINUTE_MS);
        w.watch.refresh();
        expect(w.since()).toBe(T + 5 * MINUTE_MS);
      });
      it("keeps it when the entity comes back and the question fails", async () => {
        const w = watching("unavailable");
        w.watch.watch(FAMILY, ZONE, undefined);
        w.clock.advance(5 * MINUTE_MS);
        await w.returns(false);
        expect(w.since()).toBe(T);
      });
      it("keeps it when the house's zone changes", () => {
        const w = watching("unavailable");
        w.watch.watch(FAMILY, ZONE, undefined);
        w.clock.advance(5 * MINUTE_MS);
        w.watch.watch(FAMILY, "UTC", undefined);
        expect(w.since()).toBe(T);
      });
    });

    describe("After a reading, or a lost link", () => {
      it("gives none", async () => {
        const read = watching();
        await read.starts(false);
        await read.next(true);
        expect(read.watch.reading()).toMatchObject({ readAt: T + CALENDAR_READ_MS });
        expect(read.since()).toBeUndefined();

        const lost = watching();
        await lost.starts(false);
        lost.shows("unknown");
        expect(lost.since()).toBeUndefined();
        lost.clock.advance(MINUTE_MS);
        await lost.returns(false);
        expect(lost.since()).toBe(T + MINUTE_MS);
      });
    });

    describe("With another calendar watched", () => {
      it("starts anew", () => {
        const w = watching("unavailable");
        w.watch.watch(FAMILY, ZONE, undefined);
        w.clock.advance(5 * MINUTE_MS);
        w.watch.watch("calendar.work", ZONE, undefined);
        expect(w.since()).toBe(T + 5 * MINUTE_MS);
      });
    });
  });

  describe("parseEvents", () => {
    describe("With an event of two instants and one of two dates", () => {
      it("gives their epoch milliseconds, the dates from midnight to midnight in the house's zone", () => {
        const flight = {
          start: "2026-12-25T10:00:00+01:00",
          end: "2026-12-25T12:30:00.250000Z",
          summary: "Flight",
          description: "Seat 12A",
          location: "Schiphol",
        };
        expect(read([flight, TRIP])).toEqual([
          {
            title: "Flight",
            from: Date.UTC(2026, 11, 25, 9),
            until: Date.UTC(2026, 11, 25, 12, 30, 0, 250),
          },
          TRIP_READ,
        ]);
      });
    });

    describe("With an all-day event over a clock change", () => {
      it("ends at midnight of the house's zone", () => {
        // The clocks go back on 2026-10-25: from UTC+2 to UTC+1.
        expect(read([allDay("2026-10-24", "2026-10-26")])).toEqual([
          { title: "Vacation", from: Date.UTC(2026, 9, 23, 22), until: Date.UTC(2026, 9, 25, 23) },
        ]);
      });

      it("starts at the first instant of a date whose midnight is skipped", () => {
        // In Santiago 2026-09-06 begins at 01:00, UTC-3.
        expect(read([allDay("2026-09-06", "2026-09-07")], "America/Santiago")).toEqual([
          { title: "Vacation", from: Date.UTC(2026, 8, 6, 4), until: Date.UTC(2026, 8, 7, 3) },
        ]);
      });
    });

    describe("With an event without a title, start or end, or one that ends before it starts", () => {
      it.each([
        ["no title", { start: "2026-12-25", end: "2026-12-26" }],
        ["a title that is no text", allDay("2026-12-25", "2026-12-26", 7)],
        ["a blank title", allDay("2026-12-25", "2026-12-26", " \n ")],
        ["no start", { end: "2026-12-26", summary: "Vacation" }],
        ["no end", { start: "2026-12-25", summary: "Vacation" }],
        ["a date that does not exist", allDay("2026-02-30", "2026-03-02")],
        ["a time without an offset", allDay("2026-12-25T10:00:00", "2026-12-25T11:00:00")],
        ["an end before its start", allDay("2026-12-26", "2026-12-25")],
        ["an end at its start", allDay("2026-12-25", "2026-12-25")],
        ["no fields at all", null],
      ])("leaves it out and keeps the others: %s", (_what, event) => {
        expect(read([event, TRIP])).toEqual([TRIP_READ]);
      });
    });

    describe("With a long title, one of many lines, or one of more than 1024 characters", () => {
      const titles = (summary: string): unknown =>
        read([allDay("2026-12-25", "2026-12-26", summary)])?.map((event) => event.title);

      it("gives the long one in full, so that the text to look for is found at its end", () => {
        const long = "Igor, Yulia and the children at the grandparents' house by the sea: Vacation";
        expect(long.indexOf("Vacation")).toBeGreaterThan(64);
        expect(titles(long)).toEqual([long]);
      });

      it("gives the others on one line, cut to 1024 characters", () => {
        expect(titles("  Vacation\r\nin\u0000Rome ")).toEqual(["Vacation in Rome"]);
        expect(titles("🏖".repeat(1024))).toEqual(["🏖".repeat(1024)]);
        expect(titles("🏖".repeat(1025))).toEqual(["🏖".repeat(1024)]);
      });
    });

    describe("With no events", () => {
      it("gives an empty reading", () => {
        expect(read([])).toEqual([]);
      });
    });

    describe("With an answer of another shape", () => {
      it.each([
        ["nothing", undefined],
        ["a call without a response", { context: {} }],
        ["a response without the calendar", { context: {}, response: {} }],
        ["the events of another calendar", answer([TRIP], "calendar.work")],
        ["a calendar without events", { context: {}, response: { [FAMILY]: {} } }],
        ["events that are no list", answer({ 0: TRIP })],
      ])("gives no reading: %s", (_what, raw) => {
        expect(parseEvents(raw, FAMILY, ZONE)).toBeUndefined();
      });
    });
  });
});

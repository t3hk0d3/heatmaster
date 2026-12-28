/**
 * The calendar that plans a Vacation, read from Home Assistant: what to ask, when, and how an answer
 * is read. The one question is `calendar.get_events`, a service that only answers: nothing is ever
 * written to a calendar. The titles are private (H16): none goes into a log or an error, and nothing
 * but title, start and end of an event is kept.
 */

import type { CalendarEvent, CalendarReading } from "@heatmaster/core";
import { CALENDAR_AHEAD_MS, startOfDay } from "@heatmaster/core";
import type { Clock } from "./clock.ts";
import { codeOf } from "./errors.ts";

/** How long after a question the next one is asked, answered or not. */
export const CALENDAR_READ_MS = 30 * 60 * 1000;
/** The farthest a question goes, whatever `readTo` says: a mistyped year asks for no century. */
export const CALENDAR_MAX_AHEAD_MS = 2 * 365 * 24 * 60 * 60 * 1000;
/** How long a question waits for its answer. */
export const CALENDAR_TIMEOUT_MS = 10 * 1000;
/** The most characters kept of a title: only against abuse, as the match text may be at its end. */
export const MAX_TITLE_LENGTH = 1024;

/** The question as sent, without its id. Home Assistant answers it only with `return_response`. */
export type CalendarQuestion = Readonly<{
  type: "call_service";
  domain: "calendar";
  service: "get_events";
  service_data: Readonly<{ start_date_time: string; end_date_time: string }>;
  target: Readonly<{ entity_id: string }>;
  return_response: true;
}>;

function questionFor(entityId: string, fromMs: number, toMs: number): CalendarQuestion {
  return {
    type: "call_service",
    domain: "calendar",
    service: "get_events",
    service_data: {
      start_date_time: new Date(fromMs).toISOString(),
      end_date_time: new Date(toMs).toISOString(),
    },
    target: { entity_id: entityId },
    return_response: true,
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A date as its first instant in the zone, or a time with an offset as its instant; undefined for
 * anything else. Without an offset a time could be hours off, so it is not guessed.
 */
function parseInstant(value: unknown, timeZone: string): number | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return DATE.test(value)
      ? startOfDay(Temporal.PlainDate.from(value), timeZone)
      : Temporal.Instant.from(value).epochMilliseconds;
  } catch {
    return undefined;
  }
}

/**
 * A title on one line, undefined when nothing is left. It is not cut to the length of a name: the
 * core looks for the match text in it (H12), and the page shortens what it shows.
 */
function parseTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.replace(/\p{Cc}+/gu, " ").trim();
  const title = Array.from(line).slice(0, MAX_TITLE_LENGTH).join("").trimEnd();
  return title === "" ? undefined : title;
}

/**
 * The events of `entityId` in the answer to a question, in its order. An all-day event has dates and
 * runs from the midnight its first day begins with to the one its last day ends with, in the house's
 * zone. An event without a title, start or end, or one that does not end after it starts, is left
 * out. Undefined when the answer holds no list of that calendar's events: that is no reading, not an
 * empty one.
 */
export function parseEvents(
  raw: unknown,
  entityId: string,
  timeZone: string,
): readonly CalendarEvent[] | undefined {
  const response = isRecord(raw) ? raw.response : undefined;
  const calendar = isRecord(response) ? response[entityId] : undefined;
  const listed = isRecord(calendar) ? calendar.events : undefined;
  if (!Array.isArray(listed)) return undefined;
  const events: CalendarEvent[] = [];
  for (const item of listed as unknown[]) {
    if (!isRecord(item)) continue;
    const title = parseTitle(item.summary);
    const from = parseInstant(item.start, timeZone);
    const until = parseInstant(item.end, timeZone);
    if (title === undefined || from === undefined || until === undefined || until <= from) continue;
    events.push({ title, from, until });
  }
  return events;
}

/** What the watch needs of the link. */
export type CalendarWatchDeps = Readonly<{
  clock: Clock;
  /** The entity's state as `CalendarReading` has it; `unknown` while the link is not up. */
  stateOf(entityId: string): CalendarReading["state"];
  /** Sends the question; rejects with a `HeatmasterError` that has Home Assistant's code. */
  send(question: CalendarQuestion): Promise<unknown>;
  /** A new reading is there. */
  changed(): void;
  /** A question failed with this code, or was not answered (`timeout`). */
  failed(code: string): void;
}>;

export type CalendarWatch = Readonly<{
  /** See `HaLink.watchCalendar`. */
  watch(entityId: string | undefined, timeZone: string, readTo: number | undefined): void;
  /** Takes in the entity's state: true when it changed. Called whenever it may have. */
  refresh(): boolean;
  /** See `HaLink.calendar`. */
  reading(): CalendarReading | undefined;
}>;

/**
 * Watches one calendar. At most one question is open, and while the entity shows a value one timer
 * runs for the next. A question that another one replaced, or that the entity's state, the link, the
 * calendar or the zone left behind, counts for nothing: neither its answer nor its failure is heard.
 */
export function createCalendarWatch(deps: CalendarWatchDeps): CalendarWatch {
  const { clock } = deps;
  let entityId: string | undefined;
  let timeZone = "UTC";
  let readTo: number | undefined;
  let state: CalendarReading["state"] = "unknown";
  let readAt: number | undefined;
  let unreadSince: number | undefined;
  let events: readonly CalendarEvent[] = [];
  // When the last question was asked, and how far it went.
  let askedAt = 0;
  let askedTo = 0;
  // Ends the open question unheard.
  let closeQuestion: (() => void) | undefined;
  let cancelNext: (() => void) | undefined;

  function quiet(): void {
    closeQuestion?.();
    closeQuestion = undefined;
    cancelNext?.();
    cancelNext = undefined;
  }

  /** How far a question asked at `at` goes. */
  function endFor(at: number): number {
    return Math.max(at + CALENDAR_AHEAD_MS, Math.min(readTo ?? 0, at + CALENDAR_MAX_AHEAD_MS));
  }

  function ask(): void {
    if (entityId === undefined) return;
    quiet();
    cancelNext = clock.after(CALENDAR_READ_MS, ask);
    const [asked, zone, from] = [entityId, timeZone, clock.nowMs()];
    askedAt = from;
    askedTo = endFor(from);

    let open = true;
    /** Closes this question: true when it was open. */
    const close = (): boolean => {
      const was = open;
      open = false;
      cancelTimeout();
      return was;
    };
    const fail = (code: string): void => {
      if (!close()) return;
      unreadSince ??= clock.nowMs();
      deps.failed(code);
    };
    const cancelTimeout = clock.after(CALENDAR_TIMEOUT_MS, () => {
      fail("timeout");
    });
    closeQuestion = close;

    deps.send(questionFor(asked, from, askedTo)).then(
      (answer) => {
        const found = parseEvents(answer, asked, zone);
        if (found === undefined) {
          fail("answer_invalid");
          return;
        }
        if (!close()) return;
        events = found;
        // When it was asked: the calendar may have changed since.
        readAt = from;
        unreadSince = undefined;
        deps.changed();
      },
      (error: unknown) => {
        fail(codeOf(error) ?? "unknown_error");
      },
    );
  }

  function refresh(): boolean {
    const next = entityId === undefined ? "unknown" : deps.stateOf(entityId);
    if (next === state) return false;
    state = next;
    if (state === "available") {
      ask();
    } else {
      // What was read before does not count as read once the calendar comes back (H15).
      quiet();
      readAt = undefined;
      // Without the link nobody can tell whether the calendar answers.
      unreadSince = state === "unknown" ? undefined : (unreadSince ?? clock.nowMs());
    }
    return true;
  }

  return {
    watch(nextId, nextZone, nextReadTo) {
      readTo = nextReadTo;
      if (nextId === entityId && nextZone === timeZone) {
        // Against the end the last question could have had: one from now would move on with the clock
        // and ask at every call.
        if (state === "available" && endFor(askedAt) > askedTo) ask();
        return;
      }
      // The instants of all-day events belong to the zone they were read in.
      quiet();
      // The same calendar in another zone has still given no reading.
      if (nextId !== entityId) unreadSince = undefined;
      entityId = nextId;
      timeZone = nextZone;
      state = "unknown";
      readAt = undefined;
      events = [];
      refresh();
    },
    refresh,
    reading() {
      return entityId === undefined
        ? undefined
        : { ref: `ha:${entityId}`, state, readAt, unreadSince, events };
    },
  };
}

import type { PlannedVacation } from "./house-mode.ts";
import type { VacationSettings } from "./model.ts";
import { problemVacationCalendarMissing, problemVacationCalendarUnread } from "./status.ts";
import type { Problem } from "./status.ts";

/** How far ahead an event is taken (H12). */
export const CALENDAR_AHEAD_MS = 14 * 24 * 60 * 60 * 1000;

/** How far apart two readings that lack the event taken are before it is dropped (H15). */
export const CALENDAR_MISS_MS = 10 * 60 * 1000;

/** How long the calendar set gives no reading, with the link up, before that is a problem. */
export const CALENDAR_UNREAD_AFTER_MS = 60 * 60 * 1000;

/** How long the first day of an event is at least, for one that begins late in the evening (H11a). */
const FIRST_DAY_MS = 12 * 60 * 60 * 1000;

/** An event of the calendar, `from` inclusive, `until` exclusive. */
export type CalendarEvent = Readonly<{ title: string; from: number; until: number }>;

/**
 * What the link read of the calendar `ref`: its events (running, or to come) as of `readAt`,
 * undefined while none were read. `state`: the entity's (`unknown` while the Home Assistant link is
 * down, `missing` when Home Assistant does not have it). `readAt` is undefined again from when the
 * entity stops showing a value until the next reading, so that no old one counts as new (H15).
 * `unreadSince`: since when it has given no reading while the link was up, by a question that failed
 * or an entity that shows no value; undefined after a reading and while the link is down.
 */
export type CalendarReading = Readonly<{
  ref: string;
  state: "available" | "unavailable" | "missing" | "unknown";
  readAt: number | undefined;
  unreadSince: number | undefined;
  events: readonly CalendarEvent[];
}>;

/**
 * Whether there is a current reading of the calendar set (H15): `unread` also after it came back,
 * until its next reading, while the link is down, and from a question that failed until one is
 * answered; `unavailable` while it shows no value or Home Assistant lacks it.
 */
export type CalendarRead = "read" | "unread" | "unavailable";

/**
 * What is saved of the calendar `ref` (in `HouseState.calendar`). `event`: the one taken, whose
 * title contains `match`. `startedAt`: when its Vacation began (H11). `missedAt`: the first reading
 * that lacks it (H15). `next`: the event that takes its place at its end, as both are one Vacation
 * (H12; `vacationUntil`). `arrivedAt`: the last arrival that ended a calendar Vacation for good (H14).
 * `dismissed`: the events ignored by a person or replaced by a range by hand, until they are over.
 */
export type CalendarMemo = Readonly<{
  ref: string;
  match: string;
  event: CalendarEvent | undefined;
  startedAt: number | undefined;
  missedAt: number | undefined;
  next: CalendarEvent | undefined;
  arrivedAt: number | undefined;
  dismissed: readonly CalendarEvent[];
}>;

/**
 * H11a: whether an arrival at `atMs` only stops the event's Vacation, so that it waits for an empty
 * house again: on the event's first day in the house's zone and in its first 12 hours, or before it
 * once the event was moved. Later an arrival ends it for good, and no event that had begun by then
 * is taken any more (H14). With `false` here that holds for an arrival on any day.
 *
 * The panel repeats this rule in `packages/web/src/vacation.ts`, and no test compares the two: who
 * changes one changes both.
 */
export function arrivalOnlyStops(event: CalendarEvent, atMs: number, timeZone: string): boolean {
  const dateOf = (ms: number): Temporal.PlainDate =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toPlainDate();
  if (atMs < event.from + FIRST_DAY_MS) return true;
  return Temporal.PlainDate.compare(dateOf(atMs), dateOf(event.from)) <= 0;
}

/** A title that contains the text to look for, ignoring case (H12). */
function matches(title: string, match: string): boolean {
  return title.toLowerCase().includes(match.toLowerCase());
}

/** What tells an event from the others of its calendar: its end may change (H14). */
export type EventKey = Pick<CalendarEvent, "title" | "from">;

/** The same event of a calendar: one keeps its title and start. */
export function isSame(a: EventKey, b: EventKey): boolean {
  return a.title === b.title && a.from === b.from;
}

function overlap(a: PlannedVacation, b: PlannedVacation): boolean {
  return a.from < b.until && b.from < a.until;
}

/** The event that starts first, and of these the one that ends last (H12); the first of equals. */
function firstOf(events: readonly CalendarEvent[]): CalendarEvent | undefined {
  let best: CalendarEvent | undefined;
  for (const event of events) {
    if (
      best === undefined ||
      event.from < best.from ||
      (event.from === best.from && event.until > best.until)
    ) {
      best = event;
    }
  }
  return best;
}

/** The event that ends last, and of these the one that starts first; the first of equals. */
function lastOf(events: readonly CalendarEvent[]): CalendarEvent | undefined {
  let best: CalendarEvent | undefined;
  for (const event of events) {
    if (
      best === undefined ||
      event.until > best.until ||
      (event.until === best.until && event.from < best.from)
    ) {
      best = event;
    }
  }
  return best;
}

/** The events with one for each title and start, the one that ends last. */
function onePerKey(events: readonly CalendarEvent[]): readonly CalendarEvent[] {
  const best = events.map((event) => firstOf(events.filter((other) => isSame(other, event))));
  return [...new Set(best.filter((event) => event !== undefined))];
}

/** When the Vacation of the event taken is over by the calendar: at the end of `next`, if any (H12). */
export function vacationUntil(event: CalendarEvent, { next }: Pick<CalendarMemo, "next">): number {
  return (next ?? event).until;
}

/** Whether `other` has begun by the end of `event` and goes on past it: both are one Vacation (H12). */
function goesOn(event: CalendarEvent, other: CalendarEvent): boolean {
  return other.from <= event.until && other.until > event.until;
}

/** `event` with the end that `events` give it now; itself when that is the same, or not known. */
function followed(event: CalendarEvent, events: readonly CalendarEvent[]): CalendarEvent {
  const now = firstOf(events.filter((other) => isSame(other, event)));
  return now === undefined || now.until === event.until ? event : now;
}

function sameMemo(a: CalendarMemo, b: CalendarMemo): boolean {
  return (
    a.ref === b.ref &&
    a.match === b.match &&
    a.event === b.event &&
    a.startedAt === b.startedAt &&
    a.missedAt === b.missedAt &&
    a.next === b.next &&
    a.arrivedAt === b.arrivedAt &&
    a.dismissed.length === b.dismissed.length &&
    a.dismissed.every((event, i) => event === b.dismissed[i])
  );
}

/**
 * The event taken as a reading at `readAt` shows it, and the first reading that lacks it (H15):
 * - with its present end;
 * - else, once changed, as the one of `changed` that has its title and overlaps it;
 * - else kept, and dropped by a second reading `CALENDAR_MISS_MS` or more after the first.
 */
function readStep(
  event: CalendarEvent,
  missedAt: number | undefined,
  events: readonly CalendarEvent[],
  changed: readonly CalendarEvent[],
  readAt: number,
  nowMs: number,
): Pick<CalendarMemo, "event" | "missedAt"> {
  if (events.some((other) => isSame(other, event))) {
    return { event: followed(event, events), missedAt: undefined };
  }
  const moved = firstOf(
    changed.filter((other) => other.title === event.title && overlap(other, event)),
  );
  if (moved !== undefined) return { event: moved, missedAt: undefined };
  // The clock moved back since this reading: with `missedAt` moved to now, it would count twice.
  if (readAt > nowMs) return { event, missedAt: undefined };
  const since = missedAt !== undefined && missedAt <= readAt ? missedAt : readAt;
  return readAt - since >= CALENDAR_MISS_MS
    ? { event: undefined, missedAt: undefined }
    : { event, missedAt: since };
}

/**
 * The event that takes the place of `event` at its end (H12), of `candidates` the one that ends last,
 * so that the Vacation is known as far ahead as one saved event can tell; undefined for none. The
 * `saved` one stays while no reading shows better: `events` are those of the reading, empty without
 * one. A reading that shows neither `event` nor what became of the saved one may be a calendar that
 * is only starting.
 */
function nextStep(
  event: CalendarEvent,
  saved: CalendarEvent | undefined,
  events: readonly CalendarEvent[],
  candidates: readonly CalendarEvent[],
): CalendarEvent | undefined {
  const found = lastOf(candidates.filter((other) => goesOn(event, other)));
  if (saved === undefined) return found;
  if (found !== undefined) {
    return isSame(found, saved) && found.until === saved.until ? saved : found;
  }
  const changed = (other: CalendarEvent): boolean =>
    other.title === saved.title && overlap(other, saved);
  const shown = events.some((other) => isSame(other, event) || changed(other));
  return shown || !goesOn(event, saved) ? undefined : saved;
}

/**
 * Which event of the calendar is taken (H12 to H15), over the memo saved and what the link read.
 * `planned` is the range by hand. Undefined with no calendar set; `memo` itself when nothing changes.
 *
 * - Only an available calendar's reading counts, and only one of the calendar set. Another calendar
 *   starts anew, but for the last arrival.
 * - An event that overlaps the range by hand is dismissed for good, however far ahead it is, as soon
 *   as a reading shows it (H13). A dismissed one follows its end in the calendar, and is forgotten
 *   once a reading `CALENDAR_MISS_MS` or more after its end does not show it longer: the calendar may
 *   tell of a new end late. Of two with one title and start, only the one that ends last is saved.
 * - No event is taken that had begun when an arrival ended a Vacation for good, but for one on its
 *   first day then (H14, `arrivalOnlyStops`).
 * - Until its Vacation begins, the event taken gives way to one that starts earlier. While it runs,
 *   only its own changes count, and past its end no reading does (H15). At its end the `next` one
 *   takes its place, if another has begun by then, and the Vacation goes on (H12). When readings that
 *   lack it drop it before (H15), or a range by hand replaces it (H13), one of theirs that has begun
 *   does so in the same step, the one that ends last; not when a person ignored it.
 * - A reading that lacks the event is forgotten once the calendar shows no value (H15).
 *
 * `startedAt` is left as it is, also without the event it belongs to: the house step ends that
 * Vacation, and the next step takes another event.
 */
export function calendarStep(
  memo: CalendarMemo | undefined,
  reading: CalendarReading | undefined,
  settings: VacationSettings,
  planned: PlannedVacation | undefined,
  now: Temporal.ZonedDateTime,
): CalendarMemo | undefined {
  const nowMs = now.epochMilliseconds;
  const { calendar: ref, calendarMatch: match } = settings;
  if (ref === undefined) return undefined;
  const saved = memo?.ref === ref ? memo : undefined;
  const startedAt = memo?.startedAt;
  const arrivedAt = memo?.arrivedAt;
  const shows = reading?.ref === ref && reading.state === "available";
  const readAt = shows ? reading.readAt : undefined;
  const events =
    readAt === undefined
      ? []
      : (reading?.events ?? []).filter(
          ({ from, until }) => from >= 0 && until > from && Number.isFinite(until),
        );
  const matching = events.filter(({ title }) => matches(title, match));

  const matched = (event: CalendarEvent | undefined): CalendarEvent | undefined =>
    event !== undefined && matches(event.title, match) ? event : undefined;
  const taken = matched(saved?.event);
  const savedNext = matched(saved?.next);
  /** Dismissed events with their present ends, without those that are over. */
  const present = (dismissed: readonly CalendarEvent[]): readonly CalendarEvent[] =>
    dismissed
      .map((event) => followed(event, events))
      .filter(
        ({ until }) => readAt === undefined || Math.min(readAt, nowMs) < until + CALENDAR_MISS_MS,
      );
  const kept = present(saved?.dismissed ?? []);
  const isKept = (event: CalendarEvent): boolean => kept.some((other) => isSame(other, event));
  const current = matching.filter((event) => event.until > nowMs && !isKept(event));
  // Those saved count as well, as the calendar may not be readable now.
  const unread = [taken, savedNext].filter(
    (event): event is CalendarEvent =>
      event !== undefined && !current.some((other) => isSame(other, event)),
  );
  const replaced =
    planned === undefined ? [] : [...unread, ...current].filter((event) => overlap(event, planned));
  const dismissed = replaced.length === 0 ? kept : [...kept, ...replaced];
  const isDismissed = (event: CalendarEvent): boolean =>
    dismissed.some((other) => isSame(other, event));
  const open = current.filter(
    (event) => event.from <= nowMs + CALENDAR_AHEAD_MS && !isDismissed(event),
  );
  const candidates = open.filter(
    (event) =>
      arrivedAt === undefined ||
      event.from > arrivedAt ||
      arrivalOnlyStops(event, arrivedAt, now.timeZoneId),
  );
  /** What takes the place of `event` at its end, after this reading. */
  const after = (event: CalendarEvent): CalendarEvent | undefined => {
    const still = savedNext !== undefined && savedNext.until > nowMs && !isDismissed(savedNext);
    return nextStep(event, still ? savedNext : undefined, matching, candidates);
  };

  let event = taken === undefined || isDismissed(taken) ? undefined : taken;
  let missedAt = event === undefined || !shows ? undefined : saved?.missedAt;
  const runs = startedAt !== undefined;
  if (event !== undefined && readAt !== undefined && !(runs && event.until <= nowMs)) {
    const changed = runs ? open : candidates;
    ({ event, missedAt } = readStep(event, missedAt, matching, changed, readAt, nowMs));
  }
  if (runs && taken !== undefined && event === undefined) {
    event = lastOf(candidates.filter(({ from }) => from <= nowMs));
  }
  if (runs && event !== undefined && event.until <= nowMs) {
    const follower = after(event);
    if (follower !== undefined) {
      ({ event, missedAt } =
        readAt === undefined
          ? { event: follower, missedAt: undefined }
          : readStep(follower, undefined, matching, open, readAt, nowMs));
    }
  }
  if (!runs) {
    const first = firstOf(event === undefined ? candidates : [event, ...candidates]);
    if (first !== event) missedAt = undefined;
    event = first;
  }
  const stepped: CalendarMemo = {
    ref,
    match,
    event,
    startedAt,
    missedAt,
    next: event === undefined ? undefined : after(event),
    arrivedAt,
    // As the next step would have them, so that it changes nothing.
    dismissed: onePerKey(present(dismissed)),
  };
  return memo !== undefined && sameMemo(memo, stepped) ? memo : stepped;
}

/** Whether the calendar set has a current reading, by what the link has; undefined with none set. */
export function calendarRead(
  settings: VacationSettings,
  reading: CalendarReading | undefined,
): CalendarRead | undefined {
  if (settings.calendar === undefined) return undefined;
  if (reading?.ref !== settings.calendar) return "unread";
  if (reading.state === "unavailable" || reading.state === "missing") return "unavailable";
  const { state, readAt, unreadSince } = reading;
  const current = state === "available" && readAt !== undefined && unreadSince === undefined;
  return current ? "read" : "unread";
}

/**
 * `vacation_calendar_missing` while Home Assistant does not have the calendar set, else
 * `vacation_calendar_unread` once it has given no reading for `CALENDAR_UNREAD_AFTER_MS`. None while
 * the house is frozen, or while the link is down, as the calendar is `unknown` then and has no
 * `unreadSince`.
 */
export function calendarProblems(
  settings: VacationSettings,
  reading: CalendarReading | undefined,
  frozen: boolean,
  nowMs: number,
): readonly Problem[] {
  const { calendar: ref } = settings;
  if (ref === undefined || reading?.ref !== ref || frozen) return [];
  if (reading.state === "missing") return [problemVacationCalendarMissing(ref)];
  const { unreadSince } = reading;
  return unreadSince !== undefined && nowMs - unreadSince >= CALENDAR_UNREAD_AFTER_MS
    ? [problemVacationCalendarUnread(ref)]
    : [];
}

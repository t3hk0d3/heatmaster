import type { PlannedVacation } from "./house-mode.ts";
import type { VacationSettings } from "./model.ts";
import { problemVacationCalendarMissing } from "./status.ts";
import type { Problem } from "./status.ts";

/** How far ahead an event is taken (H12). */
export const CALENDAR_AHEAD_MS = 14 * 24 * 60 * 60 * 1000;

/** How far apart two readings that lack the event taken are before it is dropped (H15). */
export const CALENDAR_MISS_MS = 10 * 60 * 1000;

/** An event of the calendar, `from` inclusive, `until` exclusive. */
export type CalendarEvent = Readonly<{ title: string; from: number; until: number }>;

/**
 * What the link read of the calendar `ref`: its events (running, or to come) as of `readAt`,
 * undefined while none were read. `state`: the entity's (`unknown` while the Home Assistant link is
 * down, `missing` when Home Assistant does not have it).
 */
export type CalendarReading = Readonly<{
  ref: string;
  state: "available" | "unavailable" | "missing" | "unknown";
  readAt: number | undefined;
  events: readonly CalendarEvent[];
}>;

/**
 * What is saved of the calendar `ref` (in `HouseState.calendar`). `event`: the one taken, whose
 * title contains `match`. `startedAt`: when its Vacation began (H11). `missedAt`: the first reading
 * that lacks it (H15). `arrivedAt`: the last arrival that ended a calendar Vacation for good (H14).
 * `dismissed`: the events ignored by a person or replaced by a range by hand, until they are over.
 */
export type CalendarMemo = Readonly<{
  ref: string;
  match: string;
  event: CalendarEvent | undefined;
  startedAt: number | undefined;
  missedAt: number | undefined;
  arrivedAt: number | undefined;
  dismissed: readonly CalendarEvent[];
}>;

/** A title that contains the text to look for, ignoring case (H12). */
function matches(title: string, match: string): boolean {
  return title.toLowerCase().includes(match.toLowerCase());
}

/** The same event of a calendar: one keeps its title and start, and its end may change (H14). */
function isSame(a: CalendarEvent, b: CalendarEvent): boolean {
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
 * Which event of the calendar is taken (H12 to H15), over the memo saved and what the link read.
 * `planned` is the range by hand. Undefined with no calendar set; `memo` itself when nothing changes.
 *
 * - Only an available calendar's reading counts, and only one of the calendar set. Another calendar
 *   starts anew, but for the last arrival.
 * - An event that overlaps the range by hand is dismissed for good (H13). A dismissed one follows
 *   its end in the calendar, and is forgotten once a reading `CALENDAR_MISS_MS` or more after its end
 *   does not show it longer: the calendar may tell of a new end late.
 * - No event is taken that had begun when an arrival ended a Vacation for good (H14).
 * - Until its Vacation begins, the event taken gives way to one that starts earlier. While it runs,
 *   only its own changes count, and past its end no reading does (H15).
 *
 * `startedAt` is left as it is, also without the event it belongs to: the house step ends that
 * Vacation, and the next step takes another event.
 */
export function calendarStep(
  memo: CalendarMemo | undefined,
  reading: CalendarReading | undefined,
  settings: VacationSettings,
  planned: PlannedVacation | undefined,
  nowMs: number,
): CalendarMemo | undefined {
  const { calendar: ref, calendarMatch: match } = settings;
  if (ref === undefined) return undefined;
  const saved = memo?.ref === ref ? memo : undefined;
  const startedAt = memo?.startedAt;
  const arrivedAt = memo?.arrivedAt;
  const readAt = reading?.ref === ref && reading.state === "available" ? reading.readAt : undefined;
  const events =
    readAt === undefined
      ? []
      : (reading?.events ?? []).filter(
          ({ from, until }) => from >= 0 && until > from && Number.isFinite(until),
        );
  const matching = events.filter(({ title }) => matches(title, match));

  const taken =
    saved?.event !== undefined && matches(saved.event.title, match) ? saved.event : undefined;
  const kept = (saved?.dismissed ?? [])
    .map((event) => followed(event, events))
    .filter(
      ({ until }) => readAt === undefined || Math.min(readAt, nowMs) < until + CALENDAR_MISS_MS,
    );
  const isKept = (event: CalendarEvent): boolean => kept.some((other) => isSame(other, event));
  const current = matching.filter(
    (event) => event.until > nowMs && event.from <= nowMs + CALENDAR_AHEAD_MS && !isKept(event),
  );
  const replaced =
    planned === undefined
      ? []
      : [
          ...(taken === undefined || current.some((event) => isSame(event, taken)) ? [] : [taken]),
          ...current,
        ].filter((event) => overlap(event, planned));
  const dismissed = replaced.length === 0 ? kept : [...kept, ...replaced];
  const isDismissed = (event: CalendarEvent): boolean =>
    dismissed.some((other) => isSame(other, event));
  const open = current.filter((event) => !isDismissed(event));
  const candidates = open.filter(({ from }) => arrivedAt === undefined || from > arrivedAt);

  let event = taken === undefined || isDismissed(taken) ? undefined : taken;
  let missedAt = event === undefined ? undefined : saved?.missedAt;
  const runs = startedAt !== undefined;
  if (event !== undefined && readAt !== undefined && !(runs && event.until <= nowMs)) {
    const changed = runs ? open : candidates;
    ({ event, missedAt } = readStep(event, missedAt, matching, changed, readAt, nowMs));
  }
  if (!runs) {
    const first = firstOf(event === undefined ? candidates : [event, ...candidates]);
    if (first !== event) missedAt = undefined;
    event = first;
  }
  const next: CalendarMemo = { ref, match, event, startedAt, missedAt, arrivedAt, dismissed };
  return memo !== undefined && sameMemo(memo, next) ? memo : next;
}

/**
 * `vacation_calendar_missing` while Home Assistant does not have the calendar set. None while the
 * house is frozen, or while the link is down, as the calendar is `unknown` then.
 */
export function calendarProblems(
  settings: VacationSettings,
  reading: CalendarReading | undefined,
  frozen: boolean,
): readonly Problem[] {
  const { calendar: ref } = settings;
  if (ref === undefined || reading?.ref !== ref || reading.state !== "missing" || frozen) return [];
  return [problemVacationCalendarMissing(ref)];
}

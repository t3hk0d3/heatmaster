import type { HouseView } from "@heatmaster/core";
import { toLocalField } from "./house-time.ts";

/** An event of the calendar as the state shows it. */
export type CalendarEventView = NonNullable<HouseView["calendar"]>;

/** What tells one event of the calendar from another: a changed title or start makes another. */
export type EventKey = Readonly<Pick<CalendarEventView, "title" | "from">>;

export function eventKey({ title, from }: EventKey): EventKey {
  return { title, from };
}

export function sameEvent(a: EventKey, b: EventKey): boolean {
  return a.title === b.title && a.from === b.from;
}

/**
 * Whether a planned Vacation past its end may go on: with `arrival`, until someone comes home. Without
 * trackers nobody's arrival can be seen, so there it ends at its end.
 */
function waitsForArrival(house: HouseView): boolean {
  return house.vacationEnd === "arrival" && house.tracked;
}

/**
 * The range by hand that is to come, runs, or is `over` and waits for an arrival; undefined for none.
 * The state may still hold one that is over and does not wait, until the server drops it.
 */
export function rangeByHand(
  house: HouseView,
  nowMs: number,
): Readonly<{ from: number; until: number; over: boolean }> | undefined {
  if (house.planned === undefined) return undefined;
  const over = nowMs >= house.planned.until;
  return over && !waitsForArrival(house) ? undefined : { ...house.planned, over };
}

/** The event of the calendar, as `rangeByHand`; it only waits for an arrival once it has started. */
export function calendarEvent(
  house: HouseView,
  nowMs: number,
): Readonly<CalendarEventView & { over: boolean }> | undefined {
  const event = house.calendar;
  if (event === undefined) return undefined;
  const over = nowMs >= event.until;
  const waits = event.startedAt !== undefined && waitsForArrival(house);
  return over && !waits ? undefined : { ...event, over };
}

/**
 * Whether the house can see somebody come home now: a tracker says where it is. With trackers set and
 * a lost link, or none that reports, an arrival ends nothing, and so a Vacation goes on.
 */
export function seesArrivals(house: HouseView): boolean {
  return house.trackers.some(({ status }) => status !== "not_reporting" && status !== "missing");
}

/**
 * Whether an event can start its Vacation now: a tracker reports, or the house still counts the last
 * reports, which say that nobody is home (with `unreporting: home`, for ten minutes).
 */
export function seesEmptyHouse(house: HouseView): boolean {
  const counted = house.trackers.filter(({ countsHome }) => countsHome !== undefined);
  return seesArrivals(house) || (counted.length > 0 && counted.every((one) => !one.countsHome));
}

const FIRST_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * Whether somebody who comes home at `nowMs` only stops the event's Vacation, so that it waits for an
 * empty house again: on the event's first day in the house's zone, and in its first 12 hours.
 *
 * It repeats `arrivalOnlyStops` of the core (`vacation-calendar.ts`), as the panel takes only types
 * from there; `test/contract/vacation.test.ts` compares the two.
 */
export function arrivalOnlyStops(event: EventKey, nowMs: number, timeZone: string): boolean {
  if (nowMs < event.from + FIRST_DAY_MS) return true;
  const dayOf = (at: number): string => toLocalField(at, timeZone).slice(0, 10);
  return dayOf(nowMs) === dayOf(event.from);
}

/**
 * The end of the planned Vacation that has begun, by hand or from the calendar, whatever mode the
 * house is in: an instant to come, the later one of two, or `arrival` when it is past its end and
 * lasts until someone comes home. Undefined when none has begun.
 */
export function begunEnd(house: HouseView, nowMs: number): number | "arrival" | undefined {
  const event = calendarEvent(house, nowMs);
  const range = rangeByHand(house, nowMs);
  const running = [
    event?.startedAt === undefined ? undefined : event,
    range !== undefined && range.from <= nowMs ? range : undefined,
  ].filter((one) => one !== undefined);
  if (running.some((one) => one.over)) return "arrival";
  return running.length === 0 ? undefined : Math.max(...running.map((one) => one.until));
}

/** `begunEnd` of the planned Vacation that the house is in; undefined when it is in none. */
export function plannedEnd(house: HouseView, nowMs: number): number | "arrival" | undefined {
  return house.mode === "vacation" && house.reason === "planned"
    ? begunEnd(house, nowMs)
    : undefined;
}

/** The most characters of an event's title in a sentence. */
const TITLE_LENGTH = 60;

/** An event's title in a sentence, which is plain text: on one line, and cut when it is long. */
export function shortTitle(title: string): string {
  const letters = Array.from(title.replace(/\s+/g, " ").trim());
  if (letters.length <= TITLE_LENGTH) return letters.join("");
  return `${letters.slice(0, TITLE_LENGTH - 1).join("")}…`;
}

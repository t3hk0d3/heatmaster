import type { HouseView } from "@heatmaster/core";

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
 * When the planned Vacation that the house is in ends: an instant to come, or `arrival` when it is
 * past its end and lasts until someone comes home. Undefined when the house is in none, or when the
 * state names no end that is not over.
 */
export function plannedEnd(house: HouseView, nowMs: number): number | "arrival" | undefined {
  if (house.mode !== "vacation" || house.reason !== "planned") return undefined;
  const event = calendarEvent(house, nowMs);
  const range = rangeByHand(house, nowMs);
  const running = [
    event?.startedAt === undefined ? undefined : event,
    range !== undefined && range.from <= nowMs ? range : undefined,
  ].filter((one) => one !== undefined);
  if (running.some((one) => one.over)) return "arrival";
  return running.length === 0 ? undefined : Math.max(...running.map((one) => one.until));
}

import type { HouseView, StateView } from "@heatmaster/core";
import { formatSinceIn } from "../house-time.ts";
import type { Language, Translate } from "../i18n.ts";
import type { CalendarEventView } from "../vacation.ts";
import { arrivalOnlyStops, rangeByHand, seesArrivals, seesEmptyHouse } from "../vacation.ts";

/*
 * What the house mode element says about the mode and the planned Vacation, from the state alone.
 * What is not true in every case is said only for the case that the state shows.
 */

/**
 * Why the mode is about to change by itself: an arrival that waits for the end of Away, or a pause as
 * someone came near home, each with its end; undefined for neither. A range by hand that starts at
 * that end begins its Vacation then, unless a mode is forced.
 */
export function modeNote(
  state: StateView,
  language: Language,
  nowMs: number,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const at = (instant: number): string => formatSinceIn(instant, nowMs, state.timeZone, language);
  const { awayEndsAt, pausedUntil } = house;
  const planned = house.forced ? undefined : house.planned;
  if (awayEndsAt !== undefined && awayEndsAt > nowMs) {
    const vacation = planned?.from === awayEndsAt;
    return t(vacation ? "panel.house.away_ends_vacation" : "panel.house.away_ends", {
      at: at(awayEndsAt),
    });
  }
  if (house.reason !== "near_home") return undefined;
  // Left out when the Vacation that it pauses is over before it: then nothing goes down again.
  if (pausedUntil === undefined) return t("panel.house.near_open");
  if (pausedUntil <= nowMs) return undefined;
  // Only with `date` does the start of a range end a pause.
  const vacation = house.vacationEnd === "date" && planned?.from === pausedUntil;
  if (vacation) return t("panel.house.near_vacation", { at: at(pausedUntil) });
  // The house may stay warm after the pause while no tracker reports.
  if (!seesArrivals(house)) return t("panel.house.near_open");
  return t("panel.house.near", { at: at(pausedUntil) });
}

/** A Vacation set by hand as the mode: the house stays in it, whatever a planned one does. */
function forcedVacation(house: HouseView): boolean {
  return house.reason === "forced" && house.mode === "vacation";
}

/**
 * Why a Vacation that has begun does not decide the mode now; undefined when it does, when the mode
 * is a Vacation set by hand, and for the moment before the house has taken it.
 */
function onHold(house: HouseView, t: Translate): string | undefined {
  switch (house.reason) {
    case "forced":
      if (forcedVacation(house)) return undefined;
      return t("panel.house.hold_forced");
    case "keep_home":
      return t("panel.house.hold_keep_home");
    case "near_home":
      return t("panel.house.hold_near");
    default:
      return undefined;
  }
}

/** When the range by hand ends, or one that is being planned would. */
function rangeEnd(house: HouseView, nowMs: number, t: Translate): string {
  const range = rangeByHand(house, nowMs);
  const seen = seesArrivals(house);
  if (range?.over === true) {
    return t(seen ? "panel.house.range_over" : "panel.house.range_over_unseen");
  }
  // It looks at nobody, so it is the same without trackers and when none reports.
  if (house.vacationEnd === "date") return t("panel.house.range_date");
  if (!house.tracked) return t("panel.house.range_untracked");
  if (!seen) return t("panel.house.range_unseen");
  // Someone who was home when it started, or who came back after a short absence, has not ended it.
  const runs = house.mode === "vacation" && house.reason === "planned";
  const someoneHome = house.trackers.some(({ status }) => status === "home");
  if (runs && range !== undefined && range.from <= nowMs && someoneHome) {
    return t("panel.house.range_home");
  }
  return t(`panel.house.range_${house.vacationEnd}`);
}

/** What the person has to know of a Vacation planned by hand: the one there is, or one to come. */
export function rangeRule(house: HouseView, nowMs: number, t: Translate): string {
  const range = rangeByHand(house, nowMs);
  const begun = range !== undefined && range.from <= nowMs;
  const parts = [rangeEnd(house, nowMs, t)];
  const hold = begun ? onHold(house, t) : undefined;
  if (hold !== undefined) parts.unshift(hold);
  if (begun && forcedVacation(house)) parts.push(t("panel.house.stays_forced"));
  return parts.join(" ");
}

type EventInView = CalendarEventView & Readonly<{ over: boolean }>;

/** What the person has to know of the Vacation of the calendar's event. */
export function eventRule(
  event: EventInView,
  state: StateView,
  house: HouseView,
  nowMs: number,
  t: Translate,
): string {
  const rule = eventCourse(event, state, house, nowMs, t);
  const stays = event.startedAt !== undefined && forcedVacation(house);
  return stays ? `${rule} ${t("panel.house.stays_forced")}` : rule;
}

/** When the Vacation of the calendar's event starts and ends. */
function eventCourse(
  event: EventInView,
  state: StateView,
  house: HouseView,
  nowMs: number,
  t: Translate,
): string {
  const started = event.startedAt !== undefined;
  const hold = started ? onHold(house, t) : undefined;
  const parts = hold === undefined ? [] : [hold];
  // It starts by the trackers alone, and a keep-home entity decides before them.
  const waits = !started && event.from <= nowMs && house.reason === "keep_home";
  if (waits) parts.push(t("panel.house.event_waits_keep_home"));
  const seen = seesArrivals(house);
  if (event.over) {
    parts.push(t(seen ? "panel.house.event_over" : "panel.house.event_over_unseen"));
    return parts.join(" ");
  }
  if (!house.tracked) return [...parts, t("panel.house.event_untracked")].join(" ");
  if (!started && !seesEmptyHouse(house)) {
    return [...parts, t("panel.house.event_starts_unseen")].join(" ");
  }
  if (!started && !waits) parts.push(t("panel.house.event_starts"));
  if (started && hold === undefined) parts.push(t("panel.house.event_started"));
  if (started && !seen) return [...parts, t("panel.house.event_unseen")].join(" ");
  const arrival = house.vacationEnd === "arrival";
  parts.push(t(arrival ? "panel.house.event_ends_arrival" : "panel.house.event_ends"));
  if (arrivalOnlyStops(event, nowMs, state.timeZone)) parts.push(t("panel.house.event_first_day"));
  return parts.join(" ");
}

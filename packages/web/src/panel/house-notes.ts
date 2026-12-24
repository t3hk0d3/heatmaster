import type { HouseView, StateView } from "@heatmaster/core";
import { formatSinceIn } from "../house-time.ts";
import type { Language, Translate } from "../i18n.ts";
import type { CalendarEventView } from "../vacation.ts";
import { rangeByHand } from "../vacation.ts";

/*
 * What the house mode element says about the mode and the planned Vacation, from the state alone.
 * What is not true in every case is said only for the case that the state shows.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Why the mode is about to change by itself: an arrival that waits for the end of Away, or a pause as
 * someone came near home, each with its end; undefined for neither. A range by hand that starts at
 * that end begins its Vacation then.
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
  const { awayEndsAt, pausedUntil, planned } = house;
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
  return t(vacation ? "panel.house.near_vacation" : "panel.house.near", { at: at(pausedUntil) });
}

/** When a Vacation planned by hand ends: the one there is, or one that is being planned. */
export function rangeRule(house: HouseView, nowMs: number, t: Translate): string {
  const range = rangeByHand(house, nowMs);
  if (range?.over === true) return t("panel.house.range_over");
  if (house.vacationEnd === "date") return t("panel.house.range_date");
  if (!house.tracked) return t("panel.house.range_untracked");
  // Someone who was home when it started, or who came back after a short absence, has not ended it.
  const runs = house.mode === "vacation" && house.reason === "planned";
  const someoneHome = house.trackers.some(({ status }) => status === "home");
  if (runs && range !== undefined && range.from <= nowMs && someoneHome) {
    return t("panel.house.range_home");
  }
  return t(`panel.house.range_${house.vacationEnd}`);
}

/** When the Vacation of the calendar's event starts and ends. */
export function eventRule(
  event: CalendarEventView & Readonly<{ over: boolean }>,
  house: HouseView,
  nowMs: number,
  t: Translate,
): string {
  if (event.over) return t("panel.house.event_over");
  if (!house.tracked) return t("panel.house.event_untracked");
  const parts = [
    t(event.startedAt === undefined ? "panel.house.event_starts" : "panel.house.event_started"),
    t(
      house.vacationEnd === "arrival" ? "panel.house.event_ends_arrival" : "panel.house.event_ends",
    ),
  ];
  // True on any day, but of use only around the first.
  if (nowMs < event.from + DAY_MS) parts.push(t("panel.house.event_first_day"));
  return parts.join(" ");
}

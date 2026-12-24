import type { ForcedUntil, HouseChoice, HouseView, StateView } from "@heatmaster/core";
import { formatDateTimeIn, formatSinceIn } from "../house-time.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatLimit } from "../render.ts";
import type { CalendarEventView } from "../vacation.ts";
import {
  arrivalOnlyStops,
  begunEnd,
  rangeByHand,
  seesArrivals,
  seesEmptyHouse,
} from "../vacation.ts";

/*
 * What the house mode element says about the mode and the planned Vacation, from the state alone.
 * What is not true in every case is said only for the case that the state shows.
 */

const MINUTE_MS = 60 * 1000;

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

/** The entities by name, one after another. */
const namesOf = (refs: readonly string[], state: StateView): string =>
  refs.map((ref) => state.settingNames[ref] ?? ref.replace(/^ha:/, "")).join(", ");

/** The trackers that say that they are home now, by name; undefined for none. */
function whoIsHome(state: StateView, house: HouseView): string | undefined {
  const home = house.trackers.filter(({ status }) => status === "home");
  return home.length === 0
    ? undefined
    : namesOf(
        home.map(({ ref }) => ref),
        state,
      );
}

/** How long before its start a planned Vacation is announced. */
const ANNOUNCED_MS = 24 * 60 * MINUTE_MS;

/** A mode set by hand, and how long it lasts. */
export type Lasting = Readonly<{ mode: Exclude<HouseChoice, "auto">; until: ForcedUntil }>;

type Clock = Readonly<{ language: Language; nowMs: number }>;

/** The end of a Home until presence changes that suspends a planned Vacation (H10). */
function homeOverVacation(
  end: number | "arrival",
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string {
  const waits = house.vacationEnd === "arrival" && house.tracked;
  // An empty house goes on past the end, so there is no date to name.
  if (end === "arrival" || (waits && !house.occupied)) return t("panel.house.lasts_vacation_over");
  return t(waits ? "panel.house.lasts_vacation_arrival" : "panel.house.lasts_vacation", {
    until: formatDateTimeIn(end, nowMs, state.timeZone, language),
  });
}

/**
 * When a mode set by hand ends, for the house as it is now (`forceStep` of the core, H24): one that
 * is about to be saved, or the one in force. Undefined while the house is not known.
 */
export function lastsUntil(
  { mode, until }: Lasting,
  state: StateView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const name = { mode: t(`house.mode.${mode}`) };
  if (until === "cleared") {
    return mode === "home"
      ? t("panel.house.lasts_cleared_home")
      : t("panel.house.lasts_cleared", name);
  }
  const vacation = mode === "home" ? begunEnd(house, clock.nowMs) : undefined;
  if (vacation !== undefined) return homeOverVacation(vacation, state, house, clock, t);
  if (!house.tracked) return t("panel.house.lasts_untracked", name);
  if (!house.occupied) return t("panel.house.lasts_empty", name);
  return mode === "home" ? t("panel.house.lasts_home") : t("panel.house.lasts_absence", name);
}

/** What somebody can do who stays home without a tracker, as Home by presence does not see them. */
function staysWithoutPhone(state: StateView, house: HouseView, t: Translate): string {
  const names = namesOf(
    house.keepHome.map(({ ref }) => ref),
    state,
  );
  return names === "" ? t("panel.house.lasts_stays") : t("panel.house.lasts_stays_or", { names });
}

/**
 * Whether a planned Vacation can begin within a day under a Home until presence changes, which then
 * ends with it. An event waits for an empty house, and in one with people such a Home ends first.
 */
function vacationSoon(house: HouseView, nowMs: number): boolean {
  const event = house.occupied && house.tracked ? undefined : house.calendar;
  const waits = event !== undefined && event.startedAt === undefined && event.until > nowMs;
  const range = house.planned !== undefined && house.planned.from > nowMs;
  return (
    (range && house.planned.from - nowMs <= ANNOUNCED_MS) ||
    (waits && event.from - nowMs <= ANNOUNCED_MS)
  );
}

/** `lastsUntil`, with what a person has to know of that end now. */
export function lastsRule(
  lasting: Lasting,
  state: StateView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  const end = lastsUntil(lasting, state, clock, t);
  if (house === undefined || end === undefined || lasting.until === "cleared") return end;
  const home = lasting.mode === "home";
  const overVacation = home && begunEnd(house, clock.nowMs) !== undefined;
  const parts = [end];
  if (home && house.tracked && (overVacation || !house.occupied)) {
    parts.push(t("panel.house.lasts_then"));
  }
  if (house.tracked && !overVacation && !seesArrivals(house)) {
    parts.push(t("panel.house.lasts_unseen", { mode: t(`house.mode.${lasting.mode}`) }));
  }
  if (home && vacationSoon(house, clock.nowMs)) parts.push(t("panel.house.lasts_into_vacation"));
  const on = house.keepHome.filter((one) => one.on === true).map(({ ref }) => ref);
  if (house.tracked && on.length > 0) {
    if (!overVacation) parts.push(t("panel.house.lasts_kept", { names: namesOf(on, state) }));
  } else if (home && house.tracked) parts.push(staysWithoutPhone(state, house, t));
  return parts.join(" ");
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

/** Whether the house is in the Vacation of its range by hand. */
function rangeDecides(house: HouseView, nowMs: number): boolean {
  const range = rangeByHand(house, nowMs);
  return (
    house.mode === "vacation" &&
    house.reason === "planned" &&
    range !== undefined &&
    range.from <= nowMs
  );
}

/** When the range by hand ends, or one that is being planned would. */
function rangeEnd(state: StateView, house: HouseView, nowMs: number, t: Translate): string {
  const range = rangeByHand(house, nowMs);
  const seen = seesArrivals(house);
  if (range?.over === true) {
    return t(seen ? "panel.house.range_over" : "panel.house.range_over_unseen");
  }
  // Someone who was home when it started, or who came back after a short absence, has not ended it.
  const names = whoIsHome(state, house);
  if (names !== undefined && rangeDecides(house, nowMs)) {
    const goesOn = t("panel.house.range_home", { names });
    if (house.vacationEnd === "date") return goesOn;
    return `${goesOn} ${t("panel.house.others_unseen")}`;
  }
  // It looks at nobody, so it is the same without trackers and when none reports.
  if (house.vacationEnd === "date") return t("panel.house.range_date");
  if (!house.tracked) return t("panel.house.range_untracked");
  if (!seen) return t("panel.house.range_unseen");
  return t(`panel.house.range_${house.vacationEnd}`);
}

/**
 * That a tracker which says that it is home hides everybody else's arrival, of a range that an
 * arrival ends; undefined while none does. `rangeEnd` says it of one that the house is in.
 */
function hiddenArrival(
  state: StateView,
  house: HouseView,
  nowMs: number,
  t: Translate,
): string | undefined {
  if (house.vacationEnd === "date" || rangeDecides(house, nowMs)) return undefined;
  const names = whoIsHome(state, house);
  return names === undefined ? undefined : t("panel.house.arrival_hidden", { names });
}

/** What follows the end of a range in an empty house: the Away delay runs from that end on. */
function thenAway(state: StateView, house: HouseView, t: Translate): string | undefined {
  // While no tracker reports the house counts as occupied, so Away does not start.
  if (house.vacationEnd === "arrival" || !house.tracked || !seesArrivals(house)) return undefined;
  const delay = state.seasonsAndModes?.house_modes.away?.delay_min;
  if (delay === undefined) return t("panel.house.then_away_later");
  if (delay === 0) return t("panel.house.then_away_now");
  return t("panel.house.then_away", { delay: formatLimit(delay * MINUTE_MS, t) });
}

/**
 * What the person has to know of a Vacation planned by hand: the one there is, or one to come.
 * `typed`: dates are being typed, so what matters only with a range is said already.
 */
export function rangeRule(
  state: StateView,
  house: HouseView,
  typed: boolean,
  nowMs: number,
  t: Translate,
): string {
  const range = rangeByHand(house, nowMs);
  const begun = range !== undefined && range.from <= nowMs;
  const end = rangeEnd(state, house, nowMs, t);
  const hold = begun ? onHold(house, t) : undefined;
  if (hold !== undefined) return `${hold} ${end}`;
  if (begun && forcedVacation(house)) return `${end} ${t("panel.house.stays_forced")}`;
  if (range === undefined ? !typed : range.over) return end;
  return [end, hiddenArrival(state, house, nowMs, t), thenAway(state, house, t)]
    .filter((part) => part !== undefined)
    .join(" ");
}

/**
 * What to ask before a range by hand is saved that has begun already: the server moves its start to
 * now, whoever is home. Undefined for one to come, for one that is over, which the server refuses,
 * and for the range that runs already, of which only the end changes.
 */
export function startsNow(
  range: Readonly<{ from: number; until: number }>,
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string | undefined {
  if (range.from > nowMs || range.until <= nowMs) return undefined;
  const planned = rangeByHand(house, nowMs);
  if (planned !== undefined && planned.from <= nowMs) return undefined;
  const kept = house.keepHome.filter(({ on }) => on === true).map(({ ref }) => ref);
  let starts = t("panel.house.now_starts");
  if (house.forced && !forcedVacation(house)) starts = t("panel.house.now_forced");
  else if (kept.length > 0 && !house.forced) {
    starts = t("panel.house.now_kept", { names: namesOf(kept, state) });
  }
  const end = house.tracked ? house.vacationEnd : "date";
  const until = formatDateTimeIn(range.until, nowMs, state.timeZone, language);
  return [starts, t(`panel.house.now_${end}`, { until }), t("panel.house.now_question")].join(" ");
}

/**
 * What the Rooms tab says of a planned Vacation while its panel is closed: that one begins within a
 * day, or that it goes on while someone is home. An event of the calendar waits for an empty house,
 * so it is announced only where there are no trackers.
 */
export function roomsNote(
  state: StateView,
  language: Language,
  nowMs: number,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const names = whoIsHome(state, house);
  if (names !== undefined && rangeDecides(house, nowMs)) {
    return t("panel.house.rooms_home", { names });
  }
  const starts = [house.planned?.from, house.tracked ? undefined : house.calendar?.from].filter(
    (from) => from !== undefined && from > nowMs && from - nowMs <= ANNOUNCED_MS,
  );
  const [from] = starts.sort((a = 0, b = 0) => a - b);
  if (from === undefined) return undefined;
  const coming = t("panel.house.coming", {
    at: formatSinceIn(from, nowMs, state.timeZone, language),
  });
  const held = house.forced || house.keepHome.some(({ on }) => on === true);
  return held ? coming : `${coming} ${t("panel.house.coming_home")}`;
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

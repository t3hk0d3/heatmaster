import type { ForcedUntil, HouseChoice, HouseView, StateView } from "@heatmaster/core";
import {
  formatClockIn,
  formatDateTimeIn,
  formatRangeIn,
  formatSinceIn,
  fromLocalField,
  toLocalField,
} from "../house-time.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatLimit } from "../render.ts";
import { effectText, modeEffect, plannedEffect } from "./mode-effect.ts";
import type { CalendarEventView } from "../vacation.ts";
import {
  arrivalOnlyStops,
  begunEnd,
  calendarEvent,
  rangeByHand,
  seesArrivals,
  seesEmptyHouse,
} from "../vacation.ts";

/*
 * What the house mode element says about the mode and the planned Vacation, from the state alone.
 * What is not true in every case is said only for the case that the state shows.
 */

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * How long the house stays warm after a planned Vacation ended on its date with nobody home. The page
 * may import only types from the core, so its `WARM_AFTER_VACATION_MS` is repeated here. No Away delay
 * is longer, so only the quiet hours prolong it.
 */
export const WARM_AFTER_VACATION_MS = 4 * 60 * MINUTE_MS;

/** The house's Away delay and the hours of Away before its Vacation, in ms; undefined: not known. */
function awayTimes(state: StateView): Readonly<{ delayMs?: number; vacationMs?: number }> {
  const { away, vacation } = state.seasonsAndModes?.house_modes ?? {};
  const [delay, hours] = [away?.delay_min, vacation?.after_away_h];
  return {
    ...(delay === undefined ? {} : { delayMs: delay * MINUTE_MS }),
    ...(typeof hours === "number" ? { vacationMs: hours * 60 * MINUTE_MS } : {}),
  };
}

const quietHours = (state: StateView): Readonly<{ from: string; to: string }> | undefined =>
  state.seasonsAndModes?.house_modes.away?.quiet_hours;

/** The end of the quiet hours that `at` is in, before which no Away starts; else `at` itself. */
function quietEnd(state: StateView, at: number): number {
  const quiet = quietHours(state);
  if (quiet === undefined) return at;
  const { from, to } = quiet;
  const { timeZone } = state;
  const time = formatClockIn(at, timeZone);
  const inside = from < to ? from <= time && time < to : from <= time || time < to;
  if (!inside) return at;
  const ends = [at, at + DAY_MS].map((day) => {
    const end = fromLocalField(`${toLocalField(day, timeZone).slice(0, 10)}T${to}`, timeZone);
    return end === undefined ? at : Date.parse(end);
  });
  return ends.find((end) => end > at) ?? at;
}

/** How long the quiet hours are. */
function quietMs(state: StateView): number {
  const quiet = quietHours(state);
  if (quiet === undefined) return 0;
  const at = (time: string): number => Date.parse(`1970-01-01T${time}Z`);
  return (at(quiet.to) - at(quiet.from) + DAY_MS) % DAY_MS;
}

/**
 * When the event's Vacation starts in a house whose Away delay is over at `delayEnd` (`warmEndsAt` of
 * the core); undefined for an event that is over by then.
 */
function eventStart(event: HouseView["calendar"], delayEnd: number): number | undefined {
  if (event === undefined) return undefined;
  const start = Math.max(event.from, delayEnd);
  return start < event.until ? start : undefined;
}

/**
 * What follows in a house that has been empty since `emptySince` and is Home until `until` at least:
 * Away, which the quiet hours hold back, or a Vacation that begins by then; and when.
 */
function followsHome(
  state: StateView,
  { planned, calendar, emptySince }: Pick<HouseView, "planned" | "calendar" | "emptySince">,
  until: number,
): Readonly<{ mode: "away" | "vacation"; at: number }> {
  const { delayMs = 0, vacationMs = Infinity } = awayTimes(state);
  const delayEnd = emptySince === undefined ? undefined : emptySince + delayMs;
  const vacation = Math.min(
    planned?.from ?? Infinity,
    eventStart(calendar, delayEnd ?? until) ?? Infinity,
    (delayEnd ?? Infinity) + vacationMs,
  );
  const away = quietEnd(state, until);
  return vacation <= away
    ? { mode: "vacation", at: Math.max(until, vacation) }
    : { mode: "away", at: away };
}

/**
 * Until when the empty house is heated for a return after a planned Vacation ended on its date, and
 * the mode that follows; undefined when it is not, or that time is past.
 */
function warmHours(
  state: StateView,
  { language, nowMs }: Clock,
  t: Translate,
): Readonly<{ at: string; mode: string }> | undefined {
  const house = state.houseMode;
  const until = house?.warmUntil;
  if (house === undefined || until === undefined || until <= nowMs) return undefined;
  return {
    at: formatSinceIn(until, nowMs, state.timeZone, language),
    mode: t(`house.mode.${followsHome(state, house, until).mode}`),
  };
}

/** That the house is heated for a return, as a sentence; undefined: it is not. */
function warmNote(state: StateView, clock: Clock, t: Translate): string | undefined {
  const hours = warmHours(state, clock, t);
  return hours && t("panel.house.warm", hours);
}

/** The same for the strip. */
export function warmStrip(state: StateView, clock: Clock, t: Translate): string | undefined {
  const hours = warmHours(state, clock, t);
  return hours && t("panel.strip.warm", hours);
}

/**
 * Why the mode is about to change by itself: an arrival that waits for the end of Away, a pause as
 * someone came near home, or the warm hours after a Vacation, each with its end; undefined for none.
 * A range by hand that starts at that end begins its Vacation then, unless a mode is forced.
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
  if (house.reason !== "near_home") return warmNote(state, { language, nowMs }, t);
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
export function whoIsHome(state: StateView, house: HouseView): string | undefined {
  const home = house.trackers.filter(({ status }) => status === "home");
  return home.length === 0
    ? undefined
    : namesOf(
        home.map(({ ref }) => ref),
        state,
      );
}

/** How long before its start a planned Vacation is announced. */
const ANNOUNCED_MS = DAY_MS;

/** A mode set by hand, and how long it lasts. */
export type Lasting = Readonly<{ mode: Exclude<HouseChoice, "auto">; until: ForcedUntil }>;

type Clock = Readonly<{ language: Language; nowMs: number }>;

/** What a Home until presence changes lasts through, and until when at the latest if that is known. */
type Through = Readonly<{
  /**
   * `vacation`: it ends with a planned Vacation. `after`: that can end by a return, which such a Home
   * outlasts, as somebody was home when it was set. `event`: an arrival ends it, but only stops the
   * Vacation of the calendar's event for as long as somebody is home (H11).
   */
  kind: "vacation" | "after" | "event";
  until: number | undefined;
}>;

/**
 * The planned Vacation that a Home until presence changes meets now (`forceStep` of the core, H10):
 * one that runs, or that begins in the house as it is without that Home ending first. Undefined for
 * none.
 */
export function homeThrough(house: HouseView, nowMs: number): Through | undefined {
  const range = rangeByHand(house, nowMs);
  const event = calendarEvent(house, nowMs);
  const { until: end } = unseenHome(house, nowMs);
  if (!house.tracked) {
    return end === undefined ? undefined : { kind: "vacation", until: end };
  }
  // With `arrival` an empty house goes on past the end, so there is no date to name.
  const until = house.vacationEnd === "arrival" ? undefined : end;
  if (range !== undefined && range.from <= nowMs) {
    if (house.vacationEnd === "date") return { kind: "vacation", until };
    const homeAtSet = house.occupied || (homeByChange(house) && !setInEmptyHouse(house));
    return { kind: homeAtSet ? "after" : "vacation", until };
  }
  if (event?.startedAt !== undefined) return { kind: house.occupied ? "after" : "event", until };
  // An event waits for an empty house, and in one with people such a Home ends first.
  if (event === undefined || house.occupied || !within(event.from, nowMs)) return undefined;
  return range === undefined || event.from < range.from ? { kind: "event", until } : undefined;
}

/** Whether the mode in force is a Home set by hand until presence changes. */
function homeByChange(house: HouseView): boolean {
  return house.reason === "forced" && house.mode === "home" && house.forcedRule !== "cleared";
}

/**
 * Whether the mode in force was set in an empty house, as far as the state tells: it has been empty
 * since before the mode began.
 */
function setInEmptyHouse({ emptySince, occupied, since }: HouseView): boolean {
  return !occupied && emptySince !== undefined && emptySince <= since;
}

/** A Vacation planned by hand (`range`) or by the calendar (`event`). */
type Planned = "range" | "event";

/**
 * What a Home until presence changes holds back where presence does not change, and when it ends
 * (`forceStep` of the core): with the first planned Vacation, however far that is, or with the other
 * one when that runs at that moment. A range runs from its very start, but an event that starts as a
 * range ends comes too late to keep that Home. So it is without trackers, and in a house that stays
 * empty.
 */
function unseenHome(
  house: HouseView,
  nowMs: number,
): Readonly<{ until: number | undefined; holds: readonly Planned[] }> {
  const range = rangeByHand(house, nowMs);
  const event = calendarEvent(house, nowMs);
  if (range === undefined || event === undefined) {
    if (range !== undefined) return { until: range.until, holds: ["range"] };
    return { until: event?.until, holds: event === undefined ? [] : ["event"] };
  }
  const rangeFirst = range.from <= event.from;
  if (rangeFirst ? event.from < range.until : range.from <= event.until) {
    return { until: Math.max(range.until, event.until), holds: ["range", "event"] };
  }
  return rangeFirst
    ? { until: range.until, holds: ["range"] }
    : { until: event.until, holds: ["event"] };
}

/** Whether an instant is past, or comes within a day. */
const within = (at: number, nowMs: number): boolean => at - nowMs <= ANNOUNCED_MS;

/** The range by hand that begins within a day. */
function rangeSoon(house: HouseView, nowMs: number): ReturnType<typeof rangeByHand> {
  const range = rangeByHand(house, nowMs);
  return range !== undefined && range.from > nowMs && within(range.from, nowMs) ? range : undefined;
}

/**
 * The Home or Away in force that keeps a planned Vacation from beginning until it is set back to
 * Auto: one until it is cleared, and without trackers also an Away until presence changes, as that
 * never happens there. A Home until presence changes ends with a Vacation that it lasts through
 * (`homeOver`).
 */
function heldUntilAuto(house: HouseView): "home" | "away" | undefined {
  if (!house.forced || house.reason === "near_home" || house.mode === "vacation") return undefined;
  if (house.forcedRule === "cleared") return house.mode;
  return house.mode === "away" && !house.tracked ? house.mode : undefined;
}

/** Whether an entity that keeps the house at Home is on. */
const keptHome = (house: HouseView): boolean => house.keepHome.some(({ on }) => on === true);

/** How to have the Vacation instead of a Home set by hand; undefined when Auto would be Home too. */
function wayOut(house: HouseView, begun: boolean, t: Translate): string | undefined {
  if (keptHome(house)) return undefined;
  // Without trackers the house always counts as occupied.
  const home = house.occupied && (house.tracked || !begun);
  return t(home ? "panel.house.auto_before" : "panel.house.auto_now");
}

/**
 * That a Home until presence changes lasts through this planned Vacation, or a range that is being
 * typed, and the way out. With trackers it does if it is still in force as a range begins: it ends as
 * everyone leaves before that. An event waits for an empty house, so with people home such a Home has
 * ended by then; one set in an empty house is still in force unless somebody comes home. Undefined
 * when there is no such Home, or it ends before.
 */
function homeOver(
  house: HouseView,
  which: Planned,
  nowMs: number,
  t: Translate,
): string | undefined {
  if (!homeByChange(house)) return undefined;
  if (house.tracked) {
    if (which === "event" && house.occupied) return undefined;
    return sentences(t("panel.house.over_if"), wayOut(house, false, t));
  }
  const { until, holds } = unseenHome(house, nowMs);
  if (until !== undefined && !holds.includes(which)) return undefined;
  return sentences(t("panel.house.over_this"), wayOut(house, false, t));
}

/** Whether a Vacation is planned, by hand or from the calendar. */
const planned = (house: HouseView, nowMs: number): boolean =>
  rangeByHand(house, nowMs) !== undefined || calendarEvent(house, nowMs) !== undefined;

/**
 * When a mode set by hand ends in the house as it is now (`forceStep` of the core, H24). The form's
 * choices and rule and the strip all say this one:
 * - `cleared`: when it is set back to Auto; `untracked`: the same, as nobody is seen to come or go;
 * - `vacation`, `after`, `event`: what a Home lasts through (`Through`);
 * - `home`: when everyone has left; `home_soon`: a Vacation that begins before that prolongs it;
 * - `empty`, `empty_soon`: the same of someone coming home;
 * - `absence`: when everyone has left and someone is back; `left`: not before everyone has left.
 */
export type ForcedEnd =
  | Through
  | Readonly<{
      kind:
        | "cleared"
        | "untracked"
        | "home"
        | "home_soon"
        | "empty"
        | "empty_soon"
        | "absence"
        | "left";
    }>;

export function forcedEnd({ mode, until }: Lasting, house: HouseView, nowMs: number): ForcedEnd {
  if (until === "cleared") return { kind: "cleared" };
  const through = mode === "home" ? homeThrough(house, nowMs) : undefined;
  if (through !== undefined) return through;
  if (!house.tracked) return { kind: "untracked" };
  if (mode !== "home") {
    if (!house.occupied) return { kind: "empty" };
    return { kind: vacationFollows(house, nowMs) ? "left" : "absence" };
  }
  const soon = rangeSoon(house, nowMs) !== undefined;
  if (house.occupied) return { kind: soon ? "home_soon" : "home" };
  return { kind: soon ? "empty_soon" : "empty" };
}

/** The entities that keep the house at Home, by name; undefined for none. */
function keepHomeNames(state: StateView, house: HouseView): string | undefined {
  const refs = house.keepHome.map(({ ref }) => ref);
  return refs.length === 0 ? undefined : namesOf(refs, state);
}

/** The end of a Home that a planned Vacation decides, which has no date with `arrival`. */
const OPEN_ENDS = {
  vacation: "panel.house.lasts_vacation_over",
  after: "panel.house.lasts_vacation_home_open",
  event: "panel.house.lasts_event_open",
} as const;

/** When a mode set by hand until presence changes ends, as a sentence. */
function endText(
  mode: Lasting["mode"],
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string {
  const name = { mode: t(`house.mode.${mode}`) };
  const end = forcedEnd({ mode, until: "change" }, house, nowMs);
  switch (end.kind) {
    case "vacation":
    case "after":
    case "event": {
      const { kind, until } = end;
      if (until === undefined) return t(OPEN_ENDS[kind]);
      const at = { until: formatDateTimeIn(until, nowMs, state.timeZone, language) };
      if (kind === "event") return t("panel.house.lasts_event", at);
      return t(
        kind === "after" ? "panel.house.lasts_vacation_home" : "panel.house.lasts_vacation",
        at,
      );
    }
    case "empty": {
      const names = mode === "home" ? undefined : keepHomeNames(state, house);
      return names === undefined
        ? t("panel.house.lasts_empty", name)
        : t("panel.house.lasts_empty_or", { ...name, names });
    }
    default:
      return t(`panel.house.lasts_${end.kind}`, name);
  }
}

/** Until when the mode set by hand that is in force lasts, for the strip. */
export function forcedRule(
  state: StateView,
  house: HouseView,
  nowMs: number,
  t: Translate,
): string {
  const { mode, forcedRule: until = "cleared" } = house;
  const end = forcedEnd({ mode, until }, house, nowMs);
  switch (end.kind) {
    case "untracked":
      return t("panel.strip.forced_rule.cleared");
    case "event":
      return t(`panel.strip.forced_rule.${end.until === undefined ? "empty" : "event"}`);
    case "empty": {
      const names = mode === "home" ? undefined : keepHomeNames(state, house);
      return names === undefined
        ? t("panel.strip.forced_rule.empty")
        : t("panel.strip.forced_rule.empty_or", { names });
    }
    default:
      return t(`panel.strip.forced_rule.${end.kind}`);
  }
}

/**
 * Whether a planned Vacation takes over from an Away or a Vacation until presence changes as soon as
 * everyone has left: somebody is home, and it runs or begins within a day.
 */
function vacationFollows(house: HouseView, nowMs: number): boolean {
  if (!house.tracked || !house.occupied || keptHome(house)) return false;
  const starts = [rangeByHand(house, nowMs)?.from, calendarEvent(house, nowMs)?.from];
  return starts.some((from) => from !== undefined && within(from, nowMs));
}

/**
 * What a planned Vacation does after an Away or a Vacation until presence changes: one that no
 * arrival ends goes on, whoever has come home, and any follows as everyone leaves. Undefined for none
 * within a day.
 */
function thenVacation(
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string | undefined {
  const range = rangeByHand(house, nowMs);
  if (keptHome(house) || !house.tracked) return undefined;
  if (house.vacationEnd !== "date" || range === undefined || !within(range.from, nowMs)) {
    return vacationFollows(house, nowMs) ? t("panel.house.then_vacation_open") : undefined;
  }
  const dates = formatRangeIn(range, nowMs, state.timeZone, language);
  return range.from <= nowMs
    ? t("panel.house.then_vacation", { until: dates.until })
    : t("panel.house.then_vacation_from", dates);
}

const sentences = (...parts: readonly (string | undefined)[]): string =>
  parts.filter((part) => part !== undefined).join(" ");

/**
 * When a mode set by hand ends, for the house as it is now (`forceStep` of the core, H24), and what
 * that does to a planned Vacation: a mode that is about to be saved, or the one in force. Undefined
 * while the house is not known.
 */
export function lastsUntil(
  { mode, until }: Lasting,
  state: StateView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const name = t(`house.mode.${mode}`);
  const home = mode === "home";
  const blocks = mode !== "vacation" && planned(house, clock.nowMs);
  if (until === "cleared") {
    let end = t("panel.house.lasts_cleared", { mode: name });
    if (!house.tracked) end = t("panel.house.lasts_untracked", { mode: name });
    else if (home) end = t("panel.house.lasts_cleared_home");
    return sentences(
      end,
      blocks ? t(home ? "panel.house.lasts_blocks_home" : "panel.house.lasts_blocks") : undefined,
    );
  }
  const end = endText(mode, state, house, clock, t);
  if (home) return end;
  return sentences(
    end,
    blocks && !house.tracked ? t("panel.house.lasts_blocks") : undefined,
    thenVacation(state, house, clock, t),
  );
}

/** What somebody can do who stays home without a tracker, as Home by presence does not see them. */
function staysWithoutPhone(state: StateView, house: HouseView, t: Translate): string {
  const names = keepHomeNames(state, house);
  return names === undefined
    ? t("panel.house.lasts_stays")
    : t("panel.house.lasts_stays_or", { names });
}

/**
 * `lastsUntil`, with what a person has to know of that end now. What keeps somebody without a phone
 * from sitting in the cold comes first.
 */
export function lastsRule(
  lasting: Lasting,
  state: StateView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  const end = lastsUntil(lasting, state, clock, t);
  if (house === undefined || end === undefined || lasting.until === "cleared") return end;
  if (!house.tracked) return end;
  const home = lasting.mode === "home";
  const on = house.keepHome.filter((one) => one.on === true).map(({ ref }) => ref);
  const mode = t(`house.mode.${lasting.mode}`);
  return sentences(
    home && on.length === 0 ? staysWithoutPhone(state, house, t) : undefined,
    end,
    home || seesArrivals(house) ? undefined : t("panel.house.lasts_unseen", { mode }),
    on.length === 0 ? undefined : t("panel.house.lasts_kept", { names: namesOf(on, state) }),
  );
}

/**
 * How long a mode set by hand can last in the house as it is now (H24), in the order of the setting.
 * Without trackers nobody is seen to come or go, so there only a planned Vacation ends a Home before
 * Auto does, and nothing an Away or a Vacation.
 */
export function lengthsOf(
  mode: Lasting["mode"],
  house: HouseView | undefined,
  nowMs: number,
): readonly ForcedUntil[] {
  const ends =
    house === undefined ||
    house.tracked ||
    (mode === "home" && homeThrough(house, nowMs) !== undefined);
  return ends ? ["change", "cleared"] : ["cleared"];
}

/** What a choice of how long a mode lasts is called, for that mode and the house as it is now. */
export function lengthLabel(
  { mode, until }: Lasting,
  house: HouseView | undefined,
  nowMs: number,
  t: Translate,
): string {
  if (until === "cleared") {
    // Somebody without a phone is the reason for it only where phones count.
    const phones = mode === "home" && house?.tracked !== false;
    return t(phones ? "panel.house.until.cleared_home" : "panel.option.forced_until.cleared");
  }
  if (house === undefined) return t("panel.option.forced_until.change");
  switch (forcedEnd({ mode, until }, house, nowMs).kind) {
    case "vacation":
    case "after":
      return t("panel.house.until.vacation");
    case "event":
    case "empty":
    case "empty_soon":
      return t("panel.house.until.empty");
    case "home":
    case "home_soon":
    case "left":
      return t("panel.house.until.home");
    case "absence":
      return t("panel.house.until.absence");
    default:
      return t("panel.option.forced_until.cleared");
  }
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
      return t(
        heldUntilAuto(house) === undefined ? "panel.house.hold_forced" : "panel.house.hold_blocked",
      );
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

/**
 * Whether the mode set by hand lasts through a range to come, for all that is known now, so that the
 * range does nothing to the rooms: until Auto, or in an empty house until someone comes home. The one
 * that a pause hides is such an Away or Vacation (`mayPause` of the core).
 */
function outlastsRange(house: HouseView, nowMs: number): boolean {
  if (!house.forced) return false;
  if (house.forcedRule === "cleared" || house.reason === "near_home") return true;
  if (house.mode !== "home") return !house.tracked || !house.occupied;
  if (house.tracked) return false;
  const { until, holds } = unseenHome(house, nowMs);
  return until === undefined || holds.includes("range");
}

/**
 * What follows in the empty house after the hours that it stays warm from the end of a range on;
 * "either": Away or a Vacation, as the quiet hours decide and the end is not known yet. Undefined when
 * an event begins before those hours are over.
 */
function afterRange(
  state: StateView,
  { calendar, planned: range }: HouseView,
): "away" | "vacation" | "either" | undefined {
  const { delayMs = 0, vacationMs = Infinity } = awayTimes(state);
  if (range === undefined) {
    if (delayMs + vacationMs <= WARM_AFTER_VACATION_MS) return "vacation";
    return delayMs + vacationMs <= WARM_AFTER_VACATION_MS + quietMs(state) ? "either" : "away";
  }
  const { until } = range;
  const event = eventStart(calendar, until + delayMs);
  // Dates that are saved replace the events they overlap, and nobody knows what comes after those.
  const overlaps = calendar !== undefined && calendar.from < until;
  if (event !== undefined && (event < until + WARM_AFTER_VACATION_MS || overlaps)) return undefined;
  const empty = { emptySince: until, ...(calendar === undefined ? {} : { calendar }) };
  return followsHome(state, empty, until + WARM_AFTER_VACATION_MS).mode;
}

/**
 * What a range by hand does after its end, or one that is being planned: the empty house stays warm
 * for the return, longer through quiet hours, and then goes to Away or a Vacation. An Away or a
 * Vacation set by hand that lasts longer leaves no warm hours: then how long that lasts, and that Auto
 * gives them. Without trackers the house simply stays heated. Undefined when something else decides
 * then, or nobody can say.
 */
function afterEnd(
  state: StateView,
  house: HouseView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const outlasts = outlastsRange(house, clock.nowMs);
  if (keptHome(house)) return undefined;
  if (!house.tracked) return outlasts ? undefined : t("panel.house.warming");
  // While no tracker reports the house counts as occupied, so Away does not start.
  if (house.vacationEnd === "arrival" || !seesArrivals(house)) return undefined;
  const then = afterRange(state, house);
  if (then === undefined) return undefined;
  const warm = formatLimit(WARM_AFTER_VACATION_MS, t);
  if (outlasts) {
    // `heldUntilAuto`: the range does not begin, which `rangeRule` says. A pause hides the mode.
    if (heldUntilAuto(house) !== undefined || house.reason === "near_home") return undefined;
    const lasts =
      house.forcedRule === "cleared"
        ? t("panel.house.lasts_cleared", { mode: t(`house.mode.${house.mode}`) })
        : endText(house.mode, state, house, clock, t);
    return sentences(lasts, t("panel.house.outlasts", { warm }));
  }
  if (then === "either") return t("panel.house.after_either", { warm });
  const at = house.planned?.until ?? clock.nowMs;
  const effect = modeEffect(then, state, { occupied: false, at });
  if (effect?.all !== true) {
    return t("panel.house.after_goes", { warm, mode: t(`house.mode.${then}`) });
  }
  return t(then === "away" ? "panel.house.after_stays" : "panel.house.after_cools", {
    warm,
    celsius: effectText(effect, clock.language),
  });
}

/**
 * What a range by hand does to the rooms, from its start and after its end: the one of `house`, or
 * one that is being planned. Undefined when a mode set by hand decides instead, of which `rangeRule`
 * speaks, and for one that is on hold or past its end.
 */
export function rangeEffect(
  state: StateView,
  house: HouseView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const { language, nowMs } = clock;
  const range = rangeByHand(house, nowMs);
  if (range?.over === true) return undefined;
  const begun = range !== undefined && range.from <= nowMs;
  if (begun && (onHold(house, t) !== undefined || forcedVacation(house))) return undefined;
  const after = afterEnd(state, house, clock, t);
  if (outlastsRange(house, nowMs)) return after;
  return sentences(plannedEffect(state, range?.from ?? nowMs, language, t), after);
}

/**
 * What clearing the range does while the house is in its Vacation and empty: there are no warm hours
 * then, only the Away delay. Undefined when somebody is home, or the Vacation goes on for another
 * reason.
 */
export function clearNote(
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string | undefined {
  const { delayMs } = awayTimes(state);
  if (!rangeDecides(house, nowMs) || !house.tracked || house.occupied) return undefined;
  const { calendar } = house;
  if (delayMs === undefined || calendar?.startedAt !== undefined) return undefined;
  const empty = { emptySince: nowMs, ...(calendar === undefined ? {} : { calendar }) };
  const { mode, at } = followsHome(state, empty, nowMs + delayMs);
  return t("panel.house.clear_note", {
    at: formatSinceIn(at, nowMs, state.timeZone, language),
    mode: t(`house.mode.${mode}`),
  });
}

/**
 * What the person has to know of a Vacation planned by hand: the one there is, or one to come.
 * `typed`: dates are being typed, so what matters only with a range is said already; the dates
 * themselves once they are complete.
 */
export function rangeRule(
  state: StateView,
  house: HouseView,
  typed: boolean | Readonly<{ from: number; until: number }>,
  clock: Clock,
  t: Translate,
): string {
  const { nowMs } = clock;
  const range = rangeByHand(house, nowMs);
  const begun = range !== undefined && range.from <= nowMs;
  const end = rangeEnd(state, house, nowMs, t);
  const hold = begun ? onHold(house, t) : undefined;
  if (hold !== undefined) return `${hold} ${end}`;
  if (begun && forcedVacation(house)) return `${end} ${t("panel.house.stays_forced")}`;
  if (range === undefined ? typed === false : range.over) return end;
  if (heldUntilAuto(house) !== undefined) return `${t("panel.house.range_blocked")} ${end}`;
  // The typed dates take the place of those there are.
  const then = typeof typed === "object" ? { ...house, planned: typed } : house;
  const over = homeOver(then, "range", nowMs, t);
  if (over !== undefined) return `${over} ${end}`;
  return sentences(end, hiddenArrival(state, house, nowMs, t));
}

/** When a range that begins now ends. */
function nowUntil(
  until: number,
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string {
  const end = house.tracked ? house.vacationEnd : "date";
  return t(`panel.house.now_${end}`, {
    until: formatDateTimeIn(until, nowMs, state.timeZone, language),
  });
}

/**
 * What to ask before a range by hand is saved: that a mode set by hand keeps it from beginning, or
 * that it begins now, whoever is home, as the server moves a start before now to now. Undefined for
 * one that comes as planned, for one that is over, which the server refuses, and for the range that
 * runs already, of which only the end changes.
 */
export function rangeQuestion(
  range: Readonly<{ from: number; until: number }>,
  state: StateView,
  house: HouseView,
  clock: Clock,
  t: Translate,
): string | undefined {
  const { nowMs } = clock;
  if (range.until <= nowMs) return undefined;
  const current = rangeByHand(house, nowMs);
  const begins = range.from <= nowMs && !(current !== undefined && current.from <= nowMs);
  const end = begins ? nowUntil(range.until, state, house, clock, t) : undefined;
  // Without trackers nobody's departure ends a Home first. The new dates take the place of the old.
  const over = house.tracked
    ? undefined
    : homeOver({ ...house, planned: range }, "range", nowMs, t);
  if (over !== undefined) {
    return sentences(t("panel.house.over_this"), end, t("panel.house.ask_anyway"));
  }
  const held = heldUntilAuto(house);
  if (held !== undefined) {
    return sentences(
      t("panel.house.ask_blocked", { mode: t(`house.mode.${held}`) }),
      held === "home" ? t("panel.house.heated") : undefined,
      end,
      t("panel.house.ask_anyway"),
    );
  }
  if (!begins) return undefined;
  const kept = house.keepHome.filter(({ on }) => on === true).map(({ ref }) => ref);
  let starts = t("panel.house.now_starts");
  if (house.forced && !forcedVacation(house)) starts = t("panel.house.now_forced");
  else if (kept.length > 0 && !house.forced) {
    starts = t("panel.house.now_kept", { names: namesOf(kept, state) });
  }
  return sentences(starts, end, t("panel.house.now_question"));
}

/**
 * That the mode set by hand keeps a planned Vacation from beginning, or on hold, until Auto, and
 * that Home heats the empty house meanwhile. Undefined when none does, or nothing is planned.
 */
function blockedNote(house: HouseView, nowMs: number, t: Translate): string | undefined {
  const held = heldUntilAuto(house);
  if (held === undefined || !planned(house, nowMs)) return undefined;
  const mode = t(`house.mode.${held}`);
  const begun = begunEnd(house, nowMs) !== undefined;
  return sentences(
    t(begun ? "panel.house.blocked_held" : "panel.house.blocked", { mode }),
    held === "home" ? t("panel.house.heated") : undefined,
  );
}

/**
 * What the notice of saved dates adds while a mode is set by hand; `blocked`: that mode keeps them
 * from beginning until Auto. Undefined when the mode makes no difference to them.
 */
export function savedNote(
  range: Readonly<{ from: number; until: number }>,
  house: HouseView,
  nowMs: number,
  t: Translate,
): Readonly<{ blocked: boolean; text: string }> | undefined {
  const held = heldUntilAuto(house);
  if (held !== undefined) {
    return { blocked: true, text: t("panel.house.blocked", { mode: t(`house.mode.${held}`) }) };
  }
  const then = { ...house, planned: range };
  const run = range.from <= nowMs ? homeOverRun(then, nowMs, t) : undefined;
  const text = run ?? homeOver(then, "range", nowMs, t);
  return text === undefined ? undefined : { blocked: false, text };
}

/**
 * Whether a Home or Away keeps a planned Vacation from beginning, or heats the house over it, for all
 * that is known now: a mode that is about to be saved, or was just saved.
 */
export function holdsBack({ mode, until }: Lasting, house: HouseView, nowMs: number): boolean {
  if (mode === "vacation" || !planned(house, nowMs)) return false;
  if (until === "cleared") return true;
  if (mode === "away") return !house.tracked;
  return homeThrough(house, nowMs) !== undefined || rangeSoon(house, nowMs) !== undefined;
}

/** That a Home until presence changes heats the house over a Vacation that has begun; else undefined. */
function homeOverRun(house: HouseView, nowMs: number, t: Translate): string | undefined {
  if (!homeByChange(house) || !house.tracked) return undefined;
  const range = rangeByHand(house, nowMs);
  if (range !== undefined && range.from <= nowMs) {
    return sentences(t("panel.house.rooms_over"), wayOut(house, true, t));
  }
  // An arrival ends that Home, so nothing is said of how long it lasts.
  if (begunEnd(house, nowMs) === undefined) return undefined;
  return sentences(t("panel.house.rooms_over_event"), wayOut(house, true, t));
}

/** What keeps a range that begins within a day from doing so, or that it comes whoever is home. */
function comingRule(
  state: StateView,
  house: HouseView,
  nowMs: number,
  t: Translate,
): string | undefined {
  // In a Vacation set by hand it makes no difference, and a pause hides the mode it interrupts.
  if (house.forced && (house.mode === "vacation" || house.reason === "near_home")) return undefined;
  if (house.forced && house.mode === "away") {
    return t("panel.house.coming_unless", { mode: t("house.mode.away") });
  }
  const over = house.tracked ? homeOver(house, "range", nowMs, t) : undefined;
  if (over !== undefined) return over;
  const kept = house.keepHome.filter(({ on }) => on === true).map(({ ref }) => ref);
  return kept.length === 0
    ? t("panel.house.coming_home")
    : t("panel.house.coming_kept", { names: namesOf(kept, state) });
}

/**
 * What the Rooms tab says while its panel is closed: that the house is heated for a return after a
 * planned Vacation, that an Away or Vacation goes on while someone is home, that a mode set by hand
 * keeps a planned Vacation from beginning, or that one begins within a day. An event of the calendar
 * waits for an empty house, so it is announced only where there are no trackers, or where a Home set
 * in an empty house keeps it from beginning.
 */
export function roomsNote(
  state: StateView,
  language: Language,
  nowMs: number,
  t: Translate,
): string | undefined {
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const parts = [
    warmNote(state, { language, nowMs }, t),
    vacationNote(state, house, { language, nowMs }, t),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" ");
}

/** What the Rooms tab says of a mode set by hand and of the planned Vacation. */
function vacationNote(
  state: StateView,
  house: HouseView,
  { language, nowMs }: Clock,
  t: Translate,
): string | undefined {
  const names = whoIsHome(state, house);
  if (names !== undefined && rangeDecides(house, nowMs)) {
    return t("panel.house.rooms_home", { names });
  }
  const byHand = house.reason === "forced" && house.forcedRule === "cleared";
  if (names !== undefined && byHand && house.mode !== "home") {
    return sentences(
      t("panel.house.rooms_held", { names, mode: t(`house.mode.${house.mode}`) }),
      house.mode === "away" && planned(house, nowMs) ? t("panel.house.lasts_blocks") : undefined,
    );
  }
  const held = blockedNote(house, nowMs, t) ?? homeOverRun(house, nowMs, t);
  if (held !== undefined) return held;
  // Without trackers a Home ends with what it lasts through, and only a later one still begins.
  const ends = !house.tracked && homeByChange(house) && planned(house, nowMs);
  const through = ends
    ? sentences(
        endText("home", state, house, { language, nowMs }, t),
        wayOut(house, begunEnd(house, nowMs) !== undefined, t),
      )
    : undefined;
  const over = (which: Planned): boolean => homeOver(house, which, nowMs, t) !== undefined;
  const starts = [
    ends && over("range") ? undefined : house.planned?.from,
    over("event") === house.tracked ? house.calendar?.from : undefined,
  ].filter((from) => from !== undefined && from > nowMs && within(from, nowMs));
  const [from] = starts.sort((a = 0, b = 0) => a - b);
  if (from === undefined) return through;
  const at = formatSinceIn(from, nowMs, state.timeZone, language);
  return sentences(through, t("panel.house.coming", { at }), comingRule(state, house, nowMs, t));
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
  const blocked = !started && !event.over && heldUntilAuto(house) !== undefined;
  if (blocked) parts.push(t("panel.house.range_blocked"));
  const over = started ? undefined : homeOver(house, "event", nowMs, t);
  if (over !== undefined) parts.push(over);
  const seen = seesArrivals(house);
  if (event.over) {
    parts.push(t(seen ? "panel.house.event_over" : "panel.house.event_over_unseen"));
    return parts.join(" ");
  }
  if (!house.tracked) return [...parts, t("panel.house.event_untracked")].join(" ");
  if (!started && !seesEmptyHouse(house)) {
    return [...parts, t("panel.house.event_starts_unseen")].join(" ");
  }
  if (!started && !waits && !blocked && over === undefined) {
    parts.push(t("panel.house.event_starts"));
  }
  if (started && hold === undefined) parts.push(t("panel.house.event_started"));
  if (started && !seen) return [...parts, t("panel.house.event_unseen")].join(" ");
  const arrival = house.vacationEnd === "arrival";
  parts.push(t(arrival ? "panel.house.event_ends_arrival" : "panel.house.event_ends"));
  if (arrivalOnlyStops(event, nowMs, state.timeZone)) parts.push(t("panel.house.event_first_day"));
  return parts.join(" ");
}

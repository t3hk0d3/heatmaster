import { SCHEDULE_SKEW_MS } from "./desired.ts";
import type { ForcedUntil, HouseMode, HouseModeSettings, VacationEnd } from "./model.ts";
import { sameMemo } from "./presence.ts";
import type { PresenceMemo, PresenceVerdict } from "./presence.ts";
import { arrivalOnlyStops, vacationUntil } from "./vacation-calendar.ts";
import type { CalendarMemo } from "./vacation-calendar.ts";

/** Why the house is in its mode (H6, H7). */
export type HouseReason =
  | "untracked"
  | "presence"
  | "keep_home"
  | "link_lost"
  | "no_report"
  | "forced"
  | "planned"
  | "after_away"
  | "near_home";

export const HOUSE_REASONS: readonly HouseReason[] = [
  "untracked",
  "presence",
  "keep_home",
  "link_lost",
  "no_report",
  "forced",
  "planned",
  "after_away",
  "near_home",
];

/** A mode forced by hand (H7): when, its end rule, and whether the house was occupied then. */
export type ForcedMode = Readonly<{
  mode: HouseMode;
  at: number;
  rule: ForcedUntil;
  occupied: boolean;
}>;

/** A planned vacation, `from` inclusive, `until` exclusive. */
export type PlannedVacation = Readonly<{ from: number; until: number }>;

/** A pause after a near-home entry (H2): when somebody came near, and the mode it interrupted. */
export type HousePause = Readonly<{ at: number; mode: HouseMode; reason: HouseReason }>;

/**
 * The house's saved mode (H5): the mode, since when (changed only by a change of mode) and why;
 * `emptySince` the instant the house last became empty by trackers; `presence` the presence step's
 * memo; the forced mode and the planned range, each undefined when none; `notifiedAt` the instant
 * the Away notice went out (undefined: none is shown).
 *
 * `goneSince`: since when no reporting tracker is home (H5); undefined while one is, and while no
 * setting needs it. `arrivedAt`: the arrival that the end delay of Away counts from (H6); undefined
 * when none waits. `returnedAt`: when somebody came back after a short absence while a range runs
 * that an arrival ends (H7); undefined when nobody did. `paused`: the pause that lasts; undefined
 * when none does. `warmUntil`: until when an empty house stays Home because a planned Vacation ended on
 * its date; undefined when that is over or no longer counts. `calendar`: the event taken from the
 * calendar; undefined when none is set.
 */
export type HouseState = Readonly<{
  mode: HouseMode;
  since: number;
  reason: HouseReason;
  emptySince: number | undefined;
  presence: PresenceMemo | undefined;
  forced: ForcedMode | undefined;
  planned: PlannedVacation | undefined;
  notifiedAt: number | undefined;
  goneSince: number | undefined;
  arrivedAt: number | undefined;
  returnedAt: number | undefined;
  paused: HousePause | undefined;
  warmUntil: number | undefined;
  calendar: CalendarMemo | undefined;
}>;

/** Home since the epoch, untracked, with nothing saved. */
export const INITIAL_HOUSE_STATE: HouseState = {
  mode: "home",
  since: 0,
  reason: "untracked",
  emptySince: undefined,
  presence: undefined,
  forced: undefined,
  planned: undefined,
  notifiedAt: undefined,
  goneSince: undefined,
  arrivedAt: undefined,
  returnedAt: undefined,
  paused: undefined,
  warmUntil: undefined,
  calendar: undefined,
};

/** A span the week overlay flattens (H8); `until` undefined: open. */
export type VacationSpan = Readonly<{ from: number; until: number | undefined }>;

/** A mode to force, or `auto`: presence and the planned range decide. */
export type HouseChoice = HouseMode | "auto";

/** The house reason a verdict gives for Home (H6 rule 2); `held` has none of its own. */
const REASON_OF: Readonly<Record<PresenceVerdict["reason"], HouseReason | undefined>> = {
  untracked: "untracked",
  keep_home: "keep_home",
  trackers: "presence",
  held: undefined,
  link_lost: "link_lost",
  no_report: "no_report",
};

/** Verdict reasons that read the link: they end H5's continuity window. */
const UNKNOWN: readonly PresenceVerdict["reason"][] = ["held", "link_lost", "no_report"];

/** Verdict reasons that say who is home: they clear `emptySince` and end a force by `change`. */
const KNOWN: readonly PresenceVerdict["reason"][] = ["trackers", "keep_home"];

/** The shortest pause after a near-home entry, for a short Away delay (H2). */
const MIN_PAUSE_MS = 10 * 60 * 1000;

/**
 * How long an empty house stays Home after a planned Vacation ended on its date, so that it is warm
 * for those who are on their way back.
 */
export const WARM_AFTER_VACATION_MS = 4 * 60 * 60 * 1000;

/** How long somebody who came back after a short absence is home before a range ends (H7). */
const RETURN_STAY_MS = 30 * 60 * 1000;

/** The mode and its reason, as a step finds them. */
type ModeFound = Readonly<{ mode: HouseMode; reason: HouseReason }>;

/** The later of two instants, either of which may be missing. */
function latest(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Math.max(a, b);
}

/** Whether the trackers say that the house is empty, or said so just before they were lost. */
function saysEmpty(verdict: PresenceVerdict): boolean {
  return verdict.tracked && !verdict.occupied;
}

/**
 * Whether a planned range runs at `nowMs`: `from ≤ now < until`, and with `arrival` also past
 * `until`, but only while the trackers say that the house is empty (H8): never frost for ever.
 */
export function rangeRuns(
  range: PlannedVacation,
  end: VacationEnd,
  verdict: PresenceVerdict,
  nowMs: number,
): boolean {
  if (nowMs < range.from) return false;
  return nowMs < range.until || (end === "arrival" && saysEmpty(verdict));
}

/** When the pause ends: one Away delay after the entry, at least `MIN_PAUSE_MS` (H2). */
function pauseEnd(paused: HousePause | undefined, settings: HouseModeSettings): number | undefined {
  if (paused === undefined) return undefined;
  return paused.at + Math.max(settings.away.delayMs, MIN_PAUSE_MS);
}

/** When Away ends after an arrival at `arrivedAt` (H6). */
function waitEnd(arrivedAt: number, settings: HouseModeSettings): number {
  return arrivedAt + settings.away.endDelayMs;
}

/**
 * Until when the planned Vacation that runs at `nowMs` in an empty house goes on, by the event of the
 * calendar, the range by hand or one after the other; undefined when it has no end, as with
 * `arrival`. An event that has not started its Vacation follows only without an Away delay
 * (`eventStarts`).
 */
function plannedUntil(
  { calendar, planned }: HouseState,
  settings: HouseModeSettings,
  nowMs: number,
): number | undefined {
  if (settings.vacation.end === "arrival") return undefined;
  const atOnce = settings.away.delayMs === 0 ? calendar?.event?.from : undefined;
  const from = calendar?.startedAt ?? atOnce;
  const event =
    calendar?.event === undefined || from === undefined
      ? undefined
      : { from, until: vacationUntil(calendar.event, calendar) };
  let until = nowMs;
  // The event twice, as either may follow the other.
  for (const span of [event, planned, event]) {
    if (span !== undefined && span.from <= until) until = Math.max(until, span.until);
  }
  return until;
}

/** `at`, or the start of the range by hand when that comes first. */
function orStart(at: number, planned: PlannedVacation | undefined, nowMs: number): number {
  return planned !== undefined && planned.from > nowMs ? Math.min(at, planned.from) : at;
}

/**
 * When Away ends after the arrival that waits (H6), as far as it is known at `now`: after the end
 * delay, or when a range by hand starts, which ends the wait with a Vacation (`waitStep`). Undefined
 * when no arrival waits.
 */
export function awayEndsAt(
  { arrivedAt, planned }: HouseState,
  settings: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): number | undefined {
  if (arrivedAt === undefined) return undefined;
  return orStart(waitEnd(arrivedAt, settings), planned, now.epochMilliseconds);
}

/**
 * When the pause that lasts ends (H2), as far as it is known at `now`: by itself (`pauseEnd`), or
 * when a range by hand with `date` starts, which no pause outlasts (`mayPause`). Undefined when none
 * does, and when it pauses a planned Vacation that is over before: the house stays Home then
 * (`warmStep`), and nothing is left to pause.
 */
export function pausedUntil(
  state: HouseState,
  settings: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): number | undefined {
  const { paused, planned } = state;
  const nowMs = now.epochMilliseconds;
  const byItself = pauseEnd(paused, settings);
  if (paused === undefined || byItself === undefined) return undefined;
  const { end } = settings.vacation;
  const at = end === "date" ? orStart(byItself, planned, nowMs) : byItself;
  if (paused.mode !== "vacation" || paused.reason !== "planned") return at;
  const over = plannedUntil(state, settings, nowMs);
  return over === undefined || over >= at ? at : undefined;
}

/**
 * Until when the empty house is Home because a planned Vacation ended on its date (`warmStep`), as far
 * as it is known at `now`: to the end of the warm hours, or to the start of a Vacation that comes
 * sooner. Undefined when something else makes it Home, and when the Away delay is as long.
 */
export function warmEndsAt(
  { mode, reason, emptySince, warmUntil, planned, calendar }: HouseState,
  { away }: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): number | undefined {
  if (mode !== "home" || reason !== "presence") return undefined;
  if (warmUntil === undefined || emptySince === undefined) return undefined;
  const delayEnd = emptySince + away.delayMs;
  if (delayEnd >= warmUntil) return undefined;
  // An event's Vacation starts after the Away delay. One that is over by then has none, as the event
  // that just ended: it stays for the valves.
  const event = calendar?.event;
  const eventStart = Math.max(event?.from ?? Infinity, delayEnd);
  const coming = event !== undefined && eventStart < event.until;
  const end = coming ? Math.min(warmUntil, eventStart) : warmUntil;
  return orStart(end, planned, now.epochMilliseconds);
}

/**
 * `goneSince` after this step, and how long nobody was home when somebody arrives in it, undefined
 * when nobody does (H5). It starts from `emptySince` when a setting first needs it. In a step with
 * the link up it moves up to the latest leaving, so a visit during a lost link counts.
 */
function goneStep(
  state: HouseState,
  verdict: PresenceVerdict,
  settings: HouseModeSettings,
  nowMs: number,
): Readonly<{ goneSince: number | undefined; arrivedAfterMs: number | undefined }> {
  if (settings.away.endDelayMs === 0 && settings.vacation.end === "date") {
    return { goneSince: undefined, arrivedAfterMs: undefined };
  }
  // While an arrival waits, `emptySince` is older than that arrival.
  const saved = state.goneSince ?? (state.arrivedAt === undefined ? state.emptySince : undefined);
  if (verdict.homeReported) {
    return {
      goneSince: undefined,
      arrivedAfterMs: saved === undefined ? undefined : nowMs - saved,
    };
  }
  const gone = saved ?? (verdict.reporting > 0 || saysEmpty(verdict) ? nowMs : undefined);
  const left = verdict.lastLeftAt;
  const goneSince =
    gone === undefined || left === undefined ? gone : Math.max(gone, Math.min(left, nowMs));
  return { goneSince, arrivedAfterMs: undefined };
}

/**
 * A range after a step: undefined once dropped, whether it runs, since when it is over, and the
 * return that may end it.
 */
type RangeStep = Readonly<{
  range: PlannedVacation | undefined;
  runs: boolean;
  endedAt: number | undefined;
  returnedAt: number | undefined;
}>;

/**
 * `returnedAt` after a step in which a range runs that an arrival ends (H7): an arrival after a
 * short absence is kept until the trackers say that nobody is home. A lost link says nothing, and
 * neither does a silent tracker that last reported home.
 */
function returnStep(
  returnedAt: number | undefined,
  verdict: PresenceVerdict,
  arrived: boolean,
  nowMs: number,
): number | undefined {
  if (verdict.homeReported) return returnedAt ?? (arrived ? nowMs : undefined);
  return verdict.reporting > 0 && !verdict.silentAtHome ? undefined : returnedAt;
}

/**
 * What becomes of a range by hand (H7, H8). With `arrival` or `either` somebody who arrives after
 * nobody was home for the Away delay ends it, also while a keep-home entity suspends it. After a
 * shorter absence it ends once somebody has been home for `RETURN_STAY_MS`, in a step that knows
 * somebody home: the absence may only look short, as after a restart. With `arrival` it is dropped
 * in the step past `until` that it does not run in, so that it cannot start again; else once
 * `until + SCHEDULE_SKEW_MS ≤ now`.
 */
function rangeStep(
  saved: PlannedVacation | undefined,
  savedReturnedAt: number | undefined,
  verdict: PresenceVerdict,
  arrivedAfterMs: number | undefined,
  settings: HouseModeSettings,
  nowMs: number,
): RangeStep {
  const gone = { range: undefined, runs: false, returnedAt: undefined };
  if (saved === undefined) return { ...gone, endedAt: undefined };
  const { end } = settings.vacation;
  const over = nowMs >= saved.until;
  const cameBack =
    end !== "date" &&
    nowMs >= saved.from &&
    arrivedAfterMs !== undefined &&
    arrivedAfterMs >= settings.away.delayMs;
  if (cameBack) {
    return { ...gone, endedAt: end === "either" && over ? saved.until : nowMs };
  }
  const runs = rangeRuns(saved, end, verdict, nowMs);
  if (runs) {
    const returnedAt =
      end === "date"
        ? undefined
        : returnStep(savedReturnedAt, verdict, arrivedAfterMs !== undefined, nowMs);
    const stayed = returnedAt !== undefined && nowMs - returnedAt >= RETURN_STAY_MS;
    if (stayed && verdict.homeReported) return { ...gone, endedAt: nowMs };
    return { range: saved, runs, endedAt: undefined, returnedAt };
  }
  if (!over) return { ...gone, range: saved, endedAt: undefined };
  if (end === "arrival") return { ...gone, endedAt: nowMs };
  const dropped = saved.until + SCHEDULE_SKEW_MS <= nowMs;
  return { ...gone, range: dropped ? undefined : saved, endedAt: saved.until };
}

/**
 * The event of the calendar after a step: the memo, whether its Vacation runs, and since when that
 * is over; undefined when none ended.
 */
type EventStep = Readonly<{
  calendar: CalendarMemo | undefined;
  runs: boolean;
  endedAt: number | undefined;
}>;

/** The memo with no event taken. */
function withoutEvent(calendar: CalendarMemo): CalendarMemo {
  return {
    ...calendar,
    event: undefined,
    startedAt: undefined,
    missedAt: undefined,
    next: undefined,
  };
}

/**
 * What becomes of the Vacation of the calendar's event (H11), from the memo before (`before`) and
 * the one `calendarStep` gave. It has ended when the event it runs by is gone. A tracker that
 * reports somebody home ends it at once, whatever `vacation.end` says and however short the absence
 * was, also while a keep-home entity suspends it: it began in an empty house. Else it runs as a
 * range by hand does (`rangeRuns`) from the moment it started, also when the event's start was moved
 * since. With `arrival` the event is dropped in the step past its end that it does not run in; else
 * once `until + SCHEDULE_SKEW_MS ≤ now`. An event over before its Vacation started is dropped. When
 * another event took its place at its end, `calendarStep` gave that one, and nothing has ended.
 */
function eventStep(
  before: CalendarMemo | undefined,
  calendar: CalendarMemo | undefined,
  verdict: PresenceVerdict,
  end: VacationEnd,
  now: Temporal.ZonedDateTime,
): EventStep {
  const nowMs = now.epochMilliseconds;
  const startedAt = before?.startedAt;
  if (calendar?.event === undefined) {
    if (startedAt === undefined) return { calendar, runs: false, endedAt: undefined };
    const without = calendar === undefined ? undefined : { ...calendar, startedAt: undefined };
    return { calendar: without, runs: false, endedAt: nowMs };
  }
  const { event } = calendar;
  const gone = withoutEvent(calendar);
  const over = nowMs >= event.until;
  if (startedAt === undefined) {
    return { calendar: over ? gone : calendar, runs: false, endedAt: undefined };
  }
  if (verdict.homeReported && (!over || end === "arrival")) {
    if (!arrivalOnlyStops(event, nowMs, now.timeZoneId)) {
      return { calendar: { ...gone, arrivedAt: nowMs }, runs: false, endedAt: nowMs };
    }
    const waiting = over ? gone : { ...calendar, startedAt: undefined };
    return { calendar: waiting, runs: false, endedAt: nowMs };
  }
  const range = { from: Math.min(startedAt, nowMs), until: event.until };
  if (rangeRuns(range, end, verdict, nowMs)) return { calendar, runs: true, endedAt: undefined };
  if (end === "arrival") return { calendar: gone, runs: false, endedAt: nowMs };
  // An end moved to before now ends it now, and not in the past.
  const endedAt = before?.event?.until === event.until ? event.until : nowMs;
  const dropped = event.until + SCHEDULE_SKEW_MS <= nowMs;
  return { calendar: dropped ? gone : calendar, runs: false, endedAt };
}

/**
 * Whether the event's Vacation starts in this step (H11): the event has begun and is not over, and
 * the trackers say that the house has been empty for the Away delay (`emptySince` brought up to
 * date). A lost link or silent trackers never start it; without trackers it starts with the event.
 */
function eventStarts(
  calendar: CalendarMemo | undefined,
  verdict: PresenceVerdict,
  emptySince: number | undefined,
  settings: HouseModeSettings,
  nowMs: number,
): boolean {
  if (calendar?.event === undefined || calendar.startedAt !== undefined) return false;
  const { from, until } = calendar.event;
  if (nowMs < from || nowMs >= until) return false;
  if (verdict.reason === "untracked") return true;
  if (verdict.reason !== "trackers" || verdict.occupied || emptySince === undefined) return false;
  return emptySince + settings.away.delayMs <= nowMs;
}

/**
 * Whether every tracker that counts as home does so by `presence.unreporting` and not by its last
 * report, which is nobody's arrival (H5).
 */
function homeBySettingOnly(verdict: PresenceVerdict, memo: PresenceMemo | undefined): boolean {
  if (verdict.reason !== "trackers" || !verdict.occupied || verdict.homeReported) return false;
  return !verdict.trackers.some(
    ({ ref, countsHome }) => countsHome === true && memo?.trackers.get(ref)?.home === true,
  );
}

/**
 * The force after this step (H7): one that lasts until it is cleared stays, whatever ends (H24). One
 * by `change` ends when the occupied value differs from the one saved with it, not while a forced
 * Home suspends a planned Vacation that `runs`, and not when trackers count as home by the setting
 * only. A forced Home by `change` that suspends one ends once the Vacation does past its end date
 * (H10), at `overAt`; not while the other one still runs.
 */
function forceStep(
  forced: ForcedMode | undefined,
  verdict: PresenceVerdict,
  memo: PresenceMemo | undefined,
  runs: boolean,
  overAt: number | undefined,
): ForcedMode | undefined {
  if (forced === undefined || forced.rule === "cleared") return forced;
  if (
    KNOWN.includes(verdict.reason) &&
    verdict.occupied !== forced.occupied &&
    !homeBySettingOnly(verdict, memo) &&
    !(forced.mode === "home" && runs)
  ) {
    return undefined;
  }
  return !runs && suspendedOne(forced, overAt) ? undefined : forced;
}

/** Whether a forced Home suspended a planned Vacation that was over at `overAt`: it was made before. */
function suspendedOne(forced: ForcedMode | undefined, overAt: number | undefined): boolean {
  return forced?.mode === "home" && overAt !== undefined && forced.at < overAt;
}

/** Whether somebody is known to be home, not only by the setting for silent trackers. */
function knownHome(verdict: PresenceVerdict, memo: PresenceMemo | undefined): boolean {
  return KNOWN.includes(verdict.reason) && verdict.occupied && !homeBySettingOnly(verdict, memo);
}

/**
 * `warmUntil` after this step. A planned Vacation that ended on its date at `overAt`, with nobody known
 * to be home, keeps the house Home for `WARM_AFTER_VACATION_MS` from then. A Vacation past its end is
 * seen in more than one step, so only the first counts: after it `emptySince` is not before `overAt`,
 * or undefined as somebody came. It is undefined as well when nobody can tell who is home: trackers
 * count as home by the setting, or Heatmaster was stopped with somebody home and has just started.
 * Somebody known to be home, or another planned Vacation (`runs`), ends the warm hours.
 */
function warmStep(
  { emptySince, warmUntil }: HouseState,
  verdict: PresenceVerdict,
  memo: PresenceMemo | undefined,
  overAt: number | undefined,
  runs: boolean,
  nowMs: number,
): number | undefined {
  if (runs || knownHome(verdict, memo)) return undefined;
  const justOver =
    overAt !== undefined &&
    (emptySince === undefined
      ? homeBySettingOnly(verdict, memo) || UNKNOWN.includes(verdict.reason)
      : emptySince < overAt);
  const until = justOver ? latest(warmUntil, overAt + WARM_AFTER_VACATION_MS) : warmUntil;
  return until !== undefined && nowMs < until ? until : undefined;
}

/**
 * The arrival that the end delay of Away counts from after this step (H6): the one that waits, or
 * one in this step that finds an Away by presence (during a pause the mode is Home, so none waits).
 * It waits only while trackers say that somebody is home; `overruled` (a force, or a range that
 * runs) and an entry end it too.
 */
function waitStep(
  state: HouseState,
  verdict: PresenceVerdict,
  arrived: boolean,
  overruled: boolean,
  settings: HouseModeSettings,
  nowMs: number,
): number | undefined {
  if (overruled || verdict.entered || verdict.reason !== "trackers" || !verdict.occupied) {
    return undefined;
  }
  const awayByPresence = state.mode === "away" && state.reason === "presence";
  const at = state.arrivedAt ?? (arrived && awayByPresence ? nowMs : undefined);
  return at !== undefined && nowMs < waitEnd(at, settings) ? at : undefined;
}

/**
 * Whether a near-home entry may pause this mode in an empty house (H2): not Home, nor a mode forced
 * until it is cleared, nor any mode while a range by hand with `date` runs, whose week stays on the
 * valves. An event of the calendar can always be paused, as an arrival ends it anyway (H11).
 */
function mayPause(
  { mode }: ModeFound,
  forced: ForcedMode | undefined,
  runs: boolean,
  end: VacationEnd,
): boolean {
  if (mode === "home" || (runs && end === "date")) return false;
  return forced === undefined || (forced.rule === "change" && !forced.occupied);
}

/**
 * Whether this verdict ends a pause (H2): somebody came home, a keep-home entity is on, or there
 * are no trackers any more. A lost link does not, nor do silent trackers, also when they count as
 * home by the setting.
 */
function endsPause(verdict: PresenceVerdict, memo: PresenceMemo | undefined): boolean {
  if (UNKNOWN.includes(verdict.reason)) return false;
  return verdict.occupied && !homeBySettingOnly(verdict, memo);
}

/** Whether `now` is inside the quiet hours; `from > to` wraps midnight. */
function inQuietHours(settings: HouseModeSettings, now: Temporal.ZonedDateTime): boolean {
  const quiet = settings.away.quietHours;
  if (quiet === undefined) return false;
  const time = now.toPlainTime();
  const afterFrom = Temporal.PlainTime.compare(time, quiet.from) >= 0;
  const beforeTo = Temporal.PlainTime.compare(time, quiet.to) < 0;
  return Temporal.PlainTime.compare(quiet.from, quiet.to) < 0
    ? afterFrom && beforeTo
    : afterFrom || beforeTo;
}

/**
 * The automatic mode (H6) over the verdict, `emptySince` already brought up to date, whether a
 * planned Vacation runs (the range by hand or an event), until when the house stays warm after one, and
 * the previous mode and reason.
 */
function automaticMode(
  previous: ModeFound,
  verdict: PresenceVerdict,
  emptySince: number | undefined,
  runs: boolean,
  warmUntil: number | undefined,
  settings: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): ModeFound {
  const nowMs = now.epochMilliseconds;
  // A held verdict has no reason of its own: Home keeps the previous one, but never `forced` or
  // `near_home` once the force or the pause is gone (this function runs only without a force).
  const kept =
    previous.mode === "home" && previous.reason !== "forced" && previous.reason !== "near_home";
  const homeReason = REASON_OF[verdict.reason] ?? (kept ? previous.reason : "presence");
  // (1) A planned Vacation, unless a keep-home entity suspends it (a forced home never gets here).
  if (runs && verdict.reason !== "keep_home") {
    return { mode: "vacation", reason: "planned" };
  }
  // (2) Untracked or occupied.
  if (!verdict.tracked || verdict.occupied || emptySince === undefined) {
    return { mode: "home", reason: homeReason };
  }
  // The warm hours after a planned Vacation come before Away and Vacation after Away, also when
  // Heatmaster was stopped in one of those until after the Vacation.
  if (warmUntil !== undefined) return { mode: "home", reason: homeReason };
  const { delayMs } = settings.away;
  const { afterAwayMs } = settings.vacation;
  // (3) Vacation after Away, counted from the absence.
  if (afterAwayMs !== undefined && emptySince + delayMs + afterAwayMs <= nowMs) {
    return { mode: "vacation", reason: "after_away" };
  }
  // (4) A forced or after-Away Vacation stays; a planned one does not.
  if (
    previous.mode === "vacation" &&
    (previous.reason === "forced" || previous.reason === "after_away")
  ) {
    return { mode: "vacation", reason: previous.reason };
  }
  // (5) Away stays, by presence (a dropped force does not leave reason `forced` behind).
  if (previous.mode === "away") return { mode: "away", reason: "presence" };
  // (6) Away after its delay, outside the quiet hours.
  if (emptySince + delayMs <= nowMs && !inQuietHours(settings, now)) {
    return { mode: "away", reason: "presence" };
  }
  // (7) Otherwise Home.
  return { mode: "home", reason: homeReason };
}

/**
 * One step of the house's mode (H5–H7, H14) over the presence verdict and the memo the presence
 * step returned (saved as `presence`):
 * - at the first verdict with the link back, `emptySince` continues through the loss unless a
 *   tracker's home value changed at or after the loss (`latestChangeAt`), which moves it to that
 *   change if later (never earlier), and the memo's `lostAt` is cleared;
 * - `emptySince` is set when the house is empty by trackers and cleared by a verdict that says
 *   who is home, except while an arrival waits for the end delay (`waitStep`);
 * - the planned range is kept or dropped (`rangeStep`), and so is the event of `given`, the memo
 *   that `calendarStep` gave (`eventStep`); once one is over, the Away delay counts from its end;
 * - an empty house stays Home for some hours after a planned Vacation that ended on its date
 *   (`warmStep`), until the mode is another one, also by hand;
 * - then the event's Vacation starts if the house has been empty for long enough (`eventStarts`);
 * - the force is kept or dropped (`forceStep`); a Home that outlasts the Vacation it suspends drops
 *   that at once (H24);
 * - the mode is the force's, or Away while an arrival waits, or the automatic one, all of them from
 *   the mode a pause interrupted; a pause that lasts makes it Home (H2), also through a lost link;
 * - `since` changes only with the mode;
 * - `notify` when Away starts by presence with `away.notify` on, `dismiss` when Away ends after a
 *   notice; a pause does neither.
 *
 * Returns `state` itself when nothing changes.
 */
export function houseStep(
  state: HouseState,
  verdict: PresenceVerdict,
  memo: PresenceMemo | undefined,
  given: CalendarMemo | undefined,
  settings: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): Readonly<{ state: HouseState; notice: "notify" | "dismiss" | undefined }> {
  const nowMs = now.epochMilliseconds;
  const empty = saysEmpty(verdict);
  let presence = memo;
  let emptySince = state.emptySince;

  // H5: continuity at the first verdict with the link back.
  if (memo?.lostAt !== undefined && !UNKNOWN.includes(verdict.reason)) {
    const changed = verdict.latestChangeAt;
    if (
      !verdict.occupied &&
      verdict.tracked &&
      emptySince !== undefined &&
      changed !== undefined &&
      changed >= memo.lostAt
    ) {
      // Only later: a raise made during the loss (a running range ended by hand or by its
      // `until`) is not undone by an earlier tracker change.
      emptySince = Math.max(emptySince, changed);
    }
    presence = { ...memo, lostAt: undefined };
  }

  const { goneSince, arrivedAfterMs } = goneStep(state, verdict, settings, nowMs);
  const saved = state.planned;
  const range = rangeStep(saved, state.returnedAt, verdict, arrivedAfterMs, settings, nowMs);
  const { returnedAt } = range;
  let planned = range.range;
  const event = eventStep(state.calendar, given, verdict, settings.vacation.end, now);
  const running = range.runs || event.runs;
  // Of the Vacations that ended in this step or just before, those past their end date.
  const overAt = [
    ...(saved !== undefined && nowMs >= saved.until ? [range.endedAt] : []),
    ...(nowMs >= (given?.event?.until ?? Infinity) ? [event.endedAt] : []),
  ].reduce(latest, undefined);
  const forced = forceStep(state.forced, verdict, memo, running, overAt);
  const arrived = arrivedAfterMs !== undefined;
  const overruled = forced !== undefined || running;
  const arrivedAt = waitStep(state, verdict, arrived, overruled, settings, nowMs);

  // Somebody was home when an arrival that waited is lost sight of: the house is not empty since
  // before it. Empty again, it is as if nobody had come.
  if (empty) emptySince ??= nowMs;
  else if (
    arrivedAt === undefined &&
    (KNOWN.includes(verdict.reason) || state.arrivedAt !== undefined)
  ) {
    emptySince = undefined;
  }
  if (emptySince !== undefined) {
    emptySince = [range.endedAt, event.endedAt].reduce(latest, emptySince);
  }

  let { calendar } = event;
  // H24: the two minutes that a Vacation past its end stays for the valves are for one they hold.
  // They hold none that a Home suspended, and a Home cleared in that time must not bring it back.
  if (!running && suspendedOne(forced, overAt)) {
    if (nowMs >= (planned?.until ?? Infinity)) planned = undefined;
    if (calendar?.event !== undefined && nowMs >= calendar.event.until) {
      calendar = withoutEvent(calendar);
    }
  }
  const starts = eventStarts(calendar, verdict, emptySince, settings, nowMs);
  if (starts && calendar !== undefined) calendar = { ...calendar, startedAt: nowMs };
  const runs = running || starts;
  const byDate = settings.vacation.end === "arrival" ? undefined : overAt;
  let warmUntil = warmStep(state, verdict, memo, byDate, runs, nowMs);

  // The mode without the pause, from the one that a pause interrupted.
  const previous: ModeFound = state.paused ?? state;
  let found: ModeFound;
  if (forced !== undefined) found = { mode: forced.mode, reason: "forced" };
  else if (arrivedAt !== undefined) found = { mode: "away", reason: "presence" };
  else found = automaticMode(previous, verdict, emptySince, runs, warmUntil, settings, now);
  if (found.mode !== "home") warmUntil = undefined;

  // H2: the pause after an entry.
  let paused: HousePause | undefined =
    verdict.entered && empty ? { at: nowMs, ...found } : state.paused;
  const pauseEndsAt = pauseEnd(paused, settings);
  if (pauseEndsAt === undefined || nowMs >= pauseEndsAt || endsPause(verdict, memo)) {
    paused = undefined;
  }
  // The mode under the pause. Home for a lost link is no news: the one it interrupted may be back.
  let under = found;
  if (paused !== undefined && UNKNOWN.includes(verdict.reason) && found.mode === "home") {
    under = { mode: paused.mode, reason: paused.reason };
  }
  if (!mayPause(under, forced, range.runs, settings.vacation.end)) paused = undefined;
  const { mode, reason }: ModeFound =
    paused === undefined ? found : { mode: "home", reason: "near_home" };
  const since = mode === state.mode ? state.since : nowMs;

  // H14: the Away notice; it stands for the Away that a pause interrupts.
  let notifiedAt = state.notifiedAt;
  let notice: "notify" | "dismiss" | undefined;
  const awayMode = (paused === undefined ? found : under).mode;
  const awayStarts = found.mode === "away" && previous.mode !== "away";
  if (
    awayStarts &&
    found.reason === "presence" &&
    settings.away.notify &&
    notifiedAt === undefined
  ) {
    notice = "notify";
    notifiedAt = nowMs;
  } else if (awayMode !== "away" && notifiedAt !== undefined) {
    notice = "dismiss";
    notifiedAt = undefined;
  }

  const unchanged =
    mode === state.mode &&
    since === state.since &&
    reason === state.reason &&
    emptySince === state.emptySince &&
    sameMemo(presence, state.presence) &&
    forced === state.forced &&
    planned === state.planned &&
    notifiedAt === state.notifiedAt &&
    goneSince === state.goneSince &&
    arrivedAt === state.arrivedAt &&
    returnedAt === state.returnedAt &&
    paused === state.paused &&
    warmUntil === state.warmUntil &&
    calendar === state.calendar;
  if (unchanged) return { state, notice };
  return {
    state: {
      mode,
      since,
      reason,
      emptySince,
      presence,
      forced,
      planned,
      notifiedAt,
      goneSince,
      arrivedAt,
      returnedAt,
      paused,
      warmUntil,
      calendar,
    },
    notice,
  };
}

/**
 * The spans the week overlay flattens (H8, H9), the planned one first:
 * - the planned range from the moment it is saved until `until + SCHEDULE_SKEW_MS ≤ now`, unless
 *   the house is suspended (reason `keep_home`, or a forced `home`); with `arrival` it is open, as
 *   its end is not known, until the house step drops it;
 * - an event of the calendar from the start of its Vacation, with the same end and suspended as well;
 *   none before that, as the house may not be empty (H11). It lasts to the end of the event that
 *   takes its place, so that the valves have no gap between the two (H12);
 * - an open span from `since` while the mode is `vacation` and the reason is not `planned`.
 *
 * During a pause a span of the mode it interrupted starts at the end of the pause: the valves then
 * go back by themselves, and only today's day is written.
 */
export function vacationSpans(
  state: HouseState,
  settings: HouseModeSettings,
  nowMs: number,
): readonly VacationSpan[] {
  const spans: VacationSpan[] = [];
  const { planned, paused, calendar } = state;
  const { end } = settings.vacation;
  const pauseEndsAt = pauseEnd(paused, settings);
  const suspended = state.reason === "keep_home" || state.forced?.mode === "home";
  if (planned !== undefined && !suspended) {
    // No entry pauses a range with `date`: one that starts during a pause ends it.
    const from =
      end === "date" ? planned.from : Math.max(planned.from, pauseEndsAt ?? planned.from);
    if (end === "arrival") spans.push({ from, until: undefined });
    else if (from < planned.until && nowMs < planned.until + SCHEDULE_SKEW_MS) {
      spans.push({ from, until: planned.until });
    }
  }
  if (calendar?.event !== undefined && calendar.startedAt !== undefined && !suspended) {
    const until = vacationUntil(calendar.event, calendar);
    const from = Math.max(calendar.startedAt, pauseEndsAt ?? calendar.startedAt);
    if (end === "arrival") spans.push({ from, until: undefined });
    else if (from < until && nowMs < until + SCHEDULE_SKEW_MS) spans.push({ from, until });
  }
  const { mode, reason } = paused ?? state;
  if (mode === "vacation" && reason !== "planned") {
    spans.push({ from: pauseEndsAt ?? state.since, until: undefined });
  }
  return spans;
}

/*
 * The house step of 0.12.0 (`packages/core/src/house-mode.ts` at 64a868e), kept as it was: only its
 * imports are changed. `house-mode.test.ts` compares today's step with it while none of the later
 * settings is used. Do not bring it up to date. Below it stands what 0.12.0's `houseModeCommand` and
 * `vacationCommand` saved of the house.
 */
import { SCHEDULE_SKEW_MS } from "../../src/desired.ts";
import type { ForcedUntil, HouseMode, HouseModeSettings } from "../../src/model.ts";
import type { PresenceMemo, PresenceVerdict } from "../../src/presence.ts";

/** Why the house is in its mode (H6, H7). */
export type HouseReason =
  | "untracked"
  | "presence"
  | "keep_home"
  | "link_lost"
  | "no_report"
  | "forced"
  | "planned"
  | "after_away";

export const HOUSE_REASONS: readonly HouseReason[] = [
  "untracked",
  "presence",
  "keep_home",
  "link_lost",
  "no_report",
  "forced",
  "planned",
  "after_away",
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

/**
 * The house's saved mode (H5): the mode, since when (changed only by a change of mode) and why;
 * `emptySince` the instant the house last became empty by trackers; `presence` the presence step's
 * memo; the forced mode and the planned range, each undefined when none; `notifiedAt` the instant
 * the Away notice went out (undefined: none is shown).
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

/** Whether the planned range is running at `nowMs`: `from ≤ now < until`. */
export function plannedActive(planned: PlannedVacation | undefined, nowMs: number): boolean {
  return planned !== undefined && planned.from <= nowMs && nowMs < planned.until;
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
 * The automatic mode (H6) over the verdict, the state as stepped so far (`emptySince` and
 * `planned` already brought up to date) and the previous mode and reason.
 */
function automaticMode(
  previous: HouseState,
  verdict: PresenceVerdict,
  emptySince: number | undefined,
  planned: PlannedVacation | undefined,
  settings: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): Readonly<{ mode: HouseMode; reason: HouseReason }> {
  const nowMs = now.epochMilliseconds;
  // A held verdict has no reason of its own: Home keeps the previous one, but never `forced` once
  // the force is gone (this function runs only without a force).
  const kept = previous.mode === "home" && previous.reason !== "forced";
  const homeReason = REASON_OF[verdict.reason] ?? (kept ? previous.reason : "presence");
  // (1) A planned range, unless a keep-home entity suspends it (a forced home never gets here).
  if (plannedActive(planned, nowMs) && verdict.reason !== "keep_home") {
    return { mode: "vacation", reason: "planned" };
  }
  // (2) Untracked or occupied.
  if (!verdict.tracked || verdict.occupied || emptySince === undefined) {
    return { mode: "home", reason: homeReason };
  }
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

function sameMemo(a: PresenceMemo | undefined, b: PresenceMemo | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.occupied === b.occupied && a.unknownSince === b.unknownSince && a.lostAt === b.lostAt;
}

/**
 * One step of the house's mode (H5–H7, H14) over the presence verdict and the memo the presence
 * step returned (saved as `presence`):
 * - at the first verdict with the link back, `emptySince` continues through the loss unless a
 *   reporting tracker's home value changed at or after the loss, which moves it to that change if
 *   later (never earlier), and the memo's `lostAt` is cleared;
 * - `emptySince` is set when the house is empty by trackers and cleared by a verdict that says
 *   who is home;
 * - after a planned range's `until` the Away delay counts from `until`; the range is dropped once
 *   `until + SCHEDULE_SKEW_MS ≤ now`;
 * - a force by `change` ends when the occupied value differs from the one saved with it (not
 *   while a forced Home suspends an active range); a forced Home that suspends a range ends at
 *   the range's `until`;
 * - the mode is the force's, or the automatic one; `since` changes only with the mode;
 * - `notify` when Away starts by presence with `away.notify` on, `dismiss` when Away ends after a
 *   notice.
 *
 * Returns `state` itself when nothing changes.
 */
export function houseStep(
  state: HouseState,
  verdict: PresenceVerdict,
  memo: PresenceMemo | undefined,
  settings: HouseModeSettings,
  now: Temporal.ZonedDateTime,
): Readonly<{ state: HouseState; notice: "notify" | "dismiss" | undefined }> {
  const nowMs = now.epochMilliseconds;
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
  if (verdict.tracked && !verdict.occupied) emptySince ??= nowMs;
  else if (KNOWN.includes(verdict.reason)) emptySince = undefined;

  // The planned range: the Away delay counts from `until`, before the range is dropped.
  const saved = state.planned;
  if (saved !== undefined && nowMs >= saved.until && emptySince !== undefined) {
    emptySince = Math.max(emptySince, saved.until);
  }
  const planned =
    saved !== undefined && saved.until + SCHEDULE_SKEW_MS <= nowMs ? undefined : saved;

  // The force (H7).
  let forced = state.forced;
  if (
    forced?.rule === "change" &&
    KNOWN.includes(verdict.reason) &&
    verdict.occupied !== forced.occupied &&
    !(forced.mode === "home" && plannedActive(planned, nowMs))
  ) {
    forced = undefined;
  }
  if (
    forced?.mode === "home" &&
    saved !== undefined &&
    forced.at < saved.until &&
    nowMs >= saved.until
  ) {
    forced = undefined;
  }

  const { mode, reason } =
    forced === undefined
      ? automaticMode(state, verdict, emptySince, planned, settings, now)
      : { mode: forced.mode, reason: "forced" as const };
  const since = mode === state.mode ? state.since : nowMs;

  // H14: the Away notice.
  let notifiedAt = state.notifiedAt;
  let notice: "notify" | "dismiss" | undefined;
  if (mode === "away" && state.mode !== "away" && reason === "presence" && settings.away.notify) {
    notice = "notify";
    notifiedAt = nowMs;
  } else if (mode !== "away" && state.mode === "away" && notifiedAt !== undefined) {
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
    notifiedAt === state.notifiedAt;
  if (unchanged) return { state, notice };
  return {
    state: { mode, since, reason, emptySince, presence, forced, planned, notifiedAt },
    notice,
  };
}

/**
 * The spans the week overlay flattens (H8), the planned one first:
 * - the planned range from the moment it is saved until `until + SCHEDULE_SKEW_MS ≤ now`, unless
 *   the house is suspended (reason `keep_home`, or a forced `home`);
 * - an open span from `since` while the mode is `vacation` and the reason is not `planned`.
 */
export function vacationSpans(state: HouseState, nowMs: number): readonly VacationSpan[] {
  const spans: VacationSpan[] = [];
  const { planned } = state;
  const suspended = state.reason === "keep_home" || state.forced?.mode === "home";
  if (planned !== undefined && nowMs < planned.until + SCHEDULE_SKEW_MS && !suspended) {
    spans.push({ from: planned.from, until: planned.until });
  }
  if (state.mode === "vacation" && state.reason !== "planned") {
    spans.push({ from: state.since, until: undefined });
  }
  return spans;
}

/** The house 0.12.0's `houseModeCommand` saved. */
export function houseForced(house: HouseState, forced: ForcedMode | undefined): HouseState {
  return { ...house, forced };
}

/** The house 0.12.0's `vacationCommand` saved, for a range given in whole minutes. */
export function housePlanned(
  house: HouseState,
  range: PlannedVacation | undefined,
  nowMs: number,
): HouseState {
  const running = plannedActive(house.planned, nowMs) ? house.planned : undefined;
  const continues = running !== undefined && range !== undefined && range.from <= nowMs;
  const emptySince =
    running !== undefined && !continues && house.emptySince !== undefined
      ? Math.max(house.emptySince, nowMs)
      : house.emptySince;
  if (range === undefined) return { ...house, planned: undefined, emptySince };
  const from = continues ? running.from : Math.max(range.from, nowMs);
  return { ...house, planned: { from, until: range.until }, emptySince };
}

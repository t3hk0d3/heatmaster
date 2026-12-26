import { recorded, savedWeek, scheduledAuto, withWeek, withWritten } from "../adopt.ts";
import type { JudgedValve } from "../adopt.ts";
import { childLockStep } from "../child-lock.ts";
import type { ChildLockStep, LockEdit } from "../child-lock.ts";
import {
  differing,
  fitted,
  sameDayInKey,
  frostDesired,
  managedDesired,
  openWindowDesired,
  releaseDesired,
  SCHEDULE_SKEW_MS,
  savedPointValues,
  thermostatContext,
  thermostatDesired,
  thermostatWanted,
  weekKey,
  windowWanted,
} from "../desired.ts";
import type { Desired } from "../desired.ts";
import { FEED_LOST_AFTER_MS, pushDue, pushed, stopped, wantedSource } from "../feed.ts";
import type { ValveRecord } from "../ledger.ts";
import { mark, markByAge, markedReady, needsAsk, newValveMemory, since } from "../memory.ts";
import type { Mark, ValveMemory } from "../memory.ts";
import { WEEKDAYS } from "../model.ts";
import type { Config, HouseMode, Room, Weekday } from "../model.ts";
import { EDIT_GROUP_SETTLE_MS, VALVE_SILENT_AFTER_MS, liveness } from "../observation.ts";
import type { DeviceState, Liveness } from "../observation.ts";
import {
  charge,
  chargeAsk,
  chargeUncounted,
  dropDesired,
  mayAsk,
  maySpend,
  mayWrite,
  importBucket,
  importFreeAsk,
  noteDesired,
  spend,
} from "../pacing.ts";
import { AUTO_SETTLE_MS } from "../profiles/sonoff-trvzb.ts";
import { activePoint } from "../schedule.ts";
import type { FittedWeek, ResolvedWeek } from "../schedule.ts";
import { holdExempt } from "../season-hold.ts";
import { DAY_KEYS, isLockState, members, valueKey, valuesEqual } from "../settings.ts";
import type {
  Group,
  LockState,
  SensorSource,
  SettingKey,
  SettingValue,
  SettingValues,
  Toggle,
  ValveMode,
  ValveSpec,
} from "../settings.ts";
import {
  problemFeedLost,
  problemReleaseStalled,
  problemScheduleClamped,
  problemValveSilent,
} from "../status.ts";
import type { Problem } from "../status.ts";
import type { AdapterContext } from "../thermostat-adapter.ts";
import { SCHEDULE, SENT_KEPT, SENT_RETIRE_MS, sameWanted } from "../thermostat-rules.ts";
import type {
  SavedWeek,
  SentWrite,
  Thermostat,
  ThermostatSeen,
  ThermostatWanted,
  ValveExpectation,
} from "../thermostat.ts";
import { windowWatched } from "../window-room.ts";
import type { RoomPlan } from "./rooms.ts";
import { isObservable, linkUp, transportOf, transportUsable } from "./world.ts";
import type { DeviceView, Effect, Selection, World } from "./world.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** How long a releasing valve must stay equal to its originals (*provisional*). */
export const RELEASE_HOLD_MS = 15 * MINUTE_MS;
/** A release older than this is a problem. */
export const RELEASE_STALLED_AFTER_MS = 6 * HOUR_MS;

/** No write is recorded for the group's current desired value (`noteDesired` empties them). */
function unwritten(vm: ValveMemory, group: Group): boolean {
  return (vm.groups[group]?.writes.length ?? 0) === 0;
}

function writeOnly(spec: ValveSpec, group: Group): boolean {
  return spec.groups.some((gs) => gs.group === group && gs.evidence === "none");
}

/** The valve's days are read back from its own schedule group (the TRV-ZBT's group 3, M24). */
export function readBack(spec: ValveSpec): boolean {
  return spec.groups.some((gs) => gs.group === "schedule" && gs.readable);
}

/**
 * A valve whose days are read back, heard since the start, names an edit group other than its own
 * schedule group (M24: after a Zigbee2MQTT restart it answers edit group 1). Its days are not its
 * own group's until the edit group is written back.
 */
function editGroupWrong(spec: ValveSpec, state: DeviceState | undefined): boolean {
  const named = state?.readings.editGroup;
  return (
    readBack(spec) &&
    spec.scheduleGroup !== undefined &&
    state?.heardAt !== undefined &&
    named !== undefined &&
    named !== spec.scheduleGroup
  );
}

/**
 * Less than `EDIT_GROUP_SETTLE_MS` has passed since a write of the read-back schedule or a change
 * of the edit group: an answer now may still carry the previous group's days or Zigbee2MQTT's
 * cache, so no day is asked yet. The write's time is the last recorded schedule write, or the
 * mark's, so a fresh mark (a resend) does not cut the settle short.
 */
function daysSettling(
  spec: ValveSpec,
  vm: ValveMemory,
  state: DeviceState | undefined,
  nowMs: number,
): boolean {
  if (!readBack(spec)) return false;
  const recent = (at: number | undefined): boolean =>
    at !== undefined && since(at, nowMs) < EDIT_GROUP_SETTLE_MS;
  const schedule = vm.groups.schedule;
  const writes = (schedule?.writes ?? []).map((w) => w.at);
  return (
    writes.some(recent) || recent(schedule?.mark?.writtenAt) || recent(state?.editGroupChangedAt)
  );
}

/**
 * Whether a refresh also asks for the days: for a managed valve whose days are read back, while its
 * schedule is marked (a start, an age, a resend, or a day write waiting for its answer) or a day is
 * unknown; never while the edit group is wrong or settling. A thermostat ask alone (R4) asks none.
 */
function asksDays(
  spec: ValveSpec,
  vm: ValveMemory,
  state: DeviceState | undefined,
  managed: boolean,
  nowMs: number,
): boolean {
  if (!managed || !readBack(spec)) return false;
  if (editGroupWrong(spec, state) || daysSettling(spec, vm, state, nowMs)) return false;
  const unknown = members("schedule").some((key) => state?.values[key] === undefined);
  return vm.groups.schedule?.mark !== undefined || unknown;
}

/** The valve shows every day of `days`, read back from its own schedule group. */
function daysShown(spec: ValveSpec, state: DeviceState, days: ResolvedWeek): boolean {
  if (editGroupWrong(spec, state)) return false;
  return WEEKDAYS.every((weekday) => {
    const key = DAY_KEYS[weekday];
    const observed = state.values[key];
    return observed !== undefined && valuesEqual(key, observed, days[weekday]);
  });
}

/**
 * The schedule has no mark and, when it is write-only, a write is recorded for its current
 * desired value; when its days are read back, the valve shows every day of `days` (its fitted
 * week). `vm` must already have noted that value.
 */
function scheduleTrusted(
  vm: ValveMemory,
  spec: ValveSpec,
  state: DeviceState | undefined,
  days: ResolvedWeek,
): boolean {
  if (vm.groups.schedule?.mark !== undefined) return false;
  if (readBack(spec)) return state !== undefined && daysShown(spec, state, days);
  return !writeOnly(spec, "schedule") || !unwritten(vm, "schedule");
}

/**
 * Where the schedule is write-only, nothing shows that it took except a message heard after its
 * last write. Where its days are read back, the valve shows every day of `days` (its fitted week)
 * and no day write waits for its answer: until the answer to a day ask after the settle, a
 * message's days do not tell whether the write landed (S12a, M24 e). Elsewhere the observed days
 * already said so.
 */
export function scheduleHeard(
  vm: ValveMemory,
  spec: ValveSpec,
  state: DeviceState,
  days: ResolvedWeek,
): boolean {
  if (readBack(spec)) {
    return vm.groups.schedule?.mark?.writtenAt === undefined && daysShown(spec, state, days);
  }
  if (!writeOnly(spec, "schedule")) return true;
  const writes = vm.groups.schedule?.writes ?? [];
  if (writes.length === 0 || state.heardAt === undefined) return false;
  return state.heardAt > Math.max(...writes.map((w) => w.at));
}

/**
 * The week a valve is known to run (R23): its fitted week while the schedule is trusted and heard
 * and, on a model with a schedule group, while the valve shows that group active; otherwise
 * undefined. Where the days are read back, that is while the schedule is unmarked and every day
 * the valve shows equals the fitted week's. `vm` must already have noted this tick's desired
 * schedule values.
 */
export function confirmedWeek(
  spec: ValveSpec,
  vm: ValveMemory,
  state: DeviceState | undefined,
  fittedWeek: ResolvedWeek,
): ResolvedWeek | undefined {
  if (
    state === undefined ||
    !scheduleTrusted(vm, spec, state, fittedWeek) ||
    !scheduleHeard(vm, spec, state, fittedWeek)
  ) {
    return undefined;
  }
  if (spec.scheduleGroup !== undefined && state.values.active_group !== spec.scheduleGroup) {
    return undefined;
  }
  return fittedWeek;
}

/**
 * Groups in the spec's order; see the task's candidate rule. A marked group, and an atomic group
 * with a differing key, carry every desired member. Pacing is not considered. `thermostatMatches`
 * is the adapter's verdict for a managed valve (R24): when it is given, the `thermostat` group
 * differs exactly when it is false; undefined compares the group key by key (R25). A schedule whose
 * days are read back is never sent whole: no day is selected while a day write waits for its
 * answer (S12a), nor while the schedule is marked and a desired day is unknown; otherwise only the
 * differing days are.
 */
export function candidates(
  spec: ValveSpec,
  desired: Desired,
  state: DeviceState,
  vm: ValveMemory,
  anyMarkReady = false,
  thermostatMatches?: boolean,
): readonly Selection[] {
  const result: Selection[] = [];
  const differs = new Set(differing(desired, state));
  for (const gs of spec.groups) {
    const keys = members(gs.group).filter((key) => desired[key] !== undefined);
    if (keys.length === 0) continue;
    if (gs.group === "schedule" && gs.readable) {
      const m = vm.groups.schedule?.mark;
      if (m?.writtenAt !== undefined) continue;
      if (m !== undefined && keys.some((key) => state.values[key] === undefined)) continue;
    }
    // A write-only group's observed keys are never compared: it differs until a write is recorded.
    let diff: readonly SettingKey[];
    if (gs.evidence === "none") diff = unwritten(vm, gs.group) ? keys : [];
    else if (gs.group === "thermostat" && thermostatMatches !== undefined) {
      diff = thermostatMatches ? [] : keys;
    } else diff = keys.filter((key) => differs.has(key));
    const marked = !gs.readable && vm.groups[gs.group]?.mark !== undefined;
    const ready = marked && (anyMarkReady || markedReady(vm, spec, gs.group, state.heardAt));
    if (diff.length === 0 && !ready) continue;
    const whole = marked || (gs.atomic && diff.length > 0);
    result.push({
      group: gs.group,
      values: valuesOf(desired, whole ? keys : diff),
      differed: diff.length > 0,
      marked,
    });
  }
  return result;
}

function valuesOf(desired: Desired, keys: readonly SettingKey[]): SettingValues {
  const values: Partial<Record<SettingKey, SettingValue>> = {};
  for (const key of keys) {
    const wanted = desired[key];
    if (wanted !== undefined) values[key] = wanted.value;
  }
  return values;
}

// One valve --------------------------------------------------------------------------------------

/**
 * `houseMode` is the house's mode after its step; undefined when it did not step. `seen` is
 * `presenceSight`'s.
 */
export type Context = Readonly<{
  world: World;
  nowMs: number;
  held: boolean;
  config: Config | undefined;
  houseMode: HouseMode | undefined;
  seen: boolean;
}>;

/**
 * A managed valve of a planned room as judged, its expectation after judging, and whether its
 * schedule group is marked to be written again (its new week did not land).
 */
export type ValveThermostat = Readonly<{
  judged: JudgedValve;
  expectation: ValveExpectation;
  resend: boolean;
}>;

/**
 * `expectation`: the valve's expectation after the tick (undefined: not judged).
 * `openWindowOriginal`: the `open_window` value to record as the valve's original, when this
 * tick writes the key for the first time (W8). `lockEdit`: what to do with the valve's `child_lock`
 * original (C3, C4).
 */
type ValveRun = Readonly<{
  vm: ValveMemory;
  expectation: ValveExpectation | undefined;
  openWindowOriginal: Toggle | undefined;
  lockEdit: LockEdit;
  push: Effect | undefined;
  action: Effect | undefined;
  finished: boolean;
  live: Liveness;
  verified: boolean;
  pending: boolean;
  /** This tick wanted to write the valve and pacing refused it (no token, backoff or spacing). */
  budgetRefused: boolean;
  target: number | undefined;
  /** What the schedule check needs of the valve; undefined while it is not observed (plan 4b). */
  schedule: ScheduleSight | undefined;
  problems: readonly Problem[];
}>;

/**
 * A managed valve of a planned room as the schedule check sees it: the week it holds (the fitted
 * one), what it shows and when it was heard, the value its week has now, and whether the check
 * may judge it at all (`judged`, see `scheduleSightOf`).
 */
export type ScheduleSight = Readonly<{
  days: ResolvedWeek;
  heardAt: number | undefined;
  seen: ThermostatSeen;
  expected: number;
  judged: boolean;
  /** A write grace runs: the report may be an echo, so the point waits for a later tick. */
  deferred: boolean;
  /** The newest message was not the valve's own (an echo): its values are not trusted. */
  echo: boolean;
  /** The newest schedule write to the valve: the points it carries are excused for a while. */
  scheduleWrittenAt: number | undefined;
}>;

/** The desired value keys of one group, joined in member order. */
function desiredKeyOf(desired: Desired, group: Group): string | undefined {
  const keys = members(group).filter((key) => desired[key] !== undefined);
  if (keys.length === 0) return undefined;
  return keys
    .map((key) => {
      const wanted = desired[key];
      return wanted === undefined ? "" : valueKey(key, wanted.value);
    })
    .join("|");
}

function hasDesired(desired: Desired, group: Group): boolean {
  return members(group).some((key) => desired[key] !== undefined);
}

/** `noteDesired` for every group of the spec that has a desired key. */
export function noteAll(vm: ValveMemory, spec: ValveSpec, desired: Desired): ValveMemory {
  let noted = vm;
  for (const gs of spec.groups) {
    const key = desiredKeyOf(desired, gs.group);
    if (key !== undefined) noted = noteDesired(noted, gs.group, key);
  }
  return noted;
}

/**
 * `managedDesired` with `scheduleTrusted` taken from `vm` once the days are noted, so a changed
 * week counts as unwritten. Returns the desired values and the memory with all of them noted.
 */
export function managedFor(
  spec: ValveSpec,
  week: ResolvedWeek,
  state: DeviceState | undefined,
  source: SensorSource | undefined,
  vm: ValveMemory,
): [Desired, ValveMemory] {
  const days = noteAll(vm, spec, managedDesired(spec, week, state, source, false));
  const trusted = scheduleTrusted(days, spec, state, fitted(week, spec).days);
  const desired = managedDesired(spec, week, state, source, trusted);
  return [desired, noteAll(days, spec, desired)];
}

const MODES: readonly ValveMode[] = ["off", "auto", "heat"];

/** The mode and setpoint the valve shows. */
function seenOf(state: DeviceState): ThermostatSeen {
  const { system_mode: mode, setpoint } = state.values;
  return {
    mode: MODES.find((m) => m === mode),
    setpoint: typeof setpoint === "number" ? setpoint : undefined,
  };
}

/** The valve is seen with another schedule group active than the one Heatmaster owns. */
function otherGroupActive(spec: ValveSpec, state: DeviceState | undefined): boolean {
  const active = state?.values.active_group;
  return spec.scheduleGroup !== undefined && active !== undefined && active !== spec.scheduleGroup;
}

/** The saved week, unless the valve is seen with another schedule group active (R23). */
function usableSavedWeek(
  spec: ValveSpec,
  state: DeviceState | undefined,
  saved: SavedWeek | undefined,
): SavedWeek | undefined {
  return otherGroupActive(spec, state) ? undefined : saved;
}

/** A fitted week as its key and its temperatures, as a valve's expectation keeps it (R23). */
function savedOf(days: ResolvedWeek): SavedWeek {
  const values = new Set(WEEKDAYS.flatMap((day) => days[day].map((point) => point.temperature)));
  return { key: weekKey(days), values: [...values].sort((a, b) => a - b) };
}

/** A valve that has shown nothing. */
const NOTHING_SEEN: ThermostatSeen = { mode: undefined, setpoint: undefined };

/** The weekday of `now`. */
function weekdayOf(now: Temporal.ZonedDateTime): Weekday {
  return WEEKDAYS[now.dayOfWeek - 1] ?? "mon";
}

/** The values of today's slot of `days` from the point in force at `now` on. */
function todayValues(days: ResolvedWeek, now: Temporal.ZonedDateTime): ReadonlySet<number> {
  const time = now.toPlainTime();
  const later = days[weekdayOf(now)]
    .filter((point) => Temporal.PlainTime.compare(point.time, time) > 0)
    .map((point) => point.temperature);
  return new Set([activePoint(days, now).temperature, ...later]);
}

/**
 * The valve's today's day must be held for `days`' today (H10): a day write that carried today's
 * day waits for its answer, or the valve's last confirmed week is known and its today's day differs
 * from `days`'. A week that is not known (after a start, before the TRV-ZBT's days are read back)
 * holds nothing: the valve runs its own day until the answer or the write lands (fail warm).
 * - Where the days are read back, a pending write carried today unless the week last confirmed on
 *   the valve (`saved`, its expectation's week) already holds `days`' today (S12a; a write of
 *   another slot, H9's at 23:00 and 00:02, does not). Otherwise the valve's own read-back today,
 *   while its edit group is its own, is the known day; else `saved`'s. A valve running another
 *   group runs none of these.
 * - Where the days are write-only, a write carries the whole week: one recorded and not yet heard
 *   is pending, a confirmed week (`confirmedWeek`) is `days`, and otherwise `saved` is the known
 *   week.
 */
function todayHeld(
  spec: ValveSpec,
  vm: ValveMemory,
  state: DeviceState | undefined,
  days: ResolvedWeek,
  saved: SavedWeek | undefined,
  now: Temporal.ZonedDateTime,
): boolean {
  const weekday = weekdayOf(now);
  const savedDiffers = saved !== undefined && !sameDayInKey(saved.key, days, weekday);
  if (writeOnly(spec, "schedule")) {
    if (confirmedWeek(spec, vm, state, days) !== undefined) return false;
    const writes = (vm.groups.schedule?.writes ?? []).map((w) => w.at);
    const heardAt = state?.heardAt;
    const pending = writes.length > 0 && (heardAt === undefined || heardAt <= Math.max(...writes));
    return pending || savedDiffers;
  }
  if (otherGroupActive(spec, state)) return true;
  const pending = readBack(spec) && vm.groups.schedule?.mark?.writtenAt !== undefined;
  if (pending && (saved === undefined || savedDiffers)) return true;
  const key = DAY_KEYS[weekday];
  const observed = editGroupWrong(spec, state) ? undefined : state?.values[key];
  if (observed !== undefined) return !valuesEqual(key, observed, days[weekday]);
  return savedDiffers;
}

/**
 * A managed valve of a planned room as it is judged (R4): what it shows, what its adapter is told
 * of its week (R18, R23) and its confirmed week as a key and values (undefined while unconfirmed).
 * `vm` must already have noted this tick's desired schedule values. The expectation's saved week
 * counts only when it was kept for this room. The weeks the valve may still run instead of the
 * desired one are its previous week and a saved week of another key; their points near its
 * `heardAt` are `previousPoints`. The points near `heardAt` of the week last written to it, when
 * that is the desired week, are `writtenPoints`: it may run that week before a message confirms it.
 * While the room is in Vacation the adapter's week values are today's overlaid slot from now on
 * (`todayValues`, H12); the saved week keeps the whole week's. The adapter is also told how long
 * after the newest thermostat and schedule writes the report was heard (`afterWrite`).
 */
export function judgedValve(
  valveId: string,
  spec: ValveSpec,
  plan: RoomPlan,
  state: DeviceState | undefined,
  vm: ValveMemory,
  expectation: ValveExpectation | undefined,
  now: Temporal.ZonedDateTime,
): JudgedValve {
  const days = fitted(plan.week, spec).days;
  const saved = expectation?.roomId === plan.room.id ? expectation.week : undefined;
  const confirmed = confirmedWeek(spec, vm, state, days);
  const key = weekKey(days);
  const heardAt = state?.heardAt;
  const context: AdapterContext = {
    ...thermostatContext(spec, confirmed, usableSavedWeek(spec, state, saved), days, heardAt, now),
    afterThermostatWriteMs: afterWrite(
      heardAt,
      newestWrite(vm, "thermostat", expectation?.sent[0]?.at),
    ),
    afterScheduleWriteMs: afterWrite(heardAt, newestWrite(vm, "schedule", undefined)),
    newestHeard: newestHeard(state),
  };
  const values = context.weekValues;
  // H12: in Vacation only today's overlaid slot from now on counts as the valve's week, so a knob
  // turned to a value of the normal week is seen as a change.
  const ctx: AdapterContext =
    plan.house.mode === "vacation" && values !== undefined
      ? { ...context, weekValues: todayValues(days, now) }
      : context;
  const week =
    confirmed === undefined || values === undefined
      ? undefined
      : { key, values: [...values].sort((a, b) => a - b) };
  const previous = expectation?.roomId === plan.room.id ? expectation.previous : undefined;
  const written = expectation?.roomId === plan.room.id ? expectation.written : undefined;
  const others = [previous, saved?.key === key ? undefined : saved].flatMap((w) =>
    w === undefined ? [] : [w],
  );
  return {
    valveId,
    spec,
    seen: state === undefined ? NOTHING_SEEN : seenOf(state),
    heardAt: state?.heardAt,
    expectation,
    ctx,
    week,
    previousPoints: otherGroupActive(spec, state)
      ? undefined
      : savedPointValues(spec, others, state?.heardAt, now.timeZoneId),
    writtenPoints:
      otherGroupActive(spec, state) || written?.key !== key
        ? undefined
        : savedPointValues(spec, [written], state?.heardAt, now.timeZoneId),
  };
}

/**
 * The instant of the newest write of `group` recorded in the valve's memory, or `sentAt` (a write
 * the expectation keeps, which outlives the memory across a restart) when that is newer.
 */
function newestWrite(
  vm: ValveMemory,
  group: Group,
  sentAt: number | undefined,
): number | undefined {
  const times = (vm.groups[group]?.writes ?? []).map((w) => w.at);
  if (sentAt !== undefined) times.push(sentAt);
  return times.length === 0 ? undefined : Math.max(...times);
}

/** The newest message about the valve was heard from it: no echo or replay arrived after it. */
function newestHeard(state: DeviceState | undefined): boolean {
  const { heardAt, messageAt } = state ?? { heardAt: undefined, messageAt: undefined };
  return heardAt === undefined || messageAt === undefined || messageAt <= heardAt;
}

/** How long after `writtenAt` a report heard at `heardAt` was heard; undefined without either. */
function afterWrite(
  heardAt: number | undefined,
  writtenAt: number | undefined,
): number | undefined {
  return heardAt === undefined || writtenAt === undefined ? undefined : heardAt - writtenAt;
}

/** The week the valve's expectation saved for the room (R23), undefined for another room's. */
function savedOfRoom(judged: JudgedValve, plan: RoomPlan): SavedWeek | undefined {
  const e = judged.expectation;
  return e?.roomId === plan.room.id ? e.week : undefined;
}

/**
 * The thermostat a room's valves follow: in Vacation an override that is not exempt (a change
 * saved under `ignore`) is followed as the schedule on the overlaid week (H12); otherwise the
 * room's own.
 */
function followed(plan: RoomPlan, thermostat: Thermostat): Thermostat {
  const { mode, hold } = plan.house;
  if (mode !== "vacation" || hold === undefined || thermostat.kind !== "override") {
    return thermostat;
  }
  return holdExempt(thermostat, hold, plan.room.houseModeChange) ? thermostat : SCHEDULE;
}

/**
 * What a managed valve of a planned room is wanted at for the room's state: its frost protection,
 * always; and, while the state is readable, its mode and setpoint (`wanted`) with the adapter's
 * verdict on what it shows (`matches`, undefined without a state) and, where it does not match,
 * the adapter's `correction`, written in place of `wanted` (`forWrite`). While the room's opening
 * holds its valves, the mode and setpoint are the window's (W3); else, while the season's hold
 * holds them, the hold's (S7); else, while the Away hold holds them, `frost_heat` at the Away °C
 * (D1); otherwise the thermostat's (`followed`). In Vacation a valve that follows the schedule and
 * whose today's day must be held for the overlaid one (`todayHeld`, `vm` having noted this tick's
 * days) is held the same way at the Vacation °C (H10).
 */
export function thermostatPart(
  spec: ValveSpec,
  plan: RoomPlan,
  judged: JudgedValve | undefined,
  state: DeviceState | undefined,
  vm: ValveMemory,
  now: Temporal.ZonedDateTime,
): Readonly<{
  desired: Desired;
  wanted: ThermostatWanted | undefined;
  matches: boolean | undefined;
  correction: ThermostatWanted | undefined;
}> {
  const frost = frostDesired(spec, plan.frost);
  if (plan.thermostat === undefined || judged === undefined) {
    return { desired: frost, wanted: undefined, matches: undefined, correction: undefined };
  }
  const { window, season, house } = plan;
  const thermostat = followed(plan, plan.thermostat);
  const days = (): ResolvedWeek => fitted(plan.week, spec).days;
  let wanted: ThermostatWanted;
  if (window.holdsValves) wanted = windowWanted(spec, window.sense.settings.action, window.celsius);
  else if (season.holdsValves) wanted = windowWanted(spec, season.settings.action, season.celsius);
  else if (house.holdsValves) wanted = windowWanted(spec, "frost_heat", house.celsius);
  else if (
    house.mode === "vacation" &&
    thermostat.kind === "schedule" &&
    todayHeld(spec, vm, state, days(), savedOfRoom(judged, plan), now)
  ) {
    wanted = windowWanted(spec, "frost_heat", house.celsius);
  } else wanted = thermostatWanted(spec, thermostat, judged.ctx);
  const matches =
    state === undefined ? undefined : spec.thermostat.matches(wanted, judged.seen, judged.ctx);
  return {
    desired: { ...frost, ...thermostatDesired(wanted) },
    wanted,
    matches,
    correction:
      matches === false ? spec.thermostat.correction(wanted, judged.seen, judged.ctx) : undefined,
  };
}

/**
 * The valve shows the correction last written to it (`vm.correction`), so a thermostat write now
 * completes that correction.
 */
function completesCorrection(
  spec: ValveSpec,
  vm: ValveMemory,
  judged: JudgedValve | undefined,
): boolean {
  const last = vm.correction;
  return (
    last !== undefined &&
    judged !== undefined &&
    spec.thermostat.matches(last, judged.seen, judged.ctx)
  );
}

/**
 * The desired values a write carries: `desired`, with the thermostat group's taken from the
 * adapter's `correction` when there is one. Only the write changes: the group's desired key stays
 * the wanted state's, so its writes count toward `setting_not_holding` as one value.
 */
export function forWrite(desired: Desired, correction: ThermostatWanted | undefined): Desired {
  return correction === undefined ? desired : { ...desired, ...thermostatDesired(correction) };
}

/**
 * The valve's own open-window detection as its room wants it (`openWindowDesired`, W15). A record
 * without an `open_window` original (a valve joined before plan 3b) gets one at the first write
 * (W8): until the valve shows the key, nothing is wanted.
 */
export function openWindowFor(
  spec: ValveSpec,
  record: ValveRecord | undefined,
  room: Room,
  state: DeviceState | undefined,
): Desired {
  const desired = openWindowDesired(spec, record, windowWatched(room), room.window.valveDetection);
  if (desired.open_window === undefined || record?.originals.open_window !== undefined) {
    return desired;
  }
  return state?.values.open_window === undefined ? {} : desired;
}

/** The lock the valve shows, as `state` holds it. */
export function lockOf(state: DeviceState | undefined): LockState | undefined {
  const shown = state?.values.child_lock;
  return isLockState(shown) ? shown : undefined;
}

/**
 * A managed valve's child lock under its room's policy (`childLockStep`). A valve that is not
 * listed or not observed shows nothing.
 */
export function childLockFor(
  room: Room,
  houseMode: HouseMode | undefined,
  seen: boolean,
  view: DeviceView | undefined,
  record: ValveRecord | undefined,
): ChildLockStep {
  const shown = view !== undefined && isObservable(view) ? lockOf(view.state) : undefined;
  const original = record?.originals.child_lock;
  return childLockStep(
    room.childLock,
    houseMode,
    seen,
    shown,
    isLockState(original) ? original : undefined,
  );
}

export function childLockDesired(step: ChildLockStep | undefined): Desired {
  return step?.wanted === undefined
    ? {}
    : { child_lock: { value: step.wanted, reason: "child_lock" } };
}

/**
 * The expectation once the valve matches `wanted` (R22): the wanted state is confirmed, with the
 * setpoint it shows recorded and its week saved (`recorded`, `savedWeek`). Between two scheduled
 * `auto` states it is not replaced: (a) while no week values are known the shown setpoint is
 * recorded; (b) a recorded setpoint that is no value of the confirmed week becomes the shown one;
 * (c) a confirmed week with another key is saved. `e` itself when nothing changes.
 */
function matched(
  judged: JudgedValve,
  e: ValveExpectation,
  wanted: ThermostatWanted,
): ValveExpectation {
  const confirmed = e.confirmed;
  const { seen, ctx, week } = judged;
  if (confirmed !== undefined && scheduledAuto(confirmed) && scheduledAuto(wanted)) {
    let setpoint = confirmed.setpoint;
    if (ctx.weekValues === undefined) setpoint = seen.setpoint;
    else if (week !== undefined && setpoint !== undefined && !week.values.includes(setpoint)) {
      setpoint = seen.setpoint;
    }
    const weekly = week === undefined ? e : withWeek(e, week);
    if (setpoint === confirmed.setpoint) return weekly;
    return { ...weekly, confirmed: { ...confirmed, setpoint } };
  }
  const next = recorded(wanted, judged);
  const weekly = withWeek(e, savedWeek(wanted, e, judged));
  if (confirmed !== undefined && sameWanted(confirmed, next)) return weekly;
  return { ...weekly, confirmed: next };
}

/**
 * The expectation after the tick: confirmed where the valve matches `wanted`, and, when the tick
 * publishes the thermostat group to it, the state it carries (`published`: `wanted` or the
 * adapter's correction) first in `sent` (an equal one dropped, at most `SENT_KEPT`) with what the
 * valve showed, so the valve showing it is Heatmaster's own doing.
 */
function nextExpectation(
  judged: JudgedValve,
  e: ValveExpectation,
  wanted: ThermostatWanted,
  matches: boolean | undefined,
  published: ThermostatWanted | undefined,
  nowMs: number,
): ValveExpectation {
  const next = matches === true ? matched(judged, e, wanted) : e;
  if (published === undefined) return next;
  const write: SentWrite = { wanted: published, at: nowMs, from: judged.seen };
  const sent = [write, ...next.sent.filter((s) => !sameWanted(s.wanted, published))];
  return { ...next, sent: sent.slice(0, SENT_KEPT) };
}

/**
 * The newest sent write is unconfirmed `SENT_RETIRE_MS` after it was sent, the valve was not
 * heard since then, and it was not asked since then (R4, one ask per write).
 */
function writeUnheard(
  e: ValveExpectation,
  heardAt: number | undefined,
  asks: readonly number[],
  nowMs: number,
): boolean {
  const newest = e.sent[0];
  if (newest === undefined) return false;
  const due = newest.at + SENT_RETIRE_MS;
  return nowMs >= due && (heardAt === undefined || heardAt < due) && !asks.some((at) => at >= due);
}

/**
 * A managed valve's target: its wanted setpoint, or the schedule's value while it is wanted in
 * `auto` without one, or while no state is readable.
 */
function valveTarget(
  wanted: ThermostatWanted | undefined,
  scheduled: number | undefined,
): number | undefined {
  if (wanted === undefined) return scheduled;
  return wanted.setpoint ?? (wanted.mode === "auto" ? scheduled : undefined);
}

function withFeedLost(vm: ValveMemory, state: DeviceState | undefined, nowMs: number): ValveMemory {
  const lost = vm.feedAt !== undefined && state?.readings.feedLost === true;
  return { ...vm, feedLostSince: lost ? (vm.feedLostSince ?? nowMs) : undefined };
}

/**
 * Whether a push went out since the valve's feed was lost (F5): until one has, a lost feed pushes
 * as soon as the feed's spacing allows.
 */
function pushedSinceLost(vm: ValveMemory): boolean {
  return (
    vm.feedLostSince !== undefined &&
    vm.lastPushAt !== undefined &&
    vm.lastPushAt >= vm.feedLostSince
  );
}

export function valveLiveness(
  world: World,
  valveId: string,
  state: DeviceState | undefined,
  nowMs: number,
): Liveness {
  if (!linkUp(world, transportOf(valveId)) || state === undefined) return "unknown";
  return liveness(state, nowMs, VALVE_SILENT_AFTER_MS);
}

/** A valve's first memory: with the bucket the world says it starts with, when it says. */
export function startMemory(world: World, valveId: string, spec: ValveSpec): ValveMemory {
  const nowMs = world.now.epochMilliseconds;
  const fresh = newValveMemory(spec, nowMs);
  const buckets = world.buckets;
  if (buckets === undefined) return fresh;
  const filled = importBucket(fresh, buckets.stamps.get(valveId) ?? buckets.fallback, nowMs);
  const freeAskAt = buckets.freeAsks?.get(valveId) ?? buckets.freeAskFallback;
  return importFreeAsk(filled, freeAskAt, nowMs);
}

/**
 * Runs a managed or releasing valve that has a spec (and, when managed, a planned room).
 * `thermostat` is the managed valve's judging, undefined while the state file is unreadable.
 */
export function runValve(
  ctx: Context,
  valveId: string,
  kind: "managed" | "releasing",
  view: DeviceView,
  spec: ValveSpec,
  plan: RoomPlan | undefined,
  thermostat: ValveThermostat | undefined,
): ValveRun {
  const { world, nowMs, held } = ctx;
  const state = view.state;
  const live: Liveness = valveLiveness(world, valveId, state, nowMs);
  let vm = markByAge(
    world.memory.valves.get(valveId) ?? startMemory(world, valveId, spec),
    spec,
    nowMs,
  );
  vm = kind === "managed" ? { ...vm, equalSince: undefined } : { ...vm, nudgeDue: false };
  // The valve still runs the week it ran before: its schedule is written again in full, or, where
  // its days are read back, asked for.
  if (thermostat?.resend === true) vm = mark(vm, ["schedule"], nowMs);
  const canRead = transportUsable(world, view, valveId) && live !== "silent";
  const canAct = canRead && !held;
  const readable = spec.groups.some((g) => g.readable);
  const problems: Problem[] = [];
  if (live === "silent") problems.push(problemValveSilent(valveId));

  const week: FittedWeek | undefined = plan === undefined ? undefined : fitted(plan.week, spec);
  const scheduled = week === undefined ? undefined : activePoint(week.days, world.now).temperature;
  const managedPlan = kind === "managed" ? plan : undefined;
  if (week?.clamped === true) {
    problems.push(problemScheduleClamped(valveId, spec.minTemp, spec.maxTemp));
  }
  const orderedAt = kind === "releasing" ? ctx.world.stored?.releasing.get(valveId) : undefined;
  if (orderedAt !== undefined && nowMs - orderedAt > RELEASE_STALLED_AFTER_MS) {
    problems.push(problemReleaseStalled(valveId));
  }

  // Only an ask for the days answers a read-back schedule's mark.
  const ask = (days: boolean): Effect => {
    const scheduleMark = vm.groups.schedule?.mark;
    vm = chargeAsk(vm, spec, nowMs);
    if (!days && readBack(spec)) vm = withMark(vm, "schedule", scheduleMark);
    return { kind: "refresh", valveId, days };
  };
  const managedDays = managedPlan !== undefined && week !== undefined;

  const record = world.ledger?.records.get(valveId);
  const lock =
    managedPlan === undefined
      ? undefined
      : childLockFor(managedPlan.room, ctx.houseMode, ctx.seen, view, record);
  const lockEdit: LockEdit = lock?.edit ?? { kind: "keep" };
  const released: Desired =
    kind === "releasing" && record !== undefined ? releaseDesired(spec, record) : {};
  // A lock nobody wants any more cannot fail to hold.
  if (lock?.wanted === undefined && released.child_lock === undefined) {
    vm = dropDesired(vm, "child_lock");
  }

  if (!isObservable(view) || state === undefined) {
    const days = asksDays(spec, vm, state, managedDays, nowMs);
    const action = canRead && readable && mayAsk(vm, nowMs) ? ask(days) : undefined;
    const part =
      managedPlan === undefined || week === undefined
        ? undefined
        : thermostatPart(spec, managedPlan, thermostat?.judged, state, vm, world.now);
    // A release counts its hold only while the valve is observed.
    if (kind === "releasing") vm = { ...vm, equalSince: undefined };
    vm = withFeedLost(vm, state, nowMs);
    return {
      vm,
      expectation: thermostat?.expectation,
      openWindowOriginal: undefined,
      lockEdit,
      push: undefined,
      action,
      finished: false,
      live,
      verified: false,
      pending: false,
      budgetRefused: false,
      target: managedPlan === undefined ? undefined : valveTarget(part?.wanted, scheduled),
      // A valve that is only briefly not observed keeps its check, judged at nothing.
      schedule:
        managedPlan === undefined || week === undefined || scheduled === undefined
          ? undefined
          : {
              days: week.days,
              heardAt: state?.heardAt,
              seen: state === undefined ? NOTHING_SEEN : seenOf(state),
              expected: scheduled,
              judged: false,
              deferred: false,
              echo: false,
              scheduleWrittenAt: undefined,
            },
      problems,
    };
  }

  let desired: Desired = {};
  let wanted: ThermostatWanted | undefined;
  let matches: boolean | undefined;
  let correction: ThermostatWanted | undefined;
  if (managedPlan !== undefined && week !== undefined) {
    const source = spec.externalSensor
      ? wantedSource(managedPlan.fresh, managedPlan.rm, vm, nowMs)
      : undefined;
    [desired, vm] = managedFor(spec, managedPlan.week, state, source, vm);
    const part = thermostatPart(spec, managedPlan, thermostat?.judged, state, vm, world.now);
    const own = {
      ...part.desired,
      ...openWindowFor(spec, record, managedPlan.room, state),
      ...childLockDesired(lock),
    };
    desired = { ...desired, ...own };
    vm = noteAll(vm, spec, own);
    wanted = part.wanted;
    matches = part.matches;
    correction = part.correction;
  } else if (kind === "releasing") {
    desired = released;
    vm = noteAll(vm, spec, desired);
  }
  const cands = candidates(spec, forWrite(desired, correction), state, vm, false, matches);
  // While the room settles, its valves get no mode or setpoint write (R6).
  const settling = managedPlan?.settling === true;
  const markedDesired = spec.groups.some(
    (gs) => vm.groups[gs.group]?.mark !== undefined && hasDesired(desired, gs.group),
  );

  let push: Effect | undefined;
  let action: Effect | undefined;
  const mode = state.readings.mode;
  const offUnfed = mode === "off" && !spec.feedWhenOff;
  const roomTemperature = plan?.temperature.value;
  if (
    canAct &&
    kind === "managed" &&
    spec.externalSensor &&
    plan?.fresh === "fresh" &&
    roomTemperature !== undefined &&
    !offUnfed &&
    ctx.config !== undefined &&
    pushDue(
      vm,
      roomTemperature,
      ctx.config.settings.externalWriteIntervalMs,
      nowMs,
      state.readings.feedLost === true && !pushedSinceLost(vm),
    )
  ) {
    push = { kind: "pushTemperature", valveId, celsius: roomTemperature };
    vm = pushed(vm, roomTemperature, nowMs);
  }
  if (
    canAct &&
    ((kind === "managed" && (plan?.fresh !== "fresh" || offUnfed)) || kind === "releasing")
  ) {
    vm = stopped(vm);
  }
  // M24: an edit group other than the valve's own is written back alone, before any ask or day
  // write; a re-assert, not a setting that failed to hold.
  const wrongGroup = managedDays && editGroupWrong(spec, state);
  if (canAct && wrongGroup && mayWrite(vm, "schedule", nowMs)) {
    action = { kind: "publish", valveId, values: {} };
    vm = awaitDays(charge(vm, "schedule", nowMs, true), nowMs);
  }
  // R4: one ask per write still unconfirmed a minute after it was sent. A read-back schedule's
  // mark asks only once its days can be trusted to answer.
  const writeAsk =
    thermostat !== undefined && writeUnheard(thermostat.expectation, state.heardAt, vm.asks, nowMs);
  const days = asksDays(spec, vm, state, managedDays, nowMs);
  const holdDays = readBack(spec) && !days;
  const asking = needsAsk(holdDays ? withoutMark(vm, "schedule") : vm, spec, state.heardAt);
  if (action === undefined && canRead && readable && (asking || writeAsk) && mayAsk(vm, nowMs)) {
    action = ask(days);
  }
  let published = false;
  let scheduleSent = false;
  let budgetRefused = false;
  if (canAct && action === undefined) {
    const eligible = cands.filter(
      (s) => !(settling && s.group === "thermostat") && !(wrongGroup && s.group === "schedule"),
    );
    const pick = eligible.find((s) => mayWrite(vm, s.group, nowMs, s.values));
    budgetRefused = pick === undefined && eligible.length > 0;
    if (pick !== undefined) {
      action = { kind: "publish", valveId, values: pick.values };
      published = pick.group === "thermostat";
      // A correction and the write that follows it once the valve shows it count as one write
      // toward not holding; both pay and back off as any write.
      vm =
        published && completesCorrection(spec, vm, thermostat?.judged)
          ? chargeUncounted(vm, pick.group, nowMs)
          : charge(vm, pick.group, nowMs, pick.marked);
      if (published) vm = { ...vm, correction };
      scheduleSent = pick.group === "schedule";
      // S12a: the days written are trusted only from the answer to a day ask after the settle.
      if (scheduleSent && readBack(spec)) vm = awaitDays(vm, nowMs);
      if (
        kind === "managed" &&
        pick.group === "schedule" &&
        pick.differed &&
        spec.activation === "setpoint"
      ) {
        vm = { ...vm, nudgeDue: true };
      }
    }
  }
  if (
    canAct &&
    kind === "managed" &&
    spec.activation === "setpoint" &&
    vm.nudgeDue &&
    scheduled !== undefined &&
    !cands.some((s) => s.group === "schedule") &&
    vm.groups.schedule?.mark === undefined &&
    week !== undefined &&
    scheduleHeard(vm, spec, state, week.days) &&
    mode === "auto" &&
    action === undefined
  ) {
    if (!maySpend(vm, nowMs)) {
      budgetRefused = true;
    } else {
      action = { kind: "publishSetpoint", valveId, celsius: scheduled };
      vm = { ...spend(vm, nowMs), nudgeDue: false };
    }
  }

  vm = withFeedLost(vm, state, nowMs);

  // W8: the first write of `open_window` records what the valve showed as its original.
  const shown = state.values.open_window;
  const openWindowOriginal =
    action?.kind === "publish" &&
    action.values.open_window !== undefined &&
    record !== undefined &&
    record.originals.open_window === undefined &&
    (shown === "on" || shown === "off")
      ? shown
      : undefined;

  let finished = false;
  if (kind === "releasing") {
    // The hold counts only while the valve can be observed: a link that is down hides changes.
    const settled = canRead && cands.length === 0 && !markedDesired;
    const equalSince = settled ? (vm.equalSince ?? nowMs) : undefined;
    vm = { ...vm, equalSince };
    // Counted from the later of the two, so an order stamped by a clock that ran ahead cannot
    // leave an earlier equalSince short of it forever.
    const holdFrom =
      equalSince === undefined || orderedAt === undefined
        ? undefined
        : Math.max(equalSince, orderedAt);
    const holdPassed = holdFrom !== undefined && nowMs - holdFrom >= RELEASE_HOLD_MS;
    // A message heard at the very instant of the order came before it: a tick orders a release
    // after every message up to its now, so only a later one shows the valve after the order.
    const heardAt = state.heardAt;
    const heardSince =
      holdFrom !== undefined &&
      heardAt !== undefined &&
      heardAt >= holdFrom &&
      orderedAt !== undefined &&
      heardAt > orderedAt;
    finished = holdPassed && heardSince;
    if (finished) vm = dropDesired(vm, "child_lock");
    if (
      holdPassed &&
      !heardSince &&
      action === undefined &&
      readable &&
      canRead &&
      mayAsk(vm, nowMs)
    ) {
      action = ask(false);
    }
  }

  if (vm.feedLostSince !== undefined && nowMs - vm.feedLostSince >= FEED_LOST_AFTER_MS) {
    problems.push(problemFeedLost(valveId));
  }
  const next =
    thermostat === undefined || wanted === undefined
      ? thermostat?.expectation
      : nextExpectation(
          thermostat.judged,
          thermostat.expectation,
          wanted,
          matches,
          published ? (correction ?? wanted) : undefined,
          nowMs,
        );
  // The week a schedule write carries is kept, so a lost one leaves the week before explained.
  const expectation =
    next === undefined || week === undefined || !scheduleSent
      ? next
      : withWritten(next, savedOf(week.days));
  return {
    vm,
    expectation,
    openWindowOriginal,
    lockEdit,
    push,
    action,
    finished,
    live,
    verified: canRead && live === "live",
    pending: cands.length > 0 || markedDesired,
    budgetRefused,
    target: managedPlan === undefined ? undefined : valveTarget(wanted, scheduled),
    schedule:
      managedPlan === undefined || week === undefined || scheduled === undefined
        ? undefined
        : scheduleSightOf(
            thermostat,
            state,
            vm,
            week.days,
            scheduled,
            wanted,
            spec,
            live === "live" && !held,
          ),
    problems,
  };
}

/**
 * The schedule check's view of a managed valve (plan 4b). It is `judged` only while it is wanted
 * on its week in `auto` and shows `auto`, its week is confirmed, its model follows points, it is
 * live and its writes are not held; an override, an open window, a hold or no state to follow is
 * wanted otherwise, so never judged, and a point it had due is dropped. It is `echo` while its
 * newest message was not the valve's own (the echo of a temperature feed push or another write):
 * its values are not trusted, but a missing report still is a miss. It is `deferred` while a write
 * grace runs: its report was heard within `AUTO_SETTLE_MS` of (or before) the
 * newest thermostat write or within `SCHEDULE_SKEW_MS` of (or before) the newest schedule write.
 * A deferred tick keeps the due point and judges nothing. Feed pushes are no writes of a group, so
 * only their echoes count, and those do not defer. The graces are those the adapter was told
 * before this tick (`ctx`): a correction this tick writes is the answer to a miss, not a reason
 * to excuse it.
 */
function scheduleSightOf(
  thermostat: ValveThermostat | undefined,
  state: DeviceState,
  vm: ValveMemory,
  days: ResolvedWeek,
  expected: number,
  wanted: ThermostatWanted | undefined,
  spec: ValveSpec,
  reporting: boolean,
): ScheduleSight {
  const seen = seenOf(state);
  const ctx = thermostat?.judged.ctx;
  const echo = ctx?.afterThermostatWriteMs;
  const week = ctx?.afterScheduleWriteMs;
  const graced =
    ctx === undefined ||
    (echo !== undefined && echo < AUTO_SETTLE_MS) ||
    (week !== undefined && week < SCHEDULE_SKEW_MS);
  const judged =
    reporting &&
    spec.followsPoints &&
    thermostat?.judged.week !== undefined &&
    wanted?.mode === "auto" &&
    wanted.scheduled &&
    seen.mode === "auto";
  return {
    days,
    heardAt: state.heardAt,
    seen,
    expected,
    judged,
    deferred: graced,
    echo: ctx?.newestHeard === false,
    scheduleWrittenAt: newestWrite(vm, "schedule", undefined),
  };
}

/** The memory with the group's mark set to `m`; itself when it does not hold the group. */
function withMark(vm: ValveMemory, group: Group, m: Mark | undefined): ValveMemory {
  const gm = vm.groups[group];
  if (gm === undefined) return vm;
  return { ...vm, groups: { ...vm.groups, [group]: { ...gm, mark: m } } };
}

export function withoutMark(vm: ValveMemory, group: Group): ValveMemory {
  return withMark(vm, group, undefined);
}

/** The schedule marked by a write at `nowMs`: its days wait for a day ask's answer (S12a). */
export function awaitDays(vm: ValveMemory, nowMs: number): ValveMemory {
  return withMark(vm, "schedule", { at: nowMs, askedAt: undefined, writtenAt: nowMs });
}

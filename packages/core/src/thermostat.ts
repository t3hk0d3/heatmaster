import { ChangeRefused } from "./refusal.ts";
import { membershipsOf } from "./control/control.ts";
import { roomSpecs, roomVacation, roomWeek } from "./control/rooms.ts";
import type { Effect, World } from "./control/world.ts";
import type { HeatOutputState } from "./heat-output.ts";
import { HOUSE_REASONS, INITIAL_HOUSE_STATE, rangeRuns } from "./house-mode.ts";
import type {
  ForcedMode,
  HouseChoice,
  HousePause,
  HouseState,
  PlannedVacation,
} from "./house-mode.ts";
import { EMPTY_ENTRY, mayHoldEntry, withHaEdit } from "./labels.ts";
import type { HaChangeItem, StoredConfig } from "./ledger.ts";
import { EMPTY_NOTICES } from "./notices.ts";
import type { NoticeEntry, NoticeState } from "./notices.ts";
import {
  BOOST_DURATION_MS,
  END_RULES,
  FORCED_UNTILS,
  HOUSE_MODES,
  OVERRIDE_UNTIL_MAX_MS,
  PRESET_NAMES,
  SEASONS,
  effectivePresets,
} from "./model.ts";
import type {
  ChildLockPolicy,
  Config,
  EndRule,
  ForcedUntil,
  ManualChange,
  PresetName,
  Room,
  RoomEntry,
  Season,
  SeasonOffAction,
  SeasonOffPatch,
  WindowAction,
  WindowEnd,
  WindowPatch,
} from "./model.ts";
import { presenceStep } from "./presence.ts";
import type { PresenceMemo, TrackerMemo } from "./presence.ts";
import { activePoint } from "./schedule.ts";
import type { ResolvedWeek } from "./schedule.ts";
import { activeForce, forcedUntil } from "./season.ts";
import type { ForcedSeason } from "./season.ts";
import type { ValveMode } from "./settings.ts";
import {
  SCHEDULE,
  SENT_KEPT,
  clampTarget,
  defaultEnd,
  endsAt,
  newOverrideEndsAt,
  overrideEndsAt,
  overrideLimits,
  roomLimits,
  sameThermostat,
  sameWanted,
} from "./thermostat-rules.ts";
import { isSame } from "./vacation-calendar.ts";
import type { CalendarEvent, CalendarMemo, EventKey } from "./vacation-calendar.ts";
import { windowHolds } from "./window.ts";
import type { WindowOpening } from "./window.ts";

export {
  SCHEDULE,
  SENT_KEPT,
  SENT_RETIRE_MS,
  clampTarget,
  defaultEnd,
  ended,
  endsAt,
  newOverrideEndsAt,
  overrideEndsAt,
  overrideLimits,
  roomLimits,
  sameThermostat,
  sameWanted,
} from "./thermostat-rules.ts";

/** Where a room change came from; callers outside a valve pass `valveId: undefined`. */
export type Origin = Readonly<{ source: "valve" | "climate" | "api"; valveId: string | undefined }>;

/**
 * A room's state: on its schedule, overridden at a target, or off. An override or off ends by its
 * `rule`, at `endsAt` (undefined: never); `since` is when it was made.
 */
export type Thermostat =
  | Readonly<{ kind: "schedule" }>
  | Readonly<{
      kind: "override";
      target: number;
      preset: PresetName | undefined;
      rule: EndRule;
      endsAt: number | undefined;
      origin: Origin;
      since: number;
    }>
  | Readonly<{
      kind: "off";
      rule: EndRule;
      endsAt: number | undefined;
      origin: Origin;
      since: number;
    }>;

/** A room that is not on its schedule. */
type Held = Exclude<Thermostat, Readonly<{ kind: "schedule" }>>;

/** What an override and an off share. */
type HeldFields = Pick<Held, "rule" | "endsAt" | "origin" | "since">;

/** By room id. A missing room is `SCHEDULE`; a room on its schedule is never stored. */
export type Thermostats = ReadonlyMap<string, Thermostat>;

/** What a valve is sent for a room state; `scheduled` says it follows the schedule (R18). */
export type ThermostatWanted = Readonly<{
  mode: ValveMode;
  setpoint: number | undefined;
  scheduled: boolean;
}>;

/** What a valve shows. */
export type ThermostatSeen = Readonly<{
  mode: ValveMode | undefined;
  setpoint: number | undefined;
}>;

/** A thermostat write, the instant it was sent, and what the valve showed then (R4.5). */
export type SentWrite = Readonly<{ wanted: ThermostatWanted; at: number; from: ThermostatSeen }>;

/** The week a scheduled state was confirmed under: its week key and its temperatures (R23). */
export type SavedWeek = Readonly<{ key: string; values: readonly number[] }>;

/**
 * What a managed valve is expected to show for its room (R3). `confirmed` undefined: the valve is
 * taken over. `sent` is newest first, holds each wanted state at most once and at most
 * `SENT_KEPT` writes. `written` is the week of the last schedule write sent to the valve, confirmed
 * or not. `previous` is the week written before it, kept until the valve shows a point of its saved
 * week (a TRV-ZBT's day write can be lost while it still reports, so it may still run that one).
 */
export type ValveExpectation = Readonly<{
  roomId: string;
  confirmed: ThermostatWanted | undefined;
  sent: readonly SentWrite[];
  week: SavedWeek | undefined;
  written: SavedWeek | undefined;
  previous: SavedWeek | undefined;
}>;

/** The outdoor gate's state and when it entered it. */
export type GateState = Readonly<{ state: "open" | "closed"; since: number }>;

/**
 * A room held off by the season (S6): since when, and when a valve change was last dropped under
 * `ignore` (undefined: none).
 */
export type SeasonHold = Readonly<{ since: number; droppedAt: number | undefined }>;

/** The season's saved state: a forced season (S4) and the outdoor gate, each undefined when none. */
export type SeasonState = Readonly<{
  forced: ForcedSeason | undefined;
  gate: GateState | undefined;
}>;

/**
 * Everything `state.json` holds; `valves` is by valve id, `windows`, `holds` and `houseHolds` (the
 * Away and Vacation holds, H12) by room id; `house` is the house's mode (H5); `heatOutputs` is
 * each heat network's output state by network id (D14; a missing one is `INITIAL_HEAT_OUTPUT`);
 * `notices` is what each problem's notice has done, by problem id (plan 4b).
 */
export type ThermostatState = Readonly<{
  rooms: Thermostats;
  valves: ReadonlyMap<string, ValveExpectation>;
  windows: ReadonlyMap<string, WindowOpening>;
  season: SeasonState;
  holds: ReadonlyMap<string, SeasonHold>;
  house: HouseState;
  houseHolds: ReadonlyMap<string, SeasonHold>;
  heatOutputs: ReadonlyMap<string, HeatOutputState>;
  notices: NoticeState;
}>;

/**
 * Every room on its schedule, no valve expectation, no opening, no force, no gate, no hold, the
 * house home and untracked (`INITIAL_HOUSE_STATE`), and no heat output state.
 */
export const EMPTY_THERMOSTAT_STATE: ThermostatState = {
  rooms: new Map(),
  valves: new Map(),
  windows: new Map(),
  season: { forced: undefined, gate: undefined },
  holds: new Map(),
  house: INITIAL_HOUSE_STATE,
  houseHolds: new Map(),
  heatOutputs: new Map(),
  notices: EMPTY_NOTICES,
};

/**
 * How a change ends; `durationMs` undefined: the room's duration. `until` (epoch milliseconds,
 * R6) is the end itself: with it the change is saved with rule `timer` and `endsAt: until`.
 */
export type EndChoice = Readonly<{
  rule: EndRule;
  durationMs: number | undefined;
  until: number | undefined;
}>;

/** A change to a room's thermostat; `end` undefined: the room's default end. */
export type ThermostatCommand =
  | Readonly<{ kind: "set_target"; celsius: number; end: EndChoice | undefined }>
  | Readonly<{ kind: "set_preset"; preset: PresetName; end: EndChoice | undefined }>
  | Readonly<{ kind: "heat" }>
  | Readonly<{ kind: "off"; end: EndChoice | undefined }>
  | Readonly<{ kind: "resume" }>;

/** A season to force, or `auto`: the dates decide (S4, S13). */
export type SeasonChoice = Season | "auto";

/** A choice made on a room's Home Assistant selects (R13). */
export type RoomChoice =
  | Readonly<{ kind: "schedule"; scheduleId: string }>
  | Readonly<{ kind: "override_end"; rule: EndRule }>
  | Readonly<{ kind: "window_enabled"; on: boolean }>
  | Readonly<{ kind: "window_temperature"; on: boolean }>
  | Readonly<{ kind: "window_action"; action: WindowAction }>
  | Readonly<{ kind: "window_end"; end: WindowEnd }>
  | Readonly<{ kind: "window_limit"; limitMs: number | undefined }>
  | Readonly<{ kind: "window_manual_change"; manualChange: ManualChange }>
  | Readonly<{ kind: "season_off_action"; action: SeasonOffAction }>
  | Readonly<{ kind: "season_manual_change"; manualChange: ManualChange }>
  | Readonly<{ kind: "house_manual_change"; manualChange: ManualChange }>
  /** `undefined` is "Default": the entry sets nothing. */
  | Readonly<{ kind: "child_lock"; policy: ChildLockPolicy | undefined }>;

/** The temperatures a room's targets are held in, inclusive. */
export type RoomLimits = Readonly<{ min: number; max: number }>;

/**
 * The week a change made at `now` ends by: the room's week (`roomWeek`) under the state's forced
 * season and the room's vacation, neither while the state is unreadable; undefined when the room
 * has no week.
 */
function commandWeek(
  config: Config,
  room: Room,
  state: ThermostatState | undefined,
  now: Temporal.ZonedDateTime,
): ResolvedWeek | undefined {
  const nowMs = now.epochMilliseconds;
  const forced = activeForce(state?.season.forced, nowMs);
  const vacation = roomVacation(config, room, state?.house, nowMs);
  return roomWeek(config, room, forced, vacation, now);
}

/** A change that ends at the next change, with the room's own duration where there is none. */
const NEXT_CHANGE: EndChoice = { rule: "next_change", durationMs: undefined, until: undefined };

/**
 * When an override made at `now` "until the next change" would end, after the room's longest
 * override (`newOverrideEndsAt`, F9): the `endsAt` `thermostatCommand` saves for it. Undefined when
 * the room has no week.
 */
export function nextChangeEndAt(
  config: Config,
  room: Room,
  state: ThermostatState | undefined,
  now: Temporal.ZonedDateTime,
): number | undefined {
  const week = commandWeek(config, room, state, now);
  return week === undefined ? undefined : newOverrideEndsAt(NEXT_CHANGE, room, week, now);
}

/**
 * The room's thermostat after the command (R11: whether writes are held does not matter). Returns
 * `[{ kind: "saveThermostats", state }]` with only the room's thermostat replaced, or `[]` when the
 * result equals the current thermostat (R21; with an explicit `end`, its `endsAt` must equal too,
 * R6). When the room's opening holds it and its `manualChange` is `resume_heating`, the same
 * state carries the opening suspended now (W6), even when the thermostat is unchanged (T6-I1). `set_target` and `heat` are held to the room's
 * override limits, `set_preset` to the valves' range only (R4). An override ends at the latest
 * after the room's longest override (`overrideEndsAt`, R5); an off ends by its choice alone. Refuses
 * with `config_unreadable`, then `state_unreadable`, then `room_unknown` for a room that is not
 * resolved, has no plan or has no managed valve with a spec (R12), then `override_until_invalid`
 * (data `{ until }`, an ISO instant) for an end's `until` that is not a whole millisecond, at or
 * before now, or later than the room's longest override after now (an off's, or without a cap:
 * `OVERRIDE_UNTIL_MAX_MS`; R5, R6).
 */
export function thermostatCommand(
  world: World,
  roomId: string,
  command: ThermostatCommand,
  origin: Origin,
): readonly Effect[] {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) throw new ChangeRefused("config_unreadable");
  const state = world.thermostats;
  if (state === undefined) throw new ChangeRefused("state_unreadable");
  const { rooms, kinds } = membershipsOf(world);
  const room = rooms.find((r) => r.id === roomId);
  const nowMs = world.now.epochMilliseconds;
  const week = room === undefined ? undefined : commandWeek(config, room, state, world.now);
  const limits = room === undefined ? undefined : roomLimits(roomSpecs(world, room, kinds));
  const ownLimits = room === undefined ? undefined : overrideLimits(limits, room.limits);
  if (room === undefined || week === undefined || limits === undefined || ownLimits === undefined) {
    throw new ChangeRefused("room_unknown", { roomId });
  }

  const now = world.now;
  const current = state.rooms.get(roomId) ?? SCHEDULE;
  const held = (end: EndChoice, latestMs: number): HeldFields => {
    if (end.until !== undefined) untilChecked(end.until, nowMs, latestMs);
    return {
      rule: end.until === undefined ? end.rule : "timer",
      endsAt: endsAt(end, room, week, now),
      origin,
      since: nowMs,
    };
  };
  // A set target and `heat` are held to the override limits, a preset to the valves' range (R4);
  // an override ends at the latest after the room's longest override (R5).
  const override = (
    celsius: number,
    preset: PresetName | undefined,
    end: EndChoice,
    bounds: RoomLimits,
  ): Held => {
    const made: Held = {
      kind: "override",
      target: clampTarget(celsius, bounds),
      preset,
      ...held(end, nowMs + (room.overrideMaxMs ?? OVERRIDE_UNTIL_MAX_MS)),
    };
    return { ...made, endsAt: overrideEndsAt(made, room) };
  };

  let next: Thermostat;
  switch (command.kind) {
    case "set_target":
      next = override(command.celsius, undefined, command.end ?? defaultEnd(room), ownLimits);
      break;
    case "set_preset": {
      const boost: EndChoice = { rule: "timer", durationMs: BOOST_DURATION_MS, until: undefined };
      const end = command.end ?? (command.preset === "boost" ? boost : defaultEnd(room));
      next = override(effectivePresets(config, room)[command.preset], command.preset, end, limits);
      break;
    }
    case "heat":
      next =
        current.kind === "override"
          ? current
          : override(activePoint(week, now).temperature, undefined, defaultEnd(room), ownLimits);
      break;
    case "off":
      next = {
        kind: "off",
        ...held(command.end ?? defaultEnd(room), nowMs + OVERRIDE_UNTIL_MAX_MS),
      };
      break;
    case "resume":
      next = SCHEDULE;
      break;
  }
  const opening = state.windows.get(roomId);
  const suspends =
    opening !== undefined &&
    room.window.manualChange === "resume_heating" &&
    windowHolds(opening, room.window);
  // A command naming its end changes the end too, so its end counts as a change (R6).
  const explicitEnd = "end" in command && command.end !== undefined;
  const same = sameThermostat(next, current) && (!explicitEnd || endOf(next) === endOf(current));
  if (same && !suspends) return [];
  let thermostats = state.rooms;
  if (!same) {
    const changed = new Map(state.rooms);
    if (next.kind === "schedule") changed.delete(roomId);
    else changed.set(roomId, next);
    thermostats = changed;
  }
  let windows = state.windows;
  if (suspends) {
    const suspended = new Map(state.windows);
    suspended.set(roomId, { ...opening, suspendedAt: now.epochMilliseconds });
    windows = suspended;
  }
  return [{ kind: "saveThermostats", state: { ...state, rooms: thermostats, windows } }];
}

/** The thermostat's saved end; undefined on the schedule. */
function endOf(thermostat: Thermostat): number | undefined {
  return thermostat.kind === "schedule" ? undefined : thermostat.endsAt;
}

/** The largest epoch milliseconds a `Temporal.Instant` holds. */
const INSTANT_MAX_MS = 8.64e15;

/**
 * Refuses an end's `until` at or before `nowMs`, after `latestMs`, or not a whole number, with
 * `override_until_invalid` and data `{ until }`: an ISO instant, or the number as text when no
 * instant can hold it.
 */
function untilChecked(until: number, nowMs: number, latestMs: number): void {
  if (Number.isInteger(until) && until > nowMs && until <= latestMs) return;
  const shown =
    Number.isInteger(until) && Math.abs(until) <= INSTANT_MAX_MS
      ? Temporal.Instant.fromEpochMilliseconds(until).toString()
      : String(until);
  throw new ChangeRefused("override_until_invalid", { until: shown });
}

/**
 * Forces a season or, with `auto`, lets the dates decide (S4, S13). A season saves
 * `{ season, at: nowMs, until }`, `until` the first instant of the next start date after today, in
 * place of any force; `auto` saves the state without its force. Returns
 * `[{ kind: "saveThermostats", state }]`, or `[]` for `auto` with no active force. Refuses with
 * `config_unreadable`, then `state_unreadable`.
 */
export function seasonCommand(world: World, choice: SeasonChoice): readonly Effect[] {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) throw new ChangeRefused("config_unreadable");
  const state = world.thermostats;
  if (state === undefined) throw new ChangeRefused("state_unreadable");
  const nowMs = world.now.epochMilliseconds;
  let forced: ForcedSeason | undefined;
  if (choice === "auto") {
    if (activeForce(state.season.forced, nowMs) === undefined) return [];
  } else {
    const until = forcedUntil(config.settings.seasons.starts, nowMs, world.now.timeZoneId);
    forced = { season: choice, at: nowMs, until };
  }
  return [{ kind: "saveThermostats", state: { ...state, season: { ...state.season, forced } } }];
}

/**
 * Forces a house mode or, with `auto`, lets presence and the planned range decide (H7). A mode
 * saves `{ mode, at: nowMs, rule, occupied }` in place of any force: `rule` is `until`; when none is
 * given the same mode sent again keeps the rule it has, so that an automation that repeats it does
 * not shorten it, and another mode takes the setting `forcedUntil` (H24). `occupied` comes from the
 * presence step at now over the saved memo. `auto` saves the house without its force. Either ends a
 * pause (H2). The mode itself changes at the next tick. Returns
 * `[{ kind: "saveThermostats", state }]`, or `[]` for `auto` with no force. Refuses with
 * `config_unreadable`, then `state_unreadable`.
 */
export function houseModeCommand(
  world: World,
  choice: HouseChoice,
  until?: ForcedUntil,
): readonly Effect[] {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) throw new ChangeRefused("config_unreadable");
  const state = world.thermostats;
  if (state === undefined) throw new ChangeRefused("state_unreadable");
  const { house } = state;
  let forced: ForcedMode | undefined;
  if (choice === "auto") {
    if (house.forced === undefined) return [];
  } else {
    const nowMs = world.now.epochMilliseconds;
    const settings = config.settings.houseModes;
    const { verdict } = presenceStep(settings.presence, world.presence, house.presence, nowMs);
    const kept = house.forced?.mode === choice ? house.forced.rule : undefined;
    const rule = until ?? kept ?? settings.forcedUntil;
    forced = { mode: choice, at: nowMs, rule, occupied: verdict.occupied };
  }
  return [
    {
      kind: "saveThermostats",
      state: { ...state, house: { ...house, forced, paused: undefined } },
    },
  ];
}

const MINUTE_MS = 60 * 1000;

/** The instant rounded up to the minute. */
function minuteUp(ms: number): number {
  return Math.ceil(ms / MINUTE_MS) * MINUTE_MS;
}

/**
 * Saves the planned vacation (H16) or, with `range` undefined, clears it. `from` and `until` are
 * rounded up to the minute and a `from` before now is raised to now; the range is then checked.
 * While the saved range is running, a `from` at or before now keeps the saved `from` (an edit of
 * the end only does not move the start), and a clear or a later `from` ends the running range now:
 * `emptySince` is raised to now, so the Away delay counts from the range's end (spec). A range runs
 * as `rangeRuns` says: with `arrival` also past its end while it waits for somebody. A range saved
 * or cleared ends a pause (H2). Only an edit of the end keeps a return after a short absence (H7).
 * An event of the calendar is left as it is: the next tick dismisses it if the range overlaps it
 * (`calendarStep`), and any other goes on.
 * Returns `[{ kind: "saveThermostats", state }]`, or `[]` when there is no range to clear. Refuses
 * with `config_unreadable`, then `state_unreadable`, then `vacation_range_invalid` when `until` is
 * not after `from` or not after now, or an instant is not finite.
 */
export function vacationCommand(
  world: World,
  range: PlannedVacation | undefined,
): readonly Effect[] {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) throw new ChangeRefused("config_unreadable");
  const state = world.thermostats;
  if (state === undefined) throw new ChangeRefused("state_unreadable");
  const { house } = state;
  const nowMs = world.now.epochMilliseconds;
  const { presence, vacation } = config.settings.houseModes;
  const { verdict } = presenceStep(presence, world.presence, house.presence, nowMs);
  const saved = house.planned;
  const running =
    saved !== undefined && rangeRuns(saved, vacation.end, verdict, nowMs) ? saved : undefined;
  const continues = running !== undefined && range !== undefined && range.from <= nowMs;
  // A running range that ends here ends now.
  const emptySince =
    running !== undefined && !continues && house.emptySince !== undefined
      ? Math.max(house.emptySince, nowMs)
      : house.emptySince;
  if (range === undefined) {
    if (saved === undefined) return [];
    const cleared = {
      ...house,
      planned: undefined,
      emptySince,
      returnedAt: undefined,
      paused: undefined,
    };
    return [{ kind: "saveThermostats", state: { ...state, house: cleared } }];
  }
  const from = continues ? running.from : Math.max(minuteUp(range.from), nowMs);
  const until = minuteUp(range.until);
  if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until <= nowMs) {
    throw new ChangeRefused("vacation_range_invalid");
  }
  const planned: PlannedVacation = { from, until };
  const returnedAt = continues ? house.returnedAt : undefined;
  const changed = { ...house, planned, emptySince, returnedAt, paused: undefined };
  return [{ kind: "saveThermostats", state: { ...state, house: changed } }];
}

/**
 * Ignores `named`, the event taken from the calendar (H14): it is dismissed until it is over. A
 * Vacation that it runs ends now, as in `vacationCommand`: `emptySince` is raised to now, and a pause
 * ends. Returns `[{ kind: "saveThermostats", state }]`, or `[]` when it is dismissed already, so that
 * a second call does not dismiss the event taken since. Refuses with `config_unreadable`, then
 * `state_unreadable`, then `vacation_event_changed` when another event or none is taken.
 */
export function ignoreEventCommand(world: World, named: EventKey): readonly Effect[] {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) throw new ChangeRefused("config_unreadable");
  const state = world.thermostats;
  if (state === undefined) throw new ChangeRefused("state_unreadable");
  const { house } = state;
  const { event, startedAt } = house.calendar ?? {};
  if (house.calendar === undefined || event === undefined || !isSame(event, named)) {
    if (house.calendar?.dismissed.some((other) => isSame(other, named)) === true) return [];
    // Without the title, which goes into no error (H16).
    throw new ChangeRefused("vacation_event_changed");
  }
  const calendar: CalendarMemo = {
    ...house.calendar,
    event: undefined,
    startedAt: undefined,
    missedAt: undefined,
    next: undefined,
    dismissed: [...house.calendar.dismissed, event],
  };
  const ended =
    startedAt === undefined
      ? {}
      : {
          emptySince:
            house.emptySince === undefined
              ? undefined
              : Math.max(house.emptySince, world.now.epochMilliseconds),
          paused: undefined,
        };
  const ignored = { ...house, calendar, ...ended };
  return [{ kind: "saveThermostats", state: { ...state, house: ignored } }];
}

type WindowChoice = Extract<RoomChoice, { kind: `window_${string}` }>;

/**
 * The window patch with the choice written over it, with the raw key and the raw text value of
 * the change; undefined when the patch already holds that value.
 */
function windowEdit(
  patch: WindowPatch,
  choice: WindowChoice,
): Readonly<{ window: WindowPatch; setting: string; value: string }> | undefined {
  switch (choice.kind) {
    case "window_enabled":
      if (patch.enabled === choice.on) return undefined;
      return {
        window: { ...patch, enabled: choice.on },
        setting: "enabled",
        value: String(choice.on),
      };
    case "window_temperature":
      if (patch.temperature.enabled === choice.on) return undefined;
      return {
        window: { ...patch, temperature: { ...patch.temperature, enabled: choice.on } },
        setting: "temperature.enabled",
        value: String(choice.on),
      };
    case "window_action":
      if (patch.action === choice.action) return undefined;
      return {
        window: { ...patch, action: choice.action },
        setting: "action",
        value: choice.action,
      };
    case "window_end":
      if (patch.temperature.end === choice.end) return undefined;
      return {
        window: { ...patch, temperature: { ...patch.temperature, end: choice.end } },
        setting: "temperature.end",
        value: choice.end,
      };
    case "window_limit": {
      const limit = choice.limitMs ?? "none";
      if (patch.limitMs === limit) return undefined;
      return {
        window: { ...patch, limitMs: limit },
        setting: "limit_min",
        value: limit === "none" ? "none" : String(limit / 60_000),
      };
    }
    case "window_manual_change":
      if (patch.manualChange === choice.manualChange) return undefined;
      return {
        window: { ...patch, manualChange: choice.manualChange },
        setting: "manual_change",
        value: choice.manualChange,
      };
  }
}

type SeasonOffChoice = Extract<RoomChoice, { kind: `season_${string}` }>;

/**
 * The season-off patch with the choice written over it, with the raw key and the raw text value
 * of the change; undefined when the patch already holds that value.
 */
function seasonOffEdit(
  patch: SeasonOffPatch,
  choice: SeasonOffChoice,
): Readonly<{ seasonOff: SeasonOffPatch; setting: string; value: string }> | undefined {
  if (choice.kind === "season_off_action") {
    if (patch.action === choice.action) return undefined;
    return {
      seasonOff: { ...patch, action: choice.action },
      setting: "action",
      value: choice.action,
    };
  }
  if (patch.manualChange === choice.manualChange) return undefined;
  return {
    seasonOff: { ...patch, manualChange: choice.manualChange },
    setting: "manual_change",
    value: choice.manualChange,
  };
}

/** The change item of a child-lock choice: `areaId` undefined for the house, no policy is "default". */
function childLockItem(
  areaId: string | undefined,
  policy: ChildLockPolicy | undefined,
): HaChangeItem {
  return {
    kind: "child_lock_setting",
    areaId,
    entityId: undefined,
    scheduleId: undefined,
    rule: undefined,
    setting: "child_lock",
    value: policy ?? "default",
  };
}

/**
 * The stored config with the room's entry changed by the choice (created when missing), saved as a
 * Home Assistant change through `withHaEdit` (R13). The default schedule clears `scheduleId`. A
 * choice equal to the entry returns `stored` itself. Refuses an unknown schedule with
 * `schedule_unknown`, and an entry the config cannot hold with `room_unknown`.
 */
export function withRoomChoice(
  stored: StoredConfig,
  roomId: string,
  choice: RoomChoice,
  nowMs: number,
): StoredConfig {
  const config = stored.config;
  const entry = config.rooms.get(roomId) ?? EMPTY_ENTRY;
  let changed: RoomEntry;
  let item: HaChangeItem;
  if (choice.kind === "schedule") {
    const scheduleId = choice.scheduleId;
    if (!config.schedules.some((s) => s.id === scheduleId)) {
      throw new ChangeRefused("schedule_unknown", { scheduleId });
    }
    const wanted = scheduleId === config.defaultScheduleId ? undefined : scheduleId;
    if (entry.scheduleId === wanted) return stored;
    changed = { ...entry, scheduleId: wanted };
    item = {
      kind: "schedule",
      areaId: roomId,
      entityId: undefined,
      scheduleId,
      rule: undefined,
      setting: undefined,
      value: undefined,
    };
  } else if (choice.kind === "override_end") {
    if (entry.overrideEnd === choice.rule) return stored;
    changed = { ...entry, overrideEnd: choice.rule };
    item = {
      kind: "override_end",
      areaId: roomId,
      entityId: undefined,
      scheduleId: undefined,
      rule: choice.rule,
      setting: undefined,
      value: undefined,
    };
  } else if (choice.kind === "season_off_action" || choice.kind === "season_manual_change") {
    const edit = seasonOffEdit(entry.seasonOff, choice);
    if (edit === undefined) return stored;
    changed = { ...entry, seasonOff: edit.seasonOff };
    item = {
      kind: "season_off_setting",
      areaId: roomId,
      entityId: undefined,
      scheduleId: undefined,
      rule: undefined,
      setting: edit.setting,
      value: edit.value,
    };
  } else if (choice.kind === "child_lock") {
    if (entry.childLock === choice.policy) return stored;
    changed = { ...entry, childLock: choice.policy };
    item = childLockItem(roomId, choice.policy);
  } else if (choice.kind === "house_manual_change") {
    if (entry.houseModeChange === choice.manualChange) return stored;
    changed = { ...entry, houseModeChange: choice.manualChange };
    item = {
      kind: "house_mode_setting",
      areaId: roomId,
      entityId: undefined,
      scheduleId: undefined,
      rule: undefined,
      setting: "house_mode_change",
      value: choice.manualChange,
    };
  } else {
    const edit = windowEdit(entry.window, choice);
    if (edit === undefined) return stored;
    changed = { ...entry, window: edit.window };
    item = {
      kind: "window_setting",
      areaId: roomId,
      entityId: undefined,
      scheduleId: undefined,
      rule: undefined,
      setting: edit.setting,
      value: edit.value,
    };
  }
  if (!mayHoldEntry(config.rooms, roomId)) throw new ChangeRefused("room_unknown", { roomId });
  const rooms = new Map(config.rooms);
  rooms.set(roomId, changed);
  return withHaEdit(stored, { config: { ...config, rooms }, items: [item] }, nowMs);
}

/**
 * The stored config with the house's child-lock policy set, as a Home Assistant change with one
 * item that has no area. The same policy returns `stored` itself.
 */
export function withHouseChildLock(
  stored: StoredConfig,
  policy: ChildLockPolicy,
  nowMs: number,
): StoredConfig {
  const config = stored.config;
  if (config.settings.childLock === policy) return stored;
  return withHaEdit(
    stored,
    {
      config: { ...config, settings: { ...config.settings, childLock: policy } },
      items: [childLockItem(undefined, policy)],
    },
    nowMs,
  );
}

// Raw form ---------------------------------------------------------------------------------------

/** `{ [key]: value }`, or nothing when the value is undefined. */
function optional(key: string, value: unknown): Record<string, unknown> {
  return value === undefined ? {} : { [key]: value };
}

function thermostatToRaw(thermostat: Held): Record<string, unknown> {
  return {
    kind: thermostat.kind,
    ...(thermostat.kind === "override"
      ? { target: thermostat.target, ...optional("preset", thermostat.preset) }
      : {}),
    rule: thermostat.rule,
    ...optional("ends_at", thermostat.endsAt),
    origin: {
      source: thermostat.origin.source,
      ...optional("valve_id", thermostat.origin.valveId),
    },
    since: thermostat.since,
  };
}

function wantedToRaw(wanted: ThermostatWanted): Record<string, unknown> {
  return {
    mode: wanted.mode,
    ...optional("setpoint", wanted.setpoint),
    scheduled: wanted.scheduled,
  };
}

function expectationToRaw(expectation: ValveExpectation): Record<string, unknown> {
  return {
    room: expectation.roomId,
    ...optional(
      "confirmed",
      expectation.confirmed === undefined ? undefined : wantedToRaw(expectation.confirmed),
    ),
    sent: expectation.sent.map((write) => ({
      ...wantedToRaw(write.wanted),
      at: write.at,
      from: { ...optional("mode", write.from.mode), ...optional("setpoint", write.from.setpoint) },
    })),
    ...optional("week", weekToRaw(expectation.week)),
    ...optional("written", weekToRaw(expectation.written)),
    ...optional("previous", weekToRaw(expectation.previous)),
  };
}

function weekToRaw(week: SavedWeek | undefined): Record<string, unknown> | undefined {
  return week === undefined ? undefined : { key: week.key, values: [...week.values] };
}

function openingToRaw(opening: WindowOpening): Record<string, unknown> {
  return {
    started_at: opening.startedAt,
    ...optional("temperature_since", opening.temperatureSince),
    ...optional("temperature_ended_at", opening.temperatureEndedAt),
    ...optional("suspended_at", opening.suspendedAt),
    ...optional("limit_at", opening.limitAt),
    ...optional("notified_at", opening.notifiedAt),
    ...optional("dropped_at", opening.droppedAt),
    ...optional("ended_at", opening.endedAt),
  };
}

/**
 * `raw` itself; a RangeError naming `what` when one of its `keys` (every key by default) holds an
 * instant the reader refuses.
 */
function instantsRaw(
  raw: Record<string, unknown>,
  what: string,
  keys: readonly string[] = Object.keys(raw),
): Record<string, unknown> {
  const bad = keys
    .filter((key) => key in raw)
    .some((key) => {
      const v = raw[key];
      return typeof v !== "number" || !Number.isFinite(v) || v < 0;
    });
  if (bad) throw new RangeError(`${what} holds an instant that is not valid`);
  return raw;
}

function seasonToRaw(season: SeasonState): Record<string, unknown> {
  const { forced, gate } = season;
  return {
    ...optional(
      "forced",
      forced === undefined
        ? undefined
        : instantsRaw(
            { season: forced.season, at: forced.at, until: forced.until },
            "the forced season",
            ["at", "until"],
          ),
    ),
    ...optional(
      "gate",
      gate === undefined
        ? undefined
        : instantsRaw({ state: gate.state, since: gate.since }, "the outdoor gate", ["since"]),
    ),
  };
}

function holdToRaw(hold: SeasonHold): Record<string, unknown> {
  return { since: hold.since, ...optional("dropped_at", hold.droppedAt) };
}

/** What is kept of the trackers by ref; undefined for none, so that no key is written. */
function trackersToRaw(
  trackers: ReadonlyMap<string, TrackerMemo>,
): Record<string, unknown> | undefined {
  if (trackers.size === 0) return undefined;
  return Object.fromEntries(
    [...trackers].map(([ref, tracker]) => {
      const raw = {
        ...optional("home", tracker.home),
        ...optional("silent_since", tracker.silentSince),
      };
      return [ref, instantsRaw(raw, `the presence memo of ${ref}`, ["silent_since"])];
    }),
  );
}

function presenceToRaw(presence: PresenceMemo | undefined): Record<string, unknown> | undefined {
  if (presence === undefined) return undefined;
  return instantsRaw(
    {
      occupied: presence.occupied,
      ...optional("unknown_since", presence.unknownSince),
      ...optional("lost_at", presence.lostAt),
      ...optional("far", presence.far.length === 0 ? undefined : [...presence.far]),
      ...optional("trackers", trackersToRaw(presence.trackers)),
    },
    "the presence memo",
    ["unknown_since", "lost_at"],
  );
}

function forcedModeToRaw(forced: ForcedMode | undefined): Record<string, unknown> | undefined {
  if (forced === undefined) return undefined;
  const raw = { mode: forced.mode, at: forced.at, rule: forced.rule, occupied: forced.occupied };
  return instantsRaw(raw, "the forced house mode", ["at"]);
}

function plannedToRaw(planned: PlannedVacation | undefined): Record<string, unknown> | undefined {
  if (planned === undefined) return undefined;
  if (!(planned.until > planned.from)) {
    throw new RangeError("the planned vacation does not end after it starts");
  }
  return instantsRaw({ from: planned.from, until: planned.until }, "the planned vacation");
}

function pausedToRaw(paused: HousePause | undefined): Record<string, unknown> | undefined {
  if (paused === undefined) return undefined;
  const raw = { at: paused.at, mode: paused.mode, reason: paused.reason };
  return instantsRaw(raw, "the pause", ["at"]);
}

function eventToRaw(event: CalendarEvent): Record<string, unknown> {
  // The title was written by a person, so no error holds it.
  if (!(event.until > event.from)) {
    throw new RangeError("an event of the calendar does not end after it starts");
  }
  const raw = { title: event.title, from: event.from, until: event.until };
  return instantsRaw(raw, "an event of the calendar", ["from", "until"]);
}

function calendarToRaw(calendar: CalendarMemo | undefined): Record<string, unknown> | undefined {
  if (calendar === undefined) return undefined;
  const { event, next, dismissed } = calendar;
  return instantsRaw(
    {
      ref: calendar.ref,
      match: calendar.match,
      ...optional("event", event === undefined ? undefined : eventToRaw(event)),
      ...optional("started_at", calendar.startedAt),
      ...optional("missed_at", calendar.missedAt),
      ...optional("next", next === undefined ? undefined : eventToRaw(next)),
      ...optional("arrived_at", calendar.arrivedAt),
      ...optional("dismissed", dismissed.length === 0 ? undefined : dismissed.map(eventToRaw)),
    },
    "the calendar memo",
    ["started_at", "missed_at", "arrived_at"],
  );
}

function houseToRaw(house: HouseState): Record<string, unknown> {
  return instantsRaw(
    {
      mode: house.mode,
      since: house.since,
      reason: house.reason,
      ...optional("empty_since", house.emptySince),
      ...optional("presence", presenceToRaw(house.presence)),
      ...optional("forced", forcedModeToRaw(house.forced)),
      ...optional("planned", plannedToRaw(house.planned)),
      ...optional("notified_at", house.notifiedAt),
      ...optional("gone_since", house.goneSince),
      ...optional("arrived_at", house.arrivedAt),
      ...optional("returned_at", house.returnedAt),
      ...optional("paused", pausedToRaw(house.paused)),
      ...optional("warm_until", house.warmUntil),
      ...optional("calendar", calendarToRaw(house.calendar)),
    },
    "the house",
    [
      "since",
      "empty_since",
      "notified_at",
      "gone_since",
      "arrived_at",
      "returned_at",
      "warm_until",
    ],
  );
}

/** Every number in `raw`, at any depth, is finite. */
function allFinite(raw: unknown): boolean {
  if (typeof raw === "number") return Number.isFinite(raw);
  if (Array.isArray(raw)) return raw.every(allFinite);
  if (isRecord(raw)) return Object.values(raw).every(allFinite);
  return true;
}

/** `raw` itself; a RangeError naming `what` when it holds a number JSON cannot hold. */
function finiteRaw(raw: Record<string, unknown>, what: string): Record<string, unknown> {
  if (!allFinite(raw)) throw new RangeError(`the room state of ${what} holds a non-finite number`);
  return raw;
}

/**
 * `{ rooms, valves, windows, season, holds, house, house_holds, heat_outputs, notices }` of
 * `state.json` (S2, H2, D14). Keys left undefined are left out. Throws a RangeError
 * for a state holding a number that is not finite (JSON would write `null`, and the file could not
 * be read back), an opening, a forced season, the gate, a season or house hold, the house, a heat
 * output or a notice holding a negative instant, or a planned vacation or an event of the calendar
 * that does not end after it starts.
 */
export function thermostatStateToRaw(state: ThermostatState): Record<string, unknown> {
  const rooms: Record<string, unknown> = {};
  for (const [roomId, thermostat] of state.rooms) {
    if (thermostat.kind !== "schedule") {
      rooms[roomId] = finiteRaw(thermostatToRaw(thermostat), `room ${roomId}`);
    }
  }
  const valves: Record<string, unknown> = {};
  for (const [valveId, expectation] of state.valves) {
    valves[valveId] = finiteRaw(expectationToRaw(expectation), `valve ${valveId}`);
  }
  const windows: Record<string, unknown> = {};
  for (const [roomId, opening] of state.windows) {
    windows[roomId] = instantsRaw(openingToRaw(opening), `the opening of room ${roomId}`);
  }
  const holds: Record<string, unknown> = {};
  for (const [roomId, hold] of state.holds) {
    holds[roomId] = instantsRaw(holdToRaw(hold), `the season hold of room ${roomId}`);
  }
  const houseHolds: Record<string, unknown> = {};
  for (const [roomId, hold] of state.houseHolds) {
    houseHolds[roomId] = instantsRaw(holdToRaw(hold), `the house hold of room ${roomId}`);
  }
  // Built from entries, so an id such as `__proto__` is an own key and not the prototype.
  const heatOutputs = Object.fromEntries(
    [...state.heatOutputs].map(([networkId, output]) => {
      const raw = { on: output.on, since: output.since, pulse: output.pulse };
      return [networkId, instantsRaw(raw, `the heat output of network ${networkId}`, ["since"])];
    }),
  );
  return {
    rooms,
    valves,
    windows,
    season: seasonToRaw(state.season),
    holds,
    house: houseToRaw(state.house),
    house_holds: houseHolds,
    heat_outputs: heatOutputs,
    notices: noticesToRaw(state.notices),
  };
}

/** The notice entries by problem id; an entry's undefined instants are left out. */
function noticesToRaw(notices: NoticeState): Record<string, unknown> {
  return Object.fromEntries(
    [...notices].map(([problemId, entry]) => {
      const raw = {
        severity: entry.severity,
        since: entry.since,
        ...optional("shown_at", entry.shownAt),
        ...optional("pushed_at", entry.pushedAt),
        ...optional("tried_at", entry.triedAt),
      };
      return [
        problemId,
        instantsRaw(raw, `the notice of problem ${problemId}`, [
          "since",
          "shown_at",
          "pushed_at",
          "tried_at",
        ]),
      ];
    }),
  );
}

/** Thrown inside the reader on anything not well formed; never leaves this module. */
const MALFORMED = new Error("malformed thermostat state");

function malformed(): never {
  throw MALFORMED;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object, which holds every `required` key and no key outside `required` and `optional`. */
function objectOf(
  value: unknown,
  required: readonly string[],
  optionalKeys: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return malformed();
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optionalKeys.includes(key)) malformed();
  }
  for (const key of required) if (value[key] === undefined) malformed();
  return value;
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : malformed();
}

/** An instant: a finite number of epoch milliseconds, not negative. */
function instant(value: unknown): number {
  const ms = finite(value);
  return ms >= 0 ? ms : malformed();
}

function text(value: unknown): string {
  return typeof value === "string" ? value : malformed();
}

function flag(value: unknown): boolean {
  return typeof value === "boolean" ? value : malformed();
}

function oneOf<T extends string>(value: unknown, names: readonly T[]): T {
  return names.find((name) => name === value) ?? malformed();
}

function maybe<T>(value: unknown, read: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : read(value);
}

const MODES: readonly ValveMode[] = ["off", "auto", "heat"];
const SOURCES: readonly Origin["source"][] = ["valve", "climate", "api"];
const HELD_KINDS: readonly Held["kind"][] = ["override", "off"];

function originFromRaw(value: unknown): Origin {
  const obj = objectOf(value, ["source"], ["valve_id"]);
  return { source: oneOf(obj.source, SOURCES), valveId: maybe(obj.valve_id, text) };
}

function thermostatFromRaw(value: unknown): Held {
  const kind = oneOf(isRecord(value) ? value.kind : undefined, HELD_KINDS);
  const common = ["kind", "rule", "origin", "since"];
  const obj =
    kind === "override"
      ? objectOf(value, [...common, "target"], ["preset", "ends_at"])
      : objectOf(value, common, ["ends_at"]);
  const held: HeldFields = {
    rule: oneOf(obj.rule, END_RULES),
    endsAt: maybe(obj.ends_at, finite),
    origin: originFromRaw(obj.origin),
    since: finite(obj.since),
  };
  if (kind === "off") return { kind, ...held };
  const preset = maybe(obj.preset, (raw) => oneOf(raw, PRESET_NAMES));
  return { kind, target: finite(obj.target), preset, ...held };
}

const WANTED_KEYS = ["mode", "scheduled"];

function wantedOf(obj: Readonly<Record<string, unknown>>): ThermostatWanted {
  return {
    mode: oneOf(obj.mode, MODES),
    setpoint: maybe(obj.setpoint, finite),
    scheduled: flag(obj.scheduled),
  };
}

function sentFromRaw(value: unknown): SentWrite {
  const obj = objectOf(value, [...WANTED_KEYS, "at", "from"], ["setpoint"]);
  const from = objectOf(obj.from, [], ["mode", "setpoint"]);
  return {
    wanted: wantedOf(obj),
    at: finite(obj.at),
    from: {
      mode: maybe(from.mode, (raw) => oneOf(raw, MODES)),
      setpoint: maybe(from.setpoint, finite),
    },
  };
}

/** Newest first; of equal wanted states the newer is kept; at most `SENT_KEPT`. */
function sentListFromRaw(value: unknown): readonly SentWrite[] {
  if (!Array.isArray(value)) return malformed();
  const writes = (value as readonly unknown[]).map(sentFromRaw).sort((a, b) => b.at - a.at);
  return writes
    .filter(
      (write, i) => !writes.slice(0, i).some((newer) => sameWanted(newer.wanted, write.wanted)),
    )
    .slice(0, SENT_KEPT);
}

function weekFromRaw(value: unknown): SavedWeek {
  const obj = objectOf(value, ["key", "values"]);
  if (!Array.isArray(obj.values)) return malformed();
  return { key: text(obj.key), values: (obj.values as readonly unknown[]).map(finite) };
}

function expectationFromRaw(value: unknown): ValveExpectation {
  const obj = objectOf(value, ["room", "sent"], ["confirmed", "week", "written", "previous"]);
  return {
    roomId: text(obj.room),
    confirmed: maybe(obj.confirmed, (raw) => wantedOf(objectOf(raw, WANTED_KEYS, ["setpoint"]))),
    sent: sentListFromRaw(obj.sent),
    week: maybe(obj.week, weekFromRaw),
    written: maybe(obj.written, weekFromRaw),
    previous: maybe(obj.previous, weekFromRaw),
  };
}

function openingFromRaw(value: unknown): WindowOpening {
  const obj = objectOf(
    value,
    ["started_at"],
    [
      "temperature_since",
      "temperature_ended_at",
      "suspended_at",
      "limit_at",
      "notified_at",
      "dropped_at",
      "ended_at",
    ],
  );
  return {
    startedAt: instant(obj.started_at),
    temperatureSince: maybe(obj.temperature_since, instant),
    temperatureEndedAt: maybe(obj.temperature_ended_at, instant),
    suspendedAt: maybe(obj.suspended_at, instant),
    limitAt: maybe(obj.limit_at, instant),
    notifiedAt: maybe(obj.notified_at, instant),
    droppedAt: maybe(obj.dropped_at, instant),
    endedAt: maybe(obj.ended_at, instant),
  };
}

const GATE_STATES: readonly GateState["state"][] = ["open", "closed"];

function forcedFromRaw(value: unknown): ForcedSeason {
  const obj = objectOf(value, ["season", "at", "until"]);
  return { season: oneOf(obj.season, SEASONS), at: instant(obj.at), until: instant(obj.until) };
}

function gateFromRaw(value: unknown): GateState {
  const obj = objectOf(value, ["state", "since"]);
  return { state: oneOf(obj.state, GATE_STATES), since: instant(obj.since) };
}

function seasonFromRaw(value: unknown): SeasonState {
  const obj = objectOf(value, [], ["forced", "gate"]);
  return { forced: maybe(obj.forced, forcedFromRaw), gate: maybe(obj.gate, gateFromRaw) };
}

function holdFromRaw(value: unknown): SeasonHold {
  const obj = objectOf(value, ["since"], ["dropped_at"]);
  return { since: instant(obj.since), droppedAt: maybe(obj.dropped_at, instant) };
}

function trackerMemoFromRaw(value: unknown): TrackerMemo {
  const obj = objectOf(value, [], ["home", "silent_since"]);
  return { home: maybe(obj.home, flag), silentSince: maybe(obj.silent_since, instant) };
}

function textsFromRaw(value: unknown): readonly string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? (value as readonly unknown[]).map(text) : malformed();
}

/** A memo of 0.12.0 has no `far` and no `trackers`: nothing is known of any tracker. */
function presenceFromRaw(value: unknown): PresenceMemo {
  const obj = objectOf(value, ["occupied"], ["unknown_since", "lost_at", "far", "trackers"]);
  return {
    occupied: flag(obj.occupied),
    unknownSince: maybe(obj.unknown_since, instant),
    lostAt: maybe(obj.lost_at, instant),
    far: textsFromRaw(obj.far),
    trackers: mapFromRaw(obj.trackers, trackerMemoFromRaw),
  };
}

function forcedModeFromRaw(value: unknown): ForcedMode {
  const obj = objectOf(value, ["mode", "at", "rule", "occupied"]);
  return {
    mode: oneOf(obj.mode, HOUSE_MODES),
    at: instant(obj.at),
    rule: oneOf(obj.rule, FORCED_UNTILS),
    occupied: flag(obj.occupied),
  };
}

function plannedFromRaw(value: unknown): PlannedVacation {
  const obj = objectOf(value, ["from", "until"]);
  const from = instant(obj.from);
  const until = instant(obj.until);
  return until > from ? { from, until } : malformed();
}

function pausedFromRaw(value: unknown): HousePause {
  const obj = objectOf(value, ["at", "mode", "reason"]);
  return {
    at: instant(obj.at),
    mode: oneOf(obj.mode, HOUSE_MODES),
    reason: oneOf(obj.reason, HOUSE_REASONS),
  };
}

function eventFromRaw(value: unknown): CalendarEvent {
  const obj = objectOf(value, ["title", "from", "until"]);
  const from = instant(obj.from);
  const until = instant(obj.until);
  return until > from ? { title: text(obj.title), from, until } : malformed();
}

function eventsFromRaw(value: unknown): readonly CalendarEvent[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? (value as readonly unknown[]).map(eventFromRaw) : malformed();
}

function calendarFromRaw(value: unknown): CalendarMemo {
  const obj = objectOf(
    value,
    ["ref", "match"],
    ["event", "started_at", "missed_at", "next", "arrived_at", "dismissed"],
  );
  return {
    ref: text(obj.ref),
    match: text(obj.match),
    event: maybe(obj.event, eventFromRaw),
    startedAt: maybe(obj.started_at, instant),
    missedAt: maybe(obj.missed_at, instant),
    next: maybe(obj.next, eventFromRaw),
    arrivedAt: maybe(obj.arrived_at, instant),
    dismissed: eventsFromRaw(obj.dismissed),
  };
}

/**
 * A house of 0.12.0 has none of `gone_since`, `arrived_at`, `returned_at`, `paused`, `warm_until` and
 * `calendar`. A `calendar` that does not read is left out whole and listed in `dropped`: Home Assistant gives its
 * events again, and without it no Vacation runs by an event.
 */
function houseFromRaw(value: unknown): Readonly<{ house: HouseState; dropped: string[] }> {
  const obj = objectOf(
    value,
    ["mode", "since", "reason"],
    [
      "empty_since",
      "presence",
      "forced",
      "planned",
      "notified_at",
      "gone_since",
      "arrived_at",
      "returned_at",
      "paused",
      "warm_until",
      "calendar",
    ],
  );
  const calendar = readOrUndefined(() => maybe(obj.calendar, calendarFromRaw));
  const house: HouseState = {
    mode: oneOf(obj.mode, HOUSE_MODES),
    since: instant(obj.since),
    reason: oneOf(obj.reason, HOUSE_REASONS),
    emptySince: maybe(obj.empty_since, instant),
    presence: maybe(obj.presence, presenceFromRaw),
    forced: maybe(obj.forced, forcedModeFromRaw),
    planned: maybe(obj.planned, plannedFromRaw),
    notifiedAt: maybe(obj.notified_at, instant),
    goneSince: maybe(obj.gone_since, instant),
    arrivedAt: maybe(obj.arrived_at, instant),
    returnedAt: maybe(obj.returned_at, instant),
    paused: maybe(obj.paused, pausedFromRaw),
    warmUntil: maybe(obj.warm_until, instant),
    calendar,
  };
  const bad = obj.calendar !== undefined && calendar === undefined;
  return { house, dropped: bad ? ["house.calendar"] : [] };
}

function heatOutputFromRaw(value: unknown): HeatOutputState {
  const obj = objectOf(value, ["on", "since", "pulse"]);
  return { on: flag(obj.on), since: instant(obj.since), pulse: flag(obj.pulse) };
}

function noticeFromRaw(value: unknown): NoticeEntry {
  const obj = objectOf(value, ["severity", "since"], ["shown_at", "pushed_at", "tried_at"]);
  return {
    severity: oneOf(obj.severity, ["warning", "error", "critical"]),
    since: instant(obj.since),
    shownAt: maybe(obj.shown_at, instant),
    pushedAt: maybe(obj.pushed_at, instant),
    triedAt: maybe(obj.tried_at, instant),
  };
}

/** An object keyed by id, each item read; a missing one is an empty map. */
function mapFromRaw<T>(value: unknown, read: (value: unknown) => T): ReadonlyMap<string, T> {
  if (value === undefined) return new Map();
  if (!isRecord(value)) return malformed();
  return new Map(Object.entries(value).map(([id, item]) => [id, read(item)]));
}

/** What `read` gives, or undefined when it finds what it reads not well formed. */
function readOrUndefined<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (error === MALFORMED) return undefined;
    throw error;
  }
}

/**
 * The notice entries by problem id, read one by one: an entry that does not read is left out and
 * its path `notices.<problem id>` listed in `dropped`; a value that is not an object gives no
 * entry and `dropped` `["notices"]`; a missing one is an empty map.
 */
function noticesFromRaw(value: unknown): Readonly<{ notices: NoticeState; dropped: string[] }> {
  if (value === undefined) return { notices: new Map(), dropped: [] };
  if (!isRecord(value)) return { notices: new Map(), dropped: ["notices"] };
  const notices = new Map<string, NoticeEntry>();
  const dropped: string[] = [];
  for (const [problemId, item] of Object.entries(value)) {
    const entry = readOrUndefined(() => noticeFromRaw(item));
    if (entry === undefined) dropped.push(`notices.${problemId}`);
    else notices.set(problemId, entry);
  }
  return { notices, dropped };
}

/** The sections of `state.json`, and `version`, which 0.9.0 and before wrote and which is ignored. */
const STATE_KEYS = [
  "version",
  "rooms",
  "valves",
  "windows",
  "season",
  "holds",
  "house",
  "house_holds",
  "heat_outputs",
  "notices",
];

/**
 * The state `readThermostatState` read, and the paths of what it dropped: `house.calendar`, `notices`
 * and `notices.<id>`.
 */
export type ThermostatStateRead = Readonly<{ state: ThermostatState; dropped: readonly string[] }>;

/**
 * Reads `{ rooms, valves, windows, season, holds, house, house_holds, heat_outputs, notices }` of
 * `state.json` (S2, H2, D14). A missing section reads as its default: no room held, no valve
 * expectation, no opening, no forced season and no gate, no hold, the house home since 0 for
 * reason untracked (`INITIAL_HOUSE_STATE`), no heat output state and no notice. A `version` key,
 * written by 0.9.0 and before, is ignored whatever it holds.
 *
 * `notices` is read entry by entry: an entry that does not read (a missing `severity` or `since`,
 * an unknown severity, an unknown key, or an instant `since`, `shown_at`, `pushed_at` or
 * `tried_at` that is not finite or is negative) is dropped and listed as `notices.<problem id>`;
 * a `notices` that is not an object is dropped whole, listed as `notices`. A `calendar` of the house
 * that does not read (a missing `ref` or `match`, an event that does not end after it starts, an
 * unknown key, an instant that is not finite or is negative) is dropped whole, listed as
 * `house.calendar`. `dropped` is empty when nothing was.
 *
 * Undefined for anything else not well formed: a heat output missing `on`, `since` or `pulse`, an
 * unknown season, gate state, house mode, reason or force rule, a planned vacation that does
 * not end after it starts, an unknown key, or an instant of an opening, the
 * season, a hold, the house or a heat output that is not finite or is negative.
 */
export function readThermostatState(raw: unknown): ThermostatStateRead | undefined {
  return readOrUndefined(() => {
    const doc = objectOf(raw, [], STATE_KEYS);
    const rooms = mapFromRaw(doc.rooms, thermostatFromRaw);
    const valves = mapFromRaw(doc.valves, expectationFromRaw);
    const windows = mapFromRaw(doc.windows, openingFromRaw);
    const season =
      doc.season === undefined ? EMPTY_THERMOSTAT_STATE.season : seasonFromRaw(doc.season);
    const holds = mapFromRaw(doc.holds, holdFromRaw);
    const { house, dropped: ofHouse } =
      doc.house === undefined
        ? { house: INITIAL_HOUSE_STATE, dropped: [] }
        : houseFromRaw(doc.house);
    const houseHolds = mapFromRaw(doc.house_holds, holdFromRaw);
    const heatOutputs = mapFromRaw(doc.heat_outputs, heatOutputFromRaw);
    const { notices, dropped: ofNotices } = noticesFromRaw(doc.notices);
    return {
      state: { rooms, valves, windows, season, holds, house, houseHolds, heatOutputs, notices },
      dropped: [...ofHouse, ...ofNotices],
    };
  });
}

/**
 * The state `readThermostatState` reads, without what it dropped: a malformed notice entry or
 * calendar part is left out, anything else malformed gives undefined.
 */
export function thermostatStateFromRaw(raw: unknown): ThermostatState | undefined {
  return readThermostatState(raw)?.state;
}

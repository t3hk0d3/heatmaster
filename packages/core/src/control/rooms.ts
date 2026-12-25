import { adopt } from "../adopt.ts";
import type { JudgedValve } from "../adopt.ts";
import { fitted, managedDesired } from "../desired.ts";
import { trackRoom } from "../feed.ts";
import type { HeatOutputState } from "../heat-output.ts";
import { houseHoldStep, roomMode } from "../house-hold.ts";
import type { HouseHoldStatus } from "../house-hold.ts";
import { awayEndsAt, houseStep, pausedUntil, vacationSpans, warmEndsAt } from "../house-mode.ts";
import type { HouseState, VacationSpan } from "../house-mode.ts";
import type { Membership } from "../ledger.ts";
import { markByAge } from "../memory.ts";
import type { RoomMemory, ValveMemory } from "../memory.ts";
import {
  WEEKDAYS,
  absenceCelsius,
  effectivePresets,
  houseModeSetting,
  seasonOffCelsius,
  sensorId,
  windowTargetCelsius,
} from "../model.ts";
import type { AbsenceMode, Config, Room, Season, SeasonOffSettings } from "../model.ts";
import type { DeviceState } from "../observation.ts";
import { aggregateOutdoor, gateStep, heatingVerdict } from "../outdoor.ts";
import type { GateReason } from "../outdoor.ts";
import { presenceStep } from "../presence.ts";
import { resolveWeek } from "../schedule.ts";
import type { ResolvedWeek } from "../schedule.ts";
import {
  heldReason,
  holdDropSettles,
  holdExempt,
  pruneHolds,
  seasonHoldStep,
} from "../season-hold.ts";
import type { HoldReason, SeasonHoldStatus } from "../season-hold.ts";
import {
  activeForce,
  nextSeasonChange,
  seasonOf,
  seasonSetting,
  seasonSince,
  seasonWeek,
} from "../season.ts";
import type { ForcedSeason } from "../season.ts";
import type { ValveSpec } from "../settings.ts";
import {
  problemRoomNoTemperature,
  problemSensorLivenessUnobservable,
  problemSensorOutOfRange,
  problemSensorStale,
} from "../status.ts";
import type { HouseStatus, Problem, SeasonStatus } from "../status.ts";
import { aggregate, freshness } from "../temperature.ts";
import type { Freshness, RoomTemperature } from "../temperature.ts";
import {
  SCHEDULE,
  THERMOSTAT_SETTLE_MS,
  clampTarget,
  ended,
  overrideLimits,
  roomLimits,
} from "../thermostat-rules.ts";
import type {
  GateState,
  RoomLimits,
  SeasonHold,
  Thermostat,
  ThermostatState,
  ValveExpectation,
} from "../thermostat.ts";
import { calendarRead, calendarStep, vacationUntil } from "../vacation-calendar.ts";
import { vacationWeek } from "../vacation.ts";
import {
  pruneOpenings,
  trailKeepMs,
  windowDropSettles,
  windowProblems,
  windowSense,
} from "../window-room.ts";
import type { WindowSense } from "../window-room.ts";
import { noteTrails, windowHolds, windowStep } from "../window.ts";
import type { Trails, WindowOpening } from "../window.ts";
import { judgedValve, noteAll, scheduleHeard, startMemory } from "./valve.ts";
import type { ValveThermostat } from "./valve.ts";
import type { Effect, World } from "./world.ts";

// Rooms ------------------------------------------------------------------------------------------

/**
 * A room's window in the tick. `sense` is what its step reads; `celsius` is the window's target.
 * `opening` is the saved one until the step, then the step's. `holdsValves`, `limitReached` and
 * `dismissed` are the step's (false before it).
 */
type RoomWindow = Readonly<{
  sense: WindowSense;
  celsius: number;
  opening: WindowOpening | undefined;
  holdsValves: boolean;
  limitReached: boolean;
  dismissed: boolean;
}>;

/**
 * A room's season hold in the tick (plan 3c). `reason` undefined: the room is not held (always so
 * while the state file is unreadable). `settings` are the room's `seasonOff` and `celsius` its
 * target. `hold` is the saved one until the step, then the step's. `holdsValves` and `status` are
 * the step's (false and undefined before it).
 */
type RoomSeason = Readonly<{
  reason: HoldReason | undefined;
  season: Season;
  settings: SeasonOffSettings;
  celsius: number;
  hold: SeasonHold | undefined;
  holdsValves: boolean;
  status: SeasonHoldStatus | undefined;
}>;

/**
 * A room's mode in the tick (plan 3d, H11, H12). `mode` undefined: the room has no mode (always so
 * while the state file is unreadable). `celsius` is the mode's target for the room (the frost
 * preset with no mode). `hold` is the saved one until the step, then the step's. `holdsValves` and
 * `status` are the step's (false and undefined before it); `holdsValves` is false while the window
 * or the season hold holds the valves.
 */
type RoomHouse = Readonly<{
  mode: AbsenceMode | undefined;
  celsius: number;
  hold: SeasonHold | undefined;
  holdsValves: boolean;
  status: HouseHoldStatus | undefined;
}>;

/**
 * `thermostat` undefined: the state file is unreadable. `frost` is the room's frost preset.
 * `settling`: no mode or setpoint is written to the room's valves (R6, W6). `personChange`: judging
 * found a person's change in the room this tick, whatever it did to the thermostat (T6-I1).
 */
export type RoomPlan = Readonly<{
  room: Room;
  week: ResolvedWeek;
  temperature: RoomTemperature;
  fresh: Freshness;
  rm: RoomMemory;
  thermostat: Thermostat | undefined;
  frost: number;
  settling: boolean;
  personChange: boolean;
  window: RoomWindow;
  season: RoomSeason;
  house: RoomHouse;
}>;

/** The vacation a room's week is overlaid with (H9): the house's spans at the room's °C. */
export type RoomVacation = Readonly<{ spans: readonly VacationSpan[]; celsius: number }>;

/**
 * The room's vacation at `nowMs`: the house's vacation spans (`vacationSpans`, H8) at the room's
 * Vacation °C (`absenceCelsius`). Undefined when there is no span, the house state is unreadable,
 * the room's schedule does not exist, the room ignores house modes, or the schedule ignores
 * vacation (H11).
 */
export function roomVacation(
  config: Config,
  room: Room,
  house: HouseState | undefined,
  nowMs: number,
): RoomVacation | undefined {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  if (house === undefined || schedule === undefined || room.houseModes === "ignore") {
    return undefined;
  }
  const setting = houseModeSetting(schedule, "vacation");
  const celsius = absenceCelsius(config, room, setting, "vacation");
  if (celsius === undefined) return undefined;
  const spans = vacationSpans(house, config.settings.houseModes, nowMs);
  return spans.length === 0 ? undefined : { spans, celsius };
}

/**
 * The room's week at `now`: its schedule's composite week (`seasonWeek`, S3) under `forced`, the
 * state's active force (`activeForce`), with the room's presets resolved, then overlaid with the
 * room's `vacation` (`vacationWeek`, H9). Undefined when the room has no plan: its schedule does
 * not exist or a day of the composite is empty.
 */
export function roomWeek(
  config: Config,
  room: Room,
  forced: ForcedSeason | undefined,
  vacation: RoomVacation | undefined,
  now: Temporal.ZonedDateTime,
): ResolvedWeek | undefined {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  if (schedule === undefined) return undefined;
  const week = seasonWeek(schedule, config.settings.seasons.starts, forced, now);
  if (WEEKDAYS.some((day) => week[day].length === 0)) return undefined;
  const resolved = resolveWeek(week, effectivePresets(config, room));
  return vacation === undefined
    ? resolved
    : vacationWeek(resolved, vacation.spans, vacation.celsius, now);
}

/** An override or off made less than `THERMOSTAT_SETTLE_MS` ago, and not in the future (R6). */
function settles(thermostat: Thermostat | undefined, nowMs: number): boolean {
  if (thermostat === undefined || thermostat.kind === "schedule") return false;
  const age = nowMs - thermostat.since;
  return age >= 0 && age < THERMOSTAT_SETTLE_MS;
}

/**
 * The house's season in the tick (plan 3c): the active season under the active force, the outdoor
 * aggregate, and the gate after its step with the reason it gives. `gate` and `reason` are
 * undefined while the state file is unreadable: no gate is tracked and no room is held (R10).
 */
type SeasonView = Readonly<{
  season: Season;
  forced: ForcedSeason | undefined;
  celsius: number | undefined;
  lowest: number | undefined;
  samples: number;
  gate: GateState | undefined;
  reason: GateReason | undefined;
}>;

/** The season view at the world's now over `state` (undefined: unreadable), after expiry. */
export function seasonView(
  config: Config,
  world: World,
  state: ThermostatState | undefined,
  nowMs: number,
): SeasonView {
  const { starts, outdoor } = config.settings.seasons;
  const forced = activeForce(state?.season.forced, nowMs);
  const season = seasonOf(world.now.toPlainDate(), starts, forced, world.now.timeZoneId);
  const { celsius, lowest, samples } =
    world.outdoor === undefined
      ? { celsius: undefined, lowest: undefined, samples: 0 }
      : aggregateOutdoor(world.outdoor, outdoor.method, outdoor.windowMs, nowMs);
  if (state === undefined) {
    return { season, forced, celsius, lowest, samples, gate: undefined, reason: undefined };
  }
  const step = gateStep(state.season.gate, celsius, outdoor, world.outdoor?.watchedAt, nowMs);
  return { season, forced, celsius, lowest, samples, gate: step.gate, reason: step.reason };
}

/** The state with the view's gate saved; `state` itself when it is already the saved one. */
export function withGate(
  state: ThermostatState | undefined,
  view: SeasonView | undefined,
): ThermostatState | undefined {
  if (state === undefined || view?.gate === undefined || view.gate === state.season.gate) {
    return state;
  }
  return { ...state, season: { ...state.season, gate: view.gate } };
}

/**
 * The house step of the tick (H5–H7, H14) over `state` (readable, the gate saved): the presence
 * step and the calendar step at now over the saved memos, then `houseStep`. Returns the state with
 * the stepped house (`state` itself when the house is unchanged), the house's status, and the Away
 * notice to emit (undefined: none).
 */
export function stepHouseMode(
  config: Config,
  world: World,
  state: ThermostatState,
  nowMs: number,
): Readonly<{ state: ThermostatState; status: HouseStatus; notice: Effect | undefined }> {
  const settings = config.settings.houseModes;
  const presence = presenceStep(settings.presence, world.presence, state.house.presence, nowMs);
  const calendar = calendarStep(
    state.house.calendar,
    world.calendar,
    settings.vacation,
    state.house.planned,
    world.now,
  );
  const step = houseStep(
    state.house,
    presence.verdict,
    presence.memo,
    calendar,
    settings,
    world.now,
  );
  const house = step.state;
  const { calendar: taken } = house;
  const notice: Effect | undefined =
    step.notice === "notify"
      ? { kind: "notifyAway" }
      : step.notice === "dismiss"
        ? { kind: "dismissAway" }
        : undefined;
  return {
    state: house === state.house ? state : { ...state, house },
    status: {
      mode: house.mode,
      since: house.since,
      reason: house.reason,
      forced: house.forced,
      planned: house.planned,
      verdict: presence.verdict,
      emptySince: house.emptySince,
      awayEndsAt: awayEndsAt(house, settings, world.now),
      pausedUntil: pausedUntil(house, settings, world.now),
      warmUntil: warmEndsAt(house, settings, world.now),
      vacationEnd: settings.vacation.end,
      calendar:
        taken?.event === undefined
          ? undefined
          : {
              event: taken.event,
              startedAt: taken.startedAt,
              until: vacationUntil(taken.event, taken),
            },
      calendarRead: calendarRead(settings.vacation, world.calendar),
    },
    notice,
  };
}

/**
 * The house's season status (S4, S10): the force only while `now < until`; without a tracked gate
 * heating follows the season alone (`no_source` in Autumn/Spring).
 */
export function seasonStatus(
  config: Config,
  world: World,
  view: SeasonView,
  nowMs: number,
): SeasonStatus {
  const { starts, outdoor } = config.settings.seasons;
  const since = seasonSince(starts, view.forced, world.now);
  const heating =
    view.gate === undefined || view.reason === undefined
      ? heatingVerdict(view.season, since, { state: "open", since }, "no_source")
      : heatingVerdict(view.season, since, view.gate, view.reason);
  return {
    season: view.season,
    forced: view.forced !== undefined && nowMs < view.forced.until ? view.forced : undefined,
    nextChange: nextSeasonChange(starts, view.forced, world.now),
    heating,
    gate: view.gate,
    outdoor: {
      source: outdoor.source,
      celsius: view.celsius,
      lowest: view.lowest,
      samples: view.samples,
      method: outdoor.method,
      windowMs: outdoor.windowMs,
      state: world.outdoor?.state,
    },
  };
}

/**
 * Why the room is held (S6): never while the state file is unreadable (no gate is tracked);
 * otherwise `heldReason` for its schedule's setting of the active season.
 */
function roomHoldReason(config: Config, room: Room, view: SeasonView): HoldReason | undefined {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  if (schedule === undefined || view.gate === undefined) return undefined;
  return heldReason(seasonSetting(schedule, view.season), view.season, view.gate);
}

/**
 * The room's mode before its step (H11): none while the state file is unreadable; otherwise
 * `roomMode` for the house's mode, whether the house is `occupied`, and its schedule's settings,
 * at the mode's target for the room (`absenceCelsius`). The saved house hold comes along. A room
 * that ignores house modes has no mode.
 */
function roomHouse(
  config: Config,
  room: Room,
  thermostats: ThermostatState | undefined,
  occupied: boolean,
): RoomHouse {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  const frost = effectivePresets(config, room).frost;
  const hold = thermostats?.houseHolds.get(room.id);
  const none: RoomHouse = {
    mode: undefined,
    celsius: frost,
    hold,
    holdsValves: false,
    status: undefined,
  };
  if (thermostats === undefined || schedule === undefined || room.houseModes === "ignore") {
    return none;
  }
  const mode = roomMode(
    thermostats.house.mode,
    occupied,
    houseModeSetting(schedule, "away"),
    houseModeSetting(schedule, "vacation"),
  );
  if (mode === undefined) return none;
  const celsius = absenceCelsius(config, room, houseModeSetting(schedule, mode), mode) ?? frost;
  return { ...none, mode, celsius };
}

/** The house is frozen (or unlinked): contacts and sensors are unknown (W13). */
export function houseFrozen(world: World): boolean {
  return world.house.kind !== "live";
}

/**
 * Each room whose schedule exists and has no empty day (`roomWeek` at the world's now, under the
 * active force of `thermostats`); others are left out. Each plan carries the room's thermostat
 * and saved opening from `thermostats` (undefined: unreadable) and what its window step reads, its
 * saved hold with why the season holds it under `view`, and its mode under the house's mode and
 * whether the house is `occupied` (`roomHouse`) with its saved house hold. The drop trails are
 * noted first (W5): the planned rooms' used sensors, kept for the longest `within` and `still` of
 * those rooms.
 */
export function planRooms(
  config: Config,
  rooms: readonly Room[],
  world: World,
  nowMs: number,
  thermostats: ThermostatState | undefined,
  view: SeasonView,
  occupied: boolean,
): Readonly<{ plans: ReadonlyMap<string, RoomPlan>; trails: Trails }> {
  const found: [Room, ResolvedWeek, RoomTemperature][] = [];
  const forced = activeForce(thermostats?.season.forced, nowMs);
  for (const room of rooms) {
    const vacation = roomVacation(config, room, thermostats?.house, nowMs);
    const week = roomWeek(config, room, forced, vacation, world.now);
    if (week === undefined) continue;
    const temperature = aggregate(
      room.sensors,
      world.sensors,
      nowMs,
      config.settings.sensorStaleAfterMs,
    );
    found.push([room, week, temperature]);
  }
  const used = new Set(found.flatMap(([, , temperature]) => temperature.used));
  const keepMs = trailKeepMs(found.map(([room]) => room));
  const trails = noteTrails(world.memory.trails, world.sensors, used, keepMs, nowMs);
  const frozen = houseFrozen(world);
  const plans = new Map<string, RoomPlan>();
  for (const [room, week, temperature] of found) {
    const fresh = freshness(room.sensors, temperature);
    const old = world.memory.rooms.get(room.id) ?? { freshSince: undefined };
    const thermostat =
      thermostats === undefined ? undefined : (thermostats.rooms.get(room.id) ?? SCHEDULE);
    const opening = thermostats?.windows.get(room.id);
    plans.set(room.id, {
      room,
      week,
      temperature,
      fresh,
      rm: trackRoom(old, fresh, nowMs),
      thermostat,
      frost: effectivePresets(config, room).frost,
      settling: settles(thermostat, nowMs),
      personChange: false,
      window: {
        sense: windowSense(room, opening, world.contacts, trails, frozen, nowMs),
        celsius: windowTargetCelsius(config, room),
        opening,
        holdsValves: false,
        limitReached: false,
        dismissed: false,
      },
      season: {
        reason: thermostats === undefined ? undefined : roomHoldReason(config, room, view),
        season: view.season,
        settings: room.seasonOff,
        celsius: seasonOffCelsius(config, room),
        hold: thermostats?.holds.get(room.id),
        holdsValves: false,
        status: undefined,
      },
      house: roomHouse(config, room, thermostats, occupied),
    });
  }
  return { plans, trails };
}

/**
 * Runs each judged room's window step (while the state is readable). `before` holds the plans
 * before judging. A person's change judged while the saved opening held the room counts, whatever
 * it did to the thermostat (W6, T6-I1). Under `ignore` its adoption is discarded (the room keeps
 * the thermostat it had) and the opening's `droppedAt` is now; the expectations adoption recorded
 * stay. While the opening holds the valves only a dropped change settles them; otherwise 3a's
 * settle holds, and a dropped change settles them too.
 */
function stepWindows(
  plans: ReadonlyMap<string, RoomPlan>,
  before: ReadonlyMap<string, RoomPlan>,
  nowMs: number,
): ReadonlyMap<string, RoomPlan> {
  const stepped = new Map<string, RoomPlan>();
  for (const [roomId, plan] of plans) {
    const previous = before.get(roomId) ?? plan;
    if (plan.thermostat === undefined || previous.thermostat === undefined) {
      stepped.set(roomId, plan);
      continue;
    }
    const { sense, opening: saved } = plan.window;
    const personChange = plan.personChange && windowHolds(saved, sense.settings);
    const ignored = personChange && sense.settings.manualChange === "ignore";
    const thermostat = ignored ? previous.thermostat : plan.thermostat;
    const step = windowStep(
      saved,
      { ...sense, personChange, thermostatOff: thermostat.kind === "off" },
      nowMs,
    );
    const opening =
      ignored && step.opening !== undefined ? { ...step.opening, droppedAt: nowMs } : step.opening;
    const dropSettles = windowDropSettles(opening, nowMs);
    stepped.set(roomId, {
      ...plan,
      thermostat,
      settling: step.holdsValves ? dropSettles : settles(thermostat, nowMs) || dropSettles,
      window: {
        ...plan.window,
        opening,
        holdsValves: step.holdsValves,
        limitReached: step.limitReached,
        dismissed: step.dismissed,
      },
    });
  }
  return stepped;
}

/**
 * Runs each planned room's season hold step after the window step (while the state is readable).
 * `before` holds the plans before judging. A person's change is the hold's only when the saved
 * opening did not hold the valves (S7); under `ignore` its adoption is discarded and the hold's
 * `droppedAt` is now (an exempt override keeps heating); the expectations adoption recorded stay.
 * While the opening holds the valves its settle stands; while the hold does, only a dropped change
 * (the hold's, or the window's within its settle) settles them; otherwise a dropped change settles
 * them too.
 */
function stepSeasons(
  plans: ReadonlyMap<string, RoomPlan>,
  before: ReadonlyMap<string, RoomPlan>,
  nowMs: number,
): ReadonlyMap<string, RoomPlan> {
  const stepped = new Map<string, RoomPlan>();
  for (const [roomId, plan] of plans) {
    const previous = before.get(roomId) ?? plan;
    if (plan.thermostat === undefined || previous.thermostat === undefined) {
      stepped.set(roomId, plan);
      continue;
    }
    const { season } = plan;
    const step = seasonHoldStep(
      season.hold,
      {
        reason: season.reason,
        season: season.season,
        settings: season.settings,
        thermostat: plan.thermostat,
        previous: previous.thermostat,
        personChange: plan.personChange,
        windowHeld: windowHolds(previous.window.opening, plan.window.sense.settings),
      },
      nowMs,
    );
    // The window's settle stands while it holds the valves; a held room settles only for a dropped
    // change, the window's (one that closed within the settle) or the hold's; otherwise both add
    // to 3a's.
    const dropSettles =
      holdDropSettles(step.hold, nowMs) || windowDropSettles(plan.window.opening, nowMs);
    let settling = plan.settling;
    if (!plan.window.holdsValves) {
      settling = step.holdsValves ? dropSettles : plan.settling || dropSettles;
    }
    stepped.set(roomId, {
      ...plan,
      thermostat: step.thermostat,
      settling,
      season: { ...season, hold: step.hold, holdsValves: step.holdsValves, status: step.status },
    });
  }
  return stepped;
}

/** The saved season hold held the room's valves before this tick (`before` holds that plan). */
function seasonHeld(plan: RoomPlan): boolean {
  const { hold, settings } = plan.season;
  const thermostat = plan.thermostat;
  return (
    hold !== undefined &&
    thermostat !== undefined &&
    thermostat.kind !== "off" &&
    !holdExempt(thermostat, hold, settings.manualChange)
  );
}

/**
 * Runs each planned room's house hold step after the season hold step (while the state is
 * readable, H12). `before` holds the plans before judging. A person's change is the house hold's
 * only when neither the saved opening nor the saved season hold held the valves; under the room's
 * `houseModeChange` `ignore` its adoption is discarded and the hold's `droppedAt` is now. The Away
 * hold does not hold the valves while the window or the season hold does. While either of those
 * holds them their settle stands; while the Away hold does, only a dropped change (the house
 * hold's, the season hold's or the window's) settles them; otherwise a dropped change of the house
 * hold settles them too.
 */
function stepHouse(
  plans: ReadonlyMap<string, RoomPlan>,
  before: ReadonlyMap<string, RoomPlan>,
  nowMs: number,
): ReadonlyMap<string, RoomPlan> {
  const stepped = new Map<string, RoomPlan>();
  for (const [roomId, plan] of plans) {
    const previous = before.get(roomId) ?? plan;
    if (plan.thermostat === undefined || previous.thermostat === undefined) {
      stepped.set(roomId, plan);
      continue;
    }
    const { window, season, house } = plan;
    const step = houseHoldStep(
      house.hold,
      {
        mode: house.mode,
        celsius: house.celsius,
        manualChange: plan.room.houseModeChange,
        thermostat: plan.thermostat,
        previous: previous.thermostat,
        personChange: plan.personChange,
        aboveHeld:
          windowHolds(previous.window.opening, plan.window.sense.settings) || seasonHeld(previous),
      },
      nowMs,
    );
    const above = window.holdsValves || season.holdsValves;
    const holdsValves = step.holdsValves && !above;
    const status =
      step.status === undefined || step.status.holdsValves === holdsValves
        ? step.status
        : { ...step.status, holdsValves };
    const houseDrop = holdDropSettles(step.hold, nowMs);
    const dropSettles =
      houseDrop || holdDropSettles(season.hold, nowMs) || windowDropSettles(window.opening, nowMs);
    let settling = plan.settling;
    if (!above) settling = holdsValves ? dropSettles : plan.settling || houseDrop;
    stepped.set(roomId, {
      ...plan,
      thermostat: step.thermostat,
      settling,
      house: { ...house, hold: step.hold, holdsValves, status },
    });
  }
  return stepped;
}

/** The window, season hold and house hold steps, in that order (`before`: the plans before judging). */
export function stepRooms(
  plans: ReadonlyMap<string, RoomPlan>,
  before: ReadonlyMap<string, RoomPlan>,
  nowMs: number,
): ReadonlyMap<string, RoomPlan> {
  return stepHouse(stepSeasons(stepWindows(plans, before, nowMs), before, nowMs), before, nowMs);
}

/** The specs of the room's managed valves that have one. */
export function roomSpecs(
  world: World,
  room: Room,
  kinds: ReadonlyMap<string, Membership>,
): readonly ValveSpec[] {
  return room.valves.flatMap(({ valveId }) => {
    const spec = kinds.get(valveId) === "managed" ? world.devices.get(valveId)?.spec : undefined;
    return spec === undefined ? [] : [spec];
  });
}

/**
 * The override held to its limits (R4, F2): an override without a preset to the room's override
 * limits, one with a preset to the valves' range only; its rule, end, origin and start are kept.
 * The thermostat itself when it is no override, already inside, or the room has no valves' range.
 */
function heldToLimits(
  thermostat: Thermostat,
  room: Room,
  valves: RoomLimits | undefined,
): Thermostat {
  if (thermostat.kind !== "override") return thermostat;
  const limits = thermostat.preset === undefined ? overrideLimits(valves, room.limits) : valves;
  if (limits === undefined) return thermostat;
  const { target } = thermostat;
  if (target >= limits.min && target <= limits.max) return thermostat;
  return { ...thermostat, target: clampTarget(target, limits) };
}

/**
 * The thermostat state after the tick's own changes (undefined while unreadable), the same object
 * when nothing changed:
 * - an ended override or off of a planned room that holds a managed valve is back on its schedule,
 *   an override also once the room's longest override has passed since its start (`ended`, R5);
 * - an override of a resolved room outside its limits is held to them (`heldToLimits`);
 * - while the house is live and the config readable, a room that is not resolved is dropped (R16);
 * - a forced season that no longer steers the week (`activeForce`, S4) is dropped.
 */
export function nextThermostats(
  world: World,
  config: Config | undefined,
  resolved: readonly Room[],
  kinds: ReadonlyMap<string, Membership>,
  nowMs: number,
): ThermostatState | undefined {
  const state = world.thermostats;
  if (state === undefined) return undefined;
  const forced = activeForce(state.season.forced, nowMs);
  const season = forced === state.season.forced ? state.season : { ...state.season, forced };
  const rooms = new Map(state.rooms);
  let held = false;
  for (const room of resolved) {
    const thermostat = rooms.get(room.id);
    if (thermostat === undefined) continue;
    if (!ended(thermostat, room, nowMs)) {
      const kept = heldToLimits(thermostat, room, roomLimits(roomSpecs(world, room, kinds)));
      if (kept !== thermostat) {
        rooms.set(room.id, kept);
        held = true;
      }
      continue;
    }
    const vacation =
      config === undefined ? undefined : roomVacation(config, room, state.house, nowMs);
    const planned =
      config !== undefined && roomWeek(config, room, forced, vacation, world.now) !== undefined;
    const managed = room.valves.some(({ valveId }) => kinds.get(valveId) === "managed");
    if (planned && managed) rooms.delete(room.id);
  }
  if (world.house.kind === "live" && config !== undefined) {
    const ids = new Set(resolved.map((room) => room.id));
    for (const roomId of [...rooms.keys()]) if (!ids.has(roomId)) rooms.delete(roomId);
  }
  if (!held && rooms.size === state.rooms.size && season === state.season) return state;
  return { ...state, rooms, season };
}

/** A valve's memory marked by age, with this tick's desired schedule values noted. */
function scheduleNoted(
  world: World,
  valveId: string,
  spec: ValveSpec,
  week: ResolvedWeek,
  state: DeviceState | undefined,
): ValveMemory {
  const nowMs = world.now.epochMilliseconds;
  const old = world.memory.valves.get(valveId) ?? startMemory(world, valveId, spec);
  const vm = markByAge(old, spec, nowMs);
  return noteAll(vm, spec, managedDesired(spec, week, state, undefined, false));
}

/**
 * Judges every managed valve with a spec of each planned room and adopts a person's change as the
 * room's state (R3–R5), its target held to the room's override limits (R4). Returns the
 * plans with the adopted thermostats (settling from their start) and each judged valve's judging,
 * with `resend` for a valve whose report, heard after its schedule's last write, shows a point of
 * the week it ran before. Nothing is judged while the state file is unreadable (R10).
 */
export function judgeRooms(
  world: World,
  plans: ReadonlyMap<string, RoomPlan>,
  kinds: ReadonlyMap<string, Membership>,
  state: ThermostatState | undefined,
  nowMs: number,
): Readonly<{
  plans: ReadonlyMap<string, RoomPlan>;
  valves: ReadonlyMap<string, ValveThermostat>;
}> {
  const valves = new Map<string, ValveThermostat>();
  if (state === undefined) return { plans, valves };
  const judgedPlans = new Map<string, RoomPlan>();
  const heardSince = new Set<string>();
  for (const [roomId, plan] of plans) {
    const judged: JudgedValve[] = [];
    for (const { valveId } of plan.room.valves) {
      const view = world.devices.get(valveId);
      const spec = view?.spec;
      if (kinds.get(valveId) !== "managed" || view === undefined || spec === undefined) continue;
      const vm = scheduleNoted(world, valveId, spec, plan.week, view.state);
      const expectation = state.valves.get(valveId);
      judged.push(judgedValve(valveId, spec, plan, view.state, vm, expectation, world.now));
      // Only a report heard after the schedule's last write tells that write did not land.
      const days = fitted(plan.week, spec).days;
      if (view.state !== undefined && scheduleHeard(vm, spec, view.state, days)) {
        heardSince.add(valveId);
      }
    }
    const limits = overrideLimits(roomLimits(judged.map((j) => j.spec)), plan.room.limits);
    if (plan.thermostat === undefined || limits === undefined) {
      judgedPlans.set(roomId, plan);
      continue;
    }
    const adoption = adopt({
      room: plan.room,
      thermostat: plan.thermostat,
      valves: judged,
      limits,
      week: plan.week,
      now: world.now,
    });
    const thermostat = adoption.thermostat;
    const personChange = adoption.personChange;
    judgedPlans.set(
      roomId,
      thermostat === plan.thermostat
        ? { ...plan, personChange }
        : { ...plan, thermostat, settling: settles(thermostat, nowMs), personChange },
    );
    for (const j of judged) {
      const expectation = adoption.expectations.get(j.valveId);
      const resend = adoption.resend.has(j.valveId) && heardSince.has(j.valveId);
      if (expectation !== undefined) valves.set(j.valveId, { judged: j, expectation, resend });
    }
  }
  return { plans: judgedPlans, valves };
}

/**
 * The state the tick saves (R22): the planned rooms' thermostats, openings, holds and house holds
 * and the run valves' expectations over `given` (which already holds the season state: the force
 * dropped once ended, the gate; and the stepped house); while `prune` holds (the house live, the
 * config readable), the expectation of a valve that is not managed is dropped, unless its
 * membership is frozen (R16), and so are the opening (W14), the hold (S6) and the house hold (H12)
 * of a room that is not resolved, the opening listed in `dismissed` when it was active past its
 * limit; `heatOutputs` are the networks' output states after the heat step. `given` itself when
 * nothing changed.
 */
export function committed(
  given: ThermostatState,
  plans: ReadonlyMap<string, RoomPlan>,
  expectations: ReadonlyMap<string, ValveExpectation>,
  kinds: ReadonlyMap<string, Membership>,
  prune: ReadonlySet<string> | undefined,
  heatOutputs: ReadonlyMap<string, HeatOutputState>,
): Readonly<{ state: ThermostatState; dismissed: readonly string[] }> {
  let changed = heatOutputs !== given.heatOutputs;
  const rooms = new Map(given.rooms);
  for (const [roomId, plan] of plans) {
    const thermostat = plan.thermostat;
    if (thermostat === undefined || thermostat === (given.rooms.get(roomId) ?? SCHEDULE)) continue;
    if (thermostat.kind === "schedule") rooms.delete(roomId);
    else rooms.set(roomId, thermostat);
    changed = true;
  }
  let windows: ReadonlyMap<string, WindowOpening> = given.windows;
  const opened = new Map(given.windows);
  for (const [roomId, plan] of plans) {
    const opening = plan.window.opening;
    if (plan.thermostat === undefined || opening === given.windows.get(roomId)) continue;
    if (opening === undefined) opened.delete(roomId);
    else opened.set(roomId, opening);
    windows = opened;
    changed = true;
  }
  let dismissed: readonly string[] = [];
  if (prune !== undefined) {
    const pruned = pruneOpenings(windows, prune);
    if (pruned.windows !== windows) changed = true;
    windows = pruned.windows;
    dismissed = pruned.dismissed;
  }
  let holds: ReadonlyMap<string, SeasonHold> = given.holds;
  const held = new Map(given.holds);
  for (const [roomId, plan] of plans) {
    const hold = plan.season.hold;
    if (plan.thermostat === undefined || hold === given.holds.get(roomId)) continue;
    if (hold === undefined) held.delete(roomId);
    else held.set(roomId, hold);
    holds = held;
    changed = true;
  }
  if (prune !== undefined) {
    const pruned = pruneHolds(holds, prune);
    if (pruned !== holds) changed = true;
    holds = pruned;
  }
  let houseHolds: ReadonlyMap<string, SeasonHold> = given.houseHolds;
  const housed = new Map(given.houseHolds);
  for (const [roomId, plan] of plans) {
    const hold = plan.house.hold;
    if (plan.thermostat === undefined || hold === given.houseHolds.get(roomId)) continue;
    if (hold === undefined) housed.delete(roomId);
    else housed.set(roomId, hold);
    houseHolds = housed;
    changed = true;
  }
  if (prune !== undefined) {
    const pruned = pruneHolds(houseHolds, prune);
    if (pruned !== houseHolds) changed = true;
    houseHolds = pruned;
  }
  const valves = new Map(given.valves);
  for (const [valveId, expectation] of expectations) {
    if (given.valves.get(valveId) === expectation) continue;
    valves.set(valveId, expectation);
    changed = true;
  }
  if (prune !== undefined) {
    for (const valveId of [...valves.keys()]) {
      const kind = kinds.get(valveId);
      if (kind === "managed" || kind === "frozen") continue;
      valves.delete(valveId);
      changed = true;
    }
  }
  return {
    state: changed ? { ...given, rooms, valves, windows, holds, houseHolds, heatOutputs } : given,
    dismissed,
  };
}

export function roomProblems(plan: RoomPlan, world: World): readonly Problem[] {
  const problems: Problem[] = [];
  if (plan.fresh === "stale") problems.push(problemRoomNoTemperature(plan.room.id));
  for (const id of plan.temperature.stale) problems.push(problemSensorStale(id));
  for (const id of plan.temperature.invalid) problems.push(problemSensorOutOfRange(id));
  for (const sensor of plan.room.sensors) {
    const id = sensorId(sensor);
    if (world.unobservableSensors.has(id)) problems.push(problemSensorLivenessUnobservable(id));
  }
  const { sense, opening } = plan.window;
  problems.push(
    ...windowProblems(
      plan.room.id,
      sense.settings,
      sense.contacts,
      opening,
      plan.thermostat?.kind === "off",
    ),
  );
  return problems;
}

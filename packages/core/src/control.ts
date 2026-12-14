import { adopt, recorded, savedWeek, scheduledAuto, withWeek, withWritten } from "./adopt.ts";
import type { JudgedValve } from "./adopt.ts";
import { childLockStep } from "./child-lock.ts";
import type { ChildLockStep, LockEdit } from "./child-lock.ts";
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
} from "./desired.ts";
import type { Desired } from "./desired.ts";
import {
  SCHEDULE_LOOKBACK_MS,
  pointChangeBetween,
  scheduleStep,
  stepBattery,
  warmingStep,
} from "./health.ts";
import type { ScheduleCheck, Warming } from "./health.ts";
import { FEED_LOST_AFTER_MS, pushDue, pushed, stopped, trackRoom, wantedSource } from "./feed.ts";
import { EMPTY_ROOM_HEAT, roomHeatRequest, runningValves } from "./heat-demand.ts";
import type {
  HeatHeldOff,
  HeatRequest,
  HeatValveInput,
  RoomHeatInput,
  RoomHeatMemory,
} from "./heat-demand.ts";
import { heatNetworksOf, networkTiming, valveHeatNetwork } from "./heat-network.ts";
import {
  INITIAL_HEAT_OUTPUT,
  entityIdOf,
  heatHold,
  heatOutputCommand,
  heatOutputStep,
  inputsStale,
} from "./heat-output.ts";
import type {
  HeatNetworkMemory,
  HeatOutputReading,
  HeatOutputState,
  OutputMemory,
} from "./heat-output.ts";
import { roomOfValves, roomsOf } from "./house.ts";
import type { HouseInput } from "./house.ts";
import { houseHoldStep, roomMode } from "./house-hold.ts";
import type { HouseHoldStatus } from "./house-hold.ts";
import { houseStep, vacationSpans } from "./house-mode.ts";
import type { HouseState, VacationSpan } from "./house-mode.ts";
import { reconcile } from "./join.ts";
import type { Pending } from "./join.ts";
import { AUTO_SETTLE_MS } from "./profiles/sonoff-trvzb.ts";
import { memberships, withoutRecord } from "./ledger.ts";
import type { ConfigState, Ledger, Membership, StoredConfig, ValveRecord } from "./ledger.ts";
import { mark, markByAge, markedReady, needsAsk, newValveMemory, since } from "./memory.ts";
import type { HeatMemory, Mark, Memory, RoomMemory, ValveMemory } from "./memory.ts";
import {
  DEFAULT_NOTIFICATIONS,
  WEEKDAYS,
  absenceCelsius,
  effectivePresets,
  houseModeSetting,
  seasonOffCelsius,
  sensorId,
  windowTargetCelsius,
} from "./model.ts";
import type {
  AbsenceMode,
  Config,
  HouseMode,
  Room,
  Season,
  SeasonOffSettings,
  Weekday,
} from "./model.ts";
import { noticeScope, planNotices } from "./notices.ts";
import type { NoticeEffect, NoticeOutcome } from "./notices.ts";
import { EDIT_GROUP_SETTLE_MS, VALVE_SILENT_AFTER_MS, liveness, newState } from "./observation.ts";
import type { DeviceState, Liveness } from "./observation.ts";
import { aggregateOutdoor, gateStep, heatingVerdict, outdoorProblems } from "./outdoor.ts";
import type { GateReason, OutdoorReading } from "./outdoor.ts";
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
  notHolding,
  spend,
} from "./pacing.ts";
import { presenceProblems, presenceStep } from "./presence.ts";
import type { PresenceInput } from "./presence.ts";
import { activePoint, resolveWeek } from "./schedule.ts";
import type { FittedWeek, ResolvedWeek } from "./schedule.ts";
import {
  activeForce,
  nextSeasonChange,
  seasonOf,
  seasonSetting,
  seasonSince,
  seasonWeek,
} from "./season.ts";
import type { ForcedSeason } from "./season.ts";
import {
  heldReason,
  holdDropSettles,
  holdExempt,
  pruneHolds,
  seasonHoldStep,
} from "./season-hold.ts";
import type { HoldReason, SeasonHoldStatus } from "./season-hold.ts";
import { DAY_KEYS, groupOf, isLockState, members, valueKey, valuesEqual } from "./settings.ts";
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
} from "./settings.ts";
import {
  problemConfigUnreadable,
  problemFeedLost,
  problemRoomNotWarming,
  problemValveOffSchedule,
  problemValveBatteryLow,
  problemFrostFloor,
  problemHaLinkRequired,
  problemHeatFailSafe,
  problemHeatOutputMaxOn,
  problemHeatOutputNotArmed,
  problemId,
  problemLedgerUnreadable,
  problemLinkDown,
  problemNoSchedule,
  problemReleaseStalled,
  problemRoomsFrozen,
  problemRoomNoTemperature,
  problemScheduleClamped,
  problemSensorLivenessUnobservable,
  problemSensorOutOfRange,
  problemSensorStale,
  problemSettingNotHolding,
  problemStateUnreadable,
  problemTransportUnusable,
  problemValveNotInHa,
  problemValveOrphan,
  problemValvePending,
  problemValveSilent,
  problemValveNoHeatNetwork,
  problemValveTemperatureImplausible,
  problemValveUnsupported,
  roomStatus,
  roomTarget,
  valveSync,
  valveSyncReason,
} from "./status.ts";
import type {
  HeatNetworkStatus,
  HouseStatus,
  Problem,
  RoomStatus,
  SeasonStatus,
  ValveStatus,
} from "./status.ts";
import { aggregate, freshness } from "./temperature.ts";
import type { Freshness, RoomTemperature, SensorReading } from "./temperature.ts";
import type { AdapterContext } from "./thermostat-adapter.ts";
import {
  SCHEDULE,
  SENT_KEPT,
  SENT_RETIRE_MS,
  THERMOSTAT_SETTLE_MS,
  ended,
  roomLimits,
  sameWanted,
} from "./thermostat-rules.ts";
import type {
  GateState,
  SavedWeek,
  SeasonHold,
  SentWrite,
  Thermostat,
  ThermostatSeen,
  ThermostatState,
  ThermostatWanted,
  ValveExpectation,
} from "./thermostat.ts";
import { vacationWeek } from "./vacation.ts";
import { noteTrails, windowHolds, windowStep } from "./window.ts";
import type { ContactReading, Trails, WindowOpening } from "./window.ts";
import {
  pruneOpenings,
  trailKeepMs,
  windowDropSettles,
  windowProblems,
  windowSense,
  windowStatus,
  windowWatched,
} from "./window-room.ts";
import type { WindowSense } from "./window-room.ts";

export { THERMOSTAT_SETTLE_MS } from "./thermostat-rules.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** How long a releasing valve must stay equal to its originals (*provisional*). */
export const RELEASE_HOLD_MS = 15 * MINUTE_MS;
/** A release older than this is a problem. */
export const RELEASE_STALLED_AFTER_MS = 6 * HOUR_MS;

/** Rounds of `preview` per valve. */
const PREVIEW_ROUNDS = 10;

/**
 * - `spec` undefined: not a supported valve.
 * - `usable` false: its transport cannot be used right now.
 * - `state` undefined: no message has arrived from the device since the start.
 */
export type DeviceView = Readonly<{
  name: string;
  spec: ValveSpec | undefined;
  usable: boolean;
  state: DeviceState | undefined;
}>;

/**
 * The buckets a valve starts with when the tick finds no memory for it: `stamps` holds a valve's
 * `bucketFullAt` (see `importBucket`), `fallback` is the stamp of a valve with none. `freeAsks`
 * holds the time of a valve's last free ask (see `importFreeAsk`), `freeAskFallback` that of a
 * valve with none (undefined: none was made).
 */
export type BucketStart = Readonly<{
  stamps: ReadonlyMap<string, number>;
  fallback: number;
  freeAsks?: ReadonlyMap<string, number>;
  freeAskFallback?: number;
}>;

/**
 * Everything one tick reads. `house` says where the rooms come from (`roomsOf`). `ledger`
 * undefined: the ledger could not be read. `links` holds one
 * entry per transport (and `ha` when configured); a transport with no entry counts as down.
 * `transportFaults` maps a transport key to why it is unusable. `deviceLists` holds, per
 * transport, the ids of every device it lists (followed or not), once it has delivered its device
 * list since the start; a transport with no entry has not, and its list vouches for nothing.
 * `sensors` and `unobservableSensors` are keyed by sensor id. `now` is in the house's time zone.
 * `thermostats` undefined: the state file could not be read. `contacts` holds the window contacts'
 * readings, keyed by contact id (`ha:<entity id>`). `outdoor` is the outdoor source's reading
 * (undefined: no source is configured, or no Home Assistant link is). `presence` is what the link
 * read of the trackers, keep-home entities and home zones (undefined: no Home Assistant link is
 * configured). `heatOutputs` holds the heat output entities' states, keyed by entity id (without
 * `ha:`); empty while the Home Assistant link is down (D26). `noticeOutcomes` are the deliveries
 * the server carried out since the last tick (plan 4b); `notifyServices` are the `notify.` services
 * Home Assistant offers (undefined: not known). `startedAt` is when the server started (epoch ms):
 * notices retire nothing in the first `NOTICE_START_GRACE_MS` (T10-4). `haReloadedAt` is when the
 * Home Assistant link last loaded again after a drop during this run (undefined: not since the
 * start): a bell shown before it is shown again (F2). `runtimeProblems` are the problems the
 * runtime raises itself (failed store writes, the pacing file, label writes): notices are planned
 * for them as for the tick's own (I2), and they are not returned among the tick's problems.
 */
export type World = Readonly<{
  configState: ConfigState;
  stored: StoredConfig | undefined;
  house: HouseInput;
  ledger: Ledger | undefined;
  devices: ReadonlyMap<string, DeviceView>;
  links: Readonly<Record<string, boolean>>;
  transportFaults: Readonly<Record<string, string>>;
  deviceLists: Readonly<Record<string, ReadonlySet<string>>>;
  sensors: ReadonlyMap<string, SensorReading>;
  unobservableSensors: ReadonlySet<string>;
  contacts: ReadonlyMap<string, ContactReading>;
  memory: Memory;
  buckets: BucketStart | undefined;
  now: Temporal.ZonedDateTime;
  thermostats: ThermostatState | undefined;
  outdoor: OutdoorReading | undefined;
  presence: PresenceInput | undefined;
  heatOutputs: ReadonlyMap<string, HeatOutputReading>;
  noticeOutcomes: readonly NoticeOutcome[];
  notifyServices: ReadonlySet<string> | undefined;
  startedAt: number;
  haReloadedAt: number | undefined;
  runtimeProblems: readonly Problem[];
}>;

export type Effect =
  | Readonly<{ kind: "saveLedger"; ledger: Ledger }>
  | Readonly<{ kind: "writeOriginalsCopy"; ledger: Ledger }>
  | Readonly<{ kind: "saveConfig"; stored: StoredConfig }>
  | Readonly<{ kind: "publish"; valveId: string; values: SettingValues }>
  | Readonly<{ kind: "publishSetpoint"; valveId: string; celsius: number }>
  | Readonly<{ kind: "pushTemperature"; valveId: string; celsius: number }>
  | Readonly<{ kind: "refresh"; valveId: string; days: boolean }>
  | Readonly<{ kind: "saveThermostats"; state: ThermostatState }>
  | Readonly<{ kind: "notifyWindowOpen"; roomId: string }>
  | Readonly<{ kind: "dismissWindowOpen"; roomId: string }>
  | Readonly<{ kind: "notifyAway" }>
  | Readonly<{ kind: "dismissAway" }>
  /** `on` is the entity's value (after `invert`); `heat` the network's decided state it serves. */
  | Readonly<{
      kind: "setHeatOutput";
      networkId: string;
      entity: string;
      on: boolean;
      heat: boolean;
    }>
  | NoticeEffect;

/**
 * `pending` lists the valves that wait to join, in valve-id order (see `reconcile`).
 * `thermostats` is the thermostat state after this tick (undefined: the state file is unreadable).
 * `season` is the house's season (undefined while the config is unreadable); while the state file
 * is unreadable it has no gate, and heating follows the season alone. `house` is the house's mode
 * after the tick (undefined while the config or the state file is unreadable). `heat` holds each
 * heat network after the tick, in `heatNetworksOf` order (undefined while the config or the state
 * file is unreadable).
 */
export type TickResult = Readonly<{
  memory: Memory;
  effects: readonly Effect[];
  rooms: ReadonlyMap<string, RoomStatus>;
  problems: readonly Problem[];
  pending: readonly Pending[];
  thermostats: ThermostatState | undefined;
  season: SeasonStatus | undefined;
  house: HouseStatus | undefined;
  heat: readonly HeatNetworkStatus[] | undefined;
}>;

/** One group to write: every desired key when `marked`, otherwise the differing ones. */
export type Selection = Readonly<{
  group: Group;
  values: SettingValues;
  differed: boolean;
  marked: boolean;
}>;

/** Keys missing from `current` are unknown. */
export type PlannedWrite = Readonly<{
  valveId: string;
  values: SettingValues;
  current: SettingValues;
}>;

/** The transport key of a valve id: the part before the colon. */
export function transportOf(valveId: string): string {
  const colon = valveId.indexOf(":");
  return colon < 0 ? valveId : valveId.slice(0, colon);
}

function linkUp(world: World, transport: string): boolean {
  return Object.hasOwn(world.links, transport) && world.links[transport] === true;
}

function hasFault(world: World, transport: string): boolean {
  return Object.hasOwn(world.transportFaults, transport);
}

/** A view with a spec and a state that has had at least one message since the start. */
export function isObservable(view: DeviceView | undefined): boolean {
  return view?.spec !== undefined && view.state?.messageAt !== undefined;
}

/** The view is not usable, or the valve's transport has an entry in `transportFaults`. */
export function transportFaulted(world: World, view: DeviceView, valveId: string): boolean {
  return !view.usable || hasFault(world, transportOf(valveId));
}

/** The valve's link is up, its view usable and its transport without a fault. */
export function transportUsable(world: World, view: DeviceView, valveId: string): boolean {
  return linkUp(world, transportOf(valveId)) && !transportFaulted(world, view, valveId);
}

/** No write is recorded for the group's current desired value (`noteDesired` empties them). */
function unwritten(vm: ValveMemory, group: Group): boolean {
  return (vm.groups[group]?.writes.length ?? 0) === 0;
}

function writeOnly(spec: ValveSpec, group: Group): boolean {
  return spec.groups.some((gs) => gs.group === group && gs.evidence === "none");
}

/** The valve's days are read back from its own schedule group (the TRV-ZBT's group 3, M24). */
function readBack(spec: ValveSpec): boolean {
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
function scheduleHeard(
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
type RoomPlan = Readonly<{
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
 * the room's schedule does not exist, or the schedule ignores vacation (H11).
 */
export function roomVacation(
  config: Config,
  room: Room,
  house: HouseState | undefined,
  nowMs: number,
): RoomVacation | undefined {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  if (house === undefined || schedule === undefined) return undefined;
  const setting = houseModeSetting(schedule, "vacation");
  const celsius = absenceCelsius(config, room, setting, "vacation");
  if (celsius === undefined) return undefined;
  const spans = vacationSpans(house, nowMs);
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
  samples: number;
  gate: GateState | undefined;
  reason: GateReason | undefined;
}>;

/** The season view at the world's now over `state` (undefined: unreadable), after expiry. */
function seasonView(
  config: Config,
  world: World,
  state: ThermostatState | undefined,
  nowMs: number,
): SeasonView {
  const { starts, outdoor } = config.settings.seasons;
  const forced = activeForce(state?.season.forced, nowMs);
  const season = seasonOf(world.now.toPlainDate(), starts, forced, world.now.timeZoneId);
  const { celsius, samples } =
    world.outdoor === undefined
      ? { celsius: undefined, samples: 0 }
      : aggregateOutdoor(world.outdoor, outdoor.method, outdoor.windowMs, nowMs);
  if (state === undefined) {
    return { season, forced, celsius, samples, gate: undefined, reason: undefined };
  }
  const step = gateStep(state.season.gate, celsius, outdoor, world.outdoor?.watchedAt, nowMs);
  return { season, forced, celsius, samples, gate: step.gate, reason: step.reason };
}

/** The state with the view's gate saved; `state` itself when it is already the saved one. */
function withGate(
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
 * step at now over the saved memo, then `houseStep`. Returns the state with the stepped house
 * (`state` itself when the house is unchanged), the house's status, and the Away notice to emit
 * (undefined: none).
 */
function stepHouseMode(
  config: Config,
  world: World,
  state: ThermostatState,
  nowMs: number,
): Readonly<{ state: ThermostatState; status: HouseStatus; notice: Effect | undefined }> {
  const settings = config.settings.houseModes;
  const presence = presenceStep(settings.presence, world.presence, state.house.presence, nowMs);
  const step = houseStep(state.house, presence.verdict, presence.memo, settings, world.now);
  const house = step.state;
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
    },
    notice,
  };
}

/**
 * The house's season status (S4, S10): the force only while `now < until`; without a tracked gate
 * heating follows the season alone (`no_source` in Autumn/Spring).
 */
function seasonStatus(config: Config, world: World, view: SeasonView, nowMs: number): SeasonStatus {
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
 * at the mode's target for the room (`absenceCelsius`). The saved house hold comes along.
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
  if (thermostats === undefined || schedule === undefined) return none;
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

/** No drop trails: nothing is planned while the config is unreadable. */
const NO_TRAILS: Trails = new Map();

/** The house is frozen (or unlinked): contacts and sensors are unknown (W13). */
function houseFrozen(world: World): boolean {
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
function planRooms(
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
function stepRooms(
  plans: ReadonlyMap<string, RoomPlan>,
  before: ReadonlyMap<string, RoomPlan>,
  nowMs: number,
): ReadonlyMap<string, RoomPlan> {
  return stepHouse(stepSeasons(stepWindows(plans, before, nowMs), before, nowMs), before, nowMs);
}

/**
 * The thermostat state after the tick's own changes (undefined while unreadable), the same object
 * when nothing changed:
 * - an ended override or off of a planned room that holds a managed valve is back on its schedule;
 * - while the house is live and the config readable, a room that is not resolved is dropped (R16);
 * - a forced season that no longer steers the week (`activeForce`, S4) is dropped.
 */
function nextThermostats(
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
  for (const room of resolved) {
    const thermostat = rooms.get(room.id);
    if (thermostat === undefined || !ended(thermostat, nowMs)) continue;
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
  if (rooms.size === state.rooms.size && season === state.season) return state;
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
 * room's state (R3–R5). Returns the plans with the adopted thermostats (settling from their start)
 * and each judged valve's judging, with `resend` for a valve whose report, heard after its
 * schedule's last write, shows a point of the week it ran before. Nothing is judged while the
 * state file is unreadable (R10).
 */
function judgeRooms(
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
    const limits = roomLimits(judged.map((j) => j.spec));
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
function committed(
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

function roomProblems(plan: RoomPlan, world: World): readonly Problem[] {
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

// One valve --------------------------------------------------------------------------------------

/** `houseMode` is the house's mode after its step; undefined when it did not step. */
type Context = Readonly<{
  world: World;
  nowMs: number;
  held: boolean;
  config: Config | undefined;
  houseMode: HouseMode | undefined;
}>;

/**
 * A managed valve of a planned room as judged, its expectation after judging, and whether its
 * schedule group is marked to be written again (its new week did not land).
 */
type ValveThermostat = Readonly<{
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
type ScheduleSight = Readonly<{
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
function noteAll(vm: ValveMemory, spec: ValveSpec, desired: Desired): ValveMemory {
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
function managedFor(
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
function judgedValve(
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
function thermostatPart(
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
function forWrite(desired: Desired, correction: ThermostatWanted | undefined): Desired {
  return correction === undefined ? desired : { ...desired, ...thermostatDesired(correction) };
}

/**
 * The valve's own open-window detection as its room wants it (`openWindowDesired`, W15). A record
 * without an `open_window` original (a valve joined before plan 3b) gets one at the first write
 * (W8): until the valve shows the key, nothing is wanted.
 */
function openWindowFor(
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
function lockOf(state: DeviceState | undefined): LockState | undefined {
  const shown = state?.values.child_lock;
  return isLockState(shown) ? shown : undefined;
}

/**
 * A managed valve's child lock under its room's policy (`childLockStep`). A valve that is not
 * listed or not observed shows nothing.
 */
function childLockFor(
  room: Room,
  houseMode: HouseMode | undefined,
  view: DeviceView | undefined,
  record: ValveRecord | undefined,
): ChildLockStep {
  const shown = view !== undefined && isObservable(view) ? lockOf(view.state) : undefined;
  const original = record?.originals.child_lock;
  return childLockStep(
    room.childLock,
    houseMode,
    shown,
    isLockState(original) ? original : undefined,
  );
}

function childLockDesired(step: ChildLockStep | undefined): Desired {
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

/**
 * A publish of the `thermostat` group: one that carries a mode or a setpoint. The runtime holds
 * these, not unsends them, when a save before them failed (R20).
 */
export function isThermostatWrite(effect: Effect): boolean {
  return (
    effect.kind === "publish" &&
    Object.keys(effect.values).some((key) => groupOf(key as SettingKey) === "thermostat")
  );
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

function valveLiveness(
  world: World,
  valveId: string,
  state: DeviceState | undefined,
  nowMs: number,
): Liveness {
  if (!linkUp(world, transportOf(valveId)) || state === undefined) return "unknown";
  return liveness(state, nowMs, VALVE_SILENT_AFTER_MS);
}

/** A valve's first memory: with the bucket the world says it starts with, when it says. */
function startMemory(world: World, valveId: string, spec: ValveSpec): ValveMemory {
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
function runValve(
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
      : childLockFor(managedPlan.room, ctx.houseMode, view, record);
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

// Heat demand -----------------------------------------------------------------------------------

/** The Home Assistant link's key in `World.links`. */
const HA_LINK = "ha";

/** A network's memory outside its hold, wanting nothing. */
const NO_HOLD: HeatNetworkMemory = { holdSince: undefined, wantSince: undefined };

/**
 * The heat step's result. `requests` holds each planned room's request; `networks` is undefined
 * while the config or the state file is unreadable, and so is `heatOutputs`, the networks' saved
 * states after the step (the state's own map when unchanged).
 */
type HeatStep = Readonly<{
  requests: ReadonlyMap<string, HeatRequest>;
  networks: readonly HeatNetworkStatus[] | undefined;
  heatOutputs: ReadonlyMap<string, HeatOutputState> | undefined;
  memory: HeatMemory;
  effects: readonly Effect[];
  problems: readonly Problem[];
}>;

/** What holds the room's valves off, in order: the window, the season hold, the room off. */
function heatHeldOff(plan: RoomPlan): HeatHeldOff | undefined {
  if (plan.window.holdsValves) return "window";
  if (plan.season.holdsValves) return "season";
  if (plan.thermostat?.kind === "off") return "off";
  return undefined;
}

/**
 * The `below_target` target (D4): undefined while the room is off, the Away °C while the Away hold
 * holds the valves, otherwise the room's target.
 */
function heatTarget(plan: RoomPlan, now: Temporal.ZonedDateTime): number | undefined {
  if (plan.thermostat?.kind === "off") return undefined;
  if (plan.house.holdsValves) return plan.house.celsius;
  return roomTarget(plan.week, now, plan.thermostat);
}

/** The room's managed valves as its heat request reads them: liveness, readings and network. */
function heatValves(
  world: World,
  plan: RoomPlan,
  kinds: ReadonlyMap<string, Membership>,
  statuses: ReadonlyMap<string, ValveStatus>,
): readonly HeatValveInput[] {
  return plan.room.valves.flatMap(({ valveId }): HeatValveInput[] => {
    if (kinds.get(valveId) !== "managed") return [];
    const status = statuses.get(valveId);
    const readings = world.devices.get(valveId)?.state?.readings;
    return [
      {
        valveId,
        network: status?.heatNetwork,
        liveness: status?.liveness ?? "unknown",
        localTemperature: readings?.localTemperature,
        running: readings?.running,
      },
    ];
  });
}

/**
 * The warming check for every planned room (plan 4b, check 3): each room's window stepped by the
 * `running` readings of its live valves whose own reading is plausible (`runningValves`, F8). A
 * room is judged unless it has a window opening, is off, is held by its season, has no
 * temperature, or a network of its valves has outputs and is decided off. Rooms that are no longer
 * planned lose their window.
 */
function stepWarming(
  world: World,
  plans: ReadonlyMap<string, RoomPlan>,
  kinds: ReadonlyMap<string, Membership>,
  statuses: ReadonlyMap<string, ValveStatus>,
  networks: readonly HeatNetworkStatus[] | undefined,
): Readonly<{ memory: ReadonlyMap<string, Warming>; problems: readonly Problem[] }> {
  const decidedOff = new Set(
    (networks ?? []).flatMap((n) => (n.outputs.length > 0 && !n.on ? [n.networkId] : [])),
  );
  const memory = new Map<string, Warming>();
  const problems: Problem[] = [];
  for (const [roomId, plan] of plans) {
    const managed = plan.room.valves.filter(({ valveId }) => kinds.get(valveId) === "managed");
    // As the heat request reads them: a silent or implausible valve's running state does not count.
    const running =
      runningValves(plan.temperature.value, heatValves(world, plan, kinds, statuses)).length > 0;
    const offBoiler = managed.some(({ valveId }) => {
      const network = statuses.get(valveId)?.heatNetwork;
      return network !== undefined && decidedOff.has(network);
    });
    const temperature = plan.temperature.value;
    const judged =
      plan.window.opening === undefined &&
      plan.thermostat?.kind !== "off" &&
      !plan.season.holdsValves &&
      temperature !== undefined &&
      !offBoiler;
    const step = warmingStep(
      world.memory.health.warming.get(roomId),
      { judged, running, temperature },
      world.now.epochMilliseconds,
    );
    if (step.warming !== undefined) memory.set(roomId, step.warming);
    if (step.problem && step.warming !== undefined && temperature !== undefined) {
      problems.push(problemRoomNotWarming(roomId, temperature - step.warming.startC));
    }
  }
  return { memory, problems };
}

/**
 * The schedule check for every managed valve of a planned room that is observed (plan 4b, check
 * 2): each valve's check stepped by the point its week changed at since the last tick and what it
 * shows. A valve without a check starts one with no point due and no misses (a restart starts
 * afresh). Valves that are no longer managed or planned lose their check; one that is briefly not
 * observed keeps it. The problem names the newest miss's value and what the valve showed then.
 */
function stepSchedule(
  world: World,
  sights: ReadonlyMap<string, ScheduleSight>,
): Readonly<{ memory: ReadonlyMap<string, ScheduleCheck>; problems: readonly Problem[] }> {
  const nowMs = world.now.epochMilliseconds;
  const memory = new Map<string, ScheduleCheck>();
  const problems: Problem[] = [];
  for (const [valveId, sight] of sights) {
    const old = world.memory.health.schedule.get(valveId);
    const from = Math.max(old?.checkedAt ?? nowMs, nowMs - SCHEDULE_LOOKBACK_MS);
    const found =
      old === undefined || !sight.judged
        ? undefined
        : pointChangeBetween(
            sight.days,
            Temporal.Instant.fromEpochMilliseconds(from).toZonedDateTimeISO(world.now.timeZoneId),
            world.now,
          );
    // The week the valve was just written carries this point: it may take it late (Review Focus
    // 4). The grace follows the point, not the moment the valve's report arrives.
    const written = sight.scheduleWrittenAt;
    const excused = (point: { at: number } | undefined): boolean =>
      point !== undefined &&
      written !== undefined &&
      point.at >= written &&
      point.at <= written + SCHEDULE_SKEW_MS;
    const change = excused(found) ? undefined : found;
    const judged = sight.judged && !excused(change ?? old?.due);
    const step = scheduleStep(
      old,
      {
        change,
        heardAt: sight.heardAt,
        setpoint: sight.seen.setpoint,
        mode: sight.seen.mode,
        judged,
        deferred: sight.deferred,
        echo: sight.echo,
      },
      nowMs,
    );
    memory.set(valveId, step.check);
    const miss = step.check.lastMiss;
    if (step.problem && miss?.shown !== undefined) {
      problems.push(problemValveOffSchedule(valveId, miss.expected, miss.shown));
    }
  }
  return { memory, problems };
}

/**
 * The room's latest observation (D6): its used sensors' `seenAt`, unobservable sensors left out,
 * and its managed valves' `heardAt`; undefined when there is none.
 */
function observedAt(
  world: World,
  plan: RoomPlan,
  kinds: ReadonlyMap<string, Membership>,
): number | undefined {
  const instants: number[] = [];
  for (const id of plan.temperature.used) {
    const seenAt = world.sensors.get(id)?.seenAt;
    if (!world.unobservableSensors.has(id) && seenAt !== undefined) instants.push(seenAt);
  }
  for (const { valveId } of plan.room.valves) {
    const heardAt = world.devices.get(valveId)?.state?.heardAt;
    if (kinds.get(valveId) === "managed" && heardAt !== undefined) instants.push(heardAt);
  }
  return instants.length === 0 ? undefined : Math.max(...instants);
}

/** The map with only the given keys; `map` itself when it holds no other. */
function onlyKeys<V>(
  map: ReadonlyMap<string, V>,
  keys: ReadonlySet<string>,
): ReadonlyMap<string, V> {
  if ([...map.keys()].every((key) => keys.has(key))) return map;
  return new Map([...map].filter(([key]) => keys.has(key)));
}

/**
 * Heat demand in the tick (plan 4a), after the valve loop. While the config and the state file are
 * readable, each network's hold runs first (D8); then each planned room's request, its `holding`
 * from its valves' networks; then each network's output step over the rooms it counts (D35) and
 * each output's command (D11). Networks and output entities that are gone are dropped from the
 * memory and the saved states (D14, D32). With the config unreadable the memory is kept; with the
 * state file unreadable the rooms are judged (holding nothing) and the networks' memory is kept.
 */
function stepHeat(
  world: World,
  config: Config | undefined,
  state: ThermostatState | undefined,
  plans: ReadonlyMap<string, RoomPlan>,
  kinds: ReadonlyMap<string, Membership>,
  statuses: ReadonlyMap<string, ValveStatus>,
  season: SeasonStatus | undefined,
  held: boolean,
  nowMs: number,
): HeatStep {
  const memory = world.memory.heat;
  if (config === undefined) {
    return {
      requests: new Map(),
      networks: undefined,
      heatOutputs: undefined,
      memory,
      effects: [],
      problems: [],
    };
  }
  const { heatDemand, frostFloorC, heatOutput } = config.settings;
  const networks = heatNetworksOf(config);
  const valves = new Map<string, readonly HeatValveInput[]>();
  for (const [roomId, plan] of plans) valves.set(roomId, heatValves(world, plan, kinds, statuses));
  const roomValves = (roomId: string): readonly HeatValveInput[] => valves.get(roomId) ?? [];
  const networkValves = (networkId: string): readonly HeatValveInput[] =>
    [...valves.values()].flat().filter((valve) => valve.network === networkId);

  // Each network's hold (D8), over the rooms with a managed valve in it (D6).
  const holds = new Map<string, Readonly<{ holding: boolean; memory: HeatNetworkMemory }>>();
  const stale = new Map<string, boolean>();
  if (state !== undefined) {
    for (const network of networks) {
      const observations = [...plans].flatMap(([roomId, plan]) =>
        roomValves(roomId).some((valve) => valve.network === network.id)
          ? [{ seasonHeld: plan.season.holdsValves, observedAt: observedAt(world, plan, kinds) }]
          : [],
      );
      const isStale = inputsStale(observations, heatOutput.staleAfterMs, nowMs);
      const undecided = networkValves(network.id).some((valve) => valve.liveness === "unknown");
      stale.set(network.id, isStale);
      holds.set(
        network.id,
        heatHold(
          memory.networks.get(network.id),
          isStale,
          undecided,
          heatOutput.staleAfterMs,
          nowMs,
        ),
      );
    }
  }

  // Each planned room's request.
  const requests = new Map<string, HeatRequest>();
  const rooms = new Map<string, RoomHeatMemory>();
  const problems: Problem[] = [];
  for (const [roomId, plan] of plans) {
    const inputs = roomValves(roomId);
    const input: RoomHeatInput = {
      temperature: plan.temperature.value,
      target: heatTarget(plan, world.now),
      heldOff: heatHeldOff(plan),
      mode: plan.room.heatRequest,
      holding: inputs.some(
        (valve) => valve.network !== undefined && holds.get(valve.network)?.holding === true,
      ),
      valves: inputs,
    };
    const judged = roomHeatRequest(
      input,
      memory.rooms.get(roomId) ?? EMPTY_ROOM_HEAT,
      heatDemand,
      frostFloorC,
      nowMs,
    );
    requests.set(roomId, judged.request);
    rooms.set(roomId, judged.memory);
    if (judged.request.reason === "frost_floor") problems.push(problemFrostFloor(roomId));
    for (const valveId of judged.request.implausible) {
      problems.push(problemValveTemperatureImplausible(valveId));
    }
  }
  if (state === undefined) {
    return {
      requests,
      networks: undefined,
      heatOutputs: undefined,
      memory: { ...memory, rooms },
      effects: [],
      problems,
    };
  }

  // Each network's output step and its outputs' commands.
  const ids = new Set(networks.map((network) => network.id));
  const saved = onlyKeys(state.heatOutputs, ids);
  const heatOutputs = new Map(saved);
  let outputsChanged = saved !== state.heatOutputs;
  const networkMemory = new Map<string, HeatNetworkMemory>();
  const outputMemory = new Map<string, OutputMemory>();
  const effects: Effect[] = [];
  const statusList: HeatNetworkStatus[] = [];
  const gates = { held, linkUp: linkUp(world, HA_LINK) };
  for (const network of networks) {
    const id = network.id;
    const hold = holds.get(id) ?? { holding: false, memory: NO_HOLD };
    // D35: a network counts a room that calls it for `frost_floor`, or whose mode is `count`.
    const counted = [...plans].flatMap(([roomId, plan]) => {
      const reason = requests.get(roomId)?.networks.get(id);
      if (reason === undefined) return [];
      const counts = reason === "frost_floor" || plan.room.heatRequest === "count";
      return counts ? [{ roomId, reason }] : [];
    });
    const frost = [...requests.values()].some((r) => r.networks.get(id) === "frost_floor");
    // D7: the season allows heating and a valve of the network shows a mode that is not off.
    const failSafeOn =
      season?.heating.allowed === true &&
      networkValves(id).some((valve) => {
        const mode = world.devices.get(valve.valveId)?.state?.readings.mode;
        return mode !== undefined && mode !== "off";
      });
    const before = saved.get(id) ?? INITIAL_HEAT_OUTPUT;
    const isStale = stale.get(id) ?? false;
    const step = heatOutputStep(
      before,
      hold.memory,
      { counted: counted.length, frost, stale: isStale, holding: hold.holding, failSafeOn },
      networkTiming(network, heatOutput),
      nowMs,
    );
    networkMemory.set(id, step.memory);
    if (step.state !== before) {
      heatOutputs.set(id, step.state);
      outputsChanged = true;
    }
    const hasOutputs = network.outputs.length > 0;
    // Whenever the fail-safe decides (stale outside the hold), whatever the shown reason: the
    // network may be held off, or waiting on a timer, while there is no fresh input.
    if (isStale && !hold.holding) problems.push(problemHeatFailSafe(id, hasOutputs));
    if (step.reason === "max_on" && hasOutputs) problems.push(problemHeatOutputMaxOn(id));
    if (hasOutputs && !network.armed) problems.push(problemHeatOutputNotArmed(id));
    for (const output of network.outputs) {
      const entity = entityIdOf(output.entity);
      const command = heatOutputCommand(
        id,
        output,
        network.armed,
        step.state.on,
        world.heatOutputs.get(entity),
        gates,
        memory.outputs.get(entity),
        nowMs,
      );
      outputMemory.set(entity, command.memory);
      problems.push(...command.problems);
      if (command.command !== undefined) {
        effects.push({
          kind: "setHeatOutput",
          networkId: id,
          ...command.command,
          heat: step.state.on,
        });
      }
    }
    statusList.push({
      networkId: id,
      name: network.name,
      implicit: config.heatNetworks.length === 0,
      on: step.state.on,
      since: step.state.since,
      reason: step.reason,
      want: step.want,
      stale: isStale,
      armed: network.armed,
      rooms: counted,
      outputs: network.outputs.map((output) => {
        const entity = entityIdOf(output.entity);
        return {
          entity,
          invert: output.invert,
          entityState: world.heatOutputs.get(entity)?.state,
        };
      }),
    });
  }
  return {
    requests,
    networks: statusList,
    heatOutputs: outputsChanged ? heatOutputs : state.heatOutputs,
    memory: { rooms, networks: networkMemory, outputs: outputMemory },
    effects,
    problems,
  };
}

// Tick -------------------------------------------------------------------------------------------

function readingsOf(
  state: DeviceState | undefined,
): Pick<ValveStatus, "mode" | "setpoint" | "running" | "battery" | "childLock"> {
  return {
    mode: state?.readings.mode,
    setpoint: state?.readings.setpoint,
    running: state?.readings.running,
    battery: state?.readings.battery,
    childLock: lockOf(state),
  };
}

function systemProblems(world: World, kinds: ReadonlyMap<string, Membership>): Problem[] {
  const problems: Problem[] = [];
  const recorded = (world.ledger?.records.size ?? 0) > 0;
  const configUnreadable =
    world.configState === "unreadable" ||
    (world.configState === "ok" && world.stored === undefined) ||
    (world.configState === "empty" && recorded);
  if (configUnreadable) problems.push(problemConfigUnreadable());
  if (world.ledger === undefined) problems.push(problemLedgerUnreadable());
  if (world.thermostats === undefined) problems.push(problemStateUnreadable());
  const house = world.house;
  if (house.kind === "unlinked") problems.push(problemHaLinkRequired());
  if (house.kind === "frozen") problems.push(problemRoomsFrozen(house.reason));
  const hasRoom = house.kind !== "unlinked" && (house.membership?.rooms.size ?? 0) > 0;
  if (world.configState === "ok" && world.stored?.config.schedules.length === 0 && hasRoom) {
    problems.push(problemNoSchedule());
  }
  for (const link of Object.keys(world.links).sort()) {
    if (world.links[link] === false) problems.push(problemLinkDown(link));
  }
  const transports = new Set([...kinds.keys()].map(transportOf));
  for (const transport of Object.keys(world.transportFaults).sort()) {
    const reason = world.transportFaults[transport];
    if (reason !== undefined && transports.has(transport)) {
      problems.push(problemTransportUnusable(transport, reason));
    }
  }
  return problems;
}

/** A change of a record's originals: each key is set, or removed when its value is `undefined`. */
type OriginalsPatch = Readonly<Partial<Record<SettingKey, SettingValue | undefined>>>;

/**
 * The ledger with each valve's originals patched; itself when there is no edit. A valve without a
 * record is skipped.
 */
function withOriginalEdits(ledger: Ledger, edits: ReadonlyMap<string, OriginalsPatch>): Ledger {
  if (edits.size === 0) return ledger;
  const records = new Map(ledger.records);
  for (const [valveId, patch] of edits) {
    const record = records.get(valveId);
    if (record === undefined) continue;
    const patched = Object.entries({ ...record.originals, ...patch });
    const originals: ValveRecord["originals"] = Object.fromEntries(
      patched.filter(([, value]) => value !== undefined),
    );
    records.set(valveId, { ...record, originals });
  }
  return { ...ledger, records };
}

/** The ledger with each valve's `open_window` original recorded (W8); itself when there is none. */
function withOpenWindowOriginals(ledger: Ledger, originals: ReadonlyMap<string, Toggle>): Ledger {
  return withOriginalEdits(
    ledger,
    new Map([...originals].map(([valveId, value]) => [valveId, { open_window: value }])),
  );
}

/** Drops later problems with an id already listed. */
function unique(problems: readonly Problem[]): readonly Problem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const id = problemId(p);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The stored config with every release ordered after `nowMs` (the clock ran fast) ordered at
 * `nowMs`; undefined when there is none.
 */
function clampReleases(stored: StoredConfig | undefined, nowMs: number): StoredConfig | undefined {
  if (stored === undefined) return undefined;
  if (![...stored.releasing.values()].some((orderedAt) => orderedAt > nowMs)) return undefined;
  const releasing = new Map<string, number>();
  for (const [valveId, orderedAt] of stored.releasing) {
    releasing.set(valveId, Math.min(orderedAt, nowMs));
  }
  return { ...stored, releasing };
}

/** The resolved rooms (none when unlinked) and each valve's membership over them. */
export function membershipsOf(
  world: World,
): Readonly<{ rooms: readonly Room[]; kinds: ReadonlyMap<string, Membership> }> {
  const rooms = roomsOf(world.configState, world.stored, world.house);
  const kinds = memberships(world.configState, world.stored, world.ledger, rooms, world.house.kind);
  return { rooms: rooms ?? [], kinds };
}

/**
 * One control step: `reconcile` first (joins, releases, the saved membership), then the control
 * over the world with the reconciliation's stored config and ledger. The effects are the
 * reconciliation's followed by the control's, so a joining valve's record is saved before any
 * write reaches it.
 */
export function tick(given: World): TickResult {
  const nowMs = given.now.epochMilliseconds;
  const clamp = clampReleases(given.stored, nowMs);
  const world: World = clamp === undefined ? given : { ...given, stored: clamp };
  const reconciled = reconcile(world);
  const result = control(
    { ...world, stored: reconciled.stored, ledger: reconciled.ledger },
    clamp !== undefined,
    reconciled.pending,
  );
  return { ...result, effects: [...reconciled.effects, ...result.effects] };
}

/**
 * Asks a valve that waits to join and is not observable to report, paced as for a managed valve.
 * Returns its memory (undefined when it has none and is not asked) and the ask.
 */
function askPending(
  ctx: Context,
  valveId: string,
  view: DeviceView | undefined,
  live: Liveness,
): Readonly<{ vm: ValveMemory | undefined; action: Effect | undefined }> {
  const { world, nowMs } = ctx;
  const old = world.memory.valves.get(valveId);
  const spec = view?.spec;
  if (view === undefined || spec === undefined || isObservable(view)) {
    return { vm: old, action: undefined };
  }
  const vm = old ?? startMemory(world, valveId, spec);
  const canRead = transportUsable(world, view, valveId) && live !== "silent";
  const readable = spec.groups.some((g) => g.readable);
  if (!canRead || !readable || !mayAsk(vm, nowMs)) return { vm: old, action: undefined };
  return { vm: chargeAsk(vm, spec, nowMs), action: { kind: "refresh", valveId, days: false } };
}

/** The control over a reconciled world; `clamped` says a release order was clamped to now. */
function control(world: World, clamped: boolean, pending: readonly Pending[]): TickResult {
  const nowMs = world.now.epochMilliseconds;
  const { rooms: resolved, kinds } = membershipsOf(world);
  const stored = world.stored;
  const held = stored?.config.settings.holdWrites === true;
  const config = world.configState === "ok" ? stored?.config : undefined;
  const unstepped = nextThermostats(world, config, resolved, kinds, nowMs);
  const view = config === undefined ? undefined : seasonView(config, world, unstepped, nowMs);
  const gated = withGate(unstepped, view);
  // The house step runs once, after the season view, while the config and the state are readable.
  const house =
    config === undefined || gated === undefined
      ? undefined
      : stepHouseMode(config, world, gated, nowMs);
  const expired = house?.state ?? gated;
  const occupied = house?.status.verdict.occupied ?? true;
  const { plans: planned, trails } =
    config === undefined || view === undefined
      ? { plans: new Map<string, RoomPlan>(), trails: NO_TRAILS }
      : planRooms(config, resolved, world, nowMs, expired, view, occupied);
  const judging = judgeRooms(world, planned, kinds, expired, nowMs);
  const plans = stepRooms(judging.plans, planned, nowMs);
  const roomOf = roomOfValves(resolved);
  const ctx: Context = { world, nowMs, held, config, houseMode: house?.status.mode };
  const expectations = new Map<string, ValveExpectation>();
  const originals = new Map<string, Toggle>();
  const lockEdits = new Map<string, OriginalsPatch>();
  const noteLockEdit = (valveId: string, edit: LockEdit): void => {
    if (edit.kind === "keep") return;
    lockEdits.set(valveId, { child_lock: edit.kind === "capture" ? edit.value : undefined });
  };

  const valves = new Map<string, ValveMemory>();
  const statuses = new Map<string, ValveStatus>();
  const valveEffects: Effect[] = [];
  const valveProblems: Problem[] = [];
  const sights = new Map<string, ScheduleSight>();
  const finished: string[] = [];
  const strays: string[] = [];

  for (const valveId of [...kinds.keys()].sort()) {
    const kind = kinds.get(valveId);
    if (kind === undefined) continue;
    const view = world.devices.get(valveId);
    const transport = transportOf(valveId);
    const status = (fields: Partial<ValveStatus>, budgetIsWaiting = false): void => {
      const built = {
        valveId,
        name: view?.name ?? valveId,
        membership: kind,
        liveness: "unknown" as Liveness,
        ...readingsOf(view?.state),
        target: undefined,
        sync: valveSync(kind, held, false, false, false),
        heatNetwork: undefined,
        heatNetworkSource: undefined,
        ...fields,
      };
      statuses.set(valveId, {
        ...built,
        syncReason: valveSyncReason(built.sync, built.liveness === "silent", budgetIsWaiting),
      });
    };

    if (kind === "stray") {
      strays.push(valveId);
      continue;
    }
    if (kind === "pending") {
      const live = valveLiveness(world, valveId, view?.state, nowMs);
      const asked = askPending(ctx, valveId, view, live);
      if (asked.vm !== undefined) valves.set(valveId, asked.vm);
      if (asked.action !== undefined) valveEffects.push(asked.action);
      status({ liveness: live });
      continue;
    }
    if (kind === "orphan" || kind === "frozen") {
      if (kind === "orphan") valveProblems.push(problemValveOrphan(valveId));
      status({ liveness: valveLiveness(world, valveId, view?.state, nowMs) });
      continue;
    }

    const old = world.memory.valves.get(valveId);
    const spec = view?.spec;
    const plan = kind === "managed" ? plans.get(roomOf.get(valveId) ?? "") : undefined;
    // Each managed valve of a planned room belongs to a heat network, or raises a problem (D29).
    const membership =
      plan === undefined || config === undefined
        ? undefined
        : valveHeatNetwork(valveId, plan.room, config);
    const network: Partial<ValveStatus> = {
      heatNetwork: membership?.networkId,
      heatNetworkSource: membership?.source,
    };
    if (plan !== undefined && membership === undefined) {
      valveProblems.push(problemValveNoHeatNetwork(valveId));
    }
    if (view === undefined || spec === undefined || (kind === "managed" && plan === undefined)) {
      if (old !== undefined) valves.set(valveId, old);
      // `off` drops the original of a valve it cannot see too (C4).
      if (plan !== undefined) {
        const record = world.ledger?.records.get(valveId);
        noteLockEdit(valveId, childLockFor(plan.room, ctx.houseMode, undefined, record).edit);
      }
      const unsupported = view === undefined || spec === undefined;
      if (
        kind === "managed" &&
        unsupported &&
        linkUp(world, transport) &&
        !hasFault(world, transport)
      ) {
        valveProblems.push(problemValveUnsupported(valveId));
      }
      if (kind === "releasing") {
        const orderedAt = stored?.releasing.get(valveId);
        if (orderedAt !== undefined && nowMs - orderedAt > RELEASE_STALLED_AFTER_MS) {
          valveProblems.push(problemReleaseStalled(valveId));
        }
      }
      status(network);
      continue;
    }

    const run = runValve(ctx, valveId, kind, view, spec, plan, judging.valves.get(valveId));
    valves.set(valveId, run.vm);
    if (run.expectation !== undefined) expectations.set(valveId, run.expectation);
    if (run.openWindowOriginal !== undefined) originals.set(valveId, run.openWindowOriginal);
    noteLockEdit(valveId, run.lockEdit);
    if (run.push !== undefined) valveEffects.push(run.push);
    if (run.action !== undefined) valveEffects.push(run.action);
    if (run.finished) finished.push(valveId);
    if (kind === "managed" && run.schedule !== undefined) sights.set(valveId, run.schedule);
    valveProblems.push(...run.problems);
    const notHoldingGroups = notHolding(run.vm, nowMs);
    for (const group of notHoldingGroups) {
      valveProblems.push(problemSettingNotHolding(valveId, group));
    }
    status(
      {
        liveness: run.live,
        target: kind === "managed" ? run.target : undefined,
        sync: valveSync(kind, held, run.verified, run.pending, notHoldingGroups.length > 0),
        ...network,
      },
      run.budgetRefused,
    );
  }

  const saves: Effect[] = [];
  const edited = originals.size > 0 || lockEdits.size > 0;
  if ((finished.length > 0 || edited) && world.ledger !== undefined) {
    let ledger = withOriginalEdits(withOpenWindowOriginals(world.ledger, originals), lockEdits);
    for (const valveId of finished) ledger = withoutRecord(ledger, valveId, nowMs, false);
    saves.push({ kind: "saveLedger", ledger }, { kind: "writeOriginalsCopy", ledger });
  }
  const dropped = [...finished, ...strays];
  if (stored !== undefined && (dropped.length > 0 || clamped)) {
    const releasing = new Map(stored.releasing);
    for (const valveId of dropped) releasing.delete(valveId);
    saves.push({ kind: "saveConfig", stored: { ...stored, releasing } });
  }

  const season =
    config === undefined || view === undefined
      ? undefined
      : seasonStatus(config, world, view, nowMs);
  const heat = stepHeat(world, config, expired, plans, kinds, statuses, season, held, nowMs);

  const rooms = new Map<string, RoomStatus>();
  const roomMemory = new Map<string, RoomMemory>();
  const roomProblemList: Problem[] = [];
  for (const plan of plans.values()) {
    roomMemory.set(plan.room.id, plan.rm);
    roomProblemList.push(...roomProblems(plan, world));
    const valveStatuses = plan.room.valves.flatMap((ref) => {
      const found = statuses.get(ref.valveId);
      return found === undefined ? [] : [found];
    });
    const specs = plan.room.valves.flatMap(({ valveId }) => {
      const spec = kinds.get(valveId) === "managed" ? world.devices.get(valveId)?.spec : undefined;
      return spec === undefined ? [] : [spec];
    });
    rooms.set(
      plan.room.id,
      roomStatus(
        plan.room,
        plan.week,
        plan.temperature,
        plan.fresh,
        valveStatuses,
        world.now,
        plan.thermostat,
        roomLimits(specs),
        windowStatus(
          plan.window.opening,
          plan.window.sense.contacts,
          plan.window.holdsValves,
          plan.window.sense.settings,
          plan.thermostat,
          nowMs,
        ),
        plan.season.status,
        plan.house.status,
        heat.requests.get(plan.room.id),
      ),
    );
  }

  const houseProblems: Problem[] = pending.map(problemValvePending);
  if (world.house.kind === "live") {
    for (const valveId of world.house.notInHa) houseProblems.push(problemValveNotInHa(valveId));
  }
  if (config !== undefined) {
    const outdoor = config.settings.seasons.outdoor;
    houseProblems.push(...outdoorProblems(outdoor, world.outdoor, houseFrozen(world), nowMs));
    const presence = config.settings.houseModes.presence;
    houseProblems.push(...presenceProblems(presence, world.presence, houseFrozen(world)));
  }

  const prune =
    world.house.kind === "live" && config !== undefined
      ? new Set(resolved.map((room) => room.id))
      : undefined;
  const commit =
    expired === undefined
      ? undefined
      : committed(
          expired,
          plans,
          expectations,
          kinds,
          prune,
          heat.heatOutputs ?? expired.heatOutputs,
        );
  const batteryReadings = new Map<string, number | undefined>();
  for (const [valveId, kind] of kinds) {
    if (kind === "managed") {
      batteryReadings.set(valveId, world.devices.get(valveId)?.state?.readings.battery);
    }
  }
  const battery = stepBattery(world.memory.health.battery, batteryReadings);
  const batteryProblems: Problem[] = [];
  for (const [valveId, level] of battery) {
    const reading = batteryReadings.get(valveId);
    // A level kept while the valve reports no battery has no reading to show.
    if (reading !== undefined)
      batteryProblems.push(problemValveBatteryLow(valveId, level, reading));
  }
  const warmingStepped = stepWarming(world, plans, kinds, statuses, heat.networks);
  const scheduleStepped = stepSchedule(world, sights);
  const problemList = unique([
    ...systemProblems(world, kinds),
    ...roomProblemList,
    ...houseProblems,
    ...heat.problems,
    ...valveProblems,
    ...batteryProblems,
    ...warmingStepped.problems,
    ...scheduleStepped.problems,
  ]);
  // Notices are planned last, from the final problem list and the runtime's own (plan 4b, I2).
  // They need the state file to keep what was tried; how much of the list they may act on is
  // `noticeScope`'s (T10-4, F1).
  const noticeProblems = [...problemList, ...world.runtimeProblems];
  const noticePlan =
    commit === undefined
      ? undefined
      : planNotices(
          noticeProblems,
          noticeScope(noticeProblems, world.house, world.startedAt, nowMs),
          commit.state.notices,
          world.noticeOutcomes,
          config?.settings.notifications ?? DEFAULT_NOTIFICATIONS,
          { services: world.notifyServices, reloadedAt: world.haReloadedAt },
          nowMs,
        );
  const thermostats =
    commit === undefined || noticePlan === undefined || noticePlan.state === commit.state.notices
      ? commit?.state
      : { ...commit.state, notices: noticePlan.state };
  // R20: mode and setpoint writes come after the state is saved, everything else before it; the
  // window and Away notices and the heat output commands come between them (W7, H14, D12).
  const save: Effect[] =
    thermostats === undefined || thermostats === world.thermostats
      ? []
      : [{ kind: "saveThermostats", state: thermostats }];
  const notices: Effect[] = [];
  for (const plan of plans.values()) {
    const roomId = plan.room.id;
    if (plan.window.limitReached) notices.push({ kind: "notifyWindowOpen", roomId });
    if (plan.window.dismissed) notices.push({ kind: "dismissWindowOpen", roomId });
  }
  for (const roomId of commit?.dismissed ?? []) {
    notices.push({ kind: "dismissWindowOpen", roomId });
  }
  // H14: the Away notice goes out after the save that holds `notifiedAt`.
  if (house?.notice !== undefined) notices.push(house.notice);
  return {
    memory: {
      valves,
      rooms: roomMemory,
      trails,
      heat: heat.memory,
      health: {
        ...world.memory.health,
        battery,
        schedule: scheduleStepped.memory,
        warming: warmingStepped.memory,
      },
    },
    effects: [
      ...saves,
      ...valveEffects.filter((e) => !isThermostatWrite(e)),
      ...save,
      ...notices,
      ...heat.effects,
      ...(noticePlan?.effects ?? []),
      ...valveEffects.filter(isThermostatWrite),
    ],
    rooms,
    problems: unique([...problemList, ...(noticePlan?.problems ?? [])]),
    pending,
    thermostats,
    season,
    house: house?.status,
    heat: heat.networks,
  };
}

// Preview ----------------------------------------------------------------------------------------

/** The memory with the group's mark set to `m`; itself when it does not hold the group. */
function withMark(vm: ValveMemory, group: Group, m: Mark | undefined): ValveMemory {
  const gm = vm.groups[group];
  if (gm === undefined) return vm;
  return { ...vm, groups: { ...vm.groups, [group]: { ...gm, mark: m } } };
}

function withoutMark(vm: ValveMemory, group: Group): ValveMemory {
  return withMark(vm, group, undefined);
}

/** The schedule marked by a write at `nowMs`: its days wait for a day ask's answer (S12a). */
function awaitDays(vm: ValveMemory, nowMs: number): ValveMemory {
  return withMark(vm, "schedule", { at: nowMs, askedAt: undefined, writtenAt: nowMs });
}

function currentOf(state: DeviceState, values: SettingValues): SettingValues {
  const current: Partial<Record<SettingKey, SettingValue>> = {};
  for (const key of Object.keys(values) as SettingKey[]) {
    const observed = state.values[key];
    if (observed !== undefined) current[key] = observed;
  }
  return current;
}

/**
 * The writes `tick` would make for every managed or releasing valve with a spec, ignoring
 * pacing, hold, links and liveness, with pushes assumed sent and each mark satisfied once; days
 * written to a valve that reads them back still wait for their answer. Room states are the current
 * ones after expiry, with the gate, the house's mode, the window step, the season hold and the
 * house hold applied (nothing is saved); the settle rule holds as in `tick`.
 */
export function preview(world: World): readonly PlannedWrite[] {
  const nowMs = world.now.epochMilliseconds;
  const { rooms: resolved, kinds } = membershipsOf(world);
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  const unstepped = nextThermostats(world, config, resolved, kinds, nowMs);
  const view = config === undefined ? undefined : seasonView(config, world, unstepped, nowMs);
  const gated = withGate(unstepped, view);
  // The house step as in tick, so a preview right after a mode change plans what the tick does.
  const house =
    config === undefined || gated === undefined
      ? undefined
      : stepHouseMode(config, world, gated, nowMs);
  const thermostats = house?.state ?? gated;
  const occupied = house?.status.verdict.occupied ?? true;
  const planned =
    config === undefined || view === undefined
      ? new Map<string, RoomPlan>()
      : planRooms(config, resolved, world, nowMs, thermostats, view, occupied).plans;
  // The window step, the season hold and the house hold as in tick, with no change judged.
  const plans = stepRooms(planned, planned, nowMs);
  const roomOf = roomOfValves(resolved);
  const writes: PlannedWrite[] = [];
  for (const valveId of [...kinds.keys()].sort()) {
    const kind = kinds.get(valveId);
    if (kind !== "managed" && kind !== "releasing") continue;
    const view = world.devices.get(valveId);
    const spec = view?.spec;
    if (view === undefined || spec === undefined) continue;
    const plan = kind === "managed" ? plans.get(roomOf.get(valveId) ?? "") : undefined;
    const record = world.ledger?.records.get(valveId);
    if (kind === "managed" ? plan === undefined : record === undefined) continue;
    const lock =
      plan === undefined ? undefined : childLockFor(plan.room, house?.status.mode, view, record);
    let state = view.state ?? newState(nowMs);
    // Groups asserted too long ago are marked, as in tick.
    let vm = markByAge(
      world.memory.valves.get(valveId) ?? newValveMemory(spec, nowMs),
      spec,
      nowMs,
    );
    for (let round = 0; round < PREVIEW_ROUNDS; round++) {
      let desired: Desired = {};
      let matches: boolean | undefined;
      let correction: ThermostatWanted | undefined;
      if (plan !== undefined) {
        const source = !spec.externalSensor
          ? undefined
          : plan.fresh === "stale" || plan.fresh === "no_sensors"
            ? "internal"
            : "external";
        [desired, vm] = managedFor(spec, plan.week, state, source, vm);
        const expectation = world.thermostats?.valves.get(valveId);
        const judged = judgedValve(valveId, spec, plan, state, vm, expectation, world.now);
        const part = thermostatPart(spec, plan, judged, state, vm, world.now);
        const own = {
          ...part.desired,
          ...openWindowFor(spec, record, plan.room, state),
          ...childLockDesired(lock),
        };
        desired = { ...desired, ...own };
        vm = noteAll(vm, spec, own);
        matches = part.matches;
        correction = part.correction;
      } else if (record !== undefined) {
        desired = releaseDesired(spec, record);
        vm = noteAll(vm, spec, desired);
      }
      const settling = plan?.settling === true;
      const first = candidates(spec, forWrite(desired, correction), state, vm, true, matches).find(
        (s) => !(settling && s.group === "thermostat"),
      );
      if (first === undefined) break;
      writes.push({ valveId, values: first.values, current: currentOf(state, first.values) });
      state = { ...state, values: { ...state.values, ...first.values } };
      // The copy records the write, so a write-only group counts as written. Days read back wait
      // for their answer, as in tick: the week stays unconfirmed (the valve takes its new point
      // by itself, M1).
      const charged = charge(vm, first.group, nowMs, first.marked);
      vm =
        first.group === "schedule" && readBack(spec)
          ? awaitDays(charged, nowMs)
          : withoutMark(charged, first.group);
    }
  }
  return writes;
}

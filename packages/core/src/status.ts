import { activePoint } from "./schedule.ts";
import type { HeatRequest, HeatRequestReason } from "./heat-demand.ts";
import type { HeatNetworkSource } from "./heat-network.ts";
import type { HeatOutputReading, HeatOutputReason } from "./heat-output.ts";
import type { HouseHoldStatus } from "./house-hold.ts";
import type { ForcedMode, HouseReason, PlannedVacation } from "./house-mode.ts";
import type { Pending } from "./join.ts";
import type { LabelOp } from "./labels.ts";
import type { Membership } from "./ledger.ts";
import type {
  ChildLockPolicy,
  ChildLockSource,
  EndRule,
  HouseMode,
  OutdoorMethod,
  Room,
  Season,
  VacationEnd,
} from "./model.ts";
import type { Liveness } from "./observation.ts";
import type { HeatingReason, OutdoorReading } from "./outdoor.ts";
import type { PresenceVerdict } from "./presence.ts";
import type { ResolvedWeek } from "./schedule.ts";
import type { ForcedSeason } from "./season.ts";
import type { SeasonHoldStatus } from "./season-hold.ts";
import type { Group, LockState, ValveMode } from "./settings.ts";
import type { Freshness, RoomTemperature } from "./temperature.ts";
import { overrideEndsAt } from "./thermostat-rules.ts";
import type { GateState, RoomLimits, Thermostat } from "./thermostat.ts";
import type { CalendarEvent, CalendarRead } from "./vacation-calendar.ts";

/**
 * `area` is a Home Assistant area by its id; `label` is a Home Assistant label by its id;
 * `heat_network` is a heat network by its id; `entity` is a Home Assistant entity by its id
 * (without `ha:`).
 */
/** The key of the Home Assistant link in `World.links`. */
export const HA_LINK_KEY = "ha";

export type SubjectKind =
  "system" | "room" | "valve" | "sensor" | "area" | "label" | "heat_network" | "entity";
export type Subject = Readonly<{ kind: SubjectKind; id: string }>;

export type Severity = "warning" | "error" | "critical";

export type ProblemKind =
  | "config_unreadable"
  | "ledger_unreadable"
  | "pacing_unreadable"
  | "link_down"
  | "transport_unusable"
  | "ha_link_required"
  | "rooms_frozen"
  | "no_schedule"
  | "valve_pending"
  | "valve_not_in_ha"
  | "valve_orphan"
  | "valve_unsupported"
  | "valve_silent"
  | "setting_not_holding"
  | "release_stalled"
  | "schedule_clamped"
  | "room_no_temperature"
  | "sensor_stale"
  | "sensor_out_of_range"
  | "sensor_liveness_unobservable"
  | "feed_lost"
  | "state_unreadable"
  | "store_write_failed"
  | "tick_failed"
  | "sensor_label_unused"
  | "legacy_label_present"
  | "label_foreign"
  | "entry_unavailable"
  | "ha_label_failed"
  | "sensor_unlabellable"
  | "contact_label_unused"
  | "contact_unavailable"
  | "window_open_too_long"
  | "outdoor_unavailable"
  | "outdoor_source_missing"
  | "tracker_missing"
  | "zone_missing"
  | "vacation_calendar_missing"
  | "vacation_calendar_unread"
  | "frost_floor"
  | "heat_fail_safe"
  | "heat_output_max_on"
  | "heat_output_not_armed"
  | "heat_output_missing"
  | "heat_output_not_following"
  | "valve_no_heat_network"
  | "valve_temperature_implausible"
  | "notify_service_missing"
  | "valve_battery_low"
  | "contact_battery_low"
  | "room_not_warming"
  | "valve_off_schedule";

export type Problem = Readonly<{
  kind: ProblemKind;
  subject: Subject;
  severity: Severity;
  data: Readonly<Record<string, string>>;
}>;

export type SyncState = "in_sync" | "pending" | "not_holding" | "unverified" | "held" | "frozen";

/** Why a valve is out of sync (undefined: it is in sync). */
export type SyncReason =
  | "frozen"
  | "writes_held"
  | "not_heard"
  | "not_taken"
  | "waiting_for_budget"
  | "waiting_for_valve"
  | "valve_silent";

/**
 * `mode`, `setpoint`, `running` and `battery` are readings; `target` is the setpoint the valve is
 * wanted at, or its schedule's value now while it is wanted in `auto` without one. `childLock` is
 * the lock the valve shows. `heatNetwork` and `heatNetworkSource` are a managed valve's network and
 * where its membership comes from (undefined: not a managed valve of a planned room, or in no
 * network).
 */
export type ValveStatus = Readonly<{
  valveId: string;
  name: string;
  membership: Membership;
  liveness: Liveness;
  mode: ValveMode | undefined;
  setpoint: number | undefined;
  target: number | undefined;
  running: boolean | undefined;
  sync: SyncState;
  syncReason: SyncReason | undefined;
  battery: number | undefined;
  childLock: LockState | undefined;
  heatNetwork: string | undefined;
  heatNetworkSource: HeatNetworkSource | undefined;
}>;

/**
 * What the status adds about an opening that holds the valves: `knob_does_nothing` under
 * `action: off` (a TRVZB's knob is dead in `off`); `command_waits` under `ignore` after a room
 * command made an override during the opening (the valves keep the window's action until it ends).
 */
export type WindowNote = "knob_does_nothing" | "command_waits";

/**
 * A room's active opening (plan 3b). `state` is `dropped` while a valve change dropped under
 * `ignore` settles (`THERMOSTAT_SETTLE_MS`), else `limit_reached` once past its limit, else
 * `suspended` after a person's change, else `open`. `openContacts` are the contacts counted open,
 * `since` is when the opening started, `holdsValves` whether its valves are held at its action.
 */
export type WindowStatus = Readonly<{
  state: "open" | "suspended" | "limit_reached" | "dropped";
  triggers: readonly ("contact" | "temperature")[];
  openContacts: readonly string[];
  since: number;
  holdsValves: boolean;
  notes: readonly WindowNote[];
}>;

/**
 * `nextChangeAt` is an instant in epoch milliseconds. `thermostat` undefined: the state file is
 * unreadable; an override's `endsAt` is the end in force, after the room's longest override
 * (`overrideEndsAt`, R5). `target` is the override's target, the schedule's value now on the
 * schedule and while the state is unreadable, and undefined when the room is off. `mode` is the
 * thermostat's (R15), or the valves' while the state is unreadable. `limits` are the room's
 * override limits (`overrideLimits`, R4): the valves' range narrowed by the entry's limits;
 * undefined: no managed valve has a spec. `overrideEnd` and `overrideDurationMs` are the room's end
 * settings. `window` undefined: the room has no active opening. `season` undefined: the room is not held by the season (plan 3c).
 * `house` undefined: the room has no house mode (plan 3d). `heating` is false while an opening or
 * the season's hold holds the valves; while the Away hold does, the valves say, as they heat to the
 * Away °C. `childLock` is the room's policy and `childLockSource` the level that set it.
 * `heatRequest` is the room's call for heat (undefined: none was judged). `usedSensors` are the
 * sensor ids the room's temperature counts (`RoomTemperature.used`); every other sensor of the room
 * is left out (stale, out of range or pending).
 */
export type RoomStatus = Readonly<{
  roomId: string;
  currentTemperature: number | undefined;
  target: number | undefined;
  nextChangeAt: number | undefined;
  nextTarget: number | undefined;
  mode: ValveMode | undefined;
  heating: boolean | undefined;
  sync: SyncState;
  degraded: boolean;
  thermostat: Thermostat | undefined;
  limits: RoomLimits | undefined;
  overrideEnd: EndRule;
  overrideDurationMs: number;
  window: WindowStatus | undefined;
  season: SeasonHoldStatus | undefined;
  house: HouseHoldStatus | undefined;
  childLock: ChildLockPolicy;
  childLockSource: ChildLockSource;
  valves: readonly ValveStatus[];
  heatRequest: HeatRequest | undefined;
  usedSensors: readonly string[];
}>;

/**
 * One heat network after the tick (plan 4a). `on`, `since` and `reason` are its decided state
 * (before any output's `invert`, D16); `want` what it wants; `stale` its inputs (D6); `rooms` the
 * rooms it counts (D35), with the reason each calls it for; each output's `entity` is without `ha:`
 * and `entityState` is its state as Home Assistant shows it (undefined: not read).
 */
export type HeatNetworkStatus = Readonly<{
  networkId: string;
  name: string;
  implicit: boolean;
  on: boolean;
  since: number;
  reason: HeatOutputReason;
  want: boolean;
  stale: boolean;
  armed: boolean;
  rooms: readonly Readonly<{ roomId: string; reason: HeatRequestReason }>[];
  outputs: readonly Readonly<{
    entity: string;
    invert: boolean;
    entityState: HeatOutputReading["state"] | undefined;
  }>[];
}>;

/**
 * The house's season (plan 3c). `forced` is the force while it applies (`now < until`, S4);
 * `nextChange` the first later date whose season differs; `heating` the house-wide verdict (S10).
 * `gate` undefined: no gate is tracked (the state file is unreadable). `outdoor` is the aggregate
 * over the window with the count of the samples that count; `state` is the source's (undefined: no
 * reading).
 */
export type SeasonStatus = Readonly<{
  season: Season;
  forced: ForcedSeason | undefined;
  nextChange: Readonly<{ at: number; season: Season }> | undefined;
  heating: Readonly<{ allowed: boolean; reason: HeatingReason; since: number }>;
  gate: GateState | undefined;
  outdoor: Readonly<{
    source: string | undefined;
    celsius: number | undefined;
    lowest: number | undefined;
    samples: number;
    method: OutdoorMethod;
    windowMs: number;
    state: OutdoorReading["state"] | undefined;
  }>;
}>;

/**
 * The house's mode after the tick's house step (H5–H7): the mode, since when and why, the forced
 * mode and the planned range (each undefined when none), the presence verdict, and the instant
 * the house last became empty by trackers. `awayEndsAt`: when Away ends after the arrival that
 * waits (H6); `pausedUntil`: when the pause after a near-home entry ends (H2), undefined too when
 * the Vacation it pauses is over before; `warmUntil`: until when the empty house is Home because a
 * planned Vacation ended on its date. `vacationEnd`: the setting `vacation.end` of this tick.
 * `calendar`: the event taken from the calendar, beside the range by hand (H13), since when its
 * Vacation runs (H11), and until when it lasts by the calendar: to the end of the event that takes
 * over from it, if any (H12). `calendarRead`: whether the calendar set has a current reading
 * (H15), so that no event in it can be told from nobody having looked. Each is undefined when none.
 */
export type HouseStatus = Readonly<{
  mode: HouseMode;
  since: number;
  reason: HouseReason;
  forced: ForcedMode | undefined;
  planned: PlannedVacation | undefined;
  verdict: PresenceVerdict;
  emptySince: number | undefined;
  awayEndsAt: number | undefined;
  pausedUntil: number | undefined;
  warmUntil: number | undefined;
  vacationEnd: VacationEnd;
  calendar:
    Readonly<{ event: CalendarEvent; startedAt: number | undefined; until: number }> | undefined;
  calendarRead: CalendarRead | undefined;
}>;

/** The subject id of system problems, except `transport_unusable` and `link_down`. */
export const SYSTEM_ID = "heatmaster";

/** Worst first. */
const SYNC_ORDER: readonly SyncState[] = [
  "frozen",
  "not_holding",
  "held",
  "unverified",
  "pending",
  "in_sync",
];

/** The first matching rule wins. The caller decides `verified` and `pending`. */
export function valveSync(
  membership: Membership,
  held: boolean,
  verified: boolean,
  pending: boolean,
  notHolding: boolean,
): SyncState {
  if (membership === "frozen" || membership === "pending" || membership === "orphan")
    return "frozen";
  if (held) return "held";
  if (!verified) return "unverified";
  if (notHolding) return "not_holding";
  if (pending) return "pending";
  return "in_sync";
}

/**
 * Why `sync` is not `in_sync`. Frozen and held come first; then a silent valve is `valve_silent`;
 * then `unverified` is `not_heard`, `not_holding` is `not_taken`, and `pending` is
 * `waiting_for_budget` when pacing refused a write the tick wanted (`budgetWaiting`), else
 * `waiting_for_valve`.
 */
export function valveSyncReason(
  sync: SyncState,
  silent: boolean,
  budgetWaiting: boolean,
): SyncReason | undefined {
  if (sync === "in_sync") return undefined;
  if (sync === "frozen") return "frozen";
  if (sync === "held") return "writes_held";
  if (silent) return "valve_silent";
  if (sync === "unverified") return "not_heard";
  if (sync === "not_holding") return "not_taken";
  return budgetWaiting ? "waiting_for_budget" : "waiting_for_valve";
}

function worstSync(valves: readonly ValveStatus[]): SyncState {
  if (valves.length === 0) return "unverified";
  const rank = (s: SyncState): number => SYNC_ORDER.indexOf(s);
  return valves.reduce<SyncState>(
    (worst, v) => (rank(v.sync) < rank(worst) ? v.sync : worst),
    "in_sync",
  );
}

/** The mode a room's state puts its valves in. */
const THERMOSTAT_MODE: Readonly<Record<Thermostat["kind"], ValveMode>> = {
  schedule: "auto",
  override: "heat",
  off: "off",
};

/** The valves' mode: `off` when every valve that shows one is off, otherwise `auto`. */
function valvesMode(valves: readonly ValveStatus[]): ValveMode | undefined {
  const shown = valves.flatMap((v) => (v.mode === undefined ? [] : [v.mode]));
  if (shown.length === 0) return undefined;
  return shown.every((m) => m === "off") ? "off" : "auto";
}

function roomHeating(valves: readonly ValveStatus[]): boolean | undefined {
  if (valves.some((v) => v.running === true)) return true;
  return valves.some((v) => v.running === false) ? false : undefined;
}

/**
 * `thermostat` undefined: the state file is unreadable; `window` undefined: no active opening;
 * `season` undefined: no season hold; `house` undefined: no house hold; `heatRequest` undefined:
 * no heat request.
 */
export function roomStatus(
  room: Room,
  week: ResolvedWeek,
  temperature: RoomTemperature,
  fresh: Freshness,
  valves: readonly ValveStatus[],
  now: Temporal.ZonedDateTime,
  thermostat: Thermostat | undefined,
  limits: RoomLimits | undefined,
  window: WindowStatus | undefined,
  season: SeasonHoldStatus | undefined,
  house: HouseHoldStatus | undefined,
  heatRequest: HeatRequest | undefined,
): RoomStatus {
  const point = activePoint(week, now);
  const target = roomTarget(week, now, thermostat);
  return {
    roomId: room.id,
    currentTemperature: temperature.value,
    target,
    nextChangeAt: point.nextChangeAt,
    nextTarget: point.nextTemperature,
    mode: thermostat === undefined ? valvesMode(valves) : THERMOSTAT_MODE[thermostat.kind],
    heating:
      window?.holdsValves === true || season?.holdsValves === true ? false : roomHeating(valves),
    sync: worstSync(valves),
    degraded: fresh === "stale" || fresh === "no_sensors",
    thermostat: thermostat === undefined ? undefined : endInForce(thermostat, room),
    limits,
    overrideEnd: room.overrideEnd,
    overrideDurationMs: room.overrideDurationMs,
    window,
    season,
    house,
    childLock: room.childLock,
    childLockSource: room.childLockSource,
    valves,
    heatRequest,
    usedSensors: temperature.used,
  };
}

/** The thermostat with its end in force (`overrideEndsAt`); itself when that is its own end. */
function endInForce(thermostat: Thermostat, room: Room): Thermostat {
  if (thermostat.kind === "schedule") return thermostat;
  const end = overrideEndsAt(thermostat, room);
  return end === thermostat.endsAt ? thermostat : { ...thermostat, endsAt: end };
}

/** The room's target: its week's now, an override's, or undefined while the room is off. */
export function roomTarget(
  week: ResolvedWeek,
  now: Temporal.ZonedDateTime,
  thermostat: Thermostat | undefined,
): number | undefined {
  if (thermostat?.kind === "override") return thermostat.target;
  if (thermostat?.kind === "off") return undefined;
  return activePoint(week, now).temperature;
}

/**
 * What the companion can do about a problem, acting on its subject: `resync` writes a valve's wanted
 * settings again, `refresh_valve` asks it to report all its values, `restore_valve` finishes a stalled
 * release, `forget_valve` drops a valve no transport lists, `reset_state` starts over with an empty
 * `state.json`, `pick_entity` chooses a replacement Home Assistant entity.
 */
export type FixAction =
  "resync" | "refresh_valve" | "restore_valve" | "forget_valve" | "reset_state" | "pick_entity";

/** The fix of each problem kind; undefined: none. The compiler asks for an entry with every new kind. */
export const PROBLEM_FIXES: Readonly<Record<ProblemKind, FixAction | undefined>> = {
  config_unreadable: undefined,
  ledger_unreadable: undefined,
  pacing_unreadable: undefined,
  link_down: undefined,
  transport_unusable: undefined,
  ha_link_required: undefined,
  rooms_frozen: undefined,
  no_schedule: undefined,
  valve_pending: undefined,
  valve_not_in_ha: undefined,
  valve_orphan: "forget_valve",
  valve_unsupported: undefined,
  valve_silent: "refresh_valve",
  setting_not_holding: "resync",
  release_stalled: "restore_valve",
  schedule_clamped: undefined,
  room_no_temperature: undefined,
  sensor_stale: undefined,
  sensor_out_of_range: undefined,
  sensor_liveness_unobservable: undefined,
  feed_lost: "resync",
  state_unreadable: "reset_state",
  store_write_failed: undefined,
  tick_failed: undefined,
  sensor_label_unused: undefined,
  legacy_label_present: undefined,
  label_foreign: undefined,
  entry_unavailable: undefined,
  ha_label_failed: undefined,
  sensor_unlabellable: undefined,
  contact_label_unused: undefined,
  contact_unavailable: undefined,
  window_open_too_long: undefined,
  outdoor_unavailable: undefined,
  outdoor_source_missing: "pick_entity",
  tracker_missing: "pick_entity",
  zone_missing: "pick_entity",
  vacation_calendar_missing: "pick_entity",
  vacation_calendar_unread: undefined,
  frost_floor: undefined,
  heat_fail_safe: undefined,
  heat_output_max_on: undefined,
  heat_output_not_armed: undefined,
  heat_output_missing: "pick_entity",
  heat_output_not_following: undefined,
  valve_no_heat_network: undefined,
  valve_temperature_implausible: undefined,
  notify_service_missing: "pick_entity",
  valve_battery_low: undefined,
  contact_battery_low: undefined,
  room_not_warming: undefined,
  valve_off_schedule: "resync",
};

/**
 * `<kind>:<subject kind>:<subject id>`, plus the group, the store or the label op where one subject
 * has many.
 */
export function problemId(problem: Problem): string {
  const base = `${problem.kind}:${problem.subject.kind}:${problem.subject.id}`;
  if (problem.kind === "setting_not_holding") return `${base}:${problem.data.setting ?? ""}`;
  if (problem.kind === "store_write_failed") return `${base}:${problem.data.store ?? ""}`;
  if (problem.kind === "ha_label_failed") return `${base}:${problem.data.op ?? ""}`;
  return base;
}

function problem(
  kind: ProblemKind,
  subjectKind: SubjectKind,
  id: string,
  severity: Severity,
  data: Readonly<Record<string, string>> = {},
): Problem {
  return { kind, subject: { kind: subjectKind, id }, severity, data };
}

export function problemConfigUnreadable(): Problem {
  return problem("config_unreadable", "system", SYSTEM_ID, "error");
}

export function problemLedgerUnreadable(): Problem {
  return problem("ledger_unreadable", "system", SYSTEM_ID, "error");
}

/** A valve transport's link is critical; the Home Assistant link, which carries the notices, is not. */
export function problemLinkDown(link: string): Problem {
  return problem("link_down", "system", link, link === HA_LINK_KEY ? "error" : "critical", {
    link,
  });
}

/** A second Heatmaster instance is the reason `another_instance`. */
export function problemTransportUnusable(transport: string, reason: string): Problem {
  return problem("transport_unusable", "system", transport, "error", { transport, reason });
}

/** No Home Assistant link is configured, so no room is managed. */
export function problemHaLinkRequired(): Problem {
  return problem("ha_link_required", "system", SYSTEM_ID, "error");
}

/** Rooms are frozen on the saved membership: nothing joins or releases. */
export function problemRoomsFrozen(reason: "not_loaded" | "link_down"): Problem {
  return problem("rooms_frozen", "system", SYSTEM_ID, "warning", { reason });
}

/** The config has no schedule while Home Assistant has a room: nothing joins or releases. */
export function problemNoSchedule(): Problem {
  return problem("no_schedule", "system", SYSTEM_ID, "warning");
}

/** `settings` lists the unreadable setting keys, comma separated (empty for other reasons). */
export function problemValvePending(pending: Pending): Problem {
  return problem("valve_pending", "valve", pending.valveId, "warning", {
    reason: pending.reason,
    roomId: pending.roomId,
    settings: pending.unreadable.join(","),
  });
}

/** Home Assistant has no device for the valve; it is kept in its previous room. */
export function problemValveNotInHa(valveId: string): Problem {
  return problem("valve_not_in_ha", "valve", valveId, "warning");
}

export function problemValveOrphan(valveId: string): Problem {
  return problem("valve_orphan", "valve", valveId, "warning");
}

export function problemValveUnsupported(valveId: string): Problem {
  return problem("valve_unsupported", "valve", valveId, "error");
}

export function problemValveSilent(valveId: string): Problem {
  return problem("valve_silent", "valve", valveId, "error");
}

export function problemSettingNotHolding(valveId: string, group: Group): Problem {
  return problem("setting_not_holding", "valve", valveId, "error", { setting: group });
}

export function problemReleaseStalled(valveId: string): Problem {
  return problem("release_stalled", "valve", valveId, "warning");
}

/** `min` and `max` are written without trailing zeros. */
export function problemScheduleClamped(valveId: string, minTemp: number, maxTemp: number): Problem {
  return problem("schedule_clamped", "valve", valveId, "warning", {
    min: String(minTemp),
    max: String(maxTemp),
  });
}

export function problemRoomNoTemperature(roomId: string): Problem {
  return problem("room_no_temperature", "room", roomId, "warning");
}

export function problemSensorStale(sensorId: string): Problem {
  return problem("sensor_stale", "sensor", sensorId, "warning");
}

export function problemSensorOutOfRange(sensorId: string): Problem {
  return problem("sensor_out_of_range", "sensor", sensorId, "warning");
}

export function problemSensorLivenessUnobservable(sensorId: string): Problem {
  return problem("sensor_liveness_unobservable", "sensor", sensorId, "warning");
}

export function problemFeedLost(valveId: string): Problem {
  return problem("feed_lost", "valve", valveId, "error");
}

/** A valve's battery is low (plan 4b): `warning` below 20 %, `error` below 10 %. */
export function problemValveBatteryLow(
  valveId: string,
  level: "warning" | "error",
  battery: number,
): Problem {
  return problem("valve_battery_low", "valve", valveId, level, { battery: String(battery) });
}

/** A contact's battery is low, whatever its role: `warning` below 20 %, `error` below 10 %. */
export function problemContactBatteryLow(
  contactId: string,
  level: "warning" | "error",
  battery: number,
): Problem {
  return problem("contact_battery_low", "sensor", contactId, level, { battery: String(battery) });
}

/**
 * A valve that missed its own schedule points twice in a day (plan 4b): it shows `shown` °C where
 * its week has `expected` °C.
 */
export function problemValveOffSchedule(valveId: string, expected: number, shown: number): Problem {
  return problem("valve_off_schedule", "valve", valveId, "warning", {
    expected: String(expected),
    shown: String(shown),
  });
}

/**
 * A room whose valves have run for an hour without the room warming (plan 4b). `rise` is the °C
 * gained since the window began, to a tenth.
 */
export function problemRoomNotWarming(roomId: string, riseC: number): Problem {
  return problem("room_not_warming", "room", roomId, "warning", {
    rise: String(Math.round(riseC * 10) / 10 || 0),
  });
}

/** The state file could not be read: no mode or setpoint is written (R10). */
export function problemStateUnreadable(): Problem {
  return problem("state_unreadable", "system", SYSTEM_ID, "error");
}

/** Raised by the runtime, never by `tick`: the saved write budget could not be read. */
export function problemPacingUnreadable(): Problem {
  return problem("pacing_unreadable", "system", SYSTEM_ID, "warning");
}

/** Raised by the runtime, never by `tick`. `store` is `config`, `ledger`, `copy` or `pacing`. */
export function problemStoreWriteFailed(store: string): Problem {
  return problem("store_write_failed", "system", SYSTEM_ID, "error", { store });
}

/** Raised by the runtime, never by `tick`: the last tick threw, so nothing is being decided. */
export function problemTickFailed(): Problem {
  return problem("tick_failed", "system", SYSTEM_ID, "error");
}

/** The id of a Home Assistant sensor entity as a sensor subject: its ref, `ha:<entity id>`. */
function sensorSubject(entityId: string): string {
  return `ha:${entityId}`;
}

/**
 * An entity carries `heatmaster_temp_sensor` but no entry lists it, and it cannot be added: `reason`
 * is `no_area`, `area_not_room`, `entry_unavailable`, `sensor_unknown`, `sensor_not_temperature`,
 * `sensor_on_valve` or `sensor_limit`.
 */
export function problemSensorLabelUnused(entityId: string, reason: string): Problem {
  return problem("sensor_label_unused", "sensor", sensorSubject(entityId), "warning", { reason });
}

/** A room has sensors while entities in its area still carry `room_temperature_sensor`. */
export function problemLegacyLabelPresent(roomId: string, entityIds: readonly string[]): Problem {
  return problem("legacy_label_present", "room", roomId, "warning", {
    entities: entityIds.join(","),
  });
}

/**
 * An area with no config entry that cannot get one (the config holds `MAX_ROOMS` entries, or the
 * area id does not match `AREA_ID_PATTERN`) wears a label Heatmaster would have taken into one: a
 * schedule label of another schedule than the one it follows, or `room_temperature_sensor` on an
 * entity of a room (the sensor import left it out). `labels` lists them, comma separated.
 */
export function problemEntryUnavailable(areaId: string, labels: readonly string[]): Problem {
  return problem("entry_unavailable", "area", areaId, "warning", { labels: labels.join(",") });
}

/** A numbered schedule label (`heatmaster_schedule_<x>_<digits>`): Heatmaster never touches it. */
export function problemLabelForeign(labelId: string): Problem {
  return problem("label_foreign", "label", labelId, "warning");
}

/**
 * A label write failed. The subject is the area, the sensor or the label the op names (for
 * `createLabel`, the name asked for); `op` is the op's kind and `error` Home Assistant's code.
 */
export function problemHaLabelFailed(op: LabelOp, error: string): Problem {
  const data = { op: op.kind, error };
  switch (op.kind) {
    case "createLabel":
      return problem("ha_label_failed", "label", op.name, "warning", data);
    case "renameLabel":
    case "deleteLabel":
      return problem("ha_label_failed", "label", op.labelId, "warning", data);
    case "labelArea":
      return problem("ha_label_failed", "area", op.areaId, "warning", data);
    case "labelEntity":
      return problem("ha_label_failed", "sensor", sensorSubject(op.entityId), "warning", data);
  }
}

/** A configured sensor that Home Assistant has no registry entry for, so it cannot be labelled. */
export function problemSensorUnlabellable(entityId: string): Problem {
  return problem("sensor_unlabellable", "sensor", sensorSubject(entityId), "warning");
}

/**
 * An entity carries `heatmaster_window_sensor` but no entry lists it, and it cannot be added:
 * `reason` is `no_area`, `area_not_room`, `entry_unavailable`, `contact_unknown`,
 * `contact_not_binary` or `contact_limit`.
 */
export function problemContactLabelUnused(entityId: string, reason: string): Problem {
  return problem("contact_label_unused", "sensor", sensorSubject(entityId), "warning", { reason });
}

/** A room's window contact has been unavailable too long; `contactId` is its ref, `ha:<entity id>`. */
export function problemContactUnavailable(contactId: string): Problem {
  return problem("contact_unavailable", "sensor", contactId, "warning");
}

/** A room's window has been open past the room's limit. */
export function problemWindowOpenTooLong(roomId: string): Problem {
  return problem("window_open_too_long", "room", roomId, "warning");
}

/**
 * The outdoor source has been unavailable for `OUTDOOR_UNAVAILABLE_AFTER_MS`; `source` is its ref,
 * `ha:<entity id>`.
 */
export function problemOutdoorUnavailable(source: string): Problem {
  return problem("outdoor_unavailable", "sensor", source, "warning");
}

/** The outdoor source does not exist or has no temperature; `source` is its ref. */
export function problemOutdoorSourceMissing(source: string): Problem {
  return problem("outdoor_source_missing", "sensor", source, "warning");
}

/** A presence tracker or keep-home entity does not exist in Home Assistant; `ref` is its ref. */
export function problemTrackerMissing(ref: string): Problem {
  return problem("tracker_missing", "sensor", ref, "warning");
}

/**
 * A home or near-home zone does not exist in Home Assistant; `ref` is its ref. A home zone then does
 * not count. While a near-home zone is missing none of them works, so its data says `zone: near_home`
 * and it has a text of its own.
 */
export function problemZoneMissing(ref: string, zone: "home" | "near_home"): Problem {
  return problem("zone_missing", "sensor", ref, "warning", zone === "near_home" ? { zone } : {});
}

/** The calendar that plans a Vacation does not exist in Home Assistant; `ref` is its ref. */
export function problemVacationCalendarMissing(ref: string): Problem {
  return problem("vacation_calendar_missing", "sensor", ref, "warning");
}

/**
 * The calendar that plans a Vacation has given no reading for `CALENDAR_UNREAD_AFTER_MS`; `ref` is
 * its ref.
 */
export function problemVacationCalendarUnread(ref: string): Problem {
  return problem("vacation_calendar_unread", "sensor", ref, "warning");
}

/** A room calls for heat because it, or one of its valves, is below the frost floor. */
export function problemFrostFloor(roomId: string): Problem {
  return problem("frost_floor", "room", roomId, "critical");
}

/**
 * A network's inputs are stale, so its demand is the fail-safe's: critical for a network with
 * outputs, a warning for one without (nothing is switched).
 */
export function problemHeatFailSafe(networkId: string, hasOutputs: boolean): Problem {
  return problem("heat_fail_safe", "heat_network", networkId, hasOutputs ? "critical" : "warning");
}

/** A network's outputs are off for a pulse after the maximum on-time. */
export function problemHeatOutputMaxOn(networkId: string): Problem {
  return problem("heat_output_max_on", "heat_network", networkId, "error");
}

/** A network has outputs but is not armed, so they are never switched. */
export function problemHeatOutputNotArmed(networkId: string): Problem {
  return problem("heat_output_not_armed", "heat_network", networkId, "warning");
}

/** A network's output entity (its id, without `ha:`) is absent or unavailable, as `state` says. */
export function problemHeatOutputMissing(
  entity: string,
  networkId: string,
  state: "missing" | "unavailable",
  armed: boolean,
): Problem {
  return problem("heat_output_missing", "entity", entity, armed ? "critical" : "error", {
    network: networkId,
    state,
  });
}

/** A network's output entity (its id, without `ha:`) did not follow its commands. */
export function problemHeatOutputNotFollowing(
  entity: string,
  networkId: string,
  armed: boolean,
): Problem {
  return problem("heat_output_not_following", "entity", entity, armed ? "critical" : "error", {
    network: networkId,
  });
}

/** Heat networks are configured, but the valve belongs to none of them. */
export function problemValveNoHeatNetwork(valveId: string): Problem {
  return problem("valve_no_heat_network", "valve", valveId, "warning");
}

/**
 * A live valve's own reading is more than `VALVE_IMPLAUSIBLE_BELOW_C` below its room's fresh
 * temperature, so neither its reading nor its running state counts for the heat request.
 */
export function problemValveTemperatureImplausible(valveId: string): Problem {
  return problem("valve_temperature_implausible", "valve", valveId, "warning");
}

/**
 * A push service in `settings.notifications.push` is not among the services Home Assistant offers;
 * `service` is its `notify.<name>`. Raised by the notice planner, never by `tick`.
 */
export function problemNotifyServiceMissing(service: string): Problem {
  return problem("notify_service_missing", "entity", service, "warning");
}

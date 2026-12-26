import type { HouseInput } from "../house.ts";
import type { Pending } from "../join.ts";
import type { ConfigState, Ledger, StoredConfig } from "../ledger.ts";
import type { Memory } from "../memory.ts";
import type { Config } from "../model.ts";
import type { NoticeEffect, NoticeOutcome } from "../notices.ts";
import type { DeviceState } from "../observation.ts";
import type { OutdoorReading } from "../outdoor.ts";
import { PRESENCE_HOLD_MS, presenceUnseen } from "../presence.ts";
import type { PresenceInput } from "../presence.ts";
import { groupOf } from "../settings.ts";
import type { Group, SettingKey, SettingValues, ValveSpec } from "../settings.ts";
import type {
  HeatNetworkStatus,
  HouseStatus,
  Problem,
  RoomStatus,
  SeasonStatus,
} from "../status.ts";
import type { SensorReading } from "../temperature.ts";
import type { ThermostatState } from "../thermostat.ts";
import type { CalendarReading } from "../vacation-calendar.ts";
import type { ContactReading } from "../window.ts";
import type { HeatOutputReading } from "../heat-output.ts";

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
 * configured). `calendar` is what it read of the calendar that plans a Vacation (undefined: none is
 * set, or no link is configured). `heatOutputs` holds the heat output entities' states, keyed by
 * entity id (without `ha:`); empty while the Home Assistant link is down (D26). `noticeOutcomes`
 * are the deliveries the server carried out since the last tick (plan 4b); `notifyServices` are the
 * `notify.` services Home Assistant offers (undefined: not known). `startedAt` is when the server
 * started (epoch ms): notices retire nothing in the first `NOTICE_START_GRACE_MS` (T10-4).
 * `haReloadedAt` is when the Home Assistant link last loaded again after a drop during this run
 * (undefined: not since the start): a bell shown before it is shown again (F2). `runtimeProblems`
 * are the problems the runtime raises itself (failed store writes, the pacing file, label writes):
 * notices are planned for them as for the tick's own (I2), and they are not returned among the
 * tick's problems.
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
  /** The battery percent of each configured contact, keyed by contact id; undefined: none reported. */
  contactBatteries: ReadonlyMap<string, number | undefined>;
  memory: Memory;
  buckets: BucketStart | undefined;
  now: Temporal.ZonedDateTime;
  thermostats: ThermostatState | undefined;
  outdoor: OutdoorReading | undefined;
  presence: PresenceInput | undefined;
  calendar: CalendarReading | undefined;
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

/** An effect that sends something to a valve. */
export type ValveEffect = Extract<Effect, { valveId: string }>;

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

export function linkUp(world: World, transport: string): boolean {
  return Object.hasOwn(world.links, transport) && world.links[transport] === true;
}

export function hasFault(world: World, transport: string): boolean {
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

/**
 * Since when nobody can be seen at this tick, and whether that still counts as seen: `seen` is
 * false once it is `PRESENCE_HOLD_MS` ago (K2). Without a readable config no room is planned, so no
 * lock is either, and the time starts again.
 */
export function presenceSight(
  world: World,
  config: Config | undefined,
  nowMs: number,
): Readonly<{ unseenSince: number | undefined; seen: boolean }> {
  if (config === undefined) return { unseenSince: undefined, seen: true };
  const { presence } = config.settings.houseModes;
  const unseenSince = presenceUnseen(presence, world.presence, world.memory.unseenSince, nowMs);
  return {
    unseenSince,
    seen: unseenSince === undefined || nowMs - unseenSince < PRESENCE_HOLD_MS,
  };
}

/**
 * A publish of the `thermostat` group: one that carries a mode or a setpoint. The runtime lists
 * these as held, not unsent, when they rest on a save that failed (R20).
 */
export function isThermostatWrite(effect: Effect): boolean {
  return (
    effect.kind === "publish" &&
    Object.keys(effect.values).some((key) => groupOf(key as SettingKey) === "thermostat")
  );
}

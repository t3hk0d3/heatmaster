/**
 * The runtime: holds what is known, runs the core's tick and change functions, and executes the
 * effects they return. It decides nothing about writes itself, with three exceptions written out
 * below: the failed-send rule, the direct ask and the clock-jump rule.
 */

import {
  BUCKET,
  ChangeRefused,
  DEFAULT_NOTIFICATIONS,
  EMPTY_CONFIG,
  EMPTY_MEMORY,
  EMPTY_NOTICES,
  EMPTY_READINGS,
  EMPTY_THERMOSTAT_STATE,
  FRESH_STORED,
  HA_LINK_KEY,
  REFILL_MS,
  SETTING_KEYS,
  VALVE_SILENT_AFTER_MS,
  acceptUnknownOriginals,
  applyEvent,
  clampThermostatState,
  configToRaw,
  describeValue,
  entityIdOf,
  clampTarget,
  effectivePresets,
  findProfile,
  forgetValve as coreForgetValve,
  groupOf,
  houseModeCommand as coreHouseModeCommand,
  ignoreEventCommand as coreIgnoreEventCommand,
  importDue,
  importSensors,
  isThermostatWrite,
  labelProblems,
  ledgerToRaw,
  liveness,
  membershipFrom,
  memberships,
  newState,
  nextChangeEndAt,
  pausedUntil,
  planChange,
  planNotices,
  preview as previewWrites,
  problemPacingUnreadable,
  problemStoreWriteFailed,
  problemTickFailed,
  resolveRooms,
  restoreThermostatGroup,
  restoreUnsent,
  restsOnConfig,
  restsOnLedger,
  restoreValve as coreRestoreValve,
  roomsOf,
  roomLimits,
  sameMembership,
  seasonCommand as coreSeasonCommand,
  seasonsAndModesToRaw,
  sensorId,
  settingsWritten,
  scheduleToRaw,
  startMemory,
  storedToRaw,
  strandedValve,
  takenOver,
  thermostatCommand,
  tick,
  transportListed,
  transportOf,
  uncountHeld,
  vacationCommand as coreVacationCommand,
  validateConfig,
  withHaEdit,
  withHeatNetworkArmed,
  withHold,
  withHouseChildLock,
  withRoomChoice,
} from "@heatmaster/core";
import type {
  AreaMembership,
  AreaView,
  EntityView,
  Language,
  Binding,
  BucketStart,
  ChangeOptions,
  ChangePlan,
  ChildLockPolicy,
  Config,
  ConfigState,
  ContactReading,
  ContactRef,
  Decoded,
  DeviceState,
  DeviceView,
  Effect,
  Event,
  EventKey,
  ForcedUntil,
  Group,
  HaChange,
  HaEdit,
  HeatNetworkStatus,
  HeatRequest,
  HeatRequestReason,
  HouseChoice,
  HouseInput,
  HouseState,
  HouseStatus,
  Inbox,
  Ledger,
  Liveness,
  ManualChange,
  Memory,
  Membership,
  MembershipView,
  NoticeEffect,
  NoticeOutcome,
  NoticeState,
  Origin,
  OverrideLimits,
  Pending,
  PlannedVacation,
  Presets,
  Problem,
  RawSeasonsAndModes,
  Room,
  RoomChoice,
  RoomHouseModes,
  ScheduleView,
  RoomStatus,
  SeasonChoice,
  SeasonOffSettings,
  SeasonStatus,
  SensorInfo,
  ContactInfo,
  SensorReading,
  SensorRef,
  SensorSource,
  SettingKey,
  StoredConfig,
  RoomLimits,
  ThermostatCommand,
  ThermostatState,
  TickResult,
  UnplacedReason,
  ValveEffect,
  ValveMemory,
  ValveSpec,
  WindowSettings,
  World,
} from "@heatmaster/core";
import type { Clock } from "./clock.ts";
import { HeatmasterError, codeOf, errorText } from "./errors.ts";
import type { HaEntityFilter, HaEvent, HaLink } from "./ha-link.ts";
import {
  configuredContacts,
  contactInfos,
  createLabelSync,
  sensorInfos,
  type LabelScope,
} from "./label-sync.ts";
import { createNoticeSender } from "./notice-sender.ts";
import {
  createPacingSaver,
  pacingFreeAsks,
  pacingStamps,
  type PacingInputs,
} from "./pacing-saves.ts";
import type { ConfigStore, LedgerStore, PacingStore, ThermostatStore } from "./stores.ts";
import type { DeviceInfo, RawEvent, Transport } from "./transport.ts";
import { noticeText } from "./views.ts";

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

export const TICK_INTERVAL_MS = 30 * SECOND_MS;
export const EVENT_DEBOUNCE_MS = 1 * SECOND_MS;
export const DIRECT_ASK_SPACING_MS = 60 * SECOND_MS;
export const DIRECT_ASK_WINDOW_MS = 1 * HOUR_MS;
export const DIRECT_ASK_WINDOW_LIMIT = 6;
export const CLOCK_JUMP_MS = 5 * MINUTE_MS;
/** Registry changes are acted on once this long has passed without another one. */
export const HA_SETTLE_MS = 5 * SECOND_MS;

const HA_PREFIX = "ha:";

/** Where the runtime logs; main passes the Fastify logger. */
export type RuntimeLog = Readonly<{
  debug(message: string, data?: Readonly<Record<string, unknown>>): void;
  info(message: string, data?: Readonly<Record<string, unknown>>): void;
  warn(message: string, data?: Readonly<Record<string, unknown>>): void;
  error(message: string, data?: Readonly<Record<string, unknown>>): void;
}>;

export type RuntimeDeps = Readonly<{
  configStore: ConfigStore;
  ledgerStore: LedgerStore;
  pacingStore: PacingStore;
  thermostatStore: ThermostatStore;
  transports: Readonly<Record<string, Transport>>;
  ha: HaLink | undefined;
  /** Called at each `link_up` of the Home Assistant link, before anything else hears of it. */
  onHaUp: () => void;
  clock: Clock;
  processTimeZone: string;
  log: RuntimeLog;
}>;

export type ApplyOptions = Readonly<{
  expectedRevision: number | undefined;
  overwriteUnreadable: boolean;
}>;

/** A room's heat request as the snapshot holds it, JSON like the rest: `networks` is a record. */
export type HeatRequestSnapshot = Readonly<
  Omit<HeatRequest, "networks"> & { networks: Readonly<Record<string, HeatRequestReason>> }
>;

/** A room status as the snapshot holds it: its heat request in its JSON form. */
export type RoomStatusSnapshot = Readonly<
  Omit<RoomStatus, "heatRequest"> & { heatRequest: HeatRequestSnapshot | undefined }
>;

/**
 * One room of the membership: the accepted one while the house is live, the saved one while it is
 * frozen or unlinked. `managed` is false while unlinked and when the config has no schedule.
 */
export type RoomSnapshot = Readonly<{
  roomId: string;
  name: string;
  managed: boolean;
  scheduleId: string | undefined;
  scheduleName: string | undefined;
  valveIds: readonly string[];
  /** The room's sensors and contacts, in its entry's order. */
  sensors: readonly SensorRef[];
  contacts: readonly ContactRef[];
  /** The entry's override limits; undefined when it sets none. */
  limits: OverrideLimits | undefined;
  /** The room's longest override (the entry's, else the house's); undefined: none or not resolved. */
  overrideMaxMs: number | undefined;
  /** Undefined while the room is not resolved. */
  houseModes: RoomHouseModes | undefined;
  /**
   * When an override made at the snapshot's time "until the next change" would end, after the
   * room's longest override (`nextChangeEndAt` of the core); undefined while the room is not
   * managed or has no week.
   */
  nextChangeEndAt: number | undefined;
  /** The room's merged window settings; undefined while the room is not resolved. */
  window: WindowSettings | undefined;
  /** The room's merged season-off settings; undefined while the room is not resolved. */
  seasonOff: SeasonOffSettings | undefined;
  /** The room's merged change-while-away setting; undefined while the room is not resolved. */
  houseModeChange: ManualChange | undefined;
  /**
   * The room entry's own child-lock policy; undefined when it has none or the config is unreadable.
   */
  childLockSetting: ChildLockPolicy | undefined;
  /** The room's own presets over the house's; undefined while the room is not resolved. */
  presets: Presets | undefined;
  /** `presets` held to the range of the room's managed valves; undefined while that is not known. */
  presetTargets: Presets | undefined;
  status: RoomStatusSnapshot | undefined;
}>;

export type DeviceSnapshot = Readonly<{
  deviceId: string;
  transport: string;
  name: string;
  modelId: string;
  manufacturer: string | undefined;
  firmware: string | undefined;
  supported: boolean;
  membership: Membership | undefined;
  liveness: Liveness;
  observed: boolean;
  heardAt: number | undefined;
  /** The temperature source the valve reports it regulates by; undefined: it has not said. */
  sensorSource: SensorSource | undefined;
}>;

export type UnassignedValve = Readonly<{
  valveId: string;
  name: string;
  observed: boolean;
  liveness: Liveness;
  heardAt: number | undefined;
  values: Readonly<Record<string, unknown>>;
  /** Why Home Assistant puts it in no room, while the house is live. */
  reason: UnplacedReason | undefined;
}>;

export type SensorSnapshot = Readonly<{
  sensorId: string;
  ref: string;
  name: string;
  celsius: number | undefined;
  seenAt: number | undefined;
  pending: boolean;
  unobservable: boolean;
}>;

/**
 * A configured contact as Home Assistant shows it: `open` undefined while unknown (the link down),
 * `battery` the percent of its device's battery entity (undefined: none or unknown).
 */
export type ContactSnapshot = Readonly<{
  contactId: string;
  ref: string;
  open: boolean | undefined;
  battery: number | undefined;
}>;

export type Snapshot = Readonly<{
  revision: number;
  configState: ConfigState;
  house: HouseInput["kind"];
  houseFrozenReason: "not_loaded" | "link_down" | undefined;
  ledgerReadable: boolean;
  originalsCopyRecords: number;
  held: boolean;
  language: Language;
  timeZone: string;
  tickedAt: number | undefined;
  rooms: readonly RoomSnapshot[];
  /** The config's room entries, in its order, of areas that are no room. */
  unusedEntries: readonly string[];
  haChanges: readonly HaChange[];
  problems: readonly Problem[];
  memberships: Readonly<Record<string, Membership>>;
  /**
   * Managed valves that Home Assistant no longer has and their transport does not list, while that
   * transport can vouch for its list (`strandedValve`, `transportListed`).
   */
  stranded: readonly string[];
  devices: readonly DeviceSnapshot[];
  unassigned: readonly UnassignedValve[];
  /** The valves that wait to join, as the last tick found them. */
  pending: readonly Pending[];
  sensors: readonly SensorSnapshot[];
  /** Every configured contact, each once, in the config's order. */
  contacts: readonly ContactSnapshot[];
  links: Readonly<Record<string, boolean>>;
  transportFaults: Readonly<Record<string, string>>;
  /** Home Assistant's names of the areas that problems name, by area id; JSON like the rest. */
  areaNames: Readonly<Record<string, string>>;
  /**
   * Home Assistant's names of the configured sensors and contacts and of the problems' entity
   * subjects, by entity id (without `ha:`); an entity it does not name is left out.
   */
  entityNames: Readonly<Record<string, string>>;
  /** The config's schedules in config order; empty while the config is unreadable. */
  schedules: readonly ScheduleView[];
  /** Undefined when the config has none or is unreadable. */
  defaultScheduleId: string | undefined;
  /** The house's presets; undefined while the config is unreadable. */
  presets: Presets | undefined;
  /** The settings of the seasons and the house modes; undefined while the config is unreadable. */
  seasonsAndModes: RawSeasonsAndModes | undefined;
  /**
   * Home Assistant's names of the entities and zones that `seasonsAndModes` names, by ref; one it
   * does not name is left out.
   */
  settingNames: Readonly<Record<string, string>>;
  /** The house's season as the last tick found it; undefined before it or with no config. */
  season: SeasonStatus | undefined;
  /**
   * The house mode as the last tick found it (`TickResult.house`); undefined before it and while
   * the config or the state file is unreadable. Not `house`, which is the membership's kind.
   */
  houseMode: HouseStatus | undefined;
  /** The house's child-lock policy; undefined while the config is unreadable. */
  childLock: ChildLockPolicy | undefined;
  /**
   * The heat networks as the last tick found them (`TickResult.heat`); undefined before it and
   * while the config or the state file is unreadable. A tick whose state did not come into force
   * keeps the previous tick's (R20).
   */
  heat: readonly HeatNetworkStatus[] | undefined;
}>;

export type HeatmasterRuntime = Readonly<{
  start(): Promise<void>;
  stop(): Promise<void>;
  snapshot(): Snapshot;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
  apply(raw: unknown, options: ApplyOptions): Promise<ChangePlan>;
  preview(raw: unknown, options: ApplyOptions): Promise<ChangePlan>;
  exportConfig(): Readonly<{ revision: number; config: Readonly<Record<string, unknown>> }>;
  resync(roomId: string | undefined): Promise<void>;
  refreshValve(valveId: string): Promise<void>;
  restoreValve(valveId: string): Promise<void>;
  forgetValve(valveId: string): Promise<void>;
  importOriginals(acceptEmpty: boolean): Promise<void>;
  /** Joins a valve pending with `originals_unreadable`, its unknown originals null; then a tick. */
  acceptOriginals(valveId: string): Promise<void>;
  setHold(on: boolean): Promise<void>;
  /**
   * Arms or disarms a heat network (`withHeatNetworkArmed`) and saves it; then a tick. Refuses
   * with `config_unreadable` or `config_missing`; `ChangeRefused` propagates
   * (`heat_network_unknown`, `heat_network_no_outputs`). A disarm whose save fails rejects, and the
   * world reads the network disarmed until a later save holds it disarmed (D25).
   */
  setHeatNetworkArmed(networkId: string, armed: boolean): Promise<void>;
  /**
   * Changes a room's thermostat (`thermostatCommand`) and saves it; then a tick. `ChangeRefused`
   * propagates. After a failed save the change is in force all the same, in memory (K1), unless
   * the mark for that cannot be set: then it rejects and leaves the room as it was (R20). So do the
   * season, house mode, vacation and event commands.
   */
  roomCommand(roomId: string, command: ThermostatCommand, origin: Origin): Promise<void>;
  /**
   * Forces a season or, with `auto`, lets the dates decide (`seasonCommand`), and saves it; then a
   * tick. `ChangeRefused` propagates; a failed save is treated as in `roomCommand`.
   */
  seasonCommand(choice: SeasonChoice): Promise<void>;
  /**
   * Forces a house mode or, with `auto`, lets presence and the planned range decide
   * (`houseModeCommand`), and saves it; then a tick. `until` is how long the mode lasts; left
   * out, the same mode keeps what it has and another takes the setting. `ChangeRefused` propagates;
   * a failed save is treated as in `roomCommand`.
   */
  houseModeCommand(choice: HouseChoice, until?: ForcedUntil): Promise<void>;
  /**
   * Sets or, with undefined, clears the planned vacation range (`vacationCommand`), and saves it;
   * then a tick. `ChangeRefused` propagates (`vacation_range_invalid`); a failed save is treated as
   * in `roomCommand`.
   */
  vacationCommand(range: PlannedVacation | undefined): Promise<void>;
  /**
   * Dismisses the event taken from the calendar, named by its title and start
   * (`ignoreEventCommand`), and saves it; then a tick. One that is dismissed already changes nothing.
   * `ChangeRefused` propagates (`vacation_event_changed`); a failed save is treated as in
   * `roomCommand`.
   */
  ignoreEventCommand(event: EventKey): Promise<void>;
  /** Saves a choice of a room's Home Assistant select (`withRoomChoice`); then a tick. */
  roomChoice(roomId: string, choice: RoomChoice): Promise<void>;
  /** Saves the house's child-lock policy (`withHouseChildLock`); then a tick. */
  houseChildLock(policy: ChildLockPolicy): Promise<void>;
  /**
   * Home Assistant's enabled entities that match the filter, sorted by name, each with its area's
   * name. Throws `ha_link_missing` without a link or while it is not up.
   */
  entities(filter: HaEntityFilter): readonly EntityView[];
  /** Home Assistant's areas, sorted by name. Throws `ha_link_missing` as `entities` does. */
  areas(): readonly AreaView[];
  /**
   * Home Assistant's services for a phone push, as `notify.<name>`, sorted. Throws
   * `ha_link_missing` as `entities` does.
   */
  notifyServices(): readonly string[];
  /**
   * Puts the device of an unassigned valve in the room's area (a Home Assistant registry write);
   * the valve joins through the registry event as usual. Refuses with `ha_link_missing`, then
   * `room_unknown` for a room the snapshot does not list, then `valve_not_unassigned` for a valve
   * that is not in `snapshot().unassigned`; the link's write errors (`ha_write_failed`,
   * `valve_unknown`) pass through.
   */
  addValve(roomId: string, valveId: string): Promise<void>;
  /**
   * Puts the device of an unassigned valve in an area Home Assistant has, or in a new area created
   * by name; the room appears through the registry event as usual. Refuses with `ha_link_missing`,
   * then `valve_not_unassigned`, then `area_unknown` for an area Home Assistant does not have. The
   * link's write errors pass through; when the area was created and the valve's write then fails,
   * the area stays and the error's data names it as `areaId`.
   */
  addRoom(target: Readonly<{ areaId: string } | { name: string }>, valveId: string): Promise<void>;
  /**
   * "Start over" (R10): sets an unreadable `state.json` aside and saves an empty state, so every
   * room follows its schedule and every valve is taken over; then a tick. Refuses with
   * `state_readable` while the state is readable. Rejects when the empty state cannot be saved.
   */
  resetThermostats(): Promise<void>;
  diagnostics(): Readonly<Record<string, unknown>>;
  settled(): Promise<void>;
}>;

// ---- effects -------------------------------------------------------------------------------------

export type EffectContext = Readonly<{
  configStore: ConfigStore;
  ledgerStore: LedgerStore;
  thermostatStore: ThermostatStore;
  transports: Readonly<Record<string, Transport>>;
  bindingOf: (valveId: string) => Binding | undefined;
  overwriteUnreadable: boolean;
  /** The ledger and the config as last saved: what rests on a failed save differs from them. */
  savedLedger: () => Ledger | undefined;
  savedConfig: () => StoredConfig | undefined;
  onLedgerSaved: (ledger: Ledger) => void;
  onConfigSaved: (stored: StoredConfig) => void;
  onThermostatsSaved: (thermostats: ThermostatState) => void;
  /** The save failed with `cause`, and the state is in force all the same: the mark is set (K1). */
  onThermostatsKept: (thermostats: ThermostatState, cause: unknown) => void;
  /**
   * Sets the mark that memory is ahead of `state.json` (K1a). False when that failed. Never
   * rejects: a failure is logged by the callee.
   */
  markAhead: () => Promise<boolean>;
  /** Puts the marker back. Never rejects: a failure is logged by the callee. */
  clearAhead: () => Promise<void>;
  onSent: (valveId: string, what: "refresh" | "publish") => void;
  /**
   * Posts a room's window-limit notification (W7). Never rejects: a failure is logged by the
   * callee.
   */
  notify: (roomId: string) => Promise<void>;
  /** Dismisses it; never rejects. */
  dismiss: (roomId: string) => Promise<void>;
  /** Posts the Away notice (H14). Never rejects: a failure is logged by the callee. */
  notifyAway: () => Promise<void>;
  /** Dismisses it; never rejects. */
  dismissAway: () => Promise<void>;
  /**
   * Switches a heat output (an entity id without `ha:`). Never rejects: the command is logged at
   * debug and a failure at warn by the callee (D18).
   */
  switchHeatOutput: (entity: string, on: boolean) => Promise<void>;
  /**
   * Carries a problem notice out (plan 4b) and records the outcome of a show or a push for the
   * next tick. Never rejects: a failure is logged by the callee.
   */
  notice: (effect: NoticeEffect) => Promise<void>;
}>;

type StoreName = "config" | "ledger" | "copy" | "pacing" | "state";

/**
 * `error` is the first failure, whatever it was. `storeErrors` gives the failed saves by store, and
 * `sendError` the first failure of anything else.
 * `unsent` and `unpushed` list the valves whose sends did not go out. `waiting` lists those that
 * wait as a whole for a save that failed, and to which nothing was sent (K1c): they are owed
 * nothing. `held` gives, by valve, the groups whose publish waits while the rest of the valve goes
 * on: the mode and setpoint (R20), or the one setting whose original waits (K1c). A state that was
 * kept in force after its failed save (K1) is `stores.state` false without an `error`.
 */
export type EffectOutcome = Readonly<{
  error: unknown;
  storeErrors: Readonly<Partial<Record<StoreName, unknown>>>;
  sendError: unknown;
  unsent: readonly string[];
  unpushed: readonly string[];
  waiting: readonly string[];
  held: ReadonlyMap<string, ReadonlySet<Group>>;
  stores: Readonly<Partial<Record<StoreName, boolean>>>;
}>;

/** Raises the first failure of an effect list, as it was raised. */
function raise(outcome: EffectOutcome): void {
  const error = outcome.error;
  if (error === undefined) return;
  if (error instanceof Error) throw error;
  throw new Error(errorText(error));
}

/** Sends one valve effect. Resolves true when something went out, false when there was nothing. */
async function sendValveEffect(effect: ValveEffect, context: EffectContext): Promise<boolean> {
  const binding = context.bindingOf(effect.valveId);
  const key = transportOf(effect.valveId);
  const transport = Object.hasOwn(context.transports, key) ? context.transports[key] : undefined;
  if (binding === undefined || transport === undefined) {
    throw new HeatmasterError("device_unknown", { deviceId: effect.valveId });
  }
  switch (effect.kind) {
    case "publish":
      await transport.publish(effect.valveId, binding.encode(effect.values));
      return true;
    case "publishSetpoint":
      await transport.publish(effect.valveId, binding.encodeSetpoint(effect.celsius));
      return true;
    case "pushTemperature":
      await transport.publish(effect.valveId, binding.encodeTemperature(effect.celsius));
      return true;
    case "refresh": {
      const payload = binding.encodeRefresh(effect.days);
      if (payload === undefined) return false;
      await transport.read(effect.valveId, payload);
      return true;
    }
  }
}

/** What a failed save holds of a valve: everything, or only the writes of these settings. */
type Resting = "all" | ReadonlySet<string>;

/** Whether the effect is one of those that `resting` holds of its valve. */
function isResting(effect: ValveEffect, resting: Resting | undefined): boolean {
  if (resting === undefined || resting === "all") return resting === "all";
  return settingsWritten(effect).some((key) => resting.has(key));
}

/**
 * Executes the effects in order, each awaited. A failed save of the ledger, the copy or the config
 * holds what rests on it (`restsOnLedger`, `restsOnConfig`) and nothing else (K1c). Behind a failed
 * save of the ledger no other save of the three is tried, and what rests on those is held as well.
 * A failed save of the room states drops nothing when the mark could be set: they are then in force
 * without being on the disk (K1), and no mode or setpoint goes out before the mark is set. Without
 * the mark, or when a send fails with `mqtt_not_connected`, the rest of the list is dropped; any
 * other failure of a valve's effect skips that valve's remaining effects. A mode and setpoint
 * publish held or dropped behind a failed save is listed as held, not unsent (R20). So is the one
 * setting held of a valve that otherwise goes on: as unsent it would make the valve be asked, and
 * its week be written, at every try, out of the tokens that its next mode write needs. For the same
 * reason a valve held as a whole is only listed as waiting, unless a send to it was tried before
 * the save failed: what it holds is then listed as for any other valve. Never rejects.
 */
export async function executeEffects(
  effects: readonly Effect[],
  context: EffectContext,
): Promise<EffectOutcome> {
  let error: unknown;
  let failed = false;
  let dropped = false;
  /** Whether the rest was dropped by a failed save, not by a lost connection. */
  let saveFailed = false;
  let ledgerFailed = false;
  /** The ledger before its last save in this list: a failed copy holds what that save added. */
  let ledgerBefore = context.savedLedger();
  const resting = new Map<string, Resting>();
  /** The valves to which a send was tried, whether or not it went out. */
  const tried = new Set<string>();
  const skipped = new Set<string>();
  const unsent: string[] = [];
  const unpushed: string[] = [];
  const waiting: string[] = [];
  const held = new Map<string, ReadonlySet<Group>>();
  const stores: Partial<Record<StoreName, boolean>> = {};
  const storeErrors: Partial<Record<StoreName, unknown>> = {};
  let sendError: unknown;

  const fail = (cause: unknown, store?: StoreName): void => {
    if (!failed) error = cause;
    failed = true;
    if (store === undefined) sendError ??= cause;
    else storeErrors[store] = cause;
  };
  const hold = (rests: Iterable<readonly [string, Resting]>): void => {
    for (const [valveId, more] of rests) {
      const known = resting.get(valveId) ?? new Set<string>();
      const all = known === "all" || more === "all";
      resting.set(valveId, all ? "all" : new Set([...known, ...more]));
    }
  };
  const note = (list: string[], valveId: string): void => {
    if (!list.includes(valveId)) list.push(valveId);
  };
  const notOut = (effect: ValveEffect, asHeld: boolean): void => {
    const { valveId } = effect;
    if (effect.kind === "pushTemperature") note(unpushed, valveId);
    else if (asHeld) {
      const groups = settingsWritten(effect).map(groupOf);
      held.set(valveId, new Set([...(held.get(valveId) ?? []), ...groups]));
    } else note(unsent, valveId);
  };

  for (const effect of effects) {
    try {
      switch (effect.kind) {
        case "saveLedger":
        case "writeOriginalsCopy":
        case "saveConfig": {
          if (dropped) continue;
          const store: StoreName =
            effect.kind === "saveLedger"
              ? "ledger"
              : effect.kind === "saveConfig"
                ? "config"
                : "copy";
          let saved = false;
          if (!ledgerFailed) {
            try {
              if (effect.kind === "saveLedger") {
                ledgerBefore = context.savedLedger();
                await context.ledgerStore.save(effect.ledger);
              } else if (effect.kind === "writeOriginalsCopy") {
                await context.ledgerStore.writeCopy(effect.ledger);
              } else await context.configStore.save(effect.stored, context.overwriteUnreadable);
              saved = true;
            } catch (cause) {
              stores[store] = false;
              fail(cause, store);
              ledgerFailed = store === "ledger";
            }
          }
          if (!saved) {
            hold(
              effect.kind === "saveConfig"
                ? [...restsOnConfig(context.savedConfig(), effect.stored)].map((id) => [id, "all"])
                : restsOnLedger(ledgerBefore, effect.ledger),
            );
            continue;
          }
          stores[store] = true;
          if (effect.kind === "saveLedger") context.onLedgerSaved(effect.ledger);
          if (effect.kind === "saveConfig") context.onConfigSaved(effect.stored);
          break;
        }
        case "notifyWindowOpen":
        case "dismissWindowOpen": {
          // Behind a state that is not in force the notice would go out without its `notifiedAt`.
          if (dropped) continue;
          // Started, not awaited: a Home Assistant that does not answer must not hold back the
          // valve writes after it. The callee logs its own failure and never rejects.
          void (
            effect.kind === "notifyWindowOpen"
              ? context.notify(effect.roomId)
              : context.dismiss(effect.roomId)
          ).catch(() => undefined);
          break;
        }
        case "notifyAway":
        case "dismissAway": {
          // As the window notices: never behind such a state, and never awaited.
          if (dropped) continue;
          void (effect.kind === "notifyAway" ? context.notifyAway() : context.dismissAway()).catch(
            () => undefined,
          );
          break;
        }
        case "setHeatOutput": {
          // As the notices (D12): never awaited, and a command that turns heating on never goes
          // out behind a state that is not in force. One that turns heating off always goes out,
          // whatever the entity's value after `invert`: it is the safe direction, and a `max_on`
          // pause must get out while saves fail. Sent but not saved, the next tick decides it again.
          if (dropped && effect.heat) continue;
          void context.switchHeatOutput(effect.entity, effect.on).catch(() => undefined);
          break;
        }
        case "noticeShow":
        case "noticePush":
        case "noticeDismiss":
        case "noticeClearPush": {
          // As the window notices: never behind such a state (the notice state that planned them
          // is not in force), and never awaited; each delivery comes back to the next tick.
          if (dropped) continue;
          void context.notice(effect).catch(() => undefined);
          break;
        }
        case "saveThermostats": {
          if (dropped) continue;
          try {
            await context.thermostatStore.save(effect.state);
          } catch (cause) {
            stores.state = false;
            if (await context.markAhead()) {
              context.onThermostatsKept(effect.state, cause);
              continue;
            }
            fail(cause, "state");
            dropped = true;
            saveFailed = true;
            continue;
          }
          stores.state = true;
          await context.clearAhead();
          context.onThermostatsSaved(effect.state);
          break;
        }
        default: {
          const rest = resting.get(effect.valveId);
          if (isResting(effect, rest)) {
            if (rest === "all" && !tried.has(effect.valveId)) note(waiting, effect.valveId);
            else notOut(effect, rest !== "all" || isThermostatWrite(effect));
            continue;
          }
          if (dropped || skipped.has(effect.valveId)) {
            notOut(effect, saveFailed && isThermostatWrite(effect));
            continue;
          }
          let went: boolean;
          tried.add(effect.valveId);
          try {
            went = await sendValveEffect(effect, context);
          } catch (cause) {
            fail(cause);
            notOut(effect, false);
            if (codeOf(cause) === "mqtt_not_connected") dropped = true;
            else skipped.add(effect.valveId);
            continue;
          }
          if (went && (effect.kind === "publish" || effect.kind === "refresh")) {
            context.onSent(effect.valveId, effect.kind);
          }
        }
      }
    } catch (cause) {
      // A callback threw: the effect went out, so it is not listed; the failure is reported.
      fail(cause);
    }
  }
  return { error, storeErrors, sendError, unsent, unpushed, waiting, held, stores };
}

/** The temperature source a valve's last known values show; undefined: none. */
function sensorSourceOf(state: DeviceState | undefined): SensorSource | undefined {
  const source = state?.values.sensor_source;
  return source === "internal" || source === "external" ? source : undefined;
}

/** A room status as the snapshot holds it, JSON like the rest: see `RoomStatusSnapshot`. */
function snapshotStatus(status: RoomStatus | undefined): RoomStatusSnapshot | undefined {
  if (status === undefined) return undefined;
  const request = status.heatRequest;
  return {
    ...status,
    heatRequest:
      request === undefined
        ? undefined
        : // Own data properties only, whatever the id: no key reaches the prototype.
          { ...request, networks: Object.fromEntries(request.networks) },
  };
}

// ---- the runtime ---------------------------------------------------------------------------------

type Queued = Readonly<{ key: string; event: RawEvent; at: number }>;

type TickRecord = Readonly<{
  rooms: ReadonlyMap<string, RoomStatus>;
  season: SeasonStatus | undefined;
  house: HouseStatus | undefined;
  heat: readonly HeatNetworkStatus[] | undefined;
  problems: readonly Problem[];
  pending: readonly Pending[];
  timeZone: string;
  tickedAt: number;
}>;

type Profiled = Readonly<{ spec: ValveSpec; binding: Binding }>;

const STORE_NAMES: readonly StoreName[] = ["config", "ledger", "copy", "pacing", "state"];

function zoneAccepted(zone: string | undefined): zone is string {
  if (zone === undefined || zone === "") return false;
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone);
    return true;
  } catch {
    return false;
  }
}

/** The sensors of every room entry, used or not, each once, in the config's order. */
function roomSensors(config: Config | undefined): readonly SensorRef[] {
  const seen = new Set<string>();
  const sensors: SensorRef[] = [];
  for (const entry of config?.rooms.values() ?? []) {
    for (const sensor of entry.sensors) {
      const id = sensorId(sensor);
      if (seen.has(id)) continue;
      seen.add(id);
      sensors.push(sensor);
    }
  }
  return sensors;
}

const UNKNOWN_CONTACT: ContactReading = {
  open: undefined,
  changedAt: undefined,
  lastOpen: undefined,
  lastAt: undefined,
};

function entityOf(ref: string): string | undefined {
  return ref.startsWith(HA_PREFIX) ? ref.slice(HA_PREFIX.length) : undefined;
}

/** The entity ids of the `ha:` refs, in order. */
function entitiesOf(refs: readonly string[]): string[] {
  return refs.map(entityOf).filter((entity) => entity !== undefined);
}

/** The refs of the entities and zones that the seasons and the house modes name. */
function settingRefs({ seasons, houseModes }: Config["settings"]): readonly string[] {
  const { presence, vacation } = houseModes;
  return [
    seasons.outdoor.source,
    ...presence.trackers,
    ...presence.homeZones,
    ...presence.nearZones,
    ...presence.keepHome,
    vacation.calendar,
  ].filter((ref) => ref !== undefined);
}

// ---- diagnostics redaction (H17) -----------------------------------------------------------------

const REDACTED = "<redacted>";
/** The kinds of problem that name a phone or a calendar. */
const PRIVATE_SUBJECTS: readonly Problem["kind"][] = [
  "notify_service_missing",
  "vacation_calendar_missing",
  "vacation_calendar_unread",
];

/**
 * A tracker or keep-home ref as `ha:<domain>.<redacted>`, a push service (`notify.<name>`, no
 * `ha:`) as `notify.<redacted>`.
 */
function redactedRef(ref: string): string {
  const entity = entityOf(ref);
  const prefix = entity === undefined ? "" : HA_PREFIX;
  const name = entity ?? ref;
  const dot = name.indexOf(".");
  return `${prefix}${dot < 0 ? name : name.slice(0, dot)}.${REDACTED}`;
}

/**
 * The notice state by problem id; a ref inside an id (the subject of a `tracker_missing` or a
 * `notify_service_missing`) is redacted as `redactRefs` redacts a whole one.
 */
function noticeDiagnostics(
  notices: NoticeState | undefined,
  refs: ReadonlySet<string>,
): Record<string, unknown> | undefined {
  if (notices === undefined) return undefined;
  const longestFirst = [...refs].sort((a, b) => b.length - a.length);
  const redacted = (id: string): string =>
    longestFirst.reduce((text, ref) => text.replaceAll(ref, redactedRef(ref)), id);
  return Object.fromEntries(
    sorted(notices, ([id]) => id).map(([id, entry]) => [redacted(id), { ...entry }]),
  );
}

/** A JSON value with every string (value or key) that is one of `refs` redacted. */
function redactRefs(value: unknown, refs: ReadonlySet<string>): unknown {
  const one = (text: string): string => (refs.has(text) ? redactedRef(text) : text);
  if (typeof value === "string") return one(value);
  if (Array.isArray(value)) return value.map((item) => redactRefs(item, refs));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [one(key), redactRefs(item, refs)]),
    );
  }
  return value;
}

/** The config file's content without the text looked for in the titles of the calendar (H16). */
function configDiagnostics(stored: StoredConfig | undefined): unknown {
  if (stored === undefined) return undefined;
  const config = configToRaw(stored.config);
  const { settings } = config;
  const modes = settings?.house_modes;
  if (modes?.vacation === undefined) return storedToRaw(stored);
  const vacation = { ...modes.vacation, calendar_match: REDACTED };
  const house_modes = { ...modes, vacation };
  return {
    ...storedToRaw(stored),
    config: { ...config, settings: { ...settings, house_modes } },
  };
}

/** An instant that tells when nobody is home. */
function hidden(at: number | undefined): string | undefined {
  return at === undefined ? undefined : REDACTED;
}

/**
 * The house status without when somebody left, arrived or came near, which the start of its mode
 * and the moment it was forced tell as well, and without what is planned.
 */
function houseDiagnostics(house: HouseStatus | undefined): unknown {
  if (house === undefined) return undefined;
  return {
    ...house,
    since: hidden(house.since),
    forced:
      house.forced === undefined ? undefined : { ...house.forced, at: hidden(house.forced.at) },
    verdict: {
      ...house.verdict,
      latestChangeAt: hidden(house.verdict.latestChangeAt),
      lastLeftAt: hidden(house.verdict.lastLeftAt),
    },
    emptySince: hidden(house.emptySince),
    awayEndsAt: hidden(house.awayEndsAt),
    pausedUntil: hidden(house.pausedUntil),
    warmUntil: hidden(house.warmUntil),
    planned: house.planned === undefined ? undefined : REDACTED,
    calendar: house.calendar === undefined ? undefined : REDACTED,
  };
}

/**
 * The first instant that may be the start or the end of an absence, or of a pause or a wait in one;
 * undefined when none is known. It is taken down to the minute, as a room changes on whole minutes.
 * The end of an absence that runs is always after its start, also when its event was moved to later.
 * `house` is the last good tick's status; `saved` is the state the end of an override made now comes
 * from, and may hold an absence that no tick has seen yet; `savedPauseEnd` is when its pause ends.
 */
function firstAbsenceEdge(
  house: HouseStatus | undefined,
  saved: HouseState | undefined,
  savedPauseEnd: number | undefined,
): number | undefined {
  const edges = [
    house?.planned?.from,
    house?.calendar?.event.from,
    house?.pausedUntil,
    house?.awayEndsAt,
    saved?.planned?.from,
    saved?.calendar?.event?.from,
    savedPauseEnd,
  ].filter((at) => at !== undefined);
  if (edges.length === 0) return undefined;
  return Math.floor(Math.min(...edges) / MINUTE_MS) * MINUTE_MS;
}

/**
 * A room without since when the house's mode holds it. From `edge`, the first of an absence, on, its
 * next change, and the end of an override that lasts until then, may tell of the absence: they are
 * hidden too. What comes before is the schedule's.
 */
function roomDiagnostics(room: RoomSnapshot, edge: number | undefined): unknown {
  const change = (at: number | undefined): number | string | undefined =>
    at !== undefined && edge !== undefined && at >= edge ? hidden(at) : at;
  const { status } = room;
  if (status === undefined) return { ...room, nextChangeEndAt: change(room.nextChangeEndAt) };
  const { thermostat, house: hold } = status;
  return {
    ...room,
    nextChangeEndAt: change(room.nextChangeEndAt),
    status: {
      ...status,
      nextChangeAt: change(status.nextChangeAt),
      thermostat:
        thermostat === undefined || thermostat.kind === "schedule"
          ? thermostat
          : { ...thermostat, endsAt: change(thermostat.endsAt) },
      house: hold === undefined ? undefined : { ...hold, since: hidden(hold.since) },
    },
  };
}

/** What choosing each preset saves, by the rule of `set_preset`; undefined without a range. */
function presetTargets(presets: Presets, range: RoomLimits | undefined): Presets | undefined {
  if (range === undefined) return undefined;
  return {
    comfort: clampTarget(presets.comfort, range),
    eco: clampTarget(presets.eco, range),
    frost: clampTarget(presets.frost, range),
    boost: clampTarget(presets.boost, range),
  };
}

function sorted<T>(items: Iterable<T>, key: (item: T) => string): T[] {
  return [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

function describeValues(state: DeviceState | undefined): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const value = state?.values[key];
    if (value !== undefined) values[key] = describeValue(key, value);
  }
  return values;
}

/**
 * A device whose name holds + or # cannot be addressed over MQTT (the Zigbee2MQTT transport
 * drops it), so it is not followed: a managed one shows as unsupported.
 */
function unaddressable(info: DeviceInfo): boolean {
  return /[+#]/.test(info.name);
}

const NOTHING_DECODED: Decoded = { values: {}, readings: EMPTY_READINGS, groupDays: false };

export function createRuntime(deps: RuntimeDeps): HeatmasterRuntime {
  const { clock, log, ha } = deps;
  const transports = deps.transports;
  const keys = Object.keys(transports).sort();

  let started = false;
  let stopping = false;
  let configState: ConfigState = "empty";
  let stored: StoredConfig | undefined;
  let ledger: Ledger | undefined;
  let copyRecords = 0;
  let forcedHold = false;
  /**
   * The networks whose disarm could not be saved (D25): the world reads them disarmed until a
   * saved config holds them disarmed, or `setHeatNetworkArmed` arms one again.
   */
  const forcedDisarm = new Set<string>();
  let inbox: Inbox = { states: new Map(), memory: EMPTY_MEMORY };
  const lastPayloads = new Map<string, Readonly<Record<string, unknown>>>();
  let followed = new Map<string, ReadonlySet<string>>();
  const warnedTopics = new Set<string>();
  let lastTick: TickRecord | undefined;
  /**
   * The room states and valve expectations in force: as last written to `state.json`, or newer
   * while it cannot be written and the mark says so (K1). Without the mark a tick's or a command's
   * state is taken only once saved (R20). Undefined while the file cannot be read (R10).
   */
  let thermostats: ThermostatState | undefined = EMPTY_THERMOSTAT_STATE;
  /** Whether `thermostats` is not what `state.json` holds: every tick then tries to save it. */
  let unsaved = false;
  /**
   * What the log last said of the saves of the state: that they work, that what depends on them is
   * held, or that the state is in force in memory only. Each change is logged once, not each try.
   */
  let stateSaves: "work" | "held" | "kept" = "work";
  const storeFailed: Partial<Record<StoreName, boolean>> = {};
  /**
   * The write budget. `buckets` is what a valve with no memory starts with: the stamps known for
   * the valves, and the stamp of a valve with none (full, or empty after a file that could not be
   * read). `pacingSaver` keeps what `pacing.json` holds and saves it.
   * `pacingUnreadableUntil` keeps the problem shown while the made-up empty buckets refill.
   */
  let buckets: BucketStart = { stamps: new Map(), fallback: 0, freeAsks: new Map() };
  const pacingSaver = createPacingSaver(deps.pacingStore, log);
  let pacingUnreadableUntil: number | undefined;
  /** The error of the last timed or event tick, while it keeps failing; undefined once one runs. */
  let tickError: string | undefined;
  /**
   * The outcomes of the shows and pushes not yet taken: a tick takes those it was given only once
   * its state is in force (T10-2), so a confirmation is never lost to a state that is not taken.
   */
  const noticeOutcomes: NoticeOutcome[] = [];
  /**
   * The notice state planned while `state.json` could not be read, so had nowhere to be saved
   * (T3-2, T10-3). Once the state is readable again its entries are folded into the state the
   * core plans from until a save holds them, so they retire as any other.
   */
  let unsavedNotices: NoticeState | undefined;
  /**
   * When the runtime started, on the monotonic clock: the core's notice start grace counts from it
   * (T10-4), so a wall clock set forward at boot does not end it (F7).
   */
  let runtimeStartedMono = clock.monoMs();
  /**
   * When the Home Assistant link last loaded again after a drop during this run (F2): Home
   * Assistant may have restarted and lost its notifications. Undefined until a drop.
   */
  let haReloadedAt: number | undefined;
  const directAsks = new Map<string, number[]>();
  const listeners = new Set<(snapshot: Snapshot) => void>();
  /** Keeps Home Assistant's labels and the config in step; see label-sync.ts. */
  const labelSync = ha === undefined ? undefined : createLabelSync(ha, valveAddresses);
  /**
   * Sends the problem, window and Away notices. A problem notice's texts are in the last good
   * config's language; the window and Away notices' in the readable config's, else English.
   */
  const noticeSender = createNoticeSender({
    ha: () => ha,
    language: () => readableStored()?.config.settings.language ?? "en",
    room: (roomId) => {
      const room = roomsOf(configState, stored, houseInput())?.find((found) => found.id === roomId);
      return room?.window.limitMs === undefined
        ? undefined
        : { name: room.name, limitMs: room.window.limitMs, afterLimit: room.window.afterLimit };
    },
    noticeText: (problem) => {
      const snapshot = makeSnapshot();
      const language = stored?.config.settings.language ?? snapshot.language;
      return noticeText(problem, { ...snapshot, language });
    },
    log,
    clock,
    outcome: (outcome) => {
      noticeOutcomes.push(outcome);
    },
  });

  /** The membership acted on while the house is live, and the valves it was placed for. */
  let accepted: MembershipView | undefined;
  let acceptedFor: ReadonlySet<string> = new Set();
  /** Whether the link_up handler has accepted a membership for the current connection. */
  let acceptedLive = false;
  /** Counts the link's drops: a link_up handler queued before a drop is for a connection gone. */
  let connection = 0;
  let cancelSettle: (() => void) | undefined;
  let placingAgain = false;

  let cancelInterval: (() => void) | undefined;
  let cancelDebounce: (() => void) | undefined;
  let executing = false;
  const queue: Queued[] = [];
  let lastWall: number | undefined;
  let lastMono: number | undefined;
  let jumpSeenAt: number | undefined;

  // The lock: one task at a time, in the order asked.
  let tail: Promise<void> = Promise.resolve();
  let busy = 0;
  let tickQueued = false;
  const idle: (() => void)[] = [];

  /** Resolves `settled` waiters once nothing runs, nothing is queued and no debounce is armed. */
  function wakeIdle(): void {
    if (busy === 0 && cancelDebounce === undefined) {
      for (const resolve of idle.splice(0)) resolve();
    }
  }

  function withLock<T>(task: () => Promise<T>): Promise<T> {
    busy += 1;
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    void tail.then(() => {
      busy -= 1;
      wakeIdle();
    });
    return run;
  }

  function notStarted(): HeatmasterError {
    return new HeatmasterError("not_started");
  }

  /** Read through a function: `stop` may set it while `start` awaits. */
  function isStopping(): boolean {
    return stopping;
  }

  function requireStarted(): void {
    if (!started || stopping) throw notStarted();
  }

  /** The Home Assistant link, while it is up; else `ha_link_missing`. */
  function requireHaUp(): HaLink {
    if (ha?.up() !== true) throw new HeatmasterError("ha_link_missing");
    return ha;
  }

  /** Refuses with `valve_not_unassigned` a valve that the snapshot does not list as unassigned. */
  function requireUnassigned(current: Snapshot, valveId: string): void {
    if (!current.unassigned.some((valve) => valve.valveId === valveId)) {
      throw new HeatmasterError("valve_not_unassigned", { valveId });
    }
  }

  // ---- what is known --------------------------------------------------------------------------

  function readableStored(): StoredConfig | undefined {
    return configState === "ok" ? stored : undefined;
  }

  /**
   * The house: unlinked without a Home Assistant link; frozen on the saved membership until the
   * link has loaded, while it is down, and on a reconnect until its link_up handler has run; live
   * on the accepted membership otherwise.
   */
  function houseInput(): HouseInput {
    if (ha === undefined) return { kind: "unlinked" };
    const saved = stored?.membership;
    if (!ha.ready()) return { kind: "frozen", membership: saved, reason: "not_loaded" };
    if (!ha.up() || !acceptedLive || accepted === undefined) {
      return { kind: "frozen", membership: saved, reason: "link_down" };
    }
    return { kind: "live", membership: accepted.membership, notInHa: accepted.notInHa };
  }

  function currentMemberships(): ReadonlyMap<string, Membership> {
    const house = houseInput();
    const rooms = roomsOf(configState, stored, house);
    return memberships(configState, stored, ledger, rooms, house.kind);
  }

  function listed(
    deviceId: string,
  ): Readonly<{ info: DeviceInfo; transport: Transport }> | undefined {
    const key = transportOf(deviceId);
    const transport = Object.hasOwn(transports, key) ? transports[key] : undefined;
    const info = transport?.devices().get(deviceId);
    return transport === undefined || info === undefined ? undefined : { info, transport };
  }

  function profileOf(deviceId: string): Profiled | undefined {
    const found = listed(deviceId);
    return found === undefined ? undefined : findProfile(found.info.modelId, found.transport.key);
  }

  /** The range that the managed ones of these valves share, as a preset's change is held to it. */
  function valveRange(
    valveIds: readonly string[],
    kinds: ReadonlyMap<string, Membership>,
  ): RoomLimits | undefined {
    const managed = valveIds.filter((id) => kinds.get(id) === "managed" && isFollowed(id));
    return roomLimits(managed.flatMap((id) => profileOf(id)?.spec ?? []));
  }

  function isFollowed(deviceId: string): boolean {
    return followed.get(transportOf(deviceId))?.has(deviceId) === true;
  }

  /** Spec by valve id, for every followed device with a profile. */
  function specs(): ReadonlyMap<string, ValveSpec> {
    const map = new Map<string, ValveSpec>();
    for (const ids of followed.values()) {
      for (const id of ids) {
        const profile = profileOf(id);
        if (profile !== undefined) map.set(id, profile.spec);
      }
    }
    return map;
  }

  function zone(): string {
    const configured = readableStored()?.config.settings.timezone;
    if (zoneAccepted(configured)) return configured;
    const house = ha?.house()?.timeZone;
    if (zoneAccepted(house)) return house;
    return deps.processTimeZone;
  }

  function heldNow(): boolean {
    return forcedHold || readableStored()?.config.settings.holdWrites === true;
  }

  /**
   * The stored config as the world sees it: hold forced on after a failed `setHold(true)`, and
   * each network of `forcedDisarm` disarmed.
   */
  function worldStored(): StoredConfig | undefined {
    if (stored === undefined) return stored;
    let config = stored.config;
    if (forcedHold) config = { ...config, settings: { ...config.settings, holdWrites: true } };
    if (config.heatNetworks.some((network) => network.armed && forcedDisarm.has(network.id))) {
      const heatNetworks = config.heatNetworks.map((network) =>
        network.armed && forcedDisarm.has(network.id) ? { ...network, armed: false } : network,
      );
      config = { ...config, heatNetworks };
    }
    return config === stored.config ? stored : { ...stored, config };
  }

  /** Drops the forced disarm of every network that the saved config holds disarmed or not at all. */
  function settleForcedDisarm(saved: StoredConfig): void {
    for (const networkId of forcedDisarm) {
      const network = saved.config.heatNetworks.find((candidate) => candidate.id === networkId);
      if (network?.armed !== true) forcedDisarm.delete(networkId);
    }
  }

  function linkStates(): Record<string, boolean> {
    const links: Record<string, boolean> = {};
    for (const key of keys) links[key] = transports[key]?.linkUp() === true;
    if (ha !== undefined) links[HA_LINK_KEY] = ha.up();
    return links;
  }

  /** Every device each transport lists, for the transports that have delivered a list. */
  function deviceLists(): Record<string, ReadonlySet<string>> {
    const lists: Record<string, ReadonlySet<string>> = {};
    for (const key of keys) {
      const transport = transports[key];
      if (transport?.hasDeviceList() === true) lists[key] = new Set(transport.devices().keys());
    }
    return lists;
  }

  function faults(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const key of keys) {
      const fault = transports[key]?.fault();
      if (fault !== undefined) result[key] = fault;
    }
    return result;
  }

  type Readings = Readonly<{
    sensors: ReadonlyMap<string, SensorReading>;
    unobservable: ReadonlySet<string>;
  }>;

  /** One reading per sensor; see the task's table. Sensors are read through Home Assistant only. */
  function readSensors(sensors: readonly SensorRef[], nowMs: number): Readings {
    const readings = new Map<string, SensorReading>();
    const unobservable = new Set<string>();
    for (const sensor of sensors) {
      const id = sensorId(sensor);
      const entity = entityOf(sensor.ref);
      const none = (pending: boolean): SensorReading => ({
        sensorId: id,
        value: undefined,
        seenAt: undefined,
        pending,
      });
      if (ha === undefined || entity === undefined) {
        readings.set(id, none(false));
        continue;
      }
      // While the link is down an old value must not be fed to a valve.
      if (!ha.up()) {
        readings.set(id, none(true));
        continue;
      }
      const found = ha.sensor(entity);
      if (found === undefined) {
        readings.set(id, none(false));
        continue;
      }
      if (!found.observable) {
        unobservable.add(id);
        readings.set(id, { sensorId: id, value: found.celsius, seenAt: nowMs, pending: false });
        continue;
      }
      let seenAt = found.lastReportedAt;
      // Home Assistant's stamps from before a clock jump are off by the same step.
      if (seenAt !== undefined && jumpSeenAt !== undefined && seenAt < jumpSeenAt) {
        seenAt = jumpSeenAt;
      }
      readings.set(id, { sensorId: id, value: found.celsius, seenAt, pending: false });
    }
    return { sensors: readings, unobservable };
  }

  /** Every configured contact as Home Assistant shows it; unknown while the link is not up. */
  function readContacts(config: Config | undefined): ReadonlyMap<string, ContactReading> {
    const readings = new Map<string, ContactReading>();
    for (const entity of config === undefined ? [] : configuredContacts(config)) {
      readings.set(
        `${HA_PREFIX}${entity}`,
        (ha?.up() === true ? ha.contact(entity) : undefined) ?? UNKNOWN_CONTACT,
      );
    }
    return readings;
  }

  /**
   * The battery of every configured contact's device, keyed by contact id; undefined while the
   * link is not up or the device has no battery entity.
   */
  function readContactBatteries(
    config: Config | undefined,
  ): ReadonlyMap<string, number | undefined> {
    const batteries = new Map<string, number | undefined>();
    for (const entity of config === undefined ? [] : configuredContacts(config)) {
      batteries.set(`${HA_PREFIX}${entity}`, ha?.contactBattery(entity));
    }
    return batteries;
  }

  // ---- rooms from Home Assistant ---------------------------------------------------------------

  /** The transport addresses of every listed device that has a valve profile. */
  function valveAddresses(): ReadonlySet<string> {
    const addresses = new Set<string>();
    for (const transport of Object.values(transports)) {
      for (const info of transport.devices().values()) {
        if (findProfile(info.modelId, transport.key) !== undefined) addresses.add(info.address);
      }
    }
    return addresses;
  }

  /**
   * The valves Home Assistant may place in a room: every followed valve with a profile, and every
   * valve with a ledger record or in releasing, listed by its transport or not.
   */
  function placedValves(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const followedIds of followed.values()) {
      for (const id of followedIds) if (profileOf(id) !== undefined) ids.add(id);
    }
    for (const id of ledger?.records.keys() ?? []) ids.add(id);
    for (const id of stored?.releasing.keys() ?? []) ids.add(id);
    return ids;
  }

  function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    return a.size === b.size && [...a].every((id) => b.has(id));
  }

  type Placing = Readonly<{ view: MembershipView; placed: ReadonlySet<string> }>;

  /** The membership Home Assistant gives now, not yet accepted; undefined before its first load. */
  function placing(previous: AreaMembership | undefined): Placing | undefined {
    const snapshot = ha?.snapshot();
    if (snapshot === undefined) return undefined;
    const placed = placedValves();
    return { view: membershipFrom(snapshot, placed, previous), placed };
  }

  function commit(next: Placing): void {
    accepted = next.view;
    acceptedFor = next.placed;
  }

  /**
   * Takes the membership Home Assistant gives now. Runs under the lock; its callers then queue a
   * tick at once (a debounce would only delay one change).
   */
  function accept(previous: AreaMembership | undefined): boolean {
    const next = placing(previous);
    if (next === undefined) return false;
    commit(next);
    return true;
  }

  /**
   * Queues a label mirror; a failed one is logged and never fails its caller. When it changes the
   * label problems, the listeners hear of it at once.
   */
  function queueMirror(
    config: Config,
    membership: AreaMembership,
    scope: LabelScope = "all",
  ): void {
    if (labelSync === undefined) return;
    const shown = (): string =>
      labelSync
        .problems()
        .map((p) => JSON.stringify([p.kind, p.subject, p.data]))
        .join("\n");
    const before = shown();
    labelSync.mirror(config, membership, scope).then(
      () => {
        if (started && !stopping && shown() !== before) notify();
      },
      (error: unknown) => {
        log.error("a label mirror failed", { error: errorText(error) });
      },
    );
  }

  /** After an apply saved its config: the labels follow it while the house is live. */
  function mirrorApplied(): void {
    const current = readableStored();
    if (current !== undefined && accepted !== undefined && houseInput().kind === "live") {
      queueMirror(current.config, accepted.membership);
    }
  }

  /**
   * The sensor import, once per room: on every accepted membership, each room that has not had it
   * yet gets it. Home Assistant may load before the transports list the valves, so a room that
   * joins later gets its import when it joins. True when it saved.
   */
  async function importIfDue(membership: AreaMembership): Promise<boolean> {
    const current = readableStored();
    const snapshot = ha?.snapshot();
    if (
      ha === undefined ||
      snapshot === undefined ||
      current === undefined ||
      !importDue(current, membership)
    ) {
      return false;
    }
    const infos = sensorInfos(ha, snapshot, valveAddresses());
    const next = importSensors(current, membership, snapshot, infos, clock.nowMs());
    const outcome = await execute([{ kind: "saveConfig", stored: next }], false);
    if (outcome.stores.config !== true) return false;
    if (next.revision !== current.revision) {
      log.info("room sensors imported from room_temperature_sensor", { revision: next.revision });
    }
    refollow();
    return true;
  }

  /**
   * The link_up handler: after the link's full load the house is live at once. With a readable
   * config the sensor import runs when it is due, then the labels are mirrored: the config wins.
   */
  async function linkUp(at: number): Promise<void> {
    if (!started || stopping || at !== connection || ha?.up() !== true) return;
    if (!accept(accepted?.membership ?? stored?.membership)) return;
    acceptedLive = true;
    if (at > 0) haReloadedAt = clock.nowMs();
    const membership = accepted?.membership;
    try {
      if (membership !== undefined) {
        await importIfDue(membership);
        const current = readableStored();
        if (current !== undefined) queueMirror(current.config, membership);
      }
    } catch (error) {
      log.error("the sensor import or the label mirror failed", { error: errorText(error) });
    }
    queueTick();
  }

  /**
   * The settle: the user's label edits since the last mirror or pull become one config revision,
   * computed from the stored config and saved under this one hold of the lock, so an apply or a
   * hold change is never lost to it; then the membership is accepted. Without an edit, a changed
   * membership or a moved schedule label is answered by a mirror of the schedule labels.
   */
  async function settle(): Promise<void> {
    const next = placing(accepted?.membership);
    if (next === undefined) return;
    const previous = accepted?.membership;
    const membership = next.view.membership;
    const current = readableStored();
    let edit: HaEdit | undefined;
    try {
      edit = current === undefined ? undefined : labelSync?.pull(current.config, membership);
    } catch (error) {
      // A failed pull is no edit: the membership is still accepted.
      log.error("a label pull failed", { error: errorText(error) });
    }
    let saved = false;
    if (current !== undefined && edit !== undefined) {
      const edited = withHaEdit(current, edit, clock.nowMs());
      const outcome = await execute([{ kind: "saveConfig", stored: edited }], false);
      saved = outcome.stores.config === true;
      if (saved) {
        log.info("a label edit in Home Assistant was saved", {
          revision: edited.revision,
          items: edit.items,
        });
      }
    }
    commit(next);
    if (saved) refollow();
    if (await importIfDue(membership)) saved = true;
    // An edit that could not be saved: the config wins, and the labels go back to it.
    const full = saved || edit !== undefined;
    const config = readableStored()?.config;
    if (config !== undefined && full) {
      queueMirror(config, membership);
    } else if (
      config !== undefined &&
      (!sameMembership(previous, membership) || labelSync?.scheduleLabelsMoved() === true)
    ) {
      // A heatmaster_temp_sensor the user added stays until the next full mirror.
      queueMirror(config, membership, "schedules");
    }
    queueTick();
  }

  /** A burst of registry changes gives one settle, HA_SETTLE_MS after the last of them. */
  function armSettle(): void {
    if (!started || stopping) return;
    cancelSettle?.();
    cancelSettle = clock.after(HA_SETTLE_MS, () => {
      cancelSettle = undefined;
      void withLock(async () => {
        if (stopping || houseInput().kind !== "live") return;
        try {
          await settle();
        } catch (error) {
          log.error("a settle failed", { error: errorText(error) });
        }
      });
    });
  }

  /**
   * While live, a change of the valves Home Assistant may place (a transport lists or drops one, a
   * record is added or removed) places them again at once: no label edit is involved, so no settle.
   */
  function placeAgainIfChanged(): void {
    if (placingAgain || houseInput().kind !== "live" || sameSet(placedValves(), acceptedFor)) {
      return;
    }
    placingAgain = true;
    void withLock(async () => {
      placingAgain = false;
      const previous = accepted?.membership;
      if (
        houseInput().kind !== "live" ||
        sameSet(placedValves(), acceptedFor) ||
        !accept(previous)
      ) {
        return;
      }
      const membership = accepted?.membership;
      try {
        if (membership !== undefined) {
          const imported = await importIfDue(membership);
          const config = readableStored()?.config;
          if (config !== undefined && imported) queueMirror(config, membership);
          else if (config !== undefined && !sameMembership(previous, membership)) {
            queueMirror(config, membership, "schedules");
          }
        }
      } catch (error) {
        log.error("the sensor import or the label mirror failed", { error: errorText(error) });
      }
      queueTick();
    });
  }

  function onHaEvent(event: HaEvent): void {
    if (stopping) return;
    switch (event.kind) {
      case "link_up": {
        deps.onHaUp();
        // At once: the link reads the calendar next, and Home Assistant's zone is known only now.
        followCalendar();
        const at = connection;
        void withLock(() => linkUp(at));
        break;
      }
      case "link_down":
        connection += 1;
        acceptedLive = false;
        labelSync?.reset();
        cancelSettle?.();
        cancelSettle = undefined;
        requestTick();
        break;
      case "registries_changed":
        armSettle();
        break;
      case "changed":
        requestTick();
        break;
    }
  }

  function buildWorld(nowMs: number, extraSensors: readonly SensorRef[] = []): World {
    const devices = new Map<string, DeviceView>();
    for (const [key, ids] of followed) {
      const transport = transports[key];
      if (transport === undefined) continue;
      const usable = transport.fault() === undefined;
      for (const id of ids) {
        const info = transport.devices().get(id);
        if (info === undefined) continue;
        devices.set(id, {
          name: info.name,
          spec: findProfile(info.modelId, key)?.spec,
          usable,
          state: inbox.states.get(id),
        });
      }
    }
    const readable = readableStored();
    const { sensors, unobservable } = readSensors(
      [...roomSensors(readable?.config), ...extraSensors],
      nowMs,
    );
    const house = houseInput();
    return {
      configState,
      stored: worldStored(),
      house,
      ledger,
      devices,
      links: linkStates(),
      transportFaults: faults(),
      deviceLists: deviceLists(),
      sensors,
      unobservableSensors: unobservable,
      contacts: readContacts(readable?.config),
      contactBatteries: readContactBatteries(readable?.config),
      memory: inbox.memory,
      buckets,
      now: Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(zone()),
      thermostats:
        thermostats === undefined
          ? undefined
          : withUnsavedNotices(clampThermostatState(thermostats, nowMs)),
      outdoor: ha?.outdoor(),
      presence: ha?.presence(),
      calendar: ha?.calendar(),
      heatOutputs: ha?.heatOutputs() ?? new Map(),
      noticeOutcomes: [...noticeOutcomes],
      notifyServices: ha?.notifyServices(),
      startedAt: nowMs - (clock.monoMs() - runtimeStartedMono),
      haReloadedAt,
      runtimeProblems: ownProblems(house, readable),
    };
  }

  /** The notices with the unsaved entries they do not hold added (T10-3). */
  function foldedNotices(notices: NoticeState | undefined): NoticeState {
    if (notices === undefined) return unsavedNotices ?? EMPTY_NOTICES;
    const extra = [...(unsavedNotices ?? [])].filter(([id]) => !notices.has(id));
    return extra.length === 0 ? notices : new Map([...notices, ...extra]);
  }

  function withUnsavedNotices(state: ThermostatState): ThermostatState {
    const notices = foldedNotices(state.notices);
    return notices === state.notices ? state : { ...state, notices };
  }

  // ---- following ------------------------------------------------------------------------------

  /** Works out the devices to follow, tells each transport and the Home Assistant link. */
  function refollow(): void {
    const nowMs = clock.nowMs();
    const kinds = currentMemberships();
    const next = new Map<string, ReadonlySet<string>>();
    for (const key of keys) {
      const transport = transports[key];
      if (transport === undefined) continue;
      const ids = new Set<string>();
      for (const info of transport.devices().values()) {
        if (findProfile(info.modelId, key) === undefined) continue;
        if (unaddressable(info)) {
          if (!warnedTopics.has(`${info.deviceId}|${info.name}`)) {
            warnedTopics.add(`${info.deviceId}|${info.name}`);
            log.warn("a valve's name holds + or #, which no topic can carry; it is not followed", {
              valveId: info.deviceId,
              name: info.name,
            });
          }
          continue;
        }
        ids.add(info.deviceId);
      }
      for (const valveId of kinds.keys()) {
        const info = transport.devices().get(valveId);
        if (transportOf(valveId) === key && (info === undefined || !unaddressable(info))) {
          ids.add(valveId);
        }
      }
      next.set(key, ids);
    }
    const before = followed;
    followed = next;
    let states = inbox.states;
    const edit = (): Map<string, DeviceState> => {
      if (states === inbox.states) states = new Map(inbox.states);
      return states as Map<string, DeviceState>;
    };
    for (const ids of next.values()) {
      for (const id of ids) if (!states.has(id)) edit().set(id, newState(nowMs));
    }
    // A followed device without a profile that is no longer followed loses its state.
    for (const [key, ids] of before) {
      for (const id of ids) {
        if (next.get(key)?.has(id) === true || profileOf(id) !== undefined) continue;
        edit().delete(id);
        lastPayloads.delete(id);
      }
    }
    if (states !== inbox.states) inbox = { ...inbox, states };
    for (const key of keys) transports[key]?.follow(next.get(key) ?? new Set());
    if (ha !== undefined) {
      const entities = new Set<string>();
      for (const sensor of roomSensors(readableStored()?.config)) {
        const entity = entityOf(sensor.ref);
        if (entity !== undefined) entities.add(entity);
      }
      const config = readableStored()?.config;
      for (const entity of config === undefined ? [] : configuredContacts(config)) {
        entities.add(entity);
      }
      ha.watch(entities);
      const { seasons, houseModes } = (config ?? EMPTY_CONFIG).settings;
      const { source, windowMs } = seasons.outdoor;
      ha.watchOutdoor(source === undefined ? undefined : entityOf(source), windowMs);
      const { trackers, keepHome, homeZones, nearZones } = houseModes.presence;
      ha.watchPresence(
        entitiesOf(trackers),
        entitiesOf(keepHome),
        entitiesOf(homeZones),
        entitiesOf(nearZones),
      );
      const outputs = new Set<string>();
      for (const network of config?.heatNetworks ?? []) {
        for (const output of network.outputs) outputs.add(entityIdOf(output.entity));
      }
      ha.watchHeatOutputs(outputs);
    }
    placeAgainIfChanged();
  }

  /**
   * Tells the link which calendar to read, in which zone, and up to the end of the range by hand,
   * which replaces the events it overlaps however far ahead they are (H13). The link asks nothing
   * while none of it changed.
   */
  function followCalendar(): void {
    const { calendar } = (readableStored()?.config ?? EMPTY_CONFIG).settings.houseModes.vacation;
    ha?.watchCalendar(
      calendar === undefined ? undefined : entityOf(calendar),
      zone(),
      thermostats?.house.planned?.until,
    );
  }

  // ---- events ---------------------------------------------------------------------------------

  function applyCore(event: Event, nowMs: number): void {
    inbox = applyEvent(inbox, event, specs(), nowMs);
  }

  /** A tick after EVENT_DEBOUNCE_MS; none while a queued tick has not begun (it sees the change). */
  function requestTick(): void {
    if (!started || stopping || tickQueued || cancelDebounce !== undefined) return;
    cancelDebounce = clock.after(EVENT_DEBOUNCE_MS, () => {
      cancelDebounce = undefined;
      queueTick();
      wakeIdle();
    });
  }

  function handleRaw(key: string, event: RawEvent, at: number): void {
    switch (event.kind) {
      case "message": {
        if (!isFollowed(event.deviceId)) break;
        const profile = profileOf(event.deviceId);
        let decoded = NOTHING_DECODED;
        if (profile === undefined) lastPayloads.set(event.deviceId, event.payload);
        else decoded = profile.binding.decode(event.payload);
        applyCore(
          { kind: "device_message", deviceId: event.deviceId, decoded, lifeToken: event.lifeToken },
          at,
        );
        break;
      }
      case "rejoined":
        applyCore({ kind: "rejoined", deviceId: event.deviceId }, at);
        break;
      case "bridge_restarted":
        applyCore({ kind: "bridge_restarted", transport: key }, at);
        break;
      case "link_up":
        applyCore({ kind: "link_up", transport: key }, at);
        break;
      case "link_down":
        break;
      case "devices_changed":
        refollow();
        break;
    }
    requestTick();
  }

  function onTransportEvent(key: string, event: RawEvent): void {
    if (stopping) return;
    const at = clock.nowMs();
    if (executing) {
      queue.push({ key, event, at });
      return;
    }
    handleRaw(key, event, at);
  }

  // ---- ticks ----------------------------------------------------------------------------------

  function cancelTimers(): void {
    cancelInterval?.();
    cancelInterval = undefined;
    cancelDebounce?.();
    cancelDebounce = undefined;
    cancelSettle?.();
    cancelSettle = undefined;
    wakeIdle();
  }

  function queueTick(): void {
    if (!started || stopping || tickQueued) return;
    tickQueued = true;
    void withLock(async () => {
      tickQueued = false;
      try {
        await runTick();
      } catch (error) {
        await tickFailed(error);
      }
    });
  }

  /**
   * A tick that threw: logged once while the same error repeats, shown as a problem, noticed
   * (`noticeOutsideCore`), and the listeners still hear of it. The next tick runs as usual.
   */
  async function tickFailed(error: unknown): Promise<void> {
    const message = String(error);
    if (message !== tickError) log.error("a tick failed", { error: message });
    tickError = message;
    try {
      await noticeOutsideCore();
    } catch (failure) {
      log.error("a failed tick's notices could not be planned", { error: String(failure) });
    }
    try {
      notify();
    } catch (failure) {
      log.error("a snapshot could not be built", { error: String(failure) });
    }
  }

  /**
   * The notices the core could not plan: after a tick that threw (T3-2), and after every tick while
   * `state.json` cannot be read (T10-3). Planned as the core plans an incomplete tick's notices
   * (only the self-reporting kinds, nothing retired): from the runtime's problems, the last known
   * notice state and outcomes, and the last good config's settings. With a readable state the
   * result is saved through the thermostat save, the notices behind it, and the outcomes are taken
   * only once it is in force; otherwise it is kept in memory. A state that is not on the disk yet
   * is saved here too, as in a tick that runs.
   */
  async function noticeOutsideCore(): Promise<void> {
    const nowMs = clock.nowMs();
    const given = [...noticeOutcomes];
    const saved = thermostats;
    const before = foldedNotices(saved?.notices);
    const plan = planNotices(
      runtimeProblems(houseInput(), readableStored()),
      "partial",
      before,
      given,
      stored?.config.settings.notifications ?? DEFAULT_NOTIFICATIONS,
      { services: ha?.notifyServices(), reloadedAt: haReloadedAt },
      nowMs,
    );
    if (saved === undefined) {
      unsavedNotices = plan.state;
      noticeOutcomes.splice(0, given.length);
      await execute(plan.effects, false);
      return;
    }
    const next = plan.state === saved.notices ? saved : { ...saved, notices: plan.state };
    const save: Effect[] =
      next === saved && !unsaved ? [] : [{ kind: "saveThermostats", state: next }];
    await execute([...save, ...plan.effects], false);
    if (thermostats === next) {
      noticeOutcomes.splice(0, given.length);
      unsavedNotices = undefined;
    }
  }

  /** The clock-jump rule: a wall clock that moved unlike the monotonic one was set. */
  function checkJump(nowMs: number): void {
    const mono = clock.monoMs();
    if (lastWall !== undefined && lastMono !== undefined) {
      const drift = nowMs - lastWall - (mono - lastMono);
      if (Math.abs(drift) > CLOCK_JUMP_MS) {
        log.warn("the wall clock was set; every link counts as new", { driftMs: drift });
        jumpSeenAt = nowMs;
        for (const key of keys) applyCore({ kind: "link_up", transport: key }, nowMs);
      }
    }
    lastWall = nowMs;
    lastMono = mono;
  }

  function effectContext(overwriteUnreadable: boolean): EffectContext {
    return {
      configStore: deps.configStore,
      ledgerStore: deps.ledgerStore,
      thermostatStore: deps.thermostatStore,
      transports,
      bindingOf: (valveId) => profileOf(valveId)?.binding,
      overwriteUnreadable,
      savedLedger: () => ledger,
      savedConfig: () => stored,
      onLedgerSaved: (saved) => {
        ledger = saved;
      },
      onConfigSaved: (saved) => {
        stored = saved;
        configState = "ok";
        settleForcedDisarm(saved);
      },
      onThermostatsSaved: (saved) => {
        thermostats = saved;
        unsaved = false;
        if (stateSaves !== "work") log.info("the room states are saved again");
        stateSaves = "work";
      },
      onThermostatsKept: (kept, cause) => {
        thermostats = kept;
        unsaved = true;
        if (stateSaves !== "kept") {
          log.error("the room states cannot be saved; they stay in force in memory only", {
            error: errorText(cause),
          });
        }
        stateSaves = "kept";
      },
      markAhead,
      clearAhead,
      onSent: (valveId, what) => {
        applyCore({ kind: "sent", valveId, what, at: clock.nowMs() }, clock.nowMs());
      },
      notify: noticeSender.notifyWindowOpen,
      dismiss: noticeSender.dismissWindowOpen,
      notifyAway: noticeSender.notifyAway,
      dismissAway: noticeSender.dismissAway,
      switchHeatOutput,
      notice: noticeSender.notice,
    };
  }

  async function markAhead(): Promise<boolean> {
    try {
      await deps.thermostatStore.markAhead();
      return true;
    } catch (error) {
      if (stateSaves !== "held") {
        log.error("the mark of unsaved room states could not be set; valve writes are held", {
          error: errorText(error),
        });
      }
      stateSaves = "held";
      return false;
    }
  }

  /** A mark that stays costs one takeover at the next start; the next save tries again. */
  async function clearAhead(): Promise<void> {
    try {
      await deps.thermostatStore.clearAhead();
    } catch (error) {
      log.warn("the marker of saved room states could not be put in place", {
        error: errorText(error),
      });
    }
  }

  /**
   * The tick's effects, with the save of the state in force when the tick asks for none itself.
   * `inForce` is the state the tick judged, which it leaves as is. One that is not on the disk yet
   * is saved before the rest (K1). One that is, but behind a save that failed with nothing kept,
   * such as a refused command's, is saved after the rest: nothing rests on it, so its failure must
   * not hold anything, and only a save that works ends the problem.
   */
  function withStateSave(
    effects: readonly Effect[],
    inForce: ThermostatState | undefined,
  ): readonly Effect[] {
    if (inForce === undefined || stateAsked(effects) !== undefined) return effects;
    const save: Effect = { kind: "saveThermostats", state: inForce };
    if (unsaved) return [save, ...effects];
    return storeFailed.state === true ? [...effects, save] : effects;
  }

  /**
   * The tick's effects, with the public copy of the saved ledger while its last save failed and
   * they write none themselves: nothing else would write it before the ledger next changes. It
   * comes behind the tick's save of the state, which needs the space more. A tick that saves the
   * ledger writes the copy itself, so this one is never tried behind a failed save of the ledger.
   */
  function withCopySave(effects: readonly Effect[]): readonly Effect[] {
    if (storeFailed.copy !== true || ledger === undefined) return effects;
    if (effects.some(({ kind }) => kind === "writeOriginalsCopy")) return effects;
    const at = effects.findIndex(({ kind }) => kind === "saveThermostats") + 1;
    return [...effects.slice(0, at), { kind: "writeOriginalsCopy", ledger }, ...effects.slice(at)];
  }

  /** The state the effects save, if any. */
  function stateAsked(effects: readonly Effect[]): ThermostatState | undefined {
    return effects.find((effect) => effect.kind === "saveThermostats")?.state;
  }

  /** Switches a heat output (D12, D18); a failure is logged and not retried here. */
  async function switchHeatOutput(entity: string, on: boolean): Promise<void> {
    if (ha === undefined) {
      log.warn("a heat output was not switched: there is no Home Assistant link", { entity, on });
      return;
    }
    log.debug("switching a heat output", { entity, on });
    try {
      await ha.switchHeatOutput(entity, on);
    } catch (error) {
      log.warn("switching a heat output failed", { entity, on, error: errorText(error) });
    }
  }

  /** What a tick's effects need besides the effects: see `execute`. */
  type TickRun = Readonly<{
    /** Runs before the first effect. */
    before: () => Promise<void>;
    /** The world the tick read, for the valves whose publish is held. */
    world: World;
  }>;

  /** The memory the tick over `world` began with for the valve; undefined for one without a spec. */
  function memoryAtStart(world: World, valveId: string): ValveMemory | undefined {
    const known = world.memory.valves.get(valveId);
    const spec = world.devices.get(valveId)?.spec;
    return known ?? (spec === undefined ? undefined : startMemory(world, valveId, spec));
  }

  /**
   * Takes back what a tick's result, `ticked`, counts as sent to the valves that wait for a save.
   * A held valve's `thermostat` group memory and its tokens go back to those of the start (R20),
   * also when what is held is another setting; that one's tries stay spaced, but do not count
   * toward not holding (K1c). A waiting valve gets its whole memory of the start.
   */
  function takeBack(outcome: EffectOutcome, world: World, ticked: Memory): void {
    const valves = new Map(inbox.memory.valves);
    const change = (
      valveId: string,
      restore: (current: ValveMemory, start: ValveMemory) => ValveMemory,
    ): void => {
      const current = valves.get(valveId);
      const start = memoryAtStart(world, valveId);
      if (current === undefined || start === undefined) return;
      valves.set(valveId, restore(current, start));
    };
    for (const [valveId, groups] of outcome.held) {
      change(valveId, (current, start) =>
        uncountHeld(restoreThermostatGroup(current, start), start, groups),
      );
    }
    for (const valveId of outcome.waiting) {
      change(valveId, (current, start) =>
        restoreUnsent(current, ticked.valves.get(valveId), start),
      );
    }
    inbox = { ...inbox, memory: { ...inbox.memory, valves } };
  }

  /** Executes what a person asked for, who gets the error of a save that failed (`raise`). */
  function executeAsked(
    effects: readonly Effect[],
    overwriteUnreadable: boolean,
  ): Promise<EffectOutcome> {
    return execute(effects, overwriteUnreadable, undefined, true);
  }

  /**
   * Notes which saves worked. A failed save of the config or the ledger that a person `asked` for
   * is refused to them and never tried again, so it is no problem that lasts. Each refusal is
   * logged; of a problem that lasts, only its beginning and its end.
   */
  function noteStores(outcome: EffectOutcome, asked: boolean): void {
    for (const name of STORE_NAMES) {
      const saved = outcome.stores[name];
      if (saved === undefined) continue;
      const refused = asked && !saved && (name === "config" || name === "ledger");
      const failedBefore = storeFailed[name] === true;
      if (!refused) storeFailed[name] = !saved;
      if (!saved && (refused || !failedBefore))
        logFailure(outcome, outcome.storeErrors[name], name);
      // The room states have a line of their own, see `stateSaves`.
      if (saved && failedBefore && name !== "state") {
        log.info("a file can be saved again", { store: name });
      }
    }
  }

  function logFailure(outcome: EffectOutcome, cause: unknown, store?: StoreName): void {
    if (cause === undefined) return;
    log.error("an effect failed", {
      ...(store === undefined ? {} : { store }),
      error: errorText(cause),
      unsent: outcome.unsent,
      unpushed: outcome.unpushed,
      waiting: outcome.waiting,
      held: [...outcome.held.keys()],
    });
  }

  /**
   * Executes effects; afterwards what is held or waits is taken back (`takeBack`), then come the
   * failed-send rule, the stores' state and the queued events. `asked`: see `noteStores`.
   */
  async function execute(
    effects: readonly Effect[],
    overwriteUnreadable: boolean,
    run?: TickRun,
    asked = false,
  ): Promise<EffectOutcome> {
    // Events stay queued until every await of this function is done: one that skipped the
    // queue would be applied before older ones and before the failed-send rule.
    executing = true;
    const ticked = inbox.memory;
    let outcome: EffectOutcome;
    try {
      await run?.before();
      outcome = await executeEffects(effects, effectContext(overwriteUnreadable));
      if (outcome.stores.ledger === true || outcome.stores.copy === true) {
        copyRecords = await deps.ledgerStore.copyRecords().catch((error: unknown) => {
          log.error("reading the copy's record count failed", { error: errorText(error) });
          return copyRecords;
        });
      }
    } finally {
      executing = false;
    }
    // Nothing below awaits: the queue is drained before any new event can arrive.
    const nowMs = clock.nowMs();
    noteStores(outcome, asked);
    logFailure(outcome, outcome.sendError);
    // Only a tick sends to valves: outside one there is no start to go back to.
    if (run !== undefined) takeBack(outcome, run.world, ticked);
    if (outcome.unsent.length > 0) {
      applyCore({ kind: "resync_requested", valveIds: new Set(outcome.unsent) }, nowMs);
    }
    for (const valveId of outcome.unpushed) applyCore({ kind: "push_failed", valveId }, nowMs);
    for (const queued of queue.splice(0)) handleRaw(queued.key, queued.event, queued.at);
    return outcome;
  }

  /**
   * A save of the config made by `tick` holds the real config, not the world's with the hold forced
   * on after a failed `setHold(true)` or a network forced disarmed (D25): what is forced is the
   * world's, and is saved only by its own change.
   */
  function withoutForced(result: TickResult, worldConfig: Config | undefined): TickResult {
    if (stored === undefined || worldConfig === stored.config) return result;
    const effects = result.effects.map((effect) =>
      effect.kind === "saveConfig" && effect.stored.config === worldConfig
        ? { ...effect, stored: { ...effect.stored, config: stored?.config ?? worldConfig } }
        : effect,
    );
    return { ...result, effects };
  }

  /**
   * A release ordered after now was clamped by the tick. Kept here whether or not its save
   * works, so that a failing save does not move the order forward at every tick.
   */
  function keepClamped(nowMs: number): void {
    if (stored === undefined) return;
    if (![...stored.releasing.values()].some((orderedAt) => orderedAt > nowMs)) return;
    const releasing = new Map<string, number>();
    for (const [valveId, orderedAt] of stored.releasing) {
      releasing.set(valveId, Math.min(orderedAt, nowMs));
    }
    stored = { ...stored, releasing };
  }

  async function runTick(): Promise<void> {
    if (!started || stopping) return;
    const nowMs = clock.nowMs();
    checkJump(nowMs);
    followCalendar();
    const world = buildWorld(nowMs);
    const folding = unsavedNotices !== undefined && world.thermostats !== undefined;
    const given = tick(world);
    const result = withoutForced(given, world.stored?.config);
    keepClamped(nowMs);
    inbox = { ...inbox, memory: result.memory };
    const previous = lastTick;
    // The budget is saved before anything is sent: a crash after a send never loses a charge.
    // The buckets take the new stamps before the save is awaited: a direct ask may read them.
    const effects = withStateSave(withCopySave(result.effects), world.thermostats);
    const outcome = await execute(effects, false, {
      before: async () => {
        const pacing: PacingInputs = {
          memory: result.memory,
          buckets,
          kinds: currentMemberships(),
          configState,
          nowMs,
        };
        buckets = { ...buckets, stamps: pacingStamps(pacing), freeAsks: pacingFreeAsks(pacing) };
        await pacingSaver.save(pacing);
      },
      world,
    });
    // R20: the room statuses, the season and the house mode show the state in force; a state that
    // was neither saved nor kept (K1) leaves those of the previous tick.
    const asked = stateAsked(effects);
    const uncommitted = asked !== undefined && thermostats !== asked;
    // T10-2: the outcomes are taken with the state that holds them; those that arrived meanwhile
    // stay behind them. Without a readable state `noticeOutsideCore` takes them.
    if (!uncommitted && world.thermostats !== undefined) {
      noticeOutcomes.splice(0, world.noticeOutcomes.length);
    }
    if (folding && asked !== undefined && !uncommitted) unsavedNotices = undefined;
    lastTick = {
      rooms: uncommitted ? (previous?.rooms ?? new Map()) : result.rooms,
      season: uncommitted ? previous?.season : result.season,
      house: uncommitted ? previous?.house : result.house,
      heat: uncommitted ? previous?.heat : result.heat,
      problems: result.problems,
      pending: result.pending,
      timeZone: world.now.timeZoneId,
      tickedAt: nowMs,
    };
    if (outcome.stores.config === true || outcome.stores.ledger === true) refollow();
    tickError = undefined;
    if (world.thermostats === undefined) {
      // As after a failed tick: a failure here is logged and does not fail the tick (T10).
      try {
        await noticeOutsideCore();
      } catch (failure) {
        log.error("the notices outside the core could not be planned", { error: String(failure) });
      }
    }
    notify();
  }

  function notify(): void {
    const snapshot = makeSnapshot();
    for (const listener of [...listeners]) {
      try {
        listener(snapshot);
      } catch (error) {
        log.error("a snapshot listener failed", { error: String(error) });
      }
    }
  }

  // ---- the direct ask -------------------------------------------------------------------------

  /** A read a user triggered; see the task's direct-ask rule. */
  async function directAsk(valveId: string): Promise<void> {
    const found = listed(valveId);
    if (found === undefined) throw new HeatmasterError("valve_unknown", { valveId });
    const profile = findProfile(found.info.modelId, found.transport.key);
    // A name that holds + or # cannot be addressed, and the valve is not followed (see refollow).
    if (profile === undefined || unaddressable(found.info)) {
      throw new HeatmasterError("valve_unsupported", { valveId });
    }
    if (found.transport.fault() !== undefined || !found.transport.linkUp()) {
      throw new HeatmasterError("transport_unusable", { valveId });
    }
    const nowMs = clock.nowMs();
    const recent = (directAsks.get(valveId) ?? []).filter(
      (at) => nowMs - at < DIRECT_ASK_WINDOW_MS && at <= nowMs,
    );
    const last = recent.at(-1);
    if (
      (last !== undefined && nowMs - last < DIRECT_ASK_SPACING_MS) ||
      recent.length >= DIRECT_ASK_WINDOW_LIMIT
    ) {
      directAsks.set(valveId, recent);
      throw new HeatmasterError("ask_limited", { valveId });
    }
    // A direct ask reports what a refresh reports; the days are the tick's to ask for.
    const payload = profile.binding.encodeRefresh(false);
    if (payload === undefined) return;
    directAsks.set(valveId, [...recent, nowMs]);
    // Stamped before the send, so a tick that runs while the read is awaited already waits; a
    // failed read only delays the core by the spacing. A valve with no memory yet starts one with
    // the bucket the tick would start it with.
    const bucketFullAt = buckets.stamps.get(valveId) ?? buckets.fallback;
    const freeAskAt = buckets.freeAsks?.get(valveId) ?? buckets.freeAskFallback;
    applyCore({ kind: "asked_directly", valveId, at: nowMs, bucketFullAt, freeAskAt }, nowMs);
    await found.transport.read(valveId, payload);
    // And again once it went out, so the spacing is measured from the end of a slow send.
    const sentAt = clock.nowMs();
    applyCore({ kind: "asked_directly", valveId, at: sentAt, bucketFullAt, freeAskAt }, sentAt);
  }

  /** Asks each valve directly; a refusal (its limit, an unusable transport) is logged at info. */
  async function askQuietly(valveIds: readonly string[]): Promise<void> {
    for (const valveId of valveIds) {
      try {
        await directAsk(valveId);
      } catch (error) {
        log.info("a direct ask was not sent", { valveId, error: String(error) });
      }
    }
  }

  // ---- changes --------------------------------------------------------------------------------

  async function plan(raw: unknown, options: ApplyOptions, dryRun: boolean): Promise<ChangePlan> {
    const config = validateConfig(raw);
    const nowMs = clock.nowMs();
    const world = buildWorld(nowMs, roomSensors(config));
    const addresses = valveAddresses();
    const infos = new Map<string, SensorInfo>();
    for (const sensor of roomSensors(config)) {
      const entity = entityOf(sensor.ref);
      infos.set(
        sensorId(sensor),
        ha === undefined || entity === undefined
          ? { exists: false, isTemperature: false, onValve: false }
          : ha.sensorInfo(entity, addresses),
      );
    }
    const changeOptions: ChangeOptions = {
      expectedRevision: options.expectedRevision,
      dryRun,
      overwriteUnreadable: options.overwriteUnreadable,
      haLinked: ha?.ready() === true,
    };
    const contacts = new Map<string, ContactInfo>();
    for (const entityId of configuredContacts(config)) {
      contacts.set(
        entityId,
        ha === undefined ? { exists: false, isBinary: false } : ha.contactInfo(entityId),
      );
    }
    const result = planChange(world, raw, changeOptions, infos, contacts);
    // The joining valves, and those that wait because they have not reported, are asked to report.
    const unobserved = result.pending.filter((p) => p.reason === "valve_not_observed");
    const asked = [...result.joining, ...unobserved].map((entry) => entry.valveId);
    if (asked.length > 0) await askQuietly(asked);
    return result;
  }

  /** Executes a change's effects, then follows again and ticks; raises a failure afterwards. */
  async function carryOut(effects: readonly Effect[], overwriteUnreadable: boolean): Promise<void> {
    const outcome = await executeAsked(effects, overwriteUnreadable);
    refollow();
    await runTick();
    raise(outcome);
  }

  /** Saves the config a Home Assistant select's choice makes, if it changes; then a tick. */
  function configChoice(choose: (current: StoredConfig) => StoredConfig): Promise<void> {
    if (!started || stopping) return Promise.reject(notStarted());
    return withLock(async () => {
      requireStarted();
      const current = readableStored();
      if (current === undefined) throw new ChangeRefused("config_unreadable");
      const next = choose(current);
      if (next === current) return;
      const outcome = await executeAsked([{ kind: "saveConfig", stored: next }], false);
      refollow();
      await runTick();
      if (outcome.stores.config === true) mirrorApplied();
      raise(outcome);
    });
  }

  // ---- snapshot -------------------------------------------------------------------------------

  function deviceLiveness(deviceId: string, nowMs: number): Liveness {
    const state = inbox.states.get(deviceId);
    const transport = transports[transportOf(deviceId)];
    if (state === undefined || transport?.linkUp() !== true) return "unknown";
    return liveness(state, nowMs, VALVE_SILENT_AFTER_MS);
  }

  function storeProblems(): Problem[] {
    // A hold or a disarm whose save failed is in force all the same, without being on the disk.
    const forced = forcedHold || forcedDisarm.size > 0;
    const failed = (name: StoreName): boolean =>
      name === "pacing"
        ? pacingSaver.failed()
        : storeFailed[name] === true || (name === "config" && forced);
    return STORE_NAMES.filter(failed).map((name) => {
      const problem = problemStoreWriteFailed(name);
      // Without the mark the room states are not in force either: its text says so.
      return name === "state" && stateSaves === "held"
        ? { ...problem, data: { ...problem.data, writes: "held" } }
        : problem;
    });
  }

  /** The label problems Home Assistant shows, while the house is live and the config readable. */
  function haLabelProblems(house: HouseInput, readable: StoredConfig | undefined): Problem[] {
    if (ha === undefined || house.kind !== "live" || readable === undefined) return [];
    const snapshot = ha.snapshot();
    if (snapshot === undefined) return [];
    const infos = sensorInfos(ha, snapshot, valveAddresses());
    const contacts = contactInfos(ha, snapshot, configuredContacts(readable.config));
    return [...labelProblems(readable.config, house.membership, snapshot, infos, contacts)];
  }

  /** The last tick's problems and those the runtime raises itself. */
  function runtimeProblems(house: HouseInput, readable: StoredConfig | undefined): Problem[] {
    return [
      ...(lastTick?.problems ?? []),
      ...storeProblems(),
      ...pacingProblems(),
      ...(tickError === undefined ? [] : [problemTickFailed()]),
      ...labelWriteProblems(house, readable),
      ...haLabelProblems(house, readable),
    ];
  }

  /**
   * The problems the runtime raises itself that a tick plans notices for (I2): all but the last
   * tick's and `tick_failed`, which a tick that runs has put right.
   */
  function ownProblems(house: HouseInput, readable: StoredConfig | undefined): Problem[] {
    return [
      ...storeProblems(),
      ...pacingProblems(),
      ...labelWriteProblems(house, readable),
      ...haLabelProblems(house, readable),
    ];
  }

  function pacingProblems(): Problem[] {
    return pacingUnreadableUntil !== undefined && clock.nowMs() < pacingUnreadableUntil
      ? [problemPacingUnreadable()]
      : [];
  }

  /**
   * Label write problems belong to the live house: while the link is down or the config is
   * unreadable no mirror runs that could clear them.
   */
  function labelWriteProblems(house: HouseInput, readable: StoredConfig | undefined): Problem[] {
    return house.kind === "live" && readable !== undefined
      ? [...(labelSync?.problems() ?? [])]
      : [];
  }

  function makeSnapshot(): Snapshot {
    const nowMs = clock.nowMs();
    const readable = readableStored();
    const kinds = currentMemberships();
    const membershipRecord: Record<string, Membership> = {};
    for (const [id, kind] of sorted(kinds, ([id]) => id)) membershipRecord[id] = kind;

    const house = houseInput();
    const listing = { transportFaults: faults(), deviceLists: deviceLists() };
    const stranded = [...kinds]
      .filter(
        ([id, kind]) =>
          kind === "managed" && strandedValve(house, id, transportListed(listing, id)),
      )
      .map(([id]) => id)
      .sort();
    const membership = house.kind === "unlinked" ? stored?.membership : house.membership;
    const config = readable?.config ?? EMPTY_CONFIG;
    const resolved = resolveRooms(config, membership);
    const resolvedById = new Map(resolved.rooms.map((room) => [room.id, room]));
    const managed = new Set((roomsOf(configState, stored, house) ?? []).map((room) => room.id));
    const now = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(zone());
    const rooms: RoomSnapshot[] = sorted(membership?.rooms ?? [], ([id]) => id).map(
      ([areaId, area]) => {
        const room = resolvedById.get(areaId);
        const entry = config.rooms.get(areaId);
        const scheduleId = room?.scheduleId;
        const presets =
          room === undefined || readable === undefined
            ? undefined
            : effectivePresets(readable.config, room);
        return {
          roomId: areaId,
          name: area.name,
          managed: managed.has(areaId),
          scheduleId,
          scheduleName: config.schedules.find((schedule) => schedule.id === scheduleId)?.name,
          valveIds: area.valveIds,
          sensors: room?.sensors ?? entry?.sensors ?? [],
          contacts: room?.contacts ?? entry?.contacts ?? [],
          limits: room?.limits ?? entry?.limits,
          overrideMaxMs: room?.overrideMaxMs,
          houseModes: room?.houseModes,
          nextChangeEndAt:
            room === undefined || readable === undefined || !managed.has(areaId)
              ? undefined
              : nextChangeEndAt(readable.config, room, thermostats, now),
          window: room?.window,
          seasonOff: room?.seasonOff,
          houseModeChange: room?.houseModeChange,
          childLockSetting: entry?.childLock,
          presets,
          presetTargets: presets && presetTargets(presets, valveRange(area.valveIds, kinds)),
          status: snapshotStatus(lastTick?.rooms.get(areaId)),
        };
      },
    );

    const devices: DeviceSnapshot[] = [];
    for (const key of keys) {
      const transport = transports[key];
      if (transport === undefined) continue;
      for (const info of transport.devices().values()) {
        const state = inbox.states.get(info.deviceId);
        devices.push({
          deviceId: info.deviceId,
          transport: key,
          name: info.name,
          modelId: info.modelId,
          manufacturer: info.manufacturer,
          firmware: info.firmware,
          supported: findProfile(info.modelId, key) !== undefined,
          membership: kinds.get(info.deviceId),
          liveness: deviceLiveness(info.deviceId, nowMs),
          observed: state?.messageAt !== undefined,
          heardAt: state?.heardAt,
          sensorSource: sensorSourceOf(state),
        });
      }
    }
    devices.sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0));

    const unassigned: UnassignedValve[] = [];
    for (const device of devices) {
      if (!device.supported || !isFollowed(device.deviceId)) continue;
      if (device.membership !== undefined && device.membership !== "orphan") continue;
      unassigned.push({
        valveId: device.deviceId,
        name: device.name,
        observed: device.observed,
        liveness: device.liveness,
        heardAt: device.heardAt,
        values: describeValues(inbox.states.get(device.deviceId)),
        reason: house.kind === "live" ? accepted?.unplaced.get(device.deviceId) : undefined,
      });
    }

    const refs = roomSensors(readable?.config);
    const { sensors: readings, unobservable } = readSensors(refs, nowMs);
    const sensors: SensorSnapshot[] = refs.map((sensor) => {
      const id = sensorId(sensor);
      const reading = readings.get(id);
      const entity = entityOf(sensor.ref);
      return {
        sensorId: id,
        ref: sensor.ref,
        name: (entity === undefined ? undefined : ha?.entityName(entity)) ?? sensor.ref,
        celsius: reading?.value,
        seenAt: reading?.seenAt,
        pending: reading?.pending === true,
        unobservable: unobservable.has(id),
      };
    });

    const contactReadings = readContacts(readable?.config);
    const contactBatteries = readContactBatteries(readable?.config);
    const contacts: ContactSnapshot[] = [...contactReadings].map(([ref, reading]) => ({
      contactId: ref,
      ref,
      open: reading.open,
      battery: contactBatteries.get(ref),
    }));

    const problems = runtimeProblems(house, readable);
    // After every problem is in: the label problems name areas.
    const areaNames: Record<string, string> = {};
    for (const { subject } of problems) {
      const name = subject.kind === "area" ? ha?.areaName(subject.id) : undefined;
      if (name !== undefined) areaNames[subject.id] = name;
    }
    const entityNames: Record<string, string> = {};
    const named = [
      ...entitiesOf([...refs.map((sensor) => sensor.ref), ...contactReadings.keys()]),
      ...problems.flatMap(({ subject }) => (subject.kind === "entity" ? [subject.id] : [])),
    ];
    for (const entity of named) {
      const name = ha?.entityName(entity);
      if (name !== undefined) entityNames[entity] = name;
    }
    const settings = readable?.config.settings;
    const settingNames: Record<string, string> = {};
    for (const ref of settings === undefined ? [] : settingRefs(settings)) {
      const entity = entityOf(ref);
      const name = entity === undefined ? undefined : ha?.entityName(entity);
      if (name !== undefined) settingNames[ref] = name;
    }

    return {
      revision: readable?.revision ?? 0,
      configState,
      house: house.kind,
      houseFrozenReason: house.kind === "frozen" ? house.reason : undefined,
      ledgerReadable: ledger !== undefined,
      originalsCopyRecords: copyRecords,
      held: heldNow(),
      language: readable?.config.settings.language ?? "en",
      timeZone: lastTick?.timeZone ?? zone(),
      tickedAt: lastTick?.tickedAt,
      rooms,
      unusedEntries: resolved.unused,
      haChanges: readable?.haChanges ?? [],
      problems,
      memberships: membershipRecord,
      stranded,
      devices,
      unassigned,
      pending: lastTick?.pending ?? [],
      sensors,
      contacts,
      links: linkStates(),
      transportFaults: faults(),
      areaNames,
      entityNames,
      schedules: config.schedules.map((schedule) => ({
        id: schedule.id,
        name: schedule.name,
        document: scheduleToRaw(schedule),
      })),
      defaultScheduleId: config.defaultScheduleId,
      presets: readable?.config.presets,
      seasonsAndModes: settings && seasonsAndModesToRaw(settings),
      settingNames,
      season: lastTick?.season,
      houseMode: lastTick?.house,
      childLock: settings?.childLock,
      heat: lastTick?.heat,
    };
  }

  // ---- diagnostics ----------------------------------------------------------------------------

  function memoryDiagnostics(nowMs: number): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [valveId, vm] of sorted(inbox.memory.valves, ([id]) => id)) {
      const marks: Record<string, unknown> = {};
      const writes: Record<string, number> = {};
      for (const [group, gm] of Object.entries(vm.groups) as [Group, (typeof vm.groups)[Group]][]) {
        if (gm === undefined) continue;
        if (gm.mark !== undefined) marks[group] = { ...gm.mark };
        writes[group] = gm.writes.filter((w) => nowMs - w.at <= 24 * HOUR_MS).length;
      }
      result[valveId] = {
        tokens: vm.tokens,
        tokensAt: vm.tokensAt,
        lockTokens: vm.lockTokens,
        lockTokensAt: vm.lockTokensAt,
        lastWriteAt: vm.lastWriteAt,
        marks,
        writes24h: writes,
        asks: [...vm.asks],
        lastPushAt: vm.lastPushAt,
        feedValue: vm.feedValue,
        feedAt: vm.feedAt,
      };
    }
    return result;
  }

  function diagnostics(): Readonly<Record<string, unknown>> {
    const nowMs = clock.nowMs();
    const snapshot = makeSnapshot();
    const devices: Record<string, unknown> = {};
    for (const ids of followed.values()) {
      for (const id of sorted(ids, (x) => x)) {
        const found = listed(id);
        const state = inbox.states.get(id);
        devices[id] = {
          info: found?.info,
          liveness: deviceLiveness(id, nowMs),
          heardAt: state?.heardAt,
          messageAt: state?.messageAt,
          values: describeValues(state),
          readings: state === undefined ? undefined : { ...state.readings },
          payload: lastPayloads.get(id),
        };
      }
    }
    const sensors: Record<string, unknown> = {};
    for (const sensor of snapshot.sensors) {
      sensors[sensor.sensorId] = { ...sensor };
    }
    let previewed: unknown;
    try {
      previewed = previewWrites(buildWorld(nowMs)).map((write) => ({
        valveId: write.valveId,
        values: Object.fromEntries(
          Object.entries(write.values).map(([key, value]) => [
            key,
            describeValue(key as SettingKey, value),
          ]),
        ),
        current: Object.fromEntries(
          Object.entries(write.current).map(([key, value]) => [
            key,
            describeValue(key as SettingKey, value),
          ]),
        ),
      }));
    } catch (error) {
      previewed = { error: String(error) };
    }
    const saved = thermostats?.house;
    const modes = stored?.config.settings.houseModes;
    const now = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(zone());
    const savedPauseEnd = saved && modes && pausedUntil(saved, modes, now);
    const edge = firstAbsenceEdge(snapshot.houseMode, saved, savedPauseEnd);
    const result = {
      revision: snapshot.revision,
      configState,
      config: configDiagnostics(stored),
      ledger: ledger === undefined ? undefined : ledgerToRaw(ledger),
      memberships: snapshot.memberships,
      devices,
      sensors,
      memory: memoryDiagnostics(nowMs),
      house: snapshot.house,
      houseFrozenReason: snapshot.houseFrozenReason,
      rooms: snapshot.rooms.map((room) => roomDiagnostics(room, edge)),
      unusedEntries: snapshot.unusedEntries,
      problems: snapshot.problems,
      preview: previewed,
      links: snapshot.links,
      transports: keys.map((key) => ({
        key,
        fault: transports[key]?.fault(),
        link: transports[key]?.linkUp() === true,
      })),
      ha:
        ha === undefined ? undefined : { state: ha.state(), ready: ha.ready(), house: ha.house() },
      timeZone: snapshot.timeZone,
      houseMode: houseDiagnostics(snapshot.houseMode),
    };
    // Who is tracked and who is home stays private (H17): in the config, the problems' subjects
    // and the verdict alike; so do the phones notices are pushed to (plan 4b), and the calendar
    // that plans a Vacation (H16).
    // The last tick's verdict may still name a ref that a config apply has since removed.
    const { presence, vacation } = stored?.config.settings.houseModes ?? {};
    const refs = new Set([
      ...(presence?.trackers ?? []),
      ...(presence?.keepHome ?? []),
      ...(snapshot.houseMode?.verdict.home ?? []),
      ...(snapshot.houseMode?.verdict.trackers ?? []).map((tracker) => tracker.ref),
      ...(snapshot.houseMode?.verdict.keepHome ?? []).map((entity) => entity.ref),
      ...(stored?.config.settings.notifications.push ?? []),
      ...(vacation?.calendar === undefined ? [] : [vacation.calendar]),
      ...snapshot.problems
        .filter(({ kind }) => PRIVATE_SUBJECTS.includes(kind))
        .map((problem) => problem.subject.id),
    ]);
    const notices = noticeDiagnostics(thermostats?.notices ?? unsavedNotices, refs);
    // One plain JSON value: no undefined, no Map, nothing shared with the runtime's state.
    const plain = JSON.parse(JSON.stringify({ ...result, notices })) as unknown;
    return redactRefs(plain, refs) as Readonly<Record<string, unknown>>;
  }

  // ---- the public value -----------------------------------------------------------------------

  return {
    async start() {
      if (started) return;
      runtimeStartedMono = clock.monoMs();
      haReloadedAt = undefined;
      const loaded = await deps.configStore.load();
      configState = loaded.state;
      stored = loaded.stored;
      if (loaded.state === "unreadable") {
        log.error("the config cannot be read", { reason: loaded.reason });
      }
      // A ledger file is expected when the stored state implies records.
      const expected =
        configState === "unreadable" ||
        (stored !== undefined &&
          ([...(stored.membership?.rooms.values() ?? [])].some(
            (room) => room.valveIds.length > 0,
          ) ||
            stored.releasing.size > 0));
      ledger = await deps.ledgerStore.load(expected);
      copyRecords = await deps.ledgerStore.copyRecords();
      // A fresh install (R5): no config file, no ledger record, none in the copy. It starts with
      // writes held, saved before the first tick.
      if (configState === "empty" && ledger?.records.size === 0 && copyRecords === 0) {
        log.info("a fresh install: the empty config is saved with writes held");
        await execute([{ kind: "saveConfig", stored: FRESH_STORED }], false);
      }
      // Before the first tick: what a valve may still be sent comes from the last run.
      const pacing = await deps.pacingStore.load();
      const startedAt = clock.nowMs();
      const unreadable = pacing.state === "unreadable";
      const emptyAt = startedAt + BUCKET * REFILL_MS;
      // A file that cannot be read may have held a free ask: every valve counts as asked now.
      buckets = {
        stamps: pacing.stamps,
        fallback: unreadable ? emptyAt : 0,
        freeAsks: pacing.freeAsks,
        ...(unreadable ? { freeAskFallback: startedAt } : {}),
      };
      pacingSaver.seed(
        unreadable ? undefined : { stamps: pacing.stamps, freeAsks: pacing.freeAsks },
      );
      pacingUnreadableUntil = unreadable ? emptyAt : undefined;
      if (unreadable) log.error("the saved write budget cannot be read; every valve starts empty");
      // R10: while the room states cannot be read, no mode or setpoint is written.
      const state = await deps.thermostatStore.load();
      thermostats = state.state === "ok" ? state.thermostats : undefined;
      unsaved = state.ahead && thermostats !== undefined;
      if (!state.ahead) await clearAhead();
      else if (thermostats !== undefined) {
        // K1b: what the valves show may be Heatmaster's own doing, which the file does not hold.
        thermostats = takenOver(thermostats);
        log.warn("the saved room states are older than what was sent; every valve is taken over");
      }
      if (thermostats === undefined) {
        log.error("the saved room states cannot be read; no mode or setpoint is written", {
          reason: state.reason,
        });
      }
      // The next state save writes the file without what was dropped.
      const ofHouse = state.dropped.filter((path) => path === "house.calendar");
      const ofNotices = state.dropped.filter((path) => path !== "house.calendar");
      if (ofHouse.length > 0) log.warn("state.json calendar dropped", { paths: ofHouse });
      if (ofNotices.length > 0) log.warn("state.json notices dropped", { paths: ofNotices });
      started = true;
      stopping = false;
      // The first tick below sees every event that arrives before it begins: none needs a debounce.
      tickQueued = true;
      try {
        // Nothing waits for Home Assistant or for a replay. After a restart a valve is left alone
        // until its first message; the tick asks it to report. The feed gap this leaves: with
        // sensors through Home Assistant, a room is fresh as soon as the link is up and the
        // sensor's newest report is under the 120-min staleness, so the gap is 30 min since the
        // last heartbeat push plus the downtime plus the time until the valve answers.
        ha?.start(onHaEvent);
        for (const key of keys) {
          await transports[key]?.start((event) => {
            onTransportEvent(key, event);
          });
        }
        refollow();
        await withLock(async () => {
          tickQueued = false;
          await runTick();
        });
      } catch (error) {
        tickQueued = false;
        throw error;
      }
      if (!isStopping()) {
        cancelInterval = clock.every(TICK_INTERVAL_MS, () => {
          queueTick();
        });
      }
    },

    async stop() {
      if (!started || stopping) return;
      stopping = true;
      cancelTimers();
      await withLock(async () => {
        if (!unsaved || thermostats === undefined) return;
        await execute([{ kind: "saveThermostats", state: thermostats }], false);
      });
      cancelTimers();
      queue.length = 0;
      acceptedLive = false;
      await ha?.stop();
      for (const key of keys) await transports[key]?.stop();
      started = false;
    },

    snapshot: makeSnapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    apply(raw, options) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const result = await plan(raw, options, false);
        const outcome = await executeAsked(result.effects, options.overwriteUnreadable);
        refollow();
        await runTick();
        if (outcome.stores.config === true) mirrorApplied();
        raise(outcome);
        return result;
      });
    },

    preview(raw, options) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        return plan(raw, options, true);
      });
    },

    exportConfig() {
      requireStarted();
      if (configState === "unreadable" || (configState === "ok" && stored === undefined)) {
        throw new HeatmasterError("config_unreadable");
      }
      if (stored === undefined) return { revision: 0, config: configToRaw(EMPTY_CONFIG) };
      return { revision: stored.revision, config: configToRaw(stored.config) };
    },

    resync(roomId) {
      // Thrown inside the executor, a failure becomes the rejection.
      return new Promise<void>((resolve) => {
        requireStarted();
        let valveIds: string[];
        if (roomId === undefined) {
          valveIds = [...currentMemberships().keys()];
        } else {
          const rooms: readonly Room[] = roomsOf(configState, stored, houseInput()) ?? [];
          const room = rooms.find((r) => r.id === roomId);
          if (room === undefined) throw new HeatmasterError("room_unknown", { roomId });
          valveIds = room.valves.map((v) => v.valveId);
        }
        applyCore({ kind: "resync_requested", valveIds: new Set(valveIds) }, clock.nowMs());
        requestTick();
        resolve();
      });
    },

    async refreshValve(valveId) {
      requireStarted();
      try {
        await directAsk(valveId);
      } catch (error) {
        if (codeOf(error) === "ask_limited") {
          log.warn("a direct ask was refused by its limit", { valveId });
        }
        throw error;
      }
    },

    restoreValve(valveId) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = coreRestoreValve(buildWorld(clock.nowMs()), valveId);
        await carryOut(effects, false);
      });
    },

    forgetValve(valveId) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = coreForgetValve(buildWorld(clock.nowMs()), valveId);
        await carryOut(effects, false);
      });
    },

    importOriginals(acceptEmpty) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        ledger = await deps.ledgerStore.importCopy(acceptEmpty);
        copyRecords = await deps.ledgerStore.copyRecords();
        refollow();
        await runTick();
      });
    },

    acceptOriginals(valveId) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = acceptUnknownOriginals(buildWorld(clock.nowMs()), valveId);
        await carryOut(effects, false);
      });
    },

    setHold(on) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        if (configState === "unreadable" || (configState === "ok" && stored === undefined)) {
          throw new HeatmasterError("config_unreadable");
        }
        if (stored === undefined) {
          if (on) return;
          throw new HeatmasterError("config_missing");
        }
        const next = withHold(stored, on);
        if (next === stored) {
          if (forcedHold) {
            forcedHold = false;
            await runTick();
          }
          return;
        }
        const outcome = await executeAsked([{ kind: "saveConfig", stored: next }], false);
        if (outcome.error === undefined) forcedHold = false;
        else if (on) forcedHold = true;
        await runTick();
        raise(outcome);
      });
    },

    setHeatNetworkArmed(networkId, armed) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        if (configState === "unreadable" || (configState === "ok" && stored === undefined)) {
          throw new HeatmasterError("config_unreadable");
        }
        if (stored === undefined) throw new HeatmasterError("config_missing");
        const next = withHeatNetworkArmed(stored, networkId, armed);
        if (next === stored) {
          // Arming a network the file holds armed ends its forced disarm: the user chose it.
          if (armed && forcedDisarm.delete(networkId)) await runTick();
          return;
        }
        const outcome = await executeAsked([{ kind: "saveConfig", stored: next }], false);
        if (outcome.error !== undefined && !armed) forcedDisarm.add(networkId);
        await runTick();
        raise(outcome);
      });
    },

    roomCommand(roomId, command, origin) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = thermostatCommand(buildWorld(clock.nowMs()), roomId, command, origin);
        await carryOut(effects, false);
      });
    },

    seasonCommand(choice) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = coreSeasonCommand(buildWorld(clock.nowMs()), choice);
        await carryOut(effects, false);
      });
    },

    houseModeCommand(choice, until) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = coreHouseModeCommand(buildWorld(clock.nowMs()), choice, until);
        await carryOut(effects, false);
      });
    },

    vacationCommand(range) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = coreVacationCommand(buildWorld(clock.nowMs()), range);
        await carryOut(effects, false);
      });
    },

    ignoreEventCommand(event) {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        const effects = coreIgnoreEventCommand(buildWorld(clock.nowMs()), event);
        await carryOut(effects, false);
      });
    },

    roomChoice(roomId, choice) {
      return configChoice((current) => withRoomChoice(current, roomId, choice, clock.nowMs()));
    },

    houseChildLock(policy) {
      return configChoice((current) => withHouseChildLock(current, policy, clock.nowMs()));
    },

    entities(filter) {
      const link = requireHaUp();
      const found = link.entities(filter);
      const names = new Map(link.areas().map((area) => [area.areaId, area.name]));
      return found.map(({ entityId, name, areaId, state, deviceClass }) => {
        const areaName = areaId === undefined ? undefined : names.get(areaId);
        return {
          entityId,
          name,
          ...(areaId === undefined ? {} : { areaId }),
          ...(areaName === undefined ? {} : { areaName }),
          ...(state === undefined ? {} : { state }),
          ...(deviceClass === undefined ? {} : { deviceClass }),
        };
      });
    },

    areas() {
      return requireHaUp().areas();
    },

    notifyServices() {
      return [...(requireHaUp().notifyServices() ?? [])].sort();
    },

    async addValve(roomId, valveId) {
      requireStarted();
      const link = requireHaUp();
      const current = makeSnapshot();
      if (!current.rooms.some((room) => room.roomId === roomId)) {
        throw new HeatmasterError("room_unknown", { roomId });
      }
      requireUnassigned(current, valveId);
      await link.assignValveArea(valveId, roomId);
    },

    async addRoom(target, valveId) {
      requireStarted();
      const link = requireHaUp();
      requireUnassigned(makeSnapshot(), valveId);
      if ("areaId" in target) {
        const { areaId } = target;
        if (!link.areas().some((area) => area.areaId === areaId)) {
          throw new HeatmasterError("area_unknown", { areaId });
        }
        await link.assignValveArea(valveId, areaId);
        return;
      }
      const areaId = await link.createArea(target.name);
      try {
        await link.assignValveArea(valveId, areaId);
      } catch (error) {
        if (error instanceof HeatmasterError) {
          throw new HeatmasterError(error.code, { ...error.data, areaId });
        }
        throw error;
      }
    },

    resetThermostats() {
      if (!started || stopping) return Promise.reject(notStarted());
      return withLock(async () => {
        requireStarted();
        if (thermostats !== undefined) throw new HeatmasterError("state_readable");
        await deps.thermostatStore.reset();
        await clearAhead();
        thermostats = EMPTY_THERMOSTAT_STATE;
        storeFailed.state = false;
        await runTick();
      });
    },

    diagnostics,

    /** Also waits for an armed debounce: its tick counts as waiting to run. */
    settled() {
      if (busy === 0 && cancelDebounce === undefined) return Promise.resolve();
      return new Promise<void>((resolve) => idle.push(resolve));
    },
  };
}

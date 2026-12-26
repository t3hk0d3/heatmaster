/**
 * The JSON that crosses the HTTP API. Types only: the server builds these shapes and the web page
 * imports them. A key that is left out means "unknown" or "none"; `null` appears only where stated.
 */

import type { HeatHeldOff, HeatRequestReason } from "./heat-demand.ts";
import type { HeatNetworkSource } from "./heat-network.ts";
import type { HeatOutputReading, HeatOutputReason } from "./heat-output.ts";
import type { UnplacedReason } from "./house.ts";
import type { HouseChoice, HouseReason } from "./house-mode.ts";
import type { PendingReason } from "./join.ts";
import type { Language } from "./model.ts";
import type { ConfigState, HaChangeKind, Membership } from "./ledger.ts";
import type {
  AbsenceMode,
  AfterLimit,
  ChildLockPolicy,
  ChildLockSource,
  ContactRole,
  EndRule,
  ForcedUntil,
  HouseMode,
  ManualChange,
  OutdoorMethod,
  PresetName,
  Presets,
  RoomHouseModes,
  Season,
  SeasonOffAction,
  VacationEnd,
  ValveDetection,
  WindowAction,
  WindowEnd,
  WindowTarget,
} from "./model.ts";
import type { RawSchedule } from "./config/schedules.ts";
import type { RawSeasonsAndModes } from "./config/settings.ts";
import type { Liveness } from "./observation.ts";
import type { HeatingReason } from "./outdoor.ts";
import type { TrackerStatus } from "./presence.ts";
import type { Evidence, LockState, SettingKey, ValveMode } from "./settings.ts";
import type {
  FixAction,
  ProblemKind,
  Severity,
  Subject,
  SyncReason,
  SyncState,
  WindowNote,
} from "./status.ts";
import type { RoomChoice } from "./thermostat.ts";
import type { CalendarRead } from "./vacation-calendar.ts";

/** `message` is English, for logs and `curl`. The web page shows its own text for the `code`. */
export type ApiError = Readonly<{
  code: string;
  message: string;
  data: Readonly<Record<string, unknown>>;
}>;

/** Where a room change came from; `valveId` is left out unless `source` is `valve`. */
export type OriginView = Readonly<{ source: "valve" | "climate" | "api"; valveId?: string }>;

/**
 * A room's state: on its schedule, overridden at `target` (with its `preset`, if it was one) or
 * off. An override or off ends by `rule`, at `endsAt` (epoch milliseconds; left out: never);
 * `since` is when it was made.
 */
export type ThermostatView = Readonly<{
  kind: "schedule" | "override" | "off";
  target?: number;
  preset?: PresetName;
  rule?: EndRule;
  endsAt?: number;
  origin?: OriginView;
  since?: number;
}>;

/**
 * A room's active opening: `since` is epoch milliseconds, `openContacts` are contact refs
 * (`ha:<entity id>`), `holdsValves` says whether its valves are held at the window's action,
 * `notes` what the status adds while they are.
 */
export type WindowView = Readonly<{
  state: "open" | "suspended" | "limit_reached" | "dropped";
  triggers: readonly ("contact" | "temperature")[];
  openContacts: readonly string[];
  since: number;
  holdsValves: boolean;
  notes: readonly WindowNote[];
}>;

/** A room's merged window settings as JSON: durations in milliseconds, `limitMs` null for none. */
export type WindowSettingsView = Readonly<{
  enabled: boolean;
  action: WindowAction;
  target: WindowTarget;
  openDebounceMs: number;
  closeDebounceMs: number;
  contactUnavailableMs: number;
  temperature: Readonly<{
    enabled: boolean;
    dropC: number;
    withinMs: number;
    end: WindowEnd;
    fixedMs: number;
    stillMs: number;
    rejoinMs: number;
  }>;
  limitMs: number | null;
  afterLimit: AfterLimit;
  notify: boolean;
  manualChange: ManualChange;
  valveDetection: ValveDetection;
}>;

/**
 * A room held off by the season (plan 3c): `held` by its season's `off` setting (`season_off`) or
 * by the closed outdoor gate (`warm`), `resumed` while an exempt override heats, `ignored` while a
 * dropped valve change settles or a command waits. `since` is epoch milliseconds; `holdsValves`
 * says whether its valves get the hold's action.
 */
export type SeasonHoldView = Readonly<{
  state: "held" | "resumed" | "ignored";
  reason: "season_off" | "warm";
  season: Season;
  since: number;
  holdsValves: boolean;
}>;

/**
 * A room in a house mode (plan 3d): `held` by the mode, `resumed` while an exempt override heats,
 * `ignored` while a dropped valve change settles or a command waits. `since` is epoch
 * milliseconds; `holdsValves` says whether its valves are held at `celsius` (Away), `celsius` is
 * the room's target in the mode.
 */
export type HouseHoldView = Readonly<{
  state: "held" | "resumed" | "ignored";
  mode: AbsenceMode;
  since: number;
  holdsValves: boolean;
  celsius: number;
}>;

/**
 * The house's mode (plan 3d), since when and why. `forced` says whether a forced mode applies,
 * ending by `forcedRule`; `planned` is the planned vacation range. `occupied`, `tracked` and `home`
 * (the tracker and keep-home refs counted home) are the presence verdict; `emptySince` is when the
 * house last became empty by trackers. Instants are epoch milliseconds.
 *
 * `trackers` are all trackers in the config's order, where each is, and whether it counts as home
 * (`countsHome` left out: it counts for nothing now). `keepHome` are the keep-home entities and whether
 * each is on (left out: not known). `awayEndsAt`: Away goes on until then after somebody arrived;
 * `pausedUntil`: the house is Home until then because somebody came near, left out when the Vacation
 * that this pauses is over before. Both say the start of a range by hand that comes sooner and ends
 * them: `awayEndsAt` with any `vacationEnd`, `pausedUntil` only with `date`. A lost link ends the wait
 * for `awayEndsAt` at once (H6), and can keep the house Home past `pausedUntil`. `warmUntil`: the empty
 * house is Home until then because a planned Vacation ended on its date; also the start of a Vacation
 * that is known to come sooner. The quiet hours can keep it Home for longer. `vacationEnd`: when a range
 * by hand ends.
 *
 * `calendar`: the event of the calendar that plans a Vacation, beside `planned`; `startedAt` is when
 * its Vacation began, left out while it waits for an empty house. `until` is the end of the last event
 * known that goes on from it, as they are one Vacation. The title goes nowhere else (H16).
 * `calendarRead`: whether the calendar set was read, left out when none is set. The event may be from
 * an earlier reading than the last, which counts on while the calendar is `unread` or `unavailable`.
 */
export type HouseView = Readonly<{
  mode: HouseMode;
  since: number;
  reason: HouseReason;
  forced: boolean;
  forcedRule?: ForcedUntil;
  planned?: Readonly<{ from: number; until: number }>;
  occupied: boolean;
  tracked: boolean;
  home: readonly string[];
  emptySince?: number;
  trackers: readonly Readonly<{ ref: string; status: TrackerStatus; countsHome?: boolean }>[];
  keepHome: readonly Readonly<{ ref: string; on?: boolean }>[];
  awayEndsAt?: number;
  pausedUntil?: number;
  warmUntil?: number;
  vacationEnd: VacationEnd;
  calendar?: Readonly<{ title: string; from: number; until: number; startedAt?: number }>;
  calendarRead?: CalendarRead;
}>;

/** A room's merged season-off settings as JSON. */
export type SeasonOffSettingsView = Readonly<{
  action: SeasonOffAction;
  target: WindowTarget;
  manualChange: ManualChange;
}>;

/**
 * The house's season (plan 3c). `forced` says whether a forced season applies, until `forcedUntil`;
 * `nextChange` is the first later date whose season differs. `heatingAllowed`, `reason` and `since`
 * are the house-wide verdict. `gate` is left out while no gate is tracked (the state file is
 * unreadable). `outdoor` is the aggregate over `windowMs` with the count of the samples that count:
 * `source` is the source's ref, left out when none is set; `celsius` left out: no aggregate;
 * `lowest` is the lowest value in the window whatever the `method`, left out with no value;
 * `state` left out: no reading of the source. Instants are epoch milliseconds.
 */
export type SeasonView = Readonly<{
  season: Season;
  forced: boolean;
  forcedUntil?: number;
  nextChange?: Readonly<{ at: number; season: Season }>;
  heatingAllowed: boolean;
  reason: HeatingReason;
  since: number;
  gate?: "open" | "closed";
  outdoor: Readonly<{
    source?: string;
    celsius?: number;
    lowest?: number;
    samples: number;
    method: OutdoorMethod;
    windowMs: number;
    state?: "available" | "unavailable" | "missing" | "unknown";
  }>;
}>;

/**
 * A room's call for heat. `calling` and `reason` are the call; `counted` says whether it counts
 * toward its networks; `heldOff` why a room that would call does not; `undecided` that no valve is
 * live yet and one is not decided; `networks` maps each network it calls to the reason;
 * `implausible` lists the valves whose own reading is implausible (their ids, sorted).
 */
export type HeatRequestView = Readonly<{
  calling: boolean;
  reason?: HeatRequestReason;
  counted: boolean;
  heldOff?: HeatHeldOff;
  undecided: boolean;
  networks: Readonly<Record<string, HeatRequestReason>>;
  implausible: readonly string[];
}>;

/**
 * A heat network. `name` is shown in the configured language for the implicit one. `on`, `since`
 * (epoch milliseconds; 0: never) and `reason` are its decided state before any output's `invert`
 * (D16); each output's own state is `entityState` (left out: not read). `rooms` are the rooms it
 * counts.
 */
export type HeatNetworkView = Readonly<{
  id: string;
  name: string;
  implicit: boolean;
  armed: boolean;
  on: boolean;
  reason: HeatOutputReason;
  since: number;
  stale: boolean;
  rooms: readonly Readonly<{ roomId: string; reason: HeatRequestReason }>[];
  outputs: readonly Readonly<{
    entity: string;
    invert: boolean;
    entityState?: HeatOutputReading["state"];
  }>[];
}>;

/**
 * One of a room's sensors: `ref` is its ref (`ha:<entity id>`), `name` Home Assistant's name of it
 * (else the ref), `weight` its weight in the room's temperature, `celsius` and `seenAt` (epoch
 * milliseconds) what is known of it (left out: unknown). `leftOut` says the room's temperature does
 * not count it: it is stale, out of range or pending, or the room has no status yet.
 */
export type SensorView = Readonly<{
  ref: string;
  name: string;
  weight: number;
  celsius?: number;
  seenAt?: number;
  leftOut: boolean;
}>;

/**
 * One of a room's contacts: `ref` is its ref (`ha:<entity id>`), `name` Home Assistant's name of it
 * (else the ref), `role` what it watches, `open` its state and `battery` its device's battery in
 * percent (each left out: unknown).
 */
export type ContactView = Readonly<{
  ref: string;
  name: string;
  role: ContactRole;
  open?: boolean;
  battery?: number;
}>;

/**
 * A room of the membership the page shows: the live one, or the saved one while rooms are frozen or
 * there is no Home Assistant link. `managed` says whether Heatmaster acts on it; `scheduleId` and
 * `scheduleName` are its schedule, left out when the config has none.
 */
export type RoomView = Readonly<{
  roomId: string;
  name: string;
  managed: boolean;
  scheduleId?: string;
  scheduleName?: string;
  currentTemperature?: number;
  target?: number;
  /** Epoch milliseconds. */
  nextChangeAt?: number;
  nextTarget?: number;
  mode?: ValveMode;
  heating?: boolean;
  sync: SyncState;
  degraded: boolean;
  hasProblem: boolean;
  valveIds: readonly string[];
  /** Left out while the saved room states are unreadable, and while the room's state is unknown. */
  thermostat?: ThermostatView;
  /** The temperatures the room's targets are held in; left out when no valve has a spec. */
  minTemp?: number;
  maxTemp?: number;
  /** The room's end settings for a change that names none. */
  overrideEnd?: EndRule;
  overrideDurationMs?: number;
  /**
   * When an override made now "until the next change" would end, after the room's longest
   * override: the end `POST /api/rooms/:id/override` saves for it, in epoch milliseconds. Left out
   * while the room is not managed or has no week.
   */
  nextChangeEndAt?: number;
  /** The room entry's override limits as configured; left out when it sets none. */
  limits?: Readonly<{ minC: number; maxC: number }>;
  /** The room's longest override in force (its entry's, else the house's); left out for none. */
  overrideMaxMs?: number;
  /** Whether the room follows the house modes; left out while the room is not resolved. */
  houseModes?: RoomHouseModes;
  /** The room's sensors, in the entry's order. */
  sensors: readonly SensorView[];
  /** The room's contacts, in the entry's order; a window's `openContacts` name these refs. */
  contacts: readonly ContactView[];
  /** Left out when the room has no active opening. */
  window?: WindowView;
  /** Left out while the room is not resolved from a readable config. */
  windowSettings?: WindowSettingsView;
  /** Left out when the season does not hold the room. */
  season?: SeasonHoldView;
  /** Left out while the room is not resolved from a readable config. */
  seasonOffSettings?: SeasonOffSettingsView;
  /** Left out when the room has no house mode. */
  house?: HouseHoldView;
  /** The room's merged change-while-away setting; left out while the room is not resolved. */
  houseModeChange?: ManualChange;
  /** The room's effective policy and the level it comes from; left out while it is not resolved. */
  childLock?: ChildLockPolicy;
  childLockSource?: ChildLockSource;
  /** The room entry's own policy; left out when the entry has none. */
  childLockSetting?: ChildLockPolicy;
  /** The room's own presets over the house's; left out while the room is not resolved. */
  presets?: Presets;
  /**
   * The targets that choosing a preset saves: `presets` held to the range of the room's managed
   * valves. Left out while none of them has a known range.
   */
  presetTargets?: Presets;
  /** Left out while no call was judged. */
  heatRequest?: HeatRequestView;
}>;

/**
 * `stranded`: a managed valve that Home Assistant no longer has and whose transport, healthy and
 * with a device list, does not list it (`transportListed`); it may be forgotten.
 */
export type ValveView = Readonly<{
  valveId: string;
  name: string;
  modelId?: string;
  supported: boolean;
  roomId?: string;
  membership?: Membership;
  stranded?: boolean;
  liveness?: Liveness;
  mode?: ValveMode;
  setpoint?: number;
  target?: number;
  sync?: SyncState;
  /** Why the valve is out of sync; left out when it is in sync. */
  syncReason?: SyncReason;
  battery?: number;
  /** The lock the valve shows. */
  childLock?: LockState;
  /** The valve's heat network and where its membership comes from; left out when it has none. */
  heatNetwork?: string;
  heatNetworkSource?: HeatNetworkSource;
  /** The firmware Zigbee2MQTT reports (`software_build_id`). */
  firmware?: string;
  /** When the valve was last heard, in epoch milliseconds. */
  heardAt?: number;
  /**
   * What the valve says it regulates by: `external` (the temperature Heatmaster feeds it) or `own`
   * (its own sensor); left out while it has not reported its sensor source.
   */
  reads?: "external" | "own";
}>;

/**
 * A followed valve that is in no room and not releasing: whether it has reported since the start,
 * and what it showed. `values` is keyed by setting key and holds the `describeValue` forms.
 * `reason` says why Home Assistant puts it in no room, when it does.
 */
export type UnassignedValveView = Readonly<{
  valveId: string;
  name: string;
  observed: boolean;
  liveness: Liveness;
  values: Readonly<Record<string, unknown>>;
  reason?: UnplacedReason;
}>;

export type HaChangeItemView = Readonly<{
  kind: HaChangeKind;
  areaId?: string;
  entityId?: string;
  scheduleId?: string;
  rule?: EndRule;
  setting?: string;
  value?: string;
}>;

/** A config revision made from label edits in Home Assistant; `at` is epoch milliseconds. */
export type HaChangeView = Readonly<{
  revision: number;
  at: number;
  items: readonly HaChangeItemView[];
}>;

export type ProblemView = Readonly<{
  kind: ProblemKind;
  subject: Subject;
  severity: Severity;
  name: string;
  data: Readonly<Record<string, string>>;
  /** `problemId`: stable across restarts, unique within the list. */
  id: string;
  fix: FixAction | null;
}>;

/** A schedule; `document` is it as the config document holds it, with that document's keys. */
export type ScheduleView = Readonly<{ id: string; name: string; document: RawSchedule }>;

/**
 * `house`: `live` while rooms follow Home Assistant, `frozen` while they are frozen on the saved
 * membership (`frozenReason` says why), `unlinked` without a Home Assistant link. `unusedEntries`
 * lists the config's room entries of areas that are no room; `haChanges` is oldest first.
 * `timeZone` is the house's time zone (an IANA name).
 */
export type StateView = Readonly<{
  revision: number;
  configState: ConfigState;
  house: "live" | "frozen" | "unlinked";
  frozenReason?: "not_loaded" | "link_down";
  ledgerReadable: boolean;
  originalsCopyRecords: number;
  held: boolean;
  language: Language;
  timeZone: string;
  links: Readonly<Record<string, boolean>>;
  transportFaults: Readonly<Record<string, string>>;
  rooms: readonly RoomView[];
  unusedEntries: readonly string[];
  valves: readonly ValveView[];
  unassigned: readonly UnassignedValveView[];
  /** The valves that wait to join their room, as the last tick found them. */
  pending: readonly PendingView[];
  problems: readonly ProblemView[];
  haChanges: readonly HaChangeView[];
  /** The config's schedules in config order; empty while the config is unreadable. */
  schedules: readonly ScheduleView[];
  /** The schedule of a room that names none; left out when the config has none. */
  defaultScheduleId?: string;
  /** The house's preset temperatures; left out while the config is unreadable. */
  presets?: Presets;
  /** Left out before the first tick and while the config is unreadable. */
  season?: SeasonView;
  /**
   * The house mode; left out before the first tick and while the config or the state file is
   * unreadable. Not `house`, which is the membership's kind.
   */
  houseMode?: HouseView;
  /**
   * The settings of the seasons and the house modes as the config document holds them, for who may
   * not read the config (H19); left out while the config is unreadable.
   */
  seasonsAndModes?: RawSeasonsAndModes;
  /**
   * Home Assistant's name of each entity and zone that `seasonsAndModes` names, by its ref
   * (`ha:<entity id>`); one it does not know is left out.
   */
  settingNames: Readonly<Record<string, string>>;
  /** The house's child-lock policy; left out while the config is unreadable. */
  childLock?: ChildLockPolicy;
  /** Left out before the first tick and while the config or the state is unreadable. */
  heatNetworks?: readonly HeatNetworkView[];
}>;

/**
 * How a change ends; `durationMs` (milliseconds) belongs to the `timer` rule. `until` is the end
 * itself, an ISO instant (with an offset or `Z`), accepted only with the `timer` rule and without
 * `durationMs` (R6).
 */
export type EndRequest = Readonly<{ rule: EndRule; durationMs?: number; until?: string }>;

/** Body of `POST /api/rooms/:id/override`: exactly one of `target` and `preset`. */
export type OverrideRequest = Readonly<{
  target?: number;
  preset?: PresetName;
  end?: EndRequest;
}>;

/** Body of `POST /api/rooms/:id/off`. */
export type OffRequest = Readonly<{ end?: EndRequest }>;

/**
 * Body of `POST /api/rooms/:id/choice`: a `RoomChoice` as JSON. The child lock's `default` is the
 * entry setting nothing; a `window_limit` without `limitMs` is no limit.
 */
export type RoomChoiceRequest =
  | Exclude<RoomChoice, Readonly<{ kind: "child_lock" | "window_limit" }>>
  | Readonly<{ kind: "window_limit"; limitMs?: number }>
  | Readonly<{ kind: "child_lock"; policy: ChildLockPolicy | "default" }>;

/**
 * Body of `POST /api/house/mode`. `until` is how long the mode lasts: until the next presence change,
 * or until it is cleared. Left out, the same mode sent again keeps what it has, and for another one
 * `settings.house_modes.forced_until` decides. It is refused with the mode `auto`, which forces
 * nothing (H24).
 */
export type HouseModeRequest = Readonly<{ mode: HouseChoice; until?: ForcedUntil }>;

/** Body of `POST /api/house/child-lock`. */
export type HouseChildLockRequest = Readonly<{ policy: ChildLockPolicy }>;

/** One Home Assistant entity for the pickers; `areaId` is its own area, else its device's. */
export type EntityView = Readonly<{
  entityId: string;
  name: string;
  areaId?: string;
  areaName?: string;
  state?: string;
  deviceClass?: string;
}>;

/** `GET /api/ha/entities`: sorted by name. */
export type EntitiesView = Readonly<{ entities: readonly EntityView[] }>;

/** `GET /api/ha/notify-services`: Home Assistant's services of the `notify` domain, sorted. */
export type NotifyServicesView = Readonly<{ services: readonly string[] }>;

/** One Home Assistant area; `ignored` says it carries the label `heatmaster_ignore`. */
export type AreaView = Readonly<{ areaId: string; name: string; ignored: boolean }>;

/** `GET /api/ha/areas`: sorted by name. */
export type AreasView = Readonly<{ areas: readonly AreaView[] }>;

/**
 * Body of `POST /api/rooms`: the unassigned valve and exactly one of `areaId` (an area Home
 * Assistant has) and `name` (of an area to create).
 */
export type AddRoomRequest =
  | Readonly<{ valveId: string; areaId: string; name?: never }>
  | Readonly<{ valveId: string; name: string; areaId?: never }>;

/**
 * Body of `POST /api/house/vacation/event/ignore`: the event shown, by `title` and `from` of
 * `HouseView.calendar`.
 */
export type IgnoreEventRequest = Readonly<{ title: string; from: number }>;

/** Body of `POST /api/rooms/:id/valves`: the unassigned valve. */
export type AddValveRequest = Readonly<{ valveId: string }>;

/** `value` is the `describeValue` form, or `null` when the setting could not be read. */
export type OriginalView = Readonly<{ setting: SettingKey; value: unknown; evidence: Evidence }>;

export type JoiningView = Readonly<{
  valveId: string;
  name: string;
  originals: readonly OriginalView[];
  unreadable: readonly SettingKey[];
}>;

/** A valve that waits to join its room; `unreadable` is filled for `originals_unreadable` only. */
export type PendingView = Readonly<{
  valveId: string;
  name: string;
  roomId: string;
  reason: PendingReason;
  unreadable: readonly SettingKey[];
}>;

/** `from` is left out when the current value is unknown. */
export type WriteView = Readonly<{
  valveId: string;
  name: string;
  settings: readonly Readonly<{ setting: SettingKey; from?: unknown; to: unknown }>[];
}>;

/**
 * `revision` is the revision this change gets (preview) or got (apply); `held` says whether writes
 * are held after this change. `joining` and `pending` are what the next tick joins and keeps
 * waiting once the change is saved.
 */
export type PlanView = Readonly<{
  applied: boolean;
  revision: number;
  held: boolean;
  joining: readonly JoiningView[];
  pending: readonly PendingView[];
  writes: readonly WriteView[];
}>;

/** `yaml` is the same document as YAML text. */
export type ConfigView = Readonly<{
  revision: number;
  config: Readonly<Record<string, unknown>>;
  yaml: string;
}>;

/** Exactly one of `config` and `yaml`. */
export type ApplyRequest = Readonly<{
  config?: Readonly<Record<string, unknown>>;
  yaml?: string;
  expectedRevision?: number;
  overwriteUnreadable?: boolean;
}>;

/**
 * What `GET /api/events` sends: the whole state, on connect and whenever the server has a new one,
 * and a `ping` every 30 seconds, so a panel can tell a dead connection from a quiet house.
 */
export type EventMessage =
  Readonly<{ type: "state"; state: StateView }> | Readonly<{ type: "ping" }>;

/**
 * `GET /api/me`: who is looking. `name` is the Home Assistant user's display name, else the user
 * name; left out when there is none (the password listener). `roleUnchecked` says that Home
 * Assistant could not be asked for the role: `family` then stands for want of an answer. The server
 * refuses what an admin may do all the same.
 */
export type MeView = Readonly<{
  role: "admin" | "family";
  name?: string;
  roleUnchecked?: true;
}>;

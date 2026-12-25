export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** The seven weekdays, Monday first. */
export const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** How a manual change to a room ends: at the next schedule change, after a time, or never. */
export type EndRule = "next_change" | "timer" | "manual";

export const END_RULES: readonly EndRule[] = ["next_change", "timer", "manual"];

/** How long a boost lasts unless the command names an end. */
export const BOOST_DURATION_MS = 30 * 60 * 1000;

/** "Until the next schedule change" looks this far ahead of now, so a point about to fire is skipped. */
export const NEXT_CHANGE_LEAD_MS = 10 * 60 * 1000;

/** How long a `timer` override lasts unless the config says otherwise. */
export const DEFAULT_OVERRIDE_DURATION_MS = 2 * 60 * 60 * 1000;

/**
 * How far ahead an override's `until` may be when its room has no longest override (R5); the
 * longest override itself is at most this long (`override_max_h` 1–168).
 */
export const OVERRIDE_UNTIL_MAX_MS = 7 * 24 * 60 * 60 * 1000;

/** The accepted `overrideDurationMs` range, inclusive: 15 minutes to 24 hours. */
export const OVERRIDE_DURATION_RANGE_MS: readonly [number, number] = [
  15 * 60 * 1000,
  24 * 60 * 60 * 1000,
];

export type PresetName = "comfort" | "eco" | "frost" | "boost";

export const PRESET_NAMES: readonly PresetName[] = ["comfort", "eco", "frost", "boost"];

/** Exactly one of `preset` and `temperature` is set. */
export type SetPoint = Readonly<{
  time: Temporal.PlainTime;
  preset: PresetName | undefined;
  temperature: number | undefined;
}>;

export type Week = Readonly<Record<Weekday, readonly SetPoint[]>>;

export type Season = "winter" | "autumn_spring" | "summer";

/** The seasons, in the order of the year's heating: winter first. */
export const SEASONS: readonly Season[] = ["winter", "autumn_spring", "summer"];

/** A date of the year (no year; never 29 February) on which a season starts. */
export type SeasonStart = Readonly<{ from: Temporal.PlainMonthDay; season: Season }>;

export const DEFAULT_SEASON_STARTS: readonly SeasonStart[] = [
  { from: Temporal.PlainMonthDay.from({ month: 12, day: 1 }), season: "winter" },
  { from: Temporal.PlainMonthDay.from({ month: 3, day: 1 }), season: "autumn_spring" },
  { from: Temporal.PlainMonthDay.from({ month: 6, day: 1 }), season: "summer" },
  { from: Temporal.PlainMonthDay.from({ month: 9, day: 1 }), season: "autumn_spring" },
];

/** What a schedule does in a season: its default week, heating off, or a week of its own. */
export type SeasonSetting =
  | Readonly<{ kind: "default" }>
  | Readonly<{ kind: "off" }>
  | Readonly<{ kind: "week"; week: Week }>;

export type HouseMode = "home" | "away" | "vacation";

/** The house modes, Home first. */
export const HOUSE_MODES: readonly HouseMode[] = ["home", "away", "vacation"];

/** The modes in which the house is absent. */
export type AbsenceMode = "away" | "vacation";

/** The absence modes, Away first. */
export const ABSENCE_MODES: readonly AbsenceMode[] = ["away", "vacation"];

/** What a schedule does in an absence mode: the house target, nothing, or a target of its own. */
export type HouseModeSetting =
  | Readonly<{ kind: "follow" }>
  | Readonly<{ kind: "ignore" }>
  | Readonly<{ kind: "target"; target: WindowTarget }>;

/**
 * `seasons` is sparse: a missing season follows the default (summer off, the others default).
 * `houseModes` is sparse too: a missing mode is `follow`.
 */
export type Schedule = Readonly<{
  id: string;
  name: string;
  defaultWeek: Week;
  seasons: Readonly<Partial<Record<Season, SeasonSetting>>>;
  houseModes: Readonly<Partial<Record<AbsenceMode, HouseModeSetting>>>;
  /** Undefined: the house value. */
  childLock: ChildLockPolicy | undefined;
}>;

export type Presets = Readonly<{ comfort: number; eco: number; frost: number; boost: number }>;

/** A room's sparse overrides of the house presets. */
export type RoomPresets = Readonly<{
  comfort: number | undefined;
  eco: number | undefined;
  frost: number | undefined;
  boost: number | undefined;
}>;

/** `ref` is `ha:<entity id>`: room sensors are read through Home Assistant only. */
export type SensorRef = Readonly<{ ref: string; weight: number }>;

/** What a contact watches: a window, or an inner door (listed, but it never counts as a window). */
export type ContactRole = "window" | "inner_door";

export const CONTACT_ROLES: readonly ContactRole[] = ["window", "inner_door"];

/** `ref` is `ha:<binary_sensor entity id>`: `on` is open, `off` is closed. */
export type ContactRef = Readonly<{ ref: string; role: ContactRole }>;

/** A transport-qualified id, `z2m:<IEEE address>`. */
export type ValveRef = Readonly<{ valveId: string }>;

export type WindowAction = "frost_heat" | "off";
export type OutdoorMethod = "average" | "min";
export type OutdoorFallback = "on" | "off" | "keep";
export type SeasonOffAction = "frost_heat" | "off";
export type WindowEnd = "fixed" | "stopped_falling";
/** A language of entity names, notices and the status page. */
export type Language = "en" | "ru";
export const LANGUAGES: readonly Language[] = ["en", "ru"];

export type AfterLimit = "heat" | "stay";
export type ManualChange = "resume_heating" | "ignore";
export type ValveDetection = "off_when_watched" | "always_off" | "leave";

export const WINDOW_ACTIONS: readonly WindowAction[] = ["frost_heat", "off"];
export const OUTDOOR_METHODS: readonly OutdoorMethod[] = ["average", "min"];
export const OUTDOOR_FALLBACKS: readonly OutdoorFallback[] = ["on", "off", "keep"];
export const SEASON_OFF_ACTIONS: readonly SeasonOffAction[] = ["frost_heat", "off"];
export const WINDOW_ENDS: readonly WindowEnd[] = ["fixed", "stopped_falling"];
export const AFTER_LIMITS: readonly AfterLimit[] = ["heat", "stay"];
export const MANUAL_CHANGES: readonly ManualChange[] = ["resume_heating", "ignore"];
export const VALVE_DETECTIONS: readonly ValveDetection[] = [
  "off_when_watched",
  "always_off",
  "leave",
];

/** The window limits the Home Assistant select offers, in milliseconds; "none" is the sixth option. */
export const WINDOW_LIMIT_CHOICES_MS: readonly number[] = [
  30 * 60 * 1000,
  60 * 60 * 1000,
  2 * 60 * 60 * 1000,
  4 * 60 * 60 * 1000,
  8 * 60 * 60 * 1000,
];

/** What an open window holds the room's valves at: a preset's temperature or a number of degrees. */
export type WindowTarget =
  Readonly<{ kind: "preset"; preset: PresetName }> | Readonly<{ kind: "celsius"; celsius: number }>;

/** The fast-fall detection; durations are milliseconds. */
export type TemperatureDetection = Readonly<{
  enabled: boolean;
  dropC: number;
  withinMs: number;
  end: WindowEnd;
  fixedMs: number;
  stillMs: number;
  rejoinMs: number;
}>;

/** Everything about open-window mode; `limitMs` undefined means no limit. */
export type WindowSettings = Readonly<{
  enabled: boolean;
  action: WindowAction;
  target: WindowTarget;
  openDebounceMs: number;
  closeDebounceMs: number;
  contactUnavailableMs: number;
  temperature: TemperatureDetection;
  limitMs: number | undefined;
  afterLimit: AfterLimit;
  notify: boolean;
  manualChange: ManualChange;
  valveDetection: ValveDetection;
}>;

export type TemperaturePatch = Readonly<{
  [K in keyof TemperatureDetection]: TemperatureDetection[K] | undefined;
}>;

/** A room's sparse overrides of the house window settings; `limitMs` `"none"` means no limit. */
export type WindowPatch = Readonly<{
  enabled: boolean | undefined;
  action: WindowAction | undefined;
  target: WindowTarget | undefined;
  openDebounceMs: number | undefined;
  closeDebounceMs: number | undefined;
  contactUnavailableMs: number | undefined;
  temperature: TemperaturePatch;
  limitMs: number | "none" | undefined;
  afterLimit: AfterLimit | undefined;
  notify: boolean | undefined;
  manualChange: ManualChange | undefined;
  valveDetection: ValveDetection | undefined;
}>;

/** The outdoor gate's rule; `source` is the ref `ha:<entity id>`, undefined when none is set. */
export type OutdoorSettings = Readonly<{
  source: string | undefined;
  thresholdC: number;
  hysteresisC: number;
  windowMs: number;
  method: OutdoorMethod;
  fallback: OutdoorFallback;
}>;

/** The date ranges of the seasons and the outdoor gate. */
export type SeasonSettings = Readonly<{
  starts: readonly SeasonStart[];
  outdoor: OutdoorSettings;
}>;

/** How a room is held while its season is off: what is written and what a person's change does. */
export type SeasonOffSettings = Readonly<{
  action: SeasonOffAction;
  target: WindowTarget;
  manualChange: ManualChange;
}>;

/** A room's sparse overrides of the house season-off settings. */
export type SeasonOffPatch = Readonly<{
  [K in keyof SeasonOffSettings]: SeasonOffSettings[K] | undefined;
}>;

/** When a room's valves are child-locked: never touched, always, or while the house is away. */
export type ChildLockPolicy = "off" | "always" | "when_away";

export const CHILD_LOCK_POLICIES: readonly ChildLockPolicy[] = ["off", "always", "when_away"];

/** The level a room's effective child-lock policy comes from. */
export type ChildLockSource = "room" | "schedule" | "house";

/** The quiet hours of Away: from `from` to `to` in the house zone; `from > to` wraps midnight. */
export type QuietHours = Readonly<{ from: Temporal.PlainTime; to: Temporal.PlainTime }>;

/** What a tracker that has not reported for `PRESENCE_HOLD_MS` counts as; `ignore`: left out at once. */
export type Unreporting = "ignore" | "home" | "away";

export const UNREPORTINGS: readonly Unreporting[] = ["ignore", "home", "away"];

/**
 * Who counts as home: `ha:<entity id>` refs, in the document's order. A tracker in a near zone is
 * not home; coming into one from farther away is an entry (H1).
 */
export type PresenceSettings = Readonly<{
  trackers: readonly string[];
  homeZones: readonly string[];
  nearZones: readonly string[];
  keepHome: readonly string[];
  unreporting: Unreporting;
}>;

/** `endDelayMs`: how long Away goes on after an arrival (H6); 0: it ends at once. */
export type AwaySettings = Readonly<{
  delayMs: number;
  quietHours: QuietHours | undefined;
  target: WindowTarget;
  notify: boolean;
  endDelayMs: number;
}>;

/**
 * When a planned vacation ends (H7): at its end date, when somebody arrives (also after the end
 * date), or at the first of the two.
 */
export type VacationEnd = "date" | "arrival" | "either";

export const VACATION_ENDS: readonly VacationEnd[] = ["date", "arrival", "either"];

/**
 * `afterAwayMs` undefined: Away never turns into Vacation by itself. `calendar` is the Home Assistant
 * calendar whose events plan a Vacation, `ha:calendar.<id>`, undefined for none; `calendarMatch` the
 * text that the title of such an event contains, ignoring case.
 */
export type VacationSettings = Readonly<{
  afterAwayMs: number | undefined;
  target: WindowTarget;
  end: VacationEnd;
  calendar: string | undefined;
  calendarMatch: string;
}>;

/** How long a forced house mode lasts: until presence changes, or until it is cleared. */
export type ForcedUntil = "change" | "cleared";

export const FORCED_UNTILS: readonly ForcedUntil[] = ["change", "cleared"];

export type HouseModeSettings = Readonly<{
  presence: PresenceSettings;
  away: AwaySettings;
  vacation: VacationSettings;
  forcedUntil: ForcedUntil;
}>;

/** Whether a room's call for heat counts toward its networks, or is only shown. */
export type HeatRequestMode = "count" | "ignore";

export const HEAT_REQUEST_MODES: readonly HeatRequestMode[] = ["count", "ignore"];

/** Whether a room follows the house modes (Away, Vacation) or stays on its week. */
export type RoomHouseModes = "follow" | "ignore";

export const ROOM_HOUSE_MODES: readonly RoomHouseModes[] = ["follow", "ignore"];

/** When a room calls for heat: how far below target it is, and how long a valve must run. */
export type HeatDemandSettings = Readonly<{
  /** Degrees below the target at which a room calls for heat. */
  thresholdC: number;
  /** Milliseconds a valve must keep showing "heating" before it counts as running. */
  runningDebounceMs: number;
}>;

/** What a heat network waits for before it switches its outputs; durations are milliseconds. */
export type HeatTiming = Readonly<{
  minRooms: number;
  onDelayMs: number;
  minOnMs: number;
  minOffMs: number;
  maxOnMs: number;
}>;

/** A network's sparse overrides of the house heat-output timing. */
export type HeatTimingPatch = Readonly<{
  [K in keyof HeatTiming]: HeatTiming[K] | undefined;
}>;

/** The house heat-output defaults: the timing every network starts from, and when inputs go stale. */
export type HeatOutputDefaults = HeatTiming & Readonly<{ staleAfterMs: number }>;

/** `entity` is `ha:<switch or input_boolean entity id>`; `invert` flips the wanted state. */
export type HeatOutputRef = Readonly<{ entity: string; invert: boolean }>;

/** A set of rooms and valves that share one heat demand and the outputs that carry it. */
export type HeatNetwork = Readonly<{
  id: string;
  name: string;
  outputs: readonly HeatOutputRef[];
  armed: boolean;
  timing: HeatTimingPatch;
}>;

/** A config entry for one valve (`Config.valves` is keyed by valve id); kept while the valve is away. */
export type ValveEntry = Readonly<{
  /** Undefined: the room's entry, else the house default. */
  heatNetwork: string | undefined;
}>;

/**
 * The temperatures a room's overrides are held in, in °C, inclusive (`minC <= maxC`). The valves'
 * range narrows them (`overrideLimits`); presets are not held to them.
 */
export type OverrideLimits = Readonly<{ minC: number; maxC: number }>;

/**
 * A config entry for one Home Assistant area (`Config.rooms` is keyed by area id). `scheduleId`
 * undefined: the room follows the default schedule.
 */
export type RoomEntry = Readonly<{
  scheduleId: string | undefined;
  sensors: readonly SensorRef[];
  presets: RoomPresets;
  /** Undefined: the house value. */
  overrideEnd: EndRule | undefined;
  /** Milliseconds; undefined: the house value. */
  overrideDurationMs: number | undefined;
  contacts: readonly ContactRef[];
  window: WindowPatch;
  seasonOff: SeasonOffPatch;
  /** Undefined: the house value. */
  houseModeChange: ManualChange | undefined;
  /** Undefined: the schedule's, else the house's. */
  childLock: ChildLockPolicy | undefined;
  /** A configured network id; undefined: the house default. */
  heatNetwork: string | undefined;
  /** `count` unless the entry says otherwise. */
  heatRequest: HeatRequestMode;
  /** Undefined: the overrides are held to the valves' range only. */
  limits: OverrideLimits | undefined;
  /** The longest override, in milliseconds; undefined: the house value. */
  overrideMaxMs: number | undefined;
  /** Undefined: `follow`. */
  houseModes: RoomHouseModes | undefined;
}>;

/**
 * A resolved room: a Home Assistant area that holds a supported valve, with what its config entry
 * (or the default schedule) says. `id` is the area id, `name` the area's name.
 */
export type Room = Readonly<{
  id: string;
  name: string;
  scheduleId: string;
  valves: readonly ValveRef[];
  sensors: readonly SensorRef[];
  presets: RoomPresets;
  /** The entry's rule, else the house's. */
  overrideEnd: EndRule;
  /** Milliseconds: the entry's, else the house's. */
  overrideDurationMs: number;
  contacts: readonly ContactRef[];
  /** The entry's values over the house's. */
  window: WindowSettings;
  /** The entry's values over the house's. */
  seasonOff: SeasonOffSettings;
  /** The entry's value, else the house's. */
  houseModeChange: ManualChange;
  /** The first policy set among the entry, the schedule and the house. */
  childLock: ChildLockPolicy;
  /** The level `childLock` comes from. */
  childLockSource: ChildLockSource;
  /** The entry's network id; undefined when the entry names none. */
  heatNetwork: string | undefined;
  /** The entry's mode, else `count`. */
  heatRequest: HeatRequestMode;
  /** The entry's override limits; undefined when the entry sets none. */
  limits: OverrideLimits | undefined;
  /**
   * The longest override, in milliseconds, measured from its start: the entry's, else the
   * house's; undefined: none (R5).
   */
  overrideMaxMs: number | undefined;
  /** `ignore`: the room keeps its week in Away and Vacation; `follow` unless the entry says. */
  houseModes: RoomHouseModes;
}>;

/**
 * `enabled` false sends no notice. `delayMs`: how long a problem must last before it is shown.
 * `push`: the `notify.<name>` services a critical problem is also sent to.
 */
export type NotificationSettings = Readonly<{
  enabled: boolean;
  delayMs: number;
  push: readonly string[];
}>;

export type Settings = Readonly<{
  /** Milliseconds. */
  externalWriteIntervalMs: number;
  /** Milliseconds. */
  sensorStaleAfterMs: number;
  /** While true nothing is written to any valve; valves are still asked to report. */
  holdWrites: boolean;
  /** The house's IANA time zone name; `undefined` leaves the choice to the server. */
  timezone: string | undefined;
  /** The language of entity names. */
  language: Language;
  /** How a manual change ends in a room whose entry does not say. */
  overrideEnd: EndRule;
  /** Milliseconds; how long a `timer` override lasts in a room whose entry does not say. */
  overrideDurationMs: number;
  /** Milliseconds; the longest override in a room whose entry does not say; undefined: none. */
  overrideMaxMs: number | undefined;
  /** The house's window settings; a room entry may override each. */
  window: WindowSettings;
  /** The house's season dates and outdoor gate. */
  seasons: SeasonSettings;
  /** The house's season-off settings; a room entry may override each. */
  seasonOff: SeasonOffSettings;
  /** The house's presence, Away and Vacation settings. */
  houseModes: HouseModeSettings;
  /** What a person's change does in an absence mode, in a room whose entry does not say. */
  houseModeChange: ManualChange;
  /** The house's child-lock policy; a schedule or a room entry may override it. */
  childLock: ChildLockPolicy;
  /** When a room calls for heat. */
  heatDemand: HeatDemandSettings;
  /** The temperature below which a planned room calls for heat whatever its target. */
  frostFloorC: number;
  /** The network a valve with no entry of its own belongs to; undefined: none. */
  heatNetwork: string | undefined;
  /** The timing every heat network starts from, and when its inputs go stale. */
  heatOutput: HeatOutputDefaults;
  /** Which problems reach Home Assistant's notifications and phones, and how late. */
  notifications: NotificationSettings;
}>;

/** `rooms` holds the entries, keyed by area id; entries for areas that are no room are kept. */
export type Config = Readonly<{
  settings: Settings;
  presets: Presets;
  schedules: readonly Schedule[];
  defaultScheduleId: string | undefined;
  rooms: ReadonlyMap<string, RoomEntry>;
  /** The configured networks, in order; none means the implicit `house` network. */
  heatNetworks: readonly HeatNetwork[];
  /** `valves` holds the entries, keyed by valve id; entries for absent valves are kept. */
  valves: ReadonlyMap<string, ValveEntry>;
}>;

export type ConfigIssue = Readonly<{ path: string; code: string; message: string }>;

export class ConfigError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    const first = issues[0];
    const head =
      first === undefined ? "invalid config" : `${first.path || "(document)"}: ${first.message}`;
    super(issues.length > 1 ? `${head} (and ${String(issues.length - 1)} more)` : head);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export const DEFAULT_PRESETS: Presets = { comfort: 20, eco: 17, frost: 7, boost: 23 };

export const DEFAULT_WINDOW_SETTINGS: WindowSettings = {
  enabled: true,
  action: "frost_heat",
  target: { kind: "preset", preset: "frost" },
  openDebounceMs: 30 * 1000,
  closeDebounceMs: 60 * 1000,
  contactUnavailableMs: 30 * 60 * 1000,
  temperature: {
    enabled: true,
    dropC: 0.4,
    withinMs: 20 * 60 * 1000,
    end: "fixed",
    fixedMs: 30 * 60 * 1000,
    stillMs: 20 * 60 * 1000,
    rejoinMs: 60 * 60 * 1000,
  },
  limitMs: 2 * 60 * 60 * 1000,
  afterLimit: "heat",
  notify: true,
  manualChange: "resume_heating",
  valveDetection: "off_when_watched",
};

export const DEFAULT_SEASON_SETTINGS: SeasonSettings = {
  starts: DEFAULT_SEASON_STARTS,
  outdoor: {
    source: undefined,
    thresholdC: 10,
    hysteresisC: 2,
    windowMs: 24 * 60 * 60 * 1000,
    method: "average",
    fallback: "on",
  },
};

export const DEFAULT_SEASON_OFF: SeasonOffSettings = {
  action: "frost_heat",
  target: { kind: "preset", preset: "frost" },
  manualChange: "resume_heating",
};

export const DEFAULT_HOUSE_MODES: HouseModeSettings = {
  presence: {
    trackers: [],
    homeZones: ["ha:zone.home"],
    nearZones: [],
    keepHome: [],
    unreporting: "ignore",
  },
  away: {
    delayMs: 30 * 60 * 1000,
    quietHours: undefined,
    target: { kind: "preset", preset: "eco" },
    notify: false,
    endDelayMs: 0,
  },
  vacation: {
    afterAwayMs: 24 * 60 * 60 * 1000,
    target: { kind: "preset", preset: "frost" },
    end: "either",
    calendar: undefined,
    calendarMatch: "Vacation",
  },
  forcedUntil: "change",
};

export const DEFAULT_HEAT_DEMAND: HeatDemandSettings = {
  thresholdC: 0.3,
  runningDebounceMs: 2 * 60 * 1000,
};

export const DEFAULT_FROST_FLOOR_C = 5;

export const DEFAULT_HEAT_OUTPUT: HeatOutputDefaults = {
  minRooms: 1,
  onDelayMs: 30 * 1000,
  minOnMs: 5 * 60 * 1000,
  minOffMs: 5 * 60 * 1000,
  maxOnMs: 6 * 60 * 60 * 1000,
  staleAfterMs: 120 * 60 * 1000,
};

/** The id of the implicit network that shows demand while no network is configured. */
export const IMPLICIT_HEAT_NETWORK = "house";

/** How many networks, outputs per network and valve entries a config may hold. */
export const MAX_HEAT_NETWORKS = 8;
export const MAX_HEAT_OUTPUTS = 4;
export const MAX_VALVE_ENTRIES = 256;

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  enabled: true,
  delayMs: 5 * 60 * 1000,
  push: [],
};

export const DEFAULT_SETTINGS: Settings = {
  externalWriteIntervalMs: 5 * 60 * 1000,
  sensorStaleAfterMs: 120 * 60 * 1000,
  holdWrites: true,
  timezone: undefined,
  language: "en",
  overrideEnd: "next_change",
  overrideDurationMs: DEFAULT_OVERRIDE_DURATION_MS,
  overrideMaxMs: undefined,
  window: DEFAULT_WINDOW_SETTINGS,
  seasons: DEFAULT_SEASON_SETTINGS,
  seasonOff: DEFAULT_SEASON_OFF,
  houseModes: DEFAULT_HOUSE_MODES,
  houseModeChange: "resume_heating",
  childLock: "off",
  heatDemand: DEFAULT_HEAT_DEMAND,
  frostFloorC: DEFAULT_FROST_FLOOR_C,
  heatNetwork: undefined,
  heatOutput: DEFAULT_HEAT_OUTPUT,
  notifications: DEFAULT_NOTIFICATIONS,
};

/** Defaults (writes held), no schedule, no default schedule, no entry. */
export const EMPTY_CONFIG: Config = {
  settings: DEFAULT_SETTINGS,
  presets: DEFAULT_PRESETS,
  schedules: [],
  defaultScheduleId: undefined,
  rooms: new Map(),
  heatNetworks: [],
  valves: new Map(),
};

/** The id that identifies a sensor everywhere: its ref. */
export function sensorId(sensor: SensorRef): string {
  return sensor.ref;
}

/** The id that identifies a contact everywhere: its ref. */
export function contactId(contact: ContactRef): string {
  return contact.ref;
}

/** The contacts that watch a window, in the room's order. */
export function windowContacts(contacts: readonly ContactRef[]): readonly ContactRef[] {
  return contacts.filter((contact) => contact.role === "window");
}

/** The temperature an open window holds the room at: the preset's (the room's own, else the house's) or the number. */
export function windowTargetCelsius(config: Config, room: Room): number {
  const { target } = room.window;
  return target.kind === "celsius" ? target.celsius : effectivePresets(config, room)[target.preset];
}

/** The temperature a season hold writes in `frost_heat`: the preset's (the room's own, else the house's) or the number. */
export function seasonOffCelsius(config: Config, room: Room): number {
  const { target } = room.seasonOff;
  return target.kind === "celsius" ? target.celsius : effectivePresets(config, room)[target.preset];
}

/** The schedule's setting for an absence mode; a missing one is `follow`. */
export function houseModeSetting(schedule: Schedule, mode: AbsenceMode): HouseModeSetting {
  return schedule.houseModes[mode] ?? { kind: "follow" };
}

/**
 * The temperature an absence mode holds the room at: `follow` takes the house's target for the
 * mode, a target setting its own; both resolve through the room's presets. Undefined for `ignore`.
 */
export function absenceCelsius(
  config: Config,
  room: Room,
  setting: HouseModeSetting,
  mode: AbsenceMode,
): number | undefined {
  if (setting.kind === "ignore") return undefined;
  const target =
    setting.kind === "target" ? setting.target : config.settings.houseModes[mode].target;
  return target.kind === "celsius" ? target.celsius : effectivePresets(config, room)[target.preset];
}

/** The room's own presets over the house presets. */
export function effectivePresets(config: Config, room: Room): Presets {
  return {
    comfort: room.presets.comfort ?? config.presets.comfort,
    eco: room.presets.eco ?? config.presets.eco,
    frost: room.presets.frost ?? config.presets.frost,
    boost: room.presets.boost ?? config.presets.boost,
  };
}

import fc from "fast-check";
import {
  EMPTY_CONFIG,
  EMPTY_LEDGER,
  EMPTY_MEMORY,
  EMPTY_READINGS,
  EMPTY_THERMOSTAT_STATE,
  FRESH_STORED,
  HOUSE_MODES,
  HOUSE_REASONS,
  INITIAL_HOUSE_STATE,
  CONTACT_ROLES,
  PRESET_NAMES,
  SENT_KEPT,
  TRVZB_THERMOSTAT,
  TRV_ZBT_THERMOSTAT,
  WEEKDAYS,
  activeForce,
  applyEvent,
  fitted,
  memberships,
  roomVacation,
  roomWeek,
  roomsOf,
  tick,
  weekKey,
  withRecord,
} from "../src/index.ts";
import {
  DEFAULT_SEASON_OFF,
  DEFAULT_SEASON_SETTINGS,
  DEFAULT_SETTINGS,
  DEFAULT_WINDOW_SETTINGS,
  LANGUAGES,
  UNREPORTINGS,
  VACATION_ENDS,
} from "../src/model.ts";
import type { Language } from "../src/model.ts";
import type {
  PresenceInput,
  PresenceMemo,
  PresenceVerdict,
  TrackerReading,
} from "../src/presence.ts";
import type {
  CalendarEvent,
  CalendarMemo,
  CalendarReading,
  Config,
  ContactRef,
  ContactRole,
  Decoded,
  DeviceState,
  DeviceView,
  EndRule,
  Event,
  ForcedUntil,
  HouseModeSetting,
  HouseState,
  HeatNetwork,
  HeatOutputDefaults,
  NotificationSettings,
  OverrideLimits,
  HouseModeSettings,
  QuietHours,
  AreaMembership,
  Group,
  GroupSpec,
  HaSnapshot,
  HouseInput,
  Inbox,
  ManualChange,
  ChildLockPolicy,
  Origin,
  OutdoorFallback,
  OutdoorMethod,
  OutdoorReading,
  OutdoorSettings,
  PresetName,
  RawConfig,
  Readings,
  ResolvedDay,
  Room,
  RoomEntry,
  ValveEntry,
  SavedWeek,
  Schedule,
  Season,
  SeasonHold,
  SeasonOffAction,
  SeasonOffPatch,
  SeasonOffSettings,
  SeasonSetting,
  SeasonSettings,
  SeasonStart,
  SeasonState,
  SensorRef,
  SetPoint,
  SettingValues,
  SentWrite,
  Thermostat,
  ThermostatState,
  ThermostatWanted,
  ValveExpectation,
  ValveRecord,
  ValveSpec,
  Week,
  WindowOpening,
  WindowPatch,
  WindowSettings,
  World,
} from "../src/index.ts";

/**
 * A complete valid document: two schedules (`default`, the default schedule, and `night`), and two
 * entries with sensors: `living_room` on the default with a comfort preset, `office` on `night`.
 */
export function validRaw(): RawConfig {
  return {
    settings: {
      external_write_interval_min: 10,
      sensor_stale_min: 30,
      hold_writes: false,
      timezone: "Europe/Amsterdam",
      language: "ru",
    },
    presets: { comfort: 21, eco: 18, frost: 8, boost: 24 },
    schedules: [
      {
        id: "default",
        name: "Default week",
        week: [
          {
            days: "weekdays",
            temperature: { "00:00": "eco", "06:30": "comfort", "22:00": 18 },
          },
          { days: "weekend", temperature: { "00:00": "eco" } },
        ],
      },
      {
        id: "night",
        name: "Night",
        week: [{ days: "all", temperature: { "00:00": "eco", "19:00": "comfort" } }],
      },
    ],
    default_schedule: "default",
    rooms: {
      living_room: {
        sensors: [
          { ref: "ha:sensor.bedroom_temperature" },
          { ref: "ha:sensor.living_temperature", weight: 2 },
        ],
        presets: { comfort: 22 },
      },
      office: { schedule: "night", sensors: [{ ref: "ha:sensor.office_temperature" }] },
    },
  };
}

const slug = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const areaKey = fc.stringMatching(/^[a-z][a-z0-9_]{0,11}$/);
const halfDegree = fc.integer({ min: 8, max: 70 }).map((n) => n / 2);
const preset = fc.constantFrom<PresetName>("comfort", "eco", "frost", "boost");
const name = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ]{0,30}$/);

const setPoint: fc.Arbitrary<(time: Temporal.PlainTime) => SetPoint> = fc.oneof(
  preset.map((p) => (time: Temporal.PlainTime): SetPoint => ({
    time,
    preset: p,
    temperature: undefined,
  })),
  halfDegree.map((t) => (time: Temporal.PlainTime): SetPoint => ({
    time,
    preset: undefined,
    temperature: t,
  })),
);

const day: fc.Arbitrary<readonly SetPoint[]> = fc
  .tuple(
    setPoint,
    fc.uniqueArray(fc.integer({ min: 1, max: 1439 }), { minLength: 0, maxLength: 5 }),
    fc.array(setPoint, { minLength: 5, maxLength: 5 }),
  )
  .map(([first, minutes, rest]) => [
    first(Temporal.PlainTime.from("00:00")),
    ...minutes
      .sort((a, b) => a - b)
      .map((m, i) =>
        (rest[i] ?? first)(Temporal.PlainTime.from({ hour: Math.floor(m / 60), minute: m % 60 })),
      ),
  ]);

const week: fc.Arbitrary<Week> = fc.array(day, { minLength: 7, maxLength: 7 }).map((days) => {
  const [mon, tue, wed, thu, fri, sat, sun] = days;
  return { mon, tue, wed, thu, fri, sat, sun } as Week;
});

const sensor: fc.Arbitrary<SensorRef> = fc.record({
  ref: fc.integer({ min: 0, max: 5 }).map((n) => `ha:sensor.s${String(n)}`),
  weight: fc.integer({ min: 1, max: 20 }).map((n) => n / 2),
});

const endRule = fc.constantFrom<EndRule>("next_change", "timer", "manual");

const contact: fc.Arbitrary<ContactRef> = fc
  .integer({ min: 0, max: 5 })
  .chain((n) =>
    fc
      .constantFrom<ContactRole>(...CONTACT_ROLES)
      .map((role) => ({ ref: `ha:binary_sensor.c${String(n)}`, role })),
  );

const windowTarget = fc.oneof(
  fc
    .constantFrom<PresetName>(...PRESET_NAMES)
    .map((preset) => ({ kind: "preset" as const, preset })),
  halfDegree.map((celsius) => ({ kind: "celsius" as const, celsius })),
);
const seconds = (max: number): fc.Arbitrary<number> =>
  fc.integer({ min: 0, max }).map((n) => n * 1000);
const minutes = (min: number, max: number): fc.Arbitrary<number> =>
  fc.integer({ min, max }).map((n) => n * 60_000);
const dropC = fc.integer({ min: 1, max: 30 }).map((n) => n / 10);

/** Any valid house window settings. */
export const arbWindowSettings: fc.Arbitrary<WindowSettings> = fc.record({
  enabled: fc.boolean(),
  action: fc.constantFrom<WindowSettings["action"]>("frost_heat", "off"),
  target: windowTarget,
  openDebounceMs: seconds(600),
  closeDebounceMs: seconds(1800),
  contactUnavailableMs: minutes(1, 1440),
  temperature: fc.record({
    enabled: fc.boolean(),
    dropC,
    withinMs: minutes(5, 120),
    end: fc.constantFrom<WindowSettings["temperature"]["end"]>("fixed", "stopped_falling"),
    fixedMs: minutes(5, 240),
    stillMs: minutes(5, 120),
    rejoinMs: minutes(0, 240),
  }),
  limitMs: fc.option(minutes(10, 1440), { nil: undefined }),
  afterLimit: fc.constantFrom<WindowSettings["afterLimit"]>("heat", "stay"),
  notify: fc.boolean(),
  manualChange: fc.constantFrom<WindowSettings["manualChange"]>("resume_heating", "ignore"),
  valveDetection: fc.constantFrom<WindowSettings["valveDetection"]>(
    "off_when_watched",
    "always_off",
    "leave",
  ),
});

const maybe = <T>(arb: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> =>
  fc.option(arb, { nil: undefined });

/** Any valid room window patch. */
export const arbWindowPatch: fc.Arbitrary<WindowPatch> = fc.record({
  enabled: maybe(fc.boolean()),
  action: maybe(fc.constantFrom<WindowSettings["action"]>("frost_heat", "off")),
  target: maybe(windowTarget),
  openDebounceMs: maybe(seconds(600)),
  closeDebounceMs: maybe(seconds(1800)),
  contactUnavailableMs: maybe(minutes(1, 1440)),
  temperature: fc.record({
    enabled: maybe(fc.boolean()),
    dropC: maybe(dropC),
    withinMs: maybe(minutes(5, 120)),
    end: maybe(fc.constantFrom<WindowSettings["temperature"]["end"]>("fixed", "stopped_falling")),
    fixedMs: maybe(minutes(5, 240)),
    stillMs: maybe(minutes(5, 120)),
    rejoinMs: maybe(minutes(0, 240)),
  }),
  limitMs: maybe(fc.oneof(minutes(10, 1440), fc.constant("none" as const))),
  afterLimit: maybe(fc.constantFrom<WindowSettings["afterLimit"]>("heat", "stay")),
  notify: maybe(fc.boolean()),
  manualChange: maybe(fc.constantFrom<WindowSettings["manualChange"]>("resume_heating", "ignore")),
  valveDetection: maybe(
    fc.constantFrom<WindowSettings["valveDetection"]>("off_when_watched", "always_off", "leave"),
  ),
});

const seasonName = fc.constantFrom<Season>("winter", "autumn_spring", "summer");

/** Any valid season start dates: 1 to 6 unique dates (never 29 February), any seasons. */
export const arbSeasonStarts: fc.Arbitrary<readonly SeasonStart[]> = fc
  .uniqueArray(
    fc.record({ month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 28 }) }),
    {
      minLength: 1,
      maxLength: 6,
      selector: (d) => `${String(d.month)}-${String(d.day)}`,
    },
  )
  .chain((dates) =>
    fc.array(seasonName, { minLength: dates.length, maxLength: dates.length }).map((seasons) =>
      dates.map((date, i) => ({
        from: Temporal.PlainMonthDay.from(date),
        season: seasons[i] ?? "winter",
      })),
    ),
  );

/** Any valid season settings: unique start dates (never 29 February), an outdoor gate. */
const arbSeasonSettings: fc.Arbitrary<SeasonSettings> = fc.record({
  starts: arbSeasonStarts,
  outdoor: fc.record({
    source: fc.option(fc.stringMatching(/^ha:(weather|sensor)\.[a-z0-9_]{1,8}$/), {
      nil: undefined,
    }),
    thresholdC: fc.integer({ min: -100, max: 250 }).map((n) => n / 10),
    hysteresisC: fc.integer({ min: 5, max: 100 }).map((n) => n / 10),
    windowMs: fc.integer({ min: 1, max: 72 }).map((n) => n * 3_600_000),
    method: fc.constantFrom<OutdoorMethod>("average", "min"),
    fallback: fc.constantFrom<OutdoorFallback>("on", "off", "keep"),
  }),
});

const seasonOffAction = fc.constantFrom<SeasonOffAction>("frost_heat", "off");
const manualChange = fc.constantFrom<ManualChange>("resume_heating", "ignore");
const childLockPolicy = fc.constantFrom<ChildLockPolicy>("off", "always", "when_away");

const arbSeasonOffSettings: fc.Arbitrary<SeasonOffSettings> = fc.record({
  action: seasonOffAction,
  target: windowTarget,
  manualChange,
});

const arbSeasonOffPatch: fc.Arbitrary<SeasonOffPatch> = fc.record({
  action: maybe(seasonOffAction),
  target: maybe(windowTarget),
  manualChange: maybe(manualChange),
});

/** A schedule's sparse season settings. */
const arbScheduleSeasons: fc.Arbitrary<Schedule["seasons"]> = fc
  .record({
    winter: maybe(seasonSetting()),
    autumn_spring: maybe(seasonSetting()),
    summer: maybe(seasonSetting()),
  })
  .map((seasons) =>
    Object.fromEntries(Object.entries(seasons).filter(([, setting]) => setting !== undefined)),
  );

const houseModeSetting = fc.oneof(
  fc.constant<HouseModeSetting>({ kind: "follow" }),
  fc.constant<HouseModeSetting>({ kind: "ignore" }),
  windowTarget.map((target): HouseModeSetting => ({ kind: "target", target })),
);

/** A schedule's sparse absence-mode settings. */
const arbScheduleHouseModes: fc.Arbitrary<Schedule["houseModes"]> = fc
  .record({ away: maybe(houseModeSetting), vacation: maybe(houseModeSetting) })
  .map((modes) =>
    Object.fromEntries(Object.entries(modes).filter(([, setting]) => setting !== undefined)),
  );

const haRefs = (domains: readonly string[], max: number): fc.Arbitrary<readonly string[]> =>
  fc
    .uniqueArray(fc.tuple(fc.constantFrom(...domains), fc.stringMatching(/^[a-z0-9_]{1,8}$/)), {
      maxLength: max,
      selector: ([domain, id]) => `${domain}.${id}`,
    })
    .map((refs) => refs.map(([domain, id]) => `ha:${domain}.${id}`));

const minuteOfDay = fc
  .integer({ min: 0, max: 1439 })
  .map((m) => Temporal.PlainTime.from({ hour: Math.floor(m / 60), minute: m % 60 }));

const arbQuietHours: fc.Arbitrary<QuietHours> = fc
  .tuple(minuteOfDay, minuteOfDay)
  .filter(([from, to]) => !from.equals(to))
  .map(([from, to]) => ({ from, to }));

/** Any valid house-mode settings. */
export const arbHouseModeSettings: fc.Arbitrary<HouseModeSettings> = fc.record({
  presence: fc
    .record({
      trackers: haRefs(["person", "device_tracker", "group", "binary_sensor", "input_boolean"], 5),
      homeZones: haRefs(["zone"], 5),
      nearZones: haRefs(["zone"], 5),
      keepHome: haRefs(["input_boolean", "binary_sensor", "switch"], 5),
      unreporting: fc.constantFrom(...UNREPORTINGS),
    })
    // A near-home zone is neither a home zone nor `zone.home` itself.
    .map((presence) => ({
      ...presence,
      nearZones: presence.nearZones.filter(
        (ref) => ref !== "ha:zone.home" && !presence.homeZones.includes(ref),
      ),
    })),
  away: fc.record({
    delayMs: fc.integer({ min: 0, max: 240 }).map((n) => n * 60_000),
    quietHours: maybe(arbQuietHours),
    target: windowTarget,
    notify: fc.boolean(),
    endDelayMs: fc.integer({ min: 0, max: 30 }).map((n) => n * 60_000),
  }),
  vacation: fc.record({
    afterAwayMs: maybe(fc.integer({ min: 1, max: 336 }).map((n) => n * 3_600_000)),
    target: windowTarget,
    end: fc.constantFrom(...VACATION_ENDS),
    calendar: maybe(fc.stringMatching(/^ha:calendar\.[a-z0-9_]{1,16}$/)),
    calendarMatch: fc.stringMatching(/^[A-Za-z0-9]([A-Za-z0-9 ]{0,14}[A-Za-z0-9])?$/),
  }),
  forcedUntil: fc.constantFrom<ForcedUntil>("change", "cleared"),
});

function seasonSetting(): fc.Arbitrary<SeasonSetting> {
  return fc.oneof(
    fc.constant<SeasonSetting>({ kind: "default" }),
    fc.constant<SeasonSetting>({ kind: "off" }),
    week.map((w): SeasonSetting => ({ kind: "week", week: w })),
  );
}

const roomPresets = fc.record({
  comfort: fc.option(halfDegree, { nil: undefined }),
  eco: fc.option(halfDegree, { nil: undefined }),
  frost: fc.option(halfDegree, { nil: undefined }),
  boost: fc.option(halfDegree, { nil: undefined }),
});

/** Room override limits, `minC` at most `maxC`, or none. */
const arbLimits: fc.Arbitrary<OverrideLimits | undefined> = fc.option(
  fc
    .tuple(halfDegree, halfDegree)
    .map(([a, b]): OverrideLimits => ({ minC: Math.min(a, b), maxC: Math.max(a, b) })),
  { nil: undefined },
);

/** A longest override of whole hours 1–168, or none. */
const arbOverrideMax: fc.Arbitrary<number | undefined> = fc.option(
  fc.integer({ min: 1, max: 168 }).map((h) => h * 60 * 60 * 1000),
  { nil: undefined },
);

/** Heat-output defaults with `max_on` at least `min_on`, so a network's own values stay valid. */
const arbHeatOutputDefaults: fc.Arbitrary<HeatOutputDefaults> = fc.record({
  minRooms: fc.integer({ min: 1, max: 20 }),
  onDelayMs: fc.integer({ min: 0, max: 600 }).map((n) => n * 1000),
  minOnMs: minutes(0, 30),
  minOffMs: minutes(0, 60),
  maxOnMs: minutes(30, 1440),
  staleAfterMs: minutes(15, 240),
});

const arbNotifications: fc.Arbitrary<NotificationSettings> = fc.record({
  enabled: fc.boolean(),
  delayMs: minutes(0, 60),
  push: fc.uniqueArray(
    fc.constantFrom("notify.mobile_app_pixel_9", "notify.mobile_app_ipad", "notify.family"),
    { maxLength: 3 },
  ),
});

const NETWORK_IDS = ["a", "b", "boiler_a", "wing2"] as const;
const VALVE_IDS = ["z2m:0x1", "z2m:0x2", "z2m:0x3"] as const;

/** Networks with distinct ids and outputs, in the entities `ha:switch.out_<network>_<n>`. */
const arbHeatNetworks: fc.Arbitrary<readonly HeatNetwork[]> = fc
  .uniqueArray(fc.constantFrom(...NETWORK_IDS), { maxLength: 3 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc
          .record({
            name,
            outputs: fc.array(fc.boolean(), { maxLength: 3 }),
            armed: fc.boolean(),
            timing: fc.record({
              minRooms: maybe(fc.integer({ min: 1, max: 20 })),
              onDelayMs: maybe(fc.integer({ min: 0, max: 600 }).map((n) => n * 1000)),
              minOnMs: maybe(minutes(0, 30)),
              minOffMs: maybe(minutes(0, 60)),
              maxOnMs: maybe(minutes(30, 1440)),
            }),
          })
          .map((network): HeatNetwork => ({
            id,
            name: network.name,
            outputs: network.outputs.map((invert, n) => ({
              entity: `ha:switch.out_${id}_${String(n)}`,
              invert,
            })),
            armed: network.armed,
            timing: network.timing,
          })),
      ),
    ),
  );

/**
 * Any valid Config: unique schedule ids and names (ignoring case), a default schedule exactly when
 * there is a schedule, and entries keyed by area id that name existing schedules.
 */
export const arbConfig: fc.Arbitrary<Config> = fc
  .tuple(
    fc.uniqueArray(slug, { minLength: 0, maxLength: 3 }),
    fc.uniqueArray(areaKey, { minLength: 0, maxLength: 4 }),
    arbHeatNetworks,
  )
  .chain(([scheduleIds, areaIds, heatNetworks]) => {
    const networkRef: fc.Arbitrary<string | undefined> =
      heatNetworks.length === 0
        ? fc.constant(undefined)
        : fc.option(fc.constantFrom(...heatNetworks.map((network) => network.id)), {
            nil: undefined,
          });
    return fc.record({
      settings: fc.record({
        externalWriteIntervalMs: fc.integer({ min: 1, max: 60 }).map((n) => n * 60_000),
        sensorStaleAfterMs: fc.integer({ min: 10, max: 1440 }).map((n) => n * 60_000),
        holdWrites: fc.boolean(),
        timezone: fc.option(fc.constantFrom("Europe/Amsterdam", "UTC", "America/New_York"), {
          nil: undefined,
        }),
        language: fc.constantFrom<Language>(...LANGUAGES),
        overrideEnd: endRule,
        overrideDurationMs: fc.integer({ min: 15, max: 1440 }).map((n) => n * 60_000),
        overrideMaxMs: arbOverrideMax,
        window: arbWindowSettings,
        seasons: arbSeasonSettings,
        seasonOff: arbSeasonOffSettings,
        houseModes: arbHouseModeSettings,
        houseModeChange: manualChange,
        childLock: childLockPolicy,
        heatDemand: fc.record({
          thresholdC: fc.integer({ min: 1, max: 20 }).map((n) => n / 10),
          runningDebounceMs: minutes(0, 15),
        }),
        frostFloorC: fc.integer({ min: 30, max: 100 }).map((n) => n / 10),
        heatNetwork: networkRef,
        heatOutput: arbHeatOutputDefaults,
        notifications: arbNotifications,
      }),
      presets: fc.record({
        comfort: halfDegree,
        eco: halfDegree,
        frost: halfDegree,
        boost: halfDegree,
      }),
      schedules: fc
        .tuple(
          fc.uniqueArray(name, {
            minLength: scheduleIds.length,
            maxLength: scheduleIds.length,
            selector: (n) => n.toLowerCase(),
          }),
          fc.array(week, { minLength: scheduleIds.length, maxLength: scheduleIds.length }),
          fc.array(arbScheduleSeasons, {
            minLength: scheduleIds.length,
            maxLength: scheduleIds.length,
          }),
          fc.array(arbScheduleHouseModes, {
            minLength: scheduleIds.length,
            maxLength: scheduleIds.length,
          }),
          fc.array(maybe(childLockPolicy), {
            minLength: scheduleIds.length,
            maxLength: scheduleIds.length,
          }),
        )
        .map(([names, weeks, seasons, houseModes, childLocks]) =>
          scheduleIds.map((id, i): Schedule => ({
            id,
            name: names[i] ?? "x",
            defaultWeek: weeks[i] ?? weekOf([]),
            seasons: seasons[i] ?? {},
            houseModes: houseModes[i] ?? {},
            childLock: childLocks[i],
          })),
        ),
      defaultScheduleId:
        scheduleIds.length === 0
          ? fc.constant(undefined)
          : fc.constantFrom<string | undefined>(...scheduleIds),
      rooms: fc
        .tuple(
          ...areaIds.map(() =>
            fc.record({
              scheduleId:
                scheduleIds.length === 0
                  ? fc.constant(undefined)
                  : fc.option(fc.constantFrom(...scheduleIds), { nil: undefined }),
              sensors: fc.uniqueArray(sensor, { maxLength: 4, selector: (s) => s.ref }),
              presets: roomPresets,
              overrideEnd: fc.option(endRule, { nil: undefined }),
              overrideDurationMs: fc.option(
                fc.integer({ min: 15, max: 1440 }).map((n) => n * 60_000),
                { nil: undefined },
              ),
              contacts: fc.uniqueArray(contact, { maxLength: 4, selector: (c) => c.ref }),
              window: arbWindowPatch,
              seasonOff: arbSeasonOffPatch,
              houseModeChange: maybe(manualChange),
              childLock: maybe(childLockPolicy),
              heatNetwork: networkRef,
              heatRequest: fc.constantFrom<"count" | "ignore">("count", "ignore"),
              limits: arbLimits,
              overrideMaxMs: arbOverrideMax,
              houseModes: fc.constantFrom<"follow" | "ignore">("follow", "ignore"),
            }),
          ),
        )
        .map(
          (entries) =>
            new Map(entries.map((entry, i): [string, RoomEntry] => [areaIds[i] ?? "x", entry])),
        ),
      heatNetworks: fc.constant(heatNetworks),
      valves: fc
        .uniqueArray(fc.tuple(fc.constantFrom(...VALVE_IDS), networkRef), {
          maxLength: 3,
          selector: ([id]) => id,
        })
        .map(
          (entries) =>
            new Map(
              entries.map(([id, heatNetwork]): [string, ValveEntry] => [id, { heatNetwork }]),
            ),
        ),
    });
  });

/** Reads `"00:00/16 07:00/19"` as a resolved day. */
export function points(text: string): ResolvedDay {
  return text
    .trim()
    .split(/\s+/)
    .map((item) => {
      const [time = "", temperature = ""] = item.split("/");
      return { time: Temporal.PlainTime.from(time), temperature: Number(temperature) };
    });
}

// Control builders (Task 10) ---------------------------------------------------------------------

/** A Monday noon in Amsterdam. Every builder uses it unless told otherwise. */
export const BUILDER_NOW = Temporal.ZonedDateTime.from(
  "2026-11-16T12:00:00+01:00[Europe/Amsterdam]",
);

const BUILDER_NOW_MS = BUILDER_NOW.epochMilliseconds;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** The valve `makeManaged` builds unless told otherwise. */
export const BUILDER_VALVE = "z2m:0x00124b0000000001";
/** The room `makeManaged` builds. */
export const BUILDER_ROOM = "living";
/** The schedule `makeConfig` builds unless told otherwise. */
export const BUILDER_SCHEDULE = "default";
/** Every day of the default schedule with the default presets (eco 17, comfort 20). */
export const BUILDER_DAY: ResolvedDay = points("00:00/17 06:30/20 22:00/17");

function groupSpec(
  group: Group,
  evidence: GroupSpec["evidence"],
  captured: boolean,
  readable: boolean,
): GroupSpec {
  return {
    group,
    evidence,
    maxAgeMs: group === "open_window" || group === "child_lock" ? undefined : 24 * HOUR_MS,
    capture: captured,
    readable,
    atomic: group === "thermostat",
  };
}

/** The default values of Task 12's spec tables. */
export function makeSpec(model: "trvzb" | "trv_zbt"): ValveSpec {
  const common = {
    tempStep: 0.5,
    maxSetPoints: 6,
    activation: "none",
    externalSensor: true,
    feedWhenOff: false,
    followsPoints: model === "trvzb",
  } as const;
  if (model === "trvzb") {
    return {
      ...common,
      profile: "sonoff_trvzb",
      minTemp: 4,
      maxTemp: 35,
      frostMinTemp: 4,
      frostMaxTemp: 35,
      slotCount: 6,
      scheduleGroup: undefined,
      groups: [
        groupSpec("schedule", "echoed", false, false),
        groupSpec("sensor_source", "acked", true, true),
        groupSpec("frost_protection", "acked", true, true),
        groupSpec("thermostat", "acked", true, true),
        groupSpec("open_window", "acked", true, true),
        groupSpec("child_lock", "acked", false, true),
      ],
      thermostat: TRVZB_THERMOSTAT,
    };
  }
  return {
    ...common,
    profile: "sonoff_trv_zbt",
    minTemp: 5,
    maxTemp: 30,
    frostMinTemp: 5,
    frostMaxTemp: 15,
    slotCount: 12,
    scheduleGroup: 3,
    groups: [
      groupSpec("schedule", "none", false, false),
      groupSpec("active_group", "acked", true, true),
      groupSpec("sensor_source", "acked", true, true),
      groupSpec("frost_protection", "acked", true, true),
      groupSpec("thermostat", "acked", true, true),
      groupSpec("open_window", "acked", true, true),
      groupSpec("child_lock", "acked", false, true),
    ],
    thermostat: TRV_ZBT_THERMOSTAT,
  };
}

/**
 * Without `heardAgoMs` the valve was not heard; without `messageAgoMs` a message arrived just now.
 * `since` is `nowMs`.
 */
export function makeState(
  options: {
    values?: SettingValues;
    readings?: Partial<Readings>;
    lifeToken?: string;
    heardAgoMs?: number;
    messageAgoMs?: number;
    nowMs?: number;
  } = {},
): DeviceState {
  const nowMs = options.nowMs ?? BUILDER_NOW_MS;
  return {
    values: options.values ?? {},
    readings: { ...EMPTY_READINGS, ...options.readings },
    lifeToken: options.lifeToken ?? "t0",
    heardAt: options.heardAgoMs === undefined ? undefined : nowMs - options.heardAgoMs,
    messageAt: nowMs - (options.messageAgoMs ?? 0),
    since: nowMs,
    editGroupChangedAt: undefined,
  };
}

function presetPoint(time: string, preset: PresetName): SetPoint {
  return { time: Temporal.PlainTime.from(time), preset, temperature: undefined };
}

const BUILDER_WEEK_DAY: readonly SetPoint[] = [
  presetPoint("00:00", "eco"),
  presetPoint("06:30", "comfort"),
  presetPoint("22:00", "eco"),
];

/** Reads `"12-01 winter"` entries as season starts. */
export function startsOf(...entries: readonly string[]): readonly SeasonStart[] {
  return entries.map((entry) => {
    const [from = "", season = ""] = entry.split(" ");
    return { from: Temporal.PlainMonthDay.from(`--${from}`), season: season as Season };
  });
}

/**
 * A week whose every day is told apart: weekday `i` (Monday 0) holds one point at 00:00 of
 * `base + i` °C. Season weeks built with different bases never share a day.
 */
export function markedWeek(base: number): Week {
  const day = (i: number): readonly SetPoint[] => [
    { time: Temporal.PlainTime.from("00:00"), preset: undefined, temperature: base + i },
  ];
  return {
    mon: day(0),
    tue: day(1),
    wed: day(2),
    thu: day(3),
    fri: day(4),
    sat: day(5),
    sun: day(6),
  };
}

/** `BUILDER_SCHEDULE` with the given season settings and default week (`markedWeek(0)`). */
export function seasonSchedule(
  seasons: Schedule["seasons"],
  defaultWeek: Week = markedWeek(0),
): Schedule {
  return {
    id: BUILDER_SCHEDULE,
    name: "Default",
    defaultWeek,
    seasons,
    houseModes: {},
    childLock: undefined,
  };
}

/** The same day on all seven weekdays. */
export function weekOf(day: readonly SetPoint[]): Week {
  return { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
}

/** The patch that sets every value of the window settings. */
export function windowPatchOf(window: WindowSettings): WindowPatch {
  return { ...window, limitMs: window.limitMs ?? "none" };
}

/** One entry per room, keyed by its id: the room's schedule, sensors and presets. */
export function entriesOf(rooms: readonly Room[]): ReadonlyMap<string, RoomEntry> {
  return new Map(
    rooms.map((room): [string, RoomEntry] => [
      room.id,
      {
        scheduleId: room.scheduleId,
        sensors: room.sensors,
        presets: room.presets,
        overrideEnd: room.overrideEnd,
        overrideDurationMs: room.overrideDurationMs,
        contacts: room.contacts,
        window: windowPatchOf(room.window),
        seasonOff: room.seasonOff,
        houseModeChange: room.houseModeChange,
        childLock: room.childLockSource === "room" ? room.childLock : undefined,
        heatNetwork: room.heatNetwork,
        heatRequest: room.heatRequest,
        limits: room.limits,
        overrideMaxMs: room.overrideMaxMs,
        houseModes: room.houseModes,
      },
    ]),
  );
}

/** The membership in which each room is an area holding the room's valves, under its name. */
export function membershipOf(rooms: readonly Room[]): AreaMembership {
  return {
    rooms: new Map(
      rooms.map((room) => [
        room.id,
        { name: room.name, valveIds: room.valves.map((v) => v.valveId) },
      ]),
    ),
    ignored: [],
  };
}

/** A live house whose membership holds the rooms' valves (`membershipOf`), nothing not in HA. */
export function liveHouse(rooms: readonly Room[] = []): HouseInput {
  return { kind: "live", membership: membershipOf(rooms), notInHa: [] };
}

/**
 * One schedule, `BUILDER_SCHEDULE`, whose every day is `BUILDER_DAY`, unless `schedules` is
 * given; the first schedule is the default; one entry per given room; writes not held.
 */
export function makeConfig(
  options: { rooms?: readonly Room[]; schedules?: readonly Schedule[]; holdWrites?: boolean } = {},
): Config {
  const schedules = options.schedules ?? [
    {
      id: BUILDER_SCHEDULE,
      name: "Default",
      defaultWeek: weekOf(BUILDER_WEEK_DAY),
      seasons: {},
      houseModes: {},
      childLock: undefined,
    },
  ];
  return {
    ...EMPTY_CONFIG,
    settings: {
      ...EMPTY_CONFIG.settings,
      holdWrites: options.holdWrites ?? false,
      timezone: BUILDER_NOW.timeZoneId,
    },
    schedules,
    defaultScheduleId: schedules[0]?.id,
    rooms: entriesOf(options.rooms ?? []),
  };
}

/**
 * The thermostat state a builder world starts with: every room on its schedule, no valve
 * expectation, no opening, no hold, no force, and the outdoor gate saved open (no source) a day
 * before `BUILDER_NOW`, as any first tick leaves it, so a tick has no gate to save.
 */
export const BUILDER_THERMOSTATS: ThermostatState = {
  ...EMPTY_THERMOSTAT_STATE,
  season: { forced: undefined, gate: { state: "open", since: BUILDER_NOW_MS - 24 * HOUR_MS } },
};

/**
 * Config state `ok` (revision 1, nothing releasing), an empty ledger, `z2m` up, no faults, `z2m`'s
 * device list holding the given devices, the thermostat state `BUILDER_THERMOSTATS`, no outdoor
 * reading, and a live house with no room. With `rooms`, the config's entries and the live house
 * come from them. The saved membership is the house's (none when unlinked), so the tick has no
 * membership to save.
 */
export function makeWorld(
  options: Partial<World> & { config?: Config; rooms?: readonly Room[] } = {},
): World {
  const { config, rooms, ...rest } = options;
  const base = config ?? makeConfig();
  const house = rest.house ?? liveHouse(rooms ?? []);
  return {
    configState: "ok",
    stored: {
      ...FRESH_STORED,
      config: rooms === undefined ? base : { ...base, rooms: entriesOf(rooms) },
      revision: 1,
      membership: house.kind === "unlinked" ? undefined : house.membership,
    },
    house,
    ledger: EMPTY_LEDGER,
    devices: new Map(),
    links: { z2m: true },
    transportFaults: {},
    deviceLists: { z2m: new Set(rest.devices?.keys()) },
    sensors: new Map(),
    unobservableSensors: new Set(),
    contacts: new Map(),
    contactBatteries: new Map(),
    memory: EMPTY_MEMORY,
    buckets: undefined,
    now: BUILDER_NOW,
    thermostats: BUILDER_THERMOSTATS,
    outdoor: undefined,
    presence: undefined,
    calendar: undefined,
    heatOutputs: new Map(),
    noticeOutcomes: [],
    notifyServices: undefined,
    // Started long ago: the notice start grace is over.
    startedAt: 0,
    haReloadedAt: undefined,
    runtimeProblems: [],
    ...rest,
  };
}

/**
 * What a valve shows of the settings plans 3a and 3b capture: frost protection 7, mode auto,
 * setpoint 17, its own open window detection off. A join needs them observed.
 */
export const BUILDER_THERMOSTAT: SettingValues = {
  frost_protection: 7,
  system_mode: "auto",
  setpoint: 17,
  open_window: "off",
};

/**
 * The captured originals `makeManaged` records, as a record made before plan 3a: source internal,
 * and active group 1 on TRV-ZBT.
 */
export function makeOriginals(model: "trvzb" | "trv_zbt"): ValveRecord["originals"] {
  return model === "trvzb"
    ? { sensor_source: "internal" }
    : { active_group: 1, sensor_source: "internal" };
}

/** What either model is wanted at while its room follows its schedule and its week is unknown. */
export const BUILDER_SCHEDULED: ThermostatWanted = {
  mode: "auto",
  setpoint: undefined,
  scheduled: true,
};

/**
 * A valve expectation for `BUILDER_ROOM`: unless told otherwise, confirmed at `BUILDER_SCHEDULED`,
 * nothing sent, no saved, written or previous week. `confirmed: undefined` is a valve being taken over.
 * `makeManaged` saves the room's week with it (`savedWeekOf`).
 */
export function makeExpectation(
  options: {
    roomId?: string;
    confirmed?: ThermostatWanted | undefined;
    sent?: ValveExpectation["sent"];
    week?: ValveExpectation["week"];
    written?: ValveExpectation["written"];
    previous?: ValveExpectation["previous"];
  } = {},
): ValveExpectation {
  return {
    roomId: options.roomId ?? BUILDER_ROOM,
    confirmed: "confirmed" in options ? options.confirmed : BUILDER_SCHEDULED,
    sent: options.sent ?? [],
    week: options.week,
    written: options.written,
    previous: options.previous,
  };
}

/** The world with the valve's expectation set, or removed when `expectation` is undefined. */
export function withExpectation(
  world: World,
  expectation: ValveExpectation | undefined,
  valveId = BUILDER_VALVE,
): World {
  const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
  const valves = new Map(state.valves);
  if (expectation === undefined) valves.delete(valveId);
  else valves.set(valveId, expectation);
  return { ...world, thermostats: { ...state, valves } };
}

/**
 * One schedule, one room (`BUILDER_ROOM`) holding the valve and the given sensors, a ledger record
 * with the captured originals, and a usable device with `spec` (`makeSpec(model)` unless told) and
 * the state. The
 * room follows its schedule and the valve's expectation is confirmed at what the room wants for
 * it (`makeExpectation`), unless `expectation` says otherwise (`null`: none, so it is taken over).
 */
export function makeManaged(
  options: {
    model?: "trvzb" | "trv_zbt";
    valveId?: string;
    sensors?: readonly SensorRef[];
    state?: DeviceState;
    holdWrites?: boolean;
    expectation?: ValveExpectation | null;
    spec?: ValveSpec;
  } = {},
): World {
  const model = options.model ?? "trvzb";
  const valveId = options.valveId ?? BUILDER_VALVE;
  const spec = options.spec ?? makeSpec(model);
  const room: Room = {
    id: BUILDER_ROOM,
    name: "Living room",
    scheduleId: BUILDER_SCHEDULE,
    valves: [{ valveId }],
    sensors: options.sensors ?? [],
    presets: { comfort: undefined, eco: undefined, frost: undefined, boost: undefined },
    overrideEnd: DEFAULT_SETTINGS.overrideEnd,
    overrideDurationMs: DEFAULT_SETTINGS.overrideDurationMs,
    contacts: [],
    window: DEFAULT_WINDOW_SETTINGS,
    seasonOff: DEFAULT_SEASON_OFF,
    houseModeChange: DEFAULT_SETTINGS.houseModeChange,
    childLock: DEFAULT_SETTINGS.childLock,
    childLockSource: "house",
    heatNetwork: undefined,
    heatRequest: "count",
    limits: undefined,
    overrideMaxMs: undefined,
    houseModes: "follow",
  };
  const config = makeConfig({
    ...(options.holdWrites === undefined ? {} : { holdWrites: options.holdWrites }),
  });
  const ledger = withRecord(EMPTY_LEDGER, {
    valveId,
    profile: spec.profile,
    adoptedAt: BUILDER_NOW_MS - 24 * HOUR_MS,
    originals: makeOriginals(model),
  });
  const view: DeviceView = {
    name: "Living room valve",
    spec,
    usable: true,
    state: options.state ?? makeState(),
  };
  const world = makeWorld({ config, rooms: [room], ledger, devices: new Map([[valveId, view]]) });
  const week = savedWeekOf(world, spec);
  const expectation =
    options.expectation === undefined ? makeExpectation({ week }) : options.expectation;
  return withExpectation(world, expectation ?? undefined, valveId);
}

/**
 * The week a valve of the builder room saves once its scheduled state is confirmed (R23): the
 * room's week at the world's now (under its active force, with the vacation of its saved house)
 * fitted to the spec, as its key and its temperatures.
 */
export function savedWeekOf(world: World, spec: ValveSpec, roomId = BUILDER_ROOM): SavedWeek {
  const config = world.stored?.config;
  const rooms = world.stored === undefined ? undefined : roomsOf("ok", world.stored, world.house);
  const found = rooms?.find((r) => r.id === roomId);
  const nowMs = world.now.epochMilliseconds;
  const forced = activeForce(world.thermostats?.season.forced, nowMs);
  const week =
    config === undefined || found === undefined
      ? undefined
      : roomWeek(
          config,
          found,
          forced,
          roomVacation(config, found, world.thermostats?.house, nowMs),
          world.now,
        );
  if (week === undefined) throw new Error(`no week for ${roomId}`);
  const days = fitted(week, spec).days;
  const values = new Set(WEEKDAYS.flatMap((day) => days[day].map((p) => p.temperature)));
  return { key: weekKey(days), values: [...values].sort((a, b) => a - b) };
}

function atMs(world: World, nowMs: number): Temporal.ZonedDateTime {
  return Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(world.now.timeZoneId);
}

/**
 * A valve's answer holding `values`: on a model whose schedule is read back from its own group,
 * it names that group as the one to edit, so its days count (`groupDays`).
 */
function answerOf(spec: ValveSpec | undefined, values: SettingValues): Decoded {
  const readBack =
    spec?.scheduleGroup !== undefined &&
    spec.groups.some((g) => g.group === "schedule" && g.readable);
  if (spec === undefined || !readBack) {
    return { values, readings: EMPTY_READINGS, groupDays: false };
  }
  return {
    values,
    readings: { ...EMPTY_READINGS, editGroup: spec.scheduleGroup },
    groupDays: true,
  };
}

/**
 * Runs `tick` and answers every refresh, write and setpoint write with a heard message that holds
 * what was written, a second after the tick, until no managed valve's memory holds a mark. Each
 * tick's thermostat state is carried on, as the runtime keeps a saved one. Returns that world with
 * `now` 10 min after the last refresh or write.
 */
export function settled(world: World): World {
  const specs = new Map<string, ValveSpec>();
  for (const [id, view] of world.devices) if (view.spec !== undefined) specs.set(id, view.spec);
  let current = world;
  let nowMs = world.now.epochMilliseconds;
  let lastActionAt = nowMs;
  for (let round = 0; round < 40; round++) {
    const result = tick(current);
    const answers = new Map<string, SettingValues>();
    for (const effect of result.effects) {
      if (effect.kind === "publish") {
        answers.set(effect.valveId, { ...answers.get(effect.valveId), ...effect.values });
      } else if (effect.kind === "refresh" || effect.kind === "publishSetpoint") {
        answers.set(effect.valveId, answers.get(effect.valveId) ?? {});
      }
    }
    const states = new Map<string, DeviceState>();
    for (const [id, view] of current.devices) if (view.state) states.set(id, view.state);
    let inbox: Inbox = { states, memory: result.memory };
    const messageAt = nowMs + 1000;
    for (const [deviceId, values] of answers) {
      const event: Event = {
        kind: "device_message",
        deviceId,
        decoded: answerOf(specs.get(deviceId), values),
        lifeToken: `settle-${String(round)}-${String(messageAt)}`,
      };
      inbox = applyEvent(inbox, event, specs, messageAt);
    }
    if (answers.size > 0) lastActionAt = nowMs;
    const devices = new Map(
      [...current.devices].map(([id, view]) => [id, { ...view, state: inbox.states.get(id) }]),
    );
    current = {
      ...current,
      devices,
      memory: inbox.memory,
      now: atMs(current, nowMs),
      thermostats: result.thermostats,
    };
    const kinds = memberships(
      current.configState,
      current.stored,
      current.ledger,
      roomsOf(current.configState, current.stored, current.house),
      current.house.kind,
    );
    const pending = [...kinds].some(([id, kind]) => {
      if (kind !== "managed" || !specs.has(id)) return false;
      const vm = inbox.memory.valves.get(id);
      return vm === undefined || Object.values(vm.groups).some((gm) => gm.mark !== undefined);
    });
    if (!pending) return { ...current, now: atMs(current, lastActionAt + 10 * MINUTE_MS) };
    nowMs = answers.size > 0 ? messageAt + 2000 : nowMs + 2 * MINUTE_MS;
  }
  throw new Error("the world did not settle");
}

/**
 * A room thermostat: unless told otherwise, an override at 22 without a preset, rule
 * `next_change`, ending an hour after `BUILDER_NOW`, made through the API ten minutes before it.
 * An `off` takes the same rule, end, origin and start.
 */
export function makeThermostat(
  options: {
    kind?: "override" | "off";
    target?: number;
    preset?: PresetName;
    rule?: EndRule;
    endsAt?: number | undefined;
    origin?: Origin;
    since?: number;
  } = {},
): Thermostat {
  const common = {
    rule: options.rule ?? "next_change",
    endsAt: "endsAt" in options ? options.endsAt : BUILDER_NOW_MS + HOUR_MS,
    origin: options.origin ?? { source: "api", valveId: undefined },
    since: options.since ?? BUILDER_NOW_MS - 10 * MINUTE_MS,
  } as const;
  if (options.kind === "off") return { kind: "off", ...common };
  return { kind: "override", target: options.target ?? 22, preset: options.preset, ...common };
}

/** A Home Assistant snapshot; an area's name defaults to its id. */
export function makeSnapshot(
  options: {
    areas?: Record<string, { name?: string; labels?: string[] }>;
    valveAreas?: Record<string, string | null>;
    entities?: Record<string, { areaId?: string; labels?: string[] }>;
    labels?: Record<string, string>;
  } = {},
): HaSnapshot {
  return {
    areas: new Map(
      Object.entries(options.areas ?? {}).map(([id, area]) => [
        id,
        { name: area.name ?? id, labels: area.labels ?? [] },
      ]),
    ),
    valveAreas: new Map(Object.entries(options.valveAreas ?? {})),
    entities: new Map(
      Object.entries(options.entities ?? {}).map(([id, entity]) => [
        id,
        { areaId: entity.areaId, labels: entity.labels ?? [] },
      ]),
    ),
    labels: new Map(Object.entries(options.labels ?? {})),
  };
}

/** A saved membership whose area names equal their ids. */
export function makeMembership(
  rooms: Record<string, readonly string[]>,
  ignored: readonly string[] = [],
): AreaMembership {
  return {
    rooms: new Map(Object.entries(rooms).map(([id, valveIds]) => [id, { name: id, valveIds }])),
    ignored,
  };
}

/** An instant from 2023 to 2033, in epoch milliseconds. */
const instant = fc.integer({ min: 1_700_000_000_000, max: 2_000_000_000_000 });
const tenth = fc.integer({ min: 40, max: 350 }).map((n) => n / 10);
const roomId = fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/);
const valveId = fc
  .integer({ min: 0, max: 255 })
  .map((n) => `z2m:0x00124b00000000${n.toString(16)}`);

const arbHeld: fc.Arbitrary<Thermostat> = fc.oneof(
  fc.record({
    kind: fc.constant("override" as const),
    target: tenth,
    preset: maybe(preset),
    rule: endRule,
    endsAt: maybe(instant),
    origin: fc.record({
      source: fc.constantFrom<Origin["source"]>("valve", "climate", "api"),
      valveId: maybe(valveId),
    }),
    since: instant,
  }),
  fc.record({
    kind: fc.constant("off" as const),
    rule: endRule,
    endsAt: maybe(instant),
    origin: fc.record({
      source: fc.constantFrom<Origin["source"]>("valve", "climate", "api"),
      valveId: maybe(valveId),
    }),
    since: instant,
  }),
);

const arbWanted: fc.Arbitrary<ThermostatWanted> = fc.record({
  mode: fc.constantFrom<ThermostatWanted["mode"]>("off", "auto", "heat"),
  setpoint: maybe(tenth),
  scheduled: fc.boolean(),
});

/** Newest first, each wanted state at most once, at most `SENT_KEPT`: as the reader keeps them. */
const arbSent: fc.Arbitrary<readonly SentWrite[]> = fc
  .uniqueArray(arbWanted, { maxLength: SENT_KEPT, selector: (w) => JSON.stringify(w) })
  .chain((wanted) =>
    fc.uniqueArray(instant, { minLength: wanted.length, maxLength: wanted.length }).chain((ats) =>
      fc
        .array(
          fc.record({
            mode: maybe(fc.constantFrom<ThermostatWanted["mode"]>("off", "auto", "heat")),
            setpoint: maybe(tenth),
          }),
          { minLength: wanted.length, maxLength: wanted.length },
        )
        .map((froms) => {
          const newestFirst = [...ats].sort((a, b) => b - a);
          return wanted.map((w, i) => ({
            wanted: w,
            at: newestFirst[i] ?? 0,
            from: froms[i] ?? { mode: undefined, setpoint: undefined },
          }));
        }),
    ),
  );

const arbSavedWeek: fc.Arbitrary<SavedWeek> = fc.record({
  key: fc.string(),
  values: fc.array(tenth, { maxLength: 6 }),
});

const arbExpectation: fc.Arbitrary<ValveExpectation> = fc.record({
  roomId,
  confirmed: maybe(arbWanted),
  sent: arbSent,
  week: maybe(arbSavedWeek),
  written: maybe(arbSavedWeek),
  previous: maybe(arbSavedWeek),
});

/** Any opening, active or ended. */
export const arbWindowOpening: fc.Arbitrary<WindowOpening> = fc.record({
  startedAt: instant,
  temperatureSince: maybe(instant),
  temperatureEndedAt: maybe(instant),
  suspendedAt: maybe(instant),
  limitAt: maybe(instant),
  notifiedAt: maybe(instant),
  droppedAt: maybe(instant),
  endedAt: maybe(instant),
});

const mapOf = <K, V>(key: fc.Arbitrary<K>, value: fc.Arbitrary<V>): fc.Arbitrary<Map<K, V>> =>
  fc
    .uniqueArray(fc.tuple(key, value), { maxLength: 4, selector: ([k]) => k })
    .map((entries) => new Map(entries));

const arbSeasonState: fc.Arbitrary<SeasonState> = fc.record({
  forced: maybe(fc.record({ season: seasonName, at: instant, until: instant })),
  gate: maybe(
    fc.record({ state: fc.constantFrom("open" as const, "closed" as const), since: instant }),
  ),
});

const arbHold: fc.Arbitrary<SeasonHold> = fc.record({ since: instant, droppedAt: maybe(instant) });

const trackerRef = fc.stringMatching(/^ha:person\.[a-z0-9_]{1,8}$/);

const arbCalendarEvent: fc.Arbitrary<CalendarEvent> = fc
  .tuple(fc.string({ maxLength: 16 }), instant, fc.integer({ min: 1, max: 60 * 24 * 60 * 60_000 }))
  .map(([title, from, lengthMs]) => ({ title, from, until: from + lengthMs }));

/** Any house state the reader accepts: a planned range and an event end after they start. */
export const arbHouseState: fc.Arbitrary<HouseState> = fc.record({
  mode: fc.constantFrom(...HOUSE_MODES),
  since: instant,
  reason: fc.constantFrom(...HOUSE_REASONS),
  emptySince: maybe(instant),
  presence: maybe(
    fc.record({
      occupied: fc.boolean(),
      unknownSince: maybe(instant),
      lostAt: maybe(instant),
      far: haRefs(["person", "device_tracker"], 3),
      trackers: mapOf(
        trackerRef,
        fc.record({ home: maybe(fc.boolean()), silentSince: maybe(instant) }),
      ),
    }),
  ),
  forced: maybe(
    fc.record({
      mode: fc.constantFrom(...HOUSE_MODES),
      at: instant,
      rule: fc.constantFrom<ForcedUntil>("change", "cleared"),
      occupied: fc.boolean(),
    }),
  ),
  planned: maybe(
    fc
      .tuple(instant, fc.integer({ min: 1, max: 60 * 24 * 60 * 60 * 1000 }))
      .map(([from, lengthMs]) => ({ from, until: from + lengthMs })),
  ),
  notifiedAt: maybe(instant),
  goneSince: maybe(instant),
  arrivedAt: maybe(instant),
  returnedAt: maybe(instant),
  paused: maybe(
    fc.record({
      at: instant,
      mode: fc.constantFrom(...HOUSE_MODES),
      reason: fc.constantFrom(...HOUSE_REASONS),
    }),
  ),
  warmUntil: maybe(instant),
  calendar: maybe(
    fc.record({
      ref: fc.stringMatching(/^ha:calendar\.[a-z0-9_]{1,16}$/),
      match: fc.string({ minLength: 1, maxLength: 16 }),
      event: maybe(arbCalendarEvent),
      startedAt: maybe(instant),
      missedAt: maybe(instant),
      next: maybe(arbCalendarEvent),
      arrivedAt: maybe(instant),
      dismissed: fc.array(arbCalendarEvent, { maxLength: 3 }),
    }),
  ),
});

/**
 * Any state `state.json` can hold: room thermostats, valve expectations, openings, the season's
 * force and gate, the rooms' season holds, the house's mode, the rooms' house holds and the
 * networks' heat outputs and the problems' notice entries.
 */
export const arbThermostatState: fc.Arbitrary<ThermostatState> = fc.record({
  rooms: mapOf(roomId, arbHeld),
  valves: mapOf(valveId, arbExpectation),
  windows: mapOf(roomId, arbWindowOpening),
  season: arbSeasonState,
  holds: mapOf(roomId, arbHold),
  house: arbHouseState,
  houseHolds: mapOf(roomId, arbHold),
  heatOutputs: mapOf(
    fc.stringMatching(/^[a-z0-9_]{1,32}$/),
    fc.record({ on: fc.boolean(), since: instant, pulse: fc.boolean() }),
  ),
  notices: mapOf(
    fc.stringMatching(/^[a-z_]{1,12}:[a-z]{1,8}:[a-z0-9_]{1,16}$/),
    fc.record({
      severity: fc.constantFrom("warning" as const, "error" as const, "critical" as const),
      since: instant,
      shownAt: maybe(instant),
      pushedAt: maybe(instant),
      triedAt: maybe(instant),
    }),
  ),
});

/** An opening that started ten minutes before `BUILDER_NOW` and is held by nothing else yet. */
export function makeOpening(options: Partial<WindowOpening> = {}): WindowOpening {
  return {
    startedAt: BUILDER_NOW_MS - 10 * MINUTE_MS,
    temperatureSince: undefined,
    temperatureEndedAt: undefined,
    suspendedAt: undefined,
    limitAt: undefined,
    notifiedAt: undefined,
    droppedAt: undefined,
    endedAt: undefined,
    ...options,
  };
}

// Outdoor builders (plan 3c, Task 6) -------------------------------------------------------------

/** The outdoor source the outdoor builders name. */
export const BUILDER_OUTDOOR_SOURCE = "ha:weather.home";

/** The default outdoor rule (10 °C, 2 °C, 24 h, average, fallback `on`) with a source. */
export function makeOutdoorSettings(options: Partial<OutdoorSettings> = {}): OutdoorSettings {
  return { ...DEFAULT_SEASON_SETTINGS.outdoor, source: BUILDER_OUTDOOR_SOURCE, ...options };
}

/** An available source with no sample, watched for two days before `BUILDER_NOW`. */
export function makeOutdoorReading(options: Partial<OutdoorReading> = {}): OutdoorReading {
  return {
    samples: [],
    state: "available",
    since: undefined,
    watchedAt: BUILDER_NOW_MS - 48 * HOUR_MS,
    ...options,
  };
}

/** A tracker reading in `state` (also its last reporting state), changed at `lastAt`. */
export function makeTrackerReading(
  state: string | undefined,
  lastAt: number | undefined = BUILDER_NOW_MS - 60 * 60 * 1000,
  options: Partial<TrackerReading> = {},
): TrackerReading {
  const reporting = state !== undefined && state !== "unavailable" && state !== "unknown";
  return { state, lastState: reporting ? state : undefined, lastAt, ...options };
}

/** A link that is up, with the readings and zone names given. */
export function makePresenceInput(options: Partial<PresenceInput> = {}): PresenceInput {
  return {
    up: true,
    lostAt: undefined,
    readings: new Map(),
    zoneNames: new Map([["ha:zone.home", "Home"]]),
    ...options,
  };
}

// House-mode builders (plan 3d, Task 4) ----------------------------------------------------------

/** `INITIAL_HOUSE_STATE` (home since 0, untracked, nothing saved) with the given fields. */
export function makeHouseState(options: Partial<HouseState> = {}): HouseState {
  return { ...INITIAL_HOUSE_STATE, ...options };
}

/**
 * An occupied verdict by two reporting trackers, none counted home, with the given fields. A tracker
 * reports home unless they say otherwise or the verdict is not occupied by trackers.
 */
export function makeVerdict(options: Partial<PresenceVerdict> = {}): PresenceVerdict {
  const { occupied = true, reason = "trackers" } = options;
  return {
    tracked: true,
    occupied: true,
    reason: "trackers",
    home: [],
    reporting: 2,
    latestChangeAt: undefined,
    trackers: [],
    keepHome: [],
    entered: false,
    lastLeftAt: undefined,
    homeReported: occupied && reason === "trackers",
    silentAtHome: false,
    ...options,
  };
}

/** The calendar the calendar builders name. */
export const BUILDER_CALENDAR = "ha:calendar.family";

/** What is saved of `BUILDER_CALENDAR` with no event taken, with the given fields. */
export function makeCalendarMemo(options: Partial<CalendarMemo> = {}): CalendarMemo {
  return {
    ref: BUILDER_CALENDAR,
    match: "Vacation",
    event: undefined,
    startedAt: undefined,
    missedAt: undefined,
    next: undefined,
    arrivedAt: undefined,
    dismissed: [],
    ...options,
  };
}

/** `BUILDER_CALENDAR` read at `BUILDER_NOW` with no events, with the given fields. */
export function makeCalendarReading(options: Partial<CalendarReading> = {}): CalendarReading {
  return {
    ref: BUILDER_CALENDAR,
    state: "available",
    readAt: BUILDER_NOW_MS,
    unreadSince: undefined,
    events: [],
    ...options,
  };
}

/** The memo of an empty house, with nothing saved of its trackers, with the given fields. */
export function makePresenceMemo(options: Partial<PresenceMemo> = {}): PresenceMemo {
  return {
    occupied: false,
    unknownSince: undefined,
    lostAt: undefined,
    far: [],
    trackers: new Map(),
    ...options,
  };
}

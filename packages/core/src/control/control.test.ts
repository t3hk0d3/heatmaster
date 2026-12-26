import { fc, test as fcTest } from "@fast-check/vitest";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import {
  BUILDER_CALENDAR,
  BUILDER_DAY,
  BUILDER_NOW,
  BUILDER_ROOM,
  BUILDER_SCHEDULE,
  BUILDER_THERMOSTAT,
  BUILDER_VALVE,
  arbConfig,
  entriesOf,
  liveHouse,
  membershipOf,
  makeConfig,
  makeExpectation,
  makeManaged,
  makeMembership,
  BUILDER_OUTDOOR_SOURCE,
  BUILDER_THERMOSTATS,
  makeHouseState,
  makeOpening,
  makeOriginals,
  makeOutdoorReading,
  makeOutdoorSettings,
  makeCalendarMemo,
  makeCalendarReading,
  makePresenceInput,
  makePresenceMemo,
  makeSpec,
  makeState,
  makeThermostat,
  makeTrackerReading,
  makeWorld,
  points,
  savedWeekOf,
  settled,
  startsOf,
  weekOf,
  withExpectation,
} from "../../test/builders.ts";
import { THERMOSTAT_SETTLE_MS, preview, tick } from "./control.ts";
import { roomVacation, roomWeek } from "./rooms.ts";
import { RELEASE_HOLD_MS, RELEASE_STALLED_AFTER_MS, candidates, confirmedWeek } from "./valve.ts";
import { isObservable, isThermostatWrite, transportUsable } from "./world.ts";
import type { DeviceView, Effect, TickResult, World } from "./world.ts";
import { fitted, weekKey } from "../desired.ts";
import type { Desired } from "../desired.ts";
import { applyEvent } from "../events.ts";
import type { Event } from "../events.ts";
import type { HeatRequest } from "../heat-demand.ts";
import type { HeatNetworkMemory, HeatOutputReading, HeatOutputState } from "../heat-output.ts";
import type { HouseState } from "../house-mode.ts";
import { NO_SEASON_OFF_PATCH, NO_WINDOW_PATCH, NO_PRESETS, roomsOf } from "../house.ts";
import type { AreaMembership, HouseInput } from "../house.ts";
import { HEARTBEAT_MS } from "../feed.ts";
import { reconcile } from "../join.ts";
import { EMPTY_LEDGER, FRESH_STORED, memberships, withRecord } from "../ledger.ts";
import type { ConfigState, Ledger, Membership, ValveRecord } from "../ledger.ts";
import { EMPTY_MEMORY, START_TOKENS, mark, newValveMemory } from "../memory.ts";
import type { ValveMemory } from "../memory.ts";
import type { ScheduleCheck, Warming } from "../health.ts";
import {
  DEFAULT_HOUSE_MODES,
  DEFAULT_PRESETS,
  DEFAULT_SEASON_OFF,
  DEFAULT_SEASON_STARTS,
  DEFAULT_SETTINGS,
  DEFAULT_WINDOW_SETTINGS,
  WEEKDAYS,
} from "../model.ts";
import type {
  ChildLockPolicy,
  Config,
  HeatNetwork,
  HeatRequestMode,
  HeatTimingPatch,
  HouseMode,
  HouseModeSettings,
  ManualChange,
  OutdoorSettings,
  Room,
  RoomEntry,
  Schedule,
  Season,
  SeasonOffSettings,
  SensorRef,
  SetPoint,
  ValveEntry,
  Week,
  Weekday,
  WindowSettings,
} from "../model.ts";
import { EMPTY_NOTICES, NOTICE_START_GRACE_MS } from "../notices.ts";
import type { NoticeEntry } from "../notices.ts";
import { EDIT_GROUP_SETTLE_MS, newState } from "../observation.ts";
import type { Decoded, DeviceState } from "../observation.ts";
import { Z2M_DAY_PAYLOAD, encodeDay } from "../profiles/sonoff-codec.ts";
import { TRVZB_SPEC } from "../profiles/sonoff-trvzb.ts";
import { TRV_ZBT_BINDING, TRV_ZBT_SPEC } from "../profiles/sonoff-trv-zbt.ts";
import { BUCKET, NOT_HOLDING_AFTER, REFILL_MS, charge, chargeAsk, noteDesired } from "../pacing.ts";
import { activePoint, resolveWeek } from "../schedule.ts";
import type { ResolvedDay, ResolvedWeek } from "../schedule.ts";
import { seasonWeek } from "../season.ts";
import type { ForcedSeason } from "../season.ts";
import { DAY_KEYS, EMPTY_READINGS, groupOf } from "../settings.ts";
import type {
  Group,
  LockState,
  Readings,
  SettingKey,
  SettingValue,
  SettingValues,
  ValveMode,
  ValveSpec,
} from "../settings.ts";
import {
  problemFrostFloor,
  problemStoreWriteFailed,
  problemRoomNotWarming,
  problemValveOffSchedule,
  problemHeatFailSafe,
  problemHeatOutputMaxOn,
  problemHeatOutputNotArmed,
  problemTrackerMissing,
  problemVacationCalendarMissing,
  problemVacationCalendarUnread,
  problemValveNoHeatNetwork,
  problemValveTemperatureImplausible,
} from "../status.ts";
import type { HeatNetworkStatus, Problem, ProblemKind, ValveStatus } from "../status.ts";
import type { SensorReading } from "../temperature.ts";
import {
  EMPTY_THERMOSTAT_STATE,
  SCHEDULE,
  SENT_RETIRE_MS,
  thermostatCommand,
  vacationCommand,
} from "../thermostat.ts";
import type {
  GateState,
  Thermostat,
  ThermostatState,
  ThermostatWanted,
  ValveExpectation,
} from "../thermostat.ts";
import type { CalendarReading } from "../vacation-calendar.ts";
import type { ContactReading, WindowOpening } from "../window.ts";
import type { OutdoorReading } from "../outdoor.ts";
import {
  createSimDriver,
  inSyncValve,
  recordedLedger,
  simRoom,
  valveIdOf,
} from "../../test/sim/driver.ts";

const V = BUILDER_VALVE;
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_MS = BUILDER_NOW.epochMilliseconds;
const DAY_KEY_LIST: readonly SettingKey[] = Object.values(DAY_KEYS);

const OTHER_DAY: ResolvedDay = points("00:00/16 07:00/21 23:00/16");
const THIRD_DAY: ResolvedDay = points("00:00/18");
const SENSOR: SensorRef = { ref: "ha:sensor.hall", weight: 1 };
const SENSOR_ID = "ha:sensor.hall";
const SENSOR_2: SensorRef = { ref: "ha:sensor.living", weight: 1 };
const SENSOR_2_ID = "ha:sensor.living";

/** The seven days, each holding `day`. */
function sevenDays(day: ResolvedDay): SettingValues {
  return Object.fromEntries(DAY_KEY_LIST.map((key) => [key, day]));
}

/**
 * What a TRVZB holds when it equals the desired values of a room without sensors on its schedule:
 * frost protection 7, auto, and setpoint 20 (the builder week's value in force at noon: a TRVZB in
 * `auto` shows the point in force).
 */
const EQUAL: SettingValues = {
  ...sevenDays(BUILDER_DAY),
  sensor_source: "internal",
  ...BUILDER_THERMOSTAT,
  setpoint: 20,
};
/**
 * The same for a TRV-ZBT, active group 3, at setpoint 17: a value of its week, not the one in
 * force, which a TRV-ZBT in `auto` holds (M15) and which matches on its schedule.
 */
const EQUAL_ZBT: SettingValues = { ...EQUAL, setpoint: 17, active_group: 3 };

// World helpers ---------------------------------------------------------------------------------

function atTime(nowMs: number): Temporal.ZonedDateTime {
  return Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(BUILDER_NOW.timeZoneId);
}

function nowOf(world: World): number {
  return world.now.epochMilliseconds;
}

function later(world: World, ms: number): World {
  return { ...world, now: atTime(nowOf(world) + ms) };
}

/** The world after `result`, `ms` later, with the tick's memory and thermostat state. */
function next(world: World, result: TickResult, ms: number): World {
  return later({ ...world, memory: result.memory, thermostats: result.thermostats }, ms);
}

function viewOf(world: World, valveId = V): DeviceView {
  const view = world.devices.get(valveId);
  if (view === undefined) throw new Error(`no view for ${valveId}`);
  return view;
}

function stateOf(world: World, valveId = V): DeviceState {
  const state = viewOf(world, valveId).state;
  if (state === undefined) throw new Error(`no state for ${valveId}`);
  return state;
}

function withView(world: World, view: DeviceView | undefined, valveId = V): World {
  const devices = new Map(world.devices);
  if (view === undefined) devices.delete(valveId);
  else devices.set(valveId, view);
  return { ...world, devices };
}

function withState(world: World, state: DeviceState | undefined, valveId = V): World {
  return withView(world, { ...viewOf(world, valveId), state }, valveId);
}

function withValues(world: World, values: SettingValues, valveId = V): World {
  const state = stateOf(world, valveId);
  return withState(world, { ...state, values: { ...state.values, ...values } }, valveId);
}

function withSpec(world: World, spec: ValveSpec, valveId = V): World {
  return withView(world, { ...viewOf(world, valveId), spec }, valveId);
}

function vmOf(world: World | TickResult, valveId = V): ValveMemory {
  const vm = world.memory.valves.get(valveId);
  if (vm === undefined) throw new Error(`no memory for ${valveId}`);
  return vm;
}

function withVm(world: World, vm: ValveMemory, valveId = V): World {
  const valves = new Map(world.memory.valves);
  valves.set(valveId, vm);
  return { ...world, memory: { ...world.memory, valves } };
}

function updateVm(world: World, update: (vm: ValveMemory) => ValveMemory, valveId = V): World {
  return withVm(world, update(vmOf(world, valveId)), valveId);
}

function storedOf(world: World): NonNullable<World["stored"]> {
  if (world.stored === undefined) throw new Error("no stored config");
  return world.stored;
}

function held(world: World): World {
  const stored = storedOf(world);
  const settings = { ...stored.config.settings, holdWrites: true };
  return { ...world, stored: { ...stored, config: { ...stored.config, settings } } };
}

/**
 * The world's resolved rooms, changed by `update`: entries and a live house that hold them, and
 * the saved membership equal to the house's.
 */
function withRooms(world: World, update: (rooms: readonly Room[]) => readonly Room[]): World {
  const stored = storedOf(world);
  const rooms = update(roomsOf(world.configState, stored, world.house) ?? []);
  const house = liveHouse(rooms);
  return {
    ...world,
    stored: {
      ...stored,
      config: { ...stored.config, rooms: entriesOf(rooms) },
      membership: house.kind === "live" ? house.membership : undefined,
    },
    house,
  };
}

/** Each valve's membership in the world, over the rooms of its house. */
function kindsIn(world: World): ReadonlyMap<string, Membership> {
  const rooms = roomsOf(world.configState, world.stored, world.house);
  return memberships(world.configState, world.stored, world.ledger, rooms, world.house.kind);
}

/** Each valve's membership once the tick's reconcile has joined and released. */
function reconciledKinds(world: World): ReadonlyMap<string, Membership> {
  const reconciled = reconcile(world);
  return kindsIn({ ...world, stored: reconciled.stored, ledger: reconciled.ledger });
}

/**
 * The valve leaves its room and is put in `releasing`, ordered at `orderedAt`. Its expectation is
 * gone, as the tick that saw the release dropped it (R16).
 */
function released(world: World, orderedAt = nowOf(world), valveId = V): World {
  const removed = withRooms(withExpectation(world, undefined, valveId), (rooms) =>
    rooms.map((room) => ({ ...room, valves: room.valves.filter((v) => v.valveId !== valveId) })),
  );
  const stored = storedOf(removed);
  const releasing = new Map(stored.releasing);
  releasing.set(valveId, orderedAt);
  return { ...removed, stored: { ...stored, releasing } };
}

/** The valve goes back into the builder room and leaves `releasing`. */
function readded(world: World, valveId = V): World {
  const added = withRooms(world, (rooms) =>
    rooms.map((room) =>
      room.id === BUILDER_ROOM ? { ...room, valves: [...room.valves, { valveId }] } : room,
    ),
  );
  const stored = storedOf(added);
  const releasing = new Map(stored.releasing);
  releasing.delete(valveId);
  return { ...added, stored: { ...stored, releasing } };
}

function reading(value: number | undefined, seenAgoMs = 0, nowMs = NOW_MS): SensorReading {
  return {
    sensorId: SENSOR_ID,
    value,
    seenAt: value === undefined ? undefined : nowMs - seenAgoMs,
    pending: false,
  };
}

function withSensor(world: World, value: SensorReading, id = SENSOR_ID): World {
  const sensors = new Map(world.sensors);
  sensors.set(id, { ...value, sensorId: id });
  return { ...world, sensors };
}

function freshReading(world: World, value: number): SensorReading {
  return reading(value, 0, nowOf(world));
}

function staleReading(world: World): SensorReading {
  return reading(19, DEFAULT_SETTINGS.sensorStaleAfterMs + HOUR_MS, nowOf(world));
}

const PENDING_READING: SensorReading = {
  sensorId: SENSOR_ID,
  value: undefined,
  seenAt: undefined,
  pending: true,
};

let tokenCount = 0;

/** Delivers a heard message from the valve at `atMs` (the world's now by default). */
function hear(world: World, values: SettingValues = {}, atMs = nowOf(world), valveId = V): World {
  tokenCount += 1;
  const specs = new Map<string, ValveSpec>();
  for (const [id, view] of world.devices) if (view.spec !== undefined) specs.set(id, view.spec);
  const states = new Map<string, DeviceState>();
  for (const [id, view] of world.devices) if (view.state !== undefined) states.set(id, view.state);
  const event: Event = {
    kind: "device_message",
    deviceId: valveId,
    decoded: { values, readings: EMPTY_READINGS, groupDays: false },
    lifeToken: `h${String(tokenCount)}`,
  };
  const inbox = applyEvent({ states, memory: world.memory }, event, specs, atMs);
  const view = viewOf(world, valveId);
  return withView(
    { ...world, memory: inbox.memory },
    { ...view, state: inbox.states.get(valveId) },
    valveId,
  );
}

/** Ticks `rounds` times, `stepMs` apart, answering each write with a heard message. */
function drive(world: World, rounds: number, stepMs: number): [World, Effect[]] {
  let current = world;
  const all: Effect[] = [];
  for (let i = 0; i < rounds; i++) {
    const result = tick(current);
    all.push(...result.effects);
    current = { ...current, memory: result.memory, thermostats: result.thermostats };
    for (const effect of result.effects) {
      if (effect.kind === "publish" || effect.kind === "refresh") {
        const values = effect.kind === "publish" ? effect.values : {};
        current = hear(current, values, nowOf(current) + SECOND_MS, effect.valveId);
      }
    }
    current = later(current, stepMs);
  }
  return [current, all];
}

function valveEffects(result: TickResult, valveId = V): readonly Effect[] {
  return result.effects.filter((e) => "valveId" in e && e.valveId === valveId);
}

/**
 * The effects without the thermostat saves and the notices of plan 4b: the first sight of a problem
 * saves its notice entry, which the tests about other effects do not look at.
 */
function ownEffects(result: TickResult): readonly Effect[] {
  return result.effects.filter((e) => e.kind !== "saveThermostats" && !e.kind.startsWith("notice"));
}

function kindsOf(effects: readonly Effect[]): readonly string[] {
  return effects.map((e) => e.kind);
}

function publishes(effects: readonly Effect[]): readonly SettingValues[] {
  return effects.flatMap((e) => (e.kind === "publish" ? [e.values] : []));
}

function problemsOf(result: TickResult, kind: ProblemKind): readonly Problem[] {
  return result.problems.filter((p) => p.kind === kind);
}

function statusOf(result: TickResult, valveId = V): ValveStatus {
  for (const room of result.rooms.values()) {
    const found = room.valves.find((v) => v.valveId === valveId);
    if (found !== undefined) return found;
  }
  throw new Error(`no status for ${valveId}`);
}

function saves(result: TickResult): readonly Effect[] {
  return result.effects.filter(
    (e) => e.kind === "saveLedger" || e.kind === "writeOriginalsCopy" || e.kind === "saveConfig",
  );
}

/** Tokens the valve holds at `nowMs`, refill included. */
function tokensAt(vm: ValveMemory, nowMs: number): number {
  return Math.min(BUCKET, vm.tokens + Math.max(0, nowMs - vm.tokensAt) / REFILL_MS);
}

/** A spec whose groups are all unreadable. */
function unreadable(spec: ValveSpec): ValveSpec {
  return { ...spec, groups: spec.groups.map((g) => ({ ...g, readable: false })) };
}

const SETPOINT_SPEC: ValveSpec = { ...makeSpec("trvzb"), activation: "setpoint" };
/** A TRV-ZBT that writes the setpoint after a schedule change; its schedule is write-only. */
const ZBT_SETPOINT_SPEC: ValveSpec = { ...makeSpec("trv_zbt"), activation: "setpoint" };

/** The world with the room's schedule set to `day` on every weekday. */
function withWeekDay(world: World, day: ResolvedDay): World {
  const stored = storedOf(world);
  const week = weekOf(day.map((p) => ({ ...p, preset: undefined })));
  const config = {
    ...stored.config,
    schedules: [
      {
        id: BUILDER_SCHEDULE,
        name: "Other",
        defaultWeek: week,
        seasons: {},
        houseModes: {},
        childLock: undefined,
      },
    ],
  };
  return { ...world, stored: { ...stored, config } };
}

/** The world's config without schedules: nothing joins or is released. */
function withoutSchedules(world: World): World {
  const stored = storedOf(world);
  const config = { ...stored.config, schedules: [], defaultScheduleId: undefined };
  return { ...world, stored: { ...stored, config } };
}

/** A schedule group memory with no write recorded for the desired value the tick will note. */
function neverWritten(vm: ValveMemory): ValveMemory {
  return noteDesired(vm, "schedule", "never written");
}

/** A managed TRVZB showing `EQUAL`, settled: no marks. */
function equalWorld(): World {
  return settled(makeManaged({ state: makeState({ values: EQUAL }) }));
}

/** A managed TRVZB in a room with one fresh sensor at 20 °C, settled, so it is being fed. */
function fedWorld(values: SettingValues = EQUAL, readings: Partial<Readings> = {}): World {
  const base = makeManaged({ sensors: [SENSOR], state: makeState({ values, readings }) });
  return settled(withSensor(base, reading(20)));
}

/** `fedWorld` with the room 1 °C warmer at its now, so a push is due. */
function warmer(world: World): World {
  return withSensor(world, freshReading(world, 21));
}

// Candidates helpers ---------------------------------------------------------------------------

const TRVZB = makeSpec("trvzb");
const C0 = NOW_MS - HOUR_MS;

function want(values: SettingValues): Desired {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { value, reason: "schedule" }]),
  );
}

/** A valve memory with no mark, built at `C0`. */
function unmarkedVm(spec: ValveSpec): ValveMemory {
  let vm = newValveMemory(spec, C0);
  vm = chargeAsk(vm, spec, C0);
  vm = charge(vm, "schedule", C0, true);
  const event: Event = {
    kind: "device_message",
    deviceId: V,
    decoded: { values: {}, readings: EMPTY_READINGS, groupDays: false },
    lifeToken: "t1",
  };
  const inbox = applyEvent(
    {
      states: new Map([[V, makeState({ nowMs: C0 })]]),
      memory: { ...EMPTY_MEMORY, valves: new Map([[V, vm]]) },
    },
    event,
    new Map([[V, spec]]),
    C0 + SECOND_MS,
  );
  const result = inbox.memory.valves.get(V);
  if (result === undefined) throw new Error("no memory");
  return result;
}

function heardAt(at: number | undefined, values: SettingValues = EQUAL): DeviceState {
  return { ...makeState({ values }), heardAt: at };
}

// Arbitrary worlds -------------------------------------------------------------------------------

const GROUP_LIST: readonly Group[] = ["schedule", "active_group", "sensor_source"];

const EXTRA_IDS: readonly string[] = ["z2m:0x00000000000000aa", "z2m:0x00000000000000bb", "zz:1"];

const arbDayValue: fc.Arbitrary<SettingValue> = fc.constantFrom(BUILDER_DAY, OTHER_DAY, THIRD_DAY);

const arbValues: fc.Arbitrary<SettingValues> = fc.record(
  {
    ...Object.fromEntries(DAY_KEY_LIST.map((key) => [key, arbDayValue])),
    active_group: fc.integer({ min: 1, max: 3 }),
    sensor_source: fc.constantFrom("internal", "external"),
  } as Record<SettingKey, fc.Arbitrary<SettingValue>>,
  { requiredKeys: [] },
);

const arbReadings: fc.Arbitrary<Readings> = fc.record({
  mode: fc.option(fc.constantFrom("off", "auto", "heat"), { nil: undefined }),
  setpoint: fc.option(
    fc.integer({ min: 8, max: 60 }).map((n) => n / 2),
    { nil: undefined },
  ),
  localTemperature: fc.constant(undefined),
  running: fc.option(fc.boolean(), { nil: undefined }),
  battery: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
  feedLost: fc.option(fc.boolean(), { nil: undefined }),
  editGroup: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
});

const arbAgo = fc.integer({ min: -MINUTE_MS, max: 30 * HOUR_MS });
/** Mostly recent, so most valves are live and can be written to. */
const arbRecentAgo = fc.oneof(
  { arbitrary: fc.integer({ min: 0, max: HOUR_MS }), weight: 4 },
  { arbitrary: arbAgo, weight: 1 },
);

const arbState: fc.Arbitrary<DeviceState | undefined> = fc.option(
  fc
    .record({
      values: arbValues,
      readings: arbReadings,
      lifeToken: fc.constantFrom("t0", "t0", "t1", undefined),
      heardAgo: fc.option(arbRecentAgo, { nil: undefined, freq: 3 }),
      messageAgo: fc.option(arbRecentAgo, { nil: undefined, freq: 4 }),
      sinceAgo: arbRecentAgo,
      editGroupChangedAgo: fc.option(arbRecentAgo, { nil: undefined, freq: 4 }),
    })
    .map((s): DeviceState => ({
      values: s.values,
      readings: s.readings,
      lifeToken: s.lifeToken,
      heardAt: s.heardAgo === undefined ? undefined : NOW_MS - s.heardAgo,
      messageAt: s.messageAgo === undefined ? undefined : NOW_MS - s.messageAgo,
      since: NOW_MS - s.sinceAgo,
      editGroupChangedAt:
        s.editGroupChangedAgo === undefined ? undefined : NOW_MS - s.editGroupChangedAgo,
    })),
  { nil: undefined },
);

const SPECS: readonly ValveSpec[] = [
  makeSpec("trvzb"),
  makeSpec("trv_zbt"),
  TRV_ZBT_SPEC,
  unreadable(makeSpec("trv_zbt")),
  { ...makeSpec("trvzb"), feedWhenOff: true },
];

const arbView: fc.Arbitrary<DeviceView | undefined> = fc.option(
  fc.record({
    name: fc.constant("valve"),
    spec: fc.oneof({ arbitrary: fc.constantFrom(...SPECS), weight: 9 }, fc.constant(undefined)),
    usable: fc.oneof({ arbitrary: fc.constant(true), weight: 9 }, fc.constant(false)),
    state: arbState,
  }),
  { nil: undefined, freq: 10 },
);

const arbOriginal = fc.record(
  {
    active_group: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
    sensor_source: fc.option(fc.constantFrom("internal", "external"), { nil: null }),
  },
  { requiredKeys: [] },
);

const arbReading = (id: string): fc.Arbitrary<SensorReading> =>
  fc.record({
    sensorId: fc.constant(id),
    value: fc.option(
      fc.integer({ min: -400, max: 1200 }).map((n) => n / 10),
      { nil: undefined },
    ),
    seenAt: fc.option(
      arbAgo.map((ago) => NOW_MS - ago),
      { nil: undefined },
    ),
    pending: fc.boolean(),
  });

type Run = Readonly<{ world: World; steps: readonly number[] }>;

/** Each area of the config's entries, plus one without an entry, holding 1 to 3 valves. */
const arbAreas = (config: Config): fc.Arbitrary<Readonly<Record<string, readonly string[]>>> =>
  fc
    .array(fc.integer({ min: 1, max: 3 }), {
      minLength: config.rooms.size + 1,
      maxLength: config.rooms.size + 1,
    })
    .map((counts) => {
      let next = 1;
      const areas = [...config.rooms.keys(), "no_entry"];
      return Object.fromEntries(
        areas.map((areaId, i) => [
          areaId,
          Array.from(
            { length: counts[i] ?? 1 },
            () => `z2m:0x${(next++).toString(16).padStart(16, "0")}`,
          ),
        ]),
      );
    });

const arbRun: fc.Arbitrary<Run> = arbConfig.chain((config) =>
  arbAreas(config).chain((areas) => {
    const roomValves = Object.values(areas).flat();
    const ids = [...roomValves, ...EXTRA_IDS];
    const sensorIds = [
      ...new Set([...config.rooms.values()].flatMap((entry) => entry.sensors.map((s) => s.ref))),
    ];
    const membership = makeMembership(areas);
    const arbHouse: fc.Arbitrary<HouseInput> = fc.oneof(
      { arbitrary: fc.constant<HouseInput>({ kind: "live", membership, notInHa: [] }), weight: 6 },
      fc.constantFrom<HouseInput>(
        { kind: "frozen", membership, reason: "link_down" },
        { kind: "frozen", membership: undefined, reason: "not_loaded" },
        { kind: "unlinked" },
      ),
    );
    return fc
      .record({
        house: arbHouse,
        configState: fc.oneof(
          { arbitrary: fc.constant<ConfigState>("ok"), weight: 8 },
          fc.constantFrom<ConfigState>("empty", "unreadable"),
        ),
        hasStored: fc.oneof({ arbitrary: fc.constant(true), weight: 9 }, fc.constant(false)),
        ledgerReadable: fc.oneof({ arbitrary: fc.constant(true), weight: 9 }, fc.constant(false)),
        recorded: fc.subarray(ids),
        originals: fc.array(arbOriginal, { minLength: ids.length, maxLength: ids.length }),
        releasing: fc.subarray(ids),
        releasingAgo: fc.array(fc.integer({ min: 0, max: 10 * HOUR_MS }), {
          minLength: ids.length,
          maxLength: ids.length,
        }),
        views: fc.array(arbView, { minLength: ids.length, maxLength: ids.length }),
        z2m: fc.oneof(
          { arbitrary: fc.constant(true), weight: 9 },
          fc.constantFrom(false, undefined),
        ),
        ha: fc.option(fc.boolean(), { nil: undefined }),
        fault: fc.oneof(
          { arbitrary: fc.constant(undefined), weight: 9 },
          fc.constant("another_instance"),
        ),
        readings: fc.tuple(...sensorIds.map((id) => fc.option(arbReading(id), { nil: undefined }))),
        unobservable: fc.subarray(sensorIds),
        hold: fc.constantFrom(false, false, true),
        marks: fc.array(fc.tuple(fc.nat(ids.length), fc.constantFrom<Group>(...GROUP_LIST)), {
          maxLength: 4,
        }),
        steps: fc.array(
          fc.oneof(
            fc.integer({ min: 0, max: 5 * MINUTE_MS }),
            fc.integer({ min: 0, max: 3 * HOUR_MS }),
          ),
          { minLength: 1, maxLength: 6 },
        ),
      })
      .map((r): Run => {
        const ledgerBase = r.recorded.reduce<Ledger>(
          (ledger, id) =>
            withRecord(ledger, {
              valveId: id,
              profile: "any",
              adoptedAt: NOW_MS - HOUR_MS,
              originals: r.originals[ids.indexOf(id)] ?? {},
            }),
          EMPTY_LEDGER,
        );
        const devices = new Map<string, DeviceView>();
        ids.forEach((id, i) => {
          const view = r.views[i];
          if (view !== undefined) devices.set(id, view);
        });
        const links: Record<string, boolean> = {};
        if (r.z2m !== undefined) links.z2m = r.z2m;
        if (r.ha !== undefined) links.ha = r.ha;
        const sensors = new Map<string, SensorReading>();
        for (const reading of r.readings)
          if (reading !== undefined) sensors.set(reading.sensorId, reading);
        let memory = {
          valves: new Map<string, ValveMemory>(),
          rooms: new Map(),
          trails: new Map(),
          heat: EMPTY_MEMORY.heat,
          health: EMPTY_MEMORY.health,
          unseenSince: undefined,
        };
        for (const [index, group] of r.marks) {
          const id = ids[index];
          const spec = id === undefined ? undefined : devices.get(id)?.spec;
          if (id === undefined || spec === undefined) continue;
          const vm = memory.valves.get(id) ?? newValveMemory(spec, NOW_MS - HOUR_MS);
          memory.valves.set(id, mark(vm, [group], NOW_MS - 30 * MINUTE_MS));
        }
        memory = { ...memory };
        const settings = { ...config.settings, holdWrites: r.hold };
        const world: World = {
          configState: r.configState,
          stored: r.hasStored
            ? {
                ...FRESH_STORED,
                config: { ...config, settings },
                revision: 3,
                releasing: new Map(
                  r.releasing.map((id) => [id, NOW_MS - (r.releasingAgo[ids.indexOf(id)] ?? 0)]),
                ),
              }
            : undefined,
          house: r.house,
          ledger: r.ledgerReadable ? ledgerBase : undefined,
          devices,
          links,
          transportFaults: r.fault === undefined ? {} : { z2m: r.fault },
          deviceLists: { z2m: new Set(devices.keys()) },
          sensors,
          unobservableSensors: new Set(r.unobservable),
          contacts: new Map(),
          contactBatteries: new Map(),
          memory,
          buckets: undefined,
          now: BUILDER_NOW,
          thermostats: EMPTY_THERMOSTAT_STATE,
          outdoor: undefined,
          presence: undefined,
          calendar: undefined,
          heatOutputs: new Map(),
          noticeOutcomes: [],
          notifyServices: undefined,
          startedAt: 0,
          haReloadedAt: undefined,
          runtimeProblems: [],
        };
        return { world, steps: r.steps };
      });
  }),
);

/**
 * Ticks once per step, carrying the memory, `step` ms apart, and answers each refresh and publish
 * with a heard message a second later; returns each world and its result.
 */
function runAll(world: World, steps: readonly number[]): readonly [World, TickResult][] {
  const out: [World, TickResult][] = [];
  let current = world;
  for (const step of steps) {
    const result = tick(current);
    out.push([current, result]);
    current = { ...current, memory: result.memory, thermostats: result.thermostats };
    for (const effect of result.effects) {
      if (effect.kind !== "publish" && effect.kind !== "refresh") continue;
      const values = effect.kind === "publish" ? effect.values : {};
      if (current.devices.get(effect.valveId) === undefined) continue;
      current = hear(current, values, nowOf(current) + SECOND_MS, effect.valveId);
    }
    current = later(current, Math.max(step, 2 * SECOND_MS));
  }
  return out;
}

describe("control", () => {
  describe("candidates", () => {
    const desired = want(EQUAL);
    describe("With every desired key observed equal and no marks", () => {
      it("returns nothing", () => {
        expect(candidates(TRVZB, desired, heardAt(C0), unmarkedVm(TRVZB))).toEqual([]);
      });
    });
    describe("With schedule and sensor_source both differing", () => {
      const state = heardAt(C0, {
        ...EQUAL,
        day_tue: OTHER_DAY,
        day_fri: OTHER_DAY,
        sensor_source: "external",
      });
      it("returns both, schedule first", () => {
        const result = candidates(TRVZB, desired, state, unmarkedVm(TRVZB));
        expect(result.map((s) => s.group)).toEqual(["schedule", "sensor_source"]);
      });
      it("each holds only its differing keys, with differed true and marked false", () => {
        expect(candidates(TRVZB, desired, state, unmarkedVm(TRVZB))).toEqual([
          {
            group: "schedule",
            values: { day_tue: BUILDER_DAY, day_fri: BUILDER_DAY },
            differed: true,
            marked: false,
          },
          {
            group: "sensor_source",
            values: { sensor_source: "internal" },
            differed: true,
            marked: false,
          },
        ]);
      });
    });
    describe("For the thermostat group desiring auto and 19 on a valve showing auto and 22", () => {
      it("both system_mode and setpoint are sent", () => {
        const thermostat = want({ ...EQUAL, system_mode: "auto", setpoint: 19 });
        const state = heardAt(C0, { ...EQUAL, system_mode: "auto", setpoint: 22 });
        expect(candidates(TRVZB, thermostat, state, unmarkedVm(TRVZB))).toEqual([
          {
            group: "thermostat",
            values: { system_mode: "auto", setpoint: 19 },
            differed: true,
            marked: false,
          },
        ]);
      });
    });
    describe("For the schedule group with one day differing", () => {
      it("only that day is sent", () => {
        const state = heardAt(C0, { ...EQUAL, day_thu: OTHER_DAY });
        expect(candidates(TRVZB, desired, state, unmarkedVm(TRVZB))).toEqual([
          { group: "schedule", values: { day_thu: BUILDER_DAY }, differed: true, marked: false },
        ]);
      });
    });
    describe("With a desired key that is not observed", () => {
      it("the key counts as differing", () => {
        const observed = Object.fromEntries(
          Object.entries(EQUAL).filter(([key]) => key !== "day_mon"),
        );
        const result = candidates(TRVZB, desired, heardAt(C0, observed), unmarkedVm(TRVZB));
        expect(result).toEqual([
          { group: "schedule", values: { day_mon: BUILDER_DAY }, differed: true, marked: false },
        ]);
      });
    });
    describe("With a group that has no desired key, marked or not", () => {
      it("the group is not listed", () => {
        const daysOnly = want(sevenDays(BUILDER_DAY));
        const state = heardAt(undefined, { ...EQUAL, sensor_source: "external" });
        const marked = mark(unmarkedVm(TRVZB), ["sensor_source"], C0 + MINUTE_MS);
        expect(candidates(TRVZB, daysOnly, state, unmarkedVm(TRVZB))).toEqual([]);
        expect(candidates(TRVZB, daysOnly, state, marked)).toEqual([]);
        expect(candidates(TRVZB, daysOnly, state, newValveMemory(TRVZB, C0), true)).toEqual([
          { group: "schedule", values: sevenDays(BUILDER_DAY), differed: false, marked: true },
        ]);
      });
    });
    describe("With schedule marked, values equal, and the valve heard at or after the marking", () => {
      it("schedule is listed with marked true, differed false and all seven days", () => {
        const at = C0 + MINUTE_MS;
        const vm = mark(unmarkedVm(TRVZB), ["schedule"], at);
        const expected = [
          { group: "schedule", values: sevenDays(BUILDER_DAY), differed: false, marked: true },
        ];
        expect(candidates(TRVZB, desired, heardAt(at), vm)).toEqual(expected);
        expect(candidates(TRVZB, desired, heardAt(at + 1), vm)).toEqual(expected);
      });
    });
    describe("With schedule marked, values equal, and the valve last heard before the marking, or never", () => {
      it("schedule is not listed", () => {
        const at = C0 + MINUTE_MS;
        const vm = mark(unmarkedVm(TRVZB), ["schedule"], at);
        expect(candidates(TRVZB, desired, heardAt(at - 1), vm)).toEqual([]);
        expect(candidates(TRVZB, desired, heardAt(undefined), vm)).toEqual([]);
      });
    });
    describe("With the same and anyMarkReady true", () => {
      it("schedule is listed with all seven days", () => {
        const at = C0 + MINUTE_MS;
        const vm = mark(unmarkedVm(TRVZB), ["schedule"], at);
        for (const heard of [at - 1, undefined]) {
          const result = candidates(TRVZB, desired, heardAt(heard), vm, true);
          expect(result).toEqual([
            { group: "schedule", values: sevenDays(BUILDER_DAY), differed: false, marked: true },
          ]);
        }
      });
    });
    describe("With schedule marked, the valve not heard since, and one day differing", () => {
      it("schedule is listed with marked true, differed true and all seven days", () => {
        const at = C0 + MINUTE_MS;
        const vm = mark(unmarkedVm(TRVZB), ["schedule"], at);
        const state = heardAt(at - 1, { ...EQUAL, day_wed: OTHER_DAY });
        expect(candidates(TRVZB, desired, state, vm)).toEqual([
          { group: "schedule", values: sevenDays(BUILDER_DAY), differed: true, marked: true },
        ]);
      });
    });
    describe("With sensor_source marked and its value equal", () => {
      it("sensor_source is not listed, with or without anyMarkReady", () => {
        const at = C0 + MINUTE_MS;
        const vm = mark(unmarkedVm(TRVZB), ["sensor_source"], at);
        expect(candidates(TRVZB, desired, heardAt(at + 1), vm)).toEqual([]);
        expect(candidates(TRVZB, desired, heardAt(at + 1), vm, true)).toEqual([]);
      });
    });
    describe("With sensor_source marked and its value differing", () => {
      it("sensor_source is listed with marked false", () => {
        const at = C0 + MINUTE_MS;
        const vm = mark(unmarkedVm(TRVZB), ["sensor_source"], at);
        const state = heardAt(at + 1, { ...EQUAL, sensor_source: "external" });
        expect(candidates(TRVZB, desired, state, vm)).toEqual([
          {
            group: "sensor_source",
            values: { sensor_source: "internal" },
            differed: true,
            marked: false,
          },
        ]);
      });
    });
    describe("With a schedule group whose evidence is none, no write recorded for its desired value, and the days observed equal", () => {
      it("schedule is listed with differed true, marked false and all seven days", () => {
        const zbt = makeSpec("trv_zbt");
        const vm = neverWritten(unmarkedVm(zbt));
        const result = candidates(zbt, want(EQUAL_ZBT), heardAt(C0, EQUAL_ZBT), vm);
        expect(result).toEqual([
          { group: "schedule", values: sevenDays(BUILDER_DAY), differed: true, marked: false },
        ]);
      });
    });
    describe("With a schedule group whose evidence is none, a write recorded, and the days observed differing", () => {
      it("schedule is not listed", () => {
        const zbt = makeSpec("trv_zbt");
        const state = heardAt(C0, { ...EQUAL_ZBT, ...sevenDays(OTHER_DAY) });
        expect(candidates(zbt, want(EQUAL_ZBT), state, unmarkedVm(zbt))).toEqual([]);
      });
    });
  });

  describe("isObservable", () => {
    const spec = makeSpec("trvzb");
    describe("With no DeviceView", () => {
      it("returns false", () => {
        expect(isObservable(undefined)).toBe(false);
      });
    });
    describe("With a DeviceView that has no spec", () => {
      it("returns false", () => {
        expect(isObservable({ name: "x", spec: undefined, usable: true, state: makeState() })).toBe(
          false,
        );
      });
    });
    describe("With a spec and no state", () => {
      it("returns false", () => {
        expect(isObservable({ name: "x", spec, usable: true, state: undefined })).toBe(false);
      });
    });
    describe("With a spec and a state that holds no message", () => {
      it("returns false", () => {
        expect(isObservable({ name: "x", spec, usable: true, state: newState(NOW_MS) })).toBe(
          false,
        );
      });
    });
    describe("With a spec and a state that holds a message", () => {
      it("returns true", () => {
        expect(isObservable({ name: "x", spec, usable: true, state: makeState() })).toBe(true);
      });
    });
  });

  describe("isThermostatWrite", () => {
    describe("With a publish of system_mode and a setpoint", () => {
      it("returns true", () => {
        const values = { system_mode: "heat", setpoint: 22 } as const;
        expect(isThermostatWrite({ kind: "publish", valveId: "z2m:a", values })).toBe(true);
      });
    });
    describe("With a publish of another group, a push or a refresh", () => {
      it("returns false", () => {
        const values = { frost_protection: 7 } as const;
        expect(isThermostatWrite({ kind: "publish", valveId: "z2m:a", values })).toBe(false);
        expect(isThermostatWrite({ kind: "pushTemperature", valveId: "z2m:a", celsius: 20 })).toBe(
          false,
        );
        expect(isThermostatWrite({ kind: "refresh", valveId: "z2m:a", days: false })).toBe(false);
      });
    });
  });

  describe("transportUsable", () => {
    const world = makeManaged();
    const view = viewOf(world);
    describe("With the link up, the view usable and no fault", () => {
      it("returns true", () => {
        expect(transportUsable(world, view, V)).toBe(true);
      });
    });
    describe("With the link down or missing from links", () => {
      it("returns false", () => {
        expect(transportUsable({ ...world, links: { z2m: false } }, view, V)).toBe(false);
        expect(transportUsable({ ...world, links: { ha: true } }, view, V)).toBe(false);
      });
    });
    describe("With a DeviceView whose usable is false", () => {
      it("returns false", () => {
        expect(transportUsable(world, { ...view, usable: false }, V)).toBe(false);
      });
    });
    describe("With a fault for the valve's transport", () => {
      it("returns false", () => {
        const faulty = { ...world, transportFaults: { z2m: "another_instance" } };
        expect(transportUsable(faulty, view, V)).toBe(false);
      });
    });
    describe("With a fault for another transport only", () => {
      it("returns true", () => {
        const faulty = { ...world, transportFaults: { other: "broken" } };
        expect(transportUsable(faulty, view, V)).toBe(true);
      });
    });
  });

  describe("tick", () => {
    describe("With a managed TRVZB whose observed days and source equal the desired ones, no marks, and the valve heard", () => {
      it("no effects", () => {
        expect(tick(equalWorld()).effects).toEqual([]);
      });
      it('the valve\'s sync is "in_sync"', () => {
        expect(statusOf(tick(equalWorld())).sync).toBe("in_sync");
      });
    });
    describe("With one day differing and no marks", () => {
      const world = withValues(equalWorld(), { day_tue: OTHER_DAY });
      it("one publish holding only that day", () => {
        expect(valveEffects(tick(world))).toEqual([
          { kind: "publish", valveId: V, values: { day_tue: BUILDER_DAY } },
        ]);
      });
      it("a second tick at the same instant publishes nothing more for that valve", () => {
        const first = tick(world);
        expect(valveEffects(tick({ ...world, memory: first.memory }))).toEqual([]);
      });
    });
    describe("With two days and the sensor source differing", () => {
      it("the first publish holds both days and not the source", () => {
        const world = withValues(equalWorld(), {
          day_mon: OTHER_DAY,
          day_sun: OTHER_DAY,
          sensor_source: "external",
        });
        expect(publishes(valveEffects(tick(world)))).toEqual([
          { day_mon: BUILDER_DAY, day_sun: BUILDER_DAY },
        ]);
      });
    });
    describe("With the schedule group in backoff and the sensor source differing", () => {
      it("the publish holds the sensor source", () => {
        let world = withValues(equalWorld(), { day_mon: OTHER_DAY, sensor_source: "external" });
        world = updateVm(world, (vm) =>
          charge(vm, "schedule", nowOf(world) - 30 * SECOND_MS, false),
        );
        expect(publishes(valveEffects(tick(world)))).toEqual([{ sensor_source: "internal" }]);
      });
    });
    describe("With holdWrites true, a day differing, a fresh room, no marks, and the valve heard", () => {
      const base = fedWorld({ ...EQUAL, sensor_source: "external" });
      const world = held(warmer(withValues(base, { day_thu: OTHER_DAY })));
      it("no publish, no publishSetpoint, no pushTemperature and no refresh", () => {
        // Without the hold the same world publishes and pushes.
        expect(
          kindsOf(valveEffects(tick(warmer(withValues(base, { day_thu: OTHER_DAY }))))),
        ).toEqual(["pushTemperature", "publish"]);
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it("tokens, lastWriteAt, asks, each group's writes, feedValue and feedAt are unchanged", () => {
        const before = vmOf(world);
        const after = vmOf(tick(world));
        expect(after.tokens).toBe(before.tokens);
        expect(after.tokensAt).toBe(before.tokensAt);
        expect(after.lastWriteAt).toBe(before.lastWriteAt);
        expect(after.asks).toEqual(before.asks);
        expect(after.groups.schedule?.writes).toEqual(before.groups.schedule?.writes);
        expect(after.groups.sensor_source?.writes).toEqual(before.groups.sensor_source?.writes);
        expect(after.feedValue).toBe(before.feedValue);
        expect(after.feedAt).toBe(before.feedAt);
      });
      it('the valve\'s sync is "held"', () => {
        expect(statusOf(tick(world)).sync).toBe("held");
      });
    });
    describe("With holdWrites true and sensor_source marked and not yet asked", () => {
      const base = equalWorld();
      const world = held(updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base))));
      it("one refresh and no other effect for the valve", () => {
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
      it("one token is taken, asks holds now, and the mark has askedAt now", () => {
        const before = vmOf(world);
        const after = vmOf(tick(world));
        expect(after.tokens).toBeCloseTo(tokensAt(before, nowOf(world)) - 1);
        expect(after.asks).toContain(nowOf(world));
        expect(after.groups.sensor_source?.mark?.askedAt).toBe(nowOf(world));
      });
      it('the valve\'s sync is "held"', () => {
        expect(statusOf(tick(world)).sync).toBe("held");
      });
    });
    describe("With holdWrites true, schedule marked, and the valve heard at or after the marking", () => {
      const base = equalWorld();
      const marked = updateVm(base, (vm) => mark(vm, ["schedule"], nowOf(base) - MINUTE_MS));
      const world = held(hear(marked, {}, nowOf(base) - 30 * SECOND_MS));
      it("no publish and no refresh", () => {
        // Without the hold the same world publishes the seven days.
        expect(kindsOf(valveEffects(tick(hear(marked, {}, nowOf(base) - 30 * SECOND_MS))))).toEqual(
          ["publish"],
        );
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it("the mark has no writtenAt and no token is taken", () => {
        const before = vmOf(world);
        const after = vmOf(tick(world));
        expect(after.groups.schedule?.mark).toBeDefined();
        expect(after.groups.schedule?.mark?.writtenAt).toBeUndefined();
        expect(after.tokens).toBe(before.tokens);
      });
    });
    describe("With holdWrites true, a valve that was being fed, and a room that turned stale", () => {
      it('the feed memory is not cleared and "internal" is not published', () => {
        const base = fedWorld({ ...EQUAL, sensor_source: "external" });
        const world = held(withSensor(base, staleReading(base)));
        const before = vmOf(world);
        const result = tick(world);
        expect(before.feedAt).toBeDefined();
        expect(vmOf(result).feedAt).toBe(before.feedAt);
        expect(vmOf(result).feedValue).toBe(before.feedValue);
        expect(publishes(valveEffects(result))).toEqual([]);
      });
    });
    describe("With the valve's transport link down", () => {
      const base = fedWorld();
      const busy = updateVm(warmer(withValues(base, { day_sat: OTHER_DAY })), (vm) =>
        mark(vm, ["sensor_source"], nowOf(base)),
      );
      const world = { ...busy, links: { z2m: false } };
      it("no publish, no pushTemperature and no refresh", () => {
        expect(valveEffects(tick(busy)).length).toBeGreaterThan(0);
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it('the valve\'s sync is "unverified"', () => {
        expect(statusOf(tick(world)).sync).toBe("unverified");
      });
      it('one link_down problem whose subject id is "z2m"', () => {
        const found = problemsOf(tick(world), "link_down");
        expect(found).toHaveLength(1);
        expect(found[0]?.subject.id).toBe("z2m");
      });
      it("no valve_silent problem, even for a valve last heard 3 h ago", () => {
        const old = withState(world, { ...stateOf(world), heardAt: nowOf(world) - 3 * HOUR_MS });
        expect(problemsOf(tick(old), "valve_silent")).toEqual([]);
        expect(problemsOf(tick({ ...old, links: { z2m: true } }), "valve_silent")).toHaveLength(1);
      });
    });
    describe("With the valve's transport missing from links", () => {
      const world = { ...withValues(equalWorld(), { day_sat: OTHER_DAY }), links: {} };
      it("no effects for the valve", () => {
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it("no link_down problem", () => {
        expect(problemsOf(tick(world), "link_down")).toEqual([]);
      });
    });
    describe("With links holding ha false and z2m true", () => {
      const world = {
        ...withValues(equalWorld(), { day_sat: OTHER_DAY }),
        links: { ha: false, z2m: true },
      };
      it('a link_down problem whose subject id is "ha"', () => {
        expect(problemsOf(tick(world), "link_down").map((p) => p.subject.id)).toEqual(["ha"]);
      });
      it("the valve is still written to", () => {
        expect(kindsOf(valveEffects(tick(world)))).toEqual(["publish"]);
      });
    });
    describe("With everything equal, no marks, and the valve not heard since the start", () => {
      it('no effects and the valve\'s sync is "unverified"', () => {
        const base = equalWorld();
        const world = withState(base, { ...stateOf(base), heardAt: undefined, since: nowOf(base) });
        const result = tick(world);
        expect(result.effects).toEqual([]);
        expect(statusOf(result).sync).toBe("unverified");
      });
    });
    describe("With a silent valve", () => {
      const base = fedWorld();
      const busy = updateVm(warmer(withValues(base, { day_sat: OTHER_DAY })), (vm) =>
        mark(vm, ["sensor_source"], nowOf(base)),
      );
      const world = withState(busy, { ...stateOf(busy), heardAt: nowOf(busy) - 3 * HOUR_MS });
      it("no publish, no pushTemperature and no refresh", () => {
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it("a valve_silent problem", () => {
        expect(problemsOf(tick(world), "valve_silent").map((p) => p.subject.id)).toEqual([V]);
      });
    });
    describe("With a fault for the valve's transport in transportFaults, the DeviceView's usable still true", () => {
      const busy = updateVm(withValues(equalWorld(), { day_sat: OTHER_DAY }), (vm) =>
        mark(vm, ["sensor_source"], NOW_MS),
      );
      const world = { ...busy, transportFaults: { z2m: "another_instance" } };
      it("no publish and no refresh", () => {
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it("one transport_unusable problem for the transport, with the fault as its reason", () => {
        const found = problemsOf(tick(world), "transport_unusable");
        expect(found).toHaveLength(1);
        expect(found[0]?.subject.id).toBe("z2m");
        expect(found[0]?.data.reason).toBe("another_instance");
      });
    });
    describe("With a DeviceView whose usable is false and no entry in transportFaults", () => {
      it("no publish and no refresh", () => {
        const busy = updateVm(withValues(equalWorld(), { day_sat: OTHER_DAY }), (vm) =>
          mark(vm, ["sensor_source"], NOW_MS),
        );
        const world = withView(busy, { ...viewOf(busy), usable: false });
        expect(valveEffects(tick(world))).toEqual([]);
      });
    });
    describe("With a managed valve unknown to its transport", () => {
      const world = withView(makeManaged(), undefined);
      it("no effects for it and a valve_unsupported problem", () => {
        const result = tick(world);
        expect(ownEffects(result)).toEqual([]);
        expect(problemsOf(result, "valve_unsupported").map((p) => p.subject.id)).toEqual([V]);
      });
      it("no ValveMemory is created for it", () => {
        expect(tick(world).memory.valves.has(V)).toBe(false);
      });
    });
    describe("With a managed valve that has no DeviceView while its transport's link is down", () => {
      it("no valve_unsupported problem", () => {
        const world = { ...withView(makeManaged(), undefined), links: { z2m: false } };
        expect(problemsOf(tick(world), "valve_unsupported")).toEqual([]);
      });
    });
    describe("With a releasing valve that has no DeviceView", () => {
      it("no effects for it and it is never finished", () => {
        const base = released(equalWorld());
        const world = withView(hear(base, {}, nowOf(base) + MINUTE_MS), undefined);
        for (const offset of [0, RELEASE_HOLD_MS + MINUTE_MS, 2 * RELEASE_HOLD_MS]) {
          expect(tick(later(world, offset)).effects).toEqual([]);
        }
      });
    });
    describe("With membership pending / orphan / frozen", () => {
      it("no effects for the valve and its problem is raised", () => {
        const base = withValues(equalWorld(), { day_sat: OTHER_DAY });
        // Its sensor source is not observed, so it cannot join and stays pending.
        const values = { ...sevenDays(BUILDER_DAY), day_sat: OTHER_DAY };
        const unjoinable = withState(base, { ...stateOf(base), values });
        const cases: readonly [World, ProblemKind][] = [
          [{ ...unjoinable, ledger: EMPTY_LEDGER }, "valve_pending"],
          // Without a schedule a valve in no room is not released: it stays an orphan.
          [withoutSchedules(withRooms(base, () => [])), "valve_orphan"],
          [{ ...base, ledger: undefined }, "ledger_unreadable"],
        ];
        for (const [world, kind] of cases) {
          const result = tick(world);
          expect(valveEffects(result)).toEqual([]);
          expect(problemsOf(result, kind)).toHaveLength(1);
        }
      });
    });
    describe('With config state "unreadable" and ledger records', () => {
      it("no effects at all and a config_unreadable problem", () => {
        const world = { ...equalWorld(), configState: "unreadable" as const, stored: undefined };
        const result = tick(world);
        expect(ownEffects(result)).toEqual([]);
        expect(problemsOf(result, "config_unreadable")).toHaveLength(1);
      });
    });
    describe("With the ledger unreadable", () => {
      it("no effects at all and a ledger_unreadable problem", () => {
        const world = { ...withValues(equalWorld(), { day_sat: OTHER_DAY }), ledger: undefined };
        const result = tick(world);
        expect(ownEffects(result)).toEqual([]);
        expect(problemsOf(result, "ledger_unreadable")).toHaveLength(1);
      });
    });
    describe('With config state "empty", an empty ledger and every link up', () => {
      it("no effects and no problems", () => {
        const world = makeWorld({
          configState: "empty",
          stored: undefined,
          links: { z2m: true, ha: true },
        });
        const result = tick(world);
        expect(result.effects).toEqual([]);
        expect(result.problems).toEqual([]);
      });
    });
    describe("With a managed valve whose DeviceView disappears for one tick", () => {
      it("its ValveMemory and marks are kept", () => {
        const base = equalWorld();
        const marked = updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base)));
        const result = tick(withView(marked, undefined));
        expect(vmOf(result)).toEqual(vmOf(marked));
        expect(vmOf(result).groups.sensor_source?.mark).toBeDefined();
      });
    });
    describe("With a valve that is no longer managed or releasing", () => {
      it("the returned memory holds no ValveMemory for it", () => {
        const world = { ...withRooms(equalWorld(), () => []), ledger: EMPTY_LEDGER };
        expect(tick(world).memory.valves.has(V)).toBe(false);
      });
    });
    describe("With a TRV-ZBT whose schedule has never been written, and no marks", () => {
      it("a publish of the seven days and no active_group", () => {
        const values = { ...EQUAL_ZBT, active_group: 1 };
        const base = settled(makeManaged({ model: "trv_zbt", state: makeState({ values }) }));
        const world = updateVm(base, neverWritten);
        expect(vmOf(world).groups.schedule?.mark).toBeUndefined();
        expect(publishes(valveEffects(tick(world)))).toEqual([sevenDays(BUILDER_DAY)]);
      });
    });
    describe("With a TRV-ZBT whose schedule was written and heard since, active group 1, and no marks", () => {
      it("a publish of active_group 3", () => {
        const values = { ...EQUAL_ZBT, active_group: 1 };
        const base = settled(makeManaged({ model: "trv_zbt", state: makeState({ values }) }));
        const first = tick(updateVm(base, neverWritten));
        expect(publishes(valveEffects(first))).toEqual([sevenDays(BUILDER_DAY)]);
        const heard = hear(
          { ...base, memory: first.memory },
          sevenDays(OTHER_DAY),
          nowOf(base) + SECOND_MS,
        );
        const world = later(heard, 3 * SECOND_MS);
        expect(publishes(valveEffects(tick(world)))).toEqual([{ active_group: 3 }]);
      });
    });
    describe("With a TRV-ZBT in sync and the room's week then changed", () => {
      it("a publish of the seven days of the new week", () => {
        const base = settled(
          makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) }),
        );
        expect(valveEffects(tick(base))).toEqual([]);
        const world = withWeekDay(base, OTHER_DAY);
        expect(publishes(valveEffects(tick(world)))).toEqual([sevenDays(OTHER_DAY)]);
      });
    });
    describe("With a TRV-ZBT whose state holds day keys that differ from the desired week", () => {
      it("no publish of days: the observed days are not compared", () => {
        const base = settled(
          makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) }),
        );
        const world = withValues(base, sevenDays(OTHER_DAY));
        expect(publishes(valveEffects(tick(world)))).toEqual([]);
      });
    });
    describe("With a TRV-ZBT whose schedule is marked and in backoff and whose active group is 1", () => {
      it("no publish of active_group", () => {
        const values = { ...EQUAL_ZBT, active_group: 1 };
        const base = settled(makeManaged({ model: "trv_zbt", state: makeState({ values }) }));
        const t = nowOf(base);
        let world = updateVm(base, (vm) => mark(vm, ["schedule"], t - 2 * MINUTE_MS));
        world = hear(world, {}, t - 90 * SECOND_MS);
        world = updateVm(world, (vm) => charge(vm, "schedule", t - 30 * SECOND_MS, true));
        expect(publishes(valveEffects(tick(world)))).toEqual([]);
      });
    });
  });

  describe("tick — a valve that is not observable", () => {
    describe("With a managed valve whose DeviceView has a spec and no state", () => {
      const world = withState(makeManaged(), undefined);
      it("one refresh for the valve and no other effect for it", () => {
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
      it("a ValveMemory is created with every group marked", () => {
        const vm = vmOf(tick(world));
        expect(vm.groups.schedule?.mark).toBeDefined();
        expect(vm.groups.sensor_source?.mark).toBeDefined();
      });
      it("one token is taken, asks holds now, and every readable group's mark has askedAt now", () => {
        const vm = vmOf(tick(world));
        expect(vm.tokens).toBe(START_TOKENS - 1);
        expect(vm.asks).toEqual([NOW_MS]);
        expect(vm.groups.sensor_source?.mark?.askedAt).toBe(NOW_MS);
        expect(vm.groups.schedule?.mark?.askedAt).toBeUndefined();
      });
      it('the valve\'s sync is "unverified"', () => {
        expect(statusOf(tick(world)).sync).toBe("unverified");
      });
    });
    describe("With days differing, a fresh room and no message from the valve since the start", () => {
      it("one refresh and no publish or pushTemperature", () => {
        const base = makeManaged({ sensors: [SENSOR] });
        const state = { ...newState(NOW_MS), values: { day_mon: OTHER_DAY } };
        const world = withSensor(withState(base, state), reading(20));
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
    });
    describe("With a releasing valve that has no state", () => {
      it("one refresh and no other effect; it is not finished", () => {
        const base = released(makeManaged(), NOW_MS - HOUR_MS);
        const world = withState(base, undefined);
        expect(tick(world).effects).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
    });
    function askedWorld(asks: readonly number[]): World {
      const spec = makeSpec("trvzb");
      let vm = newValveMemory(spec, NOW_MS - HOUR_MS);
      for (const at of asks) vm = chargeAsk(vm, spec, at);
      return withVm(withState(makeManaged(), newState(NOW_MS - HOUR_MS)), vm);
    }
    describe("With a valve asked 1 min ago and still not observable", () => {
      it("no refresh", () => {
        expect(valveEffects(tick(askedWorld([NOW_MS - MINUTE_MS])))).toEqual([]);
      });
    });
    describe("With a valve asked 3 min ago and still not observable", () => {
      it("a second refresh", () => {
        expect(valveEffects(tick(askedWorld([NOW_MS - 3 * MINUTE_MS])))).toEqual([
          { kind: "refresh", valveId: V, days: false },
        ]);
      });
    });
    describe("With a valve asked twice, the last time 5 min ago / 11 min ago", () => {
      it("no refresh / a refresh", () => {
        const first = NOW_MS - 30 * MINUTE_MS;
        expect(valveEffects(tick(askedWorld([first, NOW_MS - 5 * MINUTE_MS])))).toEqual([]);
        expect(valveEffects(tick(askedWorld([first, NOW_MS - 11 * MINUTE_MS])))).toEqual([
          { kind: "refresh", valveId: V, days: false },
        ]);
      });
    });
    describe("With a valve that has no tokens left and was asked before in this run", () => {
      it("no refresh", () => {
        const spec = makeSpec("trvzb");
        let vm = newValveMemory(spec, NOW_MS - 20 * SECOND_MS);
        for (let i = 0; i < START_TOKENS; i++) {
          vm = charge(vm, "schedule", NOW_MS - (10 - i) * SECOND_MS, false);
        }
        vm = { ...vm, firstAsk: false };
        const world = withVm(withState(makeManaged(), newState(NOW_MS - HOUR_MS)), vm);
        expect(valveEffects(tick(world))).toEqual([]);
      });
    });
    describe("With the link down or the transport unusable", () => {
      it("no refresh, and tokens and asks are unchanged", () => {
        const base = askedWorld([NOW_MS - 30 * MINUTE_MS]);
        const worlds: readonly World[] = [
          { ...base, links: { z2m: false } },
          { ...base, transportFaults: { z2m: "another_instance" } },
          withView(base, { ...viewOf(base), usable: false }),
        ];
        for (const world of worlds) {
          const result = tick(world);
          expect(valveEffects(result)).toEqual([]);
          expect(vmOf(result).tokens).toBe(vmOf(base).tokens);
          expect(vmOf(result).asks).toEqual(vmOf(base).asks);
        }
      });
    });
    describe("With writes held", () => {
      const base = withState(makeManaged(), undefined);
      it("one refresh, charged as without the hold, and no other effect", () => {
        const result = tick(held(base));
        expect(valveEffects(result)).toEqual([{ kind: "refresh", valveId: V, days: false }]);
        expect(vmOf(result)).toEqual(vmOf(tick(base)));
      });
      it('the valve\'s sync is "held"', () => {
        expect(statusOf(tick(held(base))).sync).toBe("held");
      });
    });
    describe("With a state that holds no message and whose since is 3 h ago", () => {
      const world = withState(makeManaged(), newState(NOW_MS - 3 * HOUR_MS));
      it("no refresh", () => {
        expect(valveEffects(tick(world))).toEqual([]);
      });
      it("a valve_silent problem", () => {
        expect(problemsOf(tick(world), "valve_silent")).toHaveLength(1);
      });
    });
    describe("With a spec that has no readable group and a valve that is not observable", () => {
      const world = withSpec(withState(makeManaged(), undefined), unreadable(makeSpec("trvzb")));
      it("no refresh and no token is taken", () => {
        const result = tick(world);
        expect(valveEffects(result)).toEqual([]);
        expect(vmOf(result).tokens).toBe(START_TOKENS);
      });
      it("asks is unchanged", () => {
        expect(vmOf(tick(world)).asks).toEqual([]);
      });
    });
  });

  describe("tick — marks and refresh", () => {
    describe("With sensor_source marked and not yet asked, values equal, and the valve heard", () => {
      const base = equalWorld();
      const world = updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base)));
      it("one refresh and no publish", () => {
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
      it("the mark has askedAt now", () => {
        expect(vmOf(tick(world)).groups.sensor_source?.mark?.askedAt).toBe(nowOf(world));
      });
      it('the valve\'s sync is "pending"', () => {
        expect(statusOf(tick(world)).sync).toBe("pending");
      });
    });
    function askedSource(askedAgoMs: number, values: SettingValues = {}): World {
      const base = withValues(equalWorld(), values);
      const t = nowOf(base);
      return updateVm(base, (vm) =>
        chargeAsk(mark(vm, ["sensor_source"], t - askedAgoMs), makeSpec("trvzb"), t - askedAgoMs),
      );
    }
    describe("With sensor_source marked and asked 1 min ago, nothing heard since", () => {
      it("no refresh and no publish", () => {
        expect(valveEffects(tick(askedSource(MINUTE_MS)))).toEqual([]);
      });
    });
    describe("With sensor_source marked and asked 3 min ago, nothing heard since", () => {
      it("a second refresh", () => {
        expect(valveEffects(tick(askedSource(3 * MINUTE_MS)))).toEqual([
          { kind: "refresh", valveId: V, days: false },
        ]);
      });
    });
    describe("With sensor_source marked and asked, then a heard message with an equal value", () => {
      const asked = askedSource(MINUTE_MS);
      const world = later(
        hear(asked, { sensor_source: "internal" }, nowOf(asked) - 30 * SECOND_MS),
        0,
      );
      it("no effects", () => {
        expect(tick(world).effects).toEqual([]);
      });
      it('the valve\'s sync is "in_sync"', () => {
        expect(statusOf(tick(world)).sync).toBe("in_sync");
      });
    });
    describe("With sensor_source marked and asked, then a heard message with a different value", () => {
      it("one publish holding the sensor source only", () => {
        const asked = askedSource(MINUTE_MS);
        const world = hear(asked, { sensor_source: "external" }, nowOf(asked) - 30 * SECOND_MS);
        expect(valveEffects(tick(world))).toEqual([
          { kind: "publish", valveId: V, values: { sensor_source: "internal" } },
        ]);
      });
    });
    describe("With sensor_source marked, not yet asked, and its value differing", () => {
      const base = withValues(equalWorld(), { sensor_source: "external" });
      const world = updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base)));
      it("a refresh and no publish in this tick", () => {
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
      it("the next tick, 30 s later, publishes the sensor source", () => {
        const first = tick(world);
        expect(valveEffects(tick(next(world, first, 30 * SECOND_MS)))).toEqual([
          { kind: "publish", valveId: V, values: { sensor_source: "internal" } },
        ]);
      });
    });
    function scheduleMarked(heard: boolean, values: SettingValues = {}): World {
      const base = withValues(equalWorld(), values);
      const t = nowOf(base);
      const marked = updateVm(base, (vm) => mark(vm, ["schedule"], t - MINUTE_MS));
      return heard ? hear(marked, {}, t - 30 * SECOND_MS) : marked;
    }
    describe("With schedule marked, values equal, and the valve heard at or after the marking", () => {
      const world = scheduleMarked(true);
      it("one publish holding all seven days", () => {
        expect(valveEffects(tick(world))).toEqual([
          { kind: "publish", valveId: V, values: sevenDays(BUILDER_DAY) },
        ]);
      });
      it("the mark has writtenAt now", () => {
        expect(vmOf(tick(world)).groups.schedule?.mark?.writtenAt).toBe(nowOf(world));
      });
    });
    describe("With schedule marked, values equal, and the valve not heard since the marking", () => {
      it("a refresh and no publish", () => {
        expect(valveEffects(tick(scheduleMarked(false)))).toEqual([
          { kind: "refresh", valveId: V, days: false },
        ]);
      });
    });
    function scheduleAsked(values: SettingValues = {}): World {
      const base = withValues(equalWorld(), values);
      const t = nowOf(base);
      return updateVm(base, (vm) =>
        chargeAsk(mark(vm, ["schedule"], t - 2 * MINUTE_MS), makeSpec("trvzb"), t - MINUTE_MS),
      );
    }
    describe("With schedule marked, the valve not heard since the marking, and a refresh sent 1 min ago", () => {
      it("no effects for the valve", () => {
        expect(valveEffects(tick(scheduleAsked()))).toEqual([]);
      });
    });
    describe("With schedule marked, the valve not heard since the marking, one day differing, and a refresh sent 1 min ago", () => {
      const world = scheduleAsked({ day_wed: OTHER_DAY });
      it("a publish holding all seven days", () => {
        expect(valveEffects(tick(world))).toEqual([
          { kind: "publish", valveId: V, values: sevenDays(BUILDER_DAY) },
        ]);
      });
      it("the mark has writtenAt now", () => {
        expect(vmOf(tick(world)).groups.schedule?.mark?.writtenAt).toBe(nowOf(world));
      });
    });
    /** A new valve, asked and heard, whose schedule was sent for its mark `writtenAgoMs` ago. */
    function schedulePublished(writtenAgoMs: number): World {
      const t0 = NOW_MS - 4 * MINUTE_MS;
      const base = makeManaged({ state: makeState({ values: EQUAL, nowMs: t0 }) });
      const start = { ...base, now: atTime(t0) };
      const asked = tick(start);
      expect(kindsOf(valveEffects(asked))).toEqual(["refresh"]);
      const heardWorld = hear({ ...start, memory: asked.memory }, {}, t0 + 30 * SECOND_MS);
      const writing = { ...heardWorld, now: atTime(NOW_MS - writtenAgoMs) };
      const written = tick(writing);
      expect(publishes(valveEffects(written))).toEqual([sevenDays(BUILDER_DAY)]);
      return { ...writing, memory: written.memory, now: BUILDER_NOW };
    }
    describe("With schedule published for its mark 1 min ago and nothing heard since", () => {
      it("no publish and no refresh", () => {
        expect(valveEffects(tick(schedulePublished(MINUTE_MS)))).toEqual([]);
      });
    });
    describe("With schedule published for its mark 3 min ago and nothing heard since", () => {
      it("the seven days are published again", () => {
        expect(valveEffects(tick(schedulePublished(3 * MINUTE_MS)))).toEqual([
          { kind: "publish", valveId: V, values: sevenDays(BUILDER_DAY) },
        ]);
      });
    });
    describe("With a new managed valve that is observable and heard, values equal", () => {
      const world = makeManaged({ state: makeState({ values: EQUAL, heardAgoMs: MINUTE_MS }) });
      it("a ValveMemory is created with every group marked", () => {
        const vm = vmOf(tick(world));
        expect(vm.groups.schedule?.mark).toBeDefined();
        expect(vm.groups.sensor_source?.mark).toBeDefined();
      });
      it("a refresh and no publish", () => {
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
    });
    describe("With a group asserted 25 h ago and no mark", () => {
      it("the group is marked", () => {
        const base = equalWorld();
        let world = base;
        // Heard every hour, so the valve never turns silent.
        for (let hour = 1; hour <= 25; hour++) {
          world = hear(world, {}, nowOf(base) + hour * HOUR_MS - MINUTE_MS);
        }
        world = later(world, 25 * HOUR_MS);
        expect(vmOf(world).groups.schedule?.mark).toBeUndefined();
        expect(vmOf(tick(world)).groups.schedule?.mark).toBeDefined();
      });
    });
    describe("With a mark on a group that has no desired key", () => {
      it('the valve\'s sync is not "pending" because of it', () => {
        const base = settled(
          withSensor(
            makeManaged({ sensors: [SENSOR], state: makeState({ values: EQUAL }) }),
            PENDING_READING,
          ),
        );
        const world = updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base)));
        expect(statusOf(tick(world)).sync).toBe("in_sync");
      });
    });
    describe("With a refresh due, a day differing and nudgeDue set", () => {
      it("the valve gets the refresh and neither a publish nor a publishSetpoint", () => {
        const base = withSpec(
          makeManaged({ state: makeState({ values: EQUAL, readings: { mode: "auto" } }) }),
          SETPOINT_SPEC,
        );
        const world = withValues(settled(base), { day_mon: OTHER_DAY });
        const first = tick(world);
        expect(vmOf(first).nudgeDue).toBe(true);
        const second = updateVm(next(world, first, 3 * MINUTE_MS), (vm) =>
          mark(vm, ["sensor_source"], nowOf(world)),
        );
        expect(valveEffects(tick(second))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
    });
    describe("With a temperature push due and a refresh due", () => {
      it("the valve gets both, the push first", () => {
        const base = warmer(fedWorld());
        const world = updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base)));
        expect(kindsOf(valveEffects(tick(world)))).toEqual(["pushTemperature", "refresh"]);
      });
    });
    describe("With a spec that has no readable group, schedule marked, and the valve not heard since the marking", () => {
      const spec = unreadable(makeSpec("trvzb"));
      const world = withSpec(
        makeManaged({ state: makeState({ values: EQUAL, heardAgoMs: 5 * MINUTE_MS }) }),
        spec,
      );
      it("no refresh and no token is taken", () => {
        const result = tick(world);
        expect(valveEffects(result)).toEqual([]);
        expect(vmOf(result).tokens).toBe(START_TOKENS);
      });
      it("once the valve was heard, the seven days are published", () => {
        const first = tick(world);
        const heardWorld = hear({ ...world, memory: first.memory }, {}, NOW_MS + SECOND_MS);
        expect(valveEffects(tick(later(heardWorld, 3 * SECOND_MS)))).toEqual([
          { kind: "publish", valveId: V, values: sevenDays(BUILDER_DAY) },
        ]);
      });
    });
  });

  describe("tick — temperature", () => {
    describe("With a managed valve, a fresh room and nothing pushed yet", () => {
      it("a pushTemperature with the room temperature", () => {
        const base = makeManaged({ sensors: [SENSOR], state: makeState({ values: EQUAL }) });
        const world = withSensor(base, reading(20.4));
        expect(valveEffects(tick(world))).toContainEqual({
          kind: "pushTemperature",
          valveId: V,
          celsius: 20.4,
        });
      });
    });
    describe("With a push 2 min ago and a change of 0.5", () => {
      it("no pushTemperature", () => {
        const base = warmer(fedWorld());
        const first = tick(base);
        expect(kindsOf(valveEffects(first))).toContain("pushTemperature");
        const world = next(base, first, 2 * MINUTE_MS);
        const changed = withSensor(world, freshReading(world, 21.5));
        expect(kindsOf(valveEffects(tick(changed)))).not.toContain("pushTemperature");
      });
    });
    describe("With a valve whose mode is off and feedWhenOff false", () => {
      it("no pushTemperature", () => {
        const world = warmer(fedWorld(EQUAL, { mode: "off" }));
        expect(kindsOf(valveEffects(tick(world)))).not.toContain("pushTemperature");
      });
    });
    describe("With a spec whose externalSensor is false", () => {
      it("no pushTemperature and the sensor source is never written", () => {
        // The spec keeps its sensor_source group, so only externalSensor stops the writes.
        const spec: ValveSpec = { ...makeSpec("trvzb"), externalSensor: false };
        const base = makeManaged({
          sensors: [SENSOR],
          state: makeState({ values: { ...EQUAL, sensor_source: "external" }, heardAgoMs: 0 }),
        });
        const world = withSensor(withSpec(base, spec), reading(20));
        const [, effects] = drive(world, 10, 5 * MINUTE_MS);
        expect(kindsOf(effects)).not.toContain("pushTemperature");
        expect(publishes(effects).some((v) => "sensor_source" in v)).toBe(false);
        // Stale and fresh again: still never written.
        const stale = withSensor(
          later(world, 3 * HOUR_MS),
          staleReading(later(world, 3 * HOUR_MS)),
        );
        const [, more] = drive(hear(stale, {}, nowOf(stale)), 3, 5 * MINUTE_MS);
        expect(publishes(more).some((v) => "sensor_source" in v)).toBe(false);
      });
    });
    describe("With a room that turned stale", () => {
      const base = fedWorld({ ...EQUAL, sensor_source: "external" });
      const world = withSensor(base, staleReading(base));
      it('no pushTemperature, the feed memory is cleared, and "internal" is published', () => {
        const result = tick(world);
        expect(vmOf(world).feedAt).toBeDefined();
        expect(kindsOf(valveEffects(result))).not.toContain("pushTemperature");
        expect(vmOf(result).feedAt).toBeUndefined();
        expect(vmOf(result).feedValue).toBeUndefined();
        expect(publishes(valveEffects(result))).toEqual([{ sensor_source: "internal" }]);
      });
    });
    describe("With a room fresh for 10 min and a push sent", () => {
      it('"external" is published', () => {
        const world = fedWorld();
        expect(publishes(valveEffects(tick(world)))).toEqual([{ sensor_source: "external" }]);
      });
    });
    describe("With a room fresh for 3 min", () => {
      it("the sensor source is not written", () => {
        const base = makeManaged({ sensors: [SENSOR], state: makeState({ values: EQUAL }) });
        const stale = settled(withSensor(base, staleReading(base)));
        const fresh = withSensor(stale, freshReading(stale, 20));
        const first = tick(fresh);
        expect(kindsOf(valveEffects(first))).toContain("pushTemperature");
        const world = next(fresh, first, 3 * MINUTE_MS);
        const result = tick(withSensor(world, freshReading(world, 20)));
        expect(publishes(valveEffects(result))).toEqual([]);
      });
    });
    describe("With a room that turned pending and became fresh again 30 s after a push", () => {
      it("no pushTemperature", () => {
        const base = warmer(fedWorld());
        const first = tick(base);
        expect(kindsOf(valveEffects(first))).toContain("pushTemperature");
        const pendingWorld = withSensor(next(base, first, 10 * SECOND_MS), PENDING_READING);
        const second = tick(pendingWorld);
        const world = next(pendingWorld, second, 20 * SECOND_MS);
        const result = tick(withSensor(world, freshReading(world, 23)));
        expect(kindsOf(valveEffects(result))).not.toContain("pushTemperature");
      });
    });
    describe("With a room whose sensors are pending", () => {
      const base = makeManaged({
        sensors: [SENSOR],
        state: makeState({ values: { ...EQUAL, sensor_source: "external" } }),
      });
      const world = settled(withSensor(base, PENDING_READING));
      it("the sensor source is not written and the room is not degraded", () => {
        const result = tick(world);
        expect(publishes(valveEffects(result))).toEqual([]);
        expect(result.rooms.get(BUILDER_ROOM)?.degraded).toBe(false);
      });
    });
    describe("With a valve that is being fed and shows its feed lost for 61 min", () => {
      it("a feed_lost problem", () => {
        const base = fedWorld(EQUAL, { feedLost: true });
        const first = tick(base);
        const world = next(base, first, 61 * MINUTE_MS);
        const result = tick(withSensor(world, freshReading(world, 20)));
        expect(problemsOf(result, "feed_lost").map((p) => p.subject.id)).toEqual([V]);
      });
    });
    describe("With a valve fed the room temperature that newly reports remote_source_offline", () => {
      const base = fedWorld();
      const gap = DEFAULT_SETTINGS.externalWriteIntervalMs + MINUTE_MS;
      const lostAfter = (world: World, ms: number): World => {
        const later_ = later(world, ms);
        const state = stateOf(later_);
        return withSensor(
          withState(later_, { ...state, readings: { ...state.readings, feedLost: true } }),
          freshReading(later_, 20),
        );
      };
      it("emits pushTemperature on that tick even though the heartbeat is not due", () => {
        expect(gap).toBeLessThan(HEARTBEAT_MS);
        const calm = tick(withSensor(later(base, gap), freshReading(later(base, gap), 20)));
        expect(kindsOf(valveEffects(calm))).not.toContain("pushTemperature");
        const result = tick(lostAfter(base, gap));
        expect(kindsOf(valveEffects(result))).toContain("pushTemperature");
      });
      it("keeps the feed's minimum spacing", () => {
        const lost = lostAfter(base, MINUTE_MS);
        const pushedAt = nowOf(lost) - MINUTE_MS;
        const recent = withVm(lost, { ...vmOf(lost), feedAt: pushedAt, lastPushAt: pushedAt });
        expect(kindsOf(valveEffects(tick(recent)))).not.toContain("pushTemperature");
      });
      it("pushes once the spacing allows when the spacing blocked the first tick (F5)", () => {
        const lost = lostAfter(base, MINUTE_MS);
        const pushedAt = nowOf(lost) - MINUTE_MS;
        const recent = withVm(lost, { ...vmOf(lost), feedAt: pushedAt, lastPushAt: pushedAt });
        const blocked = tick(recent);
        expect(kindsOf(valveEffects(blocked))).not.toContain("pushTemperature");
        const spaced = lostAfter(next(recent, blocked, gap), 0);
        expect(gap + MINUTE_MS).toBeLessThan(HEARTBEAT_MS);
        expect(kindsOf(valveEffects(tick(spaced)))).toContain("pushTemperature");
      });
      it("pushes once, not on every tick while it stays lost", () => {
        const first = tick(lostAfter(base, gap));
        const world = lostAfter(next(base, first, gap), 0);
        const second = tick(world);
        expect(kindsOf(valveEffects(second))).not.toContain("pushTemperature");
      });
      it("raises feed_lost at error once it has lasted 10 min", () => {
        const first = tick(lostAfter(base, gap));
        expect(problemsOf(first, "feed_lost")).toEqual([]);
        const early = next(lostAfter(base, gap), first, 9 * MINUTE_MS);
        expect(problemsOf(tick(lostAfter(early, 0)), "feed_lost")).toEqual([]);
        const world = next(lostAfter(base, gap), first, 10 * MINUTE_MS);
        const result = tick(lostAfter(world, 0));
        expect(problemsOf(result, "feed_lost").map((p) => [p.subject.id, p.severity])).toEqual([
          [V, "error"],
        ]);
      });
      it("clears feed_lost when it reports remote_temperature again", () => {
        const first = tick(lostAfter(base, gap));
        const world = next(lostAfter(base, gap), first, 11 * MINUTE_MS);
        const lost = tick(lostAfter(world, 0));
        expect(problemsOf(lost, "feed_lost")).toHaveLength(1);
        const back = next(lostAfter(world, 0), lost, MINUTE_MS);
        const state = stateOf(back);
        const ok = withState(back, { ...state, readings: { ...state.readings, feedLost: false } });
        expect(problemsOf(tick(withSensor(ok, freshReading(ok, 20))), "feed_lost")).toEqual([]);
      });
    });
    describe("Guard (passes before): with a valve showing local_temperature while wanted external", () => {
      it("writes the sensor source external", () => {
        const world = fedWorld({ ...EQUAL, sensor_source: "internal" });
        expect(publishes(valveEffects(tick(world)))).toEqual([{ sensor_source: "external" }]);
      });
    });
    describe("With a valve that is off, not fed, and shows its feed lost", () => {
      it("no feed_lost problem", () => {
        const base = fedWorld(EQUAL, { feedLost: true, mode: "off" });
        const first = tick(base);
        const world = next(base, first, 61 * MINUTE_MS);
        const result = tick(withSensor(world, freshReading(world, 20)));
        expect(problemsOf(result, "feed_lost")).toEqual([]);
      });
    });
  });

  describe("tick (battery)", () => {
    const withBattery = (battery: number | undefined): World =>
      settled(makeManaged({ state: makeState({ values: EQUAL, readings: { battery } }) }));
    describe("With a managed valve at battery 15", () => {
      it("raises valve_battery_low warning with data battery 15", () => {
        const found = problemsOf(tick(withBattery(15)), "valve_battery_low");
        expect(found.map((p) => [p.subject.id, p.severity, p.data])).toEqual([
          [V, "warning", { battery: "15" }],
        ]);
      });
    });
    describe("With it at 8", () => {
      it("raises it at error", () => {
        const found = problemsOf(tick(withBattery(8)), "valve_battery_low");
        expect(found.map((p) => p.severity)).toEqual(["error"]);
      });
    });
    describe("With it at 50", () => {
      it("raises nothing and keeps no level", () => {
        const result = tick(withBattery(50));
        expect(problemsOf(result, "valve_battery_low")).toEqual([]);
        expect(result.memory.health.battery.size).toBe(0);
      });
    });
    describe("With a battery that rose to 21 after a warning", () => {
      it("keeps the warning, and clears it at 22", () => {
        const first = tick(withBattery(15));
        expect(first.memory.health.battery.get(V)).toBe("warning");
        const at21 = tick({ ...next(withBattery(21), first, MINUTE_MS), memory: first.memory });
        expect(problemsOf(at21, "valve_battery_low")).toHaveLength(1);
        const at22 = tick({ ...next(withBattery(22), at21, MINUTE_MS), memory: at21.memory });
        expect(problemsOf(at22, "valve_battery_low")).toEqual([]);
        expect(at22.memory.health.battery.size).toBe(0);
      });
    });
    describe("With a valve that reports no battery after a warning", () => {
      it("keeps the level", () => {
        const first = tick(withBattery(15));
        const result = tick({
          ...next(withBattery(undefined), first, MINUTE_MS),
          memory: first.memory,
        });
        expect(result.memory.health.battery.get(V)).toBe("warning");
      });
    });
    describe("With a level kept for a valve that is no longer managed", () => {
      it("removes its entry", () => {
        const world = withBattery(50);
        const battery = new Map([["z2m:gone", "error" as const]]);
        const result = tick({
          ...world,
          memory: { ...world.memory, health: { ...world.memory.health, battery } },
        });
        expect(result.memory.health.battery.size).toBe(0);
        expect(problemsOf(result, "valve_battery_low")).toEqual([]);
      });
    });
  });

  describe("tick (contact battery)", () => {
    const CONTACT = "ha:binary_sensor.window";
    const withContactBattery = (battery: number | undefined, valve = 50): World => ({
      ...settled(
        makeManaged({ state: makeState({ values: EQUAL, readings: { battery: valve } }) }),
      ),
      contactBatteries: new Map([[CONTACT, battery]]),
    });
    describe("With a configured contact at 15 %", () => {
      it("raises contact_battery_low at warning with battery 15", () => {
        const found = problemsOf(tick(withContactBattery(15)), "contact_battery_low");
        expect(found.map((p) => [p.subject, p.severity, p.data])).toEqual([
          [{ kind: "sensor", id: CONTACT }, "warning", { battery: "15" }],
        ]);
      });
    });
    describe("With it at 8 %", () => {
      it("raises it at error", () => {
        const found = problemsOf(tick(withContactBattery(8)), "contact_battery_low");
        expect(found.map((p) => p.severity)).toEqual(["error"]);
      });
    });
    describe("With it back at 21 % after a warning", () => {
      it("keeps the warning", () => {
        const first = tick(withContactBattery(15));
        expect(first.memory.health.contactBattery.get(CONTACT)).toBe("warning");
        const at21 = tick({
          ...next(withContactBattery(21), first, MINUTE_MS),
          memory: first.memory,
        });
        expect(problemsOf(at21, "contact_battery_low")).toHaveLength(1);
      });
    });
    describe("With it at 22 %", () => {
      it("clears it", () => {
        const first = tick(withContactBattery(15));
        const at22 = tick({
          ...next(withContactBattery(22), first, MINUTE_MS),
          memory: first.memory,
        });
        expect(problemsOf(at22, "contact_battery_low")).toEqual([]);
        expect(at22.memory.health.contactBattery.size).toBe(0);
      });
    });
    describe("With no battery reading for the contact", () => {
      it("raises nothing and keeps its level", () => {
        const first = tick(withContactBattery(15));
        const result = tick({
          ...next(withContactBattery(undefined), first, MINUTE_MS),
          memory: first.memory,
        });
        expect(problemsOf(result, "contact_battery_low")).toEqual([]);
        expect(result.memory.health.contactBattery.get(CONTACT)).toBe("warning");
      });
    });
    describe("With a contact no longer configured", () => {
      it("forgets its level", () => {
        const first = tick(withContactBattery(15));
        const result = tick({
          ...next(withContactBattery(15), first, MINUTE_MS),
          contactBatteries: new Map(),
          memory: first.memory,
        });
        expect(result.memory.health.contactBattery.size).toBe(0);
        expect(problemsOf(result, "contact_battery_low")).toEqual([]);
      });
    });
    describe("With a valve at 15 % and a contact at 50 %", () => {
      it("raises valve_battery_low only", () => {
        const result = tick(withContactBattery(50, 15));
        expect(problemsOf(result, "valve_battery_low")).toHaveLength(1);
        expect(problemsOf(result, "contact_battery_low")).toEqual([]);
        expect(result.memory.health.battery.has(CONTACT)).toBe(false);
        expect(result.memory.health.contactBattery.size).toBe(0);
      });
    });
  });

  describe("tick — room problems", () => {
    describe("With a week above the valve's maximum", () => {
      it("a schedule_clamped problem with the valve's range", () => {
        const hot: readonly SetPoint[] = [
          { time: Temporal.PlainTime.from("00:00"), preset: undefined, temperature: 32 },
        ];
        const base = makeManaged({ model: "trv_zbt" });
        const stored = storedOf(base);
        const config = {
          ...stored.config,
          schedules: [
            {
              id: BUILDER_SCHEDULE,
              name: "Hot",
              defaultWeek: weekOf(hot),
              seasons: {},
              houseModes: {},
              childLock: undefined,
            },
          ],
        };
        const world = { ...base, stored: { ...stored, config } };
        const found = problemsOf(tick(world), "schedule_clamped");
        expect(found).toHaveLength(1);
        expect(found[0]?.subject.id).toBe(V);
        expect(found[0]?.data).toEqual({ min: "5", max: "30" });
      });
    });
    describe("With a room whose sensors are all stale", () => {
      it("a room_no_temperature problem and a sensor_stale problem per sensor", () => {
        const base = makeManaged({ sensors: [SENSOR, SENSOR_2] });
        const world = withSensor(
          withSensor(base, staleReading(base)),
          staleReading(base),
          SENSOR_2_ID,
        );
        const result = tick(world);
        expect(problemsOf(result, "room_no_temperature").map((p) => p.subject.id)).toEqual([
          BUILDER_ROOM,
        ]);
        expect(problemsOf(result, "sensor_stale").map((p) => p.subject.id)).toEqual([
          SENSOR_ID,
          SENSOR_2_ID,
        ]);
      });
    });
    describe("With a sensor reading 60 °C", () => {
      it("a sensor_out_of_range problem", () => {
        const world = withSensor(makeManaged({ sensors: [SENSOR] }), reading(60));
        expect(problemsOf(tick(world), "sensor_out_of_range").map((p) => p.subject.id)).toEqual([
          SENSOR_ID,
        ]);
      });
    });
    describe("With a sensor listed in unobservableSensors", () => {
      it("a sensor_liveness_unobservable problem", () => {
        const base = withSensor(makeManaged({ sensors: [SENSOR_2] }), reading(20), SENSOR_2_ID);
        const world = { ...base, unobservableSensors: new Set([SENSOR_2_ID]) };
        const found = problemsOf(tick(world), "sensor_liveness_unobservable");
        expect(found.map((p) => p.subject.id)).toEqual([SENSOR_2_ID]);
      });
    });
    describe("With a group that notHolding lists", () => {
      const base = equalWorld();
      const t = nowOf(base);
      const world = updateVm(base, (vm) => {
        let next = vm;
        for (const ago of [3 * HOUR_MS, 2 * HOUR_MS, HOUR_MS]) {
          next = charge(next, "sensor_source", t - ago, false);
        }
        return next;
      });
      it('a setting_not_holding problem naming the setting, and the valve\'s sync is "not_holding"', () => {
        const result = tick(world);
        const found = problemsOf(result, "setting_not_holding");
        expect(found.map((p) => p.data.setting)).toEqual(["sensor_source"]);
        expect(statusOf(result).sync).toBe("not_holding");
      });
    });
  });

  describe("tick — status", () => {
    describe("With a managed, heard valve whose readings show mode auto, setpoint 20, running true and battery 80", () => {
      const readings = { mode: "auto", setpoint: 20, running: true, battery: 80 } as const;
      const world = settled(makeManaged({ state: makeState({ values: EQUAL, readings }) }));
      it('its ValveStatus holds those four values, the DeviceView\'s name and liveness "live"', () => {
        const status = statusOf(tick(world));
        expect(status).toMatchObject({
          mode: "auto",
          setpoint: 20,
          running: true,
          battery: 80,
          name: "Living room valve",
          liveness: "live",
        });
      });
      it("its target is the active set point of its fitted week", () => {
        expect(statusOf(tick(world)).target).toBe(20);
      });
      it("the room's heating is true", () => {
        expect(tick(world).rooms.get(BUILDER_ROOM)?.heating).toBe(true);
      });
      it("its syncReason is undefined", () => {
        expect(statusOf(tick(world)).syncReason).toBeUndefined();
      });
    });
    describe("With a managed valve that wants a write and pacing allows it", () => {
      const values = { ...EQUAL_ZBT, active_group: 1 };
      const base = settled(makeManaged({ model: "trv_zbt", state: makeState({ values }) }));
      const result = tick(updateVm(base, neverWritten));
      it("it publishes this tick, is pending and says waiting_for_valve", () => {
        expect(publishes(valveEffects(result)).length).toBeGreaterThan(0);
        expect(statusOf(result)).toMatchObject({
          sync: "pending",
          syncReason: "waiting_for_valve",
        });
      });
    });
    describe("With a managed valve that wants a write and pacing refuses it (tokens spent)", () => {
      const values = { ...EQUAL_ZBT, active_group: 1 };
      const base = settled(makeManaged({ model: "trv_zbt", state: makeState({ values }) }));
      const world = updateVm(updateVm(base, neverWritten), (vm) => ({
        ...vm,
        tokens: 0,
        tokensAt: nowOf(base),
      }));
      const result = tick(world);
      it("it publishes nothing, is pending and says waiting_for_budget", () => {
        expect(publishes(valveEffects(result))).toEqual([]);
        expect(statusOf(result)).toMatchObject({
          sync: "pending",
          syncReason: "waiting_for_budget",
        });
      });
    });
    describe("With a managed valve that wants a write and has been silent for 3 h", () => {
      const values = { ...EQUAL_ZBT, active_group: 1 };
      const base = settled(makeManaged({ model: "trv_zbt", state: makeState({ values }) }));
      const world = withState(updateVm(base, neverWritten), {
        ...stateOf(base),
        heardAt: nowOf(base) - 3 * HOUR_MS,
      });
      it("it is unverified and says valve_silent", () => {
        expect(statusOf(tick(world))).toMatchObject({
          liveness: "silent",
          sync: "unverified",
          syncReason: "valve_silent",
        });
      });
    });
    describe("With a managed valve that has no DeviceView", () => {
      it('its ValveStatus has the valve id as its name, liveness "unknown" and no readings', () => {
        const status = statusOf(tick(withView(makeManaged(), undefined)));
        expect(status).toMatchObject({
          name: V,
          liveness: "unknown",
          mode: undefined,
          setpoint: undefined,
          running: undefined,
          battery: undefined,
        });
      });
    });
    describe("With a pending valve in a room, last heard 3 h ago", () => {
      const base = makeManaged({ state: makeState({ heardAgoMs: 3 * HOUR_MS }) });
      const world = { ...base, ledger: EMPTY_LEDGER };
      it('its ValveStatus has liveness "silent"', () => {
        expect(statusOf(tick(world))).toMatchObject({
          membership: "pending",
          liveness: "silent",
        });
      });
      it("no valve_silent problem", () => {
        expect(problemsOf(tick(world), "valve_silent")).toEqual([]);
      });
      it("its syncReason is frozen", () => {
        expect(statusOf(tick(world)).syncReason).toBe("frozen");
      });
    });
    describe("With a releasing valve", () => {
      it("no room's status holds a ValveStatus for it", () => {
        const result = tick(released(equalWorld()));
        const all = [...result.rooms.values()].flatMap((r) => r.valves.map((v) => v.valveId));
        expect(all).not.toContain(V);
      });
    });
  });

  describe("tick — activation", () => {
    function activationWorld(spec: ValveSpec, mode: "auto" | "heat" | "off" = "auto"): World {
      const base = makeManaged({ state: makeState({ values: EQUAL, readings: { mode } }) });
      return withValues(settled(withSpec(base, spec)), { day_mon: OTHER_DAY });
    }
    /** Publishes the differing day, then hears it echoed; returns the world 3 s after the publish. */
    function afterDayWrite(world: World): [World, TickResult] {
      const first = tick(world);
      const echoed = hear(
        { ...world, memory: first.memory },
        { day_mon: BUILDER_DAY },
        nowOf(world) + SECOND_MS,
      );
      return [later(echoed, 3 * SECOND_MS), first];
    }
    describe('With activation "setpoint", after a publish of differing days and then days observed equal, mode auto', () => {
      const [world, first] = afterDayWrite(activationWorld(SETPOINT_SPEC));
      it("one publishSetpoint with the active set point's temperature", () => {
        expect(kindsOf(valveEffects(first))).toEqual(["publish"]);
        expect(valveEffects(tick(world))).toEqual([
          { kind: "publishSetpoint", valveId: V, celsius: 20 },
        ]);
      });
      it("no second publishSetpoint on the next tick", () => {
        const second = tick(world);
        expect(valveEffects(tick(next(world, second, 3 * SECOND_MS)))).toEqual([]);
      });
    });
    describe('With activation "setpoint" and a schedule publish caused only by a mark', () => {
      it("no publishSetpoint", () => {
        const base = settled(
          withSpec(
            makeManaged({ state: makeState({ values: EQUAL, readings: { mode: "auto" } }) }),
            SETPOINT_SPEC,
          ),
        );
        const t = nowOf(base);
        const world = hear(
          updateVm(base, (vm) => mark(vm, ["schedule"], t - MINUTE_MS)),
          {},
          t - 30 * SECOND_MS,
        );
        const [, effects] = drive(world, 4, 3 * SECOND_MS);
        expect(kindsOf(effects)).toContain("publish");
        expect(kindsOf(effects)).not.toContain("publishSetpoint");
      });
    });
    describe('With activation "none"', () => {
      it("never a publishSetpoint", () => {
        const [, effects] = drive(activationWorld(makeSpec("trvzb")), 5, 3 * SECOND_MS);
        expect(kindsOf(effects)).toContain("publish");
        expect(kindsOf(effects)).not.toContain("publishSetpoint");
      });
    });
    describe("With nudgeDue and the valve in heat or off", () => {
      it("no publishSetpoint", () => {
        for (const mode of ["heat", "off"] as const) {
          const [world, first] = afterDayWrite(activationWorld(SETPOINT_SPEC, mode));
          expect(vmOf(first).nudgeDue).toBe(true);
          expect(valveEffects(tick(world))).toEqual([]);
        }
      });
    });
    /** nudgeDue set, the days echoed equal, then schedule marked and asked 1 min later, unheard. */
    function nudgedAndMarked(): World {
      const [world, first] = afterDayWrite(activationWorld(SETPOINT_SPEC));
      expect(vmOf(first).nudgeDue).toBe(true);
      const t = nowOf(world);
      const marked = updateVm(world, (vm) =>
        chargeAsk(mark(vm, ["schedule"], t - SECOND_MS), SETPOINT_SPEC, t - SECOND_MS),
      );
      return later(marked, MINUTE_MS);
    }
    describe("With nudgeDue and the schedule still marked", () => {
      it("no publishSetpoint", () => {
        expect(kindsOf(valveEffects(tick(nudgedAndMarked())))).not.toContain("publishSetpoint");
      });
    });
    describe("With nudgeDue, the schedule marked and observed equal, the valve not heard since the marking, and a refresh sent 1 min ago", () => {
      it("no publishSetpoint and no refresh", () => {
        expect(valveEffects(tick(nudgedAndMarked()))).toEqual([]);
      });
    });
    describe('With nudgeDue set and a spec whose activation is "none"', () => {
      it("no publishSetpoint", () => {
        const [world, first] = afterDayWrite(activationWorld(SETPOINT_SPEC));
        expect(vmOf(first).nudgeDue).toBe(true);
        expect(kindsOf(valveEffects(tick(world)))).toEqual(["publishSetpoint"]);
        const stale = withSpec(world, makeSpec("trvzb"));
        expect(vmOf(stale).nudgeDue).toBe(true);
        expect(valveEffects(tick(stale))).toEqual([]);
      });
    });
    describe('With activation "setpoint" on a write-only schedule (evidence "none"), after a publish of the new week, mode auto', () => {
      const base = settled(
        withSpec(
          makeManaged({
            model: "trv_zbt",
            state: makeState({ values: EQUAL_ZBT, readings: { mode: "auto" } }),
          }),
          ZBT_SETPOINT_SPEC,
        ),
      );
      const changed = withWeekDay(base, OTHER_DAY);
      const first = tick(changed);
      const unheard = next(changed, first, 3 * SECOND_MS);
      it("no publishSetpoint before a heard message follows the write", () => {
        expect(publishes(valveEffects(first))).toEqual([sevenDays(OTHER_DAY)]);
        expect(vmOf(first).nudgeDue).toBe(true);
        expect(valveEffects(tick(unheard))).toEqual([]);
      });
      it("no publishSetpoint for a message heard at the very moment of the write", () => {
        const sameInstant = hear(unheard, {}, nowOf(changed));
        expect(valveEffects(tick(sameInstant))).toEqual([]);
      });
      it("once a message is heard after the write, the thermostat group's publish of auto and the active set point's temperature, not a publishSetpoint (R26)", () => {
        const heard = hear(unheard, {}, nowOf(changed) + SECOND_MS);
        expect(valveEffects(tick(heard))).toEqual([
          { kind: "publish", valveId: V, values: { system_mode: "auto", setpoint: 21 } },
        ]);
      });
    });
    describe("With a releasing valve", () => {
      it("never a publishSetpoint and nudgeDue is false", () => {
        const world = activationWorld(SETPOINT_SPEC);
        const first = tick(world);
        expect(vmOf(first).nudgeDue).toBe(true);
        const releasing = released(
          hear(
            { ...world, memory: first.memory },
            { day_mon: BUILDER_DAY },
            nowOf(world) + SECOND_MS,
          ),
        );
        const later3 = later(releasing, 3 * SECOND_MS);
        const result = tick(later3);
        expect(vmOf(result).nudgeDue).toBe(false);
        const [, effects] = drive(later3, 4, 3 * SECOND_MS);
        expect(kindsOf(effects)).not.toContain("publishSetpoint");
      });
    });
  });

  describe("tick — release", () => {
    /** An equal TRVZB released now; the first tick after the order is at the world's now. */
    function releasedEqual(): World {
      return released(equalWorld());
    }
    describe("With a releasing TRVZB whose sensor source differs from the original", () => {
      const world = released(fedWorld({ ...EQUAL, sensor_source: "external" }));
      it("a publish of the original source", () => {
        expect(publishes(valveEffects(tick(world)))).toEqual([{ sensor_source: "internal" }]);
      });
      it("no pushTemperature", () => {
        expect(kindsOf(valveEffects(tick(warmer(world))))).not.toContain("pushTemperature");
      });
    });
    describe("With a releasing TRVZB whose days differ from the room's old schedule", () => {
      it("the days are never published", () => {
        const world = released(withValues(equalWorld(), sevenDays(THIRD_DAY)));
        const [, effects] = drive(world, 10, 3 * MINUTE_MS);
        expect(publishes(effects).some((v) => DAY_KEY_LIST.some((k) => k in v))).toBe(false);
      });
    });
    describe("With a releasing TRV-ZBT", () => {
      it("only active_group and sensor_source are ever published", () => {
        const base = settled(
          makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) }),
        );
        const world = released(
          withValues(base, { ...sevenDays(THIRD_DAY), sensor_source: "external" }),
        );
        const [, effects] = drive(world, 10, 3 * MINUTE_MS);
        const keys = new Set(publishes(effects).flatMap((v) => Object.keys(v)));
        expect([...keys].sort()).toEqual(["active_group", "sensor_source"]);
      });
    });
    describe("With everything equal for 5 min", () => {
      it("no saves", () => {
        const world = releasedEqual();
        const first = tick(world);
        expect(saves(tick(next(world, first, 5 * MINUTE_MS)))).toEqual([]);
      });
    });
    /** Equal since the order at T, heard at T + 1 min, schedule marked at T + 2 min; at T + 15 min. */
    function heldFifteen(): World {
      const world = releasedEqual();
      const t = nowOf(world);
      const first = tick(world);
      const heardWorld = hear({ ...world, memory: first.memory }, {}, t + MINUTE_MS);
      const marked = updateVm(heardWorld, (vm) => mark(vm, ["schedule"], t + 2 * MINUTE_MS));
      return later(marked, RELEASE_HOLD_MS);
    }
    describe("With everything equal for 15 min and the valve heard during that time", () => {
      it("saveLedger without the record, then writeOriginalsCopy, then saveConfig without the valve in releasing", () => {
        const world = heldFifteen();
        const result = tick(world);
        const found = saves(result);
        expect(kindsOf(found)).toEqual(["saveLedger", "writeOriginalsCopy", "saveConfig"]);
        const [ledgerSave, copy, configSave] = found;
        if (ledgerSave?.kind !== "saveLedger" || copy?.kind !== "writeOriginalsCopy") {
          throw new Error("unexpected effects");
        }
        if (configSave?.kind !== "saveConfig") throw new Error("unexpected effects");
        expect(ledgerSave.ledger.records.has(V)).toBe(false);
        expect(ledgerSave.ledger.released[0]).toMatchObject({
          record: { valveId: V },
          endedAt: nowOf(world),
          forgotten: false,
        });
        expect(copy.ledger).toEqual(ledgerSave.ledger);
        expect(configSave.stored.releasing.has(V)).toBe(false);
      });
      it("the saves come before every other effect of the tick", () => {
        const result = tick(heldFifteen());
        expect(kindsOf(result.effects)).toEqual([
          "saveLedger",
          "writeOriginalsCopy",
          "saveConfig",
          "refresh",
        ]);
      });
    });
    /** Equal since the order at T, not heard since; at T + 15 min. */
    function unheardFifteen(spec?: ValveSpec): World {
      let world = releasedEqual();
      if (spec !== undefined) world = withSpec(world, spec);
      const first = tick(world);
      return next(world, first, RELEASE_HOLD_MS);
    }
    describe("With everything equal for 15 min and the valve not heard since", () => {
      it("no saves", () => {
        expect(saves(tick(unheardFifteen()))).toEqual([]);
      });
      it("one refresh; after its answer is heard the release finishes", () => {
        const world = unheardFifteen();
        const result = tick(world);
        expect(valveEffects(result)).toEqual([{ kind: "refresh", valveId: V, days: false }]);
        const answered = hear({ ...world, memory: result.memory }, {}, nowOf(world) + SECOND_MS);
        expect(kindsOf(saves(tick(later(answered, 3 * SECOND_MS))))).toEqual([
          "saveLedger",
          "writeOriginalsCopy",
          "saveConfig",
        ]);
      });
    });
    describe("With a release ordered at the instant the valve was last heard, equal for 15 min and not heard since", () => {
      it("no saves until the valve is heard after the order", () => {
        const base = releasedEqual();
        const world = hear(base, {}, nowOf(base));
        const first = tick(world);
        expect(vmOf(first).equalSince).toBe(nowOf(world));
        const result = tick(next(world, first, RELEASE_HOLD_MS));
        expect(saves(result)).toEqual([]);
        expect(valveEffects(result)).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
    });
    describe("With the same and a refresh sent 1 min ago", () => {
      it("no refresh", () => {
        const base = unheardFifteen();
        const world = updateVm(base, (vm) =>
          chargeAsk(vm, makeSpec("trvzb"), nowOf(base) - MINUTE_MS),
        );
        expect(valveEffects(tick(world))).toEqual([]);
      });
    });
    describe("With the same and a spec that has no readable group", () => {
      it("no refresh; the release finishes when the valve speaks by itself", () => {
        const world = unheardFifteen(unreadable(makeSpec("trvzb")));
        const result = tick(world);
        expect(valveEffects(result)).toEqual([]);
        expect(saves(result)).toEqual([]);
        const spoke = hear({ ...world, memory: result.memory }, {}, nowOf(world) + MINUTE_MS);
        expect(saves(tick(later(spoke, 2 * MINUTE_MS)))).toHaveLength(3);
      });
    });
    describe("With everything equal and sensor_source still marked", () => {
      it("equalSince stays undefined and nothing is saved, however long it lasts", () => {
        const base = releasedEqual();
        let world = updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base)));
        world = hear(world, {}, nowOf(base) - SECOND_MS);
        for (let i = 0; i < 6; i++) {
          const result = tick(world);
          expect(vmOf(result).equalSince).toBeUndefined();
          expect(saves(result)).toEqual([]);
          world = next(world, result, 15 * MINUTE_MS);
        }
      });
    });
    describe("With everything equal, the hold passed, and a mark on schedule only", () => {
      it("the release finishes", () => {
        expect(saves(tick(heldFifteen()))).toHaveLength(3);
      });
    });
    describe("With everything equal for 15 min but the link down", () => {
      it("nothing is saved and the hold starts again", () => {
        const down = { ...heldFifteen(), links: { z2m: false } };
        const result = tick(down);
        expect(saves(result)).toEqual([]);
        expect(vmOf(result).equalSince).toBeUndefined();
      });
    });
    describe("With a value changing back during the hold", () => {
      const world = releasedEqual();
      const first = tick(world);
      const changed = withValues(next(world, first, 5 * MINUTE_MS), { sensor_source: "external" });
      it("equalSince is cleared and the original is published again", () => {
        expect(vmOf(first).equalSince).toBe(nowOf(world));
        const result = tick(changed);
        expect(vmOf(result).equalSince).toBeUndefined();
        expect(publishes(valveEffects(result))).toEqual([{ sensor_source: "internal" }]);
      });
    });
    describe("With an original that is unknown", () => {
      it("that setting is never published and does not block the finish", () => {
        const record: ValveRecord = {
          valveId: V,
          profile: "sonoff_trvzb",
          adoptedAt: NOW_MS - HOUR_MS,
          originals: { sensor_source: null },
        };
        const ledger: Ledger = withRecord(EMPTY_LEDGER, record);
        const world = withValues({ ...releasedEqual(), ledger }, { sensor_source: "external" });
        const t = nowOf(world);
        const first = tick(world);
        expect(publishes(valveEffects(first))).toEqual([]);
        const heardWorld = hear({ ...world, memory: first.memory }, {}, t + MINUTE_MS);
        const result = tick(later(heardWorld, RELEASE_HOLD_MS));
        expect(publishes(valveEffects(result))).toEqual([]);
        expect(saves(result)).toHaveLength(3);
      });
    });
    describe("With a release ordered under a clock 1 h fast, the clock then corrected, and the valve equal since", () => {
      /** Ordered at T + 1 h; ticked every 15 min from T until the order, heard 1 min after it. */
      function aheadOrder(ms: number): World {
        const base = equalWorld();
        const orderedAt = nowOf(base) + HOUR_MS;
        const world = released(base, orderedAt);
        let current = world;
        while (nowOf(current) < orderedAt) {
          const result = tick(current);
          current = next(current, result, 15 * MINUTE_MS);
        }
        const heardWorld = hear(current, {}, orderedAt + MINUTE_MS);
        return { ...heardWorld, now: atTime(orderedAt + ms) };
      }
      it("nothing is saved before the hold has passed from the order", () => {
        expect(saves(tick(aheadOrder(5 * MINUTE_MS)))).toEqual([]);
      });
      it("the release finishes once the hold has passed from the order", () => {
        expect(kindsOf(saves(tick(aheadOrder(RELEASE_HOLD_MS))))).toEqual([
          "saveLedger",
          "writeOriginalsCopy",
          "saveConfig",
        ]);
      });
    });
    describe("With a valve releasing for 7 h", () => {
      it("a release_stalled problem", () => {
        const base = equalWorld();
        const world = released(base, nowOf(base) - RELEASE_STALLED_AFTER_MS - HOUR_MS);
        expect(problemsOf(tick(world), "release_stalled").map((p) => p.subject.id)).toEqual([V]);
        expect(
          problemsOf(tick(released(base, nowOf(base) - 5 * HOUR_MS)), "release_stalled"),
        ).toEqual([]);
      });
    });
    describe("With a release whose orderedAt is later than now", () => {
      const base = withValues(equalWorld(), { sensor_source: "external" });
      const future = released(base, nowOf(base) + HOUR_MS);
      const configSaves = (result: TickResult): readonly Effect[] =>
        result.effects.filter((e) => e.kind === "saveConfig");
      it("effects include saveConfig with orderedAt = now", () => {
        const [save, ...rest] = configSaves(tick(future));
        if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
        expect(rest).toEqual([]);
        expect(save.stored.releasing.get(V)).toBe(nowOf(future));
      });
      it("the release proceeds as if ordered now", () => {
        const now = released(base, nowOf(base));
        expect(valveEffects(tick(future))).toEqual(valveEffects(tick(now)));
        expect(publishes(valveEffects(tick(future)))).toEqual([{ sensor_source: "internal" }]);
      });
      it("the hold is counted from the clamped time: equal for 15 min, the release finishes", () => {
        const world = released(equalWorld(), nowOf(equalWorld()) + HOUR_MS);
        const t = nowOf(world);
        const first = tick(world);
        const save = first.effects.find((e) => e.kind === "saveConfig");
        if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
        const kept = { ...world, memory: first.memory, stored: save.stored };
        const heardWorld = hear(kept, {}, t + MINUTE_MS);
        const marked = updateVm(heardWorld, (vm) => mark(vm, ["schedule"], t + 2 * MINUTE_MS));
        const result = tick(later(marked, RELEASE_HOLD_MS));
        expect(kindsOf(saves(result))).toContain("saveLedger");
      });
      it("release_stalled fires measured from the clamped time", () => {
        const save = configSaves(tick(future))[0];
        if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
        const clamped = { ...future, stored: save.stored };
        const near = later(clamped, RELEASE_STALLED_AFTER_MS - MINUTE_MS);
        const past = later(clamped, RELEASE_STALLED_AFTER_MS + MINUTE_MS);
        expect(problemsOf(tick(near), "release_stalled")).toEqual([]);
        expect(problemsOf(tick(past), "release_stalled").map((p) => p.subject.id)).toEqual([V]);
      });
      it("a stray one is dropped in the same single saveConfig", () => {
        const stray = {
          ...released(base, nowOf(base) + HOUR_MS),
          ledger: EMPTY_LEDGER,
        };
        const [save, ...rest] = tick(stray).effects.filter((e) => e.kind === "saveConfig");
        if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
        expect(rest).toEqual([]);
        expect(save.stored.releasing.has(V)).toBe(false);
      });
    });
    describe("With a release whose orderedAt is not later than now", () => {
      it("no extra saveConfig", () => {
        const base = withValues(equalWorld(), { sensor_source: "external" });
        expect(saves(tick(released(base, nowOf(base))))).toEqual([]);
        expect(saves(tick(released(base, nowOf(base) - HOUR_MS)))).toEqual([]);
      });
    });
    describe("With a stray valve", () => {
      it("one saveConfig that drops it from releasing and no other effect for it", () => {
        const world = {
          ...released(withValues(equalWorld(), { sensor_source: "external" })),
          ledger: EMPTY_LEDGER,
        };
        const result = tick(world);
        expect(kindsOf(result.effects)).toEqual(["saveConfig"]);
        const save = result.effects[0];
        if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
        expect(save.stored.releasing.has(V)).toBe(false);
      });
    });
    describe("With a valve released to equality, re-added, and removed again later", () => {
      it("the hold starts anew: no saves in the first tick after the second removal", () => {
        const world = releasedEqual();
        const t = nowOf(world);
        const first = tick(world);
        const heardWorld = hear({ ...world, memory: first.memory }, {}, t + MINUTE_MS);
        const back = later(readded(heardWorld), 10 * MINUTE_MS);
        const second = tick(back);
        expect(vmOf(second).equalSince).toBeUndefined();
        const again = released(next(back, second, 10 * MINUTE_MS));
        const result = tick(again);
        expect(saves(result)).toEqual([]);
        expect(vmOf(result).equalSince).toBe(nowOf(again));
      });
    });
    describe("Always", () => {
      it("a saveConfig from tick keeps the config and its revision", () => {
        const base = { ...released(equalWorld()), ledger: EMPTY_LEDGER };
        const stored = storedOf(base);
        const world = { ...base, stored: { ...stored, revision: 7 } };
        const save = tick(world).effects.find((e) => e.kind === "saveConfig");
        if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
        expect(save.stored.config).toBe(stored.config);
        expect(save.stored.revision).toBe(7);
        const finished = tick(heldFifteen()).effects.find((e) => e.kind === "saveConfig");
        if (finished?.kind !== "saveConfig") throw new Error("expected saveConfig");
        expect(finished.stored.revision).toBe(storedOf(heldFifteen()).revision);
      });
    });
  });

  describe("tick — clock set back", () => {
    /** Applies link_up for z2m at the world's now, as the shell does when the clock was set. */
    function linkUp(world: World): World {
      const specs = new Map<string, ValveSpec>();
      for (const [id, view] of world.devices) if (view.spec !== undefined) specs.set(id, view.spec);
      const states = new Map<string, DeviceState>();
      for (const [id, view] of world.devices) {
        if (view.state !== undefined) states.set(id, view.state);
      }
      const event: Event = { kind: "link_up", transport: "z2m" };
      const inbox = applyEvent({ states, memory: world.memory }, event, specs, nowOf(world));
      const view = viewOf(world);
      return withView({ ...world, memory: inbox.memory }, { ...view, state: inbox.states.get(V) });
    }
    /**
     * A fed TRVZB with one day differing that wrote and pushed under a clock 2 h fast; the clock is
     * then set back by 2 h and link_up is applied. The world is 30 s (one tick) after the link_up.
     */
    function setBack(): World {
      const base = withValues(fedWorld(), { [DAY_KEYS.mon]: OTHER_DAY });
      // Heard during the fast period, so the valve stays live.
      const heard = hear(hear(base, {}, nowOf(base) + HOUR_MS), {}, nowOf(base) + 2 * HOUR_MS);
      const fast = later(heard, 2 * HOUR_MS);
      const ahead = tick(withSensor(fast, freshReading(fast, 20)));
      expect(kindsOf(valveEffects(ahead))).toEqual(["pushTemperature", "publish"]);
      const back = later(linkUp({ ...base, memory: ahead.memory }), 30 * SECOND_MS);
      return withSensor(back, freshReading(back, 20));
    }
    describe("With memory stamped 2 h ahead and link_up applied after the clock was set back by 2 h", () => {
      it("the next tick sends a refresh", () => {
        expect(valveEffects(tick(setBack()))).toContainEqual({
          kind: "refresh",
          valveId: V,
          days: false,
        });
      });
      it("after the answer, the differing day is published again once its backoff has passed from the link_up", () => {
        const world = setBack();
        const first = tick(world);
        const answered = hear({ ...world, memory: first.memory }, {}, nowOf(world) + SECOND_MS);
        // Two writes of this week are recorded in the window, so the backoff is 10 min.
        const [, effects] = drive(later(answered, 10 * MINUTE_MS), 2, 30 * SECOND_MS);
        expect(publishes(effects).some((v) => DAY_KEYS.mon in v)).toBe(true);
      });
      it("a changed room temperature is pushed once the push interval has passed from the link_up", () => {
        const world = setBack();
        const first = tick(world);
        const due = next(world, first, DEFAULT_SETTINGS.externalWriteIntervalMs);
        const warm = withSensor(due, freshReading(due, 21));
        expect(valveEffects(tick(warm))).toContainEqual({
          kind: "pushTemperature",
          valveId: V,
          celsius: 21,
        });
      });
    });
  });

  describe("tick — rooms from the house", () => {
    /** A settled managed TRV-ZBT, so a changed week is published at the next tick. */
    function zbtWorld(): World {
      return settled(makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) }));
    }

    function liveHouseOf(world: World): HouseInput & { kind: "live" } {
      if (world.house.kind !== "live") throw new Error("the builder house is live");
      return world.house;
    }

    describe("With house frozen on a saved membership that holds a managed valve", () => {
      it("the valve gets its schedule as with a live house", () => {
        const live = withWeekDay(zbtWorld(), OTHER_DAY);
        const frozen: World = {
          ...live,
          house: { kind: "frozen", membership: liveHouseOf(live).membership, reason: "link_down" },
        };
        expect(publishes(valveEffects(tick(live)))).toEqual([sevenDays(OTHER_DAY)]);
        expect(ownEffects(tick(frozen))).toEqual(ownEffects(tick(live)));
      });
    });

    describe("With house unlinked and a managed valve", () => {
      it("no effect names the valve", () => {
        const live = withWeekDay(zbtWorld(), OTHER_DAY);
        expect(valveEffects(tick({ ...live, house: { kind: "unlinked" } }))).toEqual([]);
      });
    });

    describe("With a room that has no entry", () => {
      it("its valve gets the default schedule", () => {
        const base = zbtWorld();
        const stored = storedOf(base);
        const other = {
          id: "other",
          name: "Other",
          defaultWeek: weekOf(OTHER_DAY.map((p) => ({ ...p, preset: undefined }))),
          seasons: {},
          houseModes: {},
          childLock: undefined,
        };
        const config = {
          ...stored.config,
          schedules: [...stored.config.schedules, other],
          defaultScheduleId: "other",
          rooms: new Map(),
        };
        const world: World = { ...base, stored: { ...stored, config } };
        expect(publishes(valveEffects(tick(world)))).toEqual([sevenDays(OTHER_DAY)]);
      });
    });

    describe("With a saved membership that lists the valve under two areas (a hand edit)", () => {
      it("the valve follows the first area's room, the one its pending entry would name", () => {
        const base = withWeekDay(zbtWorld(), OTHER_DAY);
        const stored = storedOf(base);
        const third = {
          id: "third",
          name: "Third",
          defaultWeek: weekOf(THIRD_DAY.map((p) => ({ ...p, preset: undefined }))),
          seasons: {},
          houseModes: {},
          childLock: undefined,
        };
        const entry = (scheduleId: string): RoomEntry => ({
          scheduleId,
          sensors: [],
          presets: NO_PRESETS,
          overrideEnd: undefined,
          overrideDurationMs: undefined,
          contacts: [],
          window: NO_WINDOW_PATCH,
          seasonOff: NO_SEASON_OFF_PATCH,
          houseModeChange: undefined,
          childLock: undefined,
          heatNetwork: undefined,
          heatRequest: "count",
          limits: undefined,
          overrideMaxMs: undefined,
          houseModes: undefined,
        });
        const config = {
          ...stored.config,
          schedules: [...stored.config.schedules, third],
          rooms: new Map([
            ["alpha", entry(BUILDER_SCHEDULE)],
            ["zeta", entry("third")],
          ]),
        };
        const membership: AreaMembership = {
          rooms: new Map([
            ["alpha", { name: "Alpha", valveIds: [V] }],
            ["zeta", { name: "Zeta", valveIds: [V] }],
          ]),
          ignored: [],
        };
        const world: World = {
          ...base,
          stored: { ...stored, config, membership },
          house: { kind: "live", membership, notInHa: [] },
        };
        expect(publishes(valveEffects(tick(world)))).toEqual([sevenDays(OTHER_DAY)]);
        expect(preview(world).map((write) => write.values)).toContainEqual(sevenDays(OTHER_DAY));
      });
    });
  });

  describe("tick — robustness", () => {
    describe("With any World built from arbitrary values (fast-check)", () => {
      fcTest.prop([arbRun])("never throws", ({ world, steps }) => {
        expect(() => runAll(world, steps)).not.toThrow();
      });
      fcTest.prop([arbRun])(
        "never returns a publish, publishSetpoint, pushTemperature or refresh for a valve that is not managed or releasing after the tick's reconcile, except a refresh for a pending one",
        ({ world, steps }) => {
          for (const [w, result] of runAll(world, steps)) {
            const kinds = reconciledKinds(w);
            for (const effect of result.effects) {
              if (!("valveId" in effect)) continue;
              const allowed =
                effect.kind === "refresh"
                  ? ["managed", "releasing", "pending"]
                  : ["managed", "releasing"];
              expect(allowed).toContain(kinds.get(effect.valveId));
            }
          }
        },
      );
      fcTest.prop([arbRun])(
        "never returns a publish, publishSetpoint or pushTemperature while writes are held",
        ({ world, steps }) => {
          for (const [w, result] of runAll(world, steps)) {
            if (w.stored?.config.settings.holdWrites !== true) continue;
            const writes = result.effects.filter(
              (e) =>
                e.kind === "publish" ||
                e.kind === "publishSetpoint" ||
                e.kind === "pushTemperature",
            );
            expect(writes).toEqual([]);
          }
        },
      );
      fcTest.prop([arbRun])(
        "never returns more than one of refresh, publish and publishSetpoint for one valve",
        ({ world, steps }) => {
          for (const [, result] of runAll(world, steps)) {
            const count = new Map<string, number>();
            for (const effect of result.effects) {
              if (
                effect.kind !== "refresh" &&
                effect.kind !== "publish" &&
                effect.kind !== "publishSetpoint"
              ) {
                continue;
              }
              count.set(effect.valveId, (count.get(effect.valveId) ?? 0) + 1);
            }
            for (const n of count.values()) expect(n).toBeLessThanOrEqual(1);
          }
        },
      );
      fcTest.prop([arbRun])(
        "never returns, for a releasing valve, a publish holding a key of a group whose spec says it is not captured",
        ({ world, steps }) => {
          for (const [w, result] of runAll(world, steps)) {
            const kinds = reconciledKinds(w);
            for (const effect of result.effects) {
              if (effect.kind !== "publish" || kinds.get(effect.valveId) !== "releasing") continue;
              const spec = w.devices.get(effect.valveId)?.spec;
              for (const key of Object.keys(effect.values) as SettingKey[]) {
                const groupSpec = spec?.groups.find((g) => g.group === groupOf(key));
                expect(groupSpec?.capture).toBe(true);
              }
            }
          }
        },
      );
    });
  });

  describe("preview", () => {
    function twoDaysAndSource(): World {
      return withValues(equalWorld(), {
        day_tue: OTHER_DAY,
        day_wed: OTHER_DAY,
        sensor_source: "external",
      });
    }
    describe('With a TRVZB that has no marks, two days differing and source "internal"', () => {
      it("lists the two days, then the source", () => {
        expect(preview(twoDaysAndSource())).toEqual([
          {
            valveId: V,
            values: { day_tue: BUILDER_DAY, day_wed: BUILDER_DAY },
            current: { day_tue: OTHER_DAY, day_wed: OTHER_DAY },
          },
          {
            valveId: V,
            values: { sensor_source: "internal" },
            current: { sensor_source: "external" },
          },
        ]);
      });
    });
    describe("With a TRV-ZBT never heard from", () => {
      it("lists the seven days with nothing in current, then active_group, the source, the frost protection and auto", () => {
        const world = withState(makeManaged({ model: "trv_zbt" }), undefined);
        expect(preview(world)).toEqual([
          { valveId: V, values: sevenDays(BUILDER_DAY), current: {} },
          { valveId: V, values: { active_group: 3 }, current: {} },
          { valveId: V, values: { sensor_source: "internal" }, current: {} },
          { valveId: V, values: { frost_protection: 7 }, current: {} },
          { valveId: V, values: { system_mode: "auto" }, current: {} },
        ]);
      });
    });
    describe("With a TRV-ZBT in sync and the room's week then changed", () => {
      it("lists the seven days of the new week, with the observed days in current", () => {
        const base = settled(
          makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) }),
        );
        expect(preview(base)).toEqual([]);
        expect(preview(withWeekDay(base, OTHER_DAY))).toEqual([
          { valveId: V, values: sevenDays(OTHER_DAY), current: sevenDays(BUILDER_DAY) },
        ]);
      });
    });
    describe("With holdWrites true, the link down and every group in backoff", () => {
      it("lists the same writes", () => {
        const base = twoDaysAndSource();
        const t = nowOf(base);
        let world = held({ ...base, links: { z2m: false } });
        world = updateVm(world, (vm) => {
          let next = vm;
          for (const group of ["schedule", "sensor_source"] as const) {
            next = charge(next, group, t - 20 * SECOND_MS, false);
            next = charge(next, group, t - 10 * SECOND_MS, false);
          }
          return next;
        });
        expect(preview(world)).toEqual(preview(base));
        expect(preview(world)).toHaveLength(2);
      });
    });
    describe("With everything equal and no marks", () => {
      it("returns nothing", () => {
        expect(preview(equalWorld())).toEqual([]);
      });
    });
    describe("With everything equal and sensor_source marked", () => {
      it("returns nothing", () => {
        const base = equalWorld();
        expect(preview(updateVm(base, (vm) => mark(vm, ["sensor_source"], nowOf(base))))).toEqual(
          [],
        );
      });
    });
    describe("With everything equal and schedule marked", () => {
      it("lists the seven days once", () => {
        const base = equalWorld();
        const world = updateVm(base, (vm) => mark(vm, ["schedule"], nowOf(base)));
        expect(preview(world)).toEqual([
          { valveId: V, values: sevenDays(BUILDER_DAY), current: sevenDays(BUILDER_DAY) },
        ]);
      });
    });
    describe("With a valve that has no ValveMemory yet and equal values", () => {
      it("lists the seven days once and not the source (a new valve's schedule is asserted)", () => {
        const world = makeManaged({ state: makeState({ values: EQUAL }) });
        expect(world.memory.valves.has(V)).toBe(false);
        expect(preview(world)).toEqual([
          { valveId: V, values: sevenDays(BUILDER_DAY), current: sevenDays(BUILDER_DAY) },
        ]);
      });
    });
    describe("With a room that has no sensors", () => {
      it('the listed source is "internal"', () => {
        const world = withValues(equalWorld(), { sensor_source: "external" });
        expect(preview(world)).toEqual([
          {
            valveId: V,
            values: { sensor_source: "internal" },
            current: { sensor_source: "external" },
          },
        ]);
      });
    });
    describe("With a releasing TRVZB whose source differs from the original", () => {
      it("lists the source and no day", () => {
        const world = released(
          withValues(equalWorld(), { ...sevenDays(THIRD_DAY), sensor_source: "external" }),
        );
        expect(preview(world)).toEqual([
          {
            valveId: V,
            values: { sensor_source: "internal" },
            current: { sensor_source: "external" },
          },
        ]);
      });
    });
    describe("With a valve whose schedule was asserted more than 24 h ago", () => {
      it("lists the seven days like tick does", () => {
        const base = equalWorld();
        let world = base;
        // Heard every hour, so the valve never turns silent.
        for (let hour = 1; hour <= 25; hour++) {
          world = hear(world, {}, nowOf(base) + hour * HOUR_MS - MINUTE_MS);
        }
        world = later(world, 25 * HOUR_MS);
        expect(vmOf(world).groups.schedule?.mark).toBeUndefined();
        const result = tick(world);
        const heardAgain = hear({ ...world, memory: result.memory }, {}, nowOf(world) + SECOND_MS);
        const written = tick(later(heardAgain, 3 * SECOND_MS));
        expect(publishes(valveEffects(written))).toEqual([sevenDays(BUILDER_DAY)]);
        expect(preview(world)).toEqual([
          { valveId: V, values: sevenDays(BUILDER_DAY), current: sevenDays(BUILDER_DAY) },
        ]);
      });
    });
    describe("With a pending, orphan or frozen valve", () => {
      it("lists nothing for it", () => {
        const base = withValues(equalWorld(), { day_sat: OTHER_DAY });
        expect(preview(base)).toHaveLength(1);
        const worlds: readonly World[] = [
          { ...base, ledger: EMPTY_LEDGER },
          withRooms(base, () => []),
          { ...base, ledger: undefined },
        ];
        for (const world of worlds) expect(preview(world)).toEqual([]);
      });
    });
  });

  describe("tick — joins, pending valves and releases", () => {
    const V2 = "z2m:0x00124b0000000002";
    /** The builder room's TRVZB without a ledger record, heard just now holding `values`. */
    const joining = (
      values: SettingValues = { sensor_source: "internal", ...BUILDER_THERMOSTAT },
    ): World => ({
      ...makeManaged({ state: makeState({ values, heardAgoMs: 0 }), expectation: null }),
      ledger: EMPTY_LEDGER,
    });
    /** Adds V2 to the builder room: a TRVZB without a record that has sent no message. */
    const withPendingV2 = (world: World): World => {
      const placed = withRooms(world, (rooms) =>
        rooms.map((room) => ({ ...room, valves: [...room.valves, { valveId: V2 }] })),
      );
      return withView(
        placed,
        { name: "second", spec: makeSpec("trvzb"), usable: true, state: undefined },
        V2,
      );
    };
    const VALVE_WRITES = new Set(["publish", "publishSetpoint", "pushTemperature"]);

    describe("With a valve that joins this tick", () => {
      /** A valve that was pending, has been asked and answered, and now joins: one day differs. */
      const answered = (): World => ({
        ...withValues(equalWorld(), { day_sat: OTHER_DAY, ...BUILDER_THERMOSTAT }),
        ledger: EMPTY_LEDGER,
      });
      it("the effects start with saveLedger and writeOriginalsCopy", () => {
        expect(kindsOf(tick(answered()).effects).slice(0, 2)).toEqual([
          "saveLedger",
          "writeOriginalsCopy",
        ]);
        expect(kindsOf(tick(joining()).effects).slice(0, 2)).toEqual([
          "saveLedger",
          "writeOriginalsCopy",
        ]);
      });
      it("the valve's writes come after them", () => {
        const result = tick(answered());
        expect(kindsOf(result.effects)).toEqual(["saveLedger", "writeOriginalsCopy", "publish"]);
        expect(publishes(valveEffects(result))).toEqual([{ day_sat: BUILDER_DAY }]);
      });
    });
    describe("With a pending valve that is not observable", () => {
      it("one paced refresh is its only effect", () => {
        const world = withState(joining(), undefined);
        const first = tick(world);
        expect(ownEffects(first)).toEqual([{ kind: "refresh", valveId: V, days: false }]);
        expect(tick(next(world, first, MINUTE_MS)).effects).toEqual([]);
      });
    });
    // With no schedule nothing joins (R7), so a valve without a record waits for nothing.
    describe("With a config that has no schedule and a room holding a valve without a record", () => {
      const world = ((): World => {
        const base = withState(joining(), undefined);
        const stored = storedOf(base);
        const config = { ...stored.config, schedules: [], defaultScheduleId: undefined };
        return { ...base, stored: { ...stored, config } };
      })();
      it("it is not pending: no membership, no ask, no valve_pending problem, no pending entry", () => {
        const kinds = memberships(
          world.configState,
          world.stored,
          world.ledger,
          roomsOf(world.configState, world.stored, world.house),
          world.house.kind,
        );
        expect(kinds.has(V)).toBe(false);
        const result = tick(world);
        expect(ownEffects(result)).toEqual([]);
        expect(problemsOf(result, "valve_pending")).toEqual([]);
        expect(result.pending).toEqual([]);
      });
    });
    describe("With a pending valve and a managed valve in one room", () => {
      it("the managed valve is written as without the pending one", () => {
        const world = withValues(equalWorld(), { day_sat: OTHER_DAY });
        const alone = valveEffects(tick(world));
        expect(publishes(alone)).toHaveLength(1);
        const shared = tick(withPendingV2(world));
        expect(valveEffects(shared)).toEqual(alone);
        expect(valveEffects(shared, V2)).toEqual([{ kind: "refresh", valveId: V2, days: false }]);
      });
    });
    describe("With a valve released this tick while writes are not held", () => {
      it("its originals are written", () => {
        const world = withRooms(withValues(equalWorld(), { sensor_source: "external" }), (rooms) =>
          rooms.map((room) => ({ ...room, valves: [] })),
        );
        const result = tick(world);
        const saved = result.effects.find((e) => e.kind === "saveConfig");
        expect(saved?.kind === "saveConfig" && saved.stored.releasing.get(V)).toBe(nowOf(world));
        expect(publishes(valveEffects(result))).toEqual([{ sensor_source: "internal" }]);
      });
    });
    describe("With writes held", () => {
      it("joins still record originals and no valve is written", () => {
        const result = tick(held(joining()));
        expect(kindsOf(result.effects).slice(0, 2)).toEqual(["saveLedger", "writeOriginalsCopy"]);
        const saved = result.effects[0];
        expect(saved?.kind === "saveLedger" && saved.ledger.records.get(V)?.originals).toEqual({
          sensor_source: "internal",
          ...BUILDER_THERMOSTAT,
        });
        expect(result.effects.filter((e) => VALVE_WRITES.has(e.kind))).toEqual([]);
      });
    });

    describe("problems", () => {
      const frozen = (reason: "not_loaded" | "link_down"): World => {
        const world = equalWorld();
        return {
          ...world,
          house: { kind: "frozen", membership: storedOf(world).membership, reason },
        };
      };
      describe("With house unlinked", () => {
        it("ha_link_required", () => {
          const result = tick({ ...equalWorld(), house: { kind: "unlinked" } });
          expect(problemsOf(result, "ha_link_required")).toEqual([
            {
              kind: "ha_link_required",
              subject: { kind: "system", id: "heatmaster" },
              severity: "error",
              data: {},
            },
          ]);
        });
      });
      describe("With house frozen before the first load", () => {
        it("rooms_frozen with reason not_loaded", () => {
          expect(problemsOf(tick(frozen("not_loaded")), "rooms_frozen")).toEqual([
            {
              kind: "rooms_frozen",
              subject: { kind: "system", id: "heatmaster" },
              severity: "warning",
              data: { reason: "not_loaded" },
            },
          ]);
        });
      });
      describe("With house frozen after the link went down", () => {
        it("rooms_frozen with reason link_down", () => {
          expect(problemsOf(tick(frozen("link_down")), "rooms_frozen").map((p) => p.data)).toEqual([
            { reason: "link_down" },
          ]);
        });
      });
      describe("With a config with no schedule and a room", () => {
        it("no_schedule", () => {
          const world = makeWorld({
            config: {
              ...storedOf(makeWorld()).config,
              schedules: [],
              defaultScheduleId: undefined,
            },
            house: {
              kind: "live",
              membership: makeMembership({ [BUILDER_ROOM]: [V] }),
              notInHa: [],
            },
          });
          expect(problemsOf(tick(world), "no_schedule")).toEqual([
            {
              kind: "no_schedule",
              subject: { kind: "system", id: "heatmaster" },
              severity: "warning",
              data: {},
            },
          ]);
          expect(problemsOf(tick(makeWorld()), "no_schedule")).toEqual([]);
        });
      });
      describe("With a pending valve", () => {
        it("valve_pending with its reason and room", () => {
          const result = tick(joining(BUILDER_THERMOSTAT));
          expect(problemsOf(result, "valve_pending")).toEqual([
            {
              kind: "valve_pending",
              subject: { kind: "valve", id: V },
              severity: "warning",
              data: {
                reason: "originals_unreadable",
                roomId: BUILDER_ROOM,
                settings: "sensor_source",
              },
            },
          ]);
          expect(result.pending).toEqual([
            {
              valveId: V,
              roomId: BUILDER_ROOM,
              reason: "originals_unreadable",
              unreadable: ["sensor_source"],
            },
          ]);
        });
      });
      describe("With a valve in notInHa", () => {
        it("valve_not_in_ha", () => {
          const world = equalWorld();
          const house: HouseInput = {
            kind: "live",
            membership: storedOf(world).membership ?? makeMembership({}),
            notInHa: [V],
          };
          expect(problemsOf(tick({ ...world, house }), "valve_not_in_ha")).toEqual([
            {
              kind: "valve_not_in_ha",
              subject: { kind: "valve", id: V },
              severity: "warning",
              data: {},
            },
          ]);
        });
      });
    });
  });

  describe("tick — start buckets", () => {
    const fresh = (buckets: World["buckets"]): World => ({
      ...equalWorld(),
      memory: EMPTY_MEMORY,
      buckets,
    });
    describe("With a valve that has no memory and a stamp for it", () => {
      it("its memory starts with the bucket the stamp carries", () => {
        const base = fresh(undefined);
        const now = nowOf(base);
        const world = fresh({ stamps: new Map([[V, now + 2.5 * REFILL_MS]]), fallback: 0 });
        expect(tokensAt(vmOf(tick(world)), now)).toBeCloseTo(BUCKET - 2.5 - 1, 9);
      });
    });
    describe("With a valve that has no memory and no stamp", () => {
      it("its memory starts with the fallback bucket", () => {
        const now = nowOf(fresh(undefined));
        const empty = fresh({ stamps: new Map(), fallback: now + BUCKET * REFILL_MS });
        expect(tokensAt(vmOf(tick(empty)), now)).toBe(0);
        const full = fresh({ stamps: new Map(), fallback: 0 });
        // The valve has not been heard, so the tick asks it once: one token.
        expect(tokensAt(vmOf(tick(full)), now)).toBe(BUCKET - 1);
      });
    });
    describe("With a valve that has no memory and an empty bucket (a restart)", () => {
      const now = nowOf(fresh(undefined));
      const world = fresh({ stamps: new Map([[V, now + BUCKET * REFILL_MS]]), fallback: 0 });
      it("the first tick asks it to report, without a token", () => {
        const result = tick(world);
        expect(valveEffects(result)).toEqual([{ kind: "refresh", valveId: V, days: false }]);
        expect(tokensAt(vmOf(result), now)).toBe(0);
      });
      it("the next tick, 2 min later and with the valve not heard again, does not ask again", () => {
        const first = tick(world);
        expect(valveEffects(tick(next(world, first, 2 * MINUTE_MS + 1)))).toEqual([]);
      });
      it("its memory stamps the free ask now", () => {
        expect(vmOf(tick(world)).freeAskAt).toBe(now);
      });
    });
    describe("With an empty bucket and a free ask 29 min / 30 min before the start", () => {
      it("the first tick does not ask / asks", () => {
        const now = nowOf(fresh(undefined));
        const empty = (ago: number): World =>
          fresh({
            stamps: new Map([[V, now + BUCKET * REFILL_MS]]),
            fallback: 0,
            freeAsks: new Map([[V, now - ago]]),
          });
        expect(valveEffects(tick(empty(29 * MINUTE_MS)))).toEqual([]);
        expect(valveEffects(tick(empty(REFILL_MS)))).toEqual([
          { kind: "refresh", valveId: V, days: false },
        ]);
      });
    });
    describe("With an empty bucket, no free ask stamp and the free ask fallback now (an unreadable file)", () => {
      it("the first tick does not ask", () => {
        const now = nowOf(fresh(undefined));
        const world = fresh({
          stamps: new Map(),
          fallback: now + BUCKET * REFILL_MS,
          freeAsks: new Map(),
          freeAskFallback: now,
        });
        expect(valveEffects(tick(world))).toEqual([]);
      });
    });
    describe("With a valve that already has memory", () => {
      it("the stamps are not applied", () => {
        const base = equalWorld();
        const first = tick(base);
        const held = vmOf(first);
        expect(held.tokens).toBeGreaterThan(0);
        const world = {
          ...base,
          memory: first.memory,
          buckets: { stamps: new Map(), fallback: nowOf(base) + BUCKET * REFILL_MS },
        };
        expect(vmOf(tick(world)).tokens).toBe(held.tokens);
      });
    });
  });

  // The room thermostat (plan 3a, Task 5) ------------------------------------------------------

  /** A second valve of the builder room: a TRV-ZBT. */
  const V2 = "z2m:0x00124b0000000002";

  /** Heat at 22, as an override at 22 wants it. */
  const HEAT_22: ThermostatWanted = { mode: "heat", setpoint: 22, scheduled: false };

  /**
   * The world with the valve's expectation confirmed at `wanted`, its saved week kept: what an
   * earlier tick left when the valve showed it (an override that has since ended, a held value).
   */
  function confirmedAt(world: World, wanted: ThermostatWanted, valveId = V): World {
    const week = world.thermostats?.valves.get(valveId)?.week;
    return withExpectation(world, makeExpectation({ confirmed: wanted, week }), valveId);
  }

  /** The valve shows heat 22 and is confirmed there, as in an override at 22. */
  function overridden(world: World, valveId = V): World {
    return confirmedAt(
      withValues(world, { system_mode: "heat", setpoint: 22 }, valveId),
      HEAT_22,
      valveId,
    );
  }

  /** The world with the room's thermostat set. */
  function withThermostat(world: World, thermostat: Thermostat, roomId = BUILDER_ROOM): World {
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    const rooms = new Map(state.rooms);
    rooms.set(roomId, thermostat);
    return { ...world, thermostats: { ...state, rooms } };
  }

  /** The resolved week holding `day` on every weekday. */
  function everyDay(day: ResolvedDay): ResolvedWeek {
    return { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
  }

  /** The thermostat state after the tick, which must be readable. */
  function stateAfter(result: TickResult): ThermostatState {
    if (result.thermostats === undefined) throw new Error("the state is unreadable");
    return result.thermostats;
  }

  /** An override at 22 made `agoMs` before the world's now, ending in an hour unless told. */
  function overrideAt(
    world: World,
    agoMs: number,
    over: Parameters<typeof makeThermostat>[0] = {},
  ) {
    return makeThermostat({
      since: nowOf(world) - agoMs,
      endsAt: nowOf(world) + HOUR_MS,
      ...over,
    });
  }

  /** A settled TRV-ZBT in the builder room showing `EQUAL_ZBT`, on the builder week unless told. */
  function zbtWorld(day?: ResolvedDay): World {
    const base = makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) });
    return settled(day === undefined ? base : withWeekDay(base, day));
  }

  /** The builder room holding the TRVZB `V` and the TRV-ZBT `V2`, both equal, settled. */
  function pairWorld(sensors: readonly SensorRef[] = []): World {
    const base = makeManaged({ sensors, state: makeState({ values: EQUAL }) });
    const placed = withRooms(base, (rooms) =>
      rooms.map((room) => ({ ...room, valves: [...room.valves, { valveId: V2 }] })),
    );
    const ledger = withRecord(placed.ledger ?? EMPTY_LEDGER, {
      valveId: V2,
      profile: "sonoff_trv_zbt",
      adoptedAt: NOW_MS - 24 * HOUR_MS,
      originals: makeOriginals("trv_zbt"),
    });
    const world = withView(
      { ...placed, ledger },
      {
        name: "second",
        spec: makeSpec("trv_zbt"),
        usable: true,
        state: makeState({ values: EQUAL_ZBT }),
      },
      V2,
    );
    return settled(sensors.length > 0 ? withSensor(world, reading(20)) : world);
  }

  /** The publishes that carry a mode or a setpoint. */
  function thermostatWrites(effects: readonly Effect[], valveId?: string): readonly Effect[] {
    return effects.filter(
      (e) =>
        e.kind === "publish" &&
        (valveId === undefined || e.valveId === valveId) &&
        ("system_mode" in e.values || "setpoint" in e.values),
    );
  }

  /**
   * Where the thermostat state is saved, -1 for never. With `world`, a save that only differs from
   * the world's state in its notices (a problem's first sighting, plan 4b) does not count.
   */
  function saveIndex(result: TickResult, world?: World): number {
    return result.effects.findIndex(
      (e) =>
        e.kind === "saveThermostats" &&
        (world?.thermostats === undefined ||
          !isDeepStrictEqual(world.thermostats, {
            ...e.state,
            notices: world.thermostats.notices,
          })),
    );
  }

  describe("tick", () => {
    describe("expiry", () => {
      describe("With an override whose endsAt has passed", () => {
        const base = confirmedAt(
          withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
          HEAT_22,
        );
        const world = withThermostat(
          base,
          overrideAt(base, HOUR_MS, { rule: "timer", endsAt: nowOf(base) - MINUTE_MS }),
        );
        const result = tick(world);
        it("the room's thermostat is schedule", () => {
          expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
          expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual(SCHEDULE);
        });
        it("saveThermostats comes before any valve write", () => {
          const writes = thermostatWrites(result.effects);
          expect(writes).not.toEqual([]);
          for (const write of writes) {
            expect(saveIndex(result)).toBeLessThan(result.effects.indexOf(write));
          }
          expect(saveIndex(result)).toBeGreaterThanOrEqual(0);
        });
        it("the valves are wanted in auto", () => {
          expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto" }]);
        });
      });
      describe("With a manual override a week old", () => {
        it("it stays", () => {
          const base = confirmedAt(
            withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
            HEAT_22,
          );
          const manual = overrideAt(base, 7 * 24 * HOUR_MS, { rule: "manual", endsAt: undefined });
          const result = tick(withThermostat(base, manual));
          expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(manual);
          expect(saveIndex(result)).toBe(-1);
        });
      });
      describe("With a TRV-ZBT in heat 22 after a timed override ended, its confirmed week at 19 now", () => {
        it("a publish of system_mode auto and setpoint 19 in one message", () => {
          const base = confirmedAt(
            withValues(zbtWorld(points("00:00/17 06:30/19 22:00/17")), {
              system_mode: "heat",
              setpoint: 22,
            }),
            HEAT_22,
          );
          const ended = overrideAt(base, HOUR_MS, { rule: "timer", endsAt: nowOf(base) });
          const result = tick(withThermostat(base, ended));
          expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto", setpoint: 19 }]);
        });
      });
    });

    describe("desired", () => {
      describe("With a room on its schedule and a TRVZB in heat", () => {
        it("a publish of the thermostat group with system_mode auto", () => {
          // The override that put it there has ended.
          const world = confirmedAt(
            withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
            HEAT_22,
          );
          expect(publishes(valveEffects(tick(world)))).toEqual([{ system_mode: "auto" }]);
        });
      });
      describe("With a room on its schedule and a TRVZB showing auto 23 long after its week was rewritten", () => {
        it("a correcting publish of heat at the value in force, 20 (23 is no value of the week)", () => {
          const world = hear(equalWorld(), { system_mode: "auto", setpoint: 23 });
          expect(publishes(valveEffects(tick(world)))).toEqual([
            { system_mode: "heat", setpoint: 20 },
          ]);
        });
      });
      describe("With a room overridden next_change at 22 and a TRV-ZBT in auto at 22", () => {
        it("a publish with system_mode heat then setpoint 22, both in one message", () => {
          const base = withValues(zbtWorld(), { system_mode: "auto", setpoint: 22 });
          const world = withThermostat(base, overrideAt(base, 10 * MINUTE_MS));
          const [values] = publishes(valveEffects(tick(world)));
          expect(values).toEqual({ system_mode: "heat", setpoint: 22 });
          expect(Object.keys(values ?? {})).toEqual(["system_mode", "setpoint"]);
        });
      });
      describe("With a TRV-ZBT on schedule holding 22 in auto, no value of its week", () => {
        it("a publish of system_mode auto and the value in force", () => {
          // The held value was recorded while the week was unconfirmed (R22 a).
          const world = confirmedAt(withValues(zbtWorld(), { system_mode: "auto", setpoint: 22 }), {
            mode: "auto",
            setpoint: 22,
            scheduled: true,
          });
          expect(publishes(valveEffects(tick(world)))).toEqual([
            { system_mode: "auto", setpoint: 20 },
          ]);
        });
      });
      describe("With a room off", () => {
        it("each valve is wanted off", () => {
          const base = pairWorld();
          const result = tick(withThermostat(base, overrideAt(base, MINUTE_MS, { kind: "off" })));
          expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "off" }]);
          expect(publishes(valveEffects(result, V2))).toEqual([{ system_mode: "off" }]);
        });
      });
      describe("With the frost protection differing", () => {
        it("a publish of frost_protection", () => {
          const world = withValues(equalWorld(), { frost_protection: 10 });
          expect(publishes(valveEffects(tick(world)))).toEqual([{ frost_protection: 7 }]);
        });
      });
      describe("With thermostats undefined", () => {
        const base = withValues(equalWorld(), {
          system_mode: "heat",
          setpoint: 22,
          frost_protection: 10,
        });
        const world: World = { ...base, thermostats: undefined };
        const [, effects] = drive(world, 4, 3 * SECOND_MS);
        it("no publish carries system_mode or setpoint", () => {
          expect(thermostatWrites(effects)).toEqual([]);
        });
        it("frost_protection is still written", () => {
          expect(publishes(effects)).toEqual([{ frost_protection: 7 }]);
        });
        it("problem state_unreadable", () => {
          expect(problemsOf(tick(world), "state_unreadable")).toHaveLength(1);
        });
      });
      describe("With writes held and an override", () => {
        it("nothing is published and the thermostat is kept", () => {
          const base = held(equalWorld());
          const override = overrideAt(base, MINUTE_MS);
          const result = tick(withThermostat(base, override));
          expect(publishes(result.effects)).toEqual([]);
          expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(override);
        });
      });
    });

    describe("settle", () => {
      const settle = (since: (world: World) => number, origin: Thermostat["kind"] = "override") => {
        const base = pairWorld();
        const thermostat = makeThermostat({
          kind: origin === "off" ? "off" : "override",
          since: since(base),
          endsAt: nowOf(base) + HOUR_MS,
        });
        return tick(withThermostat(base, thermostat));
      };
      describe("With a valve-origin override 4 s old", () => {
        it("no valve of the room gets a thermostat write", () => {
          const base = pairWorld();
          const thermostat = overrideAt(base, 4 * SECOND_MS, {
            origin: { source: "valve", valveId: V },
          });
          expect(thermostatWrites(tick(withThermostat(base, thermostat)).effects)).toEqual([]);
        });
      });
      describe("With a climate-origin override 4 s old", () => {
        it("no valve of the room gets a thermostat write", () => {
          const base = pairWorld();
          const thermostat = overrideAt(base, 4 * SECOND_MS, {
            origin: { source: "climate", valveId: undefined },
          });
          expect(thermostatWrites(tick(withThermostat(base, thermostat)).effects)).toEqual([]);
        });
      });
      describe("With an override 11 s old", () => {
        it("every valve that differs gets the thermostat write", () => {
          const result = settle((world) => nowOf(world) - 11 * SECOND_MS);
          expect(publishes(valveEffects(result, V))).toEqual([
            { system_mode: "heat", setpoint: 22 },
          ]);
          expect(publishes(valveEffects(result, V2))).toEqual([
            { system_mode: "heat", setpoint: 22 },
          ]);
        });
      });
      describe("With an override whose since is 1 min in the future", () => {
        it("the thermostat write goes out", () => {
          const result = settle((world) => nowOf(world) + MINUTE_MS);
          expect(thermostatWrites(result.effects, V)).toHaveLength(1);
          expect(thermostatWrites(result.effects, V2)).toHaveLength(1);
        });
      });
      describe("With a resume 1 s old", () => {
        it("the thermostat write goes out", () => {
          // A resume puts the room back on its schedule, which has no start to settle from.
          const shown = withValues(pairWorld(), { system_mode: "heat", setpoint: 22 });
          const base = confirmedAt(shown, HEAT_22);
          const result = tick(withThermostat(base, SCHEDULE));
          expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "auto" }]);
        });
      });
    });

    describe("schedule points", () => {
      describe("With a TRV-ZBT on schedule showing the next point's value 70 s before Heatmaster's point", () => {
        it("no thermostat write", () => {
          // The builder week moves from 17 to 20 at 06:30; the valve's clock runs ahead.
          const base = zbtWorld();
          const tuesday = Temporal.ZonedDateTime.from(
            "2026-11-17T06:28:50+01:00[Europe/Amsterdam]",
          );
          const world = withValues(
            { ...base, now: tuesday },
            { system_mode: "auto", setpoint: 20 },
          );
          expect(thermostatWrites(tick(world).effects)).toEqual([]);
        });
      });
      describe("With a TRV-ZBT on schedule and its week unconfirmed", () => {
        it("it is wanted in auto alone", () => {
          const base = confirmedAt(
            withValues(zbtWorld(), { system_mode: "heat", setpoint: 22 }),
            HEAT_22,
          );
          const changed = withWeekDay(base, OTHER_DAY);
          const first = tick(changed);
          expect(publishes(valveEffects(first))).toEqual([sevenDays(OTHER_DAY)]);
          // The new week is written and not heard since.
          const second = tick(next(changed, first, 3 * SECOND_MS));
          expect(publishes(valveEffects(second))).toEqual([{ system_mode: "auto" }]);
        });
      });
    });

    describe("release", () => {
      describe("With a releasing TRV-ZBT captured in auto and showing auto 17", () => {
        const base = zbtWorld();
        const ledger = withRecord(EMPTY_LEDGER, {
          valveId: V,
          profile: "sonoff_trv_zbt",
          adoptedAt: NOW_MS - 24 * HOUR_MS,
          originals: {
            active_group: 3,
            sensor_source: "internal",
            frost_protection: 7,
            system_mode: "auto",
            setpoint: 17,
          },
        });
        const world = released({ ...base, ledger });
        const [, effects] = drive(world, 10, 3 * MINUTE_MS);
        it("no thermostat candidate, and the release finishes", () => {
          expect(thermostatWrites(effects)).toEqual([]);
          const ledgers = effects.flatMap((e) => (e.kind === "saveLedger" ? [e.ledger] : []));
          expect(ledgers.at(-1)?.records.has(V)).toBe(false);
        });
      });
    });

    describe("effect order", () => {
      describe("With a push due, a frost write on one valve and a thermostat write on another", () => {
        it("the push and the frost publish come before saveThermostats, and the thermostat publish after it", () => {
          // Both valves are fed from the room's sensor.
          let base = pairWorld([SENSOR]);
          base = withValues(base, { sensor_source: "external" }, V2);
          base = withValues(base, { sensor_source: "external", frost_protection: 10 }, V);
          base = withValues(base, { system_mode: "heat", setpoint: 22 }, V2);
          base = confirmedAt(base, HEAT_22, V2);
          base = warmer(base);
          const ended = overrideAt(base, HOUR_MS, { rule: "timer", endsAt: nowOf(base) });
          const result = tick(withThermostat(base, ended));
          const at = (find: (e: Effect) => boolean): number => result.effects.findIndex(find);
          const push = at((e) => e.kind === "pushTemperature" && e.valveId === V);
          const frost = at((e) => e.kind === "publish" && "frost_protection" in e.values);
          const mode = at((e) => e.kind === "publish" && "system_mode" in e.values);
          expect([push, frost, mode].every((i) => i >= 0)).toBe(true);
          expect(push).toBeLessThan(saveIndex(result));
          expect(frost).toBeLessThan(saveIndex(result));
          expect(mode).toBeGreaterThan(saveIndex(result));
        });
      });
    });

    describe("pruning", () => {
      const gone = (world: World): World =>
        withThermostat(world, overrideAt(world, MINUTE_MS), "gone");
      describe("With a saved thermostat for a room that is no longer resolved", () => {
        it("saveThermostats without it", () => {
          const result = tick(gone(equalWorld()));
          const save = result.effects.find((e) => e.kind === "saveThermostats");
          expect(save?.kind === "saveThermostats" && save.state.rooms.has("gone")).toBe(false);
          expect(save).toBeDefined();
        });
      });
      describe("With the house frozen", () => {
        it("the thermostat is kept", () => {
          const base = gone(equalWorld());
          const membership = storedOf(base).membership;
          const world: World = {
            ...base,
            house: { kind: "frozen", membership, reason: "link_down" },
          };
          const result = tick(world);
          expect(stateAfter(result).rooms.has("gone")).toBe(true);
          expect(saveIndex(result, world)).toBe(-1);
        });
      });
    });

    describe("saving", () => {
      describe("With nothing changed", () => {
        it("no saveThermostats", () => {
          const base = overridden(equalWorld());
          expect(saveIndex(tick(withThermostat(base, overrideAt(base, MINUTE_MS))))).toBe(-1);
        });
      });
      describe("By default", () => {
        it("result.thermostats is the state after the tick", () => {
          const base = overridden(equalWorld());
          const kept = withThermostat(base, overrideAt(base, MINUTE_MS));
          expect(tick(kept).thermostats).toBe(kept.thermostats);
          const ended = withThermostat(base, overrideAt(base, HOUR_MS, { endsAt: nowOf(base) }));
          const result = tick(ended);
          const save = result.effects.find((e) => e.kind === "saveThermostats");
          expect(save?.kind === "saveThermostats" ? save.state : undefined).toBe(
            result.thermostats,
          );
          expect(stateAfter(result).rooms.size).toBe(0);
        });
      });
    });

    describe("status", () => {
      describe("With an override at 22 until 18:00", () => {
        const base = equalWorld();
        const until = Temporal.ZonedDateTime.from("2026-11-16T18:00:00+01:00[Europe/Amsterdam]");
        const override = overrideAt(base, MINUTE_MS, { endsAt: until.epochMilliseconds });
        const room = tick(withThermostat(base, override)).rooms.get(BUILDER_ROOM);
        it("the room's thermostat, target 22, limits and end settings are reported", () => {
          expect(room).toMatchObject({
            thermostat: override,
            target: 22,
            limits: { min: 4, max: 35 },
            overrideEnd: DEFAULT_SETTINGS.overrideEnd,
            overrideDurationMs: DEFAULT_SETTINGS.overrideDurationMs,
          });
        });
        it("the room's mode is heat", () => {
          expect(room?.mode).toBe("heat");
        });
      });
      describe("With the room off", () => {
        it("the room's target is undefined and its mode off", () => {
          const base = equalWorld();
          const off = overrideAt(base, MINUTE_MS, { kind: "off" });
          const room = tick(withThermostat(base, off)).rooms.get(BUILDER_ROOM);
          expect(room?.target).toBeUndefined();
          expect(room?.mode).toBe("off");
        });
      });
      describe("With a TRVZB in heat in a room on its schedule", () => {
        it("the valve's sync is pending", () => {
          const world = confirmedAt(
            withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
            HEAT_22,
          );
          expect(statusOf(tick(world)).sync).toBe("pending");
        });
      });
    });
  });

  // Expectations and adoption (plan 3a, Task 6) ------------------------------------------------

  /** A valve that is in no room and has no record. */
  const STRAY = "z2m:0x00124b00000000ff";

  /** The valve's expectation in the tick's saved state. */
  function expectationAfter(result: TickResult, valveId = V): ValveExpectation | undefined {
    return stateAfter(result).valves.get(valveId);
  }

  /** The state of the tick's `saveThermostats`, which must be there. */
  function savedState(result: TickResult): ThermostatState {
    const save = result.effects.find((e) => e.kind === "saveThermostats");
    if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
    return save.state;
  }

  /** Every thermostat publish of the tick comes after its `saveThermostats`. */
  function savedBeforeWrites(result: TickResult): boolean {
    const save = saveIndex(result);
    return (
      save >= 0 &&
      thermostatWrites(result.effects).every((write) => result.effects.indexOf(write) > save)
    );
  }

  /** The house frozen on its saved membership, Home Assistant down. */
  function frozen(world: World): World {
    return {
      ...world,
      house: { kind: "frozen", membership: storedOf(world).membership, reason: "link_down" },
    };
  }

  /** The world as the application finds it after a start: no memory. */
  function restarted(world: World): World {
    return { ...world, memory: EMPTY_MEMORY };
  }

  const AUTO_ON_SCHEDULE: ThermostatWanted = { mode: "auto", setpoint: undefined, scheduled: true };

  describe("tick", () => {
    describe("With thermostats undefined and a valve that differs", () => {
      const world: World = {
        ...withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
        thermostats: undefined,
      };
      const result = tick(world);
      it("nothing is judged and no expectation changes", () => {
        expect(result.thermostats).toBeUndefined();
        expect(saveIndex(result)).toBe(-1);
      });
      it("no thermostat write", () => {
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
    });

    describe("With the house frozen (Home Assistant down) and a knob turned on a TRVZB", () => {
      const base = frozen(withExpectation(pairWorld(), makeExpectation(), STRAY));
      const world = hear(base, { system_mode: "heat", setpoint: 23 });
      const result = tick(world);
      it("an override is adopted and saved before any write to the room's valves", () => {
        expect(savedState(result).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 23,
          origin: { source: "valve", valveId: V },
        });
        expect(savedBeforeWrites(result)).toBe(true);
      });
      it("nothing is pruned", () => {
        expect(savedState(result).valves.has(STRAY)).toBe(true);
      });
    });

    describe("With a page command applied while the house is frozen", () => {
      it("the writes it causes join sent, and nothing is adopted once the house is live", () => {
        const base = frozen(equalWorld());
        const [save] = thermostatCommand(
          base,
          BUILDER_ROOM,
          { kind: "set_target", celsius: 23, end: undefined },
          { source: "api", valveId: undefined },
        );
        if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
        const commanded = later({ ...base, thermostats: save.state }, THERMOSTAT_SETTLE_MS);
        const written = tick(commanded);
        expect(publishes(valveEffects(written))).toEqual([{ system_mode: "heat", setpoint: 23 }]);
        expect(expectationAfter(written)?.sent[0]?.wanted).toEqual({
          mode: "heat",
          setpoint: 23,
          scheduled: false,
        });
        // The TRVZB shows the mode first, at its last manual setpoint; Home Assistant is back.
        const shown = hear(next(commanded, written, SECOND_MS), { system_mode: "heat" });
        const live = { ...shown, house: liveHouse(roomsOf("ok", storedOf(shown), shown.house)) };
        const result = tick(later(live, SECOND_MS));
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(
          save.state.rooms.get(BUILDER_ROOM),
        );
      });
    });

    describe("With a valve whose sent write is unconfirmed 60 s after it was sent and not heard since", () => {
      it("it gets one refresh, and no second one for that write", () => {
        const base = equalWorld();
        const world = withThermostat(base, overrideAt(base, MINUTE_MS));
        const sent = tick(world);
        expect(thermostatWrites(sent.effects)).toHaveLength(1);
        const due = tick(next(world, sent, SENT_RETIRE_MS + SECOND_MS));
        expect(valveEffects(due)).toEqual([{ kind: "refresh", valveId: V, days: false }]);
        const after = tick(next(world, due, SENT_RETIRE_MS + 30 * SECOND_MS));
        expect(valveEffects(after).filter((e) => e.kind === "refresh")).toEqual([]);
      });
    });

    describe("With a person's change on one of two valves", () => {
      const world = hear(pairWorld(), { system_mode: "heat", setpoint: 23 });
      const first = tick(world);
      it("saveThermostats with the override and both expectations comes first", () => {
        const state = savedState(first);
        expect(state.rooms.get(BUILDER_ROOM)).toMatchObject({ kind: "override", target: 23 });
        expect(state.valves.get(V)?.confirmed).toEqual({
          mode: "heat",
          setpoint: 23,
          scheduled: false,
        });
        expect(state.valves.has(V2)).toBe(true);
        expect(savedBeforeWrites(first)).toBe(true);
      });
      it("neither valve is written before THERMOSTAT_SETTLE_MS, the other one after", () => {
        expect(thermostatWrites(first.effects)).toEqual([]);
        const settling = tick(next(world, first, THERMOSTAT_SETTLE_MS - SECOND_MS));
        expect(thermostatWrites(settling.effects)).toEqual([]);
        const settled = tick(next(world, first, THERMOSTAT_SETTLE_MS));
        expect(publishes(valveEffects(settled, V2))).toEqual([
          { system_mode: "heat", setpoint: 23 },
        ]);
        expect(thermostatWrites(settled.effects, V)).toEqual([]);
      });
    });

    describe("With a release in progress for a valve of the room", () => {
      it("its reports are not judged and its expectation is dropped", () => {
        const base = equalWorld();
        const kept = base.thermostats?.valves.get(V);
        const releasing = withExpectation(released(base), kept);
        const result = tick(hear(releasing, { system_mode: "heat", setpoint: 23 }));
        const state = savedState(result);
        expect(state.valves.has(V)).toBe(false);
        expect(state.rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a valve managed again after its release had begun, showing the release's heat 23", () => {
      it("nothing is adopted and it is written auto", () => {
        const world = readded(
          withValues(released(equalWorld()), { system_mode: "heat", setpoint: 23 }),
        );
        const result = tick(world);
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(expectationAfter(result)?.roomId).toBe(BUILDER_ROOM);
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("With a valve that moved to another room", () => {
      it("it is taken over and written what its new room wants", () => {
        const base = equalWorld();
        const moved = withRooms(base, (rooms) => [
          ...rooms.map((room) => ({ ...room, valves: [] })),
          ...rooms.map((room) => ({ ...room, id: "kitchen", name: "Kitchen" })),
        ]);
        const world = withThermostat(moved, overrideAt(moved, MINUTE_MS), "kitchen");
        const result = tick(world);
        expect(expectationAfter(result)?.roomId).toBe("kitchen");
        expect(stateAfter(result).rooms.get("kitchen")).toEqual(
          world.thermostats?.rooms.get("kitchen"),
        );
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "heat", setpoint: 22 }]);
      });
    });

    describe('With a valve joined through "accept unknown originals" (a record, no expectation)', () => {
      it("it is taken over: nothing is adopted and it is written auto", () => {
        const world = withExpectation(
          withValues(equalWorld(), { system_mode: "heat", setpoint: 23 }),
          undefined,
        );
        const result = tick(world);
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(expectationAfter(result)).toMatchObject({
          roomId: BUILDER_ROOM,
          confirmed: undefined,
        });
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("With no state file (the first start of 0.3.0) and a valve in heat 17", () => {
      it("nothing is adopted and it is written auto", () => {
        const base = withValues(equalWorld(), { system_mode: "heat", setpoint: 17 });
        const result = tick({ ...base, thermostats: EMPTY_THERMOSTAT_STATE });
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("With a restart, an expectation confirmed auto and a cached report heat 22 (a knob turned while Heatmaster was down)", () => {
      it("an override at 22 is saved before any write to the room's valves", () => {
        const base = pairWorld();
        const cached = withState(
          base,
          makeState({
            values: { ...EQUAL, system_mode: "heat", setpoint: 22 },
            nowMs: nowOf(base),
          }),
        );
        const result = tick(restarted(cached));
        expect(savedState(result).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 22,
        });
        expect(savedBeforeWrites(result)).toBe(true);
      });
    });

    describe("With a restart after an override ended while Heatmaster was down, confirmed heat 22 and the valve at heat 22", () => {
      it("nothing is adopted and the valve is written auto", () => {
        const base = overridden(equalWorld());
        const ended = overrideAt(base, 3 * HOUR_MS, {
          rule: "timer",
          endsAt: nowOf(base) - HOUR_MS,
        });
        const world = restarted(withThermostat(base, ended));
        const [last, effects] = drive(world, 6, 30 * SECOND_MS);
        expect(last.thermostats?.rooms.has(BUILDER_ROOM)).toBe(false);
        expect(publishes(effects.filter((e) => "valveId" in e && e.valveId === V))).toContainEqual({
          system_mode: "auto",
        });
      });
    });

    describe("With a restart after a timed override ended on a TRV-ZBT, its week unconfirmed at the start", () => {
      it("nothing is adopted, then or once the week is confirmed", () => {
        const base = overridden(zbtWorld());
        const ended = overrideAt(base, 3 * HOUR_MS, {
          rule: "timer",
          endsAt: nowOf(base) - HOUR_MS,
        });
        const world = restarted(withThermostat(base, ended));
        const [last, effects] = drive(world, 10, 30 * SECOND_MS);
        const saves = effects.flatMap((e) => (e.kind === "saveThermostats" ? [e.state] : []));
        expect(saves.some((state) => state.rooms.has(BUILDER_ROOM))).toBe(false);
        expect(last.thermostats?.rooms.has(BUILDER_ROOM)).toBe(false);
        expect(stateOf(last).values.system_mode).toBe("auto");
      });
    });

    describe("With a TRV-ZBT confirmed auto 19 scheduled, week values undefined, showing auto 24, the desired week changed", () => {
      const base = confirmedAt(
        withValues(zbtWorld(points("00:00/17 06:30/19 22:00/17")), {
          system_mode: "auto",
          setpoint: 24,
        }),
        { mode: "auto", setpoint: 19, scheduled: true },
      );
      const changed = withWeekDay(base, OTHER_DAY);
      const first = tick(changed);
      it("its confirmed state becomes auto 24 scheduled", () => {
        expect(stateAfter(first).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(expectationAfter(first)?.confirmed).toEqual({
          mode: "auto",
          setpoint: 24,
          scheduled: true,
        });
      });
      it("once the week is confirmed it is written auto with the value in force", () => {
        expect(publishes(valveEffects(first))).toEqual([sevenDays(OTHER_DAY)]);
        const heard = hear(next(changed, first, 3 * SECOND_MS), sevenDays(OTHER_DAY));
        const result = tick(later(heard, SECOND_MS));
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        // OTHER_DAY holds 21 from 07:00 to 23:00.
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto", setpoint: 21 }]);
      });
    });

    describe("With a TRV-ZBT on schedule passing its own points", () => {
      it("no saveThermostats", () => {
        const base = zbtWorld();
        const evening = (time: string): Temporal.ZonedDateTime =>
          Temporal.ZonedDateTime.from(`2026-11-17T${time}+01:00[Europe/Amsterdam]`);
        let world = withValues({ ...base, now: evening("21:58:00") }, { setpoint: 20 });
        const first = world;
        const before = tick(world);
        world = hear(next(world, before, 2 * MINUTE_MS), { setpoint: 17 });
        const after = tick(later(world, 30 * SECOND_MS));
        expect(saveIndex(before, first)).toBe(-1);
        expect(saveIndex(after, world)).toBe(-1);
        expect(thermostatWrites([...before.effects, ...after.effects])).toEqual([]);
      });
    });

    describe("With a TRV-ZBT confirmed auto 19 scheduled and no saved week, once its week is confirmed, showing auto 19", () => {
      const day = points("00:00/17 06:30/19 22:00/17");
      const base = zbtWorld(day);
      const world = withExpectation(
        withValues(base, { setpoint: 19 }),
        makeExpectation({ confirmed: { mode: "auto", setpoint: 19, scheduled: true } }),
      );
      const result = tick(world);
      it("its week is saved with the week's key and values, and saveThermostats follows", () => {
        const week = fitted(everyDay(day), makeSpec("trv_zbt")).days;
        expect(savedState(result).valves.get(V)?.week).toEqual({
          key: weekKey(week),
          values: [17, 19],
        });
      });
      it("no thermostat write", () => {
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
    });

    describe("With a TRV-ZBT whose week edit was just confirmed on the valve", () => {
      it("its saved week carries the new key, saved once", () => {
        const changed = withWeekDay(zbtWorld(), OTHER_DAY);
        const [, effects] = drive(changed, 8, 30 * SECOND_MS);
        const newKey = weekKey(fitted(everyDay(OTHER_DAY), makeSpec("trv_zbt")).days);
        const keys = effects.flatMap((e) =>
          e.kind === "saveThermostats" ? [e.state.valves.get(V)?.week?.key] : [],
        );
        expect(keys.filter((key) => key === newKey)).toHaveLength(1);
        expect(keys.at(-1)).toBe(newKey);
      });
    });

    describe("With a TRV-ZBT whose week changed and whose day write was lost", () => {
      // The old day holds 20 from 06:30 and 18 from 13:00; OTHER_DAY holds 21 from 07:00 to
      // 23:00. The valve keeps the old day: the seven days written for OTHER_DAY are lost.
      const oldDay = points("00:00/17 06:30/20 13:00/18 22:00/17");
      const base = withValues(zbtWorld(oldDay), { setpoint: 20 });
      // A tick on the old week saves it with the valve's expectation (R22).
      const onOld = next(base, tick(base), SECOND_MS);
      const changed = withWeekDay(onOld, OTHER_DAY);
      const edit = tick(changed);
      // It speaks a second later, so its new week counts as confirmed (R23).
      const spoke = hear(next(changed, edit, SECOND_MS), {});
      const wrote = tick(later(spoke, SECOND_MS));
      // It takes the auto 21 it is written.
      const took = hear(next(later(spoke, SECOND_MS), wrote, SECOND_MS), { setpoint: 21 });
      const confirmed = tick(later(took, SECOND_MS));
      // At 13:00 it takes its old week's 18.
      const before = next(later(took, SECOND_MS), confirmed, 0);
      const pointAt = Temporal.ZonedDateTime.from("2026-11-16T13:00:30+01:00[Europe/Amsterdam]");
      const pointHeard = hear(later(before, pointAt.epochMilliseconds - nowOf(before)), {
        setpoint: 18,
      });
      const point = tick(later(pointHeard, SECOND_MS));
      // Three minutes later it speaks again.
      const asked = hear(next(later(pointHeard, SECOND_MS), point, 3 * MINUTE_MS), {});
      const resent = tick(later(asked, SECOND_MS));

      it("the days went out and auto 21 was confirmed", () => {
        expect(publishes(valveEffects(edit))).toEqual([sevenDays(OTHER_DAY)]);
        expect(publishes(valveEffects(wrote))).toEqual([{ system_mode: "auto", setpoint: 21 }]);
        expect(expectationAfter(confirmed)?.confirmed).toEqual({
          mode: "auto",
          setpoint: 21,
          scheduled: true,
        });
      });
      it("its old week is saved as its previous week", () => {
        const zbt = makeSpec("trv_zbt");
        expect(expectationAfter(confirmed)).toMatchObject({
          week: savedWeekOf(changed, zbt),
          previous: savedWeekOf(onOld, zbt),
        });
      });
      it("its old week's point is not adopted", () => {
        expect(stateAfter(point).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("the schedule group is written again", () => {
        expect(vmOf(point).groups.schedule?.mark).toBeDefined();
        expect(publishes(valveEffects(resent))).toEqual([sevenDays(OTHER_DAY)]);
      });
      it("a report heard before the re-sent write does not mark the group again", () => {
        const after = tick(next(later(asked, SECOND_MS), resent, 30 * SECOND_MS));
        expect(vmOf(after).groups.schedule?.mark).toEqual(vmOf(resent).groups.schedule?.mark);
        expect(stateAfter(after).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a TRV-ZBT whose first week was written but not confirmed and whose next week's day write was lost", () => {
      // A TRV-ZBT joins with group 1 active, so no week of it is confirmed before group 3 is. Its
      // first week (18 from 13:00) is written; the room's schedule is then edited to OTHER_DAY
      // (21 from 07:00 to 23:00), and those seven days are lost.
      const firstDay = points("00:00/17 06:30/20 13:00/18 22:00/17");
      const joining = withWeekDay(
        makeManaged({
          model: "trv_zbt",
          state: makeState({ values: { ...EQUAL_ZBT, active_group: 1, setpoint: 20 } }),
          expectation: null,
        }),
        firstDay,
      );
      /** Ticks `rounds` times 30 s apart, answering each request unless `lost` says so. */
      function run(
        world: World,
        rounds: number,
        lost: (values: SettingValues) => boolean,
      ): [World, Effect[]] {
        let current = world;
        const all: Effect[] = [];
        for (let i = 0; i < rounds; i++) {
          const result = tick(current);
          all.push(...result.effects);
          current = { ...current, memory: result.memory, thermostats: result.thermostats };
          for (const effect of result.effects) {
            if (effect.kind !== "publish" && effect.kind !== "refresh") continue;
            const values = effect.kind === "publish" ? effect.values : {};
            if (lost(values)) continue;
            current = hear(current, values, nowOf(current) + SECOND_MS, effect.valveId);
          }
          current = later(current, 30 * SECOND_MS);
        }
        return [current, all];
      }
      const firstDays = sevenDays(firstDay);
      const isFirstDays = (values: SettingValues): boolean =>
        JSON.stringify(values) === JSON.stringify(firstDays);
      // Until its first week goes out, the valve answers what it can: not the group 3 switch.
      let world = joining;
      let firstSent = false;
      for (let i = 0; i < 10 && !firstSent; i++) {
        const [after, effects] = run(world, 1, (values) => "active_group" in values);
        world = after;
        firstSent = effects.some((e) => e.kind === "publish" && isFirstDays(e.values));
      }
      const edited = withWeekDay(world, OTHER_DAY);
      const [settledOn] = run(edited, 20, (values) => "day_mon" in values);
      const pointAt = Temporal.ZonedDateTime.from("2026-11-16T13:00:30+01:00[Europe/Amsterdam]");
      const pointHeard = hear(later(settledOn, pointAt.epochMilliseconds - nowOf(settledOn)), {
        setpoint: 18,
      });
      const point = tick(later(pointHeard, SECOND_MS));

      it("its first week went out and group 3 became active", () => {
        expect(firstSent).toBe(true);
        expect(stateOf(settledOn).values.active_group).toBe(3);
      });
      it("its first week's point is not adopted", () => {
        expect(stateAfter(point).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("its first week is its previous week", () => {
        expect(expectationAfter(point)?.previous?.key).toBe(
          savedWeekOf(joining, makeSpec("trv_zbt")).key,
        );
      });
    });

    describe("With a TRV-ZBT confirmed auto 24 scheduled (recorded), its week confirmed, showing its own point's 21", () => {
      // OTHER_DAY holds 21 from 07:00 to 23:00.
      const base = confirmedAt(withValues(zbtWorld(OTHER_DAY), { setpoint: 21 }), {
        mode: "auto",
        setpoint: 24,
        scheduled: true,
      });
      const first = tick(base);
      it("its confirmed state becomes auto 21 scheduled and no write goes out", () => {
        expect(expectationAfter(first)?.confirmed).toEqual({
          mode: "auto",
          setpoint: 21,
          scheduled: true,
        });
        expect(thermostatWrites(first.effects)).toEqual([]);
      });
      it("a later report auto 24 is a person's change", () => {
        const turned = hear(next(base, first, MINUTE_MS), { setpoint: 24 });
        const result = tick(later(turned, SECOND_MS));
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 24,
        });
      });
    });

    describe("With a TRV-ZBT with a saved week, its week unconfirmed and another group seen active, showing auto 24", () => {
      it("nothing is adopted", () => {
        const world = hear(zbtWorld(), { active_group: 1, setpoint: 24 });
        const result = tick(world);
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a sent write", () => {
      it("its from is what the valve showed in the tick it was published", () => {
        const base = equalWorld();
        const result = tick(withThermostat(base, overrideAt(base, MINUTE_MS)));
        expect(expectationAfter(result)?.sent[0]?.from).toEqual({ mode: "auto", setpoint: 20 });
      });
    });

    describe("With a thermostat publish to a valve", () => {
      const base = equalWorld();
      const result = tick(withThermostat(base, overrideAt(base, MINUTE_MS)));
      it("the wanted state is first in its sent list", () => {
        expect(expectationAfter(result)?.sent[0]).toMatchObject({
          wanted: { mode: "heat", setpoint: 22, scheduled: false },
          at: nowOf(base),
        });
      });
      it("saveThermostats comes before the publish", () => {
        expect(thermostatWrites(result.effects)).toHaveLength(1);
        expect(savedBeforeWrites(result)).toBe(true);
      });
    });

    describe("With the same wanted state written again after a backoff", () => {
      it("sent holds it once", () => {
        const base = equalWorld();
        let world = withThermostat(base, overrideAt(base, MINUTE_MS));
        let writes = 0;
        // Long enough for the backoff and a token to come back.
        for (let i = 0; i < 90; i++) {
          const result = tick(world);
          writes += thermostatWrites(result.effects).length;
          world = next(world, result, 30 * SECOND_MS);
        }
        expect(writes).toBeGreaterThanOrEqual(2);
        const sent = world.thermostats?.valves.get(V)?.sent ?? [];
        expect(sent.filter((s) => s.wanted.mode === "heat")).toHaveLength(1);
      });
    });

    describe("With a valve already matching a new wanted state", () => {
      it("its confirmed state is the wanted one and no write goes out", () => {
        const result = tick(withExpectation(equalWorld(), undefined));
        expect(expectationAfter(result)?.confirmed).toEqual(AUTO_ON_SCHEDULE);
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
    });

    describe("With a stray valve's expectation and the house live", () => {
      it("it is dropped from the saved state", () => {
        const world = withExpectation(equalWorld(), makeExpectation(), STRAY);
        expect(savedState(tick(world)).valves.has(STRAY)).toBe(false);
      });
    });

    describe("With nothing changed", () => {
      it("no saveThermostats", () => {
        expect(saveIndex(tick(equalWorld()))).toBe(-1);
      });
    });
  });

  describe("confirmedWeek (a TRV-ZBT)", () => {
    const ZBT = makeSpec("trv_zbt");
    const world = zbtWorld();
    const week = fitted(everyDay(BUILDER_DAY), ZBT).days;
    describe("With the schedule written, unmarked and heard since", () => {
      it("the fitted week", () => {
        expect(confirmedWeek(ZBT, vmOf(world), stateOf(world), week)).toBe(week);
      });
    });
    describe("With a day write pending", () => {
      it("undefined", () => {
        expect(confirmedWeek(ZBT, neverWritten(vmOf(world)), stateOf(world), week)).toBeUndefined();
      });
    });
    describe("With a TRV-ZBT whose schedule was written but not heard since", () => {
      it("undefined", () => {
        const unheard = { ...stateOf(world), heardAt: undefined };
        expect(confirmedWeek(ZBT, vmOf(world), unheard, week)).toBeUndefined();
      });
    });
    describe("With a TRV-ZBT whose observed active_group is 1", () => {
      it("undefined", () => {
        const other = stateOf(withValues(world, { active_group: 1 }));
        expect(confirmedWeek(ZBT, vmOf(world), other, week)).toBeUndefined();
      });
    });
    describe("With the room's week changed in this tick", () => {
      it("undefined", () => {
        // Writes are held, so the tick notes the new week and sends nothing.
        const changed = held(withWeekDay(world, OTHER_DAY));
        const vm = vmOf(tick(changed));
        const otherWeek = fitted(everyDay(OTHER_DAY), ZBT).days;
        expect(confirmedWeek(ZBT, vm, stateOf(changed), otherWeek)).toBeUndefined();
      });
    });
  });

  describe("preview", () => {
    describe("With a change that joins a room whose TRVZB is in heat", () => {
      it("the planned writes include system_mode auto and frost_protection for it", () => {
        const values = {
          sensor_source: "internal",
          system_mode: "heat",
          setpoint: 22,
          frost_protection: 10,
          open_window: "off",
        } as const;
        const joining: World = {
          ...makeManaged({ state: makeState({ values, heardAgoMs: 0 }) }),
          ledger: EMPTY_LEDGER,
        };
        const reconciled = reconcile(joining);
        const writes = preview({
          ...joining,
          stored: reconciled.stored,
          ledger: reconciled.ledger,
        });
        const planned = writes.filter((w) => w.valveId === V).map((w) => w.values);
        expect(planned).toContainEqual({ system_mode: "auto" });
        expect(planned).toContainEqual({ frost_protection: 7 });
      });
    });
  });

  // Open windows (plan 3b, Task 6) -------------------------------------------------------------

  /** The builder room's window contact. */
  const CONTACT = "ha:binary_sensor.window";

  /** Heat at the frost preset (7), as an open window holds both models. */
  const HEAT_7: ThermostatWanted = { mode: "heat", setpoint: 7, scheduled: false };

  const OFF_WANTED: ThermostatWanted = { mode: "off", setpoint: undefined, scheduled: false };

  /**
   * A contact open (or closed) since `changedAgoMs` before the world's now; `open` undefined: it has
   * been unavailable since then, last seen closed an hour before.
   */
  function contactAt(
    world: World,
    open: boolean | undefined,
    changedAgoMs: number,
  ): ContactReading {
    const changedAt = nowOf(world) - changedAgoMs;
    return open === undefined
      ? { open, changedAt, lastOpen: false, lastAt: changedAt - HOUR_MS }
      : { open, changedAt, lastOpen: open, lastAt: changedAt };
  }

  function withContact(world: World, reading: ContactReading): World {
    return { ...world, contacts: new Map([[CONTACT, reading]]) };
  }

  /** The builder room lists the contact, its window settings changed as given. */
  function withWindow(world: World, settings: Partial<WindowSettings> = {}): World {
    return withRooms(world, (rooms) =>
      rooms.map((room) =>
        room.id === BUILDER_ROOM
          ? {
              ...room,
              contacts: [{ ref: CONTACT, role: "window" }],
              window: { ...room.window, ...settings },
            }
          : room,
      ),
    );
  }

  function withOpening(world: World, opening: WindowOpening, roomId = BUILDER_ROOM): World {
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    const windows = new Map(state.windows);
    windows.set(roomId, opening);
    return { ...world, thermostats: { ...state, windows } };
  }

  /** The valve's ledger record with an `open_window` original. */
  function withOpenWindowOriginal(world: World, value: "on" | "off", valveId = V): World {
    const ledger = world.ledger ?? EMPTY_LEDGER;
    const record = ledger.records.get(valveId);
    if (record === undefined) throw new Error(`no record for ${valveId}`);
    const records = new Map(ledger.records);
    records.set(valveId, { ...record, originals: { ...record.originals, open_window: value } });
    return { ...world, ledger: { ...ledger, records } };
  }

  /** The pair of valves in the builder room, which lists the contact. */
  function windowWorld(settings: Partial<WindowSettings> = {}): World {
    return withWindow(pairWorld(), settings);
  }

  /**
   * `windowWorld` with the contact open and an opening saved since `startedAgoMs`; the valves still
   * show the schedule's auto (nothing was written for the window yet).
   */
  function openingWorld(
    startedAgoMs = 10 * MINUTE_MS,
    settings: Partial<WindowSettings> = {},
    opening: Partial<WindowOpening> = {},
  ): World {
    const base = windowWorld(settings);
    const startedAt = nowOf(base) - startedAgoMs;
    return withOpening(
      withContact(base, contactAt(base, true, startedAgoMs)),
      makeOpening({ startedAt, ...opening }),
    );
  }

  /** `openingWorld` with both valves showing heat 7, confirmed there. */
  function openWorld(
    startedAgoMs = 10 * MINUTE_MS,
    settings: Partial<WindowSettings> = {},
    opening: Partial<WindowOpening> = {},
  ): World {
    let world = openingWorld(startedAgoMs, settings, opening);
    for (const id of [V, V2]) {
      world = confirmedAt(withValues(world, { system_mode: "heat", setpoint: 7 }, id), HEAT_7, id);
    }
    return world;
  }

  function openingAfter(result: TickResult, roomId = BUILDER_ROOM): WindowOpening | undefined {
    return stateAfter(result).windows.get(roomId);
  }

  function effectIndex(result: TickResult, kind: Effect["kind"]): number {
    return result.effects.findIndex((e) => e.kind === kind);
  }

  // A TRVZB in auto off its schedule (plan 4a2, Task 2) -----------------------------------------

  describe("tick — a managed TRVZB on its schedule", () => {
    /** The builder TRVZB, settled in auto at 20, then heard in auto at 23.5, long after any write. */
    function stuckWorld(): World {
      return hear(equalWorld(), { setpoint: 23.5 });
    }

    describe("With the valve showing auto 23.5 and the point at 20, heard long after the last write", () => {
      const result = tick(stuckWorld());
      it("publishes {system_mode: heat, setpoint: 20} once", () => {
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "heat", setpoint: 20 }]);
      });
      it("the valve's sync is pending, not in_sync", () => {
        expect(statusOf(result).sync).toBe("pending");
      });
      it("the write is kept as sent, as heat 20", () => {
        expect(expectationAfter(result)?.sent[0]?.wanted).toEqual({
          mode: "heat",
          setpoint: 20,
          scheduled: false,
        });
      });
    });

    describe("With the valve then showing heat 20", () => {
      const stuck = stuckWorld();
      const first = tick(stuck);
      const shown = hear(next(stuck, first, SECOND_MS), { system_mode: "heat", setpoint: 20 });
      const echoed = tick(shown);
      // Plan 1's backoff: the second write of the group waits 2 min.
      const result = tick(next(shown, echoed, 2 * MINUTE_MS));
      it("the room stays on its schedule (Heatmaster's own write, not a person's change)", () => {
        expect(stateAfter(echoed).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("publishes {system_mode: auto}", () => {
        expect(thermostatWrites(echoed.effects)).toEqual([]);
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("With the valve then showing auto 20", () => {
      const stuck = stuckWorld();
      const first = tick(stuck);
      const shown = hear(next(stuck, first, SECOND_MS), { system_mode: "heat", setpoint: 20 });
      const echoed = tick(shown);
      const writing = next(shown, echoed, 2 * MINUTE_MS);
      const auto = tick(writing);
      const taken = hear(next(writing, auto, 15 * SECOND_MS), { system_mode: "auto" });
      const result = tick(taken);
      const after = tick(next(taken, result, 10 * MINUTE_MS));
      it("publishes nothing more; sync is in_sync", () => {
        expect(thermostatWrites(result.effects)).toEqual([]);
        expect(thermostatWrites(after.effects)).toEqual([]);
        expect(statusOf(after).sync).toBe("in_sync");
      });
      it("the valve is confirmed in auto on its schedule", () => {
        expect(expectationAfter(after)?.confirmed).toMatchObject({ mode: "auto", scheduled: true });
        expect(stateAfter(after).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With the valve showing auto 17 heard 30 s after the 06:30 point (17 to 20)", () => {
      it("publishes nothing (the point skew absorbs the late valve)", () => {
        const base = equalWorld();
        const at = base.now
          .add({ days: 1 })
          .with({ hour: 6, minute: 30, second: 30, millisecond: 0 }).epochMilliseconds;
        const late = hear(later(base, at - nowOf(base)), { setpoint: 17 });
        expect(thermostatWrites(tick(later(late, 5 * SECOND_MS)).effects)).toEqual([]);
      });
    });

    describe("With the echo auto 22 heard less than 10 s after its own auto write, the last report heard", () => {
      // The override at 22 has ended; the auto write's echo keeps the old setpoint (item 27).
      const ended = confirmedAt(
        withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
        HEAT_22,
      );
      const first = tick(ended);
      const echo = hear(next(ended, first, SECOND_MS), { system_mode: "auto", setpoint: 22 });
      // After plan 1's 2-min backoff, so only the verdict can hold a write back.
      const result = tick(later(echo, 3 * MINUTE_MS));
      it("the auto write goes out", () => {
        expect(publishes(valveEffects(first))).toEqual([{ system_mode: "auto" }]);
      });
      it("publishes nothing 3 min later, and the valve is in_sync", () => {
        expect(thermostatWrites(result.effects)).toEqual([]);
        expect(statusOf(result).sync).toBe("in_sync");
      });
    });

    describe("With a correction that gets no answer", () => {
      it("it is sent again once plan 1's 2-min backoff has passed, not before", () => {
        // The stuck report was heard a minute before; a full bucket, so tokens do not hold the
        // retry back.
        const stuck = later(stuckWorld(), MINUTE_MS);
        let world = updateVm(stuck, (vm) => ({ ...vm, tokens: BUCKET, tokensAt: nowOf(stuck) }));
        const start = nowOf(world);
        const at: number[] = [];
        for (let i = 0; i < 10; i++) {
          const result = tick(world);
          if (thermostatWrites(result.effects, V).length > 0) at.push(nowOf(world) - start);
          world = next(world, result, 30 * SECOND_MS);
        }
        expect(at).toEqual([0, 2 * MINUTE_MS]);
      });
    });

    describe("With a person setting 23 in Home Assistant: Zigbee2MQTT's echo auto 23 (not heard), a tick, then the valve's heat 23", () => {
      const base = equalWorld();
      const state = stateOf(base);
      // The optimistic echo repeats the stored last_seen: merged, not heard.
      const specs = new Map<string, ValveSpec>([[V, viewOf(base).spec ?? makeSpec("trvzb")]]);
      const inbox = applyEvent(
        { states: new Map([[V, state]]), memory: base.memory },
        {
          kind: "device_message",
          deviceId: V,
          decoded: { values: { setpoint: 23 }, readings: EMPTY_READINGS, groupDays: false },
          lifeToken: state.lifeToken,
        },
        specs,
        nowOf(base),
      );
      const echoed = withState({ ...base, memory: inbox.memory }, inbox.states.get(V));
      const afterEcho = tick(later(echoed, SECOND_MS));
      const answered = hear(next(later(echoed, SECOND_MS), afterEcho, SECOND_MS), {
        system_mode: "heat",
        setpoint: 23,
      });
      const result = tick(answered);
      it("the echo is merged but not heard", () => {
        expect(stateOf(echoed).values.setpoint).toBe(23);
        expect(stateOf(echoed).heardAt).toBe(state.heardAt);
      });
      it("no correction is sent after the echo", () => {
        expect(thermostatWrites(afterEcho.effects)).toEqual([]);
      });
      it("heat 23, once heard, is adopted as a person's change", () => {
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 23,
        });
      });
    });

    describe("With the room's week changed to 22 at noon and the valve still at 20 after the day write", () => {
      const base = equalWorld();
      const changed = withWeekDay(base, points("00:00/17 06:30/22 22:00/17"));
      const first = tick(changed);
      const written = publishes(valveEffects(first));
      const dayEcho = hear(next(changed, first, SECOND_MS), written[0] ?? {});
      it("the day write goes first and no thermostat write follows it while the valve takes the week", () => {
        expect(Object.keys(written[0] ?? {})).toContain("day_mon");
        expect(thermostatWrites(first.effects)).toEqual([]);
        // The valve takes a new week up to 40 s late (device notes item 3).
        const [, effects] = drive(dayEcho, 15, 3 * SECOND_MS);
        expect(thermostatWrites(effects)).toEqual([]);
      });
      it("still at 20 when heard 2 min after the day write: publishes heat at 22", () => {
        const stale = hear(later(dayEcho, 2 * MINUTE_MS), {});
        const result = tick(stale);
        expect(publishes(valveEffects(result))).toEqual([{ system_mode: "heat", setpoint: 22 }]);
      });
    });

    describe("After an override ends, with the valve left at auto 23.5 by the auto write (the live sequence)", () => {
      // The override at 22 has ended: the room is on its schedule and the valve still in heat 22.
      let world = confirmedAt(
        withValues(equalWorld(), { system_mode: "heat", setpoint: 22 }),
        HEAT_22,
      );
      const writes: Effect[] = [];
      const raised: number[] = [];
      let last: TickResult | undefined;
      // 2 h of ticks 30 s apart, as pacing (tokens, backoff) allows. The valve answers each write
      // 30 s later: the first auto with
      // auto 23.5 (it keeps the override's value), the correction with heat 20, the next auto
      // with auto 20.
      for (let i = 0; i < 240; i++) {
        const result = tick(world);
        last = result;
        const own = thermostatWrites(result.effects, V);
        writes.push(...own);
        if (problemsOf(result, "setting_not_holding").length > 0) raised.push(i);
        world = next(world, result, 30 * SECOND_MS);
        const values = publishes(own)[0];
        if (values === undefined) continue;
        if (values.system_mode === "heat") {
          world = hear(world, values);
        } else {
          const setpoint = writes.length === 1 ? 23.5 : 20;
          world = hear(world, { system_mode: "auto", setpoint });
        }
      }
      it("publishes auto, then the correction {heat, 20}, then auto, and nothing more", () => {
        expect(publishes(writes)).toEqual([
          { system_mode: "auto" },
          { system_mode: "heat", setpoint: 20 },
          { system_mode: "auto" },
        ]);
      });
      it("ends in_sync, with no setting_not_holding at any tick", () => {
        if (last === undefined) throw new Error("no tick");
        expect(statusOf(last).sync).toBe("in_sync");
        expect(raised).toEqual([]);
        expect(stateAfter(last).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a valve that keeps showing auto 23.5 after each correction", () => {
      let world = stuckWorld();
      const writes: Effect[] = [];
      let last: TickResult | undefined;
      let notHoldingAt: number | undefined;
      /** The bucket's level before each tick, and the ticks that wrote. */
      const levels: number[] = [];
      const wroteAt: number[] = [];
      // 90 min of ticks 30 s apart.
      for (let i = 0; i < 180; i++) {
        const before = vmOf(world);
        levels.push(before.tokens + (nowOf(world) - before.tokensAt) / REFILL_MS);
        const result = tick(world);
        last = result;
        const own = thermostatWrites(result.effects, V);
        writes.push(...own);
        if (own.length > 0) wroteAt.push(i);
        if (notHoldingAt === undefined && problemsOf(result, "setting_not_holding").length > 0) {
          notHoldingAt = writes.length;
        }
        world = next(world, result, 30 * SECOND_MS);
        // A fresh report 30 s after each write and every 5 min: still auto 23.5.
        if (own.length > 0 || i % 10 === 9) {
          world = hear(world, { system_mode: "auto", setpoint: 23.5 });
        }
      }
      it("stops writing once the pacing tokens run out: three corrections in 90 min", () => {
        expect(publishes(writes)).toEqual([
          { system_mode: "heat", setpoint: 20 },
          { system_mode: "heat", setpoint: 20 },
          { system_mode: "heat", setpoint: 20 },
        ]);
      });
      it("writes again only once a token has refilled: below one token just before each later write", () => {
        for (const i of wroteAt.slice(1)) {
          expect(levels[i - 1]).toBeLessThan(1);
          expect(levels[i]).toBeGreaterThanOrEqual(1);
        }
      });
      it("after NOT_HOLDING_AFTER unmarked writes, sync is not_holding and setting_not_holding is raised", () => {
        expect(notHoldingAt).toBe(NOT_HOLDING_AFTER);
        if (last === undefined) throw new Error("no tick");
        expect(statusOf(last).sync).toBe("not_holding");
        expect(problemsOf(last, "setting_not_holding")[0]?.data).toMatchObject({
          setting: "thermostat",
        });
      });
      it("nothing is adopted", () => {
        if (last === undefined) throw new Error("no tick");
        expect(stateAfter(last).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });
  });

  describe("tick — open windows", () => {
    describe("With a room on its schedule and a contact open for 31 s", () => {
      const base = windowWorld();
      const running = withState(base, {
        ...stateOf(base),
        readings: { ...stateOf(base).readings, running: true },
      });
      const world = withContact(running, contactAt(base, true, 31 * SECOND_MS));
      const result = tick(world);
      it("saves an opening started at the contact's change", () => {
        expect(savedState(result).windows.get(BUILDER_ROOM)?.startedAt).toBe(
          nowOf(world) - 31 * SECOND_MS,
        );
      });
      it("publishes heat at the frost preset to every managed valve of the room", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "heat", setpoint: 7 }]);
        expect(publishes(valveEffects(result, V2))).toEqual([{ system_mode: "heat", setpoint: 7 }]);
      });
      it("keeps the room's thermostat on its schedule", () => {
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual(SCHEDULE);
      });
      it("shows the room's window as open with trigger contact", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.window).toEqual({
          state: "open",
          triggers: ["contact"],
          openContacts: [CONTACT],
          since: nowOf(world) - 31 * SECOND_MS,
          holdsValves: true,
          notes: [],
        });
      });
      it("reports heating false", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.heating).toBe(false);
      });
    });

    describe("With an override running and a window opening", () => {
      let base = windowWorld();
      base = overridden(overridden(base, V), V2);
      const override = overrideAt(base, HOUR_MS);
      const world = withContact(
        withThermostat(base, override),
        contactAt(base, true, 31 * SECOND_MS),
      );
      const result = tick(world);
      it("keeps the override in the saved state", () => {
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(override);
      });
      it("publishes heat at the frost preset", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "heat", setpoint: 7 }]);
      });
    });

    describe("When the contacts have been closed for 61 s", () => {
      const base = openWorld();
      const world = withContact(base, contactAt(base, false, 61 * SECOND_MS));
      const result = tick(world);
      it("ends the opening", () => {
        expect(openingAfter(result)?.endedAt).toBe(nowOf(world));
      });
      it("publishes the thermostat's wanted state (auto on schedule)", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("When the opening ends after the override expired", () => {
      it("publishes auto (the schedule), not the override", () => {
        const base = openWorld();
        const expired = overrideAt(base, HOUR_MS, {
          rule: "timer",
          endsAt: nowOf(base) - MINUTE_MS,
        });
        const world = withContact(
          withThermostat(base, expired),
          contactAt(base, false, 61 * SECOND_MS),
        );
        expect(publishes(valveEffects(tick(world), V))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("With action off", () => {
      const base = windowWorld({ action: "off" });
      const result = tick(withContact(base, contactAt(base, true, 31 * SECOND_MS)));
      it("publishes off to the valves", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "off" }]);
        expect(publishes(valveEffects(result, V2))).toEqual([{ system_mode: "off" }]);
      });
      it("notes on the window that a knob does nothing", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.window?.notes).toEqual(["knob_does_nothing"]);
      });
    });

    describe("With action off and the thermostat off", () => {
      it("notes nothing on the window (it does not hold the valves)", () => {
        const base = windowWorld({ action: "off" });
        const world = withContact(
          withThermostat(base, overrideAt(base, HOUR_MS, { kind: "off" })),
          contactAt(base, true, 31 * SECOND_MS),
        );
        expect(tick(world).rooms.get(BUILDER_ROOM)?.window?.notes).toEqual([]);
      });
    });

    describe("With the thermostat off and a window opening", () => {
      let base = windowWorld();
      for (const id of [V, V2]) {
        base = confirmedAt(withValues(base, { system_mode: "off" }, id), OFF_WANTED, id);
      }
      const world = withContact(
        withThermostat(base, overrideAt(base, HOUR_MS, { kind: "off" })),
        contactAt(base, true, 31 * SECOND_MS),
      );
      const result = tick(world);
      it("publishes nothing to the valves", () => {
        expect(publishes(result.effects)).toEqual([]);
      });
      it("shows the window as open", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.window).toMatchObject({
          state: "open",
          holdsValves: false,
        });
      });
    });

    describe("With a room temperature falling 0.4 °C in 20 min", () => {
      // Both valves already take the room's sensor, so only the window's write is due.
      let base = pairWorld([SENSOR]);
      for (const id of [V, V2]) base = withValues(base, { sensor_source: "external" }, id);
      const trails = new Map([[SENSOR_ID, [{ value: 20, at: nowOf(base) - 15 * MINUTE_MS }]]]);
      const world = withSensor(
        { ...base, memory: { ...base.memory, trails } },
        freshReading(base, 19.6),
      );
      const result = tick(world);
      it("starts a temperature opening", () => {
        expect(openingAfter(result)).toMatchObject({
          startedAt: nowOf(world),
          temperatureSince: nowOf(world),
          endedAt: undefined,
        });
      });
      it("publishes freeze protection", () => {
        expect(publishes(valveEffects(result, V))).toContainEqual({
          system_mode: "heat",
          setpoint: 7,
        });
      });
    });

    describe("With a knob turned during an opening under resume_heating", () => {
      const turned = hear(openWorld(), { system_mode: "heat", setpoint: 22 });
      const first = tick(turned);
      it("adopts the change as the room's override", () => {
        expect(stateAfter(first).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 22,
          origin: { source: "valve", valveId: V },
        });
      });
      it("suspends the opening", () => {
        expect(openingAfter(first)?.suspendedAt).toBe(nowOf(turned));
      });
      it("publishes nothing to the turned valve", () => {
        expect(thermostatWrites(first.effects, V)).toEqual([]);
      });
      it("publishes the override to the room's other valves after the settle", () => {
        expect(thermostatWrites(first.effects, V2)).toEqual([]);
        const second = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(second, V2))).toEqual([
          { system_mode: "heat", setpoint: 22 },
        ]);
      });
    });

    describe("With a knob turned during an opening under ignore", () => {
      const turned = hear(openWorld(10 * MINUTE_MS, { manualChange: "ignore" }), {
        system_mode: "heat",
        setpoint: 22,
      });
      const first = tick(turned);
      it("keeps the room's thermostat", () => {
        expect(stateAfter(first).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("shows the window as dropped", () => {
        expect(first.rooms.get(BUILDER_ROOM)?.window?.state).toBe("dropped");
      });
      it("publishes nothing within 10 s", () => {
        expect(thermostatWrites(first.effects)).toEqual([]);
        const soon = tick(next(turned, first, 5 * SECOND_MS));
        expect(thermostatWrites(soon.effects)).toEqual([]);
      });
      it("publishes freeze protection to the turned valve after 10 s", () => {
        const after = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(after, V))).toEqual([{ system_mode: "heat", setpoint: 7 }]);
      });
    });

    describe("With a knob turned back to the running override's target during an opening under resume_heating", () => {
      const base = openWorld();
      const override = overrideAt(base, HOUR_MS, { origin: { source: "valve", valveId: V } });
      const turned = hear(withThermostat(base, override), { system_mode: "heat", setpoint: 22 });
      const result = tick(turned);
      it("keeps the override", () => {
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(override);
      });
      it("suspends the opening", () => {
        expect(openingAfter(result)?.suspendedAt).toBe(nowOf(turned));
      });
      it("publishes nothing to the turned valve", () => {
        expect(thermostatWrites(result.effects, V)).toEqual([]);
      });
    });

    describe("With a knob turned back to the running override's target during an opening under ignore", () => {
      const base = openWorld(10 * MINUTE_MS, { manualChange: "ignore" });
      const override = overrideAt(base, HOUR_MS, { origin: { source: "valve", valveId: V } });
      const turned = hear(withThermostat(base, override), { system_mode: "heat", setpoint: 22 });
      const result = tick(turned);
      it("shows the window as dropped", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.window?.state).toBe("dropped");
      });
      it("publishes nothing within 10 s", () => {
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
    });

    describe("With a valve set to auto while on schedule during an opening", () => {
      // In `auto` the valve takes the point in force, 20, at once (M12).
      const turned = hear(openWorld(), { system_mode: "auto", setpoint: 20 });
      const result = tick(turned);
      it("keeps the room on its schedule", () => {
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("suspends the opening", () => {
        expect(openingAfter(result)?.suspendedAt).toBe(nowOf(turned));
      });
      it("publishes nothing to the turned valve", () => {
        expect(thermostatWrites(result.effects, V)).toEqual([]);
      });
    });

    describe("With four knob reports in four ticks under ignore", () => {
      it("publishes freeze protection to that valve once, after the last", () => {
        let world = openWorld(10 * MINUTE_MS, { manualChange: "ignore" });
        const writes: [number, Effect][] = [];
        let lastReportAt = 0;
        for (let i = 0; i < 9; i++) {
          const setpoint = [21, 22, 23, 24][i];
          if (setpoint !== undefined) {
            world = hear(world, { system_mode: "heat", setpoint });
            lastReportAt = nowOf(world);
          }
          const result = tick(world);
          for (const write of thermostatWrites(result.effects, V)) {
            writes.push([nowOf(world), write]);
          }
          world = next(world, result, 3 * SECOND_MS);
        }
        expect(writes.map(([, write]) => write)).toEqual([
          { kind: "publish", valveId: V, values: { system_mode: "heat", setpoint: 7 } },
        ]);
        expect(writes[0]?.[0]).toBeGreaterThanOrEqual(lastReportAt + THERMOSTAT_SETTLE_MS);
      });
    });

    describe("With a climate command during an opening under resume_heating", () => {
      it("saves the override and the suspended opening in one saveThermostats", () => {
        const world = openWorld();
        const effects = thermostatCommand(
          world,
          BUILDER_ROOM,
          { kind: "set_target", celsius: 22, end: undefined },
          { source: "climate", valveId: undefined },
        );
        expect(kindsOf(effects)).toEqual(["saveThermostats"]);
        const [save] = effects;
        if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
        expect(save.state.rooms.get(BUILDER_ROOM)).toMatchObject({ kind: "override", target: 22 });
        expect(save.state.windows.get(BUILDER_ROOM)?.suspendedAt).toBe(nowOf(world));
      });
    });

    describe("With a climate command during an opening under ignore", () => {
      const world = openingWorld(10 * MINUTE_MS, { manualChange: "ignore" });
      const effects = thermostatCommand(
        world,
        BUILDER_ROOM,
        { kind: "set_target", celsius: 22, end: undefined },
        { source: "climate", valveId: undefined },
      );
      const [save] = effects;
      if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
      it("saves the override", () => {
        expect(save.state.rooms.get(BUILDER_ROOM)).toMatchObject({ kind: "override", target: 22 });
      });
      it("keeps publishing freeze protection", () => {
        const result = tick({ ...world, thermostats: save.state });
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "heat", setpoint: 7 }]);
      });
      it("notes on the window that the valves wait for it to close", () => {
        const result = tick({ ...world, thermostats: save.state });
        expect(result.rooms.get(BUILDER_ROOM)?.window?.notes).toEqual(["command_waits"]);
      });
    });

    describe("With an override made before the opening under ignore", () => {
      it("notes nothing on the window", () => {
        const base = openingWorld(10 * MINUTE_MS, { manualChange: "ignore" });
        const override = overrideAt(base, HOUR_MS, {
          origin: { source: "api", valveId: undefined },
        });
        const result = tick(withThermostat(base, override));
        expect(result.rooms.get(BUILDER_ROOM)?.window?.notes).toEqual([]);
      });
    });

    describe("With an opening reaching its 2 h limit and afterLimit heat", () => {
      const world = openWorld(2 * HOUR_MS);
      const result = tick(world);
      it("emits notifyWindowOpen for the room", () => {
        const notify = result.effects.findIndex(
          (e) => e.kind === "notifyWindowOpen" && e.roomId === BUILDER_ROOM,
        );
        expect(notify).toBeGreaterThan(saveIndex(result));
        const writes = thermostatWrites(result.effects).map((w) => result.effects.indexOf(w));
        expect(writes.every((i) => i > notify)).toBe(true);
      });
      it("publishes the thermostat's wanted state", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "auto" }]);
      });
      it("raises window_open_too_long", () => {
        expect(problemsOf(result, "window_open_too_long")).toEqual([
          {
            kind: "window_open_too_long",
            subject: { kind: "room", id: BUILDER_ROOM },
            severity: "warning",
            data: {},
          },
        ]);
      });
    });

    describe("With an opening past its limit ending", () => {
      const base = openingWorld(3 * HOUR_MS, {}, { limitAt: NOW_MS, notifiedAt: NOW_MS });
      const world = withContact(base, contactAt(base, false, 61 * SECOND_MS));
      const result = tick(world);
      it("emits dismissWindowOpen", () => {
        expect(result.effects).toContainEqual({ kind: "dismissWindowOpen", roomId: BUILDER_ROOM });
      });
      it("clears window_open_too_long", () => {
        expect(problemsOf(tick(base), "window_open_too_long")).toHaveLength(1);
        expect(problemsOf(result, "window_open_too_long")).toEqual([]);
      });
    });

    describe("With a contact unavailable for 31 min", () => {
      it("raises contact_unavailable", () => {
        const base = windowWorld();
        const result = tick(withContact(base, contactAt(base, undefined, 31 * MINUTE_MS)));
        expect(problemsOf(result, "contact_unavailable")).toEqual([
          {
            kind: "contact_unavailable",
            subject: { kind: "sensor", id: CONTACT },
            severity: "warning",
            data: {},
          },
        ]);
      });
    });

    describe("With a restart during an opening (opening saved, contacts still open)", () => {
      const base = openWorld();
      const saved = base.thermostats?.windows.get(BUILDER_ROOM);
      const world: World = {
        ...restarted(base),
        house: { kind: "frozen", membership: storedOf(base).membership, reason: "not_loaded" },
        contacts: new Map(),
      };
      const results: TickResult[] = [];
      let current = world;
      for (let i = 0; i < 3; i++) {
        const result = tick(current);
        results.push(result);
        current = next(current, result, MINUTE_MS);
      }
      it("keeps startedAt", () => {
        expect(openingAfter(tick(world))?.startedAt).toBe(saved?.startedAt);
      });
      it("neither ends nor restarts the opening while the contacts are unknown", () => {
        for (const result of results) expect(openingAfter(result)).toEqual(saved);
      });
    });

    describe("With a restart during an opening and its contact unknown since the restart", () => {
      const base = openWorld();
      const saved = base.thermostats?.windows.get(BUILDER_ROOM);
      const unknown: ContactReading = {
        open: undefined,
        changedAt: nowOf(base),
        lastOpen: undefined,
        lastAt: undefined,
      };
      const world = restarted(withContact(base, unknown));
      const results: TickResult[] = [];
      let current = world;
      for (let i = 0; i < 3; i++) {
        const result = tick(current);
        results.push(result);
        current = next(current, result, 10 * MINUTE_MS);
      }
      it("keeps the opening", () => {
        for (const result of results) expect(openingAfter(result)).toEqual(saved);
      });
      it("keeps holding the valves", () => {
        for (const result of results) {
          expect(result.rooms.get(BUILDER_ROOM)?.window?.holdsValves).toBe(true);
        }
      });
      it("raises no contact_unavailable before 30 min", () => {
        for (const result of results) expect(problemsOf(result, "contact_unavailable")).toEqual([]);
      });
    });

    describe("With a restart during an opening and contacts closed for a minute", () => {
      it("ends the opening", () => {
        const base = openWorld();
        const world = restarted(withContact(base, contactAt(base, false, MINUTE_MS)));
        expect(openingAfter(tick(world))?.endedAt).toBe(nowOf(world));
      });
    });

    describe("With the HA link down during an opening", () => {
      const world = frozen({ ...openingWorld(), contacts: new Map() });
      const saved = world.thermostats?.windows.get(BUILDER_ROOM);
      const result = tick(world);
      it("keeps the opening", () => {
        expect(openingAfter(result)).toEqual(saved);
      });
      it("keeps publishing freeze protection", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "heat", setpoint: 7 }]);
      });
      it("sets limitAt at the limit", () => {
        const late = frozen({ ...openWorld(2 * HOUR_MS), contacts: new Map() });
        expect(openingAfter(tick(late))?.limitAt).toBe(nowOf(late));
      });
    });

    describe("With the HA link down during a temperature opening past its fixed time", () => {
      it("ends the opening", () => {
        const base = pairWorld([SENSOR]);
        const opening = makeOpening({
          startedAt: nowOf(base) - 31 * MINUTE_MS,
          temperatureSince: nowOf(base) - 31 * MINUTE_MS,
        });
        const world = frozen({ ...withOpening(base, opening), contacts: new Map() });
        expect(openingAfter(tick(world))?.endedAt).toBe(nowOf(world));
      });
    });

    describe("With rejoin 0, the temperature fallen during an opening, and its contact closing", () => {
      // The sensor fell from 20 to 19.4 while the window was open; the contact closed 61 s ago.
      const settings: Partial<WindowSettings> = {
        temperature: { ...DEFAULT_WINDOW_SETTINGS.temperature, rejoinMs: 0 },
      };
      const base = withWindow(pairWorld([SENSOR]), settings);
      const startedAt = nowOf(base) - 10 * MINUTE_MS;
      const trails = new Map([
        [
          SENSOR_ID,
          [
            { value: 20, at: nowOf(base) - 15 * MINUTE_MS },
            { value: 19.4, at: nowOf(base) - 5 * MINUTE_MS },
          ],
        ],
      ]);
      const world = withOpening(
        withSensor(
          withContact(
            { ...base, memory: { ...base.memory, trails } },
            contactAt(base, false, 61 * SECOND_MS),
          ),
          reading(19.4, 5 * MINUTE_MS, nowOf(base)),
        ),
        makeOpening({ startedAt }),
      );
      const openings: (WindowOpening | undefined)[] = [];
      let current = world;
      for (let i = 0; i < 5; i++) {
        const result = tick(current);
        openings.push(openingAfter(result));
        current = next(current, result, 3 * SECOND_MS);
      }
      it("ends the opening", () => {
        expect(openings[0]?.endedAt).toBe(nowOf(world));
      });
      it("starts no new opening in the ticks after", () => {
        for (const opening of openings) {
          expect(opening).toMatchObject({ startedAt, endedAt: nowOf(world) });
        }
      });
    });

    describe("With window handling disabled and a contact unavailable for 31 min", () => {
      it("raises no contact_unavailable", () => {
        const base = windowWorld({ enabled: false });
        const result = tick(withContact(base, contactAt(base, undefined, 31 * MINUTE_MS)));
        expect(problemsOf(result, "contact_unavailable")).toEqual([]);
      });
    });

    describe("With a room whose window handling is disabled", () => {
      const base = withOpenWindowOriginal(windowWorld({ enabled: false }), "on");
      const world = withContact(base, contactAt(base, true, 31 * SECOND_MS));
      const result = tick(world);
      it("starts no opening", () => {
        expect(stateAfter(result).windows.has(BUILDER_ROOM)).toBe(false);
      });
      it("writes the open_window original back", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ open_window: "on" }]);
      });
    });

    describe("With a watched room whose valve shows open_window on and has no original", () => {
      it("saves the ledger with open_window original on before publishing off", () => {
        const world = withValues(windowWorld(), { open_window: "on" }, V);
        const result = tick(world);
        const save = result.effects.find((e) => e.kind === "saveLedger");
        if (save?.kind !== "saveLedger") throw new Error("expected saveLedger");
        expect(save.ledger.records.get(V)?.originals.open_window).toBe("on");
        const publish = result.effects.findIndex(
          (e) => e.kind === "publish" && e.valveId === V && e.values.open_window === "off",
        );
        expect(publish).toBeGreaterThan(effectIndex(result, "saveLedger"));
      });
    });

    describe("With a room resolved no more (house live)", () => {
      it("drops its opening", () => {
        const world = withOpening(windowWorld(), makeOpening(), "gone");
        expect(stateAfter(tick(world)).windows.has("gone")).toBe(false);
      });
    });

    describe("With a room resolved no more whose opening passed its limit", () => {
      it("emits dismissWindowOpen for it", () => {
        const world = withOpening(windowWorld(), makeOpening({ limitAt: NOW_MS }), "gone");
        expect(tick(world).effects).toContainEqual({ kind: "dismissWindowOpen", roomId: "gone" });
      });
    });

    describe("With writes held", () => {
      const world = held(openingWorld(2 * HOUR_MS));
      const result = tick(world);
      it("still saves openings and raises problems", () => {
        expect(savedState(result).windows.get(BUILDER_ROOM)?.limitAt).toBe(nowOf(world));
        expect(problemsOf(result, "window_open_too_long")).toHaveLength(1);
      });
      it("publishes nothing", () => {
        expect(publishes(result.effects)).toEqual([]);
      });
    });
  });

  describe("preview — open windows", () => {
    describe("With an opening holding a room", () => {
      it("plans freeze protection for its valves", () => {
        const writes = preview(openingWorld());
        for (const valveId of [V, V2]) {
          expect(writes.filter((w) => w.valveId === valveId).map((w) => w.values)).toContainEqual({
            system_mode: "heat",
            setpoint: 7,
          });
        }
      });
    });
  });

  // The TRV-ZBT's days read back (plan 3c, Task 2) ----------------------------------------------

  /** The TRV-ZBT as shipped: its days are read back from group 3. */
  const ZBT_READ = TRV_ZBT_SPEC;

  /** `values` without `keys`. */
  function without(values: SettingValues, keys: readonly SettingKey[]): SettingValues {
    return Object.fromEntries(
      Object.entries(values).filter(([key]) => !keys.includes(key as SettingKey)),
    );
  }

  /** A TRV-ZBT message naming edit group 3, so its days count when it is heard. */
  function groupThree(values: SettingValues): Decoded {
    return { values, readings: { ...EMPTY_READINGS, editGroup: 3 }, groupDays: true };
  }

  /** Delivers `decoded` at `atMs`: heard unless `heard` is false (it repeats the stored token). */
  function deliver(world: World, decoded: Decoded, atMs: number, heard = true): World {
    tokenCount += 1;
    const specs = new Map<string, ValveSpec>([[V, ZBT_READ]]);
    const state = stateOf(world);
    const event: Event = {
      kind: "device_message",
      deviceId: V,
      decoded,
      lifeToken: heard ? `r${String(tokenCount)}` : state.lifeToken,
    };
    const inbox = applyEvent(
      { states: new Map([[V, state]]), memory: world.memory },
      event,
      specs,
      atMs,
    );
    return withState({ ...world, memory: inbox.memory }, inbox.states.get(V));
  }

  /** A settled TRV-ZBT that reads its days back, showing `EQUAL_ZBT` with edit group 3. */
  function readWorld(): World {
    return settled(
      makeManaged({
        model: "trv_zbt",
        spec: ZBT_READ,
        state: makeState({ values: EQUAL_ZBT, readings: { editGroup: 3 } }),
      }),
    );
  }

  /** The world with one weekday of the room's schedule set to `day`. */
  function withOneDay(world: World, weekday: Weekday, day: ResolvedDay): World {
    const stored = storedOf(world);
    const schedules = stored.config.schedules.map((s) =>
      s.id === BUILDER_SCHEDULE
        ? {
            ...s,
            defaultWeek: {
              ...s.defaultWeek,
              [weekday]: day.map((p) => ({ ...p, preset: undefined })),
            },
          }
        : s,
    );
    return { ...world, stored: { ...stored, config: { ...stored.config, schedules } } };
  }

  /** The builder week with Tuesday `OTHER_DAY`, fitted to the TRV-ZBT. */
  const TUESDAY_CHANGED = fitted({ ...everyDay(BUILDER_DAY), tue: OTHER_DAY }, ZBT_READ).days;

  /** The refreshes of `effects` that ask for the days. */
  function dayAsks(effects: readonly Effect[]): readonly Effect[] {
    return effects.filter((e) => e.kind === "refresh" && e.days);
  }

  /** The publishes of `effects` that carry a day. */
  function dayWrites(effects: readonly Effect[]): readonly Effect[] {
    return effects.filter(
      (e) => e.kind === "publish" && Object.keys(e.values).some((key) => key.startsWith("day_")),
    );
  }

  /** Ticks every 2 s from `world` until `untilMs`, with no message; returns every effect. */
  function quiet(world: World, untilMs: number): [World, Effect[]] {
    let current = world;
    const all: Effect[] = [];
    while (nowOf(current) <= untilMs) {
      const result = tick(current);
      all.push(...valveEffects(result));
      current = next(current, result, 2 * SECOND_MS);
    }
    return [current, all];
  }

  describe("confirmedWeek (a TRV-ZBT reading its days back)", () => {
    const world = readWorld();
    const week = fitted(everyDay(BUILDER_DAY), ZBT_READ).days;
    describe("With a TRV-ZBT showing the desired seven days and active group 3", () => {
      it("returns the fitted week", () => {
        expect(confirmedWeek(ZBT_READ, vmOf(world), stateOf(world), week)).toBe(week);
      });
    });
    describe("With one day differing", () => {
      it("returns undefined", () => {
        const differs = stateOf(withValues(world, { day_tue: OTHER_DAY }));
        expect(confirmedWeek(ZBT_READ, vmOf(world), differs, week)).toBeUndefined();
      });
    });
    describe("With a day unknown", () => {
      it("returns undefined", () => {
        const unknown = { ...stateOf(world), values: without(stateOf(world).values, ["day_mon"]) };
        expect(confirmedWeek(ZBT_READ, vmOf(world), unknown, week)).toBeUndefined();
      });
    });
  });

  describe("candidates (a TRV-ZBT reading its days back)", () => {
    const desired = want(EQUAL_ZBT);
    const noMonWed = without(EQUAL_ZBT, ["day_mon", "day_wed"]);
    describe("With a TRV-ZBT whose Tuesday differs", () => {
      it("selects the schedule with day_tue only", () => {
        const state = heardAt(C0, { ...EQUAL_ZBT, day_tue: OTHER_DAY });
        expect(candidates(ZBT_READ, desired, state, unmarkedVm(ZBT_READ))).toEqual([
          { group: "schedule", values: { day_tue: BUILDER_DAY }, differed: true, marked: false },
        ]);
      });
    });
    describe("With every day equal", () => {
      it("selects no schedule", () => {
        const state = heardAt(C0, EQUAL_ZBT);
        expect(candidates(ZBT_READ, desired, state, unmarkedVm(ZBT_READ))).toEqual([]);
      });
    });
    describe("With the schedule marked and Monday unknown", () => {
      it("selects no schedule", () => {
        const vm = mark(unmarkedVm(ZBT_READ), ["schedule"], C0 + MINUTE_MS);
        const state = heardAt(C0 + 2 * MINUTE_MS, noMonWed);
        expect(candidates(ZBT_READ, desired, state, vm)).toEqual([]);
      });
    });
    describe("With the schedule unmarked and Monday unknown", () => {
      it("selects every unknown day", () => {
        const state = heardAt(C0, noMonWed);
        expect(candidates(ZBT_READ, desired, state, unmarkedVm(ZBT_READ))).toEqual([
          {
            group: "schedule",
            values: { day_mon: BUILDER_DAY, day_wed: BUILDER_DAY },
            differed: true,
            marked: false,
          },
        ]);
      });
    });
  });

  describe("tick — a TRV-ZBT reading its days back", () => {
    describe("With a TRV-ZBT whose desired week changed in one day", () => {
      it("publishes schedule_group_to_edit 3 and that one day", () => {
        const result = tick(withOneDay(readWorld(), "tue", OTHER_DAY));
        const sent = valveEffects(result).flatMap((e) =>
          e.kind === "publish" ? [TRV_ZBT_BINDING.encode(e.values)] : [],
        );
        expect(sent).toEqual([
          { schedule_group_to_edit: "3", weekly_schedule_tuesday: encodeDay(OTHER_DAY, 12) },
        ]);
      });
    });

    /** The world after the Tuesday write, with that tick's memory, at the write's instant. */
    function tuesdayWritten(): [World, TickResult] {
      const world = withOneDay(readWorld(), "tue", OTHER_DAY);
      const result = tick(world);
      expect(dayWrites(result.effects)).toHaveLength(1);
      return [next(world, result, 0), result];
    }

    describe("With a message heard at the instant of the day write, showing the old day", () => {
      const [written] = tuesdayWritten();
      const t = nowOf(written);
      const heard = deliver(written, groupThree({ day_tue: BUILDER_DAY }), t);
      const world = later(heard, 2 * SECOND_MS);
      const result = tick(world);
      it("does not confirm the week", () => {
        expect(
          confirmedWeek(ZBT_READ, vmOf(result), stateOf(world), TUESDAY_CHANGED),
        ).toBeUndefined();
      });
      it("publishes no thermostat write (no R26 activation)", () => {
        expect(thermostatWrites(result.effects)).toEqual([]);
        expect(result.effects.filter((e) => e.kind === "publishSetpoint")).toEqual([]);
      });
    });

    describe("With a routine fresh message carrying the written day before the ask", () => {
      it("does not confirm the week", () => {
        const [written] = tuesdayWritten();
        const t = nowOf(written);
        const heard = deliver(written, groupThree({ day_tue: OTHER_DAY }), t + 5 * SECOND_MS);
        const world = later(heard, 7 * SECOND_MS);
        const result = tick(world);
        expect(dayAsks(result.effects)).toEqual([]);
        expect(
          confirmedWeek(ZBT_READ, vmOf(result), stateOf(world), TUESDAY_CHANGED),
        ).toBeUndefined();
      });
    });

    describe("With the valve's answer to the ask after the settle, heard 2 s after the ask, showing the new day", () => {
      it("confirms the week", () => {
        const [written] = tuesdayWritten();
        const t = nowOf(written);
        const asking = later(written, EDIT_GROUP_SETTLE_MS);
        const asked = tick(asking);
        expect(dayAsks(asked.effects)).toHaveLength(1);
        const answered = deliver(
          next(asking, asked, 0),
          groupThree({ day_tue: OTHER_DAY }),
          t + EDIT_GROUP_SETTLE_MS + 2 * SECOND_MS,
        );
        const world = later(answered, 4 * SECOND_MS);
        const result = tick(world);
        expect(confirmedWeek(ZBT_READ, vmOf(result), stateOf(world), TUESDAY_CHANGED)).toEqual(
          TUESDAY_CHANGED,
        );
      });
    });

    describe("With Heatmaster just started and the TRV-ZBT's days unknown", () => {
      const noDays = without(EQUAL_ZBT, DAY_KEY_LIST);
      const world = makeManaged({
        model: "trv_zbt",
        spec: ZBT_READ,
        state: makeState({ values: noDays, readings: { editGroup: 3 } }),
      });
      const [, effects] = quiet(world, nowOf(world) + MINUTE_MS);
      it("publishes a refresh with days", () => {
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: true }]);
      });
      it("publishes no day before the answer", () => {
        expect(dayWrites(effects)).toEqual([]);
      });
    });

    describe("With a day write unanswered for 60 s", () => {
      const [written] = tuesdayWritten();
      const [, effects] = quiet(written, nowOf(written) + MINUTE_MS);
      it("publishes one refresh with days", () => {
        expect(dayAsks(effects)).toHaveLength(1);
      });
      it("publishes no second day write before its answer or the backoff", () => {
        expect(dayWrites(effects)).toEqual([]);
      });
    });

    describe("With an R4 ask for a thermostat write only", () => {
      it("publishes a refresh without days", () => {
        const base = readWorld();
        const t = nowOf(base);
        const from = { mode: "auto", setpoint: 17 } as const;
        const sent = { wanted: HEAT_22, at: t - MINUTE_MS - SECOND_MS, from };
        const expectation = makeExpectation({ week: savedWeekOf(base, ZBT_READ), sent: [sent] });
        const world = withThermostat(withExpectation(base, expectation), overrideAt(base, HOUR_MS));
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: false }]);
      });
    });

    describe("With a resend marked on a TRV-ZBT showing the previous week's point", () => {
      it("publishes a refresh with days, not the whole week", () => {
        const base = readWorld();
        const previous = savedWeekOf(withWeekDay(base, OTHER_DAY), ZBT_READ);
        const expectation = makeExpectation({ week: savedWeekOf(base, ZBT_READ), previous });
        // OTHER_DAY holds 21 at noon; the builder week holds 17 and 20.
        const world = withExpectation(
          withValues(base, { system_mode: "auto", setpoint: 21 }),
          expectation,
        );
        expect(valveEffects(tick(world))).toEqual([{ kind: "refresh", valveId: V, days: true }]);
      });
    });

    describe("With a day write, then a heard group-3 message at +1 s showing the new day and the previous week's point", () => {
      // The saved week is the desired builder week (17 and 20); a week of OTHER_DAY (21 at noon)
      // was written before it and never confirmed. The valve shows Tuesday differing, so Tuesday
      // is written and the OTHER_DAY week becomes the previous one. A second later the valve shows
      // the written Tuesday and the previous week's 21: the room resends (R23).
      const base = readWorld();
      const written = savedWeekOf(withWeekDay(base, OTHER_DAY), ZBT_READ);
      const expectation = makeExpectation({ week: savedWeekOf(base, ZBT_READ), written });
      const world = withValues(withExpectation(base, expectation), { day_tue: OTHER_DAY });
      const t = nowOf(world);
      const wrote = tick(world);
      const heard = deliver(
        next(world, wrote, 0),
        groupThree({ ...EQUAL_ZBT, system_mode: "auto", setpoint: 21 }),
        t + SECOND_MS,
      );
      const [, effects] = quiet(later(heard, SECOND_MS), t + EDIT_GROUP_SETTLE_MS - SECOND_MS);
      it("publishes the day write", () => {
        expect(dayWrites(wrote.effects)).toHaveLength(1);
      });
      it("publishes no refresh with days before +15 s", () => {
        expect(dayAsks(effects)).toEqual([]);
      });
    });

    describe("With a TRV-ZBT reporting edit group 1 after a Zigbee2MQTT restart", () => {
      const base = readWorld();
      const t = nowOf(base);
      const specs = new Map<string, ValveSpec>([[V, ZBT_READ]]);
      const restarted = applyEvent(
        { states: new Map([[V, stateOf(base)]]), memory: base.memory },
        { kind: "bridge_restarted", transport: "z2m" },
        specs,
        t,
      );
      const payload = {
        ...Object.fromEntries(
          Object.values(Z2M_DAY_PAYLOAD).map((key) => [key, encodeDay(OTHER_DAY, 12)]),
        ),
        schedule_group_to_edit: "1",
        schedule_active_group: "3",
      };
      const world = later(
        deliver(
          withState({ ...base, memory: restarted.memory }, restarted.states.get(V)),
          TRV_ZBT_BINDING.decode(payload),
          t + SECOND_MS,
        ),
        2 * SECOND_MS,
      );
      const effects = valveEffects(tick(world));
      const first = effects.findIndex((e) => e.kind === "publish");
      it("writes the edit group alone", () => {
        const sent = effects.flatMap((e) =>
          e.kind === "publish" ? [TRV_ZBT_BINDING.encode(e.values)] : [],
        );
        expect(sent).toEqual([{ schedule_group_to_edit: "3" }]);
      });
      it("asks no day before it", () => {
        expect(dayAsks(effects.slice(0, first))).toEqual([]);
      });
      it("writes no day before it", () => {
        expect(dayWrites(effects.slice(0, first))).toEqual([]);
      });
      it("takes no days from that message", () => {
        expect(stateOf(world).values.day_tue).toEqual(BUILDER_DAY);
      });
    });

    describe("With a knob hold on a TRV-ZBT and another weekday written", () => {
      const base = readWorld();
      const t = nowOf(base);
      const knob: ThermostatWanted = { mode: "auto", setpoint: 17.5, scheduled: false };
      const override = makeThermostat({
        target: 17.5,
        origin: { source: "valve", valveId: V },
        since: t - 3 * SECOND_MS,
      });
      const holding = withThermostat(
        confirmedAt(withValues(base, { system_mode: "auto", setpoint: 17.5 }), knob),
        override,
      );
      const world = withOneDay(holding, "tue", OTHER_DAY);
      const first = tick(world);
      // M21: the hold survives a write of another weekday.
      const answered = deliver(
        next(world, first, 0),
        groupThree({ system_mode: "auto", setpoint: 17.5, day_tue: OTHER_DAY }),
        t + SECOND_MS,
      );
      const second = tick(later(answered, 2 * SECOND_MS));
      it("keeps the room's override", () => {
        expect(dayWrites(first.effects)).toHaveLength(1);
        expect(stateAfter(second).rooms.get(BUILDER_ROOM)).toEqual(override);
      });
      it("publishes no thermostat write", () => {
        expect(thermostatWrites([...first.effects, ...second.effects])).toEqual([]);
      });
      it("adopts nothing", () => {
        expect(stateAfter(second).valves.get(V)?.confirmed).toEqual(knob);
      });
    });
  });

  // The season's week in the tick (plan 3c, Task 5) --------------------------------------------

  /** A wall time in the builders' zone, `"2026-11-30T12:00"`. */
  function wall(text: string): Temporal.ZonedDateTime {
    return Temporal.PlainDateTime.from(text).toZonedDateTime(BUILDER_NOW.timeZoneId);
  }

  function msOf(text: string): number {
    return wall(text).epochMilliseconds;
  }

  /** The texts of a week whose weekday `i` (Monday 0) is `make(i)`. */
  function textsBy(make: (i: number) => string): Readonly<Record<Weekday, string>> {
    return Object.fromEntries(WEEKDAYS.map((day, i) => [day, make(i)])) as Record<Weekday, string>;
  }

  function weekFrom(texts: Readonly<Record<Weekday, string>>): Week {
    const day = (weekday: Weekday): readonly SetPoint[] =>
      points(texts[weekday]).map((p) => ({
        time: p.time,
        preset: undefined,
        temperature: p.temperature,
      }));
    return {
      mon: day("mon"),
      tue: day("tue"),
      wed: day("wed"),
      thu: day("thu"),
      fri: day("fri"),
      sat: day("sat"),
      sun: day("sun"),
    };
  }

  function resolvedFrom(texts: Readonly<Record<Weekday, string>>): ResolvedWeek {
    return Object.fromEntries(WEEKDAYS.map((day) => [day, points(texts[day])])) as ResolvedWeek;
  }

  /** Autumn/spring runs the default week: 16 at night, 18 to 21 from 07:00 to 21:00. */
  const AUTUMN_TEXTS = textsBy((i) => `00:00/16 07:00/${String(18 + i / 2)} 21:00/16`);
  /** Winter: 15 at night, 22 to 25 from 06:00 to 22:00. It differs from autumn on every day. */
  const WINTER_TEXTS = textsBy((i) => `00:00/15 06:00/${String(22 + i / 2)} 22:00/15`);
  /** Summer: 11 at night, 12 to 15 from 08:00. */
  const SUMMER_TEXTS = textsBy((i) => `00:00/11 08:00/${String(12 + i / 2)}`);

  const SEASON_DAYS: Readonly<Record<Season, ResolvedWeek>> = {
    winter: resolvedFrom(WINTER_TEXTS),
    autumn_spring: resolvedFrom(AUTUMN_TEXTS),
    summer: resolvedFrom(SUMMER_TEXTS),
  };

  /** The builder schedule with its own winter and summer weeks; autumn/spring runs the default. */
  const SEASON_SCHEDULE: Schedule = {
    id: BUILDER_SCHEDULE,
    name: "Seasons",
    defaultWeek: weekFrom(AUTUMN_TEXTS),
    seasons: {
      winter: { kind: "week", week: weekFrom(WINTER_TEXTS) },
      summer: { kind: "week", week: weekFrom(SUMMER_TEXTS) },
    },
    houseModes: {},
    childLock: undefined,
  };

  /** Summer forced at 12:00 on 2026-11-30, until 2026-12-01 00:00 (S4). */
  const SUMMER_FORCED: ForcedSeason = {
    season: "summer",
    at: msOf("2026-11-30T12:00"),
    until: msOf("2026-12-01T00:00"),
  };

  // The Vacation overlay (plan 3d, Task 5) ---------------------------------------------------

  /** The valves' normal day in D2. */
  const VACATION_DAY = points("00:00/18 07:00/21 22:00/18");
  /** The builder schedule running `VACATION_DAY` on every weekday in every season. */
  const VACATION_SCHEDULE: Schedule = {
    id: BUILDER_SCHEDULE,
    name: "Vacation",
    defaultWeek: weekFrom(textsBy(() => "00:00/18 07:00/21 22:00/18")),
    seasons: {},
    houseModes: {},
    childLock: undefined,
  };
  /** D2's planned range: Fri 2026-12-18 14:00 to Sun 2026-12-27 18:00. */
  const D2_RANGE = { from: msOf("2026-12-18T14:00"), until: msOf("2026-12-27T18:00") };
  /** The house at home, untracked, with D2's range saved. */
  const D2_HOUSE: HouseState = makeHouseState({ planned: D2_RANGE });
  /** The builder room with its own frost preset, 9. */
  const FROST_9_ROOM: Room = {
    id: BUILDER_ROOM,
    name: "Living room",
    scheduleId: BUILDER_SCHEDULE,
    valves: [{ valveId: V }],
    sensors: [],
    presets: { comfort: undefined, eco: undefined, frost: 9, boost: undefined },
    overrideEnd: DEFAULT_SETTINGS.overrideEnd,
    overrideDurationMs: DEFAULT_SETTINGS.overrideDurationMs,
    contacts: [],
    window: DEFAULT_WINDOW_SETTINGS,
    seasonOff: DEFAULT_SEASON_OFF,
    houseModeChange: "resume_heating",
    childLock: "off",
    childLockSource: "house",
    heatNetwork: undefined,
    heatRequest: "count",
    limits: undefined,
    overrideMaxMs: undefined,
    houseModes: "follow",
  };

  /** Each weekday slot holding the day of the season `seasonOfSlot` names, fitted to the spec. */
  function daysFor(spec: ValveSpec, seasonOfSlot: (day: Weekday) => Season): SettingValues {
    const week = Object.fromEntries(
      WEEKDAYS.map((day) => [day, SEASON_DAYS[seasonOfSlot(day)][day]]),
    ) as ResolvedWeek;
    const days = fitted(week, spec).days;
    return Object.fromEntries(WEEKDAYS.map((day) => [DAY_KEYS[day], days[day]]));
  }

  /** The day keys of a publish. */
  function daysOf(effect: Effect): SettingValues {
    if (effect.kind !== "publish") return {};
    return Object.fromEntries(
      Object.entries(effect.values).filter(([key]) => DAY_KEY_LIST.includes(key as SettingKey)),
    );
  }

  /** The world with the room on `SEASON_SCHEDULE` and the season state's force set. */
  function onSeasons(world: World, forced: ForcedSeason | undefined): World {
    const stored = storedOf(world);
    const config = { ...stored.config, schedules: [SEASON_SCHEDULE] };
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    return {
      ...world,
      stored: { ...stored, config },
      thermostats: { ...state, season: { ...state.season, forced } },
    };
  }

  /**
   * One valve of the model (the TRV-ZBT reading its days back) in the builder room on
   * `SEASON_SCHEDULE` under `forced`, showing the room's composite week at `from` in `auto` at the
   * point then in force, settled from `from`, and returned at `at`.
   */
  function seasonWorld(
    model: "trvzb" | "trv_zbt",
    from: string,
    at: string,
    forced?: ForcedSeason,
  ): World {
    const spec = model === "trvzb" ? makeSpec("trvzb") : ZBT_READ;
    const start = wall(from);
    const composite = resolveWeek(
      seasonWeek(SEASON_SCHEDULE, DEFAULT_SEASON_STARTS, forced, start),
      DEFAULT_PRESETS,
    );
    const days = fitted(composite, spec).days;
    const values: SettingValues = {
      ...Object.fromEntries(WEEKDAYS.map((day) => [DAY_KEYS[day], days[day]])),
      sensor_source: "internal",
      ...BUILDER_THERMOSTAT,
      setpoint: activePoint(composite, start).temperature,
      ...(model === "trv_zbt" ? { active_group: 3 } : {}),
    };
    const managed = makeManaged({
      model,
      spec,
      state: makeState({
        values,
        readings: model === "trv_zbt" ? { editGroup: 3 } : {},
        nowMs: start.epochMilliseconds,
        heardAgoMs: 0,
      }),
    });
    const placed = onSeasons({ ...managed, now: start }, forced);
    const world = settled(
      withExpectation(placed, makeExpectation({ week: savedWeekOf(placed, spec) })),
    );
    if (nowOf(world) > msOf(at)) throw new Error(`settled after ${at}`);
    return { ...world, now: wall(at) };
  }

  /** The valve's answer to `effect` a second after now: what was written, or its days when asked. */
  function answer(world: World, effect: Effect): World {
    const atMs = nowOf(world) + SECOND_MS;
    let values: SettingValues = {};
    if (effect.kind === "publish") values = effect.values;
    else if (effect.kind === "refresh" && effect.days) values = daysShownBy(world);
    if (viewOf(world).spec === ZBT_READ) return deliver(world, groupThree(values), atMs);
    return hear(world, values, atMs);
  }

  /** The days the valve's state shows. */
  function daysShownBy(world: World): SettingValues {
    const shown = stateOf(world).values;
    return Object.fromEntries(
      DAY_KEY_LIST.flatMap((key) => (key in shown ? [[key, shown[key]]] : [])),
    );
  }

  /**
   * Ticks every `stepMs` from `world` until `untilMs`, the valve answering each publish and refresh
   * a second later; returns the last world and every effect.
   */
  function answered(world: World, untilMs: number, stepMs = 30 * SECOND_MS): [World, Effect[]] {
    let current = world;
    const all: Effect[] = [];
    while (nowOf(current) <= untilMs) {
      const result = tick(current);
      all.push(...result.effects);
      current = next(current, result, 0);
      for (const effect of valveEffects(result)) {
        if (effect.kind === "publish" || effect.kind === "refresh")
          current = answer(current, effect);
      }
      current = later(current, stepMs);
    }
    return [current, all];
  }

  describe("roomWeek", () => {
    describe("With a schedule whose winter week differs, on 2026-11-30 12:00", () => {
      it("gives Tuesday the winter week's Tuesday, resolved with the room's presets", () => {
        const eco = {
          time: Temporal.PlainTime.from("00:00"),
          preset: "eco",
          temperature: undefined,
        } as const;
        const comfort = {
          ...eco,
          time: Temporal.PlainTime.from("06:00"),
          preset: "comfort",
        } as const;
        const schedule: Schedule = {
          ...SEASON_SCHEDULE,
          seasons: {
            winter: { kind: "week", week: { ...weekFrom(WINTER_TEXTS), tue: [eco, comfort] } },
          },
        };
        const room: Room = {
          id: BUILDER_ROOM,
          name: "Living room",
          scheduleId: BUILDER_SCHEDULE,
          valves: [{ valveId: V }],
          sensors: [],
          presets: { comfort: 23, eco: undefined, frost: undefined, boost: undefined },
          overrideEnd: DEFAULT_SETTINGS.overrideEnd,
          overrideDurationMs: DEFAULT_SETTINGS.overrideDurationMs,
          contacts: [],
          window: DEFAULT_WINDOW_SETTINGS,
          seasonOff: DEFAULT_SEASON_OFF,
          houseModeChange: "resume_heating",
          childLock: "off",
          childLockSource: "house",
          heatNetwork: undefined,
          heatRequest: "count",
          limits: undefined,
          overrideMaxMs: undefined,
          houseModes: "follow",
        };
        const config = makeConfig({ rooms: [room], schedules: [schedule] });
        const week = roomWeek(config, room, undefined, undefined, wall("2026-11-30T12:00"));
        expect(week?.tue).toEqual(points(`00:00/${String(DEFAULT_PRESETS.eco)} 06:00/23`));
      });
    });

    describe("With a room whose schedule ignores vacation and a planned span", () => {
      it("gives the composite unchanged", () => {
        const schedule: Schedule = {
          ...VACATION_SCHEDULE,
          houseModes: { vacation: { kind: "ignore" } },
        };
        const config = makeConfig({ rooms: [FROST_9_ROOM], schedules: [schedule] });
        const now = wall("2026-12-14T12:00");
        const vacation = roomVacation(config, FROST_9_ROOM, D2_HOUSE, now.epochMilliseconds);
        expect(roomWeek(config, FROST_9_ROOM, undefined, vacation, now)).toEqual(
          roomWeek(config, FROST_9_ROOM, undefined, undefined, now),
        );
      });
    });

    describe("With a room following vacation and a planned span", () => {
      it("gives the overlaid week at the room's frost preset", () => {
        const config = makeConfig({ rooms: [FROST_9_ROOM], schedules: [VACATION_SCHEDULE] });
        const now = wall("2026-12-14T12:00");
        const vacation = roomVacation(config, FROST_9_ROOM, D2_HOUSE, now.epochMilliseconds);
        const week = roomWeek(config, FROST_9_ROOM, undefined, vacation, now);
        expect([week?.thu, week?.fri, week?.sat, week?.sun]).toEqual([
          VACATION_DAY,
          points("00:00/18 07:00/21 14:00/9"),
          points("00:00/9"),
          points("00:00/9"),
        ]);
      });
    });
  });

  describe("tick — the season's week", () => {
    describe("With a TRVZB on a schedule whose winter week differs on every day, from 2026-11-25 to 2026-12-01", () => {
      const id = valveIdOf(1);
      const room = simRoom(BUILDER_ROOM, [id]);
      const config = makeConfig({ rooms: [room], schedules: [SEASON_SCHEDULE] });
      const startMs = msOf("2026-11-24T12:00");
      const sim = createSimDriver({
        config,
        membership: membershipOf([room]),
        ledger: recordedLedger([{ valveId: id, model: "trvzb" }]),
        // It reports on its own, as a real valve does, so it is never silent.
        valves: [
          { ...inSyncValve(config, [room], room.id, id, "trvzb", startMs), selfReports: true },
        ],
        sensors: [],
        startMs,
      });
      sim.runTo(msOf("2026-12-01T12:00") - startMs, MINUTE_MS);
      // A whole week is the marked write, at the start and every 24 h; the rest are unmarked.
      const unmarked = sim
        .effectsOf(id, "publish")
        .map((entry) => ({ at: entry.at + startMs, days: daysOf(entry.effect) }))
        .filter((write) => {
          const count = Object.keys(write.days).length;
          return count > 0 && count < WEEKDAYS.length;
        });
      const expected = ["11-25", "11-26", "11-27", "11-28", "11-29", "11-30", "12-01"].map(
        (date) => {
          const at = wall(`2026-${date}T00:02`);
          const slot = WEEKDAYS[at.subtract({ days: 1 }).dayOfWeek - 1] ?? "mon";
          const winter = daysFor(TRVZB, () => "winter");
          return { at: at.epochMilliseconds, days: { [DAY_KEYS[slot]]: winter[DAY_KEYS[slot]] } };
        },
      );
      it("publishes one day per date, at 00:02, the slot of D2", () => {
        for (const write of expected) expect(unmarked).toContainEqual(write);
      });
      it("publishes no other unmarked schedule write", () => {
        expect(unmarked).toHaveLength(expected.length);
      });
    });

    describe("With a TRV-ZBT, the same week, on 2026-12-01 at 00:00 with every slot written ahead", () => {
      it("publishes no day", () => {
        const world = seasonWorld("trv_zbt", "2026-11-30T23:00", "2026-12-01T00:00");
        const [, effects] = quiet(world, msOf("2026-12-01T00:01:58"));
        expect(dayWrites(effects)).toEqual([]);
      });
    });

    describe("With a TRV-ZBT and Heatmaster restarted at 00:01 on 2026-12-01, every slot written ahead", () => {
      const base = seasonWorld("trv_zbt", "2026-11-30T23:00", "2026-11-30T23:59:50");
      const reported = deliver(
        base,
        groupThree({ ...daysShownBy(base), system_mode: "auto", setpoint: 16 }),
        msOf("2026-11-30T23:59:50"),
      );
      const world = restarted({ ...reported, now: wall("2026-12-01T00:01") });
      const first = tick(world);
      const [last, effects] = answered(world, msOf("2026-12-01T00:01:59"));
      it("publishes a refresh with days and no day", () => {
        expect(valveEffects(first)).toContainEqual({ kind: "refresh", valveId: V, days: true });
        expect(dayWrites(effects)).toEqual([]);
      });
      it("adopts no person's change from a report heard at 23:59:50", () => {
        const saved = effects.flatMap((e) => (e.kind === "saveThermostats" ? [e.state] : []));
        expect(saved.some((state) => state.rooms.has(BUILDER_ROOM))).toBe(false);
        expect(last.thermostats?.rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a TRVZB and Heatmaster restarted at 00:01 on 2026-12-01", () => {
      const base = seasonWorld("trvzb", "2026-11-30T23:00", "2026-11-30T23:59:50");
      const reported = hear(
        base,
        { system_mode: "auto", setpoint: 16 },
        msOf("2026-11-30T23:59:50"),
      );
      const world = restarted({ ...reported, now: wall("2026-12-01T00:01") });
      const [, effects] = answered(world, msOf("2026-12-01T00:01:59"));
      it("publishes the whole composite week once (the start mark)", () => {
        const composite = daysFor(TRVZB, (day) => (day === "mon" ? "autumn_spring" : "winter"));
        expect(dayWrites(effects).map(daysOf)).toEqual([composite]);
      });
      it("publishes no other schedule write", () => {
        expect(dayWrites(effects)).toHaveLength(1);
      });
    });

    describe("With a TRV-ZBT and Heatmaster down from 2026-11-24 to 2026-12-01 01:00", () => {
      it("publishes every differing day in one message", () => {
        const base = seasonWorld("trv_zbt", "2026-11-24T12:00", "2026-11-24T13:00");
        const start = restarted({ ...base, now: wall("2026-12-01T01:00") });
        // The valve's own report as Heatmaster starts: autumn's Tuesday, 16 at night.
        const world = deliver(
          start,
          groupThree({ ...daysShownBy(base), system_mode: "auto", setpoint: 16 }),
          nowOf(start),
        );
        const [, effects] = answered(world, msOf("2026-12-01T01:10"));
        expect(dayWrites(effects).map(daysOf)).toEqual([daysFor(ZBT_READ, () => "winter")]);
      });
    });

    describe("With the daily slot write's echo heard on a TRVZB in auto", () => {
      it("adopts nothing", () => {
        const base = seasonWorld("trvzb", "2026-11-30T23:00", "2026-12-01T00:02");
        // At 00:00 the valve took Tuesday's first point, the winter 15.
        const midnight = hear(
          base,
          { system_mode: "auto", setpoint: 15 },
          msOf("2026-12-01T00:00:05"),
        );
        const wrote = tick(midnight);
        const [write] = dayWrites(wrote.effects);
        if (write?.kind !== "publish") throw new Error("expected the slot write");
        expect(daysOf(write)).toEqual({ day_mon: daysFor(TRVZB, () => "winter").day_mon });
        const echoed = hear(
          next(midnight, wrote, 0),
          { ...write.values, system_mode: "auto", setpoint: 15 },
          msOf("2026-12-01T00:02:01"),
        );
        const result = tick(later(echoed, 29 * SECOND_MS));
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(expectationAfter(result)?.confirmed).toMatchObject({
          mode: "auto",
          scheduled: true,
        });
      });
    });

    describe("With summer forced at 12:00 on 2026-11-30 and a summer week", () => {
      const base = seasonWorld("trvzb", "2026-11-30T11:00", "2026-11-30T12:00");
      // Thursday's slot still holds the autumn day (a write was lost).
      const autumnThursday = daysFor(TRVZB, () => "autumn_spring").day_thu;
      if (autumnThursday === undefined) throw new Error("no autumn Thursday");
      const stale = withValues(base, { day_thu: autumnThursday });
      const world = onSeasons(stale, SUMMER_FORCED);
      const result = tick(world);
      it("publishes today's slot with the other differing days in one message", () => {
        expect(dayWrites(result.effects).map(daysOf)).toEqual([
          {
            day_mon: daysFor(TRVZB, () => "summer").day_mon,
            day_thu: daysFor(TRVZB, () => "winter").day_thu,
          },
        ]);
      });
      it("adopts nothing when the valve in auto shows the new point (M1)", () => {
        const [write] = dayWrites(result.effects);
        const values = write?.kind === "publish" ? write.values : {};
        // Summer's Monday holds 12 from 08:00.
        const shown = hear(
          next(world, result, 0),
          { ...values, system_mode: "auto", setpoint: 12 },
          nowOf(world) + SECOND_MS,
        );
        const after = tick(later(shown, 29 * SECOND_MS));
        expect(stateAfter(after).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(thermostatWrites(after.effects)).toEqual([]);
      });
    });

    describe("With summer forced until 2026-12-01 00:00, at 00:00:30", () => {
      const world = seasonWorld("trvzb", "2026-11-30T23:00", "2026-12-01T00:00:30", SUMMER_FORCED);
      it("keeps the force in the state", () => {
        expect(tick(world).thermostats?.season.forced).toEqual(SUMMER_FORCED);
      });
      it("publishes no day for yesterday's slot", () => {
        const [, effects] = quiet(world, msOf("2026-12-01T00:01:58"));
        expect(dayWrites(effects)).toEqual([]);
      });
    });

    describe("With the same force at 00:02:30", () => {
      const world = seasonWorld("trvzb", "2026-11-30T23:00", "2026-12-01T00:02:30", SUMMER_FORCED);
      it("saves the state without the force", () => {
        expect(savedState(tick(world)).season.forced).toBeUndefined();
      });
      it("publishes yesterday's slot for next week, once", () => {
        const [, effects] = answered(world, msOf("2026-12-01T00:10"));
        expect(dayWrites(effects).map(daysOf)).toEqual([
          { day_mon: daysFor(TRVZB, () => "winter").day_mon },
        ]);
      });
    });

    describe("With a next_change override made at 23:55 on 2026-11-30", () => {
      it("ends it at the winter Tuesday's first point after 00:05", () => {
        const base = seasonWorld("trvzb", "2026-11-30T23:00", "2026-11-30T23:55:05");
        const knob = hear(base, { system_mode: "heat", setpoint: 22 }, msOf("2026-11-30T23:55"));
        expect(stateAfter(tick(knob)).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          rule: "next_change",
          endsAt: msOf("2026-12-01T06:00"),
        });
      });
    });

    describe("At 22:00 on 2026-11-30", () => {
      it("shows the room's next change from the winter Tuesday", () => {
        const world = seasonWorld("trvzb", "2026-11-30T21:00", "2026-11-30T22:00");
        const room = tick(world).rooms.get(BUILDER_ROOM);
        expect([room?.nextChangeAt, room?.nextTarget]).toEqual([msOf("2026-12-01T00:00"), 15]);
      });
    });
  });

  // The season hold in the tick (plan 3c, Task 7) ----------------------------------------------

  /** Heat at the frost preset (7): the hold's wanted state under `frost_heat`. */
  const FROST_HEAT: SettingValues = { system_mode: "heat", setpoint: 7 };

  /**
   * The builder room holding the TRVZB `V` and the TRV-ZBT `V2` in `auto` on the builder week, its
   * season-off settings changed as given and the world changed by `prepare`, settled from `from`
   * and returned at `at`.
   */
  function pairOn(
    from: string,
    at: string,
    seasonOff: Partial<SeasonOffSettings> = {},
    prepare: (world: World) => World = (world) => world,
  ): World {
    const start = wall(from);
    const nowMs = start.epochMilliseconds;
    const base: World = {
      ...makeManaged({ state: makeState({ values: EQUAL, nowMs }) }),
      now: start,
    };
    const placed = withRooms(base, (rooms) =>
      rooms.map((room) => ({
        ...room,
        valves: [...room.valves, { valveId: V2 }],
        seasonOff: { ...room.seasonOff, ...seasonOff },
      })),
    );
    const ledger = withRecord(placed.ledger ?? EMPTY_LEDGER, {
      valveId: V2,
      profile: "sonoff_trv_zbt",
      adoptedAt: nowMs - 24 * HOUR_MS,
      originals: makeOriginals("trv_zbt"),
    });
    const world = withView(
      { ...placed, ledger },
      {
        name: "second",
        spec: makeSpec("trv_zbt"),
        usable: true,
        state: makeState({ values: EQUAL_ZBT, nowMs }),
      },
      V2,
    );
    const done = settled(prepare(world));
    if (nowOf(done) > msOf(at)) throw new Error(`settled after ${at}`);
    return { ...done, now: wall(at) };
  }

  /** The world with the room's hold saved. */
  function withHold(world: World, since: number, roomId = BUILDER_ROOM): World {
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    const holds = new Map(state.holds);
    holds.set(roomId, { since, droppedAt: undefined });
    return { ...world, thermostats: { ...state, holds } };
  }

  /** The world with the season state's gate saved. */
  function withGate(world: World, gate: GateState): World {
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    return { ...world, thermostats: { ...state, season: { ...state.season, gate } } };
  }

  /** The world with an outdoor source configured (the builders' rule) and its reading. */
  function withOutdoor(
    world: World,
    reading: OutdoorReading,
    outdoor: Partial<OutdoorSettings> = {},
  ): World {
    const stored = storedOf(world);
    const settings = stored.config.settings;
    const seasons = { ...settings.seasons, outdoor: makeOutdoorSettings(outdoor) };
    const config = { ...stored.config, settings: { ...settings, seasons } };
    return { ...world, stored: { ...stored, config }, outdoor: reading };
  }

  /** One sample of `celsius` from 25 h before the world's now: the whole window's value. */
  function steadyOutdoor(world: World, celsius: number): OutdoorReading {
    return makeOutdoorReading({
      samples: [{ celsius, at: nowOf(world) - 25 * HOUR_MS }],
      watchedAt: nowOf(world) - 48 * HOUR_MS,
    });
  }

  /**
   * The pair held in summer at `at`: settled from an hour before (the hold written then), both
   * valves at heat 7 and confirmed there, the hold saved since 2026-06-01 00:00.
   */
  function heldPair(at: string, seasonOff: Partial<SeasonOffSettings> = {}): World {
    const from = wall(at).subtract({ hours: 1 }).toPlainDateTime().toString();
    let world = pairOn(from, at, seasonOff);
    for (const id of [V, V2]) {
      world = confirmedAt(withValues(world, FROST_HEAT, id), HEAT_7, id);
    }
    return withHold(world, msOf("2026-06-01T00:00"));
  }

  /** The world after `result`, each publish answered a second later by the valve it went to. */
  function answeredAll(world: World, result: TickResult): World {
    let current = next(world, result, 0);
    for (const effect of result.effects) {
      if (effect.kind === "publish") {
        current = hear(current, effect.values, nowOf(world) + SECOND_MS, effect.valveId);
      }
    }
    return current;
  }

  describe("tick — the season hold", () => {
    describe("With a room on summer off on 2026-06-01 00:00", () => {
      const base = pairOn("2026-05-31T23:00", "2026-06-01T00:00");
      const world = withState(base, {
        ...stateOf(base),
        readings: { ...stateOf(base).readings, running: true },
      });
      const result = tick(world);
      it("saves a hold since now", () => {
        expect(savedState(result).holds.get(BUILDER_ROOM)).toEqual({
          since: nowOf(world),
          droppedAt: undefined,
        });
      });
      it("publishes heat at the frost preset to every managed valve", () => {
        expect(publishes(valveEffects(result, V))).toEqual([FROST_HEAT]);
        expect(publishes(valveEffects(result, V2))).toEqual([FROST_HEAT]);
      });
      it("keeps the room's thermostat on its schedule", () => {
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual(SCHEDULE);
      });
      it("reports heating false", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.heating).toBe(false);
      });
    });

    describe("With season_off action off", () => {
      it("publishes off", () => {
        const world = pairOn("2026-05-31T23:00", "2026-06-01T00:00", { action: "off" });
        expect(publishes(valveEffects(tick(world), V))).toEqual([{ system_mode: "off" }]);
      });
    });

    describe("With a schedule opting into summer", () => {
      it("publishes auto on its summer week", () => {
        const summerDay = points("00:00/15");
        const held = heldPair("2026-06-10T12:00");
        const stored = storedOf(held);
        const summerWeek = weekOf(summerDay.map((p) => ({ ...p, preset: undefined })));
        const schedules = stored.config.schedules.map((s) => ({
          ...s,
          seasons: { summer: { kind: "week", week: summerWeek } } as const,
        }));
        const world = { ...held, stored: { ...stored, config: { ...stored.config, schedules } } };
        const [, effects] = drive(world, 6, 5 * SECOND_MS);
        const own = effects.filter((e) => "valveId" in e && e.valveId === V);
        expect(publishes(thermostatWrites(own))).toEqual([{ system_mode: "auto" }]);
        // Only the TRV-ZBT takes the summer week's value in force (15) with the mode.
        const other = effects.filter((e) => "valveId" in e && e.valveId === V2);
        expect(publishes(thermostatWrites(other))).toEqual([{ system_mode: "auto", setpoint: 15 }]);
        const summer = fitted(everyDay(summerDay), TRVZB).days.mon;
        expect(publishes(dayWrites(own))).toContainEqual(
          expect.objectContaining({ day_mon: summer }),
        );
      });
    });

    describe("In autumn_spring with the outdoor aggregate rising to 12.1 °C", () => {
      const base = withGate(pairWorld(), { state: "open", since: NOW_MS - 2 * HOUR_MS });
      const world = withOutdoor(base, steadyOutdoor(base, 12.1));
      const result = tick(world);
      it("saves the gate closed", () => {
        expect(savedState(result).season.gate).toEqual({ state: "closed", since: nowOf(world) });
      });
      it("holds every room on a schedule that is not off, reason warm", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.season).toMatchObject({
          reason: "warm",
          season: "autumn_spring",
          holdsValves: true,
        });
        expect(publishes(valveEffects(result, V))).toEqual([FROST_HEAT]);
        expect(publishes(valveEffects(result, V2))).toEqual([FROST_HEAT]);
      });
    });

    describe("On a first start in autumn_spring with no saved gate, fallback off, and Home Assistant still loading", () => {
      const base = pairWorld();
      const state = base.thermostats ?? EMPTY_THERMOSTAT_STATE;
      const fresh = {
        ...base,
        thermostats: { ...state, season: { ...state.season, gate: undefined } },
      };
      const loading = makeOutdoorReading({
        state: "unknown",
        since: nowOf(fresh),
        watchedAt: nowOf(fresh),
      });
      const world = withOutdoor(fresh, loading, { fallback: "off" });
      const result = tick(world);
      it("saves the gate open since now", () => {
        expect(savedState(result).season.gate).toEqual({ state: "open", since: nowOf(world) });
      });
      it("reports heating allowed with reason no_data", () => {
        expect(result.season?.heating).toMatchObject({ allowed: true, reason: "no_data" });
      });
      it("holds no room", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.season).toBeUndefined();
        expect(publishes(valveEffects(result, V))).not.toContainEqual(FROST_HEAT);
      });
    });

    describe("In winter with the gate closed", () => {
      const base = pairOn("2026-12-02T10:00", "2026-12-02T11:00");
      const closed = withGate(base, { state: "closed", since: msOf("2026-11-30T12:00") });
      const world = withOutdoor(closed, steadyOutdoor(closed, 15));
      const result = tick(world);
      it("holds no room", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.season).toBeUndefined();
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
      it("reports heating allowed with reason winter", () => {
        expect(result.season?.heating).toEqual({
          allowed: true,
          reason: "winter",
          since: msOf("2026-12-01T00:00"),
        });
      });
    });

    describe("With a timed override running when summer begins", () => {
      const base = pairOn("2026-05-31T23:00", "2026-06-01T00:00:30");
      const world = withThermostat(
        base,
        makeThermostat({
          rule: "timer",
          since: msOf("2026-05-31T23:59:50"),
          endsAt: msOf("2026-06-01T00:30"),
          origin: { source: "climate", valveId: undefined },
        }),
      );
      const first = tick(world);
      it("publishes the override until its end", () => {
        expect(publishes(valveEffects(first, V))).toEqual([{ system_mode: "heat", setpoint: 22 }]);
        const shown = answeredAll(world, first);
        const confirm = tick(later(shown, 2 * SECOND_MS));
        const before = tick(later(next(shown, confirm, 2 * SECOND_MS), 29 * MINUTE_MS));
        expect(thermostatWrites(before.effects)).toEqual([]);
      });
      it("publishes freeze protection after it ends", () => {
        const shown = answeredAll(world, first);
        const confirm = tick(later(shown, 2 * SECOND_MS));
        const after = tick(next(later(shown, 2 * SECOND_MS), confirm, 30 * MINUTE_MS));
        expect(publishes(valveEffects(after, V))).toEqual([FROST_HEAT]);
      });
    });

    describe("With a knob turned during a hold under resume_heating", () => {
      const turned = hear(heldPair("2026-06-10T12:00"), { system_mode: "heat", setpoint: 22 });
      const first = tick(turned);
      it("adopts the override", () => {
        expect(stateAfter(first).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 22,
          origin: { source: "valve", valveId: V },
        });
      });
      it("publishes nothing to the turned valve", () => {
        expect(thermostatWrites(first.effects, V)).toEqual([]);
      });
      it("publishes the override to the room's other valves after the settle", () => {
        expect(thermostatWrites(first.effects, V2)).toEqual([]);
        const second = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(second, V2))).toEqual([
          { system_mode: "heat", setpoint: 22 },
        ]);
      });
    });

    describe("With a knob turned during a hold under ignore", () => {
      const turned = hear(heldPair("2026-06-10T12:00", { manualChange: "ignore" }), {
        system_mode: "heat",
        setpoint: 22,
      });
      const first = tick(turned);
      it("keeps the room's thermostat", () => {
        expect(stateAfter(first).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("publishes nothing within 10 s", () => {
        expect(thermostatWrites(first.effects)).toEqual([]);
        const soon = tick(next(turned, first, 5 * SECOND_MS));
        expect(thermostatWrites(soon.effects)).toEqual([]);
      });
      it("publishes freeze protection to the turned valve after 10 s", () => {
        const after = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(after, V))).toEqual([FROST_HEAT]);
      });
    });

    describe("With a knob turned under ignore while a pre-hold override heats", () => {
      const override = makeThermostat({
        rule: "manual",
        endsAt: undefined,
        since: msOf("2026-05-31T20:00"),
      });
      let base = withThermostat(heldPair("2026-06-10T12:00", { manualChange: "ignore" }), override);
      for (const id of [V, V2]) base = overridden(base, id);
      const turned = hear(base, { system_mode: "heat", setpoint: 25 });
      const first = tick(turned);
      it("keeps the override", () => {
        expect(stateAfter(first).rooms.get(BUILDER_ROOM)).toEqual(override);
      });
      it("publishes nothing within 10 s", () => {
        expect(thermostatWrites(first.effects)).toEqual([]);
        const soon = tick(next(turned, first, 5 * SECOND_MS));
        expect(thermostatWrites(soon.effects)).toEqual([]);
      });
      it("republishes the override to the turned valve after 10 s", () => {
        const after = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(after, V))).toEqual([{ system_mode: "heat", setpoint: 22 }]);
      });
    });

    describe("With a knob turned under resume_heating while a pre-hold override heats", () => {
      it("adopts the change, which keeps heating", () => {
        const override = makeThermostat({
          rule: "manual",
          endsAt: undefined,
          since: msOf("2026-05-31T20:00"),
        });
        let base = withThermostat(heldPair("2026-06-10T12:00"), override);
        for (const id of [V, V2]) base = overridden(base, id);
        const turned = hear(base, { system_mode: "heat", setpoint: 25 });
        const first = tick(turned);
        expect(stateAfter(first).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 25,
        });
        const after = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(after, V2))).toEqual([{ system_mode: "heat", setpoint: 25 }]);
      });
    });

    describe("With a window's drop settling as the window closes into a hold", () => {
      it("publishes nothing to the turned valve until the window's settle ends", () => {
        let base = withWindow(heldPair("2026-06-10T12:00"), { manualChange: "ignore" });
        // The turned valve's change was dropped by the window 5 s ago; its adoption is kept.
        base = overridden(base, V);
        const opened = withOpening(
          base,
          makeOpening({
            startedAt: nowOf(base) - 10 * MINUTE_MS,
            droppedAt: nowOf(base) - 5 * SECOND_MS,
          }),
        );
        const world = withContact(opened, contactAt(opened, false, 61 * SECOND_MS));
        const first = tick(world);
        expect(thermostatWrites(first.effects, V)).toEqual([]);
        const after = tick(next(world, first, 6 * SECOND_MS));
        expect(publishes(valveEffects(after, V))).toEqual([FROST_HEAT]);
      });
    });

    describe("With a TRV-ZBT off under a window receiving the hold's heat 7", () => {
      it("adopts nothing from its off 7, then heat 7", () => {
        let base = withWindow(heldPair("2026-06-10T12:00"), { action: "off" });
        for (const id of [V, V2]) {
          base = confirmedAt(withValues(base, { system_mode: "off" }, id), OFF_WANTED, id);
        }
        const opened = withOpening(base, makeOpening({ startedAt: nowOf(base) - 10 * MINUTE_MS }));
        const world = withContact(opened, contactAt(opened, false, 61 * SECOND_MS));
        const wrote = tick(world);
        expect(publishes(valveEffects(wrote, V2))).toEqual([FROST_HEAT]);
        const t = nowOf(world);
        const half = hear(
          next(world, wrote, 0),
          { system_mode: "off", setpoint: 7 },
          t + SECOND_MS,
          V2,
        );
        const first = tick(later(half, 2 * SECOND_MS));
        const full = hear(next(half, first, 0), FROST_HEAT, t + 3 * SECOND_MS, V2);
        const second = tick(later(full, 4 * SECOND_MS));
        expect(stateAfter(first).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(stateAfter(second).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(thermostatWrites([...first.effects, ...second.effects], V2)).toEqual([]);
      });
    });

    describe("With the hold just written and the valve's half-applied report (TRVZB heat 7 echo, TRV-ZBT off 17)", () => {
      it("adopts nothing", () => {
        const heat = pairOn("2026-05-31T23:00", "2026-06-01T00:00");
        const wroteHeat = tick(heat);
        expect(publishes(valveEffects(wroteHeat, V))).toEqual([FROST_HEAT]);
        const echoed = hear(next(heat, wroteHeat, 0), FROST_HEAT, nowOf(heat) + SECOND_MS);
        expect(stateAfter(tick(later(echoed, 2 * SECOND_MS))).rooms.has(BUILDER_ROOM)).toBe(false);

        const off = pairOn("2026-05-31T23:00", "2026-06-01T00:00", { action: "off" });
        const wroteOff = tick(off);
        expect(publishes(valveEffects(wroteOff, V2))).toEqual([{ system_mode: "off" }]);
        const half = hear(
          next(off, wroteOff, 0),
          { system_mode: "off", setpoint: 17 },
          nowOf(off) + SECOND_MS,
          V2,
        );
        expect(stateAfter(tick(later(half, 2 * SECOND_MS))).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a climate command during a hold under ignore", () => {
      const world = withHold(
        pairOn("2026-05-31T23:00", "2026-06-01T00:00:30", { manualChange: "ignore" }),
        msOf("2026-06-01T00:00"),
      );
      const effects = thermostatCommand(
        world,
        BUILDER_ROOM,
        { kind: "set_target", celsius: 22, end: undefined },
        { source: "climate", valveId: undefined },
      );
      const [save] = effects;
      if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
      it("saves the override", () => {
        expect(save.state.rooms.get(BUILDER_ROOM)).toMatchObject({ kind: "override", target: 22 });
      });
      it("keeps publishing freeze protection", () => {
        const result = tick({ ...world, thermostats: save.state });
        expect(publishes(valveEffects(result, V))).toEqual([FROST_HEAT]);
      });
    });

    describe("With a window opening in a held room that then closes", () => {
      it("publishes the window's wanted state while it holds", () => {
        const base = withWindow(heldPair("2026-06-10T12:00"), { action: "off" });
        const world = withContact(base, contactAt(base, true, 31 * SECOND_MS));
        expect(publishes(valveEffects(tick(world), V))).toEqual([{ system_mode: "off" }]);
      });
      it("publishes the hold's wanted state after it closes", () => {
        let base = withWindow(heldPair("2026-06-10T12:00"), { action: "off" });
        for (const id of [V, V2]) {
          base = confirmedAt(withValues(base, { system_mode: "off" }, id), OFF_WANTED, id);
        }
        const opened = withOpening(base, makeOpening({ startedAt: nowOf(base) - 10 * MINUTE_MS }));
        const world = withContact(opened, contactAt(opened, false, 61 * SECOND_MS));
        expect(publishes(valveEffects(tick(world), V))).toEqual([FROST_HEAT]);
      });
    });

    describe("When the hold ends at 2026-09-01 00:00", () => {
      const world = heldPair("2026-09-01T00:00");
      const result = tick(world);
      it("drops the hold", () => {
        expect(savedState(result).holds.has(BUILDER_ROOM)).toBe(false);
      });
      it("publishes the thermostat's wanted state", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("After a restart, a hold since 06-01 and a manual override from 05-31 under ignore", () => {
      const override = makeThermostat({
        rule: "manual",
        endsAt: undefined,
        since: msOf("2026-05-31T20:00"),
      });
      const world = restarted(
        withThermostat(heldPair("2026-06-10T12:00", { manualChange: "ignore" }), override),
      );
      const [last, effects] = drive(world, 8, 5 * SECOND_MS);
      it("keeps the hold's since", () => {
        expect(last.thermostats?.holds.get(BUILDER_ROOM)?.since).toBe(msOf("2026-06-01T00:00"));
      });
      it("keeps the override exempt (publishes it)", () => {
        expect(publishes(thermostatWrites(effects, V))).toContainEqual({
          system_mode: "heat",
          setpoint: 22,
        });
      });
    });

    describe("After a restart, a hold since 06-01 and an override made on 06-02 by a command under ignore", () => {
      it("holds the valves", () => {
        const override = makeThermostat({
          rule: "manual",
          endsAt: undefined,
          since: msOf("2026-06-02T09:00"),
        });
        const world = restarted(
          withThermostat(heldPair("2026-06-10T12:00", { manualChange: "ignore" }), override),
        );
        expect(tick(world).rooms.get(BUILDER_ROOM)?.season?.holdsValves).toBe(true);
        const [, effects] = drive(world, 8, 5 * SECOND_MS);
        expect(publishes(thermostatWrites(effects))).not.toContainEqual({
          system_mode: "heat",
          setpoint: 22,
        });
      });
    });

    describe("With a manual (until cancelled) override running when summer begins, under ignore", () => {
      const base = pairOn("2026-05-31T23:00", "2026-06-01T00:00:30", { manualChange: "ignore" });
      const world = withThermostat(
        base,
        makeThermostat({ rule: "manual", endsAt: undefined, since: msOf("2026-05-31T23:59:50") }),
      );
      const first = tick(world);
      it("publishes the override all summer", () => {
        expect(publishes(valveEffects(first, V))).toEqual([{ system_mode: "heat", setpoint: 22 }]);
        const shown = answeredAll(world, first);
        const confirmed = tick(later(shown, 2 * SECOND_MS));
        let late: World = { ...next(shown, confirmed, 0), now: wall("2026-08-31T23:00") };
        for (const id of [V, V2])
          late = hear(late, { system_mode: "heat", setpoint: 22 }, nowOf(late), id);
        const result = tick(later(late, SECOND_MS));
        expect(thermostatWrites(result.effects)).toEqual([]);
        expect(statusOf(result, V).target).toBe(22);
      });
      it("shows resumed", () => {
        expect(first.rooms.get(BUILDER_ROOM)?.season?.state).toBe("resumed");
      });
    });

    describe("With the state file unreadable", () => {
      const base = pairOn("2026-05-31T23:00", "2026-06-01T00:00");
      const result = tick({ ...base, thermostats: undefined });
      it("holds no room", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.season).toBeUndefined();
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
      it("tracks no gate", () => {
        expect(result.season).toMatchObject({ season: "summer", gate: undefined });
      });
    });

    describe("With a hold of a room resolved no more (house live)", () => {
      it("prunes it", () => {
        const world = withHold(pairWorld(), NOW_MS - HOUR_MS, "gone");
        expect(savedState(tick(world)).holds.has("gone")).toBe(false);
      });
    });

    describe("With the outdoor source unavailable for 61 min", () => {
      it("raises outdoor_unavailable", () => {
        const base = pairWorld();
        const world = withOutdoor(
          base,
          makeOutdoorReading({ state: "unavailable", since: nowOf(base) - 61 * MINUTE_MS }),
        );
        expect(problemsOf(tick(world), "outdoor_unavailable")).toEqual([
          {
            kind: "outdoor_unavailable",
            subject: { kind: "sensor", id: BUILDER_OUTDOOR_SOURCE },
            severity: "warning",
            data: {},
          },
        ]);
      });
    });

    describe("For the house", () => {
      it("reports the season, the force, the next change, heating allowed, the gate and the outdoor aggregate", () => {
        const base = pairWorld();
        const forced: ForcedSeason = {
          season: "winter",
          at: NOW_MS - 2 * HOUR_MS,
          until: msOf("2026-12-01T00:00"),
        };
        const gate: GateState = { state: "open", since: NOW_MS - 30 * HOUR_MS };
        const state = base.thermostats ?? EMPTY_THERMOSTAT_STATE;
        const world = withOutdoor(
          { ...base, thermostats: { ...state, season: { forced, gate } } },
          steadyOutdoor(base, 8),
        );
        expect(tick(world).season).toEqual({
          season: "winter",
          forced,
          nextChange: { at: msOf("2027-03-01T00:00"), season: "autumn_spring" },
          heating: { allowed: true, reason: "winter", since: forced.at },
          gate,
          outdoor: {
            source: BUILDER_OUTDOOR_SOURCE,
            celsius: 8,
            lowest: 8,
            samples: 1,
            method: "average",
            windowMs: 24 * HOUR_MS,
            state: "available",
          },
        });
      });
      it("shows the season from the dates and no force at 00:00:30 after summer forced until 2026-12-01 00:00", () => {
        const world = seasonWorld(
          "trvzb",
          "2026-11-30T23:00",
          "2026-12-01T00:00:30",
          SUMMER_FORCED,
        );
        expect(tick(world).season).toMatchObject({ season: "winter", forced: undefined });
      });
    });
  });

  describe("preview — the season hold", () => {
    describe("With a room held", () => {
      it("plans the hold's wanted state for its valves", () => {
        const world = pairOn("2026-05-31T23:00", "2026-06-01T00:00");
        const planned = preview(world)
          .filter((w) => w.valveId === V)
          .map((w) => w.values);
        expect(planned).toContainEqual(FROST_HEAT);
      });
    });
  });

  describe("tick — the house mode", () => {
    const IGOR = "ha:person.igor";
    const YULIA = "ha:person.yulia";
    /**
     * A world with two trackers configured, both `not_home` since 30 min before now, the house home
     * by presence and empty since then, and the Away settings given.
     */
    const houseWorld = (away: Partial<Config["settings"]["houseModes"]["away"]> = {}): World => {
      const config = makeConfig();
      const houseModes = {
        ...DEFAULT_HOUSE_MODES,
        presence: { ...DEFAULT_HOUSE_MODES.presence, trackers: [IGOR, YULIA] },
        away: { ...DEFAULT_HOUSE_MODES.away, ...away },
        vacation: { ...DEFAULT_HOUSE_MODES.vacation, end: "date" as const },
      };
      const leftAt = NOW_MS - 30 * MINUTE_MS;
      return makeWorld({
        config: { ...config, settings: { ...config.settings, houseModes } },
        presence: makePresenceInput({
          readings: new Map([
            [IGOR, makeTrackerReading("not_home", leftAt)],
            [YULIA, makeTrackerReading("not_home", leftAt)],
          ]),
        }),
        thermostats: {
          ...BUILDER_THERMOSTATS,
          house: makeHouseState({
            mode: "home",
            since: NOW_MS - 2 * HOUR_MS,
            reason: "presence",
            emptySince: leftAt,
            presence: makePresenceMemo(),
          }),
        },
      });
    };
    const saved = (result: TickResult): readonly ThermostatState[] =>
      result.effects.flatMap((e) => (e.kind === "saveThermostats" ? [e.state] : []));

    describe("With trackers configured and both not_home for 30 min", () => {
      const result = tick(houseWorld());
      it("saves the house away", () => {
        expect(saved(result).map((state) => state.house.mode)).toEqual(["away"]);
      });
      it("reports house away with reason presence", () => {
        expect(result.house).toMatchObject({ mode: "away", since: NOW_MS, reason: "presence" });
      });
    });

    describe("With the state file unreadable", () => {
      const result = tick({ ...houseWorld(), thermostats: undefined });
      it("reports no house status", () => {
        expect(result.house).toBeUndefined();
      });
      it("saves nothing", () => {
        expect(saved(result)).toEqual([]);
      });
    });

    describe("With notify on when away starts", () => {
      it("emits notifyAway after saveThermostats", () => {
        const kinds = tick(houseWorld({ notify: true })).effects.map((e) => e.kind);
        const save = kinds.indexOf("saveThermostats");
        expect(save).toBeGreaterThanOrEqual(0);
        expect(kinds.indexOf("notifyAway")).toBeGreaterThan(save);
      });
    });

    describe("With a tracker absent while the link is up", () => {
      it("raises tracker_missing", () => {
        const world = houseWorld();
        const readings = new Map([[IGOR, makeTrackerReading("not_home")]]);
        const result = tick({ ...world, presence: makePresenceInput({ readings }) });
        expect(result.problems).toContainEqual(problemTrackerMissing(YULIA));
      });
    });

    /** `houseWorld` with `BUILDER_CALENDAR` set, and what the link read of it. */
    const calendarWorld = (calendar: Partial<CalendarReading>): World => {
      const world = houseWorld();
      const stored = storedOf(world);
      const { settings } = stored.config;
      const { vacation } = settings.houseModes;
      const houseModes = {
        ...settings.houseModes,
        vacation: { ...vacation, calendar: BUILDER_CALENDAR },
      };
      const config = { ...stored.config, settings: { ...settings, houseModes } };
      return { ...world, stored: { ...stored, config }, calendar: makeCalendarReading(calendar) };
    };

    describe("With the calendar missing in Home Assistant", () => {
      it("reports vacation_calendar_missing, not while frozen or with the link down", () => {
        const missing = calendarWorld({ state: "missing", readAt: undefined });
        const problem = problemVacationCalendarMissing(BUILDER_CALENDAR);
        expect(tick(missing).problems).toContainEqual(problem);
        const { membership } = storedOf(missing);
        const house: HouseInput = { kind: "frozen", membership, reason: "link_down" };
        const frozen = { ...missing, house };
        expect(tick(frozen).problems).not.toContainEqual(problem);
        const down = calendarWorld({ state: "unknown", readAt: undefined });
        expect(tick(down).problems).not.toContainEqual(problem);
      });
    });

    describe("With no reading of the calendar for an hour", () => {
      it("reports vacation_calendar_unread, not a moment earlier and not while frozen", () => {
        const unread = calendarWorld({ readAt: undefined, unreadSince: NOW_MS - HOUR_MS });
        const problem = problemVacationCalendarUnread(BUILDER_CALENDAR);
        expect(tick(unread).problems).toContainEqual(problem);
        const early = calendarWorld({ readAt: undefined, unreadSince: NOW_MS - HOUR_MS + 1 });
        expect(tick(early).problems).not.toContainEqual(problem);
        const { membership } = storedOf(unread);
        const house: HouseInput = { kind: "frozen", membership, reason: "link_down" };
        expect(tick({ ...unread, house }).problems).not.toContainEqual(problem);
      });
    });

    describe("With an event that runs, read in this tick", () => {
      const event = { title: "Vacation", from: NOW_MS - HOUR_MS, until: NOW_MS + 90 * HOUR_MS };
      const result = tick(calendarWorld({ events: [event] }));
      it("starts its Vacation, and the status and the saved state have it", () => {
        expect(result.house).toMatchObject({
          mode: "vacation",
          reason: "planned",
          planned: undefined,
          vacationEnd: "date",
          calendar: { event, startedAt: NOW_MS, until: event.until },
        });
        expect(saved(result).map((state) => state.house.calendar)).toEqual([
          makeCalendarMemo({ event, startedAt: NOW_MS }),
        ]);
      });
      it("with another event that takes over at its end, the status has the end of that one", () => {
        const until = event.until + 48 * HOUR_MS;
        const next = { title: "Vacation in Rome", from: event.until, until };
        expect(tick(calendarWorld({ events: [event, next] })).house?.calendar).toEqual({
          event,
          startedAt: NOW_MS,
          until,
        });
      });
      it("the title is in no effect but the save, and in no problem", () => {
        const rest = result.effects.filter((effect) => effect.kind !== "saveThermostats");
        expect(JSON.stringify([rest, result.problems])).not.toContain("Vacation");
      });
    });

    describe("With a calendar set and no event in it", () => {
      it("the status has none", () => {
        expect(tick(calendarWorld({})).house).toMatchObject({ calendar: undefined });
      });
      it("the status says whether it was read", () => {
        expect(tick(calendarWorld({})).house?.calendarRead).toBe("read");
        expect(tick(calendarWorld({ readAt: undefined })).house?.calendarRead).toBe("unread");
        expect(tick(houseWorld()).house?.calendarRead).toBeUndefined();
      });
    });
  });

  // The Vacation overlay in the tick (plan 3d, Task 5) -----------------------------------------

  /** The world with the house state `house`. */
  function withHouse(world: World, house: HouseState): World {
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    return { ...world, thermostats: { ...state, house } };
  }

  /** The builder room's week in `world` at its now, with the vacation of its saved house. */
  function overlaidWeek(world: World): ResolvedWeek {
    const config = storedOf(world).config;
    const room = roomsOf("ok", storedOf(world), world.house)?.find((r) => r.id === BUILDER_ROOM);
    if (room === undefined) throw new Error("no builder room");
    const house = world.thermostats?.house;
    const vacation = roomVacation(config, room, house, nowOf(world));
    const week = roomWeek(config, room, undefined, vacation, world.now);
    if (week === undefined) throw new Error("no week");
    return week;
  }

  /**
   * A TRVZB (or `ZBT_READ`, the TRV-ZBT reading its days back on group 3) in the builder room on
   * `VACATION_SCHEDULE` with the house `house`, showing the room's week at `from` (its vacation
   * overlaid) in `auto` at the point then in force, settled from `from`, and returned at `at`.
   */
  function vacationWorld(
    from: string,
    at: string,
    house: HouseState,
    spec: ValveSpec = makeSpec("trvzb"),
  ): World {
    const start = wall(from);
    const zbt = spec === ZBT_READ;
    const managed = makeManaged({
      model: zbt ? "trv_zbt" : "trvzb",
      spec,
      state: makeState({
        values: zbt ? EQUAL_ZBT : EQUAL,
        readings: zbt ? { editGroup: 3 } : {},
        nowMs: start.epochMilliseconds,
        heardAgoMs: 0,
      }),
    });
    const stored = storedOf(managed);
    const placed = withHouse(
      {
        ...managed,
        now: start,
        stored: { ...stored, config: { ...stored.config, schedules: [VACATION_SCHEDULE] } },
      },
      house,
    );
    const week = overlaidWeek(placed);
    const days = fitted(week, spec).days;
    const shown = withValues(placed, {
      ...Object.fromEntries(WEEKDAYS.map((day) => [DAY_KEYS[day], days[day]])),
      setpoint: activePoint(week, start).temperature,
    });
    const world = settled(
      withExpectation(shown, makeExpectation({ week: savedWeekOf(shown, spec) })),
    );
    if (nowOf(world) > msOf(at)) throw new Error(`settled after ${at}`);
    return { ...world, now: wall(at) };
  }

  /** The week the valve's state shows. */
  function shownWeek(world: World): ResolvedWeek {
    const shown = stateOf(world).values;
    return Object.fromEntries(
      WEEKDAYS.map((day) => [day, shown[DAY_KEYS[day]] ?? []]),
    ) as ResolvedWeek;
  }

  /**
   * Ticks every `stepMs` from `world` until `untilMs`, the valve answering each publish and
   * refresh a second later and reporting on its own (`auto` at the point of its days) when it has
   * not been heard for 30 min; returns the last world and the valve's effects with their instants.
   */
  function timed(
    world: World,
    untilMs: number,
    stepMs = MINUTE_MS,
  ): [World, Readonly<{ at: number; effect: Effect }>[]] {
    let current = world;
    const all: Readonly<{ at: number; effect: Effect }>[] = [];
    while (nowOf(current) <= untilMs) {
      const at = nowOf(current);
      if (at - (stateOf(current).heardAt ?? 0) >= 30 * MINUTE_MS) {
        const setpoint = activePoint(shownWeek(current), current.now).temperature;
        current = hear(current, { system_mode: "auto", setpoint }, at);
      }
      const result = tick(current);
      const effects = valveEffects(result);
      all.push(...effects.map((effect) => ({ at, effect })));
      current = next(current, result, 0);
      for (const effect of effects) {
        if (effect.kind === "publish" || effect.kind === "refresh") {
          current = answer(current, effect);
        }
      }
      current = later(current, stepMs);
    }
    return [current, all];
  }

  /** An open vacation forced at Tuesday 2026-12-15 15:12:30 until set back to auto. */
  const OPEN_HOUSE: HouseState = makeHouseState({
    mode: "vacation",
    since: msOf("2026-12-15T15:12:30"),
    reason: "forced",
    forced: { mode: "vacation", at: msOf("2026-12-15T15:12:30"), rule: "cleared", occupied: true },
  });

  describe("tick — the vacation overlay", () => {
    describe("With a planned range saved on Monday for Friday 14:00", () => {
      const before = vacationWorld("2026-12-14T11:00", "2026-12-14T12:00", makeHouseState());
      const saved = withHouse(before, {
        ...(before.thermostats?.house ?? D2_HOUSE),
        planned: D2_RANGE,
      });
      const [, effects] = timed(saved, msOf("2026-12-18T14:05"));
      const flat = points("00:00/7");
      it("publishes only the differing slots, the next days' at 00:02 as each comes in range", () => {
        // A whole week is a marked write; the rest are the slots that differ.
        const unmarked = effects
          .map(({ at, effect }) => ({ at, days: daysOf(effect) }))
          .filter((write) => {
            const count = Object.keys(write.days).length;
            return count > 0 && count < WEEKDAYS.length;
          });
        expect(unmarked).toEqual([
          {
            at: msOf("2026-12-14T12:00"),
            days: { day_fri: points("00:00/18 07:00/21 14:00/7"), day_sat: flat, day_sun: flat },
          },
          { at: msOf("2026-12-15T00:02"), days: { day_mon: flat } },
          { at: msOf("2026-12-16T00:02"), days: { day_tue: flat } },
          { at: msOf("2026-12-17T00:02"), days: { day_wed: flat } },
          { at: msOf("2026-12-18T00:02"), days: { day_thu: flat } },
        ]);
      });
      it("publishes nothing at 14:00 on Friday", () => {
        const around = effects.filter(
          ({ at, effect }) =>
            effect.kind === "publish" &&
            at >= msOf("2026-12-18T13:58") &&
            at <= msOf("2026-12-18T14:05"),
        );
        expect(around).toEqual([]);
      });
    });

    describe("With an open vacation ended at 23:30 after Wednesday's slot was flattened", () => {
      it("publishes Tuesday's and Wednesday's normal days in one message", () => {
        const flattened = vacationWorld("2026-12-15T23:00", "2026-12-15T23:30", OPEN_HOUSE);
        const shown = stateOf(flattened).values;
        if (JSON.stringify(shown.day_wed) !== JSON.stringify(points("00:00/7"))) {
          throw new Error("Wednesday's slot is not flattened");
        }
        const ended = withHouse(flattened, { ...OPEN_HOUSE, forced: undefined });
        const [, effects] = timed(ended, msOf("2026-12-15T23:35"), 30 * SECOND_MS);
        expect(dayWrites(effects.map(({ effect }) => effect)).map(daysOf)).toEqual([
          { day_tue: VACATION_DAY, day_wed: VACATION_DAY },
        ]);
      });
    });

    describe("With a TRVZB echo of a flattened day in auto", () => {
      it("adopts nothing", () => {
        const before = vacationWorld("2026-12-15T14:00", "2026-12-15T15:13", makeHouseState());
        const world = withHouse(before, OPEN_HOUSE);
        const wrote = tick(world);
        const [write] = dayWrites(wrote.effects);
        if (write?.kind !== "publish") throw new Error("expected the slot write");
        expect(daysOf(write)).toEqual({ day_tue: points("00:00/18 07:00/21 15:13/7") });
        // The valve in auto takes the flat point at once (M1) and echoes the write.
        const echoed = hear(
          next(world, wrote, 0),
          { ...write.values, system_mode: "auto", setpoint: 7 },
          msOf("2026-12-15T15:13:01"),
        );
        const result = tick(later(echoed, 29 * SECOND_MS));
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(expectationAfter(result)?.confirmed).toMatchObject({
          mode: "auto",
          scheduled: true,
        });
      });
    });
  });

  // The Away hold and each room's mode in the tick (plan 3d, Task 6) ---------------------------

  /** The tracker the house-mode tests configure. */
  const IGOR = "ha:person.igor";
  /** Heat at the Away °C, the house eco preset 16. */
  const HEAT_16: SettingValues = { system_mode: "heat", setpoint: 16 };
  const AWAY_16: ThermostatWanted = { mode: "heat", setpoint: 16, scheduled: false };

  /** The world with the builder room's `houseModeChange` set. */
  function withHouseChange(world: World, change: ManualChange): World {
    return withRooms(world, (rooms) =>
      rooms.map((room) => (room.id === BUILDER_ROOM ? { ...room, houseModeChange: change } : room)),
    );
  }

  /**
   * The world with Away configured: the house eco preset 16, one tracker (Igor), and every
   * schedule's house-mode settings `scheduleModes`.
   */
  function withAway(world: World, scheduleModes: Schedule["houseModes"] = {}): World {
    const stored = storedOf(world);
    const { config } = stored;
    const { houseModes } = config.settings;
    const presence = { ...houseModes.presence, trackers: [IGOR] };
    return {
      ...world,
      stored: {
        ...stored,
        config: {
          ...config,
          presets: { ...config.presets, eco: 16 },
          schedules: config.schedules.map((s) => ({ ...s, houseModes: scheduleModes })),
          settings: { ...config.settings, houseModes: { ...houseModes, presence } },
        },
      },
    };
  }

  /** The world with Igor's tracker reporting `state`, its home value changed at `lastAt`. */
  function withIgor(world: World, state: string, lastAt: number): World {
    const readings = new Map([[IGOR, makeTrackerReading(state, lastAt)]]);
    return { ...world, presence: makePresenceInput({ readings }) };
  }

  /** The world with the room's house hold saved since `since`. */
  function withHouseHold(world: World, since: number, roomId = BUILDER_ROOM): World {
    const state = world.thermostats ?? EMPTY_THERMOSTAT_STATE;
    const houseHolds = new Map(state.houseHolds);
    houseHolds.set(roomId, { since, droppedAt: undefined });
    return { ...world, thermostats: { ...state, houseHolds } };
  }

  /** The house empty by trackers since `emptySince`, in `mode` since `since`. */
  function emptyHouse(mode: HouseMode, since: number, emptySince: number): HouseState {
    return makeHouseState({
      mode,
      since,
      reason: mode === "vacation" ? "after_away" : "presence",
      emptySince,
      presence: makePresenceMemo(),
    });
  }

  /**
   * The pair at home on 2026-11-16, settled from 11:00 and returned at 12:00, with Away configured,
   * the schedule's house-mode settings `scheduleModes`, Igor gone since 11:30 and the house still
   * home: the house goes away at 12:00 (the Away delay is 30 min).
   */
  function goingAway(scheduleModes: Schedule["houseModes"] = {}): World {
    const world = pairOn("2026-11-16T11:00", "2026-11-16T12:00", {}, (w) =>
      withAway(w, scheduleModes),
    );
    const left = msOf("2026-11-16T11:30");
    return withHouse(
      withIgor(world, "not_home", left),
      emptyHouse("home", msOf("2026-11-16T08:00"), left),
    );
  }

  /**
   * The pair held away at `at`: settled from an hour before, both valves at heat 16 and confirmed
   * there, the room's `houseModeChange` `change`, the house away since `since` (by default an hour
   * before `at`) with Igor gone 90 min before `at`, and the hold saved since `since`.
   */
  function awayPair(
    at: string,
    change: ManualChange = "resume_heating",
    since = wall(at).subtract({ hours: 1 }).epochMilliseconds,
  ): World {
    const from = wall(at).subtract({ hours: 1 }).toPlainDateTime().toString();
    let world = pairOn(from, at, {}, (w) => withAway(withHouseChange(w, change)));
    for (const id of [V, V2]) world = confirmedAt(withValues(world, HEAT_16, id), AWAY_16, id);
    const left = msOf(at) - 90 * MINUTE_MS;
    world = withHouse(withIgor(world, "not_home", left), emptyHouse("away", since, left));
    return withHouseHold(world, since);
  }

  /**
   * One valve (a TRVZB unless told) on `VACATION_SCHEDULE` in an open vacation forced at `since`
   * until cleared, settled from `from` (its overlaid week shown) and returned at `at`; the room's
   * `houseModeChange` is `change` and its house hold is saved since `since`.
   */
  function inVacation(
    from: string,
    at: string,
    since: number,
    change: ManualChange = "resume_heating",
    spec?: ValveSpec,
  ): World {
    const house = makeHouseState({
      mode: "vacation",
      since,
      reason: "forced",
      forced: { mode: "vacation", at: since, rule: "cleared", occupied: true },
    });
    const world = withHouseChange(vacationWorld(from, at, house, spec), change);
    return withHouseHold(world, since);
  }

  /**
   * The TRVZB on `VACATION_SCHEDULE` held away at 16 since 2026-12-14 11:00 with Igor gone since
   * 10:30, returned at 2026-12-15 11:00, when the Away has lasted 24 h after its delay: the house
   * becomes Vacation after Away.
   */
  function awayToVacation(): World {
    const awaySince = msOf("2026-12-14T11:00");
    const left = msOf("2026-12-14T10:30");
    const base = withAway(vacationWorld("2026-12-15T10:00", "2026-12-15T11:00", makeHouseState()));
    const held = confirmedAt(withValues(base, HEAT_16), AWAY_16);
    return withHouseHold(
      withHouse(withIgor(held, "not_home", left), emptyHouse("away", awaySince, left)),
      awaySince,
    );
  }

  /**
   * Three ticks 30 s apart from `world`; before the third the valve shows what the first two
   * published to it.
   */
  function threeTicks(world: World): readonly [TickResult, TickResult, TickResult] {
    const first = tick(world);
    const atSecond = next(world, first, 30 * SECOND_MS);
    const second = tick(atSecond);
    let shown: SettingValues = {};
    for (const values of publishes([...valveEffects(first), ...valveEffects(second)])) {
      shown = { ...shown, ...values };
    }
    const heard = hear(next(atSecond, second, 0), shown, nowOf(atSecond) + SECOND_MS);
    const third = tick(later(heard, 29 * SECOND_MS));
    return [first, second, third];
  }

  describe("tick — when Away or a pause ends", () => {
    const at = "2026-12-15T11:00";
    /** Igor in `state` at 11:00, the house Away since 10:00, with these Away settings. */
    const awayWith = (state: string, away: Partial<HouseModeSettings["away"]>): World => {
      const world = withIgor(awayPair(at), state, msOf(at));
      const stored = storedOf(world);
      const { settings } = stored.config;
      const houseModes: HouseModeSettings = {
        ...settings.houseModes,
        presence: { ...settings.houseModes.presence, nearZones: ["ha:zone.near_home"] },
        away: { ...settings.houseModes.away, ...away },
      };
      const config = { ...stored.config, settings: { ...settings, houseModes } };
      const presence = makePresenceInput({
        readings: world.presence?.readings ?? new Map(),
        zoneNames: new Map([
          ["ha:zone.home", "Home"],
          ["ha:zone.near_home", "Near Home"],
        ]),
      });
      return { ...world, stored: { ...stored, config }, presence };
    };

    describe("With an arrival and an end delay of 15 minutes", () => {
      it("the status says when Away ends, and the valves stay at the Away temperature", () => {
        const result = tick(awayWith("home", { endDelayMs: 15 * MINUTE_MS }));
        expect(result.house).toMatchObject({
          mode: "away",
          awayEndsAt: msOf(at) + 15 * MINUTE_MS,
          pausedUntil: undefined,
        });
        expect(publishes(valveEffects(result))).toEqual([]);
      });
    });

    describe("With a planned Vacation that ended on its date an hour ago, nobody home", () => {
      it("the status says until when the house stays warm", () => {
        const planned = { from: msOf(at) - 48 * HOUR_MS, until: msOf(at) - HOUR_MS };
        const world = awayWith("not_home", {});
        const house = world.thermostats?.house ?? makeHouseState();
        const result = tick(
          withHouse(world, {
            ...house,
            mode: "vacation",
            reason: "planned",
            emptySince: planned.from,
            planned,
          }),
        );
        expect(result.house).toMatchObject({
          mode: "home",
          reason: "presence",
          warmUntil: msOf(at) + 3 * HOUR_MS,
        });
      });
    });

    describe("With somebody who comes near home", () => {
      it("the status says when the pause ends, and the valves go back to the week", () => {
        const world = awayWith("Near Home", {});
        const house = world.thermostats?.house ?? makeHouseState();
        const far = { ...house, presence: makePresenceMemo({ far: [IGOR] }) };
        const result = tick(withHouse(world, far));
        expect(result.house).toMatchObject({
          mode: "home",
          reason: "near_home",
          awayEndsAt: undefined,
          pausedUntil: msOf(at) + 30 * MINUTE_MS,
        });
        expect(publishes(valveEffects(result, V))).toEqual([
          expect.objectContaining({ system_mode: "auto" }),
        ]);
      });
    });
  });

  describe("tick — the Away hold", () => {
    describe("With the house going away and a room following away (eco 16)", () => {
      const world = goingAway();
      const result = tick(world);
      it("saves a house hold since now", () => {
        expect(savedState(result).houseHolds.get(BUILDER_ROOM)).toEqual({
          since: nowOf(world),
          droppedAt: undefined,
        });
      });
      it("publishes heat at 16 to every managed valve", () => {
        expect(publishes(valveEffects(result, V))).toEqual([HEAT_16]);
        expect(publishes(valveEffects(result, V2))).toEqual([HEAT_16]);
      });
      it("keeps the room's thermostat on its schedule", () => {
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual(SCHEDULE);
      });
    });

    describe("With a room whose schedule ignores away", () => {
      it("publishes nothing new", () => {
        const world = goingAway({ away: { kind: "ignore" } });
        const result = tick(world);
        expect(result.house?.mode).toBe("away");
        // The same world with no tracker configured: the house stays home.
        const stored = storedOf(world);
        const settings = { ...stored.config.settings, houseModes: DEFAULT_HOUSE_MODES };
        const home = tick({
          ...world,
          presence: undefined,
          stored: { ...stored, config: { ...stored.config, settings } },
        });
        expect(home.house?.mode).toBe("home");
        expect(publishes(result.effects)).toEqual(publishes(home.effects));
      });
    });

    describe("When someone arrives", () => {
      const base = awayPair("2026-11-16T12:00");
      const world = withIgor(base, "home", nowOf(base));
      const result = tick(world);
      it("drops the house hold", () => {
        expect(savedState(result).houseHolds.has(BUILDER_ROOM)).toBe(false);
      });
      it("publishes auto on the schedule to the valves within the tick", () => {
        expect(publishes(thermostatWrites(result.effects)).map((v) => v.system_mode)).toEqual([
          "auto",
          "auto",
        ]);
      });
    });

    describe("With the TRVZB's heat 16 echo of the Away hold", () => {
      it("adopts nothing", () => {
        const world = goingAway();
        const wrote = tick(world);
        expect(publishes(valveEffects(wrote, V))).toEqual([HEAT_16]);
        const echoed = hear(next(world, wrote, 0), HEAT_16, nowOf(world) + SECOND_MS);
        expect(stateAfter(tick(later(echoed, 2 * SECOND_MS))).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a knob turned in away under resume_heating", () => {
      const turned = hear(awayPair("2026-11-16T12:00"), { system_mode: "heat", setpoint: 22 });
      const first = tick(turned);
      it("adopts the override", () => {
        expect(stateAfter(first).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 22,
          origin: { source: "valve", valveId: V },
        });
      });
      it("publishes the override to the room's other valves after the settle", () => {
        expect(thermostatWrites(first.effects, V2)).toEqual([]);
        const second = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(second, V2))).toEqual([
          { system_mode: "heat", setpoint: 22 },
        ]);
      });
    });

    describe("With a knob turned in away under ignore", () => {
      const turned = hear(awayPair("2026-11-16T12:00", "ignore"), {
        system_mode: "heat",
        setpoint: 22,
      });
      const first = tick(turned);
      it("keeps the room's thermostat", () => {
        expect(stateAfter(first).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("publishes heat at 16 to the turned valve after 10 s", () => {
        expect(thermostatWrites(first.effects)).toEqual([]);
        const after = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(after, V))).toEqual([HEAT_16]);
      });
    });

    describe("With a timed override running when away begins", () => {
      const world = withThermostat(
        goingAway(),
        makeThermostat({
          rule: "timer",
          since: msOf("2026-11-16T11:59:30"),
          endsAt: msOf("2026-11-16T12:30"),
          origin: { source: "climate", valveId: undefined },
        }),
      );
      const first = tick(world);
      it("publishes the override until its end", () => {
        expect(publishes(valveEffects(first, V))).toEqual([{ system_mode: "heat", setpoint: 22 }]);
        const shown = answeredAll(world, first);
        const confirm = tick(later(shown, 2 * SECOND_MS));
        const before = tick(later(next(shown, confirm, 2 * SECOND_MS), 29 * MINUTE_MS));
        expect(thermostatWrites(before.effects)).toEqual([]);
      });
      it("publishes the Away hold after it ends", () => {
        const shown = answeredAll(world, first);
        const confirm = tick(later(shown, 2 * SECOND_MS));
        const after = tick(next(later(shown, 2 * SECOND_MS), confirm, 30 * MINUTE_MS));
        expect(publishes(valveEffects(after, V))).toEqual([HEAT_16]);
      });
    });

    describe("In summer with a room held off and the house away", () => {
      const base = pairOn("2026-05-31T23:00", "2026-06-01T00:00", {}, (w) => withAway(w));
      const left = msOf("2026-05-31T23:30");
      const world = withHouse(
        withIgor(base, "not_home", left),
        emptyHouse("home", msOf("2026-05-31T20:00"), left),
      );
      const result = tick(world);
      it("publishes the season hold's state", () => {
        expect(publishes(valveEffects(result, V))).toEqual([FROST_HEAT]);
      });
      it("reports house mode away for the room with holdsValves false", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.house).toMatchObject({
          state: "held",
          mode: "away",
          holdsValves: false,
        });
      });
    });

    describe("With a window opening in away that then closes", () => {
      it("publishes the window's state while it holds", () => {
        const base = withWindow(awayPair("2026-11-16T12:00"), { action: "off" });
        const world = withContact(base, contactAt(base, true, 31 * SECOND_MS));
        expect(publishes(valveEffects(tick(world), V))).toEqual([{ system_mode: "off" }]);
      });
      it("publishes the Away hold after it closes", () => {
        let base = withWindow(awayPair("2026-11-16T12:00"), { action: "off" });
        for (const id of [V, V2]) {
          base = confirmedAt(withValues(base, { system_mode: "off" }, id), OFF_WANTED, id);
        }
        const opened = withOpening(base, makeOpening({ startedAt: nowOf(base) - 10 * MINUTE_MS }));
        const world = withContact(opened, contactAt(opened, false, 61 * SECOND_MS));
        expect(publishes(valveEffects(tick(world), V))).toEqual([HEAT_16]);
      });
    });

    describe("After a restart, a house hold since Monday and an override from Sunday under ignore", () => {
      it("keeps the override exempt", () => {
        const override = makeThermostat({
          rule: "manual",
          endsAt: undefined,
          since: msOf("2026-11-15T20:00"),
        });
        const away = awayPair("2026-11-18T12:00", "ignore", msOf("2026-11-16T00:00"));
        const world = restarted(withThermostat(away, override));
        const [, effects] = drive(world, 8, 5 * SECOND_MS);
        expect(publishes(thermostatWrites(effects, V))).toContainEqual({
          system_mode: "heat",
          setpoint: 22,
        });
      });
    });

    describe("With a house hold of a room resolved no more (house live)", () => {
      it("prunes it", () => {
        const world = withHouseHold(pairWorld(), NOW_MS - HOUR_MS, "gone");
        expect(savedState(tick(world)).houseHolds.has("gone")).toBe(false);
      });
    });

    describe("With the state file unreadable", () => {
      it("holds no room", () => {
        const result = tick({ ...goingAway(), thermostats: undefined });
        expect(result.rooms.get(BUILDER_ROOM)?.house).toBeUndefined();
        expect(thermostatWrites(result.effects)).toEqual([]);
      });
    });
  });

  describe("tick — each room's mode in Vacation", () => {
    const SINCE = msOf("2026-12-15T14:00");

    describe("With a knob turned in vacation under ignore (TRVZB)", () => {
      const world = inVacation("2026-12-15T14:30", "2026-12-15T15:30", SINCE, "ignore");
      const turned = hear(world, { system_mode: "heat", setpoint: 22 });
      const first = tick(turned);
      it("keeps the room's thermostat", () => {
        expect(stateAfter(first).rooms.has(BUILDER_ROOM)).toBe(false);
      });
      it("publishes auto with the flat day's point after 10 s", () => {
        expect(thermostatWrites(first.effects)).toEqual([]);
        const after = tick(next(turned, first, THERMOSTAT_SETTLE_MS + SECOND_MS));
        expect(publishes(valveEffects(after, V))).toEqual([{ system_mode: "auto" }]);
        expect(statusOf(after).target).toBe(7);
      });
    });

    describe("With a TRV-ZBT knob turned to 21 in an open vacation whose other days hold 21", () => {
      it("judges it a person's change", () => {
        const world = inVacation(
          "2026-12-15T14:30",
          "2026-12-15T15:30",
          SINCE,
          "resume_heating",
          ZBT_READ,
        );
        const turned = deliver(
          world,
          groupThree({ system_mode: "auto", setpoint: 21 }),
          nowOf(world),
        );
        expect(stateAfter(tick(turned)).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 21,
        });
      });
    });

    describe("With a climate command in vacation under ignore", () => {
      const world = inVacation("2026-12-15T14:30", "2026-12-15T15:30", SINCE, "ignore");
      const effects = thermostatCommand(
        world,
        BUILDER_ROOM,
        { kind: "set_target", celsius: 22, end: undefined },
        { source: "climate", valveId: undefined },
      );
      const [save] = effects;
      if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
      it("saves the override", () => {
        expect(save.state.rooms.get(BUILDER_ROOM)).toMatchObject({ kind: "override", target: 22 });
      });
      it("keeps the valves in auto on the flat day", () => {
        const result = tick(later({ ...world, thermostats: save.state }, 30 * SECOND_MS));
        expect(thermostatWrites(result.effects)).toEqual([]);
        expect(statusOf(result).target).toBe(7);
      });
    });

    describe("With a climate command in vacation under ignore and the valve reporting the flat day in auto", () => {
      const base = inVacation("2026-12-15T14:30", "2026-12-15T15:30", SINCE, "ignore", ZBT_READ);
      const [save] = thermostatCommand(
        base,
        BUILDER_ROOM,
        { kind: "set_target", celsius: 22, end: undefined },
        { source: "climate", valveId: undefined },
      );
      if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
      const override = save.state.rooms.get(BUILDER_ROOM);
      // Six ticks 30 s apart; before each the valve reports its days in auto at the flat day's 7.
      let world: World = { ...base, thermostats: save.state };
      const results: TickResult[] = [];
      for (let i = 0; i < 6; i++) {
        world = later(world, 30 * SECOND_MS);
        world = deliver(
          world,
          groupThree({ ...daysShownBy(world), system_mode: "auto", setpoint: 7 }),
          nowOf(world) - SECOND_MS,
        );
        const result = tick(world);
        results.push(result);
        world = next(world, result, 0);
        for (const effect of valveEffects(result)) {
          if (effect.kind === "publish" || effect.kind === "refresh") world = answer(world, effect);
        }
      }
      it("adopts no person's change from the valve in auto on the flat day", () => {
        for (const result of results) {
          expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(override);
        }
      });
      it("publishes nothing to the valve's mode or setpoint", () => {
        expect(thermostatWrites(results.flatMap((r) => r.effects))).toEqual([]);
      });
    });

    describe("With a TRV-ZBT in an open vacation from 22:59 to 00:05", () => {
      it("publishes no thermostat write while the next slot is flattened and the last restored", () => {
        let world = inVacation(
          "2026-12-15T22:00",
          "2026-12-15T22:59",
          SINCE,
          "resume_heating",
          ZBT_READ,
        );
        // A slow valve: after each day write it leaves the next two day asks unanswered.
        const effects: Effect[] = [];
        let unanswered = 0;
        while (nowOf(world) <= msOf("2026-12-16T00:05")) {
          const result = tick(world);
          effects.push(...result.effects);
          world = next(world, result, 0);
          for (const effect of valveEffects(result)) {
            if (effect.kind === "publish" && Object.keys(daysOf(effect)).length > 0) unanswered = 2;
            if (effect.kind === "refresh" && effect.days && unanswered > 0) unanswered -= 1;
            else if (effect.kind === "publish" || effect.kind === "refresh") {
              world = answer(world, effect);
            }
          }
          world = later(world, 30 * SECOND_MS);
        }
        expect(dayWrites(effects).map((e) => Object.keys(daysOf(e)))).toEqual([
          ["day_wed"],
          ["day_tue"],
        ]);
        expect(thermostatWrites(effects)).toEqual([]);
      });
    });

    describe("With away becoming vacation, the room following both", () => {
      const world = awayToVacation();
      const [first, second, third] = threeTicks(world);
      it("publishes today's flat day while the valve stays in heat (at the Vacation °C)", () => {
        expect(dayWrites(first.effects).map(daysOf)).toEqual([
          { day_tue: points("00:00/18 07:00/21 11:00/7") },
        ]);
        expect(publishes(thermostatWrites([...first.effects, ...second.effects]))).toEqual([
          FROST_HEAT,
        ]);
      });
      it("publishes auto only after the flat day is confirmed", () => {
        expect(publishes(thermostatWrites(third.effects))).toEqual([{ system_mode: "auto" }]);
      });
      it("keeps the house hold's since, with mode vacation", () => {
        expect(stateAfter(first).houseHolds.get(BUILDER_ROOM)?.since).toBe(
          msOf("2026-12-14T11:00"),
        );
        expect(first.rooms.get(BUILDER_ROOM)?.house).toMatchObject({
          mode: "vacation",
          since: msOf("2026-12-14T11:00"),
        });
      });
    });

    describe("With a vacation forced from home", () => {
      it("publishes heat at the Vacation °C until today's flat day is confirmed, then auto", () => {
        const base = vacationWorld("2026-12-15T10:00", "2026-12-15T11:00", makeHouseState());
        const world = withHouse(
          base,
          makeHouseState({
            forced: { mode: "vacation", at: nowOf(base), rule: "cleared", occupied: true },
          }),
        );
        const [first, second, third] = threeTicks(world);
        expect(dayWrites(first.effects)).toHaveLength(1);
        expect(publishes(thermostatWrites([...first.effects, ...second.effects]))).toEqual([
          FROST_HEAT,
        ]);
        expect(publishes(thermostatWrites(third.effects))).toEqual([{ system_mode: "auto" }]);
      });
    });

    describe("With an exempt override running when away becomes vacation", () => {
      it("publishes the override, not heat at the Vacation °C", () => {
        const base = awayToVacation();
        const world = withThermostat(
          base,
          makeThermostat({
            since: nowOf(base) - MINUTE_MS,
            endsAt: nowOf(base) + HOUR_MS,
            origin: { source: "climate", valveId: undefined },
          }),
        );
        const [first, second, third] = threeTicks(world);
        const effects = [...first.effects, ...second.effects, ...third.effects];
        expect(publishes(thermostatWrites(effects))).toEqual([
          { system_mode: "heat", setpoint: 22 },
        ]);
      });
    });

    describe("With an arrival at 23:30 in an open vacation", () => {
      const house = makeHouseState({
        mode: "vacation",
        since: msOf("2026-12-15T15:12:30"),
        reason: "forced",
        forced: {
          mode: "vacation",
          at: msOf("2026-12-15T15:12:30"),
          rule: "change",
          occupied: false,
        },
      });
      const flattened = vacationWorld("2026-12-15T23:00", "2026-12-15T23:30", house);
      const world = withIgor(withAway(flattened), "home", msOf("2026-12-15T23:30"));
      const first = tick(world);
      it("drops the house hold", () => {
        expect(flattened.thermostats?.houseHolds.has(BUILDER_ROOM)).toBe(true);
        expect(savedState(first).houseHolds.has(BUILDER_ROOM)).toBe(false);
      });
      it("adopts nothing from the echo of the restored days", () => {
        const [write] = dayWrites(first.effects);
        if (write?.kind !== "publish") throw new Error("expected the restoring day write");
        const echoed = hear(
          next(world, first, 0),
          { ...write.values, system_mode: "auto", setpoint: 18 },
          nowOf(world) + SECOND_MS,
        );
        const result = tick(later(echoed, 29 * SECOND_MS));
        expect(stateAfter(result).rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With a planned range across a restart and the link down at its start", () => {
      // Heatmaster was down from 14:00 and starts at 15:00 with Home Assistant still down; the
      // valve took the flat point at 14:00 by itself (M25). Its first answer after the start does
      // not read its days back (an answer in the ask's own second, M14), a later one does.
      it("publishes nothing before the valve's days are read back, nor after", () => {
        const base = vacationWorld("2026-12-18T12:00", "2026-12-18T13:59:50", D2_HOUSE, ZBT_READ);
        const days = daysShownBy(base);
        const startMs = msOf("2026-12-18T15:00");
        let world = frozen(
          restarted({ ...withState(base, newState(startMs)), now: wall("2026-12-18T15:00") }),
        );
        const shown: SettingValues = {
          ...without(stateOf(base).values, DAY_KEY_LIST),
          system_mode: "auto",
          setpoint: 7,
        };
        const effects: Effect[] = [];
        let asks = 0;
        while (nowOf(world) <= msOf("2026-12-18T15:10")) {
          const result = tick(world);
          effects.push(...result.effects);
          world = next(world, result, 0);
          for (const effect of valveEffects(result)) {
            // Every message carries Zigbee2MQTT's cache, its days included. The first answer to
            // the day ask comes in the ask's own second.
            if (effect.kind === "refresh") {
              asks += 1;
              const atMs = nowOf(world) + (asks === 1 ? 0 : SECOND_MS);
              world = deliver(world, groupThree({ ...days, ...shown }), atMs);
            } else if (effect.kind === "publish") {
              const echo = { ...days, ...shown, ...effect.values };
              world = deliver(world, groupThree(echo), nowOf(world) + SECOND_MS);
            }
          }
          world = later(world, 30 * SECOND_MS);
        }
        expect(asks).toBeGreaterThan(0);
        expect(stateOf(world).values.day_fri).toEqual(days.day_fri);
        expect(dayWrites(effects)).toEqual([]);
        expect(thermostatWrites(effects)).toEqual([]);
      });
    });

    describe("With a vacation forced mid-day on a TRV-ZBT whose day ask stays unanswered", () => {
      /**
       * Ticks every 30 s until `untilMs`. Without `answers` the valve is silent: only Zigbee2MQTT's
       * echo of each publish comes a second later, with the old `last_seen`, and a day ask is not
       * answered. With `answers` the valve answers each publish and refresh. Returns the last world
       * and the thermostat writes.
       */
      const run = (from: World, untilMs: number, answers: boolean): [World, Effect[]] => {
        let world = from;
        const writes: Effect[] = [];
        while (nowOf(world) <= untilMs) {
          const result = tick(world);
          writes.push(...thermostatWrites(result.effects));
          world = next(world, result, 0);
          for (const effect of valveEffects(result)) {
            if (answers && (effect.kind === "publish" || effect.kind === "refresh")) {
              world = answer(world, effect);
            } else if (effect.kind === "publish") {
              world = deliver(world, groupThree(effect.values), nowOf(world) + SECOND_MS, false);
            }
          }
          world = later(world, 30 * SECOND_MS);
        }
        return [world, writes];
      };
      const base = vacationWorld(
        "2026-12-15T10:00",
        "2026-12-15T11:00",
        makeHouseState(),
        ZBT_READ,
      );
      const world = withHouse(
        base,
        makeHouseState({
          forced: { mode: "vacation", at: nowOf(base), rule: "cleared", occupied: true },
        }),
      );
      const [silent, held] = run(world, msOf("2026-12-15T11:10"), false);
      // The asks back off (2 min, 10 min, then an hour): the next comes before 12:30.
      const [, after] = run(silent, msOf("2026-12-15T12:30"), true);
      it("holds heat at the Vacation °C while the flat today's write waits for its answer", () => {
        expect(publishes(held).map((values) => values.system_mode)).toEqual(["heat"]);
      });
      it("publishes auto once the ask is answered", () => {
        expect(publishes(after).map((values) => values.system_mode)).toEqual(["auto"]);
      });
    });

    describe("With an active planned range and only its until changed at 16:00", () => {
      it("writes no today's slot", () => {
        const world = vacationWorld("2026-12-18T15:00", "2026-12-18T16:00", D2_HOUSE);
        const [save] = vacationCommand(world, {
          from: D2_RANGE.from,
          until: msOf("2026-12-28T18:00"),
        });
        if (save?.kind !== "saveThermostats") throw new Error("expected a saveThermostats");
        const edited = { ...world, thermostats: save.state };
        const [, effects] = timed(edited, msOf("2026-12-18T16:05"), 30 * SECOND_MS);
        const today = dayWrites(effects.map(({ effect }) => effect)).filter(
          (effect) => "day_fri" in daysOf(effect),
        );
        expect(today).toEqual([]);
      });
    });

    describe("With a planned range and a restart inside it", () => {
      it("publishes nothing at start when the slots were written ahead", () => {
        const base = vacationWorld("2026-12-18T12:00", "2026-12-18T13:59:50", D2_HOUSE, ZBT_READ);
        // At 14:00 the valve took the flat point by itself (M25) and reported it; Heatmaster was
        // down from 14:00 and starts at 15:00.
        const reported = deliver(
          base,
          groupThree({ ...daysShownBy(base), system_mode: "auto", setpoint: 7 }),
          msOf("2026-12-18T14:00:05"),
        );
        const world = restarted({ ...reported, now: wall("2026-12-18T15:00") });
        const [, effects] = answered(world, msOf("2026-12-18T15:02"));
        expect(tick(world).house?.mode).toBe("vacation");
        expect(dayWrites(effects)).toEqual([]);
        expect(thermostatWrites(effects)).toEqual([]);
      });
    });
  });

  describe("preview — the Away hold", () => {
    describe("With a room in away", () => {
      it("plans heat at the Away °C for its valves", () => {
        // The valve still shows the schedule's auto.
        const world = withValues(awayPair("2026-11-16T12:00"), BUILDER_THERMOSTAT);
        const planned = preview(world)
          .filter((w) => w.valveId === V)
          .map((w) => w.values);
        expect(planned).toContainEqual(HEAT_16);
      });
    });

    describe("With the house going away by presence at this tick", () => {
      it("plans what the tick publishes", () => {
        const world = goingAway();
        const planned = preview(world)
          .filter((w) => w.valveId === V)
          .map((w) => w.values);
        expect(planned).toEqual(publishes(valveEffects(tick(world), V)));
      });
    });
  });

  // The child lock (plan 3e, Task 4) -----------------------------------------------------------

  /** The room's own child-lock policy set. */
  function withPolicy(world: World, policy: ChildLockPolicy, roomId = BUILDER_ROOM): World {
    return withRooms(world, (rooms) =>
      rooms.map((room) =>
        room.id === roomId ? { ...room, childLock: policy, childLockSource: "room" } : room,
      ),
    );
  }

  /** The valve's ledger record with a `child_lock` original. */
  function withLockOriginal(world: World, value: LockState, valveId = V): World {
    const ledger = world.ledger ?? EMPTY_LEDGER;
    const record = ledger.records.get(valveId);
    if (record === undefined) throw new Error(`no record for ${valveId}`);
    const records = new Map(ledger.records);
    records.set(valveId, { ...record, originals: { ...record.originals, child_lock: value } });
    return { ...world, ledger: { ...ledger, records } };
  }

  /**
   * The settled TRVZB in the builder room on `policy`, showing `shown` (undefined: it has not shown
   * its lock), with `original` in its record.
   */
  function lockWorld(
    policy: ChildLockPolicy,
    shown: LockState | undefined,
    original?: LockState,
  ): World {
    const base = withPolicy(equalWorld(), policy);
    const showing = shown === undefined ? base : withValues(base, { child_lock: shown });
    return original === undefined ? showing : withLockOriginal(showing, original);
  }

  /** The ledger the tick saved, undefined when it saved none. */
  function savedLedger(result: TickResult): Ledger | undefined {
    const save = result.effects.findLast((e) => e.kind === "saveLedger");
    return save?.kind === "saveLedger" ? save.ledger : undefined;
  }

  /** The `child_lock` original of the valve in the ledger the tick saved, which must be there. */
  function savedLock(result: TickResult, valveId = V): unknown {
    const record = savedLedger(result)?.records.get(valveId);
    if (record === undefined) throw new Error(`no saved record for ${valveId}`);
    return record.originals.child_lock;
  }

  /** The tick saved a record of the valve without a `child_lock` original. */
  function savedWithoutLock(result: TickResult, valveId = V): boolean {
    const record = savedLedger(result)?.records.get(valveId);
    return record !== undefined && !Object.hasOwn(record.originals, "child_lock");
  }

  /** `next` with the ledger the tick saved. */
  function nextSaved(world: World, result: TickResult, ms: number): World {
    return { ...next(world, result, ms), ledger: savedLedger(result) ?? world.ledger };
  }

  /** The `child_lock` values published, to one valve or to any. */
  function lockWrites(effects: readonly Effect[], valveId?: string): readonly unknown[] {
    return effects.flatMap((e) =>
      e.kind === "publish" &&
      (valveId === undefined || e.valveId === valveId) &&
      e.values.child_lock !== undefined
        ? [e.values.child_lock]
        : [],
    );
  }

  /** The world with no message from the valve since the start; its cached values are kept. */
  function unobserved(world: World): World {
    return withState(world, { ...stateOf(world), messageAt: undefined });
  }

  /**
   * The pair of `goingAway` in a room on `when_away` whose schedule ignores Away, so only the lock
   * follows the house; both valves show `shown`.
   */
  function lockGoingAway(shown: LockState): World {
    const world = withPolicy(goingAway({ away: { kind: "ignore" } }), "when_away");
    const locked = withValues(world, { child_lock: shown }, V);
    // The TRV-ZBT shows the week's value now, so it has no thermostat write of its own.
    return withValues(locked, { child_lock: shown, setpoint: 20 }, V2);
  }

  /** The presence settings changed by `patch`. */
  function withPresenceSettings(
    world: World,
    patch: Partial<HouseModeSettings["presence"]>,
  ): World {
    const stored = storedOf(world);
    const { settings } = stored.config;
    const presence = { ...settings.houseModes.presence, ...patch };
    const houseModes = { ...settings.houseModes, presence };
    const config = { ...stored.config, settings: { ...settings, houseModes } };
    return { ...world, stored: { ...stored, config } };
  }

  /**
   * The pair of `goingAway` on `when_away` in a house empty since 11:30, locked in `house`'s mode
   * and with originals unlocked. Its schedule ignores Away and Vacation, so only the lock follows
   * the house.
   */
  function lockedIn(house: Partial<HouseState>): World {
    const ignore = { kind: "ignore" } as const;
    let world = withPolicy(goingAway({ away: ignore, vacation: ignore }), "when_away");
    world = withValues(world, { child_lock: "locked" }, V);
    world = withValues(world, { child_lock: "locked", setpoint: 20 }, V2);
    for (const id of [V, V2]) world = withLockOriginal(world, "unlocked", id);
    const saved = makeHouseState({
      since: msOf("2026-11-16T08:00"),
      emptySince: msOf("2026-11-16T11:30"),
      presence: makePresenceMemo(),
      ...house,
    });
    // The pair settled without a Home Assistant link; since then Igor's tracker has reported.
    const memory = { ...world.memory, unseenSince: undefined };
    return withHouse({ ...world, memory }, saved);
  }

  /** `lockedIn` a planned Vacation that runs. */
  function lockedInVacation(): World {
    const planned = { from: msOf("2026-11-16T08:00"), until: msOf("2026-11-20T18:00") };
    return lockedIn({ mode: "vacation", reason: "planned", planned });
  }

  /** `lockedIn` a mode set by hand at 08:00 until it is cleared. */
  function lockedByHand(mode: HouseMode): World {
    const at = msOf("2026-11-16T08:00");
    return lockedIn({
      mode,
      reason: "forced",
      forced: { mode, at, rule: "cleared", occupied: true },
    });
  }

  /** The Home Assistant link lost now; what it last read of the entities is kept. */
  function linkLost(world: World): World {
    const { readings } = world.presence ?? makePresenceInput();
    const presence = makePresenceInput({ up: false, lostAt: nowOf(world), readings });
    return { ...world, presence };
  }

  /** Igor's tracker silent, last heard at home, with silent trackers counted as home. */
  function trackersSilent(world: World): World {
    const silent = makeTrackerReading("unavailable", undefined, { lastState: "home" });
    const readings = new Map([[IGOR, silent]]);
    return {
      ...withPresenceSettings(world, { unreporting: "home" }),
      presence: makePresenceInput({ readings }),
    };
  }

  /**
   * Ticks every minute from now until `minutes` from now, each write answered. The world must stay
   * in its mode, as a house that comes Home unlocks in any case. Returns the world a minute after
   * the last tick and each lock write with its minute.
   */
  function locksOver(
    world: World,
    minutes: number,
  ): readonly [World, readonly (readonly [minute: number, valveId: string, lock: unknown])[]] {
    const mode = world.thermostats?.house.mode;
    let current = world;
    const writes: (readonly [number, string, unknown])[] = [];
    for (let minute = 0; minute <= minutes; minute++) {
      const [after, effects] = drive(current, 1, MINUTE_MS);
      if (after.thermostats?.house.mode !== mode) throw new Error("the house changed its mode");
      for (const id of [V, V2]) {
        for (const lock of lockWrites(effects, id)) writes.push([minute, id, lock]);
      }
      current = after;
    }
    return [current, writes];
  }

  /** Both valves unlocked at the tenth minute, and nothing before or after it. */
  const UNLOCKED_AT_10 = [
    [10, V, "unlocked"],
    [10, V2, "unlocked"],
  ];

  /** The pair of `lockGoingAway`, locked while the house was away, with Igor just home again. */
  function lockComingHome(): World {
    let world = lockGoingAway("locked");
    for (const id of [V, V2]) world = withLockOriginal(world, "unlocked", id);
    const left = nowOf(world) - 90 * MINUTE_MS;
    const away = emptyHouse("away", nowOf(world) - HOUR_MS, left);
    return withIgor(withHouse(world, away), "home", nowOf(world));
  }

  /** The valve moved from the builder room into the new room `kitchen` on `policy`. */
  function movedTo(world: World, policy: ChildLockPolicy): World {
    const membership = storedOf(world).membership;
    const moved = withRooms(world, (rooms) =>
      rooms.flatMap((room): readonly Room[] => [
        { ...room, valves: [] },
        {
          ...room,
          id: "kitchen",
          name: "Kitchen",
          valves: room.valves,
          childLock: policy,
          childLockSource: "room",
        },
      ]),
    );
    return { ...moved, stored: { ...storedOf(moved), membership } };
  }

  /** The valves the tick's saved config releases; the config must have been saved. */
  function savedReleasing(result: TickResult): readonly string[] {
    const save = result.effects.find((e) => e.kind === "saveConfig");
    if (save?.kind !== "saveConfig") throw new Error("expected saveConfig");
    return [...save.stored.releasing.keys()];
  }

  /** Ticks every minute for `minutes`, the valve heard each time showing what it showed. */
  function unheeded(world: World, minutes: number): readonly [World, TickResult] {
    let current = world;
    let result = tick(current);
    for (let i = 0; i < minutes; i++) {
      current = hear(nextSaved(current, result, MINUTE_MS));
      result = tick(current);
    }
    return [current, result];
  }

  /** The world with the builder room's `houseModes` set. */
  function withHouseModes(world: World, houseModes: "follow" | "ignore"): World {
    return withRooms(world, (rooms) =>
      rooms.map((room) => (room.id === BUILDER_ROOM ? { ...room, houseModes } : room)),
    );
  }

  describe("tick (Away)", () => {
    describe("With the house Away and a room with house_modes ignore whose schedule says target 15", () => {
      const world = withHouseModes(
        goingAway({ away: { kind: "target", target: { kind: "celsius", celsius: 15 } } }),
        "ignore",
      );
      const result = tick(world);
      it("keeps the room on its week", () => {
        expect(result.house?.mode).toBe("away");
        expect(publishes(valveEffects(result, V))).toEqual([]);
        expect(statusOf(result).target).not.toBe(15);
      });
      it("raises no house hold for the room", () => {
        expect(savedState(result).houseHolds.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With the same room on follow", () => {
      const world = goingAway({
        away: { kind: "target", target: { kind: "celsius", celsius: 15 } },
      });
      const result = tick(world);
      it("holds the room at 15", () => {
        expect(publishes(valveEffects(result, V))).toEqual([{ system_mode: "heat", setpoint: 15 }]);
        expect(savedState(result).houseHolds.has(BUILDER_ROOM)).toBe(true);
      });
    });
  });

  describe("tick (Vacation)", () => {
    describe("With the house in Vacation and a room with house_modes ignore", () => {
      const SINCE = msOf("2026-12-15T14:00");
      const world = withHouseModes(
        inVacation("2026-12-15T14:30", "2026-12-15T15:30", SINCE),
        "ignore",
      );
      const result = tick(world);
      it("keeps the room on its week, not the vacation week", () => {
        expect(statusOf(result).target).toBe(21);
      });
    });
  });

  describe("tick — child lock", () => {
    describe("With every level unset, both models, valves showing locked", () => {
      const world = withValues(
        withValues(pairWorld(), { child_lock: "locked" }, V),
        { child_lock: "locked" },
        V2,
      );
      const [, effects] = drive(world, 10, 3 * MINUTE_MS);
      it("publishes no child_lock on any tick", () => {
        expect(lockWrites(effects)).toEqual([]);
      });
      it("saves no ledger for the lock", () => {
        expect(kindsOf(effects)).not.toContain("saveLedger");
      });
    });

    describe("With always and a valve showing locked", () => {
      const result = tick(lockWorld("always", "locked"));
      it("saves the ledger with originals.child_lock locked, in the first tick", () => {
        expect(savedLock(result)).toBe("locked");
      });
      it("publishes no child_lock", () => {
        expect(lockWrites(result.effects)).toEqual([]);
      });
    });

    describe("With always and a valve showing locked, then showing unlocked", () => {
      const world = lockWorld("always", "locked");
      const unlocked = hear(nextSaved(world, tick(world), MINUTE_MS), { child_lock: "unlocked" });
      const result = tick(unlocked);
      it("publishes child_lock locked", () => {
        expect(lockWrites(result.effects)).toEqual(["locked"]);
      });
      it("keeps originals.child_lock locked", () => {
        const after = nextSaved(unlocked, result, 0);
        expect(after.ledger?.records.get(V)?.originals.child_lock).toBe("locked");
      });
    });

    describe("With always, a valve showing unlocked, then the lock write's echo showing locked", () => {
      const world = lockWorld("always", "unlocked");
      const first = tick(world);
      const echoed = hear(nextSaved(world, first, SECOND_MS), { child_lock: "locked" });
      const result = tick(echoed);
      it("starts no adoption", () => {
        expect(saveIndex(result)).toBe(-1);
        expect(expectationAfter(result)).toEqual(world.thermostats?.valves.get(V));
      });
      it("leaves the room's thermostat as it was", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual(SCHEDULE);
      });
    });

    // M28: the first message after a lock write is heard and still carries the old value; the new
    // value follows 1–2 ms later under the same last_seen.
    describe("With always and a lock write whose first message still shows unlocked", () => {
      const world = lockWorld("always", "unlocked");
      const first = tick(world);
      const stale = hear(nextSaved(world, first, SECOND_MS), { child_lock: "unlocked" });
      const between = tick(stale);
      const followed = withValues(next(stale, between, 2), { child_lock: "locked" });
      // Ten ticks over 18 minutes: long enough for the three writes of a lock that does not hold.
      const [driven, driveEffects] = drive(followed, 9, 2 * MINUTE_MS);
      const last = tick(driven);
      const effects = [...driveEffects, ...last.effects];
      it("publishes child_lock once", () => {
        const all = [...first.effects, ...between.effects, ...effects];
        expect(lockWrites(all)).toEqual(["locked"]);
      });
      it("raises no setting_not_holding", () => {
        expect(problemsOf(last, "setting_not_holding")).toEqual([]);
      });
      it("keeps originals.child_lock unlocked", () => {
        expect(stale.ledger?.records.get(V)?.originals.child_lock).toBe("unlocked");
        expect(kindsOf([...between.effects, ...effects])).not.toContain("saveLedger");
      });
    });

    describe("With always and a valve that has not shown child_lock", () => {
      const result = tick(lockWorld("always", undefined));
      it("publishes no child_lock", () => {
        expect(lockWrites(result.effects)).toEqual([]);
      });
      it("saves no capture", () => {
        expect(savedLedger(result)).toBeUndefined();
      });
    });

    describe("With always and a valve that has not shown child_lock, then showing unlocked", () => {
      const world = lockWorld("always", undefined);
      const shown = hear(nextSaved(world, tick(world), MINUTE_MS), { child_lock: "unlocked" });
      const result = tick(shown);
      it("saves originals.child_lock unlocked", () => {
        expect(savedLock(result)).toBe("unlocked");
      });
      it("publishes child_lock locked", () => {
        expect(lockWrites(result.effects)).toEqual(["locked"]);
      });
    });

    describe("With always, no original, the valve not observed", () => {
      it("saves no capture", () => {
        expect(savedLedger(tick(unobserved(lockWorld("always", "unlocked"))))).toBeUndefined();
      });
    });

    describe("With when_away, the house turning away", () => {
      it("publishes child_lock locked to every valve of the room", () => {
        const result = tick(lockGoingAway("unlocked"));
        expect(lockWrites(result.effects, V)).toEqual(["locked"]);
        expect(lockWrites(result.effects, V2)).toEqual(["locked"]);
      });
    });

    describe("With when_away, the house coming home", () => {
      it("publishes child_lock unlocked", () => {
        const result = tick(lockComingHome());
        expect(result.house?.mode).toBe("home");
        expect(lockWrites(result.effects, V)).toEqual(["unlocked"]);
        expect(lockWrites(result.effects, V2)).toEqual(["unlocked"]);
      });
    });

    describe("With when_away and an empty shared bucket, the house coming home", () => {
      it("publishes child_lock unlocked", () => {
        const world = lockComingHome();
        const empty = updateVm(world, (vm) => ({ ...vm, tokens: 0, tokensAt: nowOf(world) }));
        expect(lockWrites(tick(empty).effects, V)).toEqual(["unlocked"]);
      });
    });

    describe("With when_away, writes held and the house turning away", () => {
      const open = lockGoingAway("unlocked");
      const result = tick(held(open));
      it("publishes nothing", () => {
        expect(publishes(result.effects)).toEqual([]);
      });
      it("saves the capture", () => {
        expect(savedLock(result, V)).toBe("unlocked");
        expect(savedLock(result, V2)).toBe("unlocked");
      });
      it("publishes child_lock locked in the first tick after the hold ends", () => {
        const after = tick(nextSaved(open, result, MINUTE_MS));
        expect(lockWrites(after.effects, V)).toEqual(["locked"]);
        expect(lockWrites(after.effects, V2)).toEqual(["locked"]);
      });
    });

    describe("With a room switched from always to off, with originals.child_lock unlocked, the valve locked", () => {
      const result = tick(lockWorld("off", "locked", "unlocked"));
      it("publishes no child_lock", () => {
        expect(lockWrites(result.effects)).toEqual([]);
      });
      it("saves the ledger without child_lock", () => {
        expect(savedWithoutLock(result)).toBe(true);
      });
    });

    describe("With a room switched from always to off while the valve is not observed", () => {
      it("saves the ledger without child_lock", () => {
        const result = tick(unobserved(lockWorld("off", "locked", "unlocked")));
        expect(savedWithoutLock(result)).toBe(true);
      });
    });

    describe("With a room on off, an original in the ledger, and the valve not yet listed by the transport", () => {
      it("saves the ledger without child_lock", () => {
        const world = lockWorld("off", "locked", "unlocked");
        const devices = new Map(world.devices);
        devices.delete(V);
        expect(savedWithoutLock(tick({ ...world, devices }))).toBe(true);
      });
    });

    describe("With a room on always, then off, then always again, the valve showing unlocked by then", () => {
      const always = lockWorld("always", "locked");
      const off = withPolicy(nextSaved(always, tick(always), MINUTE_MS), "off");
      const atOff = tick(off);
      const again = withPolicy(nextSaved(off, atOff, MINUTE_MS), "always");
      it("saves the ledger without child_lock at off", () => {
        expect(savedWithoutLock(atOff)).toBe(true);
      });
      it("saves originals.child_lock unlocked at the second always", () => {
        expect(savedLock(tick(hear(again, { child_lock: "unlocked" })))).toBe("unlocked");
      });
    });

    describe("With a valve moved from an always room into an off room, with originals.child_lock unlocked", () => {
      const result = tick(movedTo(lockWorld("always", "locked", "unlocked"), "off"));
      it("starts no release", () => {
        expect(savedReleasing(result)).toEqual([]);
      });
      it("publishes no child_lock", () => {
        expect(lockWrites(result.effects)).toEqual([]);
      });
      it("saves the ledger without child_lock", () => {
        expect(savedWithoutLock(result)).toBe(true);
      });
    });

    describe("With a valve moved from an always room into a when_away room, with originals.child_lock unlocked", () => {
      const world = movedTo(lockWorld("always", "locked", "unlocked"), "when_away");
      const result = tick(world);
      it("starts no release", () => {
        expect(savedReleasing(result)).toEqual([]);
      });
      it("keeps originals.child_lock unlocked", () => {
        const after = nextSaved(world, result, 0);
        expect(after.ledger?.records.get(V)?.originals.child_lock).toBe("unlocked");
      });
    });

    describe("With a releasing valve whose record holds child_lock unlocked, the valve locked", () => {
      const world = released(lockWorld("always", "locked", "unlocked"));
      const first = tick(world);
      /** The release `RELEASE_HOLD_MS` later, the valve heard showing `shown` a minute in. */
      const afterHold = (shown: LockState): TickResult => {
        const heard = hear(next(world, first, MINUTE_MS), { child_lock: shown });
        const second = tick(heard);
        const spoke = hear(next(heard, second, RELEASE_HOLD_MS));
        return tick(spoke);
      };
      it("publishes child_lock unlocked", () => {
        expect(lockWrites(first.effects)).toEqual(["unlocked"]);
      });
      it("does not finish while the valve shows locked", () => {
        expect(saves(afterHold("locked"))).toEqual([]);
      });
      it("finishes after the hold once it shows unlocked", () => {
        const result = afterHold("unlocked");
        expect(savedLedger(result)?.records.has(V)).toBe(false);
        expect(savedReleasing(result)).toEqual([]);
      });
      it("keeps no child_lock desired key in the valve's memory once finished", () => {
        expect(vmOf(afterHold("unlocked")).groups.child_lock?.desiredKey).toBeUndefined();
      });
    });

    describe("With a releasing valve without a lock original", () => {
      it("finishes without regard to child_lock", () => {
        const world = released(lockWorld("off", "locked"));
        const heard = hear(next(world, tick(world), RELEASE_HOLD_MS), { child_lock: "unlocked" });
        expect(savedLedger(tick(heard))?.records.has(V)).toBe(false);
      });
    });

    describe("With a valve waiting to join under always", () => {
      const result = tick({
        ...withState(
          lockWorld("always", "unlocked"),
          makeState({ values: { child_lock: "unlocked" } }),
        ),
        ledger: EMPTY_LEDGER,
      });
      it("publishes no child_lock", () => {
        expect(result.pending.map((p) => p.valveId)).toEqual([V]);
        expect(lockWrites(result.effects)).toEqual([]);
      });
      it("saves no capture", () => {
        expect(savedLedger(result)).toBeUndefined();
      });
    });

    describe("With always, a written lock that never reads back", () => {
      it("raises setting_not_holding for child_lock", () => {
        const [, result] = unheeded(lockWorld("always", "unlocked"), 20);
        expect(problemsOf(result, "setting_not_holding").map((p) => p.data.setting)).toEqual([
          "child_lock",
        ]);
      });
    });

    describe("With always, a written lock that never reads back, then the room switched to off", () => {
      it("raises no setting_not_holding for child_lock after the switch", () => {
        const [world, result] = unheeded(lockWorld("always", "unlocked"), 20);
        const off = withPolicy(nextSaved(world, result, MINUTE_MS), "off");
        expect(problemsOf(tick(off), "setting_not_holding")).toEqual([]);
      });
    });

    describe("With when_away and a planned Vacation", () => {
      describe("When the Home Assistant link has been lost for 9 minutes", () => {
        it("writes no lock", () => {
          expect(locksOver(linkLost(lockedInVacation()), 9)[1]).toEqual([]);
        });
      });
      describe("When it has been lost for more than 10 minutes", () => {
        it("unlocks the valves", () => {
          expect(locksOver(linkLost(lockedInVacation()), 15)[1]).toEqual(UNLOCKED_AT_10);
        });
      });
      describe("When the link is back and nobody is home", () => {
        it("locks them again", () => {
          const [open] = locksOver(linkLost(lockedInVacation()), 15);
          const back = withIgor(open, "not_home", msOf("2026-11-16T11:30"));
          expect(locksOver(back, 5)[1]).toEqual([
            [0, V, "locked"],
            [0, V2, "locked"],
          ]);
        });
      });
    });

    describe("With no trackers set, in an Away set by hand", () => {
      it("stays locked", () => {
        const world = withPresenceSettings(lockedByHand("away"), { trackers: [] });
        expect(locksOver(linkLost(world), 15)[1]).toEqual([]);
      });
    });

    describe("With every tracker silent for more than 10 minutes and unreporting set to home", () => {
      it("unlocks", () => {
        expect(locksOver(trackersSilent(lockedInVacation()), 15)[1]).toEqual(UNLOCKED_AT_10);
      });
    });

    describe("With a keep-home entity that was on when the link was lost", () => {
      it("unlocks after 10 minutes", () => {
        const guests = "ha:input_boolean.guests";
        const base = withPresenceSettings(lockedByHand("vacation"), { keepHome: [guests] });
        const readings = new Map([
          [IGOR, makeTrackerReading("not_home")],
          [guests, makeTrackerReading("on")],
        ]);
        const world = { ...base, presence: makePresenceInput({ readings }) };
        expect(locksOver(linkLost(world), 15)[1]).toEqual(UNLOCKED_AT_10);
      });
    });

    describe("With trackers set and no Home Assistant link configured", () => {
      it("unlocks 10 minutes after the start, not at once", () => {
        const world = { ...lockedInVacation(), presence: undefined, memory: EMPTY_MEMORY };
        expect(locksOver(world, 15)[1]).toEqual(UNLOCKED_AT_10);
      });
    });
  });

  describe("preview — child lock", () => {
    describe("With nobody to be seen for more than 10 minutes", () => {
      it("plans the unlock that the tick writes", () => {
        const [ready] = locksOver(trackersSilent(lockedInVacation()), 9);
        const world = later(ready, MINUTE_MS);
        const planned = [V, V2].map((valveId) => ({
          valveId,
          values: { child_lock: "unlocked" },
          current: { child_lock: "locked" },
        }));
        expect(preview(world)).toEqual(planned);
        const { effects } = tick(world);
        for (const id of [V, V2]) expect(lockWrites(effects, id)).toEqual(["unlocked"]);
      });
    });
    describe("With always, no original, a valve showing unlocked", () => {
      it("lists a child_lock locked write for the valve", () => {
        expect(preview(lockWorld("always", "unlocked"))).toContainEqual({
          valveId: V,
          values: { child_lock: "locked" },
          current: { child_lock: "unlocked" },
        });
      });
    });
  });

  describe("status — child lock", () => {
    describe("With a valve showing unlocked in a room on when_away from schedule", () => {
      const base = withValues(equalWorld(), { child_lock: "unlocked" });
      const stored = storedOf(base);
      const schedules = stored.config.schedules.map((schedule): Schedule => ({
        ...schedule,
        childLock: "when_away",
      }));
      const result = tick({
        ...base,
        stored: { ...stored, config: { ...stored.config, schedules } },
      });
      it("gives the valve childLock unlocked", () => {
        expect(statusOf(result).childLock).toBe("unlocked");
      });
      it("gives the room childLock when_away", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.childLock).toBe("when_away");
      });
      it("gives the room childLockSource schedule", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.childLockSource).toBe("schedule");
      });
    });
  });

  // Heat networks in the tick (plan 4a, Task 5) --------------------------------------------------

  const HV1 = "z2m:0x00124b00000000a1";
  const HV2 = "z2m:0x00124b00000000a2";
  const HV3 = "z2m:0x00124b00000000a3";
  const BOILER_A = "switch.boiler_a";
  const PUMP_A = "input_boolean.pump_a";
  const BOILER_B = "switch.boiler_b";
  const NO_TIMING: HeatTimingPatch = {
    minRooms: undefined,
    onDelayMs: undefined,
    minOnMs: undefined,
    minOffMs: undefined,
    maxOnMs: undefined,
  };

  /**
   * A valve of a heat test: heard `heardAgoMs` before now (0 unless told; null: never heard, its
   * messages only replayed), showing `mode` (auto unless told), `local` and `running`, and in
   * `network` by its own valve entry when given.
   */
  type HeatValve = Readonly<{
    id: string;
    heardAgoMs?: number | null;
    local?: number;
    running?: boolean;
    mode?: ValveMode;
    network?: string;
  }>;

  /**
   * A room of a heat test: its one sensor reads `celsius`, seen `seenAgoMs` before now (no sensor
   * without `celsius`); `contact` lists the window contact.
   */
  type HeatRoom = Readonly<{
    id: string;
    valves: readonly HeatValve[];
    celsius?: number;
    seenAgoMs?: number;
    heatNetwork?: string;
    heatRequest?: HeatRequestMode;
    scheduleId?: string;
    contact?: boolean;
  }>;

  function heatSensorOf(roomId: string): string {
    return `ha:sensor.${roomId}`;
  }

  function heatRoomOf(spec: HeatRoom): Room {
    return {
      id: spec.id,
      name: spec.id,
      scheduleId: spec.scheduleId ?? BUILDER_SCHEDULE,
      valves: spec.valves.map((valve) => ({ valveId: valve.id })),
      sensors: spec.celsius === undefined ? [] : [{ ref: heatSensorOf(spec.id), weight: 1 }],
      presets: NO_PRESETS,
      overrideEnd: DEFAULT_SETTINGS.overrideEnd,
      overrideDurationMs: DEFAULT_SETTINGS.overrideDurationMs,
      contacts: spec.contact === true ? [{ ref: CONTACT, role: "window" }] : [],
      window: DEFAULT_WINDOW_SETTINGS,
      seasonOff: DEFAULT_SEASON_OFF,
      houseModeChange: DEFAULT_SETTINGS.houseModeChange,
      childLock: DEFAULT_SETTINGS.childLock,
      childLockSource: "house",
      heatNetwork: spec.heatNetwork,
      heatRequest: spec.heatRequest ?? "count",
      limits: undefined,
      overrideMaxMs: undefined,
      houseModes: "follow",
    };
  }

  /** A network with the house timings, no output and not armed unless told. */
  function heatNet(id: string, over: Partial<HeatNetwork> = {}): HeatNetwork {
    return { id, name: id.toUpperCase(), outputs: [], armed: false, timing: NO_TIMING, ...over };
  }

  /** `a` armed with the boiler and the inverted pump. */
  const ARMED_A = heatNet("a", {
    armed: true,
    outputs: [
      { entity: `ha:${BOILER_A}`, invert: false },
      { entity: `ha:${PUMP_A}`, invert: true },
    ],
  });

  /**
   * The rooms of a heat test, each valve a managed TRVZB showing `EQUAL`, at `BUILDER_NOW`: the
   * given networks (none: the implicit one) and house default, the season by its only start, the
   * schedules, the output entities' states, the saved output states, and the networks' memory.
   * Both links are up.
   */
  function heatWorld(options: {
    rooms: readonly HeatRoom[];
    networks?: readonly HeatNetwork[];
    houseNetwork?: string;
    season?: Season;
    schedules?: readonly Schedule[];
    outputs?: Readonly<Record<string, HeatOutputReading["state"]>>;
    saved?: Readonly<Record<string, HeatOutputState>>;
    networkMemory?: Readonly<Record<string, HeatNetworkMemory>>;
  }): World {
    const rooms = options.rooms.map(heatRoomOf);
    const base = makeConfig(
      options.schedules === undefined ? {} : { schedules: options.schedules },
    );
    const valves = new Map<string, ValveEntry>();
    for (const valve of options.rooms.flatMap((room) => room.valves)) {
      if (valve.network !== undefined) valves.set(valve.id, { heatNetwork: valve.network });
    }
    const seasons =
      options.season === undefined
        ? base.settings.seasons
        : { ...base.settings.seasons, starts: startsOf(`01-01 ${options.season}`) };
    const config: Config = {
      ...base,
      settings: { ...base.settings, heatNetwork: options.houseNetwork, seasons },
      heatNetworks: options.networks ?? [],
      valves,
    };
    let ledger = EMPTY_LEDGER;
    const devices = new Map<string, DeviceView>();
    for (const valve of options.rooms.flatMap((room) => room.valves)) {
      ledger = withRecord(ledger, {
        valveId: valve.id,
        profile: "sonoff_trvzb",
        adoptedAt: NOW_MS - 24 * HOUR_MS,
        originals: makeOriginals("trvzb"),
      });
      const heardAgoMs = valve.heardAgoMs === null ? undefined : (valve.heardAgoMs ?? 0);
      devices.set(valve.id, {
        name: valve.id,
        spec: TRVZB,
        usable: true,
        state: makeState({
          values: EQUAL,
          readings: {
            mode: valve.mode ?? "auto",
            localTemperature: valve.local,
            running: valve.running,
          },
          ...(heardAgoMs === undefined ? {} : { heardAgoMs }),
        }),
      });
    }
    const sensors = new Map<string, SensorReading>();
    for (const room of options.rooms) {
      if (room.celsius === undefined) continue;
      const id = heatSensorOf(room.id);
      sensors.set(id, {
        sensorId: id,
        value: room.celsius,
        seenAt: NOW_MS - (room.seenAgoMs ?? 0),
        pending: false,
      });
    }
    const heatOutputs = new Map<string, HeatOutputReading>(
      Object.entries(options.outputs ?? {}).map(([entityId, state]) => [
        entityId,
        { entityId, state },
      ]),
    );
    return makeWorld({
      config,
      rooms,
      ledger,
      devices,
      sensors,
      links: { z2m: true, ha: true },
      heatOutputs,
      thermostats: {
        ...BUILDER_THERMOSTATS,
        heatOutputs: new Map(Object.entries(options.saved ?? {})),
      },
      memory: {
        ...EMPTY_MEMORY,
        heat: {
          ...EMPTY_MEMORY.heat,
          networks: new Map(Object.entries(options.networkMemory ?? {})),
        },
      },
    });
  }

  /** The world with every sensor seen at its now. */
  function seenNow(world: World): World {
    const sensors = new Map(
      [...world.sensors].map(([id, value]) => [id, { ...value, seenAt: nowOf(world) }]),
    );
    return { ...world, sensors };
  }

  /** The world with the room's sensor reading `celsius`, seen now. */
  function withCelsius(world: World, roomId: string, celsius: number): World {
    const id = heatSensorOf(roomId);
    return withSensor(
      world,
      { sensorId: id, value: celsius, seenAt: nowOf(world), pending: false },
      id,
    );
  }

  /** The world's config changed by `update`. */
  function withConfig(world: World, update: (config: Config) => Config): World {
    const stored = storedOf(world);
    return { ...world, stored: { ...stored, config: update(stored.config) } };
  }

  function networkOf(result: TickResult, networkId: string): HeatNetworkStatus {
    const found = result.heat?.find((network) => network.networkId === networkId);
    if (found === undefined) throw new Error(`no network ${networkId}`);
    return found;
  }

  function requestOf(result: TickResult, roomId = BUILDER_ROOM): HeatRequest {
    const found = result.rooms.get(roomId)?.heatRequest;
    if (found === undefined) throw new Error(`no heat request for ${roomId}`);
    return found;
  }

  function heatCommands(result: TickResult): readonly Effect[] {
    return result.effects.filter((effect) => effect.kind === "setHeatOutput");
  }

  function savedHeat(result: TickResult): ReadonlyMap<string, HeatOutputState> {
    const save = result.effects.find((effect) => effect.kind === "saveThermostats");
    if (save?.kind !== "saveThermostats") throw new Error("no saveThermostats");
    return save.state.heatOutputs;
  }

  const ON_1H: HeatOutputState = { on: true, since: NOW_MS - HOUR_MS, pulse: false };
  const SETTLED_NETWORK: HeatNetworkMemory = { holdSince: undefined, wantSince: undefined };
  /** A network that has wanted heat for a minute, past its on-delay. */
  const WANTING: HeatNetworkMemory = { holdSince: undefined, wantSince: NOW_MS - MINUTE_MS };

  describe("tick — heat networks", () => {
    describe("With no network configured and a room 1 °C below its target", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }, { id: HV2 }], celsius: 19 }],
      });
      const first = tick(world);
      const second = tick(seenNow(next(world, first, 30 * SECOND_MS)));
      it("gives the room heatRequest calling below_target, counted, to house", () => {
        expect(requestOf(first)).toMatchObject({
          calling: true,
          reason: "below_target",
          counted: true,
          networks: new Map([["house", "below_target"]]),
        });
      });
      it("gives network house on after on_delay with reason demand", () => {
        expect(networkOf(first, "house")).toMatchObject({ on: false, reason: "on_delay" });
        expect(networkOf(second, "house")).toMatchObject({
          on: true,
          reason: "demand",
          implicit: true,
          name: "House",
        });
      });
      it("gives every valve heatNetwork house from house", () => {
        for (const valveId of [HV1, HV2]) {
          expect(statusOf(first, valveId)).toMatchObject({
            heatNetwork: "house",
            heatNetworkSource: "house",
          });
        }
      });
      it("emits no setHeatOutput — guard (passes before)", () => {
        expect(heatCommands(first)).toEqual([]);
        expect(heatCommands(second)).toEqual([]);
      });
      it("raises no heat_output problem", () => {
        const kinds = [...first.problems, ...second.problems].map((p) => p.kind);
        expect(kinds.filter((kind) => kind.startsWith("heat_output"))).toEqual([]);
      });
    });

    describe("With a network with an output, not armed, and demand on", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        networks: [heatNet("a", { outputs: [{ entity: `ha:${BOILER_A}`, invert: false }] })],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "off" },
        saved: { a: ON_1H },
        networkMemory: { a: WANTING },
      });
      const result = tick(world);
      it("emits no setHeatOutput", () => {
        expect(networkOf(result, "a").on).toBe(true);
        expect(heatCommands(result)).toEqual([]);
      });
      it("raises heat_output_not_armed for that network", () => {
        expect(problemsOf(result, "heat_output_not_armed")).toEqual([
          problemHeatOutputNotArmed("a"),
        ]);
      });
    });

    describe("With a network armed with two outputs (one inverted), both off, and demand turning on", () => {
      // Both outputs show the network off: the boiler off, the inverted pump on.
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        networks: [ARMED_A],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "off", [PUMP_A]: "on" },
        networkMemory: { a: WANTING },
      });
      const result = tick(world);
      it("saves state.json with that network on since now", () => {
        expect(savedHeat(result).get("a")).toEqual({ on: true, since: NOW_MS, pulse: false });
      });
      it("emits setHeatOutput on for the first and off for the inverted one, both with heat true, after saveThermostats", () => {
        expect(heatCommands(result)).toEqual([
          { kind: "setHeatOutput", networkId: "a", entity: BOILER_A, on: true, heat: true },
          { kind: "setHeatOutput", networkId: "a", entity: PUMP_A, on: false, heat: true },
        ]);
        const kinds = kindsOf(result.effects);
        expect(kinds.indexOf("setHeatOutput")).toBeGreaterThan(kinds.indexOf("saveThermostats"));
      });
    });

    describe("With armed and writes held", () => {
      const world = held(
        heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
          networks: [ARMED_A],
          houseNetwork: "a",
          outputs: { [BOILER_A]: "off", [PUMP_A]: "on" },
          networkMemory: { a: WANTING },
        }),
      );
      const result = tick(world);
      it("emits no setHeatOutput", () => {
        expect(heatCommands(result)).toEqual([]);
      });
      it("still saves the network on", () => {
        expect(savedHeat(result).get("a")).toEqual({ on: true, since: NOW_MS, pulse: false });
      });
    });

    describe("With armed and the Home Assistant link down", () => {
      it("emits no setHeatOutput", () => {
        const world = heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
          networks: [ARMED_A],
          houseNetwork: "a",
          outputs: { [BOILER_A]: "off", [PUMP_A]: "on" },
          networkMemory: { a: WANTING },
        });
        const result = tick({ ...world, links: { z2m: true, ha: false } });
        expect(networkOf(result, "a").on).toBe(true);
        expect(heatCommands(result)).toEqual([]);
      });
    });

    describe("With a network armed with two outputs (one inverted), both on, and demand ended", () => {
      // Both outputs show the network on: the boiler on, the inverted pump off.
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 21 }],
        networks: [ARMED_A],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "on", [PUMP_A]: "off" },
        saved: { a: ON_1H },
        networkMemory: { a: SETTLED_NETWORK },
      });
      const result = tick(world);
      it("emits setHeatOutput off for the first and on for the inverted one, both with heat false", () => {
        expect(networkOf(result, "a").on).toBe(false);
        expect(heatCommands(result)).toEqual([
          { kind: "setHeatOutput", networkId: "a", entity: BOILER_A, on: false, heat: false },
          { kind: "setHeatOutput", networkId: "a", entity: PUMP_A, on: true, heat: false },
        ]);
      });
    });

    describe("With the state file unreadable", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        networks: [ARMED_A],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "off", [PUMP_A]: "on" },
        networkMemory: { a: WANTING },
      });
      const result = tick({ ...world, thermostats: undefined });
      it("gives heat undefined", () => {
        expect(result.heat).toBeUndefined();
      });
      it("emits no setHeatOutput", () => {
        expect(heatCommands(result)).toEqual([]);
      });
      it("still gives each room its heatRequest", () => {
        expect(requestOf(result)).toMatchObject({ calling: true, reason: "below_target" });
      });
    });

    describe("With the config unreadable", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
      });
      const result = tick({ ...world, configState: "unreadable" });
      it("gives heat undefined", () => {
        expect(result.heat).toBeUndefined();
      });
      it("gives no room status — guard (passes before)", () => {
        expect(result.rooms.size).toBe(0);
      });
    });

    /** The schedule's Away and Vacation both held at `celsius`. */
    function absentAt(celsius: number): Schedule {
      const target = { kind: "target", target: { kind: "celsius", celsius } } as const;
      return {
        id: BUILDER_SCHEDULE,
        name: "Default",
        defaultWeek: weekOf([
          { time: Temporal.PlainTime.from("00:00"), preset: "comfort", temperature: undefined },
        ]),
        seasons: {},
        houseModes: { away: target, vacation: target },
        childLock: undefined,
      };
    }

    /** The world's house forced into `mode` an hour before now. */
    function forcedInto(world: World, mode: HouseMode): World {
      const since = nowOf(world) - HOUR_MS;
      const house = makeHouseState({
        mode,
        since,
        reason: "forced",
        forced: { mode, at: since, rule: "cleared", occupied: false },
      });
      const state = world.thermostats ?? BUILDER_THERMOSTATS;
      return { ...world, thermostats: { ...state, house } };
    }

    describe("With a room under Away at 15 °C and 14.0 measured", () => {
      it("calls for below_target against 15", () => {
        const at = (celsius: number) =>
          forcedInto(
            heatWorld({
              rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius }],
              schedules: [absentAt(15)],
            }),
            "away",
          );
        const result = tick(at(14));
        expect(result.rooms.get(BUILDER_ROOM)?.house?.holdsValves).toBe(true);
        expect(requestOf(result)).toMatchObject({ calling: true, reason: "below_target" });
        // 14.8 is within the threshold of 15, though far below the schedule's 20.
        expect(requestOf(tick(at(14.8))).calling).toBe(false);
      });
    });

    describe("With a room in a Vacation span at 12 °C and 11.0 measured", () => {
      it("calls for below_target against 12", () => {
        const at = (celsius: number) =>
          forcedInto(
            heatWorld({
              rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius }],
              schedules: [absentAt(12)],
            }),
            "vacation",
          );
        const result = tick(at(11));
        expect(result.rooms.get(BUILDER_ROOM)?.target).toBe(12);
        expect(requestOf(result)).toMatchObject({ calling: true, reason: "below_target" });
        expect(requestOf(tick(at(11.8))).calling).toBe(false);
      });
    });

    describe("With a room held by the season and 15.0 against its schedule's 20", () => {
      const result = tick(
        heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 15 }],
          season: "summer",
        }),
      );
      it("gives heldOff season and no call", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.season?.holdsValves).toBe(true);
        expect(requestOf(result)).toMatchObject({ calling: false, heldOff: "season" });
      });
    });

    describe("With a room whose thermostat is off and 15.0", () => {
      const base = heatWorld({ rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 15 }] });
      const result = tick(withThermostat(base, makeThermostat({ kind: "off" })));
      it("gives heldOff off and no call", () => {
        expect(requestOf(result)).toMatchObject({ calling: false, heldOff: "off" });
      });
    });

    describe("With a window open in Summer and the room at 4.8", () => {
      const base = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 4.8, contact: true }],
        season: "summer",
      });
      const world = withContact(base, contactAt(base, true, 31 * SECOND_MS));
      const first = tick(world);
      const second = tick(seenNow(next(world, first, 30 * SECOND_MS)));
      it("calls for frost_floor, counted", () => {
        expect(requestOf(first)).toMatchObject({
          calling: true,
          reason: "frost_floor",
          counted: true,
          heldOff: "window",
        });
      });
      it("raises frost_floor for the room", () => {
        expect(problemsOf(first, "frost_floor")).toEqual([problemFrostFloor(BUILDER_ROOM)]);
      });
      it("gives its network on with reason frost_floor after on_delay", () => {
        expect(networkOf(first, "house")).toMatchObject({ on: false, reason: "on_delay" });
        expect(networkOf(second, "house")).toMatchObject({ on: true, reason: "frost_floor" });
      });
    });

    describe("With a room ignored and 1 °C below target", () => {
      const result = tick(
        heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19, heatRequest: "ignore" }],
          networkMemory: { house: WANTING },
        }),
      );
      it("gives heatRequest calling, not counted", () => {
        expect(requestOf(result)).toMatchObject({ calling: true, counted: false });
      });
      it("leaves its network off with reason idle", () => {
        expect(networkOf(result, "house")).toMatchObject({ on: false, reason: "idle", rooms: [] });
      });
    });

    /** Network `a` with the boiler, not armed, as the house default. */
    const OUTPUT_A = heatNet("a", { outputs: [{ entity: `ha:${BOILER_A}`, invert: false }] });

    /**
     * Every sensor seen 20 min ago and the valves replayed but never heard, in Winter, a valve in
     * auto, 121 min after the hold began (wanting heat since then).
     */
    function failSafeWorld(networks: readonly HeatNetwork[]): World {
      const id = networks[0]?.id ?? "house";
      return heatWorld({
        rooms: [
          {
            id: BUILDER_ROOM,
            valves: [
              { id: HV1, heardAgoMs: null, mode: "auto" },
              { id: HV2, heardAgoMs: null, mode: "off" },
            ],
            celsius: 21,
            seenAgoMs: 130 * MINUTE_MS,
          },
        ],
        networks,
        ...(networks.length === 0 ? {} : { houseNetwork: id }),
        season: "winter",
        networkMemory: {
          [id]: { holdSince: NOW_MS - 121 * MINUTE_MS, wantSince: NOW_MS - 121 * MINUTE_MS },
        },
      });
    }

    describe("With every sensor dead and the valves only replayed (messageAt, no heardAt) for 121 min after the hold, in Winter, a valve in auto", () => {
      const result = tick(failSafeWorld([OUTPUT_A]));
      it("gives the network stale true with reason fail_safe", () => {
        expect(networkOf(result, "a")).toMatchObject({
          stale: true,
          reason: "fail_safe",
          on: true,
        });
      });
      it("raises heat_fail_safe, critical, for a network with outputs", () => {
        expect(problemsOf(result, "heat_fail_safe")).toEqual([problemHeatFailSafe("a", true)]);
        expect(problemsOf(result, "heat_fail_safe")[0]?.severity).toBe("critical");
      });
    });

    /** Default settings (stale_after 120 min): the room's sensor and its valve silent for `silentMs`. */
    function silentWorld(silentMs: number): World {
      return heatWorld({
        rooms: [
          {
            id: BUILDER_ROOM,
            valves: [{ id: HV1, heardAgoMs: silentMs, mode: "auto" }],
            celsius: 21,
            seenAgoMs: silentMs,
          },
        ],
        networks: [OUTPUT_A],
        houseNetwork: "a",
        season: "winter",
        networkMemory: { a: SETTLED_NETWORK },
      });
    }

    describe("With a room whose sensor and valve are both silent for 47 min, default settings", () => {
      const result = tick(silentWorld(47 * MINUTE_MS));
      it("gives the network stale false", () => {
        expect(networkOf(result, "a").stale).toBe(false);
      });
      it("raises no heat_fail_safe", () => {
        expect(problemsOf(result, "heat_fail_safe")).toEqual([]);
      });
    });

    describe("With the sensor and the valve both silent for 121 min, default settings", () => {
      const result = tick(silentWorld(121 * MINUTE_MS));
      it("gives the network stale true", () => {
        expect(networkOf(result, "a").stale).toBe(true);
      });
      it("raises heat_fail_safe", () => {
        expect(problemsOf(result, "heat_fail_safe")).toEqual([problemHeatFailSafe("a", true)]);
      });
    });

    describe("With the same and no outputs", () => {
      it("raises heat_fail_safe as a warning", () => {
        const result = tick(failSafeWorld([]));
        expect(problemsOf(result, "heat_fail_safe")).toEqual([problemHeatFailSafe("house", false)]);
        expect(problemsOf(result, "heat_fail_safe")[0]?.severity).toBe("warning");
      });
    });

    /** As `failSafeWorld`, with each valve's mode and the network's memory given. */
    function staleWorld(
      networks: readonly HeatNetwork[],
      modes: readonly [ValveMode, ValveMode],
      wantSince: number | undefined,
    ): World {
      const id = networks[0]?.id ?? "house";
      return heatWorld({
        rooms: [
          {
            id: BUILDER_ROOM,
            valves: [
              { id: HV1, heardAgoMs: null, mode: modes[0] },
              { id: HV2, heardAgoMs: null, mode: modes[1] },
            ],
            celsius: 21,
            seenAgoMs: 130 * MINUTE_MS,
          },
        ],
        networks,
        ...(networks.length === 0 ? {} : { houseNetwork: id }),
        season: "winter",
        networkMemory: {
          [id]: { holdSince: NOW_MS - 121 * MINUTE_MS, wantSince },
        },
      });
    }

    describe("With the inputs stale after the hold and every valve off (the fail-safe holds it off)", () => {
      const result = tick(staleWorld([OUTPUT_A], ["off", "off"], undefined));
      it("gives the network stale true, off, with reason idle", () => {
        expect(networkOf(result, "a")).toMatchObject({ stale: true, on: false, reason: "idle" });
      });
      it("raises heat_fail_safe, critical, for a network with outputs", () => {
        expect(problemsOf(result, "heat_fail_safe")).toEqual([problemHeatFailSafe("a", true)]);
        expect(problemsOf(result, "heat_fail_safe")[0]?.severity).toBe("critical");
      });
    });

    describe("With the same and no outputs", () => {
      it("raises heat_fail_safe as a warning", () => {
        const result = tick(staleWorld([], ["off", "off"], undefined));
        expect(networkOf(result, "house")).toMatchObject({ stale: true, reason: "idle" });
        expect(problemsOf(result, "heat_fail_safe")).toEqual([problemHeatFailSafe("house", false)]);
        expect(problemsOf(result, "heat_fail_safe")[0]?.severity).toBe("warning");
      });
    });

    describe("With the inputs stale after the hold, a valve in auto, and the fail-safe waiting in on_delay", () => {
      const result = tick(staleWorld([OUTPUT_A], ["auto", "off"], undefined));
      it("gives the network stale true, off, with reason on_delay", () => {
        expect(networkOf(result, "a")).toMatchObject({
          stale: true,
          on: false,
          reason: "on_delay",
        });
      });
      it("raises heat_fail_safe", () => {
        expect(problemsOf(result, "heat_fail_safe")).toEqual([problemHeatFailSafe("a", true)]);
      });
    });

    describe("With every sensor dead for 121 min and one valve heard 1 min ago", () => {
      it("gives the network stale false", () => {
        const world = heatWorld({
          rooms: [
            {
              id: BUILDER_ROOM,
              valves: [
                { id: HV1, heardAgoMs: 121 * MINUTE_MS },
                { id: HV2, heardAgoMs: MINUTE_MS },
              ],
              celsius: 20,
              seenAgoMs: 121 * MINUTE_MS,
            },
            {
              id: "bedroom",
              valves: [{ id: HV3, heardAgoMs: 121 * MINUTE_MS }],
              celsius: 20,
              seenAgoMs: 121 * MINUTE_MS,
            },
          ],
          networkMemory: { house: SETTLED_NETWORK },
        });
        expect(networkOf(tick(world), "house").stale).toBe(false);
      });
    });

    describe("With only an unobservable sensor and every valve unheard for 121 min", () => {
      it("gives the network stale true", () => {
        const world = heatWorld({
          rooms: [
            {
              id: BUILDER_ROOM,
              valves: [{ id: HV1, heardAgoMs: 121 * MINUTE_MS }],
              celsius: 20,
            },
          ],
          networkMemory: { house: SETTLED_NETWORK },
        });
        const unobservable = {
          ...world,
          unobservableSensors: new Set([heatSensorOf(BUILDER_ROOM)]),
        };
        expect(networkOf(tick(world), "house").stale).toBe(false);
        expect(networkOf(tick(unobservable), "house").stale).toBe(true);
      });
    });

    describe("With only an invalid sensor reading (out of range) and every valve unheard for 121 min", () => {
      it("gives the network stale true", () => {
        const world = heatWorld({
          rooms: [
            { id: BUILDER_ROOM, valves: [{ id: HV1, heardAgoMs: 121 * MINUTE_MS }], celsius: 99 },
          ],
          networkMemory: { house: SETTLED_NETWORK },
        });
        expect(networkOf(tick(world), "house").stale).toBe(true);
      });
    });

    describe("With a resumed season room (exempt override) whose sensor is fresh, the other rooms stale", () => {
      it("gives the network stale false", () => {
        const heated: Schedule = {
          id: "heated",
          name: "Heated",
          defaultWeek: weekOf([
            { time: Temporal.PlainTime.from("00:00"), preset: "comfort", temperature: undefined },
          ]),
          seasons: { summer: { kind: "default" } },
          houseModes: {},
          childLock: undefined,
        };
        const base = heatWorld({
          rooms: [
            { id: BUILDER_ROOM, valves: [{ id: HV1, heardAgoMs: 121 * MINUTE_MS }], celsius: 20 },
            {
              id: "bedroom",
              valves: [{ id: HV2, heardAgoMs: 121 * MINUTE_MS }],
              celsius: 20,
              seenAgoMs: 121 * MINUTE_MS,
              scheduleId: "heated",
            },
          ],
          season: "summer",
          schedules: [
            {
              id: BUILDER_SCHEDULE,
              name: "Default",
              defaultWeek: weekOf([
                {
                  time: Temporal.PlainTime.from("00:00"),
                  preset: "comfort",
                  temperature: undefined,
                },
              ]),
              seasons: {},
              houseModes: {},
              childLock: undefined,
            },
            heated,
          ],
          networkMemory: { house: SETTLED_NETWORK },
        });
        const result = tick(withThermostat(base, makeThermostat()));
        expect(result.rooms.get(BUILDER_ROOM)?.season?.holdsValves).toBe(false);
        expect(networkOf(result, "house").stale).toBe(false);
      });
    });

    describe("With network a fresh and network b's only room stale", () => {
      it("gives a stale false and b stale true", () => {
        const world = heatWorld({
          rooms: [
            {
              id: BUILDER_ROOM,
              valves: [{ id: HV1, heardAgoMs: 121 * MINUTE_MS }],
              celsius: 20,
              heatNetwork: "a",
            },
            {
              id: "bedroom",
              valves: [{ id: HV2, heardAgoMs: 121 * MINUTE_MS }],
              celsius: 20,
              seenAgoMs: 121 * MINUTE_MS,
              heatNetwork: "b",
            },
          ],
          networks: [heatNet("a"), heatNet("b")],
          networkMemory: { a: SETTLED_NETWORK, b: SETTLED_NETWORK },
        });
        const result = tick(world);
        expect(networkOf(result, "a").stale).toBe(false);
        expect(networkOf(result, "b").stale).toBe(true);
      });
    });

    describe("With stale inputs in Summer, stale_after 15 min", () => {
      it("gives the network off", () => {
        const heated: Schedule = {
          id: BUILDER_SCHEDULE,
          name: "Default",
          defaultWeek: weekOf([
            { time: Temporal.PlainTime.from("00:00"), preset: "comfort", temperature: undefined },
          ]),
          seasons: { summer: { kind: "default" } },
          houseModes: {},
          childLock: undefined,
        };
        const world = heatWorld({
          rooms: [
            {
              id: BUILDER_ROOM,
              valves: [{ id: HV1, heardAgoMs: 16 * MINUTE_MS }],
              celsius: 18,
              seenAgoMs: 16 * MINUTE_MS,
            },
          ],
          season: "summer",
          schedules: [heated],
          saved: { house: ON_1H },
          networkMemory: { house: SETTLED_NETWORK },
        });
        // A 0.8.0 config may hold stale_after 15 min; under the 120 min default a live valve and a
        // counted sensor are never both older than the limit.
        const result = tick(
          withConfig(world, (config) => ({
            ...config,
            settings: {
              ...config.settings,
              heatOutput: { ...config.settings.heatOutput, staleAfterMs: 15 * MINUTE_MS },
            },
          })),
        );
        expect(requestOf(result).calling).toBe(true);
        expect(networkOf(result, "house")).toMatchObject({ stale: true, on: false });
      });
    });

    describe("With a valve running for 2 min in a room above target", () => {
      it("calls for valve_heating", () => {
        const world = heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1, running: true }], celsius: 21 }],
        });
        const first = tick(world);
        expect(requestOf(first).calling).toBe(false);
        const second = tick(seenNow(next(world, first, 2 * MINUTE_MS)));
        expect(requestOf(second)).toMatchObject({ calling: true, reason: "valve_heating" });
      });
    });

    describe("With the memory kept over two ticks", () => {
      it("keeps the below latch from one tick to the next", () => {
        const world = heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        });
        const first = tick(world);
        const warmer = withCelsius(next(world, first, MINUTE_MS), BUILDER_ROOM, 19.8);
        expect(requestOf(tick(warmer))).toMatchObject({ calling: true, reason: "below_target" });
        // Without the memory, 19.8 is within the threshold of 20.
        expect(requestOf(tick({ ...warmer, memory: EMPTY_MEMORY })).calling).toBe(false);
      });
    });

    describe("With a room no longer planned", () => {
      it("drops its heat memory", () => {
        const world = heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        });
        const first = tick(world);
        expect(first.memory.heat.rooms.has(BUILDER_ROOM)).toBe(true);
        const unplanned = withConfig(next(world, first, MINUTE_MS), (config) => ({
          ...config,
          schedules: config.schedules.map((schedule) => ({ ...schedule, defaultWeek: weekOf([]) })),
        }));
        const second = tick(unplanned);
        expect(second.rooms.has(BUILDER_ROOM)).toBe(false);
        expect(second.memory.heat.rooms.has(BUILDER_ROOM)).toBe(false);
      });
    });

    describe("With output on for 6 h and outputs configured", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        networks: [OUTPUT_A],
        houseNetwork: "a",
        saved: { a: { on: true, since: NOW_MS - 6 * HOUR_MS, pulse: false } },
        networkMemory: { a: WANTING },
      });
      const result = tick(world);
      it("turns off with reason max_on", () => {
        expect(networkOf(result, "a")).toMatchObject({ on: false, reason: "max_on" });
        expect(savedHeat(result).get("a")).toEqual({ on: false, since: NOW_MS, pulse: true });
      });
      it("raises heat_output_max_on", () => {
        expect(problemsOf(result, "heat_output_max_on")).toEqual([problemHeatOutputMaxOn("a")]);
      });
    });

    describe("With a fresh memory (a start) and saved on", () => {
      // The valve is not heard yet and shows off, and the sensor is 130 min old: stale, so the
      // fail-safe would turn the network off, but it holds.
      const world = heatWorld({
        rooms: [
          {
            id: BUILDER_ROOM,
            valves: [{ id: HV1, heardAgoMs: null, mode: "off" }],
            celsius: 21,
            seenAgoMs: 130 * MINUTE_MS,
          },
        ],
        networks: [ARMED_A],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "on", [PUMP_A]: "off" },
        saved: { a: ON_1H },
      });
      const result = tick(world);
      it("keeps the network on with reason start_hold", () => {
        expect(networkOf(result, "a")).toMatchObject({ on: true, reason: "start_hold" });
      });
      it("emits no setHeatOutput off", () => {
        expect(heatCommands(result)).toEqual([]);
      });
      it("raises no heat_fail_safe", () => {
        expect(problemsOf(result, "heat_fail_safe")).toEqual([]);
      });
    });

    describe("After a z2m link_up with every valve unknown, a sensor fresh, the network on and rooms calling before", () => {
      const world = heatWorld({
        rooms: [
          { id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 },
          { id: "bedroom", valves: [{ id: HV2 }], celsius: 21 },
        ],
        saved: { house: ON_1H },
        networkMemory: { house: SETTLED_NETWORK },
      });
      const before = tick(world);
      const states = new Map<string, DeviceState>();
      for (const [id, view] of world.devices)
        if (view.state !== undefined) states.set(id, view.state);
      const specs = new Map([
        [HV1, TRVZB],
        [HV2, TRVZB],
      ]);
      const upAt = nowOf(world) + SECOND_MS;
      const inbox = applyEvent(
        { states, memory: before.memory },
        { kind: "link_up", transport: "z2m" },
        specs,
        upAt,
      );
      let after = next(world, before, SECOND_MS);
      for (const [id, state] of inbox.states) after = withState(after, state, id);
      // Both rooms read 20.5 now: judged on temperature alone, neither would call.
      after = withCelsius(
        withCelsius({ ...after, memory: inbox.memory }, BUILDER_ROOM, 20.5),
        "bedroom",
        20.5,
      );
      const result = tick(after);
      it("keeps each room's last request", () => {
        expect(statusOf(result, HV1).liveness).toBe("unknown");
        expect(requestOf(result)).toMatchObject({
          calling: true,
          reason: "below_target",
          undecided: true,
        });
        expect(requestOf(result, "bedroom")).toMatchObject({ calling: false, undecided: true });
      });
      it("keeps the network on", () => {
        expect(networkOf(before, "house").on).toBe(true);
        expect(networkOf(result, "house")).toMatchObject({ on: true, reason: "start_hold" });
      });
    });

    describe("With networks configured, no default, and a valve with no membership", () => {
      const result = tick(
        heatWorld({
          rooms: [
            {
              id: BUILDER_ROOM,
              valves: [
                { id: HV1, network: "a" },
                { id: HV2, running: true },
              ],
              celsius: 19,
            },
          ],
          networks: [heatNet("a")],
        }),
      );
      it("raises valve_no_heat_network for it", () => {
        expect(problemsOf(result, "valve_no_heat_network")).toEqual([
          problemValveNoHeatNetwork(HV2),
        ]);
        expect(statusOf(result, HV2)).toMatchObject({
          heatNetwork: undefined,
          heatNetworkSource: undefined,
        });
      });
      it("counts its room's calls in no network through it", () => {
        expect(requestOf(result).networks).toEqual(new Map([["a", "below_target"]]));
        expect(networkOf(result, "a").rooms).toEqual([
          { roomId: BUILDER_ROOM, reason: "below_target" },
        ]);
      });
    });

    describe("With a valve moved from a to b by its valve entry while a is on and the room calling", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1, network: "a" }], celsius: 19 }],
        networks: [heatNet("a"), heatNet("b")],
        saved: { a: { on: true, since: NOW_MS, pulse: false } },
        networkMemory: { a: WANTING },
      });
      const first = tick(world);
      const moved = withConfig(next(world, first, MINUTE_MS), (config) => ({
        ...config,
        valves: new Map([[HV1, { heatNetwork: "b" }]]),
      }));
      const second = tick(moved);
      const third = tick(seenNow(next(moved, second, 5 * MINUTE_MS)));
      it("keeps a on until min_on, then turns it off with reason idle", () => {
        expect(networkOf(first, "a").on).toBe(true);
        expect(networkOf(second, "a")).toMatchObject({ on: true, reason: "min_on" });
        expect(networkOf(third, "a")).toMatchObject({ on: false, reason: "idle" });
      });
      it("turns b on after on_delay with reason demand", () => {
        expect(networkOf(second, "b")).toMatchObject({ on: false, reason: "on_delay" });
        expect(networkOf(third, "b")).toMatchObject({ on: true, reason: "demand" });
      });
      it("keeps the room's below latch", () => {
        expect(second.memory.heat.rooms.get(BUILDER_ROOM)?.below).toBe(true);
        expect(requestOf(second).networks).toEqual(new Map([["b", "below_target"]]));
      });
    });

    describe("With network b, disarmed, deleted while on (config applied)", () => {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
        networks: [
          ARMED_A,
          heatNet("b", { outputs: [{ entity: `ha:${BOILER_B}`, invert: false }] }),
        ],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "on", [PUMP_A]: "off", [BOILER_B]: "on" },
        saved: { a: ON_1H, b: ON_1H },
        networkMemory: { a: SETTLED_NETWORK, b: SETTLED_NETWORK },
      });
      const withOutputMemory: World = {
        ...world,
        memory: {
          ...world.memory,
          heat: {
            ...world.memory.heat,
            outputs: new Map([
              [BOILER_B, { lastCommand: { on: true, at: NOW_MS - HOUR_MS }, unfollowed: 0 }],
            ]),
          },
        },
      };
      const result = tick(
        withConfig(withOutputMemory, (config) => ({ ...config, heatNetworks: [ARMED_A] })),
      );
      it("emits no setHeatOutput for b's entity", () => {
        expect(heatCommands(result).filter((e) => "entity" in e && e.entity === BOILER_B)).toEqual(
          [],
        );
      });
      it("saves state.json without b", () => {
        expect([...savedHeat(result).keys()]).toEqual(["a"]);
      });
      it("drops b's network and output memory", () => {
        expect(result.memory.heat.networks.has("b")).toBe(false);
        expect(result.memory.heat.outputs.has(BOILER_B)).toBe(false);
      });
    });

    describe("With an ignored room without a sensor calling a for frost_floor (its valve's reading) and b for below_target", () => {
      const result = tick(
        heatWorld({
          rooms: [
            {
              id: BUILDER_ROOM,
              valves: [
                { id: HV1, network: "a", local: 4 },
                { id: HV2, network: "b", local: 18 },
              ],
              heatRequest: "ignore",
            },
          ],
          networks: [heatNet("a"), heatNet("b")],
        }),
      );
      it("counts it in a", () => {
        expect(requestOf(result).networks).toEqual(
          new Map([
            ["a", "frost_floor"],
            ["b", "below_target"],
          ]),
        );
        expect(networkOf(result, "a").rooms).toEqual([
          { roomId: BUILDER_ROOM, reason: "frost_floor" },
        ]);
      });
      it("does not count it in b", () => {
        expect(networkOf(result, "b").rooms).toEqual([]);
      });
    });

    /** The world with the valve's own temperature reading `celsius`. */
    function withLocal(world: World, valveId: string, celsius: number): World {
      const state = stateOf(world, valveId);
      return withState(
        world,
        { ...state, readings: { ...state.readings, localTemperature: celsius } },
        valveId,
      );
    }

    /** The room's sensor reads 21.2 while its valve's own reading is 4: implausible. */
    const implausibleWorld = heatWorld({
      rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1, local: 4 }], celsius: 21.2 }],
    });
    const implausibleFirst = tick(implausibleWorld);

    describe("With a managed room whose live valve is implausible", () => {
      const first = implausibleFirst;

      it("raises valve_temperature_implausible (warning) with the valve as subject", () => {
        expect(problemsOf(first, "valve_temperature_implausible")).toEqual([
          problemValveTemperatureImplausible(HV1),
        ]);
        expect(problemsOf(first, "valve_temperature_implausible")[0]?.severity).toBe("warning");
        expect(problemsOf(first, "valve_temperature_implausible")[0]?.subject).toEqual({
          kind: "valve",
          id: HV1,
        });
      });
    });

    describe("With the reading back within 8 °C on a later tick", () => {
      it("the problem clears", () => {
        const later30s = next(implausibleWorld, implausibleFirst, 30 * SECOND_MS);
        const second = tick(withLocal(later30s, HV1, 14));
        expect(problemsOf(second, "valve_temperature_implausible")).toEqual([]);
      });
    });

    describe("With the room's sensor going stale (degraded)", () => {
      it("the problem clears and the valve's reading counts for frost_floor again", () => {
        const later30s = next(implausibleWorld, implausibleFirst, 30 * SECOND_MS);
        const id = heatSensorOf(BUILDER_ROOM);
        const stale = withSensor(
          later30s,
          {
            sensorId: id,
            value: 21.2,
            seenAt: nowOf(later30s) - 121 * MINUTE_MS,
            pending: false,
          },
          id,
        );
        const second = tick(stale);
        expect(problemsOf(second, "valve_temperature_implausible")).toEqual([]);
        expect(requestOf(second)).toMatchObject({
          reason: "frost_floor",
          networks: new Map([["house", "frost_floor"]]),
        });
      });
    });

    /** Network `a` on for an hour, the z2m link down since now, every sensor fresh. */
    function linkDownWorld(celsius: number): World {
      const world = heatWorld({
        rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius }],
        networks: [heatNet("a")],
        houseNetwork: "a",
        saved: { a: ON_1H },
        networkMemory: { a: SETTLED_NETWORK },
      });
      return { ...world, links: { z2m: false, ha: true } };
    }

    describe("With the z2m link down 121 min, sensors fresh, every room at its target, a on", () => {
      it("turns a off after min_on with reason idle", () => {
        const world = linkDownWorld(20);
        const first = tick(world);
        expect(networkOf(first, "a")).toMatchObject({ on: true, reason: "start_hold" });
        const result = tick(seenNow(next(world, first, 121 * MINUTE_MS)));
        expect(networkOf(result, "a")).toMatchObject({ on: false, reason: "idle" });
      });
    });

    describe("With the z2m link down 121 min, sensors fresh, a room 1 °C below target", () => {
      const world = linkDownWorld(19);
      const first = tick(world);
      const result = tick(seenNow(next(world, first, 121 * MINUTE_MS)));
      it("keeps calling below_target", () => {
        expect(requestOf(result)).toMatchObject({
          calling: true,
          reason: "below_target",
          undecided: true,
        });
      });
      it("keeps a on", () => {
        expect(networkOf(result, "a")).toMatchObject({ on: true, reason: "demand" });
      });
    });

    describe("With a reading for an entity in no network", () => {
      it("ignores it", () => {
        const world = heatWorld({
          rooms: [{ id: BUILDER_ROOM, valves: [{ id: HV1 }], celsius: 19 }],
          networks: [ARMED_A],
          houseNetwork: "a",
          outputs: { [BOILER_A]: "on", [PUMP_A]: "off", "switch.stray": "unavailable" },
          saved: { a: ON_1H },
          networkMemory: { a: SETTLED_NETWORK },
        });
        const result = tick(world);
        expect(heatCommands(result)).toEqual([]);
        expect(problemsOf(result, "heat_output_missing")).toEqual([]);
        expect(result.memory.heat.outputs.has("switch.stray")).toBe(false);
      });
    });
  });

  describe("tick (notices)", () => {
    const NOW = BUILDER_NOW.epochMilliseconds;
    const LINK_KEY = "link_down:system:z2m";
    const LINK_NOTICE = "heatmaster_problem_link_down_system_z2m";
    const downWorld = (entry: NoticeEntry | undefined, extra: Partial<World> = {}): World =>
      makeWorld({
        links: { z2m: false },
        thermostats: {
          ...BUILDER_THERMOSTATS,
          notices: entry === undefined ? EMPTY_NOTICES : new Map([[LINK_KEY, entry]]),
        },
        ...extra,
      });
    const sixMinutes: NoticeEntry = {
      severity: "critical",
      since: NOW - 6 * MINUTE_MS,
      shownAt: undefined,
      pushedAt: undefined,
      triedAt: undefined,
    };

    describe("With an error problem lasting past delay", () => {
      const result = tick(downWorld(sixMinutes));
      it("emits noticeShow after the problem's own effects", () => {
        const kinds = kindsOf(result.effects);
        expect(kinds).toContain("noticeShow");
        expect(kinds.indexOf("noticeShow")).toBeGreaterThan(kinds.indexOf("saveThermostats"));
        expect(result.effects.find((e) => e.kind === "noticeShow")).toMatchObject({
          id: LINK_NOTICE,
        });
      });
      it("emits saveThermostats holding the new notice entry", () => {
        const save = result.effects.find((e) => e.kind === "saveThermostats");
        expect(save?.kind === "saveThermostats" && save.state.notices.get(LINK_KEY)).toEqual({
          ...sixMinutes,
          triedAt: NOW,
        });
      });
    });

    describe("With the state file unreadable", () => {
      const result = tick(downWorld(undefined, { thermostats: undefined }));
      it("emits no notice effect", () => {
        expect(kindsOf(result.effects).filter((k) => k.startsWith("notice"))).toEqual([]);
      });
    });

    describe("In the start grace (T10-4)", () => {
      const shown: NoticeEntry = {
        ...sixMinutes,
        shownAt: NOW - 2 * MINUTE_MS,
        pushedAt: NOW - 2 * MINUTE_MS,
        triedAt: NOW - 2 * MINUTE_MS,
      };
      const savedOf = (result: ReturnType<typeof tick>): NoticeEntry | undefined =>
        result.thermostats?.notices.get(LINK_KEY);
      const noticeKinds = (result: ReturnType<typeof tick>): string[] =>
        kindsOf(result.effects).filter((k) => k.startsWith("notice"));
      const justStarted = { startedAt: NOW - NOTICE_START_GRACE_MS + MINUTE_MS };

      describe("With a saved shown entry whose problem is present", () => {
        const result = tick(downWorld(shown, justStarted));
        it("emits nothing for it", () => {
          expect(noticeKinds(result)).toEqual([]);
        });
        it("keeps its entry", () => {
          expect(savedOf(result)).toEqual(shown);
        });
      });

      describe("With a saved shown entry whose problem is gone", () => {
        const result = tick(downWorld(shown, { ...justStarted, links: { z2m: true } }));
        it("emits no dismiss and no clear", () => {
          expect(noticeKinds(result)).toEqual([]);
        });
        it("keeps its entry", () => {
          expect(savedOf(result)).toEqual(shown);
        });
      });

      describe("With the Home Assistant link not loaded since the start, after the grace", () => {
        const result = tick(
          downWorld(shown, {
            links: { z2m: true },
            house: { kind: "frozen", membership: undefined, reason: "not_loaded" },
          }),
        );
        it("emits no dismiss", () => {
          expect(noticeKinds(result)).toEqual([]);
        });
      });

      describe("With the grace over and the problem gone", () => {
        const result = tick(downWorld(shown, { links: { z2m: true } }));
        it("emits noticeDismiss", () => {
          expect(noticeKinds(result)).toEqual(["noticeDismiss"]);
        });
      });
    });

    describe("With the Home Assistant link down and a shown entry whose problem is absent (I1)", () => {
      const shown: NoticeEntry = {
        ...sixMinutes,
        shownAt: NOW - 2 * MINUTE_MS,
        pushedAt: NOW - 2 * MINUTE_MS,
        triedAt: NOW - 2 * MINUTE_MS,
      };
      const result = tick(
        downWorld(shown, {
          links: { z2m: true },
          house: { kind: "frozen", membership: undefined, reason: "link_down" },
        }),
      );
      it("emits no dismiss and no clear", () => {
        expect(kindsOf(result.effects).filter((k) => k.startsWith("notice"))).toEqual([]);
      });
      it("keeps its entry", () => {
        expect(result.thermostats?.notices.get(LINK_KEY)).toEqual(shown);
      });
    });

    describe("With a runtime problem lasting past the delay (I2)", () => {
      const FAILED = problemStoreWriteFailed("ledger");
      const FAILED_KEY = "store_write_failed:system:heatmaster:ledger";
      const waiting: NoticeEntry = { ...sixMinutes, severity: "error" };
      const world = makeWorld({
        runtimeProblems: [FAILED],
        thermostats: { ...BUILDER_THERMOSTATS, notices: new Map([[FAILED_KEY, waiting]]) },
      });
      const result = tick(world);
      it("emits noticeShow for it", () => {
        expect(result.effects.filter((e) => e.kind === "noticeShow")).toEqual([
          {
            kind: "noticeShow",
            id: "heatmaster_problem_store_write_failed_system_heatmaster_ledger",
            problem: FAILED,
          },
        ]);
      });
      it("does not return it among the tick's problems", () => {
        expect(problemsOf(result, "store_write_failed")).toEqual([]);
      });
      it("dismisses it once the runtime no longer raises it", () => {
        const shown: NoticeEntry = {
          ...waiting,
          shownAt: NOW - MINUTE_MS,
          triedAt: NOW - MINUTE_MS,
        };
        const gone = tick(
          makeWorld({
            thermostats: { ...BUILDER_THERMOSTATS, notices: new Map([[FAILED_KEY, shown]]) },
          }),
        );
        expect(gone.effects.filter((e) => e.kind.startsWith("notice"))).toEqual([
          {
            kind: "noticeDismiss",
            id: "heatmaster_problem_store_write_failed_system_heatmaster_ledger",
          },
        ]);
      });
    });

    describe("With a shown entry and haReloadedAt after its show (F2)", () => {
      const shown: NoticeEntry = {
        ...sixMinutes,
        shownAt: NOW - 3 * MINUTE_MS,
        pushedAt: NOW - 3 * MINUTE_MS,
        triedAt: NOW - 6 * MINUTE_MS,
      };
      const result = tick(downWorld(shown, { haReloadedAt: NOW - MINUTE_MS }));
      it("emits noticeShow and no noticePush", () => {
        expect(kindsOf(result.effects).filter((k) => k.startsWith("notice"))).toEqual([
          "noticeShow",
        ]);
      });
    });

    describe("With a notify service missing from World.notifyServices", () => {
      const base = makeConfig();
      const config: Config = {
        ...base,
        settings: {
          ...base.settings,
          notifications: { enabled: true, delayMs: 5 * 60 * 1000, push: ["notify.phone"] },
        },
      };
      const result = tick(makeWorld({ config, notifyServices: new Set(["notify.other"]) }));
      it("lists notify_service_missing among the problems", () => {
        expect(problemsOf(result, "notify_service_missing")).toHaveLength(1);
      });
    });

    describe("With a noticeOutcome ok for a shown problem", () => {
      const tried: NoticeEntry = { ...sixMinutes, triedAt: NOW - MINUTE_MS };
      const result = tick(
        downWorld(tried, {
          noticeOutcomes: [{ id: LINK_NOTICE, channel: "show", ok: true, at: NOW - 500 }],
        }),
      );
      it("the saved entry has shownAt at the outcome's instant", () => {
        const save = result.effects.find((e) => e.kind === "saveThermostats");
        expect(save?.kind === "saveThermostats" && save.state.notices.get(LINK_KEY)?.shownAt).toBe(
          NOW - 500,
        );
      });
    });
  });

  describe("tick (schedule check)", () => {
    const DATES = { mon: "16", tue: "17", wed: "18" } as const;
    const at = (day: keyof typeof DATES, time: string): number =>
      Temporal.ZonedDateTime.from(`2026-11-${DATES[day]}T${time}+01:00[Europe/Amsterdam]`)
        .epochMilliseconds;
    const MON_22 = at("mon", "22:00:00");
    const TUE_0630 = at("tue", "06:30:00");

    /** One tick of `world` at `nowMs` with the valve showing `setpoint` in `auto`, heard at `heardMs`. */
    function step(
      world: World,
      nowMs: number,
      setpoint: number,
      heardMs: number = nowMs,
      echo = false,
    ): Readonly<{ world: World; result: TickResult }> {
      const state = makeState({
        values: { ...EQUAL, setpoint },
        heardAgoMs: nowMs - heardMs,
        // An echo is a message that arrived just now without the valve having spoken.
        messageAgoMs: echo ? 0 : nowMs - heardMs,
        nowMs,
      });
      const view = world.devices.get(V);
      const devices = new Map(world.devices);
      if (view !== undefined) devices.set(V, { ...view, state });
      // The room's sensor, if any, keeps reading: the feed pushes it and the valve echoes.
      const sensors = new Map(
        [...world.sensors].map(([id, value]) => [id, { ...value, seenAt: nowMs }]),
      );
      const timed = { ...world, now: atTime(nowMs), devices, sensors };
      const result = tick(timed);
      return {
        world: { ...timed, memory: result.memory, thermostats: result.thermostats },
        result,
      };
    }
    const offSchedule = (result: TickResult): readonly Problem[] =>
      problemsOf(result, "valve_off_schedule");
    const checkOf = (result: TickResult): ScheduleCheck | undefined =>
      result.memory.health.schedule.get(V);

    /** The valve missing the 22:00 point (it keeps 20 where the week has 17), judged by 22:05. */
    function missMonday(base: World): World {
      const before = step(base, at("mon", "21:59:00"), 20);
      const seen = step(before.world, at("mon", "22:00:45"), 20, at("mon", "22:00:40"));
      return step(seen.world, at("mon", "22:05:30"), 20, at("mon", "22:04:50")).world;
    }
    /** The valve missing the 06:30 point as well. */
    function missTuesday(world: World): Readonly<{ world: World; result: TickResult }> {
      const before = step(world, at("tue", "06:29:00"), 17);
      const seen = step(before.world, at("tue", "06:30:45"), 17, at("tue", "06:30:40"));
      return step(seen.world, at("tue", "06:35:30"), 17, at("tue", "06:34:50"));
    }

    describe("With a TRVZB on its week missing two points in a day", () => {
      const first = missMonday(equalWorld());
      const second = missTuesday(first);
      it("records the miss of each point", () => {
        expect(checkOf(second.result)?.misses).toEqual([MON_22, TUE_0630]);
      });
      it("raises valve_off_schedule with expected and shown", () => {
        expect(offSchedule(second.result)).toEqual([problemValveOffSchedule(V, 20, 17)]);
      });
    });
    describe("With the problem raised and the valve corrected since", () => {
      const second = missTuesday(missMonday(equalWorld()));
      const later = step(second.world, at("tue", "12:00:00"), 20);
      it("still reports the newest miss's values", () => {
        expect(offSchedule(later.result)).toEqual([problemValveOffSchedule(V, 20, 17)]);
      });
      it("holds past 24 h after the first miss", () => {
        const night = step(later.world, at("tue", "23:00:00"), 17);
        expect(offSchedule(night.result)).toHaveLength(1);
      });
      it("clears 24 h after the newest miss", () => {
        const near = step(later.world, at("wed", "06:29:00"), 17);
        const next = step(near.world, at("wed", "06:31:00"), 20, at("wed", "06:30:40"));
        expect(offSchedule(near.result)).toHaveLength(1);
        expect(offSchedule(next.result)).toEqual([]);
      });
    });
    describe("With a TRVZB missing one point", () => {
      const world = missMonday(equalWorld());
      const result = tick(world);
      it("raises nothing", () => {
        expect(offSchedule(result)).toEqual([]);
      });
    });
    describe("With a TRVZB that takes both points by itself", () => {
      const before = step(equalWorld(), at("mon", "21:59:00"), 20);
      const taken = step(before.world, at("mon", "22:00:45"), 17, at("mon", "22:00:40"));
      const later = step(taken.world, at("mon", "22:05:30"), 17, at("mon", "22:05:00"));
      it("records no miss and keeps no point due", () => {
        expect(checkOf(later.result)).toMatchObject({ due: undefined, misses: [] });
        expect(offSchedule(later.result)).toEqual([]);
      });
    });
    describe("With nothing heard from a TRVZB since the point", () => {
      const before = step(equalWorld(), at("mon", "21:59:00"), 20);
      const seen = step(before.world, at("mon", "22:00:45"), 20, at("mon", "21:59:00"));
      const judged = step(seen.world, at("mon", "22:05:30"), 20, at("mon", "21:59:00"));
      it("makes the point due and then records a miss", () => {
        expect(checkOf(seen.result)?.due).toEqual({ at: MON_22, value: 17 });
        expect(checkOf(judged.result)?.misses).toEqual([MON_22]);
      });
    });
    describe("With a point to the same value (Review Focus 4)", () => {
      // The week has 17 at 22:00 and 00:00: nothing changes at midnight.
      const before = step(equalWorld(), at("mon", "23:59:00"), 17);
      const after = step(before.world, at("tue", "00:05:30"), 17, at("mon", "23:59:00"));
      it("makes nothing due and records no miss", () => {
        expect(checkOf(after.result)).toMatchObject({ due: undefined, misses: [] });
      });
    });
    describe("With the week rewritten just before a point (Review Focus 4)", () => {
      const before = step(equalWorld(), at("mon", "21:59:00"), 20);
      const written: World = {
        ...before.world,
        memory: {
          ...before.world.memory,
          valves: new Map(
            [...before.world.memory.valves].map(([id, vm]) => [
              id,
              {
                ...vm,
                groups: {
                  ...vm.groups,
                  schedule: {
                    ...vm.groups.schedule,
                    desiredKey: vm.groups.schedule?.desiredKey,
                    mark: vm.groups.schedule?.mark,
                    assertedAt: vm.groups.schedule?.assertedAt ?? 0,
                    writes: [{ at: at("mon", "21:59:30"), marked: false }],
                  },
                },
              },
            ]),
          ),
        },
      };
      const seen = step(written, at("mon", "22:00:45"), 20, at("mon", "22:00:40"));
      const judged = step(seen.world, at("mon", "22:05:30"), 20, at("mon", "22:05:00"));
      it("records nothing for a point heard inside the schedule-write grace", () => {
        expect(checkOf(seen.result)).toMatchObject({ due: undefined, misses: [] });
        expect(checkOf(judged.result)?.misses).toEqual([]);
      });
    });
    describe("With the week written 90 s before a point and the valve heard only 2 min later", () => {
      const before = step(equalWorld(), at("mon", "21:59:00"), 20);
      const vm = [...before.world.memory.valves.values()][0];
      const schedule = vm?.groups.schedule;
      const written: World = {
        ...before.world,
        memory: {
          ...before.world.memory,
          valves: new Map(
            [...before.world.memory.valves].map(([id, valve]) => [
              id,
              {
                ...valve,
                groups: {
                  ...valve.groups,
                  schedule: {
                    desiredKey: schedule?.desiredKey,
                    mark: schedule?.mark,
                    assertedAt: schedule?.assertedAt ?? 0,
                    writes: [{ at: at("mon", "21:58:30"), marked: false }],
                  },
                },
              },
            ]),
          ),
        },
      };
      const seen = step(written, at("mon", "22:00:45"), 20, at("mon", "22:00:40"));
      const judged = step(seen.world, at("mon", "22:05:30"), 20, at("mon", "22:04:50"));
      it("excuses the point though the report was heard outside the grace", () => {
        expect(checkOf(seen.result)).toMatchObject({ due: undefined, misses: [] });
        expect(checkOf(judged.result)?.misses).toEqual([]);
      });
    });
    describe("With a valve that is briefly not observed", () => {
      const second = missTuesday(missMonday(equalWorld()));
      const view = second.world.devices.get(V);
      const devices = new Map(second.world.devices);
      if (view !== undefined) devices.set(V, { ...view, state: undefined });
      const result = tick({ ...second.world, devices, now: atTime(at("tue", "07:00:00")) });
      it("keeps its misses and judges nothing", () => {
        expect(checkOf(result)).toMatchObject({
          due: undefined,
          misses: [MON_22, TUE_0630],
          raised: true,
        });
      });
    });
    describe("With a TRVZB in a room with a sensor whose feed is echoed", () => {
      const fed = (): World =>
        settled(
          withSensor(
            makeManaged({ sensors: [SENSOR], state: makeState({ values: EQUAL }) }),
            reading(20),
          ),
        );
      /** Each own report is followed by echoes, as after the temperature pushes. */
      function day(world: World, taken: boolean): Readonly<{ world: World; result: TickResult }> {
        const point = taken ? 17 : 20;
        const a = step(world, at("mon", "21:59:00"), 20);
        const b = step(a.world, at("mon", "22:00:45"), point, at("mon", "22:00:40"));
        const c = step(b.world, at("mon", "22:01:30"), point, at("mon", "22:00:40"), true);
        return step(c.world, at("mon", "22:05:30"), point, at("mon", "22:00:40"), true);
      }
      describe("that ignores two points in a day", () => {
        const first = day(fed(), false);
        const a = step(first.world, at("tue", "06:29:00"), 17);
        const b = step(a.world, at("tue", "06:30:45"), 17, at("tue", "06:30:40"));
        const c = step(b.world, at("tue", "06:31:30"), 17, at("tue", "06:30:40"), true);
        const last = step(c.world, at("tue", "06:35:30"), 17, at("tue", "06:30:40"), true);
        it("raises valve_off_schedule", () => {
          expect(checkOf(last.result)?.misses).toEqual([MON_22, TUE_0630]);
          expect(offSchedule(last.result)).toEqual([problemValveOffSchedule(V, 20, 17)]);
        });
      });
      describe("that takes its points", () => {
        const first = day(fed(), true);
        const a = step(first.world, at("tue", "06:29:00"), 17);
        const b = step(a.world, at("tue", "06:30:45"), 20, at("tue", "06:30:40"));
        const c = step(b.world, at("tue", "06:31:30"), 20, at("tue", "06:30:40"), true);
        const last = step(c.world, at("tue", "06:35:30"), 20, at("tue", "06:30:40"), true);
        it("raises nothing", () => {
          expect(checkOf(last.result)).toMatchObject({ due: undefined, misses: [] });
          expect(offSchedule(last.result)).toEqual([]);
        });
      });
    });
    describe("With a thermostat write 30 s after the point", () => {
      const before = step(equalWorld(), at("mon", "21:59:00"), 20);
      const written: World = {
        ...before.world,
        memory: {
          ...before.world.memory,
          valves: new Map(
            [...before.world.memory.valves].map(([id, valve]) => [
              id,
              {
                ...valve,
                groups: {
                  ...valve.groups,
                  thermostat: {
                    desiredKey: valve.groups.thermostat?.desiredKey,
                    mark: valve.groups.thermostat?.mark,
                    assertedAt: valve.groups.thermostat?.assertedAt ?? 0,
                    writes: [{ at: at("mon", "22:00:30"), marked: false }],
                  },
                },
              },
            ]),
          ),
        },
      };
      const settling = step(written, at("mon", "22:00:35"), 20, at("mon", "22:00:33"));
      const taken = step(settling.world, at("mon", "22:03:00"), 17, at("mon", "22:02:58"));
      it("keeps the point due while the write settles", () => {
        expect(checkOf(settling.result)?.due).toEqual({ at: MON_22, value: 17 });
      });
      it("records no miss when the valve shows the new value at +3 min", () => {
        expect(checkOf(taken.result)).toMatchObject({ due: undefined, misses: [] });
      });
    });
    describe("With writes held", () => {
      const open = equalWorld();
      const stored = open.stored;
      if (stored === undefined) throw new Error("no stored config");
      const base: World = {
        ...open,
        stored: {
          ...stored,
          config: { ...stored.config, settings: { ...stored.config.settings, holdWrites: true } },
        },
      };
      const missed = missTuesday(missMonday(base));
      it("records nothing and raises nothing", () => {
        expect(checkOf(missed.result)).toMatchObject({ due: undefined, misses: [] });
        expect(offSchedule(missed.result)).toEqual([]);
      });
    });
    describe("With an override on the room", () => {
      const base = equalWorld();
      const overridden: World = {
        ...base,
        thermostats: {
          ...(base.thermostats ?? BUILDER_THERMOSTATS),
          rooms: new Map([
            [
              BUILDER_ROOM,
              makeThermostat({
                target: 22,
                endsAt: at("tue", "23:00:00"),
                since: at("mon", "20:00:00"),
              }),
            ],
          ]),
        },
      };
      const before = step(overridden, at("mon", "21:59:00"), 22);
      const seen = step(before.world, at("mon", "22:00:45"), 22, at("mon", "22:00:40"));
      const judged = step(seen.world, at("mon", "22:05:30"), 22, at("mon", "22:05:00"));
      it("records nothing", () => {
        expect(checkOf(judged.result)).toMatchObject({ due: undefined, misses: [] });
      });
    });
    describe("With a TRV-ZBT on its week", () => {
      const base = settled(
        makeManaged({ model: "trv_zbt", state: makeState({ values: EQUAL_ZBT }) }),
      );
      const first = missMonday(base);
      const second = missTuesday(first);
      it("never raises it", () => {
        expect(offSchedule(second.result)).toEqual([]);
        expect(checkOf(second.result)).toMatchObject({ due: undefined, misses: [] });
      });
    });
    describe("With a TRVZB spec that does not follow points", () => {
      const base = settled(
        makeManaged({
          spec: { ...makeSpec("trvzb"), followsPoints: false },
          state: makeState({ values: EQUAL }),
        }),
      );
      const second = missTuesday(missMonday(base));
      it("never raises it", () => {
        expect(offSchedule(second.result)).toEqual([]);
        expect(checkOf(second.result)).toMatchObject({ due: undefined, misses: [] });
      });
    });
    describe("With the shipped profiles", () => {
      it("follows points on the TRVZB and not on the TRV-ZBT", () => {
        expect([TRVZB_SPEC.followsPoints, TRV_ZBT_SPEC.followsPoints]).toEqual([true, false]);
      });
    });
    describe("With a restart", () => {
      const missed = missTuesday(missMonday(equalWorld()));
      const restarted = step({ ...missed.world, memory: EMPTY_MEMORY }, at("tue", "06:36:00"), 17);
      it("starts with no misses (memory only)", () => {
        expect(offSchedule(restarted.result)).toEqual([]);
        expect(checkOf(restarted.result)).toMatchObject({ due: undefined, misses: [] });
      });
    });
    describe("With a check for a valve that is no longer managed", () => {
      const base = equalWorld();
      const kept: ScheduleCheck = {
        due: undefined,
        misses: [NOW_MS],
        checkedAt: NOW_MS,
        raised: false,
        lastMiss: undefined,
      };
      const world: World = {
        ...base,
        memory: {
          ...base.memory,
          health: { ...base.memory.health, schedule: new Map([["z2m:gone", kept]]) },
        },
      };
      const result = tick(world);
      it("drops it", () => {
        expect(result.memory.health.schedule.has("z2m:gone")).toBe(false);
      });
      it("starts a check for the managed valve", () => {
        expect(result.memory.health.schedule.has(V)).toBe(true);
      });
    });
  });

  describe("tick (warming)", () => {
    const HOUR = 60 * MINUTE_MS;
    const WARMING_ROOM = BUILDER_ROOM;
    const flat = (since: number, startC = 19): ReadonlyMap<string, Warming> =>
      new Map([[WARMING_ROOM, { since, startC }]]);
    /** A room at 19.1 °C whose valves run, with a window of `since` kept in memory. */
    function warmingWorld(
      options: {
        valves?: readonly HeatValve[];
        networks?: readonly HeatNetwork[];
        houseNetwork?: string;
        outputs?: Readonly<Record<string, HeatOutputReading["state"]>>;
        saved?: Readonly<Record<string, HeatOutputState>>;
        warming?: ReadonlyMap<string, Warming>;
      } = {},
    ): World {
      const base = heatWorld({
        rooms: [
          {
            id: WARMING_ROOM,
            valves: options.valves ?? [{ id: HV1, running: true }],
            celsius: 19.1,
          },
        ],
        ...(options.networks === undefined ? {} : { networks: options.networks }),
        ...(options.houseNetwork === undefined ? {} : { houseNetwork: options.houseNetwork }),
        ...(options.outputs === undefined ? {} : { outputs: options.outputs }),
        ...(options.saved === undefined ? {} : { saved: options.saved }),
      });
      return {
        ...base,
        memory: {
          ...base.memory,
          health: {
            ...base.memory.health,
            warming: options.warming ?? flat(NOW_MS - HOUR),
          },
        },
      };
    }
    const notWarming = (result: TickResult): readonly Problem[] =>
      problemsOf(result, "room_not_warming");

    describe("With a room's valve running an hour and the room flat", () => {
      const result = tick(warmingWorld());
      it("raises room_not_warming with its rise", () => {
        expect(notWarming(result)).toEqual([problemRoomNotWarming(WARMING_ROOM, 19.1 - 19)]);
        expect(notWarming(result).map((p) => [p.severity, p.data])).toEqual([
          ["warning", { rise: "0.1" }],
        ]);
      });
      it("keeps the window", () => {
        expect(result.memory.health.warming.get(WARMING_ROOM)).toEqual({
          since: NOW_MS - HOUR,
          startC: 19,
        });
      });
    });
    describe("With a room whose valve starts running", () => {
      const result = tick(warmingWorld({ warming: new Map() }));
      it("starts a window at now and the room's temperature, with no problem", () => {
        expect(result.memory.health.warming.get(WARMING_ROOM)).toEqual({
          since: NOW_MS,
          startC: 19.1,
        });
        expect(notWarming(result)).toEqual([]);
      });
    });
    describe("With an hour passed and the room risen 0.3", () => {
      const result = tick(warmingWorld({ warming: flat(NOW_MS - HOUR, 18.8) }));
      it("raises nothing and restarts the window", () => {
        expect(notWarming(result)).toEqual([]);
        expect(result.memory.health.warming.get(WARMING_ROOM)).toEqual({
          since: NOW_MS,
          startC: 19.1,
        });
      });
    });
    describe("With a silent valve whose last report says running (F8)", () => {
      const result = tick(
        warmingWorld({ valves: [{ id: HV1, running: true, heardAgoMs: 3 * HOUR }] }),
      );
      it("raises no room_not_warming and drops the window", () => {
        expect(notWarming(result)).toEqual([]);
        expect(result.memory.health.warming.size).toBe(0);
      });
    });
    describe("With a running valve whose own reading is implausible (F8)", () => {
      const result = tick(warmingWorld({ valves: [{ id: HV1, running: true, local: 5 }] }));
      it("raises no room_not_warming", () => {
        expect(notWarming(result)).toEqual([]);
      });
    });
    describe("With no valve running", () => {
      const result = tick(warmingWorld({ valves: [{ id: HV1, running: false }] }));
      it("raises nothing and drops the window", () => {
        expect(notWarming(result)).toEqual([]);
        expect(result.memory.health.warming.size).toBe(0);
      });
    });
    describe("With two valves, one running", () => {
      const result = tick(
        warmingWorld({
          valves: [
            { id: HV1, running: false },
            { id: HV2, running: true },
          ],
        }),
      );
      it("judges the room", () => {
        expect(notWarming(result)).toHaveLength(1);
      });
    });
    describe("With the window open (Review Focus 5)", () => {
      const base = warmingWorld();
      const world = withOpening(
        withRooms(base, (rooms) =>
          rooms.map((r) => ({ ...r, contacts: [{ ref: CONTACT, role: "window" }] })),
        ),
        makeOpening({ startedAt: NOW_MS - 10 * MINUTE_MS }),
      );
      const result = tick(withContact(world, contactAt(world, true, 10 * MINUTE_MS)));
      it("does not raise it", () => {
        expect(notWarming(result)).toEqual([]);
      });
      it("drops the window", () => {
        expect(result.memory.health.warming.size).toBe(0);
      });
    });
    describe("With the room's network armed with outputs and decided off (Review Focus 5)", () => {
      const world = warmingWorld({
        networks: [ARMED_A],
        houseNetwork: "a",
        outputs: { [BOILER_A]: "off", [PUMP_A]: "on" },
        saved: { a: { on: false, since: NOW_MS - 2 * HOUR, pulse: false } },
      });
      const result = tick(world);
      it("does not raise it", () => {
        expect(networkOf(result, "a").on).toBe(false);
        expect(notWarming(result)).toEqual([]);
      });
      it("drops the window", () => {
        expect(result.memory.health.warming.size).toBe(0);
      });
    });
    describe("With the room's network with no outputs, decided off", () => {
      const result = tick(
        warmingWorld({
          networks: [heatNet("a")],
          houseNetwork: "a",
          saved: { a: { on: false, since: NOW_MS - 2 * HOUR, pulse: false } },
        }),
      );
      it("judges the room", () => {
        expect(networkOf(result, "a").on).toBe(false);
        expect(notWarming(result)).toHaveLength(1);
      });
    });
    describe("With the room off", () => {
      const base = warmingWorld();
      const result = tick(withThermostat(base, makeThermostat({ kind: "off" })));
      it("does not raise it", () => {
        expect(result.rooms.get(WARMING_ROOM)?.thermostat?.kind).toBe("off");
        expect(notWarming(result)).toEqual([]);
      });
    });
    describe("With a room held by its season", () => {
      const held = heldPair("2026-06-10T12:00");
      const running = withState(held, {
        ...stateOf(held),
        readings: { ...stateOf(held).readings, running: true },
      });
      const result = tick({
        ...running,
        memory: {
          ...running.memory,
          health: { ...running.memory.health, warming: flat(nowOf(running) - HOUR) },
        },
      });
      it("raises nothing", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.season?.holdsValves).toBe(true);
        expect(notWarming(result)).toEqual([]);
      });
    });
    describe("With a room that has no temperature", () => {
      const base = warmingWorld();
      const result = tick({ ...base, sensors: new Map() });
      it("raises nothing and drops the window", () => {
        expect(notWarming(result)).toEqual([]);
        expect(result.memory.health.warming.size).toBe(0);
      });
    });
    describe("With a window kept for a room that is gone", () => {
      const base = warmingWorld();
      const gone = new Map([...flat(NOW_MS - HOUR), ["gone", { since: NOW_MS, startC: 20 }]]);
      const result = tick({
        ...base,
        memory: { ...base.memory, health: { ...base.memory.health, warming: gone } },
      });
      it("drops its entry", () => {
        expect([...result.memory.health.warming.keys()]).toEqual([WARMING_ROOM]);
      });
    });
  });

  // Room override limits (plan 5a, Task 3) -----------------------------------------------------

  /** The world with the builder room's entry limited to `minC`–`maxC`. */
  function limitedTo(world: World, minC: number, maxC: number): World {
    const stored = storedOf(world);
    const rooms = new Map(stored.config.rooms);
    const entry = rooms.get(BUILDER_ROOM);
    if (entry === undefined) throw new Error("the builder room has no entry");
    rooms.set(BUILDER_ROOM, { ...entry, limits: { minC, maxC } });
    return { ...world, stored: { ...stored, config: { ...stored.config, rooms } } };
  }

  describe("tick (knob past a limit)", () => {
    describe("With a valve knob turned to 28 in a room limited to 17–24", () => {
      const world = hear(limitedTo(equalWorld(), 17, 24), { system_mode: "heat", setpoint: 28 });
      const first = tick(world);
      it("adopts an override with target 24 and origin valve", () => {
        expect(savedState(first).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 24,
          origin: { source: "valve", valveId: V },
        });
      });
      it("publishes setpoint 24 to that valve after the settle", () => {
        expect(thermostatWrites(first.effects, V)).toEqual([]);
        const settled = tick(next(world, first, THERMOSTAT_SETTLE_MS));
        expect(publishes(thermostatWrites(settled.effects, V))).toEqual([
          expect.objectContaining({ setpoint: 24 }),
        ]);
      });
    });
  });

  describe("tick (limits tightened)", () => {
    describe("With an override at 26 in force and limits 17–24 newly configured", () => {
      const base = equalWorld();
      const override = overrideAt(base, MINUTE_MS, { target: 26 });
      const result = tick(limitedTo(withThermostat(base, override), 17, 24));
      it("keeps the override with target 24, its origin and endsAt unchanged", () => {
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual({ ...override, target: 24 });
      });
    });

    describe("With an override at 26 the valve shows, limits 17–24 newly configured, and the valve still at 26 after THERMOSTAT_SETTLE_MS", () => {
      const base = confirmedAt(withValues(equalWorld(), { system_mode: "heat", setpoint: 26 }), {
        mode: "heat",
        setpoint: 26,
        scheduled: false,
      });
      const override = overrideAt(base, HOUR_MS, { target: 26 });
      const world = limitedTo(withThermostat(base, override), 17, 24);
      const first = tick(world);
      const still = hear(next(world, first, THERMOSTAT_SETTLE_MS), {
        system_mode: "heat",
        setpoint: 26,
      });
      const second = tick(still);
      it("keeps the override at 24 with its origin and endsAt (the clamp is no person's change)", () => {
        expect(publishes(thermostatWrites(first.effects, V))).toEqual([
          expect.objectContaining({ setpoint: 24 }),
        ]);
        expect(stateAfter(second).rooms.get(BUILDER_ROOM)).toEqual({ ...override, target: 24 });
      });
    });

    describe("With a Boost override at 33 in force and the valves' range narrowed to 5–30 by a TRV-ZBT", () => {
      const base = pairWorld();
      const boost = overrideAt(base, MINUTE_MS, { target: 33, preset: "boost" });
      it("holds the override at 30, its preset, origin and endsAt kept", () => {
        expect(stateAfter(tick(withThermostat(base, boost))).rooms.get(BUILDER_ROOM)).toEqual({
          ...boost,
          target: 30,
        });
      });
    });

    describe("With heat pressed in a room limited to 17–24 whose schedule is at 16", () => {
      const world = settled(withWeekDay(limitedTo(equalWorld(), 17, 24), points("00:00/16")));
      const [save] = thermostatCommand(
        world,
        BUILDER_ROOM,
        { kind: "heat" },
        { source: "climate", valveId: undefined },
      );
      if (save?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
      const commanded = { ...world, thermostats: save.state };
      const first = tick(commanded);
      const second = tick(next(commanded, first, THERMOSTAT_SETTLE_MS));
      it("the target is 17 and stays 17 over two ticks", () => {
        expect(save.state.rooms.get(BUILDER_ROOM)).toMatchObject({ target: 17 });
        expect(stateAfter(first).rooms.get(BUILDER_ROOM)).toMatchObject({ target: 17 });
        expect(stateAfter(second).rooms.get(BUILDER_ROOM)).toMatchObject({ target: 17 });
      });
    });

    describe("With a Boost override at 28 in force and limits 17–24", () => {
      const base = equalWorld();
      const boost = overrideAt(base, MINUTE_MS, { target: 28, preset: "boost" });
      const world = limitedTo(withThermostat(base, boost), 17, 24);
      it("keeps the override at 28 (presets are held to the valves' range only)", () => {
        expect(stateAfter(tick(world)).rooms.get(BUILDER_ROOM)).toEqual(boost);
      });
    });
  });

  describe("roomStatus", () => {
    describe("With limits 17–24", () => {
      it("reports limits { min: 17, max: 24 }", () => {
        const room = tick(limitedTo(equalWorld(), 17, 24)).rooms.get(BUILDER_ROOM);
        expect(room?.limits).toEqual({ min: 17, max: 24 });
      });
    });
  });

  // Longest override (plan 5a, Task 4) ---------------------------------------------------------

  /** The world with the builder room's entry changed by `fields`. */
  function withEntry(world: World, fields: Partial<RoomEntry>): World {
    const stored = storedOf(world);
    const rooms = new Map(stored.config.rooms);
    const entry = rooms.get(BUILDER_ROOM);
    if (entry === undefined) throw new Error("the builder room has no entry");
    rooms.set(BUILDER_ROOM, { ...entry, ...fields });
    return { ...world, stored: { ...stored, config: { ...stored.config, rooms } } };
  }

  describe("tick (cap lowered)", () => {
    describe("With a manual override since 6 h and the cap newly set to 4 h", () => {
      const base = equalWorld();
      const override = overrideAt(base, 6 * HOUR_MS, { rule: "manual", endsAt: undefined });
      const result = tick(
        withEntry(withThermostat(base, override), { overrideMaxMs: 4 * HOUR_MS }),
      );
      it("ends the override and returns the room to its schedule", () => {
        expect(savedState(result).rooms.has(BUILDER_ROOM)).toBe(false);
        expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual({ kind: "schedule" });
      });
    });

    describe("With a manual off since 6 h and the cap newly set to 4 h", () => {
      const base = equalWorld();
      const off = overrideAt(base, 6 * HOUR_MS, { kind: "off", rule: "manual", endsAt: undefined });
      const result = tick(withEntry(withThermostat(base, off), { overrideMaxMs: 4 * HOUR_MS }));
      it("keeps the room off (the cap is for overrides only)", () => {
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(off);
      });
    });

    describe("With a manual override since 1 h and a 4 h cap", () => {
      const base = equalWorld();
      const override = overrideAt(base, HOUR_MS, { rule: "manual", endsAt: undefined });
      const result = tick(
        withEntry(withThermostat(base, override), { overrideMaxMs: 4 * HOUR_MS }),
      );
      it("keeps the override as saved", () => {
        expect(stateAfter(result).rooms.get(BUILDER_ROOM)).toEqual(override);
      });
      it("shows the override ending 4 h after its start in the room's status", () => {
        expect(result.rooms.get(BUILDER_ROOM)?.thermostat).toEqual({
          ...override,
          endsAt: override.kind === "override" ? override.since + 4 * HOUR_MS : undefined,
        });
      });
    });
  });

  describe("tick (knob)", () => {
    describe("With a knob change, room rule manual, cap 8 h", () => {
      const world = withEntry(equalWorld(), { overrideEnd: "manual", overrideMaxMs: 8 * HOUR_MS });
      const result = tick(hear(world, { system_mode: "heat", setpoint: 23 }));
      it("adopts an override ending 8 h after the change", () => {
        expect(savedState(result).rooms.get(BUILDER_ROOM)).toMatchObject({
          kind: "override",
          target: 23,
          rule: "manual",
          endsAt: nowOf(world) + 8 * HOUR_MS,
          since: nowOf(world),
        });
      });
    });

    describe("With a knob turned off, room rule manual, cap 8 h", () => {
      const world = withEntry(equalWorld(), { overrideEnd: "manual", overrideMaxMs: 8 * HOUR_MS });
      const result = tick(hear(world, { system_mode: "off" }));
      it("adopts off with endsAt undefined (a room turned off stays off)", () => {
        const saved = savedState(result).rooms.get(BUILDER_ROOM);
        expect(saved).toMatchObject({ kind: "off", rule: "manual" });
        expect(saved?.kind === "off" && saved.endsAt).toBeUndefined();
      });
    });
  });
});

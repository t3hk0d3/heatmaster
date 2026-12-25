import fc from "fast-check";
import { configToRaw, findProfile, reconcile } from "../../src/index.ts";
import { Z2M_DAY_PAYLOAD, Z2M_KEYS } from "../../src/profiles/sonoff-codec.ts";
import { makeConfig, membershipOf, weekOf } from "../builders.ts";
import {
  HOUR_MS,
  MINUTE_MS,
  SIM_PUSH_SERVICE,
  STEP_MS,
  createSimDriver,
  simHeatEntity,
  simRoom,
  valveIdOf,
} from "./driver.ts";
import { reported } from "./valve.ts";
import type { HeatNet, OutputFault, SimDriver, SimSetup, LoggedEffect } from "./driver.ts";
import type {
  AreaMembership,
  ChildLockPolicy,
  Config,
  ForcedUntil,
  HeatNetwork,
  HouseChoice,
  Ledger,
  PresetName,
  Room,
  Schedule,
  SeasonChoice,
  SeasonStart,
  SetPoint,
  SettingKey,
  SettingValue,
  TickResult,
  ValveExpectation,
  World,
} from "../../src/index.ts";
import type { Fate, PersonChange, SelectValue, ValveRequest, ValveTruth } from "./valve.ts";

// The world the plans run in ----------------------------------------------------------------------

/** One TRVZB (slot 0) and one TRV-ZBT (slot 1). */
export type Slot = 0 | 1;
export const SLOTS: readonly Slot[] = [0, 1];
export const VALVE_IDS: readonly [string, string] = [valveIdOf(1), valveIdOf(2)];
export const MODELS = ["trvzb", "trv_zbt"] as const;

/** The rooms a valve can be placed in: `a` and `b` have a sensor each, `c` has none. */
export type RoomName = "a" | "b" | "c";
export const ROOM_NAMES: readonly RoomName[] = ["a", "b", "c"];
export type ScheduleName = "default" | "alt";

/** The longest a late write waits: inside the release hold, as Task 2 checks. */
export const LATE_LIMIT_MS = 10 * MINUTE_MS;
/**
 * The longest a mode or setpoint write waits while the valve is awake, so it lands within the
 * next step and under `SENT_RETIRE_MS` (real echoes take at most 15.8 s, M2, M14). A later one is
 * a known limit of the plan, not a fault the properties cover.
 */
export const THERMOSTAT_LATE_LIMIT_MS = 25 * 1000;
/** The farthest a valve's clock runs from the house's in the plans (M8 saw 40 s). */
export const CLOCK_OFFSET_LIMIT_MS = 90 * 1000;

export function sensorOf(room: RoomName): string {
  return `ha:sensor.${room}`;
}

/** The house's two presence trackers (tracker 0 and tracker 1); both home at the start. */
export type Tracker = 0 | 1;
export const TRACKER_REFS: readonly [string, string] = ["ha:person.one", "ha:person.two"];
/** The Vacation °C of the `alt` schedule's own target. */
export const ALT_VACATION_CELSIUS = 12;

function point(time: string, preset: PresetName | number): SetPoint {
  return {
    time: Temporal.PlainTime.from(time),
    preset: typeof preset === "string" ? preset : undefined,
    temperature: typeof preset === "number" ? preset : undefined,
  };
}

/** Three weeks of the same day each; the second and third use fewer and more set points. */
const VARIANTS: readonly (readonly SetPoint[])[] = [
  [point("00:00", "eco"), point("06:30", "comfort"), point("22:00", "eco")],
  [
    point("00:00", "eco"),
    point("05:00", "comfort"),
    point("09:00", 18),
    point("17:00", "comfort"),
    point("23:00", "eco"),
  ],
  [point("00:00", 16), point("07:00", 21)],
];

export type Variant = 0 | 1 | 2;
export type Placement = readonly [RoomName | null, RoomName | null];

/**
 * The seasons of the plans: Autumn/Spring from 10 November, Winter from 17 November. A plan starts
 * on Monday 16 November at noon (`SIM_START_MS`), so every plan that runs past Tuesday 17 November
 * 00:00 crosses a change; every quiesce does.
 */
export const SIM_SEASON_STARTS: readonly SeasonStart[] = [
  { from: Temporal.PlainMonthDay.from("11-10"), season: "autumn_spring" },
  { from: Temporal.PlainMonthDay.from("11-17"), season: "winter" },
];

/**
 * A schedule of the variant `v`: Autumn/Spring runs its default week, `VARIANTS[v]`; Winter its own
 * week, the next variant; Summer its own week, the one after, or `off` with `summerOff` (the
 * season hold). So the three seasons differ on every day, and a forced season changes every slot
 * that holds another season's day. In the house modes `default` follows both; `alt` ignores Away
 * and sets its own Vacation target, `ALT_VACATION_CELSIUS`.
 */
function scheduleOf(
  id: ScheduleName,
  variant: Variant,
  childLock: ChildLockPolicy | undefined,
  summerOff = false,
): Schedule {
  const week = (shift: number) => weekOf(VARIANTS[(variant + shift) % VARIANTS.length] ?? []);
  return {
    id,
    name: id,
    defaultWeek: week(0),
    seasons: {
      autumn_spring: { kind: "default" },
      winter: { kind: "week", week: week(1) },
      summer: summerOff ? { kind: "off" } : { kind: "week", week: week(2) },
    },
    houseModes:
      id === "alt"
        ? {
            away: { kind: "ignore" },
            vacation: {
              kind: "target",
              target: { kind: "celsius", celsius: ALT_VACATION_CELSIUS },
            },
          }
        : {},
    childLock,
  };
}

// Fault plans ----------------------------------------------------------------------------------------

export type PersonKind =
  | Readonly<{ what: "mode"; mode: "off" | "auto" | "heat" }>
  | Readonly<{ what: "setpoint"; celsius: number }>
  | Readonly<{ what: "select"; select: "local_temperature" | "remote_temperature" }>
  | Readonly<{ what: "group"; group: 1 | 2 | 3 }>
  | Readonly<{ what: "days" }>;

export type Fault =
  | Readonly<{ k: "wait"; seconds: number }>
  | Readonly<{
      k: "fate";
      valve: Slot;
      on: "write" | "read" | "any";
      fate: "lose" | "queue" | "late";
      delaySeconds: number;
      count: number;
    }>
  | Readonly<{ k: "sleep"; valve: Slot }>
  | Readonly<{ k: "wake"; valve: Slot }>
  | Readonly<{ k: "bridgeRestart" }>
  | Readonly<{ k: "replay" }>
  | Readonly<{ k: "restart" }>
  | Readonly<{ k: "crash"; after: number }>
  | Readonly<{ k: "link"; name: "z2m" | "ha"; up: boolean }>
  | Readonly<{ k: "person"; valve: Slot; change: PersonKind }>
  | Readonly<{ k: "knob"; valve: Slot; clicks: number }>
  | Readonly<{ k: "button"; valve: Slot }>
  | Readonly<{
      k: "compete";
      valve: Slot;
      what: "select" | "group" | "days";
      seconds: number;
    }>
  | Readonly<{ k: "place"; valve: Slot; room: RoomName | null }>
  | Readonly<{ k: "edit"; schedule: ScheduleName; variant: Variant }>
  | Readonly<{ k: "force"; season: SeasonChoice }>
  | Readonly<{ k: "hold"; on: boolean }>
  | Readonly<{
      k: "loseStore";
      config: "keep" | "lost" | "corrupt";
      ledger: "keep" | "lost" | "corrupt";
    }>
  | Readonly<{ k: "importCopy" }>
  | Readonly<{ k: "swap"; valve: Slot }>
  | Readonly<{ k: "rejoin"; valve: Slot }>
  /** A person sets the valve's child lock to `UNLOCK` through Zigbee2MQTT. */
  | Readonly<{ k: "unlock"; valve: Slot }>
  | Readonly<{ k: "sensor"; room: "a" | "b"; delta: number }>
  | Readonly<{ k: "presence"; tracker: Tracker; state: "home" | "not_home" | "unavailable" }>
  | Readonly<{ k: "house"; choice: HouseChoice; until?: ForcedUntil }>
  | Readonly<{ k: "vacation"; fromMin: number; lengthMin: number }>
  /** A network's output entity gets a fault (`OutputFault`), or loses it (`ok`). */
  | Readonly<{ k: "output"; net: HeatNet; how: OutputFault }>
  /** A person switches a network's output entity in Home Assistant. */
  | Readonly<{ k: "outputHand"; net: HeatNet; on: boolean }>
  /** A network armed or disarmed through the arm route (`withHeatNetworkArmed`). */
  | Readonly<{ k: "arm"; net: HeatNet; armed: boolean }>
  /**
   * A config apply that puts a valve in a network by its own entry, or removes the entry (`null`:
   * the house default, `a`).
   */
  | Readonly<{ k: "member"; valve: Slot; net: HeatNet | null }>
  /** A config apply that deletes network `b`, refused while `b` is armed (D32). */
  | Readonly<{ k: "dropNetwork"; net: "b" }>
  /** A room's sensor and the valves placed in it read `celsius`. */
  | Readonly<{ k: "cold"; room: "a" | "b"; celsius: number }>;

/** What the two valves hold when Heatmaster first meets them. */
export type Initial = Readonly<{
  trvzbSelect: SelectValue;
  zbtSelect: SelectValue;
  zbtGroup: 1 | 2 | 3;
  /** The configured temperature write interval, in minutes (1 to 60). */
  intervalMin: number;
  /** How far each valve's clock runs from the house's, in ms (TRVZB, TRV-ZBT). */
  offsets: readonly [number, number];
  /** Each valve's child lock (TRVZB, TRV-ZBT); both `UNLOCK` by default. */
  childLocks?: readonly [ValveTruth["childLock"], ValveTruth["childLock"]];
  /** The heat networks the plan runs with (`ModelOptions.heatNetworks`); none by default. */
  heat?: HeatNetworksOption;
}>;

/** A knob turned after quiesce, for P-one. */
export type Turn = Readonly<{ valve: Slot; clicks: number }>;

/** `turn`: a knob turned once the plan is over and quiesced (P-one); none in hand-made plans. */
export type FaultPlan = Readonly<{ initial: Initial; steps: readonly Fault[]; turn?: Turn }>;

/**
 * Which faults a plan draws from: `all`; `own`, without anything a person does at a valve, a
 * competing writer or a battery swap (P-own); `keep`, an `own` prefix, one knob turn or button
 * press, then faults that neither touch a valve by hand nor change rooms or stores (P-keep);
 * `house`, every fault but a request's fate and a competing writer, and as often a tracker's change
 * followed by a wait of 10 or 40 min, so that Away starts and ends (house.writes); `lock`, every
 * fault and an unlock in Zigbee2MQTT, with more of what moves a lock, and valves that start locked
 * or not (the child lock); `heat`, every fault but a competing writer, and the heat faults
 * (`HEAT_FAULTS`), over the heat networks of `Initial.heat` (plan 4a); `stay`, a vacation of a few
 * hours, a Home until cleared set while it runs, a few faults that neither force a mode nor plan a
 * vacation, and a wait past its end (H24). Only `lock` draws unlocks and locked valves, so that the
 * other plans keep every knob turn; only `heat` draws heat faults.
 */
export type Subset = "all" | "own" | "keep" | "house" | "lock" | "heat" | "stay";

/** Faults the `house` subset leaves out: a request's fate and a competing writer. */
const NOT_HOUSE: ReadonlySet<Fault["k"]> = new Set(["fate", "compete"]);

/** Faults that a person makes at a valve. */
export const BY_HAND: ReadonlySet<Fault["k"]> = new Set(["knob", "button", "person"]);
/** Faults on the heat networks and their outputs, and a cold room: only the `heat` plans draw them. */
export const HEAT_FAULTS: ReadonlySet<Fault["k"]> = new Set([
  "output",
  "outputHand",
  "arm",
  "member",
  "dropNetwork",
  "cold",
]);
/** Kinds of fault P-own leaves out. */
export const NOT_OWN: ReadonlySet<Fault["k"]> = new Set([
  ...BY_HAND,
  "compete",
  "swap",
  "unlock",
  ...HEAT_FAULTS,
]);

/**
 * A fault P-own covers. That includes a lost, late or queued day write to the TRV-ZBT: its days
 * are read back (plan 3c), so a day that did not land stays unconfirmed and is asked for and
 * written again.
 */
export function ownFault(fault: Fault): boolean {
  return !NOT_OWN.has(fault.k);
}

/**
 * One schedule (day) write to the TRV-ZBT: `week` the days it carried, as a text; `missed` when a
 * fault lost, delayed or queued it; `afterRelease` when the valve's expectation was dropped (it was
 * released, or otherwise not managed) since the write before it.
 */
export type ZbtWeekWrite = Readonly<{ week: string; missed: boolean; afterRelease: boolean }>;

/**
 * Writes of two or more different weeks to the TRV-ZBT missed in a row, with none landing between
 * them: the valve may then still run a week older than the one written before the last. While its
 * days were write-only (before plan 3c) one of its points could be adopted; the plans that pin it
 * use this as their precondition.
 */
export function weeksMissedInRow(writes: readonly ZbtWeekWrite[]): boolean {
  let missed = new Set<string>();
  for (const w of writes) {
    if (!w.missed) missed = new Set();
    else missed.add(w.week);
    if (missed.size >= 2) return true;
  }
  return false;
}

/**
 * The first schedule write to the TRV-ZBT after it was released and managed again missed: it is
 * taken over like a join, with no record of the weeks written before the release. While its days
 * were write-only a point of the week it still ran could be adopted; a plan pins it.
 */
export function weekMissedAfterRelease(writes: readonly ZbtWeekWrite[]): boolean {
  return writes.some((w) => w.missed && w.afterRelease);
}

/**
 * A valve's expectation, last seen for one room while a thermostat write to it was unconfirmed
 * (`sent` not empty), is next seen for another room: the valve moved while the write was in
 * flight. The new room takes it over with nothing sent (R3), so the write landing there is taken
 * for a person's change: the room thermostat spec's known limit "a Heatmaster write that lands
 * more than a minute late may be taken for a person's change", widened by plan 3b's window writes
 * (ruling T6-P-own). `before` holds each valve's last seen expectation; `after` the current ones.
 */
export function writeMovedInFlight(
  before: ReadonlyMap<string, ValveExpectation>,
  after: ReadonlyMap<string, ValveExpectation>,
): boolean {
  for (const [valveId, now] of after) {
    const last = before.get(valveId);
    if (last !== undefined && last.roomId !== now.roomId && last.sent.length > 0) return true;
  }
  return false;
}

/**
 * Kinds of fault P-keep leaves out after the turn: those P-own leaves out (a competing writer or a
 * battery swap moves a TRV-ZBT to another group, whose points it then takes), and those that
 * change rooms or stores.
 */
export const NOT_KEPT: ReadonlySet<Fault["k"]> = new Set([
  ...NOT_OWN,
  "place",
  "loseStore",
  "importCopy",
]);

const slot: fc.Arbitrary<Slot> = fc.constantFrom<Slot>(0, 1);
const net: fc.Arbitrary<HeatNet> = fc.constantFrom<HeatNet>("a", "b");
const room: fc.Arbitrary<RoomName | null> = fc.constantFrom<RoomName | null>("a", "b", "c", null);

const initial: fc.Arbitrary<Initial> = fc.record({
  trvzbSelect: fc.constantFrom<SelectValue>("local_temperature", "remote_temperature"),
  zbtSelect: fc.constantFrom<SelectValue>("local_temperature", "remote_temperature"),
  zbtGroup: fc.constantFrom<1 | 2 | 3>(1, 2, 3),
  intervalMin: fc.constantFrom(1, 5, 5, 10, 30, 60),
  offsets: fc
    .tuple(
      fc.integer({ min: -CLOCK_OFFSET_LIMIT_MS / 1000, max: CLOCK_OFFSET_LIMIT_MS / 1000 }),
      fc.integer({ min: -CLOCK_OFFSET_LIMIT_MS / 1000, max: CLOCK_OFFSET_LIMIT_MS / 1000 }),
    )
    .map(([a, b]): readonly [number, number] => [a * 1000, b * 1000]),
});

/** Clicks of a knob turn: mostly a few up or down, now and then far enough to turn a TRVZB off. */
const clicks: fc.Arbitrary<number> = fc.oneof(
  { weight: 8, arbitrary: fc.integer({ min: 1, max: 12 }) },
  { weight: 4, arbitrary: fc.integer({ min: -12, max: -1 }) },
  { weight: 1, arbitrary: fc.constant(-30) },
);

const turnFault: fc.Arbitrary<Fault> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({ valve: slot, clicks }).map((r): Fault => ({ k: "knob", ...r })),
  },
  { weight: 1, arbitrary: fc.constant<Fault>({ k: "button", valve: 1 }) },
);

const person: fc.Arbitrary<PersonKind> = fc.oneof(
  fc
    .constantFrom<"off" | "auto" | "heat">("auto", "heat", "off")
    .map((mode): PersonKind => ({ what: "mode", mode })),
  fc.integer({ min: 10, max: 50 }).map((n): PersonKind => ({ what: "setpoint", celsius: n / 2 })),
  fc
    .constantFrom<"local_temperature" | "remote_temperature">(
      "local_temperature",
      "remote_temperature",
    )
    .map((select): PersonKind => ({ what: "select", select })),
  fc.constantFrom<1 | 2 | 3>(1, 2, 3).map((group): PersonKind => ({ what: "group", group })),
  fc.constant<PersonKind>({ what: "days" }),
);

const seconds = fc.constantFrom(30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 14400);

const childLock = fc.constantFrom<ValveTruth["childLock"]>("LOCK", "UNLOCK");
const lockInitial: fc.Arbitrary<Initial> = fc
  .tuple(initial, fc.tuple(childLock, childLock))
  .map(([start, childLocks]) => ({ ...start, childLocks }));

/** A house mode forced by the setting's rule, as Home Assistant does, or by one sent with it (H24). */
const forcedMode: fc.Arbitrary<Fault> = fc
  .record({
    choice: fc.constantFrom<HouseChoice>("home", "away", "vacation"),
    rule: fc.constantFrom<ForcedUntil | "setting">("setting", "change", "cleared", "cleared"),
  })
  .map(({ choice, rule }): Fault =>
    rule === "setting" ? { k: "house", choice } : { k: "house", choice, until: rule },
  );

/**
 * What the `lock` plans draw more of: an unlock, a rejoin, a valve changing rooms, and a forced
 * house mode, which may last until quiesce.
 */
const lockFault: fc.Arbitrary<Fault> = fc.oneof(
  slot.map((valve): Fault => ({ k: "unlock", valve })),
  slot.map((valve): Fault => ({ k: "rejoin", valve })),
  fc.record({ valve: slot, room }).map((r): Fault => ({ k: "place", ...r })),
  forcedMode,
);

/** Mostly armed: a network that is not armed sends no command. */
const mostlyArmed: fc.Arbitrary<boolean> = fc.oneof(
  { weight: 3, arbitrary: fc.constant(true) },
  { weight: 1, arbitrary: fc.constant(false) },
);

/** The start of a `heat` plan: both networks, each armed or not, `b`'s output inverted or not. */
const heatInitial: fc.Arbitrary<Initial> = fc
  .tuple(initial, mostlyArmed, mostlyArmed, fc.boolean())
  .map(([start, a, b, invertB]) => ({ ...start, heat: { armed: { a, b }, invertB } }));

/** A room's temperature for `cold`: as often below the frost floor or near it as above. */
const coldCelsius: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 3, max: 6 }),
  fc.integer({ min: 7, max: 22 }),
);

/** The heat faults (`HEAT_FAULTS`), with their weights among `faultArbitrary`'s. */
const heatFaults: readonly fc.WeightedArbitrary<Fault>[] = [
  {
    weight: 3,
    arbitrary: fc
      .record({ net, how: fc.constantFrom<OutputFault>("ok", "ok", "ignore", "unavailable") })
      .map((r): Fault => ({ k: "output", ...r })),
  },
  {
    weight: 3,
    arbitrary: fc.record({ net, on: fc.boolean() }).map((r): Fault => ({ k: "outputHand", ...r })),
  },
  {
    weight: 3,
    arbitrary: fc.record({ net, armed: fc.boolean() }).map((r): Fault => ({ k: "arm", ...r })),
  },
  {
    weight: 3,
    arbitrary: fc
      .record({ valve: slot, net: fc.constantFrom<HeatNet | null>("a", "b", null) })
      .map((r): Fault => ({ k: "member", ...r })),
  },
  { weight: 1, arbitrary: fc.constant<Fault>({ k: "dropNetwork", net: "b" }) },
  {
    weight: 6,
    arbitrary: fc
      .record({ room: fc.constantFrom<"a" | "b">("a", "b"), celsius: coldCelsius })
      .map((r): Fault => ({ k: "cold", ...r })),
  },
];

/** A tracker coming home, leaving, or no longer reporting. */
const presenceFault: fc.Arbitrary<Fault> = fc
  .record({
    tracker: fc.constantFrom<Tracker>(0, 1),
    state: fc.constantFrom<"home" | "not_home" | "unavailable">(
      "home",
      "home",
      "not_home",
      "not_home",
      "unavailable",
    ),
  })
  .map((r): Fault => ({ k: "presence", ...r }));

/** A tracker's change, then long enough for Away to start (its 30 min delay) or not. */
const presenceSettled: fc.Arbitrary<Fault[]> = fc
  .tuple(presenceFault, fc.constantFrom(600, 2400))
  .map(([fault, s]): Fault[] => [fault, { k: "wait", seconds: s }]);

/** The faults of the plans; the heat faults (`heatFaults`) too when `heat` is set. */
function faultArbitrary(crashy: boolean, heat = false): fc.Arbitrary<Fault> {
  const weight = (normal: number, heavy: number): number => (crashy ? heavy : normal);
  const faults: fc.WeightedArbitrary<Fault>[] = [
    {
      weight: 3,
      arbitrary: fc.record({ valve: slot, clicks }).map((r): Fault => ({ k: "knob", ...r })),
    },
    { weight: 1, arbitrary: fc.constant<Fault>({ k: "button", valve: 1 }) },
    { weight: 12, arbitrary: seconds.map((s): Fault => ({ k: "wait", seconds: s })) },
    {
      weight: 6,
      arbitrary: fc
        .record({
          valve: slot,
          on: fc.constantFrom<"write" | "read" | "any">("any", "write", "read"),
          fate: fc.constantFrom<"lose" | "queue" | "late">("lose", "queue", "late"),
          delaySeconds: fc.integer({ min: 0, max: LATE_LIMIT_MS / 1000 }),
          count: fc.integer({ min: 1, max: 8 }),
        })
        .map((r): Fault => ({ k: "fate", ...r })),
    },
    { weight: 3, arbitrary: slot.map((valve): Fault => ({ k: "sleep", valve })) },
    { weight: 3, arbitrary: slot.map((valve): Fault => ({ k: "wake", valve })) },
    { weight: 2, arbitrary: fc.constant<Fault>({ k: "bridgeRestart" }) },
    { weight: 2, arbitrary: fc.constant<Fault>({ k: "replay" }) },
    { weight: weight(2, 8), arbitrary: fc.constant<Fault>({ k: "restart" }) },
    {
      weight: weight(2, 8),
      arbitrary: fc.integer({ min: 1, max: 6 }).map((after): Fault => ({ k: "crash", after })),
    },
    {
      weight: 3,
      arbitrary: fc
        .record({ name: fc.constantFrom<"z2m" | "ha">("z2m", "ha"), up: fc.boolean() })
        .map((r): Fault => ({ k: "link", ...r })),
    },
    {
      weight: 5,
      arbitrary: fc
        .record({ valve: slot, change: person })
        .map((r): Fault => ({ k: "person", ...r })),
    },
    {
      weight: 3,
      arbitrary: fc
        .record({
          valve: slot,
          what: fc.constantFrom<"select" | "group" | "days">("select", "group", "days"),
          seconds: fc.constantFrom(600, 1800, 7200),
        })
        .map((r): Fault => ({ k: "compete", ...r })),
    },
    {
      weight: 12,
      arbitrary: fc.record({ valve: slot, room }).map((r): Fault => ({ k: "place", ...r })),
    },
    {
      weight: 3,
      arbitrary: fc
        .record({
          schedule: fc.constantFrom<ScheduleName>("default", "alt"),
          variant: fc.constantFrom<Variant>(0, 1, 2),
        })
        .map((r): Fault => ({ k: "edit", ...r })),
    },
    {
      weight: 2,
      arbitrary: fc
        .constantFrom<SeasonChoice>("winter", "autumn_spring", "summer", "auto")
        .map((season): Fault => ({ k: "force", season })),
    },
    { weight: 1, arbitrary: fc.boolean().map((on): Fault => ({ k: "hold", on })) },
    {
      weight: 1,
      arbitrary: fc
        .record({
          config: fc.constantFrom<"keep" | "lost" | "corrupt">("keep", "keep", "lost", "corrupt"),
          ledger: fc.constantFrom<"keep" | "lost" | "corrupt">("keep", "keep", "lost", "corrupt"),
        })
        .map((r): Fault => ({ k: "loseStore", ...r })),
    },
    { weight: 3, arbitrary: fc.constant<Fault>({ k: "importCopy" }) },
    { weight: 1, arbitrary: slot.map((valve): Fault => ({ k: "swap", valve })) },
    { weight: 2, arbitrary: slot.map((valve): Fault => ({ k: "rejoin", valve })) },
    {
      weight: 6,
      arbitrary: fc
        .record({
          room: fc.constantFrom<"a" | "b">("a", "b"),
          delta: fc.constantFrom(-2, -0.5, -0.1, 0.1, 0.3, 1, 2),
        })
        .map((r): Fault => ({ k: "sensor", ...r })),
    },
    { weight: 12, arbitrary: presenceFault },
    {
      weight: 2,
      arbitrary: fc.oneof(
        { weight: 1, arbitrary: fc.constant<Fault>({ k: "house", choice: "auto" }) },
        { weight: 3, arbitrary: forcedMode },
      ),
    },
    {
      weight: 2,
      arbitrary: fc
        .record({
          fromMin: fc.constantFrom(-30, 0, 20, 90, 600, 1440, 4320),
          lengthMin: fc.constantFrom(30, 120, 720, 1440, 2880, 10080),
        })
        .map((r): Fault => ({ k: "vacation", ...r })),
    },
  ];
  return fc.oneof(...faults, ...(heat ? heatFaults : []));
}

/**
 * A fast-check arbitrary of fault plans over `subset` (`all` by default), each with a knob turn
 * for after quiesce. `crashy` makes crashes and restarts frequent, for the crash-safety
 * properties.
 */
export function faultPlan(
  options: Readonly<{ crashy?: boolean; subset?: Subset }> = {},
): fc.Arbitrary<FaultPlan> {
  const crashy = options.crashy === true;
  const turn = fc.record({ valve: slot, clicks });
  const steps = (covered: (fault: Fault) => boolean, min: number, max: number, heat = false) =>
    fc.array(faultArbitrary(crashy, heat).filter(covered), {
      minLength: min,
      maxLength: max,
      size: "large",
    });
  switch (options.subset ?? "all") {
    case "all":
      return fc.record({ initial, steps: steps(() => true, 4, 40), turn });
    case "own":
      return fc.record({ initial, steps: steps(ownFault, 4, 40), turn });
    case "house": {
      const other = faultArbitrary(crashy)
        .filter((f) => !NOT_HOUSE.has(f.k))
        .map((f): Fault[] => [f]);
      const houseSteps = fc
        .array(fc.oneof(other, presenceSettled), { minLength: 3, maxLength: 24, size: "large" })
        .map((groups) => groups.flat());
      return fc.record({ initial, steps: houseSteps, turn });
    }
    case "lock": {
      const other = faultArbitrary(crashy).map((f): Fault[] => [f]);
      const lockSteps = fc
        .array(
          fc.oneof(
            { weight: 8, arbitrary: other },
            { weight: 1, arbitrary: presenceSettled },
            { weight: 2, arbitrary: lockFault.map((f): Fault[] => [f]) },
          ),
          { minLength: 4, maxLength: 40, size: "large" },
        )
        .map((groups) => groups.flat());
      return fc.record({ initial: lockInitial, steps: lockSteps });
    }
    case "heat":
      return fc.record({
        initial: heatInitial,
        steps: steps((fault) => fault.k !== "compete", 4, 40, true),
      });
    case "stay": {
      const other = faultArbitrary(crashy)
        .filter((f) => f.k !== "house" && f.k !== "vacation")
        .map((f): Fault[] => [f]);
      return fc
        .record({
          initial,
          fromMin: fc.constantFrom(-30, 0, 20),
          lengthMin: fc.constantFrom(60, 120, 240),
          between: fc
            .array(fc.oneof(other, presenceSettled), { maxLength: 6, size: "large" })
            .map((groups) => groups.flat()),
        })
        .map(({ initial: start, fromMin, lengthMin, between }): FaultPlan => ({
          initial: start,
          steps: [
            { k: "vacation", fromMin, lengthMin },
            { k: "wait", seconds: (Math.max(0, fromMin) + 10) * 60 },
            { k: "house", choice: "home", until: "cleared" },
            ...between,
            { k: "wait", seconds: (fromMin + lengthMin) * 60 },
          ],
        }));
    }
    case "keep":
      return fc
        .record({
          initial,
          before: steps(ownFault, 2, 20),
          at: turnFault,
          after: steps((fault) => ownFault(fault) && !NOT_KEPT.has(fault.k), 2, 20),
          turn,
        })
        .map((r): FaultPlan => ({
          initial: r.initial,
          steps: [...r.before, r.at, ...r.after],
          turn: r.turn,
        }));
  }
}

// The rig ----------------------------------------------------------------------------------------

/** A write that carries a mode or a setpoint. */
export function isThermostatRequest(request: ValveRequest): boolean {
  return (
    request.kind === "write" &&
    (request.write.mode !== undefined || request.write.setpoint !== undefined)
  );
}

type FateEntry = Readonly<{
  on: "write" | "read" | "any";
  fate: "lose" | "queue" | "late";
  delayMs: number;
}>;

type Competitor = Readonly<{ what: "select" | "group" | "days"; until: number }>;

interface FaultState {
  fates: [FateEntry[], FateEntry[]];
  /** When the late requests land (at most `LATE_LIMIT_MS` after they were sent). */
  lateAt: [number | undefined, number | undefined];
  /** When the late mode and setpoint writes land, apart: a late day write stays late. */
  thermostatLateAt: [number | undefined, number | undefined];
  competitors: [Competitor | undefined, Competitor | undefined];
  linkDown: boolean;
  haDown: boolean;
  /** The rig's step, so that the observers also see the quiescence. */
  step: ((dtMs: number) => void) | undefined;
  /** The user asks again for a change that a crash cut. */
  retry: (() => void) | undefined;
}

const faultStates = new WeakMap<SimDriver, FaultState>();

/** What a person wrote, or a competing writer set back, to a valve's days. */
const COMPETING_DAY = "00:00/30";

/** One join that Heatmaster accepted: what the cache and the valve held at that moment. */
export type Join = Readonly<{
  valveId: string;
  adoptedAt: number;
  cache: Readonly<Partial<Record<SettingKey, SettingValue | null>>>;
  truth: Readonly<Partial<Record<SettingKey, SettingValue | null>>>;
  originals: Readonly<Partial<Record<SettingKey, SettingValue | null>>>;
}>;

export type StepInfo = Readonly<{
  result: TickResult;
  world: World;
  effects: readonly LoggedEffect[];
  /** The ledger before this step's effects were executed. */
  ledgerBefore: Ledger | undefined;
}>;

/** A knob turn or button press at a valve: when, and what the valve showed right after it. */
export type TurnMade = Readonly<{ at: number; valve: Slot; truth: ValveTruth }>;

/** A fault of the plan, and when the rig applied it. */
export type AppliedFault = Readonly<{ at: number; fault: Fault }>;

/** A config change Heatmaster refused, and when. */
export type Refusal = Readonly<{ at: number; code: string }>;

export type Rig = Readonly<{
  sim: SimDriver;
  /** Every knob turn and button press the plan made, oldest first. */
  turns: readonly TurnMade[];
  /** Every fault the rig applied, oldest first (a wait when it began). */
  applied: readonly AppliedFault[];
  /** Every config change Heatmaster refused, oldest first. */
  refusals: readonly Refusal[];
  /** What the user last asked for: the config the rig submits. */
  model: () => Config;
  joins: readonly Join[];
  /** Runs `fn` after every step. */
  onStep: (fn: (info: StepInfo) => void) => void;
  /** One step: the faults due at its start, then the simulator's step, then the observers. */
  step: (dtMs: number) => void;
  /** Steps until `ms` of simulated time have passed. */
  advance: (ms: number, stepMs?: number) => void;
  apply: (fault: Fault) => void;
  /** The plan: a prelude that joins both valves, then the steps. */
  run: (plan: FaultPlan) => void;
  /** The schedule writes to the TRV-ZBT so far, oldest first. */
  zbtWeekWrites: () => readonly ZbtWeekWrite[];
  /** A valve has moved rooms while a thermostat write to it was in flight (`writeMovedInFlight`). */
  writeMovedInFlight: () => boolean;
}>;

function factorySetup(plan: Initial): SimSetup["valves"] {
  return [
    {
      valveId: VALVE_IDS[0],
      model: "trvzb",
      selfReports: true,
      select: plan.trvzbSelect,
      activeGroup: 1,
      clockOffsetMs: plan.offsets[0],
      childLock: plan.childLocks?.[0] ?? "UNLOCK",
    },
    {
      valveId: VALVE_IDS[1],
      model: "trv_zbt",
      selfReports: true,
      select: plan.zbtSelect,
      activeGroup: plan.zbtGroup,
      clockOffsetMs: plan.offsets[1],
      childLock: plan.childLocks?.[1] ?? "UNLOCK",
    },
  ];
}

/** The rooms `a`, `b` and `c` with the valves the placement puts in them (rooms of no valve too). */
function modelRooms(placement: Placement): readonly Room[] {
  return ROOM_NAMES.map((name) =>
    simRoom(
      name,
      VALVE_IDS.filter((_, i) => placement[i] === name),
      name === "c" ? [] : [sensorOf(name)],
    ),
  ).map((r) => ({ ...r, scheduleId: r.id === "b" ? "alt" : "default" }));
}

/**
 * The heat networks of `modelConfig`. `armed` is how each is stored at the start; an apply ignores
 * the document's arming (D24), so after that only the `arm` fault changes it. `invertB` inverts
 * `b`'s output. `members` and `withoutB` are what the `member` and `dropNetwork` faults ask for:
 * each valve's own entry (slot 1 in `b`, slot 0 none, by default), and `b` deleted.
 */
export type HeatNetworksOption = Readonly<{
  armed: Readonly<{ a: boolean; b: boolean }>;
  invertB?: boolean;
  members?: readonly [HeatNet | null, HeatNet | null];
  withoutB?: boolean;
}>;

/**
 * `childLocks`: the rooms have child-lock policies, room `a` this one; `heatNetworks`: the house
 * has heat networks `a` and `b` (`modelConfig`).
 */
export type ModelOptions = Readonly<{
  childLocks?: Exclude<ChildLockPolicy, "off">;
  heatNetworks?: HeatNetworksOption;
}>;

/** Each valve's own network entry at the start: slot 1 in `b`. */
const START_MEMBERS: readonly [HeatNet | null, HeatNet | null] = [null, "b"];

/**
 * `b`'s own timings, short so that the plans reach its maximum on-time, and with no minimum off
 * time, so that its `max_on` pulse is the shortest one (`HEAT_OUTPUT_MIN_PULSE_MS`, D9); `a` takes
 * the house defaults.
 */
export const SIM_B_TIMING: HeatNetwork["timing"] = {
  minRooms: undefined,
  onDelayMs: 0,
  minOnMs: 2 * MINUTE_MS,
  minOffMs: 0,
  maxOnMs: 30 * MINUTE_MS,
};

/** Network `id`, with one output, `ha:input_boolean.sim_heat_<id>`. */
function simNetwork(
  id: HeatNet,
  armed: boolean,
  invert: boolean,
  timing: HeatNetwork["timing"],
): HeatNetwork {
  return {
    id,
    name: id,
    outputs: [{ entity: `ha:${simHeatEntity(id)}`, invert }],
    armed,
    timing,
  };
}

/** The config with networks `a` (the house default) and `b`, and each valve's own entry. */
function withHeatNetworks(config: Config, heat: HeatNetworksOption): Config {
  const a = simNetwork("a", heat.armed.a, false, {
    minRooms: undefined,
    onDelayMs: undefined,
    minOnMs: undefined,
    minOffMs: undefined,
    maxOnMs: undefined,
  });
  const b = simNetwork("b", heat.armed.b, heat.invertB === true, SIM_B_TIMING);
  const members = heat.members ?? START_MEMBERS;
  const valves = new Map(
    SLOTS.flatMap((s) => {
      const member = members[s];
      return member === null ? [] : [[VALVE_IDS[s], { heatNetwork: member }] as const];
    }),
  );
  return {
    ...config,
    heatNetworks: heat.withoutB === true ? [a] : [a, b],
    valves,
    settings: { ...config.settings, heatNetwork: "a" },
  };
}

/**
 * The document the user asks for: an entry for each of `a`, `b` and `c`, `b` on `alt`, each
 * schedule with its season weeks and house modes (`scheduleOf`), the plans' season starts, and the
 * two trackers (`TRACKER_REFS`) with the default house-mode settings. No level sets a child-lock
 * policy, unless `childLocks` is set: then room `a` is on it and schedule `alt` (room `b`'s) on
 * `when_away`, and room `c` stays on `off`. No heat network is configured, unless `heatNetworks` is
 * set (`withHeatNetworks`): then `a` is the house default with `input_boolean.sim_heat_a`, and `b`
 * holds valve slot 1 by its valve entry, with `input_boolean.sim_heat_b`; and both schedules are
 * `off` in Summer, so that a forced Summer holds the valves (the season hold).
 */
export function modelConfig(
  schedules: Readonly<Record<ScheduleName, Variant>>,
  hold: boolean,
  intervalMs?: number,
  options: ModelOptions = {},
): Config {
  const locks = options.childLocks;
  const heated = options.heatNetworks !== undefined;
  const made = makeConfig({
    rooms: modelRooms([null, null]).map((r): Room =>
      locks !== undefined && r.id === "a" ? { ...r, childLock: locks, childLockSource: "room" } : r,
    ),
    holdWrites: hold,
    schedules: [
      scheduleOf("default", schedules.default, undefined, heated),
      scheduleOf("alt", schedules.alt, locks === undefined ? undefined : "when_away", heated),
    ],
  });
  const seasons = { ...made.settings.seasons, starts: SIM_SEASON_STARTS };
  const houseModes = {
    ...made.settings.houseModes,
    presence: { ...made.settings.houseModes.presence, trackers: TRACKER_REFS },
  };
  const notifications = { ...made.settings.notifications, push: [SIM_PUSH_SERVICE] };
  const seasoned = { ...made, settings: { ...made.settings, seasons, houseModes, notifications } };
  const config =
    options.heatNetworks === undefined
      ? seasoned
      : withHeatNetworks(seasoned, options.heatNetworks);
  return intervalMs === undefined
    ? config
    : { ...config, settings: { ...config.settings, externalWriteIntervalMs: intervalMs } };
}

/** What Home Assistant says for a placement: an area with no valve is no room. */
export function modelMembership(placement: Placement): AreaMembership {
  return membershipOf(modelRooms(placement).filter((r) => r.valves.length > 0));
}

/** The values a binding reads from a payload: the cache's, or what the valve would report. */
function decoded(
  sim: SimDriver,
  slotOf: Slot,
  source: "cache" | "truth",
): Readonly<Partial<Record<SettingKey, SettingValue | null>>> {
  const id = VALVE_IDS[slotOf];
  const valve = sim.valve(id);
  const payload = source === "cache" ? sim.bridge.cache(id) : reported(valve.model, valve.truth());
  return bindingDecode(slotOf, payload);
}

function bindingDecode(
  slotOf: Slot,
  payload: Readonly<Record<string, unknown>>,
): Readonly<Partial<Record<SettingKey, SettingValue | null>>> {
  const found = findProfile(slotOf === 0 ? "TRVZB" : "TRV-ZBT", "z2m");
  if (found === undefined) throw new Error("no profile");
  return found.binding.decode(payload).values;
}

/**
 * The rig for a plan's initial state: both valves in the factory state, Heatmaster just started.
 * Home Assistant has the TRVZB in `a` and the TRV-ZBT in `b`; the config has no schedule yet, so
 * no room is managed until the first document with schedules joins both valves. Later joins are
 * the tick's, as Home Assistant moves the devices. `options` are those of every `modelConfig`.
 */
export function createRig(start: Initial, options: ModelOptions = {}): Rig {
  let placement: [RoomName | null, RoomName | null] = ["a", "b"];
  let schedules: Record<ScheduleName, Variant> = { default: 0, alt: 1 };
  let hold = false;
  /** The heat networks asked for (`ModelOptions.heatNetworks`): the faults change them. */
  let heat = options.heatNetworks;
  const asked = (): ModelOptions =>
    heat === undefined ? options : { ...options, heatNetworks: heat };
  const levels: Record<string, number> = { a: 20, b: 20 };
  const intervalMs = start.intervalMin * MINUTE_MS;
  const config = modelConfig(schedules, hold, intervalMs, options);
  const sim = createSimDriver({
    config: { ...config, schedules: [], defaultScheduleId: undefined, rooms: new Map() },
    membership: modelMembership(placement),
    ledger: { records: new Map(), released: [] },
    valves: factorySetup(start),
    sensors: ROOM_NAMES.filter((n) => n !== "c").map((n) => ({ ref: sensorOf(n), value: 20 })),
    trackers: new Map(TRACKER_REFS.map((ref) => [ref, "home"])),
  });
  const state: FaultState = {
    fates: [[], []],
    lateAt: [undefined, undefined],
    thermostatLateAt: [undefined, undefined],
    competitors: [undefined, undefined],
    linkDown: false,
    haDown: false,
    step: undefined,
    retry: undefined,
  };
  faultStates.set(sim, state);
  /** Per schedule write to the TRV-ZBT, in order (`ZbtWeekWrite`). */
  const zbtWrites: ZbtWeekWrite[] = [];
  /** The TRV-ZBT's expectation was dropped since its last schedule write. */
  let zbtDropped = false;
  /** Each valve's last seen expectation, kept while it has none (`writeMovedInFlight`). */
  const lastExpectations = new Map<string, ValveExpectation>();
  let movedInFlight = false;
  const joins: Join[] = [];
  const turns: TurnMade[] = [];
  const applied: AppliedFault[] = [];
  const refusals: Refusal[] = [];
  let cut = false;
  const observers: ((info: StepInfo) => void)[] = [];

  // A tick joins what its reconcile joins, with what the cache and the valve hold at that moment.
  sim.beforeTick((world) => {
    for (const taken of reconcile(world).joined) {
      const s: Slot = taken.valveId === VALVE_IDS[0] ? 0 : 1;
      joins.push({
        valveId: taken.valveId,
        adoptedAt: world.now.epochMilliseconds,
        cache: decoded(sim, s, "cache"),
        truth: decoded(sim, s, "truth"),
        originals: taken.originals,
      });
    }
  });

  for (const s of SLOTS) {
    const valve = sim.valve(VALVE_IDS[s]);
    valve.setPolicy((request: ValveRequest): Fate | undefined => {
      const list = state.fates[s];
      const i = list.findIndex((f) => f.on === "any" || f.on === request.kind);
      const entry = list[i];
      if (s === 1 && request.kind === "write" && request.write.days !== undefined) {
        zbtWrites.push({
          week: JSON.stringify(request.write.days),
          missed: entry !== undefined,
          afterRelease: zbtDropped,
        });
        zbtDropped = false;
      }
      if (entry === undefined) return undefined;
      list.splice(i, 1);
      // A mode or setpoint write that is late or queued while the valve is awake lands within
      // the next step (THERMOSTAT_LATE_LIMIT_MS); one queued while it sleeps lands at its wake-up,
      // before it speaks.
      if (isThermostatRequest(request) && entry.fate !== "lose" && valve.isAwake()) {
        const due = sim.now() + Math.min(entry.delayMs, THERMOSTAT_LATE_LIMIT_MS);
        state.thermostatLateAt[s] = Math.min(state.thermostatLateAt[s] ?? due, due);
        return "late";
      }
      if (entry.fate === "late" && state.lateAt[s] === undefined) {
        state.lateAt[s] = sim.now() + Math.min(entry.delayMs, LATE_LIMIT_MS);
      }
      return entry.fate;
    });
  }

  /**
   * Asks for the model; true when Heatmaster accepted the change (a crash may still have cut it).
   * The change joins nothing: the next tick does, and `beforeTick` records it.
   */
  const submit = (): boolean => {
    sim.deliver();
    const document = modelConfig(schedules, hold, intervalMs, asked());
    const result = sim.planChange(configToRaw(document));
    if (!result.ok) {
      refusals.push({ at: sim.now(), code: result.refused.code });
      return false;
    }
    // A crash that cut the change leaves the saved revision behind the planned one.
    cut = sim.config().stored?.revision !== result.plan.stored.revision;
    return true;
  };

  /** The change the user asks for, kept only when Heatmaster accepts it. */
  const change = (edit: () => void, undo: () => void): boolean => {
    edit();
    sim.deliver();
    // A refusal is undone; a change that a crash cut stays asked, and is asked again.
    if (submit()) return true;
    undo();
    return false;
  };

  const place = (next: Placement): void => {
    placement = [next[0], next[1]];
    sim.setMembership(modelMembership(next));
  };

  const competitorWrite = (s: Slot, what: "select" | "group" | "days"): void => {
    const id = VALVE_IDS[s];
    const truth = sim.valve(id).truth();
    if (what === "select") {
      if (truth.select !== "local_temperature") {
        sim.personWrites(id, { [Z2M_KEYS.select]: "local_temperature" });
      }
      return;
    }
    if (what === "group") {
      if (s === 1 && truth.activeGroup !== 1) sim.personWrites(id, { [Z2M_KEYS.activeGroup]: "1" });
      return;
    }
    const days = truth.schedules[s === 0 ? 1 : 3];
    if (days !== undefined && days.mon !== COMPETING_DAY) {
      sim.personWrites(id, {
        ...(s === 1 ? { [Z2M_KEYS.editGroup]: "3" } : {}),
        [Z2M_DAY_PAYLOAD.mon]: COMPETING_DAY,
      });
    }
  };

  /** What happens at the start of a step, after the clock moved. */
  const atStart = (): void => {
    const now = sim.now();
    for (const s of SLOTS) {
      const thermostatDue = state.thermostatLateAt[s];
      if (thermostatDue !== undefined && now >= thermostatDue) {
        state.thermostatLateAt[s] = undefined;
        sim.valve(VALVE_IDS[s]).flushLate(now, isThermostatRequest);
      }
      const due = state.lateAt[s];
      if (due !== undefined && now >= due) {
        state.lateAt[s] = undefined;
        sim.valve(VALVE_IDS[s]).flushLate(now);
      }
      const competitor = state.competitors[s];
      if (competitor !== undefined) {
        if (now >= competitor.until) state.competitors[s] = undefined;
        else competitorWrite(s, competitor.what);
      }
    }
  };

  const step = (dtMs: number): void => {
    const ledgerBefore = sim.ledger();
    const logged = sim.log().length;
    sim.atNextStep(atStart);
    const result = sim.step(dtMs);
    const world = sim.tickWorld();
    if (world === undefined) throw new Error("no tick ran");
    if (zbtWrites.length > 0 && sim.thermostats().valves.get(VALVE_IDS[1]) === undefined) {
      zbtDropped = true;
    }
    const expectations = sim.thermostats().valves;
    if (writeMovedInFlight(lastExpectations, expectations)) movedInFlight = true;
    for (const [valveId, expectation] of expectations) lastExpectations.set(valveId, expectation);
    const info: StepInfo = {
      result,
      world,
      effects: sim.log().slice(logged),
      ledgerBefore,
    };
    for (const observer of observers) observer(info);
  };

  state.step = step;
  state.retry = () => {
    if (!cut) return;
    cut = false;
    submit();
  };

  const advance = (ms: number, stepMs = STEP_MS): void => {
    const end = sim.elapsed() + ms;
    while (sim.elapsed() < end) step(Math.min(stepMs, end - sim.elapsed()));
  };

  const personChange = (s: Slot, what: PersonKind): PersonChange => {
    switch (what.what) {
      case "mode":
        return { mode: what.mode };
      case "setpoint":
        return { setpoint: what.celsius };
      case "select":
        return { select: what.select };
      case "group":
        return s === 1 ? { activeGroup: what.group } : {};
      case "days": {
        const texts = { mon: COMPETING_DAY };
        return { days: { group: s === 0 ? 1 : 3, texts } };
      }
    }
  };

  const apply = (fault: Fault): void => {
    applied.push({ at: sim.now(), fault });
    switch (fault.k) {
      case "wait":
        state.retry?.();
        advance(fault.seconds * 1000);
        return;
      case "fate":
        for (let i = 0; i < fault.count; i++) {
          state.fates[fault.valve].push({
            on: fault.on,
            fate: fault.fate,
            delayMs: fault.delaySeconds * 1000,
          });
        }
        return;
      case "sensor": {
        const ref = sensorOf(fault.room);
        const next = Math.min(28, Math.max(12, (levels[fault.room] ?? 20) + fault.delta));
        levels[fault.room] = next;
        sim.setSensor(ref, { value: next });
        return;
      }
      case "sleep":
        sim.valve(VALVE_IDS[fault.valve]).sleep();
        return;
      case "wake":
        if (!sim.valve(VALVE_IDS[fault.valve]).isAwake()) {
          sim.valve(VALVE_IDS[fault.valve]).wake(sim.now());
        }
        return;
      case "bridgeRestart":
        sim.restartBridge();
        return;
      case "replay":
        sim.replayCache();
        return;
      case "restart":
        sim.restart();
        return;
      case "crash":
        sim.crashAfterEffects(fault.after);
        return;
      case "link":
        if (fault.name === "z2m") {
          if (fault.up && state.linkDown) {
            state.linkDown = false;
            sim.linkUp("z2m");
          } else if (!fault.up) {
            state.linkDown = true;
            sim.linkDown("z2m");
          }
          return;
        }
        state.haDown = !fault.up;
        if (fault.up) sim.linkUp("ha");
        else sim.linkDown("ha");
        for (const n of ROOM_NAMES) {
          if (n !== "c") sim.setSensor(sensorOf(n), { pending: !fault.up });
        }
        return;
      case "person": {
        const valve = sim.valve(VALVE_IDS[fault.valve]);
        if (valve.isAwake()) valve.person(personChange(fault.valve, fault.change), sim.now());
        return;
      }
      case "knob": {
        const valve = sim.valve(VALVE_IDS[fault.valve]);
        if (!valve.isAwake()) return;
        valve.knob(fault.clicks, sim.now());
        turns.push({ at: sim.now(), valve: fault.valve, truth: valve.truth() });
        return;
      }
      case "button": {
        const valve = sim.valve(VALVE_IDS[fault.valve]);
        if (!valve.isAwake()) return;
        valve.button(sim.now());
        turns.push({ at: sim.now(), valve: fault.valve, truth: valve.truth() });
        return;
      }
      case "compete":
        state.competitors[fault.valve] = {
          what: fault.what,
          until: sim.now() + fault.seconds * 1000,
        };
        return;
      case "place": {
        // The device moves in Home Assistant; the tick joins or releases the valve.
        const old = placement;
        place(fault.valve === 0 ? [fault.room, old[1]] : [old[0], fault.room]);
        return;
      }
      case "edit": {
        const old = schedules;
        change(
          () => {
            schedules = { ...old, [fault.schedule]: fault.variant };
          },
          () => {
            schedules = old;
          },
        );
        return;
      }
      case "force":
        // Forcing a season is state, not config (S13): a refusal leaves nothing to undo.
        sim.force(fault.season);
        return;
      case "hold": {
        const old = hold;
        change(
          () => {
            hold = fault.on;
          },
          () => {
            hold = old;
          },
        );
        return;
      }
      case "loseStore":
        if (fault.config !== "keep") sim.loseConfig(fault.config === "lost" ? "lost" : "corrupt");
        if (fault.ledger !== "keep") sim.loseLedger(fault.ledger === "lost" ? "lost" : "corrupt");
        if (fault.config !== "keep" || fault.ledger !== "keep") sim.restart();
        return;
      case "importCopy":
        if (sim.copy() !== undefined) sim.importCopy();
        return;
      case "swap":
        sim.batterySwap(VALVE_IDS[fault.valve]);
        return;
      case "rejoin":
        sim.rejoin(VALVE_IDS[fault.valve]);
        return;
      case "unlock":
        sim.personWrites(VALVE_IDS[fault.valve], { [Z2M_KEYS.childLock]: "UNLOCK" });
        return;
      case "presence":
        sim.setTracker(TRACKER_REFS[fault.tracker], fault.state);
        return;
      case "house":
        // Forcing a house mode is state, not config (H7): a refusal leaves nothing to undo.
        sim.house(fault.choice, fault.until);
        return;
      case "vacation": {
        const from = sim.now() + fault.fromMin * MINUTE_MS;
        sim.vacation({ from, until: from + fault.lengthMin * MINUTE_MS });
        return;
      }
      case "output":
        sim.setOutputFault(fault.net, fault.how);
        return;
      case "outputHand":
        sim.switchOutput(fault.net, fault.on);
        return;
      case "arm":
        // Arming is state in the stored config, not the document (D24): a refusal leaves nothing
        // to undo.
        sim.armNetwork(fault.net, fault.armed);
        return;
      case "member": {
        const old = heat;
        // A network that was deleted cannot be named: the user cannot ask for it.
        if (old === undefined || (fault.net === "b" && old.withoutB === true)) return;
        const members = [...(old.members ?? START_MEMBERS)] as [HeatNet | null, HeatNet | null];
        members[fault.valve] = fault.net;
        change(
          () => {
            heat = { ...old, members };
          },
          () => {
            heat = old;
          },
        );
        return;
      }
      case "dropNetwork": {
        const old = heat;
        if (old === undefined || old.withoutB === true) return;
        // The entries that name `b` go with it.
        const members = (old.members ?? START_MEMBERS).map((member) =>
          member === "b" ? null : member,
        ) as [HeatNet | null, HeatNet | null];
        change(
          () => {
            heat = { ...old, members, withoutB: true };
          },
          () => {
            heat = old;
          },
        );
        return;
      }
      case "cold": {
        levels[fault.room] = fault.celsius;
        sim.setSensor(sensorOf(fault.room), { value: fault.celsius });
        for (const s of SLOTS) {
          if (placement[s] !== fault.room) continue;
          sim.valve(VALVE_IDS[s]).setLocalTemperature(fault.celsius, sim.now());
        }
        return;
      }
    }
  };

  const run = (plan: FaultPlan): void => {
    // Heatmaster hears from both valves, then the first document with schedules joins both; a
    // refused first try is repeated.
    const asIs = (): void => undefined;
    advance(60 * 1000);
    change(asIs, asIs);
    advance(3 * MINUTE_MS);
    change(asIs, asIs);
    advance(2 * MINUTE_MS);
    for (const fault of plan.steps) apply(fault);
  };

  return {
    sim,
    turns,
    applied,
    refusals,
    model: () => modelConfig(schedules, hold, intervalMs, asked()),
    joins,
    onStep: (fn) => {
      observers.push(fn);
    },
    step,
    advance,
    apply,
    run,
    zbtWeekWrites: () => zbtWrites,
    writeMovedInFlight: () => movedInFlight,
  };
}

// Quiescence -------------------------------------------------------------------------------------

/**
 * Stops every fault, wakes every valve and runs for the longest maximum age of any group plus 26
 * simulated hours: long enough for every group to be marked by age, asked, written and heard.
 */
export function quiesce(sim: SimDriver): void {
  const state = faultStates.get(sim);
  const now = sim.now();
  if (state !== undefined) {
    state.fates = [[], []];
    state.competitors = [undefined, undefined];
    state.lateAt = [undefined, undefined];
    state.thermostatLateAt = [undefined, undefined];
    sim.crashAfterEffects(undefined);
  }
  state?.retry?.();
  const world = sim.world();
  let longest = 0;
  for (const [id, device] of world.devices) {
    const valve = sim.valve(id);
    valve.flushLate(now);
    if (!valve.isAwake()) valve.wake(now);
    for (const group of device.spec?.groups ?? []) {
      longest = Math.max(longest, group.maxAgeMs ?? 0);
    }
  }
  if (state?.linkDown === true) {
    state.linkDown = false;
    sim.linkUp("z2m");
  }
  if (state?.haDown === true) {
    state.haDown = false;
    sim.linkUp("ha");
    for (const n of ROOM_NAMES) {
      if (n !== "c") sim.setSensor(sensorOf(n), { pending: false });
    }
  }
  const end = sim.elapsed() + longest + 26 * HOUR_MS;
  const stepMs = 60 * 1000;
  while (sim.elapsed() + stepMs <= end) {
    if (state?.step === undefined) sim.step(stepMs);
    else state.step(stepMs);
  }
}

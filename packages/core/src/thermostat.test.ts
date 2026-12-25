import { test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import {
  BUILDER_NOW,
  arbThermostatState,
  BUILDER_ROOM,
  BUILDER_SCHEDULE,
  BUILDER_VALVE,
  makeHouseState,
  makeManaged,
  makeOpening,
  makeCalendarMemo,
  makePresenceInput,
  makePresenceMemo,
  makeSpec,
  makeThermostat,
  makeTrackerReading,
  makeVerdict,
  points,
  weekOf,
  windowPatchOf,
} from "../test/builders.ts";
import { ChangeRefused } from "./refusal.ts";
import { membershipsOf } from "./control/control.ts";
import type { Effect, World } from "./control/world.ts";
import { NO_SEASON_OFF_PATCH, NO_WINDOW_PATCH } from "./house.ts";
import { INITIAL_HOUSE_STATE, houseStep } from "./house-mode.ts";
import type { HouseState } from "./house-mode.ts";
import { FRESH_STORED } from "./ledger.ts";
import type { HaChangeItem, StoredConfig } from "./ledger.ts";
import {
  BOOST_DURATION_MS,
  OVERRIDE_UNTIL_MAX_MS,
  DEFAULT_HOUSE_MODES,
  DEFAULT_SEASON_OFF,
  DEFAULT_WINDOW_SETTINGS,
  EMPTY_CONFIG,
} from "./model.ts";
import type {
  Config,
  ForcedUntil,
  HouseModeSettings,
  Presets,
  Room,
  RoomEntry,
  Schedule,
  SetPoint,
  Week,
} from "./model.ts";
import type { PresenceMemo, TrackerMemo } from "./presence.ts";
import type { ResolvedWeek } from "./schedule.ts";
import {
  EMPTY_THERMOSTAT_STATE,
  clampTarget,
  ended,
  endsAt,
  houseModeCommand,
  ignoreEventCommand,
  nextChangeEndAt,
  readThermostatState,
  roomLimits,
  seasonCommand,
  thermostatCommand,
  thermostatStateFromRaw,
  thermostatStateToRaw,
  vacationCommand,
  withHouseChildLock,
  withRoomChoice,
} from "./thermostat.ts";
import type {
  Origin,
  SeasonState,
  Thermostat,
  ThermostatCommand,
  ThermostatState,
  ValveExpectation,
} from "./thermostat.ts";
import type { CalendarMemo } from "./vacation-calendar.ts";
import { MAX_ROOMS } from "./config/read.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_MS = BUILDER_NOW.epochMilliseconds;
const V2 = "z2m:0x00124b0000000002";
const VALVE_ORIGIN: Origin = { source: "valve", valveId: BUILDER_VALVE };
const API_ORIGIN: Origin = { source: "api", valveId: undefined };
const NO_PRESETS = { comfort: undefined, eco: undefined, frost: undefined, boost: undefined };
/** No forced season and no outdoor gate. */
const NO_SEASON: SeasonState = { forced: undefined, gate: undefined };
/** The raw house of `INITIAL_HOUSE_STATE`. */
const RAW_HOUSE = { mode: "home", since: 0, reason: "untracked" };
/** The keys every raw state holds, empty, with the initial house. */
const RAW_EMPTY = {
  rooms: {},
  valves: {},
  windows: {},
  season: {},
  holds: {},
  house: RAW_HOUSE,
  house_holds: {},
  heat_outputs: {},
  notices: {},
};

/** `raw` without `key`. */
function withoutKey(raw: Readonly<Record<string, unknown>>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).filter(([k]) => k !== key));
}

// Builders --------------------------------------------------------------------------------------

/** A Monday in Amsterdam, the day of `BUILDER_NOW`, at the given wall time. */
function monday(time: string): Temporal.ZonedDateTime {
  return Temporal.ZonedDateTime.from(`2026-11-16T${time}:00+01:00[Europe/Amsterdam]`);
}

function resolvedWeek(text: string): ResolvedWeek {
  const day = points(text);
  return { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day };
}

function makeRoom(fields: Partial<Room> = {}): Room {
  return {
    id: BUILDER_ROOM,
    name: "Living room",
    scheduleId: BUILDER_SCHEDULE,
    valves: [{ valveId: BUILDER_VALVE }],
    sensors: [],
    presets: NO_PRESETS,
    overrideEnd: "next_change",
    overrideDurationMs: 120 * MINUTE_MS,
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
    ...fields,
  };
}

/**
 * `makeManaged` (one TRVZB unless told otherwise, the builder's day: eco 17 from 00:00, comfort 20
 * from 06:30, eco 17 from 22:00) with the room's entry and the house presets changed as given.
 */
function roomWorld(
  options: {
    model?: "trvzb" | "trv_zbt";
    entry?: Partial<RoomEntry>;
    presets?: Partial<Presets>;
    schedules?: readonly Schedule[];
    thermostats?: ThermostatState | undefined;
    holdWrites?: boolean;
  } = {},
): World {
  const world = makeManaged({
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.holdWrites === undefined ? {} : { holdWrites: options.holdWrites }),
  });
  const stored = world.stored ?? FRESH_STORED;
  const rooms = new Map(stored.config.rooms);
  const entry = rooms.get(BUILDER_ROOM);
  if (entry !== undefined) rooms.set(BUILDER_ROOM, { ...entry, ...options.entry });
  const config: Config = {
    ...stored.config,
    presets: { ...stored.config.presets, ...options.presets },
    schedules: options.schedules ?? stored.config.schedules,
    rooms,
  };
  return {
    ...world,
    stored: { ...stored, config },
    thermostats: "thermostats" in options ? options.thermostats : EMPTY_THERMOSTAT_STATE,
  };
}

/** A state with only the given room's thermostat. */
function overridden(thermostat: Thermostat): ThermostatState {
  return { ...EMPTY_THERMOSTAT_STATE, rooms: new Map([[BUILDER_ROOM, thermostat]]) };
}

function command(world: World, given: ThermostatCommand, origin = API_ORIGIN): readonly Effect[] {
  return thermostatCommand(world, BUILDER_ROOM, given, origin);
}

/** The room's thermostat in the only effect, a `saveThermostats`. */
function savedRoom(effects: readonly Effect[]): Thermostat | undefined {
  const [effect] = effects;
  if (effects.length !== 1 || effect?.kind !== "saveThermostats") {
    throw new Error("expected one saveThermostats");
  }
  return effect.state.rooms.get(BUILDER_ROOM);
}

function refusal(run: () => unknown): ChangeRefused {
  try {
    run();
  } catch (error) {
    if (error instanceof ChangeRefused) return error;
    throw error;
  }
  throw new Error("expected a ChangeRefused");
}

function presetPoint(time: string, preset: "eco" | "comfort"): SetPoint {
  return { time: Temporal.PlainTime.from(time), preset, temperature: undefined };
}

const DEFAULT_WEEK: Week = weekOf([presetPoint("00:00", "eco"), presetPoint("06:30", "comfort")]);
const NIGHT_WEEK: Week = weekOf([presetPoint("00:00", "eco"), presetPoint("19:00", "comfort")]);

/** Two schedules (`default`, the default, and `night`) and an entry for the builder's room. */
function storedWith(entry: Partial<RoomEntry> = {}): StoredConfig {
  const config: Config = {
    ...EMPTY_CONFIG,
    schedules: [
      {
        id: "default",
        name: "Default",
        defaultWeek: DEFAULT_WEEK,
        seasons: {},
        houseModes: {},
        childLock: undefined,
      },
      {
        id: "night",
        name: "Night",
        defaultWeek: NIGHT_WEEK,
        seasons: {},
        houseModes: {},
        childLock: undefined,
      },
    ],
    defaultScheduleId: "default",
    rooms: new Map([
      [
        BUILDER_ROOM,
        {
          scheduleId: undefined,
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
          houseModes: "follow",
          ...entry,
        },
      ],
    ]),
  };
  return { ...FRESH_STORED, config, revision: 4 };
}

function entryOf(stored: StoredConfig, roomId = BUILDER_ROOM): RoomEntry | undefined {
  return stored.config.rooms.get(roomId);
}

/** A raw state with one valve whose `sent` list is given. */
function rawWithSent(sent: readonly unknown[]): unknown {
  return { ...RAW_EMPTY, valves: { [BUILDER_VALVE]: { room: BUILDER_ROOM, sent } } };
}

function rawSent(mode: string, setpoint: number, at: number): unknown {
  return { mode, setpoint, scheduled: false, at, from: { mode: "auto", setpoint: 20 } };
}

// Tests ------------------------------------------------------------------------------------------

describe("thermostat", () => {
  describe("roomLimits", () => {
    describe("With a TRVZB and a TRV-ZBT", () => {
      it("min 5, max 30", () => {
        expect(roomLimits([makeSpec("trvzb"), makeSpec("trv_zbt")])).toEqual({ min: 5, max: 30 });
      });
    });
    describe("With no spec", () => {
      it("undefined", () => {
        expect(roomLimits([])).toBeUndefined();
      });
    });
  });

  describe("clampTarget", () => {
    describe("With 31.3 in 5–30", () => {
      it("30", () => {
        expect(clampTarget(31.3, { min: 5, max: 30 })).toBe(30);
      });
    });
    describe("With 21.26", () => {
      it("21.5", () => {
        expect(clampTarget(21.26, { min: 5, max: 30 })).toBe(21.5);
      });
    });
  });

  describe("endsAt", () => {
    const week = resolvedWeek("00:00/17 09:00/20 12:00/18");
    describe("With next_change at 07:30 and a next point at 09:00", () => {
      it("09:00", () => {
        const at = endsAt(
          { rule: "next_change", durationMs: undefined, until: undefined },
          makeRoom(),
          week,
          monday("07:30"),
        );
        expect(at).toBe(monday("09:00").epochMilliseconds);
      });
    });
    describe("With timer and no duration, room duration 90 min", () => {
      it("now + 90 min", () => {
        const room = makeRoom({ overrideDurationMs: 90 * MINUTE_MS });
        const now = monday("07:30");
        const at = endsAt(
          { rule: "timer", durationMs: undefined, until: undefined },
          room,
          week,
          now,
        );
        expect(at).toBe(now.epochMilliseconds + 90 * MINUTE_MS);
      });
    });
    describe("With timer and duration 45 min", () => {
      it("now + 45 min", () => {
        const now = monday("07:30");
        const at = endsAt(
          { rule: "timer", durationMs: 45 * MINUTE_MS, until: undefined },
          makeRoom(),
          week,
          now,
        );
        expect(at).toBe(now.epochMilliseconds + 45 * MINUTE_MS);
      });
    });
    describe("With next_change at 08:55 and points at 09:00 and 12:00", () => {
      it("12:00", () => {
        const at = endsAt(
          { rule: "next_change", durationMs: undefined, until: undefined },
          makeRoom(),
          week,
          monday("08:55"),
        );
        expect(at).toBe(monday("12:00").epochMilliseconds);
      });
    });
    describe("With next_change at 08:45 and points at 09:00 and 12:00", () => {
      it("09:00", () => {
        const at = endsAt(
          { rule: "next_change", durationMs: undefined, until: undefined },
          makeRoom(),
          week,
          monday("08:45"),
        );
        expect(at).toBe(monday("09:00").epochMilliseconds);
      });
    });
    describe("With manual", () => {
      it("undefined", () => {
        const at = endsAt(
          { rule: "manual", durationMs: undefined, until: undefined },
          makeRoom(),
          week,
          monday("07:30"),
        );
        expect(at).toBeUndefined();
      });
    });
  });

  describe("ended", () => {
    describe("With endsAt equal to now", () => {
      it("true", () => {
        expect(ended(makeThermostat({ endsAt: NOW_MS }), makeRoom(), NOW_MS)).toBe(true);
      });
    });
    describe("With manual", () => {
      it("false", () => {
        expect(
          ended(makeThermostat({ rule: "manual", endsAt: undefined }), makeRoom(), NOW_MS),
        ).toBe(false);
      });
    });
  });

  describe("thermostatCommand", () => {
    describe("set_target", () => {
      describe("With 22 and no end, room default next_change", () => {
        it("saveThermostats with an override at 22, rule next_change, endsAt the next point, origin as given, since now", () => {
          const world = roomWorld({ entry: { overrideEnd: "next_change" } });
          const effects = command(
            world,
            { kind: "set_target", celsius: 22, end: undefined },
            VALVE_ORIGIN,
          );
          const expected: Thermostat = {
            kind: "override",
            target: 22,
            preset: undefined,
            rule: "next_change",
            endsAt: monday("22:00").epochMilliseconds,
            origin: VALVE_ORIGIN,
            since: NOW_MS,
          };
          expect(effects).toEqual([
            {
              kind: "saveThermostats",
              state: {
                ...EMPTY_THERMOSTAT_STATE,
                rooms: new Map([[BUILDER_ROOM, expected]]),
              },
            },
          ]);
        });
      });
      describe("With Vacation and an ignoring room", () => {
        it("saves the override as in Home (no vacation following)", () => {
          const house = {
            ...EMPTY_THERMOSTAT_STATE.house,
            mode: "vacation" as const,
            since: NOW_MS - MINUTE_MS,
            reason: "forced" as const,
            forced: {
              mode: "vacation" as const,
              at: NOW_MS - MINUTE_MS,
              rule: "cleared" as const,
              occupied: true,
            },
          };
          const world = roomWorld({
            entry: { overrideEnd: "next_change", houseModes: "ignore" },
            thermostats: { ...EMPTY_THERMOSTAT_STATE, house },
          });
          const effects = command(world, { kind: "set_target", celsius: 22, end: undefined });
          expect(savedRoom(effects)).toMatchObject({
            kind: "override",
            target: 22,
            rule: "next_change",
            endsAt: monday("22:00").epochMilliseconds,
          });
        });
      });
      describe("With 40 in a room limited to 30", () => {
        it("the target is 30", () => {
          const world = roomWorld({ model: "trv_zbt" });
          const effects = command(world, { kind: "set_target", celsius: 40, end: undefined });
          expect(savedRoom(effects)).toMatchObject({ kind: "override", target: 30 });
        });
      });
    });

    describe("set_preset", () => {
      describe("With eco and a room eco preset of 18", () => {
        it("an override at 18 with preset eco", () => {
          const world = roomWorld({ entry: { presets: { ...NO_PRESETS, eco: 18 } } });
          const effects = command(world, { kind: "set_preset", preset: "eco", end: undefined });
          expect(savedRoom(effects)).toMatchObject({ kind: "override", target: 18, preset: "eco" });
        });
      });
      describe("With boost and no end", () => {
        it("rule timer, endsAt now + 30 min", () => {
          const effects = command(roomWorld(), {
            kind: "set_preset",
            preset: "boost",
            end: undefined,
          });
          expect(savedRoom(effects)).toMatchObject({
            rule: "timer",
            endsAt: NOW_MS + BOOST_DURATION_MS,
          });
        });
      });
      describe("With boost and end manual", () => {
        it("rule manual, endsAt undefined", () => {
          const effects = command(roomWorld(), {
            kind: "set_preset",
            preset: "boost",
            end: { rule: "manual", durationMs: undefined, until: undefined },
          });
          const saved = savedRoom(effects);
          expect(saved).toMatchObject({ rule: "manual" });
          expect(saved?.kind === "override" && saved.endsAt).toBeUndefined();
        });
      });
      describe("With 22 again while the room is overridden at 22 with the same rule", () => {
        it("no effects", () => {
          const world = roomWorld({
            entry: { presets: { ...NO_PRESETS, comfort: 22 } },
            thermostats: overridden(
              makeThermostat({ target: 22, preset: "comfort", rule: "next_change" }),
            ),
          });
          expect(command(world, { kind: "set_preset", preset: "comfort", end: undefined })).toEqual(
            [],
          );
        });
      });
      describe("With 23 while the room is overridden at 22", () => {
        it("an override at 23 with since now", () => {
          // Only the target differs: same preset, and the room's default rule is the override's.
          const world = roomWorld({
            entry: { presets: { ...NO_PRESETS, comfort: 23 }, overrideEnd: "next_change" },
            thermostats: overridden(
              makeThermostat({ target: 22, preset: "comfort", rule: "next_change" }),
            ),
          });
          const effects = command(world, { kind: "set_preset", preset: "comfort", end: undefined });
          expect(savedRoom(effects)).toMatchObject({
            kind: "override",
            target: 23,
            since: NOW_MS,
          });
        });
      });
    });

    describe("heat", () => {
      describe("With the room on its schedule at 19", () => {
        it("an override at 19", () => {
          const world = roomWorld({ entry: { presets: { ...NO_PRESETS, comfort: 19 } } });
          expect(savedRoom(command(world, { kind: "heat" }))).toMatchObject({
            kind: "override",
            target: 19,
          });
        });
      });
      describe("With the room already overridden", () => {
        it("no effects", () => {
          const world = roomWorld({ thermostats: overridden(makeThermostat({ target: 24 })) });
          expect(command(world, { kind: "heat" })).toEqual([]);
        });
      });
      describe("With the room on its schedule at 16 and limited to 17–24", () => {
        it("an override at 17", () => {
          const world = roomWorld({
            entry: { presets: { ...NO_PRESETS, comfort: 16 }, limits: { minC: 17, maxC: 24 } },
          });
          expect(savedRoom(command(world, { kind: "heat" }))).toMatchObject({
            kind: "override",
            target: 17,
          });
        });
      });
    });

    describe("off", () => {
      describe("With no end and room default timer 120 min", () => {
        it("off with endsAt now + 120 min", () => {
          const world = roomWorld({
            entry: { overrideEnd: "timer", overrideDurationMs: 120 * MINUTE_MS },
          });
          expect(savedRoom(command(world, { kind: "off", end: undefined }))).toMatchObject({
            kind: "off",
            endsAt: NOW_MS + 120 * MINUTE_MS,
          });
        });
      });
    });

    describe("resume", () => {
      describe("With an override", () => {
        it("saveThermostats without the room", () => {
          const world = roomWorld({ thermostats: overridden(makeThermostat()) });
          expect(command(world, { kind: "resume" })).toEqual([
            { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
          ]);
        });
      });
      describe("With the room on its schedule", () => {
        it("no effects", () => {
          expect(command(roomWorld(), { kind: "resume" })).toEqual([]);
        });
      });
    });

    describe("With a set_target while an opening holds, resume_heating", () => {
      it("suspends the opening in the same state", () => {
        const opening = makeOpening();
        const world = roomWorld({
          thermostats: { ...EMPTY_THERMOSTAT_STATE, windows: new Map([[BUILDER_ROOM, opening]]) },
        });
        const effects = command(world, { kind: "set_target", celsius: 22, end: undefined });
        const [effect] = effects;
        if (effect?.kind !== "saveThermostats") throw new Error("expected a saveThermostats");
        expect(effects).toHaveLength(1);
        expect(effect.state.rooms.get(BUILDER_ROOM)).toMatchObject({ target: 22 });
        expect(effect.state.windows.get(BUILDER_ROOM)).toEqual({
          ...opening,
          suspendedAt: NOW_MS,
        });
      });
    });
    describe("With a set_target equal to the running override while an opening holds, resume_heating", () => {
      const opening = makeOpening();
      const override = makeThermostat({ target: 22, rule: "next_change" });
      const world = roomWorld({
        thermostats: {
          ...EMPTY_THERMOSTAT_STATE,
          rooms: new Map([[BUILDER_ROOM, override]]),
          windows: new Map([[BUILDER_ROOM, opening]]),
        },
      });
      const effects = command(world, { kind: "set_target", celsius: 22, end: undefined });
      const [effect] = effects;
      it("keeps the override", () => {
        if (effect?.kind !== "saveThermostats") throw new Error("expected a saveThermostats");
        expect(effect.state.rooms.get(BUILDER_ROOM)).toBe(override);
      });
      it("suspends the opening in the same state", () => {
        if (effect?.kind !== "saveThermostats") throw new Error("expected a saveThermostats");
        expect(effects).toHaveLength(1);
        expect(effect.state.windows.get(BUILDER_ROOM)?.suspendedAt).toBe(NOW_MS);
      });
    });
    describe("With a set_target while an opening holds, ignore", () => {
      it("leaves the opening as it is", () => {
        const opening = makeOpening();
        const world = roomWorld({
          entry: {
            window: windowPatchOf({ ...DEFAULT_WINDOW_SETTINGS, manualChange: "ignore" }),
          },
          thermostats: { ...EMPTY_THERMOSTAT_STATE, windows: new Map([[BUILDER_ROOM, opening]]) },
        });
        const effects = command(world, { kind: "set_target", celsius: 22, end: undefined });
        const [effect] = effects;
        if (effect?.kind !== "saveThermostats") throw new Error("expected a saveThermostats");
        expect(effect.state.windows.get(BUILDER_ROOM)).toBe(opening);
      });
    });

    describe("With set_target 28 in a room limited to 17–24", () => {
      it("saves an override with target 24", () => {
        const world = roomWorld({ entry: { limits: { minC: 17, maxC: 24 } } });
        const effects = command(world, { kind: "set_target", celsius: 28, end: undefined });
        expect(savedRoom(effects)).toMatchObject({ kind: "override", target: 24 });
      });
    });

    describe("With set_preset boost (28) in that room", () => {
      it("saves an override with target 28", () => {
        const world = roomWorld({
          entry: { limits: { minC: 17, maxC: 24 }, presets: { ...NO_PRESETS, boost: 28 } },
        });
        const effects = command(world, { kind: "set_preset", preset: "boost", end: undefined });
        expect(savedRoom(effects)).toMatchObject({
          kind: "override",
          target: 28,
          preset: "boost",
        });
      });
    });

    describe("With set_target 21 in that room", () => {
      it("saves 21 (guard)", () => {
        const world = roomWorld({ entry: { limits: { minC: 17, maxC: 24 } } });
        const effects = command(world, { kind: "set_target", celsius: 21, end: undefined });
        expect(savedRoom(effects)).toMatchObject({ kind: "override", target: 21 });
      });
    });

    describe("refusals", () => {
      const setTarget: ThermostatCommand = { kind: "set_target", celsius: 22, end: undefined };
      describe("With the config unreadable", () => {
        it("throws ChangeRefused config_unreadable", () => {
          const world: World = { ...roomWorld(), configState: "unreadable" };
          expect(refusal(() => command(world, setTarget)).code).toBe("config_unreadable");
        });
      });
      describe("With thermostats undefined", () => {
        it("throws ChangeRefused state_unreadable", () => {
          const world = roomWorld({ thermostats: undefined });
          expect(refusal(() => command(world, setTarget)).code).toBe("state_unreadable");
        });
      });
      describe("With a room that is not resolved", () => {
        it("throws ChangeRefused room_unknown with the room id", () => {
          const refused = refusal(() =>
            thermostatCommand(roomWorld(), "attic", setTarget, API_ORIGIN),
          );
          expect([refused.code, refused.data]).toEqual(["room_unknown", { roomId: "attic" }]);
        });
      });
      describe("With a room whose schedule has an empty day (no plan)", () => {
        it("throws ChangeRefused room_unknown", () => {
          const day = [presetPoint("00:00", "eco")];
          const schedules: Schedule[] = [
            {
              id: BUILDER_SCHEDULE,
              name: "Default",
              defaultWeek: { ...weekOf(day), sun: [] },
              seasons: {},
              houseModes: {},
              childLock: undefined,
            },
          ];
          const world = roomWorld({ schedules });
          expect(refusal(() => command(world, setTarget)).code).toBe("room_unknown");
        });
      });
      describe("With writes held", () => {
        it("the effects are the same as with writes released", () => {
          const held = command(roomWorld({ holdWrites: true }), setTarget);
          const released = command(roomWorld({ holdWrites: false }), setTarget);
          expect(held).toEqual(released);
        });
      });
    });
  });

  describe("thermostatCommand (until)", () => {
    /** A set_target 22 command ending at `until`. */
    function untilCommand(until: number): ThermostatCommand {
      return {
        kind: "set_target",
        celsius: 22,
        end: { rule: "timer", durationMs: undefined, until },
      };
    }
    const isoOf = (ms: number): string => Temporal.Instant.fromEpochMilliseconds(ms).toString();

    describe("With until 2 h ahead and no cap", () => {
      it("saves rule timer, endsAt until", () => {
        // The room's own timer (90 min) differs, so only `until` can give this end.
        const world = roomWorld({ entry: { overrideDurationMs: 90 * MINUTE_MS } });
        const until = NOW_MS + 2 * HOUR_MS;
        expect(savedRoom(command(world, untilCommand(until)))).toMatchObject({
          kind: "override",
          target: 22,
          rule: "timer",
          endsAt: until,
        });
      });
    });

    describe("With until at or before now", () => {
      it("refuses override_until_invalid", () => {
        for (const until of [NOW_MS, NOW_MS - MINUTE_MS]) {
          const refused = refusal(() => command(roomWorld(), untilCommand(until)));
          expect([refused.code, refused.data]).toEqual([
            "override_until_invalid",
            { until: isoOf(until) },
          ]);
        }
      });
    });

    describe("With until 13 h ahead and a 12 h cap", () => {
      it("refuses override_until_invalid", () => {
        const world = roomWorld({ entry: { overrideMaxMs: 12 * HOUR_MS } });
        const until = NOW_MS + 13 * HOUR_MS;
        const refused = refusal(() => command(world, untilCommand(until)));
        expect([refused.code, refused.data]).toEqual([
          "override_until_invalid",
          { until: isoOf(until) },
        ]);
      });
    });

    describe("With until 8 days ahead and no cap", () => {
      it("refuses override_until_invalid", () => {
        const until = NOW_MS + 8 * 24 * HOUR_MS;
        expect(refusal(() => command(roomWorld(), untilCommand(until))).code).toBe(
          "override_until_invalid",
        );
      });
    });

    describe("With until exactly 12 h ahead and a 12 h cap", () => {
      it("saves endsAt until (guard: the cap's end is allowed)", () => {
        const world = roomWorld({ entry: { overrideMaxMs: 12 * HOUR_MS } });
        const until = NOW_MS + 12 * HOUR_MS;
        expect(savedRoom(command(world, untilCommand(until)))).toMatchObject({ endsAt: until });
      });
    });

    describe("With until exactly OVERRIDE_UNTIL_MAX_MS ahead and no cap", () => {
      it("saves endsAt until", () => {
        const until = NOW_MS + OVERRIDE_UNTIL_MAX_MS;
        expect(savedRoom(command(roomWorld(), untilCommand(until)))).toMatchObject({
          endsAt: until,
        });
      });
    });

    describe("With rule manual and until 2 h ahead", () => {
      it("saves rule timer, endsAt until", () => {
        const until = NOW_MS + 2 * HOUR_MS;
        const effects = command(roomWorld(), {
          kind: "set_target",
          celsius: 22,
          end: { rule: "manual", durationMs: undefined, until },
        });
        expect(savedRoom(effects)).toMatchObject({ rule: "timer", endsAt: until });
      });
    });

    describe("With boost and until 3 h ahead", () => {
      it("saves preset boost, rule timer, endsAt until", () => {
        const until = NOW_MS + 3 * HOUR_MS;
        const effects = command(roomWorld(), {
          kind: "set_preset",
          preset: "boost",
          end: { rule: "timer", durationMs: undefined, until },
        });
        expect(savedRoom(effects)).toMatchObject({ preset: "boost", rule: "timer", endsAt: until });
      });
    });

    describe("With off, until 13 h ahead and a 12 h cap", () => {
      it("saves off with rule timer, endsAt until (the cap is for overrides only)", () => {
        const world = roomWorld({ entry: { overrideMaxMs: 12 * HOUR_MS } });
        const until = NOW_MS + 13 * HOUR_MS;
        const effects = command(world, {
          kind: "off",
          end: { rule: "timer", durationMs: undefined, until },
        });
        expect(savedRoom(effects)).toMatchObject({ kind: "off", rule: "timer", endsAt: until });
      });
    });

    describe("With until 1 h ahead plus half a millisecond (not a whole millisecond)", () => {
      it("refuses override_until_invalid", () => {
        const until = NOW_MS + HOUR_MS + 0.5;
        expect(refusal(() => command(roomWorld(), untilCommand(until))).code).toBe(
          "override_until_invalid",
        );
      });
    });

    describe("With until 3 h ahead while overridden at 22 with rule timer", () => {
      it("saves endsAt until", () => {
        const current = makeThermostat({ target: 22, rule: "timer", endsAt: NOW_MS + HOUR_MS });
        const world = roomWorld({ thermostats: overridden(current) });
        const until = NOW_MS + 3 * HOUR_MS;
        expect(savedRoom(command(world, untilCommand(until)))).toMatchObject({
          kind: "override",
          target: 22,
          rule: "timer",
          endsAt: until,
        });
      });
    });

    describe("With off and until 8 days ahead", () => {
      it("refuses override_until_invalid", () => {
        const until = NOW_MS + 8 * 24 * HOUR_MS;
        const effects = (): readonly Effect[] =>
          command(roomWorld(), {
            kind: "off",
            end: { rule: "timer", durationMs: undefined, until },
          });
        expect(refusal(effects).code).toBe("override_until_invalid");
      });
    });
  });

  describe("thermostatCommand (explicit end)", () => {
    const current = makeThermostat({ target: 22, rule: "timer", endsAt: NOW_MS + HOUR_MS });

    describe("With an explicit end (hours) different from the current end at the same target", () => {
      it("saves the new endsAt", () => {
        const world = roomWorld({ thermostats: overridden(current) });
        const effects = command(world, {
          kind: "set_target",
          celsius: 22,
          end: { rule: "timer", durationMs: 2 * HOUR_MS, until: undefined },
        });
        expect(savedRoom(effects)).toMatchObject({
          target: 22,
          rule: "timer",
          endsAt: NOW_MS + 2 * HOUR_MS,
        });
      });
    });

    describe("With an explicit end giving the current end at the same target", () => {
      it("no effects (guard)", () => {
        const world = roomWorld({ thermostats: overridden(current) });
        const effects = command(world, {
          kind: "set_target",
          celsius: 22,
          end: { rule: "timer", durationMs: HOUR_MS, until: undefined },
        });
        expect(effects).toEqual([]);
      });
    });

    describe("With a command without end at the same target", () => {
      it("no effects (guard)", () => {
        const world = roomWorld({
          entry: { overrideEnd: "timer" },
          thermostats: overridden(current),
        });
        expect(command(world, { kind: "set_target", celsius: 22, end: undefined })).toEqual([]);
      });
    });
  });

  describe("nextChangeEndAt", () => {
    /** `nextChangeEndAt` for the builder's room in `world`, at the world's now. */
    function endShown(world: World): number | undefined {
      const config = world.stored?.config;
      const room = membershipsOf(world).rooms.find((r) => r.id === BUILDER_ROOM);
      if (config === undefined || room === undefined) throw new Error("expected the room");
      return nextChangeEndAt(config, room, world.thermostats, world.now);
    }
    const nextChange = { rule: "next_change", durationMs: undefined, until: undefined } as const;
    const savedEnd = (world: World): number | undefined => {
      const saved = savedRoom(command(world, { kind: "set_target", celsius: 22, end: nextChange }));
      return saved?.kind === "override" ? saved.endsAt : undefined;
    };

    describe("With the next set point at 22:00 and no longest override", () => {
      it("gives 22:00", () => {
        expect(endShown(roomWorld())).toBe(monday("22:00").epochMilliseconds);
      });

      it("gives the end a set_target until the next change saves", () => {
        const world = roomWorld();
        expect(endShown(world)).toBe(savedEnd(world));
      });
    });

    describe("With the next set point at 22:00 and a 2 h longest override", () => {
      const world = (): World => roomWorld({ entry: { overrideMaxMs: 2 * HOUR_MS } });

      it("gives now plus 2 h", () => {
        expect(endShown(world())).toBe(NOW_MS + 2 * HOUR_MS);
      });

      it("gives the end a set_target until the next change saves", () => {
        expect(endShown(world())).toBe(savedEnd(world()));
      });
    });

    describe("With the state unreadable", () => {
      it("still gives 22:00", () => {
        expect(endShown(roomWorld({ thermostats: undefined }))).toBe(
          monday("22:00").epochMilliseconds,
        );
      });
    });
  });

  describe("thermostatCommand (longest override)", () => {
    const capped = (): World => roomWorld({ entry: { overrideMaxMs: 12 * HOUR_MS } });

    describe("With set_target, end manual and a 12 h cap", () => {
      it("saves rule manual, endsAt now + 12 h", () => {
        const effects = command(capped(), {
          kind: "set_target",
          celsius: 22,
          end: { rule: "manual", durationMs: undefined, until: undefined },
        });
        expect(savedRoom(effects)).toMatchObject({
          kind: "override",
          rule: "manual",
          endsAt: NOW_MS + 12 * HOUR_MS,
        });
      });
    });

    describe("With set_target, end timer 24 h and a 12 h cap", () => {
      it("saves endsAt now + 12 h", () => {
        const effects = command(capped(), {
          kind: "set_target",
          celsius: 22,
          end: { rule: "timer", durationMs: 24 * HOUR_MS, until: undefined },
        });
        expect(savedRoom(effects)).toMatchObject({ rule: "timer", endsAt: NOW_MS + 12 * HOUR_MS });
      });
    });

    describe("With set_preset comfort, end manual and a 12 h cap", () => {
      it("saves endsAt now + 12 h", () => {
        const effects = command(capped(), {
          kind: "set_preset",
          preset: "comfort",
          end: { rule: "manual", durationMs: undefined, until: undefined },
        });
        expect(savedRoom(effects)).toMatchObject({
          preset: "comfort",
          endsAt: NOW_MS + 12 * HOUR_MS,
        });
      });
    });

    describe("With heat, the room's default end manual and a 12 h cap", () => {
      it("saves endsAt now + 12 h", () => {
        const world = roomWorld({ entry: { overrideEnd: "manual", overrideMaxMs: 12 * HOUR_MS } });
        expect(savedRoom(command(world, { kind: "heat" }))).toMatchObject({
          kind: "override",
          rule: "manual",
          endsAt: NOW_MS + 12 * HOUR_MS,
        });
      });
    });

    describe("With off, end manual and a 12 h cap", () => {
      it("saves off with endsAt undefined (a room turned off stays off)", () => {
        const effects = command(capped(), {
          kind: "off",
          end: { rule: "manual", durationMs: undefined, until: undefined },
        });
        const saved = savedRoom(effects);
        expect(saved).toMatchObject({ kind: "off", rule: "manual" });
        expect(saved?.kind === "off" && saved.endsAt).toBeUndefined();
      });
    });
  });

  describe("seasonCommand", () => {
    const noon = Temporal.ZonedDateTime.from("2026-11-30T12:00:00+01:00[Europe/Amsterdam]");
    const midnight = Temporal.ZonedDateTime.from("2026-12-01T00:00:00+01:00[Europe/Amsterdam]");
    const atNoon = (thermostats: ThermostatState | undefined): World => ({
      ...roomWorld({ thermostats }),
      now: noon,
    });
    const summer = {
      season: "summer",
      at: noon.epochMilliseconds - MINUTE_MS,
      until: midnight.epochMilliseconds,
    } as const;
    const gate = { state: "closed", since: noon.epochMilliseconds - 60 * MINUTE_MS } as const;
    describe("With winter at 2026-11-30 12:00", () => {
      it("saves forced winter at now until 2026-12-01 00:00", () => {
        expect(seasonCommand(atNoon(EMPTY_THERMOSTAT_STATE), "winter")).toEqual([
          {
            kind: "saveThermostats",
            state: {
              ...EMPTY_THERMOSTAT_STATE,
              season: {
                forced: {
                  season: "winter",
                  at: noon.epochMilliseconds,
                  until: midnight.epochMilliseconds,
                },
                gate: undefined,
              },
            },
          },
        ]);
      });
    });
    describe("With auto while a force applies", () => {
      it("saves the state without the force", () => {
        const forced = { ...EMPTY_THERMOSTAT_STATE, season: { forced: summer, gate } };
        expect(seasonCommand(atNoon(forced), "auto")).toEqual([
          {
            kind: "saveThermostats",
            state: { ...EMPTY_THERMOSTAT_STATE, season: { forced: undefined, gate } },
          },
        ]);
      });
    });
    describe("With auto and no force", () => {
      it("returns no effect", () => {
        expect(seasonCommand(atNoon(EMPTY_THERMOSTAT_STATE), "auto")).toEqual([]);
      });
    });
    describe("With the config unreadable", () => {
      it("refuses with config_unreadable", () => {
        const world: World = { ...atNoon(undefined), configState: "unreadable" };
        expect(refusal(() => seasonCommand(world, "winter")).code).toBe("config_unreadable");
      });
    });
    describe("With the state file unreadable", () => {
      it("refuses with state_unreadable", () => {
        expect(refusal(() => seasonCommand(atNoon(undefined), "winter")).code).toBe(
          "state_unreadable",
        );
      });
    });
  });

  describe("houseModeCommand", () => {
    const IGOR = "ha:person.igor";
    const YULIA = "ha:person.yulia";
    /**
     * `roomWorld` with two trackers configured, both home, the house state given and the setting for
     * how long a mode lasts.
     */
    const houseWorld = (
      house: HouseState = INITIAL_HOUSE_STATE,
      forcedUntil: ForcedUntil = "change",
    ): World => {
      const world = roomWorld({ thermostats: { ...EMPTY_THERMOSTAT_STATE, house } });
      const stored = world.stored ?? FRESH_STORED;
      const settings = stored.config.settings;
      const houseModes = {
        ...DEFAULT_HOUSE_MODES,
        presence: { ...DEFAULT_HOUSE_MODES.presence, trackers: [IGOR, YULIA] },
        forcedUntil,
      };
      return {
        ...world,
        stored: { ...stored, config: { ...stored.config, settings: { ...settings, houseModes } } },
        presence: makePresenceInput({
          readings: new Map([
            [IGOR, makeTrackerReading("home")],
            [YULIA, makeTrackerReading("home")],
          ]),
        }),
      };
    };
    const FORCED_AWAY = {
      mode: "away",
      at: NOW_MS - 5 * MINUTE_MS,
      rule: "change",
      occupied: true,
    } as const;
    /** The force that the only effect saves. */
    const savedForce = (effects: readonly Effect[]): HouseState["forced"] => {
      const [effect] = effects;
      if (effects.length !== 1 || effect?.kind !== "saveThermostats") {
        throw new Error("expected one saveThermostats");
      }
      return effect.state.house.forced;
    };
    describe("With away and both trackers home", () => {
      it("saves forced away at now with rule change and occupied true (from presenceStep)", () => {
        expect(houseModeCommand(houseWorld(), "away")).toEqual([
          {
            kind: "saveThermostats",
            state: {
              ...EMPTY_THERMOSTAT_STATE,
              house: {
                ...INITIAL_HOUSE_STATE,
                forced: { mode: "away", at: NOW_MS, rule: "change", occupied: true },
              },
            },
          },
        ]);
      });
    });
    describe("With a rule of its own", () => {
      it("saves that rule in place of the setting's", () => {
        expect(savedForce(houseModeCommand(houseWorld(), "home", "cleared"))).toEqual({
          mode: "home",
          at: NOW_MS,
          rule: "cleared",
          occupied: true,
        });
      });
      it("replaces the rule of the same mode forced before", () => {
        const house = makeHouseState({ forced: FORCED_AWAY });
        expect(savedForce(houseModeCommand(houseWorld(house), "away", "cleared"))).toEqual({
          ...FORCED_AWAY,
          at: NOW_MS,
          rule: "cleared",
        });
        const cleared = makeHouseState({ forced: { ...FORCED_AWAY, rule: "cleared" } });
        expect(savedForce(houseModeCommand(houseWorld(cleared), "away", "change"))?.rule).toBe(
          "change",
        );
      });
    });
    describe("With the same mode sent again and no rule", () => {
      it("keeps the rule of the force that is there, with at and occupied of now", () => {
        const forced = { ...FORCED_AWAY, rule: "cleared", occupied: false } as const;
        const house = makeHouseState({ forced });
        expect(savedForce(houseModeCommand(houseWorld(house), "away"))).toEqual({
          mode: "away",
          at: NOW_MS,
          rule: "cleared",
          occupied: true,
        });
      });
      it("keeps `change` too, when the setting says until cleared", () => {
        const house = makeHouseState({ forced: FORCED_AWAY });
        const world = houseWorld(house, "cleared");
        expect(savedForce(houseModeCommand(world, "away"))?.rule).toBe("change");
      });
    });
    describe("With another mode and no rule", () => {
      it("takes the setting's rule", () => {
        const house = makeHouseState({ forced: { ...FORCED_AWAY, rule: "cleared" } });
        expect(savedForce(houseModeCommand(houseWorld(house), "home"))).toEqual({
          mode: "home",
          at: NOW_MS,
          rule: "change",
          occupied: true,
        });
      });
    });
    describe("With auto and a force", () => {
      it("clears the force", () => {
        const house = makeHouseState({ forced: FORCED_AWAY });
        expect(houseModeCommand(houseWorld(house), "auto")).toEqual([
          { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
        ]);
      });
    });
    describe("With auto and no force", () => {
      it("returns no effect", () => {
        expect(houseModeCommand(houseWorld(), "auto")).toEqual([]);
      });
    });
    describe("With the config unreadable", () => {
      it("refuses with config_unreadable", () => {
        const world: World = { ...houseWorld(), configState: "unreadable", thermostats: undefined };
        expect(refusal(() => houseModeCommand(world, "away")).code).toBe("config_unreadable");
      });
    });
    describe("With the state file unreadable", () => {
      it("refuses with state_unreadable", () => {
        const world: World = { ...houseWorld(), thermostats: undefined };
        expect(refusal(() => houseModeCommand(world, "away")).code).toBe("state_unreadable");
      });
    });
  });

  describe("vacationCommand", () => {
    /** An instant in Amsterdam, `YYYY-MM-DDTHH:MM[:SS]`. */
    const at = (text: string): number =>
      Temporal.PlainDateTime.from(text).toZonedDateTime("Europe/Amsterdam").epochMilliseconds;
    const world = (house: HouseState = INITIAL_HOUSE_STATE): World =>
      roomWorld({ thermostats: { ...EMPTY_THERMOSTAT_STATE, house } });
    /** The planned range of the only effect, a `saveThermostats`. */
    const savedPlanned = (effects: readonly Effect[]): HouseState["planned"] => {
      const [effect] = effects;
      if (effects.length !== 1 || effect?.kind !== "saveThermostats") {
        throw new Error("expected one saveThermostats");
      }
      return effect.state.house.planned;
    };
    describe("With 2026-12-18 14:00 to 2026-12-27 18:00", () => {
      it("saves the planned range", () => {
        const range = { from: at("2026-12-18T14:00"), until: at("2026-12-27T18:00") };
        expect(vacationCommand(world(), range)).toEqual([
          {
            kind: "saveThermostats",
            state: { ...EMPTY_THERMOSTAT_STATE, house: { ...INITIAL_HOUSE_STATE, planned: range } },
          },
        ]);
      });
    });
    describe("With 14:00:20 to 18:00:40", () => {
      it("saves from 14:01 and until 18:01 (both rounded up)", () => {
        const range = { from: at("2026-12-18T14:00:20"), until: at("2026-12-27T18:00:40") };
        expect(savedPlanned(vacationCommand(world(), range))).toEqual({
          from: at("2026-12-18T14:01"),
          until: at("2026-12-27T18:01"),
        });
      });
    });
    describe("With from an hour ago", () => {
      it("saves from now", () => {
        const range = { from: NOW_MS - 60 * MINUTE_MS, until: at("2026-12-27T18:00") };
        expect(savedPlanned(vacationCommand(world(), range))?.from).toBe(NOW_MS);
      });
    });
    describe("With 14:00:10 to 14:00:50", () => {
      it("refuses with vacation_range_invalid (equal after rounding)", () => {
        const range = { from: at("2026-12-18T14:00:10"), until: at("2026-12-18T14:00:50") };
        expect(refusal(() => vacationCommand(world(), range)).code).toBe("vacation_range_invalid");
      });
    });
    describe("With until before from", () => {
      it("refuses with vacation_range_invalid", () => {
        const range = { from: at("2026-12-27T18:00"), until: at("2026-12-18T14:00") };
        expect(refusal(() => vacationCommand(world(), range)).code).toBe("vacation_range_invalid");
      });
    });
    describe("With until in the past", () => {
      it("refuses with vacation_range_invalid", () => {
        const range = { from: NOW_MS - 120 * MINUTE_MS, until: NOW_MS - 60 * MINUTE_MS };
        expect(refusal(() => vacationCommand(world(), range)).code).toBe("vacation_range_invalid");
      });
    });
    describe("With undefined", () => {
      it("clears the planned range", () => {
        const planned = { from: at("2026-12-18T14:00"), until: at("2026-12-27T18:00") };
        const house = makeHouseState({ planned });
        expect(vacationCommand(world(house), undefined)).toEqual([
          { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE },
        ]);
      });
    });

    // A running range that ends by hand ends now: the Away delay counts from now (spec).
    const DAY_MS = 24 * 60 * MINUTE_MS;
    const SETTINGS: HouseModeSettings = {
      ...DEFAULT_HOUSE_MODES,
      presence: { ...DEFAULT_HOUSE_MODES.presence, trackers: ["ha:person.igor"] },
    };
    const EMPTY = makeVerdict({ occupied: false, reporting: 1 });
    const EMPTY_MEMO = makePresenceMemo();
    /** The saved house of the only effect, a `saveThermostats`. */
    const savedHouse = (effects: readonly Effect[]): HouseState => {
      const [effect] = effects;
      if (effects.length !== 1 || effect?.kind !== "saveThermostats") {
        throw new Error("expected one saveThermostats");
      }
      return effect.state.house;
    };
    /** The house after `houseStep` at `minutes` after now, everyone still away. */
    const stepped = (house: HouseState, minutes: number): HouseState =>
      houseStep(house, EMPTY, EMPTY_MEMO, undefined, SETTINGS, BUILDER_NOW.add({ minutes })).state;
    /** A range running since three days ago for four more days. */
    const ACTIVE = { from: NOW_MS - 3 * DAY_MS, until: NOW_MS + 4 * DAY_MS };
    /** In the planned vacation, everyone away since just before it began. */
    const AWAY_3_DAYS = makeHouseState({
      mode: "vacation",
      since: ACTIVE.from,
      reason: "planned",
      emptySince: ACTIVE.from - 60 * MINUTE_MS,
      presence: EMPTY_MEMO,
      planned: ACTIVE,
    });

    describe("With an active planned range cleared while everyone has been away 3 days", () => {
      const house = savedHouse(vacationCommand(world(AWAY_3_DAYS), undefined));
      it("clears the planned range", () => {
        expect(house.planned).toBeUndefined();
      });
      it("raises emptySince to now", () => {
        expect(house.emptySince).toBe(NOW_MS);
      });
      it("goes home at the next step, not vacation after_away", () => {
        expect(stepped(house, 0)).toMatchObject({ mode: "home", reason: "presence" });
      });
      it("goes away by presence after the delay", () => {
        expect(stepped(house, 30)).toMatchObject({ mode: "away", reason: "presence" });
      });
    });

    describe("With an active planned range replaced by a later range while everyone has been away 3 days", () => {
      const later = { from: NOW_MS + 2 * DAY_MS, until: NOW_MS + 5 * DAY_MS };
      const house = savedHouse(vacationCommand(world(AWAY_3_DAYS), later));
      it("saves the later range", () => {
        expect(house.planned).toEqual(later);
      });
      it("raises emptySince to now", () => {
        expect(house.emptySince).toBe(NOW_MS);
      });
      it("goes home at the next step, not vacation after_away", () => {
        expect(stepped(house, 0)).toMatchObject({ mode: "home", reason: "presence" });
      });
      it("goes away by presence after the delay", () => {
        expect(stepped(house, 30)).toMatchObject({ mode: "away", reason: "presence" });
      });
    });

    describe("With a planned range for next week cleared while everyone has been away 3 days", () => {
      it("keeps emptySince", () => {
        const planned = { from: NOW_MS + 7 * DAY_MS, until: NOW_MS + 9 * DAY_MS };
        const away = makeHouseState({ ...AWAY_3_DAYS, mode: "away", reason: "presence", planned });
        const house = savedHouse(vacationCommand(world(away), undefined));
        expect(house.emptySince).toBe(away.emptySince);
      });
    });

    describe("With an active planned range cleared while someone is home", () => {
      it("leaves emptySince unset", () => {
        const home = makeHouseState({ planned: ACTIVE });
        expect(savedHouse(vacationCommand(world(home), undefined)).emptySince).toBeUndefined();
      });
    });

    describe("With an active planned range and only its until changed", () => {
      const until = NOW_MS + 6 * DAY_MS;
      const house = savedHouse(vacationCommand(world(AWAY_3_DAYS), { from: ACTIVE.from, until }));
      it("keeps the saved from", () => {
        expect(house.planned).toEqual({ from: ACTIVE.from, until });
      });
      it("keeps emptySince (the range does not end)", () => {
        expect(house.emptySince).toBe(AWAY_3_DAYS.emptySince);
      });
    });

    describe("With an active planned range and a new from between the saved from and now", () => {
      it("keeps the saved from", () => {
        const range = { from: NOW_MS - DAY_MS, until: ACTIVE.until };
        const house = savedHouse(vacationCommand(world(AWAY_3_DAYS), range));
        expect(house.planned?.from).toBe(ACTIVE.from);
      });
    });

    describe("With an active planned range and a new from an hour from now", () => {
      it("saves the new from", () => {
        const range = { from: NOW_MS + 60 * MINUTE_MS, until: ACTIVE.until };
        const house = savedHouse(vacationCommand(world(AWAY_3_DAYS), range));
        expect(house.planned?.from).toBe(NOW_MS + 60 * MINUTE_MS);
      });
    });

    describe("With a range past its end date that waits for an arrival", () => {
      const ARRIVAL: HouseModeSettings = {
        ...SETTINGS,
        vacation: { ...SETTINGS.vacation, end: "arrival" },
      };
      const past = { from: NOW_MS - 3 * DAY_MS, until: NOW_MS - DAY_MS };
      const waiting = makeHouseState({ ...AWAY_3_DAYS, planned: past, goneSince: past.from });
      const base = world(waiting);
      const stored = base.stored ?? FRESH_STORED;
      const settings = { ...stored.config.settings, houseModes: ARRIVAL };
      const trackedWorld: World = {
        ...base,
        stored: { ...stored, config: { ...stored.config, settings } },
        presence: makePresenceInput({
          readings: new Map([["ha:person.igor", makeTrackerReading("not_home", past.from)]]),
        }),
      };
      const after = (house: HouseState, minutes: number): HouseState =>
        houseStep(house, EMPTY, EMPTY_MEMO, undefined, ARRIVAL, BUILDER_NOW.add({ minutes })).state;
      it("clearing it ends the Vacation now", () => {
        expect(after(waiting, 0)).toMatchObject({ mode: "vacation", reason: "planned" });
        const house = savedHouse(vacationCommand(trackedWorld, undefined));
        expect([house.planned, house.emptySince]).toEqual([undefined, NOW_MS]);
        expect(after(house, 0)).toMatchObject({ mode: "home", reason: "presence" });
        expect(after(house, 30)).toMatchObject({ mode: "away", reason: "presence" });
      });
      it("a new end date keeps the saved from", () => {
        const until = NOW_MS + DAY_MS;
        const house = savedHouse(vacationCommand(trackedWorld, { from: past.from, until }));
        expect([house.planned, house.emptySince]).toEqual([
          { from: past.from, until },
          waiting.emptySince,
        ]);
      });
    });

    describe("With a return remembered in the running range", () => {
      const running = { from: NOW_MS - DAY_MS, until: NOW_MS + DAY_MS };
      const returnedAt = NOW_MS - 10 * MINUTE_MS;
      const until = NOW_MS + 2 * DAY_MS;
      const returned = world(makeHouseState({ mode: "vacation", planned: running, returnedAt }));
      it("keeps it when only the end changes", () => {
        const house = savedHouse(vacationCommand(returned, { from: running.from, until }));
        expect(house).toMatchObject({ planned: { from: running.from, until }, returnedAt });
      });
      it("forgets it when the range is cleared or a later one replaces it", () => {
        for (const range of [undefined, { from: NOW_MS + DAY_MS, until }]) {
          expect(savedHouse(vacationCommand(returned, range)).returnedAt).toBeUndefined();
        }
      });
    });
  });

  describe("houseModeCommand and vacationCommand (a pause)", () => {
    describe("With a pause that lasts", () => {
      it("each clears it", () => {
        const paused = { at: NOW_MS - 5 * MINUTE_MS, mode: "away", reason: "presence" } as const;
        const forced = { mode: "away", at: NOW_MS, rule: "change", occupied: false } as const;
        const planned = { from: NOW_MS + 60 * MINUTE_MS, until: NOW_MS + 120 * MINUTE_MS };
        const house = makeHouseState({ reason: "near_home", paused, forced, planned });
        const world = roomWorld({ thermostats: { ...EMPTY_THERMOSTAT_STATE, house } });
        const later = { from: planned.from, until: planned.until + 60 * MINUTE_MS };
        for (const effects of [
          houseModeCommand(world, "home"),
          houseModeCommand(world, "auto"),
          vacationCommand(world, later),
          vacationCommand(world, undefined),
        ]) {
          const [effect] = effects;
          if (effect?.kind !== "saveThermostats") throw new Error("expected saveThermostats");
          expect(effect.state.house.paused).toBeUndefined();
        }
      });
    });
  });

  describe("ignoreEventCommand and vacationCommand (calendar)", () => {
    const HOUR = 60 * MINUTE_MS;
    const DAY = 24 * HOUR;
    const RUNNING = { title: "Vacation", from: NOW_MS - 2 * DAY, until: NOW_MS + 5 * DAY };
    const LATER = { from: NOW_MS + 6 * DAY, until: NOW_MS + 8 * DAY };
    /** In the Vacation of `RUNNING`, everyone away since an hour before it. */
    const onVacation = (options: Partial<HouseState> = {}): HouseState =>
      makeHouseState({
        mode: "vacation",
        since: RUNNING.from,
        reason: "planned",
        emptySince: RUNNING.from - HOUR,
        calendar: makeCalendarMemo({ event: RUNNING, startedAt: RUNNING.from }),
        ...options,
      });
    const worldOf = (house: HouseState): World =>
      roomWorld({ thermostats: { ...EMPTY_THERMOSTAT_STATE, house } });
    const savedHouse = (effects: readonly Effect[]): HouseState => {
      const [effect] = effects;
      if (effects.length !== 1 || effect?.kind !== "saveThermostats") {
        throw new Error("expected one saveThermostats");
      }
      return effect.state.house;
    };

    describe("ignoreEventCommand", () => {
      describe("With an event that runs", () => {
        it("dismisses it and ends the Vacation", () => {
          const paused = { at: NOW_MS - MINUTE_MS, mode: "vacation", reason: "planned" } as const;
          const missedAt = NOW_MS - MINUTE_MS;
          const calendar = makeCalendarMemo({
            event: RUNNING,
            startedAt: RUNNING.from,
            missedAt,
            next: { ...RUNNING, title: "Vacation Yulia", until: RUNNING.until + DAY },
            dismissed: [{ ...RUNNING, title: "Vacation Igor" }],
          });
          const house = savedHouse(
            ignoreEventCommand(worldOf(onVacation({ calendar, paused })), RUNNING),
          );
          expect(house).toEqual({
            ...onVacation(),
            emptySince: NOW_MS,
            calendar: makeCalendarMemo({
              dismissed: [{ ...RUNNING, title: "Vacation Igor" }, RUNNING],
            }),
          });
        });
        it("leaves emptySince unset while somebody is home", () => {
          const house = onVacation({ emptySince: undefined });
          expect(
            savedHouse(ignoreEventCommand(worldOf(house), RUNNING)).emptySince,
          ).toBeUndefined();
        });
      });
      describe("With an event to come", () => {
        it("dismisses it", () => {
          const event = { title: "Vacation", ...LATER };
          const paused = { at: NOW_MS - MINUTE_MS, mode: "away", reason: "presence" } as const;
          const house = makeHouseState({
            emptySince: NOW_MS - DAY,
            paused,
            calendar: makeCalendarMemo({ event }),
          });
          expect(savedHouse(ignoreEventCommand(worldOf(house), event))).toEqual({
            ...house,
            calendar: makeCalendarMemo({ dismissed: [event] }),
          });
        });
      });
      describe("With an event that is dismissed already", () => {
        it("does nothing, also with another one taken since", () => {
          for (const event of [undefined, { title: "Vacation", ...LATER }]) {
            const calendar = makeCalendarMemo({ event, dismissed: [RUNNING] });
            const world = worldOf(makeHouseState({ calendar }));
            expect(ignoreEventCommand(world, { title: RUNNING.title, from: RUNNING.from })).toEqual(
              [],
            );
          }
        });
      });
      describe("With an event that is not the one taken, or with none taken", () => {
        it("refuses with vacation_event_changed, and without the title", () => {
          const next = { title: "Vacation Yulia", ...LATER };
          const calendar = makeCalendarMemo({ event: RUNNING, startedAt: RUNNING.from, next });
          const taken = worldOf(onVacation({ calendar }));
          for (const [world, event] of [
            [taken, { title: "Vacation in Rome", from: RUNNING.from }],
            [taken, { title: RUNNING.title, from: RUNNING.from + DAY }],
            [taken, next],
            [worldOf(makeHouseState({ calendar: makeCalendarMemo() })), RUNNING],
            [worldOf(makeHouseState()), RUNNING],
          ] as const) {
            const refused = refusal(() => ignoreEventCommand(world, event));
            expect([refused.code, refused.data]).toEqual(["vacation_event_changed", {}]);
            expect(refused.message).not.toContain(event.title);
          }
        });
      });
      describe("With an unreadable config or state file", () => {
        it("refuses with config_unreadable, then state_unreadable", () => {
          const world: World = { ...worldOf(onVacation()), thermostats: undefined };
          const unread: World = { ...world, configState: "unreadable" };
          expect(refusal(() => ignoreEventCommand(unread, RUNNING)).code).toBe("config_unreadable");
          expect(refusal(() => ignoreEventCommand(world, RUNNING)).code).toBe("state_unreadable");
        });
      });
    });

    describe("vacationCommand (calendar)", () => {
      describe("With an event that runs and a later range by hand saved", () => {
        it("leaves the running Vacation", () => {
          const house = savedHouse(vacationCommand(worldOf(onVacation()), LATER));
          expect(house).toEqual(onVacation({ planned: LATER }));
        });
      });
      describe("With the range by hand cleared", () => {
        it("leaves the event as it was", () => {
          const house = onVacation({ planned: LATER });
          expect(savedHouse(vacationCommand(worldOf(house), undefined))).toEqual(onVacation());
        });
      });
    });
  });

  describe("withRoomChoice", () => {
    describe("schedule", () => {
      describe("With an existing schedule other than the default", () => {
        const stored = storedWith();
        const next = withRoomChoice(
          stored,
          BUILDER_ROOM,
          { kind: "schedule", scheduleId: "night" },
          NOW_MS,
        );
        it("the entry's scheduleId is set", () => {
          expect(entryOf(next)?.scheduleId).toBe("night");
        });
        it("the revision rises by one", () => {
          expect(next.revision).toBe(stored.revision + 1);
        });
        it("haChanges ends with a schedule item", () => {
          const item: HaChangeItem = {
            kind: "schedule",
            areaId: BUILDER_ROOM,
            entityId: undefined,
            scheduleId: "night",
            rule: undefined,
            setting: undefined,
            value: undefined,
          };
          expect(next.haChanges.at(-1)?.items).toEqual([item]);
        });
      });
      describe("With the default schedule", () => {
        it("the entry's scheduleId is cleared", () => {
          const next = withRoomChoice(
            storedWith({ scheduleId: "night" }),
            BUILDER_ROOM,
            { kind: "schedule", scheduleId: "default" },
            NOW_MS,
          );
          expect(entryOf(next)?.scheduleId).toBeUndefined();
        });
      });
      describe("With an unknown schedule id", () => {
        it("throws ChangeRefused schedule_unknown", () => {
          const refused = refusal(() =>
            withRoomChoice(
              storedWith(),
              BUILDER_ROOM,
              { kind: "schedule", scheduleId: "gone" },
              NOW_MS,
            ),
          );
          expect([refused.code, refused.data]).toEqual([
            "schedule_unknown",
            { scheduleId: "gone" },
          ]);
        });
      });
      describe("With a room that has no entry while the config holds the most entries it may", () => {
        it("throws ChangeRefused room_unknown", () => {
          const base = storedWith();
          const rooms = new Map<string, RoomEntry>();
          const entry = entryOf(base);
          if (entry === undefined) throw new Error("no entry");
          for (let i = 0; i < MAX_ROOMS; i++) rooms.set(`area_${String(i)}`, entry);
          const stored: StoredConfig = { ...base, config: { ...base.config, rooms } };
          const refused = refusal(() =>
            withRoomChoice(stored, BUILDER_ROOM, { kind: "schedule", scheduleId: "night" }, NOW_MS),
          );
          expect([refused.code, refused.data]).toEqual(["room_unknown", { roomId: BUILDER_ROOM }]);
        });
      });
      describe("With a room that has no entry", () => {
        it("an entry is created with that schedule", () => {
          const next = withRoomChoice(
            storedWith(),
            "attic",
            { kind: "schedule", scheduleId: "night" },
            NOW_MS,
          );
          expect(entryOf(next, "attic")).toEqual({
            scheduleId: "night",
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
          });
        });
      });
    });

    describe("override_end", () => {
      describe("With manual", () => {
        it("the entry's overrideEnd is manual and haChanges ends with an override_end item with rule manual", () => {
          const next = withRoomChoice(
            storedWith(),
            BUILDER_ROOM,
            { kind: "override_end", rule: "manual" },
            NOW_MS,
          );
          const item: HaChangeItem = {
            kind: "override_end",
            areaId: BUILDER_ROOM,
            entityId: undefined,
            scheduleId: undefined,
            rule: "manual",
            setting: undefined,
            value: undefined,
          };
          expect([entryOf(next)?.overrideEnd, next.haChanges.at(-1)?.items]).toEqual([
            "manual",
            [item],
          ]);
        });
      });
      describe("With the rule the entry already has", () => {
        it("returns the same stored config", () => {
          const stored = storedWith({ overrideEnd: "timer" });
          const next = withRoomChoice(
            stored,
            BUILDER_ROOM,
            { kind: "override_end", rule: "timer" },
            NOW_MS,
          );
          expect(next).toBe(stored);
        });
      });
    });

    describe("child_lock", () => {
      const item = (value: string): HaChangeItem => ({
        kind: "child_lock_setting",
        areaId: BUILDER_ROOM,
        entityId: undefined,
        scheduleId: undefined,
        rule: undefined,
        setting: "child_lock",
        value,
      });
      describe("With child_lock always on a room without one", () => {
        const stored = storedWith();
        const next = withRoomChoice(
          stored,
          BUILDER_ROOM,
          { kind: "child_lock", policy: "always" },
          NOW_MS,
        );
        it("sets the entry's childLock always and makes a new revision", () => {
          expect([entryOf(next)?.childLock, next.revision]).toEqual([
            "always",
            stored.revision + 1,
          ]);
        });
        it("logs a child_lock_setting item with value always and the room's area id", () => {
          expect(next.haChanges.at(-1)?.items).toEqual([item("always")]);
        });
      });
      describe("With child_lock undefined on a room that has always", () => {
        const next = withRoomChoice(
          storedWith({ childLock: "always" }),
          BUILDER_ROOM,
          { kind: "child_lock", policy: undefined },
          NOW_MS,
        );
        it("clears the entry's childLock", () => {
          expect(entryOf(next)?.childLock).toBeUndefined();
        });
        it("logs value default", () => {
          expect(next.haChanges.at(-1)?.items).toEqual([item("default")]);
        });
      });
      describe("With child_lock always on a room that already has always", () => {
        it("returns stored itself", () => {
          const stored = storedWith({ childLock: "always" });
          const next = withRoomChoice(
            stored,
            BUILDER_ROOM,
            { kind: "child_lock", policy: "always" },
            NOW_MS,
          );
          expect(next).toBe(stored);
        });
      });
    });
  });

  describe("withHouseChildLock", () => {
    describe("With when_away while the house has off", () => {
      const stored = storedWith();
      const next = withHouseChildLock(stored, "when_away", NOW_MS);
      it("sets settings.childLock when_away and makes a new revision", () => {
        expect([next.config.settings.childLock, next.revision]).toEqual([
          "when_away",
          stored.revision + 1,
        ]);
      });
      it("logs a child_lock_setting item with no area id", () => {
        const item: HaChangeItem = {
          kind: "child_lock_setting",
          areaId: undefined,
          entityId: undefined,
          scheduleId: undefined,
          rule: undefined,
          setting: "child_lock",
          value: "when_away",
        };
        expect(next.haChanges.at(-1)?.items).toEqual([item]);
      });
    });
    describe("With the same value", () => {
      it("returns stored itself", () => {
        const stored = storedWith();
        expect(withHouseChildLock(stored, "off", NOW_MS)).toBe(stored);
      });
    });
  });

  describe("withRoomChoice, window choices", () => {
    describe("With window_limit none", () => {
      const next = withRoomChoice(
        storedWith(),
        BUILDER_ROOM,
        { kind: "window_limit", limitMs: undefined },
        NOW_MS,
      );
      it("sets the entry's limitMs to none", () => {
        expect(entryOf(next)?.window.limitMs).toBe("none");
      });
      it("records an HA change item window_setting with setting limit_min and value none", () => {
        const item: HaChangeItem = {
          kind: "window_setting",
          areaId: BUILDER_ROOM,
          entityId: undefined,
          scheduleId: undefined,
          rule: undefined,
          setting: "limit_min",
          value: "none",
        };
        expect(next.haChanges.at(-1)?.items).toEqual([item]);
      });
    });
    describe("With window_limit 4 h", () => {
      it("sets the entry's limitMs to 4 h and records the minutes", () => {
        const next = withRoomChoice(
          storedWith(),
          BUILDER_ROOM,
          { kind: "window_limit", limitMs: 4 * 60 * MINUTE_MS },
          NOW_MS,
        );
        expect([entryOf(next)?.window.limitMs, next.haChanges.at(-1)?.items[0]?.value]).toEqual([
          4 * 60 * MINUTE_MS,
          "240",
        ]);
      });
    });
    describe("With window_enabled false for a room with no entry", () => {
      it("creates the entry with window.enabled false", () => {
        const next = withRoomChoice(
          storedWith(),
          "attic",
          { kind: "window_enabled", on: false },
          NOW_MS,
        );
        expect(entryOf(next, "attic")?.window).toEqual({ ...NO_WINDOW_PATCH, enabled: false });
      });
    });
    describe("With window_temperature on", () => {
      it("sets window.temperature.enabled only", () => {
        const next = withRoomChoice(
          storedWith(),
          BUILDER_ROOM,
          { kind: "window_temperature", on: true },
          NOW_MS,
        );
        expect(entryOf(next)?.window).toEqual({
          ...NO_WINDOW_PATCH,
          temperature: { ...NO_WINDOW_PATCH.temperature, enabled: true },
        });
      });
    });
    describe("With window_action off, window_end stopped_falling and window_manual_change ignore", () => {
      it("sets action, temperature.end and manualChange", () => {
        let next = storedWith();
        next = withRoomChoice(next, BUILDER_ROOM, { kind: "window_action", action: "off" }, NOW_MS);
        next = withRoomChoice(
          next,
          BUILDER_ROOM,
          { kind: "window_end", end: "stopped_falling" },
          NOW_MS,
        );
        next = withRoomChoice(
          next,
          BUILDER_ROOM,
          { kind: "window_manual_change", manualChange: "ignore" },
          NOW_MS,
        );
        expect(entryOf(next)?.window).toEqual({
          ...NO_WINDOW_PATCH,
          action: "off",
          temperature: { ...NO_WINDOW_PATCH.temperature, end: "stopped_falling" },
          manualChange: "ignore",
        });
      });
    });
    describe("With season_off_action off", () => {
      const next = withRoomChoice(
        storedWith(),
        BUILDER_ROOM,
        { kind: "season_off_action", action: "off" },
        NOW_MS,
      );
      it("sets the entry's seasonOff.action to off", () => {
        expect(entryOf(next)?.seasonOff).toEqual({ ...NO_SEASON_OFF_PATCH, action: "off" });
      });
      it("records an HA change item season_off_setting with setting action and value off", () => {
        const item: HaChangeItem = {
          kind: "season_off_setting",
          areaId: BUILDER_ROOM,
          entityId: undefined,
          scheduleId: undefined,
          rule: undefined,
          setting: "action",
          value: "off",
        };
        expect(next.haChanges.at(-1)?.items).toEqual([item]);
      });
    });
    describe("With season_manual_change ignore for a room with no entry", () => {
      it("creates the entry with seasonOff.manualChange ignore", () => {
        const next = withRoomChoice(
          storedWith(),
          "attic",
          { kind: "season_manual_change", manualChange: "ignore" },
          NOW_MS,
        );
        expect(entryOf(next, "attic")?.seasonOff).toEqual({
          ...NO_SEASON_OFF_PATCH,
          manualChange: "ignore",
        });
      });
    });
    describe("With house_manual_change ignore", () => {
      const next = withRoomChoice(
        storedWith(),
        BUILDER_ROOM,
        { kind: "house_manual_change", manualChange: "ignore" },
        NOW_MS,
      );
      it("sets the entry's houseModeChange to ignore", () => {
        expect(entryOf(next)?.houseModeChange).toBe("ignore");
      });
      it("records an HA change item house_mode_setting with setting house_mode_change and value ignore", () => {
        const item: HaChangeItem = {
          kind: "house_mode_setting",
          areaId: BUILDER_ROOM,
          entityId: undefined,
          scheduleId: undefined,
          rule: undefined,
          setting: "house_mode_change",
          value: "ignore",
        };
        expect(next.haChanges.at(-1)?.items).toEqual([item]);
      });
    });
    describe("With a house_manual_change equal to the entry's value", () => {
      it("returns stored itself", () => {
        const stored = storedWith({ houseModeChange: "ignore" });
        const next = withRoomChoice(
          stored,
          BUILDER_ROOM,
          { kind: "house_manual_change", manualChange: "ignore" },
          NOW_MS,
        );
        expect(next).toBe(stored);
      });
    });
    describe("With a choice equal to the entry's value", () => {
      it("returns stored itself", () => {
        const stored = storedWith({ window: { ...NO_WINDOW_PATCH, action: "off" } });
        const next = withRoomChoice(
          stored,
          BUILDER_ROOM,
          { kind: "window_action", action: "off" },
          NOW_MS,
        );
        expect(next).toBe(stored);
      });
      it("returns stored itself for a season choice too", () => {
        const stored = storedWith({ seasonOff: { ...NO_SEASON_OFF_PATCH, action: "off" } });
        const next = withRoomChoice(
          stored,
          BUILDER_ROOM,
          { kind: "season_off_action", action: "off" },
          NOW_MS,
        );
        expect(next).toBe(stored);
      });
    });
  });

  describe("thermostatStateToRaw", () => {
    describe("With an override whose target is NaN", () => {
      it("throws a RangeError naming the room", () => {
        const state: ThermostatState = {
          rooms: new Map([[BUILDER_ROOM, makeThermostat({ target: Number.NaN })]]),
          valves: new Map(),
          windows: new Map(),
          season: NO_SEASON,
          holds: new Map(),
          house: INITIAL_HOUSE_STATE,
          houseHolds: new Map(),
          heatOutputs: new Map(),
          notices: new Map(),
        };
        expect(() => thermostatStateToRaw(state)).toThrow(RangeError);
        expect(() => thermostatStateToRaw(state)).toThrow(BUILDER_ROOM);
      });
    });
    describe("With a valve's saved week holding Infinity", () => {
      it("throws a RangeError naming the valve", () => {
        const expectation: ValveExpectation = {
          roomId: BUILDER_ROOM,
          confirmed: undefined,
          sent: [],
          week: { key: "week-key", values: [17, Number.POSITIVE_INFINITY] },
          written: undefined,
          previous: undefined,
        };
        const state: ThermostatState = {
          rooms: new Map(),
          valves: new Map([[BUILDER_VALVE, expectation]]),
          windows: new Map(),
          season: NO_SEASON,
          holds: new Map(),
          house: INITIAL_HOUSE_STATE,
          houseHolds: new Map(),
          heatOutputs: new Map(),
          notices: new Map(),
        };
        expect(() => thermostatStateToRaw(state)).toThrow(RangeError);
        expect(() => thermostatStateToRaw(state)).toThrow(BUILDER_VALVE);
      });
    });
  });

  describe("thermostatStateToRaw / thermostatStateFromRaw", () => {
    describe("With an override from a valve, an off from the api, a valve confirmed auto scheduled with a saved, a written and a previous week and one sent heat 22, and a taken-over valve", () => {
      it("they round-trip", () => {
        const confirmed: ValveExpectation = {
          roomId: BUILDER_ROOM,
          confirmed: { mode: "auto", setpoint: 20, scheduled: true },
          sent: [
            {
              wanted: { mode: "heat", setpoint: 22, scheduled: false },
              at: NOW_MS - MINUTE_MS,
              from: { mode: "auto", setpoint: undefined },
            },
          ],
          week: { key: "week-key", values: [17, 20] },
          written: { key: "week-key", values: [17, 20] },
          previous: { key: "old-key", values: [16, 21] },
        };
        const takenOver: ValveExpectation = {
          roomId: "bedroom",
          confirmed: undefined,
          sent: [],
          week: undefined,
          written: undefined,
          previous: undefined,
        };
        const state: ThermostatState = {
          rooms: new Map<string, Thermostat>([
            [
              BUILDER_ROOM,
              makeThermostat({ target: 21.5, preset: "comfort", origin: VALVE_ORIGIN }),
            ],
            ["bedroom", makeThermostat({ kind: "off", rule: "manual", endsAt: undefined })],
          ]),
          valves: new Map([
            [BUILDER_VALVE, confirmed],
            [V2, takenOver],
          ]),
          windows: new Map(),
          season: NO_SEASON,
          holds: new Map(),
          house: INITIAL_HOUSE_STATE,
          houseHolds: new Map(),
          heatOutputs: new Map(),
          notices: new Map(),
        };
        const raw: unknown = JSON.parse(JSON.stringify(thermostatStateToRaw(state)));
        expect(thermostatStateFromRaw(raw)).toEqual(state);
      });
    });
    describe("With no valves key", () => {
      it("valves is an empty map", () => {
        expect(thermostatStateFromRaw(withoutKey(RAW_EMPTY, "valves"))?.valves).toEqual(new Map());
      });
    });
    describe("With five sent entries", () => {
      it("the newest four are kept", () => {
        const sent = [18, 19, 20, 21, 22].map((setpoint, i) =>
          rawSent("heat", setpoint, NOW_MS - i * MINUTE_MS),
        );
        const state = thermostatStateFromRaw(rawWithSent(sent));
        const kept = state?.valves.get(BUILDER_VALVE)?.sent.map((write) => write.wanted.setpoint);
        expect(kept).toEqual([18, 19, 20, 21]);
      });
    });
    describe("With a valve without room", () => {
      it("undefined", () => {
        const raw = { ...RAW_EMPTY, valves: { [BUILDER_VALVE]: { sent: [] } } };
        expect(thermostatStateFromRaw(raw)).toBeUndefined();
      });
    });
    describe("With two sent entries of equal wanted states", () => {
      it("the newer is kept", () => {
        const sent = [rawSent("heat", 22, NOW_MS - 2 * MINUTE_MS), rawSent("heat", 22, NOW_MS)];
        const state = thermostatStateFromRaw(rawWithSent(sent));
        const kept = state?.valves.get(BUILDER_VALVE)?.sent.map((write) => write.at);
        expect(kept).toEqual([NOW_MS]);
      });
    });
    describe('With an entry of kind "boost"', () => {
      it("thermostatStateFromRaw is undefined", () => {
        const raw = {
          rooms: {
            [BUILDER_ROOM]: {
              kind: "boost",
              target: 23,
              rule: "timer",
              origin: { source: "api" },
              since: NOW_MS,
            },
          },
          windows: {},
          season: {},
          holds: {},
          house: RAW_HOUSE,
          house_holds: {},
          heat_outputs: {},
          notices: {},
        };
        expect(thermostatStateFromRaw(raw)).toBeUndefined();
      });
    });
    describe("With an override without target", () => {
      it("undefined", () => {
        const raw = {
          rooms: {
            [BUILDER_ROOM]: {
              kind: "override",
              rule: "manual",
              origin: { source: "api" },
              since: NOW_MS,
            },
          },
          windows: {},
          season: {},
          holds: {},
          house: RAW_HOUSE,
          house_holds: {},
          heat_outputs: {},
          notices: {},
        };
        expect(thermostatStateFromRaw(raw)).toBeUndefined();
      });
    });
    describe("With an unknown key", () => {
      it("undefined", () => {
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, extra: true })).toBeUndefined();
      });
    });
    describe("With only empty windows, season, holds, house_holds and heat_outputs objects and the initial house", () => {
      it("EMPTY_THERMOSTAT_STATE", () => {
        expect(
          thermostatStateFromRaw({
            windows: {},
            season: {},
            holds: {},
            house: RAW_HOUSE,
            house_holds: {},
            heat_outputs: {},
            notices: {},
          }),
        ).toEqual(EMPTY_THERMOSTAT_STATE);
      });
    });
  });

  describe("thermostatStateFromRaw", () => {
    describe("With a document missing windows, season, holds, house, house_holds, heat_outputs and notices", () => {
      it("gives empty maps, no season force or gate, house home since 0 for reason untracked", () => {
        const raw = { rooms: RAW_EMPTY.rooms, valves: RAW_EMPTY.valves };
        expect(thermostatStateFromRaw(raw)).toEqual({
          rooms: new Map(),
          valves: new Map(),
          windows: new Map(),
          season: { forced: undefined, gate: undefined },
          holds: new Map(),
          house: {
            mode: "home",
            since: 0,
            reason: "untracked",
            emptySince: undefined,
            presence: undefined,
            forced: undefined,
            planned: undefined,
            notifiedAt: undefined,
          },
          houseHolds: new Map(),
          heatOutputs: new Map(),
          notices: new Map(),
        });
      });
    });
    describe("With each of windows, season, holds, house, house_holds, heat_outputs and notices missing alone", () => {
      it("gives that section's default and reads the others", () => {
        const sections = [
          "windows",
          "season",
          "holds",
          "house",
          "house_holds",
          "heat_outputs",
          "notices",
        ];
        for (const key of sections) {
          expect(thermostatStateFromRaw(withoutKey(RAW_EMPTY, key)), key).toEqual(
            EMPTY_THERMOSTAT_STATE,
          );
        }
      });
    });
    describe("With an empty document", () => {
      it("gives EMPTY_THERMOSTAT_STATE", () => {
        expect(thermostatStateFromRaw({})).toEqual(EMPTY_THERMOSTAT_STATE);
      });
    });
    describe("With a document holding version 6", () => {
      it("reads it and ignores the key", () => {
        const raw = {
          version: 6,
          ...RAW_EMPTY,
          holds: { [BUILDER_ROOM]: { since: NOW_MS } },
        };
        expect(thermostatStateFromRaw(raw)).toEqual({
          ...EMPTY_THERMOSTAT_STATE,
          holds: new Map([[BUILDER_ROOM, { since: NOW_MS, droppedAt: undefined }]]),
        });
      });
    });
    describe("With a document holding version 1, 99, a text or null", () => {
      it("reads it and ignores the key", () => {
        for (const version of [1, 99, "six", null]) {
          expect(thermostatStateFromRaw({ version, ...RAW_EMPTY }), String(version)).toEqual(
            EMPTY_THERMOSTAT_STATE,
          );
        }
      });
    });
    describe("With an unknown key, or a malformed rooms, house or heat_outputs section (guard)", () => {
      it("gives undefined", () => {
        const raws = [
          { ...RAW_EMPTY, extra: true },
          { ...RAW_EMPTY, rooms: [] },
          { ...RAW_EMPTY, rooms: { [BUILDER_ROOM]: { kind: "boost" } } },
          { ...RAW_EMPTY, house: { mode: "home" } },
          { ...RAW_EMPTY, house: "home" },
          { ...RAW_EMPTY, heat_outputs: { boiler: { on: true } } },
          { ...RAW_EMPTY, heat_outputs: [] },
        ];
        for (const raw of raws) {
          expect(thermostatStateFromRaw(raw), JSON.stringify(raw)).toBeUndefined();
        }
      });
    });
    describe("With a windows entry", () => {
      it("reads the opening", () => {
        const raw = {
          ...RAW_EMPTY,
          windows: {
            [BUILDER_ROOM]: { started_at: NOW_MS - 2 * 60 * MINUTE_MS, limit_at: NOW_MS },
          },
        };
        expect(thermostatStateFromRaw(raw)?.windows).toEqual(
          new Map([
            [
              BUILDER_ROOM,
              makeOpening({ startedAt: NOW_MS - 2 * 60 * MINUTE_MS, limitAt: NOW_MS }),
            ],
          ]),
        );
      });
    });
    describe("With an opening that was notified", () => {
      it("reads notifiedAt", () => {
        const raw = {
          ...RAW_EMPTY,
          windows: { [BUILDER_ROOM]: { started_at: NOW_MS - MINUTE_MS, notified_at: NOW_MS } },
        };
        expect(thermostatStateFromRaw(raw)?.windows.get(BUILDER_ROOM)?.notifiedAt).toBe(NOW_MS);
      });
    });
    describe("With an opening whose notified_at is -1", () => {
      it("is unreadable", () => {
        const raw = {
          ...RAW_EMPTY,
          windows: { [BUILDER_ROOM]: { started_at: NOW_MS, notified_at: -1 } },
        };
        expect(thermostatStateFromRaw(raw)).toBeUndefined();
      });
    });
    describe("With an opening whose started_at is -1", () => {
      it("is unreadable", () => {
        const raw = { ...RAW_EMPTY, windows: { [BUILDER_ROOM]: { started_at: -1 } } };
        expect(thermostatStateFromRaw(raw)).toBeUndefined();
      });
    });
    describe("With season.forced, season.gate and a hold", () => {
      it("reads them", () => {
        const raw = {
          ...RAW_EMPTY,
          season: {
            forced: { season: "summer", at: NOW_MS - MINUTE_MS, until: NOW_MS + 60 * MINUTE_MS },
            gate: { state: "closed", since: NOW_MS - 2 * MINUTE_MS },
          },
          holds: {
            [BUILDER_ROOM]: { since: NOW_MS - 3 * MINUTE_MS, dropped_at: NOW_MS },
            bedroom: { since: NOW_MS - 4 * MINUTE_MS },
          },
        };
        const state = thermostatStateFromRaw(raw);
        expect([state?.season, state?.holds]).toEqual([
          {
            forced: { season: "summer", at: NOW_MS - MINUTE_MS, until: NOW_MS + 60 * MINUTE_MS },
            gate: { state: "closed", since: NOW_MS - 2 * MINUTE_MS },
          },
          new Map([
            [BUILDER_ROOM, { since: NOW_MS - 3 * MINUTE_MS, droppedAt: NOW_MS }],
            ["bedroom", { since: NOW_MS - 4 * MINUTE_MS, droppedAt: undefined }],
          ]),
        ]);
      });
    });
    describe('With forced.season "spring"', () => {
      it("is unreadable", () => {
        const forced = { season: "spring", at: NOW_MS, until: NOW_MS + MINUTE_MS };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, season: { forced } })).toBeUndefined();
      });
    });
    describe('With gate.state "ajar"', () => {
      it("is unreadable", () => {
        const gate = { state: "ajar", since: NOW_MS };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, season: { gate } })).toBeUndefined();
      });
    });
    describe("With a hold whose since is -1", () => {
      it("is unreadable", () => {
        const holds = { [BUILDER_ROOM]: { since: -1 } };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, holds })).toBeUndefined();
      });
    });
    describe("With house and house_holds", () => {
      it("reads them", () => {
        const raw = {
          ...RAW_EMPTY,
          house: {
            mode: "away",
            since: NOW_MS - 60 * MINUTE_MS,
            reason: "presence",
            empty_since: NOW_MS - 90 * MINUTE_MS,
            presence: { occupied: false, unknown_since: NOW_MS - 2 * MINUTE_MS, lost_at: NOW_MS },
            forced: { mode: "vacation", at: NOW_MS - MINUTE_MS, rule: "cleared", occupied: true },
            planned: { from: NOW_MS + 60 * MINUTE_MS, until: NOW_MS + 120 * MINUTE_MS },
            notified_at: NOW_MS - 59 * MINUTE_MS,
          },
          house_holds: {
            [BUILDER_ROOM]: { since: NOW_MS - 3 * MINUTE_MS, dropped_at: NOW_MS },
            bedroom: { since: NOW_MS - 4 * MINUTE_MS },
          },
        };
        const state = thermostatStateFromRaw(raw);
        expect([state?.house, state?.houseHolds]).toEqual([
          {
            mode: "away",
            since: NOW_MS - 60 * MINUTE_MS,
            reason: "presence",
            emptySince: NOW_MS - 90 * MINUTE_MS,
            presence: makePresenceMemo({
              unknownSince: NOW_MS - 2 * MINUTE_MS,
              lostAt: NOW_MS,
            }),
            forced: { mode: "vacation", at: NOW_MS - MINUTE_MS, rule: "cleared", occupied: true },
            planned: { from: NOW_MS + 60 * MINUTE_MS, until: NOW_MS + 120 * MINUTE_MS },
            notifiedAt: NOW_MS - 59 * MINUTE_MS,
          },
          new Map([
            [BUILDER_ROOM, { since: NOW_MS - 3 * MINUTE_MS, droppedAt: NOW_MS }],
            ["bedroom", { since: NOW_MS - 4 * MINUTE_MS, droppedAt: undefined }],
          ]),
        ]);
      });
    });
    describe('With house.mode "holiday"', () => {
      it("is unreadable", () => {
        const house = { ...RAW_HOUSE, mode: "holiday" };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house })).toBeUndefined();
      });
    });
    describe("With planned.until before planned.from", () => {
      it("is unreadable", () => {
        const house = { ...RAW_HOUSE, planned: { from: NOW_MS, until: NOW_MS - MINUTE_MS } };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house })).toBeUndefined();
      });
    });
    describe('With house.reason "party", forced.rule "never", an unknown house key, or an instant that is -1 or not finite', () => {
      it("is unreadable", () => {
        const forced = { mode: "away", at: NOW_MS, rule: "never", occupied: true };
        const houses = [
          { ...RAW_HOUSE, reason: "party" },
          { ...RAW_HOUSE, forced },
          { ...RAW_HOUSE, extra: true },
          { ...RAW_HOUSE, empty_since: -1 },
          { ...RAW_HOUSE, since: Number.POSITIVE_INFINITY },
        ];
        for (const house of houses) {
          expect(thermostatStateFromRaw({ ...RAW_EMPTY, house }), JSON.stringify(house)).toBe(
            undefined,
          );
        }
      });
    });
  });

  describe("thermostatStateFromRaw / thermostatStateToRaw", () => {
    describe("With heat_outputs a on since 1000 with pulse, and b off", () => {
      it("reads them back equal", () => {
        const state: ThermostatState = {
          ...EMPTY_THERMOSTAT_STATE,
          heatOutputs: new Map([
            ["a", { on: true, since: 1000, pulse: true }],
            ["b", { on: false, since: 0, pulse: false }],
          ]),
        };
        const raw: unknown = JSON.parse(JSON.stringify(thermostatStateToRaw(state)));
        expect(thermostatStateFromRaw(raw)).toEqual(state);
      });
    });
    describe("With heat_outputs {}", () => {
      it("reads no entry", () => {
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, heat_outputs: {} })?.heatOutputs).toEqual(
          new Map(),
        );
      });
    });
    describe('With an entry since -1, missing pulse, on "yes", or an unknown key', () => {
      it("returns undefined", () => {
        const entries = [
          { on: true, since: -1, pulse: false },
          { on: true, since: 1000 },
          { on: "yes", since: 1000, pulse: false },
          { on: true, since: 1000, pulse: false, extra: 1 },
        ];
        for (const entry of entries) {
          const raw = { ...RAW_EMPTY, heat_outputs: { a: entry } };
          expect(thermostatStateFromRaw(raw), JSON.stringify(entry)).toBeUndefined();
        }
      });
    });
    describe("With a heat output since -1", () => {
      it("thermostatStateToRaw throws a RangeError naming the network", () => {
        const state: ThermostatState = {
          ...EMPTY_THERMOSTAT_STATE,
          heatOutputs: new Map([["a", { on: true, since: -1, pulse: false }]]),
        };
        expect(() => thermostatStateToRaw(state)).toThrow(RangeError);
        expect(() => thermostatStateToRaw(state)).toThrow("network a");
      });
    });
    describe("With a network id __proto__", () => {
      it("reads its entry back equal", () => {
        const state: ThermostatState = {
          ...EMPTY_THERMOSTAT_STATE,
          heatOutputs: new Map([["__proto__", { on: true, since: 1000, pulse: false }]]),
        };
        const raw: unknown = JSON.parse(JSON.stringify(thermostatStateToRaw(state)));
        expect(thermostatStateFromRaw(raw)).toEqual(state);
      });
    });
    describe("With EMPTY_THERMOSTAT_STATE", () => {
      it("writes heat_outputs {} and notices {}", () => {
        expect(thermostatStateToRaw(EMPTY_THERMOSTAT_STATE).heat_outputs).toEqual({});
        expect(thermostatStateToRaw(EMPTY_THERMOSTAT_STATE).notices).toEqual({});
      });
    });
    describe("With a notice entry with only severity and since, and one with every instant", () => {
      const state: ThermostatState = {
        ...EMPTY_THERMOSTAT_STATE,
        notices: new Map([
          [
            "valve_silent:valve:v1",
            {
              severity: "error",
              since: 1000,
              shownAt: undefined,
              pushedAt: undefined,
              triedAt: undefined,
            },
          ],
          [
            "frost_floor:room:kitchen",
            { severity: "critical", since: 1000, shownAt: 2000, pushedAt: 3000, triedAt: 4000 },
          ],
        ]),
      };
      it("writes shown_at, pushed_at and tried_at only when set", () => {
        expect(thermostatStateToRaw(state).notices).toEqual({
          "valve_silent:valve:v1": { severity: "error", since: 1000 },
          "frost_floor:room:kitchen": {
            severity: "critical",
            since: 1000,
            shown_at: 2000,
            pushed_at: 3000,
            tried_at: 4000,
          },
        });
      });
      it("reads them back equal", () => {
        const raw: unknown = JSON.parse(JSON.stringify(thermostatStateToRaw(state)));
        expect(thermostatStateFromRaw(raw)).toEqual(state);
      });
    });
    describe("With a notice shown_at -1", () => {
      it("thermostatStateToRaw throws a RangeError naming the problem", () => {
        const state: ThermostatState = {
          ...EMPTY_THERMOSTAT_STATE,
          notices: new Map([
            [
              "valve_silent:valve:v1",
              {
                severity: "error",
                since: 1000,
                shownAt: -1,
                pushedAt: undefined,
                triedAt: undefined,
              },
            ],
          ]),
        };
        expect(() => thermostatStateToRaw(state)).toThrow(RangeError);
        expect(() => thermostatStateToRaw(state)).toThrow("valve_silent:valve:v1");
      });
    });
  });

  describe("thermostatStateFromRaw / thermostatStateToRaw (the warm hours after a Vacation)", () => {
    describe("With `warmUntil`", () => {
      it("reads back what it wrote; a file without it loads", () => {
        const house = makeHouseState({ warmUntil: NOW_MS + 60 * MINUTE_MS });
        const raw: unknown = JSON.parse(
          JSON.stringify(thermostatStateToRaw({ ...EMPTY_THERMOSTAT_STATE, house })),
        );
        expect(raw).toMatchObject({ house: { warm_until: NOW_MS + 60 * MINUTE_MS } });
        expect(thermostatStateFromRaw(raw)?.house).toEqual(house);
        const old = thermostatStateFromRaw({ ...RAW_EMPTY, house: RAW_HOUSE })?.house;
        expect(old).toStrictEqual(INITIAL_HOUSE_STATE);
      });
      it("is unreadable, and not written, with an instant of -1", () => {
        const raw = { ...RAW_EMPTY, house: { ...RAW_HOUSE, warm_until: -1 } };
        expect(thermostatStateFromRaw(raw)).toBeUndefined();
        const house = makeHouseState({ warmUntil: -1 });
        expect(() => thermostatStateToRaw({ ...EMPTY_THERMOSTAT_STATE, house })).toThrow(
          RangeError,
        );
      });
    });
  });

  describe("thermostatStateFromRaw / thermostatStateToRaw (an arrival, a pause)", () => {
    describe("With an arrival waiting, a return, a pause and `goneSince`", () => {
      const house = makeHouseState({
        mode: "home",
        since: NOW_MS - 5 * MINUTE_MS,
        reason: "near_home",
        goneSince: NOW_MS - 90 * MINUTE_MS,
        arrivedAt: NOW_MS - 2 * MINUTE_MS,
        returnedAt: NOW_MS - 3 * MINUTE_MS,
        paused: { at: NOW_MS - 5 * MINUTE_MS, mode: "vacation", reason: "after_away" },
      });
      const raw: unknown = JSON.parse(
        JSON.stringify(thermostatStateToRaw({ ...EMPTY_THERMOSTAT_STATE, house })),
      );
      it("reads back what it wrote; a 0.12.0 file has none of them", () => {
        expect(raw).toMatchObject({
          house: {
            gone_since: NOW_MS - 90 * MINUTE_MS,
            arrived_at: NOW_MS - 2 * MINUTE_MS,
            returned_at: NOW_MS - 3 * MINUTE_MS,
            paused: { at: NOW_MS - 5 * MINUTE_MS, mode: "vacation", reason: "after_away" },
          },
        });
        expect(thermostatStateFromRaw(raw)?.house).toEqual(house);
        const old = thermostatStateFromRaw({ ...RAW_EMPTY, house: RAW_HOUSE })?.house;
        expect(old).toStrictEqual(INITIAL_HOUSE_STATE);
        expect(Object.keys(old ?? {})).toEqual(
          expect.arrayContaining(["goneSince", "arrivedAt", "returnedAt", "paused", "calendar"]),
        );
        expect(thermostatStateToRaw(EMPTY_THERMOSTAT_STATE).house).toStrictEqual(RAW_HOUSE);
      });
      it("is unreadable with an instant of -1 or a reason nobody knows", () => {
        const paused = { at: NOW_MS, mode: "away", reason: "presence" };
        for (const broken of [
          { gone_since: -1 },
          { arrived_at: -1 },
          { returned_at: -1 },
          { paused: { ...paused, at: -1 } },
          { paused: { ...paused, reason: "party" } },
        ]) {
          expect(
            thermostatStateFromRaw({ ...RAW_EMPTY, house: { ...RAW_HOUSE, ...broken } }),
            JSON.stringify(broken),
          ).toBeUndefined();
        }
      });
    });
  });

  describe("thermostatStateFromRaw / thermostatStateToRaw (calendar)", () => {
    const event = { title: "Отпуск, Vacation", from: NOW_MS, until: NOW_MS + 60 * MINUTE_MS };
    const withCalendar = (options: Partial<CalendarMemo>): ThermostatState => ({
      ...EMPTY_THERMOSTAT_STATE,
      house: makeHouseState({ calendar: makeCalendarMemo(options) }),
    });
    /** The `calendar` of the house as the file holds it. */
    const written = (options: Partial<CalendarMemo>): Record<string, unknown> =>
      (
        JSON.parse(JSON.stringify(thermostatStateToRaw(withCalendar(options)))) as {
          house: { calendar: Record<string, unknown> };
        }
      ).house.calendar;

    describe("With an event taken and two dismissed", () => {
      const dismissed = [event, { ...event, title: "Vacation Igor" }];
      const full = {
        event: { ...event, from: NOW_MS - MINUTE_MS },
        startedAt: NOW_MS - 3 * MINUTE_MS,
        missedAt: NOW_MS - 2 * MINUTE_MS,
        next: { ...event, title: "Vacation Yulia" },
        arrivedAt: NOW_MS - MINUTE_MS,
        dismissed,
      };
      it("reads back what it wrote; a 0.12.0 file has none", () => {
        expect(written(full)).toEqual({
          ref: "ha:calendar.family",
          match: "Vacation",
          event: full.event,
          started_at: full.startedAt,
          missed_at: full.missedAt,
          next: full.next,
          arrived_at: full.arrivedAt,
          dismissed,
        });
        const house = { ...RAW_HOUSE, calendar: written(full) };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house })).toEqual(withCalendar(full));
        expect(written({})).toEqual({ ref: "ha:calendar.family", match: "Vacation" });
        const none = { ...RAW_HOUSE, calendar: written({}) };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house: none })).toEqual(withCalendar({}));
        const old = thermostatStateFromRaw({ ...RAW_EMPTY, house: RAW_HOUSE })?.house;
        expect(old?.calendar).toBeUndefined();
      });
    });
    describe("With an instant of -1, an event that does not end after it starts, or no ref", () => {
      it("drops the calendar alone, listed as house.calendar, and keeps the rest", () => {
        const base = { ref: "ha:calendar.family", match: "Vacation" };
        const over = { ...event, until: event.from };
        for (const broken of [
          { ...base, started_at: -1 },
          { ...base, missed_at: -1 },
          { ...base, arrived_at: -1 },
          { ...base, event: over },
          { ...base, event: { ...event, from: -1 } },
          { ...base, event: { ...event, title: 5 } },
          { ...base, next: over },
          { ...base, dismissed: [over] },
          { ...base, dismissed: event },
          { match: "Vacation" },
          { ref: "ha:calendar.family" },
          { ...base, place: "Rome" },
          [base],
          null,
        ]) {
          const planned = { from: NOW_MS, until: NOW_MS + MINUTE_MS };
          const house = { ...RAW_HOUSE, planned, calendar: broken };
          expect(readThermostatState({ ...RAW_EMPTY, house }), JSON.stringify(broken)).toEqual({
            state: { ...EMPTY_THERMOSTAT_STATE, house: makeHouseState({ planned }) },
            dropped: ["house.calendar"],
          });
        }
      });
      it("is listed beside a notice that does not read", () => {
        const house = { ...RAW_HOUSE, calendar: {} };
        const raw = { ...RAW_EMPTY, house, notices: { bad: {} } };
        expect(readThermostatState(raw)?.dropped).toEqual(["house.calendar", "notices.bad"]);
      });
      it("leaves the state unreadable for any other bad part of the house", () => {
        const calendar = { ref: "ha:calendar.family", match: "Vacation" };
        const paused = { at: -1, mode: "away", reason: "presence" };
        const house = { ...RAW_HOUSE, calendar, paused };
        expect(readThermostatState({ ...RAW_EMPTY, house })).toBeUndefined();
      });
      it("is not written, and the error does not hold the title", () => {
        const over = { ...event, until: event.from };
        for (const broken of [
          { startedAt: -1 },
          { event: over },
          { event: { ...event, from: -1 } },
          { dismissed: [over] },
        ]) {
          const write = (): unknown => thermostatStateToRaw(withCalendar(broken));
          expect(write).toThrow(RangeError);
          expect(write).not.toThrow("Vacation");
        }
      });
    });
  });

  describe("thermostatStateFromRaw / thermostatStateToRaw (presence memo)", () => {
    const withMemo = (presence: PresenceMemo): ThermostatState => ({
      ...EMPTY_THERMOSTAT_STATE,
      house: makeHouseState({ presence }),
    });
    /** The `presence` of the house as the file holds it. */
    const written = (presence: PresenceMemo): unknown =>
      (
        JSON.parse(JSON.stringify(thermostatStateToRaw(withMemo(presence)))) as {
          house: { presence: unknown };
        }
      ).house.presence;

    describe("With a file of 0.12.0", () => {
      it("reads no far and no silent tracker", () => {
        const house = { ...RAW_HOUSE, presence: { occupied: true, lost_at: NOW_MS } };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house })?.house.presence).toEqual({
          occupied: true,
          unknownSince: undefined,
          lostAt: NOW_MS,
          far: [],
          trackers: new Map(),
        });
      });
    });
    describe("With far and silent trackers", () => {
      const memo = makePresenceMemo({
        far: ["ha:person.igor", "ha:person.guest"],
        trackers: new Map<string, TrackerMemo>([
          ["ha:person.igor", { home: false, silentSince: undefined }],
          ["ha:person.yulia", { home: true, silentSince: NOW_MS - 3 * MINUTE_MS }],
          ["ha:person.new", { home: undefined, silentSince: 0 }],
        ]),
      });
      it("reads back what it wrote", () => {
        expect(written(memo)).toEqual({
          occupied: false,
          far: ["ha:person.igor", "ha:person.guest"],
          trackers: {
            "ha:person.igor": { home: false },
            "ha:person.yulia": { home: true, silent_since: NOW_MS - 3 * MINUTE_MS },
            "ha:person.new": { silent_since: 0 },
          },
        });
        const house = { ...RAW_HOUSE, presence: written(memo) };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house })?.house.presence).toEqual(memo);
      });
    });
    describe("With none", () => {
      it("writes the presence memo as 0.12.0 does", () => {
        expect(written(makePresenceMemo({ occupied: true, lostAt: NOW_MS }))).toStrictEqual({
          occupied: true,
          lost_at: NOW_MS,
        });
      });
    });
    describe("With a tracker's silent_since -1", () => {
      it("is unreadable, and is not written", () => {
        const trackers = { "ha:person.igor": { silent_since: -1 } };
        const house = { ...RAW_HOUSE, presence: { occupied: true, trackers } };
        expect(thermostatStateFromRaw({ ...RAW_EMPTY, house })).toBeUndefined();
        const memo = makePresenceMemo({
          trackers: new Map([["ha:person.igor", { home: undefined, silentSince: -1 }]]),
        });
        expect(() => thermostatStateToRaw(withMemo(memo))).toThrow(RangeError);
      });
    });
  });

  describe("readThermostatState", () => {
    const VALID = { severity: "error", since: 1000 };
    const VALID_ENTRY = {
      severity: "error",
      since: 1000,
      shownAt: undefined,
      pushedAt: undefined,
      triedAt: undefined,
    };

    describe("With one notice entry of an unknown severity and one valid entry", () => {
      const raw = {
        ...RAW_EMPTY,
        notices: { bad: { severity: "fatal", since: 1000 }, good: VALID },
      };
      it("keeps the valid entry", () => {
        expect(readThermostatState(raw)?.state.notices).toEqual(new Map([["good", VALID_ENTRY]]));
      });
      it("drops the bad one and lists notices.<its id> in dropped", () => {
        expect(readThermostatState(raw)?.dropped).toEqual(["notices.bad"]);
      });
    });
    describe("With a notice entry holding a negative shown_at, an unknown key, or no since", () => {
      it("drops it and lists it", () => {
        const entries = [
          { severity: "error", since: 1000, shown_at: -1 },
          { severity: "error", since: 1000, extra: 1 },
          { severity: "error" },
          { severity: "error", since: -1 },
          "error",
        ];
        for (const entry of entries) {
          const raw = { ...RAW_EMPTY, notices: { a: entry, good: VALID } };
          expect(readThermostatState(raw), JSON.stringify(entry)).toEqual({
            state: { ...EMPTY_THERMOSTAT_STATE, notices: new Map([["good", VALID_ENTRY]]) },
            dropped: ["notices.a"],
          });
        }
      });
    });
    describe("With notices that is a list or a number", () => {
      it('gives an empty notices map and dropped ["notices"]', () => {
        for (const notices of [[VALID], 3]) {
          expect(readThermostatState({ ...RAW_EMPTY, notices }), JSON.stringify(notices)).toEqual({
            state: EMPTY_THERMOSTAT_STATE,
            dropped: ["notices"],
          });
        }
      });
    });
    describe("With every notice entry valid", () => {
      it("gives dropped []", () => {
        const raw = { ...RAW_EMPTY, notices: { good: VALID } };
        expect(readThermostatState(raw)?.dropped).toEqual([]);
      });
    });
    describe("With a malformed holds section and a malformed notice entry", () => {
      it("gives undefined (the state stays unreadable)", () => {
        const raw = { ...RAW_EMPTY, holds: [], notices: { bad: { severity: "fatal", since: 1 } } };
        expect(readThermostatState(raw)).toBeUndefined();
      });
    });
  });

  describe("thermostatStateFromRaw", () => {
    describe("With a malformed notice entry", () => {
      it("gives the state without that entry", () => {
        const raw = {
          ...RAW_EMPTY,
          holds: { [BUILDER_ROOM]: { since: NOW_MS } },
          notices: { bad: { severity: "fatal", since: 1000 } },
        };
        expect(thermostatStateFromRaw(raw)).toEqual({
          ...EMPTY_THERMOSTAT_STATE,
          holds: new Map([[BUILDER_ROOM, { since: NOW_MS, droppedAt: undefined }]]),
        });
      });
    });
  });

  describe("thermostatStateToRaw", () => {
    describe("Round trip", () => {
      fcTest.prop([arbThermostatState])(
        "reading what it writes gives the same state (property)",
        (state) => {
          const raw: unknown = JSON.parse(JSON.stringify(thermostatStateToRaw(state)));
          expect(thermostatStateFromRaw(raw)).toEqual(state);
        },
      );
    });
  });
});

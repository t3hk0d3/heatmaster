import { fc, test as fcTest } from "@fast-check/vitest";
import {
  ABSENCE_MODES,
  END_RULES,
  PRESET_NAMES,
  absenceCelsius,
  clampTarget,
  defaultEnd,
  effectivePresets,
  houseModeSetting,
  newOverrideEndsAt,
  resolveRooms,
  resolveWeek,
  roomMode,
  roomStatus,
  seasonsAndModesToRaw,
  validateConfig,
} from "@heatmaster/core";
import type {
  AbsenceMode,
  Config,
  EndRule,
  RawSchedule,
  ResolvedWeek,
  Room,
  RoomView,
  Schedule,
  SyncState,
  ValveStatus,
} from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { roomForm } from "../../src/panel/config-form.ts";
import type { RawDocument } from "../../src/panel/config-form.ts";
import { HOUR_MS, defaultPick, fitTarget, resolvedEnd } from "../../src/panel/end-choice.ts";
import type { EndPick } from "../../src/panel/end-choice.ts";
import { WEIGHTS } from "../../src/panel/hm-room-sensors.ts";
import { LONGEST_HOURS } from "../../src/panel/hm-room-setup.ts";
import { modeEffect } from "../../src/panel/mode-effect.ts";
import { scheduleSync } from "../../src/panel/schedule-sync.ts";
import { roomView, scheduleView, stateView, valveView } from "../builders.ts";
import { withValue } from "../settings-sample.ts";
import { WHOLE, refusedPaths } from "./core-config.ts";

const NOW = 1_750_000_000_000;
const NOW_ZONED = Temporal.Instant.fromEpochMilliseconds(NOW).toZonedDateTimeISO("UTC");

const withRoom = (entry: RawDocument): RawDocument => ({ ...WHOLE, rooms: { living: entry } });

type Resolved = Readonly<{ config: Config; room: Room; schedule: Schedule; week: ResolvedWeek }>;

/** The room as the core resolves it from the configuration, with its schedule. */
function resolved(raw: RawDocument): Resolved {
  const config = validateConfig(raw);
  const rooms = new Map([["living", { name: "Living room", valveIds: ["z2m:0x1"] }]]);
  const [room] = resolveRooms(config, { rooms, ignored: [] }).rooms;
  const [schedule] = config.schedules;
  if (room === undefined || schedule === undefined) throw new Error("the core resolved no room");
  const week = resolveWeek(schedule.defaultWeek, effectivePresets(config, room));
  return { config, room, schedule, week };
}

/** What the core says of a room with valves in these states. */
function coreSync(valves: readonly SyncState[]): SyncState {
  const { room, week } = resolved(WHOLE);
  const temperature = { value: 20, used: [], stale: [], invalid: [], pending: [] };
  const statuses = valves.map((sync): ValveStatus => ({
    valveId: "z2m:0x1",
    name: "Valve",
    membership: "managed",
    liveness: "live",
    mode: undefined,
    setpoint: undefined,
    target: undefined,
    running: undefined,
    sync,
    syncReason: undefined,
    battery: undefined,
    childLock: undefined,
    heatNetwork: undefined,
    heatNetworkSource: undefined,
  }));
  const none = undefined;
  const parts = [none, none, none, none, none, none] as const;
  return roomStatus(room, week, temperature, "fresh", statuses, NOW_ZONED, ...parts).sync;
}

/** An object without the keys that are undefined. */
const given = (keys: RawDocument): RawDocument =>
  Object.fromEntries(Object.entries(keys).filter(([, value]) => value !== undefined));

const halves = (min: number, max: number) =>
  fc.integer({ min: min * 2, max: max * 2 }).map((n) => n / 2);

describe("contract: rooms", () => {
  describe("roomForm", () => {
    it("shows what the core takes for a sensor, a contact and an entry with nothing set", () => {
      const raw = withRoom({
        sensors: [{ ref: "ha:sensor.one" }],
        contacts: [{ ref: "ha:binary_sensor.one" }],
      });
      const { sensors, contacts, houseModes, heatRequest } = resolved(raw).room;
      expect(roomForm(raw, "living")).toMatchObject({ sensors, contacts, houseModes, heatRequest });
    });
  });

  describe("the longest override", () => {
    const refused = (hours: number) => refusedPaths(withRoom({ override_max_h: hours }));
    it("the core accepts every choice", () => {
      expect(LONGEST_HOURS.flatMap(refused)).toEqual([]);
    });
    it("the core refuses the next one below and above", () => {
      const next = [Math.min(...LONGEST_HOURS) - 1, Math.max(...LONGEST_HOURS) + 1];
      expect(next.map((hours) => refused(hours).length)).toEqual([1, 1]);
    });
  });

  describe("the weight of a sensor", () => {
    const refused = (weight: number) =>
      refusedPaths(withRoom({ sensors: [{ ref: "ha:sensor.one", weight }] }));
    it("the core accepts its lowest and its highest value", () => {
      expect([WEIGHTS.min, WEIGHTS.max].map(refused)).toEqual([[], []]);
    });
    it("the core refuses the next one below and above", () => {
      const path = "rooms.living.sensors[0].weight";
      expect([WEIGHTS.min - WEIGHTS.step, WEIGHTS.max + WEIGHTS.step].map(refused)).toEqual([
        [path],
        [path],
      ]);
    });
  });

  describe("resolvedEnd / defaultPick", () => {
    const shown = (pick: EndPick, view: RoomView): number | undefined => {
      const end = resolvedEnd(pick, view, NOW);
      if (end.kind === "too_late") throw new Error("only an instant is too late");
      return end.kind === "at" ? end.at : undefined;
    };
    fcTest.prop([
      fc.constantFrom(...END_RULES),
      fc.integer({ min: 15, max: 1440 }),
      fc.option(fc.integer({ min: 1, max: 168 }), { nil: undefined }),
      fc.integer({ min: 1, max: 24 }),
    ])("a change ends when the core ends it", (rule, minutes, longest, hours) => {
      const entry = {
        override_end: rule,
        override_duration_min: minutes,
        override_max_h: longest,
      };
      const raw = withValue(withRoom(given(entry)), "settings.override_max_h", undefined);
      const { room, week } = resolved(raw);
      const endOf = (own: EndRule, durationMs?: number): number | undefined =>
        newOverrideEndsAt({ rule: own, durationMs, until: undefined }, room, week, NOW_ZONED);
      const { overrideEnd, overrideDurationMs, overrideMaxMs } = room;
      const nextChangeEndAt = endOf("next_change");
      const view = roomView({
        overrideEnd,
        overrideDurationMs,
        ...(overrideMaxMs === undefined ? {} : { overrideMaxMs }),
        ...(nextChangeEndAt === undefined ? {} : { nextChangeEndAt }),
      });
      expect(shown(defaultPick(view, undefined), view)).toBe(
        newOverrideEndsAt(defaultEnd(room), room, week, NOW_ZONED),
      );
      expect(shown({ kind: "hours", hours }, view)).toBe(endOf("timer", hours * HOUR_MS));
      expect(shown({ kind: "cancel" }, view)).toBe(endOf("manual"));
    });
  });

  describe("fitTarget", () => {
    fcTest.prop([
      fc.integer({ min: 0, max: 400 }).map((tenths) => tenths / 10),
      halves(4, 18),
      halves(18, 35),
    ])("holds a target as the core does", (celsius, min, max) => {
      expect(fitTarget(celsius, roomView({ minTemp: min, maxTemp: max }))).toBe(
        clampTarget(celsius, { min, max }),
      );
    });
  });

  describe("modeEffect", () => {
    const target = fc.oneof(fc.constantFrom(...PRESET_NAMES), halves(4, 35));
    const own = fc.oneof(fc.constantFrom(undefined, "follow", "ignore"), target);
    fcTest.prop([
      fc.record({ away: target, vacation: target }),
      fc.record({ away: own, vacation: own }),
      fc.constantFrom(undefined, "follow", "ignore"),
      fc.option(halves(4, 35), { nil: undefined }),
      fc.boolean(),
    ])("a room gets what the core gives it", (house, own, houseModes, eco, occupied) => {
      const document: RawSchedule = { ...scheduleView().document, house_modes: given(own) };
      const settings = ABSENCE_MODES.reduce<RawDocument>(
        (now, mode) => withValue(now, `settings.house_modes.${mode}.target`, house[mode]),
        withRoom(given({ house_modes: houseModes, presets: given({ eco }) })),
      );
      const { config, room, schedule } = resolved({ ...settings, schedules: [document] });
      const state = stateView({
        schedules: [scheduleView({ document })],
        seasonsAndModes: seasonsAndModesToRaw(config.settings),
        rooms: [
          roomView({
            scheduleId: room.scheduleId,
            houseModes: room.houseModes,
            presets: effectivePresets(config, room),
          }),
        ],
      });
      const settingFor = (mode: AbsenceMode) => houseModeSetting(schedule, mode);
      for (const mode of ABSENCE_MODES) {
        const takes = roomMode(mode, occupied, settingFor("away"), settingFor("vacation"));
        const celsius =
          takes === undefined || room.houseModes === "ignore"
            ? undefined
            : absenceCelsius(config, room, settingFor(takes), takes);
        expect(modeEffect(mode, state, { occupied, at: NOW })?.min).toBe(celsius);
      }
    });
  });

  describe("scheduleSync", () => {
    const syncs = fc.constantFrom<SyncState>(
      "in_sync",
      "pending",
      "unverified",
      "held",
      "not_holding",
      "frozen",
    );
    fcTest.prop([fc.array(syncs, { minLength: 1, maxLength: 4 })])(
      "the worst of a room's valves is the one that the core says of the room",
      (valves) => {
        const views = valves.map((sync, n) => valveView({ valveId: `z2m:${String(n)}`, sync }));
        const state = stateView({
          rooms: [roomView({ scheduleId: "home", valveIds: views.map(({ valveId }) => valveId) })],
          valves: views,
        });
        expect(scheduleSync(state, "home").worst).toBe(coreSync(valves));
      },
    );
  });
});

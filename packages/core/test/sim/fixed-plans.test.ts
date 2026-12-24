import { describe, expect, it } from "vitest";
import { BUCKET, WEEKDAYS, START_TOKENS, resolveRooms } from "../../src/index.ts";
import { Z2M_KEYS } from "../../src/profiles/sonoff-codec.ts";
import { HOUR_MS, MINUTE_MS, SIM_START_MS, STEP_MS, desiredTexts, kindsOf } from "./driver.ts";
import {
  ALT_VACATION_CELSIUS,
  MODELS,
  SLOTS,
  VALVE_IDS,
  modelMembership,
  weekMissedAfterRelease,
  weeksMissedInRow,
} from "./faults.ts";
import { BUILDER_NOW } from "../builders.ts";
import {
  IDS,
  DAY_WINDOW_MS,
  valveOf,
  payloadOf,
  checkSlots,
  daysWritten,
  thermostatOf,
  describeState,
  execute,
  PLAN_MS,
} from "./properties.ts";
import type { ForcedSeason, HouseState, Thermostat, Weekday } from "../../src/index.ts";
import type { Fault, FaultPlan, Rig, RoomName, Slot } from "./faults.ts";
import type { DayTexts } from "./valve.ts";
import type { Id, Report } from "./properties.ts";

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("plans that fast-check does not reach often", () => {
    const initial = {
      trvzbSelect: "local_temperature",
      zbtSelect: "local_temperature",
      zbtGroup: 1,
      intervalMin: 5,
      offsets: [0, 0],
    } as const;
    const nothingBroken = (report: Report): void => {
      for (const id of IDS) expect(report.get(id) ?? [], id).toEqual([]);
    };
    const waits = (hours: number): Fault[] =>
      Array.from({ length: hours / 4 }, (): Fault => ({ k: "wait", seconds: 14400 }));
    /** The most requests (refreshes, publishes, setpoint writes) in any 24 h window. */
    const busiest = (rig: Rig, valveId: string): number => {
      const times = rig.sim
        .log()
        .flatMap(({ at, effect }) =>
          "valveId" in effect &&
          effect.valveId === valveId &&
          ["refresh", "publish", "publishSetpoint"].includes(effect.kind)
            ? [at]
            : [],
        );
      return Math.max(
        0,
        ...times.map((t) => times.filter((u) => u <= t && u > t - DAY_WINDOW_MS).length),
      );
    };

    describe("With a valve removed from its room, a person changing its source, and the link down for an hour", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          ...waits(4),
          { k: "place", valve: 0, room: null },
          { k: "wait", seconds: 120 },
          { k: "person", valve: 0, change: { what: "setpoint", celsius: 5 } },
          { k: "person", valve: 0, change: { what: "select", select: "remote_temperature" } },
          { k: "link", name: "z2m", up: false },
          { k: "wait", seconds: 3600 },
        ],
      };
      it(
        "the release does not finish from stale state, and every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With a TRVZB that answers a refresh between two steps, then the link down until quiesce", () => {
      // Found by seed 1264016427. The answer is handed over by the edit, outside a step, and the
      // link coming back forgets its token before the next step: only the message shows it.
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "rejoin", valve: 0 },
          { k: "wait", seconds: 30 },
          { k: "edit", schedule: "default", variant: 0 },
          { k: "link", name: "z2m", up: false },
        ],
      };
      it(
        "it is asked at 390 s and again at 450 s, heard in between, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const asks = rig.sim.effectsOf(VALVE_IDS[0], "refresh").map((e) => e.at / 1000);
          expect(asks.filter((t) => t >= 390 && t <= 450)).toEqual([390, 450]);
          const startMs = rig.sim.now() - rig.sim.elapsed();
          // Heard: a message whose last_seen is newer than every one before it.
          let newest = "";
          const heard = rig.sim.messages().flatMap(({ at, deviceId, lifeToken }) => {
            if (deviceId !== VALVE_IDS[0] || lifeToken === undefined || lifeToken <= newest) {
              return [];
            }
            newest = lifeToken;
            return [(at - startMs) / 1000];
          });
          expect(heard.filter((t) => t >= 390 && t < 450)).not.toEqual([]);
        },
        PLAN_MS,
      );
    });

    describe("With a TRVZB captured in auto at its week's value in force, 16, set to heat at 22 by a person, then removed from its room", () => {
      const plan: FaultPlan = {
        initial,
        steps: [
          ...waits(4),
          { k: "person", valve: 0, change: { what: "mode", mode: "heat" } },
          { k: "person", valve: 0, change: { what: "setpoint", celsius: 22 } },
          { k: "wait", seconds: 120 },
          { k: "place", valve: 0, room: null },
          { k: "wait", seconds: 3600 },
        ],
      };
      it(
        "a valve captured in auto with setpoint 16 ends in auto, whatever its setpoint",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const released = rig.sim
            .ledger()
            ?.released.find((r) => r.record.valveId === VALVE_IDS[0]);
          expect(released?.record.originals).toMatchObject({ system_mode: "auto", setpoint: 16 });
          expect(rig.sim.valve(VALVE_IDS[0]).truth().mode).toBe("auto");
        },
        PLAN_MS,
      );
    });

    describe("With a crash after the first effect of a join, made by the tick once the valve is placed again", () => {
      const plan: FaultPlan = {
        initial,
        steps: [
          ...waits(4),
          { k: "place", valve: 0, room: null },
          ...waits(4),
          { k: "crash", after: 1 },
          { k: "place", valve: 0, room: "a" },
          { k: "wait", seconds: 600 },
        ],
      };
      it(
        "the valve ends up adopted and in sync, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const world = rig.sim.world();
          expect(kindsOf(world).get(VALVE_IDS[0])).toBe("managed");
          expect(rig.sim.valve(VALVE_IDS[0]).truth().select).toBe("remote_temperature");
        },
        PLAN_MS,
      );
    });

    describe("With a TRV-ZBT that sleeps for two days after both valves were placed", () => {
      const plan: FaultPlan = {
        initial,
        steps: [...waits(4), { k: "sleep", valve: 1 }, { k: "bridgeRestart" }, ...waits(48)],
      };
      it(
        "it is asked 2 min, 10 min and 1 h after the one before, then not any more once it is silent",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const asks = rig.sim
            .effectsOf(VALVE_IDS[1], "refresh")
            .map((e) => e.at / 1000)
            .filter((t) => t < 20 * 3600);
          const first = asks.findIndex((t) => t >= 4 * 3600);
          const gaps = asks
            .slice(first)
            .flatMap((t, i, all) => (i === 0 ? [] : [t - (all[i - 1] ?? 0)]));
          expect(gaps).toHaveLength(3);
          for (const [i, minutes] of [2, 10, 60].entries()) {
            expect(gaps[i]).toBeGreaterThanOrEqual(minutes * 60);
            expect(gaps[i]).toBeLessThan(minutes * 60 + 61);
          }
        },
        PLAN_MS,
      );
    });

    describe("With every write to the TRV-ZBT lost for a day after its week changed", () => {
      const plan: FaultPlan = {
        initial,
        steps: [
          { k: "fate", valve: 1, on: "write", fate: "lose", delaySeconds: 0, count: 500 },
          { k: "edit", schedule: "alt", variant: 2 },
          ...waits(24),
        ],
      };
      it(
        "the week is sent at least once and at most 7 times in 24 h, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          // The change midnight gives Monday's slot a new desired day at 00:02, whose writes count
          // apart, as budget.perGroup counts each desired value apart.
          const sent = new Map<string, number>();
          for (const e of rig.sim.effectsOf(VALVE_IDS[1], "publish")) {
            if (e.at <= 6 * 60 * 1000 || e.at > 24 * HOUR_MS + 6 * 60 * 1000) continue;
            if (e.effect.kind !== "publish" || !Object.hasOwn(e.effect.values, "day_mon")) continue;
            const monday = JSON.stringify(e.effect.values.day_mon);
            sent.set(monday, (sent.get(monday) ?? 0) + 1);
          }
          expect(sent.size).toBeGreaterThanOrEqual(1);
          for (const count of sent.values()) expect(count).toBeLessThanOrEqual(7);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT holding a knob turn when its room's week changes (seed 1481946975, P-keep)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 0, room: "a" },
          { k: "wait", seconds: 30 },
          { k: "knob", valve: 1, clicks: 1 },
          { k: "wait", seconds: 30 },
          { k: "edit", schedule: "alt", variant: 0 },
          { k: "wait", seconds: 30 },
          { k: "edit", schedule: "default", variant: 0 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "the new week's value it takes is not a person's change, and every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT released, managed again in another room, and its first week write lost (seed 1578396460)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 1, room: null },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 2 },
          { k: "wait", seconds: 30 },
          { k: "place", valve: 1, room: "c" },
          { k: "wait", seconds: 14400 },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "P-own covers it now that the TRV-ZBT's days are read back, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          expect(weekMissedAfterRelease(rig.zbtWeekWrites())).toBe(true);
          expect(weeksMissedInRow(rig.zbtWeekWrites())).toBe(false);
          nothingBroken(report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT moved to another room while its window write is in flight (seed 1481946975)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "edit", schedule: "alt", variant: 0 },
          { k: "wait", seconds: 7200 },
          { k: "edit", schedule: "alt", variant: 1 },
          { k: "sensor", room: "b", delta: -2 },
          { k: "wait", seconds: 60 },
          { k: "place", valve: 1, room: "a" },
          { k: "link", name: "z2m", up: false },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "wait", seconds: 30 },
          { k: "wake", valve: 0 },
        ],
        turn: { valve: 0, clicks: -30 },
      };
      // With the TRV-ZBT's days read back (plan 3c), its requests come in another order and this
      // plan no longer moves it while a write is in flight; it stays as a plan that holds.
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT's window ending while its edited week is unconfirmed, its day writes queued (seed 174623252)", () => {
      // The window's end writes `auto`; the TRV-ZBT passes through `heat` at the value of the
      // week it still runs (M14). That half-applied report is Heatmaster's write landing, not a
      // person's change (final review I1).
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "restart" },
          { k: "wait", seconds: 14400 },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 3 },
          { k: "sensor", room: "b", delta: -2 },
          { k: "rejoin", valve: 1 },
          { k: "fate", valve: 1, on: "any", fate: "queue", delaySeconds: 0, count: 6 },
          { k: "edit", schedule: "alt", variant: 0 },
          { k: "wait", seconds: 7200 },
          { k: "loseStore", config: "keep", ledger: "keep" },
          { k: "place", valve: 0, room: "a" },
        ],
        turn: { valve: 0, clicks: -1 },
      };
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the writes of two weeks in a row to the TRV-ZBT lost after it moved rooms (seed 1838578502, second counterexample)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "edit", schedule: "alt", variant: 2 },
          { k: "wait", seconds: 30 },
          { k: "place", valve: 1, room: "a" },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 5 },
          { k: "crash", after: 3 },
          { k: "place", valve: 0, room: null },
          { k: "wait", seconds: 1200 },
          { k: "link", name: "ha", up: false },
          { k: "edit", schedule: "default", variant: 1 },
          { k: "wait", seconds: 30 },
          { k: "wait", seconds: 30 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      // With the TRV-ZBT's days read back (plan 3c), a lost day write is asked for and written
      // again, and this plan no longer loses two weeks in a row; it stays as a plan that holds.
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT's first request lost after it joined, and the schedule edited before its first week was confirmed (seed 1838578502)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 1, room: "a" },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "wait", seconds: 30 },
          { k: "link", name: "ha", up: false },
          { k: "edit", schedule: "default", variant: 0 },
          { k: "wait", seconds: 30 },
          { k: "wait", seconds: 30 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "P-own covers it (one missed write) and every property holds",
        () => {
          const { report, rig } = execute(plan);
          expect(weeksMissedInRow(rig.zbtWeekWrites())).toBe(false);
          nothingBroken(report);
        },
        PLAN_MS,
      );
    });

    /** The plan's steps start at 12:06 on Monday 16 November, once the prelude joined the valves. */
    const STEPS_START_MS = SIM_START_MS + 6 * MINUTE_MS;
    const zone = BUILDER_NOW.timeZoneId;
    /** A wall time in the house's zone, `"2026-11-17T00:02"`. */
    const msOf = (text: string): number =>
      Temporal.PlainDateTime.from(text).toZonedDateTime(zone).epochMilliseconds;
    /** A wait from where the steps before it end (`fromMs`) until the wall time `to`. */
    const waitTo = (fromMs: number, to: string): Fault => ({
      k: "wait",
      seconds: (msOf(to) - fromMs) / 1000,
    });
    /** The day texts of the publishes to a valve made from `fromMs` to `toMs`, with their times. */
    const dayWrites = (
      rig: Rig,
      valveId: string,
      fromMs: number,
      toMs: number,
    ): readonly Readonly<{ at: number; days: Partial<Record<Weekday, string>> }>[] =>
      rig.sim
        .log()
        .filter(({ at }) => at >= fromMs && at <= toMs)
        .flatMap(({ at, effect }) => {
          if (valveOf(effect) !== valveId) return [];
          const days = daysWritten(valveId, effect);
          return Object.keys(days).length === 0 ? [] : [{ at, days }];
        });
    /**
     * The texts a valve of the room should hold at `nowMs` under `forced`, in the rig's config,
     * with the vacation of the house state `house` (none when undefined).
     */
    const textsAt = (
      rig: Rig,
      roomId: RoomName,
      slot: Slot,
      forced: ForcedSeason | undefined,
      nowMs: number,
      house?: HouseState,
    ): DayTexts => {
      const config = rig.model();
      const rooms = resolveRooms(config, modelMembership(["a", "b"])).rooms;
      return desiredTexts(config, rooms, roomId, MODELS[slot], forced, nowMs, house);
    };
    const ROOM_OF: Readonly<Record<Slot, RoomName>> = { 0: "a", 1: "b" };
    /**
     * season.slots at every step from `from` to `to`: these plans are quiet there (no fault, both
     * valves joined by about 14:30), so every moment in it is a quiesced moment, the change
     * midnight included.
     */
    const slotsFrom = (
      rig: Rig,
      found: (id: Id, text: string) => void,
      from: string,
      to: string,
    ): void => {
      rig.onStep(() => {
        const nowMs = rig.sim.now();
        if (nowMs >= msOf(from) && nowMs <= msOf(to)) checkSlots(rig.sim, found);
      });
    };
    /** Runs the plan once, on the first test that asks for it. */
    const lazily = <T>(make: () => T): (() => T) => {
      let made: { value: T } | undefined;
      return () => {
        made ??= { value: make() };
        return made.value;
      };
    };

    describe("With a change on Tuesday, a restart at 23:59 and the HA link down until 00:05 (restart across the change midnight)", () => {
      const restartAt = msOf("2026-11-16T23:59");
      const endAt = msOf("2026-11-17T01:05");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T23:59"),
          { k: "link", name: "ha", up: false },
          { k: "restart" },
          waitTo(restartAt, "2026-11-17T00:05"),
          { k: "link", name: "ha", up: true },
          waitTo(msOf("2026-11-17T00:05"), "2026-11-17T01:05"),
        ],
      };
      /** Per valve, the Tuesday each step from 00:00 to 01:05 found it running, when not winter's. */
      const notWinter: string[] = [];
      /** When the TRVZB was sent a marked schedule write after the restart. */
      const marked: number[] = [];
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T15:00", "2026-11-17T01:05");
          watched.onStep(({ world, result }) => {
            const records = result.memory.valves.get(VALVE_IDS[0])?.groups.schedule?.writes ?? [];
            const nowMs = world.now.epochMilliseconds;
            if (
              nowMs > restartAt &&
              nowMs <= endAt &&
              records.some((r) => r.at === nowMs && r.marked)
            ) {
              marked.push(nowMs);
            }
            if (nowMs < msOf("2026-11-17T00:00") || nowMs > endAt) return;
            for (const slot of SLOTS) {
              const valve = watched.sim.valve(VALVE_IDS[slot]);
              const truth = valve.truth();
              const winter = textsAt(
                watched,
                ROOM_OF[slot],
                slot,
                undefined,
                msOf("2026-11-17T12:00"),
              );
              const running = truth.schedules[slot === 0 ? 1 : truth.activeGroup]?.tue;
              if (running !== winter.tue) {
                notWinter.push(
                  `${VALVE_IDS[slot]} at ${world.now.toPlainTime().toString()}: ${String(running)}`,
                );
              }
            }
          });
        }),
      );
      it(
        "the valves run the winter days from 00:00",
        () => {
          nothingBroken(run().report);
          expect(notWinter).toEqual([]);
        },
        PLAN_MS,
      );
      it(
        "no write burst follows the restart",
        () => {
          const { rig } = run();
          const winterMonday = (slot: Slot): string =>
            textsAt(rig, ROOM_OF[slot], slot, undefined, msOf("2026-11-17T12:00")).mon;
          // The TRVZB: only its marked whole week, as at every start; with Home Assistant down it is
          // sent at 00:02, so it already carries the winter Monday. The TRV-ZBT, whose days are read
          // back and were written ahead: Monday's slot at 00:02 alone.
          const winter = textsAt(rig, "a", 0, undefined, msOf("2026-11-17T12:00"));
          expect(dayWrites(rig, VALVE_IDS[0], restartAt, endAt)).toEqual([
            { at: msOf("2026-11-17T00:02"), days: winter },
          ]);
          expect(marked).toEqual([msOf("2026-11-17T00:02")]);
          expect(dayWrites(rig, VALVE_IDS[1], restartAt, endAt)).toEqual([
            { at: msOf("2026-11-17T00:02"), days: { mon: winterMonday(1) } },
          ]);
        },
        PLAN_MS,
      );
    });

    // At 18:00 rather than at 12:00: the rig's factory TRV-ZBT is still joining until about 14:30.
    describe("With summer forced at 18:00, then the next start", () => {
      const forcedAt = msOf("2026-11-16T18:00");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T18:00"),
          { k: "force", season: "summer" },
          waitTo(forcedAt, "2026-11-17T00:10"),
        ],
      };
      const forced: ForcedSeason = {
        season: "summer",
        at: forcedAt,
        until: msOf("2026-11-17T00:00"),
      };
      /** Per step around the start: the saved force and the one the status shows. */
      const seen: { at: number; saved: boolean; shown: boolean }[] = [];
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T18:01", "2026-11-17T00:10");
          watched.onStep(({ result }) => {
            const nowMs = watched.sim.now();
            if (nowMs < msOf("2026-11-16T23:59") || nowMs > msOf("2026-11-17T00:03")) return;
            seen.push({
              at: nowMs,
              saved: watched.sim.thermostats().season.forced !== undefined,
              shown: result.season?.forced !== undefined,
            });
          });
        }),
      );
      it(
        "today's slot is written at once",
        () => {
          const { report, rig } = run();
          nothingBroken(report);
          for (const slot of SLOTS) {
            const summer = textsAt(rig, ROOM_OF[slot], slot, forced, forcedAt).mon;
            const writes = dayWrites(rig, VALVE_IDS[slot], forcedAt, forcedAt + 30 * 1000);
            expect(
              writes.map((w) => w.days.mon),
              VALVE_IDS[slot],
            ).toEqual([summer]);
          }
        },
        PLAN_MS,
      );
      it(
        "the force ends at the start",
        () => {
          const { rig } = run();
          const at = (text: string) => seen.find((s) => s.at === msOf(text));
          expect(at("2026-11-16T23:59:30")).toMatchObject({ saved: true, shown: true });
          expect(at("2026-11-17T00:00")).toMatchObject({ saved: true, shown: false });
          expect(at("2026-11-17T00:01:30")).toMatchObject({ saved: true, shown: false });
          expect(at("2026-11-17T00:02")).toMatchObject({ saved: false, shown: false });
          for (const slot of SLOTS) {
            const winter = textsAt(rig, ROOM_OF[slot], slot, undefined, msOf("2026-11-17T12:00"));
            const after = dayWrites(
              rig,
              VALVE_IDS[slot],
              msOf("2026-11-17T00:00"),
              msOf("2026-11-17T00:10"),
            );
            expect(
              after.map((w) => w.days),
              VALVE_IDS[slot],
            ).toEqual([{ mon: winter.mon }]);
          }
        },
        PLAN_MS,
      );
    });

    describe("With a TRV-ZBT knob hold through a written-ahead day (knob hold through a written-ahead day)", () => {
      const knobAt = msOf("2026-11-17T00:00:30");
      const endAt = msOf("2026-11-17T01:00");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-17T00:00:30"),
          { k: "knob", valve: 1, clicks: 3 },
          waitTo(knobAt, "2026-11-17T01:00"),
        ],
      };
      /** Room b's thermostat at every step from the knob turn to 01:00. */
      const states: Thermostat[] = [];
      /** What the TRV-ZBT shows at 01:00. */
      let shown: Readonly<{ mode: string; setpoint: number }> | undefined;
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T15:00", "2026-11-17T01:00");
          watched.onStep(() => {
            const nowMs = watched.sim.now();
            if (nowMs > knobAt && nowMs <= endAt) states.push(thermostatOf(watched.sim, "b"));
            if (nowMs === endAt) shown = watched.sim.valve(VALVE_IDS[1]).truth();
          });
        }),
      );
      it(
        "the override is kept",
        () => {
          const { report, rig } = run();
          nothingBroken(report);
          // The day written ahead during the hold: Monday's slot at 00:02.
          expect(dayWrites(rig, VALVE_IDS[1], knobAt, endAt).map((w) => w.at)).toEqual([
            msOf("2026-11-17T00:02"),
          ]);
          // Adopted from the knob's 17.5 at the next step, then the same override until 01:00.
          const adopted = states.findIndex((t) => t.kind === "override");
          expect(adopted).toBeGreaterThanOrEqual(0);
          expect(adopted).toBeLessThanOrEqual(1);
          expect(new Set(states.slice(adopted).map(describeState))).toEqual(
            new Set(["override 17.5"]),
          );
          expect(shown).toMatchObject({ mode: "heat", setpoint: 17.5 });
        },
        PLAN_MS,
      );
      it(
        "no thermostat write is sent",
        () => {
          const { rig } = run();
          // From the day write on: before it, the override's own write took the hold to `heat`.
          const dayAt = msOf("2026-11-17T00:02");
          const writes = rig.sim
            .log()
            .filter(
              ({ at, effect }) => at >= dayAt && at <= endAt && valveOf(effect) === VALVE_IDS[1],
            )
            .filter(({ effect }) => {
              const payload = payloadOf(rig.sim, VALVE_IDS[1], effect);
              return (
                effect.kind === "publishSetpoint" ||
                (payload !== undefined &&
                  (Object.hasOwn(payload, Z2M_KEYS.mode) ||
                    Object.hasOwn(payload, Z2M_KEYS.setpoint)))
              );
            });
          expect(writes).toEqual([]);
        },
        PLAN_MS,
      );
    });

    /** Each valve's room's Vacation °C: `a` follows the house's (frost), `b` (`alt`) its own. */
    const vacationCelsius = (rig: Rig, slot: Slot): number =>
      slot === 0 ? rig.model().presets.frost : ALT_VACATION_CELSIUS;
    /** The thermostat writes (a mode or a setpoint) to a valve from `fromMs` to `toMs`. */
    const thermostatWrites = (rig: Rig, valveId: string, fromMs: number, toMs: number) =>
      rig.sim
        .log()
        .filter(({ at, effect }) => at >= fromMs && at <= toMs && valveOf(effect) === valveId)
        .filter(({ effect }) => {
          const payload = payloadOf(rig.sim, valveId, effect);
          return (
            effect.kind === "publishSetpoint" ||
            (payload !== undefined &&
              (Object.hasOwn(payload, Z2M_KEYS.mode) || Object.hasOwn(payload, Z2M_KEYS.setpoint)))
          );
        });
    /** The day a valve runs today: its group's slot for the weekday of `now`. */
    const runningToday = (
      rig: Rig,
      slot: Slot,
      now: Temporal.ZonedDateTime,
    ): string | undefined => {
      const truth = rig.sim.valve(VALVE_IDS[slot]).truth();
      const day = WEEKDAYS[now.dayOfWeek - 1] ?? "mon";
      return truth.schedules[slot === 0 ? 1 : truth.activeGroup]?.[day];
    };

    // Into the next day: a range that ends on its start day composes room a's five-point winter day
    // into seven points, so the day keeps its normal points (H9's six points). Home Assistant is
    // down from 09:58 to 10:35 and Heatmaster restarts inside the range, at 10:30. (A restart just
    // before the start makes the TRVZB's first message after it its own report at the 10:00 point,
    // in the second of the start write, which that message cannot confirm (M14): plan 1 sends the
    // week again.)
    describe("With a planned range across a restart and the link down at its start", () => {
      const setAt = msOf("2026-11-16T18:00");
      const fromAt = msOf("2026-11-17T10:00");
      const untilAt = msOf("2026-11-18T12:00");
      const downAt = msOf("2026-11-17T09:58");
      const restartAt = msOf("2026-11-17T10:30");
      /** The restart's aftermath: two hours, well before the range's next date. */
      const quietUntil = msOf("2026-11-17T12:30");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T18:00"),
          {
            k: "vacation",
            fromMin: (fromAt - setAt) / MINUTE_MS,
            lengthMin: (untilAt - fromAt) / MINUTE_MS,
          },
          waitTo(setAt, "2026-11-17T09:58"),
          { k: "link", name: "ha", up: false },
          waitTo(downAt, "2026-11-17T10:30"),
          { k: "restart" },
          waitTo(restartAt, "2026-11-17T10:35"),
          { k: "link", name: "ha", up: true },
          waitTo(msOf("2026-11-17T10:35"), "2026-11-18T12:30"),
        ],
      };
      /** Per step inside the range, each valve that did not run at its room's Vacation °C. */
      const notFlat: string[] = [];
      /** The house state as saved, the step after the restart. */
      let saved: HouseState | undefined;
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T15:00", "2026-11-18T12:30");
          watched.onStep(({ world }) => {
            const nowMs = world.now.epochMilliseconds;
            if (nowMs === restartAt + STEP_MS) saved = watched.sim.thermostats().house;
            if (nowMs < fromAt || nowMs >= untilAt) return;
            for (const slot of SLOTS) {
              const truth = watched.sim.valve(VALVE_IDS[slot]).truth();
              if (truth.mode !== "auto" || truth.setpoint !== vacationCelsius(watched, slot)) {
                notFlat.push(
                  `${VALVE_IDS[slot]} at ${world.now.toPlainTime().toString()}: ${truth.mode} ${String(truth.setpoint)}`,
                );
              }
            }
          });
        }),
      );
      it(
        "the valves run the flat days from the start",
        () => {
          nothingBroken(run().report);
          expect(saved?.planned).toEqual({ from: fromAt, until: untilAt });
          expect(notFlat).toEqual([]);
        },
        PLAN_MS,
      );
      it(
        "no write burst follows the restart",
        () => {
          const { rig } = run();
          // The TRVZB: only its marked whole week, as at every start, which already carries the
          // range's flat Tuesday. The TRV-ZBT, whose days are read back and were written ahead:
          // nothing. Neither gets a mode or a setpoint.
          const trvzb = dayWrites(rig, VALVE_IDS[0], restartAt, quietUntil);
          expect(trvzb).toHaveLength(1);
          const at = trvzb[0]?.at ?? 0;
          expect(trvzb[0]?.days).toEqual(textsAt(rig, "a", 0, undefined, at, saved));
          expect(dayWrites(rig, VALVE_IDS[1], restartAt, quietUntil)).toEqual([]);
          for (const valveId of VALVE_IDS) {
            expect(thermostatWrites(rig, valveId, restartAt, quietUntil), valveId).toEqual([]);
          }
        },
        PLAN_MS,
      );
    });

    describe("With away for 25 h, then an arrival at 23:30", () => {
      const arrivalAt = msOf("2026-11-17T23:30");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T22:00"),
          { k: "presence", tracker: 0, state: "not_home" },
          { k: "presence", tracker: 1, state: "not_home" },
          waitTo(msOf("2026-11-16T22:00"), "2026-11-17T23:30"),
          { k: "presence", tracker: 0, state: "home" },
          waitTo(arrivalAt, "2026-11-18T00:01"),
        ],
      };
      /** The house's mode at every step. */
      const modes: { at: number; mode: string | undefined }[] = [];
      /** Each valve in auto at a day of its own while its room is in Vacation. */
      const unconfirmed: string[] = [];
      /** Each valve's Tuesday and Wednesday slots at 23:59:30. */
      const slotsBefore: Partial<Record<Slot, Readonly<{ tue: string; wed: string }>>> = {};
      const run = lazily(() =>
        execute(plan, (watched) => {
          watched.onStep(({ world, result }) => {
            const nowMs = world.now.epochMilliseconds;
            modes.push({ at: nowMs, mode: result.house?.mode });
            if (nowMs === msOf("2026-11-17T23:59:30")) {
              for (const slot of SLOTS) {
                const truth = watched.sim.valve(VALVE_IDS[slot]).truth();
                const days = truth.schedules[slot === 0 ? 1 : truth.activeGroup];
                if (days !== undefined) slotsBefore[slot] = { tue: days.tue, wed: days.wed };
              }
            }
            const house = watched.sim.thermostats().house;
            for (const slot of SLOTS) {
              const status = result.rooms.get(ROOM_OF[slot]);
              if (status?.house?.mode !== "vacation") continue;
              const truth = watched.sim.valve(VALVE_IDS[slot]).truth();
              const wanted = textsAt(watched, ROOM_OF[slot], slot, undefined, nowMs, house);
              const day = WEEKDAYS[world.now.dayOfWeek - 1] ?? "mon";
              if (
                truth.mode === "auto" &&
                truth.setpoint !== vacationCelsius(watched, slot) &&
                runningToday(watched, slot, world.now) !== wanted[day]
              ) {
                unconfirmed.push(
                  `${VALVE_IDS[slot]} at ${world.now.toPlainTime().toString()}: auto ${String(truth.setpoint)}`,
                );
              }
            }
          });
        }),
      );
      it(
        "today's and tomorrow's slots return to normal",
        () => {
          const { report, rig } = run();
          nothingBroken(report);
          // Empty from the tick at 22:00:30: Away 30 min later, Vacation 24 h after that, home at
          // the tick that sees the arrival.
          const at = (text: string) => modes.find((m) => m.at === msOf(text))?.mode;
          expect(at("2026-11-16T22:30")).toBe("home");
          expect(at("2026-11-16T22:30:30")).toBe("away");
          expect(at("2026-11-17T22:30")).toBe("away");
          expect(at("2026-11-17T22:30:30")).toBe("vacation");
          expect(at("2026-11-17T23:30")).toBe("vacation");
          expect(at("2026-11-17T23:30:30")).toBe("home");
          for (const slot of SLOTS) {
            const normal = textsAt(rig, ROOM_OF[slot], slot, undefined, arrivalAt);
            expect(slotsBefore[slot], VALVE_IDS[slot]).toEqual({
              tue: normal.tue,
              wed: normal.wed,
            });
          }
        },
        PLAN_MS,
      );
      it(
        "no valve sits in auto at a normal-week point while its today's day is unconfirmed in a vacation",
        () => {
          run();
          expect(unconfirmed).toEqual([]);
        },
        PLAN_MS,
      );
    });

    describe("With every tracker unavailable for 15 min", () => {
      const goneAt = msOf("2026-11-16T18:00");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T18:00"),
          { k: "presence", tracker: 0, state: "unavailable" },
          { k: "presence", tracker: 1, state: "unavailable" },
          { k: "wait", seconds: 15 * 60 },
          { k: "presence", tracker: 0, state: "home" },
          { k: "presence", tracker: 1, state: "home" },
          { k: "wait", seconds: 10 * 60 },
        ],
      };
      /** The house's mode and reason at every step from the trackers' loss to their return. */
      const seen: { at: number; mode: string | undefined; reason: string | undefined }[] = [];
      const run = lazily(() =>
        execute(plan, (watched) => {
          watched.onStep(({ world, result }) => {
            const nowMs = world.now.epochMilliseconds;
            if (nowMs <= goneAt || nowMs > goneAt + 15 * MINUTE_MS) return;
            seen.push({ at: nowMs, mode: result.house?.mode, reason: result.house?.reason });
          });
        }),
      );
      it(
        "the house stays home until 10 min, then reports no_report",
        () => {
          nothingBroken(run().report);
          // The first tick without a report is at 18:00:30: held for 10 min from it.
          const firstSeen = goneAt + STEP_MS;
          expect(seen.length).toBe(30);
          for (const s of seen) {
            const reason = s.at < firstSeen + 10 * MINUTE_MS ? "presence" : "no_report";
            expect(s, String((s.at - goneAt) / 1000)).toEqual({ at: s.at, mode: "home", reason });
          }
        },
        PLAN_MS,
      );
    });

    describe("With a TRV-ZBT's button pressed to heat at 17 as Away is forced (seed 20261114, P-keep)", () => {
      // The button's heat at the last manual 17 °C is the Away hold's own heat at the Away °C: the
      // hold starting in that tick cannot tell it from its own value, so the turn is unseen.
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 1, room: "a" },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "button", valve: 1 },
          { k: "house", choice: "away" },
          { k: "presence", tracker: 0, state: "home" },
          { k: "wake", valve: 0 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the schedules edited every 5 min for a day, so that only the tokens can stop the writes", () => {
      const edits: Fault[] = [];
      let dv = 0;
      let av = 1;
      for (let i = 0; i < 288; i++) {
        if (i % 2 === 0) {
          dv = (dv + 1) % 3;
          edits.push({ k: "edit", schedule: "default", variant: dv as 0 | 1 | 2 });
        } else {
          av = (av + 1) % 3;
          edits.push({ k: "edit", schedule: "alt", variant: av as 0 | 1 | 2 });
        }
        edits.push({ k: "wait", seconds: 300 });
      }
      const plan: FaultPlan = { initial, steps: edits };
      it(
        "a valve gets about the bucket and its refills in 24 h, never more, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          for (const valveId of VALVE_IDS) {
            const most = busiest(rig, valveId);
            expect(most).toBeGreaterThanOrEqual(BUCKET + 40);
            expect(most).toBeLessThanOrEqual(BUCKET + 48 + START_TOKENS);
          }
        },
        PLAN_MS,
      );
    });
  });
});

import { describe, expect, it } from "vitest";
import { REFILL_MS, SCHEDULE, START_TOKENS } from "../../src/index.ts";
import { makeConfig, membershipOf } from "../builders.ts";
import {
  HOUR_MS,
  MINUTE_MS,
  createSimDriver,
  desiredTexts,
  inSyncValve,
  recordedLedger,
  simRoom,
  valveIdOf,
} from "./driver.ts";
import type { SimDriver } from "./driver.ts";
import type { DayTexts, ValveModel } from "./valve.ts";

const ROOM = "r1";
const VALVE = valveIdOf(1);
const SENSOR = "ha:sensor.r1";
/** The builders' day holds 20 from 06:30 to 22:00; every run stays inside that. */
const ON_SCHEDULE = { mode: "auto", setpoint: 20 };

type Cold = "Away" | "Vacation" | "a window hold" | "season off";
type End = "next_change" | "manual";
type Case = readonly [cold: Cold, end: End, model: ValveModel];

const ENDS: readonly End[] = ["next_change", "manual"];
const MODELS: readonly ValveModel[] = ["trvzb", "trv_zbt"];
const COLD: readonly Cold[] = ["Away", "Vacation", "a window hold", "season off"];
const CASES: readonly Case[] = COLD.flatMap((cold) =>
  ENDS.flatMap((end) => MODELS.map((model): Case => [cold, end, model])),
);

/** One room with one valve in sync on its schedule, an hour after the start. */
function settled(end: End, model: ValveModel): Readonly<{ sim: SimDriver; week: DayTexts }> {
  const rooms = [{ ...simRoom(ROOM, [VALVE], [SENSOR]), overrideEnd: end }];
  const config = makeConfig({ rooms });
  const sim = createSimDriver({
    config,
    membership: membershipOf(rooms),
    ledger: recordedLedger([{ valveId: VALVE, model }]),
    valves: [inSyncValve(config, rooms, ROOM, VALVE, model)],
    sensors: [{ ref: SENSOR, value: 20 }],
  });
  // A TRV-ZBT that starts at another value of its week keeps it until the next point.
  sim.valve(VALVE).setup({ setpoint: ON_SCHEDULE.setpoint });
  sim.step(0);
  sim.runTo(HOUR_MS);
  expect(sim.valve(VALVE).truth()).toMatchObject(ON_SCHEDULE);
  const week = desiredTexts(config, rooms, ROOM, model, undefined, sim.now(), undefined);
  return { sim, week };
}

function begin(cold: Cold, sim: SimDriver): void {
  switch (cold) {
    case "Away":
      expect(sim.house("away")).toBe(true);
      return;
    case "Vacation":
      expect(sim.vacation({ from: sim.now(), until: sim.now() + 7 * 24 * HOUR_MS })).toBe(true);
      return;
    case "a window hold":
      sim.setSensor(SENSOR, { value: 19 });
      return;
    case "season off":
      expect(sim.force("summer")).toBe(true);
  }
}

/** The week the valve runs: a TRV-ZBT's is in its group 3. */
function weekOnValve(sim: SimDriver, model: ValveModel): DayTexts | undefined {
  return sim.valve(VALVE).truth().schedules[model === "trvzb" ? 1 : 3];
}

type Restarted = Readonly<{ sim: SimDriver; week: DayTexts; restartedAt: number }>;

/**
 * The room turned cold while the state cannot be saved, its valve shows that, and Heatmaster
 * restarts ten minutes later with the disk as full as before.
 */
function restarted([cold, end, model]: Case): Restarted {
  const { sim, week } = settled(end, model);
  const saved = sim.stateFile().thermostats;
  sim.failStateSaves(true);
  begin(cold, sim);
  sim.runTo(sim.elapsed() + 10 * MINUTE_MS);
  // The valve took the cold, and the disk knows nothing of it.
  const truth = sim.valve(VALVE).truth();
  expect(truth.mode === "off" || truth.setpoint <= 17).toBe(true);
  expect(sim.stateFile()).toEqual({ thermostats: saved, ahead: true });
  if (cold === "Vacation") expect(weekOnValve(sim, model)).not.toEqual(week);
  sim.restart();
  return { sim, week, restartedAt: sim.elapsed() };
}

describe("simulator", () => {
  describe("a restart after unsaved states", () => {
    describe("For Away, Vacation, a window hold and season off, each with next_change and manual, on a TRVZB and a TRV-ZBT", () => {
      it.each(CASES)(
        "no room has an override or is off that nobody asked for (%s, %s, %s)",
        (...given) => {
          const { sim, restartedAt } = restarted(given);
          sim.runTo(restartedAt + 2 * HOUR_MS);
          const later = sim.log().filter(({ at }) => at >= sim.now() - 2 * HOUR_MS);
          const rooms = later.flatMap(({ effect }) =>
            effect.kind === "saveThermostats" ? [effect.state.rooms.get(ROOM) ?? SCHEDULE] : [],
          );
          expect(rooms.length).toBeGreaterThan(0);
          expect(rooms.filter((room) => room.kind !== "schedule")).toEqual([]);
        },
      );

      it.each(CASES)(
        "every valve is back on what the saved state wants within the write budget (%s, %s, %s)",
        (...given) => {
          const { sim, restartedAt } = restarted(given);
          sim.runTo(restartedAt + 5 * MINUTE_MS);
          expect(sim.valve(VALVE).truth()).toMatchObject(ON_SCHEDULE);
          const charged = sim
            .effectsOf(VALVE)
            .filter(({ at }) => at >= restartedAt)
            .filter(({ effect }) => effect.kind === "publish" || effect.kind === "refresh");
          expect(charged.length).toBeLessThanOrEqual(START_TOKENS + (5 * MINUTE_MS) / REFILL_MS);
          // And it stays there.
          sim.runTo(restartedAt + 2 * HOUR_MS);
          expect(sim.valve(VALVE).truth()).toMatchObject(ON_SCHEDULE);
        },
      );

      it.each(CASES.filter(([cold]) => cold === "Vacation"))(
        "the week of an unsaved Vacation is replaced (%s, %s, %s)",
        (...given) => {
          const { sim, week, restartedAt } = restarted(given);
          sim.runTo(restartedAt + 5 * MINUTE_MS);
          expect(weekOnValve(sim, given[2])).toEqual(week);
        },
      );
    });
  });

  describe("a normal restart, without the mark", () => {
    describe("With next_change and manual, on a TRVZB and a TRV-ZBT", () => {
      it.each(ENDS.flatMap((end) => MODELS.map((model) => [end, model] as const)))(
        "a knob turn made while Heatmaster was down is adopted (%s, %s)",
        (end, model) => {
          const { sim } = settled(end, model);
          expect(sim.stateFile().ahead).toBe(false);
          sim.whileDown(() => {
            sim.valve(VALVE).knob(5, sim.now());
          });
          const { setpoint } = sim.valve(VALVE).truth();
          expect(setpoint).not.toBe(ON_SCHEDULE.setpoint);
          sim.runTo(sim.elapsed() + 30 * MINUTE_MS);
          expect(sim.thermostats().rooms.get(ROOM)).toMatchObject({
            kind: "override",
            target: setpoint,
            rule: end,
            origin: { source: "valve", valveId: VALVE },
          });
          expect(sim.valve(VALVE).truth()).toMatchObject({ mode: "heat", setpoint });
        },
      );
    });
  });
});

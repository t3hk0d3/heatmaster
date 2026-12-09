import type { Thermostat, ThermostatSeen, ThermostatWanted } from "./thermostat.ts";

/**
 * What the core knows of a valve's week when it asks an adapter (R23). `inForce` is the value its
 * confirmed week has in force a little ahead of now (R18); `weekValues` are every temperature of
 * the week the valve runs; `pointValues` are every temperature in force near the report's time.
 * Each is undefined when no such week applies. Temperatures are clamped and rounded as setpoints.
 */
export type WeekContext = Readonly<{
  inForce: number | undefined;
  weekValues: ReadonlySet<number> | undefined;
  pointValues: ReadonlySet<number> | undefined;
}>;

/**
 * What the core tells an adapter: the valve's week (`WeekContext`), and how long after the
 * newest thermostat write (`afterThermostatWriteMs`) and the newest schedule write
 * (`afterScheduleWriteMs`) to the valve its report was heard; negative when heard before it,
 * undefined without a report time or a recorded write. `newestHeard` is false while the newest
 * message about the valve was not heard from it (an echo or a replay with an old `last_seen`, whose
 * values Zigbee2MQTT merged before the valve answered). All compare stable facts, never the tick's
 * now.
 */
export type AdapterContext = WeekContext &
  Readonly<{
    afterThermostatWriteMs: number | undefined;
    afterScheduleWriteMs: number | undefined;
    newestHeard: boolean;
  }>;

/**
 * Every difference between valve models in the `thermostat` group (R24).
 * - `wanted`: what the valve is sent for the room's state; the target is not clamped (the core
 *   clamps it).
 * - `matches`: the valve shows the expected state, so a write is confirmed and no write is needed.
 * - `explains`: what the valve shows is Heatmaster's own doing; it holds whenever `matches` does.
 * - `correction`: asked only when the valve does not match `expected`: the state to write instead
 *   of it, because a write of `expected` would not move the valve; undefined writes `expected`.
 *   The next tick writes `expected` once the valve shows the correction, which never matches it.
 */
export type ThermostatAdapter = Readonly<{
  wanted: (thermostat: Thermostat, ctx: AdapterContext) => ThermostatWanted;
  matches: (expected: ThermostatWanted, seen: ThermostatSeen, ctx: AdapterContext) => boolean;
  explains: (expected: ThermostatWanted, seen: ThermostatSeen, ctx: AdapterContext) => boolean;
  correction: (
    expected: ThermostatWanted,
    seen: ThermostatSeen,
    ctx: AdapterContext,
  ) => ThermostatWanted | undefined;
}>;

/**
 * What every model is sent outside the schedule: `heat` at an override's target, `off` when the
 * room is off (R1); `onSchedule` while the room follows its schedule.
 */
export function wantedFor(thermostat: Thermostat, onSchedule: ThermostatWanted): ThermostatWanted {
  switch (thermostat.kind) {
    case "schedule":
      return onSchedule;
    case "override":
      return { mode: "heat", setpoint: thermostat.target, scheduled: false };
    case "off":
      return { mode: "off", setpoint: undefined, scheduled: false };
  }
}

/**
 * The rules every model shares: false when the valve shows no mode or another mode; in `heat`
 * whether the setpoints are equal; true in `off`; undefined in `auto`, which the model decides.
 */
export function commonMatch(expected: ThermostatWanted, seen: ThermostatSeen): boolean | undefined {
  if (seen.mode === undefined || seen.mode !== expected.mode) return false;
  switch (expected.mode) {
    case "heat":
      return seen.setpoint === expected.setpoint;
    case "off":
      return true;
    case "auto":
      return undefined;
  }
}

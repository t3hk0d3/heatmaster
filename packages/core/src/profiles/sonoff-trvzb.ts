import { WEEKDAYS } from "../model.ts";
import { DAY_KEYS } from "../settings.ts";
import {
  Z2M_DAY_PAYLOAD,
  Z2M_KEYS,
  THERMOSTAT_REFRESH,
  decodeCommon,
  encodeDay,
  encodeThermostat,
  groupSpec,
  selectOption,
} from "./sonoff-codec.ts";
import { SCHEDULE_SKEW_MS } from "../desired.ts";
import { commonMatch, wantedFor } from "../thermostat-adapter.ts";
import type { Binding, Profile } from "./base.ts";
import type { ValveSpec } from "../settings.ts";
import type { ThermostatSeen, ThermostatWanted } from "../thermostat.ts";
import type { AdapterContext, ThermostatAdapter } from "../thermostat-adapter.ts";

/**
 * How long after a thermostat write a TRVZB's report in `auto` is not judged by its setpoint: the
 * echo of an `auto` write shows the old setpoint for under 2 s (device notes item 27).
 */
export const AUTO_SETTLE_MS = 10 * 1000;

/**
 * In `auto` on its schedule the valve matches at a value in force near the report's time. It also
 * matches at any value while no correction can be formed (its week or the value in force unknown),
 * while the newest message is not the valve's own (an echo of cached values, such as a setpoint set
 * in Home Assistant: the valve's answer decides), and while the report may still be the echo of a
 * thermostat write (heard less than `AUTO_SETTLE_MS` after it) or come before a new week takes
 * effect (up to 40 s late, device notes item 3; `SCHEDULE_SKEW_MS`, counted also from before the
 * write, as the old week's report stays the newest until then). A report heard before the newest
 * thermostat write is judged: the backoff keeps a write from repeating. A state that is not
 * scheduled matches at any value, as before.
 */
function autoMatches(
  expected: ThermostatWanted,
  seen: ThermostatSeen,
  ctx: AdapterContext,
): boolean {
  if (!expected.scheduled || ctx.pointValues === undefined || ctx.inForce === undefined)
    return true;
  if (seen.setpoint !== undefined && ctx.pointValues.has(seen.setpoint)) return true;
  if (!ctx.newestHeard) return true;
  const echo = ctx.afterThermostatWriteMs;
  const week = ctx.afterScheduleWriteMs;
  return (
    (echo !== undefined && echo >= 0 && echo < AUTO_SETTLE_MS) ||
    (week !== undefined && week < SCHEDULE_SKEW_MS)
  );
}

/**
 * The TRVZB on its schedule is wanted in `auto` alone. In `auto` its setpoint is ignored: a written
 * setpoint or a knob leaves `auto` (M1), and the valve moves its own setpoint at its points and
 * after a day write. A valve that stays in `auto` off its week's value (device notes item 30) is
 * corrected with `heat` at the value in force, from which `auto` takes the week's value (M26); it
 * explains any `auto` value, so that is never a person's change.
 */
export const TRVZB_THERMOSTAT: ThermostatAdapter = {
  wanted: (thermostat) =>
    wantedFor(thermostat, { mode: "auto", setpoint: undefined, scheduled: true }),
  matches: (expected, seen, ctx) => commonMatch(expected, seen) ?? autoMatches(expected, seen, ctx),
  explains: (expected, seen) => commonMatch(expected, seen) ?? true,
  correction: (expected, seen, ctx) =>
    expected.mode === "auto" &&
    expected.scheduled &&
    seen.mode === "auto" &&
    ctx.inForce !== undefined
      ? { mode: "heat", setpoint: ctx.inForce, scheduled: false }
      : undefined,
};

/** Sonoff TRVZB: one schedule of 6 slots, whose days cannot be read back; an external sensor. */
export const TRVZB_SPEC: ValveSpec = {
  profile: "sonoff_trvzb",
  minTemp: 4,
  maxTemp: 35,
  frostMinTemp: 4,
  frostMaxTemp: 35,
  tempStep: 0.5,
  maxSetPoints: 6,
  slotCount: 6,
  scheduleGroup: undefined,
  groups: [
    groupSpec({ group: "schedule", evidence: "echoed", capture: false, readable: false }),
    groupSpec({ group: "sensor_source", evidence: "acked", capture: true, readable: true }),
    groupSpec({ group: "frost_protection", evidence: "acked", capture: true, readable: true }),
    groupSpec({ group: "thermostat", evidence: "acked", capture: true, readable: true }),
    groupSpec({ group: "open_window", evidence: "acked", capture: true, readable: true }),
    groupSpec({ group: "child_lock", evidence: "acked", capture: false, readable: true }),
  ],
  activation: "none",
  externalSensor: true,
  feedWhenOff: false,
  followsPoints: true,
  thermostat: TRVZB_THERMOSTAT,
};

export const TRVZB_BINDING: Binding = {
  decode(payload) {
    return { ...decodeCommon(payload, true), groupDays: false };
  },
  encode(values) {
    const message: Record<string, unknown> = {};
    for (const day of WEEKDAYS) {
      const value = values[DAY_KEYS[day]];
      if (Array.isArray(value))
        message[Z2M_DAY_PAYLOAD[day]] = encodeDay(value, TRVZB_SPEC.slotCount);
    }
    if (values.active_group !== undefined) throw new RangeError("the TRVZB has no active group");
    if (values.sensor_source !== undefined)
      message[Z2M_KEYS.select] = selectOption(values.sensor_source);
    Object.assign(message, encodeThermostat(values));
    return message;
  },
  encodeSetpoint: (celsius) => ({ [Z2M_KEYS.setpoint]: celsius }),
  encodeTemperature: (celsius) => ({ [Z2M_KEYS.external]: celsius }),
  // Its days have no `get` (M7): `days` is ignored.
  encodeRefresh: () => ({ [Z2M_KEYS.select]: "", ...THERMOSTAT_REFRESH }),
};

export const SONOFF_TRVZB: Profile = {
  key: "sonoff_trvzb",
  modelIds: ["TRVZB"],
  specs: { z2m: TRVZB_SPEC },
  bindings: { z2m: TRVZB_BINDING },
};

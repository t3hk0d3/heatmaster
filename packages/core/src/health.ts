/**
 * The health checks that keep their own short-lived state (plan 4b). Memory only: nothing here is
 * saved, so a restart starts every check afresh (STYLEGUIDE, "No write memory").
 */

/** The level a valve's battery check holds: absent means the battery is fine. */
export type BatteryLevel = "warning" | "error";

/** Replaced by the schedule check (plan 4b, task 6). */
export type ScheduleCheck = Readonly<{ placeholder: never }>;

/**
 * A room's warming window: when its valves began to run (`since`) and the room's temperature
 * then (`startC`). The room is judged once the window has lasted `WARMING_WINDOW_MS`.
 */
export type Warming = Readonly<{ since: number; startC: number }>;

/** What the checks keep between ticks, by valve id (battery, schedule) and room id (warming). */
export type HealthMemory = Readonly<{
  battery: ReadonlyMap<string, BatteryLevel>;
  schedule: ReadonlyMap<string, ScheduleCheck>;
  warming: ReadonlyMap<string, Warming>;
}>;

export const EMPTY_HEALTH_MEMORY: HealthMemory = {
  battery: new Map(),
  schedule: new Map(),
  warming: new Map(),
};

/** Battery, in percent: below this the check is a warning, below the next an error. */
export const BATTERY_WARNING_BELOW = 20;
export const BATTERY_ERROR_BELOW = 10;
/** A raised level holds until the battery reaches this (warning and error clear)... */
export const BATTERY_WARNING_CLEARS_AT = 22;
/** ...or, for an error, this (it falls to a warning). */
export const BATTERY_ERROR_CLEARS_AT = 12;

/**
 * The battery level after a reading. A level that is raised holds until the reading is clear of
 * its band (R8); a missing reading changes nothing.
 */
export function batteryStep(
  level: BatteryLevel | undefined,
  battery: number | undefined,
): BatteryLevel | undefined {
  if (battery === undefined) return level;
  if (battery < BATTERY_ERROR_BELOW) return "error";
  if (level === undefined) return battery < BATTERY_WARNING_BELOW ? "warning" : undefined;
  if (battery >= BATTERY_WARNING_CLEARS_AT) return undefined;
  if (level === "error" && battery < BATTERY_ERROR_CLEARS_AT) return "error";
  return "warning";
}

/** The health memory for the managed valves only, each level stepped by its valve's reading. */
export function stepBattery(
  previous: ReadonlyMap<string, BatteryLevel>,
  readings: ReadonlyMap<string, number | undefined>,
): ReadonlyMap<string, BatteryLevel> {
  const next = new Map<string, BatteryLevel>();
  for (const [valveId, battery] of readings) {
    const level = batteryStep(previous.get(valveId), battery);
    if (level !== undefined) next.set(valveId, level);
  }
  return next;
}

/** Warming check: a room's valves run this long... */
export const WARMING_WINDOW_MS = 60 * 60 * 1000;
/** ...and the room must have risen at least this many °C over it. */
export const WARMING_RISE_C = 0.3;
/** Temperatures are read in tenths, so a rise is compared with this much slack. */
const RISE_SLACK_C = 1e-9;

export type WarmingInput = Readonly<{
  /** False while the room cannot be expected to warm: window open, off, season hold, no temperature, boiler off. */
  judged: boolean;
  /** At least one of the room's valves reports running. */
  running: boolean;
  temperature: number | undefined;
}>;

/**
 * A room's warming window after a tick. No window while the room is not judged, no valve runs or
 * there is no temperature. A rise of `WARMING_RISE_C` restarts the window at the current
 * temperature; a window that has lasted `WARMING_WINDOW_MS` without that rise is a problem, held
 * until the rise comes or the window ends.
 */
export function warmingStep(
  warming: Warming | undefined,
  input: WarmingInput,
  nowMs: number,
): Readonly<{ warming: Warming | undefined; problem: boolean }> {
  const { judged, running, temperature } = input;
  if (!judged || !running || temperature === undefined)
    return { warming: undefined, problem: false };
  if (warming === undefined)
    return { warming: { since: nowMs, startC: temperature }, problem: false };
  if (temperature - warming.startC + RISE_SLACK_C >= WARMING_RISE_C) {
    return { warming: { since: nowMs, startC: temperature }, problem: false };
  }
  return { warming, problem: nowMs - warming.since >= WARMING_WINDOW_MS };
}

/** The health memory with every instant later than now brought back to now. */
export function clampHealthToNow(health: HealthMemory, nowMs: number): HealthMemory {
  const warming = new Map<string, Warming>();
  for (const [roomId, window] of health.warming) {
    warming.set(roomId, window.since > nowMs ? { ...window, since: nowMs } : window);
  }
  return { ...health, warming };
}

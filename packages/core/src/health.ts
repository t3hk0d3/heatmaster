/**
 * The health checks that keep their own short-lived state (plan 4b). Memory only: nothing here is
 * saved, so a restart starts every check afresh (STYLEGUIDE, "No write memory").
 */

/** The level a valve's battery check holds: absent means the battery is fine. */
export type BatteryLevel = "warning" | "error";

/** Replaced by the schedule check (plan 4b, task 6). */
export type ScheduleCheck = Readonly<{ placeholder: never }>;

/** Replaced by the warming check (plan 4b, task 7). */
export type Warming = Readonly<{ placeholder: never }>;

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

/**
 * The health memory with every instant later than now brought back to now. No check keeps an
 * instant yet (the battery holds a level only); the schedule and warming checks add `nowMs` and
 * theirs.
 */
export function clampHealthToNow(health: HealthMemory): HealthMemory {
  return health;
}

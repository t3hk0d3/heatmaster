/**
 * The health checks that keep their own short-lived state (plan 4b). Memory only: nothing here is
 * saved, so a restart starts every check afresh (STYLEGUIDE, "No write memory").
 */

import { SCHEDULE_SKEW_MS } from "./desired.ts";
import { activePoint } from "./schedule.ts";
import type { ResolvedWeek } from "./schedule.ts";
import type { ValveMode } from "./settings.ts";

/** The level a valve's battery check holds: absent means the battery is fine. */
export type BatteryLevel = "warning" | "error";

/** A schedule point a valve was due to take: the instant it came in force and its value. */
export type SchedulePoint = Readonly<{ at: number; value: number }>;

/**
 * A valve's schedule check: the point it has yet to be judged on (`due`), the instants of the
 * points it missed in the last 24 h (`misses`, each the instant of the point), and the tick the
 * check last ran (`checkedAt`), from which the next tick looks for a new point.
 */
export type ScheduleCheck = Readonly<{
  due: SchedulePoint | undefined;
  misses: readonly number[];
  checkedAt: number;
  /** Two misses fell within 24 h of each other; held until 24 h after the newest miss. */
  raised: boolean;
  /** The newest miss: the point's instant, the value its week had and what the valve showed. */
  lastMiss: ScheduleMiss | undefined;
}>;

/** A missed point: when it came, the value it had and what the valve showed (undefined: nothing). */
export type ScheduleMiss = Readonly<{ at: number; expected: number; shown: number | undefined }>;

/**
 * A room's warming window: when its valves began to run (`since`) and the room's temperature
 * then (`startC`). The room is judged once the window has lasted `WARMING_WINDOW_MS`.
 */
export type Warming = Readonly<{ since: number; startC: number }>;

/** What the checks keep between ticks, by valve id (battery, schedule), contact id (contactBattery) and room id (warming). */
export type HealthMemory = Readonly<{
  battery: ReadonlyMap<string, BatteryLevel>;
  contactBattery: ReadonlyMap<string, BatteryLevel>;
  schedule: ReadonlyMap<string, ScheduleCheck>;
  warming: ReadonlyMap<string, Warming>;
}>;

export const EMPTY_HEALTH_MEMORY: HealthMemory = {
  battery: new Map(),
  contactBattery: new Map(),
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

/** Schedule check: a point is judged this long after it came in force... */
export const SCHEDULE_JUDGE_AFTER_MS = 5 * 60 * 1000;
/** ...a miss counts for this long... */
export const SCHEDULE_MISS_WINDOW_MS = 24 * 60 * 60 * 1000;
/** ...and this many misses within it are a problem. */
export const SCHEDULE_MISSES_FOR_PROBLEM = 2;
/** A tick looks back no further than this over a gap since the last one. */
export const SCHEDULE_LOOKBACK_MS = 60 * 60 * 1000;
/** The most points one span is walked over; a span is a tick apart, so this is never reached. */
const MAX_POINTS_WALKED = 64;

/**
 * The latest point of `week` in `(from, to]` whose value differs from the one in force before it;
 * undefined when none. A point that keeps the value in force is no change (it is not a point the
 * valve has anything to take).
 */
export function pointChangeBetween(
  week: ResolvedWeek,
  from: Temporal.ZonedDateTime,
  to: Temporal.ZonedDateTime,
): SchedulePoint | undefined {
  const toMs = to.epochMilliseconds;
  let point = activePoint(week, from);
  let change: SchedulePoint | undefined;
  for (let walked = 0; walked < MAX_POINTS_WALKED; walked++) {
    const { nextChangeAt, nextTemperature } = point;
    if (nextChangeAt === undefined || nextTemperature === undefined || nextChangeAt > toMs) break;
    change = { at: nextChangeAt, value: nextTemperature };
    point = activePoint(
      week,
      Temporal.Instant.fromEpochMilliseconds(nextChangeAt).toZonedDateTimeISO(from.timeZoneId),
    );
  }
  return change;
}

export type ScheduleInput = Readonly<{
  /** The latest point change since the last tick, from the week the valve holds. */
  change: SchedulePoint | undefined;
  /** When the valve was last heard from itself. */
  heardAt: number | undefined;
  /** What the valve shows. */
  setpoint: number | undefined;
  mode: ValveMode | undefined;
  /**
   * The valve is on its week in `auto`, the week is confirmed, the model follows points, and it
   * is not silent, held, frozen or overridden.
   */
  judged: boolean;
  /**
   * A write grace is running: the report may be the echo of a thermostat write or come before a
   * week just written takes effect (a feed push does not defer). The point is kept for a later tick.
   */
  deferred: boolean;
  /** The newest message was not the valve's own: an echo of a feed push or another write. */
  echo: boolean;
}>;

/** A report at or after the point, allowing the valve's clock to run a little ahead (M25, M30). */
function heardNear(heardAt: number | undefined, due: SchedulePoint): boolean {
  return heardAt !== undefined && heardAt >= due.at - SCHEDULE_SKEW_MS;
}

/**
 * A valve's schedule check after a tick. A point it is not judged at is dropped, with nothing
 * recorded; a valve only `deferred` keeps its due point and is not judged this tick. A judged
 * valve is due at each new point; it is let off as soon as it is heard from
 * after the point and shows its value. Otherwise it misses the point when a report heard
 * `SCHEDULE_SKEW_MS` or more after it shows another value (from then on the adapter calls it a
 * mismatch and corrects it, so a later judgment would never see it), or, at the latest,
 * `SCHEDULE_JUDGE_AFTER_MS` after the point (also when nothing was heard since). Misses older
 * than `SCHEDULE_MISS_WINDOW_MS` drop; `SCHEDULE_MISSES_FOR_PROBLEM` or more are a problem, which
 * therefore lasts a day past the last miss.
 * Once two misses fall within 24 h of each other, `raised` holds the problem until 24 h after the
 * newest; a miss with no partner within 24 h raises nothing. A lapse that is not graced only drops
 * the due point: it can lose misses, never invent them.
 */
export function scheduleStep(
  check: ScheduleCheck | undefined,
  input: ScheduleInput,
  nowMs: number,
): Readonly<{ check: ScheduleCheck; problem: boolean }> {
  const misses = (check?.misses ?? []).filter((at) => nowMs - at < SCHEDULE_MISS_WINDOW_MS);
  let lastMiss = check?.lastMiss;
  let raised =
    check?.raised === true &&
    lastMiss !== undefined &&
    nowMs - lastMiss.at < SCHEDULE_MISS_WINDOW_MS;
  let due = input.judged ? (input.change ?? check?.due) : undefined;
  // What an echo shows may be Zigbee2MQTT's cache, not the valve: until the point is old enough
  // to be judged, an echo decides nothing (the valve's own next message will).
  const late = due !== undefined && nowMs - due.at >= SCHEDULE_JUDGE_AFTER_MS;
  const unsure = input.echo && !late;
  if (due !== undefined && !input.deferred && !unsure) {
    // The valve's clock may run a few seconds ahead (M25, M30): a report just before the point
    // that already shows its value has taken it.
    const taken =
      heardNear(input.heardAt, due) && input.mode === "auto" && input.setpoint === due.value;
    const wrong = input.heardAt !== undefined && input.heardAt >= due.at + SCHEDULE_SKEW_MS;
    if (taken) due = undefined;
    else if (wrong || late) {
      misses.push(due.at);
      lastMiss = { at: due.at, expected: due.value, shown: input.setpoint };
      if (misses.length >= SCHEDULE_MISSES_FOR_PROBLEM) raised = true;
      due = undefined;
    }
  }
  return {
    check: { due, misses, checkedAt: nowMs, raised, lastMiss },
    problem: raised,
  };
}

/** The health memory with every instant later than now brought back to now. */
export function clampHealthToNow(health: HealthMemory, nowMs: number): HealthMemory {
  const warming = new Map<string, Warming>();
  for (const [roomId, window] of health.warming) {
    warming.set(roomId, window.since > nowMs ? { ...window, since: nowMs } : window);
  }
  const schedule = new Map<string, ScheduleCheck>();
  for (const [valveId, check] of health.schedule) {
    schedule.set(valveId, {
      due:
        check.due !== undefined && check.due.at > nowMs ? { ...check.due, at: nowMs } : check.due,
      misses: check.misses.map((at) => Math.min(at, nowMs)),
      checkedAt: Math.min(check.checkedAt, nowMs),
      raised: check.raised,
      lastMiss:
        check.lastMiss !== undefined && check.lastMiss.at > nowMs
          ? { ...check.lastMiss, at: nowMs }
          : check.lastMiss,
    });
  }
  return { ...health, warming, schedule };
}

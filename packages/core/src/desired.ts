import { WEEKDAYS } from "./model.ts";
import type { SeasonOffAction, ValveDetection, Weekday, WindowAction } from "./model.ts";
import { roundHalfUp } from "./rounding.ts";
import { activePoint, fitWeek, normalizeDay } from "./schedule.ts";
import { DAY_KEYS, SETTING_KEYS, isLockState, members, valuesEqual } from "./settings.ts";
import type { ValveRecord } from "./ledger.ts";
import type { DeviceState } from "./observation.ts";
import type { FittedWeek, ResolvedDay, ResolvedPoint, ResolvedWeek } from "./schedule.ts";
import type { Group, SensorSource, SettingKey, SettingValue, ValveSpec } from "./settings.ts";
import type { SavedWeek, Thermostat, ThermostatWanted } from "./thermostat.ts";
import type { AdapterContext, WeekContext } from "./thermostat-adapter.ts";

/**
 * How far ahead of now a TRV-ZBT's value in force is taken (R18), and how close to a report's time
 * a point must be to explain it (R23): valve clocks run up to 40 s off (M8).
 */
export const SCHEDULE_SKEW_MS = 2 * 60 * 1000;

/** Frost protection temperatures are rounded half up to this step, in °C. */
const FROST_STEP = 0.5;

export type Reason =
  | "schedule"
  | "group_ready"
  | "room_temperature"
  | "no_room_temperature"
  | "release"
  | "thermostat"
  | "frost"
  | "window"
  | "child_lock";

export type DesiredValue = Readonly<{ value: SettingValue; reason: Reason }>;

/** A key that is absent is left alone: never written, never blocking a release. */
export type Desired = Readonly<Partial<Record<SettingKey, DesiredValue>>>;

/** The week as this valve can hold it: its range and step. */
export function fitted(week: ResolvedWeek, spec: ValveSpec): FittedWeek {
  return fitWeek(week, spec.minTemp, spec.maxTemp, spec.tempStep);
}

function hasGroup(spec: ValveSpec, group: Group): boolean {
  return spec.groups.some((g) => g.group === group);
}

/**
 * What a managed valve should hold. `active_group` waits for `scheduleTrusted`, the caller's
 * word that the week was sent and is not in doubt, and for a state to exist. The observed days are
 * not read here: the days come from the week, and comparing them is `differing`'s (a TRV-ZBT's
 * days are in its state only once read back and trusted).
 */
export function managedDesired(
  spec: ValveSpec,
  week: ResolvedWeek,
  state: DeviceState | undefined,
  source: SensorSource | undefined,
  scheduleTrusted: boolean,
): Desired {
  const desired: Partial<Record<SettingKey, DesiredValue>> = {};
  const days = fitted(week, spec).days;
  if (hasGroup(spec, "schedule")) {
    for (const weekday of WEEKDAYS)
      desired[DAY_KEYS[weekday]] = { value: days[weekday], reason: "schedule" };
  }
  const ready = scheduleTrusted && state !== undefined;
  if (spec.scheduleGroup !== undefined && ready && hasGroup(spec, "active_group"))
    desired.active_group = { value: spec.scheduleGroup, reason: "group_ready" };
  if (source !== undefined && hasGroup(spec, "sensor_source")) {
    desired.sensor_source = {
      value: source,
      reason: source === "external" ? "room_temperature" : "no_room_temperature",
    };
  }
  return desired;
}

/**
 * The captured originals to restore. The schedule is never restored, and the setpoint only when the
 * captured mode is `heat`: a setpoint written to a TRVZB in `auto` moves it to `heat`. The child
 * lock's own original is restored too (C5).
 */
export function releaseDesired(spec: ValveSpec, record: ValveRecord): Desired {
  const desired: Partial<Record<SettingKey, DesiredValue>> = {};
  for (const groupSpec of spec.groups) {
    if (!groupSpec.capture || groupSpec.group === "schedule") continue;
    for (const key of members(groupSpec.group)) {
      const original = record.originals[key];
      if (key === "setpoint" && record.originals.system_mode !== "heat") continue;
      if (original !== null && original !== undefined)
        desired[key] = { value: original, reason: "release" };
    }
  }
  const lock = record.originals.child_lock;
  if (hasGroup(spec, "child_lock") && isLockState(lock)) {
    desired.child_lock = { value: lock, reason: "release" };
  }
  return desired;
}

/** The desired keys whose observed value is unknown or not equal, in `SETTING_KEYS` order. */
export function differing(desired: Desired, state: DeviceState | undefined): readonly SettingKey[] {
  return SETTING_KEYS.filter((key) => {
    const wanted = desired[key];
    if (wanted === undefined) return false;
    const observed = state?.values[key];
    return observed === undefined || !valuesEqual(key, observed, wanted.value);
  });
}

/** A stable text of the week's days: weeks whose days are `daysEqual` give equal keys. */
export function weekKey(week: ResolvedWeek): string {
  const time = (t: Temporal.PlainTime): number => (t.hour * 60 + t.minute) * 60 + t.second;
  return WEEKDAYS.map((day) =>
    normalizeDay(week[day])
      .map((point) => `${String(time(point.time))}/${String(point.temperature)}`)
      .join(" "),
  ).join(";");
}

/** `week`'s `weekday` equals that day of the week whose `weekKey` text is `key` (`daysEqual`). */
export function sameDayInKey(key: string, week: ResolvedWeek, weekday: Weekday): boolean {
  const i = WEEKDAYS.indexOf(weekday);
  const day = key.split(";")[i];
  return day !== undefined && day === weekKey(week).split(";")[i];
}

/**
 * How many results `savedPointValues` keeps. Its inputs change only when a valve speaks or a week
 * is written, while it is asked every tick for every valve that keeps a previous week.
 */
const SAVED_POINTS_KEPT = 64;

/** Parsed `weekKey` texts (null: not a week key) and computed point values, by their inputs. */
const parsedWeeks = new Map<string, ResolvedWeek | null>();
const savedPoints = new Map<string, ReadonlySet<number> | null>();

/** `cache`'s value for `key`, computed by `make` and kept when missing; the cache is emptied when full. */
function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  if (cache.has(key)) return cache.get(key) as T;
  if (cache.size >= SAVED_POINTS_KEPT) cache.clear();
  const value = make();
  cache.set(key, value);
  return value;
}

/** The week a `weekKey` text describes, or undefined when the text is not one. */
function weekOfKey(key: string): ResolvedWeek | undefined {
  return cached(parsedWeeks, key, () => parseWeekKey(key) ?? null) ?? undefined;
}

function parseWeekKey(key: string): ResolvedWeek | undefined {
  const texts = key.split(";");
  if (texts.length !== WEEKDAYS.length) return undefined;
  const week: Partial<Record<Weekday, ResolvedDay>> = {};
  for (const [i, weekday] of WEEKDAYS.entries()) {
    const day: ResolvedPoint[] = [];
    for (const text of (texts[i] ?? "").split(" ")) {
      const [seconds, temperature] = text.split("/").map(Number);
      const valid =
        seconds !== undefined &&
        temperature !== undefined &&
        Number.isInteger(seconds) &&
        seconds >= 0 &&
        seconds < 24 * 60 * 60 &&
        Number.isFinite(temperature);
      if (!valid) return undefined;
      const time = Temporal.PlainTime.from({
        hour: Math.floor(seconds / 3600),
        minute: Math.floor(seconds / 60) % 60,
        second: seconds % 60,
      });
      day.push({ time, temperature });
    }
    week[weekday] = day;
  }
  return week as ResolvedWeek;
}

/** Held in the valve's setpoint range, then rounded half up to its step. */
function asSetpoint(spec: ValveSpec, celsius: number): number {
  return roundHalfUp(Math.min(Math.max(celsius, spec.minTemp), spec.maxTemp), spec.tempStep);
}

function setpointsOf(spec: ValveSpec, temperatures: readonly number[]): ReadonlySet<number> {
  return new Set(temperatures.map((celsius) => asSetpoint(spec, celsius)));
}

/** Every temperature in force at some instant within `SCHEDULE_SKEW_MS` of `at`. */
function temperaturesNear(week: ResolvedWeek, at: number, timeZone: string): readonly number[] {
  const zoned = (ms: number): Temporal.ZonedDateTime =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);
  let point = activePoint(week, zoned(at - SCHEDULE_SKEW_MS));
  const temperatures = [point.temperature];
  while (point.nextChangeAt !== undefined && point.nextChangeAt <= at + SCHEDULE_SKEW_MS) {
    point = activePoint(week, zoned(point.nextChangeAt));
    temperatures.push(point.temperature);
  }
  return temperatures;
}

/**
 * What the adapter is told of the valve's week (R18, R23). With a `confirmed` week: `inForce` is
 * its value `SCHEDULE_SKEW_MS` from now, `weekValues` every temperature of it, and `pointValues`
 * every temperature in force within `SCHEDULE_SKEW_MS` of `heardAt` (undefined without it).
 * Without one, while `saved` has the key of the desired week (`desired`, the valve's fitted week),
 * the saved week stands in for the confirmed one: `weekValues` are its values and `pointValues`
 * are taken from it at `heardAt` as above (it is the desired week, by key); `inForce` stays
 * undefined. Otherwise all three are undefined. Every temperature is held in the valve's range and
 * rounded to its step.
 */
export function thermostatContext(
  spec: ValveSpec,
  confirmed: ResolvedWeek | undefined,
  saved: SavedWeek | undefined,
  desired: ResolvedWeek,
  heardAt: number | undefined,
  now: Temporal.ZonedDateTime,
): WeekContext {
  const points = (week: ResolvedWeek): ReadonlySet<number> | undefined =>
    heardAt === undefined
      ? undefined
      : setpointsOf(spec, temperaturesNear(week, heardAt, now.timeZoneId));
  if (confirmed === undefined) {
    const kept = saved?.key === weekKey(desired);
    return {
      inForce: undefined,
      weekValues: kept ? setpointsOf(spec, saved.values) : undefined,
      pointValues: kept ? points(desired) : undefined,
    };
  }
  const ahead = now.add({ milliseconds: SCHEDULE_SKEW_MS });
  return {
    inForce: asSetpoint(spec, activePoint(confirmed, ahead).temperature),
    weekValues: setpointsOf(
      spec,
      WEEKDAYS.flatMap((day) => confirmed[day].map((point) => point.temperature)),
    ),
    pointValues: points(confirmed),
  };
}

/**
 * Every temperature in force at some instant within `SCHEDULE_SKEW_MS` of `heardAt` in any of
 * `weeks`, saved weeks the valve may still run (R23, a lost day write): read back from their keys,
 * held in the valve's range and rounded to its step. Undefined without `heardAt` or without a week
 * whose key is a `weekKey` text. Keys are parsed and results kept by their inputs, so a tick that
 * asks again for an unchanged valve computes nothing.
 */
export function savedPointValues(
  spec: ValveSpec,
  weeks: readonly SavedWeek[],
  heardAt: number | undefined,
  timeZone: string,
): ReadonlySet<number> | undefined {
  if (heardAt === undefined || weeks.length === 0) return undefined;
  const range = `${String(spec.minTemp)}/${String(spec.maxTemp)}/${String(spec.tempStep)}`;
  const inputs = [range, String(heardAt), timeZone, ...weeks.map((w) => w.key)].join("|");
  const points = cached(savedPoints, inputs, () => {
    const resolved = weeks.flatMap((saved) => {
      const week = weekOfKey(saved.key);
      return week === undefined ? [] : [week];
    });
    if (resolved.length === 0) return null;
    return setpointsOf(
      spec,
      resolved.flatMap((week) => temperaturesNear(week, heardAt, timeZone)),
    );
  });
  return points ?? undefined;
}

/** The adapter's wanted state, its setpoint held in the valve's range and rounded to its step. */
export function thermostatWanted(
  spec: ValveSpec,
  thermostat: Thermostat,
  ctx: AdapterContext,
): ThermostatWanted {
  const wanted = spec.thermostat.wanted(thermostat, ctx);
  const setpoint = wanted.setpoint === undefined ? undefined : asSetpoint(spec, wanted.setpoint);
  return { ...wanted, setpoint };
}

/** `system_mode`, and `setpoint` when the wanted state has one. */
export function thermostatDesired(wanted: ThermostatWanted): Desired {
  const desired: Partial<Record<SettingKey, DesiredValue>> = {
    system_mode: { value: wanted.mode, reason: "thermostat" },
  };
  if (wanted.setpoint !== undefined) {
    desired.setpoint = { value: wanted.setpoint, reason: "thermostat" };
  }
  return desired;
}

/** The room's frost preset, held in the valve's frost range and rounded half up to 0.5. */
export function frostDesired(spec: ValveSpec, frostPreset: number): Desired {
  const held = Math.min(Math.max(frostPreset, spec.frostMinTemp), spec.frostMaxTemp);
  return { frost_protection: { value: roundHalfUp(held, FROST_STEP), reason: "frost" } };
}

/**
 * What an open window (W3) or the season's hold (S7) holds a valve at, whatever its model:
 * `frost_heat` is `heat` at `celsius`, held in the valve's range and rounded to its step; `off` is
 * `off`. Never scheduled.
 */
export function windowWanted(
  spec: ValveSpec,
  action: WindowAction | SeasonOffAction,
  celsius: number,
): ThermostatWanted {
  return action === "off"
    ? { mode: "off", setpoint: undefined, scheduled: false }
    : { mode: "heat", setpoint: asSetpoint(spec, celsius), scheduled: false };
}

/**
 * The valve's own open-window detection: `off` under `always_off`, or under `off_when_watched`
 * in a room Heatmaster watches (W15); otherwise, under `off_when_watched`, the record's original
 * when it is `on` or `off`. Nothing under `leave`, nor for a spec without an `open_window` group.
 */
export function openWindowDesired(
  spec: ValveSpec,
  record: ValveRecord | undefined,
  watched: boolean,
  detection: ValveDetection,
): Desired {
  if (detection === "leave" || !hasGroup(spec, "open_window")) return {};
  if (detection === "always_off" || watched) {
    return { open_window: { value: "off", reason: "window" } };
  }
  const original = record?.originals.open_window;
  return original === "on" || original === "off"
    ? { open_window: { value: original, reason: "window" } }
    : {};
}

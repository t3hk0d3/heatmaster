import type { EndRequest, PresetName, RoomView } from "@heatmaster/core";
import { fromLocalField, toLocalField } from "../house-time.ts";

/**
 * When a quick change ends, as the person picked it: at the room's next change, after some hours,
 * at an instant (`at`, epoch milliseconds) or when they cancel it.
 */
export type EndPick = Readonly<
  | { kind: "next_change" }
  | { kind: "hours"; hours: number }
  | { kind: "until"; at: number }
  | { kind: "cancel" }
>;

export const HOUR_MS = 3_600_000;

/**
 * How long Boost lasts when its change names no end: the core's `BOOST_DURATION_MS` (the page may
 * import only types from the core, so the value is repeated here).
 */
export const BOOST_MS = 30 * 60_000;

/**
 * A change "until the next change" ends at the first one later than this after it is made: the core's
 * `NEXT_CHANGE_LEAD_MS` (repeated for the same reason as `BOOST_MS`).
 */
export const NEXT_CHANGE_LEAD_MS = 10 * 60_000;

/**
 * How far ahead an `until` may be when the room has no longest override: the core's
 * `OVERRIDE_UNTIL_MAX_MS` (repeated for the same reason as `BOOST_MS`).
 */
export const UNTIL_MAX_MS = 7 * 24 * HOUR_MS;

/**
 * The end a pick resolves to: an instant (`at`); `none` when none is known before Save (until
 * cancelled without a cap, or the next change when the core sent no `nextChangeEndAt`); or
 * `too_late` for an `until` the core would refuse, with the longest it allows (`limitMs`).
 */
export type ResolvedEnd = Readonly<
  { kind: "at"; at: number } | { kind: "none" } | { kind: "too_late"; limitMs: number }
>;

/** A quick change moves the target in steps of this many degrees. */
export const TARGET_STEP = 0.5;

/** The end as the API takes it: hours and `until` are both the `timer` rule. */
export function endRequest(pick: EndPick): EndRequest {
  switch (pick.kind) {
    case "next_change":
      return { rule: "next_change" };
    case "hours":
      return { rule: "timer", durationMs: Math.round(pick.hours * HOUR_MS) };
    case "until":
      return { rule: "timer", until: new Date(pick.at).toISOString() };
    case "cancel":
      return { rule: "manual" };
  }
}

/**
 * The end an override saved at `nowMs` with this pick would have, for the sheet to show before
 * Save. "Until the next change" is the core's own `nextChangeEndAt` (it holds the lead before a
 * change and the cap). Hours and "until I cancel" are cut to `nowMs` plus the room's longest
 * override, as the core cuts them. An `until` is never cut: one past the longest override (or past
 * `UNTIL_MAX_MS` without one) is `too_late`, as the core refuses it.
 */
export function resolvedEnd(pick: EndPick, room: RoomView, nowMs: number): ResolvedEnd {
  const cap = room.overrideMaxMs;
  const capped = (end: number | undefined): ResolvedEnd => {
    if (cap === undefined) return end === undefined ? { kind: "none" } : { kind: "at", at: end };
    return { kind: "at", at: Math.min(end ?? Number.POSITIVE_INFINITY, nowMs + cap) };
  };
  switch (pick.kind) {
    case "next_change":
      return room.nextChangeEndAt === undefined
        ? { kind: "none" }
        : { kind: "at", at: room.nextChangeEndAt };
    case "hours":
      return capped(nowMs + pick.hours * HOUR_MS);
    case "cancel":
      return capped(undefined);
    case "until": {
      const limitMs = cap ?? UNTIL_MAX_MS;
      return pick.at > nowMs + limitMs
        ? { kind: "too_late", limitMs }
        : { kind: "at", at: pick.at };
    }
  }
}

/**
 * The end the core gives a change that names none: Boost's own duration for Boost, else the
 * room's end rule and duration.
 */
export function defaultPick(room: RoomView, preset: PresetName | undefined): EndPick {
  if (preset === "boost") return { kind: "hours", hours: BOOST_MS / HOUR_MS };
  if (room.overrideEnd === "manual") return { kind: "cancel" };
  if (room.overrideEnd !== "timer") return { kind: "next_change" };
  // A timer without a duration has no end, as the core reads it.
  return room.overrideDurationMs === undefined
    ? { kind: "cancel" }
    : { kind: "hours", hours: room.overrideDurationMs / HOUR_MS };
}

/** The target on the step grid, within the room's `minTemp`–`maxTemp` (when it has them). */
export function fitTarget(target: number, room: RoomView): number {
  let fitted = Math.round(target / TARGET_STEP) * TARGET_STEP;
  if (room.maxTemp !== undefined) fitted = Math.min(fitted, room.maxTemp);
  if (room.minTemp !== undefined) fitted = Math.max(fitted, room.minTemp);
  return fitted;
}

/** One step up or down, held within the room's limits. */
export function stepTarget(target: number, delta: 1 | -1, room: RoomView): number {
  return fitTarget(target + delta * TARGET_STEP, room);
}

/**
 * The next instant after `nowMs` whose time of day in the house zone is `time` (`HH:MM`): today,
 * else tomorrow. Undefined for a value that is not a time of day.
 */
export function nextTimeOfDay(time: string, nowMs: number, timeZone: string): number | undefined {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return undefined;
  const today = toLocalField(nowMs, timeZone).slice(0, 10);
  const at = instantOf(`${today}T${time}`, timeZone);
  if (at === undefined || at > nowMs) return at;
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  return instantOf(`${tomorrow}T${time}`, timeZone);
}

/** Whether an `until` falls on `nowMs`'s day in the house zone, or on a later one. */
export function untilDay(at: number, nowMs: number, timeZone: string): "today" | "tomorrow" {
  const day = (ms: number): string => toLocalField(ms, timeZone).slice(0, 10);
  return day(at) === day(nowMs) ? "today" : "tomorrow";
}

function instantOf(field: string, timeZone: string): number | undefined {
  const iso = fromLocalField(field, timeZone);
  return iso === undefined ? undefined : Date.parse(iso);
}

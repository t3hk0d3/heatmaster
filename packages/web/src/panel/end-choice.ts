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
 * Save; undefined: none. "Until the next change" is the core's own `nextChangeEndAt` (it holds
 * the lead before a change and the cap); the other picks are cut to `nowMs` plus the room's
 * longest override.
 */
export function resolvedEnd(pick: EndPick, room: RoomView, nowMs: number): number | undefined {
  if (pick.kind === "next_change") return room.nextChangeEndAt;
  let end: number | undefined;
  if (pick.kind === "hours") end = nowMs + pick.hours * HOUR_MS;
  else if (pick.kind === "until") end = pick.at;
  if (room.overrideMaxMs === undefined) return end;
  const capped = nowMs + room.overrideMaxMs;
  return end === undefined ? capped : Math.min(end, capped);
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

function instantOf(field: string, timeZone: string): number | undefined {
  const iso = fromLocalField(field, timeZone);
  return iso === undefined ? undefined : Date.parse(iso);
}

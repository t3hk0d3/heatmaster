import { NEXT_CHANGE_LEAD_MS } from "./model.ts";
import type { OverrideLimits, Room } from "./model.ts";
import { roundHalfUp } from "./rounding.ts";
import { segmentAt } from "./schedule.ts";
import type { ResolvedWeek } from "./schedule.ts";
import type { ValveSpec } from "./settings.ts";
import type { EndChoice, RoomLimits, Thermostat, ThermostatWanted } from "./thermostat.ts";

/*
 * The room thermostat's rules that need nothing from the tick: its constants, limits, ends and
 * sameness. They live apart from its commands (`thermostat.ts`), which import `control.ts`, so the
 * tick and adoption can use them without an import cycle; `thermostat.ts` re-exports them.
 */

/** How many sent writes a valve expectation keeps, newest first. */
export const SENT_KEPT = 4;

/** A sent write is retired when a report heard this long after it neither matches nor shows it. */
export const SENT_RETIRE_MS = 60 * 1000;

/**
 * For this long after an override or off starts, its room's valves get no mode or setpoint (R6);
 * as long after a valve change dropped by an open window under `ignore` (W6).
 */
export const THERMOSTAT_SETTLE_MS = 10 * 1000;

/** Targets are rounded half up to this step, in °C. */
const TARGET_STEP = 0.5;

/** A room on its schedule. */
export const SCHEDULE: Thermostat = { kind: "schedule" };

/** The narrowest range of the specs: the largest `minTemp`, the smallest `maxTemp` (R12). */
export function roomLimits(specs: readonly ValveSpec[]): RoomLimits | undefined {
  if (specs.length === 0) return undefined;
  return {
    min: Math.max(...specs.map((spec) => spec.minTemp)),
    max: Math.min(...specs.map((spec) => spec.maxTemp)),
  };
}

/**
 * A room's override limits (R4): the valves' range narrowed by the configured limits. When the two
 * do not overlap, the valves' range alone; undefined without the valves' range.
 */
export function overrideLimits(
  valves: RoomLimits | undefined,
  configured: OverrideLimits | undefined,
): RoomLimits | undefined {
  if (valves === undefined || configured === undefined) return valves;
  const min = Math.max(valves.min, configured.minC);
  const max = Math.min(valves.max, configured.maxC);
  return min <= max ? { min, max } : valves;
}

/** Held inside the limits, then rounded half up to 0.5. */
export function clampTarget(celsius: number, limits: RoomLimits): number {
  return roundHalfUp(Math.min(Math.max(celsius, limits.min), limits.max), TARGET_STEP);
}

/**
 * When a change made at `now` ends: at the choice's `until` when it has one (R6), else by its
 * rule: `next_change` at the first set point after `now + NEXT_CHANGE_LEAD_MS` (R8; the timer
 * when there is none), `timer` after the choice's or the room's duration, `manual` never. `week`
 * is the room's week at `now` (`roomWeek`): the composite of the seasons in force on the coming
 * dates (S3), so a change made before midnight ends at a point of the next date's season. The
 * room's longest override is not applied here: it is an override's alone (`overrideEndsAt`, R5),
 * so an off ends by its choice.
 */
export function endsAt(
  choice: EndChoice,
  room: Room,
  week: ResolvedWeek,
  now: Temporal.ZonedDateTime,
): number | undefined {
  if (choice.until !== undefined) return choice.until;
  const timer = now.epochMilliseconds + (choice.durationMs ?? room.overrideDurationMs);
  switch (choice.rule) {
    case "manual":
      return undefined;
    case "timer":
      return timer;
    case "next_change":
      return segmentAt(week, now.add({ milliseconds: NEXT_CHANGE_LEAD_MS })).nextAt ?? timer;
  }
}

/** The room's own end rule and duration, without `until`. */
export function defaultEnd(room: Room): EndChoice {
  return { rule: room.overrideEnd, durationMs: room.overrideDurationMs, until: undefined };
}

/**
 * The end in force (R5): an override's `endsAt`, cut to its `since` plus the room's longest
 * override when that is earlier (or when the override has no end); an off's own `endsAt`, as the
 * cap is for overrides only; undefined on the schedule. Measured from `since`, so a cap lowered
 * later cuts an override already in force.
 */
export function overrideEndsAt(thermostat: Thermostat, room: Room): number | undefined {
  if (thermostat.kind === "schedule") return undefined;
  if (thermostat.kind === "off" || room.overrideMaxMs === undefined) return thermostat.endsAt;
  const capped = thermostat.since + room.overrideMaxMs;
  return thermostat.endsAt === undefined ? capped : Math.min(thermostat.endsAt, capped);
}

/**
 * The end in force of an override made at `now` with this choice (R5): its `endsAt`, cut to `now`
 * plus the room's longest override when that is earlier (or when it has no end). What the room's
 * end will be once the override is saved, for a page to show before it is made (F9).
 */
export function newOverrideEndsAt(
  choice: EndChoice,
  room: Room,
  week: ResolvedWeek,
  now: Temporal.ZonedDateTime,
): number | undefined {
  const end = endsAt(choice, room, week, now);
  if (room.overrideMaxMs === undefined) return end;
  const capped = now.epochMilliseconds + room.overrideMaxMs;
  return end === undefined ? capped : Math.min(end, capped);
}

/** The thermostat has an end in force (`overrideEndsAt`) and it is not after `nowMs`. */
export function ended(thermostat: Thermostat, room: Room, nowMs: number): boolean {
  const end = overrideEndsAt(thermostat, room);
  return end !== undefined && end <= nowMs;
}

/** Equal in kind, target, preset and rule (R21); `endsAt`, `origin` and `since` are ignored. */
export function sameThermostat(a: Thermostat, b: Thermostat): boolean {
  if (a.kind === "schedule" || b.kind === "schedule") return a.kind === b.kind;
  if (a.rule !== b.rule) return false;
  if (a.kind === "off" || b.kind === "off") return a.kind === b.kind;
  return a.target === b.target && a.preset === b.preset;
}

/** Equal in mode, setpoint and `scheduled`. */
export function sameWanted(a: ThermostatWanted, b: ThermostatWanted): boolean {
  return a.mode === b.mode && a.setpoint === b.setpoint && a.scheduled === b.scheduled;
}

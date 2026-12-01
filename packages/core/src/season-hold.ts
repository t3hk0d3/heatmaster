import type { ManualChange, Season, SeasonOffSettings, SeasonSetting } from "./model.ts";
import type { GateState, SeasonHold, Thermostat } from "./thermostat.ts";
import { THERMOSTAT_SETTLE_MS } from "./thermostat-rules.ts";

/*
 * A room held off by the season (plan 3c, S6–S8): held while the active season's setting of its
 * schedule is `off`, or in Autumn/Spring while the outdoor gate is closed. The room thermostat
 * underneath is untouched; the tick writes the hold's wanted state (`windowWanted`, S7).
 */

/** Why a room is held: its schedule's season setting is `off`, or it is warm outside. */
export type HoldReason = "season_off" | "warm";

/**
 * A room's hold as the status shows it. `state` is `resumed` while an exempt override heats,
 * `ignored` while a dropped valve change settles or a room command waits under `ignore`, else
 * `held`. `since` is when the hold began; `holdsValves` whether its valves get the hold's action.
 */
export type SeasonHoldStatus = Readonly<{
  state: "held" | "resumed" | "ignored";
  reason: HoldReason;
  season: Season;
  since: number;
  holdsValves: boolean;
}>;

/**
 * What a room's hold step reads. `reason` undefined: the room is not held. `previous` is the
 * thermostat before judging; `windowHeld` whether the saved opening held the valves (a person's
 * change then belongs to the window step, S7).
 */
export type SeasonHoldInput = Readonly<{
  reason: HoldReason | undefined;
  season: Season;
  settings: SeasonOffSettings;
  thermostat: Thermostat;
  previous: Thermostat;
  personChange: boolean;
  windowHeld: boolean;
}>;

/** The hold after the step, the room's thermostat, whether it holds the valves, its status. */
export type SeasonHoldStep = Readonly<{
  hold: SeasonHold | undefined;
  thermostat: Thermostat;
  holdsValves: boolean;
  status: SeasonHoldStatus | undefined;
}>;

/**
 * `season_off` when the schedule's setting for the active season is `off`; `warm` in
 * `autumn_spring` while the gate is closed; otherwise undefined.
 */
export function heldReason(
  setting: SeasonSetting,
  season: Season,
  gate: GateState,
): HoldReason | undefined {
  if (setting.kind === "off") return "season_off";
  if (season === "autumn_spring" && gate.state === "closed") return "warm";
  return undefined;
}

/**
 * An override heats through the hold (S6) when it started before the hold or `manualChange` is
 * `resume_heating`. The schedule and `off` are never exempt.
 */
export function holdExempt(
  thermostat: Thermostat,
  hold: SeasonHold,
  manualChange: ManualChange,
): boolean {
  if (thermostat.kind !== "override") return false;
  return thermostat.since < hold.since || manualChange === "resume_heating";
}

/** A valve change was dropped under `ignore` less than `THERMOSTAT_SETTLE_MS` ago (S6). */
export function holdDropSettles(hold: SeasonHold | undefined, nowMs: number): boolean {
  if (hold?.droppedAt === undefined) return false;
  const age = nowMs - hold.droppedAt;
  return age >= 0 && age < THERMOSTAT_SETTLE_MS;
}

/**
 * One tick of a room's hold. A room no longer held drops its hold; a newly held one starts a hold
 * since now. A person's change judged during a saved hold, while the room was not off and the
 * window did not hold the valves, is dropped under `ignore`, an exempt override's room included:
 * the room keeps its previous thermostat and the hold's `droppedAt` is now. The hold holds the
 * valves unless the room is off or its override is exempt. The status is `ignored` while a dropped
 * change settles. Returns the given hold object when it does not change.
 */
export function seasonHoldStep(
  hold: SeasonHold | undefined,
  input: SeasonHoldInput,
  nowMs: number,
): SeasonHoldStep {
  const { reason, settings, thermostat, previous } = input;
  if (reason === undefined) {
    return { hold: undefined, thermostat, holdsValves: false, status: undefined };
  }
  let h: SeasonHold = hold ?? { since: nowMs, droppedAt: undefined };
  const exempt = (t: Thermostat): boolean => holdExempt(t, h, settings.manualChange);
  // A change during an exempt override is dropped too: the override keeps heating (ruling, S6).
  const heldBefore = hold !== undefined && previous.kind !== "off" && !input.windowHeld;
  let t = thermostat;
  if (input.personChange && heldBefore && settings.manualChange === "ignore") {
    t = previous;
    h = { ...h, droppedAt: nowMs };
  }
  const holdsValves = t.kind !== "off" && !exempt(t);
  const state = holdDropSettles(h, nowMs)
    ? "ignored"
    : exempt(t)
      ? "resumed"
      : t.kind === "override"
        ? "ignored"
        : "held";
  return {
    hold: h,
    thermostat: t,
    holdsValves,
    status: { state, reason, season: input.season, since: h.since, holdsValves },
  };
}

/**
 * The climate entity's `season_hold` value (S8): the active season's name for a hold by an `off`
 * setting, `warm` for the closed gate, `resumed` and `ignored` as they are; null with no hold.
 */
export function seasonHoldValue(status: SeasonHoldStatus | undefined): string | null {
  if (status === undefined) return null;
  if (status.state !== "held") return status.state;
  return status.reason === "warm" ? "warm" : status.season;
}

/** The holds of the rooms in `roomIds` (S6, as W14); the same map when none is dropped. */
export function pruneHolds(
  holds: ReadonlyMap<string, SeasonHold>,
  roomIds: ReadonlySet<string>,
): ReadonlyMap<string, SeasonHold> {
  const kept = new Map([...holds].filter(([roomId]) => roomIds.has(roomId)));
  return kept.size === holds.size ? holds : kept;
}

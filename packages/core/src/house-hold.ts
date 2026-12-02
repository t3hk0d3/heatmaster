import type { AbsenceMode, HouseMode, HouseModeSetting, ManualChange } from "./model.ts";
import { holdTurn } from "./season-hold.ts";
import type { SeasonHold, Thermostat } from "./thermostat.ts";

/*
 * Each room's mode in Away and Vacation (plan 3d, H11–H13). A room in a mode has a house hold, saved
 * as 3c's season hold is: Away holds its valves (the tick writes `windowWanted(spec, "frost_heat",
 * celsius)`), Vacation does not (the overlaid week does). Running overrides and a person's change
 * follow 3c's S6 with the room's `houseModeChange`.
 */

/**
 * A room's house hold as the status shows it. `state` is `resumed` while an exempt override heats,
 * `ignored` while a dropped valve change settles or a room command waits under `ignore`, else
 * `held`. `since` is when the hold began; `holdsValves` whether its valves get the Away hold;
 * `celsius` is the mode's target for the room.
 */
export type HouseHoldStatus = Readonly<{
  state: "held" | "resumed" | "ignored";
  mode: AbsenceMode;
  since: number;
  holdsValves: boolean;
  celsius: number;
}>;

/**
 * What a room's house hold step reads. `mode` undefined: the room has no mode. `previous` is the
 * thermostat before judging; `aboveHeld` whether the window or the season hold held the valves
 * before this tick (a person's change then belongs to that layer).
 */
export type HouseHoldInput = Readonly<{
  mode: AbsenceMode | undefined;
  celsius: number;
  manualChange: ManualChange;
  thermostat: Thermostat;
  previous: Thermostat;
  personChange: boolean;
  aboveHeld: boolean;
}>;

/** The hold after the step, the room's thermostat, whether it holds the valves, its status. */
export type HouseHoldStep = Readonly<{
  hold: SeasonHold | undefined;
  thermostat: Thermostat;
  holdsValves: boolean;
  status: HouseHoldStatus | undefined;
}>;

/**
 * A room's mode (H11): in Away the schedule's `away` setting, none for `ignore`; in Vacation the
 * schedule's `vacation` setting, or, when that is `ignore`, its `away` setting while the house is
 * empty; none in Home.
 */
export function roomMode(
  houseMode: HouseMode,
  occupied: boolean,
  away: HouseModeSetting,
  vacation: HouseModeSetting,
): AbsenceMode | undefined {
  if (houseMode === "away") return away.kind === "ignore" ? undefined : "away";
  if (houseMode !== "vacation") return undefined;
  if (vacation.kind !== "ignore") return "vacation";
  return !occupied && away.kind !== "ignore" ? "away" : undefined;
}

/**
 * One tick of a room's house hold (H12), as `seasonHoldStep`: a room with no mode drops its hold; a
 * room in a mode starts a hold since now, drops a person's change under `ignore` (unless a layer
 * above held the valves), and exempts a running override. Only Away holds the valves, unless the
 * room is off or its override is exempt; in Vacation the overlaid week puts a dropped change back.
 * Returns the given hold object when it does not change.
 */
export function houseHoldStep(
  hold: SeasonHold | undefined,
  input: HouseHoldInput,
  nowMs: number,
): HouseHoldStep {
  const { mode, thermostat } = input;
  if (mode === undefined) {
    return { hold: undefined, thermostat, holdsValves: false, status: undefined };
  }
  const turn = holdTurn(hold, input, nowMs);
  const holdsValves = mode === "away" && turn.thermostat.kind !== "off" && !turn.exempt;
  return {
    hold: turn.hold,
    thermostat: turn.thermostat,
    holdsValves,
    status: {
      state: turn.state,
      mode,
      since: turn.hold.since,
      holdsValves,
      celsius: input.celsius,
    },
  };
}

/**
 * The climate entity's `house_mode` value (H13): the mode's name while held, `resumed` and
 * `ignored` as they are; null with no hold.
 */
export function houseHoldValue(status: HouseHoldStatus | undefined): string | null {
  if (status === undefined) return null;
  return status.state === "held" ? status.mode : status.state;
}

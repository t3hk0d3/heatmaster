import type { EndRequest, OverrideRequest, StateView, ThermostatView } from "@heatmaster/core";
import { sameValue } from "./config-form.ts";
import { choiceInForce } from "./hm-season-force.ts";
import { choiceRequest, roomChoices } from "./room-choices.ts";
import { roundToStep } from "./room-line.ts";
import { savedRange } from "./saved-text.ts";
import type { Saved } from "./saved-text.ts";
import { roomChoiceKey } from "./store.ts";
import type { ActionKey, PanelSnapshot } from "./store.ts";

/*
 * A change that got no answer may arrive all the same. Here is what a later state has to show for
 * that very change to be in force.
 */

/** The store's key of a change that `hasArrived` can find; undefined for any other. */
export function arrivalKey(change: Saved): ActionKey | undefined {
  switch (change.kind) {
    case "override":
    case "off":
    case "resume":
      return "quick_change";
    case "house_mode":
    case "season":
    case "vacation":
    case "house_child_lock":
      return change.kind;
    case "vacation_cleared":
      return "vacation";
    case "room_choice":
      return roomChoiceKey(change.roomId, change.choice.kind);
    default:
      return undefined;
  }
}

/**
 * Whether the room's change ends as asked. An end that counts from when the server takes it, as a
 * length or a default does, tells a new change from the one before only by its start.
 */
function endsAsAsked(
  end: EndRequest | undefined,
  now: ThermostatView,
  before: ThermostatView | undefined,
): boolean {
  if (end !== undefined && end.rule !== now.rule) return false;
  if (end?.until !== undefined) return Date.parse(end.until) === now.endsAt;
  const counted = end === undefined || end.rule === "timer";
  return !counted || now.since !== before?.since;
}

function overrides({ target, preset }: OverrideRequest, now: ThermostatView): boolean {
  if (now.kind !== "override" || now.preset !== preset) return false;
  return target === undefined || roundToStep(target) === now.target;
}

/**
 * Whether the state shows that very change in force. `before` is the state it was sent with. False
 * for a change without an `arrivalKey`.
 */
export function hasArrived(
  change: Saved,
  before: StateView | undefined,
  snapshot: Pick<PanelSnapshot, "state" | "nowMs">,
): boolean {
  const { state } = snapshot;
  if (state === undefined) return false;
  const house = state.houseMode;
  const thermostat = (roomId: string, of: StateView | undefined): ThermostatView | undefined =>
    of?.rooms.find((room) => room.roomId === roomId)?.thermostat;
  switch (change.kind) {
    case "override":
    case "off": {
      const now = thermostat(change.roomId, state);
      if (now === undefined) return false;
      const made = change.kind === "off" ? now.kind === "off" : overrides(change.request, now);
      const { end } = change.request;
      return made && endsAsAsked(end, now, thermostat(change.roomId, before));
    }
    case "resume":
      return thermostat(change.roomId, state)?.kind === "schedule";
    case "house_mode": {
      if (house === undefined) return false;
      if (change.mode === "auto") return !house.forced;
      // A pause makes the house Home over the mode set by hand, which the state then does not name.
      if (!house.forced || house.reason === "near_home" || house.mode !== change.mode) return false;
      return change.until === undefined || change.until === house.forcedRule;
    }
    case "season":
      return choiceInForce(state) === change.season;
    case "vacation":
      return savedRange(change, snapshot) !== undefined;
    case "vacation_cleared":
      return house !== undefined && house.planned === undefined;
    case "room_choice": {
      const { kind } = change.choice;
      const room = state.rooms.find(({ roomId }) => roomId === change.roomId);
      if (room === undefined) return false;
      const shown = roomChoices(room, state, "en").find(({ key }) => key === kind)?.value;
      return shown !== undefined && sameValue(choiceRequest(kind, shown), change.choice);
    }
    case "house_child_lock":
      return state.childLock === change.policy;
    default:
      return false;
  }
}

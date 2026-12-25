import type { StateView } from "@heatmaster/core";

/**
 * Why nothing can be sent to the valves now: writes are held, or a transport's link is down or
 * faulted. A change saved meanwhile goes out by itself once that is over, but only where changes are
 * saved at all (`savesChanges`). Undefined: sending works.
 */
export type SendingBlock = "held" | "link_down";

/** Home Assistant's key in `links`; every other key is a transport that carries the valves. */
const HA_LINK = "ha";

/** The transports' faults the state names, by their reason code. */
export function transportFaults(state: StateView): readonly string[] {
  return Object.values(state.transportFaults);
}

export function transportDown(state: StateView): boolean {
  return (
    transportFaults(state).length > 0 ||
    Object.entries(state.links).some(([key, up]) => key !== HA_LINK && !up)
  );
}

/**
 * Whether a change to a room is saved: with the configuration or the saved valve records unreadable
 * the server refuses it, and leaves the valves as they are, also once the link is back.
 */
export function savesChanges(state: StateView): boolean {
  return state.configState !== "unreadable" && state.ledgerReadable;
}

export function sendingBlock(state: StateView): SendingBlock | undefined {
  if (state.held) return "held";
  return transportDown(state) ? "link_down" : undefined;
}

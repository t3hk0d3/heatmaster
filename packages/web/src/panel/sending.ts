import type { StateView } from "@heatmaster/core";

/**
 * Why nothing can be sent to the valves now: writes are held, or a transport's link is down or
 * faulted (then a saved change goes out by itself once it is back). Undefined: sending works.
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

export function sendingBlock(state: StateView): SendingBlock | undefined {
  if (state.held) return "held";
  return transportDown(state) ? "link_down" : undefined;
}

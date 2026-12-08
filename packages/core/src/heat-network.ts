import { IMPLICIT_HEAT_NETWORK } from "./model.ts";
import type { Config, HeatNetwork, HeatOutputDefaults, HeatTiming, Room } from "./model.ts";

/** Where a valve's network comes from: its own entry, its room's entry, or the house default. */
export type HeatNetworkSource = "valve" | "room" | "house";

const IMPLICIT_NETWORK: HeatNetwork = {
  id: IMPLICIT_HEAT_NETWORK,
  name: "House",
  outputs: [],
  armed: false,
  timing: {
    minRooms: undefined,
    onDelayMs: undefined,
    minOnMs: undefined,
    minOffMs: undefined,
    maxOnMs: undefined,
  },
};

/** The configured networks in order; with none configured, the implicit `house` network. */
export function heatNetworksOf(config: Config): readonly HeatNetwork[] {
  return config.heatNetworks.length === 0 ? [IMPLICIT_NETWORK] : config.heatNetworks;
}

/** The network's own timings over the house defaults. */
export function networkTiming(network: HeatNetwork, defaults: HeatOutputDefaults): HeatTiming {
  const patch = network.timing;
  return {
    minRooms: patch.minRooms ?? defaults.minRooms,
    onDelayMs: patch.onDelayMs ?? defaults.onDelayMs,
    minOnMs: patch.minOnMs ?? defaults.minOnMs,
    minOffMs: patch.minOffMs ?? defaults.minOffMs,
    maxOnMs: patch.maxOnMs ?? defaults.maxOnMs,
  };
}

/**
 * The network a valve belongs to: its entry, else its room's entry, else `settings.heatNetwork`.
 * With no network configured every valve belongs to the implicit one. Undefined when networks are
 * configured and none of the three names one.
 */
export function valveHeatNetwork(
  valveId: string,
  room: Room,
  config: Config,
): Readonly<{ networkId: string; source: HeatNetworkSource }> | undefined {
  if (config.heatNetworks.length === 0) {
    return { networkId: IMPLICIT_HEAT_NETWORK, source: "house" };
  }
  const own = config.valves.get(valveId)?.heatNetwork;
  if (own !== undefined) return { networkId: own, source: "valve" };
  if (room.heatNetwork !== undefined) return { networkId: room.heatNetwork, source: "room" };
  const fallback = config.settings.heatNetwork;
  if (fallback !== undefined) return { networkId: fallback, source: "house" };
  return undefined;
}

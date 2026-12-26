import { ConfigError, configToRaw, validateConfig } from "@heatmaster/core";
import type { RawDocument } from "../../src/panel/config-form.ts";
import { SETTINGS_SAMPLE } from "../settings-sample.ts";

/** The paths that the core refuses in the configuration; none: it takes it. */
export function refusedPaths(config: RawDocument): readonly string[] {
  try {
    validateConfig(config);
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.issues.map(({ path }) => path);
  }
}

/** What the core takes for a configuration with nothing set, as it writes it itself. */
export const CORE_DEFAULTS: RawDocument = configToRaw(validateConfig({}));

/** A configuration with every setting and preset, a schedule, a room and a heat network. */
export const WHOLE: RawDocument = {
  ...SETTINGS_SAMPLE,
  schedules: [
    {
      id: "home",
      name: "Home",
      week: [{ days: "all", temperature: { "00:00": "eco", "07:00": "comfort" } }],
    },
  ],
  default_schedule: "home",
  rooms: { living: { sensors: [{ ref: "ha:sensor.living_temperature" }] } },
  heat_networks: [{ id: "boiler", name: "Boiler" }],
};

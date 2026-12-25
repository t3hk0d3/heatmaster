import type { StateView } from "@heatmaster/core";
import { valueAt } from "../src/panel/config-form.ts";
import type { RawDocument } from "../src/panel/config-form.ts";
import { houseView, seasonView } from "./builders.ts";
import { mountSettingsPanel } from "./settings-panel.ts";
import type { SettingsOptions } from "./settings-panel.ts";
import { SETTINGS_SAMPLE } from "./settings-sample.ts";

/** Home Assistant's names of the entities in the sample. */
export const NAMES = {
  "ha:weather.home": "Weather",
  "ha:person.one": "Ada",
  "ha:person.two": "Bob",
  "ha:zone.home": "Home",
  "ha:zone.garden": "Garden",
  "ha:zone.near": "Village",
  "ha:input_boolean.guests": "Guest mode",
  "ha:calendar.family": "Family",
};

/** The state's part for this tab, as the server takes it from the config. */
const settingsOf = (config: RawDocument) =>
  Object.fromEntries(
    ["seasons", "season_off", "house_modes"].map((key) => [
      key,
      valueAt(config, ["settings", key]),
    ]),
  ) as StateView["seasonsAndModes"] & object;

/** The trackers of the sample, one at home and one away. */
export const TRACKERS = [
  { ref: "ha:person.one", status: "home", countsHome: true },
  { ref: "ha:person.two", status: "away", countsHome: false },
] as const;

/** Mounts the panel on Seasons and modes, in Winter; see `mountSettingsPanel`. */
export function mountSeasonsPanel(options: SettingsOptions = {}) {
  return mountSettingsPanel(
    {
      tag: "hm-seasons",
      hash: "#/seasons",
      sample: SETTINGS_SAMPLE,
      state: (config) => ({
        season: seasonView(),
        houseMode: houseView({
          trackers: TRACKERS,
          keepHome: [{ ref: "ha:input_boolean.guests", on: false }],
          vacationEnd: "either",
          calendarRead: "read",
        }),
        seasonsAndModes: settingsOf(config),
        settingNames: NAMES,
      }),
    },
    options,
  );
}

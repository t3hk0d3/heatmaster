import type { ClientMocks } from "./builders.ts";
import { mountSettingsPanel } from "./settings-panel.ts";
import type { SettingsOptions } from "./settings-panel.ts";
import { SETTINGS_SAMPLE, withValue } from "./settings-sample.ts";

export type HouseOptions = Omit<SettingsOptions, "client" | "nowMs"> &
  Readonly<{ notifyServices?: ClientMocks["notifyServices"] }>;

/** The sample with open windows on, so that its window settings can be changed. */
const SAMPLE = withValue(SETTINGS_SAMPLE, "settings.window.enabled", true);

/** Mounts the panel on House settings; see `mountSettingsPanel`. */
export function mountHousePanel({ notifyServices, ...house }: HouseOptions = {}) {
  return mountSettingsPanel(
    { tag: "hm-house-settings", hash: "#/settings", sample: SAMPLE },
    { ...house, ...(notifyServices === undefined ? {} : { client: { notifyServices } }) },
  );
}

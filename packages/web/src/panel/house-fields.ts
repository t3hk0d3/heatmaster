import {
  choiceField,
  degreesField,
  limitField,
  numberField,
  range,
  refsField,
  targetField,
  toggleField,
} from "./settings-form.ts";
import type { SettingField } from "./settings-form.ts";

const DROP = "settings.window.temperature";

/**
 * The settings of the House settings page. Not among them: `hold_writes`, which is never saved with
 * a form (H21), and `heat_network` and `heat_output`, which belong to the Heat source tab (H22).
 */
export const HOUSE_FIELDS: readonly SettingField[] = [
  degreesField("presets.comfort", "panel.preset.comfort"),
  degreesField("presets.eco", "panel.preset.eco"),
  degreesField("presets.frost", "panel.preset.frost"),
  degreesField("presets.boost", "panel.preset.boost"),

  choiceField("settings.override_end", "panel.choice.override_end"),
  numberField(
    "settings.override_duration_min",
    "panel.setting.override_duration",
    range(15, 24 * 60),
  ),
  limitField("settings.override_max_h", "panel.setup.longest", undefined, range(1, 168)),
  choiceField("settings.house_mode_change", "panel.choice.house_manual_change"),

  toggleField("settings.window.enabled", "panel.choice.window_enabled"),
  choiceField("settings.window.action", "panel.choice.window_action"),
  targetField("settings.window.target", "panel.setting.window.target"),
  numberField("settings.window.open_debounce_s", "panel.setting.window.open_after", range(0, 600)),
  numberField(
    "settings.window.close_debounce_s",
    "panel.setting.window.close_after",
    range(0, 1800),
  ),
  numberField(
    "settings.window.contact_unavailable_min",
    "panel.setting.window.contact_unavailable",
    range(1, 1440),
  ),
  toggleField(`${DROP}.enabled`, "panel.choice.window_temperature"),
  numberField(`${DROP}.drop_c`, "panel.setting.window.drop", range(0.1, 3, 0.1)),
  numberField(`${DROP}.within_min`, "panel.setting.window.within", range(5, 120)),
  choiceField(`${DROP}.end`, "panel.choice.window_end"),
  numberField(`${DROP}.fixed_min`, "panel.setting.window.fixed", range(5, 240)),
  numberField(`${DROP}.still_min`, "panel.setting.window.still", range(5, 120)),
  numberField(`${DROP}.rejoin_min`, "panel.setting.window.rejoin", range(0, 240)),
  limitField("settings.window.limit_min", "panel.choice.window_limit", "none", range(10, 1440)),
  choiceField("settings.window.after_limit", "panel.setting.window.after_limit"),
  toggleField("settings.window.notify", "panel.setting.window.notify"),
  choiceField("settings.window.manual_change", "panel.choice.window_manual_change"),
  choiceField("settings.window.valve_detection", "panel.setting.window.valve_detection"),

  toggleField("settings.notifications.enabled", "panel.setting.notifications.enabled"),
  numberField(
    "settings.notifications.delay_min",
    "panel.setting.notifications.delay",
    range(0, 60),
  ),
  refsField("settings.notifications.push", "panel.setting.notifications.push"),

  choiceField("settings.child_lock", "panel.choice.child_lock"),
  numberField("settings.frost_floor_c", "panel.setting.frost_floor", range(3, 10, 0.1)),
  choiceField("settings.language", "panel.setting.language"),
  choiceField("settings.timezone", "panel.setting.timezone"),

  numberField(
    "settings.external_write_interval_min",
    "panel.setting.external_write_interval",
    range(1, 60),
  ),
  numberField("settings.sensor_stale_min", "panel.setting.sensor_stale", range(10, 1440)),
  numberField("settings.heat_demand.threshold_c", "panel.setting.heat_demand", range(0.1, 2, 0.1)),
  numberField(
    "settings.heat_demand.running_debounce_min",
    "panel.setting.running_debounce",
    range(0, 15),
  ),
];

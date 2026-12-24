import { isRecord, text, typed } from "./config-form.ts";
import type { SeasonStarts } from "./season-dates.ts";
import {
  choiceField,
  limitField,
  numberField,
  range,
  refsField,
  settingAt,
  targetField,
  textField,
  toggleField,
} from "./settings-form.ts";
import type { SettingField, SettingValue } from "./settings-form.ts";

const STARTS = ["settings", "seasons", "starts"];
const THRESHOLD = ["settings", "seasons", "outdoor", "threshold_c"];
const DIFFERENCE = ["settings", "seasons", "outdoor", "hysteresis_c"];
const QUIET_HOURS = ["settings", "house_modes", "away", "quiet_hours"];
/** The times that the form offers while no quiet hours are set. */
const OFFERED_HOURS = { from: "23:00", to: "06:00" };

/** The texts of a field that has several. */
function textsOf(value: SettingValue): Readonly<Record<string, string>> {
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("this field holds several texts");
  }
  return value as Readonly<Record<string, string>>;
}

/** Without the tail of a binary fraction: 13 - 10.1 is 2.9. A finer number stays one to refuse. */
const exact = (value: number): number => Number(value.toFixed(6));

/** The dates as the document lists them; they are one value, in any order. */
const startsField: SettingField = {
  id: STARTS.join("."),
  kind: "starts",
  paths: [STARTS],
  label: "panel.setting.season_dates",
  limits: [],
  read: (config) => settingAt(config, STARTS) as SeasonStarts,
  write: (value) => [value],
};

/**
 * "Allow heating below" and "Turn off again above" (H18): the second is saved as its difference
 * from the first, so a change of the first writes both.
 */
const thresholdsField: SettingField = {
  id: "settings.seasons.outdoor.thresholds",
  kind: "thresholds",
  paths: [THRESHOLD, DIFFERENCE],
  label: "panel.setting.outdoor.thresholds",
  limits: [
    { ...range(-10, 25, 0.1), refusal: "issue.setting_out_of_range.below" },
    { ...range(0.5, 10, 0.1), refusal: "issue.setting_out_of_range.difference" },
  ],
  read(config) {
    const [below, difference] = [settingAt(config, THRESHOLD), settingAt(config, DIFFERENCE)];
    return { below: text(below), above: text(exact(Number(below) + Number(difference))) };
  },
  write(value) {
    const texts = textsOf(value);
    const [below, above] = [typed(texts.below ?? ""), typed(texts.above ?? "")];
    if (typeof above === "string") return [below, above];
    // The first is refused by itself, and there is no difference to give.
    if (typeof below === "string") return [below, undefined];
    return [below, exact(above - below)];
  },
};

const quietHoursField: SettingField = {
  id: QUIET_HOURS.join("."),
  kind: "quiet_hours",
  paths: [QUIET_HOURS],
  label: "panel.setting.away.quiet_hours",
  limits: [],
  read(config) {
    const hours = settingAt(config, QUIET_HOURS);
    return isRecord(hours)
      ? { on: "on", from: text(hours.from), to: text(hours.to) }
      : { on: "off", ...OFFERED_HOURS };
  },
  write(value) {
    const { on, from, to } = textsOf(value);
    return [on === "on" ? { from, to } : undefined];
  },
};

/** The settings of the Seasons and modes tab. */
export const MODES_FIELDS: readonly SettingField[] = [
  startsField,
  choiceField("settings.seasons.outdoor.source", "panel.setting.outdoor.source"),
  thresholdsField,
  numberField("settings.seasons.outdoor.window_h", "panel.setting.outdoor.window", range(1, 72)),
  choiceField("settings.seasons.outdoor.method", "panel.setting.outdoor.method"),
  choiceField("settings.seasons.outdoor.fallback", "panel.setting.outdoor.fallback"),
  choiceField("settings.season_off.action", "panel.choice.season_off_action"),
  targetField("settings.season_off.target", "panel.setting.season_off.target"),
  choiceField("settings.season_off.manual_change", "panel.choice.season_manual_change"),
  refsField("settings.house_modes.presence.trackers", "panel.setting.presence.trackers"),
  refsField("settings.house_modes.presence.home_zones", "panel.setting.presence.home_zones"),
  refsField("settings.house_modes.presence.near_zones", "panel.setting.presence.near_zones"),
  refsField("settings.house_modes.presence.keep_home", "panel.setting.presence.keep_home"),
  choiceField("settings.house_modes.presence.unreporting", "panel.setting.presence.unreporting"),
  numberField("settings.house_modes.away.delay_min", "panel.setting.away.delay", range(0, 240)),
  quietHoursField,
  targetField("settings.house_modes.away.target", "panel.setting.away.target"),
  toggleField("settings.house_modes.away.notify", "panel.setting.away.notify"),
  numberField(
    "settings.house_modes.away.end_delay_min",
    "panel.setting.away.end_delay",
    range(0, 30),
  ),
  limitField(
    "settings.house_modes.vacation.after_away_h",
    "panel.setting.vacation.after_away",
    "off",
    range(1, 336),
  ),
  targetField("settings.house_modes.vacation.target", "panel.setting.vacation.target"),
  choiceField("settings.house_modes.vacation.end", "panel.setting.vacation.end"),
  choiceField("settings.house_modes.vacation.calendar", "panel.setting.vacation.calendar"),
  textField(
    "settings.house_modes.vacation.calendar_match",
    "panel.setting.vacation.calendar_match",
  ),
  choiceField("settings.house_modes.forced_until", "panel.setting.forced_until"),
];

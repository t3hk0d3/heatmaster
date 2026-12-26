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
  textsOf,
  toggleField,
} from "./settings-form.ts";
import type { SettingField } from "./settings-form.ts";

const STARTS = ["settings", "seasons", "starts"];
const THRESHOLD = ["settings", "seasons", "outdoor", "threshold_c"];
const DIFFERENCE = ["settings", "seasons", "outdoor", "hysteresis_c"];
const QUIET_HOURS = ["settings", "house_modes", "away", "quiet_hours"];
/** The times that the form offers while no quiet hours are set. */
const OFFERED_HOURS = { from: "23:00", to: "06:00" };

/** Without the tail of a binary fraction: 13 - 10.1 is 2.9. A finer number stays one to refuse. */
const exact = (value: number): number => Number(value.toFixed(6));

/**
 * The dates as the document lists them; they are one value, and their order counts, as the strip
 * goes by their index.
 */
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

export const SEASON_STARTS = startsField.id;
export const OUTDOOR_THRESHOLDS = thresholdsField.id;
export const OUTDOOR_FALLBACK = "settings.seasons.outdoor.fallback";
export const TRACKERS = "settings.house_modes.presence.trackers";
export const KEEP_HOME = "settings.house_modes.presence.keep_home";
export const HOME_ZONES = "settings.house_modes.presence.home_zones";
export const NEAR_ZONES = "settings.house_modes.presence.near_zones";
export const UNREPORTING = "settings.house_modes.presence.unreporting";
export const AWAY_TARGET = "settings.house_modes.away.target";
export const AFTER_AWAY = "settings.house_modes.vacation.after_away_h";
export const VACATION_TARGET = "settings.house_modes.vacation.target";
/** When a vacation planned by hand ends. */
export const VACATION_END = "settings.house_modes.vacation.end";
export const CALENDAR = "settings.house_modes.vacation.calendar";
export const CALENDAR_MATCH = "settings.house_modes.vacation.calendar_match";
/** Until when a mode set by hand lasts. */
export const FORCED_UNTIL = "settings.house_modes.forced_until";

/** The groups of the Seasons and modes tab, in its order; `advanced` is closed at first. */
export const MODES_GROUPS = {
  dates: [startsField],
  outdoor: [
    choiceField("settings.seasons.outdoor.source", "panel.setting.outdoor.source"),
    thresholdsField,
    numberField("settings.seasons.outdoor.window_h", "panel.setting.outdoor.window", range(1, 72)),
    choiceField("settings.seasons.outdoor.method", "panel.setting.outdoor.method"),
    choiceField(OUTDOOR_FALLBACK, "panel.setting.outdoor.fallback"),
  ],
  advanced: [
    choiceField("settings.season_off.action", "panel.choice.season_off_action"),
    targetField("settings.season_off.target", "panel.setting.season_off.target"),
    choiceField("settings.season_off.manual_change", "panel.choice.season_manual_change"),
  ],
  mode: [choiceField(FORCED_UNTIL, "panel.setting.forced_until")],
  presence: [
    refsField(TRACKERS, "panel.setting.presence.trackers"),
    refsField(KEEP_HOME, "panel.setting.presence.keep_home"),
  ],
  zones: [
    refsField(HOME_ZONES, "panel.setting.presence.home_zones"),
    refsField(NEAR_ZONES, "panel.setting.presence.near_zones"),
    choiceField(UNREPORTING, "panel.setting.presence.unreporting"),
  ],
  away: [
    numberField("settings.house_modes.away.delay_min", "panel.setting.away.delay", range(0, 240)),
    quietHoursField,
    targetField(AWAY_TARGET, "panel.setting.away.target"),
    toggleField("settings.house_modes.away.notify", "panel.setting.away.notify"),
    numberField(
      "settings.house_modes.away.end_delay_min",
      "panel.setting.away.end_delay",
      range(0, 30),
    ),
  ],
  vacation: [
    limitField(AFTER_AWAY, "panel.setting.vacation.after_away", "off", range(1, 336)),
    targetField(VACATION_TARGET, "panel.setting.vacation.target"),
    choiceField(VACATION_END, "panel.setting.vacation.end"),
    choiceField(CALENDAR, "panel.setting.vacation.calendar"),
    textField(CALENDAR_MATCH, "panel.setting.vacation.calendar_match"),
  ],
} as const satisfies Readonly<Record<string, readonly SettingField[]>>;

export type ModesGroup = keyof typeof MODES_GROUPS;

/** The settings of the Seasons and modes tab. */
export const MODES_FIELDS: readonly SettingField[] = Object.values(MODES_GROUPS).flat();

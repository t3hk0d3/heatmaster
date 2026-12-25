import type { EntityView, RawPresets } from "@heatmaster/core";
import type { EntityFilter } from "../api.ts";
import type { TextKey } from "../i18n.ts";
import type { FormSettings, SettingField } from "./settings-form.ts";

/*
 * What a row needs to draw a setting beyond its field: units, options, and where entities come from.
 * The tables are typed by the core's document, so a setting or an option that it adds is a type error
 * here until it is listed.
 */

// ---- the document's settings by path ------------------------------------------------------------

/** `[path, type]` of every setting that is no object, its path written with dots. */
type Leaf<T, Path extends string = ""> = {
  [K in keyof T & string]-?: NonNullable<T[K]> extends infer V
    ? [V] extends [readonly unknown[]]
      ? readonly [`${Path}${K}`, V]
      : [V] extends [object]
        ? Leaf<V, `${Path}${K}.`>
        : readonly [`${Path}${K}`, V]
    : never;
}[keyof T & string];

type Setting = Leaf<Readonly<{ settings: FormSettings; presets: RawPresets }>>;

/** A setting that is a number, or may be one. */
type NumberPath<S = Setting> = S extends readonly [infer P extends string, infer V]
  ? [Extract<V, number>] extends [never]
    ? never
    : P
  : never;

/** A setting that is one of a few words. */
type WordSetting<S = Setting> = S extends readonly [string, infer V]
  ? [V] extends [string]
    ? string extends V
      ? never
      : S
    : never
  : never;

/** A setting that is any text; the quiet hours are drawn as one. */
type TextPath<S = Setting> = S extends readonly [infer P extends string, infer V]
  ? string extends V
    ? P extends `${string}.quiet_hours.${string}`
      ? never
      : P
    : never
  : never;

/** A setting that is a list of texts. */
type ListPath<S = Setting> = S extends readonly [infer P extends string, infer V]
  ? [V] extends [readonly string[]]
    ? P
    : never
  : never;

// ---- the tables ---------------------------------------------------------------------------------

const HOURS = "panel.unit.hours";
const MINUTES = "panel.unit.minutes";
const SECONDS = "panel.unit.seconds";
const CELSIUS = "panel.unit.celsius";

const UNITS: Readonly<Record<NumberPath, TextKey>> = {
  "presets.comfort": CELSIUS,
  "presets.eco": CELSIUS,
  "presets.frost": CELSIUS,
  "presets.boost": CELSIUS,
  "settings.external_write_interval_min": MINUTES,
  "settings.sensor_stale_min": MINUTES,
  "settings.override_duration_min": MINUTES,
  "settings.override_max_h": HOURS,
  "settings.window.target": CELSIUS,
  "settings.window.open_debounce_s": SECONDS,
  "settings.window.close_debounce_s": SECONDS,
  "settings.window.contact_unavailable_min": MINUTES,
  "settings.window.temperature.drop_c": CELSIUS,
  "settings.window.temperature.within_min": MINUTES,
  "settings.window.temperature.fixed_min": MINUTES,
  "settings.window.temperature.still_min": MINUTES,
  "settings.window.temperature.rejoin_min": MINUTES,
  "settings.window.limit_min": MINUTES,
  "settings.seasons.outdoor.threshold_c": CELSIUS,
  "settings.seasons.outdoor.hysteresis_c": CELSIUS,
  "settings.seasons.outdoor.window_h": HOURS,
  "settings.season_off.target": CELSIUS,
  "settings.house_modes.away.delay_min": MINUTES,
  "settings.house_modes.away.target": CELSIUS,
  "settings.house_modes.away.end_delay_min": MINUTES,
  "settings.house_modes.vacation.after_away_h": HOURS,
  "settings.house_modes.vacation.target": CELSIUS,
  "settings.heat_demand.threshold_c": CELSIUS,
  "settings.heat_demand.running_debounce_min": MINUTES,
  "settings.frost_floor_c": CELSIUS,
  "settings.notifications.delay_min": MINUTES,
};

const MANUAL_CHANGE = {
  resume_heating: "panel.choice.manual_change.resume_heating",
  ignore: "panel.choice.manual_change.ignore",
} as const;

const OFF_ACTION = {
  frost_heat: "panel.choice.action.frost_heat",
  off: "panel.choice.action.off",
} as const;

/** The text of each option, in the order in which they are offered. */
const OPTIONS: {
  readonly [S in WordSetting as S[0]]: Readonly<Record<S[1], TextKey>>;
} = {
  "settings.language": { en: "panel.option.language.en", ru: "panel.option.language.ru" },
  "settings.override_end": {
    next_change: "panel.choice.override_end.next_change",
    timer: "panel.choice.override_end.timer",
    manual: "panel.choice.override_end.manual",
  },
  "settings.house_mode_change": MANUAL_CHANGE,
  "settings.child_lock": {
    off: "panel.choice.child_lock.off",
    always: "panel.choice.child_lock.always",
    when_away: "panel.choice.child_lock.when_away",
  },
  "settings.window.action": OFF_ACTION,
  "settings.window.temperature.end": {
    fixed: "panel.choice.window_end.fixed",
    stopped_falling: "panel.choice.window_end.stopped_falling",
  },
  "settings.window.after_limit": {
    heat: "panel.option.window.after_limit.heat",
    stay: "panel.option.window.after_limit.stay",
  },
  "settings.window.manual_change": MANUAL_CHANGE,
  "settings.window.valve_detection": {
    off_when_watched: "panel.option.window.valve_detection.off_when_watched",
    always_off: "panel.option.window.valve_detection.always_off",
    leave: "panel.option.window.valve_detection.leave",
  },
  "settings.seasons.outdoor.method": {
    average: "panel.option.outdoor.method.average",
    min: "panel.option.outdoor.method.min",
  },
  "settings.seasons.outdoor.fallback": {
    on: "panel.option.outdoor.fallback.on",
    off: "panel.option.outdoor.fallback.off",
    keep: "panel.option.outdoor.fallback.keep",
  },
  "settings.season_off.action": OFF_ACTION,
  "settings.season_off.manual_change": MANUAL_CHANGE,
  "settings.house_modes.presence.unreporting": {
    ignore: "panel.option.presence.unreporting.ignore",
    home: "panel.option.presence.unreporting.home",
    away: "panel.option.presence.unreporting.away",
  },
  "settings.house_modes.vacation.end": {
    date: "panel.option.vacation.end.date",
    arrival: "panel.option.vacation.end.arrival",
    either: "panel.option.vacation.end.either",
  },
  "settings.house_modes.forced_until": {
    change: "panel.option.forced_until.change",
    cleared: "panel.option.forced_until.cleared",
  },
};

/** Which entities the picker offers for a setting. */
export type EntitySource = Readonly<{
  /** What Home Assistant is asked for; it knows one domain at most. */
  filter: EntityFilter;
  /** Which of these fit, where the filter cannot say it. */
  fits?: (entity: EntityView) => boolean;
}>;

/** A setting that names one entity, or none. */
type OneEntity = Readonly<{ kind: "entity"; none: TextKey; source: EntitySource }>;
/** One of the browser's time zones, or none. */
type ZoneName = Readonly<{ kind: "timezone"; none: TextKey }>;

const TEXTS: Readonly<Record<TextPath, OneEntity | ZoneName | "typed">> = {
  "settings.timezone": { kind: "timezone", none: "panel.option.timezone.none" },
  "settings.seasons.outdoor.source": {
    kind: "entity",
    none: "panel.option.outdoor.source.none",
    source: {
      filter: {},
      fits: ({ entityId, deviceClass }) =>
        isOf(["weather"])({ entityId }) ||
        (isOf(["sensor"])({ entityId }) && deviceClass === "temperature"),
    },
  },
  "settings.house_modes.vacation.calendar": {
    kind: "entity",
    none: "panel.option.vacation.calendar.none",
    source: { filter: { domain: "calendar" } },
  },
  "settings.house_modes.vacation.calendar_match": "typed",
};

/** A list of entities; `apart`: another list that may not name the same ones. */
export type EntityList = Readonly<{ add: TextKey; source: EntitySource; apart?: string }>;

const LISTS: Readonly<Record<ListPath, EntityList | "page">> = {
  "settings.house_modes.presence.trackers": {
    add: "panel.rows.add.tracker",
    source: {
      filter: {},
      fits: isOf(["person", "device_tracker", "group", "binary_sensor", "input_boolean"]),
    },
  },
  "settings.house_modes.presence.home_zones": {
    add: "panel.rows.add.home_zone",
    source: { filter: { domain: "zone" } },
    apart: "settings.house_modes.presence.near_zones",
  },
  "settings.house_modes.presence.near_zones": {
    add: "panel.rows.add.near_zone",
    // Home Assistant's own Home zone is home, whether it is listed or not.
    source: { filter: { domain: "zone" }, fits: ({ entityId }) => entityId !== "zone.home" },
    apart: "settings.house_modes.presence.home_zones",
  },
  "settings.house_modes.presence.keep_home": {
    add: "panel.rows.add.keep_home",
    source: { filter: {}, fits: isOf(["input_boolean", "binary_sensor", "switch"]) },
  },
  // Services, which no entity picker lists.
  "settings.notifications.push": "page",
};

/** A limit that may be none: how that is called, and the number to start from without one so far. */
export type NoLimit = Readonly<{ none: TextKey; start: number }>;

// Only the field says that a number may be none, so a test asks for each.
const NO_LIMITS: Readonly<Partial<Record<NumberPath, NoLimit>>> = {
  "settings.override_max_h": { none: "panel.setup.no_limit", start: 24 },
  "settings.window.limit_min": { none: "panel.choice.window_limit.none", start: 120 },
  "settings.house_modes.vacation.after_away_h": {
    none: "panel.option.vacation.after_away.none",
    start: 24,
  },
};

// ---- looking them up ----------------------------------------------------------------------------

function isOf(domains: readonly string[]) {
  return ({ entityId }: Pick<EntityView, "entityId">): boolean =>
    domains.includes(entityId.slice(0, entityId.indexOf(".")));
}

/** The entry of a table; a field that has none was put in the settings tables without it. */
function entry<T>(table: Readonly<Partial<Record<string, T>>>, id: string, what: string): T {
  const found = Object.hasOwn(table, id) ? table[id] : undefined;
  if (found === undefined) throw new Error(`the setting ${id} has no ${what}`);
  return found;
}

/** The unit of the number at the field's path; `n`: which of its paths. */
export const unitOf = ({ paths }: SettingField, n = 0): TextKey =>
  entry(UNITS, (paths[n] ?? []).join("."), "unit");

/** The options of a choice, or what else it is chosen from. */
export type Choice =
  | Readonly<{ kind: "options"; options: readonly (readonly [value: string, text: TextKey])[] }>
  | OneEntity
  | ZoneName;

export function choiceOf({ id }: SettingField): Choice {
  if (Object.hasOwn(OPTIONS, id)) {
    const options = entry<Readonly<Record<string, TextKey>>>(OPTIONS, id, "options");
    return { kind: "options", options: Object.entries(options) };
  }
  const from = entry(TEXTS, id, "options");
  if (from === "typed") throw new Error(`the setting ${id} is a typed text`);
  return from;
}

/** Where a list's entities come from; undefined: the page draws the list. */
export function listOf({ id }: SettingField): EntityList | undefined {
  const list = entry(LISTS, id, "source of entities");
  return list === "page" ? undefined : list;
}

export const noLimitOf = ({ id }: SettingField): NoLimit => entry(NO_LIMITS, id, "word for none");

/** Whether the page draws the field's control, in the slot named after its id. */
export const leftToPage = (field: SettingField): boolean =>
  field.kind === "starts" || (field.kind === "refs" && listOf(field) === undefined);

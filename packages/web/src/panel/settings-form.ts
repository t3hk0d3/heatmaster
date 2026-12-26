import type { ApiError, PresetName, Presets, RawPresets, RawSettings } from "@heatmaster/core";
import { isTextKey } from "../i18n.ts";
import type { TextKey, Translate } from "../i18n.ts";
import {
  PRESET_NAMES,
  houseValue,
  isRecord,
  placeIssues,
  sameValue,
  text,
  typed,
  valueAt,
  withKey,
} from "./config-form.ts";
import type { ConfigEdit, Followed, PlacedRefusal, RawDocument } from "./config-form.ts";
import type { FormFields } from "./draft-outcome.ts";
import type { SeasonStarts } from "./season-dates.ts";

/*
 * The forms of the house's settings, each made from a table of fields. A page gives its table to
 * `settingsFields` and that to its `ConfigDraft`; the form holds the value of each field by its id.
 */

/**
 * What a field holds. Typed numbers are text, as typed. The record is for a field of several texts:
 * the two outdoor thresholds, and the quiet hours.
 */
export type SettingValue =
  string | boolean | readonly string[] | SeasonStarts | Readonly<Record<string, string>>;

/** The value of each field, by its id. */
export type SettingsForm = Readonly<Record<string, SettingValue>>;

/** Which control a field needs, and so what its value is. */
export type SettingKind =
  /** A typed number. */
  | "number"
  /** A word or a ref, taken as it is; empty: none, where the setting may have none. */
  | "choice"
  /** A typed text, saved without the spaces around it. */
  | "text"
  /** A boolean. */
  | "toggle"
  /** The name of a preset, or typed degrees. */
  | "target"
  /** A typed number, or `NO_LIMIT`. */
  | "limit"
  /** A list of refs or services, whose order means nothing. */
  | "refs"
  /** The season start dates. */
  | "starts"
  /** `below` and `above`, typed degrees. */
  | "thresholds"
  /** `on` (`"on"` or `"off"`), `from` and `to`, times of day. */
  | "quiet_hours";

/** The numbers that the core accepts, and the text that names them when it refuses one. */
export type NumberLimits = Readonly<{ min: number; max: number; step: number; refusal: TextKey }>;

export type SettingField = Readonly<{
  id: string;
  kind: SettingKind;
  /** Where the document holds it: a list of keys from its root for each key the field writes. */
  paths: readonly (readonly string[])[];
  label: TextKey;
  /** The limits of the number at each path, in the same order; empty where none is typed. */
  limits: readonly NumberLimits[];
  /** Its value in the document; a key that is not there has the core's default. */
  read(config: RawDocument): SettingValue;
  /** What each path is set to; undefined: the key is left out. */
  write(value: SettingValue, form: SettingsForm): readonly unknown[];
}>;

/** The value of a limit that is none. */
export const NO_LIMIT = "none";

// ---- the core's defaults ------------------------------------------------------------------------

/** The type's keys at every depth, none of them optional; `undefined` says that a key has none. */
type EveryKey<T> = T extends readonly (infer Item)[]
  ? readonly EveryKey<Item>[]
  : T extends object
    ? { readonly [K in keyof T]-?: EveryKey<T[K]> | undefined }
    : T;

/** The settings that these forms hold. */
export type FormSettings = Omit<RawSettings, "hold_writes" | "heat_network" | "heat_output">;

/**
 * What the core takes for a key that the document leaves out. The page may import only types from
 * the core, so its `DEFAULT_*` values (`model.ts`) are repeated here. The type asks for every key.
 */
const DEFAULTS: EveryKey<Readonly<{ settings: FormSettings; presets: RawPresets }>> = {
  settings: {
    external_write_interval_min: 5,
    sensor_stale_min: 120,
    timezone: undefined,
    language: "en",
    override_end: "next_change",
    override_duration_min: 120,
    override_max_h: undefined,
    window: {
      enabled: true,
      action: "frost_heat",
      target: "frost",
      open_debounce_s: 30,
      close_debounce_s: 60,
      contact_unavailable_min: 30,
      temperature: {
        enabled: true,
        drop_c: 0.4,
        within_min: 20,
        end: "fixed",
        fixed_min: 30,
        still_min: 20,
        rejoin_min: 60,
      },
      limit_min: 120,
      after_limit: "heat",
      notify: true,
      manual_change: "resume_heating",
      valve_detection: "off_when_watched",
    },
    seasons: {
      starts: [
        { from: "12-01", season: "winter" },
        { from: "03-01", season: "autumn_spring" },
        { from: "06-01", season: "summer" },
        { from: "09-01", season: "autumn_spring" },
      ],
      outdoor: {
        source: undefined,
        threshold_c: 10,
        hysteresis_c: 2,
        window_h: 24,
        method: "average",
        fallback: "on",
      },
    },
    season_off: { action: "frost_heat", target: "frost", manual_change: "resume_heating" },
    house_modes: {
      presence: {
        trackers: [],
        home_zones: ["ha:zone.home"],
        near_zones: [],
        keep_home: [],
        unreporting: "ignore",
      },
      away: {
        delay_min: 30,
        quiet_hours: undefined,
        target: "eco",
        notify: false,
        end_delay_min: 0,
      },
      vacation: {
        after_away_h: 24,
        target: "frost",
        end: "either",
        calendar: undefined,
        calendar_match: "Vacation",
      },
      forced_until: "change",
    },
    house_mode_change: "resume_heating",
    child_lock: "off",
    heat_demand: { threshold_c: 0.3, running_debounce_min: 2 },
    frost_floor_c: 5,
    notifications: { enabled: true, delay_min: 5, push: [] },
  },
  presets: { comfort: 20, eco: 17, frost: 7, boost: 23 },
};

/** The document's value at the path, or the core's default; undefined: there is neither. */
export const settingAt = (config: RawDocument, path: readonly string[]): unknown =>
  valueAt(config, path) ?? valueAt(DEFAULTS, path);

/** The house's preset temperatures as the document has them. */
export const housePresets = (config: RawDocument): Presets => {
  const celsius = (name: PresetName): number => Number(settingAt(config, ["presets", name]));
  return {
    comfort: celsius("comfort"),
    eco: celsius("eco"),
    frost: celsius("frost"),
    boost: celsius("boost"),
  };
};

// ---- the kinds of fields ------------------------------------------------------------------------

/** A range of numbers: whole ones, or in steps of `step`. */
export const range = (min: number, max: number, step = 1): NumberLimits => ({
  min,
  max,
  step,
  refusal: step === 1 ? "issue.setting_out_of_range.whole" : "issue.setting_out_of_range",
});

const DEGREES: NumberLimits = { ...range(4, 35, 0.5), refusal: "issue.temperature_invalid" };

const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value);

export function textOf(value: SettingValue): string {
  if (typeof value !== "string") throw new Error("this field holds a text");
  return value;
}

/** The texts of a field that has several. */
export function textsOf(value: SettingValue): Readonly<Record<string, string>> {
  if (typeof value !== "object" || isList(value)) {
    throw new Error("this field holds several texts");
  }
  return value;
}

export function refsOf(value: unknown): readonly string[] {
  return isList(value) ? value.filter((item) => typeof item === "string") : [];
}

/** A field that writes one key, `path` written with dots; that is its id, too. */
function oneKey(
  path: string,
  label: TextKey,
  kind: SettingKind,
  limits: NumberLimits | undefined,
  read: (raw: unknown) => SettingValue,
  write: (value: SettingValue) => unknown,
): SettingField {
  const keys = path.split(".");
  return {
    id: path,
    kind,
    paths: [keys],
    label,
    limits: limits === undefined ? [] : [limits],
    read: (config) => read(settingAt(config, keys)),
    write: (value) => [write(value)],
  };
}

export const numberField = (path: string, label: TextKey, limits: NumberLimits): SettingField =>
  oneKey(path, label, "number", limits, text, (value) => typed(textOf(value)));

/** A temperature as a preset has it. */
export const degreesField = (path: string, label: TextKey): SettingField =>
  numberField(path, label, DEGREES);

export function choiceField(path: string, label: TextKey): SettingField {
  // Without a default the key is left out for none; else an empty text is the server's to refuse.
  const mayBeNone = valueAt(DEFAULTS, path.split(".")) === undefined;
  return oneKey(path, label, "choice", undefined, text, (value) =>
    mayBeNone && value === "" ? undefined : textOf(value),
  );
}

export const textField = (path: string, label: TextKey): SettingField =>
  oneKey(path, label, "text", undefined, text, (value) => textOf(value).trim());

export const toggleField = (path: string, label: TextKey): SettingField =>
  oneKey(
    path,
    label,
    "toggle",
    undefined,
    (raw) => raw === true,
    (value) => value === true,
  );

export const presetOf = (value: SettingValue): PresetName | undefined =>
  PRESET_NAMES.find((name) => name === value);

export const targetField = (path: string, label: TextKey): SettingField =>
  oneKey(path, label, "target", DEGREES, text, (value) => presetOf(value) ?? typed(textOf(value)));

/** A number or none; `none`: the word that the document has for none, undefined: it has no key. */
export const limitField = (
  path: string,
  label: TextKey,
  none: "none" | "off" | undefined,
  limits: NumberLimits,
): SettingField =>
  oneKey(
    path,
    label,
    "limit",
    limits,
    (raw) => (raw === none ? NO_LIMIT : text(raw)),
    (value) => (value === NO_LIMIT ? none : typed(textOf(value))),
  );

export const refsField = (path: string, label: TextKey): SettingField =>
  oneKey(path, label, "refs", undefined, refsOf, refsOf);

// ---- the form -----------------------------------------------------------------------------------

/** What the form shows of values from elsewhere because a field has this value. */
export type Follows = (field: SettingField, value: SettingValue) => readonly Followed[];

/** A target that names a preset shows the temperature of that preset. */
export const followedPresets: Follows = ({ kind }, value) => {
  const preset = kind === "target" ? presetOf(value) : undefined;
  if (preset === undefined) return [];
  const path = ["presets", preset];
  return [houseValue(`panel.preset.${preset}`, path, valueAt(DEFAULTS, path))];
};

/** The document with the value at the path, or without its key for undefined. */
function withPath(raw: RawDocument, path: readonly string[], value: unknown): RawDocument {
  const [key, ...rest] = path;
  if (key === undefined) return raw;
  if (rest.length === 0) return withKey(raw, key, value);
  const inner = raw[key];
  return { ...raw, [key]: withPath(isRecord(inner) ? inner : {}, rest, value) };
}

/** A form over the fields of a table, ready to be spread into the owner of a `ConfigDraft`. */
export type SettingsFields = FormFields<SettingsForm, string, string> &
  Readonly<{
    read(config: RawDocument): SettingsForm;
    /** `id`: what the `ConfigDraft` edits, which does not matter here. */
    edit(id: string, from: SettingsForm, to: SettingsForm): ConfigEdit;
  }>;

/**
 * The form over a table's fields. A save writes only the keys that differ, so a default that the
 * document leaves out is not written along with a neighbour. The parts of a list are its entries, so
 * that two people can each add one (H23); any other field is one value.
 */
export function settingsFields(table: readonly SettingField[], follows: Follows): SettingsFields {
  const byId = new Map(table.map((field) => [field.id, field]));
  const fieldOf = (id: string): SettingField => {
    const field = byId.get(id);
    if (field === undefined) throw new Error(`the table has no field ${id}`);
    return field;
  };
  const valueOf = (form: SettingsForm, id: string): SettingValue => {
    const value = form[id];
    if (value === undefined) throw new Error(`the form has no field ${id}`);
    return value;
  };
  const written = (form: SettingsForm, field: SettingField): readonly unknown[] =>
    field.write(valueOf(form, field.id), form);
  /** What is written, to be compared: the order of a list of refs means nothing. */
  const compared = (form: SettingsForm, field: SettingField): readonly unknown[] =>
    field.kind === "refs" ? [refsOf(valueOf(form, field.id)).toSorted()] : written(form, field);
  const differ = (from: SettingsForm, to: SettingsForm): readonly SettingField[] =>
    table.filter((field) => !sameValue(compared(from, field), compared(to, field)));

  return {
    read: (config) => Object.fromEntries(table.map((field) => [field.id, field.read(config)])),
    changed: (from, to) => differ(from, to).map(({ id }) => id),
    take(form, theirs, id, parts = []) {
      const value = valueOf(theirs, id);
      if (parts.length === 0 || fieldOf(id).kind !== "refs") return { ...form, [id]: value };
      const [own, other] = [refsOf(valueOf(form, id)), refsOf(value)];
      const kept = own.filter((ref) => !parts.includes(ref) || other.includes(ref));
      const added = parts.filter((ref) => other.includes(ref) && !own.includes(ref));
      return { ...form, [id]: [...kept, ...added] };
    },
    split: (id, a, b) =>
      fieldOf(id).kind === "refs"
        ? [...new Set([a, b].flatMap((form) => refsOf(valueOf(form, id))))]
        : [],
    value: (form, id, ref) =>
      ref === undefined ? compared(form, fieldOf(id)) : refsOf(valueOf(form, id)).includes(ref),
    edit(_id, from, to) {
      const fields = differ(from, to);
      const set = fields.flatMap((field) => {
        const [before, after] = [written(from, field), written(to, field)];
        return field.paths.flatMap((path, n) =>
          sameValue(before[n], after[n]) ? [] : [{ path, value: after[n] }],
        );
      });
      return {
        // All paths of a field, also one that stays as it is: they are one value to the person.
        paths: [
          ...fields.flatMap(({ paths }) => paths),
          ...fields.flatMap((field) => follows(field, valueOf(to, field.id))),
        ],
        change: (raw) => set.reduce((now, { path, value }) => withPath(now, path, value), raw),
      };
    },
  };
}

// ---- refusals -----------------------------------------------------------------------------------

/** What the core calls a number that it does not take, or a text in its place. */
const NUMBER_CODES: readonly string[] = [
  "type_invalid",
  "setting_out_of_range",
  "temperature_invalid",
  "window_value_unsupported",
];

/** A number of the form as the page shows it: `0.4`, in Russian `0,4`. */
export const shownNumber = (value: string, t: Translate): string =>
  value.replace(".", t("panel.decimal_point"));

/** What to type instead of a number that the core does not take. */
export function limitsText(limits: NumberLimits, t: Translate): string {
  return t(limits.refusal, {
    min: shownNumber(String(limits.min), t),
    max: shownNumber(String(limits.max), t),
    step: shownNumber(String(limits.step), t),
    below: t("panel.setting.outdoor.below"),
    above: t("panel.setting.outdoor.above"),
  });
}

/** Whether the core takes the number: it lies in the range, on one of its steps. */
function takes({ min, max, step }: NumberLimits, value: unknown): boolean {
  if (typeof value !== "number" || value < min || value > max) return false;
  const steps = value * Math.round(1 / step);
  // Tenths are not exact in binary, whole numbers and halves are; the core's rules say the same.
  return step === 0.1 ? Math.abs(steps - Math.round(steps)) < 1e-9 : Number.isInteger(steps);
}

/** The first limits of the field that the core would refuse this value for. */
export function brokenLimits(
  field: SettingField,
  value: SettingValue,
  form: SettingsForm,
): NumberLimits | undefined {
  const written = field.write(value, form);
  return field.limits.find((limits, n) => !takes(limits, written[n]));
}

/** The presets as the form has them, where it does and the core takes them; else the saved ones. */
export function presetsIn(
  table: readonly SettingField[],
  form: SettingsForm | undefined,
  saved: Presets,
): Presets {
  const typedIn = PRESET_NAMES.flatMap((name) => {
    const field = table.find(({ id }) => id === `presets.${name}`);
    const value = field === undefined ? undefined : form?.[field.id];
    return field === undefined ||
      form === undefined ||
      value === undefined ||
      brokenLimits(field, value, form) !== undefined
      ? []
      : [[name, typed(textOf(value))] as const];
  });
  return { ...saved, ...Object.fromEntries(typedIn) };
}

export const TIME_ZONE = "settings.timezone";

/** The issue in words; undefined for a code without a text. */
function issueText(code: string, limits: NumberLimits | undefined, t: Translate) {
  if (limits !== undefined && NUMBER_CODES.includes(code)) return limitsText(limits, t);
  const key = `issue.${code}`;
  return isTextKey(key) ? t(key) : undefined;
}

/**
 * Places a refusal of a settings form: each issue in words beside the field one of whose paths
 * begins the issue's, an entry of a list included, and any other issue under the form. That no time
 * zone is known names no path, but belongs beside the time zone.
 */
export function placeSettingsRefusal(
  table: readonly SettingField[],
  error: ApiError,
  t: Translate,
): PlacedRefusal<string> {
  if (error.code === "timezone_missing" && table.some(({ id }) => id === TIME_ZONE)) {
    return { fields: new Map([[TIME_ZONE, [t("panel.settings.timezone_missing")]]]), general: [] };
  }
  const places = table.flatMap(({ id, paths, limits }) =>
    paths.map((path, n) => ({ id, path: path.join("."), limits: limits[n] })),
  );
  const placeOf = (issue: string) =>
    places.find(
      ({ path }) => issue.startsWith(path) && ["", ".", "["].includes(issue.charAt(path.length)),
    );
  const { fields, general } = placeIssues<string>(
    error,
    t,
    (path) => {
      const place = placeOf(path);
      return place === undefined ? { label: path } : { field: place.id };
    },
    (path, code) => {
      const place = placeOf(path);
      return place === undefined ? undefined : issueText(code, place.limits, t);
    },
  );
  // Two entries of a list may be refused with the same words.
  const once = [...fields].map(([id, lines]) => [id, [...new Set(lines)]] as const);
  return { fields: new Map(once), general };
}

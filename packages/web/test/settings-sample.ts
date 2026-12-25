import type { RawPresets, RawSettings } from "@heatmaster/core";
import type { RawDocument } from "../src/panel/config-form.ts";

/** A document's type with no key optional, at every depth, in the items of a list too. */
type EveryKey<T> = T extends readonly (infer Item)[]
  ? readonly EveryKey<Item>[]
  : T extends object
    ? { readonly [K in keyof T]-?: EveryKey<T[K]> }
    : T;

type SettingsParts = Readonly<{ settings: RawSettings; presets: RawPresets }>;

/**
 * Every key of the settings and the presets, none with the core's default. A key that the core adds
 * is a type error here until the sample has it, and then a failing test until a form has it.
 */
export const SETTINGS_SAMPLE: EveryKey<SettingsParts> = {
  settings: {
    external_write_interval_min: 7,
    sensor_stale_min: 90,
    hold_writes: false,
    timezone: "Europe/Amsterdam",
    language: "ru",
    override_end: "timer",
    override_duration_min: 180,
    override_max_h: 12,
    window: {
      enabled: false,
      action: "off",
      target: 6.5,
      open_debounce_s: 45,
      close_debounce_s: 90,
      contact_unavailable_min: 40,
      temperature: {
        enabled: false,
        drop_c: 0.6,
        within_min: 25,
        end: "stopped_falling",
        fixed_min: 35,
        still_min: 15,
        rejoin_min: 50,
      },
      limit_min: 60,
      after_limit: "stay",
      notify: false,
      manual_change: "ignore",
      valve_detection: "leave",
    },
    seasons: {
      starts: [
        { from: "11-01", season: "winter" },
        { from: "05-15", season: "summer" },
      ],
      outdoor: {
        source: "ha:weather.home",
        threshold_c: 10.1,
        hysteresis_c: 2.2,
        window_h: 12,
        method: "min",
        fallback: "keep",
      },
    },
    season_off: { action: "off", target: "eco", manual_change: "ignore" },
    house_modes: {
      presence: {
        trackers: ["ha:person.one", "ha:person.two"],
        home_zones: ["ha:zone.home", "ha:zone.garden"],
        near_zones: ["ha:zone.near"],
        keep_home: ["ha:input_boolean.guests"],
        unreporting: "home",
      },
      away: {
        delay_min: 20,
        quiet_hours: { from: "22:30", to: "06:15" },
        target: 16.5,
        notify: true,
        end_delay_min: 5,
      },
      vacation: {
        after_away_h: 48,
        target: "eco",
        end: "either",
        calendar: "ha:calendar.family",
        calendar_match: "Trip",
      },
      forced_until: "cleared",
    },
    house_mode_change: "ignore",
    child_lock: "when_away",
    heat_demand: { threshold_c: 0.5, running_debounce_min: 4 },
    frost_floor_c: 6,
    heat_network: "boiler",
    heat_output: {
      min_rooms: 2,
      on_delay_s: 60,
      min_on_min: 10,
      min_off_min: 10,
      max_on_min: 120,
      stale_after_min: 60,
    },
    notifications: { enabled: false, delay_min: 10, push: ["notify.phone_one"] },
  },
  presets: { comfort: 21, eco: 18, frost: 8, boost: 24 },
};

/** The document with one value set, or left out for undefined; `path` is written with dots. */
export function withValue(raw: RawDocument, path: string, value: unknown): RawDocument {
  const [key = "", ...rest] = path.split(".");
  const inner =
    rest.length === 0 ? value : withValue((raw[key] ?? {}) as RawDocument, rest.join("."), value);
  const kept = Object.entries(raw).filter(([name]) => name !== key);
  return Object.fromEntries(inner === undefined ? kept : [...kept, [key, inner]]);
}

import type { ApiError } from "@heatmaster/core";
import { describe, expect, it, vi } from "vitest";
import { apiError, configView, fail, fakeClient, ok } from "../../test/builders.ts";
import { SETTINGS_SAMPLE, withValue } from "../../test/settings-sample.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import { followedNews, saveEdit } from "./config-form.ts";
import type { RawDocument } from "./config-form.ts";
import { rebase } from "./draft-outcome.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import {
  NO_LIMIT,
  followedPresets,
  placeSettingsRefusal,
  settingsFields,
} from "./settings-form.ts";
import type { SettingValue, SettingsForm } from "./settings-form.ts";

const t = translator("en");

const TABLE = [...MODES_FIELDS, ...HOUSE_FIELDS];
const FIELDS = settingsFields(TABLE, followedPresets);

const TRACKERS = "settings.house_modes.presence.trackers";
const STARTS = "settings.seasons.starts";
const THRESHOLDS = "settings.seasons.outdoor.thresholds";
const QUIET = "settings.house_modes.away.quiet_hours";
const AWAY_TARGET = "settings.house_modes.away.target";

const edited = (config: RawDocument, changes: Readonly<Record<string, SettingValue>>) => {
  const from = FIELDS.read(config);
  return FIELDS.edit("", from, { ...from, ...changes });
};

const saved = (config: RawDocument, changes: Readonly<Record<string, SettingValue>>): RawDocument =>
  edited(config, changes).change(config);

/** This person's changes on a config that someone else changed to `theirs` meanwhile. */
const merged = (
  config: RawDocument,
  changes: Readonly<Record<string, SettingValue>>,
  theirs: RawDocument,
) => {
  const base = FIELDS.read(config);
  const draft: SettingsForm = { ...base, ...changes };
  return rebase(FIELDS, { base, draft, theirs: FIELDS.read(theirs), revision: 4, sent: [] });
};

const refusal = (...issues: readonly Readonly<Record<string, string>>[]): ApiError =>
  apiError("config_invalid", { issues });

describe("settings-form", () => {
  describe("read", () => {
    describe("With a document that holds every key", () => {
      it("gives each field its value", () => {
        expect(FIELDS.read(SETTINGS_SAMPLE)).toEqual({
          [STARTS]: SETTINGS_SAMPLE.settings.seasons.starts,
          "settings.seasons.outdoor.source": "ha:weather.home",
          [THRESHOLDS]: { below: "10.1", above: "12.3" },
          "settings.seasons.outdoor.window_h": "12",
          "settings.seasons.outdoor.method": "min",
          "settings.seasons.outdoor.fallback": "keep",
          "settings.season_off.action": "off",
          "settings.season_off.target": "eco",
          "settings.season_off.manual_change": "ignore",
          [TRACKERS]: ["ha:person.one", "ha:person.two"],
          "settings.house_modes.presence.home_zones": ["ha:zone.home", "ha:zone.garden"],
          "settings.house_modes.presence.near_zones": ["ha:zone.near"],
          "settings.house_modes.presence.keep_home": ["ha:input_boolean.guests"],
          "settings.house_modes.presence.unreporting": "home",
          "settings.house_modes.away.delay_min": "20",
          [QUIET]: { on: "on", from: "22:30", to: "06:15" },
          [AWAY_TARGET]: "16.5",
          "settings.house_modes.away.notify": true,
          "settings.house_modes.away.end_delay_min": "5",
          "settings.house_modes.vacation.after_away_h": "48",
          "settings.house_modes.vacation.target": "eco",
          "settings.house_modes.vacation.end": "either",
          "settings.house_modes.vacation.calendar": "ha:calendar.family",
          "settings.house_modes.vacation.calendar_match": "Trip",
          "settings.house_modes.forced_until": "cleared",
          "presets.comfort": "21",
          "presets.eco": "18",
          "presets.frost": "8",
          "presets.boost": "24",
          "settings.override_end": "timer",
          "settings.override_duration_min": "180",
          "settings.override_max_h": "12",
          "settings.house_mode_change": "ignore",
          "settings.window.enabled": false,
          "settings.window.action": "off",
          "settings.window.target": "6.5",
          "settings.window.open_debounce_s": "45",
          "settings.window.close_debounce_s": "90",
          "settings.window.contact_unavailable_min": "40",
          "settings.window.temperature.enabled": false,
          "settings.window.temperature.drop_c": "0.6",
          "settings.window.temperature.within_min": "25",
          "settings.window.temperature.end": "stopped_falling",
          "settings.window.temperature.fixed_min": "35",
          "settings.window.temperature.still_min": "15",
          "settings.window.temperature.rejoin_min": "50",
          "settings.window.limit_min": "60",
          "settings.window.after_limit": "stay",
          "settings.window.notify": false,
          "settings.window.manual_change": "ignore",
          "settings.window.valve_detection": "leave",
          "settings.notifications.enabled": false,
          "settings.notifications.delay_min": "10",
          "settings.notifications.push": ["notify.phone_one"],
          "settings.child_lock": "when_away",
          "settings.frost_floor_c": "6",
          "settings.language": "ru",
          "settings.timezone": "Europe/Amsterdam",
          "settings.external_write_interval_min": "7",
          "settings.sensor_stale_min": "90",
          "settings.heat_demand.threshold_c": "0.5",
          "settings.heat_demand.running_debounce_min": "4",
        });
      });
    });
    describe("With an empty document", () => {
      it("gives each field the core's default", () => {
        // Copied from the `DEFAULT_*` values of core/src/model.ts, which the page may not import.
        expect(FIELDS.read({})).toEqual({
          [STARTS]: [
            { from: "12-01", season: "winter" },
            { from: "03-01", season: "autumn_spring" },
            { from: "06-01", season: "summer" },
            { from: "09-01", season: "autumn_spring" },
          ],
          "settings.seasons.outdoor.source": "",
          [THRESHOLDS]: { below: "10", above: "12" },
          "settings.seasons.outdoor.window_h": "24",
          "settings.seasons.outdoor.method": "average",
          "settings.seasons.outdoor.fallback": "on",
          "settings.season_off.action": "frost_heat",
          "settings.season_off.target": "frost",
          "settings.season_off.manual_change": "resume_heating",
          [TRACKERS]: [],
          "settings.house_modes.presence.home_zones": ["ha:zone.home"],
          "settings.house_modes.presence.near_zones": [],
          "settings.house_modes.presence.keep_home": [],
          "settings.house_modes.presence.unreporting": "ignore",
          "settings.house_modes.away.delay_min": "30",
          [QUIET]: { on: "off", from: "23:00", to: "06:00" },
          [AWAY_TARGET]: "eco",
          "settings.house_modes.away.notify": false,
          "settings.house_modes.away.end_delay_min": "0",
          "settings.house_modes.vacation.after_away_h": "24",
          "settings.house_modes.vacation.target": "frost",
          "settings.house_modes.vacation.end": "either",
          "settings.house_modes.vacation.calendar": "",
          "settings.house_modes.vacation.calendar_match": "Vacation",
          "settings.house_modes.forced_until": "change",
          "presets.comfort": "20",
          "presets.eco": "17",
          "presets.frost": "7",
          "presets.boost": "23",
          "settings.override_end": "next_change",
          "settings.override_duration_min": "120",
          "settings.override_max_h": NO_LIMIT,
          "settings.house_mode_change": "resume_heating",
          "settings.window.enabled": true,
          "settings.window.action": "frost_heat",
          "settings.window.target": "frost",
          "settings.window.open_debounce_s": "30",
          "settings.window.close_debounce_s": "60",
          "settings.window.contact_unavailable_min": "30",
          "settings.window.temperature.enabled": true,
          "settings.window.temperature.drop_c": "0.4",
          "settings.window.temperature.within_min": "20",
          "settings.window.temperature.end": "fixed",
          "settings.window.temperature.fixed_min": "30",
          "settings.window.temperature.still_min": "20",
          "settings.window.temperature.rejoin_min": "60",
          "settings.window.limit_min": "120",
          "settings.window.after_limit": "heat",
          "settings.window.notify": true,
          "settings.window.manual_change": "resume_heating",
          "settings.window.valve_detection": "off_when_watched",
          "settings.notifications.enabled": true,
          "settings.notifications.delay_min": "5",
          "settings.notifications.push": [],
          "settings.child_lock": "off",
          "settings.frost_floor_c": "5",
          "settings.language": "en",
          "settings.timezone": "",
          "settings.external_write_interval_min": "5",
          "settings.sensor_stale_min": "120",
          "settings.heat_demand.threshold_c": "0.3",
          "settings.heat_demand.running_debounce_min": "2",
        });
      });
    });
    describe("With the words that mean no limit", () => {
      it("gives no limit", () => {
        const config = {
          settings: {
            window: { limit_min: "none" },
            house_modes: { vacation: { after_away_h: "off" } },
          },
        };
        const form = FIELDS.read(config);
        expect(form["settings.window.limit_min"]).toBe(NO_LIMIT);
        expect(form["settings.house_modes.vacation.after_away_h"]).toBe(NO_LIMIT);
      });
    });
  });

  describe("edit", () => {
    describe("With nothing changed", () => {
      it("names no path, with every key or none in the document", () => {
        expect(edited({}, {}).paths).toEqual([]);
        expect(edited(SETTINGS_SAMPLE, {}).paths).toEqual([]);
      });
    });
    describe("With one field of one path changed", () => {
      it("names only its path, and the rest of the document stays as it is", () => {
        const change = { "settings.house_modes.away.delay_min": "25" };
        expect(edited(SETTINGS_SAMPLE, change).paths).toEqual([
          ["settings", "house_modes", "away", "delay_min"],
        ]);
        expect(saved(SETTINGS_SAMPLE, change)).toEqual(
          withValue(SETTINGS_SAMPLE, "settings.house_modes.away.delay_min", 25),
        );
      });
      it("writes no default of its neighbours", () => {
        const config = { rooms: { living: {} } };
        expect(saved(config, { "settings.house_modes.away.delay_min": "25" })).toEqual({
          rooms: { living: {} },
          settings: { house_modes: { away: { delay_min: 25 } } },
        });
      });
    });
    describe("With a preset chosen as a target", () => {
      const edit = edited(SETTINGS_SAMPLE, { [AWAY_TARGET]: "eco" });
      it("names that preset's value as followed", () => {
        const [path, followed, ...more] = edit.paths;
        expect(path).toEqual(["settings", "house_modes", "away", "target"]);
        expect(more).toEqual([]);
        expect(followed).toHaveProperty("value");
        const after = withValue(SETTINGS_SAMPLE, "presets.eco", 17);
        expect(followedNews(edit, SETTINGS_SAMPLE, after).map((news) => news(t))).toEqual([
          t("panel.followed.house", { what: t("panel.preset.eco") }),
        ]);
        const comfort = withValue(SETTINGS_SAMPLE, "presets.comfort", 23);
        expect(followedNews(edit, SETTINGS_SAMPLE, comfort)).toEqual([]);
      });
      it("counts a preset that the document does not set as the core's default", () => {
        const none = withValue(SETTINGS_SAMPLE, "presets", undefined);
        expect(followedNews(edit, none, withValue(none, "presets.eco", 17))).toEqual([]);
        expect(followedNews(edit, none, withValue(none, "presets.eco", 16))).toHaveLength(1);
      });
    });
    describe("With degrees chosen as a target", () => {
      it("writes the number and follows nothing", () => {
        const change = { "settings.season_off.target": "8,5" };
        expect(edited(SETTINGS_SAMPLE, change).paths).toEqual([
          ["settings", "season_off", "target"],
        ]);
        expect(saved(SETTINGS_SAMPLE, change)).toEqual(
          withValue(SETTINGS_SAMPLE, "settings.season_off.target", 8.5),
        );
      });
    });
    describe('With quiet hours turned off, "no limit" or no calendar', () => {
      it.each([
        [QUIET, { on: "off", from: "22:30", to: "06:15" }, QUIET, undefined],
        ["settings.override_max_h", NO_LIMIT, "settings.override_max_h", undefined],
        ["settings.window.limit_min", NO_LIMIT, "settings.window.limit_min", "none"],
        [
          "settings.house_modes.vacation.after_away_h",
          NO_LIMIT,
          "settings.house_modes.vacation.after_away_h",
          "off",
        ],
        [
          "settings.house_modes.vacation.calendar",
          "",
          "settings.house_modes.vacation.calendar",
          undefined,
        ],
        ["settings.seasons.outdoor.source", "", "settings.seasons.outdoor.source", undefined],
        ["settings.timezone", "", "settings.timezone", undefined],
      ])(
        "leaves the key out, or writes the word that means none (%s)",
        (id, value, path, written) => {
          expect(saved(SETTINGS_SAMPLE, { [id]: value })).toEqual(
            withValue(SETTINGS_SAMPLE, path, written),
          );
        },
      );
    });
    describe('With "7,5"', () => {
      it("writes 7.5", () => {
        expect(saved(SETTINGS_SAMPLE, { "presets.frost": "7,5" })).toEqual(
          withValue(SETTINGS_SAMPLE, "presets.frost", 7.5),
        );
      });
    });
    describe("With text that is no number", () => {
      it.each([
        ["presets.frost", "warm"],
        ["settings.override_duration_min", ""],
        ["settings.override_max_h", ""],
        [AWAY_TARGET, "warm"],
      ])("writes the text, so that the server refuses it by name (%s)", (path, value) => {
        expect(saved(SETTINGS_SAMPLE, { [path]: value })).toEqual(
          withValue(SETTINGS_SAMPLE, path, value),
        );
      });
    });
  });

  describe("FormFields (lists)", () => {
    const theirs = (list: readonly string[]) => withValue(SETTINGS_SAMPLE, TRACKERS, list);
    describe("With two admins who each add another tracker", () => {
      it("merges both without a question", () => {
        const { draft, conflict, outcome } = merged(
          SETTINGS_SAMPLE,
          { [TRACKERS]: ["ha:person.one", "ha:person.two", "ha:person.mine"] },
          theirs(["ha:person.one", "ha:person.two", "ha:person.theirs"]),
        );
        expect(conflict).toEqual([]);
        expect(draft[TRACKERS]).toEqual([
          "ha:person.one",
          "ha:person.two",
          "ha:person.mine",
          "ha:person.theirs",
        ]);
        expect(outcome).toEqual({ kind: "checked", last: undefined, added: true });
      });
    });
    describe("With one who removes a tracker and one who adds another", () => {
      it("merges both", () => {
        const changed = ["ha:person.one"];
        const added = ["ha:person.one", "ha:person.two", "ha:person.new"];
        const result = ["ha:person.one", "ha:person.new"];
        const mine = merged(SETTINGS_SAMPLE, { [TRACKERS]: changed }, theirs(added));
        expect(mine.conflict).toEqual([]);
        expect(mine.draft[TRACKERS]).toEqual(result);
        const other = merged(SETTINGS_SAMPLE, { [TRACKERS]: added }, theirs(changed));
        expect(other.conflict).toEqual([]);
        expect(other.draft[TRACKERS]).toEqual(result);
      });
    });
    describe("With the same entries in another order", () => {
      it("has nothing to save", () => {
        const base = FIELDS.read(SETTINGS_SAMPLE);
        const turned = { ...base, [TRACKERS]: ["ha:person.two", "ha:person.one"] };
        expect(FIELDS.changed(base, turned)).toEqual([]);
      });
    });
    describe("With the season dates in another order", () => {
      const starts = SETTINGS_SAMPLE.settings.seasons.starts;
      it("counts them as changed", () => {
        const turned = starts.toReversed();
        const base = FIELDS.read(SETTINGS_SAMPLE);
        expect(FIELDS.changed(base, { ...base, [STARTS]: turned })).toEqual([STARTS]);
      });
      it("writes a changed list in the order it has", () => {
        const mine = [{ from: "11-10", season: "winter" as const }, ...starts.slice(1)];
        expect(saved(SETTINGS_SAMPLE, { [STARTS]: mine })).toEqual(
          withValue(SETTINGS_SAMPLE, STARTS, mine),
        );
      });
    });
    describe("With the season dates changed by both", () => {
      it("asks about them as a whole", () => {
        const starts = SETTINGS_SAMPLE.settings.seasons.starts;
        const mine = starts.map((start, n) => (n === 0 ? { ...start, from: "11-10" } : start));
        const other = starts.map((start, n) => (n === 1 ? { ...start, from: "05-20" } : start));
        const config = withValue(SETTINGS_SAMPLE, STARTS, other);
        const { draft, conflict } = merged(SETTINGS_SAMPLE, { [STARTS]: mine }, config);
        expect(draft[STARTS]).toEqual(mine);
        expect(conflict).toEqual([{ field: STARTS, parts: [], theirs: FIELDS.read(config) }]);
        expect(FIELDS.take(draft, FIELDS.read(config), STARTS)[STARTS]).toEqual(other);
      });
    });
  });

  describe("thresholds", () => {
    const config = {
      settings: { seasons: { outdoor: { threshold_c: 10, hysteresis_c: 2, window_h: 24 } } },
    };
    const outdoor = (below: number, difference: number): RawDocument => ({
      settings: {
        seasons: { outdoor: { threshold_c: below, hysteresis_c: difference, window_h: 24 } },
      },
    });
    describe('With "Turn off again above" changed from 12 to 13, and 10 below', () => {
      it("writes a difference of 3", () => {
        expect(saved(config, { [THRESHOLDS]: { below: "10", above: "13" } })).toEqual(
          outdoor(10, 3),
        );
      });
    });
    describe('With "Allow heating below" changed', () => {
      it('keeps "Turn off again above" where it is, so it writes both keys', () => {
        const after = saved(config, { [THRESHOLDS]: { below: "9", above: "12" } });
        expect(after).toEqual(outdoor(9, 3));
        expect(FIELDS.read(after)[THRESHOLDS]).toEqual({ below: "9", above: "12" });
      });
    });
    describe("With one of the two changed by another admin meanwhile", () => {
      it("asks, as the two are one field", async () => {
        const mine = { [THRESHOLDS]: { below: "10", above: "13" } };
        const theirs = outdoor(9, 2);
        const { conflict } = merged(config, mine, theirs);
        expect(conflict.map(({ field, parts }) => ({ field, parts }))).toEqual([
          { field: THRESHOLDS, parts: [] },
        ]);
        const client = fakeClient({
          apply: vi.fn(() => Promise.resolve(fail("revision_conflict"))),
          config: vi.fn(() => Promise.resolve(ok(configView({ revision: 4, config: theirs })))),
        });
        const outcome = await saveEdit(client, { revision: 3, config }, edited(config, mine));
        expect(outcome.kind).toBe("changed_elsewhere");
        expect(client.apply).toHaveBeenCalledTimes(1);
      });
    });
    describe("With steps of 0.1", () => {
      it("writes the difference without a binary fraction", () => {
        const after = saved(config, { [THRESHOLDS]: { below: "10,1", above: "13" } });
        expect(after).toEqual(outdoor(10.1, 2.9));
        expect(FIELDS.read(outdoor(10.1, 2.2))[THRESHOLDS]).toEqual({
          below: "10.1",
          above: "12.3",
        });
      });
      it("does not round a finer number, which the server refuses", () => {
        expect(saved(config, { [THRESHOLDS]: { below: "10", above: "12.25" } })).toEqual(
          outdoor(10, 2.25),
        );
      });
    });
    describe("With a text that is no number", () => {
      it("writes it to the key it was typed for", () => {
        const written = (below: string, above: string) =>
          saved(config, { [THRESHOLDS]: { below, above } });
        expect(written("10", "warm")).toEqual(
          withValue(config, "settings.seasons.outdoor.hysteresis_c", "warm"),
        );
        // Without the first number there is no difference to write.
        expect(written("cold", "12")).toEqual({
          settings: { seasons: { outdoor: { threshold_c: "cold", window_h: 24 } } },
        });
      });
    });
  });

  describe("placeSettingsRefusal", () => {
    describe("With an issue at settings.house_modes.presence.trackers[1]", () => {
      it("shows its text beside the trackers", () => {
        const issue = {
          path: `${TRACKERS}[1]`,
          code: "tracker_ref_invalid",
          message: "a tracker is …",
        };
        const placed = placeSettingsRefusal(TABLE, refusal(issue), t);
        expect([...placed.fields]).toEqual([[TRACKERS, [t("issue.tracker_ref_invalid")]]]);
        expect(placed.general).toEqual([]);
      });
    });
    describe("With no time zone from anywhere", () => {
      it("shows it beside the time zone", () => {
        const placed = placeSettingsRefusal(HOUSE_FIELDS, apiError("timezone_missing"), t);
        expect([...placed.fields]).toEqual([
          ["settings.timezone", [t("panel.settings.timezone_missing")]],
        ]);
        expect(placed.general).toEqual([]);
      });
      it("shows it under a form that has no time zone", () => {
        const placed = placeSettingsRefusal(MODES_FIELDS, apiError("timezone_missing"), t);
        expect(placed.fields.size).toBe(0);
        expect(placed.general).toEqual([t("error.timezone_missing")]);
      });
    });
    describe("With an issue of another part of the document", () => {
      it("shows it under the form", () => {
        const issue = {
          path: "settings.heat_network",
          code: "type_invalid",
          message: "expected a text",
        };
        const placed = placeSettingsRefusal(TABLE, refusal(issue), t);
        expect(placed.fields.size).toBe(0);
        expect(placed.general).toEqual([
          t("error.config_invalid"),
          "settings.heat_network: type_invalid — expected a text",
        ]);
      });
    });
    describe("With an issue whose path only begins like a field's", () => {
      it("shows it under the form", () => {
        const issue = {
          path: "settings.override_end_x",
          code: "key_unknown",
          message: "unknown key",
        };
        expect(placeSettingsRefusal(TABLE, refusal(issue), t).fields.size).toBe(0);
      });
    });
    describe("With an issue inside a field's value", () => {
      it("shows it beside the field", () => {
        const placed = placeSettingsRefusal(
          TABLE,
          refusal(
            { path: `${QUIET}.from`, code: "quiet_hours_invalid", message: "" },
            { path: `${STARTS}[2].from`, code: "season_date_duplicate", message: "" },
          ),
          t,
        );
        expect([...placed.fields.keys()]).toEqual([QUIET, STARTS]);
      });
    });
    describe("With a code that has no text", () => {
      it("shows the code and the message, as other forms do", () => {
        const issue = { path: TRACKERS, code: "brand_new", message: "something new" };
        expect(placeSettingsRefusal(TABLE, refusal(issue), t).fields.get(TRACKERS)).toEqual([
          "brand_new — something new",
        ]);
      });
    });
    describe("With the same issue at two entries of a list", () => {
      it("says it once", () => {
        const at = (n: number) => ({
          path: `${TRACKERS}[${String(n)}]`,
          code: "tracker_ref_invalid",
        });
        expect(placeSettingsRefusal(TABLE, refusal(at(0), at(1)), t).fields.get(TRACKERS)).toEqual([
          t("issue.tracker_ref_invalid"),
        ]);
      });
    });
    describe("With a number out of range, or a text in its place", () => {
      it.each(["setting_out_of_range", "type_invalid"])("names the range (%s)", (code) => {
        const path = "settings.window.temperature.drop_c";
        const lines = (language: "en" | "ru") =>
          placeSettingsRefusal(TABLE, refusal({ path, code }), translator(language)).fields.get(
            path,
          );
        expect(lines("en")).toEqual(["Type a number from 0.1 to 3 in steps of 0.1."]);
        expect(lines("ru")).toEqual(["Введите число от 0,1 до 3 с шагом 0,1."]);
      });
    });
    describe("With a whole number expected", () => {
      it("says so", () => {
        const path = "settings.house_modes.away.delay_min";
        const placed = placeSettingsRefusal(TABLE, refusal({ path, code: "type_invalid" }), t);
        expect(placed.fields.get(path)).toEqual(["Type a whole number from 0 to 240."]);
      });
    });
    describe("With a target that is neither a preset nor degrees", () => {
      it.each(["temperature_invalid", "window_value_unsupported"])(
        "asks for a temperature (%s)",
        (code) => {
          const placed = placeSettingsRefusal(TABLE, refusal({ path: AWAY_TARGET, code }), t);
          expect(placed.fields.get(AWAY_TARGET)).toEqual([
            "Type a temperature from 4 to 35 in steps of 0.5.",
          ]);
        },
      );
    });
    describe("With one of the two thresholds refused", () => {
      it("names the one that is meant, as the page does", () => {
        const first = placeSettingsRefusal(
          TABLE,
          refusal({ path: "settings.seasons.outdoor.threshold_c", code: "type_invalid" }),
          t,
        );
        expect(first.fields.get(THRESHOLDS)).toEqual([
          "“Allow heating below” must be a number from -10 to 25 in steps of 0.1.",
        ]);
        const path = "settings.seasons.outdoor.hysteresis_c";
        const placed = placeSettingsRefusal(
          TABLE,
          refusal({ path, code: "setting_out_of_range" }),
          t,
        );
        expect(placed.fields.get(THRESHOLDS)).toEqual([
          "“Turn off again above” must be 0.5 to 10 degrees higher than “Allow heating below”, in steps of 0.1.",
        ]);
      });
    });
    describe("The codes these fields can raise", () => {
      it("have a text in both languages", () => {
        const codes = [
          "calendar_ref_invalid",
          "child_lock_unsupported",
          "keep_home_ref_invalid",
          "language_unsupported",
          "name_invalid",
          "notify_service_duplicate",
          "outdoor_source_invalid",
          "override_end_unsupported",
          "presence_ref_duplicate",
          "presence_refs_too_many",
          "quiet_hours_invalid",
          "season_date_duplicate",
          "season_date_invalid",
          "season_starts_empty",
          "season_starts_too_many",
          "season_unknown",
          "setting_out_of_range",
          "temperature_invalid",
          "timezone_invalid",
          "tracker_ref_invalid",
          "type_invalid",
          "window_value_unsupported",
          "zone_in_both",
          "zone_ref_invalid",
        ];
        for (const language of ["en", "ru"] as const) {
          for (const code of codes) {
            const key = `issue.${code}`;
            expect(Object.hasOwn(DICTIONARIES[language], key), `${language} ${key}`).toBe(true);
          }
        }
      });
    });
  });
});

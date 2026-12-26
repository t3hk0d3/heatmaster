import { describe, expect, it } from "vitest";
import { SETTINGS_SAMPLE } from "../../test/settings-sample.ts";
import { translator } from "../i18n.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { partsOf, takePart } from "./setting-typing.ts";
import type { Part } from "./setting-typing.ts";
import { followedPresets, settingsFields } from "./settings-form.ts";
import type { SettingField, SettingValue } from "./settings-form.ts";

const FIELDS = [...MODES_FIELDS, ...HOUSE_FIELDS];
const FORM = settingsFields(FIELDS, followedPresets).read(SETTINGS_SAMPLE);
const field = (id: string): SettingField => {
  const found = FIELDS.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no field ${id}`);
  return found;
};

const DELAY = "settings.house_modes.away.delay_min";
const MATCH = "settings.house_modes.vacation.calendar_match";
const TARGET = "settings.house_modes.away.target";
const LIMIT = "settings.house_modes.vacation.after_away_h";
const THRESHOLDS = "settings.seasons.outdoor.thresholds";
const QUIET = "settings.house_modes.away.quiet_hours";
const DROP = "settings.window.temperature.drop_c";

/** The value, or the reason in words. */
function take(id: string, part: Part, text: string, other?: string): SettingValue {
  const result = takePart(field(id), FORM, part, text, other);
  return "value" in result ? result.value : result.refused(translator("en"));
}

describe("setting-typing", () => {
  describe("partsOf", () => {
    it.each<readonly [string, SettingValue | undefined, readonly Part[]]>([
      [DELAY, "20", ["value"]],
      [MATCH, "Trip", ["value"]],
      [TARGET, "16.5", ["value"]],
      [TARGET, "eco", []],
      [LIMIT, "48", ["value"]],
      [LIMIT, "none", []],
      [THRESHOLDS, { below: "10", above: "12" }, ["below", "above"]],
      [QUIET, { on: "on", from: "22:00", to: "06:00" }, ["from", "to"]],
      [QUIET, { on: "off", from: "22:00", to: "06:00" }, []],
      ["settings.house_modes.away.notify", true, []],
      [DELAY, undefined, []],
    ])("%s with %j has the texts on screen", (id, value, parts) => {
      expect(partsOf(field(id), value)).toEqual(parts);
    });
  });

  describe("takePart", () => {
    describe("With a number", () => {
      it.each([
        [DELAY, "045", "45"],
        [DELAY, " 0 ", "0"],
        [DROP, "0,4", "0.4"],
        [TARGET, "16.50", "16.5"],
        [LIMIT, "336", "336"],
      ])("%s takes “%s” as %s", (id, text, value) => {
        expect(take(id, "value", text)).toBe(value);
      });
      it.each([
        [DELAY, "", "Type a whole number from 0 to 240."],
        [DELAY, "241", "Type a whole number from 0 to 240."],
        [DROP, "0.65", "Type a number from 0.1 to 3 in steps of 0.1."],
        [DELAY, "20.0000001", "Type a whole number from 0 to 240."],
        [TARGET, "16.5000001", "Type a temperature from 4 to 35 in steps of 0.5."],
        [DROP, "0.40000001", "Type a number from 0.1 to 3 in steps of 0.1."],
      ])("%s refuses “%s”", (id, text, reason) => {
        expect(take(id, "value", text)).toBe(reason);
      });
    });

    describe("With a title", () => {
      it("takes 1 to 64 characters, without the spaces around them", () => {
        expect(take(MATCH, "value", " Ski trip ")).toBe("Ski trip");
        expect(take(MATCH, "value", "🏖".repeat(64))).toBe("🏖".repeat(64));
      });
      it.each([" ", "x".repeat(65), "a\u0007b"])("refuses %j", (text) => {
        expect(take(MATCH, "value", text)).toBe(
          "Type 1 to 64 characters, without control characters.",
        );
      });
    });

    describe("With one of a pair", () => {
      it("takes it beside the value that the form has for the other", () => {
        expect(take(THRESHOLDS, "below", "9,5")).toEqual({ below: "9.5", above: "12.3" });
        expect(take(QUIET, "to", "700")).toEqual({ on: "on", from: "22:30", to: "07:00" });
      });
      it("takes both when the text typed in the other makes it valid", () => {
        expect(take(THRESHOLDS, "below", "20", "22")).toEqual({ below: "20", above: "22" });
      });
      it("takes it alone when the text typed in the other cannot be", () => {
        expect(take(THRESHOLDS, "below", "9", "warm")).toEqual({ below: "9", above: "12.3" });
        expect(take(QUIET, "from", "23", "late")).toEqual({ on: "on", from: "23:00", to: "06:15" });
      });
      it("refuses it when neither fits", () => {
        expect(take(THRESHOLDS, "below", "26")).toContain("“Allow heating below” must be");
        expect(take(QUIET, "from", "06:15")).toBe(
          "Type two different times, such as 23:00 and 06:00.",
        );
        expect(take(QUIET, "from", "late")).toBe("Type a time such as 06:30.");
      });
    });
  });
});

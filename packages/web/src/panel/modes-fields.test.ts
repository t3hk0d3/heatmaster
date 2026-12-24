import { describe, expect, it } from "vitest";
import { SETTINGS_SAMPLE, withValue } from "../../test/settings-sample.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { followedPresets, settingsFields } from "./settings-form.ts";

const FIELDS = settingsFields(MODES_FIELDS, followedPresets);
const QUIET = "settings.house_modes.away.quiet_hours";

const MATCH = "settings.house_modes.vacation.calendar_match";

describe("modes-fields", () => {
  describe("calendar_match", () => {
    const from = FIELDS.read(SETTINGS_SAMPLE);
    const saved = (typed: string) =>
      FIELDS.edit("", from, { ...from, [MATCH]: typed }).change(SETTINGS_SAMPLE);
    it("is a typed text", () => {
      expect(MODES_FIELDS.find(({ id }) => id === MATCH)?.kind).toBe("text");
    });
    describe("With spaces around the text", () => {
      it("writes it without them", () => {
        expect(saved(" Ski trip ")).toEqual(withValue(SETTINGS_SAMPLE, MATCH, "Ski trip"));
      });
      it("has nothing to save when the rest is the same", () => {
        expect(FIELDS.changed(from, { ...from, [MATCH]: "Trip " })).toEqual([]);
      });
    });
    describe("With only spaces", () => {
      it("writes an empty text, which the server refuses", () => {
        expect(saved("  ")).toEqual(withValue(SETTINGS_SAMPLE, MATCH, ""));
      });
    });
  });

  describe("quiet hours", () => {
    describe("With none in the document, turned on", () => {
      it("writes the times that the form offers", () => {
        const config = withValue(SETTINGS_SAMPLE, QUIET, undefined);
        const from = FIELDS.read(config);
        const to = { ...from, [QUIET]: { on: "on", from: "23:00", to: "06:00" } };
        expect(from[QUIET]).toEqual({ on: "off", from: "23:00", to: "06:00" });
        expect(FIELDS.edit("", from, to).change(config)).toEqual(
          withValue(config, QUIET, { from: "23:00", to: "06:00" }),
        );
      });
    });
    describe("With other times while they are off", () => {
      it("has nothing to save", () => {
        const from = FIELDS.read({});
        const to = { ...from, [QUIET]: { on: "off", from: "21:00", to: "06:00" } };
        expect(FIELDS.changed(from, to)).toEqual([]);
      });
    });
  });
});

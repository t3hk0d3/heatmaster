import type { SeasonView, StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { seasonView, stateView } from "../../test/builders.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import type { TextKey } from "../i18n.ts";
import { outdoorNow } from "./outdoor-notes.ts";

const { en, ru } = DICTIONARIES;
const NOW = Date.UTC(2026, 11, 17, 12);
const HOUR = 60 * 60 * 1000;
/** Two hours ago, 11:00 in the house's zone. */
const SINCE = NOW - 2 * HOUR;

const outdoor = (over: Partial<SeasonView["outdoor"]> = {}): SeasonView["outdoor"] => ({
  source: "ha:weather.home",
  samples: 0,
  method: "average",
  windowMs: 24 * HOUR,
  state: "available",
  ...over,
});
const READING = { celsius: 7.4, lowest: 3.1, samples: 96 };

/** `dated`: another season's date comes. */
const said = (season: Partial<SeasonView>, over: Partial<StateView> = {}, dated = true) =>
  outdoorNow(
    stateView({
      season: seasonView({
        since: SINCE,
        gate: "open",
        ...(dated ? { nextChange: { at: NOW + 24 * HOUR, season: "autumn_spring" } } : {}),
        ...season,
      }),
      ...over,
    }),
    { language: "en", nowMs: NOW },
    translator("en"),
  );
const has = (lines: readonly string[], ...keys: readonly TextKey[]) =>
  keys.map((key) => lines.includes(en[key]));

describe("outdoorNow", () => {
  describe("With no season known", () => {
    it("says that the rule is not known", () => {
      const now = outdoorNow(stateView(), { language: "en", nowMs: NOW }, translator("en"));
      expect(now).toEqual({ value: undefined, lines: [en["panel.outdoor.unknown"]] });
    });
  });

  describe("With Winter or Summer", () => {
    it("says that the season alone decides, since when, and still shows the value", () => {
      const winter = said({ season: "winter", reason: "winter", outdoor: outdoor(READING) });
      expect(winter.value).toBe("7.4 °C");
      expect(winter.lines).toContain(
        "It has been Winter since 11:00. Heating is therefore allowed. The outdoor temperature counts only in Autumn/Spring.",
      );
      const summer = said({
        season: "summer",
        reason: "summer",
        heatingAllowed: false,
        outdoor: outdoor(READING),
      });
      expect(summer.lines).toContain(
        "It has been Summer since 11:00. Heating is therefore off, except on schedules that heat in Summer. The outdoor temperature counts only in Autumn/Spring.",
      );
    });
    it("says of one set by hand since when it is so, as the season may be older", () => {
      const { lines } = said({ reason: "winter", forced: true });
      expect(lines[0]).toMatch(/^Winter has been set by hand since 11:00\. Heating is therefore /);
    });
    it("names no start for a season that no other date ends", () => {
      const { lines } = said({ reason: "winter" }, {}, false);
      expect(lines[0]).toMatch(/^By the dates it is Winter all year\. Heating is therefore /);
    });
    it("names no rule for missing data, as none is used", () => {
      const { lines } = said({ reason: "winter", outdoor: outdoor({ state: "missing" }) });
      expect(has(lines, "panel.outdoor.missing", "panel.outdoor.rule_keep")).toEqual([true, false]);
    });
  });

  describe("With Autumn/Spring set by hand", () => {
    it.each([
      ["cold", true, "panel.outdoor.cold_now"],
      ["warm", false, "panel.outdoor.warm_now"],
      ["no_data", true, "panel.outdoor.allowed_now"],
      ["no_data", false, "panel.outdoor.off_now"],
    ] as const)(
      "says what the rule does without a date, which can be that of the setting (%s, %s)",
      (reason, heatingAllowed, key) => {
        const season = { season: "autumn_spring", outdoor: outdoor(READING) } as const;
        const { lines } = said({ ...season, reason, heatingAllowed, forced: true });
        expect(has(lines, key)).toEqual([true]);
        expect(lines.join(" ")).not.toContain("11:00");
        const dated = said({ ...season, reason, heatingAllowed });
        expect(dated.lines.join(" ")).toContain("since 11:00");
      },
    );
  });

  describe("With the lowest value as the method", () => {
    it("names it once", () => {
      const { value, lines } = said({
        season: "autumn_spring",
        reason: "cold",
        outdoor: outdoor({ ...READING, celsius: 3.1, method: "min" }),
      });
      expect(value).toBe("3.1 °C");
      expect(lines[0]).toBe("This is the lowest outdoors over the last 24 h. Samples: 96.");
    });
  });

  describe("With a source that is out while its earlier values still count", () => {
    it.each([
      ["unavailable", "panel.outdoor.unavailable"],
      ["missing", "panel.outdoor.missing"],
      ["unknown", "panel.outdoor.link_down"],
    ] as const)("says both (%s)", (state, key) => {
      const { value, lines } = said({
        season: "autumn_spring",
        reason: "cold",
        outdoor: outdoor({ ...READING, state }),
      });
      expect(value).toBe("7.4 °C");
      expect(lines.slice(-2)).toEqual([en[key], en["panel.outdoor.still_counts"]]);
    });
  });

  describe("With a source that is there and has given nothing", () => {
    it("says so for the whole time that counts", () => {
      const { lines } = said({ season: "autumn_spring", reason: "no_data", outdoor: outdoor() });
      expect(lines).toContain("It has given no value over the last 24 h.");
      // The dates and settings are not known here, so neither is the rule.
      expect(has(lines, "panel.outdoor.rule_keep")).toEqual([false]);
    });
  });

  describe("With the saved state unreadable", () => {
    it("says that heating follows the season alone, not that there is no source", () => {
      const season = seasonView({
        season: "autumn_spring",
        reason: "no_source",
        outdoor: outdoor(READING),
      });
      const { lines } = outdoorNow(
        stateView({ season }),
        { language: "en", nowMs: NOW },
        translator("en"),
      );
      expect(has(lines, "panel.outdoor.untracked", "panel.outdoor.no_source")).toEqual([
        true,
        false,
      ]);
    });
  });

  describe("With a source that has no name", () => {
    it("shows its id", () => {
      expect(said({ outdoor: outdoor(READING) }).lines).toContain("Source: weather.home.");
    });
  });

  describe("In Russian", () => {
    it("writes the numbers with a comma", () => {
      const now = outdoorNow(
        stateView({ season: seasonView({ outdoor: outdoor(READING) }) }),
        { language: "ru", nowMs: NOW },
        translator("ru"),
      );
      expect(now.value).toBe("7,4 °C");
      expect(now.lines[0]).toBe(
        ru["panel.outdoor.average"]
          .replace("{window}", "24 ч")
          .replace("{lowest}", "3,1 °C")
          .replace("{n}", "96"),
      );
    });
  });
});

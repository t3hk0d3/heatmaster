import {
  ABSENCE_MODES,
  BOOST_DURATION_MS,
  CHILD_LOCK_POLICIES,
  CONTACT_ROLES,
  HA_LINK_KEY,
  HOUSE_MODES,
  LANGUAGES,
  MAX_DAY_POINTS,
  NEXT_CHANGE_LEAD_MS,
  OVERRIDE_DURATION_RANGE_MS,
  OVERRIDE_UNTIL_MAX_MS,
  PRESET_NAMES,
  SEASONS,
  WARM_AFTER_VACATION_MS,
  WEEKDAYS,
  WINDOW_LIMIT_CHOICES_MS,
} from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES, isLanguage } from "../../src/i18n.ts";
import * as configForm from "../../src/panel/config-form.ts";
import * as endChoice from "../../src/panel/end-choice.ts";
import { HOUSE_CHOICES } from "../../src/panel/hm-house-mode.ts";
import { HOURS, PRESETS } from "../../src/panel/hm-quick-change.ts";
import { ROLES } from "../../src/panel/hm-room-contacts.ts";
import * as houseNotes from "../../src/panel/house-notes.ts";
import { WINDOW_LIMITS_MS } from "../../src/panel/room-choices.ts";
import * as scheduleForm from "../../src/panel/schedule-form.ts";
import { transportDown } from "../../src/panel/sending.ts";
import * as week from "../../src/panel/week.ts";
import { stateView } from "../builders.ts";
import { withValue } from "../settings-sample.ts";
import { WHOLE, refusedPaths } from "./core-config.ts";

/** What the core refuses in a week whose day begins with this temperature. */
const refusedInWeek = (celsius: number): readonly string[] =>
  refusedPaths({
    ...WHOLE,
    schedules: [
      { id: "home", name: "Home", week: [{ days: "all", temperature: { "00:00": celsius } }] },
    ],
  });

describe("contract: constants", () => {
  describe("durations", () => {
    it("WARM_AFTER_VACATION_MS, the length of Boost, the lead of the next change and the longest end are the core's", () => {
      expect({
        warmAfterVacation: houseNotes.WARM_AFTER_VACATION_MS,
        boost: endChoice.BOOST_MS,
        nextChangeLead: endChoice.NEXT_CHANGE_LEAD_MS,
        longestEnd: endChoice.UNTIL_MAX_MS,
      }).toEqual({
        warmAfterVacation: WARM_AFTER_VACATION_MS,
        boost: BOOST_DURATION_MS,
        nextChangeLead: NEXT_CHANGE_LEAD_MS,
        longestEnd: OVERRIDE_UNTIL_MAX_MS,
      });
    });
    it("no Away delay is longer than WARM_AFTER_VACATION_MS, as the page takes for granted", () => {
      const minutes = WARM_AFTER_VACATION_MS / (60 * 1000);
      const path = "settings.house_modes.away.delay_min";
      expect(refusedPaths(withValue(WHOLE, path, minutes + 1))).toEqual([path]);
    });
    it("the window limits to choose from are the core's", () => {
      expect(WINDOW_LIMITS_MS).toEqual(WINDOW_LIMIT_CHOICES_MS);
    });
    it("the hours of a quick change go up to the longest that the core takes", () => {
      const [min, max] = OVERRIDE_DURATION_RANGE_MS;
      expect(Math.min(...HOURS) * endChoice.HOUR_MS).toBeGreaterThanOrEqual(min);
      expect(Math.max(...HOURS) * endChoice.HOUR_MS).toBe(max);
    });
  });

  describe("weeks", () => {
    it("the points of a day, the lowest and the highest temperature are the core's", () => {
      const { MIN_TEMPERATURE: min, MAX_TEMPERATURE: max } = week;
      expect(week.MAX_DAY_POINTS).toBe(MAX_DAY_POINTS);
      expect([min, max].map(refusedInWeek)).toEqual([[], []]);
      expect([min - 0.5, max + 0.5].map((celsius) => refusedInWeek(celsius).length)).toEqual([
        1, 1,
      ]);
    });
  });

  // The lists that are records over a type of the core are compared by the compiler.
  describe("lists", () => {
    it("the weekdays, seasons, presets, modes, child locks and contact roles are the core's", () => {
      expect({
        weekdays: week.WEEKDAYS,
        seasons: scheduleForm.SEASONS,
        presets: configForm.PRESET_NAMES,
        quickPresets: PRESETS,
        absences: scheduleForm.ABSENCE_MODES,
        houseChoices: HOUSE_CHOICES,
        childLocks: scheduleForm.CHILD_LOCKS,
        roles: ROLES,
      }).toEqual({
        weekdays: WEEKDAYS,
        seasons: SEASONS,
        presets: PRESET_NAMES,
        quickPresets: PRESET_NAMES,
        absences: ABSENCE_MODES,
        houseChoices: ["auto", ...HOUSE_MODES],
        childLocks: CHILD_LOCK_POLICIES,
        roles: CONTACT_ROLES,
      });
    });
    it("the key of the Home Assistant link is the core's", () => {
      const links = { z2m: true, [HA_LINK_KEY]: false };
      expect(transportDown(stateView({ links }))).toBe(false);
    });
    it("the languages are the core's", () => {
      expect(Object.keys(DICTIONARIES)).toEqual(LANGUAGES);
      expect(LANGUAGES.every(isLanguage)).toBe(true);
    });
  });
});

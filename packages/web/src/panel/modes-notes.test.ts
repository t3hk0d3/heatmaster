import type { HouseView, StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { houseView, problemView, stateView } from "../../test/builders.ts";
import { NAMES, TRACKERS as SAMPLE_TRACKERS } from "../../test/seasons-panel.ts";
import { SETTINGS_SAMPLE } from "../../test/settings-sample.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import {
  CALENDAR,
  CALENDAR_MATCH,
  FORCED_UNTIL,
  HOME_ZONES,
  KEEP_HOME,
  NEAR_ZONES,
  TRACKERS,
  UNREPORTING,
  VACATION_END,
} from "./modes-fields.ts";
import { modesAbout, modesNotes, savedSettings } from "./modes-notes.ts";
import { textOf } from "./settings-form.ts";
import type { SettingsForm } from "./settings-form.ts";

const { en } = DICTIONARIES;
const t = translator("en");
const NOW = Date.UTC(2026, 11, 17, 12);
const DAY = 24 * 60 * 60 * 1000;

const { seasons, season_off, house_modes } = SETTINGS_SAMPLE.settings;

const stateOf = (house: Partial<HouseView> = {}, over: Partial<StateView> = {}): StateView =>
  stateView({
    links: { z2m: true, ha: true },
    settingNames: NAMES,
    seasonsAndModes: { seasons, season_off, house_modes },
    houseMode: houseView({ trackers: SAMPLE_TRACKERS, ...house }),
    ...over,
  });

const SAVED = savedSettings(stateOf()) ?? {};

const notes = (state: StateView, form: SettingsForm = {}) =>
  modesNotes(state, { ...SAVED, ...form }, { language: "en", nowMs: NOW }, t);
const about = (state: StateView, form: SettingsForm = {}) =>
  modesAbout(state, { ...SAVED, ...form }, false, t);

const missing = (kind: "zone_missing" | "tracker_missing", ref: string) =>
  problemView({ kind, subject: { kind: "sensor", id: ref } });
const silent = (ref: string) => ({ ref, status: "not_reporting" }) as const;

describe("modes-notes", () => {
  describe("the entities", () => {
    describe("With a keep-home entity that Home Assistant does not have", () => {
      it("says that it does not count", () => {
        const ref = "ha:input_boolean.guests";
        const state = stateOf(
          { keepHome: [{ ref }] },
          { problems: [missing("tracker_missing", ref)] },
        );
        expect(about(state)[KEEP_HOME]).toEqual({ [ref]: en["panel.presence.missing"] });
      });
    });
    describe("With a home zone that Home Assistant does not have", () => {
      it("says that it does not count", () => {
        const state = stateOf({}, { problems: [missing("zone_missing", "ha:zone.garden")] });
        expect(about(state)[HOME_ZONES]).toEqual({
          "ha:zone.garden": en["panel.presence.missing"],
        });
        expect(about(state)[NEAR_ZONES]).toEqual({});
      });
    });
    describe("With the house mode not known", () => {
      it("claims nothing about a tracker", () => {
        expect(about(stateView())[TRACKERS]).toEqual({});
      });
    });
  });

  describe("where a tracker counts", () => {
    it("calls nobody “he” in Russian", () => {
      const { ru } = DICTIONARIES;
      for (const counts of ["home", "away"] as const) {
        expect(ru[`panel.presence.counts.${counts}`]).not.toMatch(/(^|\s)(он|его)(\s|$)/);
      }
    });
  });

  describe("trackers", () => {
    /** Nothing before what is said of people without a tracked phone. */
    const untracked = new RegExp(`^${en["panel.presence.untracked"]}`);
    describe("With one that counts", () => {
      it("speaks only of people without a tracked phone", () => {
        const trackers = [silent("ha:person.one"), ...SAMPLE_TRACKERS.slice(1)];
        expect(notes(stateOf({ trackers }))[TRACKERS]).toMatch(untracked);
      });
    });
    describe("With none that counts", () => {
      const trackers = [silent("ha:person.one"), silent("ha:person.two")];
      it("says what holds until one does", () => {
        const note = notes(stateOf({ trackers }))[TRACKERS] ?? "";
        const now = `${en["panel.presence.none_counts"]} `;
        expect(note.startsWith(now)).toBe(true);
        expect(note.slice(now.length)).toMatch(untracked);
      });
      it("names the lost link as the reason", () => {
        const state = stateOf({ trackers }, { links: { z2m: true, ha: false } });
        expect(notes(state)[TRACKERS]).toContain(en["panel.presence.link_down"]);
      });
      it("leaves it out while something keeps the house at Home", () => {
        const keepHome = [{ ref: "ha:input_boolean.guests", on: true }];
        expect(notes(stateOf({ trackers, keepHome }))[TRACKERS]).toMatch(untracked);
      });
    });
  });

  describe("zones", () => {
    describe("With no tracker", () => {
      it("says nothing of what a zone does", () => {
        const none = notes(stateOf(), { [TRACKERS]: [] });
        for (const id of [HOME_ZONES, NEAR_ZONES, UNREPORTING]) {
          expect(none).not.toHaveProperty([id]);
        }
      });
    });
    describe("With no near-home zone", () => {
      it("says nothing of an entry", () => {
        expect(notes(stateOf(), { [NEAR_ZONES]: [] })).not.toHaveProperty([NEAR_ZONES]);
      });
    });
    describe("With a mode set by hand", () => {
      it("says which one an entry interrupts, whatever the default is", () => {
        const forced = en["panel.presence.entry_forced"];
        expect(notes(stateOf(), { [FORCED_UNTIL]: "cleared" })[NEAR_ZONES]).toContain(forced);
        expect(notes(stateOf(), { [FORCED_UNTIL]: "change" })[NEAR_ZONES]).toContain(forced);
      });
    });
  });

  describe("a silent tracker", () => {
    it.each([
      ["ignore", "panel.presence.silent_ignore"],
      ["home", "panel.presence.silent_kept"],
      ["away", "panel.presence.silent_kept"],
    ] as const)("says how long its last report counts (%s)", (value, key) => {
      expect(notes(stateOf(), { [UNREPORTING]: value })[UNREPORTING]).toBe(
        `${en[key]} ${en["panel.presence.silent_all"]}`,
      );
    });
  });

  describe("how long a mode set by hand lasts", () => {
    it("says that this is only the default, not for a mode that is set", () => {
      expect(notes(stateOf())[FORCED_UNTIL]).toBe(en["panel.seasons.forced_default"]);
    });
  });

  describe("the end of a planned vacation", () => {
    describe("With `date`, trackers and a calendar", () => {
      it("says that an arrival stops one from the calendar all the same", () => {
        const note = (form: SettingsForm) => notes(stateOf(), form)[VACATION_END];
        expect(note({ [VACATION_END]: "date" })).toBe(en["panel.vacation.calendar_arrival"]);
        expect(note({ [VACATION_END]: "date", [CALENDAR]: "" })).toBeUndefined();
        expect(note({ [VACATION_END]: "either" })).toBeUndefined();
      });
    });
    describe("With `date` and no trackers", () => {
      it("says nothing of an arrival", () => {
        const form = { [VACATION_END]: "date", [TRACKERS]: [] };
        expect(notes(stateOf(), form)).not.toHaveProperty([VACATION_END]);
      });
    });
  });

  describe("the calendar", () => {
    describe("With none", () => {
      it("says nothing", () => {
        expect(notes(stateOf(), { [CALENDAR]: "" })).not.toHaveProperty([CALENDAR]);
      });
    });
    describe("With an event taken while the link is down", () => {
      it("still shows it", () => {
        const calendar = { title: "Trip", from: NOW + DAY, until: NOW + 2 * DAY };
        const down = { links: { z2m: true, ha: false } };
        const kept = en["panel.vacation.calendar_kept"];
        const note = notes(stateOf({ calendar, calendarRead: "unread" }, down))[CALENDAR];
        expect(note).toContain("“Trip”");
        expect(note).toContain(kept);
        expect(notes(stateOf({ calendar, calendarRead: "read" }))[CALENDAR]).not.toContain(kept);
      });
    });
    describe("With only spaces typed around the text", () => {
      it("takes it as saved, as they are not written", () => {
        const match = `${textOf(SAVED[CALENDAR_MATCH] ?? "")} `;
        expect(notes(stateOf(), { [CALENDAR_MATCH]: match })[CALENDAR]).not.toBe(
          en["panel.vacation.calendar_unsaved"],
        );
      });
    });
  });
});

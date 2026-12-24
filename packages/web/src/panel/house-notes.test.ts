import type { HouseChoice, HouseView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { translator } from "../i18n.ts";
import { houseView, stateView } from "../../test/builders.ts";
import { lastsRule, lastsUntil } from "./house-notes.ts";

const t = translator("en");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 13:00 in the house zone (UTC+1 in December). */
const NOW = Date.UTC(2026, 11, 17, 12);
const GUESTS = "ha:input_boolean.guests";
const [HOME, AWAY, VACATION] = [
  t("house.mode.home"),
  t("house.mode.away"),
  t("house.mode.vacation"),
];

const tracker = (status: "home" | "away" | "not_reporting") =>
  ({ ref: "ha:person.ada", status, countsHome: status === "home" }) as const;
const full = { occupied: true, trackers: [tracker("home")] } as const;
const empty = { occupied: false, trackers: [tracker("away")], mode: "away" } as const;
const untracked = { tracked: false, trackers: [], reason: "untracked" } as const;
const RUNNING = { from: NOW - DAY, until: NOW + DAY };
const until = "18 Dec 13:00";

const state = (house: Partial<HouseView>) =>
  stateView({ settingNames: { [GUESTS]: "Guests" }, houseMode: houseView(house) });
const rule = (
  mode: Exclude<HouseChoice, "auto">,
  lasts: "change" | "cleared",
  house: Partial<HouseView>,
) => lastsRule({ mode, until: lasts }, state(house), { language: "en", nowMs: NOW }, t);

describe("house-notes", () => {
  describe("lastsRule", () => {
    describe("With Home until presence changes", () => {
      it("ends with people at home when everyone with a phone has left", () => {
        expect(rule("home", "change", full)).toBe(
          `${t("panel.house.lasts_home")} ${t("panel.house.lasts_stays")}`,
        );
        expect(t("panel.house.lasts_home")).toMatch(/when everyone with a phone has left/);
      });
      it("ends in an empty house when someone comes home, and presence decides then", () => {
        expect(rule("home", "change", empty)).toBe(
          [
            t("panel.house.lasts_empty", { mode: HOME }),
            t("panel.house.lasts_then"),
            t("panel.house.lasts_stays"),
          ].join(" "),
        );
      });
      it("names the entity that keeps the house at Home as the other way for who stays", () => {
        const keepHome = [{ ref: GUESTS, on: false }];
        const text = rule("home", "change", { ...full, keepHome });
        expect(text).toContain(t("panel.house.lasts_stays_or", { names: "Guests" }));
        expect(text).not.toContain(t("panel.house.lasts_stays"));
      });
      it("says that the house counts as occupied while such an entity is on", () => {
        const keepHome = [{ ref: GUESTS, on: true }];
        const text = rule("home", "change", { ...full, keepHome, reason: "keep_home" });
        expect(text).toContain(t("panel.house.lasts_kept", { names: "Guests" }));
        expect(text).not.toContain("If somebody stays");
      });
      it("says that it ends by nobody while no tracker reports", () => {
        const silent = { occupied: true, trackers: [tracker("not_reporting")] };
        expect(rule("home", "change", silent)).toContain(
          t("panel.house.lasts_unseen", { mode: HOME }),
        );
      });
    });

    describe("With Home until presence changes over a Vacation that runs", () => {
      const ends = t("panel.house.lasts_vacation", { until });
      it("ends with it, whoever comes or goes, at the latest at its end", () => {
        for (const vacationEnd of ["date", "either"] as const) {
          for (const house of [full, empty]) {
            expect(rule("home", "change", { ...house, vacationEnd, planned: RUNNING })).toBe(
              `${ends} ${t("panel.house.lasts_then")} ${t("panel.house.lasts_stays")}`,
            );
          }
        }
      });
      it("ends with that of an event as well, and with the later of two", () => {
        const calendar = { title: "Trip", ...RUNNING, startedAt: NOW - HOUR };
        expect(rule("home", "change", { ...empty, calendar })).toContain(ends);
        const planned = { ...RUNNING, until: NOW + 2 * DAY };
        expect(rule("home", "change", { ...empty, calendar, planned })).toContain("19 Dec 13:00");
      });
      it("says with `arrival` that it can last past the end, and names no end of an empty house", () => {
        const house = { ...empty, vacationEnd: "arrival" } as const;
        const inEmpty = rule("home", "change", { ...house, planned: RUNNING });
        expect(inEmpty).toContain(t("panel.house.lasts_vacation_over"));
        expect(inEmpty).not.toContain(until);
        const occupied = { ...full, vacationEnd: "arrival", planned: RUNNING } as const;
        expect(rule("home", "change", occupied)).toContain(
          t("panel.house.lasts_vacation_arrival", { until }),
        );
        const over = { from: NOW - DAY, until: NOW - HOUR };
        expect(rule("home", "change", { ...house, planned: over })).toContain(
          t("panel.house.lasts_vacation_over"),
        );
      });
      it("ends with it without trackers too", () => {
        expect(rule("home", "change", { ...untracked, planned: RUNNING })).toBe(ends);
      });
      it("counts no event whose Vacation has not started", () => {
        const calendar = { title: "Trip", ...RUNNING };
        expect(rule("home", "change", { ...full, calendar })).not.toContain(ends);
      });
    });

    describe("With Home until presence changes and a vacation planned within a day", () => {
      it("says the same of an event that can start its vacation under it", () => {
        const text = t("panel.house.lasts_into_vacation");
        const calendar = { title: "Trip", ...RUNNING };
        for (const house of [empty, untracked]) {
          expect(rule("home", "change", { ...house, calendar })).toContain(text);
        }
        // It waits for an empty house, and Home ends as that empties.
        expect(rule("home", "change", { ...full, calendar })).not.toContain(text);
        const later = { ...calendar, from: NOW + 2 * DAY, until: NOW + 3 * DAY };
        expect(rule("home", "change", { ...empty, calendar: later })).not.toContain(text);
      });
      const goesOn = t("panel.house.lasts_into_vacation");
      it("says that it goes on until the end of that if it lasts until its start", () => {
        const planned = { from: NOW + HOUR, until: NOW + DAY };
        expect(rule("home", "change", { ...full, planned })).toContain(goesOn);
        expect(rule("away", "change", { ...full, planned })).not.toContain(goesOn);
        expect(rule("home", "cleared", { ...full, planned })).not.toContain(goesOn);
      });
      it("says nothing of a later one", () => {
        const planned = { from: NOW + 2 * DAY, until: NOW + 3 * DAY };
        expect(rule("home", "change", { ...full, planned })).not.toContain(goesOn);
      });
    });

    describe("With Away or Vacation until presence changes", () => {
      it("ends with people at home once all have left and someone comes back", () => {
        expect(rule("away", "change", full)).toBe(t("panel.house.lasts_absence", { mode: AWAY }));
        expect(rule("vacation", "change", full)).toBe(
          t("panel.house.lasts_absence", { mode: VACATION }),
        );
      });
      it("ends in an empty house when someone comes home", () => {
        expect(rule("away", "change", empty)).toBe(t("panel.house.lasts_empty", { mode: AWAY }));
      });
      it("is not ended by a Vacation that runs", () => {
        expect(rule("away", "change", { ...empty, planned: RUNNING })).toBe(
          t("panel.house.lasts_empty", { mode: AWAY }),
        );
      });
    });

    describe("With a mode until it is set back to Auto", () => {
      it("stays whoever comes or goes, also over a Vacation that runs", () => {
        for (const house of [full, empty, untracked, { ...empty, planned: RUNNING }]) {
          expect(rule("home", "cleared", house)).toBe(t("panel.house.lasts_cleared_home"));
          expect(rule("away", "cleared", house)).toBe(
            t("panel.house.lasts_cleared", { mode: AWAY }),
          );
        }
      });
    });

    describe("Without trackers", () => {
      it("says that presence never changes, so that it lasts until Auto too", () => {
        for (const [mode, name] of [
          ["home", HOME],
          ["away", AWAY],
          ["vacation", VACATION],
        ] as const) {
          expect(rule(mode, "change", untracked)).toBe(
            t("panel.house.lasts_untracked", { mode: name }),
          );
        }
      });
    });
  });

  describe("lastsUntil", () => {
    it("gives the end alone, without the advice", () => {
      const end = lastsUntil(
        { mode: "home", until: "change" },
        state(full),
        { language: "en", nowMs: NOW },
        t,
      );
      expect(end).toBe(t("panel.house.lasts_home"));
    });
  });
});

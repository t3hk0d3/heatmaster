import type { HouseChoice, HouseView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { translator } from "../i18n.ts";
import { houseView, stateView } from "../../test/builders.ts";
import {
  lastsRule,
  lastsUntil,
  lengthLabel,
  rangeQuestion,
  rangeRule,
  roomsNote,
} from "./house-notes.ts";

const t = translator("en");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 13:00 in the house zone (UTC+1 in December). */
const NOW = Date.UTC(2026, 11, 17, 12);
const GUESTS = "ha:input_boolean.guests";
const HOME = t("house.mode.home");
const AWAY = t("house.mode.away");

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

/** Within a day from now. */
const SOON = { from: NOW + HOUR, until: NOW + DAY };
const LATER = { from: NOW + 2 * DAY, until: NOW + 3 * DAY };
const TRIP = { title: "Trip", ...RUNNING };
const TRIP_RUNS = { ...TRIP, startedAt: NOW - HOUR };
const guests = (on: boolean) => ({ keepHome: [{ ref: GUESTS, on }] });
const STAYS = t("panel.house.lasts_stays");
const clock = { language: "en", nowMs: NOW } as const;
/** A Home or Away in force, set by hand until it is set back to Auto. */
const held = (mode: "home" | "away" | "vacation") =>
  ({ mode, reason: "forced", forced: true, forcedRule: "cleared" }) as const;
const homeByChange = { ...held("home"), forcedRule: "change" } as const;

describe("house-notes", () => {
  describe("lastsRule", () => {
    describe("With Home until presence changes", () => {
      it("says first what somebody needs who stays without a phone, then its end", () => {
        expect(rule("home", "change", full)).toBe(`${STAYS} ${t("panel.house.lasts_home")}`);
      });
      it("ends in an empty house when someone comes home", () => {
        expect(rule("home", "change", empty)).toBe(
          `${STAYS} ${t("panel.house.lasts_empty", { mode: HOME })}`,
        );
      });
      it("names the entity that keeps the house at Home as the other way for who stays", () => {
        expect(rule("home", "change", { ...full, ...guests(false) })).toBe(
          `${t("panel.house.lasts_stays_or", { names: "Guests" })} ${t("panel.house.lasts_home")}`,
        );
      });
      it("says that the house counts as occupied while such an entity is on", () => {
        expect(rule("home", "change", { ...full, ...guests(true), reason: "keep_home" })).toBe(
          `${t("panel.house.lasts_home")} ${t("panel.house.lasts_kept", { names: "Guests" })}`,
        );
      });
    });

    describe("With Home until presence changes over a planned vacation that runs", () => {
      it.each([
        ["date", full],
        ["date", empty],
        ["either", empty],
      ] as const)("ends with one by hand, with its date (%s)", (vacationEnd, house) => {
        expect(rule("home", "change", { ...house, vacationEnd, planned: RUNNING })).toBe(
          `${STAYS} ${t("panel.house.lasts_vacation", { until })}`,
        );
      });
      it("lasts on until everyone has left when someone is home whose return can end it", () => {
        expect(rule("home", "change", { ...full, vacationEnd: "either", planned: RUNNING })).toBe(
          `${STAYS} ${t("panel.house.lasts_vacation_home", { until })}`,
        );
      });
      it("says the same of a Home in force once all have left, as it was set with them home", () => {
        const house = { ...empty, ...homeByChange, vacationEnd: "either" } as const;
        expect(rule("home", "change", { ...house, planned: RUNNING })).toContain(
          t("panel.house.lasts_vacation_home", { until }),
        );
      });
      it.each([
        ["in an empty house", empty, "panel.house.lasts_vacation_over"],
        ["with people home", full, "panel.house.lasts_vacation_home_open"],
      ] as const)(
        "names no date with `arrival`, which an empty house can pass (%s)",
        (_, house, key) => {
          expect(
            rule("home", "change", { ...house, vacationEnd: "arrival", planned: RUNNING }),
          ).toContain(t(key));
        },
      );
      it("ends over a trip from the calendar when someone comes home, as a visit can only pause that", () => {
        expect(rule("home", "change", { ...empty, calendar: TRIP_RUNS })).toBe(
          `${STAYS} ${t("panel.house.lasts_event", { until })}`,
        );
      });
      it("names no date of a trip with `arrival`", () => {
        const house = { ...empty, vacationEnd: "arrival", calendar: TRIP_RUNS } as const;
        expect(rule("home", "change", house)).toContain(t("panel.house.lasts_event_open"));
      });
      it("ends with the later of the two", () => {
        const planned = { ...RUNNING, until: NOW + 2 * DAY };
        const house = { ...empty, vacationEnd: "date", calendar: TRIP_RUNS, planned } as const;
        expect(rule("home", "change", house)).toContain("19 Dec 13:00");
      });
      it("ends with it without trackers too", () => {
        expect(rule("home", "change", { ...untracked, planned: RUNNING })).toBe(
          t("panel.house.lasts_vacation", { until }),
        );
      });
      it("says nothing of another one to come", () => {
        const house = { ...empty, vacationEnd: "date", planned: RUNNING } as const;
        const calendar = { ...TRIP, from: RUNNING.until, until: RUNNING.until + DAY };
        expect(rule("home", "change", { ...house, calendar })).toBe(rule("home", "change", house));
      });
    });

    describe("With Home until presence changes and a vacation that begins within a day", () => {
      it("says that it can last through that, with the house heated", () => {
        expect(rule("home", "change", { ...full, planned: SOON })).toBe(
          `${STAYS} ${t("panel.house.lasts_home_soon")}`,
        );
        expect(t("panel.house.lasts_home_soon")).toMatch(/heated even when it is empty/);
      });
      it("says it in an empty house too", () => {
        expect(rule("home", "change", { ...empty, planned: SOON })).toContain(
          t("panel.house.lasts_empty_soon"),
        );
      });
      it("says nothing of a later one", () => {
        expect(rule("home", "change", { ...full, planned: LATER })).toBe(
          rule("home", "change", full),
        );
      });
      it("names the end of a trip that can begin in the empty house", () => {
        expect(rule("home", "change", { ...empty, calendar: TRIP })).toContain(
          t("panel.house.lasts_event", { until }),
        );
      });
      it("says nothing of a trip with people home, as Home ends before that begins", () => {
        expect(rule("home", "change", { ...full, calendar: TRIP })).toBe(
          rule("home", "change", full),
        );
      });
      it.each([
        ["by hand", { planned: LATER }],
        ["from the calendar", { calendar: { title: "Trip", ...LATER } }],
      ] as const)("ends with it without trackers, however far it is (%s)", (_, vacation) => {
        expect(rule("home", "change", { ...untracked, ...vacation })).toBe(
          t("panel.house.lasts_vacation", { until: "20 Dec 13:00" }),
        );
      });
    });

    describe("With Away or Vacation until presence changes", () => {
      it.each(["away", "vacation"] as const)(
        "ends with people at home once all have left and someone comes back (%s)",
        (mode) => {
          const name = t(`house.mode.${mode}`);
          expect(rule(mode, "change", full)).toBe(t("panel.house.lasts_absence", { mode: name }));
        },
      );
      it("ends in an empty house when someone comes home", () => {
        expect(rule("away", "change", empty)).toBe(t("panel.house.lasts_empty", { mode: AWAY }));
      });
      it("ends there also when an entity that keeps the house at Home is switched on", () => {
        expect(rule("away", "change", { ...empty, ...guests(false) })).toBe(
          t("panel.house.lasts_empty_or", { mode: AWAY, names: "Guests" }),
        );
      });
      it("says while no tracker reports that it does not end by itself", () => {
        const silent = { occupied: true, trackers: [tracker("not_reporting")] };
        expect(rule("away", "change", silent)).toContain(
          t("panel.house.lasts_unseen", { mode: AWAY }),
        );
      });
      it("says that a vacation with `date` goes on after it, also with people at home", () => {
        expect(rule("away", "change", { ...empty, vacationEnd: "date", planned: RUNNING })).toBe(
          `${t("panel.house.lasts_empty", { mode: AWAY })} ${t("panel.house.then_vacation", { until })}`,
        );
      });
      it("says it of one that begins within a day, with both dates", () => {
        const text = rule("away", "change", { ...empty, vacationEnd: "date", planned: SOON });
        expect(text).toContain(
          t("panel.house.then_vacation_from", { from: "17 Dec 14:00", until }),
        );
      });
      it.each([
        ["a later one", { vacationEnd: "date", planned: LATER }],
        ["one that an arrival ends", { vacationEnd: "either", planned: RUNNING }],
      ] as const)("says nothing of %s", (_, vacation) => {
        expect(rule("away", "change", { ...empty, ...vacation })).toBe(
          t("panel.house.lasts_empty", { mode: AWAY }),
        );
      });
    });

    describe("With a mode until it is set back to Auto", () => {
      it.each([full, empty, untracked])("keeps Home, whoever comes or goes (%#)", (house) => {
        expect(rule("home", "cleared", house)).toBe(t("panel.house.lasts_cleared_home"));
      });
      it.each([full, empty, untracked])("keeps Away, whoever comes or goes (%#)", (house) => {
        expect(rule("away", "cleared", house)).toBe(t("panel.house.lasts_cleared", { mode: AWAY }));
      });
      it.each([
        ["a range that runs", { planned: RUNNING }],
        ["a range to come, however far", { planned: LATER }],
        ["a trip from the calendar", { calendar: { title: "Trip", ...LATER } }],
      ] as const)(
        "says of Home that %s has no effect, and that the house is heated",
        (_, house) => {
          expect(rule("home", "cleared", { ...full, ...house })).toBe(
            `${t("panel.house.lasts_cleared_home")} ${t("panel.house.lasts_blocks_home")}`,
          );
        },
      );
      it("says of Away only that the vacation has no effect", () => {
        expect(rule("away", "cleared", { ...full, planned: LATER })).toBe(
          `${t("panel.house.lasts_cleared", { mode: AWAY })} ${t("panel.house.lasts_blocks")}`,
        );
      });
      it("says nothing of it of a Vacation", () => {
        expect(rule("vacation", "cleared", { ...full, planned: LATER })).not.toContain(
          t("panel.house.lasts_blocks"),
        );
      });
    });

    describe("Without trackers", () => {
      it.each(["home", "away", "vacation"] as const)(
        "says that presence never changes, so that it lasts until Auto too (%s)",
        (mode) => {
          expect(rule(mode, "change", untracked)).toBe(
            t("panel.house.lasts_untracked", { mode: t(`house.mode.${mode}`) }),
          );
        },
      );
      it("says of Away that a planned vacation has no effect until then", () => {
        expect(rule("away", "change", { ...untracked, planned: LATER })).toContain(
          t("panel.house.lasts_blocks"),
        );
      });
    });
  });

  describe("lastsUntil", () => {
    const end = (house: Partial<HouseView>) =>
      lastsUntil({ mode: "home", until: "change" }, state(house), clock, t);
    it("gives the end without the advice", () => {
      expect(end(full)).toBe(t("panel.house.lasts_home"));
    });
    it("says as `lastsRule` does that Home can last through a vacation to come", () => {
      expect(end({ ...full, planned: SOON })).toBe(t("panel.house.lasts_home_soon"));
    });
  });

  describe("lengthLabel", () => {
    const label = (mode: "home" | "away", lasts: "change" | "cleared", house: Partial<HouseView>) =>
      lengthLabel({ mode, until: lasts }, houseView(house), NOW, t);
    it("names the choices of Home by who is there", () => {
      expect(label("home", "change", full)).toBe(t("panel.house.until.home"));
      expect(label("home", "cleared", full)).toBe(t("panel.house.until.cleared_home"));
    });
    it("names the arrival that ends a mode in an empty house", () => {
      expect(label("home", "change", empty)).toBe(t("panel.house.until.empty"));
      expect(label("away", "change", empty)).toBe(t("panel.house.until.empty"));
    });
    it("names the vacation that a Home lasts through", () => {
      expect(label("home", "change", { ...full, vacationEnd: "date", planned: RUNNING })).toBe(
        t("panel.house.until.vacation"),
      );
    });
    it("names what ends Away with people at home", () => {
      expect(label("away", "change", full)).toBe(t("panel.house.until.absence"));
      expect(label("away", "cleared", full)).toBe(t("panel.option.forced_until.cleared"));
    });
    it("keeps the name of the setting without trackers", () => {
      expect(label("home", "change", untracked)).toBe(t("panel.option.forced_until.change"));
    });
  });

  describe("rangeRule", () => {
    const text = (house: Partial<HouseView>, typed = false) => {
      const view = state(house);
      return rangeRule(view, view.houseMode ?? houseView(), typed, NOW, t);
    };
    const away = t("panel.house.then_away_later");
    describe("With a Home or Away until Auto in force", () => {
      it.each(["home", "away"] as const)("says first that it will not begin (%s)", (mode) => {
        expect(text({ ...full, ...held(mode), vacationEnd: "date", planned: LATER })).toBe(
          `${t("panel.house.range_blocked")} ${t("panel.house.range_date")}`,
        );
      });
      it("says it while the first dates are typed", () => {
        expect(text({ ...full, ...held("home") }, true)).toContain(t("panel.house.range_blocked"));
      });
      it("says nothing of it with no dates", () => {
        expect(text({ ...full, ...held("home") })).not.toContain(t("panel.house.range_blocked"));
      });
      it("says of one that has begun that it is on hold until Auto", () => {
        expect(text({ ...empty, ...held("home"), planned: RUNNING })).toContain(
          t("panel.house.hold_blocked"),
        );
      });
    });
    describe("With nobody home at its end", () => {
      const planned = LATER;
      it("says that Away follows", () => {
        expect(text({ ...full, vacationEnd: "date", planned })).toContain(away);
      });
      it.each([
        ["a mode until Auto", held("vacation")],
        ["an entity that keeps the house at Home", guests(true)],
        [
          "a trip that begins as it ends",
          { calendar: { title: "Trip", from: LATER.until, until: LATER.until + DAY } },
        ],
      ] as const)("says nothing of it with %s", (_, house) => {
        expect(text({ ...full, vacationEnd: "date", planned, ...house })).not.toContain(away);
      });
    });
  });

  describe("rangeQuestion", () => {
    const ask = (range: Readonly<{ from: number; until: number }>, house: Partial<HouseView>) => {
      const view = state(house);
      return rangeQuestion(range, view, view.houseMode ?? houseView(), clock, t);
    };
    const now = { from: NOW, until: NOW + DAY };
    it("asks about a start in this very minute", () => {
      expect(ask(now, full)).toContain(t("panel.house.now_starts"));
    });
    it("asks nothing about a start a minute later", () => {
      expect(ask({ ...now, from: NOW + 60_000 }, full)).toBeUndefined();
    });
    it.each(["arrival", "either"] as const)(
      "names the end without trackers, whatever the setting says (%s)",
      (vacationEnd) => {
        expect(ask(now, { ...untracked, vacationEnd })).toContain(
          t("panel.house.now_date", { until }),
        );
      },
    );
    describe("With a Home or Away until Auto in force", () => {
      it("says of Home that it will not begin and that the house is heated", () => {
        expect(ask(LATER, { ...full, ...held("home") })).toBe(
          [
            t("panel.house.ask_blocked", { mode: HOME }),
            t("panel.house.heated"),
            t("panel.house.ask_anyway"),
          ].join(" "),
        );
      });
      it("says of Away only that it will not begin", () => {
        expect(ask(LATER, { ...full, ...held("away") })).toBe(
          `${t("panel.house.ask_blocked", { mode: AWAY })} ${t("panel.house.ask_anyway")}`,
        );
      });
      it("asks one question for dates that start now, with their end", () => {
        const question = ask(now, { ...full, ...held("home"), vacationEnd: "date" });
        expect(question).toContain(t("panel.house.now_date", { until }));
        expect(question).not.toContain(t("panel.house.now_question"));
      });
      it("asks about a new end of one that has begun", () => {
        const house = { ...empty, ...held("home"), planned: RUNNING };
        expect(ask({ ...RUNNING, until: NOW + 2 * DAY }, house)).toBeDefined();
      });
      it("asks nothing of a Vacation set by hand", () => {
        expect(ask(LATER, { ...full, ...held("vacation") })).toBeUndefined();
      });
      it("asks it without trackers of any Home or Away set by hand", () => {
        expect(ask(LATER, { ...untracked, ...homeByChange })).toContain(
          t("panel.house.ask_blocked", { mode: HOME }),
        );
      });
    });
  });

  describe("roomsNote", () => {
    const note = (house: Partial<HouseView>) => roomsNote(state(house), "en", NOW, t);
    const names = { settingNames: { "ha:person.ada": "Ada" } };
    describe("With a Home or Away until Auto in force", () => {
      it.each([
        ["a range, however far", { planned: LATER }],
        ["a trip from the calendar", { calendar: { title: "Trip", ...LATER } }],
      ] as const)("says of %s that it will not begin, and announces nothing", (_, house) => {
        expect(note({ ...full, ...held("home"), ...house })).toBe(
          `${t("panel.house.blocked", { mode: HOME })} ${t("panel.house.heated")}`,
        );
      });
      it("says of one that has begun that it is on hold", () => {
        expect(note({ ...empty, ...held("home"), planned: RUNNING })).toBe(
          `${t("panel.house.blocked_held", { mode: HOME })} ${t("panel.house.heated")}`,
        );
      });
      it("says nothing of heating of Away", () => {
        expect(note({ ...empty, ...held("away"), planned: LATER })).toBe(
          t("panel.house.blocked", { mode: AWAY }),
        );
      });
      it("says nothing with no vacation planned", () => {
        expect(note({ ...full, ...held("home") })).toBeUndefined();
      });
    });
    describe("With an Away or Vacation until Auto while somebody is home", () => {
      it.each(["away", "vacation"] as const)("names them and how to end it (%s)", (mode) => {
        const view = { ...state({ ...full, ...held(mode) }), ...names };
        expect(roomsNote(view, "en", NOW, t)).toBe(
          t("panel.house.rooms_held", { names: "Ada", mode: t(`house.mode.${mode}`) }),
        );
      });
      it("says nothing with nobody home", () => {
        expect(note({ ...empty, ...held("away") })).toBeUndefined();
      });
      it("says nothing of one until presence changes", () => {
        expect(note({ ...full, ...held("away"), forcedRule: "change" })).toBeUndefined();
      });
    });
    describe("With Home until presence changes", () => {
      it("says of a planned vacation that it does not begin while that lasts", () => {
        expect(note({ ...full, ...homeByChange, planned: SOON })).toBe(
          `${t("panel.house.coming", { at: "14:00" })} ${t("panel.house.coming_unless", { mode: HOME })}`,
        );
      });
      it("says over a range that runs that the house is heated until its end", () => {
        expect(note({ ...empty, ...homeByChange, vacationEnd: "date", planned: RUNNING })).toBe(
          t("panel.house.rooms_over"),
        );
      });
    });
    it("says of an entity that keeps the house at Home that it keeps the vacation from beginning", () => {
      expect(note({ ...full, ...guests(true), planned: SOON })).toContain(
        t("panel.house.coming_kept", { names: "Guests" }),
      );
    });
  });
});

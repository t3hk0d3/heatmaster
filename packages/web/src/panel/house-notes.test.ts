import type { HouseChoice, HouseView, StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { translator } from "../i18n.ts";
import { houseView, stateView } from "../../test/builders.ts";
import {
  clearNote,
  eventRule,
  forcedRule,
  lastsRule,
  lastsUntil,
  lengthLabel,
  lengthsOf,
  modeNote,
  rangeEffect,
  rangeQuestion,
  rangeRule,
  roomsNote,
  savedNote,
  warmStrip,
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

/** The settings of Away, and the hours of Away before a Vacation. */
const modes = (
  away: Readonly<{ delay_min: number; quiet_hours?: Readonly<{ from: string; to: string }> }>,
  after_away_h?: number,
) =>
  ({
    seasons: {},
    season_off: {},
    house_modes: { away, vacation: after_away_h === undefined ? {} : { after_away_h } },
  }) as unknown as StateView["seasonsAndModes"] & object;
/** An event from 18:00 to the next day. */
const EVENING = { title: "Trip", from: NOW + 5 * HOUR, until: NOW + DAY };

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

const OVER_IF = t("panel.house.over_if");
const OVER_THIS = t("panel.house.over_this");
const AUTO_BEFORE = t("panel.house.auto_before");
const AUTO_NOW = t("panel.house.auto_now");

/** Two vacations of a house without trackers, one by hand and one from the calendar. */
const FIRST = { from: NOW + 2 * HOUR, until: NOW + 6 * HOUR };
const SECOND = { from: NOW + 8 * HOUR, until: NOW + 10 * HOUR };
const from = (start: number) => ({ from: start, until: NOW + 10 * HOUR });
const trip = (range: Readonly<{ from: number; until: number }>) => ({ title: "Trip", ...range });
/** Which of the two a Home until presence changes holds back, and when it ends (`forceStep`). */
const PAIRS = [
  ["the event first, with a gap", SECOND, trip(FIRST), "17 Dec 19:00", ["event"]],
  ["the range first, with a gap", FIRST, trip(SECOND), "17 Dec 19:00", ["range"]],
  [
    "the range from the very end of the event",
    from(FIRST.until),
    trip(FIRST),
    "17 Dec 23:00",
    ["event", "range"],
  ],
  [
    "the event from the very end of the range",
    FIRST,
    trip(from(FIRST.until)),
    "17 Dec 19:00",
    ["range"],
  ],
  [
    "the event first, and the range over its end",
    from(FIRST.until - HOUR),
    trip(FIRST),
    "17 Dec 23:00",
    ["event", "range"],
  ],
  [
    "the range first, and the event over its end",
    FIRST,
    trip(from(FIRST.until - HOUR)),
    "17 Dec 23:00",
    ["event", "range"],
  ],
] as const;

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
      it("says of one set in the empty house what it said before it was saved", () => {
        const set = {
          emptySince: NOW - 5 * HOUR,
          vacationEnd: "either",
          planned: RUNNING,
        } as const;
        const before = rule("home", "change", { ...empty, ...set });
        expect(before).toContain(t("panel.house.lasts_vacation", { until }));
        const saved = { ...empty, ...homeByChange, ...set, since: NOW - HOUR };
        expect(rule("home", "change", saved)).toBe(before);
      });
      it("says of one that all have left since that it lasts on after the vacation", () => {
        const house = {
          ...empty,
          ...homeByChange,
          vacationEnd: "either",
          planned: RUNNING,
        } as const;
        const left = { ...house, since: NOW - 5 * HOUR, emptySince: NOW - HOUR };
        expect(rule("home", "change", left)).toContain(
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
      it("names no date over an `arrival` range already past its end", () => {
        const planned = { from: NOW - DAY, until: NOW - HOUR };
        expect(rule("home", "change", { ...empty, vacationEnd: "arrival", planned })).toBe(
          `${STAYS} ${t("panel.house.lasts_vacation_over")}`,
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
      it.each([
        ["from its very end", from(FIRST.until), "17 Dec 23:00", "date"],
        ["before its end", from(FIRST.until - HOUR), "17 Dec 23:00", "date"],
        ["after a gap", SECOND, "17 Dec 19:00", "date"],
        ["from its very end, with `either`", from(FIRST.until), "17 Dec 23:00", "either"],
      ] as const)(
        "names the end of what follows a trip in the empty house: a range %s",
        (_, planned, end, vacationEnd) => {
          const house = { ...empty, vacationEnd, planned } as const;
          for (const calendar of [
            trip(FIRST),
            { ...trip({ ...FIRST, from: NOW - DAY }), startedAt: NOW - HOUR },
          ]) {
            expect(rule("home", "change", { ...house, calendar })).toBe(
              `${STAYS} ${t("panel.house.lasts_event", { until: end })}`,
            );
          }
        },
      );
      it("names the end of a trip that begins before the range that runs has ended", () => {
        const calendar = trip({ from: RUNNING.until - HOUR, until: NOW + 2 * DAY });
        const house = { ...empty, vacationEnd: "date", planned: RUNNING, calendar } as const;
        expect(rule("home", "change", house)).toContain(
          t("panel.house.lasts_vacation", { until: "19 Dec 13:00" }),
        );
      });
      it("says nothing of a trip more than a day away in an empty house", () => {
        expect(rule("home", "change", { ...empty, calendar: trip(LATER) })).toBe(
          rule("home", "change", empty),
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
      it.each(PAIRS)(
        "ends without trackers with the first of two, or with the other one that begins by then: %s",
        (_, planned, calendar, end) => {
          expect(rule("home", "change", { ...untracked, planned, calendar })).toBe(
            t("panel.house.lasts_vacation", { until: end }),
          );
        },
      );
    });

    describe("With Away or Vacation until presence changes", () => {
      it.each(["away", "vacation"] as const)(
        "ends with people at home once all have left and someone comes back (%s)",
        (mode) => {
          const name = t(`house.mode.${mode}`);
          expect(rule(mode, "change", full)).toBe(t("panel.house.lasts_absence", { mode: name }));
        },
      );
      describe("With people at home before or during a vacation", () => {
        const left = t("panel.house.lasts_left", { mode: AWAY });
        it("says with `date` that the vacation follows as they leave, with its dates", () => {
          expect(rule("away", "change", { ...full, vacationEnd: "date", planned: SOON })).toBe(
            `${left} ${t("panel.house.then_vacation_from", { from: "17 Dec 14:00", until })}`,
          );
        });
        it("says it of one that runs", () => {
          expect(rule("away", "change", { ...full, vacationEnd: "date", planned: RUNNING })).toBe(
            `${left} ${t("panel.house.then_vacation", { until })}`,
          );
        });
        it.each([
          ["a range that an arrival ends", { vacationEnd: "either", planned: SOON }],
          ["a trip from the calendar", { calendar: trip(SOON) }],
        ] as const)("says of %s that it follows, with no dates", (_, vacation) => {
          expect(rule("away", "change", { ...full, ...vacation })).toBe(
            `${left} ${t("panel.house.then_vacation_open")}`,
          );
        });
        it("says nothing of a later one", () => {
          expect(rule("away", "change", { ...full, planned: LATER })).toBe(
            t("panel.house.lasts_absence", { mode: AWAY }),
          );
        });
        it("says nothing of it while an entity keeps the house at Home, as that comes first", () => {
          expect(rule("away", "change", { ...full, ...guests(true), planned: SOON })).toBe(
            `${t("panel.house.lasts_absence", { mode: AWAY })} ${t("panel.house.lasts_kept", { names: "Guests" })}`,
          );
        });
        it("names the choice for their departure too", () => {
          const house = houseView({ ...full, planned: SOON });
          expect(lengthLabel({ mode: "away", until: "change" }, house, NOW, t)).toBe(
            t("panel.house.until.home"),
          );
        });
      });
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
      it.each([full, empty])("keeps Home, whoever comes or goes (%#)", (house) => {
        expect(rule("home", "cleared", house)).toBe(t("panel.house.lasts_cleared_home"));
      });
      it.each([full, empty])("keeps Away, whoever comes or goes (%#)", (house) => {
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
      it.each(["home", "away", "vacation"] as const)(
        "says the same of one until Auto, and nothing of phones (%s)",
        (mode) => {
          expect(rule(mode, "cleared", untracked)).toBe(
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
    it("says nothing of somebody without a phone where there are no trackers", () => {
      expect(label("home", "cleared", untracked)).toBe(t("panel.option.forced_until.cleared"));
    });
  });

  describe("forcedRule", () => {
    const ACT = { reason: "forced", forced: true, forcedRule: "change" } as const;
    const both = (house: Partial<HouseView> & Pick<HouseView, "mode">) => {
      const view = state({ ...ACT, ...house });
      const known = view.houseMode ?? houseView();
      const { mode, forcedRule: until = "cleared" } = known;
      return {
        strip: forcedRule(view, known, NOW, t),
        choice: lengthLabel({ mode, until }, known, NOW, t),
        rule: lastsUntil({ mode, until }, view, clock, t),
      };
    };
    const out = { occupied: false, trackers: [tracker("away")] } as const;
    const by = (key: string) => `Set by hand, ${key}`;
    // The strip, the choice in the form, and how its rule begins, for each state the form tells apart.
    it.each([
      [
        "Away with people at home",
        { ...full, mode: "away" },
        by("until everyone has left and someone is back"),
        "Until everyone has left and someone is back",
        "Away ends once everyone with a phone has left and then someone comes back.",
      ],
      [
        "Vacation with people at home and a planned one to follow",
        { ...full, mode: "vacation", planned: SOON },
        by("at least until everyone with a phone has left"),
        "Until everyone with a phone has left",
        "Vacation lasts at least until everyone with a phone has left.",
      ],
      [
        "Away in an empty house",
        { ...out, mode: "away" },
        by("until someone with a phone comes home"),
        "Until someone with a phone comes home",
        "Away ends when someone with a phone comes home.",
      ],
      [
        "Away in an empty house with something that keeps it at Home",
        { ...out, ...guests(false), mode: "away" },
        by("until someone with a phone comes home or this is switched on: Guests"),
        "Until someone with a phone comes home",
        "Away ends when someone with a phone comes home or when this is switched on: Guests.",
      ],
      [
        "Home with people at home",
        { ...full, mode: "home" },
        by("until everyone with a phone has left"),
        "Until everyone with a phone has left",
        "Home ends when everyone with a phone has left.",
      ],
      [
        "Home with people at home and a vacation soon",
        { ...full, mode: "home", planned: SOON },
        by("at least until everyone with a phone has left"),
        "Until everyone with a phone has left",
        t("panel.house.lasts_home_soon"),
      ],
      [
        "Home in an empty house",
        { ...out, mode: "home" },
        by("until someone with a phone comes home"),
        "Until someone with a phone comes home",
        "Home ends when someone with a phone comes home.",
      ],
      [
        "Home in an empty house and a vacation soon",
        { ...out, mode: "home", planned: SOON },
        by("at least until someone with a phone comes home"),
        "Until someone with a phone comes home",
        t("panel.house.lasts_empty_soon"),
      ],
      [
        "Home over a vacation that ends on its date",
        { ...full, mode: "home", planned: RUNNING },
        by("until the planned vacation ends"),
        "Until the planned vacation ends",
        t("panel.house.lasts_vacation", { until }),
      ],
      [
        "Home over one that a return can end",
        { ...full, mode: "home", planned: RUNNING, vacationEnd: "either" },
        by("at least until the planned vacation ends"),
        "Until the planned vacation ends",
        t("panel.house.lasts_vacation_home", { until }),
      ],
      [
        "Home over a trip from the calendar",
        { ...out, mode: "home", calendar: TRIP_RUNS },
        by("until someone with a phone comes home or the planned vacation ends"),
        "Until someone with a phone comes home",
        t("panel.house.lasts_event", { until }),
      ],
      [
        "Home over a trip that only an arrival ends",
        { ...out, mode: "home", calendar: TRIP_RUNS, vacationEnd: "arrival" },
        by("until someone with a phone comes home"),
        "Until someone with a phone comes home",
        t("panel.house.lasts_event_open"),
      ],
      [
        "one until Auto",
        { ...full, mode: "away", forcedRule: "cleared" },
        by("until it is set back to Auto"),
        "Until it is set back to Auto",
        "Away stays until it is set back to Auto, also when someone comes home.",
      ],
      [
        "Away without trackers",
        { ...untracked, reason: "forced", mode: "away" },
        by("until it is set back to Auto"),
        "Until it is set back to Auto",
        t("panel.house.lasts_untracked", { mode: AWAY }),
      ],
    ] as const)("says in the strip what the form says: %s", (_, house, strip, choice, rule) => {
      const said = both(house);
      expect([said.strip, said.choice]).toEqual([strip, choice]);
      expect(said.rule?.startsWith(rule)).toBe(true);
    });
  });

  describe("lengthsOf", () => {
    const lengths = (mode: "home" | "away" | "vacation", house: Partial<HouseView>) =>
      lengthsOf(mode, houseView(house), NOW);
    it.each(["home", "away", "vacation"] as const)(
      "offers only Auto as the end without trackers, as nobody is seen to come or go (%s)",
      (mode) => {
        expect(lengths(mode, untracked)).toEqual(["cleared"]);
      },
    );
    it("offers Home the end of a planned vacation there", () => {
      expect(lengths("home", { ...untracked, planned: LATER })).toEqual(["change", "cleared"]);
    });
    it("offers Away none, as that does not end it", () => {
      expect(lengths("away", { ...untracked, planned: LATER })).toEqual(["cleared"]);
    });
    it("offers both while the trackers are silent", () => {
      const silent = { occupied: true, trackers: [tracker("not_reporting")] };
      expect(lengths("home", silent)).toEqual(["change", "cleared"]);
    });
  });

  describe("a house kept warm after a planned vacation", () => {
    const warm = { ...empty, mode: "home", reason: "presence", warmUntil: NOW + 2 * HOUR } as const;
    const note = t("panel.house.warm", { at: "15:00", mode: AWAY });
    it("is said on the Rooms tab, with the time and what follows", () => {
      expect(roomsNote(state(warm), "en", NOW, t)).toBe(note);
      expect(note).toMatch(/heated at least until 15:00 for the return.*goes to Away/);
    });
    it("is said beside the mode", () => {
      expect(modeNote(state(warm), "en", NOW, t)).toBe(note);
    });
    it("is said no more once that time is past", () => {
      expect(roomsNote(state({ ...warm, warmUntil: NOW }), "en", NOW, t)).toBeUndefined();
    });
    const calendar = { title: "Trip", from: NOW + 2 * HOUR, until: NOW + 9 * HOUR };
    const settings = modes({ delay_min: 30 }, 1);
    /** Empty since the vacation ended two hours ago; the warm hours last two more, until 15:00. */
    const over = { emptySince: NOW - 2 * HOUR };
    const quiet = { delay_min: 30, quiet_hours: { from: "14:00", to: "22:00" } };
    it.each([
      ["a range by hand", { planned: SOON, warmUntil: SOON.from }, undefined],
      ["an event", { calendar }, undefined],
      ["a Vacation after a short Away", over, settings],
      ["one that the quiet hours leave no Away before", over, modes(quiet, 8)],
      ["an event that begins in the quiet hours", { ...over, calendar: EVENING }, modes(quiet)],
    ] as const)("names Vacation when that comes then: %s", (_, house, seasonsAndModes) => {
      const view = {
        ...state({ ...warm, ...house }),
        ...(seasonsAndModes === undefined ? {} : { seasonsAndModes }),
      };
      expect(modeNote(view, "en", NOW, t)).toContain(
        "If nobody is home by then, it goes to Vacation.",
      );
      expect(warmStrip(view, clock, t)).toMatch(/then Vacation if nobody is home$/);
    });
    it.each([
      ["when the quiet hours end before Vacation", {}, modes(quiet, 12)],
      ["when no quiet hours hold Away back", { calendar: EVENING }, modes({ delay_min: 30 }, 8)],
      [
        "after an event that is over before the Away delay",
        { calendar: { title: "Trip", from: NOW - DAY, until: NOW - 2 * HOUR } },
        modes({ delay_min: 30 }),
      ],
    ] as const)("names Away %s", (_, house, seasonsAndModes) => {
      const view = { ...state({ ...warm, ...over, ...house }), seasonsAndModes };
      expect(modeNote(view, "en", NOW, t)).toBe(note);
    });
    it("finds the end of the quiet hours by the date when the next day has only 23 hours", () => {
      // The clock goes forward in the night to 29 March 2026.
      const nowMs = Date.UTC(2026, 2, 28, 19);
      const warmUntil = Date.UTC(2026, 2, 28, 22, 30);
      const house = { ...warm, warmUntil, emptySince: warmUntil - 4 * HOUR };
      const night = { delay_min: 30, quiet_hours: { from: "22:00", to: "06:00" } };
      const view = { ...state(house), seasonsAndModes: modes(night, 24) };
      expect(modeNote(view, "en", nowMs, t)).toBe(
        t("panel.house.warm", { at: "23:30", mode: AWAY }),
      );
    });
    it("leaves the note of a vacation to come", () => {
      const planned = { from: NOW + 3 * HOUR, until: NOW + 9 * HOUR };
      expect(roomsNote(state({ ...warm, planned }), "en", NOW, t)).toBe(
        `${note} ${t("panel.house.coming", { at: "16:00" })} ${t("panel.house.coming_home")}`,
      );
    });
  });

  describe("rangeRule", () => {
    const text = (house: Partial<HouseView>, typed: Parameters<typeof rangeRule>[2] = false) => {
      const view = state(house);
      return rangeRule(view, view.houseMode ?? houseView(), typed, clock, t);
    };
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
    describe("With a Home until presence changes and no trackers", () => {
      const home = { ...untracked, ...homeByChange };
      it.each(PAIRS)(
        "says that Home lasts through it only if it begins before Home ends: %s",
        (_, planned, calendar, __, held) => {
          const says = text({ ...home, planned, calendar }).includes(`${OVER_THIS} ${AUTO_BEFORE}`);
          expect(says).toBe(held.some((one) => one === "range"));
        },
      );
      it("says it while the first dates are typed", () => {
        expect(text(home, true)).toContain(OVER_THIS);
      });
      it("says nothing of it of typed dates while an event ends Home first", () => {
        expect(text({ ...home, calendar: trip(FIRST) }, true)).not.toContain(OVER_THIS);
      });
      it.each(PAIRS)(
        "compares the typed dates with the event, not those they replace: %s",
        (_, typed, calendar, __, held) => {
          for (const planned of [undefined, LATER]) {
            const house = { ...home, calendar, ...(planned === undefined ? {} : { planned }) };
            const over = held.some((one) => one === "range");
            expect(text(house, typed).includes(OVER_THIS)).toBe(over);
          }
        },
      );
    });
    describe("With a Home until presence changes", () => {
      const home = { ...full, ...homeByChange, vacationEnd: "date" } as const;
      const end = t("panel.house.range_date");
      it("says of one to come, however far, what a late departure does, and the way out", () => {
        expect(text({ ...home, planned: LATER })).toBe(`${OVER_IF} ${AUTO_BEFORE} ${end}`);
      });
      it("says it while the first dates are typed", () => {
        expect(text(home, true)).toBe(`${OVER_IF} ${AUTO_BEFORE} ${end}`);
      });
      it("names no departure in an empty house", () => {
        expect(text({ ...home, ...empty, ...homeByChange, planned: LATER })).toBe(
          `${OVER_IF} ${AUTO_NOW} ${end}`,
        );
      });
      it("names no way out while an entity keeps the house at Home, as Auto is none then", () => {
        expect(text({ ...home, ...guests(true), planned: LATER })).toBe(`${OVER_IF} ${end}`);
      });
      it("says nothing of it with no dates", () => {
        expect(text(home)).toBe(end);
      });
      it("says nothing of it of an Away, which ends as they leave", () => {
        expect(text({ ...home, mode: "away", planned: LATER })).not.toContain(OVER_IF);
      });
    });
  });

  describe("rangeEffect", () => {
    const text = (house: Partial<HouseView>, seasonsAndModes?: ReturnType<typeof modes>) => {
      const settings = seasonsAndModes === undefined ? {} : { seasonsAndModes };
      const view = { ...state(house), ...settings };
      return rangeEffect(view, view.houseMode ?? houseView(), clock, t) ?? "";
    };
    const goes = (mode: string) => t("panel.house.after_goes", { warm: "4 h", mode });
    const away = goes(AWAY);
    it("says first what the rooms do from the start, then for how long the house is heated", () => {
      expect(text({ ...full, vacationEnd: "date", planned: LATER })).toBe(
        `${t("panel.house.begins")} ${away}`,
      );
    });
    it("gives no advice to start the heating long before the return", () => {
      expect(text({ ...full, vacationEnd: "date" })).not.toMatch(/well before/);
    });
    it("gives it without trackers, where the house stays heated", () => {
      expect(text({ ...untracked, planned: LATER })).toContain(t("panel.house.warming"));
    });
    it.each([
      ["whose end nobody waits for, with `arrival`", { vacationEnd: "arrival" }],
      ["while no tracker reports", { trackers: [tracker("not_reporting")] }],
    ] as const)("says nothing of what follows one %s", (_, house) => {
      expect(text({ ...full, planned: LATER, ...house })).toBe(t("panel.house.begins"));
    });
    it.each([
      ["on hold", { ...homeByChange, planned: RUNNING }],
      [
        "past its end",
        {
          mode: "vacation",
          reason: "planned",
          vacationEnd: "arrival",
          planned: { from: NOW - DAY, until: NOW - HOUR },
        },
      ],
    ] as const)("says nothing of one that has begun and is %s", (_, house) => {
      expect(text({ ...empty, ...house })).toBe("");
    });
    it("does not name Away when a trip begins in the warm hours", () => {
      const planned = { from: NOW + HOUR, until: NOW + 5 * HOUR };
      const calendar = { title: "Trip", from: NOW + 8 * HOUR, until: NOW + 90 * HOUR };
      expect(text({ ...empty, planned, vacationEnd: "date" })).toContain(away);
      expect(text({ ...empty, planned, calendar, vacationEnd: "date" })).not.toContain("to Away");
    });
    describe("With nobody home at its end", () => {
      const planned = LATER;
      const house = { ...full, vacationEnd: "date", planned } as const;
      const VACATION = t("house.mode.vacation");
      // It ends at 13:00, so that the warm hours last until 17:00.
      const quiet = { delay_min: 30, quiet_hours: { from: "16:00", to: "23:00" } };
      it("says that Vacation follows with a short time of Away before it", () => {
        expect(text(house, modes({ delay_min: 30 }, 1))).toContain(goes(VACATION));
      });
      it("says that Vacation follows when the quiet hours hold Away back until then", () => {
        expect(text(house, modes(quiet, 8))).toContain(goes(VACATION));
      });
      it("says that Away follows when the quiet hours end before Vacation", () => {
        expect(text(house, modes(quiet, 12))).toContain(away);
      });
      it("counts from the end of the typed dates, not of those they replace", () => {
        const typed = { from: LATER.from, until: LATER.until + 2 * DAY };
        const after = (end: number) => ({ title: "Trip", from: end, until: end + DAY });
        const says = (calendar: ReturnType<typeof after>) =>
          text({ ...house, calendar, planned: typed });
        expect(says(after(typed.until))).not.toContain(away);
        expect(text({ ...house, calendar: after(typed.until) })).toContain(away);
      });
      it("says that Away follows an event that is over before the Away delay", () => {
        const calendar = { title: "Trip", from: LATER.until + 1, until: LATER.until + HOUR / 3 };
        expect(text({ ...house, calendar }, modes({ delay_min: 30 }))).toContain(away);
      });
      it("says that Vacation follows with an event that begins in the quiet hours", () => {
        const start = LATER.until + 5 * HOUR;
        const calendar = { title: "Trip", from: start, until: start + DAY };
        expect(text({ ...house, calendar }, modes(quiet))).toContain(goes(VACATION));
      });
      it("says nothing of it with a trip that the dates overlap, which they replace", () => {
        const calendar = { title: "Trip", from: LATER.until - HOUR, until: LATER.until + DAY };
        expect(text({ ...house, calendar }, modes({ delay_min: 240 }))).toBe(
          t("panel.house.begins"),
        );
      });
      it("says it before there are dates", () => {
        const noDates = { ...full, vacationEnd: "date" } as const;
        expect(text(noDates)).toContain(away);
        expect(text(noDates, modes({ delay_min: 30 }, 1))).toContain(goes(VACATION));
      });
      it("names both without dates when the quiet hours may leave no Away before Vacation", () => {
        const noDates = { ...full, vacationEnd: "date" } as const;
        expect(text(noDates, modes(quiet, 8))).toContain(
          t("panel.house.after_either", { warm: "4 h" }),
        );
        expect(text(noDates, modes(quiet, 12))).toContain(away);
      });
      it("says that Away follows", () => {
        expect(text({ ...full, vacationEnd: "date", planned })).toContain(away);
      });
      it.each([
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

  describe("clearNote", () => {
    const running = { ...empty, mode: "vacation", reason: "planned", planned: RUNNING } as const;
    const text = (house: Partial<HouseView>, seasonsAndModes = modes({ delay_min: 30 })) => {
      const view = { ...state({ ...running, ...house }), seasonsAndModes };
      return clearNote(view, view.houseMode ?? houseView(), clock, t);
    };
    it("says for how long the house is heated once it is cleared, and what gives a warm one", () => {
      expect(text({})).toBe(
        "Nobody is home now. Once the vacation is cleared, the house is heated only until 13:30 " +
          "and then goes to Away. To come home to a warm house, set Home.",
      );
    });
    it("counts the quiet hours, in which no Away starts", () => {
      const quiet = { delay_min: 30, quiet_hours: { from: "13:00", to: "15:00" } };
      expect(text({}, modes(quiet))).toContain("only until 15:00 and then goes to Away");
    });
    it("names Vacation when a trip from the calendar begins next", () => {
      expect(text({ calendar: { title: "Trip", from: NOW, until: NOW + DAY } })).toContain(
        "only until 13:30 and then goes to Vacation",
      );
    });
    it.each([
      ["with somebody home", full],
      ["without trackers", untracked],
      ["before it begins", { mode: "home", reason: "presence", planned: LATER }],
      ["while a mode set by hand decides", held("away")],
      ["while a trip from the calendar runs as well", { calendar: TRIP_RUNS }],
    ] as const)("says nothing %s", (_, house) => {
      expect(text(house as Partial<HouseView>)).toBeUndefined();
    });
    it("says nothing while the Away delay is not known", () => {
      const view = state(running);
      expect(clearNote(view, view.houseMode ?? houseView(), clock, t)).toBeUndefined();
    });
  });

  describe("rangeEffect under a mode set by hand that outlasts the vacation", () => {
    const text = (house: Partial<HouseView>) => {
      const view = state({ planned: LATER, vacationEnd: "either", ...house });
      return rangeEffect(view, view.houseMode ?? houseView(), clock, t) ?? "";
    };
    const byChange = (mode: "away" | "vacation") => ({ ...held(mode), forcedRule: "change" });
    const outlasts = t("panel.house.outlasts", { warm: "4 h" });
    it.each(["away", "vacation"] as const)(
      "says that %s stays until someone comes, and that Auto gives the warm hours",
      (mode) => {
        const says = text({ ...empty, ...byChange(mode) } as Partial<HouseView>);
        const name = t(`house.mode.${mode}`);
        expect(says).toBe(`${t("panel.house.lasts_empty", { mode: name })} ${outlasts}`);
      },
    );
    it("says of a Vacation until Auto that it stays until then", () => {
      const says = text({ ...empty, ...held("vacation") });
      const stays = t("panel.house.lasts_cleared", { mode: t("house.mode.vacation") });
      expect(says).toBe(`${stays} ${outlasts}`);
    });
    it("says nothing of warm hours of a mode until Auto that keeps it from beginning", () => {
      expect(text({ ...empty, ...held("away") })).toBe("");
    });
    it("says nothing of it with `arrival`, where the vacation lasts as long", () => {
      const house = { ...empty, ...byChange("away"), vacationEnd: "arrival" };
      expect(text(house as Partial<HouseView>)).toBe("");
    });
    it("promises nothing while someone near home hides the mode set by hand", () => {
      const house = { ...empty, ...byChange("away"), mode: "home", reason: "near_home" };
      expect(text(house as Partial<HouseView>)).toBe("");
    });
    it.each([
      ["an Away set with people home, which ends as they leave", { ...full, ...byChange("away") }],
      [
        "a Vacation that goes on after its rule ended",
        { ...empty, mode: "vacation", reason: "forced", forced: false },
      ],
    ])("says what follows of %s", (_, house) => {
      expect(text(house as Partial<HouseView>)).toContain("goes to Away");
    });
  });

  describe("eventRule", () => {
    it.each(PAIRS)(
      "says without trackers that a Home lasts through it only if it begins before that ends: %s",
      (_, planned, calendar, __, held) => {
        const view = state({ ...untracked, ...homeByChange, planned, calendar });
        const event = { ...calendar, over: false };
        const says = eventRule(event, view, view.houseMode ?? houseView(), NOW, t);
        expect(says.includes(OVER_THIS)).toBe(held.some((one) => one === "event"));
      },
    );
    it("says nothing of a Home until presence changes with trackers, which ends as they leave", () => {
      const view = state({ ...full, ...homeByChange, calendar: trip(SOON) });
      const event = { ...trip(SOON), over: false };
      expect(eventRule(event, view, view.houseMode ?? houseView(), NOW, t)).toContain(
        t("panel.house.event_starts"),
      );
    });
    it("says of a Home set in an empty house what it does to a trip, and not that the trip starts", () => {
      const view = state({ ...empty, ...homeByChange, calendar: trip(LATER) });
      const event = { ...trip(LATER), over: false };
      const says = eventRule(event, view, view.houseMode ?? houseView(), NOW, t);
      expect(says.startsWith(`${OVER_IF} ${AUTO_NOW}`)).toBe(true);
      expect(says).not.toContain(t("panel.house.event_starts"));
    });
  });

  describe("savedNote", () => {
    const saved = (range: Readonly<{ from: number; until: number }>, house: Partial<HouseView>) =>
      savedNote(range, houseView(house), NOW, t);
    it.each(PAIRS)(
      "says without trackers that a Home lasts through saved dates only if they begin before it ends: %s",
      (_, planned, calendar, __, held) => {
        expect(saved(planned, { ...untracked, ...homeByChange, calendar })).toEqual(
          held.some((one) => one === "range")
            ? { blocked: false, text: `${OVER_THIS} ${AUTO_BEFORE}` }
            : undefined,
        );
      },
    );
    it("says of a mode until Auto that they will not begin", () => {
      expect(saved(LATER, { ...full, ...held("away") })).toEqual({
        blocked: true,
        text: t("panel.house.blocked", { mode: AWAY }),
      });
    });
    it("says of a Home until presence changes what a late departure does", () => {
      expect(saved(LATER, { ...full, ...homeByChange })).toEqual({
        blocked: false,
        text: `${OVER_IF} ${AUTO_BEFORE}`,
      });
    });
    it("says of dates that have begun that such a Home lasts through them", () => {
      expect(saved(RUNNING, { ...full, ...homeByChange })).toEqual({
        blocked: false,
        text: `${t("panel.house.rooms_over")} ${AUTO_BEFORE}`,
      });
    });
    it("speaks of the saved dates to come, not of a trip that runs", () => {
      const house = { ...empty, ...homeByChange, calendar: TRIP_RUNS } as const;
      expect(saved(LATER, house)?.text).toBe(`${OVER_IF} ${AUTO_NOW}`);
    });
    it("says nothing with no mode set by hand", () => {
      expect(saved(LATER, full)).toBeUndefined();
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
    describe("With a Home until presence changes and no trackers", () => {
      const home = { ...untracked, ...homeByChange };
      it.each(PAIRS)(
        "asks only about dates that begin before Home ends: %s",
        (_, range, calendar, __, held) => {
          expect(ask(range, { ...home, calendar }) !== undefined).toBe(
            held.some((one) => one === "range"),
          );
        },
      );
      it("compares the new dates with the event, not those they replace", () => {
        expect(ask(SECOND, { ...home, planned: SOON, calendar: trip(FIRST) })).toBeUndefined();
      });
      it("says what the button and the strip say, that Home lasts through it", () => {
        expect(ask(FIRST, { ...home, calendar: trip(SECOND) })).toBe(
          `${OVER_THIS} ${t("panel.house.ask_anyway")}`,
        );
      });
      it.each([
        ["Away", { ...home, mode: "away" }],
        ["Home until Auto", { ...home, forcedRule: "cleared" }],
      ] as const)("asks about any dates with %s", (_, house) => {
        expect(ask(SECOND, { ...house, calendar: trip(FIRST) })).toBeDefined();
      });
    });
    it("asks nothing more of dates to come under a Home until presence changes", () => {
      expect(ask(LATER, { ...full, ...homeByChange })).toBeUndefined();
    });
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
      it("asks it without trackers of an Away until presence changes too", () => {
        expect(ask(LATER, { ...untracked, ...homeByChange, mode: "away" })).toContain(
          t("panel.house.ask_blocked", { mode: AWAY }),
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
      it("says of Away that a planned vacation has no effect until then", () => {
        const view = { ...state({ ...full, ...held("away"), planned: LATER }), ...names };
        expect(roomsNote(view, "en", NOW, t)).toBe(
          `${t("panel.house.rooms_held", { names: "Ada", mode: AWAY })} ${t("panel.house.lasts_blocks")}`,
        );
      });
      it("says nothing of that of a Vacation", () => {
        const view = { ...state({ ...full, ...held("vacation"), planned: LATER }), ...names };
        expect(roomsNote(view, "en", NOW, t)).not.toContain(t("panel.house.lasts_blocks"));
      });
      it("says nothing with nobody home", () => {
        expect(note({ ...empty, ...held("away") })).toBeUndefined();
      });
      it("says nothing of one until presence changes", () => {
        expect(note({ ...full, ...held("away"), forcedRule: "change" })).toBeUndefined();
      });
    });
    describe("With Home until presence changes", () => {
      it("says from a day before what a late departure does, and the way out", () => {
        expect(note({ ...full, ...homeByChange, planned: SOON })).toBe(
          `${t("panel.house.coming", { at: "14:00" })} ${OVER_IF} ${AUTO_BEFORE}`,
        );
      });
      it("says nothing of a later one", () => {
        expect(note({ ...full, ...homeByChange, planned: LATER })).toBeUndefined();
      });
      it("says of an Away that the vacation does not begin while that lasts", () => {
        expect(note({ ...full, ...homeByChange, mode: "away", planned: SOON })).toBe(
          `${t("panel.house.coming", { at: "14:00" })} ${t("panel.house.coming_unless", { mode: AWAY })}`,
        );
      });
      it("says over a range that runs that the empty house is heated, and the way out", () => {
        expect(note({ ...empty, ...homeByChange, vacationEnd: "date", planned: RUNNING })).toBe(
          `${t("panel.house.rooms_over")} ${AUTO_NOW}`,
        );
      });
      it("names the departure over a range that runs with somebody home", () => {
        expect(note({ ...full, ...homeByChange, vacationEnd: "date", planned: RUNNING })).toBe(
          `${t("panel.house.rooms_over")} ${AUTO_BEFORE}`,
        );
      });
      it("says over a trip that has begun that the house is heated, and not for how long", () => {
        expect(note({ ...empty, ...homeByChange, calendar: TRIP_RUNS })).toBe(
          `${t("panel.house.rooms_over_event")} ${AUTO_NOW}`,
        );
        expect(t("panel.house.rooms_over_event")).not.toMatch(/last|until|through/);
      });
      it("says in an empty house from a day before what it does to a trip, and the way out", () => {
        expect(note({ ...empty, ...homeByChange, calendar: trip(SOON) })).toBe(
          `${t("panel.house.coming", { at: "14:00" })} ${OVER_IF} ${AUTO_NOW}`,
        );
      });
      it("says nothing of a later trip", () => {
        expect(note({ ...empty, ...homeByChange, calendar: trip(LATER) })).toBeUndefined();
      });
      it("says nothing of a trip with people home, as Home ends before that begins", () => {
        expect(note({ ...full, ...homeByChange, calendar: trip(SOON) })).toBeUndefined();
      });
    });
    describe("With Home until presence changes and no trackers", () => {
      const home = { ...untracked, ...homeByChange };
      const coming = `${t("panel.house.coming", { at: "21:00" })} ${t("panel.house.coming_home")}`;
      it.each([
        ["a trip", SECOND, trip(FIRST)],
        ["a range", FIRST, trip(SECOND)],
      ] as const)(
        "says until when the house is heated over %s, and that the next one begins",
        (_, planned, calendar) => {
          expect(note({ ...home, planned, calendar })).toBe(
            `${t("panel.house.lasts_vacation", { until: "17 Dec 19:00" })} ${AUTO_BEFORE} ${coming}`,
          );
        },
      );
      it("announces no later one than within a day", () => {
        expect(note({ ...home, planned: FIRST, calendar: trip(LATER) })).toBe(
          `${t("panel.house.lasts_vacation", { until: "17 Dec 19:00" })} ${AUTO_BEFORE}`,
        );
      });
      it("names the end of the later of two without a gap", () => {
        const planned = from(FIRST.until);
        expect(note({ ...home, planned, calendar: trip(FIRST) })).toBe(
          `${t("panel.house.lasts_vacation", { until: "17 Dec 23:00" })} ${AUTO_BEFORE}`,
        );
      });
      it("says it of one however far it is, as nobody's departure ends that Home", () => {
        expect(note({ ...home, planned: LATER })).toBe(
          `${t("panel.house.lasts_vacation", { until: "20 Dec 13:00" })} ${AUTO_BEFORE}`,
        );
      });
      it("names no departure once it has begun", () => {
        expect(note({ ...home, planned: RUNNING })).toBe(
          `${t("panel.house.lasts_vacation", { until })} ${AUTO_NOW}`,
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

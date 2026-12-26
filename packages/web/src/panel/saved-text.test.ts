import type { StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { houseView, problemView, scheduleView, stateView } from "../../test/builders.ts";
import { savedText, savedWarns, showsWarned } from "./saved-text.ts";
import type { Saved } from "./saved-text.ts";
import type { PanelSnapshot } from "./store.ts";

const en = DICTIONARIES.en;

const snapshot = (over: Partial<StateView> = {}): PanelSnapshot => ({
  state: stateView({ schedules: [scheduleView({ id: "work", name: "Work" })], ...over }),
  me: { role: "admin" },
  status: "live",
  language: "en",
  roomsView: "cards",
  nowMs: 0,
  startError: undefined,
  errors: new Map(),
  entities: new Map(),
  areas: undefined,
  notifyServices: undefined,
});

const saved = { kind: "schedule", scheduleId: "work" } as const;

describe("saved-text", () => {
  describe("savedText", () => {
    describe("With a saved schedule", () => {
      it("names the schedule", () => {
        expect(savedText(saved, snapshot())).toBe("Saved · schedule “Work”");
      });
    });
    describe("With a new, renamed, duplicated, assigned, default or deleted schedule", () => {
      it.each([
        ["new", "Saved · new schedule “Guests”"],
        ["rename", "Saved · schedule renamed to “Guests”"],
        ["duplicate", "Saved · copy “Guests”"],
        ["assign", "Saved · rooms of schedule “Guests”"],
        ["default", "Saved · “Guests” as the default schedule"],
        ["delete", "Saved · schedule “Guests” deleted"],
      ] as const)("says which was done, with the schedule's name (%s)", (action, text) => {
        // The state of that moment may not hold the schedule yet, or no longer.
        const done = { kind: "schedule_action", action, name: "Guests", moved: false } as const;
        expect(savedText(done, snapshot())).toBe(text);
      });
      it("says that nothing was sent yet only when a room moved", () => {
        const text = (moved: boolean) =>
          savedText(
            { kind: "schedule_action", action: "default", name: "Guests", moved },
            snapshot({ held: true }),
          );
        expect(text(true)).toContain(en["panel.saved.unsent"]);
        expect(text(false)).not.toContain(en["panel.saved.unsent"]);
      });
    });
    describe("With a season, or either settings page", () => {
      it.each([
        [{ kind: "season", season: "winter" }, "Saved · Season: Winter"],
        [{ kind: "season", season: "auto" }, "Saved · Season: Auto"],
        [{ kind: "modes" }, "Saved · settings of Seasons and modes"],
        [{ kind: "house_settings" }, "Saved · House settings"],
      ] as const)("names it (%o)", (done, text) => {
        expect(savedText(done, snapshot())).toBe(text);
      });
    });
    describe("With the settings of Seasons and modes while a choice beside them is open", () => {
      it("says that the choice is not saved yet", () => {
        expect(savedText({ kind: "modes" }, snapshot(), true)).toBe(
          `Saved · settings of Seasons and modes. ${en["panel.saved.choice_open"]}`,
        );
      });
    });
    describe("With a house mode", () => {
      const text = (done: Saved, tracked = true) =>
        savedText(done, snapshot({ houseMode: houseView({ tracked }) }));
      it.each([
        ["change", "panel.house.lasts_home"],
        ["cleared", "panel.house.lasts_cleared_home"],
      ] as const)("names it and its end (%s)", (until, end) => {
        expect(text({ kind: "house_mode", mode: "home", until })).toBe(
          `Saved · House mode: Home. ${en[end]}`,
        );
      });
      it("says of Home saved shortly before a vacation that it can last through that", () => {
        const planned = { from: snapshot().nowMs + 3_600_000, until: snapshot().nowMs + 9e7 };
        expect(
          savedText(
            { kind: "house_mode", mode: "home", until: "change" },
            snapshot({ houseMode: houseView({ planned }) }),
          ),
        ).toBe(`Saved · House mode: Home. ${en["panel.house.lasts_home_soon"]}`);
      });
      it("names no end of Auto", () => {
        expect(text({ kind: "house_mode", mode: "auto" })).toBe("Saved · House mode: Auto");
      });
      it("says once that nothing was sent yet", () => {
        const held = snapshot({ held: true, houseMode: houseView() });
        expect(savedText({ kind: "house_mode", mode: "home", until: "change" }, held)).toBe(
          `Saved · House mode: Home. ${en["panel.house.lasts_home"]} ${en["panel.saved.unsent"]}`,
        );
      });
    });
    describe("With a range by hand", () => {
      /** 13:00 in the house zone on 17 December 2026. */
      const nowMs = Date.UTC(2026, 11, 17, 12);
      const typed = {
        kind: "vacation",
        from: "2026-01-10T09:00:00.000Z",
        until: "2027-01-20T17:00:00.000Z",
      } as const;
      const text = (planned?: Readonly<{ from: number; until: number }>, done: Saved = typed) =>
        savedText(done, {
          ...snapshot({ houseMode: houseView(planned === undefined ? {} : { planned }) }),
          nowMs,
        });
      it("names the dates the server saved, with their years when they differ", () => {
        expect(text({ from: nowMs + 2000, until: Date.UTC(2027, 0, 20, 17) })).toBe(
          "Saved · Planned vacation: 17 Dec 2026 13:00 – 20 Jan 2027 18:00",
        );
      });
      const earlier = { from: Date.UTC(2027, 0, 10, 9), until: Date.UTC(2027, 0, 20, 17) };
      it.each([
        ["none", undefined, typed],
        ["another start", earlier, typed],
        ["another end", { from: nowMs, until: Date.UTC(2027, 0, 9) }, typed],
        ["an earlier start", earlier, { ...typed, from: "2027-01-12T09:00:00.000Z" }],
      ] as const)("names no dates while the state has %s", (_, planned, saved) => {
        expect(text(planned, saved)).toBe("Saved · Planned vacation");
      });
      it("says under Home until Auto that it will not begin, and does not read as if all were well", () => {
        const forced = {
          mode: "home",
          reason: "forced",
          forced: true,
          forcedRule: "cleared",
        } as const;
        const planned = { from: nowMs + 2000, until: Date.UTC(2027, 0, 20, 17) };
        const saved = savedText(typed, {
          ...snapshot({ houseMode: houseView({ ...forced, planned }) }),
          nowMs,
        });
        expect(saved).toBe(
          `${en["panel.saved.blocked"].replace("{what}", "Planned vacation: 17 Dec 2026 13:00 – 20 Jan 2027 18:00")}. ${en["panel.house.blocked"].replace("{mode}", "Home")}`,
        );
      });
      it("says under Home until presence changes what a late departure does, and the way out", () => {
        const forced = {
          mode: "home",
          reason: "forced",
          forced: true,
          forcedRule: "change",
        } as const;
        const later = { ...typed, from: "2027-01-10T09:00:00.000Z" } as const;
        const saved = savedText(later, {
          ...snapshot({ houseMode: houseView({ ...forced, planned: earlier }) }),
          nowMs,
        });
        expect(saved).toBe(
          `Saved · Planned vacation: 10 Jan 2027 10:00 – 20 Jan 2027 18:00. ${en["panel.house.over_if"]} ${en["panel.house.auto_before"]}`,
        );
      });
      it("keeps the start of one that runs, which the server keeps", () => {
        const from = Date.UTC(2026, 11, 15, 9);
        expect(text({ from, until: Date.UTC(2027, 0, 20, 17) })).toContain("15 Dec 2026 10:00");
      });
    });
    describe("With a range by hand cleared", () => {
      it("does not say that no vacation is planned, as the calendar may plan one", () => {
        expect(savedText({ kind: "vacation_cleared" }, snapshot())).toBe(
          "Saved · vacation dates cleared",
        );
      });
    });
    describe("With an event of the calendar ignored", () => {
      const ignored = (running: boolean) =>
        ({
          kind: "event_ignored",
          event: { title: "Vacation in Rome", from: 0 },
          running,
        }) as const;
      it("says so, without its title", () => {
        expect(savedText(ignored(true), snapshot())).toBe("Saved · calendar event ignored");
      });
      it("says that nothing was sent yet only when its Vacation ran", () => {
        const text = (running: boolean) => savedText(ignored(running), snapshot({ held: true }));
        expect(text(true)).toContain(en["panel.saved.unsent"]);
        expect(text(false)).not.toContain(en["panel.saved.unsent"]);
      });
    });
    describe("a saved change while store_write_failed names the state", () => {
      const failed = (store: string) =>
        snapshot({
          problems: [
            problemView({
              kind: "store_write_failed",
              subject: { kind: "system", id: "heatmaster" },
              data: { store },
            }),
          ],
        });
      it.each([
        [{ kind: "override", roomId: "living", request: { target: 22 } }],
        [{ kind: "off", roomId: "living", request: {} }],
        [{ kind: "resume", roomId: "living" }],
        [{ kind: "season", season: "winter" }],
        [{ kind: "house_mode", mode: "auto" }],
        [{ kind: "event_ignored", event: { title: "Vacation in Rome", from: 0 }, running: true }],
      ] as const)("says that the change is in force but is lost in a restart (%o)", (done) => {
        const text = savedText(done, failed("state"));
        expect(text).toContain(en["panel.saved.lost_on_restart"]);
        expect(text).not.toContain("Saved");
      });
      it.each(["en", "ru"] as const)(
        "says of cleared dates that the vacation may come back and cool the rooms (%s)",
        (language) => {
          const words = DICTIONARIES[language];
          expect(savedText({ kind: "vacation_cleared" }, { ...failed("state"), language })).toBe(
            `${words["panel.saved.kept"].replace("{what}", words["panel.saved.vacation_cleared"])}. ${words["panel.saved.cleared_lost_on_restart"]}`,
          );
        },
      );
      const dates = {
        kind: "vacation",
        from: new Date(3_600_000).toISOString(),
        until: new Date(9e7).toISOString(),
      } as const;
      it.each(["en", "ru"] as const)(
        "says of planned dates that they are lost in a restart, not that they are in force (%s)",
        (language) => {
          const words = DICTIONARIES[language];
          expect(savedText(dates, { ...failed("state"), language })).toBe(
            `${words["panel.saved.kept"].replace("{what}", words["panel.house.vacation_range"])}. ${words["panel.saved.dates_lost_on_restart"]}`,
          );
        },
      );
      it.each(["en", "ru"] as const)(
        "says of blocked dates that they are accepted and will not begin yet (%s)",
        (language) => {
          const words = DICTIONARIES[language];
          const forced = {
            mode: "home",
            reason: "forced",
            forced: true,
            forcedRule: "cleared",
          } as const;
          const { problems } = failed("state").state ?? {};
          const text = savedText(dates, {
            ...snapshot({ ...(problems && { problems }), houseMode: houseView(forced) }),
            language,
          });
          expect(text).toBe(
            `${words["panel.saved.kept_blocked"].replace("{what}", words["panel.house.vacation_range"])}. ${words["panel.house.blocked"].replace("{mode}", words["house.mode.home"])} ${words["panel.saved.dates_lost_on_restart"]}`,
          );
        },
      );
      it.each([
        [saved, "state"],
        [{ kind: "modes" }, "state"],
        [{ kind: "season", season: "winter" }, "ledger"],
      ] as const)("does not say so of what is stored elsewhere (%o, %s)", (done, store) => {
        expect(savedText(done, failed(store))).toMatch(/^Saved · [^.]*$/);
      });
    });
    describe("With writes held or the transport down", () => {
      it("says that it is saved and not sent yet", () => {
        for (const over of [{ held: true }, { links: { z2m: false } }]) {
          const text = savedText(saved, snapshot(over));
          expect(text).toContain("Saved · schedule “Work”");
          expect(text).toContain(en["panel.saved.unsent"]);
        }
      });
    });
  });

  describe("savedWarns", () => {
    const { nowMs } = snapshot();
    const planned = { from: nowMs + 3_600_000, until: nowMs + 9e7 };
    const dates: Saved = {
      kind: "vacation",
      from: new Date(planned.from).toISOString(),
      until: new Date(planned.until).toISOString(),
    };
    const forced = (mode: "home" | "away", forcedRule: "change" | "cleared") =>
      ({ mode, reason: "forced", forced: true, forcedRule }) as const;
    const warns = (done: Saved, house: Parameters<typeof houseView>[0]) =>
      savedWarns(done, snapshot({ houseMode: houseView(house) }));
    it.each([
      ["Home until Auto", forced("home", "cleared")],
      ["Away until Auto", forced("away", "cleared")],
      ["Home until presence changes", forced("home", "change")],
    ] as const)("is so of saved dates under %s", (_, house) => {
      expect(warns(dates, house)).toBe(true);
    });
    it.each([
      ["no mode set by hand", {}],
      ["an Away that ends as they leave", forced("away", "change")],
    ] as const)("is not so of saved dates with %s", (_, house) => {
      expect(warns(dates, house)).toBe(false);
    });
    it.each([
      ["Home until Auto", "home", "cleared"],
      ["Away until Auto", "away", "cleared"],
      ["Home until presence changes", "home", "change"],
    ] as const)("is so of %s saved before a vacation", (_, mode, until) => {
      expect(warns({ kind: "house_mode", mode, until }, { planned })).toBe(true);
    });
    it.each([
      ["Away until presence changes", { mode: "away", until: "change" }, { planned }],
      ["Vacation until Auto", { mode: "vacation", until: "cleared" }, { planned }],
      ["Auto", { mode: "auto" }, { planned }],
      ["Home with no vacation planned", { mode: "home", until: "cleared" }, {}],
    ] as const)("is not so of %s", (_, request, house) => {
      expect(warns({ kind: "house_mode", ...request }, house)).toBe(false);
    });
    it("is so of an Away without trackers, which nothing ends before Auto", () => {
      const away = { kind: "house_mode", mode: "away", until: "cleared" } as const;
      expect(warns(away, { tracked: false, trackers: [], planned })).toBe(true);
    });
    it("is not so of what has nothing to do with a vacation", () => {
      expect(warns({ kind: "stop" }, { ...forced("home", "cleared"), planned })).toBe(false);
    });
  });

  describe("showsWarned", () => {
    const home: Saved = { kind: "house_mode", mode: "home", until: "cleared" };
    const forced = { mode: "home", reason: "forced", forced: true, forcedRule: "cleared" } as const;
    const shows = (house: Parameters<typeof houseView>[0]) =>
      showsWarned(home, snapshot({ houseMode: houseView(house) }));
    it("is so of the saved mode with the saved length", () => {
      expect(shows(forced)).toBe(true);
    });
    it.each([
      ["another mode", { ...forced, mode: "away" }],
      ["another length", { ...forced, forcedRule: "change" }],
      ["the same mode not set by hand", { mode: "home", reason: "presence" }],
    ] as const)("is not so of %s", (_, house) => {
      expect(shows(house)).toBe(false);
    });
  });
});

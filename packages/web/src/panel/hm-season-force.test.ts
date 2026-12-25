import type { ApiError, SeasonChoice, SeasonView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { apiError, roomView, scheduleView, seasonView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { SETTINGS_SAMPLE } from "../../test/settings-sample.ts";
import { translator } from "../i18n.ts";
import "./hm-season-force.ts";
import { deepActive } from "./modal.ts";

const t = translator("en");
/** 13:00 in the house zone (UTC+1 in December). */
const NOW = Date.UTC(2026, 11, 17, 12);
/** The first instant of 15 May 2027 in the house zone (UTC+2). */
const MAY = Date.UTC(2027, 4, 14, 22);

const { seasons, season_off, house_modes } = SETTINGS_SAMPLE.settings;
/** Winter from 1 November, Summer from 15 May. */
const SETTINGS = { seasons, season_off, house_modes } as StateView["seasonsAndModes"] & object;

const winter = (over: Partial<SeasonView> = {}): SeasonView =>
  seasonView({ nextChange: { at: MAY, season: "summer" }, ...over });

const state = (season: SeasonView | undefined, over: Partial<StateView> = {}): StateView =>
  stateView({
    seasonsAndModes: SETTINGS,
    ...(season === undefined ? {} : { season }),
    ...over,
  });

type Force = HTMLElementTagNameMap["hm-season-force"];

afterEach(() => {
  document.body.replaceChildren();
});

async function mount(over: Partial<Force> = {}, yes = true) {
  const element = document.createElement("hm-season-force");
  Object.assign(element, { state: state(winter()), nowMs: NOW }, over);
  const sent: SeasonChoice[] = [];
  const questions: string[] = [];
  element.addEventListener("hm-confirm", ({ detail }) => {
    questions.push(detail.question);
    if (yes) detail.confirmed();
  });
  element.addEventListener("hm-set-season", ({ detail }) => {
    sent.push(detail.season);
    element.busy = true;
  });
  document.body.append(element);
  await settled(element);
  const button = (season: SeasonChoice) =>
    find(element, `button[data-season="${season}"]`) as HTMLButtonElement;
  const saveButton = () => find(element, ".save") as HTMLButtonElement;
  const set = async (more: Partial<Force>) => {
    Object.assign(element, more);
    await settled(element);
  };
  const press = async (one: HTMLElement) => {
    one.focus();
    one.click();
    await settled(element);
  };
  return {
    element,
    sent,
    questions,
    set,
    button,
    saveButton,
    choose: (season: SeasonChoice) => press(button(season)),
    save: () => press(saveButton()),
    pressed: () => findAll(element, 'button[aria-pressed="true"]').map((one) => one.dataset.season),
    hint: () => deepText(find(element, ".hint")),
    effect: () => maybe(element, ".effect"),
    now: () => deepText(find(element, ".now-season")),
    /** The server took the call. */
    accept: (season: SeasonChoice) => set({ busy: false, saved: { kind: "season", season } }),
    refuse: (error: ApiError) => set({ busy: false, error }),
  };
}

describe("hm-season-force", () => {
  describe("the season now", () => {
    describe("With a single date", () => {
      it("says that no other season comes", async () => {
        const { now } = await mount({ state: state(seasonView()) });
        expect(now()).toBe("It is Winter now, by its dates. No other season has a date.");
      });
    });
    describe("With a forced season whose end is not known", () => {
      it("names no end", async () => {
        const { now } = await mount({ state: state(winter({ forced: true })) });
        expect(now()).toBe("Winter is set by hand. Choose Auto to end it.");
      });
    });
    describe("With no season known", () => {
      it("says so, and marks no choice", async () => {
        const { now, pressed } = await mount({ state: state(undefined) });
        expect(now()).toBe("The season is not known now.");
        expect(pressed()).toEqual([]);
      });
    });
    describe("In Russian", () => {
      it("says it with the date as it stands in a sentence", async () => {
        const { now } = await mount({ language: "ru" });
        expect(now()).toBe(
          "Сейчас сезон «Зима», он определён по датам. Следующий сезон: «Лето», начало 15 мая 2027 года.",
        );
      });
    });
  });

  describe("choose", () => {
    describe("With nothing chosen", () => {
      it("marks what is in force, and there is nothing to save", async () => {
        const { pressed, saveButton, hint } = await mount();
        expect(pressed()).toEqual(["auto"]);
        expect(saveButton().disabled).toBe(true);
        expect(hint()).toBe(t("panel.force.hint"));
      });
    });
    describe("With a season chosen", () => {
      it("sends nothing before Save", async () => {
        const { choose, sent, pressed, save } = await mount();
        await choose("summer");
        expect([sent, pressed()]).toEqual([[], ["summer"]]);
        await save();
        expect(sent).toEqual(["summer"]);
      });
      it("names the end by the dates that are saved, in the house's zone", async () => {
        const { choose, hint, set } = await mount();
        await choose("summer");
        expect(hint()).toContain("It lasts until 15 May 2027;");
        // 23:30 UTC on 14 May is the 15th in the house, so its own date is over.
        await set({ nowMs: Date.UTC(2027, 4, 14, 23, 30) });
        expect(hint()).toContain("It lasts until 1 November;");
      });
      it("names the year of an end that is not in this one", async () => {
        const one = {
          ...SETTINGS,
          seasons: { ...seasons, starts: [{ from: "12-24", season: "winter" }] },
        };
        const { choose, hint, set, now } = await mount({
          state: state(winter(), { seasonsAndModes: one as typeof SETTINGS }),
          nowMs: Date.UTC(2026, 11, 24, 12),
        });
        await choose("summer");
        expect(hint()).toContain("It lasts until 24 December 2027;");
        // 23:30 UTC on New Year's Eve is the next year in the house.
        await set({ nowMs: Date.UTC(2026, 11, 31, 23, 30) });
        expect(hint()).toContain("It lasts until 24 December;");
        await set({
          nowMs: NOW,
          state: state(winter({ forced: true, forcedUntil: Date.UTC(2027, 11, 23, 23) })),
        });
        expect(now()).toContain("is set by hand until 24 December 2027.");
        await set({ language: "ru" });
        expect(now()).toContain("задан вручную до 24 декабря 2027 года.");
      });
    });
    describe("With the dates not known", () => {
      it("says that it lasts until the next one", async () => {
        const { choose, hint } = await mount({ state: stateView({ season: winter() }) });
        await choose("summer");
        expect(hint()).toBe(t("panel.force.hint_season_open", { season: t("season.summer") }));
      });
    });
    describe("With what is in force chosen again", () => {
      it("leaves nothing to save", async () => {
        const { choose, saveButton } = await mount();
        await choose("summer");
        await choose("auto");
        expect(saveButton().disabled).toBe(true);
      });
    });
    describe("With a state message", () => {
      it("keeps the choice", async () => {
        const { choose, set, pressed } = await mount();
        await choose("summer");
        await set({ state: state(winter()) });
        expect(pressed()).toEqual(["summer"]);
      });
      it("drops it once the season is that one", async () => {
        const { choose, set, saveButton, pressed } = await mount();
        await choose("summer");
        await set({ state: state(seasonView({ season: "summer", forced: true })) });
        expect(pressed()).toEqual(["summer"]);
        expect(saveButton().disabled).toBe(true);
        await set({ state: state(winter()) });
        expect(pressed()).toEqual(["auto"]);
      });
    });
  });

  describe("a season in which rooms are not heated", () => {
    const rooms = [roomView({ scheduleId: "home" })];
    const heated = state(winter(), { rooms, schedules: [scheduleView()] });
    const off = t("panel.force.off_house", {
      season: t("season.summer"),
      date: "15 May 2027",
    });
    it("says before Save that heating goes off, and until when, in normal text", async () => {
      const { choose, effect } = await mount({ state: heated });
      expect(effect()).toBeUndefined();
      await choose("summer");
      const shown = effect();
      expect(shown?.textContent.trim()).toBe(off);
      expect(shown?.matches(".muted")).toBe(false);
    });
    it("asks before it is saved", async () => {
      const { choose, questions, save, sent } = await mount({ state: heated });
      await choose("summer");
      await save();
      expect(questions).toEqual([`${off} ${t("panel.force.ask")}`]);
      expect(sent).toEqual(["summer"]);
    });
    it("sends nothing and keeps the choice when the person says no", async () => {
      const { choose, pressed, save, saveButton, sent } = await mount({ state: heated }, false);
      await choose("summer");
      await save();
      expect(sent).toEqual([]);
      expect(pressed()).toEqual(["summer"]);
      expect(saveButton().disabled).toBe(false);
    });
    it("asks nothing when no room goes off", async () => {
      const { choose, questions, save, sent } = await mount({ state: heated });
      await choose("autumn_spring");
      await save();
      expect(questions).toEqual([]);
      expect(sent).toEqual(["autumn_spring"]);
    });
    it("asks also when Auto brings such a season by its dates", async () => {
      // The 17th of June is in Summer, and Winter is set by hand.
      const { choose, effect, questions, save } = await mount({
        state: state(winter({ forced: true }), { rooms, schedules: [scheduleView()] }),
        nowMs: Date.UTC(2027, 5, 17, 12),
      });
      await choose("auto");
      expect(effect()?.textContent).toContain(
        t("panel.force.off_house", { season: t("season.summer"), date: "1 November" }),
      );
      await save();
      expect(questions).toHaveLength(1);
    });
  });

  describe("save", () => {
    describe("With the call accepted", () => {
      it("shows the season chosen until the state has it, and gives the focus to it", async () => {
        const { choose, save, accept, pressed, saveButton, button } = await mount();
        await choose("summer");
        await save();
        expect(saveButton().disabled).toBe(true);
        await accept("summer");
        expect(pressed()).toEqual(["summer"]);
        expect(saveButton().disabled).toBe(true);
        expect(deepActive(document)).toBe(button("summer"));
      });
    });
    describe("With another choice made while the call is out", () => {
      it("keeps it, to be saved next", async () => {
        const { choose, save, accept, pressed, sent, set } = await mount();
        await choose("summer");
        await save();
        await choose("winter");
        await accept("summer");
        await set({ state: state(seasonView({ season: "summer", forced: true })) });
        expect(pressed()).toEqual(["winter"]);
        await save();
        expect(sent).toEqual(["summer", "winter"]);
      });
      it("says what saving it does, also when it is in force", async () => {
        const { choose, save, hint } = await mount();
        await choose("summer");
        await save();
        await choose("auto");
        expect(hint()).toBe(t("panel.force.hint_auto"));
      });
      it("keeps also one that is in force until the call is answered", async () => {
        const { choose, save, accept, saveButton, sent } = await mount();
        await choose("summer");
        await save();
        await choose("auto");
        await accept("summer");
        expect(saveButton().disabled).toBe(false);
        await save();
        expect(sent).toEqual(["summer", "auto"]);
      });
    });
    describe("With the call refused", () => {
      it("says why, and keeps the choice", async () => {
        const { element, choose, save, refuse, pressed, saveButton } = await mount();
        await choose("summer");
        await save();
        await refuse(apiError("config_unreadable"));
        expect(deepText(find(element, "[role=alert]"))).toBe(t("error.config_unreadable"));
        expect(pressed()).toEqual(["summer"]);
        expect(saveButton().disabled).toBe(false);
        expect(deepActive(document)).toBe(saveButton());
      });
    });
    describe("With a call accepted before the element was there", () => {
      it("passes it over", async () => {
        const { pressed } = await mount({ saved: { kind: "season", season: "summer" } });
        expect(pressed()).toEqual(["auto"]);
      });
    });
    describe("With no error", () => {
      it("shows none", async () => {
        const { element } = await mount();
        expect(maybe(element, "[role=alert]")).toBeUndefined();
      });
    });
  });
});

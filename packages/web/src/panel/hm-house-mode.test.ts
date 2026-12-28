import type { ApiError, HouseView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toLocalField } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { apiError, houseView, roomView, scheduleView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { actionErrorText } from "../render.ts";
import "./hm-house-mode.ts";
import { deepActive } from "./modal.ts";
import type { PanelEvents } from "./panel-events.ts";
import type { Saved } from "./saved-text.ts";
import type { ActionKey } from "./store.ts";

const t = translator("en");
const ZONE = "Europe/Amsterdam";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 13:00 in the house zone (UTC+1 in December). */
const NOW = Date.UTC(2026, 11, 17, 12);

/** 20 to 27 December by hand, and what its fields show. */
const RANGE = { from: Date.UTC(2026, 11, 20, 9), until: Date.UTC(2026, 11, 27, 15) };
const RANGE_FIELDS = ["2026-12-20T10:00", "2026-12-27T16:00"];
const OTHER_FIELDS = ["2027-01-05T10:00", "2027-01-09T16:00"];
const EMPTY = ["", ""];
/** A range that runs now. */
const RUNNING = { from: NOW - DAY, until: NOW + 3 * DAY };
/** A range whose end is over. */
const OVER = { from: NOW - 5 * DAY, until: NOW - HOUR };

const EVENT = {
  title: "Vacation in Rome",
  from: Date.UTC(2026, 11, 22, 23),
  until: Date.UTC(2027, 0, 2, 23),
};
const NEXT_EVENT = { title: "Vacation at the sea", from: EVENT.until, until: EVENT.until + DAY };
/** An event whose Vacation runs since yesterday. */
const STARTED = {
  title: EVENT.title,
  from: NOW - 2 * DAY,
  until: NOW + 4 * DAY,
  startedAt: NOW - DAY,
};
const seen = ({ title, from }: Readonly<{ title: string; from: number }>) => ({ title, from });

/** A tracker makes the house tracked, and here it is where the test says. */
const tracker = (status: "home" | "near" | "away") =>
  ({ ref: "ha:person.ada", status, countsHome: status === "home" }) as const;
/** No tracker says where it is: the house cannot see anyone. */
const unseen = {
  trackers: [
    { ref: "ha:person.ada", status: "not_reporting" },
    { ref: "ha:person.bob", status: "missing" },
  ],
} as const;
const tracked = { tracked: true, trackers: [tracker("away")] } as const;
/** A range by hand that runs with Ada at home. */
const atHome = {
  mode: "vacation",
  reason: "planned",
  planned: RUNNING,
  trackers: [tracker("home")],
} as const;
const NAMES = {
  settingNames: { "ha:person.ada": "Ada", "ha:input_boolean.guests": "Guests" },
} as const;
const untracked = { tracked: false, trackers: [], reason: "untracked" } as const;

/** The settings as the state shows them, as far as a text here needs them. */
const settingsWith = (
  delay: number,
  calendar?: string,
  forced_until: "change" | "cleared" = "change",
) =>
  ({
    seasons: {},
    season_off: {},
    house_modes: { away: { delay_min: delay }, vacation: { calendar }, forced_until },
  }) as unknown as StateView["seasonsAndModes"] & object;

/** Two rooms that follow the house, with Away at 17° and Vacation at 8°. */
const WARM_HOUSE = {
  ...NAMES,
  rooms: ["living", "hall"].map((roomId) =>
    roomView({ roomId, scheduleId: "home", houseModes: "follow" }),
  ),
  schedules: [scheduleView()],
  seasonsAndModes: {
    seasons: {},
    season_off: {},
    house_modes: { away: { delay_min: 30, target: 17 }, vacation: { target: 8 } },
  } as unknown as StateView["seasonsAndModes"] & object,
};

const mounted: HTMLElement[] = [];

afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
});

/** The element on its own, with what `hm-app` does for it: one call at a time, and its answer. */
async function mount(
  house: Partial<HouseView> = {},
  options: Readonly<{
    language?: Language;
    yes?: boolean;
    timeZone?: string;
    /** What else the state has. */
    view?: Partial<StateView>;
  }> = {},
) {
  const element = document.createElement("hm-house-mode");
  const state = (over: Partial<HouseView>): StateView =>
    stateView({
      timeZone: options.timeZone ?? ZONE,
      ...options.view,
      houseMode: houseView({ ...tracked, ...over }),
    });
  element.state = state(house);
  element.language = options.language ?? "en";
  element.nowMs = NOW;
  element.clock = () => NOW;
  const done = vi.fn();
  const questions: string[] = [];
  const sent: [string, unknown][] = [];
  element.addEventListener("hm-house-mode-done", done);
  element.addEventListener("hm-confirm", (event) => {
    questions.push(event.detail.question);
    if (options.yes ?? true) event.detail.confirmed();
  });
  const calls = [
    "hm-set-house-mode",
    "hm-set-vacation",
    "hm-clear-vacation",
    "hm-ignore-event",
  ] as const;
  for (const name of calls) {
    element.addEventListener(name, (event: CustomEvent<PanelEvents[typeof name]>) => {
      sent.push([name, event.detail]);
      element.busy = true;
    });
  }
  document.body.append(element);
  mounted.push(element);
  await settled(element);
  const field = (name: "from" | "until") =>
    find(element, `input.vacation-${name}`) as HTMLInputElement;
  return {
    element,
    done,
    questions,
    sent,
    button: (selector: string) => find(element, selector) as HTMLButtonElement,
    press: async (selector: string) => {
      find(element, selector).focus();
      find(element, selector).click();
      await settled(element);
    },
    type: async (fields: readonly string[]) => {
      for (const [i, name] of (["from", "until"] as const).entries()) {
        field(name).value = fields[i] ?? "";
        field(name).dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      }
      await settled(element);
    },
    fields: () => [field("from").value, field("until").value],
    /**
     * The person has typed only a part of the date: as Chromium shows it, the field has no value, says
     * so in its validity, and tells nobody by an `input` event. Whatever is written to it, also
     * nothing, takes the place of that part. Returns what is written to it.
     */
    halfTyped: (name: "from" | "until") => {
      const input = field(name);
      const written: string[] = [];
      Object.defineProperty(input, "validity", {
        configurable: true,
        get: () => ({ badInput: written.length === 0, valid: written.length > 0 }),
      });
      Object.defineProperty(input, "value", {
        configurable: true,
        get: () => written.at(-1) ?? "",
        set: (value: string) => written.push(value),
      });
      return written;
    },
    chosen: () =>
      findAll(element, '.modes button[aria-pressed="true"]').map((one) => one.dataset.mode),
    /** The server accepted the call. */
    accepted: async (saved: Saved) => {
      element.busy = false;
      element.saved = saved;
      await settled(element);
    },
    refused: async (key: ActionKey, error: ApiError) => {
      element.errors = new Map([[key, error]]);
      element.busy = false;
      await settled(element);
    },
    /** A state message. */
    arrive: async (over: Partial<HouseView> = {}) => {
      element.state = state(over);
      await settled(element);
    },
    text: (selector: string) => {
      const found = maybe(element, selector);
      return found === undefined ? undefined : deepText(found);
    },
    all: () => deepText(element),
  };
}

const awaySaved: Saved = { kind: "house_mode", mode: "away", until: "change" };
const cleared: Saved = { kind: "vacation_cleared" };
const ignored = (event: Readonly<{ title: string; from: number }>, running = false): Saved => ({
  kind: "event_ignored",
  event: seen(event),
  running,
});

/** What follows the end of a range with nobody home, as long as no temperature is known. */
const AWAY_AFTER = t("panel.house.after_goes", { warm: "4 h", mode: t("house.mode.away") });

const EVENT_BLOCK = ".event";
const IGNORE = "button.event-ignore";
const INSTEAD = "button.plan-instead";

describe("hm-house-mode", () => {
  describe("mode", () => {
    describe("With Vacation or Away picked, before Save", () => {
      const people = { trackers: [tracker("home")], occupied: true } as const;
      const pick = async (
        mode: "auto" | "home" | "away" | "vacation",
        house: Partial<HouseView> = people,
        language: Language = "en",
      ) => {
        const mountedHouse = await mount(house, { view: WARM_HOUSE, language });
        await mountedHouse.press(`button[data-mode="${mode}"]`);
        return mountedHouse;
      };
      it.each([
        ["vacation", "8 °C"],
        ["away", "17 °C"],
      ] as const)("says to which temperature the rooms go now (%s)", async (mode, celsius) => {
        const { text } = await pick(mode);
        expect(text(".mode-hint")).toContain(t("panel.house.goes_all", { celsius }));
      });
      it("says it in normal text", async () => {
        const { element } = await pick("vacation");
        expect(find(element, ".mode-hint").matches(".muted")).toBe(false);
      });
      it("names who is home now", async () => {
        const { text } = await pick("vacation");
        expect(text(".mode-hint")).toContain("Home now: Ada.");
      });
      it("says nothing of people when nobody is home, or nobody is seen", async () => {
        for (const house of [{ occupied: false }, untracked, unseen]) {
          const { text } = await pick("vacation", house);
          expect(text(".mode-hint")).not.toContain("Home now");
        }
      });
      it("says it in Russian", async () => {
        const { text } = await pick("vacation", people, "ru");
        expect(text(".mode-hint")).toBe(
          "Во всех комнатах сразу будет задано 8 °C. Сейчас дома: Ada.",
        );
      });
      it("says the change of the house where no temperature is known", async () => {
        const { press, text } = await mount(people);
        await press('button[data-mode="vacation"]');
        expect(text(".mode-save")).toBe("Set Vacation now");
        expect(text(".mode-hint")).toContain(
          "“Set Vacation now” applies to the whole house at once.",
        );
      });
      it("names the act on the button", async () => {
        expect((await pick("vacation")).text(".mode-save")).toBe("Set Vacation now");
        expect((await pick("away")).text(".mode-save")).toBe("Set Away now");
      });
      it("asks no question as it is saved", async () => {
        const { press, questions, sent } = await pick("vacation");
        await press(".mode-save");
        expect(questions).toEqual([]);
        expect(sent).toHaveLength(1);
      });
      it("gives no such warning for Home and Auto", async () => {
        const forced = { reason: "forced", forced: true, mode: "away" } as const;
        for (const mode of ["home", "auto"] as const) {
          const { element, text } = await pick(mode, { ...people, ...forced });
          expect(find(element, ".mode-hint").matches(".muted")).toBe(true);
          expect(text(".mode-hint")).not.toMatch(/°C|Home now:/);
          expect(text(".mode-save")).toBe(t("panel.house.save"));
        }
      });
      it("keeps the plain button when only the length of the mode in force is another", async () => {
        const forced = { reason: "forced", forced: true, mode: "vacation" } as const;
        const { press, text } = await mount(
          { ...people, ...forced, forcedRule: "change" },
          { view: WARM_HOUSE },
        );
        await press('button[data-until="cleared"]');
        expect(text(".mode-save")).toBe(t("panel.house.save"));
      });
    });

    describe("With the dates chosen instead of Vacation now", () => {
      it("puts the pick back, sends nothing, and gives the focus to the first date", async () => {
        const { chosen, element, press, sent } = await mount();
        await press('button[data-mode="vacation"]');
        await press(INSTEAD);
        expect(chosen()).toEqual(["auto"]);
        expect(sent).toEqual([]);
        expect(deepActive(document)).toBe(find(element, ".vacation-from"));
      });
      it("offers it only for Vacation", async () => {
        const { element, press } = await mount();
        await press('button[data-mode="away"]');
        expect(maybe(element, INSTEAD)).toBeUndefined();
      });
    });

    describe("With Away saved and Auto chosen before the answer", () => {
      const run = async () => {
        const house = await mount();
        await house.press('button[data-mode="away"]');
        await house.press("button.mode-save");
        await house.press('button[data-mode="auto"]');
        await house.accepted(awaySaved);
        return house;
      };
      it("keeps Auto as a choice to save", async () => {
        const { button, chosen, press, sent } = await run();
        expect(chosen()).toEqual(["auto"]);
        expect(button("button.mode-save").disabled).toBe(false);
        await press("button.mode-save");
        expect(sent.at(-1)).toEqual(["hm-set-house-mode", { mode: "auto" }]);
      });
      it("does not say done", async () => {
        const { done } = await run();
        expect(done).not.toHaveBeenCalled();
      });
      it("keeps it when the state shows Away, whether before or after the answer", async () => {
        const away = { mode: "away", forced: true, reason: "forced" } as const;
        const after = await run();
        await after.arrive(away);
        const before = await mount();
        await before.press('button[data-mode="away"]');
        await before.press("button.mode-save");
        await before.press('button[data-mode="auto"]');
        await before.arrive(away);
        await before.accepted(awaySaved);
        for (const house of [after, before]) {
          expect(house.chosen()).toEqual(["auto"]);
          expect(house.button("button.mode-save").disabled).toBe(false);
          expect(house.done).not.toHaveBeenCalled();
        }
      });
      it("has nothing to save when Away was refused, as Auto is in force", async () => {
        const house = await mount();
        await house.press('button[data-mode="away"]');
        await house.press("button.mode-save");
        await house.press('button[data-mode="auto"]');
        await house.refused("house_mode", apiError("network"));
        expect(house.button("button.mode-save").disabled).toBe(true);
      });
    });

    describe("With Away saved and nothing chosen since", () => {
      const run = async () => {
        const house = await mount();
        await house.press('button[data-mode="away"]');
        await house.press("button.mode-save");
        await house.accepted(awaySaved);
        return house;
      };
      it("lets the choice go", async () => {
        const { button, chosen } = await run();
        expect(chosen()).toEqual(["auto"]);
        expect(button("button.mode-save").disabled).toBe(true);
      });
      it("says done, once", async () => {
        const { arrive, done } = await run();
        await arrive({ mode: "away", forced: true, forcedRule: "change", reason: "forced" });
        expect(done).toHaveBeenCalledOnce();
      });
      it("says no done for a save from before it was shown", async () => {
        const element = document.createElement("hm-house-mode");
        const done = vi.fn();
        element.addEventListener("hm-house-mode-done", done);
        element.state = stateView({ houseMode: houseView() });
        element.saved = awaySaved;
        document.body.append(element);
        mounted.push(element);
        await settled(element);
        expect(done).not.toHaveBeenCalled();
      });
    });

    describe("With the vacation gone that the Home being saved was to end with", () => {
      const home: Saved = { kind: "house_mode", mode: "home", until: "change" };
      const run = async () => {
        const house = await mount({ ...untracked, planned: RANGE });
        await house.press('button[data-mode="home"]');
        await house.press("button.mode-save");
        expect(house.sent.at(-1)).toEqual(["hm-set-house-mode", { mode: "home", until: "change" }]);
        await house.arrive(untracked);
        return house;
      };
      it("holds nothing that is not saved while the answer is on its way", async () => {
        const { element } = await run();
        expect(element.holdsUnsaved).toBe(false);
      });
      it("lets the choice go with the answer", async () => {
        const { accepted, button } = await run();
        await accepted(home);
        expect(button("button.mode-save").disabled).toBe(true);
      });
      it("says done, once", async () => {
        const { accepted, arrive, done } = await run();
        await accepted(home);
        await arrive({ ...untracked, mode: "home", forced: true, reason: "forced" });
        expect(done).toHaveBeenCalledOnce();
      });
    });

    describe("With the mode changed elsewhere to the one chosen", () => {
      it("has nothing to save", async () => {
        const { arrive, button, press } = await mount();
        await press('button[data-mode="away"]');
        await arrive({ mode: "away", forced: true, forcedRule: "change", reason: "forced" });
        expect(button("button.mode-save").disabled).toBe(true);
      });
      it("does not bring the choice back when the mode changes again", async () => {
        const { arrive, chosen, press } = await mount();
        await press('button[data-mode="away"]');
        await arrive({ mode: "away", forced: true, forcedRule: "change", reason: "forced" });
        await arrive();
        expect(chosen()).toEqual(["auto"]);
      });
    });

    describe("With an Away that waits for its end after an arrival", () => {
      const waiting = {
        mode: "away",
        trackers: [tracker("home")],
        awayEndsAt: NOW + 15 * 60 * 1000,
      } as const;
      it("says when it ends", async () => {
        const { text } = await mount(waiting);
        expect(text(".now-note")).toBe(t("panel.house.away_ends", { at: "13:15" }));
      });
      it("names the day when it is not today", async () => {
        const { text } = await mount({ ...waiting, awayEndsAt: NOW + 12 * HOUR });
        expect(text(".now-note")).toBe(t("panel.house.away_ends", { at: "18 Dec 01:00" }));
      });
      it("says that the vacation begins then when a range by hand starts at its end", async () => {
        const planned = { from: waiting.awayEndsAt, until: NOW + DAY };
        const { text } = await mount({ ...waiting, planned });
        expect(text(".now-note")).toBe(t("panel.house.away_ends_vacation", { at: "13:15" }));
      });
      it("says nothing once that time is past", async () => {
        const { text } = await mount({ ...waiting, awayEndsAt: NOW });
        expect(text(".now-note")).toBe("");
      });
    });

    describe("With a forced mode that a pause interrupts", () => {
      // The state then says Home by `near_home`, and forced; the forced mode is another one.
      const paused = { mode: "home", reason: "near_home", forced: true } as const;
      it("marks no mode as the one in force", async () => {
        const { all, chosen } = await mount({ ...paused, pausedUntil: NOW + HOUR });
        expect(chosen()).toEqual([]);
        expect(all()).not.toContain(`· ${t("panel.house.now")}`);
      });
      it("can set Home", async () => {
        const { press, sent } = await mount({ ...paused, pausedUntil: NOW + HOUR });
        await press('button[data-mode="home"]');
        await press("button.mode-save");
        expect(sent).toEqual([["hm-set-house-mode", { mode: "home", until: "change" }]]);
      });
    });
  });

  describe("how long the mode lasts", () => {
    const LASTS = ".duration button";
    const lasting = (element: HTMLElement) =>
      findAll(element, `${LASTS}[aria-pressed="true"]`).map((one) => one.dataset.until);
    const cleared = 'button[data-until="cleared"]';
    const settings = (rule: "change" | "cleared") => ({
      view: { seasonsAndModes: settingsWith(30, undefined, rule) },
    });
    describe("With Auto", () => {
      it("is not asked, and nothing is sent of it", async () => {
        const { element, press, sent } = await mount({
          mode: "home",
          reason: "forced",
          forced: true,
          forcedRule: "change",
        });
        await press('button[data-mode="auto"]');
        expect(findAll(element, LASTS)).toEqual([]);
        await press("button.mode-save");
        expect(sent).toEqual([["hm-set-house-mode", { mode: "auto" }]]);
      });
    });
    describe("With another mode picked", () => {
      it.each(["change", "cleared"] as const)(
        "starts on the saved setting of the house, and Save sends that (%s)",
        async (rule) => {
          const { element, press, sent } = await mount({}, settings(rule));
          await press('button[data-mode="home"]');
          expect(lasting(element)).toEqual([rule]);
          await press("button.mode-save");
          expect(sent).toEqual([["hm-set-house-mode", { mode: "home", until: rule }]]);
        },
      );
      it("sends the other choice when that is picked", async () => {
        const { element, press, sent } = await mount({}, settings("change"));
        await press('button[data-mode="home"]');
        await press(cleared);
        expect(lasting(element)).toEqual(["cleared"]);
        await press("button.mode-save");
        expect(sent).toEqual([["hm-set-house-mode", { mode: "home", until: "cleared" }]]);
      });
      it("says what ends the mode for the choice that is picked", async () => {
        const { press, text } = await mount({}, settings("change"));
        await press('button[data-mode="home"]');
        expect(text(".lasts-rule")).toContain(t("panel.house.lasts_home"));
        await press(cleared);
        expect(text(".lasts-rule")).toBe(t("panel.house.lasts_cleared_home"));
      });
      it("starts on the setting again when another mode is picked after it", async () => {
        const { element, press } = await mount({}, settings("change"));
        await press('button[data-mode="home"]');
        await press(cleared);
        await press('button[data-mode="vacation"]');
        expect(lasting(element)).toEqual(["change"]);
      });
      it("keeps the choice when the same mode is tapped again", async () => {
        const { element, press } = await mount({}, settings("change"));
        await press('button[data-mode="home"]');
        await press(cleared);
        await press('button[data-mode="home"]');
        expect(lasting(element)).toEqual(["cleared"]);
      });
      it("names the choices of Home by who is there", async () => {
        const { element, press } = await mount({ trackers: [tracker("home")] });
        await press('button[data-mode="home"]');
        expect(findAll(element, LASTS).map(deepText)).toEqual([
          t("panel.house.until.home"),
          t("panel.house.until.cleared_home"),
        ]);
      });
    });
    describe("With a mode set by hand", () => {
      const forced = { mode: "home", reason: "forced", forced: true } as const;
      it("shows how long it lasts, not what the setting says", async () => {
        const { button, element, text } = await mount(
          { ...forced, forcedRule: "cleared" },
          settings("change"),
        );
        expect(lasting(element)).toEqual(["cleared"]);
        expect(text(".lasts-rule")).toBe(t("panel.house.lasts_cleared_home"));
        expect(button("button.mode-save").disabled).toBe(true);
      });
      it("has nothing to save when it is tapped again, whatever the setting says", async () => {
        const { button, element, press } = await mount(
          { ...forced, forcedRule: "cleared" },
          settings("change"),
        );
        await press('button[data-mode="home"]');
        expect(lasting(element)).toEqual(["cleared"]);
        expect(button("button.mode-save").disabled).toBe(true);
        expect(element.holdsUnsaved).toBe(false);
      });
      it("can be given another end alone, which counts as not saved", async () => {
        const { element, press, sent } = await mount({ ...forced, forcedRule: "change" });
        await press(cleared);
        expect(element.holdsUnsaved).toBe(true);
        await press("button.mode-save");
        expect(sent).toEqual([["hm-set-house-mode", { mode: "home", until: "cleared" }]]);
        expect(element.holdsUnsaved).toBe(false);
      });
      it("has nothing to save when the end is picked back", async () => {
        const { button, element, press } = await mount({ ...forced, forcedRule: "change" });
        await press(cleared);
        await press('button[data-until="change"]');
        expect(button("button.mode-save").disabled).toBe(true);
        expect(element.holdsUnsaved).toBe(false);
      });
    });
    describe("Without trackers", () => {
      const lengths = (element: HTMLElement): (string | undefined)[] =>
        findAll(element, LASTS).map((one) => one.dataset.until);
      it("offers only Auto as the end, and sends that whatever the setting says", async () => {
        const { element, press, sent } = await mount(untracked, settings("change"));
        await press('button[data-mode="home"]');
        expect(lengths(element)).toEqual(["cleared"]);
        await press("button.mode-save");
        expect(sent).toEqual([["hm-set-house-mode", { mode: "home", until: "cleared" }]]);
      });
      it("offers Home the end of a planned vacation, and sends that", async () => {
        const { element, press, sent } = await mount(
          { ...untracked, planned: RANGE },
          settings("change"),
        );
        await press('button[data-mode="home"]');
        expect(lengths(element)).toEqual(["change", "cleared"]);
        await press("button.mode-save");
        expect(sent).toEqual([["hm-set-house-mode", { mode: "home", until: "change" }]]);
      });
      it("shows a mode until presence changes as what it is, one until Auto, with nothing to save", async () => {
        const { button, element, press } = await mount({
          ...untracked,
          ...{ mode: "home", reason: "forced", forced: true, forcedRule: "change" },
        });
        await press('button[data-mode="home"]');
        expect(lasting(element)).toEqual(["cleared"]);
        expect(button("button.mode-save").disabled).toBe(true);
      });
    });

    describe("With another end picked before the answer", () => {
      it("keeps it as a choice to save, and does not say done", async () => {
        const { accepted, done, element, press, sent } = await mount({}, settings("change"));
        await press('button[data-mode="away"]');
        await press("button.mode-save");
        await press(cleared);
        await accepted(awaySaved);
        expect(done).not.toHaveBeenCalled();
        expect(lasting(element)).toEqual(["cleared"]);
        await press("button.mode-save");
        expect(sent.at(-1)).toEqual(["hm-set-house-mode", { mode: "away", until: "cleared" }]);
      });
    });
    describe("With the focus on an end that goes with the mode", () => {
      it("puts it on the mode in force", async () => {
        const { arrive, element, press } = await mount({
          mode: "home",
          reason: "forced",
          forced: true,
          forcedRule: "change",
        });
        await press('button[data-until="change"]');
        await arrive();
        expect(deepActive(document)).toBe(find(element, 'button[data-mode="auto"]'));
      });
    });
  });

  describe("vacation", () => {
    describe("With Clear pressed and new dates typed before the answer", () => {
      const run = async () => {
        const house = await mount({ planned: RANGE });
        await house.press("button.vacation-clear");
        await house.type(OTHER_FIELDS);
        await house.accepted(cleared);
        return house;
      };
      it("keeps the dates", async () => {
        const { arrive, fields } = await run();
        expect(fields()).toEqual(OTHER_FIELDS);
        await arrive();
        expect(fields()).toEqual(OTHER_FIELDS);
      });
      it("does not say done", async () => {
        const { arrive, done } = await run();
        await arrive();
        expect(done).not.toHaveBeenCalled();
      });
    });

    describe("With Clear pressed and nothing typed since", () => {
      const run = async () => {
        const house = await mount({ planned: RANGE });
        await house.press("button.vacation-clear");
        await house.accepted(cleared);
        return house;
      };
      it("empties the fields", async () => {
        const { fields } = await run();
        expect(fields()).toEqual(EMPTY);
      });
      it("says done", async () => {
        const { done } = await run();
        expect(done).toHaveBeenCalledOnce();
      });
    });

    describe("With Clear pressed and a date typed only in part", () => {
      it("empties that field too, and says done", async () => {
        for (const name of ["from", "until"] as const) {
          const { accepted, done, fields, halfTyped, press } = await mount({ planned: RANGE });
          halfTyped(name);
          await press("button.vacation-clear");
          expect(fields()[name === "from" ? 0 : 1]).toBe("");
          await accepted(cleared);
          expect(fields()).toEqual(EMPTY);
          expect(done).toHaveBeenCalledOnce();
        }
      });
      it("keeps one that is typed in part after that, and does not say done", async () => {
        const { accepted, done, halfTyped, press } = await mount({ planned: RANGE });
        halfTyped("from");
        await press("button.vacation-clear");
        const written = halfTyped("from");
        await accepted(cleared);
        expect(written).toEqual([]);
        expect(done).not.toHaveBeenCalled();
      });
    });

    describe("With dates saved and others typed before the answer", () => {
      it("keeps those typed last, also when they are the ones planned before", async () => {
        const { accepted, arrive, done, fields, press, type } = await mount({ planned: RANGE });
        await type(OTHER_FIELDS);
        await press("button.vacation-set");
        await type(RANGE_FIELDS);
        const from = "2027-01-05T09:00:00Z";
        const until = "2027-01-09T15:00:00Z";
        await accepted({ kind: "vacation", from, until });
        expect(fields()).toEqual(RANGE_FIELDS);
        await arrive({ planned: { from: Date.parse(from), until: Date.parse(until) } });
        expect(fields()).toEqual(RANGE_FIELDS);
        expect(done).not.toHaveBeenCalled();
      });
    });

    describe("With the range changed elsewhere", () => {
      it("shows the new one while nothing is typed", async () => {
        const { arrive, fields } = await mount();
        await arrive({ planned: RANGE });
        expect(fields()).toEqual(RANGE_FIELDS);
      });
      it("keeps what is typed", async () => {
        const { arrive, fields, type } = await mount();
        await type(OTHER_FIELDS);
        await arrive({ planned: RANGE });
        expect(fields()).toEqual(OTHER_FIELDS);
      });
    });

    describe("With an event from the calendar", () => {
      it("names it and its dates apart from the fields", async () => {
        const { fields, text } = await mount({ calendar: EVENT });
        expect(text(".event-title")).toBe(EVENT.title);
        // The end can be that of a later event that goes on from this one.
        expect(text(".event-dates")).toBe("Vacation dates: 23 Dec 2026 00:00 – 3 Jan 2027 00:00");
        expect(fields()).toEqual(EMPTY);
      });
      it("shows a title from outside as plain text, in full", async () => {
        const title = `<img src=x onerror=alert(1)> ${"Vacation".repeat(120)}`;
        const { element, text } = await mount({ calendar: { ...EVENT, title } });
        expect(text(".event-title")).toBe(title);
        expect(maybe(element, ".event img")).toBeUndefined();
      });
      it("offers “Ignore this event”, which names the event the person sees", async () => {
        const { press, sent, text } = await mount({ calendar: EVENT });
        expect(text(IGNORE)).toBe("Ignore this event");
        await press(IGNORE);
        expect(sent).toEqual([["hm-ignore-event", { event: seen(EVENT) }]]);
      });
      it("asks first, and sends nothing without a yes", async () => {
        const { press, questions, sent } = await mount({ calendar: EVENT }, { yes: false });
        await press(IGNORE);
        const from = "23 Dec 2026 00:00";
        const until = "3 Jan 2027 00:00";
        expect(questions).toEqual([
          t("panel.house.event_ignore_question", { title: EVENT.title, from, until }),
        ]);
        expect(sent).toEqual([]);
      });
      it("names the event in the question, its title on one line and shortened", async () => {
        const title = `Vacation\n\n${"🏖".repeat(100)}`;
        const { press, questions } = await mount({ calendar: { ...EVENT, title } });
        await press(IGNORE);
        expect(questions[0]).toContain(`“Vacation ${"🏖".repeat(50)}…”`);
      });
      it("asks about the next one by its own name when the button is pressed again", async () => {
        const { accepted, arrive, press, questions } = await mount({ calendar: EVENT });
        await press(IGNORE);
        await accepted(ignored(EVENT));
        await arrive({ calendar: NEXT_EVENT });
        await press(IGNORE);
        expect(questions[1]).toContain(`“${NEXT_EVENT.title}”`);
      });
      it("says in the question that a Vacation that runs ends now", async () => {
        const { press, questions } = await mount({ calendar: STARTED });
        await press(IGNORE);
        const dates = { from: "15 Dec 13:00", until: "21 Dec 13:00" };
        expect(questions).toEqual([
          t("panel.house.event_ignore_question_started", { title: EVENT.title, ...dates }),
        ]);
        expect(questions[0]).toMatch(/ends now, but another event .* may start it again/);
      });
      it("says that the button would ignore only this event, not that it is ignored", async () => {
        const { text } = await mount({ calendar: EVENT });
        expect(text(EVENT_BLOCK)).toContain(t("panel.house.event_only"));
        expect(t("panel.house.event_only")).toMatch(/^This button ignores only this event/);
      });
      it("says after it when another event takes its place", async () => {
        for (const answerFirst of [true, false]) {
          const { accepted, arrive, done, press, text } = await mount({ calendar: EVENT });
          expect(text(EVENT_BLOCK)).not.toContain(t("panel.house.event_next"));
          await press(IGNORE);
          if (answerFirst) await accepted(ignored(EVENT));
          await arrive({ calendar: NEXT_EVENT });
          if (!answerFirst) await accepted(ignored(EVENT));
          expect(text(".event-title")).toBe(NEXT_EVENT.title);
          expect(text(EVENT_BLOCK)).toContain(t("panel.house.event_next"));
          // The person has to see it, so the panel stays open.
          expect(done).not.toHaveBeenCalled();
        }
      });
      it("says done after it when no other event does", async () => {
        for (const answerFirst of [true, false]) {
          const { accepted, arrive, done, press, text } = await mount({ calendar: EVENT });
          await press(IGNORE);
          if (answerFirst) await accepted(ignored(EVENT));
          await arrive();
          if (!answerFirst) await accepted(ignored(EVENT));
          expect(text(EVENT_BLOCK)).toBeUndefined();
          expect(done).toHaveBeenCalledOnce();
        }
      });
      it("does not say done after it while dates are typed", async () => {
        const { accepted, arrive, done, press, type } = await mount({ calendar: EVENT });
        await type(OTHER_FIELDS);
        await press(IGNORE);
        await accepted(ignored(EVENT));
        await arrive();
        expect(done).not.toHaveBeenCalled();
      });
      describe("that changed before it was ignored", () => {
        const changed = apiError("vacation_event_changed");
        it("says so, shows the one there now, and sends nothing again", async () => {
          const { arrive, press, refused, sent, text } = await mount({ calendar: EVENT });
          await press(IGNORE);
          await arrive({ calendar: NEXT_EVENT });
          await refused("vacation_event", changed);
          expect(text(".event-error")).toBe(
            `${t("panel.house.event_changed")} ${t("panel.house.event_changed_now")}`,
          );
          expect(text(".event-title")).toBe(NEXT_EVENT.title);
          expect(sent).toHaveLength(1);
        });
        it("says that there is none when none is there", async () => {
          const { arrive, press, refused, text } = await mount({ calendar: EVENT });
          await press(IGNORE);
          await arrive();
          await refused("vacation_event", changed);
          expect(text(".event-error")).toBe(
            `${t("panel.house.event_changed")} ${t("panel.house.event_changed_none")}`,
          );
        });
        it("claims nothing about the one shown until the state shows another", async () => {
          const { press, refused, text } = await mount({ calendar: EVENT });
          await press(IGNORE);
          await refused("vacation_event", changed);
          expect(text(".event-error")).toBe(t("panel.house.event_changed"));
        });
      });
      it("shows any other refusal beside the event", async () => {
        const { press, refused, text } = await mount({ calendar: EVENT });
        await press(IGNORE);
        await refused("vacation_event", apiError("network"));
        expect(text(".event-error")).toBe(`${t("error.network")} ${t("error.may_arrive")}`);
      });

      it("says that its Vacation starts once nobody is home, and ends when someone comes home", async () => {
        const { text } = await mount({ calendar: EVENT });
        expect(text(".event-rule")).toBe(
          [
            t("panel.house.event_starts"),
            t("panel.house.event_ends"),
            t("panel.house.event_first_day"),
          ].join(" "),
        );
        expect(t("panel.house.event_starts")).toMatch(/starts once .* nobody has been home/);
        expect(t("panel.house.event_ends")).toMatch(/ends when someone comes home/);
      });
      it("says that one that runs has started, and on later days nothing of the first", async () => {
        const { text } = await mount({ mode: "vacation", reason: "planned", calendar: STARTED });
        expect(text(".event-rule")).toBe(
          `${t("panel.house.event_started")} ${t("panel.house.event_ends")}`,
        );
      });
      it("speaks of the first day for as long as an arrival only stops it", async () => {
        for (const [from, first] of [
          // Midnight, 13 hours ago: the same day in the house zone.
          [NOW - 13 * HOUR, true],
          // The day before, less than 24 hours ago.
          [NOW - 14 * HOUR, false],
          [NOW - 23 * HOUR, false],
        ] as const) {
          const calendar = { ...STARTED, from };
          const { text } = await mount({ mode: "vacation", reason: "planned", calendar });
          const rule = text(".event-rule") ?? "";
          expect(rule.includes(t("panel.house.event_first_day")), String(from)).toBe(first);
        }
      });
      it("speaks of the first day in the first 12 hours, also past midnight", async () => {
        const { element, text } = await mount({ calendar: { ...STARTED, from: NOW } });
        for (const [hours, first] of [
          [11.5, true],
          [12, false],
        ] as const) {
          element.nowMs = NOW + hours * HOUR;
          await settled(element);
          const rule = text(".event-rule") ?? "";
          expect(rule.includes(t("panel.house.event_first_day")), String(hours)).toBe(first);
        }
      });
      it("says with `arrival` that it goes on past the end of the event", async () => {
        const { text } = await mount({ vacationEnd: "arrival", calendar: STARTED });
        expect(text(".event-rule")).toBe(
          `${t("panel.house.event_started")} ${t("panel.house.event_ends_arrival")}`,
        );
      });
      it("says of one past its end that it lasts until someone comes home", async () => {
        const calendar = { ...STARTED, until: NOW - HOUR };
        const { text } = await mount({ vacationEnd: "arrival", calendar });
        expect(text(".event-rule")).toBe(t("panel.house.event_over"));
      });
      it("does not show one that is over", async () => {
        const over = { ...STARTED, until: NOW };
        for (const house of [
          { vacationEnd: "date", calendar: over },
          { vacationEnd: "either", calendar: over },
          { vacationEnd: "arrival", calendar: { ...EVENT, from: NOW - DAY, until: NOW } },
        ] as const) {
          const { text } = await mount(house);
          expect(text(EVENT_BLOCK)).toBeUndefined();
        }
      });
      it("says without trackers that it lasts from its start to its end", async () => {
        for (const vacationEnd of ["date", "arrival", "either"] as const) {
          const { text } = await mount({ ...untracked, vacationEnd, calendar: EVENT });
          expect(text(".event-rule")).toBe(t("panel.house.event_untracked"));
        }
      });
    });

    describe("With no tracker that reports", () => {
      const running = { mode: "vacation", reason: "planned", ...unseen } as const;
      const ruleOf = async (house: Partial<HouseView>) => (await mount(house)).text(".range-rule");
      const eventRuleOf = async (house: Partial<HouseView>) =>
        (await mount(house)).text(".event-rule");
      it("says of a range by hand that nobody's return is seen, and to clear it", async () => {
        for (const vacationEnd of ["arrival", "either"] as const) {
          const unseenRule = t("panel.house.range_unseen");
          expect(await ruleOf({ ...unseen, vacationEnd, planned: RANGE })).toBe(unseenRule);
          expect(await ruleOf({ ...running, vacationEnd, planned: RUNNING })).toBe(unseenRule);
        }
        expect(t("panel.house.range_unseen")).toMatch(/cannot see anyone come home.*clear it/);
      });
      it("keeps the rule of `date`, which looks at nobody", async () => {
        const rule = await ruleOf({ ...running, vacationEnd: "date", planned: RUNNING });
        expect(rule).toBe(t("panel.house.range_date"));
      });
      it("says of a range past its end that it ends soon", async () => {
        const rule = await ruleOf({ ...running, vacationEnd: "arrival", planned: OVER });
        expect(rule).toBe(t("panel.house.range_over_unseen"));
      });
      it("says of an event that its Vacation does not start until a tracker reports", async () => {
        for (const vacationEnd of ["date", "arrival", "either"] as const) {
          const rule = await eventRuleOf({ ...unseen, vacationEnd, calendar: EVENT });
          expect(rule).toBe(t("panel.house.event_starts_unseen"));
        }
      });
      it("keeps the usual rule of an event while the last reports still count", async () => {
        // `unreporting: home`: for ten minutes a silent tracker counts as it last reported.
        const trackers = [{ ref: "ha:person.ada", status: "not_reporting", countsHome: false }];
        const rule = await eventRuleOf({ trackers, calendar: EVENT } as Partial<HouseView>);
        expect(rule).toContain(t("panel.house.event_starts"));
      });
      it("says of an event that runs that nobody's return is seen, and to ignore it", async () => {
        for (const vacationEnd of ["date", "arrival", "either"] as const) {
          const rule = await eventRuleOf({ ...running, vacationEnd, calendar: STARTED });
          expect(rule).toBe(`${t("panel.house.event_started")} ${t("panel.house.event_unseen")}`);
        }
      });
      it("says of an event past its end that its Vacation ends soon", async () => {
        const calendar = { ...STARTED, until: NOW - HOUR };
        const rule = await eventRuleOf({ ...running, vacationEnd: "arrival", calendar });
        expect(rule).toBe(t("panel.house.event_over_unseen"));
      });
      it("does not say of a pause that the heating goes down after it", async () => {
        const paused = { mode: "home", reason: "near_home", pausedUntil: NOW + HOUR } as const;
        const { text } = await mount({ ...paused, ...unseen });
        expect(text(".now-note")).toBe(t("panel.house.near_open"));
      });
      it("sees when one of them does", async () => {
        for (const status of ["near", "away"] as const) {
          const trackers = [...unseen.trackers, tracker(status)];
          const rule = await ruleOf({ trackers, vacationEnd: "either", planned: RANGE });
          expect(rule).toBe(t("panel.house.range_either"));
        }
      });
    });

    describe("With a Vacation that has begun while the house is not in it", () => {
      const holds = [
        [{ mode: "away", reason: "forced", forced: true }, "panel.house.hold_forced"],
        [{ mode: "home", reason: "keep_home" }, "panel.house.hold_keep_home"],
        [{ mode: "home", reason: "near_home" }, "panel.house.hold_near"],
      ] as const;
      it("says that the one of the calendar is on hold, and why", async () => {
        for (const [house, key] of holds) {
          const { text } = await mount({ ...house, calendar: STARTED });
          expect(text(".event-rule")).toBe(`${t(key)} ${t("panel.house.event_ends")}`);
        }
      });
      it("says it of a range by hand, also past its end", async () => {
        const vacationEnd = "arrival";
        for (const [house, key] of holds) {
          const running = await mount({ ...house, vacationEnd, planned: RUNNING });
          expect(running.text(".range-rule")).toBe(`${t(key)} ${t("panel.house.range_arrival")}`);
          const over = await mount({ ...house, vacationEnd, planned: OVER });
          expect(over.text(".range-rule")).toBe(`${t(key)} ${t("panel.house.range_over")}`);
        }
      });
      it("says of an event that has begun that its Vacation waits", async () => {
        const [house] = holds[1];
        const calendar = { ...EVENT, from: NOW - HOUR, until: NOW + 4 * DAY };
        const waits = t("panel.house.event_waits_keep_home");
        const { text } = await mount({ ...house, calendar });
        expect(text(".event-rule")).toBe(
          [waits, t("panel.house.event_ends"), t("panel.house.event_first_day")].join(" "),
        );
        const nobodySeen = await mount({ ...house, ...unseen, calendar });
        expect(nobodySeen.text(".event-rule")).toBe(
          `${waits} ${t("panel.house.event_starts_unseen")}`,
        );
        const noTrackers = await mount({ ...untracked, ...house, calendar });
        expect(noTrackers.text(".event-rule")).toBe(`${waits} ${t("panel.house.event_untracked")}`);
      });
      it("does not say of an event to come that its Vacation waits", async () => {
        const { text } = await mount({ ...holds[1][0], calendar: EVENT });
        expect(text(".event-rule")).toContain(t("panel.house.event_starts"));
      });
      it("says nothing of it before the Vacation begins", async () => {
        const [house] = holds[0];
        const { text } = await mount({ ...house, vacationEnd: "either", planned: RANGE });
        expect(text(".range-rule")).toBe(t("panel.house.range_either"));
      });
    });

    describe("With a Vacation set by hand as the mode", () => {
      const forced = { mode: "vacation", reason: "forced", forced: true } as const;
      const stays = t("panel.house.stays_forced");
      it("says of one that has begun that the house stays in Vacation, not that it is on hold", async () => {
        const event = await mount({ ...forced, calendar: STARTED });
        expect(event.text(".event-rule")).toBe(
          `${t("panel.house.event_started")} ${t("panel.house.event_ends")} ${stays}`,
        );
        const range = await mount({ ...forced, vacationEnd: "either", planned: RUNNING });
        expect(range.text(".range-rule")).toBe(`${t("panel.house.range_either")} ${stays}`);
      });
      it("says it of one past its end too", async () => {
        const vacationEnd = "arrival";
        const calendar = { ...STARTED, until: NOW - HOUR };
        const event = await mount({ ...forced, vacationEnd, calendar });
        expect(event.text(".event-rule")).toBe(`${t("panel.house.event_over")} ${stays}`);
        const range = await mount({ ...forced, vacationEnd, planned: OVER });
        expect(range.text(".range-rule")).toBe(`${t("panel.house.range_over")} ${stays}`);
      });
    });

    describe("With a date typed only in part", () => {
      it("keeps it when the answer to another call comes, and does not say done", async () => {
        const { accepted, arrive, done, halfTyped, press } = await mount();
        await press('button[data-mode="away"]');
        await press("button.mode-save");
        const written = halfTyped("from");
        await accepted(awaySaved);
        await arrive({ mode: "away", forced: true, forcedRule: "change", reason: "forced" });
        expect(done).not.toHaveBeenCalled();
        expect(written).toEqual([]);
      });
      it("is not written over by a range planned elsewhere, and neither is the other field", async () => {
        const none = await mount();
        const from = none.halfTyped("from");
        await none.arrive({ planned: RANGE });
        expect(from).toEqual([]);
        expect(none.fields()[1]).toBe("");
        const planned = await mount({ planned: RANGE });
        const until = planned.halfTyped("until");
        await planned.arrive({ planned: RUNNING });
        await planned.arrive();
        expect(until).toEqual([]);
        expect(planned.fields()[0]).toBe(RANGE_FIELDS[0]);
      });
      it("is no draft any more once the field is emptied: a range planned elsewhere is shown", async () => {
        const { arrive, element, fields, halfTyped } = await mount();
        halfTyped("from");
        await arrive();
        (find(element, "input.vacation-from") as HTMLInputElement).value = "";
        await arrive({ planned: RANGE });
        expect(fields()).toEqual(RANGE_FIELDS);
      });
      it("cannot be sent, and says that the date is not complete", async () => {
        const { arrive, halfTyped, press, sent, text } = await mount();
        halfTyped("from");
        await arrive({ planned: RANGE });
        await press("button.vacation-set");
        expect(sent).toEqual([]);
        expect(text(".vacation-error")).toBe(t("panel.house.range_incomplete"));
      });
    });

    describe("With a date emptied after another range was planned elsewhere", () => {
      /** Half typed with nothing planned, then a range arrives, then the part is taken away. */
      const run = async () => {
        const house = await mount();
        house.halfTyped("from");
        await house.arrive({ planned: RANGE });
        expect(house.element.holdsUnsaved).toBe(true);
        // As Chromium does it: no `input` tells of it, as the value was empty all along.
        (find(house.element, "input.vacation-from") as HTMLInputElement).value = "";
        return house;
      };
      it("shows that range with the next state, and no message about the part", async () => {
        const { arrive, fields, press, text } = await run();
        await press("button.vacation-set");
        expect(text(".vacation-error")).toBe(t("panel.house.range_incomplete"));
        await arrive({ planned: RANGE });
        expect(fields()).toEqual(RANGE_FIELDS);
        expect(text(".vacation-error")).toBeUndefined();
      });
      it("is no draft: leaving loses nothing, and a saved mode says done", async () => {
        const { accepted, done, element, press } = await run();
        expect(element.holdsUnsaved).toBe(false);
        await press('button[data-mode="away"]');
        await press("button.mode-save");
        expect(element.holdsUnsaved).toBe(false);
        await accepted(awaySaved);
        expect(done).toHaveBeenCalledOnce();
      });
      it("is a draft again with a whole date in the other field", async () => {
        const { arrive, element, fields, type } = await run();
        await type(["", OTHER_FIELDS[1] ?? ""]);
        await arrive({ planned: RANGE });
        expect(element.holdsUnsaved).toBe(true);
        expect(fields()).toEqual(["", OTHER_FIELDS[1]]);
      });
    });

    describe("With dates that could not be sent, and then a refused Clear", () => {
      const REFUSED = apiError("network");
      it("shows the refusal, not what was wrong with the dates", async () => {
        const incomplete = await mount({ planned: RANGE });
        incomplete.halfTyped("from");
        const order = await mount({ planned: RANGE });
        await order.type([...RANGE_FIELDS].reverse());
        for (const [house, message] of [
          [incomplete, t("panel.house.range_incomplete")],
          [order, t("error.vacation_range_invalid")],
        ] as const) {
          await house.press("button.vacation-set");
          expect(house.text(".vacation-error")).toBe(message);
          await house.press("button.vacation-clear");
          expect(house.text(".vacation-error")).toBeUndefined();
          await house.refused("vacation", REFUSED);
          expect(house.text(".vacation-error")).toBe(actionErrorText(REFUSED, t));
        }
      });
    });

    describe("With a date typed after a message about the dates", () => {
      it("takes the message away, and brings back no refusal from before it", async () => {
        const { press, refused, text, type } = await mount({ planned: RANGE });
        await type(OTHER_FIELDS);
        await press("button.vacation-set");
        await refused("vacation", apiError("network"));
        await type([...RANGE_FIELDS].reverse());
        await press("button.vacation-set");
        expect(text(".vacation-error")).toBe(t("error.vacation_range_invalid"));
        await type(OTHER_FIELDS);
        expect(text(".vacation-error")).toBeUndefined();
      });
    });

    describe("With an ignored event whose place is not known yet", () => {
      const run = async () => {
        const house = await mount({ calendar: EVENT, planned: RANGE });
        await house.press(IGNORE);
        await house.accepted(ignored(EVENT));
        await house.press("button.vacation-clear");
        return house;
      };
      it("says done once when the state comes during the next call", async () => {
        const { accepted, arrive, done } = await run();
        await arrive();
        expect(done).not.toHaveBeenCalled();
        await accepted(cleared);
        expect(done).toHaveBeenCalledOnce();
      });
      it("says done once when the state comes after the next call", async () => {
        const { accepted, arrive, done } = await run();
        await accepted(cleared);
        expect(done).not.toHaveBeenCalled();
        await arrive();
        expect(done).toHaveBeenCalledOnce();
      });
    });

    describe("With Home on for a trip, no trackers, and dates typed", () => {
      const home = { ...untracked, mode: "home", reason: "forced", forced: true } as const;
      const over = t("panel.house.over_this");
      it("says under dates before the trip that Home lasts through them", async () => {
        const { text, type } = await mount({ ...home, forcedRule: "change", calendar: EVENT });
        await type(["2026-12-18T10:00", "2026-12-20T10:00"]);
        expect(text(".range-rule")).toContain(over);
      });
      it("says nothing of it under dates after the trip", async () => {
        const { text, type } = await mount({ ...home, forcedRule: "change", calendar: EVENT });
        await type(OTHER_FIELDS);
        expect(text(".range-rule")).not.toContain(over);
      });
    });

    describe("With dates typed that overlap the event", () => {
      const note = ".overlap";
      it("says that they replace the event", async () => {
        const { text, type } = await mount({ calendar: EVENT });
        expect(text(note)).toBeUndefined();
        await type(RANGE_FIELDS);
        expect(text(note)).toBe(t("panel.house.event_replaced"));
      });
      it("says nothing for dates that only touch it, end before they start, or are half typed", async () => {
        const { text, type } = await mount({ calendar: EVENT });
        const start = toLocalField(EVENT.from, ZONE);
        for (const fields of [
          ["2026-12-20T10:00", start],
          ["2026-12-27T16:00", "2026-12-20T10:00"],
          ["2026-12-20T10:00", ""],
        ]) {
          await type(fields);
          expect(text(note)).toBeUndefined();
        }
      });
      it("says nothing for an event past its end, which no date from now on overlaps", async () => {
        const calendar = { ...STARTED, until: NOW - HOUR };
        const { text, type } = await mount({ vacationEnd: "arrival", calendar });
        await type([toLocalField(NOW - DAY, ZONE), toLocalField(NOW + DAY, ZONE)]);
        expect(text(note)).toBeUndefined();
      });
    });

    describe("With `arrival` or `either` and a range by hand", () => {
      it("says with `either` that it ends when someone comes home", async () => {
        const { text } = await mount({ vacationEnd: "either", planned: RANGE });
        expect(text(".range-rule")).toContain(t("panel.house.range_either"));
        expect(t("panel.house.range_either")).toMatch(/ends when someone comes home/);
      });
      it("says with `arrival` that it lasts until then", async () => {
        const { text } = await mount({ vacationEnd: "arrival", planned: RANGE });
        expect(text(".range-rule")).toBe(t("panel.house.range_arrival"));
        expect(t("panel.house.range_arrival")).toMatch(/until someone comes home/);
      });
      it("says without trackers that it lasts until its end", async () => {
        for (const vacationEnd of ["arrival", "either"] as const) {
          const { text } = await mount({ ...untracked, vacationEnd, planned: RANGE });
          expect(text(".range-rule")).toBe(t("panel.house.range_untracked"));
        }
      });
      it("says of one that runs with someone home that it goes on, and how to end it", async () => {
        for (const vacationEnd of ["arrival", "either", "date"] as const) {
          const { text } = await mount({ ...atHome, vacationEnd }, { view: NAMES });
          expect(text(".range-rule")).toContain(t("panel.house.range_home", { names: "Ada" }));
        }
      });
      it("says then that nobody else's return is noticed", async () => {
        const { text } = await mount({ ...atHome, vacationEnd: "either" }, { view: NAMES });
        expect(text(".range-rule")).toContain(t("panel.house.others_unseen"));
      });
      it("says nothing of it with `date`, which no return ends", async () => {
        const { text } = await mount({ ...atHome, vacationEnd: "date" }, { view: NAMES });
        expect(text(".range-rule")).not.toContain(t("panel.house.others_unseen"));
      });
      it.each(["arrival", "either"] as const)(
        "says of one to come that a tracker left at home hides every return, and who is home (%s)",
        async (vacationEnd) => {
          const home = { planned: RANGE, trackers: [tracker("home")], vacationEnd };
          const { text } = await mount(home, { view: NAMES });
          expect(text(".range-rule")).toContain(t("panel.house.arrival_hidden", { names: "Ada" }));
        },
      );
      it("says nothing of it of one to come with `date`", async () => {
        const home = { planned: RANGE, trackers: [tracker("home")], vacationEnd: "date" } as const;
        const { text } = await mount(home, { view: NAMES });
        expect(text(".range-rule")).not.toContain("Home now");
      });
      it("says nothing of it of one to come with nobody home", async () => {
        const { text } = await mount({ planned: RANGE, vacationEnd: "either" }, { view: NAMES });
        expect(text(".range-rule")).not.toContain("Home now");
      });
      it("says nothing of it while there is no range", async () => {
        const home = { vacationEnd: "either", trackers: [tracker("home")] } as const;
        const { text } = await mount(home, { view: NAMES });
        expect(text(".range-rule")).toBe(t("panel.house.range_either"));
      });
      it("says it while dates are typed", async () => {
        const home = { vacationEnd: "either", trackers: [tracker("home")] } as const;
        const { text, type } = await mount(home, { view: NAMES });
        await type(RANGE_FIELDS);
        expect(text(".range-rule")).toContain(t("panel.house.arrival_hidden", { names: "Ada" }));
      });
    });

    describe("With a range whose end is certain to come", () => {
      const rule = async (house: Partial<HouseView>, delay?: number) => {
        const view = delay === undefined ? {} : { seasonsAndModes: settingsWith(delay) };
        const { text } = await mount({ planned: RANGE, ...house }, { view });
        return text(".vacation-effect");
      };
      it.each(["date", "either"] as const)(
        "says that with nobody home the house stays warm for hours, and then goes to Away (%s)",
        async (vacationEnd) => {
          expect(await rule({ vacationEnd }, 30)).toContain(AWAY_AFTER);
        },
      );
      it("says the same while the delay is not known", async () => {
        expect(await rule({ vacationEnd: "date" })).toContain(AWAY_AFTER);
      });
      it("names the temperature of Away when that is known for all rooms", async () => {
        const { text } = await mount({ planned: RANGE, vacationEnd: "date" }, { view: WARM_HOUSE });
        expect(text(".vacation-effect")).toContain(
          "From the second time on, the house is heated for at least 4 h; if nobody is back by then, it stays at 17 °C.",
        );
      });
      it("names that of a Vacation when that follows", async () => {
        const { house_modes: modes, ...rest } = WARM_HOUSE.seasonsAndModes;
        const vacation = { ...modes.vacation, after_away_h: 1 };
        const seasonsAndModes = { ...rest, house_modes: { ...modes, vacation } };
        const view = { ...WARM_HOUSE, seasonsAndModes };
        const { text } = await mount({ planned: RANGE, vacationEnd: "date" }, { view });
        expect(text(".vacation-effect")).toContain(
          "if nobody is back by then, it cools to 8 °C again.",
        );
      });
      it("says it in Russian", async () => {
        const { text } = await mount({ vacationEnd: "date" }, { view: WARM_HOUSE, language: "ru" });
        expect(text(".vacation-effect")).toBe(
          "С начала отпуска комнаты остывают до 8 °C, даже если кто-то ещё дома. " +
            "Со второго указанного времени дом отапливается как минимум 4 ч, а если за это время " +
            "никто не вернётся, в комнатах останется 17 °C.",
        );
      });
      it("says it once, and above the dates", async () => {
        const { element, text } = await mount(
          { planned: RANGE, vacationEnd: "date" },
          { view: WARM_HOUSE },
        );
        expect(text(".range-rule")).toBe(t("panel.house.range_date"));
        const place = find(element, ".vacation-effect").compareDocumentPosition(
          find(element, ".vacation-from"),
        );
        expect(place & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      });
      it("follows the dates as they are typed, and tells a screen reader", async () => {
        const calendar = {
          title: "Trip",
          from: Date.parse("2027-01-10T09:00Z"),
          until: Date.parse("2027-02-01T09:00Z"),
        };
        const { element, text, type } = await mount(
          { vacationEnd: "date", calendar },
          { view: WARM_HOUSE },
        );
        expect(text(".vacation-effect")).toContain("From the second time on");
        await type(["2027-01-02T10:00", "2027-01-10T08:00"]);
        expect(text(".vacation-effect")).not.toContain("From the second time on");
        expect(find(element, ".vacation-effect").closest("[aria-live]")).not.toBeNull();
      });
      it("says nothing of it with `arrival`, without trackers and while it is on hold", async () => {
        const held = { mode: "home", reason: "forced", forced: true, planned: RUNNING } as const;
        for (const house of [{ vacationEnd: "arrival" }, untracked, held] as const) {
          const { element } = await mount(
            { planned: RANGE, ...house },
            { view: { seasonsAndModes: settingsWith(30) } },
          );
          expect(element.renderRoot.textContent).not.toMatch(/if nobody is back/);
        }
      });
    });

    describe("With `date`", () => {
      it("says that coming home early does not end it", async () => {
        const { text } = await mount({ vacationEnd: "date", planned: RANGE });
        expect(text(".range-rule")).toContain(t("panel.house.range_date"));
        expect(t("panel.house.range_date")).toMatch(/Coming home earlier does not end it/);
      });
    });

    describe("With dates that start now or earlier", () => {
      const LAST_YEAR = ["2026-01-10T10:00", "2027-01-20T18:00"];
      const until = "20 Jan 2027 18:00";
      const save = async (house: Partial<HouseView>, yes = true, view: Partial<StateView> = {}) => {
        const panel = await mount(house, { yes, view });
        await panel.type(LAST_YEAR);
        await panel.press("button.vacation-set");
        return panel;
      };
      it("asks first, and sends nothing without a yes", async () => {
        const { sent, questions, fields } = await save({}, false);
        expect(questions).toHaveLength(1);
        expect(sent).toEqual([]);
        expect(fields()).toEqual(LAST_YEAR);
      });
      it("sends them after a yes", async () => {
        const { sent } = await save({});
        expect(sent).toEqual([
          [
            "hm-set-vacation",
            { from: "2026-01-10T09:00:00.000Z", until: "2027-01-20T17:00:00.000Z" },
          ],
        ]);
      });
      it.each([
        ["date", "panel.house.now_date"],
        ["either", "panel.house.now_either"],
        ["arrival", "panel.house.now_arrival"],
      ] as const)(
        "says that it starts now, also with people at home, and until when (%s)",
        async (vacationEnd, key) => {
          const { questions } = await save({ vacationEnd });
          expect(questions[0]).toBe(
            [t("panel.house.now_starts"), t(key, { until }), t("panel.house.now_question")].join(
              " ",
            ),
          );
        },
      );
      it("says that a mode set by hand comes first while it holds", async () => {
        const { questions } = await save({
          mode: "home",
          reason: "forced",
          forced: true,
          forcedRule: "change",
        });
        expect(questions[0]).toContain(t("panel.house.now_forced"));
      });
      it("says that a keep-home entity comes first while it is on", async () => {
        const guests = { ref: "ha:input_boolean.guests", on: true };
        const { questions } = await save({ reason: "keep_home", keepHome: [guests] }, true, NAMES);
        expect(questions[0]).toContain(t("panel.house.now_kept", { names: "Guests" }));
      });
      it("does not ask for a start to come", async () => {
        const { press, questions, type } = await mount();
        await type(RANGE_FIELDS);
        await press("button.vacation-set");
        expect(questions).toEqual([]);
      });
      it("sends a new end of one that has begun without asking", async () => {
        const { press, questions, sent, type } = await mount({ planned: RUNNING });
        await type([toLocalField(RUNNING.from, ZONE), "2026-12-24T10:00"]);
        await press("button.vacation-set");
        expect(questions).toEqual([]);
        expect(sent).toHaveLength(1);
      });
      it("takes the time of the press, not that of the last state", async () => {
        const { element, press, questions, type } = await mount();
        await type(["2026-12-17T13:10", "2026-12-20T10:00"]);
        element.clock = () => NOW + 11 * 60 * 1000;
        await press("button.vacation-set");
        expect(questions[0]).toContain(t("panel.house.now_starts"));
      });
      it("does not ask for an end that is over, which the server refuses", async () => {
        const { press, questions, type } = await mount();
        await type(["2026-01-10T10:00", "2026-01-20T18:00"]);
        await press("button.vacation-set");
        expect(questions).toEqual([]);
      });
    });

    describe("With Home until Auto in force", () => {
      const forced = {
        mode: "home",
        reason: "forced",
        forced: true,
        forcedRule: "cleared",
      } as const;
      it("asks before saving dates to come, and sends nothing without a yes", async () => {
        const { press, questions, sent, type } = await mount(forced, { yes: false });
        await type(RANGE_FIELDS);
        await press("button.vacation-set");
        expect(questions).toHaveLength(1);
        expect(questions[0]).toContain(t("panel.house.ask_blocked", { mode: "Home" }));
        expect(sent).toEqual([]);
      });
      it("says under the modes that the vacation has no effect until Auto", async () => {
        const { text } = await mount({ ...forced, planned: RANGE });
        expect(text(".lasts-rule")).toContain(t("panel.house.lasts_blocks_home"));
      });
      it("says of a trip from the calendar that it will not begin", async () => {
        const { text } = await mount({ ...forced, calendar: EVENT });
        expect(text(".event-rule")).toBe(
          [
            t("panel.house.range_blocked"),
            t("panel.house.event_ends"),
            t("panel.house.event_first_day"),
          ].join(" "),
        );
      });
      it("says of one that has begun that it is on hold until Auto", async () => {
        const { text } = await mount({ ...forced, calendar: STARTED });
        expect(text(".event-rule")).toContain(t("panel.house.hold_blocked"));
      });
      it("says it without trackers too", async () => {
        const { text } = await mount({ ...untracked, ...forced, calendar: EVENT });
        expect(text(".event-rule")).toBe(
          `${t("panel.house.range_blocked")} ${t("panel.house.event_untracked")}`,
        );
      });
    });

    describe("With what a planned vacation does to the rooms", () => {
      it("says to what they cool from the start, in normal text", async () => {
        const { element, text } = await mount({}, { view: WARM_HOUSE });
        expect(text(".vacation-effect")).toContain(t("panel.house.cools_all", { celsius: "8 °C" }));
        expect(find(element, ".vacation-effect").matches(".muted")).toBe(false);
      });
      const byHand = { reason: "forced", forced: true, forcedRule: "cleared" } as const;
      const empty = { occupied: false, trackers: [tracker("away")] } as const;
      const people = { occupied: true, trackers: [tracker("home")] } as const;
      it.each([
        ["Home until Auto", { ...people, ...byHand, mode: "home" }],
        ["Away until Auto", { ...people, ...byHand, mode: "away" }],
        [
          "Vacation without trackers",
          { ...untracked, ...byHand, mode: "vacation", forcedRule: "change" },
        ],
        [
          "Home without trackers, which lasts through it",
          { ...untracked, ...byHand, mode: "home", forcedRule: "change" },
        ],
      ] as const)("says nothing of it under a mode that outlasts it: %s", async (_, house) => {
        for (const planned of [undefined, RANGE]) {
          const dates = planned === undefined ? {} : { planned };
          const { element } = await mount({ ...house, ...dates }, { view: WARM_HOUSE });
          expect(maybe(element, ".vacation-effect")).toBeUndefined();
        }
      });
      it("says it under a Home that ends as they leave", async () => {
        const house = { ...people, ...byHand, mode: "home", forcedRule: "change" } as const;
        const { text } = await mount(house, { view: WARM_HOUSE });
        expect(text(".vacation-effect")).toContain("8 °C");
      });
      it("says how long the mode lasts instead of an Away or Vacation until someone comes", async () => {
        const house = { ...empty, ...byHand, mode: "away", forcedRule: "change" } as const;
        const { text } = await mount({ ...house, vacationEnd: "date" }, { view: WARM_HOUSE });
        expect(text(".vacation-effect")).toBe(
          `${t("panel.house.lasts_empty", { mode: t("house.mode.away") })} ${t("panel.house.outlasts", { warm: "4 h" })}`,
        );
      });
      it("says what comes after the end in normal text too", async () => {
        const { element } = await mount({ planned: RANGE }, { view: WARM_HOUSE });
        expect(find(element, ".range-rule").matches(".muted")).toBe(false);
      });
      it("calls its end the time from which the house is heated again", async () => {
        const english = await mount();
        expect(english.text(".vacation-plan")).toContain("Heat again from");
        const russian = await mount({}, { language: "ru" });
        expect(russian.text(".vacation-plan")).toContain("Снова греть с");
      });
    });

    describe("With the vacation running and nobody home", () => {
      const running = {
        mode: "vacation",
        reason: "planned",
        planned: RUNNING,
        occupied: false,
        trackers: [tracker("away")],
      } as const;
      it("says beside Clear that the house stays warm only for the Away delay", async () => {
        const { element, text } = await mount(running, { view: WARM_HOUSE });
        expect(text(".clear-note")).toMatch(/heated only until .* and then goes to Away\./);
        expect(find(element, ".vacation-clear").getAttribute("aria-describedby")).toBe(
          find(element, ".clear-note").id,
        );
      });
      it("says nothing there with somebody home", async () => {
        const house = { ...running, occupied: true, trackers: [tracker("home")] } as const;
        const { element } = await mount(house, { view: WARM_HOUSE });
        expect(maybe(element, ".clear-note")).toBeUndefined();
        expect(find(element, ".vacation-clear").hasAttribute("aria-describedby")).toBe(false);
      });
    });

    describe("With a year of two digits, which the browser keeps as 0026", () => {
      it("says that the date is not complete, and sends nothing", async () => {
        const { sent, questions, press, text, type } = await mount();
        await type(["0026-12-30T10:00", "2027-01-05T10:00"]);
        await press("button.vacation-set");
        expect(text(".vacation-error")).toBe(t("panel.house.range_incomplete"));
        expect([sent, questions]).toEqual([[], []]);
      });
      it("tells the browser the earliest year of both fields", async () => {
        const { element } = await mount();
        for (const name of ["from", "until"]) {
          expect(find(element, `.vacation-${name}`).getAttribute("min")).toBe("2000-01-01T00:00");
        }
      });
    });

    describe("With the planning text", () => {
      const withCalendar = (house: Partial<HouseView>) =>
        mount(house, { view: { seasonsAndModes: settingsWith(30, "ha:calendar.family") } });
      it("says that a range by hand begins with people at home", async () => {
        const { text } = await mount();
        expect(text(".vacation-effect")).toMatch(/begins at its start, even with people at home/);
        expect(text(".vacation-hint")).toBe(t("panel.house.vacation_hint"));
      });
      it("says with a calendar that a trip from there waits for an empty house", async () => {
        expect((await withCalendar({})).text(".vacation-hint")).toContain(
          t("panel.house.vacation_hint_calendar"),
        );
      });
      it("says nothing of it without trackers, where a trip waits for nobody", async () => {
        expect((await withCalendar(untracked)).text(".vacation-hint")).not.toContain(
          t("panel.house.vacation_hint_calendar"),
        );
      });
    });

    describe("With a range past its end that waits for an arrival", () => {
      const waiting = {
        mode: "vacation",
        reason: "planned",
        vacationEnd: "arrival",
        planned: OVER,
      } as const;
      it("leaves the fields empty", async () => {
        const { fields } = await mount(waiting);
        expect(fields()).toEqual(EMPTY);
      });
      it("says that it lasts until someone comes home", async () => {
        const { text } = await mount(waiting);
        expect(text(".range-rule")).toBe(t("panel.house.range_over"));
      });
      it("can be cleared", async () => {
        const { press, sent } = await mount(waiting);
        await press("button.vacation-clear");
        expect(sent).toEqual([["hm-clear-vacation", {}]]);
      });
      it("is no range any more with another end rule, or without trackers", async () => {
        for (const over of [{ vacationEnd: "date" }, { vacationEnd: "either" }, untracked]) {
          const { button, fields } = await mount({ ...waiting, ...(over as Partial<HouseView>) });
          expect(fields()).toEqual(EMPTY);
          expect(button("button.vacation-clear").disabled).toBe(true);
        }
      });
    });

    describe("With a pause", () => {
      const paused = { mode: "home", reason: "near_home" } as const;
      it("says that someone is near home, and until when rooms warm", async () => {
        const { text } = await mount({ ...paused, pausedUntil: NOW + 30 * 60 * 1000 });
        expect(text(".now-note")).toBe(t("panel.house.near", { at: "13:30" }));
      });
      it("says that the vacation begins then when a range with `date` ends it", async () => {
        const from = NOW + 10 * 60 * 1000;
        const planned = { from, until: NOW + DAY };
        const { text } = await mount({ ...paused, pausedUntil: from, planned });
        expect(text(".now-note")).toBe(t("panel.house.near_vacation", { at: "13:10" }));
      });
      it("does not say that it begins then while a mode is forced", async () => {
        const from = NOW + 10 * 60 * 1000;
        const planned = { from, until: NOW + DAY };
        const { text } = await mount({ ...paused, forced: true, pausedUntil: from, planned });
        expect(text(".now-note")).toBe(t("panel.house.near", { at: "13:10" }));
      });
      it("says it without a time when the state has none", async () => {
        const { text } = await mount(paused);
        expect(text(".now-note")).toBe(t("panel.house.near_open"));
      });
      it("says nothing once that time is past", async () => {
        const { text } = await mount({ ...paused, pausedUntil: NOW });
        expect(text(".now-note")).toBe("");
      });
    });
  });

  describe("in Russian", () => {
    it("shows every text in Russian, with no place left open", async () => {
      const { all } = await mount(
        {
          mode: "home",
          reason: "near_home",
          pausedUntil: NOW + HOUR,
          planned: RANGE,
          vacationEnd: "either",
          calendar: { ...EVENT, title: "Отпуск" },
        },
        { language: "ru" },
      );
      expect(all()).not.toMatch(/[a-z{}]{3,}/i);
    });
  });

  describe("focus", () => {
    it("comes back to a button that was disabled during its call", async () => {
      const { button, press, refused } = await mount({ planned: RANGE });
      await press("button.vacation-clear");
      await refused("vacation", apiError("network"));
      expect(deepActive(document)).toBe(button("button.vacation-clear"));
    });
    it("goes to the mode in force when there is nothing left to save", async () => {
      const { accepted, button, press } = await mount();
      await press('button[data-mode="away"]');
      await press("button.mode-save");
      await accepted(awaySaved);
      expect(deepActive(document)).toBe(button('button[data-mode="auto"]'));
    });
    it("goes to Save vacation when the event goes with the focus on it", async () => {
      const { arrive, button } = await mount({ calendar: EVENT });
      button(IGNORE).focus();
      await arrive();
      expect(deepActive(document)).toBe(button("button.vacation-set"));
    });
    it("stays when another event comes", async () => {
      const { arrive, button } = await mount({ calendar: EVENT });
      button(IGNORE).focus();
      await arrive({ calendar: NEXT_EVENT });
      expect(deepActive(document)).toBe(button(IGNORE));
    });
    it("is not taken by an answer or a state when it was elsewhere", async () => {
      const { accepted, arrive, press } = await mount({ planned: RANGE });
      await press("button.vacation-clear");
      const other = document.createElement("button");
      document.body.append(other);
      mounted.push(other);
      other.focus();
      await accepted(cleared);
      await arrive();
      expect(deepActive(document)).toBe(other);
    });
    it("is not taken on opening", async () => {
      const { arrive } = await mount({ planned: RANGE, calendar: EVENT });
      await arrive();
      expect(deepActive(document)).toBeUndefined();
    });
  });
});

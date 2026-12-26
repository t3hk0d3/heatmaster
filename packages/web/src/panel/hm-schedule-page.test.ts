import type { RawSchedule } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import {
  configView,
  fail,
  houseHoldView,
  houseView,
  ok,
  roomView,
  seasonView,
  valveView,
} from "../../test/builders.ts";
import { deepText, find, findAll, leaveField, maybe, settled } from "../../test/dom.ts";
import { unmountPanels } from "../../test/panel.ts";
import { WORK, mountSchedulePanel } from "../../test/schedule-panel.ts";
import type { ScheduleHouse } from "../../test/schedule-panel.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents } from "./panel-events.ts";
import { addPoint, movePoint, removePoint, setValue, splitDays, weekOf } from "./week.ts";
import type { DraftWeek } from "./week.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  unmountPanels();
  vi.restoreAllMocks();
});

const COLD = [{ days: "all", temperature: { "00:00": "comfort" } }] as const;
const MILD = [{ days: "all", temperature: { "00:00": "eco" } }] as const;
const FREE: RawSchedule = {
  ...WORK,
  week: [{ days: "all", temperature: { "00:00": "eco", "07:00": 18.5 } }],
};
const EARLY = [{ days: "all", temperature: { "00:00": "eco", "05:00": "comfort" } }] as const;
const OWN_WINTER: RawSchedule = { ...WORK, seasons: { winter: COLD } };

type EditorEvent = "hm-edit-week" | "hm-select-point" | "hm-show-advanced" | "hm-invalid-text";

/** The panel on the page, with a plain element in the editor's place that reports as one does. */
async function open(house: ScheduleHouse = {}) {
  const panel = await mountSchedulePanel(house);
  const editor = document.createElement("div");
  panel.page().renderRoot.append(editor);
  return {
    ...panel,
    report: async <K extends EditorEvent>(name: K, detail: PanelEvents[K]) => {
      emit(editor, name, detail);
      await settled(panel.app);
    },
  };
}

/** The shown view's editor. */
const weekElement = (page: HTMLElement) => maybe(page, ".week-editor");
const shownWeek = (page: HTMLElement): DraftWeek | undefined =>
  (weekElement(page) as HTMLElementTagNameMap["hm-week-presets"] | undefined)?.week;
const saveButton = (page: HTMLElement) => find(page, ".bar .save") as HTMLButtonElement;
const seasonButton = (season: string): string => `.week-for button[data-week="${season}"]`;
/** The weeks that are marked as in force now. */
const marked = (page: HTMLElement) =>
  findAll(page, ".week-for button")
    .filter((button) => button.querySelector(".now") !== null)
    .map((button) => button.dataset.week);
const pressed = (page: HTMLElement, selector: string) =>
  find(page, selector).getAttribute("aria-pressed");

/** What a browser does to a focused button that is disabled; happy-dom leaves the focus on it. */
const blurred = (button: HTMLElement): void => {
  button.blur();
};

describe("hm-schedule-page", () => {
  describe("render", () => {
    describe("With a family member", () => {
      it("shows the weeks locked and never asks for the config", async () => {
        const { page, client, click } = await open({
          me: { role: "family" },
          schedules: [OWN_WINTER],
        });
        expect(shownWeek(page())).toEqual(weekOf(COLD));
        expect(page().editor?.locked).toBe(true);
        await click(seasonButton("default"));
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(page().editor?.locked).toBe(true);
        await click(seasonButton("winter"));
        expect((find(page(), "select.season") as HTMLSelectElement).disabled).toBe(true);
        expect(maybe(page(), "button.copy")).toBeUndefined();
        expect(deepText(find(page(), ".lock-hint"))).toBe(en["panel.locked"]);
        expect(client.config).not.toHaveBeenCalled();
      });
    });

    describe("With an admin", () => {
      it("names the schedule, how many rooms use it and the preset temperatures", async () => {
        const { page } = await open();
        expect(deepText(find(page(), "h2[data-page-title]"))).toBe("Work");
        expect(find(page(), "a.back").getAttribute("href")).toBe("#/schedules");
        const text = deepText(find(page(), ".head"));
        expect(text).toContain("Used by rooms: 2");
        expect(text).toContain("Comfort 20.0 °C");
        expect(text).toContain("Eco 17.0 °C");
        expect(text).toContain("Frost 7.0 °C");
        expect(text).not.toContain("Boost");
      });
    });

    describe("With Boost in a week", () => {
      it("names its temperature too", async () => {
        const boosted: RawSchedule = {
          ...WORK,
          seasons: { winter: [{ days: "all", temperature: { "00:00": "boost" } }] },
        };
        const { page } = await open({ schedules: [boosted] });
        expect(deepText(find(page(), ".head"))).toContain("Boost 24.0 °C");
      });
    });

    describe("With a room that has its own Comfort 21", () => {
      it("names the room and 21 °C", async () => {
        const { page } = await open({
          state: {
            rooms: [
              roomView({
                name: "Bath",
                scheduleId: "work",
                presets: { comfort: 21, eco: 17, frost: 7, boost: 24 },
              }),
              roomView({
                roomId: "hall",
                name: "Hall",
                scheduleId: "work",
                presets: { comfort: 20, eco: 17, frost: 7, boost: 24 },
              }),
            ],
          },
        });
        const lines = findAll(page(), ".own-presets").map(deepText);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("Bath");
        expect(lines[0]).toContain("Comfort 21.0 °C");
        expect(lines[0]).not.toContain("Eco");
      });
    });

    describe("With Winter in force and an own Winter week (M1)", () => {
      it("opens on Winter, and marks that button as the one in force now", async () => {
        const { page } = await open({ schedules: [OWN_WINTER] });
        expect(shownWeek(page())).toEqual(weekOf(COLD));
        expect(pressed(page(), seasonButton("winter"))).toBe("true");
        expect(marked(page())).toEqual(["winter"]);
        expect(deepText(find(page(), seasonButton("winter")))).toBe("Winter · now");
      });

      it("says that the Winter week applies now", async () => {
        const { page } = await open({ schedules: [OWN_WINTER] });
        expect(deepText(find(page(), ".in-force"))).toBe("The Winter week applies now");
      });

      it("goes by the saved schedule, not by the draft", async () => {
        const { page, click, choose } = await open({ schedules: [OWN_WINTER] });
        await click(seasonButton("winter"));
        await choose("select.season", "off");
        expect(deepText(find(page(), ".in-force"))).toBe("The Winter week applies now");
      });
    });

    describe("With Winter in force and no own week", () => {
      it("opens on Default, marked as in force now", async () => {
        const { page } = await open();
        expect(pressed(page(), seasonButton("default"))).toBe("true");
        expect(marked(page())).toEqual(["default"]);
      });
    });

    describe("With another week chosen, or one drawn in the draft only", () => {
      it("goes on marking the saved week in force", async () => {
        const { page, click, choose } = await open();
        await click(seasonButton("winter"));
        await choose("select.season", "week");
        expect(pressed(page(), seasonButton("winter"))).toBe("true");
        expect(marked(page())).toEqual(["default"]);
      });
    });

    describe("With a choice of another week", () => {
      it("keeps the choice when the season or the state changes", async () => {
        const { page, click, elsewhere, arrive } = await open({ schedules: [OWN_WINTER] });
        await click(seasonButton("summer"));
        await arrive({ season: seasonView({ season: "autumn_spring" }) });
        expect(pressed(page(), seasonButton("summer"))).toBe("true");
        elsewhere(WORK);
        await arrive();
        expect(pressed(page(), seasonButton("summer"))).toBe("true");
      });
    });

    describe("With the week it opened on left as it is", () => {
      it("stays there after a season change and after a save, and moves the mark", async () => {
        const { page, click, choose, arrive, saved } = await open({ schedules: [OWN_WINTER] });
        await arrive({ season: seasonView({ season: "autumn_spring" }) });
        expect(pressed(page(), seasonButton("winter"))).toBe("true");
        expect(marked(page())).toEqual(["default"]);
        await arrive();
        await choose("select.season", "default");
        await click(".bar .save");
        await arrive();
        expect(saved()).toEqual(WORK);
        expect(pressed(page(), seasonButton("winter"))).toBe("true");
        expect(marked(page())).toEqual(["default"]);
      });
    });

    describe("With a hold in force, or the season off", () => {
      it("marks no week, and opens on the season's own week or the default one", async () => {
        const rooms = [roomView({ scheduleId: "work", house: houseHoldView({ mode: "away" }) })];
        const away = await open({ schedules: [OWN_WINTER], state: { rooms } });
        expect(marked(away.page())).toEqual([]);
        expect(pressed(away.page(), seasonButton("winter"))).toBe("true");
        unmountPanels();
        const off = await open({ state: { season: seasonView({ season: "summer" }) } });
        expect(marked(off.page())).toEqual([]);
        expect(pressed(off.page(), seasonButton("default"))).toBe("true");
      });
    });

    describe("With 0 of 3 valves up to date (M2)", () => {
      it.each(["family", "admin"] as const)(
        "says that the week applies now, and how many valves have the current settings, to everyone (%s)",
        async (role) => {
          const ids = ["a", "b", "c"];
          const { page } = await open({
            me: { role },
            state: {
              rooms: [roomView({ scheduleId: "work", valveIds: ids })],
              valves: ids.map((valveId) => valveView({ valveId, sync: "pending" })),
            },
          });
          const head = deepText(find(page(), ".head"));
          expect(head).toContain("The default week applies now (Winter)");
          expect(head).toContain("Valves up to date: 0 of 3");
        },
      );
    });

    describe("After an admin's own save, with valves not up to date yet", () => {
      it("counts the valves once, beside the save", async () => {
        const { page, click, choose, arrive } = await open({
          state: {
            rooms: [roomView({ scheduleId: "work", valveIds: ["a"] })],
            valves: [valveView({ valveId: "a", sync: "pending" })],
          },
        });
        const counts = () => deepText(page()).split("Valves up to date").length - 1;
        expect(counts()).toBe(1);
        await click(seasonButton("winter"));
        await choose("select.season", "off");
        await click(".bar .save");
        await arrive();
        expect(deepText(find(page(), ".after-save"))).toContain("Valves up to date: 0 of 1");
        expect(maybe(page(), ".behind")).toBeUndefined();
        expect(counts()).toBe(1);
        await choose("select.season", "default");
        expect(deepText(find(page(), ".behind"))).toBe("Valves up to date: 0 of 1");
        expect(counts()).toBe(1);
      });
    });

    describe("With a season that is unknown when the page opens", () => {
      it("keeps the week shown and marks the one in force once the season is known", async () => {
        const { page, arrive } = await open({
          schedules: [OWN_WINTER],
          state: { season: undefined } as never,
        });
        expect(pressed(page(), seasonButton("default"))).toBe("true");
        expect(marked(page())).toEqual([]);
        await arrive({ season: seasonView({ season: "winter" }) });
        expect(pressed(page(), seasonButton("default"))).toBe("true");
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(marked(page())).toEqual(["winter"]);
      });
    });

    describe("With every valve up to date", () => {
      it("says nothing about valves", async () => {
        const { page } = await open();
        expect(deepText(find(page(), ".head"))).not.toContain("Valves");
      });
    });

    describe("With Away in force for its rooms, and with an unknown season", () => {
      it("names Away instead of a week, and leaves the line out", async () => {
        const rooms = [roomView({ scheduleId: "work", house: houseHoldView({ mode: "away" }) })];
        const { page, arrive } = await open({ state: { rooms } });
        expect(deepText(find(page(), ".in-force"))).toBe("No week applies now: Away");
        await arrive({ season: undefined } as never);
        expect(maybe(page(), ".in-force")).toBeUndefined();
      });
    });

    describe("With a free temperature in a week", () => {
      it("opens in Advanced, and a later state does not change the view", async () => {
        const free: RawSchedule = {
          ...WORK,
          week: [{ days: "all", temperature: { "00:00": 18.5 } }],
        };
        const { page, elsewhere, arrive } = await open({ schedules: [free] });
        expect(pressed(page(), 'button[data-view="advanced"]')).toBe("true");
        elsewhere(WORK);
        await arrive();
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(pressed(page(), 'button[data-view="advanced"]')).toBe("true");
      });
    });

    describe("With a refusal left from an earlier visit", () => {
      it("dismisses it", async () => {
        const { app, page, client, click, choose, hash } = await open();
        client.apply.mockResolvedValue(
          fail("config_invalid", {
            issues: [{ path: "schedules[0].seasons.winter", code: "invalid", message: "no" }],
          }),
        );
        await click(seasonButton("winter"));
        await choose("select.season", "off");
        await click(".bar .save");
        expect(maybe(page(), ".field-error")).toBeDefined();
        hash.set("#/schedules");
        await settled(app);
        hash.set("#/schedules/work");
        await settled(app);
        expect(page().error).toBeUndefined();
        expect(maybe(page(), ".form-error")).toBeUndefined();
      });
    });

    describe("With a save refused only after the page was left and opened again", () => {
      it("dismisses the refusal, and shows no raw paths", async () => {
        const { app, page, client, click, choose, hash } = await open();
        let refuse: () => void = () => undefined;
        client.apply.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              refuse = () => {
                resolve(
                  fail("config_invalid", {
                    issues: [{ path: "schedules[0].week", code: "invalid", message: "no" }],
                  }),
                );
              };
            }),
        );
        await click(seasonButton("winter"));
        await choose("select.season", "off");
        await click(".bar .save");
        hash.set("#/schedules");
        await settled(app);
        hash.set("#/schedules/work");
        await settled(app);
        refuse();
        await settled(app);
        expect(page().error).toBeUndefined();
        expect(deepText(page())).not.toContain("schedules[");
      });
    });

    describe("With the address of another schedule", () => {
      it("starts afresh with that one", async () => {
        const other: RawSchedule = {
          id: "bath",
          name: "Bath plan",
          week: [{ days: "all", temperature: { "00:00": 22.5 } }],
        };
        const { app, page, click, report, hash } = await open({ schedules: [WORK, other] });
        await click(seasonButton("winter"));
        await report("hm-invalid-text", { reason: "not a time" });
        hash.set("#/schedules/bath");
        await settled(app);
        expect(shownWeek(page())).toEqual(weekOf(other.week));
        expect(pressed(page(), seasonButton("default"))).toBe("true");
        expect(pressed(page(), 'button[data-view="advanced"]')).toBe("true");
        expect(maybe(page(), ".bar")).toBeUndefined();
      });
    });
  });

  describe("Week for", () => {
    describe("With Winter chosen and no own week", () => {
      it("shows the default week, locked, and the choice for Winter", async () => {
        const { page, click } = await open();
        await click(seasonButton("winter"));
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(page().editor?.locked).toBe(true);
        expect((find(page(), "select.season") as HTMLSelectElement).value).toBe("default");
        expect(deepText(find(page(), ".season"))).toContain("In Winter");
      });

      it("takes no change of the week from an editor", async () => {
        const { page, click, report } = await open();
        await click(seasonButton("winter"));
        await report("hm-edit-week", { week: weekOf(COLD) });
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(maybe(page(), ".bar")).toBeUndefined();
      });
    });

    describe('With "Its own week" chosen', () => {
      it("starts it as a copy of the default week", async () => {
        const { page, click, choose, saved } = await open();
        await click(seasonButton("winter"));
        await choose("select.season", "week");
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(page().editor?.locked).toBe(false);
        await click(".bar .save");
        expect(saved()).toEqual({ ...WORK, seasons: { winter: WORK.week } });
      });
    });

    describe('With "Heating off" chosen, then "Its own week" again', () => {
      it("still has the week drawn before", async () => {
        const { page, click, choose, report } = await open();
        await click(seasonButton("winter"));
        await choose("select.season", "week");
        await report("hm-edit-week", { week: weekOf(COLD) });
        await choose("select.season", "off");
        expect(weekElement(page())).toBeUndefined();
        await choose("select.season", "week");
        expect(shownWeek(page())).toEqual(weekOf(COLD));
      });
    });

    describe('With "Copy from the default week" pressed', () => {
      it("replaces the Winter week in the draft", async () => {
        const { page, click, saved } = await open({ schedules: [OWN_WINTER] });
        await click(seasonButton("winter"));
        expect(shownWeek(page())).toEqual(weekOf(COLD));
        await click("button.copy");
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(saved()).toEqual(OWN_WINTER);
        expect(saveButton(page()).disabled).toBe(false);
      });

      describe("With a season week that differs from it", () => {
        it("asks first", async () => {
          const confirm = vi.fn(() => false);
          const { page, click } = await open({ schedules: [OWN_WINTER], confirm });
          await click("button.copy");
          expect(confirm).toHaveBeenCalledExactlyOnceWith(
            "Replace what is drawn for Winter with the default week?",
          );
          expect(shownWeek(page())).toEqual(weekOf(COLD));
          expect(maybe(page(), ".bar")).toBeUndefined();
        });
      });

      describe("With a season week equal to it", () => {
        it("does not ask", async () => {
          const confirm = vi.fn(() => false);
          const { page, click } = await open({
            schedules: [
              {
                ...WORK,
                seasons: {
                  winter: [
                    { days: "weekdays", temperature: WORK.week[0]?.temperature ?? {} },
                    { days: "weekend", temperature: WORK.week[0]?.temperature ?? {} },
                  ],
                },
              },
            ],
            confirm,
          });
          await click("button.copy");
          expect(confirm).not.toHaveBeenCalled();
          expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        });
      });
    });

    describe("With a week for Summer", () => {
      it("says that its rooms will also heat in Summer", async () => {
        const { page, click, choose } = await open();
        await click(seasonButton("summer"));
        expect(maybe(page(), ".summer-note")).toBeUndefined();
        await choose("select.season", "week");
        expect(deepText(find(page(), ".summer-note"))).toBe(en["panel.schedule.summer_heats"]);
      });
    });
  });

  describe("the view", () => {
    describe("With Advanced chosen, and with hm-show-advanced", () => {
      it("shows Advanced for the same week and point, and keeps the draft", async () => {
        const { page, click, report } = await open({ schedules: [OWN_WINTER] });
        await click(seasonButton("winter"));
        await report("hm-edit-week", { week: weekOf(WORK.week) });
        await report("hm-select-point", { block: 0, point: 1 });
        await click('button[data-view="advanced"]');
        expect(pressed(page(), 'button[data-view="advanced"]')).toBe("true");
        expect(page().editor).toMatchObject({ week: weekOf(WORK.week), block: 0, point: 1 });
        await click('button[data-view="presets"]');
        await report("hm-show-advanced", { block: 0, point: 2 });
        expect(pressed(page(), 'button[data-view="advanced"]')).toBe("true");
        expect(page().editor).toMatchObject({ week: weekOf(WORK.week), block: 0, point: 2 });
        expect(pressed(page(), seasonButton("winter"))).toBe("true");
      });
    });

    describe("With the selected point removed", () => {
      it("selects the last one left", async () => {
        const { page, report } = await open();
        await report("hm-select-point", { block: 0, point: 2 });
        await report("hm-edit-week", { week: weekOf(COLD) });
        expect(page().editor).toMatchObject({ block: 0, point: 0 });
      });
    });
  });

  describe("With Presets chosen", () => {
    const EDITOR = "hm-week-presets";
    const slotNames = (page: HTMLElement) =>
      findAll(page, EDITOR, ".slot").map((slot) => slot.getAttribute("aria-label"));
    const field = (page: HTMLElement, name: "from" | "to") =>
      find(page, EDITOR, `input.${name}`) as HTMLInputElement;
    /** Types without leaving the field. */
    const half = async (page: HTMLElement, name: "from" | "to", text: string) => {
      field(page, name).value = text;
      field(page, name).dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      await settled(page);
    };
    const type = async (page: HTMLElement, name: "from" | "to", text: string) => {
      await half(page, name, text);
      leaveField(field(page, name));
      await settled(page);
    };
    const splitWeekend = async (panel: Awaited<ReturnType<typeof open>>) => {
      const { page, click } = panel;
      await click(EDITOR, "button.split");
      for (const day of ["sat", "sun"]) {
        await click(EDITOR, "hm-days-dialog", `input[value="${day}"]`);
      }
      await click(EDITOR, "hm-days-dialog", "button.apply");
      expect(page().editor).toMatchObject({ block: 1 });
    };

    it("shows that editor for the chosen week", async () => {
      const { page, click } = await open({ schedules: [OWN_WINTER] });
      await click(seasonButton("default"));
      expect(slotNames(page())).toHaveLength(3);
      await click(seasonButton("winter"));
      expect(slotNames(page())).toEqual(["Every day, 00:00–24:00, Comfort"]);
      await click('button[data-view="advanced"]');
      expect(maybe(page(), EDITOR)).toBeUndefined();
    });

    it("takes an edit made in it into the draft, and shows the Save bar", async () => {
      const { page, click, saved } = await open();
      expect(maybe(page(), ".bar")).toBeUndefined();
      await click(EDITOR, '.slot[data-point="1"]');
      await type(page(), "to", "21:30");
      expect(slotNames(page())[1]).toBe("Every day, 07:00–21:30, Comfort");
      expect(saveButton(page()).disabled).toBe(false);
      await click(".bar .save");
      expect(saved()?.week).toEqual([
        { days: "all", temperature: { "00:00": "eco", "07:00": "comfort", "21:30": "eco" } },
      ]);
    });

    it("keeps a split whose days are still equal while one part is edited", async () => {
      const panel = await open();
      const { page, click, saved, arrive } = panel;
      await splitWeekend(panel);
      expect(saveButton(page()).disabled).toBe(true);
      expect(deepText(find(page(), ".bar"))).toContain(en["panel.schedule.held.equal_days"]);
      await arrive();
      expect(page().editor?.week).toHaveLength(2);
      await click(EDITOR, '.slot[data-block="1"][data-point="1"]');
      await type(page(), "from", "09:00");
      expect(page().editor?.week).toHaveLength(2);
      expect(saveButton(page()).disabled).toBe(false);
      await click(".bar .save");
      expect(saved()?.week).toEqual([
        {
          days: "weekdays",
          temperature: { "00:00": "eco", "07:00": "comfort", "22:00": "eco" },
        },
        { days: "weekend", temperature: { "00:00": "eco", "09:00": "comfort", "22:00": "eco" } },
      ]);
    });

    it("keeps Save disabled for an invalid time until Discard shows the week's again", async () => {
      const { page, click } = await open();
      await type(page(), "to", "25:00");
      expect(saveButton(page()).disabled).toBe(true);
      expect(deepText(find(page(), ".bar"))).toContain(en["panel.slot.not_time"]);
      await click(".bar .discard");
      expect(field(page(), "to").value).toBe("07:00");
      expect(maybe(page(), ".bar")).toBeUndefined();
    });

    describe("With a time typed and its field not left", () => {
      const THEIRS: RawSchedule = {
        ...WORK,
        week: [
          {
            days: "all",
            temperature: { "00:00": "eco", "05:00": "frost", "09:00": "comfort", "22:00": "eco" },
          },
        ],
      };

      it("keeps the week it was typed for when another revision arrives", async () => {
        const { page, click, elsewhere, arrive, saved } = await open();
        await click(EDITOR, '.slot[data-point="1"]');
        await half(page(), "from", "08:00");
        elsewhere(THEIRS);
        await arrive();
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        leaveField(field(page(), "from"));
        await settled(page());
        expect(shownWeek(page())).toEqual(movePoint(weekOf(WORK.week), 0, 1, 480));
        await click(".bar .save");
        expect(saved()).toEqual(THEIRS);
        expect(maybe(page(), '.part[data-part="week"] .conflict')).toBeDefined();
      });

      it("counts as unsaved: the bar shows, and leaving the page asks first", async () => {
        const confirm = vi.fn(() => false);
        const { app, page, hash } = await open({ confirm });
        await half(page(), "to", "07:3");
        expect(deepText(find(page(), ".bar .unsaved-text"))).toBe(
          "Changes are not saved: Default week",
        );
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledOnce();
        expect(hash.get()).toBe("#/schedules/work");
        expect(field(page(), "to").value).toBe("07:3");
      });

      it("is saved by one press of Save, with an edit made before or without one", async () => {
        const { page, click, saved } = await open();
        await click(EDITOR, '.slot[data-point="1"]');
        await half(page(), "to", "21:30");
        expect(saveButton(page()).disabled).toBe(false);
        await click(".bar .save");
        expect(saved()?.week).toEqual([
          { days: "all", temperature: { "00:00": "eco", "07:00": "comfort", "21:30": "eco" } },
        ]);
        expect(maybe(page(), ".bar")).toBeUndefined();
        await type(page(), "from", "06:00");
        await half(page(), "to", "21:00");
        await click(".bar .save");
        expect(saved()?.week).toEqual([
          { days: "all", temperature: { "00:00": "eco", "06:00": "comfort", "21:00": "eco" } },
        ]);
      });

      it("saves nothing and says why when it cannot be taken", async () => {
        const { page, client, click } = await open();
        await click(EDITOR, '.slot[data-point="1"]');
        await type(page(), "from", "06:00");
        await half(page(), "to", "21:3");
        await click(".bar .save");
        expect(client.apply).not.toHaveBeenCalled();
        expect(deepText(find(page(), EDITOR, ".field-error"))).toBe(en["panel.slot.not_time"]);
        expect(saveButton(page()).disabled).toBe(true);
      });

      it.each(["the time typed back", "Discard", "another week", "another view", "a season off"])(
        "is let go of with %s, and the page follows the config again",
        async (how) => {
          const { page, click, choose, elsewhere, arrive } = await open({
            schedules: [OWN_WINTER],
          });
          await click(seasonButton(how === "a season off" ? "winter" : "default"));
          if (how === "a season off") expect(maybe(page(), ".bar")).toBeUndefined();
          else await half(page(), "to", "07:3");
          const steps: Readonly<Record<string, () => Promise<void>>> = {
            "the time typed back": () => half(page(), "to", "07:00"),
            Discard: () => click(".bar .discard"),
            "another week": () => click(seasonButton("winter")),
            "another view": () => click('button[data-view="advanced"]'),
            "a season off": async () => {
              await choose("select.season", "off");
              await click(".bar .discard");
            },
          };
          await steps[how]?.();
          expect(maybe(page(), ".bar")).toBeUndefined();
          elsewhere({ ...WORK, week: MILD });
          await arrive();
          await click(seasonButton("default"));
          expect(shownWeek(page())).toEqual(weekOf(MILD));
        },
      );
    });

    describe("With the dialog's change made", () => {
      const change = async (
        button: "split" | "copy",
        days: readonly string[],
        week: RawSchedule["week"],
      ) => {
        const { page, click } = await open({ schedules: [{ ...WORK, week }] });
        find(page(), EDITOR, `button.${button}`).focus();
        await click(EDITOR, `button.${button}`);
        for (const day of days) {
          await click(EDITOR, "hm-days-dialog", `input[value="${day}"]`);
        }
        await click(EDITOR, "hm-days-dialog", "button.apply");
        expect((find(page(), EDITOR, `button.${button}`) as HTMLButtonElement).disabled).toBe(true);
        return deepActive(document)?.getAttribute("aria-label");
      };

      it("gives the focus to the selected slot after one day is split off", async () => {
        expect(await change("split", ["fri"], [...WORK.week])).toBe("Fri, 00:00–07:00, Eco");
      });

      it("gives it to the selected slot after a copy to all other days", async () => {
        const week = [
          { days: "weekdays", temperature: { "00:00": "eco" } },
          { days: "weekend", temperature: { "00:00": "comfort" } },
        ] as const;
        expect(await change("copy", ["sat", "sun"], week)).toBe("Every day, 00:00–24:00, Eco");
      });
    });

    describe("With a point chosen right after the page was first drawn", () => {
      it("keeps it chosen", async () => {
        // A family member's page reads no config, so nothing draws it again before that.
        const { page, report } = await open({ me: { role: "family" } });
        await report("hm-select-point", { block: 0, point: 1 });
        expect(page().editor).toMatchObject({ point: 1, chosen: true });
      });
    });

    describe("With the address changed from one schedule to another", () => {
      const other: RawSchedule = { ...WORK, id: "other", name: "Other", week: EARLY };
      const moved = async () => {
        const panel = await open({ schedules: [WORK, other] });
        panel.hash.set("#/schedules/other");
        await settled(panel.app);
        return panel;
      };
      it("keeps a half-typed time through the next state", async () => {
        const { page, arrive } = await moved();
        const field = find(page(), EDITOR, "input.to") as HTMLInputElement;
        field.focus();
        field.value = "05:3";
        field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        await settled(page());
        await arrive();
        expect(field.value).toBe("05:3");
      });
      it("keeps the days dialog open through the next state", async () => {
        const { page, click, arrive } = await moved();
        await click(EDITOR, "button.split");
        await arrive();
        expect(maybe(page(), EDITOR, "hm-days-dialog", "button.apply")).toBeDefined();
      });
    });

    describe("With the week changed elsewhere while the days dialog is open", () => {
      const SPLIT = [
        { days: "weekdays", temperature: { "00:00": "eco" } },
        { days: "weekend", temperature: { "00:00": "comfort" } },
      ] as const;
      const copying = async () => {
        const panel = await open({ schedules: [{ ...WORK, week: SPLIT }] });
        await panel.click(EDITOR, 'button[data-block="1"]');
        await panel.click(EDITOR, "button.copy");
        await panel.click(EDITOR, "hm-days-dialog", 'input[value="mon"]');
        return panel;
      };
      const applyButton = (page: HTMLElement) =>
        maybe(page, EDITOR, "hm-days-dialog", "button.apply");
      it("closes it, as the same place may be other days", async () => {
        const { page, elsewhere, arrive } = await copying();
        elsewhere({
          ...WORK,
          week: [
            { days: ["mon"], temperature: { "00:00": "frost" } },
            { days: ["tue", "wed", "thu", "fri"], temperature: { "00:00": "eco" } },
            { days: "weekend", temperature: { "00:00": "comfort" } },
          ],
        });
        await arrive();
        expect(applyButton(page())).toBeUndefined();
        expect(maybe(page(), ".bar")).toBeUndefined();
      });
      it("leaves it open for a state with the same week", async () => {
        const { page, elsewhere, arrive } = await copying();
        elsewhere({ ...WORK, name: "Weekdays", week: SPLIT });
        await arrive();
        expect(applyButton(page())).toBeDefined();
      });
    });

    it('opens Advanced at that point after "Edit in Advanced", with the focus on it', async () => {
      const { page, click } = await open({ schedules: [FREE] });
      await click('button[data-view="presets"]');
      await click(EDITOR, '.slot[data-point="1"]');
      find(page(), EDITOR, "button.advanced").focus();
      await click(EDITOR, "button.advanced");
      const advanced = [find(page(), "hm-week-advanced"), "hm-week-plot"] as const;
      expect(deepActive(document)).toBe(find(...advanced, '.handle[data-point="1"]'));
      expect(page().editor).toMatchObject({ block: 0, point: 1 });
      expect(find(page(), "hm-week-advanced", "tr[aria-current]").dataset.point).toBe("1");
    });
  });

  describe('With "Edit in Advanced" while the preset temperatures are not known', () => {
    it("moves the focus to the point's row, as there is no curve", async () => {
      const { page, click, push } = await open({ schedules: [FREE] });
      const state = page().state;
      if (state === undefined) throw new Error("the page has no state");
      const unknown = { ...state };
      Reflect.deleteProperty(unknown, "presets");
      await push(unknown);
      await click('button[data-view="presets"]');
      await click("hm-week-presets", '.slot[data-point="1"]');
      find(page(), "hm-week-presets", "button.advanced").focus();
      await click("hm-week-presets", "button.advanced");
      expect(deepActive(document)).toBe(
        find(page(), "hm-week-advanced", 'tr[data-point="1"] select.snap'),
      );
    });
  });

  describe("With Advanced chosen", () => {
    const EDITOR = "hm-week-advanced";
    const field = (page: HTMLElement, name: string) =>
      find(page, EDITOR, `input.${name}`) as HTMLInputElement;
    /** Types without leaving the field. */
    const half = async (page: HTMLElement, name: string, text: string) => {
      field(page, name).focus();
      await settled(page);
      field(page, name).value = text;
      field(page, name).dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      await settled(page);
    };
    const openAdvanced = async (house: ScheduleHouse = {}) => {
      const panel = await open(house);
      await panel.click('button[data-view="advanced"]');
      return panel;
    };
    const plot = (page: HTMLElement) => find(page, EDITOR, "hm-week-plot", ".plot");
    const pointer = async (page: HTMLElement, type: string, x: number, y: number) => {
      const on =
        type === "pointerdown"
          ? find(page, EDITOR, "hm-week-plot", '.handle[data-point="1"]')
          : plot(page);
      on.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          isPrimary: true,
          clientX: x,
          clientY: y,
          bubbles: true,
          composed: true,
        }),
      );
      await settled(page);
    };
    /** Drags the 07:00 point to 08:00 without releasing it. */
    const drag = async (page: HTMLElement) => {
      plot(page).getBoundingClientRect = () => new DOMRect(0, 0, 1440, 160);
      await pointer(page, "pointerdown", 420, 60);
      await pointer(page, "pointermove", 480, 60);
    };

    it("shows that editor for the chosen week", async () => {
      const { page, click } = await openAdvanced({ schedules: [OWN_WINTER] });
      await click(seasonButton("default"));
      expect(findAll(page(), EDITOR, "tbody tr")).toHaveLength(3);
      await click(seasonButton("winter"));
      expect(findAll(page(), EDITOR, "tbody tr")).toHaveLength(1);
    });

    it("takes an edit made in it into the draft, and shows the Save bar", async () => {
      const { page, click, saved } = await openAdvanced();
      await half(page(), "degrees-1", "20.5");
      leaveField(field(page(), "degrees-1"));
      await settled(page());
      expect(saveButton(page()).disabled).toBe(false);
      await click(".bar .save");
      expect(saved()?.week).toEqual([
        { days: "all", temperature: { "00:00": "eco", "07:00": 20.5, "22:00": "eco" } },
      ]);
    });

    describe("typing", () => {
      describe("With a half-typed value and another admin's revision", () => {
        it("keeps the old week on the page, so that the value lands on the point it was typed for", async () => {
          const { page, elsewhere, arrive } = await openAdvanced();
          await half(page(), "degrees-1", "21");
          elsewhere({
            ...WORK,
            week: [
              { days: "all", temperature: { "00:00": "eco", "05:00": "frost", "07:00": "eco" } },
            ],
          });
          await arrive();
          expect(field(page(), "degrees-1").value).toBe("21");
          leaveField(field(page(), "degrees-1"));
          await settled(page());
          expect(shownWeek(page())).toEqual(
            setValue(weekOf(WORK.week), 0, 1, { preset: undefined, temperature: 21 }),
          );
        });
      });

      describe("With Save activated while the field has the focus", () => {
        it("saves the typed value", async () => {
          const { page, click, saved } = await openAdvanced();
          await half(page(), "degrees-1", "21");
          await click(".bar .save");
          expect(saved()?.week).toEqual([
            { days: "all", temperature: { "00:00": "eco", "07:00": 21, "22:00": "eco" } },
          ]);
        });
      });

      describe("With a value that cannot be taken", () => {
        it("keeps Save disabled with the reason until another point is chosen", async () => {
          const { page } = await openAdvanced();
          await half(page(), "degrees-1", "40");
          leaveField(field(page(), "degrees-1"));
          await settled(page());
          expect(saveButton(page()).disabled).toBe(true);
          expect(deepText(find(page(), ".bar"))).toContain(en["panel.point.not_degrees"]);
          field(page(), "degrees-2").focus();
          await settled(page());
          expect(maybe(page(), ".bar")).toBeUndefined();
          expect(field(page(), "degrees-1").value).toBe("20");
        });
      });
    });

    describe("With a point dragged and not released", () => {
      it("keeps the week under it when another revision arrives", async () => {
        const { page, elsewhere, arrive, click } = await openAdvanced();
        await drag(page());
        elsewhere({ ...WORK, week: MILD });
        await arrive();
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        await pointer(page(), "pointerup", 480, 60);
        expect(shownWeek(page())).toEqual(movePoint(weekOf(WORK.week), 0, 1, 480));
        await click(".bar .save");
        expect(maybe(page(), '.part[data-part="week"] .conflict')).toBeDefined();
      });

      it("follows the config again once Escape put the point back", async () => {
        const { page, elsewhere, arrive } = await openAdvanced();
        await drag(page());
        elsewhere({ ...WORK, week: MILD });
        await arrive();
        find(page(), EDITOR, "hm-week-plot", '.handle[data-point="1"]').dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
        );
        await settled(page());
        expect(maybe(page(), ".bar")).toBeUndefined();
        expect(shownWeek(page())).toEqual(weekOf(MILD));
      });

      it("is not written by Save, which writes the changes made before it", async () => {
        const { page, click, saved } = await openAdvanced();
        await half(page(), "time-2", "21:00");
        await drag(page());
        await click(".bar .save");
        await pointer(page(), "pointerup", 480, 60);
        expect(saved()?.week).toEqual([
          { days: "all", temperature: { "00:00": "eco", "07:00": "comfort", "21:00": "eco" } },
        ]);
        expect(maybe(page(), ".bar")).toBeUndefined();
      });

      it.each(["Discard", "another view", "another week"])("is let go of with %s", async (how) => {
        const { page, click } = await openAdvanced({ schedules: [OWN_WINTER] });
        await click(seasonButton("default"));
        await drag(page());
        if (how === "Discard") await click(".bar .discard");
        else if (how === "another view") await click('button[data-view="presets"]');
        else await click(seasonButton("winter"));
        expect(maybe(page(), ".bar")).toBeUndefined();
        expect(page().typing).toBe(false);
      });
    });

    describe("With a finger on the curve (T11e)", () => {
      /** Swipes from a point's handle; `drags`: the point went along, else the page scrolls. */
      const swipe = async (page: HTMLElement, point: number) => {
        const area = plot(page);
        area.getBoundingClientRect = () => new DOMRect(0, 0, 1440, 160);
        const handle = find(page, EDITOR, "hm-week-plot", `.handle[data-point="${String(point)}"]`);
        const free = getComputedStyle(handle).touchAction !== "none";
        const x =
          shownWeek(page)?.[(page as HTMLElementTagNameMap["hm-schedule-page"]).editor?.block ?? 0]
            ?.points[point]?.minute ?? 0;
        const before = shownWeek(page);
        const send = async (type: string, on: HTMLElement, y: number) => {
          on.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 1,
              pointerType: "touch",
              isPrimary: true,
              clientX: x,
              clientY: y,
              bubbles: true,
              composed: true,
            }),
          );
          await settled(page);
        };
        await send("pointerdown", handle, 100);
        await send("pointermove", area, 60);
        await send("pointerup", area, 60);
        const drags = shownWeek(page) !== before;
        // The browser scrolls exactly when nothing is dragged.
        expect(free).toBe(!drags);
        return drags;
      };
      const selectedPoint = (page: HTMLElement): number =>
        (page as HTMLElementTagNameMap["hm-schedule-page"]).editor?.point ?? -1;
      const tap = async (page: HTMLElement, point: number) => {
        const handle = find(page, EDITOR, "hm-week-plot", `.handle[data-point="${String(point)}"]`);
        handle.focus();
        await settled(page);
      };

      it("a swipe on 00:00 of a freshly opened page scrolls and changes nothing", async () => {
        const { page } = await open({ schedules: [FREE] });
        expect(selectedPoint(page())).toBe(0);
        expect(await swipe(page(), 0)).toBe(false);
        expect(maybe(page(), ".bar")).toBeUndefined();
      });

      describe("With a selection that the page made", () => {
        const SPLIT: RawSchedule = {
          ...WORK,
          week: [
            { days: "weekdays", temperature: { "00:00": "eco", "07:00": "comfort" } },
            { days: "weekend", temperature: { "00:00": "eco", "09:00": "comfort" } },
          ],
          seasons: { winter: COLD },
        };
        type Panel = Awaited<ReturnType<typeof open>>;
        const steps: readonly (readonly [string, (panel: Panel) => Promise<void>])[] = [
          ["another week", ({ click }) => click(seasonButton("winter"))],
          ["other days", ({ click }) => click(EDITOR, 'button[data-block="1"]')],
          [
            "a deleted point",
            async ({ page, click }) => {
              await tap(page(), 1);
              await click(EDITOR, 'tr[data-point="1"] button.delete');
            },
          ],
          [
            "a point deleted on the curve",
            async ({ page }) => {
              await tap(page(), 1);
              find(page(), EDITOR, "hm-week-plot", '.handle[data-point="1"]').dispatchEvent(
                new KeyboardEvent("keydown", { key: "Delete", bubbles: true, composed: true }),
              );
              await settled(page());
            },
          ],
          [
            "the week changed elsewhere",
            async ({ elsewhere, arrive }) => {
              elsewhere({ ...SPLIT, week: EARLY });
              await arrive();
            },
          ],
          [
            "a point fewer elsewhere",
            async ({ elsewhere, arrive }) => {
              elsewhere({ ...SPLIT, week: MILD });
              await arrive();
            },
          ],
          [
            "Discard",
            async ({ page, click }) => {
              await tap(page(), 1);
              expect(await swipe(page(), 1)).toBe(true);
              await click(".bar .discard");
            },
          ],
        ];
        it.each(steps)("a swipe on it scrolls: %s", async (_how, step) => {
          const panel = await openAdvanced({ schedules: [SPLIT] });
          await panel.click(seasonButton("default"));
          await tap(panel.page(), 1);
          await step(panel);
          expect(await swipe(panel.page(), selectedPoint(panel.page()))).toBe(false);
        });
      });

      describe("With a point that the person chose", () => {
        it("a swipe moves it, and it stays chosen after that and after Save", async () => {
          const { page, click } = await openAdvanced();
          await tap(page(), 1);
          expect(await swipe(page(), 1)).toBe(true);
          expect(await swipe(page(), 1)).toBe(true);
          await click(".bar .save");
          expect(await swipe(page(), 1)).toBe(true);
        });

        describe("With the week set elsewhere to one that the person drew before", () => {
          it("a swipe scrolls again", async () => {
            const { page, report, click, elsewhere, arrive } = await openAdvanced();
            await report("hm-edit-week", { week: weekOf(EARLY) });
            await click(".bar .save");
            elsewhere(WORK);
            await arrive();
            await tap(page(), 1);
            elsewhere({ ...WORK, week: EARLY });
            await arrive();
            expect(shownWeek(page())).toEqual(weekOf(EARLY));
            expect(await swipe(page(), 1)).toBe(false);
          });
        });

        describe("With a point dragged back to its saved place", () => {
          it("lets a finger drag it again", async () => {
            const { page } = await openAdvanced();
            await tap(page(), 1);
            for (const [from, to] of [
              [420, 480],
              [480, 420],
            ] as const) {
              plot(page()).getBoundingClientRect = () => new DOMRect(0, 0, 1440, 160);
              await pointer(page(), "pointerdown", from, 60);
              await pointer(page(), "pointermove", to, 60);
              await pointer(page(), "pointerup", to, 60);
              expect(shownWeek(page())?.[0]?.points[1]?.minute).toBe(to);
            }
            expect(maybe(page(), ".bar")).toBeUndefined();
            expect(await swipe(page(), 1)).toBe(true);
          });
        });

        it("chosen in the table, with Add point, as a slot or with Edit in Advanced", async () => {
          const table = await openAdvanced();
          field(table.page(), "degrees-0").focus();
          await settled(table.page());
          expect(await swipe(table.page(), 0)).toBe(true);
          await table.click(EDITOR, "button.add");
          expect(await swipe(table.page(), selectedPoint(table.page()))).toBe(true);
          unmountPanels();
          const slot = await open();
          await slot.click("hm-week-presets", '.slot[data-point="1"]');
          await slot.click('button[data-view="advanced"]');
          expect(await swipe(slot.page(), 1)).toBe(true);
          unmountPanels();
          const edit = await open({ schedules: [FREE] });
          await edit.report("hm-show-advanced", { block: 0, point: 1 });
          expect(await swipe(edit.page(), 1)).toBe(true);
        });
      });
    });

    describe("With a point added or deleted", () => {
      it("halves the span that a text not left yet gives the point", async () => {
        const { page, click } = await openAdvanced();
        await half(page(), "time-1", "10:00");
        await click(EDITOR, "button.add");
        const moved = movePoint(weekOf(WORK.week), 0, 1, 600);
        expect(shownWeek(page())).toEqual(
          addPoint(moved, 0, 960, { preset: "comfort", temperature: undefined }),
        );
      });

      it("keeps the focus in the editor", async () => {
        const { page, click } = await openAdvanced();
        await click(EDITOR, 'tr[data-point="2"] button.delete');
        expect(deepActive(document)).toBe(find(page(), EDITOR, 'tr[data-point="1"] button.delete'));
        plot(page()).getBoundingClientRect = () => new DOMRect(0, 0, 1440, 160);
        for (const type of ["pointerdown", "pointerup"]) {
          plot(page()).dispatchEvent(
            new PointerEvent(type, { pointerId: 1, isPrimary: true, clientX: 1200, clientY: 40 }),
          );
        }
        await settled(page());
        expect(page().editor).toMatchObject({ point: 2 });
        expect(deepActive(document)).toBe(
          find(page(), EDITOR, "hm-week-plot", '.handle[data-point="2"]'),
        );
      });
    });
  });

  describe("invalid text (S15)", () => {
    const REASON = "Type a time such as 06:30";

    describe("With hm-invalid-text and no other change", () => {
      it("keeps Save disabled with the reason, and leaving the page asks first", async () => {
        const confirm = vi.fn(() => false);
        const { app, page, report, hash } = await open({ confirm });
        await report("hm-invalid-text", { reason: REASON });
        expect(saveButton(page()).disabled).toBe(true);
        expect(deepText(find(page(), ".bar"))).toContain(REASON);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledOnce();
        expect(hash.get()).toBe("#/schedules/work");
      });
    });

    describe("With Discard", () => {
      it("clears it in the editor", async () => {
        const { page, report, click } = await open();
        await report("hm-invalid-text", { reason: REASON });
        const before = page().editor?.resets ?? 0;
        await click(".bar .discard");
        expect(page().editor?.resets).toBeGreaterThan(before);
        expect(maybe(page(), ".bar")).toBeUndefined();
      });
    });

    describe("With another point, view, week or season setting chosen", () => {
      it("clears it in the editor and keeps the draft", async () => {
        const { page, report, click, choose } = await open({ schedules: [OWN_WINTER] });
        await click(seasonButton("default"));
        await report("hm-edit-week", { week: weekOf(MILD) });
        const steps: readonly (() => Promise<void>)[] = [
          () => click('button[data-view="advanced"]'),
          () => click(seasonButton("winter")),
          () => choose("select.season", "default"),
          () => click(seasonButton("default")),
        ];
        for (const step of steps) {
          await report("hm-invalid-text", { reason: REASON });
          const before = page().editor?.resets ?? 0;
          await step();
          expect(page().editor?.resets).toBeGreaterThan(before);
          expect(deepText(find(page(), ".bar"))).not.toContain(REASON);
        }
        await report("hm-edit-week", { week: weekOf(WORK.week) });
        await report("hm-invalid-text", { reason: REASON });
        await report("hm-select-point", { block: 0, point: 1 });
        expect(deepText(find(page(), ".bar"))).not.toContain(REASON);
      });
    });

    describe("With the selected point deleted", () => {
      it.each([
        ["the last one", 2],
        ["one in the middle", 1],
      ])("clears it in the editor: %s", async (_name, point) => {
        const { page, report } = await open();
        await report("hm-select-point", { block: 0, point });
        await report("hm-invalid-text", { reason: REASON });
        const before = page().editor?.resets ?? 0;
        await report("hm-edit-week", { week: removePoint(weekOf(WORK.week), 0, point) });
        expect(page().editor?.resets).toBeGreaterThan(before);
        expect(saveButton(page()).disabled).toBe(false);
      });
    });

    describe("With the selected point reported again", () => {
      it("keeps the text", async () => {
        const { page, report } = await open();
        await report("hm-invalid-text", { reason: REASON });
        await report("hm-select-point", { block: 0, point: 0 });
        expect(deepText(find(page(), ".bar"))).toContain(REASON);
      });
    });
  });

  describe("discard, with unsaved changes (M4)", () => {
    const question = en["panel.setup.discard_question"];

    it("asks first, and keeps the draft when the answer is no", async () => {
      const confirm = vi.fn(() => false);
      const { page, click, report } = await open({ confirm });
      await report("hm-edit-week", { week: weekOf(COLD) });
      await click(".bar .discard");
      expect(confirm).toHaveBeenCalledExactlyOnceWith(question);
      expect(shownWeek(page())).toEqual(weekOf(COLD));
      expect(maybe(page(), ".bar")).toBeDefined();
    });

    it("drops the draft when the answer is yes", async () => {
      const { page, click, report } = await open({ confirm: () => true });
      await report("hm-edit-week", { week: weekOf(COLD) });
      await click(".bar .discard");
      expect(shownWeek(page())).toEqual(weekOf(WORK.week));
      expect(maybe(page(), ".bar")).toBeUndefined();
    });

    describe("With a text typed and its field not left", () => {
      it("asks too", async () => {
        const confirm = vi.fn(() => false);
        const { page, click, report } = await open({ confirm });
        await report("hm-invalid-text", { reason: "Type a time such as 06:30" });
        await click(".bar .discard");
        expect(confirm).toHaveBeenCalledExactlyOnceWith(question);
        expect(maybe(page(), ".bar")).toBeDefined();
      });
    });

    describe("With a save that has no answer", () => {
      it("does not say that the changes are lost", async () => {
        const confirm = vi.fn(() => false);
        const { client, click, report, loseAnswer } = await open({ confirm });
        await report("hm-edit-week", { week: weekOf(COLD) });
        loseAnswer(true);
        client.config.mockResolvedValueOnce(fail("network"));
        await click(".bar .save");
        await click(".bar .discard");
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.discard_unanswered"]);
      });
    });
  });

  describe("the bar with changes in Winter and Away (m5)", () => {
    it("names both parts", async () => {
      const { app, page, click, choose } = await open();
      await click(seasonButton("winter"));
      await choose("select.season", "off");
      const away = find(page(), "hm-schedule-house", "select.away") as HTMLSelectElement;
      away.value = "ignore";
      away.dispatchEvent(new Event("change"));
      await settled(app);
      expect(deepText(find(page(), ".bar .unsaved-text"))).toBe(
        "Changes are not saved: Winter, Away",
      );
    });
  });

  describe("a draft with nothing to save", () => {
    const hidden = async (house: ScheduleHouse = {}) => {
      const panel = await open(house);
      await panel.click(seasonButton("winter"));
      await panel.choose("select.season", "week");
      await panel.choose("select.season", "default");
      return panel;
    };
    const note = (page: HTMLElement) => deepText(find(page, ".bar .unsaved-text"));

    describe("With a season's week hidden behind the default one", () => {
      it("shows the bar with Discard and a disabled Save, and says that the week is kept", async () => {
        const { app, page } = await hidden();
        expect((find(page(), ".bar .discard") as HTMLButtonElement).disabled).toBe(false);
        expect(saveButton(page()).disabled).toBe(true);
        expect(note(page())).toContain(en["panel.schedule.held.hidden_week"]);
        expect(note(page())).not.toContain(en["panel.setup.unsaved"]);
        expect(find(app, ".messages").classList.contains("above-bar")).toBe(true);
      });

      it("keeps the messages above the bar, however high its note makes it", async () => {
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(140);
        const { app } = await hidden();
        const messages = find(app, ".messages");
        expect(messages.style.getPropertyValue("--bar-height")).toBe("140px");
      });

      it("does not ask before the page is left", async () => {
        const confirm = vi.fn(() => false);
        const { app, hash } = await hidden({ confirm });
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).not.toHaveBeenCalled();
        expect(maybe(app, "hm-schedule-page")).toBeUndefined();
        expect(find(app, ".messages").classList.contains("above-bar")).toBe(false);
      });

      it("follows the config again after Discard", async () => {
        const { app, page, click, elsewhere, arrive } = await hidden();
        await click(seasonButton("default"));
        elsewhere({ ...WORK, week: MILD });
        await arrive();
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        await click(".bar .discard");
        expect(maybe(page(), ".bar")).toBeUndefined();
        expect(shownWeek(page())).toEqual(weekOf(MILD));
        expect(find(app, ".messages").classList.contains("above-bar")).toBe(false);
      });
    });

    describe("With days split off that are still equal", () => {
      it("says that equal days are joined again when saved", async () => {
        const { page, report } = await open();
        await report("hm-edit-week", { week: splitDays(weekOf(WORK.week), 0, ["sat", "sun"]) });
        expect(note(page())).toContain(en["panel.schedule.held.equal_days"]);
        expect(note(page())).not.toContain(en["panel.schedule.held.hidden_week"]);
        expect(saveButton(page()).disabled).toBe(true);
      });
    });
  });

  describe("save", () => {
    describe("With two seasons changed", () => {
      it("saves both in one apply", async () => {
        const { client, click, choose, saved } = await open();
        await click(seasonButton("winter"));
        await choose("select.season", "week");
        await click(seasonButton("autumn_spring"));
        await choose("select.season", "off");
        await click(".bar .save");
        expect(client.apply).toHaveBeenCalledOnce();
        expect(saved()?.seasons).toEqual({ winter: WORK.week, autumn_spring: "off" });
      });
    });

    describe("With success", () => {
      const changed = async (house: ScheduleHouse = {}) => {
        const panel = await open(house);
        await panel.click(seasonButton("winter"));
        await panel.choose("select.season", "off");
        await panel.click('button[data-view="advanced"]');
        await panel.click(".bar .save");
        return panel;
      };
      const waiting = [
        valveView({ valveId: "a", name: "Bath valve", sync: "in_sync" }),
        valveView({
          valveId: "b",
          name: "Hall valve",
          sync: "pending",
          syncReason: "valve_silent",
        }),
      ];

      it("keeps the page and view, and shows the sync line once that revision arrives", async () => {
        const { app, page, arrive } = await changed();
        expect(pressed(page(), 'button[data-view="advanced"]')).toBe("true");
        expect(pressed(page(), seasonButton("winter"))).toBe("true");
        expect(maybe(page(), ".bar")).toBeUndefined();
        expect(deepText(find(app, ".saved-region"))).toContain("Work");
        await arrive({ revision: 3, valves: waiting });
        expect(deepText(find(page(), ".after-save"))).not.toContain("Valves up to date");
        await arrive({ valves: waiting });
        const line = deepText(find(page(), ".after-save"));
        expect(line).toContain("Valves up to date: 1 of 2");
        expect(line).toContain("Hall valve: the valve is not responding");
        await arrive();
        expect(deepText(find(page(), ".after-save"))).toContain("Valves up to date: 2 of 2");
      });

      it("says that nothing was sent yet while writes are held", async () => {
        const { page, arrive } = await changed({ state: { held: true } });
        await arrive({ valves: waiting });
        expect(deepText(find(page(), ".after-save"))).toContain(en["panel.saved.unsent"]);
        await arrive({ valves: waiting, held: false });
        expect(deepText(find(page(), ".after-save"))).not.toContain(en["panel.saved.unsent"]);
      });

      it("does not say so when writes are held only later", async () => {
        const { page, arrive } = await changed();
        await arrive({ valves: waiting });
        await arrive({ valves: waiting, held: true });
        expect(deepText(find(page(), ".after-save"))).not.toContain(en["panel.saved.unsent"]);
      });
    });

    describe("With a refusal", () => {
      it("shows each reason beside the part it names and keeps the draft", async () => {
        const { app, page, client, click, choose } = await open();
        client.apply.mockResolvedValue(
          fail("config_invalid", {
            issues: [
              { path: "schedules[0].seasons.winter[0].days", code: "days_bad", message: "one" },
              { path: "schedules[0].week[0].temperature", code: "time_bad", message: "two" },
              { path: "schedules[0].child_lock", code: "lock_bad", message: "three" },
            ],
          }),
        );
        await click(seasonButton("winter"));
        await choose("select.season", "week");
        await click(".bar .save");
        const part = (name: string) => deepText(find(page(), `.part[data-part="${name}"]`));
        expect(part("winter")).toContain("days_bad");
        expect(part("winter")).toContain("Winter");
        expect(part("week")).toContain("time_bad");
        expect(part("child_lock")).toContain("lock_bad");
        expect(deepText(find(page(), ".bar"))).toContain(en["panel.schedule.refused"]);
        expect((find(page(), "select.season") as HTMLSelectElement).value).toBe("week");
        expect(maybe(app, ".toast")).toBeUndefined();
      });
    });

    describe("After a refused save", () => {
      it("puts the focus back on Save", async () => {
        const { page, client, click, choose } = await open();
        client.apply.mockImplementation(() => {
          blurred(saveButton(page()));
          return Promise.resolve(fail("store_locked"));
        });
        await click(seasonButton("winter"));
        await choose("select.season", "off");
        saveButton(page()).focus();
        await click(".bar .save");
        expect(deepActive(document)).toBe(saveButton(page()));
      });
    });
  });

  describe("a save without an answer", () => {
    const lost = async (applied: boolean, unread = true) => {
      const panel = await open();
      await panel.click(seasonButton("winter"));
      await panel.choose("select.season", "off");
      panel.loseAnswer(applied);
      if (unread) panel.client.config.mockResolvedValueOnce(fail("network"));
      await panel.click(".bar .save");
      return panel;
    };
    const outcome = (page: HTMLElement) => deepText(find(page, ".outcome"));

    it("says on the page and in the bar that it may be saved, and not that it is not", async () => {
      const { page } = await lost(true);
      expect(outcome(page())).toContain("(status 502)");
      expect(outcome(page())).toContain(en["panel.setup.maybe_saved"]);
      const bar = deepText(find(page(), ".bar"));
      expect(bar).toContain(en["panel.setup.unanswered"]);
      expect(bar).not.toContain(en["panel.schedule.refused"]);
    });

    it("leaves the form open to edits", async () => {
      const { page } = await lost(true);
      expect((find(page(), "select.season") as HTMLSelectElement).disabled).toBe(false);
    });

    it("says that it is saved once the config read has it", async () => {
      const { page, arrive } = await lost(true);
      await arrive();
      expect(maybe(page(), ".bar")).toBeUndefined();
      expect(maybe(page(), ".outcome")).toBeUndefined();
      expect(deepText(find(page(), ".after-save"))).toContain("Saved · revision 4");
    });

    it("says on the page and in the bar that a config without it lacks it so far", async () => {
      const { page } = await lost(false, false);
      expect(outcome(page())).toBe(en["panel.setup.not_saved"]);
      expect(deepText(find(page(), ".bar"))).toContain(en["panel.setup.not_yet"]);
      expect(saveButton(page()).disabled).toBe(false);
    });

    it.each([
      ["en", DICTIONARIES.en, "so far", /not saved/i],
      ["ru", DICTIONARIES.ru, "пока", /не сохранен/i],
    ] as const)(
      "does not call that not saved, as it may still arrive (%s)",
      (_, texts, sofar, no) => {
        const keys = ["not_saved", "not_yet", "save_again"] as const;
        for (const text of keys.map((key) => texts[`panel.setup.${key}`])) {
          expect(text.toLowerCase()).toContain(sofar);
          expect(text).not.toMatch(no);
        }
      },
    );

    it("says after Discard that the discarded change had been saved, and shows it", async () => {
      const { page, click, arrive } = await lost(true);
      await click(".bar .discard");
      expect(outcome(page())).toContain(en["panel.setup.discarded.unanswered"]);
      await arrive();
      expect(outcome(page())).toBe(en["panel.setup.discarded.saved"]);
      expect((find(page(), "select.season") as HTMLSelectElement).value).toBe("off");
    });
  });

  describe("a save that arrives after another person's change was merged", () => {
    /** Winter off is sent on the revision that has the other person's child lock. */
    const late = async () => {
      const panel = await open();
      await panel.click(seasonButton("winter"));
      await panel.choose("select.season", "off");
      panel.elsewhere({ ...WORK, child_lock: "always" });
      const land = panel.delaySave();
      await panel.click(".bar .save");
      return { ...panel, land };
    };

    it("says that it is saved once the state arrives", async () => {
      const { page, land, arrive } = await late();
      await land();
      await arrive();
      expect(maybe(page(), ".bar")).toBeUndefined();
      expect(maybe(page(), ".outcome")).toBeUndefined();
      expect(deepText(find(page(), ".after-save"))).toContain("Saved · revision 5");
    });

    it("says that it is saved on the next Save", async () => {
      const { page, land, click, saved } = await late();
      await land();
      await click(".bar .save");
      expect(maybe(page(), ".outcome")).toBeUndefined();
      expect(deepText(find(page(), ".after-save"))).toContain("Saved · revision 5");
      expect(saved()).toMatchObject({ seasons: { winter: "off" }, child_lock: "always" });
    });

    it("says after Discard that the discarded change is in force", async () => {
      const { page, land, click, arrive } = await late();
      await click(".bar .discard");
      await land();
      await arrive();
      expect(deepText(find(page(), ".outcome"))).toBe(en["panel.setup.discarded.saved"]);
      expect((find(page(), "select.season") as HTMLSelectElement).value).toBe("off");
    });
  });

  describe("a new edit after Discard, while a save has no answer", () => {
    const edited = async () => {
      const panel = await open();
      await panel.click(seasonButton("winter"));
      await panel.choose("select.season", "off");
      panel.loseAnswer(true);
      panel.client.config.mockResolvedValueOnce(fail("network"));
      await panel.click(".bar .save");
      await panel.click(".bar .discard");
      await panel.click(seasonButton("default"));
      await panel.report("hm-edit-week", { week: weekOf(EARLY) });
      await panel.click(seasonButton("winter"));
      return panel;
    };

    it("does not say in the bar that the new change may be saved", async () => {
      const { page } = await edited();
      const bar = deepText(find(page(), ".bar"));
      expect(bar).toContain(en["panel.setup.unsaved"]);
      expect(bar).not.toContain(en["panel.setup.unanswered"]);
    });

    it("says that the discarded change is in force and shows it in the form", async () => {
      const { page, arrive } = await edited();
      await arrive();
      // The default week is what this person edits, so the page also says who follows it.
      const left = en["panel.followed.season_left"].replace("{what}", en["season.winter"]);
      expect(deepText(find(page(), ".outcome"))).toBe(
        `${en["panel.setup.discarded.saved"]} ${left}`,
      );
      expect((find(page(), "select.season") as HTMLSelectElement).value).toBe("off");
    });

    it("keeps it with the next Save, as it says", async () => {
      const { arrive, click, saved } = await edited();
      await arrive();
      await click(".bar .save");
      expect(saved()).toMatchObject({ seasons: { winter: "off" }, week: EARLY });
    });
  });

  describe("a save that arrived and was changed before the config was read", () => {
    /** Winter off and another week are saved; the other person then saves `theirs`. */
    const changedSince = async (
      theirs: RawSchedule,
      newer: (panel: Awaited<ReturnType<typeof open>>) => Promise<void> = () => Promise.resolve(),
    ) => {
      const panel = await open();
      await panel.click(seasonButton("winter"));
      await panel.choose("select.season", "off");
      await panel.click(seasonButton("default"));
      await panel.report("hm-edit-week", { week: weekOf(EARLY) });
      await panel.click(seasonButton("winter"));
      panel.loseAnswer(true);
      panel.client.config.mockResolvedValueOnce(fail("network"));
      await panel.click(".bar .save");
      await newer(panel);
      panel.elsewhere(theirs);
      await panel.arrive();
      return panel;
    };

    it("says that the config has a part of it, and asks about the part changed back", async () => {
      const { page } = await changedSince({ ...WORK, week: EARLY });
      const text = deepText(find(page(), ".outcome"));
      expect(text).toContain(en["panel.setup.partly_saved"]);
      expect(text).not.toContain(en["panel.setup.not_saved"]);
      expect(maybe(page(), '.part[data-part="winter"] .conflict')).toBeDefined();
    });

    it("says that the earlier save went through beside other people's changes", async () => {
      const { page } = await changedSince(
        { ...WORK, week: EARLY, seasons: { winter: "off" }, child_lock: "always" },
        ({ choose }) => choose("select.season", "default"),
      );
      const text = deepText(find(page(), ".outcome"));
      expect(text).toContain(en["panel.setup.earlier_saved"]);
      expect(text).toContain(en["panel.setup.changes_added"]);
      expect((find(page(), "select.season") as HTMLSelectElement).value).toBe("default");
    });
  });

  describe("the first read of the config fails", () => {
    it("unlocks the page with the next state", async () => {
      const panel = await mountSchedulePanel({ hash: "#/schedules" });
      panel.client.config.mockResolvedValueOnce(fail("network"));
      panel.hash.set("#/schedules/work");
      await settled(panel.app);
      expect(deepText(find(panel.app, "hm-schedule-page", ".load-error"))).toBe(
        en["error.network"],
      );
      await panel.arrive();
      expect(maybe(panel.page(), ".load-error")).toBeUndefined();
      expect(panel.page().editor?.locked).toBe(false);
    });
  });

  describe("live update (Review Focus 1)", () => {
    describe("With a draft and a state message with a new revision", () => {
      it("keeps the draft and the selection", async () => {
        const { page, client, report, elsewhere, arrive } = await open();
        await report("hm-edit-week", {
          week: weekOf([{ days: "all", temperature: { "00:00": "comfort", "12:00": "eco" } }]),
        });
        await report("hm-select-point", { block: 0, point: 1 });
        const before = page().editor;
        elsewhere({ ...WORK, week: MILD });
        await arrive();
        expect(page().editor).toEqual(before);
        expect(client.config).toHaveBeenCalledOnce();
      });
    });
  });

  describe("conflict (Review Focus 2)", () => {
    describe("With the same week changed elsewhere", () => {
      const conflicted = async () => {
        const panel = await open({ schedules: [OWN_WINTER] });
        await panel.click(seasonButton("winter"));
        await panel.report("hm-edit-week", { week: weekOf(WORK.week) });
        panel.elsewhere({ ...WORK, seasons: { winter: MILD } });
        saveButton(panel.page()).focus();
        await panel.click(".bar .save");
        return panel;
      };

      it("shows their week as a mini week beside Use theirs and Keep mine", async () => {
        const { page } = await conflicted();
        const note = find(page(), '.part[data-part="winter"] .conflict');
        const mini = find(page(), '.part[data-part="winter"] .conflict hm-mini-week');
        expect((mini as HTMLElementTagNameMap["hm-mini-week"]).week).toEqual(weekOf(MILD));
        expect(note.querySelector("button.use-theirs")).not.toBeNull();
        expect(note.querySelector("button.keep-mine")).not.toBeNull();
        expect(deepActive(document)).toBe(note);
      });

      it("keeps the draft, and Save disabled, until one is chosen", async () => {
        const { page, click, saved } = await conflicted();
        expect(shownWeek(page())).toEqual(weekOf(WORK.week));
        expect(saveButton(page()).disabled).toBe(true);
        await click("button.keep-mine");
        expect(saveButton(page()).disabled).toBe(false);
        await click(".bar .save");
        expect(saved()?.seasons).toEqual({ winter: WORK.week });
      });

      it("Use theirs puts their week in the form", async () => {
        const { page, click } = await conflicted();
        await click("button.use-theirs");
        expect(shownWeek(page())).toEqual(weekOf(MILD));
        expect(maybe(page(), ".bar")).toBeUndefined();
      });
    });

    describe("With a day both changed", () => {
      const day = (minute: string) => ({ "00:00": "eco", [minute]: "comfort" }) as const;
      /** Both change Saturday, and the other person the weekdays too. */
      const both = async () => {
        const panel = await open();
        await panel.report("hm-edit-week", {
          week: weekOf([
            {
              days: ["mon", "tue", "wed", "thu", "fri", "sun"],
              temperature: WORK.week[0]?.temperature ?? {},
            },
            { days: ["sat"], temperature: day("09:00") },
          ]),
        });
        panel.elsewhere({
          ...WORK,
          week: [
            { days: "weekdays", temperature: day("06:00") },
            { days: ["sat"], temperature: day("10:00") },
            { days: ["sun"], temperature: WORK.week[0]?.temperature ?? {} },
          ],
        });
        await panel.click(".bar .save");
        return { ...panel, note: () => find(panel.page(), '.part[data-part="week"] .conflict') };
      };

      it("says that the form still shows this person's plan, and names the day", async () => {
        const { note } = await both();
        expect(deepText(find(note(), ".mine"))).toBe(
          en["panel.conflict.mine"].replace("{what}", "Default week, Sat"),
        );
      });

      it("shows the other plan's times as visible text", async () => {
        const { note } = await both();
        expect(find(note(), ".theirs").textContent.trim()).toBe(
          "Theirs: Sat: 00:00 Eco, 10:00 Comfort.",
        );
      });

      it("does not say that the form shows the new values", async () => {
        const { page } = await both();
        const text = deepText(find(page(), ".outcome"));
        expect(text).toBe(`${en["panel.setup.changed_same"]} ${en["panel.setup.others_added"]}`);
        expect(deepText(find(page(), ".bar"))).toContain(en["panel.conflict.choose"]);
      });

      it("Keep mine saves this person's day and the other person's other days", async () => {
        const { click, saved } = await both();
        await click("button.keep-mine");
        await click(".bar .save");
        expect(saved()?.week).toEqual([
          { days: "weekdays", temperature: day("06:00") },
          { days: ["sat"], temperature: day("09:00") },
          { days: ["sun"], temperature: WORK.week[0]?.temperature },
        ]);
      });
    });

    describe("With changes merged without a question", () => {
      const merged = async () => {
        const panel = await open();
        await panel.report("hm-edit-week", {
          week: setValue(splitDays(weekOf(WORK.week), 0, ["sat", "sun"]), 1, 1, {
            preset: "frost",
            temperature: undefined,
          }),
        });
        panel.elsewhere({
          ...WORK,
          week: [
            { days: "weekdays", temperature: { "00:00": "comfort" } },
            { days: "weekend", temperature: WORK.week[0]?.temperature ?? {} },
          ],
        });
        await panel.click(".bar .save");
        return panel;
      };

      it("says that someone else's changes were added to the form", async () => {
        const { page } = await merged();
        expect(deepText(find(page(), ".outcome"))).toBe(en["panel.setup.changes_added"]);
        expect(maybe(page(), ".conflict")).toBeUndefined();
      });

      it("says in the bar that it is not saved yet, and saves both on the next press", async () => {
        const { page, click, saved } = await merged();
        expect(deepText(find(page(), ".bar"))).toContain(en["panel.setup.save_again"]);
        await click(".bar .save");
        expect(saved()?.week).toEqual([
          { days: "weekdays", temperature: { "00:00": "comfort" } },
          { days: "weekend", temperature: { "00:00": "eco", "07:00": "frost", "22:00": "eco" } },
        ]);
      });
    });

    describe("With Winter set to the default week, and that week changed elsewhere", () => {
      describe.each<[string, RawSchedule]>([
        ["from its own week", OWN_WINTER],
        ["from off", { ...WORK, seasons: { winter: "off" } }],
      ])("%s", (_from, schedule) => {
        const stopped = async () => {
          const panel = await open({ schedules: [schedule] });
          await panel.click(seasonButton("winter"));
          await panel.choose("select.season", "default");
          expect(shownWeek(panel.page())).toEqual(weekOf(WORK.week));
          panel.elsewhere({ ...schedule, week: EARLY });
          await panel.click(".bar .save");
          return panel;
        };
        it("saves nothing at first, shows the new week and says that it changed", async () => {
          const { page, saved } = await stopped();
          expect(saved()?.seasons).toEqual(schedule.seasons);
          expect(shownWeek(page())).toEqual(weekOf(EARLY));
          expect(deepText(find(page(), ".outcome"))).toContain(en["panel.followed.week"]);
          expect(maybe(page(), ".conflict")).toBeUndefined();
          expect(deepText(find(page(), ".bar"))).toContain(en["panel.setup.save_again"]);
        });
        it("saves at the next press", async () => {
          const { page, click, saved } = await stopped();
          await click(".bar .save");
          expect(saved()).toEqual({ ...WORK, week: EARLY });
          expect(maybe(page(), ".bar")).toBeUndefined();
          expect(maybe(page(), ".outcome")).toBeUndefined();
        });
        it("says that the week changed also when Winter was set to it elsewhere", async () => {
          const { page, click, choose, elsewhere } = await open({ schedules: [schedule] });
          await click(seasonButton("winter"));
          await choose("select.season", "default");
          elsewhere({ ...WORK, week: EARLY });
          await click(".bar .save");
          expect(find(page(), ".outcome").dataset.outcome).toBe("saved");
          expect(deepText(find(page(), ".outcome"))).toBe(en["panel.followed.week"]);
        });
      });
    });

    describe("With Winter set to follow the default week elsewhere, while the default week is edited", () => {
      const now = (key: "panel.followed.season" | "panel.followed.season_left") =>
        en[key].replace("{what}", en["season.winter"]);
      const edited = async (before: RawSchedule, after: RawSchedule) => {
        const panel = await open({ schedules: [before] });
        await panel.click(seasonButton("default"));
        await panel.report("hm-edit-week", { week: weekOf(COLD) });
        panel.elsewhere(after);
        await panel.click(".bar .save");
        return panel;
      };
      it("saves nothing at first, and says that Winter follows it now", async () => {
        const { page, click, saved } = await edited(OWN_WINTER, WORK);
        expect(saved()).toEqual(WORK);
        expect(deepText(find(page(), ".outcome"))).toContain(now("panel.followed.season"));
        await click(".bar .save");
        expect(saved()).toEqual({ ...WORK, week: COLD });
      });
      it("the other way round it says that Winter no longer follows it", async () => {
        const { page, saved } = await edited(WORK, OWN_WINTER);
        expect(saved()).toEqual(OWN_WINTER);
        expect(deepText(find(page(), ".outcome"))).toContain(now("panel.followed.season_left"));
      });
    });

    describe("With the child lock set to the house's, which changed elsewhere", () => {
      const settings = (lock: string) => ({ settings: { child_lock: lock } });
      const first = (page: HTMLElement) =>
        (
          find(page, "hm-schedule-house", "select.child-lock") as HTMLSelectElement
        ).options[0]?.textContent.trim();
      it("saves nothing at first, says so and shows the new value, before the state has it", async () => {
        const { page, click, app, changeElsewhere, saved } = await open({
          schedules: [{ ...WORK, child_lock: "always" }],
          config: settings("off"),
          state: { childLock: "off" },
        });
        const lock = find(page(), "hm-schedule-house", "select.child-lock") as HTMLSelectElement;
        lock.value = "house";
        lock.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        await settled(app);
        expect(first(page())).toBe("As the house says (Off)");
        changeElsewhere(settings("when_away"));
        await click(".bar .save");
        expect(saved()?.child_lock).toBe("always");
        expect(deepText(find(page(), ".outcome"))).toBe(
          `${en["panel.setup.not_saved"]} ${en["panel.followed.house"].replace("{what}", "Child lock")}`,
        );
        const policy = en["panel.choice.child_lock.when_away"];
        expect(first(page())).toBe(`As the house says (${policy})`);
        await click(".bar .save");
        expect(saved()).toEqual(WORK);
      });
    });

    describe("With the child lock as the house says, which is when_away", () => {
      const HINT = en["panel.choice.child_lock.opens"];
      const shown = async (tracked: boolean) => {
        const { page } = await open({
          config: { settings: { child_lock: "when_away" } },
          state: { childLock: "when_away", houseMode: houseView({ tracked }) },
        });
        return deepText(find(page(), "hm-schedule-house"));
      };
      it("says when it opens by itself in a house with trackers", async () => {
        expect(await shown(true)).toContain(HINT);
      });
      it("does not say so in a house without them", async () => {
        expect(await shown(false)).not.toContain(HINT);
      });
    });

    describe("With the season turned off elsewhere", () => {
      it("says so in words", async () => {
        const { page, click, report, elsewhere } = await open({ schedules: [OWN_WINTER] });
        await click(seasonButton("winter"));
        await report("hm-edit-week", { week: weekOf(WORK.week) });
        elsewhere({ ...WORK, seasons: { winter: "off" } });
        await click(".bar .save");
        const note = find(page(), '.part[data-part="winter"] .conflict');
        expect(deepText(note)).toContain(en["panel.schedule.season.off"]);
        expect(note.querySelector("hm-mini-week")).toBeNull();
      });
    });
  });

  describe("With Autumn/Spring and an outdoor source", () => {
    it("says in the year that it heats only when it is cold outside", async () => {
      const outdoor = { ...seasonView().outdoor, source: "ha:sensor.outdoor" };
      const { page } = await open({ state: { season: seasonView({ outdoor }) } });
      expect(deepText(find(page(), "hm-schedule-year"))).toContain(
        en["panel.schedule.year.when_cold"],
      );
    });
  });

  const BLOCK = "hm-schedule-house";
  const select = (page: HTMLElement, name: string) =>
    find(page, BLOCK, `select.${name}`) as HTMLSelectElement;
  const degrees = (page: HTMLElement) => find(page, BLOCK, "input.away") as HTMLInputElement;
  async function house(given: ScheduleHouse = {}) {
    const panel = await open(given);
    const { app, page } = panel;
    return {
      ...panel,
      pick: async (name: string, value: string) => {
        select(page(), name).value = value;
        select(page(), name).dispatchEvent(new Event("change"));
        await settled(app);
      },
      type: async (text: string) => {
        degrees(page()).value = text;
        degrees(page()).dispatchEvent(new Event("input"));
        await settled(app);
      },
      note: () => deepText(find(page(), ".bar .unsaved-text")),
    };
  }
  /** A time typed in Presets, its field not left. */
  const half = async (page: HTMLElement, text: string) => {
    const field = find(page, "hm-week-presets", "input.to") as HTMLInputElement;
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await settled(page);
  };
  const leave = async (page: HTMLElement) => {
    leaveField(find(page, "hm-week-presets", "input.to"));
    await settled(page);
  };

  describe("With Away changed", () => {
    it("takes it into the draft and shows the Save bar", async () => {
      const { page, pick, click, saved } = await house();
      expect(maybe(page(), ".bar")).toBeUndefined();
      await pick("away", "ignore");
      await pick("child-lock", "always");
      expect(saveButton(page()).disabled).toBe(false);
      await click(".bar .save");
      expect(saved()).toEqual({ ...WORK, house_modes: { away: "ignore" }, child_lock: "always" });
    });

    it("saves a typed comma as a dot", async () => {
      const { pick, type, click, saved } = await house();
      await pick("away", "celsius");
      await type("16,5");
      await click(".bar .save");
      expect(saved()?.house_modes).toEqual({ away: 16.5 });
    });

    it("lets go of a draft typed back to the saved temperature", async () => {
      const { page, type } = await house({
        schedules: [{ ...WORK, house_modes: { away: 16 } }],
      });
      await type("17");
      await type("16,0");
      leaveField(degrees(page()));
      await settled(page());
      expect(maybe(page(), ".bar")).toBeUndefined();
      expect(degrees(page()).value).toBe("16");
    });
  });

  describe("With an empty or invalid temperature for Away", () => {
    it("keeps Save disabled with the reason", async () => {
      const { page, client, pick, type, note, click } = await house();
      await pick("away", "celsius");
      expect(saveButton(page()).disabled).toBe(true);
      expect(note()).toBe(`Away: ${en["panel.schedule.house.needed"]}`);
      await type("eco");
      expect(saveButton(page()).disabled).toBe(true);
      leaveField(degrees(page()));
      await settled(page());
      expect(note()).toBe(`Away: ${en["panel.point.not_degrees"]}`);
      await click(".bar .save");
      expect(client.apply).not.toHaveBeenCalled();
      await click(".bar .discard");
      expect(maybe(page(), ".bar")).toBeUndefined();
      expect(select(page(), "away").value).toBe("follow");
    });
  });

  describe("With a temperature still being typed", () => {
    it("keeps Save disabled, and the bar gives the reason only once the field is left", async () => {
      const { page, pick, type, note } = await house();
      await pick("away", "celsius");
      await type("2");
      expect(saveButton(page()).disabled).toBe(true);
      expect(note()).toBe("Changes are not saved: Away");
      leaveField(degrees(page()));
      await settled(page());
      expect(note()).toBe(`Away: ${en["panel.point.not_degrees"]}`);
    });

    it("keeps it when another revision arrives, and saves it", async () => {
      const theirs: RawSchedule = { ...WORK, week: MILD };
      const { page, pick, type, elsewhere, arrive, saved, click } = await house();
      await pick("away", "celsius");
      await type("1");
      elsewhere(theirs);
      await arrive();
      expect(degrees(page()).value).toBe("1");
      expect(shownWeek(page())).toEqual(weekOf(WORK.week));
      await type("16");
      await click(".bar .save");
      expect(saved()).toEqual({ ...theirs, house_modes: { away: 16 } });
    });

    it("asks before the page is left", async () => {
      const confirm = vi.fn(() => false);
      const { app, hash, page, pick, type } = await house({ confirm });
      await pick("away", "celsius");
      await type("1");
      hash.set("#/rooms");
      await settled(app);
      expect(confirm).toHaveBeenCalledOnce();
      expect(hash.get()).toBe("#/schedules/work");
      expect(degrees(page()).value).toBe("1");
    });
  });

  describe("With a saved temperature changed to follow and back", () => {
    const SAVED: RawSchedule = { ...WORK, house_modes: { away: 16 } };

    it("has nothing to save once the same degrees are typed", async () => {
      const { page, pick, type } = await house({ schedules: [SAVED] });
      await pick("away", "follow");
      expect(saveButton(page()).disabled).toBe(false);
      await pick("away", "celsius");
      await type("16");
      leaveField(degrees(page()));
      await settled(page());
      expect(maybe(page(), ".bar")).toBeUndefined();
    });

    it("removes the key when saved, and writes degrees again", async () => {
      const { pick, type, click, saved } = await house({ schedules: [SAVED] });
      await pick("away", "follow");
      await click(".bar .save");
      expect(saved()).toEqual(WORK);
      await pick("away", "celsius");
      await type("17,5");
      await click(".bar .save");
      expect(saved()).toEqual({ ...WORK, house_modes: { away: 17.5 } });
    });
  });

  describe("With a preset for Vacation", () => {
    it("writes the preset's name", async () => {
      const { pick, click, saved } = await house();
      await pick("vacation", "frost");
      await click(".bar .save");
      expect(saved()).toEqual({ ...WORK, house_modes: { vacation: "frost" } });
    });
  });

  describe("With a text typed in the week and one in the house block", () => {
    it("keeps the week's report when the temperature becomes valid", async () => {
      const { page, pick, type, note } = await house();
      await half(page(), "25:00");
      await leave(page());
      await pick("away", "celsius");
      await type("16");
      expect(saveButton(page()).disabled).toBe(true);
      expect(note()).toBe(en["panel.slot.not_time"]);
    });

    it("keeps the temperature's report when the week's text becomes valid", async () => {
      const { page, pick, note } = await house();
      await half(page(), "25:00");
      await leave(page());
      await pick("away", "celsius");
      await half(page(), "07:00");
      expect(saveButton(page()).disabled).toBe(true);
      expect(note()).toBe(`Away: ${en["panel.schedule.house.needed"]}`);
    });

    it("saves the texts of both", async () => {
      const { page, pick, type, click, saved } = await house();
      await click("hm-week-presets", '.slot[data-point="1"]');
      await half(page(), "21:30");
      await pick("away", "celsius");
      await type("16");
      await click(".bar .save");
      expect(saved()?.house_modes).toEqual({ away: 16 });
      expect(saved()?.week).toEqual([
        { days: "all", temperature: { "00:00": "eco", "07:00": "comfort", "21:30": "eco" } },
      ]);
    });
  });

  describe("With the house's targets in the config", () => {
    const config = {
      schedules: [WORK],
      settings: { house_modes: { away: { target: 15 } } },
    };

    it("shows them to an admin only where the config holds them", async () => {
      const panel = await mountSchedulePanel({ confirm: () => true });
      panel.client.config.mockResolvedValue(ok(configView({ revision: 3, config })));
      panel.hash.set("#/rooms");
      await settled(panel.app);
      panel.hash.set("#/schedules/work");
      await settled(panel.app);
      const first = (name: string) => select(panel.page(), name).options[0]?.textContent.trim();
      expect(first("away")).toBe("Follow the house (15.0 °C)");
      expect(first("vacation")).toBe("Follow the house");
    });

    it("shows a family member no target, and the house's child lock", async () => {
      const { page } = await house({ me: { role: "family" }, state: { childLock: "always" } });
      expect(select(page(), "away").disabled).toBe(true);
      expect(select(page(), "away").options[0]?.textContent.trim()).toBe("Follow the house");
      expect(select(page(), "child-lock").options[0]?.textContent.trim()).toBe(
        "As the house says (Always)",
      );
    });
  });

  describe("With a room that keeps its week", () => {
    it("names it beside the house modes", async () => {
      const rooms = [
        roomView({ name: "Bath", scheduleId: "work", houseModes: "ignore" }),
        roomView({ roomId: "hall", name: "Hall", scheduleId: "work", houseModes: "follow" }),
        roomView({ roomId: "attic", name: "Attic", scheduleId: "other", houseModes: "ignore" }),
      ];
      const { page } = await house({ state: { rooms } });
      const text = deepText(find(page(), BLOCK, ".ignoring"));
      expect(text).toContain("Bath");
      expect(text).not.toContain("Hall");
      expect(text).not.toContain("Attic");
    });
  });

  describe("With Away and the child lock changed elsewhere", () => {
    it('shows their values in the controls after "Use theirs"', async () => {
      const { page, pick, click, elsewhere, app } = await house();
      await pick("away", "ignore");
      await pick("child-lock", "off");
      elsewhere({ ...WORK, house_modes: { away: "comfort" }, child_lock: "always" });
      await click(".bar .save");
      for (const part of ["away", "child_lock"]) {
        const note = find(page(), `${BLOCK} > .part[slot="${part}"]`);
        find(note, ".use-theirs").click();
        await settled(app);
      }
      expect(select(page(), "away").value).toBe("comfort");
      expect(select(page(), "child-lock").value).toBe("always");
    });
  });

  describe("With a refusal of the house modes and the child lock", () => {
    it("shows each reason beside its control", async () => {
      const { page, client, pick, click } = await house();
      client.apply.mockResolvedValue(
        fail("config_invalid", {
          issues: [
            { path: "schedules[0].house_modes.away", code: "invalid", message: "no" },
            { path: "schedules[0].child_lock", code: "invalid", message: "never" },
          ],
        }),
      );
      await pick("away", "ignore");
      await click(".bar .save");
      expect(deepText(find(page(), `${BLOCK} > .part[slot="away"]`))).toContain("invalid — no");
      expect(deepText(find(page(), `${BLOCK} > .part[slot="child_lock"]`))).toContain("never");
    });
  });
});

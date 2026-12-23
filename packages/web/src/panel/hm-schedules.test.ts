import type { MeView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { roomView, scheduleView, seasonView, stateView, valveView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import "./hm-schedules.ts";
import { deepActive } from "./modal.ts";
import type { PanelEvents } from "./panel-events.ts";
import { weekOf } from "./week.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  document.body.replaceChildren();
});

const house = stateView({
  schedules: [
    scheduleView({ id: "home", name: "Home" }),
    scheduleView({ id: "work", name: "Work" }),
    scheduleView({ id: "old", name: "Old" }),
  ],
  defaultScheduleId: "home",
  rooms: [
    roomView({ roomId: "a", name: "Attic", scheduleId: "work", valveIds: ["v"] }),
    roomView({ roomId: "b", name: "Bath", scheduleId: "work" }),
    roomView({ roomId: "c", name: "Cellar", scheduleId: "work" }),
  ],
  valves: [valveView({ valveId: "v", name: "Knob", sync: "pending", syncReason: "valve_silent" })],
});

const admin: MeView = { role: "admin" };

async function mount(state: StateView = house, me: MeView = admin, language: Language = "en") {
  const list = document.createElement("hm-schedules");
  list.state = state;
  list.me = me;
  list.language = language;
  document.body.append(list);
  const actions: PanelEvents["hm-schedule-action"][] = [];
  const navigated = vi.fn<(route: PanelEvents["hm-navigate"]["route"]) => void>();
  list.addEventListener("hm-schedule-action", (e) => actions.push(e.detail));
  list.addEventListener("hm-navigate", (e) => {
    navigated(e.detail.route);
  });
  await settled(list);
  return { list, actions, navigated };
}

const row = (id: string): string => `.schedule[data-id="${id}"]`;

async function openMenu(list: HTMLElement, id: string) {
  find(list, `${row(id)} button.options`).click();
  await settled(list);
}

const item = (list: HTMLElement, action: string) =>
  find(list, `.menu button[data-action="${action}"]`) as HTMLButtonElement;

describe("hm-schedules", () => {
  describe("render", () => {
    describe("With an admin", () => {
      it("shows New schedule and each row's menu", async () => {
        const { list, actions } = await mount();
        expect(findAll(list, ".schedule button.options")).toHaveLength(3);
        const add = find(list, "button.new");
        expect(deepText(add)).toBe(en["panel.schedules.new"]);
        add.click();
        expect(actions).toEqual([{ action: "new", scheduleId: undefined }]);
      });

      it("shows each schedule's name, summary, week, rooms and valves", async () => {
        const { list } = await mount();
        const work = find(list, row("work"));
        expect(find(list, `${row("work")} a.name`).getAttribute("href")).toBe("#/schedules/work");
        expect(deepText(work)).toContain("Points a day: 2");
        expect(work.querySelector("hm-mini-week")).not.toBeNull();
        expect(deepText(work)).toContain("Attic, Bath, Cellar");
        expect(deepText(work)).toContain("Valves up to date: 0 of 1");
        expect(deepText(work)).toContain("Knob: the valve is not responding");
      });
    });

    describe("With an own week for the season in force (M1)", () => {
      const COLD = [{ days: "all", temperature: { "00:00": "comfort" } }] as const;
      const plain = scheduleView({ id: "home", name: "Home" });
      const own = scheduleView({ id: "work", name: "Work" });
      const state = stateView({
        schedules: [plain, { ...own, document: { ...own.document, seasons: { winter: COLD } } }],
        season: seasonView({ season: "winter" }),
      });
      const drawn = (list: HTMLElement, id: string) =>
        (find(list, `${row(id)} hm-mini-week`) as HTMLElementTagNameMap["hm-mini-week"]).week;

      it("draws that week, and says which it is", async () => {
        const { list } = await mount(state);
        expect(drawn(list, "work")).toEqual(weekOf(COLD));
        expect(deepText(find(list, `${row("work")} .which`))).toBe("The Winter week");
      });

      it("draws the default week of the others, and in another season", async () => {
        const { list } = await mount(state);
        expect(drawn(list, "home")).toEqual(weekOf(plain.document.week));
        expect(maybe(list, `${row("home")} .which`)).toBeUndefined();
        list.state = { ...state, season: seasonView({ season: "autumn_spring" }) };
        await settled(list);
        expect(drawn(list, "work")).toEqual(weekOf(own.document.week));
        expect(maybe(list, `${row("work")} .which`)).toBeUndefined();
      });
    });

    describe("With a family member", () => {
      it("shows every schedule with the lock hint, and neither New nor a menu", async () => {
        const { list } = await mount(house, { role: "family" });
        expect(findAll(list, ".schedule")).toHaveLength(3);
        expect(deepText(find(list, ".lock-hint"))).toBe(en["panel.admins_only"]);
        expect(maybe(list, "button.new")).toBeUndefined();
        expect(maybe(list, "button.options")).toBeUndefined();
      });
    });

    describe("With the default schedule", () => {
      it("marks it", async () => {
        const { list } = await mount();
        expect(deepText(find(list, `${row("home")} .default`))).toBe(en["panel.schedules.default"]);
        expect(maybe(list, `${row("work")} .default`)).toBeUndefined();
      });
    });

    describe("With a schedule no room uses", () => {
      it("says Unused", async () => {
        const { list } = await mount();
        expect(deepText(find(list, `${row("old")} .sync`))).toBe(en["panel.schedules.unused"]);
      });
    });

    describe("With rooms whose valves are all up to date", () => {
      it("says that the valves are up to date", async () => {
        const state = stateView({
          ...house,
          valves: [valveView({ valveId: "v", sync: "in_sync" })],
        });
        const { list } = await mount(state);
        expect(deepText(find(list, `${row("work")} .sync`))).toBe(en["panel.schedules.up_to_date"]);
      });
    });

    describe("With rooms that have no managed valve", () => {
      it("says that there are no managed valves", async () => {
        const state = stateView({
          ...house,
          rooms: [roomView({ roomId: "a", scheduleId: "work", managed: false, valveIds: ["v"] })],
        });
        const { list } = await mount(state);
        expect(deepText(find(list, `${row("work")} .sync`))).toBe(en["panel.schedules.no_valves"]);
      });
    });

    describe("With a long sync text", () => {
      it("lets its chip wrap inside the column", async () => {
        const { list } = await mount();
        const chip = find(list, `${row("work")} .sync .chip`);
        expect(getComputedStyle(chip).whiteSpace).toBe("normal");
      });
    });

    describe("With no schedule", () => {
      it("says that rooms are not managed until there is one", async () => {
        const { list } = await mount(stateView({ configState: "empty" }));
        expect(deepText(find(list, ".empty"))).toBe(en["panel.schedules.empty"]);
        expect(maybe(list, "button.new")).toBeDefined();
      });
    });

    describe("With an unreadable config", () => {
      it("says that the configuration cannot be read, and shows neither an empty list nor New schedule", async () => {
        const { list } = await mount(stateView({ configState: "unreadable" }));
        expect(deepText(find(list, ".unreadable"))).toBe(en["panel.schedules.unreadable"]);
        expect(maybe(list, ".empty")).toBeUndefined();
        expect(maybe(list, ".schedule")).toBeUndefined();
        expect(maybe(list, "button.new")).toBeUndefined();
      });
    });

    describe("With Russian", () => {
      it("writes a count after its noun", async () => {
        const { list } = await mount(house, admin, "ru");
        expect(deepText(find(list, `${row("work")} .sync`))).toContain(
          "Актуальных клапанов: 0 из 1",
        );
      });
    });
  });

  describe("the counts line", () => {
    const counted = stateView({
      ...house,
      rooms: [
        ...house.rooms,
        roomView({ roomId: "d", scheduleId: "home", managed: false }),
        roomView({ roomId: "e" }),
      ],
    });
    const line = (list: HTMLElement) => deepText(find(list, ".counts"));

    describe("With schedules and rooms", () => {
      it("counts the schedules and the managed rooms that follow one, and names the default", async () => {
        const { list } = await mount(counted);
        expect(line(list)).toBe("Schedules: 3 · Rooms: 3 · default: Home");
      });
    });

    describe("With a family member", () => {
      it("shows the same line", async () => {
        const { list } = await mount(counted, { role: "family" });
        expect(line(list)).toBe("Schedules: 3 · Rooms: 3 · default: Home");
      });
    });

    describe("With no default schedule", () => {
      it("leaves the default out", async () => {
        const { list } = await mount(stateView({ configState: "empty" }));
        expect(line(list)).toBe("Schedules: 0 · Rooms: 0");
      });
    });

    describe("With Russian", () => {
      it("writes each count after its noun", async () => {
        const { list } = await mount(counted, admin, "ru");
        expect(line(list)).toBe("Расписаний: 3 · Комнат: 3 · по умолчанию: Home");
      });
    });

    describe("With an unreadable config", () => {
      it("shows no line", async () => {
        const { list } = await mount(stateView({ configState: "unreadable" }));
        expect(maybe(list, ".counts")).toBeUndefined();
      });
    });
  });

  describe("the row menu", () => {
    describe("With a schedule no room uses", () => {
      it("emits the chosen action for that schedule and closes", async () => {
        const { list, actions } = await mount();
        for (const action of ["rename", "duplicate", "assign", "default", "delete"] as const) {
          await openMenu(list, "old");
          item(list, action).click();
          await settled(list);
          expect(maybe(list, ".menu")).toBeUndefined();
        }
        expect(actions.map((a) => [a.action, a.scheduleId])).toEqual(
          ["rename", "duplicate", "assign", "default", "delete"].map((a) => [a, "old"]),
        );
      });

      it("opens the editor's page on Edit", async () => {
        const { list, navigated, actions } = await mount();
        await openMenu(list, "old");
        item(list, "edit").click();
        expect(navigated).toHaveBeenCalledWith({ tab: "schedule", scheduleId: "old" });
        expect(actions).toEqual([]);
      });
    });

    describe("With a schedule three rooms use", () => {
      it("disables Delete and says that 3 rooms use it", async () => {
        const { list } = await mount();
        await openMenu(list, "work");
        expect(item(list, "delete").disabled).toBe(true);
        expect(deepText(find(list, ".menu"))).toContain("Used by rooms: 3");
        expect(item(list, "default").disabled).toBe(false);
      });
    });

    describe("With the default schedule", () => {
      it("disables Delete and Make default", async () => {
        const { list } = await mount();
        await openMenu(list, "home");
        expect(item(list, "delete").disabled).toBe(true);
        expect(item(list, "default").disabled).toBe(true);
      });
    });

    describe("With Escape or a tap outside", () => {
      const escape = (from: HTMLElement) =>
        from.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
        );

      it("closes, and Escape gives the focus back to its button", async () => {
        const { list } = await mount();
        await openMenu(list, "work");
        const button = find(list, `${row("work")} button.options`);
        expect(button.getAttribute("aria-expanded")).toBe("true");
        item(list, "rename").focus();
        escape(item(list, "rename"));
        await settled(list);
        expect(maybe(list, ".menu")).toBeUndefined();
        expect(button.getAttribute("aria-expanded")).toBe("false");
        expect(deepActive(document)).toBe(button);

        await openMenu(list, "work");
        document.body.click();
        await settled(list);
        expect(maybe(list, ".menu")).toBeUndefined();
      });

      it("a tap on another row's control keeps that control's focus", async () => {
        const { list } = await mount();
        await openMenu(list, "work");
        const other = find(list, `${row("old")} button.options`);
        other.focus();
        other.click();
        await settled(list);
        expect(findAll(list, ".menu")).toHaveLength(1);
        expect(maybe(list, `${row("old")} .menu`)).toBeDefined();
        expect(deepActive(document)).toBe(other);
      });
    });

    describe("With its schedule deleted elsewhere", () => {
      it("is closed when the schedule returns, and the focus went to the title", async () => {
        const { list } = await mount();
        await openMenu(list, "work");
        item(list, "rename").focus();
        list.state = { ...house, schedules: house.schedules.filter((s) => s.id !== "work") };
        await settled(list);
        expect(deepActive(document)).toBe(find(list, "h2"));
        list.state = house;
        await settled(list);
        expect(maybe(list, ".menu")).toBeUndefined();
      });
    });
  });
});

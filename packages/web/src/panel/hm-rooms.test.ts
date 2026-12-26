import type { HouseView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { fail, houseView, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import type { PanelOptions } from "../../test/panel.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { ROOMS_VIEW_KEY } from "./store.ts";

const en = DICTIONARIES.en;

afterEach(unmountPanels);

const rooms = stateView({
  timeZone: "Europe/Amsterdam",
  houseMode: houseView(),
  rooms: [
    roomView({ roomId: "living", name: "Living room" }),
    roomView({ roomId: "study", name: "Study" }),
  ],
});

function type(input: HTMLElement, value: string): void {
  (input as HTMLInputElement).value = value;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

async function openHouseMode(app: HTMLElement): Promise<void> {
  find(app, "hm-rooms", "button.house-mode").click();
  await settled(app);
}

describe("hm-rooms", () => {
  describe("view switch", () => {
    describe("With nothing stored", () => {
      it("shows cards", async () => {
        const { app } = await mountTestPanel({ state: rooms });
        expect(findAll(app, "hm-rooms", "hm-room-card")).toHaveLength(2);
        expect(findAll(app, "hm-rooms", "hm-room-tile")).toHaveLength(0);
      });
    });

    describe("With tiles chosen", () => {
      it("stores tiles under heatmaster.roomsView and shows tiles", async () => {
        const { app, stored } = await mountTestPanel({ state: rooms });
        find(app, "hm-rooms", 'button[data-view="tiles"]').click();
        await settled(app);
        expect(ROOMS_VIEW_KEY).toBe("heatmaster.roomsView");
        expect(stored.get("heatmaster.roomsView")).toBe("tiles");
        expect(findAll(app, "hm-rooms", "hm-room-tile")).toHaveLength(2);
        expect(findAll(app, "hm-rooms", "hm-room-card")).toHaveLength(0);
      });
    });

    describe("With storage throwing", () => {
      it("still shows cards", async () => {
        const { app } = await mountTestPanel({ state: rooms, storageThrows: true });
        expect(findAll(app, "hm-rooms", "hm-room-card")).toHaveLength(2);
      });
    });
  });

  describe("admin parts", () => {
    describe("With a family viewer", () => {
      it("shows Add room disabled with a lock hint", async () => {
        const { app } = await mountTestPanel({ state: rooms, me: { role: "family" } });
        const add = find(app, "hm-rooms", "button.add-room") as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        expect(deepText(find(app, "hm-rooms", ".lock-hint"))).toBe(en["panel.admins_only"]);
      });
    });
  });

  describe("Set house mode", () => {
    describe("With the panel open", () => {
      it("shows the element", async () => {
        const { app } = await mountTestPanel({ state: rooms });
        expect(maybe(app, "hm-rooms", "hm-house-mode")).toBeUndefined();
        await openHouseMode(app);
        expect(maybe(app, "hm-rooms", ".house", "hm-house-mode")).toBeDefined();
      });
      it("closes when it says done", async () => {
        const { app } = await mountTestPanel({ state: rooms });
        await openHouseMode(app);
        emit(find(app, "hm-rooms", "hm-house-mode"), "hm-house-mode-done", {});
        await settled(app);
        expect(maybe(app, "hm-rooms", ".house")).toBeUndefined();
      });
      it("stays open after an ignored event while another one takes its place", async () => {
        const event = { title: "Vacation in Rome", from: Date.UTC(2026, 11, 22, 23) };
        const calendar = { ...event, until: Date.UTC(2026, 11, 30, 23) };
        const { app, client, push } = await mountTestPanel({
          state: { ...rooms, houseMode: houseView({ calendar }) },
        });
        await openHouseMode(app);
        find(app, "hm-rooms", "hm-house-mode", "button.event-ignore").click();
        await settled(app);
        expect(client.ignoreEvent).toHaveBeenCalledExactlyOnceWith(event);
        await push({
          ...rooms,
          houseMode: houseView({ calendar: { ...calendar, title: "Vacation at the sea" } }),
        });
        expect(deepText(find(app, "hm-rooms", "hm-house-mode", ".event-title"))).toBe(
          "Vacation at the sea",
        );
      });
      it("shows the refusal of an ignored event beside it, out of the toast", async () => {
        const calendar = { title: "Vacation in Rome", from: 0, until: Date.UTC(2026, 11, 30, 23) };
        const { app } = await mountTestPanel({
          state: { ...rooms, houseMode: houseView({ calendar }) },
          client: { ignoreEvent: vi.fn(() => Promise.resolve(fail("network"))) },
        });
        await openHouseMode(app);
        find(app, "hm-rooms", "hm-house-mode", "button.event-ignore").click();
        await settled(app);
        expect(deepText(find(app, "hm-rooms", "hm-house-mode", ".event-error"))).toBe(
          `${en["error.network"]} ${en["error.may_arrive"]}`,
        );
        expect(maybe(app, ".toast")).toBeUndefined();
      });
    });

    describe("With a vacation range 20–27 Dec", () => {
      it("calls setVacation with the two instants in the house zone", async () => {
        const { app, client } = await mountTestPanel({ state: rooms });
        await openHouseMode(app);
        type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-from"), "2026-12-20T10:00");
        type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-until"), "2026-12-27T16:00");
        find(app, "hm-rooms", "hm-house-mode", "button.vacation-set").click();
        await settled(app);
        // Amsterdam is UTC+1 in December.
        expect(client.setVacation).toHaveBeenCalledWith(
          "2026-12-20T09:00:00.000Z",
          "2026-12-27T15:00:00.000Z",
        );
      });
    });

    describe("With a range whose end is before its start", () => {
      it("shows vacation_range_invalid and sends nothing", async () => {
        const { app, client } = await mountTestPanel({ state: rooms });
        await openHouseMode(app);
        type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-from"), "2026-12-27T16:00");
        type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-until"), "2026-12-20T10:00");
        find(app, "hm-rooms", "hm-house-mode", "button.vacation-set").click();
        await settled(app);
        expect(deepText(find(app, "hm-rooms", "hm-house-mode", ".vacation-error"))).toBe(
          en["error.vacation_range_invalid"],
        );
        expect(client.setVacation).not.toHaveBeenCalled();
      });
    });
  });

  describe("notes about a vacation", () => {
    const HOUR = 60 * 60 * 1000;
    const NOW = Date.UTC(2026, 11, 17, 12);
    const ada = (status: "home" | "away") =>
      ({ ref: "ha:person.ada", status, countsHome: status === "home" }) as const;
    const show = async (house: Partial<HouseView>) => {
      const { app } = await mountTestPanel({
        state: {
          ...rooms,
          settingNames: { "ha:person.ada": "Ada" },
          houseMode: houseView({ trackers: [ada("home")], ...house }),
        },
        nowMs: NOW,
      });
      return {
        app,
        notes: () => findAll(app, "hm-rooms", ".house-notes p").map((note) => deepText(note)),
      };
    };
    const planned = (from: number) => ({ from, until: NOW + 90 * HOUR });
    const running = {
      mode: "vacation",
      reason: "planned",
      planned: planned(NOW - HOUR),
    } as const;
    describe("With a planned one that begins within a day", () => {
      it("says from when, and that it begins with people at home", async () => {
        const { notes } = await show({ planned: planned(NOW + 24 * HOUR) });
        expect(notes()).toEqual([
          `${en["panel.house.coming"].replace("{at}", "18 Dec 13:00")} ${en["panel.house.coming_home"]}`,
        ]);
      });
      it("says nothing earlier than that", async () => {
        const { notes } = await show({ planned: planned(NOW + 24 * HOUR + 60_000) });
        expect(notes()).toEqual([]);
      });
      it("says what a Home set by hand does to it when they leave late", async () => {
        const { notes } = await show({
          planned: planned(NOW + HOUR),
          reason: "forced",
          forced: true,
          forcedRule: "change",
        });
        expect(notes()).toEqual([
          `${en["panel.house.coming"].replace("{at}", "14:00")} ${en["panel.house.over_if"]} ${en["panel.house.auto_before"]}`,
        ]);
      });
      const calendar = { title: "Trip", ...planned(NOW + HOUR) };
      it("says nothing of an event, as that waits for an empty house", async () => {
        expect((await show({ calendar })).notes()).toEqual([]);
      });
      it("says it of an event without trackers", async () => {
        const { notes } = await show({ calendar, tracked: false, trackers: [] });
        expect(notes()).toHaveLength(1);
      });
    });
    describe("With one that runs while someone is home", () => {
      it("names them and says how to end it, without the panel being opened", async () => {
        const { notes } = await show(running);
        expect(notes()).toEqual([en["panel.house.rooms_home"].replace("{names}", "Ada")]);
      });
      it("says nothing with nobody home", async () => {
        const { notes } = await show({ ...running, trackers: [ada("away")] });
        expect(notes()).toEqual([]);
      });
      it("leaves it to the panel while that is open", async () => {
        const { app, notes } = await show(running);
        await openHouseMode(app);
        expect(notes()).toEqual([]);
      });
    });
  });

  describe("house panel", () => {
    const opened = async (options: PanelOptions = {}) => {
      const panel = await mountTestPanel({ state: rooms, ...options });
      const { app } = panel;
      await openHouseMode(app);
      const press = async (selector: string): Promise<void> => {
        const place = selector === "button.house-mode" ? [] : ["hm-house-mode"];
        find(app, "hm-rooms", ...place, selector).click();
        await settled(app);
      };
      const sent = vi.fn();
      app.addEventListener("hm-set-house-mode", (event) => {
        sent(event.detail);
      });
      const isOpen = (): boolean => maybe(app, "hm-rooms", ".house") !== undefined;
      return { ...panel, press, sent, isOpen };
    };
    const save = (app: HTMLElement): HTMLButtonElement =>
      find(app, "hm-rooms", "hm-house-mode", "button.mode-save") as HTMLButtonElement;

    const plan = async (app: HTMLElement): Promise<void> => {
      type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-from"), "2026-12-20T10:00");
      type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-until"), "2026-12-27T16:00");
      find(app, "hm-rooms", "hm-house-mode", "button.vacation-set").click();
      await settled(app);
    };

    describe("choosing a mode", () => {
      it("marks it as chosen, sends nothing", async () => {
        const { app, press, sent } = await opened();
        await press('button[data-mode="away"]');
        const pressed = findAll(
          app,
          "hm-rooms",
          "hm-house-mode",
          '.modes button[aria-pressed="true"]',
        );
        expect(pressed.map((button) => button.dataset.mode)).toEqual(["away"]);
        expect(sent).not.toHaveBeenCalled();
      });
      it("says the whole house changes now", async () => {
        const { app, press } = await opened();
        await press('button[data-mode="away"]');
        expect(deepText(find(app, "hm-rooms", "hm-house-mode", ".mode-hint"))).toBe(
          en["panel.house.hint_now"].replace("{button}", "Set Away now"),
        );
        expect(en["panel.house.hint_now"]).toMatch(/whole house at once/);
      });
    });

    describe("save", () => {
      describe("Mode chosen", () => {
        it("emits hm-set-house-mode once", async () => {
          const { press, sent, isOpen } = await opened();
          await press('button[data-mode="away"]');
          await press("button.mode-save");
          expect(sent).toHaveBeenCalledExactlyOnceWith({ mode: "away", until: "change" });
          expect(isOpen()).toBe(false);
        });
        it("a double tap makes one call", async () => {
          const { app, client, press } = await opened();
          await press('button[data-mode="away"]');
          save(app).click();
          save(app).click();
          await settled(app);
          expect(client.houseMode).toHaveBeenCalledExactlyOnceWith({
            mode: "away",
            until: "change",
          });
        });
      });
      describe("Mode is the one in force", () => {
        it("Save is disabled", async () => {
          const { app, press } = await opened();
          expect(save(app).disabled).toBe(true);
          await press('button[data-mode="auto"]');
          expect(save(app).disabled).toBe(true);
        });
      });
      describe("Refused by the server", () => {
        it("the panel stays open with the reason, out of the toast", async () => {
          const { app, press, isOpen } = await opened({
            client: { houseMode: vi.fn(() => Promise.resolve(fail("network"))) },
          });
          await press('button[data-mode="away"]');
          await press("button.mode-save");
          expect(isOpen()).toBe(true);
          expect(deepText(find(app, "hm-rooms", "hm-house-mode", ".mode-error"))).toBe(
            `${en["error.network"]} ${en["error.may_arrive"]}`,
          );
          expect(maybe(app, ".toast")).toBeUndefined();
        });
      });
    });

    describe("planning a vacation", () => {
      describe("Refused by the server", () => {
        it("the panel stays open, the dates stay, the reason is beside them", async () => {
          const { app, isOpen } = await opened({
            client: {
              setVacation: vi.fn(() => Promise.resolve(fail("vacation_range_invalid"))),
            },
          });
          await plan(app);
          expect(isOpen()).toBe(true);
          const from = find(
            app,
            "hm-rooms",
            "hm-house-mode",
            "input.vacation-from",
          ) as HTMLInputElement;
          expect(from.value).toBe("2026-12-20T10:00");
          expect(
            deepText(find(app, "hm-rooms", "hm-house-mode", ".vacation-plan .vacation-error")),
          ).toBe(en["error.vacation_range_invalid"]);
          expect(maybe(app, ".toast")).toBeUndefined();
        });
      });
      describe("Accepted", () => {
        it("the panel closes", async () => {
          const { app, isOpen } = await opened();
          await plan(app);
          expect(isOpen()).toBe(false);
        });
      });
      describe("With nothing planned", () => {
        it("Clear is disabled", async () => {
          const { app } = await opened();
          const clear = find(
            app,
            "hm-rooms",
            "hm-house-mode",
            "button.vacation-clear",
          ) as HTMLButtonElement;
          expect(clear.disabled).toBe(true);
        });
      });
    });

    describe("one part saved while the other holds a draft", () => {
      const from = (app: HTMLElement): string =>
        (find(app, "hm-rooms", "hm-house-mode", "input.vacation-from") as HTMLInputElement).value;
      const chosen = (app: HTMLElement) =>
        findAll(app, "hm-rooms", "hm-house-mode", '.modes button[aria-pressed="true"]').map(
          (b) => b.dataset.mode,
        );
      it("a saved mode keeps the panel open with the typed dates", async () => {
        const { app, client, press, isOpen } = await opened();
        type(find(app, "hm-rooms", "hm-house-mode", "input.vacation-from"), "2026-12-20T10:00");
        await press('button[data-mode="vacation"]');
        await press("button.mode-save");
        expect(client.houseMode).toHaveBeenCalledOnce();
        expect(isOpen()).toBe(true);
        expect(from(app)).toBe("2026-12-20T10:00");
        expect(chosen(app)).toEqual(["auto"]);
      });
      it("a saved vacation keeps the panel open with the chosen mode", async () => {
        const { app, client, press, isOpen } = await opened();
        await press('button[data-mode="away"]');
        await plan(app);
        expect(client.setVacation).toHaveBeenCalledOnce();
        expect(isOpen()).toBe(true);
        expect(chosen(app)).toEqual(["away"]);
        await press("button.mode-save");
        expect(isOpen()).toBe(false);
      });
      it("a cleared vacation empties the dates and keeps the chosen mode", async () => {
        const planned = { from: Date.UTC(2026, 11, 20, 9), until: Date.UTC(2026, 11, 27, 15) };
        const { app, press, isOpen } = await opened({
          state: { ...rooms, houseMode: houseView({ planned }) },
        });
        expect(from(app)).toBe("2026-12-20T10:00");
        await press('button[data-mode="away"]');
        await press("button.vacation-clear");
        expect(isOpen()).toBe(true);
        expect(from(app)).toBe("");
        expect(chosen(app)).toEqual(["away"]);
      });
    });

    describe("opened again", () => {
      it("shows the mode in force, not the one chosen and left", async () => {
        const { app, press } = await opened();
        await press('button[data-mode="away"]');
        await press("button.house-mode");
        await press("button.house-mode");
        const pressed = findAll(
          app,
          "hm-rooms",
          "hm-house-mode",
          '.modes button[aria-pressed="true"]',
        );
        expect(pressed.map((button) => button.dataset.mode)).toEqual(["auto"]);
      });
    });

    describe("closing it with its button", () => {
      it("is what the button is called while the panel is open", async () => {
        const { app, press } = await opened();
        const name = (): string => deepText(find(app, "hm-rooms", "button.house-mode"));
        expect(name()).toBe(en["panel.house.close"]);
        await press("button.house-mode");
        expect(name()).toBe(en["panel.house.set"]);
      });
      it("asks when something is chosen or typed, and stays open without a yes", async () => {
        const confirm = vi.fn(() => false);
        const { press, isOpen } = await opened({ confirm });
        await press('button[data-mode="home"]');
        await press("button.house-mode");
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.house.close_question"]);
        expect(isOpen()).toBe(true);
      });
      it("closes after a yes", async () => {
        const { press, isOpen } = await opened();
        await press('button[data-mode="home"]');
        await press("button.house-mode");
        expect(isOpen()).toBe(false);
      });
      it("asks nothing with nothing to lose", async () => {
        const confirm = vi.fn(() => false);
        const { press, isOpen } = await opened({ confirm });
        await press("button.house-mode");
        expect(confirm).not.toHaveBeenCalled();
        expect(isOpen()).toBe(false);
      });
    });

    describe("leaving the Rooms tab", () => {
      it("closes the panel", async () => {
        const { app, hash, isOpen } = await opened();
        hash.set("#/rooms/living");
        await settled(app);
        hash.set("#/rooms");
        await settled(app);
        expect(isOpen()).toBe(false);
      });
    });

    describe("closed by a save", () => {
      it("the focus goes to Set house mode", async () => {
        const { app, press } = await opened();
        await press('button[data-mode="away"]');
        save(app).focus();
        await press("button.mode-save");
        expect(deepActive(document)).toBe(find(app, "hm-rooms", "button.house-mode"));
      });
      it("showing the tab, even after a save, takes no focus", async () => {
        const { app, hash, press } = await opened();
        await press('button[data-mode="away"]');
        await press("button.mode-save");
        (document.activeElement as HTMLElement | null)?.blur();
        find(app, "hm-rooms", "button.house-mode").blur();
        hash.set("#/rooms/living");
        await settled(app);
        deepActive(document)?.blur();
        // Not by a link, with which every page takes the focus to its heading.
        hash.back();
        await settled(app);
        expect(deepActive(document)).toBeUndefined();
      });
      it("a control focused meanwhile keeps the focus", async () => {
        const { app, press } = await opened();
        await press('button[data-mode="away"]');
        const tiles = find(app, "hm-rooms", 'button[data-view="tiles"]');
        tiles.focus();
        await press("button.mode-save");
        expect(deepActive(document)).toBe(tiles);
      });
    });

    describe("the mode in force", () => {
      it("is marked by more than the background colour", async () => {
        const { app } = await opened({
          state: { ...rooms, houseMode: houseView({ mode: "away", forced: true }) },
        });
        const marked = findAll(app, "hm-rooms", "hm-house-mode", ".modes button").filter(
          (button) => deepText(button) !== "" && deepText(button).includes(en["panel.house.now"]),
        );
        expect(marked.map((button) => button.dataset.mode)).toEqual(["away"]);
      });
    });
  });
});

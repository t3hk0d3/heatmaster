import type { AddRoomRequest, ConfigView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import { DICTIONARIES, LANGUAGE_KEY } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import {
  configView,
  fail,
  houseView,
  ok,
  planView,
  problemView,
  roomView,
  scheduleView,
  seasonView,
  stateView,
  unassignedView,
  valveView,
} from "../../test/builders.ts";
import type { ClientMocks } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, scrolledBy, settled } from "../../test/dom.ts";
import type { PanelOptions } from "../../test/panel.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { WORK, mountSchedulePanel } from "../../test/schedule-panel.ts";
import type { ScheduleHouse } from "../../test/schedule-panel.ts";
import "./hm-app.ts";
import type { HmRoomPage } from "./hm-room-page.ts";
import type { HmRooms } from "./hm-rooms.ts";
import { deepActive, pageTitle } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents, ScheduleAction } from "./panel-events.ts";
import type { SettingsForm } from "./settings-form.ts";
import { roomSetupKey } from "./store.ts";

const en = DICTIONARIES.en;
/** What an action says that got no answer. */
const NO_ANSWER = `${en["error.network"]} ${en["error.may_arrive"]}`;

afterEach(() => {
  vi.useRealTimers();
  unmountPanels();
});

const setup = mountTestPanel;

const living = stateView({ rooms: [roomView({ roomId: "living", name: "Living" })] });

describe("hm-app", () => {
  describe("render", () => {
    describe("With a family viewer", () => {
      it("shows no admin menu", async () => {
        const { app } = await setup({ me: { role: "family", name: "Kid" } });
        expect(maybe(app, "hm-header", "hm-admin-menu")).toBeUndefined();
      });

      it("shows Stop writing enabled", async () => {
        const { app } = await setup({ me: { role: "family", name: "Kid" } });
        const stop = find(app, "hm-header", "button.stop") as HTMLButtonElement;
        expect(deepText(stop)).toBe(en["panel.header.stop"]);
        expect(stop.disabled).toBe(false);
      });
    });

    describe("With an admin viewer and writes held", () => {
      it("shows Writes stopped and Release writes in the admin menu", async () => {
        const { app } = await setup({
          me: { role: "admin", name: "Parent" },
          state: stateView({ held: true }),
        });
        expect(deepText(find(app, "hm-header", "button.stop"))).toBe(en["panel.header.stopped"]);
        find(app, "hm-header", "hm-admin-menu", "button.gear").click();
        await settled(app);
        const release = find(app, "hm-header", "hm-admin-menu", "button.release");
        expect(deepText(release)).toBe(en["panel.admin.release"]);
      });
    });

    describe("With hash #/rooms/living", () => {
      it("shows the room page for living", async () => {
        const { app } = await setup({ state: living, hash: "#/rooms/living" });
        expect((find(app, "hm-room-page") as HmRoomPage).roomId).toBe("living");
      });
    });

    describe("With an unknown room id", () => {
      it("shows the rooms tab with a not-found note", async () => {
        const { app } = await setup({ state: living, hash: "#/rooms/attic" });
        expect(maybe(app, "hm-room-page")).toBeUndefined();
        expect(maybe(app, "hm-rooms")).toBeDefined();
        expect(deepText(find(app, ".not-found"))).toBe(
          en["panel.room_not_found"].replace("{id}", "attic"),
        );
      });
    });

    describe("With connection lost", () => {
      it("shows the connection note, keeps the last state", async () => {
        const { app, status } = await setup({ state: living });
        await status("lost");
        expect(deepText(find(app, ".connection"))).toBe(en["panel.connection.lost"]);
        expect((find(app, "hm-rooms") as HmRooms).state).toEqual(living);
      });
    });
  });

  describe("language", () => {
    describe("With ru chosen", () => {
      it("stores it under heatmaster.language and sets document lang ru", async () => {
        const { app, stored } = await setup();
        find(app, "hm-header", 'button[data-language="ru"]').click();
        await settled(app);
        expect(stored.get(LANGUAGE_KEY)).toBe("ru");
        expect(document.documentElement.lang).toBe("ru");
      });
    });
  });

  describe("Stop writing", () => {
    const press = async (yes: boolean) => {
      const confirm = vi.fn(() => yes);
      const panel = await setup({ confirm });
      find(panel.app, "hm-header", "button.stop").click();
      await settled(panel.app);
      return { ...panel, confirm };
    };
    describe("Confirmed", () => {
      it("calls stopWriting", async () => {
        const { client, confirm } = await press(true);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.header.stop_question"]);
        expect(client.stopWriting).toHaveBeenCalledTimes(1);
      });
    });

    describe("Declined", () => {
      it("makes no call", async () => {
        const { client } = await press(false);
        expect(client.stopWriting).not.toHaveBeenCalled();
      });
    });

    describe("With a refused answer", () => {
      it("shows the error's text in the toast", async () => {
        const { app } = await setup({
          client: { stopWriting: vi.fn(() => Promise.resolve(fail("network"))) },
        });
        find(app, "hm-header", "button.stop").click();
        await settled(app);
        expect(deepText(find(app, ".toast p"))).toBe(NO_ANSWER);
      });
    });
  });

  describe("after an action succeeds", () => {
    const LAST = 6000;
    const house = stateView({
      timeZone: "Europe/Amsterdam",
      rooms: [roomView({ roomId: "living", name: "Living room", houseModeChange: "ignore" })],
      unassigned: [unassignedView({ valveId: "z2m:0x01", name: "Spare valve" })],
    });
    const act = async <K extends keyof PanelEvents>(
      app: HTMLElement,
      name: K,
      detail: PanelEvents[K],
    ): Promise<void> => {
      emit(app, name, detail);
      await settled(app);
    };
    const shown = (app: HTMLElement): string => deepText(find(app, ".saved-region"));

    const cases: readonly (readonly [string, (app: HTMLElement) => Promise<void>, string])[] = [
      [
        "Quick change",
        (app) => act(app, "hm-override-room", { roomId: "living", request: { target: 21.5 } }),
        `Living room: ${formatTemperature(21.5, "en")}`,
      ],
      [
        "Turn off",
        (app) => act(app, "hm-turn-off-room", { roomId: "living", request: {} }),
        "Living room: turned off",
      ],
      [
        "Resume",
        (app) => act(app, "hm-resume-room", { roomId: "living" }),
        "Living room: back to the schedule",
      ],
      [
        "Room choice",
        (app) =>
          act(app, "hm-room-choice", {
            roomId: "living",
            choice: { kind: "house_manual_change", manualChange: "ignore" },
          }),
        `Living room: ${en["panel.choice.house_manual_change"]}`,
      ],
      [
        "Child lock",
        (app) => act(app, "hm-house-child-lock", { policy: "always" }),
        en["panel.choice.house_child_lock"],
      ],
      [
        "House mode",
        (app) => act(app, "hm-set-house-mode", { mode: "away" }),
        `${en["panel.strip.house"]}: ${en["house.mode.away"]}`,
      ],
      [
        "Vacation",
        (app) =>
          act(app, "hm-set-vacation", {
            from: "2026-12-20T09:00:00.000Z",
            until: "2026-12-27T15:00:00.000Z",
          }),
        en["panel.house.vacation_range"],
      ],
      [
        "Vacation cleared",
        (app) => act(app, "hm-clear-vacation", {}),
        en["panel.saved.vacation_cleared"],
      ],
      [
        "Event ignored",
        (app) => act(app, "hm-ignore-event", { event: { title: "Vacation in Rome", from: 0 } }),
        en["panel.saved.event_ignored"],
      ],
      [
        "Resync",
        (app) => act(app, "hm-resync-room", { roomId: "living" }),
        "Living room: resync of its valves",
      ],
      [
        "Add room",
        async (app) => {
          await act(app, "hm-open-add-room", {});
          await act(app, "hm-add-room", { request: { valveId: "z2m:0x01", name: "Pantry" } });
        },
        "Spare valve moved to Pantry",
      ],
      [
        "Add valve",
        async (app) => {
          await act(app, "hm-open-add-valve", { roomId: "living" });
          await act(app, "hm-add-valve", { roomId: "living", valveId: "z2m:0x01" });
        },
        "Spare valve moved to Living room",
      ],
      ["Stop", (app) => act(app, "hm-stop-writing", {}), en["panel.saved.stop"]],
      ["Release", (app) => act(app, "hm-release-writes", {}), en["panel.saved.release"]],
    ];

    describe.each(cases)("%s", (_name, run, what) => {
      it("shows a notice naming what was saved, in a role=status region", async () => {
        const { app } = await setup({ state: house });
        await run(app);
        const region = find(app, ".saved-region");
        expect(region.getAttribute("role")).toBe("status");
        expect(shown(app)).toContain("Saved");
        expect(shown(app)).toContain(what);
        expect(shown(app)).not.toMatch(/applied/i);
      });
    });

    describe("Vacation, whose dates the server decides", () => {
      it("names them once the state shows them", async () => {
        const { app, push } = await setup({ state: house });
        await act(app, "hm-set-vacation", {
          from: "2026-12-20T09:00:00.000Z",
          until: "2026-12-27T15:00:00.000Z",
        });
        expect(shown(app)).not.toContain("Dec");
        const planned = { from: Date.UTC(2026, 11, 20, 9), until: Date.UTC(2026, 11, 27, 15) };
        await push({ ...house, houseMode: houseView({ planned }) });
        expect(shown(app)).toContain("20 Dec 10:00 – 27 Dec 16:00");
        // A later state changes a notice that is right no more.
        await push(house);
        expect(shown(app)).toContain("20 Dec 10:00 – 27 Dec 16:00");
      });
    });

    describe("With a state that says only later that the room states could not be saved", () => {
      const unsaved = {
        ...house,
        problems: [
          problemView({
            kind: "store_write_failed",
            subject: { kind: "system", id: "heatmaster" },
            data: { store: "state" },
          }),
        ],
      };
      const lost = en["panel.saved.lost_on_restart"];
      const resume = (app: HTMLElement) => act(app, "hm-resume-room", { roomId: "living" });
      it("says it too, and no longer “Saved”", async () => {
        const { app, push } = await setup({ state: house });
        await resume(app);
        expect(shown(app)).toContain("Saved");
        await push(unsaved);
        expect(shown(app)).toContain(lost);
        expect(shown(app)).not.toContain("Saved");
      });
      it("still says whether it was sent as it was when the change was accepted", async () => {
        const { app, push } = await setup({ state: { ...house, held: true } });
        await resume(app);
        await push(unsaved);
        expect(shown(app)).toContain(lost);
        expect(shown(app)).toContain(en["panel.saved.unsent"]);
        await resume(app);
        await push({ ...unsaved, held: true });
        expect(shown(app)).not.toContain(en["panel.saved.unsent"]);
      });
      it("goes no later than it would have", async () => {
        const { app, push } = await setup({ state: house });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        await resume(app);
        vi.advanceTimersByTime(LAST - 1);
        await push(unsaved);
        expect(shown(app)).toContain(lost);
        vi.advanceTimersByTime(1);
        await settled(app);
        expect(shown(app)).toBe("");
      });
      it("leaves alone what is not kept with the room states", async () => {
        const { app, push } = await setup({ state: house });
        await act(app, "hm-resync-room", { roomId: "living" });
        const before = shown(app);
        await push(unsaved);
        expect(shown(app)).toBe(before);
      });
    });

    describe("the “Saved” message (m4)", () => {
      /** The message of another thing than the open form, and a clock to move on. */
      const shownSaved = async (over: ScheduleHouse = {}) => {
        let now = Date.UTC(2026, 11, 17, 12);
        const panel = await mountSchedulePanel({ clock: () => now, ...over });
        await act(panel.app, "hm-resume-room", { roomId: "bath" });
        expect(shown(panel.app)).toContain("Saved");
        return {
          ...panel,
          later: (ms: number) => {
            now += ms;
          },
        };
      };
      const READ = 3000;

      it("goes with the next edit once it was there long enough to be read", async () => {
        const { app, click, choose, later } = await shownSaved();
        await click('.week-for button[data-week="winter"]');
        later(READ - 1);
        await choose("select.season", "off");
        expect(shown(app)).toContain("Saved");
        later(1);
        await choose("select.season", "default");
        expect(shown(app)).toBe("");
      });

      it("of the same form goes at once with the next edit", async () => {
        const { app, click, choose } = await mountSchedulePanel();
        await click('.week-for button[data-week="winter"]');
        await choose("select.season", "off");
        await click(".bar .save");
        expect(shown(app)).toContain("Saved");
        await choose("select.season", "default");
        expect(shown(app)).toBe("");
      });

      it("goes with a text that is being typed", async () => {
        const { app, page, later } = await shownSaved();
        const field = find(page(), "hm-week-presets", "input.to") as HTMLInputElement;
        const type = async (text: string) => {
          field.value = text;
          field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          await settled(app);
        };
        await type("07:3");
        expect(shown(app)).toContain("Saved");
        later(READ);
        await type("07:30");
        expect(shown(app)).toBe("");
      });

      it("lies under an open menu", async () => {
        const { app } = await shownSaved({ hash: "#/schedules" });
        find(app, "hm-schedules", "button.options").click();
        find(app, "hm-header", "hm-admin-menu", "button").click();
        await settled(app);
        await act(app, "hm-resume-room", { roomId: "bath" });
        expect(shown(app)).toContain("Saved");
        const layer = (element: HTMLElement) => Number(getComputedStyle(element).zIndex);
        const messages = layer(find(app, ".messages"));
        find(app, "hm-schedules", "button.options").click();
        await settled(app);
        expect(layer(find(app, "hm-schedules", ".menu"))).toBeGreaterThan(messages);
        find(app, "hm-header", "hm-admin-menu", "button").click();
        await settled(app);
        expect(layer(find(app, "hm-header", "hm-admin-menu", ".menu"))).toBeGreaterThan(messages);
      });

      it("goes when a menu opens", async () => {
        const { app } = await shownSaved({ hash: "#/schedules" });
        find(app, "hm-schedules", "button.options").click();
        await settled(app);
        expect(shown(app)).toBe("");
      });

      it("goes when a dialog opens", async () => {
        const { app } = await shownSaved({ hash: "#/schedules" });
        find(app, "hm-schedules", "button.new").click();
        await settled(app);
        expect(shown(app)).toBe("");
      });

      it("stays for a dialog's own change", async () => {
        const { app } = await shownSaved({ hash: "#/schedules" });
        find(app, "hm-schedules", "button.new").click();
        await settled(app);
        const name = find(app, "hm-schedule-dialog", "input.name") as HTMLInputElement;
        name.value = "Guests";
        name.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        await settled(app);
        find(app, "hm-schedule-dialog", "button.confirm").click();
        await settled(app);
        expect(shown(app)).toContain("Guests");
      });
    });

    it("the region is in the page before the text is put in it", async () => {
      const { app } = await setup({ state: house });
      const before = find(app, ".saved-region");
      expect(shown(app)).toBe("");
      await act(app, "hm-resume-room", { roomId: "living" });
      expect(find(app, ".saved-region")).toBe(before);
      expect(shown(app)).not.toBe("");
    });

    describe("Writes held or broker down", () => {
      it("the notice adds that nothing was sent yet", async () => {
        for (const over of [{ held: true }, { links: { z2m: false } }]) {
          const { app } = await setup({ state: { ...house, ...over } });
          await act(app, "hm-resume-room", { roomId: "living" });
          expect(shown(app)).toContain(en["panel.saved.unsent"]);
          unmountPanels();
        }
      });
      it("Stop does not add it: nothing was to be sent", async () => {
        const { app } = await setup({ state: { ...house, links: { z2m: false } } });
        await act(app, "hm-stop-writing", {});
        expect(shown(app)).not.toContain(en["panel.saved.unsent"]);
      });
    });

    describe("Release writes", () => {
      it("adds it only while the valves cannot be reached, not for the state before it", async () => {
        const held = await setup({ state: { ...house, held: true } });
        await act(held.app, "hm-release-writes", {});
        expect(shown(held.app)).not.toContain(en["panel.saved.unsent"]);
        unmountPanels();
        const down = await setup({ state: { ...house, held: true, links: { z2m: false } } });
        await act(down.app, "hm-release-writes", {});
        expect(shown(down.app)).toContain(en["panel.saved.unsent"]);
      });
    });

    describe("Taken out of the page before that", () => {
      it("no timer is left", async () => {
        const { app } = await setup({ state: house });
        vi.useFakeTimers();
        await act(app, "hm-resume-room", { roomId: "living" });
        expect(vi.getTimerCount()).toBe(1);
        app.remove();
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    describe("Six seconds later", () => {
      it("the notice is gone", async () => {
        const { app } = await setup({ state: house });
        vi.useFakeTimers();
        await act(app, "hm-resume-room", { roomId: "living" });
        vi.advanceTimersByTime(LAST - 1);
        await settled(app);
        expect(shown(app)).not.toBe("");
        vi.advanceTimersByTime(1);
        await settled(app);
        expect(shown(app)).toBe("");
      });
    });

    describe("A second action before that", () => {
      it("its notice replaces the first and gets its full time", async () => {
        const { app } = await setup({ state: house });
        vi.useFakeTimers();
        await act(app, "hm-resume-room", { roomId: "living" });
        vi.advanceTimersByTime(LAST - 1000);
        await act(app, "hm-set-house-mode", { mode: "away" });
        expect(shown(app)).toContain(en["house.mode.away"]);
        expect(shown(app)).not.toContain("Living room");
        vi.advanceTimersByTime(LAST - 1);
        await settled(app);
        expect(shown(app)).not.toBe("");
        vi.advanceTimersByTime(1);
        await settled(app);
        expect(shown(app)).toBe("");
      });
    });
  });

  describe("a saved notice that warns of a vacation", () => {
    const LONG = 60 * 60 * 1000;
    const planned = { from: Date.UTC(2026, 11, 20, 9), until: Date.UTC(2026, 11, 27, 15) };
    const forced = { mode: "home", reason: "forced", forced: true, forcedRule: "cleared" } as const;
    const held = (over: Parameters<typeof houseView>[0] = {}) => ({
      ...living,
      timeZone: "Europe/Amsterdam",
      houseMode: houseView({ ...forced, ...over }),
    });
    const kept = (app: HTMLElement) => maybe(app, ".kept");
    /** Dates saved under a Home until Auto. */
    const warned = async (options: PanelOptions = {}) => {
      const panel = await setup({ state: held(), ...options });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      emit(panel.app, "hm-set-vacation", {
        from: "2026-12-20T09:00:00.000Z",
        until: "2026-12-27T15:00:00.000Z",
      });
      await settled(panel.app);
      return panel;
    };
    const send = async <K extends keyof PanelEvents>(
      app: HTMLElement,
      name: K,
      detail: PanelEvents[K],
    ): Promise<void> => {
      emit(app, name, detail);
      await settled(app);
    };

    it("stays, however long it takes to read", async () => {
      const { app } = await warned();
      vi.advanceTimersByTime(LONG);
      await settled(app);
      expect(deepText(find(app, ".kept"))).toContain(
        en["panel.house.blocked"].replace("{mode}", en["house.mode.home"]),
      );
    });
    it("is not among the notices that lie over the page", async () => {
      const { app } = await warned();
      expect(find(app, ".kept").closest(".messages")).toBeNull();
      expect(deepText(find(app, ".saved-region"))).toBe("");
    });
    it.each([["#/rooms"], ["#/seasons"]])(
      "is read out by a region that was there (%s)",
      async (hash) => {
        const { app } = await setup({ state: held(), hash });
        const region = find(app, ".kept-region");
        expect(region.getAttribute("role")).toBe("status");
        await send(app, "hm-set-vacation", {
          from: "2026-12-20T09:00:00.000Z",
          until: "2026-12-27T15:00:00.000Z",
        });
        expect(region.contains(find(app, ".kept"))).toBe(true);
      },
    );
    it("stands on Seasons and modes below the house mode that it is about", async () => {
      const { app } = await warned({ hash: "#/seasons" });
      const slot = find(app, "hm-seasons", 'slot[name="kept"]') as HTMLSlotElement;
      expect(slot.assignedElements()).toEqual([find(app, ".kept-region")]);
      expect(slot.previousElementSibling?.localName).toBe("hm-house-mode");
    });
    it("comes into view, and leaves the focus where it is", async () => {
      const { app } = await setup({ state: held() });
      const button = find(app, "hm-rooms", "button.house-mode");
      button.focus();
      const scrolled = await scrolledBy(() =>
        send(app, "hm-set-vacation", {
          from: "2026-12-20T09:00:00.000Z",
          until: "2026-12-27T15:00:00.000Z",
        }),
      );
      expect(scrolled).toEqual([[find(app, ".kept"), { block: "nearest" }]]);
      expect(deepActive(document)).toBe(button);
    });
    it("names the dates once the state shows them, and does not scroll to it again", async () => {
      const { app, push } = await setup({ state: held() });
      await send(app, "hm-set-vacation", {
        from: "2026-12-20T09:00:00.000Z",
        until: "2026-12-27T15:00:00.000Z",
      });
      expect(await scrolledBy(() => push(held({ planned })))).toEqual([]);
      expect(deepText(find(app, ".kept"))).toContain("20 Dec 10:00 – 27 Dec 16:00");
    });
    it("goes with its close button, which has a name", async () => {
      const { app } = await warned();
      const close = find(app, ".kept button");
      expect(close.getAttribute("aria-label")).toBe(en["panel.saved.close"]);
      close.click();
      await settled(app);
      expect(kept(app)).toBeUndefined();
    });
    it("leaves the focus at its place when it is closed", async () => {
      const { app } = await warned();
      const close = find(app, ".kept button");
      close.focus();
      close.click();
      await settled(app);
      expect(deepActive(document)).toBe(find(app, ".kept-region"));
    });
    it("goes when the page changes", async () => {
      const { app, hash } = await warned();
      hash.set("#/seasons");
      await settled(app);
      expect(kept(app)).toBeUndefined();
    });
    it("stays through an edit, another notice and a refusal of something else", async () => {
      const { app } = await warned({
        client: { resync: vi.fn(() => Promise.resolve(fail("network"))) },
      });
      await send(app, "hm-form-edited", {});
      await send(app, "hm-resume-room", { roomId: "living" });
      expect(deepText(find(app, ".saved-region"))).toContain("Living");
      await send(app, "hm-resync-room", { roomId: "living" });
      expect(kept(app)).toBeDefined();
    });
    it("goes with the next change of the house mode or the dates", async () => {
      const { app } = await warned();
      await send(app, "hm-set-house-mode", { mode: "auto" });
      expect(kept(app)).toBeUndefined();
      expect(deepText(find(app, ".saved-region"))).toContain(en["panel.house.auto"]);
    });
    it.each([
      ["the mode set by hand is over", { ...held({ planned }), houseMode: houseView({ planned }) }],
      ["the dates are cleared elsewhere", held()],
    ] as const)("goes once %s, as it is true no more", async (_, after) => {
      const { app, push } = await warned();
      await push(held({ planned }));
      expect(kept(app)).toBeDefined();
      await push(after);
      expect(kept(app)).toBeUndefined();
    });
    describe("With the house changed elsewhere", () => {
      const RUNS = { from: Date.UTC(2026, 11, 16, 9), until: Date.UTC(2026, 11, 27, 15) };
      const says = (app: HTMLElement): string => deepText(find(app, ".kept"));
      const auto = (over: Parameters<typeof houseView>[0] = {}) => ({
        ...held(),
        houseMode: houseView({ planned, ...over }),
      });
      /** Dates that the state shows, saved under a Home until Auto. */
      const dates = async (options: PanelOptions = {}) => {
        const panel = await warned(options);
        await panel.push(held({ planned }));
        return panel;
      };
      /** A Home that the state shows, saved while `house` is what the house does. */
      const home = async (
        until: "change" | "cleared",
        house: Parameters<typeof houseView>[0],
        options: PanelOptions = {},
      ) => {
        const panel = await setup({ state: auto(house), ...options });
        await send(panel.app, "hm-set-house-mode", { mode: "home", until });
        const shows = { planned, ...house, forcedRule: until };
        await panel.push(held(shows));
        expect(kept(panel.app)).toBeDefined();
        return panel;
      };

      it("names the other mode that keeps the dates from beginning", async () => {
        const { app, push } = await dates();
        await push(held({ planned, mode: "away" }));
        expect(says(app)).toContain(
          en["panel.house.blocked"].replace("{mode}", en["house.mode.away"]),
        );
      });
      it("goes under a Vacation, which keeps no dates from beginning", async () => {
        const { app, push } = await dates();
        await push(held({ planned, mode: "vacation" }));
        expect(kept(app)).toBeUndefined();
      });
      it("says what the other length of the mode does to the dates", async () => {
        const { app, push } = await dates();
        await push(held({ planned, forcedRule: "change" }));
        expect(says(app)).toContain(en["panel.house.over_if"]);
        expect(says(app)).not.toContain(en["panel.saved.blocked"].replace("{what}", "").trim());
      });
      it("names the other end until which a Home heats the house", async () => {
        const { app, push } = await home("change", { planned: RUNS, vacationEnd: "date" });
        expect(says(app)).toContain("27 Dec 16:00");
        const cut = { ...RUNS, until: Date.UTC(2026, 11, 18, 15) };
        await push(held({ planned: cut, vacationEnd: "date", forcedRule: "change" }));
        expect(says(app)).toContain("18 Dec 16:00");
        expect(says(app)).not.toContain("27 Dec");
      });
      it.each([
        ["another mode", { mode: "away" }],
        ["another length", { forcedRule: "change" }],
      ] as const)("goes with %s than the one it says is saved", async (_, other) => {
        const { app, push } = await home("cleared", {});
        await push(held({ planned, ...other }));
        expect(kept(app)).toBeUndefined();
      });
      it("goes with the trip that a Home held back", async () => {
        const trip = { title: "Trip", ...planned };
        const state = { ...held(), houseMode: houseView({ calendar: trip }) };
        const { app, push } = await setup({ state });
        await send(app, "hm-set-house-mode", { mode: "home", until: "cleared" });
        await push(held({ calendar: trip }));
        expect(kept(app)).toBeDefined();
        await push(held());
        expect(kept(app)).toBeUndefined();
      });
      it("stays through a pause, which hides the mode that it interrupts", async () => {
        const { app, push } = await dates();
        const before = says(app);
        await push(held({ planned, reason: "near_home" }));
        expect(says(app)).toBe(before);
      });
      it("speaks the language chosen since", async () => {
        const { app } = await dates();
        find(app, "hm-header", 'button[data-language="ru"]').click();
        await settled(app);
        const { ru } = DICTIONARIES;
        expect(says(app)).toContain(
          ru["panel.house.blocked"].replace("{mode}", ru["house.mode.home"]),
        );
      });
      it("does not say that nothing was sent when only a later link is down", async () => {
        const { app, push } = await dates();
        await push({ ...held({ planned }), links: { z2m: false } });
        expect(says(app)).not.toContain(en["panel.saved.unsent"]);
      });
      it("no longer says that nothing was sent once writes are released", async () => {
        const { app, push } = await warned({ state: { ...held(), held: true } });
        await push({ ...held({ planned }), held: true });
        expect(says(app)).toContain(en["panel.saved.unsent"]);
        await push(held({ planned }));
        expect(says(app)).not.toContain(en["panel.saved.unsent"]);
      });
      it("is not read out again by a state that changes nothing in it", async () => {
        const { app, push } = await dates();
        const observer = new MutationObserver(() => undefined);
        observer.observe(find(app, ".kept-region"), {
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        });
        await push({ ...held({ planned }), rooms: [] });
        expect(observer.takeRecords()).toEqual([]);
        observer.disconnect();
      });
      it("stays when a call for the house mode is refused", async () => {
        const { app } = await dates({
          client: { houseMode: vi.fn(() => Promise.resolve(fail("network"))) },
        });
        await send(app, "hm-set-house-mode", { mode: "auto" });
        expect(kept(app)).toBeDefined();
      });
      describe("Before a state has shown the change", () => {
        const saved = async () => {
          const panel = await setup({ state: auto() });
          await send(panel.app, "hm-set-house-mode", { mode: "home", until: "cleared" });
          return panel;
        };
        it("stays with a state from before it", async () => {
          const { app, push } = await saved();
          await push(auto());
          expect(kept(app)).toBeDefined();
        });
        it("goes when the first state after a lost connection does not show it", async () => {
          const { app, push, status } = await saved();
          await status("lost");
          await status("live");
          expect(kept(app)).toBeDefined();
          await push(auto());
          expect(kept(app)).toBeUndefined();
        });
        it("stays when that state shows it", async () => {
          const { app, push, status } = await saved();
          await status("lost");
          await status("live");
          await push(held({ planned }));
          expect(kept(app)).toBeDefined();
        });
      });
    });
    it("is shown for a Home saved before a vacation too", async () => {
      const { app } = await setup({
        state: { ...living, houseMode: houseView({ planned }) },
      });
      await send(app, "hm-set-house-mode", { mode: "home", until: "cleared" });
      expect(deepText(find(app, ".kept"))).toContain(en["panel.house.lasts_blocks_home"]);
    });
  });

  describe("after an action is refused", () => {
    it("no saved notice", async () => {
      const { app } = await setup({
        client: { houseMode: vi.fn(() => Promise.resolve(fail("network"))) },
      });
      emit(app, "hm-set-house-mode", { mode: "away" });
      await settled(app);
      expect(deepText(find(app, ".saved-region"))).toBe("");
      expect(deepText(find(app, ".toast p"))).toBe(NO_ANSWER);
    });
    it("the notice of an earlier action goes", async () => {
      const { app } = await setup({
        state: living,
        client: {
          resync: vi.fn(() => Promise.resolve(fail("network"))),
          apply: vi.fn(() => Promise.resolve(fail("network"))),
        },
      });
      const shown = (): string => deepText(find(app, ".saved-region"));
      const stop = async (): Promise<void> => {
        emit(app, "hm-stop-writing", {});
        await settled(app);
        expect(shown()).not.toBe("");
      };
      await stop();
      emit(app, "hm-resync-room", { roomId: "living" });
      await settled(app);
      expect(shown()).toBe("");
      await stop();
      emit(app, "hm-save-config", {
        key: roomSetupKey("living"),
        base: { revision: 3, config: {} },
        edit: { paths: [["rooms"]], change: (config) => ({ ...config, rooms: {} }) },
        done: vi.fn(),
      });
      await settled(app);
      expect(shown()).toBe("");
    });
    it("the house panel can be saved again, and closed", async () => {
      const houseMode = vi
        .fn<ApiClient["houseMode"]>()
        .mockResolvedValueOnce(fail("network"))
        .mockResolvedValue(ok(undefined));
      const { app } = await setup({ state: living, client: { houseMode } });
      const press = async (...selector: readonly string[]): Promise<void> => {
        find(app, "hm-rooms", ...selector).click();
        await settled(app);
      };
      await press("button.house-mode");
      await press("hm-house-mode", 'button[data-mode="away"]');
      await press("hm-house-mode", "button.mode-save");
      const toggle = find(app, "hm-rooms", "button.house-mode") as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
      await press("hm-house-mode", "button.mode-save");
      expect(houseMode).toHaveBeenCalledTimes(2);
      expect(maybe(app, "hm-rooms", ".house")).toBeUndefined();
    });
  });

  describe("an open sheet or dialog", () => {
    const quick = ["hm-quick-change", "dialog"] as const;
    const valve = ["hm-add-valve", "dialog"] as const;
    const opened = async (client: PanelOptions["client"] = {}) => {
      const panel = await setup({
        me: { role: "admin" },
        state: living,
        hash: "#/rooms/living",
        client: { config: vi.fn(() => Promise.resolve(ok(configView()))), ...client },
      });
      const open = async (name: "hm-quick-change" | "hm-open-add-valve"): Promise<void> => {
        emit(panel.app, name, { roomId: "living" });
        await settled(panel.app);
      };
      return { ...panel, open };
    };
    describe.each([
      ["quick change", "hm-quick-change", quick],
      ["Add valve", "hm-open-add-valve", valve],
    ] as const)("%s", (_name, event, at) => {
      it("does not come back with its room", async () => {
        const { app, open, push } = await opened();
        await open(event);
        expect(maybe(app, ...at)).toBeDefined();
        await push(stateView());
        await push(living);
        expect(maybe(app, ...at)).toBeUndefined();
      });
      it("closes when the route changes", async () => {
        const { app, hash, open } = await opened();
        await open(event);
        hash.set("#/rooms");
        await settled(app);
        expect(maybe(app, ...at)).toBeUndefined();
      });
    });
    describe("With the dialog open and its schedule gone from the state", () => {
      const dialog = ["hm-schedule-dialog", "dialog"] as const;
      const onList = async (action: ScheduleAction, scheduleId: string | undefined) => {
        const panel = await mountSchedulePanel({ hash: "#/schedules" });
        emit(find(panel.app, "hm-schedules"), "hm-schedule-action", { action, scheduleId });
        await settled(panel.app);
        return panel;
      };
      it("closes it", async () => {
        const { app, elsewhere, arrive } = await onList("rename", "work");
        expect(maybe(app, ...dialog)).toBeDefined();
        elsewhere();
        await arrive();
        expect(maybe(app, ...dialog)).toBeUndefined();
        elsewhere(WORK);
        await arrive();
        expect(maybe(app, ...dialog)).toBeUndefined();
      });
      it("keeps New schedule, which is about none", async () => {
        const { app, elsewhere, arrive } = await onList("new", undefined);
        elsewhere();
        await arrive();
        expect(maybe(app, ...dialog)).toBeDefined();
      });
      it("closes it when the route changes", async () => {
        const { app, hash } = await onList("rename", "work");
        hash.set("#/rooms");
        await settled(app);
        expect(maybe(app, ...dialog)).toBeUndefined();
      });
    });
    it("stays while its call is in flight, so that a refusal is seen", async () => {
      let answer: (result: Result<void>) => void = () => undefined;
      const { app, hash, open } = await opened({
        override: vi.fn(
          () =>
            new Promise<Result<void>>((resolve) => {
              answer = resolve;
            }),
        ),
      });
      await open("hm-quick-change");
      find(app, "hm-quick-change", "button.save").click();
      hash.set("#/rooms");
      await settled(app);
      expect(maybe(app, ...quick)).toBeDefined();
      answer(fail("network"));
      await settled(app);
      expect(deepText(find(app, "hm-quick-change", ".error"))).toBe(NO_ANSWER);
    });
  });

  describe("Dismiss in the toast", () => {
    it("clears the error", async () => {
      const { app } = await setup({
        client: { stopWriting: vi.fn(() => Promise.resolve(fail("network"))) },
      });
      find(app, "hm-header", "button.stop").click();
      await settled(app);
      find(app, ".toast button").click();
      await settled(app);
      expect(maybe(app, ".toast")).toBeUndefined();
    });
  });

  describe("tabs", () => {
    describe("With a room page open", () => {
      it("does not mark Rooms as the current page", async () => {
        const { app } = await setup({ state: living, hash: "#/rooms/living" });
        expect(find(app, "nav a").hasAttribute("aria-current")).toBe(false);
      });
    });

    describe("With the Rooms tab open", () => {
      it("marks Rooms as the current page", async () => {
        const { app } = await setup({ state: living, hash: "#/rooms" });
        expect(find(app, "nav a").getAttribute("aria-current")).toBe("page");
      });
    });
  });

  describe("tabs", () => {
    const house = stateView({ schedules: [scheduleView({ id: "work", name: "Work" })] });
    const tabs = (app: Element) =>
      findAll(app, "nav a").map((a) => [deepText(a), a.getAttribute("aria-current")]);

    it("shows Seasons and modes to everyone, and marks it", async () => {
      const { app } = await setup({ state: house, hash: "#/seasons" });
      expect(tabs(app).at(-1)).toEqual([en["panel.tabs.seasons"], "page"]);
      const title = find(app, "hm-seasons", "h2[data-page-title]");
      expect(deepText(title)).toBe(en["panel.tabs.seasons"]);
    });
    it("shows Rooms and Schedules, and marks the current one also on a schedule's page", async () => {
      const { app, hash } = await setup({ state: house, hash: "#/schedules" });
      const marked = [
        [en["panel.tabs.rooms"], null],
        [en["panel.tabs.schedules"], "page"],
        [en["panel.tabs.seasons"], null],
      ];
      expect(tabs(app)).toEqual(marked);
      expect(maybe(app, "hm-schedules")).toBeDefined();
      hash.set("#/schedules/work");
      await settled(app);
      expect(tabs(app)).toEqual(marked);
      expect(deepText(find(app, "hm-schedule-page", "h2[data-page-title]"))).toBe("Work");
    });
  });

  describe("an unknown schedule id", () => {
    it("shows the list with a not-found note", async () => {
      const { app } = await setup({ hash: "#/schedules/nope" });
      expect(deepText(find(app, ".not-found"))).toBe(en["panel.schedule_not_found"]);
      expect(maybe(app, "hm-schedules")).toBeDefined();
    });
  });

  describe("With a schedule deleted elsewhere (m10)", () => {
    it("names it by its last known name, never by its id", async () => {
      const { app, elsewhere, arrive } = await mountSchedulePanel();
      elsewhere({ ...WORK, name: "Office" });
      await arrive();
      elsewhere();
      await arrive();
      expect(deepText(find(app, ".not-found"))).toBe(
        "The schedule “Office” is no longer there. Showing all schedules.",
      );
      expect(deepText(app)).not.toContain("work");
    });
  });

  describe("a schedule's address with an unreadable config", () => {
    it("shows the list without a not-found note", async () => {
      const { app } = await setup({
        state: stateView({ configState: "unreadable" }),
        hash: "#/schedules/work",
      });
      expect(maybe(app, "hm-schedules")).toBeDefined();
      expect(maybe(app, ".not-found")).toBeUndefined();
    });
  });

  describe("a new page", () => {
    /** The panel on the Rooms tab, scrolled down; `scrolls`: where it was scrolled to since. */
    const scrolled = async (hash = "", confirm = () => false) => {
      const scrolls: unknown[][] = [];
      vi.spyOn(window, "scrollTo").mockImplementation((...to: unknown[]) => {
        scrolls.push(to);
      });
      const state = { ...living, season: seasonView(), houseMode: houseView() };
      const panel = await setup({ state, hash, confirm });
      const go = async (move: () => void): Promise<void> => {
        move();
        await settled(panel.app);
      };
      return { ...panel, scrolls, go, focused: () => deepActive(document) };
    };
    afterEach(() => {
      vi.restoreAllMocks();
    });
    it("opens at its top", async () => {
      const { go, hash, scrolls } = await scrolled();
      await go(() => {
        hash.set("#/rooms/living");
      });
      expect(scrolls).toEqual([[0, 0]]);
    });
    it("gives the focus to its heading", async () => {
      const { app, focused, go, hash } = await scrolled();
      await go(() => {
        hash.set("#/rooms/living");
      });
      expect(focused()).toBe(find(app, "hm-room-page", "h2"));
    });
    it("is what another tab is too", async () => {
      const { app, focused, go, hash, scrolls } = await scrolled();
      await go(() => {
        hash.set("#/schedules");
      });
      expect(scrolls).toEqual([[0, 0]]);
      expect(focused()).toBe(find(app, "hm-schedules", "h2"));
    });
    it("keeps the old position when the person goes back", async () => {
      const { go, hash, scrolls } = await scrolled();
      await go(() => {
        hash.set("#/rooms/living");
      });
      scrolls.length = 0;
      await go(() => {
        hash.back();
      });
      expect(scrolls).toEqual([]);
    });
    it("is not the first one, which the browser puts where it was", async () => {
      const { focused, scrolls } = await scrolled("#/rooms/living");
      expect(scrolls).toEqual([]);
      expect(focused()).toBeUndefined();
    });
    it("lands on the block that the link leads to", async () => {
      const { app, focused, go, hash, scrolls } = await scrolled();
      const seen = await scrolledBy(() =>
        go(() => {
          hash.set("#/seasons/house");
        }),
      );
      const heading = find(app, "hm-seasons", ".mode h3");
      expect(seen).toEqual([[heading, { block: "start" }]]);
      expect(focused()).toBe(heading);
      expect(scrolls).toEqual([]);
    });
    it("lands on the planned vacation, inside the house mode", async () => {
      const { app, focused, go, hash } = await scrolled();
      const seen = await scrolledBy(() =>
        go(() => {
          hash.set("#/seasons/vacation");
        }),
      );
      const heading = find(app, "hm-seasons", "hm-house-mode", ".vacation-title");
      expect(seen).toEqual([[heading, { block: "start" }]]);
      expect(focused()).toBe(heading);
    });
    describe('With "All rooms" on a room\'s page', () => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const fromList = async (y: number) => {
        const panel = await scrolled();
        vi.spyOn(window, "scrollY", "get").mockReturnValue(y);
        await panel.go(() => {
          panel.hash.set("#/rooms/living");
        });
        panel.scrolls.length = 0;
        const back = find(panel.app, "hm-room-page", "a.back");
        /** As the browser does: the click, then the address of the link. */
        const follow = async (init: MouseEventInit = {}): Promise<void> => {
          back.addEventListener("click", (event) => {
            event.preventDefault();
          });
          await panel.go(() => {
            back.dispatchEvent(
              new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, ...init }),
            );
            if (init.ctrlKey !== true) panel.hash.set("#/rooms");
          });
          await frame();
        };
        return { ...panel, follow };
      };
      it("returns to the place in the list", async () => {
        const { follow, scrolls } = await fromList(640);
        await follow();
        expect(scrolls).toEqual([[0, 640]]);
      });
      it("gives the focus to the list's heading all the same", async () => {
        const { focused, follow } = await fromList(640);
        await follow();
        const title = pageTitle(document);
        expect(title).toBeDefined();
        expect(focused()).toBe(title);
      });
      it("knows the place too after the browser's Back led from the list to the room", async () => {
        const { app, follow, go, hash, scrolls } = await fromList(640);
        await follow();
        // The browser has scrolled to the place on the room's page by the time it tells.
        vi.spyOn(window, "scrollY", "get").mockReturnValue(0);
        await go(() => {
          hash.back();
        });
        scrolls.length = 0;
        const back = find(app, "hm-room-page", "a.back");
        back.addEventListener("click", (event) => {
          event.preventDefault();
        });
        await go(() => {
          back.click();
          hash.set("#/rooms");
        });
        await frame();
        expect(scrolls).toEqual([[0, 640]]);
      });
      it("leaves the Rooms tab opening at its top afterwards", async () => {
        const { follow, go, hash, scrolls } = await fromList(640);
        await follow();
        for (const next of ["#/schedules", "#/rooms"]) {
          scrolls.length = 0;
          await go(() => {
            hash.set(next);
          });
          await frame();
          expect(scrolls).toEqual([[0, 0]]);
        }
      });
      it("leaves the Rooms tab opening at its top", async () => {
        const { go, hash, scrolls } = await fromList(640);
        await go(() => {
          hash.set("#/rooms");
        });
        await frame();
        expect(scrolls).toEqual([[0, 0]]);
      });
      it("keeps no place when it was opened in another tab of the browser", async () => {
        const { follow, go, hash, scrolls } = await fromList(640);
        await follow({ ctrlKey: true });
        await go(() => {
          hash.set("#/rooms");
        });
        await frame();
        expect(scrolls).toEqual([[0, 0]]);
      });
      it("opens the list at its top when that was not open before", async () => {
        const { app, go, hash, scrolls } = await scrolled("#/rooms/living");
        const back = find(app, "hm-room-page", "a.back");
        back.addEventListener("click", (event) => {
          event.preventDefault();
        });
        await go(() => {
          back.click();
          hash.set("#/rooms");
        });
        await frame();
        expect(scrolls).toEqual([[0, 0]]);
      });
    });
    it("does not go to the block again when the person stays on its page", async () => {
      const { app, go, hash, focused } = await scrolled("#/seasons/house");
      find(app, "hm-seasons", "hm-season-force", 'button[data-season="summer"]').click();
      await settled(app);
      const summer = find(app, "hm-seasons", "hm-season-force", 'button[data-season="summer"]');
      summer.focus();
      const seen = await scrolledBy(() =>
        go(() => {
          hash.set("#/rooms");
        }),
      );
      expect(hash.get()).toBe("#/seasons/house");
      expect(seen).toEqual([]);
      expect(focused()).toBe(summer);
    });
    it("asks nothing on the way to a block of the same page", async () => {
      const confirm = vi.fn(() => true);
      const { app, hash } = await setup({
        confirm,
        hash: "#/seasons",
        state: { ...living, season: seasonView(), houseMode: houseView() },
      });
      find(app, "hm-seasons", "hm-house-mode", 'button[data-mode="away"]').click();
      await settled(app);
      hash.set("#/seasons/house");
      await settled(app);
      expect(confirm).not.toHaveBeenCalled();
    });
  });

  describe("open room", () => {
    describe("On a room card", () => {
      it("shows the room page for that room", async () => {
        const { app, hash } = await setup({ state: living });
        find(app, "hm-rooms", "hm-room-card", ".card").click();
        await settled(app);
        expect(hash.get()).toBe("#/rooms/living");
        expect((find(app, "hm-room-page") as HmRoomPage).roomId).toBe("living");
      });
    });
  });

  /** An admin on the page of a room, with a changed limit that is not saved. */
  const drafted = async (yes: boolean, client: Partial<ClientMocks> = {}, clock = Date.now) => {
    const confirm = vi.fn(() => yes);
    const panel = await setup({
      me: { role: "admin" },
      state: living,
      hash: "#/rooms/living",
      confirm,
      clock,
      client: {
        config: vi.fn(() => Promise.resolve(ok(configView({ config: { rooms: { living: {} } } })))),
        ...client,
      },
    });
    const max = find(panel.app, "hm-room-page", "hm-room-setup", "input.max") as HTMLInputElement;
    max.value = "24";
    max.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await settled(panel.app);
    return { ...panel, confirm };
  };
  const typed = (app: HTMLElement): string =>
    (find(app, "hm-room-page", "hm-room-setup", "input.max") as HTMLInputElement).value;

  describe("a lost connection", () => {
    const padding = () => document.documentElement.style.getPropertyValue("scroll-padding-top");
    describe("On a page scrolled down", () => {
      it("keeps the notice in view", async () => {
        const { app, status } = await setup({ state: living });
        await status("lost");
        const { position, top } = getComputedStyle(find(app, ".connection-region"));
        expect({ position, top }).toEqual({ position: "sticky", top: "0px" });
      });
      it("keeps a control reached with Tab from under it, until it goes", async () => {
        const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(56);
        const { app, status, push } = await setup({ state: living });
        expect(padding()).toBe("");
        await status("lost");
        expect(padding()).toBe("64px");
        await status("live");
        await push({ ...living });
        expect(padding()).toBe("");
        await status("lost");
        app.remove();
        expect(padding()).toBe("");
        height.mockRestore();
      });
    });
    describe("In the region of the page that is read out", () => {
      it("is put into it, and taken out, while the region stays", async () => {
        const { app, status, push } = await setup({ state: living });
        const region = find(app, ".connection-region");
        expect(region.getAttribute("role")).toBe("status");
        expect(deepText(region)).toBe("");
        // An empty one takes no gap between its neighbours.
        expect(getComputedStyle(region).position).toBe("absolute");
        await status("lost");
        expect(find(app, ".connection-region")).toBe(region);
        expect(deepText(region)).toBe(en["panel.connection.lost"]);
        await status("live");
        await push({ ...living });
        expect(find(app, ".connection-region")).toBe(region);
        expect(deepText(region)).toBe("");
      });
    });
    describe("With a new socket open and no state yet", () => {
      it("still says that the values may be old", async () => {
        const { app, status, push } = await setup({ state: living });
        await status("lost");
        await status("live");
        expect(maybe(app, ".connection")).toBeDefined();
        await push({ ...living });
        expect(maybe(app, ".connection")).toBeUndefined();
      });
    });
  });

  describe("an open draft, while Home Assistant restarts and answers slowly", () => {
    const linked = (ha: boolean) => ({ ...living, links: { z2m: true, ha } });
    /** The panel after the restart: the link went and came back, and the role stays unchecked. */
    const restarted = async (client: Partial<ClientMocks> = {}) => {
      let nowMs = Date.UTC(2026, 11, 17, 12);
      const me = vi
        .fn<ApiClient["me"]>()
        .mockResolvedValueOnce(ok({ role: "admin" }))
        .mockResolvedValue(ok({ role: "family", roleUnchecked: true }));
      const panel = await drafted(true, { me, ...client }, () => nowMs);
      const { push } = panel;
      await push(linked(false));
      await push(linked(true));
      /** The next state, and a question for the role with it. */
      const later = async (): Promise<void> => {
        const before = me.mock.calls.length;
        nowMs += 30_000;
        await push(linked(true));
        expect(me).toHaveBeenCalledTimes(before + 1);
      };
      await later();
      return { ...panel, later };
    };
    const save = (app: HTMLElement) =>
      maybe(app, "hm-room-page", "hm-room-setup", ".bar .save") as HTMLButtonElement | undefined;

    it("keeps the page and the draft", async () => {
      const { app, hash } = await restarted();
      expect(hash.get()).toBe("#/rooms/living");
      expect(typed(app)).toBe("24");
      expect(save(app)?.disabled).toBe(false);
    });
    it("keeps the draft also when a save is refused meanwhile", async () => {
      const apply = vi
        .fn<ApiClient["apply"]>()
        .mockResolvedValueOnce(fail("admin_only", { code: "role_unchecked" }))
        .mockResolvedValue(ok(planView({ revision: 4 })));
      const { app, later } = await restarted({ apply });
      save(app)?.click();
      await settled(app);
      const shown = deepText(find(app, "hm-room-page", "hm-room-setup"));
      expect(shown).toContain(en["error.admin_only.role_unchecked"]);
      expect(shown).toContain(en["panel.setup.role_unchecked"]);
      expect(shown).not.toContain(en["error.admin_only"]);
      await later();
      expect(typed(app)).toBe("24");
      save(app)?.click();
      await settled(app);
      expect(apply).toHaveBeenCalledTimes(2);
      expect(apply.mock.lastCall?.[0].config).toMatchObject({ rooms: { living: {} } });
      expect(JSON.stringify(apply.mock.lastCall?.[0].config)).toContain("24");
    });
    it("takes the refusal away once the role is checked, and keeps the draft", async () => {
      const apply = vi.fn(() => Promise.resolve(fail("admin_only", { code: "role_unchecked" })));
      const { app, client, later } = await restarted({ apply });
      save(app)?.click();
      await settled(app);
      client.me.mockResolvedValue(ok({ role: "admin" }));
      await later();
      const setup = deepText(find(app, "hm-room-page", "hm-room-setup"));
      expect(setup).not.toContain(en["error.admin_only.role_unchecked"]);
      expect(setup).not.toContain(en["panel.setup.role_unchecked"]);
      expect(typed(app)).toBe("24");
    });
    it("keeps the draft while the connection is lost and comes back", async () => {
      const { app, status, push } = await restarted();
      await status("lost");
      expect(typed(app)).toBe("24");
      await status("live");
      await push(linked(true));
      expect(typed(app)).toBe("24");
      expect(save(app)?.disabled).toBe(false);
    });
  });

  describe("an action other than a save, without an answer", () => {
    const none = () => Promise.resolve(fail("network"));
    const spare = {
      ...living,
      unassigned: [unassignedView({ valveId: "z2m:0x01", name: "Spare valve" })],
    };
    const noAnswer = (over: PanelOptions = {}) =>
      setup({
        me: { role: "admin" },
        state: spare,
        client: {
          stopWriting: vi.fn(none),
          override: vi.fn(none),
          addRoom: vi.fn(none),
          addValve: vi.fn(none),
          season: vi.fn(none),
          houseMode: vi.fn(none),
          clearVacation: vi.fn(none),
          ignoreEvent: vi.fn(none),
          houseChildLock: vi.fn(none),
          roomChoice: vi.fn(none),
        },
        ...over,
      });
    const send = async <K extends keyof PanelEvents>(
      app: HTMLElement,
      name: K,
      detail: PanelEvents[K],
    ): Promise<void> => {
      emit(app, name, detail);
      await settled(app);
    };
    const request = { valveId: "z2m:0x01", name: "Study" };

    it.each<
      readonly [string, string, (app: HTMLElement) => Promise<void>, readonly [string, ...string[]]]
    >([
      ["Stop writing", "", (app) => send(app, "hm-stop-writing", {}), [".toast p"]],
      [
        "Quick change",
        "",
        async (app) => {
          await send(app, "hm-quick-change", { roomId: "living" });
          await send(app, "hm-override-room", { roomId: "living", request: { target: 21 } });
        },
        ["hm-quick-change", ".error"],
      ],
      [
        "Add room",
        "",
        async (app) => {
          await send(app, "hm-open-add-room", {});
          await send(app, "hm-add-room", { request });
        },
        ["hm-add-room", ".error"],
      ],
      [
        "Add valve",
        "",
        async (app) => {
          await send(app, "hm-open-add-valve", { roomId: "living" });
          await send(app, "hm-add-valve", { roomId: "living", valveId: "z2m:0x01" });
        },
        ["hm-add-valve", ".error"],
      ],
      [
        "Season",
        "#/seasons",
        (app) => send(app, "hm-set-season", { season: "summer" }),
        ["hm-seasons", "hm-season-force", ".refused"],
      ],
      [
        "House mode",
        "#/seasons",
        (app) => send(app, "hm-set-house-mode", { mode: "away" }),
        ["hm-seasons", "hm-house-mode", ".mode-error"],
      ],
      [
        "Vacation",
        "#/seasons",
        (app) => send(app, "hm-clear-vacation", {}),
        ["hm-seasons", "hm-house-mode", ".vacation-error"],
      ],
      [
        "Room choice",
        "#/rooms/living",
        (app) =>
          send(app, "hm-room-choice", {
            roomId: "living",
            choice: { kind: "child_lock", policy: "always" },
          }),
        ["hm-room-page", "hm-room-choices", ".choice-error"],
      ],
    ])("says that it may still arrive (%s)", async (_, hash, act, at) => {
      const { app } = await noAnswer({ hash });
      await act(app);
      expect(deepText(find(app, ...at))).toBe(NO_ANSWER);
      find(app, "hm-header", 'button[data-language="ru"]').click();
      await settled(app);
      expect(deepText(find(app, ...at))).toContain(DICTIONARIES.ru["error.may_arrive"]);
    });

    describe("Once a state shows that it arrived", () => {
      const overridden = (target: number): StateView => ({
        ...living,
        rooms: living.rooms.map((room) => ({
          ...room,
          thermostat: { kind: "override", target, rule: "next_change", since: 1 },
        })),
      });
      /** The sheet's own target of a room that has none, 20 °C, until the next change. */
      const quickChange = async (app: HTMLElement) => {
        await send(app, "hm-quick-change", { roomId: "living" });
        find(app, "hm-quick-change", "button.save").click();
        await settled(app);
      };
      const lock = { roomId: "living", choice: { kind: "child_lock", policy: "always" } } as const;
      const arrivals: readonly (readonly [
        string,
        string,
        (app: HTMLElement) => Promise<void>,
        readonly [string, ...string[]],
        StateView,
        string,
      ])[] = [
        [
          "House mode",
          "#/seasons",
          (app) => send(app, "hm-set-house-mode", { mode: "away", until: "cleared" }),
          ["hm-seasons", "hm-house-mode", ".mode-error"],
          {
            ...living,
            houseMode: houseView({ mode: "away", forced: true, forcedRule: "cleared" }),
          },
          "Away",
        ],
        [
          "Season",
          "#/seasons",
          (app) => send(app, "hm-set-season", { season: "summer" }),
          ["hm-seasons", "hm-season-force", ".refused"],
          { ...living, season: seasonView({ season: "summer", forced: true }) },
          "Summer",
        ],
        [
          "Room's child lock",
          "#/rooms/living",
          (app) => send(app, "hm-room-choice", lock),
          ["hm-room-page", "hm-room-choices", ".choice-error"],
          {
            ...living,
            rooms: living.rooms.map((room) => ({
              ...room,
              childLock: "always",
              childLockSetting: "always",
            })),
          },
          "Child lock",
        ],
        [
          "House's child lock",
          "#/rooms/living",
          (app) => send(app, "hm-house-child-lock", { policy: "always" }),
          ["hm-room-page", "hm-room-choices", ".choice-error"],
          { ...living, childLock: "always" },
          "Child lock",
        ],
      ];
      it.each(arrivals)(
        "takes the error away and says that it is saved (%s)",
        async (_, hash, act, at, state, what) => {
          const { app, push } = await noAnswer({ hash });
          await act(app);
          await push({ ...living });
          expect(deepText(find(app, ...at))).toBe(NO_ANSWER);
          await push(state);
          expect(maybe(app, ...at)).toBeUndefined();
          expect(deepText(find(app, ".saved-region"))).toContain(what);
        },
      );
      it("closes the quick change that waited for it", async () => {
        const { app, push } = await noAnswer();
        await quickChange(app);
        await push(overridden(21));
        expect(deepText(find(app, "hm-quick-change", ".error"))).toBe(NO_ANSWER);
        await push(overridden(20));
        expect(maybe(app, "hm-quick-change", "dialog")).toBeUndefined();
        expect(deepText(find(app, ".saved-region"))).toContain("20");
      });
      it("keeps a quick change in which something else was picked since, without the error", async () => {
        const { app, push } = await noAnswer();
        await quickChange(app);
        find(app, "hm-quick-change", "button.lower").click();
        await settled(app);
        await push(overridden(20));
        expect(maybe(app, "hm-quick-change", "dialog")).toBeDefined();
        expect(maybe(app, "hm-quick-change", ".error")).toBeUndefined();
      });
      it("does so at once when that state came before the call was given up", async () => {
        const gaveUp = Promise.withResolvers<Result<never>>();
        const { app, push } = await noAnswer({ client: { override: vi.fn(() => gaveUp.promise) } });
        await quickChange(app);
        await push(overridden(20));
        gaveUp.resolve(fail("network"));
        await settled(app);
        expect(maybe(app, "hm-quick-change", "dialog")).toBeUndefined();
      });
      it("leaves it to the next call once that is on its way", async () => {
        const { app, client, push } = await noAnswer();
        await quickChange(app);
        client.override.mockReturnValue(new Promise(() => undefined));
        find(app, "hm-quick-change", "button.raise").click();
        find(app, "hm-quick-change", "button.save").click();
        await settled(app);
        await push(overridden(20));
        expect(maybe(app, "hm-quick-change", "dialog")).toBeDefined();
        expect(deepText(find(app, ".saved-region"))).toBe("");
      });
      it("keeps a refusal, whatever the state shows", async () => {
        const { app, push } = await noAnswer({
          client: { override: vi.fn(() => Promise.resolve(fail("store_locked"))) },
        });
        await quickChange(app);
        await push(overridden(20));
        expect(maybe(app, "hm-quick-change", ".error")).toBeDefined();
      });
      it("says nothing of a call whose error was dismissed", async () => {
        const { app, push } = await noAnswer();
        await quickChange(app);
        await send(app, "hm-dismiss-error", { key: "quick_change" });
        await push(overridden(20));
        expect(deepText(find(app, ".saved-region"))).toBe("");
      });
    });

    describe("With Add room or Add valve open", () => {
      const LATE = [fail("network"), fail("ha_write_failed", { code: "timeout" })] as const;
      const valves = [valveView({ valveId: "z2m:0x01", name: "Spare valve" })];
      /** The state once the valve is in the room `roomId`, a new one unless it is the living room. */
      const moved = (roomId: string, name: string) => ({
        ...living,
        rooms: [
          ...living.rooms.filter((room) => room.roomId !== roomId),
          roomView({ roomId, name, valveIds: ["z2m:0x01"] }),
        ],
        valves,
      });
      const isOpen = (app: HTMLElement) =>
        ["hm-add-room", "hm-add-valve"].some((tag) => maybe(app, tag, "dialog") !== undefined);
      const notice = (app: HTMLElement) => deepText(find(app, ".saved-region"));
      const addRoom = async (answer: Result<never> = LATE[0], asked: AddRoomRequest = request) => {
        const call = vi.fn<ApiClient["addRoom"]>(() => Promise.resolve(answer));
        const panel = await noAnswer({ client: { addRoom: call } });
        await send(panel.app, "hm-open-add-room", {});
        await send(panel.app, "hm-add-room", { request: asked });
        expect(isOpen(panel.app)).toBe(true);
        return { ...panel, call };
      };

      it.each(LATE)("closes Add room once the state has the valve there (%o)", async (answer) => {
        const { app, push } = await addRoom(answer);
        await push({ ...spare });
        expect(isOpen(app)).toBe(true);
        await push(moved("study", "Study"));
        expect(isOpen(app)).toBe(false);
        expect(notice(app)).toContain("Saved");
        expect(notice(app)).toContain("Spare valve moved to Study");
        expect(deepText(find(app, "hm-rooms"))).toContain("Study");
      });
      it("does so for an area that was picked, and for one the answer names", async () => {
        const picked = await addRoom(LATE[0], { valveId: "z2m:0x01", areaId: "study" });
        await picked.push(moved("study", "The study"));
        expect(isOpen(picked.app)).toBe(false);
        expect(notice(picked.app)).toContain("Spare valve moved to The study");
        const named = await addRoom(fail("ha_write_failed", { code: "timeout", areaId: "study" }));
        await named.push(moved("study", "Renamed since"));
        expect(isOpen(named.app)).toBe(false);
      });
      it.each(LATE)("closes Add valve once the state has the valve there (%o)", async (answer) => {
        const { app, push } = await noAnswer({
          client: { addValve: vi.fn(() => Promise.resolve(answer)) },
        });
        await send(app, "hm-open-add-valve", { roomId: "living" });
        await send(app, "hm-add-valve", { roomId: "living", valveId: "z2m:0x01" });
        await push(moved("living", "Living"));
        expect(isOpen(app)).toBe(false);
        expect(notice(app)).toContain("Spare valve moved to Living");
      });
      it("closes it at once when the state had it before the call was given up", async () => {
        const gaveUp = Promise.withResolvers<Result<never>>();
        const { app, push } = await noAnswer({
          client: { addRoom: vi.fn(() => gaveUp.promise) },
        });
        await send(app, "hm-open-add-room", {});
        await send(app, "hm-add-room", { request });
        await push(moved("study", "Study"));
        expect(isOpen(app)).toBe(true);
        gaveUp.resolve(LATE[0]);
        await settled(app);
        expect(isOpen(app)).toBe(false);
        expect(notice(app)).toContain("Spare valve moved to Study");
      });

      describe("With something else picked or typed since the call", () => {
        const other = unassignedView({ valveId: "z2m:0x02", name: "Other valve" });
        const both = { ...spare, unassigned: [...spare.unassigned, other] };
        const late = (state: ReturnType<typeof moved>) => ({ ...state, unassigned: [other] });
        const pick = async (app: HTMLElement, tag: string, valveId: string) => {
          find(app, tag, `input.valve[value="${valveId}"]`).click();
          await settled(app);
        };
        const type = async (app: HTMLElement, name: string) => {
          const field = find(app, "hm-add-room", "input.name") as HTMLInputElement;
          field.value = name;
          field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          await settled(app);
        };
        const pressAdd = async (app: HTMLElement, tag: string) => {
          find(app, tag, "button.add").click();
          await settled(app);
        };
        /** Add room for the spare valve in "Study", which nobody answered. */
        const asked = async (answer: Result<never> = LATE[0]) => {
          const panel = await noAnswer({
            state: both,
            client: { addRoom: vi.fn(() => Promise.resolve(answer)) },
          });
          await send(panel.app, "hm-open-add-room", {});
          await type(panel.app, "Study");
          await pick(panel.app, "hm-add-room", "z2m:0x01");
          await pressAdd(panel.app, "hm-add-room");
          expect(maybe(panel.app, "hm-add-room", ".error")).toBeDefined();
          return panel;
        };

        it("says that Add room is saved, and keeps the dialog with what was typed", async () => {
          const { app, push } = await asked();
          await type(app, "Attic");
          await pick(app, "hm-add-room", "z2m:0x02");
          await push(late(moved("study", "Study")));
          expect(isOpen(app)).toBe(true);
          expect(notice(app)).toContain("Spare valve moved to Study");
          expect(maybe(app, "hm-add-room", ".error")).toBeUndefined();
          const typed = find(app, "hm-add-room", "input.name") as HTMLInputElement;
          const picked = find(app, "hm-add-room", "input.valve:checked") as HTMLInputElement;
          expect([typed.value, picked.value]).toEqual(["Attic", "z2m:0x02"]);
        });
        it("closes Add room when it holds again what was sent", async () => {
          const { app, push } = await asked();
          await type(app, "Attic");
          await type(app, "Study");
          await push(late(moved("study", "Study")));
          expect(isOpen(app)).toBe(false);
        });
        it("closes Add room when only the call picked the area it had made", async () => {
          const { app, push } = await asked(
            fail("ha_write_failed", { code: "timeout", areaId: "study" }),
          );
          await push(late(moved("study", "Study")));
          expect(isOpen(app)).toBe(false);
        });
        it("does the same for Add valve", async () => {
          const { app, push } = await noAnswer({
            state: both,
            client: { addValve: vi.fn(() => Promise.resolve(LATE[0])) },
          });
          await send(app, "hm-open-add-valve", { roomId: "living" });
          await pick(app, "hm-add-valve", "z2m:0x01");
          await pressAdd(app, "hm-add-valve");
          await pick(app, "hm-add-valve", "z2m:0x02");
          await push(late(moved("living", "Living")));
          expect(isOpen(app)).toBe(true);
          expect(notice(app)).toContain("Spare valve moved to Living");
          expect(maybe(app, "hm-add-valve", ".error")).toBeUndefined();
          const picked = find(app, "hm-add-valve", "input.valve:checked") as HTMLInputElement;
          expect(picked.value).toBe("z2m:0x02");
        });
        describe("With the answer that it was done", () => {
          it("says that Add room is saved, and keeps the dialog with what was typed", async () => {
            const done = Promise.withResolvers<Result<void>>();
            const { app } = await noAnswer({
              state: both,
              client: { addRoom: vi.fn(() => done.promise) },
            });
            await send(app, "hm-open-add-room", {});
            await type(app, "Study");
            await pick(app, "hm-add-room", "z2m:0x01");
            await pressAdd(app, "hm-add-room");
            await type(app, "Attic");
            done.resolve(ok(undefined));
            await settled(app);
            expect(notice(app)).toContain("Spare valve moved to Study");
            expect(isOpen(app)).toBe(true);
            const typed = find(app, "hm-add-room", "input.name") as HTMLInputElement;
            expect(typed.value).toBe("Attic");
          });
          it("says in the dialog what was made, and offers that valve no more", async () => {
            const done = Promise.withResolvers<Result<void>>();
            const { app, push, client } = await noAnswer({
              state: both,
              client: { addRoom: vi.fn(() => done.promise) },
            });
            await send(app, "hm-open-add-room", {});
            await type(app, "Study");
            await pick(app, "hm-add-room", "z2m:0x01");
            await pressAdd(app, "hm-add-room");
            await type(app, "Attic");
            done.resolve(ok(undefined));
            await settled(app);
            const said = () => deepText(find(app, "hm-add-room", ".done"));
            const offered = () =>
              findAll(app, "hm-add-room", "input.valve").map(
                (radio) => (radio as HTMLInputElement).value,
              );
            const add = () => find(app, "hm-add-room", "button.add") as HTMLButtonElement;
            expect(said()).toContain("Spare valve moved to Study");
            expect(offered()).toEqual(["z2m:0x02"]);
            expect(add().disabled).toBe(true);
            // Still from before the move.
            await push({ ...both });
            expect(offered()).toEqual(["z2m:0x02"]);
            await pick(app, "hm-add-room", "z2m:0x02");
            client.addRoom.mockReturnValue(new Promise(() => undefined));
            await pressAdd(app, "hm-add-room");
            expect(said()).toBe("");
            expect(offered()).toEqual(["z2m:0x02"]);
          });
          it("says nothing of it when the dialog opens again", async () => {
            const { app } = await noAnswer({
              state: both,
              client: { addRoom: vi.fn(() => Promise.resolve(ok(undefined))) },
            });
            await send(app, "hm-open-add-room", {});
            await type(app, "Study");
            await send(app, "hm-add-room", { request });
            expect(deepText(find(app, "hm-add-room", ".done"))).not.toBe("");
            await send(app, "hm-close-dialog", {});
            await send(app, "hm-open-add-room", {});
            expect(deepText(find(app, "hm-add-room", ".done"))).toBe("");
          });
          it("does the same for Add valve", async () => {
            const done = Promise.withResolvers<Result<void>>();
            const { app } = await noAnswer({
              state: both,
              client: { addValve: vi.fn(() => done.promise) },
            });
            await send(app, "hm-open-add-valve", { roomId: "living" });
            await pick(app, "hm-add-valve", "z2m:0x01");
            await pressAdd(app, "hm-add-valve");
            await pick(app, "hm-add-valve", "z2m:0x02");
            done.resolve(ok(undefined));
            await settled(app);
            expect(notice(app)).toContain("Spare valve moved to Living");
            expect(isOpen(app)).toBe(true);
            const picked = find(app, "hm-add-valve", "input.valve:checked") as HTMLInputElement;
            expect(picked.value).toBe("z2m:0x02");
            expect(deepText(find(app, "hm-add-valve", ".done"))).toContain(
              "Spare valve moved to Living",
            );
            expect(findAll(app, "hm-add-valve", "input.valve")).toHaveLength(1);
          });
        });
      });
      it.each([
        ["the valve in another room", moved("attic", "Attic")],
        [
          "another valve in that room",
          {
            ...spare,
            rooms: [...living.rooms, roomView({ roomId: "study", name: "Study", valveIds: ["b"] })],
          },
        ],
        ["the valve gone", living],
      ])("stays open with %s", async (_, state) => {
        const { app, push } = await addRoom();
        await push(state);
        expect(isOpen(app)).toBe(true);
        expect(notice(app)).toBe("");
      });
      it("stays open after a refusal, whatever the state shows", async () => {
        const { app, push } = await addRoom(fail("admin_only"));
        await push(moved("study", "Study"));
        expect(isOpen(app)).toBe(true);
      });
      it("forgets it once another call has started", async () => {
        const { app, push, call } = await addRoom();
        call.mockResolvedValue(fail("admin_only"));
        await send(app, "hm-add-room", { request });
        await push(moved("study", "Study"));
        expect(isOpen(app)).toBe(true);
        expect(notice(app)).toBe("");
      });
      it("forgets it once the dialog is closed", async () => {
        const { app, push } = await addRoom();
        await send(app, "hm-close-dialog", {});
        await send(app, "hm-open-add-room", {});
        await push(moved("study", "Study"));
        expect(isOpen(app)).toBe(true);
        expect(notice(app)).toBe("");
      });
    });
  });

  describe("route change with a draft", () => {
    describe("Confirmed", () => {
      it("opens the new route", async () => {
        const { app, hash, confirm } = await drafted(true);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.leave_question"]);
        expect(maybe(app, "hm-room-page")).toBeUndefined();
        expect(hash.get()).toBe("#/rooms");
      });
      it("does not say that they are lost while a save that is not there may arrive", async () => {
        const { app, hash, confirm } = await drafted(true, {
          apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(fail("network"))),
        });
        find(app, "hm-room-page", "hm-room-setup", ".bar .save").click();
        await settled(app);
        const outcome = find(app, "hm-room-page", "hm-room-setup", ".outcome");
        expect(deepText(outcome)).toBe(en["panel.setup.not_saved"]);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.leave_unanswered"]);
      });
    });

    describe("Declined", () => {
      it("keeps the room page, the draft and the old address", async () => {
        const { app, hash, confirm } = await drafted(false);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledOnce();
        expect(hash.get()).toBe("#/rooms/living");
        expect(typed(app)).toBe("24");
      });
    });

    describe("The room goes from the state", () => {
      it("shows the rooms and says that the changes were dropped", async () => {
        const { app, push } = await drafted(true);
        await push(stateView({ rooms: [roomView({ roomId: "hall", name: "Hall" })] }));
        expect(maybe(app, "hm-rooms")).toBeDefined();
        const note = deepText(find(app, ".not-found"));
        expect(note).toContain(en["panel.room_not_found"].replace("{id}", "living"));
        expect(note).toContain(en["panel.changes_dropped"]);
      });
    });

    const unload = (): Event => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event;
    };
    describe("page unload with a draft", () => {
      it("asks the browser to warn", async () => {
        await drafted(true);
        expect(unload().defaultPrevented).toBe(true);
      });
    });
    describe("page unload without a draft", () => {
      it("does not", async () => {
        await setup({ state: living, hash: "#/rooms/living" });
        expect(unload().defaultPrevented).toBe(false);
      });
      it("nor once the panel is out of the page", async () => {
        const { app } = await drafted(true);
        const stopped = vi.spyOn(window, "removeEventListener");
        app.remove();
        expect(stopped.mock.calls.map(([type]) => type)).toContain("beforeunload");
        stopped.mockRestore();
      });
    });
  });

  describe("a schedule's page with a draft", () => {
    const drafted = async (house: ScheduleHouse = {}) => {
      const panel = await mountSchedulePanel(house);
      await panel.click('.week-for button[data-week="winter"]');
      await panel.choose("select.season", "off");
      return panel;
    };
    const dropped = en["panel.changes_dropped"];
    const notFound = en["panel.schedule_gone"].replace("{name}", "Work");
    const choice = (page: HTMLElement) => (find(page, "select.season") as HTMLSelectElement).value;

    describe("leaving the page with a draft", () => {
      it("asks first, and stays when the answer is no", async () => {
        const confirm = vi.fn(() => false);
        const { app, hash, page } = await drafted({ confirm });
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.schedule.leave_question"]);
        expect(hash.get()).toBe("#/schedules/work");
        expect(choice(page())).toBe("off");
      });
      it("does not say that the changes are lost while their save has no answer", async () => {
        const confirm = vi.fn(() => true);
        const { app, client, hash, click, loseAnswer } = await drafted({ confirm });
        loseAnswer(true);
        client.config.mockResolvedValueOnce(fail("network"));
        await click(".bar .save");
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.leave_unanswered"]);
      });
      it("nor after a read without that save, which may still arrive", async () => {
        const confirm = vi.fn(() => true);
        const { app, page, hash, click, loseAnswer } = await drafted({ confirm });
        loseAnswer(false);
        await click(".bar .save");
        expect(deepText(find(page(), ".outcome"))).toBe(en["panel.setup.not_saved"]);
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.leave_unanswered"]);
      });
      it("says that they are lost once that save can no longer arrive", async () => {
        const confirm = vi.fn(() => true);
        const { app, hash, click, loseAnswer, elsewhere, arrive } = await drafted({ confirm });
        loseAnswer(false);
        await click(".bar .save");
        elsewhere({ ...WORK, child_lock: "always" });
        await arrive();
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.schedule.leave_question"]);
      });
    });

    describe("With a schedule that has a draft gone", () => {
      it("draws the messages at the bottom again", async () => {
        const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(140);
        const { app, elsewhere, arrive } = await drafted();
        height.mockRestore();
        const messages = () => find(app, ".messages");
        expect(messages().classList.contains("above-bar")).toBe(true);
        elsewhere();
        await arrive();
        expect(messages().classList.contains("above-bar")).toBe(false);
        expect(messages().style.getPropertyValue("--bar-height")).toBe("0px");
      });
    });

    describe("the schedule goes while a save is in flight", () => {
      it("says that it is not known whether the save went through", async () => {
        const { app, client, click, elsewhere, arrive } = await drafted();
        client.apply.mockReturnValueOnce(new Promise(() => undefined));
        await click(".bar .save");
        elsewhere();
        await arrive();
        expect(deepText(find(app, ".not-found"))).toBe(
          `${notFound} It is not known whether your last save went through. What was not saved is lost.`,
        );
      });
    });

    describe("leaving after a save that no answer comes to any more", () => {
      it("says that the save may still go through, and does not speak of waiting", async () => {
        const confirm = vi.fn(() => false);
        const { app, hash, click, loseAnswer } = await drafted({ confirm });
        loseAnswer(false);
        await click(".bar .save");
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(
          "Leave now? An earlier save may still go through. What is not saved will be lost.",
        );
      });
    });

    describe("the schedule goes after a save without an answer", () => {
      const unknown = en["panel.changes_unknown"];
      const lost = async (applied: boolean) => {
        const panel = await drafted();
        panel.loseAnswer(applied);
        panel.client.config.mockResolvedValueOnce(fail("network"));
        await panel.click(".bar .save");
        panel.elsewhere();
        return panel;
      };
      it("says beside the list that nobody knows whether that save went through", async () => {
        const { app, arrive } = await lost(true);
        await arrive();
        expect(deepText(find(app, ".not-found"))).toBe(`${notFound} ${unknown}`);
      });
      it("says so on the page when the next Save finds it gone, and then beside the list", async () => {
        const { app, page, click, arrive } = await lost(true);
        await click(".bar .save");
        expect(deepText(find(page(), ".gone"))).toBe(`${en["panel.schedule.gone"]} ${unknown}`);
        await arrive();
        expect(deepText(find(app, ".not-found"))).toBe(`${notFound} ${unknown}`);
      });
      it("says that they were not saved when that save cannot have been applied", async () => {
        const { page, click } = await lost(false);
        await click(".bar .save");
        expect(deepText(find(page(), ".gone"))).toBe(`${en["panel.schedule.gone"]} ${dropped}`);
      });
    });

    describe("the schedule goes while its save is on the way", () => {
      const gone = async (answer: "applied" | "network" | "store_locked", lostBefore = false) => {
        const panel = await drafted();
        if (lostBefore) {
          panel.loseAnswer(false);
          panel.client.config.mockResolvedValueOnce(fail("network"));
          await panel.click(".bar .save");
        }
        const apply = panel.client.apply.getMockImplementation();
        if (apply === undefined) throw new Error("the server applies configs");
        let give: () => void = () => undefined;
        panel.client.apply.mockImplementationOnce(async (request) => {
          const result = answer === "applied" ? await apply(request) : fail(answer);
          await new Promise<void>((resolve) => {
            give = resolve;
          });
          return result;
        });
        await panel.click(".bar .save");
        panel.elsewhere();
        await panel.arrive();
        const note = () => deepText(find(panel.app, ".not-found"));
        expect(note()).toBe(`${notFound} ${en["panel.changes_unknown"]}`);
        give();
        await settled(panel.app);
        return { ...panel, note };
      };
      it("no longer calls it unknown once the save is answered", async () => {
        const { app, note } = await gone("applied");
        expect(note()).toBe(notFound);
        expect(deepText(find(app, ".saved-region"))).not.toBe("");
      });
      it("says that the changes were not saved once it is refused", async () => {
        const { note } = await gone("store_locked");
        expect(note()).toBe(`${notFound} ${dropped}`);
      });
      it("still calls it unknown when an earlier save got no answer", async () => {
        const { note } = await gone("store_locked", true);
        expect(note()).toBe(`${notFound} ${en["panel.changes_unknown"]}`);
      });
      it("still does when no answer came", async () => {
        const { note } = await gone("network");
        expect(note()).toBe(`${notFound} ${en["panel.changes_unknown"]}`);
      });
    });

    describe("the schedule goes while it has a draft (Review Focus 3)", () => {
      it("shows the list and says that the changes were dropped", async () => {
        const confirm = vi.fn(() => false);
        const { app, hash, elsewhere, arrive } = await drafted({ confirm });
        elsewhere();
        await arrive();
        expect(maybe(app, "hm-schedules")).toBeDefined();
        const note = deepText(find(app, ".not-found"));
        expect(note).toContain(notFound);
        expect(note).toContain(dropped);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).not.toHaveBeenCalled();
        hash.set("#/schedules/work");
        await settled(app);
        expect(deepText(find(app, ".not-found"))).toBe(notFound);
      });

      describe("With Save finding it gone before the state message arrives", () => {
        it("says so on the page at once, and beside the list after the state arrives", async () => {
          const { app, page, click, elsewhere, arrive, saved } = await drafted();
          elsewhere();
          await click(".bar .save");
          expect(deepText(find(page(), ".gone"))).toContain(en["panel.schedule.gone"]);
          expect(deepText(find(page(), ".gone"))).toContain(dropped);
          expect(maybe(page(), ".bar")).toBeUndefined();
          expect(saved()).toBeUndefined();
          await arrive();
          expect(maybe(app, "hm-schedules")).toBeDefined();
          expect(deepText(find(app, ".not-found"))).toContain(dropped);
        });
      });

      describe("With the schedule back, and gone again without a draft", () => {
        it("does not say it again", async () => {
          const { app, elsewhere, arrive } = await drafted();
          elsewhere();
          await arrive();
          elsewhere(WORK);
          await arrive();
          expect(maybe(app, "hm-schedule-page")).toBeDefined();
          elsewhere();
          await arrive();
          expect(deepText(find(app, ".not-found"))).toBe(notFound);
        });
      });

      describe("With the schedule restored before any state without it arrives", () => {
        it("no longer says it, on the page or after a later deletion without a draft", async () => {
          const { app, page, click, elsewhere, arrive } = await drafted();
          elsewhere();
          await click(".bar .save");
          expect(maybe(page(), ".gone")).toBeDefined();
          elsewhere(WORK);
          await arrive();
          expect(maybe(page(), ".gone")).toBeUndefined();
          elsewhere();
          await arrive();
          expect(deepText(find(app, ".not-found"))).toBe(notFound);
        });
      });

      describe("With only an invalid text on screen", () => {
        it("says that the changes were dropped", async () => {
          const { app, page, elsewhere, arrive } = await mountSchedulePanel();
          emit(page(), "hm-invalid-text", { reason: "not a time" });
          await settled(app);
          elsewhere();
          await arrive();
          expect(deepText(find(app, ".not-found"))).toContain(dropped);
        });
      });

      describe("With a config that cannot be read", () => {
        it("says only that the changes were dropped", async () => {
          const { app, arrive } = await drafted();
          await arrive({ configState: "unreadable", schedules: [] });
          expect(deepText(find(app, ".not-found"))).toBe(dropped);
        });
      });
    });

    describe("the schedule goes without a draft", () => {
      it("says nothing of changes", async () => {
        const { app, elsewhere, arrive } = await mountSchedulePanel();
        elsewhere();
        await arrive();
        expect(deepText(find(app, ".not-found"))).toBe(notFound);
      });
    });
  });

  describe("after a room setup save", () => {
    it("shows the saved notice", async () => {
      const { app } = await setup({ state: living });
      emit(app, "hm-save-config", {
        key: roomSetupKey("living"),
        base: { revision: 3, config: {} },
        edit: { paths: [["rooms"]], change: (config) => ({ ...config, rooms: {} }) },
        done: vi.fn(),
      });
      await settled(app);
      expect(deepText(find(app, ".saved-region"))).toContain(`Living: ${en["panel.setup.title"]}`);
    });
  });

  describe("House settings", () => {
    describe("As an admin, from the menu", () => {
      it("opens the page", async () => {
        const { app, hash, client } = await setup({ me: { role: "admin" }, state: living });
        find(app, "hm-header", "hm-admin-menu", "button.gear").click();
        await settled(app);
        const link = find(app, "hm-header", "hm-admin-menu", "a.settings");
        // The test's hash is not the page's: a click on the link would change nothing.
        hash.set(link.getAttribute("href") ?? "");
        await settled(app);
        const title = find(app, "hm-house-settings", "h2[data-page-title]");
        expect(deepText(title)).toBe(en["panel.settings.title"]);
        expect(maybe(app, "hm-house-settings", ".admins-only")).toBeUndefined();
        expect(client.config).toHaveBeenCalledOnce();
      });
    });
    describe("As a family member, by its address", () => {
      it("says that only admins can open it, and reads no config", async () => {
        const { app, client } = await setup({ state: living, hash: "#/settings" });
        const note = find(app, "hm-house-settings", ".admins-only");
        expect(deepText(note)).toBe(en["panel.settings.admins_only"]);
        expect(client.config).not.toHaveBeenCalled();
      });
    });
  });

  describe("Seasons and modes", () => {
    describe("As a family member", () => {
      it("opens, and reads no config", async () => {
        const { app, client } = await setup({ state: living, hash: "#/seasons" });
        expect(maybe(app, "hm-seasons")).toBeDefined();
        expect(client.config).not.toHaveBeenCalled();
      });
    });
    describe("With a refusal that the tab shows beside its control", () => {
      const refused = () => Promise.resolve(fail("network"));
      const calls = [
        ["hm-set-season", { season: "summer" }, "hm-season-force"],
        ["hm-set-house-mode", { mode: "away" }, "hm-house-mode"],
        ["hm-clear-vacation", {}, "hm-house-mode"],
      ] as const;
      const open = (hash: string) =>
        setup({
          state: living,
          hash,
          client: {
            season: vi.fn(refused),
            houseMode: vi.fn(refused),
            clearVacation: vi.fn(refused),
          },
        });
      it.each(calls)("leaves it out of the toast (%s)", async (name, detail, element) => {
        const { app } = await open("#/seasons");
        emit(app, name, detail);
        await settled(app);
        expect(deepText(find(app, "hm-seasons", element, "[role=alert]"))).toBe(NO_ANSWER);
        expect(maybe(app, ".toast")).toBeUndefined();
      });
      it.each(calls)("shows it in the toast on another tab (%s)", async (name, detail) => {
        const { app } = await open("#/schedules");
        emit(app, name, detail);
        await settled(app);
        expect(deepText(find(app, ".toast p"))).toBe(NO_ANSWER);
      });
      it("takes it neither to another tab nor back", async () => {
        const { app, hash } = await open("#/seasons");
        emit(app, "hm-set-season", { season: "summer" });
        await settled(app);
        hash.set("#/schedules");
        await settled(app);
        expect(maybe(app, ".toast")).toBeUndefined();
        emit(app, "hm-set-season", { season: "summer" });
        await settled(app);
        hash.set("#/seasons");
        await settled(app);
        expect(maybe(app, "hm-seasons", "hm-season-force", "[role=alert]")).toBeUndefined();
      });
    });
    describe("With a second season while the first call is out", () => {
      it("sends it only after the answer", async () => {
        const answers: (() => void)[] = [];
        const season = vi.fn<ApiClient["season"]>(
          () =>
            new Promise((resolve) => {
              answers.push(() => {
                resolve(ok(undefined));
              });
            }),
        );
        const { app } = await setup({ state: living, hash: "#/seasons", client: { season } });
        emit(app, "hm-set-season", { season: "summer" });
        emit(app, "hm-set-season", { season: "winter" });
        await settled(app);
        expect(season.mock.calls).toEqual([["summer"]]);
        answers[0]?.();
        await settled(app);
        emit(app, "hm-set-season", { season: "winter" });
        await settled(app);
        expect(season.mock.calls).toEqual([["summer"], ["winter"]]);
      });
    });
  });

  describe("leaving", () => {
    describe("With unsaved changes on either page", () => {
      const PAGES = [
        ["#/seasons", "hm-seasons", { "settings.house_modes.away.delay_min": "45" }],
        ["#/settings", "hm-house-settings", { "presets.eco": "16.5" }],
      ] as const;
      const edited = async (yes: boolean, address: string, page: string, values: SettingsForm) => {
        const confirm = vi.fn(() => yes);
        const panel = await setup({
          me: { role: "admin" },
          state: living,
          hash: address,
          confirm,
          client: { config: vi.fn(() => Promise.resolve(ok(configView()))) },
        });
        emit(find(panel.app, page), "hm-edit-settings", { values });
        await settled(panel.app);
        panel.hash.set("#/rooms");
        await settled(panel.app);
        return { ...panel, confirm };
      };
      it.each(PAGES)("asks first, as room setup does (%s)", async (address, page, values) => {
        const { app, hash, confirm } = await edited(false, address, page, values);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.settings.leave_question"]);
        expect(hash.get()).toBe(address);
        expect(maybe(app, page)).toBeDefined();
      });
      it.each(PAGES)("leaves once that is confirmed (%s)", async (address, page, values) => {
        const { app, hash } = await edited(true, address, page, values);
        expect(hash.get()).toBe("#/rooms");
        expect(maybe(app, page)).toBeUndefined();
      });
    });
    describe("With something chosen or typed and not saved", () => {
      const SEASON = ["hm-season-force", 'button[data-season="summer"]'];
      const MODE = ["hm-house-mode", 'button[data-mode="away"]'];
      const FROM = ["hm-house-mode", "input.vacation-from"];
      const press = (page: HTMLElement, path: string[]) => {
        find(page, ...path).click();
      };
      const typeDate = (page: HTMLElement) => {
        const input = find(page, ...FROM) as HTMLInputElement;
        input.value = "2027-01-05T10:00";
        input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      };
      /** As Chromium shows a date typed only in part: no value, and no `input` event. */
      const typePart = (page: HTMLElement) => {
        const input = find(page, ...FROM);
        Object.defineProperty(input, "validity", { value: { badInput: true } });
      };
      type Input = Readonly<[string, string, string, (page: HTMLElement) => void]>;
      const inputs: readonly Input[] = [
        [
          "a season",
          "#/seasons",
          "hm-seasons",
          (page) => {
            press(page, SEASON);
          },
        ],
        [
          "a house mode",
          "#/seasons",
          "hm-seasons",
          (page) => {
            press(page, MODE);
          },
        ],
        ["a date", "#/seasons", "hm-seasons", typeDate],
        ["half a date", "#/seasons", "hm-seasons", typePart],
        [
          "a house mode in the panel",
          "#/rooms",
          "hm-rooms",
          (page) => {
            press(page, MODE);
          },
        ],
        ["a date in the panel", "#/rooms", "hm-rooms", typeDate],
        ["half a date in the panel", "#/rooms", "hm-rooms", typePart],
      ];
      const start = async (
        hash: string,
        tag: string,
        yes = false,
        client: Partial<ClientMocks> = {},
      ) => {
        const confirm = vi.fn(() => yes);
        const state = stateView({
          rooms: living.rooms,
          season: seasonView(),
          houseMode: houseView(),
        });
        const admin = { role: "admin" } as const;
        const panel = await setup({ me: admin, state, hash, confirm, client });
        if (tag === "hm-rooms") emit(panel.app, "hm-open-house-panel", {});
        await settled(panel.app);
        return { ...panel, confirm, page: find(panel.app, tag) };
      };
      const unload = (): boolean => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };

      it.each(inputs)("asks once, and stays on no (%s)", async (_, address, tag, enter) => {
        const { app, hash, confirm, page } = await start(address, tag);
        expect(unload()).toBe(false);
        enter(page);
        await settled(app);
        expect(unload()).toBe(true);
        expect(maybe(page, ".bar")).toBeUndefined();
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.house.leave_question"]);
        expect(hash.get()).toBe(address);
        expect(find(app, tag)).toBe(page);
      });
      it("leaves on yes, and asks nothing on the next page", async () => {
        const { app, hash, confirm, page } = await start("#/seasons", "hm-seasons", true);
        press(page, SEASON);
        press(page, MODE);
        await settled(app);
        hash.set("#/rooms");
        await settled(app);
        hash.set("#/schedules");
        await settled(app);
        expect(confirm).toHaveBeenCalledOnce();
        expect(unload()).toBe(false);
      });
      it("asks one question for it and changed settings", async () => {
        const { app, hash, confirm, page } = await start("#/seasons", "hm-seasons");
        press(page, SEASON);
        emit(page, "hm-edit-settings", { values: { "settings.house_modes.away.delay_min": "45" } });
        await settled(app);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.house.leave_question"]);
      });
      it("asks nothing once it was sent, but for what was chosen after", async () => {
        const never = () => new Promise<never>(() => undefined);
        const { app, hash, confirm, page } = await start("#/seasons", "hm-seasons", false, {
          season: vi.fn(never),
          houseMode: vi.fn(never),
        });
        press(page, SEASON);
        press(page, MODE);
        await settled(app);
        press(page, ["hm-season-force", ".save"]);
        press(page, ["hm-house-mode", ".mode-save"]);
        await settled(app);
        expect(unload()).toBe(false);
        press(page, ["hm-season-force", 'button[data-season="winter"]']);
        await settled(app);
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).toHaveBeenCalledOnce();
      });
    });
    describe("Without a change", () => {
      it("asks nothing", async () => {
        const confirm = vi.fn(() => true);
        const { app, hash } = await setup({
          me: { role: "admin" },
          state: living,
          hash: "#/seasons",
          confirm,
        });
        hash.set("#/rooms");
        await settled(app);
        expect(confirm).not.toHaveBeenCalled();
      });
    });
  });

  describe("dates that begin now by the clock, not yet by the last state", () => {
    it.each([
      ["#/rooms", ["hm-rooms"]],
      ["#/seasons", ["hm-seasons"]],
    ] as const)("are asked about on %s", async (hash, page) => {
      const confirm = vi.fn(() => false);
      let nowMs = Date.UTC(2026, 11, 17, 12);
      const { app } = await setup({
        state: { ...living, timeZone: "UTC", houseMode: houseView() },
        hash,
        confirm,
        clock: () => nowMs,
      });
      if (hash === "#/rooms") {
        find(app, "hm-rooms", "button.house-mode").click();
        await settled(app);
      }
      for (const [name, value] of [
        ["from", "2026-12-17T12:10"],
        ["until", "2026-12-20T12:00"],
      ] as const) {
        const field = find(app, ...page, "hm-house-mode", `input.vacation-${name}`);
        (field as HTMLInputElement).value = value;
        field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      }
      await settled(app);
      nowMs += 11 * 60_000;
      find(app, ...page, "hm-house-mode", "button.vacation-set").click();
      await settled(app);
      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(en["panel.house.now_starts"]),
      );
    });
  });

  describe("after a settings page's save", () => {
    it.each([
      ["modes_form", "panel.tabs.seasons"],
      ["house_form", "panel.settings.title"],
    ] as const)("shows the saved notice (%s)", async (key, title) => {
      const { app } = await setup({ state: living });
      emit(app, "hm-save-config", {
        key,
        base: { revision: 3, config: {} },
        edit: { paths: [["settings"]], change: (config) => ({ ...config, settings: {} }) },
        done: vi.fn(),
      });
      await settled(app);
      expect(deepText(find(app, ".saved-region"))).toContain(en[title]);
    });
    const saveSettings = (app: HTMLElement) => {
      emit(app, "hm-save-config", {
        key: "modes_form",
        base: { revision: 3, config: {} },
        edit: { paths: [["settings"]], change: (config) => ({ ...config, settings: {} }) },
        done: vi.fn(),
      });
      return settled(app);
    };
    it("says nothing of a mode with none picked beside the settings", async () => {
      const { app } = await setup({ me: { role: "admin" }, state: living, hash: "#/seasons" });
      await saveSettings(app);
      expect(deepText(find(app, ".saved-region"))).not.toContain(en["panel.saved.choice_open"]);
    });
    it("says that a mode picked beside the settings is not saved with them", async () => {
      const { app } = await setup({ me: { role: "admin" }, state: living, hash: "#/seasons" });
      find(app, "hm-seasons", "hm-house-mode", 'button[data-mode="home"]').click();
      await settled(app);
      await saveSettings(app);
      expect(deepText(find(app, ".saved-region"))).toContain(en["panel.saved.choice_open"]);
    });
    it("takes the notice away with the next edit of that page", async () => {
      const { app } = await setup({ me: { role: "admin" }, state: living, hash: "#/seasons" });
      emit(app, "hm-save-config", {
        key: "modes_form",
        base: { revision: 3, config: {} },
        edit: { paths: [["settings"]], change: (config) => ({ ...config, settings: {} }) },
        done: vi.fn(),
      });
      await settled(app);
      emit(app, "hm-form-edited", {});
      await settled(app);
      expect(maybe(app, ".saved")).toBeUndefined();
    });
  });

  describe("hm-set-season and hm-load-notify-services", () => {
    it("force the season, with the saved notice, and read the services", async () => {
      const { app, client } = await setup({ state: living });
      emit(app, "hm-set-season", { season: "summer" });
      emit(app, "hm-load-notify-services", {});
      await settled(app);
      expect(client.season).toHaveBeenCalledExactlyOnceWith("summer");
      expect(client.notifyServices).toHaveBeenCalledOnce();
      expect(deepText(find(app, ".saved-region"))).toContain("Season: Summer");
    });
  });

  describe("the form bar", () => {
    const room = "#/rooms/living";
    const padding = () => document.documentElement.style.getPropertyValue("scroll-padding-bottom");
    const withBar = async () => {
      const panel = await setup({ state: living, hash: room });
      emit(find(panel.app, "hm-room-page"), "hm-form-bar", { height: 90 });
      await settled(panel.app);
      return panel;
    };
    describe("With the Save bar shown", () => {
      it("a control reached with Tab is not covered by it", async () => {
        await withBar();
        expect(padding()).toBe("98px");
      });
    });
    describe("Once the bar goes", () => {
      it("leaves no room for it", async () => {
        const { app } = await withBar();
        emit(find(app, "hm-room-page"), "hm-form-bar", { height: undefined });
        await settled(app);
        expect(padding()).toBe("");
      });
    });
    describe("Once its page is left, or its room is gone", () => {
      it.each([
        [
          "left",
          ({ hash }: Awaited<ReturnType<typeof withBar>>) => {
            hash.set("#/schedules");
            return Promise.resolve();
          },
        ],
        ["gone", ({ push }: Awaited<ReturnType<typeof withBar>>) => push(stateView())],
      ] as const)("leaves no room for it (%s)", async (_, act) => {
        const panel = await withBar();
        await act(panel);
        await settled(panel.app);
        expect(padding()).toBe("");
      });
    });
    describe("Once the panel is taken off the page", () => {
      it("leaves no room for it", async () => {
        const { app } = await withBar();
        app.remove();
        expect(padding()).toBe("");
      });
    });
  });

  describe("a config call", () => {
    describe("Without a store", () => {
      it("answers not_started", async () => {
        const app = document.createElement("hm-app");
        document.body.append(app);
        const answer = await new Promise<Result<ConfigView>>((resolve) => {
          app.dispatchEvent(
            new CustomEvent("hm-load-config", { detail: { done: resolve }, bubbles: true }),
          );
        });
        expect(answer.ok ? undefined : answer.error.code).toBe("not_started");
      });
    });
  });
});

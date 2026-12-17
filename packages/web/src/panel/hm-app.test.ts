import type { ConfigView, StateView } from "@heatmaster/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Result } from "../api.ts";
import { DICTIONARIES, LANGUAGE_KEY } from "../i18n.ts";
import { fail, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import "./hm-app.ts";
import type { HmRooms } from "./hm-rooms.ts";

const en = DICTIONARIES.en;

/** A stand-in for the room page, which a later task builds. */
class StubPage extends HTMLElement {
  state: StateView | undefined;
  roomId = "";
}

beforeAll(() => {
  if (customElements.get("hm-room-page") === undefined) {
    customElements.define("hm-room-page", class extends StubPage {});
  }
});

afterEach(unmountPanels);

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
        expect((find(app, "hm-room-page") as StubPage).roomId).toBe("living");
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
    describe("On a click", () => {
      it("calls stopWriting", async () => {
        const { app, client } = await setup();
        find(app, "hm-header", "button.stop").click();
        await settled(app);
        expect(client.stopWriting).toHaveBeenCalledTimes(1);
      });
    });

    describe("With a refused answer", () => {
      it("shows the error's text in the toast", async () => {
        const { app } = await setup({
          client: { stopWriting: vi.fn(() => Promise.resolve(fail("network"))) },
        });
        find(app, "hm-header", "button.stop").click();
        await settled(app);
        expect(deepText(find(app, ".toast p"))).toBe(en["error.network"]);
      });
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

  describe("open room", () => {
    describe("On a room card", () => {
      it("shows the room page for that room", async () => {
        const { app, hash } = await setup({ state: living });
        find(app, "hm-rooms", "hm-room-card", ".card").click();
        await settled(app);
        expect(hash.get()).toBe("#/rooms/living");
        expect((find(app, "hm-room-page") as StubPage).roomId).toBe("living");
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

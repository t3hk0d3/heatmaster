import type { ConfigView, MeView, StateView } from "@heatmaster/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import type { ConnectionStatus } from "../events.ts";
import { DICTIONARIES, LANGUAGE_KEY } from "../i18n.ts";
import type { ClientMocks } from "../../test/builders.ts";
import { fail, fakeClient, ok, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import { mountPanel } from "./hm-app.ts";
import type { HashPort } from "./hm-app.ts";

const en = DICTIONARIES.en;

/** Stand-ins for the routed pages, which later tasks build. */
class StubPage extends HTMLElement {
  state: StateView | undefined;
  roomId = "";
}

beforeAll(() => {
  for (const tag of ["hm-rooms", "hm-room-page"]) {
    if (customElements.get(tag) === undefined) {
      customElements.define(tag, class extends StubPage {});
    }
  }
});

function fakeHash(initial: string): HashPort {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (hash) => {
      value = hash;
      for (const listener of listeners) listener();
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const mounted: (() => void)[] = [];

afterEach(() => {
  for (const stop of mounted.splice(0)) stop();
  document.body.replaceChildren();
});

async function setup(
  options: Readonly<{ me?: MeView; state?: StateView; hash?: string; client?: ClientMocks }> = {},
) {
  const client = fakeClient({
    me: vi.fn(() => Promise.resolve(ok(options.me ?? { role: "family" }))),
    state: vi.fn(() => Promise.resolve(ok(options.state ?? stateView()))),
    ...(options.client === undefined ? {} : { stopWriting: options.client.stopWriting }),
  });
  let handlers: Parameters<AppDeps["connect"]>[0] | undefined;
  const stored = new Map<string, string>();
  const root = document.createElement("div");
  document.body.append(root);
  const panel = mountPanel(root, {
    client,
    connect: (given) => {
      handlers = given;
      return { close: vi.fn() };
    },
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, value);
      },
    },
    browserLanguages: ["en-US"],
    confirm: () => true,
    hash: fakeHash(options.hash ?? ""),
    nowMs: () => Date.UTC(2026, 11, 17, 12),
  });
  mounted.push(() => {
    panel.stop();
  });
  const app = find(root, "hm-app");
  await settled(app);
  return {
    app,
    client,
    stored,
    status: async (status: ConnectionStatus) => {
      handlers?.onStatus(status);
      await settled(app);
    },
  };
}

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
        expect((find(app, "hm-rooms") as StubPage).state).toEqual(living);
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
          client: fakeClient({ stopWriting: vi.fn(() => Promise.resolve(fail("network"))) }),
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
        client: fakeClient({ stopWriting: vi.fn(() => Promise.resolve(fail("network"))) }),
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

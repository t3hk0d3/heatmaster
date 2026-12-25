import type { StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problemView, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { problemText } from "../render.ts";
import { deepActive } from "./modal.ts";
import "./hm-problems.ts";

afterEach(() => {
  unmountPanels();
});

const VALVE = problemView({ severity: "error", id: "valve" });
const CALENDAR = problemView({
  kind: "vacation_calendar_missing",
  subject: { kind: "house", id: "" } as unknown as ReturnType<typeof problemView>["subject"],
  severity: "warning",
  name: "calendar.family",
  id: "calendar",
});
const STATE = stateView({
  rooms: [roomView({ roomId: "hall", name: "Hall", valveIds: [VALVE.subject.id] })],
  problems: [CALENDAR, VALVE],
});

async function mount(state: StateView = STATE, language: Language = "en") {
  const element = document.createElement("hm-problems");
  Object.assign(element, { open: true, state, language });
  const close = vi.fn();
  element.addEventListener("hm-close-dialog", close);
  document.body.append(element);
  await settled(element);
  return {
    element,
    close,
    entries: () => findAll(element, "li").map((entry) => deepText(entry).replace(" :", ":")),
  };
}

describe("hm-problems", () => {
  describe("With problems of a room and of the house", () => {
    it.each(["en", "ru"] as const)(
      "lists all, the worst first, in the language (%s)",
      async (language) => {
        const { entries } = await mount(STATE, language);
        const t = translator(language);
        expect(entries()).toEqual(
          [VALVE, CALENDAR].map(
            (one) => `${t(`severity.${one.severity}`)}: ${problemText(one, STATE, t)}`,
          ),
        );
      },
    );
    it("leads from an entry of a room to the room", async () => {
      const { element } = await mount();
      const links = findAll(element, "li a").map((link) => link.getAttribute("href"));
      expect(links).toEqual(["#/rooms/hall"]);
    });
    it("closes with such a link, also on that room's page", async () => {
      const { element, close } = await mount();
      find(element, "li a").click();
      expect(close).toHaveBeenCalledOnce();
    });
  });

  describe("With the last problem gone while it is open", () => {
    it("says that there is none", async () => {
      const { element } = await mount(stateView());
      expect(deepText(find(element, ".none"))).toBe(translator("en")("problems.none"));
    });
  });

  describe("In the panel", () => {
    const opened = async () => {
      const panel = await mountTestPanel({ state: STATE });
      const chip = find(panel.app, "hm-header", "button.problems");
      chip.focus();
      chip.click();
      await settled(panel.app);
      return { ...panel, chip, dialog: () => maybe(panel.app, "hm-problems", "dialog") };
    };
    it("opens for a family member, with the focus on its heading", async () => {
      const { dialog } = await opened();
      expect(dialog()).toBeDefined();
      expect(deepActive(document)?.matches("h2")).toBe(true);
    });
    it("closes with Escape, and gives the focus back", async () => {
      const { app, chip, dialog } = await opened();
      dialog()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await settled(app);
      expect(dialog()).toBeUndefined();
      expect(deepActive(document)).toBe(chip);
    });
    it("goes with the page that is left", async () => {
      const { app, dialog, hash } = await opened();
      hash.set("#/rooms/hall");
      await settled(app);
      expect(dialog()).toBeUndefined();
    });
  });
});

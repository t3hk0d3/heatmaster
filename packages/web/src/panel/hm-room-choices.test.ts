import type { RoomView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { houseView, roomView, stateView, windowSettingsView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import { DICTIONARIES } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import "./hm-room-choices.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const living = roomView({ roomId: "living", windowSettings: windowSettingsView() });

async function choices(
  room: RoomView = living,
  over: Partial<StateView> = {},
  language: Language = "en",
): Promise<HTMLElement> {
  const element = document.createElement("hm-room-choices");
  element.room = room;
  element.state = stateView({ rooms: [room], childLock: "off", ...over });
  element.errors = new Map();
  element.language = language;
  document.body.append(element);
  await settled(element);
  return element;
}

function change(control: HTMLElement): void {
  control.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

describe("hm-room-choices", () => {
  describe("change", () => {
    describe("With open-window mode switched off", () => {
      it("emits hm-room-choice { kind: window_enabled, on: false }", async () => {
        const element = await choices();
        const emitted = vi.fn();
        element.addEventListener("hm-room-choice", (event) => {
          emitted(event.detail);
        });
        const box = find(element, '.choice[data-key="window_enabled"] input') as HTMLInputElement;
        box.checked = false;
        change(box);
        expect(emitted).toHaveBeenCalledWith({
          roomId: "living",
          choice: { kind: "window_enabled", on: false },
        });
      });
    });

    describe("With the window limit set to none", () => {
      it("emits hm-room-choice { kind: window_limit } without limitMs", async () => {
        const element = await choices();
        const emitted = vi.fn();
        element.addEventListener("hm-room-choice", (event) => {
          emitted(event.detail);
        });
        const select = find(
          element,
          '.choice[data-key="window_limit"] select',
        ) as HTMLSelectElement;
        select.value = "none";
        change(select);
        expect(emitted).toHaveBeenCalledWith({
          roomId: "living",
          choice: { kind: "window_limit" },
        });
      });
    });

    describe("With the house child lock set to always", () => {
      it("emits hm-house-child-lock { policy: always }", async () => {
        const element = await choices();
        const emitted = vi.fn();
        element.addEventListener("hm-house-child-lock", (event) => {
          emitted(event.detail);
        });
        const select = find(
          element,
          '.choice[data-key="house_child_lock"] select',
        ) as HTMLSelectElement;
        select.value = "always";
        change(select);
        expect(emitted).toHaveBeenCalledWith({ policy: "always" });
      });
    });
  });

  describe("render", () => {
    describe("With a room without window settings", () => {
      it("shows no window group", async () => {
        const element = await choices(roomView({ roomId: "living" }));
        expect(maybe(element, ".group.windows")).toBeUndefined();
      });
    });

    describe("A child lock of when_away, which opens by itself", () => {
      const tracked = { houseMode: houseView({ tracked: true }) };
      const own = roomView({ childLock: "when_away", childLockSetting: "when_away" });
      const following = roomView({ childLock: "when_away", childLockSource: "house" });
      const always = roomView({ childLock: "always", childLockSetting: "always" });
      const hint = (element: HTMLElement, key: string) =>
        maybe(element, `.choice[data-key="${key}"] .lock-opens`);
      const select = (element: HTMLElement, key: string) =>
        find(element, `.choice[data-key="${key}"] select`) as HTMLSelectElement;

      it.each(["en", "ru"] as const)(
        "is said under the room's choice, tied to it, in %s",
        async (language) => {
          const element = await choices(own, tracked, language);
          const said = find(element, '.choice[data-key="child_lock"] .lock-opens');
          expect(deepText(said)).toBe(DICTIONARIES[language]["panel.choice.child_lock.opens"]);
          expect(select(element, "child_lock").getAttribute("aria-describedby")).toBe(said.id);
          expect(hint(element, "house_child_lock")).toBeUndefined();
        },
      );

      it("is said also when the room follows its schedule", async () => {
        const element = await choices({ ...following, childLockSource: "schedule" }, tracked);
        expect(hint(element, "child_lock")).toBeDefined();
      });

      it("is said once, under the whole-house choice, when the room follows the house", async () => {
        const element = await choices(following, { ...tracked, childLock: "when_away" });
        expect(hint(element, "child_lock")).toBeUndefined();
        expect(hint(element, "house_child_lock")).toBeDefined();
      });

      it("is said under the choice for the whole house, tied to that one", async () => {
        const element = await choices(always, { ...tracked, childLock: "when_away" });
        const said = find(element, '.choice[data-key="house_child_lock"] .lock-opens');
        expect(select(element, "house_child_lock").getAttribute("aria-describedby")).toBe(said.id);
        expect(hint(element, "child_lock")).toBeUndefined();
      });

      it("is said of a room that has just chosen it for itself and followed the house", async () => {
        const element = await choices(following, { ...tracked, childLock: "when_away" });
        const lock = select(element, "child_lock");
        lock.value = "when_away";
        change(lock);
        await settled(element);
        expect(hint(element, "child_lock")).toBeDefined();
      });

      it("follows a choice that the house does not show yet", async () => {
        const element = await choices(always, tracked);
        const lock = select(element, "child_lock");
        lock.value = "when_away";
        change(lock);
        await settled(element);
        expect(hint(element, "child_lock")).toBeDefined();
        lock.value = "off";
        change(lock);
        await settled(element);
        expect(hint(element, "child_lock")).toBeUndefined();
      });

      it("is not said while the policy behind a Default just chosen is not known", async () => {
        const element = await choices(own, tracked);
        const lock = select(element, "child_lock");
        lock.value = "default";
        change(lock);
        await settled(element);
        expect(hint(element, "child_lock")).toBeUndefined();
      });

      it("is not said in a house without trackers, where it never opens", async () => {
        const element = await choices(own, {
          houseMode: houseView({ tracked: false }),
          childLock: "when_away",
        });
        expect(maybe(element, ".lock-opens")).toBeUndefined();
        expect(select(element, "child_lock").hasAttribute("aria-describedby")).toBe(false);
      });
    });
  });
});

import type { RoomView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { roomView, stateView, windowSettingsView } from "../../test/builders.ts";
import { find, maybe, settled } from "../../test/dom.ts";
import "./hm-room-choices.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const living = roomView({ roomId: "living", windowSettings: windowSettingsView() });

async function choices(room: RoomView = living): Promise<HTMLElement> {
  const element = document.createElement("hm-room-choices");
  element.room = room;
  element.state = stateView({ rooms: [room], childLock: "off" });
  element.errors = new Map();
  element.language = "en";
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
  });
});

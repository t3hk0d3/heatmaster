import { afterEach, describe, expect, it } from "vitest";
import { formatTemperature } from "../render.ts";
import { roomView, stateView } from "../../test/builders.ts";
import { deepText, find } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import { ROOMS_VIEW_KEY } from "./store.ts";

afterEach(unmountPanels);

const withLiving = (celsius: number, target: number) =>
  stateView({
    rooms: [
      roomView({ roomId: "living", name: "Living room", currentTemperature: celsius, target }),
      roomView({ roomId: "study", name: "Study", currentTemperature: 20.1, target: 20 }),
    ],
  });

describe("hm-room-tile", () => {
  describe("render", () => {
    // Two tiles per row at 360 px is a layout check, done in the browser pass (F18).
    it("shows name, temperature and target", async () => {
      const { app } = await mountTestPanel({
        state: withLiving(19.6, 20),
        stored: { [ROOMS_VIEW_KEY]: "tiles" },
      });
      const tile = find(app, "hm-rooms", 'hm-room-tile[data-room-id="living"]');
      expect(deepText(find(tile, ".name"))).toBe("Living room");
      expect(deepText(find(tile, ".temperature"))).toBe(formatTemperature(19.6, "en"));
      expect(deepText(find(tile, ".target"))).toContain(formatTemperature(20, "en"));
    });
  });

  describe("live update", () => {
    describe("With a new state message", () => {
      it("updates the values in place (same element instance)", async () => {
        const { app, push } = await mountTestPanel({
          state: withLiving(19.6, 20),
          stored: { [ROOMS_VIEW_KEY]: "tiles" },
        });
        const before = find(app, "hm-rooms", 'hm-room-tile[data-room-id="living"]');
        await push(withLiving(20.4, 21));
        const after = find(app, "hm-rooms", 'hm-room-tile[data-room-id="living"]');
        expect(after).toBe(before);
        expect(deepText(find(after, ".temperature"))).toBe(formatTemperature(20.4, "en"));
        expect(deepText(find(after, ".target"))).toContain(formatTemperature(21, "en"));
      });
    });
  });
});

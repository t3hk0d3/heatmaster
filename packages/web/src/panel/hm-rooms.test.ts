import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { houseView, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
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
    describe("With Away chosen", () => {
      it("calls houseMode away", async () => {
        const { app, client } = await mountTestPanel({ state: rooms });
        await openHouseMode(app);
        find(app, "hm-rooms", 'button[data-mode="away"]').click();
        await settled(app);
        expect(client.houseMode).toHaveBeenCalledWith("away");
      });
    });

    describe("With a vacation range 20–27 Dec", () => {
      it("calls setVacation with the two instants in the house zone", async () => {
        const { app, client } = await mountTestPanel({ state: rooms });
        await openHouseMode(app);
        type(find(app, "hm-rooms", "input.vacation-from"), "2026-12-20T10:00");
        type(find(app, "hm-rooms", "input.vacation-until"), "2026-12-27T16:00");
        find(app, "hm-rooms", "button.vacation-set").click();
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
        type(find(app, "hm-rooms", "input.vacation-from"), "2026-12-27T16:00");
        type(find(app, "hm-rooms", "input.vacation-until"), "2026-12-20T10:00");
        find(app, "hm-rooms", "button.vacation-set").click();
        await settled(app);
        expect(deepText(find(app, "hm-rooms", ".vacation-error"))).toBe(
          en["error.vacation_range_invalid"],
        );
        expect(client.setVacation).not.toHaveBeenCalled();
      });
    });
  });
});

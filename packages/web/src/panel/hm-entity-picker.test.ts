import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import { DICTIONARIES } from "../i18n.ts";
import { configView, entityView, fail, ok, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";
import "./hm-entity-picker.ts";
import type { HmEntityPicker } from "./hm-entity-picker.ts";

const en = DICTIONARIES.en;

afterEach(unmountPanels);

async function picker(search: string): Promise<HmEntityPicker> {
  const element = document.createElement("hm-entity-picker");
  element.open = true;
  element.heading = "Add a sensor";
  element.filter = { domain: "sensor", deviceClass: ["temperature"] };
  element.list = {
    kind: "loaded",
    value: [
      entityView({ entityId: "sensor.t1", name: "Bookshelf" }),
      entityView({ entityId: "sensor.shelf_2", name: "Sofa" }),
      entityView({ entityId: "sensor.t3", name: "Kitchen" }),
    ],
  };
  document.body.append(element);
  await settled(element);
  const field = find(element, "input.search") as HTMLInputElement;
  field.value = search;
  field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  await settled(element);
  return element;
}

describe("hm-entity-picker", () => {
  describe("With the HA link down", () => {
    it("shows the ha_link_missing text, not an empty list", async () => {
      const { app } = await mountTestPanel({
        me: { role: "admin" },
        hash: "#/rooms/living",
        state: stateView({ rooms: [roomView({ roomId: "living" })] }),
        client: {
          config: vi.fn<ApiClient["config"]>(() => Promise.resolve(ok(configView()))),
          entities: vi.fn<ApiClient["entities"]>(() => Promise.resolve(fail("ha_link_missing"))),
        },
      });
      find(app, "hm-room-page", "hm-room-setup", "hm-room-sensors", "button.add").click();
      await settled(app);
      const dialog = find(app, "hm-room-page", "hm-room-setup", "hm-entity-picker");
      expect(deepText(find(dialog, ".link-down"))).toBe(en["panel.picker.link_down"]);
      expect(maybe(dialog, "button.entity")).toBeUndefined();
      expect(maybe(dialog, ".empty")).toBeUndefined();
    });
  });

  describe("pick", () => {
    describe("With an entity chosen", () => {
      it("gives its id and its name", async () => {
        const element = await picker("");
        const picked = vi.fn();
        element.addEventListener("hm-pick-entity", (event) => {
          picked(event.detail);
        });
        find(element, 'button.entity[data-entity="sensor.shelf_2"]').click();
        expect(picked).toHaveBeenCalledExactlyOnceWith({
          entityId: "sensor.shelf_2",
          name: "Sofa",
        });
      });
    });
  });

  describe("With entities that do not fit the setting", () => {
    it("leaves them out", async () => {
      const element = await picker("");
      element.fits = ({ name }) => name !== "Sofa";
      await settled(element);
      const shown = findAll(element, "button.entity").map((row) => row.dataset.entity);
      expect(shown).toEqual(["sensor.t1", "sensor.t3"]);
    });
  });

  describe("With a search text", () => {
    it("filters by name and entity id", async () => {
      const element = await picker("shelf");
      const shown = findAll(element, "button.entity").map((row) => row.dataset.entity);
      expect(shown).toEqual(["sensor.t1", "sensor.shelf_2"]);
    });
  });
});

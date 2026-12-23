import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import {
  contactView,
  houseHoldView,
  roomView,
  sensorView,
  stateView,
} from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import "./hm-room-card.ts";
import type { HmRoomCard } from "./hm-room-card.ts";

const en = DICTIONARIES.en;

const living = roomView({
  roomId: "living",
  name: "Living room",
  currentTemperature: 19.6,
  target: 20,
  heating: true,
  thermostat: { kind: "schedule" },
  valveIds: ["z2m:0x01", "z2m:0x02"],
  sensors: [sensorView(), sensorView({ ref: "ha:sensor.living_2" })],
  contacts: [
    contactView({ ref: "ha:binary_sensor.w1" }),
    contactView({ ref: "ha:binary_sensor.w2" }),
    contactView({ ref: "ha:binary_sensor.w3" }),
    contactView({ ref: "ha:binary_sensor.hall_door", role: "inner_door" }),
  ],
});

afterEach(() => {
  document.body.replaceChildren();
});

async function card(room = living): Promise<HmRoomCard> {
  const element = document.createElement("hm-room-card");
  element.room = room;
  element.state = stateView({ rooms: [room] });
  element.language = "en";
  element.nowMs = Date.UTC(2026, 11, 17, 12);
  document.body.append(element);
  await settled(element);
  return element;
}

describe("hm-room-card", () => {
  describe("render", () => {
    it("shows temperature, target, badge, status line, counts of valves, sensors and windows", async () => {
      const element = await card();
      expect(deepText(find(element, ".temperature"))).toBe(formatTemperature(19.6, "en"));
      expect(deepText(find(element, ".target"))).toBe(
        en["panel.card.target"].replace("{target}", formatTemperature(20, "en")),
      );
      expect(deepText(find(element, ".badge"))).toBe(en["panel.badge.heating"]);
      expect(deepText(find(element, ".line"))).toContain(en["room.state.schedule"]);
      const counts = deepText(find(element, ".counts"));
      expect(counts).toContain(en["panel.card.valves"].replace("{n}", "2"));
      expect(counts).toContain(en["panel.card.sensors"].replace("{n}", "2"));
      expect(counts).toContain(en["panel.card.windows"].replace("{n}", "3"));
    });
    it("target comes from roomLine, never from room.target", async () => {
      const element = await card({ ...living, target: 20, house: houseHoldView({ celsius: 16 }) });
      expect(deepText(find(element, ".target"))).toBe(
        en["panel.card.target"].replace("{target}", formatTemperature(16, "en")),
      );
    });
    it("shows no target when none is known", async () => {
      const element = await card({ ...living, managed: false });
      expect(maybe(element, ".target")).toBeUndefined();
    });
    it('text parts are separated by " · "', async () => {
      const element = await card({
        ...living,
        thermostat: { kind: "override", target: 22, rule: "manual", origin: { source: "api" } },
      });
      expect(deepText(find(element, ".line"))).toBe(
        [
          en["panel.line.override"].replace("{target}", formatTemperature(22, "en")),
          en["panel.line.until_cancel"],
          en["panel.line.origin.api"],
        ].join(" · "),
      );
    });

    describe("Room managed, its change not yet on the valve", () => {
      it("says it is not on the valve yet", async () => {
        const element = await card({ ...living, sync: "pending" });
        expect(deepText(find(element, ".delivery"))).toBe(en["panel.line.not_on_valve"]);
      });
    });
  });

  describe("tap", () => {
    describe("On the card", () => {
      it("emits hm-open-room", async () => {
        const element = await card();
        const opened = vi.fn();
        element.addEventListener("hm-open-room", (event) => {
          opened(event.detail);
        });
        find(element, ".card").click();
        expect(opened).toHaveBeenCalledWith({ roomId: "living" });
      });
    });

    describe("On the temperature", () => {
      it("emits hm-quick-change and not hm-open-room", async () => {
        const element = await card();
        const opened = vi.fn();
        const quick = vi.fn();
        element.addEventListener("hm-open-room", opened);
        element.addEventListener("hm-quick-change", (event) => {
          quick(event.detail);
        });
        find(element, ".temperature").click();
        expect(quick).toHaveBeenCalledWith({ roomId: "living" });
        expect(opened).not.toHaveBeenCalled();
      });
    });
  });
});

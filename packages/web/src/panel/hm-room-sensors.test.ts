import type { SensorView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { sensorView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import "./hm-room-sensors.ts";

const en = DICTIONARIES.en;
const NOW = Date.UTC(2026, 11, 17, 12);

const viewport = (width: number): void => {
  (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM //
    .setViewport({ width });
};

afterEach(() => {
  viewport(1024);
  document.body.replaceChildren();
});

async function sensors(list: readonly SensorView[], locked: boolean): Promise<HTMLElement> {
  const element = document.createElement("hm-room-sensors");
  element.sensors = list;
  element.locked = locked;
  element.language = "en";
  element.nowMs = NOW;
  document.body.append(element);
  await settled(element);
  return element;
}

describe("hm-room-sensors", () => {
  describe("render", () => {
    describe("With a sensor of weight 2 heard just now", () => {
      it("shows its value, weight and age", async () => {
        const row = find(
          await sensors([sensorView({ weight: 2, celsius: 19.4, seenAt: NOW })], false),
          ".sensor",
        );
        expect(deepText(find(row, ".value"))).toBe(formatTemperature(19.4, "en"));
        expect(deepText(find(row, ".weight"))).toBe(
          en["panel.sensors.weight"].replace("{weight}", "2"),
        );
        expect(deepText(find(row, ".age"))).toBe(en["panel.age.now"]);
      });
    });

    describe("With a family viewer", () => {
      it("shows the lock hint", async () => {
        const element = await sensors([sensorView()], true);
        expect(deepText(find(element, ".lock-hint"))).toBe(en["panel.locked"]);
      });
    });

    describe("With an admin viewer", () => {
      it("shows no lock hint", async () => {
        const element = await sensors([sensorView()], false);
        expect(maybe(element, ".lock-hint")).toBeUndefined();
      });
    });
  });

  describe("admin at 360 px", () => {
    // That nothing overlaps or leaves the page is layout, checked in the browser pass.
    it("rows use the two-column phone layout", async () => {
      viewport(360);
      const element = document.createElement("hm-room-sensors");
      element.sensors = [sensorView({ ref: "ha:sensor.sofa" })];
      element.draft = [{ ref: "ha:sensor.sofa", weight: 1 }];
      element.locked = false;
      document.body.append(element);
      await settled(element);
      const columns = getComputedStyle(find(element, ".editing .row")).gridTemplateColumns;
      expect(columns).toBe("repeat(2, minmax(0, 1fr))");
    });
  });
});

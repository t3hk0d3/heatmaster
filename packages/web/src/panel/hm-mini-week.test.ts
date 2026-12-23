import { afterEach, describe, expect, it } from "vitest";
import { find, findAll, settled } from "../../test/dom.ts";
import "./hm-mini-week.ts";
import { weekOf } from "./week.ts";

afterEach(() => {
  document.body.replaceChildren();
});

async function mount() {
  const element = document.createElement("hm-mini-week");
  element.week = weekOf([
    { days: "weekdays", temperature: { "00:00": "eco", "06:00": "comfort", "18:00": 17.5 } },
    { days: "weekend", temperature: { "00:00": "eco" } },
  ]);
  element.language = "en";
  document.body.append(element);
  await settled(element);
  return element;
}

describe("hm-mini-week", () => {
  describe("render", () => {
    describe("With two day groups", () => {
      it("draws a bar for each, its slots as wide as they last", async () => {
        const element = await mount();
        expect(findAll(element, ".days").map((d) => d.textContent)).toEqual(["Mon–Fri", "Sat–Sun"]);
        const [first] = findAll(element, ".bar");
        if (first === undefined) throw new Error("no bar");
        const slots = [...first.querySelectorAll<HTMLElement>("span")];
        expect(slots.map((s) => [s.className, s.style.width])).toEqual([
          ["eco", "25%"],
          ["comfort", "50%"],
          ["custom", "25%"],
        ]);
      });

      it("has a text for screen readers and hides the bars from them", async () => {
        const element = await mount();
        expect(find(element, ".unseen").textContent.replace(/\s+/g, " ").trim()).toBe(
          "Mon–Fri: 00:00 Eco, 06:00 Comfort, 18:00 17.5 °C. Sat–Sun: 00:00 Eco.",
        );
        expect(find(element, ".bars").getAttribute("aria-hidden")).toBe("true");
      });
    });
  });
});

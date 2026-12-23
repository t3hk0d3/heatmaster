import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import "./hm-days-dialog.ts";
import type { PanelEvents } from "./panel-events.ts";
import { copyTo, splitDays, weekOf } from "./week.ts";

const en = DICTIONARIES.en;

const WEEK = weekOf([
  { days: "weekdays", temperature: { "00:00": "eco", "07:00": "comfort" } },
  { days: "weekend", temperature: { "00:00": "comfort" } },
]);

afterEach(() => {
  document.body.replaceChildren();
});

async function mount(over: Partial<HTMLElementTagNameMap["hm-days-dialog"]>) {
  const element = document.createElement("hm-days-dialog");
  Object.assign(element, { open: true, week: WEEK, block: 0, point: 1, language: "en" }, over);
  const weeks: PanelEvents["hm-edit-week"]["week"][] = [];
  const selected: PanelEvents["hm-select-point"][] = [];
  let closed = 0;
  element.addEventListener("hm-edit-week", (event) => weeks.push(event.detail.week));
  element.addEventListener("hm-select-point", (event) => selected.push(event.detail));
  element.addEventListener("hm-close-days", () => (closed += 1));
  document.body.append(element);
  await settled(element);
  return {
    element,
    weeks,
    selected,
    closed: () => closed,
    apply: () => find(element, "button.apply") as HTMLButtonElement,
    press: async (...days: readonly string[]) => {
      for (const day of days) find(element, `input[value="${day}"]`).click();
      await settled(element);
    },
  };
}

const offered = (element: HTMLElement) =>
  findAll(element, "input[type=checkbox]").map((box) => (box as HTMLInputElement).value);

describe("hm-days-dialog", () => {
  describe("split", () => {
    describe("With no day or every day chosen", () => {
      it("keeps its button disabled", async () => {
        const { element, apply, press } = await mount({ mode: "split" });
        expect(offered(element)).toEqual(["mon", "tue", "wed", "thu", "fri"]);
        expect(apply().disabled).toBe(true);
        await press("mon");
        expect(apply().disabled).toBe(false);
        await press("tue", "wed", "thu", "fri");
        expect(apply().disabled).toBe(true);
      });
    });

    describe("With Mon chosen", () => {
      it("reports the week with Mon on its own, and selects it", async () => {
        const { weeks, selected, closed, apply, press } = await mount({ mode: "split" });
        await press("mon");
        apply().click();
        expect(weeks).toEqual([splitDays(WEEK, 0, ["mon"])]);
        expect(selected).toEqual([{ block: 0, point: 1, unasked: true }]);
        expect(closed()).toBe(1);
      });
    });

    it("says that equal days are joined again when saved", async () => {
      const { element } = await mount({ mode: "split" });
      expect(deepText(find(element, ".dialog"))).toContain(en["panel.schedule.held.equal_days"]);
    });
  });

  describe("With a picked day that is no longer in the block", () => {
    it("splits off the others and selects them", async () => {
      const { element, weeks, selected, apply, press } = await mount({ mode: "split", block: 0 });
      await press("mon", "fri");
      const week = splitDays(WEEK, 0, ["mon"]);
      element.week = week;
      element.block = 1;
      await settled(element);
      apply().click();
      expect(weeks).toEqual([splitDays(week, 1, ["fri"])]);
      expect(selected).toEqual([{ block: 2, point: 1, unasked: true }]);
    });
  });

  describe("copy", () => {
    describe("With Sat chosen", () => {
      it("reports the week with Sat in this block", async () => {
        const { element, weeks, closed, apply, press } = await mount({ mode: "copy" });
        expect(offered(element)).toEqual(["sat", "sun"]);
        expect(apply().disabled).toBe(true);
        await press("sat");
        apply().click();
        expect(weeks).toEqual([copyTo(WEEK, 0, ["sat"])]);
        expect(closed()).toBe(1);
      });
    });

    describe("With Mon taken from the block before", () => {
      it("selects this block at its new place", async () => {
        const { selected, apply, press } = await mount({ mode: "copy", block: 1, point: 0 });
        await press("mon");
        apply().click();
        expect(selected).toEqual([{ block: 0, point: 0, unasked: true }]);
      });
    });
  });

  describe("opened again", () => {
    it("starts with no day chosen", async () => {
      const { element, apply, press } = await mount({ mode: "split" });
      await press("mon");
      element.open = false;
      await settled(element);
      expect(maybe(element, "dialog")).toBeUndefined();
      element.open = true;
      await settled(element);
      expect(apply().disabled).toBe(true);
    });
  });
});

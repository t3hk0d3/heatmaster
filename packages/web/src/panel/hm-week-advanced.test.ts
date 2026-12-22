import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import "./hm-week-advanced.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents } from "./panel-events.ts";
import { addPoint, movePoint, removePoint, setValue, weekOf } from "./week.ts";
import type { DraftWeek } from "./week.ts";

const en = DICTIONARIES.en;
const PLOT = "hm-week-plot";

const WEEK = weekOf([
  {
    days: "weekdays",
    temperature: { "00:00": "eco", "07:00": "comfort", "09:00": "eco", "17:00": 20.5 },
  },
  { days: "weekend", temperature: { "00:00": "eco", "08:00": 18.5 } },
]);
const free = (temperature: number) => ({ preset: undefined, temperature });

afterEach(() => {
  document.body.replaceChildren();
});

type Element = HTMLElementTagNameMap["hm-week-advanced"];

/** The editor under a parent that takes its changes and selection, as the page does. */
async function mount(over: Partial<Element> = {}) {
  const element = document.createElement("hm-week-advanced");
  Object.assign(
    element,
    {
      week: WEEK,
      presets: { comfort: 20, eco: 17, frost: 7, boost: 24 },
      block: 0,
      point: 0,
      locked: false,
      language: "en",
      resets: 0,
    },
    over,
  );
  const weeks: DraftWeek[] = [];
  const selected: PanelEvents["hm-select-point"][] = [];
  const reasons: (string | undefined)[] = [];
  const typing: boolean[] = [];
  element.addEventListener("hm-edit-week", ({ detail }) => {
    weeks.push(detail.week);
    element.week = detail.week;
  });
  element.addEventListener("hm-select-point", ({ detail }) => {
    selected.push(detail);
    element.block = detail.block;
    element.point = detail.point;
  });
  element.addEventListener("hm-typing-text", ({ detail }) => typing.push(detail.typing));
  element.addEventListener("hm-invalid-text", ({ detail }) => reasons.push(detail.reason));
  document.body.append(element);
  await settled(element);
  const plot = find(element, PLOT);
  const input = (name: string) => find(element, `input.${name}`) as HTMLInputElement;
  const row = (point: number) => `tr[data-point="${String(point)}"]`;
  const half = async (name: string, text: string) => {
    input(name).focus();
    await settled(element);
    input(name).value = text;
    input(name).dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await settled(element);
  };
  return {
    element,
    weeks,
    selected,
    reasons,
    typing,
    input,
    row,
    /** Types a text without leaving the field. */
    half,
    type: async (name: string, text: string) => {
      await half(name, text);
      input(name).dispatchEvent(new Event("blur"));
      await settled(element);
    },
    plot,
    /** The plot reports, as after a drag, a tap or a key on it. */
    report: async <K extends "hm-move-point" | "hm-add-point" | "hm-delete-point">(
      name: K,
      detail: PanelEvents[K],
    ) => {
      emit(plot, name, detail);
      await settled(element);
    },
    click: async (...path: readonly string[]) => {
      find(element, ...path).click();
      await settled(element);
    },
    snap: (point: number) => find(element, `${row(point)} select.snap`) as HTMLSelectElement,
    choose: async (point: number, value: string) => {
      const select = find(element, `${row(point)} select.snap`) as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await settled(element);
    },
    handle: (point: number) => find(element, PLOT, `.handle[data-point="${String(point)}"]`),
    /** Drags a point's handle by whole steps, without releasing it. */
    drag: async (point: number, minutes: number, degrees: number) => {
      const area = find(element, PLOT, ".plot");
      area.getBoundingClientRect = () => new DOMRect(0, 0, 1440, 160);
      const send = async (type: string, on: HTMLElement, x: number, y: number) => {
        on.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            isPrimary: true,
            clientX: x,
            clientY: y,
            bubbles: true,
            composed: true,
          }),
        );
        await settled(element);
      };
      const handle = find(element, PLOT, `.handle[data-point="${String(point)}"]`);
      const from = (WEEK[0]?.points[point]?.minute ?? 0) + 1;
      await send("pointerdown", handle, from, 80);
      await send("pointermove", area, from + minutes, 80 - degrees * 20);
      return () => send("pointerup", area, from + minutes, 80 - degrees * 20);
    },
  };
}

describe("hm-week-advanced", () => {
  describe("render", () => {
    it("shows the chosen block's points in a table, a preset with its temperature", async () => {
      const { element, input, snap } = await mount();
      expect(findAll(element, "tbody tr")).toHaveLength(4);
      expect([input("time-1").value, input("degrees-1").value]).toEqual(["07:00", "20"]);
      expect([input("time-3").value, input("degrees-3").value]).toEqual(["17:00", "20.5"]);
      expect([snap(1).value, snap(3).value]).toEqual(["comfort", ""]);
      expect(deepText(find(element, ".count"))).toBe("Points: 4 of 6");
    });

    it("marks the selected point", async () => {
      const { element, row } = await mount({ point: 2 });
      expect(findAll(element, "tr[aria-current]")).toEqual([find(element, row(2))]);
    });

    describe("With Russian", () => {
      it("shows a decimal comma", async () => {
        const { input } = await mount({ language: "ru" });
        expect(input("degrees-3").value).toBe("20,5");
      });
    });

    describe("With the preset temperatures not known", () => {
      it("leaves a preset's temperature empty, and offers no free one for it", async () => {
        const { input, snap } = await mount({ presets: undefined });
        expect(input("degrees-1").value).toBe("");
        expect([...snap(1).options].map((option) => option.disabled)).toEqual([
          true,
          false,
          false,
          false,
        ]);
      });
    });

    describe("With Boost in a point, and without (S4)", () => {
      it("offers it only for the point that has it", async () => {
        const week = weekOf([{ days: "all", temperature: { "00:00": "eco", "07:00": "boost" } }]);
        const { snap } = await mount({ week });
        expect([...snap(0).options].map(deepText)).toEqual(["Free", "Comfort", "Eco", "Frost"]);
        expect([...snap(1).options].map(deepText)).toContain("Boost");
      });
    });
  });

  describe("the block chooser", () => {
    it("names the blocks and selects the first point of the chosen one", async () => {
      const { element, selected, click } = await mount({ point: 2 });
      expect(findAll(element, ".blocks button").map(deepText)).toEqual(["Mon–Fri", "Sat–Sun"]);
      await click('.blocks button[data-block="1"]');
      expect(selected).toEqual([{ block: 1, point: 0 }]);
      expect(findAll(element, "tbody tr")).toHaveLength(2);
      expect(find(element, '.blocks [data-block="1"]').getAttribute("aria-pressed")).toBe("true");
    });
  });

  describe("a preset point", () => {
    describe("Moved in time only", () => {
      it("stays the preset", async () => {
        const { weeks, report } = await mount();
        await report("hm-move-point", { point: 1, minute: 450, celsius: undefined });
        expect(weeks).toEqual([movePoint(WEEK, 0, 1, 450)]);
      });
    });

    describe("Moved in temperature", () => {
      it("becomes a free temperature", async () => {
        const { weeks, snap, report } = await mount();
        await report("hm-move-point", { point: 1, minute: 450, celsius: 17 });
        expect(weeks).toEqual([setValue(movePoint(WEEK, 0, 1, 450), 0, 1, free(17))]);
        expect(snap(1).value).toBe("");
      });
    });

    describe("With Comfort chosen under Snap", () => {
      it("becomes the preset again", async () => {
        const { weeks, choose, input } = await mount();
        await choose(3, "comfort");
        expect(weeks).toEqual([
          setValue(WEEK, 0, 3, { preset: "comfort", temperature: undefined }),
        ]);
        expect(input("degrees-3").value).toBe("20");
      });
    });

    describe("With Free chosen under Snap", () => {
      it("keeps the preset's temperature as a free one", async () => {
        const { weeks, choose } = await mount();
        await choose(1, "");
        expect(weeks).toEqual([setValue(WEEK, 0, 1, free(20))]);
      });
    });
  });

  describe("a drag", () => {
    it("is told to the page as a typed text until it is released", async () => {
      const { typing, weeks, drag } = await mount();
      const release = await drag(1, 30, 1);
      expect(typing.at(-1)).toBe(true);
      expect(weeks).toEqual([]);
      await release();
      expect(typing.at(-1)).toBe(false);
      expect(weeks).toEqual([setValue(movePoint(WEEK, 0, 1, 450), 0, 1, free(21))]);
    });

    describe("With takeText called during it, as Save does", () => {
      it("puts the point back and changes nothing", async () => {
        const { element, typing, weeks, handle, drag } = await mount();
        const release = await drag(1, 30, 1);
        element.takeText();
        await settled(element);
        expect(typing.at(-1)).toBe(false);
        expect(handle(1).getAttribute("aria-valuetext")).toBe("07:00, 20.0 °C");
        await release();
        expect(weeks).toEqual([]);
      });
    });

    describe("With a text typed and its field not left before it", () => {
      it("takes the text first", async () => {
        const { weeks, half, drag } = await mount();
        await half("time-3", "18:00");
        const release = await drag(1, 30, 0);
        await release();
        expect(weeks.at(-1)).toEqual(movePoint(movePoint(WEEK, 0, 3, 1080), 0, 1, 450));
      });
    });

    describe("With a refused text of that point, and Escape", () => {
      it("still tells the page of the text", async () => {
        const { typing, reasons, type, drag, handle } = await mount();
        await type("degrees-1", "40");
        await drag(1, 30, 1);
        handle(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(typing.at(-1)).toBe(true);
        expect(reasons.at(-1)).toBe(en["panel.point.not_degrees"]);
      });
    });

    describe("With the editor taken off the page during it", () => {
      it("lets go of it and tells the element it was in", async () => {
        const outer = document.createElement("div");
        const root = outer.attachShadow({ mode: "open" });
        document.body.append(outer);
        const heard: boolean[] = [];
        outer.addEventListener("hm-typing-text", ({ detail }) => heard.push(detail.typing));
        const { element, drag } = await mount();
        root.append(element);
        await settled(element);
        await drag(1, 30, 0);
        expect(heard.at(-1)).toBe(true);
        element.remove();
        expect(heard.at(-1)).toBe(false);
      });
    });
  });

  describe("adding a point", () => {
    it("adds a free temperature, selects it and moves the focus to it", async () => {
      const { weeks, selected, reasons, handle, report } = await mount();
      await report("hm-add-point", { minute: 720, celsius: 19 });
      expect(weeks).toEqual([addPoint(WEEK, 0, 720, free(19))]);
      expect(selected).toEqual([{ block: 0, point: 3 }]);
      expect(reasons.at(-1)).toBeUndefined();
      expect(reasons).not.toEqual([]);
      expect(deepActive(document)).toBe(handle(3));
    });

    describe("With a text typed and its field not left", () => {
      it("takes the text first", async () => {
        const { weeks, half, report } = await mount();
        await half("degrees-1", "21");
        await report("hm-add-point", { minute: 720, celsius: 19 });
        expect(weeks.at(-1)).toEqual(addPoint(setValue(WEEK, 0, 1, free(21)), 0, 720, free(19)));
      });
    });
  });

  describe("deleting a point", () => {
    describe("With its button in the table", () => {
      it("lets the one before run on, selects it and moves the focus to its row", async () => {
        const { element, weeks, selected, row, click } = await mount({ point: 2 });
        await click(`${row(2)} button.delete`);
        expect(weeks).toEqual([removePoint(WEEK, 0, 2)]);
        expect(selected).toEqual([{ block: 0, point: 1 }]);
        expect(deepActive(document)).toBe(find(element, `${row(1)} button.delete`));
        await click(`${row(1)} button.delete`);
        expect(deepActive(document)).toBe(find(element, `${row(0)} select.snap`));
      });
    });

    describe("With the Delete key on its handle", () => {
      it("moves the focus to the handle before it", async () => {
        const { weeks, handle, report } = await mount({ point: 2 });
        handle(2).focus();
        await report("hm-delete-point", { point: 2 });
        expect(weeks).toEqual([removePoint(WEEK, 0, 2)]);
        expect(deepActive(document)).toBe(handle(1));
      });
    });

    describe("With an invalid text", () => {
      it("clears it and reports that there is none", async () => {
        const { element, reasons, type, row, click } = await mount({ point: 2 });
        await type("time-2", "x");
        await click(`${row(2)} button.delete`);
        expect(reasons.at(-1)).toBeUndefined();
        expect(maybe(element, ".field-error")).toBeUndefined();
      });
    });
  });

  describe("typing", () => {
    describe("With 20,5", () => {
      it("sets 20.5", async () => {
        const { weeks, type, input } = await mount();
        await type("degrees-1", " 20,5");
        expect(weeks).toEqual([setValue(WEEK, 0, 1, free(20.5))]);
        expect(input("degrees-1").value).toBe("20.5");
      });
    });

    describe("With 20.3 or 40", () => {
      it.each(["20.3", "40", "warm"])(
        "keeps the text, says why, changes nothing and reports it: %s",
        async (text) => {
          const { element, weeks, reasons, type, input } = await mount();
          await type("degrees-1", text);
          expect(input("degrees-1").value).toBe(text);
          expect(input("degrees-1").getAttribute("aria-invalid")).toBe("true");
          expect(deepText(find(element, ".field-error"))).toBe(en["panel.point.not_degrees"]);
          expect(weeks).toEqual([]);
          expect(reasons.at(-1)).toBe(en["panel.point.not_degrees"]);
        },
      );
    });

    describe("With a value that cannot be taken", () => {
      it("gives the field the border of an error", async () => {
        const { element, type, input } = await mount();
        element.style.setProperty("--hm-border-control", "#010203");
        element.style.setProperty("--hm-text-danger", "#a8261d");
        const border = () => getComputedStyle(input("degrees-1")).borderColor;
        expect(border()).toBe("#010203");
        await type("degrees-1", "40");
        expect(border()).toBe("#a8261d");
      });
    });

    describe("With a time of any minute (S5)", () => {
      it("moves the point there", async () => {
        const { weeks, type } = await mount();
        await type("time-1", "7:08");
        expect(weeks).toEqual([movePoint(WEEK, 0, 1, 428)]);
      });
    });

    describe("With a field in another row focused", () => {
      it("selects that row's point", async () => {
        const { selected, input } = await mount();
        input("degrees-2").focus();
        expect(selected).toEqual([{ block: 0, point: 2 }]);
      });
    });

    describe("With the refused value then chosen another way", () => {
      it.each(["Snap", "a drag"])("lets go of the text: %s", async (how) => {
        const { element, reasons, input, type, choose, report } = await mount();
        await type("degrees-1", "40");
        if (how === "Snap") await choose(1, "frost");
        else await report("hm-move-point", { point: 1, minute: 420, celsius: 7 });
        expect(input("degrees-1").value).toBe("7");
        expect(reasons.at(-1)).toBeUndefined();
        expect(maybe(element, ".field-error")).toBeUndefined();
      });
    });
  });

  describe("the 00:00 point", () => {
    it("has a fixed time and no Delete", async () => {
      const { element, row } = await mount();
      const first = find(element, row(0));
      expect(deepText(first)).toContain("00:00");
      expect(first.querySelector("input.time-0")).toBeNull();
      expect(first.querySelector("button.delete")).toBeNull();
      expect(findAll(element, "button.delete")).toHaveLength(3);
    });
  });

  describe("locked", () => {
    it("lets a block and a point be selected and changes nothing", async () => {
      const { element, weeks, selected, handle, click } = await mount({ locked: true });
      for (const control of findAll(element, "table input, table select, table button")) {
        expect((control as HTMLButtonElement).disabled, control.className).toBe(true);
      }
      await click('.blocks button[data-block="1"]');
      handle(1).focus();
      expect(selected).toEqual([
        { block: 1, point: 0 },
        { block: 1, point: 1 },
      ]);
      expect(weeks).toEqual([]);
    });
  });
});

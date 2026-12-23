import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, findAll, leaveField, maybe, settled } from "../../test/dom.ts";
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
    element.chosen = detail.unasked !== true;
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
      leaveField(input(name));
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

    it("says where days are split and copied (m2)", async () => {
      const { element } = await mount();
      expect(deepText(find(element, ".days-hint"))).toBe(en["panel.point.days_hint"]);
      element.locked = true;
      await settled(element);
      expect(maybe(element, ".days-hint")).toBeUndefined();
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
      expect(selected).toEqual([{ block: 1, point: 0, unasked: true }]);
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

  describe("a tap at the time a typed text gives a point", () => {
    it("takes the text, adds nothing and says why", async () => {
      const { element, weeks, half, report } = await mount();
      await half("time-2", "12:00");
      await report("hm-add-point", { minute: 720, celsius: 19 });
      expect(weeks).toEqual([movePoint(WEEK, 0, 2, 720)]);
      expect(deepText(find(element, PLOT, ".refused"))).toBe("There is already a point at 12:00.");
    });
  });

  describe("Add point", () => {
    const hint = (element: Element) => maybe(element, "#add-hint");

    describe("With a preset point from 09:00 to 17:00", () => {
      it("adds one at 13:00 with the same preset, and moves the focus to it", async () => {
        const { weeks, selected, handle, click } = await mount({ point: 2 });
        await click("button.add");
        expect(weeks).toEqual([addPoint(WEEK, 0, 780, { preset: "eco", temperature: undefined })]);
        expect(selected).toEqual([{ block: 0, point: 3 }]);
        expect(deepActive(document)).toBe(handle(3));
      });
    });

    describe("With the last point, a free temperature from 17:00", () => {
      it("adds one with that temperature in the middle, on a quarter of an hour", async () => {
        const { weeks, click } = await mount({ point: 3 });
        await click("button.add");
        expect(weeks).toEqual([addPoint(WEEK, 0, 1230, free(20.5))]);
      });
    });

    describe("With a text typed and its field not left", () => {
      it("takes the text first, and halves the span it leaves", async () => {
        const { weeks, half, click } = await mount();
        await half("time-1", "08:00");
        await click("button.add");
        const moved = movePoint(WEEK, 0, 1, 480);
        expect(weeks).toEqual([
          moved,
          addPoint(moved, 0, 510, { preset: "comfort", temperature: undefined }),
        ]);
      });
    });

    describe("With a refused text", () => {
      it("shows the reason below the button, which so stays under the pointer", async () => {
        const { element, type } = await mount();
        await type("degrees-1", "40");
        const below = find(element, "button.add").compareDocumentPosition(
          find(element, ".field-error"),
        );
        expect(below).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      });

      it("clears it and reports that there is none", async () => {
        const { element, reasons, type, click } = await mount();
        await type("degrees-1", "40");
        await click("button.add");
        expect(reasons.at(-1)).toBeUndefined();
        expect(maybe(element, ".field-error")).toBeUndefined();
      });
    });

    describe("With 6 points, or 15 minutes to the next one", () => {
      it("is disabled and says why", async () => {
        const full = [0, 1, 2, 3, 4, 5].map((n) => [`0${String(n)}:00`, 20] as const);
        const { element } = await mount({
          week: weekOf([{ days: "all", temperature: Object.fromEntries(full) }]),
        });
        const button = () => find(element, "button.add") as HTMLButtonElement;
        expect(button().disabled).toBe(true);
        expect(button().getAttribute("aria-describedby")).toBe("add-hint");
        expect(deepText(find(element, "#add-hint"))).toBe("Set points in a day: 6 at most.");
        element.week = weekOf([{ days: "all", temperature: { "00:00": 20, "00:15": 21 } }]);
        await settled(element);
        expect(button().disabled).toBe(true);
        expect(deepText(find(element, "#add-hint"))).toBe(en["panel.point.add.short"]);
        element.point = 1;
        await settled(element);
        expect(button().disabled).toBe(false);
        expect(hint(element)).toBeUndefined();
      });
    });

    describe("With the preset temperatures not known, and so no curve", () => {
      it("adds the preset, and moves the focus to its row", async () => {
        const { element, weeks, row, click } = await mount({ point: 2, presets: undefined });
        await click("button.add");
        expect(weeks).toEqual([addPoint(WEEK, 0, 780, { preset: "eco", temperature: undefined })]);
        expect(deepActive(document)).toBe(find(element, `${row(3)} select.snap`));
      });
    });
  });

  describe("deleting a point", () => {
    describe("With its button in the table", () => {
      it("lets the one before run on, selects it and moves the focus to its row", async () => {
        const { element, weeks, selected, row, click } = await mount({ point: 2 });
        await click(`${row(2)} button.delete`);
        expect(weeks).toEqual([removePoint(WEEK, 0, 2)]);
        expect(selected).toEqual([{ block: 0, point: 1, unasked: true }]);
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
    describe("With one digit left of a time", () => {
      it("says why it is refused, and does not take it for a full hour", async () => {
        const { element, weeks, type } = await mount({ point: 1 });
        await type("time-1", "1");
        expect(weeks).toEqual([]);
        expect(deepText(find(element, ".field-error"))).toBe(en["panel.slot.not_time"]);
      });
    });

    describe("With 20,5", () => {
      it("sets 20.5", async () => {
        const { weeks, type, input } = await mount();
        await type("degrees-1", " 20,5");
        expect(weeks).toEqual([setValue(WEEK, 0, 1, free(20.5))]);
        expect(input("degrees-1").value).toBe("20.5");
      });
    });

    describe("With 20.3 or 40", () => {
      it.each(["20.3", "40", "warm", "1e1"])(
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

    describe("With a time past the next point", () => {
      it("says that the points stay in order", async () => {
        const { element, type } = await mount();
        await type("time-1", "10:00");
        expect(deepText(find(element, ".field-error"))).toBe(
          "Type a time from 00:01 to 08:59, so that the points stay in order.",
        );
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

    describe("With a refused time, and the point moved in temperature only", () => {
      it("keeps the text and its reason (S15)", async () => {
        const { weeks, reasons, input, type, report } = await mount();
        await type("time-1", "23:30");
        const reason = reasons.at(-1);
        await report("hm-move-point", { point: 1, minute: 420, celsius: 20.5 });
        expect(weeks).toEqual([setValue(WEEK, 0, 1, free(20.5))]);
        expect(input("time-1").value).toBe("23:30");
        expect(reason).toContain("Type a time");
        expect(reasons.at(-1)).toBe(reason);
        await report("hm-move-point", { point: 1, minute: 435, celsius: undefined });
        expect(input("time-1").value).toBe("07:15");
        expect(reasons.at(-1)).toBeUndefined();
      });
    });

    describe("With a refused temperature, and the point moved in time only", () => {
      it("keeps the text and its reason (S15)", async () => {
        const { reasons, input, type, report } = await mount();
        await type("degrees-1", "40");
        await report("hm-move-point", { point: 1, minute: 435, celsius: undefined });
        expect(input("degrees-1").value).toBe("40");
        expect(reasons.at(-1)).toBe(en["panel.point.not_degrees"]);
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
        { block: 1, point: 0, unasked: true },
        { block: 1, point: 1 },
      ]);
      expect(weeks).toEqual([]);
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, findAll, leaveField, maybe, settled } from "../../test/dom.ts";
import "./hm-week-presets.ts";
import { deepActive } from "./modal.ts";
import type { PanelEvents } from "./panel-events.ts";
import { addPoint, movePoint, removePoint, setValue, weekOf } from "./week.ts";
import type { DraftWeek } from "./week.ts";

const en = DICTIONARIES.en;

const WEEK = weekOf([
  {
    days: "weekdays",
    temperature: { "00:00": "eco", "06:30": "comfort", "09:00": "eco", "17:00": "comfort" },
  },
  { days: "weekend", temperature: { "00:00": "eco", "08:00": 18.5 } },
]);

const day = (temperature: Readonly<Record<string, "eco" | "comfort" | "boost" | number>>) =>
  weekOf([{ days: "all", temperature }]);

afterEach(() => {
  document.body.replaceChildren();
});

type Element = HTMLElementTagNameMap["hm-week-presets"];

/** The editor under a parent that takes its changes and selection, as the page does. */
async function mount(over: Partial<Element> = {}) {
  const element = document.createElement("hm-week-presets");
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
  const advanced: PanelEvents["hm-show-advanced"][] = [];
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
  element.addEventListener("hm-show-advanced", ({ detail }) => advanced.push(detail));
  element.addEventListener("hm-typing-text", ({ detail }) => typing.push(detail.typing));
  element.addEventListener("hm-invalid-text", ({ detail }) => reasons.push(detail.reason));
  document.body.append(element);
  await settled(element);
  const input = (name: "from" | "to") => find(element, `input.${name}`) as HTMLInputElement;
  const half = async (name: "from" | "to", text: string) => {
    input(name).focus();
    input(name).value = text;
    input(name).dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await settled(element);
  };
  return {
    element,
    weeks,
    selected,
    advanced,
    reasons,
    typing,
    input,
    /** Types a text without leaving the field. */
    half,
    type: async (name: "from" | "to", text: string) => {
      await half(name, text);
      leaveField(input(name));
      await settled(element);
    },
    click: async (selector: string) => {
      find(element, selector).click();
      await settled(element);
    },
    button: (selector: string) => find(element, selector) as HTMLButtonElement,
    choose: async (value: string) => {
      const select = find(element, "select.preset") as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await settled(element);
    },
  };
}

const slot = (block: number, point: number) =>
  `button.slot[data-block="${String(block)}"][data-point="${String(point)}"]`;
const options = (element: Element) => findAll(element, "select.preset option").map(deepText);

describe("hm-week-presets", () => {
  describe("render", () => {
    describe("With Mon–Fri and Sat–Sun", () => {
      it("shows one bar for each, every slot named with its days, times and preset", async () => {
        const { element } = await mount();
        expect(findAll(element, ".bar")).toHaveLength(2);
        expect(findAll(element, ".days").map(deepText)).toEqual(["Mon–Fri", "Sat–Sun"]);
        expect(
          findAll(element, ".slot").map((button) => button.getAttribute("aria-label")),
        ).toEqual([
          "Mon–Fri, 00:00–06:30, Eco",
          "Mon–Fri, 06:30–09:00, Comfort",
          "Mon–Fri, 09:00–17:00, Eco",
          "Mon–Fri, 17:00–24:00, Comfort",
          "Sat–Sun, 00:00–08:00, Eco",
          "Sat–Sun, 08:00–24:00, Custom 18.5 °C",
        ]);
      });
    });

    describe("With a free temperature", () => {
      it("shows Custom and the value", async () => {
        const { element } = await mount({ block: 1, point: 1 });
        expect(deepText(find(element, slot(1, 1)))).toBe("Custom 18.5 °C");
        expect((find(element, "select.preset") as HTMLSelectElement).value).toBe("");
        expect(options(element)).toEqual([
          "Custom 18.5 °C",
          "Comfort 20.0 °C",
          "Eco 17.0 °C",
          "Frost 7.0 °C",
        ]);
      });
    });

    describe("With Boost in a slot, and without (S4)", () => {
      it("offers it only for the slot that has it", async () => {
        const { element, click } = await mount({ week: day({ "00:00": "eco", "07:00": "boost" }) });
        expect(options(element)).toEqual(["Comfort 20.0 °C", "Eco 17.0 °C", "Frost 7.0 °C"]);
        await click(slot(0, 1));
        expect(options(element)).toContain("Boost 24.0 °C");
      });
    });

    describe("With the preset temperatures not known", () => {
      it("names the presets alone", async () => {
        const { element } = await mount({ presets: undefined });
        expect(options(element)).toEqual(["Comfort", "Eco", "Frost"]);
      });
    });
  });

  describe("the selected slot", () => {
    describe("With the first and the last slot of a day", () => {
      it('keeps the first "from" and the last "to" fixed', async () => {
        const { input, click } = await mount();
        expect([input("from").value, input("from").disabled]).toEqual(["00:00", true]);
        expect(input("to").disabled).toBe(false);
        await click(slot(0, 3));
        expect([input("to").value, input("to").disabled]).toEqual(["24:00", true]);
        expect(input("from").disabled).toBe(false);
      });
    });

    describe('With "to" typed as 09:30', () => {
      it("moves the next slot's start to 09:30", async () => {
        const { weeks, type, input } = await mount({ point: 1 });
        await type("to", "09:30");
        expect(weeks).toEqual([movePoint(WEEK, 0, 2, 570)]);
        expect(input("to").value).toBe("09:30");
      });
    });

    describe('With "from" typed as 7.05 and Enter', () => {
      it("moves the slot's own start to 07:05", async () => {
        const { weeks, half, input, element } = await mount({ point: 1 });
        await half("from", " 7.05");
        expect(weeks).toEqual([]);
        input("from").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        await settled(element);
        expect(weeks).toEqual([movePoint(WEEK, 0, 1, 425)]);
        expect(input("from").value).toBe("07:05");
      });
    });

    describe('With "from" typed before the previous slot\'s start', () => {
      it("keeps the text, says why, changes nothing and reports it", async () => {
        const { element, weeks, reasons, type, input } = await mount({ point: 2 });
        await type("from", "06:00");
        const reason = "Type a time from 06:31 to 16:59, so that the slots stay in order.";
        expect(input("from").value).toBe("06:00");
        expect(input("from").getAttribute("aria-invalid")).toBe("true");
        expect(deepText(find(element, ".field-error"))).toBe(reason);
        expect(weeks).toEqual([]);
        expect(reasons.at(-1)).toBe(reason);
      });
    });

    describe("With a text that is no time, then a valid one", () => {
      it("says why, and then reports that there is none", async () => {
        const { element, weeks, reasons, type } = await mount({ point: 1 });
        await type("to", "9:3");
        expect(reasons.at(-1)).toBe(en["panel.slot.not_time"]);
        expect(weeks).toEqual([]);
        await type("to", "10:00");
        expect(reasons.at(-1)).toBeUndefined();
        expect(maybe(element, ".field-error")).toBeUndefined();
        expect(weeks).toEqual([movePoint(WEEK, 0, 2, 600)]);
      });
    });

    describe("With a time typed, typed back, and typed and taken", () => {
      it("reports whether a field holds a text that the week does not", async () => {
        const { typing, half, type } = await mount({ point: 1 });
        await half("to", "09:3");
        expect(typing.at(-1)).toBe(true);
        await half("to", "09:00");
        expect(typing.at(-1)).toBe(false);
        await half("to", "09:30");
        expect(typing.at(-1)).toBe(true);
        await type("to", "09:30");
        expect(typing.at(-1)).toBe(false);
      });
    });

    describe("With takeText called while both times are typed", () => {
      it("takes them, whichever of them has to go first", async () => {
        const { element, weeks, typing, half } = await mount({ point: 1 });
        await half("from", "10:00");
        await half("to", "11:00");
        element.takeText();
        expect(weeks).toEqual([movePoint(movePoint(WEEK, 0, 2, 660), 0, 1, 600)]);
        expect(typing.at(-1)).toBe(false);
      });
    });

    describe("With takeText called and nothing typed", () => {
      it("changes nothing", async () => {
        const { element, weeks } = await mount({ point: 1 });
        element.takeText();
        expect(weeks).toEqual([]);
      });
    });

    describe("With both times invalid and one of them corrected", () => {
      it("still reports the reason of the other", async () => {
        const { reasons, type, input } = await mount({ point: 1 });
        await type("from", "x");
        await type("to", "17:30");
        await type("from", "06:00");
        expect(reasons.at(-1)).toBe(
          "Type a time from 06:01 to 16:59, so that the slots stay in order.",
        );
        expect(input("to").value).toBe("17:30");
      });
    });

    describe('With "to" typed before "from", and then "from" moved earlier', () => {
      it("takes both", async () => {
        const { weeks, reasons, type } = await mount({ point: 1 });
        await type("to", "06:00");
        expect(weeks).toEqual([]);
        await type("from", "05:00");
        expect(weeks.at(-1)).toEqual(movePoint(movePoint(WEEK, 0, 1, 300), 0, 2, 360));
        expect(reasons.at(-1)).toBeUndefined();
      });
    });

    describe("With another language chosen while a text is invalid", () => {
      it("reports the reason in that language", async () => {
        const { element, reasons, type } = await mount({ point: 1 });
        await type("to", "x");
        element.language = "ru";
        await settled(element);
        expect(reasons.at(-1)).toBe(DICTIONARIES.ru["panel.slot.not_time"]);
      });
    });

    describe("With another preset chosen", () => {
      it("sets it, also in place of a free temperature", async () => {
        const { weeks, choose } = await mount({ block: 1, point: 1 });
        await choose("frost");
        expect(weeks).toEqual([setValue(WEEK, 1, 1, { preset: "frost", temperature: undefined })]);
      });
    });

    describe('With "Edit in Advanced" pressed on a free temperature', () => {
      it("reports hm-show-advanced with that point", async () => {
        const { element, advanced, click } = await mount();
        expect(maybe(element, "button.advanced")).toBeUndefined();
        await click(slot(1, 1));
        await click("button.advanced");
        expect(advanced).toEqual([{ block: 1, point: 1 }]);
      });
    });

    describe("With Next pressed on the last slot of a block", () => {
      it("selects the first slot of the next block", async () => {
        const { selected, click } = await mount({ point: 3 });
        await click("button.next");
        expect(selected).toEqual([{ block: 1, point: 0 }]);
        await click("button.previous");
        expect(selected.at(-1)).toEqual({ block: 0, point: 3 });
      });
    });

    describe("With Next pressed up to the week's last slot", () => {
      it("is disabled there, and hands the focus to that slot", async () => {
        const { element, button, click } = await mount({ block: 1, point: 0 });
        button("button.next").focus();
        await click("button.next");
        expect(button("button.next").disabled).toBe(true);
        expect(deepActive(document)).toBe(find(element, slot(1, 1)));
      });
    });
  });

  describe("Add slot", () => {
    describe("With a slot from 09:00 to 17:00", () => {
      it("splits it at 13:00", async () => {
        const { weeks, selected, click } = await mount({ point: 2 });
        await click("button.add");
        expect(weeks).toEqual([
          addPoint(WEEK, 0, 780, { preset: "comfort", temperature: undefined }),
        ]);
        expect(selected).toEqual([{ block: 0, point: 3 }]);
      });
    });

    describe("With a Comfort slot from 06:30 to 09:10", () => {
      it("snaps the middle to 07:45 and adds Eco", async () => {
        const week = day({ "00:00": "eco", "06:30": "comfort", "09:10": "eco" });
        const { weeks, click } = await mount({ week, point: 1 });
        await click("button.add");
        expect(weeks).toEqual([addPoint(week, 0, 465, { preset: "eco", temperature: undefined })]);
      });
    });

    describe("With 6 set points, or a slot of 15 minutes", () => {
      it("is disabled and says why", async () => {
        const full = day({
          "00:00": "eco",
          "04:00": "comfort",
          "08:00": "eco",
          "12:00": "comfort",
          "16:00": "eco",
          "20:00": "comfort",
        });
        const { element, button } = await mount({ week: full });
        expect(button("button.add").disabled).toBe(true);
        expect(deepText(find(element, ".add-hint"))).toBe("Set points in a day: 6 at most.");
        element.week = day({ "00:00": "eco", "09:00": "comfort", "09:15": "eco" });
        element.point = 1;
        await settled(element);
        expect(button("button.add").disabled).toBe(true);
        expect(deepText(find(element, ".add-hint"))).toBe(en["panel.slot.add.short"]);
      });
    });

    describe("With an invalid text", () => {
      it("shows the reason below the button, which so stays under the pointer", async () => {
        const { element, type } = await mount({ point: 2 });
        await type("to", "x");
        const below = find(element, "button.add").compareDocumentPosition(
          find(element, ".field-error"),
        );
        expect(below).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      });

      it("clears it and reports that there is none", async () => {
        const { reasons, type, click, element } = await mount({ point: 2 });
        await type("to", "x");
        await click("button.add");
        expect(reasons.at(-1)).toBeUndefined();
        expect(maybe(element, ".field-error")).toBeUndefined();
      });
    });
  });

  describe("Delete", () => {
    describe("With the only slot of a day", () => {
      it("is disabled", async () => {
        const { button } = await mount({ week: day({ "00:00": "eco" }) });
        expect(button("button.delete").disabled).toBe(true);
      });
    });

    describe("With a middle slot", () => {
      it("lets the one before run on and moves the focus to it", async () => {
        const { element, weeks, selected, click } = await mount({ point: 2 });
        await click("button.delete");
        expect(weeks).toEqual([removePoint(WEEK, 0, 2)]);
        expect(selected).toEqual([{ block: 0, point: 1, unasked: true }]);
        expect(deepActive(document)).toBe(find(element, slot(0, 1)));
      });
    });

    describe("With the first slot and an invalid text", () => {
      it("clears the text and reports that there is none", async () => {
        const { weeks, reasons, type, click, input } = await mount();
        await type("to", "x");
        await click("button.delete");
        expect(weeks).toEqual([removePoint(WEEK, 0, 0)]);
        expect(reasons.at(-1)).toBeUndefined();
        expect(input("to").value).toBe("09:00");
      });
    });
  });

  describe("Split days and Copy a day", () => {
    it("open the dialog for the selected slot's days", async () => {
      const { element, click } = await mount({ block: 1 });
      find(element, "button.split").focus();
      await click("button.split");
      expect(deepText(find(element, "hm-days-dialog", "h2"))).toBe("Split days off Sat–Sun");
      find(element, "hm-days-dialog", "button.close").click();
      await settled(element);
      expect(maybe(element, "hm-days-dialog", "dialog")).toBeUndefined();
      expect(deepActive(document)).toBe(find(element, "button.split"));
      await click("button.copy");
      expect(deepText(find(element, "hm-days-dialog", "h2"))).toBe("Copy Sat–Sun to other days");
    });

    describe("With one day, and with every day, in the block", () => {
      it("are disabled", async () => {
        const single = weekOf([
          { days: ["mon"], temperature: { "00:00": "eco" } },
          { days: ["tue", "wed", "thu", "fri", "sat", "sun"], temperature: { "00:00": "comfort" } },
        ]);
        const { element, button } = await mount({ week: single });
        expect(button("button.split").disabled).toBe(true);
        expect(button("button.copy").disabled).toBe(false);
        element.week = day({ "00:00": "eco" });
        await settled(element);
        expect(button("button.split").disabled).toBe(false);
        expect(button("button.copy").disabled).toBe(true);
      });
    });
  });

  describe("live update (Review Focus 1)", () => {
    describe("With a half-typed time and new properties", () => {
      it("keeps the typed text", async () => {
        const { element, half, input } = await mount({ point: 1 });
        await half("to", "09:3");
        element.week = movePoint(WEEK, 0, 2, 600);
        element.presets = { comfort: 21, eco: 17, frost: 7, boost: 24 };
        await settled(element);
        expect(input("to").value).toBe("09:3");
      });
    });

    describe("With resets changed", () => {
      it("shows the week's time again", async () => {
        const { element, type, input } = await mount({ point: 1 });
        await type("to", "x");
        element.resets += 1;
        await settled(element);
        expect(input("to").value).toBe("09:00");
        expect(maybe(element, ".field-error")).toBeUndefined();
      });
    });

    describe("With the editor locked while a time is half typed", () => {
      it("changes nothing when the field is left", async () => {
        const { element, weeks, half, input } = await mount({ point: 1 });
        await half("to", "09:30");
        element.locked = true;
        await settled(element);
        // happy-dom leaves the focus on a control that is disabled.
        find(element, ".slot").focus();
        input("to").dispatchEvent(new Event("blur"));
        await settled(element);
        expect(weeks).toEqual([]);
        expect(input("to").value).toBe("09:00");
      });
    });
  });

  describe("With the window left while a time is half typed", () => {
    it("takes nothing, as the field keeps the focus, and takes the finished time later", async () => {
      const { element, weeks, half, input } = await mount({ point: 1 });
      input("to").focus();
      await half("to", "09");
      input("to").dispatchEvent(new Event("blur"));
      await settled(element);
      expect(weeks).toEqual([]);
      expect(input("to").value).toBe("09");
      await half("to", "0930");
      leaveField(input("to"));
      await settled(element);
      expect(weeks).toHaveLength(1);
      expect(input("to").value).toBe("09:30");
    });
  });

  describe("leaving the page", () => {
    it("lets go of a typed text and tells the element it was in", async () => {
      const outer = document.createElement("div");
      const root = outer.attachShadow({ mode: "open" });
      document.body.append(outer);
      const heard: boolean[] = [];
      outer.addEventListener("hm-typing-text", ({ detail }) => heard.push(detail.typing));
      const { element, half, input } = await mount({ point: 1 });
      root.append(element);
      await half("to", "09:3");
      expect(heard.at(-1)).toBe(true);
      element.remove();
      expect(heard.at(-1)).toBe(false);
      root.append(element);
      await settled(element);
      expect(input("to").value).toBe("09:00");
    });
  });

  describe("locked", () => {
    it("lets a slot be selected and changes nothing", async () => {
      const { element, weeks, selected, click } = await mount({ locked: true, point: 2 });
      const free = ["slot", "previous", "next"];
      for (const control of findAll(element, "input, select, button")) {
        const { disabled, classList } = control as HTMLButtonElement;
        expect(disabled, control.className).toBe(!free.some((name) => classList.contains(name)));
      }
      await click(slot(1, 1));
      expect(selected).toEqual([{ block: 1, point: 1 }]);
      expect((find(element, "select.preset") as HTMLSelectElement).disabled).toBe(true);
      await click("button.previous");
      expect(selected.at(-1)).toEqual({ block: 1, point: 0 });
      expect(weeks).toEqual([]);
    });
  });
});

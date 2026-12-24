import type { RawSeasonStart, Season } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, findAll, leaveField, maybe, settled } from "../../test/dom.ts";
import "./hm-season-strip.ts";
import { deepActive } from "./modal.ts";
import { dayOf, rawDate } from "./season-dates.ts";
import type { SeasonStarts } from "./season-dates.ts";

const en = DICTIONARIES.en;

const start = (from: string, season: Season): RawSeasonStart => ({ from, season });
/** In the core's order: 1 December is the first of the list and the last of the year. */
const STARTS: SeasonStarts = [
  start("12-01", "winter"),
  start("03-01", "autumn_spring"),
  start("06-01", "summer"),
  start("09-01", "autumn_spring"),
];
const [DECEMBER, MARCH, JUNE, SEPTEMBER] = [0, 1, 2, 3];
const copy = (starts: SeasonStarts): SeasonStarts => starts.map((item) => ({ ...item }));

/** The stubbed strip gives 2 px to a day. */
const PX = 2;
const xOf = (from: string): number => dayOf(from) * PX;

afterEach(() => {
  document.body.replaceChildren();
});

type Element = HTMLElementTagNameMap["hm-season-strip"];

/** The strip under a page that takes its edits, or `ignores` them, as while a save is in flight. */
async function mount(over: Partial<Element> = {}, page = { ignores: false }) {
  const element = document.createElement("hm-season-strip");
  Object.assign(element, { starts: STARTS, today: "12-24", locked: false, language: "en" }, over);
  const edits: SeasonStarts[] = [];
  const typing: boolean[] = [];
  const invalid: (string | undefined)[] = [];
  element.addEventListener("hm-edit-starts", ({ detail }) => {
    edits.push(detail.starts);
    if (!page.ignores) element.starts = detail.starts;
  });
  element.addEventListener("hm-typing-text", ({ detail }) => typing.push(detail.typing));
  element.addEventListener("hm-invalid-text", ({ detail }) => invalid.push(detail.reason));
  document.body.append(element);
  await settled(element);
  // happy-dom selects the second option when a select gets its options; an update puts that right.
  element.requestUpdate();
  await settled(element);
  const strip = maybe(element, ".strip") ?? element;
  strip.getBoundingClientRect = () => new DOMRect(0, 0, 365 * PX, 44);
  const captured: number[] = [];
  strip.setPointerCapture = (id) => {
    captured.push(id);
  };
  const handle = (index: number) => find(element, `.handle[data-start="${String(index)}"]`);
  const row = (index: number) => find(element, `.row[data-start="${String(index)}"]`);
  let pointerType = "mouse";
  const pointer = async (type: string, x: number, on = strip, y = 20, pointerId = 1) => {
    on.dispatchEvent(
      new PointerEvent(type, {
        pointerId,
        pointerType,
        isPrimary: pointerId === 1,
        clientX: x,
        clientY: y,
        bubbles: true,
        composed: true,
      }),
    );
    await settled(element);
  };
  const field = (index: number, name: string): HTMLElement => {
    const found = row(index).querySelector<HTMLElement>(`.${name}`);
    if (found === null) throw new Error(`no ${name}`);
    return found;
  };
  const input = (index: number) => field(index, "day") as HTMLInputElement;
  const select = (index: number, name: "month" | "season") =>
    field(index, name === "month" ? "month-field" : name) as HTMLSelectElement;
  const type = async (index: number, text: string) => {
    input(index).focus();
    input(index).value = text;
    input(index).dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await settled(element);
  };
  const pick = async (index: number, name: "month" | "season", value: string) => {
    select(index, name).focus();
    select(index, name).value = value;
    select(index, name).dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    await settled(element);
  };
  return {
    element,
    edits,
    typing,
    invalid,
    captured,
    handle,
    row,
    field,
    select,
    type,
    pick,
    /** Points with a finger from now on. */
    touch: () => {
      pointerType = "touch";
    },
    pointer,
    press: (index: number, x: number) => pointer("pointerdown", x, handle(index)),
    move: (x: number) => pointer("pointermove", x),
    release: (x: number) => pointer("pointerup", x),
    key: async (index: number, key: string, more: KeyboardEventInit = {}) => {
      handle(index).focus();
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        composed: true,
        cancelable: true,
        ...more,
      });
      handle(index).dispatchEvent(event);
      await settled(element);
      return event;
    },
    leave: async (index: number, name: string) => {
      leaveField(field(index, name));
      await settled(element);
    },
    click: async (button: HTMLElement) => {
      button.focus();
      button.click();
      await settled(element);
    },
    says: (index: number) => handle(index).getAttribute("aria-valuetext"),
    shown: (index: number) => [input(index).value, select(index, "month").value],
    errors: () => findAll(element, ".field-error .reason").map(deepText),
  };
}

const moved = (index: number, from: string): SeasonStarts =>
  STARTS.map((item, n) => (n === index ? { ...item, from } : item));

describe("hm-season-strip", () => {
  describe("render", () => {
    it("names each edge with the season it starts, the one before it and its date", async () => {
      const { handle, says } = await mount();
      const names = [DECEMBER, MARCH, JUNE, SEPTEMBER].map((index) =>
        handle(index).getAttribute("aria-label"),
      );
      expect(names).toEqual([
        "Start of Winter, after Autumn/Spring",
        "Start of Autumn/Spring, after Winter",
        "Start of Summer, after Autumn/Spring",
        "Start of Autumn/Spring, after Summer",
      ]);
      expect(handle(MARCH).getAttribute("role")).toBe("slider");
      expect([DECEMBER, MARCH, JUNE, SEPTEMBER].map(says)).toEqual([
        "1 December",
        "1 March",
        "1 June",
        "1 September",
      ]);
    });

    it("lists the edges and the dates in the order of the year", async () => {
      const { element } = await mount();
      const order = (selector: string) => findAll(element, selector).map((e) => e.dataset.start);
      expect(order(".handle")).toEqual(["1", "2", "3", "0"]);
      expect(order(".row")).toEqual(["1", "2", "3", "0"]);
    });

    it("gives an edge's place within what it can have", async () => {
      const { handle } = await mount();
      const value = (name: string) => Number(handle(MARCH).getAttribute(`aria-value${name}`));
      expect([value("min"), value("now"), value("max")]).toEqual([-30, 59, 150]);
    });

    it("shows today, with 29 February marked on the 28th", async () => {
      const { element } = await mount();
      expect(deepText(find(element, ".today-text"))).toBe("Today: 24 December");
      expect(find(element, ".today").style.left).toBe(`${String((357.5 / 365) * 100)}%`);
      element.today = "02-29";
      await settled(element);
      expect(deepText(find(element, ".today-text"))).toBe("Today: 29 February");
      expect(find(element, ".today").style.left).toBe(`${String((58.5 / 365) * 100)}%`);
      element.today = undefined;
      await settled(element);
      expect(maybe(element, ".today")).toBeUndefined();
    });

    describe("With a season over New Year", () => {
      it("names it once, and cuts it open at both ends of the year", async () => {
        const { element } = await mount();
        const pieces = findAll(element, ".piece");
        expect(pieces.map(deepText)).toEqual([
          "Winter",
          "Autumn/Spring",
          "Summer",
          "Autumn/Spring",
          "",
        ]);
        expect(pieces.map((piece) => piece.classList.contains("winter"))).toEqual([
          true,
          false,
          false,
          false,
          true,
        ]);
        expect(pieces[0]?.classList.contains("from-before")).toBe(true);
        expect(pieces[4]?.classList.contains("goes-on")).toBe(true);
        expect(findAll(element, ".goes-on, .from-before")).toHaveLength(2);
      });
    });

    describe("With a season from 1 January", () => {
      it("cuts no end open", async () => {
        const { element } = await mount({ starts: moved(DECEMBER, "01-01") });
        expect(findAll(element, ".piece")).toHaveLength(4);
        expect(maybe(element, ".goes-on, .from-before")).toBeUndefined();
      });
    });

    describe("With one start", () => {
      it("says that its season lasts all year", async () => {
        const { handle } = await mount({ starts: [start("06-01", "summer")] });
        expect(handle(0).getAttribute("aria-label")).toBe("Start of Summer, which lasts all year");
      });
    });

    describe("In Russian", () => {
      it("shows its dates and months as they stand in a date", async () => {
        const { element, says, select } = await mount({ language: "ru" });
        expect(says(DECEMBER)).toBe("1 декабря");
        expect(deepText(select(DECEMBER, "month")).split(" ").at(-1)).toBe("декабря");
        expect(deepText(find(element, ".today-text"))).toBe("Сегодня: 24 декабря");
      });
    });
  });

  describe("drag", () => {
    describe("With a chosen edge dragged by 10 days", () => {
      it("gives the new date, by whole days", async () => {
        const { element, edits, typing, says, press, move, release } = await mount({
          chosen: MARCH,
        });
        const x = xOf("03-01");
        await press(MARCH, x);
        await move(x + 10.6 * PX);
        expect(says(MARCH)).toBe("12 March");
        expect(deepText(find(element, ".place"))).toBe("12 Mar");
        expect([edits, typing]).toEqual([[], [true]]);
        await release(x + 10.4 * PX);
        expect(edits).toEqual([moved(MARCH, "03-11")]);
        expect(typing).toEqual([true, false]);
        expect(element.chosen).toBe(MARCH);
      });
    });

    describe("With a mouse on an edge that is not chosen", () => {
      it("chooses it and moves it", async () => {
        const { element, edits, captured, handle, press, move, release } = await mount();
        await press(JUNE, xOf("06-01"));
        expect([element.chosen, deepActive(document)]).toEqual([JUNE, handle(JUNE)]);
        expect(captured).toEqual([1]);
        await move(xOf("06-05"));
        await release(xOf("06-05"));
        expect(edits).toEqual([moved(JUNE, "06-05")]);
      });
    });

    describe("Back over New Year", () => {
      it("goes on from 31 December, and stays the same edge", async () => {
        const { element, edits, handle, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        const edge = handle(MARCH);
        await move(-2 * PX);
        await release(-2 * PX);
        expect(edits).toEqual([moved(MARCH, "12-30")]);
        expect(handle(MARCH)).toBe(edge);
        expect([element.chosen, deepActive(document)]).toEqual([MARCH, edge]);
      });
    });

    describe("Past the next edge", () => {
      it("stops one day before it", async () => {
        const { edits, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        await move(xOf("12-20"));
        await release(xOf("12-20"));
        expect(edits).toEqual([moved(MARCH, "05-31")]);
      });
    });

    describe("With a press that barely moves", () => {
      it("only chooses", async () => {
        const { element, edits, typing, press, move, release } = await mount();
        const x = xOf("03-01");
        await press(MARCH, x);
        await move(x + 3);
        await release(x + 3);
        expect([element.chosen, edits, typing]).toEqual([MARCH, [], []]);
      });
    });

    describe("With a finger on an edge that is not chosen", () => {
      it("scrolls, and does not move it", async () => {
        const { element, edits, typing, captured, handle, touch, press, move, release, pointer } =
          await mount({ chosen: JUNE });
        touch();
        expect(getComputedStyle(handle(MARCH)).touchAction).not.toBe("none");
        const x = xOf("03-01");
        await press(MARCH, x);
        await move(x + 40);
        await release(x + 40);
        await press(MARCH, x);
        await pointer("pointercancel", x);
        expect([edits, typing, captured]).toEqual([[], [], []]);
        expect(element.chosen).toBe(JUNE);
      });

      it("a tap chooses it, and then it can be dragged", async () => {
        const { element, edits, handle, touch, press, move, release } = await mount();
        touch();
        const x = xOf("03-01");
        await press(MARCH, x);
        expect(element.chosen).toBeUndefined();
        await release(x + 5);
        expect(element.chosen).toBe(MARCH);
        expect(getComputedStyle(handle(MARCH)).touchAction).toBe("none");
        await press(MARCH, x);
        await move(x + 10 * PX);
        await release(x + 10 * PX);
        expect(edits).toEqual([moved(MARCH, "03-11")]);
      });
    });

    describe("With a state message during a drag", () => {
      it("goes on", async () => {
        const { element, edits, says, press, move, release } = await mount();
        const x = xOf("03-01");
        await press(MARCH, x);
        await move(x + 5 * PX);
        element.starts = copy(STARTS);
        element.today = "12-25";
        await settled(element);
        expect(says(MARCH)).toBe("6 March");
        await move(x + 10 * PX);
        await release(x + 10 * PX);
        expect(edits).toEqual([moved(MARCH, "03-11")]);
        expect(element.chosen).toBe(MARCH);
      });
    });

    describe("With other dates from elsewhere during it", () => {
      it("puts the edge back, chooses none and shows the new dates", async () => {
        const { element, edits, typing, says, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        await move(xOf("03-11"));
        element.starts = moved(MARCH, "04-01");
        await settled(element);
        expect(says(MARCH)).toBe("1 April");
        await move(xOf("03-15"));
        await release(xOf("03-15"));
        expect([edits, typing, element.chosen]).toEqual([[], [true, false], undefined]);
      });
    });

    describe.each([
      ["With Escape", "Escape"],
      ["With a cancelled pointer", "pointercancel"],
      ["With the pointer lost", "lostpointercapture"],
      ["With resets changed", "resets"],
      ["With the text taken for a save", "takeText"],
    ])("%s", (_name, how) => {
      it("puts the edge back", async () => {
        const { element, edits, typing, says, key, pointer, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        await move(xOf("03-11"));
        if (how === "Escape") await key(MARCH, how);
        else if (how === "resets") element.resets += 1;
        else if (how === "takeText") element.takeText();
        else await pointer(how, xOf("03-11"));
        await settled(element);
        expect(says(MARCH)).toBe("1 March");
        await move(xOf("03-15"));
        await release(xOf("03-15"));
        expect([edits, typing]).toEqual([[], [true, false]]);
      });
    });

    describe("With the strip locked during it", () => {
      it("puts the edge back", async () => {
        const { element, edits, typing, says, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        await move(xOf("03-11"));
        element.locked = true;
        await settled(element);
        expect(typing).toEqual([true, false]);
        element.locked = false;
        await settled(element);
        expect(says(MARCH)).toBe("1 March");
        await move(xOf("03-15"));
        await release(xOf("03-15"));
        expect(edits).toEqual([]);
      });
    });

    describe("With the mouse event after a press", () => {
      it("keeps the browser from moving the focus", async () => {
        const { handle } = await mount();
        const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        handle(MARCH).dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      });
    });

    describe("With two edges under the pointer", () => {
      it("takes the nearer one", async () => {
        const { element, press } = await mount({
          starts: [start("03-01", "winter"), start("03-04", "summer")],
        });
        await press(1, xOf("03-01") + 1);
        expect(element.chosen).toBe(0);
      });
    });

    describe("With a second finger", () => {
      it("follows the first one", async () => {
        const { edits, says, handle, pointer, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        await move(xOf("03-11"));
        await pointer("pointerdown", xOf("06-01"), handle(JUNE), 20, 2);
        for (const type of ["pointermove", "pointercancel", "pointerup"]) {
          await pointer(type, xOf("03-20"), undefined, 20, 2);
          expect(says(MARCH), type).toBe("11 March");
        }
        await release(xOf("03-11"));
        expect(edits).toEqual([moved(MARCH, "03-11")]);
      });
    });
  });

  describe("keyboard", () => {
    describe("With the right arrow on an edge", () => {
      it("moves it one day and says the date", async () => {
        const { element, edits, says, handle, key } = await mount();
        const event = await key(MARCH, "ArrowRight");
        expect(event.defaultPrevented).toBe(true);
        expect(edits).toEqual([moved(MARCH, "03-02")]);
        expect(says(MARCH)).toBe("2 March");
        expect([element.chosen, deepActive(document)]).toEqual([MARCH, handle(MARCH)]);
      });
    });

    describe("With the left arrow on 1 January", () => {
      it("goes on to 31 December, and stays on the same edge", async () => {
        const { edits, says, handle, key } = await mount({ starts: moved(MARCH, "01-01") });
        const edge = handle(MARCH);
        await key(MARCH, "ArrowLeft");
        expect(says(MARCH)).toBe("31 December");
        expect(deepActive(document)).toBe(edge);
        await key(MARCH, "ArrowLeft");
        expect(edits.at(-1)).toEqual(moved(MARCH, "12-30"));
        expect(handle(MARCH)).toBe(edge);
      });
    });

    describe("With an arrow towards an edge a day away", () => {
      it("changes nothing", async () => {
        const { edits, key } = await mount({ starts: moved(MARCH, "05-31") });
        await key(MARCH, "ArrowRight");
        expect(edits).toEqual([]);
      });
    });

    describe("With another key, or an arrow with Alt", () => {
      it("leaves it to the browser", async () => {
        const { edits, key } = await mount();
        const events = [await key(MARCH, "Tab"), await key(MARCH, "ArrowLeft", { altKey: true })];
        expect(events.map((event) => event.defaultPrevented)).toEqual([false, false]);
        expect(edits).toEqual([]);
      });
    });
  });

  describe("focus", () => {
    describe("With the focus on an edge or a control of a date", () => {
      it("chooses that edge, and marks its date", async () => {
        const { element, handle, row, field } = await mount();
        handle(JUNE).focus();
        expect(element.chosen).toBe(JUNE);
        field(MARCH, "month-field").focus();
        await settled(element);
        expect(element.chosen).toBe(MARCH);
        expect(row(MARCH).getAttribute("aria-current")).toBe("true");
        expect(row(JUNE).hasAttribute("aria-current")).toBe(false);
      });
    });

    describe("With a start added elsewhere before the edge with the focus", () => {
      it("stays on that edge", async () => {
        const { element, edits, handle, key } = await mount();
        handle(JUNE).focus();
        await settled(element);
        const edge = handle(JUNE);
        element.starts = [...STARTS, start("04-16", "summer")];
        await settled(element);
        expect(handle(JUNE)).toBe(edge);
        expect(deepActive(document)).toBe(edge);
        await key(JUNE, "ArrowRight");
        expect(edits.at(-1)?.[JUNE]?.from).toBe("06-02");
      });
    });

    describe("With a start removed elsewhere before the edge with the focus", () => {
      it("stays on that edge", async () => {
        const { element, edits, handle, key } = await mount();
        handle(JUNE).focus();
        await settled(element);
        const edge = handle(JUNE);
        element.starts = STARTS.filter((_, n) => n !== MARCH);
        await settled(element);
        const now = JUNE - 1;
        expect(handle(now)).toBe(edge);
        expect(deepActive(document)).toBe(edge);
        await key(now, "ArrowRight");
        expect(edits.at(-1)?.[now]).toEqual(start("06-02", "summer"));
      });
    });

    describe("With the edge that has the focus removed elsewhere", () => {
      it("gives the focus to the strip, not to another edge", async () => {
        const { element, handle } = await mount();
        handle(JUNE).focus();
        await settled(element);
        element.starts = STARTS.filter((_, n) => n !== JUNE);
        await settled(element);
        expect(deepActive(document)).toBe(find(element, ".strip"));
        expect(element.chosen).toBeUndefined();
      });
      it("does so for a control of its date too", async () => {
        const { element, edits, type } = await mount();
        await type(JUNE, "7");
        element.starts = STARTS.filter((_, n) => n !== JUNE);
        await settled(element);
        expect(deepActive(document)).toBe(find(element, ".strip"));
        expect(edits).toEqual([]);
      });
    });

    describe("With the dates in another order from elsewhere", () => {
      // The year begins with another start, so that its edge goes past the others.
      const REORDERED = [
        start("06-01", "summer"),
        start("09-01", "autumn_spring"),
        start("12-15", "winter"),
        start("03-01", "autumn_spring"),
        start("01-01", "winter"),
      ];
      it("focuses the same start again, and chooses none", async () => {
        for (const [index, now] of [
          [MARCH, 3],
          [JUNE, 0],
          [SEPTEMBER, 1],
        ] as const) {
          const { element, handle } = await mount();
          handle(index).focus();
          await settled(element);
          element.starts = REORDERED;
          await settled(element);
          expect(deepActive(document)).toBe(handle(now));
          expect(element.chosen).toBeUndefined();
          element.remove();
        }
      });
      it("keeps what is half typed for it, and takes nothing", async () => {
        const { element, edits, type, field, shown } = await mount();
        await type(MARCH, "1");
        await type(MARCH, "12");
        element.starts = REORDERED;
        await settled(element);
        expect(deepActive(document)).toBe(field(3, "day"));
        expect(shown(3)[0]).toBe("12");
        expect(edits).toEqual([]);
      });
    });

    describe("With the focus back as the window returns, after other dates came", () => {
      it("chooses none", async () => {
        const { element, handle } = await mount();
        handle(JUNE).focus();
        await settled(element);
        // The window lost the focus, not the edge.
        handle(JUNE).dispatchEvent(new FocusEvent("blur"));
        element.starts = moved(MARCH, "04-01");
        await settled(element);
        handle(JUNE).dispatchEvent(new FocusEvent("focus"));
        expect(element.chosen).toBeUndefined();
      });
    });
  });

  describe("dates beside it", () => {
    describe("With a day and a month chosen", () => {
      it("gives the same edit as a drag", async () => {
        const { element, edits, typing, type, pick, press, move, release } = await mount();
        await press(MARCH, xOf("03-01"));
        await move(xOf("04-15"));
        await release(xOf("04-15"));
        const byDrag = edits.at(-1);
        element.starts = STARTS;
        await settled(element);
        await type(MARCH, "15");
        expect(typing.at(-1)).toBe(true);
        await pick(MARCH, "month", "4");
        expect(edits).toHaveLength(2);
        expect(edits.at(-1)).toEqual(byDrag);
        expect(typing.at(-1)).toBe(false);
        expect(element.chosen).toBe(MARCH);
      });
    });

    describe("With only a day typed and its field left", () => {
      it("takes it", async () => {
        const { edits, type, leave } = await mount();
        await type(MARCH, " 9 ");
        expect(edits).toEqual([]);
        await leave(MARCH, "day");
        expect(edits).toEqual([moved(MARCH, "03-09")]);
      });
    });

    describe("With Enter in the day", () => {
      it("takes it", async () => {
        const { element, edits, type, field } = await mount();
        await type(MARCH, "9");
        const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true });
        field(MARCH, "day").dispatchEvent(event);
        await settled(element);
        expect(edits).toEqual([moved(MARCH, "03-09")]);
      });
    });

    describe("With 30 February", () => {
      it("keeps the text and says why", async () => {
        const { edits, typing, invalid, field, type, pick, shown, errors } = await mount();
        await type(MARCH, "30");
        await pick(MARCH, "month", "2");
        expect(edits).toEqual([]);
        expect(shown(MARCH)).toEqual(["30", "2"]);
        const reason = "This month has no such day. Type a day from 1 to 28.";
        expect(errors()).toEqual([reason]);
        expect([typing.at(-1), invalid.at(-1)]).toEqual([true, reason]);
        for (const name of ["day", "month-field"]) {
          expect(field(MARCH, name).getAttribute("aria-invalid")).toBe("true");
          expect(field(MARCH, name).getAttribute("aria-describedby")).toBe("date-error-1");
        }
        await type(MARCH, "28");
        await pick(MARCH, "month", "2");
        expect(edits).toEqual([moved(MARCH, "02-28")]);
        expect(errors()).toEqual([]);
        expect([typing.at(-1), invalid.at(-1)]).toEqual([false, undefined]);
      });
    });

    describe("With 29 February", () => {
      it("says that not every year has it", async () => {
        const { type, pick, errors } = await mount();
        await type(MARCH, "29");
        await pick(MARCH, "month", "2");
        expect(errors()).toEqual([en["panel.seasons.leap_day"].replace("{last}", "28")]);
      });
    });

    describe("With a date past a neighbour", () => {
      it("keeps it and says which dates it can have", async () => {
        const { edits, pick, shown, errors } = await mount();
        await pick(MARCH, "month", "7");
        expect(edits).toEqual([]);
        expect(shown(MARCH)).toEqual(["1", "7"]);
        expect(errors()).toEqual([
          "Choose a date from 2 December to 31 May, so that the seasons stay in order.",
        ]);
      });
    });

    describe("With a date over New Year", () => {
      it("takes it", async () => {
        const { edits, type, pick } = await mount();
        await type(MARCH, "20");
        await pick(MARCH, "month", "12");
        expect(edits).toEqual([moved(MARCH, "12-20")]);
      });
    });

    describe("With a state message while a day is half typed", () => {
      it("keeps the text", async () => {
        const { element, shown, type } = await mount();
        await type(MARCH, "1x");
        element.starts = copy(STARTS);
        element.today = "12-25";
        await settled(element);
        expect(shown(MARCH)).toEqual(["1x", "3"]);
      });
    });

    describe("With the window left while a day is half typed", () => {
      it("does not take it", async () => {
        const { element, edits, field, type, shown } = await mount();
        await type(MARCH, "2");
        // The window lost the focus, not the field.
        field(MARCH, "day").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        await settled(element);
        expect(edits).toEqual([]);
        expect(shown(MARCH)).toEqual(["2", "3"]);
      });
    });

    describe("With a day half typed for a date that goes elsewhere", () => {
      it("lets the text go", async () => {
        const { element, edits, typing, shown, type } = await mount();
        await type(MARCH, "2");
        element.starts = moved(MARCH, "04-05");
        await settled(element);
        // The selects are new ones; see `mount`.
        element.requestUpdate();
        await settled(element);
        expect([edits, typing]).toEqual([[], [true, false]]);
        expect(shown(MARCH)).toEqual(["5", "4"]);
      });
    });

    describe("With the strip locked while a text is not taken", () => {
      it("lets the text go, and tells the page", async () => {
        const { element, edits, typing, invalid, errors, pick, shown } = await mount();
        await pick(MARCH, "month", "7");
        expect([typing.at(-1), invalid.at(-1)]).toEqual([true, expect.any(String)]);
        element.locked = true;
        await settled(element);
        expect([typing.at(-1), invalid.at(-1)]).toEqual([false, undefined]);
        element.locked = false;
        await settled(element);
        // The selects are new ones; see `mount`.
        element.requestUpdate();
        await settled(element);
        expect(shown(MARCH)).toEqual(["1", "3"]);
        expect([edits, errors()]).toEqual([[], []]);
      });
    });

    describe("With another language while a date is refused", () => {
      it("tells the reason in it", async () => {
        const { element, invalid, errors, pick } = await mount();
        await pick(MARCH, "month", "7");
        element.language = "ru";
        await settled(element);
        const reason = "Выберите дату от 2 декабря до 31 мая, чтобы сезоны шли по порядку.";
        expect(errors()).toEqual([reason]);
        expect(invalid.at(-1)).toBe(reason);
      });
    });

    describe("With a refused date and room made for it", () => {
      const july = moved(MARCH, "07-01");

      it("takes it once the edge in its way is dragged on", async () => {
        const { edits, typing, invalid, errors, pick, press, move, release } = await mount();
        await pick(MARCH, "month", "7");
        await press(JUNE, xOf("06-01"));
        await move(xOf("08-01"));
        await release(xOf("08-01"));
        expect(edits).toEqual([
          july.map((item, n) => (n === JUNE ? { ...item, from: "08-01" } : item)),
        ]);
        expect(errors()).toEqual([]);
        expect([typing.at(-1), invalid.at(-1)]).toEqual([false, undefined]);
      });

      it("takes it once that edge is moved by an arrow key", async () => {
        const { edits, typing, errors, pick, key } = await mount();
        await pick(MARCH, "month", "6");
        await key(JUNE, "ArrowRight");
        expect(edits).toEqual([
          moved(MARCH, "06-01").map((item, n) => (n === JUNE ? { ...item, from: "06-02" } : item)),
        ]);
        expect([errors(), typing.at(-1)]).toEqual([[], false]);
      });

      it("takes it once the date in its way is removed", async () => {
        const { edits, typing, invalid, errors, field, pick, click } = await mount();
        await pick(MARCH, "month", "7");
        await click(field(JUNE, "remove"));
        expect(edits).toEqual([july.filter((_, n) => n !== JUNE)]);
        expect(errors()).toEqual([]);
        expect([typing.at(-1), invalid.at(-1)]).toEqual([false, undefined]);
      });

      it("takes it once the dates change elsewhere", async () => {
        const { element, edits, typing, pick, shown } = await mount();
        await pick(MARCH, "month", "7");
        const others = STARTS.filter((_, n) => n !== JUNE);
        element.starts = others;
        await settled(element);
        expect(edits).toEqual([july.filter((_, n) => n !== JUNE)]);
        expect([shown(MARCH), typing.at(-1)]).toEqual([["1", "7"], false]);
      });
    });

    describe("With a refused date and its neighbour moved, but not enough", () => {
      it("says which dates it can have now", async () => {
        const { edits, invalid, errors, pick, key } = await mount();
        await pick(MARCH, "month", "7");
        await key(JUNE, "ArrowLeft");
        const reason =
          "Choose a date from 2 December to 30 May, so that the seasons stay in order.";
        expect(errors()).toEqual([reason]);
        expect(invalid.at(-1)).toBe(reason);
        expect(edits).toEqual([moved(JUNE, "05-31")]);
      });
    });

    describe("With a refused date that is typed anew as the dates change elsewhere", () => {
      it("does not take the half typed text", async () => {
        const { element, edits, type, pick, shown } = await mount();
        await type(MARCH, "30");
        await pick(MARCH, "month", "2");
        await type(MARCH, "2");
        element.starts = moved(JUNE, "06-10");
        await settled(element);
        expect(edits).toEqual([]);
        expect(shown(MARCH)).toEqual(["2", "2"]);
      });
    });

    describe("With a refused date discarded as other dates come", () => {
      it("does not take it", async () => {
        const { element, edits, pick, shown } = await mount();
        await pick(MARCH, "month", "7");
        element.resets += 1;
        element.starts = moved(JUNE, "08-01");
        await settled(element);
        expect(edits).toEqual([]);
        expect(shown(MARCH)).toEqual(["1", "3"]);
      });
    });

    describe("With two dates refused", () => {
      it("names the date of each reason", async () => {
        const { element, pick } = await mount();
        await pick(MARCH, "month", "7");
        await pick(SEPTEMBER, "month", "2");
        expect(findAll(element, ".field-error .about").map(deepText)).toEqual([
          "Autumn/Spring from 1 March",
          "Autumn/Spring from 1 September",
        ]);
      });
    });

    describe("With a text that is not taken when a save asks for it", () => {
      it("takes it, and a refused one that fits by now", async () => {
        const { element, edits, type, pick, leave } = await mount();
        // Not before Summer's 1 June, until that moves too.
        await type(MARCH, "10");
        await pick(MARCH, "month", "6");
        expect(edits).toEqual([]);
        await type(JUNE, "20");
        element.takeText();
        await settled(element);
        expect(edits).toEqual([
          STARTS.map((item, n) =>
            n === MARCH
              ? { ...item, from: "06-10" }
              : n === JUNE
                ? { ...item, from: "06-20" }
                : item,
          ),
        ]);
        await leave(JUNE, "day");
        expect(edits).toHaveLength(1);
      });
    });

    describe("With a text that a save asks for as the strip is locked", () => {
      it("does not take it", async () => {
        const { element, edits, type } = await mount();
        await type(MARCH, "10");
        element.locked = true;
        element.takeText();
        await settled(element);
        expect(edits).toEqual([]);
      });
    });

    describe("With resets changed", () => {
      it("shows the date of the starts again", async () => {
        const { element, typing, invalid, shown, errors, type, pick } = await mount();
        await type(MARCH, "30");
        await pick(MARCH, "month", "2");
        element.resets += 1;
        await settled(element);
        expect(shown(MARCH)).toEqual(["1", "3"]);
        expect(errors()).toEqual([]);
        expect([typing.at(-1), invalid.at(-1)]).toEqual([false, undefined]);
      });
    });

    describe("With the element gone from the page", () => {
      it("tells what held it that no text is left", async () => {
        const holder = document.createElement("div");
        document.body.append(holder);
        const root = holder.attachShadow({ mode: "open" });
        const { element, type } = await mount();
        root.append(element);
        const told: boolean[] = [];
        document.body.addEventListener("hm-typing-text", ({ detail }) => told.push(detail.typing), {
          once: true,
        });
        await type(MARCH, "9");
        document.body.addEventListener("hm-typing-text", ({ detail }) => told.push(detail.typing), {
          once: true,
        });
        element.remove();
        expect(told).toEqual([true, false]);
      });
    });

    describe("With a refused date and its edge moved", () => {
      it("lets the text go", async () => {
        const { type, pick, key, errors, shown } = await mount();
        await type(MARCH, "30");
        await pick(MARCH, "month", "2");
        await key(MARCH, "ArrowRight");
        expect(errors()).toEqual([]);
        expect(shown(MARCH)).toEqual(["2", "3"]);
      });
    });

    describe("With another season chosen", () => {
      it("gives that start the season", async () => {
        const { edits, pick } = await mount();
        await pick(JUNE, "season", "winter");
        expect(edits).toEqual([
          STARTS.map((item, n) => (n === JUNE ? { ...item, season: "winter" } : item)),
        ]);
      });
    });

    describe("With each start", () => {
      it("shows its date and season in controls with a name, in a group with one", async () => {
        const { row, field, select, shown } = await mount();
        expect([...shown(MARCH), select(MARCH, "season").value]).toEqual([
          "1",
          "3",
          "autumn_spring",
        ]);
        expect(row(MARCH).getAttribute("role")).toBe("group");
        expect(row(MARCH).getAttribute("aria-label")).toBe("Autumn/Spring from 1 March");
        const names = ["season", "day", "month-field", "remove"].map((name) =>
          field(MARCH, name).getAttribute("aria-label"),
        );
        expect(names).toEqual(["Season", "Day", "Month", "Remove the change of season on 1 March"]);
      });
    });
  });

  describe("add and remove", () => {
    describe("With Add pressed", () => {
      it("adds a start, chooses its edge and gives it the focus", async () => {
        const { element, edits, handle, click } = await mount();
        await click(find(element, ".add"));
        expect(edits).toEqual([[...STARTS, start("04-16", "summer")]]);
        expect([element.chosen, deepActive(document)]).toEqual([4, handle(4)]);
        const rows = findAll(element, ".row").map((item) => item.dataset.start);
        expect(rows).toEqual(["1", "4", "2", "3", "0"]);
      });
    });

    describe("With Remove pressed", () => {
      it("removes that start, chooses none and gives Add the focus", async () => {
        const { element, edits, field, click } = await mount({ chosen: JUNE });
        await click(field(JUNE, "remove"));
        expect(edits).toEqual([STARTS.filter((_, n) => n !== JUNE)]);
        expect(element.chosen).toBeUndefined();
        expect(deepActive(document)).toBe(find(element, ".add"));
      });
    });

    describe("With an Add or a Remove that the page ignores", () => {
      it("keeps the edge that is chosen", async () => {
        const { element, edits, field, click } = await mount({ chosen: MARCH }, { ignores: true });
        await click(find(element, ".add"));
        expect(element.chosen).toBe(MARCH);
        await click(field(JUNE, "remove"));
        expect(edits).toHaveLength(2);
        expect(element.chosen).toBe(JUNE);
      });

      it.each([
        ["a key", "key"],
        ["a press", "press"],
        ["the focus elsewhere", "focus"],
      ])("does not move the focus once %s followed", async (_name, how) => {
        const page = { ignores: true };
        const { element, edits, handle, pointer, click } = await mount({}, page);
        const add = find(element, ".add");
        await click(add);
        if (how === "key") {
          add.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Shift", bubbles: true, composed: true }),
          );
        } else if (how === "press") await pointer("pointerdown", xOf("04-01"));
        else handle(JUNE).focus();
        element.starts = edits[0] ?? [];
        await settled(element);
        expect(handle(4)).toBeDefined();
        expect(deepActive(document)).toBe(how === "focus" ? handle(JUNE) : add);
      });

      it("does not move the focus with a later arrow key", async () => {
        const page = { ignores: true };
        const { element, edits, handle, key, click } = await mount({}, page);
        await click(find(element, ".add"));
        page.ignores = false;
        await key(JUNE, "ArrowRight");
        expect(edits.at(-1)).toEqual(moved(JUNE, "06-02"));
        expect(deepActive(document)).toBe(handle(JUNE));
      });
    });

    describe("With one start left", () => {
      it("cannot remove it, and says so", async () => {
        const { element, field } = await mount({ starts: [start("06-01", "summer")] });
        expect(field(0, "remove").matches(":disabled")).toBe(true);
        expect(deepText(find(element, "#limit"))).toBe(en["panel.seasons.remove.last"]);
      });
    });

    describe("With 24 starts", () => {
      it("cannot add one, and says so", async () => {
        const starts = Array.from({ length: 24 }, (_, n) => start(rawDate(n * 15), "winter"));
        const { element } = await mount({ starts });
        expect(find(element, ".add").matches(":disabled")).toBe(true);
        expect(deepText(find(element, "#limit"))).toBe("Season dates: 24 at most.");
      });
    });
  });

  describe("locked", () => {
    describe("For a family member", () => {
      it("shows the dates as text, with no handles", async () => {
        const { element } = await mount({ locked: true });
        expect(findAll(element, ".dates li").map(deepText)).toEqual([
          "Autumn/Spring from 1 March",
          "Summer from 1 June",
          "Autumn/Spring from 1 September",
          "Winter from 1 December",
        ]);
        expect(findAll(element, ".piece")).toHaveLength(5);
        expect(maybe(element, ".handle, input, select, button, [tabindex]")).toBeUndefined();
        expect(deepText(element)).not.toContain(en["panel.seasons.hint"]);
      });
    });
  });
});

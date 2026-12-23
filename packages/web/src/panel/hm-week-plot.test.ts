import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import "./hm-week-plot.ts";
import { deepActive } from "./modal.ts";
import type { PanelEvents } from "./panel-events.ts";
import { weekOf } from "./week.ts";
import type { DraftWeek } from "./week.ts";

const en = DICTIONARIES.en;
const PRESETS = { comfort: 20, eco: 17, frost: 7, boost: 24 };

type Values = Readonly<Record<string, "eco" | "comfort" | "frost" | number>>;
const day = (temperature: Values): DraftWeek => weekOf([{ days: "all", temperature }]);

/** On its scale of 15 to 23 °C, the stubbed box gives 1 px to a minute and 20 px to a degree. */
const WEEK = day({ "00:00": "eco", "07:00": "comfort", "09:00": "eco", "17:00": 20.5 });
const FULL = day({
  "00:00": "eco",
  "04:00": "comfort",
  "08:00": "eco",
  "12:00": "comfort",
  "16:00": "eco",
  "20:00": "comfort",
});
const BOX = { width: 1440, height: 160 };

afterEach(() => {
  document.body.replaceChildren();
});

type Element = HTMLElementTagNameMap["hm-week-plot"];
type At = readonly [x: number, y: number];

/** The plot under a parent that keeps the selection. */
async function mount(over: Partial<Element> = {}) {
  const element = document.createElement("hm-week-plot");
  Object.assign(
    element,
    {
      week: WEEK,
      presets: PRESETS,
      block: 0,
      point: 0,
      locked: false,
      language: "en",
      resets: 0,
    },
    over,
  );
  const moved: PanelEvents["hm-move-point"][] = [];
  const added: PanelEvents["hm-add-point"][] = [];
  const deleted: PanelEvents["hm-delete-point"][] = [];
  const selected: PanelEvents["hm-select-point"][] = [];
  const typing: boolean[] = [];
  element.addEventListener("hm-move-point", ({ detail }) => moved.push(detail));
  element.addEventListener("hm-add-point", ({ detail }) => added.push(detail));
  element.addEventListener("hm-delete-point", ({ detail }) => deleted.push(detail));
  element.addEventListener("hm-typing-text", ({ detail }) => typing.push(detail.typing));
  element.addEventListener("hm-select-point", ({ detail }) => {
    selected.push(detail);
    element.point = detail.point;
    element.chosen = detail.unasked !== true;
  });
  document.body.append(element);
  await settled(element);
  // Not drawn while the presets are not known.
  const area = maybe(element, ".plot") ?? element;
  area.getBoundingClientRect = () => new DOMRect(0, 0, BOX.width, BOX.height);
  const handle = (point: number) => find(element, `.handle[data-point="${String(point)}"]`);
  let pointerType = "mouse";
  const captured: number[] = [];
  area.setPointerCapture = (id) => {
    captured.push(id);
  };
  const pointer = async (type: string, [clientX, clientY]: At, on = area, pointerId = 1) => {
    on.dispatchEvent(
      new PointerEvent(type, {
        pointerId,
        pointerType,
        isPrimary: pointerId === 1,
        clientX,
        clientY,
        bubbles: true,
        composed: true,
      }),
    );
    await settled(element);
  };
  return {
    element,
    moved,
    added,
    deleted,
    selected,
    typing,
    handle,
    captured,
    /** Points with a finger, or with the mouse again. */
    by: (type: "touch" | "mouse") => {
      pointerType = type;
    },
    pointer,
    press: (point: number, at: At) => pointer("pointerdown", at, handle(point)),
    move: (at: At) => pointer("pointermove", at),
    release: (at: At) => pointer("pointerup", at),
    tap: async (at: At) => {
      await pointer("pointerdown", at);
      await pointer("pointerup", at);
    },
    key: async (point: number, key: string) => {
      handle(point).focus();
      handle(point).dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true }),
      );
      await settled(element);
    },
    says: (point: number) => handle(point).getAttribute("aria-valuetext"),
    ends: () => findAll(element, ".scale").map(deepText),
    note: () => deepText(find(element, ".refused")),
  };
}

describe("hm-week-plot", () => {
  describe("render", () => {
    it("shows a handle for each point, named with its place", async () => {
      const { element, handle, says } = await mount();
      expect(findAll(element, ".handle")).toHaveLength(4);
      expect(handle(3).getAttribute("aria-label")).toBe("Point 4 of 4, Every day");
      expect([0, 1, 2, 3].map(says)).toEqual([
        "00:00, 17.0 °C",
        "07:00, 20.0 °C",
        "09:00, 17.0 °C",
        "17:00, 20.5 °C",
      ]);
    });

    it("shows the Comfort and Eco lines, the scale and the caption (S13)", async () => {
      const { element, ends } = await mount();
      expect(findAll(element, ".line-text").map(deepText)).toEqual(["Comfort 20°", "Eco 17°"]);
      expect(ends()).toEqual(["23°", "15°"]);
      expect(deepText(find(element, ".caption"))).toContain(en["panel.plot.caption"]);
    });

    describe("With the preset temperatures not known", () => {
      it("draws nothing it does not know, and says so", async () => {
        const { element } = await mount({ presets: undefined });
        expect(maybe(element, ".plot")).toBeUndefined();
        expect(deepText(element)).toContain(en["panel.plot.unknown"]);
        element.week = day({ "00:00": 18, "07:00": 20 });
        await settled(element);
        expect(findAll(element, ".handle")).toHaveLength(2);
        expect(maybe(element, ".line-text")).toBeUndefined();
      });
    });
  });

  describe("a drag", () => {
    it("selects the point, holds the page and reports the place on release", async () => {
      const { selected, typing, moved, says, press, move, release } = await mount();
      await press(1, [420, 60]);
      expect(selected).toEqual([{ block: 0, point: 1 }]);
      expect(typing).toEqual([]);
      await move([455, 48]);
      expect(typing).toEqual([true]);
      expect(says(1)).toBe("07:30, 20.5 °C");
      expect(moved).toEqual([]);
      await release([455, 48]);
      expect(moved).toEqual([{ point: 1, minute: 450, celsius: 20.5 }]);
      expect(typing).toEqual([true, false]);
    });

    describe("In time only", () => {
      it("reports no temperature", async () => {
        const { moved, press, move, release } = await mount();
        await press(1, [425, 64]);
        await move([455, 65]);
        await release([455, 65]);
        expect(moved).toEqual([{ point: 1, minute: 450, celsius: undefined }]);
      });
    });

    describe("With a press that barely moves", () => {
      it("only selects", async () => {
        const { typing, moved, press, move, release } = await mount();
        await press(1, [420, 60]);
        await move([422, 61]);
        await release([422, 61]);
        expect([typing, moved]).toEqual([[], []]);
      });
    });

    describe("With a still press while the layout moves under it", () => {
      it("changes nothing, and a drag counts only what the pointer moved", async () => {
        const { element, typing, moved, press, move, release } = await mount();
        const area = find(element, ".plot");
        const shift = (y: number) => {
          area.getBoundingClientRect = () => new DOMRect(0, y, BOX.width, BOX.height);
        };
        await press(1, [420, 60]);
        shift(-60);
        await move([420, 60]);
        await release([420, 60]);
        expect([typing, moved]).toEqual([[], []]);
        shift(0);
        await press(1, [420, 60]);
        shift(-60);
        await move([420, 40]);
        await release([420, 40]);
        expect(moved).toEqual([{ point: 1, minute: 420, celsius: 21 }]);
      });
    });

    describe("Past the next point", () => {
      it("stops at the last 15-minute step before it", async () => {
        const { moved, press, move, release } = await mount();
        await press(1, [420, 60]);
        await move([900, 60]);
        await release([900, 60]);
        expect(moved).toEqual([{ point: 1, minute: 525, celsius: undefined }]);
      });
    });

    describe("On the 00:00 point", () => {
      it("changes only the temperature", async () => {
        const { moved, press, move, release } = await mount();
        await press(0, [0, 120]);
        await move([200, 100]);
        await release([200, 100]);
        expect(moved).toEqual([{ point: 0, minute: 0, celsius: 18 }]);
      });
    });

    describe("Past the top of the scale", () => {
      it("stops at the scale's edge, and the scale is fitted again on release", async () => {
        const { element, moved, ends, press, move, release } = await mount();
        await press(3, [1020, 50]);
        await move([1020, -300]);
        expect(ends()).toEqual(["23°", "15°"]);
        await release([1020, -300]);
        expect(moved).toEqual([{ point: 3, minute: 1020, celsius: 23 }]);
        element.week = day({ "00:00": "eco", "07:00": "comfort", "09:00": "eco", "17:00": 23 });
        await settled(element);
        expect(ends()).toEqual(["24°", "16°"]);
      });
    });

    describe("Up on a scale that ends at 35 °C", () => {
      it("stops at 35 °C", async () => {
        const { moved, ends, press, move, release } = await mount({
          week: day({ "00:00": 34, "07:00": 30 }),
          presets: undefined,
        });
        expect(ends()).toEqual(["35°", "27°"]);
        await press(1, [420, 100]);
        await move([420, -300]);
        await release([420, -300]);
        expect(moved).toEqual([{ point: 1, minute: 420, celsius: 35 }]);
      });
    });

    describe.each([
      ["With Escape", "Escape"],
      ["With a cancelled pointer", "pointercancel"],
      ["With the pointer lost", "lostpointercapture"],
      ["With resets changed", "resets"],
      ["With the editor locked", "locked"],
    ])("%s", (_name, how) => {
      it("puts the point back", async () => {
        const { element, says, moved, typing, key, pointer, press, move, release } = await mount();
        await press(1, [420, 60]);
        await move([455, 20]);
        if (how === "Escape") await key(1, how);
        else if (how === "resets") element.resets += 1;
        else if (how === "locked") element.locked = true;
        else await pointer(how, [455, 20]);
        await settled(element);
        expect(says(1)).toBe("07:00, 20.0 °C");
        expect(typing).toEqual([true, false]);
        await move([500, 20]);
        await release([500, 20]);
        expect(says(1)).toBe("07:00, 20.0 °C");
        expect(moved).toEqual([]);
      });
    });

    describe("With the week replaced elsewhere between the press and the first move", () => {
      it("moves no point of the new week", async () => {
        const { element, moved, typing, press, move, release } = await mount();
        await press(1, [420, 60]);
        // The page chooses no point in a week that came from elsewhere.
        element.week = day({ "00:00": "eco", "05:00": "comfort" });
        element.chosen = false;
        await settled(element);
        await move([455, 20]);
        await release([455, 20]);
        expect(moved).toEqual([]);
        expect(typing).toEqual([]);
      });
    });

    describe("With new properties during it (Review Focus 1)", () => {
      it("goes on from the dragged place with the same scale", async () => {
        const { element, says, ends, moved, press, move, release } = await mount();
        await press(1, [420, 60]);
        await move([455, 40]);
        element.week = day({ "00:00": 30, "06:00": 5 });
        element.presets = { comfort: 30, eco: 5, frost: 5, boost: 30 };
        await settled(element);
        expect(says(1)).toBe("07:30, 21.0 °C");
        expect(ends()).toEqual(["23°", "15°"]);
        await move([470, 20]);
        expect(says(1)).toBe("07:45, 22.0 °C");
        await release([470, 20]);
        expect(moved).toEqual([{ point: 1, minute: 465, celsius: 22 }]);
      });
    });

    describe("With the plot's width changed during it", () => {
      it("reports the place it draws", async () => {
        const { element, says, moved, press, move, release } = await mount();
        await press(3, [1020, 50]);
        await move([1080, 50]);
        find(element, ".plot").getBoundingClientRect = () =>
          new DOMRect(0, 0, BOX.width / 2, BOX.height);
        expect(says(3)).toBe("18:00, 20.5 °C");
        await release([1080, 50]);
        expect(moved).toEqual([{ point: 3, minute: 1080, celsius: undefined }]);
      });
    });

    describe("With a second finger", () => {
      it("follows the first one", async () => {
        const { moved, handle, pointer, press, move, release } = await mount();
        await press(1, [420, 60]);
        await move([455, 60]);
        await pointer("pointerdown", [1020, 50], handle(3), 2);
        await pointer("pointermove", [1100, 50], undefined, 2);
        await pointer("pointerup", [1100, 50], undefined, 2);
        await release([455, 60]);
        expect(moved).toEqual([{ point: 1, minute: 450, celsius: undefined }]);
      });
    });

    describe("With two handles under the finger", () => {
      it("takes the nearer one", async () => {
        const { selected, press } = await mount({
          week: day({ "00:00": 17, "00:15": 17 }),
          point: 1,
        });
        await press(1, [2, 120]);
        expect(selected).toEqual([{ block: 0, point: 0 }]);
      });
    });
  });

  describe("A touch that starts on a point that is not selected (M3)", () => {
    it("scrolls the page and changes nothing", async () => {
      const { element, by, captured, selected, typing, moved, handle, ...on } = await mount();
      by("touch");
      expect(getComputedStyle(handle(1)).touchAction).not.toBe("none");
      await on.press(1, [420, 60]);
      await on.move([420, 90]);
      await on.pointer("pointercancel", [420, 90]);
      await on.press(1, [420, 60]);
      await on.move([500, 60]);
      await on.release([500, 60]);
      expect([captured, selected, typing, moved]).toEqual([[], [], [], []]);
      expect(element.point).toBe(0);
    });

    it("a tap selects the point", async () => {
      const { by, selected, handle, press, release } = await mount();
      by("touch");
      await press(1, [420, 60]);
      expect(selected).toEqual([]);
      await release([423, 62]);
      expect(selected).toEqual([{ block: 0, point: 1 }]);
      expect(getComputedStyle(handle(1)).touchAction).toBe("none");
      expect(deepActive(document)).toBe(handle(1));
    });
  });

  describe("A touch that starts on a selected point that nobody chose", () => {
    it("scrolls the page and changes nothing; a tap chooses it", async () => {
      const { by, captured, selected, moved, handle, ...on } = await mount();
      by("touch");
      expect(getComputedStyle(handle(0)).touchAction).not.toBe("none");
      await on.press(0, [0, 120]);
      await on.move([0, 60]);
      await on.release([0, 60]);
      expect([captured, selected, moved]).toEqual([[], [], []]);
      await on.press(0, [0, 120]);
      await on.release([0, 120]);
      expect(selected).toEqual([{ block: 0, point: 0 }]);
      expect(getComputedStyle(handle(0)).touchAction).toBe("none");
    });

    it("the focus that the editor gives it does not choose it, nor does the window's return", async () => {
      const { element, selected, handle } = await mount({ point: 1 });
      await element.focusHandle(1);
      expect(deepActive(document)).toBe(handle(1));
      handle(1).dispatchEvent(new FocusEvent("focus"));
      expect(selected).toEqual([]);
      handle(2).focus();
      expect(selected).toEqual([{ block: 0, point: 2 }]);
      element.chosen = false;
      handle(2).dispatchEvent(new FocusEvent("blur"));
      handle(2).dispatchEvent(new FocusEvent("focus"));
      expect(selected).toHaveLength(1);
    });
  });

  describe("A point that got the focus back from elsewhere", () => {
    it("is chosen once the person returns to it", async () => {
      const { element, selected, handle } = await mount({ point: 1 });
      const other = document.createElement("button");
      document.body.append(other);
      await element.focusHandle(1);
      other.focus();
      expect(selected).toEqual([]);
      handle(1).focus();
      expect(selected).toEqual([{ block: 0, point: 1 }]);
    });
  });

  describe("A touch drag of the selected point", () => {
    it("moves it", async () => {
      const { by, captured, moved, press, move, release } = await mount({ point: 1, chosen: true });
      by("touch");
      await press(1, [420, 60]);
      expect(captured).toEqual([1]);
      await move([455, 48]);
      await release([455, 48]);
      expect(moved).toEqual([{ point: 1, minute: 450, celsius: 20.5 }]);
    });

    describe("With another point nearer the finger", () => {
      const close = {
        week: day({ "00:00": 17, "07:00": 17, "07:15": 17 }),
        point: 1,
        chosen: true,
      };
      it("still moves the selected one", async () => {
        const { by, moved, press, move, release } = await mount(close);
        by("touch");
        await press(1, [432, 120]);
        await move([402, 120]);
        await release([402, 120]);
        expect(moved).toEqual([{ point: 1, minute: 390, celsius: undefined }]);
      });
      it("a tap selects the nearer one", async () => {
        const { by, selected, press, release } = await mount(close);
        by("touch");
        await press(1, [432, 120]);
        await release([432, 120]);
        expect(selected.at(-1)).toEqual({ block: 0, point: 2 });
      });
    });
  });

  describe("A mouse drag of any point", () => {
    it("moves it, as before", async () => {
      const { by, moved, press, move, release } = await mount();
      by("mouse");
      await press(2, [540, 120]);
      await move([570, 120]);
      await release([570, 120]);
      expect(moved).toEqual([{ point: 2, minute: 570, celsius: undefined }]);
    });
  });

  describe("a tap on free space", () => {
    it("reports a snapped point there", async () => {
      const { added, tap } = await mount();
      await tap([725, 31]);
      expect(added).toEqual([{ minute: 720, celsius: 21.5 }]);
    });

    describe("With the finger moved on, as in scrolling", () => {
      it("adds nothing", async () => {
        const { added, pointer, release } = await mount();
        await pointer("pointerdown", [725, 30]);
        await release([725, 80]);
        await pointer("pointerdown", [725, 30]);
        await pointer("pointercancel", [725, 34]);
        await release([725, 34]);
        expect(added).toEqual([]);
      });
    });

    describe("With 6 points", () => {
      it("adds nothing and says why", async () => {
        const { added, note, tap } = await mount({ week: FULL });
        expect(note()).toBe("");
        await tap([800, 30]);
        expect(added).toEqual([]);
        expect(note()).toBe("Set points in a day: 6 at most.");
      });
    });

    describe("At the time of a point", () => {
      it("adds nothing and says why, until the next press", async () => {
        const { added, note, tap } = await mount();
        await tap([424, 150]);
        expect(added).toEqual([]);
        expect(note()).toBe("There is already a point at 07:00.");
        await tap([725, 30]);
        expect(note()).toBe("");
      });
    });
  });

  describe("keyboard", () => {
    describe("With the right arrow", () => {
      it("moves the point 15 minutes later and says its new place", async () => {
        const { element, moved, says, key } = await mount();
        element.addEventListener("hm-move-point", () => {
          element.week = day({ "00:00": "eco", "07:15": "comfort", "09:00": "eco" });
        });
        await key(1, "ArrowRight");
        expect(moved).toEqual([{ point: 1, minute: 435, celsius: undefined }]);
        expect(says(1)).toBe("07:15, 20.0 °C");
      });
    });

    describe("With the other arrows", () => {
      it("moves it 15 minutes earlier, or by 0.5 °C", async () => {
        const { moved, key } = await mount();
        await key(1, "ArrowLeft");
        await key(1, "ArrowUp");
        await key(1, "ArrowDown");
        expect(moved).toEqual([
          { point: 1, minute: 405, celsius: undefined },
          { point: 1, minute: 420, celsius: 20.5 },
          { point: 1, minute: 420, celsius: 19.5 },
        ]);
      });
    });

    describe("With an arrow that leads nowhere", () => {
      it("reports nothing", async () => {
        const { moved, key } = await mount();
        await key(0, "ArrowRight");
        expect(moved).toEqual([]);
      });
    });

    describe("With Delete", () => {
      it("removes the point, but never the one at 00:00", async () => {
        const { deleted, key } = await mount();
        await key(0, "Delete");
        expect(deleted).toEqual([]);
        await key(2, "Delete");
        expect(deleted).toEqual([{ point: 2 }]);
      });
    });

    describe("With a handle focused", () => {
      it("selects its point", async () => {
        const { selected, handle } = await mount();
        handle(2).focus();
        expect(selected).toEqual([{ block: 0, point: 2 }]);
      });
    });
  });

  describe("focusHandle", () => {
    it("focuses the handle of a point that is still to be drawn", async () => {
      const { element, handle } = await mount({ week: day({ "00:00": 17 }) });
      element.week = WEEK;
      const focused = element.focusHandle(3);
      await settled(element);
      expect(deepActive(document)).toBe(handle(3));
      expect(await focused).toBe(true);
    });

    it("says that there is none when there is no curve", async () => {
      const { element } = await mount({ presets: undefined });
      expect(await element.focusHandle(1)).toBe(false);
    });
  });

  describe("locked", () => {
    it("lets a point be selected and changes nothing", async () => {
      const { selected, moved, added, deleted, typing, handle, key, press, move, release, tap } =
        await mount({ locked: true });
      await press(1, [420, 60]);
      await move([500, 20]);
      await release([500, 20]);
      await tap([725, 30]);
      await key(1, "ArrowRight");
      await key(1, "Delete");
      expect(selected).toEqual([{ block: 0, point: 1 }]);
      expect([moved, added, deleted, typing]).toEqual([[], [], [], []]);
      expect(handle(1).getAttribute("aria-disabled")).toBe("true");
    });
  });
});

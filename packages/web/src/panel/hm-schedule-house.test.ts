import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import "./hm-schedule-house.ts";
import type { PanelEvents } from "./panel-events.ts";
import { scheduleForm } from "./schedule-form.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  document.body.replaceChildren();
});

const FORM = scheduleForm({ id: "work", name: "Work", week: [] });
type House = HTMLElementTagNameMap["hm-schedule-house"];
type Edit = PanelEvents["hm-edit-schedule"];

/** The block on its own; what it reports is put back into it, as the page does. */
async function mount(over: Partial<House> = {}) {
  const element = document.createElement("hm-schedule-house");
  Object.assign(element, {
    houseModes: FORM.houseModes,
    childLock: FORM.childLock,
    house: { away: "eco", vacation: "frost", childLock: "off" },
    locked: false,
    ...over,
  });
  const edits: Edit[] = [];
  element.addEventListener("hm-edit-schedule", (event) => {
    edits.push(event.detail);
    Object.assign(element, event.detail.fields);
  });
  document.body.append(element);
  await settled(element);
  const select = (name: string) => find(element, `select.${name}`) as HTMLSelectElement;
  const input = () => find(element, "input.away") as HTMLInputElement;
  return {
    element,
    edits,
    select,
    input,
    choose: async (name: string, value: string) => {
      select(name).value = value;
      select(name).dispatchEvent(new Event("change"));
      await settled(element);
    },
    type: async (text: string) => {
      input().value = text;
      input().dispatchEvent(new Event("input"));
      await settled(element);
    },
    leave: async () => {
      input().dispatchEvent(new Event("blur"));
      await settled(element);
    },
  };
}

const chosen = (select: HTMLSelectElement): string =>
  select.selectedOptions[0]?.textContent.trim() ?? "";

describe("hm-schedule-house", () => {
  describe("In Away", () => {
    describe('With "Keep the week"', () => {
      it("reports ignore", async () => {
        const { edits, choose } = await mount();
        await choose("away", "ignore");
        expect(edits.at(-1)).toEqual({
          fields: {
            houseModes: {
              ...FORM.houseModes,
              away: { kind: "ignore", preset: undefined, text: "" },
            },
          },
          typing: false,
        });
      });
    });

    describe('With "A temperature…" and 16,5', () => {
      it("reports 16.5 degrees", async () => {
        const { edits, choose, type, leave, input } = await mount();
        await choose("away", "celsius");
        await type("16,5");
        const degrees = { kind: "celsius", preset: undefined, text: "16.5" };
        expect(edits.at(-1)?.fields.houseModes?.away).toEqual(degrees);
        expect(edits.at(-1)?.typing).toBe(true);
        expect(input().value).toBe("16,5");
        await leave();
        expect(edits.at(-1)?.fields.houseModes?.away).toEqual(degrees);
        expect(edits.at(-1)?.typing).toBe(false);
      });
    });

    describe('With "A temperature…" left empty', () => {
      it("says that a temperature is needed, and Save stays disabled", async () => {
        const { element, choose } = await mount();
        await choose("away", "celsius");
        expect(deepText(find(element, ".field-error"))).toBe(en["panel.schedule.house.needed"]);
        expect(find(element, "input.away").getAttribute("aria-invalid")).toBe("true");
      });
    });

    describe("With a text that is no temperature", () => {
      it.each(["eco", "3.5", "35.5", "16.3", "1e1", "0x10"])("says so for %s", async (text) => {
        const { element, choose, type, leave } = await mount();
        await choose("away", "celsius");
        await type(text);
        await leave();
        expect(deepText(find(element, ".field-error"))).toBe(en["panel.point.not_degrees"]);
      });
    });

    describe("With the house's target known", () => {
      it("names it in the choice to follow the house", async () => {
        const { select } = await mount({
          house: { away: 16.5, vacation: "frost", childLock: "off" },
        });
        expect(chosen(select("away"))).toBe("Follow the house (16.5 °C)");
        expect(chosen(select("vacation"))).toBe("Follow the house (Frost)");
      });
    });

    describe("With another value given from outside", () => {
      it("shows it in the choices", async () => {
        const { element, choose, select, input } = await mount();
        await choose("away", "ignore");
        Object.assign(element, {
          houseModes: {
            ...FORM.houseModes,
            away: { kind: "celsius", preset: undefined, text: "12" },
          },
          childLock: "always",
        });
        await settled(element);
        expect(select("away").value).toBe("celsius");
        expect(input().value).toBe("12");
        expect(select("child-lock").value).toBe("always");
      });
    });

    describe("With Boost", () => {
      it("is offered only where it is set", async () => {
        const offered = (select: HTMLSelectElement) => [...select.options].map((o) => o.value);
        const { select } = await mount({
          houseModes: { ...FORM.houseModes, away: { kind: "preset", preset: "boost", text: "" } },
        });
        expect(offered(select("away"))).toContain("boost");
        expect(offered(select("vacation"))).not.toContain("boost");
      });
    });
  });

  describe("With a temperature still being typed", () => {
    it("keeps the reason back until the field is left", async () => {
      const { element, choose, type, leave, input } = await mount();
      await choose("away", "celsius");
      await type("2");
      expect(maybe(element, ".field-error")).toBeUndefined();
      expect(input().getAttribute("aria-invalid")).toBe("false");
      await leave();
      expect(deepText(find(element, ".field-error"))).toBe(en["panel.point.not_degrees"]);
      expect(input().getAttribute("aria-invalid")).toBe("true");
      await type("3");
      expect(maybe(element, ".field-error")).toBeUndefined();
    });

    it("shows it on Enter", async () => {
      const { element, choose, type, input } = await mount();
      await choose("away", "celsius");
      await type("2");
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await settled(element);
      expect(deepText(find(element, ".field-error"))).toBe(en["panel.point.not_degrees"]);
    });

    it("says at once that a temperature is needed when it is emptied", async () => {
      const { element, choose, type } = await mount();
      await choose("away", "celsius");
      await type("2");
      await type("");
      expect(deepText(find(element, ".field-error"))).toBe(en["panel.schedule.house.needed"]);
    });
  });

  describe("With an emptied field and the choice taken back from outside", () => {
    it("reports nothing when the field is left", async () => {
      const { element, edits, choose, type, leave } = await mount();
      await choose("away", "celsius");
      await type("1");
      await type("");
      Object.assign(element, { houseModes: FORM.houseModes });
      const count = edits.length;
      await leave();
      expect(edits).toHaveLength(count);
    });
  });

  describe("With a refused text that another value replaced", () => {
    it("reports nothing when the field is left again", async () => {
      const { element, edits, choose, type, leave, input } = await mount();
      await choose("away", "celsius");
      await type("eco");
      await leave();
      Object.assign(element, {
        houseModes: { ...FORM.houseModes, away: { kind: "celsius", preset: undefined, text: "9" } },
      });
      await settled(element);
      const count = edits.length;
      await leave();
      expect(edits).toHaveLength(count);
      expect(input().value).toBe("9");
    });
  });

  describe("Child lock", () => {
    describe("With the house value off", () => {
      it("names it in the first choice", async () => {
        const { select, edits, choose } = await mount();
        expect(chosen(select("child-lock"))).toBe("As the house says (Off)");
        await choose("child-lock", "when_away");
        expect(edits.at(-1)).toEqual({ fields: { childLock: "when_away" }, typing: false });
      });
    });

    describe("With when_away in a house with trackers", () => {
      const following = { away: "eco", vacation: "frost", childLock: "when_away" } as const;
      it.each(["en", "ru"] as const)(
        "says under the choice when it opens by itself, tied to it, in %s",
        async (language) => {
          const { element, select } = await mount({
            childLock: "when_away",
            tracked: true,
            language,
          });
          const hint = find(element, ".lock-opens");
          expect(deepText(hint)).toBe(DICTIONARIES[language]["panel.choice.child_lock.opens"]);
          expect(select("child-lock").getAttribute("aria-describedby")).toBe(hint.id);
        },
      );

      it("says so also when the schedule follows the house, which has it", async () => {
        const { element } = await mount({ tracked: true, house: following });
        expect(maybe(element, ".lock-opens")).toBeDefined();
      });

      it("says so to a family member too", async () => {
        const { element } = await mount({ tracked: true, house: following, locked: true });
        expect(maybe(element, ".lock-opens")).toBeDefined();
      });

      it("no longer says so once another policy is chosen", async () => {
        const { element, select, choose } = await mount({ tracked: true, house: following });
        await choose("child-lock", "always");
        expect(maybe(element, ".lock-opens")).toBeUndefined();
        expect(select("child-lock").hasAttribute("aria-describedby")).toBe(false);
      });
    });

    describe("With when_away in a house without trackers", () => {
      it("does not say that it opens, as it never does", async () => {
        const { element } = await mount({ childLock: "when_away", tracked: false });
        expect(maybe(element, ".lock-opens")).toBeUndefined();
      });
    });
  });

  describe("With a room that ignores house modes", () => {
    it("names the room", async () => {
      const { element } = await mount({ ignoring: ["Bath", "Hall"] });
      expect(deepText(find(element, ".ignoring"))).toContain("Bath, Hall");
    });

    it("says nothing when there is none", async () => {
      const { element } = await mount();
      expect(maybe(element, ".ignoring")).toBeUndefined();
    });
  });

  describe("With a family member", () => {
    it("shows the choices locked, without the house's target", async () => {
      const { element, select } = await mount({
        locked: true,
        house: { away: undefined, vacation: undefined, childLock: "off" },
        houseModes: {
          ...FORM.houseModes,
          vacation: { kind: "celsius", preset: undefined, text: "9" },
        },
      });
      for (const name of ["away", "vacation", "child-lock"]) {
        expect(select(name).disabled).toBe(true);
      }
      expect((find(element, "input.vacation") as HTMLInputElement).disabled).toBe(true);
      expect(chosen(select("away"))).toBe("Follow the house");
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { apiError } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { DICTIONARIES } from "../i18n.ts";
import "./hm-push-list.ts";
import type { HmPushList } from "./hm-push-list.ts";
import { deepActive } from "./modal.ts";

const { en } = DICTIONARIES;
const PUSH = "settings.notifications.push";
const [ONE, TWO, THREE] = ["notify.phone_one", "notify.phone_two", "notify.phone_three"];

afterEach(() => {
  document.body.replaceChildren();
});

/** The list as the page gives it, which takes every edit into the form as a page does. */
async function list(over: Partial<HmPushList> = {}) {
  const element = document.createElement("hm-push-list");
  let loads = 0;
  Object.assign(element, {
    services: [ONE, TWO],
    offered: { kind: "loaded", value: [ONE, TWO, THREE] },
    linked: true,
    ...over,
  });
  element.addEventListener("hm-edit-settings", ({ detail }) => {
    element.services = detail.values[PUSH] as readonly string[];
  });
  element.addEventListener("hm-load-notify-services", () => {
    loads += 1;
  });
  document.body.append(element);
  await settled(element);
  return {
    element,
    loads: () => loads,
    press: async (button: HTMLElement) => {
      button.focus();
      button.click();
      await settled(element);
    },
  };
}

const names = (element: Element) => findAll(element, "li .service").map(deepText);
const offers = (element: Element) => findAll(element, "button.offer").map(deepText);

describe("hm-push-list", () => {
  describe("add", () => {
    describe("With services that are not in the list", () => {
      it("offers only these, once asked", async () => {
        const { element, press } = await list();
        expect(offers(element)).toEqual([]);
        await press(find(element, "button.add"));
        expect(find(element, "button.add").getAttribute("aria-expanded")).toBe("true");
        expect(offers(element)).toEqual([THREE]);
      });
      it("adds the chosen one, and gives the focus to its button that removes it", async () => {
        const { element, press } = await list();
        await press(find(element, "button.add"));
        await press(find(element, "button.offer"));
        expect(names(element)).toEqual([ONE, TWO, THREE]);
        expect(offers(element)).toEqual([]);
        expect(deepActive(document)).toBe(findAll(element, "button.remove")[2]);
      });
    });
    describe("With the list open, and the changes discarded", () => {
      it("closes it", async () => {
        const { element, press } = await list();
        await press(find(element, "button.add"));
        expect(offers(element)).toEqual([THREE]);
        element.resets += 1;
        await settled(element);
        expect(offers(element)).toEqual([]);
        expect(find(element, "button.add").getAttribute("aria-expanded")).toBe("false");
      });
    });
    describe("With every service in the list", () => {
      it("says that there is no other", async () => {
        const { element } = await list({ services: [ONE, TWO, THREE] });
        expect(maybe(element, "button.add")).toBeUndefined();
        expect(deepText(element)).toContain(en["panel.push.none_left"]);
      });
    });
  });

  describe("remove", () => {
    describe("With one of two", () => {
      it("removes it, and the focus goes to the one that took its place", async () => {
        const { element, press } = await list();
        const [first] = findAll(element, "button.remove");
        expect(first?.getAttribute("aria-label")).toBe(`Remove ${ONE}`);
        if (first !== undefined) await press(first);
        expect(names(element)).toEqual([TWO]);
        expect(deepActive(document)).toBe(find(element, "button.remove"));
      });
    });
    describe("With the last one", () => {
      it("says that there is none, and the focus goes to Add", async () => {
        const { element, press } = await list({ services: [ONE] });
        await press(find(element, "button.remove"));
        expect(deepText(element)).toContain(en["panel.value.none"]);
        expect(deepActive(document)).toBe(find(element, "button.add"));
      });
    });
  });

  describe("the services of Home Assistant", () => {
    describe("On a visit", () => {
      it("are asked for once", async () => {
        const { element, loads } = await list();
        element.language = "ru";
        await settled(element);
        expect(loads()).toBe(1);
      });
    });
    describe("With the first answer, at once or slow, and the focus nowhere yet", () => {
      it.each([
        ["services to add", { kind: "loaded", value: [ONE, TWO, THREE] }],
        ["no other service", { kind: "loaded", value: [ONE, TWO] }],
        ["a refusal", { kind: "failed", error: apiError("ha_link_missing") }],
      ] as const)("leaves the focus alone (%s)", async (_, answer) => {
        const { element } = await list({ offered: undefined });
        expect(deepActive(document)).toBeUndefined();
        element.offered = { kind: "loading" };
        await settled(element);
        expect(deepActive(document)).toBeUndefined();
        element.offered = answer;
        await settled(element);
        expect(deepActive(document)).toBeUndefined();
      });
    });
    describe("With an answer to “Try again” after the focus went elsewhere", () => {
      it("leaves the focus alone", async () => {
        const offered = { kind: "failed", error: apiError("ha_link_missing") } as const;
        const { element, press } = await list({ offered });
        await press(find(element, "button.again"));
        element.offered = { kind: "loading" };
        await settled(element);
        find(element, "button.again").blur();
        element.offered = { kind: "loaded", value: [THREE] };
        await settled(element);
        expect(deepActive(document)).toBeUndefined();
      });
    });
    describe("While the answer is on its way", () => {
      it("shows the saved ones, calls none missing and offers none", async () => {
        const { element } = await list({ offered: { kind: "loading" } });
        expect(names(element)).toEqual([ONE, TWO]);
        expect(deepText(element)).not.toContain(en["panel.push.missing"]);
        expect(maybe(element, "button.add")).toBeUndefined();
        expect(deepText(element)).toContain(en["panel.picker.loading"]);
      });
    });
    describe("With a refused request", () => {
      const offered = { kind: "failed", error: apiError("admin_only") } as const;
      it("says that none can be added, and why", async () => {
        const { element } = await list({ offered });
        expect(names(element)).toEqual([ONE, TWO]);
        expect(deepText(element)).toContain(
          `${en["panel.push.unavailable"]} ${en["error.admin_only"]}`,
        );
      });
      it("asks again with “Try again”, and keeps the focus in the list", async () => {
        const { element, loads, press } = await list({ offered });
        const again = find(element, "button.again");
        await press(again);
        expect(loads()).toBe(2);
        element.offered = { kind: "loading" };
        await settled(element);
        expect(deepActive(document)).toBe(again);
        expect(again.getAttribute("aria-disabled")).toBe("true");
        expect(deepText(element)).toContain(en["panel.picker.loading"]);
        await press(again);
        expect(loads()).toBe(2);
        element.offered = { kind: "loaded", value: [THREE] };
        await settled(element);
        expect(deepActive(document)).toBe(find(element, "button.add"));
      });
    });
    describe("With a second refusal after “Try again”", () => {
      it("has the same button ready again, still with the focus", async () => {
        const offered = { kind: "failed", error: apiError("ha_link_missing") } as const;
        const { element, loads, press } = await list({ offered });
        const again = find(element, "button.again");
        await press(again);
        element.offered = { kind: "loading" };
        await settled(element);
        element.offered = { ...offered };
        await settled(element);
        expect(deepActive(document)).toBe(again);
        expect(again.getAttribute("aria-disabled")).toBe("false");
        await press(again);
        expect(loads()).toBe(3);
      });
    });
    describe("When the Home Assistant link is back after a failure", () => {
      it("asks again by itself", async () => {
        const { element, loads } = await list({
          offered: { kind: "failed", error: apiError("ha_link_missing") },
          linked: false,
        });
        element.linked = true;
        await settled(element);
        expect(loads()).toBe(2);
      });
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { stateView } from "../../test/builders.ts";
import { find, findAll, maybe, settled } from "../../test/dom.ts";
import "./hm-admin-menu.ts";
import type { HmAdminMenu } from "./hm-admin-menu.ts";
import { deepActive } from "./modal.ts";

afterEach(() => {
  document.body.replaceChildren();
});

async function openMenu(): Promise<HmAdminMenu> {
  const menu = document.createElement("hm-admin-menu");
  menu.state = stateView();
  menu.language = "en";
  document.body.append(menu);
  await settled(menu);
  find(menu, "button.gear").click();
  await settled(menu);
  return menu;
}

describe("hm-admin-menu", () => {
  describe("House settings", () => {
    it("is first, and links to #/settings", async () => {
      const first = findAll(await openMenu(), ".menu > *")[0];
      expect(first?.getAttribute("href")).toBe("#/settings");
      expect(first?.textContent.trim()).toBe(DICTIONARIES.en["panel.settings.title"]);
    });
    it("closes the menu once chosen", async () => {
      const menu = await openMenu();
      find(menu, "a.settings").click();
      await settled(menu);
      expect(maybe(menu, ".menu")).toBeUndefined();
    });
  });

  describe("Download diagnostics", () => {
    // Ruling F11: a plain link with `download`, not a client call.
    it("links to api/diagnostics with the download attribute", async () => {
      const link = find(await openMenu(), "a.diagnostics") as HTMLAnchorElement;
      expect(link.getAttribute("href")).toBe("api/diagnostics");
      expect(link.hasAttribute("download")).toBe(true);
    });
  });

  describe("Classic page", () => {
    it("links to classic.html", async () => {
      const link = find(await openMenu(), "a.classic") as HTMLAnchorElement;
      expect(link.getAttribute("href")).toBe("classic.html");
    });
  });

  describe("Escape or a tap outside", () => {
    it("closes the menu, focus returns to its button", async () => {
      const menu = await openMenu();
      const isOpen = (): boolean => maybe(menu, ".menu") !== undefined;
      find(menu, "button.editor").focus();
      find(menu, "button.editor").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
      );
      await settled(menu);
      expect(isOpen()).toBe(false);
      expect(deepActive(document)).toBe(find(menu, "button.gear"));

      find(menu, "button.gear").click();
      await settled(menu);
      find(menu, "button.editor").focus();
      document.body.click();
      await settled(menu);
      expect(isOpen()).toBe(false);
      expect(deepActive(document)).toBe(find(menu, "button.gear"));
    });
    it("a tap on another control keeps that control's focus", async () => {
      const menu = await openMenu();
      const other = document.createElement("button");
      document.body.append(other);
      other.focus();
      other.click();
      await settled(menu);
      expect(maybe(menu, ".menu")).toBeUndefined();
      expect(deepActive(document)).toBe(other);
    });
  });

  describe("markup", () => {
    it("is a plain disclosure: aria-expanded, no role=menu", async () => {
      const menu = await openMenu();
      const gear = find(menu, "button.gear");
      expect(gear.getAttribute("aria-expanded")).toBe("true");
      expect(gear.hasAttribute("aria-haspopup")).toBe(false);
      expect(findAll(menu, '[role="menu"], [role="menuitem"]')).toEqual([]);
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { stateView } from "../../test/builders.ts";
import { find, settled } from "../../test/dom.ts";
import "./hm-admin-menu.ts";
import type { HmAdminMenu } from "./hm-admin-menu.ts";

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
});

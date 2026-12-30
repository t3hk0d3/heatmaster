import { describe, expect, it } from "vitest";
import { haLanguage } from "./page-deps.ts";

/** A page inside another one, whose document has the language `lang`. */
const inside = (lang: string): Pick<Window, "parent"> => {
  const around = document.implementation.createHTMLDocument();
  around.documentElement.lang = lang;
  return { parent: { document: around } as unknown as Window };
};

describe("haLanguage", () => {
  describe("Inside Home Assistant's page", () => {
    it("returns that page's language", () => {
      expect(haLanguage(inside("ru"))).toBe("ru");
    });
    it("returns undefined when that page names none", () => {
      expect(haLanguage(inside(""))).toBeUndefined();
    });
  });

  describe("Opened by itself", () => {
    it("returns undefined", () => {
      expect(haLanguage(window)).toBeUndefined();
    });
  });

  describe("Inside a page of another origin", () => {
    it("returns undefined", () => {
      const parent = Object.defineProperty({}, "document", {
        get: () => {
          throw new DOMException("blocked", "SecurityError");
        },
      });
      expect(haLanguage({ parent: parent as Window })).toBeUndefined();
    });
  });
});

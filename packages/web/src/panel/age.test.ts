import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { formatAge } from "./age.ts";

const en = DICTIONARIES.en;
const NOW = Date.UTC(2026, 11, 17, 12);
const MINUTE = 60_000;

describe("age", () => {
  describe("formatAge", () => {
    describe("With 30 s ago", () => {
      it("says just now", () => {
        expect(formatAge(NOW - 30_000, NOW, "en")).toBe(en["panel.age.now"]);
      });
    });

    describe("With a time after now", () => {
      it("says just now", () => {
        expect(formatAge(NOW + MINUTE, NOW, "en")).toBe(en["panel.age.now"]);
      });
    });

    describe("With 4 min ago", () => {
      it("gives minutes", () => {
        expect(formatAge(NOW - 4 * MINUTE, NOW, "en")).toBe(
          en["panel.age.minutes"].replace("{n}", "4"),
        );
      });
    });

    describe("With 3 h ago", () => {
      it("gives hours", () => {
        expect(formatAge(NOW - 180 * MINUTE, NOW, "en")).toBe(
          en["panel.age.hours"].replace("{n}", "3"),
        );
      });
    });

    describe("With 3 days ago", () => {
      it("gives days", () => {
        expect(formatAge(NOW - 3 * 24 * 60 * MINUTE, NOW, "en")).toBe(
          en["panel.age.days"].replace("{n}", "3"),
        );
      });
    });
  });
});

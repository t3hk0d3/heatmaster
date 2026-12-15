import { LANGUAGES } from "@heatmaster/core";
import type { ProblemKind } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { TEXTS } from "./texts.ts";

describe("texts", () => {
  describe("TEXTS", () => {
    describe("With each language in LANGUAGES", () => {
      it("has a notice entry for every ProblemKind", () => {
        const kinds = Object.keys(TEXTS.en.notices).sort();
        for (const language of LANGUAGES) {
          const notices: Readonly<Record<ProblemKind, unknown>> = TEXTS[language].notices;
          expect(Object.keys(notices).sort(), language).toEqual(kinds);
        }
      });

      it("has a non-empty houseNetworkName, away title and away message", () => {
        for (const language of LANGUAGES) {
          const texts = TEXTS[language];
          expect(texts.houseNetworkName, language).not.toBe("");
          expect(texts.away.title, language).not.toBe("");
          expect(texts.away.message, language).not.toBe("");
        }
      });
    });

    describe("With windowNotice for each language and each afterLimit", () => {
      it("gives a title and message that name the room", () => {
        for (const language of LANGUAGES) {
          for (const afterLimit of ["heat", "stay"] as const) {
            const notice = TEXTS[language].windowNotice("Cabinet", 90 * 60_000, afterLimit);
            expect(notice.title, `${language} ${afterLimit}`).toContain("Cabinet");
            expect(notice.message, `${language} ${afterLimit}`).toContain("Cabinet");
          }
        }
      });
    });
  });
});

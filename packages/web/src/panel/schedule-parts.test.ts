import type { RawSchedule } from "@heatmaster/core";
import { render } from "lit";
import { describe, expect, it, vi } from "vitest";
import type { Language } from "../i18n.ts";
import { deepText, find } from "../../test/dom.ts";
import { WORK } from "../../test/schedule-panel.ts";
import type { ScheduleField } from "./schedule-edit.ts";
import { scheduleForm } from "./schedule-form.ts";
import { partNotes } from "./schedule-parts.ts";

/** What the question about a part says of the other person's value. */
function theirs(field: ScheduleField, over: Partial<RawSchedule>, language: Language): string {
  const root = document.createElement("div");
  const conflict = [{ field, theirs: scheduleForm({ ...WORK, ...over }), parts: [] }];
  const answer = { useTheirs: vi.fn(), keepMine: vi.fn() };
  render(partNotes(undefined, conflict, answer, language), root);
  return deepText(find(root, ".theirs")).replace(/^[^:]*: /, "");
}

describe("schedule-parts", () => {
  describe("partNotes", () => {
    describe("With Away or Vacation changed elsewhere", () => {
      it.each([
        [undefined, "follow the house", "как весь дом"],
        ["ignore", "keep the week", "держать неделю"],
        ["frost", "Frost", "Защита от мороза"],
        [12, "12.0 °C", "12,0 °C"],
      ] as const)("shows %s in words", (value, en, ru) => {
        for (const mode of ["away", "vacation"] as const) {
          const over = value === undefined ? {} : { house_modes: { [mode]: value } };
          expect(theirs(mode, over, "en")).toBe(en);
          expect(theirs(mode, over, "ru")).toBe(ru);
        }
      });
    });
    describe("With the child lock changed elsewhere", () => {
      it.each([
        [undefined, "the house's value", "как для дома"],
        ["off", "Off", "Выкл."],
        ["always", "Always", "Всегда"],
      ] as const)("shows %s in words", (value, en, ru) => {
        const over = value === undefined ? {} : { child_lock: value };
        expect(theirs("child_lock", over, "en")).toBe(en);
        expect(theirs("child_lock", over, "ru")).toBe(ru);
      });
    });
  });
});

import type { StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { scheduleView, stateView } from "../../test/builders.ts";
import type { ScheduleAction } from "./panel-events.ts";
import { savedText } from "./saved-text.ts";
import type { PanelSnapshot } from "./store.ts";

const en = DICTIONARIES.en;

const snapshot = (over: Partial<StateView> = {}): PanelSnapshot => ({
  state: stateView({ schedules: [scheduleView({ id: "work", name: "Work" })], ...over }),
  me: { role: "admin" },
  status: "live",
  language: "en",
  roomsView: "cards",
  nowMs: 0,
  startError: undefined,
  errors: new Map(),
  entities: new Map(),
  areas: undefined,
});

const saved = { kind: "schedule", scheduleId: "work" } as const;

describe("saved-text", () => {
  describe("savedText", () => {
    describe("With a saved schedule", () => {
      it("names the schedule", () => {
        expect(savedText(saved, snapshot())).toBe("Saved · schedule “Work”");
      });
    });
    describe("With a new, renamed, duplicated, assigned, default or deleted schedule", () => {
      it.each([
        ["new", "Saved · new schedule “Guests”"],
        ["rename", "Saved · schedule renamed to “Guests”"],
        ["duplicate", "Saved · copy “Guests”"],
        ["assign", "Saved · rooms of schedule “Guests”"],
        ["default", "Saved · “Guests” as the default schedule"],
        ["delete", "Saved · schedule “Guests” deleted"],
      ] as const)("says which was done, with the schedule's name (%s)", (action, text) => {
        // The state of that moment may not hold the schedule yet, or no longer.
        const done = { kind: "schedule_action", action, name: "Guests" } as const;
        expect(savedText(done, snapshot())).toBe(text);
      });
      it("says that nothing was sent yet only when valves get something", () => {
        const unsent = (action: ScheduleAction) =>
          savedText({ kind: "schedule_action", action, name: "Guests" }, snapshot({ held: true }));
        expect(unsent("assign")).toContain(en["panel.saved.unsent"]);
        expect(unsent("default")).toContain(en["panel.saved.unsent"]);
        expect(unsent("rename")).not.toContain(en["panel.saved.unsent"]);
        expect(unsent("delete")).not.toContain(en["panel.saved.unsent"]);
      });
    });
    describe("With writes held or the transport down", () => {
      it("says that it is saved and not sent yet", () => {
        for (const over of [{ held: true }, { links: { z2m: false } }]) {
          const text = savedText(saved, snapshot(over));
          expect(text).toContain("Saved · schedule “Work”");
          expect(text).toContain(en["panel.saved.unsent"]);
        }
      });
    });
  });
});

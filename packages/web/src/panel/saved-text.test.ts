import type { StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { scheduleView, stateView } from "../../test/builders.ts";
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
  notifyServices: undefined,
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
        const done = { kind: "schedule_action", action, name: "Guests", moved: false } as const;
        expect(savedText(done, snapshot())).toBe(text);
      });
      it("says that nothing was sent yet only when a room moved", () => {
        const text = (moved: boolean) =>
          savedText(
            { kind: "schedule_action", action: "default", name: "Guests", moved },
            snapshot({ held: true }),
          );
        expect(text(true)).toContain(en["panel.saved.unsent"]);
        expect(text(false)).not.toContain(en["panel.saved.unsent"]);
      });
    });
    describe("With a season, or either settings page", () => {
      it.each([
        [{ kind: "season", season: "winter" }, "Saved · Season: Winter"],
        [{ kind: "season", season: "auto" }, "Saved · Season: Auto"],
        [{ kind: "modes" }, "Saved · Seasons and modes"],
        [{ kind: "house_settings" }, "Saved · House settings"],
      ] as const)("names it (%o)", (done, text) => {
        expect(savedText(done, snapshot())).toBe(text);
      });
    });
    describe("With a range by hand cleared", () => {
      it("does not say that no vacation is planned, as the calendar may plan one", () => {
        expect(savedText({ kind: "vacation_cleared" }, snapshot())).toBe(
          "Saved · vacation dates cleared",
        );
      });
    });
    describe("With an event of the calendar ignored", () => {
      const ignored = (running: boolean) =>
        ({
          kind: "event_ignored",
          event: { title: "Vacation in Rome", from: 0 },
          running,
        }) as const;
      it("says so, without its title", () => {
        expect(savedText(ignored(true), snapshot())).toBe("Saved · calendar event ignored");
      });
      it("says that nothing was sent yet only when its Vacation ran", () => {
        const text = (running: boolean) => savedText(ignored(running), snapshot({ held: true }));
        expect(text(true)).toContain(en["panel.saved.unsent"]);
        expect(text(false)).not.toContain(en["panel.saved.unsent"]);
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

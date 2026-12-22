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
});

const saved = { kind: "schedule", scheduleId: "work" } as const;

describe("saved-text", () => {
  describe("savedText", () => {
    describe("With a saved schedule", () => {
      it("names the schedule", () => {
        expect(savedText(saved, snapshot())).toBe("Saved · schedule “Work”");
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

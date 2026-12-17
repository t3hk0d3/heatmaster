import type { RoomView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { apiError, roomView, stateView, windowSettingsView } from "../../test/builders.ts";
import { choiceRequest, draftDone, roomChoices } from "./room-choices.ts";
import type { ChoiceControl, ChoiceKey } from "./room-choices.ts";

const en = DICTIONARIES.en;
const MINUTE = 60_000;

function control(room: RoomView, key: ChoiceKey): ChoiceControl | undefined {
  return roomChoices(room, stateView({ rooms: [room] }), "en").find((c) => c.key === key);
}

describe("room-choices", () => {
  describe("roomChoices", () => {
    describe("With a room without window settings", () => {
      it("has no window controls", () => {
        const room = roomView();
        const groups = roomChoices(room, stateView({ rooms: [room] }), "en").map((c) => c.group);
        expect(groups).not.toContain("windows");
      });
    });

    describe("With a window limit off the list (45 min)", () => {
      it("offers it as its own option and shows it", () => {
        const limit = control(
          roomView({ windowSettings: windowSettingsView({ limitMs: 45 * MINUTE }) }),
          "window_limit",
        );
        expect(limit?.value).toBe(String(45 * MINUTE));
        expect(limit?.options.map((option) => option.value)).toContain(String(45 * MINUTE));
      });
    });

    describe("With no window limit", () => {
      it("shows none", () => {
        const limit = control(
          roomView({ windowSettings: windowSettingsView({ limitMs: null }) }),
          "window_limit",
        );
        expect(limit?.value).toBe("none");
      });
    });

    describe("With no own child lock and the schedule's always", () => {
      it("labels Default with the schedule's policy", () => {
        const lock = control(
          roomView({ childLock: "always", childLockSource: "schedule" }),
          "child_lock",
        );
        expect(lock?.value).toBe("default");
        expect(lock?.options.find((option) => option.value === "default")?.label).toBe(
          en["panel.choice.child_lock.default.schedule"].replace(
            "{policy}",
            en["panel.choice.child_lock.always"],
          ),
        );
      });
    });
  });

  describe("choiceRequest", () => {
    describe("With window_limit none", () => {
      it("gives a window_limit without limitMs", () => {
        expect(choiceRequest("window_limit", "none")).toEqual({ kind: "window_limit" });
      });
    });

    describe("With window_limit 30 min", () => {
      it("gives its limitMs", () => {
        expect(choiceRequest("window_limit", String(30 * MINUTE))).toEqual({
          kind: "window_limit",
          limitMs: 30 * MINUTE,
        });
      });
    });

    describe("With window_enabled off", () => {
      it("gives on false", () => {
        expect(choiceRequest("window_enabled", "off")).toEqual({
          kind: "window_enabled",
          on: false,
        });
      });
    });

    describe("With child_lock default", () => {
      it("gives policy default", () => {
        expect(choiceRequest("child_lock", "default")).toEqual({
          kind: "child_lock",
          policy: "default",
        });
      });
    });

    describe("With a value that is no option", () => {
      it("gives nothing", () => {
        expect(choiceRequest("override_end", "soon")).toBeUndefined();
      });
    });
  });

  describe("draftDone", () => {
    const before = apiError("store_locked");

    describe("With the house showing the draft's value", () => {
      it("is done", () => {
        expect(draftDone({ value: "work", errorBefore: undefined }, "work", undefined)).toBe(true);
      });
    });

    describe("With a new refusal", () => {
      it("is done", () => {
        expect(
          draftDone({ value: "work", errorBefore: before }, "home", apiError("store_locked")),
        ).toBe(true);
      });
    });

    describe("With the refusal from before and another value shown", () => {
      it("is not done", () => {
        expect(draftDone({ value: "work", errorBefore: before }, "home", before)).toBe(false);
      });
    });

    describe("With the error cleared and another value shown", () => {
      it("is not done", () => {
        expect(draftDone({ value: "work", errorBefore: before }, "home", undefined)).toBe(false);
      });
    });
  });
});

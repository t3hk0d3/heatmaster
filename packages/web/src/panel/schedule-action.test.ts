import type { RawSchedule } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES, translator } from "../i18n.ts";
import type { RawDocument } from "./config-form.ts";
import {
  isFull,
  movedByDefault,
  movedRooms,
  movesFollowers,
  nameIn,
  nameProblem,
  plannedAction,
  roomBox,
} from "./schedule-action.ts";
import type { ActionDraft } from "./schedule-action.ts";
import { scheduleIn } from "./schedule-edit.ts";

const en = DICTIONARIES.en;
const t = translator("en");

const schedule = (id: string, name: string): RawSchedule => ({
  id,
  name,
  week: [{ days: "all", temperature: { "00:00": "eco" } }],
});

/** The attic follows the default (Home), the bath is on Work and the cellar on Old. */
const HOUSE: RawDocument = {
  schedules: [schedule("home", "Home"), schedule("work", "Work"), schedule("old", "Old")],
  default_schedule: "home",
  rooms: { bath: { schedule: "work" }, cellar: { schedule: "old" } },
};
const ROOMS = ["attic", "bath", "cellar"];

const draft = (over: Partial<ActionDraft>): ActionDraft => ({
  action: "new",
  scheduleId: undefined,
  name: "",
  picked: new Map(),
  ...over,
});

/** The planned action, which must be there, with the config it makes of the house. */
function planned(over: Partial<ActionDraft>, config: RawDocument = HOUSE) {
  const plan = plannedAction(config, draft(over), ROOMS);
  if (plan === undefined) throw new Error("nothing is planned");
  return { ...plan, after: plan.edit.change(config) };
}

const many = (count: number): RawDocument => ({
  schedules: Array.from({ length: count }, (_, i) => schedule(`s${String(i)}`, `S${String(i)}`)),
});

describe("schedule-action", () => {
  describe("nameIn", () => {
    it("gives the id of a schedule that is not there", () => {
      expect(nameIn(HOUSE, "work")).toBe("Work");
      expect(nameIn(HOUSE, "gone")).toBe("gone");
    });
  });

  describe("isFull", () => {
    it("is true from 64 schedules on", () => {
      expect(isFull(many(63))).toBe(false);
      expect(isFull(many(64))).toBe(true);
    });
  });

  describe("nameProblem", () => {
    describe("With a name that may be saved", () => {
      it.each([
        ["an empty one", ""],
        ["a free one", "Guests"],
        ["exactly 64 characters", "é".repeat(64)],
        ["64 characters of two code units", "🏠".repeat(64)],
      ])("gives none (%s)", (_what, name) => {
        expect(nameProblem(HOUSE, draft({ name }), t)).toBeUndefined();
      });
    });

    describe("With a name the server refuses", () => {
      it.each([
        ["65 characters", "é".repeat(65)],
        ["a control character", "Gue\u0007sts"],
      ])("says what a name may be (%s)", (_what, name) => {
        expect(nameProblem(HOUSE, draft({ name }), t)).toBe(
          en["panel.schedule_dialog.name_invalid"],
        );
      });
    });

    describe("With the name of another schedule in other letter case", () => {
      it("names that schedule", () => {
        expect(nameProblem(HOUSE, draft({ name: " wORK " }), t)).toContain("“Work”");
      });
    });

    describe("With its own name in other letter case", () => {
      it("gives none for a rename, and names it for a copy", () => {
        const own = { scheduleId: "work", name: "WORK" };
        expect(nameProblem(HOUSE, draft({ action: "rename", ...own }), t)).toBeUndefined();
        expect(nameProblem(HOUSE, draft({ action: "duplicate", ...own }), t)).toContain("“Work”");
      });
    });
  });

  describe("roomBox", () => {
    it("is on for a room of the schedule, until the person changed it", () => {
      expect(roomBox(HOUSE, "work", "bath", new Map())).toEqual({
        saved: true,
        locked: false,
        on: true,
      });
      expect(roomBox(HOUSE, "work", "bath", new Map([["bath", false]])).on).toBe(false);
    });

    it("stays on for a room of the default schedule", () => {
      expect(roomBox(HOUSE, "home", "attic", new Map([["attic", false]]))).toEqual({
        saved: true,
        locked: true,
        on: true,
      });
    });
  });

  describe("movedRooms", () => {
    it("gives the rooms whose schedule differs, also through the default", () => {
      const after = { ...HOUSE, default_schedule: "old", rooms: { bath: { schedule: "home" } } };
      expect(movedRooms(HOUSE, after, ROOMS)).toEqual(["attic", "bath"]);
    });
  });

  describe("movedByDefault", () => {
    it("gives the rooms that follow the default", () => {
      expect(movedByDefault(HOUSE, "work", ROOMS)).toEqual(["attic"]);
    });
  });

  describe("movesFollowers", () => {
    it("is true for Make default and for the house's first schedule only", () => {
      expect(movesFollowers(HOUSE, "default")).toBe(true);
      expect(movesFollowers({}, "new")).toBe(true);
      expect(movesFollowers(HOUSE, "new")).toBe(false);
      expect(movesFollowers(HOUSE, "assign")).toBe(false);
    });
  });

  describe("plannedAction", () => {
    describe("new", () => {
      it("adds it under a free id and leaves the default as it is", () => {
        const { id, after } = planned({ name: " Work! " });
        expect(id).toBe("work-b");
        expect(scheduleIn(after, id)?.name).toBe("Work!");
        expect(after.default_schedule).toBe("home");
      });

      it("makes the house's first one the default", () => {
        const { after } = planned({ name: "Everyday" }, {});
        expect(after.default_schedule).toBe("everyday");
      });

      it("plans nothing without a name", () => {
        expect(plannedAction(HOUSE, draft({ name: "  " }), ROOMS)).toBeUndefined();
      });
    });

    describe("duplicate", () => {
      it("adds a copy under a free id", () => {
        const { id, after } = planned({ action: "duplicate", scheduleId: "work", name: "Two" });
        expect(scheduleIn(after, id)).toEqual({ ...schedule("work", "Work"), id, name: "Two" });
      });
    });

    describe("With nothing to confirm", () => {
      it.each([
        ["a 65th schedule", many(64), { name: "Guests" }],
        ["a copy of one that is gone", HOUSE, { action: "duplicate", scheduleId: "x", name: "X" }],
        [
          "a new name for one that is gone",
          HOUSE,
          { action: "rename", scheduleId: "x", name: "X" },
        ],
        ["the default made the default", HOUSE, { action: "default", scheduleId: "home" }],
        ["one that is gone made the default", HOUSE, { action: "default", scheduleId: "x" }],
        ["one in use deleted", HOUSE, { action: "delete", scheduleId: "old" }],
        ["one that is gone deleted", HOUSE, { action: "delete", scheduleId: "x" }],
      ] as const)("plans nothing (%s)", (_what, config, over) => {
        expect(plannedAction(config, draft(over), ROOMS)).toBeUndefined();
      });
    });

    describe("rename", () => {
      it("changes the name", () => {
        const { after } = planned({ action: "rename", scheduleId: "work", name: "Office " });
        expect(nameIn(after, "work")).toBe("Office");
      });

      it("plans nothing for the name it has", () => {
        const same = draft({ action: "rename", scheduleId: "work", name: "Work" });
        expect(plannedAction(HOUSE, same, ROOMS)).toBeUndefined();
      });
    });

    describe("assign", () => {
      it("names and moves only the rooms the person changed", () => {
        const { edit, after } = planned({
          action: "assign",
          scheduleId: "work",
          picked: new Map([["cellar", true]]),
        });
        expect(movedRooms(HOUSE, after, ROOMS)).toEqual(["cellar"]);
        expect(edit.paths).toContainEqual(["rooms", "cellar", "schedule"]);
        expect(edit.paths).not.toContainEqual(["rooms", "attic", "schedule"]);
      });

      it("plans nothing while every box stands as in the config", () => {
        const same = draft({
          action: "assign",
          scheduleId: "work",
          picked: new Map([["bath", true]]),
        });
        expect(plannedAction(HOUSE, same, ROOMS)).toBeUndefined();
      });
    });

    describe("default", () => {
      it("names every room of the house and both schedules' names", () => {
        const { edit, after } = planned({ action: "default", scheduleId: "work" });
        expect(after.default_schedule).toBe("work");
        for (const roomId of ROOMS) {
          expect(edit.paths).toContainEqual(["rooms", roomId, "schedule"]);
        }
        expect(edit.paths).toContainEqual(["schedules", "home", "name"]);
        expect(edit.paths).toContainEqual(["schedules", "work", "name"]);
      });
    });

    describe("delete", () => {
      it("changes nothing in a config that has it in use", () => {
        const { edit } = planned({ action: "delete", scheduleId: "old" }, { ...HOUSE, rooms: {} });
        expect(edit.change(HOUSE)).toBe(HOUSE);
        expect(scheduleIn(edit.change({ ...HOUSE, rooms: {} }), "old")).toBeUndefined();
      });
    });
  });
});

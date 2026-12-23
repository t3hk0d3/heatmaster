import { fc, test as fcTest } from "@fast-check/vitest";
import type { Weekday } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { changedFields, fieldParts, partValue, roomForm, takeField } from "./config-form.ts";
import type { RoomForm } from "./config-form.ts";
import { lastSave, openQuestions, rebase, stillOnTheirWay } from "./draft-outcome.ts";
import type { SentForm } from "./draft-outcome.ts";
import {
  scheduleFields,
  schedulePartValue,
  scheduleParts,
  takeScheduleField,
} from "./schedule-edit.ts";
import { scheduleForm } from "./schedule-form.ts";
import type { ScheduleForm } from "./schedule-form.ts";
import { WEEKDAYS, dayPlan, splitDays, weekOf, weekToRaw } from "./week.ts";
import type { DraftWeek } from "./week.ts";

const ROOM = { changed: changedFields, take: takeField, split: fieldParts, value: partValue };
const SCHEDULE = {
  changed: scheduleFields,
  take: takeScheduleField,
  split: scheduleParts,
  value: schedulePartValue,
};

/** A plan of the day: warm from this hour on. */
const from = (hour: number) => ({ "00:00": "eco", [`0${String(hour)}:00`]: "comfort" }) as const;
const PLAN = from(7);

/** A week with these hours from Monday on, and the last one on the days left. */
const week = (...hours: readonly number[]): DraftWeek =>
  weekOf(
    weekToRaw(
      WEEKDAYS.flatMap((day, i) =>
        weekOf([{ days: [day], temperature: from(hours[i] ?? hours.at(-1) ?? 7) }] as const),
      ),
    ),
  );

const FORM = scheduleForm({ id: "work", name: "Work", week: [{ days: "all", temperature: PLAN }] });
const schedule = (over: Partial<ScheduleForm>): ScheduleForm => ({ ...FORM, ...over });
const inWinter = (winter: ScheduleForm["seasons"]["winter"]): ScheduleForm =>
  schedule({ seasons: { ...FORM.seasons, winter } });
const OFF = { kind: "off", week: undefined } as const;

const EMPTY = roomForm({}, "living");
const room = (presets: Partial<RoomForm["presets"]>, over: Partial<RoomForm> = {}): RoomForm => ({
  ...EMPTY,
  ...over,
  presets: { ...EMPTY.presets, ...presets },
});

/** Two people's changes since `base`, with no save on its way. */
const mergeSchedules = (base: ScheduleForm, draft: ScheduleForm, theirs: ScheduleForm) =>
  rebase(SCHEDULE, { base, draft, theirs, revision: 4, sent: [] });
const mergeRooms = (base: RoomForm, draft: RoomForm, theirs: RoomForm) =>
  rebase(ROOM, { base, draft, theirs, revision: 4, sent: [] });

/** A save made on revision 3, whose config had the form `EMPTY`. */
const sentRoom = (form: RoomForm): SentForm<RoomForm> => ({
  revision: 3,
  from: EMPTY,
  form,
  discarded: false,
});

describe("draft-outcome", () => {
  describe("rebase", () => {
    describe("With different days changed by each side", () => {
      it("has both changes and no day in question", () => {
        const { draft, conflict } = mergeSchedules(
          FORM,
          schedule({ week: week(7, 7, 7, 7, 7, 9) }),
          schedule({ week: week(5, 5, 5, 5, 5, 7) }),
        );
        expect(draft.week).toEqual(week(5, 5, 5, 5, 5, 9));
        expect(conflict).toEqual([]);
      });
    });

    describe("With one day changed by both to different plans", () => {
      it("names that day, and keeps the other changes of both sides", () => {
        const { draft, conflict } = mergeSchedules(
          FORM,
          schedule({ week: week(5, 7, 7, 7, 7, 5, 7) }),
          schedule({ week: week(9, 9, 7) }),
        );
        expect(conflict.map(({ field, parts }) => [field, parts])).toEqual([["week", ["mon"]]]);
        expect(draft.week).toEqual(week(5, 9, 7, 7, 7, 5, 7));
      });
    });

    describe("With one day changed by both to the same plan", () => {
      it("has it, with no day in question", () => {
        const both = schedule({ week: week(5, 7) });
        expect(mergeSchedules(FORM, both, both)).toEqual({
          draft: both,
          conflict: [],
          outcome: { kind: "saved", revision: 4 },
        });
      });
    });

    describe("With days split or joined by one side and no plan changed", () => {
      const split = schedule({ week: splitDays(FORM.week, 0, ["fri"]) });
      const theirs = schedule({ week: week(5, 5, 5, 5, 5, 7) });
      it.each([
        ["split here", FORM, split],
        ["joined here", split, FORM],
      ] as const)("changes no day (%s)", (_what, base, mine) => {
        const { draft, conflict } = mergeSchedules(base, mine, theirs);
        expect(conflict).toEqual([]);
        expect(weekToRaw(draft.week)).toEqual(weekToRaw(theirs.week));
      });
    });

    describe("For any three weeks (property)", () => {
      const hours = fc.array(fc.integer({ min: 5, max: 7 }), { minLength: 7, maxLength: 7 });
      fcTest.prop([hours, hours, hours])(
        "every day equals one side's, and a day only one side changed equals that side's",
        (b, m, t) => {
          const [base, mine, theirs] = [b, m, t].map((all) => schedule({ week: week(...all) }));
          if (base === undefined || mine === undefined || theirs === undefined) return;
          const { draft, conflict } = mergeSchedules(base, mine, theirs);
          const asked = conflict.flatMap(({ parts }) => parts);
          WEEKDAYS.forEach((day: Weekday, i) => {
            const byMe = m[i] !== b[i];
            const other = byMe && t[i] !== b[i] && m[i] !== t[i];
            expect(dayPlan(draft.week, day)).toBe(dayPlan((byMe ? mine : theirs).week, day));
            expect(asked.includes(day)).toBe(other);
          });
          expect(draft.week.flatMap(({ days }) => days).toSorted()).toEqual(WEEKDAYS.toSorted());
        },
      );
    });

    describe("With a week of its own given to a season by both", () => {
      it("has the days each made differ from the default week, and asks nothing", () => {
        const { draft, conflict } = mergeSchedules(
          FORM,
          inWinter({ kind: "week", week: week(7, 7, 7, 7, 7, 9) }),
          inWinter({ kind: "week", week: week(5, 5, 5, 5, 5, 7) }),
        );
        expect(conflict).toEqual([]);
        expect(draft.seasons.winter.week).toEqual(week(5, 5, 5, 5, 5, 9));
      });
      it("asks for each day that differs when heating was off before", () => {
        const { conflict } = mergeSchedules(
          inWinter(OFF),
          inWinter({ kind: "week", week: week(7, 5) }),
          inWinter({ kind: "week", week: week(5) }),
        );
        expect(conflict.map(({ parts }) => parts)).toEqual([["mon"]]);
      });
    });

    describe("With the season turned off by one and given a week by the other", () => {
      it("asks about the season as a whole", () => {
        const mine = inWinter({ kind: "week", week: week(5) });
        const { draft, conflict } = mergeSchedules(FORM, mine, inWinter(OFF));
        expect(draft).toEqual(mine);
        expect(conflict.map(({ field, parts }) => [field, parts])).toEqual([["winter", []]]);
      });
    });

    describe("With one preset changed by each side", () => {
      it("has both and asks nothing", () => {
        const merged = mergeRooms(EMPTY, room({ comfort: "23" }), room({ eco: "16" }));
        expect(merged.draft).toEqual(room({ comfort: "23", eco: "16" }));
        expect(merged.conflict).toEqual([]);
      });
    });

    describe("With a preset both changed to different values", () => {
      it("keeps this person's, and names that preset alone", () => {
        const theirs = room({ comfort: "19", eco: "16" });
        const merged = mergeRooms(EMPTY, room({ comfort: "23" }), theirs);
        expect(merged.draft).toEqual(room({ comfort: "23", eco: "16" }));
        expect(merged.conflict).toEqual([{ field: "presets", theirs, parts: ["comfort"] }]);
      });
    });

    describe("With only spaces typed in a preset that the other person set", () => {
      it("takes theirs without a question, as no own value was asked for", () => {
        const merged = mergeRooms(
          EMPTY,
          room({ comfort: "22", eco: " " }),
          room({ comfort: "21", eco: "16" }),
        );
        expect(merged.conflict.map(({ parts }) => parts)).toEqual([["comfort"]]);
        expect(merged.draft.presets.eco).toBe("16");
      });
    });

    describe("With a field without parts changed by both", () => {
      it("asks about it as a whole", () => {
        const theirs = room({}, { minC: "17", maxC: "22" });
        const merged = mergeRooms(EMPTY, room({}, { minC: "16", maxC: "22" }), theirs);
        expect(merged.conflict).toEqual([{ field: "limits", theirs, parts: [] }]);
      });
    });

    describe("With a discarded save in force and newer changes", () => {
      const sent = [{ ...sentRoom(room({ eco: "16" })), discarded: true }];
      it("shows the discarded change and does not call it someone else's", () => {
        const theirs = room({ eco: "16" });
        const rebased = rebase(ROOM, {
          base: EMPTY,
          draft: room({ comfort: "23" }),
          theirs,
          revision: 4,
          sent,
        });
        expect(rebased.draft).toEqual(room({ comfort: "23", eco: "16" }));
        expect(rebased.outcome).toEqual({
          kind: "checked",
          last: { extent: "all", discarded: true },
          added: false,
        });
      });
    });

    describe("With a part of the save there and the rest as before", () => {
      it("asks about the rest, which someone has likely changed back", () => {
        const mine = room({ comfort: "23", eco: "16" });
        const theirs = room({ comfort: "23" });
        const { conflict } = rebase(ROOM, {
          base: EMPTY,
          draft: mine,
          theirs,
          revision: 5,
          sent: [sentRoom(mine)],
        });
        expect(conflict).toEqual([{ field: "presets", theirs, parts: ["eco"] }]);
      });
    });

    describe("With what was sent taken back here, and nothing of it there", () => {
      it("says of that save that it is no longer asked for", () => {
        const rebased = rebase(ROOM, {
          base: EMPTY,
          draft: EMPTY,
          theirs: EMPTY,
          revision: 3,
          sent: [sentRoom(room({ eco: "16" }))],
        });
        expect(rebased.outcome).toEqual({
          kind: "checked",
          last: { extent: "none", discarded: true },
          added: false,
        });
      });
    });

    describe("With someone else's change in the place of the save", () => {
      const compared = (draft: RoomForm, sent: RoomForm, theirs: RoomForm) =>
        rebase(ROOM, { base: EMPTY, draft, theirs, revision: 4, sent: [sentRoom(sent)] });
      it("asks nothing of the rest when they made a part of the same change", () => {
        const mine = room({ comfort: "23", eco: "16" });
        expect(compared(mine, mine, room({ comfort: "23" })).conflict).toEqual([]);
      });
      it("takes their value of what was sent and then taken back here", () => {
        const theirs = room({ eco: "15" });
        const merged = compared(room({ comfort: "23" }), room({ eco: "16" }), theirs);
        expect(merged.conflict).toEqual([]);
        expect(merged.draft).toEqual(room({ comfort: "23", eco: "15" }));
      });
    });
  });

  describe("stillOnTheirWay", () => {
    it("keeps a save made on the revision seen, and none made on an older one", () => {
      const save = sentRoom(room({ eco: "16" }));
      expect(stillOnTheirWay([save], 3)).toEqual([save]);
      expect(stillOnTheirWay([save], 4)).toEqual([]);
    });
  });

  describe("lastSave", () => {
    const extents = (theirs: RoomForm, revision: number, ...forms: readonly RoomForm[]) =>
      lastSave(ROOM, { theirs, revision, sent: forms.map((form) => sentRoom(form)) })?.extent;

    describe("With one save", () => {
      const both = room({ comfort: "23", eco: "16" });
      it.each([
        ["all", "it whole", both, 4],
        ["all", "it whole, and others' changes", { ...both, houseModes: "ignore" }, 6],
        ["part", "one of its parts", room({ comfort: "23" }), 5],
        ["none", "nothing of it, on its own revision", EMPTY, 3],
        ["none", "someone else's change in its place", room({}, { houseModes: "ignore" }), 4],
        ["unclear", "nothing of it, with room for it before", EMPTY, 5],
      ] as const)("is %s with %s in the config", (extent, _what, theirs, revision) => {
        expect(extents(theirs, revision, both)).toBe(extent);
      });
    });

    describe("With several saves", () => {
      it("is of the one that is there in full, also when an older one differs as much", () => {
        const older = room({ eco: "16" }, { minC: "15", maxC: "25", overrideMaxH: "4" });
        const newer = room({ comfort: "23" });
        const theirs = room({ comfort: "23", eco: "16" }, { minC: "15", maxC: "25" });
        expect(extents(theirs, 5, older, newer)).toBe("all");
        expect(extents(theirs, 5, newer, older)).toBe("all");
      });
      it("is of one that is there in part before a newer one that is not there", () => {
        const older = room({ comfort: "23", eco: "16" });
        expect(extents(room({ comfort: "23" }), 5, older, room({ boost: "25" }))).toBe("part");
      });
      it("is of the newest of those there in full", () => {
        const older = { ...sentRoom(room({ eco: "16" })), discarded: true };
        const newer = sentRoom(room({ eco: "16" }));
        const last = lastSave(ROOM, {
          theirs: room({ eco: "16" }),
          revision: 4,
          sent: [older, newer],
        });
        expect(last).toEqual({ extent: "all", discarded: false });
      });
    });

    describe("With none", () => {
      it("tells nothing", () => {
        expect(extents(EMPTY, 4)).toBeUndefined();
      });
    });
  });

  describe("openQuestions", () => {
    const theirs = schedule({ week: week(5) });
    const asked = [{ field: "week", theirs, parts: ["mon", "tue"] }] as const;
    const hours = (...all: readonly number[]) => schedule({ week: week(...all) });
    it("drops the parts that have their value", () => {
      expect(openQuestions(SCHEDULE, hours(5, 9), asked)).toEqual([
        { field: "week", theirs, parts: ["tue"] },
      ]);
    });
    it("drops a question whose parts all have it, whatever the other parts are", () => {
      expect(openQuestions(SCHEDULE, hours(5, 5, 9), asked)).toEqual([]);
    });
  });
});

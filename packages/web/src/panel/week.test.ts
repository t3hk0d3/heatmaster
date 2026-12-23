import { fc, test as fcTest } from "@fast-check/vitest";
import type { PresetName, RawWeekBlock, Weekday } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import {
  addPoint,
  copyTo,
  daysText,
  degreesOf,
  degreesText,
  mergeWeeks,
  middleOf,
  movePoint,
  moveRange,
  removePoint,
  sameWeek,
  setValue,
  slots,
  splitDays,
  typedDegrees,
  typedMinute,
  weekOf,
  weekToRaw,
} from "./week.ts";
import type { DraftBlock, DraftPoint, DraftWeek } from "./week.ts";

const ALL: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WORKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
const WEEKEND: readonly Weekday[] = ["sat", "sun"];

const preset = (minute: number, name: PresetName): DraftPoint => ({
  minute,
  preset: name,
  temperature: undefined,
});
const degrees = (minute: number, temperature: number): DraftPoint => ({
  minute,
  preset: undefined,
  temperature,
});

const POINTS = [preset(0, "eco"), preset(390, "comfort"), degrees(540, 18.5)];
const OTHER = [preset(0, "frost")];

const WEEK: DraftWeek = [
  { days: WORKDAYS, points: POINTS },
  { days: WEEKEND, points: OTHER },
];

const DOCUMENT: readonly RawWeekBlock[] = [
  { days: "weekdays", temperature: { "00:00": "eco", "06:30": "comfort", "09:00": 18.5 } },
  { days: "weekend", temperature: { "00:00": "frost" } },
];

const only = (points: readonly DraftPoint[]): DraftWeek => [{ days: ALL, points }];

function blockOf(week: DraftWeek, index: number): DraftBlock {
  const block = week[index];
  if (block === undefined) throw new Error(`no block ${String(index)}`);
  return block;
}

const plans = (week: DraftWeek): readonly (readonly DraftPoint[] | undefined)[] =>
  ALL.map((day) => week.find((block) => block.days.includes(day))?.points);

const anyValue = fc.oneof(
  fc
    .constantFrom<PresetName>("comfort", "eco", "frost", "boost")
    .map((name) => ({ preset: name, temperature: undefined })),
  fc.integer({ min: 8, max: 70 }).map((half) => ({ preset: undefined, temperature: half / 2 })),
);

const anyPoints: fc.Arbitrary<readonly DraftPoint[]> = fc
  .tuple(
    fc.uniqueArray(fc.integer({ min: 1, max: 1439 }), { maxLength: 5 }),
    fc.array(anyValue, { minLength: 6, maxLength: 6 }),
  )
  .map(([minutes, values]) =>
    [0, ...minutes.sort((a, b) => a - b)].map((minute, i) => ({
      minute,
      ...(values[i] ?? { preset: "eco" as const, temperature: undefined }),
    })),
  );

/** Days dealt to up to seven plans, some of which may be equal. */
const anyWeek: fc.Arbitrary<DraftWeek> = fc
  .tuple(
    fc.array(fc.oneof(anyPoints, fc.constant(OTHER)), { minLength: 7, maxLength: 7 }),
    fc.array(fc.integer({ min: 0, max: 6 }), { minLength: 7, maxLength: 7 }),
  )
  .map(([pool, deal]) => {
    const groups = new Map<number, Weekday[]>();
    ALL.forEach((day, i) => {
      const plan = deal[i] ?? 0;
      groups.set(plan, [...(groups.get(plan) ?? []), day]);
    });
    return [...groups].map(([plan, days]) => ({ days, points: pool[plan] ?? OTHER }));
  });

describe("week", () => {
  describe("weekOf / weekToRaw", () => {
    describe("With weekdays and weekend blocks", () => {
      it("round-trips to the same document", () => {
        expect(weekOf(DOCUMENT)).toEqual(WEEK);
        expect(weekToRaw(weekOf(DOCUMENT))).toEqual(DOCUMENT);
      });
    });
    describe("With a split block whose days are still equal", () => {
      it("writes them as one block", () => {
        expect(weekToRaw(splitDays(only(OTHER), 0, ["fri"]))).toEqual([
          { days: "all", temperature: { "00:00": "frost" } },
        ]);
      });
    });
    describe("With days mon, wed and fri equal", () => {
      it("writes them as one block with a list of days", () => {
        const week: DraftWeek = [
          { days: ["mon"], points: OTHER },
          { days: ["tue", "thu", "sat", "sun"], points: POINTS },
          { days: ["wed"], points: OTHER },
          { days: ["fri"], points: OTHER },
        ];
        expect(weekToRaw(week).map((block) => block.days)).toEqual([
          ["mon", "wed", "fri"],
          ["tue", "thu", "sat", "sun"],
        ]);
      });
    });
    describe("For any valid week (property)", () => {
      fcTest.prop([anyWeek])(
        "writes a document that reads back to the same plan for every day",
        (week) => {
          expect(plans(weekOf(weekToRaw(week)))).toEqual(plans(week));
        },
      );
    });
  });

  describe("degreesOf", () => {
    it("gives a preset's temperature, a free one as it is, and none for an unknown preset", () => {
      const presets = { comfort: 20, eco: 17, frost: 7, boost: 24 };
      expect(degreesOf(preset(0, "eco"), presets)).toBe(17);
      expect(degreesOf(degrees(0, 18.5), undefined)).toBe(18.5);
      expect(degreesOf(preset(0, "eco"), undefined)).toBeUndefined();
    });
  });

  describe("degreesText", () => {
    it("writes no needless decimal, and a comma in Russian", () => {
      expect([degreesText(20, "en"), degreesText(20.5, "en"), degreesText(20.5, "ru")]).toEqual([
        "20",
        "20.5",
        "20,5",
      ]);
    });
  });

  describe("typedMinute", () => {
    describe("With a time typed with one hour digit, a point or a comma, and spaces around", () => {
      it("reads it", () => {
        expect(["07:05", "7:05", " 7.05 ", "7,05"].map(typedMinute)).toEqual([425, 425, 425, 425]);
        expect(["0:00", "23:59"].map(typedMinute)).toEqual([0, 1439]);
      });
    });

    describe("With a text that is no time of day", () => {
      it("is undefined", () => {
        const texts = ["", "7", "7:5", "24:00", "12:60", "-1:00", "07:05:00", "noon"];
        expect(texts.map(typedMinute)).toEqual(texts.map(() => undefined));
      });
    });
  });

  describe("typedDegrees", () => {
    describe("With degrees from 4 to 35 in steps of 0.5, a point or a comma, and spaces around", () => {
      it("reads them", () => {
        const texts = ["4", "35", " 16,5 ", "16.50", "16."];
        expect(texts.map(typedDegrees)).toEqual([4, 35, 16.5, 16.5, 16]);
      });
    });

    describe("With a text that is no such temperature", () => {
      it("is undefined", () => {
        const texts = ["", "3.5", "35.5", "16.3", "1e1", "0x10", "+20", "-5", ".5", "eco"];
        expect(texts.map(typedDegrees)).toEqual(texts.map(() => undefined));
      });
    });
  });

  describe("addPoint", () => {
    const five = [0, 60, 120, 180, 240].map((minute) => preset(minute, "eco"));
    const value = { preset: undefined, temperature: 21 };
    describe("With 5 points", () => {
      it("adds the point in order", () => {
        const added = blockOf(addPoint(only(five), 0, 90, value), 0).points;
        expect(added.map((point) => point.minute)).toEqual([0, 60, 90, 120, 180, 240]);
        expect(added[2]).toEqual(degrees(90, 21));
      });
    });
    describe("With 6 points", () => {
      it("returns the week unchanged", () => {
        const week = only([...five, preset(300, "eco")]);
        expect(addPoint(week, 0, 90, value)).toBe(week);
      });
    });
    describe("At a minute that has a point", () => {
      it("returns the week unchanged", () => {
        const week = only(five);
        expect(addPoint(week, 0, 60, value)).toBe(week);
      });
    });
  });

  describe("removePoint", () => {
    describe("With a middle point", () => {
      it("lets the point before it run on", () => {
        const block = blockOf(removePoint(only(POINTS), 0, 1), 0);
        expect(slots(block)).toEqual([
          { point: 0, from: 0, to: 540 },
          { point: 1, from: 540, to: 1440 },
        ]);
        expect(block.points[0]).toEqual(preset(0, "eco"));
      });
    });
    describe("With the first of several points", () => {
      it("makes the next one start at 00:00", () => {
        expect(blockOf(removePoint(only(POINTS), 0, 0), 0).points).toEqual([
          preset(0, "comfort"),
          degrees(540, 18.5),
        ]);
      });
    });
    describe("With the only point", () => {
      it("returns the week unchanged", () => {
        const week = only(OTHER);
        expect(removePoint(week, 0, 0)).toBe(week);
      });
    });
  });

  describe("movePoint", () => {
    describe("Past the next point", () => {
      it("stops one minute before it", () => {
        expect(blockOf(movePoint(only(POINTS), 0, 1, 900), 0).points[1]).toEqual(
          preset(539, "comfort"),
        );
      });
    });
    describe("With the first point", () => {
      it("returns the week unchanged", () => {
        const week = only(POINTS);
        expect(movePoint(week, 0, 0, 60)).toBe(week);
      });
    });
  });

  describe("moveRange", () => {
    const block = { days: ALL, points: POINTS };
    describe("With a middle point", () => {
      it("spans from a minute after the point before it to a minute before the next", () => {
        expect(moveRange(block, 1)).toEqual({ min: 1, max: 539 });
      });
    });
    describe("With the last point", () => {
      it("ends at 23:59", () => {
        expect(moveRange(block, 2)).toEqual({ min: 391, max: 1439 });
      });
    });
    describe("With the first point", () => {
      it("is undefined", () => {
        expect(moveRange(block, 0)).toBeUndefined();
      });
    });
  });

  describe("setValue", () => {
    describe("With a preset on a free point, or degrees on a preset point", () => {
      it("replaces the value and keeps the minute", () => {
        const onFree = setValue(only(POINTS), 0, 2, { preset: "frost", temperature: undefined });
        expect(blockOf(onFree, 0).points[2]).toEqual(preset(540, "frost"));
        const onPreset = setValue(only(POINTS), 0, 1, { preset: undefined, temperature: 22.5 });
        expect(blockOf(onPreset, 0).points[1]).toEqual(degrees(390, 22.5));
      });
    });
    describe("With degrees outside 4 to 35 or off the 0.5 steps", () => {
      it("returns the week unchanged", () => {
        const week = only(POINTS);
        for (const temperature of [3.5, 35.5, 20.2, Number.NaN]) {
          expect(setValue(week, 0, 1, { preset: undefined, temperature })).toBe(week);
        }
      });
    });
  });

  describe("daysText", () => {
    describe("With Mon to Fri, with Mon and Wed, and with all seven", () => {
      it('gives "Mon–Fri", "Mon, Wed" and "Every day", and their Russian forms', () => {
        const days: readonly (readonly Weekday[])[] = [WORKDAYS, ["mon", "wed"], ALL];
        expect(days.map((list) => daysText(list, "en"))).toEqual([
          "Mon–Fri",
          "Mon, Wed",
          "Every day",
        ]);
        expect(days.map((list) => daysText(list, "ru"))).toEqual([
          "Пн–Пт",
          "Пн, Ср",
          "Каждый день",
        ]);
      });
    });
  });

  describe("sameWeek", () => {
    describe("With a split whose days are still equal", () => {
      it("is false against the unsplit week", () => {
        const week = only(OTHER);
        expect(sameWeek(splitDays(week, 0, ["fri"]), week)).toBe(false);
        expect(sameWeek(week, only([...OTHER]))).toBe(true);
      });
    });
  });

  describe("splitDays", () => {
    describe("With Fri split from Mon–Fri", () => {
      it("gives Mon–Thu and Fri the same points", () => {
        expect(splitDays(WEEK, 0, ["fri"])).toEqual([
          { days: ["mon", "tue", "wed", "thu"], points: POINTS },
          { days: ["fri"], points: POINTS },
          { days: WEEKEND, points: OTHER },
        ]);
      });
    });
    describe("With every day of the block, or none", () => {
      it("returns the week unchanged", () => {
        expect(splitDays(WEEK, 0, WORKDAYS)).toBe(WEEK);
        expect(splitDays(WEEK, 0, [])).toBe(WEEK);
      });
    });
    describe("With a day outside the block", () => {
      it("returns the week unchanged", () => {
        expect(splitDays(WEEK, 0, ["fri", "sat"])).toBe(WEEK);
      });
    });
  });

  describe("copyTo", () => {
    describe("With Mon–Fri copied to Sat", () => {
      it("moves Sat into the Mon–Fri block and leaves Sun", () => {
        expect(copyTo(WEEK, 0, ["sat"])).toEqual([
          { days: [...WORKDAYS, "sat"], points: POINTS },
          { days: ["sun"], points: OTHER },
        ]);
      });
    });
    describe("With every day already in the block", () => {
      it("returns the week unchanged", () => {
        expect(copyTo(WEEK, 0, ["mon", "fri"])).toBe(WEEK);
      });
    });
  });

  describe("the merge", () => {
    const A = [preset(0, "eco"), preset(360, "comfort")];
    const B = [preset(0, "eco"), preset(540, "comfort")];

    describe("With different days changed by each side", () => {
      const mine: DraftWeek = [
        { days: WORKDAYS, points: POINTS },
        { days: WEEKEND, points: B },
      ];
      const theirs: DraftWeek = [
        { days: WORKDAYS, points: A },
        { days: WEEKEND, points: OTHER },
      ];
      it("has both changes and no day in question", () => {
        expect(mergeWeeks(WEEK, mine, theirs)).toEqual({
          week: [
            { days: WORKDAYS, points: A },
            { days: WEEKEND, points: B },
          ],
          asked: [],
        });
      });
    });

    describe("With one day changed by both to different plans", () => {
      const mine: DraftWeek = [
        { days: ["mon"], points: A },
        { days: ["tue", "wed", "thu", "fri"], points: POINTS },
        { days: ["sat"], points: A },
        { days: ["sun"], points: OTHER },
      ];
      const theirs: DraftWeek = [
        { days: ["mon", "tue"], points: B },
        { days: ["wed", "thu", "fri"], points: POINTS },
        { days: WEEKEND, points: OTHER },
      ];
      it("names that day, and keeps the other changes of both sides", () => {
        const { week, asked } = mergeWeeks(WEEK, mine, theirs);
        expect(asked).toEqual(["mon"]);
        expect(plans(week)).toEqual([A, B, POINTS, POINTS, POINTS, A, OTHER]);
      });
    });

    describe("With one day changed by both to the same plan", () => {
      it("has it, with no day in question", () => {
        const both: DraftWeek = [
          { days: WORKDAYS, points: POINTS },
          { days: ["sat"], points: A },
          { days: ["sun"], points: OTHER },
        ];
        const { week, asked } = mergeWeeks(WEEK, both, both);
        expect(asked).toEqual([]);
        expect(week).toEqual(both);
      });
    });

    describe("With days split or joined by one side and no plan changed", () => {
      const split = splitDays(WEEK, 0, ["fri"]);
      const theirs: DraftWeek = [
        { days: WORKDAYS, points: A },
        { days: WEEKEND, points: OTHER },
      ];
      it.each([
        ["split here", WEEK, split],
        ["joined here", split, WEEK],
      ] as const)("changes no day (%s)", (_what, base, mine) => {
        const { week, asked } = mergeWeeks(base, mine, theirs);
        expect(asked).toEqual([]);
        expect(plans(week)).toEqual(plans(theirs));
      });
    });

    describe("With no base", () => {
      it("asks about every day that differs", () => {
        expect(mergeWeeks(undefined, only(A), WEEK).asked).toEqual(ALL);
        expect(mergeWeeks(undefined, WEEK, WEEK).asked).toEqual([]);
      });
    });

    describe("For any three weeks (property)", () => {
      /** A base and two weeks that each have some of its days and some of their own. */
      const threeWeeks = fc
        .tuple(anyWeek, anyWeek, anyWeek, fc.array(fc.boolean(), { minLength: 14, maxLength: 14 }))
        .map(([base, one, other, changed]) => {
          const some = (own: DraftWeek, from: number): DraftWeek =>
            ALL.map((day, i) => ({
              days: [day],
              points: plans(changed[from + i] === true ? own : base)[i] ?? OTHER,
            }));
          return [base, some(one, 0), some(other, 7)] as const;
        });
      fcTest.prop([threeWeeks])(
        "every day equals one side's, and a day only one side changed equals that side's",
        ([base, mine, theirs]) => {
          const { week, asked } = mergeWeeks(base, mine, theirs);
          const [b, m, t, merged] = [base, mine, theirs, week].map(plans);
          const text = (days: typeof b, i: number): string => JSON.stringify(days?.[i]);
          ALL.forEach((day, i) => {
            const byMe = text(m, i) !== text(b, i);
            const byThem = text(t, i) !== text(b, i);
            expect(text(merged, i)).toBe(byMe ? text(m, i) : text(t, i));
            expect(asked.includes(day)).toBe(byMe && byThem && text(m, i) !== text(t, i));
          });
        },
      );
      fcTest.prop([threeWeeks])("holds each day once", ([base, mine, theirs]) => {
        const { week } = mergeWeeks(base, mine, theirs);
        expect(week.flatMap((block) => block.days).toSorted()).toEqual(ALL.toSorted());
      });
    });
  });

  describe("middleOf", () => {
    it("halves a slot on a quarter of an hour", () => {
      expect(middleOf({ point: 0, from: 390, to: 550 })).toBe(465);
    });

    it("gives none for a slot too short to split", () => {
      expect(middleOf({ point: 0, from: 540, to: 555 })).toBeUndefined();
    });
  });

  describe("slots", () => {
    describe("With several points", () => {
      it("end where the next begins, the last at 24:00", () => {
        expect(slots({ days: ALL, points: POINTS })).toEqual([
          { point: 0, from: 0, to: 390 },
          { point: 1, from: 390, to: 540 },
          { point: 2, from: 540, to: 1440 },
        ]);
      });
    });
  });
});

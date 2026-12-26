import { fc, test as fcTest } from "@fast-check/vitest";
import {
  MAX_DAY_POINTS,
  PRESET_NAMES,
  SEASONS,
  WEEKDAYS,
  scheduleToRaw,
  seasonSetting,
  validateConfig,
} from "@heatmaster/core";
import type { RawWeekBlock, Schedule } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { translator } from "../../src/i18n.ts";
import type { RawDocument } from "../../src/panel/config-form.ts";
import { isFull, nameProblem } from "../../src/panel/schedule-action.ts";
import { newScheduleId, seasonDefault } from "../../src/panel/schedule-form.ts";
import { timeText, typedDegrees, weekOf, weekToRaw } from "../../src/panel/week.ts";
import { WHOLE, refusedPaths } from "./core-config.ts";

const WEEK: readonly RawWeekBlock[] = [{ days: "all", temperature: { "00:00": "eco" } }];

const schedule = (id: string, name: string, week = WEEK): RawDocument => ({ id, name, week });

/** The whole configuration with these schedules, the first of them the default. */
const withSchedules = (first: RawDocument, ...more: readonly RawDocument[]): RawDocument => ({
  ...WHOLE,
  schedules: [first, ...more],
  default_schedule: first.id,
});

/** The first schedule as the core reads it. */
function readFirst(config: RawDocument): Schedule {
  const [first] = validateConfig(config).schedules;
  if (first === undefined) throw new Error("the core read no schedule");
  return first;
}

const point = fc.oneof(
  fc.constantFrom(...PRESET_NAMES),
  fc.integer({ min: 8, max: 70 }).map((halves) => halves / 2),
);
const temperature = fc
  .tuple(
    point,
    fc.dictionary(fc.integer({ min: 0, max: 1439 }).map(timeText), point, {
      maxKeys: MAX_DAY_POINTS - 1,
    }),
  )
  .map(([midnight, rest]) => ({ ...rest, "00:00": midnight }));
/** A block for the whole week, and others that take days from it. */
const weekBlocks = fc
  .tuple(
    temperature,
    fc.array(
      fc.record({
        days: fc.oneof(
          fc.constantFrom("weekdays" as const, "weekend" as const),
          fc.uniqueArray(fc.constantFrom(...WEEKDAYS), { minLength: 1, maxLength: 3 }),
        ),
        temperature,
      }),
      { maxLength: 3 },
    ),
  )
  .map(([all, blocks]): readonly RawWeekBlock[] => [{ days: "all", temperature: all }, ...blocks])
  // The core refuses a block of which later ones take every day.
  .filter((week) => refusedPaths(withSchedules(schedule("home", "Home", week))).length === 0);

const anyName = fc.oneof(
  fc.string({ unit: "binary", maxLength: 70 }),
  fc
    .array(fc.constantFrom("a", "B", "7", "12", " ", "-", "_", "я", "🏖"), { maxLength: 40 })
    .map((parts) => parts.join("")),
  // At the longest name.
  fc.integer({ min: 63, max: 66 }).map((length) => "🏖".repeat(length)),
);

describe("contract: schedules", () => {
  describe("weekOf / weekToRaw", () => {
    fcTest.prop([weekBlocks])("read and write any week as the core does", (week) => {
      const core = scheduleToRaw(readFirst(withSchedules(schedule("home", "Home", week)))).week;
      expect(weekToRaw(weekOf(week))).toEqual(core);
    });
  });

  describe("typedDegrees", () => {
    fcTest.prop([
      fc.oneof(
        fc.constantFrom(3.5, 4, 35, 35.5),
        fc.integer({ min: 12, max: 148 }).map((quarters) => quarters / 4),
        fc.double({ min: 3, max: 36, noNaN: true }),
      ),
    ])("takes just the temperatures that the core does", (celsius) => {
      const week: readonly RawWeekBlock[] = [{ days: "all", temperature: { "00:00": celsius } }];
      expect(typedDegrees(String(celsius)) !== undefined).toBe(
        refusedPaths(withSchedules(schedule("home", "Home", week))).length === 0,
      );
    });
  });

  describe("seasonDefault", () => {
    it.each(SEASONS)("is what the core takes for a season that is not set (%s)", (season) => {
      const none = readFirst(withSchedules(schedule("home", "Home")));
      expect(seasonDefault(season)).toBe(seasonSetting(none, season).kind);
    });
  });

  describe("newScheduleId", () => {
    fcTest.prop([anyName, fc.integer({ min: 1, max: 30 })])(
      "gives ids that the core accepts, however often a name comes",
      (name, times) => {
        const ids: string[] = [];
        for (let n = 0; n < times; n++) ids.push(newScheduleId(name, ids));
        const [first = "", ...more] = ids.map((id, n) => schedule(id, `Name ${String(n)}`));
        expect(first).not.toBe("");
        if (first !== "") expect(refusedPaths(withSchedules(first, ...more))).toEqual([]);
      },
    );
    it("uses the longest id that the core accepts", () => {
      const id = newScheduleId("a".repeat(64), []);
      expect(refusedPaths(withSchedules(schedule(id, "Home")))).toEqual([]);
      expect(refusedPaths(withSchedules(schedule(`${id}a`, "Home")))).toEqual(["schedules[0].id"]);
    });
  });

  describe("nameProblem", () => {
    const HOME = schedule("home", "Home É");
    const draft = { action: "new", scheduleId: undefined, picked: new Map() } as const;
    fcTest.prop([fc.oneof(anyName, fc.constantFrom("Home É", "home é", " HOME É ", "Home"))])(
      "refuses just the names that the core does",
      (typed) => {
        const name = typed.trim();
        // The dialog asks for a name while there is none.
        if (name === "") return;
        const problem = nameProblem(
          withSchedules(HOME),
          { ...draft, name: typed },
          translator("en"),
        );
        expect(problem === undefined, JSON.stringify(typed)).toBe(
          refusedPaths(withSchedules(HOME, schedule("new", name))).length === 0,
        );
      },
    );
  });

  describe("isFull", () => {
    it("is so at the most schedules that the core accepts", () => {
      const config = (count: number): RawDocument => {
        const ids = Array.from({ length: count - 1 }, (_, n) => `x${String(n)}`);
        return withSchedules(schedule("home", "Home"), ...ids.map((id) => schedule(id, id)));
      };
      const most = Array.from({ length: 100 }, (_, n) => n + 1).find((n) => isFull(config(n)));
      expect(most).toBeDefined();
      expect(refusedPaths(config(most ?? 0))).toEqual([]);
      expect(refusedPaths(config((most ?? 0) + 1))).toEqual(["schedules"]);
    });
  });
});

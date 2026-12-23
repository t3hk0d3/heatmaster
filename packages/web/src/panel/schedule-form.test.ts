import { fc, test as fcTest } from "@fast-check/vitest";
import type { RawSchedule, RawWeekBlock } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES, translator } from "../i18n.ts";
import {
  heldParts,
  houseModesProblem,
  houseTarget,
  newScheduleId,
  openingView,
  sameForm,
  scheduleForm,
  summary,
} from "./schedule-form.ts";
import { splitDays, weekOf } from "./week.ts";

const WEEK: readonly RawWeekBlock[] = [
  { days: "all", temperature: { "00:00": "eco", "06:00": "comfort" } },
];
const FREE: readonly RawWeekBlock[] = [
  { days: "all", temperature: { "00:00": "eco", "06:00": 21 } },
];

const document = (over: Partial<RawSchedule> = {}): RawSchedule => ({
  id: "home",
  name: "Home",
  week: WEEK,
  ...over,
});

const labelId = (id: string): string => id.replaceAll("-", "_");

/** The core's rules for a new schedule id (`parseId`, the reserved ids and the label ids). */
function accepted(id: string, taken: readonly string[]): boolean {
  return (
    id.length <= 32 &&
    /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(id) &&
    !/^.+[-_][0-9]+$/.test(id) &&
    !taken.map(labelId).includes(labelId(id))
  );
}

const anyName = fc.oneof(
  fc.string({ unit: "binary", maxLength: 64 }),
  fc
    .array(fc.constantFrom("a", "B", "7", "12", " ", "-", "_", "я"), { maxLength: 40 })
    .map((parts) => parts.join("")),
);

describe("schedule-form", () => {
  describe("scheduleForm", () => {
    describe("With no seasons", () => {
      it("gives default for Winter and Autumn/Spring, off for Summer", () => {
        expect(scheduleForm(document()).seasons).toEqual({
          winter: { kind: "default", week: undefined },
          autumn_spring: { kind: "default", week: undefined },
          summer: { kind: "off", week: undefined },
        });
      });
    });
    describe("With away 16.5 and vacation frost", () => {
      it("gives a temperature and a preset", () => {
        const form = scheduleForm(document({ house_modes: { away: 16.5, vacation: "frost" } }));
        expect(form.houseModes).toEqual({
          away: { kind: "celsius", preset: undefined, text: "16.5" },
          vacation: { kind: "preset", preset: "frost", text: "" },
        });
      });
    });
  });

  describe("sameForm", () => {
    describe("With a week hidden behind another kind of season", () => {
      it("tells the two forms apart", () => {
        const plain = scheduleForm(document({ seasons: { winter: "off" } }));
        const own = scheduleForm(document({ seasons: { winter: FREE } }));
        const hidden = {
          ...own,
          seasons: { ...own.seasons, winter: { ...own.seasons.winter, kind: "off" as const } },
        };
        expect(sameForm(plain, hidden)).toBe(false);
        expect(sameForm(hidden, structuredClone(hidden))).toBe(true);
      });
    });
    describe("With another child lock or house-mode setting", () => {
      it("tells the two forms apart", () => {
        const form = scheduleForm(document());
        expect(sameForm(form, scheduleForm(document({ child_lock: "off" })))).toBe(false);
        expect(sameForm(form, scheduleForm(document({ house_modes: { away: "ignore" } })))).toBe(
          false,
        );
      });
    });
  });

  describe("openingView", () => {
    describe("With one free temperature in a season's own week only", () => {
      it("is advanced", () => {
        expect(openingView(document({ seasons: { winter: FREE } }))).toBe("advanced");
      });
    });
    describe("With presets only", () => {
      it("is presets", () => {
        expect(openingView(document({ house_modes: { away: 12 } }))).toBe("presets");
      });
    });
  });

  describe("summary", () => {
    describe("With an own Winter week and Away ignored", () => {
      it("names both, and nothing else", () => {
        const doc = document({
          seasons: { winter: WEEK, autumn_spring: "default", summer: "off" },
          house_modes: { away: "ignore", vacation: "follow" },
        });
        expect(summary(doc, "en")).toBe(
          "Presets · Points a day: 2 · own Winter week · ignores Away",
        );
        expect(summary(doc, "ru")).toBe(
          "Предустановки · Точек в день: 2 · своя неделя (Зима) · не следует режиму «Нет дома»",
        );
      });
    });
    describe("With Winter off", () => {
      it("names it", () => {
        const doc = document({ seasons: { winter: "off" } });
        expect(summary(doc, "en")).toBe("Presets · Points a day: 2 · off in Winter");
        expect(summary(doc, "ru")).toBe(
          "Предустановки · Точек в день: 2 · отопление выключено (Зима)",
        );
      });
    });
    describe("With Autumn/Spring off", () => {
      it("names it", () => {
        const doc = document({ seasons: { autumn_spring: "off" } });
        expect(summary(doc, "en")).toBe("Presets · Points a day: 2 · off in Autumn/Spring");
        expect(summary(doc, "ru")).toBe(
          "Предустановки · Точек в день: 2 · отопление выключено (Осень/весна)",
        );
      });
    });
    describe("With Summer on the default week", () => {
      it("names it", () => {
        const doc = document({ seasons: { summer: "default" } });
        expect(summary(doc, "en")).toBe("Presets · Points a day: 2 · heats in Summer");
        expect(summary(doc, "ru")).toBe("Предустановки · Точек в день: 2 · греет летом");
      });
    });
    describe("With house-mode targets and a child lock", () => {
      it("names each with its value", () => {
        const doc = document({
          week: FREE,
          house_modes: { away: "eco", vacation: 12 },
          child_lock: "when_away",
        });
        expect(summary(doc, "en")).toBe(
          "Advanced · Points a day: 2 · Away: Eco · Vacation: 12.0 °C · child lock when away",
        );
      });
    });
  });

  describe("newScheduleId", () => {
    const cases: readonly (readonly [string, string, string])[] = [
      ['With "Living areas"', "Living areas", "living-areas"],
      ['With "Floor 2"', "Floor 2", "floor2"],
      ['With "Plan 2026-12"', "Plan 2026-12", "plan202612"],
      ['With "Спальни"', "Спальни", "schedule"],
    ];
    for (const [scenario, name, id] of cases) {
      describe(scenario, () => {
        it(`gives ${id}`, () => {
          expect(newScheduleId(name, [])).toBe(id);
        });
      });
    }
    describe('With an id that exists with "_" for "-"', () => {
      it("adds -b", () => {
        expect(newScheduleId("Living areas", ["living_areas"])).toBe("living-areas-b");
      });
    });
    describe("With 40 letters and the cut id taken", () => {
      it("stays within 32 characters", () => {
        const id = newScheduleId("a".repeat(40), ["a".repeat(32)]);
        expect(id).toBe(`${"a".repeat(30)}-b`);
      });
    });
    describe("For any name and any taken ids (property)", () => {
      fcTest.prop([anyName, fc.array(anyName, { maxLength: 8 }), fc.nat({ max: 64 })])(
        "gives an id the core accepts: free, not reserved, at most 32 characters",
        (name, others, again) => {
          // A config may hold either separator, and both count as the same.
          const held = (id: string, i: number): string => (i % 2 === 0 ? labelId(id) : id);
          const taken = others.map((other, i) => held(newScheduleId(other, []), i));
          // The same name over and over runs the suffixes past one letter.
          for (let i = 0; i < again; i++) taken.push(held(newScheduleId(name, taken), i));
          const id = newScheduleId(name, taken);
          expect(accepted(id, taken), id).toBe(true);
        },
      );
    });
  });

  describe("heldParts", () => {
    const base = scheduleForm(document({ seasons: { winter: FREE } }));
    const split = splitDays(weekOf(WEEK), 0, ["sun"]);
    describe("With a season's week hidden behind another setting", () => {
      it("names the hidden week", () => {
        const summer = { kind: "off", week: weekOf(FREE) } as const;
        expect(heldParts(base, { ...base, seasons: { ...base.seasons, summer } })).toEqual([
          "hidden_week",
        ]);
      });
    });
    describe("With equal days split off, in the default week or a season's", () => {
      it("names the equal days", () => {
        expect(heldParts(base, { ...base, week: split })).toEqual(["equal_days"]);
        const winter = { kind: "week", week: splitDays(weekOf(FREE), 0, ["sun"]) } as const;
        expect(heldParts(base, { ...base, seasons: { ...base.seasons, winter } })).toEqual([
          "equal_days",
        ]);
      });
    });
    describe("With both", () => {
      it("names both", () => {
        const summer = { kind: "off", week: weekOf(FREE) } as const;
        const draft = { ...base, week: split, seasons: { ...base.seasons, summer } };
        expect(heldParts(base, draft)).toEqual(["hidden_week", "equal_days"]);
      });
    });
  });

  describe("houseTarget", () => {
    const config = {
      settings: { house_modes: { away: { target: 15 }, vacation: { target: "frost" } } },
    };
    describe("With a target the config holds", () => {
      it("gives the degrees or the preset", () => {
        expect(houseTarget(config, "away")).toBe(15);
        expect(houseTarget(config, "vacation")).toBe("frost");
      });
    });
    describe("With no config, or none that holds the target", () => {
      it("is undefined", () => {
        expect(houseTarget(undefined, "away")).toBeUndefined();
        expect(houseTarget({}, "away")).toBeUndefined();
        expect(houseTarget({ settings: { house_modes: { away: {} } } }, "away")).toBeUndefined();
      });
    });
  });

  describe("houseModesProblem", () => {
    const t = translator("en");
    const en = DICTIONARIES.en;
    const base = scheduleForm(document());
    const degrees = (text: string) => ({ kind: "celsius", preset: undefined, text }) as const;
    const form = (away: string, vacation: string) => ({
      ...base,
      houseModes: { away: degrees(away), vacation: degrees(vacation) },
    });
    describe("With temperatures a schedule can hold, or none", () => {
      it("is undefined", () => {
        expect(houseModesProblem(undefined, t)).toBeUndefined();
        expect(houseModesProblem(base, t)).toBeUndefined();
        expect(houseModesProblem(form("16.5", "4"), t)).toBeUndefined();
      });
    });
    describe("With an empty or a wrong temperature", () => {
      it("gives the first reason with the mode's name", () => {
        expect(houseModesProblem(form("", "x"), t)).toBe(
          `Away: ${en["panel.schedule.house.needed"]}`,
        );
        expect(houseModesProblem(form("16", "x"), t)).toBe(
          `Vacation: ${en["panel.point.not_degrees"]}`,
        );
      });
    });
    describe("With the mode whose temperature is being typed", () => {
      it("keeps back that it is wrong, not that it is missing", () => {
        expect(houseModesProblem(form("2", "16"), t, "away")).toBeUndefined();
        expect(houseModesProblem(form("2", ""), t, "away")).toBe(
          `Vacation: ${en["panel.schedule.house.needed"]}`,
        );
        expect(houseModesProblem(form("", "16"), t, "away")).toBe(
          `Away: ${en["panel.schedule.house.needed"]}`,
        );
      });
    });
  });
});

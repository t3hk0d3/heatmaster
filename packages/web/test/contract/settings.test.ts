import { readdirSync } from "node:fs";
import path from "node:path";
import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { DEFAULT_WORD } from "../../src/panel/calendar-word.ts";
import { valueAt } from "../../src/panel/config-form.ts";
import type { RawDocument } from "../../src/panel/config-form.ts";
import { HOUSE_FIELDS } from "../../src/panel/house-fields.ts";
import { CALENDAR_MATCH, MODES_FIELDS } from "../../src/panel/modes-fields.ts";
import { choiceOf, listOf } from "../../src/panel/setting-controls.ts";
import type { EntitySource } from "../../src/panel/setting-controls.ts";
import { takePart } from "../../src/panel/setting-typing.ts";
import { brokenLimits, followedPresets, settingsFields } from "../../src/panel/settings-form.ts";
import type { NumberLimits, SettingField, SettingValue } from "../../src/panel/settings-form.ts";
import { entityView } from "../builders.ts";
import { CORE_DEFAULTS, WHOLE, refusedPaths } from "./core-config.ts";

/** Every table of settings that a form is made from, by its file: a new one is a line here. */
const TABLES: Readonly<Record<string, readonly SettingField[]>> = {
  "house-fields.ts": HOUSE_FIELDS,
  "modes-fields.ts": MODES_FIELDS,
};

const FIELDS = Object.values(TABLES).flat();
const FORM = settingsFields(FIELDS, followedPresets);

const dotted = (keys: readonly string[] | undefined): string => (keys ?? []).join(".");

/** The whole configuration as the form saves it with this value in the field. */
function savedWith({ id }: SettingField, value: SettingValue): RawDocument {
  const from = FORM.read(WHOLE);
  return FORM.edit("", from, { ...from, [id]: value }).change(WHOLE);
}

/** A number that a form limits: the `n`th that the field writes. */
type Limited = Readonly<{ field: SettingField; n: number; limits: NumberLimits; key: string }>;

const LIMITED: readonly Limited[] = FIELDS.flatMap((field) =>
  field.limits.map((limits, n) => ({ field, n, limits, key: dotted(field.paths[n]) })),
);
const EACH_LIMITED = LIMITED.map((one) => [one.key, one] as const);

/** On the decimals of the steps: 3 - 0.1 is 2.9. */
const decimal = (value: number): number => Number(value.toFixed(6));

/** The value of the field with the number typed in it; of a pair, with the other one valid. */
function typedIn({ field, n }: Limited, number: number): SettingValue {
  if (field.kind !== "thresholds") return String(number);
  const [below, difference] = n === 0 ? [number, 2] : [10, number];
  return { below: String(below), above: String(decimal(below + difference)) };
}

const refusedWith = (limited: Limited, number: number): readonly string[] =>
  refusedPaths(savedWith(limited.field, typedIn(limited, number)));

describe("contract: settings", () => {
  describe("the tables of fields", () => {
    it("are all compared here", () => {
      const panel = path.resolve(import.meta.dirname, "../../src/panel");
      const files = readdirSync(panel).filter((name) => name.endsWith("-fields.ts"));
      expect(Object.keys(TABLES).sort()).toEqual(files.sort());
    });
    it("have limits for every number that they write", () => {
      const unlimited = FIELDS.flatMap(({ paths, limits }) =>
        paths.flatMap((keys, n) =>
          typeof valueAt(WHOLE, keys) === "number" && limits[n] === undefined ? [dotted(keys)] : [],
        ),
      );
      expect(unlimited).toEqual([]);
    });
  });

  describe("For a configuration with nothing set", () => {
    const empty = FORM.read({});
    it.each(FIELDS.map((field) => [field.id, field] as const))(
      "every default the forms show is what the core takes (%s)",
      (id, field) => {
        const shown = field.write(empty[id] ?? "", empty);
        expect(shown).toEqual(field.paths.map((keys) => valueAt(CORE_DEFAULTS, keys)));
      },
    );
    it("the word that a first calendar replaces is the one that the core looks for", () => {
      expect(DEFAULT_WORD).toBe(valueAt(CORE_DEFAULTS, CALENDAR_MATCH.split(".")));
    });
  });

  describe("For each number a form limits", () => {
    it.each(EACH_LIMITED)(
      "the core accepts its lowest and its highest value (%s)",
      (_key, limited) => {
        const { min, max } = limited.limits;
        expect([min, max].map((number) => refusedWith(limited, number))).toEqual([[], []]);
      },
    );
    it.each(EACH_LIMITED)("the core refuses the next one below and above (%s)", (key, limited) => {
      const { min, max, step } = limited.limits;
      const next = [decimal(min - step), decimal(max + step)];
      expect(next.map((number) => refusedWith(limited, number))).toEqual([[key], [key]]);
    });
    describe.each(EACH_LIMITED)("With any number typed (%s)", (_key, limited) => {
      const { min, max, step } = limited.limits;
      fcTest.prop([
        fc.integer({ min: -3, max: Math.round((max - min) / step) + 3 }),
        fc.constantFrom(0, step / 2, step / 10, 1e-7, 1e-10),
      ])("the form takes it just when the core does", (steps, off) => {
        const value = typedIn(limited, decimal(min + steps * step) + off);
        const form = { ...FORM.read(WHOLE), [limited.field.id]: value };
        expect(brokenLimits(limited.field, value, form) === undefined).toBe(
          refusedPaths(savedWith(limited.field, value)).length === 0,
        );
      });
    });
  });

  describe("For each text a form limits", () => {
    const texts = FIELDS.filter(({ kind }) => kind === "text").map(
      (field) => [field.id, field] as const,
    );
    describe.each(texts)("%s", (_id, field) => {
      const agree = (text: string): void => {
        const taken = "value" in takePart(field, FORM.read(WHOLE), "value", text);
        expect(taken, JSON.stringify(text)).toBe(refusedPaths(savedWith(field, text)).length === 0);
      };
      it("the form takes the longest that the core does, and no longer or empty one", () => {
        for (const text of ["", " ", "a", "é".repeat(64), "é".repeat(65), "🏖".repeat(64)]) {
          agree(text);
        }
      });
      fcTest.prop([
        fc.array(fc.constantFrom("a", " ", "🏖", "\u0000", "\u0085", "\u00a0", "\n"), {
          maxLength: 70,
        }),
      ])("the form takes any other just when the core does", (letters) => {
        agree(letters.join(""));
      });
    });
  });

  describe("For quiet hours", () => {
    fcTest.prop([
      fc.constantFrom("00:00", "06:00", "6:00", "23:59", "24:00", ""),
      fc.constantFrom("00:00", "06:00", "6:00", "23:59", "24:00", ""),
    ])("the core accepts what the form takes, and the form refuses equal times", (from, to) => {
      const field = FIELDS.find(({ kind }) => kind === "quiet_hours");
      if (field === undefined) throw new Error("no form has quiet hours");
      const hours = { on: "on", from, to };
      const taken = takePart(field, { ...FORM.read(WHOLE), [field.id]: hours }, "from", from);
      if ("value" in taken) expect(refusedPaths(savedWith(field, taken.value))).toEqual([]);
      else expect(refusedPaths(savedWith(field, hours))).not.toEqual([]);
    });
  });

  describe("For each setting that names entities", () => {
    const sources = FIELDS.flatMap((field): (readonly [string, SettingField, EntitySource])[] => {
      if (field.kind === "refs") {
        const list = listOf(field);
        return list === undefined ? [] : [[field.id, field, list.source]];
      }
      const choice = field.kind === "choice" ? choiceOf(field) : undefined;
      return choice?.kind === "entity" ? [[field.id, field, choice.source]] : [];
    });
    /** Every domain that one of them takes, some that none does, and Home Assistant's Home zone. */
    const ENTITIES = [
      ...["person", "device_tracker", "group", "binary_sensor", "input_boolean", "switch"],
      ...["zone", "calendar", "weather", "sensor", "light", "climate", "input_number"],
    ].map((domain) => `${domain}.home`);
    it.each(sources)(
      "the picker offers just the kinds that the core accepts (%s)",
      (_id, field, source) => {
        const { filter, fits = () => true } = source;
        const offered = ENTITIES.filter(
          (entityId) =>
            (filter.domain === undefined || entityId.startsWith(`${filter.domain}.`)) &&
            fits(entityView({ entityId, deviceClass: "temperature" })),
        );
        const accepted = ENTITIES.filter((entityId) => {
          const ref = `ha:${entityId}`;
          return refusedPaths(savedWith(field, field.kind === "refs" ? [ref] : ref)).length === 0;
        });
        expect(offered).toEqual(accepted);
      },
    );
  });
});

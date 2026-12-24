import { describe, expect, it } from "vitest";
import { SETTINGS_SAMPLE } from "../../test/settings-sample.ts";
import { isRecord, valueAt } from "./config-form.ts";
import type { RawDocument } from "./config-form.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { followedPresets, settingsFields } from "./settings-form.ts";

/** Set elsewhere: H21 (writes on hold) and H22 (the Heat source tab). */
const ELSEWHERE = ["settings.hold_writes", "settings.heat_network", "settings.heat_output"];

/** The paths of the values in a document; a list is one value. */
const leaves = (value: unknown, path = ""): readonly string[] =>
  isRecord(value)
    ? Object.entries(value).flatMap(([key, item]) =>
        leaves(item, path === "" ? key : `${path}.${key}`),
      )
    : [path];

const TABLES = [...MODES_FIELDS, ...HOUSE_FIELDS];
const PATHS = TABLES.flatMap((field) => field.paths.map((path) => path.join(".")));
const LEAVES = leaves(SETTINGS_SAMPLE);

const holds = (path: string, leaf: string): boolean => leaf === path || leaf.startsWith(`${path}.`);

describe("modes-fields / house-fields", () => {
  describe("coverage", () => {
    describe("Against a sample with every key of the settings and presets", () => {
      it("every one is in exactly one table, or is hold_writes, heat_network or heat_output", () => {
        const found = LEAVES.map((leaf) => ({
          leaf,
          times: [...PATHS, ...ELSEWHERE].filter((path) => holds(path, leaf)).length,
        }));
        expect(found.filter(({ times }) => times !== 1)).toEqual([]);
      });
      it("no table has a key that the sample does not have", () => {
        const known = (path: string) => LEAVES.some((leaf) => holds(path, leaf));
        expect(PATHS.filter((path) => !known(path))).toEqual([]);
      });
    });
    describe("With a field that holds a whole object of the document", () => {
      const fields = settingsFields(TABLES, followedPresets);
      const form = fields.read(SETTINGS_SAMPLE);
      const wholes = TABLES.flatMap(({ id, paths }) =>
        paths.flatMap((path) => {
          const value = valueAt(SETTINGS_SAMPLE, path);
          return isRecord(value) ? [{ id, path, keys: Object.keys(value).sort() }] : [];
        }),
      );
      /** The keys that the document has at the path once the field is changed so. */
      const keysAfter = (
        config: RawDocument,
        { id, path }: (typeof wholes)[number],
        change: Readonly<Record<string, string>>,
      ) => {
        const from = fields.read(config);
        const texts = from[id] as Readonly<Record<string, string>>;
        const after = fields.edit("", from, { ...from, [id]: { ...texts, ...change } });
        const saved = after.change(config);
        const value = valueAt(saved, path);
        return { saved, keys: isRecord(value) ? Object.keys(value).sort() : undefined };
      };
      it("the quiet hours are such a field", () => {
        expect(wholes.map(({ id }) => id)).toEqual(["settings.house_modes.away.quiet_hours"]);
      });
      it("an edit of one of its texts keeps every key", () => {
        for (const whole of wholes) {
          const texts = Object.keys(form[whole.id] ?? {}).filter((key) => key !== "on");
          expect(texts.length).toBeGreaterThan(0);
          for (const key of texts) {
            expect(keysAfter(SETTINGS_SAMPLE, whole, { [key]: "12:34" }).keys).toEqual(whole.keys);
          }
        }
      });
      it("turning it off and on again gives every key", () => {
        for (const whole of wholes) {
          const off = keysAfter(SETTINGS_SAMPLE, whole, { on: "off" });
          expect(off.keys).toBeUndefined();
          expect(keysAfter(off.saved, whole, { on: "on" }).keys).toEqual(whole.keys);
        }
      });
    });
    describe("Between the fields", () => {
      it("no two have the same id", () => {
        const ids = TABLES.map(({ id }) => id);
        expect(new Set(ids).size).toBe(ids.length);
      });
    });
  });
});

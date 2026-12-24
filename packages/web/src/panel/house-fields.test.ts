import { describe, expect, it } from "vitest";
import { SETTINGS_SAMPLE } from "../../test/settings-sample.ts";
import { isRecord } from "./config-form.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { MODES_FIELDS } from "./modes-fields.ts";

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
    describe("Between the fields", () => {
      it("no two have the same id", () => {
        const ids = TABLES.map(({ id }) => id);
        expect(new Set(ids).size).toBe(ids.length);
      });
    });
  });
});

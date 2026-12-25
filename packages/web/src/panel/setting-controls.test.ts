import { describe, expect, it } from "vitest";
import { entityView } from "../../test/builders.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { choiceOf, leftToPage, listOf, noLimitOf, unitOf } from "./setting-controls.ts";
import type { EntitySource } from "./setting-controls.ts";
import type { SettingField, SettingKind } from "./settings-form.ts";

const FIELDS = [...MODES_FIELDS, ...HOUSE_FIELDS];
const ofKind = (...kinds: readonly SettingKind[]) =>
  FIELDS.filter(({ kind }) => kinds.includes(kind));
const field = (id: string): SettingField => {
  const found = FIELDS.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no field ${id}`);
  return found;
};

describe("setting-controls", () => {
  describe("the tables", () => {
    describe("Over every field of both pages", () => {
      it("each number has a unit, at each of its paths", () => {
        for (const one of ofKind("number", "target", "limit", "thresholds")) {
          expect(one.paths.map((_, n) => unitOf(one, n))).not.toContain(undefined);
        }
      });
      it("each choice has its options", () => {
        for (const one of ofKind("choice")) {
          const choice = choiceOf(one);
          if (choice.kind === "options") expect(choice.options.length).toBeGreaterThan(1);
        }
      });
      it("each limit has a word for none, and a number to start from that the core takes", () => {
        const limits = ofKind("limit");
        expect(limits.length).toBeGreaterThan(0);
        for (const one of limits) {
          const { start } = noLimitOf(one);
          const [range] = one.limits;
          expect(start).toBeGreaterThanOrEqual(range?.min ?? Infinity);
          expect(start).toBeLessThanOrEqual(range?.max ?? -Infinity);
        }
      });
      it("only the season dates and the push services are left to the page", () => {
        expect(FIELDS.filter(leftToPage).map(({ id }) => id)).toEqual([
          "settings.seasons.starts",
          "settings.notifications.push",
        ]);
      });
    });
    describe("With a field that is in no table", () => {
      it("throws, naming it", () => {
        const unknown = { ...field("settings.child_lock"), id: "settings.new" };
        expect(() => choiceOf(unknown)).toThrow("settings.new");
      });
    });
  });

  describe("the entities to pick from", () => {
    const offered = (source: EntitySource | undefined) =>
      [
        { entityId: "person.one" },
        { entityId: "switch.fan" },
        { entityId: "input_boolean.guests" },
        { entityId: "weather.home" },
        { entityId: "sensor.outside", deviceClass: "temperature" },
        { entityId: "sensor.power", deviceClass: "power" },
      ]
        .filter((entity) => source?.fits?.(entityView(entity)) ?? true)
        .map(({ entityId }) => entityId);
    it("fit the setting, as the core takes them", () => {
      const source = choiceOf(field("settings.seasons.outdoor.source"));
      expect(source.kind === "entity" ? offered(source.source) : []).toEqual([
        "weather.home",
        "sensor.outside",
      ]);
      const list = (id: string) => listOf(field(`settings.house_modes.presence.${id}`))?.source;
      expect(offered(list("trackers"))).toEqual(["person.one", "input_boolean.guests"]);
      expect(offered(list("keep_home"))).toEqual(["switch.fan", "input_boolean.guests"]);
      expect(list("home_zones")?.filter).toEqual({ domain: "zone" });
    });
  });
});

import type { RawSchedule } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { WORK } from "../../test/schedule-panel.ts";
import { deepText, find, findAll, settled } from "../../test/dom.ts";
import "./hm-schedule-year.ts";
import { scheduleForm } from "./schedule-form.ts";
import { weekOf } from "./week.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  document.body.replaceChildren();
});

async function mount(document_: RawSchedule, gated = false) {
  const year = document.createElement("hm-schedule-year");
  year.form = scheduleForm(document_);
  year.gated = gated;
  document.body.append(year);
  await settled(year);
  return year;
}

const row = (season: string): string => `.row[data-season="${season}"]`;

describe("hm-schedule-year", () => {
  describe("With no settings", () => {
    it("shows the default week for Winter and Autumn/Spring, and Summer off", async () => {
      const year = await mount(WORK);
      expect(findAll(year, ".row")).toHaveLength(3);
      for (const season of ["winter", "autumn_spring"]) {
        expect(deepText(find(year, row(season)))).toContain(en["panel.schedule.season.default"]);
        const mini = find(year, `${row(season)} hm-mini-week`);
        expect((mini as HTMLElementTagNameMap["hm-mini-week"]).week).toEqual(weekOf(WORK.week));
      }
      expect(deepText(find(year, row("summer")))).toContain(en["panel.schedule.season.off"]);
      expect(findAll(year, `${row("summer")} hm-mini-week`)).toHaveLength(0);
    });
  });

  describe("With an own Winter week", () => {
    it("shows that week", async () => {
      const cold = [{ days: "all", temperature: { "00:00": "comfort" } }] as const;
      const year = await mount({ ...WORK, seasons: { winter: cold } });
      expect(deepText(find(year, row("winter")))).toContain(en["panel.schedule.season.week"]);
      const mini = find(year, `${row("winter")} hm-mini-week`);
      expect((mini as HTMLElementTagNameMap["hm-mini-week"]).week).toEqual(weekOf(cold));
    });
  });

  describe("With an outdoor source", () => {
    it("says that Autumn/Spring heats only when it is cold outside", async () => {
      const text = en["panel.schedule.year.when_cold"];
      expect(deepText(find(await mount(WORK, true), row("autumn_spring")))).toContain(text);
      expect(deepText(await mount(WORK))).not.toContain(text);
      const off = await mount({ ...WORK, seasons: { autumn_spring: "off" } }, true);
      expect(deepText(off)).not.toContain(text);
    });
  });
});

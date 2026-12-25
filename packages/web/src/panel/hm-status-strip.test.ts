import type { HouseView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { heatNetworkView, houseView, seasonView, stateView } from "../../test/builders.ts";
import { deepText, find, settled } from "../../test/dom.ts";
import "./hm-status-strip.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  document.body.replaceChildren();
});

describe("hm-status-strip", () => {
  describe("links", () => {
    describe("With the season and the house mode", () => {
      it("link to Seasons and modes", async () => {
        const strip = document.createElement("hm-status-strip");
        strip.state = stateView({ season: seasonView(), houseMode: houseView() });
        document.body.append(strip);
        await settled(strip);
        for (const block of [".season", ".house"]) {
          expect(find(strip, block).getAttribute("href")).toBe("#/seasons");
        }
        for (const block of [".demand", ".output"]) {
          expect(find(strip, block).matches("a")).toBe(false);
        }
      });
    });
  });

  describe("render", () => {
    describe("With a pause as someone is near home, over a forced mode or not", () => {
      it("says that someone is near home, and nothing of the forced mode", async () => {
        for (const forced of [true, false]) {
          const strip = document.createElement("hm-status-strip");
          const pause = { mode: "home", reason: "near_home" } as const;
          const force = forced ? ({ forced, forcedRule: "change" } as const) : {};
          strip.state = stateView({ houseMode: houseView({ ...pause, ...force }) });
          document.body.append(strip);
          await settled(strip);
          const house = deepText(find(strip, ".house"));
          expect(house).toContain(en["house.mode.home"]);
          expect(house).toContain(en["panel.strip.near_home"]);
          expect(house).not.toContain(en["panel.strip.forced_rule.home"]);
        }
      });
    });
    describe("With a house kept warm after a planned vacation", () => {
      const NOW = Date.UTC(2026, 11, 17, 12);
      const detail = async (warmUntil: number) => {
        const strip = document.createElement("hm-status-strip");
        strip.state = stateView({ houseMode: houseView({ occupied: false, warmUntil }) });
        strip.nowMs = NOW;
        document.body.append(strip);
        await settled(strip);
        return deepText(find(strip, ".house"));
      };
      it("says until when, and that Away follows", async () => {
        expect(await detail(NOW + 2 * 60 * 60_000)).toContain(
          "Heated at least until 15:00 for the return, then Away if nobody is home",
        );
      });
      it("says why the house is at Home once that time is past", async () => {
        expect(await detail(NOW)).toContain(en["house.reason.presence"]);
      });
    });
    describe("With a mode set by hand", () => {
      const NOW = Date.UTC(2026, 11, 17, 12);
      const planned = { from: NOW - 60_000, until: NOW + 60_000 };
      const detail = async (house: Partial<HouseView>, language: Language = "en") => {
        const strip = document.createElement("hm-status-strip");
        const force = {
          mode: "home",
          reason: "forced",
          forced: true,
          forcedRule: "change",
        } as const;
        strip.state = stateView({
          houseMode: houseView({ ...force, ...house }),
          season: seasonView({ forced: true }),
        });
        strip.nowMs = NOW;
        strip.language = language;
        document.body.append(strip);
        await settled(strip);
        return { house: deepText(find(strip, ".house")), season: deepText(find(strip, ".season")) };
      };
      it.each([
        ["change", "Set by hand, until everyone with a phone has left"],
        ["cleared", "Set by hand, until it is set back to Auto"],
      ] as const)(
        "says that it was set by hand, and how long it lasts (%s)",
        async (rule, says) => {
          expect((await detail({ forcedRule: rule })).house).toContain(says);
        },
      );
      it("says of a Home over a planned vacation that it lasts until that ends", async () => {
        expect((await detail({ planned })).house).toContain(en["panel.strip.forced_rule.vacation"]);
      });
      it("says of one until Auto that it lasts until then, vacation or not", async () => {
        expect((await detail({ planned, forcedRule: "cleared" })).house).toContain(
          en["panel.strip.forced_rule.cleared"],
        );
      });
      it("says of an Away over a planned vacation that it does not end before all have left", async () => {
        expect((await detail({ planned, mode: "away" })).house).toContain(
          en["panel.strip.forced_rule.left"],
        );
      });
      it("says of one that a return can end that Home lasts at least that long", async () => {
        expect((await detail({ planned, vacationEnd: "either" })).house).toContain(
          en["panel.strip.forced_rule.after"],
        );
      });
      it("says over a trip from the calendar that an arrival ends Home too", async () => {
        const calendar = { title: "Trip", ...planned, startedAt: planned.from };
        expect((await detail({ calendar, occupied: false })).house).toContain(
          en["panel.strip.forced_rule.event"],
        );
      });
      it("claims no change of presence without trackers", async () => {
        const { house } = await detail({ tracked: false, forcedRule: "change" });
        expect(house).toContain(en["panel.strip.forced_rule.cleared"]);
      });
      it("says the same of a season", async () => {
        expect((await detail({})).season).toContain("Winter · set by hand");
        expect((await detail({}, "ru")).season).toContain("Зима · задан вручную");
      });
    });
    describe("With season winter, house Away forced until 18:00 and one network on", () => {
      it("shows the four blocks with those values", async () => {
        // A forced house mode has an end rule, not an end time: by presence here.
        const strip = document.createElement("hm-status-strip");
        strip.state = stateView({
          season: seasonView({ season: "winter", heatingAllowed: true }),
          houseMode: houseView({
            mode: "away",
            reason: "forced",
            forced: true,
            forcedRule: "change",
          }),
          heatNetworks: [
            heatNetworkView({
              id: "a",
              name: "Wing A",
              on: true,
              armed: true,
              outputs: [{ entity: "switch.boiler", invert: false, entityState: "on" }],
            }),
            heatNetworkView({ id: "b", name: "Wing B", on: false }),
          ],
        });
        strip.language = "en";
        document.body.append(strip);
        await settled(strip);

        const season = deepText(find(strip, ".season"));
        expect(season).toContain(en["season.winter"]);
        expect(season).toContain(en["panel.strip.heating_allowed"]);
        const house = deepText(find(strip, ".house"));
        expect(house).toContain(en["house.mode.away"]);
        expect(house).toContain(en["panel.strip.forced_rule.absence"]);
        const demand = deepText(find(strip, ".demand"));
        expect(demand).toContain(en["heat.on"]);
        expect(demand).toContain(en["panel.strip.networks_on"].replace("{names}", "Wing A"));
        const output = deepText(find(strip, ".output"));
        expect(output).toContain(
          en["panel.strip.outputs"].replace("{on}", "1").replace("{off}", "0"),
        );
      });
    });
  });
});

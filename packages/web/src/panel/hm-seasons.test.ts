import type { ConfigView, HouseView, SeasonView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import { DICTIONARIES } from "../i18n.ts";
import {
  apiError,
  configView,
  entityView,
  fail,
  houseView,
  ok,
  problemView,
  seasonView,
} from "../../test/builders.ts";
import { deepText, find, findAll, maybe, scrolledBy, settled } from "../../test/dom.ts";
import { unmountPanels } from "../../test/panel.ts";
import { NAMES, TRACKERS, mountSeasonsPanel } from "../../test/seasons-panel.ts";
import { SETTINGS_SAMPLE } from "../../test/settings-sample.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";

const { en } = DICTIONARIES;

const STARTS = "settings.seasons.starts";
const SOURCE = "settings.seasons.outdoor.source";
const WINDOW = "settings.seasons.outdoor.window_h";
const METHOD = "settings.seasons.outdoor.method";
const FALLBACK = "settings.seasons.outdoor.fallback";
const OFF_ACTION = "settings.season_off.action";
const OFF_TARGET = "settings.season_off.target";
const FROST_TARGET = "settings.house_modes.vacation.target";
const TRACKER_LIST = "settings.house_modes.presence.trackers";
const HOME_ZONES = "settings.house_modes.presence.home_zones";
const NEAR_ZONES = "settings.house_modes.presence.near_zones";
const KEEP_HOME = "settings.house_modes.presence.keep_home";
const AWAY_TARGET = "settings.house_modes.away.target";
const AFTER_AWAY = "settings.house_modes.vacation.after_away_h";
const DELAY = "settings.house_modes.away.delay_min";
const END_DELAY = "settings.house_modes.away.end_delay_min";
const FORCED_UNTIL = "settings.house_modes.forced_until";
const VACATION_END = "settings.house_modes.vacation.end";
const CALENDAR = "settings.house_modes.vacation.calendar";
const MATCH = "settings.house_modes.vacation.calendar_match";

const DAY = 24 * 60 * 60 * 1000;
/** 13:00 on 17 December in the house's zone, as the test panel's clock says. */
const NOW = Date.UTC(2026, 11, 17, 12);
/** 13:00 on 10 October there (UTC+2). */
const OCTOBER = Date.UTC(2026, 9, 10, 11);
/** 1 November, 00:00 there. */
const NOVEMBER = Date.UTC(2026, 9, 31, 23);

const autumn = (over: Partial<SeasonView> = {}): SeasonView =>
  seasonView({
    season: "autumn_spring",
    reason: "cold",
    nextChange: { at: NOVEMBER, season: "winter" },
    ...over,
  });

const FAMILY = { me: { role: "family" } } as const;

type SeasonsPanel = Awaited<ReturnType<typeof mountSeasonsPanel>>;

const text = (panel: SeasonsPanel, ...path: string[]) => deepText(find(panel.page(), ...path));
const force = (panel: SeasonsPanel) => find(panel.page(), "hm-season-force");
const seasonButton = (panel: SeasonsPanel, season: string) =>
  find(force(panel), `button[data-season="${season}"]`);
const now = (panel: SeasonsPanel) => text(panel, ".outdoor .now");
const strip = (panel: SeasonsPanel) => find(panel.page(), "hm-season-strip");
const toast = ({ app }: SeasonsPanel) => maybe(app, ".toast");
const bar = ({ page }: SeasonsPanel) => maybe(page(), ".bar");
/** What each entity of the field's list says, its name first. */
const listed = (panel: SeasonsPanel, id: string) => findAll(panel.row(id), "li").map(deepText);

/** Opens the list's picker and gives the entities it offers. */
async function offered(panel: SeasonsPanel, id: string, button = "button.add") {
  await panel.press(find(panel.row(id), button));
  const rows = findAll(panel.page(), "hm-setting-rows").find((one) => {
    const picker = maybe(one, "hm-entity-picker");
    return picker !== undefined && maybe(picker, "dialog") !== undefined;
  });
  if (rows === undefined) throw new Error("no picker is open");
  const picker = find(rows, "hm-entity-picker");
  return {
    names: findAll(picker, ".entity .name").map(deepText),
    pick: async (name: string) => {
      const found = findAll(picker, ".entity").find((one) => deepText(one).includes(name));
      if (found === undefined) throw new Error(`${name} is not offered`);
      found.click();
      await settled(panel.app);
    },
  };
}

const entities = (...given: readonly (readonly [entityId: string, name: string])[]) => ({
  entities: vi.fn<ApiClient["entities"]>(() =>
    Promise.resolve(
      ok({ entities: given.map(([entityId, name]) => entityView({ entityId, name })) }),
    ),
  ),
});

/** The state's house with these fields over those of the test panel. */
const house = (over: Partial<HouseView>): Partial<StateView> => ({
  houseMode: houseView({ trackers: TRACKERS, vacationEnd: "either", ...over }),
});

afterEach(() => {
  unmountPanels();
});

describe("hm-seasons", () => {
  describe("the page", () => {
    it("has a heading for each group, in the order of the page", async () => {
      const panel = await mountSeasonsPanel();
      expect(findAll(panel.page(), "h2").map(deepText)).toEqual(["Seasons and modes"]);
      expect(findAll(panel.page(), "h3").map(deepText)).toEqual([
        "Season",
        "Autumn and spring rule",
        "Advanced",
        "House mode",
        "Who counts as home",
        "Zones and silent trackers",
        "Away",
        "Vacation",
      ]);
    });
    it("takes no focus when it opens", async () => {
      const panel = await mountSeasonsPanel();
      expect(deepActive(document)).toBeUndefined();
      await panel.arrive();
      expect(deepActive(document)).toBeUndefined();
    });
  });

  describe("opened at the house mode", () => {
    const opened = async () => {
      const { promise, resolve } = Promise.withResolvers<Result<ConfigView>>();
      const panel = await mountSeasonsPanel({
        hash: "#/seasons/house",
        client: { config: vi.fn<ApiClient["config"]>(() => promise) },
      });
      const heading = find(panel.page(), ".mode h3");
      const read = () =>
        scrolledBy(async () => {
          resolve(ok(configView({ config: SETTINGS_SAMPLE })));
          await settled(panel.app);
        });
      return { heading, read };
    };
    it("stays there when the settings above it appear", async () => {
      const { heading, read } = await opened();
      expect(deepActive(document)).toBe(heading);
      expect(await read()).toEqual([[heading, { block: "start" }]]);
    });
    it("does not pull back a person who went on", async () => {
      const { heading, read } = await opened();
      heading.blur();
      expect(await read()).toEqual([]);
    });
  });

  describe("season", () => {
    describe("With Winter chosen in autumn", () => {
      it("says until when it would last, and sends it only on Save", async () => {
        const starts = [
          { from: "09-01", season: "autumn_spring" },
          { from: "11-01", season: "winter" },
          { from: "05-15", season: "summer" },
        ];
        const panel = await mountSeasonsPanel({
          nowMs: OCTOBER,
          config: { [STARTS]: starts },
          state: { season: autumn() },
        });
        await panel.press(seasonButton(panel, "winter"));
        expect(text(panel, "hm-season-force", ".hint")).toBe(
          "Save sets Winter for the whole house now. It lasts until 1 November; from that day the dates decide again.",
        );
        expect(panel.client.season).not.toHaveBeenCalled();
        expect(bar(panel)).toBeUndefined();
        await panel.press(find(force(panel), ".save"));
        expect(panel.client.season.mock.calls).toEqual([["winter"]]);
        expect(panel.client.apply).not.toHaveBeenCalled();
      });
    });
    describe("With a forced season", () => {
      it("shows it with its end, and Auto ends it", async () => {
        const panel = await mountSeasonsPanel({
          nowMs: OCTOBER,
          state: { season: seasonView({ forced: true, forcedUntil: NOVEMBER }) },
        });
        expect(text(panel, "hm-season-force", ".now-season")).toBe(
          "Winter is set by hand until 1 November. From that day the dates decide again. Choose Auto to end it sooner.",
        );
        await panel.press(seasonButton(panel, "auto"));
        await panel.press(find(force(panel), ".save"));
        expect(panel.client.season.mock.calls).toEqual([["auto"]]);
      });
    });
    describe("With the season by its dates", () => {
      it("names the next season and its date", async () => {
        const panel = await mountSeasonsPanel({ nowMs: OCTOBER, state: { season: autumn() } });
        expect(text(panel, "hm-season-force", ".now-season")).toBe(
          "It is Autumn/Spring now, by its dates. Next comes Winter on 1 November.",
        );
      });
    });
    describe("With a refused season", () => {
      it("says why beside it, once", async () => {
        const season = vi.fn<ApiClient["season"]>(() => Promise.resolve(fail("ha_link_missing")));
        const panel = await mountSeasonsPanel({ client: { season } });
        await panel.press(seasonButton(panel, "summer"));
        await panel.press(find(force(panel), ".save"));
        expect(text(panel, "hm-season-force", "[role=alert]")).not.toBe("");
        expect(toast(panel)).toBeUndefined();
        expect(seasonButton(panel, "summer").getAttribute("aria-pressed")).toBe("true");
      });
    });
    describe("With a refused house mode", () => {
      it("says why beside it, once", async () => {
        const houseMode = vi.fn<ApiClient["houseMode"]>(() =>
          Promise.resolve(fail("ha_link_missing")),
        );
        const panel = await mountSeasonsPanel({ client: { houseMode } });
        const element = find(panel.page(), "hm-house-mode");
        await panel.press(find(element, 'button[data-mode="away"]'));
        await panel.press(find(element, ".mode-save"));
        expect(deepText(find(element, "[role=alert]"))).not.toBe("");
        expect(toast(panel)).toBeUndefined();
      });
    });
  });

  describe("headings", () => {
    it("have the planned vacation below House mode, and the default of how long a mode lasts after its Save", async () => {
      const panel = await mountSeasonsPanel({
        state: house({ calendar: { title: "Trip", from: NOW + DAY, until: NOW + 2 * DAY } }),
      });
      const mode = find(panel.page(), "hm-house-mode");
      expect(findAll(mode, "h3")).toEqual([]);
      expect(findAll(mode, "h4").map(deepText)).toEqual([en["panel.house.vacation_range"]]);
      expect(findAll(mode, "h5").map(deepText)).toEqual([en["panel.house.event"]]);
      const after = find(mode, ".mode-save").compareDocumentPosition(find(mode, "slot"));
      expect(after).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(
        findAll(find(panel.page(), "hm-house-mode > .part"), "hm-setting-rows", "[data-field]").map(
          (one) => one.dataset.field,
        ),
      ).toEqual([FORCED_UNTIL]);
    });
  });

  describe("how long a mode set by hand lasts", () => {
    it("starts on the saved setting while that is changed and not saved", async () => {
      const panel = await mountSeasonsPanel();
      await panel.choose(FORCED_UNTIL, "change");
      const mode = find(panel.page(), "hm-house-mode");
      await panel.press(find(mode, 'button[data-mode="home"]'));
      const pressed = findAll(mode, '.duration button[aria-pressed="true"]');
      expect(pressed.map((one) => one.dataset.until)).toEqual(["cleared"]);
      await panel.press(find(mode, ".mode-save"));
      expect(panel.client.houseMode.mock.calls).toEqual([[{ mode: "home", until: "cleared" }]]);
    });
  });

  describe("dates", () => {
    it("shows them on the strip with today, and an edit waits for Save", async () => {
      const panel = await mountSeasonsPanel();
      expect(deepText(find(strip(panel), ".today-text"))).toBe("Today: 17 December");
      await panel.press(find(strip(panel), '.handle[data-start="0"]'));
      find(strip(panel), '.handle[data-start="0"]').dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, composed: true }),
      );
      await settled(panel.app);
      expect(panel.client.apply).not.toHaveBeenCalled();
      await panel.save();
      expect(panel.saved(STARTS)).toEqual([
        { from: "11-02", season: "winter" },
        { from: "05-15", season: "summer" },
      ]);
    });
    it("lets a refused date go with Discard", async () => {
      const panel = await mountSeasonsPanel();
      const day = find(strip(panel), '.row[data-start="1"] .day') as HTMLInputElement;
      day.focus();
      day.value = "45";
      day.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      day.blur();
      await settled(panel.app);
      expect(maybe(strip(panel), ".field-error")).toBeDefined();
      await panel.press(find(panel.page(), ".bar .discard"));
      expect(maybe(strip(panel), ".field-error")).toBeUndefined();
      expect(bar(panel)).toBeUndefined();
    });
    it("asks when another admin changed them too, and shows theirs with Use theirs", async () => {
      const panel = await mountSeasonsPanel();
      const theirs = [{ from: "10-05", season: "winter" }];
      await panel.press(find(strip(panel), '.row[data-start="1"] .remove'));
      panel.elsewhere({ [STARTS]: theirs });
      await panel.save();
      await panel.press(find(panel.row(STARTS), ".conflict .use-theirs"));
      expect(findAll(strip(panel), ".handle")).toHaveLength(1);
      expect(find(strip(panel), ".handle").getAttribute("aria-valuetext")).toBe("5 October");
      expect(panel.saved(STARTS)).toEqual(theirs);
    });
  });

  describe("outdoor rule", () => {
    describe("With a reading", () => {
      it("shows the value, the lowest, the number of samples, and since when heating is allowed or not", async () => {
        const outdoor = {
          source: "ha:weather.home",
          celsius: 7.4,
          lowest: 3.1,
          samples: 96,
          method: "average",
          windowMs: DAY,
          state: "available",
        } as const;
        const since = Date.UTC(2026, 9, 2, 6);
        const panel = await mountSeasonsPanel({
          nowMs: OCTOBER,
          state: { season: autumn({ since, gate: "open", outdoor }) },
        });
        expect(now(panel)).toBe(
          "Right now 7.4 °C This is the average outdoors over the last 24 h. The lowest was 3.1 °C. Samples: 96. " +
            "The rule has allowed heating since 2 Oct 08:00, as it is cold enough outside. Source: Weather.",
        );
        await panel.arrive({
          season: autumn({
            since,
            gate: "closed",
            reason: "warm",
            heatingAllowed: false,
            outdoor,
          }),
        });
        expect(now(panel)).toContain(
          "The rule has kept heating off since 2 Oct 08:00, as it is warm outside.",
        );
      });
    });
    describe("With no source", () => {
      it("says that heating follows the season alone", async () => {
        const panel = await mountSeasonsPanel({
          nowMs: OCTOBER,
          config: { [SOURCE]: undefined },
          state: { season: autumn({ reason: "no_source", gate: "open", since: OCTOBER - DAY }) },
        });
        expect(now(panel)).toBe(
          "Right now Heating is allowed. No outdoor source is chosen, so heating follows the season alone.",
        );
      });
    });
    describe("With a source that gives nothing", () => {
      it("says so, and what the rule for no data does", async () => {
        const outdoor = {
          source: "ha:weather.home",
          samples: 0,
          method: "min",
          windowMs: DAY / 2,
          state: "missing",
        } as const;
        const rule = async (fallback: string, allowed = true) => {
          const season = autumn({
            reason: "no_data",
            gate: allowed ? "open" : "closed",
            heatingAllowed: allowed,
            since: OCTOBER - DAY,
            outdoor,
          });
          const panel = await mountSeasonsPanel({
            nowMs: OCTOBER,
            config: { [FALLBACK]: fallback },
            state: { season },
          });
          return now(panel);
        };
        const source =
          "Source: Weather. Home Assistant has no such entity, or it has no temperature. ";
        const start = `Right now The rule has allowed heating since 9 Oct 13:00. ${source}`;
        const off = `Right now The rule has kept heating off since 9 Oct 13:00. ${source}`;
        const until = "Until the source has been watched for 12 h, the last verdict stays. ";
        expect(await rule("keep")).toBe(
          `${start}While there is no outdoor data, the last verdict stays.`,
        );
        expect(await rule("on", false)).toBe(`${off}${until}After that, heating is allowed.`);
        expect(await rule("off")).toBe(`${start}${until}After that, heating is off.`);
        // The fallback decides already.
        expect(await rule("on")).toBe(
          `${start}While there is no outdoor data, heating stays allowed, as the saved setting says.`,
        );
        expect(await rule("off", false)).toBe(
          `${off}While there is no outdoor data, heating stays off, as the saved setting says.`,
        );
      });
    });
  });

  describe("advanced", () => {
    it("holds what rooms do out of season, closed at first", async () => {
      const panel = await mountSeasonsPanel();
      const rows = find(panel.page(), ".advanced-rows");
      expect(rows.hidden).toBe(true);
      expect(rows.contains(find(panel.page(), ".advanced-rows hm-setting-rows"))).toBe(true);
      expect(panel.row(OFF_ACTION)).toBeDefined();
      await panel.press(find(panel.page(), "button.advanced"));
      expect(rows.hidden).toBe(false);
    });
    it("opens for a refusal of one of its settings", async () => {
      const panel = await mountSeasonsPanel();
      await panel.choose(OFF_ACTION, "frost_heat");
      panel.refuse({ path: OFF_TARGET, code: "setting_out_of_range" });
      await panel.save();
      expect(find(panel.page(), ".advanced-rows").hidden).toBe(false);
    });
  });

  describe("who counts as home", () => {
    describe("With trackers of every status", () => {
      it("names each with its place, and one that is silent with how it counts", async () => {
        const places = [
          ["one", "home", true],
          ["two", "near", false],
          ["three", "away", false],
          ["four", "not_reporting", true],
          ["five", "not_reporting", false],
          ["six", "not_reporting", undefined],
          ["seven", "missing", undefined],
        ] as const;
        const refs = places.map(([name]) => `ha:person.${name}`);
        const panel = await mountSeasonsPanel({
          config: { [TRACKER_LIST]: refs },
          state: {
            ...house({
              trackers: places.map(([name, status, countsHome]) => ({
                ref: `ha:person.${name}`,
                status,
                ...(countsHome === undefined ? {} : { countsHome }),
              })),
            }),
            settingNames: Object.fromEntries(refs.map((ref) => [ref, ref.slice(10)])),
          },
        });
        expect(listed(panel, TRACKER_LIST)).toEqual([
          "one person.one At home. Counts as home now.",
          "two person.two Near home. Counts as away now.",
          "three person.three Not home. Counts as away now.",
          "four person.four Does not report. Counts as home now.",
          "five person.five Does not report. Counts as away now.",
          "six person.six Does not report. Does not count now.",
          "seven person.seven Not in Home Assistant. Does not count now.",
        ]);
      });
    });
    describe("With a tracker added and not saved", () => {
      it("shows its name and that it is not counted yet", async () => {
        const panel = await mountSeasonsPanel({
          client: entities(["person.cleo", "Cleo"], ["person.one", "Ada"]),
        });
        const picker = await offered(panel, TRACKER_LIST);
        expect(picker.names).toEqual(["Cleo"]);
        await picker.pick("Cleo");
        expect(listed(panel, TRACKER_LIST).at(-1)).toBe(
          "Cleo person.cleo Not counted until you save.",
        );
      });
    });
    describe("With the last tracker removed in the draft", () => {
      it("says that Away then never starts by itself", async () => {
        const panel = await mountSeasonsPanel({ config: { [TRACKER_LIST]: ["ha:person.one"] } });
        const note =
          "Without a tracker the house always counts as occupied, so Away never starts by itself.";
        expect(deepText(panel.row(TRACKER_LIST))).not.toContain(note);
        await panel.press(find(panel.row(TRACKER_LIST), ".remove"));
        expect(deepText(panel.row(TRACKER_LIST))).toContain(note);
      });
    });
    describe("Trackers", () => {
      const presets = { presets: SETTINGS_SAMPLE.presets };
      const note = (panel: SeasonsPanel) => deepText(panel.row(TRACKER_LIST));
      describe("With trackers set", () => {
        it("says that someone at home without a tracked phone counts as away", async () => {
          const says =
            "Someone at home without a tracked phone counts as away: once all tracked phones are away, the house goes to Away.";
          expect(note(await mountSeasonsPanel())).toContain(says);
          expect(note(await mountSeasonsPanel(FAMILY))).toContain(says);
        });
        it("names what the house does then, from the settings: Away's temperature, and Vacation's after its hours", async () => {
          for (const who of [{}, FAMILY]) {
            const panel = await mountSeasonsPanel({ ...who, state: presets });
            expect(note(panel)).toContain(
              "The temperature in Away is 16.5 °C. " +
                "After 48 h of Away, Vacation starts; the temperature in Vacation is Eco 18.0 °C. " +
                "A schedule or a room can have a setting of its own.",
            );
          }
        });
        it("follows a draft of these settings", async () => {
          const panel = await mountSeasonsPanel({
            config: { [AWAY_TARGET]: "eco" },
            state: presets,
          });
          expect(note(panel)).toContain("The temperature in Away is Eco 18.0 °C.");
          await panel.type(AFTER_AWAY, "72");
          expect(note(panel)).toContain("After 72 h of Away");
        });
        it("names a keep-home entity as the way out", async () => {
          expect(note(await mountSeasonsPanel())).toContain(
            "To prevent this, turn on an entity that keeps the house occupied: while it is on, Away does not start by itself.",
          );
        });
      });
      describe("With no keep-home entity chosen", () => {
        it("says that one has to be chosen, not that one is to be turned on", async () => {
          for (const who of [{}, FAMILY]) {
            const panel = await mountSeasonsPanel({ ...who, config: { [KEEP_HOME]: [] } });
            expect(note(panel)).toContain(
              "To prevent this, an entity has to be chosen under “Entities that keep the house occupied”: while it is on, Away does not start by itself.",
            );
            expect(note(panel)).not.toContain("turn on an entity");
          }
        });
      });
      describe("With Vacation after Away switched off", () => {
        it("does not speak of Vacation", async () => {
          const panel = await mountSeasonsPanel({ config: { [AFTER_AWAY]: "off" } });
          expect(note(panel)).toContain("The temperature in Away is 16.5 °C. A schedule or a room");
          expect(note(panel)).not.toContain("Vacation");
        });
      });
      describe("With no tracker", () => {
        it("says nothing of a tracked phone", async () => {
          const panel = await mountSeasonsPanel({ config: { [TRACKER_LIST]: undefined } });
          expect(note(panel)).not.toContain("tracked phone");
        });
      });
    });
    describe("With entities that keep the house at Home", () => {
      it("says whether each is on", async () => {
        const refs = ["ha:input_boolean.guests", "ha:switch.party", "ha:switch.gone"];
        const panel = await mountSeasonsPanel({
          config: { [KEEP_HOME]: refs },
          state: house({
            keepHome: [
              { ref: "ha:input_boolean.guests", on: true },
              { ref: "ha:switch.party", on: false },
              { ref: "ha:switch.gone" },
            ],
          }),
        });
        expect(listed(panel, KEEP_HOME)).toEqual([
          "Guest mode input_boolean.guests On now: it keeps the house occupied.",
          "switch.party Off now.",
          "switch.gone Not known now.",
        ]);
      });
    });
  });

  describe("zones", () => {
    describe("With a near-home zone that Home Assistant no longer has", () => {
      it("says that no near-home zone works until it is removed here", async () => {
        const panel = await mountSeasonsPanel({
          config: { [NEAR_ZONES]: ["ha:zone.near", "ha:zone.gone"] },
          state: {
            problems: [
              problemView({
                kind: "zone_missing",
                subject: { kind: "sensor", id: "ha:zone.gone" },
              }),
            ],
          },
        });
        expect(listed(panel, NEAR_ZONES)).toEqual([
          "Village zone.near",
          "zone.gone Not in Home Assistant. No near-home zone works until it is back or removed here.",
        ]);
        expect(deepText(panel.row(NEAR_ZONES))).not.toContain("heated as usual");
        const family = await mountSeasonsPanel({
          ...FAMILY,
          config: { [NEAR_ZONES]: ["ha:zone.gone"] },
          state: { problems: panel.state().problems },
        });
        expect(listed(family, NEAR_ZONES)).toEqual([
          "zone.gone Not in Home Assistant. No near-home zone works until it is back or an admin removes it.",
        ]);
        await panel.press(find(panel.row(NEAR_ZONES), "li:last-child .remove"));
        expect(deepText(panel.row(NEAR_ZONES))).toContain("heated as usual");
      });
    });
    describe("With a home zone picked as near-home zone", () => {
      it("is not offered", async () => {
        const panel = await mountSeasonsPanel({
          config: { [HOME_ZONES]: ["ha:zone.garden"] },
          client: entities(
            ["zone.home", "Home"],
            ["zone.garden", "Garden"],
            ["zone.school", "School"],
          ),
        });
        expect((await offered(panel, NEAR_ZONES)).names).toEqual(["School"]);
      });
    });
    describe("With near-home zones and `date`", () => {
      it("says that an entry warms the rooms for a while in Away, but not in a Vacation by hand", async () => {
        const panel = await mountSeasonsPanel({
          config: { [VACATION_END]: "date" },
        });
        const start =
          "When nobody is home and someone comes into one of these zones from farther away, the rooms are heated as usual for a while.";
        expect(deepText(find(panel.row(NEAR_ZONES), ".about"))).toBe(
          `${start} This interrupts Away and a vacation that began by itself, but not a vacation planned by hand. ${en["panel.presence.entry_forced"]}`,
        );
        await panel.choose(VACATION_END, "either");
        expect(deepText(find(panel.row(NEAR_ZONES), ".about"))).toBe(
          `${start} This interrupts Away and any vacation. ${en["panel.presence.entry_forced"]}`,
        );
      });
    });
  });

  describe("Vacation", () => {
    describe("With `arrival` or `either` and no trackers", () => {
      it("says that it ends at its date, as nobody's arrival can be seen", async () => {
        const note =
          "No tracker is set, so nobody's arrival can be seen: a planned vacation ends at its date.";
        for (const end of ["arrival", "either"]) {
          const panel = await mountSeasonsPanel({
            config: { [VACATION_END]: end, [TRACKER_LIST]: undefined },
            state: house({ trackers: [], tracked: false }),
          });
          expect(deepText(panel.row(VACATION_END))).toContain(note);
          await panel.choose(VACATION_END, "date");
          expect(deepText(panel.row(VACATION_END))).not.toContain(note);
        }
      });
    });
    describe("With a calendar chosen while the word is the default", () => {
      const none = { [CALENDAR]: undefined, [MATCH]: undefined } as const;
      const chosen = async (
        config: Readonly<Record<string, unknown>>,
        act?: (panel: SeasonsPanel) => Promise<void>,
      ) => {
        const panel = await mountSeasonsPanel({
          config: { ...none, ...config },
          client: entities(["ha:calendar.family", "Family"]),
        });
        await act?.(panel);
        const { pick } = await offered(panel, CALENDAR, "button.choose");
        await pick("Family");
        return panel;
      };
      const word = (panel: SeasonsPanel) =>
        (find(panel.row(MATCH), "input") as HTMLInputElement).value;
      it("fills the word in the house's language, before Save", async () => {
        const panel = await chosen({ "settings.language": "ru" });
        expect(word(panel)).toBe("Отпуск");
        expect(panel.saved(MATCH)).toBeUndefined();
        await panel.save();
        expect(panel.saved(MATCH)).toBe("Отпуск");
      });
      it("keeps the word of an English house", async () => {
        expect(word(await chosen({ "settings.language": "en" }))).toBe("Vacation");
      });
      it("takes the panel's language when the house has none set", async () => {
        const panel = await chosen({ "settings.language": undefined }, async ({ app }) => {
          emit(app, "hm-language", { language: "ru" });
          await settled(app);
        });
        expect(word(panel)).toBe("Отпуск");
      });
      it("keeps a word that somebody saved or typed", async () => {
        const saved = await chosen({ "settings.language": "ru", [MATCH]: "Trip" });
        expect(word(saved)).toBe("Trip");
        const typed = await chosen({ "settings.language": "ru" }, async (panel) => {
          const field = find(panel.row(MATCH), "input") as HTMLInputElement;
          field.focus();
          field.value = "Holiday";
          field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          field.blur();
          await settled(panel.app);
        });
        expect(word(typed)).toBe("Holiday");
      });
      it("puts the default back when the calendar is taken out again", async () => {
        const panel = await chosen({ "settings.language": "ru" });
        await panel.press(find(panel.row(CALENDAR), "button.remove"));
        expect(word(panel)).toBe("Vacation");
        expect(bar(panel)).toBeUndefined();
      });
    });

    describe("With a calendar set", () => {
      const EVENT = { title: "Trip to Rome", from: NOW + 5 * DAY, until: NOW + 9 * DAY };
      it("shows the event found, or that none matches in the next 14 days", async () => {
        const panel = await mountSeasonsPanel({ state: { ...house({ calendar: EVENT }) } });
        expect(deepText(panel.row(CALENDAR))).toContain(
          "Found: “Trip to Rome”, 22 Dec 13:00 – 26 Dec 13:00.",
        );
        await panel.arrive(house({ calendarRead: "read" }));
        expect(deepText(panel.row(CALENDAR))).toContain(
          "No event of the next 14 days that counts has “Trip” in its title. The calendar is read every 30 minutes.",
        );
      });
      it("shows as a warning that no event matches, and as a hint what was found", async () => {
        const panel = await mountSeasonsPanel({ state: house({ calendarRead: "read" }) });
        const warns = () => find(panel.row(CALENDAR), ".about").matches(".warns");
        expect(warns()).toBe(true);
        await panel.arrive(house({ calendar: EVENT, calendarRead: "read" }));
        expect(warns()).toBe(false);
      });
      it("says that there is no current reading, from its save until the first one", async () => {
        const panel = await mountSeasonsPanel({ config: { [CALENDAR]: undefined } });
        const note = () => deepText(find(panel.row(CALENDAR), ".about"));
        const calendar = "ha:calendar.family";
        // The state has the new setting before the house has looked at it, and then after.
        panel.elsewhere({ [CALENDAR]: calendar });
        await panel.arrive(house({}));
        expect(note()).toBe(
          "There is no current reading of the calendar, so its events are not known.",
        );
        await panel.arrive(house({ calendarRead: "unread" }));
        expect(note()).toBe(
          "There is no current reading of the calendar, so its events are not known.",
        );
        await panel.arrive(house({ calendarRead: "read" }));
        expect(note()).toContain("No event of the next 14 days");
      });
      it("says so too once questions fail, and that an event found earlier still counts", async () => {
        const panel = await mountSeasonsPanel({ state: house({ calendarRead: "read" }) });
        const note = () => find(panel.row(CALENDAR), ".about");
        await panel.arrive(house({ calendarRead: "unread" }));
        expect(deepText(note())).toBe(
          "There is no current reading of the calendar, so its events are not known.",
        );
        expect(note().matches(".warns")).toBe(false);
        await panel.arrive(house({ calendarRead: "unread", calendar: EVENT }));
        expect(deepText(note())).toContain("This is from an earlier reading and still counts");
      });
      it("says that it gives no events now, and still shows one of an earlier reading", async () => {
        const panel = await mountSeasonsPanel({ state: house({ calendarRead: "unavailable" }) });
        const note = () => deepText(find(panel.row(CALENDAR), ".about"));
        expect(note()).toBe(
          "The calendar is unavailable in Home Assistant now, so its events cannot be read.",
        );
        await panel.arrive(house({ calendarRead: "unavailable", calendar: EVENT }));
        expect(note()).toBe(
          "Found: “Trip to Rome”, 22 Dec 13:00 – 26 Dec 13:00. " +
            "This is from an earlier reading and still counts; the calendar gives nothing new now.",
        );
      });
      it("claims nothing while it is not in Home Assistant, not reachable or not saved", async () => {
        const missing = problemView({
          kind: "vacation_calendar_missing",
          subject: { kind: "sensor", id: "ha:calendar.family" },
        });
        const panel = await mountSeasonsPanel({ state: { problems: [missing] } });
        const note = () => deepText(find(panel.row(CALENDAR), ".about"));
        expect(note()).toBe("Not in Home Assistant, so it plans no vacation.");
        await panel.arrive({ problems: [], links: { z2m: true, ha: false } });
        expect(note()).toBe("The Home Assistant link is down, so the calendar cannot be read now.");
        await panel.arrive({ problems: [] });
        const field = find(panel.row(MATCH), "input") as HTMLInputElement;
        field.focus();
        field.value = "Holiday";
        field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        field.blur();
        await settled(panel.app);
        expect(note()).toBe("The calendar is read with these settings once you save.");
      });
    });
  });

  describe("draft", () => {
    describe("With a state message while a number is half typed", () => {
      it("keeps the text", async () => {
        const panel = await mountSeasonsPanel();
        const field = panel.input(DELAY);
        field.focus();
        field.value = "4";
        field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        await settled(panel.app);
        await panel.arrive({ season: autumn() });
        expect(panel.input(DELAY).value).toBe("4");
        expect(deepActive(document)).toBe(panel.input(DELAY));
      });
    });
    describe("With another admin's change to another field", () => {
      it("keeps both", async () => {
        const panel = await mountSeasonsPanel();
        await panel.type(DELAY, "45");
        panel.elsewhere({ [WINDOW]: 36 });
        await panel.arrive();
        await panel.save();
        expect([DELAY, WINDOW].map(panel.saved)).toEqual([45, 36]);
      });
    });
    describe("With the same field changed by both", () => {
      it('asks "Use theirs" or "Keep mine"', async () => {
        const panel = await mountSeasonsPanel();
        await panel.type(DELAY, "45");
        await panel.type(END_DELAY, "10");
        panel.elsewhere({ [DELAY]: 60, [END_DELAY]: 15 });
        await panel.save();
        expect(deepText(find(panel.row(DELAY), ".conflict"))).toContain("60 min");
        await panel.press(find(panel.row(DELAY), ".use-theirs"));
        await panel.press(find(panel.row(END_DELAY), ".keep-mine"));
        expect(panel.input(DELAY).value).toBe("60");
        await panel.save();
        expect([DELAY, END_DELAY].map(panel.saved)).toEqual([60, 10]);
      });
    });
  });

  describe("family", () => {
    describe("With the setting for how long a mode set by hand lasts", () => {
      it("says after the setting, in a part of its own, that it is for admins only", async () => {
        const panel = await mountSeasonsPanel(FAMILY);
        const part = find(panel.page(), ".part.lasts");
        expect(part.classList.contains("apart")).toBe(true);
        expect([...part.children].map((one) => one.localName)).toEqual(["hm-setting-rows", "span"]);
        expect(deepText(part.lastElementChild ?? part)).toBe(en["panel.admins_only"]);
      });
    });
    describe("With any admin control", () => {
      it("is locked with a hint; the season, mode and vacation controls work", async () => {
        const panel = await mountSeasonsPanel(FAMILY);
        const rows = findAll(panel.page(), "hm-setting-rows");
        expect(rows.length).toBeGreaterThan(0);
        for (const one of rows) {
          expect(findAll(one, "input, select, button")).toEqual([]);
          const section = one.closest("section");
          const hints = [...(section?.querySelectorAll(".lock-hint") ?? [])];
          expect(hints.map(deepText)).toEqual([en["panel.admins_only"]]);
        }
        expect(findAll(strip(panel), "input, select, button, .handle")).toEqual([]);
        expect(deepText(find(strip(panel), ".dates"))).toBe(
          "Summer from 15 May Winter from 1 November",
        );
        expect(deepText(panel.row(DELAY))).toContain("20 min");
        await panel.press(seasonButton(panel, "summer"));
        await panel.press(find(force(panel), ".save"));
        expect(panel.client.season.mock.calls).toEqual([["summer"]]);
        const mode = find(panel.page(), "hm-house-mode");
        await panel.press(find(mode, 'button[data-mode="away"]'));
        await panel.press(find(mode, ".mode-save"));
        // How long it lasts starts on the setting, which a family member sees as text.
        expect(panel.client.houseMode.mock.calls).toEqual([[{ mode: "away", until: "cleared" }]]);
        await panel.arrive({ houseMode: houseView({ planned: { from: NOW, until: NOW + DAY } }) });
        await panel.press(find(mode, ".vacation-clear"));
        expect(panel.client.clearVacation).toHaveBeenCalledOnce();
      });
      it("says that an admin can leave a room out of the house mode", async () => {
        const about = (panel: SeasonsPanel) => text(panel, ".vacation > p");
        expect(about(await mountSeasonsPanel(FAMILY))).toBe(en["panel.vacation.opt_out.family"]);
        expect(about(await mountSeasonsPanel())).toBe(en["panel.vacation.opt_out"]);
      });
      it("shows each tracker with its place, by its name", async () => {
        const panel = await mountSeasonsPanel(FAMILY);
        expect(listed(panel, TRACKER_LIST)).toEqual([
          "Ada At home. Counts as home now.",
          "Bob Not home. Counts as away now.",
        ]);
        expect(deepText(panel.row(SOURCE))).toBe(
          `${en["panel.setting.outdoor.source"]} ${NAMES["ha:weather.home"]}`,
        );
        expect(deepText(panel.row(METHOD))).toContain(en["panel.option.outdoor.method.min"]);
        expect(deepText(panel.row(FROST_TARGET))).toContain("Eco");
      });
    });
    describe("On opening", () => {
      it("reads no config", async () => {
        const panel = await mountSeasonsPanel(FAMILY);
        await panel.arrive();
        expect(panel.client.config).not.toHaveBeenCalled();
        expect(panel.client.entities).not.toHaveBeenCalled();
      });
    });
    describe("With a config that cannot be read", () => {
      it("says that the settings cannot be shown, and keeps the season and mode controls", async () => {
        const panel = await mountSeasonsPanel(FAMILY);
        const left = Object.entries(panel.state()).filter(([key]) => key !== "seasonsAndModes");
        await panel.push({
          ...(Object.fromEntries(left) as StateView),
          configState: "unreadable",
        });
        expect(text(panel, ".unread")).toBe(
          "The settings of this page cannot be read now, so they are not shown.",
        );
        expect(findAll(panel.page(), "hm-setting-rows")).toEqual([]);
        expect(maybe(panel.page(), "hm-season-force")).toBeDefined();
        expect(maybe(panel.page(), "hm-house-mode")).toBeDefined();
      });
    });
  });

  describe("for an admin", () => {
    describe("With a config that cannot be read", () => {
      it("says why, and shows no settings", async () => {
        const config = vi.fn<ApiClient["config"]>(() =>
          Promise.resolve({ ok: false, status: 409, error: apiError("config_unreadable") }),
        );
        const panel = await mountSeasonsPanel({ client: { config } });
        expect(text(panel, ".load-error")).toBe(en["error.config_unreadable"]);
        expect(findAll(panel.page(), "hm-setting-rows")).toEqual([]);
        expect(maybe(panel.page(), "hm-house-mode")).toBeDefined();
      });
    });
    describe("With one setting refused", () => {
      it("says why beside it, and keeps the draft", async () => {
        const panel = await mountSeasonsPanel();
        await panel.type(DELAY, "45");
        panel.refuse({ path: DELAY, code: "setting_out_of_range" });
        await panel.save();
        expect(maybe(panel.row(DELAY), ".field-error")).toBeDefined();
        expect(panel.input(DELAY).value).toBe("45");
        expect(toast(panel)).toBeUndefined();
      });
    });
    describe("With the page left while there are changes", () => {
      it("asks first", async () => {
        const asked: string[] = [];
        const panel = await mountSeasonsPanel({
          confirm: (question) => {
            asked.push(question);
            return false;
          },
        });
        await panel.type(DELAY, "45");
        panel.hash.set("#/rooms");
        await settled(panel.app);
        expect(asked).toEqual([en["panel.settings.leave_question"]]);
        expect(panel.input(DELAY).value).toBe("45");
      });
    });
  });
});

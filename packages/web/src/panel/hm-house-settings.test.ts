import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, NotifyServices, Result } from "../api.ts";
import { fail, houseView, ok } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { mountHousePanel } from "../../test/house-panel.ts";
import { unmountPanels } from "../../test/panel.ts";
import { DICTIONARIES } from "../i18n.ts";
import { deepActive } from "./modal.ts";

const { en } = DICTIONARIES;

const COMFORT = "presets.comfort";
const FROST = "presets.frost";
const ENDS = "settings.override_end";
const SET_TIME = "settings.override_duration_min";
const WINDOWS = "settings.window.enabled";
const OPEN_AFTER = "settings.window.open_debounce_s";
const WINDOW_TARGET = "settings.window.target";
const DROP = "settings.window.temperature.drop_c";
const PUSH = "settings.notifications.push";
const LANGUAGE = "settings.language";
const ZONE = "settings.timezone";
const STALE = "settings.sensor_stale_min";
const FLOOR = "settings.frost_floor_c";
const CHILD_LOCK = "settings.child_lock";

type HousePanel = Awaited<ReturnType<typeof mountHousePanel>>;

const advanced = ({ page }: HousePanel) => find(page(), "button.advanced");
const isOpen = (panel: HousePanel) => advanced(panel).getAttribute("aria-expanded") === "true";
const barNote = ({ page }: HousePanel) => deepText(find(page(), ".bar .unsaved-text"));
const saveButton = ({ page }: HousePanel) => find(page(), ".bar .save") as HTMLButtonElement;
const writes = ({ page }: HousePanel) => find(page(), ".writes");

afterEach(() => {
  unmountPanels();
});

describe("hm-house-settings", () => {
  describe("the page", () => {
    describe("For an admin", () => {
      it("has a heading for each group, in the order of the page", async () => {
        const { page } = await mountHousePanel();
        expect(findAll(page(), "h2").map(deepText)).toEqual(["House settings"]);
        expect(findAll(page(), "h3").map(deepText)).toEqual([
          "Presets",
          "Changes by hand",
          "Windows (house defaults)",
          "Notifications",
          "House",
          "Advanced",
        ]);
      });
    });
    describe("For a family member", () => {
      it("says that only an admin can open it, and reads nothing", async () => {
        const { page, client } = await mountHousePanel({ me: { role: "family" } });
        expect(deepText(page())).toBe(
          `${en["panel.settings.title"]} ${en["panel.settings.admins_only"]}`,
        );
        expect(client.config).not.toHaveBeenCalled();
        expect(client.notifyServices).not.toHaveBeenCalled();
      });
    });
  });

  describe("presets", () => {
    describe("With a changed Comfort", () => {
      it("says that schedules and rooms that use it follow, except rooms with their own", async () => {
        const panel = await mountHousePanel();
        const note = () => deepText(find(panel.page(), ".presets [role=status]"));
        expect(note()).toBe("");
        await panel.type(COMFORT, "21.5");
        expect(note()).toBe(en["panel.settings.presets_follow"]);
      });
    });
    describe("With a changed Frost that a target of the form uses", () => {
      it("shows the target with the unsaved temperature", async () => {
        const panel = await mountHousePanel({ config: { [WINDOW_TARGET]: "frost" } });
        await panel.type(FROST, "9.5");
        expect(deepText(find(panel.row(WINDOW_TARGET), 'option[value="frost"]'))).toBe(
          "Frost 9.5 °C",
        );
      });
    });
  });

  describe("changes", () => {
    describe('With "After a set time" chosen', () => {
      it("shows the set time; with another rule it stays, and a note says that only rooms with that rule use it", async () => {
        const panel = await mountHousePanel({ config: { [ENDS]: "timer", [SET_TIME]: 90 } });
        const note = en["panel.settings.set_time_rooms"];
        expect(panel.input(SET_TIME).value).toBe("90");
        expect(deepText(panel.row(SET_TIME))).not.toContain(note);
        await panel.choose(ENDS, "manual");
        expect(deepText(panel.row(SET_TIME))).toContain(note);
        await panel.type(SET_TIME, "45");
        await panel.save();
        expect([ENDS, SET_TIME].map(panel.saved)).toEqual(["manual", 45]);
      });
      it("writes no time that the configuration does not have", async () => {
        const panel = await mountHousePanel({ config: { [ENDS]: "timer", [SET_TIME]: undefined } });
        await panel.choose(ENDS, "manual");
        await panel.save();
        expect(panel.saved(ENDS)).toBe("manual");
        expect(panel.saved("settings")).not.toHaveProperty("override_duration_min");
      });
    });
  });

  describe("child lock", () => {
    const tracked = { houseMode: houseView({ tracked: true }) };
    describe("With when_away in a house with trackers", () => {
      it.each(["en", "ru"] as const)(
        "a note tied to the choice says when it opens by itself, in %s",
        async (language) => {
          const panel = await mountHousePanel({
            config: { [CHILD_LOCK]: "when_away" },
            state: tracked,
          });
          if (language === "ru") {
            find(panel.app, "hm-header", 'button[data-language="ru"]').click();
            await settled(panel.app);
          }
          const note = find(panel.row(CHILD_LOCK), ".about");
          expect(deepText(note)).toBe(DICTIONARIES[language]["panel.choice.child_lock.opens"]);
          expect(find(panel.row(CHILD_LOCK), "select").getAttribute("aria-describedby")).toBe(
            note.id,
          );
        },
      );
    });
    describe("With another policy chosen, and when_away chosen again", () => {
      it("the note goes and comes with the choice", async () => {
        const panel = await mountHousePanel({
          config: { [CHILD_LOCK]: "when_away" },
          state: tracked,
        });
        await panel.choose(CHILD_LOCK, "always");
        expect(maybe(panel.row(CHILD_LOCK), ".about")).toBeUndefined();
        await panel.choose(CHILD_LOCK, "when_away");
        expect(maybe(panel.row(CHILD_LOCK), ".about")).toBeDefined();
      });
    });
    describe("With when_away in a house without trackers", () => {
      it("has no note, as the lock never opens by itself", async () => {
        const panel = await mountHousePanel({
          config: { [CHILD_LOCK]: "when_away" },
          state: { houseMode: houseView({ tracked: false }) },
        });
        expect(maybe(panel.row(CHILD_LOCK), ".about")).toBeUndefined();
      });
    });
  });

  describe("windows", () => {
    describe("With open windows turned off", () => {
      it("keeps the other values open to change, and a note says that rooms which watch their windows themselves use them", async () => {
        const panel = await mountHousePanel();
        const notes = [en["panel.settings.windows_off"], en["panel.settings.windows_off_advanced"]];
        for (const note of notes) expect(deepText(panel.page())).not.toContain(note);
        await panel.turn(WINDOWS, false);
        expect(deepText(panel.row(WINDOWS))).toContain(notes[0]);
        expect(deepText(find(panel.page(), ".advanced-rows"))).toContain(notes[1]);
        expect(panel.input(OPEN_AFTER).value).toBe("45");
        await panel.type(DROP, "1.5");
        await panel.save();
        expect([WINDOWS, OPEN_AFTER, DROP].map(panel.saved)).toEqual([false, 45, 1.5]);
      });
      it("saves an edit made before, and nothing later that was not shown", async () => {
        const panel = await mountHousePanel();
        await panel.type(DROP, "1.5");
        await panel.turn(WINDOWS, false);
        expect(panel.input(DROP).value).toBe("1.5");
        await panel.save();
        expect(panel.saved(DROP)).toBe(1.5);
        await panel.type(DROP, "0.6");
        await panel.save();
        await panel.turn(WINDOWS, true);
        await panel.save();
        expect(panel.saved(DROP)).toBe(0.6);
      });
      it("leaves an open question about one of them", async () => {
        const panel = await mountHousePanel();
        await panel.type(OPEN_AFTER, "70");
        panel.elsewhere({ [OPEN_AFTER]: 20 });
        await panel.save();
        await panel.turn(WINDOWS, false);
        await panel.turn(WINDOWS, true);
        expect(maybe(panel.row(OPEN_AFTER), ".conflict")).toBeDefined();
        expect(saveButton(panel).disabled).toBe(true);
      });
    });
  });

  describe("notifications", () => {
    describe("With a push service that Home Assistant no longer has", () => {
      it("keeps it in the list and says so", async () => {
        const services = ["notify.phone_two"];
        const panel = await mountHousePanel({
          notifyServices: vi.fn<ApiClient["notifyServices"]>(() =>
            Promise.resolve(ok({ services })),
          ),
        });
        const list = find(panel.page(), "hm-push-list");
        expect(deepText(find(list, "li"))).toBe(`notify.phone_one ${en["panel.push.missing"]}`);
        await panel.type(COMFORT, "21.5");
        await panel.save();
        expect(panel.saved(PUSH)).toEqual(["notify.phone_one"]);
      });
    });
    describe("With Home Assistant not reachable", () => {
      it("shows the saved ones, and says why none can be added", async () => {
        const panel = await mountHousePanel({
          notifyServices: vi.fn<ApiClient["notifyServices"]>(() =>
            Promise.resolve(fail("ha_link_missing")),
          ),
        });
        const list = find(panel.page(), "hm-push-list");
        expect(deepText(find(list, "li"))).toBe("notify.phone_one");
        expect(deepText(list)).toContain(en["panel.push.link_down"]);
        expect(maybe(list, "button.add")).toBeUndefined();
      });
    });
    describe("With the page just opened, and nothing pressed", () => {
      it("leaves the focus alone when the services arrive", async () => {
        let answer: (result: Result<NotifyServices>) => void = () => undefined;
        const panel = await mountHousePanel({
          notifyServices: vi.fn<ApiClient["notifyServices"]>(
            () =>
              new Promise((resolve) => {
                answer = resolve;
              }),
          ),
        });
        const before = deepActive(document);
        answer(ok({ services: ["notify.phone_two"] }));
        await settled(panel.app);
        expect(maybe(panel.page(), "hm-push-list", "button.add")).toBeDefined();
        expect(before).toBeUndefined();
        expect(deepActive(document)).toBeUndefined();
      });
    });
    describe("With an answer that belongs to an earlier visit", () => {
      it("waits for the answer to this one", async () => {
        const answers: ((result: Result<NotifyServices>) => void)[] = [];
        const panel = await mountHousePanel({
          notifyServices: vi.fn<ApiClient["notifyServices"]>(
            () => new Promise((resolve) => answers.push(resolve)),
          ),
        });
        panel.hash.set("#/rooms");
        await settled(panel.app);
        panel.hash.set("#/settings");
        await settled(panel.app);
        expect(answers).toHaveLength(2);
        const list = () => deepText(find(panel.page(), "hm-push-list"));
        answers[0]?.(fail("ha_link_missing"));
        await settled(panel.app);
        expect(list()).not.toContain(en["panel.push.link_down"]);
        answers[1]?.(ok({ services: [] }));
        await settled(panel.app);
        expect(list()).toContain(en["panel.push.missing"]);
      });
    });
    describe("With the services to add listed, and the changes discarded", () => {
      it("closes that list", async () => {
        const panel = await mountHousePanel({
          notifyServices: vi.fn<ApiClient["notifyServices"]>(() =>
            Promise.resolve(ok({ services: ["notify.phone_two"] })),
          ),
        });
        await panel.type(COMFORT, "21.5");
        await panel.press(find(panel.page(), "hm-push-list", "button.add"));
        expect(maybe(panel.page(), "hm-push-list", "button.offer")).toBeDefined();
        await panel.press(find(panel.page(), ".bar .discard"));
        expect(maybe(panel.page(), "hm-push-list", "button.offer")).toBeUndefined();
      });
    });
    describe("With a service added", () => {
      it("saves it with the others", async () => {
        const services = ["notify.phone_one", "notify.phone_two"];
        const panel = await mountHousePanel({
          notifyServices: vi.fn<ApiClient["notifyServices"]>(() =>
            Promise.resolve(ok({ services })),
          ),
        });
        await panel.press(find(panel.page(), "hm-push-list", "button.add"));
        await panel.press(find(panel.page(), "hm-push-list", "button.offer"));
        await panel.save();
        expect(panel.saved(PUSH)).toEqual(services);
      });
    });
  });

  describe("house", () => {
    describe('With the time zone "From Home Assistant"', () => {
      it("names the zone in force and writes no key", async () => {
        const panel = await mountHousePanel({ state: { timeZone: "Asia/Tokyo" } });
        const zone = () => deepText(panel.row(ZONE));
        expect(zone()).not.toContain("Asia/Tokyo is in force");
        await panel.choose(ZONE, "");
        expect(zone()).toContain("Until you save, the time zone in force is Asia/Tokyo.");
        await panel.save();
        expect(zone()).toContain("The time zone in force is Asia/Tokyo.");
        expect(panel.saved("settings")).not.toHaveProperty("timezone");
      });
    });
    describe("With a change of the language", () => {
      it("says that names in Home Assistant change, not entity ids", async () => {
        const panel = await mountHousePanel();
        expect(deepText(panel.row(LANGUAGE))).not.toContain(en["panel.settings.language_names"]);
        await panel.choose(LANGUAGE, "en");
        expect(deepText(panel.row(LANGUAGE))).toContain(en["panel.settings.language_names"]);
      });
    });
  });

  describe("writes", () => {
    describe("With writes held", () => {
      it('says so, with "Release writes", which asks first and saves nothing else', async () => {
        const confirm = vi.fn(() => false);
        const panel = await mountHousePanel({
          config: { "settings.hold_writes": true },
          confirm,
        });
        await panel.type(COMFORT, "21.5");
        expect(deepText(writes(panel))).toBe(
          `${en["panel.settings.writes_held"]} ${en["panel.admin.release"]}`,
        );
        await panel.press(find(writes(panel), "button"));
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["header.release_question"]);
        expect(panel.client.hold).not.toHaveBeenCalled();
        confirm.mockReturnValue(true);
        await panel.press(find(writes(panel), "button"));
        expect(panel.client.hold).toHaveBeenCalledExactlyOnceWith(false);
        expect(panel.client.apply).not.toHaveBeenCalled();
        expect(panel.input(COMFORT).value).toBe("21.5");
        expect(barNote(panel)).toBe(en["panel.setup.unsaved"]);
      });
    });
    describe("With writes running", () => {
      it('offers "Stop writing", which asks first', async () => {
        const confirm = vi.fn(() => false);
        const panel = await mountHousePanel({ confirm });
        expect(deepText(writes(panel))).toBe(
          `${en["panel.settings.writes_running"]} ${en["panel.header.stop"]}`,
        );
        await panel.press(find(writes(panel), "button"));
        expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.header.stop_question"]);
        expect(panel.client.stopWriting).not.toHaveBeenCalled();
      });
      it("leaves the unsaved changes, which a later save adds to the stop", async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        await panel.press(find(writes(panel), "button"));
        await panel.arrive();
        expect(panel.input(COMFORT).value).toBe("21.5");
        await panel.save();
        expect(panel.saved("settings.hold_writes")).toBe(true);
        expect(panel.saved(COMFORT)).toBe(21.5);
      });
      it("keeps the focus on the button once they are stopped", async () => {
        const panel = await mountHousePanel();
        const button = find(writes(panel), "button");
        await panel.press(button);
        await panel.arrive();
        expect(deepText(button)).toBe(en["panel.admin.release"]);
        expect(deepActive(document)).toBe(button);
      });
    });
  });

  describe("heat source", () => {
    describe("Always", () => {
      it("says that the heat source's settings are on the Classic page for now", async () => {
        const { page } = await mountHousePanel();
        const note = find(page(), ".heat-source");
        expect(deepText(note)).toContain(en["panel.settings.heat_source"]);
        expect(find(note, "a.classic").getAttribute("href")).toBe("classic.html");
      });
    });
  });

  describe("save", () => {
    describe("With several fields changed", () => {
      it("saves them in one revision", async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        await panel.choose(ENDS, "manual");
        await panel.type(STALE, "120");
        await panel.save();
        expect(panel.client.apply).toHaveBeenCalledOnce();
        expect([COMFORT, ENDS, STALE].map(panel.saved)).toEqual([21.5, "manual", 120]);
        expect(maybe(panel.page(), ".bar")).toBeUndefined();
      });
    });
    describe("With one refused", () => {
      it("saves none, and shows the reason beside it", async () => {
        const panel = await mountHousePanel();
        const before = panel.config();
        await panel.type(COMFORT, "21.5");
        await panel.type(FLOOR, "8");
        panel.refuse({ path: FLOOR, code: "setting_out_of_range" });
        await panel.save();
        expect(panel.config()).toBe(before);
        expect(deepText(find(panel.row(FLOOR), ".field-error"))).toBe(
          "Type a number from 3 to 10 in steps of 0.1.",
        );
        expect(panel.input(COMFORT).value).toBe("21.5");
        expect(isOpen(panel)).toBe(false);
        expect(maybe(panel.page(), ".form-error")).toBeUndefined();
      });
      it('shows it also under a closed "Advanced", which opens, with the focus on Save', async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        expect(isOpen(panel)).toBe(false);
        panel.refuse({ path: STALE, code: "setting_out_of_range" });
        await panel.save();
        expect(isOpen(panel)).toBe(true);
        expect(find(panel.page(), ".advanced-rows").hidden).toBe(false);
        expect(deepText(find(panel.row(STALE), ".field-error"))).toBe(
          "Type a whole number from 10 to 1440.",
        );
        expect(deepActive(document)).toBe(saveButton(panel));
      });
      it('says so beside "Advanced" once that is closed again', async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        panel.refuse({ path: STALE, code: "setting_out_of_range" });
        await panel.save();
        const waits = en["panel.settings.advanced_waits"];
        expect(deepText(panel.page())).not.toContain(waits);
        await panel.press(advanced(panel));
        expect(isOpen(panel)).toBe(false);
        expect(deepText(panel.page())).toContain(waits);
      });
    });
    describe('With the same field of a closed "Advanced" changed by someone else', () => {
      it("opens it, and the question takes the focus", async () => {
        const panel = await mountHousePanel();
        await panel.type(STALE, "120");
        panel.elsewhere({ [STALE]: 200 });
        await panel.save();
        expect(isOpen(panel)).toBe(true);
        expect(deepActive(document)).toBe(find(panel.row(STALE), ".conflict"));
      });
    });
    describe('With a question in "Advanced", closed again, and one before it answered', () => {
      it("opens it for the question that is left", async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        await panel.type(STALE, "120");
        panel.elsewhere({ [COMFORT]: 23, [STALE]: 200 });
        await panel.save();
        await panel.press(advanced(panel));
        expect(isOpen(panel)).toBe(false);
        await panel.press(find(panel.row(COMFORT), ".keep-mine"));
        expect(isOpen(panel)).toBe(true);
        expect(deepActive(document)).toBe(find(panel.row(STALE), ".conflict"));
      });
    });
    describe('With a refused text in "Advanced", which is then closed', () => {
      it('says beside "Advanced" that something in it keeps Save waiting', async () => {
        const panel = await mountHousePanel();
        await panel.press(advanced(panel));
        await panel.type(STALE, "soon");
        await panel.press(advanced(panel));
        expect(isOpen(panel)).toBe(false);
        expect(saveButton(panel).disabled).toBe(true);
        expect(deepText(panel.page())).toContain(en["panel.settings.advanced_waits"]);
      });
    });
    describe("With a refusal that names no field", () => {
      it("shows it on the page", async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        panel.client.apply.mockResolvedValueOnce(fail("store_locked"));
        await panel.save();
        expect(deepText(find(panel.page(), ".form-error"))).toBe(en["error.store_locked"]);
        expect(barNote(panel)).toBe(en["panel.settings.refused"]);
      });
    });
    describe("With a refusal far from the bar", () => {
      it("shows the missing time zone beside it, and names it in the bar", async () => {
        const panel = await mountHousePanel();
        await panel.choose(ZONE, "");
        panel.client.apply.mockResolvedValueOnce(fail("timezone_missing"));
        await panel.save();
        expect(deepText(find(panel.row(ZONE), ".field-error"))).toBe(
          en["panel.settings.timezone_missing"],
        );
        expect(maybe(panel.page(), ".form-error")).toBeUndefined();
        expect(barNote(panel)).toBe("Not saved. The page shows why beside: Time zone.");
      });
      it("names every one that was refused, in the order of the page", async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        panel.refuse(
          { path: FLOOR, code: "setting_out_of_range" },
          { path: COMFORT, code: "temperature_invalid" },
        );
        await panel.save();
        expect(barNote(panel)).toBe("Not saved. The page shows why beside: Comfort, Frost floor.");
      });
      const three = [COMFORT, FLOOR, STALE].map((path) => ({ path, code: "setting_out_of_range" }));
      const elsewhere = { path: "settings.heat_network", code: "type_invalid" };
      it("names the first two of more, and says that there are others", async () => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        panel.refuse(...three);
        await panel.save();
        expect(barNote(panel)).toBe(
          "Not saved. The page shows why beside: Comfort, Frost floor and others.",
        );
      });
      it.each([
        [three.slice(0, 1), "Comfort."],
        [three, "Comfort, Frost floor and others."],
      ])("says that the bottom of the page has a reason too (%#)", async (issues, named) => {
        const panel = await mountHousePanel();
        await panel.type(COMFORT, "21.5");
        panel.refuse(...issues, elsewhere);
        await panel.save();
        expect(deepText(find(panel.page(), ".form-error"))).toContain("settings.heat_network");
        expect(barNote(panel)).toBe(
          `Not saved. The page shows why beside: ${named} There is another reason at the bottom of the page.`,
        );
      });
    });
  });

  describe("reading the settings", () => {
    describe("Before the configuration is read", () => {
      it("shows that it is loading, and no empty group", async () => {
        const panel = await mountHousePanel({ hash: "#/rooms" });
        panel.client.config.mockReturnValueOnce(new Promise(() => undefined));
        panel.hash.set("#/settings");
        await settled(panel.app);
        expect(deepText(panel.page())).toContain(en["panel.picker.loading"]);
        expect(maybe(panel.page(), "section")).toBeUndefined();
      });
    });
    describe("With a configuration that cannot be read", () => {
      it("says why, and shows no empty group", async () => {
        const panel = await mountHousePanel({ hash: "#/rooms" });
        panel.client.config.mockResolvedValueOnce(fail("config_unreadable"));
        panel.hash.set("#/settings");
        await settled(panel.app);
        expect(deepText(find(panel.page(), ".load-error"))).toBe(en["error.config_unreadable"]);
        expect(deepText(panel.page())).not.toContain(en["panel.picker.loading"]);
        expect(maybe(panel.page(), "section")).toBeUndefined();
      });
    });
  });
});

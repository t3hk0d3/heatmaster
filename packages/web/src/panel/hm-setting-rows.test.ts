import type { EntityView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { entityView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { SETTINGS_SAMPLE, withValue } from "../../test/settings-sample.ts";
import "./hm-setting-rows.ts";
import type { HmSettingRows } from "./hm-setting-rows.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { deepActive } from "./modal.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { followedPresets, housePresets, settingsFields } from "./settings-form.ts";
import type { SettingsForm } from "./settings-form.ts";
import { entityListKey } from "./store.ts";

const { en, ru } = DICTIONARIES;

const FIELDS = [...MODES_FIELDS, ...HOUSE_FIELDS];
const SAMPLE = settingsFields(FIELDS, followedPresets).read(SETTINGS_SAMPLE);

const DELAY = "settings.house_modes.away.delay_min";
const MATCH = "settings.house_modes.vacation.calendar_match";
const UNREPORTING = "settings.house_modes.presence.unreporting";
const SOURCE = "settings.seasons.outdoor.source";
const ZONE = "settings.timezone";
const NOTIFY = "settings.house_modes.away.notify";
const PRESET_TARGET = "settings.house_modes.vacation.target";
const DEGREES_TARGET = "settings.house_modes.away.target";
const AFTER = "settings.house_modes.vacation.after_away_h";
const TRACKERS = "settings.house_modes.presence.trackers";
const HOME_ZONES = "settings.house_modes.presence.home_zones";
const NEAR_ZONES = "settings.house_modes.presence.near_zones";
const THRESHOLDS = "settings.seasons.outdoor.thresholds";
const QUIET = "settings.house_modes.away.quiet_hours";
const STARTS = "settings.seasons.starts";
const DROP = "settings.window.temperature.drop_c";

const NAMES = { "ha:weather.home": "Weather at home", "ha:person.one": "Ada" };

afterEach(() => {
  document.body.replaceChildren();
});

/** Rows as a page gives them, which takes every edit into the form as a page does. */
async function rows(ids: readonly string[], over: Partial<HmSettingRows> = {}) {
  const element = document.createElement("hm-setting-rows");
  const edits: SettingsForm[] = [];
  const told: { typing: boolean; reason: string | undefined } = {
    typing: false,
    reason: undefined,
  };
  Object.assign(element, {
    fields: ids.map((id) => {
      const field = FIELDS.find((one) => one.id === id);
      if (field === undefined) throw new Error(`no field ${id}`);
      return field;
    }),
    form: SAMPLE,
    locked: false,
    names: NAMES,
    presets: housePresets(SETTINGS_SAMPLE),
    ...over,
  });
  element.addEventListener("hm-edit-settings", ({ detail }) => {
    edits.push(detail.values);
    element.form = { ...element.form, ...detail.values };
  });
  element.addEventListener("hm-typing-text", ({ detail }) => {
    told.typing = detail.typing;
  });
  element.addEventListener("hm-invalid-text", ({ detail }) => {
    told.reason = detail.reason;
  });
  document.body.append(element);
  await settled(element);
  return { element, edits, told };
}

const row = (element: Element, id: string) => find(element, `.row[data-field="${id}"]`);
const within = (element: Element, id: string, selector: string) =>
  find(element, `.row[data-field="${id}"] ${selector}`);
const input = (element: Element, id: string, name = "number") =>
  within(element, id, `input.${name}`) as HTMLInputElement;
const CONTROLS = "input, select, button";
const controlsIn = (element: Element) => [...element.querySelectorAll<HTMLElement>(CONTROLS)];

/** The texts of the elements that the attribute names. */
function named(control: HTMLElement, attribute: string): string {
  const root = control.getRootNode() as ShadowRoot;
  const ids = control.getAttribute(attribute)?.split(" ") ?? [];
  return ids
    .map((id) => {
      const target = root.getElementById(id);
      if (target === null) throw new Error(`${attribute} names nothing: ${id}`);
      return deepText(target);
    })
    .join(" ");
}

function nameOf(control: HTMLElement): string {
  const label = control.getAttribute("aria-label") ?? named(control, "aria-labelledby");
  if (label !== "") return label;
  const root = control.getRootNode() as ShadowRoot;
  const own = [...root.querySelectorAll("label")].find((one) => one.htmlFor === control.id);
  return deepText(own ?? control.closest("label") ?? control);
}

async function type(element: HTMLElement, field: HTMLInputElement, text: string): Promise<void> {
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  await settled(element);
}

async function choose(element: HTMLElement, select: HTMLElement, value: string): Promise<void> {
  (select as HTMLSelectElement).value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await settled(element);
}

async function press(element: HTMLElement, button: HTMLElement): Promise<void> {
  button.focus();
  button.click();
  await settled(element);
}

async function leave(element: HTMLElement): Promise<void> {
  deepActive(document)?.blur();
  await settled(element);
}

/** Each kind: a field, what its controls hold, its unit, and its value as a text. */
const KINDS = [
  ["number", DELAY, ["20"], "min", "20 min"],
  ["text", MATCH, ["Trip"], undefined, "Trip"],
  ["choice", UNREPORTING, ["home"], undefined, "Counts as home"],
  ["choice of an entity", SOURCE, [], undefined, "Weather at home"],
  ["choice of a time zone", ZONE, ["Europe/Amsterdam"], undefined, "Europe/Amsterdam"],
  ["toggle", NOTIFY, ["true"], undefined, "On"],
  ["target, a preset", PRESET_TARGET, ["eco"], undefined, "Eco 18.0 °C"],
  ["target, degrees", DEGREES_TARGET, ["", "16.5"], "°C", "16.5 °C"],
  ["limit", AFTER, ["48", "false"], "h", "48 h"],
  ["refs", TRACKERS, [], undefined, "Ada, person.two"],
  [
    "thresholds",
    THRESHOLDS,
    ["10.1", "12.3"],
    "°C",
    "Allow heating below 10.1 °C, turn off again above 12.3 °C",
  ],
  ["quiet_hours", QUIET, ["true", "22:30", "06:15"], undefined, "22:30 to 06:15"],
] as const;

const labelOf = (id: string): string => {
  const field = FIELDS.find((one) => one.id === id);
  return field === undefined ? "" : en[field.label];
};

const valueOf = (control: HTMLElement): string =>
  control instanceof HTMLInputElement && control.type === "checkbox"
    ? String(control.checked)
    : (control as HTMLInputElement).value;

describe("hm-setting-rows", () => {
  describe("each kind", () => {
    describe("With a value, for an admin", () => {
      it.each(KINDS)(
        "shows it in a control with a label and its unit (%s)",
        async (_, id, values, unit, text) => {
          const { element } = await rows([id]);
          const shown = row(element, id);
          expect(deepText(shown)).toContain(labelOf(id));
          const controls = controlsIn(shown);
          expect(controls.length).toBeGreaterThan(0);
          const typed = controls.filter((control) => !control.matches("button"));
          expect(typed.map(valueOf)).toEqual(values);
          // A list or an entity stands as text beside its buttons.
          if (values.length === 0) {
            for (const part of text.split(", ")) expect(deepText(shown)).toContain(part);
          }
          for (const control of controls) expect(nameOf(control)).not.toBe("");
          for (const field of typed.filter((one) => one.matches("[inputmode]"))) {
            expect(named(field, "aria-describedby")).toBe(unit);
          }
          if (unit !== undefined) expect(deepText(shown)).toContain(unit);
        },
      );
    });

    describe("For a family member", () => {
      it.each(KINDS)("shows the value locked (%s)", async (_, id, _values, _unit, text) => {
        const { element } = await rows([id], { locked: true });
        const shown = row(element, id);
        expect(deepText(find(shown, ".label"))).toBe(labelOf(id));
        expect(deepText(find(shown, ".value"))).toBe(text);
        expect(maybe(shown, ".value svg")).toBeDefined();
        expect(controlsIn(shown)).toEqual([]);
      });
    });

    describe("With a refusal or an open question for the field", () => {
      it.each(KINDS)(
        "shows it beside the control, and names it for a screen reader (%s)",
        async (_, id, _values, _unit, text) => {
          const { element } = await rows([id, STARTS], {
            refused: new Map([[id, ["No good."]]]),
            conflict: [{ field: id, theirs: SAMPLE, parts: [] }],
          });
          const shown = row(element, id);
          expect(deepText(find(shown, '.field-error[role="alert"]'))).toBe("No good.");
          const theirs = en["panel.conflict.theirs"].replace("{value}", text);
          expect(deepText(find(shown, ".conflict .theirs"))).toBe(theirs);
          const controls = controlsIn(shown).filter((one) => one.closest(".conflict") === null);
          expect(controls.length).toBeGreaterThan(0);
          for (const control of controls) {
            const described = named(control, "aria-describedby");
            expect(described).toContain("No good.");
            expect(described).toContain(theirs);
          }
          for (const field of controls.filter((one) => !one.matches("button"))) {
            expect(field.getAttribute("aria-invalid")).toBe("true");
          }
          expect(maybe(row(element, STARTS), ".field-error, .conflict")).toBeUndefined();
        },
      );
      it("the answers go to the page", async () => {
        const { element } = await rows([DELAY], {
          conflict: [{ field: DELAY, theirs: SAMPLE, parts: [] }],
        });
        const answered = vi.fn();
        element.addEventListener("hm-answer-setting", ({ detail }) => {
          answered(detail);
        });
        within(element, DELAY, ".use-theirs").click();
        within(element, DELAY, ".keep-mine").click();
        expect(answered.mock.calls).toEqual([
          [{ id: DELAY, answer: "theirs" }],
          [{ id: DELAY, answer: "mine" }],
        ]);
      });
    });

    describe("In Russian", () => {
      it("shows and takes a decimal comma", async () => {
        const { element, edits } = await rows([DROP, THRESHOLDS], { language: "ru" });
        expect(input(element, DROP).value).toBe("0,6");
        expect(input(element, THRESHOLDS, "below").value).toBe("10,1");
        expect(deepText(row(element, DROP))).toContain(ru["panel.setting.window.drop"]);
        await type(element, input(element, DROP), "0,8");
        await leave(element);
        expect(edits).toEqual([{ [DROP]: "0.8" }]);
      });
    });

    describe("While a save runs", () => {
      it.each(KINDS)("keeps the controls, and lets nobody use them (%s)", async (_, id) => {
        const { element } = await rows([id], { busy: true });
        const controls = controlsIn(row(element, id));
        expect(controls.length).toBeGreaterThan(0);
        for (const control of controls) expect(control.closest("[inert]")).not.toBeNull();
        element.busy = false;
        await settled(element);
        expect(maybe(element, "[inert]")).toBeUndefined();
      });
    });
  });

  describe("a typed text", () => {
    describe("With a number in its range", () => {
      it("is told from the first key on, and taken when its field is left", async () => {
        const { element, edits, told } = await rows([DELAY]);
        await type(element, input(element, DELAY), "045");
        expect(told.typing).toBe(true);
        expect(edits).toEqual([]);
        await leave(element);
        expect(edits).toEqual([{ [DELAY]: "45" }]);
        expect(told).toEqual({ typing: false, reason: undefined });
        expect(input(element, DELAY).value).toBe("45");
      });
      it("is taken by takeText too", async () => {
        const { element, edits } = await rows([DELAY]);
        await type(element, input(element, DELAY), "45");
        element.takeText();
        expect(edits).toEqual([{ [DELAY]: "45" }]);
      });
    });
    describe("With one that the core would refuse", () => {
      it.each([
        [DELAY, "", "Type a whole number from 0 to 240."],
        [DELAY, "soon", "Type a whole number from 0 to 240."],
        [DELAY, "20.5", "Type a whole number from 0 to 240."],
        [DELAY, "241", "Type a whole number from 0 to 240."],
        [DROP, "0.65", "Type a number from 0.1 to 3 in steps of 0.1."],
        [DEGREES_TARGET, "16.2", "Type a temperature from 4 to 35 in steps of 0.5."],
        [AFTER, "0", "Type a whole number from 1 to 336."],
      ])("stays in its field with the reason (%s: “%s”)", async (id, text, reason) => {
        const { element, edits, told } = await rows([id]);
        await type(element, input(element, id), text);
        expect(maybe(element, ".field-error")).toBeUndefined();
        await leave(element);
        expect(edits).toEqual([]);
        expect(told.reason).toBe(reason);
        const field = input(element, id);
        expect(field.value).toBe(text);
        expect(field.getAttribute("aria-invalid")).toBe("true");
        expect(named(field, "aria-describedby")).toContain(reason);
      });
      it("goes with a change of `resets`", async () => {
        const { element, told } = await rows([DELAY]);
        await type(element, input(element, DELAY), "soon");
        await leave(element);
        element.resets += 1;
        await settled(element);
        expect(input(element, DELAY).value).toBe("20");
        expect(told).toEqual({ typing: false, reason: undefined });
      });
      it("goes with a row that is no longer shown", async () => {
        const { element, told } = await rows([DELAY, DROP]);
        await type(element, input(element, DELAY), "soon");
        await leave(element);
        element.fields = element.fields.filter(({ id }) => id === DROP);
        await settled(element);
        expect(told).toEqual({ typing: false, reason: undefined });
      });
      it("goes when the other person's value is taken", async () => {
        const { element, told } = await rows([DELAY], {
          conflict: [{ field: DELAY, theirs: SAMPLE, parts: [] }],
        });
        await type(element, input(element, DELAY), "soon");
        await leave(element);
        within(element, DELAY, ".use-theirs").click();
        await settled(element);
        expect(told).toEqual({ typing: false, reason: undefined });
      });
    });
    describe("With a title of events", () => {
      it("is taken without the spaces around it", async () => {
        const { element, edits } = await rows([MATCH]);
        await type(element, input(element, MATCH, "text"), "  Ski trip ");
        await leave(element);
        expect(edits).toEqual([{ [MATCH]: "Ski trip" }]);
      });
      it("is refused when it is empty or too long", async () => {
        const { element, edits, told } = await rows([MATCH]);
        for (const text of ["  ", "x".repeat(65)]) {
          await type(element, input(element, MATCH, "text"), text);
          await leave(element);
          expect(told.reason).toBe(en["issue.name_invalid"]);
        }
        expect(edits).toEqual([]);
      });
    });
  });

  describe("the two thresholds", () => {
    const go = async (element: HTMLElement, to: HTMLElement) => {
      to.focus();
      await settled(element);
    };
    it("each has its own label", async () => {
      const { element } = await rows([THRESHOLDS]);
      expect(nameOf(input(element, THRESHOLDS, "below"))).toBe("Allow heating below");
      expect(nameOf(input(element, THRESHOLDS, "above"))).toBe("Turn off again above");
    });
    describe("With both typed, valid only together", () => {
      it("are taken once the pair is left", async () => {
        const { element, edits, told } = await rows([THRESHOLDS]);
        await type(element, input(element, THRESHOLDS, "below"), "20");
        await go(element, input(element, THRESHOLDS, "above"));
        expect(told.reason).toBeUndefined();
        expect(edits).toEqual([]);
        await type(element, input(element, THRESHOLDS, "above"), "22");
        await leave(element);
        expect(edits).toEqual([{ [THRESHOLDS]: { below: "20", above: "22" } }]);
        expect(told).toEqual({ typing: false, reason: undefined });
      });
    });
    describe("With one that is too near the other", () => {
      it("says what the difference may be", async () => {
        const { element, edits, told } = await rows([THRESHOLDS]);
        await type(element, input(element, THRESHOLDS, "below"), "12.2");
        await leave(element);
        expect(edits).toEqual([]);
        expect(told.reason).toContain("“Turn off again above” must be 0.5 to 10 degrees higher");
      });
    });
    describe("With one that is out of its range", () => {
      it("names its limits", async () => {
        const { element, told } = await rows([THRESHOLDS]);
        await type(element, input(element, THRESHOLDS, "below"), "26");
        await leave(element);
        expect(told.reason).toContain("“Allow heating below” must be a number from -10 to 25");
      });
    });
  });

  describe("quiet hours", () => {
    describe("With both times exchanged", () => {
      it("are taken once the pair is left, as the clock shows them", async () => {
        const { element, edits } = await rows([QUIET]);
        await type(element, input(element, QUIET, "from"), "6.15");
        input(element, QUIET, "to").focus();
        await type(element, input(element, QUIET, "to"), "2230");
        await leave(element);
        expect(edits).toEqual([{ [QUIET]: { on: "on", from: "06:15", to: "22:30" } }]);
      });
    });
    describe("With no time, or the same one twice", () => {
      it("say why they cannot be taken", async () => {
        const { element, edits, told } = await rows([QUIET]);
        await type(element, input(element, QUIET, "from"), "late");
        await leave(element);
        expect(told.reason).toBe(en["panel.slot.not_time"]);
        await type(element, input(element, QUIET, "from"), "06:15");
        await leave(element);
        expect(told.reason).toBe(en["issue.quiet_hours_invalid"]);
        expect(edits).toEqual([]);
      });
    });
    describe("Turned off", () => {
      it("hide the times, let go of what is typed, and keep the saved ones for later", async () => {
        const { element, edits, told } = await rows([QUIET]);
        await type(element, input(element, QUIET, "from"), "late");
        await leave(element);
        await press(element, input(element, QUIET, "on"));
        expect(edits).toEqual([{ [QUIET]: { on: "off", from: "22:30", to: "06:15" } }]);
        expect(told.reason).toBeUndefined();
        expect(maybe(element, "input.from")).toBeUndefined();
        element.locked = true;
        await settled(element);
        expect(deepText(row(element, QUIET))).toContain(en["panel.rows.quiet_hours.none"]);
      });
    });
  });

  describe("a pair of texts", () => {
    const THRESHOLD_TEXTS = {
      id: THRESHOLDS,
      first: "below",
      second: "above",
      good: "9",
      taken: { below: "9", above: "12.3" },
      bad: "26",
      reason: "“Allow heating below” must be a number from -10 to 25 in steps of 0.1.",
    };
    const TIME_TEXTS = {
      id: QUIET,
      first: "from",
      second: "to",
      good: "2300",
      taken: { on: "on", from: "23:00", to: "06:15" },
      bad: "late",
      reason: en["panel.slot.not_time"],
    };
    describe.each([THRESHOLD_TEXTS, TIME_TEXTS])(
      "With only the first typed ($id)",
      ({ id, first, second, good, taken, bad, reason }) => {
        const throughSecond = async (text: string) => {
          const mounted = await rows([id]);
          const { element } = mounted;
          await type(element, input(element, id, first), text);
          input(element, id, second).focus();
          await settled(element);
          return mounted;
        };
        const enter = async (element: HTMLElement) => {
          const init = { key: "Enter", bubbles: true, composed: true };
          input(element, id, second).dispatchEvent(new KeyboardEvent("keydown", init));
          await settled(element);
        };
        it("takes it when the untouched second is left", async () => {
          const { element, edits, told } = await throughSecond(good);
          expect(edits).toEqual([]);
          await leave(element);
          expect(edits).toEqual([{ [id]: taken }]);
          expect(told).toEqual({ typing: false, reason: undefined });
        });
        it("refuses it when the untouched second is left", async () => {
          const { element, edits, told } = await throughSecond(bad);
          expect(told.reason).toBeUndefined();
          await leave(element);
          expect(edits).toEqual([]);
          expect(told).toEqual({ typing: true, reason });
          expect(deepText(row(element, id))).toContain(reason);
        });
        it("takes it on Enter in the untouched second", async () => {
          const { element, edits } = await throughSecond(good);
          await enter(element);
          expect(edits).toEqual([{ [id]: taken }]);
        });
        it("refuses it on Enter in the untouched second", async () => {
          const { element, edits, told } = await throughSecond(bad);
          await enter(element);
          expect(edits).toEqual([]);
          expect(told.reason).toBe(reason);
        });
      },
    );
  });

  describe("a limit", () => {
    const none = (element: Element) => input(element, AFTER, "none");
    describe("Turned off, and on again", () => {
      it("hides the number, and starts from the one it had", async () => {
        const { element, edits } = await rows([AFTER]);
        expect(nameOf(none(element))).toBe(en["panel.option.vacation.after_away.none"]);
        await press(element, none(element));
        expect(maybe(element, "input.number")).toBeUndefined();
        await press(element, none(element));
        expect(edits).toEqual([{ [AFTER]: "none" }, { [AFTER]: "48" }]);
        expect(input(element, AFTER).value).toBe("48");
      });
    });
    describe("With none so far", () => {
      it("starts from a usual number", async () => {
        const { element, edits } = await rows([AFTER], { form: { ...SAMPLE, [AFTER]: "none" } });
        await press(element, none(element));
        expect(edits).toEqual([{ [AFTER]: "24" }]);
      });
      it("says so to a family member", async () => {
        const { element } = await rows([AFTER], {
          form: { ...SAMPLE, [AFTER]: "none" },
          locked: true,
        });
        expect(deepText(find(row(element, AFTER), ".value"))).toBe("Never by itself");
      });
    });
    describe("With a refused text", () => {
      it("lets go of it", async () => {
        const { element, told } = await rows([AFTER]);
        await type(element, input(element, AFTER), "0");
        await leave(element);
        await press(element, none(element));
        expect(told).toEqual({ typing: false, reason: undefined });
      });
    });
  });

  describe("about", () => {
    const about = { [TRACKERS]: { "ha:person.two": "Not home." } };
    describe("With something to say about an entity of a list", () => {
      it("says it under its name", async () => {
        const { element } = await rows([TRACKERS], { about });
        const items = findAll(element, "li").map(deepText);
        expect(items).toEqual(["Ada person.one", "person.two Not home."]);
      });
      it("gives a family member a line for each", async () => {
        const { element } = await rows([TRACKERS], { about, locked: true });
        expect(findAll(element, "li").map(deepText)).toEqual(["Ada", "person.two Not home."]);
        expect(controlsIn(row(element, TRACKERS))).toEqual([]);
      });
    });
    describe("With a note about a field", () => {
      it("shows it to a family member too", async () => {
        const { element } = await rows([DELAY], { notes: { [DELAY]: "A note." }, locked: true });
        expect(deepText(row(element, DELAY))).toContain("A note.");
      });
    });
  });

  describe("a target", () => {
    const select = (element: Element, id: string) => within(element, id, "select");
    describe("With the presets to choose from", () => {
      it("shows the house's temperature of each", async () => {
        const { element } = await rows([PRESET_TARGET]);
        const options = findAll(row(element, PRESET_TARGET), "option").map(deepText);
        expect(options).toEqual([
          "Comfort 21.0 °C",
          "Eco 18.0 °C",
          "Frost 8.0 °C",
          "A temperature…",
        ]);
      });
    });
    describe("With a temperature chosen instead of a preset", () => {
      it("starts from the one the preset has", async () => {
        const { element, edits } = await rows([PRESET_TARGET]);
        await choose(element, select(element, PRESET_TARGET), "");
        expect(edits).toEqual([{ [PRESET_TARGET]: "18" }]);
        expect(input(element, PRESET_TARGET).value).toBe("18");
      });
    });
    describe("With a preset chosen instead of a temperature", () => {
      it("takes it, and lets go of a refused text", async () => {
        const { element, edits, told } = await rows([DEGREES_TARGET]);
        await type(element, input(element, DEGREES_TARGET), "99");
        await leave(element);
        await choose(element, select(element, DEGREES_TARGET), "frost");
        expect(edits).toEqual([{ [DEGREES_TARGET]: "frost" }]);
        expect(told).toEqual({ typing: false, reason: undefined });
        expect(maybe(element, "input.number")).toBeUndefined();
      });
    });
  });

  describe("a choice", () => {
    describe("With another option chosen", () => {
      it("takes it", async () => {
        const { element, edits } = await rows([UNREPORTING]);
        await choose(element, within(element, UNREPORTING, "select"), "away");
        expect(edits).toEqual([{ [UNREPORTING]: "away" }]);
      });
    });
    describe("With a value that is none of the options", () => {
      it("shows it as it is", async () => {
        const { element } = await rows([UNREPORTING], {
          form: { ...SAMPLE, [UNREPORTING]: "guess" },
        });
        const select = within(element, UNREPORTING, "select") as HTMLSelectElement;
        expect(select.value).toBe("guess");
        expect(select.options.length).toBe(4);
      });
    });
    describe("With a toggle", () => {
      it("takes it", async () => {
        const { element, edits } = await rows([NOTIFY]);
        await press(element, within(element, NOTIFY, "input"));
        expect(edits).toEqual([{ [NOTIFY]: false }]);
      });
    });
    describe("With the time zone", () => {
      it("offers Home Assistant's first, which is none here", async () => {
        const { element, edits } = await rows([ZONE]);
        const [first] = findAll(row(element, ZONE), "option");
        expect(first && deepText(first)).toBe(en["panel.option.timezone.none"]);
        await choose(element, within(element, ZONE, "select"), "");
        expect(edits).toEqual([{ [ZONE]: "" }]);
      });
    });
  });

  describe("entities", () => {
    const listed = (filter: Parameters<typeof entityListKey>[0], value: readonly EntityView[]) =>
      new Map([[entityListKey(filter), { kind: "loaded", value } as const]]);
    const ANYTHING = listed({}, [
      entityView({ entityId: "person.one", name: "Ada" }),
      entityView({ entityId: "person.three", name: "Grace" }),
      entityView({ entityId: "light.hall", name: "Hall light" }),
      entityView({ entityId: "weather.sea", name: "Weather at sea" }),
    ]);
    const offered = (element: Element) =>
      findAll(element, "hm-entity-picker", "button.entity").map((one) => one.dataset.entity);
    const pick = async (element: HTMLElement, id: string) => {
      find(element, "hm-entity-picker", `button.entity[data-entity="${id}"]`).click();
      await settled(element);
    };

    describe("With one added to a list", () => {
      it("offers those that fit and are not listed", async () => {
        const { element } = await rows([TRACKERS], { entities: ANYTHING });
        const loaded = vi.fn();
        element.addEventListener("hm-load-entities", ({ detail }) => {
          loaded(detail.filter);
        });
        await press(element, within(element, TRACKERS, "button.add"));
        expect(loaded).toHaveBeenCalledExactlyOnceWith({});
        expect(offered(element)).toEqual(["person.three"]);
      });
      it("shows its name before it is saved, and gives the focus back", async () => {
        const { element, edits } = await rows([TRACKERS], { entities: ANYTHING });
        await press(element, within(element, TRACKERS, "button.add"));
        await pick(element, "person.three");
        expect(edits).toEqual([
          { [TRACKERS]: ["ha:person.one", "ha:person.two", "ha:person.three"] },
        ]);
        expect(findAll(row(element, TRACKERS), "li .name").map(deepText)).toEqual([
          "Ada",
          "person.two",
          "Grace",
        ]);
        expect(maybe(element, "hm-entity-picker", "dialog")).toBeUndefined();
        expect(deepActive(document)).toBe(within(element, TRACKERS, "button.add"));
      });
    });
    describe("With a zone of the other list", () => {
      it("does not offer it", async () => {
        const zones = ["home", "garden", "near", "work"].map((id) =>
          entityView({ entityId: `zone.${id}`, name: id }),
        );
        const { element } = await rows([HOME_ZONES, NEAR_ZONES], {
          entities: listed({ domain: "zone" }, zones),
        });
        await press(element, within(element, NEAR_ZONES, "button.add"));
        expect(offered(element)).toEqual(["zone.work"]);
      });
    });
    describe("With one removed", () => {
      it("goes, and the focus goes on to the next, at last to Add", async () => {
        const { element, edits } = await rows([TRACKERS]);
        const remove = within(element, TRACKERS, "button.remove");
        expect(nameOf(remove)).toBe("Remove Ada");
        await press(element, remove);
        expect(edits).toEqual([{ [TRACKERS]: ["ha:person.two"] }]);
        const next = within(element, TRACKERS, "button.remove");
        expect(nameOf(next)).toBe("Remove person.two");
        expect(deepActive(document)).toBe(next);
        await press(element, next);
        expect(deepText(row(element, TRACKERS))).toContain(en["panel.value.none"]);
        expect(deepActive(document)).toBe(within(element, TRACKERS, "button.add"));
      });
    });
    describe("With one chosen for a setting that has one or none", () => {
      it("takes it and shows its name", async () => {
        const { element, edits } = await rows([SOURCE], { entities: ANYTHING });
        await press(element, within(element, SOURCE, "button.choose"));
        expect(offered(element)).toEqual(["weather.sea"]);
        await pick(element, "weather.sea");
        expect(edits).toEqual([{ [SOURCE]: "ha:weather.sea" }]);
        expect(deepText(row(element, SOURCE))).toContain("Weather at sea");
      });
      it("removed, it says that there is none", async () => {
        const { element, edits } = await rows([SOURCE]);
        await press(element, within(element, SOURCE, "button.remove"));
        expect(edits).toEqual([{ [SOURCE]: "" }]);
        expect(deepText(row(element, SOURCE))).toContain(en["panel.option.outdoor.source.none"]);
        expect(deepActive(document)).toBe(within(element, SOURCE, "button.choose"));
      });
    });
    describe("Closed without a choice", () => {
      it("changes nothing", async () => {
        const { element, edits } = await rows([TRACKERS], { entities: ANYTHING });
        await press(element, within(element, TRACKERS, "button.add"));
        find(element, "hm-entity-picker", "button.close").click();
        await settled(element);
        expect(maybe(element, "hm-entity-picker", "dialog")).toBeUndefined();
        expect(edits).toEqual([]);
      });
    });
  });

  describe("a field that the page draws", () => {
    const PUSH = "settings.notifications.push";
    it("has its label, reason and question here, and the page's control in its slot", async () => {
      const { element } = await rows([STARTS, PUSH], {
        refused: new Map([[STARTS, ["No good."]]]),
        conflict: [{ field: STARTS, theirs: SAMPLE, parts: [] }],
      });
      const shown = row(element, STARTS);
      expect(deepText(shown)).toContain(en["panel.setting.season_dates"]);
      expect(maybe(shown, `slot[name="${STARTS}"]`)).toBeDefined();
      expect(maybe(element, `slot[name="${PUSH}"]`)).toBeDefined();
      const group = find(shown, '[role="group"]:not(.conflict)');
      expect(named(group, "aria-labelledby")).toBe(en["panel.setting.season_dates"]);
      expect(named(group, "aria-describedby")).toContain("No good.");
      expect(named(group, "aria-describedby")).toContain(
        "Summer from 15 May, Winter from 1 November",
      );
    });
    it("shows its value as text while the page puts nothing there", async () => {
      const { element } = await rows([PUSH], { locked: true });
      expect(deepText(row(element, PUSH))).toContain("notify.phone_one");
    });
  });

  describe("With a note about a field", () => {
    it("shows it in the row, and ties the control to it", async () => {
      const { element } = await rows([ZONE], { notes: { [ZONE]: "In force: Asia/Tokyo." } });
      expect(deepText(row(element, ZONE))).toContain("In force: Asia/Tokyo.");
      expect(named(within(element, ZONE, "select"), "aria-describedby")).toBe(
        "In force: Asia/Tokyo.",
      );
    });
    it("shows it as a warning when the page says so, else as a hint", async () => {
      const notes = { [ZONE]: "Nothing found." };
      const look = async (warned: readonly string[]) => {
        const { element } = await rows([ZONE], { notes, warned });
        const note = within(element, ZONE, ".about");
        return [note.matches(".warns"), note.matches(".muted")];
      };
      expect(await look([ZONE])).toEqual([true, false]);
      expect(await look([])).toEqual([false, true]);
    });
  });

  describe("Without a form", () => {
    it("shows nothing, as the configuration is not read", async () => {
      const { element } = await rows([DELAY], { form: undefined });
      expect(maybe(element, ".row")).toBeUndefined();
    });
  });

  describe("With a document that lacks the keys", () => {
    it("shows the core's defaults", async () => {
      const form = settingsFields(FIELDS, followedPresets).read(
        withValue({}, "settings", undefined),
      );
      const { element } = await rows([DELAY, SOURCE], { form });
      expect(input(element, DELAY).value).toBe("30");
      expect(maybe(row(element, SOURCE), "button.remove")).toBeUndefined();
    });
  });
});

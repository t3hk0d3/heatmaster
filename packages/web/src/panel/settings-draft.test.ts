import { LitElement, html } from "lit";
import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import {
  apiError,
  configView,
  fail,
  fakeClient,
  ok,
  planView,
  stateView,
} from "../../test/builders.ts";
import { deepText, find, findAll, maybe, scrolledBy, settled } from "../../test/dom.ts";
import { SETTINGS_SAMPLE, withValue } from "../../test/settings-sample.ts";
import type { Language } from "../i18n.ts";
import { saveEdit } from "./config-form.ts";
import type { RawDocument } from "./config-form.ts";
import { deepActive } from "./modal.ts";
import "./hm-season-strip.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import type { PanelEvents } from "./panel-events.ts";
import { SettingsDraft } from "./settings-draft.ts";
import type { Loaded } from "./store.ts";

const DELAY = "settings.house_modes.away.delay_min";
const WINDOW = "settings.seasons.outdoor.window_h";
const STARTS = "settings.seasons.starts";
const FROST = "presets.frost";
const TARGET = "settings.window.target";
const TABLE = [...MODES_FIELDS, ...HOUSE_FIELDS];
const fieldsOf = (...ids: readonly string[]) => TABLE.filter(({ id }) => ids.includes(id));

/** A page with groups of rows, one of them with the season strip in its slot. */
class RowsHost extends LitElement {
  static override properties = {
    state: { attribute: false },
    error: { attribute: false },
    first: { attribute: false },
  };
  declare state: StateView | undefined;
  declare error: ApiError | undefined;
  /** Shows the first group. */
  declare first: boolean;
  me: MeView = { role: "admin" };
  entities: ReadonlyMap<string, Loaded<readonly EntityView[]>> = new Map();
  language: Language = "en";
  readonly settings: SettingsDraft;

  constructor() {
    super();
    this.state = undefined;
    this.error = undefined;
    this.first = true;
    this.settings = new SettingsDraft(this, {
      id: "modes",
      key: "modes_form",
      title: "panel.tabs.seasons",
      table: TABLE,
      heading: () => this.renderRoot.querySelector("h2"),
    });
    this.addEventListener("hm-edit-starts", (event) => {
      this.settings.edit({ [STARTS]: event.detail.starts });
    });
  }

  override render() {
    const context = { names: {}, viewed: { [DELAY]: "12", [WINDOW]: "6" } };
    const { settings } = this;
    const strip = (resets: number) =>
      html`<hm-season-strip
        .starts=${settings.form.form?.[STARTS] ?? []}
        .locked=${settings.locked}
        .resets=${resets}
      ></hm-season-strip>`;
    return html`<h2 tabindex="-1">Page</h2>
      ${this.first ? html`<section>${settings.rows(fieldsOf(DELAY), context)}</section>` : ""}
      <div>${settings.rows(fieldsOf(WINDOW), context)}</div>
      <article>${settings.rows(fieldsOf(STARTS), context, { [STARTS]: strip })}</article>
      <aside>${settings.rows(fieldsOf(FROST, TARGET), context)}</aside>
      ${settings.notes()} ${settings.bar()}`;
  }
}
customElements.define("test-rows-host", RowsHost);

afterEach(() => {
  document.body.replaceChildren();
});

/** Mounts the page before a server that holds the sample. */
async function mount(me: MeView = { role: "admin" }) {
  const held: { revision: number; config: RawDocument; refusal: ApiError | undefined } = {
    revision: 3,
    config: SETTINGS_SAMPLE,
    refusal: undefined,
  };
  const client = fakeClient({
    config: vi.fn(() =>
      Promise.resolve(ok(configView({ revision: held.revision, config: held.config }))),
    ),
    apply: vi.fn<ApiClient["apply"]>((request) => {
      if (held.refusal !== undefined)
        return Promise.resolve({ ok: false, status: 400, error: held.refusal });
      if (request.expectedRevision !== held.revision) {
        return Promise.resolve(fail("revision_conflict"));
      }
      held.config = request.config ?? {};
      held.revision += 1;
      return Promise.resolve(ok(planView({ revision: held.revision })));
    }),
  });
  const host = document.createElement("test-rows-host") as RowsHost;
  host.me = me;
  host.state = stateView({ revision: 3 });
  host.addEventListener("hm-load-config", (event) => {
    void client.config().then(event.detail.done);
  });
  host.addEventListener("hm-save-config", (event) => {
    const { base, edit, done } = event.detail;
    void saveEdit(client, base, edit).then((outcome) => {
      // The store has the refusal before the form hears of it.
      if (outcome.kind === "refused") host.error = held.refusal;
      done(outcome);
    });
  });
  document.body.append(host);
  await settled(host);
  const input = (group: "section" | "div") =>
    find(host, `${group} hm-setting-rows`, "input") as HTMLInputElement;
  return {
    host,
    held,
    client,
    input,
    type: async (group: "section" | "div", text: string, leave = true) => {
      const field = input(group);
      field.focus();
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      if (leave) field.blur();
      await settled(host);
    },
    save: async () => {
      const button = find(host, ".bar .save");
      button.focus();
      button.click();
      await settled(host);
    },
    /** Types the day of a start in the strip; `start`: its place in the year. */
    typeDay: async (text: string, start = 0) => {
      const day = findAll(host, "article hm-season-strip", "input.day")[start] as HTMLInputElement;
      day.focus();
      day.value = text;
      day.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      day.blur();
      await settled(host);
    },
    /** What the strip shows: the days, and its reason. */
    strip: () => ({
      days: findAll(host, "article hm-season-strip", "input.day").map(
        (day) => (day as HTMLInputElement).value,
      ),
      error: maybe(host, "article hm-season-strip", ".field-error"),
    }),
    saved: (path: string) =>
      path.split(".").reduce<unknown>((at, key) => (at as RawDocument)[key], held.config),
  };
}

describe("SettingsDraft", () => {
  describe("rows", () => {
    describe("For an admin", () => {
      it("shows the configuration, read once", async () => {
        const { input, client } = await mount();
        expect(input("section").value).toBe("20");
        expect(input("div").value).toBe("12");
        expect(client.config).toHaveBeenCalledTimes(1);
      });
    });
    describe("For a family member", () => {
      it("shows what the page gives, and reads no configuration", async () => {
        const { host, client } = await mount({ role: "family" });
        expect(deepText(find(host, "section hm-setting-rows", ".value"))).toBe("12 min");
        expect(client.config).not.toHaveBeenCalled();
      });
    });
  });

  describe("save", () => {
    describe("With a text whose field still has the focus", () => {
      it("takes it first, and writes it", async () => {
        const { host, type, save, saved } = await mount();
        await type("section", "45", false);
        await save();
        expect(saved(DELAY)).toBe(45);
        expect(host.settings.form.unsaved).toBe(false);
      });
    });
    describe("With a refused text in one group of rows", () => {
      it("waits until it is corrected, whatever the other group tells", async () => {
        const { host, type, save, client } = await mount();
        await type("section", "soon");
        await type("div", "6");
        expect(host.settings.invalid).toBe("Type a whole number from 0 to 240.");
        expect(host.settings.form.canSave).toBe(false);
        expect(deepText(find(host, ".bar .unsaved-text"))).toBe(host.settings.invalid);
        await save();
        expect(client.apply).not.toHaveBeenCalled();
        await type("section", "45");
        expect(host.settings.invalid).toBeUndefined();
        expect(host.settings.form.canSave).toBe(true);
      });
      it("no longer waits when that group leaves the page", async () => {
        const { host, type } = await mount();
        await type("section", "soon");
        host.first = false;
        await settled(host);
        expect(host.settings.invalid).toBeUndefined();
        expect(host.settings.form.unsaved).toBe(false);
      });
    });
    describe("With a refusal of a field", () => {
      it("shows it in that field's row", async () => {
        const { host, held, type, save } = await mount();
        const issue = { path: DELAY, code: "setting_out_of_range", message: "" };
        held.refusal = apiError("config_invalid", { issues: [issue] });
        await type("section", "45");
        await save();
        expect(deepText(find(host, "section hm-setting-rows", ".field-error"))).toBe(
          "Type a whole number from 0 to 240.",
        );
        expect(maybe(host, "div hm-setting-rows", ".field-error")).toBeUndefined();
        expect(deepText(find(host, ".bar .unsaved-text"))).toBe(
          "Not saved. The page shows why beside: Away starts when the house is empty for.",
        );
      });
    });
    describe("With the same field changed by someone else", () => {
      it("asks in its row, which takes the focus, and goes on with the answer", async () => {
        const { host, held, type, save, input } = await mount();
        await type("section", "45");
        held.config = withValue(SETTINGS_SAMPLE, DELAY, 60);
        held.revision += 1;
        await save();
        const question = find(host, "section hm-setting-rows", ".conflict");
        expect(deepText(host)).toContain("Theirs: 60 min");
        expect(deepActive(document)).toBe(question);
        find(host, "section hm-setting-rows", ".use-theirs").click();
        await settled(host);
        expect(input("section").value).toBe("60");
        expect(deepActive(document)).toBe(input("section"));
        expect(host.settings.form.unsaved).toBe(false);
      });
    });
  });

  describe("questions", () => {
    /** Both change a field of the first group and one of the second. */
    const both = async () => {
      const panel = await mount();
      await panel.type("section", "45");
      await panel.type("div", "9");
      const theirs = withValue(withValue(SETTINGS_SAMPLE, DELAY, 60), WINDOW, 18);
      panel.held.config = theirs;
      panel.held.revision += 1;
      return panel;
    };
    const question = (host: Element, group: "section" | "div") =>
      find(host, `${group} hm-setting-rows`, ".conflict");
    const answer = async (host: Element, group: "section" | "div", how: string) => {
      const button = find(host, `${group} hm-setting-rows`, how);
      button.focus();
      button.click();
      await settled(host);
    };
    describe("With one off screen after a save", () => {
      it("scrolls to it and puts the focus on it, so that a repeated Enter answers nothing", async () => {
        const { host, save } = await both();
        const scrolled = await scrolledBy(save);
        expect(deepActive(document)).toBe(question(host, "section"));
        expect(scrolled).toEqual([[question(host, "section"), { block: "nearest" }]]);
        deepActive(document)?.click();
        await settled(host);
        expect(host.settings.form.conflict).toHaveLength(2);
      });
    });
    describe("With one in each of two groups", () => {
      it("an answer leads to the next open one, wherever it is, and the last to its control", async () => {
        const { host, save, input } = await both();
        await save();
        await answer(host, "section", ".keep-mine");
        expect(deepActive(document)).toBe(question(host, "div"));
        await answer(host, "div", ".use-theirs");
        expect(deepActive(document)).toBe(input("div"));
      });
      it("an answer to the later one leads back to the one before", async () => {
        const { host, save } = await both();
        await save();
        await answer(host, "div", ".keep-mine");
        expect(deepActive(document)).toBe(question(host, "section"));
      });
    });
  });

  describe("the control in a slot", () => {
    describe("With a refused date, discarded", () => {
      it("shows the saved date again, without its reason", async () => {
        const { host, typeDay, strip } = await mount();
        const before = strip().days;
        await typeDay("99");
        expect(strip().error).toBeDefined();
        expect(host.settings.form.unsaved).toBe(true);
        host.settings.discard();
        await settled(host);
        expect(strip()).toEqual({ days: before, error: undefined });
        expect(host.settings.form.unsaved).toBe(false);
      });
    });
    describe("With a refused date, and the other person's dates taken", () => {
      it("shows those, without trying the refused date on them", async () => {
        const { host, held, typeDay, strip, type, save } = await mount();
        await typeDay("20");
        const theirs = [
          { from: "11-01", season: "winter" },
          { from: "05-10", season: "summer" },
        ];
        held.config = withValue(SETTINGS_SAMPLE, STARTS, theirs);
        held.revision += 1;
        await save();
        // Of the start that both have, so the strip would try it on their dates.
        await typeDay("99", 1);
        await type("div", "6");
        find(host, "article hm-setting-rows", ".use-theirs").click();
        await settled(host);
        expect(strip()).toEqual({ days: ["10", "1"], error: undefined });
        expect(host.settings.form.form?.[STARTS]).toEqual(theirs);
        expect(host.settings.invalid).toBeUndefined();
        expect(host.settings.form.canSave).toBe(true);
      });
      it("leaves what is typed in the other rows", async () => {
        const { host, held, typeDay, type, save, input } = await mount();
        await typeDay("20");
        held.config = withValue(SETTINGS_SAMPLE, STARTS, [{ from: "11-01", season: "winter" }]);
        held.revision += 1;
        await save();
        await type("section", "soon");
        find(host, "article hm-setting-rows", ".use-theirs").click();
        await settled(host);
        expect(input("section").value).toBe("soon");
        expect(host.settings.invalid).toBeDefined();
      });
    });
  });

  describe("the presets that a target shows", () => {
    const frost = (host: Element) =>
      deepText(find(host, "aside hm-setting-rows", 'option[value="frost"]'));
    it("have the form's own temperature, saved or not", async () => {
      const { host } = await mount();
      expect(frost(host)).toBe("Frost 8.0 °C");
      host.settings.edit({ [FROST]: "10" });
      await settled(host);
      expect(frost(host)).toBe("Frost 10.0 °C");
    });
    it("keep the saved one while the form's is none that the core takes", async () => {
      const { host } = await mount();
      host.settings.edit({ [FROST]: "99" });
      await settled(host);
      expect(frost(host)).toBe("Frost 8.0 °C");
    });
  });

  describe("discard", () => {
    it("asks first, and does nothing without a yes", async () => {
      const { host, type, input } = await mount();
      const asked: PanelEvents["hm-confirm"][] = [];
      host.addEventListener("hm-confirm", ({ detail }) => {
        asked.push(detail);
      });
      await type("section", "45");
      await type("div", "soon");
      find(host, ".bar .discard").click();
      await settled(host);
      expect(asked.map(({ question }) => question)).toEqual([
        "Discard the changes in this form? They cannot be brought back.",
      ]);
      expect(input("section").value).toBe("45");
      asked[0]?.confirmed();
      await settled(host);
      expect([input("section").value, input("div").value]).toEqual(["20", "12"]);
      expect(maybe(host, ".bar")).toBeUndefined();
    });
    it("drops the edits and the typed texts of every group", async () => {
      const { host, type, input } = await mount();
      await type("section", "45");
      await type("div", "soon");
      host.settings.discard();
      await settled(host);
      expect([input("section").value, input("div").value]).toEqual(["20", "12"]);
      expect(host.settings.form.unsaved).toBe(false);
      expect(host.settings.invalid).toBeUndefined();
    });
  });
});

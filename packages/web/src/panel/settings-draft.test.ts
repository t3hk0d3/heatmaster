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
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import { SETTINGS_SAMPLE, withValue } from "../../test/settings-sample.ts";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { saveEdit } from "./config-form.ts";
import type { RawDocument } from "./config-form.ts";
import { saveBar } from "./form-parts.ts";
import { deepActive } from "./modal.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { SettingsDraft } from "./settings-draft.ts";
import type { Loaded } from "./store.ts";

const DELAY = "settings.house_modes.away.delay_min";
const WINDOW = "settings.seasons.outdoor.window_h";
const fieldsOf = (id: string) => MODES_FIELDS.filter((field) => field.id === id);

/** A page with two groups of rows, as Seasons and modes has them. */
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
      table: MODES_FIELDS,
      heading: () => this.renderRoot.querySelector("h2"),
    });
  }

  override render() {
    const context = { names: {}, viewed: { [DELAY]: "12", [WINDOW]: "6" } };
    const { settings } = this;
    const texts = { title: "", note: "", save: "Save" };
    const discard = (): void => {
      settings.discard();
    };
    return html`<h2 tabindex="-1">Page</h2>
      ${this.first ? html`<section>${settings.rows(fieldsOf(DELAY), context)}</section>` : ""}
      <div>${settings.rows(fieldsOf(WINDOW), context)}</div>
      ${settings.form.unsaved ? saveBar(settings.form, texts, discard, translator("en")) : ""}`;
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
      find(host, ".bar .save").focus();
      host.settings.save();
      await settled(host);
    },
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
        const { host, type, client } = await mount();
        await type("section", "soon");
        await type("div", "6");
        expect(host.settings.invalid).toBe("Type a whole number from 0 to 240.");
        expect(host.settings.form.canSave).toBe(false);
        host.settings.save();
        await settled(host);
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
      });
    });
    describe("With the same field changed by someone else", () => {
      it("asks in its row, which takes the focus, and goes on with the answer", async () => {
        const { host, held, type, save, input } = await mount();
        await type("section", "45");
        held.config = withValue(SETTINGS_SAMPLE, DELAY, 60);
        held.revision += 1;
        await save();
        const theirs = find(host, "section hm-setting-rows", ".use-theirs");
        expect(deepText(host)).toContain("Theirs: 60 min");
        expect(deepActive(document)).toBe(theirs);
        theirs.click();
        await settled(host);
        expect(input("section").value).toBe("60");
        expect(deepActive(document)).toBe(input("section"));
        expect(host.settings.form.unsaved).toBe(false);
      });
    });
  });

  describe("discard", () => {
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

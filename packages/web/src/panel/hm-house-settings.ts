import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formStyles } from "./form-parts.ts";
import {
  HOUSE_FIELDS,
  HOUSE_GROUPS,
  LANGUAGE,
  PUSH_SERVICES,
  SET_TIME,
  WINDOWS_ON,
  setTimeUsed,
  windowsOn,
} from "./house-fields.ts";
import type { HouseGroup } from "./house-fields.ts";
import "./hm-push-list.ts";
import { emit } from "./panel-events.ts";
import { SettingsDraft } from "./settings-draft.ts";
import { TIME_ZONE, refsOf } from "./settings-form.ts";
import type { SettingsForm } from "./settings-form.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

const ADVANCED_IDS: ReadonlySet<string> = new Set(HOUSE_GROUPS.advanced.map(({ id }) => id));
const PRESET_IDS: readonly string[] = HOUSE_GROUPS.presets.map(({ id }) => id);

/**
 * House settings, for admins: `HOUSE_FIELDS` as one form, in the groups of `HOUSE_GROUPS`. A family
 * member who comes by its address reads that only admins can open it, and no config is read.
 *
 * "Advanced" is closed at first. A refusal of one of its settings opens it, and so does a question
 * about one; while something in it keeps the changes from being saved, a closed one says so. Whether
 * writes are held is no field of the form: its button asks and acts at once, as the header's does.
 */
export class HmHouseSettings extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    error: { attribute: false },
    entities: { attribute: false },
    notifyServices: { attribute: false },
    language: { attribute: false },
    advancedOpen: { state: true },
  };

  static override styles = [
    base,
    formStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      h2,
      h3 {
        font-weight: 500;
        margin: 0;
      }
      h2 {
        font-size: var(--hm-font-size-title);
      }
      h3 {
        font-size: var(--hm-font-size);
      }
      p {
        margin: 0;
      }
      section {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
        padding: var(--hm-space-3) var(--hm-space-4);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
      }
      /* It stays there for a screen reader, without the gap above it. */
      .follow:empty {
        margin-top: calc(-1 * var(--hm-space-3));
      }
      .writes,
      .heat-source {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
      }
      .writes {
        border-top: 1px solid var(--hm-border);
        padding-top: var(--hm-space-3);
      }
      .advanced {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
        font-weight: 500;
      }
      .advanced svg {
        width: 14px;
        height: 14px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
      .advanced[aria-expanded="true"] svg {
        transform: rotate(90deg);
      }
      .advanced-rows:not([hidden]) {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .waits {
        color: var(--hm-text-danger);
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  /** The last refusal of this page's save (`house_form`), until one succeeds. */
  declare error: ApiError | undefined;
  declare entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  /** The store's list of Home Assistant's services for a push. */
  declare notifyServices: Loaded<readonly string[]> | undefined;
  declare language: Language;
  declare advancedOpen: boolean;
  readonly settings: SettingsDraft;
  /** The refused save and the questions that "Advanced" was opened for last. */
  private openedFor: Readonly<{ refused: unknown; asked: string }> = {
    refused: undefined,
    asked: "",
  };

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.entities = new Map();
    this.notifyServices = undefined;
    this.language = "en";
    this.advancedOpen = false;
    this.settings = new SettingsDraft(this, {
      id: "house",
      key: "house_form",
      title: "panel.settings.title",
      table: HOUSE_FIELDS,
      heading: () => this.renderRoot.querySelector<HTMLElement>("[data-page-title]"),
    });
  }

  protected override willUpdate(): void {
    const { form, placed } = this.settings;
    const refused = [...(placed?.fields.keys() ?? [])].some((id) => ADVANCED_IDS.has(id));
    const asked = form.conflict.map(({ field }) => field);
    const now = {
      refused: refused ? form.refusedConfig : undefined,
      // All of them: an answer elsewhere leads the focus to the one in here.
      asked: asked.some((id) => ADVANCED_IDS.has(id)) ? asked.join() : "",
    };
    const { openedFor: before } = this;
    // Once for each: who closes it then has seen what is in it.
    const news =
      (now.refused !== undefined && now.refused !== before.refused) ||
      (now.asked !== "" && now.asked !== before.asked);
    if (news) this.advancedOpen = true;
    this.openedFor = now;
  }

  /** What stands under some fields. */
  private notes(form: SettingsForm, t: Translate): Readonly<Record<string, string>> {
    const { changed } = this.settings;
    const zone = this.state?.timeZone;
    return {
      ...(setTimeUsed(form) ? {} : { [SET_TIME]: t("panel.settings.set_time_rooms") }),
      ...(windowsOn(form) ? {} : { [WINDOWS_ON]: t("panel.settings.windows_off") }),
      ...(changed.has(LANGUAGE) ? { [LANGUAGE]: t("panel.settings.language_names") } : {}),
      ...(form[TIME_ZONE] === "" && zone !== undefined
        ? {
            [TIME_ZONE]: t(
              changed.has(TIME_ZONE)
                ? "panel.settings.timezone_until_saved"
                : "panel.settings.timezone_now",
              { zone },
            ),
          }
        : {}),
    };
  }

  private rows(group: HouseGroup, form: SettingsForm, t: Translate): TemplateResult {
    const push = (resets: number): TemplateResult =>
      html`<hm-push-list
        .services=${refsOf(form[PUSH_SERVICES])}
        .offered=${this.notifyServices}
        .linked=${this.state?.links.ha === true}
        .language=${this.language}
        .resets=${resets}
      ></hm-push-list>`;
    return this.settings.rows(
      HOUSE_GROUPS[group],
      // No setting of this page names an entity.
      { names: {}, notes: this.notes(form, t) },
      group === "notifications" ? { [PUSH_SERVICES]: push } : {},
    );
  }

  /** Whether writes are held, with the button for the other. */
  private writes(t: Translate): TemplateResult | typeof nothing {
    if (this.state === undefined) return nothing;
    const { held } = this.state;
    return html`<div class="writes">
      <span>${t(held ? "panel.settings.writes_held" : "panel.settings.writes_running")}</span>
      <button
        type="button"
        @click=${() => {
          emit(this, held ? "hm-release-writes" : "hm-stop-writing", {});
        }}
      >
        ${t(held ? "panel.admin.release" : "panel.header.stop")}
      </button>
    </div>`;
  }

  private advanced(form: SettingsForm, t: Translate): TemplateResult {
    const open = this.advancedOpen;
    const part = this.renderRoot.querySelector(".advanced-rows");
    const waits =
      this.settings.refusesIn(part) ||
      [...this.settings.disputed].some((id) => ADVANCED_IDS.has(id));
    const windowNote: TemplateResult | typeof nothing = windowsOn(form)
      ? nothing
      : html`<p class="muted">${t("panel.settings.windows_off_advanced")}</p>`;
    return html`<section>
      <h3>
        <button
          type="button"
          class="advanced"
          aria-expanded=${open ? "true" : "false"}
          aria-controls="advanced-rows"
          @click=${() => {
            this.advancedOpen = !open;
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
          ${t("panel.settings.group.advanced")}
        </button>
      </h3>
      ${open ? nothing : html`<p class="muted">${t("panel.settings.advanced_holds")}</p>`}
      ${
        waits && !open
          ? html`<p class="waits" role="status">${t("panel.settings.advanced_waits")}</p>`
          : nothing
      }
      <div class="advanced-rows" id="advanced-rows" ?hidden=${!open}>
        ${windowNote} ${this.rows("advanced", form, t)}
      </div>
    </section>`;
  }

  private groups(form: SettingsForm, t: Translate): TemplateResult {
    const { changed } = this.settings;
    const follow = PRESET_IDS.some((id) => changed.has(id))
      ? t("panel.settings.presets_follow")
      : "";
    return html`<section class="presets">
        <h3>${t("panel.settings.group.presets")}</h3>
        ${this.rows("presets", form, t)}
        <p class="follow muted" role="status">${follow}</p>
      </section>
      <section class="changes">
        <h3>${t("panel.settings.group.changes")}</h3>
        ${this.rows("changes", form, t)}
      </section>
      <section class="windows">
        <h3>${t("panel.settings.group.windows")}</h3>
        ${this.rows("windows", form, t)}
      </section>
      <section class="notifications">
        <h3>${t("panel.settings.group.notifications")}</h3>
        ${this.rows("notifications", form, t)}
        <p class="muted">${t("panel.settings.notified")}</p>
      </section>
      <section class="house">
        <h3>${t("panel.settings.group.house")}</h3>
        ${this.rows("house", form, t)} ${this.writes(t)}
      </section>
      ${this.advanced(form, t)}
      <p class="heat-source muted">
        <span>${t("panel.settings.heat_source")}</span>
        <a class="classic tap" href="classic.html">${t("panel.admin.classic")}</a>
      </p>`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const title = html`<h2 tabindex="-1" data-page-title>${t("panel.settings.title")}</h2>`;
    if (this.settings.locked) {
      return html`${title}
        <p class="admins-only note">${t("panel.settings.admins_only")}</p>`;
    }
    const { form, loadError } = this.settings.form;
    return html`${title}
    ${
      form !== undefined
        ? this.groups(form, t)
        : loadError === undefined
          ? html`<p class="loading muted" role="status">${t("panel.picker.loading")}</p>`
          : nothing
    }
    ${this.settings.notes()} ${this.settings.bar()}`;
  }
}

customElements.define("hm-house-settings", HmHouseSettings);

declare global {
  interface HTMLElementTagNameMap {
    "hm-house-settings": HmHouseSettings;
  }
}

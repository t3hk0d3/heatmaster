import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { toLocalField } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { AdvancedPart, advancedStyles } from "./advanced-part.ts";
import { withCalendarWord } from "./calendar-word.ts";
import { formStyles } from "./form-parts.ts";
import "./hm-house-mode.ts";
import "./hm-season-force.ts";
import "./hm-season-strip.ts";
import { LOCK_ICON } from "./icons.ts";
import { deepActive } from "./modal.ts";
import { MODES_FIELDS, MODES_GROUPS, SEASON_STARTS, TRACKERS } from "./modes-fields.ts";
import type { ModesGroup } from "./modes-fields.ts";
import { modesAbout, modesNotes, modesWarned, savedSettings } from "./modes-notes.ts";
import { outdoorNow } from "./outdoor-notes.ts";
import type { Saved } from "./saved-text.ts";
import { SettingsDraft } from "./settings-draft.ts";
import type { SlotControls } from "./settings-draft.ts";
import { refsOf } from "./settings-form.ts";
import type { SettingsForm } from "./settings-form.ts";
import { settingsPageStyles } from "./settings-styles.ts";
import type { ActionKey, Loaded } from "./store.ts";
import { base } from "./theme.ts";

/**
 * The Seasons and modes tab, for everyone. The season and the house mode with the planned vacation are
 * chosen and saved by themselves (`hm-season-force`, `hm-house-mode`), and work for the family too.
 *
 * The rest are settings: `MODES_FIELDS` as one form, in the groups of `MODES_GROUPS`, which only an
 * admin's page holds. A family member reads them as text from the state (`seasonsAndModes`), and no
 * config is read. What the house does now, such as the outdoor rule's verdict and where each tracker
 * is, comes from the state for both, so a draft never changes it.
 */
export class HmSeasons extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    error: { attribute: false },
    errors: { attribute: false },
    entities: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    clock: { attribute: false },
    seasonBusy: { attribute: false },
    seasonSaved: { attribute: false },
    houseBusy: { attribute: false },
    houseSaved: { attribute: false },
  };

  static override styles = [
    base,
    formStyles,
    settingsPageStyles,
    advancedStyles,
    css`
      .part {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .part.apart {
        border-top: 1px solid var(--hm-border);
        padding-top: var(--hm-space-3);
      }
      .part.lasts {
        margin-top: var(--hm-space-2);
      }
      .now {
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-surface-1);
      }
      .now h4 {
        margin: 0;
        font-size: var(--hm-font-size-small);
        font-weight: 500;
        color: var(--hm-text-secondary);
      }
      .now .value {
        font-size: 22px;
        font-weight: 500;
        line-height: 1.3;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  /** The last refusal of this page's save (`modes_form`), until one succeeds. */
  declare error: ApiError | undefined;
  /** The store's errors: those of the season and the house mode are shown beside them. */
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  declare entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  declare language: Language;
  declare nowMs: number;
  declare clock: () => number;
  /** Whether a call for the season is in flight, and the one accepted last. */
  declare seasonBusy: boolean;
  declare seasonSaved: Saved | undefined;
  /** The same for the house mode and the planned vacation. */
  declare houseBusy: boolean;
  declare houseSaved: Saved | undefined;
  readonly settings: SettingsDraft;
  private readonly advanced: AdvancedPart;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.errors = new Map();
    this.entities = new Map();
    this.language = "en";
    this.nowMs = 0;
    this.clock = () => Date.now();
    this.seasonBusy = false;
    this.seasonSaved = undefined;
    this.houseBusy = false;
    this.houseSaved = undefined;
    this.settings = new SettingsDraft(this, {
      id: "modes",
      key: "modes_form",
      title: "panel.tabs.seasons",
      table: MODES_FIELDS,
      complete: (values, about) => withCalendarWord(values, about, this.language),
      heading: () => this.renderRoot.querySelector<HTMLElement>("h2"),
    });
    this.advanced = new AdvancedPart(this, this.settings, MODES_GROUPS.advanced);
    this.addEventListener("hm-edit-starts", ({ detail }) => {
      this.settings.edit({ [SEASON_STARTS]: detail.starts });
    });
  }

  /** Whether the settings were there at the last update. */
  private hadForm = false;

  /** The settings of an admin come later and push down the block that a link led to. */
  protected override updated(): void {
    const has = this.settings.form.form !== undefined;
    const came = has && !this.hadForm;
    this.hadForm = has;
    const block = came ? deepActive(this.ownerDocument) : undefined;
    if (block?.matches("[data-block]") !== true) return;
    requestAnimationFrame(() => {
      block.scrollIntoView({ block: "start" });
    });
  }

  /** Whether a season, a mode or dates are chosen or typed and not saved; the settings have their bar. */
  get holdsUnsaved(): boolean {
    return (["hm-season-force", "hm-house-mode"] as const).some(
      (tag) => this.renderRoot.querySelector(tag)?.holdsUnsaved === true,
    );
  }

  private lockHint(t: Translate): TemplateResult | typeof nothing {
    return this.settings.locked
      ? html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.admins_only")}</span>`
      : nothing;
  }

  /** The rows of a group; for the family with the hint that only admins change them. */
  private rows(
    group: ModesGroup,
    state: StateView,
    form: SettingsForm,
    t: Translate,
    slots: SlotControls = {},
  ): TemplateResult {
    return html`${this.lockHint(t)} ${this.settingRows(group, state, form, t, slots)}`;
  }

  private settingRows(
    group: ModesGroup,
    state: StateView,
    form: SettingsForm,
    t: Translate,
    slots: SlotControls = {},
  ): TemplateResult {
    return this.settings.rows(
      MODES_GROUPS[group],
      {
        names: state.settingNames,
        viewed: form,
        notes: modesNotes(state, form, this, t),
        warned: modesWarned(state, form, this.nowMs),
        about: modesAbout(state, form, this.settings.locked, t),
      },
      slots,
    );
  }

  /**
   * How long a mode lasts by default. It stands between a Save and a block that are for everyone, so
   * its hint comes after it: above, it would seem to speak of that Save.
   */
  private lasts(state: StateView, form: SettingsForm, t: Translate): TemplateResult {
    return html`<div class="part apart lasts">
      ${this.settingRows("mode", state, form, t)} ${this.lockHint(t)}
    </div>`;
  }

  private dates(state: StateView, form: SettingsForm, t: Translate): TemplateResult {
    const strip = (resets: number): TemplateResult =>
      html`<hm-season-strip
        .starts=${form[SEASON_STARTS]}
        .today=${toLocalField(this.nowMs, state.timeZone).slice(5, 10)}
        .locked=${this.settings.locked}
        .language=${this.language}
        .resets=${resets}
      ></hm-season-strip>`;
    return html`<div class="part apart">
      ${this.rows("dates", state, form, t, { [SEASON_STARTS]: strip })}
    </div>`;
  }

  /** What the outdoor rule says now, from the state. */
  private outdoor(state: StateView, t: Translate): TemplateResult {
    const { value, lines } = outdoorNow(state, this, t);
    return html`<div class="now">
      <h4>${t("panel.outdoor.now")}</h4>
      ${value === undefined ? nothing : html`<p class="value">${value}</p>`}
      ${lines.map((line) => html`<p>${line}</p>`)}
    </div>`;
  }

  /** The groups below the house mode. */
  private houseGroups(state: StateView, form: SettingsForm, t: Translate): TemplateResult {
    const tracked = refsOf(form[TRACKERS]).length > 0;
    return html`<section class="presence">
        <h3>${t("panel.seasons.group.presence")}</h3>
        ${this.rows("presence", state, form, t)}
      </section>
      <section class="zones">
        <h3>${t("panel.seasons.group.zones")}</h3>
        ${tracked ? nothing : html`<p class="muted">${t("panel.presence.zones_untracked")}</p>`}
        ${this.rows("zones", state, form, t)}
      </section>
      <section class="away">
        <h3>${t("house.mode.away")}</h3>
        ${this.rows("away", state, form, t)}
      </section>
      <section class="vacation">
        <h3>${t("house.mode.vacation")}</h3>
        ${this.rows("vacation", state, form, t)}
        <p class="muted">
          ${t(this.settings.locked ? "panel.vacation.opt_out.family" : "panel.vacation.opt_out")}
        </p>
      </section>`;
  }

  /** What stands in place of the settings: that they are being read, or that they cannot be. */
  private without(t: Translate): TemplateResult | typeof nothing {
    if (this.settings.locked) {
      return html`<p class="unread note">${t("panel.seasons.unread")}</p>`;
    }
    return this.settings.form.loadError === undefined
      ? html`<p class="loading muted" role="status">${t("panel.picker.loading")}</p>`
      : nothing;
  }

  private groups(state: StateView, t: Translate): TemplateResult {
    const form = this.settings.locked ? savedSettings(state) : this.settings.form.form;
    return html`<section class="season">
        <h3>${t("panel.strip.season")}</h3>
        <hm-season-force
          .state=${state}
          .language=${this.language}
          .nowMs=${this.nowMs}
          .busy=${this.seasonBusy}
          .saved=${this.seasonSaved}
          .error=${this.errors.get("season")}
        ></hm-season-force>
        ${form === undefined ? nothing : this.dates(state, form, t)}
      </section>
      <section class="outdoor">
        <h3>${t("panel.seasons.group.rule")}</h3>
        ${this.outdoor(state, t)}
        ${form === undefined ? nothing : this.rows("outdoor", state, form, t)}
      </section>
      ${
        form === undefined
          ? nothing
          : this.advanced.render(
              t("panel.seasons.advanced_holds"),
              this.rows("advanced", state, form, t),
              t,
            )
      }
      <section class="mode">
        <h3 tabindex="-1" data-block="house">${t("panel.strip.house")}</h3>
        <hm-house-mode
          .state=${state}
          .me=${this.me}
          .language=${this.language}
          .nowMs=${this.nowMs}
          .clock=${this.clock}
          .busy=${this.houseBusy}
          .saved=${this.houseSaved}
          .errors=${this.errors}
          .headingLevel=${4}
        >
          ${form === undefined ? nothing : this.lasts(state, form, t)}
        </hm-house-mode>
        <slot name="kept"></slot>
      </section>
      ${form === undefined ? this.without(t) : this.houseGroups(state, form, t)}`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    return html`<h2 tabindex="-1" data-page-title>${t("panel.tabs.seasons")}</h2>
      ${this.state === undefined ? nothing : this.groups(this.state, t)} ${this.settings.notes()}
      ${this.settings.bar()}`;
  }
}

customElements.define("hm-seasons", HmSeasons);

declare global {
  interface HTMLElementTagNameMap {
    "hm-seasons": HmSeasons;
  }
}

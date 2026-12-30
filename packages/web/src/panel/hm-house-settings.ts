import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { AdvancedPart, advancedStyles } from "./advanced-part.ts";
import { childLockHint, houseTracked } from "./child-lock-hint.ts";
import { formStyles } from "./form-parts.ts";
import {
  CHILD_LOCK,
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
import { settingsPageStyles } from "./settings-styles.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

const PRESET_IDS: readonly string[] = HOUSE_GROUPS.presets.map(({ id }) => id);

/**
 * House settings, for admins: `HOUSE_FIELDS` as one form, in the groups of `HOUSE_GROUPS`. A family
 * member who comes by its address reads that only admins can open it, and no config is read.
 *
 * "Advanced" is an `AdvancedPart`. Dry run mode, which holds every write, is no field of the form:
 * its button asks and acts at once, also while no config can be read.
 */
export class HmHouseSettings extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    error: { attribute: false },
    entities: { attribute: false },
    notifyServices: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    formStyles,
    settingsPageStyles,
    advancedStyles,
    css`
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
  readonly settings: SettingsDraft;
  private readonly advanced: AdvancedPart;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.entities = new Map();
    this.notifyServices = undefined;
    this.language = "en";
    this.settings = new SettingsDraft(this, {
      id: "house",
      key: "house_form",
      title: "panel.settings.title",
      table: HOUSE_FIELDS,
      heading: () => this.renderRoot.querySelector<HTMLElement>("[data-page-title]"),
    });
    this.advanced = new AdvancedPart(this, this.settings, HOUSE_GROUPS.advanced);
  }

  /** What stands under some fields. */
  private notes(form: SettingsForm, t: Translate): Readonly<Record<string, string>> {
    const { changed } = this.settings;
    const zone = this.state?.timeZone;
    const lock = childLockHint(
      form[CHILD_LOCK] === "when_away" ? "when_away" : undefined,
      houseTracked(this.state),
      t,
    );
    return {
      ...(setTimeUsed(form) ? {} : { [SET_TIME]: t("panel.settings.set_time_rooms") }),
      ...(windowsOn(form) ? {} : { [WINDOWS_ON]: t("panel.settings.windows_off") }),
      ...(lock === undefined ? {} : { [CHILD_LOCK]: lock }),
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

  /** Whether dry run mode is on, with the button for the other. */
  private writes(t: Translate): TemplateResult | typeof nothing {
    if (this.state === undefined) return nothing;
    const { held } = this.state;
    return html`<section class="dry-run">
      <h3>${t("panel.dry_run.title")}</h3>
      <div class="writes">
        <span>${t(held ? "panel.dry_run.is_on" : "panel.dry_run.is_off")}</span>
        <button
          type="button"
          @click=${() => {
            emit(this, held ? "hm-release-writes" : "hm-stop-writing", {});
          }}
        >
          ${t(held ? "panel.dry_run.off" : "panel.dry_run.on")}
        </button>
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
        ${this.rows("house", form, t)}
      </section>
      ${this.advanced.render(
        t("panel.settings.advanced_holds"),
        html`${
          windowsOn(form)
            ? nothing
            : html`<p class="muted">${t("panel.settings.windows_off_advanced")}</p>`
        }
        ${this.rows("advanced", form, t)}`,
        t,
      )}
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
    ${this.writes(t)} ${this.settings.notes()} ${this.settings.bar()}`;
  }
}

customElements.define("hm-house-settings", HmHouseSettings);

declare global {
  interface HTMLElementTagNameMap {
    "hm-house-settings": HmHouseSettings;
  }
}

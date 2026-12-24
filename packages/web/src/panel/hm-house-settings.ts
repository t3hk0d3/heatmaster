import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { HOUSE_FIELDS } from "./house-fields.ts";
import { SettingsDraft } from "./settings-draft.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

/**
 * House settings, for admins: `HOUSE_FIELDS` as one form. A family member who comes by its address
 * reads that only admins can open it, and no config is read. So far it is the frame: the heading, and
 * the form that `hm-app` asks about before the page is left.
 */
export class HmHouseSettings extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    error: { attribute: false },
    entities: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      h2 {
        font-size: var(--hm-font-size-title);
        font-weight: 500;
        margin: 0;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  /** The last refusal of this page's save (`house_form`), until one succeeds. */
  declare error: ApiError | undefined;
  declare entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  declare language: Language;
  readonly settings: SettingsDraft;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.entities = new Map();
    this.language = "en";
    this.settings = new SettingsDraft(this, {
      id: "house",
      key: "house_form",
      title: "panel.settings.title",
      table: HOUSE_FIELDS,
      heading: () => this.renderRoot.querySelector<HTMLElement>("h2"),
    });
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    return html`<h2 tabindex="-1" data-page-title>${t("panel.settings.title")}</h2>
      ${
        this.settings.locked
          ? html`<p class="admins-only note">${t("panel.settings.admins_only")}</p>`
          : nothing
      }`;
  }
}

customElements.define("hm-house-settings", HmHouseSettings);

declare global {
  interface HTMLElementTagNameMap {
    "hm-house-settings": HmHouseSettings;
  }
}

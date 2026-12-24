import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { MODES_FIELDS } from "./modes-fields.ts";
import { SettingsDraft } from "./settings-draft.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

/**
 * The Seasons and modes tab. Everyone sees it; its settings (`MODES_FIELDS`) are one form, which only
 * an admin's page holds. So far it is the frame: the heading, and the form that `hm-app` asks about
 * before the tab is left.
 */
export class HmSeasons extends LitElement {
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
      h2 {
        font-size: var(--hm-font-size-title);
        font-weight: 500;
        margin: 0;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  /** The last refusal of this page's save (`modes_form`), until one succeeds. */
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
      id: "modes",
      key: "modes_form",
      title: "panel.tabs.seasons",
      table: MODES_FIELDS,
      heading: () => this.renderRoot.querySelector<HTMLElement>("h2"),
    });
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    return html`<h2 tabindex="-1" data-page-title>${t("panel.tabs.seasons")}</h2>`;
  }
}

customElements.define("hm-seasons", HmSeasons);

declare global {
  interface HTMLElementTagNameMap {
    "hm-seasons": HmSeasons;
  }
}

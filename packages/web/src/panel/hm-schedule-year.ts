import type { Season } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import "./hm-mini-week.ts";
import { SEASONS } from "./schedule-form.ts";
import type { ScheduleForm } from "./schedule-form.ts";
import { base } from "./theme.ts";

/** A schedule across the year: a row per season with what it does and the week it runs. */
export class HmScheduleYear extends LitElement {
  static override properties = {
    form: { attribute: false },
    gated: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: block;
      }
      h3 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0;
      }
      .row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr) minmax(0, 1.3fr);
        gap: var(--hm-space-1) var(--hm-space-3);
        align-items: center;
        padding: var(--hm-space-2) 0;
        border-bottom: 1px solid var(--hm-border);
      }
      .row:last-child {
        border-bottom: none;
      }
      .row > * {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .name {
        font-weight: 500;
      }
      @media (max-width: 600px) {
        .row {
          grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr);
        }
        .row hm-mini-week {
          grid-column: 1 / -1;
        }
        .row .none {
          display: none;
        }
      }
    `,
  ];

  declare form: ScheduleForm | undefined;
  /** An outdoor source is set, so in Autumn/Spring warm weather stops the heating. */
  declare gated: boolean;
  declare language: Language;

  constructor() {
    super();
    this.form = undefined;
    this.gated = false;
    this.language = "en";
  }

  private row(season: Season, form: ScheduleForm, t: Translate): TemplateResult {
    const { kind, week } = form.seasons[season];
    const shown = kind === "off" ? undefined : kind === "week" ? week : form.week;
    return html`<div class="row" data-season=${season}>
      <span class="name">${t(`season.${season}`)}</span>
      <span>
        ${t(`panel.schedule.season.${kind}`)}
        ${
          season === "autumn_spring" && kind !== "off" && this.gated
            ? html`<span class="muted">· ${t("panel.schedule.year.when_cold")}</span>`
            : nothing
        }
      </span>
      ${
        shown === undefined
          ? html`<span class="none muted" aria-hidden="true">–</span>`
          : html`<hm-mini-week .week=${shown} .language=${this.language}></hm-mini-week>`
      }
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const { form } = this;
    if (form === undefined) return nothing;
    const t = translator(this.language);
    return html`<h3>${t("panel.schedule.year")}</h3>
      ${SEASONS.map((season) => this.row(season, form, t))}`;
  }
}

customElements.define("hm-schedule-year", HmScheduleYear);

declare global {
  interface HTMLElementTagNameMap {
    "hm-schedule-year": HmScheduleYear;
  }
}

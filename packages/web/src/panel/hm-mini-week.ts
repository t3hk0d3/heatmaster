import { LitElement, css, html } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { base } from "./theme.ts";
import { DAY_MINUTES, daysText, slots, timeText } from "./week.ts";
import type { DraftBlock, DraftPoint, DraftWeek } from "./week.ts";

function valueText(point: DraftPoint, language: Language): string {
  return point.preset === undefined
    ? formatTemperature(point.temperature, language)
    : translator(language)(`panel.preset.${point.preset}`);
}

/** The days of a block with their points in words: "Sat, Sun: 00:00 Eco, 09:00 Comfort." */
export function blockText(block: DraftBlock, language: Language): string {
  const points = block.points.map((p) => `${timeText(p.minute)} ${valueText(p, language)}`);
  return `${daysText(block.days, language)}: ${points.join(", ")}.`;
}

/** A week in small: a bar per day group, and the same in words for a screen reader. */
export class HmMiniWeek extends LitElement {
  static override properties = {
    week: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: block;
        position: relative;
      }
      .bars {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: var(--hm-space-1) var(--hm-space-2);
        align-items: center;
        font-size: 11px;
        color: var(--hm-text-muted);
      }
      .bar {
        display: flex;
        height: 9px;
        border-radius: 3px;
        overflow: hidden;
      }
      .bar span {
        box-sizing: border-box;
        border-right: 1px solid var(--hm-surface-2);
      }
      .comfort {
        background: var(--hm-preset-comfort);
      }
      .eco {
        background: var(--hm-preset-eco);
      }
      .frost {
        background: var(--hm-preset-frost);
      }
      .boost {
        background: var(--hm-preset-boost);
      }
      .custom {
        background: var(--hm-preset-custom);
      }
    `,
  ];

  declare week: DraftWeek;
  declare language: Language;

  constructor() {
    super();
    this.week = [];
    this.language = "en";
  }

  private bar(block: DraftBlock): TemplateResult {
    return html`<span class="days">${daysText(block.days, this.language)}</span>
      <div class="bar">
        ${slots(block).map(
          ({ point, from, to }) =>
            html`<span
              class=${block.points[point]?.preset ?? "custom"}
              style="width: ${String(((to - from) / DAY_MINUTES) * 100)}%"
            ></span>`,
        )}
      </div>`;
  }

  override render(): TemplateResult {
    return html`<div class="bars" aria-hidden="true">${this.week.map((b) => this.bar(b))}</div>
      <span class="unseen">${this.week.map((b) => blockText(b, this.language)).join(" ")}</span>`;
  }
}

customElements.define("hm-mini-week", HmMiniWeek);

declare global {
  interface HTMLElementTagNameMap {
    "hm-mini-week": HmMiniWeek;
  }
}

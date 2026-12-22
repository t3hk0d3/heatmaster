import { LitElement, css, html } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { base } from "./theme.ts";
import { daysText, slots } from "./week.ts";
import type { DraftBlock, DraftPoint, DraftWeek } from "./week.ts";

const DAY_MINUTES = 24 * 60;

function timeText(minute: number): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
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
      .text {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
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

  private value(point: DraftPoint, t: Translate): string {
    return point.preset === undefined
      ? formatTemperature(point.temperature, this.language)
      : t(`panel.preset.${point.preset}`);
  }

  private words(block: DraftBlock, t: Translate): string {
    const points = block.points
      .map((point) => `${timeText(point.minute)} ${this.value(point, t)}`)
      .join(", ");
    return `${daysText(block.days, this.language)}: ${points}.`;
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
    const t = translator(this.language);
    return html`<div class="bars" aria-hidden="true">${this.week.map((b) => this.bar(b))}</div>
      <span class="text">${this.week.map((b) => this.words(b, t)).join(" ")}</span>`;
  }
}

customElements.define("hm-mini-week", HmMiniWeek);

declare global {
  interface HTMLElementTagNameMap {
    "hm-mini-week": HmMiniWeek;
  }
}

import type { SensorView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { formatAge } from "./age.ts";
import { LOCK_ICON } from "./icons.ts";
import { base } from "./theme.ts";

const DASH = "–";

/**
 * A room's temperature sensors with the room's temperature in the title, one row each: name and
 * entity, value, weight, when it was last seen, and "left out" when the room's temperature does
 * not count it. Read-only here; `locked` shows that only an admin may change them.
 */
export class HmRoomSensors extends LitElement {
  static override properties = {
    sensors: { attribute: false },
    temperature: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: block;
      }
      h3 {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0 0 var(--hm-space-2);
      }
      .row {
        display: grid;
        grid-template-columns: minmax(0, 1.5fr) 72px 80px 96px minmax(0, 1fr);
        gap: var(--hm-space-2);
        align-items: start;
        padding: var(--hm-space-2) 0;
        border-bottom: 1px solid var(--hm-border);
      }
      .name {
        font-weight: 500;
      }
      .ref {
        overflow-wrap: anywhere;
      }
      .left .name,
      .left .value {
        color: var(--hm-text-muted);
      }
      @media (max-width: 600px) {
        .row {
          grid-template-columns: 1fr 1fr;
        }
        .row > :first-child {
          grid-column: 1 / -1;
        }
      }
    `,
  ];

  declare sensors: readonly SensorView[];
  /** The room's temperature, shown in the title; undefined: not known. */
  declare temperature: number | undefined;
  declare locked: boolean;
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.sensors = [];
    this.temperature = undefined;
    this.locked = true;
    this.language = "en";
    this.nowMs = 0;
  }

  private row(sensor: SensorView, t: Translate): TemplateResult {
    return html`<div class="row sensor ${sensor.leftOut ? "left" : ""}">
      <div>
        <div class="name">${sensor.name}</div>
        <div class="ref muted">${sensor.ref.replace(/^ha:/, "")}</div>
      </div>
      <span class="value">
        ${sensor.celsius === undefined ? DASH : formatTemperature(sensor.celsius, this.language)}
      </span>
      <span class="weight muted">${t("panel.sensors.weight", { weight: sensor.weight })}</span>
      <span class="age muted">
        ${sensor.seenAt === undefined ? DASH : formatAge(sensor.seenAt, this.nowMs, this.language)}
      </span>
      <span>
        ${
          sensor.leftOut
            ? html`<span class="left-out chip warning">${t("panel.sensors.left_out")}</span>`
            : nothing
        }
      </span>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (this.sensors.length === 0) return nothing;
    const t = translator(this.language);
    return html`<h3>
        <span>
          ${t("panel.sensors.title")} · ${formatTemperature(this.temperature, this.language)}
        </span>
        ${
          this.locked
            ? html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.locked")}</span>`
            : nothing
        }
      </h3>
      ${this.sensors.map((sensor) => this.row(sensor, t))}`;
  }
}

customElements.define("hm-room-sensors", HmRoomSensors);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-sensors": HmRoomSensors;
  }
}

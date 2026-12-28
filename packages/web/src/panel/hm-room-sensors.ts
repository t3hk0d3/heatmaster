import type { SensorView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { formatAge } from "./age.ts";
import type { SetupSensor } from "./config-form.ts";
import { LOCK_ICON } from "./icons.ts";
import { emit } from "./panel-events.ts";
import { base } from "./theme.ts";

const DASH = "–";

/** The weights that the field offers. */
export const WEIGHTS = { min: 0.5, max: 10, step: 0.5 } as const;

/**
 * A room's temperature sensors with the room's temperature in the title, one row each: name and
 * entity, value, weight, when it was last seen, and "left out" when the room's temperature does
 * not count it. Read-only unless the room setup gives its `draft`: then the rows are the draft's,
 * each with its weight and Remove, and "Add sensor" asks for the picker. `locked` shows that only
 * an admin may change them; with a draft it disables its controls (a save in flight).
 */
export class HmRoomSensors extends LitElement {
  static override properties = {
    sensors: { attribute: false },
    temperature: { attribute: false },
    locked: { attribute: false },
    draft: { attribute: false },
    saved: { attribute: false },
    picked: { attribute: false },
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
      .name,
      .ref {
        overflow-wrap: anywhere;
      }
      .left .name,
      .left .value {
        color: var(--hm-text-muted);
      }
      .editing .row {
        grid-template-columns: minmax(0, 1.5fr) 72px 120px 96px minmax(0, 1fr) auto;
      }
      .weight-field {
        display: flex;
        align-items: center;
        gap: var(--hm-space-1);
      }
      .weight-field input {
        width: 4.5em;
      }
      .add-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
        margin-top: var(--hm-space-2);
      }
      @media (max-width: 600px) {
        .editing .row,
        .row {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .row > :first-child {
          grid-column: 1 / -1;
        }
        .editing .row > :first-child {
          grid-column: 1;
        }
        .editing .remove {
          grid-area: 1 / 2;
          justify-self: end;
        }
      }
    `,
  ];

  declare sensors: readonly SensorView[];
  /** The room's temperature, shown in the title; undefined: not known. */
  declare temperature: number | undefined;
  declare locked: boolean;
  /** The room setup's sensors, while an admin edits them; undefined: read-only. */
  declare draft: readonly SetupSensor[] | undefined;
  /** The refs the saved configuration has; a row of the draft without one is marked as new. */
  declare saved: ReadonlySet<string>;
  /** The names of entities picked and not saved, by ref. */
  declare picked: ReadonlyMap<string, string>;
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.sensors = [];
    this.temperature = undefined;
    this.locked = true;
    this.draft = undefined;
    this.saved = new Set();
    this.picked = new Map();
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

  private edited(sensors: readonly SetupSensor[]): void {
    emit(this, "hm-edit-sensors", { sensors });
  }

  /** A row of the draft: the live values of the sensor when the room already counts it. */
  private draftRow(
    entry: SetupSensor,
    draft: readonly SetupSensor[],
    t: Translate,
  ): TemplateResult {
    const live = this.sensors.find((sensor) => sensor.ref === entry.ref);
    const name = live?.name ?? this.picked.get(entry.ref) ?? entry.ref.replace(/^ha:/, "");
    const onWeight = (event: Event): void => {
      if (!(event.target instanceof HTMLInputElement)) return;
      const weight = Number(event.target.value);
      if (event.target.value === "" || !Number.isFinite(weight)) return;
      this.edited(draft.map((item) => (item.ref === entry.ref ? { ...item, weight } : item)));
    };
    return html`<div class="row sensor ${live?.leftOut === true ? "left" : ""}">
      <div>
        <div class="name">${name}</div>
        ${
          this.saved.has(entry.ref)
            ? nothing
            : html`<span class="unsaved chip warning">${t("panel.setup.new")}</span>`
        }
        <div class="ref muted">${entry.ref.replace(/^ha:/, "")}</div>
      </div>
      <span class="value">
        ${live?.celsius === undefined ? DASH : formatTemperature(live.celsius, this.language)}
      </span>
      <label class="weight-field muted">
        ${t("panel.sensors.weight_label")}
        <input
          type="number"
          class="weight"
          min=${WEIGHTS.min}
          max=${WEIGHTS.max}
          step=${WEIGHTS.step}
          .value=${String(entry.weight)}
          aria-label=${t("panel.sensors.weight_of", { name })}
          ?disabled=${this.locked}
          @change=${onWeight}
        />
      </label>
      <span class="age muted">
        ${live?.seenAt === undefined ? DASH : formatAge(live.seenAt, this.nowMs, this.language)}
      </span>
      <span>
        ${
          live?.leftOut === true
            ? html`<span class="left-out chip warning">${t("panel.sensors.left_out")}</span>`
            : nothing
        }
      </span>
      <button
        type="button"
        class="remove"
        aria-label=${t("panel.sensors.remove", { name })}
        ?disabled=${this.locked}
        @click=${() => {
          this.edited(draft.filter((item) => item.ref !== entry.ref));
        }}
      >
        ×
      </button>
    </div>`;
  }

  private editing(draft: readonly SetupSensor[], t: Translate): TemplateResult {
    return html`<div class="editing">
      <h3>
        <span>
          ${t("panel.sensors.title")} · ${formatTemperature(this.temperature, this.language)}
        </span>
      </h3>
      ${draft.map((entry) => this.draftRow(entry, draft, t))}
      <div class="add-row">
        <button
          type="button"
          class="add"
          ?disabled=${this.locked}
          @click=${() => {
            emit(this, "hm-open-picker", { kind: "sensor" });
          }}
        >
          + ${t("panel.sensors.add")}
        </button>
        <span class="muted">${t("panel.sensors.label_hint")}</span>
      </div>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const t = translator(this.language);
    if (this.draft !== undefined) return this.editing(this.draft, t);
    if (this.sensors.length === 0) return nothing;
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

import type { PresetName, Presets } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { PRESET_NAMES } from "./config-form.ts";
import "./hm-days-dialog.ts";
import { takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents } from "./panel-events.ts";
import { base } from "./theme.ts";
import {
  DAY_MINUTES,
  MAX_DAY_POINTS,
  WEEKDAYS,
  addPoint,
  daysText,
  movePoint,
  moveRange,
  removePoint,
  setValue,
  slots,
  timeText,
  typedMinute,
} from "./week.ts";
import type { DraftBlock, DraftPoint, DraftWeek, Slot } from "./week.ts";

type TimeField = "from" | "to";

/** Why a typed time cannot be taken: it is none, or it is not between the points around it. */
type Refused = "not_time" | Readonly<{ min: number; max: number }>;

/** A text in a time field that the week does not hold; `refused` once the field was left. */
type TypedText = Readonly<{ text: string; refused: Refused | undefined }>;

type TypedTexts = Readonly<Partial<Record<TimeField, TypedText>>>;

type SelectedPoint = PanelEvents["hm-select-point"];

const TIME_FIELDS: readonly TimeField[] = ["from", "to"];
const SNAP_MINUTES = 15;
/** The preset select's value for a free temperature. */
const CUSTOM = "";

/** The middle of the slot on a quarter of an hour; undefined when that is not inside it. */
function middleOf({ from, to }: Slot): number | undefined {
  const middle = Math.round((from + to) / 2 / SNAP_MINUTES) * SNAP_MINUTES;
  return middle > from && middle < to ? middle : undefined;
}

function refusedText(refused: Refused, t: Translate): string {
  return refused === "not_time"
    ? t("panel.slot.not_time")
    : t("panel.slot.out_of_order", { min: timeText(refused.min), max: timeText(refused.max) });
}

/**
 * The Presets editor of a week: a bar of slots for each block of days, and below them the selected
 * slot's times and preset. It gets the `WeekEditorProperties` and reports every change to
 * `hm-schedule-page`, which holds the week and the selection.
 *
 * Only a typed time is kept here: it is taken when its field is left or on Enter, and one that
 * cannot be taken stays with the reason beside it (S15) until `resets` changes. A slot may be too
 * small to hit, so the selected slot's row also steps through all of them (S12).
 */
export class HmWeekPresets extends LitElement {
  static override properties = {
    week: { attribute: false },
    presets: { attribute: false },
    block: { attribute: false },
    point: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
    resets: { attribute: false },
    typed: { state: true },
    dialog: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .week {
        display: grid;
        grid-template-columns: fit-content(180px) minmax(0, 1fr);
        gap: var(--hm-space-2) var(--hm-space-3);
        align-items: center;
      }
      .axis {
        grid-column: 2;
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: var(--hm-text-muted);
      }
      .days {
        font-weight: 500;
      }
      .bar {
        display: flex;
        min-width: 0;
      }
      .slot {
        flex: none;
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        align-items: center;
        box-sizing: border-box;
        height: 36px;
        min-width: 0;
        padding: 0;
        overflow: hidden;
        border: none;
        border-right: 1px solid var(--hm-surface-2);
        border-radius: 0;
        background: var(--preset);
        color: var(--hm-surface-2);
        font-size: var(--hm-font-size-small);
      }
      /* Fills the first line, so that a name wider than its slot wraps out of sight. */
      .slot::before {
        content: "";
        height: 100%;
      }
      .slot span {
        white-space: nowrap;
        padding: 0 var(--hm-space-1);
      }
      .slot:first-child {
        border-top-left-radius: var(--hm-radius);
        border-bottom-left-radius: var(--hm-radius);
      }
      .slot:last-child {
        border-right: none;
        border-top-right-radius: var(--hm-radius);
        border-bottom-right-radius: var(--hm-radius);
      }
      .slot[aria-pressed="true"] {
        position: relative;
        background: var(--preset);
        box-shadow:
          0 0 0 2px var(--hm-surface-2),
          0 0 0 4px var(--hm-text-primary);
      }
      .slot:focus-visible {
        position: relative;
        z-index: 1;
        outline-offset: 4px;
      }
      .selected {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
        padding: var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-surface-1);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
      }
      .row label {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .slot-name {
        flex: 1 1 200px;
      }
      input.from,
      input.to {
        width: 64px;
      }
      input[aria-invalid="true"] {
        border-color: var(--hm-text-danger);
      }
      .field-error {
        margin: 0;
        color: var(--hm-text-danger);
        font-size: var(--hm-font-size-small);
      }
      .delete {
        margin-left: auto;
      }
      /* It takes no place in the column: its dialog lies over the page. */
      hm-days-dialog {
        display: contents;
      }
      @media (max-width: 600px) {
        .week {
          grid-template-columns: minmax(0, 1fr);
        }
        .axis {
          grid-column: 1;
        }
        .days {
          margin-bottom: calc(-1 * var(--hm-space-1));
        }
        .slot {
          height: 44px;
        }
        .steps {
          flex-basis: 100%;
        }
        .steps button {
          flex: 1;
        }
      }
      @media (pointer: coarse) {
        .slot {
          height: 44px;
        }
      }
    `,
  ];

  declare week: DraftWeek;
  declare presets: Presets | undefined;
  declare block: number;
  declare point: number;
  declare locked: boolean;
  declare language: Language;
  declare resets: number;
  declare typed: TypedTexts;
  declare dialog: "split" | "copy" | undefined;
  /** A button here changed the selection or the week, and may be disabled by that. */
  private pressed = false;

  constructor() {
    super();
    this.week = [];
    this.presets = undefined;
    this.block = 0;
    this.point = 0;
    this.locked = true;
    this.language = "en";
    this.resets = 0;
    this.typed = {};
    this.dialog = undefined;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("resets")) this.typed = {};
    // The week under the dialog went, or can no longer be changed.
    if (changed.has("resets") || this.locked) this.dialog = undefined;
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (this.pressed && (changed.has("week") || changed.has("block") || changed.has("point"))) {
      this.pressed = false;
      takeLostFocus(this.slotButton({ block: this.block, point: this.point }));
    }
    if (changed.has("language") && this.reason() !== undefined) this.report();
  }

  private slotButton({ block, point }: SelectedPoint): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(
      `.slot[data-block="${String(block)}"][data-point="${String(point)}"]`,
    );
  }

  private get chosenSlot(): Slot | undefined {
    const block = this.week[this.block];
    return block === undefined ? undefined : slots(block)[this.point];
  }

  private reason(): string | undefined {
    const t = translator(this.language);
    return TIME_FIELDS.flatMap((field) => {
      const refused = this.typed[field]?.refused;
      return refused === undefined ? [] : [refusedText(refused, t)];
    })[0];
  }

  private report(): void {
    emit(this, "hm-invalid-text", { reason: this.reason() });
  }

  private clearTyped(): void {
    this.typed = {};
    this.report();
  }

  private edit(week: DraftWeek): void {
    if (week !== this.week) emit(this, "hm-edit-week", { week });
  }

  private select(to: SelectedPoint): void {
    emit(this, "hm-select-point", to);
  }

  /** The week with a typed time in it, or why it cannot be taken. */
  private taken(
    week: DraftWeek,
    field: TimeField,
    text: string,
  ): Readonly<{ week: DraftWeek }> | Readonly<{ refused: Refused }> {
    const minute = typedMinute(text);
    if (minute === undefined) return { refused: "not_time" };
    // "To" is where the next slot starts.
    const point = field === "from" ? this.point : this.point + 1;
    const block = week[this.block];
    const range = block === undefined ? undefined : moveRange(block, point);
    if (range === undefined) return { week };
    if (minute < range.min || minute > range.max) return { refused: range };
    return { week: movePoint(week, this.block, point, minute) };
  }

  /** Takes the field's text, then one that was refused in the other: it may be in order now. */
  private commit(field: TimeField): void {
    if (this.typed[field] === undefined) return;
    let { week } = this;
    let left: TypedTexts = {};
    if (!this.locked) {
      for (const name of [field, ...TIME_FIELDS.filter((other) => other !== field)]) {
        const typed = this.typed[name];
        if (typed === undefined) continue;
        const result = this.taken(week, name, typed.text);
        if ("week" in result) week = result.week;
        else left = { ...left, [name]: { text: typed.text, refused: result.refused } };
      }
    }
    this.typed = left;
    this.report();
    this.edit(week);
  }

  private step(to: SelectedPoint): void {
    this.pressed = true;
    this.select(to);
  }

  private add(slot: Slot, minute: number): void {
    const split = this.week[this.block]?.points[slot.point]?.preset;
    const preset: PresetName = split === "comfort" ? "eco" : "comfort";
    this.pressed = true;
    this.clearTyped();
    this.edit(addPoint(this.week, this.block, minute, { preset, temperature: undefined }));
    this.select({ block: this.block, point: slot.point + 1 });
  }

  /** The slot before runs on and gets the selection; after the first, the one that takes its place. */
  private deleteSlot(point: number): void {
    const before = { block: this.block, point: Math.max(0, point - 1) };
    this.clearTyped();
    this.edit(removePoint(this.week, this.block, point));
    this.select(before);
    this.slotButton(before)?.focus({ preventScroll: true });
  }

  private readonly onPreset = ({ target }: Event): void => {
    if (!(target instanceof HTMLSelectElement)) return;
    const preset = PRESET_NAMES.find((name) => name === target.value);
    if (preset === undefined) return;
    this.edit(setValue(this.week, this.block, this.point, { preset, temperature: undefined }));
  };

  private valueText(point: DraftPoint, t: Translate): string {
    return point.preset === undefined
      ? t("panel.slot.custom", { value: formatTemperature(point.temperature, this.language) })
      : t(`panel.preset.${point.preset}`);
  }

  private slotName(block: DraftBlock, slot: Slot, point: DraftPoint, t: Translate): string {
    return t("panel.slot.name", {
      days: daysText(block.days, this.language),
      from: timeText(slot.from),
      to: timeText(slot.to),
      value: this.valueText(point, t),
    });
  }

  private bar(block: DraftBlock, index: number, t: Translate): TemplateResult {
    const days = daysText(block.days, this.language);
    return html`<span class="days">${days}</span>
      <div class="bar" role="group" aria-label=${days}>
        ${slots(block).map((slot) => {
          const point = block.points[slot.point];
          if (point === undefined) return nothing;
          const chosen = index === this.block && slot.point === this.point;
          const width = String(((slot.to - slot.from) / DAY_MINUTES) * 100);
          const name = this.slotName(block, slot, point, t);
          return html`<button
            type="button"
            class="slot"
            data-block=${index}
            data-point=${slot.point}
            style="width: ${width}%; --preset: var(--hm-preset-${point.preset ?? "custom"})"
            aria-label=${name}
            title=${name}
            aria-pressed=${chosen ? "true" : "false"}
            @click=${() => {
              this.select({ block: index, point: slot.point });
            }}
          >
            <span>${this.valueText(point, t)}</span>
          </button>`;
        })}
      </div>`;
  }

  /** The slot before or after the selected one, through all blocks of the week. */
  private neighbour(by: 1 | -1): SelectedPoint | undefined {
    const all = this.week.flatMap(({ points }, block) =>
      points.map((_, point) => ({ block, point })),
    );
    const at = all.findIndex(({ block, point }) => block === this.block && point === this.point);
    return at === -1 ? undefined : all[at + by];
  }

  private stepButton(by: 1 | -1, t: Translate): TemplateResult {
    const to = this.neighbour(by);
    const name = by === 1 ? "next" : "previous";
    return html`<button
      type="button"
      class=${name}
      ?disabled=${to === undefined}
      @click=${() => {
        if (to !== undefined) this.step(to);
      }}
    >
      ${t(`panel.slot.${name}`)}
    </button>`;
  }

  /** A time of the selected slot; `fixed`: the day's start or end. */
  private timeField(
    field: TimeField,
    minute: number,
    fixed: boolean,
    t: Translate,
  ): TemplateResult {
    const typed = this.typed[field];
    const invalid = typed?.refused !== undefined;
    return html`<label>
      ${t(`panel.slot.${field}`)}
      <input
        type="text"
        class=${field}
        autocomplete="off"
        maxlength="8"
        .value=${live(typed?.text ?? timeText(minute))}
        ?disabled=${fixed || this.locked}
        aria-invalid=${invalid ? "true" : "false"}
        aria-describedby=${invalid ? `${field}-error` : nothing}
        @input=${({ target }: Event) => {
          if (!(target instanceof HTMLInputElement)) return;
          const refused = this.typed[field]?.refused;
          this.typed = { ...this.typed, [field]: { text: target.value, refused } };
        }}
        @blur=${() => {
          this.commit(field);
        }}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Enter" && !event.isComposing) this.commit(field);
        }}
      />
    </label>`;
  }

  private timeErrors(t: Translate): readonly TemplateResult[] {
    return TIME_FIELDS.flatMap((field) => {
      const refused = this.typed[field]?.refused;
      if (refused === undefined) return [];
      return [
        html`<p class="field-error" id="${field}-error" role="alert">
          ${refusedText(refused, t)}
        </p>`,
      ];
    });
  }

  private presetSelect(point: DraftPoint, t: Translate): TemplateResult {
    const { presets, language } = this;
    // Boost is kept where a slot has it, and is no new choice (S4).
    const offered = PRESET_NAMES.filter((name) => name !== "boost" || point.preset === "boost");
    const text = (name: PresetName): string => {
      const label = t(`panel.preset.${name}`);
      return presets === undefined
        ? label
        : `${label} ${formatTemperature(presets[name], language)}`;
    };
    return html`<select
      class="preset"
      aria-label=${t("panel.slot.preset")}
      ?disabled=${this.locked}
      @change=${this.onPreset}
    >
      ${
        point.preset === undefined
          ? html`<option value=${CUSTOM} .selected=${true}>${this.valueText(point, t)}</option>`
          : nothing
      }
      ${offered.map(
        (name) =>
          html`<option value=${name} .selected=${name === point.preset}>${text(name)}</option>`,
      )}
    </select>`;
  }

  private selectedSlot(
    block: DraftBlock,
    slot: Slot,
    point: DraftPoint,
    t: Translate,
  ): TemplateResult {
    const last = block.points.length - 1;
    return html`<div class="selected">
      <div class="row">
        <span class="slot-name" role="status">
          ${t("panel.slot.selected", { slot: this.slotName(block, slot, point, t) })}
        </span>
        <div class="row steps">${this.stepButton(-1, t)} ${this.stepButton(1, t)}</div>
      </div>
      <div class="row">
        ${this.timeField("from", slot.from, slot.point === 0, t)}
        ${this.timeField("to", slot.to, slot.point === last, t)} ${this.presetSelect(point, t)}
        ${
          point.preset === undefined
            ? html`<button
                type="button"
                class="advanced"
                ?disabled=${this.locked}
                @click=${() => {
                  emit(this, "hm-show-advanced", { block: this.block, point: slot.point });
                }}
              >
                ${t("panel.slot.edit_advanced")}
              </button>`
            : nothing
        }
        <button
          type="button"
          class="delete"
          ?disabled=${this.locked || last === 0}
          @click=${() => {
            this.deleteSlot(slot.point);
          }}
        >
          ${t("panel.slot.delete")}
        </button>
      </div>
      ${this.timeErrors(t)}
    </div>`;
  }

  private actions(block: DraftBlock, slot: Slot, t: Translate): TemplateResult {
    const middle = middleOf(slot);
    const full = block.points.length >= MAX_DAY_POINTS;
    const hint = full
      ? t("panel.slot.add.full", { n: MAX_DAY_POINTS })
      : middle === undefined
        ? t("panel.slot.add.short")
        : undefined;
    const shown = hint !== undefined && !this.locked;
    const open = (mode: "split" | "copy", text: string, disabled: boolean): TemplateResult =>
      html`<button
        type="button"
        class=${mode}
        ?disabled=${this.locked || disabled}
        @click=${() => {
          this.dialog = mode;
        }}
      >
        ${text}
      </button>`;
    return html`<div class="row">
        <button
          type="button"
          class="add"
          aria-describedby=${shown ? "add-hint" : nothing}
          ?disabled=${this.locked || hint !== undefined}
          @click=${() => {
            if (middle !== undefined) this.add(slot, middle);
          }}
        >
          ${t("panel.slot.add")}
        </button>
        ${open("split", t("panel.days.split"), block.days.length < 2)}
        ${open("copy", t("panel.days.copy"), block.days.length === WEEKDAYS.length)}
      </div>
      ${shown ? html`<span class="add-hint muted" id="add-hint">${hint}</span>` : nothing}`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const { chosenSlot: slot, week } = this;
    const block = week[this.block];
    const point = block?.points[this.point];
    return html`<div class="week">
        <div class="axis" aria-hidden="true">
          ${[0, 6, 12, 18, 24].map((hour) => html`<span>${timeText(hour * 60).slice(0, 2)}</span>`)}
        </div>
        ${week.map((item, index) => this.bar(item, index, t))}
      </div>
      ${
        block === undefined || slot === undefined || point === undefined
          ? nothing
          : html`${this.selectedSlot(block, slot, point, t)} ${this.actions(block, slot, t)}`
      }
      <hm-days-dialog
        .open=${this.dialog !== undefined}
        .mode=${this.dialog ?? "split"}
        .week=${week}
        .block=${this.block}
        .point=${this.point}
        .language=${this.language}
        @hm-close-days=${() => {
          this.dialog = undefined;
        }}
      ></hm-days-dialog>`;
  }
}

customElements.define("hm-week-presets", HmWeekPresets);

declare global {
  interface HTMLElementTagNameMap {
    "hm-week-presets": HmWeekPresets;
  }
}

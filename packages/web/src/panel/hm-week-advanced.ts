import type { PresetName, Presets } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { PRESET_NAMES, offeredPresets } from "./config-form.ts";
import "./hm-week-plot.ts";
import type { HmWeekPlot } from "./hm-week-plot.ts";
import { DELETE_ICON } from "./icons.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents } from "./panel-events.ts";
import { snap } from "./plot.ts";
import { base } from "./theme.ts";
import { TypedTexts, takeTime, typedStyles } from "./typed-texts.ts";
import type { Taken } from "./typed-texts.ts";
import {
  MAX_DAY_POINTS,
  addPoint,
  daysText,
  degreesOf,
  degreesText,
  middleOf,
  movePoint,
  removePoint,
  setValue,
  slots,
  timeText,
  typedDegrees,
} from "./week.ts";
import type { DraftPoint, DraftWeek } from "./week.ts";

/** A field of the table, with the index of its point. */
type PointField = `time-${string}` | `degrees-${string}`;

/** The snap select's value for a temperature that is no preset. */
const FREE = "";

const timeField = (point: number): PointField => `time-${String(point)}`;
const degreesField = (point: number): PointField => `degrees-${String(point)}`;
const FIELDS = Array.from({ length: MAX_DAY_POINTS }, (_, point) => [
  timeField(point),
  degreesField(point),
]).flat();

/** Sets a point to typed degrees; `setValue` leaves the week as it is for a value it refuses. */
function takeDegrees(
  week: DraftWeek,
  block: number,
  point: number,
  text: string,
): Taken<DraftWeek> {
  const value = typedDegrees(text);
  if (value !== undefined) {
    const next = setValue(week, block, point, { preset: undefined, temperature: value });
    if (next !== week || week[block]?.points[point]?.temperature === value) return { value: next };
  }
  return { refused: (t) => t("panel.point.not_degrees") };
}

/**
 * The Advanced editor of a week: one block of days at a time as a curve to drag (`hm-week-plot`),
 * and a table where each point's time and temperature can be typed or set to a preset. It gets the
 * `WeekEditorProperties` and reports every change to `hm-schedule-page`, which holds the week and
 * the selection.
 *
 * Only typed texts (`TypedTexts`) and a dragged point (the plot) are kept here. A press on a button
 * leaves the field, and may so bring up a reason: the reasons are below every button, as one above
 * would move the button away from the pointer before its click.
 */
export class HmWeekAdvanced extends LitElement {
  static override properties = {
    week: { attribute: false },
    presets: { attribute: false },
    block: { attribute: false },
    point: { attribute: false },
    chosen: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
    resets: { attribute: false },
  };

  static override styles = [
    base,
    typedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
      }
      .blocks {
        display: flex;
        flex-wrap: wrap;
        gap: var(--hm-space-2);
      }
      .count {
        margin-left: auto;
      }
      .days-hint {
        margin: 0;
      }
      table {
        width: 100%;
        max-width: 480px;
        border-collapse: collapse;
      }
      th {
        padding: 0 var(--hm-space-1);
        text-align: left;
        font-weight: 400;
      }
      td {
        padding: var(--hm-space-1);
      }
      tr[aria-current] td {
        background: var(--hm-surface-1);
      }
      td:first-child {
        border-radius: var(--hm-radius) 0 0 var(--hm-radius);
      }
      td:last-child {
        width: 1%;
        border-radius: 0 var(--hm-radius) var(--hm-radius) 0;
      }
      td input {
        width: 64px;
      }
      .fixed {
        padding-left: 9px;
      }
      .snap {
        width: 100%;
        min-width: 80px;
      }
      .delete {
        display: flex;
        align-items: center;
        justify-content: center;
        padding-inline: var(--hm-space-2);
      }
      .delete svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
      /* At 360 px the longest preset name fits in its select only when all else is this narrow. */
      @media (max-width: 600px) {
        table {
          width: calc(100% + 2 * var(--hm-space-2));
          margin-inline: calc(-1 * var(--hm-space-2));
        }
        th,
        td {
          padding-inline: 2px;
        }
        tr[data-point] input[type="text"] {
          width: 50px;
          padding-inline: var(--hm-space-1);
        }
        tr[data-point] td:nth-child(2) input[type="text"] {
          width: 44px;
        }
        .fixed {
          padding-left: 5px;
        }
        .snap {
          padding-inline: 2px;
          text-overflow: ellipsis;
        }
      }
    `,
  ];

  declare week: DraftWeek;
  declare presets: Presets | undefined;
  declare block: number;
  declare point: number;
  declare chosen: boolean;
  declare locked: boolean;
  declare language: Language;
  declare resets: number;
  private readonly typed = new TypedTexts<DraftWeek, PointField>(this, {
    fields: () => FIELDS,
    value: () => this.week,
    taken: (week, field, text) => this.taken(week, field, text),
    changed: (week) => {
      this.edit(week);
    },
  });
  /** Moves the focus once the week with a point more or less is shown. */
  private focusNext: (() => void) | undefined = undefined;
  /** The control of a row that got the focus without the person going there. */
  private given: EventTarget | undefined = undefined;

  constructor() {
    super();
    this.week = [];
    this.presets = undefined;
    this.block = 0;
    this.point = 0;
    this.chosen = false;
    this.locked = true;
    this.language = "en";
    this.resets = 0;
  }

  protected override updated(changed: PropertyValues<this>): void {
    const { focusNext } = this;
    if (focusNext === undefined || !changed.has("week")) return;
    this.focusNext = undefined;
    focusNext();
  }

  /** Focuses the selected point, for a page that has just shown this editor at it. */
  focusPoint(): void {
    void this.updateComplete.then(() => {
      this.focusHandle(this.point);
    });
  }

  /**
   * Takes what is typed, as leaving its field does; the page asks for it before it saves. A point
   * that is still dragged goes back.
   */
  takeText(): void {
    this.plot?.putBack();
    this.typed.take();
  }

  private taken(week: DraftWeek, field: PointField, text: string): Taken<DraftWeek> {
    const point = Number(field.slice(field.indexOf("-") + 1));
    return field.startsWith("time-")
      ? takeTime(week, this.block, point, text, "point")
      : takeDegrees(week, this.block, point, text);
  }

  private get plot(): HmWeekPlot | null {
    return this.renderRoot.querySelector("hm-week-plot");
  }

  private edit(week: DraftWeek): void {
    if (week !== this.week) emit(this, "hm-edit-week", { week });
  }

  private select(to: PanelEvents["hm-select-point"]): void {
    const same = to.block === this.block && to.point === this.point;
    if (!same || (to.unasked !== true && !this.chosen)) emit(this, "hm-select-point", to);
  }

  /** A focus that the editor or the window's return gives chooses no point. */
  private onRowFocus(target: EventTarget | null, point: number): void {
    if (target === this.given) return;
    this.given = undefined;
    this.select({ block: this.block, point });
  }

  private readonly onRowBlur = ({ target }: Event): void => {
    // With the window the focus stays where it is; else the person went away from it.
    if (deepActive(this.ownerDocument) === target) this.given = target;
    else if (target === this.given) this.given = undefined;
  };

  /** The drag is part of what this editor holds back from the page. */
  private readonly onDrag = (event: CustomEvent<PanelEvents["hm-typing-text"]>): void => {
    event.stopPropagation();
    this.typed.hold(event.detail.typing);
  };

  private readonly onMove = ({ detail }: CustomEvent<PanelEvents["hm-move-point"]>): void => {
    const { point, minute, celsius } = detail;
    const { block } = this;
    // What changed answers a text that could not be taken; one of the other field stays (S15).
    this.typed.clear([
      ...(minute === this.week[block]?.points[point]?.minute ? [] : [timeField(point)]),
      ...(celsius === undefined ? [] : [degreesField(point)]),
    ]);
    const moved = movePoint(this.week, block, point, minute);
    this.edit(
      celsius === undefined
        ? moved
        : setValue(moved, block, point, { preset: undefined, temperature: celsius }),
    );
  };

  private readonly onAdd = ({ detail }: CustomEvent<PanelEvents["hm-add-point"]>): void => {
    const { minute, celsius } = detail;
    // A finger's tap takes the focus from a field only after it.
    const before = this.typed.take();
    // The text may just have moved a point to that time.
    if (!this.add(before, minute, { preset: undefined, temperature: celsius })) {
      this.plot?.refuseTaken(minute);
    }
  };

  /** Halves the span after the selected point. The new one has its value, so nothing heats anew. */
  private readonly onAddButton = (): void => {
    const before = this.typed.take();
    const { minute, value } = this.halfway(before);
    if (minute !== undefined && value !== undefined) this.add(before, minute, value);
  };

  /** The selected point, and the middle between it and the next one. */
  private halfway(
    week: DraftWeek,
  ): Readonly<{ minute: number | undefined; value: DraftPoint | undefined }> {
    const block = week[this.block];
    const slot = block === undefined ? undefined : slots(block)[this.point];
    return {
      minute: slot === undefined ? undefined : middleOf(slot),
      value: block?.points[this.point],
    };
  }

  /** Adds a point to the week, selects it and gives it the focus; false when the week takes none. */
  private add(
    before: DraftWeek,
    minute: number,
    value: Pick<DraftPoint, "preset" | "temperature">,
  ): boolean {
    const { block } = this;
    const week = addPoint(before, block, minute, value);
    if (week === before) return false;
    this.typed.clear();
    const point = week[block]?.points.findIndex((item) => item.minute === minute) ?? 0;
    this.focusNext = () => {
      this.focusHandle(point);
    };
    this.edit(week);
    this.select({ block, point });
    return true;
  }

  /** The point before runs on, and gets the selection and what `focus` gives it. */
  private delete(point: number, focus: (before: number) => void): void {
    this.typed.clear();
    this.focusNext = () => {
      focus(point - 1);
    };
    this.edit(removePoint(this.week, this.block, point));
    this.select({ block: this.block, point: point - 1, unasked: true });
  }

  /** Focuses the point on the curve; in the table while there is no curve. */
  private focusHandle(point: number): void {
    void this.plot?.focusHandle(point).then((focused) => {
      if (focused) return;
      const control = this.rowOf(point)?.querySelector("select");
      this.given = control ?? undefined;
      control?.focus();
    });
  }

  private rowOf(point: number): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`tr[data-point="${String(point)}"]`);
  }

  private readonly focusRow = (point: number): void => {
    const row = this.rowOf(point);
    // The first point has no Delete.
    const control =
      row?.querySelector<HTMLElement>("button.delete") ?? row?.querySelector("select");
    this.given = control ?? undefined;
    control?.focus({ preventScroll: true });
  };

  private onSnap(point: number, value: string): void {
    const item = this.week[this.block]?.points[point];
    const degrees = item === undefined ? undefined : degreesOf(item, this.presets);
    const preset = PRESET_NAMES.find((name) => name === value);
    if (preset === undefined && degrees === undefined) return;
    const temperature =
      preset === undefined && degrees !== undefined
        ? snap({ minute: 0, celsius: degrees }).celsius
        : undefined;
    this.typed.clear([degreesField(point)]);
    this.edit(setValue(this.week, this.block, point, { preset, temperature }));
  }

  private blocks(t: Translate): TemplateResult {
    return html`<div class="blocks" role="group" aria-label=${t("panel.point.days")}>
      ${this.week.map(
        ({ days }, block) =>
          html`<button
            type="button"
            data-block=${block}
            aria-pressed=${block === this.block ? "true" : "false"}
            @click=${() => {
              if (block !== this.block) this.select({ block, point: 0, unasked: true });
            }}
          >
            ${daysText(days, this.language)}
          </button>`,
      )}
    </div>`;
  }

  private snapSelect(item: DraftPoint, point: number, t: Translate): TemplateResult {
    const option = (value: PresetName | typeof FREE, text: string): TemplateResult =>
      html`<option
        value=${value}
        .selected=${value === (item.preset ?? FREE)}
        ?disabled=${value === FREE && degreesOf(item, this.presets) === undefined}
      >
        ${text}
      </option>`;
    return html`<select
      class="snap"
      aria-label=${t("panel.point.field", { name: t("panel.point.snap"), n: point + 1 })}
      ?disabled=${this.locked}
      @change=${({ target }: Event) => {
        if (target instanceof HTMLSelectElement) this.onSnap(point, target.value);
      }}
    >
      ${option(FREE, t("panel.point.snap.free"))}
      ${offeredPresets(item.preset).map((name) => option(name, t(`panel.preset.${name}`)))}
    </select>`;
  }

  private row(item: DraftPoint, point: number, t: Translate): TemplateResult {
    const degrees = degreesOf(item, this.presets);
    const label = (name: string): TemplateResult =>
      html`<span class="unseen">${t("panel.point.field", { name, n: point + 1 })}</span>`;
    return html`<tr
      data-point=${point}
      aria-current=${point === this.point ? "true" : nothing}
      @focusin=${({ target }: Event) => {
        this.onRowFocus(target, point);
      }}
      @focusout=${this.onRowBlur}
    >
      <td>
        ${
          point === 0
            ? html`<span class="fixed">${timeText(item.minute)}</span>`
            : this.typed.input(timeField(point), {
                shown: timeText(item.minute),
                disabled: false,
                label: label(t("panel.point.time")),
              })
        }
      </td>
      <td>
        ${this.typed.input(degreesField(point), {
          shown: degrees === undefined ? "" : degreesText(degrees, this.language),
          disabled: false,
          label: label(t("panel.point.degrees")),
        })}
      </td>
      <td>${this.snapSelect(item, point, t)}</td>
      <td>
        ${
          point === 0
            ? nothing
            : html`<button
                type="button"
                class="delete"
                aria-label=${t("panel.point.delete", { n: point + 1 })}
                title=${t("panel.point.delete", { n: point + 1 })}
                ?disabled=${this.locked}
                @click=${() => {
                  this.delete(point, this.focusRow);
                }}
              >
                ${DELETE_ICON}
              </button>`
        }
      </td>
    </tr>`;
  }

  private addButton(points: readonly DraftPoint[], t: Translate): TemplateResult {
    const hint =
      points.length >= MAX_DAY_POINTS
        ? t("panel.slot.add.full", { n: MAX_DAY_POINTS })
        : this.halfway(this.week).minute === undefined
          ? t("panel.point.add.short")
          : undefined;
    const shown = hint !== undefined && !this.locked;
    return html`<div class="head">
      <button
        type="button"
        class="add"
        aria-describedby=${shown ? "add-hint" : nothing}
        ?disabled=${this.locked || hint !== undefined}
        @click=${this.onAddButton}
      >
        ${t("panel.point.add")}
      </button>
      ${shown ? html`<span class="muted" id="add-hint">${hint}</span>` : nothing}
    </div>`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const points = this.week[this.block]?.points ?? [];
    return html`<div class="head">
        ${this.blocks(t)}
        <span class="count muted">
          ${t("panel.point.count", { n: points.length, max: MAX_DAY_POINTS })}
        </span>
      </div>
      ${this.locked ? nothing : html`<p class="days-hint muted">${t("panel.point.days_hint")}</p>`}
      <hm-week-plot
        .week=${this.week}
        .presets=${this.presets}
        .block=${this.block}
        .point=${this.point}
        .chosen=${this.chosen}
        .locked=${this.locked}
        .language=${this.language}
        .resets=${this.resets}
        @hm-typing-text=${this.onDrag}
        @hm-move-point=${this.onMove}
        @hm-add-point=${this.onAdd}
        @hm-delete-point=${({ detail }: CustomEvent<PanelEvents["hm-delete-point"]>) => {
          this.delete(detail.point, (before) => {
            this.focusHandle(before);
          });
        }}
      ></hm-week-plot>
      <table>
        <thead>
          <tr class="muted">
            <th scope="col">${t("panel.point.time")}</th>
            <th scope="col">${t("panel.point.degrees")}</th>
            <th scope="col">${t("panel.point.snap")}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${points.map((item, point) => this.row(item, point, t))}
        </tbody>
      </table>
      ${this.addButton(points, t)} ${this.typed.errors()}`;
  }
}

customElements.define("hm-week-advanced", HmWeekAdvanced);

declare global {
  interface HTMLElementTagNameMap {
    "hm-week-advanced": HmWeekAdvanced;
  }
}

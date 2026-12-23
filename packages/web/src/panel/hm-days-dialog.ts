import type { Weekday } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, TextKey } from "../i18n.ts";
import { Modal, modalStyles } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { base } from "./theme.ts";
import { WEEKDAYS, copyTo, daysText, splitDays } from "./week.ts";
import type { DraftWeek } from "./week.ts";

type Mode = "split" | "copy";

const TEXTS: Readonly<Record<Mode, Readonly<{ title: TextKey; hint: TextKey; apply: TextKey }>>> = {
  split: {
    title: "panel.days.split.title",
    hint: "panel.schedule.held.equal_days",
    apply: "panel.days.split.do",
  },
  copy: {
    title: "panel.days.copy.title",
    hint: "panel.days.copy.hint",
    apply: "panel.days.copy.do",
  },
};

/**
 * Picks days for a block of the week: `split` gives some of its days a block of their own, `copy`
 * gives its points to days of other blocks. It reports the changed week (`hm-edit-week`) and the
 * block to go on with (`hm-select-point`: the days split off, or the block copied from, wherever
 * they stand then), and asks to be closed (`hm-close-days`); the focus then goes to `next`. The
 * picked days are reset when it opens.
 */
export class HmDaysDialog extends LitElement {
  static override properties = {
    open: { attribute: false },
    mode: { attribute: false },
    week: { attribute: false },
    block: { attribute: false },
    point: { attribute: false },
    language: { attribute: false },
    next: { attribute: false },
    picked: { state: true },
  };

  static override styles = [
    base,
    modalStyles,
    css`
      .day {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
      }
      p {
        margin: 0;
      }
      .apply {
        align-self: flex-end;
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
        border-color: var(--hm-text-accent);
      }
    `,
  ];

  declare open: boolean;
  declare mode: Mode;
  declare week: DraftWeek;
  declare block: number;
  /** The selected point, which stays selected in the block to go on with. */
  declare point: number;
  declare language: Language;
  /** Names what gets the focus after a change: the opener may be disabled by it. */
  declare next: (() => HTMLElement | null) | undefined;
  declare picked: readonly Weekday[];
  private readonly modal: Modal;

  constructor() {
    super();
    this.open = false;
    this.mode = "split";
    this.week = [];
    this.block = 0;
    this.point = 0;
    this.language = "en";
    this.next = undefined;
    this.picked = [];
    this.modal = new Modal(this, {
      busy: () => false,
      changed: () => this.picked.length > 0,
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("open") && this.open) this.picked = [];
  }

  private get own(): readonly Weekday[] {
    return this.week[this.block]?.days ?? [];
  }

  /** The days that may be picked: the block's own to split, the others to copy to. */
  private get offered(): readonly Weekday[] {
    return WEEKDAYS.filter((day) => this.own.includes(day) === (this.mode === "split"));
  }

  /** The picked days that are still offered. */
  private get days(): readonly Weekday[] {
    return this.picked.filter((day) => this.offered.includes(day));
  }

  /** The week with these days moved; the same week when that changes nothing. */
  private changedWeek(): DraftWeek {
    const { days } = this;
    return this.mode === "split"
      ? splitDays(this.week, this.block, days)
      : copyTo(this.week, this.block, days);
  }

  private readonly close = (): void => {
    emit(this, "hm-close-days", {});
  };

  private readonly apply = (): void => {
    const week = this.changedWeek();
    const kept = this.mode === "split" ? this.days[0] : this.own[0];
    if (week === this.week || kept === undefined) return;
    const block = week.findIndex((item) => item.days.includes(kept));
    emit(this, "hm-edit-week", { week });
    emit(this, "hm-select-point", { block, point: this.point, unasked: true });
    this.modal.next = this.next;
    this.close();
  };

  private toggle(day: Weekday): void {
    this.picked = this.picked.includes(day)
      ? this.picked.filter((other) => other !== day)
      : [...this.picked, day];
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.open) return nothing;
    const t = translator(this.language);
    const texts = TEXTS[this.mode];
    const title = t(texts.title, { days: daysText(this.own, this.language) });
    return html`<dialog aria-label=${title}>
      <div class="dialog">
        <div class="head">
          <h2 tabindex="-1">${title}</h2>
          <button type="button" class="close" @click=${this.close}>${t("panel.add.close")}</button>
        </div>
        <div>
          ${this.offered.map(
            (day) =>
              html`<label class="day tap">
                <input
                  type="checkbox"
                  value=${day}
                  .checked=${this.picked.includes(day)}
                  @change=${() => {
                    this.toggle(day);
                  }}
                />
                ${daysText([day], this.language)}
              </label>`,
          )}
        </div>
        <p class="muted">${t(texts.hint)}</p>
        <button
          type="button"
          class="apply"
          ?disabled=${this.changedWeek() === this.week}
          @click=${this.apply}
        >
          ${t(texts.apply)}
        </button>
      </div>
    </dialog>`;
  }
}

customElements.define("hm-days-dialog", HmDaysDialog);

declare global {
  interface HTMLElementTagNameMap {
    "hm-days-dialog": HmDaysDialog;
  }
}

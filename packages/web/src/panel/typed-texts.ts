import { css, html, nothing } from "lit";
import type { LitElement, ReactiveController, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { movePoint, moveRange, timeText, typedMinute } from "./week.ts";
import type { DraftWeek } from "./week.ts";

/** Why a typed text cannot be taken, in words. */
export type Refusal = (t: Translate) => string;

/** The week with a typed text in it, or why it cannot be taken. */
export type Taken = Readonly<{ week: DraftWeek }> | Readonly<{ refused: Refusal }>;

/** What a week editor tells its `TypedTexts`; the first four are its properties. */
export type TypingEditor<Field extends string> = LitElement &
  Readonly<{
    week: DraftWeek;
    locked: boolean;
    language: Language;
    resets: number;
    /** Puts a field's text in the given week. */
    taken(week: DraftWeek, field: Field, text: string): Taken;
  }>;

/** `refused` once the field was left. */
type TypedText = Readonly<{ text: string; refused: Refusal | undefined }>;

export const typedStyles = css`
  /* As specific as the border every input has in \`base\`. */
  input[type="text"][aria-invalid="true"] {
    border-color: var(--hm-text-danger);
  }
  .field-error {
    margin: 0;
    color: var(--hm-text-danger);
    font-size: var(--hm-font-size-small);
  }
`;

/**
 * Moves a point to a typed time; the day's first point, or none, stays as it is. `called`: what a
 * refusal calls the things that stay in order, as the editor does.
 */
export function takeTime(
  week: DraftWeek,
  block: number,
  point: number,
  text: string,
  called: "slot" | "point",
): Taken {
  const minute = typedMinute(text);
  if (minute === undefined) return { refused: (t) => t("panel.slot.not_time") };
  const item = week[block];
  const range = item === undefined ? undefined : moveRange(item, point);
  if (range === undefined) return { week };
  const { min, max } = range;
  if (minute < min || minute > max) {
    return {
      refused: (t) => t(`panel.${called}.out_of_order`, { min: timeText(min), max: timeText(max) }),
    };
  }
  return { week: movePoint(week, block, point, minute) };
}

/**
 * Keeps the texts typed in a week editor's fields that its week does not hold. A text is taken
 * (`hm-edit-week`) when its field is left, on Enter, or by `take`; one that cannot be taken stays
 * with its reason (S15). The page is told of any such text at once (`hm-typing-text`), so that it
 * holds the week the text was typed for, and of a refused one (`hm-invalid-text`). A change of
 * `resets`, and the editor leaving the page, clear them all. A point that is being dragged counts as
 * such a text too (`hold`).
 */
export class TypedTexts<Field extends string> implements ReactiveController {
  private readonly host: TypingEditor<Field>;
  private readonly fields: readonly Field[];
  private readonly texts = new Map<Field, TypedText>();
  /** A point of the editor is being dragged. */
  private held = false;
  /** As in the last render. */
  private resets: number | undefined = undefined;
  private language: Language | undefined = undefined;
  /** The element the editor is in: once out of the page, the editor's own events reach nobody. */
  private outer: HTMLElement | undefined = undefined;

  /** `fields` in the order in which their reasons are shown. */
  constructor(host: TypingEditor<Field>, fields: readonly Field[]) {
    this.host = host;
    this.fields = fields;
    host.addController(this);
  }

  hostConnected(): void {
    const root = this.host.getRootNode();
    this.outer =
      root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : undefined;
  }

  hostDisconnected(): void {
    if (this.texts.size === 0 && !this.held) return;
    this.held = false;
    this.clear();
  }

  hostUpdate(): void {
    if (this.host.resets === this.resets) return;
    this.resets = this.host.resets;
    if (this.texts.size > 0) this.clear();
  }

  hostUpdated(): void {
    if (this.host.language === this.language) return;
    this.language = this.host.language;
    if (this.reason() !== undefined) this.report();
  }

  /** Lets go of the texts, by default of all. */
  clear(fields: readonly Field[] = this.fields): void {
    for (const field of fields) this.texts.delete(field);
    this.changed();
  }

  /** A point is dragged, or no longer: until it is released the week does not hold its place. */
  hold(held: boolean): void {
    this.held = held;
    this.report();
  }

  /**
   * Takes every text, the one of `first` before the others, and gives the week with them. Each that
   * is taken may bring another in order, so the ones left are tried again.
   */
  take(first?: Field): DraftWeek {
    if (this.texts.size === 0) return this.host.week;
    const { host } = this;
    const before = host.week;
    let week = before;
    const order = [...this.texts.keys()].sort((a, b) => Number(b === first) - Number(a === first));
    // Nothing can be changed now: the fields show the week again.
    if (host.locked) this.texts.clear();
    for (let again = this.texts.size > 0; again;) {
      again = false;
      for (const field of order) {
        const typed = this.texts.get(field);
        if (typed === undefined) continue;
        const result = host.taken(week, field, typed.text);
        if ("week" in result) {
          week = result.week;
          this.texts.delete(field);
          again = true;
        } else this.texts.set(field, { text: typed.text, refused: result.refused });
      }
    }
    this.changed();
    if (week !== before) emit(host, "hm-edit-week", { week });
    return week;
  }

  /** A field for one value; `shown`: the value as the week holds it. */
  input(
    field: Field,
    {
      shown,
      disabled,
      label,
    }: Readonly<{ shown: string; disabled: boolean; label: string | TemplateResult }>,
  ): TemplateResult {
    const typed = this.texts.get(field);
    const invalid = typed?.refused !== undefined;
    return html`<label>
      ${label}
      <input
        type="text"
        class=${field}
        autocomplete="off"
        maxlength="8"
        .value=${live(typed?.text ?? shown)}
        ?disabled=${disabled || this.host.locked}
        aria-invalid=${invalid ? "true" : "false"}
        aria-describedby=${invalid ? `${field}-error` : nothing}
        @input=${({ target }: Event) => {
          if (target instanceof HTMLInputElement) this.type(field, target.value, shown);
        }}
        @blur=${({ target }: Event) => {
          // The window lost the focus, not the field: the text may be half typed.
          if (deepActive(this.host.ownerDocument) !== target) this.leave(field);
        }}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Enter" && !event.isComposing) this.leave(field);
        }}
      />
    </label>`;
  }

  /** The reason of each refused text; its field names it as its description. */
  errors(): readonly TemplateResult[] {
    const t = translator(this.host.language);
    return this.fields.flatMap((field) => {
      const refused = this.texts.get(field)?.refused;
      if (refused === undefined) return [];
      return [html`<p class="field-error" id="${field}-error" role="alert">${refused(t)}</p>`];
    });
  }

  private type(field: Field, text: string, shown: string): void {
    if (text === shown) this.texts.delete(field);
    else this.texts.set(field, { text, refused: this.texts.get(field)?.refused });
    this.changed();
  }

  private leave(field: Field): void {
    if (this.texts.has(field)) this.take(field);
  }

  private reason(): string | undefined {
    const t = translator(this.host.language);
    return this.fields
      .map((field) => this.texts.get(field)?.refused)
      .find((refused) => refused !== undefined)?.(t);
  }

  private changed(): void {
    this.host.requestUpdate();
    this.report();
  }

  private report(): void {
    const from = this.host.isConnected ? this.host : (this.outer ?? this.host);
    emit(from, "hm-typing-text", { typing: this.texts.size > 0 || this.held });
    emit(from, "hm-invalid-text", { reason: this.reason() });
  }
}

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

/** The value with a typed text in it, or why it cannot be taken. */
export type Taken<Value> = Readonly<{ value: Value }> | Readonly<{ refused: Refusal }>;

/** The element with the fields; these are its properties. */
export type TypingHost = LitElement &
  Readonly<{ locked: boolean; language: Language; resets: number }>;

/** What such an element tells its `TypedTexts` of the value that its fields are parts of. */
export type TypingOwner<Value, Field extends string> = Readonly<{
  /** The fields on screen, in the order in which their reasons are shown. */
  fields(): readonly Field[];
  /** As the page holds it. */
  value(): Value;
  /** Puts a field's text in the given value; `typed`: what another field holds that is not in it. */
  taken(
    value: Value,
    field: Field,
    text: string,
    typed: (field: Field) => string | undefined,
  ): Taken<Value>;
  /** Tells the page of the value with the texts that were taken. */
  changed(value: Value): void;
}>;

/** One text field; `shown`: its value as the page holds it. */
export type TypedField = Readonly<{
  shown: string;
  disabled?: boolean;
  id?: string;
  /** Its class; the field's name when left out. */
  name?: string;
  /** The `id` of the elements that name and that describe it, the reason of a refusal aside. */
  labelledBy?: string;
  describedBy?: string;
  inputMode?: "decimal" | "numeric" | "text";
  /** 8 when left out, which every time and number fits. */
  maxLength?: number;
  /** Refused by the server, so that the page shows why. */
  invalid?: boolean;
  /**
   * Fields of the same name are typed together: going from one to another leaves neither, and
   * leaving any of them for elsewhere, or Enter in it, takes what is typed in all.
   */
  together?: string;
}>;

/** `refused` once the field was left. */
type TypedText = Readonly<{
  text: string;
  refused: Refusal | undefined;
  together: string | undefined;
}>;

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
): Taken<DraftWeek> {
  const minute = typedMinute(text);
  if (minute === undefined) return { refused: (t) => t("panel.slot.not_time") };
  const item = week[block];
  const range = item === undefined ? undefined : moveRange(item, point);
  if (range === undefined) return { value: week };
  const { min, max } = range;
  if (minute < min || minute > max) {
    return {
      refused: (t) => t(`panel.${called}.out_of_order`, { min: timeText(min), max: timeText(max) }),
    };
  }
  return { value: movePoint(week, block, point, minute) };
}

/**
 * Keeps the texts typed in an element's fields that the value they are part of (a week, a settings
 * form) does not hold. A text is taken (`changed`) when its field is left, on Enter, or by `take`;
 * one that cannot be taken stays with its reason (S15). The page is told of any such text at once
 * (`hm-typing-text`), so that it holds the value the text was typed for, and of a refused one
 * (`hm-invalid-text`). A change of `resets`, and the element leaving the page, clear them all; the
 * text of a field that is no longer one of the `fields` goes with it. A point that is being dragged
 * counts as such a text too (`hold`).
 */
export class TypedTexts<Value, Field extends string> implements ReactiveController {
  private readonly host: TypingHost;
  private readonly owner: TypingOwner<Value, Field>;
  private readonly texts = new Map<Field, TypedText>();
  /** A point of the editor is being dragged. */
  private held = false;
  /** As in the last render. */
  private resets: number | undefined = undefined;
  private language: Language | undefined = undefined;
  /** The element the editor is in: once out of the page, the editor's own events reach nobody. */
  private outer: HTMLElement | undefined = undefined;

  constructor(host: TypingHost, owner: TypingOwner<Value, Field>) {
    this.host = host;
    this.owner = owner;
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
    if (this.texts.size === 0) {
      this.resets = this.host.resets;
      return;
    }
    if (this.host.resets !== this.resets) {
      this.resets = this.host.resets;
      this.clear();
      return;
    }
    // Nobody could correct the text of a field that is no longer shown.
    const shown = new Set(this.owner.fields());
    const gone = [...this.texts.keys()].filter((field) => !shown.has(field));
    if (gone.length > 0) this.clear(gone);
  }

  hostUpdated(): void {
    if (this.host.language === this.language) return;
    this.language = this.host.language;
    if (this.reason() !== undefined) this.report();
  }

  /** Lets go of the texts, by default of all. */
  clear(fields: Iterable<Field> = [...this.texts.keys()]): void {
    for (const field of fields) this.texts.delete(field);
    this.changed();
  }

  /** A point is dragged, or no longer: until it is released the value does not hold its place. */
  hold(held: boolean): void {
    this.held = held;
    this.report();
  }

  /**
   * Takes every text, the one of `first` before the others, and gives the value with them. Each that
   * is taken may bring another in order, so the ones left are tried again.
   */
  take(first?: Field): Value {
    const { host, owner } = this;
    const before = owner.value();
    if (this.texts.size === 0) return before;
    let value = before;
    const order = [...this.texts.keys()].sort((a, b) => Number(b === first) - Number(a === first));
    // Nothing can be changed now: the fields show the value again.
    if (host.locked) this.texts.clear();
    for (let again = this.texts.size > 0; again;) {
      again = false;
      for (const field of order) {
        const typed = this.texts.get(field);
        if (typed === undefined) continue;
        const result = owner.taken(
          value,
          field,
          typed.text,
          (other) => this.texts.get(other)?.text,
        );
        if ("value" in result) {
          value = result.value;
          this.texts.delete(field);
          again = true;
        } else this.texts.set(field, { ...typed, refused: result.refused });
      }
    }
    this.changed();
    if (value !== before) owner.changed(value);
    return value;
  }

  /** A field for one value, in its label. */
  input(field: Field, about: TypedField & Readonly<{ label: string | TemplateResult }>) {
    const refused = this.refusal(field) !== undefined;
    const describedBy = refused ? { describedBy: `${field}-error` } : {};
    return html`<label>
      ${about.label} ${this.control(field, { ...about, ...describedBy })}
    </label>`;
  }

  /** A field for one value without a label. */
  control(field: Field, about: TypedField): TemplateResult {
    const { shown, together } = about;
    const invalid = about.invalid === true || this.refusal(field) !== undefined;
    return html`<input
      type="text"
      id=${about.id ?? nothing}
      class=${about.name ?? field}
      autocomplete="off"
      inputmode=${about.inputMode ?? nothing}
      maxlength=${about.maxLength ?? 8}
      data-together=${together ?? nothing}
      .value=${live(this.texts.get(field)?.text ?? shown)}
      ?disabled=${about.disabled === true || this.host.locked}
      aria-invalid=${invalid ? "true" : "false"}
      aria-labelledby=${about.labelledBy ?? nothing}
      aria-describedby=${about.describedBy ?? nothing}
      @input=${({ target }: Event) => {
        if (target instanceof HTMLInputElement) this.type(field, target.value, shown, together);
      }}
      @blur=${({ target, relatedTarget: next }: FocusEvent) => {
        if (together !== undefined && next instanceof HTMLElement) {
          if (next.dataset.together === together) return;
        }
        // The window lost the focus, not the field: the text may be half typed.
        if (deepActive(this.host.ownerDocument) !== target) this.leave(field, together);
      }}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter" && !event.isComposing) this.leave(field, together);
      }}
    />`;
  }

  /** Why the field's text was refused, in words. */
  refusal(field: Field): string | undefined {
    return this.texts.get(field)?.refused?.(translator(this.host.language));
  }

  /** The reason of each refused text; its field names it as its description. */
  errors(): readonly TemplateResult[] {
    return this.owner.fields().flatMap((field) => {
      const refused = this.refusal(field);
      if (refused === undefined) return [];
      return [html`<p class="field-error" id="${field}-error" role="alert">${refused}</p>`];
    });
  }

  private type(field: Field, text: string, shown: string, together: string | undefined): void {
    if (text === shown) this.texts.delete(field);
    else this.texts.set(field, { text, refused: this.texts.get(field)?.refused, together });
    this.changed();
  }

  private leave(field: Field, together: string | undefined): void {
    const inGroup = [...this.texts.values()].some(
      (typed) => together !== undefined && typed.together === together,
    );
    if (inGroup || this.texts.has(field)) this.take(field);
  }

  private reason(): string | undefined {
    return this.owner
      .fields()
      .map((field) => this.refusal(field))
      .find((refused) => refused !== undefined);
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

import type { EntityView, Presets } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { offeredPresets, sameValue } from "./config-form.ts";
import type { FieldConflict } from "./draft-outcome.ts";
import { conflictNote, formStyles } from "./form-parts.ts";
import "./hm-entity-picker.ts";
import { DELETE_ICON, LOCK_ICON } from "./icons.ts";
import { takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { choiceOf, leftToPage, listOf, noLimitOf, unitOf } from "./setting-controls.ts";
import type { EntitySource } from "./setting-controls.ts";
import { presetText, settingText } from "./setting-text.ts";
import {
  NO_LIMIT,
  brokenLimits,
  housePresets,
  limitsText,
  presetOf,
  refsOf,
  shownNumber,
  textOf,
  textsOf,
} from "./settings-form.ts";
import type { SettingField, SettingValue, SettingsForm } from "./settings-form.ts";
import { entityListKey } from "./store.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";
import { TypedTexts, typedStyles } from "./typed-texts.ts";
import type { Taken, TypedField } from "./typed-texts.ts";
import { timeText, typedMinute } from "./week.ts";

/** The typed texts of a row: the one it has, or the two of a pair. */
type Part = "value" | "below" | "above" | "from" | "to";
/** A typed text's field: a setting's id, `#` and the part. */
type TypedId = `${string}#${Part}`;

/** The core's limit on a name (`parseName`), which a title of events has too. */
const MAX_TEXT = 64;
const CONTROL_CHARACTER = /\p{Cc}/u;

/** The other text of a pair, which is taken together with this one. */
const OTHER = { below: "above", above: "below", from: "to", to: "from" } as const;

/** The texts of a row that are on screen while the field has this value. */
function partsOf({ kind }: SettingField, value: SettingValue | undefined): readonly Part[] {
  if (value === undefined) return [];
  switch (kind) {
    case "number":
    case "text":
      return ["value"];
    case "target":
      return presetOf(value) === undefined ? ["value"] : [];
    case "limit":
      return value === NO_LIMIT ? [] : ["value"];
    case "thresholds":
      return ["below", "above"];
    case "quiet_hours":
      return textsOf(value).on === "on" ? ["from", "to"] : [];
    default:
      return [];
  }
}

/** The value for a typed text, or why the core would refuse it. */
function takeSingle(field: SettingField, text: string, form: SettingsForm): Taken<SettingValue> {
  if (field.kind === "text") {
    const value = text.trim();
    const { length } = Array.from(value);
    return length === 0 || length > MAX_TEXT || CONTROL_CHARACTER.test(value)
      ? { refused: (t) => t("issue.name_invalid") }
      : { value };
  }
  const broken = brokenLimits(field, text, form);
  return broken === undefined
    ? { value: plainNumber(text) }
    : { refused: (t) => limitsText(broken, t) };
}

/** A number as the form has it: `045` is 45, and `0,4` is 0.4. */
const plainNumber = (text: string): string => String(Number(text.trim().replace(",", ".")));

function takePair(
  field: SettingField,
  texts: Readonly<Record<string, string>>,
  form: SettingsForm,
): Taken<SettingValue> {
  if (field.kind === "thresholds") {
    const broken = brokenLimits(field, texts, form);
    if (broken !== undefined) return { refused: (t) => limitsText(broken, t) };
    const { below = "", above = "" } = texts;
    return { value: { below: plainNumber(below), above: plainNumber(above) } };
  }
  const [from, to] = [typedMinute(texts.from ?? ""), typedMinute(texts.to ?? "")];
  if (from === undefined || to === undefined) {
    return { refused: (t) => t("panel.slot.not_time") };
  }
  if (from === to) return { refused: (t) => t("issue.quiet_hours_invalid") };
  return { value: { ...texts, from: timeText(from), to: timeText(to) } };
}

/** What a row's control needs to be tied to: the ids of its texts. */
type Ties = Readonly<{ describedBy: string | undefined; invalid: boolean }>;

/**
 * Some fields of a settings page, each as a row: its label, its control with the unit, why it was
 * refused, and the question about it when someone else changed it too. For a family member (`locked`)
 * the values are text. A change goes to the page as `hm-edit-settings`; the page gives the new `form`
 * back (`SettingsDraft`). A typed text that the core would refuse stays in its field (`TypedTexts`).
 *
 * A field that needs more than a row (`leftToPage`: the season dates, the services for a push) has
 * its label, reason and question here; the page puts its control in the slot named after its id.
 */
export class HmSettingRows extends LitElement {
  static override properties = {
    fields: { attribute: false },
    form: { attribute: false },
    locked: { attribute: false },
    busy: { attribute: false },
    refused: { attribute: false },
    conflict: { attribute: false },
    names: { attribute: false },
    presets: { attribute: false },
    entities: { attribute: false },
    language: { attribute: false },
    resets: { attribute: false },
    picking: { state: true },
  };

  static override styles = [
    base,
    formStyles,
    typedStyles,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
        gap: var(--hm-space-4);
        align-items: start;
      }
      .row {
        min-width: 0;
      }
      .row.wide {
        grid-column: 1 / -1;
      }
      .label {
        display: block;
        margin-bottom: var(--hm-space-1);
        color: var(--hm-text-secondary);
      }
      .value {
        overflow-wrap: anywhere;
      }
      .value svg {
        width: 14px;
        height: 14px;
        margin-right: var(--hm-space-1);
        vertical-align: -2px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
      .control,
      .pair {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
      }
      .pair {
        align-items: end;
      }
      .control.whole {
        display: block;
      }
      .half .label {
        font-size: var(--hm-font-size-small);
      }
      .typed {
        display: inline-flex;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .typed input {
        width: 80px;
      }
      input.text {
        width: 100%;
      }
      .check {
        display: inline-flex;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .check input {
        flex: none;
        width: 18px;
        height: 18px;
        margin: 0;
      }
      ul {
        flex-basis: 100%;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li,
      .chosen {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
        border-bottom: 1px solid var(--hm-border);
        padding: var(--hm-space-1) 0;
      }
      .chosen {
        flex-basis: 100%;
      }
      .entity {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .remove {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .remove svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
    `,
  ];

  /** Of the page's table, in the order in which they are shown. */
  declare fields: readonly SettingField[];
  /** The page's whole form; undefined until the config is read. */
  declare form: SettingsForm | undefined;
  /** Only an admin may change them: the values are text. */
  declare locked: boolean;
  /** A save is in flight: the controls stay as they are, and take nothing. */
  declare busy: boolean;
  /** Why the last save was refused, by field. */
  declare refused: ReadonlyMap<string, readonly string[]>;
  /** The page's open questions. */
  declare conflict: readonly FieldConflict<SettingsForm, string, string>[];
  /** Home Assistant's names of the entities that are saved, by ref. */
  declare names: Readonly<Record<string, string>>;
  declare presets: Presets | undefined;
  /** The store's entity lists, by `entityListKey`. */
  declare entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  declare language: Language;
  /** Goes up when typed texts are to be dropped. */
  declare resets: number;
  /** The field that an entity is being picked for. */
  declare picking: string | undefined;

  /** The names of the entities picked here, by ref: `names` has them only once they are saved. */
  private readonly picked = new Map<string, string>();
  /** The number that each limit had before it was turned off. */
  private readonly numbers = new Map<string, string>();
  /** The place in a list that the removed entity had, for the focus. */
  private removed: Readonly<{ id: string; at: number }> | undefined = undefined;

  private readonly typed = new TypedTexts<SettingsForm, TypedId>(this, {
    fields: () =>
      this.fields.flatMap((field) =>
        partsOf(field, this.form?.[field.id]).map((part): TypedId => `${field.id}#${part}`),
      ),
    value: () => this.form ?? {},
    taken: (form, name, text, typed) => this.taken(form, name, text, typed),
    changed: (form) => {
      const changed = Object.entries(form).filter(
        ([id, value]) => !sameValue(value, this.form?.[id]),
      );
      if (changed.length > 0)
        emit(this, "hm-edit-settings", { values: Object.fromEntries(changed) });
    },
  });

  constructor() {
    super();
    this.fields = [];
    this.form = undefined;
    this.locked = true;
    this.busy = false;
    this.refused = new Map();
    this.conflict = [];
    this.names = {};
    this.presets = undefined;
    this.entities = new Map();
    this.language = "en";
    this.resets = 0;
    this.picking = undefined;
    // The rows opened the picker, so its events are theirs alone.
    this.addEventListener("hm-pick-entity", (event) => {
      event.stopPropagation();
      this.pick(event.detail.entityId, event.detail.name);
    });
    this.addEventListener("hm-close-picker", (event) => {
      event.stopPropagation();
      this.picking = undefined;
    });
  }

  /** Takes what is typed, as leaving its field does; the page calls it before a save. */
  takeText(): void {
    this.typed.take();
  }

  protected override updated(changed: PropertyValues<this>): void {
    // Its options may have changed along with the value, so it is set once they are there.
    for (const select of this.renderRoot.querySelectorAll("select")) {
      select.value = select.dataset.value ?? "";
    }
    if (changed.has("form")) this.focusAfterRemoval();
    const before = changed.get("conflict");
    if (before !== undefined) this.focusQuestion(before);
  }

  // ---- changes ----------------------------------------------------------------------------------

  private edit(id: string, value: SettingValue): void {
    emit(this, "hm-edit-settings", { values: { [id]: value } });
  }

  private taken(
    form: SettingsForm,
    name: TypedId,
    text: string,
    typed: (name: TypedId) => string | undefined,
  ): Taken<SettingsForm> {
    const at = name.lastIndexOf("#");
    const [id, part] = [name.slice(0, at), name.slice(at + 1) as Part];
    const field = this.fields.find((one) => one.id === id);
    const value = form[id];
    if (field === undefined || value === undefined) return { value: form };
    const put = (result: Taken<SettingValue>): Taken<SettingsForm> =>
      "value" in result ? { value: { ...form, [id]: result.value } } : result;
    if (part === "value") return put(takeSingle(field, text, form));
    const texts = { ...textsOf(value), [part]: text };
    // The two may be valid only together, so what the other field holds goes first.
    const other = typed(`${id}#${OTHER[part]}`);
    if (other !== undefined) {
      const both = takePair(field, { ...texts, [OTHER[part]]: other }, form);
      if ("value" in both) return put(both);
    }
    return put(takePair(field, texts, form));
  }

  private pick(entityId: string, name: string): void {
    const field = this.fields.find(({ id }) => id === this.picking);
    this.picking = undefined;
    if (field === undefined) return;
    const ref = `ha:${entityId}`;
    this.picked.set(ref, name);
    const value = this.form?.[field.id];
    this.edit(field.id, field.kind === "refs" ? [...refsOf(value), ref] : ref);
  }

  private removeRef(field: SettingField, ref: string): void {
    const value = this.form?.[field.id];
    const refs = refsOf(value);
    this.removed = { id: field.id, at: refs.indexOf(ref) };
    this.edit(field.id, field.kind === "refs" ? refs.filter((one) => one !== ref) : "");
  }

  private answer(id: string, answer: "theirs" | "mine"): void {
    if (answer === "theirs") {
      this.typed.clear(
        (["value", "below", "above", "from", "to"] as const).map(
          (part): TypedId => `${id}#${part}`,
        ),
      );
    }
    emit(this, "hm-answer-setting", { id, answer });
  }

  // ---- the focus --------------------------------------------------------------------------------

  private rowOf(id: string): HTMLElement | undefined {
    return [...this.renderRoot.querySelectorAll<HTMLElement>(".row")].find(
      (row) => row.dataset.field === id,
    );
  }

  /** To the entity that took the removed one's place, or to the button that adds one. */
  private focusAfterRemoval(): void {
    if (this.removed === undefined) return;
    const { id, at } = this.removed;
    this.removed = undefined;
    const row = this.rowOf(id);
    const left = [...(row?.querySelectorAll<HTMLElement>(".remove") ?? [])];
    (left[at] ?? left.at(-1) ?? row?.querySelector<HTMLElement>(".add, .choose"))?.focus();
  }

  /** To the first question, also when it has just come up; after the last one to its control. */
  private focusQuestion(before: HmSettingRows["conflict"]): void {
    const own = (list: HmSettingRows["conflict"]) =>
      list.filter(({ field }) => this.fields.some(({ id }) => id === field));
    const [was, now] = [own(before), own(this.conflict)];
    if (was.length === now.length) return;
    const answered = was.find(({ field }) => !now.some((one) => one.field === field));
    const row = answered === undefined ? undefined : this.rowOf(answered.field);
    takeLostFocus(
      this.renderRoot.querySelector<HTMLElement>(".conflict button") ??
        row?.querySelector<HTMLElement>(
          ".control input, .control select, .control button, .control[tabindex]",
        ) ??
        null,
    );
  }

  // ---- the controls -----------------------------------------------------------------------------

  private readonly nameOf = (ref: string): string =>
    this.names[ref] ?? this.picked.get(ref) ?? ref.replace(/^ha:/, "");

  private text(field: SettingField, value: SettingValue): string {
    const { nameOf, presets, language } = this;
    return settingText(field, value, { nameOf, presets, language });
  }

  /** A typed number with its unit. */
  private number(
    field: SettingField,
    part: Part,
    value: string,
    ties: Ties,
    about: Partial<TypedField>,
    t: Translate,
  ): TemplateResult {
    const unitId = `${field.id}-${part}-unit`;
    // The number pad of some phones has no minus.
    const negative = field.limits.some(({ min }) => min < 0);
    return html`<span class="typed">
      ${this.typed.control(`${field.id}#${part}`, {
        shown: shownNumber(value, t),
        inputMode: negative ? "text" : "decimal",
        name: "number",
        invalid: ties.invalid,
        ...about,
        describedBy: [unitId, ties.describedBy].filter((id) => id !== undefined).join(" "),
      })}
      <span class="unit" id=${unitId}>${t(unitOf(field))}</span>
    </span>`;
  }

  /** The two typed texts of a field, each under its own label. */
  private pair(
    field: SettingField,
    halves: readonly (readonly [part: Part, label: TextKey])[],
    control: (part: Part, about: Partial<TypedField>) => TemplateResult,
    t: Translate,
  ): TemplateResult {
    return html`<div class="pair">
      ${halves.map(([part, label]) => {
        const id = `${field.id}-${part}`;
        return html`<div class="half">
          <label class="label" for=${id}>${t(label)}</label>
          ${control(part, { id, name: part, together: field.id })}
        </div>`;
      })}
    </div>`;
  }

  private checkbox(
    name: string,
    label: string,
    checked: boolean,
    ties: Ties,
    change: (checked: boolean) => void,
  ): TemplateResult {
    return html`<label class="check tap">
      <input
        type="checkbox"
        class=${name}
        .checked=${live(checked)}
        aria-invalid=${ties.invalid ? "true" : "false"}
        aria-describedby=${ties.describedBy ?? nothing}
        @change=${({ target }: Event) => {
          if (target instanceof HTMLInputElement) change(target.checked);
        }}
      />
      <span>${label}</span>
    </label>`;
  }

  private select(
    { id }: SettingField,
    options: readonly (readonly [value: string, text: string])[],
    current: string,
    ties: Ties,
    change: (value: string) => void,
  ): TemplateResult {
    return html`<select
      data-value=${current}
      aria-labelledby="${id}-label"
      aria-invalid=${ties.invalid ? "true" : "false"}
      aria-describedby=${ties.describedBy ?? nothing}
      @change=${({ target }: Event) => {
        if (target instanceof HTMLSelectElement) change(target.value);
      }}
    >
      ${options.map(([value, text]) => html`<option value=${value}>${text}</option>`)}
    </select>`;
  }

  private choice(field: SettingField, value: string, ties: Ties, t: Translate): TemplateResult {
    const choice = choiceOf(field);
    if (choice.kind === "entity") return this.entity(field, value, choice.none, ties, t);
    const offered =
      choice.kind === "options"
        ? choice.options.map(([word, text]) => [word, t(text)] as const)
        : [
            ["", t(choice.none)] as const,
            ...Intl.supportedValuesOf("timeZone").map((zone) => [zone, zone] as const),
          ];
    // One that this panel does not know stays as it is until another is chosen.
    const options = offered.some(([word]) => word === value)
      ? offered
      : [...offered, [value, value] as const];
    return this.select(field, options, value, ties, (chosen) => {
      this.edit(field.id, chosen);
    });
  }

  private target(field: SettingField, value: string, ties: Ties, t: Translate): TemplateResult {
    const preset = presetOf(value);
    const { language } = this;
    const presets = this.presets ?? housePresets({});
    const options = [
      ...offeredPresets(preset).map(
        (name) => [name, presetText(name, { presets, language })] as const,
      ),
      ["", t("panel.rows.temperature")] as const,
    ];
    const chosen = (to: string): void => {
      // A temperature starts as the one that the preset has.
      this.edit(field.id, to === "" && preset !== undefined ? String(presets[preset]) : to);
    };
    return html`${this.select(field, options, preset ?? "", ties, chosen)}
    ${
      preset === undefined
        ? this.number(field, "value", value, ties, { labelledBy: `${field.id}-label` }, t)
        : nothing
    }`;
  }

  private limit(field: SettingField, value: string, ties: Ties, t: Translate): TemplateResult {
    const { none, start } = noLimitOf(field);
    const off = value === NO_LIMIT;
    return html`${
      off
        ? nothing
        : this.number(field, "value", value, ties, { labelledBy: `${field.id}-label` }, t)
    }
    ${this.checkbox("none", t(none), off, ties, (checked) => {
      if (checked) this.numbers.set(field.id, value);
      this.edit(field.id, checked ? NO_LIMIT : (this.numbers.get(field.id) ?? String(start)));
    })}`;
  }

  private quietHours(
    field: SettingField,
    value: Readonly<Record<string, string>>,
    ties: Ties,
    t: Translate,
  ): TemplateResult {
    const on = value.on === "on";
    const time = (part: Part, about: Partial<TypedField>): TemplateResult =>
      html`<span class="typed"
        >${this.typed.control(`${field.id}#${part}`, {
          shown: value[part] ?? "",
          invalid: ties.invalid,
          ...about,
          ...(ties.describedBy === undefined ? {} : { describedBy: ties.describedBy }),
        })}</span
      >`;
    return html`${this.checkbox("on", t("panel.rows.quiet_hours"), on, ties, (checked) => {
      this.edit(field.id, { ...value, on: checked ? "on" : "off" });
    })}
    ${
      on
        ? this.pair(
            field,
            [
              ["from", "panel.rows.quiet_hours.from"],
              ["to", "panel.rows.quiet_hours.to"],
            ],
            time,
            t,
          )
        : nothing
    }`;
  }

  private entityName(ref: string): TemplateResult {
    const [name, id] = [this.nameOf(ref), ref.replace(/^ha:/, "")];
    return html`<span class="entity"
      ><span class="name">${name}</span>
      ${name === id ? nothing : html`<br /><span class="id muted">${id}</span>`}</span
    >`;
  }

  private removeButton(field: SettingField, ref: string, ties: Ties, t: Translate) {
    return html`<button
      type="button"
      class="remove"
      aria-label=${t("panel.sensors.remove", { name: this.nameOf(ref) })}
      aria-describedby=${ties.describedBy ?? nothing}
      @click=${() => {
        this.removeRef(field, ref);
      }}
    >
      ${DELETE_ICON}
    </button>`;
  }

  private pickButton(field: SettingField, name: string, label: TextKey, ties: Ties, t: Translate) {
    return html`<button
      type="button"
      class=${name}
      aria-describedby=${ties.describedBy ?? nothing}
      @click=${() => {
        this.picking = field.id;
      }}
    >
      ${t(label)}
    </button>`;
  }

  /** One entity or none. */
  private entity(field: SettingField, ref: string, none: TextKey, ties: Ties, t: Translate) {
    return html`<div class="chosen">
        ${
          ref === ""
            ? html`<span class="entity muted">${t(none)}</span>`
            : html`${this.entityName(ref)} ${this.removeButton(field, ref, ties, t)}`
        }
      </div>
      ${this.pickButton(field, "choose", "panel.rows.choose", ties, t)}`;
  }

  private refs(field: SettingField, refs: readonly string[], ties: Ties, t: Translate) {
    const list = listOf(field);
    if (list === undefined) return nothing;
    return html`${
      refs.length === 0
        ? html`<span class="muted">${t("panel.value.none")}</span>`
        : html`<ul>
            ${refs.map(
              (ref) =>
                html`<li>${this.entityName(ref)} ${this.removeButton(field, ref, ties, t)}</li>`,
            )}
          </ul>`
    }
    ${this.pickButton(field, "add", list.add, ties, t)}`;
  }

  private control(
    field: SettingField,
    value: SettingValue,
    ties: Ties,
    t: Translate,
  ): TemplateResult | typeof nothing {
    const { id, kind } = field;
    switch (kind) {
      case "number":
        return this.number(field, "value", textOf(value), ties, { id: `${id}-control` }, t);
      case "text":
        return this.typed.control(`${id}#value`, {
          shown: textOf(value),
          id: `${id}-control`,
          name: "text",
          // Longer than the core takes, so that a pasted text is refused rather than cut.
          maxLength: 200,
          invalid: ties.invalid,
          ...(ties.describedBy === undefined ? {} : { describedBy: ties.describedBy }),
        });
      case "choice":
        return this.choice(field, textOf(value), ties, t);
      case "toggle":
        return this.checkbox("toggle", t(field.label), value === true, ties, (checked) => {
          this.edit(id, checked);
        });
      case "target":
        return this.target(field, textOf(value), ties, t);
      case "limit":
        return this.limit(field, textOf(value), ties, t);
      case "refs":
        return this.refs(field, refsOf(value), ties, t);
      case "thresholds": {
        const texts = textsOf(value);
        return this.pair(
          field,
          [
            ["below", "panel.setting.outdoor.below"],
            ["above", "panel.setting.outdoor.above"],
          ],
          (part, about) => this.number(field, part, texts[part] ?? "", ties, about, t),
          t,
        );
      }
      case "quiet_hours":
        return this.quietHours(field, textsOf(value), ties, t);
      case "starts":
        return nothing;
    }
  }

  // ---- the rows ---------------------------------------------------------------------------------

  /** Why the field's typed text cannot be taken, else why its saved value was refused. */
  private reasons(field: SettingField, value: SettingValue): readonly string[] {
    const { id } = field;
    const typed = partsOf(field, value).flatMap(
      (part) => this.typed.refusal(`${id}#${part}`) ?? [],
    );
    return typed.length > 0 ? [...new Set(typed)] : (this.refused.get(id) ?? []);
  }

  private row(field: SettingField, t: Translate): TemplateResult | typeof nothing {
    const { id, kind } = field;
    const value = this.form?.[id];
    if (value === undefined) return nothing;
    const slotted = leftToPage(field);
    const label = t(field.label);
    const wide = kind === "refs" || kind === "starts" ? "wide" : "";
    if (this.locked && !slotted) {
      return html`<div class="row" data-field=${id}>
        <span class="label">${label}</span>
        <span class="value">${LOCK_ICON}${this.text(field, value)}</span>
      </div>`;
    }
    const reasons = this.reasons(field, value);
    const question = this.conflict.find((one) => one.field === id);
    const ids = [
      ...(reasons.length > 0 ? [`${id}-error`] : []),
      ...(question === undefined ? [] : [`${id}-question`]),
    ].join(" ");
    const ties: Ties = {
      describedBy: ids === "" ? undefined : ids,
      invalid: this.refused.has(id),
    };
    const single = kind === "number" || kind === "text";
    const grouped = !single && kind !== "toggle";
    return html`<div class="row ${wide}" data-field=${id}>
      ${
        kind === "toggle"
          ? nothing
          : single
            ? html`<label class="label" id="${id}-label" for="${id}-control">${label}</label>`
            : html`<span class="label" id="${id}-label">${label}</span>`
      }
      <div
        class="control ${slotted ? "whole" : ""}"
        role=${grouped ? "group" : nothing}
        aria-labelledby=${grouped ? `${id}-label` : nothing}
        aria-describedby=${slotted ? (ties.describedBy ?? nothing) : nothing}
        tabindex=${slotted ? "-1" : nothing}
        ?inert=${this.busy}
      >
        ${
          slotted
            ? html`<slot name=${id}>${this.text(field, value)}</slot>`
            : this.control(field, value, ties, t)
        }
      </div>
      ${
        reasons.length === 0
          ? nothing
          : html`<div class="field-error" id="${id}-error" role="alert">
              ${reasons.map((line) => html`<div>${line}</div>`)}
            </div>`
      }
      ${question === undefined ? nothing : this.question(field, label, question.theirs, t)}
    </div>`;
  }

  private question(field: SettingField, label: string, theirs: SettingsForm, t: Translate) {
    const { id } = field;
    const value = theirs[id];
    return conflictNote(
      {
        field: id,
        title: label,
        what: label,
        value: value === undefined ? "" : this.text(field, value),
        id: `${id}-question`,
      },
      {
        useTheirs: () => {
          this.answer(id, "theirs");
        },
        keepMine: () => {
          this.answer(id, "mine");
        },
      },
      t,
    );
  }

  private picker(t: Translate): TemplateResult {
    const field = this.fields.find(({ id }) => id === this.picking);
    const list = field?.kind === "refs" ? listOf(field) : undefined;
    const choice = field?.kind === "choice" ? choiceOf(field) : undefined;
    const source: EntitySource | undefined =
      list?.source ?? (choice?.kind === "entity" ? choice.source : undefined);
    const taken = [field?.id, list?.apart].flatMap((id) => {
      const value = id === undefined ? undefined : this.form?.[id];
      return typeof value === "string" ? [value] : refsOf(value);
    });
    const filter = source?.filter ?? {};
    return html`<hm-entity-picker
      .open=${source !== undefined}
      .heading=${field === undefined ? "" : t(list?.add ?? field.label)}
      .filter=${filter}
      .fits=${source?.fits}
      .list=${this.entities.get(entityListKey(filter))}
      .exclude=${new Set(taken.map((ref) => ref.replace(/^ha:/, "")))}
      .language=${this.language}
    ></hm-entity-picker>`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    return html`${this.fields.map((field) => this.row(field, t))}
    ${this.locked ? nothing : this.picker(t)}`;
  }
}

customElements.define("hm-setting-rows", HmSettingRows);

declare global {
  interface HTMLElementTagNameMap {
    "hm-setting-rows": HmSettingRows;
  }
}

import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { html, nothing } from "lit";
import type { LitElement, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import { ConfigDraft } from "./config-draft.ts";
import type { PlacedRefusal, RawDocument } from "./config-form.ts";
import { FormWatch, askToDiscard, saveBar, saveNotes, waitingNote } from "./form-parts.ts";
import "./hm-setting-rows.ts";
import { askWithFocus, takeLostFocus } from "./modal.ts";
import {
  followedPresets,
  housePresets,
  presetsIn,
  placeSettingsRefusal,
  settingsFields,
} from "./settings-form.ts";
import type { SettingField, SettingsFields, SettingsForm } from "./settings-form.ts";
import type { ActionKey, Loaded } from "./store.ts";

/** A settings page; these are its properties. */
export type SettingsHost = LitElement &
  Readonly<{
    state: StateView | undefined;
    me: MeView;
    /** The last refusal of the page's save, until one succeeds. */
    error: ApiError | undefined;
    /** The store's entity lists, by `entityListKey`. */
    entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
    language: Language;
  }>;

/** What a settings page edits: the fields of its table, as the one form with this id. */
export type SettingsPage = Readonly<{
  id: string;
  key: ActionKey;
  title: TextKey;
  table: readonly SettingField[];
  /**
   * An edit's `values` with what the page fills in beside them. `base` is the document that the form
   * is based on, `form` what it holds, and `saved` what it would hold without changes.
   */
  complete?(
    values: SettingsForm,
    about: Readonly<{ base: RawDocument; form: SettingsForm; saved: SettingsForm }>,
  ): SettingsForm;
  /** Gets the focus that goes with the form's own controls. */
  heading(): HTMLElement | null;
}>;

/** What rows show beside the form. */
export type RowsContext = Readonly<{
  /** Home Assistant's names of the entities that are saved, by ref. */
  names: Readonly<Record<string, string>>;
  /** What a family member sees, who has no form as that reads no config. */
  viewed?: SettingsForm;
  /** What the page says about a field, by its id. */
  notes?: Readonly<Record<string, string>>;
  /** The fields whose note is a warning. */
  warned?: readonly string[];
  /** What the page says about an entity of a list, by the field's id and the entity's ref. */
  about?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>;

/**
 * The controls that the page draws itself (`leftToPage`), by the id of their field. Each gets
 * `resets`, its property of that name: it goes up when the control is to drop what is typed in it.
 */
export type SlotControls = Readonly<Record<string, (resets: number) => TemplateResult>>;

/** What an element with typed fields told last. */
type Typing = Readonly<{ typing: boolean; reason: string | undefined }>;

/** Rows and the season strip, but not an element that tells of one that went. */
const holdsTexts = (element: EventTarget): element is EventTarget & { takeText(): void } =>
  "takeText" in element;

/** How many of the refused settings the bar names. */
const NAMED_REFUSALS = 2;

const NO_REASONS: ReadonlyMap<string, readonly string[]> = new Map();

/**
 * The form of a settings page: a `ConfigDraft` over the page's table, fed by the rows
 * (`hm-setting-rows`) anywhere in the page. Several elements of one page may hold typed texts (rows
 * in their groups, the season strip), so what each tells is kept by itself.
 */
export class SettingsDraft {
  readonly form: ConfigDraft<SettingsForm, string, string>;
  private readonly host: SettingsHost;
  private readonly title: TextKey;
  private readonly table: readonly SettingField[];
  private readonly complete: SettingsPage["complete"];
  private readonly fields: SettingsFields;
  private readonly texts = new Map<EventTarget, Typing>();
  /** Goes up when all typed texts are to be dropped. */
  private resets = 0;
  /** How often someone else's value was taken for each field, which drops what is typed for it. */
  private readonly taken = new Map<string, number>();
  /** The field whose question was answered last. */
  private answered: string | undefined = undefined;
  /** The number of questions in the last render. */
  private asked = 0;

  constructor(host: SettingsHost, { id, key, title, table, heading, complete }: SettingsPage) {
    this.host = host;
    this.title = title;
    this.table = table;
    this.complete = complete;
    const fields = settingsFields(table, followedPresets);
    this.fields = fields;
    this.form = new ConfigDraft<SettingsForm, string, string>(host, {
      ...fields,
      id: () => id,
      key: () => key,
      admin: () => host.me.role === "admin",
      state: () => host.state,
      error: () => host.error,
      invalid: () => this.invalid !== undefined,
      typing: () => [...this.texts.values()].some(({ typing }) => typing),
      // A document without the settings has the core's defaults.
      missing: () => false,
      same: (a, b) => fields.changed(a, b).length === 0,
    });
    // The questions are in the rows, where `handOn` finds them.
    new FormWatch(host, () => (this.form.conflict.length > 0 ? null : heading()), this.form);
    host.addController({
      hostUpdated: () => {
        const asked = this.form.conflict.length;
        if (asked !== this.asked) void this.handOn();
        this.asked = asked;
      },
    });
    host.addEventListener("hm-edit-settings", (event) => {
      this.edit(event.detail.values);
    });
    host.addEventListener("hm-answer-setting", (event) => {
      const { id: field, answer } = event.detail;
      this.answered = field;
      if (answer === "theirs") {
        // The control gets this with the new value, and drops its text before it takes that in.
        this.taken.set(field, (this.taken.get(field) ?? 0) + 1);
        this.form.useTheirs(field);
      } else this.form.keepMine(field);
    });
    host.addEventListener("hm-typing-text", (event) => {
      this.told(event, { typing: event.detail.typing });
    });
    host.addEventListener("hm-invalid-text", (event) => {
      this.told(event, { reason: event.detail.reason });
    });
  }

  /** Why a typed text cannot be taken; undefined: none is refused. */
  get invalid(): string | undefined {
    return [...this.texts.values()].find(({ reason }) => reason !== undefined)?.reason;
  }

  get locked(): boolean {
    return this.host.me.role !== "admin";
  }

  /**
   * The last refusal, placed beside its fields. One from an earlier visit is not shown: the values it
   * is about went with that visit's form.
   */
  get placed(): PlacedRefusal<string> | undefined {
    const { error, language } = this.host;
    return error === undefined || this.form.refusedConfig === undefined
      ? undefined
      : placeSettingsRefusal(this.table, error, translator(language));
  }

  /** The fields whose value in the form is not the saved one. */
  get changed(): ReadonlySet<string> {
    const { baseline, draft } = this.form;
    const known = baseline !== undefined && draft !== undefined;
    return new Set(known ? this.fields.changed(baseline, draft) : []);
  }

  /** The fields with a refusal of the server or an open question. */
  get disputed(): ReadonlySet<string> {
    return new Set([
      ...(this.placed?.fields.keys() ?? []),
      ...this.form.conflict.map(({ field }) => field),
    ]);
  }

  /** Whether a text was refused in one of the elements in `part`. */
  refusesIn(part: Element | null): boolean {
    return [...this.texts].some(
      ([element, { reason }]) =>
        reason !== undefined && element instanceof Node && part?.contains(element) === true,
    );
  }

  edit(values: SettingsForm): void {
    const { form, baseline: saved, base } = this.form;
    if (form === undefined) return;
    const known = base !== undefined && saved !== undefined;
    const all = known ? this.complete?.(values, { base: base.config, form, saved }) : undefined;
    this.form.edit({ ...form, ...(all ?? values) });
  }

  /** Takes what is typed first, as leaving its field does; a text that is refused stops the save. */
  save(): void {
    for (const [element, { typing }] of [...this.texts]) {
      if (typing && holdsTexts(element)) element.takeText();
    }
    this.form.save();
  }

  discard(): void {
    this.resets += 1;
    this.texts.clear();
    this.form.discard();
  }

  /**
   * Save and Discard, in view while there are changes. Pages use this one, not `saveBar`: a save
   * takes what is typed, and Discard drops it.
   */
  bar(): TemplateResult | typeof nothing {
    const { form, host, title, invalid } = this;
    if (this.locked || !form.unsaved) return nothing;
    const t = translator(host.language);
    return saveBar(
      {
        busy: form.busy,
        canSave: form.canSave,
        save: () => {
          this.save();
        },
      },
      {
        title: t(title),
        note: invalid ?? waitingNote(form, this.refusedNote(t), t),
        save: t("panel.setup.save"),
      },
      () => {
        askToDiscard(
          host,
          form,
          () => {
            this.discard();
          },
          t,
        );
      },
      t,
    );
  }

  /** Why the settings could not be read, and what became of the last save. */
  notes(): TemplateResult | typeof nothing {
    if (this.locked) return nothing;
    const { form } = this;
    const t = translator(this.host.language);
    return html`${
      form.loadError === undefined
        ? nothing
        : html`<p class="load-error note bad" role="alert">${errorText(form.loadError, t)}</p>`
    }
    ${saveNotes(form, this.placed, t)}`;
  }

  /** The rows of some of the page's fields, with the page's own controls among them. */
  rows(
    fields: readonly SettingField[],
    { names, viewed, notes = {}, warned = [], about = {} }: RowsContext,
    slots: SlotControls = {},
  ): TemplateResult {
    const { host, form, locked } = this;
    const base = form.base?.config;
    const shown = locked ? viewed : form.form;
    const saved = base === undefined ? host.state?.presets : housePresets(base);
    return html`<hm-setting-rows
      .fields=${fields}
      .form=${shown}
      .locked=${locked}
      .notes=${notes}
      .warned=${warned}
      .about=${about}
      .busy=${form.busy}
      .refused=${this.placed?.fields ?? NO_REASONS}
      .conflict=${form.conflict}
      .names=${names}
      .presets=${saved === undefined ? undefined : presetsIn(this.table, shown, saved)}
      .entities=${host.entities}
      .language=${host.language}
      .resets=${this.resets}
      >${Object.entries(slots).map(
        ([id, control]) =>
          html`<div slot=${id}>${control(this.resets + (this.taken.get(id) ?? 0))}</div>`,
      )}</hm-setting-rows
    >`;
  }

  /**
   * That the last save was refused, and where the reasons are: the first settings that have one by
   * name, as the bar has to stay low, and the bottom of the page.
   */
  private refusedNote(t: Translate): string | undefined {
    const { placed } = this;
    if (placed === undefined) return undefined;
    const names = this.table.filter(({ id }) => placed.fields.has(id)).map(({ label }) => t(label));
    if (names.length === 0) return t("panel.settings.refused");
    const others = names.length > NAMED_REFUSALS ? "_others" : "";
    const below = placed.general.length > 0 ? "_below" : "";
    return t(`panel.settings.refused_in${others}${below}`, {
      settings: names.slice(0, NAMED_REFUSALS).join(", "),
    });
  }

  /**
   * Hands the focus on once the rows have drawn the questions: to the next open one after the one
   * that was answered, in whichever group it is, then to those before it; after the last one to the
   * control it was about.
   */
  private async handOn(): Promise<void> {
    const groups = [...this.host.renderRoot.querySelectorAll("hm-setting-rows")];
    await Promise.all(groups.map((rows) => rows.updateComplete));
    const { answered } = this;
    this.answered = undefined;
    const shown = groups.flatMap((rows) => rows.fields.map(({ id }) => ({ id, rows })));
    const at = shown.findIndex(({ id }) => id === answered);
    const next = [...shown.slice(at + 1), ...shown.slice(0, at + 1)].find(({ id }) =>
      this.form.conflict.some(({ field }) => field === id),
    );
    if (next !== undefined) {
      const question = next.rows.questionOf(next.id);
      if (question !== null) askWithFocus(question);
    } else if (answered !== undefined) {
      takeLostFocus(shown[at]?.rows.controlOf(answered) ?? null);
    }
  }

  private told(event: Event, news: Partial<Typing>): void {
    // One that left the page may tell of it from the element it was in.
    for (const known of this.texts.keys()) {
      if (known instanceof Node && !known.isConnected) this.texts.delete(known);
    }
    const [source] = event.composedPath();
    if (source !== undefined) {
      const before = this.texts.get(source) ?? { typing: false, reason: undefined };
      this.texts.set(source, { ...before, ...news });
    }
    this.host.requestUpdate();
  }
}

import type { ApiError, EntityView, MeView, StateView } from "@heatmaster/core";
import { html, nothing } from "lit";
import type { LitElement, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { ConfigDraft } from "./config-draft.ts";
import type { PlacedRefusal } from "./config-form.ts";
import { FormWatch } from "./form-parts.ts";
import "./hm-setting-rows.ts";
import {
  followedPresets,
  housePresets,
  placeSettingsRefusal,
  settingsFields,
} from "./settings-form.ts";
import type { SettingField, SettingsForm } from "./settings-form.ts";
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
  table: readonly SettingField[];
  /** Gets the focus that goes with the form's own controls. */
  heading(): HTMLElement | null;
}>;

/** What rows show beside the form. */
export type RowsContext = Readonly<{
  /** Home Assistant's names of the entities that are saved, by ref. */
  names: Readonly<Record<string, string>>;
  /** What a family member sees, who has no form as that reads no config. */
  viewed?: SettingsForm;
}>;

/** What an element with typed fields told last. */
type Typing = Readonly<{ typing: boolean; reason: string | undefined }>;

/** Rows and the season strip, but not an element that tells of one that went. */
const holdsTexts = (element: EventTarget): element is EventTarget & { takeText(): void } =>
  "takeText" in element;

const NO_REASONS: ReadonlyMap<string, readonly string[]> = new Map();

/**
 * The form of a settings page: a `ConfigDraft` over the page's table, fed by the rows
 * (`hm-setting-rows`) anywhere in the page. Several elements of one page may hold typed texts (rows
 * in their groups, the season strip), so what each tells is kept by itself.
 */
export class SettingsDraft {
  readonly form: ConfigDraft<SettingsForm, string, string>;
  private readonly host: SettingsHost;
  private readonly table: readonly SettingField[];
  private readonly texts = new Map<EventTarget, Typing>();
  /** Goes up when typed texts are to be dropped. */
  private resets = 0;

  constructor(host: SettingsHost, { id, key, table, heading }: SettingsPage) {
    this.host = host;
    this.table = table;
    const fields = settingsFields(table, followedPresets);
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
    // A question is in its row, which then takes the focus itself.
    new FormWatch(host, () => (this.form.conflict.length > 0 ? null : heading()), this.form);
    host.addEventListener("hm-edit-settings", (event) => {
      this.edit(event.detail.values);
    });
    host.addEventListener("hm-answer-setting", (event) => {
      const { id: field, answer } = event.detail;
      if (answer === "theirs") this.form.useTheirs(field);
      else this.form.keepMine(field);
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

  edit(values: SettingsForm): void {
    const { form } = this.form;
    if (form !== undefined) this.form.edit({ ...form, ...values });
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

  /** The rows of some of the page's fields; `content`: what the page puts in their slots. */
  rows(
    fields: readonly SettingField[],
    { names, viewed }: RowsContext,
    content: TemplateResult | typeof nothing = nothing,
  ): TemplateResult {
    const { host, form, locked } = this;
    const base = form.base?.config;
    return html`<hm-setting-rows
      .fields=${fields}
      .form=${locked ? viewed : form.form}
      .locked=${locked}
      .busy=${form.busy}
      .refused=${this.placed?.fields ?? NO_REASONS}
      .conflict=${form.conflict}
      .names=${names}
      .presets=${base === undefined ? host.state?.presets : housePresets(base)}
      .entities=${host.entities}
      .language=${host.language}
      .resets=${this.resets}
      >${content}</hm-setting-rows
    >`;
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

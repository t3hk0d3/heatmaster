import type { ApiError, ConfigState, ConfigView, PlanView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { Result } from "../api.ts";
import {
  applied,
  canApply,
  edited,
  loadFailed,
  loaded,
  overwriteToggled,
  previewed,
  refused,
  request,
  serverRevision,
} from "../editor.ts";
import type { EditorState } from "../editor.ts";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { actionErrorText, errorText, renderError, renderPlan } from "../render.ts";
import { Modal, modalStyles } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { base } from "./theme.ts";

const NO_CONFIG: ConfigView = { revision: 0, config: {}, yaml: "" };

/**
 * The config as YAML, in a dialog: today's editor (`editor.ts`) with Preview, Apply and
 * overwrite-unreadable. The typed text is a draft: it is reset only when the dialog opens, and
 * Close, Escape and Reload ask before they drop it. While
 * it is open a new `revision` reloads an untouched text and only flags a typed one.
 */
export class HmYamlEditor extends LitElement {
  static override properties = {
    open: { attribute: false },
    revision: { attribute: false },
    configState: { attribute: false },
    applyError: { attribute: false },
    language: { attribute: false },
    editor: { state: true },
    busy: { state: true },
  };

  static override styles = [
    base,
    modalStyles,
    css`
      dialog {
        width: 720px;
      }
      .controls {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
        flex-wrap: wrap;
      }
      textarea {
        font:
          12px/1.5 ui-monospace,
          monospace;
        width: 100%;
        box-sizing: border-box;
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius);
        background: var(--hm-surface-1);
        color: var(--hm-text-primary);
        padding: var(--hm-space-2);
      }
      .notice {
        margin: 0;
        color: var(--hm-text-secondary);
      }
      .error {
        color: var(--hm-text-danger);
      }
    `,
  ];

  declare open: boolean;
  declare revision: number | undefined;
  declare configState: ConfigState | undefined;
  /** The last refusal of Apply (`config_apply` in the store), until an apply succeeds. */
  declare applyError: ApiError | undefined;
  declare language: Language;
  declare editor: EditorState;
  declare busy: boolean;
  /** Whether the config has been read since the dialog opened: only then do revisions count. */
  private configRead = false;
  /** Counts the openings; an answer to a request of an earlier opening is dropped. */
  private opening = 0;

  constructor() {
    super();
    this.open = false;
    this.revision = undefined;
    this.configState = undefined;
    this.applyError = undefined;
    this.language = "en";
    this.editor = loaded(NO_CONFIG);
    this.busy = false;
    new Modal(this, {
      busy: () => this.busy,
      changed: () => this.editor.dirty,
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const before = changed.get("applyError");
    if (this.applyError === undefined && before !== undefined && before === this.editor.error) {
      this.editor = { ...this.editor, error: undefined };
    }
    if (changed.has("open") && this.open) {
      this.opening += 1;
      this.editor = loaded(NO_CONFIG);
      this.configRead = false;
      this.busy = false;
      // A refusal from an earlier opening is not this text's.
      emit(this, "hm-dismiss-error", { key: "config_apply" });
      this.load(true);
    } else if (
      changed.has("revision") &&
      this.open &&
      this.configRead &&
      this.revision !== undefined
    ) {
      const checked = serverRevision(this.editor, this.revision);
      this.editor = checked.state;
      if (checked.reload) this.load(true);
    }
  }

  /** Reads the config. With `keepDraft`, a text typed meanwhile stays and is only flagged. */
  private load(keepDraft: boolean): void {
    const opening = this.opening;
    emit(this, "hm-load-config", {
      done: (result) => {
        if (opening !== this.opening) return;
        this.configRead = true;
        if (keepDraft && this.editor.dirty) {
          if (result.ok) this.editor = { ...this.editor, serverChanged: true };
          return;
        }
        this.editor = result.ok
          ? loaded(result.value)
          : loadFailed(this.revision ?? this.editor.baseRevision, result.error);
      },
    });
  }

  private send(apply: boolean): void {
    if (this.busy) return;
    const sent = request(this.editor);
    const opening = this.opening;
    this.busy = true;
    const done = (result: Result<PlanView>): void => {
      if (opening !== this.opening) return;
      this.busy = false;
      if (!result.ok) this.editor = refused(this.editor, result.error);
      else if (apply) this.editor = applied(this.editor, sent, result.value);
      else this.editor = previewed(this.editor, sent, result.value);
    };
    if (apply) emit(this, "hm-apply-config", { request: sent, done });
    else emit(this, "hm-preview-config", { request: sent, done });
  }

  private readonly onInput = (event: Event): void => {
    if (event.target instanceof HTMLTextAreaElement) {
      this.editor = edited(this.editor, event.target.value);
    }
  };

  private readonly onOverwrite = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) {
      this.editor = overwriteToggled(this.editor, event.target.checked);
    }
  };

  /** Does what would lose the typed text: at once when there is none, else only when agreed. */
  private leave(act: () => void): void {
    if (!this.editor.dirty) {
      act();
      return;
    }
    emit(this, "hm-confirm", {
      question: translator(this.language)("panel.editor.discard_question"),
      confirmed: act,
    });
  }

  /** The Close button and `Modal` ask for it, neither while a call is in flight. */
  private readonly close = (): void => {
    this.leave(() => {
      emit(this, "hm-close-editor", {});
    });
  };

  private readonly reload = (): void => {
    this.leave(() => {
      this.load(false);
    });
  };

  override render(): TemplateResult | typeof nothing {
    if (!this.open) return nothing;
    const t = translator(this.language);
    const editor = this.editor;
    // A load or preview refusal is the reducer's; Apply's is also the store's, shown once.
    const error: ApiError | undefined = editor.error ?? this.applyError;
    return html`
      <dialog aria-labelledby="title">
        <div class="dialog">
          <div class="head">
            <h2 id="title" tabindex="-1">${t("editor.title")}</h2>
            <span class="muted">
              ${t("panel.editor.revision", { revision: editor.baseRevision })}
            </span>
            <button type="button" class="close" ?disabled=${this.busy} @click=${this.close}>
              ${t("panel.editor.close")}
            </button>
          </div>
          <textarea
            rows="20"
            spellcheck="false"
            aria-label=${t("editor.title")}
            .value=${live(editor.text)}
            @input=${this.onInput}
          ></textarea>
          <div class="controls">
            <button
              type="button"
              class="preview"
              ?disabled=${this.busy}
              @click=${() => {
                this.send(false);
              }}
            >
              ${t("editor.preview")}
            </button>
            <button
              type="button"
              class="apply"
              ?disabled=${this.busy || !canApply(editor)}
              @click=${() => {
                this.send(true);
              }}
            >
              ${t("editor.apply")}
            </button>
            <button type="button" class="reload" ?disabled=${this.busy} @click=${this.reload}>
              ${t("editor.reload")}
            </button>
            ${
              this.configState === "unreadable"
                ? html`<label>
                    <input
                      type="checkbox"
                      class="overwrite"
                      .checked=${live(editor.overwrite)}
                      @change=${this.onOverwrite}
                    />
                    ${t("editor.overwrite")}
                  </label>`
                : nothing
            }
          </div>
          ${editor.dirty ? html`<p class="notice">${t("editor.dirty")}</p>` : nothing}
          ${
            editor.serverChanged
              ? html`<p class="notice">${t("editor.server_changed")}</p>`
              : nothing
          }
          ${
            editor.appliedRevision === undefined
              ? nothing
              : html`<p class="notice">
                  ${t("editor.applied", { revision: editor.appliedRevision })}
                </p>`
          }
          ${editor.plan === undefined ? nothing : renderPlan(editor.plan, t)}
          ${
            error === undefined
              ? nothing
              : renderError(error, t, error === this.applyError ? actionErrorText : errorText)
          }
        </div>
      </dialog>
    `;
  }
}

customElements.define("hm-yaml-editor", HmYamlEditor);

declare global {
  interface HTMLElementTagNameMap {
    "hm-yaml-editor": HmYamlEditor;
  }
}

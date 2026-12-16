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
import { renderError, renderPlan } from "../render.ts";
import { emit } from "./panel-events.ts";
import { base } from "./theme.ts";

const NO_CONFIG: ConfigView = { revision: 0, config: {}, yaml: "" };

/**
 * The config as YAML, in a dialog: today's editor (`editor.ts`) with Preview, Apply and
 * overwrite-unreadable. The typed text is a draft: it is reset only when the dialog opens. While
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
    css`
      .backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.35);
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding: var(--hm-space-5) var(--hm-space-4);
        overflow-y: auto;
        z-index: 10;
      }
      .dialog {
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
        box-shadow: var(--hm-shadow);
        padding: var(--hm-space-4);
        width: 720px;
        max-width: 100%;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
      }
      .head,
      .controls {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
        flex-wrap: wrap;
      }
      .head .close {
        margin-left: auto;
      }
      h2 {
        font-size: var(--hm-font-size-title);
        font-weight: 500;
        margin: 0;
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
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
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

  private readonly close = (): void => {
    emit(this, "hm-close-editor", {});
  };

  override render(): TemplateResult | typeof nothing {
    if (!this.open) return nothing;
    const t = translator(this.language);
    const editor = this.editor;
    // A load or preview refusal is the reducer's; Apply's is also the store's, shown once.
    const error: ApiError | undefined = editor.error ?? this.applyError;
    return html`
      <div class="backdrop">
        <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="title">
          <div class="head">
            <h2 id="title">${t("editor.title")}</h2>
            <span class="muted">
              ${t("panel.editor.revision", { revision: editor.baseRevision })}
            </span>
            <button type="button" class="close" @click=${this.close}>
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
            <button
              type="button"
              class="reload"
              ?disabled=${this.busy}
              @click=${() => {
                this.load(false);
              }}
            >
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
          ${error === undefined ? nothing : renderError(error, t)}
        </div>
      </div>
    `;
  }
}

customElements.define("hm-yaml-editor", HmYamlEditor);

declare global {
  interface HTMLElementTagNameMap {
    "hm-yaml-editor": HmYamlEditor;
  }
}

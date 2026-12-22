import { css, html, nothing } from "lit";
import type { LitElement, ReactiveController, TemplateResult } from "lit";
import type { Translate } from "../i18n.ts";
import type { ConfigDraft, SaveOutcome } from "./config-draft.ts";
import type { PlacedRefusal } from "./config-form.ts";
import { takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";

/*
 * What every form held by a `ConfigDraft` shows: the bar with Save and Discard, the question about
 * a field that someone else changed too, and how the last save ended.
 */

export const formStyles = css`
  .bar {
    position: fixed;
    z-index: 15;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--hm-space-2) var(--hm-space-3);
    padding: var(--hm-space-2) var(--hm-space-4);
    background: var(--hm-surface-2);
    border-top: 1px solid var(--hm-border-control);
    box-shadow: var(--hm-shadow);
  }
  .bar-space {
    height: var(--bar-height);
  }
  @media (max-width: 600px) {
    .bar .unsaved-text {
      flex-basis: 100%;
    }
    .bar button {
      flex: 1;
    }
  }
  .save {
    background: var(--hm-bg-accent);
    color: var(--hm-text-accent);
    border-color: var(--hm-text-accent);
  }
  .field-error,
  .form-error {
    margin: var(--hm-space-1) 0 0;
    color: var(--hm-text-danger);
    font-size: var(--hm-font-size-small);
  }
  .changed-elsewhere,
  .conflict {
    margin: var(--hm-space-2) 0 0;
    padding: var(--hm-space-2) var(--hm-space-3);
    border-radius: var(--hm-radius);
    background: var(--hm-bg-warning);
    color: var(--hm-text-warning);
  }
  .conflict .theirs {
    display: block;
    margin-bottom: var(--hm-space-1);
    overflow-wrap: anywhere;
  }
  .conflict .answers {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--hm-space-2);
  }
`;

/** Save and Discard, always in view while the form holds changes; the page ends above it. */
export function saveBar(
  form: Pick<ConfigDraft<unknown, unknown>, "busy" | "canSave" | "save">,
  texts: Readonly<{ title: string; note: string; save: string }>,
  discard: () => void,
  t: Translate,
): TemplateResult {
  return html`<div class="bar-space"></div>
    <div class="bar" role="group" aria-label=${texts.title}>
      <span class="unsaved-text" role="status"> ${texts.note} </span>
      <button type="button" class="discard" ?disabled=${form.busy} @click=${discard}>
        ${t("panel.setup.discard")}
      </button>
      <button
        type="button"
        class="save"
        ?disabled=${!form.canSave}
        @click=${() => {
          form.save();
        }}
      >
        ${texts.save}
      </button>
    </div>`;
}

/**
 * Someone else's value of a field both changed, with the two answers. `value` is it as text,
 * `picture` what shows it better than a text.
 */
export function conflictNote(
  about: Readonly<{ field: string; title: string; value: string }>,
  answers: Readonly<{ useTheirs: () => void; keepMine: () => void }>,
  t: Translate,
  picture: TemplateResult | typeof nothing = nothing,
): TemplateResult {
  return html`<div
    class="conflict"
    role="group"
    aria-label=${about.title}
    data-field=${about.field}
  >
    <span class="theirs">${t("panel.conflict.theirs", { value: about.value })}</span>
    ${picture}
    <span class="answers">
      <button type="button" class="use-theirs" @click=${answers.useTheirs}>
        ${t("panel.conflict.use_theirs")}
      </button>
      <button type="button" class="keep-mine" @click=${answers.keepMine}>
        ${t("panel.conflict.keep_mine")}
      </button>
    </span>
  </div>`;
}

/** That the config was changed elsewhere, and a refusal's texts that name no field. */
export function saveNotes(
  outcome: SaveOutcome | undefined,
  placed: PlacedRefusal<unknown> | undefined,
  t: Translate,
): TemplateResult {
  return html`${
    outcome?.kind === "changed_elsewhere"
      ? html`<p class="changed-elsewhere" role="status">${t("panel.setup.changed_elsewhere")}</p>`
      : nothing
  }
  ${
    placed === undefined || placed.general.length === 0
      ? nothing
      : html`<div class="form-error" role="alert">
          ${placed.general.map((line) => html`<div>${line}</div>`)}
        </div>`
  }`;
}

/**
 * Hands on the focus that the form's own controls take along: an answered question to the next one
 * or to Save, and the bar that goes to the form's heading. It also tells `hm-app` and the form's
 * own page how high the bar is, so that nothing lies under it: its note may take several lines.
 */
export class FormWatch implements ReactiveController {
  private readonly host: LitElement;
  private readonly heading: () => HTMLElement | null;
  private readonly questions: () => number;
  /** As in the last render. */
  private bar: HTMLElement | undefined = undefined;
  private height: number | undefined = undefined;
  private asked = 0;
  private readonly sizes: ResizeObserver;

  constructor(host: LitElement, heading: () => HTMLElement | null, questions: () => number) {
    this.host = host;
    this.heading = heading;
    this.questions = questions;
    this.sizes = new ResizeObserver(() => {
      this.measure();
    });
    host.addController(this);
  }

  hostDisconnected(): void {
    this.sizes.disconnect();
    this.bar = undefined;
    this.height = undefined;
  }

  hostUpdated(): void {
    const { renderRoot } = this.host;
    const bar = renderRoot.querySelector<HTMLElement>(".bar") ?? undefined;
    const asked = this.questions();
    if (asked !== this.asked) {
      takeLostFocus(
        renderRoot.querySelector<HTMLElement>(".conflict button, .bar .save") ?? this.heading(),
      );
    } else if (this.bar !== undefined && bar === undefined) takeLostFocus(this.heading());
    this.asked = asked;
    if (bar !== this.bar) {
      this.sizes.disconnect();
      if (bar !== undefined) this.sizes.observe(bar);
      this.bar = bar;
    }
    this.measure();
  }

  private measure(): void {
    const height = this.bar?.offsetHeight;
    if (height === this.height) return;
    this.height = height;
    this.host.style.setProperty("--bar-height", `${String(height ?? 0)}px`);
    emit(this.host, "hm-form-bar", { height });
  }
}

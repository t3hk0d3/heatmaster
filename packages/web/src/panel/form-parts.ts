import { css, html, nothing } from "lit";
import type { LitElement, ReactiveController, TemplateResult } from "lit";
import type { TextKey, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import type { ConfigDraft } from "./config-draft.ts";
import type { PlacedRefusal } from "./config-form.ts";
import type { Extent } from "./draft-outcome.ts";
import { askWithFocus, takeLostFocus } from "./modal.ts";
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
  .outcome,
  .conflict {
    margin: var(--hm-space-2) 0 0;
    padding: var(--hm-space-2) var(--hm-space-3);
    border-radius: var(--hm-radius);
    background: var(--hm-bg-warning);
    color: var(--hm-text-warning);
  }
  /* Scrolled to from below, it brings the control above it along: its last answer leads there. */
  .conflict {
    scroll-margin-top: 88px;
  }
  /* It takes the focus itself, which has to be seen. */
  .conflict:focus-visible {
    outline: 2px solid var(--hm-text-accent);
    outline-offset: 2px;
  }
  .conflict .mine,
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

/** Any form's draft, as far as its texts and controls need it. */
type FormDraft = Pick<
  ConfigDraft<unknown, unknown, unknown>,
  "busy" | "conflict" | "news" | "outcome"
>;

/**
 * Why changes wait for Save, as the notes on the page say it too; `refused`: what a form
 * whose last save was refused says of it, undefined while there is no refusal; `parts`: the names of what is
 * changed, empty where the form does not name them.
 */
export function waitingNote(
  form: FormDraft,
  refused: string | undefined,
  t: Translate,
  parts = "",
): string {
  const { conflict, news, outcome } = form;
  if (conflict.length > 0) return t("panel.conflict.choose");
  // A discarded save says nothing of the changes made since.
  if (outcome?.kind === "unanswered" && !outcome.discarded) return t("panel.setup.unanswered");
  if (refused !== undefined) return refused;
  if (outcome?.kind === "checked") {
    if (outcome.added || news.length > 0) return t("panel.setup.save_again");
    // It may still arrive, so it is not called unsaved.
    const { last } = outcome;
    if (last?.extent === "none" && !last.discarded) return t("panel.setup.not_yet");
  }
  return parts === "" ? t("panel.setup.unsaved") : t("panel.setup.unsaved_in", { parts });
}

/**
 * Discards the form's changes once the person agrees, as they cannot be brought back; at once when
 * there is nothing that a save would write or a field still holds.
 */
export function askToDiscard(
  host: HTMLElement,
  form: Pick<ConfigDraft<unknown, unknown, unknown>, "unsaved" | "waiting">,
  discard: () => void,
  t: Translate,
): void {
  if (!form.unsaved) {
    discard();
    return;
  }
  const question = form.waiting ? "panel.setup.discard_unanswered" : "panel.setup.discard_question";
  emit(host, "hm-confirm", { question: t(question), confirmed: discard });
}

/** What became of changes whose room or schedule went; `unanswered`: their save had no answer. */
export function droppedText(unanswered: boolean, t: Translate): string {
  return t(unanswered ? "panel.changes_unknown" : "panel.changes_dropped");
}

/** Save and Discard, always in view while the form holds changes; the page ends above it. */
export function saveBar(
  form: Pick<ConfigDraft<unknown, unknown, unknown>, "busy" | "canSave" | "save">,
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
 * That someone else changed `what` too and that the form shows this person's, with the other value
 * and the two answers. `value` is it as text, `picture` what shows it better than a text. The question
 * takes the focus, and its text has the id `<field>-question`, for a control that names it as its
 * description.
 */
export function conflictNote(
  about: Readonly<{ field: string; title: string; what: string; value: string }>,
  answers: Readonly<{ useTheirs: () => void; keepMine: () => void }>,
  t: Translate,
  picture: TemplateResult | typeof nothing = nothing,
): TemplateResult {
  const id = `${about.field}-question`;
  return html`<div
    class="conflict"
    role="group"
    tabindex="-1"
    aria-label=${about.title}
    aria-describedby=${id}
    data-field=${about.field}
  >
    <div id=${id}>
      <span class="mine">${t("panel.conflict.mine", { what: about.what })}</span>
      <span class="theirs">${t("panel.conflict.theirs", { value: about.value })}</span>
    </div>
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

const LAST_SAVE = {
  all: "panel.setup.earlier_saved",
  part: "panel.setup.partly_saved",
  none: "panel.setup.not_saved",
  unclear: "panel.setup.not_there",
} as const satisfies Readonly<Record<Extent, TextKey>>;

const DISCARDED_SAVE = {
  all: "panel.setup.discarded.saved",
  part: "panel.setup.discarded.partly_saved",
  none: "panel.setup.discarded.not_saved",
  unclear: "panel.setup.discarded.not_saved",
} as const satisfies Readonly<Record<Extent, TextKey>>;

/**
 * What became of the last save, where that is not simply saved or refused, and what the form
 * follows that has changed: also when it is saved, as the person has not seen it yet.
 */
function outcomeText(form: FormDraft, t: Translate): string | undefined {
  const { outcome, conflict } = form;
  const news = form.news.map((text) => text(t));
  if (outcome === undefined || outcome.kind === "saved") return news.join(" ") || undefined;
  if (outcome.kind === "unanswered") {
    const now = outcome.discarded ? "panel.setup.discarded.unanswered" : "panel.setup.maybe_saved";
    return `${errorText(outcome.error, t)} ${t(now)}`;
  }
  const { last, added } = outcome;
  const asks = conflict.length > 0;
  const texts: readonly (TextKey | false)[] = [
    last !== undefined && (last.discarded ? DISCARDED_SAVE : LAST_SAVE)[last.extent],
    asks && "panel.setup.changed_same",
    added && (asks ? "panel.setup.others_added" : "panel.setup.changes_added"),
  ];
  return (
    [...texts.filter((key) => key !== false).map((key) => t(key)), ...news].join(" ") || undefined
  );
}

/** What became of the last save, and a refusal's texts that name no field. */
export function saveNotes(
  form: FormDraft,
  placed: PlacedRefusal<unknown> | undefined,
  t: Translate,
): TemplateResult {
  const text = outcomeText(form, t);
  return html`${
    text === undefined
      ? nothing
      : html`<p class="outcome" data-outcome=${form.outcome?.kind ?? nothing} role="status">
          ${text}
        </p>`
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
 * or to Save, Save itself, which is disabled while it is answered, to a question or back to it, and
 * the bar that goes to the form's heading. It also tells `hm-app` and the form's own page how high
 * the bar is, so that nothing lies under it: its note may take several lines.
 */
export class FormWatch implements ReactiveController {
  private readonly host: LitElement;
  private readonly heading: () => HTMLElement | null;
  private readonly form: FormDraft;
  /** As in the last render. */
  private bar: HTMLElement | undefined = undefined;
  private height: number | undefined = undefined;
  private asked = 0;
  private busy = false;
  private readonly sizes: ResizeObserver;

  constructor(host: LitElement, heading: () => HTMLElement | null, form: FormDraft) {
    this.host = host;
    this.heading = heading;
    this.form = form;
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
    const { busy, conflict } = this.form;
    const asked = conflict.length;
    if (bar !== this.bar) {
      this.sizes.disconnect();
      if (bar !== undefined) this.sizes.observe(bar);
    }
    const hadBar = this.bar !== undefined;
    this.bar = bar;
    this.measure();
    if (asked !== this.asked || (this.busy && !busy)) {
      const question = renderRoot.querySelector<HTMLElement>(".conflict");
      const save = renderRoot.querySelector<HTMLElement>(".bar .save:not([disabled])");
      if (question === null) takeLostFocus(save ?? this.heading());
      else askWithFocus(question);
    } else if (hadBar && bar === undefined) takeLostFocus(this.heading());
    this.asked = asked;
    this.busy = busy;
  }

  private measure(): void {
    const height = this.bar?.offsetHeight;
    if (height === this.height) return;
    this.height = height;
    this.host.style.setProperty("--bar-height", `${String(height ?? 0)}px`);
    emit(this.host, "hm-form-bar", { height });
  }
}

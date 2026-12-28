import type { ApiError, RoomView, UnassignedValveView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { codeText, translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { actionErrorText } from "../render.ts";
import { Modal, modalStyles, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { base } from "./theme.ts";

/** The rows and fields Add room and Add valve share. */
export const dialogStyles = css`
  .row {
    display: flex;
    align-items: center;
    gap: var(--hm-space-2);
    flex-wrap: wrap;
  }
  .actions .add {
    margin-left: auto;
  }
  .section {
    color: var(--hm-text-secondary);
    font-size: var(--hm-font-size-small);
    margin-top: var(--hm-space-1);
  }
  .valve-row {
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) auto;
    gap: var(--hm-space-2);
    align-items: center;
    padding: var(--hm-space-2) 0;
    border-bottom: 1px solid var(--hm-border);
  }
  .valve-name {
    font-weight: 500;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--hm-space-1);
  }
  .error {
    margin: 0;
    color: var(--hm-text-danger);
  }
  .done {
    padding: var(--hm-space-2) var(--hm-space-3);
    border-radius: var(--hm-radius);
    background: var(--hm-bg-success);
    color: var(--hm-text-success);
  }
  /* Always there to be read out; while it is empty it takes no gap between its neighbours. */
  .done.empty {
    position: absolute;
    padding: 0;
  }
  .add {
    background: var(--hm-bg-accent);
    color: var(--hm-text-accent);
    border-color: var(--hm-text-accent);
  }
  p {
    margin: 0;
  }
`;

/**
 * The valves outside any room as a list of radio buttons: name, id, liveness and why it is
 * outside a room. `onPick` gets the chosen valve's id.
 */
export function valveChoices(
  valves: readonly UnassignedValveView[],
  picked: string | undefined,
  onPick: (valveId: string) => void,
  t: Translate,
): TemplateResult {
  if (valves.length === 0) return html`<p class="muted no-valves">${t("panel.add.no_valves")}</p>`;
  return html`${valves.map(
    (valve) =>
      html`<label class="valve-row">
        <input
          type="radio"
          class="valve"
          name="valve"
          value=${valve.valveId}
          .checked=${valve.valveId === picked}
          @change=${() => {
            onPick(valve.valveId);
          }}
        />
        <span>
          <span class="valve-name">${valve.name}</span><br />
          <span class="muted">
            ${valve.valveId}${
              valve.reason === undefined
                ? ""
                : ` · ${codeText(t, "unassigned.reason", valve.reason)}`
            }
          </span>
        </span>
        <span class="chip">${codeText(t, "liveness", valve.liveness)}</span>
      </label>`,
  )}`;
}

/** What the dialog's last call did, for one that stayed open; the page's own notice lies under it. */
export function doneNote(done: string | undefined): TemplateResult {
  return html`<p class="done ${done === undefined ? "empty" : ""}" role="status">${done}</p>`;
}

/** Whether the valve is still outside any room; one that a call moved all the same is not. */
export const isOutside = (valves: readonly UnassignedValveView[], valveId: string): boolean =>
  valves.some((valve) => valve.valveId === valveId);

/** A refusal in words; a missing Home Assistant link has its own text. */
export function dialogError(error: ApiError, t: Translate): string {
  return error.code === "ha_link_missing"
    ? t("panel.add_room.link_down")
    : actionErrorText(error, t);
}

/**
 * Add valve, for one room: picks a valve outside any room and puts it in the room's area. The
 * pick is a draft, reset when the dialog opens. A refusal is the store's `add_valve` error, shown
 * here; `hm-app` marks the call in flight (`busy`) and closes the dialog on success, unless it
 * `movedOn`.
 */
export class HmAddValve extends LitElement {
  static override properties = {
    open: { attribute: false },
    room: { attribute: false },
    unassigned: { attribute: false },
    error: { attribute: false },
    done: { attribute: false },
    busy: { attribute: false },
    language: { attribute: false },
    valveId: { state: true },
  };

  static override styles = [base, modalStyles, dialogStyles];

  declare open: boolean;
  declare room: RoomView | undefined;
  declare unassigned: readonly UnassignedValveView[];
  /** The last refusal of Add valve (`add_valve` in the store), until it succeeds. */
  declare error: ApiError | undefined;
  /** What a call did while something else was picked here; undefined: nothing to say of it. */
  declare done: string | undefined;
  declare busy: boolean;
  declare language: Language;
  declare valveId: string | undefined;
  /** The valve that the last call was made with; none since the opening until there is one. */
  private sent: string | undefined = undefined;

  constructor() {
    super();
    this.open = false;
    this.room = undefined;
    this.unassigned = [];
    this.error = undefined;
    this.done = undefined;
    this.busy = false;
    this.language = "en";
    this.valveId = undefined;
    new Modal(this, {
      busy: () => this.busy,
      changed: () => this.valveId !== undefined,
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("open") || !this.open) return;
    this.valveId = undefined;
    this.sent = undefined;
  }

  /**
   * The Add button is disabled while its call runs, and once the picked valve is no longer offered,
   * which takes its row along: the focus then goes to the heading.
   */
  protected override updated(changed: PropertyValues<this>): void {
    const usable = this.valveId === undefined || isOutside(this.unassigned, this.valveId);
    if (usable && !changed.has("busy")) return;
    takeLostFocus(this.renderRoot.querySelector("h2"));
  }

  /** Whether another valve was picked since the last call, which its answer must not drop. */
  get movedOn(): boolean {
    return this.valveId !== this.sent;
  }

  /** The picked valve, while it can be added. */
  private get addable(): string | undefined {
    const { valveId } = this;
    return valveId !== undefined && isOutside(this.unassigned, valveId) ? valveId : undefined;
  }

  /** The Close button and `Modal` ask for it, neither while a call is in flight. */
  private readonly close = (): void => {
    emit(this, "hm-close-dialog", {});
  };

  private add(room: RoomView): void {
    const valveId = this.addable;
    if (this.busy || valveId === undefined) return;
    this.sent = valveId;
    emit(this, "hm-add-valve", { roomId: room.roomId, valveId });
  }

  override render(): TemplateResult | typeof nothing {
    const room = this.room;
    if (!this.open || room === undefined) return nothing;
    const t = translator(this.language);
    const title = t("panel.add_valve.title", { name: room.name });
    return html`<dialog aria-label=${title}>
      <div class="dialog">
        <div class="row head">
          <h2 tabindex="-1">${title}</h2>
          <button type="button" class="close" ?disabled=${this.busy} @click=${this.close}>
            ${t("panel.add.close")}
          </button>
        </div>
        ${doneNote(this.done)}
        <div class="section">${t("panel.add.valve")}</div>
        ${valveChoices(
          this.unassigned,
          this.valveId,
          (valveId) => {
            this.valveId = valveId;
          },
          t,
        )}
        ${
          this.error === undefined
            ? nothing
            : html`<p class="error" role="alert">${dialogError(this.error, t)}</p>`
        }
        <div class="row actions">
          <span class="muted">${t("panel.add_valve.hint")}</span>
          <button
            type="button"
            class="add"
            ?disabled=${this.busy || this.addable === undefined}
            @click=${() => {
              this.add(room);
            }}
          >
            ${t("panel.add_valve.add")}
          </button>
        </div>
      </div>
    </dialog>`;
  }
}

customElements.define("hm-add-valve", HmAddValve);

declare global {
  interface HTMLElementTagNameMap {
    "hm-add-valve": HmAddValve;
  }
}

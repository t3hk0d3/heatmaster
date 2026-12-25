import type { ProblemView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { problemText } from "../render.ts";
import { Modal, modalStyles } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { problemRoom, worstFirst } from "./room-line.ts";
import { routeHash } from "./router.ts";
import { base } from "./theme.ts";

/**
 * The list of all problems of the house, the worst first, for everyone. One of a room, its valves
 * or its sensors is a link to that room. It mends nothing: that is the Health tab's.
 */
export class HmProblems extends LitElement {
  static override properties = {
    open: { attribute: false },
    state: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    modalStyles,
    css`
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li {
        padding-block: var(--hm-space-2);
        border-top: 1px solid var(--hm-border);
        overflow-wrap: anywhere;
      }
      li .tap {
        display: block;
      }
      strong {
        font-weight: 500;
      }
      .error strong,
      .critical strong {
        color: var(--hm-text-danger);
      }
      .warning strong {
        color: var(--hm-text-warning);
      }
      .none {
        margin: 0;
      }
    `,
  ];

  declare open: boolean;
  declare state: StateView | undefined;
  declare language: Language;

  constructor() {
    super();
    this.open = false;
    this.state = undefined;
    this.language = "en";
    new Modal(this, { busy: () => false, changed: () => false, close: this.close });
  }

  private readonly close = (): void => {
    emit(this, "hm-close-dialog", {});
  };

  private entry(problem: ProblemView, state: StateView, t: Translate): TemplateResult {
    const text = html`<strong>${t(`severity.${problem.severity}`)}:</strong>
      ${problemText(problem, state, t)}`;
    const room = problemRoom(problem, state);
    return html`<li class=${problem.severity}>
      ${
        room === undefined
          ? text
          : html`<a
              class="tap"
              href=${routeHash({ tab: "room", roomId: room.roomId })}
              @click=${this.close}
              >${text}</a
            >`
      }
    </li>`;
  }

  override render(): TemplateResult | typeof nothing {
    const { state } = this;
    if (!this.open || state === undefined) return nothing;
    const t = translator(this.language);
    const title = t("problems.title");
    return html`<dialog aria-label=${title}>
      <div class="dialog">
        <div class="row head">
          <h2 tabindex="-1">${title}</h2>
          <button type="button" class="close" @click=${this.close}>${t("panel.add.close")}</button>
        </div>
        ${
          state.problems.length === 0
            ? html`<p class="none">${t("problems.none")}</p>`
            : html`<ul>
                ${worstFirst(state.problems).map((problem) => this.entry(problem, state, t))}
              </ul>`
        }
      </div>
    </dialog>`;
  }
}

customElements.define("hm-problems", HmProblems);

declare global {
  interface HTMLElementTagNameMap {
    "hm-problems": HmProblems;
  }
}

import type { ApiError, MeView, ProblemView, Severity, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import "./hm-admin-menu.ts";
import { emit } from "./panel-events.ts";
import type { ActionKey } from "./store.ts";
import { base } from "./theme.ts";

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { warning: 0, error: 1, critical: 2 };

/** The worst severity among `problems`; undefined when there are none. */
function worst(problems: readonly ProblemView[]): Severity | undefined {
  let found: Severity | undefined;
  for (const problem of problems) {
    if (found === undefined || SEVERITY_RANK[problem.severity] > SEVERITY_RANK[found]) {
      found = problem.severity;
    }
  }
  return found;
}

function viewerText(me: MeView, t: Translate): string {
  const role = t(`panel.role.${me.role}`);
  return me.name === undefined ? role : t("panel.header.viewer", { name: me.name, role });
}

/**
 * The panel's header: the name, the count of problems, which opens their list, who is looking, the
 * language switch, Stop writing (anyone may pull it) and, for admins, the admin menu.
 */
export class HmHeader extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    errors: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
        flex-wrap: wrap;
      }
      h1 {
        font-size: var(--hm-font-size-title);
        font-weight: 500;
        margin: 0;
      }
      .problems {
        border-color: currentColor;
        font-size: var(--hm-font-size-small);
      }
      .viewer {
        margin-left: auto;
      }
      .languages {
        display: flex;
        gap: var(--hm-space-1);
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  declare language: Language;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.errors = new Map();
    this.language = "en";
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const problems = this.state?.problems ?? [];
    const severity = worst(problems);
    const held = this.state?.held === true;
    return html`
      <h1>${t("app.title")}</h1>
      ${
        severity === undefined
          ? nothing
          : html`<button
              type="button"
              class="chip problems ${severity}"
              aria-haspopup="dialog"
              @click=${() => {
                emit(this, "hm-open-problems", {});
              }}
            >
              ${t("panel.header.problems", { n: problems.length })}
            </button>`
      }
      <span class="viewer muted">${viewerText(this.me, t)}</span>
      <div class="languages" role="group" aria-label=${t("header.language")}>
        ${(["en", "ru"] as const).map(
          (code) =>
            html`<button
              type="button"
              data-language=${code}
              aria-pressed=${code === this.language ? "true" : "false"}
              @click=${() => {
                emit(this, "hm-language", { language: code });
              }}
            >
              ${t(`header.language_${code}`)}
            </button>`,
        )}
      </div>
      <button
        type="button"
        class="stop"
        ?disabled=${held}
        @click=${() => {
          emit(this, "hm-stop-writing", {});
        }}
      >
        ${t(held ? "panel.header.stopped" : "panel.header.stop")}
      </button>
      ${
        this.me.role === "admin"
          ? html`<hm-admin-menu
              .state=${this.state}
              .errors=${this.errors}
              .language=${this.language}
            ></hm-admin-menu>`
          : nothing
      }
    `;
  }
}

customElements.define("hm-header", HmHeader);

declare global {
  interface HTMLElementTagNameMap {
    "hm-header": HmHeader;
  }
}

import type { ApiError, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import "./hm-yaml-editor.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { ActionKey } from "./store.ts";
import { base } from "./theme.ts";

/**
 * The gear in the header, for admins: the YAML editor, diagnostics (a plain download link, F11),
 * Release writes while writes are held, and the classic page until plan 5d. A plain disclosure:
 * its links and buttons are ordinary ones, and Escape or a tap outside closes it.
 */
export class HmAdminMenu extends LitElement {
  static override properties = {
    state: { attribute: false },
    errors: { attribute: false },
    language: { attribute: false },
    menuOpen: { state: true },
    editorOpen: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        position: relative;
        display: inline-block;
      }
      .gear {
        padding: var(--hm-space-1) var(--hm-space-2);
        line-height: 0;
      }
      .gear svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
      }
      .menu {
        position: absolute;
        right: 0;
        top: calc(100% + var(--hm-space-1));
        z-index: 5;
        min-width: 230px;
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
        box-shadow: var(--hm-shadow);
        padding: var(--hm-space-1) 0;
        display: flex;
        flex-direction: column;
      }
      .menu > button,
      .menu > a {
        border: none;
        border-radius: 0;
        text-align: left;
        text-decoration: none;
        color: var(--hm-text-primary);
        padding: var(--hm-space-2) var(--hm-space-4);
      }
      .menu > button:hover,
      .menu > a:hover {
        background: var(--hm-surface-1);
      }
      .menu hr {
        border: none;
        border-top: 1px solid var(--hm-border);
        margin: var(--hm-space-1) 0;
        width: 100%;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  declare language: Language;
  declare menuOpen: boolean;
  declare editorOpen: boolean;

  constructor() {
    super();
    this.state = undefined;
    this.errors = new Map();
    this.language = "en";
    this.menuOpen = false;
    this.editorOpen = false;
    this.addEventListener("hm-close-editor", () => {
      this.editorOpen = false;
    });
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener("keydown", this.onKey);
    this.ownerDocument.addEventListener("click", this.onTap, { capture: true });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener("keydown", this.onKey);
    this.ownerDocument.removeEventListener("click", this.onTap, { capture: true });
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (this.menuOpen && event.key === "Escape") this.closeMenu();
  };

  private readonly onTap = (event: Event): void => {
    if (this.menuOpen && !event.composedPath().includes(this)) this.closeMenu();
  };

  /** Closes the menu; the gear takes the focus, unless another control already has it. */
  private closeMenu(): void {
    this.menuOpen = false;
    const active = deepActive(this.ownerDocument);
    if (active === undefined || active.getRootNode() === this.renderRoot) {
      this.renderRoot.querySelector<HTMLElement>(".gear")?.focus();
    }
  }

  private readonly openEditor = (): void => {
    this.closeMenu();
    this.editorOpen = true;
  };

  private readonly release = (): void => {
    this.closeMenu();
    emit(this, "hm-release-writes", {});
  };

  override render(): TemplateResult {
    const t = translator(this.language);
    const state = this.state;
    return html`
      <button
        type="button"
        class="gear"
        aria-label=${t("panel.admin.menu")}
        aria-expanded=${this.menuOpen ? "true" : "false"}
        @click=${() => {
          this.menuOpen = !this.menuOpen;
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2"
          />
        </svg>
      </button>
      ${
        this.menuOpen
          ? html`<div class="menu">
              <button type="button" class="editor" @click=${this.openEditor}>
                ${t("panel.admin.editor")}
              </button>
              <a class="diagnostics tap" href="api/diagnostics" download>
                ${t("panel.admin.diagnostics")}
              </a>
              ${
                state?.held === true
                  ? html`<hr />
                      <button type="button" class="release" @click=${this.release}>
                        ${t("panel.admin.release")}
                      </button>`
                  : nothing
              }
              <hr />
              <a class="classic tap" href="classic.html">${t("panel.admin.classic")}</a>
            </div>`
          : nothing
      }
      <hm-yaml-editor
        .open=${this.editorOpen}
        .revision=${state?.revision}
        .configState=${state?.configState}
        .applyError=${this.errors.get("config_apply")}
        .language=${this.language}
      ></hm-yaml-editor>
    `;
  }
}

customElements.define("hm-admin-menu", HmAdminMenu);

declare global {
  interface HTMLElementTagNameMap {
    "hm-admin-menu": HmAdminMenu;
  }
}

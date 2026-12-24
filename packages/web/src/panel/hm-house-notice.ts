import type { MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { DICTIONARIES, translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { emit } from "./panel-events.ts";
import { transportDown, transportFaults } from "./sending.ts";
import { base } from "./theme.ts";

type Notice = Readonly<{
  kind: "config_unreadable" | "unlinked" | "held" | "link_down" | "ha_down" | "frozen";
  text: string;
}>;

/** A fault the page has a text for, in words; else its code as it is. */
function faultText(code: string, t: Translate): string {
  const key = `reason.${code}`;
  return Object.hasOwn(DICTIONARIES.en, key) ? t(key as TextKey) : code;
}

/**
 * Whether a line about a link may say that changes are saved, sent later or kept running: not while
 * writes are held, or the configuration or the saved valve records cannot be read (then the valves
 * are left as they are, also once the link is back). Then it only states the fault.
 */
function promises(state: StateView): boolean {
  return !state.held && state.configState !== "unreadable" && state.ledgerReadable;
}

function linkNotice(state: StateView, t: Translate): Notice | undefined {
  if (!transportDown(state)) return undefined;
  const full = promises(state);
  const faults = transportFaults(state).map((code) => faultText(code, t));
  const text =
    faults.length === 0
      ? t(full ? "panel.notice.link_down" : "panel.notice.link_down.fault")
      : t(full ? "panel.notice.link_fault" : "panel.notice.link_fault.fault", {
          reason: faults.join(", "),
        });
  return { kind: "link_down", text };
}

/** Home Assistant's part, in one line: never set up, down, or its rooms not loaded yet. */
function houseNotice(state: StateView, t: Translate): Notice | undefined {
  if (state.house === "unlinked") return { kind: "unlinked", text: t("panel.notice.unlinked") };
  const full = promises(state);
  if (state.links.ha === false) {
    return {
      kind: "ha_down",
      text: t(full ? "panel.notice.ha_down" : "panel.notice.ha_down.fault"),
    };
  }
  if (state.house === "frozen") {
    return { kind: "frozen", text: t(full ? "panel.notice.frozen" : "panel.notice.frozen.fault") };
  }
  return undefined;
}

/** What is wrong with the whole house, the worst first: what stops more comes before. */
function notices(state: StateView, t: Translate): readonly Notice[] {
  const house = houseNotice(state, t);
  const unreadable = state.configState === "unreadable";
  const found: readonly (Notice | undefined)[] = [
    unreadable
      ? { kind: "config_unreadable", text: t("panel.notice.config_unreadable") }
      : undefined,
    house?.kind === "unlinked" ? house : undefined,
    state.held
      ? { kind: "held", text: t(unreadable ? "panel.notice.held.unreadable" : "panel.notice.held") }
      : undefined,
    linkNotice(state, t),
    house?.kind === "unlinked" ? undefined : house,
  ];
  return found.filter((notice): notice is Notice => notice !== undefined);
}

/**
 * What does not work in the whole house now, one line each: an unreadable configuration, held
 * writes (an admin can release them here), a broker link that is down, and Home Assistant's link.
 * Nothing is drawn while everything is up.
 */
export class HmHouseNotice extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: contents;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
      }
      li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .line.config_unreadable {
        background: var(--hm-bg-danger);
        color: var(--hm-text-danger);
      }
      .text {
        flex: 1 1 240px;
      }
      .release {
        color: inherit;
        border-color: currentColor;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  declare language: Language;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.language = "en";
  }

  override render(): TemplateResult | typeof nothing {
    const state = this.state;
    if (state === undefined) return nothing;
    const t = translator(this.language);
    const found = notices(state, t);
    if (found.length === 0) return nothing;
    return html`<ul>
      ${found.map(
        ({ kind, text }) =>
          html`<li class="line ${kind}" data-notice=${kind}>
            <span class="text">${text}</span>
            ${
              kind === "held" && this.me.role === "admin"
                ? html`<button
                    type="button"
                    class="release"
                    @click=${() => {
                      emit(this, "hm-release-writes", {});
                    }}
                  >
                    ${t("panel.admin.release")}
                  </button>`
                : nothing
            }
          </li>`,
      )}
    </ul>`;
  }
}

customElements.define("hm-house-notice", HmHouseNotice);

declare global {
  interface HTMLElementTagNameMap {
    "hm-house-notice": HmHouseNotice;
  }
}

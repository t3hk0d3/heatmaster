import type { ApiError } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import { PUSH_SERVICES } from "./house-fields.ts";
import { DELETE_ICON } from "./icons.ts";
import { deepActive, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

/**
 * The services that critical problems are pushed to, in House settings: the saved ones, each with a
 * button that removes it, and Add, which lists what else Home Assistant offers. That list is asked for
 * on each visit, by "Try again", and when the Home Assistant link is back after a failure. Without it
 * the saved ones stay, and the reason stands in place of Add. A change goes to the page's form
 * (`hm-edit-settings`).
 */
export class HmPushList extends LitElement {
  static override properties = {
    services: { attribute: false },
    offered: { attribute: false },
    linked: { attribute: false },
    language: { attribute: false },
    resets: { attribute: false },
    adding: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--hm-space-2);
      }
      ul {
        align-self: stretch;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
        border-bottom: 1px solid var(--hm-border);
        padding: var(--hm-space-1) 0;
      }
      .entry {
        flex: 1;
        min-width: 0;
      }
      .service,
      .offer {
        overflow-wrap: anywhere;
      }
      .missing {
        display: block;
        color: var(--hm-text-danger);
        font-size: var(--hm-font-size-small);
      }
      .remove {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .remove svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
      .again[aria-disabled="true"] {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .offers {
        display: flex;
        flex-wrap: wrap;
        gap: var(--hm-space-2);
      }
    `,
  ];

  /** The services in the form. */
  declare services: readonly string[];
  /** What Home Assistant offers; undefined until it was asked. */
  declare offered: Loaded<readonly string[]> | undefined;
  /** Whether the Home Assistant link is up. */
  declare linked: boolean;
  declare language: Language;
  /** Goes up when the form drops what is not saved: the list of what can be added closes. */
  declare resets: number;
  /** Whether what can be added is listed. */
  declare adding: boolean;

  /** Home Assistant was asked on this visit. */
  private asked = false;
  /** The place in the list whose button gets the focus with the next change of it. */
  private next: number | undefined = undefined;
  /** Asked again after a failure: "Try again" stays, for the focus, but does nothing. */
  private retrying = false;
  /** "Try again" had the focus before this update, which may take the button away. */
  private onRetry = false;

  constructor() {
    super();
    this.services = [];
    this.offered = undefined;
    this.linked = false;
    this.language = "en";
    this.resets = 0;
    this.adding = false;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.asked = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.requestUpdate();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("resets")) this.adding = false;
    this.onRetry = deepActive(this.ownerDocument)?.matches(".again") === true;
    if (changed.has("offered") && this.offered?.kind !== "loading") this.retrying = false;
  }

  protected override updated(changed: PropertyValues<this>): void {
    const back = changed.get("linked") === false && this.linked && this.offered?.kind !== "loaded";
    if (this.isConnected && (!this.asked || back)) this.load();
    const adder = this.renderRoot.querySelector<HTMLElement>(".add, .again");
    if (changed.has("services") && this.next !== undefined) {
      const buttons = [...this.renderRoot.querySelectorAll<HTMLElement>(".remove")];
      (buttons[this.next] ?? buttons.at(-1) ?? adder)?.focus();
      this.next = undefined;
    }
    // Not on a first answer: nothing on the page may have the focus yet.
    if (this.onRetry) {
      takeLostFocus(adder ?? this.renderRoot.querySelector<HTMLElement>(".remove, .none-left"));
    }
  }

  private load(): void {
    this.retrying = this.asked && this.offered?.kind === "failed";
    this.asked = true;
    this.requestUpdate();
    emit(this, "hm-load-notify-services", {});
  }

  /** `next`: whose button is to have the focus then. */
  private edit(services: readonly string[], next: number): void {
    this.next = next;
    emit(this, "hm-edit-settings", { values: { [PUSH_SERVICES]: services } });
  }

  private entry(service: string, index: number, t: Translate): TemplateResult {
    const missing = this.offered?.kind === "loaded" && !this.offered.value.includes(service);
    const id = `missing-${String(index)}`;
    return html`<li>
      <span class="entry">
        <span class="service">${service}</span>
        ${missing ? html`<span class="missing" id=${id}>${t("panel.push.missing")}</span>` : nothing}
      </span>
      <button
        type="button"
        class="remove"
        aria-label=${t("panel.sensors.remove", { name: service })}
        aria-describedby=${missing ? id : nothing}
        @click=${() => {
          this.edit(
            this.services.filter((one) => one !== service),
            index,
          );
        }}
      >
        ${DELETE_ICON}
      </button>
    </li>`;
  }

  private why(error: ApiError, t: Translate): string {
    return error.code === "ha_link_missing"
      ? t("panel.push.link_down")
      : `${t("panel.push.unavailable")} ${errorText(error, t)}`;
  }

  /** Add with what it offers, or why nothing can be added. */
  private adder(t: Translate): TemplateResult {
    const { offered, retrying } = this;
    if (retrying || offered?.kind === "failed") {
      const why = offered?.kind === "failed" ? this.why(offered.error, t) : "";
      return html`<span class="unavailable muted" role="status">
          ${retrying ? t("panel.picker.loading") : why}
        </span>
        <button
          type="button"
          class="again"
          aria-disabled=${retrying ? "true" : "false"}
          @click=${() => {
            if (!retrying) this.load();
          }}
        >
          ${t("panel.push.again")}
        </button>`;
    }
    if (offered?.kind !== "loaded") {
      return html`<span class="muted">${t("panel.picker.loading")}</span>`;
    }
    const others = offered.value.filter((service) => !this.services.includes(service));
    if (others.length === 0) {
      return html`<span class="none-left muted" tabindex="-1">${t("panel.push.none_left")}</span>`;
    }
    return html`<button
        type="button"
        class="add"
        aria-expanded=${this.adding ? "true" : "false"}
        @click=${() => {
          this.adding = !this.adding;
        }}
      >
        ${t("panel.push.add")}
      </button>
      ${
        this.adding
          ? html`<div class="offers" role="group" aria-label=${t("panel.push.add")}>
              ${others.map(
                (service) =>
                  html`<button
                    type="button"
                    class="offer"
                    @click=${() => {
                      this.adding = false;
                      this.edit([...this.services, service], this.services.length);
                    }}
                  >
                    ${service}
                  </button>`,
              )}
            </div>`
          : nothing
      }`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    return html`${
      this.services.length === 0
        ? html`<span class="muted">${t("panel.value.none")}</span>`
        : html`<ul>
            ${this.services.map((service, index) => this.entry(service, index, t))}
          </ul>`
    }
    ${this.adder(t)}`;
  }
}

customElements.define("hm-push-list", HmPushList);

declare global {
  interface HTMLElementTagNameMap {
    "hm-push-list": HmPushList;
  }
}

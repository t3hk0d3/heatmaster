import type { ContactView, ProblemView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { LOCK_ICON } from "./icons.ts";
import { badges, base } from "./theme.ts";

const DASH = "–";

/**
 * A room's window and door contacts, one row each: name, open or closed, battery and role. An open
 * window carries the window badge; an inner door is only shown, open or not. A battery that has a
 * `contact_battery_low` problem is coloured by its severity. Read-only here; `locked` shows that
 * only an admin may change them.
 */
export class HmRoomContacts extends LitElement {
  static override properties = {
    contacts: { attribute: false },
    problems: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    badges,
    css`
      :host {
        display: block;
      }
      h3 {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0 0 var(--hm-space-2);
      }
      .row {
        display: grid;
        grid-template-columns: minmax(0, 1.4fr) 120px 64px minmax(0, 1.6fr);
        gap: var(--hm-space-2);
        align-items: center;
        padding: var(--hm-space-2) 0;
        border-bottom: 1px solid var(--hm-border);
      }
      .name {
        font-weight: 500;
      }
      .opening {
        display: flex;
        align-items: center;
        gap: var(--hm-space-1);
      }
      .battery.warning {
        color: var(--hm-text-warning);
      }
      .battery.error,
      .battery.critical {
        color: var(--hm-text-danger);
      }
      @media (max-width: 600px) {
        .row {
          grid-template-columns: 1fr auto auto;
        }
        .role {
          grid-column: 1 / -1;
        }
      }
    `,
  ];

  declare contacts: readonly ContactView[];
  /** The house's problems; a contact's `contact_battery_low` marks its battery. */
  declare problems: readonly ProblemView[];
  declare locked: boolean;
  declare language: Language;

  constructor() {
    super();
    this.contacts = [];
    this.problems = [];
    this.locked = true;
    this.language = "en";
  }

  private batteryClass(contact: ContactView): string {
    const low = this.problems.find(
      (problem) => problem.kind === "contact_battery_low" && problem.subject.id === contact.ref,
    );
    return low?.severity ?? "muted";
  }

  private row(contact: ContactView, t: Translate): TemplateResult {
    const state =
      contact.open === undefined
        ? DASH
        : t(contact.open ? "panel.contacts.open" : "panel.contacts.closed");
    const windowOpen = contact.open === true && contact.role === "window";
    return html`<div class="row contact">
      <span class="name">${contact.name}</span>
      <span class="opening">
        <span class="state">${state}</span>
        ${windowOpen ? html`<span class="badge window">${t("panel.badge.window")}</span>` : nothing}
      </span>
      <span class="battery ${this.batteryClass(contact)}">
        ${contact.battery === undefined ? DASH : t("panel.percent", { n: contact.battery })}
      </span>
      <span class="role muted">${t(`panel.contacts.role.${contact.role}`)}</span>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (this.contacts.length === 0) return nothing;
    const t = translator(this.language);
    return html`<h3>
        <span>${t("panel.contacts.title")}</span>
        ${
          this.locked
            ? html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.locked")}</span>`
            : nothing
        }
      </h3>
      ${this.contacts.map((contact) => this.row(contact, t))}`;
  }
}

customElements.define("hm-room-contacts", HmRoomContacts);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-contacts": HmRoomContacts;
  }
}

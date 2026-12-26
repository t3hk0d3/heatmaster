import type { ContactRole, ContactView, ProblemView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import type { SetupContact } from "./config-form.ts";
import { LOCK_ICON } from "./icons.ts";
import { emit } from "./panel-events.ts";
import { badges, base } from "./theme.ts";

const DASH = "–";

export const ROLES: readonly ContactRole[] = ["window", "inner_door"];

/**
 * A room's window and door contacts, one row each: name, open or closed, battery and role. An open
 * window carries the window badge; an inner door is only shown, open or not. A battery that has a
 * `contact_battery_low` problem is coloured by its severity. Read-only unless the room setup gives
 * its `draft`: then the rows are the draft's, each with its role and Remove, and "Add contact" asks
 * for the picker. `locked` shows that only an admin may change them; with a draft it disables its
 * controls (a save in flight).
 */
export class HmRoomContacts extends LitElement {
  static override properties = {
    contacts: { attribute: false },
    problems: { attribute: false },
    locked: { attribute: false },
    draft: { attribute: false },
    saved: { attribute: false },
    picked: { attribute: false },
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
      .editing .row {
        grid-template-columns: minmax(0, 1.4fr) 120px 64px minmax(0, 1.6fr) auto;
      }
      .add-row {
        margin-top: var(--hm-space-2);
      }
      @media (max-width: 600px) {
        .row,
        .editing .row {
          grid-template-columns: 1fr auto auto;
        }
        .role {
          grid-column: 1 / -1;
        }
        .editing .row {
          grid-template-columns: minmax(0, 1fr) auto auto;
        }
        .editing .name {
          grid-column: 1 / 3;
          overflow-wrap: anywhere;
        }
        .editing .remove {
          grid-area: 1 / 3;
          justify-self: end;
        }
      }
    `,
  ];

  declare contacts: readonly ContactView[];
  /** The house's problems; a contact's `contact_battery_low` marks its battery. */
  declare problems: readonly ProblemView[];
  declare locked: boolean;
  /** The room setup's contacts, while an admin edits them; undefined: read-only. */
  declare draft: readonly SetupContact[] | undefined;
  /** The refs the saved configuration has; a row of the draft without one is marked as new. */
  declare saved: ReadonlySet<string>;
  /** The names of entities picked and not saved, by ref. */
  declare picked: ReadonlyMap<string, string>;
  declare language: Language;

  constructor() {
    super();
    this.contacts = [];
    this.problems = [];
    this.locked = true;
    this.draft = undefined;
    this.saved = new Set();
    this.picked = new Map();
    this.language = "en";
  }

  private batteryClass(contact: ContactView): string {
    const low = this.problems.find(
      (problem) => problem.kind === "contact_battery_low" && problem.subject.id === contact.ref,
    );
    return low?.severity ?? "muted";
  }

  /** Name, state and battery: what the house knows of the contact. */
  private live(contact: ContactView, t: Translate, added = false): TemplateResult {
    const state =
      contact.open === undefined
        ? DASH
        : t(contact.open ? "panel.contacts.open" : "panel.contacts.closed");
    const windowOpen = contact.open === true && contact.role === "window";
    return html`<span class="name"
        >${contact.name}
        ${
          added ? html`<span class="unsaved chip warning">${t("panel.setup.new")}</span>` : nothing
        }</span
      >
      <span class="opening">
        <span class="state">${state}</span>
        ${windowOpen ? html`<span class="badge window">${t("panel.badge.window")}</span>` : nothing}
      </span>
      <span class="battery ${this.batteryClass(contact)}">
        ${contact.battery === undefined ? DASH : t("panel.percent", { n: contact.battery })}
      </span>`;
  }

  private row(contact: ContactView, t: Translate): TemplateResult {
    return html`<div class="row contact">
      ${this.live(contact, t)}
      <span class="role muted">${t(`panel.contacts.role.${contact.role}`)}</span>
    </div>`;
  }

  private edited(contacts: readonly SetupContact[]): void {
    emit(this, "hm-edit-contacts", { contacts });
  }

  /** A row of the draft: one the room does not have yet shows the name it was picked by. */
  private draftRow(
    entry: SetupContact,
    draft: readonly SetupContact[],
    t: Translate,
  ): TemplateResult {
    const name = this.picked.get(entry.ref) ?? entry.ref.replace(/^ha:/, "");
    const live = this.contacts.find((contact) => contact.ref === entry.ref) ?? {
      ref: entry.ref,
      name,
      role: entry.role,
    };
    const onRole = (event: Event): void => {
      const select = event.target;
      if (!(select instanceof HTMLSelectElement)) return;
      const role = ROLES.find((candidate) => candidate === select.value);
      if (role === undefined) return;
      this.edited(draft.map((item) => (item.ref === entry.ref ? { ...item, role } : item)));
    };
    return html`<div class="row contact">
      ${this.live(live, t, !this.saved.has(entry.ref))}
      <select
        class="role"
        aria-label=${t("panel.contacts.role_of", { name: live.name })}
        ?disabled=${this.locked}
        @change=${onRole}
      >
        ${ROLES.map(
          (role) =>
            html`<option value=${role} .selected=${role === entry.role}>
              ${t(`panel.contacts.role.${role}`)}
            </option>`,
        )}
      </select>
      <button
        type="button"
        class="remove"
        aria-label=${t("panel.contacts.remove", { name: live.name })}
        ?disabled=${this.locked}
        @click=${() => {
          this.edited(draft.filter((item) => item.ref !== entry.ref));
        }}
      >
        ×
      </button>
    </div>`;
  }

  private editing(draft: readonly SetupContact[], t: Translate): TemplateResult {
    return html`<div class="editing">
      <h3><span>${t("panel.contacts.title")}</span></h3>
      ${draft.map((entry) => this.draftRow(entry, draft, t))}
      <div class="add-row">
        <button
          type="button"
          class="add"
          ?disabled=${this.locked}
          @click=${() => {
            emit(this, "hm-open-picker", { kind: "contact" });
          }}
        >
          + ${t("panel.contacts.add")}
        </button>
      </div>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const t = translator(this.language);
    if (this.draft !== undefined) return this.editing(this.draft, t);
    if (this.contacts.length === 0) return nothing;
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

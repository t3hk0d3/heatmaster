import type { ApiError, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import "./hm-house-mode.ts";
import "./hm-room-card.ts";
import "./hm-room-tile.ts";
import { roomsNote } from "./house-notes.ts";
import { LOCK_ICON } from "./icons.ts";
import { takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { RoomBadge } from "./room-line.ts";
import type { Saved } from "./saved-text.ts";
import type { ActionKey, RoomsView } from "./store.ts";
import { badges, base } from "./theme.ts";

const LEGEND: readonly RoomBadge[] = [
  "heating",
  "at_target",
  "below_target",
  "override",
  "window",
  "away",
  "vacation",
  "season_off",
  "off",
  "no_reading",
  "not_managed",
  "problem",
];

/**
 * The Rooms tab: a toolbar with Set house mode (everyone) and the cards or tiles switch, the rooms
 * in the chosen view, and Add room (admins; shown locked to a family member). Set house mode opens a
 * panel with `hm-house-mode`, a new one each time, so that it opens without a draft; it closes when
 * that says that nothing is left to save, or by its button, which asks when something is not saved.
 */
export class HmRooms extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    clock: { attribute: false },
    view: { attribute: false },
    houseOpen: { attribute: false },
    houseBusy: { attribute: false },
    houseSaved: { attribute: false },
    errors: { attribute: false },
  };

  static override styles = [
    base,
    badges,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .toolbar,
      .add,
      .legend {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--hm-space-2);
      }
      h2 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0;
      }
      .views {
        margin-left: auto;
        display: flex;
        gap: var(--hm-space-1);
      }
      .house-notes:empty,
      .house-notes:not(:has(p)) {
        display: none;
      }
      .house {
        padding: var(--hm-space-3);
        background: var(--hm-surface-1);
        border-radius: var(--hm-radius);
      }
      .cards {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
        gap: var(--hm-space-3);
      }
      .tiles {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
        gap: var(--hm-space-2);
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  declare language: Language;
  declare nowMs: number;
  declare clock: () => number;
  declare view: RoomsView;
  /** Whether the house mode panel is open, kept by `hm-app`. */
  declare houseOpen: boolean;
  /** Whether one of the panel's calls is in flight: no other is sent and it cannot be closed. */
  declare houseBusy: boolean;
  /** The panel's call accepted last, a new object for each; undefined: none was. */
  declare houseSaved: Saved | undefined;
  /** The store's errors; the panel shows its own (`HOUSE_PANEL_KEYS`) beside their controls. */
  declare errors: ReadonlyMap<ActionKey, ApiError>;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.language = "en";
    this.nowMs = 0;
    this.clock = () => Date.now();
    this.view = "cards";
    this.houseOpen = false;
    this.houseBusy = false;
    this.houseSaved = undefined;
    this.errors = new Map();
  }

  /** Whether the open panel holds a mode or dates that are not saved. */
  get holdsUnsaved(): boolean {
    return this.renderRoot.querySelector("hm-house-mode")?.holdsUnsaved === true;
  }

  protected override updated(changed: PropertyValues<this>): void {
    // Only what this element saw close: showing the tab takes no focus.
    if (changed.get("houseOpen") === true && !this.houseOpen) {
      takeLostFocus(this.renderRoot.querySelector<HTMLElement>("button.house-mode"));
    }
  }

  private readonly toggleHouse = (): void => {
    if (!this.houseOpen) {
      emit(this, "hm-open-house-panel", {});
      return;
    }
    const close = (): void => {
      emit(this, "hm-close-house-panel", {});
    };
    if (!this.holdsUnsaved) close();
    else {
      emit(this, "hm-confirm", {
        question: translator(this.language)("panel.house.close_question"),
        confirmed: close,
      });
    }
  };

  /** What the closed panel would say of a planned Vacation. */
  private notes(state: StateView, t: Translate): TemplateResult {
    const note = this.houseOpen ? undefined : roomsNote(state, this.language, this.nowMs, t);
    return html`<div class="house-notes" aria-live="polite">
      ${note === undefined ? nothing : html`<p class="note">${note}</p>`}
    </div>`;
  }

  private housePanel(t: Translate): TemplateResult {
    return html`<div class="house" role="group" aria-label=${t("panel.house.set")}>
      <hm-house-mode
        .state=${this.state}
        .me=${this.me}
        .language=${this.language}
        .nowMs=${this.nowMs}
        .clock=${this.clock}
        .busy=${this.houseBusy}
        .saved=${this.houseSaved}
        .errors=${this.errors}
        @hm-house-mode-done=${() => {
          emit(this, "hm-close-house-panel", {});
        }}
      ></hm-house-mode>
    </div>`;
  }

  private viewButton(view: RoomsView, t: Translate): TemplateResult {
    return html`<button
      type="button"
      data-view=${view}
      aria-pressed=${this.view === view ? "true" : "false"}
      @click=${() => {
        emit(this, "hm-set-rooms-view", { view });
      }}
    >
      ${t(`panel.rooms.${view}`)}
    </button>`;
  }

  private roomList(state: StateView, t: Translate): TemplateResult {
    if (state.rooms.length === 0) return html`<p class="note">${t("rooms.none")}</p>`;
    if (this.view === "tiles") {
      return html`
        <div class="tiles">
          ${repeat(
            state.rooms,
            (room) => room.roomId,
            (room) =>
              html`<hm-room-tile
                data-room-id=${room.roomId}
                .room=${room}
                .state=${state}
                .language=${this.language}
                .nowMs=${this.nowMs}
              ></hm-room-tile>`,
          )}
        </div>
        <div class="legend" aria-label=${t("panel.legend")}>
          ${LEGEND.map((badge) => html`<span class="badge ${badge}">${t(`panel.badge.${badge}`)}</span>`)}
        </div>
      `;
    }
    return html`<div class="cards">
      ${repeat(
        state.rooms,
        (room) => room.roomId,
        (room) =>
          html`<hm-room-card
            data-room-id=${room.roomId}
            .room=${room}
            .state=${state}
            .language=${this.language}
            .nowMs=${this.nowMs}
          ></hm-room-card>`,
      )}
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const state = this.state;
    if (state === undefined) return nothing;
    const t = translator(this.language);
    const admin = this.me.role === "admin";
    return html`
      <div class="toolbar">
        <h2 data-page-title tabindex="-1">${t("panel.rooms.title")}</h2>
        <button
          type="button"
          class="house-mode"
          aria-expanded=${this.houseOpen ? "true" : "false"}
          ?disabled=${this.houseBusy}
          @click=${this.toggleHouse}
        >
          ${t(this.houseOpen ? "panel.house.close" : "panel.house.set")}
        </button>
        <div class="views" role="group" aria-label=${t("panel.rooms.view")}>
          ${this.viewButton("cards", t)} ${this.viewButton("tiles", t)}
        </div>
      </div>
      ${this.houseOpen ? this.housePanel(t) : nothing} ${this.notes(state, t)}
      ${this.roomList(state, t)}
      <div class="add">
        <button
          type="button"
          class="add-room"
          ?disabled=${!admin}
          @click=${() => {
            emit(this, "hm-open-add-room", {});
          }}
        >
          ${t("panel.rooms.add")}
        </button>
        ${
          admin
            ? html`<span class="muted">${t("panel.rooms.add_hint")}</span>`
            : html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.admins_only")}</span>`
        }
      </div>
    `;
  }
}

customElements.define("hm-rooms", HmRooms);

declare global {
  interface HTMLElementTagNameMap {
    "hm-rooms": HmRooms;
  }
}

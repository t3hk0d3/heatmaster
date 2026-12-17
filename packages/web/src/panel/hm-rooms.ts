import type { HouseChoice, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { fromLocalField, toLocalField } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import "./hm-room-card.ts";
import "./hm-room-tile.ts";
import { emit } from "./panel-events.ts";
import type { RoomBadge } from "./room-line.ts";
import type { RoomsView } from "./store.ts";
import { badges, base } from "./theme.ts";

const HOUSE_CHOICES: readonly HouseChoice[] = ["auto", "home", "away", "vacation"];

const LEGEND: readonly RoomBadge[] = [
  "heating",
  "override",
  "window",
  "held",
  "off",
  "problem",
  "at_target",
];

/** The vacation fields as typed (`datetime-local` values in the house zone). */
type VacationDraft = Readonly<{ from: string; until: string }>;

const LOCK_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true">
  <path d="M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
</svg>`;

/**
 * The Rooms tab: a toolbar with Set house mode (everyone) and the cards or tiles switch, the rooms
 * in the chosen view, and Add room (admins; shown locked to a family member). Set house mode
 * offers Auto, Home, Away and Vacation and the planned vacation range; the range fields are a
 * draft, reset only when the house mode panel opens.
 */
export class HmRooms extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    view: { attribute: false },
    houseOpen: { state: true },
    draft: { state: true },
    rangeInvalid: { state: true },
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
      .modes,
      .vacation,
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
      .house {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
        padding: var(--hm-space-3);
        background: var(--hm-surface-1);
        border-radius: var(--hm-radius);
      }
      input {
        font: inherit;
        color: var(--hm-text-primary);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius);
        padding: 2px var(--hm-space-2);
      }
      .vacation-error {
        margin: 0;
        color: var(--hm-text-danger);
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
      .lock-hint {
        display: inline-flex;
        align-items: center;
        gap: var(--hm-space-1);
      }
      .lock-hint svg {
        width: 14px;
        height: 14px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  declare language: Language;
  declare nowMs: number;
  declare view: RoomsView;
  declare houseOpen: boolean;
  declare draft: VacationDraft;
  /** The range typed last could not be sent: a field is not a time, or it ends before it starts. */
  declare rangeInvalid: boolean;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.language = "en";
    this.nowMs = 0;
    this.view = "cards";
    this.houseOpen = false;
    this.draft = { from: "", until: "" };
    this.rangeInvalid = false;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("houseOpen") && this.houseOpen) {
      const planned = this.state?.houseMode?.planned;
      const zone = this.state?.timeZone ?? "UTC";
      this.draft =
        planned === undefined
          ? { from: "", until: "" }
          : { from: toLocalField(planned.from, zone), until: toLocalField(planned.until, zone) };
      this.rangeInvalid = false;
    }
  }

  private readonly toggleHouse = (): void => {
    this.houseOpen = !this.houseOpen;
  };

  private chooseMode(mode: HouseChoice): void {
    emit(this, "hm-set-house-mode", { mode });
    this.houseOpen = false;
  }

  private readonly setVacation = (): void => {
    const zone = this.state?.timeZone ?? "UTC";
    const from = fromLocalField(this.draft.from, zone);
    const until = fromLocalField(this.draft.until, zone);
    if (from === undefined || until === undefined || Date.parse(until) <= Date.parse(from)) {
      this.rangeInvalid = true;
      return;
    }
    emit(this, "hm-set-vacation", { from, until });
    this.houseOpen = false;
  };

  private readonly clearVacation = (): void => {
    emit(this, "hm-clear-vacation", {});
    this.houseOpen = false;
  };

  private housePanel(t: Translate): TemplateResult {
    const house = this.state?.houseMode;
    const current: HouseChoice | undefined =
      house === undefined ? undefined : house.forced ? house.mode : "auto";
    const field = (name: "from" | "until"): TemplateResult => html`
      <label>
        ${t(`house.vacation.${name}`)}
        <input
          type="datetime-local"
          class="vacation-${name}"
          .value=${live(this.draft[name])}
          @input=${(event: Event) => {
            this.draft = { ...this.draft, [name]: (event.target as HTMLInputElement).value };
          }}
        />
      </label>
    `;
    return html`
      <div class="house" role="group" aria-label=${t("panel.house.set")}>
        <div class="modes">
          ${HOUSE_CHOICES.map(
            (mode) => html`
              <button
                type="button"
                data-mode=${mode}
                aria-pressed=${mode === current ? "true" : "false"}
                @click=${() => {
                  this.chooseMode(mode);
                }}
              >
                ${mode === "auto" ? t("panel.house.auto") : t(`house.mode.${mode}`)}
              </button>
            `,
          )}
        </div>
        <div class="vacation" role="group" aria-label=${t("panel.house.vacation_range")}>
          <span class="muted">${t("panel.house.vacation_range")}</span>
          ${field("from")} ${field("until")}
          <button type="button" class="vacation-set" @click=${this.setVacation}>
            ${t("house.vacation.set")}
          </button>
          <button type="button" class="vacation-clear" @click=${this.clearVacation}>
            ${t("house.vacation.clear")}
          </button>
        </div>
        ${
          this.rangeInvalid
            ? html`<p class="vacation-error" role="alert">${t("error.vacation_range_invalid")}</p>`
            : nothing
        }
      </div>
    `;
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
        <h2>${t("panel.rooms.title")}</h2>
        <button
          type="button"
          class="house-mode"
          aria-expanded=${this.houseOpen ? "true" : "false"}
          @click=${this.toggleHouse}
        >
          ${t("panel.house.set")}
        </button>
        <div class="views" role="group" aria-label=${t("panel.rooms.view")}>
          ${this.viewButton("cards", t)} ${this.viewButton("tiles", t)}
        </div>
      </div>
      ${this.houseOpen ? this.housePanel(t) : nothing} ${this.roomList(state, t)}
      <div class="add">
        <button type="button" class="add-room" ?disabled=${!admin}>${t("panel.rooms.add")}</button>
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

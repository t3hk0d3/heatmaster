import type { ApiError, HouseChoice, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { fromLocalField, toLocalField } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import "./hm-room-card.ts";
import "./hm-room-tile.ts";
import { LOCK_ICON } from "./icons.ts";
import { emit } from "./panel-events.ts";
import type { RoomBadge } from "./room-line.ts";
import { houseChoiceText } from "./saved-text.ts";
import type { ActionKey, RoomsView } from "./store.ts";
import { badges, base } from "./theme.ts";

const HOUSE_CHOICES: readonly HouseChoice[] = ["auto", "home", "away", "vacation"];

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

/** The vacation fields as typed (`datetime-local` values in the house zone). */
type VacationDraft = Readonly<{ from: string; until: string }>;

/**
 * The Rooms tab: a toolbar with Set house mode (everyone) and the cards or tiles switch, the rooms
 * in the chosen view, and Add room (admins; shown locked to a family member). Set house mode
 * offers Auto, Home, Away and Vacation, sent by its Save, and apart from them the planned vacation
 * range. The chosen mode and the range fields are a draft, reset only when the panel opens; a
 * refusal keeps the panel open and is shown beside its fields.
 */
export class HmRooms extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    view: { attribute: false },
    houseOpen: { attribute: false },
    houseBusy: { attribute: false },
    errors: { attribute: false },
    picked: { state: true },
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
      .modes button[aria-pressed="true"],
      .mode-save {
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
        border-color: var(--hm-text-accent);
      }
      .mode-save {
        margin-left: auto;
      }
      .mode-hint,
      .vacation-hint {
        margin: 0;
      }
      .vacation {
        border-top: 1px solid var(--hm-border);
        padding-top: var(--hm-space-2);
      }
      .vacation h3,
      .vacation-hint {
        flex-basis: 100%;
      }
      h3 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0;
      }
      .refused {
        flex-basis: 100%;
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
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  declare language: Language;
  declare nowMs: number;
  declare view: RoomsView;
  /** Whether the house mode panel is open; `hm-app` opens it and closes it on success. */
  declare houseOpen: boolean;
  /** Whether one of the panel's calls is in flight: no other is sent and it cannot be closed. */
  declare houseBusy: boolean;
  /** The store's errors; the panel shows `house_mode` and `vacation` beside their fields. */
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  /** The mode the person chose and did not save; undefined: none, so the one in force is shown. */
  declare picked: HouseChoice | undefined;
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
    this.houseBusy = false;
    this.errors = new Map();
    this.picked = undefined;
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
      this.picked = undefined;
    }
  }

  private readonly toggleHouse = (): void => {
    emit(this, this.houseOpen ? "hm-close-house-panel" : "hm-open-house-panel", {});
  };

  /** The choice in force: the forced mode, else auto; undefined while it is not known. */
  private get inForce(): HouseChoice | undefined {
    const house = this.state?.houseMode;
    if (house === undefined) return undefined;
    return house.forced ? house.mode : "auto";
  }

  private readonly saveMode = (): void => {
    const mode = this.picked;
    if (this.houseBusy || mode === undefined || mode === this.inForce) return;
    emit(this, "hm-set-house-mode", { mode });
  };

  private readonly setVacation = (): void => {
    if (this.houseBusy) return;
    const zone = this.state?.timeZone ?? "UTC";
    const from = fromLocalField(this.draft.from, zone);
    const until = fromLocalField(this.draft.until, zone);
    if (from === undefined || until === undefined || Date.parse(until) <= Date.parse(from)) {
      this.rangeInvalid = true;
      return;
    }
    this.rangeInvalid = false;
    emit(this, "hm-set-vacation", { from, until });
  };

  private readonly clearVacation = (): void => {
    if (!this.houseBusy) emit(this, "hm-clear-vacation", {});
  };

  private modeButton(
    mode: HouseChoice,
    chosen: HouseChoice | undefined,
    t: Translate,
  ): TemplateResult {
    return html`<button
      type="button"
      data-mode=${mode}
      aria-pressed=${mode === chosen ? "true" : "false"}
      @click=${() => {
        this.picked = mode;
      }}
    >
      ${houseChoiceText(mode, t)}
      ${mode === this.inForce ? html`<span class="now">· ${t("panel.house.now")}</span>` : nothing}
    </button>`;
  }

  /** The mode: chosen first, sent only by Save, as it changes the whole house at once. */
  private modeBlock(t: Translate): TemplateResult {
    const chosen = this.picked ?? this.inForce;
    const change = chosen !== undefined && chosen !== this.inForce;
    const error = this.errors.get("house_mode");
    let hint = t("panel.house.hint");
    if (change) {
      hint =
        chosen === "auto"
          ? t("panel.house.hint_auto")
          : t("panel.house.hint_mode", { mode: houseChoiceText(chosen, t) });
    }
    return html`<div class="modes" role="group" aria-label=${t("panel.strip.house")}>
        ${HOUSE_CHOICES.map((mode) => this.modeButton(mode, chosen, t))}
        <button
          type="button"
          class="mode-save"
          ?disabled=${this.houseBusy || !change}
          @click=${this.saveMode}
        >
          ${t("panel.house.save")}
        </button>
      </div>
      <p class="mode-hint muted" aria-live="polite">${hint}</p>
      ${
        error === undefined
          ? nothing
          : html`<p class="refused mode-error" role="alert">${errorText(error, t)}</p>`
      }`;
  }

  /** The planned vacation, with its own buttons: it changes nothing now. */
  private vacationBlock(t: Translate): TemplateResult {
    const planned = this.state?.houseMode?.planned !== undefined;
    const refusal = this.errors.get("vacation");
    let error = refusal === undefined ? undefined : errorText(refusal, t);
    if (this.rangeInvalid) error = t("error.vacation_range_invalid");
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
    return html`<div class="vacation" role="group" aria-label=${t("panel.house.vacation_range")}>
      <h3>${t("panel.house.vacation_range")}</h3>
      <p class="muted vacation-hint">${t("panel.house.vacation_hint")}</p>
      ${field("from")} ${field("until")}
      <button
        type="button"
        class="vacation-set"
        ?disabled=${this.houseBusy}
        @click=${this.setVacation}
      >
        ${t("panel.house.vacation_save")}
      </button>
      <button
        type="button"
        class="vacation-clear"
        ?disabled=${this.houseBusy || !planned}
        @click=${this.clearVacation}
      >
        ${t("panel.house.vacation_clear")}
      </button>
      ${
        error === undefined
          ? nothing
          : html`<p class="refused vacation-error" role="alert">${error}</p>`
      }
    </div>`;
  }

  private housePanel(t: Translate): TemplateResult {
    return html`<div class="house" role="group" aria-label=${t("panel.house.set")}>
      ${this.modeBlock(t)} ${this.vacationBlock(t)}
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
          ${t("panel.house.set")}
        </button>
        <div class="views" role="group" aria-label=${t("panel.rooms.view")}>
          ${this.viewButton("cards", t)} ${this.viewButton("tiles", t)}
        </div>
      </div>
      ${this.houseOpen ? this.housePanel(t) : nothing} ${this.roomList(state, t)}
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

import type { RoomView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { emit } from "./panel-events.ts";
import { roomLine } from "./room-line.ts";
import { badges, base } from "./theme.ts";

/**
 * One room on the Rooms tab as a small tile: name, badge, temperature and target. Tapping it opens
 * the room. A state message updates the tile in place (`hm-rooms` keys tiles by room id).
 */
export class HmRoomTile extends LitElement {
  static override properties = {
    room: { attribute: false },
    state: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
  };

  static override styles = [
    base,
    badges,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .tile {
        width: 100%;
        height: 100%;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 2px;
        text-align: left;
        padding: var(--hm-space-2) var(--hm-space-3);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius);
      }
      .tile.problem {
        border-color: var(--hm-border-danger);
      }
      .top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--hm-space-1);
        min-width: 0;
      }
      .name {
        font-weight: 500;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .temperature {
        font-size: 20px;
        font-weight: 500;
        line-height: 1.2;
      }
    `,
  ];

  declare room: RoomView | undefined;
  declare state: StateView | undefined;
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.room = undefined;
    this.state = undefined;
    this.language = "en";
    this.nowMs = 0;
  }

  private readonly open = (): void => {
    if (this.room !== undefined) emit(this, "hm-open-room", { roomId: this.room.roomId });
  };

  override render(): TemplateResult | typeof nothing {
    const { room, state } = this;
    if (room === undefined || state === undefined) return nothing;
    const t = translator(this.language);
    const { badge, target, delivery } = roomLine(room, state, this.language, this.nowMs);
    return html`
      <button type="button" class="tile ${badge}" @click=${this.open}>
        <span class="top">
          <span class="name">${room.name}</span>
          <span class="badge ${badge}">${t(`panel.badge.${badge}`)}</span>
        </span>
        <span class="temperature"
          >${formatTemperature(room.currentTemperature, this.language)}</span
        >
        ${
          target === undefined
            ? nothing
            : html`<span class="target muted">
                ${t("panel.tile.target", { target: formatTemperature(target, this.language) })}
              </span>`
        }
        ${delivery === undefined ? nothing : html`<span class="delivery muted">${delivery}</span>`}
      </button>
    `;
  }
}

customElements.define("hm-room-tile", HmRoomTile);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-tile": HmRoomTile;
  }
}

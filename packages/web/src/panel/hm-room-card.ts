import type { RoomView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import { formatTemperature, problemText } from "../render.ts";
import { emit } from "./panel-events.ts";
import { lineText, roomLine, worstProblem } from "./room-line.ts";
import { badges, base } from "./theme.ts";

/**
 * One room on the Rooms tab as a card: temperature, target, badge, status line, the counts of its
 * valves, sensors and windows, and its worst problem. Tapping the card opens the room; tapping
 * the temperature opens its quick change.
 */
export class HmRoomCard extends LitElement {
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
      }
      .card {
        height: 100%;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-1);
        padding: var(--hm-space-3) var(--hm-space-4);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
        cursor: pointer;
      }
      .card.problem {
        border-color: var(--hm-border-danger);
      }
      .top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--hm-space-2);
      }
      .name,
      .temperature {
        border: none;
        padding: 0;
        text-align: left;
      }
      .name {
        font-weight: 500;
      }
      .temperature {
        font-size: 24px;
        font-weight: 500;
        line-height: 1.2;
      }
      p {
        margin: 0;
      }
      .problem-text {
        color: var(--hm-text-danger);
        font-size: var(--hm-font-size-small);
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

  private readonly quickChange = (event: Event): void => {
    event.stopPropagation();
    if (this.room !== undefined) emit(this, "hm-quick-change", { roomId: this.room.roomId });
  };

  override render(): TemplateResult | typeof nothing {
    const { room, state } = this;
    if (room === undefined || state === undefined) return nothing;
    const t = translator(this.language);
    const line = roomLine(room, state, this.language, this.nowMs);
    const worst = worstProblem(room, state);
    const windows = room.contacts.filter((contact) => contact.role === "window").length;
    return html`
      <div class="card ${line.badge}" @click=${this.open}>
        <div class="top">
          <button type="button" class="name">${room.name}</button>
          <span class="badge ${line.badge}">${t(`panel.badge.${line.badge}`)}</span>
        </div>
        <div>
          <button
            type="button"
            class="temperature"
            title=${t("panel.card.change", { name: room.name })}
            @click=${this.quickChange}
          >
            ${formatTemperature(room.currentTemperature, this.language)}
          </button>
          ${
            line.target === undefined
              ? nothing
              : html`<span class="target muted">
                  ${t("panel.card.target", {
                    target: formatTemperature(line.target, this.language),
                  })}
                </span>`
          }
        </div>
        <p class="line">${lineText(line)}</p>
        ${
          line.delivery === undefined
            ? nothing
            : html`<p class="delivery muted">${line.delivery}</p>`
        }
        ${
          worst === undefined
            ? nothing
            : html`<p class="problem-text">${problemText(worst, state, t)}</p>`
        }
        <p class="counts muted">
          ${[
            t("panel.card.valves", { n: room.valveIds.length }),
            t("panel.card.sensors", { n: room.sensors.length }),
            t("panel.card.windows", { n: windows }),
          ].join(" · ")}
        </p>
      </div>
    `;
  }
}

customElements.define("hm-room-card", HmRoomCard);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-card": HmRoomCard;
  }
}

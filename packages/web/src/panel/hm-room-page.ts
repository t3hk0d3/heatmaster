import type { ApiError, MeView, RoomView, StateView, ValveView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import "./hm-room-choices.ts";
import "./hm-room-contacts.ts";
import "./hm-room-sensors.ts";
import "./hm-room-valves.ts";
import { LOCK_ICON } from "./icons.ts";
import { emit } from "./panel-events.ts";
import { roomLine } from "./room-line.ts";
import { routeHash } from "./router.ts";
import type { ActionKey } from "./store.ts";
import { badges, base } from "./theme.ts";

const DASH = "–";
const HOUR_MS = 3_600_000;

/**
 * One room's page, as everyone sees it: the header (name, temperature, target, status line and
 * the quick change), the valves, the everyday and window choices, the sensors, the contacts, and
 * the room setup values. Admins change the setup, sensors and contacts elsewhere; here they are
 * read-only, with a lock hint for a family member.
 */
export class HmRoomPage extends LitElement {
  static override properties = {
    roomId: { attribute: false },
    state: { attribute: false },
    me: { attribute: false },
    errors: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
  };

  static override styles = [
    base,
    badges,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-4);
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
      }
      h2 {
        font-size: var(--hm-font-size-title);
        font-weight: 500;
        margin: 0;
      }
      .now {
        margin-left: auto;
        display: flex;
        align-items: baseline;
        gap: var(--hm-space-2);
      }
      .temperature {
        border: none;
        padding: 0;
        font-size: 24px;
        font-weight: 500;
        line-height: 1.2;
      }
      .line {
        flex-basis: 100%;
        margin: 0;
      }
      section,
      hm-room-valves,
      hm-room-choices,
      hm-room-sensors,
      hm-room-contacts {
        padding: var(--hm-space-3) var(--hm-space-4);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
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
      dl {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
        gap: var(--hm-space-3);
        margin: 0;
      }
      dt {
        font-size: var(--hm-font-size-small);
        color: var(--hm-text-secondary);
      }
      dd {
        margin: 0;
      }
    `,
  ];

  declare roomId: string;
  declare state: StateView | undefined;
  declare me: MeView;
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.roomId = "";
    this.state = undefined;
    this.me = { role: "family" };
    this.errors = new Map();
    this.language = "en";
    this.nowMs = 0;
  }

  private readonly quickChange = (): void => {
    emit(this, "hm-quick-change", { roomId: this.roomId });
  };

  private header(room: RoomView, state: StateView, t: Translate): TemplateResult {
    const line = roomLine(room, state, this.language, this.nowMs);
    return html`<div class="head">
      <a class="back" href=${routeHash({ tab: "rooms" })}>← ${t("panel.room.back")}</a>
      <h2 class="name">${room.name}</h2>
      <span class="badge ${line.badge}">${t(`panel.badge.${line.badge}`)}</span>
      <span class="now">
        <button
          type="button"
          class="temperature"
          title=${t("panel.card.change", { name: room.name })}
          @click=${this.quickChange}
        >
          ${formatTemperature(room.currentTemperature, this.language)}
        </button>
        <span class="target muted">
          ${t("panel.card.target", { target: formatTemperature(room.target, this.language) })}
        </span>
        <button type="button" class="change" @click=${this.quickChange}>
          ${t("panel.room.change")}
        </button>
      </span>
      <p class="line muted">
        ${[line.text, line.next].filter((part) => part !== undefined).join(" ")}
        ${line.origin === undefined ? nothing : html`<span class="origin">· ${line.origin}</span>`}
      </p>
    </div>`;
  }

  /** The room setup values; admins change them elsewhere. */
  private setup(room: RoomView, t: Translate): TemplateResult {
    const limits =
      room.limits === undefined
        ? t("panel.setup.none")
        : t("panel.setup.limits_value", {
            min: formatTemperature(room.limits.minC, this.language),
            max: formatTemperature(room.limits.maxC, this.language),
          });
    const longest =
      room.overrideMaxMs === undefined
        ? t("panel.setup.no_limit")
        : t("panel.setup.hours", { n: Math.round(room.overrideMaxMs / HOUR_MS) });
    const houseModes =
      room.houseModes === undefined ? DASH : t(`panel.setup.house_modes.${room.houseModes}`);
    return html`<section class="setup">
      <h3>
        <span>${t("panel.setup.title")}</span>
        ${
          this.me.role === "admin"
            ? nothing
            : html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.locked")}</span>`
        }
      </h3>
      <dl>
        <div>
          <dt>${t("panel.setup.limits")}</dt>
          <dd class="limits">${limits}</dd>
        </div>
        <div>
          <dt>${t("panel.setup.longest")}</dt>
          <dd class="longest">${longest}</dd>
        </div>
        <div>
          <dt>${t("panel.setup.house_modes")}</dt>
          <dd class="house-modes">${houseModes}</dd>
        </div>
      </dl>
    </section>`;
  }

  override render(): TemplateResult | typeof nothing {
    const state = this.state;
    const room = state?.rooms.find((candidate) => candidate.roomId === this.roomId);
    if (state === undefined || room === undefined) return nothing;
    const t = translator(this.language);
    const locked = this.me.role !== "admin";
    const valves = room.valveIds
      .map((id) => state.valves.find((valve) => valve.valveId === id))
      .filter((valve): valve is ValveView => valve !== undefined);
    return html`${this.header(room, state, t)}
      ${
        valves.length === 0
          ? nothing
          : html`<hm-room-valves
              .valves=${valves}
              .language=${this.language}
              .nowMs=${this.nowMs}
            ></hm-room-valves>`
      }
      <hm-room-choices
        .room=${room}
        .state=${state}
        .errors=${this.errors}
        .language=${this.language}
      ></hm-room-choices>
      ${
        room.sensors.length === 0
          ? nothing
          : html`<hm-room-sensors
              .sensors=${room.sensors}
              .temperature=${room.currentTemperature}
              .locked=${locked}
              .language=${this.language}
              .nowMs=${this.nowMs}
            ></hm-room-sensors>`
      }
      ${
        room.contacts.length === 0
          ? nothing
          : html`<hm-room-contacts
              .contacts=${room.contacts}
              .problems=${state.problems}
              .locked=${locked}
              .language=${this.language}
            ></hm-room-contacts>`
      }
      ${this.setup(room, t)}`;
  }
}

customElements.define("hm-room-page", HmRoomPage);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-page": HmRoomPage;
  }
}

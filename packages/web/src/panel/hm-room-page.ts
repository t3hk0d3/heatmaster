import type {
  ApiError,
  EntityView,
  MeView,
  RoomView,
  StateView,
  ValveView,
} from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature, problemText } from "../render.ts";
import "./hm-room-choices.ts";
import "./hm-room-setup.ts";
import "./hm-room-valves.ts";
import { emit } from "./panel-events.ts";
import { lineText, roomLine, worstProblem } from "./room-line.ts";
import { roomReason } from "./room-reason.ts";
import { routeHash } from "./router.ts";
import { roomSetupKey } from "./store.ts";
import type { ActionKey, Loaded } from "./store.ts";
import { badges, base } from "./theme.ts";

/**
 * One room's page, as everyone sees it: the header (name, temperature, target, status line and
 * the quick change), the valves, the everyday and window choices, then the room setup
 * (`hm-room-setup`: sensors, contacts and setup values), which admins change and a family member
 * sees locked.
 */
export class HmRoomPage extends LitElement {
  static override properties = {
    roomId: { attribute: false },
    state: { attribute: false },
    me: { attribute: false },
    errors: { attribute: false },
    entities: { attribute: false },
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
      .problem-text {
        color: var(--hm-text-danger);
      }
      .why .tap {
        display: inline-flex;
      }
      hm-room-valves,
      hm-room-choices {
        padding: var(--hm-space-3) var(--hm-space-4);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
      }
    `,
  ];

  declare roomId: string;
  declare state: StateView | undefined;
  declare me: MeView;
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  /** The store's entity lists, for the room setup's picker. */
  declare entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.roomId = "";
    this.state = undefined;
    this.me = { role: "family" };
    this.errors = new Map();
    this.entities = new Map();
    this.language = "en";
    this.nowMs = 0;
  }

  private readonly quickChange = (): void => {
    emit(this, "hm-quick-change", { roomId: this.roomId });
  };

  /** The link opens the list; with a key held the browser opens it somewhere else. */
  private readonly back = (event: MouseEvent): void => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    emit(this, "hm-back-to-rooms", {});
  };

  private header(room: RoomView, state: StateView, t: Translate): TemplateResult {
    const line = roomLine(room, state, this.language, this.nowMs);
    const worst = worstProblem(room, state);
    const why = roomReason(room, state, this, t);
    return html`<div class="head">
      <a class="back tap" href=${routeHash({ tab: "rooms" })} @click=${this.back}
        >← ${t("panel.room.back")}</a
      >
      <h2 class="name" data-page-title tabindex="-1">${room.name}</h2>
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
        ${
          line.target === undefined
            ? nothing
            : html`<span class="target muted">
                ${t("panel.card.target", { target: formatTemperature(line.target, this.language) })}
              </span>`
        }
        <button type="button" class="change" @click=${this.quickChange}>
          ${t("panel.room.change")}
        </button>
      </span>
      <p class="line muted">${lineText(line)}</p>
      ${
        why === undefined
          ? nothing
          : html`<p class="line why">
              ${why.text} <a class="tap" href=${routeHash(why.route)}>${t(why.link)}</a>
            </p>`
      }
      ${
        line.delivery === undefined
          ? nothing
          : html`<p class="line delivery muted">${line.delivery}</p>`
      }
      ${
        worst === undefined
          ? nothing
          : html`<p class="line problem-text">${problemText(worst, state, t)}</p>`
      }
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const state = this.state;
    const room = state?.rooms.find((candidate) => candidate.roomId === this.roomId);
    if (state === undefined || room === undefined) return nothing;
    const t = translator(this.language);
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
      <hm-room-setup
        .room=${room}
        .state=${state}
        .me=${this.me}
        .error=${this.errors.get(roomSetupKey(room.roomId))}
        .entities=${this.entities}
        .language=${this.language}
        .nowMs=${this.nowMs}
      ></hm-room-setup>`;
  }
}

customElements.define("hm-room-page", HmRoomPage);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-page": HmRoomPage;
  }
}

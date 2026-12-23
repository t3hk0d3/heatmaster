import type { MeView, ScheduleView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import "./hm-mini-week.ts";
import { SYNC_CHIP } from "./hm-room-valves.ts";
import { LOCK_ICON, OPTIONS_ICON } from "./icons.ts";
import { Menu } from "./menu.ts";
import { deepActive, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { ScheduleAction } from "./panel-events.ts";
import { routeHash } from "./router.ts";
import { summary } from "./schedule-form.ts";
import { weekOfSeason } from "./schedule-now.ts";
import { scheduleSync, waitingText } from "./schedule-sync.ts";
import type { ScheduleSync } from "./schedule-sync.ts";
import { base } from "./theme.ts";
import { weekOf } from "./week.ts";

const ACTION_TEXTS: Readonly<Record<"edit" | Exclude<ScheduleAction, "new">, TextKey>> = {
  edit: "panel.schedules.action.edit",
  rename: "panel.schedules.action.rename",
  duplicate: "panel.schedules.action.duplicate",
  assign: "panel.schedules.action.assign",
  default: "panel.schedules.action.default",
  delete: "panel.schedules.action.delete",
};

/**
 * The Schedules tab: every schedule with a week, the rooms that use it and whether their
 * valves are up to date. The week is the season's own one where the season in force has one, else the
 * default one. A family member sees the list; an admin also gets New schedule and each
 * row's menu, whose choices are reported as `hm-schedule-action`.
 */
export class HmSchedules extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    language: { attribute: false },
    menuFor: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      .toolbar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--hm-space-2);
      }
      .toolbar > :last-child:not(h2) {
        margin-left: auto;
      }
      .counts {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      h2 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
      }
      .schedule,
      .head {
        display: grid;
        grid-template-columns:
          minmax(0, 1.3fr) minmax(0, 1.3fr) minmax(0, 1.2fr) minmax(0, 1fr)
          44px;
        gap: var(--hm-space-3);
        align-items: start;
        padding: var(--hm-space-3);
      }
      .head {
        padding-block: 0;
      }
      .schedule {
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
      }
      .name {
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .title {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--hm-space-2);
      }
      .schedule > * {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      /* A column is narrower than the longest sync text in some widths and languages. */
      .sync .chip {
        display: inline-block;
        white-space: normal;
      }
      .waiting {
        display: block;
      }
      .actions {
        position: relative;
        justify-self: end;
      }
      .options {
        padding: var(--hm-space-1);
        line-height: 0;
      }
      .options svg {
        width: 18px;
        height: 18px;
        fill: currentColor;
      }
      .menu {
        position: absolute;
        right: 0;
        top: calc(100% + var(--hm-space-1));
        /* Over the messages of hm-app. */
        z-index: 25;
        width: max-content;
        min-width: 200px;
        max-width: calc(100vw - 2 * var(--hm-space-5));
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
        box-shadow: var(--hm-shadow);
        padding: var(--hm-space-1) 0;
        display: flex;
        flex-direction: column;
      }
      .menu button {
        border: none;
        border-radius: 0;
        text-align: left;
        padding: var(--hm-space-2) var(--hm-space-4);
      }
      .menu button:enabled:hover {
        background: var(--hm-surface-1);
      }
      .menu .why {
        padding: 0 var(--hm-space-4) var(--hm-space-1);
      }
      /* Cards a little past the phone: below this the columns are too narrow to read. */
      @media (max-width: 700px) {
        .head {
          display: none;
        }
        .schedule {
          grid-template-columns: minmax(0, 1fr) auto;
        }
        .schedule > * {
          grid-column: 1 / -1;
        }
        .schedule > .about {
          grid-column: 1;
          grid-row: 1;
        }
        .schedule > .actions {
          grid-column: 2;
          grid-row: 1;
        }
      }
    `,
  ];

  declare state: StateView | undefined;
  declare me: MeView;
  declare language: Language;
  /** The schedule whose row menu is open. */
  declare menuFor: string | undefined;
  /** The focused row is about to go away. */
  private rowLost = false;
  private readonly menu = new Menu(this, {
    isOpen: () => this.menuFor !== undefined,
    container: () => this.openActions() ?? undefined,
    button: () => this.openActions()?.querySelector<HTMLElement>(".options") ?? undefined,
    close: () => {
      this.menuFor = undefined;
    },
  });

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.language = "en";
    this.menuFor = undefined;
  }

  private openActions(): Element | null {
    return this.renderRoot.querySelector(".actions.open");
  }

  protected override willUpdate(): void {
    const ids = new Set(this.state?.schedules.map((schedule) => schedule.id));
    // A menu left open would open by itself when its schedule returns.
    if (this.menuFor !== undefined && !ids.has(this.menuFor)) this.menuFor = undefined;
    const active = deepActive(this.ownerDocument);
    const row = active?.getRootNode() === this.renderRoot ? active.closest(".schedule") : null;
    const id = row?.getAttribute("data-id");
    this.rowLost = typeof id === "string" && !ids.has(id);
  }

  protected override updated(): void {
    if (this.rowLost) takeLostFocus(this.renderRoot.querySelector<HTMLElement>("h2"));
    // A choice the state has since ruled out hands the focus back to the menu's button.
    if (deepActive(this.ownerDocument)?.matches(".menu button:disabled") === true) {
      takeLostFocus(this.openActions()?.querySelector<HTMLElement>(".options") ?? null);
    }
  }

  private act(action: ScheduleAction, scheduleId: string | undefined): void {
    this.menu.close();
    emit(this, "hm-schedule-action", { action, scheduleId });
  }

  private edit(scheduleId: string): void {
    this.menu.close();
    emit(this, "hm-navigate", { route: { tab: "schedule", scheduleId } });
  }

  private choice(
    action: keyof typeof ACTION_TEXTS,
    scheduleId: string,
    disabled: boolean,
    t: Translate,
  ): TemplateResult {
    return html`<button
      type="button"
      data-action=${action}
      ?disabled=${disabled}
      @click=${() => {
        if (action === "edit") this.edit(scheduleId);
        else this.act(action, scheduleId);
      }}
    >
      ${t(ACTION_TEXTS[action])}
    </button>`;
  }

  private rowMenu(schedule: ScheduleView, rooms: number, t: Translate): TemplateResult {
    const { id, name } = schedule;
    const open = this.menuFor === id;
    const isDefault = this.state?.defaultScheduleId === id;
    return html`<div class="actions ${open ? "open" : ""}">
      <button
        type="button"
        class="options"
        aria-label=${t("panel.schedules.menu", { name })}
        aria-expanded=${open ? "true" : "false"}
        @click=${() => {
          this.menuFor = open ? undefined : id;
        }}
      >
        ${OPTIONS_ICON}
      </button>
      ${
        open
          ? html`<div class="menu">
              ${this.choice("edit", id, false, t)} ${this.choice("rename", id, false, t)}
              ${this.choice("duplicate", id, false, t)} ${this.choice("assign", id, false, t)}
              ${this.choice("default", id, isDefault, t)}
              ${this.choice("delete", id, isDefault || rooms > 0, t)}
              ${
                isDefault
                  ? html`<span class="why muted">${t("panel.schedules.is_default")}</span>`
                  : nothing
              }
              ${
                rooms > 0
                  ? html`<span class="why muted"
                      >${t("panel.schedules.used_by", { n: rooms })}</span
                    >`
                  : nothing
              }
            </div>`
          : nothing
      }
    </div>`;
  }

  private sync(sync: ScheduleSync, t: Translate): TemplateResult {
    if (sync.rooms.length === 0) {
      return html`<span class="chip">${t("panel.schedules.unused")}</span>`;
    }
    if (sync.worst === undefined) {
      return html`<span class="muted">${t("panel.schedules.no_valves")}</span>`;
    }
    if (sync.waiting.length === 0) {
      return html`<span class="chip ok">${t("panel.schedules.up_to_date")}</span>`;
    }
    return html`<span class="chip ${SYNC_CHIP[sync.worst]}">
        ${t("panel.schedules.up_to_date_of", { m: sync.inSync, n: sync.valves })}
      </span>
      ${sync.waiting.map(
        (valve) => html`<span class="waiting muted">${waitingText(valve, t)}</span>`,
      )}`;
  }

  /** The week to draw; a season's own one is named. */
  private week({ document }: ScheduleView, state: StateView, t: Translate): TemplateResult {
    const shown = weekOfSeason(document, state);
    const own = shown === "default" ? undefined : document.seasons?.[shown];
    const raw = own === undefined || typeof own === "string" ? document.week : own;
    return html`<div class="week">
      <hm-mini-week .week=${weekOf(raw)} .language=${this.language}></hm-mini-week>
      ${
        shown === "default"
          ? nothing
          : html`<span class="which muted"
              >${t("panel.schedules.season_week", { season: t(`season.${shown}`) })}</span
            >`
      }
    </div>`;
  }

  private row(schedule: ScheduleView, state: StateView, t: Translate): TemplateResult {
    const sync = scheduleSync(state, schedule.id);
    return html`<li class="schedule" data-id=${schedule.id}>
      <div class="about">
        <div class="title">
          <a class="name tap" href=${routeHash({ tab: "schedule", scheduleId: schedule.id })}
            >${schedule.name}</a
          >
          ${
            state.defaultScheduleId === schedule.id
              ? html`<span class="default chip">${t("panel.schedules.default")}</span>`
              : nothing
          }
        </div>
        <div class="summary muted">${summary(schedule.document, this.language)}</div>
      </div>
      ${this.week(schedule, state, t)}
      <div class="rooms muted">
        ${
          sync.rooms.length === 0
            ? t("panel.schedules.no_rooms")
            : sync.rooms.map((room) => room.name).join(", ")
        }
      </div>
      <div class="sync">${this.sync(sync, t)}</div>
      ${this.me.role === "admin" ? this.rowMenu(schedule, sync.rooms.length, t) : nothing}
    </li>`;
  }

  /** How many schedules there are and how many rooms follow one, with the default's name. */
  private counts(state: StateView, t: Translate): string {
    const rooms = state.rooms.filter((room) => room.managed && room.scheduleId !== undefined);
    const byDefault = state.schedules.find((s) => s.id === state.defaultScheduleId);
    return [
      t("panel.schedules.count", { n: state.schedules.length }),
      t("panel.schedules.count_rooms", { n: rooms.length }),
      byDefault === undefined
        ? undefined
        : t("panel.schedules.count_default", { name: byDefault.name }),
    ]
      .filter((part) => part !== undefined)
      .join(" · ");
  }

  private list(state: StateView, t: Translate): TemplateResult {
    if (state.schedules.length === 0) {
      return html`<p class="note empty">${t("panel.schedules.empty")}</p>`;
    }
    return html`<div class="head muted" aria-hidden="true">
        <span>${t("panel.schedules.col.schedule")}</span>
        <span>${t("panel.schedules.col.week")}</span>
        <span>${t("panel.schedules.col.rooms")}</span>
        <span>${t("panel.schedules.col.valves")}</span>
      </div>
      <ul>
        ${repeat(
          state.schedules,
          (schedule) => schedule.id,
          (schedule) => this.row(schedule, state, t),
        )}
      </ul>`;
  }

  override render(): TemplateResult | typeof nothing {
    const state = this.state;
    if (state === undefined) return nothing;
    const t = translator(this.language);
    // An unreadable config names no schedule: that is not a house without one.
    const unreadable = state.configState === "unreadable";
    return html`<div class="toolbar">
        <h2 data-page-title tabindex="-1">${t("panel.schedules.title")}</h2>
        ${unreadable ? nothing : html`<span class="counts muted">${this.counts(state, t)}</span>`}
        ${
          this.me.role !== "admin"
            ? html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.admins_only")}</span>`
            : unreadable
              ? nothing
              : html`<button
                  type="button"
                  class="new"
                  @click=${() => {
                    this.act("new", undefined);
                  }}
                >
                  ${t("panel.schedules.new")}
                </button>`
        }
      </div>
      ${
        unreadable
          ? html`<p class="note unreadable">${t("panel.schedules.unreadable")}</p>`
          : this.list(state, t)
      }`;
  }
}

customElements.define("hm-schedules", HmSchedules);

declare global {
  interface HTMLElementTagNameMap {
    "hm-schedules": HmSchedules;
  }
}

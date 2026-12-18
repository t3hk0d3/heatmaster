import type { SyncState, ValveView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatAge } from "./age.ts";
import { base } from "./theme.ts";

/** Shown for a value the valve has not reported. */
const DASH = "–";

/** The chip colour of each sync state: good, waiting, or wrong; held and frozen stay plain. */
const SYNC_CHIP: Readonly<Record<SyncState, string>> = {
  in_sync: "ok",
  pending: "warning",
  unverified: "warning",
  not_holding: "error",
  held: "",
  frozen: "",
};

/**
 * A room's valves, one row each: name, model and firmware, battery, mode, what the valve says it
 * reads from (its own report, which is not proof that Heatmaster's feed arrives), when it was last
 * heard, and its sync state with the reason it is out of sync.
 */
export class HmRoomValves extends LitElement {
  static override properties = {
    valves: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: block;
      }
      h3 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0 0 var(--hm-space-2);
      }
      .row {
        display: grid;
        grid-template-columns:
          minmax(0, 1.5fr) 64px 56px minmax(0, 1fr) 88px
          minmax(0, 1.2fr);
        gap: var(--hm-space-2);
        align-items: start;
        padding: var(--hm-space-2) 0;
        border-bottom: 1px solid var(--hm-border);
      }
      .row.head {
        padding-top: 0;
      }
      .name {
        font-weight: 500;
      }
      .sync-reason {
        display: block;
      }
      .chip.ok {
        background: var(--hm-bg-success);
        color: var(--hm-text-success);
      }
      @media (max-width: 600px) {
        .row {
          grid-template-columns: 1fr 1fr;
        }
        .row.head {
          display: none;
        }
        .valve > :first-child {
          grid-column: 1 / -1;
        }
      }
    `,
  ];

  declare valves: readonly ValveView[];
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.valves = [];
    this.language = "en";
    this.nowMs = 0;
  }

  private row(valve: ValveView, t: Translate): TemplateResult {
    const about = [
      valve.modelId,
      valve.firmware === undefined
        ? undefined
        : t("panel.valves.firmware", { version: valve.firmware }),
    ].filter((part) => part !== undefined);
    const sync = valve.sync;
    return html`<div class="row valve">
      <div>
        <div class="name">${valve.name}</div>
        ${about.length === 0 ? nothing : html`<div class="model muted">${about.join(" · ")}</div>`}
      </div>
      <span class="battery muted"
        >${valve.battery === undefined ? DASH : t("panel.percent", { n: valve.battery })}</span
      >
      <span class="mode muted">${valve.mode === undefined ? DASH : t(`mode.${valve.mode}`)}</span>
      <span class="reads muted" title=${t("panel.valves.reads_hint")}
        >${t(`panel.valves.reads.${valve.reads ?? "unknown"}`)}</span
      >
      <span class="heard muted"
        >${valve.heardAt === undefined ? DASH : formatAge(valve.heardAt, this.nowMs, this.language)}</span
      >
      <div>
        ${
          sync === undefined
            ? html`<span class="sync muted">${DASH}</span>`
            : html`<span class="sync chip ${SYNC_CHIP[sync]}">${t(`sync.${sync}`)}</span>`
        }
        ${
          valve.syncReason === undefined
            ? nothing
            : html`<span class="sync-reason muted">${t(`sync_reason.${valve.syncReason}`)}</span>`
        }
      </div>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (this.valves.length === 0) return nothing;
    const t = translator(this.language);
    return html`<h3>${t("panel.valves.title")}</h3>
      <div class="row head muted">
        <span>${t("panel.valves.name")}</span>
        <span>${t("panel.valves.battery")}</span>
        <span>${t("panel.valves.mode")}</span>
        <span>${t("panel.valves.reads")}</span>
        <span>${t("panel.valves.heard")}</span>
        <span>${t("panel.valves.sync")}</span>
      </div>
      ${this.valves.map((valve) => this.row(valve, t))}`;
  }
}

customElements.define("hm-room-valves", HmRoomValves);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-valves": HmRoomValves;
  }
}

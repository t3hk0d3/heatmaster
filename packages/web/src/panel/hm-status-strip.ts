import type { HeatNetworkView, HouseView, SeasonView, StateView } from "@heatmaster/core";
import { LitElement, css, html } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { homeThrough } from "./house-notes.ts";
import { routeHash } from "./router.ts";
import { base } from "./theme.ts";

type Block = Readonly<{
  name: string;
  title: string;
  value: string;
  detail: string;
  /** The page about it. */
  href?: string;
}>;

function seasonBlock(season: SeasonView | undefined, t: Translate): Block {
  const title = t("panel.strip.season");
  if (season === undefined) return { name: "season", title, value: t("unknown"), detail: "" };
  return {
    name: "season",
    title,
    value: `${t(`season.${season.season}`)} · ${t(season.forced ? "panel.strip.forced" : "panel.strip.auto")}`,
    detail: t(season.heatingAllowed ? "panel.strip.heating_allowed" : "panel.strip.heating_off"),
  };
}

/** Why the house is in its mode. A pause comes before the forced mode that it interrupts. */
function houseDetail(house: HouseView, nowMs: number, t: Translate): string {
  if (house.reason === "near_home") return t("panel.strip.near_home");
  if (!house.forced || house.forcedRule === undefined) return t(`house.reason.${house.reason}`);
  const byPresence = house.forcedRule === "change";
  // As `lastsUntil` says it in full.
  const through = byPresence && house.mode === "home" ? homeThrough(house, nowMs) : undefined;
  if (through !== undefined) {
    const { kind } = through;
    return t(`panel.strip.forced_rule.${kind === "after" ? "vacation_home" : kind}`);
  }
  // Without trackers nobody is seen to come or go.
  return t(`panel.strip.forced_rule.${byPresence && house.tracked ? "change" : "cleared"}`);
}

function houseBlock(house: HouseView | undefined, nowMs: number, t: Translate): Block {
  const title = t("panel.strip.house");
  if (house === undefined) return { name: "house", title, value: t("unknown"), detail: "" };
  return {
    name: "house",
    title,
    value: t(`house.mode.${house.mode}`),
    detail: houseDetail(house, nowMs, t),
  };
}

function networkName(network: HeatNetworkView, t: Translate): string {
  return network.implicit ? t("heat.house") : network.name;
}

/** Heat is wanted while any network is on; the detail names those networks. */
function demandBlock(networks: readonly HeatNetworkView[] | undefined, t: Translate): Block {
  const title = t("panel.strip.demand");
  if (networks === undefined) return { name: "demand", title, value: t("unknown"), detail: "" };
  const on = networks.filter((network) => network.on);
  return {
    name: "demand",
    title,
    value: t(on.length > 0 ? "heat.on" : "heat.off"),
    detail:
      on.length === 0
        ? ""
        : t("panel.strip.networks_on", { names: on.map((n) => networkName(n, t)).join(", ") }),
  };
}

/** The outputs as Home Assistant reports them, and how many networks are armed. */
function outputBlock(networks: readonly HeatNetworkView[] | undefined, t: Translate): Block {
  const title = t("panel.strip.output");
  if (networks === undefined) return { name: "output", title, value: t("unknown"), detail: "" };
  if (networks.length === 0) {
    return { name: "output", title, value: t("panel.strip.no_networks"), detail: "" };
  }
  const outputs = networks.flatMap((network) => network.outputs);
  const count = (state: "on" | "off"): number =>
    outputs.filter((output) => output.entityState === state).length;
  const armed = networks.filter((network) => network.armed).length;
  return {
    name: "output",
    title,
    value: t("panel.strip.outputs", { on: count("on"), off: count("off") }),
    detail: t("panel.strip.armed", { armed, dry: networks.length - armed }),
  };
}

/**
 * The house at a glance, on every tab: season, house mode, heat demand and the heat outputs. The
 * blocks of the season and the house mode link to their tab; the others are plain text until theirs
 * exists (R7).
 */
export class HmStatusStrip extends LitElement {
  static override properties = {
    state: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
        gap: var(--hm-space-3);
      }
      .block {
        background: var(--hm-surface-1);
        border-radius: var(--hm-radius);
        padding: var(--hm-space-2) var(--hm-space-3);
      }
      a.block {
        color: inherit;
        text-decoration: none;
      }
      a.block:hover {
        box-shadow: inset 0 0 0 1px var(--hm-border-control);
      }
      .value {
        font-weight: 500;
        font-size: 15px;
      }
    `,
  ];

  declare state: StateView | undefined;
  declare language: Language;
  declare nowMs: number;

  constructor() {
    super();
    this.state = undefined;
    this.language = "en";
    this.nowMs = 0;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const state = this.state;
    const href = routeHash({ tab: "seasons" });
    const blocks: readonly Block[] = [
      { ...seasonBlock(state?.season, t), href },
      { ...houseBlock(state?.houseMode, this.nowMs, t), href },
      demandBlock(state?.heatNetworks, t),
      outputBlock(state?.heatNetworks, t),
    ];
    return html`${blocks.map((block) => {
      const text = html`<div class="muted">${block.title}</div>
        <div class="value">${block.value}</div>
        <div class="muted">${block.detail}</div>`;
      return block.href === undefined
        ? html`<section class="block ${block.name}" aria-label=${block.title}>${text}</section>`
        : html`<a class="block ${block.name}" href=${block.href}>${text}</a>`;
    })}`;
  }
}

customElements.define("hm-status-strip", HmStatusStrip);

declare global {
  interface HTMLElementTagNameMap {
    "hm-status-strip": HmStatusStrip;
  }
}

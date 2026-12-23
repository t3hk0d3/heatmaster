import type { Presets, ScheduleView, StateView } from "@heatmaster/core";
import { css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { PRESET_NAMES } from "./config-form.ts";
import { LOCK_ICON } from "./icons.ts";
import { routeHash } from "./router.ts";
import { SEASONS } from "./schedule-form.ts";
import type { ScheduleForm } from "./schedule-form.ts";
import { inForceText } from "./schedule-now.ts";
import type { ScheduleSync } from "./schedule-sync.ts";

/** The head of a schedule's page: what the schedule is, who uses it and what runs now. */
export const headStyles = css`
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
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: var(--hm-space-2);
    margin-left: auto;
  }
  @media (max-width: 600px) {
    .presets {
      margin-left: 0;
    }
  }
  .chip.preset::before {
    content: "";
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: var(--hm-space-1);
    border-radius: 2px;
    background: var(--preset);
  }
  .in-force,
  .behind,
  .own-presets {
    flex-basis: 100%;
    margin: 0;
    overflow-wrap: anywhere;
  }
`;

/** Boost is no choice for a new point (S4), so it is named only where a week has it. */
function usesBoost(form: ScheduleForm): boolean {
  const weeks = [form.week, ...SEASONS.map((season) => form.seasons[season].week ?? [])];
  return weeks.some((week) =>
    week.some((block) => block.points.some((point) => point.preset === "boost")),
  );
}

function presetText(name: keyof Presets, presets: Presets, language: Language): string {
  return `${translator(language)(`panel.preset.${name}`)} ${formatTemperature(presets[name], language)}`;
}

/** The rooms on the schedule whose presets differ from the house's, with the values that do. */
function ownPresets(
  scheduleId: string,
  state: StateView,
  language: Language,
  t: Translate,
): readonly TemplateResult[] {
  const house = state.presets;
  if (house === undefined) return [];
  return state.rooms.flatMap(({ name: room, scheduleId: on, presets }) => {
    if (on !== scheduleId || presets === undefined) return [];
    const own = PRESET_NAMES.filter((name) => presets[name] !== house[name]);
    if (own.length === 0) return [];
    const values = own.map((name) => presetText(name, presets, language)).join(", ");
    return [
      html`<p class="own-presets muted">
        ${t("panel.schedule.own_presets", { room, presets: values })}
      </p>`,
    ];
  });
}

/** `sync`: undefined while the state cannot tell of the schedule as it was saved last (S10). */
export function scheduleHead(
  { id, name, document }: ScheduleView,
  form: ScheduleForm,
  state: StateView,
  sync: ScheduleSync | undefined,
  locked: boolean,
  language: Language,
): TemplateResult {
  const t = translator(language);
  const { presets } = state;
  const rooms = state.rooms.filter((room) => room.scheduleId === id).length;
  const inForce = inForceText(document, state, language);
  return html`<div class="head">
    <a class="back tap" href=${routeHash({ tab: "schedules" })}>← ${t("panel.schedules.back")}</a>
    <h2 data-page-title tabindex="-1">${name}</h2>
    <span class="used-by muted">${t("panel.schedules.used_by", { n: rooms })}</span>
    ${locked ? html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.locked")}</span>` : nothing}
    ${
      presets === undefined
        ? nothing
        : html`<span class="presets">
            ${PRESET_NAMES.filter((preset) => preset !== "boost" || usesBoost(form)).map(
              (preset) =>
                html`<span class="chip preset" style="--preset: var(--hm-preset-${preset})"
                  >${presetText(preset, presets, language)}</span
                >`,
            )}
          </span>`
    }
    ${inForce === undefined ? nothing : html`<p class="in-force muted">${inForce}</p>`}
    ${
      sync === undefined || sync.waiting.length === 0
        ? nothing
        : html`<p class="behind muted">
            ${t("panel.schedules.up_to_date_of", { m: sync.inSync, n: sync.valves })}
          </p>`
    }
    ${ownPresets(id, state, language, t)}
  </div>`;
}

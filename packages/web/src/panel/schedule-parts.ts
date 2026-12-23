import type { AbsenceMode, Season, Weekday } from "@heatmaster/core";
import { css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import type { FieldConflict } from "./draft-outcome.ts";
import type { PlacedRefusal } from "./config-form.ts";
import { conflictNote } from "./form-parts.ts";
import { blockText } from "./hm-mini-week.ts";
import type { ScheduleField } from "./schedule-edit.ts";
import { ABSENCE_MODES, SEASONS, houseModeValue } from "./schedule-form.ts";
import type { ScheduleForm, SeasonForm } from "./schedule-form.ts";
import { daysText } from "./week.ts";
import type { DraftWeek } from "./week.ts";

type Conflict = FieldConflict<ScheduleForm, ScheduleField, Weekday>;

/*
 * What a schedule's page shows of the parts of the schedule: what a season does, and the reasons of
 * a refusal and the questions of a conflict under the name of the part they are about.
 */

export const partStyles = css`
  .season,
  .season label {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--hm-space-2);
  }
  .copy {
    margin-left: auto;
  }
  .part {
    overflow-wrap: anywhere;
  }
  .part-title {
    font-weight: 500;
  }
  .conflict hm-mini-week {
    margin-bottom: var(--hm-space-2);
    padding: var(--hm-space-2);
    border-radius: var(--hm-radius);
    background: var(--hm-surface-2);
  }
`;

/** The parts that a refusal or a conflict can be about, in the page's order. */
const PART_TITLES: Readonly<Record<ScheduleField | "name", TextKey>> = {
  name: "panel.schedule.part.name",
  week: "panel.schedule.part.week",
  winter: "season.winter",
  autumn_spring: "season.autumn_spring",
  summer: "season.summer",
  away: "house.mode.away",
  vacation: "house.mode.vacation",
  child_lock: "panel.choice.child_lock",
};

const PARTS = Object.keys(PART_TITLES) as readonly (ScheduleField | "name")[];
/** The names of the parts in one line, in the page's order. */
export const partNames = (parts: readonly ScheduleField[], t: Translate): string =>
  PARTS.filter((part) => part !== "name" && parts.includes(part))
    .map((part) => t(PART_TITLES[part]))
    .join(", ");

/** The parts that `hm-schedule-house` has controls for. */
export const HOUSE_PARTS: readonly (ScheduleField | "name")[] = ["away", "vacation", "child_lock"];
/** The other parts, which the page shows with the week. */
export const WEEK_PARTS = PARTS.filter((part) => !HOUSE_PARTS.includes(part));

const SEASON_KINDS: readonly SeasonForm["kind"][] = ["week", "default", "off"];

const isSeason = (value: string): value is Season => (SEASONS as readonly string[]).includes(value);

const isAbsenceMode = (value: string): value is AbsenceMode =>
  (ABSENCE_MODES as readonly string[]).includes(value);

/** What the chosen season does, with what follows from it; `admin`: who sees what can be done. */
export function seasonControls(
  season: Season,
  kind: SeasonForm["kind"],
  may: Readonly<{ admin: boolean; locked: boolean }>,
  act: Readonly<{ choose: (kind: SeasonForm["kind"]) => void; copyDefault: () => void }>,
  t: Translate,
): TemplateResult {
  const onChange = ({ target }: Event): void => {
    if (!(target instanceof HTMLSelectElement)) return;
    const chosen = SEASON_KINDS.find((candidate) => candidate === target.value);
    if (chosen !== undefined) act.choose(chosen);
  };
  return html`<div class="season">
      <label>
        ${t("panel.schedule.in_season", { season: t(`season.${season}`) })}
        <select class="season" ?disabled=${may.locked} @change=${onChange}>
          ${SEASON_KINDS.map(
            (option) =>
              html`<option value=${option} .selected=${option === kind}>
                ${t(`panel.schedule.season.${option}`)}
              </option>`,
          )}
        </select>
      </label>
      ${
        kind === "week" && may.admin
          ? html`<button
              type="button"
              class="copy"
              ?disabled=${may.locked}
              @click=${act.copyDefault}
            >
              ${t("panel.schedule.copy_default")}
            </button>`
          : nothing
      }
    </div>
    ${
      season === "summer" && kind !== "off"
        ? html`<p class="summer-note muted">${t("panel.schedule.summer_heats")}</p>`
        : nothing
    }
    ${
      kind === "default" && may.admin
        ? html`<p class="default-note muted">${t("panel.schedule.shows_default")}</p>`
        : nothing
    }`;
}

/** Someone else's setting of a part in words, with the days asked about of a week as a picture. */
function theirsOf(
  { field: part, theirs: form, parts: days }: Conflict,
  language: Language,
): Readonly<{ value: string; week: DraftWeek | undefined }> {
  const t = translator(language);
  const weekValue = (all: DraftWeek, kind?: string) => {
    const week =
      days.length === 0
        ? all
        : all
            .map((block) => ({ ...block, days: block.days.filter((day) => days.includes(day)) }))
            .filter((block) => block.days.length > 0);
    const plans = week.map((block) => blockText(block, language));
    return { value: [...(kind === undefined ? [] : [`${kind}.`]), ...plans].join(" "), week };
  };
  if (part === "week") return weekValue(form.week);
  if (isAbsenceMode(part)) {
    return { value: houseModeValue(form.houseModes[part], language), week: undefined };
  }
  if (!isSeason(part)) {
    const { childLock } = form;
    const value = t(
      childLock === "house"
        ? "panel.schedule.child_lock.house"
        : `panel.choice.child_lock.${childLock}`,
    );
    return { value, week: undefined };
  }
  const { kind, week } = form.seasons[part];
  const setting = t(`panel.schedule.season.${kind}`);
  if (kind !== "week" || week === undefined) return { value: setting, week: undefined };
  return weekValue(week, days.length === 0 ? setting : undefined);
}

/**
 * Each of `parts` that a refusal names or that waits for an answer, with its reasons and question,
 * for the slot of its name.
 */
export function partNotes(
  placed: PlacedRefusal<ScheduleField | "name"> | undefined,
  conflict: readonly Conflict[],
  answer: Readonly<{
    useTheirs: (part: ScheduleField) => void;
    keepMine: (part: ScheduleField) => void;
  }>,
  language: Language,
  parts: readonly (ScheduleField | "name")[] = PARTS,
): readonly TemplateResult[] {
  const t = translator(language);
  const question = (asked: Conflict, title: string): TemplateResult => {
    const { field, parts: days } = asked;
    const { value, week } = theirsOf(asked, language);
    const what = days.length === 0 ? title : `${title}, ${daysText(days, language)}`;
    return conflictNote(
      { field, title, what, value },
      {
        useTheirs: () => {
          answer.useTheirs(field);
        },
        keepMine: () => {
          answer.keepMine(field);
        },
      },
      t,
      week === undefined
        ? nothing
        : // Its words are in the note already.
          html`<hm-mini-week
            aria-hidden="true"
            .week=${week}
            .language=${language}
          ></hm-mini-week>`,
    );
  };
  return parts.flatMap((part) => {
    const lines = placed?.fields.get(part) ?? [];
    const asked = conflict.find((item) => item.field === part);
    if (lines.length === 0 && asked === undefined) return [];
    const title = t(PART_TITLES[part]);
    return [
      html`<div class="part" data-part=${part} slot=${part}>
        <span class="part-title">${title}</span>
        ${
          lines.length === 0
            ? nothing
            : html`<div class="field-error" role="alert">
                ${lines.map((line) => html`<div>${line}</div>`)}
              </div>`
        }
        ${asked === undefined ? nothing : question(asked, title)}
      </div>`,
    ];
  });
}

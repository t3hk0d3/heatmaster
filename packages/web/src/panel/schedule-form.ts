import type {
  AbsenceMode,
  ChildLockPolicy,
  PresetName,
  RawSchedule,
  RawScheduleHouseModes,
  RawScheduleSeasons,
  Season,
} from "@heatmaster/core";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { PRESET_NAMES, isRecord } from "./config-form.ts";
import type { RawDocument } from "./config-form.ts";
import { sameWeek, typedDegrees, weekOf } from "./week.ts";
import type { DraftWeek } from "./week.ts";

/** A season's setting; `week` stays in the draft while another kind is chosen. */
export type SeasonForm = Readonly<{
  kind: "default" | "off" | "week";
  week: DraftWeek | undefined;
}>;

/** A house-mode setting; `preset` belongs to the kind `preset`, the typed `text` to `celsius`. */
export type HouseModeForm = Readonly<{
  kind: "follow" | "ignore" | "preset" | "celsius";
  preset: PresetName | undefined;
  text: string;
}>;

export type ScheduleForm = Readonly<{
  week: DraftWeek;
  seasons: Readonly<Record<Season, SeasonForm>>;
  houseModes: Readonly<Record<AbsenceMode, HouseModeForm>>;
  childLock: ChildLockPolicy | "house";
}>;

// The page may import only types from the core, so its lists and limits are repeated here.
export const SEASONS: readonly Season[] = ["winter", "autumn_spring", "summer"];
export const ABSENCE_MODES: readonly AbsenceMode[] = ["away", "vacation"];
export const CHILD_LOCKS: readonly ChildLockPolicy[] = ["off", "always", "when_away"];
const MAX_ID_LENGTH = 32;

export const isSeason = (value: string): value is Season =>
  (SEASONS as readonly string[]).includes(value);
export const isAbsenceMode = (value: string): value is AbsenceMode =>
  (ABSENCE_MODES as readonly string[]).includes(value);

const VIEWS: Readonly<Record<"presets" | "advanced", TextKey>> = {
  presets: "panel.schedule.view.presets",
  advanced: "panel.schedule.view.advanced",
};

/** What a season the document does not set does. */
export const seasonDefault = (season: Season): "default" | "off" =>
  season === "summer" ? "off" : "default";

function seasonForm(season: Season, seasons: RawScheduleSeasons): SeasonForm {
  const raw = seasons[season] ?? seasonDefault(season);
  return typeof raw === "string"
    ? { kind: raw, week: undefined }
    : { kind: "week", week: weekOf(raw) };
}

function houseModeForm(raw: RawScheduleHouseModes[AbsenceMode]): HouseModeForm {
  if (typeof raw === "number") return { kind: "celsius", preset: undefined, text: String(raw) };
  if (raw === undefined || raw === "follow") return { kind: "follow", preset: undefined, text: "" };
  if (raw === "ignore") return { kind: "ignore", preset: undefined, text: "" };
  return { kind: "preset", preset: raw, text: "" };
}

export function scheduleForm(document: RawSchedule): ScheduleForm {
  const seasons = document.seasons ?? {};
  const houseModes = document.house_modes ?? {};
  return {
    week: weekOf(document.week),
    seasons: {
      winter: seasonForm("winter", seasons),
      autumn_spring: seasonForm("autumn_spring", seasons),
      summer: seasonForm("summer", seasons),
    },
    houseModes: {
      away: houseModeForm(houseModes.away),
      vacation: houseModeForm(houseModes.vacation),
    },
    childLock: document.child_lock ?? "house",
  };
}

function sameSeason(a: SeasonForm, b: SeasonForm): boolean {
  if (a.kind !== b.kind) return false;
  if (a.week === undefined || b.week === undefined) return a.week === b.week;
  return sameWeek(a.week, b.week);
}

function sameHouseMode(a: HouseModeForm, b: HouseModeForm): boolean {
  return a.kind === b.kind && a.preset === b.preset && a.text === b.text;
}

/** Compares the forms whole: block structure, hidden weeks and typed texts included. */
export function sameForm(a: ScheduleForm, b: ScheduleForm): boolean {
  return (
    sameWeek(a.week, b.week) &&
    SEASONS.every((season) => sameSeason(a.seasons[season], b.seasons[season])) &&
    ABSENCE_MODES.every((mode) => sameHouseMode(a.houseModes[mode], b.houseModes[mode])) &&
    a.childLock === b.childLock
  );
}

/**
 * What a draft holds beyond the form of its base when there is nothing to save: a season's week
 * hidden behind another setting, or days grouped otherwise that are equal, which a save joins (S2).
 */
export function heldParts(
  base: ScheduleForm,
  draft: ScheduleForm,
): readonly ("hidden_week" | "equal_days")[] {
  const seasons = SEASONS.map((season) => [base.seasons[season], draft.seasons[season]] as const);
  const hidden = seasons.some(([, { kind, week }]) => kind !== "week" && week !== undefined);
  const regrouped =
    !sameWeek(base.week, draft.week) ||
    seasons.some(([from, to]) => to.kind === "week" && !sameSeason(from, to));
  return [
    ...(hidden ? ["hidden_week" as const] : []),
    ...(regrouped ? ["equal_days" as const] : []),
  ];
}

/** The default week and the seasons' own weeks. */
function weeksOf(document: RawSchedule): readonly DraftWeek[] {
  const own = SEASONS.flatMap((season) => {
    const raw = document.seasons?.[season];
    return raw === undefined || typeof raw === "string" ? [] : [weekOf(raw)];
  });
  return [weekOf(document.week), ...own];
}

/** A schedule with any free temperature in a week opens in Advanced. */
export function openingView(document: RawSchedule): "presets" | "advanced" {
  const free = weeksOf(document).some((week) =>
    week.some((block) => block.points.some((point) => point.temperature !== undefined)),
  );
  return free ? "advanced" : "presets";
}

/** What a schedule does in a house mode, in words. */
export function houseModeValue(form: HouseModeForm, language: Language): string {
  const t = translator(language);
  if (form.kind === "follow" || form.kind === "ignore") {
    return t(`panel.schedule.house_mode.${form.kind}`);
  }
  return form.preset === undefined
    ? formatTemperature(Number(form.text), language)
    : t(`panel.preset.${form.preset}`);
}

/** The target a house mode of the config document sets; undefined when it holds none. */
export function houseTarget(
  config: RawDocument | undefined,
  mode: AbsenceMode,
): number | PresetName | undefined {
  const settings = config?.settings;
  const modes = isRecord(settings) ? settings.house_modes : undefined;
  const own = isRecord(modes) ? modes[mode] : undefined;
  const target = isRecord(own) ? own.target : undefined;
  return typeof target === "number" ? target : PRESET_NAMES.find((name) => name === target);
}

/** The child lock that the config document sets for the house; undefined when it holds none. */
export function houseLock(config: RawDocument | undefined): ChildLockPolicy | undefined {
  const settings = config?.settings;
  const lock = isRecord(settings) ? settings.child_lock : undefined;
  return CHILD_LOCKS.find((policy) => policy === lock);
}

/** Why the setting's temperature cannot be saved; undefined when it can, or has none. */
export function degreesProblem({ kind, text }: HouseModeForm, t: Translate): string | undefined {
  if (kind !== "celsius" || typedDegrees(text) !== undefined) return undefined;
  return text === "" ? t("panel.schedule.house.needed") : t("panel.point.not_degrees");
}

/**
 * The first reason that keeps a form's house modes from being saved, with the mode's name.
 * `typing`: the mode whose temperature is being typed; that it is wrong is not said yet, only that
 * it is missing.
 */
export function houseModesProblem(
  form: ScheduleForm | undefined,
  t: Translate,
  typing?: AbsenceMode,
): string | undefined {
  if (form === undefined) return undefined;
  for (const mode of ABSENCE_MODES) {
    const setting = form.houseModes[mode];
    const reason = degreesProblem(setting, t);
    if (reason === undefined || (mode === typing && setting.text !== "")) continue;
    return t("panel.schedule.summary.house_mode", {
      mode: t(`house.mode.${mode}`),
      value: reason,
    });
  }
  return undefined;
}

function houseModeText(
  mode: AbsenceMode,
  form: HouseModeForm,
  language: Language,
  t: Translate,
): string | undefined {
  const name = t(`house.mode.${mode}`);
  if (form.kind === "follow") return undefined;
  if (form.kind === "ignore") return t("panel.schedule.summary.ignores", { mode: name });
  return t("panel.schedule.summary.house_mode", {
    mode: name,
    value: houseModeValue(form, language),
  });
}

/** A season that differs from its default; undefined for one left at it. */
function seasonText(season: Season, form: SeasonForm, t: Translate): string | undefined {
  if (form.kind === seasonDefault(season)) return undefined;
  const key: Readonly<Record<SeasonForm["kind"], TextKey>> = {
    week: "panel.schedule.summary.own_week",
    off: "panel.schedule.summary.season_off",
    // Only Summer is off by default, so only there does the default week differ.
    default: "panel.schedule.summary.heats_in_summer",
  };
  return t(key[form.kind], { season: t(`season.${season}`) });
}

/** One line about a schedule: its view and points, then what differs from the default. */
export function summary(document: RawSchedule, language: Language): string {
  const t = translator(language);
  const form = scheduleForm(document);
  const points = Math.max(
    ...weeksOf(document).flatMap((week) => week.map((block) => block.points.length)),
  );
  return [
    t(VIEWS[openingView(document)]),
    t("panel.schedule.summary.points", { n: points }),
    ...SEASONS.map((season) => seasonText(season, form.seasons[season], t)),
    ...ABSENCE_MODES.map((mode) => houseModeText(mode, form.houseModes[mode], language, t)),
    form.childLock === "house"
      ? undefined
      : t(`panel.schedule.summary.child_lock.${form.childLock}`),
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

/** An id ending in `-<digits>` is reserved: Home Assistant numbers labels that way. */
function unreserved(id: string): string {
  let out = id;
  while (/.-[0-9]+$/.test(out)) out = out.replace(/-([0-9]+)$/, "$1");
  return out;
}

const trimmed = (id: string): string => id.replace(/^-+|-+$/g, "");

/** `b` for 2, `z` for 26, then `aa`. */
function letters(n: number): string {
  const before = n > 26 ? letters(Math.floor((n - 1) / 26)) : "";
  return before + String.fromCharCode("a".charCodeAt(0) + ((n - 1) % 26));
}

/** A free id for a new schedule; `-` and `_` count as the same, as in HA's labels. */
export function newScheduleId(name: string, taken: readonly string[]): string {
  const labelId = (id: string): string => id.replaceAll("-", "_");
  const used = new Set(taken.map(labelId));
  const slug = trimmed(
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, MAX_ID_LENGTH),
  );
  const base = unreserved(slug) || "schedule";
  let id = base;
  for (let n = 2; used.has(labelId(id)); n++) {
    const suffix = `-${letters(n)}`;
    id = trimmed(base.slice(0, MAX_ID_LENGTH - suffix.length)) + suffix;
  }
  return id;
}

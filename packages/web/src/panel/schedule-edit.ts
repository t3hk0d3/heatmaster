import type { AbsenceMode, ApiError, RawSchedule, Season, Weekday } from "@heatmaster/core";
import type { Translate } from "../i18n.ts";
import { houseValue, isRecord, listOf, placeIssues, sameValue, typed } from "./config-form.ts";
import type { ConfigEdit, Followed, PlacedRefusal, RawDocument } from "./config-form.ts";
import { SEASONS, isAbsenceMode, isSeason, seasonDefault } from "./schedule-form.ts";
import type { HouseModeForm, ScheduleForm, SeasonForm } from "./schedule-form.ts";
import { WEEKDAYS, dayPlan, takeDays, weekOf, weekToRaw } from "./week.ts";
import type { DraftWeek } from "./week.ts";

/** A part of a schedule's form: each is saved, compared and refused on its own. */
export type ScheduleField = "week" | Season | AbsenceMode | "child_lock";

/** Each field's keys inside the schedule. */
const FIELD_PATHS: Readonly<Record<ScheduleField, readonly [string] | readonly [string, string]>> =
  {
    week: ["week"],
    winter: ["seasons", "winter"],
    autumn_spring: ["seasons", "autumn_spring"],
    summer: ["seasons", "summer"],
    away: ["house_modes", "away"],
    vacation: ["house_modes", "vacation"],
    child_lock: ["child_lock"],
  };

const FIELDS = Object.keys(FIELD_PATHS) as readonly ScheduleField[];

/** The schedule in the document; undefined when it holds none with this id. */
export function scheduleIn(config: RawDocument, id: string): RawSchedule | undefined {
  return listOf(config.schedules).find((item) => item.id === id) as RawSchedule | undefined;
}

/** The schedule the room is on: its entry's own, else the default. */
export function roomSchedule(config: RawDocument, roomId: string): string | undefined {
  const entry = isRecord(config.rooms) ? config.rooms[roomId] : undefined;
  const id = (isRecord(entry) ? entry.schedule : undefined) ?? config.default_schedule;
  return typeof id === "string" ? id : undefined;
}

/** The ids of the room entries that name the schedule themselves, areas that are no room too. */
export function entriesOn(config: RawDocument, id: string): readonly string[] {
  return Object.entries(isRecord(config.rooms) ? config.rooms : {})
    .filter(([, entry]) => isRecord(entry) && entry.schedule === id)
    .map(([roomId]) => roomId);
}

function rawSeason(season: Season, { kind, week }: SeasonForm): unknown {
  if (kind !== "week") return kind === seasonDefault(season) ? undefined : kind;
  if (week === undefined) throw new Error("a season with its own week holds that week");
  return weekToRaw(week);
}

function rawHouseMode({ kind, preset, text }: HouseModeForm): number | string | undefined {
  const values: Readonly<Record<HouseModeForm["kind"], number | string | undefined>> = {
    follow: undefined,
    ignore: "ignore",
    preset,
    celsius: typed(text),
  };
  return values[kind];
}

/** The field's raw value; undefined: the key is left out, which means the field's default. */
function rawField(form: ScheduleForm, field: ScheduleField): unknown {
  if (isSeason(field)) return rawSeason(field, form.seasons[field]);
  if (isAbsenceMode(field)) return rawHouseMode(form.houseModes[field]);
  if (field === "week") return weekToRaw(form.week);
  return form.childLock === "house" ? undefined : form.childLock;
}

/** The fields whose saved values differ between two forms. */
export function scheduleFields(from: ScheduleForm, to: ScheduleForm): readonly ScheduleField[] {
  return FIELDS.filter((field) => !sameValue(rawField(from, field), rawField(to, field)));
}

/** `form` with one field as `theirs` has it, or only the named days of its week. */
export function takeScheduleField(
  form: ScheduleForm,
  theirs: ScheduleForm,
  field: ScheduleField,
  days: readonly Weekday[] = [],
): ScheduleForm {
  const week = (own: DraftWeek | undefined, other: DraftWeek): DraftWeek =>
    own === undefined || days.length === 0 ? other : takeDays(own, other, days);
  if (isSeason(field)) {
    const season = theirs.seasons[field];
    const taken: SeasonForm =
      season.week === undefined
        ? season
        : { kind: season.kind, week: week(form.seasons[field].week, season.week) };
    return { ...form, seasons: { ...form.seasons, [field]: taken } };
  }
  if (isAbsenceMode(field)) {
    return { ...form, houseModes: { ...form.houseModes, [field]: theirs.houseModes[field] } };
  }
  return field === "week"
    ? { ...form, week: week(form.week, theirs.week) }
    : { ...form, childLock: theirs.childLock };
}

/** The week a form follows in a season, its own or the default one; undefined: heating off. */
function seasonWeek(form: ScheduleForm, season: Season): DraftWeek | undefined {
  const { kind, week } = form.seasons[season];
  if (kind === "off") return undefined;
  return kind === "week" ? week : form.week;
}

/** Two weeks are compared day by day, any other field as a whole. */
export function scheduleParts(
  field: ScheduleField,
  a: ScheduleForm,
  b: ScheduleForm,
): readonly Weekday[] {
  const drawn =
    field === "week" ||
    (isSeason(field) && [a, b].every(({ seasons }) => seasons[field].kind === "week"));
  return drawn ? WEEKDAYS : [];
}

/** What the form holds for one day of a week, or for a field as a whole. */
export function schedulePartValue(
  form: ScheduleForm,
  field: ScheduleField,
  day: Weekday | undefined,
): unknown {
  if (day === undefined) return rawField(form, field);
  return dayPlan(isSeason(field) ? seasonWeek(form, field) : form.week, day);
}

/** The object with the key set, or without it for undefined. */
function withKey(object: RawDocument, key: string, value: unknown): RawDocument {
  const rest = Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
  return value === undefined ? rest : { ...rest, [key]: value };
}

/** Sets a field; a `seasons` or `house_modes` left empty goes, as the server writes it. */
function withField(schedule: RawDocument, field: ScheduleField, value: unknown): RawDocument {
  const [key, inner] = FIELD_PATHS[field];
  if (inner === undefined) return withKey(schedule, key, value);
  const group = withKey(isRecord(schedule[key]) ? schedule[key] : {}, inner, value);
  return withKey(schedule, key, Object.keys(group).length === 0 ? undefined : group);
}

/** Changes one schedule; a document without it is returned as it is. */
function changeSchedule(
  raw: RawDocument,
  id: string,
  change: (schedule: RawDocument) => RawDocument,
): RawDocument {
  if (scheduleIn(raw, id) === undefined) return raw;
  const schedules = listOf(raw.schedules);
  return { ...raw, schedules: schedules.map((item) => (item.id === id ? change(item) : item)) };
}

const idPath = (id: string): readonly string[] => ["schedules", id, "id"];
const roomPath = (roomId: string): readonly string[] => ["rooms", roomId, "schedule"];

/** The schedule's default week, which a season follows; the grouping of its days does not count. */
const followedWeek = (id: string): Followed => ({
  value(raw) {
    const schedule = scheduleIn(raw, id);
    return schedule === undefined ? undefined : weekToRaw(weekOf(schedule.week));
  },
  news: (_now, t) => t("panel.followed.week"),
});

/** Whether the season follows the default week; what else it does is not relied on. */
const followsDefault = (id: string, season: Season): Followed => ({
  value(raw) {
    const schedule = scheduleIn(raw, id);
    if (schedule === undefined) return undefined;
    return (schedule.seasons?.[season] ?? seasonDefault(season)) === "default";
  },
  news: (now, t) =>
    t(now === true ? "panel.followed.season" : "panel.followed.season_left", {
      what: t(`season.${season}`),
    }),
});

/** What the form shows of values that a changed field follows, or that follow a changed one. */
function followedBy(id: string, field: ScheduleField, to: ScheduleForm): readonly Followed[] {
  if (field === "week") return SEASONS.map((season) => followsDefault(id, season));
  if (isSeason(field)) return to.seasons[field].kind === "default" ? [followedWeek(id)] : [];
  if (isAbsenceMode(field)) {
    const path = ["settings", "house_modes", field, "target"];
    return to.houseModes[field].kind === "follow" ? [houseValue(`house.mode.${field}`, path)] : [];
  }
  return to.childLock === "house"
    ? [houseValue("panel.choice.child_lock", ["settings", "child_lock"])]
    : [];
}

/**
 * The edit that makes `to` from `from`: it sets only the fields that differ, and names besides
 * them only what the form showed because of a choice made in them.
 */
export function scheduleEdit(id: string, from: ScheduleForm, to: ScheduleForm): ConfigEdit {
  const fields = scheduleFields(from, to);
  return {
    paths: [
      idPath(id),
      ...fields.map((field) => ["schedules", id, ...FIELD_PATHS[field]]),
      ...fields.flatMap((field) => followedBy(id, field, to)),
    ],
    change: (raw) =>
      changeSchedule(raw, id, (schedule) =>
        fields.reduce((now, field) => withField(now, field, rawField(to, field)), schedule),
      ),
  };
}

/** Adds a schedule as the last; `asDefault`: the house's first one, which its rooms then follow. */
export function createEdit(
  id: string,
  name: string,
  week: DraftWeek,
  asDefault: boolean,
): ConfigEdit {
  return {
    paths: [idPath(id), ...(asDefault ? [["default_schedule"]] : [])],
    change(raw) {
      if (scheduleIn(raw, id) !== undefined) return raw;
      const schedules = [...listOf(raw.schedules), { id, name, week: weekToRaw(week) }];
      return { ...raw, schedules, ...(asDefault ? { default_schedule: id } : {}) };
    },
  };
}

/** Adds a copy of a schedule as the last, with its weeks and settings and without its rooms. */
export function duplicateEdit(sourceId: string, id: string, name: string): ConfigEdit {
  return {
    paths: [idPath(sourceId), idPath(id)],
    change(raw) {
      const source = scheduleIn(raw, sourceId);
      if (source === undefined || scheduleIn(raw, id) !== undefined) return raw;
      return { ...raw, schedules: [...listOf(raw.schedules), { ...source, id, name }] };
    },
  };
}

export function renameEdit(id: string, name: string): ConfigEdit {
  return {
    paths: [idPath(id), ["schedules", id, "name"]],
    change: (raw) => changeSchedule(raw, id, (schedule) => ({ ...schedule, name })),
  };
}

export function deleteEdit(id: string): ConfigEdit {
  return {
    paths: [idPath(id)],
    change: (raw) =>
      scheduleIn(raw, id) === undefined
        ? raw
        : { ...raw, schedules: listOf(raw.schedules).filter((item) => item.id !== id) },
  };
}

/**
 * Puts rooms on the schedule (true) or takes them off it (false), which puts them on the default.
 * A room on the default schedule has no key of its own, as Home Assistant's select leaves it.
 */
export function assignEdit(id: string, rooms: Readonly<Record<string, boolean>>): ConfigEdit {
  return {
    paths: [idPath(id), ["default_schedule"], ...Object.keys(rooms).map(roomPath)],
    change(raw) {
      if (scheduleIn(raw, id) === undefined) return raw;
      const key = raw.default_schedule === id ? undefined : id;
      const entries = Object.entries(rooms).reduce<RawDocument>(
        (now, [roomId, on]) => {
          const entry = now[roomId];
          const known = isRecord(entry) ? entry : {};
          // A room on another schedule, or one that has no key to remove, stays as it is.
          if (on ? key === known.schedule : known.schedule !== id) return now;
          return { ...now, [roomId]: withKey(known, "schedule", on ? key : undefined) };
        },
        isRecord(raw.rooms) ? raw.rooms : {},
      );
      return { ...raw, rooms: entries };
    },
  };
}

/**
 * Makes the schedule the default. Every room without a key of its own moves to it, so the edit
 * names the schedule of every room in the house: the person was told which ones move.
 */
export function defaultEdit(id: string, roomIds: readonly string[]): ConfigEdit {
  return {
    paths: [idPath(id), ["default_schedule"], ...roomIds.map(roomPath)],
    change: (raw) => (scheduleIn(raw, id) === undefined ? raw : { ...raw, default_schedule: id }),
  };
}

/** The field, or the name, that a path inside a schedule is about. */
function fieldOfPath(path: string): ScheduleField | "name" | undefined {
  const keys = path.split(/[.[]/);
  if (keys[0] === "name") return "name";
  return FIELDS.find((field) => FIELD_PATHS[field].every((key, i) => keys[i] === key));
}

/**
 * Places a refusal of the schedule's form: each issue of this schedule beside the field it names,
 * anything else in general, with the name of the schedule it is about. `config` is the document
 * that was sent, as the issues name a schedule by its place in that list.
 */
export function placeScheduleRefusal(
  id: string,
  config: RawDocument | undefined,
  error: ApiError,
  t: Translate,
): PlacedRefusal<ScheduleField | "name"> {
  // The list as it was sent, so that every index counts.
  const sent = Array.isArray(config?.schedules) ? (config.schedules as readonly unknown[]) : [];
  return placeIssues(error, t, (path) => {
    const [, index, inside] = /^schedules\[(\d+)\]\.(.+)$/.exec(path) ?? [];
    const schedule = sent[Number(index)];
    if (inside === undefined || !isRecord(schedule)) return { label: path };
    const field = schedule.id === id ? fieldOfPath(inside) : undefined;
    return field === undefined ? { label: `${String(schedule.name)}: ${inside}` } : { field };
  });
}

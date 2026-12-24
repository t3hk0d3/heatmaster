import type { StateView } from "@heatmaster/core";
import { formatDateTimeIn } from "../house-time.ts";
import type { Language, Translate } from "../i18n.ts";
import { calendarEvent, shortTitle } from "../vacation.ts";
import {
  CALENDAR,
  CALENDAR_MATCH,
  FORCED_UNTIL,
  HOME_ZONES,
  KEEP_HOME,
  MODES_FIELDS,
  NEAR_ZONES,
  OUTDOOR_THRESHOLDS,
  TRACKERS,
  UNREPORTING,
  VACATION_END,
} from "./modes-fields.ts";
import { refsOf, textOf } from "./settings-form.ts";
import type { SettingsForm } from "./settings-form.ts";

/*
 * What Seasons and modes says beside its settings. What is so now comes from the state, never from
 * the draft; what a setting does is said of the value in the form, which is what a save would bring.
 */

/** What stands under an entity, by its ref. */
type About = Readonly<Record<string, string>>;

/** The settings as the state shows them to everyone; undefined while the config is unreadable. */
export function savedSettings(state: StateView | undefined): SettingsForm | undefined {
  const settings = state?.seasonsAndModes;
  if (settings === undefined) return undefined;
  return Object.fromEntries(MODES_FIELDS.map((field) => [field.id, field.read({ settings })]));
}

/** Whether Home Assistant lacks the entity, as the state's problem of this kind says. */
const isMissing = (state: StateView, kind: string, ref: string): boolean =>
  state.problems.some((problem) => problem.kind === kind && problem.subject.id === ref);

const aboutEach = (refs: readonly string[], say: (ref: string) => string | undefined): About =>
  Object.fromEntries(
    refs.flatMap((ref) => {
      const text = say(ref);
      return text === undefined ? [] : [[ref, text]];
    }),
  );

/** Where each tracker is and what it counts as, also a silent one; one not saved counts for nothing. */
function trackersAbout(state: StateView, refs: readonly string[], t: Translate): About {
  const house = state.houseMode;
  if (house === undefined) return {};
  return aboutEach(refs, (ref) => {
    const tracker = house.trackers.find((one) => one.ref === ref);
    if (tracker === undefined) return t("panel.presence.unsaved");
    const { status, countsHome } = tracker;
    const counts = countsHome === undefined ? "nothing" : countsHome ? "home" : "away";
    return `${t(`panel.presence.status.${status}`)} ${t(`panel.presence.counts.${counts}`)}`;
  });
}

function keepHomeAbout(state: StateView, refs: readonly string[], t: Translate): About {
  const house = state.houseMode;
  if (house === undefined) return {};
  return aboutEach(refs, (ref) => {
    const entity = house.keepHome.find((one) => one.ref === ref);
    if (entity === undefined) return t("panel.presence.unsaved");
    if (isMissing(state, "tracker_missing", ref)) return t("panel.presence.missing");
    const is = entity.on === undefined ? "unknown" : entity.on ? "on" : "off";
    return t(`panel.presence.keep_home.${is}`);
  });
}

/** What stands under the entities of the lists, by the field's id; `locked`: for a family member. */
export function modesAbout(
  state: StateView,
  form: SettingsForm,
  locked: boolean,
  t: Translate,
): Readonly<Record<string, About>> {
  const refs = (id: string): readonly string[] => refsOf(form[id]);
  const zones = (id: string, missing: string): About =>
    aboutEach(refs(id), (ref) => (isMissing(state, "zone_missing", ref) ? missing : undefined));
  const nearMissing = locked
    ? "panel.presence.near_zone_missing.family"
    : "panel.presence.near_zone_missing";
  return {
    [TRACKERS]: trackersAbout(state, refs(TRACKERS), t),
    [KEEP_HOME]: keepHomeAbout(state, refs(KEEP_HOME), t),
    [HOME_ZONES]: zones(HOME_ZONES, t("panel.presence.missing")),
    [NEAR_ZONES]: zones(NEAR_ZONES, t(nearMissing)),
  };
}

/** What holds as no tracker counts now; undefined while one does, or while something else decides. */
function noneCounts(state: StateView, t: Translate): string | undefined {
  const house = state.houseMode;
  if (house === undefined || house.trackers.length === 0) return undefined;
  if (house.trackers.some(({ countsHome }) => countsHome !== undefined)) return undefined;
  if (house.keepHome.some(({ on }) => on === true)) return undefined;
  return t(state.links.ha === true ? "panel.presence.none_counts" : "panel.presence.link_down");
}

/** What an entry into a near-home zone does (H1, H2); with one that is missing there is none. */
function entryNote(state: StateView, form: SettingsForm, t: Translate): string | undefined {
  const zones = refsOf(form[NEAR_ZONES]);
  if (zones.length === 0) return undefined;
  if (zones.some((ref) => isMissing(state, "zone_missing", ref))) return undefined;
  const byDate = form[VACATION_END] === "date";
  return [
    t("panel.presence.entry"),
    t(byDate ? "panel.presence.entry_date" : "panel.presence.entry_any"),
    ...(form[FORCED_UNTIL] === "cleared" ? [t("panel.presence.entry_forced")] : []),
  ].join(" ");
}

/**
 * The event found in the calendar, or why there is none to show. One of an earlier reading counts on
 * while the calendar cannot be read (H15); that none fits is said only of a calendar that was read.
 */
function calendarNote(
  state: StateView,
  form: SettingsForm,
  saved: SettingsForm | undefined,
  { language, nowMs }: Readonly<{ language: Language; nowMs: number }>,
  t: Translate,
): string | undefined {
  const [calendar, match] = [textOf(form[CALENDAR] ?? ""), textOf(form[CALENDAR_MATCH] ?? "")];
  if (calendar === "") return undefined;
  if (calendar !== saved?.[CALENDAR] || match.trim() !== saved[CALENDAR_MATCH]) {
    return t("panel.vacation.calendar_unsaved");
  }
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const event = calendarEvent(house, nowMs);
  if (event !== undefined) {
    const at = (instant: number): string => formatDateTimeIn(instant, state.timeZone, language);
    const found = t("panel.vacation.calendar_found", {
      title: shortTitle(event.title),
      from: at(event.from),
      until: at(event.until),
    });
    return house.calendarRead === "read" ? found : `${found} ${t("panel.vacation.calendar_kept")}`;
  }
  if (state.links.ha !== true) return t("panel.vacation.calendar_link_down");
  if (isMissing(state, "vacation_calendar_missing", calendar)) {
    return t("panel.vacation.calendar_missing");
  }
  if (house.calendarRead === "unavailable") return t("panel.vacation.calendar_unavailable");
  if (house.calendarRead !== "read") return t("panel.vacation.calendar_unread");
  return `${t("panel.vacation.calendar_none", { match })} ${t("panel.vacation.calendar_reads")}`;
}

/** What stands under the fields, by their id. */
export function modesNotes(
  state: StateView,
  form: SettingsForm,
  context: Readonly<{ language: Language; nowMs: number }>,
  t: Translate,
): Readonly<Record<string, string>> {
  const tracked = refsOf(form[TRACKERS]).length > 0;
  const end = form[VACATION_END];
  const silent = form[UNREPORTING] === "ignore" ? "ignore" : "kept";
  const notes: Readonly<Record<string, string | undefined>> = {
    [OUTDOOR_THRESHOLDS]: t("panel.outdoor.between"),
    [TRACKERS]: tracked ? noneCounts(state, t) : t("panel.presence.no_trackers"),
    [KEEP_HOME]: refsOf(form[KEEP_HOME]).length === 0 ? undefined : t("panel.presence.keep_home"),
    [HOME_ZONES]: tracked ? t("panel.presence.home_zones") : undefined,
    [NEAR_ZONES]: tracked ? entryNote(state, form, t) : undefined,
    [UNREPORTING]: tracked
      ? `${t(`panel.presence.silent_${silent}`)} ${t("panel.presence.silent_all")}`
      : undefined,
    [VACATION_END]: tracked
      ? end === "date" && form[CALENDAR] !== ""
        ? t("panel.vacation.calendar_arrival")
        : undefined
      : end === "date"
        ? undefined
        : t("panel.vacation.no_trackers"),
    [CALENDAR]: calendarNote(state, form, savedSettings(state), context, t),
  };
  return Object.fromEntries(
    Object.entries(notes).flatMap(([id, note]) => (note === undefined ? [] : [[id, note]])),
  );
}

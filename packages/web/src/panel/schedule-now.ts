import type { RawSchedule, RoomView, Season, StateView } from "@heatmaster/core";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { seasonDefault } from "./schedule-form.ts";

/** One of a schedule's weeks: the default one or a season's own. */
export type WeekFor = "default" | Season;

/** What stands over a room's week: the season, which comes first in the core, or the house mode. */
function holdText({ season, house }: RoomView, t: Translate): string | undefined {
  if (season !== undefined) {
    return season.reason === "warm"
      ? t("panel.schedule.hold.warm")
      : t("panel.schedule.hold.season_off", { season: t(`season.${season.season}`) });
  }
  return house === undefined ? undefined : t(`house.mode.${house.mode}`);
}

/** What the saved schedule does in the season in force; undefined while the season is unknown. */
function settingNow(document: RawSchedule, state: StateView) {
  if (state.season === undefined) return undefined;
  const { season } = state.season;
  return { season, setting: document.seasons?.[season] ?? seasonDefault(season) };
}

/**
 * The week of the saved schedule to show first: the own one of the season in force, also while a
 * hold stands over it or no room uses the schedule, else the default one.
 */
export function weekOfSeason(document: RawSchedule, state: StateView): WeekFor {
  const now = settingNow(document, state);
  return now === undefined || typeof now.setting === "string" ? "default" : now.season;
}

/**
 * The week of the saved schedule in force now for its managed rooms, or for some of them; undefined
 * when none is or it is not known.
 */
export function weekInForce(document: RawSchedule, state: StateView): WeekFor | undefined {
  const now = settingNow(document, state);
  if (now === undefined || now.setting === "off") return undefined;
  const runs = state.rooms.some(
    ({ managed, scheduleId, season, house }) =>
      managed && scheduleId === document.id && season === undefined && house === undefined,
  );
  return runs ? weekOfSeason(document, state) : undefined;
}

/**
 * Which week of the saved schedule is in force now, for its managed rooms; not that their valves
 * have it (S10). A hold on all of them is named instead; one on some of them is named beside the
 * week with its rooms. Undefined while the season is unknown, or when no managed room uses the
 * schedule.
 */
export function inForceText(
  document: RawSchedule,
  state: StateView,
  language: Language,
): string | undefined {
  const t = translator(language);
  const rooms = state.rooms.filter((room) => room.managed && room.scheduleId === document.id);
  const now = settingNow(document, state);
  if (now === undefined || rooms.length === 0) return undefined;
  const { season, setting } = now;
  const name = t(`season.${season}`);
  const holds = rooms.flatMap((room) => {
    const hold = holdText(room, t);
    return hold === undefined ? [] : [{ room: room.name, hold }];
  });
  if (holds.length === rooms.length) {
    const hold = [...new Set(holds.map((item) => item.hold))].join(", ");
    return t("panel.schedule.now.hold", { hold });
  }
  if (setting === "off") {
    return t("panel.schedule.now.hold", {
      hold: t("panel.schedule.hold.season_off", { season: name }),
    });
  }
  const week = t(
    setting === "default" ? "panel.schedule.now.default_week" : "panel.schedule.now.own_week",
    { season: name },
  );
  return [week, ...holds.map(({ room, hold }) => `${room}: ${hold}`)].join(" · ");
}

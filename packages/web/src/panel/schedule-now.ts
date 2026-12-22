import type { RawSchedule, RoomView, StateView } from "@heatmaster/core";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { seasonDefault } from "./schedule-form.ts";

/** What stands over a room's week: the season, which comes first in the core, or the house mode. */
function holdText({ season, house }: RoomView, t: Translate): string | undefined {
  if (season !== undefined) {
    return season.reason === "warm"
      ? t("panel.schedule.hold.warm")
      : t("panel.schedule.hold.season_off", { season: t(`season.${season.season}`) });
  }
  return house === undefined ? undefined : t(`house.mode.${house.mode}`);
}

/**
 * Which week of the saved schedule is in force now, for its managed rooms. A hold on all of them is
 * named instead; one on some of them is named beside the week with its rooms. Undefined while the
 * season is unknown, or when no managed room uses the schedule.
 */
export function inForceText(
  document: RawSchedule,
  state: StateView,
  language: Language,
): string | undefined {
  const t = translator(language);
  const rooms = state.rooms.filter((room) => room.managed && room.scheduleId === document.id);
  if (state.season === undefined || rooms.length === 0) return undefined;
  const { season } = state.season;
  const name = t(`season.${season}`);
  const setting = document.seasons?.[season] ?? seasonDefault(season);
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

import type { RoomView, StateView } from "@heatmaster/core";
import type { Language, Translate } from "../i18n.ts";
import type { TextKey } from "../i18n.ts";
import { modeNote } from "./house-notes.ts";
import { layerInForce } from "./room-line.ts";
import type { Route } from "./router.ts";

type Clock = Readonly<{ language: Language; nowMs: number }>;

/** Why a room has the target it has, and the page on which that is changed, with its link's text. */
export type RoomReason = Readonly<{ text: string; link: TextKey; route: Route }>;

/** Why the house is in the mode it is in; undefined while the state does not say. */
function houseReason(state: StateView, clock: Clock, t: Translate): string | undefined {
  const house = state.houseMode;
  if (house === undefined) return undefined;
  const mode = t(`house.mode.${house.mode}`);
  if (house.forced) return t("panel.why.house_forced", { mode });
  const ends = house.awayEndsAt !== undefined && house.awayEndsAt > clock.nowMs;
  const note = ends ? modeNote(state, clock.language, clock.nowMs, t) : undefined;
  if (note !== undefined) return note;
  if (house.reason === "planned") return t("panel.why.house_planned", { mode });
  if (house.reason === "after_away") return t("panel.why.house_after_away", { mode });
  return house.reason === "presence" && !house.occupied
    ? t("panel.why.house_empty", { mode })
    : t("panel.why.house", { mode });
}

/**
 * Why the house, and not the room, decides the target: the house mode or the season, with what set
 * it. Undefined when an open window or the room's own schedule or change decides.
 */
export function roomReason(
  room: RoomView,
  state: StateView,
  clock: Clock,
  t: Translate,
): RoomReason | undefined {
  if (!room.managed) return undefined;
  const layer = layerInForce(room);
  if (layer === "house") {
    const text = houseReason(state, clock, t);
    if (text === undefined) return undefined;
    // Auto is the mode already then, so that nothing of the house mode itself ends it.
    if (state.houseMode?.forced === false && state.houseMode.reason === "planned") {
      const route: Route = { tab: "seasons", block: "vacation" };
      return { text, link: "panel.room.change_vacation", route };
    }
    return { text, link: "panel.room.change_house", route: { tab: "seasons", block: "house" } };
  }
  if (layer !== "season" || room.season === undefined) return undefined;
  const season = t(`season.${room.season.season}`);
  const text =
    room.season.reason === "warm"
      ? t("panel.why.season_warm")
      : t(state.season?.forced === true ? "panel.why.season_forced" : "panel.why.season_dates", {
          season,
        });
  return { text, link: "panel.room.change_season", route: { tab: "seasons" } };
}

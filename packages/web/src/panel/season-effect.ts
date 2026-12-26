import type { RoomView, Season, StateView } from "@heatmaster/core";
import type { Language, Translate } from "../i18n.ts";
import { formatLimit, formatTemperature } from "../render.ts";
import { seasonHolds } from "./room-line.ts";

/*
 * What a season does to the heating, for the form that says it before the season is saved.
 */

/** What to know before the season is saved, and whether that turns off a room at once. */
export type SeasonEffect = Readonly<{ text: string; goesOff: boolean }>;

/**
 * What turns off the room's heating in the season (`heldReason` of the core): its schedule, or the
 * outdoor rule, as it is warm outside now. Undefined when it is heated.
 */
export function heldBy(
  room: RoomView,
  season: Season,
  state: StateView,
): "schedule" | "warm" | undefined {
  const schedule = state.schedules.find(({ id }) => id === room.scheduleId)?.document;
  if (!room.managed || schedule === undefined) return undefined;
  const setting = schedule.seasons?.[season] ?? (season === "summer" ? "off" : "default");
  if (setting === "off") return "schedule";
  return season === "autumn_spring" && state.season?.gate === "closed" ? "warm" : undefined;
}

const isOff = (room: RoomView): boolean => room.managed && room.thermostat?.kind === "off";

/** Whether the season in force keeps the room off now. */
const isHeld = ({ season }: RoomView): boolean => season !== undefined && seasonHolds(season);

/**
 * Whether the room's own change heats it now. It then heats through the next season too: it is older
 * than that one's hold, or the settings let changes heat through. One that waits under a season goes
 * on waiting, as the room's hold stays the same when the next season keeps it off too (`holdTurn`).
 */
const changeHeats = (room: RoomView): boolean =>
  room.thermostat?.kind === "override" && !isHeld(room);

/** The outdoor temperature that the rule goes by; undefined while there is none. */
function outdoorText(state: StateView, language: Language, t: Translate): string | undefined {
  const outdoor = state.season?.outdoor;
  if (outdoor?.celsius === undefined) return undefined;
  return t(`panel.force.outdoors_${outdoor.method}`, {
    celsius: formatTemperature(outdoor.celsius, language),
    window: formatLimit(outdoor.windowMs, t),
  });
}

/**
 * That heating is off in a season that is about to be set, and in how many rooms. `date`: the next
 * season date, on which the dates decide again; undefined while that is not known. Heating need not
 * be back then, as the season that comes can keep it off too. Undefined when every room is heated.
 */
export function seasonEffect(
  season: Season,
  date: string | undefined,
  state: StateView,
  language: Language,
  t: Translate,
): SeasonEffect | undefined {
  const { rooms } = state;
  const held = rooms.filter((room) => heldBy(room, season, state) !== undefined);
  if (held.length === 0) return undefined;
  const warm = held.filter((room) => heldBy(room, season, state) === "warm");
  const off = rooms.filter((room) => !warm.includes(room) && (held.includes(room) || isOff(room)));
  const where = off.length === rooms.length ? "house" : "rooms";
  const counts = { season: t(`season.${season}`), n: off.length, total: rooms.length };
  const bySchedule =
    date === undefined
      ? t(`panel.force.off_${where}_open`, counts)
      : t(`panel.force.off_${where}`, { ...counts, date });
  return {
    text: [
      held.length > warm.length ? bySchedule : undefined,
      warm.length > 0 ? t("panel.force.off_warm", { season: counts.season }) : undefined,
      held.some(changeHeats) ? t("panel.force.off_changes") : undefined,
      outdoorText(state, language, t),
    ]
      .filter((part) => part !== undefined)
      .join(" "),
    goesOff: held.some((room) => !isOff(room) && !isHeld(room) && !changeHeats(room)),
  };
}

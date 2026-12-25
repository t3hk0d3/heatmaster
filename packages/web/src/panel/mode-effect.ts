import type { AbsenceMode, HouseView, PresetName, RoomView, StateView } from "@heatmaster/core";
import type { Language, Translate } from "../i18n.ts";
import { locale } from "../house-time.ts";
import { houseHolds } from "./room-line.ts";

/*
 * What Away and Vacation do to the rooms, for the texts that say it before it happens. A temperature
 * is named only when the state has that of every room it is said of.
 */

/** The temperatures a mode brings, and whether it brings them to every room of the house. */
export type ModeEffect = Readonly<{ min: number; max: number; all: boolean }>;

type When = Readonly<{
  /** Whether somebody is home then: only an empty house gives some rooms Away in a Vacation. */
  occupied: boolean;
  /** An instant: a change by hand that lasts longer heats its room through the mode. */
  at: number;
}>;

/** Whether the room is on its week then, so that a mode can take it over; a season comes before it. */
function isFree(room: RoomView, at: number): boolean {
  const { thermostat } = room;
  if (!room.managed || thermostat === undefined || room.season !== undefined) return false;
  if (thermostat.kind === "schedule") return true;
  return thermostat.endsAt !== undefined && thermostat.endsAt <= at;
}

/** What the mode sets the room to (`roomMode` and `absenceCelsius` of the core). */
function modeTarget(
  room: RoomView,
  mode: AbsenceMode,
  state: StateView,
  occupied: boolean,
): number | PresetName | "unknown" | undefined {
  const schedule = state.schedules.find(({ id }) => id === room.scheduleId)?.document;
  if (schedule === undefined || room.houseModes === "ignore") return undefined;
  const own = schedule.house_modes?.[mode] ?? "follow";
  if (own === "ignore") {
    const away = mode === "vacation" && !occupied;
    return away ? modeTarget(room, "away", state, occupied) : undefined;
  }
  if (own !== "follow") return own;
  return state.seasonsAndModes?.house_modes[mode]?.target ?? "unknown";
}

/** The room's temperature in the mode; undefined: it has none there, "unknown": nobody can say. */
function modeCelsius(
  room: RoomView,
  mode: AbsenceMode,
  state: StateView,
  occupied: boolean,
): number | "unknown" | undefined {
  const target = modeTarget(room, mode, state, occupied);
  if (target === undefined || typeof target === "number") return target;
  return target === "unknown" ? target : (room.presets?.[target] ?? "unknown");
}

/** The effect of what rooms get in a mode; undefined when none gets any, or one is not known. */
function effectOf(
  targets: readonly (number | "unknown" | undefined)[],
  state: StateView,
): ModeEffect | undefined {
  const known = targets.filter((target) => typeof target === "number");
  if (known.length === 0 || targets.includes("unknown")) return undefined;
  return {
    min: Math.min(...known),
    max: Math.max(...known),
    all: known.length === state.rooms.length,
  };
}

/** What the mode does to the rooms; undefined when it changes none, or a temperature is not known. */
export function modeEffect(
  mode: AbsenceMode,
  state: StateView,
  { occupied, at }: When,
): ModeEffect | undefined {
  const free = state.rooms.filter((room) => isFree(room, at));
  return effectOf(
    free.map((room) => modeCelsius(room, mode, state, occupied)),
    state,
  );
}

/** A temperature in a sentence, or the two that the rooms are between: "8 °C", "8–16 °C". */
export function effectText({ min, max }: ModeEffect, language: Language): string {
  const format = new Intl.NumberFormat(locale(language), { maximumFractionDigits: 1 });
  const numbers = [...new Set([format.format(min), format.format(max)])];
  return `${numbers.join("–")} °C`;
}

/** The house mode that decides over the room now, if one does; a change that waits under it goes on waiting. */
function holdOf(room: RoomView): RoomView["house"] {
  const { house, season, thermostat } = room;
  if (house === undefined || season !== undefined || thermostat?.kind === "off") return undefined;
  return houseHolds(house, room) ? house : undefined;
}

/** How many rooms a sentence names before it counts them. */
const NAMED = 3;

/** The rooms by name, the first few of many. */
function roomNames(rooms: readonly RoomView[], t: Translate): string {
  const names = rooms
    .slice(0, NAMED)
    .map(({ name }) => name)
    .join(", ");
  const more = rooms.length - NAMED;
  return more > 0 ? t("panel.house.goes_more", { names, n: more }) : names;
}

/**
 * What a mode picked by hand does as it is saved, and which rooms do not go there: one with a change
 * that heats, one that is not in that mode, or one that the mode in force holds at the same
 * temperature already. Undefined when there is nothing to name.
 */
export function pickedEffect(
  mode: AbsenceMode,
  state: StateView,
  house: HouseView,
  { language, nowMs }: Readonly<{ language: Language; nowMs: number }>,
  t: Translate,
): string | undefined {
  // The house is in it already, so that the rooms go nowhere.
  if (house.mode === mode) return undefined;
  const goes = new Map<RoomView, number | "unknown">();
  for (const room of state.rooms) {
    const hold = holdOf(room);
    if (hold === undefined && !isFree(room, nowMs)) continue;
    const target = modeCelsius(room, mode, state, house.occupied);
    if (target !== undefined && target !== hold?.celsius) goes.set(room, target);
  }
  const effect = effectOf([...goes.values()], state);
  if (effect === undefined) return undefined;
  const celsius = effectText(effect, language);
  if (effect.all) return t("panel.house.goes_all", { celsius });
  const total = state.rooms.length;
  const names = roomNames(
    state.rooms.filter((room) => !goes.has(room)),
    t,
  );
  return goes.size === 1
    ? t("panel.house.goes_one", { total, celsius, names })
    : t("panel.house.goes_some", { n: goes.size, total, celsius, names });
}

/** What a Vacation planned by hand does to the rooms from its start on. */
export function plannedEffect(
  state: StateView,
  from: number,
  language: Language,
  t: Translate,
): string {
  const effect = modeEffect("vacation", state, { occupied: true, at: from });
  if (effect === undefined) return t("panel.house.begins");
  return t(effect.all ? "panel.house.cools_all" : "panel.house.cools_some", {
    celsius: effectText(effect, language),
  });
}

import type { AbsenceMode, HouseView, PresetName, RoomView, StateView } from "@heatmaster/core";
import type { Language, Translate } from "../i18n.ts";
import { locale } from "../house-time.ts";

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

/** What the mode does to the rooms; undefined when it changes none, or a temperature is not known. */
export function modeEffect(
  mode: AbsenceMode,
  state: StateView,
  { occupied, at }: When,
): ModeEffect | undefined {
  const targets = state.rooms.flatMap((room) => {
    const target = isFree(room, at) ? modeTarget(room, mode, state, occupied) : undefined;
    if (target === undefined) return [];
    if (target === "unknown") return [undefined];
    return [typeof target === "number" ? target : room.presets?.[target]];
  });
  const known = targets.filter((target) => target !== undefined);
  if (known.length === 0 || known.length < targets.length) return undefined;
  return {
    min: Math.min(...known),
    max: Math.max(...known),
    all: targets.length === state.rooms.length,
  };
}

/** A temperature in a sentence, or the two that the rooms are between: "8 °C", "8–16 °C". */
export function effectText({ min, max }: ModeEffect, language: Language): string {
  const format = new Intl.NumberFormat(locale(language), { maximumFractionDigits: 1 });
  const numbers = [...new Set([format.format(min), format.format(max)])];
  return `${numbers.join("–")} °C`;
}

/** What a mode picked by hand does as it is saved; undefined when there is nothing to name. */
export function pickedEffect(
  mode: AbsenceMode,
  state: StateView,
  house: HouseView,
  { language, nowMs }: Readonly<{ language: Language; nowMs: number }>,
  t: Translate,
): string | undefined {
  // The house is in it already, so that the rooms go nowhere.
  if (house.mode === mode) return undefined;
  const effect = modeEffect(mode, state, { occupied: house.occupied, at: nowMs });
  if (effect === undefined) return undefined;
  return t(effect.all ? "panel.house.goes_all" : "panel.house.goes_some", {
    celsius: effectText(effect, language),
  });
}

/** What a Vacation planned by hand does to the rooms from its start on, and that warming takes long. */
export function plannedEffect(
  state: StateView,
  from: number,
  language: Language,
  t: Translate,
): string {
  const effect = modeEffect("vacation", state, { occupied: true, at: from });
  const cools =
    effect === undefined
      ? t("panel.house.begins")
      : t(effect.all ? "panel.house.cools_all" : "panel.house.cools_some", {
          celsius: effectText(effect, language),
        });
  return `${cools} ${t("panel.house.warming")}`;
}

import type {
  HouseHoldView,
  ProblemView,
  RoomView,
  SeasonHoldView,
  Severity,
  StateView,
  ThermostatView,
} from "@heatmaster/core";
import { formatSinceIn } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";

/** What a room's card and tile mark it with, the most urgent first (see `roomLine`). */
export type RoomBadge =
  "heating" | "override" | "window" | "problem" | "at_target" | "off" | "held";

/**
 * A room in one line: its badge, what it is doing (`text`), when that changes (`next`: the end of
 * an override or off, else the schedule's next change) and who made an override or off (`origin`).
 */
export type RoomLine = Readonly<{
  badge: RoomBadge;
  text: string;
  next: string | undefined;
  origin: string | undefined;
}>;

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { warning: 0, error: 1, critical: 2 };

/** The problems about the room itself, its valves, or its sensors and contacts. */
function concerns(problem: ProblemView, room: RoomView): boolean {
  const { kind, id } = problem.subject;
  if (kind === "room") return id === room.roomId;
  if (kind === "valve") return room.valveIds.includes(id);
  if (kind === "sensor") {
    return room.sensors.some((s) => s.ref === id) || room.contacts.some((c) => c.ref === id);
  }
  return false;
}

/** The room's most severe problem (the first of equals, in the state's order); undefined: none. */
export function worstProblem(room: RoomView, state: StateView): ProblemView | undefined {
  let worst: ProblemView | undefined;
  for (const problem of state.problems) {
    if (!concerns(problem, room)) continue;
    if (worst === undefined || SEVERITY_RANK[problem.severity] > SEVERITY_RANK[worst.severity]) {
      worst = problem;
    }
  }
  return worst;
}

type Formats = Readonly<{
  t: Translate;
  language: Language;
  state: StateView;
  nowMs: number;
}>;

/** A time in the house zone: its time of day on today's date, else its date and time. */
function when(at: number, f: Formats): string {
  return formatSinceIn(at, f.nowMs, f.state.timeZone, f.language);
}

/** Why the season holds the room, as the classic page says it. */
function seasonText(hold: SeasonHoldView, f: Formats): string {
  const { t } = f;
  let prefix = t("room.season.warm");
  if (hold.reason === "season_off") prefix = t(`season.${hold.season}`);
  else if (f.state.season?.outdoor.celsius !== undefined) {
    prefix = `${prefix} (${formatTemperature(f.state.season.outdoor.celsius, f.language)})`;
  }
  return t("room.season.held", { prefix });
}

/** The room's target in the house mode; a planned vacation names its end. */
function houseText(hold: HouseHoldView, f: Formats): string {
  const { t } = f;
  const house = f.state.houseMode;
  const planned = house?.planned;
  const prefix =
    hold.mode === "vacation" &&
    house?.mode === "vacation" &&
    house.reason === "planned" &&
    planned !== undefined
      ? t("room.house.until", { until: when(planned.until, f) })
      : t(`house.mode.${hold.mode}`);
  return t("room.house.held", { prefix, celsius: formatTemperature(hold.celsius, f.language) });
}

/** The badge and text of what the room is doing, before its problems are counted. */
function doing(
  room: RoomView,
  f: Formats,
): Readonly<{ badge: Exclude<RoomBadge, "problem">; text: string }> {
  const { t } = f;
  const thermostat = room.thermostat;
  if (!room.managed) return { badge: "off", text: t("room.not_managed") };
  if (room.window?.state === "open") {
    return { badge: "window", text: t("room.window.open", { since: when(room.window.since, f) }) };
  }
  if (thermostat?.kind === "off") return { badge: "off", text: t("panel.line.off") };
  if (room.season?.state === "held") return { badge: "held", text: seasonText(room.season, f) };
  if (room.house?.state === "held") return { badge: "held", text: houseText(room.house, f) };
  if (thermostat?.kind === "override") {
    const target = formatTemperature(thermostat.target, f.language);
    return { badge: "override", text: t("panel.line.override", { target }) };
  }
  const text = t(thermostat === undefined ? "panel.line.unknown" : "room.state.schedule");
  return { badge: room.heating === true ? "heating" : "at_target", text };
}

/** When an override or off ends: at its end in force, else by its rule. */
function endText(thermostat: ThermostatView, f: Formats): string | undefined {
  const { t } = f;
  if (thermostat.endsAt !== undefined)
    return t("panel.line.until", { end: when(thermostat.endsAt, f) });
  if (thermostat.rule === "manual") return t("panel.line.until_cancel");
  if (thermostat.rule === "next_change") return t("panel.line.until_next_change");
  return undefined;
}

function nextChangeText(room: RoomView, f: Formats): string | undefined {
  if (room.nextChangeAt === undefined || room.nextTarget === undefined) return undefined;
  return f.t("panel.line.next_change", {
    target: formatTemperature(room.nextTarget, f.language),
    at: when(room.nextChangeAt, f),
  });
}

/**
 * A room's status line. The badge is the first that applies of: problem (its worst problem is an
 * error or critical) > window (open) > off (turned off, or not managed) > held (by the season or
 * the house mode) > override > heating > at_target. Times are in the house zone.
 */
export function roomLine(
  room: RoomView,
  state: StateView,
  language: Language,
  nowMs: number,
): RoomLine {
  const f: Formats = { t: translator(language), language, state, nowMs };
  const now = doing(room, f);
  const worst = worstProblem(room, state);
  const badge = worst !== undefined && worst.severity !== "warning" ? "problem" : now.badge;
  const thermostat = room.thermostat;
  if (thermostat === undefined || thermostat.kind === "schedule") {
    return { badge, text: now.text, next: nextChangeText(room, f), origin: undefined };
  }
  const source = thermostat.origin?.source;
  return {
    badge,
    text: now.text,
    next: endText(thermostat, f),
    origin: source === undefined ? undefined : f.t(`panel.line.origin.${source}`),
  };
}

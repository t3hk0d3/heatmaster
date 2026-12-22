import type {
  HouseHoldView,
  ProblemView,
  RoomView,
  SeasonHoldView,
  Severity,
  StateView,
  ThermostatView,
  WindowTarget,
  WindowView,
} from "@heatmaster/core";
import { formatSinceIn } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatLimit, formatTemperature } from "../render.ts";

/** What a room's card and tile mark it with (see `roomLine`). */
export type RoomBadge =
  | "heating"
  | "override"
  | "window"
  | "problem"
  | "at_target"
  | "below_target"
  | "no_reading"
  | "off"
  | "away"
  | "vacation"
  | "season_off"
  | "not_managed";

/**
 * A room in one line: its badge, the target in force (undefined: none, or none the state names),
 * what it is doing (`text`), when that changes (`next`: the end of an override or off, else the
 * schedule's next change; none while a hold decides), who made an override or off (`origin`), and
 * that not all of its settings are on its valves yet (`delivery`; undefined: they are, or it is not
 * known).
 */
export type RoomLine = Readonly<{
  badge: RoomBadge;
  target: number | undefined;
  text: string;
  next: string | undefined;
  origin: string | undefined;
  delivery: string | undefined;
}>;

/** How far under its target a room still counts as at it, in °C. */
const AT_TARGET_WITHIN_C = 0.5;

/** A value this close to a limit counts as on it (the styleguide's Rounding). */
const TOLERANCE_C = 0.000000001;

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

/** Why the season holds the room: the season's name, or the warm weather with its value. */
function seasonPrefix(hold: SeasonHoldView, f: Formats): string {
  const { t } = f;
  if (hold.reason === "season_off") return t(`season.${hold.season}`);
  const outdoor = f.state.season?.outdoor.celsius;
  const warm = t("room.season.warm");
  return outdoor === undefined ? warm : `${warm} (${formatTemperature(outdoor, f.language)})`;
}

/** The house mode's name; a planned vacation names its end. */
function housePrefix(hold: HouseHoldView, f: Formats): string {
  const house = f.state.houseMode;
  const planned = house?.planned;
  return hold.mode === "vacation" &&
    house?.mode === "vacation" &&
    house.reason === "planned" &&
    planned !== undefined
    ? f.t("room.house.until", { until: when(planned.until, f) })
    : f.t(`house.mode.${hold.mode}`);
}

/** What an open window does to the room, as the classic page says it. */
function windowText(window: WindowView, room: RoomView, f: Formats): string {
  const { t } = f;
  if (window.state === "dropped") return t("room.window.dropped");
  if (window.state === "limit_reached") {
    const limit = room.windowSettings?.limitMs;
    return limit === undefined || limit === null
      ? t("room.window.stay_bare")
      : t("room.window.stay", { limit: formatLimit(limit, t) });
  }
  const since = when(window.since, f);
  return t(
    window.triggers.includes("contact") ? "room.window.open" : "room.window.open_temperature",
    { since },
  );
}

/** The temperature a window or season setting holds the valves at; undefined when it names none. */
function plainTarget(
  settings: Readonly<{ action: "frost_heat" | "off"; target: WindowTarget }> | undefined,
): number | undefined {
  return settings?.action === "frost_heat" && settings.target.kind === "celsius"
    ? settings.target.celsius
    : undefined;
}

/** The season's hold decides what the room does (its override does not heat through it). */
function seasonHolds(hold: SeasonHoldView): boolean {
  return hold.state === "held" || (hold.state === "ignored" && hold.holdsValves);
}

/**
 * The house mode decides what the room does. Vacation never sets `holdsValves` (the room's week is
 * replaced instead), so there an `ignored` hold with an override asks what the core asks: an
 * override made before the hold, or under "heats until its end", still heats.
 */
function houseHolds(hold: HouseHoldView, room: RoomView): boolean {
  if (hold.state !== "ignored") return hold.state === "held";
  if (hold.holdsValves) return true;
  if (hold.mode !== "vacation") return false;
  const thermostat = room.thermostat;
  if (thermostat?.kind !== "override") return true;
  const before = thermostat.since !== undefined && thermostat.since < hold.since;
  return !before && room.houseModeChange !== "resume_heating";
}

type Doing = Readonly<{
  badge: Exclude<RoomBadge, "problem">;
  text: string;
  target: number | undefined;
  /** A layer above the room's own state decides: an override under it is saved and waits. */
  held: boolean;
}>;

/** The text of a hold, with the saved target of an override that waits under it. */
function withWaiting(text: string, room: RoomView, f: Formats): string {
  if (room.thermostat?.kind !== "override") return text;
  const target = formatTemperature(room.thermostat.target, f.language);
  return `${text}. ${f.t("panel.line.waits", { target })}`;
}

/** The layer that holds the room, in the core's order; undefined: the room's own state does. */
function holding(room: RoomView, f: Formats): Doing | undefined {
  const { t } = f;
  const { window, season, house } = room;
  const off = room.thermostat?.kind === "off";
  if (window !== undefined && (window.state === "open" || window.holdsValves)) {
    const text = windowText(window, room, f);
    return {
      badge: "window",
      text: off ? `${text}. ${t("panel.line.off")}` : withWaiting(text, room, f),
      target: window.holdsValves ? plainTarget(room.windowSettings) : undefined,
      held: true,
    };
  }
  if (off) return undefined;
  if (season !== undefined && seasonHolds(season)) {
    const dropped = season.state === "ignored" && room.thermostat?.kind !== "override";
    const text = t(dropped ? "room.season.ignored" : "room.season.held", {
      prefix: seasonPrefix(season, f),
    });
    return {
      badge: "season_off",
      text: withWaiting(text, room, f),
      target: plainTarget(room.seasonOffSettings),
      held: true,
    };
  }
  if (house !== undefined && houseHolds(house, room)) {
    const dropped = house.state === "ignored" && room.thermostat?.kind !== "override";
    const text = t(dropped ? "room.house.ignored" : "room.house.held", {
      prefix: housePrefix(house, f),
      celsius: formatTemperature(house.celsius, f.language),
    });
    return {
      badge: house.mode,
      text: withWaiting(text, room, f),
      target: house.celsius,
      held: true,
    };
  }
  return undefined;
}

/** Whether the room is warm enough: only when both temperatures are known. */
function reached(
  current: number | undefined,
  target: number | undefined,
): "at_target" | "below_target" | "no_reading" {
  if (current === undefined || target === undefined) return "no_reading";
  return target - current <= AT_TARGET_WITHIN_C + TOLERANCE_C ? "at_target" : "below_target";
}

/** What the room is doing, before its problems are counted. */
function doing(room: RoomView, f: Formats): Doing {
  const { t } = f;
  const thermostat = room.thermostat;
  if (!room.managed) {
    return {
      badge: "not_managed",
      text: t("panel.line.not_managed"),
      target: undefined,
      held: false,
    };
  }
  const hold = holding(room, f);
  if (hold !== undefined) return hold;
  if (thermostat?.kind === "off") {
    return { badge: "off", text: t("panel.line.off"), target: undefined, held: false };
  }
  if (thermostat?.kind === "override") {
    const target = formatTemperature(thermostat.target, f.language);
    return {
      badge: "override",
      text: t("panel.line.override", { target }),
      target: thermostat.target,
      held: false,
    };
  }
  // Without the room's state its target is not known to be in force.
  const target = thermostat === undefined ? undefined : room.target;
  return {
    badge: room.heating === true ? "heating" : reached(room.currentTemperature, target),
    text: t(thermostat === undefined ? "panel.line.unknown" : "room.state.schedule"),
    target,
    held: false,
  };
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

/** Says that a valve lacks a wanted setting; held writes and frozen rooms have the house notice. */
function deliveryText(room: RoomView, t: Translate): string | undefined {
  if (!room.managed) return undefined;
  return room.sync === "pending" || room.sync === "not_holding"
    ? t("panel.line.not_on_valve")
    : undefined;
}

/**
 * A room's status line. The badge is the first that applies of: problem (its worst problem is an
 * error or critical) > not managed > window (open, or holding the valves) > off > season > house
 * mode > override > heating > at, below or without a known target. A hold the room heats through
 * (`resumed`, `suspended`) is passed over. While a hold decides, the target is the hold's, no
 * schedule change is shown, and an override's end is that of the saved change. Times are in the
 * house zone.
 */
export function roomLine(
  room: RoomView,
  state: StateView,
  language: Language,
  nowMs: number,
): RoomLine {
  const t = translator(language);
  const f: Formats = { t, language, state, nowMs };
  const now = doing(room, f);
  const worst = worstProblem(room, state);
  const line = {
    badge: worst !== undefined && worst.severity !== "warning" ? "problem" : now.badge,
    target: now.target,
    text: now.text,
    delivery: deliveryText(room, t),
  } as const;
  const thermostat = room.managed ? room.thermostat : undefined;
  if (thermostat === undefined || thermostat.kind === "schedule") {
    const next = now.held || thermostat === undefined ? undefined : nextChangeText(room, f);
    return { ...line, next, origin: undefined };
  }
  const end = endText(thermostat, f);
  const source = thermostat.origin?.source;
  return {
    ...line,
    next:
      now.held && thermostat.kind === "override" && end !== undefined
        ? t("panel.line.saved_until", { until: end })
        : end,
    origin: source === undefined ? undefined : t(`panel.line.origin.${source}`),
  };
}

/** The parts of a room's line as its card and page show them. */
export function lineText(line: RoomLine): string {
  return [line.text, line.next, line.origin].filter((part) => part !== undefined).join(" · ");
}

/**
 * Why a temperature saved now would only wait, or undefined when it would heat: the first hold on
 * the room, in the core's order, whose manual change is `ignore`. A window, season or house mode
 * with `resume_heating` lets a new change through, whatever it does to the present one.
 */
export function waitingNote(
  room: RoomView,
  state: StateView,
  language: Language,
  nowMs: number,
): string | undefined {
  const t = translator(language);
  const f: Formats = { t, language, state, nowMs };
  const { window, season, house } = room;
  let why: string | undefined;
  if (
    window !== undefined &&
    (window.state === "open" || window.holdsValves) &&
    room.windowSettings?.manualChange === "ignore"
  ) {
    why = t("panel.quick.waits.window");
  } else if (season !== undefined && room.seasonOffSettings?.manualChange === "ignore") {
    why = t("panel.quick.waits.season", { prefix: seasonPrefix(season, f) });
  } else if (house !== undefined && room.houseModeChange === "ignore") {
    why = t("panel.quick.waits.house", {
      mode: t(`house.mode.${house.mode}`),
      celsius: formatTemperature(house.celsius, language),
    });
  }
  return why === undefined ? undefined : `${why} ${t("panel.quick.waits.end")}`;
}

import type {
  EndRequest,
  HouseHoldView,
  OverrideRequest,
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
import { plannedEnd } from "../vacation.ts";
import { NEXT_CHANGE_LEAD_MS, TARGET_STEP } from "./end-choice.ts";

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

/** The problems, the worst first; equals stay in the state's order. */
export function worstFirst(problems: readonly ProblemView[]): readonly ProblemView[] {
  return problems.toSorted((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}

/** The room a problem is about, or whose valve, sensor or contact it is about; undefined: none. */
export function problemRoom(problem: ProblemView, state: StateView): RoomView | undefined {
  return (
    state.rooms.find((room) => concerns(problem, room)) ??
    state.rooms.find(({ roomId }) => roomId === problem.data.roomId)
  );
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
  const end =
    hold.mode === "vacation" && house !== undefined ? plannedEnd(house, f.nowMs) : undefined;
  if (end === "arrival") return f.t("room.house.until_arrival");
  return end === undefined
    ? f.t(`house.mode.${hold.mode}`)
    : f.t("room.house.until", { until: when(end, f) });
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
export function seasonHolds(hold: SeasonHoldView): boolean {
  return hold.state === "held" || (hold.state === "ignored" && hold.holdsValves);
}

/**
 * The house mode decides what the room does. Vacation never sets `holdsValves` (the room's week is
 * replaced instead), so there an `ignored` hold with an override asks what the core asks: an
 * override made before the hold, or under "heats until its end", still heats.
 */
export function houseHolds(hold: HouseHoldView, room: RoomView): boolean {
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

/** What can decide over a room's own state, in the core's order. */
type Layer = "window" | "season" | "house";

/** The layer that decides what the room does now; undefined: the room's own state does. */
export function layerInForce(room: RoomView): Layer | undefined {
  const { window, season, house } = room;
  if (window !== undefined && (window.state === "open" || window.holdsValves)) return "window";
  if (room.thermostat?.kind === "off") return undefined;
  if (season !== undefined && seasonHolds(season)) return "season";
  return house !== undefined && houseHolds(house, room) ? "house" : undefined;
}

/** What the layer in force does to the room; undefined: none is. */
function holding(room: RoomView, f: Formats): Doing | undefined {
  const { t } = f;
  const { window, season, house } = room;
  const layer = layerInForce(room);
  const off = room.thermostat?.kind === "off";
  if (layer === "window" && window !== undefined) {
    const text = windowText(window, room, f);
    return {
      badge: "window",
      text: off ? `${text}. ${t("panel.line.off")}` : withWaiting(text, room, f),
      target: window.holdsValves ? plainTarget(room.windowSettings) : undefined,
      held: true,
    };
  }
  if (layer === "season" && season !== undefined) {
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
  if (layer === "house" && house !== undefined) {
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

/** Whether the room goes down in Vacation: neither its page nor its schedule leaves it out. */
function followsVacation(room: RoomView, state: StateView): boolean {
  const schedule = state.schedules.find(({ id }) => id === room.scheduleId);
  return room.houseModes !== "ignore" && schedule?.document.house_modes?.vacation !== "ignore";
}

/** The next change; one that a planned Vacation brings at its start is not the schedule's. */
function nextChangeText(room: RoomView, f: Formats): string | undefined {
  if (room.nextChangeAt === undefined || room.nextTarget === undefined) return undefined;
  const change = f.t("panel.line.next_change", {
    target: formatTemperature(room.nextTarget, f.language),
    at: when(room.nextChangeAt, f),
  });
  const vacation = f.state.houseMode?.planned?.from === room.nextChangeAt;
  return vacation && followsVacation(room, f.state)
    ? f.t("panel.line.next_vacation", { change })
    : change;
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
 * Whether an open window would hold a temperature saved now. While the room is off the window
 * holds no valve, but it holds them as soon as the room heats again, unless it is past its limit
 * and heating goes on after that. One that just dropped a change says only that, so there the limit
 * is counted from when it opened, as the core counts it.
 */
function windowStands(window: WindowView, room: RoomView, nowMs: number): boolean {
  if (window.state === "open" || window.holdsValves) return true;
  if (room.thermostat?.kind !== "off") return false;
  const settings = room.windowSettings;
  if (window.state === "limit_reached") return settings?.afterLimit === "stay";
  if (window.state !== "dropped") return false;
  const limitMs = settings?.limitMs ?? null;
  const past = limitMs !== null && nowMs - window.since >= limitMs;
  return !past || settings?.afterLimit === "stay";
}

/**
 * Whether the end asked for is the one the override in force has. An end that counts from the save
 * (a length, or the room's longest override) is a new one each time.
 */
function sameEnd(
  end: EndRequest,
  thermostat: ThermostatView,
  room: RoomView,
  nowMs: number,
): boolean {
  if (end.rule !== thermostat.rule) return false;
  const { endsAt, since } = thermostat;
  const cap = room.overrideMaxMs;
  switch (end.rule) {
    case "manual":
      return cap === undefined && endsAt === undefined;
    case "timer":
      return end.until !== undefined && Date.parse(end.until) === endsAt;
    case "next_change": {
      // Without a next change the core takes the room's duration instead.
      if (endsAt === undefined || room.nextChangeAt === undefined) return false;
      // A nearer one is passed over, also when the state is from before it came so near.
      if (endsAt <= nowMs + NEXT_CHANGE_LEAD_MS) return false;
      // The longest override cut it: a new one is cut later, though the state may still name this end.
      const cut = cap !== undefined && since !== undefined && endsAt >= since + cap;
      return !cut && endsAt === room.nextChangeEndAt;
    }
  }
}

/**
 * Whether saving this changes nothing, as the core compares it: the override in force has the same
 * temperature, preset and end rule and, when the request names its end, the same end. It then stays
 * as it is, with its old start.
 */
export function savesNothing(request: OverrideRequest, room: RoomView, nowMs: number): boolean {
  const { thermostat } = room;
  if (thermostat?.kind !== "override" || thermostat.target === undefined) return false;
  const { preset, end } = request;
  if (preset !== thermostat.preset) return false;
  const asked = preset === undefined ? request.target : room.presetTargets?.[preset];
  // A limit may lie between two steps; the core rounds after it holds the target to the limits.
  if (asked === undefined || roundToStep(asked) !== thermostat.target) return false;
  if (end !== undefined) return sameEnd(end, thermostat, room, nowMs);
  return thermostat.rule === (preset === "boost" ? "timer" : room.overrideEnd);
}

/** A temperature as the core rounds it. */
export function roundToStep(celsius: number): number {
  return Math.round(celsius / TARGET_STEP) * TARGET_STEP;
}

/**
 * The layer a temperature saved now would wait under: the first hold on the room, in the core's
 * order, whose manual change is `ignore`; undefined when it would heat. A window, season or house
 * mode with `resume_heating` lets a new change through, whatever it does to the present one.
 * `keptSince`: the start of the override in force when saving keeps it (undefined: saving makes a
 * new one). A season or house mode that began after that lets it heat.
 */
function waitsUnder(
  room: RoomView,
  nowMs: number,
  keptSince: number | undefined,
): Layer | undefined {
  const { window, season, house } = room;
  if (!room.managed) return undefined;
  const holds = (hold: SeasonHoldView | HouseHoldView): boolean =>
    keptSince === undefined || keptSince >= hold.since;
  if (
    window !== undefined &&
    windowStands(window, room, nowMs) &&
    room.windowSettings?.manualChange === "ignore"
  ) {
    return "window";
  }
  if (season !== undefined && room.seasonOffSettings?.manualChange === "ignore" && holds(season)) {
    return "season";
  }
  return house !== undefined && room.houseModeChange === "ignore" && holds(house)
    ? "house"
    : undefined;
}

/** A layer as the waiting note names it. */
type LayerWords = Readonly<{
  /** What it does to the room now; true only while it is the layer in force. */
  now: string;
  /** Its end, after "waits until". */
  until: string;
  /** The temperature it holds the room at; undefined: the state names none. */
  celsius: number | undefined;
}>;

function layerWords(layer: Layer, room: RoomView, f: Formats): LayerWords {
  const { t } = f;
  if (layer === "season" && room.season !== undefined) {
    const prefix = seasonPrefix(room.season, f);
    return {
      now: t("panel.quick.waits.season", { prefix }),
      until: t("panel.quick.waits.until_season", { prefix }),
      celsius: plainTarget(room.seasonOffSettings),
    };
  }
  if (layer === "house" && room.house !== undefined) {
    const mode = t(`house.mode.${room.house.mode}`);
    const { celsius } = room.house;
    return {
      now: t("panel.quick.waits.house", { mode, celsius: formatTemperature(celsius, f.language) }),
      until: t("panel.quick.waits.until_house", { mode }),
      celsius,
    };
  }
  return {
    now: t("panel.quick.waits.window"),
    until: t("panel.quick.waits.until_window"),
    celsius: plainTarget(room.windowSettings),
  };
}

/**
 * Why a temperature saved now would only wait, or undefined when it would heat. It says what holds
 * the room now only when that is the layer it waits for. Else (an earlier override heats through
 * that layer, another layer decides, or the room is off) it says what saving brings: the wait, what
 * the room gets meanwhile, and that an override there is now is replaced. `request` is what Save
 * would send (undefined: not known): one that changes nothing keeps the override and replaces none.
 */
export function waitingNote(
  room: RoomView,
  state: StateView,
  language: Language,
  nowMs: number,
  request: OverrideRequest | undefined,
): string | undefined {
  const t = translator(language);
  const f: Formats = { t, language, state, nowMs };
  const kept = request !== undefined && savesNothing(request, room, nowMs);
  const layer = waitsUnder(room, nowMs, kept ? room.thermostat?.since : undefined);
  if (layer === undefined) return undefined;
  const words = layerWords(layer, room, f);
  const never = t("panel.quick.waits.never");
  const inForce = layerInForce(room);
  if (inForce === layer) return `${words.now} ${t("panel.quick.waits.end")} ${never}`;
  const meanwhile =
    words.celsius === undefined
      ? t("panel.quick.waits.meanwhile_low")
      : t("panel.quick.waits.meanwhile", {
          celsius: formatTemperature(words.celsius, language),
        });
  const thermostat = room.thermostat;
  const replaced = !kept && thermostat?.kind === "override";
  const change = t(replaced ? "panel.quick.waits.replaces" : "panel.quick.waits.later", {
    until: words.until,
    meanwhile,
  });
  const earlier =
    replaced && inForce === undefined
      ? `${t("panel.quick.waits.earlier", {
          target: formatTemperature(thermostat.target, language),
        })} `
      : "";
  return `${earlier}${change} ${never}`;
}

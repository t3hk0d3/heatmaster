import { since } from "./memory.ts";
import type { HeatOutputRef, HeatTiming } from "./model.ts";
import { problemHeatOutputMissing, problemHeatOutputNotFollowing } from "./status.ts";
import type { Problem } from "./status.ts";

/** A command is repeated at most this often while the entity still differs (D11). */
export const HEAT_OUTPUT_REPEAT_MS = 60 * 1000;

/** At this many commands not followed, `heat_output_not_following` is raised (D11). */
export const HEAT_OUTPUT_NOT_FOLLOWING_AFTER = 3;

/** The shortest `max_on` pulse, whatever `min_off` is (D9). */
export const HEAT_OUTPUT_MIN_PULSE_MS = 60 * 1000;

/**
 * A network's decided output state, saved in `state.json`: on or off since an instant, and
 * `pulse` while it is off for the pulse after `max_on` (D9).
 */
export type HeatOutputState = Readonly<{ on: boolean; since: number; pulse: boolean }>;

/** A network with no saved state: off since the epoch. */
export const INITIAL_HEAT_OUTPUT: HeatOutputState = { on: false, since: 0, pulse: false };

/** Why a network's output is in its state. */
export type HeatOutputReason =
  | "demand"
  | "frost_floor"
  | "fail_safe"
  | "on_delay"
  | "min_on"
  | "min_off"
  | "max_on"
  | "idle"
  | "start_hold";

export const HEAT_OUTPUT_REASONS: readonly HeatOutputReason[] = [
  "demand",
  "frost_floor",
  "fail_safe",
  "on_delay",
  "min_on",
  "min_off",
  "max_on",
  "idle",
  "start_hold",
];

/**
 * What a network keeps between ticks, in memory only: since when its hold runs (D8) and since
 * when it has wanted heat without a break.
 */
export type HeatNetworkMemory = Readonly<{
  holdSince: number | undefined;
  wantSince: number | undefined;
}>;

/**
 * What one output keeps between ticks, in memory only (D13): the last command sent and the count
 * of commands the entity has not followed.
 */
export type OutputMemory = Readonly<{
  lastCommand: Readonly<{ on: boolean; at: number }> | undefined;
  unfollowed: number;
}>;

/**
 * One room of a network, for staleness (D6): `seasonHeld` while the season hold holds its valves;
 * `observedAt` is its latest observation (a used sensor's or a managed valve's), undefined if none.
 */
export type RoomObservation = Readonly<{ seasonHeld: boolean; observedAt: number | undefined }>;

/**
 * Whether one network's inputs are stale (D6): every room outside a season hold is unobserved or
 * observed longer ago than `staleAfterMs`. With no such room they are not.
 */
export function inputsStale(
  rooms: readonly RoomObservation[],
  staleAfterMs: number,
  nowMs: number,
): boolean {
  const counted = rooms.filter((room) => !room.seasonHeld);
  return (
    counted.length > 0 &&
    counted.every(
      (room) => room.observedAt === undefined || since(room.observedAt, nowMs) > staleAfterMs,
    )
  );
}

/**
 * A network's start hold (D8). It begins only at a start (a missing memory, with `holdSince` now)
 * or when a valve of the network is undecided (a start, a valve-transport `link_up`, a newly
 * followed valve); stale inputs alone never begin one, so the fail-safe applies at once, but they
 * continue one already running. It lasts at most `staleAfterMs` from `holdSince` and ends
 * (clearing `holdSince`) on a fresh, fully decided tick.
 */
export function heatHold(
  memory: HeatNetworkMemory | undefined,
  stale: boolean,
  undecided: boolean,
  staleAfterMs: number,
  nowMs: number,
): Readonly<{ holding: boolean; memory: HeatNetworkMemory }> {
  const known = memory ?? { holdSince: nowMs, wantSince: undefined };
  if (!stale && !undecided) {
    const cleared = known.holdSince === undefined ? known : { ...known, holdSince: undefined };
    return { holding: false, memory: cleared };
  }
  const holdSince = undecided ? (known.holdSince ?? nowMs) : known.holdSince;
  const held = holdSince === known.holdSince ? known : { ...known, holdSince };
  const holding = holdSince !== undefined && since(holdSince, nowMs) < staleAfterMs;
  return { holding, memory: held };
}

/**
 * One network's inputs to its output step: `counted` calling rooms, any `frost` call, `stale`
 * inputs (D6), the start hold (D8), and whether the fail-safe would have the output on (D7).
 */
export type HouseHeatInput = Readonly<{
  counted: number;
  frost: boolean;
  stale: boolean;
  holding: boolean;
  failSafeOn: boolean;
}>;

/**
 * One network's output step (§5.7, D8, D9). `want` is what the network wants (the saved `on`
 * while it holds); `saved` itself is returned when the state does not change.
 */
export function heatOutputStep(
  saved: HeatOutputState,
  memory: HeatNetworkMemory,
  input: HouseHeatInput,
  timing: HeatTiming,
  nowMs: number,
): Readonly<{
  state: HeatOutputState;
  memory: HeatNetworkMemory;
  reason: HeatOutputReason;
  want: boolean;
}> {
  let want: boolean;
  let why: HeatOutputReason;
  let wantSince: number | undefined;
  if (input.holding) {
    want = saved.on;
    why = "start_hold";
    wantSince = undefined;
  } else {
    want = input.stale ? input.failSafeOn : input.counted >= timing.minRooms || input.frost;
    why = input.stale ? "fail_safe" : input.frost ? "frost_floor" : "demand";
    wantSince = want ? (memory.wantSince ?? nowMs) : undefined;
  }
  const next = wantSince === memory.wantSince ? memory : { ...memory, wantSince };
  const decided = (state: HeatOutputState, reason: HeatOutputReason) => ({
    state,
    memory: next,
    reason,
    want,
  });
  const elapsed = since(saved.since, nowMs);
  if (saved.on && elapsed >= timing.maxOnMs) {
    return decided({ on: false, since: nowMs, pulse: true }, "max_on");
  }
  if (input.holding) return decided(saved, "start_hold");
  if (saved.on) {
    if (want) return decided(saved, why);
    if (elapsed < timing.minOnMs) return decided(saved, "min_on");
    return decided({ on: false, since: nowMs, pulse: false }, "idle");
  }
  if (saved.pulse && elapsed < Math.max(timing.minOffMs, HEAT_OUTPUT_MIN_PULSE_MS)) {
    return decided(saved, "max_on");
  }
  const off = saved.pulse ? { ...saved, pulse: false } : saved;
  if (!want) return decided(off, "idle");
  if (elapsed < timing.minOffMs) return decided(off, "min_off");
  const wantedFor = wantSince === undefined ? 0 : since(wantSince, nowMs);
  if (wantedFor < timing.onDelayMs) return decided(off, "on_delay");
  return decided({ on: true, since: nowMs, pulse: false }, why);
}

/** An output entity's state as Home Assistant shows it; `entityId` is without `ha:`. */
export type HeatOutputReading = Readonly<{
  entityId: string;
  state: "on" | "off" | "unavailable" | "missing";
}>;

/** `held`: "Hold writes" is on; `linkUp`: the Home Assistant link is up. */
export type HeatCommandGates = Readonly<{ held: boolean; linkUp: boolean }>;

const NO_OUTPUT_MEMORY: OutputMemory = { lastCommand: undefined, unfollowed: 0 };

/** The entity id of an output's ref (`ha:<entity id>`). */
export function entityIdOf(ref: string): string {
  return ref.startsWith("ha:") ? ref.slice("ha:".length) : ref;
}

/**
 * The command for one output of a network (D10, D11): the network's decided `on` after the
 * output's `invert`, when the entity shows otherwise, the network is `armed`, writes are not held
 * and the link is up. A new value goes at once; the same value repeats at most every
 * `HEAT_OUTPUT_REPEAT_MS`. `unfollowed` counts the commands sent while the entity differs, and
 * resets on a match or when no command is allowed. Once `HEAT_OUTPUT_NOT_FOLLOWING_AFTER` of them
 * have provably gone unfollowed (a repeat fell due after them), `heat_output_not_following` is
 * raised, and it stays raised while the next repeat waits. An entity reading `missing` or
 * `unavailable` raises `heat_output_missing`, armed or not. With the link down, no reading, or a
 * reading of another entity, nothing is commanded or raised.
 */
export function heatOutputCommand(
  networkId: string,
  output: HeatOutputRef,
  armed: boolean,
  on: boolean,
  reading: HeatOutputReading | undefined,
  gates: HeatCommandGates,
  memory: OutputMemory | undefined,
  nowMs: number,
): Readonly<{
  command: Readonly<{ entity: string; on: boolean }> | undefined;
  memory: OutputMemory;
  problems: readonly Problem[];
}> {
  const entity = entityIdOf(output.entity);
  const known = memory ?? NO_OUTPUT_MEMORY;
  const idle = (problems: readonly Problem[] = []) => ({
    command: undefined,
    memory: known.unfollowed === 0 ? known : { ...known, unfollowed: 0 },
    problems,
  });
  // The latest command counted in `kept` has not yet had its repeat interval to be followed.
  const notFollowing = (kept: OutputMemory): readonly Problem[] =>
    kept.unfollowed - 1 >= HEAT_OUTPUT_NOT_FOLLOWING_AFTER
      ? [problemHeatOutputNotFollowing(entity, networkId, armed)]
      : [];
  if (!gates.linkUp || reading?.entityId !== entity) return idle();
  if (reading.state === "missing" || reading.state === "unavailable") {
    return idle([problemHeatOutputMissing(entity, networkId, reading.state, armed)]);
  }
  const wanted = on !== output.invert;
  if (!armed || gates.held || (reading.state === "on") === wanted) return idle();
  const last = known.lastCommand;
  if (last?.on === wanted && since(last.at, nowMs) < HEAT_OUTPUT_REPEAT_MS) {
    return { command: undefined, memory: known, problems: notFollowing(known) };
  }
  const sent: OutputMemory = {
    lastCommand: { on: wanted, at: nowMs },
    unfollowed: last?.on === wanted ? known.unfollowed + 1 : 1,
  };
  return { command: { entity, on: wanted }, memory: sent, problems: notFollowing(sent) };
}

import { EMPTY_HEALTH_MEMORY, type HealthMemory } from "./health.ts";
import type { RoomHeatMemory } from "./heat-demand.ts";
import type { HeatNetworkMemory, OutputMemory } from "./heat-output.ts";
import type { Group, ValveSpec } from "./settings.ts";
import type { ThermostatWanted } from "./thermostat.ts";
import type { Trails } from "./window.ts";

/**
 * "Do not trust the cached value of this group." `askedAt` is when the valve was last asked to
 * report since the marking; `writtenAt` is when the group was last sent in full since the marking.
 * A schedule whose days are read back is marked by its own day write, with `writtenAt` the write:
 * its days wait for a day ask's answer (plan 3c, S12a).
 */
export type Mark = Readonly<{
  at: number;
  askedAt: number | undefined;
  writtenAt: number | undefined;
}>;

export type WriteRecord = Readonly<{ at: number; marked: boolean }>;

export type GroupMemory = Readonly<{
  desiredKey: string | undefined;
  writes: readonly WriteRecord[];
  mark: Mark | undefined;
  assertedAt: number;
}>;

/**
 * Per valve, in memory only. `asks` holds the times of the refreshes sent since the valve was last
 * heard, oldest first (only the newest 4 are kept; a group's `writes` keeps at most 7, see
 * pacing). `lastWriteAt` is the last write, setpoint write or refresh. `lastPushAt` is
 * the last temperature push since this memory was created; `stopped` does not clear it.
 * `firstAsk` is true until the memory's first refresh. That ask needs no token when the bucket is
 * empty and no free ask went out in the last `REFILL_MS` (`freeAskAt`, kept across a restart), so a
 * valve whose bucket ran dry before a restart is still asked to report at the start.
 * `tokens` pay for every write and refresh but the child lock's, which has a bucket of its own:
 * `lockTokens`, counted at `lockTokensAt`. `correction` is the adapter's correction last written to
 * the valve, until its next thermostat write: that write, once the valve shows the correction, does
 * not count toward not holding (`chargeUncounted`).
 */
export type ValveMemory = Readonly<{
  groups: Readonly<Partial<Record<Group, GroupMemory>>>;
  tokens: number;
  tokensAt: number;
  lockTokens: number;
  lockTokensAt: number;
  lastWriteAt: number | undefined;
  asks: readonly number[];
  firstAsk: boolean;
  freeAskAt: number | undefined;
  nudgeDue: boolean;
  feedValue: number | undefined;
  feedAt: number | undefined;
  lastPushAt: number | undefined;
  feedLostSince: number | undefined;
  equalSince: number | undefined;
  correction: ThermostatWanted | undefined;
}>;

export type RoomMemory = Readonly<{ freshSince: number | undefined }>;

/**
 * What heat demand keeps between ticks (D13, D20), never saved: each planned room's heat memory
 * by room id, each network's by network id, and each output's by entity id (without `ha:`).
 */
export type HeatMemory = Readonly<{
  rooms: ReadonlyMap<string, RoomHeatMemory>;
  networks: ReadonlyMap<string, HeatNetworkMemory>;
  outputs: ReadonlyMap<string, OutputMemory>;
}>;

export const EMPTY_HEAT_MEMORY: HeatMemory = {
  rooms: new Map(),
  networks: new Map(),
  outputs: new Map(),
};

/**
 * `trails` are the room sensors' short trails for the window drop rule (W5); never saved.
 * `unseenSince` is since when nobody can be seen (`presenceUnseen`), undefined while somebody can;
 * it starts again after a restart.
 */
export type Memory = Readonly<{
  valves: ReadonlyMap<string, ValveMemory>;
  rooms: ReadonlyMap<string, RoomMemory>;
  trails: Trails;
  heat: HeatMemory;
  health: HealthMemory;
  unseenSince: number | undefined;
}>;

export const EMPTY_MEMORY: Memory = {
  valves: new Map(),
  rooms: new Map(),
  trails: new Map(),
  heat: EMPTY_HEAT_MEMORY,
  health: EMPTY_HEALTH_MEMORY,
  unseenSince: undefined,
};

/** Tokens a valve starts with in each bucket (*provisional*). */
export const START_TOKENS = 4;

/** Elapsed time from `at` to `nowMs`; a clock that went back counts as zero. */
export function since(at: number, nowMs: number): number {
  return Math.max(0, nowMs - at);
}

function freshMark(nowMs: number): Mark {
  return { at: nowMs, askedAt: undefined, writtenAt: undefined };
}

/** Applies `update` to each group the memory holds, keeping the others as they are. */
function mapGroups(
  vm: ValveMemory,
  update: (group: Group, gm: GroupMemory) => GroupMemory,
): ValveMemory {
  const groups: Partial<Record<Group, GroupMemory>> = {};
  for (const [group, gm] of Object.entries(vm.groups) as [Group, GroupMemory | undefined][]) {
    if (gm !== undefined) groups[group] = update(group, gm);
  }
  return { ...vm, groups };
}

function isReadable(spec: ValveSpec, group: Group): boolean {
  return spec.groups.some((g) => g.group === group && g.readable);
}

export function newValveMemory(spec: ValveSpec, nowMs: number): ValveMemory {
  const groups: Partial<Record<Group, GroupMemory>> = {};
  for (const gs of spec.groups) {
    groups[gs.group] = {
      desiredKey: undefined,
      writes: [],
      mark: freshMark(nowMs),
      assertedAt: nowMs,
    };
  }
  return {
    groups,
    tokens: START_TOKENS,
    tokensAt: nowMs,
    lockTokens: START_TOKENS,
    lockTokensAt: nowMs,
    lastWriteAt: undefined,
    asks: [],
    firstAsk: true,
    freeAskAt: undefined,
    nudgeDue: false,
    feedValue: undefined,
    feedAt: undefined,
    lastPushAt: undefined,
    feedLostSince: undefined,
    equalSince: undefined,
    correction: undefined,
  };
}

function notAfter(at: number, nowMs: number): number;
function notAfter(at: number | undefined, nowMs: number): number | undefined;
function notAfter(at: number | undefined, nowMs: number): number | undefined {
  return at === undefined ? undefined : Math.min(at, nowMs);
}

/**
 * Brings every stamp later than `nowMs` back to `nowMs`; earlier stamps are kept. For a wall clock
 * that was set back: without it, spacing, refills, backoff and holds would wait for the clock.
 */
export function clampToNow(vm: ValveMemory, nowMs: number): ValveMemory {
  const clamped = mapGroups(vm, (_group, gm) => ({
    ...gm,
    writes: gm.writes.map((w) => (w.at > nowMs ? { ...w, at: nowMs } : w)),
    mark:
      gm.mark === undefined
        ? undefined
        : {
            at: notAfter(gm.mark.at, nowMs),
            askedAt: notAfter(gm.mark.askedAt, nowMs),
            writtenAt: notAfter(gm.mark.writtenAt, nowMs),
          },
    assertedAt: notAfter(gm.assertedAt, nowMs),
  }));
  return {
    ...clamped,
    tokensAt: notAfter(vm.tokensAt, nowMs),
    lockTokensAt: notAfter(vm.lockTokensAt, nowMs),
    lastWriteAt: notAfter(vm.lastWriteAt, nowMs),
    asks: vm.asks.map((at) => notAfter(at, nowMs)),
    freeAskAt: notAfter(vm.freeAskAt, nowMs),
    feedAt: notAfter(vm.feedAt, nowMs),
    lastPushAt: notAfter(vm.lastPushAt, nowMs),
    feedLostSince: notAfter(vm.feedLostSince, nowMs),
    equalSince: notAfter(vm.equalSince, nowMs),
  };
}

/** The same for a room: a `freshSince` later than `nowMs` becomes `nowMs`. */
export function clampRoomToNow(rm: RoomMemory, nowMs: number): RoomMemory {
  return { freshSince: notAfter(rm.freshSince, nowMs) };
}

/**
 * The same for heat demand (D22): every `holdSince`, `wantSince`, `lastCommand.at` and
 * `runningSince` later than `nowMs` becomes `nowMs`.
 */
export function clampHeatToNow(heat: HeatMemory, nowMs: number): HeatMemory {
  const rooms = new Map<string, RoomHeatMemory>();
  for (const [roomId, room] of heat.rooms) {
    const runningSince = new Map(
      [...room.runningSince].map(([valveId, at]) => [valveId, notAfter(at, nowMs)]),
    );
    rooms.set(roomId, { ...room, runningSince });
  }
  const networks = new Map<string, HeatNetworkMemory>();
  for (const [networkId, network] of heat.networks) {
    networks.set(networkId, {
      holdSince: notAfter(network.holdSince, nowMs),
      wantSince: notAfter(network.wantSince, nowMs),
    });
  }
  const outputs = new Map<string, OutputMemory>();
  for (const [entity, output] of heat.outputs) {
    const last = output.lastCommand;
    outputs.set(entity, {
      ...output,
      lastCommand: last === undefined ? undefined : { ...last, at: notAfter(last.at, nowMs) },
    });
  }
  return { rooms, networks, outputs };
}

/**
 * Sets a fresh mark on each named group that has none, or whose mark was acted on (asked or
 * written). A mark not acted on yet is kept. Groups the memory does not hold are skipped.
 */
export function mark(vm: ValveMemory, groups: Iterable<Group>, nowMs: number): ValveMemory {
  const named = new Set(groups);
  return mapGroups(vm, (group, gm) => {
    if (!named.has(group)) return gm;
    const m = gm.mark;
    if (m !== undefined && m.askedAt === undefined && m.writtenAt === undefined) return gm;
    return { ...gm, mark: freshMark(nowMs) };
  });
}

/** Marks each unmarked group whose `maxAgeMs` is set and has passed since `assertedAt`. */
export function markByAge(vm: ValveMemory, spec: ValveSpec, nowMs: number): ValveMemory {
  const due: Group[] = [];
  for (const gs of spec.groups) {
    const gm = vm.groups[gs.group];
    if (gm === undefined || gm.mark !== undefined || gs.maxAgeMs === undefined) continue;
    if (since(gm.assertedAt, nowMs) >= gs.maxAgeMs) due.push(gs.group);
  }
  return due.length === 0 ? vm : mark(vm, due, nowMs);
}

/** Empties `asks`. Called whenever the valve is heard. */
export function noteHeard(vm: ValveMemory): ValveMemory {
  return { ...vm, asks: [] };
}

/**
 * Removes a readable group's mark when it was asked strictly before `heardAt`, and an unreadable
 * group's mark when it was written strictly before `heardAt`; each removal sets `assertedAt`.
 */
export function clearMarks(vm: ValveMemory, spec: ValveSpec, heardAt: number): ValveMemory {
  return mapGroups(vm, (group, gm) => {
    const m = gm.mark;
    if (m === undefined) return gm;
    const evidence = isReadable(spec, group) ? m.askedAt : m.writtenAt;
    if (evidence === undefined || evidence >= heardAt) return gm;
    return { ...gm, mark: undefined, assertedAt: heardAt };
  });
}

/** An unreadable, marked group of a valve heard at or after the marking: send it in full. */
export function markedReady(
  vm: ValveMemory,
  spec: ValveSpec,
  group: Group,
  heardAt: number | undefined,
): boolean {
  const m = vm.groups[group]?.mark;
  if (m === undefined || isReadable(spec, group)) return false;
  return heardAt !== undefined && heardAt >= m.at;
}

/**
 * True when a readable group is marked, or an unreadable group is marked and the valve was not
 * heard at or after the marking.
 */
export function needsAsk(vm: ValveMemory, spec: ValveSpec, heardAt: number | undefined): boolean {
  return spec.groups.some((gs) => {
    const m = vm.groups[gs.group]?.mark;
    if (m === undefined) return false;
    if (gs.readable) return true;
    return heardAt === undefined || heardAt < m.at;
  });
}

/**
 * `current` with the `thermostat` group's memory, its last `correction` and the token state
 * (`tokens`, `tokensAt`, `lastWriteAt`) of `start`, for a publish that was held back behind a
 * failed save (R20): a thermostat publish is as if it had never been charged. The rest of `current`
 * (a push sent, other groups) is kept. A `start` without a thermostat group gives a result without
 * one.
 */
export function restoreThermostatGroup(current: ValveMemory, start: ValveMemory): ValveMemory {
  const groups: Partial<Record<Group, GroupMemory>> = { ...current.groups };
  if (start.groups.thermostat === undefined) delete groups.thermostat;
  else groups.thermostat = start.groups.thermostat;
  return {
    ...current,
    groups,
    tokens: start.tokens,
    tokensAt: start.tokensAt,
    lastWriteAt: start.lastWriteAt,
    correction: start.correction,
  };
}

/**
 * The memory of a valve to which nothing of a tick's effects went out: `start`, the one the tick
 * began with, so that nothing is owed for what waits behind a failed save (K1c). `ticked` is the
 * tick's own result. Where `current` is another one, something happened while the effects ran, and
 * that is kept: the stamp of a direct ask, as it spaces the next request, and the marks of a
 * resync, as a person asked for them.
 */
export function restoreUnsent(
  current: ValveMemory,
  ticked: ValveMemory | undefined,
  start: ValveMemory,
): ValveMemory {
  if (current === ticked) return start;
  const restored = mapGroups(start, (group, gm) => {
    const kept = current.groups[group]?.mark;
    return kept === undefined || kept === ticked?.groups[group]?.mark ? gm : { ...gm, mark: kept };
  });
  return { ...restored, lastWriteAt: current.lastWriteAt };
}

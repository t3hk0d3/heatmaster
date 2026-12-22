import type { RoomView, StateView, SyncReason, SyncState } from "@heatmaster/core";

/**
 * Whether the valves of a schedule's rooms are up to date. `rooms` are all that use it; the counts
 * and `waiting` cover the valves of the managed ones only, and `worst` is undefined without any.
 */
export type ScheduleSync = Readonly<{
  rooms: readonly RoomView[];
  valves: number;
  inSync: number;
  waiting: readonly Readonly<{
    valveId: string;
    name: string;
    sync: SyncState;
    reason: SyncReason | undefined;
  }>[];
  worst: SyncState | undefined;
}>;

// The page may import only types from the core, so its order is repeated here: worst first.
const SYNC_ORDER: readonly SyncState[] = [
  "frozen",
  "not_holding",
  "held",
  "unverified",
  "pending",
  "in_sync",
];

export function scheduleSync(state: StateView, scheduleId: string): ScheduleSync {
  const rooms = state.rooms.filter((room) => room.scheduleId === scheduleId);
  const byId = new Map(state.valves.map((valve) => [valve.valveId, valve]));
  const valves = rooms
    .filter((room) => room.managed)
    .flatMap((room) => room.valveIds)
    .map((valveId) => {
      const valve = byId.get(valveId);
      return {
        valveId,
        name: valve?.name ?? valveId,
        // As the server says of a room's valve it has no status for.
        sync: valve?.sync ?? "unverified",
        reason: valve?.syncReason,
      };
    });
  const waiting = valves.filter((valve) => valve.sync !== "in_sync");
  return {
    rooms,
    valves: valves.length,
    inSync: valves.length - waiting.length,
    waiting,
    worst: SYNC_ORDER.find((sync) => valves.some((valve) => valve.sync === sync)),
  };
}

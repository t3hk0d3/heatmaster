import type { ChildLockPolicy, ChildLockSource, RoomEntry, Schedule, Settings } from "./model.ts";

/**
 * The child-lock policy of a room and the level it comes from: the first one set among the room's
 * entry, its schedule and the house. The house always has one, so `house` is the fallback.
 */
export function effectiveChildLock(
  entry: RoomEntry | undefined,
  schedule: Schedule | undefined,
  settings: Settings,
): Readonly<{ policy: ChildLockPolicy; source: ChildLockSource }> {
  if (entry?.childLock !== undefined) return { policy: entry.childLock, source: "room" };
  if (schedule?.childLock !== undefined) return { policy: schedule.childLock, source: "schedule" };
  return { policy: settings.childLock, source: "house" };
}

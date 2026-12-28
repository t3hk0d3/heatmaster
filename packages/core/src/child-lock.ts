import type {
  ChildLockPolicy,
  ChildLockSource,
  HouseMode,
  RoomEntry,
  Schedule,
  Settings,
} from "./model.ts";
import type { LockState } from "./settings.ts";

/** What to do with a valve's `child_lock` original in the ledger. */
export type LockEdit =
  | Readonly<{ kind: "keep" }>
  | Readonly<{ kind: "capture"; value: LockState }>
  | Readonly<{ kind: "drop" }>;

/** `wanted` undefined: the valve's lock is left alone. */
export type ChildLockStep = Readonly<{ wanted: LockState | undefined; edit: LockEdit }>;

const KEEP: LockEdit = { kind: "keep" };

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

/**
 * The lock a policy other than `off` wants (C2); undefined while the house's mode is unknown.
 * `when_away` opens in every mode while nobody can be seen (K2): the house would not notice a
 * family that comes home, and they must be able to turn the heating up at the valve.
 */
function targetOf(
  policy: Exclude<ChildLockPolicy, "off">,
  houseMode: HouseMode | undefined,
  seen: boolean,
): LockState | undefined {
  if (policy === "always") return "locked";
  if (!seen) return "unlocked";
  if (houseMode === undefined) return undefined;
  return houseMode === "home" ? "unlocked" : "locked";
}

/**
 * One managed valve's child lock this tick. `seen` is false once the house could see nobody for
 * `PRESENCE_HOLD_MS`. `shown` is the lock the valve shows and `original` the one its record keeps.
 * `off` never writes the lock and drops the original (C4). Any other policy
 * first captures what the valve shows, once, and wants nothing until it has an original (C3).
 */
export function childLockStep(
  policy: ChildLockPolicy,
  houseMode: HouseMode | undefined,
  seen: boolean,
  shown: LockState | undefined,
  original: LockState | undefined,
): ChildLockStep {
  if (policy === "off") {
    return { wanted: undefined, edit: original === undefined ? KEEP : { kind: "drop" } };
  }
  const wanted = targetOf(policy, houseMode, seen);
  if (original !== undefined) return { wanted, edit: KEEP };
  if (shown === undefined) return { wanted: undefined, edit: KEEP };
  return { wanted, edit: { kind: "capture", value: shown } };
}

import { EMPTY_READINGS, groupOf, mergeReadings } from "./settings.ts";
import type { Readings, SettingKey, SettingValue, SettingValues } from "./settings.ts";

/** A valve unheard for this long is silent. */
export const VALVE_SILENT_AFTER_MS = 2 * 60 * 60 * 1000;

/**
 * How long after a change of the edit group a message's days may still be the previous group's
 * (M4, M24: the valve reports the new group's days about 1.2 s after the change).
 */
export const EDIT_GROUP_SETTLE_MS = 15 * 1000;

/**
 * - `heardAt`: when the device itself last spoke, on the server's clock.
 * - `messageAt`: when the latest message about it arrived since start; `undefined` until the first.
 * - `since`: the start, or the last time the link came back.
 * - `editGroupChangedAt`: when the last message arrived whose edit group differed from the known
 *   one; `undefined` when none did since the start (the first known edit group is no change).
 */
export type DeviceState = Readonly<{
  values: SettingValues;
  readings: Readings;
  lifeToken: string | undefined;
  heardAt: number | undefined;
  messageAt: number | undefined;
  since: number;
  editGroupChangedAt: number | undefined;
}>;

/**
 * What a binding makes of one message. A key mapped to `null` was present but unreadable; a key
 * that is absent was not in the message. `groupDays`: the message's days belong to the edit group
 * it names (the TRV-ZBT's group 3), so they count only from a heard message after the edit group
 * settled; false for every other binding, whose days always count.
 */
export type Decoded = Readonly<{
  values: Readonly<Partial<Record<SettingKey, SettingValue | null>>>;
  readings: Readings;
  groupDays: boolean;
}>;

export type Liveness = "unknown" | "live" | "silent";

export function newState(nowMs: number): DeviceState {
  return {
    values: {},
    readings: EMPTY_READINGS,
    lifeToken: undefined,
    heardAt: undefined,
    messageAt: undefined,
    since: nowMs,
    editGroupChangedAt: undefined,
  };
}

function mergeValues(old: SettingValues, fresh: Decoded["values"]): SettingValues {
  const values: Partial<Record<SettingKey, SettingValue>> = {};
  const keys = new Set([...Object.keys(old), ...Object.keys(fresh)]) as Set<SettingKey>;
  for (const key of keys) {
    // A key holding undefined counts as absent; null removes the stored value.
    const given = Object.hasOwn(fresh, key) ? fresh[key] : undefined;
    const value = given === undefined ? old[key] : given;
    if (value !== null && value !== undefined) values[key] = value;
  }
  return values;
}

/**
 * A message counts as heard when its token is set and differs from a stored one; the first token
 * after a start or a link coming back is only stored.
 */
export function countsAsHeard(state: DeviceState, lifeToken: string | undefined): boolean {
  return lifeToken !== undefined && state.lifeToken !== undefined && lifeToken !== state.lifeToken;
}

/** `values` without the day keys. */
function withoutDays(values: Decoded["values"]): Decoded["values"] {
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => groupOf(key as SettingKey) !== "schedule"),
  );
}

/**
 * Merges one message. The device is heard when the token is set and differs from a stored one;
 * the first token after a start or a link coming back is only stored. The flag is true when the
 * device was silent before the message and is heard now.
 *
 * Group days (`groupDays`) are merged only from a heard message, and not within
 * `EDIT_GROUP_SETTLE_MS` of a change of the edit group (this message's included): until then a
 * message may carry the previous group's days, or Zigbee2MQTT's cache. Otherwise the stored days
 * are kept.
 */
export function onMessage(
  state: DeviceState,
  decoded: Decoded,
  lifeToken: string | undefined,
  nowMs: number,
  silentAfterMs: number,
): readonly [DeviceState, boolean] {
  const wasSilent = liveness(state, nowMs, silentAfterMs) === "silent";
  const heard = countsAsHeard(state, lifeToken);
  const known = state.readings.editGroup;
  const named = decoded.readings.editGroup;
  const changed = known !== undefined && named !== undefined && named !== known;
  const changedAt = changed ? nowMs : state.editGroupChangedAt;
  const keepDays =
    !decoded.groupDays ||
    (heard && (changedAt === undefined || nowMs - changedAt >= EDIT_GROUP_SETTLE_MS));
  const next: DeviceState = {
    values: mergeValues(state.values, keepDays ? decoded.values : withoutDays(decoded.values)),
    readings: mergeReadings(state.readings, decoded.readings),
    lifeToken: lifeToken ?? state.lifeToken,
    heardAt: heard ? nowMs : state.heardAt,
    messageAt: nowMs,
    since: state.since,
    editGroupChangedAt: changedAt,
  };
  return [next, wasSilent && heard];
}

/**
 * Forgets the token and `heardAt`; keeps values, readings and `messageAt`. An `editGroupChangedAt`
 * later than now (a wall clock set back) becomes now.
 */
export function onLinkUp(state: DeviceState, nowMs: number): DeviceState {
  const changedAt = state.editGroupChangedAt;
  return {
    ...state,
    lifeToken: undefined,
    heardAt: undefined,
    since: nowMs,
    editGroupChangedAt: changedAt === undefined ? undefined : Math.min(changedAt, nowMs),
  };
}

/** Silent past `silentAfterMs` since the device was heard (or since `since`); else live or unknown. */
export function liveness(state: DeviceState, nowMs: number, silentAfterMs: number): Liveness {
  const last = state.heardAt ?? state.since;
  if (nowMs - last > silentAfterMs) return "silent";
  return state.heardAt === undefined ? "unknown" : "live";
}

import type { PresenceSettings } from "./model.ts";
import { problemTrackerMissing, problemZoneMissing, type Problem } from "./status.ts";

/** How long the last verdict is kept while the link is lost or no tracker reports (H4). */
export const PRESENCE_HOLD_MS = 10 * 60 * 1000;

/**
 * What the link read for one tracker or keep-home entity. `state` undefined: the entity is absent
 * from Home Assistant. `lastState` is the last reporting state (not `unavailable`/`unknown`).
 * `lastAt` is the instant the home value last changed between reporting states (H3): a pass
 * through `unavailable` back to the same value keeps it, and so does a move between two not-home
 * states.
 */
export type TrackerReading = Readonly<{
  state: string | undefined;
  lastState: string | undefined;
  lastAt: number | undefined;
}>;

/**
 * `readings` is keyed by ref (`ha:<entity id>`) and covers trackers and keep-home entities;
 * `zoneNames` by zone ref, undefined when the zone is absent. `up` is false while the link is lost
 * or not yet loaded, and `lostAt` is when the loss began (read only while `up` is false).
 */
export type PresenceInput = Readonly<{
  up: boolean;
  lostAt: number | undefined;
  readings: ReadonlyMap<string, TrackerReading>;
  zoneNames: ReadonlyMap<string, string | undefined>;
}>;

export type PresenceReason =
  "untracked" | "keep_home" | "trackers" | "held" | "link_lost" | "no_report";

/** Saved between steps (in `HouseState.presence`). */
export type PresenceMemo = Readonly<{
  occupied: boolean;
  unknownSince: number | undefined;
  lostAt: number | undefined;
}>;

/**
 * `home` lists the refs counted home (trackers, then keep-home entities, in config order),
 * `reporting` the trackers not ignored, `latestChangeAt` the latest instant a reporting tracker's
 * home value changed.
 */
export type PresenceVerdict = Readonly<{
  tracked: boolean;
  occupied: boolean;
  reason: PresenceReason;
  home: readonly string[];
  reporting: number;
  latestChangeAt: number | undefined;
}>;

const NOT_REPORTING: readonly (string | undefined)[] = ["unavailable", "unknown", undefined];
const ZONE_DOMAINS: readonly string[] = ["person", "device_tracker", "group"];

function domainOf(ref: string): string {
  const entity = ref.startsWith("ha:") ? ref.slice(3) : ref;
  const dot = entity.indexOf(".");
  return dot < 0 ? entity : entity.slice(0, dot);
}

/**
 * Whether a tracker counts as home (H3); undefined when it is ignored (unavailable, unknown or
 * absent). A `person`, `device_tracker` or `group` is home in state `home` or in the friendly name
 * of a listed home zone (`zoneNames` holds the listed home zones); any other domain is home in state `on`.
 */
export function trackerHome(
  ref: string,
  reading: TrackerReading,
  zoneNames: ReadonlyMap<string, string | undefined>,
): boolean | undefined {
  const { state } = reading;
  if (state === undefined || NOT_REPORTING.includes(state)) return undefined;
  if (!ZONE_DOMAINS.includes(domainOf(ref))) return state === "on";
  if (state === "home") return true;
  for (const name of zoneNames.values()) if (name !== undefined && name === state) return true;
  return false;
}

function memoEquals(a: PresenceMemo | undefined, b: PresenceMemo): boolean {
  if (a === undefined) return false;
  return a.occupied === b.occupied && a.unknownSince === b.unknownSince && a.lostAt === b.lostAt;
}

/**
 * The house's presence verdict (H4) and the memo to save. `input` undefined: no Home Assistant link
 * is configured, so the house is `untracked`, or `link_lost` at once when trackers are configured.
 * The memo is the same object when nothing changes.
 */
export function presenceStep(
  settings: PresenceSettings,
  input: PresenceInput | undefined,
  memo: PresenceMemo | undefined,
  nowMs: number,
): Readonly<{ verdict: PresenceVerdict; memo: PresenceMemo | undefined }> {
  const up = input?.up === true;
  const readings = input?.readings ?? new Map<string, TrackerReading>();
  // Only the names of the listed home zones count, not every zone the link knows.
  const zoneNames = new Map<string, string | undefined>(
    settings.homeZones.map((ref) => [ref, input?.zoneNames.get(ref)]),
  );

  const home: string[] = [];
  let reporting = 0;
  let latestChangeAt: number | undefined;
  if (up) {
    for (const ref of settings.trackers) {
      const reading = readings.get(ref);
      const isHome = reading === undefined ? undefined : trackerHome(ref, reading, zoneNames);
      if (reading === undefined || isHome === undefined) continue;
      reporting += 1;
      if (isHome) home.push(ref);
      if (reading.lastAt !== undefined) {
        latestChangeAt = Math.max(latestChangeAt ?? reading.lastAt, reading.lastAt);
      }
    }
  }
  const keepHomeOn = settings.keepHome.filter((ref) => readings.get(ref)?.state === "on");
  for (const ref of keepHomeOn) if (!home.includes(ref)) home.push(ref);

  const verdictOf = (occupied: boolean, reason: PresenceReason): PresenceVerdict => ({
    tracked: settings.trackers.length > 0,
    occupied,
    reason,
    home,
    reporting,
    latestChangeAt,
  });

  if (keepHomeOn.length > 0) {
    const next: PresenceMemo = {
      occupied: true,
      unknownSince: undefined,
      lostAt: memo?.lostAt ?? (up ? undefined : input?.lostAt),
    };
    return {
      verdict: verdictOf(true, "keep_home"),
      memo: memoEquals(memo, next) ? memo : next,
    };
  }
  if (settings.trackers.length === 0) {
    return { verdict: { ...verdictOf(true, "untracked"), tracked: false }, memo };
  }
  if (input === undefined) return { verdict: verdictOf(true, "link_lost"), memo };

  if (!up || reporting === 0) {
    const since = memo?.unknownSince ?? (up ? nowMs : (input.lostAt ?? nowMs));
    const lostAt = memo?.lostAt ?? (up ? undefined : input.lostAt);
    const held = nowMs - since < PRESENCE_HOLD_MS;
    const occupied = held ? (memo?.occupied ?? true) : true;
    const reason: PresenceReason = held ? "held" : up ? "no_report" : "link_lost";
    const next: PresenceMemo = { occupied, unknownSince: since, lostAt };
    return {
      verdict: verdictOf(held ? occupied : true, reason),
      memo: memoEquals(memo, next) ? memo : next,
    };
  }

  const occupied = home.some((ref) => settings.trackers.includes(ref));
  const next: PresenceMemo = { occupied, unknownSince: undefined, lostAt: memo?.lostAt };
  return {
    verdict: verdictOf(occupied, "trackers"),
    memo: memoEquals(memo, next) ? memo : next,
  };
}

/**
 * `tracker_missing` for a tracker or keep-home entity absent from Home Assistant (no reading, or
 * a reading with no state), `zone_missing`
 * for an absent home zone (only while trackers are configured, the only case a zone matters). None
 * while the house is frozen, the link is down or no link is configured.
 */
export function presenceProblems(
  settings: PresenceSettings,
  input: PresenceInput | undefined,
  frozen: boolean,
): readonly Problem[] {
  if (input === undefined || !input.up || frozen) return [];
  const problems: Problem[] = [];
  const seen = new Set<string>();
  for (const ref of [...settings.trackers, ...settings.keepHome]) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    const reading = input.readings.get(ref);
    if (reading?.state === undefined) problems.push(problemTrackerMissing(ref));
  }
  if (settings.trackers.length > 0) {
    for (const ref of settings.homeZones) {
      if (input.zoneNames.get(ref) === undefined) problems.push(problemZoneMissing(ref));
    }
  }
  return problems;
}

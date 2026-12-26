import type { PresenceSettings } from "./model.ts";
import { problemTrackerMissing, problemZoneMissing, type Problem } from "./status.ts";

/**
 * How long the last verdict is kept while the link is lost or no tracker reports (H4), how long a
 * silent tracker keeps its last reported value where `unreporting` is `home` or `away`, and how long
 * nobody can be seen before the child lock of `when_away` opens (K2).
 */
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

/**
 * What is saved of a tracker while `unreporting` is not `ignore` (H3). `home`: whether its last
 * reported value was home; undefined while it never reported. `silentSince`: the first step with
 * the link up that saw it `unavailable` or `unknown`; undefined while it reports, and
 * `SINCE_LINK_BACK` from a lost link that a silence of less than `PRESENCE_HOLD_MS` began before,
 * until the link is back.
 */
export type TrackerMemo = Readonly<{ home: boolean | undefined; silentSince: number | undefined }>;

/**
 * Saved between steps (in `HouseState.presence`). `far`: the trackers whose last reported place was
 * neither home nor near home, in config order; empty without near zones. `trackers`: what is kept
 * of each tracker, by ref; empty while `unreporting` is `ignore`.
 */
export type PresenceMemo = Readonly<{
  occupied: boolean;
  unknownSince: number | undefined;
  lostAt: number | undefined;
  far: readonly string[];
  trackers: ReadonlyMap<string, TrackerMemo>;
}>;

/**
 * Where a tracker is. `not_reporting`: its state is `unavailable` or `unknown`, or the link is
 * down; `missing`: Home Assistant does not have it.
 */
export type TrackerStatus = "home" | "near" | "away" | "not_reporting" | "missing";

/**
 * `home` lists the refs counted home (trackers, then keep-home entities, in config order),
 * `reporting` counts the trackers that report. `latestChangeAt` is the latest instant at which the
 * home value changed of a tracker that reports, or of a silent one that counts as its last reported
 * value; undefined while no tracker counts. `trackers` holds every tracker in config order and what
 * it counts as (`countsHome` undefined: it is left out). `entered`: in this step a tracker came from
 * far into a near zone (H1). `homeReported`: a tracker that reports now is home (H5), whatever the
 * reason; false while the link is not up, and for a silent tracker that counts as home.
 * `keepHome`: every keep-home entity in config order and whether it is on; undefined where that is not
 * known. One that was on when the link was lost still counts, and says so.
 * `silentAtHome`: a tracker that says nothing now last reported home, whatever it counts as; false
 * while the link is not up. With `ignore` only the link knows it, so not over a restart.
 * `lastLeftAt`: the latest leaving (H5), the newest `lastAt` among the trackers whose last reported
 * value is not home, with `ignore` only among those that report; undefined while the link is not up.
 */
export type PresenceVerdict = Readonly<{
  tracked: boolean;
  occupied: boolean;
  reason: PresenceReason;
  home: readonly string[];
  reporting: number;
  latestChangeAt: number | undefined;
  trackers: readonly Readonly<{
    ref: string;
    status: TrackerStatus;
    countsHome: boolean | undefined;
  }>[];
  keepHome: readonly Readonly<{ ref: string; on: boolean | undefined }>[];
  entered: boolean;
  homeReported: boolean;
  silentAtHome: boolean;
  lastLeftAt: number | undefined;
}>;

/** `TrackerMemo.silentSince` once the link was lost: the time counts from the first step with it back. */
const SINCE_LINK_BACK = 0;

const NOT_REPORTING: readonly (string | undefined)[] = ["unavailable", "unknown", undefined];
/** What Home Assistant shows of a tracker that is in no zone. */
const IN_NO_ZONE = "not_home";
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

/** Where a tracker is while the link is up; `nearNames` are the friendly names of the near zones. */
function trackerStatus(
  ref: string,
  reading: TrackerReading | undefined,
  zoneNames: ReadonlyMap<string, string | undefined>,
  nearNames: ReadonlySet<string>,
): TrackerStatus {
  if (reading?.state === undefined) return "missing";
  const home = trackerHome(ref, reading, zoneNames);
  if (home === undefined) return "not_reporting";
  if (home) return "home";
  return ZONE_DOMAINS.includes(domainOf(ref)) && nearNames.has(reading.state) ? "near" : "away";
}

/**
 * Whether the last state a silent tracker reported was home; undefined while that is not known:
 * the link has none, or a home zone has no name now, which this state may be.
 */
function lastHome(
  ref: string,
  reading: TrackerReading | undefined,
  zoneNames: ReadonlyMap<string, string | undefined>,
): boolean | undefined {
  if (reading === undefined) return undefined;
  const home = trackerHome(ref, { ...reading, state: reading.lastState }, zoneNames);
  const nameless = [...zoneNames.values()].includes(undefined);
  const unsure =
    nameless && ZONE_DOMAINS.includes(domainOf(ref)) && reading.lastState !== IN_NO_ZONE;
  return home === false && unsure ? undefined : home;
}

/** Whether two memos hold the same, so that an unchanged one is not saved again. */
export function sameMemo(a: PresenceMemo | undefined, b: PresenceMemo | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.occupied === b.occupied &&
    a.unknownSince === b.unknownSince &&
    a.lostAt === b.lostAt &&
    a.far.length === b.far.length &&
    a.far.every((ref, i) => ref === b.far[i]) &&
    a.trackers.size === b.trackers.size &&
    [...a.trackers].every(([ref, kept]) => {
      const other = b.trackers.get(ref);
      return (
        other !== undefined && kept.home === other.home && kept.silentSince === other.silentSince
      );
    })
  );
}

/**
 * What to keep of the trackers after this step (H3), from what the memo kept. While the link is
 * not up it is kept as it is, except that a lost link starts the time of a silence again that had
 * not run out when the link was lost.
 */
function trackersStep(
  settings: PresenceSettings,
  statuses: ReadonlyMap<string, TrackerStatus>,
  input: PresenceInput | undefined,
  zoneNames: ReadonlyMap<string, string | undefined>,
  before: ReadonlyMap<string, TrackerMemo>,
  nowMs: number,
): ReadonlyMap<string, TrackerMemo> {
  const next = new Map<string, TrackerMemo>();
  if (settings.unreporting === "ignore") return next;
  for (const [ref, status] of statuses) {
    const kept = before.get(ref);
    if (input?.up !== true) {
      if (kept === undefined) continue;
      const lostAt = input?.lostAt;
      const { silentSince } = kept;
      const restarts =
        lostAt !== undefined &&
        silentSince !== undefined &&
        lostAt - silentSince < PRESENCE_HOLD_MS;
      next.set(ref, restarts ? { ...kept, silentSince: SINCE_LINK_BACK } : kept);
    } else if (status === "missing") {
      if (kept !== undefined) next.set(ref, kept);
    } else if (status === "not_reporting") {
      // The link keeps the last reported state, but not over a restart of the server.
      const last = lastHome(ref, input.readings.get(ref), zoneNames);
      const since = kept?.silentSince;
      // Another value than the one kept: it reported in between, so this is a new silence.
      const goesOn =
        since !== undefined &&
        since !== SINCE_LINK_BACK &&
        (last === undefined || last === kept?.home);
      next.set(ref, { home: last ?? kept?.home, silentSince: goesOn ? since : nowMs });
    } else {
      next.set(ref, { home: status === "home", silentSince: undefined });
    }
  }
  return next;
}

/**
 * Who is far after this step, and whether a tracker entered a near zone in it (H1). A tracker that
 * says nothing now stays far unless its last reported place says otherwise. Nobody becomes far
 * while a near zone has no name, as a tracker in it cannot be told from one elsewhere. A tracker
 * near home whose home value changed since the link was lost was home meanwhile: it is leaving.
 */
function farStep(
  settings: PresenceSettings,
  input: PresenceInput | undefined,
  memo: PresenceMemo | undefined,
  placeOf: (ref: string, reading: TrackerReading | undefined) => TrackerStatus,
): Readonly<{ far: readonly string[]; entered: boolean }> {
  if (settings.nearZones.length === 0) return { far: [], entered: false };
  const named = settings.nearZones.every((ref) => input?.zoneNames.get(ref) !== undefined);
  let entered = false;
  const far = settings.trackers.filter((ref) => {
    const wasFar = memo?.far.includes(ref) === true;
    if (input?.up !== true) return wasFar;
    const reading = input.readings.get(ref);
    const now = placeOf(ref, reading);
    const silent = now === "not_reporting" || now === "missing";
    const place =
      silent && reading !== undefined
        ? placeOf(ref, { ...reading, state: reading.lastState })
        : now;
    if (place === "home") return false;
    if (place === "away") return wasFar || named;
    if (place !== "near") return wasFar;
    const leaving =
      memo?.lostAt !== undefined && reading?.lastAt !== undefined && reading.lastAt >= memo.lostAt;
    if (!wasFar || leaving) return false;
    if (!silent) entered = true;
    return silent;
  });
  return { far, entered };
}

/**
 * The house's presence verdict (H4) and the memo to save. `input` undefined: no Home Assistant link
 * is configured, so the house is `untracked`, or `link_lost` at once when trackers are configured.
 * The memo is the same object when nothing changes.
 *
 * The trackers decide while one of them reports, and with `unreporting: home` also while only
 * silent ones count; else the last verdict is held for `PRESENCE_HOLD_MS`, and then the house is
 * occupied.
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
  const nearNames = new Set(
    settings.nearZones
      .map((ref) => input?.zoneNames.get(ref))
      .filter((name): name is string => name !== undefined),
  );
  const placeOf = (ref: string, reading: TrackerReading | undefined): TrackerStatus =>
    trackerStatus(ref, reading, zoneNames, nearNames);
  const statuses = new Map<string, TrackerStatus>(
    settings.trackers.map((ref) => [ref, up ? placeOf(ref, readings.get(ref)) : "not_reporting"]),
  );
  const { far, entered } = farStep(settings, input, memo, placeOf);
  const kept = trackersStep(
    settings,
    statuses,
    input,
    zoneNames,
    memo?.trackers ?? new Map<string, TrackerMemo>(),
    nowMs,
  );

  /** What a tracker counts as; undefined: it is left out (H3). */
  const countsHome = (ref: string, status: TrackerStatus): boolean | undefined => {
    if (status === "home") return true;
    if (status === "near" || status === "away") return false;
    const { home, silentSince } = kept.get(ref) ?? {};
    if (status === "missing" || silentSince === undefined) return undefined;
    return nowMs - silentSince < PRESENCE_HOLD_MS ? home : settings.unreporting === "home";
  };
  const counts = new Map(
    [...statuses].map(([ref, status]) => [ref, up ? countsHome(ref, status) : undefined]),
  );
  const reporting = [...statuses.values()].filter(
    (status) => status !== "not_reporting" && status !== "missing",
  ).length;
  // With `away`, trackers that are all silent count for nothing (H4).
  const decided =
    reporting > 0 ||
    (settings.unreporting === "home" && [...counts.values()].some((home) => home !== undefined));
  let latestChangeAt: number | undefined;
  for (const [ref, status] of statuses) {
    const counted = counts.get(ref);
    if (!decided || counted === undefined) continue;
    // A silent tracker that counts as set, and not as it last reported, says nothing here.
    if (status === "not_reporting" && counted !== kept.get(ref)?.home) continue;
    const lastAt = readings.get(ref)?.lastAt;
    if (lastAt !== undefined) latestChangeAt = Math.max(latestChangeAt ?? lastAt, lastAt);
  }
  let lastLeftAt: number | undefined;
  for (const [ref, status] of statuses) {
    if (!up || status === "home" || status === "missing") continue;
    if (status === "not_reporting" && kept.get(ref)?.home !== false) continue;
    const lastAt = readings.get(ref)?.lastAt;
    if (lastAt !== undefined) lastLeftAt = Math.max(lastLeftAt ?? lastAt, lastAt);
  }
  // With `ignore` the memo keeps nothing of the trackers.
  const silentAtHome =
    up &&
    [...statuses].some(([ref, status]) => {
      if (status !== "not_reporting") return false;
      return settings.unreporting === "ignore"
        ? lastHome(ref, readings.get(ref), zoneNames) === true
        : kept.get(ref)?.home === true;
    });
  const trackers = [...statuses].map(([ref, status]) => ({
    ref,
    status,
    countsHome: decided ? counts.get(ref) : undefined,
  }));
  const trackersHome = trackers.filter((tracker) => tracker.countsHome === true);

  const keepHome = settings.keepHome.map((ref) => {
    const state = readings.get(ref)?.state;
    const known = state === "on" || (up && !NOT_REPORTING.includes(state));
    return { ref, on: known ? state === "on" : undefined };
  });
  const keepHomeOn = keepHome.filter(({ on }) => on === true).map(({ ref }) => ref);
  const home = [...new Set([...trackersHome.map((tracker) => tracker.ref), ...keepHomeOn])];

  const verdictOf = (occupied: boolean, reason: PresenceReason): PresenceVerdict => ({
    tracked: settings.trackers.length > 0,
    occupied,
    reason,
    home,
    reporting,
    latestChangeAt,
    trackers,
    keepHome,
    entered,
    homeReported: trackers.some((tracker) => tracker.status === "home"),
    silentAtHome,
    lastLeftAt,
  });
  /** The memo with these fields and the trackers' parts; `memo` itself when it holds the same. */
  const memoOf = (fields: Pick<PresenceMemo, "occupied" | "unknownSince" | "lostAt">) => {
    const next: PresenceMemo = { ...fields, far, trackers: kept };
    return sameMemo(memo, next) ? memo : next;
  };

  if (keepHomeOn.length > 0) {
    const lostAt = memo?.lostAt ?? (up ? undefined : input?.lostAt);
    return {
      verdict: verdictOf(true, "keep_home"),
      memo: memoOf({ occupied: true, unknownSince: undefined, lostAt }),
    };
  }
  if (settings.trackers.length === 0) {
    return {
      verdict: verdictOf(true, "untracked"),
      memo: memo === undefined ? undefined : memoOf(memo),
    };
  }
  if (input === undefined) {
    return {
      verdict: verdictOf(true, "link_lost"),
      memo: memo === undefined ? undefined : memoOf(memo),
    };
  }

  if (!up || !decided) {
    const since = memo?.unknownSince ?? (up ? nowMs : (input.lostAt ?? nowMs));
    const lostAt = memo?.lostAt ?? (up ? undefined : input.lostAt);
    const held = nowMs - since < PRESENCE_HOLD_MS;
    const occupied = held ? (memo?.occupied ?? true) : true;
    const reason: PresenceReason = held ? "held" : up ? "no_report" : "link_lost";
    return {
      verdict: verdictOf(occupied, reason),
      memo: memoOf({ occupied, unknownSince: since, lostAt }),
    };
  }

  const occupied = trackersHome.length > 0;
  return {
    verdict: verdictOf(occupied, "trackers"),
    memo: memoOf({ occupied, unknownSince: undefined, lostAt: memo?.lostAt }),
  };
}

/**
 * Since when nobody can be seen (K2): the link is not up or not configured, or none of the trackers
 * reports. Undefined while one does, wherever it is, and without trackers. `since` is what the last
 * tick kept. The verdict's reason will not do here: it says `trackers` for silent phones that count
 * as home, and `keep_home` for an entity that was on when the link was lost.
 */
export function presenceUnseen(
  settings: PresenceSettings,
  input: PresenceInput | undefined,
  since: number | undefined,
  nowMs: number,
): number | undefined {
  if (settings.trackers.length === 0) return undefined;
  const reports = (ref: string): boolean =>
    !NOT_REPORTING.includes(input?.readings.get(ref)?.state);
  if (input?.up === true && settings.trackers.some(reports)) return undefined;
  const lostAt = input?.up === false ? input.lostAt : undefined;
  // Never later than now, as after a clock that was set back.
  return Math.min(since ?? lostAt ?? nowMs, nowMs);
}

/**
 * `tracker_missing` for a tracker or keep-home entity absent from Home Assistant (no reading, or
 * a reading with no state), `zone_missing` for an absent home or near zone (only while trackers are
 * configured, the only case a zone matters). None while the house is frozen, the link is down or no
 * link is configured.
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
    const missing = (ref: string): boolean => input.zoneNames.get(ref) === undefined;
    for (const ref of settings.homeZones.filter(missing)) {
      problems.push(problemZoneMissing(ref, "home"));
    }
    for (const ref of settings.nearZones.filter(missing)) {
      problems.push(problemZoneMissing(ref, "near_home"));
    }
  }
  return problems;
}

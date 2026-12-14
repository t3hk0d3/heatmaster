import type { HouseInput } from "./house.ts";
import type { NotificationSettings } from "./model.ts";
import { problemId, problemNotifyServiceMissing } from "./status.ts";
import type { Problem, ProblemKind, Severity } from "./status.ts";

/**
 * What a problem's notice has done (plan 4b). `since` is when the problem reached its present
 * severity (a rise starts it anew); `shownAt` and `pushedAt` are when the bell notice and the push
 * were confirmed delivered; `triedAt` is when a delivery was last emitted, so an undelivered one is
 * retried at most every `NOTICE_RETRY_MS`.
 */
export type NoticeEntry = Readonly<{
  severity: Severity;
  since: number;
  shownAt: number | undefined;
  pushedAt: number | undefined;
  triedAt: number | undefined;
}>;

/** The entries by `problemId`. */
export type NoticeState = ReadonlyMap<string, NoticeEntry>;

export const EMPTY_NOTICES: NoticeState = new Map();

/** The result of a delivery `planNotices` asked for; `id` is the notice id, `at` its instant. */
export type NoticeOutcome = Readonly<{
  id: string;
  channel: "show" | "push";
  ok: boolean;
  at: number;
}>;

/** `id` is the notice id (`noticeId`), also the push tag. */
export type NoticeEffect =
  | Readonly<{ kind: "noticeShow"; id: string; problem: Problem }>
  | Readonly<{ kind: "noticePush"; id: string; problem: Problem; services: readonly string[] }>
  | Readonly<{ kind: "noticeDismiss"; id: string }>
  | Readonly<{ kind: "noticeClearPush"; id: string; services: readonly string[] }>;

/** An undelivered notice is emitted again after this long. */
export const NOTICE_RETRY_MS = 5 * 60 * 1000;

/**
 * After a start the problem list is not whole until this long has passed: the problems that need
 * Home Assistant's states, the sensors or the valves' reports come in over the first minutes.
 */
export const NOTICE_START_GRACE_MS = 10 * 60 * 1000;

/**
 * Whether a tick's problem list is whole enough to retire notices (T10-4): the list itself is
 * (`listComplete`), the Home Assistant link has loaded since the start (or none is configured),
 * and `NOTICE_START_GRACE_MS` has passed since `startedAt`.
 */
export function noticesComplete(
  listComplete: boolean,
  house: HouseInput,
  startedAt: number,
  nowMs: number,
): boolean {
  const haLoaded = house.kind !== "frozen" || house.reason !== "not_loaded";
  return listComplete && haLoaded && nowMs - startedAt >= NOTICE_START_GRACE_MS;
}

/**
 * The kinds that report the conditions that make a problem list incomplete: they are planned even
 * on an incomplete tick.
 */
export const SELF_REPORTING_KINDS: readonly ProblemKind[] = [
  "config_unreadable",
  "state_unreadable",
  "tick_failed",
];

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { warning: 0, error: 1, critical: 2 };

/** The notice id and push tag of a problem: its id with every character outside `[a-z0-9_]` as `_`. */
export function noticeId(id: string): string {
  return `heatmaster_problem_${id.replace(/[^a-z0-9_]/g, "_")}`;
}

/** The problems by id, the more severe winning when two share an id; ordered by id. */
function byId(problems: readonly Problem[]): ReadonlyMap<string, Problem> {
  const found = new Map<string, Problem>();
  for (const problem of problems) {
    const id = problemId(problem);
    const earlier = found.get(id);
    if (
      earlier === undefined ||
      SEVERITY_RANK[problem.severity] > SEVERITY_RANK[earlier.severity]
    ) {
      found.set(id, problem);
    }
  }
  return new Map([...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The entries with each confirmed delivery's instant set; an outcome naming no entry is ignored. */
function withOutcomes(
  state: NoticeState,
  outcomes: readonly NoticeOutcome[],
): Map<string, NoticeEntry> {
  const next = new Map(state);
  if (outcomes.length === 0) return next;
  const keyOf = new Map([...state.keys()].map((key) => [noticeId(key), key]));
  for (const outcome of outcomes) {
    const key = keyOf.get(outcome.id);
    const entry = key === undefined ? undefined : next.get(key);
    if (key === undefined || entry === undefined || !outcome.ok) continue;
    next.set(
      key,
      outcome.channel === "show"
        ? { ...entry, shownAt: outcome.at }
        : { ...entry, pushedAt: outcome.at },
    );
  }
  return next;
}

function sameEntry(a: NoticeEntry, b: NoticeEntry): boolean {
  return (
    a.severity === b.severity &&
    a.since === b.since &&
    a.shownAt === b.shownAt &&
    a.pushedAt === b.pushedAt &&
    a.triedAt === b.triedAt
  );
}

/** `next` as `state` itself when it holds the same entries. */
function settled(state: NoticeState, next: Map<string, NoticeEntry>): NoticeState {
  if (next.size !== state.size) return next;
  for (const [key, entry] of next) {
    const before = state.get(key);
    if (before === undefined || !sameEntry(before, entry)) return next;
  }
  return state;
}

/**
 * Turns a tick's problems into notice effects (plan 4b). An error or critical problem that lasts
 * `settings.delayMs` is shown, a critical one is also pushed to `settings.push`, and each is
 * dismissed or cleared when the problem goes (also when its delivery was only tried). An incomplete
 * tick plans only the `SELF_REPORTING_KINDS` problems and retires nothing. A
 * delivery is emitted again at most every `NOTICE_RETRY_MS` until an ok outcome arrives. The
 * returned `problems` list each configured push service `services` (the services Home Assistant
 * has, undefined while unknown) does not hold; those services are left out of the pushes.
 * Returns `state` itself when it did not change.
 */
export function planNotices(
  problems: readonly Problem[],
  complete: boolean,
  state: NoticeState,
  outcomes: readonly NoticeOutcome[],
  settings: NotificationSettings,
  services: ReadonlySet<string> | undefined,
  nowMs: number,
): Readonly<{
  state: NoticeState;
  effects: readonly NoticeEffect[];
  problems: readonly Problem[];
}> {
  const known =
    services === undefined ? settings.push : settings.push.filter((s) => services.has(s));
  const missing =
    services === undefined || !settings.enabled
      ? []
      : [...new Set(settings.push)]
          .filter((service) => !services.has(service))
          .map(problemNotifyServiceMissing);
  const entries = withOutcomes(state, outcomes);
  const effects: NoticeEffect[] = [];

  const planProblem = (key: string, problem: Problem): void => {
    const before = entries.get(key);
    const risen =
      before === undefined || SEVERITY_RANK[problem.severity] > SEVERITY_RANK[before.severity];
    let entry: NoticeEntry = {
      severity: problem.severity,
      since: risen ? nowMs : before.since,
      shownAt: before?.shownAt,
      pushedAt: before?.pushedAt,
      triedAt: before?.triedAt,
    };
    const id = noticeId(key);
    if (problem.severity === "warning" && entry.shownAt !== undefined) {
      effects.push({ kind: "noticeDismiss", id });
      entry = { ...entry, shownAt: undefined };
    }
    const due = nowMs - entry.since >= settings.delayMs;
    const wantShow = due && problem.severity !== "warning" && entry.shownAt === undefined;
    const wantPush =
      due && problem.severity === "critical" && entry.pushedAt === undefined && known.length > 0;
    const mayTry = entry.triedAt === undefined || nowMs - entry.triedAt >= NOTICE_RETRY_MS;
    if ((wantShow || wantPush) && mayTry) {
      if (wantShow) effects.push({ kind: "noticeShow", id, problem });
      if (wantPush) effects.push({ kind: "noticePush", id, problem, services: known });
      entry = { ...entry, triedAt: nowMs };
    }
    entries.set(key, entry);
  };

  // An incomplete list cannot say a problem is gone, but the problems that report the very
  // conditions that make it incomplete are still planned, and nothing is retired.
  if (!complete) {
    if (settings.enabled) {
      for (const [key, problem] of byId(problems)) {
        if (SELF_REPORTING_KINDS.includes(problem.kind)) planProblem(key, problem);
      }
    }
    return { state: settled(state, entries), effects, problems: missing };
  }

  // A notice that may have gone out (shown, or tried and not yet confirmed) is taken back.
  const retire = (key: string, entry: NoticeEntry): void => {
    const id = noticeId(key);
    const sent = entry.shownAt !== undefined || entry.triedAt !== undefined;
    if (sent) effects.push({ kind: "noticeDismiss", id });
    const pushed =
      entry.pushedAt !== undefined ||
      (entry.triedAt !== undefined && entry.severity === "critical");
    if (pushed && known.length > 0) effects.push({ kind: "noticeClearPush", id, services: known });
  };

  if (!settings.enabled) {
    for (const [key, entry] of entries) retire(key, entry);
    return { state: settled(state, new Map()), effects, problems: missing };
  }

  const present = byId(problems);
  for (const [key, entry] of entries) {
    if (present.has(key)) continue;
    retire(key, entry);
    entries.delete(key);
  }
  for (const [key, problem] of present) planProblem(key, problem);
  return { state: settled(state, entries), effects, problems: missing };
}

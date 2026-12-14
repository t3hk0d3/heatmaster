import type { HouseInput } from "./house.ts";
import type { NotificationSettings } from "./model.ts";
import { problemId, problemNotifyServiceMissing } from "./status.ts";
import type { Problem, ProblemKind, Severity } from "./status.ts";

/**
 * What a problem's notice has done (plan 4b). `since` is when the problem's present occurrence
 * began (see `occurrenceSince`); `shownAt` and `pushedAt` are when the bell notice and the push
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
 * How much of a tick's problem list notices may act on (I1, F1):
 * - `partial`: the list is not whole (the config cannot be read, the Home Assistant link has not
 *   loaded since the start, or `NOTICE_START_GRACE_MS` has not passed since `startedAt`); only the
 *   `SELF_REPORTING_KINDS` are planned and nothing is retired;
 * - `present`: the list is whole, but blind to problems a link or the ledger would show (a link is
 *   down, a transport unusable, the house frozen, or the ledger unreadable); every present problem
 *   is planned, and nothing is retired, since an absent one may only be unseen;
 * - `whole`: every present problem is planned, and every absent one retired.
 */
export type NoticeScope = "partial" | "present" | "whole";

/** The kinds whose presence makes a whole list blind to other problems (`present`). */
const BLINDING_KINDS: readonly ProblemKind[] = [
  "link_down",
  "transport_unusable",
  "ledger_unreadable",
];

/** The scope of a tick's `problems` (see `NoticeScope`). */
export function noticeScope(
  problems: readonly Problem[],
  house: HouseInput,
  startedAt: number,
  nowMs: number,
): NoticeScope {
  const notLoaded = house.kind === "frozen" && house.reason === "not_loaded";
  if (
    notLoaded ||
    nowMs - startedAt < NOTICE_START_GRACE_MS ||
    problems.some((problem) => problem.kind === "config_unreadable")
  ) {
    return "partial";
  }
  const blind =
    house.kind === "frozen" || problems.some((problem) => BLINDING_KINDS.includes(problem.kind));
  return blind ? "present" : "whole";
}

/**
 * What `planNotices` knows of the Home Assistant link: `services` are the `notify.` services it
 * offers (undefined while unknown); `reloadedAt` is when it last loaded again after a drop during
 * this run (undefined: not since the start). Home Assistant does not keep its notifications across
 * its own restart, so a bell shown before `reloadedAt` is shown again (F2).
 */
export type NoticeLink = Readonly<{
  services: ReadonlySet<string> | undefined;
  reloadedAt: number | undefined;
}>;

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
 * dismissed or cleared when the problem goes (also when its delivery was only tried). What is
 * planned and retired follows `scope` (`NoticeScope`). A problem falling to `warning` has its bell
 * dismissed, and a later rise is a new occurrence: bell and push are due again after the delay
 * (F4). A bell shown before `link.reloadedAt` is shown again, never pushed again (F2). A delivery
 * is emitted again at most every `NOTICE_RETRY_MS` until an ok outcome arrives. The returned
 * `problems` list each configured push service `link.services` does not hold; those services are
 * left out of the pushes. Returns `state` itself when it did not change.
 */
export function planNotices(
  problems: readonly Problem[],
  scope: NoticeScope,
  state: NoticeState,
  outcomes: readonly NoticeOutcome[],
  settings: NotificationSettings,
  link: NoticeLink,
  nowMs: number,
): Readonly<{
  state: NoticeState;
  effects: readonly NoticeEffect[];
  problems: readonly Problem[];
}> {
  const { services, reloadedAt } = link;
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
    const since = occurrenceSince(before, problem.severity, nowMs);
    let entry: NoticeEntry = {
      severity: problem.severity,
      since,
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
    const bellLost =
      entry.shownAt === undefined || (reloadedAt !== undefined && entry.shownAt < reloadedAt);
    const wantShow = due && problem.severity !== "warning" && bellLost;
    // A push confirmed before this occurrence began belongs to an earlier one (F4).
    const pushedNow = entry.pushedAt !== undefined && entry.pushedAt >= entry.since;
    const wantPush = due && problem.severity === "critical" && !pushedNow && known.length > 0;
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
  if (scope === "partial") {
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
    if (scope !== "whole") return { state: settled(state, entries), effects, problems: missing };
    for (const [key, entry] of entries) retire(key, entry);
    return { state: settled(state, new Map()), effects, problems: missing };
  }

  const present = byId(problems);
  if (scope === "whole") {
    for (const [key, entry] of entries) {
      if (present.has(key)) continue;
      retire(key, entry);
      entries.delete(key);
    }
  }
  for (const [key, problem] of present) planProblem(key, problem);
  return { state: settled(state, entries), effects, problems: missing };
}

/**
 * When the occurrence of a problem now at `severity` began (F4). A new problem, a rise and a fall
 * to `warning` begin one now; a fall above `warning` keeps it. A rise from `error` to `critical`
 * keeps it too while the push of that occurrence is out (it rose, fell to `error` and rose again).
 */
function occurrenceSince(
  before: NoticeEntry | undefined,
  severity: Severity,
  nowMs: number,
): number {
  if (before === undefined) return nowMs;
  const rank = SEVERITY_RANK[severity];
  const earlier = SEVERITY_RANK[before.severity];
  if (rank < earlier) return severity === "warning" ? nowMs : before.since;
  if (rank === earlier) return before.since;
  const pushOut = before.pushedAt !== undefined && before.pushedAt >= before.since;
  return before.severity === "error" && pushOut ? before.since : nowMs;
}

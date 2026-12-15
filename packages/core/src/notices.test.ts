import { describe, expect, it } from "vitest";
import { DEFAULT_NOTIFICATIONS } from "./model.ts";
import type { NotificationSettings } from "./model.ts";
import {
  EMPTY_NOTICES,
  NOTICE_RETRY_MS,
  NOTICE_START_GRACE_MS,
  noticeId,
  noticeScope,
  planNotices,
} from "./notices.ts";
import type { NoticeEffect, NoticeOutcome, NoticeScope, NoticeState } from "./notices.ts";
import {
  problemConfigUnreadable,
  problemFrostFloor,
  problemLedgerUnreadable,
  problemLinkDown,
  problemTransportUnusable,
  problemId,
  problemSensorStale,
  problemValveSilent,
} from "./status.ts";
import type { Problem } from "./status.ts";

const MINUTE_MS = 60 * 1000;
const T0 = 1_700_000_000_000;

const SILENT: Problem = problemValveSilent("v1");
const SILENT_ID = problemId(SILENT);
const FROST: Problem = problemFrostFloor("kitchen");
const FROST_ID = problemId(FROST);
const STALE: Problem = problemSensorStale("s1");

const SETTINGS: NotificationSettings = { ...DEFAULT_NOTIFICATIONS, delayMs: 5 * MINUTE_MS };
const PUSH: NotificationSettings = { ...SETTINGS, push: ["notify.a", "notify.b"] };

type Step = Readonly<{
  state: NoticeState;
  effects: readonly NoticeEffect[];
  problems: readonly Problem[];
}>;

/** One tick at `T0 + minutes`, of scope whole unless given. */
function plan(
  state: NoticeState,
  problems: readonly Problem[],
  minutes: number,
  over: {
    settings?: NotificationSettings;
    outcomes?: readonly NoticeOutcome[];
    scope?: NoticeScope;
    services?: ReadonlySet<string> | undefined;
    reloadedAt?: number;
  } = {},
): Step {
  return planNotices(
    problems,
    over.scope ?? "whole",
    state,
    over.outcomes ?? [],
    over.settings ?? SETTINGS,
    {
      services: "services" in over ? over.services : undefined,
      reloadedAt: over.reloadedAt,
    },
    T0 + minutes * MINUTE_MS,
  );
}

function ok(id: string, channel: "show" | "push", minutes: number): NoticeOutcome {
  return { id, channel, ok: true, at: T0 + minutes * MINUTE_MS };
}

/** Runs one tick per minute from `from` to `to` (inclusive) with `problems`, applying `outcomes`. */
function run(
  state: NoticeState,
  problems: readonly Problem[],
  from: number,
  to: number,
  settings: NotificationSettings = SETTINGS,
): Readonly<{ state: NoticeState; effects: readonly NoticeEffect[] }> {
  let current = state;
  const effects: NoticeEffect[] = [];
  for (let minute = from; minute <= to; minute += 1) {
    const step = plan(current, problems, minute, { settings });
    current = step.state;
    effects.push(...step.effects);
  }
  return { state: current, effects };
}

/** The state after `problems` has been present, shown (and pushed) and confirmed. */
function confirmed(problems: readonly Problem[], settings: NotificationSettings = SETTINGS) {
  const first = plan(EMPTY_NOTICES, problems, 0, { settings });
  const due = plan(first.state, problems, 5, { settings });
  const outcomes = due.effects.map((effect): NoticeOutcome => ({
    id: effect.id,
    channel: effect.kind === "noticePush" ? "push" : "show",
    ok: true,
    at: T0 + 5 * MINUTE_MS,
  }));
  return plan(due.state, problems, 6, { settings, outcomes }).state;
}

describe("notices", () => {
  describe("planNotices", () => {
    describe("With an error problem present for 4 min, delay 5 min", () => {
      it("emits nothing", () => {
        const { effects } = run(EMPTY_NOTICES, [SILENT], 0, 4);
        expect(effects).toEqual([]);
      });
    });

    describe("With it present for 5 min", () => {
      const { effects } = run(EMPTY_NOTICES, [SILENT], 0, 5);
      it("emits noticeShow once with noticeId(problemId)", () => {
        expect(effects).toEqual([{ kind: "noticeShow", id: noticeId(SILENT_ID), problem: SILENT }]);
      });
      it("emits no noticePush", () => {
        expect(effects.some((effect) => effect.kind === "noticePush")).toBe(false);
      });
    });

    describe("With a critical problem due and push services set", () => {
      it("emits noticeShow and noticePush with the services", () => {
        const { effects } = run(EMPTY_NOTICES, [FROST], 0, 5, PUSH);
        expect(effects).toEqual([
          { kind: "noticeShow", id: noticeId(FROST_ID), problem: FROST },
          {
            kind: "noticePush",
            id: noticeId(FROST_ID),
            problem: FROST,
            services: ["notify.a", "notify.b"],
          },
        ]);
      });
    });

    describe("With a critical problem due and no push services", () => {
      it("emits only noticeShow", () => {
        const { effects } = run(EMPTY_NOTICES, [FROST], 0, 5);
        expect(effects).toEqual([{ kind: "noticeShow", id: noticeId(FROST_ID), problem: FROST }]);
      });
    });

    describe("With a warning problem present for an hour", () => {
      it("emits nothing", () => {
        const { effects } = run(EMPTY_NOTICES, [STALE], 0, 60);
        expect(effects).toEqual([]);
      });
    });

    describe("With a shown problem still present on the next tick", () => {
      it("emits nothing more", () => {
        const state = confirmed([SILENT]);
        const { effects } = run(state, [SILENT], 7, 60);
        expect(effects).toEqual([]);
      });
    });

    describe("With a problem present 3 min, absent 1 min, present 3 min again (Review Focus 1)", () => {
      it("emits nothing", () => {
        let state = EMPTY_NOTICES;
        const effects: NoticeEffect[] = [];
        for (let round = 0; round < 6; round += 1) {
          const start = round * 4;
          for (let minute = start; minute < start + 3; minute += 1) {
            const step = plan(state, [SILENT], minute);
            state = step.state;
            effects.push(...step.effects);
          }
          const gone = plan(state, [], start + 3);
          state = gone.state;
          effects.push(...gone.effects);
        }
        expect(effects).toEqual([]);
      });
    });

    describe("With a shown and pushed problem that clears", () => {
      const state = confirmed([FROST], PUSH);
      const step = plan(state, [], 10, { settings: PUSH });
      it("emits noticeDismiss and noticeClearPush", () => {
        expect(step.effects).toEqual([
          { kind: "noticeDismiss", id: noticeId(FROST_ID) },
          { kind: "noticeClearPush", id: noticeId(FROST_ID), services: ["notify.a", "notify.b"] },
        ]);
      });
      it("drops its entry", () => {
        expect(step.state.has(FROST_ID)).toBe(false);
      });
    });

    describe("With a problem that clears before its show was confirmed", () => {
      const shown = run(EMPTY_NOTICES, [SILENT], 0, 5);
      const cleared = plan(shown.state, [], 6);
      it("emits noticeDismiss", () => {
        expect(cleared.effects).toEqual([{ kind: "noticeDismiss", id: noticeId(SILENT_ID) }]);
      });
      it("emits nothing later", () => {
        expect(run(cleared.state, [], 7, 30).effects).toEqual([]);
        expect(cleared.state.size).toBe(0);
      });
    });

    describe("With a critical problem tried but not confirmed that clears", () => {
      it("emits noticeDismiss and noticeClearPush", () => {
        const tried = run(EMPTY_NOTICES, [FROST], 0, 5, PUSH);
        const cleared = plan(tried.state, [], 6, { settings: PUSH });
        expect(cleared.effects).toEqual([
          { kind: "noticeDismiss", id: noticeId(FROST_ID) },
          { kind: "noticeClearPush", id: noticeId(FROST_ID), services: ["notify.a", "notify.b"] },
        ]);
      });
    });

    describe("With an entry never tried that clears", () => {
      it("emits nothing", () => {
        const waiting = run(EMPTY_NOTICES, [SILENT], 0, 4);
        expect(plan(waiting.state, [], 5).effects).toEqual([]);
      });
    });

    describe("With enabled false and a pushed critical entry", () => {
      it("emits noticeClearPush", () => {
        const state = confirmed([FROST], PUSH);
        const step = plan(state, [FROST], 10, { settings: { ...PUSH, enabled: false } });
        expect(step.effects).toContainEqual({
          kind: "noticeClearPush",
          id: noticeId(FROST_ID),
          services: ["notify.a", "notify.b"],
        });
      });
    });

    describe("With scope partial and config_unreadable present past the delay", () => {
      const CONFIG = problemConfigUnreadable();
      const CONFIG_ID = problemId(CONFIG);
      it("emits noticeShow for it", () => {
        let state = EMPTY_NOTICES;
        const effects: NoticeEffect[] = [];
        for (let minute = 0; minute <= 5; minute += 1) {
          const step = plan(state, [CONFIG], minute, { scope: "partial" });
          state = step.state;
          effects.push(...step.effects);
        }
        expect(effects).toEqual([{ kind: "noticeShow", id: noticeId(CONFIG_ID), problem: CONFIG }]);
      });
      it("dismisses no other shown problem that is missing, and keeps its entry", () => {
        const state = confirmed([SILENT]);
        const step = plan(state, [CONFIG], 10, { scope: "partial" });
        expect(step.effects).toEqual([]);
        expect(step.state.get(SILENT_ID)).toEqual(state.get(SILENT_ID));
      });
      it("dismisses it once the scope is whole and it is absent", () => {
        let state = EMPTY_NOTICES;
        for (let minute = 0; minute <= 5; minute += 1) {
          state = plan(state, [CONFIG], minute, { scope: "partial" }).state;
        }
        const step = plan(state, [], 6);
        expect(step.effects).toEqual([{ kind: "noticeDismiss", id: noticeId(CONFIG_ID) }]);
      });
    });

    describe("With the same problem id twice at warning and critical", () => {
      it("plans the critical one", () => {
        const warning: Problem = { ...FROST, severity: "warning" };
        const { effects } = run(EMPTY_NOTICES, [warning, FROST], 0, 5);
        expect(effects).toEqual([{ kind: "noticeShow", id: noticeId(FROST_ID), problem: FROST }]);
      });
    });

    describe("With an outcome for an entry already dropped", () => {
      it("is ignored", () => {
        const step = plan(EMPTY_NOTICES, [], 3, { outcomes: [ok(noticeId(SILENT_ID), "show", 2)] });
        expect(step.effects).toEqual([]);
        expect(step.state.size).toBe(0);
      });
    });

    describe("With an ok outcome on an incomplete tick", () => {
      it("is applied", () => {
        const shown = run(EMPTY_NOTICES, [SILENT], 0, 5);
        const step = plan(shown.state, [], 6, {
          scope: "partial",
          outcomes: [ok(noticeId(SILENT_ID), "show", 5)],
        });
        expect(step.effects).toEqual([]);
        expect(step.state.get(SILENT_ID)?.shownAt).toBe(T0 + 5 * MINUTE_MS);
      });
    });

    describe("With an error shown, rising to critical", () => {
      const shown = confirmed([frostAt("error")], PUSH);
      const rise = plan(shown, [frostAt("critical")], 10, { settings: PUSH });
      it("emits noticePush delay after the rise, not before", () => {
        const critical = [frostAt("critical")];
        const early = run(rise.state, critical, 11, 14, PUSH);
        const late = plan(early.state, critical, 15, { settings: PUSH });
        expect([...rise.effects, ...early.effects]).toEqual([]);
        expect(late.effects.map((effect) => effect.kind)).toEqual(["noticePush"]);
      });
      it("emits no second noticeShow", () => {
        const critical = [frostAt("critical")];
        const all = run(rise.state, critical, 11, 40, PUSH);
        expect(all.effects.some((effect) => effect.kind === "noticeShow")).toBe(false);
      });
    });

    describe("With a critical shown and pushed, falling to warning", () => {
      const state = confirmed([FROST], PUSH);
      const lower: Problem = { ...FROST, severity: "warning" };
      const fall = plan(state, [lower], 10, { settings: PUSH });
      it("emits noticeDismiss", () => {
        expect(fall.effects).toEqual([{ kind: "noticeDismiss", id: noticeId(FROST_ID) }]);
        expect(fall.state.get(FROST_ID)?.shownAt).toBeUndefined();
        expect(fall.state.get(FROST_ID)?.pushedAt).toBeDefined();
      });
      it("and rising again later shows and pushes again after delay, as a new occurrence", () => {
        const waiting = run(fall.state, [FROST], 11, 15, PUSH);
        expect(waiting.effects).toEqual([]);
        const due = plan(waiting.state, [FROST], 16, { settings: PUSH });
        expect(due.effects).toEqual([
          { kind: "noticeShow", id: noticeId(FROST_ID), problem: FROST },
          {
            kind: "noticePush",
            id: noticeId(FROST_ID),
            problem: FROST,
            services: ["notify.a", "notify.b"],
          },
        ]);
      });
      it("and clearing while at warning emits noticeClearPush for the push still out", () => {
        const cleared = plan(fall.state, [], 11, { settings: PUSH });
        expect(cleared.effects).toContainEqual({
          kind: "noticeClearPush",
          id: noticeId(FROST_ID),
          services: ["notify.a", "notify.b"],
        });
      });
    });

    describe("With a critical shown and pushed, falling to error and rising to critical again", () => {
      it("emits no second noticeShow and no second noticePush", () => {
        const state = confirmed([FROST], PUSH);
        const fall = plan(state, [frostAt("error")], 10, { settings: PUSH });
        const rise = run(fall.state, [FROST], 11, 40, PUSH);
        expect([...fall.effects, ...rise.effects]).toEqual([]);
      });
    });

    describe("With scope present (a link down)", () => {
      describe("With a shown and pushed problem missing from the list", () => {
        const state = confirmed([FROST], PUSH);
        const step = plan(state, [], 10, { settings: PUSH, scope: "present" });
        it("emits nothing", () => {
          expect(step.effects).toEqual([]);
        });
        it("keeps its entry", () => {
          expect(step.state.get(FROST_ID)).toEqual(state.get(FROST_ID));
        });
      });
      describe("With a critical problem present past the delay", () => {
        it("emits noticeShow and noticePush", () => {
          let state = EMPTY_NOTICES;
          const effects: NoticeEffect[] = [];
          for (let minute = 0; minute <= 5; minute += 1) {
            const step = plan(state, [FROST], minute, { settings: PUSH, scope: "present" });
            state = step.state;
            effects.push(...step.effects);
          }
          expect(effects.map((effect) => effect.kind)).toEqual(["noticeShow", "noticePush"]);
        });
      });
      describe("With the problem gone at the next whole tick", () => {
        it("emits noticeDismiss and noticeClearPush", () => {
          const state = confirmed([FROST], PUSH);
          const blind = plan(state, [], 10, { settings: PUSH, scope: "present" });
          const whole = plan(blind.state, [], 11, { settings: PUSH });
          expect(whole.effects.map((effect) => effect.kind)).toEqual([
            "noticeDismiss",
            "noticeClearPush",
          ]);
        });
      });
      describe("With enabled false", () => {
        it("emits nothing and keeps the entries", () => {
          const state = confirmed([FROST], PUSH);
          const step = plan(state, [FROST], 10, {
            settings: { ...PUSH, enabled: false },
            scope: "present",
          });
          expect(step.effects).toEqual([]);
          expect(step.state).toBe(state);
        });
      });
    });

    describe("With a shown and pushed entry and Home Assistant reloaded after the show (F2)", () => {
      const state = confirmed([FROST], PUSH);
      const reloadedAt = T0 + 20 * MINUTE_MS;
      const step = plan(state, [FROST], 21, { settings: PUSH, reloadedAt });
      it("emits noticeShow again, and no noticePush", () => {
        expect(step.effects).toEqual([
          { kind: "noticeShow", id: noticeId(FROST_ID), problem: FROST },
        ]);
      });
      it("emits nothing more once the show is confirmed", () => {
        const done = plan(step.state, [FROST], 22, {
          settings: PUSH,
          reloadedAt,
          outcomes: [ok(noticeId(FROST_ID), "show", 21)],
        });
        let current = done.state;
        const effects: NoticeEffect[] = [...done.effects];
        for (let minute = 23; minute <= 60; minute += 1) {
          const next = plan(current, [FROST], minute, { settings: PUSH, reloadedAt });
          current = next.state;
          effects.push(...next.effects);
        }
        expect(effects).toEqual([]);
      });
    });

    describe("With Home Assistant reloaded before the show", () => {
      it("emits nothing", () => {
        const state = confirmed([FROST], PUSH);
        const step = plan(state, [FROST], 21, { settings: PUSH, reloadedAt: T0 + MINUTE_MS });
        expect(step.effects).toEqual([]);
      });
    });

    describe("With a show emitted and a failed outcome (Review Focus 3)", () => {
      const first = run(EMPTY_NOTICES, [SILENT], 0, 5);
      const failed: NoticeOutcome = {
        id: noticeId(SILENT_ID),
        channel: "show",
        ok: false,
        at: T0 + 5 * MINUTE_MS,
      };
      it("emits it again no sooner than NOTICE_RETRY_MS after the try", () => {
        const early = plan(first.state, [SILENT], 6, { outcomes: [failed] });
        const justBefore = plan(early.state, [SILENT], 5 + NOTICE_RETRY_MS / MINUTE_MS - 1);
        const again = plan(justBefore.state, [SILENT], 5 + NOTICE_RETRY_MS / MINUTE_MS);
        expect(early.effects).toEqual([]);
        expect(justBefore.effects).toEqual([]);
        expect(again.effects).toEqual([
          { kind: "noticeShow", id: noticeId(SILENT_ID), problem: SILENT },
        ]);
      });
      it("stops once an ok outcome arrives", () => {
        const retry = 5 + NOTICE_RETRY_MS / MINUTE_MS;
        const again = run(first.state, [SILENT], 6, retry);
        const done = plan(again.state, [SILENT], retry + 1, {
          outcomes: [ok(noticeId(SILENT_ID), "show", retry)],
        });
        expect(run(done.state, [SILENT], retry + 2, retry + 60).effects).toEqual([]);
        expect(done.state.get(SILENT_ID)?.shownAt).toBe(T0 + retry * MINUTE_MS);
      });
    });

    describe("With scope partial and a shown problem missing from the list", () => {
      it("emits nothing and keeps the entry", () => {
        const state = confirmed([SILENT]);
        const step = plan(state, [], 10, { scope: "partial" });
        expect(step.effects).toEqual([]);
        expect(step.state.get(SILENT_ID)).toEqual(state.get(SILENT_ID));
      });
    });

    describe("With a stored entry (restart) whose problem is still present (Review Focus 2)", () => {
      it("emits nothing", () => {
        const stored: NoticeState = new Map([
          [
            SILENT_ID,
            {
              severity: "error",
              since: T0 - 60 * MINUTE_MS,
              shownAt: T0 - 55 * MINUTE_MS,
              pushedAt: undefined,
              triedAt: T0 - 55 * MINUTE_MS,
            },
          ],
        ]);
        expect(run(stored, [SILENT], 0, 30).effects).toEqual([]);
      });
    });

    describe("With a stored shown entry whose problem is absent at the first complete tick", () => {
      it("emits noticeDismiss", () => {
        const stored: NoticeState = new Map([
          [
            SILENT_ID,
            {
              severity: "error",
              since: T0 - 60 * MINUTE_MS,
              shownAt: T0 - 55 * MINUTE_MS,
              pushedAt: undefined,
              triedAt: T0 - 55 * MINUTE_MS,
            },
          ],
        ]);
        expect(plan(stored, [], 0).effects).toEqual([
          { kind: "noticeDismiss", id: noticeId(SILENT_ID) },
        ]);
      });
    });

    describe("With a problem present since before the restart whose entry was dropped", () => {
      const GRACE_MIN = NOTICE_START_GRACE_MS / MINUTE_MS;
      /**
       * Each tick's effects, one tick a minute from the restart at T0 to `to`, as the tick plans
       * them: the scope from `noticeScope`, no entry for SILENT at the start (it was dropped from
       * state.json), each delivery confirmed by the next tick.
       */
      function afterRestart(to: number): (readonly NoticeEffect[])[] {
        let state: NoticeState = EMPTY_NOTICES;
        let outcomes: readonly NoticeOutcome[] = [];
        const ticks: (readonly NoticeEffect[])[] = [];
        for (let minute = 0; minute <= to; minute += 1) {
          const now = T0 + minute * MINUTE_MS;
          const scope = noticeScope([SILENT], { kind: "unlinked" }, T0, now);
          const step = plan(state, [SILENT], minute, { scope, outcomes });
          state = step.state;
          outcomes = step.effects.map((effect): NoticeOutcome => ({
            id: effect.id,
            channel: effect.kind === "noticePush" ? "push" : "show",
            ok: true,
            at: now,
          }));
          ticks.push(step.effects);
        }
        return ticks;
      }

      it("shows it once after the delay counted from the first tick that sees it", () => {
        const ticks = afterRestart(GRACE_MIN + 5);
        expect(ticks.slice(GRACE_MIN, GRACE_MIN + 5).flat()).toEqual([]);
        expect(ticks[GRACE_MIN + 5]).toEqual([
          { kind: "noticeShow", id: noticeId(SILENT_ID), problem: SILENT },
        ]);
      });
      it("shows nothing during the start grace", () => {
        expect(afterRestart(GRACE_MIN - 1).flat()).toEqual([]);
      });
      it("shows nothing more on later ticks while it lasts", () => {
        expect(
          afterRestart(GRACE_MIN + 60)
            .slice(GRACE_MIN + 6)
            .flat(),
        ).toEqual([]);
      });
    });

    describe("With enabled false and shown entries", () => {
      const settings: NotificationSettings = { ...PUSH, enabled: false };
      const state = confirmed([SILENT, FROST], PUSH);
      const step = plan(state, [SILENT, FROST], 10, { settings });
      it("emits noticeDismiss for each and keeps no entries", () => {
        const dismissed = step.effects.filter((effect) => effect.kind === "noticeDismiss");
        expect(dismissed.map((effect) => effect.id).sort()).toEqual(
          [noticeId(SILENT_ID), noticeId(FROST_ID)].sort(),
        );
        expect(step.state.size).toBe(0);
      });
    });

    describe('With push ["notify.a", "notify.b"] and services {notify.a}', () => {
      const services = new Set(["notify.a"]);
      const step = run2(services);
      function run2(known: ReadonlySet<string>): Step {
        const first = plan(EMPTY_NOTICES, [FROST], 0, { settings: PUSH, services: known });
        return plan(first.state, [FROST], 5, { settings: PUSH, services: known });
      }
      it("pushes to notify.a only", () => {
        const push = step.effects.find((effect) => effect.kind === "noticePush");
        expect(push).toMatchObject({ services: ["notify.a"] });
      });
      it("returns notify_service_missing for notify.b", () => {
        expect(step.problems).toEqual([
          {
            kind: "notify_service_missing",
            subject: { kind: "entity", id: "notify.b" },
            severity: "warning",
            data: {},
          },
        ]);
      });
    });

    describe("With services undefined", () => {
      const first = plan(EMPTY_NOTICES, [FROST], 0, { settings: PUSH, services: undefined });
      const step = plan(first.state, [FROST], 5, { settings: PUSH, services: undefined });
      it("returns no notify_service_missing and pushes to every configured service", () => {
        expect(step.problems).toEqual([]);
        expect(step.effects.find((effect) => effect.kind === "noticePush")).toMatchObject({
          services: ["notify.a", "notify.b"],
        });
      });
    });
  });

  describe("noticeId", () => {
    describe('With "setting_not_holding:valve:heating/kitchen:frost"', () => {
      it("gives heatmaster_problem_setting_not_holding_valve_heating_kitchen_frost", () => {
        expect(noticeId("setting_not_holding:valve:heating/kitchen:frost")).toBe(
          "heatmaster_problem_setting_not_holding_valve_heating_kitchen_frost",
        );
      });
    });
  });
});

/** The frost problem of the kitchen at `severity`, so one id spans a rise. */
function frostAt(severity: Problem["severity"]): Problem {
  return { ...FROST, severity };
}

describe("notices (scope)", () => {
  describe("noticeScope", () => {
    const UNLINKED = { kind: "unlinked" } as const;
    const LIVE = {
      kind: "live",
      membership: { rooms: new Map(), ignored: [] },
      notInHa: [],
    } as const;
    const NOT_LOADED = { kind: "frozen", membership: undefined, reason: "not_loaded" } as const;
    const DOWN = { kind: "frozen", membership: undefined, reason: "link_down" } as const;
    const T0 = 1_000_000_000;
    const AFTER = T0 + NOTICE_START_GRACE_MS;

    describe("With no problem, loaded, the grace over", () => {
      it("is whole", () => {
        expect(noticeScope([], UNLINKED, T0, AFTER)).toBe("whole");
        expect(noticeScope([STALE], LIVE, T0, AFTER)).toBe("whole");
      });
    });
    describe("Within the grace", () => {
      it("is partial", () => {
        expect(noticeScope([], UNLINKED, T0, AFTER - 1)).toBe("partial");
      });
    });
    describe("With the Home Assistant link not loaded since the start", () => {
      it("is partial", () => {
        expect(noticeScope([], NOT_LOADED, T0, AFTER + NOTICE_START_GRACE_MS)).toBe("partial");
      });
    });
    describe("With config_unreadable", () => {
      it("is partial", () => {
        expect(noticeScope([problemConfigUnreadable()], UNLINKED, T0, AFTER)).toBe("partial");
      });
    });
    describe("With the house frozen as the Home Assistant link is down", () => {
      it("is present", () => {
        expect(noticeScope([], DOWN, T0, AFTER)).toBe("present");
      });
    });
    describe("With a link_down problem", () => {
      it("is present", () => {
        expect(noticeScope([problemLinkDown("z2m")], LIVE, T0, AFTER)).toBe("present");
      });
    });
    describe("With a transport_unusable problem", () => {
      it("is present", () => {
        const problem = problemTransportUnusable("z2m", "another_instance");
        expect(noticeScope([problem], LIVE, T0, AFTER)).toBe("present");
      });
    });
    describe("With ledger_unreadable", () => {
      it("is present", () => {
        expect(noticeScope([problemLedgerUnreadable()], LIVE, T0, AFTER)).toBe("present");
      });
    });
  });
});

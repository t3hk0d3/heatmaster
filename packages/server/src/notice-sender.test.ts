import type { Language, NoticeOutcome, Problem } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { createManualClock } from "../test/manual-clock.ts";
import { createStubHaLink, type StubHaLink } from "../test/stub-ha-link.ts";
import { AWAY_NOTICE_ID, createNoticeSender, type NoticeSender } from "./notice-sender.ts";
import type { RuntimeLog } from "./runtime.ts";
import { TEXTS } from "./texts/texts.ts";

/** Monday 2026-11-16, 10:00 in Amsterdam. */
const T = Date.UTC(2026, 10, 16, 9, 0, 0);
const MINUTE = 60 * 1000;
const ID = "heatmaster_problem_test";
const PROBLEM: Problem = {
  kind: "valve_silent",
  subject: { kind: "valve", id: "z2m:0xa1" },
  severity: "error",
  data: {},
};
const TEXT = { title: "A valve is silent", message: "It has not reported for a while." };
const ROOMS = new Map([
  ["cabinet", { name: "Кабинет", limitMs: 30 * MINUTE, afterLimit: "stay" as const }],
]);

type Logged = Readonly<{
  level: "debug" | "info" | "warn" | "error";
  message: string;
  data: Readonly<Record<string, unknown>> | undefined;
}>;

type Rig = Readonly<{
  sender: NoticeSender;
  ha: StubHaLink;
  logged: Logged[];
  outcomes: NoticeOutcome[];
}>;

/** A sender over a stub link (or none), a manual clock at T, and the given text function. */
function rig(
  options: Readonly<{
    ha?: StubHaLink | null;
    language?: Language;
    noticeText?: (problem: Problem) => Readonly<{ title: string; message: string }>;
  }> = {},
): Rig {
  const ha = options.ha ?? createStubHaLink();
  const link = options.ha === null ? undefined : ha;
  const logged: Logged[] = [];
  const outcomes: NoticeOutcome[] = [];
  const logAt =
    (level: Logged["level"]) =>
    (message: string, data?: Readonly<Record<string, unknown>>): void => {
      logged.push({ level, message, data });
    };
  const log: RuntimeLog = {
    debug: logAt("debug"),
    info: logAt("info"),
    warn: logAt("warn"),
    error: logAt("error"),
  };
  const sender = createNoticeSender({
    ha: () => link,
    language: () => options.language ?? "en",
    room: (roomId) => ROOMS.get(roomId),
    noticeText: options.noticeText ?? (() => TEXT),
    log,
    clock: createManualClock(T),
    outcome: (outcome) => {
      outcomes.push(outcome);
    },
  });
  return { sender, ha, logged, outcomes };
}

function warns(logged: readonly Logged[]): Logged[] {
  return logged.filter((line) => line.level === "warn");
}

describe("notice-sender", () => {
  describe("notice", () => {
    describe("With noticeShow and a working link", () => {
      it("calls notify with heatmaster's id, title and message", async () => {
        const { sender, ha } = rig();
        await sender.notice({ kind: "noticeShow", id: ID, problem: PROBLEM });
        expect(ha.notices()).toEqual([
          { service: "create", id: ID, title: TEXT.title, message: TEXT.message },
        ]);
      });

      it('records one outcome { channel "show", ok true }', async () => {
        const { sender, outcomes } = rig();
        await sender.notice({ kind: "noticeShow", id: ID, problem: PROBLEM });
        expect(outcomes).toEqual([{ id: ID, channel: "show", ok: true, at: T }]);
      });
    });

    describe("With noticePush to two services, one failing", () => {
      /** A link whose push to `notify.b` rejects; the rest are the stub's. */
      function halfFailing(): StubHaLink {
        const ha = createStubHaLink();
        return {
          ...ha,
          push: (service, title, message, tag) => {
            const pushed = ha.push(service, title, message, tag);
            return service === "notify.b" ? Promise.reject(new Error("refused")) : pushed;
          },
        };
      }

      it("calls push for both", async () => {
        const ha = halfFailing();
        const { sender } = rig({ ha });
        await sender.notice({
          kind: "noticePush",
          id: ID,
          problem: PROBLEM,
          services: ["notify.a", "notify.b"],
        });
        expect(ha.pushes()).toEqual([
          { call: "push", service: "notify.a", tag: ID, ...TEXT },
          { call: "push", service: "notify.b", tag: ID, ...TEXT },
        ]);
      });

      it('records one outcome { channel "push", ok false }', async () => {
        const { sender, outcomes } = rig({ ha: halfFailing() });
        await sender.notice({
          kind: "noticePush",
          id: ID,
          problem: PROBLEM,
          services: ["notify.a", "notify.b"],
        });
        expect(outcomes).toEqual([{ id: ID, channel: "push", ok: false, at: T }]);
      });
    });

    describe("With a text function that throws", () => {
      it("records { ok false } and makes no call", async () => {
        const { sender, ha, outcomes } = rig({
          noticeText: () => {
            throw new Error("no text");
          },
        });
        await sender.notice({ kind: "noticeShow", id: ID, problem: PROBLEM });
        expect(outcomes).toEqual([{ id: ID, channel: "show", ok: false, at: T }]);
        expect(ha.notices()).toEqual([]);
      });
    });

    describe("With no HA link", () => {
      it("records { ok false } and logs ha_link_missing at warn once", async () => {
        const { sender, logged, outcomes } = rig({ ha: null });
        await sender.notice({ kind: "noticeShow", id: ID, problem: PROBLEM });
        await sender.notice({ kind: "noticeShow", id: ID, problem: PROBLEM });
        expect(outcomes).toEqual([
          { id: ID, channel: "show", ok: false, at: T },
          { id: ID, channel: "show", ok: false, at: T },
        ]);
        expect(warns(logged)).toHaveLength(1);
        expect(String(warns(logged)[0]?.data?.error)).toContain("ha_link_missing");
      });
    });

    describe("With the same failure twice, then a success, then the failure again", () => {
      it("logs at warn twice in all (once per failure run)", async () => {
        const { sender, ha, logged } = rig();
        const show = { kind: "noticeShow", id: ID, problem: PROBLEM } as const;
        ha.failNotices("boom");
        await sender.notice(show);
        await sender.notice(show);
        ha.failNotices(undefined);
        await sender.notice(show);
        ha.failNotices("boom");
        await sender.notice(show);
        expect(warns(logged)).toHaveLength(2);
      });
    });

    describe("With noticeDismiss and noticeClearPush", () => {
      it("calls dismiss, and clearPush per service, recording no outcome", async () => {
        const { sender, ha, outcomes } = rig();
        await sender.notice({ kind: "noticeDismiss", id: ID });
        await sender.notice({
          kind: "noticeClearPush",
          id: ID,
          services: ["notify.a", "notify.b"],
        });
        expect(ha.notices()).toEqual([{ service: "dismiss", id: ID }]);
        expect(ha.pushes()).toEqual([
          { call: "clear", service: "notify.a", tag: ID },
          { call: "clear", service: "notify.b", tag: ID },
        ]);
        expect(outcomes).toEqual([]);
      });
    });
  });

  describe("notifyWindowOpen", () => {
    describe("With a known room", () => {
      it("notifies heatmaster_window_<roomId> in the room's language", async () => {
        const { sender, ha } = rig({ language: "ru" });
        await sender.notifyWindowOpen("cabinet");
        const text = TEXTS.ru.windowNotice("Кабинет", 30 * MINUTE, "stay");
        expect(ha.notices()).toEqual([
          { service: "create", id: "heatmaster_window_cabinet", ...text },
        ]);
      });
    });

    describe("With an unknown room", () => {
      it("logs at warn and makes no call", async () => {
        const { sender, ha, logged } = rig();
        await sender.notifyWindowOpen("attic");
        expect(warns(logged)).toEqual([
          {
            level: "warn",
            message: "a window notification was not sent: the room is unknown",
            data: { roomId: "attic" },
          },
        ]);
        expect(ha.notices()).toEqual([]);
      });
    });
  });

  describe("notifyAway / dismissAway", () => {
    describe("With a link that rejects", () => {
      it("logs at warn and resolves", async () => {
        const { sender, ha, logged } = rig();
        ha.failNotices("boom");
        await expect(sender.notifyAway()).resolves.toBeUndefined();
        await expect(sender.dismissAway()).resolves.toBeUndefined();
        expect(ha.notices().map((call) => [call.service, call.id])).toEqual([
          ["create", AWAY_NOTICE_ID],
          ["dismiss", AWAY_NOTICE_ID],
        ]);
        expect(warns(logged)).toHaveLength(2);
      });
    });
  });
});

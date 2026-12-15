/**
 * Sends the notices to Home Assistant: the problem notices the core plans (plan 4b), and the
 * window-limit (W7) and Away (H14) notices. Nothing here rejects: a failure is logged.
 */

import type { Language, NoticeEffect, NoticeOutcome, Problem } from "@heatmaster/core";
import type { Clock } from "./clock.ts";
import { HeatmasterError, codeOf, errorText } from "./errors.ts";
import type { HaLink } from "./ha-link.ts";
import type { RuntimeLog } from "./runtime.ts";
import { TEXTS } from "./texts/texts.ts";

/**
 * What the sender reads when it sends: getters, since the link, the config and the rooms change
 * while the runtime runs. `language` is the window and Away notices' language; `noticeText` gives
 * a problem notice's texts. `outcome` takes the outcome of each show and push.
 */
export type NoticeSenderDeps = Readonly<{
  ha: () => HaLink | undefined;
  language: () => Language;
  room: (
    roomId: string,
  ) => Readonly<{ name: string; limitMs: number; afterLimit: "heat" | "stay" }> | undefined;
  noticeText: (problem: Problem) => Readonly<{ title: string; message: string }>;
  log: RuntimeLog;
  clock: Clock;
  outcome: (outcome: NoticeOutcome) => void;
}>;

/** None of these rejects: a failure is logged. */
export type NoticeSender = Readonly<{
  /**
   * Carries a problem notice out (plan 4b) and records the outcome of a show or a push for the
   * next tick.
   */
  notice(effect: NoticeEffect): Promise<void>;
  /** Posts a room's window-limit notification (W7). */
  notifyWindowOpen(roomId: string): Promise<void>;
  /** Dismisses it. */
  dismissWindowOpen(roomId: string): Promise<void>;
  /** Posts the Away notice (H14). */
  notifyAway(): Promise<void>;
  /** Dismisses it. */
  dismissAway(): Promise<void>;
}>;

/** The kinds of notice call, each logging its failures on its own. */
type NoticeCall = "show" | "push" | "dismiss" | "clear";

function noticeId(roomId: string): string {
  return `heatmaster_window_${roomId}`;
}

/** The id of the Away notice (H14). */
export const AWAY_NOTICE_ID = "heatmaster_away";

/** The title and text of the Away notice (H14), in the entity language. */
export function awayNotice(language: Language): Readonly<{ title: string; message: string }> {
  return TEXTS[language].away;
}

/** The title and text of a room's window-limit notification, in the entity language. */
export function windowNotice(
  language: Language,
  roomName: string,
  limitMs: number,
  afterLimit: "heat" | "stay",
): Readonly<{ title: string; message: string }> {
  return TEXTS[language].windowNotice(roomName, limitMs, afterLimit);
}

export function createNoticeSender(deps: NoticeSenderDeps): NoticeSender {
  const { log, clock } = deps;
  /** The failure code last logged per notice call, until a call of that kind works again. */
  const noticeFailures = new Map<string, string>();

  /**
   * One problem notice (plan 4b). A show and a push each record one outcome for the next tick: a
   * push is ok only when every service took it. Dismissing and clearing record none.
   */
  async function carryOutNotice(effect: NoticeEffect): Promise<void> {
    switch (effect.kind) {
      case "noticeShow":
      case "noticePush": {
        const channel = effect.kind === "noticeShow" ? "show" : "push";
        let text: Readonly<{ title: string; message: string }>;
        try {
          text = deps.noticeText(effect.problem);
        } catch (error) {
          noticeFailed(effect.id, channel, error);
          deps.outcome({ id: effect.id, channel, ok: false, at: clock.nowMs() });
          return;
        }
        const { title, message } = text;
        let ok = true;
        if (effect.kind === "noticeShow") {
          ok = await noticeCall(effect.id, "show", (link) =>
            link.notify(effect.id, title, message),
          );
        } else {
          for (const service of effect.services) {
            const pushed = await noticeCall(effect.id, "push", (link) =>
              link.push(service, title, message, effect.id),
            );
            ok &&= pushed;
          }
        }
        deps.outcome({ id: effect.id, channel, ok, at: clock.nowMs() });
        break;
      }
      case "noticeDismiss":
        await noticeCall(effect.id, "dismiss", (link) => link.dismiss(effect.id));
        break;
      case "noticeClearPush":
        for (const service of effect.services) {
          await noticeCall(effect.id, "clear", (link) => link.clearPush(service, effect.id));
        }
        break;
    }
  }

  /** Makes one notice call; resolves whether it went through (`noticeFailed` logs a failure). */
  async function noticeCall(
    id: string,
    call: NoticeCall,
    send: (link: HaLink) => Promise<void>,
  ): Promise<boolean> {
    try {
      const ha = deps.ha();
      if (ha === undefined) throw new HeatmasterError("ha_link_missing");
      await send(ha);
      noticeFailures.delete(call);
      return true;
    } catch (error) {
      noticeFailed(id, call, error);
      return false;
    }
  }

  /**
   * Logs a failed notice at warn once per kind of call and failure code, until a call of that kind
   * goes through again: an undelivered notice is tried again every few minutes while it lasts.
   */
  function noticeFailed(id: string, call: NoticeCall, error: unknown): void {
    const code = codeOf(error) ?? errorText(error);
    if (noticeFailures.get(call) === code) return;
    log.warn("a problem notice failed", { id, call, error: errorText(error) });
    noticeFailures.set(call, code);
  }

  /** The window-limit notice of a room (W7); a failure is logged and not retried. */
  async function notifyWindowOpen(roomId: string): Promise<void> {
    const room = deps.room(roomId);
    const ha = deps.ha();
    if (ha === undefined || room === undefined) {
      log.warn("a window notification was not sent: the room is unknown", { roomId });
      return;
    }
    const text = windowNotice(deps.language(), room.name, room.limitMs, room.afterLimit);
    try {
      await ha.notify(noticeId(roomId), text.title, text.message);
    } catch (error) {
      log.warn("a window notification failed", { roomId, error: errorText(error) });
    }
  }

  /** The Away notice (H14); a failure is logged and not retried, as the window notice's. */
  async function notifyAway(): Promise<void> {
    const ha = deps.ha();
    if (ha === undefined) return;
    const text = awayNotice(deps.language());
    try {
      await ha.notify(AWAY_NOTICE_ID, text.title, text.message);
    } catch (error) {
      log.warn("the away notification failed", { error: errorText(error) });
    }
  }

  async function dismissAway(): Promise<void> {
    const ha = deps.ha();
    if (ha === undefined) return;
    try {
      await ha.dismiss(AWAY_NOTICE_ID);
    } catch (error) {
      log.warn("dismissing the away notification failed", { error: errorText(error) });
    }
  }

  async function dismissWindowOpen(roomId: string): Promise<void> {
    const ha = deps.ha();
    if (ha === undefined) return;
    try {
      await ha.dismiss(noticeId(roomId));
    } catch (error) {
      log.warn("dismissing a window notification failed", { roomId, error: errorText(error) });
    }
  }

  return {
    notice: carryOutNotice,
    notifyWindowOpen,
    dismissWindowOpen,
    notifyAway,
    dismissAway,
  };
}

import type { StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { EVENTS_SILENT_MS, RECONNECT_STEPS_MS, connectEvents } from "./events.ts";
import type { ConnectionStatus, EventsDeps, SocketLike } from "./events.ts";
import { stateView } from "../test/builders.ts";

class FakeSocket implements SocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.onopen?.(new Event("open"));
  }
  say(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  drop(): void {
    this.onclose?.({} as CloseEvent);
  }
}

/**
 * Connects on fake sockets and a fake clock. `pass`: the time goes on and the timers that are due
 * run; `sleep`: only the clock goes on, as while a phone or laptop sleeps, whose timers then stand.
 */
function setup() {
  const sockets: FakeSocket[] = [];
  /** When each socket was opened, by the time awake. */
  const openedAt: number[] = [];
  const timers = new Map<number, Readonly<{ run: () => void; at: number }>>();
  let next = 1;
  let awakeMs = 0;
  let asleepMs = 0;
  const deps: EventsDeps = {
    open: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      openedAt.push(awakeMs);
      return socket;
    },
    setTimer: (run, ms) => {
      const handle = next++;
      timers.set(handle, { run, at: awakeMs + ms });
      return handle;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    nowMs: () => awakeMs + asleepMs,
  };
  const statuses: ConnectionStatus[] = [];
  const states: StateView[] = [];
  const events = connectEvents(
    "ws://x/api/events",
    { onState: (s) => states.push(s), onStatus: (s) => statuses.push(s) },
    deps,
  );
  const pass = (ms: number): void => {
    const end = awakeMs + ms;
    for (;;) {
      const due = [...timers].filter(([, { at }]) => at <= end).sort(([, a], [, b]) => a.at - b.at);
      const first = due[0];
      if (first === undefined) break;
      const [handle, { run, at }] = first;
      timers.delete(handle);
      awakeMs = at;
      run();
    }
    awakeMs = end;
  };
  const sleep = (ms: number): void => {
    asleepMs += ms;
  };
  /** Closes the last socket and gives the time until the next one opens. */
  const waitAfterDrop = (): number => {
    const droppedAt = awakeMs;
    sockets.at(-1)?.drop();
    pass(10_000);
    return (openedAt.at(-1) ?? Number.NaN) - droppedAt;
  };
  return { sockets, timers, statuses, states, events, pass, sleep, waitAfterDrop };
}

const PING = JSON.stringify({ type: "ping" });
const MINUTE_MS = 60 * 1000;

describe("events", () => {
  describe("connectEvents", () => {
    describe("At once", () => {
      it('opens the socket and reports "connecting"', () => {
        const { sockets, statuses } = setup();
        expect(sockets).toHaveLength(1);
        expect(statuses).toEqual(["connecting"]);
      });
    });

    describe("When the socket opens", () => {
      it('reports "live"', () => {
        const { sockets, statuses } = setup();
        sockets[0]?.open();
        expect(statuses.at(-1)).toBe("live");
      });
    });

    describe("With a state message", () => {
      it("calls onState with its state", () => {
        const { sockets, states } = setup();
        const state = stateView({ revision: 9 });
        sockets[0]?.say(JSON.stringify({ type: "state", state }));
        expect(states).toEqual([state]);
      });
    });

    describe("With a message that is not JSON, or JSON of another type", () => {
      it("calls nothing and does not throw", () => {
        const { sockets, states, statuses } = setup();
        const before = statuses.length;
        sockets[0]?.say("{nope");
        sockets[0]?.say(JSON.stringify({ type: "other", state: {} }));
        sockets[0]?.say(JSON.stringify(null));
        sockets[0]?.say(new ArrayBuffer(2));
        expect(states).toEqual([]);
        expect(statuses).toHaveLength(before);
      });
    });

    describe("When the socket closes", () => {
      it('reports "lost"', () => {
        const { sockets, statuses } = setup();
        sockets[0]?.open();
        sockets[0]?.drop();
        expect(statuses.at(-1)).toBe("lost");
      });

      it("opens a new socket after 1 s", () => {
        const { sockets, pass } = setup();
        sockets[0]?.drop();
        pass(999);
        expect(sockets).toHaveLength(1);
        pass(1);
        expect(sockets).toHaveLength(2);
      });
    });

    describe("With the socket closing again and again without opening", () => {
      it("the waits are 1 s, 2 s, 5 s, 10 s, 10 s", () => {
        const { waitAfterDrop } = setup();
        const waits = Array.from({ length: 5 }, waitAfterDrop);
        expect(waits).toEqual([1000, 2000, 5000, 10_000, 10_000]);
        expect(RECONNECT_STEPS_MS).toEqual([1000, 2000, 5000, 10_000]);
      });
    });

    describe("When a socket opens after three failures", () => {
      it("the next wait is 1 s again", () => {
        const { sockets, waitAfterDrop } = setup();
        for (let i = 0; i < 3; i += 1) waitAfterDrop();
        sockets.at(-1)?.open();
        expect(waitAfterDrop()).toBe(1000);
      });
    });

    describe("With a ping or a state at least every 75 seconds", () => {
      const talking = () => {
        const events = setup();
        const socket = events.sockets[0];
        socket?.open();
        const state = stateView({ revision: 9 });
        for (const message of [PING, JSON.stringify({ type: "state", state }), PING]) {
          events.pass(EVENTS_SILENT_MS - 1);
          socket?.say(message);
        }
        events.pass(EVENTS_SILENT_MS - 1);
        return { ...events, state };
      };
      it("stays live", () => {
        const { sockets, statuses } = talking();
        expect(EVENTS_SILENT_MS).toBe(75_000);
        expect(statuses).toEqual(["connecting", "live"]);
        expect(sockets).toHaveLength(1);
        expect(sockets[0]?.closed).toBe(false);
      });
      it("passes no ping on as a state", () => {
        const { states, state } = talking();
        expect(states).toEqual([state]);
      });
    });

    describe("With 75 seconds without a message", () => {
      const silent = () => {
        const events = setup();
        events.sockets[0]?.open();
        events.pass(40_000);
        events.sockets[0]?.say(PING);
        events.pass(EVENTS_SILENT_MS - 1);
        expect(events.statuses.at(-1)).toBe("live");
        events.pass(1);
        return events;
      };
      it("reports lost", () => {
        expect(silent().statuses).toEqual(["connecting", "live", "lost"]);
      });
      it("closes the silent socket and opens a new one", () => {
        const { sockets, statuses, pass } = silent();
        expect(sockets[0]?.closed).toBe(true);
        pass(1000);
        expect(sockets).toHaveLength(2);
        sockets[1]?.open();
        expect(statuses.at(-1)).toBe("live");
        expect(sockets[1]?.closed).toBe(false);
      });
    });

    describe("With a socket that never opens", () => {
      it("gives it up after 75 seconds and opens a new one", () => {
        const { sockets, statuses, pass } = setup();
        pass(EVENTS_SILENT_MS - 1);
        expect(sockets[0]?.closed).toBe(false);
        pass(1);
        expect(sockets[0]?.closed).toBe(true);
        expect(statuses).toEqual(["connecting", "lost"]);
        pass(1000);
        expect(sockets).toHaveLength(2);
      });
    });

    describe("When the closed socket still delivers a message", () => {
      it("ignores it", () => {
        const { sockets, statuses, states, pass } = setup();
        sockets[0]?.open();
        pass(EVENTS_SILENT_MS + 1000);
        const before = statuses.length;
        sockets[0]?.say(JSON.stringify({ type: "state", state: stateView() }));
        sockets[0]?.open();
        sockets[0]?.drop();
        expect(states).toEqual([]);
        expect(statuses).toHaveLength(before);
        // Nor does it count as life of the new one.
        pass(EVENTS_SILENT_MS - 1);
        sockets[0]?.say(PING);
        pass(1);
        expect(sockets[1]?.closed).toBe(true);
        expect(sockets).toHaveLength(2);
      });
    });

    describe("After the device slept, with its timers standing still", () => {
      const slept = () => {
        const events = setup();
        events.sockets[0]?.open();
        events.pass(30_000);
        events.sleep(10 * MINUTE_MS);
        return events;
      };
      it("reports lost within seconds, and opens a new socket", () => {
        const { sockets, statuses, pass } = slept();
        pass(5000);
        expect(statuses.at(-1)).toBe("lost");
        expect(sockets[0]?.closed).toBe(true);
        pass(1000);
        expect(sockets).toHaveLength(2);
      });
      it("does not take a state from before the sleep for a new one", () => {
        const { sockets, statuses, states } = slept();
        sockets[0]?.say(JSON.stringify({ type: "state", state: stateView() }));
        expect(states).toEqual([]);
        expect(statuses.at(-1)).toBe("lost");
      });
    });

    describe("With a clock that was put back", () => {
      it("still gives a silent socket up", () => {
        const { sockets, pass, sleep } = setup();
        sleep(-30_000);
        pass(2 * EVENTS_SILENT_MS);
        expect(sockets[0]?.closed).toBe(true);
      });
    });

    describe("close", () => {
      it("closes the socket and leaves no timer", () => {
        const { sockets, timers, events } = setup();
        sockets[0]?.drop();
        expect(timers.size).toBe(1);
        events.close();
        expect(timers.size).toBe(0);
        const open = setup();
        open.events.close();
        expect(open.sockets[0]?.closed).toBe(true);
        expect(open.timers.size).toBe(0);
      });

      it("no further socket is opened", () => {
        const { sockets, events, pass } = setup();
        events.close();
        sockets[0]?.drop();
        pass(5 * MINUTE_MS);
        expect(sockets).toHaveLength(1);
      });
    });
  });
});

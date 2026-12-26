import type { EventMessage, StateView } from "@heatmaster/core";

export const RECONNECT_STEPS_MS: readonly number[] = [1000, 2000, 5000, 10_000];

/** After this long without a message a socket counts as dead: the server sends one every 30 s. */
export const EVENTS_SILENT_MS = 75 * 1000;
/** How often the clock is looked at: a timer may stand still while a phone or laptop sleeps. */
const CLOCK_CHECK_MS = 5 * 1000;

export type ConnectionStatus = "connecting" | "live" | "lost";

/** The four handlers and `close()` of a browser `WebSocket`. */
export interface SocketLike {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

/** `setTimeout` and `clearTimeout` in the browser. */
export type Timers = Readonly<{
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}>;

export type EventsDeps = Timers &
  Readonly<{
    open(url: string): SocketLike;
    /** The clock, in epoch milliseconds. */
    nowMs(): number;
  }>;

function isStateMessage(value: unknown): value is Extract<EventMessage, { type: "state" }> {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Readonly<Record<string, unknown>>;
  return message.type === "state" && typeof message.state === "object" && message.state !== null;
}

/**
 * Follows the server's event stream. After a close a new socket opens after the next step of
 * `RECONNECT_STEPS_MS`; the last step repeats and a socket that opens starts the steps again.
 * A socket without any message for `EVENTS_SILENT_MS`, counted from the call that opens it, is
 * closed and treated the same: a dead connection may never tell. Nothing is heard from a socket
 * that was given up. The server sends the whole state on connect, so nothing is fetched after a
 * reconnect.
 */
export function connectEvents(
  url: string,
  handlers: Readonly<{
    onState(state: StateView): void;
    onStatus(status: ConnectionStatus): void;
  }>,
  deps: EventsDeps,
): Readonly<{ close(): void }> {
  let step = 0;
  /** The socket in use; undefined between two of them, and once closed. */
  let socket: SocketLike | undefined;
  /** The next look at the clock while there is a socket, else the opening of the next one. */
  let timer: unknown;

  function open(): void {
    const current = deps.open(url);
    socket = current;
    let heardAt = deps.nowMs();
    // Also with a clock that was put back meanwhile.
    const silentMs = (): number => Math.abs(deps.nowMs() - heardAt);

    function lose(): void {
      socket = undefined;
      deps.clearTimer(timer);
      const wait = RECONNECT_STEPS_MS[Math.min(step, RECONNECT_STEPS_MS.length - 1)] ?? 10_000;
      step += 1;
      timer = deps.setTimer(open, wait);
      current.close();
      handlers.onStatus("lost");
    }

    function watch(): void {
      const left = EVENTS_SILENT_MS - silentMs();
      if (left <= 0) lose();
      else timer = deps.setTimer(watch, Math.min(left, CLOCK_CHECK_MS));
    }

    current.onopen = () => {
      if (socket !== current) return;
      step = 0;
      handlers.onStatus("live");
    };
    current.onmessage = (event) => {
      if (socket !== current) return;
      // It may have waited here since before a sleep, and be as old: a new socket brings the state.
      if (silentMs() >= EVENTS_SILENT_MS) {
        lose();
        return;
      }
      heardAt = deps.nowMs();
      if (typeof event.data !== "string") return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (isStateMessage(message)) handlers.onState(message.state);
    };
    current.onerror = () => {
      // A close follows every error.
    };
    current.onclose = () => {
      if (socket === current) lose();
    };
    watch();
  }

  handlers.onStatus("connecting");
  open();

  return {
    close() {
      const last = socket;
      socket = undefined;
      deps.clearTimer(timer);
      last?.close();
    },
  };
}

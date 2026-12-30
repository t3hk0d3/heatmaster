import type { MeView, StateView } from "@heatmaster/core";
import { vi } from "vitest";
import type { AppDeps } from "../src/app.ts";
import type { ConnectionStatus } from "../src/events.ts";
import { mountPanel } from "../src/panel/hm-app.ts";
import type { HashPort } from "../src/panel/hm-app.ts";
import type { ClientMocks } from "./builders.ts";
import { fakeClient, ok, stateView } from "./builders.ts";
import { find, settled } from "./dom.ts";

/**
 * A location hash held in memory, telling its listeners of every change; `silent`: of none, as
 * just after the browser's hash is set, whose event comes later.
 */
export function fakeHash(initial: string, silent = false): HashPort & Readonly<{ back(): void }> {
  // The browser's history: the last entry is the open one.
  const entries = [{ value: initial, shown: false }];
  const open = () => entries.at(-1) ?? { value: "", shown: false };
  const listeners = new Set<() => void>();
  const tell = (): void => {
    if (silent) return;
    for (const listener of listeners) listener();
  };
  return {
    get: () => open().value,
    set: (hash) => {
      // The browser makes no entry for the address that is open.
      if (hash === open().value) return;
      entries.push({ value: hash, shown: false });
      tell();
    },
    back: () => {
      entries.pop();
      tell();
    },
    takeNew: () => {
      const { shown } = open();
      open().shown = true;
      return !shown;
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type PanelOptions = Readonly<{
  me?: MeView;
  state?: StateView;
  hash?: string;
  /** The hash tells of no change (see `fakeHash`). */
  silentHash?: boolean;
  /** Client calls to replace; `me` and `state` answer with the options above. */
  client?: Partial<ClientMocks>;
  /** What browser storage holds at the start. */
  stored?: Readonly<Record<string, string>>;
  /** The languages of Home Assistant and the browser, the first one first; English when left out. */
  languages?: readonly string[];
  /** A storage whose every call throws, as in a sandboxed frame. */
  storageThrows?: boolean;
  nowMs?: number;
  /** A clock that may move during the test; it wins over `nowMs`. */
  clock?: () => number;
  /** Answers the panel's questions; yes to all when left out. */
  confirm?: (text: string) => boolean;
}>;

const mounted: (() => void)[] = [];

/** Stops every panel `mountTestPanel` started and empties the page; call it in `afterEach`. */
export function unmountPanels(): void {
  for (const stop of mounted.splice(0)) stop();
  document.body.replaceChildren();
}

/**
 * Mounts the whole panel (store, `hm-app` and the elements it routes to) on a fake client and
 * waits until it has rendered. `push` sends a state message, `status` a connection status.
 */
export async function mountTestPanel(options: PanelOptions = {}) {
  const client = fakeClient({
    me: vi.fn(() => Promise.resolve(ok(options.me ?? { role: "family" }))),
    state: vi.fn(() => Promise.resolve(ok(options.state ?? stateView()))),
    ...options.client,
  });
  let handlers: Parameters<AppDeps["connect"]>[0] | undefined;
  const stored = new Map<string, string>(Object.entries(options.stored ?? {}));
  const throws = options.storageThrows === true;
  const root = document.createElement("div");
  document.body.append(root);
  const hash = fakeHash(options.hash ?? "", options.silentHash);
  const panel = mountPanel(root, {
    client,
    connect: (given) => {
      handlers = given;
      return { close: vi.fn() };
    },
    storage: {
      getItem: (key) => {
        if (throws) throw new Error("storage is blocked");
        return stored.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (throws) throw new Error("storage is blocked");
        stored.set(key, value);
      },
    },
    browserLanguages: options.languages ?? ["en-US"],
    confirm: options.confirm ?? (() => true),
    hash,
    nowMs: () => options.clock?.() ?? options.nowMs ?? Date.UTC(2026, 11, 17, 12),
  });
  mounted.push(() => {
    panel.stop();
  });
  const app = find(root, "hm-app");
  await settled(app);
  return {
    app,
    client,
    stored,
    hash,
    push: async (state: StateView) => {
      handlers?.onState(state);
      await settled(app);
    },
    status: async (status: ConnectionStatus) => {
      handlers?.onStatus(status);
      await settled(app);
    },
  };
}

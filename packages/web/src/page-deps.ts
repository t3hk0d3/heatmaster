import { apiBase, createClient, eventsUrl } from "./api.ts";
import type { AppDeps } from "./app.ts";
import { connectEvents } from "./events.ts";
import type { Timers } from "./events.ts";

/** `localStorage` itself can throw in a sandboxed frame; the pages also ignore a throwing storage. */
function pageStorage(): AppDeps["storage"] {
  return {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => {
      localStorage.setItem(key, value);
    },
  };
}

const pageTimers: Timers = {
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/**
 * The language of the person's profile in Home Assistant, which its page around this one carries;
 * undefined outside Home Assistant. A page of another origin cannot be read, and throws.
 */
export function haLanguage(view: Pick<Window, "parent">): string | undefined {
  try {
    if (view.parent === view) return undefined;
    return view.parent.document.documentElement.lang || undefined;
  } catch {
    return undefined;
  }
}

/**
 * What both pages take from the browser: the API client and the event stream at the page's own
 * base (so both work through ingress), browser storage, the languages (Home Assistant's first), and
 * `window.confirm`.
 */
export function pageAppDeps(): AppDeps {
  const fromHa = haLanguage(window);
  const base = apiBase(location.pathname);
  const url = eventsUrl(location.href);
  return {
    client: createClient(base, (input, init) => fetch(input, init), pageTimers),
    connect: (handlers) =>
      connectEvents(url, handlers, {
        ...pageTimers,
        open: (address) => new WebSocket(address),
        nowMs: () => Date.now(),
      }),
    storage: pageStorage(),
    browserLanguages: [...(fromHa === undefined ? [] : [fromHa]), ...navigator.languages],
    confirm: (text) => window.confirm(text),
  };
}

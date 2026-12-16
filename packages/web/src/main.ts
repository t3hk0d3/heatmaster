import { apiBase, createClient, eventsUrl } from "./api.ts";
import type { AppDeps } from "./app.ts";
import { connectEvents } from "./events.ts";
import { mountPanel } from "./panel/hm-app.ts";
import type { HashPort } from "./panel/hm-app.ts";

/** `localStorage` itself can throw in a sandboxed frame; the store also ignores a throwing storage. */
function pageStorage(): AppDeps["storage"] {
  return {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => {
      localStorage.setItem(key, value);
    },
  };
}

const pageHash: HashPort = {
  get: () => location.hash,
  set: (hash) => {
    location.hash = hash;
  },
  onChange: (listener) => {
    window.addEventListener("hashchange", listener);
    return () => {
      window.removeEventListener("hashchange", listener);
    };
  },
};

const root = document.getElementById("app");
if (root !== null) {
  const base = apiBase(location.pathname);
  const url = eventsUrl(location.href);
  mountPanel(root, {
    client: createClient(base, (input, init) => fetch(input, init)),
    connect: (handlers) =>
      connectEvents(url, handlers, {
        open: (address) => new WebSocket(address),
        setTimer: (run, ms) => setTimeout(run, ms),
        clearTimer: (handle) => {
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      }),
    storage: pageStorage(),
    browserLanguages: navigator.languages,
    confirm: (text) => window.confirm(text),
    hash: pageHash,
    nowMs: () => Date.now(),
  });
}

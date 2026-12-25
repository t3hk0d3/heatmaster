import { pageAppDeps } from "./page-deps.ts";
import { mountPanel } from "./panel/hm-app.ts";
import type { HashPort } from "./panel/hm-app.ts";

const pageHash: HashPort = {
  get: () => location.hash,
  set: (hash) => {
    location.hash = hash;
  },
  takeNew: () => {
    if (history.state !== null) return false;
    history.replaceState({ shown: true }, "");
    return true;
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
  mountPanel(root, { ...pageAppDeps(), hash: pageHash, nowMs: () => Date.now() });
}

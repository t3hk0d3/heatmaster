import type { ApplyRequest, ConfigView, PlanView } from "@heatmaster/core";
import type { Result } from "../api.ts";
import type { Language } from "../i18n.ts";
import type { Route } from "./router.ts";
import type { ActionKey } from "./store.ts";

/** Called by `hm-app` with the outcome of the store action an event asked for. */
export type Done<T> = (result: Result<T>) => void;

/**
 * Every intent an element reports, by event name, with its detail. Elements emit them with
 * `emit`; `hm-app` turns each into a store action (the YAML editor's `done` gets the result).
 */
export interface PanelEvents {
  "hm-language": Readonly<{ language: Language }>;
  "hm-navigate": Readonly<{ route: Route }>;
  "hm-stop-writing": Readonly<Record<string, never>>;
  "hm-release-writes": Readonly<Record<string, never>>;
  "hm-dismiss-error": Readonly<{ key: ActionKey }>;
  "hm-load-config": Readonly<{ done: Done<ConfigView> }>;
  "hm-preview-config": Readonly<{ request: ApplyRequest; done: Done<PlanView> }>;
  "hm-apply-config": Readonly<{ request: ApplyRequest; done: Done<PlanView> }>;
  /** The YAML editor asks its menu to close it (handled by `hm-admin-menu`, not `hm-app`). */
  "hm-close-editor": Readonly<Record<string, never>>;
}

declare global {
  interface HTMLElementEventMap {
    "hm-language": CustomEvent<PanelEvents["hm-language"]>;
    "hm-navigate": CustomEvent<PanelEvents["hm-navigate"]>;
    "hm-stop-writing": CustomEvent<PanelEvents["hm-stop-writing"]>;
    "hm-release-writes": CustomEvent<PanelEvents["hm-release-writes"]>;
    "hm-dismiss-error": CustomEvent<PanelEvents["hm-dismiss-error"]>;
    "hm-load-config": CustomEvent<PanelEvents["hm-load-config"]>;
    "hm-preview-config": CustomEvent<PanelEvents["hm-preview-config"]>;
    "hm-apply-config": CustomEvent<PanelEvents["hm-apply-config"]>;
    "hm-close-editor": CustomEvent<PanelEvents["hm-close-editor"]>;
  }
}

/** Dispatches the event from `from`; it bubbles and crosses shadow roots up to `hm-app`. */
export function emit<K extends keyof PanelEvents>(
  from: HTMLElement,
  name: K,
  detail: PanelEvents[K],
): void {
  from.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
}

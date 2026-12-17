import type {
  ApplyRequest,
  ChildLockPolicy,
  ConfigView,
  HouseChoice,
  OffRequest,
  OverrideRequest,
  PlanView,
  RoomChoiceRequest,
} from "@heatmaster/core";
import type { Result } from "../api.ts";
import type { Language } from "../i18n.ts";
import type { Route } from "./router.ts";
import type { ActionKey, RoomsView } from "./store.ts";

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
  /** A room card or tile was tapped: open the room's page. */
  "hm-open-room": Readonly<{ roomId: string }>;
  /** A room's temperature was tapped: open its quick change. */
  "hm-quick-change": Readonly<{ roomId: string }>;
  "hm-set-rooms-view": Readonly<{ view: RoomsView }>;
  "hm-set-house-mode": Readonly<{ mode: HouseChoice }>;
  /** Plans a vacation; `from` and `until` are ISO instants. */
  "hm-set-vacation": Readonly<{ from: string; until: string }>;
  "hm-clear-vacation": Readonly<Record<string, never>>;
  /** The quick change saves a target or preset for the room. */
  "hm-override-room": Readonly<{ roomId: string; request: OverrideRequest }>;
  /** The quick change turns the room off. */
  "hm-turn-off-room": Readonly<{ roomId: string; request: OffRequest }>;
  /** The quick change puts the room back on its schedule. */
  "hm-resume-room": Readonly<{ roomId: string }>;
  "hm-close-quick-change": Readonly<Record<string, never>>;
  /** The room page makes one of the room's choices. */
  "hm-room-choice": Readonly<{ roomId: string; choice: RoomChoiceRequest }>;
  /** The room page sets the house's child-lock policy. */
  "hm-house-child-lock": Readonly<{ policy: ChildLockPolicy }>;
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
    "hm-open-room": CustomEvent<PanelEvents["hm-open-room"]>;
    "hm-quick-change": CustomEvent<PanelEvents["hm-quick-change"]>;
    "hm-set-rooms-view": CustomEvent<PanelEvents["hm-set-rooms-view"]>;
    "hm-set-house-mode": CustomEvent<PanelEvents["hm-set-house-mode"]>;
    "hm-set-vacation": CustomEvent<PanelEvents["hm-set-vacation"]>;
    "hm-clear-vacation": CustomEvent<PanelEvents["hm-clear-vacation"]>;
    "hm-override-room": CustomEvent<PanelEvents["hm-override-room"]>;
    "hm-turn-off-room": CustomEvent<PanelEvents["hm-turn-off-room"]>;
    "hm-resume-room": CustomEvent<PanelEvents["hm-resume-room"]>;
    "hm-close-quick-change": CustomEvent<PanelEvents["hm-close-quick-change"]>;
    "hm-room-choice": CustomEvent<PanelEvents["hm-room-choice"]>;
    "hm-house-child-lock": CustomEvent<PanelEvents["hm-house-child-lock"]>;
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

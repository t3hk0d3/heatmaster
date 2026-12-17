import type { StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import type { Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import { translator } from "../i18n.ts";
import type { Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import "./hm-header.ts";
import "./hm-quick-change.ts";
import "./hm-room-page.ts";
import "./hm-rooms.ts";
import "./hm-status-strip.ts";
import { emit } from "./panel-events.ts";
import { parseRoute, routeHash } from "./router.ts";
import type { Route } from "./router.ts";
import { createStore, lastError } from "./store.ts";
import type { PanelSnapshot, PanelStore } from "./store.ts";
import { base, theme } from "./theme.ts";

/** The page's location hash: `location.hash` and its `hashchange` event in the browser. */
export type HashPort = Readonly<{
  get(): string;
  set(hash: string): void;
  /** Calls `listener` after every change of the hash; returns the unsubscribe. */
  onChange(listener: () => void): () => void;
}>;

const NOT_STARTED: Result<never> = {
  ok: false,
  status: 0,
  error: { code: "not_started", message: "", data: {} },
};

export type PanelDeps = AppDeps & Readonly<{ hash: HashPort; nowMs(): number }>;

/** What `hm-app` works with; `mountPanel` sets it before the element is connected. */
export type PanelHost = Readonly<{
  store: PanelStore;
  hash: HashPort;
  confirm(text: string): boolean;
  /** The panel's clock, in epoch milliseconds. */
  nowMs(): number;
}>;

/**
 * The panel: the header, the status strip, the routed tab and the toast with the last action
 * error. It is the one element that turns the other elements' `hm-<verb>` events into store
 * actions. It renders the routed page: the Rooms tab (`hm-rooms`) or a room's page
 * (`hm-room-page`). It also holds which room's quick change is open and whether its call is in
 * flight, and closes it when that call succeeds.
 */
export class HmApp extends LitElement {
  static override properties = {
    panel: { attribute: false },
    snapshot: { state: true },
    route: { state: true },
    quickChange: { state: true },
    quickChangeBusy: { state: true },
  };

  static override styles = [
    theme,
    base,
    css`
      :host {
        display: block;
        min-height: 100vh;
        box-sizing: border-box;
        background: var(--hm-bg);
        padding: var(--hm-space-4);
      }
      .page {
        max-width: 1100px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      nav {
        display: flex;
        gap: var(--hm-space-5);
        border-bottom: 1px solid var(--hm-border);
        overflow-x: auto;
      }
      nav a {
        padding: var(--hm-space-1) 0;
        color: var(--hm-text-secondary);
        text-decoration: none;
        white-space: nowrap;
      }
      nav a[aria-current="page"] {
        color: var(--hm-text-primary);
        font-weight: 500;
        border-bottom: 2px solid var(--hm-text-primary);
      }
      .toast {
        position: fixed;
        left: 50%;
        bottom: var(--hm-space-4);
        transform: translateX(-50%);
        width: min(480px, calc(100% - 2 * var(--hm-space-4)));
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: var(--hm-space-3);
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-danger);
        color: var(--hm-text-danger);
        box-shadow: var(--hm-shadow);
      }
      .toast p {
        margin: 0;
        flex: 1;
      }
    `,
  ];

  declare panel: PanelHost | undefined;
  declare snapshot: PanelSnapshot | undefined;
  declare route: Route;
  /** The room whose quick change is open; undefined: none is. */
  declare quickChange: string | undefined;
  /** Whether a call of the quick change is in flight; another is not sent meanwhile. */
  declare quickChangeBusy: boolean;
  private unsubscribe: readonly (() => void)[] = [];

  constructor() {
    super();
    this.panel = undefined;
    this.snapshot = undefined;
    this.route = { tab: "rooms" };
    this.quickChange = undefined;
    this.quickChangeBusy = false;
    this.addEventListener("hm-language", (event) => {
      this.panel?.store.setLanguage(event.detail.language);
    });
    this.addEventListener("hm-navigate", (event) => {
      this.panel?.hash.set(routeHash(event.detail.route));
    });
    this.addEventListener("hm-stop-writing", () => {
      void this.panel?.store.stopWriting();
    });
    this.addEventListener("hm-release-writes", () => {
      this.releaseWrites();
    });
    this.addEventListener("hm-dismiss-error", (event) => {
      this.panel?.store.dismissError(event.detail.key);
    });
    this.addEventListener("hm-open-room", (event) => {
      this.panel?.hash.set(routeHash({ tab: "room", roomId: event.detail.roomId }));
    });
    this.addEventListener("hm-quick-change", (event) => {
      if (this.quickChangeBusy) return;
      // A refusal from an earlier opening is not the new draft's.
      this.panel?.store.dismissError("quick_change");
      this.quickChange = event.detail.roomId;
    });
    this.addEventListener("hm-close-quick-change", () => {
      if (!this.quickChangeBusy) this.quickChange = undefined;
    });
    this.addEventListener("hm-override-room", (event) => {
      const { roomId, request } = event.detail;
      this.quickChangeCall(roomId, (store) => store.override(roomId, request));
    });
    this.addEventListener("hm-turn-off-room", (event) => {
      const { roomId, request } = event.detail;
      this.quickChangeCall(roomId, (store) => store.off(roomId, request));
    });
    this.addEventListener("hm-resume-room", (event) => {
      const { roomId } = event.detail;
      this.quickChangeCall(roomId, (store) => store.resume(roomId));
    });
    this.addEventListener("hm-set-rooms-view", (event) => {
      this.panel?.store.setRoomsView(event.detail.view);
    });
    this.addEventListener("hm-set-house-mode", (event) => {
      void this.panel?.store.houseMode(event.detail.mode);
    });
    this.addEventListener("hm-set-vacation", (event) => {
      void this.panel?.store.setVacation(event.detail.from, event.detail.until);
    });
    this.addEventListener("hm-clear-vacation", () => {
      void this.panel?.store.clearVacation();
    });
    this.addEventListener("hm-room-choice", (event) => {
      void this.panel?.store.roomChoice(event.detail.roomId, event.detail.choice);
    });
    this.addEventListener("hm-house-child-lock", (event) => {
      void this.panel?.store.houseChildLock(event.detail.policy);
    });
    this.addEventListener("hm-load-config", (event) => {
      void this.call((store) => store.loadConfig()).then(event.detail.done);
    });
    this.addEventListener("hm-preview-config", (event) => {
      void this.call((store) => store.previewConfig(event.detail.request)).then(event.detail.done);
    });
    this.addEventListener("hm-apply-config", (event) => {
      void this.call((store) => store.applyConfig(event.detail.request)).then(event.detail.done);
    });
  }

  /**
   * Makes one quick change call at a time: one asked for while another is in flight is dropped.
   * Success closes the room's sheet; a refusal keeps it open with the store's error.
   */
  private quickChangeCall(roomId: string, run: (store: PanelStore) => Promise<Result<void>>): void {
    const panel = this.panel;
    if (panel === undefined || this.quickChangeBusy) return;
    this.quickChangeBusy = true;
    void run(panel.store).then((result) => {
      this.quickChangeBusy = false;
      if (result.ok && this.quickChange === roomId) this.quickChange = undefined;
    });
  }

  /** Runs a store call for a `done`; without a store the answer is `not_started`, never dropped. */
  private call<T>(run: (store: PanelStore) => Promise<Result<T>>): Promise<Result<T>> {
    const panel = this.panel;
    if (panel === undefined) return Promise.resolve(NOT_STARTED);
    return run(panel.store);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const panel = this.panel;
    if (panel === undefined) return;
    const follow = (): void => {
      this.snapshot = panel.store.snapshot;
    };
    const readHash = (): void => {
      this.route = parseRoute(panel.hash.get());
    };
    follow();
    readHash();
    this.unsubscribe = [panel.store.subscribe(follow), panel.hash.onChange(readHash)];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const stop of this.unsubscribe) stop();
    this.unsubscribe = [];
  }

  private releaseWrites(): void {
    const panel = this.panel;
    const language = this.snapshot?.language ?? "en";
    if (panel === undefined) return;
    if (!panel.confirm(translator(language)("header.release_question"))) return;
    void panel.store.releaseWrites();
  }

  protected override updated(): void {
    if (this.snapshot !== undefined) {
      this.ownerDocument.documentElement.lang = this.snapshot.language;
    }
  }

  private rooms(snapshot: PanelSnapshot, state: StateView): TemplateResult {
    return html`<hm-rooms
      .state=${state}
      .me=${snapshot.me}
      .language=${snapshot.language}
      .nowMs=${snapshot.nowMs}
      .view=${snapshot.roomsView}
    ></hm-rooms>`;
  }

  /** The routed tab; a room id the state does not hold shows the Rooms tab with a note. */
  private page(snapshot: PanelSnapshot, t: Translate): TemplateResult {
    const state = snapshot.state;
    if (state === undefined) return html`<p class="note">${t("app.loading")}</p>`;
    const route = this.route;
    if (route.tab === "rooms") return this.rooms(snapshot, state);
    if (!state.rooms.some((room) => room.roomId === route.roomId)) {
      return html`<p class="note not-found">${t("panel.room_not_found", { id: route.roomId })}</p>
        ${this.rooms(snapshot, state)}`;
    }
    return html`<hm-room-page
      .roomId=${route.roomId}
      .state=${state}
      .me=${snapshot.me}
      .errors=${snapshot.errors}
      .language=${snapshot.language}
      .nowMs=${snapshot.nowMs}
    ></hm-room-page>`;
  }

  /** The open room's quick change; it is hidden while the state does not hold the room. */
  private quickChangeSheet(snapshot: PanelSnapshot, state: StateView): TemplateResult {
    const room = state.rooms.find((candidate) => candidate.roomId === this.quickChange);
    return html`<hm-quick-change
      .open=${room !== undefined}
      .room=${room}
      .timeZone=${state.timeZone}
      .error=${snapshot.errors.get("quick_change")}
      .busy=${this.quickChangeBusy}
      .language=${snapshot.language}
      .clock=${this.clock}
    ></hm-quick-change>`;
  }

  private readonly clock = (): number => this.panel?.nowMs() ?? Date.now();

  private toast(snapshot: PanelSnapshot, t: Translate): TemplateResult | typeof nothing {
    const last = lastError(snapshot.errors);
    if (last === undefined) return nothing;
    return html`<div class="toast" role="alert">
      <p>${errorText(last.error, t)}</p>
      <button
        type="button"
        @click=${() => {
          emit(this, "hm-dismiss-error", { key: last.key });
        }}
      >
        ${t("panel.toast.dismiss")}
      </button>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const snapshot = this.snapshot;
    if (snapshot === undefined) return nothing;
    const t = translator(snapshot.language);
    const { state } = snapshot;
    return html`<div class="page">
        <hm-header
          .state=${state}
          .me=${snapshot.me}
          .errors=${snapshot.errors}
          .language=${snapshot.language}
        ></hm-header>
        ${
          state === undefined
            ? nothing
            : html`<hm-status-strip
                .state=${state}
                .language=${snapshot.language}
              ></hm-status-strip>`
        }
        <nav aria-label=${t("panel.tabs")}>
          <a
            href=${routeHash({ tab: "rooms" })}
            aria-current=${this.route.tab === "rooms" ? "page" : nothing}
            >${t("panel.tabs.rooms")}</a
          >
        </nav>
        ${
          snapshot.status === "lost"
            ? html`<p class="note bad connection" role="status">${t("panel.connection.lost")}</p>`
            : nothing
        }
        ${
          snapshot.startError === undefined
            ? nothing
            : html`<p class="note bad" role="alert">${errorText(snapshot.startError, t)}</p>`
        }
        ${this.page(snapshot, t)}
      </div>
      ${state === undefined ? nothing : this.quickChangeSheet(snapshot, state)}
      ${this.toast(snapshot, t)}`;
  }
}

customElements.define("hm-app", HmApp);

declare global {
  interface HTMLElementTagNameMap {
    "hm-app": HmApp;
  }
}

/** Builds the store, puts `hm-app` in `root` and starts following the server. */
export function mountPanel(root: HTMLElement, deps: PanelDeps): Readonly<{ stop(): void }> {
  const store = createStore(deps);
  const app = root.ownerDocument.createElement("hm-app");
  app.panel = {
    store,
    hash: deps.hash,
    confirm: (text) => deps.confirm(text),
    nowMs: () => deps.nowMs(),
  };
  root.replaceChildren(app);
  store.start();
  return {
    stop() {
      app.remove();
      store.stop();
    },
  };
}

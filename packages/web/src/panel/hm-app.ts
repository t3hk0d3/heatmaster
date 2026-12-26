import type { ApiError, ScheduleView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { mayBeDone } from "../api.ts";
import type { Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import { translator } from "../i18n.ts";
import type { TextKey, Translate } from "../i18n.ts";
import { actionErrorText, errorText } from "../render.ts";
import { sameEvent } from "../vacation.ts";
import { arrivalKey, hasArrived } from "./arrived.ts";
import type { DroppedDraft } from "./config-draft.ts";
import type { EditOutcome } from "./config-form.ts";
import { droppedText } from "./form-parts.ts";
import "./hm-add-room.ts";
import "./hm-add-valve.ts";
import "./hm-header.ts";
import "./hm-house-notice.ts";
import "./hm-house-settings.ts";
import "./hm-quick-change.ts";
import "./hm-problems.ts";
import "./hm-room-page.ts";
import "./hm-rooms.ts";
import "./hm-schedule-dialog.ts";
import "./hm-schedule-page.ts";
import "./hm-schedules.ts";
import "./hm-seasons.ts";
import "./hm-status-strip.ts";
import { pageTitle, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { ScheduleAction } from "./panel-events.ts";
import { parseRoute, routeHash, samePage } from "./router.ts";
import type { Route } from "./router.ts";
import {
  lostOnRestart,
  savedRange,
  savedText,
  savedUnsent,
  savedWarns,
  showsWarned,
} from "./saved-text.ts";
import type { Saved } from "./saved-text.ts";
import {
  HOUSE_PANEL_KEYS,
  SEASONS_PAGE_KEYS,
  createStore,
  lastError,
  savedScheduleId,
  scheduleKey,
  setupRoomId,
} from "./store.ts";
import type { ActionKey, PanelSnapshot, PanelStore } from "./store.ts";
import { base, theme } from "./theme.ts";

/** The page's location hash: `location.hash` and its `hashchange` event in the browser. */
export type HashPort = Readonly<{
  get(): string;
  set(hash: string): void;
  /** Calls `listener` after every change of the hash; returns the unsubscribe. */
  onChange(listener: () => void): () => void;
  /**
   * Whether the open entry of the browser's history is asked about for the first time: a link was
   * followed. False once a person comes back to it, when the browser puts the page where it was.
   */
  takeNew(): boolean;
}>;

const NOT_STARTED_ERROR: ApiError = { code: "not_started", message: "", data: {} };

const NOT_STARTED: Result<never> = { ok: false, status: 0, error: NOT_STARTED_ERROR };

export type PanelDeps = AppDeps & Readonly<{ hash: HashPort; nowMs(): number }>;

/** The open dialog: the problems, Add room, Add valve or an action of the schedule list. */
export type OpenDialog =
  | Readonly<{ kind: "problems" }>
  | Readonly<{ kind: "add_room" }>
  | Readonly<{ kind: "add_valve"; roomId: string }>
  | Readonly<{ kind: "schedule_action"; action: ScheduleAction; scheduleId: string | undefined }>;

/** How long the saved notice stays. */
const SAVED_MS = 6000;
/** How long an edit of a form leaves it, unless it is about that form: it may still be read. */
const READ_MS = 3000;
/** What the page scrolls to stays this far from the bar and the notice, for its focus ring. */
const EDGE_GAP_PX = 8;

/**
 * A call of the open dialog that failed and may be done all the same. `areaId`: the area it moves
 * the valve to; undefined: a new one, known by its name only.
 */
type Awaited = Readonly<{
  dialog: OpenDialog;
  saved: Saved;
  valveId: string;
  areaId: string | undefined;
  name: string | undefined;
}>;

/** What to wait for after such a call; undefined: nothing that the state could show for sure. */
function awaitedMove(dialog: OpenDialog, saved: Saved, error: ApiError): Awaited | undefined {
  if (!mayBeDone(error)) return undefined;
  if (saved.kind === "add_valve") {
    const { valveId, roomId } = saved;
    return { dialog, saved, valveId, areaId: roomId, name: undefined };
  }
  if (saved.kind !== "add_room") return undefined;
  const { valveId, areaId, name } = saved.request;
  const made = error.data.areaId;
  return { dialog, saved, valveId, areaId: typeof made === "string" ? made : areaId, name };
}

/** A change without an answer: with which error and state it was given up and sent. */
type Late = Readonly<{ saved: Saved; error: ApiError; before: StateView | undefined }>;

/**
 * What the open dialog did before the person moved on in it: the last call that was done, until
 * another starts, and the valves that were moved, which a state may still show outside.
 */
type DialogDone = Readonly<{ saved: Saved | undefined; valveIds: readonly string[] }>;

const NOTHING_DONE: DialogDone = { saved: undefined, valveIds: [] };

type Action = (store: PanelStore) => Promise<Result<void>>;

/** The page of each settings form, and the notice that it was saved. */
const SETTINGS_PAGES = {
  modes_form: { tab: "seasons", saved: { kind: "modes" } },
  house_form: { tab: "settings", saved: { kind: "house_settings" } },
} as const satisfies Readonly<
  Partial<Record<ActionKey, Readonly<{ tab: Route["tab"]; saved: Saved }>>>
>;

const settingsPage = (key: ActionKey) =>
  key === "modes_form" || key === "house_form" ? SETTINGS_PAGES[key] : undefined;

/** What asks before a page with a draft is left; the others hold none. */
const leaveQuestion = (tab: Route["tab"]): TextKey =>
  tab === "schedule"
    ? "panel.schedule.leave_question"
    : tab === "seasons" || tab === "settings"
      ? "panel.settings.leave_question"
      : "panel.setup.leave_question";

/** What `hm-app` works with; `mountPanel` sets it before the element is connected. */
export type PanelHost = Readonly<{
  store: PanelStore;
  hash: HashPort;
  confirm(text: string): boolean;
  /** The panel's clock, in epoch milliseconds. */
  nowMs(): number;
}>;

/** The heading of a block of the page, which the house mode there may hold. */
async function blockHeading(page: LitElement, block: string): Promise<HTMLElement | null> {
  const wanted = `[data-block="${block}"]`;
  const own = page.renderRoot.querySelector<HTMLElement>(wanted);
  if (own !== null) return own;
  const mode = page.renderRoot.querySelector("hm-house-mode");
  await mode?.updateComplete;
  return mode?.renderRoot.querySelector<HTMLElement>(wanted) ?? null;
}

/**
 * The panel: the header, the status strip, the house notice, the routed tab and the toast with the
 * last action error. It is the one element that turns the other elements' `hm-<verb>` events into
 * store actions. It renders the routed page: the Rooms tab (`hm-rooms`), a room's page
 * (`hm-room-page`), the Schedules tab (`hm-schedules`), a schedule's page (`hm-schedule-page`), the
 * Seasons and modes tab (`hm-seasons`) or House settings (`hm-house-settings`).
 * It also holds which room's quick change is open, which dialog (`OpenDialog`) is, and
 * whether the house mode panel is, with whether their calls are in flight, and closes each when its
 * call succeeds. Every action the server accepts shows the saved notice, which goes with the next
 * edit of a form, once it could be read, and when a menu or a dialog opens.
 */
export class HmApp extends LitElement {
  static override properties = {
    panel: { attribute: false },
    snapshot: { state: true },
    route: { state: true },
    quickChange: { state: true },
    quickChangeBusy: { state: true },
    dialog: { state: true },
    dialogBusy: { state: true },
    dialogDone: { state: true },
    houseOpen: { state: true },
    houseBusy: { state: true },
    houseSaved: { state: true },
    seasonBusy: { state: true },
    seasonSaved: { state: true },
    drafted: { state: true },
    dropped: { state: true },
    barHeight: { state: true },
    saved: { state: true },
    kept: { state: true },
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
      /* In view wherever the page is scrolled to, but under an open menu and the form bar. */
      .connection-region {
        position: sticky;
        top: 0;
        z-index: 10;
      }
      .connection {
        box-shadow: var(--hm-shadow);
      }
      .messages {
        position: fixed;
        left: 50%;
        bottom: var(--hm-space-4);
        transform: translateX(-50%);
        z-index: 20;
        width: min(480px, calc(100% - 2 * var(--hm-space-4)));
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
        pointer-events: none;
      }
      .messages.above-bar {
        bottom: calc(var(--hm-space-2) + var(--bar-height));
      }
      .saved {
        margin: 0;
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-success);
        color: var(--hm-text-success);
        box-shadow: var(--hm-shadow);
      }
      .kept-region {
        outline: none;
      }
      /* Always there to be read out; while it is empty it takes no gap between its neighbours. */
      .connection-region.empty,
      .kept-region.empty {
        position: absolute;
      }
      .kept {
        display: flex;
        scroll-margin: var(--hm-space-2);
        align-items: flex-start;
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .kept p {
        margin: 0;
        flex: 1;
        min-width: 0;
        padding: var(--hm-space-3);
        overflow-wrap: anywhere;
      }
      .kept button {
        flex: none;
        width: 44px;
        height: 44px;
        padding: 0;
        border: none;
        background: none;
        color: inherit;
        font-size: 20px;
        line-height: 1;
      }
      .toast {
        pointer-events: auto;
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
  declare dialog: OpenDialog | undefined;
  /** Whether the open dialog's call is in flight; another is not sent meanwhile. */
  declare dialogBusy: boolean;
  declare dialogDone: DialogDone;
  /** Whether the Rooms tab shows the house mode panel. */
  declare houseOpen: boolean;
  /** Whether a call of the house mode panel is in flight; another is not sent meanwhile. */
  declare houseBusy: boolean;
  /** The house mode panel's call accepted last; the panel then closes or keeps its other draft. */
  declare houseSaved: Saved | undefined;
  /** Whether a call for the season is in flight; another is not sent meanwhile. */
  declare seasonBusy: boolean;
  /** The season's call accepted last. */
  declare seasonSaved: Saved | undefined;
  /** Whether the open page's form holds changes not saved; leaving then asks first. */
  declare drafted: boolean;
  /** The open room or schedule went elsewhere while it held changes, which went with it. */
  declare dropped: DroppedDraft | undefined;
  /** The height of the open page's form bar; the messages stand above it. */
  declare barHeight: number | undefined;
  /** A schedule made here that no state may hold yet, with the revision it was saved as. */
  private created: readonly Readonly<{ schedule: ScheduleView; revision: number }>[] = [];
  /** The last state `withCreated` added it to, and the result. */
  private filled: Readonly<{ from: StateView; state: StateView }> | undefined = undefined;
  /** A save of the open page's changes has no answer: leaving may or may not lose them. */
  private unanswered = false;
  /** The schedule dialog whose last save was refused or found the config changed elsewhere. */
  private unsaved: OpenDialog | undefined = undefined;
  /** What the open dialog's last call may still do, until another call starts. */
  private awaited: Awaited | undefined = undefined;
  /** The changes without an answer whose arrival a state would show, by the key of their error. */
  private readonly late = new Map<ActionKey, Late>();
  /** The state from before the connection was lost, until the first one after it. */
  private stale: StateView | undefined = undefined;
  /** The name each schedule had last, for one that is no longer in the state. */
  private readonly names = new Map<string, string>();
  /** The address of the shown route. */
  private address = "";
  /** Where a page just opened by a link starts, until it is shown there; undefined: it is. */
  private landing: Readonly<{ block: string | undefined; top: number }> | undefined = undefined;
  /** How far the list of rooms was scrolled when a link led away from it. */
  private listTop = 0;
  /** "All rooms" was followed, which leads back to that place as the browser's Back does. */
  private toList = false;
  /**
   * The saved notice shown now; a new object for each text. `choiceOpen` and `unsent` are as they
   * were when the change was accepted, for a text that is made again.
   */
  declare saved:
    | Readonly<{
        text: string;
        about: Saved;
        since: number;
        choiceOpen: boolean;
        unsent: boolean;
      }>
    | undefined;
  /**
   * The saved notice that warns of a planned Vacation. It stays in the page until it is closed, the
   * page changes or it is true no more. `shown`: the state has shown what it speaks of; `unsent`:
   * nothing of it was sent yet.
   */
  declare kept:
    Readonly<{ text: string; about: Saved; shown: boolean; unsent: boolean }> | undefined;
  private savedTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  private unsubscribe: readonly (() => void)[] = [];
  /** The notice of a lost connection as last rendered. */
  private notice: HTMLElement | undefined = undefined;
  private readonly noticeSize = new ResizeObserver(() => {
    this.makeRoom("top", this.notice?.offsetHeight);
  });

  constructor() {
    super();
    this.panel = undefined;
    this.snapshot = undefined;
    this.route = { tab: "rooms" };
    this.quickChange = undefined;
    this.quickChangeBusy = false;
    this.dialog = undefined;
    this.dialogBusy = false;
    this.dialogDone = NOTHING_DONE;
    this.houseOpen = false;
    this.houseBusy = false;
    this.houseSaved = undefined;
    this.seasonBusy = false;
    this.seasonSaved = undefined;
    this.drafted = false;
    this.dropped = undefined;
    this.barHeight = undefined;
    this.saved = undefined;
    this.kept = undefined;
    this.addEventListener("hm-language", (event) => {
      this.panel?.store.setLanguage(event.detail.language);
    });
    this.addEventListener("hm-navigate", (event) => {
      this.panel?.hash.set(routeHash(event.detail.route));
    });
    this.addEventListener("hm-stop-writing", () => {
      this.stopWriting();
    });
    this.addEventListener("hm-release-writes", () => {
      this.releaseWrites();
    });
    this.addEventListener("hm-confirm", (event) => {
      const { question, confirmed } = event.detail;
      if (this.panel?.confirm(question) === true) confirmed();
    });
    this.addEventListener("hm-dismiss-error", (event) => {
      this.panel?.store.dismissError(event.detail.key);
    });
    this.addEventListener("hm-open-room", (event) => {
      this.panel?.hash.set(routeHash({ tab: "room", roomId: event.detail.roomId }));
    });
    this.addEventListener("hm-back-to-rooms", () => {
      this.toList = true;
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
      this.quickChangeCall(roomId, { kind: "override", roomId, request }, (store) =>
        store.override(roomId, request),
      );
    });
    this.addEventListener("hm-turn-off-room", (event) => {
      const { roomId, request } = event.detail;
      this.quickChangeCall(roomId, { kind: "off", roomId, request }, (store) =>
        store.off(roomId, request),
      );
    });
    this.addEventListener("hm-resume-room", (event) => {
      const { roomId } = event.detail;
      this.quickChangeCall(roomId, { kind: "resume", roomId }, (store) => store.resume(roomId));
    });
    this.addEventListener("hm-set-rooms-view", (event) => {
      this.panel?.store.setRoomsView(event.detail.view);
    });
    this.addEventListener("hm-open-house-panel", () => {
      this.setHousePanel(true);
    });
    this.addEventListener("hm-close-house-panel", () => {
      if (!this.houseBusy) this.setHousePanel(false);
    });
    this.addEventListener("hm-set-house-mode", (event) => {
      const request = event.detail;
      this.houseCall({ kind: "house_mode", ...request }, (store) => store.houseMode(request));
    });
    this.addEventListener("hm-set-season", (event) => {
      const { season } = event.detail;
      this.seasonCall({ kind: "season", season }, (store) => store.season(season));
    });
    this.addEventListener("hm-set-vacation", (event) => {
      const { from, until } = event.detail;
      this.houseCall({ kind: "vacation", from, until }, (store) => store.setVacation(from, until));
    });
    this.addEventListener("hm-clear-vacation", () => {
      this.houseCall({ kind: "vacation_cleared" }, (store) => store.clearVacation());
    });
    this.addEventListener("hm-ignore-event", ({ detail: { event } }) => {
      const taken = this.snapshot?.state?.houseMode?.calendar;
      const running = taken?.startedAt !== undefined && sameEvent(taken, event);
      this.houseCall({ kind: "event_ignored", event, running }, (store) =>
        store.ignoreEvent(event),
      );
    });
    this.addEventListener("hm-room-choice", (event) => {
      const { roomId, choice } = event.detail;
      void this.act({ kind: "room_choice", roomId, choice }, (store) =>
        store.roomChoice(roomId, choice),
      );
    });
    this.addEventListener("hm-house-child-lock", (event) => {
      const { policy } = event.detail;
      void this.act({ kind: "house_child_lock", policy }, (store) => store.houseChildLock(policy));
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
    this.addEventListener("hm-save-config", (event) => {
      const { key, base, edit, done } = event.detail;
      const inDialog = key === "schedule_action";
      if (inDialog && this.dialogBusy) return;
      if (inDialog) this.dialogBusy = true;
      const store = this.panel?.store;
      // Of the page's saves before this one, whose answer says nothing of them.
      const unknownBefore = this.unanswered;
      const outcome: Promise<EditOutcome> =
        store === undefined
          ? Promise.resolve({ kind: "refused", error: NOT_STARTED_ERROR, config: undefined, base })
          : store.saveConfig(key, base, edit);
      void outcome.then((answer) => {
        if (inDialog) this.dialogBusy = false;
        // A note from before the answer: the page went while the save was on its way.
        const wentBefore = this.dropped !== undefined;
        done(answer);
        const roomId = setupRoomId(key);
        const scheduleId = savedScheduleId(key);
        const settings = settingsPage(key)?.saved;
        if (wentBefore && this.isOpen(roomId, scheduleId)) {
          if (answer.kind === "saved") this.dropped = undefined;
          else if (answer.kind !== "unanswered") this.dropped = { unanswered: unknownBefore };
        }
        if (answer.kind !== "saved") this.clearSaved();
        else if (roomId !== undefined) this.announce({ kind: "room_setup", roomId });
        else if (scheduleId !== undefined) this.announce({ kind: "schedule", scheduleId });
        else if (settings !== undefined) this.announce(settings);
        if (inDialog && answer.kind !== "saved") this.unsaved = this.dialog;
        if (inDialog) this.closeOrphans();
      });
    });
    this.addEventListener("hm-draft-changed", (event) => {
      const { changed, dropped, unanswered } = event.detail;
      this.drafted = changed;
      this.unanswered = unanswered;
      // The page of a room or schedule that went reports its end too; the note must stay.
      if (changed || dropped || !this.routeGone(this.snapshot?.state)) {
        this.dropped = dropped ? { unanswered } : undefined;
      }
    });
    // "Saved" beside a newer change of the same thing would be wrong, and is soon in the way.
    this.addEventListener("hm-form-edited", () => {
      this.clearRead();
    });
    this.addEventListener("hm-typing-text", (event) => {
      if (event.detail.typing) this.clearRead();
    });
    this.addEventListener("hm-overlay-opened", () => {
      this.clearSaved();
    });
    this.addEventListener("hm-form-bar", (event) => {
      this.barHeight = event.detail.height;
    });
    this.addEventListener("hm-load-entities", (event) => {
      this.panel?.store.loadEntities(event.detail.filter);
    });
    this.addEventListener("hm-load-areas", () => {
      this.panel?.store.loadAreas();
    });
    this.addEventListener("hm-load-notify-services", () => {
      this.panel?.store.loadNotifyServices();
    });
    this.addEventListener("hm-resync-room", (event) => {
      const { roomId } = event.detail;
      void this.act({ kind: "resync", roomId }, (store) => store.resync(roomId));
    });
    this.addEventListener("hm-open-problems", () => {
      this.openDialog({ kind: "problems" });
    });
    this.addEventListener("hm-open-add-room", () => {
      this.openDialog({ kind: "add_room" });
    });
    this.addEventListener("hm-open-add-valve", (event) => {
      this.openDialog({ kind: "add_valve", roomId: event.detail.roomId });
    });
    this.addEventListener("hm-schedule-action", (event) => {
      this.openDialog({ kind: "schedule_action", ...event.detail });
    });
    this.addEventListener("hm-schedule-done", (event) => {
      const { action, schedule, revision, moved } = event.detail;
      this.dialog = undefined;
      this.announce({ kind: "schedule_action", action, name: schedule.name, moved });
      // Who went elsewhere meanwhile stays there.
      if (action === "new" && this.onScheduleList()) this.openCreated(schedule, revision);
    });
    this.addEventListener("hm-close-dialog", () => {
      if (!this.dialogBusy) this.dialog = undefined;
    });
    this.addEventListener("hm-add-room", (event) => {
      const { request } = event.detail;
      this.dialogCall({ kind: "add_room", request }, (store) => store.addRoom(request));
    });
    this.addEventListener("hm-add-valve", (event) => {
      const { roomId, valveId } = event.detail;
      this.dialogCall({ kind: "add_valve", roomId, valveId }, (store) =>
        store.addValve(roomId, valveId),
      );
    });
  }

  private openDialog(dialog: OpenDialog): void {
    if (this.dialogBusy) return;
    // A refusal from an earlier opening is not the new draft's.
    if (dialog.kind !== "problems") this.panel?.store.dismissError(dialog.kind);
    this.dialog = dialog;
    this.dialogDone = NOTHING_DONE;
  }

  /**
   * Makes one call of the open dialog at a time. Success closes the dialog (`closeDone`); a failure
   * keeps it open with the store's error, or until the state shows that the call was done all the same.
   */
  private dialogCall(saved: Saved, run: Action): void {
    const dialog = this.dialog;
    if (dialog === undefined || this.dialogBusy) return;
    this.dialogBusy = true;
    this.dialogDone = { ...this.dialogDone, saved: undefined };
    void this.act(saved, run).then((result) => {
      this.dialogBusy = false;
      if (result.ok && this.dialog === dialog) this.closeDone(saved);
      if (!result.ok) this.awaited = awaitedMove(dialog, saved, result.error);
      this.closeOrphans();
      this.followAwaited();
    });
  }

  /**
   * Closes the dialog whose call was done. One in which something else was picked or typed since stays
   * open with that, without an error of the call, and says what was done.
   */
  private closeDone(saved: Saved): void {
    if (saved.kind !== "add_room" && saved.kind !== "add_valve") return;
    const key = saved.kind;
    const element = this.renderRoot.querySelector(
      key === "add_room" ? "hm-add-room" : "hm-add-valve",
    );
    if (element?.movedOn !== true) {
      this.dialog = undefined;
      return;
    }
    const moved = saved.kind === "add_room" ? saved.request.valveId : saved.valveId;
    this.dialogDone = { saved, valveIds: [...this.dialogDone.valveIds, moved] };
    this.panel?.store.dismissError(key);
  }

  /** Closes the dialog as its answer would have, once the state has its valve in its room. */
  private followAwaited(): void {
    const { awaited } = this;
    if (awaited === undefined || awaited.dialog !== this.dialog) return;
    const { valveId, areaId, name, saved } = awaited;
    const room = this.snapshot?.state?.rooms.find((one) => one.valveIds.includes(valveId));
    if (room === undefined) return;
    if (areaId === undefined ? room.name !== name : room.roomId !== areaId) return;
    this.awaited = undefined;
    this.closeDone(saved);
    this.announce(saved);
  }

  /**
   * Ends what is said of a change without an answer once a newer state shows it in force: its error
   * goes, the notice says that it is saved, and its quick change closes, unless something else was
   * picked there since.
   */
  private followLate(): void {
    const store = this.panel?.store;
    if (store === undefined) return;
    for (const [key, { saved, error, before }] of [...this.late]) {
      const { snapshot } = store;
      // Dismissed since.
      if (snapshot.errors.get(key) !== error) this.late.delete(key);
      else if (snapshot.state !== before && hasArrived(saved, before, snapshot)) {
        this.late.delete(key);
        if (key === "quick_change") this.closeQuickChange(saved);
        store.dismissError(key);
        this.announce(saved);
      }
    }
  }

  private closeQuickChange(saved: Saved): void {
    if (!("roomId" in saved) || saved.roomId !== this.quickChange) return;
    if (this.renderRoot.querySelector("hm-quick-change")?.movedOn === true) return;
    this.quickChange = undefined;
  }

  /**
   * Makes one quick change call at a time: one asked for while another is in flight is dropped.
   * Success closes the room's sheet; a refusal keeps it open with the store's error.
   */
  private quickChangeCall(roomId: string, saved: Saved, run: Action): void {
    if (this.quickChangeBusy) return;
    this.quickChangeBusy = true;
    void this.act(saved, run).then((result) => {
      this.quickChangeBusy = false;
      if (result.ok && this.quickChange === roomId) this.quickChange = undefined;
      this.closeOrphans();
    });
  }

  /**
   * Closes the quick change, Add valve and a schedule's dialog once the state no longer holds their
   * room or schedule: kept, they would open by themselves when it returns. One with a call in flight
   * waits for the answer; a schedule's stays to say that it was not saved.
   */
  private closeOrphans(): void {
    const state = this.snapshot?.state;
    if (state === undefined) return;
    const { rooms, schedules } = state;
    const gone = (roomId: string): boolean => !rooms.some((room) => room.roomId === roomId);
    if (this.quickChange !== undefined && !this.quickChangeBusy && gone(this.quickChange)) {
      this.quickChange = undefined;
    }
    const { dialog } = this;
    if (dialog === undefined || this.dialogBusy) return;
    if (dialog.kind === "add_valve" && gone(dialog.roomId)) this.dialog = undefined;
    if (dialog.kind !== "schedule_action" || dialog.scheduleId === undefined) return;
    if (dialog === this.unsaved) return;
    if (!schedules.some(({ id }) => id === dialog.scheduleId)) this.dialog = undefined;
  }

  /** Opens the page of a schedule just made; the state that holds it may come later. */
  private openCreated(schedule: ScheduleView, revision: number): void {
    const panel = this.panel;
    if (panel === undefined) return;
    const others = this.created.filter((one) => one.schedule.id !== schedule.id);
    this.created = [...others, { schedule, revision }];
    this.filled = undefined;
    this.follow(panel.store.snapshot);
    panel.hash.set(routeHash({ tab: "schedule", scheduleId: schedule.id }));
    // At once, not with the browser's event: the dialog closes now and gives the focus to the page.
    this.readHash(panel);
  }

  /**
   * The snapshot with each schedule made here, until a state of its revision or a later one comes.
   * One state gives one result, so that nobody takes a repeated one for news.
   */
  private withCreated(snapshot: PanelSnapshot): PanelSnapshot {
    const { state } = snapshot;
    if (this.created.length === 0 || state === undefined) return snapshot;
    const made = this.created.filter(({ revision }) => revision > state.revision);
    if (made.length < this.created.length) {
      this.created = made;
      this.filled = undefined;
    }
    if (made.length === 0) return snapshot;
    if (this.filled?.from !== state) {
      // It may still hold a deleted one whose id a new one has.
      const others = state.schedules.filter(
        ({ id }) => !made.some(({ schedule }) => schedule.id === id),
      );
      const schedules = [...others, ...made.map(({ schedule }) => schedule)];
      this.filled = { from: state, state: { ...state, schedules } };
    }
    return { ...snapshot, state: this.filled.state };
  }

  /** Whether the Schedules tab shows its list, also under the address of one that is not there. */
  private onScheduleList(): boolean {
    const { tab } = this.route;
    return tab === "schedules" || (tab === "schedule" && this.routeGone(this.snapshot?.state));
  }

  /** Whether the open address is this room's or schedule's. */
  private isOpen(roomId: string | undefined, scheduleId: string | undefined): boolean {
    const { route } = this;
    if (route.tab === "room") return route.roomId === roomId;
    return route.tab === "schedule" && route.scheduleId === scheduleId;
  }

  /** Whether the state no longer holds the room or schedule of the open page. */
  private routeGone(state: StateView | undefined): boolean {
    const { route } = this;
    if (state === undefined) return false;
    if (route.tab === "room") return !state.rooms.some((room) => room.roomId === route.roomId);
    return route.tab === "schedule" && !state.schedules.some(({ id }) => id === route.scheduleId);
  }

  /**
   * Takes the store's snapshot. When the open page's room or schedule is no longer in the state, the
   * page goes and its draft with it, which nobody was asked about: the note then says so.
   */
  private follow(latest: PanelSnapshot): void {
    const wasStale = this.stale !== undefined;
    if (latest.status === "lost") this.stale = latest.state;
    else if (latest.state !== this.stale) this.stale = undefined;
    const snapshot = this.withCreated(latest);
    const wasGone = this.routeGone(this.snapshot?.state);
    this.snapshot = snapshot;
    for (const { id, name } of snapshot.state?.schedules ?? []) this.names.set(id, name);
    const gone = this.routeGone(snapshot.state);
    this.followSaved(snapshot);
    this.followKept(snapshot, wasStale && this.stale === undefined);
    if (gone) this.barHeight = undefined;
    if (gone && this.drafted) {
      this.drafted = false;
      this.dropped = { unanswered: this.unanswered };
    } else if (wasGone && !gone) this.dropped = undefined;
    this.closeOrphans();
    this.followAwaited();
    this.followLate();
  }

  /**
   * The saved notice follows two things that the state may show only after the answer: the vacation
   * dates as the server took them, and that it cannot save the room states.
   */
  private followSaved(snapshot: PanelSnapshot): void {
    const { saved } = this;
    if (saved === undefined) return;
    const { about, choiceOpen, unsent } = saved;
    const dated = about.kind === "vacation" && savedRange(about, snapshot) !== undefined;
    if (!dated && !lostOnRestart(about, snapshot.state)) return;
    const text = savedText(about, snapshot, choiceOpen, unsent);
    if (text !== saved.text) this.saved = { ...saved, text };
  }

  /**
   * The notice that stays says what is so now, and goes with what it warns of. `reconnected`: this is
   * the first state after a lost connection, so it shows the change if that is still there. The text
   * is replaced only when it is another one, as a screen reader reads it again then.
   */
  private followKept(snapshot: PanelSnapshot, reconnected = false): void {
    const { kept } = this;
    if (kept === undefined) return;
    const { about } = kept;
    const house = snapshot.state?.houseMode;
    // A pause hides the mode that it interrupts, and that comes back after it.
    if (house?.forced === true && house.reason === "near_home") return;
    const shown = showsWarned(about, snapshot);
    if (!savedWarns(about, snapshot) || (!shown && (kept.shown || reconnected))) {
      this.kept = undefined;
      return;
    }
    // Once it was sent, a link that is lost later changes nothing about that.
    const unsent = kept.unsent && savedUnsent(about, snapshot.state);
    const text = savedText(about, snapshot, false, unsent);
    if (text !== kept.text || shown !== kept.shown || unsent !== kept.unsent) {
      this.kept = { text, about, shown, unsent };
    }
  }

  /** Closes what lies over a page that is left; a call in flight keeps it, to show a refusal. */
  private closeOverlays(): void {
    if (!this.quickChangeBusy) this.quickChange = undefined;
    if (!this.dialogBusy) this.dialog = undefined;
  }

  /** Opens or closes the house mode panel; refusals of an earlier opening go with it. */
  private setHousePanel(open: boolean): void {
    for (const key of HOUSE_PANEL_KEYS) this.panel?.store.dismissError(key);
    if (open) this.clearSaved();
    this.houseOpen = open;
  }

  /**
   * Makes one call of the house mode panel at a time. The panel hears of an accepted one and closes
   * itself, unless it holds another draft.
   */
  private houseCall(saved: Saved, run: Action): void {
    if (this.houseBusy) return;
    this.houseBusy = true;
    const change: Action = async (store) => {
      const result = await run(store);
      // The notice of this change takes the place of an earlier warning; a refusal changes nothing.
      if (result.ok) this.kept = undefined;
      return result;
    };
    void this.act(saved, change).then((result) => {
      this.houseBusy = false;
      if (result.ok) this.houseSaved = saved;
    });
  }

  /** Makes one call for the season at a time; its element hears of an accepted one. */
  private seasonCall(saved: Saved, run: Action): void {
    if (this.seasonBusy) return;
    this.seasonBusy = true;
    void this.act(saved, run).then((result) => {
      this.seasonBusy = false;
      if (result.ok) this.seasonSaved = saved;
    });
  }

  /**
   * Runs an action that changes the house. When the server accepts it, the notice says so; a
   * refusal takes an earlier notice away, so that "Saved" does not stand beside it.
   */
  private async act(saved: Saved, run: Action): Promise<Result<void>> {
    this.awaited = undefined;
    // The error of the call before stays until this one is answered, but is no longer followed.
    const key = arrivalKey(saved);
    if (key !== undefined) this.late.delete(key);
    const before = this.panel?.store.snapshot.state;
    const result = await this.call(run);
    if (result.ok) this.announce(saved);
    else {
      this.clearSaved();
      if (key !== undefined && mayBeDone(result.error)) {
        this.late.set(key, { saved, error: result.error, before });
        // The state may have come before the call was given up.
        this.followLate();
      }
    }
    return result;
  }

  private clearSaved(): void {
    clearTimeout(this.savedTimer);
    this.saved = undefined;
  }

  /** An edit of the open form takes the notice away: of that form at once, else once it was read. */
  private clearRead(): void {
    const { saved, route } = this;
    if (saved === undefined) return;
    const { about } = saved;
    const same =
      Object.values(SETTINGS_PAGES).some(
        (page) => page.tab === route.tab && page.saved.kind === about.kind,
      ) ||
      (about.kind === "room_setup" && route.tab === "room" && about.roomId === route.roomId) ||
      (about.kind === "schedule" &&
        route.tab === "schedule" &&
        about.scheduleId === route.scheduleId);
    if (same || this.clock() - saved.since >= READ_MS) this.clearSaved();
  }

  /**
   * Shows the saved notice for its full time; it replaces the one before. One that warns of a planned
   * Vacation stays, and in the page, as it is long and must not lie over the controls.
   */
  private announce(saved: Saved): void {
    const snapshot = this.panel?.store.snapshot;
    if (snapshot === undefined || !this.isConnected) return;
    this.clearSaved();
    const choiceOpen = this.holdsChoice;
    const unsent = savedUnsent(saved, snapshot.state);
    const text = savedText(saved, snapshot, choiceOpen, unsent);
    if (savedWarns(saved, snapshot)) {
      this.kept = { text, about: saved, shown: false, unsent };
      this.followKept(snapshot);
      return;
    }
    this.saved = { text, about: saved, since: this.clock(), choiceOpen, unsent };
    this.savedTimer = setTimeout(() => {
      this.saved = undefined;
    }, SAVED_MS);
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
      this.follow(panel.store.snapshot);
    };
    const readHash = (): void => {
      this.readHash(panel);
    };
    follow();
    readHash();
    // The browser puts a page that is loaded where it was; only a link to a block goes there.
    if (this.landing?.block === undefined) this.landing = undefined;
    const page = this.ownerDocument.defaultView;
    page?.addEventListener("beforeunload", this.onUnload);
    this.unsubscribe = [
      panel.store.subscribe(follow),
      panel.hash.onChange(readHash),
      () => page?.removeEventListener("beforeunload", this.onUnload),
    ];
  }

  /**
   * Whether the page holds a season, a house mode or vacation dates that are not saved. The page is
   * asked when it is left, as nothing tells of a date typed only in part.
   */
  private get holdsChoice(): boolean {
    return (["hm-seasons", "hm-rooms"] as const).some(
      (tag) => this.renderRoot.querySelector(tag)?.holdsUnsaved === true,
    );
  }

  /** Shows the page the address names; one left with a draft or a choice asks first, once. */
  private readHash(panel: PanelHost): void {
    const address = panel.hash.get();
    const route = parseRoute(address);
    const followed = panel.hash.takeNew();
    const leaves = !samePage(route, this.route);
    const top = this.toList && route.tab === "rooms" ? this.listTop : 0;
    this.toList = false;
    const chosen = this.holdsChoice;
    if ((this.drafted || chosen) && leaves) {
      const t = translator(panel.store.snapshot.language);
      const question =
        this.drafted && this.unanswered
          ? "panel.setup.leave_unanswered"
          : chosen
            ? "panel.house.leave_question"
            : leaveQuestion(this.route.tab);
      if (!panel.confirm(t(question))) {
        // The address has changed already: put back the one of the page that stays.
        panel.hash.set(this.address);
        return;
      }
      this.drafted = false;
    }
    if (leaves) {
      this.closeOverlays();
      this.kept = undefined;
      this.dropped = undefined;
      this.barHeight = undefined;
      // An older refusal is not this visit's, and one read there is not to come up again elsewhere.
      if (route.tab === "seasons" || this.route.tab === "seasons") {
        for (const key of SEASONS_PAGE_KEYS) panel.store.dismissError(key);
      }
    }
    // Not with the address that was put back as the person stays: the page is where it was.
    const block = route.tab === "seasons" && address !== this.address ? route.block : undefined;
    // The browser tells of a page that `openCreated` has shown already.
    if (leaves || block !== undefined) this.landing = followed ? { block, top } : undefined;
    // With Back or Forward the browser has scrolled for the next page already.
    if (leaves && followed && this.route.tab === "rooms") {
      this.listTop = this.ownerDocument.defaultView?.scrollY ?? 0;
    }
    this.address = address;
    this.route = route;
    // The panel is the Rooms tab's: a call still in flight reports in the notice or the toast.
    if (this.route.tab !== "rooms") this.houseOpen = false;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.savedTimer);
    this.kept = undefined;
    for (const stop of this.unsubscribe) stop();
    this.unsubscribe = [];
    this.barHeight = undefined;
    this.makeRoom("bottom", undefined);
    this.watchNotice(undefined);
  }

  /**
   * Shows a page that a link opened from its top, at the block the link leads to, or, for the list of
   * rooms, where it was left, and gives the focus to the heading there, for a screen reader. It waits
   * for the state that the page needs.
   */
  private async land(): Promise<void> {
    const { landing } = this;
    const page = this.renderRoot.querySelector<LitElement>(".page > :last-child");
    if (landing === undefined || this.snapshot?.state === undefined || page === null) return;
    this.landing = undefined;
    const { block, top } = landing;
    const view = this.ownerDocument.defaultView;
    if (block === undefined && top === 0) view?.scrollTo(0, 0);
    await page.updateComplete;
    const heading =
      block === undefined ? pageTitle(this.renderRoot) : await blockHeading(page, block);
    heading?.focus({ preventScroll: true });
    if (block === undefined && top === 0) return;
    // Once everything above it has its place.
    requestAnimationFrame(() => {
      if (block === undefined) view?.scrollTo(0, top);
      else heading?.scrollIntoView({ block: "start" });
    });
  }

  /**
   * Keeps what the page scrolls to, such as a control reached with Tab, from under what lies over
   * that edge of the window: the notice of a lost connection, or the form bar.
   */
  private makeRoom(edge: "top" | "bottom", height: number | undefined): void {
    const { style } = this.ownerDocument.documentElement;
    const property = `scroll-padding-${edge}`;
    if (height === undefined) style.removeProperty(property);
    else style.setProperty(property, `${String(height + EDGE_GAP_PX)}px`);
  }

  /** Follows the notice of a lost connection, which takes more lines in a narrower window. */
  private watchNotice(notice: HTMLElement | undefined): void {
    if (notice === this.notice) return;
    this.noticeSize.disconnect();
    this.notice = notice;
    this.makeRoom("top", notice?.offsetHeight);
    if (notice !== undefined) this.noticeSize.observe(notice);
  }

  /** Asks the browser to warn before the page goes with a draft or a choice in it. */
  private readonly onUnload = (event: Event): void => {
    if (this.drafted || this.holdsChoice) event.preventDefault();
  };

  private releaseWrites(): void {
    const panel = this.panel;
    const language = this.snapshot?.language ?? "en";
    if (panel === undefined) return;
    if (!panel.confirm(translator(language)("header.release_question"))) return;
    void this.act({ kind: "release" }, (store) => store.releaseWrites());
  }

  /** Stops every write in the house, which only an admin can undo; so it asks first. */
  private stopWriting(): void {
    const panel = this.panel;
    const language = this.snapshot?.language ?? "en";
    if (panel === undefined) return;
    if (!panel.confirm(translator(language)("panel.header.stop_question"))) return;
    void this.act({ kind: "stop" }, (store) => store.stopWriting());
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("barHeight")) this.makeRoom("bottom", this.barHeight);
    this.watchNotice(this.renderRoot.querySelector<HTMLElement>(".connection") ?? undefined);
    void this.land();
    // The focus of a page that was left is not this notice's.
    if (changed.has("kept") && !changed.has("route")) this.showKept(changed.get("kept"));
    if (this.snapshot !== undefined) {
      this.ownerDocument.documentElement.lang = this.snapshot.language;
    }
  }

  /** Brings a new notice that stays into view; one that was closed leaves the focus at its place. */
  private showKept(before: HmApp["kept"]): void {
    if (this.kept === undefined) {
      takeLostFocus(this.renderRoot.querySelector<HTMLElement>(".kept-region"));
    } else if (this.kept.about !== before?.about) {
      this.renderRoot.querySelector(".kept")?.scrollIntoView({ block: "nearest" });
    }
  }

  /** The live region of the notice of a lost connection, always in the page as well. */
  private connectionNotice(lost: boolean, t: Translate): TemplateResult {
    return html`<div class="connection-region ${lost ? "" : "empty"}" role="status">
      ${lost ? html`<p class="note bad connection">${t("panel.connection.lost")}</p>` : nothing}
    </div>`;
  }

  /** The live region of the notice that stays, always in the page, as that of `savedNotice`. */
  private keptNotice(t: Translate): TemplateResult {
    const { kept } = this;
    return html`<div
      class="kept-region ${kept === undefined ? "empty" : ""}"
      slot="kept"
      role="status"
      tabindex="-1"
    >
      ${
        kept === undefined
          ? nothing
          : keyed(
              kept.about,
              html`<div class="kept">
                <p>${kept.text}</p>
                <button
                  type="button"
                  aria-label=${t("panel.saved.close")}
                  @click=${() => {
                    this.kept = undefined;
                  }}
                >
                  ×
                </button>
              </div>`,
            )
      }
    </div>`;
  }

  private rooms(snapshot: PanelSnapshot, state: StateView): TemplateResult {
    return html`<hm-rooms
      .state=${state}
      .me=${snapshot.me}
      .language=${snapshot.language}
      .nowMs=${snapshot.nowMs}
      .clock=${this.clock}
      .view=${snapshot.roomsView}
      .houseOpen=${this.houseOpen}
      .houseBusy=${this.houseBusy}
      .houseSaved=${this.houseSaved}
      .errors=${snapshot.errors}
    ></hm-rooms>`;
  }

  private schedules(snapshot: PanelSnapshot, state: StateView): TemplateResult {
    return html`<hm-schedules
      .state=${state}
      .me=${snapshot.me}
      .language=${snapshot.language}
    ></hm-schedules>`;
  }

  /** Why the address shows a list, and what became of a draft that went with its page. */
  private goneNote(notFound: string | undefined, t: Translate): TemplateResult | typeof nothing {
    const { dropped } = this;
    const lost = dropped && droppedText(dropped.unanswered, t);
    const text = [notFound, lost].filter((part) => part !== undefined).join(" ");
    return text === ""
      ? nothing
      : html`<p class="note not-found" role=${dropped === undefined ? nothing : "alert"}>
          ${text}
        </p>`;
  }

  /** One schedule's page; an id the state does not hold shows the list with a note, never the id. */
  private schedulePage(
    scheduleId: string,
    snapshot: PanelSnapshot,
    state: StateView,
    t: Translate,
  ): TemplateResult {
    if (this.routeGone(state)) {
      // An unreadable config names no schedule, so it cannot say that this one is not there.
      const name = this.names.get(scheduleId);
      const notFound =
        state.configState === "unreadable"
          ? undefined
          : name === undefined
            ? t("panel.schedule_not_found")
            : t("panel.schedule_gone", { name });
      return html`${this.goneNote(notFound, t)} ${this.schedules(snapshot, state)}`;
    }
    return html`<hm-schedule-page
      .scheduleId=${scheduleId}
      .state=${state}
      .me=${snapshot.me}
      .error=${snapshot.errors.get(scheduleKey(scheduleId))}
      .language=${snapshot.language}
    ></hm-schedule-page>`;
  }

  /** The routed page; a room id the state does not hold shows the Rooms tab with a note. */
  private page(snapshot: PanelSnapshot, t: Translate): TemplateResult {
    const state = snapshot.state;
    if (state === undefined) return html`<p class="note">${t("app.loading")}</p>`;
    const route = this.route;
    if (route.tab === "rooms") return this.rooms(snapshot, state);
    if (route.tab === "schedules") return this.schedules(snapshot, state);
    if (route.tab === "schedule") {
      return this.schedulePage(route.scheduleId, snapshot, state, t);
    }
    if (route.tab === "seasons") {
      return html`<hm-seasons
        .state=${state}
        .me=${snapshot.me}
        .error=${snapshot.errors.get("modes_form")}
        .errors=${snapshot.errors}
        .entities=${snapshot.entities}
        .language=${snapshot.language}
        .nowMs=${snapshot.nowMs}
        .clock=${this.clock}
        .seasonBusy=${this.seasonBusy}
        .seasonSaved=${this.seasonSaved}
        .houseBusy=${this.houseBusy}
        .houseSaved=${this.houseSaved}
        >${this.keptNotice(t)}</hm-seasons
      >`;
    }
    if (route.tab === "settings") {
      return html`<hm-house-settings
        .state=${state}
        .me=${snapshot.me}
        .error=${snapshot.errors.get("house_form")}
        .entities=${snapshot.entities}
        .notifyServices=${snapshot.notifyServices}
        .language=${snapshot.language}
      ></hm-house-settings>`;
    }
    if (this.routeGone(state)) {
      return html`${this.goneNote(t("panel.room_not_found", { id: route.roomId }), t)}
      ${this.rooms(snapshot, state)}`;
    }
    return html`<hm-room-page
      .roomId=${route.roomId}
      .state=${state}
      .me=${snapshot.me}
      .errors=${snapshot.errors}
      .entities=${snapshot.entities}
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
      .state=${state}
      .error=${snapshot.errors.get("quick_change")}
      .busy=${this.quickChangeBusy}
      .language=${snapshot.language}
      .clock=${this.clock}
    ></hm-quick-change>`;
  }

  /** Every dialog of `OpenDialog`; each is hidden while it is not the open one. */
  private dialogs(snapshot: PanelSnapshot, state: StateView): TemplateResult {
    const dialog = this.dialog;
    const roomId = dialog?.kind === "add_valve" ? dialog.roomId : undefined;
    const room = state.rooms.find((candidate) => candidate.roomId === roomId);
    const { saved, valveIds } = this.dialogDone;
    const done = saved === undefined ? undefined : savedText(saved, snapshot);
    const unassigned = state.unassigned.filter(({ valveId }) => !valveIds.includes(valveId));
    return html`<hm-problems
        .open=${dialog?.kind === "problems"}
        .state=${state}
        .language=${snapshot.language}
      ></hm-problems>
      <hm-add-room
        .open=${dialog?.kind === "add_room"}
        .areas=${snapshot.areas}
        .rooms=${state.rooms}
        .unassigned=${unassigned}
        .done=${done}
        .error=${snapshot.errors.get("add_room")}
        .busy=${this.dialogBusy}
        .language=${snapshot.language}
      ></hm-add-room>
      <hm-add-valve
        .open=${room !== undefined}
        .room=${room}
        .unassigned=${unassigned}
        .done=${done}
        .error=${snapshot.errors.get("add_valve")}
        .busy=${this.dialogBusy}
        .language=${snapshot.language}
      ></hm-add-valve>
      <hm-schedule-dialog
        .asked=${dialog?.kind === "schedule_action" ? dialog : undefined}
        .state=${state}
        .error=${snapshot.errors.get("schedule_action")}
        .busy=${this.dialogBusy}
        .offline=${this.stale !== undefined}
        .language=${snapshot.language}
      ></hm-schedule-dialog>`;
  }

  private readonly clock = (): number => this.panel?.nowMs() ?? Date.now();

  /**
   * The saved notice's live region. It is always in the page, and each notice is a new node in it,
   * so a screen reader reads every one, the same text twice included.
   */
  private savedNotice(): TemplateResult {
    const saved = this.saved;
    return html`<div class="saved-region" role="status" aria-live="polite">
      ${saved === undefined ? nothing : keyed(saved, html`<p class="saved">${saved.text}</p>`)}
    </div>`;
  }

  /** The errors that something open now shows beside its controls. */
  private get shownElsewhere(): ReadonlySet<ActionKey> | undefined {
    if (this.route.tab === "seasons") return SEASONS_PAGE_KEYS;
    return this.houseOpen ? HOUSE_PANEL_KEYS : undefined;
  }

  private toast(snapshot: PanelSnapshot, t: Translate): TemplateResult | typeof nothing {
    const last = lastError(snapshot.errors, this.shownElsewhere);
    if (last === undefined) return nothing;
    return html`<div class="toast" role="alert">
      <p>${actionErrorText(last.error, t)}</p>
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
                .nowMs=${snapshot.nowMs}
              ></hm-status-strip>`
        }
        <nav aria-label=${t("panel.tabs")}>
          <a
            class="tap"
            href=${routeHash({ tab: "rooms" })}
            aria-current=${this.route.tab === "rooms" ? "page" : nothing}
            >${t("panel.tabs.rooms")}</a
          >
          <a
            class="tap"
            href=${routeHash({ tab: "schedules" })}
            aria-current=${
              this.route.tab === "schedules" || this.route.tab === "schedule" ? "page" : nothing
            }
            >${t("panel.tabs.schedules")}</a
          >
          <a
            class="tap"
            href=${routeHash({ tab: "seasons" })}
            aria-current=${this.route.tab === "seasons" ? "page" : nothing}
            >${t("panel.tabs.seasons")}</a
          >
        </nav>
        ${this.connectionNotice(snapshot.status === "lost" || this.stale !== undefined, t)}
        ${
          snapshot.startError === undefined
            ? nothing
            : html`<p class="note bad" role="alert">${errorText(snapshot.startError, t)}</p>`
        }
        ${
          state === undefined
            ? nothing
            : html`<hm-house-notice
                .state=${state}
                .me=${snapshot.me}
                .language=${snapshot.language}
              ></hm-house-notice>`
        }
        ${this.route.tab === "seasons" ? nothing : this.keptNotice(t)} ${this.page(snapshot, t)}
      </div>
      ${state === undefined ? nothing : this.quickChangeSheet(snapshot, state)}
      ${state === undefined ? nothing : this.dialogs(snapshot, state)}
      <div
        class="messages ${this.barHeight === undefined ? "" : "above-bar"}"
        style="--bar-height: ${String(this.barHeight ?? 0)}px"
      >
        ${this.savedNotice()} ${this.toast(snapshot, t)}
      </div>`;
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

import type {
  ApiError,
  ApplyRequest,
  ChildLockPolicy,
  ConfigView,
  HouseChoice,
  MeView,
  OffRequest,
  OverrideRequest,
  PlanView,
  RoomChoiceRequest,
  StateView,
} from "@heatmaster/core";
import type { Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import type { ConnectionStatus } from "../events.ts";
import { LANGUAGE_KEY, pickLanguage } from "../i18n.ts";
import type { Language } from "../i18n.ts";

export type StoreDeps = Pick<AppDeps, "client" | "connect" | "storage" | "browserLanguages"> &
  Readonly<{ nowMs(): number }>;

/** One of a room's choices (its Home Assistant selects and switches). */
export type RoomChoiceKind = RoomChoiceRequest["kind"];

/** The key of one room's choice of one kind (see `roomChoiceKey`). */
export type RoomChoiceKey = `room_choice:${string}:${RoomChoiceKind}`;

/**
 * Names an action that changes the house, so its last error can be shown beside it and cleared by
 * its next success. Each choice of each room has its own key.
 */
export type ActionKey =
  | "stop_writing"
  | "release_writes"
  | "config_apply"
  | "house_mode"
  | "vacation"
  | "quick_change"
  | "house_child_lock"
  | RoomChoiceKey;

export function roomChoiceKey(roomId: string, kind: RoomChoiceKind): RoomChoiceKey {
  return `room_choice:${roomId}:${kind}`;
}

/** How the Rooms tab shows the rooms; the choice is kept in browser storage. */
export type RoomsView = "cards" | "tiles";

export const ROOMS_VIEW_KEY = "heatmaster.roomsView";

/** The keys whose dialog shows their error itself; the toast leaves them out. */
export const DIALOG_KEYS: ReadonlySet<ActionKey> = new Set<ActionKey>([
  "config_apply",
  "quick_change",
]);

/**
 * Whether the key's error is shown where the action was made (its dialog, or beside its control on
 * the room page), so the toast leaves it out.
 */
export function shownInPlace(key: ActionKey): boolean {
  return DIALOG_KEYS.has(key) || key === "house_child_lock" || key.startsWith("room_choice:");
}

/**
 * What the panel shows. `me` is family until `GET /api/me` answers, and stays family when it
 * fails (fail closed). `startError` is the failure of the first state read, until a state comes.
 * `errors` holds each action's last error, the latest last. `nowMs` is the time of the last change.
 * `roomsView` is the stored choice, cards when none is stored or storage cannot be read.
 */
export type PanelSnapshot = Readonly<{
  state: StateView | undefined;
  me: MeView;
  status: ConnectionStatus;
  language: Language;
  roomsView: RoomsView;
  nowMs: number;
  startError: ApiError | undefined;
  errors: ReadonlyMap<ActionKey, ApiError>;
}>;

/**
 * The panel's one link to the API. Every action that changes the house keeps its last error under
 * its key, until it next succeeds. Reading the config and previewing a change change nothing: they
 * only return their `Result`, which the editor shows itself. Applying returns its plan as well.
 */
export type PanelStore = Readonly<{
  readonly snapshot: PanelSnapshot;
  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Follows the event stream and reads the state and the viewer. */
  start(): void;
  stop(): void;
  /** Keeps the choice in browser storage (a storage that throws is ignored). */
  setLanguage(language: Language): void;
  /** Keeps the choice in browser storage (a storage that throws is ignored). */
  setRoomsView(view: RoomsView): void;
  stopWriting(): Promise<Result<void>>;
  releaseWrites(): Promise<Result<void>>;
  dismissError(key: ActionKey): void;
  /** Forces a house mode, or `auto` (`house_mode`). */
  houseMode(mode: HouseChoice): Promise<Result<void>>;
  /** Plans a vacation between two ISO instants (`vacation`). */
  setVacation(from: string, until: string): Promise<Result<void>>;
  /** Clears the planned vacation (`vacation`). */
  clearVacation(): Promise<Result<void>>;
  /** Sets a room's target or preset, with its end (`quick_change`). */
  override(roomId: string, request: OverrideRequest): Promise<Result<void>>;
  /** Turns a room off, with its end (`quick_change`). */
  off(roomId: string, request: OffRequest): Promise<Result<void>>;
  /** Puts a room back on its schedule (`quick_change`). */
  resume(roomId: string): Promise<Result<void>>;
  /** Makes one of a room's choices (`roomChoiceKey(roomId, choice.kind)`). */
  roomChoice(roomId: string, choice: RoomChoiceRequest): Promise<Result<void>>;
  /** Sets the house's child-lock policy (`house_child_lock`). */
  houseChildLock(policy: ChildLockPolicy): Promise<Result<void>>;
  loadConfig(): Promise<Result<ConfigView>>;
  previewConfig(request: ApplyRequest): Promise<Result<PlanView>>;
  applyConfig(request: ApplyRequest): Promise<Result<PlanView>>;
}>;

const FAMILY: MeView = { role: "family" };

function stored(storage: StoreDeps["storage"], key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function keep(storage: StoreDeps["storage"], key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // A storage that cannot be written is ignored; the page still switches.
  }
}

/** The error the toast shows: the one set last, of the keys not shown in place. */
export function lastError(
  errors: ReadonlyMap<ActionKey, ApiError>,
): Readonly<{ key: ActionKey; error: ApiError }> | undefined {
  const last = [...errors].filter(([key]) => !shownInPlace(key)).at(-1);
  return last === undefined ? undefined : { key: last[0], error: last[1] };
}

export function createStore(deps: StoreDeps): PanelStore {
  const { client } = deps;
  const listeners = new Set<() => void>();
  let snapshot: PanelSnapshot = {
    state: undefined,
    me: FAMILY,
    status: "connecting",
    language: pickLanguage(stored(deps.storage, LANGUAGE_KEY), deps.browserLanguages),
    roomsView: stored(deps.storage, ROOMS_VIEW_KEY) === "tiles" ? "tiles" : "cards",
    nowMs: deps.nowMs(),
    startError: undefined,
    errors: new Map(),
  };
  let events: Readonly<{ close(): void }> | undefined;
  let stopped = false;
  /** A function, so that the compiler does not take `stopped` as unchanged across an await. */
  const halted = (): boolean => stopped;
  let eventSeen = false;

  function change(fields: Partial<PanelSnapshot>): void {
    snapshot = { ...snapshot, ...fields, nowMs: deps.nowMs() };
    for (const listener of [...listeners]) listener();
  }

  function withError(
    key: ActionKey,
    error: ApiError | undefined,
  ): ReadonlyMap<ActionKey, ApiError> {
    const errors = new Map(snapshot.errors);
    // Deleting first moves a repeated error to the end: the latest is last.
    errors.delete(key);
    if (error !== undefined) errors.set(key, error);
    return errors;
  }

  async function act<T>(key: ActionKey, call: () => Promise<Result<T>>): Promise<Result<T>> {
    const result = await call();
    if (!halted()) change({ errors: withError(key, result.ok ? undefined : result.error) });
    return result;
  }

  return {
    get snapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      events = deps.connect({
        onState(state) {
          if (halted()) return;
          eventSeen = true;
          change({ state, startError: undefined });
        },
        onStatus(status) {
          if (!halted()) change({ status });
        },
      });
      void client.state().then((result) => {
        if (halted()) return;
        // A state from the event stream is newer than this answer, and proves the server is up.
        if (eventSeen) return;
        if (result.ok) change({ state: result.value });
        else change({ startError: result.error });
      });
      void client.me().then((result) => {
        if (!halted() && result.ok) change({ me: result.value });
      });
    },
    stop() {
      stopped = true;
      events?.close();
      listeners.clear();
    },
    setLanguage(language) {
      keep(deps.storage, LANGUAGE_KEY, language);
      change({ language });
    },
    setRoomsView(view) {
      keep(deps.storage, ROOMS_VIEW_KEY, view);
      change({ roomsView: view });
    },
    stopWriting: () => act("stop_writing", () => client.stopWriting()),
    releaseWrites: () => act("release_writes", () => client.hold(false)),
    dismissError(key) {
      if (snapshot.errors.has(key)) change({ errors: withError(key, undefined) });
    },
    houseMode: (mode) => act("house_mode", () => client.houseMode(mode)),
    setVacation: (from, until) => act("vacation", () => client.setVacation(from, until)),
    clearVacation: () => act("vacation", () => client.clearVacation()),
    override: (roomId, request) => act("quick_change", () => client.override(roomId, request)),
    off: (roomId, request) => act("quick_change", () => client.off(roomId, request)),
    resume: (roomId) => act("quick_change", () => client.resume(roomId)),
    roomChoice: (roomId, choice) =>
      act(roomChoiceKey(roomId, choice.kind), () => client.roomChoice(roomId, choice)),
    houseChildLock: (policy) => act("house_child_lock", () => client.houseChildLock(policy)),
    loadConfig: () => client.config(),
    previewConfig: (request) => client.preview(request),
    applyConfig: (request) => act("config_apply", () => client.apply(request)),
  };
}

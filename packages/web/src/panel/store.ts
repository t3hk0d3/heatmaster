import type {
  ApiError,
  ApplyRequest,
  ConfigView,
  MeView,
  PlanView,
  StateView,
} from "@heatmaster/core";
import type { Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import type { ConnectionStatus } from "../events.ts";
import { LANGUAGE_KEY, pickLanguage } from "../i18n.ts";
import type { Language } from "../i18n.ts";

export type StoreDeps = Pick<AppDeps, "client" | "connect" | "storage" | "browserLanguages"> &
  Readonly<{ nowMs(): number }>;

/**
 * Names an action that changes the house, so its last error can be shown beside it and cleared by
 * its next success.
 */
export type ActionKey = "stop_writing" | "release_writes" | "config_apply";

/** The keys whose dialog shows their error itself; the toast leaves them out. */
export const DIALOG_KEYS: ReadonlySet<ActionKey> = new Set<ActionKey>(["config_apply"]);

/**
 * What the panel shows. `me` is family until `GET /api/me` answers, and stays family when it
 * fails (fail closed). `startError` is the failure of the first state read, until a state comes.
 * `errors` holds each action's last error, the latest last. `nowMs` is the time of the last change.
 */
export type PanelSnapshot = Readonly<{
  state: StateView | undefined;
  me: MeView;
  status: ConnectionStatus;
  language: Language;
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
  stopWriting(): Promise<Result<void>>;
  releaseWrites(): Promise<Result<void>>;
  dismissError(key: ActionKey): void;
  loadConfig(): Promise<Result<ConfigView>>;
  previewConfig(request: ApplyRequest): Promise<Result<PlanView>>;
  applyConfig(request: ApplyRequest): Promise<Result<PlanView>>;
}>;

const FAMILY: MeView = { role: "family" };

function storedLanguage(storage: StoreDeps["storage"]): string | null {
  try {
    return storage.getItem(LANGUAGE_KEY);
  } catch {
    return null;
  }
}

/** The error the toast shows: the one set last, of the keys no dialog shows. */
export function lastError(
  errors: ReadonlyMap<ActionKey, ApiError>,
): Readonly<{ key: ActionKey; error: ApiError }> | undefined {
  const last = [...errors].filter(([key]) => !DIALOG_KEYS.has(key)).at(-1);
  return last === undefined ? undefined : { key: last[0], error: last[1] };
}

export function createStore(deps: StoreDeps): PanelStore {
  const { client } = deps;
  const listeners = new Set<() => void>();
  let snapshot: PanelSnapshot = {
    state: undefined,
    me: FAMILY,
    status: "connecting",
    language: pickLanguage(storedLanguage(deps.storage), deps.browserLanguages),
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
      try {
        deps.storage.setItem(LANGUAGE_KEY, language);
      } catch {
        // A storage that cannot be written is ignored; the page still switches.
      }
      change({ language });
    },
    stopWriting: () => act("stop_writing", () => client.stopWriting()),
    releaseWrites: () => act("release_writes", () => client.hold(false)),
    dismissError(key) {
      if (snapshot.errors.has(key)) change({ errors: withError(key, undefined) });
    },
    loadConfig: () => client.config(),
    previewConfig: (request) => client.preview(request),
    applyConfig: (request) => act("config_apply", () => client.apply(request)),
  };
}

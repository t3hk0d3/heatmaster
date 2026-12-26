import type {
  AddRoomRequest,
  ApiError,
  ApplyRequest,
  AreaView,
  ChildLockPolicy,
  ConfigView,
  EntityView,
  HouseModeRequest,
  MeView,
  OffRequest,
  OverrideRequest,
  PlanView,
  RoomChoiceRequest,
  SeasonChoice,
  StateView,
} from "@heatmaster/core";
import { isRoleUnchecked } from "../api.ts";
import type { EntityFilter, Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import type { ConnectionStatus } from "../events.ts";
import { LANGUAGE_KEY, pickLanguage } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import type { EventKey } from "../vacation.ts";
import { saveEdit } from "./config-form.ts";
import type { ConfigBase, EditOutcome, SavedEdit } from "./config-form.ts";

export type StoreDeps = Pick<AppDeps, "client" | "connect" | "storage" | "browserLanguages"> &
  Readonly<{ nowMs(): number }>;

/** One of a room's choices (its Home Assistant selects and switches). */
export type RoomChoiceKind = RoomChoiceRequest["kind"];

/** The key of one room's choice of one kind (see `roomChoiceKey`). */
export type RoomChoiceKey = `room_choice:${string}:${RoomChoiceKind}`;

/** The key of one room's setup form (see `roomSetupKey`). */
export type RoomSetupKey = `room_setup:${string}`;

/** The key of one schedule's form (see `scheduleKey`). */
export type ScheduleKey = `schedule:${string}`;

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
  | "vacation_event"
  | "quick_change"
  | "house_child_lock"
  | "add_room"
  | "add_valve"
  | "resync"
  | "schedule_action"
  | "season"
  /** The form of the Seasons and modes tab. */
  | "modes_form"
  /** The form of the House settings page. */
  | "house_form"
  | RoomChoiceKey
  | RoomSetupKey
  | ScheduleKey;

export function roomChoiceKey(roomId: string, kind: RoomChoiceKind): RoomChoiceKey {
  return `room_choice:${roomId}:${kind}`;
}

export function roomSetupKey(roomId: string): RoomSetupKey {
  return `room_setup:${roomId}`;
}

/** The room of a room setup's key; undefined for any other key. */
export function setupRoomId(key: ActionKey): string | undefined {
  return key.startsWith("room_setup:") ? key.slice("room_setup:".length) : undefined;
}

export function scheduleKey(scheduleId: string): ScheduleKey {
  return `schedule:${scheduleId}`;
}

/** The schedule of a schedule form's key; undefined for any other key. */
export function savedScheduleId(key: ActionKey): string | undefined {
  return key.startsWith("schedule:") ? key.slice("schedule:".length) : undefined;
}

/** A list read from the server: being read, read, or failed with the server's error. */
export type Loaded<T> =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "loaded"; value: T }>
  | Readonly<{ kind: "failed"; error: ApiError }>;

/** The key of an entity list in the snapshot: its domain and device classes. */
export function entityListKey(filter: EntityFilter): string {
  return `${filter.domain ?? ""}|${(filter.deviceClass ?? []).join(",")}`;
}

/** How the Rooms tab shows the rooms; the choice is kept in browser storage. */
export type RoomsView = "cards" | "tiles";

export const ROOMS_VIEW_KEY = "heatmaster.roomsView";

/** The keys whose dialog shows their error itself; the toast leaves them out. */
export const DIALOG_KEYS: ReadonlySet<ActionKey> = new Set<ActionKey>([
  "config_apply",
  "quick_change",
  "add_room",
  "add_valve",
  "schedule_action",
]);

/**
 * Whether the key's error is shown where the action was made (its dialog, or beside its control or
 * form on its page), so the toast leaves it out.
 */
export function shownInPlace(key: ActionKey): boolean {
  return (
    DIALOG_KEYS.has(key) ||
    key === "house_child_lock" ||
    key === "modes_form" ||
    key === "house_form" ||
    key.startsWith("room_choice:") ||
    key.startsWith("room_setup:") ||
    key.startsWith("schedule:")
  );
}

/**
 * What the panel shows. `me` is family until `GET /api/me` answers, and stays family when it
 * fails (fail closed). A known admin stays one while the role cannot be checked: the server refuses
 * what an admin may do all the same, and the page keeps its drafts. `startError` is the failure of
 * the first state read, until a state comes.
 * `errors` holds each action's last error, the latest last. `nowMs` is the time of the last change.
 * `roomsView` is the stored choice, cards when none is stored or storage cannot be read.
 * `entities` holds the entity lists the pickers asked for, by `entityListKey`; `areas` Home
 * Assistant's areas once Add room asked for them, `notifyServices` its `notify` services once House
 * settings did.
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
  entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  areas: Loaded<readonly AreaView[]> | undefined;
  notifyServices: Loaded<readonly string[]> | undefined;
}>;

/**
 * The panel's one link to the API. Every action that changes the house keeps its last error under
 * its key, until it next succeeds, or until the role is checked when only that was missing. Reading
 * the config and previewing a change change nothing: they only return their `Result`, which the
 * editor shows itself. Applying returns its plan as well.
 */
export type PanelStore = Readonly<{
  readonly snapshot: PanelSnapshot;
  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /**
   * Follows the event stream and reads the state and the viewer. The viewer is asked for again when
   * the connection or Home Assistant's link comes back, and with later states until it is checked.
   */
  start(): void;
  stop(): void;
  /** Keeps the choice in browser storage (a storage that throws is ignored). */
  setLanguage(language: Language): void;
  /** Keeps the choice in browser storage (a storage that throws is ignored). */
  setRoomsView(view: RoomsView): void;
  stopWriting(): Promise<Result<void>>;
  releaseWrites(): Promise<Result<void>>;
  dismissError(key: ActionKey): void;
  /** Forces a season, or `auto` (`season`). */
  season(season: SeasonChoice): Promise<Result<void>>;
  /** Forces a house mode for as long as `until` says, or `auto` (`house_mode`). */
  houseMode(request: HouseModeRequest): Promise<Result<void>>;
  /** Plans a vacation between two ISO instants (`vacation`). */
  setVacation(from: string, until: string): Promise<Result<void>>;
  /** Clears the planned vacation (`vacation`). */
  clearVacation(): Promise<Result<void>>;
  /** Ignores the calendar's event that the person sees (`vacation_event`). */
  ignoreEvent(event: EventKey): Promise<Result<void>>;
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
  /**
   * Saves a form's edit on its base (`saveEdit`). A refusal is kept under `key`; that no answer
   * came is not, as the form that asked finds out what became of its save.
   */
  saveConfig(key: ActionKey, base: ConfigBase, edit: SavedEdit): Promise<EditOutcome>;
  /** Reads the entities that fit `filter` into `entities`. */
  loadEntities(filter: EntityFilter): void;
  /** Reads Home Assistant's areas into `areas`. */
  loadAreas(): void;
  /** Reads Home Assistant's `notify` services into `notifyServices`. */
  loadNotifyServices(): void;
  /** Puts an unassigned valve in an area, or in a new one (`add_room`). */
  addRoom(request: AddRoomRequest): Promise<Result<void>>;
  /** Puts an unassigned valve in a room's area (`add_valve`). */
  addValve(roomId: string, valveId: string): Promise<Result<void>>;
  /** Resyncs a room's valves (`resync`). */
  resync(roomId: string): Promise<Result<void>>;
}>;

const FAMILY: MeView = { role: "family" };

/** The server gives the same answer for this long after it could not check the role. */
const ROLE_RETRY_MS = 30 * 1000;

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

/** The keys the house mode panel shows beside its fields while it is open. */
export const HOUSE_PANEL_KEYS: ReadonlySet<ActionKey> = new Set<ActionKey>([
  "house_mode",
  "vacation",
  "vacation_event",
]);

/** The keys the Seasons and modes tab shows beside their controls: the house mode's and the season. */
export const SEASONS_PAGE_KEYS: ReadonlySet<ActionKey> = new Set<ActionKey>([
  ...HOUSE_PANEL_KEYS,
  "season",
]);

/**
 * The error the toast shows: the one set last, of the keys not shown in place. `elsewhere` holds
 * more keys that something open now shows itself.
 */
export function lastError(
  errors: ReadonlyMap<ActionKey, ApiError>,
  elsewhere: ReadonlySet<ActionKey> = new Set(),
): Readonly<{ key: ActionKey; error: ApiError }> | undefined {
  const last = [...errors].filter(([key]) => !shownInPlace(key) && !elsewhere.has(key)).at(-1);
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
    entities: new Map(),
    areas: undefined,
    notifyServices: undefined,
  };
  let events: Readonly<{ close(): void }> | undefined;
  let stopped = false;
  /** A function, so that the compiler does not take `stopped` as unchanged across an await. */
  const halted = (): boolean => stopped;
  let eventSeen = false;
  let askingRole = false;
  /** Something came back while a question was open, which may have been asked before that. */
  let askRoleAgain = false;
  /** From when and after how long a new state asks again; undefined: the role was checked. */
  let roleRetry: Readonly<{ sinceMs: number; afterMs: number }> | undefined;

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

  /** The errors without the refusals that only a role not checked was the reason for. */
  function withoutUnchecked(): ReadonlyMap<ActionKey, ApiError> {
    return new Map([...snapshot.errors].filter(([, error]) => !isRoleUnchecked(error)));
  }

  /** Keeps an action's error; one for want of the role has it asked for again. */
  function keepError(key: ActionKey, error: ApiError | undefined): void {
    if (error !== undefined && isRoleUnchecked(error)) {
      roleRetry ??= { sinceMs: deps.nowMs(), afterMs: ROLE_RETRY_MS };
    }
    change({ errors: withError(key, error) });
  }

  /** Asks who is looking, one question at a time. */
  function askRole(): void {
    if (askingRole) {
      askRoleAgain = true;
      return;
    }
    askingRole = true;
    askRoleAgain = false;
    void client.me().then((result) => {
      askingRole = false;
      if (halted()) return;
      const unchecked = result.ok && result.value.roleUnchecked === true;
      roleRetry =
        result.ok && !unchecked
          ? undefined
          : { sinceMs: deps.nowMs(), afterMs: unchecked ? ROLE_RETRY_MS : 0 };
      // `family` that was not checked is no answer to a known admin.
      if (result.ok && !(unchecked && snapshot.me.role === "admin")) {
        change({ me: result.value, errors: unchecked ? snapshot.errors : withoutUnchecked() });
      }
      if (askRoleAgain && roleRetry !== undefined) askRole();
    });
  }

  /** Asks again with a state that shows Home Assistant's link back, or once the last try is old. */
  function followRole(before: StateView | undefined, state: StateView): void {
    const linkBack = before?.links.ha === false && state.links.ha === true;
    // Also with a clock that was put back meanwhile.
    const due =
      roleRetry !== undefined &&
      Math.abs(deps.nowMs() - roleRetry.sinceMs) >= roleRetry.afterMs &&
      !askingRole;
    if (linkBack || due) askRole();
  }

  /** Counts the reads of each list; an answer to a read that a newer one replaced is dropped. */
  const reads = new Map<string, number>();

  function read<T>(
    list: string,
    call: () => Promise<Result<T>>,
    put: (loaded: Loaded<T>) => void,
  ): void {
    const count = (reads.get(list) ?? 0) + 1;
    reads.set(list, count);
    put({ kind: "loading" });
    void call().then((result) => {
      if (halted() || reads.get(list) !== count) return;
      put(
        result.ok
          ? { kind: "loaded", value: result.value }
          : { kind: "failed", error: result.error },
      );
    });
  }

  async function act<T>(key: ActionKey, call: () => Promise<Result<T>>): Promise<Result<T>> {
    const result = await call();
    if (!halted()) keepError(key, result.ok ? undefined : result.error);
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
          const before = snapshot.state;
          change({ state, startError: undefined });
          followRole(before, state);
        },
        onStatus(status) {
          if (halted()) return;
          const cameBack = snapshot.status === "lost" && status === "live";
          change({ status });
          if (cameBack) askRole();
        },
      });
      void client.state().then((result) => {
        if (halted()) return;
        // A state from the event stream is newer than this answer, and proves the server is up.
        if (eventSeen) return;
        if (result.ok) change({ state: result.value });
        else change({ startError: result.error });
      });
      askRole();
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
    season: (season) => act("season", () => client.season(season)),
    houseMode: (request) => act("house_mode", () => client.houseMode(request)),
    setVacation: (from, until) => act("vacation", () => client.setVacation(from, until)),
    clearVacation: () => act("vacation", () => client.clearVacation()),
    ignoreEvent: (event) => act("vacation_event", () => client.ignoreEvent(event)),
    override: (roomId, request) => act("quick_change", () => client.override(roomId, request)),
    off: (roomId, request) => act("quick_change", () => client.off(roomId, request)),
    resume: (roomId) => act("quick_change", () => client.resume(roomId)),
    roomChoice: (roomId, choice) =>
      act(roomChoiceKey(roomId, choice.kind), () => client.roomChoice(roomId, choice)),
    houseChildLock: (policy) => act("house_child_lock", () => client.houseChildLock(policy)),
    loadConfig: () => client.config(),
    previewConfig: (request) => client.preview(request),
    applyConfig: (request) => act("config_apply", () => client.apply(request)),
    async saveConfig(key, base, edit) {
      const outcome = await saveEdit(client, base, edit);
      if (!halted()) keepError(key, outcome.kind === "refused" ? outcome.error : undefined);
      return outcome;
    },
    loadEntities(filter) {
      const key = entityListKey(filter);
      read(
        `entities:${key}`,
        async () => {
          const result = await client.entities(filter);
          return result.ok ? { ok: true, value: result.value.entities } : result;
        },
        (loaded) => {
          change({ entities: new Map(snapshot.entities).set(key, loaded) });
        },
      );
    },
    loadAreas() {
      read(
        "areas",
        async () => {
          const result = await client.areas();
          return result.ok ? { ok: true, value: result.value.areas } : result;
        },
        (loaded) => {
          change({ areas: loaded });
        },
      );
    },
    loadNotifyServices() {
      read(
        "notify_services",
        async () => {
          const result = await client.notifyServices();
          return result.ok ? { ok: true, value: result.value.services } : result;
        },
        (loaded) => {
          change({ notifyServices: loaded });
        },
      );
    },
    addRoom: (request) => act("add_room", () => client.addRoom(request)),
    addValve: (roomId, valveId) => act("add_valve", () => client.addValve(roomId, valveId)),
    resync: (roomId) => act("resync", () => client.resync(roomId)),
  };
}

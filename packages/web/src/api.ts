import type {
  AddRoomRequest,
  ApiError,
  ApplyRequest,
  AreasView,
  ChildLockPolicy,
  ConfigView,
  EntitiesView,
  HouseModeRequest,
  MeView,
  NotifyServicesView,
  OffRequest,
  OverrideRequest,
  PlanView,
  RoomChoiceRequest,
  SeasonChoice,
  StateView,
} from "@heatmaster/core";
import type { Timers } from "./events.ts";
import type { EventKey } from "./vacation.ts";

export type Result<T> =
  Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; status: number; error: ApiError }>;

/** How long a call may take, its answer's body included. */
export const REQUEST_TIMEOUT_MS = 30 * 1000;

/** The path up to and including its last `/`, then `api/`. */
export function apiBase(pathname: string): string {
  return `${pathname.slice(0, pathname.lastIndexOf("/") + 1)}api/`;
}

/** The same base on `ws:` or `wss:`, then `events`. */
export function eventsUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  const scheme = url.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${url.host}${apiBase(url.pathname)}events`;
}

/** What `entities` keeps: a field left out keeps everything; the device classes are any-of. */
export type EntityFilter = Readonly<{ domain?: string; deviceClass?: readonly string[] }>;

/** The answer to `notifyServices`. */
export type NotifyServices = NotifyServicesView;

export type ApiClient = Readonly<{
  /** Who is looking. */
  me(): Promise<Result<MeView>>;
  state(): Promise<Result<StateView>>;
  config(): Promise<Result<ConfigView>>;
  preview(request: ApplyRequest): Promise<Result<PlanView>>;
  apply(request: ApplyRequest): Promise<Result<PlanView>>;
  hold(on: boolean): Promise<Result<void>>;
  refresh(valveId: string): Promise<Result<void>>;
  restore(valveId: string): Promise<Result<void>>;
  forget(valveId: string): Promise<Result<void>>;
  importOriginals(acceptEmpty: boolean): Promise<Result<void>>;
  /** Joins a valve whose originals cannot be read, taking them as unknown. */
  acceptOriginals(valveId: string): Promise<Result<void>>;
  /** Ends a room's override or off and puts it back on its schedule. */
  resume(roomId: string): Promise<Result<void>>;
  /** Plans a vacation: ISO instants with an offset or `Z`. */
  setVacation(from: string, until: string): Promise<Result<void>>;
  /** Clears the planned vacation. */
  clearVacation(): Promise<Result<void>>;
  /** Ignores the calendar's event that plans a Vacation; refused when it is no longer that one. */
  ignoreEvent(event: EventKey): Promise<Result<void>>;
  /** Drops the saved room states a failed read left unusable. */
  resetThermostats(): Promise<Result<void>>;
  /** Arms or disarms a heat network; arming makes Heatmaster switch its outputs. */
  heatNetworkArmed(networkId: string, armed: boolean): Promise<Result<void>>;
  /** Sets a room's target or preset, with its end. */
  override(roomId: string, request: OverrideRequest): Promise<Result<void>>;
  /** Turns a room off, with its end. */
  off(roomId: string, request: OffRequest): Promise<Result<void>>;
  /** The climate entity's `heat` mode for a room. */
  heat(roomId: string): Promise<Result<void>>;
  /** One of the room's selects and switches. */
  roomChoice(roomId: string, choice: RoomChoiceRequest): Promise<Result<void>>;
  /** Forces a season, or `auto`. */
  season(season: SeasonChoice): Promise<Result<void>>;
  /** Forces a house mode, or `auto`. */
  houseMode(request: HouseModeRequest): Promise<Result<void>>;
  houseChildLock(policy: ChildLockPolicy): Promise<Result<void>>;
  /** Holds every write, as the `stop_writing` button does. */
  stopWriting(): Promise<Result<void>>;
  /** Home Assistant's entities for a picker (admin). */
  entities(filter: EntityFilter): Promise<Result<EntitiesView>>;
  /** Home Assistant's areas (admin). */
  areas(): Promise<Result<AreasView>>;
  /** Home Assistant's services that can take a push, such as `notify.phone` (admin). */
  notifyServices(): Promise<Result<NotifyServices>>;
  /** Puts an unassigned valve in an area, or in a new one by name (admin). */
  addRoom(request: AddRoomRequest): Promise<Result<void>>;
  /** Puts an unassigned valve in a room's area (admin). */
  addValve(roomId: string, valveId: string): Promise<Result<void>>;
  /** Resyncs one room's valves, or every valve with undefined (admin). */
  resync(roomId: string | undefined): Promise<Result<void>>;
}>;

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isApiError(value: unknown): value is ApiError {
  return (
    isObject(value) &&
    typeof value.code === "string" &&
    typeof value.message === "string" &&
    isObject(value.data)
  );
}

/** An answer that is not an ApiError (Caddy's or ingress's own page) is `http_<status>`. */
function failure(status: number, error: ApiError): Result<never> {
  return { ok: false, status, error };
}

function foreignFailure(status: number): Result<never> {
  return failure(status, { code: `http_${String(status)}`, message: "", data: {} });
}

/** No answer, or one that is not Heatmaster's (a proxy's page), says nothing of what was sent. */
export const isUnanswered = ({ code }: ApiError): boolean =>
  code === "network" || code.startsWith("http_");

/** Refused only because Home Assistant could not be asked whether the person is an admin. */
export const isRoleUnchecked = ({ code, data }: ApiError): boolean =>
  code === "admin_only" && data.code === "role_unchecked";

/** What a proxy answers when it did not let the call through to Heatmaster. */
const NOT_LET_THROUGH: readonly string[] = ["http_401", "http_403", "http_404", "http_413"];

/** The change may be made all the same: no answer came, or Home Assistant gave none in time. */
export const mayBeDone = (error: ApiError): boolean =>
  isUnanswered(error)
    ? !NOT_LET_THROUGH.includes(error.code)
    : error.code === "ha_write_failed" && error.data.code === "timeout";

/**
 * The API under `base`. A call without its whole answer after `REQUEST_TIMEOUT_MS` is given up and
 * ends as `network`; the server may still do what it asked for.
 */
export function createClient(base: string, fetchFn: typeof fetch, timers: Timers): ApiClient {
  async function call<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: object,
  ): Promise<Result<T>> {
    let response: Response;
    let text: string;
    const limit = new AbortController();
    const timer = timers.setTimer(() => {
      limit.abort();
    }, REQUEST_TIMEOUT_MS);
    try {
      response = await fetchFn(`${base}${path}`, {
        method,
        signal: limit.signal,
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch {
      return failure(0, { code: "network", message: "", data: {} });
    } finally {
      timers.clearTimer(timer);
    }
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (response.ok) {
      if (response.status === 204) return { ok: true, value: undefined as T };
      if (parsed === undefined) return foreignFailure(response.status);
      return { ok: true, value: parsed as T };
    }
    return isApiError(parsed) ? failure(response.status, parsed) : foreignFailure(response.status);
  }

  const valvePath = (valveId: string, action: string): string =>
    `valves/${encodeURIComponent(valveId)}/${action}`;
  const roomPath = (roomId: string, action: string): string =>
    `rooms/${encodeURIComponent(roomId)}/${action}`;

  function entitiesPath(filter: EntityFilter): string {
    const query = new URLSearchParams();
    if (filter.domain !== undefined) query.set("domain", filter.domain);
    if (filter.deviceClass !== undefined) query.set("device_class", filter.deviceClass.join(","));
    const text = query.toString();
    return text === "" ? "ha/entities" : `ha/entities?${text}`;
  }

  return {
    state: () => call<StateView>("GET", "state"),
    config: () => call<ConfigView>("GET", "config"),
    preview: (request) => call<PlanView>("POST", "config/preview", request),
    apply: (request) => call<PlanView>("POST", "config", request),
    hold: (on) => call<undefined>("POST", "hold", { on }),
    refresh: (valveId) => call<undefined>("POST", valvePath(valveId, "refresh"), {}),
    restore: (valveId) => call<undefined>("POST", valvePath(valveId, "restore"), {}),
    forget: (valveId) => call<undefined>("POST", valvePath(valveId, "forget"), {}),
    importOriginals: (acceptEmpty) => call<undefined>("POST", "originals/import", { acceptEmpty }),
    acceptOriginals: (valveId) =>
      call<undefined>("POST", valvePath(valveId, "accept-originals"), {}),
    resume: (roomId) => call<undefined>("DELETE", `rooms/${encodeURIComponent(roomId)}/override`),
    setVacation: (from, until) => call<undefined>("POST", "house/vacation", { from, until }),
    clearVacation: () => call<undefined>("DELETE", "house/vacation"),
    ignoreEvent: ({ title, from }) =>
      call<undefined>("POST", "house/vacation/event/ignore", { title, from }),
    resetThermostats: () => call<undefined>("POST", "thermostats/reset"),
    heatNetworkArmed: (networkId, armed) =>
      call<undefined>("POST", `heat-networks/${encodeURIComponent(networkId)}/armed`, { armed }),
    me: () => call<MeView>("GET", "me"),
    override: (roomId, request) => call<undefined>("POST", roomPath(roomId, "override"), request),
    off: (roomId, request) => call<undefined>("POST", roomPath(roomId, "off"), request),
    heat: (roomId) => call<undefined>("POST", roomPath(roomId, "heat"), {}),
    roomChoice: (roomId, choice) => call<undefined>("POST", roomPath(roomId, "choice"), choice),
    season: (season) => call<undefined>("POST", "season", { season }),
    houseMode: (request) => call<undefined>("POST", "house/mode", request),
    houseChildLock: (policy) => call<undefined>("POST", "house/child-lock", { policy }),
    stopWriting: () => call<undefined>("POST", "stop-writing", {}),
    entities: (filter) => call<EntitiesView>("GET", entitiesPath(filter)),
    areas: () => call<AreasView>("GET", "ha/areas"),
    notifyServices: () => call<NotifyServices>("GET", "ha/notify-services"),
    addRoom: (request) => call<undefined>("POST", "rooms", request),
    addValve: (roomId, valveId) => call<undefined>("POST", roomPath(roomId, "valves"), { valveId }),
    resync: (roomId) => call<undefined>("POST", "resync", roomId === undefined ? {} : { roomId }),
  };
}

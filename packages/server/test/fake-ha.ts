import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

export type FakeEntityEntry = Readonly<{
  entity_id: string;
  device_id?: string | null;
  disabled_by?: string | null;
  name?: string | null;
  original_name?: string | null;
  area_id?: string | null;
  labels?: readonly string[];
}>;

export type FakeDeviceEntry = Readonly<{
  id: string;
  identifiers: readonly (readonly [string, string])[];
  name?: string | null;
  area_id?: string | null;
  labels?: readonly string[];
}>;

export type FakeAreaEntry = Readonly<{
  area_id: string;
  name: string;
  labels?: readonly string[];
}>;

export type FakeLabelEntry = Readonly<{ label_id: string; name: string }>;

/** An event as `calendar.get_events` gives it: dates for an all-day event, else instants. */
export type FakeCalendarEvent = Readonly<{
  start: string;
  end: string;
  summary: string;
  description?: string;
  location?: string;
}>;

/** A user of `config/auth/list`; undefined `is_active` is left out of the answer. */
export type FakeUser = Readonly<{
  id: string;
  group_ids: readonly string[];
  is_active?: boolean | undefined;
}>;

export type FakeHa = Readonly<{
  /** For `HaOptions`: the base address, without a path. */
  url: string;
  setConfig(config: Readonly<{ time_zone: string; language: string }>): void;
  /**
   * Stores a full state object whose three times are `at`, records it in the entity's history, and
   * sends `state_changed`.
   */
  setState(
    entityId: string,
    state: string,
    attributes: Readonly<Record<string, unknown>>,
    at: number,
  ): void;
  /** Moves only `last_reported`; sends no event. */
  report(entityId: string, at: number): void;
  /** Takes `last_reported` out of the stored object; sends no event. */
  omitLastReported(entityId: string): void;
  removeState(entityId: string): void;
  setEntity(entry: FakeEntityEntry): void;
  setDevice(entry: FakeDeviceEntry): void;
  setArea(entry: FakeAreaEntry): void;
  /**
   * Sets the users `config/auth/list` answers with (none at first). `is_active` is true unless
   * given; undefined leaves it out of the answer.
   */
  setUsers(users: readonly FakeUser[]): void;
  /** Stores a label and sends `label_registry_updated`. */
  setLabel(entry: FakeLabelEntry): void;
  /** Removes a label and sends `label_registry_updated`. */
  removeLabel(labelId: string): void;
  /**
   * Sets the services of the `notify` domain `get_services` lists (at first only
   * `persistent_notification`), sending `service_registered` for each added one and
   * `service_removed` for each removed one, as Home Assistant does.
   */
  setNotifyServices(names: readonly string[]): void;
  /**
   * Sets what the calendar holds. `calendar.get_events` answers with those that overlap the time
   * asked for; for a calendar never set it answers without it, as for an entity Home Assistant does
   * not have.
   */
  setCalendar(entityId: string, events: readonly FakeCalendarEvent[]): void;
  /**
   * While on, `calendar.get_events` is received but answered only when it goes off, in order, with
   * the events as they were when it arrived.
   */
  holdCalendar(on: boolean): void;
  /** The type of every message received after the handshake began, in order (`auth` included). */
  commands(): readonly string[];
  /** The method and path of every REST request, as "GET /api/states/x". */
  requests(): readonly string[];
  /** The `access_token` of every `auth` message. */
  tokens(): readonly string[];
  /** The path of every websocket upgrade request. */
  upgrades(): readonly string[];
  /**
   * The next command of that type gets an error result with `code` (by default `unknown_error`).
   * "close" closes the socket instead of the next answer (the library's own handshake commands
   * excepted); "close:<type>" does so for the next command of that type and also refuses new
   * connections until `refuseConnections(false)`; "rest" fails the next REST request;
   * "stall:<type>" receives the next command of that type and never answers it; "garble:auth"
   * answers the next login with a text that is not JSON, and leaves the socket open.
   */
  failNext(type: string, code?: string): void;
  /**
   * The next command of that type is answered with what Home Assistant held when it arrived, and
   * `run`'s changes follow it in the same websocket frame (their events after the result), as Home
   * Assistant's coalesced messages do.
   */
  coalesceNext(type: string, run: () => void): void;
  dropConnections(): void;
  refuseConnections(on: boolean): void;
  /**
   * While on, websocket connections open and stay open, and what they send is recorded in
   * `commands`, but nothing is ever answered or sent, the login included.
   */
  silence(on: boolean): void;
  setToken(token: string): void;
  /** The event type of every active subscription (an all-events one shows as ""). */
  subscriptions(): readonly string[];
  /**
   * While on, REST requests are recorded at once but answered only when it goes off, with the
   * state as it was when the request arrived.
   */
  holdRest(on: boolean): void;
  /** How many websocket connections are open now. */
  openSockets(): number;
  /** How many websocket connections passed the handshake so far. */
  accepted(): number;
  /**
   * Every label write received (the five `LABEL_WRITES` commands), in order, as sent without its
   * `id`.
   */
  writes(): readonly Readonly<Record<string, unknown>>[];
  /**
   * Every `config/device_registry/update` and `config/area_registry/create` received, in order, as
   * sent without its `id`.
   */
  registryWrites(): readonly Readonly<Record<string, unknown>>[];
  /** Every `call_service` received, in order, as sent without its `id`. */
  services(): readonly Readonly<Record<string, unknown>>[];
  /** Every `history/history_during_period` received, in order, as sent without its `id`. */
  histories(): readonly Readonly<Record<string, unknown>>[];
  /** While on, every label write fails with `unauthorized`, as for a user who is not an admin. */
  answerUnauthorized(on: boolean): void;
  /** The next label write is received and never answered. */
  stallNext(): void;
  stop(): Promise<void>;
}>;

interface StateObject {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
  last_reported?: string;
  context: Record<string, unknown>;
}

/** One recorded state of an entity, as the recorder keeps it. */
interface Recorded {
  readonly state: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly at: number;
}

interface Subscription {
  readonly socket: WebSocket;
  readonly id: number;
  readonly eventType: string | undefined;
}

const HA_VERSION = "2026.11.0";

/** The registry writes of the area and device registries the panel makes (not label writes). */
const REGISTRY_WRITES: readonly string[] = [
  "config/device_registry/update",
  "config/area_registry/create",
];

/** The registry writes Home Assistant answers here, as its websocket API does. */
export const LABEL_WRITES: readonly string[] = [
  "config/label_registry/create",
  "config/label_registry/update",
  "config/label_registry/delete",
  "config/area_registry/update",
  "config/entity_registry/update",
];

/** Home Assistant's `slugify` for the names used in tests: lower case, `_` between words. */
function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Home Assistant's `normalize_name`: case folded, without spaces. */
function normalizeName(name: string): string {
  return name.toLowerCase().replaceAll(" ", "");
}

type Answer = Readonly<{ result: unknown }> | Readonly<{ code: string; message: string }>;
const iso = (at: number): string => new Date(at).toISOString();

export async function startFakeHa(options: Readonly<{ token?: string }> = {}): Promise<FakeHa> {
  let token = options.token ?? "test-token";
  let config = { time_zone: "Europe/Amsterdam", language: "en" };
  const states = new Map<string, StateObject>();
  const entities = new Map<string, FakeEntityEntry>();
  const devices = new Map<string, FakeDeviceEntry>();
  const areas = new Map<string, FakeAreaEntry>();
  const labels = new Map<string, FakeLabelEntry>();
  const calendars = new Map<string, readonly FakeCalendarEvent[]>();
  const heldCalendar: (() => void)[] = [];
  let holdingCalendar = false;
  let users: readonly FakeUser[] = [];
  const registryWritten: Readonly<Record<string, unknown>>[] = [];
  let notifyServices: readonly string[] = ["persistent_notification"];
  const subscriptions: Subscription[] = [];
  const received: string[] = [];
  const requested: string[] = [];
  const tokens: string[] = [];
  const upgraded: string[] = [];
  const failures = new Set<string>();
  // The error code of each scripted failure that has one.
  const failureCodes = new Map<string, string>();
  const held: (() => void)[] = [];
  let holding = false;
  const sockets = new Set<WebSocket>();
  let refusing = false;
  let silent = false;
  let acceptedCount = 0;
  const written: Readonly<Record<string, unknown>>[] = [];
  const serviceCalls: Readonly<Record<string, unknown>>[] = [];
  const historyCalls: Readonly<Record<string, unknown>>[] = [];
  const recorded = new Map<string, Recorded[]>();
  let unauthorized = false;
  let stalling = false;
  const coalesced = new Map<string, () => void>();
  // While set, what is sent to `frame.socket` is gathered into one frame.
  let frame: { socket: WebSocket; messages: unknown[] } | undefined;

  const server = http.createServer((request, response) => {
    const method = request.method ?? "GET";
    const path = request.url ?? "/";
    requested.push(`${method} ${path}`);
    const fail = (status: number): void => {
      response.writeHead(status).end();
    };
    if (failures.delete("rest")) {
      fail(500);
      return;
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      fail(401);
      return;
    }
    const prefix = "/api/states/";
    if (method !== "GET" || !path.startsWith(prefix)) {
      fail(404);
      return;
    }
    const state = states.get(decodeURIComponent(path.slice(prefix.length)));
    if (state === undefined) {
      fail(404);
      return;
    }
    const body = JSON.stringify(state);
    const answer = (): void => {
      response.writeHead(200, { "content-type": "application/json" }).end(body);
    };
    if (holding) held.push(answer);
    else answer();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    upgraded.push(request.url ?? "");
    if (refusing || request.url !== "/api/websocket") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  function send(socket: WebSocket, message: unknown): void {
    if (silent) return;
    if (frame?.socket === socket) frame.messages.push(message);
    else if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }

  function result(socket: WebSocket, id: number, value: unknown): void {
    send(socket, { id, type: "result", success: true, result: value });
  }

  function emit(eventType: string, data: Readonly<Record<string, unknown>>): void {
    for (const sub of subscriptions) {
      if (sub.eventType !== undefined && sub.eventType !== eventType) continue;
      send(sub.socket, {
        id: sub.id,
        type: "event",
        event: { event_type: eventType, data, origin: "LOCAL", time_fired: iso(0), context: {} },
      });
    }
  }

  function labelTaken(name: string, except: string | undefined): boolean {
    const wanted = normalizeName(name);
    for (const label of labels.values()) {
      if (label.label_id !== except && normalizeName(label.name) === wanted) return true;
    }
    return false;
  }

  /** Changes the registry and sends its `…_registry_updated` events, as Home Assistant does. */
  function write(message: Readonly<Record<string, unknown>>): Answer {
    const type = String(message.type);
    const name = typeof message.name === "string" ? message.name : undefined;
    const newLabels = Array.isArray(message.labels) ? (message.labels as string[]) : undefined;
    switch (type) {
      case "config/label_registry/create": {
        if (name === undefined) return { code: "invalid_format", message: "name required" };
        if (labelTaken(name, undefined)) {
          return { code: "invalid_info", message: `The name ${name} is already in use` };
        }
        const base = slugify(name);
        let labelId = base;
        for (let tries = 2; labels.has(labelId); tries += 1) labelId = `${base}_${String(tries)}`;
        const entry = { label_id: labelId, name };
        labels.set(labelId, entry);
        emit("label_registry_updated", { action: "create", label_id: labelId });
        return { result: { ...entry } };
      }
      case "config/label_registry/update": {
        const labelId = String(message.label_id);
        const old = labels.get(labelId);
        if (old === undefined) return { code: "unknown_error", message: "Unknown error" };
        if (name === undefined || name === old.name) return { result: { ...old } };
        if (labelTaken(name, labelId)) {
          return { code: "invalid_info", message: `The name ${name} is already in use` };
        }
        const entry = { label_id: labelId, name };
        labels.set(labelId, entry);
        emit("label_registry_updated", { action: "update", label_id: labelId });
        return { result: { ...entry } };
      }
      case "config/label_registry/delete": {
        const labelId = String(message.label_id);
        if (!labels.delete(labelId)) {
          return { code: "invalid_info", message: "Label ID doesn't exist" };
        }
        emit("label_registry_updated", { action: "remove", label_id: labelId });
        // Home Assistant's area and entity registries drop a removed label from their entries.
        for (const area of areas.values()) {
          if (!(area.labels ?? []).includes(labelId)) continue;
          areas.set(area.area_id, {
            ...area,
            labels: (area.labels ?? []).filter((l) => l !== labelId),
          });
          emit("area_registry_updated", { action: "update", area_id: area.area_id });
        }
        for (const entity of entities.values()) {
          if (!(entity.labels ?? []).includes(labelId)) continue;
          entities.set(entity.entity_id, {
            ...entity,
            labels: (entity.labels ?? []).filter((l) => l !== labelId),
          });
          emit("entity_registry_updated", { action: "update", entity_id: entity.entity_id });
        }
        return { result: null };
      }
      case "config/area_registry/update": {
        const areaId = String(message.area_id);
        const old = areas.get(areaId);
        if (old === undefined) return { code: "unknown_error", message: "Unknown error" };
        const entry = newLabels === undefined ? old : { ...old, labels: [...newLabels] };
        areas.set(areaId, entry);
        emit("area_registry_updated", { action: "update", area_id: areaId });
        return { result: { ...entry } };
      }
      default: {
        const entityId = String(message.entity_id);
        const old = entities.get(entityId);
        if (old === undefined) return { code: "not_found", message: "Entity not found" };
        const entry = newLabels === undefined ? old : { ...old, labels: [...newLabels] };
        entities.set(entityId, entry);
        emit("entity_registry_updated", { action: "update", entity_id: entityId });
        return { result: { entity_entry: { ...entry } } };
      }
    }
  }

  /**
   * The recorder's answer in Home Assistant's compressed form: per entity `{ s, a, lu }`, `lu` in
   * seconds. With `include_start_time_state` the state in force at `start_time` comes first, its
   * `lu` moved to `start_time`. With `no_attributes` a row has no `a`. A state set again with a new
   * time (as across a Home Assistant restart) is a row of its own, as the recorder repeats it.
   */
  function history(message: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const startMs = Date.parse(String(message.start_time));
    const ids = Array.isArray(message.entity_ids) ? (message.entity_ids as string[]) : [];
    const withAttributes = message.no_attributes !== true;
    const row = (entry: Recorded, at: number): Record<string, unknown> => ({
      s: entry.state,
      ...(withAttributes ? { a: { ...entry.attributes } } : {}),
      lu: at / 1000,
    });
    const answer: Record<string, unknown> = {};
    for (const id of ids) {
      const entries = [...(recorded.get(id) ?? [])].sort((a, b) => a.at - b.at);
      const before = entries.filter((entry) => entry.at < startMs).at(-1);
      const rows = entries
        .filter((entry) => entry.at >= startMs)
        .map((entry) => row(entry, entry.at));
      if (message.include_start_time_state === true && before !== undefined) {
        rows.unshift(row(before, startMs));
      }
      if (rows.length > 0) answer[id] = rows;
    }
    return answer;
  }

  /** A date from its midnight in Home Assistant's zone, or an instant, as epoch milliseconds. */
  function eventInstant(value: string): number {
    return value.includes("T")
      ? Date.parse(value)
      : Temporal.PlainDate.from(value).toZonedDateTime({ timeZone: config.time_zone })
          .epochMilliseconds;
  }

  /**
   * `calendar.get_events` as Home Assistant carries it out: only with a response asked for, with a
   * start and exactly one of an end and a duration (here: an end, both with an offset).
   */
  function calendarEvents(message: Readonly<Record<string, unknown>>): Answer {
    const invalid = { code: "service_validation_error", message: "Validation error" };
    const data = (message.service_data ?? {}) as Readonly<Record<string, unknown>>;
    const target = (message.target ?? {}) as Readonly<Record<string, unknown>>;
    if (message.return_response !== true) return invalid;
    if (Object.keys(data).sort().join() !== "end_date_time,start_date_time") return invalid;
    const [from, to] = [String(data.start_date_time), String(data.end_date_time)];
    if (![from, to].every((at) => /(Z|[+-]\d\d:\d\d)$/.test(at)) || !(from < to)) return invalid;
    const events = calendars.get(String(target.entity_id));
    if (events === undefined) return { result: { context: {}, response: {} } };
    const overlapping = events.filter(
      (event) =>
        eventInstant(event.start) < Date.parse(to) && eventInstant(event.end) > Date.parse(from),
    );
    return {
      result: { context: {}, response: { [String(target.entity_id)]: { events: overlapping } } },
    };
  }

  function answer(socket: WebSocket, message: Readonly<Record<string, unknown>>): void {
    const type = String(message.type);
    const id = Number(message.id);
    if (LABEL_WRITES.includes(type)) {
      if (stalling) {
        stalling = false;
        return;
      }
      const outcome: Answer = unauthorized
        ? { code: "unauthorized", message: "Unauthorized" }
        : write(message);
      if ("result" in outcome) result(socket, id, outcome.result);
      else send(socket, { id, type: "result", success: false, error: { ...outcome } });
      return;
    }
    if (type === "config/auth/list") {
      result(
        socket,
        id,
        users.map((user) => ({ ...user })),
      );
      return;
    }
    if (type === "config/area_registry/create") {
      const name = typeof message.name === "string" ? message.name : undefined;
      if (name === undefined) {
        send(socket, {
          id,
          type: "result",
          success: false,
          error: { code: "invalid_format", message: "name required" },
        });
        return;
      }
      const base = slugify(name);
      let areaId = base;
      for (let tries = 2; areas.has(areaId); tries += 1) areaId = `${base}_${String(tries)}`;
      const entry = { area_id: areaId, name, labels: [] };
      areas.set(areaId, entry);
      emit("area_registry_updated", { action: "create", area_id: areaId });
      result(socket, id, { ...entry });
      return;
    }
    if (type === "config/device_registry/update") {
      const deviceId = String(message.device_id);
      const old = devices.get(deviceId);
      if (old === undefined) {
        send(socket, {
          id,
          type: "result",
          success: false,
          error: { code: "not_found", message: "Device not found" },
        });
        return;
      }
      const entry = {
        ...old,
        area_id: typeof message.area_id === "string" ? message.area_id : null,
      };
      devices.set(deviceId, entry);
      emit("device_registry_updated", { action: "update", device_id: deviceId });
      result(socket, id, { ...entry });
      return;
    }
    if (type === "call_service" && message.domain === "calendar") {
      const outcome = calendarEvents(message);
      const reply = (): void => {
        if ("result" in outcome) result(socket, id, outcome.result);
        else send(socket, { id, type: "result", success: false, error: { ...outcome } });
      };
      if (holdingCalendar) heldCalendar.push(reply);
      else reply();
      return;
    }
    if (type === "call_service") {
      result(socket, id, { context: {} });
      return;
    }
    if (type === "supported_features") {
      result(socket, id, null);
      return;
    }
    if (type === "ping") {
      send(socket, { id, type: "pong" });
      return;
    }
    if (type === "get_config") {
      result(socket, id, { ...config });
      return;
    }
    if (type === "get_services") {
      result(socket, id, {
        persistent_notification: { create: {}, dismiss: {} },
        notify: Object.fromEntries(notifyServices.map((name) => [name, {}])),
      });
      return;
    }
    if (type === "get_states") {
      result(socket, id, [...states.values()]);
      return;
    }
    if (type === "history/history_during_period") {
      result(socket, id, history(message));
      return;
    }
    if (type === "config/entity_registry/list") {
      result(socket, id, [...entities.values()]);
      return;
    }
    if (type === "config/device_registry/list") {
      result(socket, id, [...devices.values()]);
      return;
    }
    if (type === "config/area_registry/list") {
      result(socket, id, [...areas.values()]);
      return;
    }
    if (type === "config/label_registry/list") {
      result(socket, id, [...labels.values()]);
      return;
    }
    if (type === "subscribe_events") {
      const eventType = typeof message.event_type === "string" ? message.event_type : undefined;
      subscriptions.push({ socket, id, eventType });
      result(socket, id, null);
      return;
    }
    if (type === "unsubscribe_events") {
      const index = subscriptions.findIndex(
        (s) => s.socket === socket && s.id === message.subscription,
      );
      if (index >= 0) subscriptions.splice(index, 1);
      result(socket, id, null);
      return;
    }
    send(socket, {
      id,
      type: "result",
      success: false,
      error: { code: "unknown_command", message: `Unknown command ${type}` },
    });
  }

  wss.on("connection", (socket) => {
    sockets.add(socket);
    let authenticated = false;
    send(socket, { type: "auth_required", ha_version: HA_VERSION });
    socket.on("close", () => {
      sockets.delete(socket);
      for (let i = subscriptions.length - 1; i >= 0; i -= 1) {
        if (subscriptions[i]?.socket === socket) subscriptions.splice(i, 1);
      }
    });
    socket.on("message", (data) => {
      const message = JSON.parse((data as Buffer).toString("utf8")) as Readonly<
        Record<string, unknown>
      >;
      const type = String(message.type);
      received.push(type);
      if (silent) return;
      if (!authenticated) {
        if (type !== "auth") return;
        tokens.push(String(message.access_token));
        if (failures.delete("garble:auth")) {
          socket.send("<html>Bad Gateway</html>");
          return;
        }
        if (message.access_token === token) {
          authenticated = true;
          acceptedCount += 1;
          send(socket, { type: "auth_ok", ha_version: HA_VERSION });
        } else {
          send(socket, { type: "auth_invalid", message: "Invalid access token or password" });
          socket.close();
        }
        return;
      }
      if (type === "call_service") {
        serviceCalls.push(
          Object.fromEntries(Object.entries(message).filter(([key]) => key !== "id")),
        );
      }
      if (type === "history/history_during_period") {
        historyCalls.push(
          Object.fromEntries(Object.entries(message).filter(([key]) => key !== "id")),
        );
      }
      if (LABEL_WRITES.includes(type)) {
        written.push(Object.fromEntries(Object.entries(message).filter(([key]) => key !== "id")));
      }
      if (REGISTRY_WRITES.includes(type)) {
        registryWritten.push(
          Object.fromEntries(Object.entries(message).filter(([key]) => key !== "id")),
        );
      }
      const handshake = type === "supported_features" || type.endsWith("_events");
      if (failures.delete(`close:${type}`)) {
        // A drop that leaves Home Assistant unreachable until `refuseConnections(false)`.
        refusing = true;
        socket.terminate();
        return;
      }
      if (!handshake && failures.delete("close")) {
        socket.terminate();
        return;
      }
      if (failures.delete(`stall:${type}`)) return;
      const run = coalesced.get(type);
      if (run !== undefined) {
        coalesced.delete(type);
        frame = { socket, messages: [] };
        answer(socket, message);
        run();
        const messages = frame.messages;
        frame = undefined;
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(messages));
        return;
      }
      if (failures.delete(type)) {
        const code = failureCodes.get(type) ?? "unknown_error";
        failureCodes.delete(type);
        send(socket, {
          id: message.id,
          type: "result",
          success: false,
          error: { code, message: "scripted failure" },
        });
        return;
      }
      answer(socket, message);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${String(port)}`,
    setConfig(next) {
      config = { ...next };
      emit("core_config_updated", {});
    },
    setState(entityId, state, attributes, at) {
      const old = states.get(entityId) ?? null;
      const next: StateObject = {
        entity_id: entityId,
        state,
        attributes: { ...attributes },
        last_changed: iso(at),
        last_updated: iso(at),
        last_reported: iso(at),
        context: {},
      };
      states.set(entityId, next);
      const entries = recorded.get(entityId) ?? [];
      entries.push({ state, attributes: { ...attributes }, at });
      recorded.set(entityId, entries);
      emit("state_changed", { entity_id: entityId, old_state: old, new_state: next });
    },
    report(entityId, at) {
      const state = states.get(entityId);
      if (state !== undefined) state.last_reported = iso(at);
    },
    omitLastReported(entityId) {
      const state = states.get(entityId);
      if (state !== undefined) delete state.last_reported;
    },
    removeState(entityId) {
      const old = states.get(entityId) ?? null;
      states.delete(entityId);
      emit("state_changed", { entity_id: entityId, old_state: old, new_state: null });
    },
    setEntity(entry) {
      entities.set(entry.entity_id, entry);
      emit("entity_registry_updated", { action: "update", entity_id: entry.entity_id });
    },
    setDevice(entry) {
      devices.set(entry.id, entry);
      emit("device_registry_updated", { action: "update", device_id: entry.id });
    },
    setArea(entry) {
      areas.set(entry.area_id, entry);
      emit("area_registry_updated", { action: "update", area_id: entry.area_id });
    },
    setUsers(next) {
      users = next.map((user) => ({
        id: user.id,
        group_ids: [...user.group_ids],
        is_active: "is_active" in user ? user.is_active : true,
      }));
    },
    setLabel(entry) {
      labels.set(entry.label_id, entry);
      emit("label_registry_updated", { action: "update", label_id: entry.label_id });
    },
    removeLabel(labelId) {
      labels.delete(labelId);
      emit("label_registry_updated", { action: "remove", label_id: labelId });
    },
    setNotifyServices(names) {
      const before = notifyServices;
      notifyServices = [...names];
      for (const name of names) {
        if (!before.includes(name)) emit("service_registered", { domain: "notify", service: name });
      }
      for (const name of before) {
        if (!names.includes(name)) emit("service_removed", { domain: "notify", service: name });
      }
    },
    setCalendar(entityId, events) {
      calendars.set(entityId, [...events]);
    },
    holdCalendar(on) {
      holdingCalendar = on;
      if (on) return;
      for (const reply of heldCalendar.splice(0)) reply();
    },
    commands: () => received,
    services: () => serviceCalls,
    registryWrites: () => registryWritten,
    histories: () => historyCalls,
    requests: () => requested,
    tokens: () => tokens,
    upgrades: () => upgraded,
    failNext(type, code) {
      failures.add(type);
      if (code === undefined) failureCodes.delete(type);
      else failureCodes.set(type, code);
    },
    coalesceNext(type, run) {
      coalesced.set(type, run);
    },
    dropConnections() {
      for (const socket of sockets) socket.terminate();
    },
    refuseConnections(on) {
      refusing = on;
    },
    silence(on) {
      silent = on;
    },
    setToken(next) {
      token = next;
    },
    subscriptions: () => subscriptions.map((sub) => sub.eventType ?? ""),
    holdRest(on) {
      holding = on;
      if (on) return;
      for (const answer of held.splice(0)) answer();
    },
    openSockets: () => sockets.size,
    accepted: () => acceptedCount,
    writes: () => written,
    answerUnauthorized(on) {
      unauthorized = on;
    },
    stallNext() {
      stalling = true;
    },
    async stop() {
      for (const socket of sockets) socket.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

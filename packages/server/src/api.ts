/**
 * The HTTP API: how the web page and a person with `curl` reach the runtime. It decides nothing.
 * A handler checks the shape of the request, calls one runtime method and turns the result into
 * JSON. The server listens on the loopback address only, behind Caddy. Every route declares the
 * role it needs; the role of a request comes from the headers Caddy and the Supervisor set
 * (`roles.ts`), and a family request to an admin route is refused before its body is read.
 */

import websocket from "@fastify/websocket";
import { ChangeRefused, ConfigError } from "@heatmaster/core";
import type {
  AddRoomRequest,
  AddValveRequest,
  ApiError,
  ApplyRequest,
  AreasView,
  ConfigView,
  EndChoice,
  EndRequest,
  EntitiesView,
  EventMessage,
  HouseChildLockRequest,
  HouseModeRequest,
  IgnoreEventRequest,
  MeView,
  NotifyServicesView,
  OffRequest,
  Origin,
  OverrideRequest,
  PlanView,
  RoomChoice,
  RoomChoiceRequest,
  SeasonChoice,
  StateView,
  ThermostatCommand,
} from "@heatmaster/core";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AddressInfo } from "node:net";
import type { WebSocket } from "ws";
import { type Document, isScalar, parseDocument, stringify, visit } from "yaml";
import type { Clock } from "./clock.ts";
import { HeatmasterError } from "./errors.ts";
import { MAX_TITLE_LENGTH } from "./ha-calendar.ts";
import { API_HOST } from "./options.ts";
import type { Role, RoleHeaders, RoleResolver, Viewer } from "./roles.ts";
import type { ApplyOptions, HeatmasterRuntime, Snapshot } from "./runtime.ts";
import { planView, stateView } from "./views.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /** The role a route needs. A route without one is refused when it is registered. */
    role: Role | undefined;
  }
}

/** A socket with more than this waiting to be sent is closed (code 1013). */
export const EVENTS_BUFFER_LIMIT = 1024 * 1024;

/** How often every open events socket gets a `ping`, so a panel can tell a dead one. */
export const EVENTS_PING_MS = 30 * 1000;

const CLOSE_GOING_AWAY = 1001;
const CLOSE_TRY_AGAIN_LATER = 1013;
/** A socket that has not answered a close by then is dropped. */
const CLOSE_GRACE_MS = 1000;
/** What a client may send us; nothing is read from it. */
const CLIENT_MESSAGE_LIMIT = 64 * 1024;

export type ApiRuntime = Pick<
  HeatmasterRuntime,
  | "snapshot"
  | "subscribe"
  | "apply"
  | "preview"
  | "exportConfig"
  | "resync"
  | "refreshValve"
  | "restoreValve"
  | "forgetValve"
  | "importOriginals"
  | "acceptOriginals"
  | "setHold"
  | "setHeatNetworkArmed"
  | "diagnostics"
  | "roomCommand"
  | "resetThermostats"
  | "seasonCommand"
  | "houseModeCommand"
  | "vacationCommand"
  | "ignoreEventCommand"
  | "roomChoice"
  | "houseChildLock"
  | "entities"
  | "areas"
  | "notifyServices"
  | "addRoom"
  | "addValve"
>;

export type ApiDeps = Readonly<{
  runtime: ApiRuntime;
  /** True once the whole start has run. */
  ready: () => boolean;
  /** The MQTT client's fault, for the health route. */
  mqttFault: () => string | undefined;
  /** The server package's version, for the health route. */
  version: string;
  /** Turns a request's headers into who is calling. */
  roles: RoleResolver;
  /** Runs the ping of the events sockets. */
  clock: Clock;
}>;

// ---- errors --------------------------------------------------------------------------------------

type Failure = Readonly<{ status: number; body: ApiError }>;

function failure(
  status: number,
  code: string,
  message: string,
  data: Readonly<Record<string, unknown>> = {},
): Failure {
  return { status, body: { code, message, data } };
}

type Issue = Readonly<{ path: string; message: string }>;

/** Ajv's faults as `{ path, message }`, the path written with dots: `rooms.0.name`. */
function validationIssues(validation: readonly unknown[]): Issue[] {
  return validation.map((entry) => {
    const fault = (entry ?? {}) as {
      instancePath?: unknown;
      message?: unknown;
      params?: { additionalProperty?: unknown; missingProperty?: unknown };
    };
    const base = typeof fault.instancePath === "string" ? fault.instancePath : "";
    const extra = fault.params?.additionalProperty ?? fault.params?.missingProperty;
    const full = typeof extra === "string" ? `${base}/${extra}` : base;
    return {
      path: full.replace(/^\//, "").replaceAll("/", "."),
      message: typeof fault.message === "string" ? fault.message : "is invalid",
    };
  });
}

function stringField(error: object, field: string): string | undefined {
  const value = (error as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

/** What Node says when the disk is full or read-only, is failing, or refuses the file. */
const DISK_ERRORS: readonly string[] = ["ENOSPC", "EDQUOT", "EROFS", "EIO", "EACCES", "EPERM"];

/** Maps what a handler or Fastify threw; not what a handler found by itself. */
export function toApiError(error: unknown): Failure {
  if (error instanceof ConfigError) {
    return failure(400, "config_invalid", error.message, {
      issues: error.issues.map(({ path, code, message }) => ({ path, code, message })),
    });
  }
  if (error instanceof ChangeRefused || error instanceof HeatmasterError) {
    return failure(409, error.code, error.message, error.data);
  }
  if (error instanceof Error) {
    const validation = (error as { validation?: unknown }).validation;
    if (Array.isArray(validation)) {
      return failure(400, "body_invalid", "the request does not match its schema", {
        issues: validationIssues(validation),
      });
    }
    const code = stringField(error, "code");
    if (code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return failure(413, "body_too_large", "the request body is too large");
    }
    const parseFault =
      error instanceof SyntaxError && (error as { statusCode?: unknown }).statusCode === 400;
    if ((code?.startsWith("FST_ERR_CTP_") ?? false) || parseFault) {
      return failure(400, "body_invalid", "the request body cannot be used", {
        issues: [{ path: "", message: error.message }],
      });
    }
    if (code !== undefined && DISK_ERRORS.includes(code)) {
      return failure(500, "io_failed", "a file could not be read or written");
    }
  }
  return failure(500, "internal", "internal error");
}

function send(reply: FastifyReply, result: Failure): FastifyReply {
  return reply.code(result.status).send(result.body);
}

// ---- roles ---------------------------------------------------------------------------------------

/** Route `config` for what every viewer may do: R1's routes and the family's reads. */
const FOR_FAMILY = { role: "family" } as const;
/** Route `config` for everything else. */
const FOR_ADMIN = { role: "admin" } as const;

const NOBODY: Viewer = { role: "family", name: undefined, checked: false };

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * A header's text, or undefined when it is missing or empty. Node joins a repeated custom header
 * into one text with ", ", so a repeated header reaches the resolver joined; Caddy sets
 * X-Heatmaster-Listener once, so a joined listener name matches no listener and is family.
 */
function headerOf(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Node reads a header's bytes as Latin-1, and the Supervisor sends a user's names as UTF-8: the
 * bytes are read again as UTF-8, or kept as they came when they are not UTF-8.
 */
function nameOf(request: FastifyRequest, name: string): string | undefined {
  const value = headerOf(request, name);
  if (value === undefined) return undefined;
  try {
    return UTF8.decode(Buffer.from(value, "latin1"));
  } catch {
    return value;
  }
}

/**
 * Caddy always sets `X-Heatmaster-Listener` itself. On the ingress listener the Supervisor sets
 * `X-Remote-User-Id`, `-Name` and `-Display-Name`, dropping a browser's copies; before 2026.10.4 it
 * passes a browser's `X-Remote-User-Groups` through, so the role never trusts that header (see
 * roles.ts). The password listener deletes them all.
 */
function roleHeaders(request: FastifyRequest): RoleHeaders {
  return {
    listener: headerOf(request, "x-heatmaster-listener"),
    userId: headerOf(request, "x-remote-user-id"),
    userName: nameOf(request, "x-remote-user-name"),
    displayName: nameOf(request, "x-remote-user-display-name"),
    groups: headerOf(request, "x-remote-user-groups"),
  };
}

// ---- schemas -------------------------------------------------------------------------------------

const NO_FIELDS = { type: "object", additionalProperties: false, properties: {} } as const;

/**
 * `durationMs`: 15 to 1440 whole minutes, in milliseconds. `until` is read as an instant by the
 * handler, which also holds it to the `timer` rule without `durationMs`.
 */
const END_REQUEST = {
  type: "object",
  additionalProperties: false,
  required: ["rule"],
  properties: {
    rule: { enum: ["next_change", "timer", "manual"] },
    durationMs: { type: "integer", minimum: 900000, maximum: 86400000, multipleOf: 60000 },
    until: { type: "string" },
  },
} as const;

/** One `RoomChoiceRequest` variant: its `kind` and its one field, which `optional` leaves out. */
function choiceVariant(
  kind: string,
  field: string,
  value: Readonly<Record<string, unknown>>,
  optional = false,
): Readonly<Record<string, unknown>> {
  return {
    type: "object",
    additionalProperties: false,
    required: optional ? ["kind"] : ["kind", field],
    properties: { kind: { const: kind }, [field]: value },
  };
}

const MANUAL_CHANGE = { enum: ["resume_heating", "ignore"] } as const;
const OFF_ACTION = { enum: ["frost_heat", "off"] } as const;
const ON = { type: "boolean" } as const;
const CHILD_LOCK = { enum: ["off", "always", "when_away"] } as const;

/** A `RoomChoiceRequest`: the twelve room selects and switches (R1). */
const ROOM_CHOICE = {
  oneOf: [
    choiceVariant("schedule", "scheduleId", { type: "string", minLength: 1 }),
    choiceVariant("override_end", "rule", { enum: ["next_change", "timer", "manual"] }),
    choiceVariant("window_enabled", "on", ON),
    choiceVariant("window_temperature", "on", ON),
    choiceVariant("window_action", "action", OFF_ACTION),
    choiceVariant("window_end", "end", { enum: ["fixed", "stopped_falling"] }),
    // The config's `limit_min`: 10 to 1440 whole minutes. Left out: no limit.
    choiceVariant(
      "window_limit",
      "limitMs",
      { type: "integer", minimum: 600000, maximum: 86400000, multipleOf: 60000 },
      true,
    ),
    choiceVariant("window_manual_change", "manualChange", MANUAL_CHANGE),
    choiceVariant("season_off_action", "action", OFF_ACTION),
    choiceVariant("season_manual_change", "manualChange", MANUAL_CHANGE),
    choiceVariant("house_manual_change", "manualChange", MANUAL_CHANGE),
    choiceVariant("child_lock", "policy", { enum: [...CHILD_LOCK.enum, "default"] }),
  ],
} as const;

/** A Home Assistant name: lower-case letters, digits and `_`. */
const HA_NAME = "[a-z0-9_]+";

const SCHEMAS = {
  apply: {
    type: "object",
    additionalProperties: false,
    properties: {
      config: { type: "object" },
      yaml: { type: "string" },
      expectedRevision: { type: "integer", minimum: 0 },
      overwriteUnreadable: { type: "boolean" },
    },
  },
  hold: {
    type: "object",
    additionalProperties: false,
    required: ["on"],
    properties: { on: { type: "boolean" } },
  },
  heatNetworkArmed: {
    type: "object",
    additionalProperties: false,
    required: ["armed"],
    properties: { armed: { type: "boolean" } },
  },
  resync: {
    type: "object",
    additionalProperties: false,
    properties: { roomId: { type: "string" } },
  },
  importOriginals: {
    type: "object",
    additionalProperties: false,
    properties: { acceptEmpty: { type: "boolean" } },
  },
  override: {
    type: "object",
    additionalProperties: false,
    oneOf: [{ required: ["target"] }, { required: ["preset"] }],
    properties: {
      target: { type: "number", minimum: 0, maximum: 50 },
      preset: { enum: ["comfort", "eco", "frost", "boost"] },
      end: { $ref: "#/definitions/end" },
    },
    definitions: { end: END_REQUEST },
  },
  off: {
    type: "object",
    additionalProperties: false,
    properties: { end: { $ref: "#/definitions/end" } },
    definitions: { end: END_REQUEST },
  },
  season: {
    type: "object",
    additionalProperties: false,
    required: ["season"],
    properties: { season: { enum: ["auto", "winter", "autumn_spring", "summer"] } },
  },
  /** `until` belongs to a mode that is forced, so not to `auto`. */
  houseMode: {
    type: "object",
    additionalProperties: false,
    required: ["mode"],
    properties: {
      mode: { enum: ["auto", "home", "away", "vacation"] },
      until: { enum: ["change", "cleared"] },
    },
    dependencies: { until: { properties: { mode: { enum: ["home", "away", "vacation"] } } } },
  },
  vacation: {
    type: "object",
    additionalProperties: false,
    required: ["from", "until"],
    properties: { from: { type: "string" }, until: { type: "string" } },
  },
  /** The title as long as the calendar gives one, and an instant in milliseconds. */
  ignoreEvent: {
    type: "object",
    additionalProperties: false,
    required: ["title", "from"],
    properties: {
      title: { type: "string", minLength: 1, maxLength: MAX_TITLE_LENGTH },
      from: { type: "integer", minimum: 0 },
    },
  },
  childLock: {
    type: "object",
    additionalProperties: false,
    required: ["policy"],
    properties: { policy: CHILD_LOCK },
  },
  addRoom: {
    type: "object",
    additionalProperties: false,
    required: ["valveId"],
    oneOf: [{ required: ["areaId"] }, { required: ["name"] }],
    properties: {
      valveId: { type: "string", minLength: 1 },
      areaId: { type: "string", minLength: 1 },
      name: { type: "string", minLength: 1, pattern: "\\S" },
    },
  },
  addValve: {
    type: "object",
    additionalProperties: false,
    required: ["valveId"],
    properties: { valveId: { type: "string", minLength: 1 } },
  },
} as const;

/** `device_class` is a comma-separated list: any of them. */
const ENTITIES_QUERY = {
  type: "object",
  additionalProperties: false,
  properties: {
    domain: { type: "string", pattern: `^${HA_NAME}$` },
    device_class: { type: "string", pattern: `^${HA_NAME}(,${HA_NAME})*$` },
  },
} as const;

const ROOM_PARAMS = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
} as const;

const NETWORK_PARAMS = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
} as const;

const VALVE_PARAMS = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
} as const;

// ---- requests ------------------------------------------------------------------------------------

type ParsedConfig =
  | Readonly<{ ok: true; config: Readonly<Record<string, unknown>> }>
  | Readonly<{ ok: false; failure: Failure }>;

function yamlFailure(
  data: Readonly<Record<string, unknown>> = {},
  message = "the YAML text cannot be used as a config",
): ParsedConfig {
  return { ok: false, failure: failure(400, "yaml_invalid", message, data) };
}

/** The text of the key node that starts at `offset`, read from the parsed document. */
function duplicateKeyName(document: Document, offset: number): string | undefined {
  let name: string | undefined;
  visit(document, {
    Pair(_, pair) {
      const key = pair.key;
      if (isScalar(key) && key.range?.[0] === offset) {
        name = String(key.value);
        return visit.BREAK;
      }
      return undefined;
    },
  });
  return name;
}

/** The document of an apply request: `config` as it is, or `yaml` read with the YAML 1.2 core schema. */
function configOf(body: ApplyRequest): ParsedConfig {
  if ((body.config === undefined) === (body.yaml === undefined)) {
    return {
      ok: false,
      failure: failure(400, "config_or_yaml", "give exactly one of config and yaml"),
    };
  }
  if (body.config !== undefined) return { ok: true, config: body.config };
  const document = parseDocument(body.yaml ?? "", { version: "1.2", schema: "core" });
  const first = document.errors[0];
  if (first !== undefined) {
    const position = first.linePos?.[0];
    const where = position === undefined ? {} : { line: position.line, column: position.col };
    if (first.code === "DUPLICATE_KEY") {
      const key = duplicateKeyName(document, first.pos[0]);
      if (key === undefined) return yamlFailure(where, "the YAML text repeats a key in one block");
      return yamlFailure({ ...where, key }, `the YAML text repeats the key ${JSON.stringify(key)}`);
    }
    return yamlFailure(where);
  }
  let value: unknown;
  try {
    value = document.toJS();
  } catch {
    return yamlFailure();
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return yamlFailure();
  return { ok: true, config: value as Record<string, unknown> };
}

/** An ISO instant (with an offset or `Z`) as epoch milliseconds; undefined when it is none. */
function instantOf(text: string): number | undefined {
  try {
    return Temporal.Instant.from(text).epochMilliseconds;
  } catch {
    return undefined;
  }
}

type ParsedEnd =
  Readonly<{ ok: true; end: EndChoice | undefined }> | Readonly<{ ok: false; failure: Failure }>;

function endFailure(message: string): ParsedEnd {
  return {
    ok: false,
    failure: failure(400, "body_invalid", "the end cannot be used", {
      issues: [{ path: "end.until", message }],
    }),
  };
}

/**
 * The end a request names; left out, the room's own end applies. `until` (R6) is an instant, with
 * the `timer` rule and without `durationMs`.
 */
function endChoiceOf(end: EndRequest | undefined): ParsedEnd {
  if (end === undefined) return { ok: true, end: undefined };
  if (end.until === undefined) {
    return { ok: true, end: { rule: end.rule, durationMs: end.durationMs, until: undefined } };
  }
  if (end.rule !== "timer") return endFailure("needs the rule timer");
  if (end.durationMs !== undefined) return endFailure("cannot go with durationMs");
  const until = instantOf(end.until);
  if (until === undefined) return endFailure("is not an instant");
  return { ok: true, end: { rule: "timer", durationMs: undefined, until } };
}

/** The choice a request names: the child lock's `default` and a missing limit are undefined. */
function roomChoiceOf(request: RoomChoiceRequest): RoomChoice {
  switch (request.kind) {
    case "child_lock":
      return {
        kind: "child_lock",
        policy: request.policy === "default" ? undefined : request.policy,
      };
    case "window_limit":
      return { kind: "window_limit", limitMs: request.limitMs };
    default:
      return request;
  }
}

const API_ORIGIN: Origin = { source: "api", valveId: undefined };

/** Body of `POST /api/house/vacation`: ISO instants, with an offset or `Z`. */
type VacationRequest = Readonly<{ from: string; until: string }>;

/** Query of `GET /api/ha/entities`. */
type EntitiesQuery = Readonly<{ domain?: string; device_class?: string }>;

function optionsOf(body: ApplyRequest): ApplyOptions {
  return {
    expectedRevision: body.expectedRevision,
    overwriteUnreadable: body.overwriteUnreadable ?? false,
  };
}

// ---- the API -------------------------------------------------------------------------------------

/** Every route registered; not listening yet. `logger` false silences Fastify's logger (tests). */
export function buildApi(deps: ApiDeps, logger = false): FastifyInstance {
  const { runtime } = deps;
  const app = Fastify({
    logger,
    routerOptions: { maxParamLength: 200 },
    // URL faults Fastify finds before any hook runs are answered here, in the API's own shape.
    frameworkErrors: (error, _request, reply) => {
      void reply.header("cache-control", "no-store");
      void send(
        reply,
        error.code === "FST_ERR_BAD_URL"
          ? failure(400, "body_invalid", "the URL cannot be used", {
              issues: [{ path: "", message: error.message }],
            })
          : failure(404, "not_found", "there is no such route"),
      );
    },
    // Unknown fields are refused, not removed; nothing is converted to another type.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  });

  const sockets = new Set<WebSocket>();
  // Both are set while at least one socket is open.
  let unsubscribe: (() => void) | undefined;
  let cancelPing: (() => void) | undefined;

  function release(socket: WebSocket): void {
    sockets.delete(socket);
    if (sockets.size > 0) return;
    unsubscribe?.();
    unsubscribe = undefined;
    cancelPing?.();
    cancelPing = undefined;
  }

  function closeSocket(socket: WebSocket, code: number): void {
    release(socket);
    socket.close(code);
    // A peer that never answers the close would hold the shutdown.
    setTimeout(() => {
      socket.terminate();
    }, CLOSE_GRACE_MS).unref();
  }

  function message(snapshot: Snapshot): string {
    return JSON.stringify({ type: "state", state: stateView(snapshot) } satisfies EventMessage);
  }

  /** Sends the text to every open socket; one that does not take its messages is closed. */
  function sendToAll(text: string): void {
    for (const socket of [...sockets]) {
      if (socket.bufferedAmount > EVENTS_BUFFER_LIMIT) {
        closeSocket(socket, CLOSE_TRY_AGAIN_LATER);
        continue;
      }
      socket.send(text);
    }
  }

  /** The state is built once and sent to every open socket. */
  function broadcast(snapshot: Snapshot): void {
    if (sockets.size > 0) sendToAll(message(snapshot));
  }

  function ping(): void {
    sendToAll(JSON.stringify({ type: "ping" } satisfies EventMessage));
  }

  app.addHook("onRequest", (_request, reply, done) => {
    if (deps.ready()) {
      done();
      return;
    }
    // Answering from a callback hook: the reply is sent and `done` is not called.
    send(reply, failure(503, "not_ready", "Heatmaster is still starting"));
  });

  const viewers = new WeakMap<FastifyRequest, Viewer>();

  app.addHook("onRequest", async (request, reply) => {
    // A path with no route answers 404 to everyone.
    if (request.is404) return undefined;
    const viewer = await deps.roles.viewer(roleHeaders(request));
    viewers.set(request, viewer);
    if (viewer.role === "admin" || request.routeOptions.config.role === "family") return undefined;
    // Family for want of an answer may be an admin: the page says so instead of denying it.
    const data = viewer.checked ? {} : { code: "role_unchecked" };
    return send(reply, failure(403, "admin_only", "only an admin may do this", data));
  });

  app.addHook("onRoute", (route) => {
    const role = route.config?.role;
    if (role !== "admin" && role !== "family") {
      throw new Error(`the route ${String(route.method)} ${route.url} declares no role`);
    }
  });

  app.addHook("onSend", (_request, reply, payload, done) => {
    void reply.header("cache-control", "no-store");
    done(null, payload);
  });

  app.setErrorHandler((error, request, reply) => {
    const result = toApiError(error);
    if (result.status === 500) request.log.error({ err: error }, "a request failed");
    void send(reply, result);
  });

  app.setNotFoundHandler((_request, reply) => {
    void send(reply, failure(404, "not_found", "there is no such route"));
  });

  void app.register(websocket, {
    options: { maxPayload: CLIENT_MESSAGE_LIMIT },
    preClose(done) {
      for (const socket of [...sockets]) closeSocket(socket, CLOSE_GOING_AWAY);
      done();
    },
  });

  void app.register((routes, _options, registered) => {
    const noContent = (reply: FastifyReply): FastifyReply => reply.code(204).send();

    routes.get("/api/health", { config: FOR_FAMILY }, (_request, reply) => {
      const fault = deps.mqttFault();
      if (fault !== undefined) {
        return send(
          reply,
          failure(503, "mqtt_fault", "the MQTT client cannot reach a valve", { reason: fault }),
        );
      }
      return reply.send({ status: "ok", version: deps.version });
    });

    routes.get("/api/state", { config: FOR_FAMILY }, (): StateView =>
      stateView(runtime.snapshot()),
    );

    routes.get("/api/me", { config: FOR_FAMILY }, (request): MeView => {
      const { role, name, checked } = viewers.get(request) ?? NOBODY;
      return {
        role,
        ...(name === undefined ? {} : { name }),
        ...(checked ? {} : { roleUnchecked: true }),
      };
    });

    routes.get("/api/events", { config: FOR_FAMILY, websocket: true }, (socket) => {
      sockets.add(socket);
      unsubscribe ??= runtime.subscribe(broadcast);
      cancelPing ??= deps.clock.every(EVENTS_PING_MS, ping);
      socket.on("close", () => {
        release(socket);
      });
      socket.on("error", (error) => {
        routes.log.warn({ err: error }, "an events socket failed");
        release(socket);
        socket.terminate();
      });
      // Messages from the client are ignored.
      socket.on("message", () => undefined);
      socket.send(message(runtime.snapshot()));
    });

    routes.get("/api/config", { config: FOR_ADMIN }, (): ConfigView => {
      const { revision, config } = runtime.exportConfig();
      return { revision, config, yaml: stringify(config, { version: "1.1" }) };
    });

    for (const applied of [false, true]) {
      routes.post<{ Body: ApplyRequest }>(
        applied ? "/api/config" : "/api/config/preview",
        { config: FOR_ADMIN, schema: { body: SCHEMAS.apply } },
        async (request, reply): Promise<PlanView | FastifyReply> => {
          const parsed = configOf(request.body);
          if (!parsed.ok) return send(reply, parsed.failure);
          const options = optionsOf(request.body);
          const plan = applied
            ? await runtime.apply(parsed.config, options)
            : await runtime.preview(parsed.config, options);
          return planView(plan, applied, runtime.snapshot());
        },
      );
    }

    routes.post<{ Body: { on: boolean } }>(
      "/api/hold",
      { config: FOR_ADMIN, schema: { body: SCHEMAS.hold } },
      async (request, reply) => {
        await runtime.setHold(request.body.on);
        return noContent(reply);
      },
    );

    routes.post<{ Params: { id: string }; Body: { armed: boolean } }>(
      "/api/heat-networks/:id/armed",
      { config: FOR_ADMIN, schema: { params: NETWORK_PARAMS, body: SCHEMAS.heatNetworkArmed } },
      async (request, reply) => {
        await runtime.setHeatNetworkArmed(request.params.id, request.body.armed);
        return noContent(reply);
      },
    );

    routes.post<{ Body: { roomId?: string } }>(
      "/api/resync",
      { config: FOR_ADMIN, schema: { body: SCHEMAS.resync } },
      async (request, reply) => {
        await runtime.resync(request.body.roomId);
        return noContent(reply);
      },
    );

    const valveActions = {
      refresh: (id: string) => runtime.refreshValve(id),
      restore: (id: string) => runtime.restoreValve(id),
      forget: (id: string) => runtime.forgetValve(id),
      "accept-originals": (id: string) => runtime.acceptOriginals(id),
    };
    for (const [action, run] of Object.entries(valveActions)) {
      routes.post<{ Params: { id: string } }>(
        `/api/valves/:id/${action}`,
        { config: FOR_ADMIN, schema: { body: NO_FIELDS, params: VALVE_PARAMS } },
        async (request, reply) => {
          await run(request.params.id);
          return noContent(reply);
        },
      );
    }

    routes.post<{ Body: { acceptEmpty?: boolean } }>(
      "/api/originals/import",
      { config: FOR_ADMIN, schema: { body: SCHEMAS.importOriginals } },
      async (request, reply) => {
        await runtime.importOriginals(request.body.acceptEmpty ?? false);
        return noContent(reply);
      },
    );

    routes.post<{ Params: { id: string }; Body: OverrideRequest }>(
      "/api/rooms/:id/override",
      { config: FOR_FAMILY, schema: { params: ROOM_PARAMS, body: SCHEMAS.override } },
      async (request, reply) => {
        const { target, preset } = request.body;
        const parsed = endChoiceOf(request.body.end);
        if (!parsed.ok) return send(reply, parsed.failure);
        const { end } = parsed;
        // The schema lets exactly one of `target` and `preset` through.
        const command: ThermostatCommand | undefined =
          target !== undefined
            ? { kind: "set_target", celsius: target, end }
            : preset !== undefined
              ? { kind: "set_preset", preset, end }
              : undefined;
        if (command === undefined) throw new Error("the override schema let neither field through");
        await runtime.roomCommand(request.params.id, command, API_ORIGIN);
        return noContent(reply);
      },
    );

    routes.delete<{ Params: { id: string } }>(
      "/api/rooms/:id/override",
      { config: FOR_FAMILY, schema: { params: ROOM_PARAMS } },
      async (request, reply) => {
        await runtime.roomCommand(request.params.id, { kind: "resume" }, API_ORIGIN);
        return noContent(reply);
      },
    );

    routes.post<{ Params: { id: string }; Body: OffRequest }>(
      "/api/rooms/:id/off",
      { config: FOR_FAMILY, schema: { params: ROOM_PARAMS, body: SCHEMAS.off } },
      async (request, reply) => {
        const parsed = endChoiceOf(request.body.end);
        if (!parsed.ok) return send(reply, parsed.failure);
        await runtime.roomCommand(request.params.id, { kind: "off", end: parsed.end }, API_ORIGIN);
        return noContent(reply);
      },
    );

    routes.post<{ Params: { id: string } }>(
      "/api/rooms/:id/heat",
      { config: FOR_FAMILY, schema: { params: ROOM_PARAMS, body: NO_FIELDS } },
      async (request, reply) => {
        await runtime.roomCommand(request.params.id, { kind: "heat" }, API_ORIGIN);
        return noContent(reply);
      },
    );

    routes.post<{ Params: { id: string }; Body: RoomChoiceRequest }>(
      "/api/rooms/:id/choice",
      { config: FOR_FAMILY, schema: { params: ROOM_PARAMS, body: ROOM_CHOICE } },
      async (request, reply) => {
        await runtime.roomChoice(request.params.id, roomChoiceOf(request.body));
        return noContent(reply);
      },
    );

    routes.post<{ Body: HouseChildLockRequest }>(
      "/api/house/child-lock",
      { config: FOR_FAMILY, schema: { body: SCHEMAS.childLock } },
      async (request, reply) => {
        await runtime.houseChildLock(request.body.policy);
        return noContent(reply);
      },
    );

    // The `stop_writing` button (R1): a hold anyone may start; only an admin may end it.
    routes.post(
      "/api/stop-writing",
      { config: FOR_FAMILY, schema: { body: NO_FIELDS } },
      async (_request, reply) => {
        await runtime.setHold(true);
        return noContent(reply);
      },
    );

    routes.get<{ Querystring: EntitiesQuery }>(
      "/api/ha/entities",
      { config: FOR_ADMIN, schema: { querystring: ENTITIES_QUERY } },
      (request): EntitiesView => {
        const { domain, device_class: classes } = request.query;
        return {
          entities: runtime.entities({ domain, deviceClass: classes?.split(",") }),
        };
      },
    );

    routes.get("/api/ha/areas", { config: FOR_ADMIN }, (): AreasView => ({
      areas: runtime.areas(),
    }));

    routes.get("/api/ha/notify-services", { config: FOR_ADMIN }, (): NotifyServicesView => ({
      services: runtime.notifyServices(),
    }));

    routes.post<{ Body: AddRoomRequest }>(
      "/api/rooms",
      { config: FOR_ADMIN, schema: { body: SCHEMAS.addRoom } },
      async (request, reply) => {
        const body = request.body;
        // The schema lets exactly one of `areaId` and `name` through.
        const target = body.areaId !== undefined ? { areaId: body.areaId } : { name: body.name };
        await runtime.addRoom(target, body.valveId);
        return noContent(reply);
      },
    );

    routes.post<{ Params: { id: string }; Body: AddValveRequest }>(
      "/api/rooms/:id/valves",
      { config: FOR_ADMIN, schema: { params: ROOM_PARAMS, body: SCHEMAS.addValve } },
      async (request, reply) => {
        await runtime.addValve(request.params.id, request.body.valveId);
        return noContent(reply);
      },
    );

    routes.post<{ Body: { season: SeasonChoice } }>(
      "/api/season",
      { config: FOR_FAMILY, schema: { body: SCHEMAS.season } },
      async (request, reply) => {
        await runtime.seasonCommand(request.body.season);
        return noContent(reply);
      },
    );

    routes.post<{ Body: HouseModeRequest }>(
      "/api/house/mode",
      { config: FOR_FAMILY, schema: { body: SCHEMAS.houseMode } },
      async (request, reply) => {
        const { mode, until } = request.body;
        await runtime.houseModeCommand(mode, until);
        return noContent(reply);
      },
    );

    routes.post<{ Body: VacationRequest }>(
      "/api/house/vacation",
      { config: FOR_FAMILY, schema: { body: SCHEMAS.vacation } },
      async (request, reply) => {
        const from = instantOf(request.body.from);
        const until = instantOf(request.body.until);
        if (from === undefined || until === undefined) {
          return send(
            reply,
            failure(400, "body_invalid", "from and until must be ISO instants", {
              issues: [
                ...(from === undefined ? [{ path: "from", message: "is not an instant" }] : []),
                ...(until === undefined ? [{ path: "until", message: "is not an instant" }] : []),
              ],
            }),
          );
        }
        await runtime.vacationCommand({ from, until });
        return noContent(reply);
      },
    );

    routes.delete("/api/house/vacation", { config: FOR_FAMILY }, async (_request, reply) => {
      await runtime.vacationCommand(undefined);
      return noContent(reply);
    });

    routes.post<{ Body: IgnoreEventRequest }>(
      "/api/house/vacation/event/ignore",
      { config: FOR_FAMILY, schema: { body: SCHEMAS.ignoreEvent } },
      async (request, reply) => {
        await runtime.ignoreEventCommand(request.body);
        return noContent(reply);
      },
    );

    routes.post("/api/thermostats/reset", { config: FOR_ADMIN }, async (_request, reply) => {
      await runtime.resetThermostats();
      return noContent(reply);
    });

    routes.get("/api/diagnostics", { config: FOR_ADMIN }, () => runtime.diagnostics());

    registered();
  });

  app.addHook("onClose", (_instance, done) => {
    for (const socket of [...sockets]) closeSocket(socket, CLOSE_GOING_AWAY);
    done();
  });

  return app;
}

/** Listens on the loopback address and returns the port it got; port 0 asks for a free one. */
export async function startApi(app: FastifyInstance, port: number): Promise<number> {
  try {
    await app.listen({ host: API_HOST, port });
  } catch (error) {
    await app.close();
    throw error;
  }
  return (app.server.address() as AddressInfo).port;
}

import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { ChangeRefused, ConfigError, EMPTY_CONFIG, FRESH_STORED } from "@heatmaster/core";
import type { ApiError, ChangePlan, EventMessage, PlanView, StateView } from "@heatmaster/core";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { parse } from "yaml";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { startFakeZ2m, type FakeZ2m } from "../test/fake-z2m.ts";
import { createManualClock, type ManualClock } from "../test/manual-clock.ts";
import { createStubHaLink } from "../test/stub-ha-link.ts";
import {
  EVENTS_BUFFER_LIMIT,
  EVENTS_PING_MS,
  buildApi,
  startApi,
  toApiError,
  type ApiDeps,
  type ApiRuntime,
} from "./api.ts";
import { HeatmasterError } from "./errors.ts";
import { createMqttClient } from "./mqtt.ts";
import { createRoleResolver, type RoleResolver, type Viewer } from "./roles.ts";
import { API_HOST } from "./options.ts";
import { createRuntime, type DeviceSnapshot, type Snapshot } from "./runtime.ts";
import {
  createConfigStore,
  createLedgerStore,
  createPacingStore,
  createThermostatStore,
} from "./stores.ts";
import { stateView } from "./views.ts";
import { buildTransports } from "./z2m.ts";

// ---- stubs ---------------------------------------------------------------------------------------

const VALVE = "z2m:0x00124b0012345678";

function snapshotOf(over: Partial<Snapshot> = {}): Snapshot {
  return {
    revision: 2,
    configState: "ok",
    house: "live",
    houseFrozenReason: undefined,
    ledgerReadable: true,
    originalsCopyRecords: 0,
    held: false,
    language: "en",
    timeZone: "Europe/Amsterdam",
    tickedAt: 1,
    rooms: [],
    unusedEntries: [],
    haChanges: [],
    problems: [],
    memberships: {},
    stranded: [],
    devices: [],
    unassigned: [],
    pending: [],
    sensors: [],
    contacts: [],
    links: { z2m: true },
    transportFaults: {},
    areaNames: {},
    entityNames: {},
    schedules: [],
    defaultScheduleId: undefined,
    presets: undefined,
    seasonsAndModes: undefined,
    settingNames: {},
    season: undefined,
    houseMode: undefined,
    childLock: undefined,
    heat: undefined,
    ...over,
  };
}

function planOf(revision = 3): ChangePlan {
  return {
    stored: {
      ...FRESH_STORED,
      config: { ...EMPTY_CONFIG, settings: { ...EMPTY_CONFIG.settings, holdWrites: true } },
      revision,
    },
    effects: [],
    joining: [],
    pending: [],
    writes: [],
  };
}

const DOCUMENT = { settings: { timezone: "Europe/Amsterdam" }, rooms: {} };

const ADMIN: Viewer = { role: "admin", name: undefined, checked: true };
const FAMILY: Viewer = { role: "family", name: undefined, checked: true };

/** The real resolver, with Home Assistant listing these users' groups. */
function resolverListing(users: Readonly<Record<string, readonly string[]>>): RoleResolver {
  return createRoleResolver((userId) => Promise.resolve(users[userId]), createManualClock(0));
}

/** A resolver that answers the same viewer for every request. */
function rolesOf(viewer: Viewer): RoleResolver {
  return { viewer: () => Promise.resolve(viewer), linkBack: () => undefined };
}

type Stub = Readonly<{
  runtime: ApiRuntime;
  calls: () => string[];
  snapshot: ReturnType<typeof vi.fn<ApiRuntime["snapshot"]>>;
  subscribe: ReturnType<typeof vi.fn<ApiRuntime["subscribe"]>>;
  unsubscribe: ReturnType<typeof vi.fn<() => void>>;
  listeners: ((snapshot: Snapshot) => void)[];
  apply: ReturnType<typeof vi.fn<ApiRuntime["apply"]>>;
  preview: ReturnType<typeof vi.fn<ApiRuntime["preview"]>>;
  exportConfig: ReturnType<typeof vi.fn<ApiRuntime["exportConfig"]>>;
  resync: ReturnType<typeof vi.fn<ApiRuntime["resync"]>>;
  refreshValve: ReturnType<typeof vi.fn<ApiRuntime["refreshValve"]>>;
  restoreValve: ReturnType<typeof vi.fn<ApiRuntime["restoreValve"]>>;
  forgetValve: ReturnType<typeof vi.fn<ApiRuntime["forgetValve"]>>;
  importOriginals: ReturnType<typeof vi.fn<ApiRuntime["importOriginals"]>>;
  setHold: ReturnType<typeof vi.fn<ApiRuntime["setHold"]>>;
  setHeatNetworkArmed: ReturnType<typeof vi.fn<ApiRuntime["setHeatNetworkArmed"]>>;
  acceptOriginals: ReturnType<typeof vi.fn<ApiRuntime["acceptOriginals"]>>;
  diagnostics: ReturnType<typeof vi.fn<ApiRuntime["diagnostics"]>>;
  roomCommand: ReturnType<typeof vi.fn<ApiRuntime["roomCommand"]>>;
  resetThermostats: ReturnType<typeof vi.fn<ApiRuntime["resetThermostats"]>>;
  seasonCommand: ReturnType<typeof vi.fn<ApiRuntime["seasonCommand"]>>;
  houseModeCommand: ReturnType<typeof vi.fn<ApiRuntime["houseModeCommand"]>>;
  vacationCommand: ReturnType<typeof vi.fn<ApiRuntime["vacationCommand"]>>;
  ignoreEventCommand: ReturnType<typeof vi.fn<ApiRuntime["ignoreEventCommand"]>>;
  roomChoice: ReturnType<typeof vi.fn<ApiRuntime["roomChoice"]>>;
  houseChildLock: ReturnType<typeof vi.fn<ApiRuntime["houseChildLock"]>>;
  entities: ReturnType<typeof vi.fn<ApiRuntime["entities"]>>;
  areas: ReturnType<typeof vi.fn<ApiRuntime["areas"]>>;
  notifyServices: ReturnType<typeof vi.fn<ApiRuntime["notifyServices"]>>;
  addRoom: ReturnType<typeof vi.fn<ApiRuntime["addRoom"]>>;
  addValve: ReturnType<typeof vi.fn<ApiRuntime["addValve"]>>;
}>;

function stub(): Stub {
  const listeners: ((snapshot: Snapshot) => void)[] = [];
  const unsubscribe = vi.fn<() => void>();
  const snapshot = vi.fn<ApiRuntime["snapshot"]>(() => snapshotOf());
  const subscribe = vi.fn<ApiRuntime["subscribe"]>((listener) => {
    listeners.push(listener);
    return unsubscribe;
  });
  const apply = vi.fn<ApiRuntime["apply"]>(() => Promise.resolve(planOf()));
  const preview = vi.fn<ApiRuntime["preview"]>(() => Promise.resolve(planOf()));
  const exportConfig = vi.fn<ApiRuntime["exportConfig"]>(() => ({
    revision: 2,
    config: DOCUMENT,
  }));
  const resync = vi.fn<ApiRuntime["resync"]>(() => Promise.resolve());
  const refreshValve = vi.fn<ApiRuntime["refreshValve"]>(() => Promise.resolve());
  const restoreValve = vi.fn<ApiRuntime["restoreValve"]>(() => Promise.resolve());
  const forgetValve = vi.fn<ApiRuntime["forgetValve"]>(() => Promise.resolve());
  const importOriginals = vi.fn<ApiRuntime["importOriginals"]>(() => Promise.resolve());
  const setHold = vi.fn<ApiRuntime["setHold"]>(() => Promise.resolve());
  const setHeatNetworkArmed = vi.fn<ApiRuntime["setHeatNetworkArmed"]>(() => Promise.resolve());
  const acceptOriginals = vi.fn<ApiRuntime["acceptOriginals"]>(() => Promise.resolve());
  const diagnostics = vi.fn<ApiRuntime["diagnostics"]>(() => ({ devices: { a: 1 } }));
  const roomCommand = vi.fn<ApiRuntime["roomCommand"]>(() => Promise.resolve());
  const resetThermostats = vi.fn<ApiRuntime["resetThermostats"]>(() => Promise.resolve());
  const seasonCommand = vi.fn<ApiRuntime["seasonCommand"]>(() => Promise.resolve());
  const houseModeCommand = vi.fn<ApiRuntime["houseModeCommand"]>(() => Promise.resolve());
  const vacationCommand = vi.fn<ApiRuntime["vacationCommand"]>(() => Promise.resolve());
  const ignoreEventCommand = vi.fn<ApiRuntime["ignoreEventCommand"]>(() => Promise.resolve());
  const roomChoice = vi.fn<ApiRuntime["roomChoice"]>(() => Promise.resolve());
  const houseChildLock = vi.fn<ApiRuntime["houseChildLock"]>(() => Promise.resolve());
  const entities = vi.fn<ApiRuntime["entities"]>(() => []);
  const areas = vi.fn<ApiRuntime["areas"]>(() => []);
  const notifyServices = vi.fn<ApiRuntime["notifyServices"]>(() => []);
  const addRoom = vi.fn<ApiRuntime["addRoom"]>(() => Promise.resolve());
  const addValve = vi.fn<ApiRuntime["addValve"]>(() => Promise.resolve());
  const all = {
    snapshot,
    subscribe,
    apply,
    preview,
    exportConfig,
    resync,
    refreshValve,
    restoreValve,
    forgetValve,
    importOriginals,
    setHold,
    setHeatNetworkArmed,
    acceptOriginals,
    diagnostics,
    roomCommand,
    resetThermostats,
    seasonCommand,
    houseModeCommand,
    vacationCommand,
    ignoreEventCommand,
    roomChoice,
    houseChildLock,
    entities,
    areas,
    notifyServices,
    addRoom,
    addValve,
  };
  return {
    runtime: all,
    calls: () =>
      Object.entries(all)
        .filter(([, mock]) => mock.mock.calls.length > 0)
        .map(([name]) => name),
    unsubscribe,
    listeners,
    ...all,
  };
}

const apps: FastifyInstance[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const app of apps.splice(0)) await app.close();
});

type Rig = Readonly<{
  app: FastifyInstance;
  stub: Stub;
  clock: ManualClock;
  deps: { ready: boolean; fault: string | undefined };
}>;

async function rig(
  over: {
    ready?: boolean;
    fault?: string | undefined;
    stub?: Stub;
    viewer?: Viewer;
    roles?: RoleResolver;
  } = {},
): Promise<Rig> {
  const stubbed = over.stub ?? stub();
  const clock = createManualClock(0);
  const state = { ready: over.ready ?? true, fault: over.fault };
  const deps: ApiDeps = {
    runtime: stubbed.runtime,
    ready: () => state.ready,
    mqttFault: () => state.fault,
    version: "9.9.9",
    roles: over.roles ?? rolesOf(over.viewer ?? ADMIN),
    clock,
  };
  const app = buildApi(deps);
  apps.push(app);
  await app.ready();
  return { app, stub: stubbed, clock, deps: state };
}

async function post(app: FastifyInstance, url: string, body: unknown, headers = {}) {
  const response = await app.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json", ...headers },
    payload: typeof body === "string" ? body : JSON.stringify(body),
  });
  return response;
}

function errorOf(response: { json(): unknown }): ApiError {
  return response.json() as ApiError;
}

function rawText(data: unknown): string {
  return Buffer.isBuffer(data) ? data.toString("utf8") : "";
}

interface Seen {
  socket: WebSocket;
  messages: EventMessage[];
  closed: () => number | undefined;
}

/** The revision a state message shows; undefined for a ping or no message. */
function revisionOf(message: EventMessage | undefined): number | undefined {
  return message?.type === "state" ? message.state.revision : undefined;
}

/** Connects a socket. The listeners are attached at creation, so the first message is not missed. */
async function connect(app: FastifyInstance): Promise<Seen> {
  const messages: EventMessage[] = [];
  let code: number | undefined;
  const socket = await app.injectWS("/api/events", undefined, {
    onInit(ws) {
      ws.on("message", (data) => {
        messages.push(JSON.parse(rawText(data)) as EventMessage);
      });
      ws.on("close", (closeCode) => {
        code = closeCode;
      });
    },
  });
  sockets.push(socket);
  return { socket, messages, closed: () => code };
}

// ---- the tests -----------------------------------------------------------------------------------

describe("api", () => {
  describe("startApi", () => {
    describe("Always", () => {
      it("the server's address is 127.0.0.1, family IPv4", async () => {
        const { app } = await rig();
        await startApi(app, 0);
        expect(app.server.address()).toMatchObject({ address: "127.0.0.1", family: "IPv4" });
      });

      it("the returned port is the one it listens on", async () => {
        const { app } = await rig();
        const port = await startApi(app, 0);
        expect(port).toBeGreaterThan(0);
        expect((app.server.address() as net.AddressInfo).port).toBe(port);
        const response = await fetch(`http://127.0.0.1:${String(port)}/api/state`);
        expect(response.status).toBe(200);
      });

      const other = Object.values(os.networkInterfaces())
        .flat()
        .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
      it.skipIf(other === undefined)(
        "a connection to another address of this machine on that port is refused",
        async () => {
          const { app } = await rig();
          const port = await startApi(app, 0);
          const connected = await new Promise<boolean>((resolve) => {
            const socket = net.connect({ port, host: other });
            socket.once("connect", () => {
              socket.destroy();
              resolve(true);
            });
            socket.once("error", () => {
              resolve(false);
            });
          });
          expect(connected).toBe(false);
        },
      );
    });

    describe("With a port that is already in use", () => {
      it("the promise rejects and nothing is left listening", async () => {
        const taken = net.createServer();
        await new Promise<void>((resolve) => taken.listen(0, API_HOST, resolve));
        const { port } = taken.address() as net.AddressInfo;
        try {
          const { app } = await rig();
          await expect(startApi(app, port)).rejects.toThrow();
          expect(app.server.listening).toBe(false);
        } finally {
          await new Promise<void>((resolve) =>
            taken.close(() => {
              resolve();
            }),
          );
        }
      });
    });
  });

  describe("every route", () => {
    describe("While deps.ready() is false", () => {
      it("GET /api/state, POST /api/config and the socket upgrade answer 503 with code not_ready", async () => {
        const { app } = await rig({ ready: false });
        const state = await app.inject({ method: "GET", url: "/api/state" });
        const config = await post(app, "/api/config", { config: DOCUMENT });
        const upgrade = await app.inject({
          method: "GET",
          url: "/api/events",
          headers: { connection: "upgrade", upgrade: "websocket" },
        });
        for (const response of [state, config, upgrade]) {
          expect(response.statusCode).toBe(503);
          expect(errorOf(response)).toMatchObject({ code: "not_ready", data: {} });
        }
      });

      it("a real socket upgrade is refused with 503", async () => {
        const { app } = await rig({ ready: false });
        await expect(app.injectWS("/api/events")).rejects.toThrow(/503/);
      });

      it("no runtime method is called", async () => {
        const { app, stub: runtime } = await rig({ ready: false });
        await app.inject({ method: "GET", url: "/api/state" });
        await post(app, "/api/config", { config: DOCUMENT });
        await app.inject({ method: "GET", url: "/api/health" });
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("Always", () => {
      it("the answer carries Cache-Control: no-store", async () => {
        const { app } = await rig();
        const answers = [
          await app.inject({ method: "GET", url: "/api/state" }),
          await app.inject({ method: "GET", url: "/api/nothing" }),
          await post(app, "/api/hold", { on: "yes" }),
          await post(app, "/api/hold", { on: true }),
        ];
        for (const answer of answers) expect(answer.headers["cache-control"]).toBe("no-store");
      });
    });

    describe("With a path that has no route", () => {
      it("answers 404 with code not_found", async () => {
        const { app } = await rig();
        const response = await app.inject({ method: "GET", url: "/api/nothing" });
        expect(response.statusCode).toBe(404);
        expect(errorOf(response)).toMatchObject({ code: "not_found", data: {} });
      });
    });

    describe("With a POST whose content type is text/plain", () => {
      it("answers 400 with code body_invalid and calls no runtime method", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/hold", '{"on":true}', {
          "content-type": "text/plain",
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With a POST body that is not JSON", () => {
      it("answers 400 with code body_invalid", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/hold", "{not json");
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
      });
    });

    describe("With a POST body holding an unknown field or a field of the wrong type", () => {
      it("answers 400 with code body_invalid and data.issues names the field", async () => {
        const { app, stub: runtime } = await rig();
        const unknown = await post(app, "/api/hold", { on: true, extra: 1 });
        const wrong = await post(app, "/api/hold", { on: "yes" });
        expect(unknown.statusCode).toBe(400);
        expect(errorOf(unknown).code).toBe("body_invalid");
        expect(errorOf(unknown).data.issues).toContainEqual(
          expect.objectContaining({ path: "extra" }),
        );
        expect(errorOf(wrong).data.issues).toContainEqual(expect.objectContaining({ path: "on" }));
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With a runtime method that throws an error without a code", () => {
      it("answers 500 with code internal", async () => {
        const { app, stub: runtime } = await rig();
        runtime.setHold.mockRejectedValue(new Error("disk /secret/path exploded"));
        const response = await post(app, "/api/hold", { on: true });
        expect(response.statusCode).toBe(500);
        expect(errorOf(response)).toMatchObject({ code: "internal", data: {} });
      });

      it("the body holds neither the error's text nor a stack", async () => {
        const { app, stub: runtime } = await rig();
        runtime.setHold.mockRejectedValue(new Error("disk /secret/path exploded"));
        const response = await post(app, "/api/hold", { on: true });
        expect(response.body).not.toContain("secret");
        expect(response.body).not.toContain("exploded");
        expect(response.body).not.toContain(" at ");
      });
    });

    describe('With a runtime method that throws a Node error with code "ENOENT"', () => {
      it("answers 500 with code internal", async () => {
        const { app, stub: runtime } = await rig();
        runtime.setHold.mockRejectedValue(
          Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }),
        );
        const response = await post(app, "/api/hold", { on: true });
        expect(response.statusCode).toBe(500);
        expect(errorOf(response).code).toBe("internal");
      });
    });

    describe("With a runtime method that failed for the disk", () => {
      it.each(["ENOSPC", "EDQUOT", "EROFS", "EIO", "EACCES", "EPERM"])(
        "answers 500 with code io_failed, and holds no path (%s)",
        async (code) => {
          const { app, stub: runtime } = await rig();
          runtime.setHold.mockRejectedValue(
            Object.assign(new Error(`${code}: open '/data/config.json.tmp'`), { code }),
          );
          const response = await post(app, "/api/hold", { on: true });
          expect(response.statusCode).toBe(500);
          expect(errorOf(response)).toMatchObject({ code: "io_failed", data: {} });
          expect(response.body).not.toContain("config.json");
        },
      );
    });

    describe("With a body over Fastify's 1 MiB limit", () => {
      it("answers 413 with code body_too_large", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/config", { yaml: "x".repeat(1024 * 1024 + 1) });
        expect(response.statusCode).toBe(413);
        expect(errorOf(response).code).toBe("body_too_large");
      });
    });

    describe("With a path whose percent-encoding is bad", () => {
      it("answers 400 with code body_invalid and no-store, and calls no runtime method", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/valves/%E0/refresh", {});
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With a path parameter over 200 characters", () => {
      it("answers 404 with code not_found and no-store, and calls no runtime method", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, `/api/valves/${"a".repeat(250)}/refresh`, {});
        expect(response.statusCode).toBe(404);
        expect(errorOf(response)).toMatchObject({ code: "not_found", data: {} });
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With an empty valve id", () => {
      it("answers 400 with code body_invalid and calls no runtime method", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/valves//refresh", {});
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With a POST that has no body at all", () => {
      it("answers 400 with code body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await app.inject({ method: "POST", url: "/api/hold" });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.calls()).toEqual([]);
      });
    });
  });

  describe("route roles", () => {
    describe("With every registered route", () => {
      it("declares a role (the build throws for one without)", async () => {
        const app = buildApi({
          runtime: stub().runtime,
          ready: () => true,
          mqttFault: () => undefined,
          version: "t",
          roles: rolesOf(ADMIN),
          clock: createManualClock(0),
        });
        apps.push(app);
        const seen: { route: string; role: unknown }[] = [];
        app.addHook("onRoute", (route) => {
          seen.push({ route: `${String(route.method)} ${route.url}`, role: route.config?.role });
        });
        await app.ready();
        expect(seen.length).toBeGreaterThan(20);
        for (const { route, role } of seen) expect(["admin", "family"], route).toContain(role);

        const bare = buildApi({
          runtime: stub().runtime,
          ready: () => true,
          mqttFault: () => undefined,
          version: "t",
          roles: rolesOf(ADMIN),
          clock: createManualClock(0),
        });
        // The API's own plugin takes a callback; a throw from its body escapes avvio as an uncaught
        // exception (the process ends at start), which a test cannot await. An async plugin hands
        // the same onRoute throw to ready() instead.
        // eslint-disable-next-line @typescript-eslint/require-await -- an async plugin hands its throw to ready()
        void bare.register(async (routes) => {
          routes.get("/api/without-role", () => "x");
        });
        await expect(bare.ready()).rejects.toThrow(/role/);
      });
    });
  });

  describe("GET /api/me", () => {
    describe("With an admin viewer", () => {
      it("answers { role: admin, name }", async () => {
        const { app } = await rig({
          roles: resolverListing({ u1: ["system-users", "system-admin"] }),
        });
        const response = await app.inject({
          method: "GET",
          url: "/api/me",
          headers: {
            "x-heatmaster-listener": "ingress",
            "x-remote-user-id": "u1",
            "x-remote-user-name": "ann",
            "x-remote-user-display-name": "Ann",
          },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ role: "admin", name: "Ann" });
      });
    });

    describe("With a forged X-Remote-User-Groups: system-admin and Home Assistant listing the user without it", () => {
      it("answers { role: family, name }", async () => {
        const { app } = await rig({ roles: resolverListing({ u1: ["system-users"] }) });
        const response = await app.inject({
          method: "GET",
          url: "/api/me",
          headers: {
            "x-heatmaster-listener": "ingress",
            "x-remote-user-id": "u1",
            "x-remote-user-display-name": "Ann",
            "x-remote-user-groups": "system-admin",
          },
        });
        expect(response.json()).toEqual({ role: "family", name: "Ann" });
      });
    });

    describe("With a display name the Supervisor sent as UTF-8", () => {
      it("answers the name decoded", async () => {
        const { app } = await rig({ roles: createRoleResolver(undefined, createManualClock(0)) });
        const response = await app.inject({
          method: "GET",
          url: "/api/me",
          headers: {
            "x-heatmaster-listener": "ingress",
            "x-remote-user-id": "u1",
            "x-remote-user-display-name": Buffer.from("Игорь", "utf8").toString("latin1"),
            "x-remote-user-groups": "system-users",
          },
        });
        expect(response.json()).toEqual({ role: "family", name: "Игорь" });
      });
    });

    describe("With a role that could not be checked", () => {
      const asAnn = {
        "x-heatmaster-listener": "ingress",
        "x-remote-user-id": "u1",
        "x-remote-user-display-name": "Ann",
      };

      it("says roleUnchecked", async () => {
        const { app } = await rig({
          roles: createRoleResolver(() => Promise.resolve(undefined), createManualClock(0)),
        });
        const response = await app.inject({ method: "GET", url: "/api/me", headers: asAnn });
        expect(response.json()).toEqual({ role: "family", name: "Ann", roleUnchecked: true });
      });

      it("an admin route still answers 403 admin_only, and says that the role is not checked", async () => {
        const { app, stub: runtime } = await rig({
          roles: createRoleResolver(() => Promise.resolve(undefined), createManualClock(0)),
        });
        const response = await post(app, "/api/hold", { on: true }, asAnn);
        expect(response.statusCode).toBe(403);
        expect(errorOf(response)).toMatchObject({
          code: "admin_only",
          data: { code: "role_unchecked" },
        });
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With the password listener", () => {
      it("answers { role: admin } with no name", async () => {
        const { app } = await rig({ roles: createRoleResolver(undefined, createManualClock(0)) });
        const response = await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { "x-heatmaster-listener": "password", "x-remote-user-display-name": "Mallory" },
        });
        expect(response.json()).toEqual({ role: "admin" });
      });
    });
  });

  describe("an admin route", () => {
    describe("With a family viewer", () => {
      it("answers 403 admin_only and calls no runtime method", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, "/api/hold", { on: true });
        expect(response.statusCode).toBe(403);
        expect(errorOf(response)).toMatchObject({ code: "admin_only", data: {} });
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With an admin viewer", () => {
      it("passes (guard)", async () => {
        const { app, stub: runtime } = await rig({ viewer: ADMIN });
        const response = await post(app, "/api/hold", { on: true });
        expect(response.statusCode).toBe(204);
        expect(runtime.setHold).toHaveBeenCalledWith(true);
      });
    });
  });

  describe("a family route", () => {
    describe("With a family viewer", () => {
      it("passes", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, "/api/season", { season: "summer" });
        expect(response.statusCode).toBe(204);
        expect(runtime.seasonCommand).toHaveBeenCalledWith("summer");
      });
    });
  });

  describe("the role table", () => {
    /** R1's routes and the family's reads: [method, route, a request that is otherwise valid]. */
    const FAMILY_ROUTES: readonly (readonly [string, string, string, unknown])[] = [
      ["GET", "/api/state", "/api/state", undefined],
      ["GET", "/api/events", "/api/events", undefined],
      ["GET", "/api/health", "/api/health", undefined],
      ["GET", "/api/me", "/api/me", undefined],
      ["POST", "/api/rooms/:id/override", "/api/rooms/living/override", { target: 21 }],
      ["DELETE", "/api/rooms/:id/override", "/api/rooms/living/override", undefined],
      ["POST", "/api/rooms/:id/off", "/api/rooms/living/off", {}],
      ["POST", "/api/season", "/api/season", { season: "summer" }],
      ["POST", "/api/house/mode", "/api/house/mode", { mode: "away" }],
      [
        "POST",
        "/api/house/vacation",
        "/api/house/vacation",
        { from: "2026-12-20T00:00:00Z", until: "2026-12-27T00:00:00Z" },
      ],
      ["DELETE", "/api/house/vacation", "/api/house/vacation", undefined],
      [
        "POST",
        "/api/house/vacation/event/ignore",
        "/api/house/vacation/event/ignore",
        { title: "Vacation", from: 0 },
      ],
      ["POST", "/api/rooms/:id/heat", "/api/rooms/living/heat", {}],
      [
        "POST",
        "/api/rooms/:id/choice",
        "/api/rooms/living/choice",
        { kind: "schedule", scheduleId: "work" },
      ],
      ["POST", "/api/house/child-lock", "/api/house/child-lock", { policy: "always" }],
      ["POST", "/api/stop-writing", "/api/stop-writing", {}],
    ];
    /** The admin routes the panel's room setup and pickers use. */
    const PANEL_ADMIN_ROUTES: readonly (readonly [string, string])[] = [
      ["GET", "/api/ha/entities"],
      ["GET", "/api/ha/areas"],
      ["GET", "/api/ha/notify-services"],
      ["POST", "/api/rooms"],
      ["POST", "/api/rooms/:id/valves"],
    ];
    const familyRoutes = new Set(FAMILY_ROUTES.map(([method, route]) => `${method} ${route}`));

    /** Every method and route the API registers, HEAD included. */
    async function registered(): Promise<(readonly [string, string])[]> {
      const app = buildApi({
        runtime: stub().runtime,
        ready: () => true,
        mqttFault: () => undefined,
        version: "t",
        roles: rolesOf(ADMIN),
        clock: createManualClock(0),
      });
      apps.push(app);
      const found: (readonly [string, string])[] = [];
      app.addHook("onRoute", (route) => {
        const methods = Array.isArray(route.method) ? route.method : [route.method];
        for (const method of methods) found.push([method, route.url]);
      });
      await app.ready();
      return found;
    }

    describe("For each route in the R1 list and GET state, events, health, me", () => {
      it("allows family", async () => {
        for (const [method, route, url, body] of FAMILY_ROUTES) {
          const { app } = await rig({ viewer: FAMILY });
          if (route === "/api/events") {
            const socket = await app.injectWS(url);
            sockets.push(socket);
            continue;
          }
          const response =
            body === undefined
              ? await app.inject({ method: method as "GET" | "DELETE", url })
              : await post(app, url, body);
          expect(response.statusCode, `${method} ${route}`).toBeLessThan(300);
        }
      });
    });

    describe("For every other route", () => {
      it("answers admin_only to family", async () => {
        const others = (await registered()).filter(
          ([method, route]) => !familyRoutes.has(`${method === "HEAD" ? "GET" : method} ${route}`),
        );
        expect(others.length).toBeGreaterThan(10);
        for (const [method, route] of PANEL_ADMIN_ROUTES) {
          expect(others, `${method} ${route}`).toContainEqual([method, route]);
        }
        for (const [method, route] of others) {
          const { app, stub: runtime } = await rig({ viewer: FAMILY });
          const url = route.replaceAll(":id", "x");
          const response =
            method === "GET" || method === "HEAD"
              ? await app.inject({ method, url })
              : await app.inject({
                  method: method as "POST" | "DELETE",
                  url,
                  headers: { "content-type": "application/json" },
                  payload: "{}",
                });
          expect(response.statusCode, `${method} ${route}`).toBe(403);
          if (method !== "HEAD") {
            expect(errorOf(response), `${method} ${route}`).toMatchObject({ code: "admin_only" });
          }
          expect(runtime.calls(), `${method} ${route}`).toEqual([]);
        }
      });
    });
  });

  describe("GET /api/health", () => {
    describe("While ready", () => {
      it("answers 200 with status ok and the version", async () => {
        const { app } = await rig();
        const response = await app.inject({ method: "GET", url: "/api/health" });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status: "ok", version: "9.9.9" });
      });
    });

    describe("While not ready", () => {
      it("answers 503 with code not_ready", async () => {
        const { app } = await rig({ ready: false });
        const response = await app.inject({ method: "GET", url: "/api/health" });
        expect(response.statusCode).toBe(503);
        expect(errorOf(response).code).toBe("not_ready");
      });
    });

    describe('While ready and mqttFault returns "another_instance"', () => {
      it('answers 503 with code mqtt_fault and data.reason "another_instance"', async () => {
        const { app } = await rig({ fault: "another_instance" });
        const response = await app.inject({ method: "GET", url: "/api/health" });
        expect(response.statusCode).toBe(503);
        expect(errorOf(response)).toMatchObject({
          code: "mqtt_fault",
          data: { reason: "another_instance" },
        });
      });

      it("GET /api/state still answers 200", async () => {
        const { app } = await rig({ fault: "another_instance" });
        expect((await app.inject({ method: "GET", url: "/api/state" })).statusCode).toBe(200);
      });
    });

    describe("While ready and mqttFault returns undefined", () => {
      it("answers 200", async () => {
        const { app } = await rig({ fault: undefined });
        expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
      });
    });
  });

  describe("GET /api/state", () => {
    describe("Always", () => {
      it("answers stateView of the runtime's snapshot", async () => {
        const { app, stub: runtime } = await rig();
        const snapshot = snapshotOf({
          devices: [
            {
              deviceId: VALVE,
              transport: "z2m",
              name: "hall",
              modelId: "TRVZB",
              manufacturer: undefined,
              firmware: undefined,
              supported: true,
              membership: undefined,
              liveness: "unknown",
              observed: false,
              heardAt: undefined,
              sensorSource: undefined,
            } satisfies DeviceSnapshot,
          ],
        });
        runtime.snapshot.mockReturnValue(snapshot);
        const response = await app.inject({ method: "GET", url: "/api/state" });
        expect(response.json<StateView>()).toEqual(JSON.parse(JSON.stringify(stateView(snapshot))));
      });
    });
  });

  describe("GET /api/config", () => {
    describe("With a stored config", () => {
      const config = {
        settings: { timezone: "Europe/Amsterdam", hold_writes: false },
        rooms: { living: { sensors: [{ ref: "ha:sensor.living" }] } },
      };

      it("answers the revision, the document and its YAML text", async () => {
        const { app, stub: runtime } = await rig();
        runtime.exportConfig.mockReturnValue({ revision: 5, config });
        const body = (await app.inject({ method: "GET", url: "/api/config" })).json<{
          revision: number;
          config: unknown;
          yaml: string;
        }>();
        expect(body.revision).toBe(5);
        expect(body.config).toEqual(config);
        expect(typeof body.yaml).toBe("string");
      });

      it("parsing the YAML text gives the document", async () => {
        const { app, stub: runtime } = await rig();
        runtime.exportConfig.mockReturnValue({ revision: 5, config });
        const body = (await app.inject({ method: "GET", url: "/api/config" })).json<{
          yaml: string;
        }>();
        expect(parse(body.yaml, { version: "1.2", schema: "core" })).toEqual(config);
      });

      it("no key named releasing appears anywhere in the answer", async () => {
        const { app, stub: runtime } = await rig();
        // A runtime that leaked its stored shape would carry `releasing` next to the document.
        runtime.exportConfig.mockReturnValue({ revision: 5, config, releasing: {} } as never);
        const response = await app.inject({ method: "GET", url: "/api/config" });
        expect(response.body).not.toContain("releasing");
      });
    });

    describe("With set point times in the document", () => {
      it('the times read back from the YAML text are still text such as "06:30"', async () => {
        const { app, stub: runtime } = await rig();
        const config = {
          schedules: [{ week: [{ days: ["mon"], temperature: { "06:30": 20 } }] }],
        };
        runtime.exportConfig.mockReturnValue({ revision: 1, config });
        const body = (await app.inject({ method: "GET", url: "/api/config" })).json<{
          yaml: string;
        }>();
        const back = parse(body.yaml, { version: "1.2", schema: "core" }) as typeof config;
        expect(Object.keys(back.schedules[0]?.week[0]?.temperature ?? {})).toEqual(["06:30"]);
      });
    });

    describe("With a 21:00 set point and a room on the schedule off", () => {
      const config = {
        rooms: { office: { schedule: "off" } },
        schedules: [{ week: [{ days: ["mon"], temperature: { "21:00": 20 } }] }],
      };

      it("the YAML text quotes both, and reads back equal under YAML 1.1 and 1.2 core", async () => {
        const { app, stub: runtime } = await rig();
        runtime.exportConfig.mockReturnValue({ revision: 1, config });
        const body = (await app.inject({ method: "GET", url: "/api/config" })).json<{
          yaml: string;
        }>();
        expect(body.yaml).toContain('"21:00"');
        expect(body.yaml).toContain('"off"');
        expect(parse(body.yaml, { version: "1.1" })).toEqual(config);
        expect(parse(body.yaml, { version: "1.2", schema: "core" })).toEqual(config);
      });
    });

    describe("With exportConfig refusing with config_unreadable", () => {
      it("answers 409 with code config_unreadable", async () => {
        const { app, stub: runtime } = await rig();
        runtime.exportConfig.mockImplementation(() => {
          throw new HeatmasterError("config_unreadable");
        });
        const response = await app.inject({ method: "GET", url: "/api/config" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("config_unreadable");
      });
    });
  });

  describe("POST /api/config/preview", () => {
    describe("With a valid document under config", () => {
      it("preview is called once with that document, and apply is not called", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/config/preview", { config: DOCUMENT });
        expect(runtime.preview).toHaveBeenCalledTimes(1);
        expect(runtime.preview.mock.calls[0]?.[0]).toEqual(DOCUMENT);
        expect(runtime.apply).not.toHaveBeenCalled();
      });

      it("answers planView with applied false", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/config/preview", { config: DOCUMENT });
        expect(response.statusCode).toBe(200);
        expect(response.json<PlanView>()).toMatchObject({
          applied: false,
          revision: 3,
          held: true,
        });
      });
    });

    describe("With the same document as YAML text", () => {
      it("preview receives an equal document", async () => {
        const { app, stub: runtime } = await rig();
        const yaml = "settings:\n  timezone: Europe/Amsterdam\nrooms: {}\n";
        await post(app, "/api/config/preview", { yaml });
        expect(runtime.preview.mock.calls[0]?.[0]).toEqual(DOCUMENT);
      });
    });

    describe("With YAML holding 06:30 and off without quotes", () => {
      it('preview receives the texts "06:30" and "off"', async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/config/preview", { yaml: "time: 06:30\nmode: off\nflag: on\n" });
        expect(runtime.preview.mock.calls[0]?.[0]).toEqual({
          time: "06:30",
          mode: "off",
          flag: "on",
        });
      });
    });
  });

  describe("POST /api/config/preview with unquoted times", () => {
    describe("With YAML text holding an unquoted 07:00 key", () => {
      it('preview receives the set point at "07:00"', async () => {
        const { app, stub: runtime } = await rig();
        const yaml = [
          "schedules:",
          "  - week:",
          "      - days: [mon]",
          "        temperature:",
          "          00:00: 17",
          "          07:00: 21",
          "",
        ].join("\n");
        const response = await post(app, "/api/config/preview", { yaml });
        expect(response.statusCode).toBe(200);
        expect(runtime.preview.mock.calls[0]?.[0]).toEqual({
          schedules: [{ week: [{ days: ["mon"], temperature: { "00:00": 17, "07:00": 21 } }] }],
        });
      });
    });
  });

  describe("POST /api/config/preview with a repeated key", () => {
    const yamlWith = (first: string, second: string): string =>
      [
        "schedules:",
        "  - week:",
        "      - days: [mon]",
        "        temperature:",
        '          "00:00": 17',
        `          ${first}: 21`,
        `          ${second}: 22`,
        "",
      ].join("\n");

    describe.each([
      ["a quoted time", '"07:00"', '"07:00"', "07:00"],
      ["an unquoted time", "07:00", "07:00", "07:00"],
      ["a key with a space", "foo bar", "foo bar", "foo bar"],
      ["a double-quoted key with an escaped quote", '"a\\"b"', '"a\\"b"', 'a"b'],
      ["a single-quoted key with a doubled quote", "'it''s'", "'it''s'", "it's"],
    ])("With %s twice in one block", (_name, first, second, key) => {
      it("answers 400 yaml_invalid naming that key and does not preview", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/config/preview", { yaml: yamlWith(first, second) });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({
          code: "yaml_invalid",
          message: `the YAML text repeats the key ${JSON.stringify(key)}`,
          data: { key },
        });
        expect(runtime.preview).not.toHaveBeenCalled();
      });
    });
  });

  describe("POST /api/config", () => {
    describe("With a valid document", () => {
      it("apply is called once with that document, and preview is not called", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/config", { config: DOCUMENT });
        expect(runtime.apply).toHaveBeenCalledTimes(1);
        expect(runtime.apply.mock.calls[0]?.[0]).toEqual(DOCUMENT);
        expect(runtime.preview).not.toHaveBeenCalled();
      });

      it("answers planView with applied true and the new revision", async () => {
        const { app, stub: runtime } = await rig();
        runtime.apply.mockResolvedValue(planOf(7));
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(response.statusCode).toBe(200);
        expect(response.json<PlanView>()).toMatchObject({ applied: true, revision: 7 });
      });
    });

    describe("With no option fields", () => {
      it("apply receives expectedRevision undefined and overwriteUnreadable false", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/config", { config: DOCUMENT });
        expect(runtime.apply.mock.calls[0]?.[1]).toEqual({
          expectedRevision: undefined,
          overwriteUnreadable: false,
        });
      });
    });

    describe("With expectedRevision 4 and overwriteUnreadable true", () => {
      it("apply receives 4 and true", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/config", {
          config: DOCUMENT,
          expectedRevision: 4,
          overwriteUnreadable: true,
        });
        expect(runtime.apply.mock.calls[0]?.[1]).toEqual({
          expectedRevision: 4,
          overwriteUnreadable: true,
        });
      });
    });

    describe("With acceptUnknownOriginals in the body", () => {
      it("answers 400 (the field is unknown)", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/config", {
          config: DOCUMENT,
          acceptUnknownOriginals: ["z2m:0xa1"],
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(errorOf(response).data.issues).toContainEqual(
          expect.objectContaining({ path: "acceptUnknownOriginals" }),
        );
        expect(runtime.apply).not.toHaveBeenCalled();
      });
    });

    describe("With both config and yaml, or with neither", () => {
      it("answers 400 with code config_or_yaml and apply is not called", async () => {
        const { app, stub: runtime } = await rig();
        const both = await post(app, "/api/config", { config: DOCUMENT, yaml: "a: 1" });
        const neither = await post(app, "/api/config", {});
        for (const response of [both, neither]) {
          expect(response.statusCode).toBe(400);
          expect(errorOf(response)).toMatchObject({ code: "config_or_yaml", data: {} });
        }
        expect(runtime.apply).not.toHaveBeenCalled();
      });
    });

    describe("With YAML that does not parse", () => {
      it("answers 400 with code yaml_invalid and the line, and apply is not called", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/config", { yaml: "a: 1\nb: [1, 2\nc: 3\n" });
        expect(response.statusCode).toBe(400);
        const error = errorOf(response);
        expect(error.code).toBe("yaml_invalid");
        expect(error.data.line).toEqual(expect.any(Number));
        expect(runtime.apply).not.toHaveBeenCalled();
      });
    });

    describe("With YAML whose top level is a list or a number", () => {
      it("answers 400 with code yaml_invalid", async () => {
        const { app } = await rig();
        for (const yaml of ["- a\n- b\n", "42\n", ""]) {
          const response = await post(app, "/api/config", { yaml });
          expect(response.statusCode, yaml).toBe(400);
          expect(errorOf(response).code, yaml).toBe("yaml_invalid");
        }
      });
    });

    describe("With apply throwing ConfigError with three issues", () => {
      const issues = [
        { path: "rooms.0.name", code: "required", message: "a" },
        { path: "rooms.1.id", code: "duplicate", message: "b" },
        { path: "settings", code: "unknown_key", message: "c" },
      ];

      it("answers 400 with code config_invalid", async () => {
        const { app, stub: runtime } = await rig();
        runtime.apply.mockRejectedValue(new ConfigError(issues));
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("config_invalid");
      });

      it("data.issues holds all three, each with path, code and message", async () => {
        const { app, stub: runtime } = await rig();
        runtime.apply.mockRejectedValue(new ConfigError(issues));
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(errorOf(response).data.issues).toEqual(issues);
      });
    });

    describe('With apply throwing ChangeRefused("revision_conflict")', () => {
      it("answers 409 with code revision_conflict and the refusal's data", async () => {
        const { app, stub: runtime } = await rig();
        runtime.apply.mockRejectedValue(
          new ChangeRefused("revision_conflict", { expected: "1", actual: "2" }),
        );
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "revision_conflict",
          data: { expected: "1", actual: "2" },
        });
      });
    });

    describe('With apply throwing ChangeRefused("schedule_in_use") naming a room', () => {
      it("answers 409 with that code and data.roomId", async () => {
        const { app, stub: runtime } = await rig();
        runtime.apply.mockRejectedValue(new ChangeRefused("schedule_in_use", { roomId: "office" }));
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "schedule_in_use",
          data: { roomId: "office" },
        });
      });
    });

    describe("With apply throwing the Task 11b refusals", () => {
      it("a sensor_ref_invalid and a key_unknown issue pass through unchanged", async () => {
        const { app, stub: runtime } = await rig();
        const issues = [
          {
            path: "rooms.0.sensors.0.ref",
            code: "sensor_ref_invalid",
            message: "z2m: refs are gone",
          },
          { path: "rooms.0.sensors.0.key", code: "key_unknown", message: "no key" },
        ];
        runtime.apply.mockRejectedValue(new ConfigError(issues));
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(errorOf(response).data.issues).toEqual(issues);
      });
    });
  });

  describe("POST /api/heat-networks/:id/armed", () => {
    describe("With a and { armed: true }", () => {
      it("calls setHeatNetworkArmed(a, true)", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/heat-networks/a/armed", { armed: true });
        expect(runtime.setHeatNetworkArmed.mock.calls).toEqual([["a", true]]);
      });
      it("answers 204", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/heat-networks/a/armed", { armed: true });
        expect(response.statusCode).toBe(204);
      });
    });
    describe("With a and { armed: false }", () => {
      it("calls setHeatNetworkArmed(a, false)", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/heat-networks/a/armed", { armed: false });
        expect(runtime.setHeatNetworkArmed.mock.calls).toEqual([["a", false]]);
      });
    });
    describe('With { armed: "yes" }', () => {
      it("answers 400 and calls nothing", async () => {
        const { app, stub: runtime } = await rig();
        for (const body of [{ armed: "yes" }, {}, { armed: true, extra: 1 }]) {
          const response = await post(app, "/api/heat-networks/a/armed", body);
          expect(response.statusCode).toBe(400);
          expect(errorOf(response).code).toBe("body_invalid");
        }
        expect(runtime.setHeatNetworkArmed).not.toHaveBeenCalled();
      });
    });
    describe.each([
      ["With an unknown network", "heat_network_unknown"],
      ["With a network without outputs and { armed: true }", "heat_network_no_outputs"],
    ] as const)("%s", (_name, code) => {
      it(`answers with code ${code}`, async () => {
        const { app, stub: runtime } = await rig();
        runtime.setHeatNetworkArmed.mockRejectedValue(new ChangeRefused(code, { networkId: "a" }));
        const response = await post(app, "/api/heat-networks/a/armed", { armed: true });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({ code, data: { networkId: "a" } });
      });
    });
    describe("With an apply changing an armed network's outputs", () => {
      it("answers with code heat_network_armed", async () => {
        const { app, stub: runtime } = await rig();
        runtime.apply.mockRejectedValue(
          new ChangeRefused("heat_network_armed", { networkId: "a" }),
        );
        const response = await post(app, "/api/config", { config: DOCUMENT });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "heat_network_armed",
          data: { networkId: "a" },
        });
      });
    });
    describe("With the config unreadable", () => {
      it("answers with code config_unreadable", async () => {
        const { app, stub: runtime } = await rig();
        runtime.setHeatNetworkArmed.mockRejectedValue(new HeatmasterError("config_unreadable"));
        const response = await post(app, "/api/heat-networks/a/armed", { armed: true });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("config_unreadable");
      });
    });
  });

  describe("POST /api/hold", () => {
    describe("With { on: true }", () => {
      it("setHold(true) is called once and the answer is 204", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/hold", { on: true });
        expect(response.statusCode).toBe(204);
        expect(runtime.setHold.mock.calls).toEqual([[true]]);
      });
    });

    describe("With { on: false }", () => {
      it("setHold(false) is called once", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/hold", { on: false });
        expect(runtime.setHold.mock.calls).toEqual([[false]]);
      });
    });

    describe('With {} or { on: "yes" }', () => {
      it("answers 400 with code body_invalid and setHold is not called", async () => {
        const { app, stub: runtime } = await rig();
        for (const body of [{}, { on: "yes" }]) {
          const response = await post(app, "/api/hold", body);
          expect(response.statusCode).toBe(400);
          expect(errorOf(response).code).toBe("body_invalid");
        }
        expect(runtime.setHold).not.toHaveBeenCalled();
      });
    });
  });

  describe("POST /api/resync", () => {
    describe("With {}", () => {
      it("resync(undefined) is called and the answer is 204", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/resync", {});
        expect(response.statusCode).toBe(204);
        expect(runtime.resync.mock.calls).toEqual([[undefined]]);
      });
    });

    describe('With { roomId: "living_room" }', () => {
      it('resync("living_room") is called', async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/resync", { roomId: "living_room" });
        expect(runtime.resync.mock.calls).toEqual([["living_room"]]);
      });
    });

    describe("With the runtime refusing with code room_unknown", () => {
      it("answers 409 with code room_unknown", async () => {
        const { app, stub: runtime } = await rig();
        runtime.resync.mockRejectedValue(new HeatmasterError("room_unknown", { roomId: "x" }));
        const response = await post(app, "/api/resync", { roomId: "x" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({ code: "room_unknown", data: { roomId: "x" } });
      });
    });
  });

  describe("POST /api/valves/:id/refresh, /restore, /forget", () => {
    const actions = [
      ["refresh", "refreshValve"],
      ["restore", "restoreValve"],
      ["forget", "forgetValve"],
    ] as const;

    describe("With the id z2m:0x00124b0012345678, the colon written as it is or as %3A", () => {
      for (const [action, method] of actions) {
        for (const written of [VALVE, VALVE.replace(":", "%3A")]) {
          it(`${action}: ${method} is called once with the id, and the answer is 204 (${written})`, async () => {
            const { app, stub: runtime } = await rig();
            const response = await post(app, `/api/valves/${written}/${action}`, {});
            expect(response.statusCode).toBe(204);
            expect(runtime[method].mock.calls).toEqual([[VALVE]]);
          });
        }
      }
    });

    describe("With the runtime refusing with valve_not_orphan", () => {
      it("answers 409 with code valve_not_orphan", async () => {
        const { app, stub: runtime } = await rig();
        runtime.forgetValve.mockRejectedValue(
          new ChangeRefused("valve_not_orphan", { valveId: VALVE }),
        );
        const response = await post(app, `/api/valves/${VALVE}/forget`, {});
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("valve_not_orphan");
      });
    });

    describe("With a body other than an object", () => {
      it("answers 400 with code body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        for (const [action] of actions) {
          for (const body of ["[]", "7", '{"x":1}']) {
            const response = await post(app, `/api/valves/${VALVE}/${action}`, body);
            expect(response.statusCode, `${action} ${body}`).toBe(400);
            expect(errorOf(response).code).toBe("body_invalid");
          }
        }
        expect(runtime.calls()).toEqual([]);
      });
    });
  });

  describe("POST /api/valves/:id/accept-originals", () => {
    describe("For a valve pending with originals_unreadable", () => {
      it("answers 204", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, `/api/valves/${VALVE}/accept-originals`, {});
        expect(response.statusCode).toBe(204);
        expect(runtime.acceptOriginals.mock.calls).toEqual([[VALVE]]);
      });
    });

    describe("For any other valve", () => {
      it("answers 409 with code valve_not_pending", async () => {
        const { app, stub: runtime } = await rig();
        runtime.acceptOriginals.mockRejectedValue(
          new ChangeRefused("valve_not_pending", { valveId: VALVE }),
        );
        const response = await post(app, `/api/valves/${VALVE}/accept-originals`, {});
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "valve_not_pending",
          data: { valveId: VALVE },
        });
      });
    });
  });

  describe("POST /api/upgrade/dismiss", () => {
    describe("Always", () => {
      it("answers 404", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/upgrade/dismiss", {});
        expect(response.statusCode).toBe(404);
      });
    });
  });

  describe("POST /api/rooms/:id/override", () => {
    const API = { source: "api", valveId: undefined };

    describe("With { target: 22 }", () => {
      it("answers 204 and roomCommand got set_target 22, no end, origin api", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", { target: 22 });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          ["living", { kind: "set_target", celsius: 22, end: undefined }, API],
        ]);
      });
    });

    describe('With { preset: "boost", end: { rule: "manual" } }', () => {
      it("answers 204 and roomCommand got set_preset boost with end manual", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          preset: "boost",
          end: { rule: "manual" },
        });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          [
            "living",
            { kind: "set_preset", preset: "boost", end: { rule: "manual", durationMs: undefined } },
            API,
          ],
        ]);
      });
    });

    describe('With { target: 22, preset: "eco" }', () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          preset: "eco",
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.roomCommand).not.toHaveBeenCalled();
      });
    });

    describe('With { target: 22, end: { rule: "timer", durationMs: 600000 } }', () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          end: { rule: "timer", durationMs: 600000 },
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.roomCommand).not.toHaveBeenCalled();
      });
    });

    describe('With { target: 22, end: { rule: "timer", durationMs: 5400000 } }', () => {
      it("answers 204 and roomCommand got set_target 22 with end timer, durationMs 5400000", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          end: { rule: "timer", durationMs: 5400000 },
        });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          [
            "living",
            { kind: "set_target", celsius: 22, end: { rule: "timer", durationMs: 5400000 } },
            API,
          ],
        ]);
      });
    });

    describe('With { target: 22, end: { rule: "timer", durationMs: 5400500 } }', () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          end: { rule: "timer", durationMs: 5400500 },
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.roomCommand).not.toHaveBeenCalled();
      });
    });

    describe("With a room the runtime refuses as room_unknown", () => {
      it("answers 409 room_unknown with data.roomId", async () => {
        const { app, stub: runtime } = await rig();
        runtime.roomCommand.mockRejectedValue(
          new ChangeRefused("room_unknown", { roomId: "attic" }),
        );
        const response = await post(app, "/api/rooms/attic/override", { target: 22 });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "room_unknown",
          data: { roomId: "attic" },
        });
      });
    });

    describe("With the state unreadable", () => {
      it("answers 409 state_unreadable", async () => {
        const { app, stub: runtime } = await rig();
        runtime.roomCommand.mockRejectedValue(new ChangeRefused("state_unreadable"));
        const response = await post(app, "/api/rooms/living/override", { target: 22 });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("state_unreadable");
      });
    });
  });

  describe("DELETE /api/rooms/:id/override", () => {
    describe("Always", () => {
      it("answers 204 and roomCommand got resume", async () => {
        const { app, stub: runtime } = await rig();
        const response = await app.inject({ method: "DELETE", url: "/api/rooms/living/override" });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          ["living", { kind: "resume" }, { source: "api", valveId: undefined }],
        ]);
      });
    });
  });

  describe("POST /api/rooms/:id/off", () => {
    describe("With {}", () => {
      it("answers 204 and roomCommand got off with no end", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/off", {});
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          ["living", { kind: "off", end: undefined }, { source: "api", valveId: undefined }],
        ]);
      });
    });
  });

  describe("POST /api/rooms/:id/override (until)", () => {
    const API = { source: "api", valveId: undefined };

    describe('With rule timer and until "2026-12-15T18:00:00Z"', () => {
      it("calls roomCommand with end { rule: timer, until: <epoch ms> }", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          end: { rule: "timer", until: "2026-12-15T18:00:00Z" },
        });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          [
            "living",
            {
              kind: "set_target",
              celsius: 22,
              end: {
                rule: "timer",
                durationMs: undefined,
                until: Temporal.Instant.from("2026-12-15T18:00:00Z").epochMilliseconds,
              },
            },
            API,
          ],
        ]);
      });
    });

    describe("With until and rule manual", () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          end: { rule: "manual", until: "2026-12-15T18:00:00Z" },
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.roomCommand).not.toHaveBeenCalled();
      });
    });

    describe("With until that is not an instant", () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        for (const until of ["tomorrow", "2026-12-15T18:00:00"]) {
          const response = await post(app, "/api/rooms/living/override", {
            target: 22,
            end: { rule: "timer", until },
          });
          expect(response.statusCode, until).toBe(400);
          expect(errorOf(response).code, until).toBe("body_invalid");
        }
        expect(runtime.roomCommand).not.toHaveBeenCalled();
      });
    });

    describe("With until and durationMs together", () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/override", {
          target: 22,
          end: { rule: "timer", durationMs: 3600000, until: "2026-12-15T18:00:00Z" },
        });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.roomCommand).not.toHaveBeenCalled();
      });
    });
  });

  describe("POST /api/rooms/:id/choice", () => {
    describe('With { kind: "schedule", scheduleId: "work" }', () => {
      it("calls roomChoice with that choice", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, "/api/rooms/living/choice", {
          kind: "schedule",
          scheduleId: "work",
        });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomChoice.mock.calls).toEqual([
          ["living", { kind: "schedule", scheduleId: "work" }],
        ]);
      });
    });

    describe('With { kind: "child_lock", policy: "default" }', () => {
      it("calls roomChoice with policy undefined", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/choice", {
          kind: "child_lock",
          policy: "default",
        });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomChoice.mock.calls).toEqual([
          ["living", { kind: "child_lock", policy: undefined }],
        ]);
        expect(Object.hasOwn(runtime.roomChoice.mock.calls[0]?.[1] ?? {}, "policy")).toBe(true);
      });
    });

    describe('With { kind: "window_limit" } and no limitMs', () => {
      it("calls roomChoice with limitMs undefined (no limit)", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/choice", { kind: "window_limit" });
        expect(response.statusCode).toBe(204);
        expect(runtime.roomChoice.mock.calls).toEqual([
          ["living", { kind: "window_limit", limitMs: undefined }],
        ]);
        expect(Object.hasOwn(runtime.roomChoice.mock.calls[0]?.[1] ?? {}, "limitMs")).toBe(true);
      });
    });

    describe("With each of the twelve kinds", () => {
      it("calls roomChoice with the choice as sent", async () => {
        const choices = [
          { kind: "schedule", scheduleId: "work" },
          { kind: "override_end", rule: "next_change" },
          { kind: "window_enabled", on: true },
          { kind: "window_temperature", on: false },
          { kind: "window_action", action: "frost_heat" },
          { kind: "window_end", end: "stopped_falling" },
          { kind: "window_limit", limitMs: 1800000 },
          { kind: "window_manual_change", manualChange: "ignore" },
          { kind: "season_off_action", action: "off" },
          { kind: "season_manual_change", manualChange: "resume_heating" },
          { kind: "house_manual_change", manualChange: "ignore" },
          { kind: "child_lock", policy: "when_away" },
        ];
        const { app, stub: runtime } = await rig();
        for (const choice of choices) {
          const response = await post(app, "/api/rooms/living/choice", choice);
          expect(response.statusCode, choice.kind).toBe(204);
        }
        expect(runtime.roomChoice.mock.calls).toEqual(choices.map((choice) => ["living", choice]));
      });
    });

    describe("With an unknown kind or an extra field", () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        for (const body of [
          { kind: "colour", value: "red" },
          { kind: "schedule", scheduleId: "work", extra: 1 },
          { kind: "window_limit", limitMs: 1000 },
          { kind: "child_lock", policy: "sometimes" },
        ]) {
          const response = await post(app, "/api/rooms/living/choice", body);
          expect(response.statusCode, JSON.stringify(body)).toBe(400);
          expect(errorOf(response).code, JSON.stringify(body)).toBe("body_invalid");
        }
        expect(runtime.roomChoice).not.toHaveBeenCalled();
      });
    });
  });

  describe("POST /api/rooms/:id/heat", () => {
    describe("Always", () => {
      it("calls roomCommand with kind heat and the API origin", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, "/api/rooms/living/heat", {});
        expect(response.statusCode).toBe(204);
        expect(runtime.roomCommand.mock.calls).toEqual([
          ["living", { kind: "heat" }, { source: "api", valveId: undefined }],
        ]);
      });
    });
  });

  describe("POST /api/house/child-lock", () => {
    describe('With { policy: "when_away" }', () => {
      it("calls houseChildLock with the policy", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, "/api/house/child-lock", { policy: "when_away" });
        expect(response.statusCode).toBe(204);
        expect(runtime.houseChildLock.mock.calls).toEqual([["when_away"]]);
      });
    });

    describe('With { policy: "default" }', () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/house/child-lock", { policy: "default" });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.houseChildLock).not.toHaveBeenCalled();
      });
    });
  });

  describe("POST /api/stop-writing", () => {
    describe("Always", () => {
      it("calls setHold(true)", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, "/api/stop-writing", {});
        expect(response.statusCode).toBe(204);
        expect(runtime.setHold.mock.calls).toEqual([[true]]);
      });
    });
  });

  describe("GET /api/ha/entities", () => {
    const LIST = [
      {
        entityId: "binary_sensor.hall_window",
        name: "Hall window",
        areaId: "hall",
        areaName: "Hall",
        state: "off",
        deviceClass: "window",
      },
    ];

    describe("With domain binary_sensor", () => {
      it("answers the runtime's list", async () => {
        const { app, stub: runtime } = await rig();
        runtime.entities.mockReturnValue(LIST);
        const response = await app.inject({
          method: "GET",
          url: "/api/ha/entities?domain=binary_sensor",
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ entities: LIST });
        expect(runtime.entities.mock.calls).toEqual([
          [{ domain: "binary_sensor", deviceClass: undefined }],
        ]);
      });
    });

    describe("With device_class=window,door,opening", () => {
      it("asks the runtime for any of the three classes", async () => {
        const { app, stub: runtime } = await rig();
        const response = await app.inject({
          method: "GET",
          url: "/api/ha/entities?domain=binary_sensor&device_class=window,door,opening",
        });
        expect(response.statusCode).toBe(200);
        expect(runtime.entities.mock.calls).toEqual([
          [{ domain: "binary_sensor", deviceClass: ["window", "door", "opening"] }],
        ]);
      });
    });

    describe("With an empty device class or an unknown query field", () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        for (const query of ["device_class=window,,door", "device_class=", "colour=red"]) {
          const response = await app.inject({ method: "GET", url: `/api/ha/entities?${query}` });
          expect(response.statusCode, query).toBe(400);
          expect(errorOf(response).code, query).toBe("body_invalid");
        }
        expect(runtime.entities).not.toHaveBeenCalled();
      });
    });

    describe("With the HA link down", () => {
      it("answers 409 ha_link_missing", async () => {
        const { app, stub: runtime } = await rig();
        runtime.entities.mockImplementation(() => {
          throw new HeatmasterError("ha_link_missing");
        });
        const response = await app.inject({ method: "GET", url: "/api/ha/entities" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("ha_link_missing");
      });
    });
  });

  describe("GET /api/ha/areas", () => {
    describe("With the HA link up", () => {
      it("answers the runtime's list", async () => {
        const { app, stub: runtime } = await rig();
        runtime.areas.mockReturnValue([{ areaId: "hall", name: "Hall", ignored: false }]);
        const response = await app.inject({ method: "GET", url: "/api/ha/areas" });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          areas: [{ areaId: "hall", name: "Hall", ignored: false }],
        });
      });
    });

    describe("With the HA link down", () => {
      it("answers 409 ha_link_missing", async () => {
        const { app, stub: runtime } = await rig();
        runtime.areas.mockImplementation(() => {
          throw new HeatmasterError("ha_link_missing");
        });
        const response = await app.inject({ method: "GET", url: "/api/ha/areas" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("ha_link_missing");
      });
    });
  });

  describe("GET /api/ha/notify-services", () => {
    const url = "/api/ha/notify-services";
    describe("As an admin", () => {
      it("gives the services", async () => {
        const { app, stub: runtime } = await rig({ viewer: ADMIN });
        runtime.notifyServices.mockReturnValue(["notify.phone", "notify.tablet"]);
        const response = await app.inject({ method: "GET", url });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ services: ["notify.phone", "notify.tablet"] });
      });
    });

    describe("As a family member", () => {
      it("403 admin_only", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await app.inject({ method: "GET", url });
        expect(response.statusCode).toBe(403);
        expect(errorOf(response).code).toBe("admin_only");
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With the link down", () => {
      it("answers as the entities route", async () => {
        const { app, stub: runtime } = await rig({ viewer: ADMIN });
        const down = (): never => {
          throw new HeatmasterError("ha_link_missing");
        };
        runtime.notifyServices.mockImplementation(down);
        runtime.entities.mockImplementation(down);
        const response = await app.inject({ method: "GET", url });
        const entities = await app.inject({ method: "GET", url: "/api/ha/entities" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("ha_link_missing");
        expect([response.statusCode, response.json()]).toEqual([
          entities.statusCode,
          entities.json(),
        ]);
      });
    });
  });

  describe("POST /api/rooms", () => {
    describe("With an areaId", () => {
      it("calls addRoom with the area and the valve", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms", { valveId: VALVE, areaId: "study" });
        expect(response.statusCode).toBe(204);
        expect(runtime.addRoom.mock.calls).toEqual([[{ areaId: "study" }, VALVE]]);
      });
    });

    describe("With a name", () => {
      it("calls addRoom with the name and the valve", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms", { valveId: VALVE, name: "Study" });
        expect(response.statusCode).toBe(204);
        expect(runtime.addRoom.mock.calls).toEqual([[{ name: "Study" }, VALVE]]);
      });
    });

    describe("With both areaId and name, or neither", () => {
      it("answers 400 body_invalid", async () => {
        const { app, stub: runtime } = await rig();
        for (const body of [
          { valveId: VALVE, areaId: "study", name: "Study" },
          { valveId: VALVE },
        ]) {
          const response = await post(app, "/api/rooms", body);
          expect(response.statusCode, JSON.stringify(body)).toBe(400);
          expect(errorOf(response).code, JSON.stringify(body)).toBe("body_invalid");
        }
        expect(runtime.addRoom).not.toHaveBeenCalled();
      });
    });

    describe("With the runtime refusing with area_unknown", () => {
      it("answers 409 area_unknown with data.areaId", async () => {
        const { app, stub: runtime } = await rig();
        runtime.addRoom.mockRejectedValue(new HeatmasterError("area_unknown", { areaId: "attic" }));
        const response = await post(app, "/api/rooms", { valveId: VALVE, areaId: "attic" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "area_unknown",
          data: { areaId: "attic" },
        });
      });
    });
  });

  describe("POST /api/rooms/:id/valves", () => {
    describe("With { valveId }", () => {
      it("calls addValve with the room and the valve", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/rooms/living/valves", { valveId: VALVE });
        expect(response.statusCode).toBe(204);
        expect(runtime.addValve.mock.calls).toEqual([["living", VALVE]]);
      });
    });

    describe("With the runtime refusing with valve_not_unassigned", () => {
      it("answers 409 valve_not_unassigned with data.valveId", async () => {
        const { app, stub: runtime } = await rig();
        runtime.addValve.mockRejectedValue(
          new HeatmasterError("valve_not_unassigned", { valveId: VALVE }),
        );
        const response = await post(app, "/api/rooms/living/valves", { valveId: VALVE });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response)).toMatchObject({
          code: "valve_not_unassigned",
          data: { valveId: VALVE },
        });
      });
    });
  });

  describe("POST /api/thermostats/reset", () => {
    describe("Always", () => {
      it("answers 204 and resetThermostats was called", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/thermostats/reset", {});
        expect(response.statusCode).toBe(204);
        expect(runtime.resetThermostats).toHaveBeenCalledTimes(1);
      });
    });

    describe("With the state readable", () => {
      it("answers 409 state_readable", async () => {
        const { app, stub: runtime } = await rig();
        runtime.resetThermostats.mockRejectedValue(new HeatmasterError("state_readable"));
        const response = await post(app, "/api/thermostats/reset", {});
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("state_readable");
      });
    });
  });

  describe("POST /api/season", () => {
    describe('With { season: "summer" }', () => {
      it("calls seasonCommand with summer", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/season", { season: "summer" });
        expect(runtime.seasonCommand.mock.calls).toEqual([["summer"]]);
      });
      it("answers 204", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/season", { season: "summer" });
        expect(response.statusCode).toBe(204);
      });
    });

    describe('With { season: "auto" }', () => {
      it("calls seasonCommand with auto", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/season", { season: "auto" });
        expect(runtime.seasonCommand.mock.calls).toEqual([["auto"]]);
      });
    });

    describe('With { season: "spring" }', () => {
      it("answers 400", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/season", { season: "spring" });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With no season or an unknown field", () => {
      it("answers 400", async () => {
        const { app, stub: runtime } = await rig();
        const missing = await post(app, "/api/season", {});
        const extra = await post(app, "/api/season", { season: "winter", until: 1 });
        expect(missing.statusCode).toBe(400);
        expect(extra.statusCode).toBe(400);
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe("With the state file unreadable", () => {
      it("answers with code state_unreadable", async () => {
        const { app, stub: runtime } = await rig();
        runtime.seasonCommand.mockRejectedValue(new ChangeRefused("state_unreadable"));
        const response = await post(app, "/api/season", { season: "winter" });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("state_unreadable");
      });
    });
  });

  describe("POST /api/house/mode", () => {
    describe('With { mode: "away" }', () => {
      it("calls houseModeCommand with away", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/house/mode", { mode: "away" });
        expect(runtime.houseModeCommand.mock.calls).toEqual([["away", undefined]]);
      });
      it("answers 204", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/house/mode", { mode: "away" });
        expect(response.statusCode).toBe(204);
      });
    });

    describe('With { mode: "vacation" }', () => {
      it("calls houseModeCommand with vacation", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/house/mode", { mode: "vacation" });
        expect(runtime.houseModeCommand.mock.calls).toEqual([["vacation", undefined]]);
      });
      it("answers 204", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/house/mode", { mode: "vacation" });
        expect(response.statusCode).toBe(204);
      });
    });

    describe('With { mode: "home" } and until change or cleared', () => {
      it("calls houseModeCommand with home and that rule", async () => {
        const { app, stub: runtime } = await rig();
        for (const until of ["change", "cleared"]) {
          const response = await post(app, "/api/house/mode", { mode: "home", until });
          expect(response.statusCode).toBe(204);
        }
        expect(runtime.houseModeCommand.mock.calls).toEqual([
          ["home", "change"],
          ["home", "cleared"],
        ]);
      });
    });

    describe('With { mode: "auto" } and an until, or an until it does not know', () => {
      it("answers 400", async () => {
        const { app, stub: runtime } = await rig();
        const bodies = [
          { mode: "auto", until: "change" },
          { mode: "auto", until: "cleared" },
          { mode: "home", until: "tomorrow" },
          { mode: "home", until: null },
        ];
        for (const body of bodies) {
          const response = await post(app, "/api/house/mode", body);
          expect(response.statusCode).toBe(400);
          expect(errorOf(response).code).toBe("body_invalid");
        }
        expect(runtime.calls()).toEqual([]);
      });
    });

    describe('With { mode: "party" }', () => {
      it("answers 400", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/house/mode", { mode: "party" });
        expect(response.statusCode).toBe(400);
        expect(errorOf(response).code).toBe("body_invalid");
        expect(runtime.calls()).toEqual([]);
      });
    });
  });

  describe("POST /api/house/vacation", () => {
    const FROM = "2026-12-18T14:00:00+01:00";
    const UNTIL = "2026-12-27T18:00:00+01:00";
    describe("With a valid range", () => {
      it("calls vacationCommand", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/house/vacation", { from: FROM, until: UNTIL });
        expect(runtime.vacationCommand.mock.calls).toEqual([
          [{ from: Date.UTC(2026, 11, 18, 13, 0, 0), until: Date.UTC(2026, 11, 27, 17, 0, 0) }],
        ]);
      });
      it("answers 204", async () => {
        const { app } = await rig();
        const response = await post(app, "/api/house/vacation", { from: FROM, until: UNTIL });
        expect(response.statusCode).toBe(204);
      });
    });

    describe("With until before from", () => {
      it("answers with code vacation_range_invalid", async () => {
        const { app, stub: runtime } = await rig();
        runtime.vacationCommand.mockRejectedValue(new ChangeRefused("vacation_range_invalid"));
        const response = await post(app, "/api/house/vacation", { from: UNTIL, until: FROM });
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("vacation_range_invalid");
      });
    });

    describe("With a from that is no instant, or a field missing", () => {
      it("answers 400", async () => {
        const { app, stub: runtime } = await rig();
        const local = await post(app, "/api/house/vacation", {
          from: "2026-12-18T14:00",
          until: UNTIL,
        });
        const missing = await post(app, "/api/house/vacation", { from: FROM });
        expect(local.statusCode).toBe(400);
        expect(errorOf(local)).toMatchObject({
          code: "body_invalid",
          data: { issues: [{ path: "from" }] },
        });
        expect(missing.statusCode).toBe(400);
        expect(runtime.calls()).toEqual([]);
      });
    });
  });

  describe("DELETE /api/house/vacation", () => {
    describe("With a planned range saved", () => {
      it("calls vacationCommand with undefined", async () => {
        const { app, stub: runtime } = await rig();
        await app.inject({ method: "DELETE", url: "/api/house/vacation" });
        expect(runtime.vacationCommand.mock.calls).toEqual([[undefined]]);
      });
      it("answers 204", async () => {
        const { app } = await rig();
        const response = await app.inject({ method: "DELETE", url: "/api/house/vacation" });
        expect(response.statusCode).toBe(204);
      });
    });
  });

  describe("POST /api/house/vacation/event/ignore", () => {
    const url = "/api/house/vacation/event/ignore";
    const SHOWN = { title: "Vacation in Rome", from: Date.UTC(2026, 11, 24, 23, 0, 0) };
    describe("As a family member", () => {
      it("dismisses the event named, and 204", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        const response = await post(app, url, SHOWN);
        expect(response.statusCode).toBe(204);
        expect(runtime.calls()).toEqual(["ignoreEventCommand"]);
        expect(runtime.ignoreEventCommand.mock.calls).toEqual([[SHOWN]]);
      });
      it("takes a title as long as the calendar gives", async () => {
        const { app } = await rig({ viewer: FAMILY });
        const response = await post(app, url, { ...SHOWN, title: "🏖".repeat(1024) });
        expect(response.statusCode).toBe(204);
      });
    });

    describe("With an event that is not the one taken", () => {
      it("409 vacation_event_changed", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        runtime.ignoreEventCommand.mockRejectedValue(new ChangeRefused("vacation_event_changed"));
        const response = await post(app, url, SHOWN);
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("vacation_event_changed");
        expect(response.body).not.toContain("Rome");
      });
    });

    describe("With the state unreadable", () => {
      it("answers 409 state_unreadable, as clearing a range does", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        runtime.ignoreEventCommand.mockRejectedValue(new ChangeRefused("state_unreadable"));
        const response = await post(app, url, SHOWN);
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("state_unreadable");
      });
    });

    describe("With a body that does not name an event", () => {
      it("answers 400 without the title, and calls nothing", async () => {
        const { app, stub: runtime } = await rig({ viewer: FAMILY });
        for (const body of [
          {},
          { title: SHOWN.title },
          { from: SHOWN.from },
          { ...SHOWN, from: SHOWN.from + 0.5 },
          { ...SHOWN, from: -1 },
          { ...SHOWN, from: "2026-12-25T00:00:00Z" },
          { ...SHOWN, title: "" },
          { ...SHOWN, title: "Rome ".repeat(205) },
          { ...SHOWN, until: SHOWN.from },
          '{"title": "Rome", "from": Rome}',
        ]) {
          const response = await post(app, url, body);
          expect(response.statusCode, JSON.stringify(body)).toBe(400);
          expect(errorOf(response).code).toBe("body_invalid");
          expect(response.body).not.toContain("Rome");
        }
        expect(runtime.calls()).toEqual([]);
      });
    });
  });

  describe("POST /api/originals/import", () => {
    describe("With {}", () => {
      it("importOriginals(false) is called", async () => {
        const { app, stub: runtime } = await rig();
        const response = await post(app, "/api/originals/import", {});
        expect(response.statusCode).toBe(204);
        expect(runtime.importOriginals.mock.calls).toEqual([[false]]);
      });
    });

    describe("With { acceptEmpty: true }", () => {
      it("importOriginals(true) is called", async () => {
        const { app, stub: runtime } = await rig();
        await post(app, "/api/originals/import", { acceptEmpty: true });
        expect(runtime.importOriginals.mock.calls).toEqual([[true]]);
      });
    });

    describe("With the runtime refusing with code no_originals_copy", () => {
      it("answers 409 with code no_originals_copy", async () => {
        const { app, stub: runtime } = await rig();
        runtime.importOriginals.mockRejectedValue(new HeatmasterError("no_originals_copy"));
        const response = await post(app, "/api/originals/import", {});
        expect(response.statusCode).toBe(409);
        expect(errorOf(response).code).toBe("no_originals_copy");
      });
    });
  });

  describe("GET /api/diagnostics", () => {
    describe("Always", () => {
      it("answers what diagnostics() returns, as JSON", async () => {
        const { app, stub: runtime } = await rig();
        runtime.diagnostics.mockReturnValue({ links: { z2m: true }, n: 3 });
        const response = await app.inject({ method: "GET", url: "/api/diagnostics" });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ links: { z2m: true }, n: 3 });
      });
    });
  });

  describe("GET /api/events", () => {
    describe("On connect", () => {
      it("the first message is { type: state, state } with stateView of the snapshot", async () => {
        const { app, stub: runtime } = await rig();
        const snapshot = snapshotOf({ revision: 11 });
        runtime.snapshot.mockReturnValue(snapshot);
        const seen = await connect(app);
        await vi.waitFor(() => {
          expect(seen.messages).toHaveLength(1);
        });
        expect(seen.messages[0]).toEqual({
          type: "state",
          state: JSON.parse(JSON.stringify(stateView(snapshot))) as StateView,
        });
      });
    });

    describe("When the runtime's listener is called", () => {
      it("every open socket receives one state message", async () => {
        const { app, stub: runtime } = await rig();
        const first = await connect(app);
        const second = await connect(app);
        await vi.waitFor(() => {
          expect(first.messages).toHaveLength(1);
          expect(second.messages).toHaveLength(1);
        });
        runtime.listeners[0]?.(snapshotOf({ revision: 12 }));
        await vi.waitFor(() => {
          expect(first.messages).toHaveLength(2);
          expect(second.messages).toHaveLength(2);
        });
        expect(revisionOf(first.messages[1])).toBe(12);
        expect(revisionOf(second.messages[1])).toBe(12);
      });

      it("the state is built once, not once per socket", async () => {
        const { app, stub: runtime } = await rig();
        const first = await connect(app);
        const second = await connect(app);
        await vi.waitFor(() => {
          expect(first.messages).toHaveLength(1);
          expect(second.messages).toHaveLength(1);
        });
        let reads = 0;
        const counted = snapshotOf();
        Object.defineProperty(counted, "revision", {
          get() {
            reads += 1;
            return 1;
          },
        });
        runtime.listeners[0]?.(counted);
        await vi.waitFor(() => {
          expect(second.messages).toHaveLength(2);
        });
        expect(reads).toBe(1);
      });

      it("the runtime is subscribed once, however many sockets are open", async () => {
        const { app, stub: runtime } = await rig();
        await connect(app);
        await connect(app);
        expect(runtime.subscribe).toHaveBeenCalledTimes(1);
      });
    });

    describe("With two sockets, one of them closed", () => {
      it("the open one still receives messages", async () => {
        const { app, stub: runtime } = await rig();
        const closing = await connect(app);
        const staying = await connect(app);
        closing.socket.terminate();
        await vi.waitFor(() => {
          expect(app.websocketServer.clients.size).toBe(1);
        });
        runtime.listeners[0]?.(snapshotOf({ revision: 13 }));
        await vi.waitFor(() => {
          expect(revisionOf(staying.messages.at(-1))).toBe(13);
        });
      });

      it("the closed one is forgotten", async () => {
        const { app, stub: runtime } = await rig();
        const only = await connect(app);
        only.socket.terminate();
        await vi.waitFor(() => {
          expect(runtime.unsubscribe).toHaveBeenCalledTimes(1);
        });
        expect(app.websocketServer.clients.size).toBe(0);
      });
    });

    describe("With a socket that has more than EVENTS_BUFFER_LIMIT waiting", () => {
      it("it is closed with code 1013 and the others still receive messages", async () => {
        const { app, stub: runtime } = await rig();
        const slow = await connect(app);
        const fast = await connect(app);
        await vi.waitFor(() => {
          expect(app.websocketServer.clients.size).toBe(2);
          expect(fast.messages).toHaveLength(1);
        });
        const [victim] = [...app.websocketServer.clients];
        Object.defineProperty(victim, "bufferedAmount", { value: EVENTS_BUFFER_LIMIT + 1 });
        runtime.listeners[0]?.(snapshotOf({ revision: 14 }));
        await vi.waitFor(() => {
          expect(revisionOf(fast.messages.at(-1))).toBe(14);
          expect([slow.closed()].filter((code) => code === 1013)).toHaveLength(1);
        });
      });
    });

    describe("With an open socket and no change of the state", () => {
      it("sends a ping every 30 seconds", async () => {
        const { app, clock } = await rig();
        const seen = await connect(app);
        await vi.waitFor(() => {
          expect(seen.messages).toHaveLength(1);
        });
        for (let round = 1; round <= 2; round += 1) {
          clock.advance(EVENTS_PING_MS);
          await vi.waitFor(() => {
            expect(seen.messages).toHaveLength(1 + round);
          });
          expect(seen.messages.at(-1)).toEqual({ type: "ping" });
        }
      });
    });

    describe("With no open socket", () => {
      it("runs no timer", async () => {
        const { app, clock } = await rig();
        expect(clock.pending()).toBe(0);
        const first = await connect(app);
        const second = await connect(app);
        expect(clock.dueIn()).toEqual([EVENTS_PING_MS]);
        first.socket.terminate();
        await vi.waitFor(() => {
          expect(app.websocketServer.clients.size).toBe(1);
        });
        expect(clock.pending()).toBe(1);
        second.socket.terminate();
        await vi.waitFor(() => {
          expect(clock.pending()).toBe(0);
        });
      });
    });

    describe("With a socket that does not take its messages", () => {
      it("closes it, as it does for states", async () => {
        const { app, clock } = await rig();
        const slow = await connect(app);
        const fast = await connect(app);
        await vi.waitFor(() => {
          expect(app.websocketServer.clients.size).toBe(2);
          expect(fast.messages).toHaveLength(1);
        });
        const [victim] = [...app.websocketServer.clients];
        Object.defineProperty(victim, "bufferedAmount", { value: EVENTS_BUFFER_LIMIT + 1 });
        clock.advance(EVENTS_PING_MS);
        await vi.waitFor(() => {
          expect(fast.messages.at(-1)).toEqual({ type: "ping" });
          expect(slow.closed()).toBe(1013);
        });
      });
    });

    describe("With a message sent by the client", () => {
      it("nothing happens", async () => {
        const { app, stub: runtime } = await rig();
        const seen = await connect(app);
        await vi.waitFor(() => {
          expect(seen.messages).toHaveLength(1);
        });
        const before = runtime.calls();
        seen.socket.send('{"type":"hello"}');
        runtime.listeners[0]?.(snapshotOf({ revision: 15 }));
        await vi.waitFor(() => {
          expect(seen.messages).toHaveLength(2);
        });
        expect(seen.closed()).toBeUndefined();
        expect(runtime.calls()).toEqual(before);
      });
    });

    describe("When the API is closed", () => {
      it("every socket is closed with code 1001", async () => {
        const { app } = await rig();
        const first = await connect(app);
        const second = await connect(app);
        await app.close();
        await vi.waitFor(() => {
          expect(first.closed()).toBe(1001);
          expect(second.closed()).toBe(1001);
        });
      });

      it("the runtime's listener is removed and no timer remains", async () => {
        const { app, stub: runtime, clock } = await rig();
        await connect(app);
        await app.close();
        expect(runtime.unsubscribe).toHaveBeenCalledTimes(1);
        expect(clock.pending()).toBe(0);
      });
    });
  });

  describe("handlers", () => {
    describe("For every route in the table", () => {
      const rows: readonly (readonly [string, string, unknown, string])[] = [
        ["GET", "/api/state", undefined, "snapshot"],
        ["GET", "/api/config", undefined, "exportConfig"],
        ["POST", "/api/config/preview", { config: DOCUMENT }, "preview"],
        ["POST", "/api/config", { config: DOCUMENT }, "apply"],
        ["POST", "/api/hold", { on: true }, "setHold"],
        ["POST", "/api/resync", {}, "resync"],
        ["POST", `/api/valves/${VALVE}/refresh`, {}, "refreshValve"],
        ["POST", `/api/valves/${VALVE}/restore`, {}, "restoreValve"],
        ["POST", `/api/valves/${VALVE}/forget`, {}, "forgetValve"],
        ["POST", "/api/originals/import", {}, "importOriginals"],
        ["POST", `/api/valves/${VALVE}/accept-originals`, {}, "acceptOriginals"],
        ["GET", "/api/diagnostics", undefined, "diagnostics"],
        ["GET", "/api/health", undefined, ""],
        ["POST", "/api/rooms/living/heat", {}, "roomCommand"],
        [
          "POST",
          "/api/rooms/living/choice",
          { kind: "override_end", rule: "manual" },
          "roomChoice",
        ],
        ["POST", "/api/house/child-lock", { policy: "off" }, "houseChildLock"],
        ["POST", "/api/stop-writing", {}, "setHold"],
        ["GET", "/api/ha/entities", undefined, "entities"],
        ["GET", "/api/ha/areas", undefined, "areas"],
        ["GET", "/api/ha/notify-services", undefined, "notifyServices"],
        ["POST", "/api/rooms", { valveId: VALVE, name: "Study" }, "addRoom"],
        ["POST", "/api/rooms/living/valves", { valveId: VALVE }, "addValve"],
      ];

      for (const [method, url, body, expected] of rows) {
        it(`${method} ${url.replace(VALVE, ":id")} calls ${expected === "" ? "no runtime method" : expected}`, async () => {
          const { app, stub: runtime } = await rig();
          const response =
            method === "GET"
              ? await app.inject({ method: "GET", url })
              : await post(app, url, body);
          expect(response.statusCode).toBeLessThan(300);
          const called = runtime.calls().filter((name) => name !== "snapshot");
          expect(called).toEqual(expected === "" || expected === "snapshot" ? [] : [expected]);
        });
      }
    });
  });

  describe("toApiError", () => {
    describe("For each row of the error table", () => {
      it("returns that status, code and data", () => {
        const issues = [{ path: "a", code: "c", message: "m" }];
        expect(toApiError(new ConfigError(issues))).toMatchObject({
          status: 400,
          body: { code: "config_invalid", data: { issues } },
        });
        expect(toApiError(new ChangeRefused("valve_managed", { valveId: "v" }))).toMatchObject({
          status: 409,
          body: { code: "valve_managed", data: { valveId: "v" } },
        });
        expect(toApiError(new HeatmasterError("store_locked", { file: "f" }))).toMatchObject({
          status: 409,
          body: { code: "store_locked", data: { file: "f" } },
        });
        expect(
          toApiError(Object.assign(new Error("too big"), { code: "FST_ERR_CTP_BODY_TOO_LARGE" })),
        ).toMatchObject({ status: 413, body: { code: "body_too_large", data: {} } });
        expect(
          toApiError(
            Object.assign(new Error("x"), {
              validation: [{ instancePath: "/on", message: "must be boolean" }],
            }),
          ),
        ).toMatchObject({
          status: 400,
          body: {
            code: "body_invalid",
            data: { issues: [{ path: "on", message: "must be boolean" }] },
          },
        });
        expect(
          toApiError(Object.assign(new Error("media"), { code: "FST_ERR_CTP_INVALID_MEDIA_TYPE" })),
        ).toMatchObject({ status: 400, body: { code: "body_invalid" } });
        expect(toApiError(new Error("boom"))).toMatchObject({
          status: 500,
          body: { code: "internal", data: {} },
        });
      });
    });

    describe('With an error that is none of the three classes, whatever its code field holds ("room_unknown", "Bad Code", 42)', () => {
      it("returns 500 with code internal", () => {
        for (const code of ["room_unknown", "Bad Code", 42]) {
          const result = toApiError(Object.assign(new Error("x"), { code }));
          expect(result.status).toBe(500);
          expect(result.body.code).toBe("internal");
        }
        expect(toApiError("a string").status).toBe(500);
        expect(toApiError(undefined).body.code).toBe("internal");
      });
    });

    describe("With a HeatmasterError built without data", () => {
      it("data is {}", () => {
        expect(toApiError(new HeatmasterError("room_unknown")).body.data).toEqual({});
      });
    });
  });

  describe("end to end (the real runtime, on fake-z2m)", () => {
    const world = {} as { app: FastifyInstance; fake: FakeZ2m };
    const folders: string[] = [];
    const stops: (() => Promise<void>)[] = [];

    const IEEE = "0xa1";
    const TRVZB_STATE = {
      temperature_sensor_select: "local_temperature",
      system_mode: "auto",
      occupied_heating_setpoint: 17,
      frost_protection_temperature: 7,
      open_window: "OFF",
      local_temperature: 19.3,
      battery: 90,
    };

    const document = {
      settings: { hold_writes: true, timezone: "Europe/Amsterdam" },
      schedules: [
        {
          id: "main",
          name: "Main",
          week: [{ days: "all", temperature: { "00:00": 16, "07:00": 20 } }],
        },
      ],
      default_schedule: "main",
      rooms: { living: {} },
    };

    const state = async (): Promise<StateView> =>
      (await world.app.inject({ method: "GET", url: "/api/state" })).json<StateView>();

    beforeAll(async () => {
      const fake = await startFakeZ2m();
      stops.push(() => fake.stop());
      fake.addDevice({ ieee: IEEE, name: "living/valve", modelId: "TRVZB" }, TRVZB_STATE);
      const dataDir = mkdtempSync(path.join(os.tmpdir(), "heatmaster-api-"));
      const publicDir = mkdtempSync(path.join(os.tmpdir(), "heatmaster-api-"));
      folders.push(dataDir, publicDir);
      const clock = createManualClock(Date.UTC(2026, 10, 16, 9, 0, 0));
      const mqtt = createMqttClient(
        { url: fake.url, username: undefined, password: undefined, clientId: undefined },
        clock,
      );
      // Home Assistant puts the valve's device in the area living.
      const ha = createStubHaLink();
      ha.setSnapshot({
        areas: new Map([["living", { name: "Living", labels: [] }]]),
        valveAreas: new Map([[`z2m:${IEEE}`, "living"]]),
        entities: new Map(),
        labels: new Map(),
      });
      const runtime = createRuntime({
        configStore: createConfigStore(dataDir, clock),
        ledgerStore: createLedgerStore({ dataDir, publicDir }, clock, "test"),
        pacingStore: createPacingStore(dataDir),
        thermostatStore: createThermostatStore(dataDir, clock),
        transports: buildTransports(mqtt, { baseTopic: "zigbee2mqtt" }),
        ha,
        onHaUp: () => undefined,
        clock,
        processTimeZone: "Europe/Amsterdam",
        log: {
          debug: () => undefined,
          info: () => undefined,
          warn: () => undefined,
          error: () => undefined,
        },
      });
      const app = buildApi({
        runtime,
        ready: () => true,
        mqttFault: () => mqtt.fault(),
        version: "t",
        roles: rolesOf(ADMIN),
        clock,
      });
      await app.ready();
      stops.push(() => app.close());
      await mqtt.connect();
      await runtime.start();
      stops.push(async () => {
        await runtime.stop();
        await mqtt.end();
      });
      world.app = app;
      world.fake = fake;
      fake.speak(IEEE);
      await vi.waitFor(
        async () => {
          const current = await state();
          if (!current.unassigned.some((valve) => valve.observed)) fake.republish(IEEE);
          expect(current.unassigned.some((valve) => valve.observed)).toBe(true);
        },
        { timeout: 10 * 1000, interval: 5 },
      );
    });

    afterAll(async () => {
      for (const stop of stops.splice(0).reverse()) await stop();
      for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
    });

    describe("With one TRVZB on the fake bridge that has reported", () => {
      it("GET /api/state lists it with supported true, in its area's room that is not managed yet, and no membership", async () => {
        const current = await state();
        const valve = current.valves.find((v) => v.valveId === `z2m:${IEEE}`);
        expect(valve).toMatchObject({ supported: true, name: "living/valve", roomId: "living" });
        expect(Object.hasOwn(valve ?? {}, "membership")).toBe(false);
        expect(current.rooms).toMatchObject([{ roomId: "living", managed: false }]);
      });

      it("POST /api/config/preview with a room for it answers one joining valve and its planned writes", async () => {
        const response = await post(world.app, "/api/config/preview", { config: document });
        expect(response.statusCode).toBe(200);
        const planned = response.json<PlanView>();
        expect(planned.applied).toBe(false);
        expect(planned.joining.map((j) => j.valveId)).toEqual([`z2m:${IEEE}`]);
        expect(planned.writes.length).toBeGreaterThan(0);
      });

      it("POST /api/config with the document holding version 3 applies it as without the key: applied true and revision 1", async () => {
        const response = await post(world.app, "/api/config", {
          config: { ...document, version: 3 },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json<PlanView>()).toMatchObject({ applied: true, revision: 1 });
      });

      it("GET /api/state then shows the room and the valve as managed", async () => {
        const after = await state();
        expect(after.rooms.map((room) => room.roomId)).toEqual(["living"]);
        expect(after.valves.find((v) => v.valveId === `z2m:${IEEE}`)).toMatchObject({
          roomId: "living",
          membership: "managed",
        });
      });

      it("GET /api/config returns the applied document, and no key named releasing", async () => {
        const response = await world.app.inject({ method: "GET", url: "/api/config" });
        const exported = response.json<{ revision: number; config: Record<string, unknown> }>();
        expect(exported.revision).toBe(1);
        expect(exported.config).not.toHaveProperty("version");
        expect(exported.config).toMatchObject({
          settings: { timezone: "Europe/Amsterdam" },
          schedules: [{ id: "main", name: "Main", week: document.schedules[0]?.week }],
          default_schedule: "main",
        });
        expect(response.body).not.toContain("releasing");
      });

      it("GET /api/config shows the week as blocks of days, and no version, in the YAML text", async () => {
        const response = await world.app.inject({ method: "GET", url: "/api/config" });
        const { yaml } = response.json<{ yaml: string }>();
        expect(yaml).not.toMatch(/^version:/m);
        expect(yaml).toContain("days: all");
        expect(yaml).toContain('"07:00": 20');
        expect(yaml).not.toContain("default_week");
      });
    });
  });
});

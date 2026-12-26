import type { Origin } from "@heatmaster/core";
import type { FastifyBaseLogger } from "fastify";
import pkg from "../package.json" with { type: "json" };
import { buildApi, startApi, type ApiRuntime } from "./api.ts";
import { systemClock, type Clock } from "./clock.ts";
import { buildHaLink, type HaLink, type HaLog } from "./ha-link.ts";
import { createDiscovery, type Discovery } from "./discovery.ts";
import { createMqttClient, DEFAULT_TUNING, type MqttClient } from "./mqtt.ts";
import { keepFilesOfOlderVersion } from "./older-version.ts";
import { loadOptions, OptionsError, redactOptions, type Options } from "./options.ts";
import { createRoleResolver } from "./roles.ts";
import { createRuntime, type HeatmasterRuntime, type RuntimeLog } from "./runtime.ts";
import {
  createConfigStore,
  createLedgerStore,
  createPacingStore,
  createThermostatStore,
  removeLeftovers,
} from "./stores.ts";
import { stateView } from "./views.ts";
import { buildTransports } from "./z2m.ts";

export type Running = Readonly<{
  runtime: HeatmasterRuntime;
  discovery: Discovery;
  stop(): Promise<void>;
}>;

/** What a command from the room's Home Assistant climate entity is made by. */
const CLIMATE_ORIGIN: Origin = { source: "climate", valveId: undefined };

/** The runtime's and the Home Assistant link's log lines go through Fastify's logger. */
function runtimeLog(logger: FastifyBaseLogger): RuntimeLog & HaLog {
  return {
    debug: (message, data) => {
      logger.debug(data ?? {}, message);
    },
    info: (message, data) => {
      logger.info(data ?? {}, message);
    },
    warn: (message, data) => {
      logger.warn(data ?? {}, message);
    },
    error: (message, data) => {
      logger.error(data ?? {}, message);
    },
  };
}

/** The API's view of a runtime that does not exist yet: every call goes to it once it does. */
function lateRuntime(current: () => HeatmasterRuntime): ApiRuntime {
  return {
    snapshot: () => current().snapshot(),
    subscribe: (listener) => current().subscribe(listener),
    apply: (raw, options) => current().apply(raw, options),
    preview: (raw, options) => current().preview(raw, options),
    exportConfig: () => current().exportConfig(),
    resync: (roomId) => current().resync(roomId),
    refreshValve: (valveId) => current().refreshValve(valveId),
    restoreValve: (valveId) => current().restoreValve(valveId),
    forgetValve: (valveId) => current().forgetValve(valveId),
    importOriginals: (acceptEmpty) => current().importOriginals(acceptEmpty),
    acceptOriginals: (valveId) => current().acceptOriginals(valveId),
    setHold: (on) => current().setHold(on),
    setHeatNetworkArmed: (networkId, armed) => current().setHeatNetworkArmed(networkId, armed),
    diagnostics: () => current().diagnostics(),
    roomCommand: (roomId, command, origin) => current().roomCommand(roomId, command, origin),
    resetThermostats: () => current().resetThermostats(),
    seasonCommand: (choice) => current().seasonCommand(choice),
    houseModeCommand: (choice, until) => current().houseModeCommand(choice, until),
    vacationCommand: (range) => current().vacationCommand(range),
    ignoreEventCommand: (event) => current().ignoreEventCommand(event),
    roomChoice: (roomId, choice) => current().roomChoice(roomId, choice),
    houseChildLock: (policy) => current().houseChildLock(policy),
    entities: (filter) => current().entities(filter),
    areas: () => current().areas(),
    notifyServices: () => current().notifyServices(),
    addRoom: (target, valveId) => current().addRoom(target, valveId),
    addValve: (roomId, valveId) => current().addValve(roomId, valveId),
  };
}

/**
 * Starts the API, with `ready` false, removes what an interrupted save left behind, keeps the files
 * of an older version, and starts the MQTT client, the transports, the Home Assistant link, the stores and the runtime; `ready` turns true
 * when all of that has started. `logger` false silences Fastify's logger (tests).
 */
export async function start(
  options: Options,
  clock: Clock = systemClock,
  logger = true,
): Promise<Running> {
  let ready = false;
  // Set once the API listens: the API is built before the things it will talk to.
  const late: { mqtt?: MqttClient; runtime?: HeatmasterRuntime; ha?: HaLink | undefined } = {};
  let unsubscribe: (() => void) | undefined;
  // Without a Home Assistant link there is nobody to ask: every ingress user is family.
  const roles = createRoleResolver(
    options.ha === undefined
      ? undefined
      : (userId) => late.ha?.userGroups(userId) ?? Promise.resolve(undefined),
    clock,
  );
  const app = buildApi(
    {
      runtime: lateRuntime(() => {
        if (late.runtime === undefined) throw new Error("the runtime has not been built yet");
        return late.runtime;
      }),
      ready: () => ready,
      mqttFault: () => late.mqtt?.fault(),
      version: pkg.version,
      roles,
      clock,
    },
    logger,
  );
  await startApi(app, options.port);
  const log = runtimeLog(app.log);
  // Before the stores exist, so nothing can save yet. The leftovers go first, as they hold space.
  await removeLeftovers(options);
  await keepFilesOfOlderVersion(options, pkg.version, log);
  const mqtt = createMqttClient(options.mqtt, clock, DEFAULT_TUNING, log);
  late.mqtt = mqtt;
  const ha = buildHaLink(options.ha, clock, log);
  late.ha = ha;
  const runtime = createRuntime({
    configStore: createConfigStore(options.dataDir, clock),
    pacingStore: createPacingStore(options.dataDir),
    thermostatStore: createThermostatStore(options.dataDir, clock),
    ledgerStore: createLedgerStore(
      { dataDir: options.dataDir, publicDir: options.publicDir },
      clock,
      pkg.version,
    ),
    transports: buildTransports(mqtt, options.z2m),
    ha,
    onHaUp: () => {
      roles.linkBack();
    },
    clock,
    processTimeZone: Temporal.Now.timeZoneId(),
    log,
  });
  late.runtime = runtime;
  const discovery = createDiscovery({
    mqtt,
    stopWriting: () => runtime.setHold(true),
    roomCommand: (roomId, command) => runtime.roomCommand(roomId, command, CLIMATE_ORIGIN),
    roomChoice: (roomId, choice) => runtime.roomChoice(roomId, choice),
    seasonChoice: (choice) => runtime.seasonCommand(choice),
    houseChoice: (choice) => runtime.houseModeCommand(choice),
    houseChildLock: (policy) => runtime.houseChildLock(policy),
    vacation: (range) => runtime.vacationCommand(range),
    options: { prefix: options.discoveryPrefix, version: pkg.version },
    log,
  });
  const shutdown = async (): Promise<void> => {
    ready = false;
    unsubscribe?.();
    try {
      await discovery.stop();
    } finally {
      await stopRest();
    }
  };
  const stopRest = async (): Promise<void> => {
    try {
      await runtime.stop();
    } finally {
      try {
        await mqtt.end();
      } finally {
        await app.close();
      }
    }
  };
  try {
    await mqtt.connect();
    await runtime.start();
    // The runtime's first tick has run already, so the first state is given by hand.
    await discovery.start();
    unsubscribe = runtime.subscribe((snapshot) => {
      void discovery.sync(stateView(snapshot));
    });
    await discovery.sync(stateView(runtime.snapshot()));
    ready = true;
  } catch (error) {
    await shutdown();
    throw error;
  }
  let stopping: Promise<void> | undefined;
  return {
    runtime,
    discovery,
    stop: () => (stopping ??= shutdown()),
  };
}

/** The exit code for options that cannot be used (BSD sysexits EX_CONFIG): a restart cannot fix it. */
export const EXIT_BAD_OPTIONS = 78;

function loadOptionsOrExit(): Options {
  try {
    return loadOptions(process.env);
  } catch (error) {
    if (error instanceof OptionsError) {
      for (const issue of error.issues) console.error(`${issue.message} (${issue.code})`);
      process.exit(EXIT_BAD_OPTIONS);
    }
    console.error(error);
    process.exit(1);
  }
}

async function run(): Promise<void> {
  const options = loadOptionsOrExit();
  console.log(
    JSON.stringify({ level: "info", msg: "heatmaster starting", options: redactOptions(options) }),
  );
  // Handlers come first, so a signal that arrives while the server is starting is not lost.
  const startup = start(options);
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    startup.then(
      async (running) => {
        try {
          await running.stop();
        } catch (error) {
          console.error(error);
          process.exit(1);
        }
        // Exit, do not wait: the Home Assistant library's reconnect timer (up to 5 s) outlives the
        // link's stop.
        process.exit(0);
      },
      () => {
        // The start failed. The `await startup` below was registered first, so it has already
        // logged the error by the time this runs.
        process.exit(1);
      },
    );
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  // Registered before any signal can arrive, so a failed start is logged before the shutdown
  // handler above gets to exit.
  try {
    await startup;
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

if (import.meta.main) {
  void run();
}

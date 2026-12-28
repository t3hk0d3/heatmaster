import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket as WsWebSocket } from "ws";
import type { LabelOp } from "@heatmaster/core";
import { LABEL_WRITES, startFakeHa, type FakeHa } from "../test/fake-ha.ts";
import { createManualClock, type ManualClock } from "../test/manual-clock.ts";
import { rejectionOf } from "../test/rejection.ts";
import { CALENDAR_MAX_AHEAD_MS, CALENDAR_READ_MS, CALENDAR_TIMEOUT_MS } from "./ha-calendar.ts";
import {
  HA_CONNECT_TIMEOUT_MS,
  HA_LABEL_TIMEOUT_MS,
  HA_PING_MS,
  HA_POLL_MS,
  HA_RETRY_MS,
  buildHaLink,
  createHaLink,
  outdoorCelsius,
  parseOutdoorHistory,
  parsePresenceHistory,
  type HaEvent,
  type HaLink,
  type LabelWriteResult,
} from "./ha-link.ts";

// Below vitest's own 5 s test timeout, so a failed wait shows as an assertion, not a time-out.
const WAIT = { timeout: 4000, interval: 5 };
const SLOW = 20000;
const T = Date.UTC(2026, 10, 15, 12, 0, 0);
const C = { unit_of_measurement: "°C", device_class: "temperature", friendly_name: "Bathroom" };
const TEMP = "sensor.temp";
const HUM = "sensor.hum";
const BAT = "sensor.bat";
const LOAD_COMMANDS = [
  "get_config",
  "config/entity_registry/list",
  "config/device_registry/list",
  "config/area_registry/list",
  "config/label_registry/list",
  "get_services",
  "get_states",
];

/** How long a ping waits for its answer (K3). */
const HA_PING_ANSWER_MS = 10 * 1000;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function until(check: () => void | Promise<void>): Promise<void> {
  return vi.waitFor(check, WAIT);
}

/** One device with a temperature, a humidity and a battery entity. */
function seed(ha: FakeHa): void {
  ha.setDevice({ id: "d1", identifiers: [["mqtt", "zigbee2mqtt_0xaaa"]] });
  for (const id of [TEMP, HUM, BAT]) ha.setEntity({ entity_id: id, device_id: "d1" });
  ha.setState(TEMP, "19.6", C, T);
  ha.setState(HUM, "55", { device_class: "humidity", unit_of_measurement: "%" }, T - 10_000);
  ha.setState(BAT, "90", { device_class: "battery", unit_of_measurement: "%" }, T - 20_000);
}

type World = Readonly<{
  ha: FakeHa;
  clock: ManualClock;
  link: HaLink;
  events: HaEvent[];
  warnings: string[];
  kinds(): string[];
  /** The `changed` events that were not caused by `sync`. */
  changedCount(): number;
  /** Moves the probe sensor and waits for its `changed`: everything sent before it has arrived. */
  sync(): Promise<void>;
}>;

async function world(
  options: Readonly<{
    seed?: (ha: FakeHa) => void;
    watch?: readonly string[];
    probe?: boolean;
    start?: boolean;
    token?: string;
  }> = {},
): Promise<World> {
  const ha = await startFakeHa(options.token === undefined ? {} : { token: options.token });
  cleanups.push(() => ha.stop());
  (options.seed ?? seed)(ha);
  const clock = createManualClock(T);
  const warnings: string[] = [];
  const link = createHaLink({ url: ha.url, token: "test-token" }, clock, {
    warn: (message) => warnings.push(message),
  });
  cleanups.push(() => link.stop());
  const events: HaEvent[] = [];
  let syncs = 0;
  const probe = options.probe === true;
  const watch = [...(options.watch ?? [TEMP]), ...(probe ? ["sensor.probe"] : [])];
  link.watch(new Set(watch));
  if (options.start !== false) {
    link.start((event) => events.push(event));
    await until(() => {
      expect(link.state()).toBe("up");
    });
  }
  const count = (): number => events.filter((event) => event.kind === "changed").length;
  return {
    ha,
    clock,
    link,
    events,
    warnings,
    kinds: () => events.map((event) => event.kind),
    changedCount: () => count() - syncs,
    async sync() {
      syncs += 1;
      ha.setState("sensor.probe", String(syncs), C, T + syncs);
      await until(() => {
        expect(link.sensor("sensor.probe")?.celsius).toBe(syncs);
      });
    },
  };
}

function startOn(w: World): void {
  w.link.start((event) => w.events.push(event));
}

/** Waits until everything Home Assistant answers to what the link has sent so far has arrived. */
async function answersArrive(w: World): Promise<void> {
  // Home Assistant answers one connection's commands in order.
  await w.link.userGroups("nobody");
}

/**
 * Lets time pass as it does in a house: from timer to timer, each ping answered before the next one.
 * A single `advance` over some minutes gives no answer the time to arrive.
 */
async function pass(w: World, ms: number): Promise<void> {
  for (let left = ms; left > 0;) {
    const step = Math.min(left, w.clock.dueIn()[0] ?? left);
    w.clock.advance(step);
    left -= step;
    await answersArrive(w);
  }
}

const celsiusOf = (w: World, id = TEMP): number | undefined => w.link.sensor(id)?.celsius;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const NINE = T - 3 * HOUR_MS;
const TEN = T - 2 * HOUR_MS;
const ELEVEN = T - HOUR_MS;
const OUTDOOR = "weather.home";
const HISTORY_FIXTURE = path.resolve(
  import.meta.dirname,
  "../test/fixtures/ha/outdoor-history.json",
);
const weather = (celsius: number): Readonly<Record<string, unknown>> => ({
  temperature: celsius,
  temperature_unit: "°C",
  friendly_name: "Home",
});

/**
 * The link watching the outdoor source from its start (6 °C since 09:00 unless the entity is
 * another), up and with its first backfill sent.
 */
async function watching(
  options: Readonly<{ entityId?: string; windowMs?: number }> = {},
): Promise<World> {
  const w = await world({
    start: false,
    seed: (ha) => {
      seed(ha);
      ha.setState(OUTDOOR, "cloudy", weather(6), NINE);
    },
  });
  w.link.watchOutdoor(options.entityId ?? OUTDOOR, options.windowMs ?? DAY_MS);
  startOn(w);
  await until(() => {
    expect(w.link.state()).toBe("up");
    expect(w.ha.histories()).toHaveLength(1);
  });
  return w;
}

describe("ha-link", () => {
  describe("buildHaLink", () => {
    describe("With options undefined", () => {
      it("returns undefined", () => {
        expect(buildHaLink(undefined, createManualClock(T))).toBeUndefined();
      });
    });

    describe("With a url and a token", () => {
      it("returns a link in state connecting", () => {
        const link = buildHaLink({ url: "http://127.0.0.1:1", token: "t" }, createManualClock(T));
        expect(link?.state()).toBe("connecting");
        expect(link?.up()).toBe(false);
      });

      it("nothing is sent before start", async () => {
        const ha = await startFakeHa();
        cleanups.push(() => ha.stop());
        const clock = createManualClock(T);
        buildHaLink({ url: ha.url, token: "test-token" }, clock);
        clock.advance(HA_POLL_MS);
        await Promise.resolve();
        expect(ha.upgrades()).toEqual([]);
        expect(ha.requests()).toEqual([]);
        expect(clock.pending()).toBe(0);
      });
    });
  });

  describe("start", () => {
    describe("With a reachable Home Assistant and a good token", () => {
      it("state becomes up and one link_up is sent", async () => {
        const w = await world();
        expect(w.link.up()).toBe(true);
        expect(w.kinds()).toEqual(["link_up"]);
      });

      it("the connection was made to <url>/api/websocket and the token was sent in the auth message", async () => {
        const w = await world();
        expect(w.ha.upgrades()).toEqual(["/api/websocket"]);
        expect(w.ha.tokens()).toEqual(["test-token"]);
      });

      it("no WebSocket polyfill is installed: the global one of Node is used", async () => {
        const w = await world();
        expect(w.link.up()).toBe(true);
        expect(typeof globalThis.WebSocket).toBe("function");
        expect(globalThis.WebSocket).not.toBe(WsWebSocket);
      });
    });

    describe("With Home Assistant unreachable", () => {
      it("state stays connecting", async () => {
        const w = await world({ start: false });
        w.ha.refuseConnections(true);
        startOn(w);
        await until(() => {
          expect(w.ha.upgrades()).toHaveLength(1);
          expect(w.clock.dueIn()).toEqual([HA_RETRY_MS]);
        });
        expect(w.link.state()).toBe("connecting");
      });

      it("a new attempt is made each time HA_RETRY_MS passes", async () => {
        const w = await world({ start: false });
        w.ha.refuseConnections(true);
        startOn(w);
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          await until(() => {
            expect(w.ha.upgrades()).toHaveLength(attempt);
            expect(w.clock.dueIn()).toEqual([HA_RETRY_MS]);
          });
          w.clock.advance(HA_RETRY_MS - 1);
          expect(w.ha.upgrades()).toHaveLength(attempt);
          w.clock.advance(1);
        }
        await until(() => {
          expect(w.ha.upgrades()).toHaveLength(4);
        });
      });
    });

    describe("When Home Assistant becomes reachable after three failed attempts", () => {
      it("state becomes up", async () => {
        const w = await world({ start: false });
        w.ha.refuseConnections(true);
        startOn(w);
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          await until(() => {
            expect(w.ha.upgrades()).toHaveLength(attempt);
            expect(w.clock.dueIn()).toEqual([HA_RETRY_MS]);
          });
          if (attempt === 3) w.ha.refuseConnections(false);
          w.clock.advance(HA_RETRY_MS);
        }
        await until(() => {
          expect(w.link.state()).toBe("up");
        });
      });
    });

    describe("With a wrong token", () => {
      it("state is auth_invalid", async () => {
        const w = await world({ start: false, token: "other-token" });
        startOn(w);
        await until(() => {
          expect(w.link.state()).toBe("auth_invalid");
        });
      });

      it("no further attempt is made when 10 min pass", async () => {
        const w = await world({ start: false, token: "other-token" });
        startOn(w);
        await until(() => {
          expect(w.link.state()).toBe("auth_invalid");
        });
        w.clock.advance(10 * 60 * 1000);
        expect(w.clock.pending()).toBe(0);
        expect(w.ha.tokens()).toHaveLength(1);
        expect(w.ha.upgrades()).toHaveLength(1);
      });
    });
  });

  describe("reconnect", () => {
    describe("When the connection drops", () => {
      it("state is down and link_down is sent", async () => {
        const w = await world();
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.kinds()).toEqual(["link_up", "link_down"]);
      });
    });

    describe("When Home Assistant is back", () => {
      it("the config, the registries and the states are loaded again, then state is up and link_up is sent", async () => {
        const w = await world();
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
        });
        const loads = w.ha.commands().filter((type) => LOAD_COMMANDS.includes(type));
        expect(loads).toEqual([...LOAD_COMMANDS, ...LOAD_COMMANDS]);
        expect(w.link.state()).toBe("up");
      });

      it("a state change of a watched sensor is delivered again", async () => {
        const w = await world();
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
        });
        w.ha.setState(TEMP, "21.5", C, T + 1000);
        await until(() => {
          expect(celsiusOf(w)).toBe(21.5);
        });
        expect(w.changedCount()).toBe(1);
      });
    });

    describe("When the connection drops while the subscriptions are being made", () => {
      it(
        "every event type is subscribed once after the reload",
        async () => {
          const w = await world({ start: false });
          w.ha.failNext("close:subscribe_events");
          startOn(w);
          await until(() => {
            expect(w.ha.accepted()).toBe(1);
            expect(w.ha.openSockets()).toBe(0);
          });
          w.ha.refuseConnections(false);
          await until(() => {
            expect(w.link.state()).toBe("up");
          });
          expect([...w.ha.subscriptions()].sort()).toEqual([
            "area_registry_updated",
            "core_config_updated",
            "device_registry_updated",
            "entity_registry_updated",
            "label_registry_updated",
            "service_registered",
            "service_removed",
            "state_changed",
          ]);
        },
        SLOW,
      );
    });

    describe("When the token is refused on the reconnect", () => {
      it("state is auth_invalid", async () => {
        const w = await world();
        w.ha.setToken("changed");
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("auth_invalid");
        });
      });
    });

    describe("When the connection drops while the registries are being loaded", () => {
      it(
        "state is not up and no link_up is sent",
        async () => {
          const w = await world();
          w.ha.failNext("close:config/entity_registry/list");
          w.ha.dropConnections();
          await until(() => {
            expect(w.ha.commands().filter((type) => type === "get_config")).toHaveLength(2);
            expect(w.ha.openSockets()).toBe(0);
          });
          expect(w.link.state()).toBe("down");
          expect(w.kinds()).toEqual(["link_up", "link_down"]);
        },
        SLOW,
      );

      it(
        "after the next ready the loading runs again, then state is up and one link_up is sent",
        async () => {
          const w = await world();
          w.ha.failNext("close:config/entity_registry/list");
          w.ha.dropConnections();
          await until(() => {
            expect(w.ha.openSockets()).toBe(0);
            expect(w.ha.commands().filter((type) => type === "get_config")).toHaveLength(2);
          });
          w.ha.refuseConnections(false);
          await until(() => {
            expect(w.link.state()).toBe("up");
          });
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
          expect(w.ha.commands().filter((type) => type === "get_states")).toHaveLength(2);
        },
        SLOW,
      );
    });

    describe("When a loading command gets an error result", () => {
      /** Drops the link, changes the zone while it is away and makes the next get_states fail. */
      async function failedLoad(): Promise<World> {
        const w = await world();
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        w.ha.setConfig({ time_zone: "Asia/Tokyo", language: "ja" });
        w.ha.failNext("get_states");
        w.ha.refuseConnections(false);
        await until(() => {
          expect(w.clock.dueIn()).toEqual([HA_RETRY_MS, HA_PING_MS]);
          expect(w.ha.commands().filter((type) => type === "get_states")).toHaveLength(2);
        });
        return w;
      }

      it(
        "state is not up, no link_up is sent, and what was known before is kept",
        async () => {
          const w = await failedLoad();
          expect(w.link.state()).toBe("down");
          expect(w.kinds()).toEqual(["link_up", "link_down"]);
          expect(w.link.house()).toEqual({ timeZone: "Europe/Amsterdam", language: "en" });
        },
        SLOW,
      );

      it(
        "the loading runs again HA_RETRY_MS later, then state is up and one link_up is sent",
        async () => {
          const w = await failedLoad();
          w.clock.advance(HA_RETRY_MS);
          await until(() => {
            expect(w.link.state()).toBe("up");
          });
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
          expect(w.link.house()?.timeZone).toBe("Asia/Tokyo");
        },
        SLOW,
      );
    });
  });

  describe("connect", () => {
    const logins = (w: World): number => w.ha.commands().filter((type) => type === "auth").length;

    describe("With a socket that opens and never answers the login", () => {
      it("gives up after 20 seconds, closes that socket and tries again", async () => {
        const w = await world({ start: false });
        w.ha.silence(true);
        startOn(w);
        await until(() => {
          expect(logins(w)).toBe(1);
        });
        w.clock.advance(HA_CONNECT_TIMEOUT_MS - 1);
        expect(w.clock.dueIn()).toEqual([1]);
        expect(w.ha.openSockets()).toBe(1);
        w.clock.advance(1);
        await until(() => {
          expect(w.ha.openSockets()).toBe(0);
          expect(w.clock.dueIn()).toEqual([HA_RETRY_MS]);
        });
        w.ha.silence(false);
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(w.link.state()).toBe("up");
        });
        expect(w.ha.upgrades()).toHaveLength(2);
        expect(w.ha.openSockets()).toBe(1);
      });
    });

    describe("With the same at a reconnect", () => {
      it(
        "does the same",
        async () => {
          const w = await world();
          w.ha.silence(true);
          w.ha.dropConnections();
          await until(() => {
            expect(logins(w)).toBe(2);
          });
          w.clock.advance(HA_CONNECT_TIMEOUT_MS - 1);
          expect(w.clock.dueIn()).toEqual([1]);
          expect(w.ha.openSockets()).toBe(1);
          w.clock.advance(1);
          await until(() => {
            expect(w.ha.openSockets()).toBe(0);
          });
          w.ha.silence(false);
          await until(() => {
            expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
          });
          expect(w.ha.upgrades()).toHaveLength(3);
          expect(w.ha.openSockets()).toBe(1);
        },
        SLOW,
      );
    });

    describe("With a refused login", () => {
      it("does not try again, as today", async () => {
        const w = await world({ start: false, token: "other-token" });
        startOn(w);
        await until(() => {
          expect(w.link.state()).toBe("auth_invalid");
        });
        expect(w.clock.pending()).toBe(0);
        w.clock.advance(HA_CONNECT_TIMEOUT_MS + HA_RETRY_MS);
        expect(w.ha.upgrades()).toHaveLength(1);
        await until(() => {
          expect(w.ha.openSockets()).toBe(0);
        });
      });
    });

    describe("With an answer to the login that is not JSON", () => {
      it("gives up at once, closes that socket and tries again", async () => {
        const w = await world({ start: false });
        w.ha.failNext("garble:auth");
        startOn(w);
        await until(() => {
          expect(w.ha.openSockets()).toBe(0);
          expect(w.clock.dueIn()).toEqual([HA_RETRY_MS]);
        });
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(w.link.state()).toBe("up");
        });
        expect(w.ha.upgrades()).toHaveLength(2);
        expect(w.ha.openSockets()).toBe(1);
      });
    });

    describe("With the link stopped before the login is answered", () => {
      it("closes that socket and leaves no timer", async () => {
        const w = await world({ start: false });
        w.ha.silence(true);
        startOn(w);
        await until(() => {
          expect(logins(w)).toBe(1);
        });
        await w.link.stop();
        expect(w.clock.pending()).toBe(0);
        await until(() => {
          expect(w.ha.openSockets()).toBe(0);
        });
      });

      it(
        "does the same at a reconnect",
        async () => {
          const w = await world();
          w.ha.silence(true);
          w.ha.dropConnections();
          await until(() => {
            expect(logins(w)).toBe(2);
          });
          await w.link.stop();
          expect(w.clock.pending()).toBe(0);
          await until(() => {
            expect(w.ha.openSockets()).toBe(0);
          });
        },
        SLOW,
      );
    });
  });

  describe("ping", () => {
    const pings = (w: World): number => w.ha.commands().filter((type) => type === "ping").length;

    /** Moves the clock to the next ping, which Home Assistant receives and never answers. */
    async function unansweredPing(w: World, afterMs = HA_PING_MS): Promise<void> {
      const before = pings(w);
      w.ha.failNext("stall:ping");
      w.clock.advance(afterMs);
      await until(() => {
        expect(pings(w)).toBe(before + 1);
      });
    }

    /** The link after two pings without an answer, the second one's time limit just over. */
    async function twoUnanswered(): Promise<World> {
      const w = await world();
      await unansweredPing(w);
      await unansweredPing(w);
      expect(w.link.state()).toBe("up");
      w.clock.advance(HA_PING_ANSWER_MS);
      return w;
    }

    describe("While the link answers", () => {
      it("stays up", async () => {
        const w = await world();
        await pass(w, 4 * HA_PING_MS + HA_PING_ANSWER_MS);
        expect(pings(w)).toBe(4);
        expect(w.link.state()).toBe("up");
        expect(w.ha.accepted()).toBe(1);
      });
    });

    describe("After one unanswered ping", () => {
      it("stays up", async () => {
        const w = await world();
        await unansweredPing(w);
        w.clock.advance(HA_PING_ANSWER_MS);
        expect(w.link.state()).toBe("up");
        // An answer starts the count again.
        await pass(w, HA_PING_MS - HA_PING_ANSWER_MS);
        await unansweredPing(w);
        w.clock.advance(HA_PING_ANSWER_MS);
        expect(w.link.state()).toBe("up");
        expect(w.ha.accepted()).toBe(1);
      });
    });

    describe("After two unanswered pings in a row", () => {
      it("reports the link as down", async () => {
        const w = await twoUnanswered();
        expect(w.link.state()).toBe("down");
        expect(w.kinds()).toEqual(["link_up", "link_down"]);
      });

      it("connects again", async () => {
        const w = await twoUnanswered();
        await until(() => {
          expect(w.ha.accepted()).toBe(2);
          expect(w.ha.openSockets()).toBe(1);
        });
      });

      it("reports the link as up after the load", async () => {
        const w = await twoUnanswered();
        await until(() => {
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
        });
        const loads = w.ha.commands().filter((type) => LOAD_COMMANDS.includes(type));
        expect(loads).toEqual([...LOAD_COMMANDS, ...LOAD_COMMANDS]);
      });
    });

    describe("While the first load hangs", () => {
      it("connects again", async () => {
        const w = await world({ start: false });
        w.ha.failNext("stall:get_config");
        startOn(w);
        await until(() => {
          expect(w.ha.commands()).toContain("get_config");
        });
        await unansweredPing(w);
        await unansweredPing(w);
        w.clock.advance(HA_PING_ANSWER_MS);
        await until(() => {
          expect(w.link.state()).toBe("up");
        });
        expect(w.ha.accepted()).toBe(2);
      });
    });

    describe("With a ping still unanswered when the connection was lost", () => {
      it("does not count it against the new connection", async () => {
        const w = await world();
        await unansweredPing(w);
        await unansweredPing(w);
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
        });
        w.clock.advance(HA_PING_ANSWER_MS);
        expect(w.link.state()).toBe("up");
        await unansweredPing(w, HA_PING_MS - HA_PING_ANSWER_MS);
        w.clock.advance(HA_PING_ANSWER_MS);
        expect(w.link.state()).toBe("up");
        expect(w.ha.accepted()).toBe(2);
      });
    });

    describe("After stop", () => {
      it("sends no ping", async () => {
        const w = await world();
        await unansweredPing(w);
        await w.link.stop();
        expect(w.clock.pending()).toBe(0);
        w.clock.advance(HA_PING_MS * 3);
        await until(() => {
          expect(w.ha.openSockets()).toBe(0);
        });
        expect(pings(w)).toBe(1);
      });
    });
  });

  describe("house", () => {
    describe('With get_config answering time_zone "Europe/Amsterdam" and language "ru"', () => {
      it('returns { timeZone: "Europe/Amsterdam", language: "ru" }', async () => {
        const w = await world({ start: false });
        w.ha.setConfig({ time_zone: "Europe/Amsterdam", language: "ru" });
        startOn(w);
        await until(() => {
          expect(w.link.up()).toBe(true);
        });
        expect(w.link.house()).toEqual({ timeZone: "Europe/Amsterdam", language: "ru" });
      });
    });

    describe("Before the first connection", () => {
      it("returns undefined", async () => {
        const w = await world({ start: false });
        expect(w.link.house()).toBeUndefined();
      });
    });

    describe("While the link is down after it was up", () => {
      it("returns the last known value", async () => {
        const w = await world();
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.link.house()).toEqual({ timeZone: "Europe/Amsterdam", language: "en" });
      });
    });

    describe("When the time zone changes in Home Assistant", () => {
      it("house holds the new zone and changed is sent", async () => {
        const w = await world();
        w.ha.setConfig({ time_zone: "Europe/Berlin", language: "en" });
        await until(() => {
          expect(w.link.house()?.timeZone).toBe("Europe/Berlin");
        });
        expect(w.kinds()).toEqual(["link_up", "changed"]);
      });
    });
  });

  describe("ready", () => {
    describe("Before the first loading has finished", () => {
      it("returns false", async () => {
        const w = await world({ start: false });
        expect(w.link.ready()).toBe(false);
        w.ha.failNext("get_states");
        startOn(w);
        await until(() => {
          expect(w.clock.dueIn()).toEqual([HA_RETRY_MS, HA_PING_MS]);
        });
        expect(w.link.ready()).toBe(false);
        expect(w.link.state()).toBe("connecting");
        expect(w.kinds()).toEqual([]);
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(w.link.state()).toBe("up");
        });
        expect(w.kinds()).toEqual(["link_up"]);
      });
    });

    describe("After it", () => {
      it("returns true, also while the link is down", async () => {
        const w = await world();
        expect(w.link.ready()).toBe(true);
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.link.ready()).toBe(true);
      });
    });
  });

  describe("watch and sensor", () => {
    async function withState(
      state: string,
      attributes: Readonly<Record<string, unknown>> = C,
    ): Promise<World> {
      return world({
        seed: (ha) => {
          seed(ha);
          ha.setState(TEMP, state, attributes, T);
        },
      });
    }

    describe('With a watched sensor whose state is "19.6" in °C', () => {
      it("celsius is 19.6", async () => {
        expect(celsiusOf(await withState("19.6"))).toBe(19.6);
      });
    });

    describe('With a state "67.1" in °F', () => {
      it("celsius is 19.5, within 0.001", async () => {
        const w = await withState("67.1", { unit_of_measurement: "°F" });
        expect(celsiusOf(w)).toBeCloseTo(19.5, 3);
      });
    });

    describe('With a state "293.15" in K', () => {
      it("celsius is 20.0, within 0.001", async () => {
        const w = await withState("293.15", { unit_of_measurement: "K" });
        expect(celsiusOf(w)).toBeCloseTo(20, 3);
      });
    });

    describe('With a first state "unavailable", "unknown" or "abc"', () => {
      it("celsius is undefined", async () => {
        for (const state of ["unavailable", "unknown", "abc"]) {
          const w = await withState(state);
          expect(w.link.sensor(TEMP), state).toBeDefined();
          expect(celsiusOf(w), state).toBeUndefined();
        }
      });
    });

    describe("With a missing unit, or a unit that is not a temperature unit", () => {
      it("celsius is undefined", async () => {
        expect(celsiusOf(await withState("19.6", {}))).toBeUndefined();
        expect(celsiusOf(await withState("19.6", { unit_of_measurement: "%" }))).toBeUndefined();
      });
    });

    describe("With 19.6 reported at time T and then the state unavailable", () => {
      it("celsius is 19.6 and lastReportedAt is T", async () => {
        const w = await world({ probe: true });
        w.ha.setState(TEMP, "unavailable", C, T + 5000);
        await w.sync();
        expect(celsiusOf(w)).toBe(19.6);
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T);
      });

      describe("With that sensor then reporting 19.8 at time U", () => {
        it("celsius is 19.8 and lastReportedAt is U", async () => {
          const w = await world({ probe: true });
          w.ha.setState(TEMP, "unavailable", C, T + 5000);
          w.ha.setState(TEMP, "19.8", C, T + 9000);
          await w.sync();
          expect(celsiusOf(w)).toBe(19.8);
          expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T + 9000);
        });
      });
    });

    describe("With a watched entity that has no state", () => {
      it("sensor returns undefined", async () => {
        const w = await world({ watch: [TEMP, "sensor.ghost"] });
        expect(w.link.sensor("sensor.ghost")).toBeUndefined();
      });
    });

    describe("With an entity that is not watched", () => {
      it("sensor returns undefined", async () => {
        const w = await world();
        expect(w.link.sensor(HUM)).toBeUndefined();
      });
    });

    describe("With a state_changed event for a watched sensor", () => {
      it("celsius and lastReportedAt take the new state's values", async () => {
        const w = await world({ probe: true });
        w.ha.setState(TEMP, "20.4", C, T + 7000);
        await w.sync();
        expect(w.link.sensor(TEMP)).toEqual({
          celsius: 20.4,
          lastReportedAt: T + 7000,
          observable: true,
        });
      });

      it("changed is sent", async () => {
        const w = await world({ probe: true });
        w.ha.setState(TEMP, "20.4", C, T + 7000);
        await w.sync();
        expect(w.changedCount()).toBe(1);
      });
    });

    describe("With a state_changed event for an entity that is not watched", () => {
      it("nothing is sent", async () => {
        const w = await world({ probe: true });
        w.ha.setState("sensor.other", "5", C, T + 100);
        await w.sync();
        expect(w.changedCount()).toBe(0);
      });
    });

    describe("With watch called with one more entity while the link is up", () => {
      async function watchedMore(): Promise<World> {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setDevice({ id: "d2", identifiers: [["mqtt", "zigbee2mqtt_0xbbb"]] });
            ha.setEntity({ entity_id: "sensor.two", device_id: "d2" });
            ha.setState("sensor.two", "17.25", C, T);
          },
        });
        w.link.watch(new Set([TEMP, "sensor.two"]));
        await until(() => {
          expect(w.ha.requests()).toEqual(["GET /api/states/sensor.two"]);
        });
        return w;
      }

      it("that entity's state is asked for once over REST and sensor returns its value", async () => {
        const w = await watchedMore();
        expect(celsiusOf(w, "sensor.two")).toBe(17.25);
        expect(w.ha.requests()).toEqual(["GET /api/states/sensor.two"]);
      });

      it("get_states is not sent again", async () => {
        const w = await watchedMore();
        expect(w.ha.commands().filter((type) => type === "get_states")).toHaveLength(1);
      });
    });

    describe("With watch called without an entity it held before", () => {
      it("sensor returns undefined for that entity", async () => {
        const w = await world({ watch: [TEMP, HUM] });
        expect(w.link.sensor(HUM)).toBeDefined();
        w.link.watch(new Set([TEMP]));
        expect(w.link.sensor(HUM)).toBeUndefined();
      });
    });
  });

  describe("last_reported", () => {
    const DEVICE_REQUESTS = [TEMP, HUM, BAT].map((id) => `GET /api/states/${id}`);

    /**
     * Runs polls until `requests` requests in all were received. A poll that starts while the
     * one before it is still being processed is skipped, so the clock is moved again.
     */
    async function poll(w: World, requests: number): Promise<void> {
      await until(async () => {
        if (w.ha.requests().length < requests) await pass(w, HA_POLL_MS);
        expect(w.ha.requests()).toHaveLength(requests);
      });
    }

    describe("With a watched sensor that reports the same value again", () => {
      it("lastReportedAt is unchanged before the next poll", async () => {
        const w = await world();
        w.ha.report(TEMP, T + 60_000);
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T);
        expect(w.ha.requests()).toEqual([]);
      });

      it("after HA_POLL_MS it holds the new time and changed is sent", async () => {
        const w = await world();
        w.ha.report(TEMP, T + 60_000);
        await poll(w, 3);
        await until(() => {
          expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T + 60_000);
        });
        expect(w.changedCount()).toBe(1);
      });
    });

    describe("With a state_changed event that arrives while a poll is in flight", () => {
      it("the older state in the poll's answer does not replace it", async () => {
        const w = await world();
        w.ha.holdRest(true);
        await poll(w, 3);
        w.ha.setState(TEMP, "21", C, T + 5000);
        await until(() => {
          expect(celsiusOf(w)).toBe(21);
        });
        w.ha.holdRest(false);
        // A second poll starts only after the first one has been processed; its answers are held,
        // so only the first poll's old answers can have changed anything by then.
        w.ha.holdRest(true);
        await poll(w, 6);
        expect(celsiusOf(w)).toBe(21);
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T + 5000);
        w.ha.holdRest(false);
      });
    });

    describe("With a watched contact beside the sensor", () => {
      it("the polls never ask Home Assistant for the contact", async () => {
        const window = "binary_sensor.window";
        const w = await world({
          watch: [TEMP, window],
          seed: (ha) => {
            seed(ha);
            ha.setState(window, "off", {}, T);
          },
        });
        await until(async () => {
          if (w.ha.requests().length < 6) await pass(w, HA_POLL_MS);
          expect(w.ha.requests().length).toBeGreaterThanOrEqual(6);
        });
        expect(w.ha.requests()).not.toContain(`GET /api/states/${window}`);
      });
    });

    describe("With nothing different at a poll", () => {
      it("changed is not sent", async () => {
        const w = await world();
        await poll(w, 3);
        // A second poll starts only once the first has been processed.
        await poll(w, 6);
        expect(w.changedCount()).toBe(0);
      });
    });

    describe("With a watched sensor whose own entity reports nothing new while its humidity entity, on the same device, reports at time U", () => {
      async function humidityReports(): Promise<World> {
        const w = await world();
        w.ha.report(HUM, T + 90_000);
        await poll(w, 3);
        await until(() => {
          expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T + 90_000);
        });
        return w;
      }

      it("after the next poll lastReportedAt is U and changed is sent", async () => {
        const w = await humidityReports();
        expect(w.changedCount()).toBe(1);
      });

      it("celsius is unchanged", async () => {
        const w = await humidityReports();
        expect(celsiusOf(w)).toBe(19.6);
      });
    });

    describe("With a watched sensor whose device has a battery entity that reported last", () => {
      it("lastReportedAt is the battery entity's last_reported", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setState(
              BAT,
              "88",
              { device_class: "battery", unit_of_measurement: "%" },
              T + 30_000,
            );
          },
        });
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T + 30_000);
      });
    });

    describe("With a device entity that is disabled, has no state or is unavailable", () => {
      it("it does not count towards lastReportedAt", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setEntity({ entity_id: "sensor.off", device_id: "d1", disabled_by: "user" });
            ha.setState("sensor.off", "1", {}, T + 50_000);
            ha.setEntity({ entity_id: "sensor.empty", device_id: "d1" });
            ha.setEntity({ entity_id: "sensor.gone", device_id: "d1" });
            ha.setState("sensor.gone", "unavailable", {}, T + 60_000);
          },
        });
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T);
      });
    });

    describe("With two watched sensors on different devices, each device with three entities", () => {
      function twoDevices(ha: FakeHa): void {
        seed(ha);
        ha.setDevice({ id: "d2", identifiers: [["mqtt", "zigbee2mqtt_0xbbb"]] });
        for (const id of ["sensor.t2", "sensor.h2", "sensor.b2"]) {
          ha.setEntity({ entity_id: id, device_id: "d2" });
          ha.setState(id, "10", C, T - 5000);
        }
      }

      it("each poll sends one GET /api/states/<entity id> per entity of those devices, with the token as bearer", async () => {
        const w = await world({ seed: twoDevices, watch: [TEMP, "sensor.t2"] });
        w.ha.report("sensor.h2", T + 70_000);
        await poll(w, 6);
        const ids = [TEMP, HUM, BAT, "sensor.t2", "sensor.h2", "sensor.b2"];
        expect([...w.ha.requests()].sort()).toEqual(
          ids.map((id) => `GET /api/states/${id}`).sort(),
        );
        // The fake answers 401 to a wrong bearer token, so a value that arrived proves the token.
        await until(() => {
          expect(w.link.sensor("sensor.t2")?.lastReportedAt).toBe(T + 70_000);
        });
      });

      it("no poll sends get_states", async () => {
        const w = await world({ seed: twoDevices, watch: [TEMP, "sensor.t2"] });
        await poll(w, 6);
        await poll(w, 12);
        expect(w.ha.commands().filter((type) => type === "get_states")).toHaveLength(1);
      });
    });

    describe("With two watched sensors on one device", () => {
      it("each entity of the device is asked once per poll", async () => {
        const w = await world({ watch: [TEMP, HUM] });
        await poll(w, 3);
        expect([...w.ha.requests()].sort()).toEqual([...DEVICE_REQUESTS].sort());
      });
    });

    describe("With nothing watched", () => {
      it("no poll is sent", async () => {
        const w = await world({ watch: [] });
        await pass(w, HA_POLL_MS * 2);
        expect(w.kinds()).toEqual(["link_up"]);
        // A request of our own, after the polls would have started, shows what the server saw.
        await fetch(`${w.ha.url}/api/states/${TEMP}`, {
          headers: { Authorization: "Bearer test-token" },
        });
        expect(w.ha.requests()).toEqual([`GET /api/states/${TEMP}`]);
      });
    });

    describe("With a poll at which the entity's state is unavailable", () => {
      it("celsius and lastReportedAt keep the values of the last numeric state", async () => {
        const w = await world();
        w.ha.setState(TEMP, "unavailable", C, T + 40_000);
        await poll(w, 3);
        await poll(w, 6);
        expect(celsiusOf(w)).toBe(19.6);
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T);
      });
    });

    describe("When a poll's request for one entity of the device fails", () => {
      it("the sensor keeps its values, no event is sent, and the next poll runs", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setState(TEMP, "19.6", C, T);
          },
        });
        w.ha.report(TEMP, T + 80_000);
        w.ha.failNext("rest");
        await poll(w, 1);
        await poll(w, 2);
        await until(() => {
          expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T + 80_000);
        });
        expect(w.changedCount()).toBe(1);
      });
    });

    describe("While the link is down", () => {
      it("no poll is sent", async () => {
        const w = await world();
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        w.clock.advance(HA_POLL_MS * 3);
        expect(w.ha.requests()).toEqual([]);
        expect(w.clock.pending()).toBe(0);
      });
    });

    describe("With a state object that has no last_reported", () => {
      it("lastReportedAt is its last_updated", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.omitLastReported(TEMP);
          },
        });
        expect(w.link.sensor(TEMP)?.lastReportedAt).toBe(T);
      });
    });
  });

  describe("observable", () => {
    describe("With an entity that belongs to a device", () => {
      it("observable is true", async () => {
        const w = await world();
        expect(w.link.sensor(TEMP)?.observable).toBe(true);
      });
    });

    describe("With an entity that has no device", () => {
      const noDevice = (ha: FakeHa): void => {
        ha.setEntity({ entity_id: TEMP });
        ha.setState(TEMP, "19.6", C, T);
      };

      it("observable is false and lastReportedAt is the entity's own last_reported", async () => {
        const w = await world({ seed: noDevice });
        expect(w.link.sensor(TEMP)).toEqual({
          celsius: 19.6,
          lastReportedAt: T,
          observable: false,
        });
      });

      it("it is used, with a warning", async () => {
        const w = await world({ seed: noDevice });
        expect(celsiusOf(w)).toBe(19.6);
        expect(w.warnings).toHaveLength(1);
      });
    });

    describe("With an entity that has a state and no registry entry", () => {
      it("observable is false", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setState(TEMP, "19.6", C, T);
          },
        });
        expect(w.link.sensor(TEMP)?.observable).toBe(false);
      });
    });
  });

  describe("sensorInfo", () => {
    const none = new Set<string>();
    const info = (w: World, id: string, addresses: ReadonlySet<string> = none) =>
      w.link.sensorInfo(id, addresses);

    describe("With sensor.x of device class temperature", () => {
      it("returns { exists: true, isTemperature: true, onValve: false }", async () => {
        const w = await world();
        expect(info(w, TEMP)).toEqual({ exists: true, isTemperature: true, onValve: false });
      });
    });

    describe("With a sensor of device class humidity", () => {
      it("isTemperature is false", async () => {
        const w = await world();
        expect(info(w, HUM).isTemperature).toBe(false);
      });
    });

    describe("With number.x of device class temperature", () => {
      it("isTemperature is false", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setState("number.x", "20", C, T);
          },
        });
        expect(info(w, "number.x")).toEqual({ exists: true, isTemperature: false, onValve: false });
      });
    });

    describe("With an entity Home Assistant does not know", () => {
      it("returns { exists: false, isTemperature: false, onValve: false }", async () => {
        const w = await world();
        expect(info(w, "sensor.nothing")).toEqual({
          exists: false,
          isTemperature: false,
          onValve: false,
        });
      });
    });

    describe("With a registry entry and no state", () => {
      it("exists is true and isTemperature is false", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setEntity({ entity_id: "sensor.quiet" });
          },
        });
        expect(info(w, "sensor.quiet")).toEqual({
          exists: true,
          isTemperature: false,
          onValve: false,
        });
      });
    });

    describe('With an entity on a device with identifier ("mqtt", "zigbee2mqtt_<address>"), the address in valveAddresses', () => {
      const onValve = (ha: FakeHa): void => {
        ha.setDevice({ id: "dv", identifiers: [["mqtt", "zigbee2mqtt_0x00124b0001"]] });
        ha.setEntity({ entity_id: "sensor.valve_temp", device_id: "dv" });
        ha.setState("sensor.valve_temp", "20", C, T);
      };

      it("onValve is true", async () => {
        const w = await world({ seed: onValve });
        expect(info(w, "sensor.valve_temp", new Set(["0x00124b0001"])).onValve).toBe(true);
      });

      describe("With the same entity and the address not in valveAddresses", () => {
        it("onValve is false", async () => {
          const w = await world({ seed: onValve });
          expect(info(w, "sensor.valve_temp", new Set(["0x00124b0002"])).onValve).toBe(false);
        });
      });
    });

    describe("Before ready", () => {
      it("all three are false", async () => {
        const w = await world({ start: false });
        expect(info(w, TEMP)).toEqual({ exists: false, isTemperature: false, onValve: false });
      });
    });
  });

  describe("contactInfo", () => {
    describe("With a binary_sensor Home Assistant has a state for", () => {
      it("returns { exists: true, isBinary: true }", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setState("binary_sensor.window", "off", {}, T);
          },
        });
        expect(w.link.contactInfo("binary_sensor.window")).toEqual({
          exists: true,
          isBinary: true,
        });
      });
    });

    describe("With a binary_sensor that has a registry entry and no state", () => {
      it("exists is true", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setEntity({ entity_id: "binary_sensor.quiet" });
          },
        });
        expect(w.link.contactInfo("binary_sensor.quiet").exists).toBe(true);
      });
    });

    describe("With an entity that is not a binary_sensor", () => {
      it("isBinary is false", async () => {
        const w = await world();
        expect(w.link.contactInfo(TEMP)).toEqual({ exists: true, isBinary: false });
      });
    });

    describe("With an entity Home Assistant does not know", () => {
      it("returns { exists: false, isBinary: true } for a binary_sensor id", async () => {
        const w = await world();
        expect(w.link.contactInfo("binary_sensor.nothing")).toEqual({
          exists: false,
          isBinary: true,
        });
      });
    });

    describe("Before ready", () => {
      it("both are false", async () => {
        const w = await world({ start: false });
        expect(w.link.contactInfo("binary_sensor.window")).toEqual({
          exists: false,
          isBinary: false,
        });
      });
    });
  });

  describe("contact", () => {
    const WINDOW = "binary_sensor.window";
    const TEN = T - 2 * 60 * 60 * 1000;
    const NINE = T - 3 * 60 * 60 * 1000;

    describe("With binary_sensor.x on, last_changed 10:00", () => {
      it("returns open true, changedAt 10:00", async () => {
        const w = await world({
          watch: [TEMP, WINDOW],
          seed: (ha) => {
            seed(ha);
            ha.setState(WINDOW, "on", {}, TEN);
          },
        });
        expect(w.link.contact(WINDOW)).toEqual({
          open: true,
          changedAt: TEN,
          lastOpen: true,
          lastAt: TEN,
        });
      });
    });

    describe("With binary_sensor.x unavailable after being on since 09:00", () => {
      it("returns open undefined, lastOpen true, lastAt 09:00", async () => {
        const w = await world({
          watch: [TEMP, WINDOW, "sensor.probe"],
          probe: true,
          seed: (ha) => {
            seed(ha);
            ha.setState(WINDOW, "on", {}, NINE);
          },
        });
        w.ha.setState(WINDOW, "unavailable", {}, TEN);
        await until(() => {
          expect(w.link.contact(WINDOW)?.open).toBeUndefined();
        });
        expect(w.link.contact(WINDOW)).toEqual({
          open: undefined,
          changedAt: TEN,
          lastOpen: true,
          lastAt: NINE,
        });
      });
    });

    describe("With an entity never seen", () => {
      it("returns undefined", async () => {
        const w = await world({ watch: [TEMP, "binary_sensor.nothing"] });
        expect(w.link.contact("binary_sensor.nothing")).toBeUndefined();
      });
    });

    describe("With a watched contact that changes", () => {
      it("sends a changed event", async () => {
        const w = await world({ watch: [TEMP, WINDOW], seed });
        const before = w.changedCount();
        w.ha.setState(WINDOW, "on", {}, TEN);
        await until(() => {
          expect(w.changedCount()).toBeGreaterThan(before);
        });
      });
    });
  });

  describe("notify", () => {
    describe("With the link up", () => {
      it("sends call_service persistent_notification create with the id, title and message", async () => {
        const w = await world();
        await w.link.notify("heatmaster_window_bath", "Window open", "Close it");
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "persistent_notification",
            service: "create",
            service_data: {
              notification_id: "heatmaster_window_bath",
              title: "Window open",
              message: "Close it",
            },
          },
        ]);
      });
    });

    describe("With the link down", () => {
      it("rejects", async () => {
        const w = await world({ start: false });
        await expect(w.link.notify("a", "b", "c")).rejects.toThrow();
      });
    });

    describe("With Home Assistant answering an error", () => {
      it("rejects", async () => {
        const w = await world();
        w.ha.failNext("call_service");
        await expect(w.link.notify("a", "b", "c")).rejects.toThrow();
      });
    });

    describe("After the change to callService", () => {
      it("sends persistent_notification.create as before", async () => {
        const w = await world();
        await w.link.notify("heatmaster_away", "Away", "Nobody home");
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "persistent_notification",
            service: "create",
            service_data: {
              notification_id: "heatmaster_away",
              title: "Away",
              message: "Nobody home",
            },
          },
        ]);
      });
    });
  });

  describe("dismiss", () => {
    describe("With the link up", () => {
      it("sends call_service persistent_notification dismiss with the id", async () => {
        const w = await world();
        await w.link.dismiss("heatmaster_window_bath");
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "persistent_notification",
            service: "dismiss",
            service_data: { notification_id: "heatmaster_window_bath" },
          },
        ]);
      });
    });

    describe("With the link down", () => {
      it("rejects", async () => {
        const w = await world({ start: false });
        await expect(w.link.dismiss("a")).rejects.toThrow();
      });
    });
  });

  describe("push", () => {
    describe("With the link up", () => {
      it("calls notify/<name> with title, message and data.tag", async () => {
        const w = await world();
        await w.link.push(
          "notify.mobile_app_phone",
          "Heatmaster: x",
          "Bath: y",
          "heatmaster_problem_a",
        );
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "notify",
            service: "mobile_app_phone",
            service_data: {
              title: "Heatmaster: x",
              message: "Bath: y",
              data: { tag: "heatmaster_problem_a" },
            },
          },
        ]);
      });
    });

    describe("With the link down", () => {
      it("rejects with link_down", async () => {
        const w = await world({ start: false });
        const error = await rejectionOf(w.link.push("notify.phone", "t", "m", "tag"));
        expect(error).toMatchObject({ code: "link_down" });
      });
    });

    describe("With a service outside the notify domain", () => {
      it("rejects with service_invalid and sends nothing", async () => {
        const w = await world();
        const error = await rejectionOf(w.link.push("script.phone", "t", "m", "tag"));
        expect(error).toMatchObject({ code: "service_invalid" });
        expect(w.ha.services()).toEqual([]);
      });
    });
  });

  describe("clearPush", () => {
    describe("With the link up", () => {
      it("calls notify/<name> with message clear_notification and data.tag", async () => {
        const w = await world();
        await w.link.clearPush("notify.mobile_app_phone", "heatmaster_problem_a");
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "notify",
            service: "mobile_app_phone",
            service_data: {
              message: "clear_notification",
              data: { tag: "heatmaster_problem_a" },
            },
          },
        ]);
      });
    });
  });

  describe("notifyServices", () => {
    describe("With the services loaded", () => {
      it("lists notify.<name> for each notify service", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setNotifyServices(["mobile_app_phone", "persistent_notification"]);
          },
        });
        expect(w.link.notifyServices()).toEqual(
          new Set(["notify.mobile_app_phone", "notify.persistent_notification"]),
        );
      });
    });

    describe("Before the first load", () => {
      it("is undefined", async () => {
        const w = await world({ start: false });
        expect(w.link.notifyServices()).toBeUndefined();
      });
    });

    describe("When Home Assistant registers a notify service", () => {
      it("lists it and sends changed", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setNotifyServices([]);
          },
        });
        w.ha.setNotifyServices(["mobile_app_phone"]);
        await until(() => {
          expect(w.link.notifyServices()).toEqual(new Set(["notify.mobile_app_phone"]));
        });
        expect(w.changedCount()).toBe(1);
      });
    });

    describe("When the link is lost", () => {
      it("keeps the last list", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setNotifyServices(["mobile_app_phone"]);
          },
        });
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.link.notifyServices()).toEqual(new Set(["notify.mobile_app_phone"]));
      });
    });
  });

  describe("heatOutputs", () => {
    const HEAT = "input_boolean.test_heat";
    const OTHER = "switch.test_heat";

    /** The link watching the outputs (input_boolean.test_heat unless given) from its start, up. */
    async function outputs(
      seedOutputs: (ha: FakeHa) => void,
      watched: readonly string[] = [HEAT],
    ): Promise<World> {
      const w = await world({
        start: false,
        probe: true,
        seed: (ha) => {
          seed(ha);
          seedOutputs(ha);
        },
      });
      w.link.watchHeatOutputs(new Set(watched));
      startOn(w);
      await until(() => {
        expect(w.link.state()).toBe("up");
      });
      return w;
    }

    describe("With nothing watched", () => {
      it("returns an empty map", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setState(HEAT, "on", {}, T);
          },
        });
        expect(w.link.heatOutputs().size).toBe(0);
      });
    });

    describe("With input_boolean.test_heat on after the first load", () => {
      it("gives entityId input_boolean.test_heat, state on", async () => {
        const w = await outputs((ha) => {
          ha.setState(HEAT, "on", {}, T);
        });
        expect([...w.link.heatOutputs()]).toEqual([[HEAT, { entityId: HEAT, state: "on" }]]);
      });
    });

    describe("With the entity absent after a load", () => {
      it("gives state missing", async () => {
        const w = await outputs(() => undefined);
        expect(w.link.heatOutputs().get(HEAT)).toEqual({ entityId: HEAT, state: "missing" });
      });
    });

    describe("With a registry entry and no state", () => {
      it("gives state unavailable", async () => {
        const w = await outputs((ha) => {
          ha.setEntity({ entity_id: HEAT });
        });
        expect(w.link.heatOutputs().get(HEAT)).toEqual({ entityId: HEAT, state: "unavailable" });
      });
    });

    describe('With the entity unknown, or "foo"', () => {
      it("gives state unavailable", async () => {
        const w = await outputs(
          (ha) => {
            ha.setState(HEAT, "unknown", {}, T);
            ha.setState(OTHER, "foo", {}, T);
          },
          [HEAT, OTHER],
        );
        expect(w.link.heatOutputs().get(HEAT)?.state).toBe("unavailable");
        expect(w.link.heatOutputs().get(OTHER)?.state).toBe("unavailable");
      });
    });

    describe("With the link down after a load", () => {
      it("returns an empty map", async () => {
        const w = await outputs((ha) => {
          ha.setState(HEAT, "on", {}, T);
        });
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.link.heatOutputs().size).toBe(0);
      });
    });

    describe("With a state_changed of a watched output", () => {
      it("updates its reading", async () => {
        const w = await outputs((ha) => {
          ha.setState(HEAT, "off", {}, T);
        });
        w.ha.setState(HEAT, "on", {}, T + MINUTE_MS);
        await until(() => {
          expect(w.link.heatOutputs().get(HEAT)).toEqual({ entityId: HEAT, state: "on" });
        });
      });

      it("reports changed", async () => {
        const w = await outputs((ha) => {
          ha.setState(HEAT, "off", {}, T);
        });
        const before = w.changedCount();
        w.ha.setState(HEAT, "on", {}, T + MINUTE_MS);
        await w.sync();
        expect(w.changedCount()).toBe(before + 1);
      });
    });

    describe("With watch called later with the sensors only", () => {
      it("keeps the outputs watched", async () => {
        const w = await outputs((ha) => {
          ha.setState(HEAT, "off", {}, T);
        });
        w.link.watch(new Set([TEMP]));
        w.ha.setState(HEAT, "on", {}, T + MINUTE_MS);
        await until(() => {
          expect(w.link.heatOutputs().get(HEAT)?.state).toBe("on");
        });
      });
    });

    describe("With watchHeatOutputs of an empty set", () => {
      it("returns an empty map", async () => {
        const w = await outputs((ha) => {
          ha.setState(HEAT, "on", {}, T);
        });
        w.link.watchHeatOutputs(new Set());
        expect(w.link.heatOutputs().size).toBe(0);
      });
    });
  });

  describe("switchHeatOutput", () => {
    const HEAT = "input_boolean.test_heat";
    const codeOf = async (pending: Promise<unknown>): Promise<unknown> =>
      ((await rejectionOf(pending)) as { code?: unknown } | undefined)?.code;

    describe("With input_boolean.test_heat and on", () => {
      it("sends call_service input_boolean.turn_on with target entity_id input_boolean.test_heat", async () => {
        const w = await world();
        await w.link.switchHeatOutput(HEAT, true);
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "input_boolean",
            service: "turn_on",
            target: { entity_id: HEAT },
          },
        ]);
      });
    });

    describe("With switch.test_heat and off", () => {
      it("sends call_service switch.turn_off", async () => {
        const w = await world();
        await w.link.switchHeatOutput("switch.test_heat", false);
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "switch",
            service: "turn_off",
            target: { entity_id: "switch.test_heat" },
          },
        ]);
      });
    });

    describe("With light.test_heat", () => {
      it("rejects with entity_invalid", async () => {
        const w = await world();
        expect(await codeOf(w.link.switchHeatOutput("light.test_heat", true))).toBe(
          "entity_invalid",
        );
      });

      it("sends nothing", async () => {
        const w = await world();
        await rejectionOf(w.link.switchHeatOutput("light.test_heat", true));
        await w.link.notify("probe", "Probe", "Probe");
        expect(w.ha.services().map((call) => call.domain)).toEqual(["persistent_notification"]);
      });
    });

    describe("With the link down", () => {
      it("rejects with link_down", async () => {
        const w = await world({ start: false });
        expect(await codeOf(w.link.switchHeatOutput(HEAT, true))).toBe("link_down");
      });
    });

    describe("With no answer in time", () => {
      it("rejects with timeout", async () => {
        const w = await world();
        w.ha.failNext("stall:call_service");
        const pending = rejectionOf(w.link.switchHeatOutput(HEAT, true));
        await until(() => {
          expect(w.ha.services()).toHaveLength(1);
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS);
        expect(((await pending) as { code?: unknown } | undefined)?.code).toBe("timeout");
      });
    });

    describe("With Home Assistant answering not_found", () => {
      it("rejects with not_found", async () => {
        const w = await world();
        w.ha.failNext("call_service", "not_found");
        expect(await codeOf(w.link.switchHeatOutput(HEAT, true))).toBe("not_found");
      });
    });
  });

  describe("userGroups", () => {
    const withUsers = (ha: FakeHa): void => {
      seed(ha);
      ha.setUsers([
        { id: "u-admin", group_ids: ["system-admin", "system-users"] },
        { id: "u-kid", group_ids: ["system-users"] },
      ]);
    };

    describe("With a listed user in system-admin and users", () => {
      it('answers ["system-admin","system-users"]', async () => {
        const w = await world({ seed: withUsers });
        expect(await w.link.userGroups("u-admin")).toEqual(["system-admin", "system-users"]);
      });
    });

    describe("With an unlisted user", () => {
      it("answers an empty list", async () => {
        const w = await world({ seed: withUsers });
        expect(await w.link.userGroups("u-nobody")).toEqual([]);
      });
    });

    describe("With an inactive user in system-admin", () => {
      it("answers an empty list", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setUsers([{ id: "u-gone", group_ids: ["system-admin"], is_active: false }]);
          },
        });
        expect(await w.link.userGroups("u-gone")).toEqual([]);
      });
    });

    describe("With a user Home Assistant lists without is_active", () => {
      it("answers an empty list", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setUsers([{ id: "u-odd", group_ids: ["system-admin"], is_active: undefined }]);
          },
        });
        expect(await w.link.userGroups("u-odd")).toEqual([]);
      });
    });

    describe("With the command refused or the link down", () => {
      it("answers undefined when the command is refused", async () => {
        const w = await world({ seed: withUsers });
        w.ha.failNext("config/auth/list", "unauthorized");
        expect(await w.link.userGroups("u-admin")).toBeUndefined();
      });

      it("answers undefined when the link is down", async () => {
        const w = await world({ seed: withUsers, start: false });
        expect(await w.link.userGroups("u-admin")).toBeUndefined();
      });

      it("answers undefined when Home Assistant gives no answer in time", async () => {
        const w = await world({ seed: withUsers });
        w.ha.failNext("stall:config/auth/list");
        const pending = w.link.userGroups("u-admin");
        await until(() => {
          expect(w.ha.commands()).toContain("config/auth/list");
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS);
        expect(await pending).toBeUndefined();
      });
    });
  });

  describe("entities", () => {
    const codeOfThrown = (run: () => unknown): unknown => {
      try {
        run();
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
      return undefined;
    };
    const none = { domain: undefined, deviceClass: undefined } as const;
    const room = (ha: FakeHa): void => {
      ha.setArea({ area_id: "bath", name: "Bathroom" });
      ha.setArea({ area_id: "hall", name: "Hall" });
      ha.setDevice({ id: "d-bath", identifiers: [], area_id: "bath" });
      ha.setDevice({ id: "d-none", identifiers: [] });
      const temp = { device_class: "temperature" };
      // Sorted by name: Attic, Bath, Floor, Zeta.
      ha.setEntity({ entity_id: "sensor.zeta", device_id: "d-bath" });
      ha.setState("sensor.zeta", "20", { ...temp, friendly_name: "Zeta" }, T);
      ha.setEntity({ entity_id: "sensor.attic", device_id: "d-none" });
      ha.setState("sensor.attic", "15", { ...temp, friendly_name: "Attic" }, T);
      ha.setEntity({ entity_id: "sensor.floor", device_id: "d-bath", area_id: "hall" });
      ha.setState("sensor.floor", "21.5", { ...temp, friendly_name: "Floor" }, T);
      ha.setEntity({ entity_id: "sensor.bath", device_id: "d-bath" });
      ha.setState("sensor.bath", "55", { device_class: "humidity", friendly_name: "Bath" }, T);
      ha.setEntity({ entity_id: "sensor.off", device_id: "d-bath", disabled_by: "user" });
      ha.setState("sensor.off", "9", { ...temp, friendly_name: "Aaa disabled" }, T);
      ha.setEntity({ entity_id: "binary_sensor.window", device_id: "d-bath" });
      ha.setState(
        "binary_sensor.window",
        "off",
        { device_class: "window", friendly_name: "Win" },
        T,
      );
      ha.setEntity({ entity_id: "binary_sensor.door", device_id: "d-bath" });
      ha.setState("binary_sensor.door", "off", { device_class: "door", friendly_name: "Dr" }, T);
    };

    describe("With domain sensor and device class temperature", () => {
      it("lists only those, sorted by name, with the device's area for an entity without its own", async () => {
        const w = await world({ seed: room });
        const found = w.link.entities({ domain: "sensor", deviceClass: ["temperature"] });
        expect(found).toEqual([
          {
            entityId: "sensor.attic",
            name: "Attic",
            areaId: undefined,
            state: "15",
            deviceClass: "temperature",
          },
          {
            entityId: "sensor.floor",
            name: "Floor",
            areaId: "hall",
            state: "21.5",
            deviceClass: "temperature",
          },
          {
            entityId: "sensor.zeta",
            name: "Zeta",
            areaId: "bath",
            state: "20",
            deviceClass: "temperature",
          },
        ]);
      });
    });

    describe("With several device classes", () => {
      it("lists the entities of any of them", async () => {
        const w = await world({ seed: room });
        const found = w.link.entities({
          domain: "binary_sensor",
          deviceClass: ["window", "door", "opening"],
        });
        expect(found.map((entity) => entity.entityId)).toEqual([
          "binary_sensor.door",
          "binary_sensor.window",
        ]);
      });
    });

    describe("With no domain and no device class", () => {
      it("lists every enabled entity", async () => {
        const w = await world({ seed: room });
        expect(w.link.entities(none).map((entity) => entity.entityId)).toEqual([
          "sensor.attic",
          "sensor.bath",
          "binary_sensor.door",
          "sensor.floor",
          "binary_sensor.window",
          "sensor.zeta",
        ]);
      });
    });

    describe("With a disabled entity", () => {
      it("leaves it out", async () => {
        const w = await world({ seed: room });
        const ids = w.link.entities({ domain: "sensor", deviceClass: undefined });
        expect(ids.map((entity) => entity.entityId)).not.toContain("sensor.off");
      });
    });

    describe("With the link down", () => {
      it("throws ha_link_missing", async () => {
        const w = await world({ seed: room, start: false });
        expect(codeOfThrown(() => w.link.entities(none))).toBe("ha_link_missing");
      });
    });
  });

  describe("areas", () => {
    const codeOfThrown = (run: () => unknown): unknown => {
      try {
        run();
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
      return undefined;
    };
    const rooms = (ha: FakeHa): void => {
      ha.setArea({ area_id: "hall", name: "Hall" });
      ha.setArea({ area_id: "bath", name: "Bathroom" });
    };

    describe("With two areas in Home Assistant", () => {
      it("lists them sorted by name", async () => {
        const w = await world({ seed: rooms });
        expect(w.link.areas()).toEqual([
          { areaId: "bath", name: "Bathroom", ignored: false },
          { areaId: "hall", name: "Hall", ignored: false },
        ]);
      });
    });

    describe("With an area labelled heatmaster_ignore", () => {
      it("marks it ignored", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setArea({ area_id: "garage", name: "Garage", labels: ["heatmaster_ignore"] });
          },
        });
        expect(w.link.areas()).toEqual([{ areaId: "garage", name: "Garage", ignored: true }]);
      });
    });

    describe("With the link down", () => {
      it("throws ha_link_missing", async () => {
        const w = await world({ seed: rooms, start: false });
        expect(codeOfThrown(() => w.link.areas())).toBe("ha_link_missing");
      });
    });
  });

  describe("contactBattery", () => {
    const CONTACT = "binary_sensor.window";
    const onDevice = (battery: string | undefined) => (ha: FakeHa) => {
      ha.setDevice({ id: "dw", identifiers: [] });
      ha.setEntity({ entity_id: CONTACT, device_id: "dw" });
      ha.setState(CONTACT, "off", { device_class: "window" }, T);
      if (battery === undefined) return;
      ha.setEntity({ entity_id: "sensor.window_battery", device_id: "dw" });
      ha.setState("sensor.window_battery", battery, { device_class: "battery" }, T);
      // Another device's battery must not be taken.
      ha.setDevice({ id: "other", identifiers: [] });
      ha.setEntity({ entity_id: "sensor.other_battery", device_id: "other" });
      ha.setState("sensor.other_battery", "5", { device_class: "battery" }, T);
    };

    describe('With a battery entity at "37" on the contact\'s device', () => {
      it("answers 37", async () => {
        const w = await world({ seed: onDevice("37") });
        expect(w.link.contactBattery(CONTACT)).toBe(37);
      });
    });

    describe('With a battery entity at "unavailable" or none on the device', () => {
      it("answers undefined for unavailable", async () => {
        const w = await world({ seed: onDevice("unavailable") });
        expect(w.link.contactBattery(CONTACT)).toBeUndefined();
      });

      it("answers undefined for none", async () => {
        const w = await world({ seed: onDevice(undefined) });
        expect(w.link.contactBattery(CONTACT)).toBeUndefined();
      });
    });

    describe("With the link down", () => {
      it("answers undefined", async () => {
        const w = await world({ seed: onDevice("37"), start: false });
        expect(w.link.contactBattery(CONTACT)).toBeUndefined();
      });
    });
  });

  describe("assignValveArea", () => {
    const VALVE = "z2m:0xaaa";
    const codeOfRejected = async (pending: Promise<unknown>): Promise<unknown> =>
      ((await rejectionOf(pending)) as { code?: unknown } | undefined)?.code;

    describe("With a valve whose device is known", () => {
      it("sends device_registry/update with that device id and area id", async () => {
        const w = await world();
        await w.link.assignValveArea(VALVE, "bath");
        expect(w.ha.registryWrites()).toEqual([
          { type: "config/device_registry/update", device_id: "d1", area_id: "bath" },
        ]);
      });
    });

    describe("With an unknown valve", () => {
      it("throws valve_unknown", async () => {
        const w = await world();
        expect(await codeOfRejected(w.link.assignValveArea("z2m:0xbbb", "bath"))).toBe(
          "valve_unknown",
        );
      });

      it("sends nothing", async () => {
        const w = await world();
        await rejectionOf(w.link.assignValveArea("z2m:0xbbb", "bath"));
        expect(w.ha.registryWrites()).toEqual([]);
      });
    });

    describe("With HA refusing", () => {
      it("throws ha_write_failed with HA's code", async () => {
        const w = await world();
        w.ha.failNext("config/device_registry/update", "unauthorized");
        const error = await rejectionOf(w.link.assignValveArea(VALVE, "bath"));
        expect(error).toMatchObject({ code: "ha_write_failed", data: { code: "unauthorized" } });
      });
    });

    describe("With no answer in time", () => {
      it("throws ha_write_failed with the code timeout", async () => {
        const w = await world();
        w.ha.failNext("stall:config/device_registry/update");
        const pending = rejectionOf(w.link.assignValveArea(VALVE, "bath"));
        await until(() => {
          expect(w.ha.registryWrites()).toHaveLength(1);
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS);
        expect(await pending).toMatchObject({
          code: "ha_write_failed",
          data: { code: "timeout" },
        });
      });
    });

    describe("With the link down", () => {
      it("throws ha_link_missing", async () => {
        const w = await world({ start: false });
        expect(await codeOfRejected(w.link.assignValveArea(VALVE, "bath"))).toBe("ha_link_missing");
      });
    });
  });

  describe("createArea", () => {
    const codeOfRejected = async (pending: Promise<unknown>): Promise<unknown> =>
      ((await rejectionOf(pending)) as { code?: unknown } | undefined)?.code;

    describe("With a new name", () => {
      it("answers the area id HA returns", async () => {
        const w = await world();
        expect(await w.link.createArea("Guest room")).toBe("guest_room");
      });

      it("sends area_registry/create with the name", async () => {
        const w = await world();
        await w.link.createArea("Guest room");
        expect(w.ha.registryWrites()).toEqual([
          { type: "config/area_registry/create", name: "Guest room" },
        ]);
      });
    });

    describe("When it has resolved", () => {
      it("lists the new area in areas() at once", async () => {
        const w = await world();
        const areaId = await w.link.createArea("Guest room");
        expect(w.link.areas()).toEqual([{ areaId, name: "Guest room", ignored: false }]);
      });

      it("lists it once after HA's reload of the area registry", async () => {
        const w = await world({ probe: true });
        const before = w.ha.commands().filter((c) => c === "config/area_registry/list").length;
        const areaId = await w.link.createArea("Guest room");
        await until(() => {
          const after = w.ha.commands().filter((c) => c === "config/area_registry/list").length;
          expect(after).toBeGreaterThan(before);
        });
        await w.sync();
        expect(w.link.areas()).toEqual([{ areaId, name: "Guest room", ignored: false }]);
      });
    });

    describe("With HA refusing", () => {
      it("throws ha_write_failed with HA's code", async () => {
        const w = await world();
        w.ha.failNext("config/area_registry/create", "invalid_info");
        expect(await rejectionOf(w.link.createArea("Guest room"))).toMatchObject({
          code: "ha_write_failed",
          data: { code: "invalid_info" },
        });
      });
    });

    describe("With no answer in time", () => {
      it("throws ha_write_failed with the code timeout", async () => {
        const w = await world();
        w.ha.failNext("stall:config/area_registry/create");
        const pending = rejectionOf(w.link.createArea("Guest room"));
        await until(() => {
          expect(w.ha.registryWrites()).toHaveLength(1);
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS);
        expect(await pending).toMatchObject({
          code: "ha_write_failed",
          data: { code: "timeout" },
        });
      });
    });

    describe("With the link down", () => {
      it("throws ha_link_missing", async () => {
        const w = await world({ start: false });
        expect(await codeOfRejected(w.link.createArea("Guest room"))).toBe("ha_link_missing");
      });
    });
  });

  describe("watch with contacts", () => {
    describe("With contacts and sensors configured", () => {
      it("watches both", async () => {
        const w = await world({
          watch: [TEMP, "binary_sensor.window"],
          seed: (ha) => {
            seed(ha);
            ha.setState("binary_sensor.window", "off", {}, T);
          },
        });
        expect(celsiusOf(w)).toBe(19.6);
        expect(w.link.contact("binary_sensor.window")?.open).toBe(false);
      });
    });
  });

  describe("outdoorCelsius", () => {
    describe("With weather.x temperature 6.6 and temperature_unit °C", () => {
      it("returns 6.6", () => {
        expect(outdoorCelsius("weather.x", "cloudy", weather(6.6))).toBe(6.6);
      });
    });

    describe("With weather.x temperature 50 and temperature_unit °F", () => {
      it("returns 10", () => {
        expect(
          outdoorCelsius("weather.x", "sunny", { temperature: 50, temperature_unit: "°F" }),
        ).toBe(10);
      });
    });

    describe('With sensor.x state "283.15" and unit K', () => {
      it("returns 10", () => {
        expect(outdoorCelsius("sensor.x", "283.15", { unit_of_measurement: "K" })).toBeCloseTo(
          10,
          9,
        );
      });
    });

    describe("With state unavailable", () => {
      it("returns undefined", () => {
        expect(outdoorCelsius("weather.x", "unavailable", {})).toBeUndefined();
        expect(outdoorCelsius("sensor.x", "unknown", C)).toBeUndefined();
      });
    });

    describe("With weather.x without a temperature attribute", () => {
      it("returns null", () => {
        expect(outdoorCelsius("weather.x", "cloudy", { temperature_unit: "°C" })).toBeNull();
      });
    });
  });

  describe("outdoor", () => {
    describe("With no source watched", () => {
      it("returns undefined", async () => {
        const w = await world();
        expect(w.link.outdoor()).toBeUndefined();
      });
    });

    describe("With a state_changed of the source at 10:00, 7.2 °C", () => {
      it("adds a sample 7.2 at 10:00", async () => {
        const w = await watching();
        w.ha.setState(OUTDOOR, "cloudy", weather(7.2), TEN);
        await until(() => {
          expect(w.link.outdoor()?.samples).toEqual([
            { celsius: 6, at: NINE },
            { celsius: 7.2, at: TEN },
          ]);
        });
      });
    });

    describe("With the source unavailable since 11:00", () => {
      it("returns state unavailable since 11:00", async () => {
        const w = await watching();
        w.ha.setState(OUTDOOR, "unavailable", {}, ELEVEN);
        await until(() => {
          expect(w.link.outdoor()?.state).toBe("unavailable");
        });
        expect(w.link.outdoor()?.since).toBe(ELEVEN);
      });
    });

    describe("With the entity absent after a load", () => {
      it("returns state missing", async () => {
        const w = await watching({ entityId: "weather.nothing" });
        expect(w.link.outdoor()).toMatchObject({ state: "missing", samples: [] });
      });
    });

    describe("With the link lost at 12:00", () => {
      it("returns state unknown since 12:00 and keeps the samples", async () => {
        const w = await watching();
        await until(() => {
          expect(w.link.outdoor()?.samples).toHaveLength(1);
        });
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.link.outdoor()).toEqual({
          samples: [{ celsius: 6, at: NINE }],
          state: "unknown",
          since: T,
          watchedAt: T,
        });
      });
    });

    describe("With samples older than the window", () => {
      it("keeps only the newest of them", async () => {
        const w = await watching({ windowMs: HOUR_MS });
        w.ha.setState(OUTDOOR, "cloudy", weather(7), T - 10 * MINUTE_MS);
        await until(() => {
          expect(w.link.outdoor()?.samples).toContainEqual({ celsius: 7, at: T - 10 * MINUTE_MS });
        });
        await pass(w, 2 * HOUR_MS);
        expect(w.link.outdoor()?.samples).toEqual([{ celsius: 7, at: T - 10 * MINUTE_MS }]);
      });
    });
  });

  describe("watchOutdoor", () => {
    /** The source with three recorded states; the last, 7 °C at 11:00, is its state now. */
    const recorded = (ha: FakeHa): void => {
      ha.setState(OUTDOOR, "cloudy", weather(5), T - 20 * HOUR_MS);
      ha.setState(OUTDOOR, "cloudy", weather(6), T - 10 * HOUR_MS);
      ha.setState(OUTDOOR, "cloudy", weather(7), ELEVEN);
    };
    async function recordedWorld(): Promise<World> {
      return world({
        seed: (ha) => {
          seed(ha);
          recorded(ha);
        },
      });
    }

    describe("With the link up", () => {
      it("sends history/history_during_period for the source over the window with the start state", async () => {
        const w = await recordedWorld();
        w.link.watchOutdoor(OUTDOOR, DAY_MS);
        await until(() => {
          expect(w.ha.histories()).toHaveLength(1);
        });
        expect(w.ha.histories()[0]).toEqual({
          type: "history/history_during_period",
          start_time: new Date(T - DAY_MS).toISOString(),
          entity_ids: [OUTDOOR],
          include_start_time_state: true,
          significant_changes_only: false,
          minimal_response: false,
          no_attributes: false,
        });
      });

      it("adds the history's samples", async () => {
        const w = await recordedWorld();
        w.link.watchOutdoor(OUTDOOR, DAY_MS);
        await until(() => {
          expect(w.link.outdoor()?.samples).toEqual([
            { celsius: 5, at: T - 20 * HOUR_MS },
            { celsius: 6, at: T - 10 * HOUR_MS },
            { celsius: 7, at: ELEVEN },
          ]);
        });
      });
    });

    describe("With the history call failing", () => {
      it("logs one warning", async () => {
        const w = await recordedWorld();
        w.ha.failNext("history/history_during_period");
        w.link.watchOutdoor(OUTDOOR, DAY_MS);
        await until(() => {
          expect(w.warnings).toHaveLength(1);
        });
        // A round trip after the failure: nothing more is logged for it.
        w.ha.setState(TEMP, "21", C, T);
        await until(() => {
          expect(celsiusOf(w)).toBe(21);
        });
        expect(w.warnings).toHaveLength(1);
      });

      it("keeps the current state as the only sample", async () => {
        const w = await recordedWorld();
        w.ha.failNext("history/history_during_period");
        w.link.watchOutdoor(OUTDOOR, DAY_MS);
        await until(() => {
          expect(w.warnings).toHaveLength(1);
        });
        expect(w.link.outdoor()?.samples).toEqual([{ celsius: 7, at: ELEVEN }]);
      });
    });

    describe("With a load after a reconnect", () => {
      it("backfills again", async () => {
        const w = await watching();
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
          expect(w.ha.histories()).toHaveLength(2);
        });
      });
    });
  });

  describe("parseOutdoorHistory", () => {
    describe("With the response M23 recorded", () => {
      it("returns its samples in time order", () => {
        const raw: unknown = JSON.parse(readFileSync(HISTORY_FIXTURE, "utf8"));
        const at = (seconds: number): number => Math.floor(seconds * 1000);
        expect(parseOutdoorHistory(raw, "weather.weer_home")).toEqual([
          { celsius: 3.4, at: at(1795903200) },
          { celsius: 3.1, at: at(1795903800.512301) },
          { celsius: 2.9, at: at(1795904399.874512) },
          { celsius: 2.9, at: at(1795905000.031277) },
          { celsius: 2.6, at: at(1795905601.664909) },
          { celsius: 2.4, at: at(1795906199.402158) },
        ]);
      });
    });

    describe("With a row of the state the live link took at last_updated 2026-11-28T22:19:59.874512+00:00", () => {
      it("gives the instant the live sample has, truncated to the millisecond", () => {
        const id = "weather.weer_home";
        const raw = { [id]: [{ s: "cloudy", a: weather(2.9), lu: 1795904399.874512 }] };
        expect(parseOutdoorHistory(raw, id)).toEqual([
          { celsius: 2.9, at: Date.parse("2026-11-28T22:19:59.874512+00:00") },
        ]);
      });
    });

    describe("With an lu one float step below a whole millisecond", () => {
      it("gives that millisecond", () => {
        const id = "weather.weer_home";
        const bits = new DataView(new ArrayBuffer(8));
        bits.setFloat64(0, 1795904399.874);
        bits.setBigInt64(0, bits.getBigInt64(0) - 1n);
        const raw = { [id]: [{ s: "cloudy", a: weather(2.9), lu: bits.getFloat64(0) }] };
        expect(parseOutdoorHistory(raw, id)).toEqual([{ celsius: 2.9, at: 1795904399874 }]);
      });
    });

    describe("With a malformed response", () => {
      it("returns no sample", () => {
        const id = "weather.weer_home";
        for (const raw of [
          null,
          [],
          "x",
          {},
          { [id]: "x" },
          { [id]: [{ s: "cloudy" }, { a: weather(3), lu: "x" }, null] },
        ]) {
          expect(parseOutdoorHistory(raw, id), JSON.stringify(raw)).toEqual([]);
        }
      });
    });
  });

  describe("calendar", () => {
    const FAMILY = "calendar.family";
    const WORK = "calendar.work";
    const ZONE = "Europe/Amsterdam";
    const iso = (at: number): string => new Date(at).toISOString();
    const SKI = "Vacation in the Alps";
    /** T is 2026-11-15, 13:00 in Amsterdam (UTC+1). */
    const TRIP = { start: "2026-11-20", end: "2026-11-23", summary: SKI, description: "Hut 4" };
    const TRIP_READ = {
      title: SKI,
      from: Date.UTC(2026, 10, 19, 23),
      until: Date.UTC(2026, 10, 22, 23),
    };
    const FAR = {
      start: "2027-01-12T08:00:00+01:00",
      end: "2027-01-12T18:00:00+01:00",
      summary: "Vacation day",
    };
    const FAR_READ = {
      title: "Vacation day",
      from: Date.UTC(2027, 0, 12, 7),
      until: Date.UTC(2027, 0, 12, 17),
    };
    const MEETING = {
      start: "2026-11-16T09:00:00+01:00",
      end: "2026-11-16T10:00:00+01:00",
      summary: "Meeting",
    };

    type Asked = Readonly<{ entityId: unknown; from: unknown; to: unknown }>;
    /** Every question about a calendar, in order. */
    const asked = (w: World): readonly Asked[] =>
      w.ha.services().map((call) => {
        const data = call.service_data as Readonly<Record<string, unknown>>;
        return {
          entityId: (call.target as Readonly<Record<string, unknown>>).entity_id,
          from: data.start_date_time,
          to: data.end_date_time,
        };
      });

    /** The link watching the family's calendar from its start, up; the calendar is `state`. */
    async function started(
      options: Readonly<{
        state?: string | null;
        readTo?: number;
        prepare?: (ha: FakeHa) => void;
      }> = {},
    ): Promise<World & { data: unknown[] }> {
      const { state = "off" } = options;
      const ha = await startFakeHa();
      cleanups.push(() => ha.stop());
      seed(ha);
      ha.setCalendar(FAMILY, [TRIP, FAR]);
      ha.setCalendar(WORK, [MEETING]);
      ha.setState(WORK, "off", {}, T);
      ha.setEntity({ entity_id: "sensor.probe", device_id: "d1" });
      ha.setState("sensor.probe", "0", C, T);
      if (state !== null) ha.setState(FAMILY, state, { message: SKI }, T);
      options.prepare?.(ha);
      const clock = createManualClock(T);
      const warnings: string[] = [];
      const data: unknown[] = [];
      const link = createHaLink({ url: ha.url, token: "test-token" }, clock, {
        warn: (message, more) => {
          warnings.push(message);
          data.push(more);
        },
      });
      cleanups.push(() => link.stop());
      const events: HaEvent[] = [];
      let syncs = 0;
      link.watch(new Set(["sensor.probe"]));
      link.watchCalendar(FAMILY, ZONE, options.readTo);
      link.start((event) => events.push(event));
      await until(() => {
        expect(link.up()).toBe(true);
      });
      const count = (): number => events.filter((event) => event.kind === "changed").length;
      return {
        ha,
        clock,
        link,
        events,
        warnings,
        data,
        kinds: () => events.map((event) => event.kind),
        changedCount: () => count() - syncs,
        async sync() {
          syncs += 1;
          ha.setState("sensor.probe", String(syncs), C, T + syncs);
          await until(() => {
            expect(link.sensor("sensor.probe")?.celsius).toBe(syncs);
          });
        },
      };
    }

    async function read(w: World, readAt: number): Promise<void> {
      await until(() => {
        expect(w.link.calendar()?.readAt).toBe(readAt);
      });
    }

    async function asks(w: World, count: number): Promise<void> {
      await until(() => {
        expect(asked(w)).toHaveLength(count);
      });
    }

    async function lose(w: World): Promise<void> {
      w.ha.refuseConnections(true);
      w.ha.dropConnections();
      await until(() => {
        expect(w.link.state()).toBe("down");
      });
    }

    /** The link back after `lose`: the library tries again by itself, on its own real timer. */
    async function back(w: World): Promise<void> {
      w.ha.refuseConnections(false);
      await until(() => {
        expect(w.link.up()).toBe(true);
      });
    }

    describe("With no calendar watched", () => {
      it("gives nothing and asks nothing", async () => {
        const w = await world();
        expect(w.link.calendar()).toBeUndefined();
        await pass(w, CALENDAR_READ_MS);
        await w.link.notify("n", "t", "m");
        expect(w.ha.services().map((call) => call.domain)).toEqual(["persistent_notification"]);
      });
    });

    describe("On load with a calendar watched", () => {
      it("asks for the events of the next 14 days and gives them with readAt", async () => {
        const w = await started();
        await read(w, T);
        expect(w.ha.services()).toEqual([
          {
            type: "call_service",
            domain: "calendar",
            service: "get_events",
            service_data: { start_date_time: iso(T), end_date_time: iso(T + 14 * DAY_MS) },
            target: { entity_id: FAMILY },
            return_response: true,
          },
        ]);
        expect(w.link.calendar()).toEqual({
          ref: "ha:calendar.family",
          state: "available",
          readAt: T,
          events: [TRIP_READ],
        });
      });

      it("sends one changed for the answer", async () => {
        const w = await started();
        await read(w, T);
        await w.sync();
        expect(w.changedCount()).toBe(1);
      });

      it("asks once with the zone that the listener sets on link_up", async () => {
        const ha = await startFakeHa();
        cleanups.push(() => ha.stop());
        ha.setCalendar(FAMILY, [TRIP]);
        ha.setState(FAMILY, "off", {}, T);
        const link = createHaLink({ url: ha.url, token: "test-token" }, createManualClock(T));
        cleanups.push(() => link.stop());
        link.watchCalendar(FAMILY, "UTC");
        link.start((event) => {
          if (event.kind === "link_up") link.watchCalendar(FAMILY, ZONE);
        });
        await until(() => {
          expect(link.calendar()?.events).toEqual([TRIP_READ]);
        });
        expect(ha.services()).toHaveLength(1);
      });
    });

    describe("With `readTo` later than 14 days ahead", () => {
      it("asks up to it", async () => {
        const readTo = T + 60 * DAY_MS;
        const w = await started({ readTo });
        await read(w, T);
        expect(asked(w)).toEqual([{ entityId: FAMILY, from: iso(T), to: iso(readTo) }]);
        expect(w.link.calendar()?.events).toEqual([TRIP_READ, FAR_READ]);
      });
    });

    describe("With `readTo` moved past what was asked for last", () => {
      it("asks at once", async () => {
        const w = await started();
        await read(w, T);
        w.link.watchCalendar(FAMILY, ZONE, T + 60 * DAY_MS);
        await until(() => {
          expect(w.link.calendar()?.events).toEqual([TRIP_READ, FAR_READ]);
        });
        expect(asked(w).map(({ to }) => to)).toEqual([iso(T + 14 * DAY_MS), iso(T + 60 * DAY_MS)]);
      });

      it("asks nothing for the same one again, an earlier one or none", async () => {
        const w = await started({ readTo: T + 60 * DAY_MS });
        await read(w, T);
        for (const readTo of [T + 60 * DAY_MS, T + 20 * DAY_MS, undefined]) {
          w.link.watchCalendar(FAMILY, ZONE, readTo);
        }
        await w.sync();
        expect(asked(w)).toHaveLength(1);
      });

      it("takes only the later answer when the earlier question is still open", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.holdCalendar(true);
          },
        });
        await asks(w, 1);
        w.link.watchCalendar(FAMILY, ZONE, T + 60 * DAY_MS);
        await asks(w, 2);
        w.ha.holdCalendar(false);
        await read(w, T);
        await w.sync();
        expect(w.link.calendar()?.events).toEqual([TRIP_READ, FAR_READ]);
        expect(w.changedCount()).toBe(1);
      });
    });

    describe("With `readTo` more than two years ahead", () => {
      const YEARS = [Date.UTC(2126, 0, 1), Date.UTC(20270, 0, 1)] as const;
      const cap = T + CALENDAR_MAX_AHEAD_MS;

      it("asks up to two years ahead", async () => {
        expect(CALENDAR_MAX_AHEAD_MS).toBe(2 * 365 * DAY_MS);
        for (const readTo of YEARS) {
          const w = await started({ readTo });
          await read(w, T);
          expect(asked(w).map(({ to }) => to)).toEqual([iso(cap)]);
          expect(w.link.calendar()?.events).toEqual([TRIP_READ, FAR_READ]);
        }
      });

      it("does not ask again as time goes by, until the 30 minutes are over", async () => {
        const w = await started({ readTo: YEARS[0] });
        await read(w, T);
        for (let tick = 0; tick < 5; tick += 1) {
          await pass(w, MINUTE_MS);
          for (const readTo of YEARS) w.link.watchCalendar(FAMILY, ZONE, readTo);
        }
        await w.sync();
        expect(asked(w)).toHaveLength(1);
        await pass(w, CALENDAR_READ_MS - 5 * MINUTE_MS);
        await read(w, T + CALENDAR_READ_MS);
        expect(asked(w)[1]?.to).toBe(iso(cap + CALENDAR_READ_MS));
      });
    });

    describe("After 30 minutes", () => {
      it("asks again", async () => {
        const w = await started();
        await read(w, T);
        w.ha.setCalendar(FAMILY, []);
        await pass(w, 30 * MINUTE_MS - 1);
        expect(asked(w)).toHaveLength(1);
        w.clock.advance(1);
        await read(w, T + 30 * MINUTE_MS);
        expect(asked(w)[1]).toEqual({
          entityId: FAMILY,
          from: iso(T + 30 * MINUTE_MS),
          to: iso(T + 30 * MINUTE_MS + 14 * DAY_MS),
        });
        expect(w.link.calendar()?.events).toEqual([]);
      });
    });

    describe("With the entity no longer showing a value", () => {
      it.each(["unavailable", "unknown"])(
        "gives no `readAt` until it is read again, and keeps the events: %s",
        async (shown) => {
          const w = await started();
          await read(w, T);
          w.ha.setState(FAMILY, shown, {}, T + 1);
          await until(() => {
            expect(w.link.calendar()).toEqual({
              ref: "ha:calendar.family",
              state: "unavailable",
              readAt: undefined,
              unreadSince: T,
              events: [TRIP_READ],
            });
          });
          w.ha.holdCalendar(true);
          w.ha.setState(FAMILY, "off", {}, T + 2);
          await asks(w, 2);
          expect(w.link.calendar()).toMatchObject({
            state: "available",
            readAt: undefined,
            events: [TRIP_READ],
          });
          w.ha.holdCalendar(false);
          await read(w, T);
        },
      );

      it("does so with its state removed", async () => {
        const w = await started();
        await read(w, T);
        w.ha.removeState(FAMILY);
        await until(() => {
          expect(w.link.calendar()).toMatchObject({
            state: "missing",
            readAt: undefined,
            events: [TRIP_READ],
          });
        });
      });

      it("sends a changed", async () => {
        const w = await started();
        await read(w, T);
        await w.sync();
        const before = w.changedCount();
        w.ha.setState(FAMILY, "unavailable", {}, T + 1);
        await w.sync();
        expect(w.changedCount()).toBe(before + 1);
      });

      it("drops the answer to a question asked before", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.holdCalendar(true);
          },
        });
        await asks(w, 1);
        w.ha.setState(FAMILY, "unavailable", {}, T + 1);
        await until(() => {
          expect(w.link.calendar()?.state).toBe("unavailable");
        });
        w.ha.holdCalendar(false);
        await w.sync();
        expect(w.link.calendar()).toMatchObject({ readAt: undefined, events: [] });
      });

      it("asks nothing after 30 minutes", async () => {
        const w = await started();
        await read(w, T);
        w.ha.setState(FAMILY, "unavailable", {}, T + 1);
        await until(() => {
          expect(w.link.calendar()?.state).toBe("unavailable");
        });
        await pass(w, CALENDAR_READ_MS);
        await w.sync();
        expect(asked(w)).toHaveLength(1);
      });
    });

    describe("With the calendar going from off to on", () => {
      it("keeps the reading and asks nothing", async () => {
        const w = await started();
        await read(w, T);
        w.ha.setState(FAMILY, "on", {}, T + 1);
        await w.sync();
        expect(w.link.calendar()).toMatchObject({ state: "available", readAt: T });
        expect(asked(w)).toHaveLength(1);
      });
    });

    describe("With the entity unavailable at the load and showing a value later", () => {
      it("asks when it does, not before", async () => {
        const w = await started({ state: "unavailable" });
        await pass(w, CALENDAR_READ_MS);
        await w.sync();
        expect(asked(w)).toEqual([]);
        expect(w.link.calendar()).toMatchObject({ state: "unavailable", readAt: undefined });
        w.ha.setState(FAMILY, "on", {}, T + 1);
        await read(w, T + CALENDAR_READ_MS);
        expect(asked(w)).toHaveLength(1);
      });
    });

    describe("With an error or no answer in 10 seconds", () => {
      const later = T + CALENDAR_READ_MS;

      it.each([
        ["an error", "call_service", "service_validation_error"],
        ["no answer", "stall:call_service", "timeout"],
      ])(
        "keeps the last reading, logs a warning without titles, and asks again in 30 minutes: %s",
        async (_what, failure, code) => {
          const w = await started();
          await read(w, T);
          w.ha.failNext(failure, code);
          await pass(w, CALENDAR_READ_MS);
          await asks(w, 2);
          if (code === "timeout") {
            w.clock.advance(CALENDAR_TIMEOUT_MS - 1);
            await w.sync();
            expect(w.warnings).toEqual([]);
            w.clock.advance(1);
          }
          await until(() => {
            expect(w.warnings).toEqual(["reading the vacation calendar failed"]);
          });
          expect(w.data).toEqual([{ error: code }]);
          expect(w.link.calendar()).toMatchObject({ readAt: T, events: [TRIP_READ] });
          await pass(w, later + CALENDAR_READ_MS - 1 - w.clock.nowMs());
          expect(asked(w)).toHaveLength(2);
          w.clock.advance(1);
          await read(w, later + CALENDAR_READ_MS);
          expect(w.warnings).toHaveLength(1);
        },
      );

      it("does so with an answer that holds no events of the calendar", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.setState("calendar.odd", "off", {}, T);
          },
        });
        w.link.watchCalendar("calendar.odd", ZONE);
        await until(() => {
          expect(w.data).toEqual([{ error: "answer_invalid" }]);
        });
        expect(w.link.calendar()).toMatchObject({ state: "available", readAt: undefined });
      });

      it("drops an answer that comes after them", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.holdCalendar(true);
          },
        });
        await asks(w, 1);
        w.clock.advance(CALENDAR_TIMEOUT_MS);
        await until(() => {
          expect(w.warnings).toHaveLength(1);
        });
        w.ha.holdCalendar(false);
        await w.sync();
        expect(w.link.calendar()).toMatchObject({ readAt: undefined, events: [] });
      });
    });

    describe("With another calendar watched", () => {
      it("drops the old reading and asks at once", async () => {
        const w = await started();
        await read(w, T);
        w.link.watchCalendar(WORK, ZONE);
        expect(w.link.calendar()).toEqual({
          ref: "ha:calendar.work",
          state: "available",
          readAt: undefined,
          events: [],
        });
        await read(w, T);
        expect(asked(w).map(({ entityId }) => entityId)).toEqual([FAMILY, WORK]);
        expect(w.link.calendar()?.events.map(({ title }) => title)).toEqual(["Meeting"]);
      });
    });

    describe("With none watched any more", () => {
      it("gives nothing and asks nothing after 30 minutes", async () => {
        const w = await started();
        await read(w, T);
        w.link.watchCalendar(undefined, ZONE);
        expect(w.link.calendar()).toBeUndefined();
        // The poll and the ping alone.
        expect(w.clock.pending()).toBe(2);
        await pass(w, CALENDAR_READ_MS);
        await w.sync();
        expect(asked(w)).toHaveLength(1);
      });
    });

    describe("With another zone", () => {
      it("drops the old reading and asks at once, and an all-day event moves with it", async () => {
        const w = await started();
        await read(w, T);
        w.link.watchCalendar(FAMILY, "UTC");
        expect(w.link.calendar()).toMatchObject({ readAt: undefined, events: [] });
        await read(w, T);
        expect(w.link.calendar()?.events).toEqual([
          { title: SKI, from: Date.UTC(2026, 10, 20), until: Date.UTC(2026, 10, 23) },
        ]);
      });
    });

    describe("With an answer for the calendar watched before", () => {
      it("drops it", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.holdCalendar(true);
            ha.setState(WORK, "unavailable", {}, T);
          },
        });
        await asks(w, 1);
        w.link.watchCalendar(WORK, ZONE);
        w.ha.holdCalendar(false);
        await w.sync();
        expect(w.link.calendar()).toEqual({
          ref: "ha:calendar.work",
          state: "unavailable",
          readAt: undefined,
          unreadSince: T,
          events: [],
        });
        expect(w.warnings).toEqual([]);
      });
    });

    describe("With an entity Home Assistant does not have", () => {
      it("says missing", async () => {
        const w = await started({ state: null });
        expect(w.link.calendar()).toEqual({
          ref: "ha:calendar.family",
          state: "missing",
          readAt: undefined,
          unreadSince: T,
          events: [],
        });
        await w.sync();
        expect(asked(w)).toEqual([]);
      });

      it("says unavailable while it has a registry entry for it", async () => {
        const w = await started({
          state: null,
          prepare: (ha) => {
            ha.setEntity({ entity_id: FAMILY });
          },
        });
        expect(w.link.calendar()?.state).toBe("unavailable");
      });
    });

    describe("With the link down", () => {
      it("says unknown and keeps the events", async () => {
        const w = await started();
        await read(w, T);
        await lose(w);
        expect(w.link.calendar()).toEqual({
          ref: "ha:calendar.family",
          state: "unknown",
          readAt: undefined,
          events: [TRIP_READ],
        });
      });

      it("reads it again at the next load", { timeout: SLOW }, async () => {
        const w = await started();
        await read(w, T);
        await lose(w);
        w.clock.advance(MINUTE_MS);
        await back(w);
        await read(w, T + MINUTE_MS);
        expect(asked(w)).toHaveLength(2);
      });

      it("logs nothing about a question it cut off, and leaves no timer", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.holdCalendar(true);
          },
        });
        await asks(w, 1);
        // The poll, the ping, the 10-second limit and the next question.
        expect(w.clock.pending()).toBe(4);
        await lose(w);
        expect(w.clock.pending()).toBe(0);
        expect(w.warnings).toEqual([]);
      });
    });

    describe("After several losses of the link", () => {
      it("holds one timer for the next question", { timeout: SLOW }, async () => {
        const w = await started();
        await read(w, T);
        for (let round = 1; round <= 3; round += 1) {
          w.ha.dropConnections();
          await until(() => {
            expect(w.kinds().filter((kind) => kind === "link_up")).toHaveLength(round + 1);
          });
          await read(w, T);
        }
        // The poll, the ping and the next question.
        expect(w.clock.pending()).toBe(3);
      });
    });

    describe("After stop", () => {
      it("leaves no timer, with a question open", async () => {
        const w = await started({
          prepare: (ha) => {
            ha.holdCalendar(true);
          },
        });
        await asks(w, 1);
        await w.link.stop();
        expect(w.clock.pending()).toBe(0);
        w.link.watchCalendar(WORK, ZONE);
        expect(w.clock.pending()).toBe(0);
        expect(w.warnings).toEqual([]);
      });
    });
  });

  describe("presence", () => {
    const IGOR = "person.igor";
    const YULIA = "person.yulia";
    const GHOST = "person.ghost";
    const SITTER = "input_boolean.sitter";
    const HOME_ZONE = "zone.home";
    const NEAR_HOME = "zone.near_home";
    const TWELVE_TWENTY = T + 20 * MINUTE_MS;
    const TWELVE_TWENTY_FIVE = T + 25 * MINUTE_MS;
    const TWELVE_THIRTY = T + 30 * MINUTE_MS;

    /**
     * The link watching Igor (home since 09:00), Yulia (not_home since 10:00), the sitter's
     * keep-home switch (on since 09:00) and both zones, up.
     */
    async function present(
      options: Readonly<{ trackers?: readonly string[]; probe?: boolean }> = {},
    ): Promise<World> {
      const w = await world({
        start: false,
        probe: options.probe ?? false,
        seed: (ha) => {
          seed(ha);
          ha.setState(HOME_ZONE, "0", { friendly_name: "Home" }, NINE);
          ha.setState(NEAR_HOME, "0", { friendly_name: "Near Home" }, NINE);
          ha.setState(IGOR, "home", { friendly_name: "Igor" }, NINE);
          ha.setState(YULIA, "not_home", { friendly_name: "Yulia" }, TEN);
          ha.setState(SITTER, "on", {}, NINE);
        },
      });
      w.link.watchPresence(options.trackers ?? [IGOR, YULIA], [SITTER], [HOME_ZONE, NEAR_HOME], []);
      startOn(w);
      await until(() => {
        expect(w.link.presence()?.up).toBe(true);
      });
      return w;
    }

    const readingOf = (w: World, entityId: string): unknown =>
      w.link.presence()?.readings.get(`ha:${entityId}`);

    /** Drops the link at 12:00 and keeps Home Assistant unreachable. */
    async function lost(w: World): Promise<void> {
      w.ha.refuseConnections(true);
      w.ha.dropConnections();
      await until(() => {
        expect(w.link.state()).toBe("down");
      });
    }

    /**
     * Lost at 12:00. While it is away Yulia comes home at 12:20 and Home Assistant restarts at
     * 12:25 (Igor's `home` repeated with a new last_changed); it is back at 12:30.
     */
    async function backAfterLoss(w: World): Promise<void> {
      await lost(w);
      w.ha.setState(YULIA, "home", { friendly_name: "Yulia" }, TWELVE_TWENTY);
      w.ha.setState(IGOR, "home", { friendly_name: "Igor" }, TWELVE_TWENTY_FIVE);
      w.clock.advance(30 * MINUTE_MS);
      w.ha.refuseConnections(false);
      await until(() => {
        expect(w.link.state()).toBe("up");
        expect(w.ha.histories()).toHaveLength(1);
      });
    }

    describe("With no presence entity watched", () => {
      it("returns undefined", async () => {
        const w = await world();
        expect(w.link.presence()).toBeUndefined();
      });
    });

    describe("With person.igor state home at the first load", () => {
      it("returns its reading with lastAt from its last_changed", async () => {
        const w = await present();
        expect(readingOf(w, IGOR)).toEqual({ state: "home", lastState: "home", lastAt: NINE });
      });
    });

    describe('With zone.near_home friendly_name "Near Home"', () => {
      it("returns its name under ha:zone.near_home", async () => {
        const w = await present();
        expect(w.link.presence()?.zoneNames.get("ha:zone.near_home")).toBe("Near Home");
      });
    });

    describe("With a tracker absent after a load", () => {
      it("returns a reading with state undefined", async () => {
        const w = await present({ trackers: [IGOR, GHOST] });
        expect(readingOf(w, GHOST)).toEqual({
          state: undefined,
          lastState: undefined,
          lastAt: undefined,
        });
      });
    });

    describe("With the link lost at 12:00", () => {
      it("returns up false with lostAt 12:00", async () => {
        const w = await present();
        await lost(w);
        expect(w.link.presence()).toMatchObject({ up: false, lostAt: T });
      });

      it("keeps the last readings", async () => {
        const w = await present();
        const before = w.link.presence()?.readings;
        await lost(w);
        expect(w.link.presence()?.readings).toEqual(before);
        // A sitter's keep-home switch stays on through the loss.
        expect(readingOf(w, SITTER)).toMatchObject({ state: "on" });
      });
    });

    describe("With the link back after that loss", () => {
      it(
        "returns up true with lostAt undefined",
        async () => {
          const w = await present();
          await backAfterLoss(w);
          await until(() => {
            expect(w.link.presence()?.up).toBe(true);
          });
          expect(w.link.presence()?.lostAt).toBeUndefined();
        },
        SLOW,
      );
    });

    describe("With a state_changed of a tracker", () => {
      it("updates its reading", async () => {
        const w = await present();
        w.ha.setState(YULIA, "home", {}, ELEVEN);
        await until(() => {
          expect(readingOf(w, YULIA)).toEqual({
            state: "home",
            lastState: "home",
            lastAt: ELEVEN,
          });
        });
      });

      it("reports changed", async () => {
        const w = await present();
        const before = w.changedCount();
        w.ha.setState(YULIA, "home", {}, ELEVEN);
        await until(() => {
          expect(w.changedCount()).toBeGreaterThan(before);
        });
      });
    });

    describe("With a tracker going not_home → unavailable → not_home", () => {
      it("keeps lastState not_home and its lastAt", async () => {
        const w = await present();
        w.ha.setState(YULIA, "unavailable", {}, ELEVEN);
        await until(() => {
          expect(readingOf(w, YULIA)).toMatchObject({ state: "unavailable" });
        });
        w.ha.setState(YULIA, "not_home", {}, T);
        await until(() => {
          expect(readingOf(w, YULIA)).toEqual({
            state: "not_home",
            lastState: "not_home",
            lastAt: TEN,
          });
        });
      });
    });

    describe('With a tracker going not_home → "Work" (not a home zone)', () => {
      it('sets lastState "Work"', async () => {
        const w = await present();
        w.ha.setState(YULIA, "Work", {}, ELEVEN);
        await until(() => {
          expect(readingOf(w, YULIA)).toMatchObject({ state: "Work", lastState: "Work" });
        });
      });

      it("keeps its lastAt", async () => {
        const w = await present();
        w.ha.setState(YULIA, "Work", {}, ELEVEN);
        await until(() => {
          expect(readingOf(w, YULIA)).toMatchObject({ state: "Work" });
        });
        expect(readingOf(w, YULIA)).toMatchObject({ lastAt: TEN });
      });
    });

    describe("With watch called later with the sensors only", () => {
      it("keeps the presence entities watched", async () => {
        const w = await present();
        w.link.watch(new Set([TEMP]));
        w.ha.setState(YULIA, "home", {}, ELEVEN);
        await until(() => {
          expect(readingOf(w, YULIA)).toEqual({
            state: "home",
            lastState: "home",
            lastAt: ELEVEN,
          });
        });
        expect(readingOf(w, IGOR)).toEqual({ state: "home", lastState: "home", lastAt: NINE });
      });
    });

    describe("With a load after a loss at 12:00", () => {
      it(
        "asks history/history_during_period for the trackers from 12:00, no attributes, with the start state",
        async () => {
          const w = await present();
          await backAfterLoss(w);
          expect(w.ha.histories()[0]).toEqual({
            type: "history/history_during_period",
            start_time: new Date(T).toISOString(),
            entity_ids: [IGOR, YULIA],
            include_start_time_state: true,
            significant_changes_only: false,
            no_attributes: true,
          });
        },
        SLOW,
      );

      it(
        "sets each tracker's lastState and lastAt from the history",
        async () => {
          const w = await present();
          await backAfterLoss(w);
          await until(() => {
            expect(w.link.presence()?.up).toBe(true);
          });
          expect(readingOf(w, YULIA)).toEqual({
            state: "home",
            lastState: "home",
            lastAt: TWELVE_TWENTY,
          });
        },
        SLOW,
      );

      it(
        "keeps the lastAt from before the loss for a tracker with no home-value change",
        async () => {
          const w = await present();
          await backAfterLoss(w);
          await until(() => {
            expect(w.link.presence()?.up).toBe(true);
          });
          // Its reloaded last_changed is the restart's 12:25 (device-notes item 28).
          expect(readingOf(w, IGOR)).toEqual({ state: "home", lastState: "home", lastAt: NINE });
        },
        SLOW,
      );
    });

    describe("With a load after a loss and the trackers' history not answered", () => {
      /** Back after the loss at 12:00, the history read received and left unanswered. */
      async function waiting(): Promise<World> {
        const w = await present();
        w.ha.failNext("stall:history/history_during_period");
        await backAfterLoss(w);
        return w;
      }

      it(
        "returns up false with lostAt 12:00 while the read is out",
        async () => {
          const w = await waiting();
          expect(w.link.state()).toBe("up");
          expect(w.link.presence()).toMatchObject({ up: false, lostAt: T });
        },
        SLOW,
      );

      it(
        "keeps each tracker's lastState and lastAt from before the loss while the read is out",
        async () => {
          const w = await waiting();
          // Yulia came home at 12:20, which the reloaded state shows; the history has not said so.
          expect(readingOf(w, YULIA)).toEqual({
            state: "home",
            lastState: "not_home",
            lastAt: TEN,
          });
        },
        SLOW,
      );

      it(
        "returns up true with lostAt undefined once the read times out after 10 s",
        async () => {
          const w = await waiting();
          w.clock.advance(HA_LABEL_TIMEOUT_MS);
          await until(() => {
            expect(w.link.presence()?.up).toBe(true);
          });
          expect(w.link.presence()?.lostAt).toBeUndefined();
          expect(readingOf(w, YULIA)).toMatchObject({ lastState: "home", lastAt: TWELVE_THIRTY });
        },
        SLOW,
      );
    });

    describe("With a tracker unavailable before the loss and home in the history with no change", () => {
      it(
        "sets its lastAt to the load time",
        async () => {
          const w = await present();
          // Yulia's phone goes off at 11:00: the kept value stays not_home. The history from 12:00
          // starts in unavailable, so its only reporting row is 12:20's home: no change in it.
          w.ha.setState(YULIA, "unavailable", {}, ELEVEN);
          await until(() => {
            expect(readingOf(w, YULIA)).toMatchObject({ state: "unavailable" });
          });
          await backAfterLoss(w);
          await until(() => {
            expect(w.link.presence()?.up).toBe(true);
          });
          expect(readingOf(w, YULIA)).toEqual({
            state: "home",
            lastState: "home",
            lastAt: TWELVE_THIRTY,
          });
        },
        SLOW,
      );
    });

    describe("With the history call failing", () => {
      async function failedBackfill(): Promise<World> {
        const w = await present();
        w.ha.failNext("history/history_during_period");
        await backAfterLoss(w);
        await until(() => {
          expect(w.link.presence()?.up).toBe(true);
        });
        return w;
      }

      it(
        "logs one warning",
        async () => {
          const w = await failedBackfill();
          // A round trip after the failure: nothing more is logged for it.
          w.ha.setState(TEMP, "21", C, T);
          await until(() => {
            expect(celsiusOf(w)).toBe(21);
          });
          expect(w.warnings).toHaveLength(1);
        },
        SLOW,
      );

      it(
        "sets each tracker's lastAt to the load time",
        async () => {
          const w = await failedBackfill();
          expect(readingOf(w, IGOR)).toMatchObject({ lastAt: TWELVE_THIRTY });
          expect(readingOf(w, YULIA)).toMatchObject({ lastAt: TWELVE_THIRTY });
        },
        SLOW,
      );
    });
  });

  describe("presence (near-home zones)", () => {
    const IGOR = "person.igor";
    const NEAR = "Near Home";

    /** The link watching Igor, in `state` since 10:00, with zone.near_home a near-home zone, up. */
    async function near(igor: string): Promise<World> {
      const w = await world({
        start: false,
        seed: (ha) => {
          seed(ha);
          ha.setState("zone.home", "0", { friendly_name: "Home" }, NINE);
          ha.setState("zone.near_home", "0", { friendly_name: NEAR }, NINE);
          ha.setState(IGOR, igor, { friendly_name: "Igor" }, TEN);
        },
      });
      w.link.watchPresence([IGOR], [], ["zone.home"], ["zone.near_home"]);
      startOn(w);
      await until(() => {
        expect(w.link.presence()?.up).toBe(true);
      });
      return w;
    }

    const readingOf = (w: World): unknown => w.link.presence()?.readings.get(`ha:${IGOR}`);

    describe("With a near zone watched", () => {
      it("returns its name beside the home zones' names", async () => {
        const w = await near("home");
        expect(w.link.presence()?.zoneNames).toEqual(
          new Map([
            ["ha:zone.home", "Home"],
            ["ha:zone.near_home", NEAR],
          ]),
        );
      });
      it("reports changed when it is renamed", async () => {
        const w = await near("home");
        const before = w.changedCount();
        w.ha.setState("zone.near_home", "0", { friendly_name: "Village" }, ELEVEN);
        await until(() => {
          expect(w.changedCount()).toBeGreaterThan(before);
        });
        expect(w.link.presence()?.zoneNames.get("ha:zone.near_home")).toBe("Village");
      });
    });

    describe("With a tracker that goes from far to near", () => {
      it("does not move lastAt", async () => {
        const w = await near("not_home");
        w.ha.setState(IGOR, NEAR, {}, ELEVEN);
        await until(() => {
          expect(readingOf(w)).toMatchObject({ state: NEAR, lastState: NEAR });
        });
        expect(readingOf(w)).toMatchObject({ lastAt: TEN });
      });
    });

    describe("With a tracker that goes from home to near", () => {
      it("moves lastAt", async () => {
        const w = await near("home");
        w.ha.setState(IGOR, NEAR, {}, ELEVEN);
        await until(() => {
          expect(readingOf(w)).toEqual({ state: NEAR, lastState: NEAR, lastAt: ELEVEN });
        });
      });
    });

    describe("With a tracker that went from far to near during a lost link", () => {
      it(
        "keeps the lastAt from before the loss",
        async () => {
          const w = await near("not_home");
          w.ha.refuseConnections(true);
          w.ha.dropConnections();
          await until(() => {
            expect(w.link.state()).toBe("down");
          });
          w.ha.setState(IGOR, NEAR, {}, T + 20 * MINUTE_MS);
          w.clock.advance(30 * MINUTE_MS);
          w.ha.refuseConnections(false);
          await until(() => {
            expect(w.link.presence()?.up).toBe(true);
          });
          expect(readingOf(w)).toEqual({ state: NEAR, lastState: NEAR, lastAt: TEN });
        },
        SLOW,
      );
    });
  });

  describe("parsePresenceHistory", () => {
    const REF = "ha:person.igor";
    const ID = "person.igor";
    const ZONES: ReadonlyMap<string, string | undefined> = new Map([["ha:zone.home", "Home"]]);
    const s = (at: number): number => at / 1000;

    describe("With home, then home again with a new last_changed (a restart)", () => {
      it("gives lastState home and lastAt undefined (no change)", () => {
        const raw = {
          [ID]: [
            { s: "home", lu: s(NINE) },
            { s: "home", lu: s(ELEVEN) },
          ],
        };
        expect(parsePresenceHistory(raw, ZONES).get(REF)).toEqual({
          lastState: "home",
          lastAt: undefined,
        });
      });
    });

    describe("With only the include_start_time_state row", () => {
      it("gives lastAt undefined (no change)", () => {
        const raw = { [ID]: [{ s: "not_home", lu: s(T) }] };
        expect(parsePresenceHistory(raw, ZONES).get(REF)).toEqual({
          lastState: "not_home",
          lastAt: undefined,
        });
      });
    });

    describe('With not_home, then "Near Home" (zone.near_home not a home zone)', () => {
      const raw = {
        [ID]: [
          { s: "not_home", lu: s(T) },
          { s: "Near Home", lu: s(T + 10 * MINUTE_MS) },
        ],
      };

      it('gives lastState "Near Home"', () => {
        expect(parsePresenceHistory(raw, ZONES).get(REF)?.lastState).toBe("Near Home");
      });

      it("gives lastAt undefined (the home value did not change)", () => {
        expect(parsePresenceHistory(raw, ZONES).get(REF)?.lastAt).toBeUndefined();
      });
    });

    describe("With not_home, unavailable, not_home", () => {
      it("gives lastState not_home and lastAt undefined (no change)", () => {
        const raw = {
          [ID]: [
            { s: "not_home", lu: s(T) },
            { s: "unavailable", lu: s(T + 5 * MINUTE_MS) },
            { s: "not_home", lu: s(T + 6 * MINUTE_MS) },
          ],
        };
        expect(parsePresenceHistory(raw, ZONES).get(REF)).toEqual({
          lastState: "not_home",
          lastAt: undefined,
        });
      });
    });

    describe("With not_home, then home at 12:20", () => {
      it("gives lastAt 12:20", () => {
        const raw = {
          [ID]: [
            { s: "not_home", lu: s(T) },
            { s: "home", lu: s(T + 20 * MINUTE_MS) },
          ],
        };
        expect(parsePresenceHistory(raw, ZONES).get(REF)?.lastAt).toBe(T + 20 * MINUTE_MS);
      });
    });
  });

  describe("names", () => {
    describe("With a sensor whose state has a friendly_name", () => {
      it("entityName returns it", async () => {
        const w = await world();
        expect(w.link.entityName(TEMP)).toBe("Bathroom");
      });
    });

    describe("With an entity that has a registry entry with a name and no state", () => {
      it("entityName returns the registry's name", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setEntity({ entity_id: "sensor.named", name: "Hallway", original_name: "Original" });
            ha.setEntity({ entity_id: "sensor.orig", original_name: "Original" });
          },
        });
        expect(w.link.entityName("sensor.named")).toBe("Hallway");
        expect(w.link.entityName("sensor.orig")).toBe("Original");
      });
    });

    describe("With an area id of the area registry", () => {
      it("areaName returns the area's name", async () => {
        const w = await world({
          seed: (ha) => {
            ha.setArea({ area_id: "bath", name: "Bathroom" });
          },
        });
        expect(w.link.areaName("bath")).toBe("Bathroom");
      });
    });

    describe("With an unknown id", () => {
      it("both return undefined", async () => {
        const w = await world();
        expect(w.link.entityName("sensor.unknown")).toBeUndefined();
        expect(w.link.areaName("nowhere")).toBeUndefined();
      });
    });

    describe("When an area is renamed", () => {
      it("areaName returns the new name and changed is sent", async () => {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setArea({ area_id: "bath", name: "Bathroom" });
          },
        });
        w.ha.setArea({ area_id: "bath", name: "Spa" });
        await until(() => {
          expect(w.link.areaName("bath")).toBe("Spa");
        });
        expect(w.kinds()).toEqual(["link_up", "registries_changed"]);
      });
    });
  });

  describe("snapshot", () => {
    const VALVE = "z2m:0x00124b0000000001";
    const withValve = (area: string | null, extra?: (ha: FakeHa) => void) => (ha: FakeHa) => {
      seed(ha);
      ha.setArea({ area_id: "office", name: "Office", labels: ["heatmaster_ignore"] });
      ha.setArea({ area_id: "kitchen", name: "Kitchen" });
      ha.setDevice({
        id: "dv",
        identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
        area_id: area,
      });
      extra?.(ha);
    };

    describe("Before the first loading has finished", () => {
      it("returns undefined", async () => {
        const w = await world({ start: false });
        expect(w.link.snapshot()).toBeUndefined();
      });
    });

    describe('With an area "office" named "Office" carrying heatmaster_ignore', () => {
      it("areas holds office with that name and label", async () => {
        const w = await world({ seed: withValve("office") });
        expect(w.link.snapshot()?.areas.get("office")).toEqual({
          name: "Office",
          labels: ["heatmaster_ignore"],
        });
      });
    });

    describe('With a device with identifier ("mqtt", "zigbee2mqtt_0x00124b0000000001") in area office', () => {
      it("valveAreas maps z2m:0x00124b0000000001 to office", async () => {
        const w = await world({ seed: withValve("office") });
        expect(w.link.snapshot()?.valveAreas.get(VALVE)).toBe("office");
      });
    });

    describe("With that device without an area", () => {
      it("valveAreas maps it to null", async () => {
        const w = await world({ seed: withValve(null) });
        expect(w.link.snapshot()?.valveAreas.get(VALVE)).toBeNull();
      });
    });

    describe("With a device without a Zigbee2MQTT identifier", () => {
      it("valveAreas has no entry for it", async () => {
        const w = await world({
          seed: withValve("office", (ha) => {
            ha.setDevice({ id: "other", identifiers: [["hue", "abc"]], area_id: "office" });
          }),
        });
        expect([...(w.link.snapshot()?.valveAreas.keys() ?? [])].sort()).toEqual([
          VALVE,
          "z2m:0xaaa",
        ]);
      });
    });

    describe("With an entity whose own area is kitchen, on a device in office", () => {
      it("its areaId is kitchen", async () => {
        const w = await world({
          seed: withValve("office", (ha) => {
            ha.setEntity({ entity_id: "sensor.a", device_id: "dv", area_id: "kitchen" });
          }),
        });
        expect(w.link.snapshot()?.entities.get("sensor.a")?.areaId).toBe("kitchen");
      });
    });

    describe("With an entity without an area, on a device in office", () => {
      it("its areaId is office", async () => {
        const w = await world({
          seed: withValve("office", (ha) => {
            ha.setEntity({ entity_id: "sensor.a", device_id: "dv", area_id: null });
          }),
        });
        expect(w.link.snapshot()?.entities.get("sensor.a")?.areaId).toBe("office");
      });
    });

    describe("With an entity without an area and without a device", () => {
      it("its areaId is undefined", async () => {
        const w = await world({
          seed: withValve("office", (ha) => {
            ha.setEntity({ entity_id: "sensor.a" });
          }),
        });
        const entity = w.link.snapshot()?.entities.get("sensor.a");
        expect(entity).toBeDefined();
        expect(entity?.areaId).toBeUndefined();
      });
    });

    describe("With an entity labelled heatmaster_temp_sensor", () => {
      it("its labels hold heatmaster_temp_sensor", async () => {
        const w = await world({
          seed: withValve("office", (ha) => {
            ha.setEntity({ entity_id: "sensor.a", labels: ["heatmaster_temp_sensor"] });
          }),
        });
        expect(w.link.snapshot()?.entities.get("sensor.a")?.labels).toEqual([
          "heatmaster_temp_sensor",
        ]);
      });
    });

    describe('With the label heatmaster_schedule_day named "Heatmaster: Day"', () => {
      it('labels maps heatmaster_schedule_day to "Heatmaster: Day"', async () => {
        const w = await world({
          seed: withValve("office", (ha) => {
            ha.setLabel({ label_id: "heatmaster_schedule_day", name: "Heatmaster: Day" });
          }),
        });
        expect(w.link.snapshot()?.labels.get("heatmaster_schedule_day")).toBe("Heatmaster: Day");
      });
    });

    describe("While the link is down after a load", () => {
      it("returns the last loaded snapshot", async () => {
        const w = await world({ seed: withValve("office") });
        const before = w.link.snapshot();
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        expect(w.link.snapshot()).toBe(before);
      });
    });
  });

  describe("loading", () => {
    describe("On every connection", () => {
      it("config/label_registry/list is sent after the area registry list and before get_states", async () => {
        const w = await world();
        const order = w.ha.commands().filter((type) => LOAD_COMMANDS.includes(type));
        const at = (type: string): number => order.indexOf(type);
        expect(at("config/label_registry/list")).toBeGreaterThan(at("config/area_registry/list"));
        expect(at("config/label_registry/list")).toBeLessThan(at("get_states"));
      });

      it("label_registry_updated is subscribed", async () => {
        const w = await world();
        expect(w.ha.subscriptions()).toContain("label_registry_updated");
      });
    });
  });

  describe("registry events", () => {
    const place = (ha: FakeHa): void => {
      seed(ha);
      ha.setArea({ area_id: "office", name: "Office" });
      ha.setArea({ area_id: "kitchen", name: "Kitchen" });
      ha.setDevice({
        id: "dv",
        identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
        area_id: "office",
      });
    };

    describe("When a device moves to another area", () => {
      async function moved(): Promise<World> {
        const w = await world({ seed: place, probe: true });
        w.ha.setDevice({
          id: "dv",
          identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
          area_id: "kitchen",
        });
        await until(() => {
          expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("kitchen");
        });
        await w.sync();
        return w;
      }

      it("snapshot shows the new area", async () => {
        const w = await moved();
        expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("kitchen");
      });

      it("registries_changed is sent once", async () => {
        const w = await moved();
        expect(w.kinds().filter((kind) => kind === "registries_changed")).toHaveLength(1);
      });

      it("changed is not sent", async () => {
        const w = await moved();
        expect(w.changedCount()).toBe(0);
      });
    });

    describe("When a label is created", () => {
      it("the label registry is reloaded and registries_changed is sent", async () => {
        const w = await world({ seed: place });
        w.ha.setLabel({ label_id: "heatmaster_schedule_day", name: "Heatmaster: Day" });
        await until(() => {
          expect(w.link.snapshot()?.labels.get("heatmaster_schedule_day")).toBe("Heatmaster: Day");
        });
        expect(
          w.ha.commands().filter((type) => type === "config/label_registry/list"),
        ).toHaveLength(2);
        expect(w.kinds()).toEqual(["link_up", "registries_changed"]);
      });
    });

    describe("When an entity registry update changes nothing the link keeps", () => {
      it("no event is sent", async () => {
        const w = await world({ seed: place, probe: true });
        w.ha.setEntity({ entity_id: HUM, device_id: "d1" });
        await until(() => {
          expect(
            w.ha.commands().filter((type) => type === "config/entity_registry/list"),
          ).toHaveLength(2);
        });
        await w.sync();
        expect(w.kinds()).toEqual(["link_up", "changed"]);
        expect(w.changedCount()).toBe(0);
      });
    });

    describe("When an entity registry update changes only data snapshot does not hold", () => {
      async function renamed(): Promise<World> {
        const w = await world({ seed: place });
        w.ha.setEntity({ entity_id: HUM, device_id: "d1", name: "Humidity" });
        await until(() => {
          expect(w.link.entityName(HUM)).toBe("Humidity");
        });
        return w;
      }

      it("changed is sent", async () => {
        const w = await renamed();
        expect(w.kinds()).toContain("changed");
      });

      it("registries_changed is not sent", async () => {
        const w = await renamed();
        expect(w.kinds()).not.toContain("registries_changed");
      });
    });

    describe("When a registry reload fails", () => {
      it("snapshot keeps the previous value and no event is sent", async () => {
        const w = await world({ seed: place });
        const before = w.link.snapshot();
        w.ha.failNext("config/device_registry/list");
        w.ha.setDevice({
          id: "dv",
          identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
          area_id: "kitchen",
        });
        await until(() => {
          expect(w.warnings).toContain("a registry reload failed");
        });
        expect(w.link.snapshot()).toBe(before);
        expect(w.kinds()).toEqual(["link_up"]);
      });

      it("it is asked again after HA_RETRY_MS: snapshot shows the move and registries_changed is sent", async () => {
        const w = await world({ seed: place });
        w.ha.failNext("config/device_registry/list");
        w.ha.setDevice({
          id: "dv",
          identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
          area_id: "kitchen",
        });
        await until(() => {
          expect(w.warnings).toContain("a registry reload failed");
        });
        // An unrelated change of another registry does not bring it.
        w.ha.setArea({ area_id: "attic", name: "Attic" });
        await until(() => {
          expect(w.link.snapshot()?.areas.has("attic")).toBe(true);
        });
        expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("office");
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("kitchen");
        });
        expect(w.kinds().filter((kind) => kind === "registries_changed")).toHaveLength(2);
      });

      it("only one retry is asked for, however many reloads of it failed meanwhile", async () => {
        const w = await world({ seed: place, probe: true });
        const lists = (): number =>
          w.ha.commands().filter((type) => type === "config/device_registry/list").length;
        const before = lists();
        w.ha.failNext("config/device_registry/list");
        w.ha.setDevice({ id: "d2", identifiers: [["mqtt", "zigbee2mqtt_0x02"]] });
        await until(() => {
          expect(w.warnings.filter((m) => m === "a registry reload failed")).toHaveLength(1);
        });
        w.ha.failNext("config/device_registry/list");
        w.ha.setDevice({ id: "d3", identifiers: [["mqtt", "zigbee2mqtt_0x03"]] });
        await until(() => {
          expect(w.warnings.filter((m) => m === "a registry reload failed")).toHaveLength(2);
        });
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(lists()).toBe(before + 3);
        });
        await w.sync();
        expect(lists()).toBe(before + 3);
      });
    });

    describe("When a registry reload gets no answer within HA_LABEL_TIMEOUT_MS", () => {
      it("it is asked again HA_RETRY_MS later and the change arrives", async () => {
        const w = await world({ seed: place });
        w.ha.failNext("stall:config/device_registry/list");
        w.ha.setDevice({
          id: "dv",
          identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
          area_id: "kitchen",
        });
        await until(() => {
          expect(
            w.ha.commands().filter((type) => type === "config/device_registry/list"),
          ).toHaveLength(2);
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS);
        await until(() => {
          expect(w.warnings).toContain("a registry reload failed");
        });
        expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("office");
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("kitchen");
        });
      });
    });

    describe("When the link drops while a retry waits", () => {
      it("the retry is not sent; the next loading brings the change", async () => {
        const w = await world({ seed: place, probe: true });
        w.ha.failNext("config/device_registry/list");
        w.ha.setDevice({
          id: "dv",
          identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
          area_id: "kitchen",
        });
        await until(() => {
          expect(w.warnings).toContain("a registry reload failed");
        });
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds().filter((kind) => kind === "link_up")).toHaveLength(2);
        });
        expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("kitchen");
        const lists = w.ha.commands().filter((t) => t === "config/device_registry/list").length;
        w.clock.advance(HA_RETRY_MS);
        await w.sync();
        expect(w.ha.commands().filter((t) => t === "config/device_registry/list")).toHaveLength(
          lists,
        );
      });
    });
  });

  describe("writeLabels", () => {
    const DAY = "heatmaster_schedule_day";
    const NIGHT = "heatmaster_schedule_night";
    const EVE = "heatmaster_schedule_eve";
    const SENSOR_LABEL = "heatmaster_temp_sensor";
    const create = (name: string): LabelOp => ({ kind: "createLabel", name });
    const rename = (labelId: string, name: string): LabelOp => ({
      kind: "renameLabel",
      labelId,
      name,
    });
    const remove = (labelId: string): LabelOp => ({ kind: "deleteLabel", labelId });
    const labelArea = (areaId: string, add: string[], removed: string[] = []): LabelOp => ({
      kind: "labelArea",
      areaId,
      add,
      remove: removed,
    });
    const labelEntity = (entityId: string, add: string[], removed: string[] = []): LabelOp => ({
      kind: "labelEntity",
      entityId,
      add,
      remove: removed,
    });

    /** Areas office (day, kids) and kitchen, the labels day, night and kids, sensor.a (kids). */
    const labelled = (ha: FakeHa): void => {
      seed(ha);
      ha.setLabel({ label_id: DAY, name: "Heatmaster: Day" });
      ha.setLabel({ label_id: NIGHT, name: "Heatmaster: Night" });
      ha.setLabel({ label_id: "kids", name: "Kids" });
      ha.setArea({ area_id: "office", name: "Office", labels: [DAY, "kids"] });
      ha.setArea({ area_id: "kitchen", name: "Kitchen", labels: [] });
      ha.setEntity({ entity_id: "sensor.a", labels: ["kids"] });
    };

    /** The label writes Home Assistant received while `ops` were written, and the result. */
    async function written(
      w: World,
      ops: readonly LabelOp[],
    ): Promise<{ result: LabelWriteResult; writes: readonly Readonly<Record<string, unknown>>[] }> {
      const from = w.ha.writes().length;
      const result = await w.link.writeLabels(ops);
      return { result, writes: w.ha.writes().slice(from) };
    }

    describe('With createLabel "heatmaster_schedule_day"', () => {
      const bare = (ha: FakeHa): void => {
        seed(ha);
      };

      it("config/label_registry/create is sent with that name", async () => {
        const w = await world({ seed: bare });
        const { writes } = await written(w, [create(DAY)]);
        expect(writes).toEqual([{ type: "config/label_registry/create", name: DAY }]);
      });

      it("created maps the name to heatmaster_schedule_day", async () => {
        const w = await world({ seed: bare });
        const { result } = await written(w, [create(DAY)]);
        expect(result.created).toEqual(new Map([[DAY, DAY]]));
        expect(result.done).toEqual([create(DAY)]);
      });
    });

    describe("With a create whose id Home Assistant suffixes", () => {
      // The link's copy is stale: day already exists in Home Assistant, so the create gets day_2.
      const ops = [create(DAY), rename(DAY, "Heatmaster: Day"), labelArea("kitchen", [DAY])];

      it("created maps the name to heatmaster_schedule_day_2", async () => {
        const w = await world({ seed: labelled });
        const { result } = await written(w, ops);
        expect(result.created).toEqual(new Map([[DAY, `${DAY}_2`]]));
      });

      it("the create is in failed with label_clash", async () => {
        const w = await world({ seed: labelled });
        const { result } = await written(w, ops);
        expect(result.failed).toContainEqual({ op: create(DAY), error: "label_clash" });
        expect(result.done).not.toContainEqual(create(DAY));
      });

      it("the follow-up rename and area label are not sent and are in failed with label_clash", async () => {
        const w = await world({ seed: labelled });
        const { result, writes } = await written(w, ops);
        expect(writes).toEqual([{ type: "config/label_registry/create", name: DAY }]);
        expect(result.failed).toEqual(ops.map((op) => ({ op, error: "label_clash" })));
        expect(result.done).toEqual([]);
        expect(w.ha.writes().some((sent) => JSON.stringify(sent).includes(`${DAY}_2`))).toBe(false);
      });
    });

    describe("With renameLabel", () => {
      it("config/label_registry/update is sent with label_id and name", async () => {
        const w = await world({ seed: labelled });
        const { writes, result } = await written(w, [rename(DAY, "Heatmaster: Workday")]);
        expect(writes).toEqual([
          { type: "config/label_registry/update", label_id: DAY, name: "Heatmaster: Workday" },
        ]);
        expect(result.done).toHaveLength(1);
      });
    });

    describe("With deleteLabel", () => {
      it("config/label_registry/delete is sent with label_id", async () => {
        const w = await world({ seed: labelled });
        const { writes, result } = await written(w, [remove(NIGHT)]);
        expect(writes).toEqual([{ type: "config/label_registry/delete", label_id: NIGHT }]);
        expect(result.done).toHaveLength(1);
      });
    });

    describe("With labelArea adding night and removing day on an area that also wears kids", () => {
      it("config/area_registry/update is sent with labels [heatmaster_schedule_night, kids]", async () => {
        const w = await world({ seed: labelled });
        const { writes } = await written(w, [labelArea("office", [NIGHT], [DAY])]);
        expect(writes).toEqual([
          { type: "config/area_registry/update", area_id: "office", labels: [NIGHT, "kids"] },
        ]);
      });
    });

    describe("With labelEntity adding heatmaster_temp_sensor", () => {
      it("config/entity_registry/update is sent with the entity's labels plus heatmaster_temp_sensor", async () => {
        const w = await world({ seed: labelled });
        const { writes } = await written(w, [labelEntity("sensor.a", [SENSOR_LABEL])]);
        expect(writes).toEqual([
          {
            type: "config/entity_registry/update",
            entity_id: "sensor.a",
            labels: [SENSOR_LABEL, "kids"],
          },
        ]);
      });
    });

    describe('When the user added "guests" to the area after the op was planned', () => {
      it("the area's labels sent still hold guests", async () => {
        const w = await world({ seed: labelled });
        // The link has not heard of guests yet when the write is asked for.
        w.ha.setArea({ area_id: "office", name: "Office", labels: [DAY, "kids", "guests"] });
        const { writes } = await written(w, [labelArea("office", [NIGHT], [DAY])]);
        expect(writes).toEqual([
          {
            type: "config/area_registry/update",
            area_id: "office",
            labels: ["guests", NIGHT, "kids"],
          },
        ]);
      });
    });

    describe("With labelArea on an area Home Assistant does not have", () => {
      it("it is in failed with not_found and nothing is sent", async () => {
        const w = await world({ seed: labelled });
        const op = labelArea("attic", [NIGHT]);
        const { result, writes } = await written(w, [op]);
        expect(result.failed).toEqual([{ op, error: "not_found" }]);
        expect(writes).toEqual([]);
      });
    });

    describe("With a labelEntity op failing, among independent ops", () => {
      it("it is in failed with Home Assistant's code and the other ops are done", async () => {
        const w = await world({ seed: labelled });
        const failing = labelEntity("sensor.a", [SENSOR_LABEL]);
        const before = rename(DAY, "Heatmaster: Workday");
        const after = labelArea("kitchen", [DAY]);
        w.ha.failNext("config/entity_registry/update");
        const { result } = await written(w, [before, failing, after]);
        expect(result.failed).toEqual([{ op: failing, error: "unknown_error" }]);
        expect(result.done).toEqual([before, after]);
      });
    });

    describe("With a command that never answers", () => {
      it("after HA_LABEL_TIMEOUT_MS that op is in failed with timeout", async () => {
        const w = await world({ seed: labelled, probe: true });
        const stalled = rename(DAY, "Heatmaster: Workday");
        const next = labelArea("kitchen", [DAY]);
        w.ha.stallNext();
        let result: LabelWriteResult | undefined;
        void w.link.writeLabels([stalled, next]).then((value) => {
          result = value;
        });
        await until(() => {
          expect(w.ha.writes()).toHaveLength(1);
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS - 1);
        await w.sync();
        expect(result).toBeUndefined();
        w.clock.advance(1);
        await until(() => {
          expect(result).toBeDefined();
        });
        expect(result?.failed).toEqual([{ op: stalled, error: "timeout" }]);
        expect(result?.done).toEqual([next]);
      });

      it("unanswered lists it, and settled is true: the last reload answered after it", async () => {
        const w = await world({ seed: labelled, probe: true });
        const stalled = rename(DAY, "Heatmaster: Workday");
        w.ha.stallNext();
        let result: LabelWriteResult | undefined;
        void w.link.writeLabels([stalled, labelArea("kitchen", [DAY])]).then((value) => {
          result = value;
        });
        await until(() => {
          expect(w.ha.writes()).toHaveLength(1);
        });
        w.clock.advance(HA_LABEL_TIMEOUT_MS);
        await until(() => {
          expect(result).toBeDefined();
        });
        expect(result?.unanswered).toEqual([stalled]);
        expect(result?.settled).toBe(true);
      });
    });

    describe("With an unauthorized answer", () => {
      it("every op is in failed with unauthorized", async () => {
        const w = await world({ seed: labelled });
        const ops = [
          create(EVE),
          rename(DAY, "Heatmaster: Workday"),
          remove(NIGHT),
          labelArea("kitchen", [DAY]),
          labelEntity("sensor.a", [SENSOR_LABEL]),
        ];
        w.ha.answerUnauthorized(true);
        const { result, writes } = await written(w, ops);
        expect(result.failed).toEqual(ops.map((op) => ({ op, error: "unauthorized" })));
        expect(result.done).toEqual([]);
        expect(writes).toHaveLength(ops.length);
      });
    });

    describe("While the link is down", () => {
      it("every op fails with link_down and nothing is sent", async () => {
        const w = await world({ seed: labelled });
        w.ha.refuseConnections(true);
        w.ha.dropConnections();
        await until(() => {
          expect(w.link.state()).toBe("down");
        });
        const before = w.ha.commands().length;
        const ops = [rename(DAY, "Heatmaster: Workday"), labelArea("kitchen", [DAY])];
        const result = await w.link.writeLabels(ops);
        expect(result.failed).toEqual(ops.map((op) => ({ op, error: "link_down" })));
        expect(result.done).toEqual([]);
        expect(w.ha.commands()).toHaveLength(before);
      });
    });

    describe("When the reload before the ops fails", () => {
      it("every op fails with its code and nothing is sent", async () => {
        const w = await world({ seed: labelled });
        const ops = [rename(DAY, "Heatmaster: Workday"), labelArea("kitchen", [DAY])];
        w.ha.failNext("config/area_registry/list");
        const { result, writes } = await written(w, ops);
        expect(result.failed).toEqual(ops.map((op) => ({ op, error: "unknown_error" })));
        expect(writes).toEqual([]);
      });

      it("unanswered is empty: an op never sent is never in it", async () => {
        const w = await world({ seed: labelled });
        w.ha.failNext("config/area_registry/list");
        const { result } = await written(w, [rename(DAY, "Heatmaster: Workday")]);
        expect(result.unanswered).toEqual([]);
      });
    });

    describe("When the reload after the ops fails", () => {
      it("the registries are reloaded again and snapshot then shows the done op", async () => {
        const w = await world({ seed: labelled });
        w.ha.failNext("config/label_registry/list");
        const result = await w.link.writeLabels([rename(DAY, "Heatmaster: Workday")]);
        expect(result.done).toHaveLength(1);
        await until(() => {
          expect(w.link.snapshot()?.labels.get(DAY)).toBe("Heatmaster: Workday");
        });
      });

      it("settled is false, and loads rises once a later reload answered", async () => {
        const w = await world({ seed: labelled });
        w.ha.failNext("config/label_registry/list");
        const result = await w.link.writeLabels([rename(DAY, "Heatmaster: Workday")]);
        const atResult = w.link.loads();
        expect(result.settled).toBe(false);
        expect(w.link.snapshot()?.labels.get(DAY)).not.toBe("Heatmaster: Workday");
        await until(() => {
          expect(w.link.snapshot()?.labels.get(DAY)).toBe("Heatmaster: Workday");
        });
        expect(w.link.loads()).toBeGreaterThan(atResult);
      });
    });

    describe("When the reload after the ops fails twice", () => {
      it("the registries are asked again HA_RETRY_MS later and snapshot shows the done op", async () => {
        const w = await world({ seed: labelled });
        w.ha.failNext("config/label_registry/list");
        const result = await w.link.writeLabels([rename(DAY, "Heatmaster: Workday")]);
        expect(result.settled).toBe(false);
        // The batch's own re-reload of the labels fails too.
        w.ha.failNext("config/label_registry/list");
        await until(() => {
          expect(w.warnings.filter((m) => m === "a registry reload failed")).toHaveLength(2);
        });
        expect(w.link.snapshot()?.labels.get(DAY)).toBe("Heatmaster: Day");
        w.clock.advance(HA_RETRY_MS);
        await until(() => {
          expect(w.link.snapshot()?.labels.get(DAY)).toBe("Heatmaster: Workday");
        });
      });
    });

    describe("With a user's label change coalesced with the answer of the batch's last label reload", () => {
      it("the label registry is reloaded again and snapshot shows the user's change", async () => {
        const w = await world({ seed: labelled, probe: true });
        w.ha.coalesceNext("config/label_registry/list", () => {
          w.ha.setLabel({ label_id: "guests", name: "Guests" });
        });
        const result = await w.link.writeLabels([rename(DAY, "Heatmaster: Workday")]);
        expect(result.settled).toBe(true);
        await until(() => {
          expect(w.link.snapshot()?.labels.get("guests")).toBe("Guests");
        });
      });
    });

    describe("With a user's area change coalesced with the answer of the batch's last area reload", () => {
      it("the area registry is reloaded again and snapshot shows the user's change", async () => {
        const w = await world({ seed: labelled, probe: true });
        let areaLists = 0;
        const hook = (): void => {
          // The batch's first area list is its reload before the ops; the second is its last.
          areaLists += 1;
          if (areaLists === 1) {
            w.ha.coalesceNext("config/area_registry/list", hook);
            return;
          }
          w.ha.setArea({
            area_id: "office",
            name: "Office",
            labels: [DAY, "kids", "heatmaster_ignore"],
          });
        };
        w.ha.coalesceNext("config/area_registry/list", hook);
        await w.link.writeLabels([rename(DAY, "Heatmaster: Workday")]);
        await until(() => {
          expect(w.link.snapshot()?.areas.get("office")?.labels).toContain("heatmaster_ignore");
        });
      });
    });

    describe("With a deleteLabel before a labelArea for an area that wears the deleted label", () => {
      it("the area update does not send the deleted label back", async () => {
        const w = await world({ seed: labelled });
        const { result, writes } = await written(w, [remove(DAY), labelArea("office", [NIGHT])]);
        expect(result.failed).toEqual([]);
        expect(writes[1]).toEqual({
          type: "config/area_registry/update",
          area_id: "office",
          labels: [NIGHT, "kids"],
        });
      });
    });

    describe("With the link dropping while an op of the batch is in flight", () => {
      const ops = (): LabelOp[] => [
        rename(DAY, "Heatmaster: Workday"),
        labelArea("kitchen", [DAY]),
        labelEntity("sensor.a", [SENSOR_LABEL]),
      ];
      async function dropped(): Promise<{
        w: World;
        result: LabelWriteResult;
        writes: readonly Readonly<Record<string, unknown>>[];
      }> {
        const w = await world({ seed: labelled });
        w.ha.failNext("close:config/area_registry/update");
        const { result, writes } = await written(w, ops());
        return { w, result, writes };
      }

      it("the op in flight fails with link_down and is unanswered", async () => {
        const { result } = await dropped();
        const [, inFlight] = ops();
        expect(result.failed).toContainEqual({ op: inFlight, error: "link_down" });
        expect(result.unanswered).toEqual([inFlight]);
      });

      it("the ops after it fail with link_down unsent", async () => {
        const { result, writes } = await dropped();
        const [, , after] = ops();
        expect(result.failed).toContainEqual({ op: after, error: "link_down" });
        expect(writes.map((write) => write.type)).toEqual([
          "config/label_registry/update",
          "config/area_registry/update",
        ]);
      });

      it("no last reload is sent and settled is false", async () => {
        const { w, result } = await dropped();
        expect(result.settled).toBe(false);
        const sent = w.ha.commands();
        const last = sent.lastIndexOf("config/area_registry/update");
        expect(sent.slice(last + 1)).not.toContain("config/label_registry/list");
      });
    });

    describe("With a device registry event arriving during the batch", () => {
      it("its reload is not folded into the batch: it runs after it and snapshot shows the move", async () => {
        const w = await world({
          seed: (ha) => {
            labelled(ha);
            ha.setDevice({
              id: "dv",
              identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
              area_id: "office",
            });
          },
        });
        w.ha.coalesceNext("config/label_registry/update", () => {
          w.ha.setDevice({
            id: "dv",
            identifiers: [["mqtt", "zigbee2mqtt_0x00124b0000000001"]],
            area_id: "kitchen",
          });
        });
        const from = w.ha.commands().length;
        const result = await w.link.writeLabels([rename(DAY, "Heatmaster: Workday")]);
        expect(result.settled).toBe(true);
        await until(() => {
          expect(w.link.snapshot()?.valveAreas.get("z2m:0x00124b0000000001")).toBe("kitchen");
        });
        const sent = w.ha.commands().slice(from);
        expect(sent.indexOf("config/device_registry/list")).toBeGreaterThan(
          sent.lastIndexOf("config/label_registry/list"),
        );
      });
    });

    describe("After it resolves", () => {
      it("snapshot shows every done op", async () => {
        const w = await world({ seed: labelled });
        const result = await w.link.writeLabels([
          create(EVE),
          rename(EVE, "Heatmaster: Eve"),
          labelArea("kitchen", [EVE]),
          labelArea("office", [NIGHT], [DAY]),
          labelEntity("sensor.a", [SENSOR_LABEL]),
          remove(DAY),
        ]);
        expect(result.failed).toEqual([]);
        expect(result.settled).toBe(true);
        const snapshot = w.link.snapshot();
        expect(snapshot?.labels.get(EVE)).toBe("Heatmaster: Eve");
        expect(snapshot?.labels.has(DAY)).toBe(false);
        expect(snapshot?.areas.get("kitchen")?.labels).toEqual([EVE]);
        expect(snapshot?.areas.get("office")?.labels).toEqual([NIGHT, "kids"]);
        expect(snapshot?.entities.get("sensor.a")?.labels).toEqual([SENSOR_LABEL, "kids"]);
      });
    });

    describe("With a registry event arriving during the batch", () => {
      const LISTS = [
        "config/label_registry/list",
        "config/area_registry/list",
        "config/entity_registry/list",
        "config/device_registry/list",
      ];

      /** The registry lists sent before, between and after the batch's label writes. */
      async function phases(): Promise<Readonly<Record<"before" | "between" | "after", string[]>>> {
        const w = await world({ seed: labelled, probe: true });
        const from = w.ha.commands().length;
        // Every write's echo is a registry event that arrives while the batch runs.
        const result = await w.link.writeLabels([
          create(EVE),
          rename(EVE, "Heatmaster: Eve"),
          labelArea("kitchen", [EVE]),
          labelEntity("sensor.a", [SENSOR_LABEL]),
          remove(NIGHT),
        ]);
        expect(result.failed).toEqual([]);
        await w.sync();
        const sent = w.ha.commands().slice(from);
        const first = sent.findIndex((type) => LABEL_WRITES.includes(type));
        const last = sent.findLastIndex((type) => LABEL_WRITES.includes(type));
        const lists = (part: string[]): string[] =>
          part.filter((type) => LISTS.includes(type)).sort();
        return {
          before: lists(sent.slice(0, first)),
          between: lists(sent.slice(first, last + 1)),
          after: lists(sent.slice(last + 1)),
        };
      }

      it("the area and entity registries are reloaded once before the first op", async () => {
        expect((await phases()).before).toEqual([
          "config/area_registry/list",
          "config/entity_registry/list",
        ]);
      });

      it("no registry is reloaded between ops", async () => {
        expect((await phases()).between).toEqual([]);
      });

      it("each of the label, area and entity registries is reloaded once after the ops", async () => {
        expect((await phases()).after).toEqual([
          "config/area_registry/list",
          "config/entity_registry/list",
          "config/label_registry/list",
        ]);
      });
    });
  });

  describe("commands", () => {
    describe("After a start, a reconnect, a poll and a registry update", () => {
      async function busy(): Promise<World> {
        const w = await world();
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds()).toEqual(["link_up", "link_down", "link_up"]);
        });
        w.clock.advance(HA_POLL_MS);
        await until(() => {
          expect(w.ha.requests()).toHaveLength(3);
        });
        w.ha.setArea({ area_id: "a", name: "A" });
        await until(() => {
          expect(w.link.areaName("a")).toBe("A");
        });
        w.ha.setLabel({ label_id: "l", name: "L" });
        await until(() => {
          expect(w.link.snapshot()?.labels.get("l")).toBe("L");
        });
        return w;
      }

      it("Home Assistant received no command type outside the list above", async () => {
        const w = await busy();
        const allowed = new Set([
          "auth",
          "supported_features",
          "ping",
          "unsubscribe_events",
          "subscribe_events",
          "get_config",
          "get_states",
          "config/entity_registry/list",
          "config/device_registry/list",
          "config/area_registry/list",
          "config/label_registry/list",
          "get_services",
        ]);
        expect(w.ha.commands().filter((type) => !allowed.has(type))).toEqual([]);
      });

      it("call_service was never sent", async () => {
        const w = await busy();
        expect(w.ha.commands()).not.toContain("call_service");
      });

      it("every REST request was a GET of the state of an entity of a watched sensor's device", async () => {
        const w = await busy();
        expect(w.ha.requests().length).toBeGreaterThan(0);
        for (const request of w.ha.requests()) {
          expect(DEVICE_PATHS).toContain(request);
        }
      });
    });

    describe("After writes, a reconnect and registry updates", () => {
      const READS = new Set([
        "auth",
        "supported_features",
        "ping",
        "unsubscribe_events",
        "subscribe_events",
        "get_config",
        "get_states",
        "config/entity_registry/list",
        "config/device_registry/list",
        "config/area_registry/list",
        "config/label_registry/list",
        "get_services",
      ]);

      async function written(): Promise<World> {
        const w = await world({
          seed: (ha) => {
            seed(ha);
            ha.setArea({ area_id: "office", name: "Office", labels: [] });
            ha.setLabel({ label_id: "heatmaster_schedule_old", name: "Heatmaster: Old" });
          },
        });
        const result = await w.link.writeLabels([
          { kind: "createLabel", name: "heatmaster_schedule_day" },
          { kind: "renameLabel", labelId: "heatmaster_schedule_day", name: "Heatmaster: Day" },
          { kind: "labelArea", areaId: "office", add: ["heatmaster_schedule_day"], remove: [] },
          { kind: "labelEntity", entityId: TEMP, add: ["heatmaster_temp_sensor"], remove: [] },
          { kind: "deleteLabel", labelId: "heatmaster_schedule_old" },
        ]);
        expect(result.failed).toEqual([]);
        w.ha.dropConnections();
        await until(() => {
          expect(w.kinds().filter((kind) => kind === "link_up")).toHaveLength(2);
        });
        w.ha.setArea({ area_id: "a", name: "A" });
        w.ha.setLabel({ label_id: "l", name: "L" });
        await until(() => {
          expect(w.link.areaName("a")).toBe("A");
          expect(w.link.snapshot()?.labels.get("l")).toBe("L");
        });
        return w;
      }

      it("the only writes sent were the five label commands", async () => {
        const w = await written();
        const writes = w.ha.commands().filter((type) => !READS.has(type));
        expect([...new Set(writes)].sort()).toEqual([...LABEL_WRITES].sort());
      });

      it("call_service was never sent", async () => {
        const w = await written();
        expect(w.ha.commands()).not.toContain("call_service");
      });
    });
  });

  describe("stop", () => {
    describe("Always", () => {
      it("the socket is closed", async () => {
        const w = await world();
        expect(w.ha.openSockets()).toBe(1);
        await w.link.stop();
        await until(() => {
          expect(w.ha.openSockets()).toBe(0);
        });
      });

      it("no retry timer and no poll timer remains", async () => {
        const w = await world();
        expect(w.clock.dueIn()).toEqual([HA_PING_MS, HA_POLL_MS]);
        await w.link.stop();
        expect(w.clock.pending()).toBe(0);

        const retrying = await world({ start: false });
        retrying.ha.refuseConnections(true);
        startOn(retrying);
        await until(() => {
          expect(retrying.clock.dueIn()).toEqual([HA_RETRY_MS]);
        });
        await retrying.link.stop();
        expect(retrying.clock.pending()).toBe(0);
      });

      it("no event is sent afterwards", async () => {
        const w = await world();
        // A second link on the same server shows when the server has delivered the changes.
        const witness = createHaLink({ url: w.ha.url, token: "test-token" }, createManualClock(T), {
          warn: () => undefined,
        });
        cleanups.push(() => witness.stop());
        witness.watch(new Set([TEMP]));
        witness.start(() => undefined);
        await until(() => {
          expect(witness.up()).toBe(true);
        });
        await w.link.stop();
        const before = w.events.length;
        w.ha.setConfig({ time_zone: "Europe/Berlin", language: "en" });
        w.ha.setState(TEMP, "25", C, T + 1000);
        await until(() => {
          expect(witness.sensor(TEMP)?.celsius).toBe(25);
          expect(witness.house()?.timeZone).toBe("Europe/Berlin");
        });
        expect(w.events).toHaveLength(before);
      });

      it("no poll request is sent afterwards", async () => {
        const w = await world();
        await w.link.stop();
        w.clock.advance(HA_POLL_MS * 2);
        // A request of our own, after the polls would have started, shows what the server saw.
        await fetch(`${w.ha.url}/api/states/${TEMP}`, {
          headers: { Authorization: "Bearer test-token" },
        });
        expect(w.ha.requests()).toEqual([`GET /api/states/${TEMP}`]);
      });

      it("state is not up and up() is false", async () => {
        const w = await world();
        await w.link.stop();
        expect(w.link.state()).not.toBe("up");
        expect(w.link.up()).toBe(false);
      });
    });
  });
});

const DEVICE_PATHS = [TEMP, HUM, BAT].map((id) => `GET /api/states/${id}`);

import { describe, expect, it } from "vitest";
import {
  BUILDER_DAY,
  BUILDER_NOW,
  BUILDER_SCHEDULE,
  BUILDER_THERMOSTAT,
  liveHouse,
  makeConfig,
  makeOriginals,
  makeSpec,
  makeState,
  makeWorld,
  membershipOf,
} from "../test/builders.ts";
import {
  forgetValve,
  planChange,
  restoreValve,
  strandedValve,
  withHeatNetworkArmed,
  withHold,
} from "./change.ts";
import type { ChangeOptions, ChangePlan, ContactInfo, SensorInfo } from "./change.ts";
import type { DeviceView, Effect, World } from "./control/world.ts";
import { capture } from "./join.ts";
import { ChangeRefused } from "./refusal.ts";
import type { ChangeRefusedCode } from "./refusal.ts";
import { EMPTY_LEDGER, FRESH_STORED, withRecord } from "./ledger.ts";
import type { HaChangeItem, Ledger, StoredConfig, ValveRecord } from "./ledger.ts";
import { DEFAULT_SEASON_OFF, DEFAULT_WINDOW_SETTINGS, ConfigError } from "./model.ts";
import type { Room, SensorRef } from "./model.ts";
import type { DeviceState } from "./observation.ts";
import { DAY_KEYS } from "./settings.ts";
import type { SettingKey, SettingValues, ValveSpec } from "./settings.ts";
import type { SensorReading } from "./temperature.ts";
import { validateConfig } from "./config/config.ts";
import type { RawConfig } from "./config/config.ts";
import type { RawHeatNetwork } from "./config/heat.ts";
import type { RawRoomEntry, RawSensor } from "./config/rooms.ts";

const V1 = "z2m:0x00124b0000000001";
const V2 = "z2m:0x00124b0000000002";
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const NOW_MS = BUILDER_NOW.epochMilliseconds;
const DAY_KEY_LIST: readonly SettingKey[] = Object.values(DAY_KEYS);

const BEDROOM_REF = "ha:sensor.bedroom";
const BEDROOM_SENSOR: RawSensor = { ref: BEDROOM_REF };
const BEDROOM_SENSOR_ID = BEDROOM_REF;
const BEDROOM_MODEL: SensorRef = { ref: BEDROOM_REF, weight: 1 };
const HA_SENSOR: RawSensor = { ref: "ha:sensor.living" };
const HA_SENSOR_ID = "ha:sensor.living";
const HA_MODEL: SensorRef = { ref: "ha:sensor.living", weight: 1 };

const HA_CHANGE_ITEM: HaChangeItem = {
  kind: "schedule",
  areaId: "living",
  entityId: undefined,
  scheduleId: BUILDER_SCHEDULE,
  rule: undefined,
  setting: undefined,
  value: undefined,
};

type Model = "trvzb" | "trv_zbt";

/** Room limits as wide as any temperature may be: 4–35 °C. */
const WIDE_LIMITS = { min_c: 4, max_c: 35 } as const;

// Builders --------------------------------------------------------------------------------------

function sevenDays(): SettingValues {
  return Object.fromEntries(DAY_KEY_LIST.map((key) => [key, BUILDER_DAY]));
}

/**
 * Every captured key observed: source internal, active group 1 on TRV-ZBT, and
 * `BUILDER_THERMOSTAT`.
 */
function observedValues(model: Model): SettingValues {
  return model === "trvzb"
    ? { sensor_source: "internal", ...BUILDER_THERMOSTAT }
    : { active_group: 1, sensor_source: "internal", ...BUILDER_THERMOSTAT };
}

function viewWith(model: Model, state: DeviceState | undefined): DeviceView {
  return { name: `valve ${model}`, spec: makeSpec(model), usable: true, state };
}

/** A usable view whose valve has sent a message holding `values`. */
function observedView(model: Model = "trvzb", values = observedValues(model)): DeviceView {
  return viewWith(model, makeState({ values }));
}

function record(valveId: string, model: Model = "trvzb"): ValveRecord {
  return {
    valveId,
    profile: makeSpec(model).profile,
    adoptedAt: NOW_MS - 24 * HOUR_MS,
    originals: makeOriginals(model),
  };
}

/** The world with its live house listing `valveIds` in notInHa. */
function notInHa(world: World, valveIds: readonly string[]): World {
  if (world.house.kind !== "live") throw new Error("the house is not live");
  return { ...world, house: { ...world.house, notInHa: valveIds } };
}

function ledgerOf(...records: readonly ValveRecord[]): Ledger {
  return records.reduce(withRecord, EMPTY_LEDGER);
}

function room(id: string, valveIds: readonly string[], sensors: readonly SensorRef[] = []): Room {
  return {
    id,
    name: id,
    scheduleId: BUILDER_SCHEDULE,
    valves: valveIds.map((valveId) => ({ valveId })),
    sensors,
    presets: { comfort: undefined, eco: undefined, frost: undefined, boost: undefined },
    overrideEnd: "next_change",
    overrideDurationMs: 2 * 60 * 60 * 1000,
    contacts: [],
    window: DEFAULT_WINDOW_SETTINGS,
    seasonOff: DEFAULT_SEASON_OFF,
    houseModeChange: "resume_heating",
    childLock: "off",
    childLockSource: "house",
    heatNetwork: undefined,
    heatRequest: "count",
    limits: undefined,
    overrideMaxMs: undefined,
    houseModes: "follow",
  };
}

/** A world with a readable config (revision 1) whose entries and live house hold `rooms`. */
function current(options: {
  rooms: readonly Room[];
  ledger?: Ledger | undefined;
  releasing?: ReadonlyMap<string, number>;
  devices?: ReadonlyMap<string, DeviceView>;
  timezone?: string | undefined;
}): World {
  const world = makeWorld({
    rooms: options.rooms,
    ledger: "ledger" in options ? options.ledger : EMPTY_LEDGER,
    devices: options.devices ?? new Map(),
  });
  const stored = storedOf(world);
  const settings = { ...stored.config.settings, timezone: options.timezone };
  return {
    ...world,
    stored: {
      ...stored,
      config: "timezone" in options ? { ...stored.config, settings } : stored.config,
      releasing: options.releasing ?? new Map(),
    },
  };
}

/**
 * A world with no config yet (state "empty"), an empty ledger, and a live house whose rooms are
 * `rooms` (by default the room `living` holding V1).
 */
function first(
  devices: ReadonlyMap<string, DeviceView> = new Map(),
  rooms: readonly Room[] = [room("living", [V1])],
): World {
  return makeWorld({ configState: "empty", stored: undefined, devices, house: liveHouse(rooms) });
}

/** The builder schedule (eco, comfort at 06:30, eco at 22:00 every day) and the given entries. */
function doc(
  entries: Readonly<Record<string, RawRoomEntry>> = {},
  options: { timezone?: string | undefined; eco?: number } = {},
): RawConfig {
  const day = { "00:00": "eco", "06:30": "comfort", "22:00": "eco" } as const;
  const timezone = "timezone" in options ? options.timezone : BUILDER_NOW.timeZoneId;
  return {
    settings: {
      hold_writes: false,
      ...(timezone === undefined ? {} : { timezone }),
    },
    ...(options.eco === undefined ? {} : { presets: { eco: options.eco } }),
    schedules: [
      {
        id: BUILDER_SCHEDULE,
        name: "Default",
        week: [{ days: "all", temperature: day }],
      },
    ],
    default_schedule: BUILDER_SCHEDULE,
    rooms: { ...entries },
  };
}

/** The document with no schedule, no default schedule and no entry. */
function noSchedule(): RawConfig {
  return {
    settings: { hold_writes: false, timezone: BUILDER_NOW.timeZoneId },
    schedules: [],
  };
}

function options(overrides: Partial<ChangeOptions> = {}): ChangeOptions {
  return {
    expectedRevision: undefined,
    dryRun: false,
    overwriteUnreadable: false,
    haLinked: true,
    ...overrides,
  };
}

const GOOD: SensorInfo = { exists: true, isTemperature: true, onValve: false };

function sensorsOf(entries: Readonly<Record<string, SensorInfo>> = {}): Map<string, SensorInfo> {
  return new Map(Object.entries(entries));
}

function devicesOf(entries: Readonly<Record<string, DeviceView>>): Map<string, DeviceView> {
  return new Map(Object.entries(entries));
}

function plan(
  world: World,
  raw: unknown,
  overrides: Partial<ChangeOptions> = {},
  sensors: ReadonlyMap<string, SensorInfo> = sensorsOf(),
  contacts: ReadonlyMap<string, ContactInfo> = new Map(),
): ChangePlan {
  return planChange(world, raw, options(overrides), sensors, contacts);
}

function refusal(run: () => unknown): ChangeRefused {
  try {
    run();
  } catch (error) {
    if (error instanceof ChangeRefused) return error;
    throw error;
  }
  throw new Error("expected ChangeRefused, got a result");
}

function codeOf(run: () => unknown): ChangeRefusedCode {
  return refusal(run).code;
}

function kinds(effects: readonly Effect[]): readonly string[] {
  return effects.map((effect) => effect.kind);
}

function storedOf(world: World): StoredConfig {
  if (world.stored === undefined) throw new Error("no stored config");
  return world.stored;
}

function savedConfig(effects: readonly Effect[]): StoredConfig {
  const save = effects.find((effect) => effect.kind === "saveConfig");
  if (save?.kind !== "saveConfig") throw new Error("no saveConfig");
  return save.stored;
}

function savedLedger(effects: readonly Effect[]): Ledger {
  const save = effects.find((effect) => effect.kind === "saveLedger");
  if (save?.kind !== "saveLedger") throw new Error("no saveLedger");
  return save.ledger;
}

/** Network `a`: two outputs, armed unless told. */
function networkA(over: Partial<RawHeatNetwork> = {}): RawHeatNetwork {
  return {
    id: "a",
    name: "Boiler A",
    outputs: [{ entity: "ha:switch.boiler_a" }, { entity: "ha:input_boolean.pump_a" }],
    armed: true,
    ...over,
  };
}

/** Network `b`: one output, not armed unless told. */
function networkB(over: Partial<RawHeatNetwork> = {}): RawHeatNetwork {
  return { id: "b", name: "Boiler B", outputs: [{ entity: "ha:switch.boiler_b" }], ...over };
}

/** The builder document with the given heat networks. */
function networksDoc(networks: readonly RawHeatNetwork[]): RawConfig {
  return networks.length === 0 ? doc() : { ...doc(), heat_networks: networks };
}

/** A world whose stored config (revision 1) holds the given heat networks, armed as given. */
function networksWorld(networks: readonly RawHeatNetwork[]): World {
  const world = current({ rooms: [room("living", [V1])] });
  const stored = storedOf(world);
  const heatNetworks = validateConfig(networksDoc(networks)).heatNetworks;
  return { ...world, stored: { ...stored, config: { ...stored.config, heatNetworks } } };
}

/** Whether network `id` is stored armed after the change. */
function storedArmed(result: ChangePlan, id: string): boolean | undefined {
  return result.stored.config.heatNetworks.find((network) => network.id === id)?.armed;
}

// Tests -----------------------------------------------------------------------------------------

describe("change", () => {
  describe("capture", () => {
    describe("With a TRVZB whose days and source are observed", () => {
      const result = capture(
        V1,
        makeSpec("trvzb"),
        makeState({
          values: { ...sevenDays(), sensor_source: "external", ...BUILDER_THERMOSTAT },
        }),
      );

      it("originals hold the sensor source, frost protection, mode and setpoint only", () => {
        expect(result.originals).toEqual({ sensor_source: "external", ...BUILDER_THERMOSTAT });
      });

      it("unreadable is empty", () => {
        expect(result.unreadable).toEqual([]);
      });
    });

    describe("With a TRVZB whose source is not observed", () => {
      it("the source is null and listed in unreadable", () => {
        const values = { ...sevenDays(), ...BUILDER_THERMOSTAT };
        const result = capture(V1, makeSpec("trvzb"), makeState({ values }));
        expect(result.originals).toEqual({ sensor_source: null, ...BUILDER_THERMOSTAT });
        expect(result.unreadable).toEqual(["sensor_source"]);
      });
    });

    describe("With a TRVZB whose Tuesday is not observed and whose source is", () => {
      it("unreadable is empty", () => {
        const days = Object.entries(sevenDays()).filter(([key]) => key !== "day_tue");
        const values = {
          ...Object.fromEntries(days),
          sensor_source: "internal",
          ...BUILDER_THERMOSTAT,
        } as SettingValues;
        const state = makeState({ values });
        expect(capture(V1, makeSpec("trvzb"), state).unreadable).toEqual([]);
      });
    });

    describe("With a TRV-ZBT", () => {
      const state = makeState({
        values: {
          ...sevenDays(),
          active_group: 1,
          sensor_source: "internal",
          ...BUILDER_THERMOSTAT,
        },
      });
      const result = capture(V1, makeSpec("trv_zbt"), state);

      it("active_group, sensor_source, frost_protection, system_mode and setpoint are captured", () => {
        expect(result.originals).toEqual({
          active_group: 1,
          sensor_source: "internal",
          ...BUILDER_THERMOSTAT,
        });
      });

      it("originals hold no day key", () => {
        expect(Object.keys(result.originals).filter((key) => key.startsWith("day_"))).toEqual([]);
      });
    });

    describe("With state undefined", () => {
      it("every captured key is null and listed in unreadable", () => {
        const result = capture(V1, makeSpec("trv_zbt"), undefined);
        expect(result.originals).toEqual({
          active_group: null,
          sensor_source: null,
          frost_protection: null,
          system_mode: null,
          setpoint: null,
          open_window: null,
        });
        expect(result.unreadable).toEqual([
          "active_group",
          "sensor_source",
          "frost_protection",
          "system_mode",
          "setpoint",
          "open_window",
        ]);
      });
    });

    describe("With a valve showing open_window ON", () => {
      it("records open_window on among the originals", () => {
        const result = capture(
          V1,
          makeSpec("trvzb"),
          makeState({ values: { ...sevenDays(), ...BUILDER_THERMOSTAT, open_window: "on" } }),
        );
        expect(result.originals.open_window).toBe("on");
      });
    });

    describe("For a TRVZB that reported all keys", () => {
      it("capture includes system_mode, setpoint and frost_protection", () => {
        const values: SettingValues = {
          ...sevenDays(),
          sensor_source: "internal",
          system_mode: "heat",
          setpoint: 21.5,
          frost_protection: 7,
          open_window: "off",
        };
        const result = capture(V1, makeSpec("trvzb"), makeState({ values }));
        expect(result.originals).toEqual({
          sensor_source: "internal",
          frost_protection: 7,
          system_mode: "heat",
          setpoint: 21.5,
          open_window: "off",
        });
      });
    });

    describe("For a valve that never reported frost_protection_temperature", () => {
      it("frost_protection is null and listed in unreadable", () => {
        const values: SettingValues = {
          sensor_source: "internal",
          system_mode: "auto",
          setpoint: 17,
          open_window: "off",
        };
        const result = capture(V1, makeSpec("trvzb"), makeState({ values }));
        expect(result.originals.frost_protection).toBeNull();
        expect(result.unreadable).toEqual(["frost_protection"]);
      });
    });

    describe("With a spec that has no captured group", () => {
      it("originals and unreadable are empty", () => {
        const base = makeSpec("trv_zbt");
        const spec: ValveSpec = {
          ...base,
          groups: base.groups.map((group) => ({ ...group, capture: false })),
        };
        const result = capture(V1, spec, makeState({ values: observedValues("trv_zbt") }));
        expect(result.originals).toEqual({});
        expect(result.unreadable).toEqual([]);
      });
    });
  });

  describe("planChange", () => {
    describe("With the first document with a schedule, over a live house with two rooms of observable valves", () => {
      const world = first(devicesOf({ [V1]: observedView(), [V2]: observedView() }), [
        room("living", [V1]),
        room("bedroom", [V2]),
      ]);
      const result = plan(world, doc());

      it("joining holds both captures", () => {
        expect(result.joining).toEqual([
          { valveId: V1, originals: observedValues("trvzb"), unreadable: [] },
          { valveId: V2, originals: observedValues("trvzb"), unreadable: [] },
        ]);
      });

      it("effects hold saveConfig only and the revision is 1", () => {
        expect(result.effects).toEqual([{ kind: "saveConfig", stored: result.stored }]);
        expect(result.stored.revision).toBe(1);
      });

      it("writes lists both valves' days", () => {
        expect(result.writes).toEqual([
          { valveId: V1, values: sevenDays(), current: {} },
          { valveId: V2, values: sevenDays(), current: {} },
        ]);
      });
    });

    describe("With dryRun true", () => {
      it("effects is empty and joining, pending and writes are filled", () => {
        const world = first(
          devicesOf({ [V1]: observedView(), [V2]: viewWith("trvzb", undefined) }),
          [room("living", [V1, V2])],
        );
        const result = plan(world, doc(), { dryRun: true });
        expect(result.effects).toEqual([]);
        expect(result.joining.map((c) => c.valveId)).toEqual([V1]);
        expect(result.pending.map((p) => p.valveId)).toEqual([V2]);
        expect(result.writes.map((w) => w.valveId)).toEqual([V1]);
      });
    });

    describe("With a room whose valve has not reported", () => {
      it("pending lists it with valve_not_observed and a plan is returned", () => {
        const world = first(devicesOf({ [V1]: viewWith("trvzb", undefined) }));
        const result = plan(world, doc());
        expect(result.pending).toEqual([
          { valveId: V1, roomId: "living", reason: "valve_not_observed", unreadable: [] },
        ]);
        expect(result.joining).toEqual([]);
        expect(result.stored.revision).toBe(1);
      });
    });

    describe("With a document with no schedule while the house has a room", () => {
      it("throws ChangeRefused schedule_in_use with that room's id", () => {
        const world = current({
          rooms: [room("office", [V2]), room("bedroom", [V1])],
          ledger: ledgerOf(record(V1), record(V2)),
        });
        const refused = refusal(() => plan(world, noSchedule()));
        expect(refused.code).toBe("schedule_in_use");
        expect(refused.data).toEqual({ roomId: "bedroom" });
      });
    });

    describe("With a document with no schedule and no room", () => {
      it("returns a plan", () => {
        const result = plan(current({ rooms: [] }), noSchedule());
        expect(result.stored.config.schedules).toEqual([]);
        expect(result.stored.revision).toBe(2);
      });
    });

    describe("With a current stored config holding a membership, HA changes and a releasing valve", () => {
      it("stored keeps all three", () => {
        const base = current({
          rooms: [room("living", [V1])],
          ledger: ledgerOf(record(V1), record(V2)),
          releasing: new Map([[V2, NOW_MS - HOUR_MS]]),
        });
        const kept = {
          membership: storedOf(base).membership,
          haChanges: [{ revision: 1, at: NOW_MS - HOUR_MS, items: [HA_CHANGE_ITEM] }],
          releasing: new Map([[V2, NOW_MS - HOUR_MS]]),
        };
        const world: World = { ...base, stored: { ...storedOf(base), ...kept } };
        const result = plan(world, doc({}, { eco: 16 }));
        expect(kept.membership?.rooms.has("living")).toBe(true);
        expect(result.stored).toMatchObject(kept);
      });
    });

    describe("With a schedule edit only", () => {
      const days = { ...sevenDays(), sensor_source: "internal" as const, ...BUILDER_THERMOSTAT };
      const world = current({
        rooms: [room("living", [V1])],
        ledger: ledgerOf(record(V1)),
        devices: devicesOf({ [V1]: observedView("trvzb", days) }),
      });
      const result = plan(world, doc({}, { eco: 16 }));

      it("joining and pending are empty and writes lists the changed days", () => {
        expect(result.joining).toEqual([]);
        expect(result.pending).toEqual([]);
        expect(result.writes.map((w) => w.valveId)).toEqual([V1]);
        expect(Object.keys(result.writes[0]?.values ?? {}).sort()).toEqual(
          [...DAY_KEY_LIST].sort(),
        );
        expect(result.writes[0]?.values).not.toEqual(sevenDays());
      });
    });

    describe("With a sensor that only an unused entry names, unknown to Home Assistant", () => {
      it("throws ChangeRefused sensor_unknown", () => {
        const world = current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) });
        const refused = refusal(() => plan(world, doc({ attic: { sensors: [BEDROOM_SENSOR] } })));
        expect(refused.code).toBe("sensor_unknown");
        expect(refused.data).toEqual({ sensor: BEDROOM_SENSOR_ID });
      });
    });

    describe("With a config listing a contact Home Assistant does not have", () => {
      it("refuses with contact_unknown", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = doc({
          living: { contacts: [{ ref: "ha:binary_sensor.window", role: "window" }] },
        });
        const refused = refusal(() => plan(world, raw));
        expect(refused.code).toBe("contact_unknown");
        expect(refused.data).toEqual({ contact: "ha:binary_sensor.window" });
      });
    });

    describe("With a config listing a new contact and haLinked false", () => {
      it("refuses with ha_link_missing, naming the contact", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = doc({
          living: { contacts: [{ ref: "ha:binary_sensor.window", role: "window" }] },
        });
        const refused = refusal(() => plan(world, raw, { haLinked: false }));
        expect(refused.code).toBe("ha_link_missing");
        expect(refused.data).toEqual({ contact: "ha:binary_sensor.window" });
      });
    });

    describe("With a config listing a contact that is not a binary_sensor", () => {
      it("refuses with contact_not_binary", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = doc({
          living: { contacts: [{ ref: "ha:binary_sensor.window", role: "window" }] },
        });
        const infos = new Map([["binary_sensor.window", { exists: true, isBinary: false }]]);
        const refused = refusal(() => plan(world, raw, {}, sensorsOf(), infos));
        expect(refused.code).toBe("contact_not_binary");
        expect(refused.data).toEqual({ contact: "ha:binary_sensor.window" });
      });
    });

    describe("With limits 4–35 for a room whose valve is a TRV-ZBT (5–30)", () => {
      it("refuses limits_outside_valves with the room id", () => {
        const world = current({
          rooms: [room("living", [V1])],
          ledger: ledgerOf(record(V1, "trv_zbt")),
          devices: devicesOf({ [V1]: observedView("trv_zbt") }),
        });
        const refused = refusal(() => plan(world, doc({ living: { limits: WIDE_LIMITS } })));
        expect(refused.code).toBe("limits_outside_valves");
        expect(refused.data).toEqual({ roomId: "living", min: "5", max: "30" });
      });
    });

    describe("With limits 17–24 for that room", () => {
      it("accepts the change", () => {
        const world = current({
          rooms: [room("living", [V1])],
          ledger: ledgerOf(record(V1, "trv_zbt")),
          devices: devicesOf({ [V1]: observedView("trv_zbt") }),
        });
        const result = plan(world, doc({ living: { limits: { min_c: 17, max_c: 24 } } }));
        expect(result.stored.config.rooms.get("living")?.limits).toEqual({ minC: 17, maxC: 24 });
      });
    });

    describe("With limits 4–35 already stored for that room and only a schedule edit", () => {
      it("accepts the change", () => {
        const base = current({
          rooms: [room("living", [V1])],
          ledger: ledgerOf(record(V1, "trv_zbt")),
          devices: devicesOf({ [V1]: observedView("trv_zbt") }),
        });
        const stored = storedOf(base);
        const rooms = new Map(stored.config.rooms);
        const entry = rooms.get("living");
        if (entry === undefined) throw new Error("no living entry");
        rooms.set("living", { ...entry, limits: { minC: 4, maxC: 35 } });
        const world: World = {
          ...base,
          stored: { ...stored, config: { ...stored.config, rooms } },
        };
        const result = plan(world, doc({ living: { limits: WIDE_LIMITS } }, { eco: 16 }));
        expect(result.stored.revision).toBe(2);
      });
    });

    describe("With config state unreadable and overwriteUnreadable", () => {
      it("stored is FRESH_STORED with the new config and revision 1", () => {
        const world = makeWorld({
          configState: "unreadable",
          stored: { ...FRESH_STORED, config: makeConfig(), revision: 4 },
          ledger: ledgerOf(record(V2)),
          devices: devicesOf({ [V1]: observedView() }),
          house: liveHouse([room("living", [V1])]),
        });
        const raw = doc();
        const result = plan(world, raw, { overwriteUnreadable: true });
        expect(result.stored).toEqual({
          ...FRESH_STORED,
          config: validateConfig(raw),
          revision: 1,
          importedAreas: ["living"],
        });
      });

      it("every room of the house and every entry of the document count as imported: the import does not run again", () => {
        const world = makeWorld({
          configState: "unreadable",
          stored: undefined,
          house: {
            kind: "frozen",
            membership: membershipOf([room("living", [V1])]),
            reason: "link_down",
          },
        });
        const result = plan(world, doc({ bedroom: {} }), { overwriteUnreadable: true });
        expect(result.stored.importedAreas).toEqual(["bedroom", "living"]);
      });
    });

    describe("With config state empty (a fresh install's first apply)", () => {
      it("no area counts as imported", () => {
        expect(plan(first(), doc({ living: {} })).stored.importedAreas).toEqual([]);
      });
    });

    describe("With a document holding hold_writes false", () => {
      it("stored has writes released", () => {
        const base = current({ rooms: [] });
        const stored = storedOf(base);
        const held = {
          ...stored.config,
          settings: { ...stored.config.settings, holdWrites: true },
        };
        const world: World = { ...base, stored: { ...stored, config: held } };
        expect(plan(world, doc()).stored.config.settings.holdWrites).toBe(false);
      });
    });

    describe("With two new valves held by the house in descending id order", () => {
      it("joining lists them in ascending id order", () => {
        const world = first(devicesOf({ [V1]: observedView(), [V2]: observedView() }), [
          room("living", [V2, V1]),
        ]);
        const result = plan(world, doc({ living: {} }));
        expect(result.joining.map((c) => c.valveId)).toEqual([V1, V2]);
      });
    });

    describe("With an invalid document", () => {
      it("throws ConfigError and returns nothing", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = { presets: { eco: "warm" }, rooms: "none" };
        let caught: unknown;
        let result: ChangePlan | undefined;
        try {
          result = plan(world, raw);
        } catch (error) {
          caught = error;
        }
        expect(result).toBeUndefined();
        expect(caught).toBeInstanceOf(ConfigError);
        const paths = (caught as ConfigError).issues.map((issue) => issue.path);
        expect(paths).toEqual(expect.arrayContaining(["presets.eco", "rooms"]));
      });
    });

    describe("With an out-of-date expectedRevision", () => {
      it("throws ChangeRefused revision_conflict with both revisions in data", () => {
        const world = current({ rooms: [] });
        const refused = refusal(() => plan(world, doc(), { expectedRevision: 0 }));
        expect(refused.code).toBe("revision_conflict");
        expect(refused.data).toEqual({ expected: "0", current: "1" });
      });
    });

    describe('With config state "unreadable"', () => {
      it("throws ChangeRefused config_unreadable", () => {
        const world = makeWorld({
          configState: "unreadable",
          stored: undefined,
          ledger: ledgerOf(record(V2)),
          devices: devicesOf({ [V1]: observedView() }),
          house: liveHouse([room("living", [V1])]),
        });
        expect(codeOf(() => plan(world, doc({ living: {} })))).toBe("config_unreadable");
      });
    });

    describe('With config state "ok" and no stored config', () => {
      it("throws ChangeRefused config_unreadable", () => {
        const world = makeWorld({
          stored: undefined,
          devices: devicesOf({ [V1]: observedView() }),
        });
        expect(codeOf(() => plan(world, doc({ living: {} })))).toBe("config_unreadable");
      });
    });

    describe("With the ledger unreadable and a new valve", () => {
      it("pending lists it with ledger_unreadable and a plan is returned", () => {
        const world: World = { ...first(devicesOf({ [V1]: observedView() })), ledger: undefined };
        const result = plan(world, doc({ living: {} }));
        expect(result.pending).toEqual([
          { valveId: V1, roomId: "living", reason: "ledger_unreadable", unreadable: [] },
        ]);
        expect(result.joining).toEqual([]);
      });
    });

    describe("With the ledger unreadable and only a schedule edit", () => {
      it("returns a plan with saveConfig only", () => {
        const world = current({ rooms: [room("living", [V2])], ledger: undefined });
        const result = plan(world, doc({ living: {} }, { eco: 16 }));
        expect(kinds(result.effects)).toEqual(["saveConfig"]);
      });
    });

    describe("With a new TRVZB whose days are not observed and whose source is", () => {
      it("returns a plan", () => {
        const world = first(devicesOf({ [V1]: observedView("trvzb", observedValues("trvzb")) }));
        expect(plan(world, doc({ living: {} })).joining).toHaveLength(1);
      });
    });

    describe("With a new TRV-ZBT whose active group is 3", () => {
      it("returns a plan and the captured original active group is 3", () => {
        const view = observedView("trv_zbt", { ...observedValues("trv_zbt"), active_group: 3 });
        const result = plan(first(devicesOf({ [V1]: view })), doc({ living: {} }));
        expect(result.joining[0]?.originals.active_group).toBe(3);
      });
    });

    describe('With a first config while configState is "empty"', () => {
      it("writes lists the valve's writes (the preview does not see it as frozen)", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const result = plan(world, doc({ living: {} }));
        expect(result.writes.map((w) => w.valveId)).toEqual([V1]);
      });
    });

    describe("With a first config whose entry has a sensor with a value", () => {
      it('the previewed sensor source is "external"', () => {
        const reading: SensorReading = {
          sensorId: BEDROOM_SENSOR_ID,
          value: 20,
          seenAt: NOW_MS,
          pending: false,
        };
        const world: World = {
          ...first(devicesOf({ [V1]: observedView() })),
          sensors: new Map([[BEDROOM_SENSOR_ID, reading]]),
        };
        const result = plan(
          world,
          doc({ living: { sensors: [BEDROOM_SENSOR] } }),
          {},
          sensorsOf({ [BEDROOM_SENSOR_ID]: GOOD }),
        );
        const source = result.writes.find((w) => "sensor_source" in w.values);
        expect(source?.values.sensor_source).toBe("external");
      });
    });

    describe("With a new valve whose days already equal the room's schedule", () => {
      it("writes still lists the seven days", () => {
        const values = { ...sevenDays(), ...observedValues("trvzb") };
        const world = first(devicesOf({ [V1]: observedView("trvzb", values) }));
        const result = plan(world, doc({ living: {} }));
        expect(result.writes.map((w) => w.values)).toContainEqual(sevenDays());
      });
    });

    describe("With a managed valve that has no DeviceView and only a schedule edit", () => {
      it("returns a plan", () => {
        const world = current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) });
        const result = plan(world, doc({ living: {} }, { eco: 16 }));
        expect(result.stored.revision).toBe(2);
      });
    });

    describe("With no timezone in the document, no current config and haLinked false", () => {
      it("throws ChangeRefused timezone_missing", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = doc({ living: {} }, { timezone: undefined });
        expect(codeOf(() => plan(world, raw, { haLinked: false }))).toBe("timezone_missing");
      });
    });

    describe("With no timezone in the document, a fresh install's stored config and haLinked false", () => {
      it("throws ChangeRefused timezone_missing (the fresh install's empty config does not run)", () => {
        const world: World = {
          ...first(devicesOf({ [V1]: observedView() })),
          configState: "ok",
          stored: FRESH_STORED,
        };
        const raw = doc({ living: {} }, { timezone: undefined });
        expect(codeOf(() => plan(world, raw, { haLinked: false }))).toBe("timezone_missing");
      });
    });

    describe("With no timezone in the document, haLinked false, and a fresh install raised to revision 1 without a schedule", () => {
      const raised = (stored: StoredConfig): World => ({
        ...first(devicesOf({ [V1]: observedView() })),
        configState: "ok",
        stored,
      });
      const raw = doc({ living: {} }, { timezone: undefined });

      it("throws ChangeRefused timezone_missing after the hold was released", () => {
        const world = raised(withHold(FRESH_STORED, false));
        expect(world.stored?.revision).toBe(1);
        expect(codeOf(() => plan(world, raw, { haLinked: false }))).toBe("timezone_missing");
      });

      it("throws ChangeRefused timezone_missing after the sensor import raised it", () => {
        const world = raised({ ...FRESH_STORED, revision: 1, importedAreas: ["living"] });
        expect(codeOf(() => plan(world, raw, { haLinked: false }))).toBe("timezone_missing");
      });
    });

    describe("With no timezone in the document and haLinked true", () => {
      it("returns a plan", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = doc({ living: {} }, { timezone: undefined });
        expect(plan(world, raw, { haLinked: true }).stored.config.settings.timezone).toBe(
          undefined,
        );
      });
    });

    describe("With no timezone in the document or in the current config, haLinked false and only a schedule edit", () => {
      it("returns a plan", () => {
        const world = current({
          rooms: [room("living", [V1])],
          ledger: ledgerOf(record(V1)),
          timezone: undefined,
        });
        const raw = doc({ living: {} }, { timezone: undefined, eco: 16 });
        expect(plan(world, raw, { haLinked: false }).stored.revision).toBe(2);
      });
    });

    describe("With no timezone in the document, no current config, haLinked false and an out-of-date expectedRevision", () => {
      it("throws ChangeRefused revision_conflict (it comes first)", () => {
        const raw = doc({}, { timezone: undefined });
        const refused = refusal(() => plan(first(), raw, { haLinked: false, expectedRevision: 3 }));
        expect(refused.code).toBe("revision_conflict");
        expect(refused.data).toEqual({ expected: "3", current: "0" });
      });
    });

    describe("With a new sensor that has no entry in sensors / is not a temperature sensor / is on a valve", () => {
      const world = first(devicesOf({ [V1]: observedView() }));
      const raw = doc({ living: { sensors: [BEDROOM_SENSOR] } });

      it("throws ChangeRefused sensor_unknown, with the sensor id in data", () => {
        const missing = refusal(() => plan(world, raw));
        expect(missing.code).toBe("sensor_unknown");
        expect(missing.data).toEqual({ sensor: BEDROOM_SENSOR_ID });
        const gone = refusal(() =>
          plan(world, raw, {}, sensorsOf({ [BEDROOM_SENSOR_ID]: { ...GOOD, exists: false } })),
        );
        expect(gone.code).toBe("sensor_unknown");
      });

      it("throws ChangeRefused sensor_not_temperature, with the sensor id in data", () => {
        const refused = refusal(() =>
          plan(
            world,
            raw,
            {},
            sensorsOf({ [BEDROOM_SENSOR_ID]: { ...GOOD, isTemperature: false } }),
          ),
        );
        expect(refused.code).toBe("sensor_not_temperature");
        expect(refused.data).toEqual({ sensor: BEDROOM_SENSOR_ID });
      });

      it("throws ChangeRefused sensor_on_valve, with the sensor id in data", () => {
        const refused = refusal(() =>
          plan(world, raw, {}, sensorsOf({ [BEDROOM_SENSOR_ID]: { ...GOOD, onValve: true } })),
        );
        expect(refused.code).toBe("sensor_on_valve");
        expect(refused.data).toEqual({ sensor: BEDROOM_SENSOR_ID });
      });
    });

    describe('With a new "ha:" sensor and haLinked false', () => {
      it("throws ChangeRefused ha_link_missing, also when sensors has no entry for it", () => {
        const world = first(devicesOf({ [V1]: observedView() }));
        const raw = doc({ living: { sensors: [HA_SENSOR] } });
        const known = refusal(() =>
          plan(world, raw, { haLinked: false }, sensorsOf({ [HA_SENSOR_ID]: GOOD })),
        );
        expect(known.code).toBe("ha_link_missing");
        expect(known.data).toEqual({ sensor: HA_SENSOR_ID });
        expect(codeOf(() => plan(world, raw, { haLinked: false }))).toBe("ha_link_missing");
      });
    });

    describe('With an "ha:" sensor that an entry of the current config already lists, haLinked false, and only a schedule edit', () => {
      it("returns a plan", () => {
        const world = current({
          rooms: [room("living", [V1], [HA_MODEL])],
          ledger: ledgerOf(record(V1)),
        });
        const raw = doc({ living: { sensors: [HA_SENSOR] } }, { eco: 16 });
        expect(plan(world, raw, { haLinked: false }).stored.revision).toBe(2);
      });
    });

    describe("With a sensor of the current config that has no entry in sensors, and only a schedule edit", () => {
      it("returns a plan", () => {
        const world = current({
          rooms: [room("living", [V1], [BEDROOM_MODEL])],
          ledger: ledgerOf(record(V1)),
        });
        const raw = doc({ living: { sensors: [BEDROOM_SENSOR] } }, { eco: 16 });
        expect(plan(world, raw).stored.revision).toBe(2);
      });
    });

    describe("With a sensor of the current config whose isTemperature is now false, moved to another entry", () => {
      it("returns a plan", () => {
        const world = current({
          rooms: [room("living", [V1], [BEDROOM_MODEL]), room("bedroom", [V2])],
          ledger: ledgerOf(record(V1), record(V2)),
        });
        const raw = doc({ living: {}, bedroom: { sensors: [BEDROOM_SENSOR] } });
        const sensors = sensorsOf({ [BEDROOM_SENSOR_ID]: { ...GOOD, isTemperature: false } });
        expect(plan(world, raw, {}, sensors).stored.revision).toBe(2);
      });
    });

    describe('With config state "unreadable", overwriteUnreadable, an "ha:" sensor and haLinked false', () => {
      it("throws ChangeRefused ha_link_missing (with no readable config every sensor is new)", () => {
        const world = makeWorld({
          configState: "unreadable",
          stored: {
            ...FRESH_STORED,
            config: makeConfig({ rooms: [room("living", [V1], [HA_MODEL])] }),
            revision: 4,
          },
          ledger: ledgerOf(record(V1)),
          devices: devicesOf({ [V1]: observedView() }),
        });
        const raw = doc({ living: { sensors: [HA_SENSOR] } });
        const run = (): ChangePlan =>
          plan(world, raw, { overwriteUnreadable: true, haLinked: false });
        expect(codeOf(run)).toBe("ha_link_missing");
      });
    });

    describe("Always", () => {
      it('a caller cannot set releasing: a "releasing" key in the document is a ConfigError key_unknown', () => {
        const raw = { ...doc(), releasing: { [V1]: "2026-11-16T11:00:00.000Z" } };
        let caught: unknown;
        try {
          plan(first(), raw);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ConfigError);
        expect((caught as ConfigError).issues).toContainEqual(
          expect.objectContaining({ path: "releasing", code: "key_unknown" }),
        );
      });
    });
  });

  describe("planChange — heat networks", () => {
    const armedA = networksWorld([networkA(), networkB()]);

    describe("With a armed and a document adding, removing or re-pointing an output of a", () => {
      it("throws ChangeRefused heat_network_armed with networkId a", () => {
        const outputs = networkA().outputs ?? [];
        const documents = [
          [...outputs, { entity: "ha:switch.extra" }],
          outputs.slice(1),
          [{ entity: "ha:switch.other_boiler" }, ...outputs.slice(1)],
        ].map((changed) => networksDoc([networkA({ outputs: changed }), networkB()]));
        for (const raw of documents) {
          const refused = refusal(() => plan(armedA, raw));
          expect(refused.code).toBe("heat_network_armed");
          expect(refused.data).toEqual({ networkId: "a" });
        }
      });
    });

    describe("With a armed and a document flipping one output's invert", () => {
      it("throws ChangeRefused heat_network_armed", () => {
        const outputs = [
          { entity: "ha:switch.boiler_a", invert: true },
          { entity: "ha:input_boolean.pump_a" },
        ];
        const raw = networksDoc([networkA({ outputs }), networkB()]);
        expect(codeOf(() => plan(armedA, raw))).toBe("heat_network_armed");
      });
    });

    describe("With a armed and a document deleting a, renaming its id, or removing every network", () => {
      it("throws ChangeRefused heat_network_armed", () => {
        const documents = [
          networksDoc([networkB()]),
          networksDoc([networkA({ id: "a2" }), networkB()]),
          networksDoc([]),
        ];
        for (const raw of documents)
          expect(codeOf(() => plan(armedA, raw))).toBe("heat_network_armed");
      });
    });

    describe("With a armed and a document that sets a's armed false and removes its output", () => {
      it("throws ChangeRefused heat_network_armed", () => {
        const raw = networksDoc([networkA({ armed: false, outputs: [] }), networkB()]);
        expect(codeOf(() => plan(armedA, raw))).toBe("heat_network_armed");
      });
    });

    describe("With a armed and a document reordering a's outputs only", () => {
      it("keeps a armed", () => {
        const outputs = [...(networkA().outputs ?? [])].reverse();
        const result = plan(armedA, networksDoc([networkA({ outputs }), networkB()]));
        expect(storedArmed(result, "a")).toBe(true);
      });
    });

    describe("With a armed and a document changing only a's name", () => {
      it("accepts it and keeps a armed", () => {
        const result = plan(armedA, networksDoc([networkA({ name: "Main boiler" }), networkB()]));
        expect(result.stored.config.heatNetworks[0]?.name).toBe("Main boiler");
        expect(storedArmed(result, "a")).toBe(true);
      });
    });

    describe("With a forced disarm on a and a document removing a's output", () => {
      it("accepts it", () => {
        // The world's stored config reads a forced disarm as disarmed (D25).
        const forced = networksWorld([networkA({ armed: false }), networkB()]);
        const outputs = networkA().outputs?.slice(1) ?? [];
        const result = plan(forced, networksDoc([networkA({ outputs }), networkB()]));
        expect(result.stored.config.heatNetworks[0]?.outputs).toHaveLength(1);
        expect(storedArmed(result, "a")).toBe(false);
      });
    });

    describe("With b not armed and a document deleting b", () => {
      it("accepts it", () => {
        const result = plan(armedA, networksDoc([networkA()]));
        expect(result.stored.config.heatNetworks.map((network) => network.id)).toEqual(["a"]);
      });
    });

    describe("With a armed and a document setting armed false on a, outputs unchanged", () => {
      it("keeps a armed", () => {
        const result = plan(armedA, networksDoc([networkA({ armed: false }), networkB()]));
        expect(storedArmed(result, "a")).toBe(true);
      });
    });

    describe("With a not armed and a document setting armed true on a", () => {
      it("keeps a not armed", () => {
        const world = networksWorld([networkA({ armed: false }), networkB()]);
        const result = plan(world, networksDoc([networkA({ armed: true }), networkB()]));
        expect(storedArmed(result, "a")).toBe(false);
      });
    });

    describe("With a document adding network c with armed true", () => {
      it("stores c disarmed", () => {
        const c = networkB({ id: "c", outputs: [{ entity: "ha:switch.boiler_c" }], armed: true });
        const result = plan(armedA, networksDoc([networkA(), networkB(), c]));
        expect(storedArmed(result, "c")).toBe(false);
      });
    });

    describe("With an unreadable config overwritten by a document with a armed", () => {
      it("stores a disarmed", () => {
        const world: World = { ...armedA, configState: "unreadable", stored: undefined };
        const result = plan(world, networksDoc([networkA(), networkB()]), {
          overwriteUnreadable: true,
        });
        expect(storedArmed(result, "a")).toBe(false);
      });
    });
  });

  describe("withHeatNetworkArmed", () => {
    const storedWith = (networks: readonly RawHeatNetwork[]): StoredConfig =>
      storedOf(networksWorld(networks));

    describe("With a armed true while false", () => {
      it("sets armed and raises the revision", () => {
        const stored = storedWith([networkA({ armed: false }), networkB()]);
        const result = withHeatNetworkArmed(stored, "a", true);
        expect(result.config.heatNetworks.map((network) => network.armed)).toEqual([true, false]);
        expect(result.revision).toBe(stored.revision + 1);
      });
    });

    describe("With the same value", () => {
      it("returns stored itself", () => {
        const stored = storedWith([networkA(), networkB()]);
        expect(withHeatNetworkArmed(stored, "a", true)).toBe(stored);
        expect(withHeatNetworkArmed(stored, "b", false)).toBe(stored);
      });
    });

    describe("With network c, which does not exist, or house", () => {
      it("throws ChangeRefused heat_network_unknown", () => {
        const stored = storedWith([networkA(), networkB()]);
        const implicit = storedWith([]);
        for (const [given, id] of [
          [stored, "c"],
          [stored, "house"],
          [implicit, "house"],
        ] as const) {
          const refused = refusal(() => withHeatNetworkArmed(given, id, true));
          expect(refused.code).toBe("heat_network_unknown");
          expect(refused.data).toEqual({ networkId: id });
        }
      });
    });

    describe("With armed true on a network without outputs", () => {
      it("throws ChangeRefused heat_network_no_outputs", () => {
        const stored = storedWith([networkA(), networkB({ outputs: [] })]);
        const refused = refusal(() => withHeatNetworkArmed(stored, "b", true));
        expect(refused.code).toBe("heat_network_no_outputs");
        expect(refused.data).toEqual({ networkId: "b" });
      });
    });
  });

  describe("restoreValve", () => {
    describe("For an orphan", () => {
      it("saveConfig with the valve in releasing at the time now", () => {
        const world = current({ rooms: [], ledger: ledgerOf(record(V1)) });
        const stored = storedOf(world);
        expect(restoreValve(world, V1)).toEqual([
          { kind: "saveConfig", stored: { ...stored, releasing: new Map([[V1, NOW_MS]]) } },
        ]);
      });
    });

    describe("For a managed valve", () => {
      it("throws ChangeRefused valve_not_orphan", () => {
        const world = current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) });
        const refused = refusal(() => restoreValve(world, V1));
        expect(refused.code).toBe("valve_not_orphan");
        expect(refused.data).toEqual({ valveId: V1 });
      });
    });

    describe("With a live house and a recorded valve that is in no room", () => {
      it("the result is plan 1's, with the rooms taken from the live house", () => {
        const world = current({
          rooms: [room("living", [V2])],
          ledger: ledgerOf(record(V1), record(V2)),
        });
        const stored = storedOf(world);
        expect(restoreValve(world, V1)).toEqual([
          { kind: "saveConfig", stored: { ...stored, releasing: new Map([[V1, NOW_MS]]) } },
        ]);
        expect(codeOf(() => restoreValve(world, V2))).toBe("valve_not_orphan");
      });
    });

    describe("With house unlinked", () => {
      it("it is refused as a frozen valve is refused today", () => {
        const world: World = {
          ...current({ rooms: [], ledger: ledgerOf(record(V1)) }),
          house: { kind: "unlinked" },
        };
        expect(codeOf(() => restoreValve(world, V1))).toBe("valve_not_orphan");
      });
    });
  });

  describe("forgetValve", () => {
    const releasingWorld = (): World =>
      current({
        rooms: [room("living", [V2])],
        ledger: ledgerOf(record(V1), record(V2)),
        releasing: new Map([[V1, NOW_MS - HOUR_MS]]),
      });

    describe("For a releasing valve", () => {
      it("saveLedger with the record in released and forgotten true, writeOriginalsCopy, saveConfig without it in releasing", () => {
        const world = releasingWorld();
        const effects = forgetValve(world, V1);
        expect(kinds(effects)).toEqual(["saveLedger", "writeOriginalsCopy", "saveConfig"]);
        const ledger = savedLedger(effects);
        expect(ledger.records.has(V1)).toBe(false);
        expect(ledger.released[0]).toEqual({
          record: record(V1),
          endedAt: NOW_MS,
          forgotten: true,
        });
        expect(effects[1]).toEqual({ kind: "writeOriginalsCopy", ledger });
        expect(savedConfig(effects).releasing.has(V1)).toBe(false);
      });
    });

    describe("For an orphan", () => {
      it("saveLedger and writeOriginalsCopy only", () => {
        const world = current({ rooms: [], ledger: ledgerOf(record(V1)) });
        expect(kinds(forgetValve(world, V1))).toEqual(["saveLedger", "writeOriginalsCopy"]);
      });
    });

    describe("For a managed valve", () => {
      it("throws ChangeRefused valve_managed", () => {
        const world = current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) });
        expect(codeOf(() => forgetValve(world, V1))).toBe("valve_managed");
      });
    });

    describe("For a managed valve in notInHa that no transport lists", () => {
      const strandedWorld = (devices: ReadonlyMap<string, DeviceView> = new Map()): World => {
        const world = current({
          rooms: [room("living", [V1, V2])],
          ledger: ledgerOf(record(V1), record(V2)),
          devices,
        });
        return notInHa(world, [V1]);
      };

      it("saveLedger without its record, then writeOriginalsCopy", () => {
        const effects = forgetValve(strandedWorld(), V1);
        expect(kinds(effects)).toEqual(["saveLedger", "writeOriginalsCopy"]);
        const ledger = savedLedger(effects);
        expect(ledger.records.has(V1)).toBe(false);
        expect(ledger.records.has(V2)).toBe(true);
        expect(effects[1]).toEqual({ kind: "writeOriginalsCopy", ledger });
      });

      it("strandedValve is true for it", () => {
        const world = strandedWorld();
        expect(strandedValve(world.house, V1, false)).toBe(true);
      });
    });

    describe("For a managed valve in notInHa that a transport still lists", () => {
      it("throws ChangeRefused valve_managed", () => {
        const world = current({
          rooms: [room("living", [V1])],
          ledger: ledgerOf(record(V1)),
          devices: new Map([[V1, observedView()]]),
        });
        const listed = notInHa(world, [V1]);
        expect(codeOf(() => forgetValve(listed, V1))).toBe("valve_managed");
        expect(strandedValve(listed.house, V1, true)).toBe(false);
      });
    });

    describe("With a notInHa managed valve whose transport has a fault", () => {
      it("refused (valve_managed); ledger record kept", () => {
        const world = notInHa(
          current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) }),
          [V1],
        );
        const faulty: World = { ...world, transportFaults: { z2m: "mqtt_unavailable" } };
        expect(codeOf(() => forgetValve(faulty, V1))).toBe("valve_managed");
        expect(faulty.ledger?.records.has(V1)).toBe(true);
      });
    });

    describe("With a notInHa managed valve whose transport has not delivered its device list", () => {
      it("refused (valve_managed); ledger record kept", () => {
        const world = notInHa(
          current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) }),
          [V1],
        );
        const unlisted: World = { ...world, deviceLists: {} };
        expect(codeOf(() => forgetValve(unlisted, V1))).toBe("valve_managed");
        expect(unlisted.ledger?.records.has(V1)).toBe(true);
      });
    });

    describe("With a notInHa managed valve, transport healthy and listed once, valve not in its list", () => {
      it("accepted as today (record dropped)", () => {
        const world = notInHa(
          current({ rooms: [room("living", [V1, V2])], ledger: ledgerOf(record(V1), record(V2)) }),
          [V1],
        );
        const listedOnce: World = { ...world, deviceLists: { z2m: new Set([V2]) } };
        expect(savedLedger(forgetValve(listedOnce, V1)).records.has(V1)).toBe(false);
      });
    });

    describe("With a notInHa managed valve its transport lists but Heatmaster does not follow", () => {
      it("refused (valve_managed)", () => {
        const world = notInHa(
          current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) }),
          [V1],
        );
        const unfollowed: World = {
          ...world,
          devices: new Map(),
          deviceLists: { z2m: new Set([V1]) },
        };
        expect(codeOf(() => forgetValve(unfollowed, V1))).toBe("valve_managed");
      });
    });

    describe("For a managed valve no transport lists that Home Assistant has", () => {
      it("throws ChangeRefused valve_managed", () => {
        const world = current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) });
        expect(codeOf(() => forgetValve(world, V1))).toBe("valve_managed");
        expect(strandedValve(world.house, V1, false)).toBe(false);
      });
    });

    describe("For a valve with no record", () => {
      it("throws ChangeRefused valve_unknown", () => {
        const world = current({ rooms: [room("living", [V2])], ledger: ledgerOf(record(V2)) });
        const refused = refusal(() => forgetValve(world, V1));
        expect(refused.code).toBe("valve_unknown");
        expect(refused.data).toEqual({ valveId: V1 });
      });
    });

    describe("While the config is unreadable", () => {
      it("throws ChangeRefused config_unreadable", () => {
        const world = makeWorld({
          configState: "unreadable",
          stored: undefined,
          ledger: ledgerOf(record(V1)),
        });
        expect(codeOf(() => forgetValve(world, V1))).toBe("config_unreadable");
      });
    });

    describe("While the ledger and the config are both unreadable", () => {
      it("throws ChangeRefused config_unreadable", () => {
        const world = makeWorld({
          configState: "unreadable",
          stored: undefined,
          ledger: undefined,
        });
        expect(codeOf(() => forgetValve(world, V1))).toBe("config_unreadable");
      });
    });

    describe('For a valve with a record while configState is "empty"', () => {
      it("throws ChangeRefused config_unreadable", () => {
        const world = makeWorld({
          configState: "empty",
          stored: undefined,
          ledger: ledgerOf(record(V1)),
        });
        expect(codeOf(() => forgetValve(world, V1))).toBe("config_unreadable");
      });
    });

    describe("While the ledger is unreadable", () => {
      it("throws ChangeRefused ledger_unreadable", () => {
        const world = current({ rooms: [], ledger: undefined, releasing: new Map([[V1, NOW_MS]]) });
        expect(codeOf(() => forgetValve(world, V1))).toBe("ledger_unreadable");
      });
    });

    describe("Always", () => {
      it("the saveConfig keeps the revision", () => {
        const world = releasingWorld();
        const saved = savedConfig(forgetValve(world, V1));
        expect(saved.revision).toBe(storedOf(world).revision);
        expect(saved.config).toBe(storedOf(world).config);
      });
    });

    describe("With a live house and a recorded valve", () => {
      it("the result is plan 1's, with the rooms taken from the live house", () => {
        const world = current({
          rooms: [room("living", [V2])],
          ledger: ledgerOf(record(V1), record(V2)),
        });
        expect(kinds(forgetValve(world, V1))).toEqual(["saveLedger", "writeOriginalsCopy"]);
        expect(codeOf(() => forgetValve(world, V2))).toBe("valve_managed");
      });
    });

    describe("With house unlinked", () => {
      it("it is refused as a frozen valve is refused today", () => {
        const world: World = {
          ...current({ rooms: [room("living", [V1])], ledger: ledgerOf(record(V1)) }),
          house: { kind: "unlinked" },
        };
        expect(codeOf(() => forgetValve(world, V1))).toBe("config_unreadable");
      });
    });
  });

  describe("withHold", () => {
    const storedWith = (
      holdWrites: boolean,
      releasing = new Map<string, number>(),
    ): StoredConfig => {
      const config = makeConfig({ rooms: [room("living", [V2])], holdWrites });
      return { ...FRESH_STORED, config, revision: 5, releasing };
    };

    describe("With hold off and on true", () => {
      it("holdWrites is true, the revision is one higher, and everything else is equal", () => {
        const stored = storedWith(false);
        expect(withHold(stored, true)).toEqual({
          ...stored,
          config: { ...stored.config, settings: { ...stored.config.settings, holdWrites: true } },
          revision: 6,
        });
      });
    });

    describe("With hold on and on false", () => {
      it("holdWrites is false and the revision is one higher", () => {
        const result = withHold(storedWith(true), false);
        expect(result.config.settings.holdWrites).toBe(false);
        expect(result.revision).toBe(6);
      });
    });

    describe("With the value the hold already has", () => {
      it("returns the given StoredConfig itself", () => {
        const stored = storedWith(true);
        expect(withHold(stored, true)).toBe(stored);
      });
    });

    describe("With a stored config that has a valve in releasing", () => {
      it("releasing is unchanged", () => {
        const releasing = new Map([[V1, NOW_MS - HOUR_MS]]);
        expect(withHold(storedWith(false, releasing), true).releasing).toEqual(releasing);
      });
    });
  });
});

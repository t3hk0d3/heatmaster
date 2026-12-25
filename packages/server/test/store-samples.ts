import { INITIAL_HOUSE_STATE, validateConfig } from "@heatmaster/core";
import type {
  ForcedSeason,
  Ledger,
  StoredConfig,
  Thermostat,
  ThermostatState,
  ValveRecord,
  WindowOpening,
} from "@heatmaster/core";

const WEEK = [
  {
    days: "weekdays",
    temperature: { "00:00": "eco", "06:30": "comfort", "22:00": 18 },
  },
  { days: "weekend", temperature: { "00:00": "eco" } },
];

const SETTINGS = {
  external_write_interval_min: 10,
  sensor_stale_min: 30,
  hold_writes: false,
  timezone: "Europe/Amsterdam",
  language: "en",
};

const PRESETS = { comfort: 21, eco: 18, frost: 8, boost: 24 };

/** A small valid config document: two schedules, two room entries. */
export function rawConfig(): Record<string, unknown> {
  return {
    settings: SETTINGS,
    presets: PRESETS,
    schedules: [
      { id: "default", name: "Default week", week: WEEK },
      { id: "away", name: "Away", week: WEEK },
    ],
    default_schedule: "default",
    rooms: {
      living_room: {
        sensors: [{ ref: "ha:sensor.living_temperature", weight: 2 }],
        presets: { comfort: 22 },
      },
      office: { schedule: "away" },
    },
  };
}

export const SAMPLE_VALVE = "z2m:0x00124b0012345678";
export const SAMPLE_RELEASED_VALVE = "z2m:0x00124b00aaaaaaaa";

/**
 * A full stored config: a membership and an HA change. It is what fixtures/stores/house-config.v3.json
 * (saved by 0.9.0, upgrade report included) reads as.
 */
export function sampleStored(): StoredConfig {
  const config = validateConfig(rawConfig());
  return {
    // `stale_after_min` 15, as fixtures/stores/house-config.v3.json stores it: a value saved by
    // 0.8.1 and before (its default then) stays valid since 0.8.2 made 120 the default.
    config: {
      ...config,
      settings: {
        ...config.settings,
        heatOutput: { ...config.settings.heatOutput, staleAfterMs: 15 * 60 * 1000 },
      },
    },
    revision: 3,
    releasing: new Map([[SAMPLE_RELEASED_VALVE, 1_700_000_000_000]]),
    membership: {
      rooms: new Map([
        ["living_room", { name: "Living room", valveIds: [SAMPLE_VALVE] }],
        ["office", { name: "Office", valveIds: ["z2m:0x00124b0000000009"] }],
      ]),
      ignored: ["garage"],
    },
    importedAreas: ["living_room", "office"],
    haChanges: [
      {
        revision: 2,
        at: 1_700_000_050_000,
        items: [
          {
            kind: "schedule",
            areaId: "office",
            entityId: undefined,
            scheduleId: "away",
            rule: undefined,
            setting: undefined,
            value: undefined,
          },
          {
            kind: "sensor_added",
            areaId: "living_room",
            entityId: "sensor.living_temperature",
            scheduleId: undefined,
            rule: undefined,
            setting: undefined,
            value: undefined,
          },
        ],
      },
    ],
  };
}

export function record(
  valveId: string,
  originals: ValveRecord["originals"] = { active_group: 1, sensor_source: "internal" },
  profile = "sonoff_trv_zbt",
): ValveRecord {
  return { valveId, profile, adoptedAt: 1_700_000_000_000, originals };
}

/** One record with a null original, one with real ones, and one released record. */
export function sampleLedger(): Ledger {
  return {
    records: new Map([
      [SAMPLE_VALVE, record(SAMPLE_VALVE)],
      [
        "z2m:0x00124b0000000002",
        record("z2m:0x00124b0000000002", { sensor_source: null }, "sonoff_trvzb"),
      ],
    ]),
    released: [
      {
        record: record(SAMPLE_RELEASED_VALVE, { sensor_source: "external" }, "sonoff_trvzb"),
        endedAt: 1_700_000_100_000,
        forgotten: false,
      },
    ],
  };
}

/** A ledger with `count` records and no released entry. */
export function ledgerWith(count: number): Ledger {
  const records = new Map<string, ValveRecord>();
  for (let i = 1; i <= count; i += 1) {
    const id = `z2m:0x00124b00000000${String(i).padStart(2, "0")}`;
    records.set(id, record(id));
  }
  return { records, released: [] };
}

/** Only released entries. */
export function releasedOnly(): Ledger {
  return { records: new Map(), released: sampleLedger().released };
}

/** The living room overridden at 22 °C from the API until 1_700_007_200_000. */
export const SAMPLE_OVERRIDE: Extract<Thermostat, Readonly<{ kind: "override" }>> = {
  kind: "override",
  target: 22,
  preset: undefined,
  rule: "timer",
  endsAt: 1_700_007_200_000,
  origin: { source: "api", valveId: undefined },
  since: 1_700_000_000_000,
};

/**
 * Only the living room's override; no valve expectation, no opening, no force, gate or hold, and
 * the initial house.
 */
export function overrideState(): ThermostatState {
  return {
    rooms: new Map([["living_room", SAMPLE_OVERRIDE]]),
    valves: new Map(),
    windows: new Map(),
    season: { forced: undefined, gate: undefined },
    holds: new Map(),
    house: INITIAL_HOUSE_STATE,
    houseHolds: new Map(),
    heatOutputs: new Map(),
    notices: new Map(),
  };
}

/** The office's window opened at 1_700_000_000_000, with every instant an opening holds. */
export const SAMPLE_OPENING: WindowOpening = {
  startedAt: 1_700_000_000_000,
  temperatureSince: 1_700_000_600_000,
  temperatureEndedAt: 1_700_000_300_000,
  suspendedAt: 1_700_000_900_000,
  limitAt: 1_700_007_200_000,
  notifiedAt: 1_700_007_260_000,
  droppedAt: 1_700_000_950_000,
  endedAt: 1_700_008_000_000,
};

/** Summer forced at 1_700_000_000_000 until 1_700_086_400_000. */
export const SAMPLE_FORCED: ForcedSeason = {
  season: "summer",
  at: 1_700_000_000_000,
  until: 1_700_086_400_000,
};

/**
 * Every field the state file holds: an override with a preset from a valve, a room turned off
 * until cancelled, a confirmed valve with a sent write, a saved, a written and a previous week, a
 * taken-over valve, an opening with every instant, a forced season, a closed gate, two season
 * holds (one with a dropped change), a house away by presence with every field, a house hold, and
 * two heat outputs (one on, one off in a pulse).
 */
export function sampleThermostats(): ThermostatState {
  return {
    rooms: new Map<string, Thermostat>([
      [
        "living_room",
        {
          ...SAMPLE_OVERRIDE,
          preset: "comfort",
          origin: { source: "valve", valveId: SAMPLE_VALVE },
        },
      ],
      [
        "office",
        {
          kind: "off",
          rule: "manual",
          endsAt: undefined,
          origin: { source: "climate", valveId: undefined },
          since: 1_700_000_100_000,
        },
      ],
    ]),
    valves: new Map([
      [
        SAMPLE_VALVE,
        {
          roomId: "living_room",
          confirmed: { mode: "auto", setpoint: 18, scheduled: true },
          sent: [
            {
              wanted: { mode: "heat", setpoint: 22, scheduled: false },
              at: 1_700_000_000_500,
              from: { mode: "auto", setpoint: 18 },
            },
          ],
          week: { key: "week-key", values: [18, 21] },
          written: { key: "week-key", values: [18, 21] },
          previous: { key: "old-week-key", values: [17, 20] },
        },
      ],
      [
        "z2m:0x00124b0000000009",
        {
          roomId: "office",
          confirmed: undefined,
          sent: [],
          week: undefined,
          written: undefined,
          previous: undefined,
        },
      ],
    ]),
    windows: new Map([["office", SAMPLE_OPENING]]),
    season: { forced: SAMPLE_FORCED, gate: { state: "closed", since: 1_700_000_200_000 } },
    holds: new Map([
      ["living_room", { since: 1_700_000_300_000, droppedAt: 1_700_000_400_000 }],
      ["office", { since: 1_700_000_300_000, droppedAt: undefined }],
    ]),
    house: {
      mode: "away",
      since: 1_700_000_500_000,
      reason: "presence",
      emptySince: 1_700_000_400_000,
      presence: {
        occupied: false,
        unknownSince: 1_700_000_600_000,
        lostAt: 1_700_000_600_000,
        far: ["ha:person.igor"],
        trackers: new Map([
          ["ha:person.igor", { home: false, silentSince: undefined }],
          ["ha:person.yulia", { home: true, silentSince: 1_700_000_550_000 }],
        ]),
      },
      forced: { mode: "away", at: 1_700_000_450_000, rule: "change", occupied: true },
      planned: { from: 1_700_086_400_000, until: 1_700_172_800_000 },
      notifiedAt: 1_700_000_500_000,
      goneSince: 1_700_000_400_000,
      arrivedAt: 1_700_000_650_000,
      returnedAt: 1_700_000_655_000,
      paused: { at: 1_700_000_660_000, mode: "vacation", reason: "after_away" },
      warmUntil: 1_700_015_000_000,
      calendar: {
        ref: "ha:calendar.family",
        match: "Vacation",
        event: { title: "Vacation", from: 1_700_000_000_000, until: 1_700_259_200_000 },
        startedAt: 1_700_000_500_000,
        missedAt: 1_700_000_600_000,
        next: { title: "Vacation Yulia", from: 1_700_172_800_000, until: 1_700_432_000_000 },
        arrivedAt: 1_699_000_000_000,
        dismissed: [{ title: "Vacation Igor", from: 1_700_086_400_000, until: 1_700_172_800_000 }],
      },
    },
    houseHolds: new Map([["living_room", { since: 1_700_000_500_000, droppedAt: undefined }]]),
    heatOutputs: new Map([
      ["east", { on: true, since: 1_700_000_700_000, pulse: false }],
      ["west", { on: false, since: 1_700_000_800_000, pulse: true }],
    ]),
    notices: new Map([
      [
        "valve_silent:valve:z2m/valve_1",
        {
          severity: "error",
          since: 1_700_000_900_000,
          shownAt: 1_700_001_200_000,
          pushedAt: undefined,
          triedAt: 1_700_001_200_000,
        },
      ],
      [
        "frost_floor:room:living_room",
        {
          severity: "critical",
          since: 1_700_000_950_000,
          shownAt: undefined,
          pushedAt: undefined,
          triedAt: undefined,
        },
      ],
    ]),
  };
}

/** What 0.9.0 read from fixtures/stores/state.v6.json. */
export function stateV6Thermostats(): ThermostatState {
  const kitchenValve = "z2m:0x00124b0000000a01";
  const guestValve = "z2m:0x00124b0000000b02";
  return {
    rooms: new Map<string, Thermostat>([
      [
        "kitchen",
        {
          kind: "override",
          target: 21.5,
          preset: "comfort",
          rule: "next_change",
          endsAt: undefined,
          origin: { source: "valve", valveId: kitchenValve },
          since: 1_765_702_800_000,
        },
      ],
      [
        "guest_room",
        {
          kind: "off",
          rule: "manual",
          endsAt: undefined,
          origin: { source: "api", valveId: undefined },
          since: 1_765_530_000_000,
        },
      ],
    ]),
    valves: new Map([
      [
        kitchenValve,
        {
          roomId: "kitchen",
          confirmed: { mode: "heat", setpoint: 21.5, scheduled: false },
          sent: [
            {
              wanted: { mode: "heat", setpoint: 21.5, scheduled: false },
              at: 1_765_702_805_000,
              from: { mode: "auto", setpoint: 19 },
            },
          ],
          week: { key: "a3f09c1e", values: [19, 21, 19] },
          written: { key: "a3f09c1e", values: [19, 21, 19] },
          previous: undefined,
        },
      ],
      [
        guestValve,
        {
          roomId: "guest_room",
          confirmed: { mode: "off", setpoint: undefined, scheduled: false },
          sent: [],
          week: undefined,
          written: undefined,
          previous: undefined,
        },
      ],
    ]),
    windows: new Map(),
    season: { forced: undefined, gate: { state: "open", since: 1_765_440_000_000 } },
    holds: new Map(),
    house: {
      mode: "home",
      since: 1_765_695_600_000,
      reason: "presence",
      emptySince: undefined,
      presence: {
        occupied: true,
        unknownSince: undefined,
        lostAt: undefined,
        far: [],
        trackers: new Map(),
      },
      forced: undefined,
      planned: undefined,
      notifiedAt: undefined,
      goneSince: undefined,
      arrivedAt: undefined,
      returnedAt: undefined,
      paused: undefined,
      warmUntil: undefined,
      calendar: undefined,
    },
    houseHolds: new Map([["study", { since: 1_765_695_600_000, droppedAt: undefined }]]),
    heatOutputs: new Map([["boiler", { on: true, since: 1_765_702_860_000, pulse: false }]]),
    notices: new Map([
      [
        `valve_silent:valve:${guestValve}`,
        {
          severity: "error",
          since: 1_765_699_200_000,
          shownAt: 1_765_699_500_000,
          pushedAt: undefined,
          triedAt: 1_765_699_500_000,
        },
      ],
      [
        "sensor_stale:sensor:ha:sensor.study_temperature",
        {
          severity: "warning",
          since: 1_765_701_000_000,
          shownAt: undefined,
          pushedAt: undefined,
          triedAt: undefined,
        },
      ],
    ]),
  };
}

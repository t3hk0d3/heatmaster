import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { arbConfig, makeConfig, validRaw } from "../test/builders.ts";
import type { AreaMembership } from "./house.ts";
import {
  EMPTY_LEDGER,
  FRESH_STORED,
  LedgerError,
  ledgerFromRaw,
  ledgerToRaw,
  memberships,
  storedFromRaw,
  storedToRaw,
  withRecord,
  withoutRecord,
  withoutUpgradeReport,
  type ConfigState,
  type HaChange,
  type HaChangeItem,
  type Ledger,
  type Membership,
  type ReleasedRecord,
  type StoredConfig,
  type UpgradeReport,
  type ValveRecord,
} from "./ledger.ts";
import { DEFAULT_SEASON_OFF, DEFAULT_WINDOW_SETTINGS, ConfigError, type Room } from "./model.ts";
import { SETTING_KEYS, type SettingKey, type SettingValue } from "./settings.ts";

const T0 = Temporal.Instant.from("2026-11-14T09:30:00Z").epochMilliseconds;
const V1 = "z2m:0x00124b0012345678";
const V2 = "z2m:0x00124b0087654321";

function record(valveId: string, over: Partial<ValveRecord> = {}): ValveRecord {
  return {
    valveId,
    profile: "sonoff_trvzb",
    adoptedAt: T0,
    originals: { sensor_source: "internal" },
    ...over,
  };
}

function ledgerOf(...records: ValveRecord[]): Ledger {
  return records.reduce(withRecord, EMPTY_LEDGER);
}

/** The resolved rooms: one room holding the given valves (none when there is no valve). */
function roomsWith(valveIds: readonly string[]): readonly Room[] {
  if (valveIds.length === 0) return [];
  return [
    {
      id: "living_room",
      name: "Living room",
      scheduleId: "default",
      valves: valveIds.map((valveId) => ({ valveId })),
      sensors: [],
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
    },
  ];
}

function stored(releasing: readonly string[] = []): StoredConfig {
  return {
    ...FRESH_STORED,
    config: makeConfig(),
    revision: 1,
    releasing: new Map(releasing.map((id) => [id, T0])),
  };
}

// Arbitraries -----------------------------------------------------------------------------------

const address = fc
  .integer({ min: 0, max: 0xffff })
  .map((n) => `z2m:0x00124b00${n.toString(16).padStart(8, "0")}`);
const halfDegree = fc.integer({ min: 8, max: 70 }).map((n) => n / 2);
const arbDay = fc
  .array(fc.tuple(fc.integer({ min: 0, max: 1439 }), halfDegree), { maxLength: 12 })
  .map((pairs) =>
    pairs.map(([m, temperature]) => ({
      time: Temporal.PlainTime.from({ hour: Math.floor(m / 60), minute: m % 60 }),
      temperature,
    })),
  );
const arbValueFor = (key: SettingKey): fc.Arbitrary<SettingValue | null> => {
  const value: fc.Arbitrary<SettingValue> =
    key === "sensor_source"
      ? fc.constantFrom("internal" as const, "external" as const)
      : key === "active_group"
        ? fc.integer({ min: 1, max: 3 })
        : key === "system_mode"
          ? fc.constantFrom("off" as const, "auto" as const, "heat" as const)
          : key === "open_window"
            ? fc.constantFrom("on" as const, "off" as const)
            : key === "child_lock"
              ? fc.constantFrom("locked" as const, "unlocked" as const)
              : key === "setpoint" || key === "frost_protection"
                ? halfDegree
                : arbDay;
  return fc.option(value, { nil: null });
};
const arbOriginals = fc
  .subarray([...SETTING_KEYS])
  .chain((keys) =>
    fc
      .tuple(...keys.map(arbValueFor))
      .map((values) => Object.fromEntries(keys.map((k, i) => [k, values[i] ?? null]))),
  );
// Instants from 2000 to 2100, with milliseconds.
const arbInstant = fc.integer({ min: 946_684_800_000, max: 4_102_444_800_000 });
const arbRecord = (valveId: string): fc.Arbitrary<ValveRecord> =>
  fc.record({
    valveId: fc.constant(valveId),
    profile: fc.constantFrom("sonoff_trvzb", "sonoff_trv_zbt"),
    adoptedAt: arbInstant,
    originals: arbOriginals,
  });
const arbLedger: fc.Arbitrary<Ledger> = fc
  .tuple(
    fc.uniqueArray(address, { maxLength: 4 }),
    fc.array(
      fc
        .tuple(address, arbInstant, fc.boolean())
        .chain(([id, endedAt, forgotten]) =>
          arbRecord(id).map((r): ReleasedRecord => ({ record: r, endedAt, forgotten })),
        ),
      { maxLength: 5 },
    ),
  )
  .chain(([ids, released]) =>
    fc.tuple(...ids.map(arbRecord)).map((records) => ({
      records: new Map(records.map((r) => [r.valveId, r])),
      released,
    })),
  );
const text = fc.string({ maxLength: 12 });
const arbMembership: fc.Arbitrary<AreaMembership> = fc.record({
  rooms: fc
    .uniqueArray(
      fc.tuple(
        text,
        fc.record({ name: text, valveIds: fc.uniqueArray(address, { maxLength: 3 }) }),
      ),
      { selector: ([id]) => id, maxLength: 3 },
    )
    .map((entries) => new Map(entries)),
  ignored: fc.uniqueArray(text, { maxLength: 2 }),
});
const arbHaChangeItem: fc.Arbitrary<HaChangeItem> = fc.record({
  kind: fc.constantFrom(
    "schedule",
    "sensor_added",
    "sensor_removed",
    "sensors_imported",
    "override_end",
    "window_setting",
    "season_off_setting",
    "house_mode_setting",
    "child_lock_setting",
  ),
  areaId: fc.option(text, { nil: undefined }),
  entityId: fc.option(text, { nil: undefined }),
  scheduleId: fc.option(text, { nil: undefined }),
  rule: fc.option(fc.constantFrom("next_change", "timer", "manual"), { nil: undefined }),
  setting: fc.option(text, { nil: undefined }),
  value: fc.option(text, { nil: undefined }),
});
const arbHaChange: fc.Arbitrary<HaChange> = fc.record({
  revision: fc.nat(),
  at: arbInstant,
  items: fc.array(arbHaChangeItem, { maxLength: 3 }),
});
const arbUpgrade: fc.Arbitrary<UpgradeReport> = fc.record({
  fromVersion: fc.constant(2 as const),
  droppedRooms: fc.array(
    fc.record({
      roomId: text,
      name: text,
      valveIds: fc.array(address, { maxLength: 3 }),
      reason: fc.constantFrom("no_area", "area_duplicate", "area_id_invalid"),
    }),
    { maxLength: 3 },
  ),
});
const arbStored: fc.Arbitrary<StoredConfig> = fc.record({
  config: arbConfig,
  revision: fc.nat(),
  releasing: fc
    .uniqueArray(fc.tuple(address, arbInstant), { selector: ([id]) => id, maxLength: 3 })
    .map((entries) => new Map(entries)),
  membership: fc.option(arbMembership, { nil: undefined }),
  importedAreas: fc
    .uniqueArray(fc.stringMatching(/^[a-z0-9_]{1,12}$/), { maxLength: 3 })
    .map((areas) => areas.sort()),
  haChanges: fc.array(arbHaChange, { maxLength: 3 }),
  upgrade: fc.option(arbUpgrade, { nil: undefined }),
});

/** The error `fn` throws, or undefined. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function aRawLedger(): Record<string, unknown> {
  return {
    records: {
      [V1]: {
        profile: "sonoff_trvzb",
        adopted_at: "2026-11-14T09:30:00.000Z",
        originals: { sensor_source: "internal" },
      },
    },
    released: [],
  };
}

function aRawStored(): Record<string, unknown> {
  return {
    revision: 7,
    releasing: { [V1]: "2026-11-14T09:30:00.000Z" },
    config: validRaw(),
    sensor_import: [],
    ha_changes: [],
  };
}

/** A stored config with a membership, two HA changes and an upgrade report. */
function aFullStored(): StoredConfig {
  return {
    config: makeConfig(),
    revision: 9,
    releasing: new Map([[V2, T0]]),
    membership: {
      rooms: new Map([
        ["office", { name: "Office", valveIds: [V1] }],
        ["mancave", { name: "Кабинет", valveIds: [] }],
      ]),
      ignored: ["garage"],
    },
    importedAreas: ["mancave", "office"],
    haChanges: [
      {
        revision: 7,
        at: T0,
        items: [
          {
            kind: "schedule",
            areaId: "office",
            entityId: undefined,
            scheduleId: "default",
            rule: undefined,
            setting: undefined,
            value: undefined,
          },
        ],
      },
      {
        revision: 8,
        at: T0 + 1000,
        items: [
          {
            kind: "sensor_added",
            areaId: "office",
            entityId: "sensor.office_temperature",
            scheduleId: undefined,
            rule: undefined,
            setting: undefined,
            value: undefined,
          },
          {
            kind: "sensor_removed",
            areaId: undefined,
            entityId: "sensor.hall_temperature",
            scheduleId: undefined,
            rule: undefined,
            setting: undefined,
            value: undefined,
          },
        ],
      },
    ],
    upgrade: {
      fromVersion: 2,
      droppedRooms: [{ roomId: "attic", name: "Attic", valveIds: [V2], reason: "no_area" }],
    },
  };
}

/** The issues of the ConfigError `storedFromRaw` throws on `raw`; fails when it throws nothing. */
function storedIssues(raw: unknown): readonly Readonly<{ path: string; code: string }>[] {
  const error = thrown(() => storedFromRaw(raw));
  expect(error).toBeInstanceOf(ConfigError);
  return (error as ConfigError).issues;
}

// Tests -----------------------------------------------------------------------------------------

describe("ledger", () => {
  describe("withRecord", () => {
    describe("For a valve with no record", () => {
      it("the ledger holds the record", () => {
        const r = record(V1);
        expect(withRecord(EMPTY_LEDGER, r).records.get(V1)).toEqual(r);
      });
      it("the given ledger is not changed", () => {
        const before = ledgerOf(record(V2));
        withRecord(before, record(V1));
        expect([...before.records.keys()]).toEqual([V2]);
      });
    });
    describe("For a valve that has a record", () => {
      it("throws an Error", () => {
        expect(() => withRecord(ledgerOf(record(V1)), record(V1))).toThrow(Error);
      });
    });
  });

  describe("withoutRecord", () => {
    describe("With forgotten false", () => {
      it("the record is gone from records and first in released, with endedAt now and forgotten false", () => {
        const r = record(V1);
        const older: ReleasedRecord = { record: record(V2), endedAt: T0, forgotten: true };
        const ledger: Ledger = { records: new Map([[V1, r]]), released: [older] };
        const after = withoutRecord(ledger, V1, T0 + 5, false);
        expect(after.records.has(V1)).toBe(false);
        expect(after.released).toEqual([{ record: r, endedAt: T0 + 5, forgotten: false }, older]);
      });
    });
    describe("With forgotten true", () => {
      it("the released entry has forgotten true", () => {
        const after = withoutRecord(ledgerOf(record(V1)), V1, T0, true);
        expect(after.released[0]?.forgotten).toBe(true);
      });
    });
    describe("With 50 released records already", () => {
      it("the oldest is dropped", () => {
        const released = Array.from({ length: 50 }, (_, i): ReleasedRecord => ({
          record: record(V2),
          endedAt: T0 - i,
          forgotten: false,
        }));
        const ledger: Ledger = { records: new Map([[V1, record(V1)]]), released };
        const after = withoutRecord(ledger, V1, T0 + 1, false);
        expect(after.released).toHaveLength(50);
        expect(after.released[0]?.record.valveId).toBe(V1);
        expect(after.released.at(-1)?.endedAt).toBe(T0 - 48);
      });
    });
    describe("For a valve with no record", () => {
      it("the ledger is returned unchanged", () => {
        const ledger = ledgerOf(record(V2));
        expect(withoutRecord(ledger, V1, T0, false)).toBe(ledger);
      });
    });
  });

  describe("memberships", () => {
    describe("For each row of the membership table", () => {
      const rows: readonly (readonly [
        string,
        ConfigState,
        StoredConfig | undefined,
        Ledger | undefined,
        readonly string[],
        Membership,
      ])[] = [
        ["ok, in a room, record", "ok", stored(), ledgerOf(record(V1)), [V1], "managed"],
        ["ok, in a room, no record", "ok", stored(), EMPTY_LEDGER, [V1], "pending"],
        ["ok, releasing only, record", "ok", stored([V1]), ledgerOf(record(V1)), [], "releasing"],
        ["ok, releasing only, no record", "ok", stored([V1]), EMPTY_LEDGER, [], "stray"],
        ["ok, neither, record", "ok", stored(), ledgerOf(record(V1)), [], "orphan"],
        ["ok, ledger unreadable, in a room", "ok", stored(), undefined, [V1], "frozen"],
        ["ok, ledger unreadable, releasing", "ok", stored([V1]), undefined, [], "frozen"],
        ["empty, record", "empty", undefined, ledgerOf(record(V1)), [], "frozen"],
        ["unreadable, record", "unreadable", undefined, ledgerOf(record(V1)), [], "frozen"],
      ];
      it.each(rows)(
        "returns that membership (%s)",
        (_, state, config, ledger, inRoom, expected) => {
          const result = memberships(state, config, ledger, roomsWith(inRoom), "live");
          expect(result).toEqual(new Map([[V1, expected]]));
        },
      );
    });
    describe("With a valve in a room and in releasing", () => {
      it("returns managed", () => {
        const result = memberships(
          "ok",
          stored([V1]),
          ledgerOf(record(V1)),
          roomsWith([V1]),
          "live",
        );
        expect(result.get(V1)).toBe("managed");
      });
    });
    describe("With state empty and no records", () => {
      it("returns an empty mapping", () => {
        expect(memberships("empty", undefined, EMPTY_LEDGER, [], "live").size).toBe(0);
      });
    });
    describe("With state ok, the ledger unreadable, and a valve in neither a room nor releasing", () => {
      it("the valve is not in the result", () => {
        const result = memberships("ok", stored(), undefined, roomsWith([V1]), "live");
        expect(result.has(V2)).toBe(false);
        expect(result.size).toBe(1);
      });
    });
    describe("With state unreadable and the ledger unreadable", () => {
      it("returns an empty mapping", () => {
        expect(memberships("unreadable", undefined, undefined, [], "live").size).toBe(0);
      });
    });
    describe("With state ok and stored undefined, and a ledger record", () => {
      it("returns frozen for that valve", () => {
        const result = memberships("ok", undefined, ledgerOf(record(V1)), [], "live");
        expect(result.get(V1)).toBe("frozen");
      });
    });
    describe("With rooms undefined and a ledger with two records", () => {
      it("both valves are frozen", () => {
        const ledger = ledgerOf(record(V1), record(V2));
        expect(memberships("ok", stored(), ledger, undefined, "unlinked")).toEqual(
          new Map([
            [V1, "frozen"],
            [V2, "frozen"],
          ]),
        );
      });
    });
    describe("With rooms holding a recorded valve", () => {
      it("it is managed", () => {
        const result = memberships("ok", stored(), ledgerOf(record(V1)), roomsWith([V1]), "live");
        expect(result.get(V1)).toBe("managed");
      });
    });
    describe("With a room holding a valve without a record", () => {
      it("it is pending", () => {
        const result = memberships("ok", stored(), EMPTY_LEDGER, roomsWith([V1]), "live");
        expect(result.get(V1)).toBe("pending");
      });
    });
    describe("With house frozen and a recorded valve that is in no room", () => {
      it("it is frozen and not orphan", () => {
        const ledger = ledgerOf(record(V1), record(V2));
        const result = memberships("ok", stored(), ledger, roomsWith([V2]), "frozen");
        expect(result.get(V1)).toBe("frozen");
        expect(result.get(V2)).toBe("managed");
      });
    });
    describe("With house frozen and a valve in releasing", () => {
      it("it is frozen", () => {
        const result = memberships("ok", stored([V1]), ledgerOf(record(V1)), [], "frozen");
        expect(result.get(V1)).toBe("frozen");
      });
    });
  });

  describe("ledgerFromRaw / ledgerToRaw", () => {
    describe("With any ledger, including 12-point days and unknown originals (fast-check)", () => {
      fcTest.prop([arbLedger])("ledgerFromRaw(ledgerToRaw(l)) equals l", (ledger) => {
        const raw: unknown = JSON.parse(JSON.stringify(ledgerToRaw(ledger)));
        expect(ledgerFromRaw(raw)).toEqual(ledger);
      });
    });
    describe("With a TRV-ZBT record holding active group 1 and an unknown sensor source", () => {
      it("the document holds active_group 1 and sensor_source null", () => {
        const r = record(V2, {
          profile: "sonoff_trv_zbt",
          originals: { active_group: 1, sensor_source: null },
        });
        const raw = ledgerToRaw(ledgerOf(r));
        expect(raw).toMatchObject({
          records: { [V2]: { originals: { active_group: 1, sensor_source: null } } },
        });
      });
    });
    describe("With originals system_mode heat, setpoint 17, frost_protection 7", () => {
      it("they round-trip", () => {
        const ledger = ledgerOf(
          record(V1, {
            originals: {
              sensor_source: "internal",
              frost_protection: 7,
              system_mode: "heat",
              setpoint: 17,
            },
          }),
        );
        const raw: unknown = JSON.parse(JSON.stringify(ledgerToRaw(ledger)));
        expect(ledgerFromRaw(raw)).toEqual(ledger);
      });
    });
    describe('With an open_window original "off"', () => {
      it("keeps it", () => {
        const ledger = ledgerOf(record(V1, { originals: { open_window: "off" } }));
        const raw: unknown = JSON.parse(JSON.stringify(ledgerToRaw(ledger)));
        expect(ledgerFromRaw(raw).records.get(V1)?.originals).toEqual({ open_window: "off" });
      });
    });
    describe("With an open_window original null", () => {
      it("keeps null", () => {
        const ledger = ledgerOf(record(V1, { originals: { open_window: null } }));
        const raw: unknown = JSON.parse(JSON.stringify(ledgerToRaw(ledger)));
        expect(ledgerFromRaw(raw).records.get(V1)?.originals).toEqual({ open_window: null });
      });
    });
    describe('With originals.child_lock "unlocked"', () => {
      it("reads it as unlocked and writes it back the same", () => {
        const ledger = ledgerOf(record(V1, { originals: { child_lock: "unlocked" } }));
        const raw: unknown = JSON.parse(JSON.stringify(ledgerToRaw(ledger)));
        expect(ledgerFromRaw(raw).records.get(V1)?.originals).toEqual({ child_lock: "unlocked" });
        expect(JSON.stringify(ledgerToRaw(ledgerFromRaw(raw)))).toBe(JSON.stringify(raw));
      });
    });
    describe("With a record without child_lock", () => {
      it("reads it as valid with no child_lock original", () => {
        const raw: unknown = JSON.parse(JSON.stringify(ledgerToRaw(ledgerOf(record(V1, {})))));
        expect(ledgerFromRaw(raw).records.get(V1)?.originals.child_lock).toBeUndefined();
      });
    });
    describe('With originals.child_lock "open"', () => {
      it("rejects the record", () => {
        const raw = aRawLedger();
        const records = raw.records as Record<string, Record<string, unknown>>;
        const bad = {
          ...raw,
          records: { [V1]: { ...records[V1], originals: { child_lock: "open" } } },
        };
        const error = thrown(() => ledgerFromRaw(bad));
        expect(error).toBeInstanceOf(LedgerError);
        expect((error as LedgerError).path).toBe(`records.${V1}.originals.child_lock`);
      });
    });
    describe("With an open_window original 3", () => {
      it("throws LedgerError", () => {
        const raw = aRawLedger();
        const records = raw.records as Record<string, Record<string, unknown>>;
        const bad = {
          ...raw,
          records: { [V1]: { ...records[V1], originals: { open_window: 3 } } },
        };
        const error = thrown(() => ledgerFromRaw(bad));
        expect(error).toBeInstanceOf(LedgerError);
        expect((error as LedgerError).path).toBe(`records.${V1}.originals.open_window`);
      });
    });
    describe("With a version 1 file without the new keys", () => {
      it("it loads and the record has no such originals", () => {
        const originals = ledgerFromRaw(aRawLedger()).records.get(V1)?.originals;
        expect(originals).toEqual({ sensor_source: "internal" });
      });
    });
    describe('With system_mode "cool" in a file', () => {
      it("throws LedgerError", () => {
        const raw = aRawLedger();
        const records = raw.records as Record<string, Record<string, unknown>>;
        const bad = {
          ...raw,
          records: { [V1]: { ...records[V1], originals: { system_mode: "cool" } } },
        };
        const error = thrown(() => ledgerFromRaw(bad));
        expect(error).toBeInstanceOf(LedgerError);
        expect((error as LedgerError).path).toBe(`records.${V1}.originals.system_mode`);
      });
    });
    describe("With a record", () => {
      it("adopted_at is ISO 8601 text in UTC with milliseconds", () => {
        const raw = ledgerToRaw(ledgerOf(record(V1, { adoptedAt: T0 + 7 })));
        expect(raw).toMatchObject({
          records: { [V1]: { adopted_at: "2026-11-14T09:30:00.007Z" } },
        });
      });
    });
    describe("With a document of the wrong shape", () => {
      fcTest.prop([fc.jsonValue()])("throws LedgerError, never another error", (raw) => {
        const error = thrown(() => ledgerFromRaw(raw));
        if (error !== undefined) expect(error).toBeInstanceOf(LedgerError);
      });
      it.each([
        ["not an object", 7, ""],
        ["a list", [], ""],
        ["records missing", { released: [] }, "records"],
        ["released not a list", { records: {}, released: {} }, "released"],
        ["an unknown top key", { ...aRawLedger(), extra: 1 }, "extra"],
        [
          "a record that is not an object",
          { records: { [V1]: "x" }, released: [] },
          `records.${V1}`,
        ],
        [
          "a released entry without valve_id",
          { records: {}, released: [{ profile: "p" }] },
          "released[0].valve_id",
        ],
      ])("throws LedgerError (%s)", (_, raw, path) => {
        const error = thrown(() => ledgerFromRaw(raw));
        expect(error).toBeInstanceOf(LedgerError);
        expect((error as LedgerError).path).toBe(path);
      });
    });
    describe("With an unknown setting key, a malformed day or a malformed instant", () => {
      const withRecordPart = (part: Record<string, unknown>): Record<string, unknown> => {
        const raw = aRawLedger();
        const records = raw.records as Record<string, Record<string, unknown>>;
        return { ...raw, records: { [V1]: { ...records[V1], ...part } } };
      };
      it.each([
        [
          "an unknown setting key",
          withRecordPart({ originals: { day_xyz: [] } }),
          `records.${V1}.originals.day_xyz`,
        ],
        [
          "a day that is not a list",
          withRecordPart({ originals: { day_mon: "00:00/17" } }),
          `records.${V1}.originals.day_mon`,
        ],
        [
          "a day pair with a bad time",
          withRecordPart({ originals: { day_mon: [["7:00", 17]] } }),
          `records.${V1}.originals.day_mon[0]`,
        ],
        [
          "a day pair with text",
          withRecordPart({ originals: { day_mon: [["07:00", "17"]] } }),
          `records.${V1}.originals.day_mon[0]`,
        ],
        [
          "a day pair of three",
          withRecordPart({ originals: { day_mon: [["07:00", 17, 1]] } }),
          `records.${V1}.originals.day_mon[0]`,
        ],
        [
          "a bad sensor source",
          withRecordPart({ originals: { sensor_source: "both" } }),
          `records.${V1}.originals.sensor_source`,
        ],
        [
          "a group that is text",
          withRecordPart({ originals: { active_group: "3" } }),
          `records.${V1}.originals.active_group`,
        ],
        [
          "an instant without ms",
          withRecordPart({ adopted_at: "2026-11-14T09:30:00Z" }),
          `records.${V1}.adopted_at`,
        ],
        [
          "an instant not in UTC",
          withRecordPart({ adopted_at: "2026-11-14T09:30:00.000+01:00" }),
          `records.${V1}.adopted_at`,
        ],
        [
          "an impossible instant",
          withRecordPart({ adopted_at: "2026-13-14T09:30:00.000Z" }),
          `records.${V1}.adopted_at`,
        ],
      ])("throws LedgerError (%s)", (_, raw, path) => {
        const error = thrown(() => ledgerFromRaw(raw));
        expect(error).toBeInstanceOf(LedgerError);
        expect((error as LedgerError).path).toBe(path);
      });
    });
    describe("With a value the reader would reject", () => {
      const sec = (text: string): ValveRecord["originals"] => ({
        day_mon: [{ time: Temporal.PlainTime.from(text), temperature: 17 }],
      });
      const released = (over: Partial<ReleasedRecord>): Ledger => ({
        records: new Map(),
        released: [{ record: record(V2), endedAt: T0, forgotten: false, ...over }],
      });
      it.each([
        ["a fractional group", ledgerOf(record(V1, { originals: { active_group: 1.5 } }))],
        [
          "a non-finite temperature",
          ledgerOf(
            record(V1, {
              originals: {
                day_mon: [{ time: Temporal.PlainTime.from("07:00"), temperature: Infinity }],
              },
            }),
          ),
        ],
        [
          "NaN as a temperature",
          ledgerOf(
            record(V1, {
              originals: {
                day_mon: [{ time: Temporal.PlainTime.from("07:00"), temperature: Number.NaN }],
              },
            }),
          ),
        ],
        ["a time with seconds", ledgerOf(record(V1, { originals: sec("07:00:30") }))],
        ["a fractional adoptedAt", ledgerOf(record(V1, { adoptedAt: T0 + 0.5 }))],
        ["a fractional endedAt", released({ endedAt: T0 + 0.5 })],
        [
          "a sensor source that is not internal or external",
          ledgerOf(record(V1, { originals: { sensor_source: "both" as "internal" } })),
        ],
        [
          "an unknown setting key",
          ledgerOf(
            record(V1, { originals: { day_xyz: 1 } as unknown as ValveRecord["originals"] }),
          ),
        ],
        [
          "a value of the wrong kind for its key",
          ledgerOf(record(V1, { originals: { active_group: "internal" } })),
        ],
      ])("throws a plain Error before anything is serialized (%s)", (_, ledger) => {
        const error = thrown(() => ledgerToRaw(ledger));
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(LedgerError);
        expect(error).not.toBeInstanceOf(RangeError);
      });
    });
  });

  describe("storedToRaw and storedFromRaw", () => {
    describe("For a stored config with a membership, two HA changes and an upgrade report", () => {
      it("storedFromRaw(storedToRaw(stored)) equals stored", () => {
        const value = aFullStored();
        const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
        expect(storedFromRaw(raw)).toEqual(value);
      });
    });
    describe("With an haChanges item without rule", () => {
      it("loads with rule undefined", () => {
        const raw = {
          ...aRawStored(),
          ha_changes: [
            {
              revision: 8,
              at: "2026-11-14T09:30:00.000Z",
              items: [{ kind: "schedule", area_id: "office" }],
            },
          ],
        };
        const item = storedFromRaw(raw).haChanges[0]?.items[0];
        expect(item?.rule).toBeUndefined();
      });
    });
    describe("With a season_off_setting item with setting action and value off", () => {
      const item: HaChangeItem = {
        kind: "season_off_setting",
        areaId: "office",
        entityId: undefined,
        scheduleId: undefined,
        rule: undefined,
        setting: "action",
        value: "off",
      };
      const value: StoredConfig = {
        ...aFullStored(),
        haChanges: [{ revision: 11, at: T0, items: [item] }],
      };
      const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
      it("storedToRaw writes setting and value", () => {
        const rawItem = (raw as { ha_changes: { items: Record<string, unknown>[] }[] })
          .ha_changes[0]?.items[0];
        expect(rawItem).toEqual({
          kind: "season_off_setting",
          area_id: "office",
          setting: "action",
          value: "off",
        });
      });
      it("round-trips through storedToRaw", () => {
        expect(storedFromRaw(raw)).toEqual(value);
      });
    });
    describe("With a house_mode_setting item with setting house_mode_change and value ignore", () => {
      const item: HaChangeItem = {
        kind: "house_mode_setting",
        areaId: "office",
        entityId: undefined,
        scheduleId: undefined,
        rule: undefined,
        setting: "house_mode_change",
        value: "ignore",
      };
      const value: StoredConfig = {
        ...aFullStored(),
        haChanges: [{ revision: 11, at: T0, items: [item] }],
      };
      const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
      it("storedToRaw writes setting and value", () => {
        const rawItem = (raw as { ha_changes: { items: Record<string, unknown>[] }[] })
          .ha_changes[0]?.items[0];
        expect(rawItem).toEqual({
          kind: "house_mode_setting",
          area_id: "office",
          setting: "house_mode_change",
          value: "ignore",
        });
      });
      it("round-trips through storedToRaw", () => {
        expect(storedFromRaw(raw)).toEqual(value);
      });
    });
    describe("With a stored config whose ha_changes hold a child_lock_setting change for a room and one for the house", () => {
      const item = (areaId: string | undefined, value: string): HaChangeItem => ({
        kind: "child_lock_setting",
        areaId,
        entityId: undefined,
        scheduleId: undefined,
        rule: undefined,
        setting: "child_lock",
        value,
      });
      const value: StoredConfig = {
        ...aFullStored(),
        haChanges: [
          { revision: 11, at: T0, items: [item("office", "always")] },
          { revision: 12, at: T0 + 1, items: [item(undefined, "when_away")] },
        ],
      };
      it("reads back equal to the stored config", () => {
        const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
        expect(storedFromRaw(raw)).toEqual(value);
      });
    });
    describe("With a window_setting item with setting temperature.end and value stopped_falling", () => {
      const item: HaChangeItem = {
        kind: "window_setting",
        areaId: "office",
        entityId: undefined,
        scheduleId: undefined,
        rule: undefined,
        setting: "temperature.end",
        value: "stopped_falling",
      };
      const value: StoredConfig = {
        ...aFullStored(),
        haChanges: [{ revision: 11, at: T0, items: [item] }],
      };
      const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
      it("storedToRaw writes setting and value", () => {
        const rawItem = (raw as { ha_changes: { items: Record<string, unknown>[] }[] })
          .ha_changes[0]?.items[0];
        expect(rawItem).toEqual({
          kind: "window_setting",
          area_id: "office",
          setting: "temperature.end",
          value: "stopped_falling",
        });
      });
      it("round-trips through storedToRaw", () => {
        expect(storedFromRaw(raw)).toEqual(value);
      });
    });
    describe("With an haChanges item without setting and value", () => {
      it("loads with both undefined", () => {
        const raw = {
          ...aRawStored(),
          ha_changes: [
            {
              revision: 8,
              at: "2026-11-14T09:30:00.000Z",
              items: [{ kind: "schedule", area_id: "office" }],
            },
          ],
        };
        const item = storedFromRaw(raw).haChanges[0]?.items[0];
        expect([item?.setting, item?.value]).toEqual([undefined, undefined]);
      });
    });
    describe("With an override_end item with rule manual", () => {
      it("round-trips through storedToRaw", () => {
        const item: HaChangeItem = {
          kind: "override_end",
          areaId: "office",
          entityId: undefined,
          scheduleId: undefined,
          rule: "manual",
          setting: undefined,
          value: undefined,
        };
        const value: StoredConfig = {
          ...aFullStored(),
          haChanges: [{ revision: 10, at: T0, items: [item] }],
        };
        const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
        expect(storedFromRaw(raw)).toEqual(value);
        expect(storedFromRaw(raw).haChanges[0]?.items[0]?.rule).toBe("manual");
      });
    });
    describe("With membership and upgrade undefined", () => {
      it("both keys are left out and read back undefined", () => {
        const value: StoredConfig = { ...aFullStored(), membership: undefined, upgrade: undefined };
        const raw = storedToRaw(value);
        expect(Object.keys(raw)).not.toContain("membership");
        expect(Object.keys(raw)).not.toContain("upgrade");
        const back = storedFromRaw(JSON.parse(JSON.stringify(raw)));
        expect([back.membership, back.upgrade]).toEqual([undefined, undefined]);
      });
    });
    describe('With sensor_import "pending", from a file of before the per-room import', () => {
      it("no area counts as imported", () => {
        expect(storedFromRaw({ ...aRawStored(), sensor_import: "pending" }).importedAreas).toEqual(
          [],
        );
      });
    });
    describe('With sensor_import "done", from a file of before the per-room import', () => {
      it("every area of the saved membership counts as imported, in ascending order", () => {
        const raw = {
          ...aRawStored(),
          membership: {
            rooms: {
              office: { name: "Office", valves: [V1] },
              attic: { name: "Attic", valves: [] },
            },
            ignored: ["garage"],
          },
          sensor_import: "done",
        };
        expect(storedFromRaw(raw).importedAreas).toEqual(["attic", "office"]);
      });
      it("without a saved membership, none counts", () => {
        expect(storedFromRaw({ ...aRawStored(), sensor_import: "done" }).importedAreas).toEqual([]);
      });
    });
    describe("With sensor_import a list holding an area twice, out of order", () => {
      it("importedAreas holds each once, ascending", () => {
        const raw = { ...aRawStored(), sensor_import: ["office", "attic", "office"] };
        expect(storedFromRaw(raw).importedAreas).toEqual(["attic", "office"]);
      });
    });
    describe('With sensor_import missing, "maybe" or a list holding a number', () => {
      it.each([
        ["missing", { ...aRawStored(), sensor_import: undefined }],
        ['"maybe"', { ...aRawStored(), sensor_import: "maybe" }],
        ["[1]", { ...aRawStored(), sensor_import: [1] }],
      ])("storedFromRaw throws (%s)", (_, raw) => {
        const paths = storedIssues(JSON.parse(JSON.stringify(raw))).map((issue) => issue.path);
        expect(paths.some((path) => path.startsWith("sensor_import"))).toBe(true);
      });
    });
    describe("With a membership room whose valves is not a list", () => {
      it("storedFromRaw throws", () => {
        const raw = {
          ...aRawStored(),
          membership: { rooms: { office: { name: "Office", valves: V1 } }, ignored: [] },
        };
        expect(storedIssues(raw)).toContainEqual(
          expect.objectContaining({ path: "membership.rooms.office.valves" }),
        );
      });
    });
    describe('With a document key "membership" inside config', () => {
      it("storedFromRaw throws (a caller cannot set it)", () => {
        const membership = { rooms: { office: { name: "Office", valves: [V1] } }, ignored: [] };
        const raw = { ...aRawStored(), config: { ...validRaw(), membership } };
        expect(storedIssues(raw)).toContainEqual(
          expect.objectContaining({ path: "config.membership", code: "key_unknown" }),
        );
      });
    });
    describe("With any stored config (fast-check)", () => {
      fcTest.prop([arbStored])("the round trip returns an equal value", (value) => {
        const raw: unknown = JSON.parse(JSON.stringify(storedToRaw(value)));
        expect(storedFromRaw(raw)).toEqual(value);
      });
    });
    describe("With an invalid config inside", () => {
      it("throws ConfigError", () => {
        const raw = { ...aRawStored(), config: { ...validRaw(), presets: { comfort: "warm" } } };
        const error = thrown(() => storedFromRaw(raw));
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).issues.map((i) => i.path)).toEqual([
          "config.presets.comfort",
        ]);
      });
    });
    describe("With a missing revision or a releasing entry that is not an instant", () => {
      it.each([
        ["a missing revision", { ...aRawStored(), revision: undefined }, "revision", "key_missing"],
        ["a revision that is text", { ...aRawStored(), revision: "7" }, "revision", "type_invalid"],
        [
          "a releasing entry that is not an instant",
          { ...aRawStored(), releasing: { [V1]: "yesterday" } },
          `releasing.${V1}`,
          "type_invalid",
        ],
        ["an unknown key", { ...aRawStored(), extra: 1 }, "extra", "key_unknown"],
      ])("throws ConfigError, never another error (%s)", (_, raw, path, code) => {
        const error = thrown(() => storedFromRaw(JSON.parse(JSON.stringify(raw))));
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).issues).toContainEqual(
          expect.objectContaining({ path, code }),
        );
      });
      fcTest.prop([fc.jsonValue()])(
        "throws ConfigError, never another error (any document)",
        (raw) => {
          const error = thrown(() => storedFromRaw(raw));
          if (error !== undefined) expect(error).toBeInstanceOf(ConfigError);
        },
      );
    });
  });

  describe("withoutUpgradeReport", () => {
    describe("With a report", () => {
      it("upgrade is undefined, the revision is unchanged, everything else is equal", () => {
        const value = aFullStored();
        expect(withoutUpgradeReport(value)).toEqual({ ...value, upgrade: undefined });
      });
    });
    describe("Without one", () => {
      it("returns the given value itself", () => {
        const value: StoredConfig = { ...aFullStored(), upgrade: undefined };
        expect(withoutUpgradeReport(value)).toBe(value);
      });
    });
  });
});

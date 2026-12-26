import { describe, expect, it } from "vitest";
import type { AreaMembership } from "./house.ts";
import { EMPTY_LEDGER, FRESH_STORED } from "./ledger.ts";
import type { Ledger, StoredConfig, ValveRecord } from "./ledger.ts";
import { restsOnConfig, restsOnLedger, settingsWritten } from "./unsaved.ts";

const A = "z2m:0xa1";
const B = "z2m:0xb2";

function record(valveId: string, originals: ValveRecord["originals"]): ValveRecord {
  return { valveId, profile: "sonoff_trvzb", adoptedAt: 0, originals };
}

function ledgerOf(...records: readonly ValveRecord[]): Ledger {
  return { ...EMPTY_LEDGER, records: new Map(records.map((r) => [r.valveId, r])) };
}

/** Each area's valves, by area id. */
function storedOf(
  areas: Readonly<Record<string, readonly string[]>>,
  releasing: Readonly<Record<string, number>> = {},
): StoredConfig {
  const membership: AreaMembership = {
    rooms: new Map(
      Object.entries(areas).map(([areaId, valveIds]) => [areaId, { name: areaId, valveIds }]),
    ),
    ignored: [],
  };
  return { ...FRESH_STORED, membership, releasing: new Map(Object.entries(releasing)) };
}

const HEAT = { system_mode: "heat", setpoint: 21 } as const;

describe("unsaved", () => {
  describe("restsOnLedger", () => {
    describe("With a new record", () => {
      it("names its valve, for every write", () => {
        const saved = ledgerOf(record(A, HEAT));
        const wanted = ledgerOf(record(A, HEAT), record(B, HEAT));
        expect(restsOnLedger(saved, wanted)).toEqual(new Map([[B, "all"]]));
      });

      it("names it also when no ledger was saved", () => {
        expect(restsOnLedger(undefined, ledgerOf(record(A, HEAT)))).toEqual(new Map([[A, "all"]]));
      });
    });

    describe("With a record that has one more original", () => {
      it("names its valve, for that setting only", () => {
        const saved = ledgerOf(record(A, HEAT), record(B, HEAT));
        const wanted = ledgerOf(record(A, { ...HEAT, child_lock: "unlocked" }), record(B, HEAT));
        expect(restsOnLedger(saved, wanted)).toEqual(new Map([[A, new Set(["child_lock"])]]));
      });
    });

    describe("With an original of null in the saved record", () => {
      it("names its valve when the wanted record has a value for it", () => {
        const saved = ledgerOf(record(A, { ...HEAT, child_lock: null }));
        const wanted = ledgerOf(record(A, { ...HEAT, child_lock: "unlocked" }));
        expect(restsOnLedger(saved, wanted)).toEqual(new Map([[A, new Set(["child_lock"])]]));
      });

      it("names none when the wanted record has null too", () => {
        const saved = ledgerOf(record(A, { ...HEAT, child_lock: null }));
        expect(restsOnLedger(saved, saved)).toEqual(new Map());
      });
    });

    describe("With a record that is gone, or the same", () => {
      it("names none", () => {
        const saved = ledgerOf(record(A, HEAT), record(B, { ...HEAT, child_lock: "locked" }));
        expect(restsOnLedger(saved, saved)).toEqual(new Map());
        expect(restsOnLedger(saved, ledgerOf(record(B, HEAT)))).toEqual(new Map());
      });
    });
  });

  describe("settingsWritten", () => {
    describe("With a publish", () => {
      it("names the settings it carries", () => {
        const values = { system_mode: "heat", setpoint: 21 } as const;
        expect(settingsWritten({ kind: "publish", valveId: A, values })).toEqual([
          "system_mode",
          "setpoint",
        ]);
        expect(settingsWritten({ kind: "publish", valveId: A, values: {} })).toEqual([]);
      });
    });

    describe("With a setpoint publish", () => {
      it("names the setpoint", () => {
        expect(settingsWritten({ kind: "publishSetpoint", valveId: A, celsius: 21 })).toEqual([
          "setpoint",
        ]);
      });
    });

    describe("With a push or an ask", () => {
      it("names none", () => {
        expect(settingsWritten({ kind: "pushTemperature", valveId: A, celsius: 19 })).toEqual([]);
        expect(settingsWritten({ kind: "refresh", valveId: A, days: true })).toEqual([]);
      });
    });
  });

  describe("restsOnConfig", () => {
    describe("With a valve that joins, moves to another room or is released", () => {
      it.each([
        ["joins", storedOf({ living: [A] }), storedOf({ living: [A, B] })],
        ["moves", storedOf({ living: [A, B] }), storedOf({ living: [A], hall: [B] })],
        ["is released", storedOf({ living: [A, B] }), storedOf({ living: [A] }, { [B]: 5 })],
        [
          "is released from no room",
          storedOf({ living: [A] }),
          storedOf({ living: [A] }, { [B]: 5 }),
        ],
        ["comes back", storedOf({ living: [A] }, { [B]: 5 }), storedOf({ living: [A, B] })],
      ])("names it (%s)", (_, saved, wanted) => {
        expect(restsOnConfig(saved, wanted)).toEqual(new Set([B]));
      });

      it("names it when no config or no membership was saved", () => {
        const wanted = storedOf({ living: [A] }, { [B]: 5 });
        expect(restsOnConfig(undefined, wanted)).toEqual(new Set([A, B]));
        expect(restsOnConfig(FRESH_STORED, wanted)).toEqual(new Set([A, B]));
      });
    });

    describe("With other valves", () => {
      it("does not", () => {
        const saved = storedOf({ living: [A] }, { [B]: 9 });
        const clamped = storedOf({ living: [A] }, { [B]: 5 });
        const wanted = { ...clamped, revision: 7, importedAreas: ["living"] };
        expect(restsOnConfig(saved, wanted)).toEqual(new Set());
      });
    });
  });
});

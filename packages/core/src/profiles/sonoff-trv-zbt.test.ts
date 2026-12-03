import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { START_TOKENS, newValveMemory } from "../memory.ts";
import { charge, chargeAsk, mayAsk, mayWrite } from "../pacing.ts";
import { points } from "../../test/builders.ts";
import { daysEqual } from "../schedule.ts";
import { decodeDay } from "./sonoff-codec.ts";
import { TRV_ZBT_BINDING as binding, TRV_ZBT_SPEC } from "./sonoff-trv-zbt.ts";
import type { Group } from "../settings.ts";
import type { ResolvedDay } from "../schedule.ts";

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`../../test/fixtures/z2m/${name}`, import.meta.url);
  return (JSON.parse(readFileSync(url, "utf8")) as { payload: Record<string, unknown> }).payload;
}

const DAY: ResolvedDay = decodeDay("00:00/16 06:00/19 22:00/16") ?? [];

describe("TRV-ZBT binding", () => {
  describe("decode", () => {
    describe('With schedule_group_to_edit "3" and seven days', () => {
      const decoded = binding.decode(fixture("trv_zbt_state_group3_days.json"));
      it("yields the seven days", () => {
        expect(Object.keys(decoded.values).filter((k) => k.startsWith("day_"))).toEqual([
          "day_mon",
          "day_tue",
          "day_wed",
          "day_thu",
          "day_fri",
          "day_sat",
          "day_sun",
        ]);
        const sunday = decoded.values.day_sun;
        expect(Array.isArray(sunday)).toBe(true);
        const day = Array.isArray(sunday) ? sunday : [];
        expect(daysEqual(day, points("00:00/16 06:00/19 09:00/16 15:33/18"))).toBe(true);
      });
      it("sets groupDays", () => {
        expect(decoded.groupDays).toBe(true);
        expect(decoded.readings.editGroup).toBe(3);
      });
    });
    describe('With schedule_group_to_edit "1" and seven days', () => {
      it("leaves every day out", () => {
        const fresh = binding.decode(fixture("trv_zbt_state_group1.json"));
        const stale = binding.decode({
          ...fixture("trv_zbt_state_group3_days.json"),
          schedule_group_to_edit: "1",
        });
        for (const decoded of [fresh, stale]) {
          expect(Object.keys(decoded.values).filter((k) => k.startsWith("day_"))).toEqual([]);
          expect(decoded.groupDays).toBe(false);
          expect(decoded.readings.editGroup).toBe(1);
        }
      });
    });
    describe("With no schedule_group_to_edit and a day", () => {
      it("leaves the day out", () => {
        const decoded = binding.decode({ weekly_schedule_monday: "00:00/16 06:00/19" });
        expect(decoded.values).toEqual({});
        expect(decoded.groupDays).toBe(false);
        expect(decoded.readings.editGroup).toBeUndefined();
      });
    });
    describe("With the active group present", () => {
      it("active_group holds it", () => {
        expect(binding.decode(fixture("trv_zbt_state_group3.json")).values.active_group).toBe(1);
        expect(binding.decode({ schedule_active_group: "3" }).values.active_group).toBe(3);
        expect(binding.decode({ schedule_active_group: "x" }).values.active_group).toBeNull();
      });
    });
  });
  describe("encode", () => {
    describe("With any day", () => {
      it("the message carries the group to edit set to 3 and 12-entry day texts", () => {
        const message = binding.encode({ day_mon: DAY, day_tue: DAY });
        expect(message.schedule_group_to_edit).toBe("3");
        expect(Object.keys(message)[0]).toBe("schedule_group_to_edit");
        for (const [key, text] of Object.entries(message))
          if (key.startsWith("weekly_schedule_")) expect(String(text).split(" ")).toHaveLength(12);
        expect(Object.keys(message).filter((k) => k.startsWith("weekly_schedule_"))).toHaveLength(
          2,
        );
      });
    });
    describe("With days and active_group 3 together", () => {
      it("carries the group to edit first, then the days, then the active group, exactly", () => {
        const message = binding.encode({ day_mon: DAY, active_group: 3 });
        expect(Object.entries(message)).toEqual([
          ["schedule_group_to_edit", "3"],
          ["weekly_schedule_monday", `00:00/16 06:00/19 22:00/16${" 22:00/16".repeat(9)}`],
          ["schedule_active_group", "3"],
        ]);
      });
    });
    describe("With an active_group outside 1-3 or an unknown sensor source", () => {
      it("throws RangeError", () => {
        expect(() => binding.encode({ active_group: 4 })).toThrow(RangeError);
        expect(() => binding.encode({ sensor_source: "bogus" as "internal" })).toThrow(RangeError);
      });
    });
    describe("With active_group 3 alone", () => {
      it("the message carries the active group and no group to edit", () => {
        expect(binding.encode({ active_group: 3 })).toEqual({ schedule_active_group: "3" });
      });
    });
    describe("With no values", () => {
      it("writes schedule_group_to_edit 3 alone", () => {
        expect(binding.encode({})).toEqual({ schedule_group_to_edit: "3" });
      });
    });
    describe("With active_group 1 (a release)", () => {
      it("the message carries active group 1 and no days", () => {
        const message = binding.encode({ active_group: 1 });
        expect(message).toEqual({ schedule_active_group: "1" });
      });
    });
  });
  describe("encodeRefresh", () => {
    describe("With days", () => {
      it("asks schedule_group_to_edit and weekly_schedule_monday with the readable keys", () => {
        expect(binding.encodeRefresh(true)).toEqual({
          schedule_active_group: "",
          temperature_sensor_select: "",
          system_mode: "",
          occupied_heating_setpoint: "",
          frost_protection_temperature: "",
          open_window: "",
          child_lock: "",
          schedule_group_to_edit: "",
          weekly_schedule_monday: "",
        });
      });
    });
    describe("Without days", () => {
      it("asks no day", () => {
        expect(binding.encodeRefresh(false)).toEqual({
          schedule_active_group: "",
          temperature_sensor_select: "",
          system_mode: "",
          occupied_heating_setpoint: "",
          frost_protection_temperature: "",
          open_window: "",
          child_lock: "",
        });
      });
    });
  });
  describe("write budget", () => {
    describe("With the real TRV-ZBT spec, a valve that never answers and never takes a write, second by second for 24 h from a new memory", () => {
      const seconds = Array.from({ length: 86_401 }, (_, s) => s);
      const T0 = 1_700_000_000_000;
      let asks = 0;
      const writes: Partial<Record<Group, number>> = {};
      beforeAll(() => {
        let vm = newValveMemory(TRV_ZBT_SPEC, T0);
        for (const s of seconds) {
          const now = T0 + s * 1000;
          if (mayAsk(vm, now)) {
            vm = chargeAsk(vm, TRV_ZBT_SPEC, now);
            asks += 1;
          }
          for (const gs of TRV_ZBT_SPEC.groups) {
            if (mayWrite(vm, gs.group, now)) {
              vm = charge(vm, gs.group, now, vm.groups[gs.group]?.mark !== undefined);
              writes[gs.group] = (writes[gs.group] ?? 0) + 1;
            }
          }
        }
      });
      it("at most START_TOKENS + 48 asks and writes together", () => {
        const total = asks + Object.values(writes).reduce((a, b) => a + b, 0);
        expect(total).toBeLessThanOrEqual(START_TOKENS + 48);
      });
      it("at most 7 writes per group and 7 asks", () => {
        for (const gs of TRV_ZBT_SPEC.groups) expect(writes[gs.group] ?? 0).toBeLessThanOrEqual(7);
        expect(asks).toBeLessThanOrEqual(7);
      });
    });
  });
});

describe("TRV_ZBT_SPEC", () => {
  describe("groups", () => {
    describe("For the child_lock group", () => {
      it("is acked, readable, not captured, last in the write order", () => {
        expect(TRV_ZBT_SPEC.groups.at(-1)).toMatchObject({
          group: "child_lock",
          evidence: "acked",
          capture: false,
          readable: true,
        });
      });
      it("has maxAgeMs undefined", () => {
        expect(TRV_ZBT_SPEC.groups.at(-1)?.maxAgeMs).toBeUndefined();
      });
    });
    describe("For the schedule group", () => {
      it("lists it as acked, readable, not captured", () => {
        expect(TRV_ZBT_SPEC.groups.find((g) => g.group === "schedule")).toEqual({
          group: "schedule",
          evidence: "acked",
          maxAgeMs: 24 * 60 * 60 * 1000,
          capture: false,
          readable: true,
          atomic: false,
        });
      });
    });
  });
});

import { describe, expect, it } from "vitest";
import { orderEffects } from "./effects.ts";
import type { EffectParts } from "./effects.ts";
import type { Effect } from "./world.ts";
import { EMPTY_LEDGER } from "../ledger.ts";
import { EMPTY_THERMOSTAT_STATE } from "../thermostat.ts";

const SAVE_LEDGER: Effect = { kind: "saveLedger", ledger: EMPTY_LEDGER };
const COPY_ORIGINALS: Effect = { kind: "writeOriginalsCopy", ledger: EMPTY_LEDGER };
const SAVE_STATE: Effect = { kind: "saveThermostats", state: EMPTY_THERMOSTAT_STATE };
const MODE_WRITE: Effect = { kind: "publish", valveId: "v1", values: { system_mode: "heat" } };
const SETPOINT_WRITE: Effect = { kind: "publish", valveId: "v2", values: { setpoint: 21 } };
const FROST_WRITE: Effect = { kind: "publish", valveId: "v1", values: { frost_protection: 7 } };
const REFRESH: Effect = { kind: "refresh", valveId: "v2", days: false };
const PUSH: Effect = { kind: "pushTemperature", valveId: "v3", celsius: 20.5 };
const PUBLISH_SETPOINT: Effect = { kind: "publishSetpoint", valveId: "v4", celsius: 19 };
const WINDOW_OPEN: Effect = { kind: "notifyWindowOpen", roomId: "kitchen" };
const AWAY: Effect = { kind: "notifyAway" };
const HEAT_ON: Effect = {
  kind: "setHeatOutput",
  networkId: "boiler",
  entity: "switch.boiler",
  on: true,
  heat: true,
};
const PROBLEM_DISMISS: Effect = { kind: "noticeDismiss", id: "link_down:mqtt" };

const NO_PARTS: EffectParts = {
  saves: [],
  valve: [],
  state: [],
  notices: [],
  heat: [],
  problemNotices: [],
};

describe("effects", () => {
  describe("orderEffects", () => {
    describe("With every part non-empty", () => {
      it("returns saves, then valve effects that are not thermostat writes, then the state save, then window and Away notices, then heat output commands, then problem notices, then thermostat writes", () => {
        const ordered = orderEffects({
          saves: [SAVE_LEDGER, COPY_ORIGINALS],
          valve: [MODE_WRITE, REFRESH],
          state: [SAVE_STATE],
          notices: [WINDOW_OPEN, AWAY],
          heat: [HEAT_ON],
          problemNotices: [PROBLEM_DISMISS],
        });
        expect(ordered).toEqual([
          SAVE_LEDGER,
          COPY_ORIGINALS,
          REFRESH,
          SAVE_STATE,
          WINDOW_OPEN,
          AWAY,
          HEAT_ON,
          PROBLEM_DISMISS,
          MODE_WRITE,
        ]);
      });
    });

    describe("With valve effects mixing publish, refresh, pushTemperature and publishSetpoint", () => {
      it("keeps the non-thermostat ones before the state save and the thermostat writes after everything else, each in its given order", () => {
        const ordered = orderEffects({
          ...NO_PARTS,
          valve: [SETPOINT_WRITE, PUSH, MODE_WRITE, FROST_WRITE, PUBLISH_SETPOINT, REFRESH],
          state: [SAVE_STATE],
          problemNotices: [PROBLEM_DISMISS],
        });
        expect(ordered).toEqual([
          PUSH,
          FROST_WRITE,
          PUBLISH_SETPOINT,
          REFRESH,
          SAVE_STATE,
          PROBLEM_DISMISS,
          SETPOINT_WRITE,
          MODE_WRITE,
        ]);
      });
    });

    describe("With no state save", () => {
      it("puts the window and Away notices right after the non-thermostat valve effects", () => {
        const ordered = orderEffects({
          ...NO_PARTS,
          valve: [MODE_WRITE, REFRESH],
          notices: [WINDOW_OPEN, AWAY],
        });
        expect(ordered).toEqual([REFRESH, WINDOW_OPEN, AWAY, MODE_WRITE]);
      });
    });

    describe("With every part empty", () => {
      it("returns an empty list", () => {
        expect(orderEffects(NO_PARTS)).toEqual([]);
      });
    });
  });
});

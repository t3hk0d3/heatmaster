import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { configToRaw, resolveRooms } from "../../src/index.ts";
import { HOUR_MS, MINUTE_MS, createSimDriver, inSyncValve, recordedLedger } from "./driver.ts";
import {
  ROOM_NAMES,
  TRACKER_REFS,
  VALVE_IDS,
  modelConfig,
  modelMembership,
  sensorOf,
} from "./faults.ts";
import { SEED, NUM_RUNS, SLOW_MS } from "./properties.ts";
import type { Placement, RoomName, Variant } from "./faults.ts";
import type { SimDriver } from "./driver.ts";

// Preview ------------------------------------------------------------------------------------------

/**
 * A config change; with `overridden`, room `a` (the TRVZB's) was overridden at 22 until cancelled
 * through the API and its valves settled in `heat`, so that a change that moves a valve in or out
 * of it plans mode writes (a take-over); `frost` is the house frost preset, for frost writes. A
 * person's change at a valve is adopted (Task 6), so it no longer makes Heatmaster plan writes.
 */
type Change = Readonly<{
  placement: Placement;
  schedules: Readonly<{ default: Variant; alt: Variant }>;
  comfort: number;
  frost: number;
  overridden: boolean;
}>;

const changeArbitrary: fc.Arbitrary<Change> = fc.record({
  placement: fc.tuple(
    fc.constantFrom<RoomName | null>("a", "b", "c", null),
    fc.constantFrom<RoomName | null>("a", "b", "c", null),
  ),
  schedules: fc.record({
    default: fc.constantFrom<Variant>(0, 1, 2),
    alt: fc.constantFrom<Variant>(0, 1, 2),
  }),
  comfort: fc.integer({ min: 36, max: 48 }).map((n) => n / 2),
  frost: fc.integer({ min: 8, max: 34 }).map((n) => n / 2),
  overridden: fc.boolean(),
});

/** Steps until no valve is written to for 30 min, or 6 h passed. */
function untilQuiet(sim: SimDriver): void {
  let quiet = 0;
  let logged = sim.log().length;
  const start = sim.elapsed();
  while (quiet < 30 * MINUTE_MS && sim.elapsed() - start < 6 * HOUR_MS) {
    sim.step(30 * 1000);
    const writes = sim
      .log()
      .slice(logged)
      .filter((e) => e.effect.kind === "publish").length;
    logged = sim.log().length;
    quiet = writes > 0 ? 0 : quiet + 30 * 1000;
  }
}

function settledSystem(): SimDriver {
  const config = modelConfig({ default: 0, alt: 1 }, false);
  const membership = modelMembership(["a", "b"]);
  const rooms = resolveRooms(config, membership).rooms;
  const sim = createSimDriver({
    config,
    membership,
    ledger: recordedLedger([
      { valveId: VALVE_IDS[0], model: "trvzb" },
      { valveId: VALVE_IDS[1], model: "trv_zbt" },
    ]),
    valves: [
      { ...inSyncValve(config, rooms, "a", VALVE_IDS[0], "trvzb"), selfReports: true },
      { ...inSyncValve(config, rooms, "b", VALVE_IDS[1], "trv_zbt"), selfReports: true },
    ],
    sensors: ROOM_NAMES.filter((n) => n !== "c").map((n) => ({ ref: sensorOf(n), value: 20 })),
    trackers: new Map(TRACKER_REFS.map((ref) => [ref, "home"])),
  });
  // Until no valve is written to for 30 min.
  let quiet = 0;
  let logged = 0;
  while (quiet < 30 * MINUTE_MS && sim.elapsed() < 6 * HOUR_MS) {
    sim.step(30 * 1000);
    const writes = sim
      .log()
      .slice(logged)
      .filter((e) => e.effect.kind === "publish").length;
    logged = sim.log().length;
    quiet = writes > 0 ? 0 : quiet + 30 * 1000;
  }
  return sim;
}

function previewHolds(change: Change): void {
  const sim = settledSystem();
  const base = modelConfig(change.schedules, false);
  const config = {
    ...base,
    presets: { ...base.presets, comfort: change.comfort, frost: change.frost },
  };
  if (change.overridden) {
    const end = { rule: "manual", durationMs: undefined, until: undefined } as const;
    sim.command("a", { kind: "set_target", celsius: 22, end });
    untilQuiet(sim);
  }
  const before = sim.log().length;
  // The devices move in Home Assistant; the change's preview reconciles over the new house, so
  // it sees the valves the next tick releases.
  sim.setMembership(modelMembership(change.placement));
  const result = sim.planChange(configToRaw(config));
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const planned = new Map<string, unknown[]>();
  for (const write of result.plan.writes) {
    planned.set(write.valveId, [...(planned.get(write.valveId) ?? []), write.values]);
  }
  let quiet = 0;
  const start = sim.elapsed();
  while (quiet < 30 * MINUTE_MS && sim.elapsed() - start < 12 * HOUR_MS) {
    const logged = sim.log().length;
    sim.step(30 * 1000);
    const writes = sim
      .log()
      .slice(logged)
      .filter((e) => e.effect.kind === "publish").length;
    quiet = writes > 0 ? 0 : quiet + 30 * 1000;
  }
  const received = new Map<string, unknown[]>();
  for (const { effect } of sim.log().slice(before)) {
    if (effect.kind !== "publish") continue;
    received.set(effect.valveId, [...(received.get(effect.valveId) ?? []), effect.values]);
  }
  for (const valveId of VALVE_IDS) {
    expect(received.get(valveId) ?? [], valveId).toEqual(planned.get(valveId) ?? []);
  }
}

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("preview", () => {
    describe("Starting from a settled system, with a valid config change and no faults", () => {
      it(
        "previewHolds: the publishes the valves receive until 30 min pass without one, mode and frost writes included, are exactly the change's planned writes, in order per valve",
        () => {
          fc.assert(fc.property(changeArbitrary, previewHolds), { seed: SEED, numRuns: NUM_RUNS });
        },
        SLOW_MS,
      );
    });
  });
});

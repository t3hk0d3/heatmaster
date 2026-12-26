import type { RoomView, StateView, ThermostatView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { houseView, roomView, seasonView, stateView, unassignedView } from "../../test/builders.ts";
import { hasArrived } from "./arrived.ts";
import type { Saved } from "./saved-text.ts";

const NOW = Date.UTC(2026, 11, 26, 12);
const HOUR = 60 * 60 * 1000;

const withRoom = (over: Partial<RoomView>): StateView =>
  stateView({ rooms: [roomView({ roomId: "living", ...over })] });
const thermostat = (over: Partial<ThermostatView>): StateView =>
  withRoom({
    thermostat: { kind: "override", target: 21, rule: "next_change", since: NOW, ...over },
  });
const house = (over: Parameters<typeof houseView>[0]): StateView =>
  stateView({ houseMode: houseView(over) });

const onSchedule = withRoom({});

describe("hasArrived", () => {
  const override = (request: Extract<Saved, { kind: "override" }>["request"]): Saved => ({
    kind: "override",
    roomId: "living",
    request,
  });
  const next = override({ target: 21, end: { rule: "next_change" } });
  const twoHours = override({ target: 21, end: { rule: "timer", durationMs: 2 * HOUR } });
  const at = override({
    target: 21,
    end: { rule: "timer", until: new Date(NOW + HOUR).toISOString() },
  });
  const boost = override({ preset: "boost" });
  const off: Saved = { kind: "off", roomId: "living", request: {} };
  const range = {
    from: new Date(NOW + 24 * HOUR).toISOString(),
    until: new Date(NOW + 48 * HOUR).toISOString(),
  };
  const planned = { from: NOW + 24 * HOUR, until: NOW + 48 * HOUR };
  const always: Saved = {
    kind: "room_choice",
    roomId: "living",
    choice: { kind: "child_lock", policy: "always" },
  };

  it.each<readonly [string, Saved, StateView]>([
    ["a temperature until the next change", next, thermostat({})],
    ["a temperature for two hours", twoHours, thermostat({ rule: "timer", endsAt: NOW + HOUR })],
    ["a temperature until a time", at, thermostat({ rule: "timer", endsAt: NOW + HOUR })],
    ["a preset with its own end", boost, thermostat({ preset: "boost", rule: "timer" })],
    ["a room turned off", off, thermostat({ kind: "off" })],
    [
      "a house mode",
      { kind: "house_mode", mode: "away", until: "cleared" },
      house({ mode: "away", forced: true, forcedRule: "cleared", reason: "forced" }),
    ],
    ["a vacation", { kind: "vacation", ...range }, house({ planned })],
    [
      "a season",
      { kind: "season", season: "summer" },
      stateView({ season: seasonView({ season: "summer", forced: true }) }),
    ],
    ["a room's child lock", always, withRoom({ childLock: "always", childLockSetting: "always" })],
    [
      "the house's child lock",
      { kind: "house_child_lock", policy: "always" },
      stateView({ childLock: "always" }),
    ],
  ])("is true of %s that the state shows", (_, change, state) => {
    expect(hasArrived(change, onSchedule, { state, nowMs: NOW })).toBe(true);
  });

  it.each<readonly [string, Saved, StateView, StateView]>([
    [
      "a room back on its schedule",
      { kind: "resume", roomId: "living" },
      thermostat({}),
      onSchedule,
    ],
    [
      "Auto for the house",
      { kind: "house_mode", mode: "auto" },
      house({ forced: true }),
      house({}),
    ],
    [
      "Auto for the season",
      { kind: "season", season: "auto" },
      stateView({ season: seasonView({ forced: true }) }),
      stateView({ season: seasonView() }),
    ],
    ["cleared dates", { kind: "vacation_cleared" }, house({ planned }), house({})],
  ])("is true of %s", (_, change, before, state) => {
    expect(hasArrived(change, before, { state, nowMs: NOW })).toBe(true);
  });

  it.each<readonly [string, Saved, StateView]>([
    ["another temperature", next, thermostat({ target: 20 })],
    ["the temperature of a preset", next, thermostat({ preset: "comfort" })],
    ["another end", next, thermostat({ rule: "manual" })],
    ["another time", at, thermostat({ rule: "timer", endsAt: NOW + 2 * HOUR })],
    ["another preset", boost, thermostat({ preset: "eco", rule: "timer" })],
    ["the room gone", next, stateView()],
    ["a temperature instead of off", off, thermostat({})],
    [
      "another end of the mode",
      { kind: "house_mode", mode: "away", until: "cleared" },
      house({ mode: "away", forced: true, forcedRule: "change", reason: "forced" }),
    ],
    [
      "the mode, but not set by hand",
      { kind: "house_mode", mode: "away", until: "cleared" },
      house({ mode: "away" }),
    ],
    [
      "a pause near home",
      { kind: "house_mode", mode: "home", until: "cleared" },
      house({ mode: "home", forced: true, forcedRule: "cleared", reason: "near_home" }),
    ],
    [
      "other dates",
      { kind: "vacation", ...range },
      house({ planned: { ...planned, until: planned.until + HOUR } }),
    ],
    [
      "the season by its dates",
      { kind: "season", season: "winter" },
      stateView({ season: seasonView() }),
    ],
    ["the house's child lock only", always, withRoom({ childLock: "always" })],
    ["no season known", { kind: "season", season: "auto" }, stateView()],
    ["no house mode known", { kind: "vacation_cleared" }, stateView()],
    [
      "a new room, which has a rule of its own",
      { kind: "add_valve", roomId: "living", valveId: "z2m:0x01" },
      stateView({ unassigned: [unassignedView()] }),
    ],
  ])("is false with %s", (_, change, state) => {
    expect(hasArrived(change, onSchedule, { state, nowMs: NOW })).toBe(false);
  });

  it.each([
    ["for two hours", twoHours, "timer"],
    ["of a preset with its own end", boost, "timer"],
  ] as const)(
    "is false while the state shows only an earlier change %s, whose end is another",
    (_, change, rule) => {
      const preset = change === boost ? { preset: "boost" as const } : {};
      const earlier = thermostat({ rule, endsAt: NOW + HOUR, since: NOW - HOUR, ...preset });
      expect(hasArrived(change, earlier, { state: earlier, nowMs: NOW })).toBe(false);
      const later = thermostat({ rule, endsAt: NOW + 2 * HOUR, since: NOW, ...preset });
      expect(hasArrived(change, earlier, { state: later, nowMs: NOW })).toBe(true);
    },
  );
});

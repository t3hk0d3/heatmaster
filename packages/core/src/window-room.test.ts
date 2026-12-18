import { describe, expect, it } from "vitest";
import { BUILDER_NOW } from "../test/builders.ts";
import { DEFAULT_SEASON_OFF, DEFAULT_SETTINGS, DEFAULT_WINDOW_SETTINGS } from "./model.ts";
import type { ContactRef, Room } from "./model.ts";
import type { ContactReading } from "./window.ts";
import { windowSense, windowWatched } from "./window-room.ts";

const NOW_MS = BUILDER_NOW.epochMilliseconds;
const WINDOW = "ha:binary_sensor.window";
const DOOR = "ha:binary_sensor.door";

const BASE_ROOM: Room = {
  id: "living",
  name: "Living room",
  scheduleId: "main",
  valves: [],
  sensors: [],
  presets: { comfort: undefined, eco: undefined, frost: undefined, boost: undefined },
  overrideEnd: DEFAULT_SETTINGS.overrideEnd,
  overrideDurationMs: DEFAULT_SETTINGS.overrideDurationMs,
  contacts: [],
  window: DEFAULT_WINDOW_SETTINGS,
  seasonOff: DEFAULT_SEASON_OFF,
  houseModeChange: DEFAULT_SETTINGS.houseModeChange,
  childLock: DEFAULT_SETTINGS.childLock,
  childLockSource: "house",
  heatNetwork: undefined,
  heatRequest: "count",
  limits: undefined,
  overrideMaxMs: undefined,
  houseModes: "follow",
};

function roomWith(contacts: readonly ContactRef[], temperatureEnabled = false): Room {
  return {
    ...BASE_ROOM,
    contacts,
    sensors: [],
    window: {
      ...DEFAULT_WINDOW_SETTINGS,
      enabled: true,
      temperature: { ...DEFAULT_WINDOW_SETTINGS.temperature, enabled: temperatureEnabled },
    },
  };
}

/** A contact that has shown `open` for long enough to pass any debounce. */
function shown(open: boolean): ContactReading {
  const at = NOW_MS - 60 * 60 * 1000;
  return { open, changedAt: at, lastOpen: open, lastAt: at };
}

const NO_TRAILS = new Map();

describe("window-room", () => {
  describe("windowWatched", () => {
    describe("With only inner_door contacts and temperature detection off", () => {
      it("is false", () => {
        expect(windowWatched(roomWith([{ ref: DOOR, role: "inner_door" }]))).toBe(false);
      });
    });

    describe("With a window contact", () => {
      it("is true", () => {
        expect(windowWatched(roomWith([{ ref: WINDOW, role: "window" }]))).toBe(true);
      });
    });
  });

  describe("windowSense", () => {
    const room = roomWith([
      { ref: DOOR, role: "inner_door" },
      { ref: WINDOW, role: "window" },
    ]);

    describe("With an open inner_door contact and a closed window contact", () => {
      const sense = windowSense(
        room,
        undefined,
        new Map([
          [DOOR, shown(true)],
          [WINDOW, shown(false)],
        ]),
        NO_TRAILS,
        false,
        NOW_MS,
      );
      it("gives a closed contact verdict", () => {
        expect(sense.contacts?.state).toBe("closed");
      });
    });

    describe("With an open window contact", () => {
      const sense = windowSense(
        room,
        undefined,
        new Map([
          [DOOR, shown(true)],
          [WINDOW, shown(true)],
        ]),
        NO_TRAILS,
        false,
        NOW_MS,
      );
      it("gives an open verdict naming only that contact", () => {
        expect(sense.contacts?.state).toBe("open");
        expect(sense.contacts?.open).toEqual([WINDOW]);
      });
    });
  });
});

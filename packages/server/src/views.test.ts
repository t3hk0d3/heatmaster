import {
  DEFAULT_SEASON_OFF,
  DEFAULT_WINDOW_SETTINGS,
  EMPTY_CONFIG,
  FRESH_STORED,
  capture,
  findProfile,
  problemZoneMissing,
  scheduleToRaw,
  seasonsAndModesToRaw,
  validateConfig,
} from "@heatmaster/core";
import type {
  ChangePlan,
  DeviceState,
  HouseStatus,
  Language,
  PlannedWrite,
  HeatNetworkStatus,
  Problem,
  ProblemKind,
  RawSchedule,
  RoomView,
  SeasonStatus,
  StateView,
  ValveStatus,
  ValveView,
} from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import type {
  ContactSnapshot,
  DeviceSnapshot,
  RoomSnapshot,
  RoomStatusSnapshot,
  SensorSnapshot,
  Snapshot,
} from "./runtime.ts";
import { TEXTS } from "./texts/texts.ts";
import { noticeText, planView, stateView } from "./views.ts";

const A = "z2m:0xa1";
const B = "z2m:0xb2";
const C = "z2m:0xc3";
const HOUR_MS = 60 * 60 * 1000;

function device(id: string, over: Partial<DeviceSnapshot> = {}): DeviceSnapshot {
  return {
    deviceId: id,
    transport: "z2m",
    name: `valve ${id.slice(4)}`,
    modelId: "TRVZB",
    manufacturer: "SONOFF",
    firmware: "1.0",
    supported: true,
    membership: undefined,
    liveness: "live",
    observed: true,
    heardAt: 1000,
    sensorSource: undefined,
    ...over,
  };
}

function valveStatus(id: string, over: Partial<ValveStatus> = {}): ValveStatus {
  return {
    valveId: id,
    name: `valve ${id.slice(4)}`,
    membership: "managed",
    liveness: "live",
    mode: "auto",
    setpoint: 20,
    target: 21,
    running: true,
    sync: "in_sync",
    syncReason: undefined,
    battery: 88,
    childLock: undefined,
    heatNetwork: undefined,
    heatNetworkSource: undefined,
    ...over,
  };
}

function status(
  roomId: string,
  valves: readonly ValveStatus[],
  over: Partial<RoomStatusSnapshot> = {},
) {
  return {
    roomId,
    currentTemperature: 19.5,
    target: 21,
    nextChangeAt: Date.UTC(2026, 10, 16, 18, 0, 0),
    nextTarget: 17,
    mode: "auto",
    heating: true,
    sync: "in_sync",
    degraded: false,
    thermostat: { kind: "schedule" },
    limits: { min: 4, max: 35 },
    overrideEnd: "next_change",
    overrideDurationMs: 2 * 60 * 60 * 1000,
    window: undefined,
    season: undefined,
    house: undefined,
    childLock: "off",
    childLockSource: "house",
    valves,
    heatRequest: undefined,
    usedSensors: [],
    ...over,
  } satisfies RoomStatusSnapshot;
}

function room(roomId: string, over: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    roomId,
    name: `Room ${roomId}`,
    managed: true,
    scheduleId: undefined,
    scheduleName: undefined,
    valveIds: [],
    sensors: [],
    contacts: [],
    limits: undefined,
    overrideMaxMs: undefined,
    houseModes: undefined,
    nextChangeEndAt: undefined,
    window: undefined,
    seasonOff: undefined,
    houseModeChange: undefined,
    childLockSetting: undefined,
    presets: undefined,
    presetTargets: undefined,
    status: undefined,
    ...over,
  };
}

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    revision: 3,
    configState: "ok",
    house: "live",
    houseFrozenReason: undefined,
    ledgerReadable: true,
    originalsCopyRecords: 0,
    held: false,
    language: "ru",
    timeZone: "Europe/Amsterdam",
    tickedAt: 1,
    rooms: [],
    unusedEntries: [],
    haChanges: [],
    problems: [],
    memberships: {},
    stranded: [],
    devices: [],
    unassigned: [],
    pending: [],
    sensors: [],
    contacts: [],
    links: { z2m: true },
    transportFaults: {},
    areaNames: {},
    entityNames: {},
    schedules: [],
    defaultScheduleId: undefined,
    presets: undefined,
    seasonsAndModes: undefined,
    settingNames: {},
    season: undefined,
    houseMode: undefined,
    childLock: undefined,
    heat: undefined,
    ...over,
  };
}

const HOUSE_PRESETS = { comfort: 20, eco: 17, frost: 7, boost: 23 };

const WEEK = [{ days: "all", temperature: { "00:00": 16, "07:00": "comfort" } }] as const;

function scheduleEntry(id: string, name: string): Snapshot["schedules"][number] {
  return { id, name, document: { id, name, week: WEEK } };
}

function problem(
  kind: Problem["kind"],
  subject: Problem["subject"],
  data: Problem["data"] = { note: "x" },
): Problem {
  return { kind, subject, severity: "warning", data };
}

function oneRoom(): Snapshot {
  return snapshot({
    rooms: [
      room("living", {
        valveIds: [A],
        sensors: [{ ref: "ha:sensor.living", weight: 1 }],
        status: status("living", [valveStatus(A)]),
      }),
    ],
    memberships: { [A]: "managed" },
    devices: [device(A, { membership: "managed" })],
  });
}

const FORCED_SUMMER: SeasonStatus = {
  season: "summer",
  forced: {
    season: "summer",
    at: Date.UTC(2026, 10, 30, 11, 0, 0),
    until: Date.UTC(2026, 10, 30, 23, 0, 0),
  },
  nextChange: { at: Date.UTC(2026, 10, 30, 23, 0, 0), season: "winter" },
  heating: { allowed: false, reason: "summer", since: Date.UTC(2026, 10, 30, 11, 0, 0) },
  gate: { state: "closed", since: Date.UTC(2026, 10, 29, 9, 0, 0) },
  outdoor: {
    source: "ha:weather.home",
    celsius: 13.1,
    lowest: 9.4,
    samples: 12,
    method: "average",
    windowMs: 6 * 60 * 60 * 1000,
    state: "available",
  },
};

const PLANNED_VACATION: HouseStatus = {
  mode: "vacation",
  since: Date.UTC(2026, 11, 18, 13, 0, 0),
  reason: "planned",
  forced: undefined,
  planned: { from: Date.UTC(2026, 11, 18, 13, 0, 0), until: Date.UTC(2026, 11, 27, 17, 0, 0) },
  verdict: {
    tracked: true,
    occupied: false,
    reason: "trackers",
    home: [],
    reporting: 2,
    latestChangeAt: Date.UTC(2026, 11, 18, 12, 0, 0),
    trackers: [],
    keepHome: [],
    entered: false,
    homeReported: false,
    silentAtHome: false,
    lastLeftAt: Date.UTC(2026, 11, 18, 12, 0, 0),
  },
  emptySince: Date.UTC(2026, 11, 18, 12, 0, 0),
  awayEndsAt: undefined,
  pausedUntil: undefined,
  warmUntil: undefined,
  vacationEnd: "date",
  calendar: undefined,
  calendarRead: undefined,
};

function viewOf(over: Partial<Snapshot>) {
  return stateView(snapshot(over));
}

describe("views", () => {
  describe("roomView", () => {
    describe("With a room on when_away from schedule, without its own value", () => {
      const [view] = viewOf({
        rooms: [
          room("living", {
            status: status("living", [], { childLock: "when_away", childLockSource: "schedule" }),
          }),
        ],
      }).rooms;
      it("childLock when_away", () => {
        expect(view?.childLock).toBe("when_away");
      });
      it("childLockSource schedule", () => {
        expect(view?.childLockSource).toBe("schedule");
      });
      it("childLockSetting left out", () => {
        expect(view).toBeDefined();
        expect(Object.hasOwn(view ?? {}, "childLockSetting")).toBe(false);
      });
    });

    describe("With a room whose entry says off", () => {
      it("childLockSetting off", () => {
        const [view] = viewOf({ rooms: [room("living", { childLockSetting: "off" })] }).rooms;
        expect(view?.childLockSetting).toBe("off");
      });
    });
  });

  describe("valveView", () => {
    describe("With a valve showing locked", () => {
      it("childLock locked", () => {
        const [view] = viewOf({
          rooms: [
            room("living", {
              valveIds: [A],
              status: status("living", [valveStatus(A, { childLock: "locked" })]),
            }),
          ],
          devices: [device(A, { membership: "managed" })],
        }).valves;
        expect(view?.childLock).toBe("locked");
      });
    });
  });

  describe("stateView", () => {
    describe("With one room holding one managed valve", () => {
      it("the room has its id, name, the status fields and the valve's id in valveIds", () => {
        expect(stateView(oneRoom()).rooms).toEqual([
          {
            roomId: "living",
            name: "Room living",
            managed: true,
            currentTemperature: 19.5,
            target: 21,
            nextChangeAt: Date.UTC(2026, 10, 16, 18, 0, 0),
            nextTarget: 17,
            mode: "auto",
            heating: true,
            sync: "in_sync",
            degraded: false,
            hasProblem: false,
            valveIds: [A],
            thermostat: { kind: "schedule" },
            minTemp: 4,
            maxTemp: 35,
            overrideEnd: "next_change",
            overrideDurationMs: 2 * 60 * 60 * 1000,
            sensors: [
              { ref: "ha:sensor.living", name: "ha:sensor.living", weight: 1, leftOut: true },
            ],
            contacts: [],
            childLock: "off",
            childLockSource: "house",
          },
        ]);
      });

      it("the valve has its name, modelId, roomId, membership managed, liveness, sync and battery", () => {
        expect(stateView(oneRoom()).valves).toEqual([
          {
            valveId: A,
            name: "valve 0xa1",
            modelId: "TRVZB",
            supported: true,
            roomId: "living",
            membership: "managed",
            liveness: "live",
            mode: "auto",
            setpoint: 20,
            target: 21,
            sync: "in_sync",
            battery: 88,
            firmware: "1.0",
            heardAt: 1000,
          },
        ]);
      });
    });

    describe("With a room status holding a window opening", () => {
      it("includes window with state open and the open contacts", () => {
        const opening = {
          state: "open",
          triggers: ["contact"],
          openContacts: ["ha:binary_sensor.window"],
          since: 5000,
          holdsValves: true,
          notes: [],
        } as const;
        const view = viewOf({
          rooms: [
            room("living", {
              valveIds: [A],
              status: status("living", [valveStatus(A)], { window: opening }),
            }),
          ],
        });
        expect(view.rooms[0]?.window).toEqual(opening);
      });
    });

    describe("With no opening", () => {
      it("leaves window out", () => {
        expect(Object.hasOwn(stateView(oneRoom()).rooms[0] ?? {}, "window")).toBe(false);
      });
    });

    describe("For every managed room", () => {
      it("includes windowSettings with the merged values", () => {
        const view = viewOf({
          rooms: [
            room("living", { window: { ...DEFAULT_WINDOW_SETTINGS, limitMs: 90 * 60 * 1000 } }),
            room("hall", { window: { ...DEFAULT_WINDOW_SETTINGS, limitMs: undefined } }),
          ],
        });
        expect(view.rooms[0]?.windowSettings).toEqual({
          ...DEFAULT_WINDOW_SETTINGS,
          limitMs: 90 * 60 * 1000,
        });
        expect(view.rooms[1]?.windowSettings?.limitMs).toBeNull();
      });

      it("includes seasonOffSettings with the merged values", () => {
        const merged = {
          ...DEFAULT_SEASON_OFF,
          action: "off",
          target: { kind: "celsius", celsius: 6 },
        } as const;
        const view = viewOf({ rooms: [room("living", { seasonOff: merged })] });
        expect(view.rooms[0]?.seasonOffSettings).toEqual({
          action: "off",
          target: { kind: "celsius", celsius: 6 },
          manualChange: DEFAULT_SEASON_OFF.manualChange,
        });
      });
    });

    describe("With a room held by the gate", () => {
      it("includes season with state held and reason warm", () => {
        const hold = {
          state: "held",
          reason: "warm",
          season: "autumn_spring",
          since: 7000,
          holdsValves: true,
        } as const;
        const view = viewOf({
          rooms: [
            room("living", {
              valveIds: [A],
              status: status("living", [valveStatus(A)], { season: hold }),
            }),
          ],
        });
        expect(view.rooms[0]?.season).toEqual(hold);
      });
    });

    describe("With a season status, forced summer", () => {
      it("includes season with forced true and forcedUntil", () => {
        expect(viewOf({ season: FORCED_SUMMER }).season).toEqual({
          season: "summer",
          forced: true,
          forcedUntil: Date.UTC(2026, 10, 30, 23, 0, 0),
          nextChange: { at: Date.UTC(2026, 10, 30, 23, 0, 0), season: "winter" },
          heatingAllowed: false,
          reason: "summer",
          since: Date.UTC(2026, 10, 30, 11, 0, 0),
          gate: "closed",
          outdoor: {
            source: "ha:weather.home",
            celsius: 13.1,
            lowest: 9.4,
            samples: 12,
            method: "average",
            windowMs: 6 * 60 * 60 * 1000,
            state: "available",
          },
        });
      });
    });

    describe("With no force, no next change, no gate tracked, no aggregate and no reading", () => {
      it("leaves forcedUntil, nextChange, gate and the outdoor celsius, lowest, source and state out", () => {
        const view = viewOf({
          season: {
            ...FORCED_SUMMER,
            forced: undefined,
            nextChange: undefined,
            gate: undefined,
            outdoor: {
              ...FORCED_SUMMER.outdoor,
              source: undefined,
              celsius: undefined,
              lowest: undefined,
              state: undefined,
            },
          },
        }).season;
        expect(view).toEqual({
          season: "summer",
          forced: false,
          heatingAllowed: false,
          reason: "summer",
          since: Date.UTC(2026, 10, 30, 11, 0, 0),
          outdoor: { samples: 12, method: "average", windowMs: 6 * 60 * 60 * 1000 },
        });
      });
    });

    describe("With no tick yet", () => {
      it("leaves season out", () => {
        expect(Object.hasOwn(viewOf({ season: undefined }), "season")).toBe(false);
      });
    });

    describe("With the house in vacation planned", () => {
      it("includes house with planned from and until", () => {
        expect(viewOf({ houseMode: PLANNED_VACATION }).houseMode).toEqual({
          mode: "vacation",
          since: Date.UTC(2026, 11, 18, 13, 0, 0),
          reason: "planned",
          forced: false,
          planned: {
            from: Date.UTC(2026, 11, 18, 13, 0, 0),
            until: Date.UTC(2026, 11, 27, 17, 0, 0),
          },
          occupied: false,
          tracked: true,
          home: [],
          emptySince: Date.UTC(2026, 11, 18, 12, 0, 0),
          trackers: [],
          keepHome: [],
          vacationEnd: "date",
        });
      });
    });

    describe("With no tick yet", () => {
      it("leaves house out", () => {
        expect(Object.hasOwn(viewOf({ houseMode: undefined }), "houseMode")).toBe(false);
      });
    });

    describe("With a room in away", () => {
      it("includes house with state held and mode away", () => {
        const hold = {
          state: "held",
          mode: "away",
          since: 7000,
          holdsValves: true,
          celsius: 16,
        } as const;
        const view = viewOf({
          rooms: [
            room("living", {
              valveIds: [A],
              status: status("living", [valveStatus(A)], { house: hold }),
            }),
          ],
        });
        expect(view.rooms[0]?.house).toEqual(hold);
      });
    });

    describe("For every managed room", () => {
      it("includes houseModeChange", () => {
        const view = viewOf({ rooms: [room("living", { houseModeChange: "ignore" })] });
        expect(view.rooms[0]?.houseModeChange).toBe("ignore");
      });
    });

    describe("With two rooms and three valves given in any order", () => {
      it("rooms are in config order and valves are sorted by id", () => {
        const view = viewOf({
          rooms: [
            room("zeta", { valveIds: [C], status: status("zeta", [valveStatus(C)]) }),
            room("alpha", {
              valveIds: [B, A],
              status: status("alpha", [valveStatus(B), valveStatus(A)]),
            }),
          ],
          memberships: { [C]: "managed", [B]: "managed", [A]: "managed" },
          devices: [device(C), device(B), device(A)],
        });
        expect(view.rooms.map((r) => r.roomId)).toEqual(["zeta", "alpha"]);
        expect(view.valves.map((v) => v.valveId)).toEqual([A, B, C]);
      });
    });

    describe("With a supported device that is in no room and has no ledger record", () => {
      it("it is listed with supported true and without roomId and membership", () => {
        const [valve] = viewOf({ devices: [device(A)] }).valves;
        expect(valve).toEqual({
          valveId: A,
          name: "valve 0xa1",
          modelId: "TRVZB",
          supported: true,
          firmware: "1.0",
          heardAt: 1000,
        });
        expect(Object.hasOwn(valve ?? {}, "roomId")).toBe(false);
        expect(Object.hasOwn(valve ?? {}, "membership")).toBe(false);
      });
    });

    describe("With a device that has no valve profile", () => {
      it("it is not listed in valves", () => {
        expect(
          viewOf({ devices: [device(A, { supported: false, modelId: "SNZB-02" })] }).valves,
        ).toEqual([]);
      });
    });

    describe("With a pending valve with a sync reason", () => {
      it("the valve view carries syncReason", () => {
        const snap = snapshot({
          rooms: [
            room("living", {
              valveIds: [A],
              status: status("living", [
                valveStatus(A, { sync: "pending", syncReason: "waiting_for_budget" }),
              ]),
            }),
          ],
          memberships: { [A]: "managed" },
          devices: [device(A, { membership: "managed" })],
        });
        expect(stateView(snap).valves[0]?.syncReason).toBe("waiting_for_budget");
      });
    });
    describe("With an orphan valve", () => {
      it("it is listed with membership orphan and without liveness and sync", () => {
        const [valve] = viewOf({
          memberships: { [A]: "orphan" },
          devices: [device(A, { membership: "orphan" })],
        }).valves;
        expect(valve?.membership).toBe("orphan");
        expect(Object.hasOwn(valve ?? {}, "liveness")).toBe(false);
        expect(Object.hasOwn(valve ?? {}, "sync")).toBe(false);
      });
    });

    describe("With a stranded valve", () => {
      it("it has stranded true, and a valve that is not stranded has no stranded key", () => {
        const view = viewOf({
          rooms: [room("living", { valveIds: [A, B] })],
          memberships: { [A]: "managed", [B]: "managed" },
          stranded: [A],
          devices: [device(B, { membership: "managed" })],
        });
        expect(view.valves.find((v) => v.valveId === A)?.stranded).toBe(true);
        expect(Object.hasOwn(view.valves.find((v) => v.valveId === B) ?? {}, "stranded")).toBe(
          false,
        );
      });
    });

    describe("With a room valve that has no device", () => {
      it("its name is its id and supported is false", () => {
        const [valve] = viewOf({
          rooms: [room("living", { valveIds: [A], status: status("living", [valveStatus(A)]) })],
          memberships: { [A]: "managed" },
        }).valves;
        expect(valve).toMatchObject({ valveId: A, name: A, supported: false });
        expect(Object.hasOwn(valve ?? {}, "modelId")).toBe(false);
      });
    });

    describe("With settings.childLock off", () => {
      it("childLock off", () => {
        expect(viewOf({ childLock: "off" }).childLock).toBe("off");
      });
    });

    describe("With a room whose temperature and target are unknown", () => {
      it("currentTemperature and target are left out", () => {
        const [view] = viewOf({
          rooms: [
            room("living", {
              status: status("living", [], { currentTemperature: undefined, target: undefined }),
            }),
          ],
        }).rooms;
        expect(Object.hasOwn(view ?? {}, "currentTemperature")).toBe(false);
        expect(Object.hasOwn(view ?? {}, "target")).toBe(false);
      });
    });

    describe("With a managed room on the schedule main named Main", () => {
      it("managed is true and scheduleId and scheduleName are set", () => {
        const [view] = viewOf({
          rooms: [room("living", { scheduleId: "main", scheduleName: "Main" })],
        }).rooms;
        expect(view).toMatchObject({ managed: true, scheduleId: "main", scheduleName: "Main" });
      });
    });

    describe("With a room that is not managed and has no schedule", () => {
      it("managed is false and scheduleId and scheduleName are left out", () => {
        const [view] = viewOf({ rooms: [room("living", { managed: false })] }).rooms;
        expect(view?.managed).toBe(false);
        expect(Object.hasOwn(view ?? {}, "scheduleId")).toBe(false);
        expect(Object.hasOwn(view ?? {}, "scheduleName")).toBe(false);
      });
    });

    describe("With a room overridden at 22 by valve z2m:0x1 until 18:00", () => {
      const endsAt = Date.UTC(2026, 10, 16, 18, 0, 0);
      const since = Date.UTC(2026, 10, 16, 16, 0, 0);
      const overridden = (): Snapshot =>
        snapshot({
          rooms: [
            room("living", {
              status: status("living", [], {
                thermostat: {
                  kind: "override",
                  target: 22,
                  preset: undefined,
                  rule: "next_change",
                  endsAt,
                  origin: { source: "valve", valveId: "z2m:0x1" },
                  since,
                },
              }),
            }),
          ],
        });

      it("thermostat holds kind override, target 22, rule, endsAt, origin source valve with valveId", () => {
        const [view] = stateView(overridden()).rooms;
        expect(view?.thermostat).toEqual({
          kind: "override",
          target: 22,
          rule: "next_change",
          endsAt,
          origin: { source: "valve", valveId: "z2m:0x1" },
          since,
        });
      });
    });

    describe("With a room on its schedule", () => {
      it('thermostat is { kind: "schedule" }', () => {
        const [view] = viewOf({
          rooms: [room("living", { status: status("living", []) })],
        }).rooms;
        expect(view?.thermostat).toEqual({ kind: "schedule" });
      });
    });

    describe("With the state unreadable", () => {
      it("the room has no thermostat key", () => {
        const [view] = viewOf({
          rooms: [room("living", { status: status("living", [], { thermostat: undefined }) })],
        }).rooms;
        expect(Object.hasOwn(view ?? {}, "thermostat")).toBe(false);
      });
    });

    describe("With a room status that has limits and end settings", () => {
      it("minTemp, maxTemp, overrideEnd and overrideDurationMs come from the room status", () => {
        const [view] = viewOf({
          rooms: [
            room("living", {
              status: status("living", [], {
                limits: { min: 5, max: 30 },
                overrideEnd: "timer",
                overrideDurationMs: 5400000,
              }),
            }),
          ],
        }).rooms;
        expect(view).toMatchObject({
          minTemp: 5,
          maxTemp: 30,
          overrideEnd: "timer",
          overrideDurationMs: 5400000,
        });
      });
    });

    describe("With the house zone Europe/Amsterdam", () => {
      it("timeZone is Europe/Amsterdam", () => {
        expect(viewOf({ timeZone: "Europe/Amsterdam" }).timeZone).toBe("Europe/Amsterdam");
      });
    });

    describe("With two schedules", () => {
      it("schedules lists both with id and name, in config order", () => {
        const view = viewOf({
          schedules: [scheduleEntry("weekday", "Weekdays"), scheduleEntry("away", "Away")],
        });
        expect(view.schedules.map(({ id, name }) => ({ id, name }))).toEqual([
          { id: "weekday", name: "Weekdays" },
          { id: "away", name: "Away" },
        ]);
      });
    });

    describe("With a live house", () => {
      it("house is live and frozenReason is left out", () => {
        const view = viewOf({ house: "live" });
        expect(view.house).toBe("live");
        expect(Object.hasOwn(view, "frozenReason")).toBe(false);
      });
    });

    describe("With a house frozen because the link is down", () => {
      it("house is frozen and frozenReason is link_down", () => {
        const view = viewOf({ house: "frozen", houseFrozenReason: "link_down" });
        expect(view).toMatchObject({ house: "frozen", frozenReason: "link_down" });
      });
    });

    describe("With the unused entries attic and shed", () => {
      it("unusedEntries lists them in that order", () => {
        expect(viewOf({ unusedEntries: ["attic", "shed"] }).unusedEntries).toEqual([
          "attic",
          "shed",
        ]);
      });
    });

    describe("With an HA change of two items", () => {
      it("haChanges holds it with camelCase keys, at in epoch ms and only the item keys that are set", () => {
        const at = Date.UTC(2026, 10, 16, 9, 0, 0);
        const view = viewOf({
          haChanges: [
            {
              revision: 7,
              at,
              items: [
                {
                  kind: "schedule",
                  areaId: "office",
                  entityId: undefined,
                  scheduleId: "night",
                  rule: undefined,
                  setting: undefined,
                  value: undefined,
                },
                {
                  kind: "sensor_added",
                  areaId: "office",
                  entityId: "sensor.office",
                  scheduleId: undefined,
                  rule: undefined,
                  setting: undefined,
                  value: undefined,
                },
              ],
            },
          ],
        });
        expect(view.haChanges).toEqual([
          {
            revision: 7,
            at,
            items: [
              { kind: "schedule", areaId: "office", scheduleId: "night" },
              { kind: "sensor_added", areaId: "office", entityId: "sensor.office" },
            ],
          },
        ]);
      });
    });

    describe("With an haChanges item of kind override_end with rule timer", () => {
      it("the item view carries kind override_end and rule timer", () => {
        const view = viewOf({
          haChanges: [
            {
              revision: 8,
              at: Date.UTC(2026, 10, 16, 9, 0, 0),
              items: [
                {
                  kind: "override_end",
                  areaId: "office",
                  entityId: undefined,
                  scheduleId: undefined,
                  rule: "timer",
                  setting: undefined,
                  value: undefined,
                },
              ],
            },
          ],
        });
        expect(view.haChanges[0]?.items).toEqual([
          { kind: "override_end", areaId: "office", rule: "timer" },
        ]);
      });
    });

    describe("With a pending valve", () => {
      it("pending lists it with its name, room and reason", () => {
        const view = viewOf({
          devices: [device(A)],
          pending: [
            { valveId: A, roomId: "office", reason: "valve_not_observed", unreadable: [] },
            {
              valveId: "z2m:0xff",
              roomId: "attic",
              reason: "originals_unreadable",
              unreadable: ["sensor_source"],
            },
          ],
        });
        expect(view.pending).toEqual([
          {
            valveId: A,
            name: "valve 0xa1",
            roomId: "office",
            reason: "valve_not_observed",
            unreadable: [],
          },
          {
            valveId: "z2m:0xff",
            name: "z2m:0xff",
            roomId: "attic",
            reason: "originals_unreadable",
            unreadable: ["sensor_source"],
          },
        ]);
      });
    });

    describe("With an unassigned valve whose device has no area", () => {
      it("its reason is no_area", () => {
        const view = viewOf({
          devices: [device(A)],
          unassigned: [
            {
              valveId: A,
              name: "valve 0xa1",
              observed: true,
              liveness: "live",
              heardAt: 5000,
              values: {},
              reason: "no_area",
            },
          ],
        });
        expect(view.unassigned[0]?.reason).toBe("no_area");
      });
    });

    describe("With a problem on the room, on one of its valves, or on one of its sensors", () => {
      it("hasProblem is true", () => {
        const base = oneRoom();
        for (const subject of [
          { kind: "room", id: "living" },
          { kind: "valve", id: A },
          { kind: "sensor", id: "ha:sensor.living" },
        ] as const) {
          const view = stateView({ ...base, problems: [problem("link_down", subject)] });
          expect(view.rooms[0]?.hasProblem, subject.kind).toBe(true);
        }
      });
    });

    describe("With a problem on another room's valve only", () => {
      it("hasProblem is false", () => {
        const view = stateView({
          ...oneRoom(),
          problems: [problem("valve_silent", { kind: "valve", id: B })],
        });
        expect(view.rooms[0]?.hasProblem).toBe(false);
      });
    });

    describe("With a degraded room and no problem", () => {
      it("degraded is true and hasProblem is false", () => {
        const view = viewOf({
          rooms: [room("living", { status: status("living", [], { degraded: true }) })],
        });
        expect(view.rooms[0]).toMatchObject({ degraded: true, hasProblem: false });
      });
    });

    describe("With problems on a room, a valve, a sensor and the system", () => {
      it("name is the room's name, the device's name, each sensor's name from the snapshot, and the subject id", () => {
        const sensor: SensorSnapshot = {
          sensorId: "ha:sensor.living",
          ref: "ha:sensor.living",
          name: "Living sensor",
          celsius: undefined,
          seenAt: undefined,
          pending: false,
          unobservable: false,
        };
        const view = stateView({
          ...oneRoom(),
          sensors: [sensor],
          problems: [
            problem("room_no_temperature", { kind: "room", id: "living" }),
            problem("valve_silent", { kind: "valve", id: A }),
            problem("sensor_stale", { kind: "sensor", id: "ha:sensor.living" }),
            problem("config_unreadable", { kind: "system", id: "heatmaster" }),
          ],
        });
        expect(view.problems.map((p) => p.name)).toEqual([
          "Room living",
          "valve 0xa1",
          "Living sensor",
          "heatmaster",
        ]);
      });
    });

    describe("With a problem on a sensor that the snapshot does not list", () => {
      it("name is the sensor id", () => {
        const view = viewOf({
          problems: [problem("sensor_stale", { kind: "sensor", id: "ha:x" })],
        });
        expect(view.problems[0]?.name).toBe("ha:x");
      });
    });

    describe("With a room that has no status yet", () => {
      it('sync is "unverified", degraded is false, and valveIds holds the room\'s valves', () => {
        const [view] = viewOf({ rooms: [room("living", { valveIds: [A, B] })] }).rooms;
        expect(view).toEqual({
          roomId: "living",
          name: "Room living",
          managed: true,
          sync: "unverified",
          degraded: false,
          hasProblem: false,
          valveIds: [A, B],
          sensors: [],
          contacts: [],
        });
      });
    });

    describe("With a setting_not_holding problem for valve z2m:a, group schedule", () => {
      it('gives id "setting_not_holding:valve:z2m:a:schedule" and fix "resync"', () => {
        const view = viewOf({
          problems: [
            {
              kind: "setting_not_holding",
              subject: { kind: "valve", id: "z2m:a" },
              severity: "warning",
              data: { setting: "schedule" },
            },
          ],
        });
        expect(view.problems[0]?.id).toBe("setting_not_holding:valve:z2m:a:schedule");
        expect(view.problems[0]?.fix).toBe("resync");
      });
    });
    describe("With two ha_label_failed problems of one op on one area and one on another area", () => {
      it("lists each id once, keeping the first of a pair and the order", () => {
        const failed = (area: string, error: string): Problem => ({
          kind: "ha_label_failed",
          subject: { kind: "area", id: area },
          severity: "warning",
          data: { op: "labelArea", error },
        });
        const view = viewOf({
          problems: [failed("hall", "first"), failed("attic", "other"), failed("hall", "second")],
        });
        expect(view.problems.map((p) => p.id)).toEqual([
          "ha_label_failed:area:hall:labelArea",
          "ha_label_failed:area:attic:labelArea",
        ]);
        expect(view.problems[0]?.data.error).toBe("first");
      });
    });
    describe("With a mix of core and runtime problems", () => {
      it("gives pairwise distinct ids", () => {
        const view = viewOf({
          problems: [
            problem("valve_silent", { kind: "valve", id: A }),
            problem("valve_silent", { kind: "valve", id: B }),
            problem("store_write_failed", { kind: "system", id: "system" }, { store: "config" }),
            problem("store_write_failed", { kind: "system", id: "system" }, { store: "pacing" }),
            problem("pacing_unreadable", { kind: "system", id: "system" }),
            problem("tick_failed", { kind: "system", id: "system" }),
            problem("ha_label_failed", { kind: "label", id: "x" }, { op: "createLabel" }),
            problem("ha_label_failed", { kind: "label", id: "x" }, { op: "deleteLabel" }),
          ],
        });
        const ids = view.problems.map((p) => p.id);
        expect(ids).toHaveLength(8);
        expect(new Set(ids).size).toBe(ids.length);
      });
    });
    describe("With a frost_floor problem", () => {
      it("gives fix null", () => {
        const view = viewOf({
          problems: [problem("frost_floor", { kind: "room", id: "living" })],
        });
        expect(view.problems[0]?.fix).toBeNull();
      });
    });

    describe("With a problem on a valve that has no device", () => {
      it("name is the valve id", () => {
        const view = viewOf({ problems: [problem("valve_orphan", { kind: "valve", id: A })] });
        expect(view.problems[0]?.name).toBe(A);
      });
    });

    describe("With an unreadable config", () => {
      it('configState is "unreadable", revision is 0, rooms is empty and language is "en"', () => {
        const view = viewOf({ configState: "unreadable", revision: 0, rooms: [], language: "en" });
        expect(view).toMatchObject({
          configState: "unreadable",
          revision: 0,
          rooms: [],
          language: "en",
        });
      });
    });

    describe("With an unreadable ledger", () => {
      it("ledgerReadable is false", () => {
        expect(viewOf({ ledgerReadable: false }).ledgerReadable).toBe(false);
      });
    });

    describe("With a snapshot whose originalsCopyRecords is 3", () => {
      it("originalsCopyRecords is 3", () => {
        expect(viewOf({ originalsCopyRecords: 3 }).originalsCopyRecords).toBe(3);
      });
    });

    describe("With two unassigned valves in the snapshot, given in descending id order", () => {
      const unassigned = [B, A].map((id) => ({
        valveId: id,
        name: `valve ${id.slice(4)}`,
        observed: id === A,
        liveness: "live" as const,
        heardAt: 5000,
        values: { sensor_source: "internal" },
        reason: undefined,
      }));
      const view = viewOf({ devices: [device(B), device(A)], unassigned });

      it("unassigned lists both in ascending id order, each with observed, liveness and values, and without heardAt", () => {
        expect(view.unassigned).toEqual([
          {
            valveId: A,
            name: "valve 0xa1",
            observed: true,
            liveness: "live",
            values: { sensor_source: "internal" },
          },
          {
            valveId: B,
            name: "valve 0xb2",
            observed: false,
            liveness: "live",
            values: { sensor_source: "internal" },
          },
        ]);
      });

      it("both are also in valves, without roomId", () => {
        expect(view.valves.map((v) => v.valveId)).toEqual([A, B]);
        expect(view.valves.some((v) => Object.hasOwn(v, "roomId"))).toBe(false);
      });
    });

    describe("Always", () => {
      it("JSON.parse(JSON.stringify(view)) equals the view", () => {
        const view = stateView({
          ...oneRoom(),
          problems: [problem("valve_silent", { kind: "valve", id: A })],
          unassigned: [
            {
              valveId: B,
              name: "b",
              observed: false,
              liveness: "unknown",
              heardAt: undefined,
              values: {},
              reason: "ignored_area",
            },
          ],
          house: "frozen",
          houseFrozenReason: "not_loaded",
          unusedEntries: ["attic"],
          haChanges: [
            {
              revision: 2,
              at: 1000,
              items: [
                {
                  kind: "sensor_removed",
                  areaId: "x",
                  entityId: "sensor.x",
                  scheduleId: undefined,
                  rule: undefined,
                  setting: undefined,
                  value: undefined,
                },
              ],
            },
          ],
          devices: [device(A), device(B)],
          season: FORCED_SUMMER,
          houseMode: PLANNED_VACATION,
        });
        expect(JSON.parse(JSON.stringify(view))).toEqual(view);
      });
    });
  });

  describe("problemName", () => {
    const nameOf = (over: Partial<Snapshot>, subject: Problem["subject"]): string | undefined =>
      stateView(snapshot({ ...over, problems: [problem("ha_label_failed", subject)] })).problems[0]
        ?.name;

    describe("With a problem whose subject is an area", () => {
      it("the area's name", () => {
        expect(
          nameOf(
            {
              rooms: [room("office", { name: "Office" })],
              areaNames: { office: "Office in HA" },
            },
            { kind: "area", id: "office" },
          ),
        ).toBe("Office");
      });
    });

    describe("With a problem whose subject is an area that is no room", () => {
      it("Home Assistant's name of the area, else the area id", () => {
        const areaNames = { attic: "Attic" };
        expect(nameOf({ areaNames }, { kind: "area", id: "attic" })).toBe("Attic");
        expect(nameOf({ areaNames }, { kind: "area", id: "shed" })).toBe("shed");
      });
    });

    describe("With a problem whose subject is a label", () => {
      it("the label id", () => {
        expect(nameOf({}, { kind: "label", id: "heatmaster_schedule_day_2" })).toBe(
          "heatmaster_schedule_day_2",
        );
      });
    });
  });

  describe("noticeText", () => {
    /** Every problem kind: the compiler refuses a missing or an unknown one. */
    const KINDS = Object.keys({
      config_unreadable: true,
      ledger_unreadable: true,
      pacing_unreadable: true,
      link_down: true,
      transport_unusable: true,
      ha_link_required: true,
      rooms_frozen: true,
      no_schedule: true,
      valve_pending: true,
      valve_not_in_ha: true,
      valve_orphan: true,
      valve_unsupported: true,
      valve_silent: true,
      setting_not_holding: true,
      release_stalled: true,
      schedule_clamped: true,
      room_no_temperature: true,
      sensor_stale: true,
      sensor_out_of_range: true,
      sensor_liveness_unobservable: true,
      feed_lost: true,
      state_unreadable: true,
      store_write_failed: true,
      tick_failed: true,
      sensor_label_unused: true,
      legacy_label_present: true,
      label_foreign: true,
      entry_unavailable: true,
      ha_label_failed: true,
      sensor_unlabellable: true,
      contact_label_unused: true,
      contact_unavailable: true,
      window_open_too_long: true,
      outdoor_unavailable: true,
      outdoor_source_missing: true,
      tracker_missing: true,
      zone_missing: true,
      vacation_calendar_missing: true,
      vacation_calendar_unread: true,
      frost_floor: true,
      heat_fail_safe: true,
      heat_output_max_on: true,
      heat_output_not_armed: true,
      heat_output_missing: true,
      heat_output_not_following: true,
      valve_no_heat_network: true,
      valve_temperature_implausible: true,
      notify_service_missing: true,
      valve_battery_low: true,
      contact_battery_low: true,
      room_not_warming: true,
      valve_off_schedule: true,
    } satisfies Record<ProblemKind, true>) as ProblemKind[];
    const places = (text: string): string[] =>
      [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? "").sort();
    const valveProblem = (data: Readonly<Record<string, string>> = {}): Problem => ({
      kind: "valve_battery_low",
      subject: { kind: "valve", id: A },
      severity: "error",
      data,
    });
    const named = (language: Language): Snapshot =>
      snapshot({ language, devices: [device(A, { name: "Hall valve" })] });

    describe("With each ProblemKind", () => {
      it("has an en and a ru title and description", () => {
        for (const language of ["en", "ru"] as const) {
          for (const kind of KINDS) {
            const words = TEXTS[language].notices[kind];
            expect(words.title, `${language} ${kind}`).not.toBe("");
            expect(words.description, `${language} ${kind}`).not.toBe("");
          }
        }
      });

      it("has the same data places in en and ru", () => {
        for (const kind of KINDS) {
          expect(places(TEXTS.ru.notices[kind].description), kind).toEqual(
            places(TEXTS.en.notices[kind].description),
          );
        }
      });
    });

    describe("With a valve problem", () => {
      it('the title is "Heatmaster: " and the kind\'s title', () => {
        expect(noticeText(valveProblem({ battery: "8" }), named("en")).title).toBe(
          `Heatmaster: ${TEXTS.en.notices.valve_battery_low.title}`,
        );
      });

      it("the message is the valve's name, a colon and the description", () => {
        expect(noticeText(valveProblem(), named("en")).message).toBe(
          `Hall valve: ${TEXTS.en.notices.valve_battery_low.description}`,
        );
      });
    });

    describe("With a kind that carries data", () => {
      it("the description holds its values", () => {
        const message = noticeText(valveProblem({ battery: "8" }), named("en")).message;
        expect(message).toContain("8");
        expect(message).not.toContain("{battery}");
      });
    });

    describe("With a near-home zone missing", () => {
      it("says that no near-home zone works, in either language", () => {
        for (const language of ["en", "ru"] as const) {
          const zone = "ha:zone.office";
          const text = noticeText(problemZoneMissing(zone, "near_home"), named(language));
          const words = TEXTS[language].nearZoneMissing;
          expect(text.title).toBe(`Heatmaster: ${words.title}`);
          expect(text.message).toMatch(new RegExp(`: ${words.description}$`));
        }
      });
    });

    describe("With a store that could not be saved", () => {
      const failed = (data: Readonly<Record<string, string>>) =>
        problem("store_write_failed", { kind: "system", id: "heatmaster" }, data);
      it("of the room states, says what a restart costs, in either language", () => {
        for (const language of ["en", "ru"] as const) {
          const text = noticeText(failed({ store: "state" }), named(language));
          const words = TEXTS[language].stateSaveFailed;
          expect(text.title).toBe(`Heatmaster: ${words.title}`);
          expect(text.message).toContain(words.description);
        }
      });

      it("of the room states while writes are held, promises no heating", () => {
        for (const language of ["en", "ru"] as const) {
          const text = noticeText(failed({ store: "state", writes: "held" }), named(language));
          expect(text.message).toContain(TEXTS[language].stateSaveHeld.description);
        }
      });

      it("of another store, names it", () => {
        const text = noticeText(failed({ store: "ledger" }), named("en"));
        expect(text.message).toContain("could not save ledger");
      });
    });

    describe("With a home zone missing", () => {
      it("says that it does not count", () => {
        const text = noticeText(problemZoneMissing("ha:zone.home", "home"), named("en"));
        expect(text.message).toContain(TEXTS.en.notices.zone_missing.description);
      });
    });

    describe("With the language ru", () => {
      it("uses the ru texts", () => {
        const text = noticeText(valveProblem(), named("ru"));
        expect(text.title).toBe(`Heatmaster: ${TEXTS.ru.notices.valve_battery_low.title}`);
        expect(text.message).toBe(`Hall valve: ${TEXTS.ru.notices.valve_battery_low.description}`);
      });
    });
  });

  describe("planView", () => {
    const TRV_ZBT = "z2m:0xd4";

    function spec(modelId: string) {
      const found = findProfile(modelId, "z2m");
      if (found === undefined) throw new Error(`no profile for ${modelId}`);
      return found.spec;
    }

    function state(values: DeviceState["values"]): DeviceState {
      return { values } as unknown as DeviceState;
    }

    /** What a valve shows of its frost protection, mode, setpoint and open window detection. */
    const THERMOSTAT: DeviceState["values"] = {
      frost_protection: 7,
      system_mode: "auto",
      setpoint: 17,
      open_window: "off",
    };

    function plan(over: Partial<ChangePlan> = {}, holdWrites = false): ChangePlan {
      return {
        stored: {
          ...FRESH_STORED,
          config: { ...EMPTY_CONFIG, settings: { ...EMPTY_CONFIG.settings, holdWrites } },
          revision: 4,
        },
        effects: [],
        joining: [],
        pending: [],
        writes: [],
        ...over,
      };
    }

    const devices = [device(A), device(TRV_ZBT, { modelId: "TRV-ZBT", name: "zbt valve" })];
    const snap = snapshot({ devices });

    describe("With a joining TRVZB whose sensor source was captured as external", () => {
      const view = planView(
        plan({
          joining: [
            capture(
              A,
              spec("TRVZB"),
              state({ sensor_source: "external", ...THERMOSTAT, setpoint: 21.5 }),
            ),
          ],
        }),
        false,
        snap,
      );

      it('originals is [{ setting: "sensor_source", value: "external", evidence: "acked" }], then frost protection, mode and setpoint', () => {
        expect(view.joining[0]?.originals).toEqual([
          { setting: "sensor_source", value: "external", evidence: "acked" },
          { setting: "frost_protection", value: 7, evidence: "acked" },
          { setting: "system_mode", value: "auto", evidence: "acked" },
          { setting: "setpoint", value: 21.5, evidence: "acked" },
          { setting: "open_window", value: "off", evidence: "acked" },
        ]);
      });

      it("name is the device's name", () => {
        expect(view.joining[0]).toMatchObject({ valveId: A, name: "valve 0xa1", unreadable: [] });
      });
    });

    describe("With a joining TRV-ZBT whose active group was 1", () => {
      it('originals also holds { setting: "active_group", value: 1, evidence: "acked" }', () => {
        const view = planView(
          plan({
            joining: [
              capture(
                TRV_ZBT,
                spec("TRV-ZBT"),
                state({ active_group: 1, sensor_source: "internal" }),
              ),
            ],
          }),
          false,
          snap,
        );
        expect(view.joining[0]?.originals).toContainEqual({
          setting: "active_group",
          value: 1,
          evidence: "acked",
        });
      });
    });

    describe("With a joining valve whose sensor source could not be read", () => {
      it("that original has value null and the setting is listed in unreadable", () => {
        const view = planView(
          plan({ joining: [capture(A, spec("TRVZB"), state(THERMOSTAT))] }),
          false,
          snap,
        );
        expect(view.joining[0]?.originals).toContainEqual({
          setting: "sensor_source",
          value: null,
          evidence: "acked",
        });
        expect(view.joining[0]?.unreadable).toEqual(["sensor_source"]);
      });
    });

    describe("With a planned write of two days and a known current value for one of them", () => {
      const write: PlannedWrite = {
        valveId: A,
        values: {
          day_tue: [{ time: Temporal.PlainTime.from("06:30"), temperature: 21 }],
          day_mon: [
            { time: Temporal.PlainTime.from("00:00"), temperature: 17 },
            { time: Temporal.PlainTime.from("18:00"), temperature: 20.5 },
          ],
        },
        current: { day_mon: [{ time: Temporal.PlainTime.from("00:00"), temperature: 16 }] },
      };
      const [view] = planView(plan({ writes: [write] }), false, snap).writes;

      it('settings holds both days in the write\'s order, "to" as lists of "HH:MM/temp" texts', () => {
        expect(view?.settings.map((s) => s.setting)).toEqual(["day_tue", "day_mon"]);
        expect(view?.settings.map((s) => s.to)).toEqual([["06:30/21"], ["00:00/17", "18:00/20.5"]]);
      });

      it('the day with a known current value has "from"; the other has no "from" key', () => {
        expect(view?.settings[1]?.from).toEqual(["00:00/16"]);
        expect(Object.hasOwn(view?.settings[0] ?? {}, "from")).toBe(false);
      });
    });

    describe("With a plan with a pending valve", () => {
      it("pending lists it with its name, room and reason", () => {
        const view = planView(
          plan({
            pending: [
              { valveId: A, roomId: "office", reason: "valve_not_observed", unreadable: [] },
              {
                valveId: "z2m:0xff",
                roomId: "attic",
                reason: "originals_unreadable",
                unreadable: ["sensor_source"],
              },
            ],
          }),
          false,
          snap,
        );
        expect(view.pending).toEqual([
          {
            valveId: A,
            name: "valve 0xa1",
            roomId: "office",
            reason: "valve_not_observed",
            unreadable: [],
          },
          {
            valveId: "z2m:0xff",
            name: "z2m:0xff",
            roomId: "attic",
            reason: "originals_unreadable",
            unreadable: ["sensor_source"],
          },
        ]);
      });
    });

    describe("With a plan whose config holds writes", () => {
      it("held is true", () => {
        expect(planView(plan({}, true), false, snap).held).toBe(true);
      });
    });

    describe("With applied true / false", () => {
      it("applied is true / false and revision is the plan's stored revision", () => {
        expect(planView(plan(), true, snap)).toMatchObject({ applied: true, revision: 4 });
        expect(planView(plan(), false, snap)).toMatchObject({ applied: false, revision: 4 });
      });
    });
  });

  describe("stateView (schedules)", () => {
    describe("With a schedule that has a Winter week, Away ignore and a child lock", () => {
      it("sends its document as the config document holds it", () => {
        const document: RawSchedule = {
          id: "main",
          name: "Main",
          week: WEEK,
          seasons: { winter: [{ days: "all", temperature: { "00:00": 18, "06:30": 21.5 } }] },
          house_modes: { away: "ignore" },
          child_lock: "when_away",
        };
        const [schedule] = validateConfig({
          schedules: [document],
          default_schedule: "main",
        }).schedules;
        if (schedule === undefined) throw new Error("no schedule");
        const view = viewOf({
          schedules: [{ id: "main", name: "Main", document: scheduleToRaw(schedule) }],
        });
        expect(view.schedules).toEqual([{ id: "main", name: "Main", document }]);
      });
    });

    describe("With a default schedule", () => {
      it("sends defaultScheduleId", () => {
        const view = viewOf({
          schedules: [scheduleEntry("main", "Main")],
          defaultScheduleId: "main",
        });
        expect(view.defaultScheduleId).toBe("main");
      });
    });

    describe("With no schedule", () => {
      it("sends an empty list and leaves defaultScheduleId out", () => {
        const view = viewOf({ schedules: [], defaultScheduleId: undefined });
        expect(view.schedules).toEqual([]);
        expect(Object.hasOwn(view, "defaultScheduleId")).toBe(false);
      });
    });

    describe("With an unreadable config", () => {
      it("sends no schedule, no defaultScheduleId and no presets", () => {
        const view = viewOf({ configState: "unreadable", revision: 0 });
        expect(view.schedules).toEqual([]);
        expect(Object.hasOwn(view, "defaultScheduleId")).toBe(false);
        expect(Object.hasOwn(view, "presets")).toBe(false);
      });
    });
  });

  describe("stateView (seasons and modes)", () => {
    describe("With every setting set", () => {
      const seasons = {
        starts: [
          { from: "10-01", season: "winter" },
          { from: "05-01", season: "summer" },
        ],
        outdoor: {
          source: "ha:sensor.outside",
          method: "min",
          window_h: 12,
          threshold_c: 12.5,
          hysteresis_c: 1.5,
          fallback: "off",
        },
      } as const;
      const season_off = {
        action: "off",
        target: "eco",
        manual_change: "ignore",
      } as const;
      const house_modes = {
        presence: {
          trackers: ["ha:person.igor"],
          home_zones: ["ha:zone.home"],
          near_zones: ["ha:zone.near_home"],
          keep_home: ["ha:input_boolean.guests"],
          unreporting: "home",
        },
        away: {
          delay_min: 45,
          quiet_hours: { from: "23:00", to: "06:00" },
          target: "eco",
          notify: true,
          end_delay_min: 10,
        },
        vacation: {
          after_away_h: 48,
          target: 9,
          end: "arrival",
          calendar: "ha:calendar.family",
          calendar_match: "Trip",
        },
        forced_until: "cleared",
      } as const;

      it("sends the three parts as the config document holds them", () => {
        const { settings } = validateConfig({ settings: { seasons, season_off, house_modes } });
        const names = { "ha:person.igor": "Igor" };
        const view = viewOf({
          seasonsAndModes: seasonsAndModesToRaw(settings),
          settingNames: names,
        });
        expect(view.seasonsAndModes).toEqual({ seasons, season_off, house_modes });
        expect(view.settingNames).toEqual(names);
      });
    });

    describe("With an unreadable config", () => {
      it("leaves them out", () => {
        const view = viewOf({ configState: "unreadable", revision: 0 });
        expect(Object.hasOwn(view, "seasonsAndModes")).toBe(false);
        expect(view.settingNames).toEqual({});
      });
    });
  });

  describe("stateView (house mode)", () => {
    const { verdict } = PLANNED_VACATION;
    const houseOf = (over: Partial<HouseStatus>): StateView["houseMode"] =>
      viewOf({ houseMode: { ...PLANNED_VACATION, ...over } }).houseMode;
    const event = {
      title: "Vacation in Rome",
      from: Date.UTC(2026, 11, 24, 23, 0, 0),
      until: Date.UTC(2026, 11, 27, 23, 0, 0),
    };

    describe("With trackers at home, near, away, silent and missing", () => {
      it("sends each status and whether it counts as home", () => {
        const trackers = [
          { ref: "ha:person.a", status: "home", countsHome: true },
          { ref: "ha:person.b", status: "near", countsHome: false },
          { ref: "ha:person.c", status: "away", countsHome: false },
          { ref: "ha:person.d", status: "not_reporting", countsHome: true },
          { ref: "ha:person.e", status: "missing", countsHome: undefined },
        ] as const;
        const sent = houseOf({ verdict: { ...verdict, trackers } })?.trackers;
        expect(sent).toStrictEqual([
          ...trackers.slice(0, 4),
          { ref: "ha:person.e", status: "missing" },
        ]);
      });
    });

    describe("With keep-home entities on, off and not known", () => {
      it("sends each and whether it is on", () => {
        const keepHome = [
          { ref: "ha:switch.a", on: true },
          { ref: "ha:switch.b", on: false },
          { ref: "ha:switch.c", on: undefined },
        ];
        expect(houseOf({ verdict: { ...verdict, keepHome } })?.keepHome).toStrictEqual([
          { ref: "ha:switch.a", on: true },
          { ref: "ha:switch.b", on: false },
          { ref: "ha:switch.c" },
        ]);
      });
    });

    describe("With a house that stays warm after a Vacation", () => {
      it("sends until when, and leaves it out otherwise", () => {
        const at = Date.UTC(2026, 11, 18, 14, 0, 0);
        expect(houseOf({ warmUntil: at })?.warmUntil).toBe(at);
        expect(Object.hasOwn(houseOf({}) ?? {}, "warmUntil")).toBe(false);
      });
    });

    describe("With an arrival waiting, or a pause", () => {
      it("sends when it ends", () => {
        const at = Date.UTC(2026, 11, 18, 14, 0, 0);
        const waiting = houseOf({ awayEndsAt: at });
        expect(waiting?.awayEndsAt).toBe(at);
        expect(Object.hasOwn(waiting ?? {}, "pausedUntil")).toBe(false);
        const paused = houseOf({ pausedUntil: at });
        expect(paused?.pausedUntil).toBe(at);
        expect(Object.hasOwn(paused ?? {}, "awayEndsAt")).toBe(false);
      });
    });

    describe("With an event taken", () => {
      it("sends its title, dates and whether its Vacation began, beside a range by hand", () => {
        const waiting = { event, startedAt: undefined, until: event.until };
        const { planned } = PLANNED_VACATION;
        expect(houseOf({ calendar: waiting })).toMatchObject({ planned });
        expect(houseOf({ calendar: waiting })?.calendar).toStrictEqual(event);
        const startedAt = event.from + 60_000;
        const began = houseOf({ calendar: { ...waiting, startedAt }, vacationEnd: "arrival" });
        expect(began?.calendar).toStrictEqual({ ...event, startedAt });
        expect(began?.vacationEnd).toBe("arrival");
      });
    });

    describe("With a calendar set", () => {
      it("says whether it was read, beside the event taken", () => {
        const calendar = { event, startedAt: undefined, until: event.until };
        for (const calendarRead of ["read", "unread", "unavailable"] as const) {
          expect(houseOf({ calendarRead })).toMatchObject({ calendarRead });
          expect(houseOf({ calendarRead, calendar })?.calendar).toStrictEqual(event);
        }
      });
    });

    describe("With no calendar set", () => {
      it("leaves out whether one was read", () => {
        expect(Object.hasOwn(houseOf({}) ?? {}, "calendarRead")).toBe(false);
      });
    });

    describe("With another event that takes over at its end", () => {
      it("sends the end of that one", () => {
        const until = event.until + 3 * 24 * 60 * 60 * 1000;
        const calendar = { event, startedAt: undefined, until };
        expect(houseOf({ calendar })?.calendar).toStrictEqual({ ...event, until });
      });
    });
  });

  describe("stateView (outdoor)", () => {
    describe("With the method average", () => {
      it("sends the average and the lowest value", () => {
        expect(viewOf({ season: FORCED_SUMMER }).season?.outdoor).toMatchObject({
          method: "average",
          celsius: 13.1,
          lowest: 9.4,
        });
      });
    });
  });

  describe("stateView (presets)", () => {
    describe("With house Comfort 20 and a room with its own Comfort 21", () => {
      const own = { ...HOUSE_PRESETS, comfort: 21 };
      const view = (): StateView =>
        viewOf({
          presets: HOUSE_PRESETS,
          rooms: [room("living", { presets: own, presetTargets: { ...own, boost: 22 } })],
        });

      it("sends Comfort 20 for the house", () => {
        expect(view().presets).toEqual({ comfort: 20, eco: 17, frost: 7, boost: 23 });
      });

      it("sends what choosing a preset saves beside them", () => {
        expect(view().rooms[0]?.presetTargets).toEqual({ ...own, boost: 22 });
      });

      it("sends Comfort 21 and the house's other presets for the room", () => {
        expect(view().rooms[0]?.presets).toEqual({ comfort: 21, eco: 17, frost: 7, boost: 23 });
      });
    });
  });
});

function network(id: string, over: Partial<HeatNetworkStatus> = {}): HeatNetworkStatus {
  return {
    networkId: id,
    name: `Wing ${id.toUpperCase()}`,
    implicit: false,
    on: true,
    since: 5000,
    reason: "demand",
    want: true,
    stale: false,
    armed: true,
    rooms: [{ roomId: "living", reason: "below_target" }],
    outputs: [{ entity: `switch.boiler_${id}`, invert: false, entityState: "off" }],
    ...over,
  };
}

describe("views (heat)", () => {
  describe("stateView", () => {
    describe("With two networks, one output each, entityState off", () => {
      const view = viewOf({ heat: [network("a"), network("b", { on: false, reason: "idle" })] });
      it("heatNetworks carries id, name, implicit, armed, on, reason, since, stale, rooms and outputs", () => {
        expect(view.heatNetworks).toEqual([
          {
            id: "a",
            name: "Wing A",
            implicit: false,
            armed: true,
            on: true,
            reason: "demand",
            since: 5000,
            stale: false,
            rooms: [{ roomId: "living", reason: "below_target" }],
            outputs: [{ entity: "switch.boiler_a", invert: false, entityState: "off" }],
          },
          expect.objectContaining({ id: "b", on: false, reason: "idle" }),
        ]);
      });
    });
    describe("With an output whose state was not read", () => {
      it("leaves entityState out", () => {
        const [first] =
          viewOf({
            heat: [
              network("a", {
                outputs: [{ entity: "switch.x", invert: true, entityState: undefined }],
              }),
            ],
          }).heatNetworks ?? [];
        expect(first?.outputs).toEqual([{ entity: "switch.x", invert: true }]);
      });
    });
    describe("With the implicit network", () => {
      const implicit = network("house", {
        name: "House",
        implicit: true,
        armed: false,
        outputs: [],
      });
      it("names it Дом in language ru", () => {
        expect(viewOf({ language: "ru", heat: [implicit] }).heatNetworks?.[0]?.name).toBe("Дом");
      });
      it("names it House in language en", () => {
        expect(viewOf({ language: "en", heat: [implicit] }).heatNetworks?.[0]?.name).toBe("House");
      });
    });
    describe("With heat undefined", () => {
      it("leaves heatNetworks out", () => {
        expect(Object.hasOwn(viewOf({ heat: undefined }), "heatNetworks")).toBe(false);
      });
    });
    describe("With a room whose request calls a for frost_floor, held off by window", () => {
      it("its heatRequest is calling, reason frost_floor, counted, heldOff window, undecided false, networks { a: frost_floor }", () => {
        const heatRequest = {
          calling: true,
          reason: "frost_floor",
          counted: true,
          heldOff: "window",
          undecided: false,
          temperature: 4.5,
          networks: { a: "frost_floor" },
          implausible: [],
        } as const;
        const [view] = viewOf({
          rooms: [room("living", { status: status("living", [], { heatRequest }) })],
        }).rooms;
        expect(view?.heatRequest).toEqual({
          calling: true,
          reason: "frost_floor",
          counted: true,
          heldOff: "window",
          undecided: false,
          networks: { a: "frost_floor" },
          implausible: [],
        });
      });
    });
    describe("With a room whose request does not call", () => {
      it("leaves reason and heldOff out", () => {
        const heatRequest = {
          calling: false,
          reason: undefined,
          counted: true,
          heldOff: undefined,
          undecided: false,
          temperature: 20,
          networks: {},
          implausible: [],
        } as const;
        const [view] = viewOf({
          rooms: [room("living", { status: status("living", [], { heatRequest }) })],
        }).rooms;
        expect(view?.heatRequest).toEqual({
          calling: false,
          counted: true,
          undecided: false,
          networks: {},
          implausible: [],
        });
      });
    });
    describe("With an implausible valve", () => {
      it("the view's heatRequest.implausible lists its id", () => {
        const heatRequest = {
          calling: false,
          reason: undefined,
          counted: true,
          heldOff: undefined,
          undecided: false,
          temperature: 21.2,
          networks: {},
          implausible: [A],
        } as const;
        const [view] = viewOf({
          rooms: [room("living", { status: status("living", [], { heatRequest }) })],
        }).rooms;
        expect(view?.heatRequest?.implausible).toEqual([A]);
      });
    });
    describe("With a valve in b from its valve entry", () => {
      it("its view gives heatNetwork b, heatNetworkSource valve", () => {
        const withNetwork = snapshot({
          rooms: [
            room("living", {
              valveIds: [A],
              status: status("living", [
                valveStatus(A, { heatNetwork: "b", heatNetworkSource: "valve" }),
              ]),
            }),
          ],
          memberships: { [A]: "managed" },
          devices: [device(A, { membership: "managed" })],
        });
        const valve = stateView(withNetwork).valves.find((v) => v.valveId === A);
        expect(valve).toMatchObject({ heatNetwork: "b", heatNetworkSource: "valve" });
      });
    });
    describe("With a valve in no network", () => {
      it("leaves heatNetwork and heatNetworkSource out", () => {
        const valve = stateView(oneRoom()).valves.find((v) => v.valveId === A);
        expect(Object.hasOwn(valve ?? {}, "heatNetwork")).toBe(false);
        expect(Object.hasOwn(valve ?? {}, "heatNetworkSource")).toBe(false);
      });
    });
    describe("With a heat_output_not_armed problem of network a, named Wing A", () => {
      it("names it Wing A", () => {
        const view = viewOf({
          heat: [network("a")],
          problems: [problem("heat_output_not_armed", { kind: "heat_network", id: "a" })],
        });
        expect(view.problems[0]?.name).toBe("Wing A");
      });
    });
    describe("With a problem of the implicit network, in language ru", () => {
      it("names it Дом", () => {
        const view = viewOf({
          language: "ru",
          heat: [network("house", { name: "House", implicit: true, outputs: [] })],
          problems: [problem("heat_fail_safe", { kind: "heat_network", id: "house" })],
        });
        expect(view.problems[0]?.name).toBe("Дом");
      });
    });
    describe("With a problem of an unknown network or an entity", () => {
      it("names it by its id", () => {
        const view = viewOf({
          problems: [
            problem("heat_output_max_on", { kind: "heat_network", id: "gone" }),
            problem("heat_output_missing", { kind: "entity", id: "switch.boiler" }),
          ],
        });
        expect(view.problems.map((p) => p.name)).toEqual(["gone", "switch.boiler"]);
      });
    });
  });
});

describe("views", () => {
  const SENSOR_REF = "ha:sensor.bedroom";
  const CONTACT_REF = "ha:binary_sensor.bedroom_window";
  const DOOR_REF = "ha:binary_sensor.hall_door";
  const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

  function sensorSnapshot(over: Partial<SensorSnapshot> = {}): SensorSnapshot {
    return {
      sensorId: SENSOR_REF,
      ref: SENSOR_REF,
      name: "Bedroom temperature",
      celsius: 21.4,
      seenAt: NOW - 3 * 60 * 1000,
      pending: false,
      unobservable: false,
      ...over,
    };
  }

  function contactSnapshot(over: Partial<ContactSnapshot> = {}): ContactSnapshot {
    return { contactId: CONTACT_REF, ref: CONTACT_REF, open: true, battery: 40, ...over };
  }

  /** The bedroom with valve A, the sensor at weight 2 and the window contact. */
  function bedroom(over: Partial<RoomStatusSnapshot> = {}, roomOver: Partial<RoomSnapshot> = {}) {
    return snapshot({
      rooms: [
        room("bedroom", {
          valveIds: [A],
          sensors: [{ ref: SENSOR_REF, weight: 2 }],
          contacts: [{ ref: CONTACT_REF, role: "window" }],
          status: status("bedroom", [valveStatus(A)], { usedSensors: [SENSOR_REF], ...over }),
          ...roomOver,
        }),
      ],
      memberships: { [A]: "managed" },
      devices: [device(A, { membership: "managed" })],
      sensors: [sensorSnapshot()],
      contacts: [contactSnapshot()],
      entityNames: {
        "sensor.bedroom": "Bedroom temperature",
        "binary_sensor.bedroom_window": "Bedroom window",
        "binary_sensor.hall_door": "Hall door",
      },
    });
  }

  describe("stateView (room sensors)", () => {
    describe("With a sensor at 21.4 seen 3 min ago, weight 2", () => {
      it("lists it with its HA name, weight 2, celsius 21.4, seenAt, leftOut false", () => {
        expect(stateView(bedroom()).rooms[0]?.sensors).toEqual([
          {
            ref: SENSOR_REF,
            name: "Bedroom temperature",
            weight: 2,
            celsius: 21.4,
            seenAt: NOW - 3 * 60 * 1000,
            leftOut: false,
          },
        ]);
      });
    });

    describe("With the core leaving the sensor out (not among the used sensors)", () => {
      it("lists it with leftOut true", () => {
        const view = stateView(bedroom({ usedSensors: [] }));
        expect(view.rooms[0]?.sensors[0]?.leftOut).toBe(true);
      });
    });
  });

  describe("stateView (room contacts)", () => {
    describe("With an open window contact at 40 % battery", () => {
      it("lists it with its HA name, role window, open true, battery 40", () => {
        expect(stateView(bedroom()).rooms[0]?.contacts).toEqual([
          { ref: CONTACT_REF, name: "Bedroom window", role: "window", open: true, battery: 40 },
        ]);
      });
    });

    describe("With an inner_door contact", () => {
      it("lists it with role inner_door", () => {
        const base = bedroom({}, { contacts: [{ ref: DOOR_REF, role: "inner_door" }] });
        const view = stateView({
          ...base,
          contacts: [contactSnapshot({ contactId: DOOR_REF, ref: DOOR_REF, battery: undefined })],
        });
        expect(view.rooms[0]?.contacts).toEqual([
          { ref: DOOR_REF, name: "Hall door", role: "inner_door", open: true },
        ]);
      });
    });
  });

  describe("stateView (room options)", () => {
    describe("With limits, override_max_h 6 and house_modes ignore", () => {
      const view = (): RoomView | undefined =>
        stateView(
          bedroom(
            { limits: { min: 17, max: 24 } },
            { limits: { minC: 17, maxC: 24 }, overrideMaxMs: 6 * HOUR_MS, houseModes: "ignore" },
          ),
        ).rooms[0];

      it("sends limits { minC, maxC }, overrideMaxMs 6 h, houseModes ignore", () => {
        expect(view()).toMatchObject({
          limits: { minC: 17, maxC: 24 },
          overrideMaxMs: 6 * HOUR_MS,
          houseModes: "ignore",
        });
      });

      it("sends minTemp/maxTemp as the override limits (guard)", () => {
        expect(view()).toMatchObject({ minTemp: 17, maxTemp: 24 });
      });
    });

    describe("With no limits and no longest override", () => {
      it("leaves limits and overrideMaxMs out", () => {
        const view = stateView(bedroom()).rooms[0];
        expect(view).toBeDefined();
        expect(Object.hasOwn(view ?? {}, "limits")).toBe(false);
        expect(Object.hasOwn(view ?? {}, "overrideMaxMs")).toBe(false);
      });
    });

    describe("With a next change end at 18:00 in the room snapshot", () => {
      it("sends nextChangeEndAt in epoch milliseconds", () => {
        const end = Date.UTC(2026, 11, 16, 18, 0, 0);
        const view = stateView(bedroom({}, { nextChangeEndAt: end })).rooms[0];
        expect(view?.nextChangeEndAt).toBe(end);
      });
    });

    describe("With no next change end", () => {
      it("leaves nextChangeEndAt out", () => {
        const view = stateView(bedroom({}, { nextChangeEndAt: undefined })).rooms[0];
        expect(view).toBeDefined();
        expect(Object.hasOwn(view ?? {}, "nextChangeEndAt")).toBe(false);
      });
    });
  });

  describe("stateView (valves)", () => {
    const valveOf = (base: Snapshot, over: Partial<DeviceSnapshot>): ValveView | undefined =>
      stateView({ ...base, devices: [device(A, { membership: "managed", ...over })] }).valves[0];

    describe('With firmware "1.3.0" and heardAt', () => {
      it("sends both", () => {
        expect(valveOf(bedroom(), { firmware: "1.3.0", heardAt: NOW })).toMatchObject({
          firmware: "1.3.0",
          heardAt: NOW,
        });
      });
    });

    describe("With the valve reporting sensor source external", () => {
      it("sends reads external", () => {
        expect(valveOf(bedroom(), { sensorSource: "external" })?.reads).toBe("external");
      });
    });

    describe("With the valve reporting sensor source internal, in a room with sensors", () => {
      it("sends reads own", () => {
        expect(valveOf(bedroom(), { sensorSource: "internal" })?.reads).toBe("own");
      });
    });

    describe("With a valve that has not reported its sensor source", () => {
      it("leaves reads out", () => {
        const view = valveOf(bedroom(), { sensorSource: undefined });
        expect(view).toBeDefined();
        expect(Object.hasOwn(view ?? {}, "reads")).toBe(false);
      });
    });
  });

  describe("stateView (problem names)", () => {
    describe("With contact_unavailable for ha:binary_sensor.bedroom_window", () => {
      it("names it by its HA friendly name", () => {
        const view = stateView({
          ...bedroom(),
          problems: [problem("contact_unavailable", { kind: "sensor", id: CONTACT_REF })],
        });
        expect(view.problems[0]?.name).toBe("Bedroom window");
      });
    });

    describe("With contact_battery_low for a contact the room lists", () => {
      const view = (): StateView =>
        stateView({
          ...bedroom(),
          problems: [problem("contact_battery_low", { kind: "sensor", id: CONTACT_REF })],
        });

      it("names it by its HA friendly name", () => {
        expect(view().problems[0]?.name).toBe("Bedroom window");
      });

      it("marks the room hasProblem", () => {
        expect(view().rooms[0]?.hasProblem).toBe(true);
      });
    });

    describe("With heat_output_missing for an entity HA names", () => {
      it("names it by its HA name", () => {
        const view = stateView({
          ...snapshot({ entityNames: { "switch.boiler": "Boiler" } }),
          problems: [problem("heat_output_missing", { kind: "entity", id: "switch.boiler" })],
        });
        expect(view.problems[0]?.name).toBe("Boiler");
      });
    });

    describe("With an entity subject HA does not name", () => {
      it("names it by its id (guard)", () => {
        const view = viewOf({
          problems: [problem("notify_service_missing", { kind: "entity", id: "mobile_app_x" })],
        });
        expect(view.problems[0]?.name).toBe("mobile_app_x");
      });
    });
  });

  describe("noticeText (contacts)", () => {
    describe("With contact_battery_low for ha:binary_sensor.bedroom_window", () => {
      it("starts the message with the contact's HA friendly name", () => {
        const text = noticeText(
          {
            kind: "contact_battery_low",
            subject: { kind: "sensor", id: CONTACT_REF },
            severity: "warning",
            data: { battery: "15" },
          },
          bedroom(),
        );
        expect(text.message.startsWith("Bedroom window: ")).toBe(true);
      });
    });
  });
});

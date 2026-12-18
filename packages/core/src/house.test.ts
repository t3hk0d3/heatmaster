import { describe, expect, it } from "vitest";
import { makeConfig, makeMembership, makeSnapshot, weekOf } from "../test/builders.ts";
import {
  byCodeUnit,
  mergeSeasonOff,
  NO_SEASON_OFF_PATCH,
  NO_WINDOW_PATCH,
  membershipFrom,
  resolveRooms,
  roomOfValves,
  roomsOf,
  sameMembership,
  scheduleLabelId,
  scheduleLabelName,
  type AreaMembership,
} from "./house.ts";
import { FRESH_STORED } from "./ledger.ts";
import type { StoredConfig } from "./ledger.ts";
import { DEFAULT_SEASON_OFF, DEFAULT_WINDOW_SETTINGS } from "./model.ts";
import type { Config, Room, RoomEntry, Schedule } from "./model.ts";

const A = "z2m:0x00124b0000000001";
const B = "z2m:0x00124b0000000002";

const NO_PRESETS = { comfort: undefined, eco: undefined, frost: undefined, boost: undefined };
const OFFICE_SENSOR = { ref: "ha:sensor.office", weight: 2 };
const NIGHT: Schedule = {
  id: "night",
  name: "Night",
  defaultWeek: weekOf([]),
  seasons: {},
  houseModes: {},
  childLock: undefined,
};

/** The builder config (default schedule `default`) plus `night`, with the given entries. */
function configWith(entries: Readonly<Record<string, RoomEntry>>): Config {
  const config = makeConfig();
  return {
    ...config,
    schedules: [...config.schedules, NIGHT],
    rooms: new Map(Object.entries(entries)),
  };
}

const OFFICE_ENTRY: RoomEntry = {
  scheduleId: "night",
  sensors: [OFFICE_SENSOR],
  presets: { ...NO_PRESETS, comfort: 22 },
  overrideEnd: undefined,
  overrideDurationMs: undefined,
  contacts: [],
  window: NO_WINDOW_PATCH,
  seasonOff: NO_SEASON_OFF_PATCH,
  houseModeChange: undefined,
  childLock: undefined,
  heatNetwork: undefined,
  heatRequest: "count",
  limits: undefined,
  overrideMaxMs: undefined,
  houseModes: undefined,
};

function storedWith(config: Config): StoredConfig {
  return { ...FRESH_STORED, config, revision: 1 };
}

describe("house", () => {
  describe("byCodeUnit", () => {
    describe("With ids in mixed case and with a letter outside ASCII", () => {
      it("sorts them by UTF-16 code unit, not by locale", () => {
        expect(["b", "é", "B", "a", "z"].sort(byCodeUnit)).toEqual(["B", "a", "b", "z", "é"]);
      });
    });
  });

  describe("roomOfValves", () => {
    const roomWith = (id: string, valveIds: readonly string[]): Room => ({
      id,
      name: id,
      scheduleId: "day",
      valves: valveIds.map((valveId) => ({ valveId })),
      sensors: [],
      presets: NO_PRESETS,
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
    });

    describe("With rooms that each list their own valves", () => {
      it("maps every valve to its room", () => {
        expect(roomOfValves([roomWith("hall", [A]), roomWith("office", [B])])).toEqual(
          new Map([
            [A, "hall"],
            [B, "office"],
          ]),
        );
      });
    });

    describe("With a valve two rooms list", () => {
      it("keeps the first room", () => {
        expect(roomOfValves([roomWith("hall", [A]), roomWith("office", [A])]).get(A)).toBe("hall");
      });
    });
  });

  describe("scheduleLabelId", () => {
    describe('With "day"', () => {
      it('returns "heatmaster_schedule_day"', () => {
        expect(scheduleLabelId("day")).toBe("heatmaster_schedule_day");
      });
    });
    describe('With "work-week"', () => {
      it('returns "heatmaster_schedule_work_week"', () => {
        expect(scheduleLabelId("work-week")).toBe("heatmaster_schedule_work_week");
      });
    });
  });

  describe("scheduleLabelName", () => {
    describe('With "Night"', () => {
      it('returns "Heatmaster: Night"', () => {
        expect(scheduleLabelName("Night")).toBe("Heatmaster: Night");
      });
    });
  });

  describe("membershipFrom", () => {
    describe("With two areas each holding one supported valve", () => {
      const snapshot = makeSnapshot({
        areas: { hall: { name: "Hall" }, study: { name: "Study" } },
        valveAreas: { [A]: "hall", [B]: "study" },
      });
      const view = membershipFrom(snapshot, new Set([A, B]), undefined);
      it("rooms holds both areas, each with its valve", () => {
        expect([...view.membership.rooms].map(([id, r]) => [id, r.valveIds])).toEqual([
          ["hall", [A]],
          ["study", [B]],
        ]);
      });
      it("each room's name is its area's name", () => {
        expect(view.membership.rooms.get("hall")?.name).toBe("Hall");
        expect(view.membership.rooms.get("study")?.name).toBe("Study");
      });
    });

    describe("With two valves in one area, given in descending id order", () => {
      it("the room lists them in ascending id order", () => {
        const snapshot = makeSnapshot({
          areas: { hall: {} },
          valveAreas: { [B]: "hall", [A]: "hall" },
        });
        const view = membershipFrom(snapshot, new Set([B, A]), undefined);
        expect(view.membership.rooms.get("hall")?.valveIds).toEqual([A, B]);
      });
    });

    describe("With a valve whose device has no area", () => {
      const view = membershipFrom(
        makeSnapshot({ valveAreas: { [A]: null } }),
        new Set([A]),
        undefined,
      );
      it("the valve is in no room", () => {
        expect(view.membership.rooms.size).toBe(0);
      });
      it("unplaced gives it no_area", () => {
        expect(view.unplaced.get(A)).toBe("no_area");
      });
    });

    describe("With a valve in an area labelled heatmaster_ignore", () => {
      const view = membershipFrom(
        makeSnapshot({
          areas: { attic: { labels: ["heatmaster_ignore"] } },
          valveAreas: { [A]: "attic" },
        }),
        new Set([A]),
        undefined,
      );
      it("the area is not a room", () => {
        expect(view.membership.rooms.has("attic")).toBe(false);
      });
      it("unplaced gives the valve ignored_area", () => {
        expect(view.unplaced.get(A)).toBe("ignored_area");
      });
      it("ignored lists the area", () => {
        expect(view.membership.ignored).toEqual(["attic"]);
      });
    });

    describe("With an area labelled heatmaster_ignore that holds no valve", () => {
      it("ignored lists the area", () => {
        const view = membershipFrom(
          makeSnapshot({ areas: { shed: { labels: ["heatmaster_ignore"] }, ab: {} } }),
          new Set(),
          undefined,
        );
        expect(view.membership.ignored).toEqual(["shed"]);
      });
    });

    describe("With an area that holds only sensors", () => {
      it("it is not a room", () => {
        const view = membershipFrom(
          makeSnapshot({
            areas: { cellar: {} },
            entities: { "sensor.cellar_temp": { areaId: "cellar" } },
          }),
          new Set(),
          undefined,
        );
        expect(view.membership.rooms.size).toBe(0);
      });
    });

    describe("With a device in an area whose id is not in valveIds", () => {
      const view = membershipFrom(
        makeSnapshot({ areas: { hall: {} }, valveAreas: { [A]: "hall" } }),
        new Set(),
        undefined,
      );
      it("it is in no room and not in unplaced", () => {
        expect(view.membership.rooms.size).toBe(0);
        expect(view.unplaced.has(A)).toBe(false);
      });
    });

    describe("With a valve HA has no device for, that previous put in a room whose area still exists", () => {
      const view = membershipFrom(
        makeSnapshot({ areas: { hall: {} } }),
        new Set([A]),
        makeMembership({ hall: [A] }),
      );
      it("it stays in that room", () => {
        expect(view.membership.rooms.get("hall")?.valveIds).toEqual([A]);
      });
      it("notInHa lists it", () => {
        expect(view.notInHa).toEqual([A]);
      });
    });

    describe("With the same valve and previous undefined", () => {
      it("unplaced gives it not_in_ha", () => {
        const view = membershipFrom(makeSnapshot({ areas: { hall: {} } }), new Set([A]), undefined);
        expect(view.unplaced.get(A)).toBe("not_in_ha");
      });
    });

    describe("With the same valve whose previous area now carries heatmaster_ignore", () => {
      it("unplaced gives it not_in_ha", () => {
        const view = membershipFrom(
          makeSnapshot({ areas: { hall: { labels: ["heatmaster_ignore"] } } }),
          new Set([A]),
          makeMembership({ hall: [A] }),
        );
        expect(view.unplaced.get(A)).toBe("not_in_ha");
      });
    });

    describe("With a valve whose device names an area missing from the area registry", () => {
      it("it is kept in its previous room and listed in notInHa", () => {
        const view = membershipFrom(
          makeSnapshot({ areas: { hall: {} }, valveAreas: { [A]: "gone" } }),
          new Set([A]),
          makeMembership({ hall: [A] }),
        );
        expect(view.membership.rooms.get("hall")?.valveIds).toEqual([A]);
        expect(view.notInHa).toEqual([A]);
      });
    });

    describe("With an area renamed since previous", () => {
      it("the room carries the new name", () => {
        const view = membershipFrom(
          makeSnapshot({ areas: { hall: { name: "Entrance" } }, valveAreas: { [A]: "hall" } }),
          new Set([A]),
          makeMembership({ hall: [A] }),
        );
        expect(view.membership.rooms.get("hall")?.name).toBe("Entrance");
      });
    });
  });

  describe("sameMembership", () => {
    const base = (): AreaMembership => makeMembership({ hall: [A], study: [B] }, ["attic"]);
    describe("With equal rooms, names, valves and ignored lists", () => {
      it("returns true", () => {
        expect(sameMembership(base(), base())).toBe(true);
      });
    });
    describe("With one valve moved to another room", () => {
      it("returns false", () => {
        expect(sameMembership(base(), makeMembership({ hall: [B], study: [A] }, ["attic"]))).toBe(
          false,
        );
      });
    });
    describe("With an area renamed", () => {
      it("returns false", () => {
        const renamed: AreaMembership = {
          ...base(),
          rooms: new Map([...base().rooms, ["hall", { name: "Entrance", valveIds: [A] }]]),
        };
        expect(sameMembership(base(), renamed)).toBe(false);
      });
    });
    describe("With an ignored list that differs", () => {
      it("returns false", () => {
        expect(
          sameMembership(base(), makeMembership({ hall: [A], study: [B] }, ["attic", "shed"])),
        ).toBe(false);
      });
    });
    describe("With both undefined", () => {
      it("returns true", () => {
        expect(sameMembership(undefined, undefined)).toBe(true);
      });
    });
    describe("With one undefined", () => {
      it("returns false", () => {
        expect(sameMembership(base(), undefined)).toBe(false);
        expect(sameMembership(undefined, base())).toBe(false);
      });
    });
  });

  describe("mergeSeasonOff", () => {
    describe("With a patch of target 6 only", () => {
      const merged = mergeSeasonOff(
        { action: "off", target: { kind: "preset", preset: "eco" }, manualChange: "ignore" },
        { ...NO_SEASON_OFF_PATCH, target: { kind: "celsius", celsius: 6 } },
      );
      it("keeps the house action and manualChange", () => {
        expect([merged.action, merged.manualChange]).toEqual(["off", "ignore"]);
        expect(merged.target).toEqual({ kind: "celsius", celsius: 6 });
      });
    });
  });

  describe("resolveRooms", () => {
    describe("With an entry heat_request ignore and heat_network b", () => {
      it("gives the room heatRequest ignore and heatNetwork b", () => {
        const config = configWith({
          office: { ...OFFICE_ENTRY, heatRequest: "ignore", heatNetwork: "b" },
        });
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect([room?.heatRequest, room?.heatNetwork]).toEqual(["ignore", "b"]);
      });
    });

    describe("With an entry houseModes ignore", () => {
      it("gives the room houseModes ignore", () => {
        const config = configWith({ office: { ...OFFICE_ENTRY, houseModes: "ignore" } });
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.houseModes).toBe("ignore");
      });
    });

    describe("With no entry for the area, houseModes", () => {
      it("gives the room houseModes follow", () => {
        const room = resolveRooms(configWith({}), makeMembership({ hall: [A] })).rooms[0];
        expect(room?.houseModes).toBe("follow");
      });
    });

    describe("With no entry for the area", () => {
      it("gives the room heatRequest count and heatNetwork undefined", () => {
        const room = resolveRooms(configWith({}), makeMembership({ hall: [A] })).rooms[0];
        expect([room?.heatRequest, room?.heatNetwork]).toEqual(["count", undefined]);
      });
    });

    describe("With a room on the default schedule, which says always", () => {
      const room = (): Room | undefined => {
        const base = makeConfig();
        const config: Config = {
          ...base,
          schedules: base.schedules.map((schedule) =>
            schedule.id === base.defaultScheduleId
              ? { ...schedule, childLock: "always" }
              : schedule,
          ),
        };
        return resolveRooms(config, makeMembership({ hall: [A] })).rooms[0];
      };
      it("gives the room always from schedule", () => {
        expect([room()?.childLock, room()?.childLockSource]).toEqual(["always", "schedule"]);
      });
    });

    describe("With a room on its own schedule, which says when_away, and a default schedule on always", () => {
      it("gives the room when_away from schedule", () => {
        const base = configWith({ office: OFFICE_ENTRY });
        const config: Config = {
          ...base,
          schedules: base.schedules.map((schedule) => ({
            ...schedule,
            childLock: schedule.id === OFFICE_ENTRY.scheduleId ? "when_away" : "always",
          })),
        };
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect([room?.childLock, room?.childLockSource]).toEqual(["when_away", "schedule"]);
      });
    });

    describe("With a room whose entry says when_away", () => {
      it("gives the room when_away from room", () => {
        const config = configWith({ office: { ...OFFICE_ENTRY, childLock: "when_away" } });
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect([room?.childLock, room?.childLockSource]).toEqual(["when_away", "room"]);
      });
    });

    describe("With a house house_mode_change ignore and no room value", () => {
      it("gives the room ignore", () => {
        const base = configWith({ office: OFFICE_ENTRY });
        const config: Config = {
          ...base,
          settings: { ...base.settings, houseModeChange: "ignore" },
        };
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.houseModeChange).toBe("ignore");
      });
    });

    describe("With a room value resume_heating over a house ignore", () => {
      it("gives the room resume_heating", () => {
        const base = configWith({
          office: { ...OFFICE_ENTRY, houseModeChange: "resume_heating" },
        });
        const config: Config = {
          ...base,
          settings: { ...base.settings, houseModeChange: "ignore" },
        };
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.houseModeChange).toBe("resume_heating");
      });
    });

    describe("With a house action off and a room manual_change ignore", () => {
      it("gives the room action off and manualChange ignore", () => {
        const base = configWith({
          office: {
            ...OFFICE_ENTRY,
            seasonOff: { ...NO_SEASON_OFF_PATCH, manualChange: "ignore" },
          },
        });
        const config: Config = {
          ...base,
          settings: { ...base.settings, seasonOff: { ...DEFAULT_SEASON_OFF, action: "off" } },
        };
        const membership: AreaMembership = {
          rooms: new Map([["office", { name: "Office", valveIds: [A] }]]),
          ignored: [],
        };
        const room = resolveRooms(config, membership).rooms[0];
        expect([room?.seasonOff.action, room?.seasonOff.manualChange]).toEqual(["off", "ignore"]);
      });
    });

    describe("With membership {office: [v1]} and an entry for office naming night", () => {
      it("one Room office with the area's name, valve v1, schedule night, and the entry's sensors and presets", () => {
        const membership: AreaMembership = {
          rooms: new Map([["office", { name: "Office", valveIds: [A] }]]),
          ignored: [],
        };
        expect(resolveRooms(configWith({ office: OFFICE_ENTRY }), membership).rooms).toEqual([
          {
            id: "office",
            name: "Office",
            scheduleId: "night",
            valves: [{ valveId: A }],
            sensors: [OFFICE_SENSOR],
            presets: { ...NO_PRESETS, comfort: 22 },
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
            houseModes: "follow",
          },
        ]);
      });
    });

    describe("With an entry override_end manual and house timer 90 min", () => {
      it("the room has manual and 90 min", () => {
        const base = configWith({
          office: { ...OFFICE_ENTRY, overrideEnd: "manual", overrideDurationMs: undefined },
        });
        const config: Config = {
          ...base,
          settings: { ...base.settings, overrideEnd: "timer", overrideDurationMs: 90 * 60 * 1000 },
        };
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.overrideEnd).toBe("manual");
        expect(room?.overrideDurationMs).toBe(90 * 60 * 1000);
      });
    });

    describe("With no entry", () => {
      it("the room has the house values", () => {
        const base = configWith({});
        const config: Config = {
          ...base,
          settings: { ...base.settings, overrideEnd: "timer", overrideDurationMs: 90 * 60 * 1000 },
        };
        const room = resolveRooms(config, makeMembership({ hall: [A] })).rooms[0];
        expect(room?.overrideEnd).toBe("timer");
        expect(room?.overrideDurationMs).toBe(90 * 60 * 1000);
      });
    });

    describe("With a room that has no entry", () => {
      it("its schedule is the default and it has no sensor and no preset", () => {
        const resolved = resolveRooms(configWith({}), makeMembership({ hall: [A] }));
        expect(resolved.rooms).toEqual([
          {
            id: "hall",
            name: "hall",
            scheduleId: "default",
            valves: [{ valveId: A }],
            sensors: [],
            presets: NO_PRESETS,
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
            houseModes: "follow",
          },
        ]);
      });
    });

    describe("With a house limit of 2 h and a room limit of 4 h", () => {
      it("gives the room 4 h", () => {
        const base = configWith({
          office: { ...OFFICE_ENTRY, window: { ...NO_WINDOW_PATCH, limitMs: 4 * 60 * 60 * 1000 } },
        });
        const config: Config = {
          ...base,
          settings: {
            ...base.settings,
            window: { ...DEFAULT_WINDOW_SETTINGS, limitMs: 2 * 60 * 60 * 1000 },
          },
        };
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.window.limitMs).toBe(4 * 60 * 60 * 1000);
      });
    });

    describe('With a room limit of "none"', () => {
      it("gives the room no limit", () => {
        const config = configWith({
          office: { ...OFFICE_ENTRY, window: { ...NO_WINDOW_PATCH, limitMs: "none" } },
        });
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.window.limitMs).toBeUndefined();
      });
    });

    describe("With a room patch of temperature.enabled false only", () => {
      it("keeps the house drop and within", () => {
        const base = configWith({
          office: {
            ...OFFICE_ENTRY,
            window: {
              ...NO_WINDOW_PATCH,
              temperature: { ...NO_WINDOW_PATCH.temperature, enabled: false },
            },
          },
        });
        const house = {
          ...DEFAULT_WINDOW_SETTINGS.temperature,
          dropC: 0.8,
          withinMs: 10 * 60 * 1000,
        };
        const config: Config = {
          ...base,
          settings: {
            ...base.settings,
            window: { ...DEFAULT_WINDOW_SETTINGS, temperature: house },
          },
        };
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.window.temperature).toEqual({ ...house, enabled: false });
      });
    });

    describe("With an entry that lists contacts", () => {
      it("the room lists them", () => {
        const contacts = [{ ref: "ha:binary_sensor.door", role: "window" as const }];
        const config = configWith({ office: { ...OFFICE_ENTRY, contacts } });
        const room = resolveRooms(config, makeMembership({ office: [A] })).rooms[0];
        expect(room?.contacts).toEqual(contacts);
      });
    });

    describe("With an entry for an area that is no room", () => {
      const resolved = resolveRooms(
        configWith({ office: OFFICE_ENTRY, attic: OFFICE_ENTRY }),
        makeMembership({ office: [A] }),
      );
      it("unused lists it and no Room has its id", () => {
        expect(resolved.unused).toEqual(["attic"]);
        expect(resolved.rooms.map((room) => room.id)).toEqual(["office"]);
      });
    });

    describe("With a config with no schedule", () => {
      it("rooms is empty", () => {
        const config: Config = { ...configWith({}), schedules: [], defaultScheduleId: undefined };
        expect(resolveRooms(config, makeMembership({ hall: [A] })).rooms).toEqual([]);
      });
    });

    describe("With membership undefined", () => {
      it("rooms is empty and unused lists every entry", () => {
        const resolved = resolveRooms(
          configWith({ office: OFFICE_ENTRY, attic: OFFICE_ENTRY }),
          undefined,
        );
        expect(resolved.rooms).toEqual([]);
        expect(resolved.unused).toEqual(["office", "attic"]);
      });
    });
  });

  describe("roomsOf", () => {
    const stored = storedWith(configWith({ office: OFFICE_ENTRY }));

    describe("With house unlinked", () => {
      it("returns undefined", () => {
        expect(roomsOf("ok", stored, { kind: "unlinked" })).toBeUndefined();
      });
    });

    describe("With house frozen on a saved membership", () => {
      it("returns the rooms of the saved membership", () => {
        const saved = makeMembership({ office: [A], hall: [B] });
        const house = { kind: "frozen", membership: saved, reason: "link_down" } as const;
        expect(roomsOf("ok", stored, house)).toEqual(resolveRooms(stored.config, saved).rooms);
        expect(roomsOf("ok", stored, house)?.map((room) => room.id)).toEqual(["hall", "office"]);
      });
    });

    describe("With configState unreadable", () => {
      it("returns an empty list", () => {
        const house = { kind: "live", membership: makeMembership({ office: [A] }), notInHa: [] };
        expect(roomsOf("unreadable", stored, { ...house, kind: "live" })).toEqual([]);
      });
    });

    describe("With house live on a membership holding a managed valve", () => {
      it("returns the rooms of the live membership", () => {
        const live = makeMembership({ office: [A] });
        const rooms = roomsOf("ok", stored, { kind: "live", membership: live, notInHa: [] });
        expect(rooms).toEqual([
          {
            id: "office",
            name: "office",
            scheduleId: "night",
            valves: [{ valveId: A }],
            sensors: [OFFICE_SENSOR],
            presets: { ...NO_PRESETS, comfort: 22 },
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
            houseModes: "follow",
          },
        ]);
      });
    });
  });
});

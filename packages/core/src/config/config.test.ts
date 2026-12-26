import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { arbConfig, makeCalendarReading, validRaw } from "../../test/builders.ts";
import {
  ConfigError,
  EMPTY_CONFIG,
  configToRaw,
  effectivePresets,
  seasonsAndModesToRaw,
  sensorId,
  validateConfig,
} from "../index.ts";
import {
  DEFAULT_HEAT_DEMAND,
  DEFAULT_HEAT_OUTPUT,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_HOUSE_MODES,
  DEFAULT_SEASON_OFF,
  DEFAULT_SEASON_SETTINGS,
  DEFAULT_SETTINGS,
  DEFAULT_WINDOW_SETTINGS,
  absenceCelsius,
  houseModeSetting,
  seasonOffCelsius,
} from "../model.ts";
import { windowTargetCelsius } from "../model.ts";
import type { HouseModeSetting, WindowTarget } from "../model.ts";
import { NO_SEASON_OFF_PATCH, NO_WINDOW_PATCH, resolveRooms } from "../house.ts";
import { calendarStep } from "../vacation-calendar.ts";
import { MAX_CONTACTS, MAX_PRESENCE_REFS, MAX_SEASON_STARTS } from "./read.ts";

function resolveRoomsOf(config: Config): readonly Room[] {
  const rooms = new Map([
    ["living_room", { name: "Living room", valveIds: ["z2m:0x00124b0000000001"] }],
  ]);
  return resolveRooms(config, { rooms, ignored: [] }).rooms;
}
import type { Config, ConfigIssue, RawConfig, Room, SensorRef } from "../index.ts";

type Path = readonly (string | number)[];

/** A copy of the valid document with the value at `path` replaced. */
function patched(path: Path, value: unknown): Record<string, unknown> {
  const doc = structuredClone(validRaw()) as Record<string, unknown>;
  let node: unknown = doc;
  path.slice(0, -1).forEach((step) => {
    node = (node as Record<string | number, unknown>)[step];
  });
  const last = path[path.length - 1];
  if (last === undefined) throw new Error("empty path");
  (node as Record<string | number, unknown>)[last] = value;
  return doc;
}

/** A copy of the valid document with the key at `path` removed. */
function removed(path: Path): Record<string, unknown> {
  const doc = patched(path, 0);
  let node: unknown = doc;
  path.slice(0, -1).forEach((step) => {
    node = (node as Record<string | number, unknown>)[step];
  });
  const last = path[path.length - 1];
  if (last === undefined) throw new Error("empty path");
  Reflect.deleteProperty(node as object, last);
  return doc;
}

function issuesOf(raw: unknown): readonly ConfigIssue[] {
  try {
    validateConfig(raw);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues;
  }
  throw new Error("validateConfig did not throw");
}

function codesOf(raw: unknown): readonly string[] {
  return issuesOf(raw).map((issue) => issue.code);
}

function expectIssue(raw: unknown, code: string, path?: string): void {
  const issues = issuesOf(raw);
  expect(issues).toContainEqual(
    expect.objectContaining(path === undefined ? { code } : { code, path }),
  );
}

const ROOM = ["rooms", "living_room"] as const;
const SENSORS = [...ROOM, "sensors"] as const;
const WEEK = ["schedules", 0, "week"] as const;
const BLOCK = [...WEEK, 0] as const;
const PLAN = [...BLOCK, "temperature"] as const;
const DAYS = [...BLOCK, "days"] as const;

function onlyRoom(edit: Record<string, unknown>): Record<string, unknown> {
  return patched([...ROOM], { ...(validRaw().rooms?.living_room as object), ...edit });
}

/** The valid document with `rooms` replaced. */
function withRooms(rooms: unknown): Record<string, unknown> {
  return { ...validRaw(), rooms };
}

/** A week whose every day is eco all day. */
const ECO_WEEK = [{ days: "all", temperature: { "00:00": "eco" } }];

const NO_PRESETS = { comfort: undefined, eco: undefined, frost: undefined, boost: undefined };

/** The valid document with the weekday block's day plan replaced. */
function withPlan(plan: unknown): Record<string, unknown> {
  return patched([...PLAN], plan);
}

/** The valid document with the whole week replaced. */
function withWeek(blocks: unknown): Record<string, unknown> {
  return patched([...WEEK], blocks);
}

const ECO = { "00:00": "eco" };

function allPaths(value: unknown, prefix: Path = []): readonly Path[] {
  if (typeof value !== "object" || value === null) return [prefix];
  const entries = Object.entries(value);
  return [
    prefix,
    ...entries.flatMap(([key, item]) =>
      allPaths(item, [...prefix, Array.isArray(value) ? Number(key) : key]),
    ),
  ];
}

describe("validation", () => {
  describe("validateConfig", () => {
    describe("On a complete valid document", () => {
      it("returns a Config whose rooms, schedules and presets match the document", () => {
        const config = validateConfig(validRaw());
        expect(config.presets).toEqual({ comfort: 21, eco: 18, frost: 8, boost: 24 });
        expect(config.schedules.map((s) => [s.id, s.name])).toEqual([
          ["default", "Default week"],
          ["night", "Night"],
        ]);
        expect(config.schedules[0]?.defaultWeek.mon).toHaveLength(3);
        expect(config.schedules[0]?.defaultWeek.mon[2]).toEqual({
          time: Temporal.PlainTime.from("22:00"),
          preset: undefined,
          temperature: 18,
        });
        expect(config.schedules[0]?.defaultWeek.sat[0]?.preset).toBe("eco");
        expect(config.rooms.get("living_room")).toEqual({
          scheduleId: undefined,
          sensors: [
            { ref: "ha:sensor.bedroom_temperature", weight: 1 },
            { ref: "ha:sensor.living_temperature", weight: 2 },
          ],
          presets: { comfort: 22, eco: undefined, frost: undefined, boost: undefined },
          contacts: [],
          window: NO_WINDOW_PATCH,
          seasonOff: NO_SEASON_OFF_PATCH,
          houseModeChange: undefined,
          childLock: undefined,
          heatRequest: "count",
          houseModes: "follow",
        });
      });

      it('applies defaults: interval 300 000 ms, stale 7 200 000 ms, holdWrites true, language "en", timezone undefined, presets 20/17/7/23, sensor weight 1', () => {
        const raw = {
          schedules: validRaw().schedules,
          default_schedule: "default",
          rooms: { a: { sensors: [{ ref: "ha:sensor.x" }] } },
        };
        const config = validateConfig(raw);
        expect(config.settings).toEqual({
          externalWriteIntervalMs: 300_000,
          sensorStaleAfterMs: 7_200_000,
          holdWrites: true,
          timezone: undefined,
          language: "en",
          overrideEnd: "next_change",
          overrideDurationMs: 7_200_000,
          window: DEFAULT_WINDOW_SETTINGS,
          seasons: DEFAULT_SEASON_SETTINGS,
          seasonOff: DEFAULT_SEASON_OFF,
          houseModes: DEFAULT_HOUSE_MODES,
          houseModeChange: "resume_heating",
          childLock: "off",
          heatDemand: DEFAULT_HEAT_DEMAND,
          frostFloorC: 5,
          heatNetwork: undefined,
          heatOutput: DEFAULT_HEAT_OUTPUT,
          notifications: DEFAULT_NOTIFICATIONS,
        });
        expect(config.presets).toEqual({ comfort: 20, eco: 17, frost: 7, boost: 23 });
        expect(config.rooms.get("a")?.sensors[0]?.weight).toBe(1);
      });

      it('turns each "HH:MM" into a Temporal.PlainTime', () => {
        const times = validateConfig(validRaw()).schedules[0]?.defaultWeek.mon.map((p) => p.time);
        expect(times).toEqual(["00:00", "06:30", "22:00"].map((t) => Temporal.PlainTime.from(t)));
        expect(times?.every((t) => t instanceof Temporal.PlainTime)).toBe(true);
      });

      it("keeps a room's partial presets sparse (unset fields are undefined)", () => {
        const presets = validateConfig(validRaw()).rooms.get("living_room")?.presets;
        expect(presets?.comfort).toBe(22);
        expect([presets?.eco, presets?.frost, presets?.boost]).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
      });
    });

    describe("On settings with external_write_interval_min 10 and sensor_stale_min 30", () => {
      it("externalWriteIntervalMs is 600 000 and sensorStaleAfterMs is 1 800 000", () => {
        const settings = validateConfig(validRaw()).settings;
        expect(settings.externalWriteIntervalMs).toBe(600_000);
        expect(settings.sensorStaleAfterMs).toBe(1_800_000);
      });
    });

    describe('On a sensor ref "ha:sensor.<id>"', () => {
      it("the sensor id equals the ref", () => {
        const sensor = validateConfig(validRaw()).rooms.get("living_room")?.sensors[1];
        expect(sensor === undefined ? undefined : sensorId(sensor)).toBe(
          "ha:sensor.living_temperature",
        );
      });
    });

    describe("On a value that is not an object (null, a list, a text)", () => {
      it.each([null, [], "text", 3, true, undefined])(
        "throws ConfigError with code type_invalid and an empty path (%j)",
        (value) => {
          expect(issuesOf(value)).toEqual([
            expect.objectContaining({ code: "type_invalid", path: "" }),
          ]);
        },
      );
    });

    describe("On an unknown key at any level", () => {
      it.each([
        [["extra"], "extra"],
        [["settings", "extra"], "settings.extra"],
        [["presets", "extra"], "presets.extra"],
        [["schedules", 0, "extra"], "schedules[0].extra"],
        [[...BLOCK, "extra"], "schedules[0].week[0].extra"],
        [[...ROOM, "extra"], "rooms.living_room.extra"],
        [[...SENSORS, 0, "extra"], "rooms.living_room.sensors[0].extra"],
        [[...ROOM, "presets", "extra"], "rooms.living_room.presets.extra"],
      ] as const)("throws ConfigError with code key_unknown (%j)", (path, expected) => {
        const raw = path[0] === "extra" ? { ...validRaw(), extra: 1 } : patched(path, 1);
        expectIssue(raw, "key_unknown", expected);
      });
    });

    describe("On a missing required key", () => {
      it.each([
        [["schedules", 0, "id"], "schedules[0].id"],
        [["schedules", 0, "name"], "schedules[0].name"],
        [[...WEEK], "schedules[0].week"],
        [[...DAYS], "schedules[0].week[0].days"],
        [[...PLAN], "schedules[0].week[0].temperature"],
        [[...SENSORS, 0, "ref"], "rooms.living_room.sensors[0].ref"],
      ] as const)("throws ConfigError with code key_missing (%j)", (path, expected) => {
        expectIssue(removed(path), "key_missing", expected);
      });
    });

    describe("On a value of the wrong type anywhere", () => {
      it.each([
        ["settings", "settings"],
        ["a text in a number", "settings.external_write_interval_min"],
        ["a text in a flag", "settings.hold_writes"],
        ["a number in a text", "settings.timezone"],
        ["a number in a language", "settings.language"],
        ["a text in a preset", "presets.comfort"],
        ["schedules", "schedules"],
        ["a name", "schedules[0].name"],
        ["a week", "schedules[0].week"],
        ["a block", "schedules[0].week[0]"],
        ["days", "schedules[0].week[0].days"],
        ["a day plan", "schedules[0].week[0].temperature"],
        ["the default schedule", "default_schedule"],
        ["rooms", "rooms"],
        ["an entry", "rooms.living_room"],
        ["an entry's schedule", "rooms.office.schedule"],
        ["sensors", "rooms.living_room.sensors"],
        ["a sensor ref", "rooms.living_room.sensors[0].ref"],
        ["a weight", "rooms.living_room.sensors[1].weight"],
        ["entry presets", "rooms.living_room.presets"],
      ])("throws ConfigError with code type_invalid (%s)", (_label, path) => {
        const steps = path.match(/[^.[\]]+/g)?.map((s) => (/^\d+$/.test(s) ? Number(s) : s)) ?? [];
        const numeric = [
          "settings.external_write_interval_min",
          "presets.comfort",
          "rooms.living_room.sensors[1].weight",
        ];
        const wrong = numeric.includes(path) ? "x" : 7;
        expectIssue(patched(steps, wrong), "type_invalid", path);
      });

      fcTest.prop([fc.nat(), fc.jsonValue()])(
        "never throws anything but ConfigError, whatever replaces any value",
        (n, value) => {
          const paths = allPaths(validRaw()).filter((p) => p.length > 0);
          const path = paths[n % paths.length] ?? ["settings"];
          try {
            validateConfig(patched(path, value));
          } catch (error) {
            expect(error).toBeInstanceOf(ConfigError);
          }
        },
      );
    });

    describe("On a day name or a plan value of the wrong type", () => {
      it("throws type_invalid at that item", () => {
        expectIssue(patched([...DAYS], [7]), "type_invalid", "schedules[0].week[0].days[0]");
        expectIssue(
          withPlan({ "00:00": true }),
          "type_invalid",
          "schedules[0].week[0].temperature.00:00",
        );
      });
    });

    describe("On a time key that is not HH:MM", () => {
      it.each(["7:00", "24:00", "07:60", "07:00:00", "0700", "", " 07:00"])(
        "throws ConfigError with code time_invalid (%j)",
        (time) => {
          const raw = withPlan({ "00:00": "eco", [time]: "comfort" });
          expectIssue(raw, "time_invalid", `schedules[0].week[0].temperature.${time}`);
        },
      );
    });

    describe("On an unquoted time key that YAML read as a number", () => {
      it("a key with a leading zero gets the plain message", () => {
        const raw = withPlan({ "00:00": "eco", "0700": 22 });
        expectIssue(raw, "time_invalid", "schedules[0].week[0].temperature.0700");
        const issue = issuesOf(raw).find((i) => i.code === "time_invalid");
        expect(issue?.message).toBe('a time is "HH:MM"');
      });

      it("throws time_invalid at that key and says to quote the time", () => {
        const raw = withPlan({ "00:00": "eco", "420": 22 });
        expectIssue(raw, "time_invalid", "schedules[0].week[0].temperature.420");
        const issue = issuesOf(raw).find((i) => i.code === "time_invalid");
        expect(issue?.message).toContain("quotes");
      });
    });

    describe("On a plan without 00:00", () => {
      it("throws ConfigError with code first_set_point_not_midnight", () => {
        expectIssue(
          withPlan({ "00:01": "eco" }),
          "first_set_point_not_midnight",
          "schedules[0].week[0].temperature.00:01",
        );
      });
    });

    describe("On times out of order in the file", () => {
      it("sorts the set points by time", () => {
        const config = validateConfig(
          withPlan({ "22:00": 18, "00:00": "eco", "06:30": "comfort" }),
        );
        const times = config.schedules[0]?.defaultWeek.mon.map((p) => p.time.toString());
        expect(times).toEqual(["00:00:00", "06:30:00", "22:00:00"]);
      });
    });

    describe("On a day plan with 0 or 7 set points", () => {
      it("throws ConfigError with code set_point_count", () => {
        expectIssue(withPlan({}), "set_point_count", "schedules[0].week[0].temperature");
        const seven = Object.fromEntries(
          ["00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00"].map((t) => [t, "eco"]),
        );
        expectIssue(withPlan(seven), "set_point_count", "schedules[0].week[0].temperature");
      });
    });

    describe("On a week with blocks covering every day once", () => {
      it("accepts it and gives each day its block's set points, sorted by time", () => {
        const config = validateConfig(
          withWeek([
            { days: ["mon", "tue", "wed", "thu"], temperature: { "07:00": 20, "00:00": 16 } },
            { days: ["fri", "sat", "sun"], temperature: ECO },
          ]),
        );
        const week = config.schedules[0]?.defaultWeek;
        for (const day of ["mon", "tue", "wed", "thu"] as const) {
          expect(week?.[day].map((p) => [p.time.toString(), p.temperature])).toEqual([
            ["00:00:00", 16],
            ["07:00:00", 20],
          ]);
        }
        expect(week?.sun[0]?.preset).toBe("eco");
      });
    });

    describe("On days: weekdays", () => {
      it("gives mon to fri the block's set points", () => {
        const week = validateConfig(validRaw()).schedules[0]?.defaultWeek;
        for (const day of ["mon", "tue", "wed", "thu", "fri"] as const) {
          expect(week?.[day]).toHaveLength(3);
        }
      });
    });

    describe("On days: weekend", () => {
      it("gives sat and sun the block's set points", () => {
        const week = validateConfig(validRaw()).schedules[0]?.defaultWeek;
        expect(week?.sat.map((p) => p.preset)).toEqual(["eco"]);
        expect(week?.sun.map((p) => p.preset)).toEqual(["eco"]);
      });
    });

    describe("On days: all", () => {
      it("gives every day the block's set points", () => {
        const config = validateConfig(withWeek([{ days: "all", temperature: ECO }]));
        const week = config.schedules[0]?.defaultWeek;
        for (const day of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const) {
          expect(week?.[day].map((p) => p.preset)).toEqual(["eco"]);
        }
      });
    });

    describe("On days: [all]", () => {
      it("throws day_invalid at the list item", () => {
        const rest = { days: ["tue", "wed", "thu", "fri", "sat", "sun"], temperature: ECO };
        expectIssue(
          withWeek([{ days: ["all"], temperature: ECO }, rest]),
          "day_invalid",
          "schedules[0].week[0].days[0]",
        );
      });
    });

    describe("On days: [weekdays, sat] and another block for sun", () => {
      it("throws day_invalid at the list item", () => {
        const raw = withWeek([
          { days: ["weekdays", "sat"], temperature: ECO },
          { days: ["sun"], temperature: ECO },
        ]);
        expectIssue(raw, "day_invalid", "schedules[0].week[0].days[0]");
      });
    });

    describe("On days: mon (a bare day string)", () => {
      it("throws day_invalid at days", () => {
        const raw = withWeek([
          { days: "mon", temperature: ECO },
          { days: ["tue", "wed", "thu", "fri", "sat", "sun"], temperature: ECO },
        ]);
        expectIssue(raw, "day_invalid", "schedules[0].week[0].days");
      });
    });

    describe("On an unknown day word", () => {
      it("throws day_invalid at the list item", () => {
        expectIssue(patched([...DAYS], ["funday"]), "day_invalid", "schedules[0].week[0].days[0]");
      });
    });

    describe("On days: all then days: [fri]", () => {
      it("gives fri the second block's set points and the other days the first", () => {
        const week = validateConfig(
          withWeek([
            { days: "all", temperature: { "00:00": 16, "07:00": 22 } },
            { days: ["fri"], temperature: { "00:00": 18 } },
          ]),
        ).schedules[0]?.defaultWeek;
        expect(week?.fri.map((p) => p.temperature)).toEqual([18]);
        for (const day of ["mon", "tue", "wed", "thu", "sat", "sun"] as const) {
          expect(week?.[day].map((p) => p.temperature)).toEqual([16, 22]);
        }
      });
    });

    describe("On weekdays, then [mon], then weekend", () => {
      it("gives mon the [mon] block, tue to fri weekdays, sat and sun weekend", () => {
        const week = validateConfig(
          withWeek([
            { days: "weekdays", temperature: { "00:00": 16 } },
            { days: ["mon"], temperature: { "00:00": 17 } },
            { days: "weekend", temperature: { "00:00": 18 } },
          ]),
        ).schedules[0]?.defaultWeek;
        const temperatures = (day: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun") =>
          week?.[day].map((p) => p.temperature);
        expect(temperatures("mon")).toEqual([17]);
        for (const day of ["tue", "wed", "thu", "fri"] as const) {
          expect(temperatures(day)).toEqual([16]);
        }
        expect(temperatures("sat")).toEqual([18]);
        expect(temperatures("sun")).toEqual([18]);
      });
    });

    describe("On a later block naming a day an earlier block also names", () => {
      it("does not throw day_repeated", () => {
        const raw = withWeek([
          { days: "weekdays", temperature: ECO },
          { days: ["fri", "sat", "sun"], temperature: ECO },
        ]);
        expect(() => validateConfig(raw)).not.toThrow();
      });
    });

    describe("On days: [fri] then days: all", () => {
      it("throws block_unused at the [fri] block", () => {
        const raw = withWeek([
          { days: ["fri"], temperature: ECO },
          { days: "all", temperature: ECO },
        ]);
        expectIssue(raw, "block_unused", "schedules[0].week[0]");
        expect(codesOf(raw)).not.toContain("day_repeated");
      });
    });

    describe("On weekdays, then [mon, tue, wed], then [thu, fri]", () => {
      it("throws block_unused at the weekdays block, jointly overridden", () => {
        const raw = withWeek([
          { days: "weekdays", temperature: ECO },
          { days: ["mon", "tue", "wed"], temperature: ECO },
          { days: ["thu", "fri"], temperature: ECO },
          { days: "weekend", temperature: ECO },
        ]);
        expectIssue(raw, "block_unused", "schedules[0].week[0]");
      });
    });

    describe("On mon listed twice in one list", () => {
      it("throws day_repeated at that block's days", () => {
        const raw = withWeek([
          { days: ["mon", "mon", "tue", "wed", "thu", "fri"], temperature: ECO },
          { days: "weekend", temperature: ECO },
        ]);
        expectIssue(raw, "day_repeated", "schedules[0].week[0].days");
      });
    });

    describe("On a weekday in no block", () => {
      it("throws ConfigError with code day_missing at week", () => {
        const raw = withWeek([
          { days: ["mon", "tue", "thu", "fri"], temperature: ECO },
          { days: "weekend", temperature: ECO },
        ]);
        expectIssue(raw, "day_missing", "schedules[0].week");
        expect(issuesOf(raw).map((i) => i.message)).toContain('missing weekday "wed"');
      });
    });

    describe("On an empty week or an empty days list", () => {
      it("throws an issue at that path", () => {
        expectIssue(withWeek([]), "week_empty", "schedules[0].week");
        expectIssue(patched([...DAYS], []), "days_empty", "schedules[0].week[0].days");
      });
    });

    describe("On a block key other than days and temperature", () => {
      it("throws key_unknown at that key", () => {
        expectIssue(patched([...BLOCK, "plan"], {}), "key_unknown", "schedules[0].week[0].plan");
      });
    });

    describe("On temperature values as a number and as a preset name", () => {
      it("accepts them and resolves the preset", () => {
        const config = validateConfig(withPlan({ "00:00": 16.5, "08:00": "comfort" }));
        expect(config.schedules[0]?.defaultWeek.mon).toEqual([
          { time: Temporal.PlainTime.from("00:00"), preset: undefined, temperature: 16.5 },
          { time: Temporal.PlainTime.from("08:00"), preset: "comfort", temperature: undefined },
        ]);
      });
    });

    describe("On a set point or preset temperature outside 4–35 or not a multiple of 0.5", () => {
      it.each([3.5, 35.5, 20.2, 0, -5])(
        "throws ConfigError with code temperature_invalid (%j)",
        (t) => {
          expectIssue(
            withPlan({ "00:00": t }),
            "temperature_invalid",
            "schedules[0].week[0].temperature.00:00",
          );
          expectIssue(patched(["presets", "eco"], t), "temperature_invalid", "presets.eco");
          expectIssue(
            patched([...ROOM, "presets", "comfort"], t),
            "temperature_invalid",
            "rooms.living_room.presets.comfort",
          );
        },
      );

      it.each([4, 35, 20.5])("accepts %j", (t) => {
        expect(() => validateConfig(withPlan({ "00:00": t }))).not.toThrow();
      });
    });

    describe("On an unknown preset name", () => {
      it("throws ConfigError with code preset_unknown at that time", () => {
        expectIssue(
          withPlan({ "00:00": "party" }),
          "preset_unknown",
          "schedules[0].week[0].temperature.00:00",
        );
      });
    });

    describe("On duplicate schedule ids", () => {
      it("throws ConfigError with code id_duplicate", () => {
        const doc = validRaw();
        const schedule = doc.schedules?.[0];
        expectIssue({ ...doc, schedules: [schedule, schedule] }, "id_duplicate", "schedules[1].id");
      });
    });

    describe('On an id that is not a lowercase slug of 1–32 characters ("", "Living", "a b", "-a", "a--b", 33 characters)', () => {
      it.each(["", "Living", "a b", "-a", "a--b", "a".repeat(33)])(
        "throws ConfigError with code id_invalid (%j)",
        (id) => {
          expectIssue(patched(["schedules", 0, "id"], id), "id_invalid", "schedules[0].id");
        },
      );

      it.each(["a", "a-b_c", "a".repeat(32), "0"])("accepts %j", (id) => {
        const raw = { ...patched(["schedules", 0, "id"], id), default_schedule: id };
        expect(() => validateConfig(raw)).not.toThrow();
      });
    });

    describe("On a name that is empty, longer than 64 characters or holds control characters", () => {
      it.each(["", "n".repeat(65), "a\nb", "a\u0000b"])(
        "throws ConfigError with code name_invalid (%j)",
        (name) => {
          expectIssue(patched(["schedules", 0, "name"], name), "name_invalid", "schedules[0].name");
        },
      );
    });

    describe("With an entry sensor that is not ha:sensor.<id>", () => {
      it.each([
        "sensor.x",
        "zha:0x00124b0012345678",
        "z2m:0x00124b0087654321",
        "z2m:kitchen",
        "ha:",
      ])("sensor_ref_invalid at its path (%j)", (ref) => {
        expectIssue(
          patched([...SENSORS, 0, "ref"], ref),
          "sensor_ref_invalid",
          "rooms.living_room.sensors[0].ref",
        );
      });
    });

    describe("On an ha sensor whose entity is not in the sensor domain", () => {
      it.each(["ha:binary_sensor.x", "ha:climate.x", "ha:sensor.X", "ha:sensor."])(
        "throws ConfigError with code sensor_ref_invalid (%j)",
        (ref) => {
          expectIssue(
            patched([...SENSORS, 1, "ref"], ref),
            "sensor_ref_invalid",
            "rooms.living_room.sensors[1].ref",
          );
        },
      );
    });

    describe("On a sensor object that has a key", () => {
      it("throws ConfigError with code key_unknown at the key", () => {
        expectIssue(
          patched([...SENSORS, 1, "key"], "temperature"),
          "key_unknown",
          "rooms.living_room.sensors[1].key",
        );
      });
    });

    describe("With an entry sensor listed twice in an entry", () => {
      it("sensor_duplicate at its path", () => {
        const ha = { ref: "ha:sensor.living_temperature" };
        expectIssue(
          onlyRoom({ sensors: [ha, ha] }),
          "sensor_duplicate",
          "rooms.living_room.sensors[1].ref",
        );
      });
    });

    describe("On the same sensor id in two entries", () => {
      it("returns the Config", () => {
        const room = validRaw().rooms?.living_room;
        expect(validateConfig(withRooms({ living_room: room, other: room })).rooms.size).toBe(2);
      });
    });

    describe("On a sensor weight ≤ 0 or > 10", () => {
      it.each([0, -1, 10.5, 11])("throws ConfigError with code weight_invalid (%j)", (weight) => {
        expectIssue(
          patched([...SENSORS, 1, "weight"], weight),
          "weight_invalid",
          "rooms.living_room.sensors[1].weight",
        );
      });

      it.each([0.1, 10])("accepts %j", (weight) => {
        expect(
          validateConfig(patched([...SENSORS, 1, "weight"], weight)).rooms.get("living_room")
            ?.sensors[1]?.weight,
        ).toBe(weight);
      });
    });

    describe("On an interval outside 1–60 min or a stale timeout outside 10–1440 min (9 and 1441 are refused, 10 and 1440 accepted)", () => {
      it.each([0, 61, -1])("refuses an interval of %j with code setting_out_of_range", (value) => {
        expectIssue(
          patched(["settings", "external_write_interval_min"], value),
          "setting_out_of_range",
          "settings.external_write_interval_min",
        );
      });

      it.each([9, 1441, 0])(
        "refuses a stale timeout of %j with code setting_out_of_range",
        (value) => {
          expectIssue(
            patched(["settings", "sensor_stale_min"], value),
            "setting_out_of_range",
            "settings.sensor_stale_min",
          );
        },
      );

      it("accepts 1 and 60 for the interval and 10 and 1440 for the stale timeout", () => {
        for (const value of [1, 60]) {
          expect(
            validateConfig(patched(["settings", "external_write_interval_min"], value)).settings
              .externalWriteIntervalMs,
          ).toBe(value * 60_000);
        }
        for (const value of [10, 1440]) {
          expect(
            validateConfig(patched(["settings", "sensor_stale_min"], value)).settings
              .sensorStaleAfterMs,
          ).toBe(value * 60_000);
        }
      });
    });

    describe("On an interval of 5.5 min or a stale timeout of 30.5 min", () => {
      it("throws ConfigError with code setting_out_of_range", () => {
        expectIssue(
          patched(["settings", "external_write_interval_min"], 5.5),
          "setting_out_of_range",
        );
        expectIssue(patched(["settings", "sensor_stale_min"], 30.5), "setting_out_of_range");
      });
    });

    describe('On a timezone the runtime does not know ("Mars/Olympus", "")', () => {
      it.each(["Mars/Olympus", "", "+01:00"])(
        "throws ConfigError with code timezone_invalid (%j)",
        (zone) => {
          expectIssue(
            patched(["settings", "timezone"], zone),
            "timezone_invalid",
            "settings.timezone",
          );
        },
      );
    });

    describe('On timezone "Europe/Amsterdam"', () => {
      it("returns it unchanged in settings.timezone", () => {
        expect(validateConfig(validRaw()).settings.timezone).toBe("Europe/Amsterdam");
      });
    });

    describe("On a timezone that is not a named zone, or that differs only in case", () => {
      it.each(["2020-01-01T00:00+01:00", "2020-01-01T00:00:00Z[Europe/Amsterdam]"])(
        "throws ConfigError with code timezone_invalid for %j",
        (zone) => {
          expectIssue(
            patched(["settings", "timezone"], zone),
            "timezone_invalid",
            "settings.timezone",
          );
        },
      );

      it.each([
        ["europe/amsterdam", "Europe/Amsterdam"],
        ["utc", "UTC"],
      ])("accepts %j and stores %j", (zone, canonical) => {
        expect(validateConfig(patched(["settings", "timezone"], zone)).settings.timezone).toBe(
          canonical,
        );
      });
    });

    describe("On a sensor listed twice that also has an unrelated fault", () => {
      it("throws sensor_duplicate together with the other issue", () => {
        const ha = { ref: "ha:sensor.living_temperature", weight: 0 };
        const raw = onlyRoom({ sensors: [{ ref: ha.ref }, ha] });
        expectIssue(raw, "sensor_duplicate", "rooms.living_room.sensors[1].ref");
        expectIssue(raw, "weight_invalid", "rooms.living_room.sensors[1].weight");
      });
    });

    describe("On a sensor listed twice that also has an unknown key", () => {
      it("throws key_unknown and sensor_duplicate", () => {
        const ha = { ref: "ha:sensor.living_temperature" };
        const raw = onlyRoom({ sensors: [ha, { ...ha, unexpected: 1 }] });
        expectIssue(raw, "key_unknown", "rooms.living_room.sensors[1].unexpected");
        expectIssue(raw, "sensor_duplicate", "rooms.living_room.sensors[1].ref");
      });
    });

    describe("On a container of the wrong type", () => {
      it.each([
        [[...ROOM], "rooms.living_room"],
        [["schedules", 0], "schedules[0]"],
        [[...BLOCK], "schedules[0].week[0]"],
        [[...SENSORS, 0], "rooms.living_room.sensors[0]"],
      ] as const)("reports only type_invalid at %j", (path, expected) => {
        expect(issuesOf(patched(path, 7))).toEqual([
          expect.objectContaining({ code: "type_invalid", path: expected }),
        ]);
      });
    });

    describe('On a language other than "en" or "ru"', () => {
      it.each(["de", "EN", ""])(
        "throws ConfigError with code language_unsupported (%j)",
        (language) => {
          expectIssue(
            patched(["settings", "language"], language),
            "language_unsupported",
            "settings.language",
          );
        },
      );
    });

    describe("On more than 64 schedules or 16 sensors in an entry", () => {
      it("throws ConfigError with code too_many", () => {
        const doc = validRaw();
        const schedule = doc.schedules?.[0] as { id: string };
        const many = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
        expectIssue(
          { ...doc, schedules: many(65).map((i) => ({ ...schedule, id: `s${String(i)}` })) },
          "too_many",
          "schedules",
        );
        expectIssue(
          onlyRoom({ sensors: many(17).map((i) => ({ ref: `ha:sensor.s${String(i)}` })) }),
          "too_many",
          "rooms.living_room.sensors",
        );
      });

      it("accepts exactly 64 entries and 16 sensors", () => {
        const sensors = Array.from({ length: 16 }, (_, i) => ({ ref: `ha:sensor.s${String(i)}` }));
        const rooms = Object.fromEntries(
          Array.from({ length: 64 }, (_, i) => [`area_${String(i)}`, { sensors }]),
        );
        expect(validateConfig(withRooms(rooms)).rooms.get("area_0")?.sensors).toHaveLength(16);
      });
    });

    describe("With a document with several faults", () => {
      it("every issue is listed", () => {
        const doc = validRaw();
        const raw = {
          ...doc,
          settings: { sensor_stale_min: 5, language: "de" },
          default_schedule: "nope",
          rooms: { living_room: { schedule: "nope", valves: [] }, "Living Room": {} },
        };
        expect(issuesOf(raw)).toEqual([
          expect.objectContaining({
            path: "settings.sensor_stale_min",
            code: "setting_out_of_range",
          }),
          expect.objectContaining({ path: "settings.language", code: "language_unsupported" }),
          expect.objectContaining({ path: "default_schedule", code: "schedule_unknown" }),
          expect.objectContaining({ path: "rooms.living_room.valves", code: "key_unknown" }),
          expect.objectContaining({ path: "rooms.living_room.schedule", code: "schedule_unknown" }),
          expect.objectContaining({ path: "rooms.Living Room", code: "area_id_invalid" }),
        ]);
      });
    });

    describe("With validRaw", () => {
      const config = validateConfig(validRaw());

      it("returns a Config whose rooms map holds both entries", () => {
        expect([...config.rooms.keys()]).toEqual(["living_room", "office"]);
        expect(config.rooms.get("office")).toEqual({
          scheduleId: "night",
          sensors: [{ ref: "ha:sensor.office_temperature", weight: 1 }],
          presets: NO_PRESETS,
          contacts: [],
          window: NO_WINDOW_PATCH,
          seasonOff: NO_SEASON_OFF_PATCH,
          houseModeChange: undefined,
          childLock: undefined,
          heatRequest: "count",
          houseModes: "follow",
        });
      });

      it("defaultScheduleId is the schedule default_schedule names", () => {
        expect(config.defaultScheduleId).toBe("default");
      });
    });

    describe('With the rooms keys "living_room" and "0f3c9a8e5d2b4c1a9e7f6d5c4b3a2918"', () => {
      it("both are accepted", () => {
        const config = validateConfig(
          withRooms({ living_room: {}, "0f3c9a8e5d2b4c1a9e7f6d5c4b3a2918": {} }),
        );
        expect([...config.rooms.keys()]).toEqual([
          "living_room",
          "0f3c9a8e5d2b4c1a9e7f6d5c4b3a2918",
        ]);
      });
    });

    describe('With each of the rooms keys "Living Room", "living-room" and a key of 65 characters', () => {
      it.each(["Living Room", "living-room", "a".repeat(65)])(
        "area_id_invalid at rooms.<key>, for each (%j)",
        (key) => {
          expectIssue(withRooms({ [key]: {} }), "area_id_invalid", `rooms.${key}`);
        },
      );
    });

    describe("With an entry that is {}", () => {
      it("the entry has no schedule, no sensor and no preset, and heatRequest count", () => {
        expect(validateConfig(withRooms({ hall: {} })).rooms.get("hall")).toEqual({
          scheduleId: undefined,
          sensors: [],
          presets: NO_PRESETS,
          contacts: [],
          window: NO_WINDOW_PATCH,
          seasonOff: NO_SEASON_OFF_PATCH,
          houseModeChange: undefined,
          childLock: undefined,
          heatRequest: "count",
          houseModes: "follow",
        });
      });
    });

    describe("With an entry naming an unknown schedule", () => {
      it("schedule_unknown at rooms.<key>.schedule", () => {
        expectIssue(
          withRooms({ hall: { schedule: "nope" } }),
          "schedule_unknown",
          "rooms.hall.schedule",
        );
      });
    });

    describe("With schedules and no default_schedule", () => {
      it("key_missing at default_schedule", () => {
        expectIssue(removed(["default_schedule"]), "key_missing", "default_schedule");
      });
    });

    describe("With default_schedule naming an unknown schedule", () => {
      it("schedule_unknown at default_schedule", () => {
        expectIssue(patched(["default_schedule"], "nope"), "schedule_unknown", "default_schedule");
      });
    });

    describe("With no schedule and no default_schedule", () => {
      it("returns a Config with no schedule", () => {
        const config = validateConfig({ rooms: { hall: {} } });
        expect(config.schedules).toEqual([]);
        expect(config.defaultScheduleId).toBeUndefined();
      });
    });

    describe("With no schedule and a default_schedule", () => {
      it("schedule_unknown at default_schedule", () => {
        expectIssue({ default_schedule: "default" }, "schedule_unknown", "default_schedule");
      });
    });

    describe("With an entry holding valves, id, name, area_id or schedule_id", () => {
      it("key_unknown at each of them", () => {
        const entry = {
          valves: [{ id: "z2m:0x00124b0012345678" }],
          id: "living",
          name: "Living room",
          area_id: "living_room",
          schedule_id: "default",
        };
        const issues = issuesOf(withRooms({ living_room: entry }));
        expect(issues).toEqual(
          ["valves", "id", "name", "area_id", "schedule_id"].map((key): unknown =>
            expect.objectContaining({ code: "key_unknown", path: `rooms.living_room.${key}` }),
          ),
        );
      });
    });

    describe('With two schedules named "Night" and "night"', () => {
      it("name_duplicate at the second one's name", () => {
        const raw = {
          schedules: [
            { id: "a", name: "Night", week: ECO_WEEK },
            { id: "b", name: "night", week: ECO_WEEK },
          ],
          default_schedule: "a",
        };
        expect(issuesOf(raw)).toEqual([
          expect.objectContaining({ code: "name_duplicate", path: "schedules[1].name" }),
        ]);
      });
    });

    describe('With the schedule ids "work-week" and "work_week"', () => {
      it("label_id_duplicate at the second one's id", () => {
        const raw = {
          schedules: [
            { id: "work-week", name: "Work", week: ECO_WEEK },
            { id: "work_week", name: "Week", week: ECO_WEEK },
          ],
          default_schedule: "work-week",
        };
        expect(issuesOf(raw)).toEqual([
          expect.objectContaining({ code: "label_id_duplicate", path: "schedules[1].id" }),
        ]);
      });
    });

    describe('With the schedule ids "day-2" and "eve_12"', () => {
      it("schedule_id_reserved at each one's id", () => {
        const raw = {
          schedules: [
            { id: "night", name: "Night", week: ECO_WEEK },
            { id: "day-2", name: "Day", week: ECO_WEEK },
            { id: "eve_12", name: "Evening", week: ECO_WEEK },
          ],
          default_schedule: "night",
        };
        expect(issuesOf(raw)).toEqual([
          expect.objectContaining({ code: "schedule_id_reserved", path: "schedules[1].id" }),
          expect.objectContaining({ code: "schedule_id_reserved", path: "schedules[2].id" }),
        ]);
      });
    });

    describe('With the schedule ids "2", "day2" and "2-day"', () => {
      it("no issue", () => {
        const raw = {
          schedules: [
            { id: "2", name: "Two", week: ECO_WEEK },
            { id: "day2", name: "Day", week: ECO_WEEK },
            { id: "2-day", name: "Other", week: ECO_WEEK },
          ],
          default_schedule: "2",
        };
        expect(validateConfig(raw).schedules.map((s) => s.id)).toEqual(["2", "day2", "2-day"]);
      });
    });

    describe("With 65 entries", () => {
      it("too_many at rooms", () => {
        const rooms = Object.fromEntries(
          Array.from({ length: 65 }, (_, i) => [`area_${String(i)}`, {}]),
        );
        expectIssue(withRooms(rooms), "too_many", "rooms");
      });
    });
  });

  describe("validateConfig (override end rules)", () => {
    describe('With settings.override_end "timer" and override_duration_min 90', () => {
      const settings = (): Config["settings"] =>
        validateConfig({
          ...validRaw(),
          settings: { override_end: "timer", override_duration_min: 90 },
        }).settings;
      it("settings.overrideEnd is timer and overrideDurationMs is 90 min", () => {
        expect(settings().overrideEnd).toBe("timer");
        expect(settings().overrideDurationMs).toBe(90 * 60 * 1000);
      });
    });
    describe("With neither key", () => {
      it("next_change and 120 min", () => {
        const settings = validateConfig(validRaw()).settings;
        expect(settings.overrideEnd).toBe("next_change");
        expect(settings.overrideDurationMs).toBe(120 * 60 * 1000);
      });
    });
    describe('With override_end "forever"', () => {
      it("issue at settings.override_end", () => {
        expectIssue(
          { ...validRaw(), settings: { override_end: "forever" } },
          "override_end_unsupported",
          "settings.override_end",
        );
      });
    });
    describe("With override_duration_min 10, 1441 or 30.5", () => {
      it.each([10, 1441, 30.5])("issue at settings.override_duration_min (%j)", (minutes) => {
        expectIssue(
          { ...validRaw(), settings: { override_duration_min: minutes } },
          "setting_out_of_range",
          "settings.override_duration_min",
        );
      });
    });
    describe("With a room entry carrying override_end manual", () => {
      it("the entry's overrideEnd is manual and overrideDurationMs undefined", () => {
        const entry = validateConfig(withRooms({ office: { override_end: "manual" } })).rooms.get(
          "office",
        );
        expect(entry?.overrideEnd).toBe("manual");
        expect(entry?.overrideDurationMs).toBeUndefined();
      });
    });
  });

  describe("validateConfig (child lock)", () => {
    const SETTINGS_KEY = ["settings", "child_lock"] as const;
    const SCHEDULE_KEY = ["schedules", 0, "child_lock"] as const;
    const ROOM_KEY = [...ROOM, "child_lock"] as const;
    const KEYS: readonly (readonly [string, Path, string])[] = [
      ["settings", SETTINGS_KEY, "settings.child_lock"],
      ["a schedule", SCHEDULE_KEY, "schedules[0].child_lock"],
      ["a room", ROOM_KEY, "rooms.living_room.child_lock"],
    ];

    describe("With no child_lock anywhere", () => {
      const config = (): Config => validateConfig(validRaw());
      it("gives settings.childLock off", () => {
        expect(config().settings.childLock).toBe("off");
      });
      it("gives every schedule childLock undefined", () => {
        expect(config().schedules.map((schedule) => schedule.childLock)).toEqual([
          undefined,
          undefined,
        ]);
      });
      it("gives every room entry childLock undefined", () => {
        expect([...config().rooms.values()].map((entry) => entry.childLock)).toEqual([
          undefined,
          undefined,
        ]);
      });
    });
    describe('With settings.child_lock "when_away"', () => {
      it("sets settings.childLock when_away", () => {
        expect(validateConfig(patched([...SETTINGS_KEY], "when_away")).settings.childLock).toBe(
          "when_away",
        );
      });
    });
    describe('With a schedule\'s child_lock "always"', () => {
      it("sets that schedule's childLock always", () => {
        const config = validateConfig(patched([...SCHEDULE_KEY], "always"));
        expect(config.schedules.map((schedule) => schedule.childLock)).toEqual([
          "always",
          undefined,
        ]);
      });
    });
    describe('With a room\'s child_lock "off"', () => {
      it("sets that entry's childLock off", () => {
        const config = validateConfig(patched([...ROOM_KEY], "off"));
        expect(config.rooms.get("living_room")?.childLock).toBe("off");
        expect(config.rooms.get("office")?.childLock).toBeUndefined();
      });
    });
    describe('With child_lock "whenAway" (at settings, a schedule or a room)', () => {
      it.each(KEYS)(
        "throws ConfigError with child_lock_unsupported at that key (%s)",
        (_label, path, issuePath) => {
          expectIssue(patched([...path], "whenAway"), "child_lock_unsupported", issuePath);
        },
      );
    });
    describe("With child_lock true (at settings, a schedule or a room)", () => {
      it.each(KEYS)(
        "throws ConfigError with type_invalid at that key (%s)",
        (_label, path, issuePath) => {
          expectIssue(patched([...path], true), "type_invalid", issuePath);
        },
      );
    });
  });

  describe("validateConfig (version)", () => {
    describe("With a document holding version 3", () => {
      it("accepts it and gives the same Config as without the key", () => {
        expect(validateConfig({ ...validRaw(), version: 3 })).toEqual(validateConfig(validRaw()));
      });
    });
    describe('With a document holding version 7 or "x"', () => {
      it.each([7, "x"])("accepts it and ignores the key (%j)", (version) => {
        expect(validateConfig({ ...validRaw(), version })).toEqual(
          validateConfig({ ...validRaw(), version: 3 }),
        );
      });
    });
    describe("With a document without version", () => {
      it("accepts it", () => {
        expect(validRaw()).not.toHaveProperty("version");
        expect(validateConfig(validRaw()).defaultScheduleId).toBe("default");
        expect(validateConfig({})).toEqual(EMPTY_CONFIG);
      });
    });
  });

  describe("configToRaw", () => {
    describe("With notifications at their defaults", () => {
      it("writes settings.notifications with enabled true, delay_min 5 and push []", () => {
        expect(configToRaw(EMPTY_CONFIG).settings?.notifications).toStrictEqual({
          enabled: true,
          delay_min: 5,
          push: [],
        });
      });
    });

    describe("With a network that is not armed and an output that is not inverted", () => {
      it("writes armed false and invert false", () => {
        const config = validateConfig({
          heat_networks: [
            { id: "boiler", name: "Boiler", outputs: [{ entity: "ha:switch.boiler" }] },
          ],
        });
        const network = configToRaw(config).heat_networks?.[0];
        expect(network?.armed).toBe(false);
        expect(network?.outputs?.[0]?.invert).toBe(false);
      });
    });

    describe("With a room entry that sets no heat_request", () => {
      it('writes heat_request "count"', () => {
        const config = validateConfig(withRooms({ hall: {} }));
        expect(configToRaw(config).rooms?.hall?.heat_request).toBe("count");
      });
    });

    describe("With any Config", () => {
      fcTest.prop([arbConfig])("writes no version key", (config) => {
        expect(configToRaw(config)).not.toHaveProperty("version");
      });

      fcTest.prop([arbConfig])("round-trips through validateConfig unchanged", (config) => {
        expect(validateConfig(configToRaw(config))).toEqual(config);
      });
    });

    describe("Property: for every arbConfig", () => {
      fcTest.prop([arbConfig])(
        "the output survives JSON.stringify and JSON.parse unchanged",
        (config) => {
          const raw = configToRaw(config);
          expect(JSON.parse(JSON.stringify(raw))).toStrictEqual(raw);
        },
      );
    });

    describe("With an entry without override keys", () => {
      it("the entry has no override_end or override_duration_min", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        const entry = raw.rooms?.living_room ?? {};
        expect(Object.keys(entry)).not.toContain("override_end");
        expect(Object.keys(entry)).not.toContain("override_duration_min");
      });
    });
    describe("With an entry carrying both override keys", () => {
      it("the entry has both, the duration in whole minutes", () => {
        const config = validateConfig(
          withRooms({ office: { override_end: "timer", override_duration_min: 45 } }),
        );
        expect(configToRaw(config).rooms?.office).toStrictEqual({
          override_end: "timer",
          override_duration_min: 45,
          heat_request: "count",
          house_modes: "follow",
        });
      });
    });
    describe("With settings.childLock off and nothing else set", () => {
      it('writes settings.child_lock "off" and no schedule or room child_lock', () => {
        const raw = configToRaw(validateConfig(validRaw()));
        expect(raw.settings?.child_lock).toBe("off");
        expect(raw.schedules?.map((schedule) => Object.keys(schedule))).not.toContainEqual(
          expect.arrayContaining(["child_lock"]),
        );
        expect(
          Object.values(raw.rooms ?? {}).map((entry) => Object.keys(entry)),
        ).not.toContainEqual(expect.arrayContaining(["child_lock"]));
      });
    });
    describe("With a schedule always and a room off", () => {
      it("writes both, and they read back equal", () => {
        const withSchedule = validateConfig({
          ...patched([...ROOM, "child_lock"], "off"),
          schedules: [
            { ...validRaw().schedules?.[0], child_lock: "always" },
            validRaw().schedules?.[1],
          ],
        });
        const raw = configToRaw(withSchedule);
        expect(raw.schedules?.[0]?.child_lock).toBe("always");
        expect(raw.rooms?.living_room?.child_lock).toBe("off");
        expect(validateConfig(raw)).toEqual(withSchedule);
      });
    });

    describe("With the house settings", () => {
      it("the settings carry override_end and override_duration_min always", () => {
        const settings = configToRaw(validateConfig(validRaw())).settings;
        expect(settings?.override_end).toBe("next_change");
        expect(settings?.override_duration_min).toBe(120);
      });
    });

    describe("On a week with mon to fri equal and sat and sun equal", () => {
      it("writes two blocks, weekdays and weekend", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        expect(raw.schedules?.[0]?.week).toStrictEqual([
          { days: "weekdays", temperature: { "00:00": "eco", "06:30": "comfort", "22:00": 18 } },
          { days: "weekend", temperature: { "00:00": "eco" } },
        ]);
      });
    });

    describe("On a week built from overrides", () => {
      it("writes disjoint blocks and round-trips unchanged", () => {
        const config = validateConfig(
          withWeek([
            { days: "all", temperature: { "00:00": 16, "07:00": 22 } },
            { days: ["fri"], temperature: { "00:00": 16, "07:00": 22, "23:00": 18 } },
          ]),
        );
        const blocks = configToRaw(config).schedules?.[0]?.week ?? [];
        const days = blocks.flatMap((block) =>
          block.days === "all" ? ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] : block.days,
        );
        expect(new Set(days).size).toBe(days.length);
        expect(validateConfig(configToRaw(config))).toEqual(config);
      });
    });

    describe("On a week with all seven days equal", () => {
      it("writes one block with days: all", () => {
        const raw = configToRaw(validateConfig(withWeek([{ days: "all", temperature: ECO }])));
        expect(raw.schedules?.[0]?.week).toStrictEqual([{ days: "all", temperature: ECO }]);
      });
    });

    describe("On a week with mon and wed equal and the rest different", () => {
      it("writes a block days: [mon, wed], blocks in the order of their first day", () => {
        const plan = (t: number): unknown => ({ "00:00": t });
        const raw = configToRaw(
          validateConfig(
            withWeek([
              { days: ["tue", "thu", "fri", "sat", "sun"], temperature: plan(18) },
              { days: ["mon", "wed"], temperature: plan(20) },
            ]),
          ),
        );
        expect(raw.schedules?.[0]?.week).toStrictEqual([
          { days: ["mon", "wed"], temperature: { "00:00": 20 } },
          { days: ["tue", "thu", "fri", "sat", "sun"], temperature: { "00:00": 18 } },
        ]);
      });
    });

    describe("On a day plan with several set points", () => {
      it("writes the times ascending", () => {
        const raw = configToRaw(
          validateConfig(withPlan({ "22:00": 18, "00:00": "eco", "06:30": "comfort" })),
        );
        expect(Object.keys(raw.schedules?.[0]?.week[0]?.temperature ?? {})).toEqual([
          "00:00",
          "06:30",
          "22:00",
        ]);
      });
    });

    describe("On an entry with partial presets", () => {
      it("the output holds only the fields that were set", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        expect(raw.rooms?.living_room?.presets).toStrictEqual({ comfort: 22 });
      });
    });

    describe("On an entry with sensors", () => {
      it("no sensor has a key", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        for (const sensor of raw.rooms?.living_room?.sensors ?? [])
          expect(sensor).not.toHaveProperty("key");
      });
    });

    describe("For the config of validRaw", () => {
      it("validateConfig of the result equals the config", () => {
        const config = validateConfig(validRaw());
        expect(validateConfig(configToRaw(config))).toEqual(config);
      });
    });

    describe("For a config with an entry that has nothing", () => {
      it('the entry is written with heat_request "count" and house_modes "follow" only', () => {
        const config = validateConfig(withRooms({ hall: {} }));
        expect(configToRaw(config).rooms?.hall).toStrictEqual({
          heat_request: "count",
          house_modes: "follow",
        });
      });
    });

    describe("For a config with no default schedule", () => {
      it("default_schedule is left out", () => {
        const raw: RawConfig = configToRaw(EMPTY_CONFIG);
        expect(raw).not.toHaveProperty("default_schedule");
      });
    });

    describe("On settings without a timezone", () => {
      it("the output has no timezone key", () => {
        expect(configToRaw(EMPTY_CONFIG).settings).not.toHaveProperty("timezone");
      });
    });
  });

  describe("effectivePresets", () => {
    const config: Config = validateConfig(validRaw());
    const room: Room = {
      id: "living_room",
      name: "Living room",
      scheduleId: "default",
      valves: [],
      sensors: [],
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
      limits: undefined,
      overrideMaxMs: undefined,
      houseModes: "follow",
    };

    describe("With a room that sets comfort only", () => {
      it("comfort is the room's value and the other three are the house values", () => {
        expect(effectivePresets(config, room)).toEqual({
          comfort: 22,
          eco: 18,
          frost: 8,
          boost: 24,
        });
      });
    });

    describe("With a room that sets nothing", () => {
      it("equals the house presets", () => {
        const bare: Room = {
          ...room,
          presets: { comfort: undefined, eco: undefined, frost: undefined, boost: undefined },
        };
        expect(effectivePresets(config, bare)).toEqual(config.presets);
      });
    });
  });

  describe("windowTargetCelsius", () => {
    const config = validateConfig(validRaw());
    const baseRoom = (): Room => {
      const first = resolveRoomsOf(config)[0];
      if (first === undefined) throw new Error("no room");
      return first;
    };
    const room = (target: WindowTarget, frost?: number): Room => ({
      ...baseRoom(),
      presets: { comfort: undefined, eco: undefined, frost, boost: undefined },
      window: { ...DEFAULT_WINDOW_SETTINGS, target },
    });
    describe("With target preset frost and a room frost preset of 8", () => {
      it("returns 8", () => {
        expect(windowTargetCelsius(config, room({ kind: "preset", preset: "frost" }, 8))).toBe(8);
      });
    });
    describe("With target preset frost and no room frost preset", () => {
      it("returns the house frost", () => {
        expect(windowTargetCelsius(config, room({ kind: "preset", preset: "frost" }))).toBe(8);
      });
    });
    describe("With target 6", () => {
      it("returns 6", () => {
        expect(windowTargetCelsius(config, room({ kind: "celsius", celsius: 6 }))).toBe(6);
      });
    });
  });

  describe("DEFAULT_SETTINGS", () => {
    it("sensorStaleAfterMs is 120 minutes", () => {
      expect(DEFAULT_SETTINGS.sensorStaleAfterMs).toBe(120 * 60 * 1000);
    });
  });

  describe("sensorId", () => {
    describe("With an ha sensor", () => {
      it("returns its ref", () => {
        const sensor: SensorRef = { ref: "ha:sensor.x", weight: 1 };
        expect(sensorId(sensor)).toBe("ha:sensor.x");
      });
    });
  });

  describe("validateConfig (heat networks)", () => {
    const NET_A = {
      id: "a",
      name: "Boiler A",
      outputs: [{ entity: "ha:input_boolean.boiler_a" }],
      armed: true,
      min_on_min: 10,
    };
    const NET_B = {
      id: "b",
      name: "Boiler B",
      outputs: [{ entity: "ha:switch.boiler_b", invert: true }, { entity: "ha:switch.pump_b" }],
    };
    const withNetworks = (networks: unknown): Record<string, unknown> =>
      patched(["heat_networks"], networks);
    /** The document with `value` at `keys` below `settings`. */
    const withSetting = (keys: readonly string[], value: unknown): Record<string, unknown> => {
      const [first = "", ...rest] = keys;
      const nested = rest.reduceRight<unknown>((acc, key) => ({ [key]: acc }), value);
      return patched(["settings", first], nested);
    };
    /** The document with `value` at `key` of a single network. */
    const withNetworkKey = (key: string, value: unknown): Record<string, unknown> =>
      withNetworks([{ id: "a", name: "A", [key]: value }]);
    type Case = readonly [string, Record<string, unknown>, string];
    /** The same bad value in settings and, where a network may hold the key, in a network. */
    const ranged = (keys: readonly string[], value: unknown): readonly Case[] => {
      const where: readonly Case[] = [
        [`settings ${keys.join(".")}`, withSetting(keys, value), `settings.${keys.join(".")}`],
      ];
      const [section, key = ""] = keys;
      if (section !== "heat_output" || key === "stale_after_min") return where;
      return [
        ...where,
        [`a network ${key}`, withNetworkKey(key, value), `heat_networks[0].${key}`],
      ];
    };
    const config = (): Config => validateConfig(validRaw());

    describe("With no heat keys anywhere", () => {
      it("gives settings.heatDemand threshold 0.3 and debounce 2 min", () => {
        expect(config().settings.heatDemand).toEqual({
          thresholdC: 0.3,
          runningDebounceMs: 2 * 60 * 1000,
        });
      });
      it("gives settings.frostFloorC 5", () => {
        expect(config().settings.frostFloorC).toBe(5);
      });
      it("gives settings.heatOutput min_rooms 1, on_delay 30 s, min_on 5 min, min_off 5 min, max_on 6 h, stale_after 120 min", () => {
        expect(config().settings.heatOutput).toEqual({
          minRooms: 1,
          onDelayMs: 30 * 1000,
          minOnMs: 5 * 60 * 1000,
          minOffMs: 5 * 60 * 1000,
          maxOnMs: 6 * 60 * 60 * 1000,
          staleAfterMs: 120 * 60 * 1000,
        });
      });
      it.each([15, 240])(
        "accepts stale_after_min %j (15: a 0.8.0/0.8.1 config stays valid)",
        (minutes) => {
          const parsed = validateConfig(withSetting(["heat_output", "stale_after_min"], minutes));
          expect(parsed.settings.heatOutput.staleAfterMs).toBe(minutes * 60 * 1000);
        },
      );
      it("gives no heat networks, no valve entries and no default network", () => {
        expect(config().heatNetworks).toEqual([]);
        expect(config().valves.size).toBe(0);
        expect(config().settings.heatNetwork).toBeUndefined();
      });
      it("gives every room entry heatNetwork undefined and heatRequest count", () => {
        const entries = [...config().rooms.values()];
        expect(entries.length).toBeGreaterThan(0);
        expect(entries.map((entry) => [entry.heatNetwork, entry.heatRequest])).toEqual(
          entries.map(() => [undefined, "count"]),
        );
      });
    });

    describe("With networks a (outputs ha:input_boolean.boiler_a, armed, min_on_min 10) and b (outputs ha:switch.boiler_b invert, ha:switch.pump_b)", () => {
      it("gives both networks with their outputs, armed flags and timing patches", () => {
        const none = {
          minRooms: undefined,
          onDelayMs: undefined,
          minOnMs: undefined,
          minOffMs: undefined,
          maxOnMs: undefined,
        };
        expect(validateConfig(withNetworks([NET_A, NET_B])).heatNetworks).toEqual([
          {
            id: "a",
            name: "Boiler A",
            outputs: [{ entity: "ha:input_boolean.boiler_a", invert: false }],
            armed: true,
            timing: { ...none, minOnMs: 10 * 60 * 1000 },
          },
          {
            id: "b",
            name: "Boiler B",
            outputs: [
              { entity: "ha:switch.boiler_b", invert: true },
              { entity: "ha:switch.pump_b", invert: false },
            ],
            armed: false,
            timing: none,
          },
        ]);
      });
    });

    describe("With settings.heat_network a, a room heat_network b and a valve entry heat_network a", () => {
      it("sets the default, the room entry and the valve entry", () => {
        const raw = {
          ...withSetting(["heat_network"], "a"),
          heat_networks: [NET_A, NET_B],
          rooms: { office: { heat_network: "b" } },
          valves: { "z2m:0x1": { heat_network: "a" } },
        };
        const result = validateConfig(raw);
        expect(result.settings.heatNetwork).toBe("a");
        expect(result.rooms.get("office")?.heatNetwork).toBe("b");
        expect(result.valves.get("z2m:0x1")).toEqual({ heatNetwork: "a" });
      });
    });

    describe("With a reference to network c, which does not exist (default, room or valve)", () => {
      it.each([
        ["default", { settings: { heat_network: "c" } }, "settings.heat_network"],
        ["room", { rooms: { office: { heat_network: "c" } } }, "rooms.office.heat_network"],
        ["valve", { valves: { "z2m:0x1": { heat_network: "c" } } }, "valves.z2m:0x1.heat_network"],
      ])("throws ConfigError with heat_network_unknown at that key (%s)", (_label, edit, path) => {
        expectIssue(
          { ...validRaw(), heat_networks: [NET_A], ...edit },
          "heat_network_unknown",
          path,
        );
      });
    });

    describe("With two networks with id a", () => {
      it("throws ConfigError with heat_network_id_duplicate", () => {
        expectIssue(
          withNetworks([NET_A, { ...NET_B, id: "a" }]),
          "heat_network_id_duplicate",
          "heat_networks[1].id",
        );
      });
    });

    describe('With a network id "house"', () => {
      it("throws ConfigError with heat_network_id_reserved", () => {
        expectIssue(
          withNetworks([{ ...NET_A, id: "house" }]),
          "heat_network_id_reserved",
          "heat_networks[0].id",
        );
      });
    });

    describe('With a network id "Boiler A", "wing-a" or 33 characters', () => {
      it.each(["Boiler A", "wing-a", "a".repeat(33)])(
        "throws ConfigError with heat_network_id_invalid (%s)",
        (id) => {
          expectIssue(withNetworks([{ ...NET_A, id }]), "heat_network_id_invalid");
        },
      );
    });

    describe('With a network name "" or of 65 characters', () => {
      it.each(["", "n".repeat(65)])(
        "throws ConfigError with heat_network_name_invalid (%#)",
        (name) => {
          expectIssue(
            withNetworks([{ ...NET_A, name }]),
            "heat_network_name_invalid",
            "heat_networks[0].name",
          );
        },
      );
    });

    describe('With two networks named "Wing"', () => {
      it("accepts them", () => {
        const networks = [
          { ...NET_A, name: "Wing" },
          { ...NET_B, name: "Wing" },
        ];
        expect(validateConfig(withNetworks(networks)).heatNetworks.map((n) => n.name)).toEqual([
          "Wing",
          "Wing",
        ]);
      });
    });

    describe("With ha:switch.boiler in network a and in network b (or twice in a)", () => {
      const boiler = { entity: "ha:switch.boiler" };
      it("throws ConfigError with heat_output_entity_duplicate (two networks)", () => {
        expectIssue(
          withNetworks([
            { id: "a", name: "A", outputs: [boiler] },
            { id: "b", name: "B", outputs: [boiler] },
          ]),
          "heat_output_entity_duplicate",
          "heat_networks[1].outputs[0].entity",
        );
      });
      it("throws ConfigError with heat_output_entity_duplicate (twice in a)", () => {
        expectIssue(
          withNetworks([{ id: "a", name: "A", outputs: [boiler, boiler] }]),
          "heat_output_entity_duplicate",
          "heat_networks[0].outputs[1].entity",
        );
      });
    });

    describe('With an output entity "ha:light.boiler", "input_boolean.boiler", "ha:switch.Boiler" or "ha:switch.heatmaster_kab_window_enabled"', () => {
      it.each([
        "ha:light.boiler",
        "input_boolean.boiler",
        "ha:switch.Boiler",
        "ha:switch.heatmaster_kab_window_enabled",
      ])("throws ConfigError with heat_output_entity_invalid at that key (%s)", (entity) => {
        expectIssue(
          withNetworks([{ id: "a", name: "A", outputs: [{ entity }] }]),
          "heat_output_entity_invalid",
          "heat_networks[0].outputs[0].entity",
        );
      });
    });

    describe("With 9 networks, 5 outputs in one network, or 257 valve entries", () => {
      it("throws ConfigError with too_many (9 networks)", () => {
        const networks = Array.from({ length: 9 }, (_, i) => ({ id: `n${String(i)}`, name: "N" }));
        expectIssue(withNetworks(networks), "too_many", "heat_networks");
      });
      it("throws ConfigError with too_many (5 outputs)", () => {
        const outputs = Array.from({ length: 5 }, (_, i) => ({
          entity: `ha:switch.o${String(i)}`,
        }));
        expectIssue(
          withNetworks([{ id: "a", name: "A", outputs }]),
          "too_many",
          "heat_networks[0].outputs",
        );
      });
      it("throws ConfigError with too_many (257 valve entries)", () => {
        const valves = Object.fromEntries(
          Array.from({ length: 257 }, (_, i) => [`z2m:0x${String(i)}`, {}]),
        );
        expectIssue({ ...validRaw(), valves }, "too_many", "valves");
      });
    });

    describe('With a valves key "not a valve", or one of 129 characters', () => {
      it.each(["not a valve", `z2m:${"0".repeat(125)}`])(
        "throws ConfigError with valve_id_invalid (%#)",
        (key) => {
          expectIssue(
            { ...validRaw(), valves: { [key]: {} } },
            "valve_id_invalid",
            `valves.${key}`,
          );
        },
      );
    });

    describe("With each range's upper edge + 1 (on_delay_s 601, min_on_min 61, min_off_min 61, max_on_min 1441, stale_after_min 241, min_rooms 21, running_debounce_min 16, threshold_c 2.1, frost_floor_c 10.1), in settings or a network", () => {
      it.each([
        ...ranged(["heat_output", "on_delay_s"], 601),
        ...ranged(["heat_output", "min_on_min"], 61),
        ...ranged(["heat_output", "min_off_min"], 61),
        ...ranged(["heat_output", "max_on_min"], 1441),
        ...ranged(["heat_output", "stale_after_min"], 241),
        ...ranged(["heat_output", "min_rooms"], 21),
        ...ranged(["heat_demand", "running_debounce_min"], 16),
        ...ranged(["heat_demand", "threshold_c"], 2.1),
        ...ranged(["frost_floor_c"], 10.1),
      ])("throws ConfigError with setting_out_of_range at that key (%s)", (_label, raw, path) => {
        expectIssue(raw, "setting_out_of_range", path);
      });
    });

    describe("With each range's lower edge - 1 (min_rooms 0, max_on_min 29, stale_after_min 14, frost_floor_c 2.9, threshold_c 0.0, on_delay_s -1)", () => {
      it.each([
        ...ranged(["heat_output", "min_rooms"], 0),
        ...ranged(["heat_output", "max_on_min"], 29),
        ...ranged(["heat_output", "stale_after_min"], 14),
        ...ranged(["frost_floor_c"], 2.9),
        ...ranged(["heat_demand", "threshold_c"], 0),
        ...ranged(["heat_output", "on_delay_s"], -1),
      ])("throws ConfigError with setting_out_of_range at that key (%s)", (_label, raw, path) => {
        expectIssue(raw, "setting_out_of_range", path);
      });
    });

    describe("With min_on_min 2.5 or threshold_c 0.25", () => {
      it.each([
        ...ranged(["heat_output", "min_on_min"], 2.5),
        ...ranged(["heat_demand", "threshold_c"], 0.25),
      ])("throws ConfigError with setting_out_of_range at that key (%s)", (_label, raw, path) => {
        expectIssue(raw, "setting_out_of_range", path);
      });
    });

    describe("With settings max_on_min 30 and min_on_min 45", () => {
      it("throws ConfigError with heat_output_times_invalid at settings max_on_min", () => {
        expectIssue(
          withSetting(["heat_output"], { max_on_min: 30, min_on_min: 45 }),
          "heat_output_times_invalid",
          "settings.heat_output.max_on_min",
        );
      });
    });

    describe("With settings min_on_min 45 and a network max_on_min 40", () => {
      it("throws ConfigError with heat_output_times_invalid at that network's max_on_min", () => {
        const raw = {
          ...withSetting(["heat_output"], { min_on_min: 45 }),
          heat_networks: [{ id: "a", name: "A", max_on_min: 40 }],
        };
        expectIssue(raw, "heat_output_times_invalid", "heat_networks[0].max_on_min");
      });
    });

    describe("With max_on_min 30 and min_on_min 30", () => {
      it("accepts it", () => {
        const result = validateConfig(
          withSetting(["heat_output"], { max_on_min: 30, min_on_min: 30 }),
        );
        expect([result.settings.heatOutput.minOnMs, result.settings.heatOutput.maxOnMs]).toEqual([
          30 * 60 * 1000,
          30 * 60 * 1000,
        ]);
      });
    });

    describe('With frost_floor_c "5" or a network armed "yes"', () => {
      it("throws ConfigError with type_invalid at that key (frost_floor_c)", () => {
        expectIssue(withSetting(["frost_floor_c"], "5"), "type_invalid", "settings.frost_floor_c");
      });
      it("throws ConfigError with type_invalid at that key (armed)", () => {
        expectIssue(withNetworkKey("armed", "yes"), "type_invalid", "heat_networks[0].armed");
      });
    });

    describe("With an unknown key under heat_output or in a network", () => {
      it("throws ConfigError at that key (heat_output)", () => {
        expectIssue(
          withSetting(["heat_output", "bogus"], 1),
          "key_unknown",
          "settings.heat_output.bogus",
        );
      });
      it("throws ConfigError at that key (a network)", () => {
        expectIssue(withNetworkKey("bogus", 1), "key_unknown", "heat_networks[0].bogus");
      });
    });

    describe('With a room\'s heat_request "ignore"', () => {
      it("sets that entry's heatRequest ignore", () => {
        const result = validateConfig(withRooms({ office: { heat_request: "ignore" } }));
        expect(result.rooms.get("office")?.heatRequest).toBe("ignore");
      });
    });

    describe("With a room's house_modes ignore", () => {
      it("gives that entry houseModes ignore", () => {
        const result = validateConfig(withRooms({ office: { house_modes: "ignore" } }));
        expect(result.rooms.get("office")?.houseModes).toBe("ignore");
      });
    });

    describe("With a room's house_modes target", () => {
      it("reports window_value_unsupported at rooms.<id>.house_modes", () => {
        expectIssue(
          withRooms({ office: { house_modes: "target" } }),
          "window_value_unsupported",
          "rooms.office.house_modes",
        );
      });
    });

    describe("With an entry without house_modes", () => {
      const config = validateConfig(withRooms({ office: {} }));
      it("gives follow", () => {
        expect(config.rooms.get("office")?.houseModes).toBe("follow");
      });
      it("configToRaw writes house_modes follow", () => {
        expect(configToRaw(config).rooms?.office?.house_modes).toBe("follow");
      });
    });

    describe('With a room\'s heat_request "skip"', () => {
      it("throws ConfigError with heat_request_unsupported at that key", () => {
        expectIssue(
          withRooms({ office: { heat_request: "skip" } }),
          "heat_request_unsupported",
          "rooms.office.heat_request",
        );
      });
    });
  });

  describe("parseConfig (settings.notifications)", () => {
    const withNotifications = (notifications: unknown): Record<string, unknown> =>
      patched(["settings", "notifications"], notifications);
    describe("With no notifications section", () => {
      it("gives enabled true, delayMs 5 min, push []", () => {
        expect(validateConfig(validRaw()).settings.notifications).toEqual({
          enabled: true,
          delayMs: 5 * 60_000,
          push: [],
        });
      });
    });
    describe("With delay_min 0 and 60", () => {
      it("accepts each", () => {
        for (const delay of [0, 60]) {
          expect(
            validateConfig(withNotifications({ delay_min: delay })).settings.notifications.delayMs,
          ).toBe(delay * 60_000);
        }
      });
    });
    describe("With delay_min -1 or 61", () => {
      it("reports setting_out_of_range at settings.notifications.delay_min", () => {
        for (const delay of [-1, 61]) {
          expectIssue(
            withNotifications({ delay_min: delay }),
            "setting_out_of_range",
            "settings.notifications.delay_min",
          );
        }
      });
    });
    describe('With push ["notify.mobile_app_pixel_9"]', () => {
      it("accepts it", () => {
        expect(
          validateConfig(withNotifications({ push: ["notify.mobile_app_pixel_9"] })).settings
            .notifications.push,
        ).toEqual(["notify.mobile_app_pixel_9"]);
      });
    });
    describe('With push ["mobile_app_pixel_9"] or ["light.kitchen"]', () => {
      it("reports a refusal at settings.notifications.push[0]", () => {
        for (const entry of ["mobile_app_pixel_9", "light.kitchen"]) {
          expectIssue(
            withNotifications({ push: [entry] }),
            "type_invalid",
            "settings.notifications.push[0]",
          );
        }
      });
    });
    describe('With push ["notify.a", "notify.a"] (F6)', () => {
      it("reports notify_service_duplicate at settings.notifications.push[1]", () => {
        expectIssue(
          withNotifications({ push: ["notify.a", "notify.a"] }),
          "notify_service_duplicate",
          "settings.notifications.push[1]",
        );
      });
    });
    describe("With an unknown key under notifications", () => {
      it("reports key_unknown, as other sections do", () => {
        expectIssue(
          withNotifications({ loud: true }),
          "key_unknown",
          "settings.notifications.loud",
        );
      });
    });
    describe("configToRaw", () => {
      describe("With notifications at their defaults", () => {
        it("round-trips through parseConfig unchanged", () => {
          const config = validateConfig(validRaw());
          expect(validateConfig(configToRaw(config)).settings.notifications).toEqual(
            config.settings.notifications,
          );
        });
      });
      describe("With notifications set", () => {
        it("round-trips through parseConfig unchanged", () => {
          const config = validateConfig(
            withNotifications({ enabled: false, delay_min: 10, push: ["notify.family"] }),
          );
          expect(validateConfig(configToRaw(config)).settings.notifications).toEqual({
            enabled: false,
            delayMs: 10 * 60_000,
            push: ["notify.family"],
          });
        });
      });
    });
  });

  describe("configToRaw (heat networks)", () => {
    describe("With the defaults", () => {
      const raw = (): RawConfig => configToRaw(validateConfig(validRaw()));
      it("writes heat_demand, frost_floor_c and settings.heat_output", () => {
        expect(raw().settings?.heat_demand).toEqual({ threshold_c: 0.3, running_debounce_min: 2 });
        expect(raw().settings?.frost_floor_c).toBe(5);
        expect(raw().settings?.heat_output).toEqual({
          min_rooms: 1,
          on_delay_s: 30,
          min_on_min: 5,
          min_off_min: 5,
          max_on_min: 360,
          stale_after_min: 120,
        });
      });
      it('writes no heat_networks, no valves and no heat_network, and heat_request "count"', () => {
        expect(raw()).not.toHaveProperty("heat_networks");
        expect(raw()).not.toHaveProperty("valves");
        expect(raw().settings).not.toHaveProperty("heat_network");
        for (const entry of Object.values(raw().rooms ?? {})) {
          expect(entry).not.toHaveProperty("heat_network");
          expect(entry.heat_request).toBe("count");
        }
      });
    });

    describe("With two networks, timings set in one, a default, a valve entry and an ignored room", () => {
      it("reads back equal", () => {
        const doc = {
          ...validRaw(),
          settings: { ...validRaw().settings, heat_network: "a" },
          heat_networks: [
            {
              id: "a",
              name: "Boiler A",
              outputs: [{ entity: "ha:input_boolean.boiler_a" }],
              armed: true,
              min_rooms: 2,
              on_delay_s: 0,
              min_on_min: 10,
              min_off_min: 0,
              max_on_min: 60,
            },
            { id: "b", name: "B", outputs: [{ entity: "ha:switch.b", invert: true }] },
          ],
          valves: { "z2m:0x1": { heat_network: "b" }, "z2m:0x2": {} },
          rooms: { office: { heat_request: "ignore", heat_network: "b" } },
        };
        const config = validateConfig(doc);
        expect(config.heatNetworks).toHaveLength(2);
        expect(validateConfig(configToRaw(config))).toEqual(config);
      });
    });
  });
});

describe("window settings in the config", () => {
  const WINDOW_ENTRY = [...ROOM, "window"] as const;

  describe("validateConfig", () => {
    describe("With no window keys", () => {
      const config = validateConfig(validRaw());
      it("gives every room the default window settings", () => {
        expect(config.settings.window).toEqual(DEFAULT_WINDOW_SETTINGS);
      });
      it("gives every entry no contacts", () => {
        expect([...config.rooms.values()].map((entry) => entry.contacts)).toEqual([[], []]);
      });
    });

    describe("With settings.window.temperature.drop_c 0.6", () => {
      it("sets the house drop to 0.6", () => {
        const config = validateConfig(
          patched(["settings", "window"], { temperature: { drop_c: 0.6 } }),
        );
        expect(config.settings.window.temperature.dropC).toBe(0.6);
      });
    });

    describe('With a room window.limit_min "none"', () => {
      it("sets the room limit to none", () => {
        const config = validateConfig(patched([...WINDOW_ENTRY], { limit_min: "none" }));
        expect(config.rooms.get("living_room")?.window.limitMs).toBe("none");
      });
    });

    describe('With a room window.target "eco"', () => {
      it("sets the room target to the eco preset", () => {
        const config = validateConfig(patched([...WINDOW_ENTRY], { target: "eco" }));
        expect(config.rooms.get("living_room")?.window.target).toEqual({
          kind: "preset",
          preset: "eco",
        });
      });
    });

    describe("With window.target 6.5", () => {
      it("sets the target to 6.5 °C", () => {
        const config = validateConfig(patched([...WINDOW_ENTRY], { target: 6.5 }));
        expect(config.rooms.get("living_room")?.window.target).toEqual({
          kind: "celsius",
          celsius: 6.5,
        });
      });
    });

    describe("With open_debounce_s 601", () => {
      it("throws ConfigError at settings.window.open_debounce_s", () => {
        expectIssue(
          patched(["settings", "window"], { open_debounce_s: 601 }),
          "setting_out_of_range",
          "settings.window.open_debounce_s",
        );
      });
    });

    describe("With temperature.drop_c 0.05", () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          patched([...WINDOW_ENTRY], { temperature: { drop_c: 0.05 } }),
          "setting_out_of_range",
          "rooms.living_room.window.temperature.drop_c",
        );
      });
    });

    describe('With window.action "close"', () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          patched([...WINDOW_ENTRY], { action: "close" }),
          "window_value_unsupported",
          "rooms.living_room.window.action",
        );
      });
    });

    describe('With a contact ref "ha:sensor.x"', () => {
      it("throws ConfigError at the contact", () => {
        expectIssue(
          onlyRoom({ contacts: [{ ref: "ha:sensor.x" }] }),
          "contact_ref_invalid",
          "rooms.living_room.contacts[0].ref",
        );
      });
    });

    describe("With the same contact twice in one entry", () => {
      it("throws ConfigError at the second", () => {
        const door = { ref: "ha:binary_sensor.door" };
        expectIssue(
          onlyRoom({ contacts: [door, door] }),
          "contact_duplicate",
          "rooms.living_room.contacts[1].ref",
        );
      });
    });

    describe("With 17 contacts", () => {
      it("throws ConfigError at contacts", () => {
        const contacts = Array.from({ length: MAX_CONTACTS + 1 }, (_, i) => ({
          ref: `ha:binary_sensor.c${String(i)}`,
        }));
        expectIssue(onlyRoom({ contacts }), "too_many", "rooms.living_room.contacts");
      });
    });

    describe("With a contact without role", () => {
      it("gives role window", () => {
        const config = validateConfig(onlyRoom({ contacts: [{ ref: "ha:binary_sensor.door" }] }));
        expect(config.rooms.get("living_room")?.contacts).toEqual([
          { ref: "ha:binary_sensor.door", role: "window" },
        ]);
      });
    });

    describe("With role inner_door", () => {
      it("accepts it", () => {
        const contacts = [{ ref: "ha:binary_sensor.door", role: "inner_door" }];
        const config = validateConfig(onlyRoom({ contacts }));
        expect(config.rooms.get("living_room")?.contacts).toEqual(contacts);
      });
    });

    describe('With role "door"', () => {
      it("reports window_value_unsupported at rooms.<id>.contacts[0].role", () => {
        expectIssue(
          onlyRoom({ contacts: [{ ref: "ha:binary_sensor.door", role: "door" }] }),
          "window_value_unsupported",
          "rooms.living_room.contacts[0].role",
        );
      });
    });

    describe("With a contact listed in two rooms", () => {
      it("accepts it", () => {
        const contacts = [{ ref: "ha:binary_sensor.door", role: "window" }];
        const raw = withRooms({ a: { contacts }, b: { contacts } });
        expect(validateConfig(raw).rooms.get("b")?.contacts).toEqual(contacts);
      });
    });
  });

  describe("configToRaw", () => {
    describe("With a contact read without a role", () => {
      it("writes role window", () => {
        const config = validateConfig(onlyRoom({ contacts: [{ ref: "ha:binary_sensor.door" }] }));
        expect(configToRaw(config).rooms?.living_room?.contacts).toStrictEqual([
          { ref: "ha:binary_sensor.door", role: "window" },
        ]);
      });
    });

    describe("With an inner_door contact", () => {
      it("writes role inner_door and round-trips", () => {
        const contacts = [{ ref: "ha:binary_sensor.door", role: "inner_door" }];
        const config = validateConfig(onlyRoom({ contacts }));
        expect(configToRaw(config).rooms?.living_room?.contacts).toStrictEqual(contacts);
        expect(validateConfig(configToRaw(config))).toEqual(config);
      });
    });

    describe("With a room window patch of end stopped_falling only", () => {
      it("writes only window.temperature.end on the entry", () => {
        const base = validateConfig(validRaw());
        const entry = base.rooms.get("office");
        if (entry === undefined) throw new Error("no entry");
        const changed: Config = {
          ...base,
          rooms: new Map([
            [
              "office",
              {
                ...entry,
                window: {
                  ...entry.window,
                  temperature: { ...entry.window.temperature, end: "stopped_falling" },
                },
              },
            ],
          ]),
        };
        expect(configToRaw(changed).rooms?.office?.window).toStrictEqual({
          temperature: { end: "stopped_falling" },
        });
      });
    });

    describe("Round trip", () => {
      fcTest.prop([arbConfig])(
        "validateConfig(configToRaw(c)) equals c for arbitrary window settings",
        (config) => {
          expect(validateConfig(configToRaw(config))).toEqual(config);
        },
      );
    });
  });
});

describe("season settings in the config", () => {
  const SCHEDULE_SEASONS = ["schedules", 0, "seasons"] as const;
  const SEASON_OFF_ENTRY = [...ROOM, "season_off"] as const;
  const monthDay = (month: number, day: number): Temporal.PlainMonthDay =>
    Temporal.PlainMonthDay.from({ month, day });
  const startsOf = (...starts: readonly (readonly [string, string])[]): unknown =>
    starts.map(([from, season]) => ({ from, season }));
  /** The valid document with `settings.seasons` set to the given object. */
  const withSeasons = (seasons: unknown): Record<string, unknown> =>
    patched(["settings"], { ...validRaw().settings, seasons });
  const withOutdoor = (outdoor: unknown): Record<string, unknown> => withSeasons({ outdoor });
  const withStarts = (...starts: readonly (readonly [string, string])[]): Record<string, unknown> =>
    withSeasons({ starts: startsOf(...starts) });

  describe("validateConfig", () => {
    describe("With no season keys", () => {
      const config = validateConfig(validRaw());
      it("gives the house the default starts and no outdoor source", () => {
        expect(config.settings.seasons).toEqual(DEFAULT_SEASON_SETTINGS);
        expect(config.settings.seasons.outdoor.source).toBeUndefined();
      });
      it("gives every schedule no season settings", () => {
        expect(config.schedules.map((schedule) => schedule.seasons)).toEqual([{}, {}]);
      });
      it("gives every room the default season_off settings", () => {
        expect(config.settings.seasonOff).toEqual(DEFAULT_SEASON_OFF);
        expect(config.rooms.get("living_room")?.seasonOff).toEqual(NO_SEASON_OFF_PATCH);
        expect(resolveRoomsOf(config).map((room) => room.seasonOff)).toEqual([DEFAULT_SEASON_OFF]);
      });
    });

    describe('With starts [{ from: "10-01", season: "winter" }]', () => {
      it("sets one start on 1 October", () => {
        const config = validateConfig(withStarts(["10-01", "winter"]));
        expect(config.settings.seasons.starts).toEqual([
          { from: monthDay(10, 1), season: "winter" },
        ]);
      });
    });

    describe('With a start "02-29"', () => {
      it("throws ConfigError with season_date_invalid at the start", () => {
        expectIssue(
          withStarts(["02-29", "winter"]),
          "season_date_invalid",
          "settings.seasons.starts[0].from",
        );
      });
    });

    describe('With a start "04-31"', () => {
      it("throws ConfigError with season_date_invalid (parsed with overflow reject)", () => {
        expectIssue(
          withStarts(["04-31", "winter"]),
          "season_date_invalid",
          "settings.seasons.starts[0].from",
        );
      });
    });

    describe('With two starts "12-01"', () => {
      it("throws ConfigError with season_date_duplicate at the second", () => {
        expectIssue(
          withStarts(["12-01", "winter"], ["12-01", "summer"]),
          "season_date_duplicate",
          "settings.seasons.starts[1].from",
        );
      });
    });

    describe('With a start season "spring"', () => {
      it("throws ConfigError with season_unknown", () => {
        expectIssue(
          withStarts(["03-01", "spring"]),
          "season_unknown",
          "settings.seasons.starts[0].season",
        );
      });
    });

    describe("With starts []", () => {
      it("throws ConfigError with season_starts_empty", () => {
        expectIssue(withSeasons({ starts: [] }), "season_starts_empty", "settings.seasons.starts");
      });
    });

    describe("With 25 starts", () => {
      it("throws ConfigError with season_starts_too_many", () => {
        const days = Array.from({ length: MAX_SEASON_STARTS + 1 }, (_, i): [string, string] => [
          `${i < 12 ? "01" : "02"}-${String((i % 12) + 1).padStart(2, "0")}`,
          "winter",
        ]);
        expectIssue(withStarts(...days), "season_starts_too_many", "settings.seasons.starts");
      });
    });

    describe('With outdoor.source "ha:weather.weer_home"', () => {
      it("sets the source", () => {
        const config = validateConfig(withOutdoor({ source: "ha:weather.weer_home" }));
        expect(config.settings.seasons.outdoor.source).toBe("ha:weather.weer_home");
      });
    });

    describe('With outdoor.source "ha:binary_sensor.x"', () => {
      it("throws ConfigError with outdoor_source_invalid", () => {
        expectIssue(
          withOutdoor({ source: "ha:binary_sensor.x" }),
          "outdoor_source_invalid",
          "settings.seasons.outdoor.source",
        );
      });
    });

    describe("With threshold_c 25.1, hysteresis_c 0.4 or window_h 73", () => {
      it("throws ConfigError at each key", () => {
        for (const [key, value] of [
          ["threshold_c", 25.1],
          ["hysteresis_c", 0.4],
          ["window_h", 73],
        ] as const) {
          expectIssue(
            withOutdoor({ [key]: value }),
            "setting_out_of_range",
            `settings.seasons.outdoor.${key}`,
          );
        }
      });
    });

    describe("With threshold_c 10.05", () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          withOutdoor({ threshold_c: 10.05 }),
          "setting_out_of_range",
          "settings.seasons.outdoor.threshold_c",
        );
      });
    });

    describe("With a schedule's seasons.summer as week blocks", () => {
      it("sets the summer setting to that week", () => {
        const config = validateConfig(patched([...SCHEDULE_SEASONS], { summer: ECO_WEEK }));
        const summer = config.schedules[0]?.seasons.summer;
        expect(summer?.kind).toBe("week");
        if (summer?.kind !== "week") throw new Error("not a week");
        expect(summer.week.mon.map((point) => point.preset)).toEqual(["eco"]);
        expect(summer.week.sun.map((point) => point.preset)).toEqual(["eco"]);
      });
    });

    describe('With a schedule\'s seasons.winter "off"', () => {
      it("sets the winter setting to off", () => {
        const config = validateConfig(patched([...SCHEDULE_SEASONS], { winter: "off" }));
        expect(config.schedules[0]?.seasons).toEqual({ winter: { kind: "off" } });
      });
    });

    describe("With a schedule's seasons.summer 3", () => {
      it("throws ConfigError with season_setting_invalid", () => {
        expectIssue(
          patched([...SCHEDULE_SEASONS], { summer: 3 }),
          "season_setting_invalid",
          "schedules[0].seasons.summer",
        );
      });
    });

    describe("With a schedule's summer week missing Sunday", () => {
      it("throws ConfigError with day_missing under seasons.summer", () => {
        const week = [{ days: ["mon", "tue", "wed", "thu", "fri", "sat"], temperature: ECO }];
        expectIssue(
          patched([...SCHEDULE_SEASONS], { summer: week }),
          "day_missing",
          "schedules[0].seasons.summer",
        );
      });
    });

    describe('With a room season_off.target "eco"', () => {
      it("sets the room target to the eco preset", () => {
        const config = validateConfig(patched([...SEASON_OFF_ENTRY], { target: "eco" }));
        expect(config.rooms.get("living_room")?.seasonOff.target).toEqual({
          kind: "preset",
          preset: "eco",
        });
      });
    });

    describe('With season_off.action "close"', () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          patched([...SEASON_OFF_ENTRY], { action: "close" }),
          "window_value_unsupported",
          "rooms.living_room.season_off.action",
        );
      });
    });
  });

  describe("configToRaw", () => {
    describe("With a schedule without season settings", () => {
      it("writes no seasons on it", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        expect(raw.schedules?.map((schedule) => "seasons" in schedule)).toEqual([false, false]);
      });
    });

    describe("With the default house seasons", () => {
      it("writes settings.seasons with the four starts and the outdoor defaults", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        expect(raw.settings?.seasons).toStrictEqual({
          starts: [
            { from: "12-01", season: "winter" },
            { from: "03-01", season: "autumn_spring" },
            { from: "06-01", season: "summer" },
            { from: "09-01", season: "autumn_spring" },
          ],
          outdoor: {
            threshold_c: 10,
            hysteresis_c: 2,
            window_h: 24,
            method: "average",
            fallback: "on",
          },
        });
      });
    });

    describe("Round trip", () => {
      fcTest.prop([arbConfig])(
        "validateConfig(configToRaw(c)) equals c for arbitrary season settings",
        (config) => {
          expect(validateConfig(configToRaw(config))).toEqual(config);
        },
      );
    });
  });

  describe("seasonOffCelsius", () => {
    const config = validateConfig(validRaw());
    const room = (target: WindowTarget, frost?: number): Room => {
      const first = resolveRoomsOf(config)[0];
      if (first === undefined) throw new Error("no room");
      return {
        ...first,
        presets: { comfort: undefined, eco: undefined, frost, boost: undefined },
        seasonOff: { ...DEFAULT_SEASON_OFF, target },
      };
    };
    describe("With target preset frost and a room frost preset of 8", () => {
      it("returns 8", () => {
        expect(seasonOffCelsius(config, room({ kind: "preset", preset: "frost" }, 8))).toBe(8);
      });
    });
    describe("With target 6", () => {
      it("returns 6", () => {
        expect(seasonOffCelsius(config, room({ kind: "celsius", celsius: 6 }))).toBe(6);
      });
    });
  });
});

describe("house-mode settings in the config", () => {
  const HOUSE_MODES_KEY = ["settings", "house_modes"] as const;
  const SCHEDULE_HOUSE_MODES = ["schedules", 0, "house_modes"] as const;
  const plain = (hour: number, minute = 0): Temporal.PlainTime =>
    Temporal.PlainTime.from({ hour, minute });
  /** The valid document with `settings.house_modes` set to `houseModes`. */
  const withHouseModes = (houseModes: unknown): Record<string, unknown> =>
    patched(["settings"], { ...validRaw().settings, house_modes: houseModes });
  const withPresence = (presence: unknown): Record<string, unknown> => withHouseModes({ presence });
  const withAway = (away: unknown): Record<string, unknown> => withHouseModes({ away });
  const withVacation = (vacation: unknown): Record<string, unknown> => withHouseModes({ vacation });
  const trackerRefs = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `ha:person.p${String(i)}`);

  describe("validateConfig", () => {
    describe("With no house-mode keys", () => {
      const config = validateConfig(validRaw());
      it("gives the house no trackers, home zones [ha:zone.home], no keep-home entities", () => {
        expect(config.settings.houseModes.presence).toMatchObject({
          trackers: [],
          homeZones: ["ha:zone.home"],
          keepHome: [],
        });
      });
      it("gives Away a delay of 30 min, no quiet hours, target eco, notify off", () => {
        expect(config.settings.houseModes.away).toEqual({
          delayMs: 30 * 60 * 1000,
          quietHours: undefined,
          target: { kind: "preset", preset: "eco" },
          notify: false,
          endDelayMs: 0,
        });
      });
      it("gives Vacation after_away 24 h and target frost", () => {
        expect(config.settings.houseModes.vacation).toEqual({
          afterAwayMs: 24 * 60 * 60 * 1000,
          target: { kind: "preset", preset: "frost" },
          end: "either",
          calendar: undefined,
          calendarMatch: "Vacation",
        });
      });
      it("gives forced_until change and house_mode_change resume_heating", () => {
        expect(config.settings.houseModes.forcedUntil).toBe("change");
        expect(config.settings.houseModeChange).toBe("resume_heating");
        expect(config.settings.houseModes).toEqual(DEFAULT_HOUSE_MODES);
      });
      it("gives every schedule no house-mode settings", () => {
        expect(config.schedules.map((schedule) => schedule.houseModes)).toEqual([{}, {}]);
      });
    });

    describe('With trackers ["ha:person.igor", "ha:person.yulia"]', () => {
      it("sets both trackers", () => {
        const config = validateConfig(
          withPresence({ trackers: ["ha:person.igor", "ha:person.yulia"] }),
        );
        expect(config.settings.houseModes.presence.trackers).toEqual([
          "ha:person.igor",
          "ha:person.yulia",
        ]);
      });
    });

    describe('With tracker "ha:sensor.phone"', () => {
      it("throws ConfigError with tracker_ref_invalid at the entry", () => {
        expectIssue(
          withPresence({ trackers: ["ha:sensor.phone"] }),
          "tracker_ref_invalid",
          "settings.house_modes.presence.trackers[0]",
        );
      });
    });

    describe('With tracker "person.igor" (no ha: prefix)', () => {
      it("throws ConfigError with tracker_ref_invalid", () => {
        expectIssue(withPresence({ trackers: ["person.igor"] }), "tracker_ref_invalid");
      });
    });

    describe("With the same tracker twice", () => {
      it("throws ConfigError with presence_ref_duplicate at the second", () => {
        expectIssue(
          withPresence({ trackers: ["ha:person.igor", "ha:person.igor"] }),
          "presence_ref_duplicate",
          "settings.house_modes.presence.trackers[1]",
        );
      });
    });

    describe("With 33 trackers", () => {
      it("throws ConfigError with presence_refs_too_many", () => {
        expectIssue(
          withPresence({ trackers: trackerRefs(33) }),
          "presence_refs_too_many",
          "settings.house_modes.presence.trackers",
        );
      });
      it("accepts 32", () => {
        const config = validateConfig(withPresence({ trackers: trackerRefs(32) }));
        expect(config.settings.houseModes.presence.trackers).toHaveLength(MAX_PRESENCE_REFS);
      });
    });

    describe('With home_zones ["ha:zone.near_home", "ha:zone.home"]', () => {
      it("sets both zones in that order", () => {
        const config = validateConfig(
          withPresence({ home_zones: ["ha:zone.near_home", "ha:zone.home"] }),
        );
        expect(config.settings.houseModes.presence.homeZones).toEqual([
          "ha:zone.near_home",
          "ha:zone.home",
        ]);
      });
    });

    describe('With home_zones ["ha:person.igor"]', () => {
      it("throws ConfigError with zone_ref_invalid", () => {
        expectIssue(withPresence({ home_zones: ["ha:person.igor"] }), "zone_ref_invalid");
      });
    });

    describe('With keep_home ["ha:input_boolean.guest_mode"]', () => {
      it("sets it", () => {
        const config = validateConfig(withPresence({ keep_home: ["ha:input_boolean.guest_mode"] }));
        expect(config.settings.houseModes.presence.keepHome).toEqual([
          "ha:input_boolean.guest_mode",
        ]);
      });
    });

    describe('With keep_home ["ha:person.igor"]', () => {
      it("throws ConfigError with keep_home_ref_invalid", () => {
        expectIssue(withPresence({ keep_home: ["ha:person.igor"] }), "keep_home_ref_invalid");
      });
    });

    describe("With delay_min 241 or 7.5", () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          withAway({ delay_min: 241 }),
          "setting_out_of_range",
          "settings.house_modes.away.delay_min",
        );
        expectIssue(
          withAway({ delay_min: 7.5 }),
          "setting_out_of_range",
          "settings.house_modes.away.delay_min",
        );
      });
    });

    describe('With quiet_hours { from: "23:00", to: "06:00" }', () => {
      it("sets quiet hours 23:00 to 06:00", () => {
        const config = validateConfig(withAway({ quiet_hours: { from: "23:00", to: "06:00" } }));
        expect(config.settings.houseModes.away.quietHours).toEqual({
          from: plain(23),
          to: plain(6),
        });
      });
    });

    describe('With quiet_hours { from: "23:00", to: "23:00" }', () => {
      it("throws ConfigError with quiet_hours_invalid", () => {
        expectIssue(
          withAway({ quiet_hours: { from: "23:00", to: "23:00" } }),
          "quiet_hours_invalid",
        );
      });
    });

    describe('With quiet_hours { from: "25:00", to: "06:00" }', () => {
      it("throws ConfigError with quiet_hours_invalid", () => {
        expectIssue(
          withAway({ quiet_hours: { from: "25:00", to: "06:00" } }),
          "quiet_hours_invalid",
          "settings.house_modes.away.quiet_hours.from",
        );
      });
    });

    describe('With after_away_h "off"', () => {
      it("sets afterAwayMs undefined", () => {
        const config = validateConfig(withVacation({ after_away_h: "off" }));
        expect(config.settings.houseModes.vacation.afterAwayMs).toBeUndefined();
      });
    });

    describe("With after_away_h 0 or 337", () => {
      it("throws ConfigError at the key", () => {
        for (const hours of [0, 337]) {
          expectIssue(
            withVacation({ after_away_h: hours }),
            "setting_out_of_range",
            "settings.house_modes.vacation.after_away_h",
          );
        }
      });
    });

    describe('With a schedule\'s house_modes.away "ignore"', () => {
      it("sets the schedule's away setting to ignore", () => {
        const config = validateConfig(patched([...SCHEDULE_HOUSE_MODES], { away: "ignore" }));
        expect(config.schedules[0]?.houseModes).toEqual({ away: { kind: "ignore" } });
      });
    });

    describe('With a schedule\'s house_modes.vacation "eco"', () => {
      it("sets the schedule's vacation setting to target eco", () => {
        const config = validateConfig(patched([...SCHEDULE_HOUSE_MODES], { vacation: "eco" }));
        expect(config.schedules[0]?.houseModes.vacation).toEqual({
          kind: "target",
          target: { kind: "preset", preset: "eco" },
        });
      });
    });

    describe("With a schedule's house_modes.vacation 6.5", () => {
      it("sets the schedule's vacation setting to target 6.5 °C", () => {
        const config = validateConfig(patched([...SCHEDULE_HOUSE_MODES], { vacation: 6.5 }));
        expect(config.schedules[0]?.houseModes.vacation).toEqual({
          kind: "target",
          target: { kind: "celsius", celsius: 6.5 },
        });
      });
    });

    describe('With a schedule\'s house_modes.away "warm"', () => {
      it("throws ConfigError with house_mode_setting_invalid", () => {
        expectIssue(
          patched([...SCHEDULE_HOUSE_MODES], { away: "warm" }),
          "house_mode_setting_invalid",
          "schedules[0].house_modes.away",
        );
      });
    });

    describe('With a room house_mode_change "ignore"', () => {
      it("sets the room entry's houseModeChange to ignore", () => {
        const config = validateConfig(patched([...ROOM, "house_mode_change"], "ignore"));
        expect(config.rooms.get("living_room")?.houseModeChange).toBe("ignore");
      });
    });

    describe("With house_modes under an unknown key", () => {
      it("throws ConfigError with key_unknown", () => {
        expectIssue(
          patched([...HOUSE_MODES_KEY], { loud: true }),
          "key_unknown",
          "settings.house_modes.loud",
        );
      });
    });
  });

  describe("configToRaw", () => {
    describe("With a schedule without house-mode settings", () => {
      it("writes no house_modes on it", () => {
        const raw = configToRaw(validateConfig(validRaw()));
        expect(raw.schedules?.map((schedule) => "house_modes" in schedule)).toEqual([false, false]);
      });
    });

    describe("With the parts for the seasons and modes alone", () => {
      fcTest.prop([arbConfig])("writes them as in the whole document", (config) => {
        const { settings } = configToRaw(config);
        expect(seasonsAndModesToRaw(config.settings)).toStrictEqual({
          seasons: settings?.seasons,
          season_off: settings?.season_off,
          house_modes: settings?.house_modes,
        });
      });
    });

    describe("With after_away undefined", () => {
      it('writes after_away_h "off"', () => {
        const config = validateConfig(withVacation({ after_away_h: "off" }));
        expect(configToRaw(config).settings?.house_modes?.vacation?.after_away_h).toBe("off");
      });
    });

    describe("With the default house modes", () => {
      const raw = configToRaw(validateConfig(validRaw()));
      it("writes settings.house_modes and house_mode_change in full, and no quiet_hours", () => {
        expect(raw.settings?.house_modes).toStrictEqual({
          presence: {
            trackers: [],
            home_zones: ["ha:zone.home"],
            near_zones: [],
            keep_home: [],
            unreporting: "ignore",
          },
          away: { delay_min: 30, target: "eco", notify: false, end_delay_min: 0 },
          vacation: {
            after_away_h: 24,
            target: "frost",
            end: "either",
            calendar_match: "Vacation",
          },
          forced_until: "change",
        });
        expect(raw.settings?.house_mode_change).toBe("resume_heating");
      });
      it("writes no house_mode_change on a room without one", () => {
        expect(raw.rooms?.living_room).not.toHaveProperty("house_mode_change");
      });
    });

    describe("Round trip", () => {
      fcTest.prop([arbConfig])(
        "validateConfig(configToRaw(c)) equals c for arbitrary house-mode settings",
        (config) => {
          expect(validateConfig(configToRaw(config))).toEqual(config);
        },
      );
    });
  });

  describe("houseModeSetting", () => {
    describe("With no house_modes on the schedule", () => {
      it("returns follow for away and for vacation", () => {
        const schedule = validateConfig(validRaw()).schedules[0];
        if (schedule === undefined) throw new Error("no schedule");
        expect(houseModeSetting(schedule, "away")).toEqual({ kind: "follow" });
        expect(houseModeSetting(schedule, "vacation")).toEqual({ kind: "follow" });
      });
    });
  });

  describe("validateConfig (presence)", () => {
    const NEAR_ZONES = "settings.house_modes.presence.near_zones";

    describe("With near_zones and unreporting set", () => {
      it("reads them, and configToRaw writes them back", () => {
        const set = { near_zones: ["ha:zone.near_home", "ha:zone.school"], unreporting: "away" };
        const config = validateConfig(withPresence(set));
        expect(config.settings.houseModes.presence).toMatchObject({
          nearZones: ["ha:zone.near_home", "ha:zone.school"],
          unreporting: "away",
        });
        expect(configToRaw(config).settings?.house_modes?.presence).toMatchObject(set);
      });
    });

    describe("With neither", () => {
      it("gives no near zone and `ignore`", () => {
        const { presence } = validateConfig(withPresence({})).settings.houseModes;
        expect([presence.nearZones, presence.unreporting]).toEqual([[], "ignore"]);
      });
    });

    describe("With a near zone that is also a home zone, or zone.home itself", () => {
      it("reports zone_in_both at that entry", () => {
        const near = ["ha:zone.school", "ha:zone.near_home"];
        expectIssue(
          withPresence({ home_zones: ["ha:zone.near_home"], near_zones: near }),
          "zone_in_both",
          `${NEAR_ZONES}[1]`,
        );
        // Also where the home zones do not list it: the state `home` always is home.
        expectIssue(
          withPresence({ home_zones: ["ha:zone.near_home"], near_zones: ["ha:zone.home"] }),
          "zone_in_both",
          `${NEAR_ZONES}[0]`,
        );
      });
    });

    describe("With a near zone that is no zone, listed twice, or a 33rd one", () => {
      it("reports the code of the home zones for each", () => {
        const zone = "ha:zone.near_home";
        const many = Array.from({ length: 33 }, (_, i) => `ha:zone.z${String(i)}`);
        expectIssue(
          withPresence({ near_zones: ["ha:person.igor"] }),
          "zone_ref_invalid",
          `${NEAR_ZONES}[0]`,
        );
        expectIssue(
          withPresence({ near_zones: [zone, zone] }),
          "presence_ref_duplicate",
          `${NEAR_ZONES}[1]`,
        );
        expectIssue(withPresence({ near_zones: many }), "presence_refs_too_many", NEAR_ZONES);
        expect(() =>
          validateConfig(withPresence({ near_zones: many.slice(0, MAX_PRESENCE_REFS) })),
        ).not.toThrow();
      });
    });

    describe('With unreporting "warm"', () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          withPresence({ unreporting: "warm" }),
          "window_value_unsupported",
          "settings.house_modes.presence.unreporting",
        );
      });
    });
  });

  describe("validateConfig (away, vacation)", () => {
    describe("With end_delay_min 0, 30, 31 and 2.5", () => {
      it("takes the first two and reports the others as delay_min does", () => {
        const delays = [0, 30].map(
          (minutes) =>
            validateConfig(withAway({ end_delay_min: minutes })).settings.houseModes.away
              .endDelayMs,
        );
        expect(delays).toEqual([0, 30 * 60 * 1000]);
        for (const minutes of [31, 2.5]) {
          expectIssue(
            withAway({ end_delay_min: minutes }),
            "setting_out_of_range",
            "settings.house_modes.away.end_delay_min",
          );
        }
      });
    });

    describe("With each of the three ends", () => {
      it("reads it, and configToRaw writes it back", () => {
        for (const end of ["date", "arrival", "either"]) {
          const config = validateConfig(withVacation({ end }));
          expect(config.settings.houseModes.vacation.end).toBe(end);
          expect(configToRaw(config).settings?.house_modes?.vacation?.end).toBe(end);
        }
      });
    });

    describe("With neither", () => {
      it("gives no delay and `either`", () => {
        const { away, vacation } = validateConfig(validRaw()).settings.houseModes;
        expect([away.endDelayMs, vacation.end]).toEqual([0, "either"]);
      });
    });

    describe('With end "never"', () => {
      it("throws ConfigError at the key", () => {
        expectIssue(
          withVacation({ end: "never" }),
          "window_value_unsupported",
          "settings.house_modes.vacation.end",
        );
      });
    });
  });

  describe("validateConfig (vacation calendar)", () => {
    const vacationOf = (vacation: unknown) => {
      const config = validateConfig(withVacation(vacation));
      const written = configToRaw(config).settings?.house_modes?.vacation;
      return [config.settings.houseModes.vacation, written] as const;
    };
    describe("With a calendar and a text to look for", () => {
      it("reads both, and configToRaw writes them back", () => {
        const [read, written] = vacationOf({
          calendar: "ha:calendar.family",
          calendar_match: "Отпуск",
        });
        expect(read).toMatchObject({ calendar: "ha:calendar.family", calendarMatch: "Отпуск" });
        expect(written).toMatchObject({ calendar: "ha:calendar.family", calendar_match: "Отпуск" });
      });
    });
    describe("With no calendar", () => {
      it('gives none and the text "Vacation", and writes no calendar key', () => {
        const [read, written] = vacationOf({});
        expect(read).toMatchObject({ calendar: undefined, calendarMatch: "Vacation" });
        expect(written).toMatchObject({ calendar_match: "Vacation" });
        expect(Object.keys(written ?? {})).not.toContain("calendar");
      });
    });
    describe("With an entity that is no calendar", () => {
      it("reports calendar_ref_invalid", () => {
        for (const calendar of ["ha:person.igor", "calendar.family", "ha:calendar.", ""]) {
          expectIssue(
            withVacation({ calendar }),
            "calendar_ref_invalid",
            "settings.house_modes.vacation.calendar",
          );
        }
        expectIssue(
          withVacation({ calendar: 5 }),
          "type_invalid",
          "settings.house_modes.vacation.calendar",
        );
      });
    });
    describe("With spaces around the text to look for", () => {
      it("reads it without them, so it matches an event with that title", () => {
        const [{ calendarMatch }] = vacationOf({ calendar_match: "  Trip " });
        expect(calendarMatch).toBe("Trip");
        const now = Temporal.ZonedDateTime.from("2026-12-24T12:00[UTC]");
        const from = now.epochMilliseconds;
        const event = { title: "Trip", from, until: from + 60 * 60 * 1000 };
        const ref = "ha:calendar.family";
        const reading = makeCalendarReading({ ref, readAt: from, events: [event] });
        const settings = { ...DEFAULT_HOUSE_MODES.vacation, calendar: ref, calendarMatch };
        expect(calendarStep(undefined, reading, settings, undefined, now)?.event).toEqual(event);
      });
      it("configToRaw writes it without them, and it reads back the same", () => {
        const [read, written] = vacationOf({ calendar_match: "  Trip " });
        expect(written?.calendar_match).toBe("Trip");
        expect(vacationOf(written)[0]).toEqual(read);
      });
      it("counts 64 characters without them", () => {
        const [read] = vacationOf({ calendar_match: ` ${"x".repeat(64)} ` });
        expect(read.calendarMatch).toBe("x".repeat(64));
      });
    });
    describe("With an empty text, only spaces, 65 characters or a control character", () => {
      it("reports name_invalid", () => {
        for (const text of ["", " ", "   ", "x".repeat(65), "a\nb"]) {
          expectIssue(
            withVacation({ calendar_match: text }),
            "name_invalid",
            "settings.house_modes.vacation.calendar_match",
          );
        }
        expect(() => vacationOf({ calendar_match: "x".repeat(64) })).not.toThrow();
      });
    });
  });

  describe("absenceCelsius", () => {
    const config = validateConfig(validRaw());
    const room: Room = (() => {
      const first = resolveRoomsOf(config)[0];
      if (first === undefined) throw new Error("no room");
      return { ...first, presets: { ...NO_PRESETS, eco: 16 } };
    })();
    describe("With follow for away, house target eco and a room eco preset of 16", () => {
      it("returns 16", () => {
        expect(absenceCelsius(config, room, { kind: "follow" }, "away")).toBe(16);
      });
    });
    describe("With follow for vacation and the house target frost", () => {
      it("returns the frost preset", () => {
        expect(absenceCelsius(config, room, { kind: "follow" }, "vacation")).toBe(8);
      });
    });
    describe("With a target setting of 12 for vacation", () => {
      it("returns 12", () => {
        const setting: HouseModeSetting = {
          kind: "target",
          target: { kind: "celsius", celsius: 12 },
        };
        expect(absenceCelsius(config, room, setting, "vacation")).toBe(12);
      });
    });
    describe("With a target setting of the comfort preset", () => {
      it("returns the room's comfort", () => {
        const setting: HouseModeSetting = {
          kind: "target",
          target: { kind: "preset", preset: "comfort" },
        };
        expect(absenceCelsius(config, room, setting, "away")).toBe(21);
      });
    });
    describe("With ignore", () => {
      it("returns undefined", () => {
        expect(absenceCelsius(config, room, { kind: "ignore" }, "away")).toBeUndefined();
      });
    });
  });
});

describe("config", () => {
  describe("parseConfig (room limits)", () => {
    describe("With min_c 17 and max_c 24", () => {
      it("gives limits { minC: 17, maxC: 24 }", () => {
        const config = validateConfig(onlyRoom({ limits: { min_c: 17, max_c: 24 } }));
        expect(config.rooms.get("living_room")?.limits).toEqual({ minC: 17, maxC: 24 });
      });
    });

    describe("With min_c 25 and max_c 20", () => {
      it("reports limits_invalid at rooms.<id>.limits", () => {
        expectIssue(
          onlyRoom({ limits: { min_c: 25, max_c: 20 } }),
          "limits_invalid",
          "rooms.living_room.limits",
        );
      });
    });

    describe("With max_c 40 or min_c 17.2", () => {
      it("reports temperature_invalid at the key", () => {
        expectIssue(
          onlyRoom({ limits: { min_c: 17, max_c: 40 } }),
          "temperature_invalid",
          "rooms.living_room.limits.max_c",
        );
        expectIssue(
          onlyRoom({ limits: { min_c: 17.2, max_c: 24 } }),
          "temperature_invalid",
          "rooms.living_room.limits.min_c",
        );
      });
    });

    describe("With an unknown key under limits", () => {
      it("reports key_unknown", () => {
        expectIssue(
          onlyRoom({ limits: { min_c: 17, max_c: 24, step_c: 1 } }),
          "key_unknown",
          "rooms.living_room.limits.step_c",
        );
      });
    });
  });

  describe("parseConfig (override_max_h)", () => {
    describe("With settings.override_max_h 12 and a room override_max_h 48", () => {
      it("gives the room overrideMaxMs 48 h and others 12 h", () => {
        const raw = onlyRoom({ override_max_h: 48 });
        const config = validateConfig({
          ...raw,
          settings: { ...validRaw().settings, override_max_h: 12 },
        });
        const membership = new Map([
          ["living_room", { name: "Living room", valveIds: ["z2m:0x00124b0000000001"] }],
          ["office", { name: "Office", valveIds: ["z2m:0x00124b0000000002"] }],
        ]);
        const rooms = resolveRooms(config, { rooms: membership, ignored: [] }).rooms;
        const capOf = (id: string): number | undefined =>
          rooms.find((room) => room.id === id)?.overrideMaxMs;
        expect(config.settings.overrideMaxMs).toBe(12 * 60 * 60 * 1000);
        expect(config.rooms.get("living_room")?.overrideMaxMs).toBe(48 * 60 * 60 * 1000);
        expect([capOf("living_room"), capOf("office")]).toEqual([
          48 * 60 * 60 * 1000,
          12 * 60 * 60 * 1000,
        ]);
      });
    });

    describe("With 0 or 169 or 2.5", () => {
      it.each([0, 169, 2.5])("reports setting_out_of_range at the key (%j)", (value) => {
        expectIssue(
          patched(["settings", "override_max_h"], value),
          "setting_out_of_range",
          "settings.override_max_h",
        );
        expectIssue(
          onlyRoom({ override_max_h: value }),
          "setting_out_of_range",
          "rooms.living_room.override_max_h",
        );
      });
    });

    describe("Without override_max_h", () => {
      it("gives no cap in settings, entries or rooms", () => {
        const config = validateConfig(validRaw());
        expect(config.settings.overrideMaxMs).toBeUndefined();
        expect(config.rooms.get("living_room")?.overrideMaxMs).toBeUndefined();
        expect(resolveRoomsOf(config)[0]?.overrideMaxMs).toBeUndefined();
      });
    });
  });

  describe("configToRaw", () => {
    describe("With override_max_h in settings and a room", () => {
      it("round-trips", () => {
        const raw = onlyRoom({ override_max_h: 48 });
        const config = validateConfig({
          ...raw,
          settings: { ...validRaw().settings, override_max_h: 12 },
        });
        const back = configToRaw(config);
        expect(back.settings?.override_max_h).toBe(12);
        expect(back.rooms?.living_room?.override_max_h).toBe(48);
        expect(validateConfig(back)).toEqual(config);
      });
    });

    describe("Without override_max_h", () => {
      it("writes no override_max_h key in settings or rooms", () => {
        const back = configToRaw(validateConfig(validRaw()));
        expect(Object.hasOwn(back.settings ?? {}, "override_max_h")).toBe(false);
        for (const entry of Object.values(back.rooms ?? {})) {
          expect(Object.hasOwn(entry, "override_max_h")).toBe(false);
        }
      });
    });

    describe("With limits", () => {
      it("round-trips", () => {
        const config = validateConfig(onlyRoom({ limits: { min_c: 17, max_c: 24 } }));
        expect(configToRaw(config).rooms?.living_room?.limits).toStrictEqual({
          min_c: 17,
          max_c: 24,
        });
        expect(validateConfig(configToRaw(config))).toEqual(config);
      });
    });

    describe("Without limits", () => {
      it("writes no limits key", () => {
        const config = validateConfig(validRaw());
        expect(config.rooms.get("living_room")?.limits).toBeUndefined();
        expect(Object.hasOwn(configToRaw(config).rooms?.living_room ?? {}, "limits")).toBe(false);
      });
    });
  });
});

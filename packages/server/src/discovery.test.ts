import { DEFAULT_SEASON_OFF, DEFAULT_WINDOW_SETTINGS } from "@heatmaster/core";
import type {
  ChildLockPolicy,
  Language,
  HeatNetworkView,
  HeatRequestView,
  HouseChoice,
  HouseView,
  PlannedVacation,
  ProblemView,
  RoomChoice,
  RoomView,
  SeasonChoice,
  SeasonHoldView,
  SeasonView,
  StateView,
  ThermostatCommand,
  WindowView,
} from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startFakeZ2m, type FakeZ2m } from "../test/fake-z2m.ts";
import {
  CHILD_LOCK_COMMAND_TOPIC,
  CHILD_LOCK_TOPIC,
  HOUSE_MODE_COMMAND_TOPIC,
  HOUSE_TOPIC,
  PRESS_TOPIC,
  PROBLEM_FEED_TOPIC,
  PROBLEMS_TOPIC,
  SEASON_COMMAND_TOPIC,
  SEASON_TOPIC,
  SYNC_OPTIONS,
  SYSTEM_STATE_TOPIC,
  VACATION_COMMAND_TOPIC,
  configMessages,
  createDiscovery,
  networkConfigTopic,
  networkStateTopic,
  parseVacationText,
  roomCommandTopic,
  roomConfigTopic,
  roomStateTopic,
  stateMessages,
  systemConfigTopic,
  type DiscoveryDeps,
  type DiscoveryMqtt,
  type DiscoveryOptions,
} from "./discovery.ts";
import { systemClock } from "./clock.ts";
import { TEXTS } from "./texts/texts.ts";
import { createMqttClient, type MqttEvent, type MqttState } from "./mqtt.ts";

const OPTIONS: DiscoveryOptions = { prefix: "homeassistant", version: "1.2.3" };
const WAIT = { timeout: 10 * 1000, interval: 5 };

function schedule(id: string, name: string): StateView["schedules"][number] {
  return { id, name, document: { id, name, week: [] } };
}

function room(id: string, extra: Partial<RoomView> = {}): RoomView {
  return {
    roomId: id,
    name: id.toUpperCase(),
    managed: true,
    currentTemperature: 19.6,
    target: 20,
    sync: "in_sync",
    degraded: false,
    hasProblem: false,
    valveIds: [],
    sensors: [],
    contacts: [],
    ...extra,
  };
}

function problem(n: number): ProblemView {
  return {
    kind: "valve_silent",
    subject: { kind: "valve", id: `z2m:${String(n)}` },
    severity: "warning",
    name: `Valve ${String(n)}`,
    data: { n: String(n) },
    id: `valve_silent:valve:z2m:${String(n)}`,
    fix: "refresh_valve",
  };
}

function view(extra: Partial<StateView> = {}): StateView {
  return {
    revision: 1,
    configState: "ok",
    house: "live",
    ledgerReadable: true,
    originalsCopyRecords: 0,
    held: false,
    language: "en",
    timeZone: "Europe/Amsterdam",
    links: {},
    transportFaults: {},
    rooms: [room("a"), room("b")],
    unusedEntries: [],
    valves: [],
    unassigned: [],
    pending: [],
    problems: [],
    haChanges: [],
    schedules: [],
    settingNames: {},
    ...extra,
  };
}

// Parsed discovery payloads are walked by key in many places; a typed walk would only repeat them.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
type Config = any;
function parse(text: string | undefined): Config {
  return JSON.parse(text ?? "null");
}

describe("discovery", () => {
  describe("roomStateTopic / roomConfigTopic / systemConfigTopic", () => {
    describe('With room id "living_room" and prefix "homeassistant"', () => {
      it("return heatmaster/rooms/living_room/state, homeassistant/device/heatmaster/room_living_room/config and homeassistant/device/heatmaster/system/config", () => {
        expect(roomStateTopic("living_room")).toBe("heatmaster/rooms/living_room/state");
        expect(roomConfigTopic("homeassistant", "living_room")).toBe(
          "homeassistant/device/heatmaster/room_living_room/config",
        );
        expect(systemConfigTopic("homeassistant")).toBe(
          "homeassistant/device/heatmaster/system/config",
        );
      });
    });
  });

  describe("configMessages", () => {
    describe("With two rooms", () => {
      it("returns three topics: the system device first, then the rooms in order", () => {
        expect([...configMessages(view(), OPTIONS).keys()]).toEqual([
          systemConfigTopic("homeassistant"),
          roomConfigTopic("homeassistant", "a"),
          roomConfigTopic("homeassistant", "b"),
        ]);
      });
    });

    describe('With prefix "ha_test"', () => {
      it("every topic starts with ha_test/device/heatmaster/", () => {
        for (const topic of configMessages(view(), { ...OPTIONS, prefix: "ha_test" }).keys()) {
          expect(topic.startsWith("ha_test/device/heatmaster/")).toBe(true);
        }
      });
    });

    describe("For a room device", () => {
      const config = parse(
        configMessages(view(), OPTIONS).get(roomConfigTopic("homeassistant", "a")),
      );
      it('identifiers is ["heatmaster_room_<id>"], name is the room\'s name, via_device is "heatmaster"', () => {
        expect(config.device).toMatchObject({
          identifiers: ["heatmaster_room_a"],
          name: "A",
          via_device: "heatmaster",
        });
      });
      it("origin holds the name Heatmaster, the version and the support URL", () => {
        expect(config.origin).toEqual({
          name: "Heatmaster",
          sw_version: "1.2.3",
          support_url: "https://github.com/t3hk0d3/heatmaster",
        });
      });
      it("availability_topic is heatmaster/status", () => {
        expect(config.availability_topic).toBe("heatmaster/status");
      });
      it("components holds exactly the seven plain ones, the seven window ones, the two season ones, the house one and the child lock", () => {
        expect(Object.keys(config.components)).toEqual([
          "temperature",
          "target",
          "problem",
          "sync",
          "climate",
          "schedule",
          "override_end",
          "window",
          "window_enabled",
          "window_temperature",
          "window_action",
          "window_end",
          "window_limit",
          "window_manual_change",
          "season_off_action",
          "season_manual_change",
          "house_manual_change",
          "child_lock",
          "heat_request",
        ]);
      });
      it("every sensor's and select's state_topic is the room's state topic", () => {
        for (const key of [
          "temperature",
          "target",
          "problem",
          "sync",
          "schedule",
          "override_end",
        ]) {
          expect(config.components[key].state_topic).toBe("heatmaster/rooms/a/state");
        }
      });
      it("temperature has device class temperature, unit °C, state class measurement", () => {
        const temperature = config.components.temperature;
        expect(temperature).toMatchObject({
          device_class: "temperature",
          unit_of_measurement: "°C",
          state_class: "measurement",
          suggested_display_precision: 1,
        });
      });
      it("problem is a binary_sensor with device class problem", () => {
        const entity = config.components.problem;
        expect(entity).toMatchObject({
          platform: "binary_sensor",
          device_class: "problem",
          entity_category: "diagnostic",
        });
      });
      it("sync has device class enum, the six options in order, no unit and no state class", () => {
        const entity = config.components.sync;
        expect(entity.device_class).toBe("enum");
        expect(entity.options).toEqual([...SYNC_OPTIONS]);
        expect(SYNC_OPTIONS).toHaveLength(6);
        expect(Object.hasOwn(entity, "unit_of_measurement")).toBe(false);
        expect(Object.hasOwn(entity, "state_class")).toBe(false);
      });
      it("no component of the system device has the platform climate", () => {
        const system = parse(
          configMessages(view(), OPTIONS).get(systemConfigTopic("homeassistant")),
        );
        for (const component of Object.values<Config>(system.components)) {
          expect(component.platform).not.toBe("climate");
        }
      });
    });

    for (const language of ["en", "ru"] as const) {
      describe(`With language "${language}"`, () => {
        const config = parse(
          configMessages(view({ language }), OPTIONS).get(roomConfigTopic("homeassistant", "a")),
        );
        it(`target is named "${TEXTS[language].entities.target}"`, () => {
          expect(config.components.target.name).toBe(TEXTS[language].entities.target);
        });
        it(`sync is named "${TEXTS[language].entities.sync}"`, () => {
          expect(config.components.sync.name).toBe(TEXTS[language].entities.sync);
        });
        it("every room component is named from the language's texts", () => {
          const texts = TEXTS[language].entities;
          const names = Object.fromEntries(
            Object.entries<Config>(config.components).map(([key, component]) => [
              key,
              component.name,
            ]),
          );
          expect(names).toEqual({
            temperature: texts.temperature,
            target: texts.target,
            problem: texts.problem,
            sync: texts.sync,
            climate: texts.thermostat,
            schedule: texts.schedule,
            override_end: texts.overrideEnd,
            window: texts.window,
            window_enabled: texts.windowEnabled,
            window_temperature: texts.windowTemperature,
            window_action: texts.windowAction,
            window_end: texts.windowEnd,
            window_limit: texts.windowLimit,
            window_manual_change: texts.windowManualChange,
            season_off_action: texts.seasonOffAction,
            season_manual_change: texts.seasonManualChange,
            house_manual_change: texts.houseManualChange,
            child_lock: texts.childLock,
            heat_request: texts.heatRequest,
          });
        });
        it("every system component is named from the language's texts", () => {
          const texts = TEXTS[language].entities;
          const system = parse(
            configMessages(view({ language }), OPTIONS).get(systemConfigTopic("homeassistant")),
          );
          const names = Object.fromEntries(
            Object.entries<Config>(system.components).map(([key, component]) => [
              key,
              component.name,
            ]),
          );
          expect(names).toEqual({
            problem: texts.problem,
            problem_count: texts.problemCount,
            held: texts.held,
            stop_writing: texts.stopWriting,
            season: texts.season,
            active_season: texts.activeSeason,
            heating_allowed: texts.heatingAllowed,
            outdoor_temperature: texts.outdoorTemperature,
            house_mode: texts.houseMode,
            house_mode_state: texts.houseModeState,
            occupied: texts.occupied,
            vacation: texts.vacation,
            child_lock: texts.childLock,
          });
        });
        it(`the device model is "${TEXTS[language].entities.roomModel}"`, () => {
          expect(config.device.model).toBe(TEXTS[language].entities.roomModel);
        });
      });
    }

    describe('With a managed room office named "Кабинет"', () => {
      const config = parse(
        configMessages(view({ rooms: [room("office", { name: "Кабинет" })] }), OPTIONS).get(
          roomConfigTopic("homeassistant", "office"),
        ),
      );

      it("unique ids start with heatmaster_room_office", () => {
        const ids = Object.values<Config>(config.components).map((c) => c.unique_id as string);
        expect(ids.length).toBeGreaterThan(0);
        for (const id of [...ids, ...(config.device.identifiers as string[])]) {
          expect(id.startsWith("heatmaster_room_office")).toBe(true);
        }
      });

      it("default_entity_id of the temperature is sensor.heatmaster_office_temperature", () => {
        expect(config.components.temperature.default_entity_id).toBe(
          "sensor.heatmaster_office_temperature",
        );
      });

      it('the device name and suggested_area are "Кабинет"', () => {
        expect(config.device.name).toBe("Кабинет");
        expect(config.device.suggested_area).toBe("Кабинет");
      });
    });

    describe("With a listed room that is not managed", () => {
      it("it has no device", () => {
        const state = view({ rooms: [room("a"), room("b", { managed: false })] });
        expect([...configMessages(state, OPTIONS).keys()]).toEqual([
          systemConfigTopic("homeassistant"),
          roomConfigTopic("homeassistant", "a"),
        ]);
        expect(stateMessages(state).has(roomStateTopic("b"))).toBe(false);
      });
    });

    describe("When the area is renamed", () => {
      it("the device name changes and every id stays", () => {
        const before = parse(
          configMessages(view({ rooms: [room("office", { name: "Office" })] }), OPTIONS).get(
            roomConfigTopic("homeassistant", "office"),
          ),
        );
        const after = parse(
          configMessages(view({ rooms: [room("office", { name: "Study" })] }), OPTIONS).get(
            roomConfigTopic("homeassistant", "office"),
          ),
        );
        expect([before.device.name, after.device.name]).toEqual(["Office", "Study"]);
        const ids = (config: Config): unknown => ({
          identifiers: config.device.identifiers,
          components: Object.fromEntries(
            Object.entries<Config>(config.components).map(([key, c]) => [
              key,
              [c.unique_id, c.default_entity_id, c.state_topic],
            ]),
          ),
        });
        expect(ids(after)).toEqual(ids(before));
      });
    });

    describe('With a room named Bedroom "north", or Спальня', () => {
      it("the payload parses as JSON and holds the name unchanged", () => {
        for (const name of ['Bedroom "north"', "Спальня"]) {
          const text = configMessages(view({ rooms: [room("a", { name })] }), OPTIONS).get(
            roomConfigTopic("homeassistant", "a"),
          );
          expect(parse(text).device.name).toBe(name);
        }
      });
    });

    describe("For the default entity ids", () => {
      it("each room component has <platform>.heatmaster_<roomId>_<key>, the climate without the key", () => {
        const config = parse(
          configMessages(view(), OPTIONS).get(roomConfigTopic("homeassistant", "a")),
        );
        expect(
          Object.fromEntries(
            Object.entries<Config>(config.components).map(([key, c]) => [key, c.default_entity_id]),
          ),
        ).toEqual({
          temperature: "sensor.heatmaster_a_temperature",
          target: "sensor.heatmaster_a_target",
          problem: "binary_sensor.heatmaster_a_problem",
          sync: "sensor.heatmaster_a_sync",
          climate: "climate.heatmaster_a",
          schedule: "select.heatmaster_a_schedule",
          override_end: "select.heatmaster_a_override_end",
          window: "binary_sensor.heatmaster_a_window",
          window_enabled: "switch.heatmaster_a_window_enabled",
          window_temperature: "switch.heatmaster_a_window_temperature",
          window_action: "select.heatmaster_a_window_action",
          window_end: "select.heatmaster_a_window_end",
          window_limit: "select.heatmaster_a_window_limit",
          window_manual_change: "select.heatmaster_a_window_manual_change",
          season_off_action: "select.heatmaster_a_season_off_action",
          season_manual_change: "select.heatmaster_a_season_manual_change",
          house_manual_change: "select.heatmaster_a_house_manual_change",
          child_lock: "select.heatmaster_a_child_lock",
          heat_request: "binary_sensor.heatmaster_a_heat_request",
        });
      });
      it("a hyphen in the room id becomes an underscore", () => {
        const config = parse(
          configMessages(view({ rooms: [room("living-room")] }), OPTIONS).get(
            roomConfigTopic("homeassistant", "living-room"),
          ),
        );
        expect(config.components.temperature.default_entity_id).toBe(
          "sensor.heatmaster_living_room_temperature",
        );
        expect(config.components.problem.default_entity_id).toBe(
          "binary_sensor.heatmaster_living_room_problem",
        );
      });
      it("each system component has <platform>.heatmaster_<key>", () => {
        const config = parse(
          configMessages(view(), OPTIONS).get(systemConfigTopic("homeassistant")),
        );
        expect(
          Object.fromEntries(
            Object.entries<Config>(config.components).map(([key, c]) => [key, c.default_entity_id]),
          ),
        ).toEqual({
          problem: "binary_sensor.heatmaster_problem",
          problem_count: "sensor.heatmaster_problem_count",
          held: "binary_sensor.heatmaster_held",
          stop_writing: "button.heatmaster_stop_writing",
          season: "select.heatmaster_season",
          active_season: "sensor.heatmaster_active_season",
          heating_allowed: "binary_sensor.heatmaster_heating_allowed",
          outdoor_temperature: "sensor.heatmaster_outdoor_temperature",
          house_mode: "select.heatmaster_house_mode",
          house_mode_state: "sensor.heatmaster_house_mode",
          occupied: "binary_sensor.heatmaster_occupied",
          vacation: "text.heatmaster_vacation",
          child_lock: "select.heatmaster_child_lock",
        });
      });
      it("the unique ids are unchanged", () => {
        const config = parse(
          configMessages(view(), OPTIONS).get(roomConfigTopic("homeassistant", "a")),
        );
        expect(config.components.temperature.unique_id).toBe("heatmaster_room_a_temperature");
        expect(config.components.problem.unique_id).toBe("heatmaster_room_a_problem");
      });
    });

    describe("For the Heatmaster device", () => {
      const config = parse(configMessages(view(), OPTIONS).get(systemConfigTopic("homeassistant")));
      it('identifiers is ["heatmaster"]', () => {
        expect(config.device.identifiers).toEqual(["heatmaster"]);
      });
      it("components holds exactly problem, problem_count, held, stop_writing, the four season ones, the four house ones and the child lock", () => {
        expect(Object.keys(config.components)).toEqual([
          "problem",
          "problem_count",
          "held",
          "stop_writing",
          "season",
          "active_season",
          "heating_allowed",
          "outdoor_temperature",
          "house_mode",
          "house_mode_state",
          "occupied",
          "vacation",
          "child_lock",
        ]);
      });
      it("problem_count is a measurement and a diagnostic", () => {
        expect(config.components.problem_count).toMatchObject({
          state_class: "measurement",
          entity_category: "diagnostic",
        });
      });
      it("problem_count has json_attributes_topic heatmaster/system/problems", () => {
        expect(config.components.problem_count.json_attributes_topic).toBe(
          "heatmaster/system/problems",
        );
      });
      it("stop_writing is a button with command topic heatmaster/system/stop_writing/press and payload_press PRESS", () => {
        expect(config.components.stop_writing).toMatchObject({
          platform: "button",
          command_topic: "heatmaster/system/stop_writing/press",
          payload_press: "PRESS",
        });
      });
      it("stop_writing has no state_topic", () => {
        expect(Object.hasOwn(config.components.stop_writing, "state_topic")).toBe(false);
      });
    });

    describe('With configState "unreadable" or "empty"', () => {
      it("returns only the system device", () => {
        for (const configState of ["unreadable", "empty"] as const) {
          expect([...configMessages(view({ configState }), OPTIONS).keys()]).toEqual([
            systemConfigTopic("homeassistant"),
          ]);
        }
      });
    });

    describe("With the same state twice", () => {
      it("returns equal texts", () => {
        expect([...configMessages(view(), OPTIONS)]).toEqual([...configMessages(view(), OPTIONS)]);
      });
    });
  });

  describe("configMessages (thermostat)", () => {
    const limited = room("a", {
      minTemp: 5,
      maxTemp: 30,
      overrideEnd: "manual",
      scheduleName: "Weekdays",
    });
    const schedules = [schedule("weekdays", "Weekdays"), schedule("weekend", "Weekend")];
    const configOf = (state: StateView): Config =>
      parse(configMessages(state, OPTIONS).get(roomConfigTopic("homeassistant", "a")));

    describe("For a managed room limited to 5–30", () => {
      const config = configOf(view({ rooms: [limited], schedules }));
      it("its config has a climate component with modes auto/heat/off, the four presets, min_temp 5, max_temp 30, temp_step 0.5", () => {
        expect(config.components.climate).toMatchObject({
          platform: "climate",
          modes: ["auto", "heat", "off"],
          preset_modes: ["comfort", "eco", "frost", "boost"],
          min_temp: 5,
          max_temp: 30,
          temp_step: 0.5,
          temperature_unit: "C",
          default_entity_id: "climate.heatmaster_a",
          name: "Thermostat",
        });
      });
      it("its climate reads the room state topic through templates and sends commands to the set topics", () => {
        expect(config.components.climate).toMatchObject({
          mode_state_topic: "heatmaster/rooms/a/state",
          mode_state_template: "{{ value_json.mode }}",
          mode_command_topic: roomCommandTopic("a", "mode"),
          temperature_state_topic: "heatmaster/rooms/a/state",
          temperature_state_template: "{{ value_json.target }}",
          temperature_command_topic: roomCommandTopic("a", "temperature"),
          current_temperature_topic: "heatmaster/rooms/a/state",
          current_temperature_template: "{{ value_json.temperature }}",
          preset_mode_state_topic: "heatmaster/rooms/a/state",
          preset_mode_value_template: "{{ value_json.preset }}",
          preset_mode_command_topic: roomCommandTopic("a", "preset"),
          action_topic: "heatmaster/rooms/a/state",
          action_template: "{{ value_json.action }}",
          json_attributes_topic: "heatmaster/rooms/a/state",
        });
        for (const key of ["rule", "ends_at", "origin", "next_change_at", "next_target"]) {
          expect(config.components.climate.json_attributes_template).toContain(
            `"${key}": value_json.${key}`,
          );
        }
        expect(config.components.climate.json_attributes_template).toContain(
          '"window": value_json.window_attr',
        );
      });
      it("its config has the selects schedule and override_end with their options", () => {
        expect(config.components.schedule).toMatchObject({
          platform: "select",
          options: ["Weekdays", "Weekend"],
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.schedule }}",
          command_topic: roomCommandTopic("a", "schedule"),
          default_entity_id: "select.heatmaster_a_schedule",
        });
        expect(config.components.override_end).toMatchObject({
          platform: "select",
          options: ["Next schedule change", "For a set time", "Until cancelled"],
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.override_end }}",
          command_topic: roomCommandTopic("a", "override_end"),
          default_entity_id: "select.heatmaster_a_override_end",
        });
      });
      it("unique ids end with _climate, _schedule and _override_end", () => {
        expect(config.components.climate.unique_id).toBe("heatmaster_room_a_climate");
        expect(config.components.schedule.unique_id).toBe("heatmaster_room_a_schedule");
        expect(config.components.override_end.unique_id).toBe("heatmaster_room_a_override_end");
      });
    });

    describe("With language ru", () => {
      it("the override_end options are the Russian texts", () => {
        const config = configOf(view({ language: "ru", rooms: [limited], schedules }));
        expect(config.components.override_end.options).toEqual([
          "До смены по расписанию",
          "На заданное время",
          "До отмены",
        ]);
      });
    });

    describe('With a room "Кабинет" with id office-1', () => {
      it("the climate's entity id has underscores for the dash", () => {
        const state = view({ rooms: [room("office-1", { name: "Кабинет" })] });
        const config = parse(
          configMessages(state, OPTIONS).get(roomConfigTopic("homeassistant", "office-1")),
        );
        expect(config.components.climate.default_entity_id).toBe("climate.heatmaster_office_1");
      });
    });
  });

  describe("configMessages (windows)", () => {
    const configOf = (language: Language = "en"): Config =>
      parse(
        configMessages(view({ language, rooms: [room("a")] }), OPTIONS).get(
          roomConfigTopic("homeassistant", "a"),
        ),
      );
    describe("For a managed room", () => {
      const config = configOf();
      it("adds a window binary_sensor with device class window and unique id heatmaster_room_<id>_window", () => {
        expect(config.components.window).toMatchObject({
          platform: "binary_sensor",
          device_class: "window",
          unique_id: "heatmaster_room_a_window",
          default_entity_id: "binary_sensor.heatmaster_a_window",
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.window }}",
        });
      });
      it("gives the window binary_sensor the attributes trigger, open contacts, since, suspended and limit_reached", () => {
        expect(config.components.window).toMatchObject({
          json_attributes_topic: "heatmaster/rooms/a/state",
          json_attributes_template:
            '{{ {"triggers": value_json.window_triggers, ' +
            '"open_contacts": value_json.window_open_contacts, ' +
            '"since": value_json.window_since, ' +
            '"suspended": value_json.window_state == "suspended", ' +
            '"limit_reached": value_json.window_state == "limit_reached"} | tojson }}',
        });
      });
      it("adds the two switches with their command topics", () => {
        expect(config.components.window_enabled).toMatchObject({
          platform: "switch",
          unique_id: "heatmaster_room_a_window_enabled",
          default_entity_id: "switch.heatmaster_a_window_enabled",
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.window_enabled }}",
          command_topic: "heatmaster/rooms/a/set/window_enabled",
          payload_on: "ON",
          payload_off: "OFF",
        });
        expect(config.components.window_temperature).toMatchObject({
          platform: "switch",
          unique_id: "heatmaster_room_a_window_temperature",
          value_template: "{{ value_json.window_temperature }}",
          command_topic: "heatmaster/rooms/a/set/window_temperature",
          payload_on: "ON",
          payload_off: "OFF",
        });
      });
      it("adds the four selects with their options in the entity language", () => {
        for (const language of ["en", "ru"] as const) {
          const texts = TEXTS[language].entities;
          const components = configOf(language).components;
          expect(components.window_action.options).toEqual([
            texts.windowActionOptions.frost_heat,
            texts.windowActionOptions.off,
          ]);
          expect(components.window_end.options).toEqual([
            texts.windowEndOptions.fixed,
            texts.windowEndOptions.stopped_falling,
          ]);
          expect(components.window_limit.options).toEqual(texts.windowLimitOptions);
          expect(components.window_manual_change.options).toEqual([
            texts.windowManualChangeOptions.resume_heating,
            texts.windowManualChangeOptions.ignore,
          ]);
        }
        expect(TEXTS.en.entities.windowLimitOptions).toEqual([
          "30 min",
          "1 h",
          "2 h",
          "4 h",
          "8 h",
          "none",
        ]);
        for (const key of ["action", "end", "limit", "manual_change"]) {
          expect(config.components[`window_${key}`]).toMatchObject({
            platform: "select",
            unique_id: `heatmaster_room_a_window_${key}`,
            value_template: `{{ value_json.window_${key} }}`,
            command_topic: `heatmaster/rooms/a/set/window_${key}`,
          });
        }
      });
    });
  });

  describe("stateMessages (windows)", () => {
    const payload = (extra: Partial<RoomView>): Config =>
      parse(stateMessages(view({ rooms: [room("a", extra)] })).get(roomStateTopic("a")));
    const settings = {
      ...DEFAULT_WINDOW_SETTINGS,
      limitMs: 2 * 60 * 60 * 1000,
    };
    const holding: WindowView = {
      state: "open",
      triggers: ["contact", "temperature"],
      openContacts: ["ha:binary_sensor.w"],
      since: Date.UTC(2026, 10, 27, 10, 0, 0),
      holdsValves: true,
      notes: [],
    };
    describe("With an opening holding the valves", () => {
      const state = payload({
        window: holding,
        thermostat: { kind: "schedule" },
        heating: true,
        windowSettings: settings,
      });
      it("sets window ON and window_state open", () => {
        expect(state).toMatchObject({ window: "ON", window_state: "open" });
      });
      it("sets the climate action off", () => {
        expect(state.action).toBe("off");
      });
      it("sets window_triggers and window_since", () => {
        expect(state.window_triggers).toEqual(["contact", "temperature"]);
        expect(state.window_since).toBe("2026-11-27T10:00:00.000Z");
      });
      it("sets window_open_contacts to the open contacts' entity ids", () => {
        expect(state.window_open_contacts).toEqual(["binary_sensor.w"]);
      });
    });
    describe("With the room's limit 90 min", () => {
      it("sets window_limit null", () => {
        expect(
          payload({ windowSettings: { ...settings, limitMs: 90 * 60 * 1000 } }).window_limit,
        ).toBeNull();
      });
    });
    describe("With the room's limit 4 h", () => {
      it("sets window_limit 4 h", () => {
        expect(
          payload({ windowSettings: { ...settings, limitMs: 4 * 60 * 60 * 1000 } }).window_limit,
        ).toBe("4 h");
      });
    });
    describe("With no limit", () => {
      it("sets window_limit none", () => {
        expect(payload({ windowSettings: { ...settings, limitMs: null } }).window_limit).toBe(
          "none",
        );
      });
    });
    describe("With no opening", () => {
      const state = payload({ windowSettings: settings });
      it("sets window OFF and window_state null", () => {
        expect(state).toMatchObject({ window: "OFF", window_state: null });
      });
      it("sets window_triggers empty and window_since null", () => {
        expect(state.window_triggers).toEqual([]);
        expect(state.window_since).toBeNull();
      });
      it("sets window_open_contacts empty", () => {
        expect(state.window_open_contacts).toEqual([]);
      });
    });
    describe("With an opening in each state", () => {
      it("sets window_attr open, open (dropped), suspended, limit_reached, and null with none", () => {
        const attr = (state?: WindowView["state"]): unknown =>
          payload(state === undefined ? {} : { window: { ...holding, state } }).window_attr;
        expect(attr("open")).toBe("open");
        expect(attr("dropped")).toBe("open");
        expect(attr("suspended")).toBe("suspended");
        expect(attr("limit_reached")).toBe("limit_reached");
        expect(attr()).toBeNull();
      });
    });
    describe("With a suspended opening", () => {
      it("sets window OFF and window_state suspended", () => {
        expect(
          payload({ window: { ...holding, state: "suspended", holdsValves: false } }),
        ).toMatchObject({ window: "OFF", window_state: "suspended" });
      });
    });
    describe("With the room's settings", () => {
      it("sets the switches and the selects from them", () => {
        const state = payload({
          windowSettings: {
            ...settings,
            enabled: false,
            action: "off",
            temperature: { ...settings.temperature, enabled: true, end: "stopped_falling" },
            manualChange: "ignore",
          },
        });
        expect(state).toMatchObject({
          window_enabled: "OFF",
          window_temperature: "ON",
          window_action: "Valves off",
          window_end: "Stopped falling",
          window_manual_change: "Ignore",
        });
      });
    });
    describe("With no window settings known", () => {
      it("sets the switches and selects null", () => {
        expect(payload({})).toMatchObject({
          window_enabled: null,
          window_temperature: null,
          window_action: null,
          window_end: null,
          window_limit: null,
          window_manual_change: null,
        });
      });
    });
  });

  describe("configMessages (seasons)", () => {
    describe("For the system device", () => {
      const components = (language: Language = "en"): Config =>
        parse(configMessages(view({ language }), OPTIONS).get(systemConfigTopic("homeassistant")))
          .components;
      it("adds the Season select with the four options and its command topic", () => {
        expect(components().season).toEqual({
          platform: "select",
          unique_id: "heatmaster_season",
          name: "Season",
          default_entity_id: "select.heatmaster_season",
          options: ["Auto", "Winter", "Autumn/Spring", "Summer"],
          state_topic: "heatmaster/system/season",
          value_template: "{{ value_json.select }}",
          command_topic: "heatmaster/system/set/season",
        });
        expect(components("ru").season.options).toEqual(["Авто", "Зима", "Осень/весна", "Лето"]);
        expect(SEASON_TOPIC).toBe("heatmaster/system/season");
        expect(SEASON_COMMAND_TOPIC).toBe("heatmaster/system/set/season");
      });
      it("adds Active season as an enum sensor", () => {
        expect(components().active_season).toEqual({
          platform: "sensor",
          unique_id: "heatmaster_active_season",
          name: "Active season",
          default_entity_id: "sensor.heatmaster_active_season",
          device_class: "enum",
          options: ["winter", "autumn_spring", "summer"],
          state_topic: "heatmaster/system/season",
          value_template: "{{ value_json.season }}",
          json_attributes_topic: "heatmaster/system/season",
          json_attributes_template:
            '{{ {"forced": value_json.forced, ' +
            '"forced_until": value_json.forced_until, ' +
            '"next_change": value_json.next_change, ' +
            '"next_season": value_json.next_season} | tojson }}',
        });
      });
      it("adds Heating allowed with device class heat", () => {
        expect(components().heating_allowed).toEqual({
          platform: "binary_sensor",
          unique_id: "heatmaster_heating_allowed",
          name: "Heating allowed",
          default_entity_id: "binary_sensor.heatmaster_heating_allowed",
          device_class: "heat",
          state_topic: "heatmaster/system/season",
          value_template: "{{ value_json.heating_allowed }}",
          json_attributes_topic: "heatmaster/system/season",
          json_attributes_template:
            '{{ {"since": value_json.since, ' +
            '"reason": value_json.reason, ' +
            '"gate": value_json.gate} | tojson }}',
        });
      });
      it("adds Outdoor temperature in °C with state class measurement", () => {
        expect(components().outdoor_temperature).toEqual({
          platform: "sensor",
          unique_id: "heatmaster_outdoor_temperature",
          name: "Outdoor temperature",
          default_entity_id: "sensor.heatmaster_outdoor_temperature",
          device_class: "temperature",
          state_class: "measurement",
          unit_of_measurement: "°C",
          suggested_display_precision: 1,
          state_topic: "heatmaster/system/season",
          value_template: "{{ value_json.outdoor }}",
          json_attributes_topic: "heatmaster/system/season",
          json_attributes_template:
            '{{ {"method": value_json.method, ' +
            '"window": value_json.window_h, ' +
            '"samples": value_json.samples, ' +
            '"source": value_json.source} | tojson }}',
        });
      });
    });
    describe("For a managed room", () => {
      const components = (language: Language = "en"): Config =>
        parse(
          configMessages(view({ language, rooms: [room("a")] }), OPTIONS).get(
            roomConfigTopic("homeassistant", "a"),
          ),
        ).components;
      it("adds the two season selects with their options in the entity language", () => {
        expect(components().season_off_action).toEqual({
          platform: "select",
          unique_id: "heatmaster_room_a_season_off_action",
          name: "Season off action",
          default_entity_id: "select.heatmaster_a_season_off_action",
          options: ["Frost heat", "Valves off"],
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.season_off_action }}",
          command_topic: "heatmaster/rooms/a/set/season_off_action",
        });
        expect(components().season_manual_change).toEqual({
          platform: "select",
          unique_id: "heatmaster_room_a_season_manual_change",
          name: "Change while season off",
          default_entity_id: "select.heatmaster_a_season_manual_change",
          options: ["Resume heating", "Ignore"],
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.season_manual_change }}",
          command_topic: "heatmaster/rooms/a/set/season_manual_change",
        });
        const ru = components("ru");
        expect(ru.season_off_action).toMatchObject({
          name: "Действие вне сезона",
          options: ["Защита от мороза", "Клапаны выключены"],
        });
        expect(ru.season_manual_change).toMatchObject({
          name: "Ручное изменение вне сезона",
          options: ["Вернуть отопление", "Игнорировать"],
        });
      });
      it("gives the climate the attribute season_hold", () => {
        expect(components().climate.json_attributes_template).toContain(
          '"season_hold": value_json.season_hold',
        );
      });
    });
  });

  describe("stateMessages (seasons)", () => {
    const FORCED_SUMMER: SeasonView = {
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
    };
    const seasonPayload = (season: SeasonView): Config =>
      parse(stateMessages(view({ season })).get(SEASON_TOPIC));
    const roomPayload = (extra: Partial<RoomView>): Config =>
      parse(stateMessages(view({ rooms: [room("a", extra)] })).get(roomStateTopic("a")));
    const hold: SeasonHoldView = {
      state: "held",
      reason: "warm",
      season: "autumn_spring",
      since: Date.UTC(2026, 10, 29, 9, 0, 0),
      holdsValves: true,
    };
    describe("With forced summer and the gate closed", () => {
      it("publishes select Summer, season summer, forced true, heating_allowed OFF, reason summer, gate closed", () => {
        expect(seasonPayload(FORCED_SUMMER)).toEqual({
          select: "Summer",
          season: "summer",
          forced: true,
          forced_until: "2026-11-30T23:00:00.000Z",
          next_change: "2026-11-30T23:00:00.000Z",
          next_season: "winter",
          heating_allowed: "OFF",
          since: "2026-11-30T11:00:00.000Z",
          reason: "summer",
          gate: "closed",
          outdoor: 13.1,
          method: "average",
          window_h: 6,
          samples: 12,
          source: "weather.home",
        });
      });
      it("publishes the season state after the system state and before the problems", () => {
        const topics = [...stateMessages(view({ season: FORCED_SUMMER })).keys()];
        expect(topics.slice(-4)).toEqual([
          SYSTEM_STATE_TOPIC,
          SEASON_TOPIC,
          PROBLEMS_TOPIC,
          PROBLEM_FEED_TOPIC,
        ]);
      });
    });
    describe("Not forced, with no next change and no gate tracked", () => {
      it("publishes select Auto, forced false and forced_until, next_change, next_season and gate null", () => {
        expect(
          seasonPayload({
            season: "autumn_spring",
            forced: false,
            heatingAllowed: true,
            reason: "cold",
            since: FORCED_SUMMER.since,
            outdoor: FORCED_SUMMER.outdoor,
          }),
        ).toMatchObject({
          select: "Auto",
          season: "autumn_spring",
          forced: false,
          forced_until: null,
          next_change: null,
          next_season: null,
          heating_allowed: "ON",
          reason: "cold",
          gate: null,
        });
      });
    });
    describe("With no outdoor aggregate", () => {
      it("publishes outdoor null", () => {
        const outdoor = { samples: 0, method: "average", windowMs: 6 * 60 * 60 * 1000 } as const;
        expect(seasonPayload({ ...FORCED_SUMMER, outdoor })).toMatchObject({
          outdoor: null,
          samples: 0,
          source: null,
        });
      });
    });
    describe("With no season status (config unreadable)", () => {
      it("publishes no season state", () => {
        expect(stateMessages(view({ configState: "unreadable" })).has(SEASON_TOPIC)).toBe(false);
      });
    });
    describe("With a room held, reason warm", () => {
      const state = roomPayload({ season: hold, thermostat: { kind: "schedule" }, heating: true });
      it("sets season_hold warm", () => {
        expect(state.season_hold).toBe("warm");
      });
      it("sets the climate action off", () => {
        expect(state.action).toBe("off");
      });
    });
    describe("With an exempt override heating through a hold", () => {
      it("sets season_hold resumed", () => {
        expect(
          roomPayload({
            season: { ...hold, state: "resumed", holdsValves: false },
            thermostat: { kind: "override", target: 21, rule: "manual" },
            heating: true,
          }),
        ).toMatchObject({ season_hold: "resumed", action: "heating" });
      });
    });
    describe("With the room's season-off settings", () => {
      it("sets the two selects from them", () => {
        expect(
          roomPayload({
            seasonOffSettings: { ...DEFAULT_SEASON_OFF, action: "off", manualChange: "ignore" },
          }),
        ).toMatchObject({ season_off_action: "Valves off", season_manual_change: "Ignore" });
      });
    });
  });

  describe("configMessages (house modes)", () => {
    describe("For the system device", () => {
      const components = (language: Language = "en"): Config =>
        parse(configMessages(view({ language }), OPTIONS).get(systemConfigTopic("homeassistant")))
          .components;
      it("adds the House mode select with the four options and its command topic", () => {
        expect(components().house_mode).toEqual({
          platform: "select",
          unique_id: "heatmaster_house_mode",
          name: "House mode",
          default_entity_id: "select.heatmaster_house_mode",
          options: ["Auto", "Home", "Away", "Vacation"],
          state_topic: "heatmaster/system/house",
          value_template: "{{ value_json.select }}",
          command_topic: "heatmaster/system/set/house_mode",
        });
        expect(components("ru").house_mode.options).toEqual(["Авто", "Дома", "Нет дома", "Отпуск"]);
        expect(HOUSE_TOPIC).toBe("heatmaster/system/house");
        expect(HOUSE_MODE_COMMAND_TOPIC).toBe("heatmaster/system/set/house_mode");
      });
      it("adds the House mode sensor as an enum of the three modes", () => {
        expect(components().house_mode_state).toEqual({
          platform: "sensor",
          unique_id: "heatmaster_house_mode_state",
          name: "House mode",
          default_entity_id: "sensor.heatmaster_house_mode",
          device_class: "enum",
          options: ["home", "away", "vacation"],
          state_topic: "heatmaster/system/house",
          value_template: "{{ value_json.mode }}",
          json_attributes_topic: "heatmaster/system/house",
          json_attributes_template:
            '{{ {"since": value_json.since, ' +
            '"reason": value_json.reason, ' +
            '"forced": value_json.forced, ' +
            '"forced_until": value_json.forced_until, ' +
            '"vacation_from": value_json.vacation_from, ' +
            '"vacation_until": value_json.vacation_until} | tojson }}',
        });
      });
      it("adds Occupied with device class occupancy", () => {
        expect(components().occupied).toEqual({
          platform: "binary_sensor",
          unique_id: "heatmaster_occupied",
          name: "Occupied",
          default_entity_id: "binary_sensor.heatmaster_occupied",
          device_class: "occupancy",
          state_topic: "heatmaster/system/house",
          value_template: "{{ value_json.occupied }}",
          json_attributes_topic: "heatmaster/system/house",
          json_attributes_template:
            '{{ {"home": value_json.home, ' +
            '"empty_since": value_json.empty_since, ' +
            '"tracked": value_json.tracked} | tojson }}',
        });
      });
      it("adds the Vacation text with its command topic and pattern", () => {
        const text = components().vacation;
        expect(text).toEqual({
          platform: "text",
          unique_id: "heatmaster_vacation",
          name: "Vacation",
          default_entity_id: "text.heatmaster_vacation",
          mode: "text",
          min: 0,
          max: 64,
          pattern: expect.any(String),
          state_topic: "heatmaster/system/house",
          value_template: "{{ value_json.vacation_text }}",
          command_topic: "heatmaster/system/set/vacation",
        });
        expect(VACATION_COMMAND_TOPIC).toBe("heatmaster/system/set/vacation");
        const pattern = new RegExp(text.pattern as string, "u");
        for (const good of [
          "",
          "2026-12-18 14:00 – 2026-12-27 18:00",
          "2026-12-18 14:00 - 2026-12-27 18:00",
          "2026-12-18 14:00 — 2026-12-27 18:00",
        ]) {
          expect(pattern.test(good)).toBe(true);
        }
        for (const bad of [
          "next week",
          "2026-12-18 14:00",
          "x2026-12-18 14:00 - 2026-12-27 18:00",
        ]) {
          expect(pattern.test(bad)).toBe(false);
        }
      });
    });
    describe("For a managed room", () => {
      const components = (language: Language = "en"): Config =>
        parse(
          configMessages(view({ language, rooms: [room("a")] }), OPTIONS).get(
            roomConfigTopic("homeassistant", "a"),
          ),
        ).components;
      it("adds Change while away with its options in the entity language", () => {
        expect(components().house_manual_change).toEqual({
          platform: "select",
          unique_id: "heatmaster_room_a_house_manual_change",
          name: "Change while away",
          default_entity_id: "select.heatmaster_a_house_manual_change",
          options: ["Resume heating", "Ignore"],
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.house_manual_change }}",
          command_topic: "heatmaster/rooms/a/set/house_manual_change",
        });
        expect(components("ru").house_manual_change).toMatchObject({
          name: "Ручное изменение в отсутствие",
          options: ["Вернуть отопление", "Игнорировать"],
        });
      });
      it("gives the climate the attribute house_mode", () => {
        expect(components().climate.json_attributes_template).toContain(
          '"house_mode": value_json.house_mode',
        );
      });
    });
  });

  describe("stateMessages (house modes)", () => {
    const AWAY: HouseView = {
      mode: "away",
      since: Date.UTC(2026, 11, 2, 8, 40, 0),
      reason: "presence",
      forced: false,
      occupied: false,
      tracked: true,
      home: [],
      emptySince: Date.UTC(2026, 11, 2, 8, 0, 0),
      trackers: [],
      keepHome: [],
      vacationEnd: "date",
    };
    const housePayload = (houseMode: HouseView): Config =>
      parse(stateMessages(view({ houseMode })).get(HOUSE_TOPIC));
    const roomPayload = (extra: Partial<RoomView>): Config =>
      parse(stateMessages(view({ rooms: [room("a", extra)] })).get(roomStateTopic("a")));
    describe("With the house away by presence", () => {
      it("publishes select Auto, mode away, reason presence, occupied OFF", () => {
        expect(housePayload(AWAY)).toEqual({
          select: "Auto",
          mode: "away",
          since: "2026-12-02T09:40:00+01:00",
          reason: "presence",
          forced: false,
          forced_until: null,
          vacation_from: null,
          vacation_until: null,
          vacation_text: "",
          occupied: "OFF",
          home: [],
          empty_since: "2026-12-02T09:00:00+01:00",
          tracked: true,
        });
      });
    });
    describe("With vacation forced", () => {
      it("publishes select Vacation and forced true", () => {
        expect(
          housePayload({
            ...AWAY,
            mode: "vacation",
            reason: "forced",
            forced: true,
            forcedRule: "cleared",
          }),
        ).toMatchObject({ select: "Vacation", forced: true, forced_until: "cleared" });
      });
    });
    describe("With a planned range", () => {
      it('publishes vacation_text "2026-12-18 14:00 – 2026-12-27 18:00" in the house zone', () => {
        expect(
          housePayload({
            mode: "home",
            since: AWAY.since,
            reason: "presence",
            forced: false,
            occupied: true,
            tracked: true,
            home: ["ha:person.igor"],
            trackers: [],
            keepHome: [],
            vacationEnd: "date",
            planned: {
              from: Date.UTC(2026, 11, 18, 13, 0, 0),
              until: Date.UTC(2026, 11, 27, 17, 0, 0),
            },
          }),
        ).toMatchObject({
          vacation_from: "2026-12-18T14:00:00+01:00",
          vacation_until: "2026-12-27T18:00:00+01:00",
          vacation_text: "2026-12-18 14:00 – 2026-12-27 18:00",
          occupied: "ON",
          home: ["person.igor"],
          empty_since: null,
        });
      });
    });
    describe("With an event taken", () => {
      const calendar = {
        title: "Rome with Yulia",
        from: Date.UTC(2026, 11, 28, 23, 0, 0),
        until: Date.UTC(2027, 0, 3, 23, 0, 0),
        startedAt: Date.UTC(2026, 11, 29, 9, 17, 0),
      };
      const planned = {
        from: Date.UTC(2026, 11, 18, 13, 0, 0),
        until: Date.UTC(2026, 11, 27, 17, 0, 0),
      };
      const houseMode: HouseView = { ...AWAY, planned, calendar };
      it("the Vacation text stays the range by hand, and the title is in no payload", () => {
        expect(housePayload(houseMode)).toEqual(housePayload({ ...AWAY, planned }));
        expect(housePayload(houseMode).vacation_text).toBe("2026-12-18 14:00 – 2026-12-27 18:00");
        expect(housePayload({ ...AWAY, calendar })).toMatchObject({
          vacation_from: null,
          vacation_until: null,
          vacation_text: "",
        });
        const state = view({ houseMode, rooms: [room("a")] });
        const without = view({ houseMode: { ...AWAY, planned }, rooms: [room("a")] });
        // The house payload has nothing of the event, and no message has its title. A room's
        // `next_change_at` may be the end of its Vacation, as of one by hand.
        expect([...stateMessages(state)]).toEqual([...stateMessages(without)]);
        expect([...configMessages(state, OPTIONS)]).toEqual([...configMessages(without, OPTIONS)]);
        const all = JSON.stringify([...stateMessages(state), ...configMessages(state, OPTIONS)]);
        expect(all).not.toMatch(/Rome|Yulia/);
      });
      it("whether the calendar was read is in no message", () => {
        const messagesOf = (over: Partial<HouseView>) => {
          const state = view({ houseMode: { ...AWAY, ...over }, rooms: [room("a")] });
          return [...stateMessages(state), ...configMessages(state, OPTIONS)];
        };
        for (const calendarRead of ["read", "unread", "unavailable"] as const) {
          expect(messagesOf({ calendarRead })).toEqual(messagesOf({}));
        }
      });
    });
    describe("With the initial house (home since 0, untracked)", () => {
      it("publishes since null, not 1970", () => {
        const initial = { ...AWAY, mode: "home", since: 0, reason: "untracked" } as const;
        expect(housePayload(initial).since).toBeNull();
      });
    });
    describe("With no house status", () => {
      it("publishes no house state", () => {
        expect(stateMessages(view()).has(HOUSE_TOPIC)).toBe(false);
      });
    });
    describe("With a room in away", () => {
      it("sets house_mode away", () => {
        expect(
          roomPayload({
            house: { state: "held", mode: "away", since: 1000, holdsValves: true, celsius: 16 },
          }).house_mode,
        ).toBe("away");
      });
    });
    describe("With an exempt override in away", () => {
      it("sets house_mode resumed", () => {
        expect(
          roomPayload({
            house: { state: "resumed", mode: "away", since: 1000, holdsValves: false, celsius: 16 },
            thermostat: { kind: "override", target: 21, rule: "manual" },
          }).house_mode,
        ).toBe("resumed");
      });
    });
    describe("With no house mode and the room's change-while-away setting ignore", () => {
      it("sets house_mode null and house_manual_change Ignore", () => {
        expect(roomPayload({ houseModeChange: "ignore" })).toMatchObject({
          house_mode: null,
          house_manual_change: "Ignore",
        });
      });
    });
  });

  describe("config payloads", () => {
    const roomSelect = (language: Language = "en"): Config =>
      parse(
        configMessages(view({ language, rooms: [room("a")] }), OPTIONS).get(
          roomConfigTopic("homeassistant", "a"),
        ),
      ).components.child_lock;
    const houseSelect = (language: Language = "en"): Config =>
      parse(configMessages(view({ language }), OPTIONS).get(systemConfigTopic("homeassistant")))
        .components.child_lock;
    describe("With a room", () => {
      it("publishes select.heatmaster_<room>_child_lock with options Default, Off, Always, When away", () => {
        expect(roomSelect()).toEqual({
          platform: "select",
          unique_id: "heatmaster_room_a_child_lock",
          name: "Child lock",
          default_entity_id: "select.heatmaster_a_child_lock",
          options: ["Default", "Off", "Always", "When away"],
          state_topic: "heatmaster/rooms/a/state",
          value_template: "{{ value_json.child_lock }}",
          command_topic: "heatmaster/rooms/a/set/child_lock",
        });
      });
    });
    describe("For the house", () => {
      it("publishes select.heatmaster_child_lock with options Off, Always, When away", () => {
        expect(houseSelect()).toMatchObject({
          platform: "select",
          unique_id: "heatmaster_child_lock",
          name: "Child lock",
          default_entity_id: "select.heatmaster_child_lock",
          options: ["Off", "Always", "When away"],
        });
      });
      it("gives it the state topic heatmaster/system/child_lock", () => {
        expect(CHILD_LOCK_TOPIC).toBe("heatmaster/system/child_lock");
        expect(houseSelect()).toMatchObject({
          state_topic: "heatmaster/system/child_lock",
          value_template: "{{ value_json.select }}",
        });
      });
      it("gives it the command topic heatmaster/system/set/child_lock", () => {
        expect(CHILD_LOCK_COMMAND_TOPIC).toBe("heatmaster/system/set/child_lock");
        expect(houseSelect()).toMatchObject({
          command_topic: "heatmaster/system/set/child_lock",
        });
      });
    });
    describe("With language ru", () => {
      it("uses the options По умолчанию, Выкл., Всегда, Когда никого нет", () => {
        const policies = ["Выкл.", "Всегда", "Когда никого нет"];
        expect(roomSelect("ru")).toMatchObject({ options: ["По умолчанию", ...policies] });
        expect(houseSelect("ru")).toMatchObject({ options: policies });
      });
      it("uses the name Защита от детей", () => {
        expect(roomSelect("ru")).toMatchObject({ name: "Защита от детей" });
        expect(houseSelect("ru")).toMatchObject({ name: "Защита от детей" });
      });
    });
  });

  describe("room state", () => {
    const payload = (extra: Partial<RoomView>): Config =>
      parse(stateMessages(view({ rooms: [room("a", extra)] })).get(roomStateTopic("a")));
    describe("With a room whose childLockSetting is always", () => {
      it("child_lock is Always", () => {
        expect(payload({ childLockSetting: "always" }).child_lock).toBe("Always");
      });
    });
    describe("With no childLockSetting", () => {
      it("child_lock is Default", () => {
        const inherited = { childLock: "when_away", childLockSource: "house" } as const;
        expect(payload(inherited).child_lock).toBe("Default");
      });
    });
  });

  describe("house child lock state", () => {
    const published = (state: StateView): string | undefined =>
      stateMessages(state).get("heatmaster/system/child_lock");
    describe("With settings.childLock when_away", () => {
      it("publishes select When away on heatmaster/system/child_lock", () => {
        expect(parse(published(view({ childLock: "when_away" })))).toEqual({
          select: "When away",
        });
      });
    });
    describe("With a readable config and no house state", () => {
      it("still publishes the child lock state", () => {
        const state = view({ childLock: "off" });
        expect(stateMessages(state).has(HOUSE_TOPIC)).toBe(false);
        expect(parse(published(state))).toEqual({ select: "Off" });
      });
    });
    describe("With an unreadable config", () => {
      it("publishes no child lock state", () => {
        expect(published(view({ configState: "unreadable", rooms: [] }))).toBeUndefined();
      });
    });
  });

  describe("parseVacationText", () => {
    describe("With a date that does not exist", () => {
      it('returns "invalid"', () => {
        expect(parseVacationText("2026-02-30 14:00 – 2026-03-02 18:00", "Europe/Amsterdam")).toBe(
          "invalid",
        );
      });
    });
    describe("With an em dash and spaces around the text", () => {
      it("returns the range in the house zone", () => {
        expect(
          parseVacationText(" 2026-07-01 08:00 — 2026-07-02 09:30 ", "Europe/Amsterdam"),
        ).toEqual({ from: Date.UTC(2026, 6, 1, 6, 0, 0), until: Date.UTC(2026, 6, 2, 7, 30, 0) });
      });
    });
  });

  describe("stateMessages", () => {
    const one = (state: StateView, topic: string): string | undefined =>
      stateMessages(state).get(topic);
    describe("With a room at 19.6 with target 20, in sync, not degraded, no problem", () => {
      it("its message holds the temperature, the target, the problem and the sync, and no thermostat state", () => {
        expect(parse(one(view(), roomStateTopic("a")))).toEqual({
          temperature: 19.6,
          target: 20,
          problem: "OFF",
          sync: "in_sync",
          heat_request: "OFF",
          heat_request_reason: null,
          heat_request_counted: false,
          heat_request_networks: [],
          mode: null,
          preset: "none",
          action: "idle",
          rule: null,
          ends_at: null,
          origin: null,
          next_change_at: null,
          next_target: null,
          schedule: null,
          override_end: null,
          window: "OFF",
          window_state: null,
          window_attr: null,
          window_triggers: [],
          window_open_contacts: [],
          window_since: null,
          window_enabled: null,
          window_temperature: null,
          window_action: null,
          window_end: null,
          window_limit: null,
          window_manual_change: null,
          season_hold: null,
          season_off_action: null,
          season_manual_change: null,
          house_mode: null,
          house_manual_change: null,
          child_lock: "Default",
        });
      });
    });
    describe("With a room overridden manual at 22 with preset comfort, heating", () => {
      const state = view({
        rooms: [
          room("a", {
            target: 22,
            heating: true,
            thermostat: {
              kind: "override",
              target: 22,
              preset: "comfort",
              rule: "manual",
              origin: { source: "api" },
            },
            overrideEnd: "manual",
          }),
        ],
      });
      it("mode heat, target 22, preset comfort, action heating, rule manual, ends_at null", () => {
        expect(parse(one(state, roomStateTopic("a")))).toMatchObject({
          mode: "heat",
          target: 22,
          preset: "comfort",
          action: "heating",
          rule: "manual",
          ends_at: null,
          origin: "api",
          override_end: "Until cancelled",
        });
      });
    });
    describe("With a room overridden until an instant", () => {
      it("ends_at is its ISO 8601 text", () => {
        const state = view({
          rooms: [
            room("a", {
              thermostat: {
                kind: "override",
                target: 21,
                rule: "timer",
                endsAt: Date.UTC(2026, 10, 20, 18, 30),
                origin: { source: "climate" },
              },
              nextChangeAt: Date.UTC(2026, 10, 20, 22, 0),
              nextTarget: 17,
            }),
          ],
        });
        expect(parse(one(state, roomStateTopic("a")))).toMatchObject({
          ends_at: "2026-11-20T18:30:00.000Z",
          next_change_at: "2026-11-20T22:00:00.000Z",
          next_target: 17,
          origin: "climate",
        });
      });
    });
    describe("With a room off", () => {
      it("mode off, target null, action off", () => {
        const state = view({
          rooms: [
            room("a", { target: 5, heating: true, thermostat: { kind: "off", rule: "manual" } }),
          ],
        });
        expect(parse(one(state, roomStateTopic("a")))).toMatchObject({
          mode: "off",
          target: null,
          action: "off",
        });
      });
    });
    describe("With a room on its schedule, idle", () => {
      it("mode auto, preset none, action idle", () => {
        const state = view({
          rooms: [
            room("a", {
              heating: false,
              thermostat: { kind: "schedule" },
              scheduleName: "Weekdays",
            }),
          ],
        });
        expect(parse(one(state, roomStateTopic("a")))).toMatchObject({
          mode: "auto",
          preset: "none",
          action: "idle",
          schedule: "Weekdays",
        });
      });
    });
    describe('With an override from valve "Кабинет TRV"', () => {
      it('origin "valve Кабинет TRV"', () => {
        const state = view({
          rooms: [
            room("a", {
              thermostat: {
                kind: "override",
                target: 21,
                rule: "manual",
                origin: { source: "valve", valveId: "z2m:1" },
              },
            }),
          ],
          valves: [{ valveId: "z2m:1", name: "Кабинет TRV", supported: true }],
        });
        expect(parse(one(state, roomStateTopic("a"))).origin).toBe("valve Кабинет TRV");
      });
    });
    describe("With a room whose temperature is unknown", () => {
      it("temperature is null", () => {
        const state = view({
          rooms: [{ ...room("a"), currentTemperature: undefined } as unknown as RoomView],
        });
        expect(parse(one(state, roomStateTopic("a"))).temperature).toBeNull();
      });
    });
    describe("With a degraded room", () => {
      it('problem is "ON"', () => {
        const state = view({ rooms: [room("a", { degraded: true })] });
        expect(parse(one(state, roomStateTopic("a"))).problem).toBe("ON");
      });
    });
    describe("With a room that is not degraded but has a problem", () => {
      it('problem is "ON"', () => {
        const state = view({ rooms: [room("a", { hasProblem: true })] });
        expect(parse(one(state, roomStateTopic("a"))).problem).toBe("ON");
      });
    });
    describe("With no problems and writes held", () => {
      it('the system message is {"problem":"OFF","problem_count":0,"held":"ON"}', () => {
        expect(one(view({ held: true }), SYSTEM_STATE_TOPIC)).toBe(
          '{"problem":"OFF","problem_count":0,"held":"ON"}',
        );
      });
    });
    describe("With no problems", () => {
      it('the feed is {"problems":[]}', () => {
        expect(one(view(), PROBLEM_FEED_TOPIC)).toBe('{"problems":[]}');
      });
    });
    describe("With three problems and writes not held", () => {
      const state = view({ problems: [problem(1), problem(2), problem(3)] });
      it('the system message has problem "ON", problem_count 3 and held "OFF"', () => {
        expect(parse(one(state, SYSTEM_STATE_TOPIC))).toEqual({
          problem: "ON",
          problem_count: 3,
          held: "OFF",
        });
      });
      it("the problems message lists the three with kind, subject, name, severity and data, and more is 0", () => {
        const message = parse(one(state, PROBLEMS_TOPIC));
        expect(message.more).toBe(0);
        expect(message.problems).toHaveLength(3);
        expect(Object.keys(message.problems[0])).toEqual([
          "kind",
          "subject",
          "name",
          "severity",
          "data",
        ]);
      });
    });
    describe("With 60 problems", () => {
      const state = view({ problems: Array.from({ length: 60 }, (_, n) => problem(n)) });
      it("the problems message lists 50 and more is 10", () => {
        const message = parse(one(state, PROBLEMS_TOPIC));
        expect(message.problems).toHaveLength(50);
        expect(message.more).toBe(10);
      });
      it("the feed lists all 60 in order, each with id, kind, severity, subject, name, data and fix", () => {
        const message = parse(one(state, PROBLEM_FEED_TOPIC));
        expect(message.problems).toHaveLength(60);
        const ids: string[] = [];
        for (const entry of message.problems) ids.push(String(entry.id));
        expect(ids).toEqual(state.problems.map((p) => p.id));
        expect(Object.keys(message.problems[59]).sort()).toEqual([
          "data",
          "fix",
          "id",
          "kind",
          "name",
          "severity",
          "subject",
        ]);
        expect(message.problems[59].fix).toBe("refresh_valve");
      });
      it("the problems message has no id or fix in its entries", () => {
        const message = parse(one(state, PROBLEMS_TOPIC));
        for (const entry of message.problems) {
          expect(Object.keys(entry)).toEqual(["kind", "subject", "name", "severity", "data"]);
        }
      });
      it("problem_count is 60", () => {
        expect(parse(one(state, SYSTEM_STATE_TOPIC)).problem_count).toBe(60);
      });
    });
  });
});

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */

// ---- the publisher against a recording stub -----------------------------------------------------

type Published = Readonly<{ topic: string; payload: string; qos: number; retain: boolean }>;
type Handler = (topic: string, payload: Buffer, retained: boolean) => void;

function stub(initial: MqttState = "connected") {
  let state: MqttState = initial;
  const published: Published[] = [];
  const filters = new Map<string, Set<Handler>>();
  const listeners = new Set<(event: MqttEvent) => void>();
  let failNext = 0;
  let gate: Promise<void> | undefined;
  const mqtt: DiscoveryMqtt = {
    state: () => state,
    async publish(topic, payload, options) {
      if (gate !== undefined) await gate;
      if (failNext > 0) {
        failNext -= 1;
        throw new Error("refused");
      }
      published.push({ topic, payload, ...options });
    },
    subscribe(filter, handler) {
      const set = filters.get(filter) ?? new Set();
      set.add(handler);
      filters.set(filter, set);
      return () => {
        set.delete(handler);
      };
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    mqtt,
    published,
    filters,
    setState(next: MqttState) {
      state = next;
    },
    connect() {
      state = "connected";
      for (const listener of [...listeners]) listener({ kind: "connected", first: false });
    },
    failNext(n: number) {
      failNext = n;
    },
    hold(): () => void {
      let open: () => void = () => undefined;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
    deliver(topic: string, payload: string, retained: boolean) {
      for (const [filter, handlers] of filters) {
        const f = filter.split("/");
        const t = topic.split("/");
        if (f.length !== t.length || !f.every((l, i) => l === "+" || l === t[i])) continue;
        for (const handler of [...handlers]) handler(topic, Buffer.from(payload), retained);
      }
    },
    topics: () => published.map((m) => m.topic),
    clear() {
      published.length = 0;
    },
    subscribed: () => [...filters.entries()].filter(([, s]) => s.size > 0).map(([f]) => f),
  };
}

function make(
  mqttStub = stub(),
  stopWriting: () => Promise<unknown> = () => Promise.resolve(),
  extra: Partial<
    Pick<
      DiscoveryDeps,
      | "roomCommand"
      | "roomChoice"
      | "seasonChoice"
      | "houseChoice"
      | "houseChildLock"
      | "vacation"
      | "log"
    >
  > = {},
) {
  const discovery = createDiscovery({
    mqtt: mqttStub.mqtt,
    stopWriting,
    roomCommand: () => Promise.resolve(),
    roomChoice: () => Promise.resolve(),
    seasonChoice: () => Promise.resolve(),
    houseChoice: () => Promise.resolve(),
    houseChildLock: () => Promise.resolve(),
    vacation: () => Promise.resolve(),
    options: OPTIONS,
    log: undefined,
    ...extra,
  });
  return { discovery, stub: mqttStub };
}

const SYSTEM_CONFIG = systemConfigTopic("homeassistant");
const ROOM_A = roomConfigTopic("homeassistant", "a");
const ROOM_B = roomConfigTopic("homeassistant", "b");

describe("discovery (createDiscovery)", () => {
  describe("start", () => {
    describe("Always", () => {
      it("subscribes to homeassistant/status, to the press topic, to the room commands, to the season, house mode, vacation and child lock commands and to <prefix>/device/heatmaster/+/config", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        expect(s.subscribed()).toEqual([
          "homeassistant/status",
          PRESS_TOPIC,
          "heatmaster/rooms/+/set/+",
          SEASON_COMMAND_TOPIC,
          HOUSE_MODE_COMMAND_TOPIC,
          VACATION_COMMAND_TOPIC,
          CHILD_LOCK_COMMAND_TOPIC,
          "homeassistant/device/heatmaster/+/config",
        ]);
      });
    });
  });

  describe("sync", () => {
    describe("With a first state of two rooms, connected", () => {
      it("publishes the system config, the two room configs, then three state messages and the problems message, in that order", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        expect(s.topics()).toEqual([
          SYSTEM_CONFIG,
          ROOM_A,
          ROOM_B,
          roomStateTopic("a"),
          roomStateTopic("b"),
          SYSTEM_STATE_TOPIC,
          PROBLEMS_TOPIC,
          PROBLEM_FEED_TOPIC,
        ]);
      });
      it("every message is retained with QoS 1", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        expect(s.published.every((m) => m.retain && m.qos === 1)).toBe(true);
      });
    });

    describe("With the same state again", () => {
      it("publishes nothing", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view());
        expect(s.published).toEqual([]);
      });
    });

    describe("With the feed text unchanged between two snapshots", () => {
      it("publishes it once, retained", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        const withProblems = (): StateView => view({ problems: [problem(1)] });
        await discovery.sync(withProblems());
        await discovery.sync(withProblems());
        const feed = s.published.filter((m) => m.topic === PROBLEM_FEED_TOPIC);
        expect(feed).toHaveLength(1);
        expect(feed[0]?.retain).toBe(true);
      });
    });

    describe("With one room's temperature changed", () => {
      it("publishes that room's state topic only", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view({ rooms: [room("a", { currentTemperature: 21 }), room("b")] }));
        expect(s.topics()).toEqual([roomStateTopic("a")]);
      });
    });

    describe("With one room renamed", () => {
      it("publishes that room's config topic only", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view({ rooms: [room("a", { name: "Renamed" }), room("b")] }));
        expect(s.topics()).toEqual([ROOM_A]);
      });
    });

    describe("With the language changed from en to ru", () => {
      it("publishes the system config, every room config and every room state, which holds option texts", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view({ language: "ru" }));
        expect(s.topics()).toEqual([
          SYSTEM_CONFIG,
          ROOM_A,
          ROOM_B,
          roomStateTopic("a"),
          roomStateTopic("b"),
        ]);
      });
    });

    describe('With a room gone and configState "ok"', () => {
      it("publishes an empty retained payload to its config topic and to its state topic", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view({ rooms: [room("a")] }));
        expect(s.published).toEqual([
          { topic: ROOM_B, payload: "", qos: 1, retain: true },
          { topic: roomStateTopic("b"), payload: "", qos: 1, retain: true },
        ]);
      });
      describe("With that state again", () => {
        it("publishes nothing more", async () => {
          const { discovery, stub: s } = make();
          await discovery.start();
          await discovery.sync(view());
          await discovery.sync(view({ rooms: [room("a")] }));
          s.clear();
          await discovery.sync(view({ rooms: [room("a")] }));
          expect(s.published).toEqual([]);
        });
      });
    });

    describe('With a retained config for room_old received at start and a state with configState "ok" that has no such room', () => {
      it("publishes an empty retained payload to room_old's config topic", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        const old = roomConfigTopic("homeassistant", "old");
        s.deliver(old, "{}", true);
        await discovery.sync(view());
        expect(s.published).toContainEqual({ topic: old, payload: "", qos: 1, retain: true });
      });
    });

    describe("With an empty message received on a room's config topic", () => {
      it("that topic is no longer known", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        const old = roomConfigTopic("homeassistant", "old");
        s.deliver(old, "{}", true);
        s.deliver(old, "", true);
        await discovery.sync(view());
        expect(s.topics()).not.toContain(old);
      });
    });

    describe('With configState "unreadable" after two rooms were published', () => {
      it("publishes nothing to any room topic", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view({ configState: "unreadable", rooms: [], held: true }));
        expect(s.topics().filter((t) => t.includes("room"))).toEqual([]);
      });
      it("still publishes the system state", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        await discovery.sync(view({ configState: "unreadable", rooms: [], held: true }));
        expect(s.topics()).toEqual([SYSTEM_STATE_TOPIC]);
      });
    });

    describe('With configState "empty" and a retained config for room_old received at start', () => {
      it("removes nothing", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        s.deliver(roomConfigTopic("homeassistant", "old"), "{}", true);
        await discovery.sync(view({ configState: "empty", rooms: [] }));
        expect(s.published.filter((m) => m.payload === "")).toEqual([]);
      });
    });

    describe("While the client is not connected", () => {
      it("publishes nothing", async () => {
        const { discovery, stub: s } = make(stub("disconnected"));
        await discovery.start();
        await discovery.sync(view());
        expect(s.published).toEqual([]);
      });
      describe("When the client connects after that", () => {
        it("publishes everything once, configs before states", async () => {
          const { discovery, stub: s } = make(stub("disconnected"));
          await discovery.start();
          await discovery.sync(view());
          s.connect();
          await vi.waitFor(() => {
            expect(s.published).toHaveLength(8);
          }, WAIT);
          expect(s.topics().slice(0, 3)).toEqual([SYSTEM_CONFIG, ROOM_A, ROOM_B]);
        });
      });
    });

    describe("With a publish that rejects", () => {
      it("the same message is published at the next sync", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        s.failNext(1);
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await discovery.sync(view());
        quiet.mockRestore();
        expect(s.topics()).not.toContain(SYSTEM_CONFIG);
        await discovery.sync(view());
        expect(s.topics()).toContain(SYSTEM_CONFIG);
      });
    });

    describe("With a state whose messages cannot be built", () => {
      /** A language with no entity texts makes building the config messages throw. */
      const broken = (): StateView => view({ language: "xx" as StateView["language"] });
      function logged() {
        const s = stub();
        const errors: string[] = [];
        const discovery = createDiscovery({
          mqtt: s.mqtt,
          stopWriting: () => Promise.resolve(),
          roomCommand: () => Promise.resolve(),
          roomChoice: () => Promise.resolve(),
          houseChoice: () => Promise.resolve(),
          houseChildLock: () => Promise.resolve(),
          vacation: () => Promise.resolve(),
          seasonChoice: () => Promise.resolve(),
          options: OPTIONS,
          log: { error: (message) => errors.push(message), warn: () => undefined },
        });
        return { discovery, s, errors };
      }
      it("sync resolves and the error is logged", async () => {
        const { discovery, errors } = logged();
        await discovery.start();
        await expect(discovery.sync(broken())).resolves.toBeUndefined();
        expect(errors).toEqual(["discovery messages could not be built"]);
      });
      it("a resend after Home Assistant comes online does not reject either", async () => {
        const { discovery, s, errors } = logged();
        await discovery.start();
        await discovery.sync(broken());
        s.deliver("homeassistant/status", "online", false);
        await vi.waitFor(() => {
          expect(errors).toHaveLength(2);
        }, WAIT);
      });
      it("the next sync with a good state publishes", async () => {
        const { discovery, s } = logged();
        await discovery.start();
        await discovery.sync(broken());
        await discovery.sync(view());
        expect(s.topics()).toContain(SYSTEM_CONFIG);
      });
    });

    describe("With two syncs asked for while one is running", () => {
      it("one more sync runs, with the newest state", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        const open = s.hold();
        const first = discovery.sync(view());
        const second = discovery.sync(view({ rooms: [room("a", { currentTemperature: 18 })] }));
        const third = discovery.sync(view({ rooms: [room("a", { currentTemperature: 17 })] }));
        open();
        await Promise.all([first, second, third]);
        const texts = s.published.filter((m) => m.topic === roomStateTopic("a"));
        expect(
          texts.map((m) => (JSON.parse(m.payload) as { temperature: number }).temperature),
        ).toEqual([19.6, 17]);
      });
    });
  });

  describe("Home Assistant status", () => {
    describe('With "online" on homeassistant/status', () => {
      it("every config and state message is published again, configs first", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        s.deliver("homeassistant/status", "online", false);
        await vi.waitFor(() => {
          expect(s.published).toHaveLength(8);
        }, WAIT);
        expect(s.topics().slice(0, 3)).toEqual([SYSTEM_CONFIG, ROOM_A, ROOM_B]);
      });
    });
    describe('With "offline"', () => {
      it("publishes nothing", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view());
        s.clear();
        s.deliver("homeassistant/status", "offline", false);
        await discovery.sync(view());
        expect(s.published).toEqual([]);
      });
    });
    describe("Before the first sync", () => {
      it("publishes nothing", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        s.deliver("homeassistant/status", "online", false);
        await Promise.resolve();
        expect(s.published).toEqual([]);
      });
    });
  });

  describe("button", () => {
    describe("With PRESS on the press topic", () => {
      it("stopWriting is called once", async () => {
        const stopWriting = vi.fn(() => Promise.resolve());
        const { discovery, stub: s } = make(stub(), stopWriting);
        await discovery.start();
        s.deliver(PRESS_TOPIC, "PRESS", false);
        expect(stopWriting).toHaveBeenCalledTimes(1);
      });
    });
    describe("With PRESS carrying the retain flag", () => {
      it("stopWriting is not called", async () => {
        const stopWriting = vi.fn(() => Promise.resolve());
        const { discovery, stub: s } = make(stub(), stopWriting);
        await discovery.start();
        s.deliver(PRESS_TOPIC, "PRESS", true);
        expect(stopWriting).not.toHaveBeenCalled();
      });
    });
    describe("With another payload", () => {
      it("stopWriting is not called", async () => {
        const stopWriting = vi.fn(() => Promise.resolve());
        const { discovery, stub: s } = make(stub(), stopWriting);
        await discovery.start();
        s.deliver(PRESS_TOPIC, "press", false);
        s.deliver(PRESS_TOPIC, "", false);
        expect(stopWriting).not.toHaveBeenCalled();
      });
    });
    describe("With stopWriting rejecting", () => {
      it("the error is logged and the next press calls it again", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const stopWriting = vi.fn(() => Promise.reject(new Error("no")));
        const { discovery, stub: s } = make(stub(), stopWriting);
        await discovery.start();
        s.deliver(PRESS_TOPIC, "PRESS", false);
        await vi.waitFor(() => {
          expect(quiet).toHaveBeenCalledTimes(1);
        }, WAIT);
        s.deliver(PRESS_TOPIC, "PRESS", false);
        expect(stopWriting).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => {
          expect(quiet).toHaveBeenCalledTimes(2);
        }, WAIT);
        quiet.mockRestore();
      });
    });
  });

  describe("commands", () => {
    const SCHEDULES = [schedule("wd", "Weekdays"), schedule("we", "Weekend")];
    async function ready() {
      const roomCommand = vi.fn<(roomId: string, command: ThermostatCommand) => Promise<unknown>>(
        () => Promise.resolve(),
      );
      const roomChoice = vi.fn<(roomId: string, choice: RoomChoice) => Promise<unknown>>(() =>
        Promise.resolve(),
      );
      const warn = vi.fn();
      const log = { error: vi.fn(), warn };
      const { discovery, stub: s } = make(stub(), undefined, { roomCommand, roomChoice, log });
      await discovery.start();
      await discovery.sync(view({ rooms: [room("mancave")], schedules: SCHEDULES }));
      const send = (what: string, text: string, retained = false): void => {
        s.deliver(roomCommandTopic("mancave", what), text, retained);
      };
      const deliver = (topic: string, text: string): void => {
        s.deliver(topic, text, false);
      };
      return { discovery, roomCommand, roomChoice, warn, send, deliver };
    }

    describe('With heatmaster/rooms/mancave/set/temperature "21.5"', () => {
      it("roomCommand got mancave set_target 21.5", async () => {
        const { roomCommand, send } = await ready();
        send("temperature", "21.5");
        expect(roomCommand).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "set_target",
          celsius: 21.5,
          end: undefined,
        });
      });
    });
    describe('With set/mode "auto"', () => {
      it("roomCommand got resume", async () => {
        const { roomCommand, send } = await ready();
        send("mode", "auto");
        expect(roomCommand).toHaveBeenCalledExactlyOnceWith("mancave", { kind: "resume" });
      });
    });
    describe('With set/mode "heat"', () => {
      it("roomCommand got heat", async () => {
        const { roomCommand, send } = await ready();
        send("mode", "heat");
        expect(roomCommand).toHaveBeenCalledExactlyOnceWith("mancave", { kind: "heat" });
      });
    });
    describe('With set/mode "off"', () => {
      it("roomCommand got off with the room's default end", async () => {
        const { roomCommand, send } = await ready();
        send("mode", "off");
        expect(roomCommand).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "off",
          end: undefined,
        });
      });
    });
    describe('With set/preset "eco"', () => {
      it("roomCommand got set_preset eco", async () => {
        const { roomCommand, send } = await ready();
        send("preset", "eco");
        expect(roomCommand).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "set_preset",
          preset: "eco",
          end: undefined,
        });
      });
    });
    describe('With set/preset "none"', () => {
      it("nothing is called", async () => {
        const { roomCommand, roomChoice, warn, send } = await ready();
        send("preset", "none");
        expect(roomCommand).not.toHaveBeenCalled();
        expect(roomChoice).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      });
    });
    describe('With set/schedule "Weekdays" for an existing schedule named Weekdays', () => {
      it("roomChoice got schedule with its id", async () => {
        const { roomChoice, send } = await ready();
        send("schedule", "Weekdays");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "schedule",
          scheduleId: "wd",
        });
      });
    });
    describe('With set/override_end "Until cancelled"', () => {
      it("roomChoice got override_end manual", async () => {
        const { roomChoice, send } = await ready();
        send("override_end", "Until cancelled");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "override_end",
          rule: "manual",
        });
      });
    });
    describe("With window_enabled OFF", () => {
      it("calls roomChoice with window_enabled false", async () => {
        const { roomChoice, send } = await ready();
        send("window_enabled", "OFF");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_enabled",
          on: false,
        });
      });
    });
    describe("With window_temperature ON", () => {
      it("calls roomChoice with window_temperature true", async () => {
        const { roomChoice, send } = await ready();
        send("window_temperature", "ON");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_temperature",
          on: true,
        });
      });
    });
    describe('With window_action "Valves off"', () => {
      it("calls roomChoice with window_action off", async () => {
        const { roomChoice, send } = await ready();
        send("window_action", "Valves off");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_action",
          action: "off",
        });
      });
    });
    describe('With window_limit "4 h"', () => {
      it("calls roomChoice with window_limit 4 h", async () => {
        const { roomChoice, send } = await ready();
        send("window_limit", "4 h");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_limit",
          limitMs: 4 * 60 * 60 * 1000,
        });
      });
    });
    describe('With window_limit "none"', () => {
      it("calls roomChoice with window_limit undefined", async () => {
        const { roomChoice, send } = await ready();
        send("window_limit", "none");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_limit",
          limitMs: undefined,
        });
      });
    });
    describe('With window_end "Stopped falling"', () => {
      it("calls roomChoice with window_end stopped_falling", async () => {
        const { roomChoice, send } = await ready();
        send("window_end", "Stopped falling");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_end",
          end: "stopped_falling",
        });
      });
    });
    describe('With window_manual_change "Ignore"', () => {
      it("calls roomChoice with window_manual_change ignore", async () => {
        const { roomChoice, send } = await ready();
        send("window_manual_change", "Ignore");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "window_manual_change",
          manualChange: "ignore",
        });
      });
    });
    describe('With season_off_action "Valves off"', () => {
      it("calls roomChoice with season_off_action off", async () => {
        const { roomChoice, send } = await ready();
        send("season_off_action", "Valves off");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "season_off_action",
          action: "off",
        });
      });
    });
    describe('With season_manual_change "Ignore"', () => {
      it("calls roomChoice with season_manual_change ignore", async () => {
        const { roomChoice, send } = await ready();
        send("season_manual_change", "Ignore");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "season_manual_change",
          manualChange: "ignore",
        });
      });
    });
    describe('With house_manual_change "Ignore"', () => {
      it("calls roomChoice with house_manual_change ignore", async () => {
        const { roomChoice, send } = await ready();
        send("house_manual_change", "Ignore");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "house_manual_change",
          manualChange: "ignore",
        });
      });
    });
    describe('With child_lock "Default"', () => {
      it("calls roomChoice with policy undefined", async () => {
        const { roomChoice, send } = await ready();
        send("child_lock", "Default");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "child_lock",
          policy: undefined,
        });
      });
    });
    describe('With child_lock "Always"', () => {
      it("calls roomChoice with policy always", async () => {
        const { roomChoice, send } = await ready();
        send("child_lock", "Always");
        expect(roomChoice).toHaveBeenCalledExactlyOnceWith("mancave", {
          kind: "child_lock",
          policy: "always",
        });
      });
    });
    describe("With child_lock and an unknown option", () => {
      it("calls nothing", async () => {
        const { roomChoice, roomCommand, send } = await ready();
        send("child_lock", "Sometimes");
        expect(roomChoice).not.toHaveBeenCalled();
        expect(roomCommand).not.toHaveBeenCalled();
      });
      it('warns "a room command was not understood"', async () => {
        const { warn, send } = await ready();
        send("child_lock", "Sometimes");
        expect(warn).toHaveBeenCalledExactlyOnceWith("a room command was not understood", {
          topic: "heatmaster/rooms/mancave/set/child_lock",
          payload: "Sometimes",
        });
      });
    });
    describe("With a retained child_lock command", () => {
      it("calls nothing", async () => {
        const { roomChoice, roomCommand, send } = await ready();
        send("child_lock", "Always", true);
        expect(roomChoice).not.toHaveBeenCalled();
        expect(roomCommand).not.toHaveBeenCalled();
      });
      it("logs no warning", async () => {
        const { warn, send } = await ready();
        send("child_lock", "Always", true);
        expect(warn).not.toHaveBeenCalled();
      });
    });
    describe("With an unknown window option", () => {
      it("calls nothing and logs a warning", async () => {
        const { roomChoice, roomCommand, warn, send } = await ready();
        send("window_limit", "3 days");
        send("window_end", "never");
        send("window_enabled", "maybe");
        expect(roomChoice).not.toHaveBeenCalled();
        expect(roomCommand).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(3);
      });
    });
    describe("With a retained window command", () => {
      it("calls nothing", async () => {
        const { roomChoice, warn, send } = await ready();
        send("window_enabled", "OFF", true);
        expect(roomChoice).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      });
    });
    describe('With set/temperature "warm"', () => {
      it("nothing is called and one warning is logged", async () => {
        const { roomCommand, roomChoice, warn, send } = await ready();
        send("temperature", "warm");
        expect(roomCommand).not.toHaveBeenCalled();
        expect(roomChoice).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe("With set/temperature empty", () => {
      it("nothing is called and one warning is logged", async () => {
        const { roomCommand, warn, send } = await ready();
        send("temperature", "");
        expect(roomCommand).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe('With set/schedule "Nights", which no schedule is named', () => {
      it("nothing is called and one warning is logged", async () => {
        const { roomChoice, warn, send } = await ready();
        send("schedule", "Nights");
        expect(roomChoice).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe("With a command for a room that does not exist", () => {
      it("nothing is called and one warning is logged", async () => {
        const { roomCommand, warn, deliver } = await ready();
        deliver(roomCommandTopic("ghost", "mode"), "auto");
        expect(roomCommand).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe("With set/fan", () => {
      it("nothing is called and one warning is logged", async () => {
        const { roomCommand, warn, send } = await ready();
        send("fan", "high");
        expect(roomCommand).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe("With a retained command", () => {
      it("nothing is called", async () => {
        const { roomCommand, roomChoice, warn, send } = await ready();
        send("mode", "auto", true);
        send("schedule", "Weekdays", true);
        expect(roomCommand).not.toHaveBeenCalled();
        expect(roomChoice).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      });
    });
    describe("With roomCommand rejecting", () => {
      it("one warning is logged and discovery keeps running", async () => {
        const { roomCommand, warn, send, discovery } = await ready();
        roomCommand.mockRejectedValueOnce(new Error("no"));
        send("mode", "auto");
        await vi.waitFor(() => {
          expect(warn).toHaveBeenCalledTimes(1);
        }, WAIT);
        send("mode", "heat");
        expect(roomCommand).toHaveBeenCalledTimes(2);
        await expect(discovery.sync(view({ rooms: [room("mancave")] }))).resolves.toBeUndefined();
      });
    });
  });

  describe("season command", () => {
    async function ready(language: Language = "en") {
      const seasonChoice = vi.fn<(choice: SeasonChoice) => Promise<unknown>>(() =>
        Promise.resolve(),
      );
      const warn = vi.fn();
      const log = { error: vi.fn(), warn };
      const { discovery, stub: s } = make(stub(), undefined, { seasonChoice, log });
      await discovery.start();
      await discovery.sync(view({ language }));
      const send = (text: string, retained = false): void => {
        s.deliver(SEASON_COMMAND_TOPIC, text, retained);
      };
      return { seasonChoice, warn, send };
    }

    describe('With "Autumn/Spring"', () => {
      it("calls seasonChoice with autumn_spring", async () => {
        const { seasonChoice, send } = await ready();
        send("Autumn/Spring");
        expect(seasonChoice).toHaveBeenCalledExactlyOnceWith("autumn_spring");
      });
    });
    describe('With "Auto"', () => {
      it("calls seasonChoice with auto", async () => {
        const { seasonChoice, send } = await ready();
        send("Auto");
        expect(seasonChoice).toHaveBeenCalledExactlyOnceWith("auto");
      });
    });
    describe('With "Лето" in Russian', () => {
      it("calls seasonChoice with summer", async () => {
        const { seasonChoice, send } = await ready("ru");
        send("Лето");
        expect(seasonChoice).toHaveBeenCalledExactlyOnceWith("summer");
      });
    });
    describe("With an unknown option", () => {
      it("calls nothing", async () => {
        const { seasonChoice, send } = await ready();
        send("Spring");
        expect(seasonChoice).not.toHaveBeenCalled();
      });
      it("logs a warning", async () => {
        const { warn, send } = await ready();
        send("Spring");
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe("With a retained message", () => {
      it("calls nothing", async () => {
        const { seasonChoice, send } = await ready();
        send("Summer", true);
        expect(seasonChoice).not.toHaveBeenCalled();
      });
    });
    describe("With seasonChoice rejecting", () => {
      it("logs a warning", async () => {
        const { seasonChoice, warn, send } = await ready();
        seasonChoice.mockRejectedValueOnce(new Error("no"));
        send("Winter");
        await vi.waitFor(() => {
          expect(warn).toHaveBeenCalledTimes(1);
        }, WAIT);
      });
    });
  });

  describe("house mode command", () => {
    async function ready() {
      const houseChoice = vi.fn<(choice: HouseChoice) => Promise<unknown>>(() => Promise.resolve());
      const warn = vi.fn();
      const log = { error: vi.fn(), warn };
      const { discovery, stub: s } = make(stub(), undefined, { houseChoice, log });
      await discovery.start();
      await discovery.sync(view());
      const send = (text: string, retained = false): void => {
        s.deliver(HOUSE_MODE_COMMAND_TOPIC, text, retained);
      };
      return { houseChoice, warn, send };
    }

    describe('With "Away"', () => {
      it("calls houseChoice with away", async () => {
        const { houseChoice, send } = await ready();
        send("Away");
        expect(houseChoice).toHaveBeenCalledExactlyOnceWith("away");
      });
    });
    describe("With an unknown option", () => {
      it("calls nothing", async () => {
        const { houseChoice, send } = await ready();
        send("Party");
        expect(houseChoice).not.toHaveBeenCalled();
      });
      it("logs a warning", async () => {
        const { warn, send } = await ready();
        send("Party");
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
    describe("With a retained message", () => {
      it("calls nothing", async () => {
        const { houseChoice, send } = await ready();
        send("Away", true);
        expect(houseChoice).not.toHaveBeenCalled();
      });
    });
  });

  describe("house child lock command", () => {
    async function ready() {
      const houseChildLock = vi.fn<(policy: ChildLockPolicy) => Promise<unknown>>(() =>
        Promise.resolve(),
      );
      const warn = vi.fn();
      const log = { error: vi.fn(), warn };
      const { discovery, stub: s } = make(stub(), undefined, { houseChildLock, log });
      await discovery.start();
      await discovery.sync(view());
      const send = (text: string, retained = false): void => {
        s.deliver(CHILD_LOCK_COMMAND_TOPIC, text, retained);
      };
      return { houseChildLock, warn, send };
    }

    describe('With "When away"', () => {
      it("calls houseChildLock with when_away", async () => {
        const { houseChildLock, send } = await ready();
        send("When away");
        expect(houseChildLock).toHaveBeenCalledExactlyOnceWith("when_away");
      });
    });
    describe("With an unknown option", () => {
      // "Default" is an option of the room select only.
      it("calls nothing", async () => {
        const { houseChildLock, send } = await ready();
        send("Default");
        expect(houseChildLock).not.toHaveBeenCalled();
      });
      it('warns "a child lock command was ignored"', async () => {
        const { warn, send } = await ready();
        send("Default");
        expect(warn).toHaveBeenCalledExactlyOnceWith("a child lock command was ignored", {
          topic: CHILD_LOCK_COMMAND_TOPIC,
          payload: "Default",
          retained: false,
        });
      });
    });
    describe("With a retained command", () => {
      it("calls nothing", async () => {
        const { houseChildLock, send } = await ready();
        send("Always", true);
        expect(houseChildLock).not.toHaveBeenCalled();
      });
      it('warns "a child lock command was ignored" with retained true', async () => {
        const { warn, send } = await ready();
        send("Always", true);
        expect(warn).toHaveBeenCalledExactlyOnceWith("a child lock command was ignored", {
          topic: CHILD_LOCK_COMMAND_TOPIC,
          payload: "Always",
          retained: true,
        });
      });
    });
    describe("With houseChildLock refusing", () => {
      it('warns "a child lock command was refused"', async () => {
        const { houseChildLock, warn, send } = await ready();
        houseChildLock.mockRejectedValueOnce(new Error("no"));
        send("Always");
        await vi.waitFor(() => {
          expect(warn).toHaveBeenCalledExactlyOnceWith("a child lock command was refused", {
            topic: CHILD_LOCK_COMMAND_TOPIC,
            payload: "Always",
            err: "Error: no",
          });
        }, WAIT);
      });
    });
  });

  describe("vacation command", () => {
    const HOUSE: HouseView = {
      mode: "home",
      since: 0,
      reason: "presence",
      forced: false,
      occupied: true,
      tracked: true,
      home: ["ha:person.igor"],
      trackers: [],
      keepHome: [],
      vacationEnd: "date",
    };
    const RANGE: PlannedVacation = {
      from: Date.UTC(2026, 11, 18, 13, 0, 0),
      until: Date.UTC(2026, 11, 27, 17, 0, 0),
    };
    async function ready() {
      const vacation = vi.fn<(range: PlannedVacation | undefined) => Promise<unknown>>(() =>
        Promise.resolve(),
      );
      const warn = vi.fn();
      const log = { error: vi.fn(), warn };
      const { discovery, stub: s } = make(stub(), undefined, { vacation, log });
      await discovery.start();
      await discovery.sync(view({ houseMode: HOUSE }));
      const send = (text: string, retained = false): void => {
        s.deliver(VACATION_COMMAND_TOPIC, text, retained);
      };
      return { vacation, warn, send, stub: s };
    }

    describe('With "2026-12-18 14:00 – 2026-12-27 18:00"', () => {
      it("calls vacation with those instants in the house zone", async () => {
        const { vacation, send } = await ready();
        send("2026-12-18 14:00 – 2026-12-27 18:00");
        expect(vacation).toHaveBeenCalledExactlyOnceWith(RANGE);
      });
    });
    describe('With "2026-12-18 14:00 - 2026-12-27 18:00"', () => {
      it("accepts the plain hyphen", async () => {
        const { vacation, send } = await ready();
        send("2026-12-18 14:00 - 2026-12-27 18:00");
        expect(vacation).toHaveBeenCalledExactlyOnceWith(RANGE);
      });
    });
    describe('With ""', () => {
      it("calls vacation with undefined", async () => {
        const { vacation, send } = await ready();
        send("");
        expect(vacation).toHaveBeenCalledExactlyOnceWith(undefined);
      });
    });
    describe('With "next week"', () => {
      it("calls nothing", async () => {
        const { vacation, send } = await ready();
        send("next week");
        expect(vacation).not.toHaveBeenCalled();
      });
      it("logs a warning", async () => {
        const { warn, send } = await ready();
        send("next week");
        expect(warn).toHaveBeenCalledTimes(1);
      });
      it("republishes the house state", async () => {
        const { send, stub: s } = await ready();
        s.clear();
        send("next week");
        await vi.waitFor(() => {
          expect(s.topics()).toEqual([HOUSE_TOPIC]);
        }, WAIT);
      });
    });
    describe("With vacation refusing the range", () => {
      it("logs a warning and republishes the house state", async () => {
        const { vacation, warn, send, stub: s } = await ready();
        vacation.mockRejectedValueOnce(new Error("vacation_range_invalid"));
        s.clear();
        send("2026-12-27 18:00 – 2026-12-18 14:00");
        await vi.waitFor(() => {
          expect(s.topics()).toEqual([HOUSE_TOPIC]);
        }, WAIT);
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("stop", () => {
    describe("Always", () => {
      it("the subscriptions are removed", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.stop();
        expect(s.subscribed()).toEqual([]);
      });
      it("nothing is published", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.stop();
        await discovery.sync(view());
        s.connect();
        expect(s.published).toEqual([]);
      });
    });
  });
});

// ---- the real client on the test broker --------------------------------------------------------

describe("discovery on the test broker (the real MQTT client)", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  async function setup(stopWriting: () => Promise<unknown>) {
    const fake: FakeZ2m = await startFakeZ2m();
    closers.push(() => fake.stop());
    const options = { url: fake.url, username: undefined, password: undefined };
    const first = createMqttClient({ ...options, clientId: undefined }, systemClock);
    await first.connect();
    closers.push(() => first.end());
    const discovery = createDiscovery({
      mqtt: first,
      stopWriting,
      roomCommand: () => Promise.resolve(),
      roomChoice: () => Promise.resolve(),
      seasonChoice: () => Promise.resolve(),
      houseChoice: () => Promise.resolve(),
      houseChildLock: () => Promise.resolve(),
      vacation: () => Promise.resolve(),
      options: OPTIONS,
      log: undefined,
    });
    await discovery.start();
    closers.push(() => discovery.stop());
    const second = createMqttClient({ ...options, clientId: "second" }, systemClock);
    return { fake, discovery, second };
  }

  describe("With a sync of one room", () => {
    it("a second client that subscribes afterwards receives the room's config and state as retained messages", async () => {
      const { discovery, second } = await setup(() => Promise.resolve());
      await discovery.sync(view({ rooms: [room("a")] }));
      await second.connect();
      closers.push(() => second.end());
      const got = new Map<string, boolean>();
      second.subscribe("homeassistant/device/heatmaster/+/config", (t, _p, retained) => {
        got.set(t, retained);
      });
      second.subscribe("heatmaster/rooms/+/state", (t, _p, retained) => {
        got.set(t, retained);
      });
      await vi.waitFor(() => {
        expect(got.get(ROOM_A)).toBe(true);
        expect(got.get(roomStateTopic("a"))).toBe(true);
      }, WAIT);
    });
  });

  describe("With a PRESS published by a second client", () => {
    it("stopWriting is called", async () => {
      const stopWriting = vi.fn(() => Promise.resolve());
      const { second } = await setup(stopWriting);
      await second.connect();
      closers.push(() => second.end());
      await second.publish(PRESS_TOPIC, "PRESS", { qos: 1, retain: false });
      await vi.waitFor(() => {
        expect(stopWriting).toHaveBeenCalledTimes(1);
      }, WAIT);
    });
  });
});

// ---- heat networks ------------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
function network(id: string, extra: Partial<HeatNetworkView> = {}): HeatNetworkView {
  return {
    id,
    name: `Wing ${id.toUpperCase()}`,
    implicit: false,
    armed: false,
    on: false,
    reason: "idle",
    since: 0,
    stale: false,
    rooms: [],
    outputs: [],
    ...extra,
  };
}

const HOUSE: HeatNetworkView = network("house", { name: "House", implicit: true });

function networkConfig(state: StateView, id: string): Config {
  return parse(configMessages(state, OPTIONS).get(networkConfigTopic("homeassistant", id)));
}

describe("discovery (heat networks)", () => {
  describe("config payloads", () => {
    describe("With no network configured", () => {
      const state = view({ heatNetworks: [HOUSE] });
      it("publishes binary_sensor.heatmaster_heat_demand, unique id heatmaster_heat_demand, device_class heat, on heatmaster/networks/house/state", () => {
        expect(networkStateTopic("house")).toBe("heatmaster/networks/house/state");
        expect(networkConfig(state, "house").components.heat_demand).toMatchObject({
          platform: "binary_sensor",
          unique_id: "heatmaster_heat_demand",
          default_entity_id: "binary_sensor.heatmaster_heat_demand",
          name: "Heat demand",
          device_class: "heat",
          state_topic: "heatmaster/networks/house/state",
          value_template: "{{ value_json.state }}",
          payload_on: "ON",
          payload_off: "OFF",
        });
      });
      it("reads reason, since, armed and rooms as attributes", () => {
        const sensor = networkConfig(state, "house").components.heat_demand;
        expect(sensor.json_attributes_topic).toBe("heatmaster/networks/house/state");
        for (const key of ["reason", "since", "armed", "rooms"]) {
          expect(sensor.json_attributes_template).toContain(`"${key}": value_json.${key}`);
        }
      });
    });
    describe("With networks a and b", () => {
      const state = view({ heatNetworks: [network("a"), network("b")] });
      it("publishes binary_sensor.heatmaster_a_heat_demand and binary_sensor.heatmaster_b_heat_demand, each on its own device and state topic", () => {
        const a = networkConfig(state, "a");
        const b = networkConfig(state, "b");
        expect(a.components.heat_demand).toMatchObject({
          unique_id: "heatmaster_network_a_heat_demand",
          default_entity_id: "binary_sensor.heatmaster_a_heat_demand",
          state_topic: "heatmaster/networks/a/state",
        });
        expect(b.components.heat_demand).toMatchObject({
          unique_id: "heatmaster_network_b_heat_demand",
          default_entity_id: "binary_sensor.heatmaster_b_heat_demand",
          state_topic: "heatmaster/networks/b/state",
        });
        expect(a.device.identifiers).toEqual(["heatmaster_network_a"]);
        expect(b.device.identifiers).toEqual(["heatmaster_network_b"]);
        expect(a.device.name).toBe("Wing A");
        expect(a.device.via_device).toBe("heatmaster");
      });
    });
    describe("With a room", () => {
      const state = view({ heatNetworks: [HOUSE], rooms: [room("kab")] });
      const sensor = (): Config =>
        parse(configMessages(state, OPTIONS).get(roomConfigTopic("homeassistant", "kab")))
          .components.heat_request;
      it("publishes binary_sensor.heatmaster_<room>_heat_request, device_class heat, on the room's state topic", () => {
        expect(sensor()).toMatchObject({
          platform: "binary_sensor",
          unique_id: "heatmaster_room_kab_heat_request",
          default_entity_id: "binary_sensor.heatmaster_kab_heat_request",
          name: "Heat request",
          device_class: "heat",
          state_topic: "heatmaster/rooms/kab/state",
          value_template: "{{ value_json.heat_request }}",
        });
      });
      it("reads reason, counted and networks as attributes", () => {
        expect(sensor().json_attributes_topic).toBe("heatmaster/rooms/kab/state");
        const pairs = [
          ["reason", "heat_request_reason"],
          ["counted", "heat_request_counted"],
          ["networks", "heat_request_networks"],
        ] as const;
        for (const [name, key] of pairs) {
          expect(sensor().json_attributes_template).toContain(`"${name}": value_json.${key}`);
        }
      });
    });
    describe("With language ru", () => {
      it("names them Потребность в тепле and Запрос тепла", () => {
        const state = view({ language: "ru", heatNetworks: [HOUSE], rooms: [room("kab")] });
        expect(networkConfig(state, "house").components.heat_demand.name).toBe(
          "Потребность в тепле",
        );
        const roomConfig = parse(
          configMessages(state, OPTIONS).get(roomConfigTopic("homeassistant", "kab")),
        );
        expect(roomConfig.components.heat_request.name).toBe("Запрос тепла");
      });
    });
    describe("With heatNetworks left out", () => {
      it("publishes no network device", () => {
        const topics = [...configMessages(view(), OPTIONS).keys()];
        expect(topics.filter((topic) => topic.includes("network_"))).toEqual([]);
      });
    });
  });

  describe("room state", () => {
    const payload = (heatRequest: HeatRequestView | undefined): Config =>
      parse(
        stateMessages(
          view({ rooms: [room("a", heatRequest === undefined ? {} : { heatRequest })] }),
        ).get(roomStateTopic("a")),
      );
    describe("With a room calling a and b for below_target, counted", () => {
      it("heat_request ON, heat_request_reason below_target, heat_request_counted true, heat_request_networks [a, b]", () => {
        const message = payload({
          calling: true,
          reason: "below_target",
          counted: true,
          undecided: false,
          networks: { a: "below_target", b: "below_target" },
          implausible: [],
        });
        expect(message).toMatchObject({
          heat_request: "ON",
          heat_request_reason: "below_target",
          heat_request_counted: true,
          heat_request_networks: ["a", "b"],
        });
      });
    });
    describe("With a room not calling", () => {
      it("heat_request OFF, heat_request_reason null", () => {
        const message = payload({
          calling: false,
          counted: true,
          undecided: false,
          networks: {},
          implausible: [],
        });
        expect(message).toMatchObject({ heat_request: "OFF", heat_request_reason: null });
      });
    });
    describe("With no request judged", () => {
      it("heat_request OFF, not counted, no networks", () => {
        expect(payload(undefined)).toMatchObject({
          heat_request: "OFF",
          heat_request_reason: null,
          heat_request_counted: false,
          heat_request_networks: [],
        });
      });
    });
  });

  describe("network state", () => {
    const state = (heatNetworks: StateView["heatNetworks"]): ReadonlyMap<string, string> =>
      stateMessages(view(heatNetworks === undefined ? {} : { heatNetworks }));
    describe("With a on, reason demand, since 0, armed false, rooms [kab]", () => {
      it("publishes state ON, since null, armed false, rooms [kab]", () => {
        const network_ = network("a", {
          on: true,
          reason: "demand",
          since: 0,
          armed: false,
          rooms: [{ roomId: "kab", reason: "below_target" }],
        });
        expect(parse(state([network_]).get(networkStateTopic("a")))).toEqual({
          state: "ON",
          reason: "demand",
          since: null,
          armed: false,
          rooms: ["kab"],
        });
      });
    });
    describe("With a network on since an instant", () => {
      it("publishes since as an ISO time", () => {
        const at = Date.UTC(2026, 11, 1, 6, 30, 0);
        const message = parse(
          state([network("a", { on: true, since: at })]).get(networkStateTopic("a")),
        );
        expect(message.since).toBe("2026-12-01T06:30:00.000Z");
      });
    });
    describe("With no heat", () => {
      it("publishes no network state", () => {
        const topics = [...state(undefined).keys()];
        expect(topics.filter((topic) => topic.startsWith("heatmaster/networks/"))).toEqual([]);
      });
    });
  });

  describe("network removal", () => {
    const A_CONFIG = networkConfigTopic("homeassistant", "a");
    const B_CONFIG = networkConfigTopic("homeassistant", "b");
    const HOUSE_CONFIG = networkConfigTopic("homeassistant", "house");
    const emptied = (s: ReturnType<typeof stub>): string[] =>
      s.published.filter((message) => message.payload === "").map((message) => message.topic);
    describe("With network b gone from a readable config", () => {
      it("sends an empty message on b's config and state topics", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [network("a"), network("b")] }));
        s.clear();
        await discovery.sync(view({ heatNetworks: [network("a")] }));
        expect(emptied(s)).toEqual([B_CONFIG, networkStateTopic("b")]);
      });
      it("keeps a's device", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [network("a"), network("b")] }));
        s.clear();
        await discovery.sync(view({ heatNetworks: [network("a")] }));
        expect(emptied(s)).not.toContain(A_CONFIG);
        expect(emptied(s)).not.toContain(networkStateTopic("a"));
      });
    });
    describe("With the config unreadable", () => {
      it("removes no network device", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [network("a"), network("b")] }));
        s.clear();
        await discovery.sync(view({ configState: "unreadable", rooms: [] }));
        expect(emptied(s)).toEqual([]);
      });
    });
    describe("With heatNetworks left out while the config is readable", () => {
      it("removes no network device", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [network("a")] }));
        s.clear();
        await discovery.sync(view());
        expect(emptied(s)).toEqual([]);
      });
    });
    describe("From the implicit network to configured networks a and b", () => {
      it("removes the house device", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [HOUSE] }));
        s.clear();
        await discovery.sync(view({ heatNetworks: [network("a"), network("b")] }));
        expect(emptied(s)).toEqual([HOUSE_CONFIG, networkStateTopic("house")]);
      });
    });
    describe("From networks a and b to none", () => {
      it("removes a's and b's devices", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [network("a"), network("b")] }));
        s.clear();
        await discovery.sync(view({ heatNetworks: [HOUSE] }));
        expect(emptied(s)).toEqual([
          A_CONFIG,
          networkStateTopic("a"),
          B_CONFIG,
          networkStateTopic("b"),
        ]);
      });
      it("publishes the house device", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        await discovery.sync(view({ heatNetworks: [network("a"), network("b")] }));
        s.clear();
        await discovery.sync(view({ heatNetworks: [HOUSE] }));
        expect(s.topics()).toContain(HOUSE_CONFIG);
        expect(s.topics()).toContain(networkStateTopic("house"));
      });
    });
    describe("With a retained network config from an earlier run that no network has now", () => {
      it("removes it", async () => {
        const { discovery, stub: s } = make();
        await discovery.start();
        const old = networkConfigTopic("homeassistant", "old");
        s.deliver(old, "{}", true);
        await discovery.sync(view({ heatNetworks: [HOUSE] }));
        expect(emptied(s)).toContain(old);
      });
    });
  });
});

describe("discovery (check 7)", () => {
  describe("configs", () => {
    describe("With every entity Heatmaster publishes retained", () => {
      const state = view({ heatNetworks: [HOUSE, network("a")] });
      const configs = [...configMessages(state, OPTIONS)].map(
        ([topic, text]) => [topic, parse(text)] as const,
      );

      it("covers the system device, every room and every network", () => {
        expect(configs.map(([topic]) => topic)).toEqual([
          systemConfigTopic("homeassistant"),
          roomConfigTopic("homeassistant", "a"),
          roomConfigTopic("homeassistant", "b"),
          networkConfigTopic("homeassistant", "house"),
          networkConfigTopic("homeassistant", "a"),
        ]);
      });

      it("each carries availability_topic heatmaster's status topic", () => {
        for (const [topic, config] of configs) {
          expect(config, topic).toMatchObject({
            availability_topic: "heatmaster/status",
            payload_available: "online",
            payload_not_available: "offline",
          });
        }
      });

      it("no entity overrides its device's availability", () => {
        for (const [topic, config] of configs) {
          const components = config.components as Readonly<Record<string, object>>;
          for (const [name, component] of Object.entries(components)) {
            expect(Object.keys(component), `${topic} ${name}`).not.toContain("availability");
            expect(Object.keys(component), `${topic} ${name}`).not.toContain("availability_topic");
          }
        }
      });
    });
  });
});
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */

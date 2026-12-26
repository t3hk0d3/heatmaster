import type {
  HouseHoldView,
  HouseView,
  PendingReason,
  ProblemKind,
  RoomView,
  SeasonHoldView,
  SeasonView,
  SettingKey,
  StateView,
  ThermostatView,
  ValveView,
  WindowSettingsView,
} from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { edited, loaded, previewed, refused, request } from "./editor.ts";
import { DICTIONARIES, translator } from "./i18n.ts";
import type { Language } from "./i18n.ts";
import {
  actionErrorText,
  errorText,
  formatTemperature,
  renderConfigUnreadable,
  renderEditorControls,
  renderError,
  renderHaChanges,
  renderHeader,
  renderHeatSources,
  renderHouse,
  renderOtherValves,
  renderPending,
  renderPlan,
  renderProblems,
  renderRooms,
  renderUnused,
  problemText,
  valveActions,
} from "./render.ts";
import {
  apiError,
  configView,
  heatNetworkView,
  heatRequestView,
  houseHoldView,
  houseView,
  planView,
  problemView,
  roomView,
  stateView,
  valveView,
} from "../test/builders.ts";

const t = translator("en");
const en = DICTIONARIES.en;
const ID = "z2m:0x00124b0012345678";

function text(element: HTMLElement): string {
  return element.textContent;
}
function button(element: HTMLElement, action: string): HTMLButtonElement | null {
  return element.querySelector(`button[data-action="${action}"]`);
}

describe("render", () => {
  describe("formatTemperature", () => {
    describe("With 19.6 in en / ru", () => {
      it('returns "19.6 °C" / "19,6 °C"', () => {
        expect(formatTemperature(19.6, "en")).toBe("19.6 °C");
        expect(formatTemperature(19.6, "ru")).toBe("19,6 °C");
      });
    });
    describe("With 20 in en", () => {
      it('returns "20.0 °C"', () => {
        expect(formatTemperature(20, "en")).toBe("20.0 °C");
      });
    });
    describe("With undefined", () => {
      it('returns the "unknown" text', () => {
        expect(formatTemperature(undefined, "en")).toBe(en.unknown);
      });
    });
  });

  describe("valveActions", () => {
    describe("For a supported valve in a room", () => {
      it("returns refresh only", () => {
        expect(valveActions(valveView({ roomId: "r", membership: "managed" }))).toEqual([
          "refresh",
        ]);
      });
    });
    describe("For an orphan", () => {
      it("returns refresh, restore and forget", () => {
        expect(valveActions(valveView({ membership: "orphan" }))).toEqual([
          "refresh",
          "restore",
          "forget",
        ]);
      });
    });
    describe("For a releasing valve", () => {
      it("returns refresh and forget", () => {
        expect(valveActions(valveView({ membership: "releasing" }))).toEqual(["refresh", "forget"]);
      });
    });
    describe("For a stranded managed valve", () => {
      it("returns forget", () => {
        expect(
          valveActions(
            valveView({ supported: false, roomId: "r", membership: "managed", stranded: true }),
          ),
        ).toEqual(["forget"]);
      });
    });
    describe("For an unsupported valve that is in a room", () => {
      it("returns nothing", () => {
        expect(
          valveActions(valveView({ supported: false, roomId: "r", membership: "managed" })),
        ).toEqual([]);
      });
    });
  });

  describe("renderHeader", () => {
    describe("With no state yet", () => {
      it("shows the connection status and no hold button", () => {
        const header = renderHeader(undefined, "connecting", "en", t);
        expect(text(header)).toContain(en["header.status.connecting"]);
        expect(button(header, "hold")).toBeNull();
        expect(button(header, "release")).toBeNull();
      });
    });
    describe("With writes held", () => {
      it('shows the "held" text and the release button, and no stop button', () => {
        const header = renderHeader(stateView({ held: true }), "live", "en", t);
        expect(text(header)).toContain(en["header.held"]);
        expect(button(header, "release")).not.toBeNull();
        expect(button(header, "hold")).toBeNull();
      });
    });
    describe("With writes not held", () => {
      it("shows the stop button and no release button", () => {
        const header = renderHeader(stateView({ held: false }), "live", "en", t);
        expect(button(header, "hold")).not.toBeNull();
        expect(button(header, "release")).toBeNull();
      });
    });
    describe("With links { z2m: true, ha: false }", () => {
      it("shows Zigbee2MQTT as up and Home Assistant as down, in words", () => {
        const header = renderHeader(
          stateView({ links: { z2m: true, ha: false } }),
          "live",
          "en",
          t,
        );
        expect(text(header)).toContain("Zigbee2MQTT: up");
        expect(text(header)).toContain("Home Assistant: down");
      });
    });
    describe('With transportFaults { z2m: "mqtt_auth_failed" }', () => {
      it("shows the translated reason beside Zigbee2MQTT", () => {
        const header = renderHeader(
          stateView({ transportFaults: { z2m: "mqtt_auth_failed" } }),
          "live",
          "en",
          t,
        );
        expect(text(header)).toContain(en["reason.mqtt_auth_failed"]);
      });
    });
    describe("With no ha link", () => {
      it("shows no Home Assistant entry", () => {
        expect(text(renderHeader(stateView(), "live", "en", t))).not.toContain("Home Assistant");
      });
    });
    describe('With status "lost"', () => {
      it("says that the connection to Heatmaster is lost", () => {
        expect(text(renderHeader(stateView(), "lost", "en", t))).toContain(
          en["header.status.lost"],
        );
      });
    });
  });

  describe("renderRooms", () => {
    const room = roomView({
      name: "Living",
      currentTemperature: 19.6,
      target: 21,
      sync: "pending",
      valveIds: [ID],
    });
    const full = (): StateView =>
      stateView({
        rooms: [room],
        valves: [
          valveView({
            valveId: ID,
            name: "Hall valve",
            roomId: "living",
            membership: "managed",
            liveness: "live",
            sync: "in_sync",
            battery: 87,
          }),
        ],
      });

    describe("With one room and one valve", () => {
      it("shows the room's name, temperature, target and sync text", () => {
        const out = text(renderRooms(full(), "en", t));
        expect(out).toContain("Living");
        expect(out).toContain("19.6 °C");
        expect(out).toContain("21.0 °C");
        expect(out).toContain(en["sync.pending"]);
      });
      it("shows the valve's name, id, membership, liveness, sync and battery", () => {
        const out = text(renderRooms(full(), "en", t));
        for (const part of [
          "Hall valve",
          ID,
          en["membership.managed"],
          en["liveness.live"],
          en["sync.in_sync"],
          "87",
        ]) {
          expect(out).toContain(part);
        }
      });
      it("the valve has a refresh button carrying its id", () => {
        expect(button(renderRooms(full(), "en", t), "refresh")?.dataset.valveId).toBe(ID);
      });
    });
    describe("With a stranded valve in the room", () => {
      it("the valve says it is gone and has a forget button carrying its id", () => {
        const state = stateView({
          rooms: [room],
          valves: [
            valveView({
              valveId: ID,
              supported: false,
              roomId: "living",
              membership: "managed",
              stranded: true,
            }),
          ],
        });
        const out = renderRooms(state, "en", t);
        expect(text(out)).toContain(en["valve.stranded"]);
        expect(button(out, "forget")?.dataset.valveId).toBe(ID);
      });
    });
    describe("With an unknown temperature", () => {
      it("shows the unknown text", () => {
        const state = stateView({ rooms: [roomView()] });
        expect(text(renderRooms(state, "en", t))).toContain(en.unknown);
      });
    });
    describe("With a degraded room", () => {
      it("says so in words", () => {
        const state = stateView({ rooms: [roomView({ degraded: true })] });
        expect(text(renderRooms(state, "en", t))).toContain(en["rooms.degraded"]);
      });
    });
    describe("With a room named <b>x</b>", () => {
      it("the page shows those characters and holds no b element", () => {
        const state = stateView({ rooms: [roomView({ name: "<b>x</b>" })] });
        const out = renderRooms(state, "en", t);
        expect(text(out)).toContain("<b>x</b>");
        expect(out.querySelector("b")).toBeNull();
      });
    });
    describe("With a managed room and its schedule", () => {
      it("shows its area name and its schedule's name, and no not-managed mark", () => {
        const state = stateView({
          rooms: [roomView({ name: "Attic", scheduleId: "day", scheduleName: "Daytime" })],
        });
        const out = text(renderRooms(state, "en", t));
        expect(out).toContain("Attic");
        expect(out).toContain(t("room.schedule", { name: "Daytime" }));
        expect(out).not.toContain(en["room.not_managed"]);
      });
    });
    describe("With a room that is not managed (an area with a valve and no config yet)", () => {
      it('shows "not managed" and says nothing is written to its valves', () => {
        const state = stateView({
          configState: "empty",
          rooms: [roomView({ name: "Attic", managed: false })],
        });
        const out = text(renderRooms(state, "en", t));
        expect(out).toContain(en["room.not_managed"]);
        expect(out).toContain(en["room.not_managed_hint.no_config"]);
        expect(en["room.not_managed_hint.no_config"]).toContain("writes nothing");
        expect(out).toContain(en["room.no_schedule"]);
      });
    });
    describe("With a room that is not managed, by its cause", () => {
      it.each([
        ["no Home Assistant link", { house: "unlinked" }, "room.not_managed_hint.unlinked"],
        ["an unreadable config", { configState: "unreadable" }, "room.not_managed_hint.no_config"],
        [
          "a saved config with no schedule (a fresh install)",
          { revision: 0 },
          "room.not_managed_hint.no_schedule",
        ],
      ] as const)("with %s, the hint names that cause", (_, over, key) => {
        const state = stateView({ ...over, rooms: [roomView({ managed: false })] });
        const out = text(renderRooms(state, "en", t));
        expect(out).toContain(en[key]);
        expect(out).not.toContain(en["room.not_managed_hint"]);
      });
    });
    describe("With no rooms while the house is not live", () => {
      it("says rooms are not known without Home Assistant, not that no area holds a valve", () => {
        for (const house of ["frozen", "unlinked"] as const) {
          const out = text(renderRooms(stateView({ house }), "en", t));
          expect(out).toContain(en["rooms.unknown"]);
          expect(out).not.toContain(en["rooms.none"]);
        }
      });
    });
    describe("With no rooms", () => {
      it('shows the "no rooms" text', () => {
        expect(text(renderRooms(stateView(), "en", t))).toContain(en["rooms.none"]);
      });
    });
  });

  describe("renderHouse", () => {
    describe("With house frozen before the first load", () => {
      it("shows the not_loaded text", () => {
        const state = stateView({ house: "frozen", frozenReason: "not_loaded" });
        expect(text(renderHouse(state, t))).toBe(en["house.frozen.not_loaded"]);
      });
    });
    describe("With house frozen after the link went down", () => {
      it("shows the link_down text", () => {
        const state = stateView({ house: "frozen", frozenReason: "link_down" });
        expect(text(renderHouse(state, t))).toBe(en["house.frozen.link_down"]);
      });
    });
    describe("With house unlinked", () => {
      it("shows the unlinked text", () => {
        expect(text(renderHouse(stateView({ house: "unlinked" }), t))).toBe(en["house.unlinked"]);
      });
    });
    describe("With house live", () => {
      it("shows nothing", () => {
        expect(text(renderHouse(stateView(), t))).toBe("");
      });
    });
  });

  describe("renderConfigUnreadable", () => {
    describe('With configState "unreadable"', () => {
      it("says the file is unchanged, names the v2 rules, and tells how to recover", () => {
        const out = text(renderConfigUnreadable(stateView({ configState: "unreadable" }), t));
        expect(out).toContain(en["config_unreadable.title"]);
        expect(out).toContain("label_id_duplicate");
        expect(out).toContain("schedule_id_reserved");
        expect(out).toContain("has not been changed");
        expect(out).toContain("Overwrite the unreadable configuration");
        expect(out).toContain("config.unreadable.");
      });
      it("is the same in Russian and names the recovery steps", () => {
        const ru = translator("ru");
        const out = text(renderConfigUnreadable(stateView({ configState: "unreadable" }), ru));
        expect(out).toContain("label_id_duplicate");
        expect(out).toContain("Перезаписать нечитаемую конфигурацию");
      });
    });
    describe('With configState "ok"', () => {
      it("shows nothing", () => {
        expect(text(renderConfigUnreadable(stateView(), t))).toBe("");
      });
    });
  });

  describe("renderPending", () => {
    const pending = (reason: PendingReason, unreadable: readonly SettingKey[] = []) =>
      stateView({
        rooms: [roomView({ roomId: "hall", name: "Hall" })],
        pending: [{ valveId: ID, name: "Hall valve", roomId: "hall", reason, unreadable }],
      });
    describe("With a valve pending with originals_unreadable", () => {
      it("shows its name, room and reason, and an Accept button for it", () => {
        const out = renderPending(pending("originals_unreadable", ["sensor_source"]), t);
        expect(text(out)).toContain("Hall valve");
        expect(text(out)).toContain("Hall");
        expect(text(out)).toContain(en["pending.reason.originals_unreadable"]);
        expect(text(out)).toContain(en["setting.sensor_source"]);
        expect(button(out, "accept-originals")?.dataset.valveId).toBe(ID);
      });
    });
    describe("With a valve pending with valve_not_observed", () => {
      it("shows its reason and no Accept button", () => {
        const out = renderPending(pending("valve_not_observed"), t);
        expect(text(out)).toContain(en["pending.reason.valve_not_observed"]);
        expect(button(out, "accept-originals")).toBeNull();
      });
    });
    describe("With each pending reason", () => {
      it("shows readable text in en and ru, never the raw code", () => {
        for (const language of ["en", "ru"] as const) {
          for (const reason of [
            "house_frozen",
            "ledger_unreadable",
            "transport_unusable",
            "valve_not_observed",
            "originals_unreadable",
          ] as const) {
            const out = text(renderPending(pending(reason), translator(language)));
            expect(out, `${language} ${reason}`).not.toContain(reason);
          }
        }
      });
    });
    describe("With no pending valve", () => {
      it("shows nothing", () => {
        expect(text(renderPending(stateView(), t))).toBe("");
      });
    });
  });

  describe("renderUnused", () => {
    describe("With the unused entry attic", () => {
      it("lists attic with the hint", () => {
        const out = text(renderUnused(stateView({ unusedEntries: ["attic"] }), t));
        expect(out).toContain("attic");
        expect(out).toContain(en["unused.hint"]);
      });
    });
    describe("With no unused entry", () => {
      it("shows nothing", () => {
        expect(text(renderUnused(stateView(), t))).toBe("");
      });
    });
  });

  describe("renderHaChanges", () => {
    describe("With two HA changes", () => {
      it("lists the newer first, each with its time and items", () => {
        const older = Date.UTC(2026, 10, 1, 8, 0);
        const newer = Date.UTC(2026, 10, 2, 9, 30);
        const state = stateView({
          rooms: [
            roomView({ roomId: "hall", name: "Hall" }),
            roomView({ roomId: "den", name: "Den", scheduleId: "night", scheduleName: "Nights" }),
          ],
          haChanges: [
            {
              revision: 4,
              at: older,
              items: [{ kind: "sensor_added", areaId: "hall", entityId: "sensor.t1" }],
            },
            {
              revision: 5,
              at: newer,
              items: [{ kind: "schedule", areaId: "hall", scheduleId: "night" }],
            },
          ],
        });
        const out = renderHaChanges(state, "en", t);
        const entries = [...out.querySelectorAll("li.ha-change")].map((li) => li.textContent);
        const stamp = (at: number) =>
          new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(
            new Date(at),
          );
        expect(entries).toHaveLength(2);
        expect(entries[0]).toContain("Revision 5");
        expect(entries[0]).toContain(stamp(newer));
        expect(entries[0]).toContain("Schedule of Hall: Nights");
        expect(entries[1]).toContain("Revision 4");
        expect(entries[1]).toContain(stamp(older));
        expect(entries[1]).toContain("Sensor sensor.t1 added to Hall");
        expect(text(out)).toContain(en["ha_changes.title"]);
      });
    });
    describe("With a child_lock_setting item for room Kids, value always", () => {
      it('shows "Child lock in Kids: always"', () => {
        const state = stateView({
          rooms: [roomView({ roomId: "kids", name: "Kids" })],
          haChanges: [
            {
              revision: 6,
              at: 0,
              items: [
                {
                  kind: "child_lock_setting",
                  areaId: "kids",
                  setting: "child_lock",
                  value: "always",
                },
              ],
            },
          ],
        });
        expect(text(renderHaChanges(state, "en", t))).toContain("Child lock in Kids: always");
      });
    });
    describe("With a child_lock_setting item without an area, value when_away", () => {
      it('shows "House child lock: when_away"', () => {
        const state = stateView({
          haChanges: [
            {
              revision: 6,
              at: 0,
              items: [{ kind: "child_lock_setting", setting: "child_lock", value: "when_away" }],
            },
          ],
        });
        expect(text(renderHaChanges(state, "en", t))).toContain("House child lock: when_away");
      });
    });
    describe("With no HA change", () => {
      it("shows nothing", () => {
        expect(text(renderHaChanges(stateView(), "en", t))).toBe("");
      });
    });
  });

  describe("renderOtherValves", () => {
    describe("With a valve in an ignored area", () => {
      it("shows the ignored_area reason", () => {
        const state = stateView({
          valves: [valveView({ valveId: ID, name: "Spare" })],
          unassigned: [
            {
              valveId: ID,
              name: "Spare",
              observed: false,
              liveness: "unknown",
              values: {},
              reason: "ignored_area",
            },
          ],
        });
        expect(text(renderOtherValves(state, t))).toContain(en["unassigned.reason.ignored_area"]);
      });
    });
  });

  describe("renderOtherValves", () => {
    describe("With a valve in no room while the house is not live", () => {
      it("does not tell the user to put it into an area", () => {
        const state = stateView({ house: "frozen", valves: [valveView({ valveId: ID })] });
        const out = text(renderOtherValves(state, t));
        expect(out).toContain(en["others.hint_without_ha"]);
        expect(out).not.toContain(en["others.hint"]);
      });
    });
    describe("With a supported valve in no room", () => {
      it("shows its name and its id", () => {
        const state = stateView({ valves: [valveView({ valveId: ID, name: "Spare" })] });
        const out = text(renderOtherValves(state, t));
        expect(out).toContain("Spare");
        expect(out).toContain(ID);
      });
    });
    describe("With an unassigned valve whose observed is false", () => {
      it("says in words that the valve has not reported yet", () => {
        const state = stateView({
          valves: [valveView({ valveId: ID })],
          unassigned: [
            { valveId: ID, name: "Spare", observed: false, liveness: "unknown", values: {} },
          ],
        });
        expect(text(renderOtherValves(state, t))).toContain(en["others.not_reported"]);
      });
    });
    describe("With an unassigned valve whose observed is true", () => {
      it('shows its liveness and the values it reported, and no "not reported" text', () => {
        const state = stateView({
          valves: [valveView({ valveId: ID })],
          unassigned: [
            {
              valveId: ID,
              name: "Spare",
              observed: true,
              liveness: "live",
              values: { day_mon: ["06:30/20", "22:00/17"], sensor_source: "internal" },
            },
          ],
        });
        const out = text(renderOtherValves(state, t));
        expect(out).toContain(en["liveness.live"]);
        expect(out).toContain("06:30/20, 22:00/17");
        expect(out).toContain("internal");
        expect(out).not.toContain(en["others.not_reported"]);
      });
      it("shows the day readback of a TRV-ZBT, whose days are read back", () => {
        const state = stateView({
          valves: [valveView({ valveId: ID, modelId: "TRV-ZBT" })],
          unassigned: [
            {
              valveId: ID,
              name: "Spare",
              observed: true,
              liveness: "live",
              values: { day_mon: ["06:30/20"], active_group: 3 },
            },
          ],
        });
        const out = text(renderOtherValves(state, t));
        expect(out).toContain("06:30/20");
        expect(out).toContain(en["setting.active_group"]);
      });
    });
    describe("With an orphan", () => {
      it("shows restore and forget buttons carrying its id", () => {
        const state = stateView({ valves: [valveView({ valveId: ID, membership: "orphan" })] });
        const out = renderOtherValves(state, t);
        expect(button(out, "restore")?.dataset.valveId).toBe(ID);
        expect(button(out, "forget")?.dataset.valveId).toBe(ID);
      });
    });
  });

  describe("renderRooms thermostat state", () => {
    const at = new Date(2026, 10, 23, 18, 0).getTime();
    const withThermostat = (thermostat: NonNullable<RoomView["thermostat"]>) =>
      stateView({
        rooms: [roomView({ roomId: "den", valveIds: [ID], thermostat })],
        valves: [valveView({ valveId: ID, name: "Кабинет TRV" })],
      });
    describe("With a room on its schedule", () => {
      it("the state line says it follows the schedule and there is no resume button", () => {
        const out = renderRooms(withThermostat({ kind: "schedule" }), "en", t);
        expect(out.querySelector(".room-state")?.textContent).toBe(en["room.state.schedule"]);
        expect(button(out, "resume")).toBeNull();
      });
    });
    describe("With an override at 22 until 18:00 from valve Кабинет TRV", () => {
      const state = withThermostat({
        kind: "override",
        target: 22,
        rule: "timer",
        endsAt: at,
        origin: { source: "valve", valveId: ID },
      });
      it("the state line shows 22 °C, 18:00 and the valve's name", () => {
        const out = text(renderRooms(state, "ru", translator("ru")));
        expect(out).toContain("22,0 °C");
        expect(out).toContain("18:00");
        expect(out).toContain("Кабинет TRV");
      });
      it("a resume button carries the room id", () => {
        expect(button(renderRooms(state, "en", t), "resume")?.dataset.roomId).toBe("den");
      });
    });
    describe("With a manual override", () => {
      it('the end reads "you cancel"', () => {
        const out = text(
          renderRooms(withThermostat({ kind: "override", target: 22, rule: "manual" }), "en", t),
        );
        expect(out).toContain("Set to 22.0 °C until you cancel");
      });
    });
    describe("With the room off with rule next_change", () => {
      it("the state line says off until the next schedule change", () => {
        const out = renderRooms(withThermostat({ kind: "off", rule: "next_change" }), "en", t);
        expect(out.querySelector(".room-state")?.textContent).toBe(
          "Off until the next schedule change",
        );
        expect(button(out, "resume")).not.toBeNull();
      });
    });
    describe("With a change made through Home Assistant or this page", () => {
      it("the origin reads Home Assistant or this page", () => {
        const climate = withThermostat({
          kind: "off",
          rule: "manual",
          origin: { source: "climate" },
        });
        const api = withThermostat({ kind: "off", rule: "manual", origin: { source: "api" } });
        expect(text(renderRooms(climate, "en", t))).toContain("Changed on Home Assistant");
        expect(text(renderRooms(api, "en", t))).toContain("Changed on this page");
      });
    });
    describe("With no thermostat key", () => {
      it("no state line and no resume button", () => {
        const { thermostat, ...bare } = roomView();
        expect(thermostat).toBeDefined();
        const state = stateView({ rooms: [bare] });
        const out = renderRooms(state, "en", t);
        expect(out.querySelector(".room-state")).toBeNull();
        expect(button(out, "resume")).toBeNull();
      });
    });
  });

  describe("renderRooms window line", () => {
    const at = new Date(2026, 10, 23, 10, 2).getTime();
    const settings = (over: Partial<WindowSettingsView> = {}): WindowSettingsView => ({
      enabled: true,
      action: "frost_heat",
      target: { kind: "preset", preset: "frost" },
      openDebounceMs: 30_000,
      closeDebounceMs: 60_000,
      contactUnavailableMs: 1_800_000,
      temperature: {
        enabled: true,
        dropC: 0.4,
        withinMs: 1_200_000,
        end: "fixed",
        fixedMs: 1_800_000,
        stillMs: 1_200_000,
        rejoinMs: 3_600_000,
      },
      limitMs: 7_200_000,
      afterLimit: "heat",
      notify: true,
      manualChange: "resume_heating",
      valveDetection: "off_when_watched",
      ...over,
    });
    const lineOf = (room: Partial<RoomView>) =>
      renderRooms(stateView({ rooms: [roomView(room)] }), "en", t).querySelector(".room-window")
        ?.textContent;
    describe("With a window open by contact since 10:02", () => {
      it('shows "Window open since 10:02 (Bedroom window)"', () => {
        expect(
          lineOf({
            window: {
              state: "open",
              triggers: ["contact"],
              openContacts: ["ha:Bedroom window"],
              since: at,
              holdsValves: true,
              notes: [],
            },
          }),
        ).toMatch(/^Window open since 10:02\D*\(Bedroom window\)$/);
      });
    });
    describe("With a temperature-triggered window", () => {
      it("shows the temperature text", () => {
        expect(
          lineOf({
            window: {
              state: "open",
              triggers: ["temperature"],
              openContacts: [],
              since: at,
              holdsValves: true,
              notes: [],
            },
          }),
        ).toMatch(/^Window: temperature falling since 10:02/);
      });
    });
    describe("With a suspended window", () => {
      it('shows "heating on by request"', () => {
        expect(
          lineOf({
            window: {
              state: "suspended",
              triggers: ["contact"],
              openContacts: [],
              since: at,
              holdsValves: false,
              notes: [],
            },
          }),
        ).toContain("heating on by request");
      });
    });
    describe("With the limit reached and afterLimit heat", () => {
      it('shows "heating resumed after 2 h"', () => {
        expect(
          lineOf({
            windowSettings: settings(),
            window: {
              state: "limit_reached",
              triggers: ["contact"],
              openContacts: [],
              since: at,
              holdsValves: false,
              notes: [],
            },
          }),
        ).toBe("Window open, heating resumed after 2 h");
      });
    });
    describe("With the limit reached and afterLimit stay", () => {
      it('shows "freeze protection kept after 30 min"', () => {
        expect(
          lineOf({
            windowSettings: settings({ afterLimit: "stay", limitMs: 1_800_000 }),
            window: {
              state: "limit_reached",
              triggers: ["contact"],
              openContacts: [],
              since: at,
              holdsValves: true,
              notes: [],
            },
          }),
        ).toBe("Window open, freeze protection kept after 30 min");
      });
    });
    describe("With action off and the window holding the valves", () => {
      it("adds that a TRVZB's knob does nothing", () => {
        expect(
          lineOf({
            window: {
              state: "open",
              triggers: ["temperature"],
              openContacts: [],
              since: at,
              holdsValves: true,
              notes: ["knob_does_nothing"],
            },
          }),
        ).toMatch(/^Window: temperature falling since 10:02\D*\. .*knob does nothing/);
      });
    });
    describe("With a room command waiting for the window under ignore", () => {
      it("adds that the valves stay in open-window mode until the window closes", () => {
        expect(
          lineOf({
            window: {
              state: "open",
              triggers: ["contact"],
              openContacts: [],
              since: at,
              holdsValves: true,
              notes: ["command_waits"],
            },
          }),
        ).toContain(en["room.window.note.command_waits"]);
      });
    });
    describe("With a dropped change", () => {
      it("shows the dropped text", () => {
        expect(
          lineOf({
            window: {
              state: "dropped",
              triggers: ["contact"],
              openContacts: [],
              since: at,
              holdsValves: true,
              notes: [],
            },
          }),
        ).toContain("the change at the valve was dropped");
      });
    });
    describe("With no window", () => {
      it("shows no window line", () => {
        expect(lineOf({})).toBeUndefined();
      });
    });
  });

  describe("renderProblems state_unreadable", () => {
    describe("With state_unreadable", () => {
      it("a Start over button is shown", () => {
        const problem = problemView({
          kind: "state_unreadable",
          subject: { kind: "system", id: "system" },
        });
        const out = renderProblems(stateView({ problems: [problem] }), t);
        expect(button(out, "reset-thermostats")?.textContent).toBe(en["room.reset"]);
      });
    });
    describe("With no state_unreadable", () => {
      it("no Start over button is shown", () => {
        expect(
          button(renderProblems(stateView({ problems: [problemView()] }), t), "reset-thermostats"),
        ).toBeNull();
      });
    });
  });

  describe("renderProblems", () => {
    describe("With no problems", () => {
      it('shows the "no problems" text', () => {
        expect(text(renderProblems(stateView(), t))).toContain(en["problems.none"]);
      });
    });
    describe("With a silent valve named Hall", () => {
      it('shows the valve_silent text with "Hall" and the severity', () => {
        const out = text(renderProblems(stateView({ problems: [problemView()] }), t));
        expect(out).toContain("Valve Hall is not responding");
        expect(out).toContain(en["severity.error"]);
      });
    });
    describe("With setting_not_holding for the group sensor_source", () => {
      it("the text holds the group's translated name", () => {
        const problem = problemView({
          kind: "setting_not_holding",
          data: { setting: "sensor_source" },
        });
        expect(text(renderProblems(stateView({ problems: [problem] }), t))).toContain(
          `its ${en["group.sensor_source"]}`,
        );
      });
    });
    describe("With transport_unusable and the reason another_instance", () => {
      it("the text holds the translated reason", () => {
        const problem = problemView({
          kind: "transport_unusable",
          subject: { kind: "system", id: "z2m" },
          name: "z2m",
          data: { transport: "z2m", reason: "another_instance" },
        });
        const out = text(renderProblems(stateView({ problems: [problem] }), t));
        expect(out).toContain(en["reason.another_instance"]);
        expect(out).toContain(en["link.z2m"]);
      });
    });
    describe("With link_down for ha", () => {
      it("the text names Home Assistant", () => {
        const problem = problemView({
          kind: "link_down",
          subject: { kind: "system", id: "ha" },
          name: "ha",
          data: { link: "ha" },
        });
        expect(text(renderProblems(stateView({ problems: [problem] }), t))).toContain(
          "The connection to Home Assistant is down",
        );
      });
    });
    describe("With legacy_label_present for a room", () => {
      it("names the room and room_temperature_sensor", () => {
        const state = stateView({
          problems: [
            problemView({
              kind: "legacy_label_present",
              subject: { kind: "room", id: "hall" },
              name: "Hall",
              data: { entities: "sensor.a,sensor.b" },
            }),
          ],
        });
        const out = text(renderProblems(state, t));
        expect(out).toContain("Hall");
        expect(out).toContain("room_temperature_sensor");
        expect(out).toContain("sensor.a, sensor.b");
      });
    });
    describe("With entry_unavailable for an area", () => {
      it("names the area and its labels, comma separated", () => {
        const state = stateView({
          problems: [
            problemView({
              kind: "entry_unavailable",
              subject: { kind: "area", id: "loft" },
              name: "Loft",
              data: { labels: "heatmaster_schedule_night,room_temperature_sensor" },
            }),
          ],
        });
        const out = text(renderProblems(state, t));
        expect(out).toContain("Loft");
        expect(out).toContain("heatmaster_schedule_night, room_temperature_sensor");
      });
    });
    describe("With sensor_label_unused and the reason sensor_on_valve", () => {
      it("shows the reason in words", () => {
        const state = stateView({
          problems: [
            problemView({
              kind: "sensor_label_unused",
              subject: { kind: "sensor", id: "ha:sensor.a" },
              name: "Sensor A",
              data: { reason: "sensor_on_valve" },
            }),
          ],
        });
        expect(text(renderProblems(state, t))).toContain(
          en["problem.sensor_label_unused.sensor_on_valve"],
        );
      });
    });
    describe("With contact_label_unused and the reason contact_limit", () => {
      it("shows the reason in words", () => {
        const state = stateView({
          problems: [
            problemView({
              kind: "contact_label_unused",
              subject: { kind: "sensor", id: "ha:binary_sensor.a" },
              name: "Window A",
              data: { reason: "contact_limit" },
            }),
          ],
        });
        expect(text(renderProblems(state, t))).toContain(
          en["problem.contact_label_unused.contact_limit"],
        );
      });
    });
    describe("With valve_pending for a valve and its room", () => {
      it("names the valve, the room's name and the reason in words", () => {
        const state = stateView({
          rooms: [roomView({ roomId: "hall", name: "Hall" })],
          problems: [
            problemView({
              kind: "valve_pending",
              name: "Hall valve",
              data: { reason: "valve_not_observed", roomId: "hall", settings: "" },
            }),
          ],
        });
        const out = text(renderProblems(state, t));
        expect(out).toContain("Hall valve");
        expect(out).toContain("room Hall");
        expect(out).toContain(en["pending.reason.valve_not_observed"]);
      });
    });
    describe("With rooms_frozen and ha_label_failed", () => {
      it("shows the frozen reason and the failed operation in words", () => {
        const state = stateView({
          problems: [
            problemView({
              kind: "rooms_frozen",
              subject: { kind: "system", id: "system" },
              data: { reason: "link_down" },
            }),
            problemView({
              kind: "ha_label_failed",
              subject: { kind: "label", id: "heatmaster_schedule_day" },
              name: "heatmaster_schedule_day",
              data: { op: "createLabel", error: "unauthorized" },
            }),
          ],
        });
        const out = text(renderProblems(state, t));
        expect(out).toContain(en["frozen_reason.link_down"]);
        expect(out).toContain(en["label_op.createLabel"]);
        expect(out).toContain(en["label_error.unauthorized"]);
      });
    });
    describe("With ledgerReadable false", () => {
      const state = stateView({ ledgerReadable: false, originalsCopyRecords: 3 });
      it("shows the import button", () => {
        expect(button(renderProblems(state, t), "import")).not.toBeNull();
      });
      it("says how many records the saved copy holds", () => {
        expect(text(renderProblems(state, t))).toContain("holds 3 records");
      });
    });
    describe('With ledgerReadable false, configState "empty" and originalsCopyRecords 3', () => {
      it("shows the originals.found text with the number 3", () => {
        const state = stateView({
          ledgerReadable: false,
          configState: "empty",
          originalsCopyRecords: 3,
        });
        expect(text(renderProblems(state, t))).toContain("original settings of 3 valves");
      });
    });
    describe('With ledgerReadable false and configState "ok"', () => {
      it("shows no originals.found text", () => {
        const state = stateView({
          ledgerReadable: false,
          configState: "ok",
          originalsCopyRecords: 3,
        });
        expect(text(renderProblems(state, t))).not.toContain("original settings of 3 valves");
      });
    });
    describe("With state_unreadable", () => {
      it("the text says no mode or setpoint is written", () => {
        const problem = problemView({
          kind: "state_unreadable",
          subject: { kind: "system", id: "heatmaster" },
          name: "heatmaster",
          data: {},
        });
        expect(text(renderProblems(stateView({ problems: [problem] }), t))).toContain(
          en["problem.state_unreadable"],
        );
      });
    });
    describe("With store_write_failed for the ledger", () => {
      it("the text holds the translated store name", () => {
        const problem = problemView({
          kind: "store_write_failed",
          subject: { kind: "system", id: "system" },
          name: "system",
          data: { store: "ledger" },
        });
        expect(text(renderProblems(stateView({ problems: [problem] }), t))).toContain(
          en["store.ledger"],
        );
      });
    });
    describe("With store_write_failed for the room states", () => {
      const shown = (data: Readonly<Record<string, string>>) => {
        const problem = problemView({
          kind: "store_write_failed",
          subject: { kind: "system", id: "heatmaster" },
          name: "heatmaster",
          data: { store: "state", ...data },
        });
        return text(renderProblems(stateView({ problems: [problem] }), t));
      };
      it("the text says what a restart costs", () => {
        expect(shown({})).toContain(en["problem.store_write_failed.state"]);
      });
      it("while the server says that writes are held, it says that instead", () => {
        const held = shown({ writes: "held" });
        expect(held).toContain(en["problem.store_write_failed.state_held"]);
        expect(held).not.toContain(en["problem.store_write_failed.state"]);
      });
    });
    describe("With ledgerReadable true", () => {
      it("shows no import button", () => {
        expect(button(renderProblems(stateView(), t), "import")).toBeNull();
      });
    });
    describe("With the empty-record offer", () => {
      it("shows a second button to start with an empty record", () => {
        const state = stateView({ ledgerReadable: false });
        expect(button(renderProblems(state, t, true), "import-empty")).not.toBeNull();
        expect(button(renderProblems(state, t), "import-empty")).toBeNull();
      });
    });
  });

  describe("renderPlan", () => {
    describe("With a joining valve and one original with evidence acked", () => {
      it("shows the valve's name, the setting's name, its value and the evidence text", () => {
        const plan = planView({
          joining: [
            {
              valveId: ID,
              name: "Hall valve",
              originals: [{ setting: "sensor_source", value: "internal", evidence: "acked" }],
              unreadable: [],
            },
          ],
        });
        const out = text(renderPlan(plan, t));
        for (const part of [
          "Hall valve",
          en["setting.sensor_source"],
          "internal",
          en["evidence.acked"],
        ]) {
          expect(out).toContain(part);
        }
      });
    });
    describe("With an original that could not be read", () => {
      it("says so for that setting", () => {
        const plan = planView({
          joining: [
            {
              valveId: ID,
              name: "Hall valve",
              originals: [{ setting: "active_group", value: null, evidence: "none" }],
              unreadable: ["active_group"],
            },
          ],
        });
        expect(text(renderPlan(plan, t))).toContain(
          `${en["setting.active_group"]}: could not be read`,
        );
      });
    });
    describe('With a write that has "from" and one that has none', () => {
      it("shows from → to for the first and the unknown text → to for the second", () => {
        const plan = planView({
          writes: [
            {
              valveId: ID,
              name: "Hall valve",
              settings: [
                { setting: "sensor_source", from: "internal", to: "external" },
                { setting: "active_group", to: 3 },
              ],
            },
          ],
        });
        const out = text(renderPlan(plan, t));
        expect(out).toContain(`${en["setting.sensor_source"]}: internal → external`);
        expect(out).toContain(`${en["setting.active_group"]}: ${en.unknown} → 3`);
      });
      it("shows the days read back from a TRV-ZBT as the write's from", () => {
        const plan = planView({
          writes: [
            {
              valveId: ID,
              name: "Window",
              settings: [{ setting: "day_mon", from: ["06:30/19"], to: ["06:30/20"] }],
            },
          ],
        });
        const out = text(renderPlan(plan, t));
        expect(out).toContain(`${en["setting.day_mon"]}: 06:30/19 → 06:30/20`);
      });
    });
    describe("With no writes", () => {
      it('shows the "nothing will be written" text', () => {
        expect(text(renderPlan(planView(), t))).toContain(en["plan.nothing"]);
      });
    });
    describe("With held true / false", () => {
      it("says that writes stay held / that Heatmaster will write to the valves", () => {
        expect(text(renderPlan(planView({ held: true }), t))).toContain(en["plan.held"]);
        expect(text(renderPlan(planView({ held: false }), t))).toContain(en["plan.not_held"]);
      });
    });
    describe("With a pending valve in the plan", () => {
      it("lists it with its reason", () => {
        const plan = planView({
          pending: [
            {
              valveId: "z2m:a",
              name: "Waiting valve",
              roomId: "office",
              reason: "valve_not_observed",
              unreadable: [],
            },
          ],
        });
        const out = text(renderPlan(plan, t));
        expect(out).toContain("Waiting valve");
        expect(out).toContain(en["pending.reason.valve_not_observed"]);
      });
    });
    describe("With a plan", () => {
      it("no rejoining or leaving list is shown", () => {
        const plan = planView({
          pending: [
            {
              valveId: "z2m:a",
              name: "Waiting valve",
              roomId: "office",
              reason: "valve_not_observed",
              unreadable: [],
            },
          ],
        });
        const headings = [...renderPlan(plan, t).querySelectorAll("h4")].map(
          (heading) => heading.textContent,
        );
        expect(headings).toEqual([en["plan.pending"], en["plan.writes"]]);
      });
    });
  });

  describe("actionErrorText", () => {
    describe("With an action that got no answer, or one that is not Heatmaster's", () => {
      it.each(["network", "http_504"])(
        "says that it may still arrive, in en and ru (%s)",
        (code) => {
          for (const language of ["en", "ru"] as const) {
            const t = translator(language);
            const error = { code, message: "", data: {} };
            expect(actionErrorText(error, t)).toBe(
              `${errorText(error, t)} ${t("error.may_arrive")}`,
            );
          }
        },
      );
    });
    describe("With an answer of a proxy that did not let it through", () => {
      it.each(["http_401", "http_403", "http_404", "http_413"])(
        "does not say that it may still arrive (%s)",
        (code) => {
          const t = translator("en");
          const error = { code, message: "", data: {} };
          expect(actionErrorText(error, t)).toBe(errorText(error, t));
        },
      );
    });
    describe("With a write that Home Assistant did not answer in time", () => {
      it("says so, and that the change may still be made, in en and ru", () => {
        const late = apiError("ha_write_failed", { code: "timeout" });
        for (const language of ["en", "ru"] as const) {
          const t = translator(language);
          expect(actionErrorText(late, t)).toBe(
            DICTIONARIES[language]["error.ha_write_failed.timeout"],
          );
          expect(actionErrorText(apiError("ha_write_failed", { code: "unauthorized" }), t)).toBe(
            t("error.ha_write_failed", { code: "unauthorized" }),
          );
        }
      });
    });
    describe("With a refusal", () => {
      it("says only why", () => {
        const t = translator("en");
        const error = apiError("admin_only");
        expect(actionErrorText(error, t)).toBe(errorText(error, t));
      });
    });
  });

  describe("renderError", () => {
    describe("With every error text and the data the server sends for its code", () => {
      it("shows no raw {placeholder}, in en and ru", () => {
        const sent: Record<string, Record<string, string>> = {
          revision_conflict: { expected: "1", current: "2" },
          ha_link_missing: { sensor: "s" },
          "ha_link_missing.contact": { contact: "c" },
          sensor_unknown: { sensor: "s" },
          sensor_not_temperature: { sensor: "s" },
          sensor_on_valve: { sensor: "s" },
          contact_unknown: { contact: "c" },
          contact_not_binary: { contact: "c" },
          valve_unknown: { valveId: ID },
          valve_unsupported: { valveId: ID },
          ledger_unreadable: { valveId: ID },
          transport_unusable: { valveId: ID },
          valve_not_orphan: { valveId: ID },
          valve_managed: { valveId: ID },
          valve_not_pending: { valveId: ID },
          schedule_in_use: { roomId: "hall" },
          mqtt_fault: { reason: "mqtt_unavailable" },
          room_unknown: { roomId: "hall" },
          schedule_unknown: { scheduleId: "night" },
          heat_network_unknown: { networkId: "a" },
          heat_network_no_outputs: { networkId: "a" },
          heat_network_armed: { networkId: "a" },
          limits_outside_valves: { roomId: "hall", min: "5", max: "30" },
          override_until_invalid: { until: "2026-11-16T22:00:00Z" },
          admin_only: {},
          valve_not_unassigned: { valveId: ID },
          area_unknown: { areaId: "attic" },
          ha_write_failed: { code: "timeout", areaId: "study" },
          ask_limited: { valveId: ID },
          device_unknown: { deviceId: ID },
          mqtt_refused: { reasonCode: "135" },
          topic_invalid: { topic: "a/#" },
        };
        for (const language of ["en", "ru"] as const) {
          const tr = translator(language);
          for (const key of Object.keys(DICTIONARIES[language])) {
            if (!key.startsWith("error.") || key === "error.http") continue;
            const code = key.slice("error.".length);
            const out = text(renderError(apiError(code, sent[code] ?? {}), tr));
            expect(out, `${language} ${key}`).not.toContain("{");
          }
        }
      });
    });
    describe("With a known code", () => {
      it("shows the dictionary text with the error's data put in", () => {
        const error = apiError("revision_conflict", { expected: "3", current: "4" });
        expect(text(renderError(error, t))).toContain(
          "you edited revision 3, the server has revision 4",
        );
      });
    });
    describe("With ha_link_missing for a contact", () => {
      it("names the window contact, in en and ru", () => {
        const error = apiError("ha_link_missing", { contact: "ha:binary_sensor.w" });
        for (const language of ["en", "ru"] as const) {
          expect(text(renderError(error, translator(language)))).toBe(
            DICTIONARIES[language]["error.ha_link_missing.contact"].replace(
              "{contact}",
              "ha:binary_sensor.w",
            ),
          );
        }
      });
    });
    describe("With a code http_<n>", () => {
      it("shows error.http with the status", () => {
        const error = { code: "http_502", message: "", data: {} };
        expect(text(renderError(error, t))).toBe("Heatmaster did not answer (status 502).");
      });
    });
    describe("With config_invalid and three issues", () => {
      it("shows three lines, each with the path, the code and the message", () => {
        const issues = [
          { path: "rooms.0.id", code: "required", message: "id is required" },
          { path: "rooms.1.name", code: "type", message: "name must be text" },
          { path: "settings.timezone", code: "invalid", message: "unknown zone" },
        ];
        const out = renderError(apiError("config_invalid", { issues }), t);
        const lines = [...out.querySelectorAll("li")].map((li) => li.textContent);
        expect(lines).toEqual([
          "rooms.0.id: required — id is required",
          "rooms.1.name: type — name must be text",
          "settings.timezone: invalid — unknown zone",
        ]);
      });
    });
    describe("With a code that has no text", () => {
      it("shows the server's message", () => {
        expect(text(renderError(apiError("brand_new_code"), t))).toContain(
          "server says brand_new_code",
        );
      });
    });
  });

  describe("renderEditorControls", () => {
    const clean = () => loaded(configView());
    const ready = () => {
      const state = edited(clean(), "x");
      return previewed(state, request(state), planView());
    };
    describe("With canApply false", () => {
      it("the Apply button is disabled", () => {
        expect(button(renderEditorControls(clean(), undefined, false, t), "apply")?.disabled).toBe(
          true,
        );
        expect(button(renderEditorControls(ready(), undefined, false, t), "apply")?.disabled).toBe(
          false,
        );
      });
    });
    describe("While busy", () => {
      it("Preview and Apply are disabled", () => {
        const out = renderEditorControls(ready(), undefined, true, t);
        expect(button(out, "preview")?.disabled).toBe(true);
        expect(button(out, "apply")?.disabled).toBe(true);
      });
    });
    describe('With configState "unreadable"', () => {
      it("shows the overwrite switch", () => {
        const out = renderEditorControls(
          clean(),
          stateView({ configState: "unreadable" }),
          false,
          t,
        );
        expect(out.querySelector('input[data-action="overwrite"]')).not.toBeNull();
      });
    });
    describe('With configState "ok"', () => {
      it("shows no overwrite switch", () => {
        const out = renderEditorControls(clean(), stateView(), false, t);
        expect(out.querySelector('input[data-action="overwrite"]')).toBeNull();
      });
    });
    describe("With a plan holding pending valves", () => {
      it("no accept checkbox is shown", () => {
        const plan = planView({
          pending: [
            {
              valveId: ID,
              name: "Hall valve",
              roomId: "hall",
              reason: "originals_unreadable",
              unreadable: ["sensor_source"],
            },
          ],
        });
        const editor = previewed(clean(), request(clean()), plan);
        const state = stateView({ valves: [valveView({ valveId: ID, name: "Hall valve" })] });
        const out = renderEditorControls(editor, state, false, t);
        expect(out.querySelectorAll('input[data-action="accept"]')).toHaveLength(0);
        expect(out.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
        // Nor after a refusal that names a valve, as plan 1's flow offered one.
        const named = refused(clean(), apiError("originals_unreadable", { valveId: ID }));
        const after = renderEditorControls(named, state, false, t);
        expect(after.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
      });
    });
    describe("With serverChanged", () => {
      it("shows the notice and the Reload button", () => {
        const editor = { ...clean(), serverChanged: true };
        const out = renderEditorControls(editor, undefined, false, t);
        expect(text(out)).toContain(en["editor.server_changed"]);
        expect(button(out, "reload")).not.toBeNull();
      });
    });
    describe("With dirty and appliedRevision", () => {
      it("shows the notices", () => {
        expect(text(renderEditorControls(edited(clean(), "y"), undefined, false, t))).toContain(
          en["editor.dirty"],
        );
        const applied = { ...clean(), appliedRevision: 5 };
        expect(text(renderEditorControls(applied, undefined, false, t))).toContain("revision 5");
      });
    });
  });

  describe("renderHeader season line", () => {
    const outdoor = { samples: 40, method: "average", windowMs: 86_400_000 } as const;
    const seasonOf = (over: Partial<SeasonView>): SeasonView => ({
      season: "winter",
      forced: false,
      heatingAllowed: true,
      reason: "winter",
      since: 0,
      outdoor,
      ...over,
    });
    /** 2026-11-23 18:00 in the viewer's zone. */
    const NOW = new Date(2026, 10, 23, 18, 0).getTime();
    const lineOf = (season: SeasonView | undefined, language: Language = "en") =>
      renderHeader(
        stateView(season === undefined ? {} : { season }),
        "live",
        language,
        translator(language),
        NOW,
      ).querySelector(".season")?.textContent;
    describe("With winter, heating allowed, outdoor 6.6 °C", () => {
      it('shows "Winter · heating allowed · outdoor 6.6 °C (24 h average)"', () => {
        expect(lineOf(seasonOf({ outdoor: { ...outdoor, celsius: 6.6 } }))).toBe(
          "Winter · heating allowed · outdoor 6.6 °C (24 h average)",
        );
      });
    });
    describe("With the minimum as the method", () => {
      it("names the method", () => {
        expect(
          lineOf(seasonOf({ outdoor: { ...outdoor, method: "min", celsius: 6.6 } })),
        ).toContain("(24 h minimum)");
      });
    });
    describe("With the same line in Russian", () => {
      it("shows the Russian words", () => {
        expect(lineOf(seasonOf({ outdoor: { ...outdoor, celsius: 6.6 } }), "ru")).toBe(
          "Зима · отопление разрешено · на улице 6,6 °C (среднее за 24 ч)",
        );
      });
    });
    describe("With summer forced until 2026-12-01", () => {
      it('shows "Summer (set by hand until Dec 1) · heating off"', () => {
        expect(
          lineOf(
            seasonOf({
              season: "summer",
              forced: true,
              forcedUntil: new Date(2026, 11, 1).getTime(),
              heatingAllowed: false,
              reason: "summer",
            }),
          ),
        ).toBe("Summer (set by hand until Dec 1) · heating off");
      });
    });
    describe("With autumn_spring and the gate closed since 14:20 today, outdoor 13.1 °C", () => {
      it("shows the warm text with the time and the outdoor value", () => {
        expect(
          lineOf(
            seasonOf({
              season: "autumn_spring",
              heatingAllowed: false,
              reason: "warm",
              gate: "closed",
              since: new Date(2026, 10, 23, 14, 20).getTime(),
              outdoor: { ...outdoor, celsius: 13.1 },
            }),
          ),
        ).toMatch(
          /^Autumn\/Spring · warm outside: heating off since (14:20|2:20 PM) · outdoor 13\.1 °C \(24 h average\)$/,
        );
      });
    });
    describe("With the gate closed since 14:20 two days ago", () => {
      it("shows the date with the time", () => {
        expect(
          lineOf(
            seasonOf({
              season: "autumn_spring",
              heatingAllowed: false,
              reason: "warm",
              gate: "closed",
              since: new Date(2026, 10, 21, 14, 20).getTime(),
              outdoor: { ...outdoor, celsius: 13.1 },
            }),
          ),
        ).toMatch(/ · warm outside: heating off since Nov 21, (14:20|2:20 PM) · outdoor 13\.1 °C/);
      });
    });
    describe("With no source", () => {
      it('shows "no outdoor source"', () => {
        expect(lineOf(seasonOf({ reason: "no_source" }))).toBe(
          "Winter · heating allowed · no outdoor source",
        );
      });
    });
    describe("With a source but no aggregate", () => {
      it('shows "no outdoor data"', () => {
        expect(lineOf(seasonOf({ outdoor: { ...outdoor, source: "ha:sensor.out" } }))).toBe(
          "Winter · heating allowed · no outdoor data",
        );
      });
    });
    describe("With no season", () => {
      it("shows no season line", () => {
        expect(lineOf(undefined)).toBeUndefined();
      });
    });
  });

  describe("renderHeader house line", () => {
    /** 2026-12-02 12:00 UTC. */
    const NOW = Date.UTC(2026, 11, 2, 12, 0);
    const AT_0940 = Date.UTC(2026, 11, 2, 8, 40);
    const UNTIL = Date.UTC(2026, 11, 27, 17, 0);
    const header = (house: HouseView | undefined, language: Language = "en") =>
      renderHeader(
        stateView(house === undefined ? {} : { houseMode: house }),
        "live",
        language,
        translator(language),
        NOW,
      );
    const lineOf = (house: HouseView | undefined, language: Language = "en") =>
      header(house, language).querySelector(".house-mode")?.textContent;
    describe("With home and two home", () => {
      it('shows "Home · 2 home (by presence)"', () => {
        expect(lineOf(houseView({ home: ["person.a", "person.b"] }))).toBe(
          "Home · 2 home (by presence)",
        );
      });
    });
    describe("With away since 09:40", () => {
      it('shows "Away since 09:40 (by presence)" in the house zone', () => {
        expect(lineOf(houseView({ mode: "away", since: AT_0940 }))).toBe(
          "Away since 09:40 (by presence)",
        );
      });
    });
    describe("With away since an unknown time", () => {
      it('shows "Away (by presence)" and no since', () => {
        expect(lineOf(houseView({ mode: "away", since: 0 }))).toBe("Away (by presence)");
      });
    });
    describe("With a planned vacation until 2026-12-27 18:00", () => {
      it('shows "Vacation until 27 Dec 18:00 (planned)"', () => {
        expect(
          lineOf(
            houseView({
              mode: "vacation",
              reason: "planned",
              planned: { from: AT_0940, until: UNTIL },
            }),
          ),
        ).toBe("Vacation until 27 Dec 18:00 (planned)");
      });
    });
    describe("a Vacation's end", () => {
      const vacation = (over: Partial<HouseView>) =>
        lineOf(houseView({ mode: "vacation", reason: "planned", ...over }));
      describe("With a range or an event past its end", () => {
        it("says “until someone comes home”, never a date that is over", () => {
          const over = { from: AT_0940 - 1000, until: AT_0940 };
          const vacationEnd = "arrival";
          expect(vacation({ vacationEnd, planned: over })).toBe(
            "Vacation until someone comes home (planned)",
          );
          const calendar = { title: "Vacation in Rome", ...over, startedAt: over.from };
          expect(vacation({ vacationEnd, calendar })).toBe(
            "Vacation until someone comes home (planned)",
          );
        });
      });
      describe("With an event before its end", () => {
        it("names the event's end", () => {
          const calendar = { title: "Vacation in Rome", from: 0, until: UNTIL, startedAt: 1 };
          expect(vacation({ calendar })).toBe("Vacation until 27 Dec 18:00 (planned)");
        });
      });
    });
    describe("With away forced", () => {
      it('shows "Away (set by hand)"', () => {
        expect(lineOf(houseView({ mode: "away", forced: true, reason: "forced" }))).toBe(
          "Away (set by hand)",
        );
      });
    });
    describe("With russian", () => {
      it("shows the line in Russian", () => {
        expect(lineOf(houseView({ mode: "away", since: AT_0940 }), "ru")).toBe(
          "Нет дома с 09:40 (по присутствию)",
        );
      });
    });
    describe("With home and no trackers set (untracked)", () => {
      it('shows "Home (no trackers set)"', () => {
        expect(lineOf(houseView({ reason: "untracked", tracked: false }))).toBe(
          "Home (no trackers set)",
        );
      });
    });
    describe("With home by a keep-home entity", () => {
      it('shows "Home since 09:40 (kept home)"', () => {
        expect(lineOf(houseView({ reason: "keep_home", since: AT_0940 }))).toBe(
          "Home since 09:40 (kept home)",
        );
      });
    });
    describe("With home since the Home Assistant link was lost", () => {
      it('shows "Home since 09:40 (Home Assistant link lost)"', () => {
        expect(lineOf(houseView({ reason: "link_lost", since: AT_0940 }))).toBe(
          "Home since 09:40 (Home Assistant link lost)",
        );
      });
    });
    describe("With home since no tracker reports", () => {
      it('shows "Home since 09:40 (no tracker reports)"', () => {
        expect(lineOf(houseView({ reason: "no_report", since: AT_0940 }))).toBe(
          "Home since 09:40 (no tracker reports)",
        );
      });
    });
    describe("With vacation after a long absence", () => {
      it('shows "Vacation since 09:40 (after a long absence)"', () => {
        expect(lineOf(houseView({ mode: "vacation", reason: "after_away", since: AT_0940 }))).toBe(
          "Vacation since 09:40 (after a long absence)",
        );
      });
    });
    describe("With the house warm because somebody is near", () => {
      it('shows "Home since 09:40 (near home)"', () => {
        expect(lineOf(houseView({ reason: "near_home", since: AT_0940 }))).toBe(
          "Home since 09:40 (near home)",
        );
      });
    });
    describe("With russian and every reason", () => {
      it("shows each reason in Russian", () => {
        const all: readonly HouseView["reason"][] = [
          "untracked",
          "presence",
          "keep_home",
          "link_lost",
          "no_report",
          "forced",
          "planned",
          "after_away",
          "near_home",
        ];
        const reasons = all.map((reason) =>
          lineOf(houseView({ mode: "away", reason, since: 0 }), "ru"),
        );
        expect(reasons).toEqual([
          "Нет дома (трекеры не заданы)",
          "Нет дома (по присутствию)",
          "Нет дома (включено удержание дома)",
          "Нет дома (нет связи с Home Assistant)",
          "Нет дома (от трекеров нет данных)",
          "Нет дома (задан вручную)",
          "Нет дома (по плану)",
          "Нет дома (после долгого отсутствия)",
          "Нет дома (рядом с домом)",
        ]);
      });
    });
    describe("With no house", () => {
      it("shows no house line and no vacation fields", () => {
        const box = header(undefined);
        expect(box.querySelector(".house-mode")).toBeNull();
        expect(box.querySelector(".vacation")).toBeNull();
      });
    });
    describe("With a planned range", () => {
      it("fills the vacation fields with it in the house zone", () => {
        const box = header(houseView({ planned: { from: AT_0940, until: UNTIL } }));
        const value = (name: string) =>
          box.querySelector<HTMLInputElement>(`input[data-field="${name}"]`)?.value;
        expect([value("vacation-from"), value("vacation-until")]).toEqual([
          "2026-12-02T09:40",
          "2026-12-27T18:00",
        ]);
      });
    });
    describe("With no planned range", () => {
      it("leaves the fields empty and offers Set and Clear", () => {
        const box = header(houseView());
        expect(
          box.querySelector<HTMLInputElement>('input[data-field="vacation-from"]')?.value,
        ).toBe("");
        expect(box.querySelector('button[data-action="vacation-set"]')?.textContent).toBe("Set");
        expect(box.querySelector('button[data-action="vacation-clear"]')?.textContent).toBe(
          "Clear",
        );
      });
    });
  });

  describe("renderRooms house line", () => {
    const NOW = Date.UTC(2026, 11, 20, 12, 0);
    const UNTIL = Date.UTC(2026, 11, 27, 17, 0);
    const lineOf = (
      hold: HouseHoldView | undefined,
      house?: HouseView,
      language: Language = "en",
    ) =>
      renderRooms(
        stateView({
          rooms: [roomView(hold === undefined ? {} : { house: hold })],
          ...(house === undefined ? {} : { houseMode: house }),
        }),
        language,
        translator(language),
        NOW,
      ).querySelector(".room-house")?.textContent;
    describe("With a room in away at 16 °C", () => {
      it('shows "Away: 16.0 °C"', () => {
        expect(lineOf(houseHoldView({}))).toBe("Away: 16.0 °C");
      });
    });
    describe("With a room in vacation at 7 °C", () => {
      it('shows "Vacation: 7.0 °C"', () => {
        expect(lineOf(houseHoldView({ mode: "vacation", celsius: 7 }))).toBe("Vacation: 7.0 °C");
      });
    });
    describe("With a room in a planned vacation until 2026-12-27 18:00", () => {
      it('shows "Vacation until 27 Dec 18:00: 7.0 °C"', () => {
        expect(
          lineOf(
            houseHoldView({ mode: "vacation", celsius: 7 }),
            houseView({
              mode: "vacation",
              reason: "planned",
              planned: { from: 0, until: UNTIL },
            }),
          ),
        ).toBe("Vacation until 27 Dec 18:00: 7.0 °C");
      });
    });
    describe("a Vacation's end", () => {
      const hold = houseHoldView({ mode: "vacation", celsius: 7 });
      const vacation = (over: Partial<HouseView>) =>
        lineOf(hold, houseView({ mode: "vacation", reason: "planned", ...over }));
      describe("With a range or an event past its end", () => {
        it("says “until someone comes home”, never a date that is over", () => {
          const over = { from: 0, until: NOW - 1000 };
          const vacationEnd = "arrival";
          expect(vacation({ vacationEnd, planned: over })).toBe(
            "Vacation until someone comes home: 7.0 °C",
          );
          const calendar = { title: "Vacation in Rome", ...over, startedAt: 1 };
          expect(vacation({ vacationEnd, calendar })).toBe(
            "Vacation until someone comes home: 7.0 °C",
          );
        });
      });
      describe("With an event before its end", () => {
        it("names the event's end", () => {
          const calendar = { title: "Vacation in Rome", from: 0, until: UNTIL, startedAt: 1 };
          expect(vacation({ calendar })).toBe("Vacation until 27 Dec 18:00: 7.0 °C");
        });
      });
    });
    describe("With an override heating through away", () => {
      it('shows "Away: heating on by request"', () => {
        expect(lineOf(houseHoldView({ state: "resumed" }))).toBe("Away: heating on by request");
      });
    });
    describe("With an override heating through vacation", () => {
      it('shows "Vacation: heating on by request"', () => {
        expect(lineOf(houseHoldView({ state: "resumed", mode: "vacation" }))).toBe(
          "Vacation: heating on by request",
        );
      });
    });
    describe("With a dropped change in away", () => {
      it('shows "Away: heating stays low, the change was dropped"', () => {
        expect(lineOf(houseHoldView({ state: "ignored" }))).toBe(
          "Away: heating stays low, the change was dropped",
        );
      });
    });
    describe("With a dropped change in vacation", () => {
      it('shows "Vacation: heating stays low, the change was dropped"', () => {
        expect(lineOf(houseHoldView({ state: "ignored", mode: "vacation" }))).toBe(
          "Vacation: heating stays low, the change was dropped",
        );
      });
    });
    describe("With russian", () => {
      it("shows the line in Russian", () => {
        expect(lineOf(houseHoldView({ mode: "vacation", celsius: 7 }), undefined, "ru")).toBe(
          "Отпуск: 7,0 °C",
        );
      });
    });
    describe("With no house mode", () => {
      it("shows no house line", () => {
        expect(lineOf(undefined)).toBeUndefined();
      });
    });
  });

  describe("renderRooms child lock line", () => {
    const lineOf = (room: Partial<RoomView>, language: Language = "en"): string | undefined =>
      renderRooms(
        stateView({ rooms: [roomView(room)] }),
        language,
        translator(language),
      ).querySelector(".room-child-lock")?.textContent;
    describe("With when_away from schedule Kids", () => {
      it('shows "Child lock: when away (from schedule Kids)"', () => {
        expect(
          lineOf({
            childLock: "when_away",
            childLockSource: "schedule",
            scheduleId: "kids",
            scheduleName: "Kids",
          }),
        ).toBe("Child lock: when away (from schedule Kids)");
      });
    });
    describe("With when_away from a schedule without a name", () => {
      it("shows the schedule's id", () => {
        expect(
          lineOf({ childLock: "when_away", childLockSource: "schedule", scheduleId: "kids" }),
        ).toBe("Child lock: when away (from schedule kids)");
      });
    });
    describe("With always from house", () => {
      it('shows "Child lock: always (house default)"', () => {
        expect(lineOf({ childLock: "always", childLockSource: "house" })).toBe(
          "Child lock: always (house default)",
        );
      });
    });
    describe("With always from room", () => {
      it('shows "Child lock: always"', () => {
        expect(lineOf({ childLock: "always", childLockSource: "room" })).toBe("Child lock: always");
      });
    });
    describe("With off from house", () => {
      it('shows "Child lock: off"', () => {
        expect(lineOf({ childLock: "off", childLockSource: "house" })).toBe("Child lock: off");
      });
    });
    describe("With the room not resolved", () => {
      it("shows no child lock line", () => {
        expect(lineOf({})).toBeUndefined();
      });
    });
    describe("With russian", () => {
      it("shows the line in Russian", () => {
        expect(lineOf({ childLock: "always", childLockSource: "house" }, "ru")).toBe(
          "Защита от детей: всегда (по умолчанию для дома)",
        );
      });
      it("shows the schedule's line in Russian", () => {
        expect(
          lineOf(
            { childLock: "when_away", childLockSource: "schedule", scheduleName: "Дети" },
            "ru",
          ),
        ).toBe("Защита от детей: когда никого нет (из расписания Дети)");
      });
    });
  });

  describe("renderRooms valve lock", () => {
    const lockOf = (valve: Partial<ValveView>): string | undefined =>
      renderRooms(
        stateView({
          rooms: [roomView({ valveIds: [ID] })],
          valves: [valveView({ valveId: ID, ...valve })],
        }),
        "en",
        t,
      ).querySelector(".valve .valve-lock")?.textContent;
    describe("With a valve showing locked", () => {
      it('its row shows "locked"', () => {
        expect(lockOf({ childLock: "locked" })).toBe("locked");
      });
    });
    describe("With a valve showing unlocked", () => {
      it('its row shows "unlocked"', () => {
        expect(lockOf({ childLock: "unlocked" })).toBe("unlocked");
      });
    });
    describe("With a valve whose lock is unknown", () => {
      it("its row shows no lock", () => {
        expect(lockOf({})).toBeUndefined();
      });
    });
  });

  describe("renderRooms valve sync reason", () => {
    const rowElement = (valve: Partial<ValveView>): Element | null =>
      renderRooms(
        stateView({
          rooms: [roomView({ valveIds: [ID] })],
          valves: [valveView({ valveId: ID, ...valve })],
        }),
        "en",
        t,
      ).querySelector(".valve");
    const rowOf = (valve: Partial<ValveView>): string => rowElement(valve)?.textContent ?? "";
    describe("With a valve pending for budget", () => {
      it("shows its sync and the waiting_for_budget phrase", () => {
        const out = rowOf({ sync: "pending", syncReason: "waiting_for_budget" });
        expect(out).toContain(en["sync.pending"]);
        expect(out).toContain(en["sync_reason.waiting_for_budget"]);
      });
    });
    describe("With an in_sync valve", () => {
      it("shows no reason", () => {
        const row = rowElement({ sync: "in_sync" });
        expect(row).not.toBeNull();
        expect(row?.querySelector(".valve-sync-reason")).toBeNull();
      });
    });
  });

  describe("renderProblems health problems", () => {
    const out = (kind: ProblemKind, data: Record<string, string>): string =>
      text(
        renderProblems(
          stateView({ problems: [problemView({ kind, name: "Hall valve", data })] }),
          t,
        ),
      );
    describe("With valve_battery_low", () => {
      it("shows the valve name and the battery", () => {
        const o = out("valve_battery_low", { battery: "12" });
        expect(o).toContain("Hall valve");
        expect(o).toContain("12 %");
      });
    });
    describe("With contact_battery_low", () => {
      it("shows the contact name and the battery", () => {
        const o = out("contact_battery_low", { battery: "12" });
        expect(o).toContain("Hall valve");
        expect(o).toContain("12 %");
      });
    });
    describe("With valve_off_schedule", () => {
      it("shows the expected and the shown setpoint", () => {
        const o = out("valve_off_schedule", { expected: "21", shown: "17" });
        expect(o).toContain("17 °C");
        expect(o).toContain("21 °C");
      });
    });
    describe("With room_not_warming", () => {
      it("shows the rise", () => {
        expect(out("room_not_warming", { rise: "0.3" })).toContain("0.3 °C");
      });
    });
    describe("With notify_service_missing", () => {
      it("shows the service", () => {
        expect(out("notify_service_missing", {})).toContain("Hall valve");
        expect(out("notify_service_missing", {})).toContain("does not offer it");
      });
    });
  });

  describe("renderRooms season line", () => {
    const hold = (over: Partial<SeasonHoldView>): SeasonHoldView => ({
      state: "held",
      reason: "season_off",
      season: "summer",
      since: 0,
      holdsValves: true,
      ...over,
    });
    const lineOf = (
      season: SeasonHoldView | undefined,
      celsius?: number,
      thermostat: ThermostatView = { kind: "schedule" },
    ) =>
      renderRooms(
        stateView({
          rooms: [roomView(season === undefined ? { thermostat } : { season, thermostat })],
          season: {
            season: "autumn_spring",
            forced: false,
            heatingAllowed: false,
            reason: "warm",
            since: 0,
            outdoor: {
              samples: 1,
              method: "average",
              windowMs: 86_400_000,
              ...(celsius === undefined ? {} : { celsius }),
            },
          },
        }),
        "en",
        t,
      ).querySelector(".room-season")?.textContent;
    describe("With a room held in summer", () => {
      it('shows "Summer: heating off"', () => {
        expect(lineOf(hold({}))).toBe("Summer: heating off");
      });
    });
    describe("With a room held by the gate and outdoor 13.1 °C", () => {
      it('shows "Warm outside (13.1 °C): heating off"', () => {
        expect(lineOf(hold({ reason: "warm", season: "autumn_spring" }), 13.1)).toBe(
          "Warm outside (13.1 °C): heating off",
        );
      });
    });
    describe("With a warm hold and no outdoor value", () => {
      it("leaves out the parenthesis", () => {
        expect(lineOf(hold({ reason: "warm", season: "autumn_spring" }))).toBe(
          "Warm outside: heating off",
        );
      });
    });
    describe("With an override heating through the hold", () => {
      it('shows "Summer: heating on by request"', () => {
        expect(lineOf(hold({ state: "resumed" }))).toBe("Summer: heating on by request");
      });
    });
    describe("With an override heating through a warm hold", () => {
      it('shows "Warm outside: heating on by request"', () => {
        expect(lineOf(hold({ state: "resumed", reason: "warm" }))).toBe(
          "Warm outside: heating on by request",
        );
      });
    });
    describe("With a dropped change", () => {
      it("shows the dropped text", () => {
        expect(lineOf(hold({ state: "ignored" }))).toBe(
          "Summer: heating off, the change was dropped",
        );
      });
    });
    describe("With a room command saved under ignore, waiting for the hold's end", () => {
      const waiting: ThermostatView = { kind: "override", target: 22, rule: "manual", since: 0 };
      it("shows the waiting text", () => {
        expect(lineOf(hold({ state: "ignored" }), undefined, waiting)).toBe(
          "Summer: heating off, the change waits until heating is back",
        );
      });
      it("shows the Russian waiting text", () => {
        expect(
          renderRooms(
            stateView({
              rooms: [roomView({ season: hold({ state: "ignored" }), thermostat: waiting })],
            }),
            "ru",
            translator("ru"),
          ).querySelector(".room-season")?.textContent,
        ).toBe("Лето: отопление выключено, изменение ждёт включения отопления");
      });
    });
    describe("With a valve change dropped during an override heating through the hold", () => {
      it("shows the dropped text", () => {
        const heating: ThermostatView = { kind: "override", target: 22, rule: "manual", since: 0 };
        expect(lineOf(hold({ state: "ignored", holdsValves: false }), undefined, heating)).toBe(
          "Summer: heating off, the change was dropped",
        );
      });
    });
    describe("With no hold", () => {
      it("shows no season line", () => {
        expect(lineOf(undefined)).toBeUndefined();
      });
    });
  });

  describe("renderHeatSources", () => {
    const wingA = heatNetworkView({
      id: "a",
      name: "Wing A",
      on: true,
      reason: "demand",
      rooms: [{ roomId: "kab", reason: "below_target" }],
      outputs: [{ entity: "input_boolean.x", invert: false, entityState: "off" }],
    });
    const render = (...networks: ReturnType<typeof heatNetworkView>[]): HTMLElement =>
      renderHeatSources(
        stateView({
          rooms: [roomView({ roomId: "kab", name: "Кабинет" })],
          heatNetworks: networks,
        }),
        t,
      );
    describe("With heatNetworks left out", () => {
      it("shows nothing", () => {
        expect(text(renderHeatSources(stateView(), t))).toBe("");
      });
    });
    describe("With network Wing A on, reason demand, rooms Кабинет below_target, output input_boolean.x off, not armed", () => {
      const block = render(wingA);
      it("shows Wing A with the heat.on text and heat.reason.demand", () => {
        expect(text(block)).toContain("Wing A");
        expect(text(block)).toContain(en["heat.on"]);
        expect(text(block)).toContain(en["heat.reason.demand"]);
      });
      it("lists Кабинет with room reason below_target", () => {
        expect(text(block)).toContain("Кабинет");
        expect(text(block)).toContain(en["room.heat.below_target"]);
      });
      it("shows the entity with heat.entity_state.off and heat.not_armed", () => {
        expect(text(block)).toContain("input_boolean.x");
        expect(text(block)).toContain(en["heat.entity_state.off"]);
        expect(text(block)).toContain(en["heat.not_armed"]);
      });
      it("shows an Arm button for Wing A", () => {
        const arm = button(block, "arm");
        expect(arm?.dataset.networkId).toBe("a");
        expect(arm?.textContent).toBe(en["heat.arm"]);
        expect(button(block, "disarm")).toBeNull();
      });
    });
    describe("With Wing A armed", () => {
      const block = render({ ...wingA, armed: true });
      it("shows a Disarm button", () => {
        expect(button(block, "disarm")?.dataset.networkId).toBe("a");
        expect(button(block, "arm")).toBeNull();
      });
      it("shows heat.disarm_note", () => {
        expect(text(block)).toContain(en["heat.disarm_note"]);
        expect(text(block)).toContain(en["heat.armed"]);
      });
    });
    describe("With the implicit network", () => {
      const block = render(heatNetworkView({ id: "house", name: "", implicit: true }));
      it("shows heat.no_outputs", () => {
        expect(text(block)).toContain(en["heat.no_outputs"]);
        expect(text(block)).toContain(en["heat.house"]);
      });
      it("shows no arm button", () => {
        expect(button(block, "arm")).toBeNull();
        expect(button(block, "disarm")).toBeNull();
      });
    });
    describe("With Wing A stale", () => {
      const block = render({ ...wingA, on: false, reason: "idle", stale: true });
      it("shows heat.stale", () => {
        const line = block.querySelector(".heat-stale");
        expect(line).not.toBeNull();
        expect(line?.textContent).toBe(en["heat.stale"]);
      });
    });
    describe("With Wing A not stale", () => {
      it("shows no stale line", () => {
        expect(render(wingA).querySelector(".heat-stale")).toBeNull();
      });
    });
    describe("With networks a and b", () => {
      it("shows one block each, in order", () => {
        const blocks = [
          ...render(wingA, heatNetworkView({ id: "b", name: "Wing B" })).querySelectorAll(
            ".heat-network",
          ),
        ];
        expect(blocks.map((b) => b.querySelector("h3")?.textContent)).toEqual(["Wing A", "Wing B"]);
      });
    });
  });

  describe("renderRooms heat line", () => {
    const lineOf = (request?: ReturnType<typeof heatRequestView>): string | undefined =>
      renderRooms(
        stateView({
          rooms: [roomView(request === undefined ? {} : { heatRequest: request })],
        }),
        "en",
        t,
      ).querySelector(".room-heat")?.textContent;
    describe("With a room calling for below_target, counted", () => {
      it("shows room.heat.below_target", () => {
        expect(lineOf(heatRequestView({ calling: true, reason: "below_target" }))).toBe(
          en["room.heat.below_target"],
        );
      });
    });
    describe("With a room calling for below_target, not counted", () => {
      it("shows room.heat.below_target with the not-counted suffix", () => {
        expect(
          lineOf(heatRequestView({ calling: true, reason: "below_target", counted: false })),
        ).toBe(en["room.heat.below_target"] + en["room.heat.not_counted_suffix"]);
      });
    });
    describe("With an ignored room not calling", () => {
      it("shows room.heat.not_counted", () => {
        expect(lineOf(heatRequestView({ counted: false }))).toBe(en["room.heat.not_counted"]);
      });
    });
    describe("With a counted room not calling", () => {
      it("shows no heat line", () => {
        expect(lineOf(heatRequestView())).toBeUndefined();
      });
    });
  });

  describe("problemText", () => {
    describe("With a zone missing in Home Assistant", () => {
      const missing = (data: Readonly<Record<string, string>>): string =>
        problemText(problemView({ kind: "zone_missing", name: "Office", data }), stateView(), t);
      it("says of a home zone that it does not count", () => {
        expect(missing({})).toBe(
          DICTIONARIES.en["problem.zone_missing"].replace("{name}", "Office"),
        );
      });
      it("says of a near-home zone that none of them works", () => {
        expect(missing({ zone: "near_home" })).toBe(
          DICTIONARIES.en["problem.zone_missing.near_home"].replace("{name}", "Office"),
        );
      });
    });
  });

  describe("renderRooms valve rows", () => {
    const rowsOf = (networks: readonly string[]): (string | undefined)[] => {
      const valves = networks.map((network, i) =>
        valveView({
          valveId: `z2m:${String(i)}`,
          heatNetwork: network,
          heatNetworkSource: "valve",
        }),
      );
      const state = stateView({
        rooms: [roomView({ valveIds: valves.map((v) => v.valveId) })],
        valves,
        heatNetworks: [
          heatNetworkView({ id: "a", name: "Wing A" }),
          heatNetworkView({ id: "b", name: "Wing B" }),
        ],
      });
      return [...renderRooms(state, "en", t).querySelectorAll(".valve")].map(
        (row) => row.querySelector(".valve-network")?.textContent,
      );
    };
    describe("With a room whose valves are in a and b", () => {
      it("shows each valve's network name", () => {
        expect(rowsOf(["a", "b"])).toEqual([
          en["valve.heat_network"].replace("{name}", "Wing A"),
          en["valve.heat_network"].replace("{name}", "Wing B"),
        ]);
      });
    });
    describe("With a room whose valves are all in a", () => {
      it("shows no network on the valve rows", () => {
        expect(rowsOf(["a", "a"])).toEqual([undefined, undefined]);
      });
    });
  });
});

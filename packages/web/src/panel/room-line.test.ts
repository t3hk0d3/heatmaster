import type { RoomView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import {
  houseHoldView,
  problemView,
  roomView,
  stateView,
  valveView,
  windowSettingsView,
} from "../../test/builders.ts";
import { roomLine, waitingNote } from "./room-line.ts";

const en = DICTIONARIES.en;

/** 13:00 in the house zone (Europe/Amsterdam, UTC+1 in December). */
const NOW = Date.UTC(2026, 11, 17, 12);
const KNOB = "z2m:0x00124b0012345678";
const state = stateView({ valves: [valveView({ valveId: KNOB, roomId: "living" })] });

const knobOverride = {
  kind: "override",
  target: 22,
  rule: "timer",
  endsAt: Date.UTC(2026, 11, 17, 17),
  origin: { source: "valve", valveId: KNOB },
  since: Date.UTC(2026, 11, 17, 11),
} as const;

describe("room-line", () => {
  describe("roomLine", () => {
    describe("With an override set on the valve knob until 18:00", () => {
      it('gives badge override, origin "set on the valve knob", next "until 18:00"', () => {
        const room = roomView({ valveIds: [KNOB], thermostat: knobOverride, heating: true });
        const line = roomLine(room, state, "en", NOW);
        expect(line.badge).toBe("override");
        expect(line.origin).toBe(en["panel.line.origin.valve"]);
        expect(line.origin).toBe("set on the valve knob");
        expect(line.next).toBe("until 18:00");
      });
    });

    describe("With an open window and an override", () => {
      it("gives badge window", () => {
        const room = roomView({
          valveIds: [KNOB],
          thermostat: knobOverride,
          window: {
            state: "open",
            triggers: ["contact"],
            openContacts: ["ha:binary_sensor.living_window"],
            since: Date.UTC(2026, 11, 17, 11, 50),
            holdsValves: true,
            notes: [],
          },
        });
        expect(roomLine(room, state, "en", NOW).badge).toBe("window");
      });
    });

    describe("With the room's worst problem at error", () => {
      it("gives badge problem", () => {
        const room = roomView({ valveIds: [KNOB], hasProblem: true, heating: true });
        const withProblems = stateView({
          ...state,
          problems: [
            problemView({ severity: "warning", kind: "valve_battery_low" }),
            problemView({ severity: "error", subject: { kind: "valve", id: KNOB } }),
          ],
        });
        expect(roomLine(room, withProblems, "en", NOW).badge).toBe("problem");
      });
    });

    const T = (celsius: number): string => formatTemperature(celsius, "en");

    describe("Valve heating", () => {
      it("badge is heating", () => {
        const room = roomView({ currentTemperature: 20.4, target: 20, heating: true });
        expect(roomLine(room, state, "en", NOW).badge).toBe("heating");
      });
    });

    describe("Not heating, both temperatures known, room at most 0.5 °C under target", () => {
      it("badge is at_target", () => {
        for (const current of [19.5, 20.6 - 0.5, 20]) {
          const target = current === 20.6 - 0.5 ? 20.6 : 20;
          const room = roomView({ currentTemperature: current, target, heating: false });
          expect(roomLine(room, state, "en", NOW).badge, String(current)).toBe("at_target");
        }
      });
      it("gives the schedule's next change", () => {
        const room = roomView({
          currentTemperature: 20.1,
          target: 20,
          heating: false,
          nextChangeAt: Date.UTC(2026, 11, 17, 22),
          nextTarget: 17,
        });
        expect(roomLine(room, state, "en", NOW).next).toBe(
          en["panel.line.next_change"].replace("{target}", T(17)).replace("{at}", "23:00"),
        );
      });
    });

    describe("Room warmer than its target", () => {
      it("badge is at_target", () => {
        const room = roomView({ currentTemperature: 24, target: 20, heating: false });
        expect(roomLine(room, state, "en", NOW).badge).toBe("at_target");
      });
    });

    describe("Room more than 0.5 °C under target, heating false or not known", () => {
      it("badge is below_target", () => {
        const cold = { currentTemperature: 19.4, target: 20 };
        const idle = roomView({ ...cold, heating: false });
        expect(roomLine(idle, state, "en", NOW).badge).toBe("below_target");
        expect(roomLine(roomView(cold), state, "en", NOW).badge).toBe("below_target");
      });
    });

    describe("Temperature or target missing", () => {
      it("badge is no_reading", () => {
        const blind = roomView({ target: 20 });
        const aimless = roomView({ currentTemperature: 20 });
        expect(roomLine(blind, state, "en", NOW).badge).toBe("no_reading");
        expect(roomLine(aimless, state, "en", NOW).badge).toBe("no_reading");
      });
    });

    describe("With the room's state not known", () => {
      it("names no target and no next change (only the schedule's are known)", () => {
        const known = roomView({
          currentTemperature: 20,
          target: 20,
          nextChangeAt: Date.UTC(2026, 11, 17, 22),
          nextTarget: 17,
        });
        const unknown = Object.fromEntries(
          Object.entries(known).filter(([key]) => key !== "thermostat"),
        ) as RoomView;
        const line = roomLine(unknown, state, "en", NOW);
        expect(line.badge).toBe("no_reading");
        expect(line.target).toBeUndefined();
        expect(line.next).toBeUndefined();
      });
    });

    const nextChange = { nextChangeAt: Date.UTC(2026, 11, 17, 22), nextTarget: 17 } as const;
    /** Made before noon; the holds below began at 12:30 or, for `earlier`, before it. */
    const override = {
      kind: "override",
      target: 23,
      rule: "timer",
      endsAt: Date.UTC(2026, 11, 17, 17),
      origin: { source: "api" },
      since: Date.UTC(2026, 11, 17, 11),
    } as const;

    describe("House Away or Vacation holds the room", () => {
      const held = (mode: "away" | "vacation") =>
        roomView({
          currentTemperature: 16.5,
          target: 20,
          ...nextChange,
          house: houseHoldView({ mode, celsius: 16, holdsValves: mode === "away" }),
        });
      it("badge names the mode", () => {
        expect(roomLine(held("away"), state, "en", NOW).badge).toBe("away");
        expect(roomLine(held("vacation"), state, "en", NOW).badge).toBe("vacation");
      });
      it("target is the hold's celsius", () => {
        expect(roomLine(held("away"), state, "en", NOW).target).toBe(16);
        expect(roomLine(held("vacation"), state, "en", NOW).target).toBe(16);
      });
      it("no next change", () => {
        expect(roomLine(held("away"), state, "en", NOW).next).toBeUndefined();
      });
    });

    const summer = {
      state: "held",
      reason: "season_off",
      season: "summer",
      since: 0,
      holdsValves: true,
    } as const;

    describe("Season holds the room", () => {
      const held = (over: Partial<RoomView> = {}) =>
        roomView({ target: 20, ...nextChange, season: summer, ...over });
      it("badge is season_off", () => {
        const line = roomLine(held(), state, "en", NOW);
        expect(line.badge).toBe("season_off");
        expect(line.text).toBe(en["room.season.held"].replace("{prefix}", en["season.summer"]));
      });
      it("target only when the season-off setting is a plain temperature", () => {
        const settings = { action: "frost_heat", manualChange: "ignore" } as const;
        const plain = held({
          seasonOffSettings: { ...settings, target: { kind: "celsius", celsius: 8 } },
        });
        const preset = held({
          seasonOffSettings: { ...settings, target: { kind: "preset", preset: "frost" } },
        });
        const off = held({
          seasonOffSettings: {
            ...settings,
            action: "off",
            target: { kind: "celsius", celsius: 8 },
          },
        });
        expect(roomLine(plain, state, "en", NOW).target).toBe(8);
        expect(roomLine(preset, state, "en", NOW).target).toBeUndefined();
        expect(roomLine(off, state, "en", NOW).target).toBeUndefined();
      });
      it("no next change", () => {
        expect(roomLine(held(), state, "en", NOW).next).toBeUndefined();
      });
    });

    const openWindow = {
      state: "open",
      triggers: ["contact"],
      openContacts: ["ha:binary_sensor.living_window"],
      since: Date.UTC(2026, 11, 17, 11, 50),
      holdsValves: true,
      notes: [],
    } as const;

    describe("Window limit reached or change dropped while the window holds the valves", () => {
      it("badge is window, text says which state", () => {
        const room = (windowState: "limit_reached" | "dropped") =>
          roomView({
            target: 20,
            window: { ...openWindow, state: windowState },
            windowSettings: windowSettingsView({ afterLimit: "stay" }),
          });
        const limit = roomLine(room("limit_reached"), state, "en", NOW);
        expect(limit.badge).toBe("window");
        expect(limit.text).toBe(en["room.window.stay"].replace("{limit}", "1 h"));
        const dropped = roomLine(room("dropped"), state, "en", NOW);
        expect(dropped.badge).toBe("window");
        expect(dropped.text).toBe(en["room.window.dropped"]);
      });
      it("target only when the window setting is a plain temperature", () => {
        const room = (celsius: boolean) =>
          roomView({
            target: 20,
            window: openWindow,
            windowSettings: windowSettingsView(
              celsius ? { target: { kind: "celsius", celsius: 7 } } : {},
            ),
          });
        expect(roomLine(room(true), state, "en", NOW).target).toBe(7);
        expect(roomLine(room(false), state, "en", NOW).target).toBeUndefined();
      });
    });

    describe("Window past its limit with heating resumed", () => {
      it("the room shows its own state", () => {
        const room = roomView({
          currentTemperature: 20,
          target: 20,
          window: { ...openWindow, state: "limit_reached", holdsValves: false },
        });
        expect(roomLine(room, state, "en", NOW).badge).toBe("at_target");
      });
    });

    describe("Window suspended", () => {
      it("the room shows its own state", () => {
        const room = roomView({
          thermostat: override,
          target: 23,
          window: { ...openWindow, state: "suspended", holdsValves: false },
        });
        const line = roomLine(room, state, "en", NOW);
        expect(line.badge).toBe("override");
        expect(line.target).toBe(23);
      });
    });

    describe('Override saved while a hold with "is put back" holds the room', () => {
      const since = Date.UTC(2026, 11, 17, 10);
      const rooms: Readonly<Record<"away" | "vacation" | "season_off" | "window", RoomView>> = {
        away: roomView({
          thermostat: override,
          target: 23,
          houseModeChange: "ignore",
          house: houseHoldView({ state: "ignored", since, celsius: 16 }),
        }),
        vacation: roomView({
          thermostat: override,
          target: 23,
          houseModeChange: "ignore",
          house: houseHoldView({
            state: "ignored",
            mode: "vacation",
            since,
            celsius: 16,
            holdsValves: false,
          }),
        }),
        season_off: roomView({
          thermostat: override,
          target: 23,
          season: { ...summer, state: "ignored", since },
        }),
        window: roomView({
          thermostat: override,
          target: 23,
          window: openWindow,
          windowSettings: windowSettingsView({ manualChange: "ignore" }),
        }),
      };
      it("badge is the hold's, not override", () => {
        for (const [badge, room] of Object.entries(rooms)) {
          expect(roomLine(room, state, "en", NOW).badge).toBe(badge);
        }
      });
      it("text names the saved target and what holds the room now", () => {
        const waits = en["panel.line.waits"].replace("{target}", T(23));
        const now = {
          away: `${en["house.mode.away"]}: ${T(16)}`,
          vacation: `${en["house.mode.vacation"]}: ${T(16)}`,
          season_off: en["room.season.held"].replace("{prefix}", en["season.summer"]),
          window: en["room.window.open"].replace("{since}", "12:50"),
        };
        for (const key of ["away", "vacation", "season_off", "window"] as const) {
          expect(roomLine(rooms[key], state, "en", NOW).text).toBe(`${now[key]}. ${waits}`);
        }
      });
      it("next is the saved change's own end, which runs on", () => {
        expect(roomLine(rooms.away, state, "en", NOW).next).toBe(
          en["panel.line.saved_until"].replace("{until}", "until 18:00"),
        );
      });
    });

    describe("Override that heats through a hold (resumed)", () => {
      it("badge is override, target is the override's", () => {
        const since = Date.UTC(2026, 11, 17, 10);
        const resumed = { thermostat: override, target: 23, currentTemperature: 20 } as const;
        const rooms = [
          roomView({ ...resumed, house: houseHoldView({ state: "resumed", since }) }),
          roomView({ ...resumed, season: { ...summer, state: "resumed", since } }),
        ];
        for (const room of rooms) {
          const line = roomLine(room, state, "en", NOW);
          expect(line.badge).toBe("override");
          expect(line.target).toBe(23);
        }
      });
    });

    describe("Room turned off under a season or house hold", () => {
      it("badge is off, no target", () => {
        const room = roomView({
          thermostat: { kind: "off", rule: "manual", since: 0 },
          season: summer,
          house: houseHoldView(),
        });
        const line = roomLine(room, state, "en", NOW);
        expect(line.badge).toBe("off");
        expect(line.target).toBeUndefined();
      });
    });

    describe("Room not managed", () => {
      it("badge is not_managed, not off", () => {
        const line = roomLine(roomView({ managed: false, target: 20 }), state, "en", NOW);
        expect(line.badge).toBe("not_managed");
        expect(line.target).toBeUndefined();
      });
    });
  });

  describe("waitingNote", () => {
    describe("The change would wait under the hold in force", () => {
      it("names the hold", () => {
        const room = roomView({ house: houseHoldView(), houseModeChange: "ignore" });
        const note = waitingNote(room, state, "en", NOW);
        expect(note).toContain(en["house.mode.away"]);
        expect(note).toContain(formatTemperature(16, "en"));
        expect(note).toContain(en["panel.quick.waits.end"]);
      });
    });
    describe("The hold lets a new change through", () => {
      it("is undefined", () => {
        const room = roomView({ house: houseHoldView(), houseModeChange: "resume_heating" });
        expect(waitingNote(room, state, "en", NOW)).toBeUndefined();
      });
    });
    describe("No hold in force", () => {
      it("is undefined", () => {
        expect(
          waitingNote(roomView({ houseModeChange: "ignore" }), state, "en", NOW),
        ).toBeUndefined();
      });
    });
  });
});

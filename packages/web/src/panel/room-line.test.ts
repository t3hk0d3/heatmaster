import type { HouseView, OverrideRequest, RoomView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import {
  houseHoldView,
  houseView,
  problemView,
  roomView,
  scheduleView,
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

/** An open window with "is put back": a temperature saved now waits for it. */
const underWindow = roomView({
  window: {
    state: "open",
    triggers: ["contact"],
    openContacts: ["ha:binary_sensor.living_window"],
    since: Date.UTC(2026, 11, 17, 11, 50),
    holdsValves: true,
    notes: [],
  },
  windowSettings: windowSettingsView({ manualChange: "ignore" }),
});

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

    describe("With a planned vacation that brings the next change", () => {
      const from = Date.UTC(2026, 11, 17, 22);
      const planned = { from, until: Date.UTC(2026, 11, 27, 22) };
      const room = { currentTemperature: 20, target: 20, nextChangeAt: from, nextTarget: 8 };
      const next = (over: Partial<RoomView> = {}, house: Partial<HouseView> = { planned }) =>
        roomLine(
          roomView({ ...room, ...over }),
          stateView({
            houseMode: houseView(house),
            schedules: [
              scheduleView(),
              scheduleView({
                id: "loft",
                document: {
                  ...scheduleView().document,
                  id: "loft",
                  house_modes: { vacation: "ignore" },
                },
              }),
            ],
          }),
          "en",
          NOW,
        ).next;
      const change = en["panel.line.next_change"]
        .replace("{target}", T(8))
        .replace("{at}", "23:00");
      it("names the vacation", () => {
        expect(next()).toBe(en["panel.line.next_vacation"].replace("{change}", change));
      });
      it("does not for a change at another time, and for a room or schedule that ignores it", () => {
        expect(next({}, { planned: { ...planned, from: from + 60_000 } })).toBe(change);
        expect(next({}, {})).toBe(change);
        expect(next({ houseModes: "ignore" })).toBe(change);
        expect(next({ scheduleId: "loft" })).toBe(change);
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

    describe("a Vacation's end", () => {
      const DAY = 24 * 60 * 60 * 1000;
      const room = roomView({ house: houseHoldView({ mode: "vacation", celsius: 7 }) });
      const event = { title: "Vacation in Rome", from: NOW - 2 * DAY, until: NOW + DAY };
      const textOf = (house: Partial<HouseView>) => {
        const houseMode = houseView({ mode: "vacation", reason: "planned", ...house });
        return roomLine(room, { ...state, houseMode }, "en", NOW).text;
      };
      describe("With a range or an event past its end", () => {
        const until = NOW - 1000;
        it("says “until someone comes home”, never a date that is over", () => {
          const vacationEnd = "arrival";
          const planned = { from: NOW - DAY, until };
          expect(textOf({ vacationEnd, planned })).toBe(
            `Vacation until someone comes home: ${T(7)}`,
          );
          const calendar = { ...event, until, startedAt: NOW - DAY };
          expect(textOf({ vacationEnd, calendar })).toBe(
            `Vacation until someone comes home: ${T(7)}`,
          );
        });
        it("names no end when it is just about to be dropped", () => {
          const planned = { from: NOW - DAY, until };
          expect(textOf({ vacationEnd: "date", planned })).toBe(`Vacation: ${T(7)}`);
        });
      });
      describe("With an event before its end", () => {
        it("names the event's end", () => {
          const calendar = { ...event, startedAt: NOW - DAY };
          expect(textOf({ calendar })).toBe(`Vacation until 18 Dec 13:00: ${T(7)}`);
        });
        it("does not name a range by hand that is still to come", () => {
          const calendar = { ...event, startedAt: NOW - DAY };
          const planned = { from: NOW + 5 * DAY, until: NOW + 9 * DAY };
          expect(textOf({ calendar, planned })).toBe(`Vacation until 18 Dec 13:00: ${T(7)}`);
        });
      });
      describe("With a range before its end, and an event that waits for an empty house", () => {
        it("names the range's end", () => {
          const planned = { from: NOW - DAY, until: NOW + 60 * 60 * 1000 };
          expect(textOf({ calendar: event, planned })).toBe(`Vacation until 14:00: ${T(7)}`);
        });
      });
    });

    describe("Vacation override that heats", () => {
      const since = Date.UTC(2026, 11, 17, 10);
      const vacation = (over: Partial<RoomView>, start: number) =>
        roomView({
          thermostat: override,
          target: 23,
          // `ignored`: a dropped change settles, which says nothing of the override.
          house: houseHoldView({
            state: "ignored",
            mode: "vacation",
            since: start,
            holdsValves: false,
          }),
          ...over,
        });
      it("made before the hold: badge is override", () => {
        const room = vacation({ houseModeChange: "ignore" }, override.since + 1);
        expect(roomLine(room, state, "en", NOW).badge).toBe("override");
      });
      it('under "heats until its end": badge is override', () => {
        const room = vacation({ houseModeChange: "resume_heating" }, since);
        expect(roomLine(room, state, "en", NOW).badge).toBe("override");
      });
    });

    describe("Change dropped under a season or house hold", () => {
      it("text says that it was dropped", () => {
        const season = roomView({ season: { ...summer, state: "ignored" } });
        expect(roomLine(season, state, "en", NOW).text).toBe(
          en["room.season.ignored"].replace("{prefix}", en["season.summer"]),
        );
        const house = roomView({ house: houseHoldView({ state: "ignored" }) });
        expect(roomLine(house, state, "en", NOW).text).toBe(
          en["room.house.ignored"].replace("{prefix}", en["house.mode.away"]),
        );
      });
    });

    describe("Room turned off with an open window", () => {
      it("text says both", () => {
        const room = roomView({
          thermostat: { kind: "off", rule: "manual", since: 0 },
          window: { ...openWindow, holdsValves: false },
        });
        const line = roomLine(room, state, "en", NOW);
        expect(line.badge).toBe("window");
        expect(line.text).toContain(`. ${en["panel.line.off"]}`);
      });
    });

    describe("Some of the room's settings not on its valves", () => {
      it("says so, waiting for the valve or not holding", () => {
        for (const sync of ["pending", "not_holding"] as const) {
          expect(roomLine(roomView({ sync }), state, "en", NOW).delivery).toBe(
            en["panel.line.not_on_valve"],
          );
        }
      });
      it("not for a room Heatmaster does not manage", () => {
        const room = roomView({ managed: false, sync: "pending" });
        expect(roomLine(room, state, "en", NOW).delivery).toBeUndefined();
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
    const underSeason = roomView({
      season: {
        state: "held",
        reason: "season_off",
        season: "summer",
        since: 0,
        holdsValves: true,
      },
      seasonOffSettings: {
        action: "frost_heat",
        target: { kind: "preset", preset: "frost" },
        manualChange: "ignore",
      },
    });
    describe("The change would wait under the hold in force", () => {
      it("names the hold", () => {
        const room = roomView({ house: houseHoldView(), houseModeChange: "ignore" });
        const note = waitingNote(room, state, "en", NOW, undefined);
        expect(note).toContain(en["house.mode.away"]);
        expect(note).toContain(formatTemperature(16, "en"));
        expect(note).toContain(en["panel.quick.waits.end"]);
      });
      it("names an open window", () => {
        const note = waitingNote(underWindow, state, "en", NOW, undefined);
        expect(note).toContain(en["panel.quick.waits.window"]);
        expect(note).toContain(en["panel.quick.waits.end"]);
      });
      it("names the season", () => {
        const note = waitingNote(underSeason, state, "en", NOW, undefined);
        expect(note).toContain(
          en["panel.quick.waits.season"].replace("{prefix}", en["season.summer"]),
        );
        expect(note).toContain(en["panel.quick.waits.end"]);
      });
    });

    describe("An earlier override heats through the hold", () => {
      const heating = { thermostat: knobOverride, target: 22 } as const;
      const earlier = en["panel.quick.waits.earlier"].replace(
        "{target}",
        formatTemperature(22, "en"),
      );
      it("house mode: says that saving replaces it, and what the room is held at until then", () => {
        const room = roomView({
          ...heating,
          house: houseHoldView({ state: "resumed", holdsValves: false }),
          houseModeChange: "ignore",
        });
        expect(waitingNote(room, state, "en", NOW, undefined)).toBe(
          `${earlier} A temperature you save replaces the earlier change and waits until Away ends; ` +
            `until then the room is held at ${formatTemperature(16, "en")}. ` +
            en["panel.quick.waits.never"],
        );
      });
      it("the season: names a temperature only when the setting is a plain one", () => {
        const room = (celsius: boolean) =>
          roomView({
            ...heating,
            season: { ...underSeason.season, state: "resumed", holdsValves: false },
            seasonOffSettings: {
              action: "frost_heat",
              manualChange: "ignore",
              target: celsius
                ? { kind: "celsius", celsius: 8 }
                : { kind: "preset", preset: "frost" },
            },
          } as RoomView);
        const plain = waitingNote(room(true), state, "en", NOW, undefined);
        expect(plain).toContain(earlier);
        expect(plain).toContain(`the room is held at ${formatTemperature(8, "en")}`);
        expect(plain).toContain(en["season.summer"]);
        expect(waitingNote(room(false), state, "en", NOW, undefined)).toContain(
          en["panel.quick.waits.meanwhile_low"],
        );
      });
    });

    describe("Another layer than the one the change waits for is in force", () => {
      const away = { house: houseHoldView(), houseModeChange: "ignore" } as const;
      const later = (until: string) =>
        en["panel.quick.waits.later"].replace("{until}", until).split("{meanwhile}")[0];
      it("an open window that lets the change through: Away is not said to hold now", () => {
        const room = roomView({
          ...away,
          window: underWindow.window,
          windowSettings: windowSettingsView({ manualChange: "resume_heating" }),
        } as RoomView);
        const note = waitingNote(room, state, "en", NOW, undefined);
        expect(note).toContain(later("Away ends"));
        expect(note).not.toMatch(/ now/);
      });
      it("a room turned off: nor is it", () => {
        const room = roomView({ ...away, thermostat: { kind: "off", rule: "manual", since: 0 } });
        const note = waitingNote(room, state, "en", NOW, undefined);
        expect(note).toContain(later("Away ends"));
        expect(note).not.toMatch(/ now/);
      });
      it("a room turned off with a window past its limit or a dropped change: the window", () => {
        for (const windowState of ["limit_reached", "dropped"] as const) {
          const room = roomView({
            ...away,
            thermostat: { kind: "off", rule: "manual", since: 0 },
            window: { ...underWindow.window, state: windowState, holdsValves: false },
            windowSettings: windowSettingsView({ manualChange: "ignore", afterLimit: "stay" }),
          } as RoomView);
          expect(waitingNote(room, state, "en", NOW, undefined)).toContain(
            later(en["panel.quick.waits.until_window"]),
          );
        }
      });
      it("a room turned off with a window past a limit that resumes heating: not the window", () => {
        const room = roomView({
          thermostat: { kind: "off", rule: "manual", since: 0 },
          window: { ...underWindow.window, state: "limit_reached", holdsValves: false },
          windowSettings: windowSettingsView({ manualChange: "ignore", afterLimit: "heat" }),
        } as RoomView);
        expect(waitingNote(room, state, "en", NOW, undefined)).toBeUndefined();
      });
    });

    describe("The hold lets a new change through", () => {
      it("is undefined", () => {
        const room = roomView({ house: houseHoldView(), houseModeChange: "resume_heating" });
        expect(waitingNote(room, state, "en", NOW, undefined)).toBeUndefined();
      });
    });
    describe("No hold in force", () => {
      it("is undefined", () => {
        expect(
          waitingNote(roomView({ houseModeChange: "ignore" }), state, "en", NOW, undefined),
        ).toBeUndefined();
      });
    });
  });

  describe("a room that is off, with a window", () => {
    /** The room is off, and the window has just dropped a change; its limit is an hour. */
    const off = (since: number, settings: Partial<RoomView["windowSettings"]> = {}) =>
      roomView({
        thermostat: { kind: "off", rule: "manual", since: 0 },
        window: { ...underWindow.window, state: "dropped", since, holdsValves: false },
        windowSettings: windowSettingsView({ manualChange: "ignore", ...settings }),
      } as RoomView);
    const HOUR_MS = 60 * 60 * 1000;

    describe("With the window's limit passed and heating to go on after it", () => {
      it("does not say that a change waits for the window", () => {
        for (const since of [NOW - HOUR_MS, NOW - 2 * HOUR_MS]) {
          expect(waitingNote(off(since), state, "en", NOW, undefined)).toBeUndefined();
        }
      });
    });
    describe("With the limit not passed yet, none set, or the room kept cold after it", () => {
      it("says that a change waits for the window", () => {
        for (const room of [
          off(NOW - HOUR_MS + 1),
          off(NOW - 2 * HOUR_MS, { limitMs: null }),
          off(NOW - 2 * HOUR_MS, { afterLimit: "stay" }),
        ]) {
          expect(waitingNote(room, state, "en", NOW, undefined)).toContain(
            en["panel.quick.waits.until_window"],
          );
        }
      });
    });
  });

  describe("the note of the quick change", () => {
    const HOUR_MS = 60 * 60 * 1000;
    const MADE = NOW - HOUR_MS;
    const CHANGE = NOW + 4 * HOUR_MS;
    const REPLACES = "replaces the earlier change";
    /** Some fields of a view; undefined leaves one out. */
    type Some<T> = { readonly [K in keyof T]?: T[K] | undefined };
    type Override = Some<NonNullable<RoomView["thermostat"]>>;
    /** An override of 22 °C made before Away, which heats through it; a new change would wait. */
    const heating = (override: Override, over: Some<RoomView> = {}) =>
      roomView({
        thermostat: {
          kind: "override",
          target: 22,
          rule: "next_change",
          endsAt: CHANGE,
          since: MADE,
          ...override,
        },
        nextChangeAt: CHANGE,
        nextChangeEndAt: CHANGE,
        house: houseHoldView({ state: "resumed", holdsValves: false, since: MADE + 1 }),
        houseModeChange: "ignore",
        ...over,
      } as RoomView);
    const untilRequest = (at: number): OverrideRequest => ({
      target: 22,
      end: { rule: "timer", until: new Date(at).toISOString() },
    });
    const manual = heating({ rule: "manual", endsAt: undefined });
    const untilCancel: OverrideRequest = { target: 22, end: { rule: "manual" } };
    const nextChange: OverrideRequest = { target: 22, end: { rule: "next_change" } };
    const note = (room: RoomView, request: OverrideRequest | undefined) =>
      waitingNote(room, state, "en", NOW, request);

    describe("With the same temperature and end as the override in force", () => {
      it("does not say that Save replaces it", () => {
        expect(note(heating({}), nextChange)).toBeUndefined();
        expect(note(heating({ rule: "timer" }), untilRequest(CHANGE))).toBeUndefined();
        expect(note(manual, untilCancel)).toBeUndefined();
      });
    });
    describe("With a mode it waits for under an open window", () => {
      const room = heating(
        {},
        {
          house: houseHoldView({ state: "ignored", holdsValves: false, since: MADE - 1 }),
          window: underWindow.window,
          windowSettings: windowSettingsView({ manualChange: "resume_heating" }),
        },
      );
      it("says that the same change waits, not that Save replaces it", () => {
        expect(note(room, nextChange)).toContain("A temperature you save waits until Away ends");
      });
      it("says of another temperature that Save replaces it", () => {
        expect(note(room, { ...nextChange, target: 21 })).toContain(REPLACES);
      });
    });
    describe("With the next change less than 10 minutes away", () => {
      // The core then ends a new one at the change after it; the state can be from before that.
      const minutes = (n: number): RoomView => {
        const at = NOW + n * 60 * 1000;
        return heating({ endsAt: at }, { nextChangeAt: at, nextChangeEndAt: at });
      };
      it("says that Save replaces it: the end moves on", () => {
        expect(note(minutes(9), nextChange)).toContain(REPLACES);
        expect(note(minutes(10), nextChange)).toContain(REPLACES);
      });
      it("does not say so up to then", () => {
        expect(note(minutes(11), nextChange)).toBeUndefined();
      });
    });
    describe("With a limit of the room between two steps", () => {
      it("compares the temperature as the core rounds it", () => {
        const room = heating({ target: 16.5 }, { minTemp: 16.3 });
        expect(note(room, { ...nextChange, target: 16.3 })).toBeUndefined();
      });
    });
    describe("With the preset in force", () => {
      const presetTargets = { comfort: 22, eco: 17, frost: 7, boost: 24 };
      const boost = heating(
        { preset: "boost", target: 24, rule: "timer", endsAt: NOW + 1 },
        { presetTargets },
      );
      const comfort = heating({ preset: "comfort" }, { presetTargets });
      it("without an end picked: does not say that Save replaces it, whenever it ends", () => {
        expect(note(boost, { preset: "boost" })).toBeUndefined();
        expect(note(comfort, { preset: "comfort" })).toBeUndefined();
      });
      it("with another end, end rule or temperature, or its temperature alone: says so", () => {
        const { end } = untilRequest(CHANGE);
        expect(note(boost, { preset: "boost", end } as OverrideRequest)).toContain(REPLACES);
        const timer = { ...comfort, overrideEnd: "timer" } as const;
        expect(note(timer, { preset: "comfort" })).toContain(REPLACES);
        const warmer = { ...comfort, presetTargets: { ...presetTargets, comfort: 23 } };
        expect(note(warmer, { preset: "comfort" })).toContain(REPLACES);
        expect(note(comfort, nextChange)).toContain(REPLACES);
      });
    });
    describe("With another temperature or end", () => {
      it("says that Save replaces it", () => {
        expect(note(heating({}), { ...nextChange, target: 21.5 })).toContain(REPLACES);
        expect(note(heating({}), untilCancel)).toContain(REPLACES);
        expect(note(heating({}), untilRequest(CHANGE))).toContain(REPLACES);
        expect(note(heating({ rule: "timer" }), untilRequest(CHANGE - 1))).toContain(REPLACES);
        expect(note(heating({ endsAt: CHANGE - HOUR_MS }), nextChange)).toContain(REPLACES);
        expect(note(heating({}), undefined)).toContain(REPLACES);
      });
    });
    describe("With an end that counts from now", () => {
      it("says that Save replaces it: the end moves on", () => {
        const hours: OverrideRequest = {
          target: 22,
          end: { rule: "timer", durationMs: CHANGE - NOW },
        };
        expect(note(heating({ rule: "timer" }), hours)).toContain(REPLACES);
        // Cut to the longest override: the state may still name the end of that very change.
        const cap = { overrideMaxMs: 2 * HOUR_MS, nextChangeEndAt: MADE + 2 * HOUR_MS };
        const cut = { endsAt: MADE + 2 * HOUR_MS };
        expect(note(heating(cut, cap), nextChange)).toContain(REPLACES);
        expect(note(heating({ ...cut, rule: "manual" }, cap), untilCancel)).toContain(REPLACES);
        // No next change: the core ends it after the room's duration.
        expect(note(heating({}, { nextChangeAt: undefined }), nextChange)).toContain(REPLACES);
      });
    });
    describe("With a longest override that does not cut the end", () => {
      it("does not say that Save replaces it", () => {
        const cap = { overrideMaxMs: 24 * HOUR_MS };
        expect(note(heating({}, cap), nextChange)).toBeUndefined();
        expect(note(heating({ rule: "timer" }, cap), untilRequest(CHANGE))).toBeUndefined();
      });
    });
  });
});

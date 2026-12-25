import type { HouseView, RawSchedule, RoomView, StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import {
  houseHoldView,
  houseView,
  roomView,
  scheduleView,
  stateView,
} from "../../test/builders.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import { effectText, modeEffect, pickedEffect, plannedEffect } from "./mode-effect.ts";

const t = translator("en");
const ru = translator("ru");
const NOW = Date.UTC(2026, 11, 17, 12);
const HOUR = 60 * 60 * 1000;
const PRESETS = { comfort: 20, eco: 17, frost: 7, boost: 23 };
const EMPTY = { occupied: false, at: NOW };
const FULL = { occupied: true, at: NOW };

const room = (roomId: string, over: Partial<RoomView> = {}): RoomView =>
  roomView({
    roomId,
    name: roomId,
    scheduleId: "home",
    houseModes: "follow",
    presets: PRESETS,
    ...over,
  });

const schedule = (id: string, house_modes?: RawSchedule["house_modes"]) => {
  const { document } = scheduleView({ id });
  return scheduleView({
    id,
    document: { ...document, ...(house_modes === undefined ? {} : { house_modes }) },
  });
};

/** A house with Away at 17° (Eco) and Vacation at 8°, and rooms on the plain schedule. */
const house = (rooms: readonly RoomView[], over: Partial<StateView> = {}): StateView =>
  stateView({
    rooms,
    schedules: [schedule("home")],
    seasonsAndModes: {
      seasons: {},
      season_off: {},
      house_modes: { away: { target: "eco" }, vacation: { target: 8 } },
    } as unknown as StateView["seasonsAndModes"] & object,
    ...over,
  });

describe("mode-effect", () => {
  describe("modeEffect", () => {
    describe("With every room on a schedule that follows the house", () => {
      it("gives the house's temperature for all rooms", () => {
        const state = house([room("a"), room("b")]);
        expect(modeEffect("vacation", state, FULL)).toEqual({ min: 8, max: 8, all: true });
      });
      it("takes a preset's temperature from the room, which may have its own", () => {
        const warmer = room("b", { presets: { ...PRESETS, eco: 18 } });
        const state = house([room("a"), warmer]);
        expect(modeEffect("away", state, FULL)).toEqual({ min: 17, max: 18, all: true });
      });
    });

    describe("With a schedule that has its own temperature", () => {
      it("gives the range", () => {
        const schedules = [schedule("home"), schedule("kids", { vacation: 16 })];
        const state = house([room("a"), room("b", { scheduleId: "kids" })], { schedules });
        expect(modeEffect("vacation", state, FULL)).toEqual({ min: 8, max: 16, all: true });
      });
    });

    describe("With a room that the mode does not change", () => {
      const others: readonly (readonly [string, Partial<RoomView>])[] = [
        ["that ignores the house modes", { houseModes: "ignore" }],
        ["that is not managed", { managed: false }],
        ["that is off", { thermostat: { kind: "off" } }],
        [
          "with a change until it is cancelled",
          { thermostat: { kind: "override", target: 22, rule: "manual" } },
        ],
        [
          "that the season holds",
          {
            season: {
              state: "held",
              reason: "season_off",
              season: "summer",
              since: 0,
              holdsValves: true,
            },
          },
        ],
        ["on a schedule that is not known", { scheduleId: "gone" }],
      ];
      it.each(others)("does not speak of all rooms: one %s", (_, over) => {
        const state = house([room("a"), room("b", over)]);
        expect(modeEffect("vacation", state, FULL)).toEqual({ min: 8, max: 8, all: false });
      });
      it("counts one whose change is over by then", () => {
        const thermostat = { kind: "override", target: 22, endsAt: NOW + HOUR } as const;
        const state = house([room("a", { thermostat })]);
        expect(modeEffect("vacation", state, FULL)).toBeUndefined();
        expect(modeEffect("vacation", state, { ...FULL, at: NOW + HOUR })?.all).toBe(true);
      });
    });

    describe("With a schedule that leaves Vacation out", () => {
      const schedules = [schedule("home"), schedule("work", { vacation: "ignore" })];
      const state = house([room("a"), room("b", { scheduleId: "work" })], { schedules });
      it("gives its rooms nothing while somebody is home", () => {
        expect(modeEffect("vacation", state, FULL)).toEqual({ min: 8, max: 8, all: false });
      });
      it("gives them Away in an empty house", () => {
        expect(modeEffect("vacation", state, EMPTY)).toEqual({ min: 8, max: 17, all: true });
      });
    });

    describe("With a temperature that is not known", () => {
      it("gives nothing, rather than what holds for the other rooms", () => {
        const unresolved = roomView({ roomId: "b", scheduleId: "home", houseModes: "follow" });
        expect(modeEffect("away", house([room("a"), unresolved]), FULL)).toBeUndefined();
      });
      it("gives nothing without the settings", () => {
        const state = stateView({ rooms: [room("a")], schedules: [schedule("home")] });
        expect(modeEffect("vacation", state, FULL)).toBeUndefined();
      });
    });

    describe("With no room that follows", () => {
      it("gives nothing", () => {
        const state = house([room("a", { houseModes: "ignore" })]);
        expect(modeEffect("vacation", state, FULL)).toBeUndefined();
      });
    });
  });

  describe("effectText", () => {
    it("names one temperature", () => {
      expect(effectText({ min: 8, max: 8, all: true }, "en")).toBe("8 °C");
    });
    it("names two as a range, with the language's decimals", () => {
      expect(effectText({ min: 7.5, max: 16, all: true }, "ru")).toBe("7,5–16 °C");
    });
  });

  describe("pickedEffect", () => {
    const say = (state: StateView, mode: "home" | "vacation" = "home") =>
      pickedEffect("vacation", state, houseView({ mode }), { language: "en", nowMs: NOW }, t);
    it("says where all rooms go", () => {
      expect(say(house([room("a")]))).toBe("All rooms go to 8 °C now.");
    });
    const stays = (...names: readonly string[]) =>
      names.map((name) => room(name, { name, houseModes: "ignore" }));
    it("says how many of the rooms go there, and names the other", () => {
      expect(say(house([room("a"), room("c"), ...stays("Kids")]))).toBe(
        "2 of 3 rooms go to 8 °C now. Not: Kids.",
      );
    });
    it("speaks of one room as one", () => {
      expect(say(house([room("a"), ...stays("Kids")]))).toBe(
        "1 of 2 rooms goes to 8 °C now. Not: Kids.",
      );
    });
    it("names three of the others at most, and counts the rest", () => {
      const three = house([room("a"), room("c"), ...stays("Kids", "Bath", "Hall")]);
      expect(say(three)).toContain("Not: Kids, Bath, Hall.");
      const five = house([room("a"), room("c"), ...stays("Kids", "Bath", "Hall", "Attic", "Loo")]);
      expect(say(five)).toContain("Not: Kids, Bath, Hall and 2 more.");
    });
    it("puts no number before a Russian noun", () => {
      const state = house([room("a"), ...stays("Детская")]);
      const says = pickedEffect("vacation", state, houseView(), { language: "ru", nowMs: NOW }, ru);
      expect(says).toBe("Комнат, в которых сразу будет задано 8 °C: 1 из 2. Кроме: Детская.");
    });
    const EMPTY_HOUSE = { occupied: false } as const;
    const pick = (mode: "away" | "vacation", state: StateView, view: Partial<HouseView>) =>
      pickedEffect(mode, state, houseView(view), { language: "en", nowMs: NOW }, t);
    const leavesOut = [schedule("home"), schedule("work", { vacation: "ignore" })];
    it("counts the rooms that take Away in a Vacation of an empty house", () => {
      const rooms = [room("a"), room("b", { scheduleId: "work" })];
      const state = house(rooms, { schedules: leavesOut });
      expect(pick("vacation", state, { mode: "home", ...EMPTY_HOUSE })).toBe(
        "All rooms go to 8–17 °C now.",
      );
      expect(pick("vacation", state, { mode: "home", occupied: true })).toMatch(/8 °C/);
    });
    const inVacation = { mode: "vacation", celsius: 8, since: NOW - HOUR } as const;
    const changed = (state: "ignored" | "resumed") =>
      room("b", {
        thermostat: { kind: "override", target: 22, rule: "manual", since: NOW - HOUR / 2 },
        house: houseHoldView({ ...inVacation, state }),
        houseModeChange: state === "ignored" ? "ignore" : "resume_heating",
      });
    it("counts a room whose own change waits under the mode there is", () => {
      const state = house([room("a", { house: houseHoldView(inVacation) }), changed("ignored")]);
      expect(pick("away", state, { mode: "vacation" })).toBe("All rooms go to 17 °C now.");
    });
    it("does not count a room whose own change heats through the mode there is", () => {
      const state = house([room("a", { house: houseHoldView(inVacation) }), changed("resumed")]);
      expect(pick("away", state, { mode: "vacation" })).toBe(
        "1 of 2 rooms goes to 17 °C now. Not: b.",
      );
    });
    const inAway = houseHoldView({ mode: "away", celsius: 17, holdsValves: true });
    it("says nothing when all rooms are held at that temperature already", () => {
      const rooms = [room("a", { scheduleId: "work", house: inAway })];
      const state = house(rooms, { schedules: leavesOut });
      expect(pick("vacation", state, { mode: "away", ...EMPTY_HOUSE })).toBeUndefined();
    });
    it("speaks only of the rooms that go somewhere when others are there already", () => {
      const rooms = [
        room("a", { house: inAway }),
        room("b", { scheduleId: "work", house: inAway }),
      ];
      const state = house(rooms, { schedules: leavesOut });
      expect(pick("vacation", state, { mode: "away", ...EMPTY_HOUSE })).toBe(
        "1 of 2 rooms goes to 8 °C now. Not: b.",
      );
    });
    it("does not say that a room goes there which goes back to its schedule", () => {
      const schedules = [schedule("home"), schedule("open", { away: "ignore" })];
      const hold = { house: houseHoldView(inVacation) };
      const rooms = [room("a", hold), room("b", { scheduleId: "open", ...hold })];
      expect(pick("away", house(rooms, { schedules }), { mode: "vacation" })).toBe(
        "1 of 2 rooms goes to 17 °C now. Not: b.",
      );
    });
    it("names nothing that is not known", () => {
      expect(say(house([]))).toBeUndefined();
    });
    it("says nothing when the house is in that mode already", () => {
      const held = room("a", { house: houseHoldView({ mode: "vacation", celsius: 8 }) });
      expect(say(house([held]), "vacation")).toBeUndefined();
    });
  });

  describe("plannedEffect", () => {
    it("says to what the rooms cool from the start", () => {
      expect(plannedEffect(house([room("a")]), NOW, "en", t)).toBe(
        "From the start the rooms cool to 8 °C, even if someone is still home.",
      );
    });
    it("speaks only of the rooms that follow when others do not", () => {
      const state = house([room("a"), room("b", { houseModes: "ignore" })]);
      expect(plannedEffect(state, NOW, "en", t)).toContain(
        t("panel.house.cools_some", { celsius: "8 °C" }),
      );
    });
    it("gives no room Away, as somebody may be home at the start", () => {
      const schedules = [schedule("home"), schedule("work", { vacation: "ignore" })];
      const state = house([room("a"), room("b", { scheduleId: "work" })], { schedules });
      expect(plannedEffect(state, NOW, "en", t)).toContain(
        t("panel.house.cools_some", { celsius: "8 °C" }),
      );
    });
    it("counts a room whose change is over by the start", () => {
      const thermostat = { kind: "override", target: 22, endsAt: NOW + HOUR } as const;
      const state = house([room("a"), room("b", { thermostat })]);
      const all = t("panel.house.cools_all", { celsius: "8 °C" });
      expect(plannedEffect(state, NOW + HOUR, "en", t)).toContain(all);
      expect(plannedEffect(state, NOW, "en", t)).not.toContain(all);
    });
    it("names no temperature that is not known", () => {
      const text = plannedEffect(house([]), NOW, "en", t);
      expect(text).toContain(t("panel.house.begins"));
      expect(text).not.toContain("°C");
    });
    it("never says how many hours warming takes", () => {
      for (const { "panel.house.warming": text } of Object.values(DICTIONARIES)) {
        expect(text).not.toMatch(/\d/);
      }
    });
  });
});

import type { RawSchedule, RoomView, StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { houseHoldView, roomView, seasonView, stateView } from "../../test/builders.ts";
import { WORK } from "../../test/schedule-panel.ts";
import { inForceText } from "./schedule-now.ts";

const room = (over: Partial<RoomView> = {}): RoomView =>
  roomView({ roomId: "bath", name: "Bath", scheduleId: "work", ...over });

const say = (
  over: Partial<StateView> = {},
  seasons: RawSchedule["seasons"] = {},
  language: "en" | "ru" = "en",
) =>
  inForceText(
    { ...WORK, seasons },
    stateView({ season: seasonView({ season: "winter" }), rooms: [room()], ...over }),
    language,
  );

const seasonHold = (reason: "season_off" | "warm", season: "summer" | "autumn_spring") =>
  ({ state: "held", reason, season, since: 0, holdsValves: true }) as const;

describe("schedule-now", () => {
  describe("inForceText", () => {
    describe("With an own week for the season", () => {
      it("names that week", () => {
        const week = [{ days: "all", temperature: { "00:00": "eco" } }] as const;
        expect(say({}, { winter: week })).toBe("The Winter week is in force");
        expect(say({}, { winter: week }, "ru")).toContain("Зима");
      });
    });
    describe("With no setting for the season", () => {
      it("names the default week and the season", () => {
        expect(say()).toBe("The default week is in force (Winter)");
      });
    });
    describe("With the season off", () => {
      it("says that heating is off, with and without a hold on its rooms", () => {
        const season = seasonView({ season: "summer" });
        const text = "No week is in force: heating off in Summer";
        expect(say({ season })).toBe(text);
        expect(say({ season, rooms: [room({ season: seasonHold("season_off", "summer") })] })).toBe(
          text,
        );
      });
    });
    describe("With warm weather holding its rooms", () => {
      it("names the warm weather instead of a week", () => {
        const rooms = [room({ season: seasonHold("warm", "autumn_spring") })];
        expect(say({ season: seasonView({ season: "autumn_spring" }), rooms })).toBe(
          "No week is in force: heating off, warm outside",
        );
      });
    });
    describe("With only some of its managed rooms held", () => {
      it("names the week, and the held rooms with their hold", () => {
        const rooms = [
          room({ house: houseHoldView({ mode: "vacation" }) }),
          room({ roomId: "hall", name: "Hall", houseModes: "ignore" }),
        ];
        expect(say({ rooms })).toBe("The default week is in force (Winter) · Bath: Vacation");
      });
    });
    describe("With a room that is not managed, or on another schedule", () => {
      it("does not count it", () => {
        const rooms = [
          room({ house: houseHoldView() }),
          room({ roomId: "attic", managed: false }),
          room({ roomId: "hall", scheduleId: "home" }),
        ];
        expect(say({ rooms })).toBe("No week is in force: Away");
      });
    });
    describe("With no managed room", () => {
      it("says nothing: no week runs", () => {
        expect(say({ rooms: [room({ managed: false })] })).toBeUndefined();
      });
    });
    describe("With the season unknown", () => {
      it("says nothing", () => {
        const unknown = stateView({ rooms: [room({ house: houseHoldView() })] });
        expect(inForceText(WORK, unknown, "en")).toBeUndefined();
      });
    });
  });
});

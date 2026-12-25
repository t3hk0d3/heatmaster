import type { HouseView, RoomView, SeasonView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { houseHoldView, houseView, roomView, seasonView, stateView } from "../../test/builders.ts";
import { translator } from "../i18n.ts";
import { roomReason } from "./room-reason.ts";

const t = translator("en");
/** 13:00 in the house zone (UTC+1 in December). */
const NOW = Date.UTC(2026, 11, 17, 12);
const HOUR = 60 * 60 * 1000;

const inMode = (mode: "away" | "vacation") => roomView({ house: houseHoldView({ mode }) });
const inSeason = (reason: "season_off" | "warm"): RoomView =>
  roomView({
    season: { state: "held", reason, season: "summer", since: 0, holdsValves: true },
  });
const reasonOf = (
  room: RoomView,
  house: Partial<HouseView> = {},
  season: Partial<SeasonView> = {},
) =>
  roomReason(
    room,
    stateView({
      rooms: [room],
      houseMode: houseView(house),
      season: seasonView({ season: "summer", ...season }),
    }),
    { language: "en", nowMs: NOW },
    t,
  );

describe("room-reason", () => {
  describe("roomReason", () => {
    describe("With a house mode that sets the room's target", () => {
      it.each([
        ["vacation", { reason: "forced", forced: true }, "The house is in Vacation, set by hand."],
        ["vacation", { reason: "planned" }, "The house is in Vacation, as planned."],
        [
          "vacation",
          { reason: "after_away" },
          "The house is in Vacation, as nobody has been home for a long time.",
        ],
        [
          "away",
          { reason: "presence", occupied: false },
          "The house is in Away, as nobody is home.",
        ],
        ["away", { reason: "link_lost" }, "The house is in Away."],
      ] as const)("says who or what set it (%s, %o)", (mode, house, says) => {
        expect(reasonOf(inMode(mode), { mode, ...house })?.text).toBe(says);
      });
      it("says that an Away still lasts after somebody came home", () => {
        const house = { mode: "away", reason: "presence", awayEndsAt: NOW + HOUR } as const;
        expect(reasonOf(inMode("away"), house)?.text).toBe(
          t("panel.house.away_ends", { at: "14:00" }),
        );
      });
      it("names the mode of the house, also when the room is only in Away", () => {
        const house = { mode: "vacation", reason: "planned" } as const;
        expect(reasonOf(inMode("away"), house)?.text).toContain("in Vacation");
      });
      it("leads to the house mode", () => {
        expect(reasonOf(inMode("away"), { mode: "away" })).toMatchObject({
          link: "panel.room.change_house",
          route: { tab: "seasons", block: "house" },
        });
      });
    });

    describe("With a planned vacation that sets it", () => {
      it("leads to the vacation, where it can be ended", () => {
        const house = { mode: "vacation", reason: "planned" } as const;
        const reason = reasonOf(inMode("vacation"), house);
        expect(reason?.route).toEqual({ tab: "seasons", block: "vacation" });
        expect(reason?.link === undefined ? "" : t(reason.link)).toBe("End or change the vacation");
      });
      it("leads to the house mode with one set by hand", () => {
        const house = { mode: "vacation", reason: "forced", forced: true } as const;
        expect(reasonOf(inMode("vacation"), house)?.route).toEqual({
          tab: "seasons",
          block: "house",
        });
      });
    });

    describe("With a season that sets it", () => {
      it("says that the season was set by hand", () => {
        expect(reasonOf(inSeason("season_off"), {}, { forced: true })?.text).toBe(
          "The season is Summer, set by hand.",
        );
      });
      it("says that it goes by its dates", () => {
        expect(reasonOf(inSeason("season_off"))?.text).toBe("The season is Summer, by its dates.");
      });
      it("says that it is warm outside", () => {
        expect(reasonOf(inSeason("warm"))?.text).toBe(
          "It is warm outside, so the season keeps heating off.",
        );
      });
      it("leads to the season", () => {
        expect(reasonOf(inSeason("warm"))).toMatchObject({
          link: "panel.room.change_season",
          route: { tab: "seasons" },
        });
      });
    });

    describe("With neither deciding", () => {
      it("says nothing on the schedule", () => {
        expect(reasonOf(roomView())).toBeUndefined();
      });
      it("says nothing of a change that heats through the mode", () => {
        const house = houseHoldView({ state: "resumed" });
        expect(reasonOf(roomView({ house }), { mode: "away" })).toBeUndefined();
      });
    });
  });
});

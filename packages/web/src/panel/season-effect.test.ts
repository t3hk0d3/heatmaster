import type { RawSchedule, RoomView, SeasonView, StateView } from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import { roomView, scheduleView, seasonView, stateView } from "../../test/builders.ts";
import { translator } from "../i18n.ts";
import { seasonEffect } from "./season-effect.ts";

const t = translator("en");
const DATE = "1 March 2027";
const SUMMER = t("season.summer");
const AUTUMN = t("season.autumn_spring");

const room = (roomId: string, over: Partial<RoomView> = {}): RoomView =>
  roomView({ roomId, scheduleId: "home", ...over });

const schedule = (id: string, seasons?: RawSchedule["seasons"]) => {
  const { document } = scheduleView({ id });
  return scheduleView({
    id,
    document: { ...document, ...(seasons === undefined ? {} : { seasons }) },
  });
};
/** "home" says nothing of a season, "bath" heats in summer too. */
const SCHEDULES = [schedule("home"), schedule("bath", { summer: "default" })];

const house = (rooms: readonly RoomView[], season: Partial<SeasonView> = {}): StateView =>
  stateView({ rooms, schedules: SCHEDULES, season: seasonView(season) });
const held = (state: "held" | "resumed" | "ignored", holdsValves = state !== "resumed") =>
  ({ season: { state, reason: "warm", season: "autumn_spring", since: 0, holdsValves } }) as const;
const change = { thermostat: { kind: "override", target: 22 } } as const;

const effect = (
  season: "summer" | "autumn_spring" | "winter",
  state: StateView,
  date: string | undefined = DATE,
) => seasonEffect(season, date, state, "en", t);

describe("season-effect", () => {
  describe("seasonEffect", () => {
    describe("With Summer, in which a schedule heats only when it says so", () => {
      it("says that heating is off in the whole house, and until when", () => {
        expect(effect("summer", house([room("a"), room("b")]))?.text).toBe(
          "In Summer the heating is off in the whole house, at least until 1 March 2027.",
        );
      });
      it("says it without a date that is not known", () => {
        const text = seasonEffect("summer", undefined, house([room("a")]), "en", t)?.text;
        expect(text).toBe(t("panel.force.off_house_open", { season: SUMMER }));
      });
      it("says in how many rooms when some are heated all the same", () => {
        const state = house([room("a"), room("b"), room("c", { scheduleId: "bath" })]);
        expect(effect("summer", state)?.text).toBe(
          t("panel.force.off_rooms", { season: SUMMER, n: 2, total: 3, date: DATE }),
        );
      });
      it("says it in Russian so that eight of nine rooms are not few", () => {
        const state = house([room("a"), room("b"), room("c", { scheduleId: "bath" })]);
        expect(seasonEffect("summer", "1 марта", state, "ru", translator("ru"))?.text).toBe(
          "В сезон «Лето» комнат без отопления будет 2 из 3, как минимум до 1 марта.",
        );
      });
      it("does not speak of the whole house with a room that is not managed", () => {
        const state = house([room("a"), room("b", { managed: false })]);
        expect(effect("summer", state)?.text).toContain("1 of 2");
      });
      it("says nothing when every room is heated", () => {
        expect(effect("summer", house([room("a", { scheduleId: "bath" })]))).toBeUndefined();
      });
      it("says that a change by hand still heats its room", () => {
        expect(effect("summer", house([room("a", change)]))?.text).toContain(
          t("panel.force.off_changes"),
        );
      });
    });

    describe("With a change by hand under a season that keeps the room off now", () => {
      const waits = room("a", { ...change, ...held("ignored") });
      it("does not say that the change heats, as it goes on waiting", () => {
        expect(effect("summer", house([waits]))?.text).not.toContain(t("panel.force.off_changes"));
      });
      it("says it when the change heats through that season", () => {
        const heats = room("a", { ...change, ...held("resumed") });
        expect(effect("summer", house([heats]))?.text).toContain(t("panel.force.off_changes"));
      });
      it("says it of a room only whose change heats now", () => {
        const text = effect("summer", house([waits, room("b", change)]))?.text;
        expect(text).toContain("A room that its own change heats now stays heated");
      });
    });

    describe("With the outdoor temperature known", () => {
      const outdoor = { samples: 9, windowMs: 24 * 60 * 60 * 1000, celsius: 1.9 } as const;
      it.each([
        ["average", "Outdoors it was 1.9 °C on average over the last 24 h."],
        ["min", "The lowest outdoors over the last 24 h was 1.9 °C."],
      ] as const)("names it, and what it is (%s)", (method, says) => {
        const state = house([room("a")], { outdoor: { ...outdoor, method } });
        expect(effect("summer", state)?.text).toContain(says);
      });
      it("names none that is not known", () => {
        expect(effect("summer", house([room("a")]))?.text).not.toContain("°C");
      });
    });

    describe("With Winter", () => {
      it("says nothing, as the rooms are heated", () => {
        expect(effect("winter", house([room("a")]))).toBeUndefined();
      });
      it("says it of a schedule that is off in winter", () => {
        const state = { ...house([room("a")]), schedules: [schedule("home", { winter: "off" })] };
        expect(effect("winter", state)?.goesOff).toBe(true);
      });
    });

    describe("With Autumn/Spring", () => {
      it("says that heating is off while it is warm outside", () => {
        const text = effect("autumn_spring", house([room("a")], { gate: "closed" }))?.text;
        expect(text).toBe(
          "It is warm outside, so in Autumn/Spring the heating is off until it gets colder.",
        );
      });
      it("says both when a schedule is off in that season besides", () => {
        const schedules = [schedule("home"), schedule("bath", { autumn_spring: "off" })];
        const rooms = [room("a"), room("b", { scheduleId: "bath" })];
        const text = effect("autumn_spring", { ...house(rooms, { gate: "closed" }), schedules });
        expect(text?.text).toBe(
          `${t("panel.force.off_rooms", { season: AUTUMN, n: 1, total: 2, date: DATE })} ${t("panel.force.off_warm", { season: AUTUMN })}`,
        );
      });
      it("says nothing while it is cold enough", () => {
        expect(effect("autumn_spring", house([room("a")], { gate: "open" }))).toBeUndefined();
      });
    });

    describe("Whether heating goes off in a room", () => {
      it("is so for a room that is heated now", () => {
        expect(effect("summer", house([room("a")]))?.goesOff).toBe(true);
      });
      it.each([
        ["with no season over it", change],
        ["through the season now", { ...change, ...held("resumed") }],
        ["while a second change is dropped", { ...change, ...held("ignored", false) }],
      ] as const)("is not so for a room that its own change heats %s", (_, over) => {
        expect(effect("summer", house([room("a", over)]))?.goesOff).toBe(false);
      });
      it("is so when another room is heated by its schedule", () => {
        expect(effect("summer", house([room("a", change), room("b")]))?.goesOff).toBe(true);
      });
      it("is not so for a room whose change waits under the season", () => {
        const waits = room("a", { ...change, ...held("ignored") });
        expect(effect("summer", house([waits]))?.goesOff).toBe(false);
      });
      it("is not so when the season keeps every room off already", () => {
        expect(effect("summer", house([room("a", held("held"))]))?.goesOff).toBe(false);
      });
      it("is not so when the rooms are off by hand", () => {
        const off = room("a", { thermostat: { kind: "off" } });
        expect(effect("summer", house([off]))?.goesOff).toBe(false);
      });
    });
  });
});

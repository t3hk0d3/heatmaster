import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { problemView, roomView, stateView, valveView } from "../../test/builders.ts";
import { roomLine } from "./room-line.ts";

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

    describe("With a season hold", () => {
      it("gives badge held and the season text", () => {
        const room = roomView({
          thermostat: { kind: "schedule" },
          season: {
            state: "held",
            reason: "season_off",
            season: "summer",
            since: 0,
            holdsValves: true,
          },
        });
        const line = roomLine(room, state, "en", NOW);
        expect(line.badge).toBe("held");
        expect(line.text).toBe(en["room.season.held"].replace("{prefix}", en["season.summer"]));
      });
    });

    describe("With target reached and not heating", () => {
      it("gives badge at_target and the next change", () => {
        const room = roomView({
          thermostat: { kind: "schedule" },
          currentTemperature: 20.1,
          target: 20,
          heating: false,
          nextChangeAt: Date.UTC(2026, 11, 17, 22),
          nextTarget: 17,
        });
        const line = roomLine(room, state, "en", NOW);
        expect(line.badge).toBe("at_target");
        expect(line.next).toBe(
          en["panel.line.next_change"]
            .replace("{target}", formatTemperature(17, "en"))
            .replace("{at}", "23:00"),
        );
      });
    });
  });
});

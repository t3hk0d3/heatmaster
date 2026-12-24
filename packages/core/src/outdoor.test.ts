import { fc, test as fcTest } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import {
  BUILDER_NOW,
  BUILDER_OUTDOOR_SOURCE,
  makeOutdoorReading,
  makeOutdoorSettings,
} from "../test/builders.ts";
import {
  OUTDOOR_UNAVAILABLE_AFTER_MS,
  aggregateOutdoor,
  gateStep,
  heatingVerdict,
  outdoorProblems,
  type OutdoorSample,
} from "./outdoor.ts";
import { problemOutdoorSourceMissing, problemOutdoorUnavailable } from "./status.ts";
import type { GateState } from "./thermostat.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const NOW = BUILDER_NOW.epochMilliseconds;

/** A sample `hoursAgo` hours before `NOW`. */
function sample(celsius: number, hoursAgo: number): OutdoorSample {
  return { celsius, at: NOW - hoursAgo * HOUR_MS };
}

const OPEN: GateState = { state: "open", since: NOW - DAY_MS };
const CLOSED: GateState = { state: "closed", since: NOW - DAY_MS };
const SETTINGS = makeOutdoorSettings();

describe("outdoor", () => {
  describe("aggregateOutdoor", () => {
    describe("With 8 °C for 12 h then 14 °C for 12 h, average over 24 h", () => {
      const reading = makeOutdoorReading({ samples: [sample(8, 24), sample(14, 12)] });
      const result = aggregateOutdoor(reading, "average", DAY_MS, NOW);

      it("returns 11", () => {
        expect(result.celsius).toBeCloseTo(11, 9);
      });

      it("counts two samples", () => {
        expect(result.samples).toBe(2);
      });
    });

    describe("With the same samples and min", () => {
      it("returns 8", () => {
        const reading = makeOutdoorReading({ samples: [sample(8, 24), sample(14, 12)] });
        expect(aggregateOutdoor(reading, "min", DAY_MS, NOW).celsius).toBe(8);
      });
    });

    describe("With one sample 30 h ago and the source available", () => {
      it("returns its value (in force from the window's start)", () => {
        const reading = makeOutdoorReading({ samples: [sample(6.5, 30)] });
        expect(aggregateOutdoor(reading, "average", DAY_MS, NOW)).toEqual({
          celsius: 6.5,
          lowest: 6.5,
          samples: 1,
        });
      });
    });

    describe("With samples over the last 6 h and the source unavailable for the last 2 h", () => {
      it("weights each sample up to the unavailability", () => {
        const reading = makeOutdoorReading({
          samples: [sample(10, 6), sample(16, 4)],
          state: "unavailable",
          since: NOW - 2 * HOUR_MS,
        });
        expect(aggregateOutdoor(reading, "average", DAY_MS, NOW).celsius).toBeCloseTo(13, 9);
      });
    });

    describe("With the source unavailable for 25 h", () => {
      it("returns undefined", () => {
        const reading = makeOutdoorReading({
          samples: [sample(10, 30), sample(12, 26)],
          state: "unavailable",
          since: NOW - 25 * HOUR_MS,
        });
        expect(aggregateOutdoor(reading, "average", DAY_MS, NOW).celsius).toBeUndefined();
      });
    });

    describe("With no sample", () => {
      it("returns undefined", () => {
        expect(aggregateOutdoor(makeOutdoorReading(), "average", DAY_MS, NOW)).toEqual({
          celsius: undefined,
          lowest: undefined,
          samples: 0,
        });
      });
    });

    describe("With one sample at now", () => {
      it("returns its value", () => {
        const reading = makeOutdoorReading({ samples: [sample(4.2, 0)] });
        expect(aggregateOutdoor(reading, "average", DAY_MS, NOW)).toEqual({
          celsius: 4.2,
          lowest: 4.2,
          samples: 1,
        });
      });
    });

    describe("With a colder sample before the window and one after the source went out", () => {
      it("gives the lowest value in the window, whatever the method", () => {
        const reading = makeOutdoorReading({
          samples: [sample(-9, 40), sample(8, 25), sample(5, 12), sample(14, 6), sample(-3, 1)],
          state: "unavailable",
          since: NOW - 2 * HOUR_MS,
        });
        for (const method of ["average", "min"] as const) {
          expect(aggregateOutdoor(reading, method, DAY_MS, NOW).lowest).toBe(5);
        }
      });
    });

    describe("For any samples", () => {
      fcTest.prop([
        fc.uniqueArray(
          fc.record({
            offset: fc.integer({ min: 1, max: DAY_MS }),
            tenths: fc.integer({ min: -400, max: 400 }),
          }),
          { minLength: 1, maxLength: 20, selector: (s) => s.offset },
        ),
      ])(
        "returns an average between the least and the greatest counted value (property)",
        (raw) => {
          const samples = raw
            .map((s) => ({ celsius: s.tenths / 10, at: NOW - s.offset }))
            .sort((a, b) => a.at - b.at);
          const result = aggregateOutdoor(makeOutdoorReading({ samples }), "average", DAY_MS, NOW);
          const values = samples.map((s) => s.celsius);
          expect(result.celsius).toBeGreaterThanOrEqual(Math.min(...values) - 1e-9);
          expect(result.celsius).toBeLessThanOrEqual(Math.max(...values) + 1e-9);
        },
      );
    });
  });

  describe("gateStep", () => {
    describe("With no saved gate and 9 °C", () => {
      const result = gateStep(undefined, 9, SETTINGS, NOW - DAY_MS, NOW);

      it("is open since now", () => {
        expect(result.gate).toEqual({ state: "open", since: NOW });
      });

      it("gives reason cold", () => {
        expect(result.reason).toBe("cold");
      });
    });

    describe("Open at 12.0 °C (threshold 10, hysteresis 2)", () => {
      const result = gateStep(OPEN, 12, SETTINGS, NOW - DAY_MS, NOW);

      it("stays open", () => {
        expect(result.gate.state).toBe("open");
      });

      it("returns the same gate object", () => {
        expect(result.gate).toBe(OPEN);
      });
    });

    describe("Open at 12.1 °C", () => {
      const result = gateStep(OPEN, 12.1, SETTINGS, NOW - DAY_MS, NOW);

      it("closes since now", () => {
        expect(result.gate).toEqual({ state: "closed", since: NOW });
      });

      it("gives reason warm", () => {
        expect(result.reason).toBe("warm");
      });
    });

    describe("Closed at 10.0 °C", () => {
      it("stays closed", () => {
        expect(gateStep(CLOSED, 10, SETTINGS, NOW - DAY_MS, NOW).gate).toBe(CLOSED);
      });
    });

    describe("Closed at 9.9 °C", () => {
      it("opens since now", () => {
        expect(gateStep(CLOSED, 9.9, SETTINGS, NOW - DAY_MS, NOW).gate).toEqual({
          state: "open",
          since: NOW,
        });
      });
    });

    describe("With no data and fallback on", () => {
      const result = gateStep(CLOSED, undefined, SETTINGS, NOW - 2 * DAY_MS, NOW);

      it("is open", () => {
        expect(result.gate).toEqual({ state: "open", since: NOW });
      });

      it("gives reason no_data", () => {
        expect(result.reason).toBe("no_data");
      });
    });

    describe("With a gate saved closed, no sample since start 1 h ago and fallback on", () => {
      it("stays closed until a whole window has been watched", () => {
        const watchedAt = NOW - HOUR_MS;
        const at = (nowMs: number): GateState =>
          gateStep(CLOSED, undefined, SETTINGS, watchedAt, nowMs).gate;
        expect(at(NOW)).toBe(CLOSED);
        expect(at(watchedAt + DAY_MS - 1)).toBe(CLOSED);
        expect(at(watchedAt + DAY_MS)).toEqual({ state: "open", since: watchedAt + DAY_MS });
      });
    });

    describe("With no data and fallback off", () => {
      it("is closed", () => {
        const off = makeOutdoorSettings({ fallback: "off" });
        expect(gateStep(OPEN, undefined, off, NOW - 2 * DAY_MS, NOW).gate).toEqual({
          state: "closed",
          since: NOW,
        });
      });
    });

    describe("With no saved gate, no data, fallback off and the source watched since 1 h ago (a first start, Home Assistant loading)", () => {
      const off = makeOutdoorSettings({ fallback: "off" });
      const watchedAt = NOW - HOUR_MS;
      it("is open since now, reason no_data, until a whole window has been watched", () => {
        expect(gateStep(undefined, undefined, off, watchedAt, NOW)).toEqual({
          gate: { state: "open", since: NOW },
          reason: "no_data",
        });
        const last = watchedAt + DAY_MS - 1;
        expect(gateStep(undefined, undefined, off, watchedAt, last).gate).toEqual({
          state: "open",
          since: last,
        });
      });
      it("is closed once a whole window has been watched", () => {
        const end = watchedAt + DAY_MS;
        expect(gateStep(undefined, undefined, off, watchedAt, end).gate).toEqual({
          state: "closed",
          since: end,
        });
      });
    });

    describe("With a gate saved closed, no reading at all (no Home Assistant link) and fallback on", () => {
      it("opens at once (C9)", () => {
        expect(gateStep(CLOSED, undefined, SETTINGS, undefined, NOW)).toEqual({
          gate: { state: "open", since: NOW },
          reason: "no_data",
        });
      });
    });

    describe("With no data, fallback keep and the gate closed", () => {
      it("stays closed", () => {
        const keep = makeOutdoorSettings({ fallback: "keep" });
        expect(gateStep(CLOSED, undefined, keep, NOW - 2 * DAY_MS, NOW).gate).toBe(CLOSED);
      });
    });

    describe("With no source configured and the gate closed", () => {
      const none = makeOutdoorSettings({ source: undefined });
      const result = gateStep(CLOSED, undefined, none, undefined, NOW);

      it("opens", () => {
        expect(result.gate).toEqual({ state: "open", since: NOW });
      });

      it("gives reason no_source", () => {
        expect(result.reason).toBe("no_source");
      });
    });

    describe("With a day hovering between 11 and 13 °C, a sample every 10 min, and the source out for an hour", () => {
      it("turns the gate at most once", () => {
        const start = NOW - DAY_MS;
        const outFrom = NOW + 10 * HOUR_MS;
        const outTo = outFrom + HOUR_MS;
        const hover = (at: number): number =>
          Math.round((12 + Math.sin((2 * Math.PI * (at - start)) / (3 * HOUR_MS))) * 10) / 10;
        const samples: OutdoorSample[] = [];
        for (let at = start; at <= NOW + DAY_MS; at += 10 * MINUTE_MS) {
          if (at < outFrom || at >= outTo) samples.push({ celsius: hover(at), at });
        }
        let gate: GateState | undefined = undefined;
        let turns = 0;
        for (let nowMs = NOW; nowMs <= NOW + DAY_MS; nowMs += MINUTE_MS) {
          const out = nowMs >= outFrom && nowMs < outTo;
          const reading = makeOutdoorReading({
            samples: samples.filter((s) => s.at <= nowMs),
            state: out ? "unavailable" : "available",
            since: out ? outFrom : outTo,
            watchedAt: start,
          });
          const { celsius } = aggregateOutdoor(reading, "average", DAY_MS, nowMs);
          const next: GateState = gateStep(gate, celsius, SETTINGS, start, nowMs).gate;
          if (gate !== undefined && next.state !== gate.state) turns += 1;
          gate = next;
        }
        expect(turns).toBeLessThanOrEqual(1);
      });
    });
  });

  describe("heatingVerdict", () => {
    const seasonStartedAt = NOW - 10 * DAY_MS;

    describe("In winter", () => {
      it("is allowed with reason winter since the season's start", () => {
        expect(heatingVerdict("winter", seasonStartedAt, CLOSED, "warm")).toEqual({
          allowed: true,
          reason: "winter",
          since: seasonStartedAt,
        });
      });
    });

    describe("In summer", () => {
      it("is not allowed with reason summer", () => {
        expect(heatingVerdict("summer", seasonStartedAt, OPEN, "cold")).toEqual({
          allowed: false,
          reason: "summer",
          since: seasonStartedAt,
        });
      });
    });

    describe("In autumn_spring with the gate open", () => {
      it("is allowed with reason cold since the later of the season's start and the gate's since", () => {
        expect(heatingVerdict("autumn_spring", seasonStartedAt, OPEN, "cold")).toEqual({
          allowed: true,
          reason: "cold",
          since: OPEN.since,
        });
        const early: GateState = { state: "open", since: NOW - 20 * DAY_MS };
        expect(heatingVerdict("autumn_spring", seasonStartedAt, early, "cold").since).toBe(
          seasonStartedAt,
        );
      });
    });

    describe("In autumn_spring with the gate closed", () => {
      it("is not allowed with reason warm", () => {
        expect(heatingVerdict("autumn_spring", seasonStartedAt, CLOSED, "warm")).toEqual({
          allowed: false,
          reason: "warm",
          since: CLOSED.since,
        });
      });
    });

    describe("In autumn_spring with no source", () => {
      it("is allowed with reason no_source", () => {
        const verdict = heatingVerdict("autumn_spring", seasonStartedAt, OPEN, "no_source");
        expect(verdict.allowed).toBe(true);
        expect(verdict.reason).toBe("no_source");
      });
    });
  });

  describe("outdoorProblems", () => {
    const unavailableFor = (ms: number) =>
      makeOutdoorReading({ state: "unavailable", since: NOW - ms });

    describe("With the source unavailable for 61 min", () => {
      it("raises outdoor_unavailable for the source", () => {
        expect(outdoorProblems(SETTINGS, unavailableFor(61 * MINUTE_MS), false, NOW)).toEqual([
          problemOutdoorUnavailable(BUILDER_OUTDOOR_SOURCE),
        ]);
      });
    });

    describe("With the source unavailable for 59 min", () => {
      it("raises nothing", () => {
        expect(outdoorProblems(SETTINGS, unavailableFor(59 * MINUTE_MS), false, NOW)).toEqual([]);
      });
    });

    describe("With the source missing", () => {
      it("raises outdoor_source_missing", () => {
        const reading = makeOutdoorReading({ state: "missing", since: NOW - MINUTE_MS });
        expect(outdoorProblems(SETTINGS, reading, false, NOW)).toEqual([
          problemOutdoorSourceMissing(BUILDER_OUTDOOR_SOURCE),
        ]);
      });
    });

    describe("With the house frozen and the source unknown for 2 h", () => {
      it("raises nothing", () => {
        const reading = makeOutdoorReading({ state: "unknown", since: NOW - 2 * HOUR_MS });
        expect(OUTDOOR_UNAVAILABLE_AFTER_MS).toBeLessThan(2 * HOUR_MS);
        expect(outdoorProblems(SETTINGS, reading, true, NOW)).toEqual([]);
      });
    });
  });
});

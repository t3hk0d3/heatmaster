import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";
import { curvePath, dragged, nearest, placeOf, pointAt, scaleFor, snap, stepped } from "./plot.ts";

const SCALE = { min: 15, max: 23 };
const RANGE = { min: 421, max: 539 };

describe("plot", () => {
  describe("scaleFor", () => {
    describe("With 17 to 20", () => {
      it("spans at least 8 °C and holds both", () => {
        expect(scaleFor([17, 20])).toEqual({ min: 15, max: 23 });
      });
    });

    describe("With 7 to 24.5", () => {
      it("leaves 1 °C of room at each end", () => {
        expect(scaleFor([24.5, 7])).toEqual({ min: 6, max: 26 });
      });
    });

    describe("With a temperature at a limit", () => {
      it("stays within 4 to 35 °C and still spans 8 °C", () => {
        expect(scaleFor([4])).toEqual({ min: 4, max: 12 });
        expect(scaleFor([35, 34])).toEqual({ min: 27, max: 35 });
        expect(scaleFor([4, 35])).toEqual({ min: 4, max: 35 });
      });
    });
  });

  describe("snap", () => {
    describe("With 07:08 and 20.3", () => {
      it("gives 07:15 and 20.5", () => {
        expect(snap({ minute: 428, celsius: 20.3 })).toEqual({ minute: 435, celsius: 20.5 });
      });
    });

    describe("With the end of the day", () => {
      it("gives its last 15-minute step", () => {
        expect(snap({ minute: 1440, celsius: 20 }).minute).toBe(1425);
      });
    });
  });

  describe("mapping (property)", () => {
    const span = fc.tuple(fc.integer({ min: 4, max: 27 }), fc.integer({ min: 8, max: 31 }));
    test.prop([fc.integer({ min: 0, max: 95 }), fc.integer({ min: 0, max: 62 }), span])(
      "a snapped point maps to a place and back to itself",
      (quarter, half, [min, height]) => {
        const scale = { min, max: Math.min(35, min + height) };
        const celsius = Math.min(scale.max, scale.min + half / 2);
        const point = { minute: quarter * 15, celsius };
        const place = placeOf(point, scale);
        for (const part of [place.x, place.y]) {
          expect(part).toBeGreaterThanOrEqual(0);
          expect(part).toBeLessThanOrEqual(100);
        }
        expect(snap(pointAt(place, scale))).toEqual(point);
      },
    );
  });

  describe("dragged", () => {
    const from = { minute: 428, celsius: 20.3 };

    describe("With less than half a step", () => {
      it("keeps a typed minute and a temperature between two steps", () => {
        expect(dragged(from, { minute: 7, celsius: -0.2 }, RANGE, SCALE)).toEqual(from);
      });
    });

    describe("With more", () => {
      it("moves to the steps", () => {
        expect(dragged(from, { minute: 10, celsius: 1 }, RANGE, SCALE)).toEqual({
          minute: 435,
          celsius: 21.5,
        });
      });
    });

    describe("Past a neighbour and the scale", () => {
      it("stops at the last step inside both", () => {
        expect(dragged(from, { minute: 900, celsius: 30 }, RANGE, SCALE)).toEqual({
          minute: 525,
          celsius: 23,
        });
        expect(dragged(from, { minute: -900, celsius: -30 }, RANGE, SCALE)).toEqual({
          minute: 435,
          celsius: 15,
        });
      });
    });

    describe("With no 15-minute step between the neighbours", () => {
      it("keeps the time", () => {
        const tight = { min: 422, max: 434 };
        expect(dragged(from, { minute: 60, celsius: 0 }, tight, SCALE)).toEqual(from);
      });
    });
  });

  describe("stepped", () => {
    describe("From 07:15 and 20", () => {
      it("goes 15 minutes or 0.5 °C on", () => {
        const from = { minute: 435, celsius: 20 };
        expect(stepped(from, { minute: 1, celsius: 0 }, RANGE)).toEqual({ ...from, minute: 450 });
        expect(stepped(from, { minute: 0, celsius: -1 }, RANGE)).toEqual({
          ...from,
          celsius: 19.5,
        });
      });
    });

    describe("From a typed 07:08", () => {
      it("goes to the next step on that side", () => {
        const from = { minute: 428, celsius: 20.3 };
        expect(stepped(from, { minute: 1, celsius: 0 }, RANGE).minute).toBe(435);
        expect(stepped(from, { minute: -1, celsius: 0 }, { min: 1, max: 539 }).minute).toBe(420);
        expect(stepped(from, { minute: 0, celsius: 1 }, RANGE).celsius).toBe(20.5);
      });
    });

    describe("At a neighbour, and at 4 and 35 °C", () => {
      it("stays", () => {
        const last = { minute: 525, celsius: 35 };
        expect(stepped(last, { minute: 1, celsius: 0 }, RANGE)).toEqual(last);
        expect(stepped(last, { minute: 0, celsius: 1 }, RANGE)).toEqual(last);
        const cold = { minute: 0, celsius: 4 };
        expect(stepped(cold, { minute: 0, celsius: -1 }, undefined)).toEqual(cold);
        expect(stepped(cold, { minute: 1, celsius: 0 }, undefined)).toEqual(cold);
      });
    });
  });

  describe("nearest", () => {
    it("names the point closest to the finger in pixels", () => {
      const places = [
        { x: 10, y: 50 },
        { x: 14, y: 50 },
        { x: 12, y: 90 },
      ];
      expect(nearest(places, { x: 13, y: 55 }, { width: 300, height: 160 })).toBe(1);
      expect(nearest(places, { x: 10, y: 85 }, { width: 300, height: 160 })).toBe(2);
      expect(nearest([], { x: 0, y: 0 }, { width: 300, height: 160 })).toBeUndefined();
    });
  });

  describe("curvePath", () => {
    it("runs level through every point and on to the end of the day", () => {
      expect(
        curvePath([
          { x: 0, y: 75 },
          { x: 30, y: 25 },
        ]),
      ).toBe("M0,75 C15,75 15,25 30,25 L100,25");
    });
  });
});

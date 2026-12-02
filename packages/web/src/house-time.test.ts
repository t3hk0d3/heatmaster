import { describe, expect, it } from "vitest";
import {
  formatClockIn,
  formatDateTimeIn,
  formatSinceIn,
  fromLocalField,
  toLocalField,
} from "./house-time.ts";

const AMS = "Europe/Amsterdam";

describe("house-time", () => {
  describe("toLocalField", () => {
    describe("With winter and summer instants", () => {
      it("reads the wall clock of the zone", () => {
        expect(toLocalField(Date.UTC(2026, 11, 27, 17, 0), AMS)).toBe("2026-12-27T18:00");
        expect(toLocalField(Date.UTC(2026, 6, 1, 22, 30), AMS)).toBe("2026-07-02T00:30");
      });
    });
  });
  describe("fromLocalField", () => {
    describe("With a winter and a summer time", () => {
      it("returns the instant at the zone's offset", () => {
        expect(fromLocalField("2026-12-27T18:00", AMS)).toBe("2026-12-27T17:00:00.000Z");
        expect(fromLocalField("2026-07-02T00:30", AMS)).toBe("2026-07-01T22:30:00.000Z");
      });
    });
    describe("With an empty or malformed value", () => {
      it("returns undefined", () => {
        expect(fromLocalField("", AMS)).toBeUndefined();
        expect(fromLocalField("2026-12-27", AMS)).toBeUndefined();
      });
    });
    describe("With the value toLocalField wrote", () => {
      it("round-trips", () => {
        const at = Date.UTC(2026, 9, 24, 0, 30);
        expect(fromLocalField(toLocalField(at, AMS), AMS)).toBe(new Date(at).toISOString());
      });
    });
  });
  describe("formatClockIn", () => {
    it("shows HH:MM in the zone", () => {
      expect(formatClockIn(Date.UTC(2026, 11, 2, 8, 40), AMS)).toBe("09:40");
    });
  });
  describe("formatDateTimeIn", () => {
    it("shows day, short month and time, in the language", () => {
      const at = Date.UTC(2026, 11, 27, 17, 0);
      expect(formatDateTimeIn(at, AMS, "en")).toBe("27 Dec 18:00");
      expect(formatDateTimeIn(at, AMS, "ru")).toBe("27 дек 18:00");
    });
  });
  describe("formatSinceIn", () => {
    it("shows the time on the same day in the zone and the date on another", () => {
      const now = Date.UTC(2026, 11, 2, 12, 0);
      expect(formatSinceIn(Date.UTC(2026, 11, 2, 8, 40), now, AMS, "en")).toBe("09:40");
      expect(formatSinceIn(Date.UTC(2026, 10, 30, 8, 40), now, AMS, "en")).toBe("30 Nov 09:40");
    });
  });
});

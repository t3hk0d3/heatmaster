import { describe, expect, it } from "vitest";
import {
  formatClockIn,
  formatDateTimeIn,
  formatRangeIn,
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
    describe("With a year before 2000, as one typed with two digits", () => {
      it("returns undefined", () => {
        expect(fromLocalField("0026-12-30T10:00", AMS)).toBeUndefined();
        expect(fromLocalField("1999-12-31T23:59", AMS)).toBeUndefined();
      });
      it("takes the first minute of 2000", () => {
        expect(fromLocalField("2000-01-01T00:00", "UTC")).toBe("2000-01-01T00:00:00.000Z");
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
      expect(formatDateTimeIn(at, at, AMS, "en")).toBe("27 Dec 18:00");
      expect(formatDateTimeIn(at, at, AMS, "ru")).toBe("27 дек 18:00");
    });
    it("names the year when it is not the one it is now in the zone", () => {
      const now = Date.UTC(2026, 11, 31, 22, 30);
      const at = Date.UTC(2027, 0, 10, 9, 0);
      expect(formatDateTimeIn(at, now, AMS, "en")).toBe("10 Jan 2027 10:00");
      expect(formatDateTimeIn(at, now, AMS, "ru")).toBe("10 янв 2027 10:00");
      // Half an hour later it is 2027 in the house, and still 2026 in UTC.
      const newYear = Date.UTC(2026, 11, 31, 23, 0);
      expect(formatDateTimeIn(at, newYear, AMS, "en")).toBe("10 Jan 10:00");
    });
  });
  describe("formatRangeIn", () => {
    const now = Date.UTC(2026, 11, 17, 12, 0);
    const from = Date.UTC(2026, 11, 20, 9, 0);
    it("shows two dates of this year without it", () => {
      const until = Date.UTC(2026, 11, 27, 15, 0);
      expect(formatRangeIn({ from, until }, now, AMS, "en")).toEqual({
        from: "20 Dec 10:00",
        until: "27 Dec 16:00",
      });
    });
    it("names the year of both when one of them is not in this year", () => {
      const until = Date.UTC(2027, 0, 20, 17, 0);
      expect(formatRangeIn({ from, until }, now, AMS, "en")).toEqual({
        from: "20 Dec 2026 10:00",
        until: "20 Jan 2027 18:00",
      });
    });
  });
  describe("formatSinceIn", () => {
    it("shows the time on the same day in the zone and the date on another", () => {
      const now = Date.UTC(2026, 11, 2, 12, 0);
      expect(formatSinceIn(Date.UTC(2026, 11, 2, 8, 40), now, AMS, "en")).toBe("09:40");
      expect(formatSinceIn(Date.UTC(2026, 10, 30, 8, 40), now, AMS, "en")).toBe("30 Nov 09:40");
      expect(formatSinceIn(Date.UTC(2025, 10, 30, 8, 40), now, AMS, "en")).toBe(
        "30 Nov 2025 09:40",
      );
    });
  });
});

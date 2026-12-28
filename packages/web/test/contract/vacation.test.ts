import { fc, test as fcTest } from "@fast-check/vitest";
import { arrivalOnlyStops as coreRule } from "@heatmaster/core";
import { describe, expect } from "vitest";
import { arrivalOnlyStops } from "../../src/vacation.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Summer time in both hemispheres, by half an hour, at midnight, and none. */
const ZONES = [
  "Europe/Amsterdam",
  "America/New_York",
  "America/St_Johns",
  "America/Havana",
  "America/Santiago",
  "Africa/Cairo",
  "Australia/Lord_Howe",
  "Asia/Kolkata",
  "Pacific/Kiritimati",
  "UTC",
] as const;

const zoned = (at: number, timeZone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone);

/** The next two changes of the clock after the instant, one to summer time and one back. */
function clockChanges(at: number, timeZone: string): readonly number[] {
  const first = zoned(at, timeZone).getTimeZoneTransition("next");
  const second = first?.getTimeZoneTransition("next");
  return [first, second].flatMap((one) => (one ? [one.epochMilliseconds] : []));
}

/** The first instant of the day after the one that the instant is on. */
const nextDay = (at: number, timeZone: string): number =>
  zoned(at, timeZone).toPlainDate().add({ days: 1 }).toZonedDateTime(timeZone).epochMilliseconds;

const minutes = (hours: number) =>
  fc.integer({ min: -hours * 60, max: hours * 60 }).map((n) => n * MINUTE_MS);

describe("contract: vacation", () => {
  describe("arrivalOnlyStops", () => {
    describe("For any event, instant and time zone, over a change to summer time too", () => {
      fcTest.prop([
        fc.constantFrom(...ZONES),
        fc.integer({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2032, 0, 1) }),
        fc.record({ fromChange: minutes(26), fromStart: minutes(50), near: minutes(2) }),
      ])("the panel and the core agree", (timeZone, any, { fromChange, fromStart, near }) => {
        const starts = [any, ...clockChanges(any, timeZone).map((at) => at + fromChange)];
        for (const from of starts) {
          const event = { title: "Vacation", from, until: from + 7 * 24 * HOUR_MS };
          const midnight = nextDay(from, timeZone);
          // Anywhere, and on both sides of where the rule turns: 12 hours in, and the next day.
          for (const at of [
            from + fromStart,
            ...[from + 12 * HOUR_MS, midnight].flatMap((turn) => [turn - 1, turn, turn + near]),
          ]) {
            expect(
              arrivalOnlyStops(event, at, timeZone),
              `${zoned(from, timeZone).toString()}, ${zoned(at, timeZone).toString()}`,
            ).toBe(coreRule(event, at, timeZone));
          }
        }
      });
    });
  });
});

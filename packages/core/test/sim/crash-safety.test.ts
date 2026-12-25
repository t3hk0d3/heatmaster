import { describe } from "vitest";
import { IDS, propertyTest } from "./properties.ts";
import type { Id } from "./properties.ts";

/** The properties of plan 3a's room thermostat (Task 6); the crash-safety property leaves them out. */
const THERMOSTAT_IDS: readonly Id[] = ["own.schedule", "one.matches", "keep.value"];

/**
 * The properties of the notices (plan 4b). The crash-safety property leaves them out: the state
 * that holds a retired entry is saved before the notice effects, so a crash between the two loses
 * the dismissal by design.
 */
const NOTICE_IDS: readonly Id[] = [
  "notices.dismissed",
  "notices.delay",
  "notices.restart",
  "notices.push",
];

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("crash safety", () => {
    describe("With a crash after any effect and with a restart at any step", () => {
      propertyTest(
        "the four properties above still hold",
        IDS.filter(
          (id) => id !== "mode.managed" && !THERMOSTAT_IDS.includes(id) && !NOTICE_IDS.includes(id),
        ),
        { crashy: true },
      );
    });
  });
});

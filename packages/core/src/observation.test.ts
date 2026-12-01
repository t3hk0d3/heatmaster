import { describe, expect, it } from "vitest";
import { points } from "../test/builders.ts";
import {
  liveness,
  newState,
  onLinkUp,
  onMessage,
  type Decoded,
  type DeviceState,
} from "./observation.ts";
import { EMPTY_READINGS } from "./settings.ts";

const HOUR_MS = 60 * 60 * 1000;
const SILENT_MS = 2 * HOUR_MS;
const T0 = 1_700_000_000_000;

function decoded(over: Partial<Decoded> = {}): Decoded {
  return { values: {}, readings: EMPTY_READINGS, groupDays: false, ...over };
}

/** A state whose stored token is "a", heard at `heardAt`. */
function heardState(heardAt: number | undefined, since = T0): DeviceState {
  return {
    values: { sensor_source: "internal", active_group: 1 },
    readings: { ...EMPTY_READINGS, mode: "auto", setpoint: 19 },
    lifeToken: "a",
    heardAt,
    messageAt: heardAt ?? since,
    since,
    editGroupChangedAt: undefined,
  };
}

const OLD_DAY = points("00:00/17 07:00/20");
const NEW_DAY = points("00:00/16 06:00/21");

/** A TRV-ZBT heard at `T0` with token "a", showing `OLD_DAY` on Monday and edit group `group`. */
function zbtState(group: number, editGroupChangedAt?: number): DeviceState {
  const state = heardState(T0);
  return {
    ...state,
    values: { ...state.values, day_mon: OLD_DAY },
    readings: { ...state.readings, editGroup: group },
    editGroupChangedAt,
  };
}

/** A TRV-ZBT message naming edit group `group` and carrying group days: Monday is `NEW_DAY`. */
function groupDays(group: number): Decoded {
  return decoded({
    values: { day_mon: NEW_DAY },
    readings: { ...EMPTY_READINGS, editGroup: group },
    groupDays: true,
  });
}

describe("observation", () => {
  describe("newState", () => {
    describe("Always", () => {
      it("values is empty, readings is EMPTY_READINGS, lifeToken, heardAt, messageAt and editGroupChangedAt are undefined", () => {
        const state = newState(T0);
        expect(state.values).toEqual({});
        expect(state.readings).toEqual(EMPTY_READINGS);
        expect(state.lifeToken).toBeUndefined();
        expect(state.heardAt).toBeUndefined();
        expect(state.messageAt).toBeUndefined();
        expect(state.editGroupChangedAt).toBeUndefined();
      });
      it("since is now", () => {
        expect(newState(T0).since).toBe(T0);
      });
    });
  });

  describe("onMessage", () => {
    const now = T0 + HOUR_MS;
    describe("With a key that has a value", () => {
      it("the value replaces the stored one", () => {
        const [state] = onMessage(
          heardState(T0),
          decoded({ values: { sensor_source: "external" } }),
          "a",
          now,
          SILENT_MS,
        );
        expect(state.values.sensor_source).toBe("external");
      });
    });
    describe("With a key mapped to null", () => {
      it("the key is removed from values", () => {
        const [state] = onMessage(
          heardState(T0),
          decoded({ values: { active_group: null } }),
          "a",
          now,
          SILENT_MS,
        );
        expect(Object.hasOwn(state.values, "active_group")).toBe(false);
      });
    });
    describe("With a key absent from the message", () => {
      it("the stored value is kept", () => {
        const day = points("00:00/17 07:00/20");
        const [state] = onMessage(
          heardState(T0),
          decoded({ values: { day_mon: day } }),
          "a",
          now,
          SILENT_MS,
        );
        expect(state.values).toEqual({ sensor_source: "internal", active_group: 1, day_mon: day });
      });
    });
    describe("With a key that holds undefined", () => {
      it("the stored value is kept, as for an absent key", () => {
        const values = { sensor_source: undefined } as unknown as Decoded["values"];
        const [state] = onMessage(heardState(T0), decoded({ values }), "a", now, SILENT_MS);
        expect(state.values.sensor_source).toBe("internal");
      });
    });
    describe("With new readings", () => {
      it("they are merged over the stored ones", () => {
        const [state] = onMessage(
          heardState(T0),
          decoded({ readings: { ...EMPTY_READINGS, setpoint: 21, battery: 70 } }),
          "a",
          now,
          SILENT_MS,
        );
        expect(state.readings).toEqual({
          ...EMPTY_READINGS,
          mode: "auto",
          setpoint: 21,
          battery: 70,
        });
      });
    });
    describe('With the first message after newState, carrying token "a"', () => {
      const [state] = onMessage(newState(T0), decoded(), "a", now, SILENT_MS);
      it("messageAt is now", () => {
        expect(state.messageAt).toBe(now);
      });
      it("heardAt stays undefined", () => {
        expect(state.heardAt).toBeUndefined();
      });
      it("the token is stored", () => {
        expect(state.lifeToken).toBe("a");
      });
    });
    describe("With a later message carrying the same token", () => {
      const [state] = onMessage(heardState(T0), decoded(), "a", now, SILENT_MS);
      it("heardAt is unchanged", () => {
        expect(state.heardAt).toBe(T0);
      });
      it("messageAt is now", () => {
        expect(state.messageAt).toBe(now);
      });
    });
    describe("With a later message carrying a different token", () => {
      it("heardAt is now", () => {
        const [state] = onMessage(heardState(T0), decoded(), "b", now, SILENT_MS);
        expect(state.heardAt).toBe(now);
      });
    });
    describe("With a message whose token is undefined", () => {
      const [state] = onMessage(heardState(T0), decoded(), undefined, now, SILENT_MS);
      it("heardAt is unchanged", () => {
        expect(state.heardAt).toBe(T0);
      });
      it("the stored token is unchanged", () => {
        expect(state.lifeToken).toBe("a");
      });
    });
    describe("With a device that was silent and a message with a new token", () => {
      it("the returned flag is true", () => {
        const late = T0 + 3 * HOUR_MS;
        const [, back] = onMessage(heardState(T0), decoded(), "b", late, SILENT_MS);
        expect(back).toBe(true);
      });
    });
    describe("With a device that was live or unknown and a message with a new token", () => {
      it("the returned flag is false", () => {
        const [, fromLive] = onMessage(heardState(T0), decoded(), "b", now, SILENT_MS);
        const unknown: DeviceState = { ...heardState(undefined), since: T0 };
        const [, fromUnknown] = onMessage(unknown, decoded(), "b", now, SILENT_MS);
        expect(fromLive).toBe(false);
        expect(fromUnknown).toBe(false);
      });
    });
    describe("With a device that was silent and a message that does not count as heard", () => {
      it("the returned flag is false", () => {
        const late = T0 + 3 * HOUR_MS;
        const [, same] = onMessage(heardState(T0), decoded(), "a", late, SILENT_MS);
        const [, none] = onMessage(heardState(T0), decoded(), undefined, late, SILENT_MS);
        const [, first] = onMessage(newState(T0), decoded(), "a", late, SILENT_MS);
        expect([same, none, first]).toEqual([false, false, false]);
      });
    });
    describe("With group days on a heard message and the edit group never changed", () => {
      it("stores the days", () => {
        const [state] = onMessage(zbtState(3), groupDays(3), "b", now, SILENT_MS);
        expect(state.values.day_mon).toEqual(NEW_DAY);
      });
    });
    describe("With group days on a message that is not heard (an echo or a replay)", () => {
      it("keeps the stored days", () => {
        const [echo] = onMessage(zbtState(3), groupDays(3), "a", now, SILENT_MS);
        const [replay] = onMessage(
          { ...zbtState(3), lifeToken: undefined },
          groupDays(3),
          "b",
          now,
          SILENT_MS,
        );
        expect(echo.values.day_mon).toEqual(OLD_DAY);
        expect(replay.values.day_mon).toEqual(OLD_DAY);
      });
    });
    describe("With group days 10 s after the edit group changed from 1 to 3", () => {
      it("keeps the stored days", () => {
        const [changed] = onMessage(zbtState(1), groupDays(3), "a", now, SILENT_MS);
        const [state] = onMessage(changed, groupDays(3), "b", now + 10 * 1000, SILENT_MS);
        expect(state.values.day_mon).toEqual(OLD_DAY);
      });
    });
    describe("With group days 16 s after the edit group changed", () => {
      it("stores the days", () => {
        const [changed] = onMessage(zbtState(1), groupDays(3), "a", now, SILENT_MS);
        const [state] = onMessage(changed, groupDays(3), "b", now + 16 * 1000, SILENT_MS);
        expect(state.values.day_mon).toEqual(NEW_DAY);
      });
    });
    describe("With a message naming edit group 1 after 3", () => {
      it("sets editGroupChangedAt to now", () => {
        const [state] = onMessage(
          zbtState(3, T0),
          decoded({ readings: { ...EMPTY_READINGS, editGroup: 1 } }),
          "b",
          now,
          SILENT_MS,
        );
        expect(state.editGroupChangedAt).toBe(now);
      });
    });
    describe("With the first message since start naming edit group 3", () => {
      it("leaves editGroupChangedAt undefined", () => {
        const [state] = onMessage(newState(T0), groupDays(3), "a", now, SILENT_MS);
        expect(state.editGroupChangedAt).toBeUndefined();
      });
    });
    describe("With TRVZB days on a message that is not heard", () => {
      it("stores the days", () => {
        const [state] = onMessage(
          heardState(T0),
          decoded({ values: { day_mon: NEW_DAY } }),
          "a",
          now,
          SILENT_MS,
        );
        expect(state.values.day_mon).toEqual(NEW_DAY);
      });
    });
  });

  describe("onLinkUp", () => {
    describe("Always", () => {
      const before = heardState(T0);
      const later = T0 + HOUR_MS;
      const state = onLinkUp(before, later);
      it("heardAt is undefined and since is now", () => {
        expect(state.heardAt).toBeUndefined();
        expect(state.since).toBe(later);
      });
      it("values, readings and messageAt are kept", () => {
        expect(state.values).toEqual(before.values);
        expect(state.readings).toEqual(before.readings);
        expect(state.messageAt).toBe(before.messageAt);
      });
      it("an editGroupChangedAt later than now becomes now, an earlier one is kept", () => {
        const ahead = onLinkUp({ ...before, editGroupChangedAt: later + HOUR_MS }, later);
        const behind = onLinkUp({ ...before, editGroupChangedAt: T0 }, later);
        expect(ahead.editGroupChangedAt).toBe(later);
        expect(behind.editGroupChangedAt).toBe(T0);
      });
      it("the next token is stored without counting as heard", () => {
        const [next] = onMessage(state, decoded(), "b", later + 1000, SILENT_MS);
        expect(next.heardAt).toBeUndefined();
        expect(next.lifeToken).toBe("b");
      });
    });
  });

  describe("liveness", () => {
    const now = T0 + 10 * HOUR_MS;
    describe("With heardAt 1 h ago and silentAfterMs 2 h", () => {
      it("returns live", () => {
        expect(liveness(heardState(now - HOUR_MS), now, SILENT_MS)).toBe("live");
      });
    });
    describe("With heardAt 3 h ago", () => {
      it("returns silent", () => {
        expect(liveness(heardState(now - 3 * HOUR_MS), now, SILENT_MS)).toBe("silent");
      });
    });
    describe("With nothing heard and since 1 h ago", () => {
      it("returns unknown", () => {
        expect(liveness(newState(now - HOUR_MS), now, SILENT_MS)).toBe("unknown");
      });
    });
    describe("With nothing heard and since 3 h ago", () => {
      it("returns silent", () => {
        expect(liveness(newState(now - 3 * HOUR_MS), now, SILENT_MS)).toBe("silent");
      });
    });
    describe("With heardAt exactly 2 h ago and silentAfterMs 2 h", () => {
      it("returns live", () => {
        expect(liveness(heardState(now - SILENT_MS), now, SILENT_MS)).toBe("live");
      });
    });
    describe("With nothing heard and since exactly 2 h ago", () => {
      it("returns unknown", () => {
        expect(liveness(newState(now - SILENT_MS), now, SILENT_MS)).toBe("unknown");
      });
    });
  });
});

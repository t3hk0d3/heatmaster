import {
  BUCKET,
  EMPTY_MEMORY,
  REFILL_MS,
  type BucketStart,
  type ConfigState,
  type Memory,
  type Membership,
  type ValveMemory,
} from "@heatmaster/core";
import { describe, expect, it } from "vitest";
import {
  createPacingSaver,
  pacingFreeAsks,
  pacingStamps,
  type PacingInputs,
} from "./pacing-saves.ts";
import type { RuntimeLog } from "./runtime.ts";
import type { PacingStamps, PacingStore } from "./stores.ts";

/** Monday 2026-11-16, 10:00 in Amsterdam. */
const T = Date.UTC(2026, 10, 16, 9, 0, 0);
const MINUTE = 60 * 1000;
const A = "z2m:0xa1";
const B = "z2m:0xb2";
const C = "z2m:0xc3";
const D = "z2m:0xd4";
const FULL_AWAY = BUCKET * REFILL_MS;

/** A valve's memory with `tokens` in its bucket at T and the given free ask. */
function valve(options: Readonly<{ tokens?: number; freeAskAt?: number }> = {}): ValveMemory {
  return {
    groups: {},
    tokens: options.tokens ?? BUCKET,
    tokensAt: T,
    lockTokens: BUCKET,
    lockTokensAt: T,
    lastWriteAt: undefined,
    asks: [],
    firstAsk: false,
    freeAskAt: options.freeAskAt,
    nudgeDue: false,
    feedValue: undefined,
    feedAt: undefined,
    lastPushAt: undefined,
    feedLostSince: undefined,
    equalSince: undefined,
    correction: undefined,
  };
}

function memoryOf(valves: Readonly<Record<string, ValveMemory>> = {}): Memory {
  return { ...EMPTY_MEMORY, valves: new Map(Object.entries(valves)) };
}

/** Inputs at T: no memory, empty starting buckets, no valves, a readable config. */
function inputs(
  options: Readonly<{
    memory?: Memory;
    buckets?: Partial<BucketStart>;
    kinds?: Readonly<Record<string, Membership>>;
    configState?: ConfigState;
    nowMs?: number;
  }> = {},
): PacingInputs {
  return {
    memory: options.memory ?? memoryOf(),
    buckets: { stamps: new Map(), fallback: 0, freeAsks: new Map(), ...options.buckets },
    kinds: new Map(Object.entries(options.kinds ?? {})),
    configState: options.configState ?? "ok",
    nowMs: options.nowMs ?? T,
  };
}

function stampsOf(entries: Readonly<Record<string, number>>): PacingStamps {
  return new Map(Object.entries(entries));
}

describe("pacing-saves", () => {
  describe("pacingStamps", () => {
    describe("With a valve whose bucket is full", () => {
      it("leaves it out", () => {
        const memory = memoryOf({ [A]: valve(), [B]: valve({ tokens: BUCKET - 1 }) });
        const stamps = pacingStamps(inputs({ memory, kinds: { [A]: "managed", [B]: "managed" } }));
        expect(stamps.has(A)).toBe(false);
        expect(stamps.get(B)).toBe(T + REFILL_MS);
      });
    });

    describe("With a configured valve with no memory and a stored stamp after now", () => {
      it("keeps the stamp, capped at now + BUCKET × REFILL_MS", () => {
        const stamps = pacingStamps(
          inputs({
            buckets: { stamps: stampsOf({ [A]: T + 10 * MINUTE, [B]: T + 2 * FULL_AWAY }) },
            kinds: { [A]: "managed", [B]: "releasing", [C]: "stray" },
          }),
        );
        expect(stamps).toEqual(stampsOf({ [A]: T + 10 * MINUTE, [B]: T + FULL_AWAY }));
      });
    });

    describe("With an unreadable config", () => {
      it("keeps every stored stamp after now", () => {
        const stamps = pacingStamps(
          inputs({
            buckets: {
              stamps: stampsOf({ [A]: T + 10 * MINUTE, [B]: T + 20 * MINUTE, [C]: T }),
            },
            kinds: { [B]: "stray" },
            configState: "unreadable",
          }),
        );
        expect(stamps).toEqual(stampsOf({ [A]: T + 10 * MINUTE, [B]: T + 20 * MINUTE }));
      });
    });

    describe("With a fallback after now (unreadable pacing file)", () => {
      it("gives every configured valve the fallback, capped as above", () => {
        const kinds = { [A]: "managed", [B]: "releasing", [C]: "frozen", [D]: "stray" } as const;
        const within = pacingStamps(inputs({ buckets: { fallback: T + 10 * MINUTE }, kinds }));
        expect(within).toEqual(
          stampsOf({ [A]: T + 10 * MINUTE, [B]: T + 10 * MINUTE, [C]: T + 10 * MINUTE }),
        );
        const beyond = pacingStamps(inputs({ buckets: { fallback: T + 2 * FULL_AWAY }, kinds }));
        expect(beyond).toEqual(
          stampsOf({ [A]: T + FULL_AWAY, [B]: T + FULL_AWAY, [C]: T + FULL_AWAY }),
        );
      });
    });
  });

  describe("pacingFreeAsks", () => {
    describe("With a free ask older than REFILL_MS", () => {
      it("leaves it out", () => {
        const freeAsks = pacingFreeAsks(
          inputs({
            memory: memoryOf({ [A]: valve({ freeAskAt: T - REFILL_MS }) }),
            buckets: { freeAsks: stampsOf({ [B]: T - REFILL_MS - 1 }) },
            kinds: { [A]: "managed", [B]: "managed" },
          }),
        );
        expect(freeAsks.size).toBe(0);
      });
    });

    describe("With a configured valve with no memory and a recent fallback", () => {
      it("gives it the fallback", () => {
        const freeAsks = pacingFreeAsks(
          inputs({
            buckets: { freeAskFallback: T - 5 * MINUTE },
            kinds: { [A]: "managed", [B]: "stray" },
          }),
        );
        expect(freeAsks).toEqual(stampsOf({ [A]: T - 5 * MINUTE }));
      });
    });
  });

  describe("createPacingSaver.save", () => {
    type Logged = Readonly<{ level: string; message: string }>;
    type Saved = Readonly<{ stamps: PacingStamps; freeAsks: PacingStamps | undefined }>;

    /** A saver over a store whose first `rejections` saves reject. */
    function rig(rejections = 0): Readonly<{
      saver: ReturnType<typeof createPacingSaver>;
      saved: Saved[];
      logged: Logged[];
    }> {
      const saved: Saved[] = [];
      const logged: Logged[] = [];
      let left = rejections;
      const store: PacingStore = {
        load: () => Promise.resolve({ state: "ok", stamps: new Map(), freeAsks: new Map() }),
        save(stamps, freeAsks) {
          saved.push({ stamps, freeAsks });
          if (left > 0) {
            left -= 1;
            return Promise.reject(new Error("disk full"));
          }
          return Promise.resolve();
        },
      };
      const line =
        (level: string) =>
        (message: string): void => {
          logged.push({ level, message });
        };
      const log: RuntimeLog = {
        debug: line("debug"),
        info: line("info"),
        warn: line("warn"),
        error: line("error"),
      };
      return { saver: createPacingSaver(store, log), saved, logged };
    }

    const changed = inputs({
      memory: memoryOf({ [A]: valve({ tokens: BUCKET - 1, freeAskAt: T - MINUTE }) }),
      kinds: { [A]: "managed" },
    });

    describe("With stamps equal to the seeded ones", () => {
      it("does not write", async () => {
        const { saver, saved } = rig();
        saver.seed({
          stamps: stampsOf({ [A]: T + REFILL_MS }),
          freeAsks: stampsOf({ [A]: T - MINUTE }),
        });
        await saver.save(changed);
        expect(saved).toHaveLength(0);
      });
    });

    describe("With changed stamps", () => {
      it("writes once and returns them", async () => {
        const { saver, saved } = rig();
        saver.seed({ stamps: new Map(), freeAsks: new Map() });
        const first = await saver.save(changed);
        const second = await saver.save(changed);
        const expected = {
          stamps: stampsOf({ [A]: T + REFILL_MS }),
          freeAsks: stampsOf({ [A]: T - MINUTE }),
        };
        expect(first).toEqual(expected);
        expect(second).toEqual(expected);
        expect(saved).toEqual([expected]);
      });
    });

    describe("With a store that rejects twice, then resolves", () => {
      it("logs at error once, failed() is true until the write that resolves, then false", async () => {
        const { saver, saved, logged } = rig(2);
        expect(saver.failed()).toBe(false);
        await saver.save(changed);
        expect(saver.failed()).toBe(true);
        await saver.save(changed);
        expect(saver.failed()).toBe(true);
        await saver.save(changed);
        expect(saver.failed()).toBe(false);
        expect(saved).toHaveLength(3);
        expect(logged).toEqual([{ level: "error", message: "saving the write budget failed" }]);
      });
    });
  });
});

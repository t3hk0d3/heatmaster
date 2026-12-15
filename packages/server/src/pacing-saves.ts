/**
 * The write budget across restarts: what `pacing.json` holds, and its saves. The stamps are pure
 * functions of what the runtime knows; the saver keeps what the file holds and saves only on a
 * change.
 */

import { BUCKET, REFILL_MS, exportBucket } from "@heatmaster/core";
import type { BucketStart, ConfigState, Membership, Memory } from "@heatmaster/core";
import { errorText } from "./errors.ts";
import type { RuntimeLog } from "./runtime.ts";
import type { PacingStamps, PacingStore } from "./stores.ts";

/**
 * What the stamps are computed from. `buckets` is what a valve with no memory starts with: the
 * stamps known for the valves, and the stamp of a valve with none (full, or empty after a file
 * that could not be read). `kinds` are the valves' memberships.
 */
export type PacingInputs = Readonly<{
  memory: Memory;
  buckets: BucketStart;
  kinds: ReadonlyMap<string, Membership>;
  configState: ConfigState;
  nowMs: number;
}>;

/**
 * Keeps what `pacing.json` holds and saves the buckets when one of them changed. `seed` takes what
 * the file holds at load, undefined when it holds nothing usable. `save` returns what it computed
 * whether or not it wrote. A failure is logged once per run of failures; `failed` says whether the
 * last write failed, and the next save tries again.
 */
export type PacingSaver = Readonly<{
  seed(persisted: Readonly<{ stamps: PacingStamps; freeAsks: PacingStamps }> | undefined): void;
  save(inputs: PacingInputs): Promise<Readonly<{ stamps: PacingStamps; freeAsks: PacingStamps }>>;
  failed(): boolean;
}>;

/**
 * The free asks made in the last `REFILL_MS`, by valve, so that a restart loop gets at most one
 * per valve in that time. A valve with no memory yet keeps the one known of it while configured;
 * after a file that could not be read every configured valve counts as asked at the start.
 */
export function pacingFreeAsks(inputs: PacingInputs): PacingStamps {
  const { memory, buckets, kinds, configState, nowMs } = inputs;
  const recent = (at: number | undefined): at is number =>
    at !== undefined && nowMs - at < REFILL_MS;
  const configured = (valveId: string): boolean => {
    const kind = kinds.get(valveId);
    return kind === "managed" || kind === "releasing" || kind === "frozen";
  };
  const next = new Map<string, number>();
  for (const [valveId, vm] of memory.valves) {
    if (recent(vm.freeAskAt)) next.set(valveId, Math.min(vm.freeAskAt, nowMs));
  }
  // As for the buckets: with an unreadable config nothing known is dropped.
  for (const [valveId, at] of buckets.freeAsks ?? new Map<string, number>()) {
    if (next.has(valveId) || memory.valves.has(valveId) || !recent(at)) continue;
    if (configState !== "ok" || configured(valveId)) next.set(valveId, Math.min(at, nowMs));
  }
  const fallback = buckets.freeAskFallback;
  if (recent(fallback)) {
    for (const valveId of kinds.keys()) {
      if (next.has(valveId) || memory.valves.has(valveId)) continue;
      if (configState !== "ok" || configured(valveId)) next.set(valveId, Math.min(fallback, nowMs));
    }
  }
  return next;
}

/** The buckets that are not full, by valve: a full bucket has no entry. */
export function pacingStamps(inputs: PacingInputs): PacingStamps {
  const { memory, buckets, kinds, configState, nowMs } = inputs;
  const next = new Map<string, number>();
  for (const [valveId, vm] of memory.valves) {
    const stamp = exportBucket(vm, nowMs);
    if (stamp > nowMs) next.set(valveId, stamp);
  }
  // A valve that has no memory yet (its device is not listed yet) keeps what was known of it,
  // while it is configured; with an unreadable config nothing is dropped.
  for (const [valveId, stamp] of buckets.stamps) {
    if (next.has(valveId) || stamp <= nowMs) continue;
    const kind = kinds.get(valveId);
    const configured = kind === "managed" || kind === "releasing" || kind === "frozen";
    if (configState !== "ok" || configured) {
      next.set(valveId, Math.min(stamp, nowMs + BUCKET * REFILL_MS));
    }
  }
  // After a file that could not be read the starting buckets are empty, and the file must say
  // so for every configured valve, also those not listed yet: a rewrite as "all full" would
  // fail open at the next restart.
  if (buckets.fallback > nowMs) {
    const emptyAt = Math.min(buckets.fallback, nowMs + BUCKET * REFILL_MS);
    for (const [valveId, kind] of kinds) {
      const configured = kind === "managed" || kind === "releasing" || kind === "frozen";
      if (!next.has(valveId) && (configured || configState !== "ok")) next.set(valveId, emptyAt);
    }
  }
  return next;
}

/** A saver over `store`, holding an empty file until it is seeded. */
export function createPacingSaver(store: PacingStore, log: RuntimeLog): PacingSaver {
  /** What `pacing.json` holds, undefined when it holds nothing usable. */
  let persisted: Readonly<{ stamps: PacingStamps; freeAsks: PacingStamps }> | undefined = {
    stamps: new Map(),
    freeAsks: new Map(),
  };
  let saveFailed = false;

  const same = (a: PacingStamps | undefined, b: PacingStamps): boolean =>
    a?.size === b.size && [...b].every(([valveId, stamp]) => a.get(valveId) === stamp);

  return {
    seed(next) {
      persisted = next;
    },

    async save(inputs) {
      const next = pacingStamps(inputs);
      const freeAsks = pacingFreeAsks(inputs);
      const computed = { stamps: next, freeAsks };
      if (same(persisted?.stamps, next) && same(persisted?.freeAsks, freeAsks)) return computed;
      try {
        await store.save(next, freeAsks);
        persisted = computed;
        saveFailed = false;
      } catch (error) {
        if (!saveFailed) log.error("saving the write budget failed", { error: errorText(error) });
        saveFailed = true;
      }
      return computed;
    },

    failed() {
      return saveFailed;
    },
  };
}

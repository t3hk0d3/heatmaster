/**
 * The config file, the ledger file, the pacing file, the state file and the readable copy of the
 * originals.
 *
 * Their envelopes: `config.json` `{data}`, `state.json` `{…sections}`, `ledger.json` `{data}`,
 * `pacing.json` `{valves}` and the copies `{data, written_at, heatmaster}`. None holds a version
 * (STYLEGUIDE "Stored data"); the `version` key that 0.9.0 and before wrote is read whatever it
 * holds and ignored. A file without its envelope (no `data`, no `valves`) cannot be read.
 *
 * Beside `state.json` stands an empty marker file: `state.saved`, or `state.ahead` while the state
 * in memory is ahead of the file (`ThermostatStore.markAhead`).
 */

import { constants, copyFile, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import {
  ConfigError,
  EMPTY_LEDGER,
  EMPTY_THERMOSTAT_STATE,
  PROFILES,
  SETTING_KEYS,
  groupOf,
  isLockState,
  ledgerFromRaw,
  ledgerToRaw,
  readThermostatState,
  storedFromRaw,
  storedToRaw,
  thermostatStateToRaw,
} from "@heatmaster/core";
import type {
  ConfigState,
  Ledger,
  StoredConfig,
  ThermostatState,
  ValveRecord,
} from "@heatmaster/core";
import type { Clock } from "./clock.ts";
import { HeatmasterError } from "./errors.ts";

/** The readable copy and the four before it. */
export const COPY_GENERATIONS = 5;

export type StoreDirs = Readonly<{ dataDir: string; publicDir: string }>;

export type ConfigStore = Readonly<{
  /** `reason` says why a file is unreadable (its JSON or its validation), for the log. */
  load(): Promise<
    Readonly<{
      state: ConfigState;
      stored: StoredConfig | undefined;
      reason: string | undefined;
    }>
  >;
  save(stored: StoredConfig, overwriteUnreadable?: boolean): Promise<void>;
  remove(): Promise<void>;
}>;

export type LedgerStore = Readonly<{
  load(expected: boolean): Promise<Ledger | undefined>;
  save(ledger: Ledger): Promise<void>;
  /**
   * Writes the newest of the public copies; those before it move on by one, and the oldest goes. A
   * failure, however often, costs none of them but at most that oldest one.
   */
  writeCopy(ledger: Ledger): Promise<void>;
  importCopy(acceptEmpty?: boolean): Promise<Ledger>;
  copyRecords(): Promise<number>;
  remove(): Promise<void>;
}>;

/** Per valve, when its token bucket is full again (epoch ms); see `exportBucket` in core. */
export type PacingStamps = ReadonlyMap<string, number>;

/**
 * `load` never rejects: no file gives no stamps, a file that cannot be read gives `unreadable`.
 * `save` replaces the whole file. `freeAsks` holds per valve the time of its last free ask (see
 * `importFreeAsk` in core), kept as an optional `freeAskAt` beside `bucketFullAt`; a valve with a
 * free ask and a full bucket is written with `bucketFullAt` equal to it, which reads as full.
 */
export type PacingStore = Readonly<{
  load(): Promise<
    Readonly<{ state: "ok" | "unreadable"; stamps: PacingStamps; freeAsks: PacingStamps }>
  >;
  save(stamps: PacingStamps, freeAsks?: PacingStamps): Promise<void>;
}>;

/**
 * The room states and valve expectations of `state.json` (plan 3a, R10). `load` never rejects: no
 * file is an empty state, a file that cannot be read is `unreadable`, and the store then refuses
 * to `save` until `reset` has set the file aside and saved an empty state. A notice entry or a
 * calendar part of the house that does not read is left out of the state, which the next `save` then
 * writes without it.
 *
 * `markAhead` sets the mark that the state in memory is ahead of `state.json`, for a later start:
 * it renames the marker `state.saved` to `state.ahead`, which needs no space on the disk, or makes
 * `state.ahead` when there is no marker, and flushes the folder. It rejects when the mark could not
 * be set and flushed. `clearAhead` puts the marker back, or makes it when neither file is there.
 * Each does nothing when it was the last of the two to work since the `load`.
 */
export type ThermostatStore = Readonly<{
  /**
   * `reason` says why a file is unreadable (its JSON or its content), for the log. `dropped` lists
   * the paths of what was left out (`house.calendar`, `notices`, `notices.<problem id>`); it is empty
   * when nothing was or the file is unreadable. `ahead` says that the mark was found.
   */
  load(): Promise<
    Readonly<{
      state: "ok" | "unreadable";
      thermostats: ThermostatState;
      reason: string | undefined;
      dropped: readonly string[];
      ahead: boolean;
    }>
  >;
  save(thermostats: ThermostatState): Promise<void>;
  markAhead(): Promise<void>;
  clearAhead(): Promise<void>;
  reset(): Promise<void>;
}>;

/** A store that failed to load, or was never loaded, refuses to write. */
export class StoreLocked extends HeatmasterError {
  constructor(store: "config" | "ledger" | "state") {
    super("store_locked", { store });
  }
}

type File = Readonly<Record<string, unknown>>;

function isFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

/**
 * Writes `content` so that a reader sees the old file or the new one, and flushes it to disk.
 * `beforeReplace` runs once the new content is on the disk, before it takes the place of the old.
 * A failure is the first one, and leaves no part of the new file: on a full disk the next saves,
 * also of other files, need its space.
 */
export async function writeAtomic(
  file: string,
  content: string | Uint8Array,
  beforeReplace: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = temporaryOf(file);
  try {
    const handle = await open(temporary, "w");
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
    await handle.close();
    await beforeReplace();
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await flushFolder(path.dirname(file));
}

function temporaryOf(file: string): string {
  return `${file}.tmp`;
}

/**
 * Removes what a save left behind when the process ended in the middle of it: the temporary files
 * of the stores, by their names, and no other file. To be called before anything saves. Never
 * rejects: one that stays is written over by the next save of its file.
 */
export async function removeLeftovers({ dataDir, publicDir }: StoreDirs): Promise<void> {
  const files = [
    ...["config.json", "ledger.json", "pacing.json", "state.json"].map((name) =>
      path.join(dataDir, name),
    ),
    path.join(publicDir, "originals.json"),
  ];
  for (const file of files) await unlink(temporaryOf(file)).catch(() => undefined);
}

/** Flushes which files a folder holds, under which names, where the platform can. */
async function flushFolder(folder: string): Promise<void> {
  try {
    const directory = await open(folder, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    // Only "this platform cannot flush a directory" is ignored; EIO and the rest surface.
    if (!["EINVAL", "EISDIR", "EPERM", "ENOTSUP", "EBADF"].includes(errnoCode(error) ?? "")) {
      throw error;
    }
  }
}

export function render(document: unknown): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

type Read =
  | Readonly<{ kind: "missing" }>
  | Readonly<{ kind: "unreadable"; reason: string }>
  | Readonly<{ kind: "ok"; file: File }>;

/** A failure as one line of text for the log. */
export function reasonOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * Why a text is not JSON, for the log. Where the parser quotes the text around the fault (in double
 * quotes) the quote is left out, as it may hold a piece of an event's title (H16).
 */
function jsonFaultOf(error: unknown): string {
  const reason = reasonOf(error);
  return reason.includes('"') ? "SyntaxError: the text is not valid JSON" : reason;
}

async function isThere(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
}

/** A file that does not exist is missing; one that exists but is not a JSON object is unreadable. */
export async function readJson(file: string): Promise<Read> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return errnoCode(error) === "ENOENT"
      ? { kind: "missing" }
      : { kind: "unreadable", reason: reasonOf(error) };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isFile(parsed)
      ? { kind: "ok", file: parsed }
      : { kind: "unreadable", reason: "the file holds no JSON object" };
  } catch (error) {
    return { kind: "unreadable", reason: jsonFaultOf(error) };
  }
}

/** `YYYYMMDDTHHMMSSZ`, in UTC. */
function stamp(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(/[-:]/g, "");
}

/** Copies `source` to `<dir>/<kind>.unreadable.<stamp>[-n].json` without replacing anything. */
async function setAside(source: string, kind: string, clock: Clock): Promise<void> {
  const base = `${kind}.unreadable.${stamp(clock.nowMs())}`;
  for (let attempt = 0; ; attempt += 1) {
    const name = attempt === 0 ? `${base}.json` : `${base}-${String(attempt)}.json`;
    try {
      await copyFile(source, path.join(path.dirname(source), name), constants.COPYFILE_EXCL);
      return;
    } catch (error) {
      if (errnoCode(error) === "EEXIST") continue;
      if (errnoCode(error) === "ENOENT") return; // the file went away; nothing to keep
      throw error;
    }
  }
}

/**
 * Whether every original in the record can be written back to a valve: a group that release
 * restores, which is a captured group of its profile, or `child_lock` where the profile has that
 * group and the value is `locked` or `unlocked`; and for the active group a number from 1 to 3 (the
 * Sonoff encoders throw otherwise).
 */
function restorable(record: ValveRecord): boolean {
  const profile = PROFILES.find((p) => p.key === record.profile);
  for (const key of SETTING_KEYS) {
    const value = record.originals[key];
    if (value === undefined || value === null) continue;
    const group = groupOf(key);
    if (group === "schedule") return false;
    if (
      group === "active_group" &&
      !(typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 3)
    ) {
      return false;
    }
    if (profile !== undefined) {
      const spec = Object.values(profile.specs).find((s) =>
        s.groups.some((g) => g.group === group),
      );
      const groupSpec = spec?.groups.find((g) => g.group === group);
      if (group === "child_lock") {
        if (groupSpec === undefined || !isLockState(value)) return false;
      } else if (!groupSpec?.capture) {
        return false;
      }
    }
  }
  return true;
}

function ledgerFromData(data: unknown): Ledger | undefined {
  try {
    const ledger = ledgerFromRaw(data);
    return [...ledger.records.values()].every(restorable) ? ledger : undefined;
  } catch {
    return undefined;
  }
}

/** The config file. */
export function createConfigStore(dataDir: string, clock: Clock): ConfigStore {
  const file = path.join(dataDir, "config.json");
  // `undefined` until a load has finished: a store that was never loaded is locked.
  let state: ConfigState | undefined;

  return {
    async load() {
      const read = await readJson(file);
      if (read.kind === "missing") {
        state = "empty";
        return { state: "empty", stored: undefined, reason: undefined };
      }
      let reason = read.kind === "unreadable" ? read.reason : "";
      if (read.kind === "ok") {
        try {
          const stored = storedFromRaw(read.file.data);
          state = "ok";
          return { state: "ok", stored, reason: undefined };
        } catch (error) {
          reason =
            error instanceof ConfigError
              ? error.issues.map((issue) => `${issue.path}: ${issue.code}`).join("; ")
              : reasonOf(error);
        }
      }
      state = "unreadable";
      return { state: "unreadable", stored: undefined, reason };
    },

    async save(stored, overwriteUnreadable = false) {
      if (state === undefined || (state === "unreadable" && !overwriteUnreadable)) {
        throw new StoreLocked("config");
      }
      const text = render({ data: storedToRaw(stored) });
      if (state === "unreadable") await setAside(file, "config", clock);
      await writeAtomic(file, text);
      state = "ok";
    },

    async remove() {
      if (state === undefined || state === "unreadable") throw new StoreLocked("config");
      await unlink(file).catch((error: unknown) => {
        if (errnoCode(error) !== "ENOENT") throw error;
      });
      state = "empty";
    },
  };
}

export function createLedgerStore(dirs: StoreDirs, clock: Clock, appVersion: string): LedgerStore {
  const file = path.join(dirs.dataDir, "ledger.json");
  const copyName = (generation: number): string =>
    path.join(
      dirs.publicDir,
      generation === 0 ? "originals.json" : `originals.${String(generation)}.json`,
    );
  let locked = true;
  let holdsRecords = false;
  // False until a load or an import has looked at the ledger file.
  let fileKnown = false;

  async function readCopy(generation: number): Promise<Ledger | undefined> {
    const read = await readJson(copyName(generation));
    return read.kind === "ok" ? ledgerFromData(read.file.data) : undefined;
  }

  async function newestCopy(): Promise<Ledger | undefined> {
    for (let generation = 0; generation < COPY_GENERATIONS; generation += 1) {
      const ledger = await readCopy(generation);
      if (ledger !== undefined) return ledger;
    }
    return undefined;
  }

  /**
   * True when there is no copy file, or the newest copy file is readable and holds no record. A
   * newest copy that exists but cannot be read may hide records, so it is not empty.
   */
  async function newestCopyEmpty(): Promise<boolean> {
    for (let generation = 0; generation < COPY_GENERATIONS; generation += 1) {
      const read = await readJson(copyName(generation));
      if (read.kind === "missing") continue;
      return (await readCopy(generation))?.records.size === 0;
    }
    return true;
  }

  /**
   * Moves the older copies on, to the first number that is free; without one the oldest goes. A
   * try that failed in between leaves such a number, so that no number of tries costs a second
   * copy.
   */
  async function moveCopiesOn(): Promise<void> {
    let free = 0;
    while (free < COPY_GENERATIONS - 1 && (await isThere(copyName(free)))) free += 1;
    for (let generation = free; generation >= 1; generation -= 1) {
      await rename(copyName(generation - 1), copyName(generation));
    }
  }

  async function saveLedger(ledger: Ledger): Promise<void> {
    await writeAtomic(file, render({ data: ledgerToRaw(ledger) }));
    holdsRecords = ledger.records.size > 0;
    locked = false;
    fileKnown = true;
  }

  return {
    async load(expected) {
      fileKnown = true;
      const read = await readJson(file);
      holdsRecords = false;
      if (read.kind === "missing") {
        const empty = await newestCopyEmpty();
        if (!expected && empty) {
          locked = false;
          holdsRecords = false;
          return EMPTY_LEDGER;
        }
        locked = true;
        return undefined;
      }
      const ledger = read.kind === "ok" ? ledgerFromData(read.file.data) : undefined;
      if (ledger !== undefined) {
        locked = false;
        holdsRecords = ledger.records.size > 0;
        return ledger;
      }
      locked = true;
      return undefined;
    },

    async save(ledger) {
      if (locked) throw new StoreLocked("ledger");
      await saveLedger(ledger);
    },

    async writeCopy(ledger) {
      if (locked) throw new StoreLocked("ledger");
      const data = ledgerToRaw(ledger);
      const text = render({
        written_at: new Date(clock.nowMs()).toISOString(),
        heatmaster: appVersion,
        data,
      });
      // The older copies move on only once the new one is on the disk, and only for new content:
      // a save that fails is tried at every tick, and must not push them out.
      const newest = await readJson(copyName(0));
      const same =
        newest.kind === "ok" && JSON.stringify(newest.file.data) === JSON.stringify(data);
      await writeAtomic(copyName(0), text, same ? undefined : moveCopiesOn);
    },

    async importCopy(acceptEmpty = false) {
      if (!fileKnown) {
        // Never loaded: look at the file itself and refuse as after a normal load.
        const read = await readJson(file);
        if (read.kind === "ok") {
          holdsRecords = (ledgerFromData(read.file.data)?.records.size ?? 0) > 0;
        }
      }
      if (holdsRecords) throw new HeatmasterError("ledger_readable");
      const copy = (await newestCopy()) ?? (acceptEmpty ? EMPTY_LEDGER : undefined);
      if (copy === undefined) throw new HeatmasterError("no_originals_copy");
      // Whatever file is there is kept; a missing one is skipped.
      await setAside(file, "ledger", clock);
      await saveLedger(copy);
      return copy;
    },

    async copyRecords() {
      return (await newestCopy())?.records.size ?? 0;
    },

    async remove() {
      if (locked) throw new StoreLocked("ledger");
      await unlink(file).catch((error: unknown) => {
        if (errnoCode(error) !== "ENOENT") throw error;
      });
      holdsRecords = false;
    },
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function stampsFromData(data: unknown): Readonly<{ stamps: PacingStamps; freeAsks: PacingStamps }> {
  if (!isFile(data)) throw new Error("the valves are not an object");
  const stamps = new Map<string, number>();
  const freeAsks = new Map<string, number>();
  for (const [valveId, entry] of Object.entries(data)) {
    if (!isFile(entry) || !isFiniteNumber(entry.bucketFullAt)) {
      throw new Error(`the entry of ${valveId} has no bucketFullAt`);
    }
    stamps.set(valveId, entry.bucketFullAt);
    if (entry.freeAskAt === undefined) continue;
    if (!isFiniteNumber(entry.freeAskAt)) {
      throw new Error(`the entry of ${valveId} has a freeAskAt that is not a number`);
    }
    freeAsks.set(valveId, entry.freeAskAt);
  }
  return { stamps, freeAsks };
}

export function createPacingStore(dataDir: string): PacingStore {
  const file = path.join(dataDir, "pacing.json");
  return {
    async load() {
      const read = await readJson(file);
      if (read.kind === "missing") return { state: "ok", stamps: new Map(), freeAsks: new Map() };
      if (read.kind === "ok") {
        try {
          return { state: "ok", ...stampsFromData(read.file.valves) };
        } catch {
          // fall through: unreadable
        }
      }
      return { state: "unreadable", stamps: new Map(), freeAsks: new Map() };
    },

    async save(stamps, freeAsks = new Map()) {
      const valves: Record<string, { bucketFullAt: number; freeAskAt?: number }> = {};
      for (const valveId of [...new Set([...stamps.keys(), ...freeAsks.keys()])].sort()) {
        const freeAskAt = freeAsks.get(valveId);
        const bucketFullAt = stamps.get(valveId) ?? freeAskAt ?? 0;
        valves[valveId] = freeAskAt === undefined ? { bucketFullAt } : { bucketFullAt, freeAskAt };
      }
      await writeAtomic(file, render({ valves }));
    },
  };
}

export function createThermostatStore(dataDir: string, clock: Clock): ThermostatStore {
  const file = path.join(dataDir, "state.json");
  // True until a load found the file readable or missing: an unreadable file is never overwritten.
  let locked = true;
  const savedMarker = path.join(dataDir, "state.saved");
  const aheadMarker = path.join(dataDir, "state.ahead");
  /**
   * The marker this process put in place and flushed; undefined before that and after a failure.
   * One that `load` finds does not count: the look may have failed, or the flush before a restart.
   */
  let marker: string | undefined;

  async function write(thermostats: ThermostatState): Promise<void> {
    await writeAtomic(file, render(thermostatStateToRaw(thermostats)));
  }

  /** Whether the mark is there. One that cannot be looked at counts: it costs one takeover. */
  async function markFound(): Promise<boolean> {
    try {
      await stat(aheadMarker);
      return true;
    } catch (error) {
      return errnoCode(error) !== "ENOENT";
    }
  }

  /** Renames the marker `from` to `to`, or makes `to` when `from` is not there. */
  async function placeMarker(from: string, to: string): Promise<void> {
    if (marker === to) return;
    marker = undefined;
    try {
      await rename(from, to);
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") throw error;
      await mkdir(dataDir, { recursive: true });
      const handle = await open(to, "a");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    await flushFolder(dataDir);
    marker = to;
  }

  return {
    async load() {
      const ahead = await markFound();
      marker = undefined;
      const read = await readJson(file);
      if (read.kind === "missing") {
        locked = false;
        return {
          state: "ok",
          thermostats: EMPTY_THERMOSTAT_STATE,
          reason: undefined,
          dropped: [],
          ahead,
        };
      }
      let reason = read.kind === "unreadable" ? read.reason : "the file holds no valid room state";
      if (read.kind === "ok") {
        try {
          const content = readThermostatState(read.file);
          if (content !== undefined) {
            locked = false;
            const { state: thermostats, dropped } = content;
            return { state: "ok", thermostats, reason: undefined, dropped, ahead };
          }
        } catch (error) {
          reason = reasonOf(error);
        }
      }
      locked = true;
      return {
        state: "unreadable",
        thermostats: EMPTY_THERMOSTAT_STATE,
        reason,
        dropped: [],
        ahead,
      };
    },

    async save(thermostats) {
      if (locked) throw new StoreLocked("state");
      await write(thermostats);
    },

    markAhead: () => placeMarker(savedMarker, aheadMarker),

    clearAhead: () => placeMarker(aheadMarker, savedMarker),

    async reset() {
      // Whatever file is there is kept; a missing one is skipped.
      await setAside(file, "state", clock);
      await write(EMPTY_THERMOSTAT_STATE);
      locked = false;
    },
  };
}

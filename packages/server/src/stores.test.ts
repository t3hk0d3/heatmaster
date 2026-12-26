import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_LEDGER,
  EMPTY_THERMOSTAT_STATE,
  INITIAL_HOUSE_STATE,
  ledgerToRaw,
  thermostatStateToRaw,
} from "@heatmaster/core";
import type { Ledger, Thermostat, ThermostatState, ValveRecord } from "@heatmaster/core";
import { rejectionOf } from "../test/rejection.ts";
import { createManualClock } from "../test/manual-clock.ts";
import {
  ledgerWith,
  overrideState,
  record,
  releasedOnly,
  sampleLedger,
  SAMPLE_OPENING,
  sampleStored,
  sampleThermostats,
  stateV6Thermostats,
} from "../test/store-samples.ts";
import { HeatmasterError } from "./errors.ts";
import {
  COPY_GENERATIONS,
  StoreLocked,
  createConfigStore,
  createLedgerStore,
  createPacingStore,
  createThermostatStore,
  errnoCode,
  removeLeftovers,
  writeAtomic,
} from "./stores.ts";

/** While `code` is set, the flush of a folder fails with it; everything else is the real one. */
const folderFlush = vi.hoisted<{ code: string | undefined }>(() => ({ code: undefined }));
/** While `code` is set, the next `stat` fails with it. */
const nextStat = vi.hoisted<{ code: string | undefined }>(() => ({ code: undefined }));
/** While `code` is set, a rename to a file whose name `to` holds fails with it. */
const renaming = vi.hoisted<{ code: string | undefined; to: string }>(() => ({
  code: undefined,
  to: "",
}));
/** Whether taking a file away fails. */
const unlinking = vi.hoisted<{ code: string | undefined }>(() => ({ code: undefined }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args);
      const { code } = folderFlush;
      if (code !== undefined && (await handle.stat()).isDirectory()) {
        handle.sync = () => Promise.reject(Object.assign(new Error(code), { code }));
      }
      return handle;
    },
    stat: async (file: string) => {
      const { code } = nextStat;
      nextStat.code = undefined;
      if (code !== undefined) throw Object.assign(new Error(code), { code });
      return fs.stat(file);
    },
    rename: async (from: string, to: string) => {
      const { code } = renaming;
      if (code !== undefined && to.endsWith(renaming.to)) {
        throw Object.assign(new Error(code), { code });
      }
      return fs.rename(from, to);
    },
    unlink: async (file: string) => {
      const { code } = unlinking;
      if (code !== undefined) throw Object.assign(new Error(code), { code });
      return fs.unlink(file);
    },
  };
});

const FIXTURES = path.resolve(import.meta.dirname, "../test/fixtures/stores");
const START_MS = 1_700_000_000_000;
const STAMP = "20231114T221320Z";

const folders: string[] = [];
afterEach(() => {
  folderFlush.code = undefined;
  nextStat.code = undefined;
  renaming.code = undefined;
  unlinking.code = undefined;
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporaryFolder(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), "heatmaster-stores-"));
  folders.push(folder);
  return folder;
}

function world() {
  const dataDir = temporaryFolder();
  const publicDir = temporaryFolder();
  const clock = createManualClock(START_MS);
  return {
    dataDir,
    publicDir,
    clock,
    config: createConfigStore(dataDir, clock),
    ledger: createLedgerStore({ dataDir, publicDir }, clock, "9.9.9"),
    dirs: () => ({ dataDir, publicDir }),
    file: (name: string) => path.join(dataDir, name),
    copy: (name: string) => path.join(publicDir, name),
  };
}

function put(file: string, content: unknown): void {
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

/** A ledger file as the current build writes it, or with `version` as 0.9.0 and before did. */
function ledgerFile(ledger: Ledger, version?: unknown): unknown {
  return { ...(version === undefined ? {} : { version }), data: ledgerToRaw(ledger) };
}

function ledgerOf(valveId: string, originals: ValveRecord["originals"]): Ledger {
  return {
    records: new Map([[valveId, record(valveId, originals, "sonoff_trvzb")]]),
    released: [],
  };
}

/** A ledger file whose only record holds the child lock original "bogus". */
function bogusLockFile(): unknown {
  const data = ledgerToRaw(ledgerOf("z2m:0x1", { child_lock: "locked" })) as {
    records: Record<string, { originals: Record<string, unknown> }>;
  };
  const raw = data.records["z2m:0x1"];
  if (raw !== undefined) raw.originals.child_lock = "bogus";
  return { data };
}

/** A readable copy as 0.9.0 and before wrote it (`version` 1), or as the current build does. */
function copyFile(ledger: Ledger, version: unknown = 1): unknown {
  return {
    ...(version === undefined ? {} : { version }),
    written_at: "x",
    heatmaster: "x",
    data: ledgerToRaw(ledger),
  };
}

function fixtureText(name: string): string {
  return readFileSync(path.join(FIXTURES, name), "utf8");
}

function names(dir: string): string[] {
  return readdirSync(dir).sort();
}

function setAsideNames(dir: string, kind: string): string[] {
  return names(dir).filter((n) => n.startsWith(`${kind}.unreadable.`));
}

/** The sample state as a version 3 file held it: no `house`, no `house_holds`, no `heat_outputs`. */
function v3Raw(): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(v4Raw()).filter(([key]) => key !== "house" && key !== "house_holds"),
  );
}

/** The sample state as a version 5 file held it: no `notices`. */
function v5Raw(): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(thermostatStateToRaw(sampleThermostats())).filter(([key]) => key !== "notices"),
  );
}

/** The sample state as a version 4 file held it: no `heat_outputs`, no `notices`. */
function v4Raw(): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(thermostatStateToRaw(sampleThermostats())).filter(
      ([key]) => key !== "heat_outputs" && key !== "notices",
    ),
  );
}

function jsonOf(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

function fixtureJson(name: string): Record<string, unknown> {
  return jsonOf(path.join(FIXTURES, name));
}

/** `document` without its `version` key. */
function withoutVersion(document: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document).filter(([key]) => key !== "version"));
}

/**
 * house-config.v3.json as the current build writes it: no `version` in the envelope or in the
 * config document, no upgrade report (0.9.0 and before kept one; it is read and dropped), and the
 * defaults the fixture leaves out written: the notification settings, the near-home zones and the
 * rule for silent trackers, the end of a vacation by hand, and each room's `heat_request` and
 * `house_modes`.
 */
function currentConfigFile(): Record<string, unknown> {
  type Section = Record<string, unknown>;
  const fixture = fixtureJson("house-config.v3.json");
  const data = fixture.data as Section;
  const config = withoutVersion(data.config as Section);
  const rest = Object.fromEntries(Object.entries(data).filter(([key]) => key !== "upgrade"));
  const rooms = Object.fromEntries(
    Object.entries(config.rooms as Section).map(([areaId, entry]) => [
      areaId,
      { ...(entry as Section), heat_request: "count", house_modes: "follow" },
    ]),
  );
  const written = config.settings as Section;
  const houseModes = written.house_modes as Section;
  const presence = {
    ...(houseModes.presence as Section),
    near_zones: [],
    unreporting: "ignore",
  };
  const settings = {
    ...written,
    house_modes: {
      ...houseModes,
      presence,
      away: { ...(houseModes.away as Section), end_delay_min: 0 },
      vacation: {
        ...(houseModes.vacation as Section),
        end: "either",
        calendar_match: "Vacation",
      },
    },
    notifications: { enabled: true, delay_min: 5, push: [] },
  };
  return { data: { ...rest, config: { ...config, settings, rooms } } };
}

/** The fixture as the current build writes it: the same document without its `version`. */
function currentFile(name: string): Record<string, unknown> {
  return withoutVersion(fixtureJson(name));
}

/** Writing to `file` through its temporary file fails with ENOSPC, as on a full disk. */
function noSpaceFor(file: string): void {
  symlinkSync("/dev/full", `${file}.tmp`);
}

describe("writeAtomic", () => {
  describe("When there is no space left", () => {
    it("rejects with that, keeps the file and leaves nothing that holds space", async () => {
      const w = world();
      put(w.file("a.json"), "old");
      noSpaceFor(w.file("a.json"));
      expect(errnoCode(await rejectionOf(writeAtomic(w.file("a.json"), "new")))).toBe("ENOSPC");
      expect(names(w.dataDir)).toEqual(["a.json"]);
      expect(readFileSync(w.file("a.json"), "utf8")).toBe("old");
    });

    it("rejects with that also when the temporary file cannot be taken away", async () => {
      const w = world();
      noSpaceFor(w.file("a.json"));
      unlinking.code = "EIO";
      expect(errnoCode(await rejectionOf(writeAtomic(w.file("a.json"), "new")))).toBe("ENOSPC");
    });
  });

  describe("When the file cannot be put in place", () => {
    it("rejects with that, keeps the file and leaves nothing that holds space", async () => {
      const w = world();
      put(w.file("a.json"), "old");
      Object.assign(renaming, { code: "EIO", to: "a.json" });
      expect(errnoCode(await rejectionOf(writeAtomic(w.file("a.json"), "new")))).toBe("EIO");
      expect(names(w.dataDir)).toEqual(["a.json"]);
      expect(readFileSync(w.file("a.json"), "utf8")).toBe("old");
    });
  });
});

describe("removeLeftovers", () => {
  describe("With temporary files of the stores and other files", () => {
    it("removes those of the stores' files only", async () => {
      const w = world();
      const left = ["config.json", "ledger.json", "pacing.json", "state.json"];
      for (const name of [...left, "mine.json"]) put(w.file(`${name}.tmp`), "part");
      put(w.file("state.json"), "old");
      put(w.copy("originals.json.tmp"), "part");
      put(w.copy("notes.tmp"), "part");
      await removeLeftovers(w.dirs());
      expect(names(w.dataDir)).toEqual(["mine.json.tmp", "state.json"]);
      expect(names(w.publicDir)).toEqual(["notes.tmp"]);
    });
  });

  describe("With none, with a folder that is missing, or with one that cannot be removed", () => {
    it("resolves", async () => {
      const w = world();
      await removeLeftovers({ dataDir: w.dataDir, publicDir: path.join(w.publicDir, "none") });
      put(w.file("state.json.tmp"), "part");
      unlinking.code = "EIO";
      await expect(removeLeftovers(w.dirs())).resolves.toBeUndefined();
    });
  });
});

describe("ConfigStore", () => {
  describe("load", () => {
    describe("With no file", () => {
      it("returns state empty and no stored config", async () => {
        const w = world();
        expect(await w.config.load()).toEqual({
          state: "empty",
          stored: undefined,
        });
      });
    });

    describe("With a file saved by save", () => {
      it("returns state ok and an equal StoredConfig", async () => {
        const w = world();
        await w.config.load();
        await w.config.save(sampleStored());
        expect(await w.config.load()).toEqual({
          state: "ok",
          stored: sampleStored(),
        });
      });
    });

    describe("With a file that is not valid JSON", () => {
      it("returns state unreadable and no stored config", async () => {
        const w = world();
        put(w.file("config.json"), "{ nope");
        expect(await w.config.load()).toEqual({
          state: "unreadable",
          stored: undefined,
          reason: expect.any(String) as unknown,
        });
      });
    });

    describe("With a file whose data is empty", () => {
      it("returns state unreadable and the file is unchanged", async () => {
        const w = world();
        const text = JSON.stringify({ data: {} });
        put(w.file("config.json"), text);
        expect((await w.config.load()).state).toBe("unreadable");
        expect(readFileSync(w.file("config.json"), "utf8")).toBe(text);
      });
    });

    describe("With a file holding no envelope: the stored document without data (guard)", () => {
      it("returns state unreadable and the file is unchanged", async () => {
        const w = world();
        const text = JSON.stringify(currentConfigFile().data);
        put(w.file("config.json"), text);
        expect((await w.config.load()).state).toBe("unreadable");
        expect(readFileSync(w.file("config.json"), "utf8")).toBe(text);
      });
    });

    describe("With valid JSON that is not a valid config", () => {
      it("returns state unreadable and the file is unchanged", async () => {
        const w = world();
        const text = JSON.stringify({ data: { revision: 1 } });
        put(w.file("config.json"), text);
        expect((await w.config.load()).state).toBe("unreadable");
        expect(readFileSync(w.file("config.json"), "utf8")).toBe(text);
      });
    });

    describe("With a leftover config.json.tmp holding garbage and a good config.json", () => {
      it("returns state ok", async () => {
        const w = world();
        put(w.file("config.json"), fixtureText("house-config.v3.json"));
        put(w.file("config.json.tmp"), "garbage");
        expect((await w.config.load()).state).toBe("ok");
      });
    });

    describe("With the house-config.v3.json fixture", () => {
      it("gives state ok and the same rooms, schedules and settings as 0.9.0 read", async () => {
        const w = world();
        put(w.file("config.json"), fixtureText("house-config.v3.json"));
        const loaded = await w.config.load();
        expect(loaded).toStrictEqual({ state: "ok", stored: sampleStored(), reason: undefined });
        expect(loaded.stored).not.toHaveProperty("upgrade");
      });

      it("writes no config.v3.json beside it on the first save", async () => {
        const w = world();
        put(w.file("config.json"), fixtureText("house-config.v3.json"));
        const { stored } = await w.config.load();
        if (stored === undefined) throw new Error("the fixture loads");
        await w.config.save(stored);
        expect(names(w.dataDir)).toEqual(["config.json"]);
      });
    });

    describe("With a version 3 file without any child_lock key (saved by 0.6.0)", () => {
      it("the house's child lock is off, and the schedules' and rooms' are undefined", async () => {
        const w = world();
        const file: unknown = JSON.parse(
          fixtureText("house-config.v3.json"),
          (key, value: unknown) => (key === "child_lock" ? undefined : value),
        );
        expect(JSON.stringify(file)).not.toContain("child_lock");
        put(w.file("config.json"), file);
        const { state, stored } = await w.config.load();
        expect(state).toBe("ok");
        if (stored === undefined) throw new Error("the file loads");
        const { settings, schedules, rooms } = stored.config;
        expect(settings.childLock).toBe("off");
        expect(schedules.length).toBeGreaterThan(0);
        expect(new Set(schedules.map((schedule) => schedule.childLock))).toEqual(
          new Set([undefined]),
        );
        expect(new Set([...rooms.values()].map((entry) => entry.childLock))).toEqual(
          new Set([undefined]),
        );
      });
    });

    describe("With the fixture's envelope holding version 4, a text or null, or no version", () => {
      it("returns state ok and the same stored config", async () => {
        for (const version of [4, "three", null, undefined]) {
          const w = world();
          put(w.file("config.json"), { ...currentConfigFile(), version });
          expect(await w.config.load(), String(version)).toStrictEqual({
            state: "ok",
            stored: sampleStored(),
            reason: undefined,
          });
        }
      });
    });
  });

  describe("save", () => {
    describe("After a load with no file", () => {
      it("the file holds the stored document in data and no version key, and a second load returns an equal value", async () => {
        const w = world();
        await w.config.load();
        await w.config.save(sampleStored());
        const file = jsonOf(w.file("config.json"));
        expect(file).toEqual(currentConfigFile());
        expect(file).not.toHaveProperty("version");
        expect((await w.config.load()).stored).toEqual(sampleStored());
      });

      it("the data directory is created if it was missing", async () => {
        const w = world();
        const nested = path.join(w.dataDir, "a", "b");
        const store = createConfigStore(nested, w.clock);
        await store.load();
        await store.save(sampleStored());
        expect(existsSync(path.join(nested, "config.json"))).toBe(true);
      });
    });

    describe("After a good load", () => {
      it("the file holds the new document", async () => {
        const w = world();
        put(w.file("config.json"), fixtureText("house-config.v3.json"));
        await w.config.load();
        await w.config.save({ ...sampleStored(), revision: 4 });
        expect((jsonOf(w.file("config.json")).data as Record<string, unknown>).revision).toBe(4);
      });

      it("no file ending in .tmp remains", async () => {
        const w = world();
        await w.config.load();
        await w.config.save(sampleStored());
        expect(names(w.dataDir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
      });
    });

    describe("Before any load", () => {
      it("rejects with StoreLocked and writes nothing", async () => {
        const w = world();
        expect(await rejectionOf(w.config.save(sampleStored()))).toBeInstanceOf(StoreLocked);
        expect(names(w.dataDir)).toEqual([]);
      });
    });

    describe("After an unreadable load", () => {
      it('rejects with StoreLocked (data store "config") and the file is unchanged', async () => {
        const w = world();
        put(w.file("config.json"), "junk");
        await w.config.load();
        const error = await rejectionOf(w.config.save(sampleStored()));
        expect(error).toBeInstanceOf(StoreLocked);
        expect((error as StoreLocked).code).toBe("store_locked");
        expect((error as StoreLocked).data).toEqual({ store: "config" });
        expect(readFileSync(w.file("config.json"), "utf8")).toBe("junk");
      });
    });

    describe("After an unreadable load, with overwriteUnreadable", () => {
      it("the old content exists under config.unreadable.<stamp>.json, byte for byte", async () => {
        const w = world();
        put(w.file("config.json"), "junk\u0000bytes");
        await w.config.load();
        await w.config.save(sampleStored(), true);
        expect(readFileSync(w.file(`config.unreadable.${STAMP}.json`), "utf8")).toBe(
          "junk\u0000bytes",
        );
      });

      it("the new document is saved and later saves work without the flag", async () => {
        const w = world();
        put(w.file("config.json"), "junk");
        await w.config.load();
        await w.config.save(sampleStored(), true);
        await w.config.save({ ...sampleStored(), revision: 5 });
        expect((await w.config.load()).stored?.revision).toBe(5);
      });
    });

    describe("With a set-aside file of the same second already there", () => {
      it("the new one gets the suffix -1", async () => {
        const w = world();
        put(w.file(`config.unreadable.${STAMP}.json`), "older");
        put(w.file("config.json"), "junk");
        await w.config.load();
        await w.config.save(sampleStored(), true);
        expect(readFileSync(w.file(`config.unreadable.${STAMP}-1.json`), "utf8")).toBe("junk");
        expect(readFileSync(w.file(`config.unreadable.${STAMP}.json`), "utf8")).toBe("older");
      });
    });

    describe("After a good load, with overwriteUnreadable", () => {
      it("the document is saved and nothing is set aside", async () => {
        const w = world();
        put(w.file("config.json"), fixtureText("house-config.v3.json"));
        await w.config.load();
        await w.config.save({ ...sampleStored(), revision: 8 }, true);
        expect(setAsideNames(w.dataDir, "config")).toEqual([]);
        expect((await w.config.load()).stored?.revision).toBe(8);
      });
    });

    describe("With a directory standing where config.json.tmp must be written", () => {
      it("rejects with the file system's error and config.json is unchanged", async () => {
        const w = world();
        const text = fixtureText("house-config.v3.json");
        put(w.file("config.json"), text);
        mkdirSync(w.file("config.json.tmp"));
        await w.config.load();
        const error = await rejectionOf(w.config.save({ ...sampleStored(), revision: 9 }));
        expect(error).toBeInstanceOf(Error);
        expect((error as NodeJS.ErrnoException).code).toBe("EISDIR");
        expect(readFileSync(w.file("config.json"), "utf8")).toBe(text);
      });
    });

    describe("Always", () => {
      it("the file on disk holds the document when the promise resolves", async () => {
        const w = world();
        await w.config.load();
        await w.config.save(sampleStored());
        // A fresh store reads what is on disk right after the promise resolved.
        const fresh = createConfigStore(w.dataDir, w.clock);
        expect((await fresh.load()).stored).toEqual(sampleStored());
      });
    });
  });

  describe("remove", () => {
    describe("After a good load", () => {
      it("the config file is gone and a later load returns state empty", async () => {
        const w = world();
        put(w.file("config.json"), fixtureText("house-config.v3.json"));
        await w.config.load();
        await w.config.remove();
        expect(existsSync(w.file("config.json"))).toBe(false);
        expect((await w.config.load()).state).toBe("empty");
      });
    });

    describe("After an unreadable load", () => {
      it("rejects with StoreLocked and the file is unchanged", async () => {
        const w = world();
        put(w.file("config.json"), "junk");
        await w.config.load();
        expect(await rejectionOf(w.config.remove())).toBeInstanceOf(StoreLocked);
        expect(readFileSync(w.file("config.json"), "utf8")).toBe("junk");
      });
    });
  });
});

describe("LedgerStore", () => {
  describe("load", () => {
    describe("With no file, expected false and no readable copy", () => {
      it("returns EMPTY_LEDGER and a later save works", async () => {
        const w = world();
        expect(await w.ledger.load(false)).toEqual(EMPTY_LEDGER);
        await w.ledger.save(sampleLedger());
        expect(existsSync(w.file("ledger.json"))).toBe(true);
      });
    });

    describe("With no file, expected false, and an originals.json that holds one record", () => {
      it("returns undefined and the store is locked", async () => {
        const w = world();
        put(w.copy("originals.json"), copyFile(ledgerWith(1)));
        expect(await w.ledger.load(false)).toBeUndefined();
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With no file, expected false, and an originals.json that holds only released entries", () => {
      it("returns EMPTY_LEDGER and a later save works", async () => {
        const w = world();
        put(w.copy("originals.json"), copyFile(releasedOnly()));
        expect(await w.ledger.load(false)).toEqual(EMPTY_LEDGER);
        await w.ledger.save(EMPTY_LEDGER);
        expect(existsSync(w.file("ledger.json"))).toBe(true);
      });
    });

    describe("With no file, expected false, originals.json unreadable and originals.1.json holding one record", () => {
      it("returns undefined and the store is locked", async () => {
        const w = world();
        put(w.copy("originals.json"), "junk");
        put(w.copy("originals.1.json"), copyFile(ledgerWith(1)));
        expect(await w.ledger.load(false)).toBeUndefined();
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With no file, expected false, and copy files that exist but none is readable", () => {
      it("returns undefined and the store is locked", async () => {
        const w = world();
        put(w.copy("originals.json"), "junk");
        put(w.copy("originals.2.json"), ledgerToRaw(ledgerWith(1)));
        expect(await w.ledger.load(false)).toBeUndefined();
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With no file, expected false, the newest copy unreadable and an older copy holding no record", () => {
      it("returns undefined and the store is locked", async () => {
        const w = world();
        put(w.copy("originals.json"), "junk");
        put(w.copy("originals.1.json"), copyFile(EMPTY_LEDGER));
        expect(await w.ledger.load(false)).toBeUndefined();
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With no file and expected true", () => {
      it("returns undefined and the store is locked", async () => {
        const w = world();
        expect(await w.ledger.load(true)).toBeUndefined();
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With a saved ledger holding a record with an unknown original and a released record", () => {
      it("returns an equal Ledger", async () => {
        const w = world();
        await w.ledger.load(false);
        await w.ledger.save(sampleLedger());
        const fresh = createLedgerStore(
          { dataDir: w.dataDir, publicDir: w.publicDir },
          w.clock,
          "9.9.9",
        );
        expect(await fresh.load(true)).toEqual(sampleLedger());
      });
    });

    describe("With a file that is not valid JSON, holds no envelope, or holds a document of the wrong shape", () => {
      const cases: [string, string][] = [
        ["not valid JSON", "{ nope"],
        ["no envelope (no data)", JSON.stringify(ledgerToRaw(sampleLedger()))],
        ["a wrong shape", JSON.stringify({ data: { records: [], released: [] } })],
      ];
      for (const [label, text] of cases) {
        it(`${label}: returns undefined, the store is locked and the file is unchanged`, async () => {
          const w = world();
          put(w.file("ledger.json"), text);
          expect(await w.ledger.load(false)).toBeUndefined();
          expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
          expect(readFileSync(w.file("ledger.json"), "utf8")).toBe(text);
        });
      }
    });

    describe("With a file holding version 1, 2, a text or null", () => {
      it("returns the ledger and ignores the key", async () => {
        for (const version of [1, 2, "one", null]) {
          const w = world();
          put(w.file("ledger.json"), ledgerFile(sampleLedger(), version));
          expect(await w.ledger.load(true), String(version)).toEqual(sampleLedger());
        }
      });
    });

    describe("With a ledger whose record holds originals.child_lock locked, on a TRVZB", () => {
      const ledger = ledgerOf("z2m:0x1", { child_lock: "locked" });
      it("returns an equal Ledger", async () => {
        const w = world();
        put(w.file("ledger.json"), ledgerFile(ledger));
        expect(await w.ledger.load(false)).toEqual(ledger);
      });
      it("leaves the store open: a later save works", async () => {
        const w = world();
        put(w.file("ledger.json"), ledgerFile(ledger));
        await w.ledger.load(false);
        await w.ledger.save(ledger);
        expect(await w.ledger.load(true)).toEqual(ledger);
      });
    });

    describe('With a ledger whose record holds originals.child_lock "bogus"', () => {
      it("returns undefined", async () => {
        const w = world();
        put(w.file("ledger.json"), bogusLockFile());
        expect(await w.ledger.load(false)).toBeUndefined();
      });
      it("locks the store", async () => {
        const w = world();
        put(w.file("ledger.json"), bogusLockFile());
        await w.ledger.load(false);
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With a ledger whose originals cannot be written back to a valve", () => {
      const bad: [string, Ledger][] = [
        [
          "an active group of 4",
          { records: new Map([["z2m:0x1", record("z2m:0x1", { active_group: 4 })]]), released: [] },
        ],
        [
          "an active group on a TRVZB",
          {
            records: new Map([["z2m:0x1", record("z2m:0x1", { active_group: 1 }, "sonoff_trvzb")]]),
            released: [],
          },
        ],
      ];
      for (const [label, ledger] of bad) {
        it(`${label}: returns undefined and the store is locked`, async () => {
          const w = world();
          put(w.file("ledger.json"), ledgerFile(ledger));
          expect(await w.ledger.load(false)).toBeUndefined();
          expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
        });
      }
    });

    describe("With the fixture ledger.v1.json", () => {
      it("returns the expected Ledger", async () => {
        const w = world();
        put(w.file("ledger.json"), fixtureText("ledger.v1.json"));
        expect(await w.ledger.load(false)).toEqual(sampleLedger());
      });
    });
  });

  describe("save", () => {
    describe("After a good load", () => {
      it("the file holds the ledger in data and no version key, and a second load returns an equal value", async () => {
        const w = world();
        await w.ledger.load(false);
        await w.ledger.save(sampleLedger());
        expect(jsonOf(w.file("ledger.json"))).toEqual(currentFile("ledger.v1.json"));
        expect(await w.ledger.load(true)).toEqual(sampleLedger());
      });
    });

    describe("After an unreadable load", () => {
      it('rejects with StoreLocked (data store "ledger") and writes nothing', async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        await w.ledger.load(false);
        const error = await rejectionOf(w.ledger.save(sampleLedger()));
        expect(error).toBeInstanceOf(StoreLocked);
        expect((error as StoreLocked).data).toEqual({ store: "ledger" });
        expect(names(w.dataDir)).toEqual(["ledger.json"]);
        expect(readFileSync(w.file("ledger.json"), "utf8")).toBe("junk");
      });
    });

    describe("Before any load", () => {
      it("rejects with StoreLocked and writes nothing", async () => {
        const w = world();
        expect(await rejectionOf(w.ledger.save(sampleLedger()))).toBeInstanceOf(StoreLocked);
        expect(names(w.dataDir)).toEqual([]);
      });
    });
  });

  describe("writeCopy", () => {
    describe("Always", () => {
      it("originals.json holds written_at from the clock, the app version and the ledger, and no version key, in indented JSON", async () => {
        const w = world();
        await w.ledger.load(false);
        await w.ledger.writeCopy(sampleLedger());
        const text = readFileSync(w.copy("originals.json"), "utf8");
        const document: unknown = JSON.parse(text);
        expect(text).toBe(`${JSON.stringify(document, null, 2)}\n`);
        expect(document).toEqual({
          ...currentFile("originals.v1.json"),
          written_at: "2023-11-14T22:13:20.000Z",
          heatmaster: "9.9.9",
        });
      });

      it("the public directory is created if it was missing", async () => {
        const w = world();
        const nested = path.join(w.publicDir, "x", "y");
        const store = createLedgerStore({ dataDir: w.dataDir, publicDir: nested }, w.clock, "1");
        await store.load(false);
        await store.writeCopy(EMPTY_LEDGER);
        expect(existsSync(path.join(nested, "originals.json"))).toBe(true);
      });
    });

    describe("With one earlier copy", () => {
      it("the earlier copy is now originals.1.json", async () => {
        const w = world();
        await w.ledger.load(false);
        await w.ledger.writeCopy(ledgerWith(1));
        const first = readFileSync(w.copy("originals.json"), "utf8");
        w.clock.advance(1000);
        await w.ledger.writeCopy(ledgerWith(2));
        expect(readFileSync(w.copy("originals.1.json"), "utf8")).toBe(first);
        expect(await w.ledger.copyRecords()).toBe(2);
      });
    });

    describe("With five earlier copies", () => {
      it("originals.4.json is the oldest kept and no sixth file exists", async () => {
        const w = world();
        await w.ledger.load(false);
        for (let n = 1; n <= 6; n += 1) await w.ledger.writeCopy(ledgerWith(n));
        expect(names(w.publicDir)).toEqual([
          "originals.1.json",
          "originals.2.json",
          "originals.3.json",
          "originals.4.json",
          "originals.json",
        ]);
        expect(COPY_GENERATIONS).toBe(5);
        const size = (name: string): number =>
          Object.keys((jsonOf(w.copy(name)).data as { records: object }).records).length;
        expect(size("originals.json")).toBe(6);
        expect(size("originals.4.json")).toBe(2);
      });
    });

    describe("With many tries that fail", () => {
      const OLDER = ["originals.json", "originals.1.json", "originals.2.json", "originals.3.json"];

      /** Five copies; `reads` gives how many records each holds, the newest first. */
      async function fiveCopies() {
        const w = world();
        await w.ledger.load(false);
        for (let n = 1; n <= 5; n += 1) await w.ledger.writeCopy(ledgerWith(n));
        const reads = (): unknown[] =>
          [...OLDER, "originals.4.json"].map((name) =>
            existsSync(w.copy(name))
              ? Object.keys((jsonOf(w.copy(name)).data as { records: object }).records).length
              : undefined,
          );
        expect(reads()).toEqual([5, 4, 3, 2, 1]);
        return { ...w, reads };
      }

      it("on a full disk every copy stays where it is", async () => {
        const w = await fiveCopies();
        for (let attempt = 0; attempt < 6; attempt += 1) {
          noSpaceFor(w.copy("originals.json"));
          expect(errnoCode(await rejectionOf(w.ledger.writeCopy(ledgerWith(6))))).toBe("ENOSPC");
        }
        expect(w.reads()).toEqual([5, 4, 3, 2, 1]);
        await w.ledger.writeCopy(ledgerWith(6));
        expect(w.reads()).toEqual([6, 5, 4, 3, 2]);
      });

      it("when the new one cannot be put in place, only the oldest goes, once", async () => {
        const w = await fiveCopies();
        Object.assign(renaming, { code: "EIO", to: "originals.json" });
        for (let attempt = 0; attempt < 6; attempt += 1) {
          expect(errnoCode(await rejectionOf(w.ledger.writeCopy(ledgerWith(6))))).toBe("EIO");
        }
        expect(w.reads()).toEqual([undefined, 5, 4, 3, 2]);
        renaming.code = undefined;
        await w.ledger.writeCopy(ledgerWith(6));
        expect(w.reads()).toEqual([6, 5, 4, 3, 2]);
      });

      it("when the folder cannot be flushed, the same copy does not push the older ones out", async () => {
        const w = await fiveCopies();
        folderFlush.code = "EIO";
        for (let attempt = 0; attempt < 6; attempt += 1) {
          expect(errnoCode(await rejectionOf(w.ledger.writeCopy(ledgerWith(6))))).toBe("EIO");
        }
        expect(w.reads()).toEqual([6, 5, 4, 3, 2]);
      });
    });

    describe("After an unreadable ledger load", () => {
      it("rejects with StoreLocked and writes nothing", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        await w.ledger.load(false);
        expect(await rejectionOf(w.ledger.writeCopy(sampleLedger()))).toBeInstanceOf(StoreLocked);
        expect(names(w.publicDir)).toEqual([]);
      });
    });
  });

  describe("importCopy", () => {
    describe("With an unreadable ledger file and a good originals.json", () => {
      it("the unreadable file exists under ledger.unreadable.<stamp>.json", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        put(w.copy("originals.json"), copyFile(sampleLedger()));
        await w.ledger.load(false);
        await w.ledger.importCopy();
        expect(readFileSync(w.file(`ledger.unreadable.${STAMP}.json`), "utf8")).toBe("junk");
      });

      it("the ledger is saved and returned, and later saves work", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        put(w.copy("originals.json"), copyFile(sampleLedger()));
        await w.ledger.load(false);
        expect(await w.ledger.importCopy()).toEqual(sampleLedger());
        expect(await createLedgerStore(w.dirs(), w.clock, "1").load(true)).toEqual(sampleLedger());
        await w.ledger.save(ledgerWith(1));
      });
    });

    describe("With a missing ledger that was expected, and a good originals.json", () => {
      it("the ledger is saved and returned, and nothing is set aside", async () => {
        const w = world();
        put(w.copy("originals.json"), copyFile(sampleLedger()));
        await w.ledger.load(true);
        expect(await w.ledger.importCopy()).toEqual(sampleLedger());
        expect(setAsideNames(w.dataDir, "ledger")).toEqual([]);
        expect(existsSync(w.file("ledger.json"))).toBe(true);
      });
    });

    describe("With the newest copy saved without version and four older copies with version 1", () => {
      it("imports the newest copy", async () => {
        const w = world();
        put(w.copy("originals.json"), copyFile(ledgerWith(5), undefined));
        for (let generation = 1; generation < COPY_GENERATIONS; generation += 1) {
          put(w.copy(`originals.${String(generation)}.json`), copyFile(ledgerWith(5 - generation)));
        }
        await w.ledger.load(true);
        expect(await w.ledger.importCopy()).toEqual(ledgerWith(5));
      });
    });

    describe("With the newest copy unreadable and the next one holding version 1", () => {
      it("imports the next one", async () => {
        const w = world();
        put(w.copy("originals.json"), { written_at: "x", heatmaster: "x", data: { records: [] } });
        put(w.copy("originals.1.json"), copyFile(ledgerWith(3), 1));
        await w.ledger.load(true);
        expect(await w.ledger.importCopy()).toEqual(ledgerWith(3));
      });
    });

    describe("With originals.json unreadable and originals.1.json good", () => {
      it("uses originals.1.json", async () => {
        const w = world();
        put(w.copy("originals.json"), "junk");
        put(w.copy("originals.1.json"), copyFile(ledgerWith(1)));
        await w.ledger.load(true);
        expect((await w.ledger.importCopy()).records.size).toBe(1);
      });
    });

    describe("With originals.json missing and originals.2.json good", () => {
      it("uses originals.2.json", async () => {
        const w = world();
        put(w.copy("originals.2.json"), copyFile(ledgerWith(2)));
        await w.ledger.load(true);
        expect((await w.ledger.importCopy()).records.size).toBe(2);
      });
    });

    describe("With no ledger and a copy whose record holds originals.child_lock unlocked", () => {
      it("returns a Ledger equal to the copy", async () => {
        const w = world();
        const copy = ledgerOf("z2m:0x1", { child_lock: "unlocked" });
        put(w.file("ledger.json"), "junk");
        put(w.copy("originals.json"), copyFile(copy));
        await w.ledger.load(false);
        expect(await w.ledger.importCopy()).toEqual(copy);
      });
    });

    describe('With no ledger and the only copy\'s record holding originals.child_lock "bogus"', () => {
      it("refuses with no_originals_copy", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        put(w.copy("originals.json"), {
          written_at: "x",
          heatmaster: "x",
          data: (bogusLockFile() as { data: unknown }).data,
        });
        await w.ledger.load(false);
        const error = await rejectionOf(w.ledger.importCopy());
        expect((error as HeatmasterError).code).toBe("no_originals_copy");
      });
    });

    describe("With the fixture originals.v1.json", () => {
      it("returns the expected Ledger", async () => {
        const w = world();
        put(w.copy("originals.json"), fixtureText("originals.v1.json"));
        await w.ledger.load(true);
        expect(await w.ledger.importCopy()).toEqual(sampleLedger());
      });
    });

    describe("With no readable copy", () => {
      it("rejects with HeatmasterError no_originals_copy and changes nothing", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        await w.ledger.load(false);
        const error = await rejectionOf(w.ledger.importCopy());
        expect(error).toBeInstanceOf(HeatmasterError);
        expect((error as HeatmasterError).code).toBe("no_originals_copy");
        expect(names(w.dataDir)).toEqual(["ledger.json"]);
        expect(readFileSync(w.file("ledger.json"), "utf8")).toBe("junk");
        expect(await rejectionOf(w.ledger.save(EMPTY_LEDGER))).toBeInstanceOf(StoreLocked);
      });
    });

    describe("With no readable copy and acceptEmpty", () => {
      it("the unreadable file is set aside, an empty ledger is saved and returned, and later saves work", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        await w.ledger.load(false);
        expect(await w.ledger.importCopy(true)).toEqual(EMPTY_LEDGER);
        expect(readFileSync(w.file(`ledger.unreadable.${STAMP}.json`), "utf8")).toBe("junk");
        expect(await createLedgerStore(w.dirs(), w.clock, "1").load(true)).toEqual(EMPTY_LEDGER);
        await w.ledger.save(ledgerWith(1));
      });
    });

    describe("With a ledger that loaded normally and holds records", () => {
      it("rejects with HeatmasterError ledger_readable and changes nothing", async () => {
        const w = world();
        const text = JSON.stringify(ledgerFile(sampleLedger()));
        put(w.file("ledger.json"), text);
        put(w.copy("originals.json"), copyFile(ledgerWith(1)));
        await w.ledger.load(false);
        const error = await rejectionOf(w.ledger.importCopy());
        expect((error as HeatmasterError).code).toBe("ledger_readable");
        expect(readFileSync(w.file("ledger.json"), "utf8")).toBe(text);
        expect(names(w.dataDir)).toEqual(["ledger.json"]);
      });
    });

    describe("With a ledger that loaded normally and is empty, and a good originals.json", () => {
      it("the copy's ledger is saved and returned", async () => {
        const w = world();
        put(w.file("ledger.json"), ledgerFile(EMPTY_LEDGER));
        put(w.copy("originals.json"), copyFile(ledgerWith(1)));
        expect(await w.ledger.load(false)).toEqual(EMPTY_LEDGER);
        expect((await w.ledger.importCopy()).records.size).toBe(1);
        expect(await createLedgerStore(w.dirs(), w.clock, "1").load(false)).toEqual(ledgerWith(1));
      });

      it("the old ledger file exists under ledger.unreadable.<stamp>.json", async () => {
        const w = world();
        const old = { records: new Map(), released: releasedOnly().released };
        const text = JSON.stringify(ledgerFile(old));
        put(w.file("ledger.json"), text);
        put(w.copy("originals.json"), copyFile(ledgerWith(1)));
        await w.ledger.load(false);
        await w.ledger.importCopy();
        expect(readFileSync(w.file(`ledger.unreadable.${STAMP}.json`), "utf8")).toBe(text);
      });
    });

    describe("Before any load, with a ledger file that holds records", () => {
      it("rejects with ledger_readable and changes nothing", async () => {
        const w = world();
        const text = JSON.stringify(ledgerFile(sampleLedger()));
        put(w.file("ledger.json"), text);
        put(w.copy("originals.json"), copyFile(ledgerWith(1)));
        const error = await rejectionOf(w.ledger.importCopy());
        expect((error as HeatmasterError).code).toBe("ledger_readable");
        expect(names(w.dataDir)).toEqual(["ledger.json"]);
        expect(readFileSync(w.file("ledger.json"), "utf8")).toBe(text);
      });
    });

    describe("With no ledger file, expected false, and an originals.json that holds one record (the store is locked)", () => {
      it("the copy's ledger is saved and returned, and later saves work", async () => {
        const w = world();
        put(w.copy("originals.json"), copyFile(ledgerWith(1)));
        expect(await w.ledger.load(false)).toBeUndefined();
        expect(await w.ledger.importCopy()).toEqual(ledgerWith(1));
        expect(await createLedgerStore(w.dirs(), w.clock, "1").load(true)).toEqual(ledgerWith(1));
        await w.ledger.save(ledgerWith(2));
        expect(await createLedgerStore(w.dirs(), w.clock, "1").load(true)).toEqual(ledgerWith(2));
      });
    });
  });

  describe("copyRecords", () => {
    describe("With an originals.json that holds two records and one released entry", () => {
      it("returns 2", async () => {
        const w = world();
        const ledger: Ledger = { ...ledgerWith(2), released: releasedOnly().released };
        put(w.copy("originals.json"), copyFile(ledger));
        expect(await w.ledger.copyRecords()).toBe(2);
      });
    });

    describe("With originals.json unreadable and originals.1.json holding one record", () => {
      it("returns 1", async () => {
        const w = world();
        put(w.copy("originals.json"), "junk");
        put(w.copy("originals.1.json"), copyFile(ledgerWith(1)));
        expect(await w.ledger.copyRecords()).toBe(1);
      });
    });

    describe("With no readable copy", () => {
      it("returns 0", async () => {
        const w = world();
        expect(await w.ledger.copyRecords()).toBe(0);
      });
    });

    describe("After an unreadable ledger load", () => {
      it("still returns the number, and changes no file", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        put(w.copy("originals.json"), copyFile(ledgerWith(3)));
        await w.ledger.load(false);
        const before = [names(w.dataDir), names(w.publicDir)];
        expect(await w.ledger.copyRecords()).toBe(3);
        expect([names(w.dataDir), names(w.publicDir)]).toEqual(before);
      });
    });
  });

  describe("remove", () => {
    describe("After a good load", () => {
      it("the ledger file is gone and the readable copies remain", async () => {
        const w = world();
        await w.ledger.load(false);
        await w.ledger.save(ledgerWith(1));
        await w.ledger.writeCopy(ledgerWith(1));
        await w.ledger.remove();
        expect(existsSync(w.file("ledger.json"))).toBe(false);
        expect(existsSync(w.copy("originals.json"))).toBe(true);
      });

      it("the store then behaves as after loading a missing file", async () => {
        const w = world();
        await w.ledger.load(false);
        await w.ledger.save(ledgerWith(1));
        await w.ledger.writeCopy(ledgerWith(1));
        await w.ledger.remove();
        await w.ledger.save(EMPTY_LEDGER);
        expect(existsSync(w.file("ledger.json"))).toBe(true);
      });
    });

    describe("After an unreadable load", () => {
      it("rejects with StoreLocked and the file is unchanged", async () => {
        const w = world();
        put(w.file("ledger.json"), "junk");
        await w.ledger.load(false);
        expect(await rejectionOf(w.ledger.remove())).toBeInstanceOf(StoreLocked);
        expect(readFileSync(w.file("ledger.json"), "utf8")).toBe("junk");
      });
    });
  });
});

describe("stores — pacing.json", () => {
  describe("With the pacing.v1.json fixture", () => {
    it("loads its stamps", async () => {
      const w = world();
      put(w.file("pacing.json"), fixtureText("pacing.v1.json"));
      const loaded = await createPacingStore(w.dataDir).load();
      expect(loaded.state).toBe("ok");
      expect([...loaded.stamps]).toEqual([
        ["z2m:0x00124b0012345678", 1_700_003_600_000],
        ["z2m:0x00124b00abcdef01", 1_700_007_200_000],
      ]);
    });
  });
  const STAMPS = new Map([
    ["z2m:a", START_MS + 3_600_000],
    ["z2m:b", START_MS + 7_200_000],
  ]);
  describe("load", () => {
    describe("With no file", () => {
      it("returns no entries (all buckets full)", async () => {
        const w = world();
        const loaded = await createPacingStore(w.dataDir).load();
        expect(loaded.state).toBe("ok");
        expect(loaded.stamps.size).toBe(0);
      });
    });
    describe("With an invalid file", () => {
      it.each([
        ["not JSON", "{ not json"],
        ["not an object", "[1]"],
        ["no envelope (no valves)", { version: 1 }],
        ["no envelope (the valves at the top)", { a: { bucketFullAt: START_MS } }],
        ["an entry without bucketFullAt", { version: 1, valves: { a: {} } }],
        [
          "a bucketFullAt that is not a number",
          { version: 1, valves: { a: { bucketFullAt: "x" } } },
        ],
        [
          "a bucketFullAt that is not finite",
          { version: 1, valves: { a: { bucketFullAt: null } } },
        ],
        [
          "a freeAskAt that is not a finite number",
          { version: 1, valves: { a: { bucketFullAt: 0, freeAskAt: "x" } } },
        ],
      ])(
        "reports unreadable (%s); the caller starts with empty buckets",
        async (_name, content) => {
          const w = world();
          put(w.file("pacing.json"), content);
          const loaded = await createPacingStore(w.dataDir).load();
          expect(loaded.state).toBe("unreadable");
          expect(loaded.stamps.size).toBe(0);
        },
      );
    });
    describe("With an entry holding freeAskAt and one without", () => {
      it("loads the free ask of the first only", async () => {
        const w = world();
        put(w.file("pacing.json"), {
          valves: {
            a: { bucketFullAt: START_MS, freeAskAt: START_MS - 60_000 },
            b: { bucketFullAt: START_MS },
          },
        });
        const loaded = await createPacingStore(w.dataDir).load();
        expect(loaded.state).toBe("ok");
        expect([...loaded.freeAsks]).toEqual([["a", START_MS - 60_000]]);
        expect(loaded.stamps.size).toBe(2);
      });
    });
    describe("With any version, or none", () => {
      it.each([0, 1, 2, "1", null, undefined])(
        "loads the stamps and ignores the key (version %s)",
        async (version) => {
          const w = world();
          put(w.file("pacing.json"), { version, valves: { a: { bucketFullAt: START_MS } } });
          const loaded = await createPacingStore(w.dataDir).load();
          expect([loaded.state, [...loaded.stamps]]).toEqual(["ok", [["a", START_MS]]]);
        },
      );
    });
  });

  describe("save", () => {
    it("writes atomically: the file holds the document and no .tmp file remains", async () => {
      const w = world();
      await createPacingStore(w.dataDir).save(STAMPS);
      expect(jsonOf(w.file("pacing.json"))).toEqual({
        valves: {
          "z2m:a": { bucketFullAt: START_MS + 3_600_000 },
          "z2m:b": { bucketFullAt: START_MS + 7_200_000 },
        },
      });
      expect(names(w.dataDir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    });
    it("with a directory standing where pacing.json.tmp must be written, rejects and leaves the old file", async () => {
      const w = world();
      const store = createPacingStore(w.dataDir);
      await store.save(STAMPS);
      const before = readFileSync(w.file("pacing.json"), "utf8");
      mkdirSync(w.file("pacing.json.tmp"));
      const error = await rejectionOf(store.save(new Map([["z2m:c", START_MS]])));
      expect((error as NodeJS.ErrnoException).code).toBe("EISDIR");
      expect(readFileSync(w.file("pacing.json"), "utf8")).toBe(before);
    });
    it("with free asks, writes freeAskAt beside bucketFullAt; a valve with a free ask only gets it as its bucketFullAt (a full bucket)", async () => {
      const w = world();
      await createPacingStore(w.dataDir).save(
        STAMPS,
        new Map([
          ["z2m:a", START_MS - 60_000],
          ["z2m:c", START_MS - 120_000],
        ]),
      );
      expect(jsonOf(w.file("pacing.json"))).toEqual({
        valves: {
          "z2m:a": { bucketFullAt: START_MS + 3_600_000, freeAskAt: START_MS - 60_000 },
          "z2m:b": { bucketFullAt: START_MS + 7_200_000 },
          "z2m:c": { bucketFullAt: START_MS - 120_000, freeAskAt: START_MS - 120_000 },
        },
      });
    });
    it("round trip save -> load returns the same free asks", async () => {
      const w = world();
      const freeAsks = new Map([["z2m:a", START_MS - 60_000]]);
      await createPacingStore(w.dataDir).save(STAMPS, freeAsks);
      const loaded = await createPacingStore(w.dataDir).load();
      expect(new Map(loaded.freeAsks)).toEqual(freeAsks);
      expect(new Map(loaded.stamps)).toEqual(STAMPS);
    });
    it("round trip save -> load returns the same stamps", async () => {
      const w = world();
      const store = createPacingStore(w.dataDir);
      await store.save(STAMPS);
      const loaded = await createPacingStore(w.dataDir).load();
      expect(loaded.state).toBe("ok");
      expect(new Map(loaded.stamps)).toEqual(STAMPS);
    });
  });
});

describe("stores", () => {
  describe("createThermostatStore", () => {
    const stateFile = (w: ReturnType<typeof world>): string => w.file("state.json");
    const store = (w: ReturnType<typeof world>) => createThermostatStore(w.dataDir, w.clock);
    /** A data folder that holds only this marker file, or nothing. */
    const marked = (marker?: "state.saved" | "state.ahead") => {
      const w = world();
      if (marker !== undefined) put(w.file(marker), "");
      return { ...w, state: store(w), restarted: () => store(w) };
    };

    describe("load", () => {
      describe("With no file", () => {
        it("ok and empty", async () => {
          const w = world();
          expect(await store(w).load()).toEqual({
            state: "ok",
            thermostats: EMPTY_THERMOSTAT_STATE,
            dropped: [],
            ahead: false,
          });
        });
      });
      describe("With a valid file holding an override", () => {
        it("ok with that override", async () => {
          const w = world();
          put(stateFile(w), { version: 6, ...thermostatStateToRaw(overrideState()) });
          expect(await store(w).load()).toEqual({
            state: "ok",
            thermostats: overrideState(),
            dropped: [],
            ahead: false,
          });
        });
      });
      describe("With a version 1 file holding an override", () => {
        it("ok with that override and no opening", async () => {
          const w = world();
          const { rooms, valves } = thermostatStateToRaw(overrideState());
          put(stateFile(w), { version: 1, rooms, valves });
          expect(await store(w).load()).toEqual({
            state: "ok",
            thermostats: overrideState(),
            dropped: [],
            ahead: false,
          });
        });
      });
      describe("With a version 2 file holding an opening", () => {
        it("ok with that opening", async () => {
          const w = world();
          const { rooms, valves, windows } = thermostatStateToRaw(sampleThermostats());
          put(stateFile(w), { version: 2, rooms, valves, windows });
          const loaded = await store(w).load();
          expect(loaded.thermostats.windows).toEqual(new Map([["office", SAMPLE_OPENING]]));
        });
      });
      describe("With a v2 state file", () => {
        it("loads it with no force, no gate and no hold", async () => {
          const w = world();
          const { rooms, valves, windows } = thermostatStateToRaw(sampleThermostats());
          put(stateFile(w), { version: 2, rooms, valves, windows });
          const loaded = await store(w).load();
          expect([loaded.state, loaded.thermostats.season, loaded.thermostats.holds]).toEqual([
            "ok",
            { forced: undefined, gate: undefined },
            new Map(),
          ]);
        });
      });
      describe("With a v3 file with a force, a gate and a hold", () => {
        it("loads them", async () => {
          const w = world();
          put(stateFile(w), { version: 3, ...v3Raw() });
          const loaded = await store(w).load();
          expect([loaded.thermostats.season, loaded.thermostats.holds]).toEqual([
            sampleThermostats().season,
            sampleThermostats().holds,
          ]);
        });
      });
      describe("With a v3 state file", () => {
        it("loads it home, untracked, with no house hold", async () => {
          const w = world();
          put(stateFile(w), { version: 3, ...v3Raw() });
          const loaded = await store(w).load();
          expect([loaded.state, loaded.thermostats.house, loaded.thermostats.houseHolds]).toEqual([
            "ok",
            INITIAL_HOUSE_STATE,
            new Map(),
          ]);
        });
      });
      describe("With a v4 file with a house and a house hold", () => {
        it("loads them", async () => {
          const w = world();
          put(stateFile(w), { version: 4, ...v4Raw() });
          const loaded = await store(w).load();
          expect([loaded.thermostats.house, loaded.thermostats.houseHolds]).toEqual([
            sampleThermostats().house,
            sampleThermostats().houseHolds,
          ]);
        });
      });
      describe("With a 0.7.0 state.json (version 4)", () => {
        it("loads with no heat output entry", async () => {
          const w = world();
          put(stateFile(w), fixtureText("state.v4.json"));
          const loaded = await store(w).load();
          expect([loaded.state, loaded.thermostats.rooms, loaded.thermostats.heatOutputs]).toEqual([
            "ok",
            overrideState().rooms,
            new Map(),
          ]);
        });
      });
      describe("With a v5 file with heat outputs", () => {
        it("loads them, with notices empty", async () => {
          const w = world();
          put(stateFile(w), { version: 5, ...v5Raw() });
          const loaded = await store(w).load();
          expect([loaded.thermostats.heatOutputs, loaded.thermostats.notices]).toEqual([
            sampleThermostats().heatOutputs,
            new Map(),
          ]);
        });
        it("saves it without a version key and with notices {}", async () => {
          const w = world();
          put(stateFile(w), { version: 5, ...v5Raw() });
          const reread = store(w);
          const loaded = await reread.load();
          await reread.save(loaded.thermostats);
          expect(jsonOf(stateFile(w))).not.toHaveProperty("version");
          expect(jsonOf(stateFile(w)).notices).toEqual({});
        });
      });
      describe("With a v6 file holding a notice entry", () => {
        it("round-trips it", async () => {
          const w = world();
          put(stateFile(w), { version: 6, ...thermostatStateToRaw(sampleThermostats()) });
          const loaded = await store(w).load();
          expect(loaded.thermostats.notices).toEqual(sampleThermostats().notices);
          expect(loaded.thermostats.notices.size).toBeGreaterThan(0);
        });
      });
      describe("With state.v6.json edited to hold one malformed notice entry", () => {
        const BAD_ID = "sensor_stale:sensor:ha:sensor.study_temperature";
        /** The fixture with BAD_ID's entry of an unknown severity. */
        function editedV6(): Record<string, unknown> {
          const fixture = fixtureJson("state.v6.json");
          const notices = fixture.notices as Record<string, Record<string, unknown>>;
          return {
            ...fixture,
            notices: { ...notices, [BAD_ID]: { ...notices[BAD_ID], severity: "fatal" } },
          };
        }
        /** `notices` without BAD_ID's entry. */
        function withoutBad<T>(notices: ReadonlyMap<string, T>): Map<string, T> {
          return new Map([...notices].filter(([id]) => id !== BAD_ID));
        }

        it("gives state ok, the other sections intact and dropped [notices.<id>]", async () => {
          const w = world();
          put(stateFile(w), editedV6());
          const expected = stateV6Thermostats();
          expect(await store(w).load()).toEqual({
            state: "ok",
            thermostats: { ...expected, notices: withoutBad(expected.notices) },
            dropped: [`notices.${BAD_ID}`],
            ahead: false,
          });
        });
        it("saves without the dropped entry on the next save", async () => {
          const w = world();
          put(stateFile(w), editedV6());
          const saving = store(w);
          const loaded = await saving.load();
          await saving.save(loaded.thermostats);
          const fixture = currentFile("state.v6.json");
          const notices = fixture.notices as Record<string, unknown>;
          expect(jsonOf(stateFile(w))).toEqual({
            ...fixture,
            notices: Object.fromEntries(Object.entries(notices).filter(([id]) => id !== BAD_ID)),
          });
        });
      });
      describe("With bad JSON", () => {
        it("unreadable", async () => {
          const w = world();
          put(stateFile(w), "{ not json");
          expect((await store(w).load()).state).toBe("unreadable");
        });
        it("its reason is the JSON error", async () => {
          const w = world();
          put(stateFile(w), "{ not json");
          expect((await store(w).load()).reason).toMatch(/^SyntaxError: /);
        });
      });
      describe("With the opening quote of an event's title missing", () => {
        it("its reason names a JSON error and holds nothing of the file", async () => {
          const w = world();
          const raw = {
            calendar: { event: { title: "Rome with Yulia", from: 1, until: 2 } },
          };
          put(stateFile(w), JSON.stringify(raw, null, 2).replace('"Rome', "Rome"));
          const { state, reason } = await store(w).load();
          expect(state).toBe("unreadable");
          expect(reason).toBe("SyntaxError: the text is not valid JSON");
        });
      });
      describe("With a file that was cut off", () => {
        it("its reason still says where", async () => {
          const w = world();
          put(stateFile(w), '{ "rooms": {}, "house": { "mode": "ho');
          expect((await store(w).load()).reason).toMatch(/^SyntaxError: .* at position \d+/);
        });
      });
      describe("With a file holding version 7, a text or null", () => {
        it("ok, and the key is ignored", async () => {
          for (const version of [7, "six", null]) {
            const w = world();
            put(stateFile(w), { version, ...thermostatStateToRaw(overrideState()) });
            expect(await store(w).load(), String(version)).toEqual({
              state: "ok",
              thermostats: overrideState(),
              dropped: [],
              ahead: false,
            });
          }
        });
      });
      describe("With a file holding the sections inside data, as the other stores' envelope (guard)", () => {
        it("unreadable", async () => {
          const w = world();
          put(stateFile(w), { data: thermostatStateToRaw(overrideState()) });
          expect((await store(w).load()).state).toBe("unreadable");
        });
      });
      describe("With a valid file", () => {
        it("no reason", async () => {
          const w = world();
          put(stateFile(w), { version: 6, ...thermostatStateToRaw(overrideState()) });
          expect((await store(w).load()).reason).toBeUndefined();
        });
      });
      describe('With a room of kind "boost"', () => {
        it("unreadable", async () => {
          const w = world();
          const raw = thermostatStateToRaw(overrideState());
          const rooms = raw.rooms as Record<string, Record<string, unknown>>;
          const living = rooms.living_room ?? {};
          put(stateFile(w), {
            version: 6,
            ...raw,
            rooms: { living_room: { ...living, kind: "boost" } },
          });
          expect((await store(w).load()).state).toBe("unreadable");
        });
        it("its reason says the file holds no valid room state", async () => {
          const w = world();
          const raw = thermostatStateToRaw(overrideState());
          const rooms = raw.rooms as Record<string, Record<string, unknown>>;
          const living = rooms.living_room ?? {};
          put(stateFile(w), {
            version: 6,
            ...raw,
            rooms: { living_room: { ...living, kind: "boost" } },
          });
          expect((await store(w).load()).reason).toBe("the file holds no valid room state");
        });
      });
    });

    describe("save", () => {
      describe("With any state", () => {
        it("writes no version key, every section, and notices last in the key list", async () => {
          const w = world();
          const first = store(w);
          await first.load();
          await first.save(sampleThermostats());
          expect(Object.keys(jsonOf(stateFile(w)))).toEqual([
            "rooms",
            "valves",
            "windows",
            "season",
            "holds",
            "house",
            "house_holds",
            "heat_outputs",
            "notices",
          ]);
          expect(await store(w).load()).toEqual({
            state: "ok",
            thermostats: sampleThermostats(),
            dropped: [],
            ahead: false,
          });
        });
      });
      describe("With a state holding a non-finite number", () => {
        it("rejects with a RangeError and the file is unchanged", async () => {
          const w = world();
          const saving = store(w);
          await saving.load();
          await saving.save(overrideState());
          const before = readFileSync(stateFile(w), "utf8");
          const living = overrideState().rooms.get("living_room");
          const broken: ThermostatState = {
            ...EMPTY_THERMOSTAT_STATE,
            rooms: new Map([["living_room", { ...living, target: Number.NaN } as Thermostat]]),
          };
          expect(await rejectionOf(saving.save(broken))).toBeInstanceOf(RangeError);
          expect(readFileSync(stateFile(w), "utf8")).toBe(before);
        });
      });
      describe("While the loaded state is unreadable", () => {
        it("throws StoreLocked state and the file is unchanged", async () => {
          const w = world();
          put(stateFile(w), "junk");
          const locked = store(w);
          await locked.load();
          const error = await rejectionOf(locked.save(sampleThermostats()));
          expect(error).toBeInstanceOf(StoreLocked);
          expect((error as StoreLocked).data).toEqual({ store: "state" });
          expect(readFileSync(stateFile(w), "utf8")).toBe("junk");
        });
      });
    });

    describe("markAhead", () => {
      describe("With the marker there", () => {
        it("renames it, and load says ahead after a restart", async () => {
          const w = marked("state.saved");
          await w.state.markAhead();
          expect(names(w.dataDir)).toEqual(["state.ahead"]);
          expect((await w.restarted().load()).ahead).toBe(true);
        });
      });

      describe("With no marker, as at the first start after the update", () => {
        it("makes the mark", async () => {
          const w = marked();
          await w.state.markAhead();
          expect(names(w.dataDir)).toEqual(["state.ahead"]);
          expect((await w.restarted().load()).ahead).toBe(true);
        });
      });

      describe("With a rename, a new file or a flush that fails", () => {
        it("rejects (the rename)", async () => {
          const w = marked("state.saved");
          mkdirSync(w.file("state.ahead"));
          await rejectionOf(w.state.markAhead());
          expect(names(w.dataDir)).toContain("state.saved");
        });

        it("rejects (the new file)", async () => {
          const w = marked();
          mkdirSync(w.file("state.ahead"));
          await rejectionOf(w.state.markAhead());
        });

        it("rejects (the flush), and flushes when it is asked again", async () => {
          const w = marked("state.saved");
          folderFlush.code = "EIO";
          for (let attempt = 0; attempt < 2; attempt += 1) {
            expect(await rejectionOf(w.state.markAhead())).toMatchObject({ code: "EIO" });
          }
          folderFlush.code = undefined;
          await w.state.markAhead();
          expect(names(w.dataDir)).toEqual(["state.ahead"]);
        });
      });

      describe("With a load that could not look for the mark", () => {
        it("sets the mark all the same", async () => {
          const w = marked("state.saved");
          nextStat.code = "EIO";
          expect((await w.state.load()).ahead).toBe(true);
          await w.state.markAhead();
          expect(names(w.dataDir)).toEqual(["state.ahead"]);
        });
      });

      describe("With the mark found at the start", () => {
        it("flushes it, as the process before may have failed at that", async () => {
          const w = marked("state.ahead");
          expect((await w.state.load()).ahead).toBe(true);
          folderFlush.code = "EIO";
          expect(await rejectionOf(w.state.markAhead())).toMatchObject({ code: "EIO" });
          folderFlush.code = undefined;
          await w.state.markAhead();
          expect(names(w.dataDir)).toEqual(["state.ahead"]);
        });
      });

      describe("On a folder that cannot be flushed on this platform", () => {
        it("sets the mark", async () => {
          const w = marked("state.saved");
          folderFlush.code = "EINVAL";
          await w.state.markAhead();
          expect(names(w.dataDir)).toEqual(["state.ahead"]);
        });
      });
    });

    describe("clearAhead", () => {
      describe("With the mark set", () => {
        it("load says no longer ahead", async () => {
          const w = marked("state.ahead");
          expect((await w.state.load()).ahead).toBe(true);
          await w.state.clearAhead();
          expect(names(w.dataDir)).toEqual(["state.saved"]);
          expect((await w.restarted().load()).ahead).toBe(false);
        });
      });

      describe("With neither file, as after an update", () => {
        it("makes the marker", async () => {
          const w = marked();
          expect((await w.state.load()).ahead).toBe(false);
          await w.state.clearAhead();
          expect(names(w.dataDir)).toEqual(["state.saved"]);
        });
      });
    });

    describe("reset", () => {
      describe("With an unreadable file", () => {
        async function resetUnreadable() {
          const w = world();
          put(stateFile(w), "junk");
          const reset = store(w);
          await reset.load();
          await reset.reset();
          return { w, reset };
        }
        it("the file is set aside as state.unreadable.<stamp>.json", async () => {
          const { w } = await resetUnreadable();
          expect(setAsideNames(w.dataDir, "state")).toEqual([`state.unreadable.${STAMP}.json`]);
          expect(readFileSync(w.file(`state.unreadable.${STAMP}.json`), "utf8")).toBe("junk");
        });
        it("state.json holds an empty state", async () => {
          const { w } = await resetUnreadable();
          expect(jsonOf(stateFile(w))).toEqual({
            rooms: {},
            valves: {},
            windows: {},
            season: {},
            holds: {},
            house: { mode: "home", since: 0, reason: "untracked" },
            house_holds: {},
            heat_outputs: {},
            notices: {},
          });
        });
        it("a later save succeeds", async () => {
          const { w, reset } = await resetUnreadable();
          await reset.save(overrideState());
          expect(await store(w).load()).toEqual({
            state: "ok",
            thermostats: overrideState(),
            dropped: [],
            ahead: false,
          });
        });
      });
    });
  });
});

describe("ConfigStore / LedgerStore / PacingStore / ThermostatStore", () => {
  /** A fixture put where its store reads it, how the store loads it, and how it saves it back. */
  type FixtureCase = Readonly<{
    fixture: string;
    /** The file the fixture is put in and the store saves to. */
    file: (w: ReturnType<typeof world>) => string;
    /** What the store loads: the same content as 0.9.0 read. */
    expected: () => unknown;
    load: (w: ReturnType<typeof world>) => Promise<unknown>;
    save: (w: ReturnType<typeof world>, loaded: unknown) => Promise<void>;
    /** The document saved back: the fixture without `version`, plus default sections (R2). */
    saved: () => Record<string, unknown>;
  }>;

  const cases: readonly FixtureCase[] = [
    {
      fixture: "house-config.v3.json",
      file: (w) => w.file("config.json"),
      expected: () => ({ state: "ok", stored: sampleStored(), reason: undefined }),
      load: (w) => w.config.load(),
      save: async (w, loaded) => {
        const { stored } = loaded as Awaited<ReturnType<typeof w.config.load>>;
        if (stored === undefined) throw new Error("the fixture loads");
        await w.config.save(stored);
      },
      saved: currentConfigFile,
    },
    {
      fixture: "ledger.v1.json",
      file: (w) => w.file("ledger.json"),
      expected: sampleLedger,
      load: (w) => w.ledger.load(true),
      save: (w, loaded) => w.ledger.save(loaded as Ledger),
      saved: () => currentFile("ledger.v1.json"),
    },
    {
      fixture: "originals.v1.json",
      file: (w) => w.copy("originals.json"),
      expected: sampleLedger,
      load: async (w) => {
        await w.ledger.load(true);
        return w.ledger.importCopy();
      },
      save: (w, loaded) => w.ledger.writeCopy(loaded as Ledger),
      saved: () => ({
        ...currentFile("originals.v1.json"),
        written_at: "2023-11-14T22:13:20.000Z",
        heatmaster: "9.9.9",
      }),
    },
    {
      fixture: "pacing.v1.json",
      file: (w) => w.file("pacing.json"),
      expected: () => ({
        state: "ok",
        stamps: new Map([
          ["z2m:0x00124b0012345678", 1_700_003_600_000],
          ["z2m:0x00124b00abcdef01", 1_700_007_200_000],
        ]),
        freeAsks: new Map(),
      }),
      load: (w) => createPacingStore(w.dataDir).load(),
      save: (w, loaded) => {
        const { stamps, freeAsks } = loaded as Awaited<
          ReturnType<ReturnType<typeof createPacingStore>["load"]>
        >;
        return createPacingStore(w.dataDir).save(stamps, freeAsks);
      },
      saved: () => currentFile("pacing.v1.json"),
    },
    {
      fixture: "state.v4.json",
      file: (w) => w.file("state.json"),
      expected: () => ({
        state: "ok",
        thermostats: overrideState(),
        reason: undefined,
        dropped: [],
        ahead: false,
      }),
      load: (w) => createThermostatStore(w.dataDir, w.clock).load(),
      save: async (w, loaded) => {
        const { thermostats } = loaded as { thermostats: ThermostatState };
        const saving = createThermostatStore(w.dataDir, w.clock);
        await saving.load();
        await saving.save(thermostats);
      },
      saved: () => ({ ...currentFile("state.v4.json"), heat_outputs: {}, notices: {} }),
    },
    {
      fixture: "state.v6.json",
      file: (w) => w.file("state.json"),
      expected: () => ({
        state: "ok",
        thermostats: stateV6Thermostats(),
        reason: undefined,
        dropped: [],
        ahead: false,
      }),
      load: (w) => createThermostatStore(w.dataDir, w.clock).load(),
      save: async (w, loaded) => {
        const { thermostats } = loaded as { thermostats: ThermostatState };
        const saving = createThermostatStore(w.dataDir, w.clock);
        await saving.load();
        await saving.save(thermostats);
      },
      saved: () => currentFile("state.v6.json"),
    },
  ];

  describe("With each fixture written by 0.9 or earlier", () => {
    for (const c of cases) {
      it(`${c.fixture}: loads it with the same content as 0.9.0 read`, async () => {
        const w = world();
        put(c.file(w), fixtureText(c.fixture));
        expect(await c.load(w)).toStrictEqual(c.expected());
      });

      it(`${c.fixture}: saves it back without a version key and otherwise the same document`, async () => {
        const w = world();
        put(c.file(w), fixtureText(c.fixture));
        await c.save(w, await c.load(w));
        const saved = jsonOf(c.file(w));
        expect(saved).not.toHaveProperty("version");
        expect(saved).toEqual(c.saved());
      });
    }
  });
});

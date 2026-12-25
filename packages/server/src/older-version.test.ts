import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keepFilesOfOlderVersion } from "./older-version.ts";

const NEW = "0.13.0";
const CONFIG_COPY = "config.before-0.13.0.json";
const STATE_COPY = "state.before-0.13.0.json";
/** Not as this build would write them, so that a copy that was read and written again shows. */
const CONFIG = '{"data": {"revision":4,\n\n "rooms":{}} }';
const STATE = '{"rooms":{},   "old_key": 1}\r\n';
/** No text at all: these bytes are not UTF-8. */
const DAMAGED = Buffer.from([0x7b, 0xff, 0x00, 0xc3, 0x28]);

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporaryFolder(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), "heatmaster-older-version-"));
  folders.push(folder);
  return folder;
}

type Files = Readonly<Record<string, string | Buffer>>;

/** The two folders with these files, and the start of a version on them. */
function world(data: Files = {}, shared: Files = {}) {
  const dataDir = temporaryFolder();
  const publicDir = temporaryFolder();
  const warnings: { message: string; data: unknown }[] = [];
  const put = (dir: string, files: Files): void => {
    for (const [name, content] of Object.entries(files))
      writeFileSync(path.join(dir, name), content);
  };
  put(dataDir, data);
  put(publicDir, shared);
  return {
    dataDir,
    publicDir,
    warnings,
    put: (files: Files) => {
      put(dataDir, files);
    },
    /** Files in the place of the public folder, so that nothing can be written there. */
    blockPublic: () => {
      rmSync(publicDir, { recursive: true });
      writeFileSync(publicDir, "no folder");
    },
    freePublic: () => {
      rmSync(publicDir);
      mkdirSync(publicDir);
    },
    start: (version = NEW) =>
      keepFilesOfOlderVersion({ dataDir, publicDir }, version, {
        warn: (message, about) => warnings.push({ message, data: about }),
      }),
    data: (name: string) => readFileSync(path.join(dataDir, name)),
    shared: (name: string) => readFileSync(path.join(publicDir, name)),
    names: () => ({ data: readdirSync(dataDir).sort(), shared: readdirSync(publicDir).sort() }),
  };
}

const ranLast = (version: string): Files => ({
  "version.json": JSON.stringify({ heatmaster: version }),
});
const versionOf = (w: ReturnType<typeof world>): unknown =>
  JSON.parse(w.data("version.json").toString("utf8"));

describe("older-version", () => {
  describe("keepFilesOfOlderVersion", () => {
    describe("On the first start of a new version", () => {
      const files = { "config.json": CONFIG, "state.json": STATE };
      it("copies config.json beside itself and to the public folder, byte for byte", async () => {
        for (const before of [{}, ranLast("0.12.0")]) {
          const w = world({ ...files, ...before });
          await w.start();
          expect(w.data(CONFIG_COPY).toString("utf8")).toBe(CONFIG);
          expect(w.shared(CONFIG_COPY).toString("utf8")).toBe(CONFIG);
          expect(w.names().shared).toEqual([CONFIG_COPY]);
        }
      });

      it("copies state.json beside itself, byte for byte, and not to the public folder", async () => {
        const w = world(files);
        await w.start();
        expect(w.data(STATE_COPY).toString("utf8")).toBe(STATE);
        expect(w.names()).toEqual({
          data: [CONFIG_COPY, "config.json", STATE_COPY, "state.json", "version.json"],
          shared: [CONFIG_COPY],
        });
      });

      it("writes version.json", async () => {
        const w = world({ ...files, ...ranLast("0.12.0") });
        await w.start();
        expect(versionOf(w)).toEqual({ heatmaster: NEW });
        expect(w.warnings).toEqual([]);
      });

      it("copies a damaged file as it is", async () => {
        const w = world({ "config.json": DAMAGED, "state.json": DAMAGED });
        await w.start();
        expect(w.shared(CONFIG_COPY).equals(DAMAGED)).toBe(true);
        expect(w.data(STATE_COPY).equals(DAMAGED)).toBe(true);
      });

      it("copies the one of the two files that exists", async () => {
        const w = world({ "config.json": CONFIG });
        await w.start();
        expect(w.names()).toEqual({
          data: [CONFIG_COPY, "config.json", "version.json"],
          shared: [CONFIG_COPY],
        });
        expect(w.warnings).toEqual([]);
      });

      it("leaves the copies of an earlier version", async () => {
        const w = world(files);
        await w.start("0.13.0");
        await w.start("0.14.0");
        expect(w.names().shared).toEqual([CONFIG_COPY, "config.before-0.14.0.json"]);
      });
    });

    describe("On a second start of the same version", () => {
      it("copies nothing, even after config.json changed", async () => {
        const w = world(ranLast(NEW));
        w.put({ "config.json": CONFIG, "state.json": STATE });
        await w.start();
        expect(w.names()).toEqual({
          data: ["config.json", "state.json", "version.json"],
          shared: [],
        });
      });
    });

    describe("On a fresh install", () => {
      it("writes version.json and no copy", async () => {
        const w = world();
        await w.start();
        expect(versionOf(w)).toEqual({ heatmaster: NEW });
        expect(w.names()).toEqual({ data: ["version.json"], shared: [] });
        expect(w.warnings).toEqual([]);
      });
    });

    describe("When a copy with that name exists", () => {
      it("leaves it as it is", async () => {
        const w = world(
          { "config.json": CONFIG, "state.json": STATE, [STATE_COPY]: "kept state" },
          { [CONFIG_COPY]: "kept config" },
        );
        await w.start();
        expect(w.shared(CONFIG_COPY).toString("utf8")).toBe("kept config");
        expect(w.data(STATE_COPY).toString("utf8")).toBe("kept state");
        expect(versionOf(w)).toEqual({ heatmaster: NEW });
      });
    });

    describe("When the public folder cannot be written", () => {
      const NEWER = '{"data": {"saved by": "the new version"}}';
      const blocked = async () => {
        const w = world({ "config.json": CONFIG, "state.json": STATE, ...ranLast("0.12.0") });
        w.blockPublic();
        await expect(w.start()).resolves.toBeUndefined();
        return w;
      };
      it("logs one warning, does not reject, and leaves version.json as it was", async () => {
        const w = await blocked();
        expect(w.warnings).toMatchObject([
          {
            message: "the files of the version before were not all kept",
            data: { failed: [path.join(w.publicDir, CONFIG_COPY)] },
          },
        ]);
        expect(versionOf(w)).toEqual({ heatmaster: "0.12.0" });
      });

      it("the next start makes that copy, of the older version's file", async () => {
        const w = await blocked();
        w.put({ "config.json": NEWER, "state.json": NEWER });
        w.freePublic();
        await w.start();
        expect(w.shared(CONFIG_COPY).toString("utf8")).toBe(CONFIG);
        expect(w.data(STATE_COPY).toString("utf8")).toBe(STATE);
        expect(versionOf(w)).toEqual({ heatmaster: NEW });
        expect(w.warnings).toHaveLength(1);
      });

      it("the next start makes no copy of a file that the older version did not have", async () => {
        const w = world({ "config.json": CONFIG });
        w.blockPublic();
        await w.start();
        w.put({ "state.json": NEWER });
        w.freePublic();
        await w.start();
        expect(w.data(STATE_COPY).toString("utf8")).toBe("");
      });
    });

    describe("When there is no space left in the data folder", () => {
      const NEWER = '{"data": {"saved by": "the new version"}}';
      /** Writing to these files in the data folder fails, as on a full disk. */
      const full = async (...names: string[]) => {
        const w = world({ "config.json": CONFIG, "state.json": STATE, ...ranLast("0.12.0") });
        for (const name of names) symlinkSync("/dev/full", path.join(w.dataDir, `${name}.tmp`));
        await expect(w.start()).resolves.toBeUndefined();
        return w;
      };
      it("leaves no part of a copy that would hold the space of later saves", async () => {
        const w = await full(CONFIG_COPY, STATE_COPY);
        expect(w.names().data.filter((name) => name.endsWith(".tmp"))).toEqual([]);
        const noted = world({ "config.json": CONFIG });
        symlinkSync("/dev/full", path.join(noted.dataDir, "version.json.tmp"));
        await noted.start();
        expect(noted.names().data).not.toContain("version.json.tmp");
      });

      it("logs one warning with what failed", async () => {
        const w = await full(CONFIG_COPY, STATE_COPY);
        const failed = [CONFIG_COPY, STATE_COPY].map((name) => path.join(w.dataDir, name));
        expect(w.warnings).toMatchObject([{ data: { failed } }]);
      });

      it("copies the other file", async () => {
        const w = await full(CONFIG_COPY);
        expect(w.data(STATE_COPY).toString("utf8")).toBe(STATE);
      });

      it("still makes the public copy, of the file itself", async () => {
        const w = await full(CONFIG_COPY);
        expect(w.shared(CONFIG_COPY).toString("utf8")).toBe(CONFIG);
      });

      it("no later start copies what the new version saved", async () => {
        const w = await full(CONFIG_COPY, STATE_COPY);
        rmSync(path.join(w.publicDir, CONFIG_COPY));
        w.put({ "config.json": NEWER, "state.json": NEWER });
        await w.start();
        expect(w.data(CONFIG_COPY).toString("utf8")).toBe("");
        expect(w.data(STATE_COPY).toString("utf8")).toBe("");
        expect(w.names().shared).toEqual([]);
        expect(versionOf(w)).toEqual({ heatmaster: NEW });
      });
    });

    describe("When config.json cannot be read", () => {
      it("logs one warning, copies the state, and no later start copies the config", async () => {
        const w = world({ "state.json": STATE });
        mkdirSync(path.join(w.dataDir, "config.json"));
        await expect(w.start()).resolves.toBeUndefined();
        expect(w.warnings).toHaveLength(1);
        expect(w.data(STATE_COPY).toString("utf8")).toBe(STATE);
        rmSync(path.join(w.dataDir, "config.json"), { recursive: true });
        w.put({ "config.json": CONFIG });
        await w.start();
        expect(w.names().shared).toEqual([]);
      });
    });

    describe("When version.json cannot be written", () => {
      it("logs one warning and does not reject", async () => {
        const w = world({ "config.json": CONFIG });
        mkdirSync(path.join(w.dataDir, "version.json"));
        await expect(w.start()).resolves.toBeUndefined();
        expect(w.warnings).toMatchObject([
          { data: { failed: [path.join(w.dataDir, "version.json")] } },
        ]);
        expect(statSync(path.join(w.publicDir, CONFIG_COPY)).isFile()).toBe(true);
      });
    });

    describe("When version.json cannot be read", () => {
      it("behaves as for a new version", async () => {
        for (const damaged of ["{ not json", "[]", "{}", '{"heatmaster":5}']) {
          const w = world({ "config.json": CONFIG, "version.json": damaged });
          await w.start();
          expect(w.shared(CONFIG_COPY).toString("utf8")).toBe(CONFIG);
          expect(versionOf(w)).toEqual({ heatmaster: NEW });
          expect(w.warnings).toEqual([]);
        }
      });
    });
  });
});

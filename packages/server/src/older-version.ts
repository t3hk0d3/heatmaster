/**
 * The files an older version wrote, kept before a new one saves for the first time: an older build
 * refuses what a newer one saves. `version.json` `{heatmaster}` holds the version that ran last.
 */

import { readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RuntimeLog } from "./runtime.ts";
import { errnoCode, readJson, reasonOf, render, writeAtomic, type StoreDirs } from "./stores.ts";

/** Like `read`, but undefined where the file does not exist. */
async function ifThere<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** `writeAtomic` that leaves nothing when it fails: on a full disk, later saves need the space. */
async function write(file: string, content: string | Uint8Array): Promise<void> {
  try {
    await writeAtomic(file, content);
  } catch (error) {
    // The first failure is the one to tell.
    await rm(`${file}.tmp`, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Copies `source` byte for byte. A copy that is there stays, and a missing source has none. */
async function keep(source: string, copy: string): Promise<void> {
  if ((await ifThere(stat(copy))) !== undefined) return;
  const bytes = await ifThere(readFile(source));
  if (bytes !== undefined) await write(copy, bytes);
}

/** `keep` for the public folder: an empty copy only holds a name (`claim`) and is not passed on. */
async function publish(kept: string, copy: string): Promise<void> {
  const file = await ifThere(stat(kept));
  if (file !== undefined && file.size > 0) await keep(kept, copy);
}

/**
 * Puts an empty file where a copy is missing, so that no later start makes it: by then the new
 * version may have saved. It needs no space for data, so that it also works on a full disk.
 */
async function claim(copy: string): Promise<void> {
  // A failure is one that the warning tells already, or that a save in this folder meets as well.
  await writeFile(copy, "", { flag: "wx" }).catch(() => undefined);
}

/**
 * On the first start of `appVersion`, copies `config.json` and `state.json` beside themselves as
 * `<name>.before-<appVersion>.json`, and the copy of the config to the public folder, then notes the
 * version. The state stays out of the public folder, as it can hold titles of calendar events and
 * when nobody was home.
 *
 * To be called before anything can save. It never rejects: a failure is one warning, and the
 * version is not noted. The next start then tries only the public copy again, from the one beside
 * the config: only the first start can be sure that the files are the older version's (`claim`).
 */
export async function keepFilesOfOlderVersion(
  dirs: StoreDirs,
  appVersion: string,
  log: Pick<RuntimeLog, "warn">,
): Promise<void> {
  const versionFile = path.join(dirs.dataDir, "version.json");
  const last = await readJson(versionFile);
  if (last.kind === "ok" && last.file.heatmaster === appVersion) return;
  const failed: string[] = [];
  const reasons: string[] = [];
  /** Whether `work` made `file`; a failure is noted. */
  const attempt = async (file: string, work: Promise<void>): Promise<boolean> => {
    try {
      await work;
      return true;
    } catch (error) {
      failed.push(file);
      reasons.push(reasonOf(error));
      return false;
    }
  };
  const config = path.join(dirs.dataDir, "config.json");
  const configCopy = path.join(dirs.dataDir, `config.before-${appVersion}.json`);
  const publicCopy = path.join(dirs.publicDir, `config.before-${appVersion}.json`);
  const state = path.join(dirs.dataDir, "state.json");
  const stateCopy = path.join(dirs.dataDir, `state.before-${appVersion}.json`);

  const copied = await attempt(configCopy, keep(config, configCopy));
  await attempt(stateCopy, keep(state, stateCopy));
  // In the start in which the copy failed, the config itself is still the older version's.
  await attempt(publicCopy, publish(copied ? configCopy : config, publicCopy));
  if (failed.length === 0) {
    await attempt(versionFile, write(versionFile, render({ heatmaster: appVersion })));
  }
  if (failed.length > 0) {
    await claim(configCopy);
    await claim(stateCopy);
    log.warn("the files of the version before were not all kept", { failed, reasons });
  }
}

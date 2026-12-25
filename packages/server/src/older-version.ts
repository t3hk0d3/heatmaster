/**
 * The files an older version wrote, kept before a new one saves for the first time: an older build
 * refuses what a newer one saves. `version.json` `{heatmaster}` holds the version that ran last.
 */

import { readFile, stat } from "node:fs/promises";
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

/** Copies `source` byte for byte. A copy that is there stays, and a missing source has none. */
async function keep(source: string, copy: string): Promise<void> {
  if ((await ifThere(stat(copy))) !== undefined) return;
  const bytes = await ifThere(readFile(source));
  if (bytes !== undefined) await writeAtomic(copy, bytes);
}

/**
 * On the first start of `appVersion`, copies `config.json` to the public folder and `state.json`
 * beside itself, as `<name>.before-<appVersion>.json`, then notes the version. The state stays out
 * of the public folder, as it can hold titles of calendar events and when nobody was home.
 *
 * To be called before anything can save. It never rejects: a failure is one warning, and the
 * version is not noted, so that the next start tries again.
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
  const attempt = async (name: string, work: Promise<void>): Promise<void> => {
    try {
      await work;
    } catch (error) {
      failed.push(name);
      reasons.push(reasonOf(error));
    }
  };
  const kept = [
    { kind: "config", dir: dirs.publicDir },
    { kind: "state", dir: dirs.dataDir },
  ];
  for (const { kind, dir } of kept) {
    const copy = `${kind}.before-${appVersion}.json`;
    await attempt(copy, keep(path.join(dirs.dataDir, `${kind}.json`), path.join(dir, copy)));
  }
  if (failed.length === 0) {
    await attempt("version.json", writeAtomic(versionFile, render({ heatmaster: appVersion })));
  }
  if (failed.length > 0) {
    log.warn("the files of the version before were not all kept", { failed, reasons });
  }
}

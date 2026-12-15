import { MAX_VALVE_ENTRIES } from "../model.ts";
import type { ValveEntry } from "../model.ts";
import { parseNetworkRef } from "./heat.ts";
import type { NetworkIds } from "./heat.ts";
import { asObject, at, isRecord, read, typeInvalid } from "./read.ts";
import type { Report } from "./read.ts";

export type RawValveEntry = Readonly<{ heat_network?: string }>;

/** A `valves` key: `<transport>:<address>`, without spaces. */
const VALVE_ID_PATTERN = /^[^\s:]+:\S+$/;
const MAX_VALVE_ID_LENGTH = 128;

export function parseValves(
  report: Report,
  path: string,
  value: unknown,
  networks: NetworkIds,
): ReadonlyMap<string, ValveEntry> {
  const valves = new Map<string, ValveEntry>();
  if (value === undefined) return valves;
  if (!isRecord(value)) {
    typeInvalid(report, path, "an object of valve ids");
    return valves;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_VALVE_ENTRIES) {
    report(path, "too_many", `at most ${String(MAX_VALVE_ENTRIES)} entries`);
  }
  for (const key of keys) {
    const entryPath = at(path, key);
    if (key.length > MAX_VALVE_ID_LENGTH || !VALVE_ID_PATTERN.test(key)) {
      report(
        entryPath,
        "valve_id_invalid",
        "a valves key is <transport>:<address>, without spaces, at most 128 characters",
      );
    }
    const obj = asObject(report, entryPath, value[key], ["heat_network"]);
    valves.set(key, {
      heatNetwork: parseNetworkRef(
        report,
        at(entryPath, "heat_network"),
        read(obj, "heat_network"),
        networks,
      ),
    });
  }
  return valves;
}

export function valveEntryToRaw(entry: ValveEntry): RawValveEntry {
  return entry.heatNetwork === undefined ? {} : { heat_network: entry.heatNetwork };
}

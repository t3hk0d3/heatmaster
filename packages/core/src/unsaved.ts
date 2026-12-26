import type { ValveEffect } from "./control/world.ts";
import type { Ledger, StoredConfig } from "./ledger.ts";
import { SETTING_KEYS } from "./settings.ts";
import type { SettingKey, SettingValue } from "./settings.ts";

/**
 * Whether the original `wanted` is kept only in the ledger that waits. A saved `null` is no
 * original where the valve has shown a value since: it was captured again.
 */
function waits(
  saved: SettingValue | null | undefined,
  wanted: SettingValue | null | undefined,
): boolean {
  if (wanted === undefined) return false;
  return saved === undefined || (saved === null && wanted !== null);
}

/**
 * The writes that rest on a save of the ledger from `saved`, the one on the disk (undefined: none),
 * to `wanted`, by valve: every write to a valve whose record is new, and otherwise the settings
 * whose original only `wanted` has. Until the save works none of them may go out, as it would write
 * over an original that is kept nowhere.
 */
export function restsOnLedger(
  saved: Ledger | undefined,
  wanted: Ledger,
): ReadonlyMap<string, "all" | ReadonlySet<string>> {
  const rests = new Map<string, "all" | ReadonlySet<string>>();
  for (const [valveId, record] of wanted.records) {
    const before = saved?.records.get(valveId);
    if (before === undefined) {
      rests.set(valveId, "all");
      continue;
    }
    const waiting = SETTING_KEYS.filter((key) =>
      waits(before.originals[key], record.originals[key]),
    );
    if (waiting.length > 0) rests.set(valveId, new Set(waiting));
  }
  return rests;
}

/** The settings the effect writes to its valve; none for a push and an ask. */
export function settingsWritten(effect: ValveEffect): readonly SettingKey[] {
  switch (effect.kind) {
    case "publish":
      return Object.keys(effect.values) as SettingKey[];
    case "publishSetpoint":
      return ["setpoint"];
    case "pushTemperature":
    case "refresh":
      return [];
  }
}

/** The area of each valve that an area of the config's membership holds. */
function areaOfValves(stored: StoredConfig | undefined): ReadonlyMap<string, string> {
  const rooms = [...(stored?.membership?.rooms ?? [])];
  return new Map(
    rooms.flatMap(([areaId, room]) => room.valveIds.map((valveId) => [valveId, areaId] as const)),
  );
}

/**
 * The valves whose writes rest on a save of the config from `saved`, the one on the disk
 * (undefined: none), to `wanted`: those in another room, or in one of the two only, and those
 * released, or no longer released, in `wanted`.
 */
export function restsOnConfig(
  saved: StoredConfig | undefined,
  wanted: StoredConfig,
): ReadonlySet<string> {
  const before = areaOfValves(saved);
  const after = areaOfValves(wanted);
  const releasing = saved?.releasing ?? new Map<string, number>();
  const known = [
    ...before.keys(),
    ...after.keys(),
    ...releasing.keys(),
    ...wanted.releasing.keys(),
  ];
  return new Set(
    known.filter(
      (valveId) =>
        before.get(valveId) !== after.get(valveId) ||
        releasing.has(valveId) !== wanted.releasing.has(valveId),
    ),
  );
}

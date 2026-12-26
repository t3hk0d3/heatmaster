import { isThermostatWrite } from "./world.ts";
import type { Effect } from "./world.ts";

/**
 * A tick's effects by where they come from:
 * - `saves`: the ledger, originals copy and config saves.
 * - `valve`: every valve's publishes, refreshes, temperature pushes and setpoint publishes.
 * - `state`: the thermostat state save (empty when the state did not change).
 * - `notices`: the window notices and the Away notice.
 * - `heat`: the heat output commands.
 * - `problemNotices`: the problem notices.
 */
export type EffectParts = Readonly<{
  saves: readonly Effect[];
  valve: readonly Effect[];
  state: readonly Effect[];
  notices: readonly Effect[];
  heat: readonly Effect[];
  problemNotices: readonly Effect[];
}>;

/**
 * A tick's effects in the order the runtime runs them, each part in its given order:
 *
 * 1. R20: everything but the mode and setpoint writes comes before the state is saved: the saves,
 *    then the valve effects that are not thermostat writes. The saves are first, as the runtime
 *    holds the valve effects that rest on one that failed (K1c, `unsaved.ts`), and only those.
 * 2. The state save.
 * 3. W7: the window notices come between the state save and the mode and setpoint writes.
 * 4. H14: the Away notice goes out after the save that holds `notifiedAt`.
 * 5. D12: the heat output commands come between the state save and the mode and setpoint writes.
 * 6. The problem notices (plan 4b) come after the save that holds their notice state.
 * 7. R20: the mode and setpoint writes (`isThermostatWrite`) come last, after the state is saved;
 *    the runtime holds them all when the state neither was saved nor could be marked unsaved (K1).
 */
export function orderEffects(parts: EffectParts): readonly Effect[] {
  return [
    ...parts.saves,
    ...parts.valve.filter((e) => !isThermostatWrite(e)),
    ...parts.state,
    ...parts.notices,
    ...parts.heat,
    ...parts.problemNotices,
    ...parts.valve.filter(isThermostatWrite),
  ];
}

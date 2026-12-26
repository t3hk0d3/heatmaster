import type { ChildLockPolicy, StateView } from "@heatmaster/core";
import type { Translate } from "../i18n.ts";

/** Whether the house has trackers; without them a lock of `when_away` never opens by itself. */
export function houseTracked(state: StateView | undefined): boolean {
  return state?.houseMode?.tracked === true;
}

/**
 * What stands under a choice of the child lock where `policy` is the one that applies: when a lock
 * of `when_away` opens by itself (K2). Undefined where it never does.
 */
export function childLockHint(
  policy: ChildLockPolicy | undefined,
  tracked: boolean,
  t: Translate,
): string | undefined {
  return policy === "when_away" && tracked ? t("panel.choice.child_lock.opens") : undefined;
}

import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * How long ago `at` was, at `nowMs`: "just now" under a minute (and for a time after now), then
 * whole minutes under an hour, whole hours under two days, else whole days.
 */
export function formatAge(at: number, nowMs: number, language: Language): string {
  const t = translator(language);
  const ago = nowMs - at;
  if (ago < MINUTE_MS) return t("panel.age.now");
  if (ago < HOUR_MS) return t("panel.age.minutes", { n: Math.floor(ago / MINUTE_MS) });
  if (ago < 2 * DAY_MS) return t("panel.age.hours", { n: Math.floor(ago / HOUR_MS) });
  return t("panel.age.days", { n: Math.floor(ago / DAY_MS) });
}

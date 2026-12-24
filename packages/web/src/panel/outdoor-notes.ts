import type { SeasonView, StateView } from "@heatmaster/core";
import { formatSinceIn } from "../house-time.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatLimit, formatTemperature } from "../render.ts";
import { OUTDOOR_FALLBACK } from "./modes-fields.ts";
import { savedSettings } from "./modes-notes.ts";

/** The outdoor rule as it is now: the outdoor temperature by itself, and sentences about the rest. */
export type OutdoorNow = Readonly<{ value: string | undefined; lines: readonly string[] }>;

/** Whether heating is allowed, since when, and by what. */
function verdict(season: SeasonView, since: string, t: Translate): string {
  switch (season.reason) {
    case "winter":
    case "summer":
    case "cold":
    case "warm":
      return t(`panel.outdoor.${season.reason}`, { since });
    case "no_source":
    case "no_data":
      return t(season.heatingAllowed ? "panel.outdoor.allowed" : "panel.outdoor.off", { since });
  }
}

/** What is wrong with the source, and whether what it gave before still counts. */
function sourceNotes(outdoor: SeasonView["outdoor"], t: Translate): readonly string[] {
  const counts = outdoor.celsius === undefined ? [] : [t("panel.outdoor.still_counts")];
  switch (outdoor.state) {
    case "missing":
      return [t("panel.outdoor.missing"), ...counts];
    case "unavailable":
      return [t("panel.outdoor.unavailable"), ...counts];
    case "unknown":
      return [t("panel.outdoor.link_down"), ...counts];
    default:
      return outdoor.celsius === undefined
        ? [t("panel.outdoor.nothing", { window: formatLimit(outdoor.windowMs, t) })]
        : [];
  }
}

/** What the rule does as long as there is no outdoor data (`gateStep` of the core). */
function withoutData(state: StateView, windowMs: number, t: Translate): readonly string[] {
  const fallback = savedSettings(state)?.[OUTDOOR_FALLBACK];
  if (fallback === "keep") return [t("panel.outdoor.rule_keep")];
  if (fallback !== "on" && fallback !== "off") return [];
  return [
    t("panel.outdoor.rule_wait", { window: formatLimit(windowMs, t) }),
    t(`panel.outdoor.rule_${fallback}`),
  ];
}

/** What the core says of the outdoor rule now, from the state alone: the draft changes nothing yet. */
export function outdoorNow(
  state: StateView,
  { language, nowMs }: Readonly<{ language: Language; nowMs: number }>,
  t: Translate,
): OutdoorNow {
  const { season } = state;
  if (season === undefined) return { value: undefined, lines: [t("panel.outdoor.unknown")] };
  const { outdoor } = season;
  const { source, celsius, lowest, samples, method } = outdoor;
  const since = formatSinceIn(season.since, nowMs, state.timeZone, language);
  const lines: string[] = [];
  if (source !== undefined && celsius !== undefined) {
    lines.push(
      t(`panel.outdoor.${method}`, {
        window: formatLimit(outdoor.windowMs, t),
        lowest: formatTemperature(lowest, language),
        n: samples,
      }),
    );
  }
  lines.push(verdict(season, since, t));
  if (source === undefined)
    return { value: undefined, lines: [...lines, t("panel.outdoor.no_source")] };
  // The state file is unreadable: the core keeps no verdict of the rule then.
  if (season.gate === undefined) lines.push(t("panel.outdoor.untracked"));
  lines.push(
    t("panel.outdoor.source", {
      name: state.settingNames[source] ?? source.replace(/^ha:/, ""),
    }),
    ...sourceNotes(outdoor, t),
  );
  if (season.reason === "no_data") lines.push(...withoutData(state, outdoor.windowMs, t));
  return {
    value: celsius === undefined ? undefined : formatTemperature(celsius, language),
    lines,
  };
}

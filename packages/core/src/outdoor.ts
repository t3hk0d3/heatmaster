import { problemOutdoorSourceMissing, problemOutdoorUnavailable } from "./status.ts";
import type { OutdoorMethod, OutdoorSettings, Season } from "./model.ts";
import type { Problem } from "./status.ts";
import type { GateState } from "./thermostat.ts";

/** How long the outdoor source may be unavailable before `outdoor_unavailable` is raised. */
export const OUTDOOR_UNAVAILABLE_AFTER_MS = 60 * 60 * 1000;

/** One value of the outdoor source, in °C, and when it was taken. */
export type OutdoorSample = Readonly<{ celsius: number; at: number }>;

/**
 * What the server holds of the outdoor source (S9). `samples` are in time order; `state` is the
 * source's (`unknown` while the Home Assistant link is down) and `since` when it entered it;
 * `watchedAt` is when the server began watching this source.
 */
export type OutdoorReading = Readonly<{
  samples: readonly OutdoorSample[];
  state: "available" | "unavailable" | "missing" | "unknown";
  since: number | undefined;
  watchedAt: number;
}>;

/** Why the gate is in its state. */
export type GateReason = "cold" | "warm" | "no_source" | "no_data";

/** Why heating is allowed or not, house-wide. */
export type HeatingReason = "winter" | "summer" | GateReason;

/**
 * The outdoor value over the window ending at `nowMs`, time-weighted. A sample is in force from its
 * instant until the next one; while the source is out, the newest ends where its state began. The
 * value in force at the window's start counts from there. With nothing in force for any time, the
 * newest sample inside the window gives the value. `lowest` is the lowest value of them, whatever the
 * method. `samples` counts the samples that count.
 */
export function aggregateOutdoor(
  reading: OutdoorReading,
  method: OutdoorMethod,
  windowMs: number,
  nowMs: number,
): Readonly<{ celsius: number | undefined; lowest: number | undefined; samples: number }> {
  const start = nowMs - windowMs;
  const end = reading.state === "available" ? nowMs : (reading.since ?? nowMs);
  const { samples } = reading;
  let weighted = 0;
  let total = 0;
  let least: number | undefined = undefined;
  let counted = 0;
  let newest: number | undefined = undefined;
  for (const [i, sample] of samples.entries()) {
    if (sample.at > end) continue;
    if (sample.at >= start) newest = sample.celsius;
    const from = Math.max(sample.at, start);
    const to = Math.min(samples[i + 1]?.at ?? end, end);
    if (to <= from) continue;
    weighted += sample.celsius * (to - from);
    total += to - from;
    least = least === undefined ? sample.celsius : Math.min(least, sample.celsius);
    counted += 1;
  }
  if (counted === 0) {
    return newest === undefined
      ? { celsius: undefined, lowest: undefined, samples: 0 }
      : { celsius: newest, lowest: newest, samples: 1 };
  }
  return {
    celsius: method === "min" ? least : weighted / total,
    lowest: least,
    samples: counted,
  };
}

const FALLBACK_STATE: Readonly<Record<"on" | "off", GateState["state"]>> = {
  on: "open",
  off: "closed",
};

/**
 * One step of the gate's hysteresis rule. Without data, the gate is kept until the source has been
 * watched for a whole window (`watchedAt` undefined counts as watched that long), then the fallback
 * decides; with no saved gate it is kept open, as it starts. Returns the given gate object when its
 * state does not change.
 */
export function gateStep(
  gate: GateState | undefined,
  celsius: number | undefined,
  settings: OutdoorSettings,
  watchedAt: number | undefined,
  nowMs: number,
): Readonly<{ gate: GateState; reason: GateReason }> {
  const current: GateState = gate ?? { state: "open", since: nowMs };
  const turned = (want: GateState["state"]): GateState =>
    want === current.state ? current : { state: want, since: nowMs };
  if (settings.source === undefined) return { gate: turned("open"), reason: "no_source" };
  if (celsius === undefined) {
    const watching = watchedAt !== undefined && nowMs - watchedAt < settings.windowMs;
    if (watching) return { gate: current, reason: "no_data" };
    const want = settings.fallback === "keep" ? current.state : FALLBACK_STATE[settings.fallback];
    return { gate: turned(want), reason: "no_data" };
  }
  let want = current.state;
  if (current.state === "open" && celsius > settings.thresholdC + settings.hysteresisC) {
    want = "closed";
  } else if (current.state === "closed" && celsius < settings.thresholdC) {
    want = "open";
  }
  return { gate: turned(want), reason: want === "open" ? "cold" : "warm" };
}

/**
 * The house-wide answer (S10): allowed in winter, not in summer, the gate's state in
 * autumn_spring. `since` is the season's start, or in autumn_spring the later of it and the gate's.
 */
export function heatingVerdict(
  season: Season,
  seasonStartedAt: number,
  gate: GateState,
  reason: GateReason,
): Readonly<{ allowed: boolean; reason: HeatingReason; since: number }> {
  if (season === "winter") return { allowed: true, reason: "winter", since: seasonStartedAt };
  if (season === "summer") return { allowed: false, reason: "summer", since: seasonStartedAt };
  return {
    allowed: gate.state === "open",
    reason,
    since: Math.max(seasonStartedAt, gate.since),
  };
}

/**
 * The outdoor source's problems (S11): `outdoor_source_missing` while it is missing,
 * `outdoor_unavailable` once it has been unavailable for `OUTDOOR_UNAVAILABLE_AFTER_MS`. None
 * without a source or a reading, while the source is `unknown` (the link's problems say why), or
 * while the house is frozen.
 */
export function outdoorProblems(
  settings: OutdoorSettings,
  reading: OutdoorReading | undefined,
  frozen: boolean,
  nowMs: number,
): readonly Problem[] {
  const { source } = settings;
  if (source === undefined || reading === undefined || frozen) return [];
  if (reading.state === "missing") return [problemOutdoorSourceMissing(source)];
  if (reading.state !== "unavailable") return [];
  const since = reading.since ?? reading.watchedAt;
  return nowMs - since >= OUTDOOR_UNAVAILABLE_AFTER_MS ? [problemOutdoorUnavailable(source)] : [];
}

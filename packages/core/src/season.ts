import { SCHEDULE_SKEW_MS } from "./desired.ts";
import type { Schedule, Season, SeasonSetting, SeasonStart, Week, Weekday } from "./model.ts";

/**
 * A season forced by hand (S4): it applies to the dates from the date of `at` that begin before
 * `until`, the first instant of the next start date after the date of `at`.
 */
export type ForcedSeason = Readonly<{ season: Season; at: number; until: number }>;

/** How far back `seasonSince` and forward `nextSeasonChange` look, in days. */
const LOOK_BACK_DAYS = 366;
const LOOK_AHEAD_DAYS = 367;

const SUMMER_OFF: SeasonSetting = { kind: "off" };
const DEFAULT: SeasonSetting = { kind: "default" };

/** A month and day as one comparable number: 1 December is 1201. */
function ordinal(month: number, day: number): number {
  return month * 100 + day;
}

function startOrdinal(start: SeasonStart): number {
  return ordinal(Number(start.from.monthCode.slice(1)), start.from.day);
}

function dateOf(at: number, timeZone: string): Temporal.PlainDate {
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone).toPlainDate();
}

/** The first instant of the date in the zone (01:00 where midnight is skipped). */
export function startOfDay(date: Temporal.PlainDate, timeZone: string): number {
  return date.toZonedDateTime({ timeZone }).startOfDay().epochMilliseconds;
}

/**
 * The season the dates give: that of the start with the greatest date of the year on or before
 * `date`; with none on or before it, the latest start (it began last year). `starts` is not empty.
 */
export function seasonByDates(starts: readonly SeasonStart[], date: Temporal.PlainDate): Season {
  const today = ordinal(date.month, date.day);
  let before: SeasonStart | undefined;
  let latest: SeasonStart | undefined;
  for (const start of starts) {
    const at = startOrdinal(start);
    if (latest === undefined || at > startOrdinal(latest)) latest = start;
    if (at <= today && (before === undefined || at > startOrdinal(before))) before = start;
  }
  const found = before ?? latest;
  if (found === undefined) throw new RangeError("seasonByDates needs at least one start");
  return found.season;
}

/** When a season forced at `at` ends: the first instant of the next start date after `at`'s date. */
export function forcedUntil(starts: readonly SeasonStart[], at: number, timeZone: string): number {
  const forcedOn = dateOf(at, timeZone);
  let next: Temporal.PlainDate | undefined;
  for (const start of starts) {
    let date = start.from.toPlainDate({ year: forcedOn.year });
    if (Temporal.PlainDate.compare(date, forcedOn) <= 0) {
      date = start.from.toPlainDate({ year: forcedOn.year + 1 });
    }
    if (next === undefined || Temporal.PlainDate.compare(date, next) < 0) next = date;
  }
  if (next === undefined) throw new RangeError("forcedUntil needs at least one start");
  return startOfDay(next, timeZone);
}

/** The force while it still steers the composite: undefined once `until + SCHEDULE_SKEW_MS ≤ nowMs`. */
export function activeForce(
  forced: ForcedSeason | undefined,
  nowMs: number,
): ForcedSeason | undefined {
  if (forced === undefined || forced.until + SCHEDULE_SKEW_MS <= nowMs) return undefined;
  return forced;
}

/** The season of a date: the forced one from the date it was made to before `until`, else the dates'. */
export function seasonOf(
  date: Temporal.PlainDate,
  starts: readonly SeasonStart[],
  forced: ForcedSeason | undefined,
  timeZone: string,
): Season {
  if (forced !== undefined && forceApplies(date, forced, timeZone)) return forced.season;
  return seasonByDates(starts, date);
}

function forceApplies(date: Temporal.PlainDate, forced: ForcedSeason, timeZone: string): boolean {
  return (
    Temporal.PlainDate.compare(dateOf(forced.at, timeZone), date) <= 0 &&
    startOfDay(date, timeZone) < forced.until
  );
}

/**
 * When the active season began: the force's `at` while it applies to today; otherwise the first
 * instant of the first date of today's run of equal seasons, looking back at most 366 days.
 */
export function seasonSince(
  starts: readonly SeasonStart[],
  forced: ForcedSeason | undefined,
  now: Temporal.ZonedDateTime,
): number {
  const timeZone = now.timeZoneId;
  const today = now.toPlainDate();
  if (forced !== undefined && forceApplies(today, forced, timeZone)) return forced.at;
  const season = seasonOf(today, starts, forced, timeZone);
  let first = today;
  for (let n = 0; n < LOOK_BACK_DAYS; n++) {
    const before = first.subtract({ days: 1 });
    if (seasonOf(before, starts, forced, timeZone) !== season) break;
    first = before;
  }
  return startOfDay(first, timeZone);
}

/**
 * The first date after today whose season differs from today's, within 367 days. A date's season
 * can differ from the day before's only on a start date or where the force begins or ends, so only
 * those dates are looked at (the tick asks this every time).
 */
export function nextSeasonChange(
  starts: readonly SeasonStart[],
  forced: ForcedSeason | undefined,
  now: Temporal.ZonedDateTime,
): Readonly<{ at: number; season: Season }> | undefined {
  const timeZone = now.timeZoneId;
  const today = now.toPlainDate();
  const current = seasonOf(today, starts, forced, timeZone);
  for (const date of boundaries(starts, forced, today, timeZone)) {
    const season = seasonOf(date, starts, forced, timeZone);
    if (season !== current) return { at: startOfDay(date, timeZone), season };
  }
  return undefined;
}

/**
 * The dates after `today`, within 367 days and in order, on which a date's season may differ from
 * the day before's: every start date, the date the force was made, and the dates around its end.
 */
function boundaries(
  starts: readonly SeasonStart[],
  forced: ForcedSeason | undefined,
  today: Temporal.PlainDate,
  timeZone: string,
): readonly Temporal.PlainDate[] {
  const last = today.add({ days: LOOK_AHEAD_DAYS });
  const dates: Temporal.PlainDate[] = [];
  for (const start of starts) {
    for (let year = today.year; year <= last.year; year++) {
      dates.push(start.from.toPlainDate({ year }));
    }
  }
  if (forced !== undefined) {
    const end = dateOf(forced.until, timeZone);
    dates.push(dateOf(forced.at, timeZone), end, end.add({ days: 1 }));
  }
  return dates
    .filter(
      (date) =>
        Temporal.PlainDate.compare(date, today) > 0 && Temporal.PlainDate.compare(date, last) <= 0,
    )
    .sort((a, b) => Temporal.PlainDate.compare(a, b));
}

/** A schedule's setting for a season (S5): missing is `off` in summer and `default` otherwise. */
export function seasonSetting(schedule: Schedule, season: Season): SeasonSetting {
  return schedule.seasons[season] ?? (season === "summer" ? SUMMER_OFF : DEFAULT);
}

/**
 * The composite week (S3, approach B): slot `d` holds the day of the season in force on the first
 * date from the anchor, the date of `now − SCHEDULE_SKEW_MS`, whose weekday is `d`. A season run as
 * `default` or `off` gives the default week's day.
 */
export function seasonWeek(
  schedule: Schedule,
  starts: readonly SeasonStart[],
  forced: ForcedSeason | undefined,
  now: Temporal.ZonedDateTime,
): Week {
  const timeZone = now.timeZoneId;
  const anchor = now.subtract({ milliseconds: SCHEDULE_SKEW_MS }).toPlainDate();
  const slot = (day: Weekday, index: number): Week[Weekday] => {
    const date = anchor.add({ days: (index + 1 - anchor.dayOfWeek + 7) % 7 });
    const setting = seasonSetting(schedule, seasonOf(date, starts, forced, timeZone));
    return setting.kind === "week" ? setting.week[day] : schedule.defaultWeek[day];
  };
  return {
    mon: slot("mon", 0),
    tue: slot("tue", 1),
    wed: slot("wed", 2),
    thu: slot("thu", 3),
    fri: slot("fri", 4),
    sat: slot("sat", 5),
    sun: slot("sun", 6),
  };
}

import type { RawSeasonStart, Season } from "@heatmaster/core";
import { locale } from "../house-time.ts";
import type { Language } from "../i18n.ts";

/**
 * The season start dates as the config holds them, in any order. An index stays with its start
 * through every change here but `removeStart`.
 *
 * A day is counted from 1 January as 0, in a year of 365 days: 29 February is shown with the 28th.
 * Around New Year a day below 0 is one of the year before, and one from 365 on of the next.
 */
export type SeasonStarts = readonly RawSeasonStart[];

/** A piece of the year in one season, up to but not including the day `to`; `start`: its index. */
export type SeasonSegment = Readonly<{ start: number; from: number; to: number; season: Season }>;

/** Why a start cannot have a date; `last`: the last day of its month, `min` and `max`: days. */
export type DateRefusal =
  | Readonly<{ refused: "no_day" | "leap_day"; last: number }>
  | Readonly<{ refused: "out_of_order"; min: number; max: number }>;

type Range = Readonly<{ min: number; max: number }>;

export const YEAR_DAYS = 365;
// The page may import only types from the core, so its limit is repeated here.
export const MAX_SEASON_STARTS = 24;

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
/** The first day of each month. */
export const MONTH_STARTS: readonly number[] = MONTH_DAYS.map((_, month) =>
  MONTH_DAYS.slice(0, month).reduce((sum, days) => sum + days, 0),
);

/** The day within the year, for one before or after it. */
const wrap = (day: number): number => ((day % YEAR_DAYS) + YEAR_DAYS) % YEAR_DAYS;

/** The day of a date, `month` from 1; a day after the month's last one is its last. */
const dayAt = (month: number, day: number): number =>
  (MONTH_STARTS[month - 1] ?? 0) + Math.min(day, MONTH_DAYS[month - 1] ?? day) - 1;

/** The day of a date `"MM-DD"`. */
export function dayOf(date: string): number {
  const [month = 1, day = 1] = date.split("-").map(Number);
  return dayAt(month, day);
}

/** The month, from 1, and the day of the month. */
export function monthDay(day: number): Readonly<{ month: number; day: number }> {
  const at = wrap(day);
  const month = MONTH_STARTS.findLastIndex((first) => first <= at);
  return { month: month + 1, day: at - (MONTH_STARTS[month] ?? 0) + 1 };
}

/** The date `"MM-DD"` of a day. */
export function rawDate(day: number): string {
  const at = monthDay(day);
  return `${String(at.month).padStart(2, "0")}-${String(at.day).padStart(2, "0")}`;
}

/** The indexes of the starts as they follow in the year. */
export function yearOrder(starts: SeasonStarts): readonly number[] {
  const days = starts.map(({ from }) => dayOf(from));
  return [...starts.keys()].sort((a, b) => (days[a] ?? 0) - (days[b] ?? 0));
}

/** The year in its seasons, from 1 January on. The one over New Year is two pieces of one start. */
export function segments(starts: SeasonStarts): readonly SeasonSegment[] {
  const begun = yearOrder(starts).flatMap((start) => {
    const item = starts[start];
    return item === undefined ? [] : [{ start, from: dayOf(item.from), season: item.season }];
  });
  const first = begun[0];
  const last = begun.at(-1);
  if (first === undefined || last === undefined) return [];
  const all = first.from === 0 ? begun : [{ ...last, from: 0 }, ...begun];
  return all.map((piece, n) => ({ ...piece, to: all[n + 1]?.from ?? YEAR_DAYS }));
}

/** Where a start may be, a day from its neighbours: from its own day on, so also over New Year. */
export function startRange(starts: SeasonStarts, index: number): Range {
  const at = dayOf(starts[index]?.from ?? "");
  // How many days after it the others begin.
  const others = starts.flatMap(({ from }, n) => (n === index ? [] : [wrap(dayOf(from) - at)]));
  return {
    min: at + Math.max(0, ...others) - YEAR_DAYS + 1,
    max: at + Math.min(YEAR_DAYS, ...others) - 1,
  };
}

/** The starts with one of them on that day; the same ones when it is there already. */
function withDay(starts: SeasonStarts, index: number, day: number): SeasonStarts {
  const from = rawDate(day);
  if (starts[index]?.from === from) return starts;
  return starts.map((start, n) => (n === index ? { ...start, from } : start));
}

/**
 * Moves a start to a day, or as near to it as its neighbours let it. `day` is counted on from its
 * own day: over New Year it is below 0 or from 365 on, so that a drag never jumps over the others.
 */
export function moveStart(starts: SeasonStarts, index: number, day: number): SeasonStarts {
  const { min, max } = startRange(starts, index);
  return withDay(starts, index, Math.min(max, Math.max(min, day)));
}

/** Moves a start to a typed date, or says why it cannot be there; `day` undefined: no number. */
export function setDate(
  starts: SeasonStarts,
  index: number,
  month: number,
  day: number | undefined,
): Readonly<{ starts: SeasonStarts }> | DateRefusal {
  const last = MONTH_DAYS[month - 1] ?? 0;
  if (month === 2 && day === 29) return { refused: "leap_day", last };
  if (day === undefined || day < 1 || day > last) return { refused: "no_day", last };
  const { min, max } = startRange(starts, index);
  const at = dayAt(month, day);
  const allowed = [at, at - YEAR_DAYS, at + YEAR_DAYS].some((n) => n >= min && n <= max);
  return allowed
    ? { starts: withDay(starts, index, at) }
    : { refused: "out_of_order", min: wrap(min), max: wrap(max) };
}

export function setSeason(starts: SeasonStarts, index: number, season: Season): SeasonStarts {
  if (starts[index]?.season === season) return starts;
  return starts.map((start, n) => (n === index ? { ...start, season } : start));
}

/**
 * Adds a start, as the last one of the list, in the middle of the longest segment; undefined when
 * there are 24. It takes the season that comes next, so what follows only begins earlier.
 */
export function addStart(starts: SeasonStarts): SeasonStarts | undefined {
  if (starts.length >= MAX_SEASON_STARTS) return undefined;
  const spans = starts.map(({ from, season }, index) => {
    const { max } = startRange(starts, index);
    const day = dayOf(from);
    return {
      day,
      season,
      length: max + 1 - day,
      next: starts.find((s) => s.from === rawDate(max + 1)),
    };
  });
  const length = Math.max(...spans.map((span) => span.length));
  const longest = spans.find((span) => span.length === length);
  if (longest === undefined) return undefined;
  const { day, season, next } = longest;
  const other = season === "autumn_spring" ? "winter" : "autumn_spring";
  return [
    ...starts,
    {
      from: rawDate(day + Math.floor(length / 2)),
      season: next === undefined || next.season === season ? other : next.season,
    },
  ];
}

/** Removes a start; undefined for the last one, as some season has to be. */
export function removeStart(starts: SeasonStarts, index: number): SeasonStarts | undefined {
  return starts.length <= 1 ? undefined : starts.filter((_, n) => n !== index);
}

/** The first start after `today`, `"MM-DD"`: a season forced today lasts until then. */
export function nextStart(starts: SeasonStarts, today: string): RawSeasonStart {
  const after = ({ from }: RawSeasonStart): number => wrap(dayOf(from) - dayOf(today) - 1);
  const nearest = Math.min(...starts.map(after));
  const next = starts.find((start) => after(start) === nearest);
  if (next === undefined) throw new RangeError("nextStart needs at least one start");
  return next;
}

/** The season of a date `"MM-DD"`: that of the last start on or before it, over New Year too. */
export function seasonOn(starts: SeasonStarts, today: string): Season | undefined {
  const since = ({ from }: RawSeasonStart): number => wrap(dayOf(today) - dayOf(from));
  const nearest = Math.min(...starts.map(since));
  return starts.find((start) => since(start) === nearest)?.season;
}

export function sameStarts(a: SeasonStarts, b: SeasonStarts): boolean {
  return (
    a.length === b.length &&
    a.every(({ from, season }, n) => from === b[n]?.from && season === b[n].season)
  );
}

type Length = "long" | "short" | "narrow";

/** A year without 29 February. */
const instantOf = (day: number): number => Date.UTC(2001, 0, 1 + day);

const dateFormat = (language: Language, month: Length): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat(locale(language), { day: "numeric", month, timeZone: "UTC" });

/** A day as a date in words: "1 December"; "1 Dec" in short. */
export function dateText(day: number, language: Language, length: Length = "long"): string {
  return dateFormat(language, length).format(instantOf(day)).replace(/\.$/, "");
}

/** A date `"MM-DD"` in words, also 29 February, which has no day of its own here. */
export function rawDateText(date: string, language: Language): string {
  const [month = 1, day = 1] = date.split("-").map(Number);
  // A leap year.
  return dateFormat(language, "long").format(Date.UTC(2000, month - 1, day));
}

/** The names of the months as they stand in a date, which in Russian is another form. */
export function monthNames(language: Language, length: Length): readonly string[] {
  const format = dateFormat(language, length);
  return MONTH_STARTS.map((day) => {
    const month = format.formatToParts(instantOf(day)).find(({ type }) => type === "month");
    return (month?.value ?? "").replace(/\.$/, "");
  });
}

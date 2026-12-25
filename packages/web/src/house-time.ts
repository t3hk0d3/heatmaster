import type { Language } from "./i18n.ts";

type Fields = Readonly<{
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}>;

/** The wall-clock fields of an instant in a zone. */
function fieldsOf(at: number, timeZone: string): Fields {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const get = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** An instant as the `YYYY-MM-DDTHH:MM` of a `datetime-local` field, in the house zone. */
export function toLocalField(at: number, timeZone: string): string {
  const f = fieldsOf(at, timeZone);
  return `${String(f.year).padStart(4, "0")}-${pad(f.month)}-${pad(f.day)}T${pad(f.hour)}:${pad(f.minute)}`;
}

/** The first year that counts: `26` typed for 2026 stays the year 26 in the browser's field. */
const EARLIEST_YEAR = 2000;
/** The same as a `datetime-local` value, for the `min` of such a field. */
export const EARLIEST_FIELD = `${String(EARLIEST_YEAR)}-01-01T00:00`;

/**
 * The instant (ISO text, `Z`) of a `datetime-local` value read in the house zone, or undefined for
 * a value that is not a local minute, or is of a year before `EARLIEST_YEAR`. A time that falls in a
 * gap of the zone reads as the later one.
 */
export function fromLocalField(value: string, timeZone: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (match === null) return undefined;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (year < EARLIEST_YEAR) return undefined;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  if (Number.isNaN(wall)) return undefined;
  // The offset is found from the zone's own reading of two guesses.
  let guess = wall;
  for (let i = 0; i < 2; i += 1) {
    const f = fieldsOf(guess, timeZone);
    guess += wall - Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute);
  }
  return new Date(guess).toISOString();
}

export const locale = (language: Language): string => (language === "en" ? "en-GB" : "ru");

/** The time of day in the house zone, `HH:MM`. */
export function formatClockIn(at: number, timeZone: string): string {
  const f = fieldsOf(at, timeZone);
  return `${pad(f.hour)}:${pad(f.minute)}`;
}

function dateTimeIn(at: number, timeZone: string, language: Language, withYear: boolean): string {
  const month = new Intl.DateTimeFormat(locale(language), {
    timeZone,
    month: "short",
  })
    .format(new Date(at))
    .replace(/\.$/, "");
  const f = fieldsOf(at, timeZone);
  const year = withYear ? ` ${String(f.year)}` : "";
  return `${String(f.day)} ${month}${year} ${formatClockIn(at, timeZone)}`;
}

/** Whether the instant is in another year than `nowMs`, by the house's calendar. */
const inOtherYear = (at: number, nowMs: number, timeZone: string): boolean =>
  fieldsOf(at, timeZone).year !== fieldsOf(nowMs, timeZone).year;

/** A date and time in the house zone, as "27 Dec 18:00", or "10 Jan 2027 10:00" in another year. */
export function formatDateTimeIn(
  at: number,
  nowMs: number,
  timeZone: string,
  language: Language,
): string {
  return dateTimeIn(at, timeZone, language, inOtherYear(at, nowMs, timeZone));
}

/** Two dates that belong together: both with their year when one of them is not in `nowMs`'s. */
export function formatRangeIn(
  { from, until }: Readonly<{ from: number; until: number }>,
  nowMs: number,
  timeZone: string,
  language: Language,
): Readonly<{ from: string; until: string }> {
  const withYear = [from, until].some((at) => inOtherYear(at, nowMs, timeZone));
  return {
    from: dateTimeIn(from, timeZone, language, withYear),
    until: dateTimeIn(until, timeZone, language, withYear),
  };
}

/** A time: its time of day on `nowMs`'s day (house zone), else its date and time. */
export function formatSinceIn(
  at: number,
  nowMs: number,
  timeZone: string,
  language: Language,
): string {
  const a = fieldsOf(at, timeZone);
  const n = fieldsOf(nowMs, timeZone);
  return a.year === n.year && a.month === n.month && a.day === n.day
    ? formatClockIn(at, timeZone)
    : formatDateTimeIn(at, nowMs, timeZone, language);
}

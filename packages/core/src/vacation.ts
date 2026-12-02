import { SCHEDULE_SKEW_MS } from "./desired.ts";
import type { VacationSpan } from "./house-mode.ts";
import { WEEKDAYS } from "./model.ts";
import type { Weekday } from "./model.ts";
import { MAX_DAY_POINTS, instantOf } from "./schedule.ts";
import type { ResolvedDay, ResolvedPoint, ResolvedWeek } from "./schedule.ts";

/** How long before a date's start an open vacation flattens its slot (H9). */
export const VACATION_LEAD_MS = 60 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const MIDNIGHT = Temporal.PlainTime.from("00:00");

/** One date of the overlay: the date, its start and end (the next date's start), its zone. */
type DateFrame = Readonly<{
  date: Temporal.PlainDate;
  start: number;
  end: number;
  timeZone: string;
}>;

function ceilMinute(ms: number): number {
  return Math.ceil(ms / MINUTE_MS) * MINUTE_MS;
}

function floorMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

function wallTime(ms: number, timeZone: string): Temporal.PlainTime {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toPlainTime();
}

/** The temperature `day` holds at `time` (its days start at 00:00). */
function valueInForce(day: ResolvedDay, time: Temporal.PlainTime): number {
  const point = day.findLast((p) => Temporal.PlainTime.compare(p.time, time) <= 0) ?? day[0];
  if (point === undefined) throw new RangeError("the day has no set points");
  return point.temperature;
}

/**
 * `day` with `[a, b)` flat at `celsius`: its points before `a`, the target at `a` (00:00 at the
 * date's start), and from `b` (unless it is the date's end) the point in force there and the
 * points after it. Points of equal time collapse, the later one winning.
 */
function compose(
  day: ResolvedDay,
  a: number,
  b: number,
  celsius: number,
  frame: DateFrame,
): ResolvedDay {
  const from = a === frame.start ? MIDNIGHT : wallTime(a, frame.timeZone);
  const composed: ResolvedPoint[] = [
    ...day.filter((p) => Temporal.PlainTime.compare(p.time, from) < 0),
    { time: from, temperature: celsius },
  ];
  if (b < frame.end) {
    const until = wallTime(b, frame.timeZone);
    composed.push(
      { time: until, temperature: valueInForce(day, until) },
      ...day.filter((p) => Temporal.PlainTime.compare(p.time, until) > 0),
    );
  }
  // Only a span inside the repeated hour of a DST night can put a later time first.
  const sorted = composed.toSorted((x, y) => Temporal.PlainTime.compare(x.time, y.time));
  return sorted.filter((p, i) => sorted[i + 1]?.time.equals(p.time) !== true);
}

/**
 * `day` with the span's part `[a, b)` of the date flat at `celsius` (H9), or `day` itself when
 * the part is empty. A composed day over `MAX_DAY_POINTS` points shrinks the part on the warm
 * side: a start after the date's start moves later to the day's next point (or the date's end),
 * otherwise the end moves earlier to the day's previous point (or the date's start).
 */
function overlayDay(
  day: ResolvedDay,
  a: number,
  b: number,
  celsius: number,
  frame: DateFrame,
): ResolvedDay {
  const instants = day
    .map((p) => instantOf(frame.date, p.time, frame.timeZone))
    .filter((at): at is number => at !== undefined);
  let start = a;
  let end = b;
  while (start < end) {
    const composed = compose(day, start, end, celsius, frame);
    if (composed.length <= MAX_DAY_POINTS) return composed;
    if (start > frame.start) start = instants.find((at) => at > start) ?? frame.end;
    else end = instants.findLast((at) => at < end) ?? frame.start;
  }
  return day;
}

function sameDay(a: ResolvedDay, b: ResolvedDay): boolean {
  return (
    a.length === b.length &&
    a.every((p, i) => p.temperature === b[i]?.temperature && p.time.equals(b[i].time))
  );
}

/**
 * The week with every span flat at `celsius` on the next seven dates from the anchor, the date of
 * `now − SCHEDULE_SKEW_MS` (H9). Slot `d` holds the first such date whose weekday is `d`. Spans
 * are applied in order, each taken to the minute on the warm side (`from` rounded up, `until`
 * down). An open span covers a date only when it is the anchor or `now` is within
 * `VACATION_LEAD_MS` of its start. Returns `week` itself when no slot changes.
 */
export function vacationWeek(
  week: ResolvedWeek,
  spans: readonly VacationSpan[],
  celsius: number,
  now: Temporal.ZonedDateTime,
): ResolvedWeek {
  if (spans.length === 0) return week;
  const timeZone = now.timeZoneId;
  const nowMs = now.epochMilliseconds;
  const anchor = now.subtract({ milliseconds: SCHEDULE_SKEW_MS }).toPlainDate();
  const days: Record<Weekday, ResolvedDay> = { ...week };
  let changed = false;
  for (let i = 0; i < WEEKDAYS.length; i++) {
    const date = anchor.add({ days: i });
    const weekday = WEEKDAYS[date.dayOfWeek - 1] ?? "mon";
    const frame: DateFrame = {
      date,
      start: date.toZonedDateTime({ timeZone }).epochMilliseconds,
      end: date.add({ days: 1 }).toZonedDateTime({ timeZone }).epochMilliseconds,
      timeZone,
    };
    const leads = i === 0 || nowMs >= frame.start - VACATION_LEAD_MS;
    for (const span of spans) {
      const end = span.until ?? (leads ? frame.end : frame.start);
      const a = Math.max(ceilMinute(span.from), frame.start);
      const b = Math.min(floorMinute(end), frame.end);
      const day = days[weekday];
      const overlaid = overlayDay(day, a, b, celsius, frame);
      if (overlaid === day || sameDay(overlaid, day)) continue;
      days[weekday] = overlaid;
      changed = true;
    }
  }
  return changed ? days : week;
}

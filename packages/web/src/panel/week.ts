import type { PresetName, Presets, RawWeekBlock, Weekday } from "@heatmaster/core";
import { translator } from "../i18n.ts";
import type { Language, TextKey } from "../i18n.ts";

/** A set point; exactly one of `preset` and `temperature` is set. `minute` is 0 to 1439. */
export type DraftPoint = Readonly<{
  minute: number;
  preset: PresetName | undefined;
  temperature: number | undefined;
}>;

/** Days edited together. `points` are in strict order and the first is at minute 0. */
export type DraftBlock = Readonly<{ days: readonly Weekday[]; points: readonly DraftPoint[] }>;

/** The blocks hold each weekday exactly once, in the order of their first day. */
export type DraftWeek = readonly DraftBlock[];

export type Slot = Readonly<{ point: number; from: number; to: number }>;

type PointValue = Pick<DraftPoint, "preset" | "temperature">;

export const DAY_MINUTES = 24 * 60;
export const STEP_MINUTES = 15;

// The page may import only types from the core, so its lists and limits are repeated here.
const WEEKDAY_TEXTS: Readonly<Record<Weekday, TextKey>> = {
  mon: "panel.weekday.mon",
  tue: "panel.weekday.tue",
  wed: "panel.weekday.wed",
  thu: "panel.weekday.thu",
  fri: "panel.weekday.fri",
  sat: "panel.weekday.sat",
  sun: "panel.weekday.sun",
};
export const WEEKDAYS = Object.keys(WEEKDAY_TEXTS) as readonly Weekday[];
const WORKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
const WEEKEND: readonly Weekday[] = ["sat", "sun"];
export const MAX_DAY_POINTS = 6;
export const MIN_TEMPERATURE = 4;
export const MAX_TEMPERATURE = 35;

const inWeekOrder = (days: readonly Weekday[]): readonly Weekday[] =>
  WEEKDAYS.filter((day) => days.includes(day));

/** Drops blocks left without days and orders the rest by their first day. */
function inDayOrder(blocks: readonly DraftBlock[]): DraftWeek {
  const first = (block: DraftBlock): number => WEEKDAYS.findIndex((d) => block.days.includes(d));
  return blocks.filter((block) => block.days.length > 0).sort((a, b) => first(a) - first(b));
}

function minuteOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

/**
 * The minute of a time of day as a person types it: `06:30`, also `6:30`, `6.30` and `6,30`;
 * undefined for a text that is none.
 */
export function typedMinute(text: string): number | undefined {
  const [, hour, minute] = /^(\d{1,2})[:.,](\d{2})$/.exec(text.trim()) ?? [];
  if (hour === undefined || minute === undefined) return undefined;
  return Number(hour) < 24 && Number(minute) < 60 ? Number(hour) * 60 + Number(minute) : undefined;
}

/**
 * The degrees of a temperature as a person types it: `16.5`, also `16,5`; undefined for a text
 * that is none a schedule can hold.
 */
export function typedDegrees(text: string): number | undefined {
  const dotted = text.trim().replace(",", ".");
  if (!/^\d+(\.\d*)?$/.test(dotted)) return undefined;
  const value = Number(dotted);
  return isDegrees(value) ? value : undefined;
}

/** A minute of the day as `HH:MM`. */
export function timeText(minute: number): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
}

/** The temperature a point stands for; undefined for a preset while the presets are not known. */
export function degreesOf(
  { preset, temperature }: PointValue,
  presets: Presets | undefined,
): number | undefined {
  return preset === undefined ? temperature : presets?.[preset];
}

/** Degrees without a unit, as short as they can be: `20`, `20.5`, in Russian `20,5`. */
export function degreesText(value: number, language: Language): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value);
}

function daysOf(days: RawWeekBlock["days"]): readonly string[] {
  if (days === "all") return WEEKDAYS;
  if (days === "weekdays") return WORKDAYS;
  if (days === "weekend") return WEEKEND;
  return typeof days === "string" ? [] : days;
}

/** The raw week as blocks; as in the core, a later block takes a day from an earlier one. */
export function weekOf(raw: readonly RawWeekBlock[]): DraftWeek {
  const owner = new Map<string, number>();
  raw.forEach((block, index) => {
    for (const day of daysOf(block.days)) owner.set(day, index);
  });
  return inDayOrder(
    raw.map((block, index) => ({
      days: WEEKDAYS.filter((day) => owner.get(day) === index),
      points: Object.entries(block.temperature)
        .map(([time, value]) => ({
          minute: minuteOf(time),
          preset: typeof value === "string" ? value : undefined,
          temperature: typeof value === "number" ? value : undefined,
        }))
        .sort((a, b) => a.minute - b.minute),
    })),
  );
}

function rawValue(point: DraftPoint): number | PresetName {
  const value = point.temperature ?? point.preset;
  if (value === undefined) throw new Error("a set point holds a preset or a temperature");
  return value;
}

function rawDays(days: readonly Weekday[]): RawWeekBlock["days"] {
  const same = (names: readonly Weekday[]): boolean =>
    days.length === names.length && names.every((name, i) => days[i] === name);
  if (same(WEEKDAYS)) return "all";
  if (same(WORKDAYS)) return "weekdays";
  if (same(WEEKEND)) return "weekend";
  return days;
}

/** The week as the core writes it: days with equal plans share a block. */
export function weekToRaw(week: DraftWeek): readonly RawWeekBlock[] {
  type Plan = readonly (readonly [string, number | PresetName])[];
  const groups = new Map<string, { days: Weekday[]; plan: Plan }>();
  for (const day of WEEKDAYS) {
    const block = week.find((candidate) => candidate.days.includes(day));
    if (block === undefined) continue;
    const plan = block.points.map((p) => [timeText(p.minute), rawValue(p)] as const);
    const key = JSON.stringify(plan);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { days: [day], plan });
    else group.days.push(day);
  }
  return [...groups.values()].map(({ days, plan }) => ({
    days: rawDays(days),
    temperature: Object.fromEntries(plan),
  }));
}

/** Degrees from 4 to 35 in steps of 0.5. */
function isDegrees(value: number): boolean {
  return value >= MIN_TEMPERATURE && value <= MAX_TEMPERATURE && Number.isInteger(value * 2);
}

/** A preset, or degrees; never both. */
function isValue({ preset, temperature }: PointValue): boolean {
  if (temperature === undefined) return preset !== undefined;
  return preset === undefined && isDegrees(temperature);
}

function withPoints(week: DraftWeek, block: number, points: readonly DraftPoint[]): DraftWeek {
  return week.map((item, index) => (index === block ? { days: item.days, points } : item));
}

export function addPoint(
  week: DraftWeek,
  block: number,
  minute: number,
  value: PointValue,
): DraftWeek {
  const points = week[block]?.points;
  if (
    points === undefined ||
    points.length >= MAX_DAY_POINTS ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute >= DAY_MINUTES ||
    points.some((point) => point.minute === minute) ||
    !isValue(value)
  ) {
    return week;
  }
  const added = { minute, preset: value.preset, temperature: value.temperature };
  return withPoints(
    week,
    block,
    [...points, added].sort((a, b) => a.minute - b.minute),
  );
}

/** The point before runs on; after the first is removed, the next one starts the day. */
export function removePoint(week: DraftWeek, block: number, point: number): DraftWeek {
  const points = week[block]?.points;
  if (points === undefined || points.length < 2 || points[point] === undefined) return week;
  const left = points.filter((_, index) => index !== point);
  return withPoints(
    week,
    block,
    left.map((item, index) => (index === 0 ? { ...item, minute: 0 } : item)),
  );
}

/** Where a point may move between its neighbours; undefined for the first, which stays at 00:00. */
export function moveRange(
  block: DraftBlock,
  point: number,
): Readonly<{ min: number; max: number }> | undefined {
  const before = block.points[point - 1];
  if (before === undefined || block.points[point] === undefined) return undefined;
  const after = block.points[point + 1]?.minute ?? DAY_MINUTES;
  return { min: before.minute + 1, max: after - 1 };
}

/** A minute past a neighbour stops one minute short of it. */
export function movePoint(
  week: DraftWeek,
  block: number,
  point: number,
  minute: number,
): DraftWeek {
  const item = week[block];
  const current = item?.points[point];
  if (item === undefined || current === undefined || !Number.isInteger(minute)) return week;
  const range = moveRange(item, point);
  if (range === undefined) return week;
  const moved = Math.min(range.max, Math.max(range.min, minute));
  if (moved === current.minute) return week;
  return withPoints(
    week,
    block,
    item.points.map((p, index) => (index === point ? { ...p, minute: moved } : p)),
  );
}

export function setValue(
  week: DraftWeek,
  block: number,
  point: number,
  value: PointValue,
): DraftWeek {
  const points = week[block]?.points;
  const current = points?.[point];
  if (points === undefined || current === undefined || !isValue(value)) return week;
  if (current.preset === value.preset && current.temperature === value.temperature) return week;
  const changed = {
    minute: current.minute,
    preset: value.preset,
    temperature: value.temperature,
  };
  return withPoints(
    week,
    block,
    points.map((p, index) => (index === point ? changed : p)),
  );
}

/** Gives some of a block's days a block of their own with the same points. */
export function splitDays(week: DraftWeek, block: number, days: readonly Weekday[]): DraftWeek {
  const item = week[block];
  if (item === undefined || !days.every((day) => item.days.includes(day))) return week;
  const split = inWeekOrder(days);
  if (split.length === 0 || split.length === item.days.length) return week;
  return inDayOrder([
    ...week.filter((_, index) => index !== block),
    { days: item.days.filter((day) => !split.includes(day)), points: item.points },
    { days: split, points: item.points },
  ]);
}

/** Moves the days into the block, so that they take its points. */
export function copyTo(week: DraftWeek, block: number, days: readonly Weekday[]): DraftWeek {
  const item = week[block];
  if (item === undefined || days.every((day) => item.days.includes(day))) return week;
  return inDayOrder(
    week.map((other, index) => ({
      days:
        index === block
          ? inWeekOrder([...other.days, ...days])
          : other.days.filter((day) => !days.includes(day)),
      points: other.points,
    })),
  );
}

export function slots(block: DraftBlock): readonly Slot[] {
  return block.points.map(({ minute }, point) => ({
    point,
    from: minute,
    to: block.points[point + 1]?.minute ?? DAY_MINUTES,
  }));
}

/** The middle of the slot on a quarter of an hour; undefined when that is not inside it. */
export function middleOf({ from, to }: Slot): number | undefined {
  const middle = Math.round((from + to) / 2 / STEP_MINUTES) * STEP_MINUTES;
  return middle > from && middle < to ? middle : undefined;
}

/** "Every day", or the days with each run of neighbours as a range: "Mon–Fri", "Mon, Wed". */
export function daysText(days: readonly Weekday[], language: Language): string {
  const t = translator(language);
  const ordered = inWeekOrder(days);
  if (ordered.length === WEEKDAYS.length) return t("panel.days.every");
  const runs: Weekday[][] = [];
  for (const day of ordered) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (last !== undefined && WEEKDAYS.indexOf(last) + 1 === WEEKDAYS.indexOf(day)) run?.push(day);
    else runs.push([day]);
  }
  return runs
    .map((run) =>
      [run[0], run.length > 1 ? run.at(-1) : undefined]
        .flatMap((day) => (day === undefined ? [] : [t(WEEKDAY_TEXTS[day])]))
        .join("–"),
    )
    .join(", ");
}

/** `week` with the days as `from` has them; a day joins a block that has the same plan. */
export function takeDays(week: DraftWeek, from: DraftWeek, days: readonly Weekday[]): DraftWeek {
  const kept = week.map((block) => ({
    ...block,
    days: block.days.filter((day) => !days.includes(day)),
  }));
  return inDayOrder(
    from.reduce<DraftWeek>((blocks, { days: all, points }) => {
      const taken = all.filter((day) => days.includes(day));
      const plan = planText(points);
      const home = blocks.findIndex(
        (block) => block.days.length > 0 && planText(block.points) === plan,
      );
      return home < 0
        ? [...blocks, { days: taken, points }]
        : blocks.map((block, index) =>
            index === home ? { ...block, days: inWeekOrder([...block.days, ...taken]) } : block,
          );
    }, kept),
  );
}

/**
 * Two people's weeks as one, day by day: a day that only one of them changed since `base` is as
 * that one has it. `asked` are the days both changed to different plans, which are `mine` in
 * `week`; without a base that is every day that differs. How days are grouped is no change.
 */
export function mergeWeeks(
  base: DraftWeek | undefined,
  mine: DraftWeek,
  theirs: DraftWeek,
): Readonly<{ week: DraftWeek; asked: readonly Weekday[] }> {
  const plan = (week: DraftWeek | undefined, day: Weekday): string | undefined => {
    const block = week?.find((candidate) => candidate.days.includes(day));
    return block === undefined ? undefined : planText(block.points);
  };
  const apart = WEEKDAYS.filter((day) => plan(mine, day) !== plan(theirs, day));
  const same = (week: DraftWeek, day: Weekday): boolean =>
    base !== undefined && plan(week, day) === plan(base, day);
  const taken = apart.filter((day) => same(mine, day));
  return {
    week: taken.length === 0 ? mine : takeDays(mine, theirs, taken),
    asked: apart.filter((day) => !same(mine, day) && !same(theirs, day)),
  };
}

/** Points that make the same day have the same text. */
function planText(points: readonly DraftPoint[]): string {
  return JSON.stringify(points.map((p) => [p.minute, p.preset, p.temperature]));
}

/** True when the blocks are the same as they stand: a split of equal days is a difference. */
export function sameWeek(a: DraftWeek, b: DraftWeek): boolean {
  const text = (week: DraftWeek): string =>
    JSON.stringify(week.map((block) => [block.days, planText(block.points)]));
  return text(a) === text(b);
}

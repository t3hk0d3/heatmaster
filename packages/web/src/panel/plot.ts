import { DAY_MINUTES, MAX_TEMPERATURE, MIN_TEMPERATURE } from "./week.ts";

/** A set point as drawn, or how far one is moved: a preset stands for its temperature. */
export type PlotPoint = Readonly<{ minute: number; celsius: number }>;

/** The temperatures at the bottom and the top of the plot, in whole degrees. */
export type Scale = Readonly<{ min: number; max: number }>;

/** A place on the plot in percent of its width and height, from its top left corner. */
export type Place = Readonly<{ x: number; y: number }>;

type Range = Readonly<{ min: number; max: number }>;

export const STEP_MINUTES = 15;
export const STEP_DEGREES = 0.5;
const LEAST_SPAN = 8;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** At least 8 °C high with 1 °C of room at each end, but never past 4 and 35 °C. */
export function scaleFor(temperatures: readonly number[]): Scale {
  const low = Math.floor(Math.min(...temperatures) - 1);
  const high = Math.ceil(Math.max(...temperatures) + 1);
  const missing = Math.max(0, LEAST_SPAN - (high - low));
  const min = Math.max(MIN_TEMPERATURE, low - Math.floor(missing / 2));
  const max = Math.min(MAX_TEMPERATURE, high + Math.ceil(missing / 2));
  // What a limit cut off is added at the other end.
  return {
    min: Math.max(MIN_TEMPERATURE, Math.min(min, max - LEAST_SPAN)),
    max: Math.min(MAX_TEMPERATURE, Math.max(max, min + LEAST_SPAN)),
  };
}

export function placeOf({ minute, celsius }: PlotPoint, { min, max }: Scale): Place {
  return { x: (minute / DAY_MINUTES) * 100, y: ((max - celsius) / (max - min)) * 100 };
}

export function pointAt({ x, y }: Place, { min, max }: Scale): PlotPoint {
  return { minute: (x / 100) * DAY_MINUTES, celsius: max - (y / 100) * (max - min) };
}

/** The nearest 15 minutes of the day and 0.5 °C from 4 to 35. */
export function snap({ minute, celsius }: PlotPoint): PlotPoint {
  return {
    minute: clamp(Math.round(minute / STEP_MINUTES) * STEP_MINUTES, 0, DAY_MINUTES - STEP_MINUTES),
    celsius: clamp(
      Math.round(celsius / STEP_DEGREES) * STEP_DEGREES,
      MIN_TEMPERATURE,
      MAX_TEMPERATURE,
    ),
  };
}

/** The 15-minute step inside the range that is nearest to `minute`; undefined: it holds none. */
function stepWithin(minute: number, range: Range): number | undefined {
  const first = Math.ceil(range.min / STEP_MINUTES) * STEP_MINUTES;
  const last = Math.floor(range.max / STEP_MINUTES) * STEP_MINUTES;
  return first > last ? undefined : clamp(minute, first, last);
}

/**
 * Where a point is after it was dragged `by` so much. Less than half a step changes nothing, so
 * that a typed 07:08 or a preset stays as it is. `range`: where the point may be in time (as
 * `moveRange`); undefined keeps its time. The temperature stops at the scale's edges.
 */
export function dragged(
  from: PlotPoint,
  by: PlotPoint,
  range: Range | undefined,
  scale: Scale,
): PlotPoint {
  const to = snap({ minute: from.minute + by.minute, celsius: from.celsius + by.celsius });
  const keepsTime = range === undefined || Math.abs(by.minute) < STEP_MINUTES / 2;
  const keepsTemperature = Math.abs(by.celsius) < STEP_DEGREES / 2;
  return {
    minute: keepsTime ? from.minute : (stepWithin(to.minute, range) ?? from.minute),
    celsius: keepsTemperature ? from.celsius : clamp(to.celsius, scale.min, scale.max),
  };
}

/** The next step above (1) or below (-1) the value; the value itself for 0. */
function nextStep(value: number, step: number, by: number): number {
  if (by === 0) return value;
  return (by > 0 ? Math.floor(value / step) + 1 : Math.ceil(value / step) - 1) * step;
}

/** Where an arrow key takes a point: `by` is 1, 0 or -1 steps in each. A step not allowed is none. */
export function stepped(from: PlotPoint, by: PlotPoint, range: Range | undefined): PlotPoint {
  const minute = nextStep(from.minute, STEP_MINUTES, by.minute);
  const celsius = nextStep(from.celsius, STEP_DEGREES, by.celsius);
  const inTime = range !== undefined && minute >= range.min && minute <= range.max;
  return {
    minute: inTime ? minute : from.minute,
    celsius: celsius < MIN_TEMPERATURE || celsius > MAX_TEMPERATURE ? from.celsius : celsius,
  };
}

/** The index of the place closest to `at` on a plot of this size in pixels. */
export function nearest(
  places: readonly Place[],
  at: Place,
  { width, height }: Readonly<{ width: number; height: number }>,
): number | undefined {
  const distances = places.map(({ x, y }) =>
    Math.hypot(((x - at.x) * width) / 100, ((y - at.y) * height) / 100),
  );
  const index = distances.indexOf(Math.min(...distances));
  return index === -1 ? undefined : index;
}

/** A smooth SVG path, level at each place, on to the end of the day; in percent. */
export function curvePath(places: readonly Place[]): string {
  const parts = places.map(({ x, y }, index) => {
    const before = places[index - 1];
    if (before === undefined) return `M${String(x)},${String(y)}`;
    const middle = String((before.x + x) / 2);
    return `C${middle},${String(before.y)} ${middle},${String(y)} ${String(x)},${String(y)}`;
  });
  const last = places.at(-1);
  return [...parts, ...(last === undefined ? [] : [`L100,${String(last.y)}`])].join(" ");
}

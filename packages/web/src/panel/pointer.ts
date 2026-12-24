/* What a pointer means on something to drag: a point of the week plot, an edge of the season strip. */

/** Where a pointer went down, in pixels of the window. */
type Down = Readonly<{ x: number; y: number }>;

/** A pointer that moved less, in pixels, was pressed and not moved. */
export const STILL_PX = 4;
/** A finger that taps may slip further. */
export const TAP_PX = 10;

/**
 * How far the pointer went since the press, in pixels of the window: what the layout does under a
 * pointer that is held still moves nothing.
 */
export const travelled = (press: Down, event: PointerEvent): Down => ({
  x: event.clientX - press.x,
  y: event.clientY - press.y,
});

export const isWithin = (press: Down, event: PointerEvent, pixels: number): boolean => {
  const { x, y } = travelled(press, event);
  return Math.hypot(x, y) < pixels;
};

/** Whether the browser may scroll the page with this pointer. */
export const scrolls = ({ pointerType }: PointerEvent): boolean =>
  pointerType === "touch" || pointerType === "pen";

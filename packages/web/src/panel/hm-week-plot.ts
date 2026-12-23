import type { Presets } from "@heatmaster/core";
import { LitElement, css, html, nothing, svg } from "lit";
import type { PropertyValues, SVGTemplateResult, TemplateResult } from "lit";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { curvePath, dragged, nearest, placeOf, pointAt, scaleFor, snap, stepped } from "./plot.ts";
import type { Place, PlotPoint, Scale } from "./plot.ts";
import { base } from "./theme.ts";
import type { Refusal } from "./typed-texts.ts";
import {
  DAY_MINUTES,
  MAX_DAY_POINTS,
  MAX_TEMPERATURE,
  MIN_TEMPERATURE,
  daysText,
  degreesOf,
  degreesText,
  moveRange,
  timeText,
} from "./week.ts";
import type { DraftWeek } from "./week.ts";

/**
 * A pointer that is down at `x` and `y` of the window; `point`: on that point's handle, undefined:
 * on free space, at `place` of the plot. `drags`: the point it takes along; undefined: none, as the
 * page scrolls with it.
 */
type Press = Readonly<{
  pointer: number;
  point: number | undefined;
  drags: number | undefined;
  x: number;
  y: number;
  place: Place;
}>;

/** A point on its way, with the plot as it was when the drag began, its `size` in pixels. */
type Drag = Readonly<{
  points: readonly PlotPoint[];
  point: number;
  from: PlotPoint;
  to: PlotPoint;
  range: Readonly<{ min: number; max: number }> | undefined;
  scale: Scale;
  size: Readonly<{ width: number; height: number }>;
}>;

/** A pointer that moved less, in pixels, was pressed and not moved. */
const STILL_PX = 4;
/** A finger that taps may slip further. */
const TAP_PX = 10;

const ARROWS: Readonly<Partial<Record<string, PlotPoint>>> = {
  ArrowLeft: { minute: -1, celsius: 0 },
  ArrowRight: { minute: 1, celsius: 0 },
  ArrowUp: { minute: 0, celsius: 1 },
  ArrowDown: { minute: 0, celsius: -1 },
};

/**
 * How far the pointer went since the press, in pixels of the window: what the layout does under a
 * pointer that is held still moves no point.
 */
const travelled = (press: Press, event: PointerEvent): Readonly<{ x: number; y: number }> => ({
  x: event.clientX - press.x,
  y: event.clientY - press.y,
});

const isWithin = (press: Press, event: PointerEvent, pixels: number): boolean => {
  const { x, y } = travelled(press, event);
  return Math.hypot(x, y) < pixels;
};

/** Whether the browser may scroll the page with this pointer. */
const scrolls = ({ pointerType }: PointerEvent): boolean =>
  pointerType === "touch" || pointerType === "pen";

/**
 * The chosen block of a week as a curve (S13), with a handle for each point. A handle is dragged
 * with the pointer or moved with the arrow keys; free space takes a tap for a new point.
 *
 * A finger drags only the selected point, and only once the person chose it (`chosen`), as with a
 * tap: a swipe that begins on any other scrolls the page. The browser decides which of both it is
 * when the finger lands, by the `touch-action` of the handle under it, so that handle and no nearer
 * one is what is dragged.
 *
 * A dragged point lives here until it is released: `hm-typing-text` tells that there is one, so the
 * page holds the week under it, and `hm-move-point` its place on release. Escape, a cancelled
 * pointer, `putBack`, a change of `resets` and `locked` put it back. The curve is drawn in percent
 * and the handles lie over it, so the plot fits any width without being measured.
 */
export class HmWeekPlot extends LitElement {
  static override properties = {
    week: { attribute: false },
    presets: { attribute: false },
    block: { attribute: false },
    point: { attribute: false },
    chosen: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
    resets: { attribute: false },
    drag: { state: true },
    refused: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: block;
      }
      .frame {
        /* Above: the place of a point at the top of the scale. */
        padding: 32px 14px 24px 34px;
      }
      .plot {
        position: relative;
        height: 180px;
        background: var(--hm-surface-1);
        border-radius: 4px;
        user-select: none;
        -webkit-user-select: none;
      }
      svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        overflow: visible;
      }
      .curve,
      .line {
        fill: none;
        vector-effect: non-scaling-stroke;
      }
      .curve {
        stroke: var(--hm-text-primary);
        stroke-width: 2.5;
      }
      .line {
        stroke: var(--line);
        stroke-opacity: 0.45;
      }
      .plot span {
        position: absolute;
        font-size: 11px;
        line-height: 1;
        white-space: nowrap;
        color: var(--hm-text-muted);
        pointer-events: none;
      }
      .plot .line-text {
        right: 6px;
        color: var(--line);
      }
      .line-text.comfort {
        transform: translateY(calc(-100% - 3px));
      }
      .line-text.eco {
        transform: translateY(4px);
      }
      .comfort {
        --line: var(--hm-text-warning);
      }
      .eco {
        --line: var(--hm-text-accent);
      }
      .scale {
        right: calc(100% + 8px);
        transform: translateY(-50%);
      }
      .hour {
        top: calc(100% + 10px);
        transform: translateX(-50%);
      }
      .handle {
        position: absolute;
        width: 26px;
        height: 26px;
        transform: translate(-50%, -50%);
        display: grid;
        place-items: center;
        border-radius: 50%;
        cursor: pointer;
      }
      .handle.free {
        cursor: grab;
      }
      /* Only this one keeps a finger from scrolling the page. */
      .handle.free.chosen {
        touch-action: none;
      }
      .handle.dragged {
        cursor: grabbing;
      }
      .handle::before {
        content: "";
        width: 12px;
        height: 12px;
        box-sizing: border-box;
        border: 2px solid var(--hm-text-primary);
        border-radius: 50%;
        background: var(--hm-surface-2);
      }
      .handle.selected {
        z-index: 1;
      }
      .handle.selected::before {
        width: 16px;
        height: 16px;
        background: var(--hm-text-primary);
      }
      .handle:focus-visible {
        outline: none;
      }
      .handle:focus-visible::before {
        outline: 2px solid var(--hm-text-accent);
        outline-offset: 2px;
      }
      .plot .place {
        font-size: var(--hm-font-size-small);
        font-weight: 500;
        padding: 2px 4px;
        border-radius: 4px;
        color: var(--hm-text-primary);
        background: var(--hm-surface-1);
        transform: translate(-50%, calc(-100% - 12px));
      }
      p {
        margin: 0;
      }
      @media (pointer: coarse), (max-width: 600px) {
        .handle {
          width: 44px;
          height: 44px;
        }
        /* Clear of the finger that drags the point. */
        .frame {
          padding-top: 48px;
        }
        .plot .place {
          transform: translate(-50%, calc(-100% - 26px));
        }
      }
    `,
  ];

  declare week: DraftWeek;
  declare presets: Presets | undefined;
  declare block: number;
  declare point: number;
  declare chosen: boolean;
  declare locked: boolean;
  declare language: Language;
  declare resets: number;
  declare drag: Drag | undefined;
  /** Why the last tap added no point. */
  declare refused: Refusal | undefined;
  private press: Press | undefined = undefined;
  /** The handle that got the focus without the person going there. */
  private given: EventTarget | undefined = undefined;

  constructor() {
    super();
    this.week = [];
    this.presets = undefined;
    this.block = 0;
    this.point = 0;
    this.chosen = false;
    this.locked = true;
    this.language = "en";
    this.resets = 0;
    this.drag = undefined;
    this.refused = undefined;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    // The editor tells the page.
    this.press = undefined;
    this.drag = undefined;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("resets") || changed.has("block")) this.refused = undefined;
    // Pressing a handle selects its point, which changes `resets`: only a drag is put back by that.
    if (this.drag !== undefined && (changed.has("resets") || this.locked)) this.putBack();
    // A press chooses its point; once none is chosen any more, the week was replaced under it.
    if (this.drag === undefined && changed.has("chosen") && !this.chosen) this.press = undefined;
  }

  /** Ends a drag as if it had not been. */
  putBack(): void {
    this.press = undefined;
    if (this.drag === undefined) return;
    this.drag = undefined;
    emit(this, "hm-typing-text", { typing: false });
  }

  /**
   * Focuses a point's handle, also of a point that is only drawn in the next update; false when it
   * has none, as there is no curve.
   */
  async focusHandle(point: number): Promise<boolean> {
    await this.updateComplete;
    const handle = this.handle(point);
    this.given = handle ?? undefined;
    handle?.focus();
    return handle !== null;
  }

  /** Says that no point was added, as there is one at that time. */
  refuseTaken(minute: number): void {
    this.refused = (t) => t("panel.plot.taken", { time: timeText(minute) });
  }

  private handle(point: number): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`.handle[data-point="${String(point)}"]`);
  }

  /** The week's points as drawn; undefined while a preset's temperature is not known. */
  private get weekPoints(): readonly PlotPoint[] | undefined {
    const points = this.week[this.block]?.points.flatMap((point) => {
      const celsius = degreesOf(point, this.presets);
      return celsius === undefined ? [] : [{ minute: point.minute, celsius }];
    });
    return points?.length === this.week[this.block]?.points.length ? points : undefined;
  }

  private scaleOf(points: readonly PlotPoint[]): Scale {
    const { presets } = this;
    const lines = presets === undefined ? [] : [presets.comfort, presets.eco];
    return scaleFor([...points.map(({ celsius }) => celsius), ...lines]);
  }

  private get box(): DOMRect {
    return this.renderRoot.querySelector(".plot")?.getBoundingClientRect() ?? new DOMRect();
  }

  private select(point: number): void {
    if (point === this.point && this.chosen) return;
    emit(this, "hm-select-point", { block: this.block, point });
  }

  /** A focus that `focusHandle` or the window's return gives chooses no point. */
  private onFocus(target: EventTarget | null, point: number): void {
    if (target === this.given) return;
    this.given = undefined;
    this.select(point);
  }

  private readonly onBlur = ({ target }: Event): void => {
    // With the window the focus stays where it is; else the person went away from it.
    if (deepActive(this.ownerDocument) === target) this.given = target;
    else if (target === this.given) this.given = undefined;
  };

  private readonly onPress = (event: PointerEvent): void => {
    const points = this.weekPoints;
    if (event.button !== 0 || !event.isPrimary || points === undefined) return;
    this.putBack();
    this.refused = undefined;
    const { target, currentTarget, clientX: x, clientY: y } = event;
    const { box } = this;
    const place = { x: ((x - box.left) / box.width) * 100, y: ((y - box.top) / box.height) * 100 };
    const handle = target instanceof Element ? target.closest(".handle") : null;
    const scale = this.scaleOf(points);
    // Handles may lie over each other: the pointer means the nearest one.
    const point = handle
      ? nearest(
          points.map((item) => placeOf(item, scale)),
          place,
          box,
        )
      : undefined;
    const drags = !scrolls(event)
      ? point
      : handle?.matches(".chosen") === true
        ? this.point
        : undefined;
    this.press = { pointer: event.pointerId, point, drags, x, y, place };
    if (drags === undefined) return;
    if (currentTarget instanceof Element) currentTarget.setPointerCapture(event.pointerId);
    this.choose(drags);
  };

  /** Selects a point and gives its handle the focus. */
  private choose(point: number): void {
    // First, as a field that loses the focus by it takes its text.
    this.handle(point)?.focus({ preventScroll: true });
    this.select(point);
  }

  private readonly onMove = (event: PointerEvent): void => {
    const { press } = this;
    if (press?.drags === undefined || press.pointer !== event.pointerId || this.locked) return;
    if (this.drag === undefined && isWithin(press, event, STILL_PX)) return;
    const drag = this.drag ?? this.begin(press.drags);
    if (drag === undefined) return;
    const { x, y } = travelled(press, event);
    const { width, height } = drag.size;
    const by = {
      minute: (x / width) * DAY_MINUTES,
      celsius: (-y / height) * (drag.scale.max - drag.scale.min),
    };
    this.drag = { ...drag, to: dragged(drag.from, by, drag.range, drag.scale) };
  };

  private begin(point: number): Drag | undefined {
    const points = this.weekPoints;
    const from = points?.[point];
    const block = this.week[this.block];
    if (points === undefined || from === undefined || block === undefined) return undefined;
    emit(this, "hm-typing-text", { typing: true });
    const range = moveRange(block, point);
    return { points, point, from, to: from, range, scale: this.scaleOf(points), size: this.box };
  }

  private readonly onRelease = (event: PointerEvent): void => {
    this.onMove(event);
    const { press, drag } = this;
    if (press?.pointer !== event.pointerId) return;
    this.putBack();
    if (drag !== undefined) this.move(drag.point, drag.from, drag.to);
    else if (!isWithin(press, event, TAP_PX)) return;
    else if (press.point === undefined) this.tap(press.place);
    else if (press.point !== press.drags) this.choose(press.point);
  };

  private readonly onCancel = (event: PointerEvent): void => {
    if (this.press?.pointer === event.pointerId) this.putBack();
  };

  /** Reports a new place; `celsius` only when it changed, as a preset is then none any more. */
  private move(point: number, from: PlotPoint, to: PlotPoint): void {
    if (to.minute === from.minute && to.celsius === from.celsius) return;
    const celsius = to.celsius === from.celsius ? undefined : to.celsius;
    emit(this, "hm-move-point", { point, minute: to.minute, celsius });
  }

  private tap(place: Place): void {
    const points = this.weekPoints;
    if (this.locked || points === undefined) return;
    const added = snap(pointAt(place, this.scaleOf(points)));
    if (points.length >= MAX_DAY_POINTS) {
      this.refused = (t) => t("panel.slot.add.full", { n: MAX_DAY_POINTS });
    } else if (points.some(({ minute }) => minute === added.minute)) {
      this.refuseTaken(added.minute);
    } else emit(this, "hm-add-point", added);
  }

  private onKey(event: KeyboardEvent, point: number): void {
    if (this.drag !== undefined) {
      if (event.key === "Escape") this.putBack();
      return;
    }
    const by = ARROWS[event.key];
    const deletes = event.key === "Delete";
    if (this.locked || (by === undefined && !deletes)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    this.refused = undefined;
    const from = this.weekPoints?.[point];
    const block = this.week[this.block];
    if (deletes) {
      // The day starts with its first point.
      if (point > 0) emit(this, "hm-delete-point", { point });
    } else if (by !== undefined && from !== undefined && block !== undefined) {
      this.move(point, from, stepped(from, by, moveRange(block, point)));
    }
  }

  private placeText({ minute, celsius }: PlotPoint, t: Translate): string {
    return t("panel.plot.place", {
      time: timeText(minute),
      value: formatTemperature(celsius, this.language),
    });
  }

  /** The Comfort and Eco lines, where the scale reaches them. */
  private lines(scale: Scale): readonly Readonly<{ name: "comfort" | "eco"; y: number }>[] {
    const { presets } = this;
    if (presets === undefined) return [];
    return (["comfort", "eco"] as const)
      .map((name) => ({ name, y: placeOf({ minute: 0, celsius: presets[name] }, scale).y }))
      .filter(({ y }) => y >= 0 && y <= 100);
  }

  private curve(places: readonly Place[], scale: Scale): TemplateResult {
    const line = ({ name, y }: Readonly<{ name: string; y: number }>): SVGTemplateResult =>
      svg`<line class="line ${name}" x1="0" x2="100" y1=${y} y2=${y} />`;
    return html`<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${this.lines(scale).map(line)}
      <path class="curve" d=${curvePath(places)} />
    </svg>`;
  }

  private labels(scale: Scale, t: Translate): TemplateResult {
    const degrees = (celsius: number): string => `${degreesText(celsius, this.language)}°`;
    return html`${this.lines(scale).map(
        ({ name, y }) =>
          html`<span class="line-text ${name}" style="top: ${y}%" aria-hidden="true"
            >${t(`panel.preset.${name}`)} ${degrees(this.presets?.[name] ?? 0)}</span
          >`,
      )}
      <span class="scale" style="top: 0%" aria-hidden="true">${degrees(scale.max)}</span>
      <span class="scale" style="top: 100%" aria-hidden="true">${degrees(scale.min)}</span>
      ${[0, 6, 12, 18, 24].map(
        (hour) =>
          html`<span class="hour" style="left: ${(hour / 24) * 100}%" aria-hidden="true"
            >${timeText(hour * 60).slice(0, 2)}</span
          >`,
      )}`;
  }

  private handles(
    points: readonly PlotPoint[],
    places: readonly Place[],
    t: Translate,
  ): readonly TemplateResult[] {
    const days = daysText(this.week[this.block]?.days ?? [], this.language);
    return places.map(({ x, y }, point) => {
      const at = points[point] ?? { minute: 0, celsius: 0 };
      const names = [
        "handle",
        ...(this.locked ? [] : ["free"]),
        ...(point === this.point ? ["selected"] : []),
        ...(point === this.point && this.chosen ? ["chosen"] : []),
        ...(point === this.drag?.point ? ["dragged"] : []),
      ];
      return html`<div
        class=${names.join(" ")}
        data-point=${point}
        style="left: ${x}%; top: ${y}%"
        role="slider"
        tabindex="0"
        aria-label=${t("panel.plot.point", { n: point + 1, m: points.length, days })}
        aria-valuemin=${MIN_TEMPERATURE}
        aria-valuemax=${MAX_TEMPERATURE}
        aria-valuenow=${at.celsius}
        aria-valuetext=${this.placeText(at, t)}
        aria-disabled=${this.locked ? "true" : "false"}
        @focus=${({ target }: Event) => {
          this.onFocus(target, point);
        }}
        @blur=${this.onBlur}
        @keydown=${(event: KeyboardEvent) => {
          this.onKey(event, point);
        }}
      ></div>`;
    });
  }

  /** The selected point's time and temperature beside its handle, kept inside the plot. */
  private place(
    points: readonly PlotPoint[],
    places: readonly Place[],
  ): TemplateResult | undefined {
    const shown = this.drag?.point ?? this.point;
    const at = points[shown];
    const place = places[shown];
    if (at === undefined || place === undefined) return undefined;
    const left = `clamp(36px, ${String(place.x)}%, calc(100% - 36px))`;
    return html`<span class="place" style="left: ${left}; top: ${place.y}%" aria-hidden="true"
      >${timeText(at.minute)} · ${degreesText(at.celsius, this.language)}°</span
    >`;
  }

  private plot(week: readonly PlotPoint[], t: Translate): TemplateResult {
    const { drag } = this;
    const points =
      drag === undefined
        ? week
        : drag.points.map((point, index) => (index === drag.point ? drag.to : point));
    const scale = drag?.scale ?? this.scaleOf(points);
    const places = points.map((point) => placeOf(point, scale));
    const days = daysText(this.week[this.block]?.days ?? [], this.language);
    return html`<div class="frame">
      <div
        class="plot"
        role="group"
        aria-label=${days}
        aria-describedby="caption"
        @pointerdown=${this.onPress}
        @pointermove=${this.onMove}
        @pointerup=${this.onRelease}
        @pointercancel=${this.onCancel}
        @lostpointercapture=${this.onCancel}
        @mousedown=${(event: Event) => {
          // The press gave the focus already; a tap's late mouse event would take it away.
          event.preventDefault();
        }}
      >
        ${this.curve(places, scale)} ${this.labels(scale, t)} ${this.place(points, places)}
        ${this.handles(points, places, t)}
      </div>
    </div>`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const points = this.drag?.points ?? this.weekPoints;
    return html`${
        points === undefined || points.length === 0
          ? html`<p class="unknown muted">${t("panel.plot.unknown")}</p>`
          : this.plot(points, t)
      }
      <p class="refused" role="status">${this.refused?.(t)}</p>
      <p class="caption muted" id="caption">
        ${t("panel.plot.caption")} ${this.locked ? nothing : t("panel.plot.hint")}
      </p>`;
  }
}

customElements.define("hm-week-plot", HmWeekPlot);

declare global {
  interface HTMLElementTagNameMap {
    "hm-week-plot": HmWeekPlot;
  }
}

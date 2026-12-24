import type { RawSeasonStart } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { DELETE_ICON } from "./icons.ts";
import { deepActive, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { STILL_PX, TAP_PX, isWithin, scrolls, travelled } from "./pointer.ts";
import { SEASONS } from "./schedule-form.ts";
import {
  MAX_SEASON_STARTS,
  MONTH_STARTS,
  YEAR_DAYS,
  addStart,
  dateText,
  dayOf,
  monthDay,
  monthNames,
  moveStart,
  rawDateText,
  removeStart,
  sameStarts,
  segments,
  setDate,
  setSeason,
  startRange,
  yearOrder,
} from "./season-dates.ts";
import type { DateRefusal, SeasonSegment, SeasonStarts } from "./season-dates.ts";
import { base } from "./theme.ts";
import { typedStyles } from "./typed-texts.ts";

/**
 * A pointer that is down on an edge at `x` and `y` of the window. `start`: the edge it means;
 * `drags`: the one it takes along, undefined: none, as the page scrolls with it.
 */
type Press = Readonly<{
  pointer: number;
  start: number;
  drags: number | undefined;
  x: number;
  y: number;
}>;

/** An edge on its way, with the starts and the strip's width in pixels as the drag found them. */
type Drag = Readonly<{
  starts: SeasonStarts;
  start: number;
  from: number;
  to: number;
  width: number;
}>;

/**
 * A date typed or picked beside the strip and not taken yet: `refused` once it could not be, `typing`
 * from a key on until its fields are left.
 */
type TypedDate = Readonly<{
  day: string;
  month: number;
  refused: DateRefusal | undefined;
  typing: boolean;
}>;

const ARROWS: Readonly<Partial<Record<string, number>>> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
};

const percent = (days: number): string => `${String((days / YEAR_DAYS) * 100)}%`;

const typedDay = (text: string): number | undefined =>
  /^\s*\d{1,2}\s*$/.test(text) ? Number(text) : undefined;

function refusalText(why: DateRefusal, language: Language): string {
  const t = translator(language);
  return why.refused === "out_of_order"
    ? t("panel.seasons.out_of_order", {
        min: dateText(why.min, language),
        max: dateText(why.max, language),
      })
    : t(`panel.seasons.${why.refused}`, { last: why.last });
}

/** The piece that goes without a name, as the season over New Year is named once, on its longer one. */
function unnamed(pieces: readonly SeasonSegment[]): SeasonSegment | undefined {
  const [first, last] = [pieces[0], pieces.at(-1)];
  if (first === undefined || last === undefined || first === last) return undefined;
  if (first.start !== last.start) return undefined;
  return first.to - first.from < last.to - last.from ? first : last;
}

/**
 * The year as a strip in its seasons, and each start date with controls below it. An edge is
 * dragged by whole days, or moved with the arrow keys, over New Year too, and stays a day from its
 * neighbours. Whoever is `locked` out sees the strip and the dates as text.
 *
 * It holds no dates: each change goes out as `hm-edit-starts` with all of them, and the page gives
 * them back as `starts`, in the order it got them. Starts of the same dates, as a state message
 * brings them, change nothing here. Other ones put a dragged edge back, choose none and drop what is
 * typed for a date that is gone. The focus stays with its start, wherever that is now; when it is
 * gone the strip has the focus, not another edge.
 *
 * `chosen` is the index of the edge the person went to, by a tap, the focus or its controls. The
 * strip sets it itself, and the page may too. A finger drags only that one; a swipe from any other
 * scrolls the page, as the browser reads the `touch-action` of the edge where the finger lands.
 *
 * A typed date is taken when its fields are left, on Enter, with another month and by `takeText`.
 * One that cannot be taken stays with its reason, and is tried again whenever the dates change, so
 * it is taken once there is room for it. `hm-typing-text` and `hm-invalid-text` tell the page of
 * such a text, the first also of an edge being dragged. A change of `resets`, and `locked`, let go
 * of both.
 */
export class HmSeasonStrip extends LitElement {
  static override properties = {
    starts: { attribute: false },
    today: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
    chosen: { attribute: false },
    resets: { attribute: false },
    drag: { state: true },
    typed: { state: true },
  };

  static override styles = [
    base,
    typedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
        --row: minmax(0, 1.3fr) 48px minmax(0, 1fr) 44px;
      }
      p {
        margin: 0;
      }
      .frame {
        padding: 28px 14px 22px;
      }
      .locked .frame {
        padding: 0 0 22px;
      }
      .strip {
        position: relative;
        height: 44px;
        user-select: none;
        -webkit-user-select: none;
      }
      .piece {
        position: absolute;
        inset-block: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        padding-inline: 6px;
        overflow: hidden;
        border-right: 1px solid var(--hm-surface-2);
        font-size: var(--hm-font-size-small);
      }
      .piece:first-of-type {
        border-radius: var(--hm-radius) 0 0 var(--hm-radius);
      }
      .piece.last {
        border-right: none;
        border-radius: 0 var(--hm-radius) var(--hm-radius) 0;
      }
      .piece.last:first-of-type {
        border-radius: var(--hm-radius);
      }
      /* Over New Year it is one season: no round end, and an arrow to the other piece. */
      .piece.from-before {
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
      }
      .piece.goes-on {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
      }
      .from-before::before,
      .goes-on::after {
        position: absolute;
        content: "‹";
        left: 2px;
      }
      .goes-on::after {
        content: "›";
        left: auto;
        right: 2px;
      }
      .piece span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .winter {
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
      }
      .autumn_spring {
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .summer {
        background: var(--hm-surface-1);
        color: var(--hm-text-secondary);
      }
      .month {
        position: absolute;
        top: calc(100% + 4px);
        box-sizing: border-box;
        overflow: hidden;
        border-left: 1px solid var(--hm-border);
        font-size: 11px;
        line-height: 16px;
        text-align: center;
        color: var(--hm-text-muted);
      }
      .month .narrow {
        display: none;
      }
      .today {
        position: absolute;
        inset-block: -4px;
        border-left: 2px dotted var(--hm-text-primary);
        transform: translateX(-1px);
        pointer-events: none;
      }
      .today-text::before {
        content: "";
        display: inline-block;
        height: 12px;
        margin-right: var(--hm-space-2);
        border-left: 2px dotted var(--hm-text-primary);
        vertical-align: -2px;
      }
      .handle {
        position: absolute;
        inset-block: 0;
        width: 26px;
        transform: translateX(-50%);
        display: grid;
        place-items: center;
        cursor: grab;
      }
      /* Only this one keeps a finger from scrolling the page. */
      .handle.chosen {
        z-index: 1;
        touch-action: none;
      }
      .handle.dragged {
        cursor: grabbing;
      }
      .handle::before {
        content: "";
        width: 4px;
        height: 100%;
        border-radius: 2px;
        background: var(--hm-text-primary);
      }
      .handle.chosen::before {
        width: 8px;
        height: calc(100% + 8px);
        border-radius: 4px;
      }
      .handle:focus-visible {
        outline: none;
      }
      .handle:focus-visible::before {
        outline: 2px solid var(--hm-text-accent);
        outline-offset: 2px;
      }
      .place {
        position: absolute;
        bottom: calc(100% + 8px);
        transform: translateX(-50%);
        font-size: var(--hm-font-size-small);
        font-weight: 500;
        line-height: 1;
        white-space: nowrap;
        pointer-events: none;
      }
      .rows {
        display: flex;
        flex-direction: column;
        max-width: 480px;
      }
      .head,
      .row {
        display: grid;
        grid-template-columns: var(--row);
        gap: var(--hm-space-1);
        align-items: center;
        padding: var(--hm-space-1);
        border-radius: var(--hm-radius);
      }
      .row[aria-current] {
        background: var(--hm-surface-1);
      }
      .row select,
      .row input[type="text"] {
        width: 100%;
        min-width: 0;
        text-overflow: ellipsis;
      }
      .row select[aria-invalid="true"] {
        border-color: var(--hm-text-danger);
      }
      .remove {
        display: flex;
        align-items: center;
        justify-content: center;
        padding-inline: var(--hm-space-2);
      }
      .remove svg {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
      }
      .adding {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2) var(--hm-space-3);
      }
      .field-error span {
        display: block;
      }
      .about {
        font-weight: 500;
      }
      .dates {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-wrap: wrap;
        gap: var(--hm-space-2);
      }
      .dates li {
        padding: 2px var(--hm-space-2);
        border-radius: var(--hm-radius);
        font-size: var(--hm-font-size-small);
      }
      @media (max-width: 600px) {
        .month .short {
          display: none;
        }
        .month .narrow {
          display: inline;
        }
        .row select {
          padding-inline: 2px;
        }
      }
      @media (pointer: coarse), (max-width: 600px) {
        .handle {
          width: 44px;
        }
        /* Clear of the finger that drags the edge. */
        .frame {
          padding-top: 44px;
        }
        .place {
          bottom: calc(100% + 22px);
        }
      }
    `,
  ];

  /** In any order; an index means its start until the page gives other ones. */
  declare starts: SeasonStarts;
  /** The date in the house's zone, `"MM-DD"`, 29 February too; undefined while it is not known. */
  declare today: string | undefined;
  declare locked: boolean;
  declare language: Language;
  declare chosen: number | undefined;
  declare resets: number;
  declare drag: Drag | undefined;
  /** By the date of their start, which no other start has. */
  declare typed: ReadonlyMap<string, TypedDate>;
  private press: Press | undefined = undefined;
  /**
   * The indexes in the order of the year, as they were when a start came or went: an edge that moves
   * over New Year keeps its place, and so its focus.
   */
  private order: readonly number[] = [];
  /**
   * Who each start is, by its index: its controls are kept by it. An edit carries them along; after
   * a change from elsewhere the same date is the same start.
   */
  private ids: readonly number[] = [];
  private lastId = 0;
  /** The starts of the last edit and who they are, which are no news when they come back. */
  private sent: Readonly<{ starts: SeasonStarts; ids: readonly number[] }> | undefined = undefined;
  /** An Add or Remove the page has not answered; nothing any more once the person went on. */
  private awaited: "add" | "remove" | undefined = undefined;
  /** Gives the focus on, once the starts are shown. */
  private focusNext: (() => void) | undefined = undefined;
  /** While the controls are put in their places, one that loses the focus was not left. */
  private placing = false;
  /** What had the focus when the window lost it, and gets it back without the person going there. */
  private given: EventTarget | undefined = undefined;
  /** The element the strip is in: once out of the page, the strip's own events reach nobody. */
  private outer: HTMLElement | undefined = undefined;

  constructor() {
    super();
    this.starts = [];
    this.today = undefined;
    this.locked = true;
    this.language = "en";
    this.chosen = undefined;
    this.resets = 0;
    this.drag = undefined;
    this.typed = new Map();
    this.addEventListener("keydown", this.goOn);
    this.addEventListener("pointerdown", this.goOn);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const root = this.getRootNode();
    this.outer =
      root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : undefined;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    const held = this.drag !== undefined || this.typed.size > 0;
    this.press = undefined;
    this.drag = undefined;
    this.typed = new Map();
    if (held) this.report();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    // First, as new starts would take a refused date that is let go here.
    if (changed.has("resets") || this.locked) {
      this.putBack();
      if (this.typed.size > 0) this.keepTyped(() => false);
    }
    if (changed.has("starts")) this.follow(changed.get("starts") ?? [], changed.has("chosen"));
  }

  protected override update(changed: PropertyValues<this>): void {
    this.placing = true;
    super.update(changed);
    this.placing = false;
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("language") && this.reason() !== undefined) this.report();
    this.focusNext?.();
    this.focusNext = undefined;
  }

  /** Takes in the starts the page gave; `chose`: it chose an edge along with them. */
  private follow(before: SeasonStarts, chose: boolean): void {
    const { starts } = this;
    if (this.hasUpdated && sameStarts(starts, before)) return;
    const { sent } = this;
    const own = sent !== undefined && sameStarts(starts, sent.starts);
    this.sent = undefined;
    if (own) this.ids = sent.ids;
    else {
      this.putBack();
      if (!chose) this.chosen = undefined;
      this.keepFocus();
      const known = new Map(before.map(({ from }, n) => [from, this.ids[n]]));
      this.ids = starts.map(({ from }) => known.get(from) ?? this.newId());
    }
    if (own && starts.length !== before.length) this.settle(starts.length - before.length);
    this.awaited = undefined;
    if (!own || starts.length !== before.length) this.order = yearOrder(starts);
    const dates = new Set(starts.map(({ from }) => from));
    if ([...this.typed.keys()].some((from) => !dates.has(from))) {
      this.keepTyped((from) => dates.has(from));
    }
    // Someone else's change may have made room too; one of its own did that before it went out.
    if (!own) this.edit(this.retry(starts));
  }

  private newId(): number {
    this.lastId += 1;
    return this.lastId;
  }

  /** The control that has the focus keeps it as the starts change places; see the class. */
  private keepFocus(): void {
    const control = deepActive(this.ownerDocument);
    if (control === undefined || !this.renderRoot.contains(control)) return;
    this.focusNext = () => {
      if (!control.isConnected) takeLostFocus(this.renderRoot.querySelector(".strip"));
      else if (deepActive(this.ownerDocument) !== control) {
        // The person did not go there: it chooses no edge.
        this.given = control;
        control.focus({ preventScroll: true });
      }
    };
  }

  /** The page took an Add or a Remove, `by` one: chooses and focuses what follows from it. */
  private settle(by: number): void {
    const { awaited } = this;
    if (by < 0) this.chosen = undefined;
    if (awaited === "remove") {
      // Not to the next Remove, which a second Enter would press.
      this.focusNext = () => {
        this.renderRoot.querySelector<HTMLElement>(".add")?.focus();
      };
    } else if (awaited === "add") {
      const start = this.starts.length - 1;
      this.chosen = start;
      this.focusNext = () => {
        this.handle(start)?.focus();
      };
    }
  }

  /** The person went on: an answer that still comes does not move the focus. */
  private readonly goOn = (): void => {
    this.awaited = undefined;
  };

  /**
   * Takes what is typed, as leaving its fields does; the page asks for it before it saves. An edge
   * that is still dragged goes back.
   */
  takeText(): void {
    this.putBack();
    if (!this.locked) this.take();
  }

  /** Ends a press, and a drag as if it had not been. */
  private putBack(): void {
    this.press = undefined;
    if (this.drag === undefined) return;
    this.drag = undefined;
    this.report();
  }

  private keepTyped(keeps: (from: string) => boolean): void {
    this.typed = new Map([...this.typed].filter(([from]) => keeps(from)));
    this.report();
  }

  /** Takes every typed date. */
  private take(): void {
    this.edit(this.allTaken());
  }

  /** The starts with every typed date that can be taken. */
  private allTaken(): SeasonStarts {
    return this.withTyped(this.starts, () => true);
  }

  /** The starts with each refused date that fits by now; the others get their reason anew. */
  private retry(starts: SeasonStarts): SeasonStarts {
    return this.withTyped(starts, ({ refused, typing }) => refused !== undefined && !typing);
  }

  /**
   * The starts with the typed dates that `tries` names and that can be taken. Each that is taken may
   * make room for another, so the ones left are tried again.
   */
  private withTyped(starts: SeasonStarts, tries: (typed: TypedDate) => boolean): SeasonStarts {
    const tried = new Set(
      [...this.typed].filter(([, typed]) => tries(typed)).map(([from]) => from),
    );
    if (tried.size === 0) return starts;
    const left = new Map(this.typed);
    let next = starts;
    for (let again = true; again;) {
      again = false;
      for (const [from, typed] of left) {
        if (!tried.has(from)) continue;
        const index = next.findIndex((start) => start.from === from);
        const result = setDate(next, index, typed.month, typedDay(typed.day));
        if ("starts" in result) {
          next = result.starts;
          left.delete(from);
          again = true;
        } else left.set(from, { ...typed, refused: result, typing: false });
      }
    }
    this.typed = left;
    this.report();
    return next;
  }

  /** The first refused date's reason. */
  private reason(): string | undefined {
    const refused = [...this.typed.values()].find((typed) => typed.refused !== undefined)?.refused;
    return refused === undefined ? undefined : refusalText(refused, this.language);
  }

  private report(): void {
    const from = this.isConnected ? this : (this.outer ?? this);
    emit(from, "hm-typing-text", { typing: this.typed.size > 0 || this.drag !== undefined });
    emit(from, "hm-invalid-text", { reason: this.reason() });
  }

  /** Reports changed starts, with the refused dates that they make room for; `ids`: who they are. */
  private edit(changed: SeasonStarts, ids = this.ids): void {
    if (sameStarts(changed, this.starts)) return;
    const starts = this.retry(changed);
    this.sent = { starts, ids };
    emit(this, "hm-edit-starts", { starts });
  }

  /** Moves an edge, which answers what was typed for its date. */
  private move(starts: SeasonStarts, start: number, day: number): void {
    const moved = moveStart(starts, start, day);
    if (sameStarts(moved, this.starts)) return;
    const date = starts[start]?.from;
    if (date !== undefined && this.typed.has(date)) this.keepTyped((from) => from !== date);
    this.edit(moved);
  }

  private handle(start: number): HTMLElement | null {
    return this.renderRoot.querySelector(`.handle[data-start="${String(start)}"]`);
  }

  /** A focus that comes back with the window chooses no edge. */
  private onFocus(target: EventTarget | null, start: number): void {
    if (target === this.given) return;
    this.given = undefined;
    this.goOn();
    this.chosen = start;
  }

  private readonly onBlur = ({ target }: Event): void => {
    if (this.placing) return;
    // With the window the focus stays where it is; else the person went away from it.
    if (deepActive(this.ownerDocument) === target) this.given = target;
    else if (target === this.given) this.given = undefined;
  };

  private readonly onPress = (event: PointerEvent): void => {
    if (event.button !== 0 || !event.isPrimary) return;
    this.putBack();
    const { target, currentTarget, clientX: x, clientY: y } = event;
    const handle = target instanceof Element ? target.closest(".handle") : null;
    if (handle === null || !(currentTarget instanceof HTMLElement)) return;
    const start = this.nearest(x, currentTarget.getBoundingClientRect());
    const drags = !scrolls(event) ? start : handle.matches(".chosen") ? this.chosen : undefined;
    this.press = { pointer: event.pointerId, start, drags, x, y };
    if (drags === undefined) return;
    currentTarget.setPointerCapture(event.pointerId);
    this.choose(drags);
  };

  /** Edges may lie over each other: the pointer means the nearest one. */
  private nearest(x: number, { left, width }: DOMRect): number {
    const day = ((x - left) / width) * YEAR_DAYS;
    const far = this.starts.map(({ from }) => Math.abs(dayOf(from) - day));
    return far.indexOf(Math.min(...far));
  }

  /** Chooses an edge and gives it the focus. */
  private choose(start: number): void {
    // First, as a field that loses the focus by it takes its text.
    this.handle(start)?.focus({ preventScroll: true });
    this.chosen = start;
  }

  private readonly onMove = (event: PointerEvent): void => {
    const { press } = this;
    if (press?.drags === undefined || press.pointer !== event.pointerId) return;
    if (this.drag === undefined && isWithin(press, event, STILL_PX)) return;
    const drag = this.drag ?? this.begin(press.drags);
    const days = Math.round((travelled(press, event).x / drag.width) * YEAR_DAYS);
    this.drag = { ...drag, to: drag.from + days };
  };

  private begin(start: number): Drag {
    const { starts } = this;
    const from = dayOf(starts[start]?.from ?? "");
    const width = this.renderRoot.querySelector(".strip")?.getBoundingClientRect().width ?? 0;
    const drag = { starts, start, from, to: from, width };
    this.drag = drag;
    this.report();
    return drag;
  }

  private readonly onRelease = (event: PointerEvent): void => {
    this.onMove(event);
    const { press, drag } = this;
    if (press?.pointer !== event.pointerId) return;
    this.putBack();
    if (drag !== undefined) this.move(drag.starts, drag.start, drag.to);
    else if (press.start !== press.drags && isWithin(press, event, TAP_PX))
      this.choose(press.start);
  };

  private readonly onCancel = (event: PointerEvent): void => {
    if (this.press?.pointer === event.pointerId) this.putBack();
  };

  private onKey(event: KeyboardEvent, start: number): void {
    if (this.drag !== undefined) {
      if (event.key === "Escape") this.putBack();
      return;
    }
    const by = ARROWS[event.key];
    if (by === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    this.chosen = start;
    this.move(this.starts, start, dayOf(this.starts[start]?.from ?? "") + by);
  }

  /** Keeps what a date's fields say while it is not the start's own date. */
  private type(from: string, fields: Partial<Pick<TypedDate, "day" | "month">>): void {
    const own = monthDay(dayOf(from));
    const before = this.typed.get(from) ?? { ...own, day: String(own.day), refused: undefined };
    const next = { ...before, ...fields, typing: true };
    const typed = new Map(this.typed);
    if (next.day === String(own.day) && next.month === own.month) typed.delete(from);
    else typed.set(from, next);
    this.typed = typed;
    this.report();
  }

  /** The day and the month are one text: going from one to the other leaves neither. */
  private readonly onLeave = ({ target, currentTarget, relatedTarget }: FocusEvent): void => {
    const isDate = (at: EventTarget | null): boolean =>
      at instanceof Element && at.matches(".day, .month-field");
    const stays =
      isDate(relatedTarget) &&
      currentTarget instanceof Element &&
      currentTarget.contains(relatedTarget as Element);
    if (this.placing) return;
    // The window lost the focus, not the field: the text may be half typed.
    if (!isDate(target) || stays || deepActive(this.ownerDocument) === target) return;
    this.take();
  };

  private readonly onAdd = (): void => {
    const starts = this.allTaken();
    this.awaited = "add";
    const more = addStart(starts);
    if (more === undefined) this.edit(starts);
    else this.edit(more, [...this.ids, this.newId()]);
  };

  private onRemove(start: number): void {
    const date = this.starts[start]?.from;
    if (date !== undefined && this.typed.has(date)) this.keepTyped((from) => from !== date);
    const starts = this.allTaken();
    this.awaited = "remove";
    const fewer = removeStart(starts, start);
    if (fewer === undefined) this.edit(starts);
    else
      this.edit(
        fewer,
        this.ids.filter((_, n) => n !== start),
      );
  }

  private startText({ from, season }: RawSeasonStart, t: Translate): string {
    return t("panel.seasons.start", {
      season: t(`season.${season}`),
      date: dateText(dayOf(from), this.language),
    });
  }

  private pieces(starts: SeasonStarts, t: Translate): readonly TemplateResult[] {
    const pieces = segments(starts);
    const without = unnamed(pieces);
    return pieces.map((piece, n) => {
      const last = n === pieces.length - 1;
      const names = [
        "piece",
        piece.season,
        ...(last ? ["last"] : []),
        ...(without !== undefined && n === 0 ? ["from-before"] : []),
        ...(without !== undefined && last ? ["goes-on"] : []),
      ];
      return html`<div
        class=${names.join(" ")}
        style="left: ${percent(piece.from)}; width: ${percent(piece.to - piece.from)}"
        aria-hidden="true"
      >
        ${piece === without ? nothing : html`<span>${t(`season.${piece.season}`)}</span>`}
      </div>`;
    });
  }

  private months(): readonly TemplateResult[] {
    const short = monthNames(this.language, "short");
    const narrow = monthNames(this.language, "narrow");
    return MONTH_STARTS.map((from, n) => {
      const days = (MONTH_STARTS[n + 1] ?? YEAR_DAYS) - from;
      return html`<span
        class="month"
        style="left: ${percent(from)}; width: ${percent(days)}"
        aria-hidden="true"
        ><span class="short">${short[n]}</span><span class="narrow">${narrow[n]}</span></span
      >`;
    });
  }

  /** By start, as the rows are: one that comes in between leaves the focus where it is. */
  private handles(starts: SeasonStarts, t: Translate): unknown {
    const handle = (start: number, n: number): TemplateResult => {
      const item = starts[start];
      const before = starts[this.order.at(n - 1) ?? start];
      const day = dayOf(item?.from ?? "");
      const { min, max } = startRange(starts, start);
      const names = [
        "handle",
        ...(start === this.chosen ? ["chosen"] : []),
        ...(start === this.drag?.start ? ["dragged"] : []),
      ];
      const season = t(`season.${item?.season ?? "winter"}`);
      return html`<div
        class=${names.join(" ")}
        data-start=${start}
        style="left: ${percent(day)}"
        role="slider"
        tabindex="0"
        aria-label=${
          starts.length === 1
            ? t("panel.seasons.edge.only", { season })
            : t("panel.seasons.edge", { season, before: t(`season.${before?.season ?? "winter"}`) })
        }
        aria-valuemin=${min}
        aria-valuemax=${max}
        aria-valuenow=${day}
        aria-valuetext=${dateText(day, this.language)}
        @focus=${({ target }: Event) => {
          this.onFocus(target, start);
        }}
        @blur=${this.onBlur}
        @keydown=${(event: KeyboardEvent) => {
          this.onKey(event, start);
        }}
      ></div>`;
    };
    return repeat(this.order, (start) => this.ids[start], handle);
  }

  /** The chosen edge's date above it, kept inside the strip. */
  private place(starts: SeasonStarts): TemplateResult | typeof nothing {
    const item = starts[this.drag?.start ?? this.chosen ?? -1];
    if (item === undefined) return nothing;
    const day = dayOf(item.from);
    return html`<span
      class="place"
      style="left: clamp(18px, ${percent(day)}, calc(100% - 18px))"
      aria-hidden="true"
      >${dateText(day, this.language, "short")}</span
    >`;
  }

  private todayMark(): TemplateResult | typeof nothing {
    if (this.today === undefined) return nothing;
    const middle = dayOf(this.today) + 0.5;
    return html`<span class="today" style="left: ${percent(middle)}" aria-hidden="true"></span>`;
  }

  private todayText(t: Translate): TemplateResult | typeof nothing {
    if (this.today === undefined) return nothing;
    const date = rawDateText(this.today, this.language);
    return html`<p class="today-text muted">${t("panel.seasons.today", { date })}</p>`;
  }

  private row(start: number, months: readonly string[], t: Translate): TemplateResult {
    const item = this.starts[start];
    if (item === undefined) return html``;
    const { from, season } = item;
    const own = monthDay(dayOf(from));
    const typed = this.typed.get(from);
    const invalid = typed?.refused !== undefined;
    const reason = invalid ? `date-error-${String(start)}` : nothing;
    const month = typed?.month ?? own.month;
    const date = dateText(dayOf(from), this.language);
    return html`<div
      class="row"
      data-start=${start}
      role="group"
      aria-label=${this.startText(item, t)}
      aria-current=${start === this.chosen ? "true" : nothing}
      @focusin=${({ target }: Event) => {
        this.onFocus(target, start);
      }}
      @focusout=${(event: FocusEvent) => {
        this.onBlur(event);
        this.onLeave(event);
      }}
    >
      <select
        class="season"
        aria-label=${t("panel.seasons.season")}
        @change=${({ target }: Event) => {
          if (!(target instanceof HTMLSelectElement)) return;
          const picked = SEASONS.find((name) => name === target.value);
          if (picked !== undefined) {
            this.edit(setSeason(this.allTaken(), start, picked));
          }
        }}
      >
        ${SEASONS.map(
          (name) =>
            html`<option value=${name} .selected=${live(name === season)}>
              ${t(`season.${name}`)}
            </option>`,
        )}
      </select>
      <input
        type="text"
        class="day"
        inputmode="numeric"
        autocomplete="off"
        maxlength="4"
        aria-label=${t("panel.seasons.day")}
        aria-invalid=${invalid ? "true" : "false"}
        aria-describedby=${reason}
        .value=${live(typed?.day ?? String(own.day))}
        @input=${({ target }: Event) => {
          if (target instanceof HTMLInputElement) this.type(from, { day: target.value });
        }}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Enter" && !event.isComposing) this.take();
        }}
      />
      <select
        class="month-field"
        aria-label=${t("panel.seasons.month")}
        aria-invalid=${invalid ? "true" : "false"}
        aria-describedby=${reason}
        @change=${({ target }: Event) => {
          if (!(target instanceof HTMLSelectElement)) return;
          this.type(from, { month: Number(target.value) });
          this.take();
        }}
      >
        ${months.map(
          (name, n) =>
            html`<option value=${n + 1} .selected=${live(n + 1 === month)}>${name}</option>`,
        )}
      </select>
      <button
        type="button"
        class="remove"
        aria-label=${t("panel.seasons.remove", { date })}
        title=${t("panel.seasons.remove", { date })}
        aria-describedby=${this.starts.length === 1 ? "limit" : nothing}
        ?disabled=${this.starts.length === 1}
        @click=${() => {
          this.onRemove(start);
        }}
      >
        ${DELETE_ICON}
      </button>
    </div>`;
  }

  /**
   * Below every button: a reason that comes up as a field is left moves none from the pointer. So
   * each names its date, on a line of its own.
   */
  private errors(t: Translate): readonly TemplateResult[] {
    return this.order.flatMap((start) => {
      const item = this.starts[start];
      const refused = this.typed.get(item?.from ?? "")?.refused;
      if (item === undefined || refused === undefined) return [];
      return [
        html`<p class="field-error" role="alert">
          <span class="about">${this.startText(item, t)}</span>
          <span class="reason" id="date-error-${start}">
            ${refusalText(refused, this.language)}
          </span>
        </p>`,
      ];
    });
  }

  private controls(t: Translate): TemplateResult {
    const { length } = this.starts;
    const full = length >= MAX_SEASON_STARTS;
    const limit = full
      ? t("panel.seasons.add.full", { n: MAX_SEASON_STARTS })
      : length === 1
        ? t("panel.seasons.remove.last")
        : undefined;
    const months = monthNames(this.language, "long");
    return html`<p class="muted" id="hint">${t("panel.seasons.hint")}</p>
      <div class="rows">
        <div class="head muted" aria-hidden="true">
          <span>${t("panel.seasons.season")}</span>
          <span>${t("panel.seasons.day")}</span>
          <span>${t("panel.seasons.month")}</span>
        </div>
        ${repeat(
          this.order,
          (start) => this.ids[start],
          (start) => this.row(start, months, t),
        )}
      </div>
      <div class="adding">
        <button
          type="button"
          class="add"
          aria-describedby=${full ? "limit" : nothing}
          ?disabled=${full}
          @click=${this.onAdd}
        >
          ${t("panel.seasons.add")}
        </button>
        ${limit === undefined ? nothing : html`<span class="muted" id="limit">${limit}</span>`}
      </div>
      ${this.errors(t)}`;
  }

  /** The strip and the dates for who may only read them. */
  private reading(t: Translate): TemplateResult {
    return html`<div class="locked">
        <div class="frame">
          <div class="strip">
            ${this.pieces(this.starts, t)} ${this.months()} ${this.todayMark()}
          </div>
        </div>
      </div>
      ${this.todayText(t)}
      <ul class="dates">
        ${this.order.flatMap((start) => {
          const item = this.starts[start];
          return item === undefined
            ? []
            : [html`<li class=${item.season}>${this.startText(item, t)}</li>`];
        })}
      </ul>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (this.starts.length === 0) return nothing;
    const t = translator(this.language);
    if (this.locked) return this.reading(t);
    const { drag } = this;
    const starts = drag === undefined ? this.starts : moveStart(drag.starts, drag.start, drag.to);
    return html`<div class="frame">
        <div
          class="strip"
          role="group"
          tabindex="-1"
          aria-label=${t("panel.seasons.strip")}
          aria-describedby="hint"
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
          ${this.pieces(starts, t)} ${this.months()} ${this.todayMark()} ${this.place(starts)}
          ${this.handles(starts, t)}
        </div>
      </div>
      ${this.todayText(t)} ${this.controls(t)}`;
  }
}

customElements.define("hm-season-strip", HmSeasonStrip);

declare global {
  interface HTMLElementTagNameMap {
    "hm-season-strip": HmSeasonStrip;
  }
}

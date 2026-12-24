import type { ApiError, HouseChoice, MeView, StateView } from "@heatmaster/core";
import { LitElement, css, html, noChange, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { formatDateTimeIn, fromLocalField, toLocalField } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import { calendarEvent, eventKey, rangeByHand, sameEvent, shortTitle } from "../vacation.ts";
import type { CalendarEventView, EventKey } from "../vacation.ts";
import { eventRule, modeNote, rangeRule } from "./house-notes.ts";
import { deepActive, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { houseChoiceText } from "./saved-text.ts";
import type { Saved } from "./saved-text.ts";
import type { ActionKey } from "./store.ts";
import { base } from "./theme.ts";

const HOUSE_CHOICES: readonly HouseChoice[] = ["auto", "home", "away", "vacation"];

/** The vacation fields (`datetime-local` values in the house zone). */
type RangeFields = Readonly<{ from: string; until: string }>;

const NO_RANGE: RangeFields = { from: "", until: "" };

function sameFields(a: RangeFields, b: RangeFields): boolean {
  return a.from === b.from && a.until === b.until;
}

/** The call in flight, with what the person had chosen or typed when it was sent. */
type Sent =
  | Readonly<{ kind: "mode"; mode: HouseChoice }>
  | Readonly<{ kind: "range"; fields: RangeFields }>
  | Readonly<{ kind: "event" }>;

/** The choice in force: the forced mode, else auto; undefined while it is not known. */
function choiceInForce(state: StateView | undefined): HouseChoice | undefined {
  const house = state?.houseMode;
  if (house === undefined) return undefined;
  if (!house.forced) return "auto";
  // A pause makes the house Home; the state does not name the forced mode that it interrupts.
  return house.reason === "near_home" ? undefined : house.mode;
}

/** The fields of the range by hand; empty for none, and for one past its end. */
function plannedFields(state: StateView | undefined, nowMs: number): RangeFields {
  const range = state?.houseMode === undefined ? undefined : rangeByHand(state.houseMode, nowMs);
  if (state === undefined || range === undefined || range.over) return NO_RANGE;
  return {
    from: toLocalField(range.from, state.timeZone),
    until: toLocalField(range.until, state.timeZone),
  };
}

/**
 * The house mode and the planned Vacation, for everyone: Auto, Home, Away or Vacation, sent by its
 * Save; apart from them the range by hand with its own buttons, and the event of the calendar that
 * plans a Vacation, which can be ignored. It says what ends or starts each (`house-notes.ts`).
 *
 * The chosen mode and the typed dates are two drafts, also a date typed only in part, which the
 * browser gives no value and no event for. While there is none, the state is shown. A call
 * that the server accepts drops its own draft, unless that was changed after it was sent. Then
 * `hm-house-mode-done` says, once, that nothing is left to save. After an event was ignored it waits
 * for the state: when another event takes the place, the person has to see that instead.
 * `holdsUnsaved` says whether leaving the page would lose a draft; it is asked then, as nothing tells
 * of a date typed only in part. What a page has to say of the mode goes into the slot, under the modes.
 */
export class HmHouseMode extends LitElement {
  static override properties = {
    state: { attribute: false },
    me: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    busy: { attribute: false },
    saved: { attribute: false },
    errors: { attribute: false },
    picked: { state: true },
    typed: { state: true },
    rangeError: { state: true },
    headingLevel: { attribute: false },
  };

  static override styles = [
    base,
    css`
      :host {
        display: block;
      }
      .modes,
      .mode-row,
      .vacation-plan {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .modes button[aria-pressed="true"],
      .mode-save {
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
        border-color: var(--hm-text-accent);
      }
      .now-note p,
      .mode-row,
      .mode-error,
      .vacation-plan {
        margin: var(--hm-space-2) 0 0;
      }
      .now-note p {
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
      }
      .mode-row .mode-hint {
        flex: 1 1 200px;
      }
      p {
        margin: 0;
      }
      .vacation-plan,
      .event {
        border-top: 1px solid var(--hm-border);
        padding-top: var(--hm-space-2);
      }
      .vacation-title,
      .vacation-hint,
      .range-notes,
      .vacation-error {
        flex-basis: 100%;
      }
      h3,
      h4,
      h5 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0;
      }
      .overlap {
        margin-bottom: var(--hm-space-1);
      }
      .refused {
        color: var(--hm-text-danger);
      }
      .event {
        margin-top: var(--hm-space-3);
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--hm-space-1);
      }
      /* The title is someone else's text, of any length: two lines are shown, the rest is there to read out. */
      .event-title {
        max-width: 100%;
        overflow: hidden;
        overflow-wrap: anywhere;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
      }
    `,
  ];

  declare state: StateView | undefined;
  /** Who looks. Nothing here is for admins only. */
  declare me: MeView;
  declare language: Language;
  declare nowMs: number;
  /** Whether a call of this element is in flight: no other is sent meanwhile. */
  declare busy: boolean;
  /** The call accepted last, a new object for each; one from before this element is passed over. */
  declare saved: Saved | undefined;
  /** The store's errors; `house_mode`, `vacation` and `vacation_event` are shown here. */
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  /** The mode the person chose and did not save; undefined: none, so the one in force is shown. */
  declare picked: HouseChoice | undefined;
  /** The range fields as typed and not saved; undefined: they show the range there is. */
  declare typed: RangeFields | undefined;
  /** The level of the heading of the planned vacation; that of the calendar's event is below it. */
  declare headingLevel: 3 | 4;
  /** Why the range typed last could not be sent: a field is not a time, or it ends too early. */
  declare rangeError: "incomplete" | "invalid" | undefined;

  private sent: Sent | undefined = undefined;
  /** What the server accepted, until the next state message, which shows it. */
  private savedMode: HouseChoice | undefined = undefined;
  private savedRange: RangeFields | undefined = undefined;
  /** What the fields held when a date typed only in part made `typed`; else undefined. */
  private frozen: RangeFields | undefined = undefined;
  /** The refusal that a later message about the dates took the place of: it does not come back. */
  private outdated: ApiError | undefined = undefined;
  /** The event the person asked to ignore last. */
  private asked: EventKey | undefined = undefined;
  /** The event ignored last. */
  private ignored: EventKey | undefined = undefined;
  /** The state still shows the ignored event: the next one tells what became of its place. */
  private settling = false;
  /** A saved call left no draft: to be said after this update. */
  private finished = false;
  /** The control in here that had the focus before this update, or when its call was sent. */
  private focused: HTMLElement | undefined = undefined;

  constructor() {
    super();
    this.state = undefined;
    this.me = { role: "family" };
    this.language = "en";
    this.nowMs = 0;
    this.busy = false;
    this.saved = undefined;
    this.errors = new Map();
    this.picked = undefined;
    this.typed = undefined;
    this.rangeError = undefined;
    this.headingLevel = 3;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!this.hasUpdated) return;
    const active = deepActive(this.ownerDocument);
    if (active !== undefined && this.renderRoot.contains(active)) this.focused = active;
    this.keepHalfTyped();
    // The state first: one that came with an answer may still be from before the call.
    if (changed.has("state")) this.takeState(changed.get("state"));
    if (changed.has("saved") && this.saved !== undefined) this.takeSaved(this.saved);
    if (changed.has("busy") && !this.busy) {
      this.sent = undefined;
      // Chosen or typed back to what is in force while a call ran that was refused.
      if (this.picked === this.baseMode) this.picked = undefined;
      if (this.typed !== undefined && !this.rangeChanged) this.dropTyped();
    }
  }

  protected override updated(): void {
    if (this.finished) {
      this.finished = false;
      emit(this, "hm-house-mode-done", {});
    }
    const { focused } = this;
    // A button is disabled while its call runs: the focus waits for the answer.
    if (focused === undefined || this.busy) return;
    this.focused = undefined;
    const usable = focused.isConnected && !focused.matches(":disabled");
    takeLostFocus(usable ? focused : this.focusAfter(focused));
  }

  /** What gets the focus from a control that is gone or can no longer be used. */
  private focusAfter(control: HTMLElement): HTMLElement | null {
    const modes = control.matches(".mode-save")
      ? this.renderRoot.querySelector<HTMLElement>(
          '.modes button[aria-pressed="true"], .modes button',
        )
      : null;
    return modes ?? this.renderRoot.querySelector<HTMLElement>(".vacation-set");
  }

  /** A state message. A draft that has just become what is in force is none any more. */
  private takeState(before: StateView | undefined): void {
    if (!this.sending("range") && this.thawed) this.dropTyped();
    this.savedMode = undefined;
    this.savedRange = undefined;
    const mode = choiceInForce(this.state);
    if (!this.sending("mode") && this.picked === mode && choiceInForce(before) !== mode) {
      this.picked = undefined;
    }
    const fields = plannedFields(this.state, this.nowMs);
    const typed = this.typed !== undefined && sameFields(this.typed, fields);
    if (!this.sending("range") && typed && !sameFields(plannedFields(before, this.nowMs), fields)) {
      this.dropTyped();
    }
    if (this.settling) {
      this.settling = false;
      // While another call runs its answer decides.
      const gone = this.state?.houseMode?.calendar === undefined;
      this.finished = gone && !this.busy && !this.holdsDraft;
    }
  }

  /** The server accepted a call: its draft goes, unless it was changed since it was sent. */
  private takeSaved(saved: Saved): void {
    const { sent } = this;
    this.sent = undefined;
    switch (saved.kind) {
      case "house_mode":
        if (sent?.kind === "mode" && this.picked === sent.mode) this.picked = undefined;
        this.savedMode = saved.mode;
        break;
      case "vacation":
      case "vacation_cleared": {
        const { typed } = this;
        if (sent?.kind === "range" && typed !== undefined && sameFields(typed, sent.fields)) {
          this.typed = undefined;
        }
        const zone = this.state?.timeZone ?? "UTC";
        this.savedRange =
          saved.kind === "vacation"
            ? {
                from: toLocalField(Date.parse(saved.from), zone),
                until: toLocalField(Date.parse(saved.until), zone),
              }
            : NO_RANGE;
        this.rangeError = undefined;
        break;
      }
      case "event_ignored": {
        this.ignored = saved.event;
        const event = this.state?.houseMode?.calendar;
        if (event !== undefined) {
          this.settling = sameEvent(event, saved.event);
          return;
        }
        break;
      }
      default:
        return;
    }
    // After an ignored event the state still has to tell what became of its place.
    this.finished = !this.settling && !this.holdsDraft;
  }

  /** The fields show the range there is again, and what was wrong with the typed one is over. */
  private dropTyped(): void {
    this.typed = undefined;
    this.rangeError = undefined;
  }

  private sending(kind: Sent["kind"]): boolean {
    return this.busy && this.sent?.kind === kind;
  }

  /** The mode a choice is compared with: the one just saved, else the one in force. */
  private get baseMode(): HouseChoice | undefined {
    return this.savedMode ?? choiceInForce(this.state);
  }

  /** While one is being sent any choice counts, as what will be in force is not known. */
  private get modeChanged(): boolean {
    return this.picked !== undefined && (this.sending("mode") || this.picked !== this.baseMode);
  }

  /** The range there is, as its fields show it: the one just saved, else that of the state. */
  private get range(): RangeFields {
    return this.savedRange ?? plannedFields(this.state, this.nowMs);
  }

  private input(name: keyof RangeFields): HTMLInputElement | null {
    return this.renderRoot.querySelector(`input.vacation-${name}`);
  }

  /** Whether a date is typed only in part: the field then has no value, and sends no `input`. */
  private halfTyped(name: keyof RangeFields): boolean {
    return this.input(name)?.validity.badInput === true;
  }

  /**
   * A date typed only in part is a draft of the whole range, and no `input` told of it: both fields
   * stay as they are, whatever is planned meanwhile.
   */
  private keepHalfTyped(): void {
    if (this.typed !== undefined || !(this.halfTyped("from") || this.halfTyped("until"))) return;
    this.typed = { from: this.input("from")?.value ?? "", until: this.input("until")?.value ?? "" };
    this.frozen = this.typed;
  }

  /**
   * Whether a date was typed only in part and then emptied again: the fields hold what they held
   * then, so nothing is typed. No `input` tells of it, so it is asked; the next state is shown.
   */
  private get thawed(): boolean {
    const { typed, frozen } = this;
    if (typed === undefined || frozen === undefined || !sameFields(typed, frozen)) return false;
    return !this.halfTyped("from") && !this.halfTyped("until");
  }

  /** What the fields show: the draft, else the range there is; one typed only in part is empty. */
  private get fields(): RangeFields {
    const { from, until } = this.typed ?? this.range;
    return {
      from: this.halfTyped("from") ? "" : from,
      until: this.halfTyped("until") ? "" : until,
    };
  }

  private get rangeChanged(): boolean {
    if (this.halfTyped("from") || this.halfTyped("until")) return true;
    return !this.thawed && this.typed !== undefined && !sameFields(this.typed, this.range);
  }

  private get holdsDraft(): boolean {
    return this.modeChanged || this.rangeChanged;
  }

  /** Whether something in here would be lost with the page: not what is on its way to the server. */
  get holdsUnsaved(): boolean {
    const sent = this.busy ? this.sent : undefined;
    const mode = this.modeChanged && !(sent?.kind === "mode" && sent.mode === this.picked);
    const sentRange =
      sent?.kind === "range" && this.typed !== undefined && sameFields(this.typed, sent.fields);
    const half = this.halfTyped("from") || this.halfTyped("until");
    return mode || half || (this.rangeChanged && !sentRange);
  }

  private choose(mode: HouseChoice): void {
    this.picked = this.sending("mode") || mode !== this.baseMode ? mode : undefined;
  }

  private typeIn(name: keyof RangeFields, value: string): void {
    const fields = { ...this.fields, [name]: value };
    if (this.typed === undefined) this.frozen = undefined;
    this.rangeError = undefined;
    this.typed = this.sending("range") || !sameFields(fields, this.range) ? fields : undefined;
  }

  private readonly saveMode = (): void => {
    const mode = this.picked;
    if (this.busy || mode === undefined || !this.modeChanged) return;
    this.sent = { kind: "mode", mode };
    emit(this, "hm-set-house-mode", { mode });
  };

  /** The fields as instants; undefined when one is not a time, or the end is not after the start. */
  private instants(fields: RangeFields): Readonly<{ from: string; until: string }> | undefined {
    const zone = this.state?.timeZone ?? "UTC";
    const from = fromLocalField(fields.from, zone);
    const until = fromLocalField(fields.until, zone);
    if (from === undefined || until === undefined) return undefined;
    return Date.parse(until) > Date.parse(from) ? { from, until } : undefined;
  }

  private readonly setVacation = (): void => {
    if (this.busy) return;
    const { fields } = this;
    const range = this.instants(fields);
    if (range === undefined) {
      const zone = this.state?.timeZone ?? "UTC";
      const times = [fields.from, fields.until].map((field) => fromLocalField(field, zone));
      this.rangeError = times.includes(undefined) ? "incomplete" : "invalid";
      this.outdated = this.errors.get("vacation");
      return;
    }
    this.rangeError = undefined;
    this.sent = { kind: "range", fields };
    emit(this, "hm-set-vacation", range);
  };

  private readonly clearVacation = (): void => {
    if (this.busy) return;
    const half = (["from", "until"] as const).filter((name) => this.halfTyped(name));
    this.rangeError = undefined;
    if (half.length > 0) {
      if (this.typed === undefined) this.frozen = undefined;
      this.typed = this.fields;
      // The part is only in the field itself, where the empty value it has already is no change.
      for (const name of half) {
        const input = this.input(name);
        if (input !== null) input.value = "";
      }
    }
    this.sent = { kind: "range", fields: this.fields };
    emit(this, "hm-clear-vacation", {});
  };

  /** From when to when the Vacation of the calendar is; the end can be that of a later event. */
  private eventDates(event: CalendarEventView): Readonly<{ from: string; until: string }> {
    const at = (instant: number): string =>
      formatDateTimeIn(instant, this.state?.timeZone ?? "UTC", this.language);
    return { from: at(event.from), until: at(event.until) };
  }

  /**
   * It cannot be undone here and may end a Vacation of the whole house, so it asks first. The question
   * names the event, as another one can have taken the place under the same button.
   */
  private ignore(shown: CalendarEventView): void {
    if (this.busy) return;
    const t = translator(this.language);
    const event = eventKey(shown);
    const question =
      shown.startedAt === undefined
        ? "panel.house.event_ignore_question"
        : "panel.house.event_ignore_question_started";
    emit(this, "hm-confirm", {
      question: t(question, { title: shortTitle(shown.title), ...this.eventDates(shown) }),
      confirmed: () => {
        if (this.busy) return;
        this.sent = { kind: "event" };
        this.asked = event;
        emit(this, "hm-ignore-event", { event });
      },
    });
  }

  private modeButton(
    mode: HouseChoice,
    chosen: HouseChoice | undefined,
    t: Translate,
  ): TemplateResult {
    const inForce = mode === choiceInForce(this.state);
    return html`<button
      type="button"
      data-mode=${mode}
      aria-pressed=${mode === chosen ? "true" : "false"}
      @click=${() => {
        this.choose(mode);
      }}
    >
      ${houseChoiceText(mode, t)}
      ${inForce ? html`<span class="now">· ${t("panel.house.now")}</span>` : nothing}
    </button>`;
  }

  /** The mode: chosen first, sent only by Save, as it changes the whole house at once. */
  private modeBlock(t: Translate): TemplateResult {
    const chosen = this.picked ?? choiceInForce(this.state);
    const change = this.modeChanged;
    const error = this.errors.get("house_mode");
    const note =
      this.state === undefined ? undefined : modeNote(this.state, this.language, this.nowMs, t);
    let hint = t("panel.house.hint");
    if (change && chosen !== undefined) {
      hint =
        chosen === "auto"
          ? t("panel.house.hint_auto")
          : t("panel.house.hint_mode", { mode: houseChoiceText(chosen, t) });
    }
    return html`<div class="modes" role="group" aria-label=${t("panel.strip.house")}>
        ${HOUSE_CHOICES.map((mode) => this.modeButton(mode, chosen, t))}
      </div>
      <slot></slot>
      <div class="now-note" aria-live="polite">
        ${note === undefined ? nothing : html`<p>${note}</p>`}
      </div>
      <div class="mode-row">
        <p class="mode-hint muted" aria-live="polite">${hint}</p>
        <button
          type="button"
          class="mode-save"
          ?disabled=${this.busy || !change}
          @click=${this.saveMode}
        >
          ${t("panel.house.save")}
        </button>
      </div>
      ${
        error === undefined
          ? nothing
          : html`<p class="refused mode-error" role="alert">${errorText(error, t)}</p>`
      }`;
  }

  /**
   * Whether the dates typed overlap the Vacation of the calendar. Once saved they replace the events
   * of it that they overlap: several can make one Vacation, of which the state names the first.
   */
  private get replacesEvent(): boolean {
    const house = this.state?.houseMode;
    const event = house === undefined ? undefined : calendarEvent(house, this.nowMs);
    if (event === undefined || !this.rangeChanged) return false;
    const range = this.instants(this.fields);
    if (range === undefined) return false;
    // The server raises a start before now to now.
    const from = Math.max(Date.parse(range.from), this.nowMs);
    return from < event.until && event.from < Date.parse(range.until);
  }

  /** The range by hand, with its own buttons: one to come changes nothing now. */
  private vacationBlock(t: Translate): TemplateResult {
    const house = this.state?.houseMode;
    const planned =
      this.savedRange === undefined
        ? house !== undefined && rangeByHand(house, this.nowMs) !== undefined
        : !sameFields(this.savedRange, NO_RANGE);
    const refusal = this.errors.get("vacation");
    let error =
      refusal === undefined || refusal === this.outdated ? undefined : errorText(refusal, t);
    if (this.rangeError === "incomplete") error = t("panel.house.range_incomplete");
    if (this.rangeError === "invalid") error = t("error.vacation_range_invalid");
    const { fields } = this;
    const field = (name: "from" | "until"): TemplateResult => html`
      <label>
        ${t(`house.vacation.${name}`)}
        <input
          type="datetime-local"
          class="vacation-${name}"
          .value=${this.halfTyped(name) ? noChange : live(fields[name])}
          @input=${(event: Event) => {
            this.typeIn(name, (event.target as HTMLInputElement).value);
          }}
        />
      </label>
    `;
    return html`<div
      class="vacation-plan"
      role="group"
      aria-label=${t("panel.house.vacation_range")}
    >
      ${
        this.headingLevel === 3
          ? html`<h3 class="vacation-title">${t("panel.house.vacation_range")}</h3>`
          : html`<h4 class="vacation-title">${t("panel.house.vacation_range")}</h4>`
      }
      <p class="muted vacation-hint">${t("panel.house.vacation_hint")}</p>
      ${field("from")} ${field("until")}
      <button type="button" class="vacation-set" ?disabled=${this.busy} @click=${this.setVacation}>
        ${t("panel.house.vacation_save")}
      </button>
      <button
        type="button"
        class="vacation-clear"
        ?disabled=${this.busy || !planned}
        @click=${this.clearVacation}
      >
        ${t("panel.house.vacation_clear")}
      </button>
      ${
        error === undefined
          ? nothing
          : html`<p class="refused vacation-error" role="alert">${error}</p>`
      }
      <div class="range-notes" aria-live="polite">
        ${
          this.replacesEvent
            ? html`<p class="overlap">${t("panel.house.event_replaced")}</p>`
            : nothing
        }
        ${
          house === undefined
            ? nothing
            : html`<p class="muted range-rule">${rangeRule(house, this.nowMs, t)}</p>`
        }
      </div>
    </div>`;
  }

  /** The event shown now; undefined for none, and for one just ignored that the state still has. */
  private get event(): ReturnType<typeof calendarEvent> {
    const house = this.state?.houseMode;
    return house === undefined || this.settling ? undefined : calendarEvent(house, this.nowMs);
  }

  /** Why the event was not ignored; for one that changed meanwhile, with what is there now. */
  private eventError(event: EventKey | undefined, t: Translate): string | undefined {
    const error = this.errors.get("vacation_event");
    if (error === undefined) return undefined;
    if (error.code !== "vacation_event_changed") return errorText(error, t);
    const changed = t("panel.house.event_changed");
    if (event === undefined) return `${changed} ${t("panel.house.event_changed_none")}`;
    // The state may not have the change yet: the one shown is then the one the person asked about.
    return this.asked === undefined || sameEvent(event, this.asked)
      ? changed
      : `${changed} ${t("panel.house.event_changed_now")}`;
  }

  /** The event of the calendar that plans a Vacation, apart from the range by hand. */
  private eventBlock(t: Translate): TemplateResult {
    const { event, state } = this;
    const error = this.eventError(event, t);
    const refused =
      error === undefined
        ? nothing
        : html`<p class="refused event-error" role="alert">${error}</p>`;
    if (event === undefined || state?.houseMode === undefined) return html`${refused}`;
    const dates = t("panel.house.event_dates", this.eventDates(event));
    const rule = eventRule(event, state, state.houseMode, this.nowMs, t);
    const another = this.ignored !== undefined && !sameEvent(event, this.ignored);
    return html`<div class="event" role="group" aria-label=${t("panel.house.event")}>
      ${
        this.headingLevel === 3
          ? html`<h4>${t("panel.house.event")}</h4>`
          : html`<h5>${t("panel.house.event")}</h5>`
      }
      ${another ? html`<p class="event-next">${t("panel.house.event_next")}</p>` : nothing}
      <p class="event-title" title=${event.title}>${event.title}</p>
      <p class="event-dates">${dates}</p>
      <p class="muted event-rule">${rule}</p>
      <button
        type="button"
        class="event-ignore"
        ?disabled=${this.busy}
        @click=${() => {
          this.ignore(event);
        }}
      >
        ${t("panel.house.event_ignore")}
      </button>
      ${refused}
      <p class="muted event-only">${t("panel.house.event_only")}</p>
    </div>`;
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    return html`${this.modeBlock(t)} ${this.vacationBlock(t)}
      <div class="calendar" aria-live="polite">${this.eventBlock(t)}</div>`;
  }
}

customElements.define("hm-house-mode", HmHouseMode);

declare global {
  interface HTMLElementTagNameMap {
    "hm-house-mode": HmHouseMode;
  }
}

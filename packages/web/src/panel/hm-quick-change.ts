import type { ApiError, OverrideRequest, PresetName, RoomView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { formatClockIn, formatSinceIn } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { actionErrorText, formatTemperature } from "../render.ts";
import {
  HOUR_MS,
  defaultPick,
  endRequest,
  fitTarget,
  nextTimeOfDay,
  resolvedEnd,
  stepTarget,
  untilDay,
} from "./end-choice.ts";
import type { EndPick, ResolvedEnd } from "./end-choice.ts";
import { Modal, modalStyles } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { savesNothing, waitingNote } from "./room-line.ts";
import { savesChanges, sendingBlock } from "./sending.ts";
import { base } from "./theme.ts";
import { degreesText } from "./week.ts";

type EndKind = EndPick["kind"];

export const PRESETS: readonly PresetName[] = ["comfort", "eco", "frost", "boost"];
const END_KINDS: readonly EndKind[] = ["next_change", "hours", "until", "cancel"];
export const HOURS: readonly number[] = Array.from({ length: 24 }, (_, i) => i + 1);

/** How often the shown end follows the clock while the sheet is open. */
const TICK_MS = 15_000;

/** The target a room's sheet opens with when the room has none. */
const FALLBACK_TARGET = 20;

/**
 * The quick change: a sheet for one room with ± target (steps of 0.5 °C, within the room's limits),
 * the presets with the room's temperatures, and when the change ends, showing the resolved end
 * before Save. Also "Turn off" and "Resume schedule". Everything it holds is a draft: it is reset
 * only when the sheet opens, so a state message never moves the person's target or end pick. A
 * refusal of its calls is the store's `quick_change` error, shown here (`error`). `hm-app` clears
 * that error when it opens the sheet, marks a call in flight (`busy`) and closes the sheet on
 * success.
 */
export class HmQuickChange extends LitElement {
  static override properties = {
    open: { attribute: false },
    room: { attribute: false },
    state: { attribute: false },
    error: { attribute: false },
    busy: { attribute: false },
    language: { attribute: false },
    clock: { attribute: false },
    target: { state: true },
    preset: { state: true },
    endKind: { state: true },
    hours: { state: true },
    untilTime: { state: true },
    endChanged: { state: true },
    now: { state: true },
  };

  static override styles = [
    base,
    modalStyles,
    css`
      dialog {
        width: 420px;
      }
      @media (max-width: 599px) {
        dialog {
          width: 100%;
          max-width: 100%;
          margin: auto auto 0;
          border-radius: var(--hm-radius-large) var(--hm-radius-large) 0 0;
        }
        .dialog {
          border-radius: var(--hm-radius-large) var(--hm-radius-large) 0 0;
        }
      }
      @media (min-width: 600px) {
        dialog {
          margin: auto;
        }
      }
      .row,
      .seg {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
        flex-wrap: wrap;
      }
      .seg {
        justify-content: center;
      }
      .stepper {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin: var(--hm-space-3) 0 var(--hm-space-1);
      }
      .stepper button {
        width: 44px;
        height: 44px;
        border-radius: 50%;
        padding: 0;
        font-size: 20px;
      }
      .value {
        text-align: center;
      }
      .target {
        font-size: 34px;
        font-weight: 500;
        line-height: 1.1;
      }
      .section {
        color: var(--hm-text-secondary);
        font-size: var(--hm-font-size-small);
        margin-top: var(--hm-space-1);
      }
      button[aria-pressed="true"],
      .save {
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
        border-color: var(--hm-text-accent);
      }
      .summary {
        margin: var(--hm-space-2) 0;
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-surface-1);
      }
      .caution {
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .error {
        margin: 0;
        color: var(--hm-text-danger);
      }
      .actions .save {
        margin-left: auto;
      }
      p {
        margin: 0;
      }
    `,
  ];

  declare open: boolean;
  declare room: RoomView | undefined;
  /** The house: the end is shown and "until a time" read in its zone, and its holds are named. */
  declare state: StateView | undefined;
  /** The last refusal of the sheet's calls (`quick_change` in the store), until one succeeds. */
  declare error: ApiError | undefined;
  /** Whether one of the sheet's calls is in flight: no other is sent and it cannot be closed. */
  declare busy: boolean;
  declare language: Language;
  /** The panel's clock, in epoch milliseconds. */
  declare clock: () => number;
  declare target: number;
  /** The chosen preset; undefined while the person sets a target. */
  declare preset: PresetName | undefined;
  declare endKind: EndKind;
  declare hours: number;
  /** The "until a time" field, `HH:MM` in the house zone. */
  declare untilTime: string;
  /** Whether the person picked the end; until then it is the one the core gives by default. */
  declare endChanged: boolean;
  declare now: number;
  /** The room the draft was made for. */
  private draftRoomId: string | undefined = undefined;
  /** Whether the person changed anything since the sheet opened. */
  private touched = false;
  /** The picks that the last call was made with. */
  private sent: string | undefined = undefined;
  private ticker: ReturnType<typeof setInterval> | undefined = undefined;

  constructor() {
    super();
    this.open = false;
    this.room = undefined;
    this.state = undefined;
    this.error = undefined;
    this.busy = false;
    this.language = "en";
    this.clock = () => Date.now();
    this.target = FALLBACK_TARGET;
    this.preset = undefined;
    this.endKind = "next_change";
    this.hours = 2;
    this.untilTime = "";
    this.endChanged = false;
    this.now = 0;
    new Modal(this, {
      busy: () => this.busy,
      changed: () => this.touched,
      close: this.close,
    });
  }

  private get timeZone(): string {
    return this.state?.timeZone ?? "UTC";
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const room = this.open ? this.room : undefined;
    if (room === undefined) {
      this.draftRoomId = undefined;
      this.stopTicking();
      return;
    }
    if ((changed.has("open") && this.open) || room.roomId !== this.draftRoomId) this.reset(room);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopTicking();
  }

  /** A new draft from the room, and a clock that keeps the shown end current. */
  private reset(room: RoomView): void {
    this.draftRoomId = room.roomId;
    this.sent = undefined;
    this.touched = false;
    this.now = this.clock();
    this.target = fitTarget(room.target ?? room.thermostat?.target ?? FALLBACK_TARGET, room);
    this.preset = undefined;
    this.endChanged = false;
    const hour = Math.ceil(this.now / HOUR_MS) * HOUR_MS;
    this.untilTime = formatClockIn(hour + HOUR_MS, this.timeZone);
    this.hours = room.overrideDurationMs === undefined ? 2 : room.overrideDurationMs / HOUR_MS;
    this.showEnd(defaultPick(room, undefined));
    this.stopTicking();
    this.ticker = setInterval(() => {
      this.now = this.clock();
    }, TICK_MS);
  }

  private stopTicking(): void {
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
  }

  /** Shows a pick the person did not make (the default end of the current choice). */
  private showEnd(pick: EndPick): void {
    this.endKind = pick.kind;
    if (pick.kind === "hours") this.hours = pick.hours;
  }

  /** The end as picked; undefined while the time field holds no time. */
  private pick(now: number): EndPick | undefined {
    switch (this.endKind) {
      case "hours":
        return { kind: "hours", hours: this.hours };
      case "until": {
        const at = nextTimeOfDay(this.untilTime, now, this.timeZone);
        return at === undefined ? undefined : { kind: "until", at };
      }
      case "next_change":
      case "cancel":
        return { kind: this.endKind };
    }
  }

  private get picks(): string {
    const { target, preset, endKind, hours, untilTime, endChanged } = this;
    return JSON.stringify([target, preset, endKind, hours, untilTime, endChanged]);
  }

  /** Whether something else was picked since the last call, which its late arrival must not drop. */
  get movedOn(): boolean {
    return this.picks !== this.sent;
  }

  private step(room: RoomView, delta: 1 | -1): void {
    this.touched = true;
    this.target = stepTarget(this.target, delta, room);
    if (this.preset !== undefined && !this.endChanged) this.showEnd(defaultPick(room, undefined));
    this.preset = undefined;
  }

  /** A step that way changes nothing. While a preset is shown a step leaves it, so it does. */
  private atLimit(room: RoomView, delta: 1 | -1): boolean {
    return this.preset === undefined && stepTarget(this.target, delta, room) === this.target;
  }

  private choosePreset(room: RoomView, preset: PresetName): void {
    this.touched = true;
    this.preset = preset;
    if (!this.endChanged) this.showEnd(defaultPick(room, preset));
  }

  private chooseEnd(kind: EndKind): void {
    this.touched = true;
    this.endKind = kind;
    this.endChanged = true;
  }

  private readonly onHours = (event: Event): void => {
    if (event.target instanceof HTMLSelectElement) {
      this.touched = true;
      this.hours = Number(event.target.value);
      this.endChanged = true;
    }
  };

  private readonly onUntil = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) {
      this.touched = true;
      this.untilTime = event.target.value;
      this.endChanged = true;
    }
  };

  /**
   * What Save sends. A target always names its end, so the end shown is the one saved. A preset
   * names it only when the person picked one, so Boost keeps its own duration and the others the
   * room's default.
   */
  private request(pick: EndPick): OverrideRequest {
    if (this.preset === undefined) return { target: this.target, end: endRequest(pick) };
    return this.endChanged
      ? { preset: this.preset, end: endRequest(pick) }
      : { preset: this.preset };
  }

  private save(room: RoomView): void {
    if (this.busy) return;
    this.now = this.clock();
    const pick = this.pick(this.now);
    if (pick === undefined || resolvedEnd(pick, room, this.now).kind === "too_late") return;
    this.sent = this.picks;
    emit(this, "hm-override-room", { roomId: room.roomId, request: this.request(pick) });
  }

  /**
   * An off names its end only when the person picked one; else the room's default applies. An off
   * is not cut by the longest override, so an `until` the override could not have is fine here.
   */
  private turnOff(room: RoomView): void {
    if (this.busy) return;
    this.now = this.clock();
    const pick = this.endChanged ? this.pick(this.now) : undefined;
    if (this.endChanged && pick === undefined) return;
    this.sent = this.picks;
    emit(this, "hm-turn-off-room", {
      roomId: room.roomId,
      request: pick === undefined ? {} : { end: endRequest(pick) },
    });
  }

  private resume(room: RoomView): void {
    if (this.busy) return;
    this.sent = this.picks;
    emit(this, "hm-resume-room", { roomId: room.roomId });
  }

  /** The Close button and `Modal` ask for it, neither while a call is in flight. */
  private readonly close = (): void => {
    emit(this, "hm-close-quick-change", {});
  };

  /** A length in hours; under an hour in minutes. */
  private lengthText(hours: number, t: Translate): string {
    return hours < 1
      ? t("room.window.minutes", { n: Math.round(hours * 60) })
      : t("room.window.hours", { n: this.hoursText(hours) });
  }

  private hoursText(hours: number): string {
    return new Intl.NumberFormat(this.language, { maximumFractionDigits: 2 }).format(hours);
  }

  /** A refusal in words; the `until` of `override_until_invalid` is shown in the house zone. */
  private errorText(error: ApiError, t: Translate): string {
    const until = error.data.until;
    const at = typeof until === "string" ? Date.parse(until) : Number.NaN;
    if (error.code !== "override_until_invalid" || Number.isNaN(at)) {
      return actionErrorText(error, t);
    }
    return t("error.override_until_invalid", {
      until: formatSinceIn(at, this.now, this.timeZone, this.language),
    });
  }

  /**
   * What Save does: the target or preset and its resolved end (an off's end is not cut). A preset
   * that runs already, sent without an end, keeps the one it has.
   */
  private summary(room: RoomView, pick: EndPick, end: ResolvedEnd, t: Translate): string {
    const what =
      this.preset === undefined
        ? formatTemperature(this.target, this.language)
        : t(`panel.preset.${this.preset}`);
    const runsUntil = room.thermostat?.endsAt;
    const request = this.request(pick);
    if (
      runsUntil !== undefined &&
      request.end === undefined &&
      savesNothing(request, room, this.now)
    ) {
      const until = formatSinceIn(runsUntil, this.now, this.timeZone, this.language);
      return t("panel.quick.summary_runs", { what, end: until });
    }
    if (end.kind === "at") {
      const at = formatSinceIn(end.at, this.now, this.timeZone, this.language);
      return t("panel.quick.summary", { what, end: at });
    }
    const key =
      pick.kind === "next_change" ? "panel.quick.summary_next" : "panel.quick.summary_open";
    return t(key, { what });
  }

  private endFields(room: RoomView, t: Translate): TemplateResult | typeof nothing {
    if (this.endKind === "hours") {
      const hours = HOURS.includes(this.hours) ? HOURS : [this.hours, ...HOURS];
      return html`<label class="row">
        ${t("panel.quick.hours")}
        <select class="hours" @change=${this.onHours}>
          ${hours.map(
            (n) =>
              html`<option value=${String(n)} ?selected=${n === this.hours}>
                ${this.lengthText(n, t)}
              </option>`,
          )}
        </select>
      </label>`;
    }
    if (this.endKind === "until") {
      const cap = room.overrideMaxMs;
      const at = nextTimeOfDay(this.untilTime, this.now, this.timeZone);
      const hint = [
        ...(at === undefined ? [] : [t(`panel.quick.${untilDay(at, this.now, this.timeZone)}`)]),
        ...(cap === undefined
          ? []
          : [t("panel.quick.at_most", { hours: this.hoursText(cap / HOUR_MS) })]),
      ];
      return html`<div class="row">
        <label class="row">
          ${t("panel.quick.at")}
          <input type="time" class="until" .value=${live(this.untilTime)} @input=${this.onUntil} />
        </label>
        ${hint.length === 0 ? nothing : html`<span class="muted until-hint">${hint.join(" · ")}</span>`}
      </div>`;
    }
    return nothing;
  }

  /** The resolved end as what Save does, or why Save cannot make it. */
  private endNote(
    room: RoomView,
    pick: EndPick | undefined,
    t: Translate,
  ): TemplateResult | typeof nothing {
    if (pick === undefined) return nothing;
    const end = resolvedEnd(pick, room, this.now);
    if (end.kind === "too_late") {
      return html`<p class="error too-late" role="alert">
        ${t("panel.quick.too_late", { hours: this.hoursText(end.limitMs / HOUR_MS) })}
      </p>`;
    }
    return html`<p class="summary">${this.summary(room, pick, end, t)}</p>`;
  }

  /** What keeps a saved change from heating now: a hold on the room, or nothing being sent. */
  private notes(
    room: RoomView,
    pick: EndPick | undefined,
    t: Translate,
  ): TemplateResult | typeof nothing {
    const state = this.state;
    if (state === undefined) return nothing;
    const request = pick === undefined ? undefined : this.request(pick);
    const waits = waitingNote(room, state, this.language, this.now, request);
    const unsent = sendingBlock(state);
    return html`${waits === undefined ? nothing : html`<p class="caution waits">${waits}</p>`}
    ${
      unsent === undefined
        ? nothing
        : html`<p class="caution unsent">
            ${t(savesChanges(state) ? `panel.unsent.${unsent}` : `panel.unsent.${unsent}.fault`)}
          </p>`
    }`;
  }

  /** A preset with the temperature that choosing it saves for this room, where that is known. */
  private presetText({ presetTargets }: RoomView, preset: PresetName, t: Translate): string {
    const name = t(`panel.preset.${preset}`);
    return presetTargets === undefined
      ? name
      : `${name} ${degreesText(presetTargets[preset], this.language)}°`;
  }

  private endLabel(kind: EndKind, t: Translate): string {
    if (kind === "hours") {
      return t("panel.quick.end.length", { length: this.lengthText(this.hours, t) });
    }
    return t(`panel.quick.end.${kind}`);
  }

  override render(): TemplateResult | typeof nothing {
    const room = this.room;
    if (!this.open || room === undefined) return nothing;
    const t = translator(this.language);
    const pick = this.pick(this.now);
    const tooLate = pick !== undefined && resolvedEnd(pick, room, this.now).kind === "too_late";
    const { minTemp, maxTemp } = room;
    return html`
      <dialog aria-label=${t("panel.quick.title", { name: room.name })}>
        <div class="dialog sheet">
          <div class="row head">
            <h2 tabindex="-1">${room.name}</h2>
            <span class="muted">
              ${t("panel.quick.now", {
                temperature: formatTemperature(room.currentTemperature, this.language),
              })}
            </span>
            <button type="button" class="close" ?disabled=${this.busy} @click=${this.close}>
              ${t("panel.quick.close")}
            </button>
          </div>
          <div class="stepper">
            <button
              type="button"
              class="lower"
              ?disabled=${this.atLimit(room, -1)}
              aria-label=${t("panel.quick.lower")}
              @click=${() => {
                this.step(room, -1);
              }}
            >
              −
            </button>
            <div class="value">
              <div class="target">
                ${
                  this.preset === undefined
                    ? formatTemperature(this.target, this.language)
                    : t(`panel.preset.${this.preset}`)
                }
              </div>
              ${
                minTemp === undefined || maxTemp === undefined
                  ? nothing
                  : html`<div class="muted limits">
                      ${t("panel.quick.limits", {
                        min: formatTemperature(minTemp, this.language),
                        max: formatTemperature(maxTemp, this.language),
                      })}
                    </div>`
              }
            </div>
            <button
              type="button"
              class="raise"
              ?disabled=${this.atLimit(room, 1)}
              aria-label=${t("panel.quick.raise")}
              @click=${() => {
                this.step(room, 1);
              }}
            >
              +
            </button>
          </div>
          <div class="seg presets" role="group" aria-label=${t("panel.quick.presets")}>
            ${PRESETS.map(
              (preset) =>
                html`<button
                  type="button"
                  data-preset=${preset}
                  aria-pressed=${this.preset === preset ? "true" : "false"}
                  @click=${() => {
                    this.choosePreset(room, preset);
                  }}
                >
                  ${this.presetText(room, preset, t)}
                </button>`,
            )}
          </div>
          <div class="section">${t("panel.quick.ends")}</div>
          <div class="seg ends" role="group" aria-label=${t("panel.quick.ends")}>
            ${END_KINDS.map(
              (kind) =>
                html`<button
                  type="button"
                  data-end=${kind}
                  aria-pressed=${this.endKind === kind ? "true" : "false"}
                  @click=${() => {
                    this.chooseEnd(kind);
                  }}
                >
                  ${this.endLabel(kind, t)}
                </button>`,
            )}
          </div>
          ${this.endFields(room, t)} ${this.endNote(room, pick, t)} ${this.notes(room, pick, t)}
          ${
            this.error === undefined
              ? nothing
              : html`<p class="error" role="alert">${this.errorText(this.error, t)}</p>`
          }
          <div class="row actions">
            <button
              type="button"
              class="off"
              ?disabled=${this.busy || pick === undefined}
              @click=${() => {
                this.turnOff(room);
              }}
            >
              ${t("panel.quick.off")}
            </button>
            <button
              type="button"
              class="resume"
              ?disabled=${this.busy}
              @click=${() => {
                this.resume(room);
              }}
            >
              ${t("panel.quick.resume")}
            </button>
            <button
              type="button"
              class="save"
              ?disabled=${this.busy || pick === undefined || tooLate}
              @click=${() => {
                this.save(room);
              }}
            >
              ${t("panel.quick.save")}
            </button>
          </div>
        </div>
      </dialog>
    `;
  }
}

customElements.define("hm-quick-change", HmQuickChange);

declare global {
  interface HTMLElementTagNameMap {
    "hm-quick-change": HmQuickChange;
  }
}

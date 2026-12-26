import type { ApiError, SeasonChoice, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { toLocalField } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { actionErrorText } from "../render.ts";
import { deepActive, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { Saved } from "./saved-text.ts";
import { SEASONS } from "./schedule-form.ts";
import { nextStart, rawDateText, seasonOn } from "./season-dates.ts";
import { seasonEffect } from "./season-effect.ts";
import type { SeasonEffect } from "./season-effect.ts";
import { base } from "./theme.ts";

const CHOICES: readonly SeasonChoice[] = ["auto", ...SEASONS];

/** The choice that is in force; undefined while the state has no season. */
export function choiceInForce(state: StateView | undefined): SeasonChoice | undefined {
  const season = state?.season;
  if (season === undefined) return undefined;
  return season.forced ? season.season : "auto";
}

/** The date of an instant in the house's zone. */
const dateIn = (at: number, zone: string): Readonly<{ year: number; date: string }> => {
  const field = toLocalField(at, zone);
  return { year: Number(field.slice(0, 4)), date: field.slice(5, 10) };
};

/**
 * The season, for everyone: which it is now and until when, and the choice between Auto (its dates)
 * and one set by hand, sent by its Save, as it changes the whole house at once. The end of a season
 * set by hand is named before: the next date of those that are saved. So is that heating is off in it,
 * and when that turns off a room that is heated now, Save asks first.
 *
 * The choice is a draft of its own, as in `hm-house-mode`: state messages leave it, a call that the
 * server accepts drops it, unless it was changed after it was sent.
 */
export class HmSeasonForce extends LitElement {
  static override properties = {
    state: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    busy: { attribute: false },
    saved: { attribute: false },
    error: { attribute: false },
    picked: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-2);
      }
      p {
        margin: 0;
      }
      /* Always there to be read out; while it is empty it takes no gap between its neighbours. */
      .effects:not(:has(p)) {
        position: absolute;
      }
      .choices,
      .save-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .choices button[aria-pressed="true"],
      .save {
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
        border-color: var(--hm-text-accent);
      }
      .hint {
        flex: 1 1 200px;
      }
      .refused {
        color: var(--hm-text-danger);
      }
    `,
  ];

  declare state: StateView | undefined;
  declare language: Language;
  declare nowMs: number;
  /** Whether a call of this element is in flight: no other is sent meanwhile. */
  declare busy: boolean;
  /** The call accepted last, a new object for each; one from before this element is passed over. */
  declare saved: Saved | undefined;
  /** Why the last call was refused. */
  declare error: ApiError | undefined;
  /** The season the person chose and did not save; undefined: none, so the one in force is shown. */
  declare picked: SeasonChoice | undefined;

  /** The choice whose call is in flight. */
  private sent: SeasonChoice | undefined = undefined;
  /** What the server accepted, until the next state message, which shows it. */
  private accepted: SeasonChoice | undefined = undefined;
  /** The control in here that had the focus before this update, or when its call was sent. */
  private focused: HTMLElement | undefined = undefined;

  constructor() {
    super();
    this.state = undefined;
    this.language = "en";
    this.nowMs = 0;
    this.busy = false;
    this.saved = undefined;
    this.error = undefined;
    this.picked = undefined;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!this.hasUpdated) return;
    const active = deepActive(this.ownerDocument);
    if (active !== undefined && this.renderRoot.contains(active)) this.focused = active;
    // The state first: one that came with an answer may still be from before the call.
    if (changed.has("state")) {
      this.accepted = undefined;
      const inForce = choiceInForce(this.state);
      const news = choiceInForce(changed.get("state")) !== inForce;
      if (!this.sending && news && this.picked === inForce) this.picked = undefined;
    }
    if (changed.has("saved") && this.saved?.kind === "season") {
      if (this.picked === this.sent) this.picked = undefined;
      this.accepted = this.saved.season;
      this.sent = undefined;
    }
    if (changed.has("busy") && !this.busy) {
      this.sent = undefined;
      // Chosen back to what is in force while a call ran that was refused.
      if (this.picked === this.base) this.picked = undefined;
    }
  }

  protected override updated(): void {
    const { focused } = this;
    // Save is disabled while its call runs: the focus waits for the answer.
    if (focused === undefined || this.busy) return;
    this.focused = undefined;
    const usable = focused.isConnected && !focused.matches(":disabled");
    const chosen = '.choices button[aria-pressed="true"]';
    takeLostFocus(usable ? focused : this.renderRoot.querySelector<HTMLElement>(chosen));
  }

  private get sending(): boolean {
    return this.busy && this.sent !== undefined;
  }

  /** What a choice is compared with: the one just accepted, else the one in force. */
  private get base(): SeasonChoice | undefined {
    return this.accepted ?? choiceInForce(this.state);
  }

  /** While one is being sent any choice counts, as what will be in force is not known. */
  private get changedChoice(): boolean {
    return this.picked !== undefined && (this.sending || this.picked !== this.base);
  }

  private choose(season: SeasonChoice): void {
    this.picked = this.sending || season !== this.base ? season : undefined;
  }

  private readonly save = (): void => {
    const season = this.picked;
    if (this.busy || season === undefined || !this.changedChoice) return;
    const send = (): void => {
      if (this.busy) return;
      this.sent = season;
      emit(this, "hm-set-season", { season });
    };
    const t = translator(this.language);
    const effect = this.effect(t);
    if (effect?.goesOff !== true) send();
    else {
      const question = `${effect.text} ${t("panel.force.ask")}`;
      emit(this, "hm-confirm", { question, confirmed: send });
    }
  };

  /** Whether what is chosen would be lost with the page: not what is on its way to the server. */
  get holdsUnsaved(): boolean {
    return this.changedChoice && !(this.sending && this.picked === this.sent);
  }

  /** A date to come, `"MM-DD"`, with its year when that is not the house's current one. */
  private dateText(date: string, year: number, zone: string, t: Translate): string {
    const text = rawDateText(date, this.language);
    if (year === dateIn(this.nowMs, zone).year) return text;
    return t("panel.force.date_year", { date: text, year });
  }

  /** Which season it is now, why, and what comes next. */
  private nowText(t: Translate): string {
    const { state } = this;
    const season = state?.season;
    if (state === undefined || season === undefined) return t("panel.force.unknown");
    const name = t(`season.${season.season}`);
    const zone = state.timeZone;
    const date = (at: number): string => {
      const day = dateIn(at, zone);
      return this.dateText(day.date, day.year, zone, t);
    };
    if (season.forced) {
      return season.forcedUntil === undefined
        ? t("panel.force.now_forced_open", { season: name })
        : t("panel.force.now_forced", { season: name, date: date(season.forcedUntil) });
    }
    const { nextChange: next } = season;
    return next === undefined
      ? t("panel.force.now_always", { season: name })
      : t("panel.force.now_dates", {
          season: name,
          next: t(`season.${next.season}`),
          date: date(next.at),
        });
  }

  /** The next date that is saved, on which a season set by hand now ends; undefined: not known. */
  private nextDate(t: Translate): string | undefined {
    const { state, nowMs } = this;
    const starts = state?.seasonsAndModes?.seasons.starts;
    if (state === undefined || starts === undefined) return undefined;
    const today = dateIn(nowMs, state.timeZone);
    const end = nextStart(starts, today.date);
    // As `forcedUntil` of the core: a date that is today or over comes again next year.
    const year = end.from > today.date ? today.year : today.year + 1;
    return this.dateText(end.from, year, state.timeZone, t);
  }

  /** What Save does, with the end of a season set by hand. */
  private hint(t: Translate): string {
    const { picked } = this;
    if (picked === undefined || !this.changedChoice) return t("panel.force.hint");
    if (picked === "auto") return t("panel.force.hint_auto");
    const season = t(`season.${picked}`);
    const date = this.nextDate(t);
    return date === undefined
      ? t("panel.force.hint_season_open", { season })
      : t("panel.force.hint_season", { season, date });
  }

  /** What the season chosen does to the heating, also the one that Auto takes by the dates. */
  private effect(t: Translate): SeasonEffect | undefined {
    const { state, picked } = this;
    if (state === undefined || picked === undefined || !this.changedChoice) return undefined;
    const starts = state.seasonsAndModes?.seasons.starts;
    const today = dateIn(this.nowMs, state.timeZone).date;
    const byDates = starts === undefined ? undefined : seasonOn(starts, today);
    const season = picked === "auto" ? byDates : picked;
    if (season === undefined) return undefined;
    return seasonEffect(season, this.nextDate(t), state, this.language, t);
  }

  override render(): TemplateResult {
    const t = translator(this.language);
    const inForce = choiceInForce(this.state);
    const chosen = this.picked ?? this.base;
    const effect = this.effect(t);
    return html`<p class="now-season">${this.nowText(t)}</p>
      <div class="choices" role="group" aria-label=${t("panel.strip.season")}>
        ${CHOICES.map(
          (season) =>
            html`<button
              type="button"
              data-season=${season}
              aria-pressed=${season === chosen ? "true" : "false"}
              @click=${() => {
                this.choose(season);
              }}
            >
              ${t(season === "auto" ? "panel.house.auto" : `season.${season}`)}
              ${season === inForce ? html`<span>· ${t("panel.house.now")}</span>` : nothing}
            </button>`,
        )}
      </div>
      <div class="effects" aria-live="polite">
        ${effect === undefined ? nothing : html`<p class="effect">${effect.text}</p>`}
      </div>
      <div class="save-row">
        <p class="hint muted" aria-live="polite">${this.hint(t)}</p>
        <button
          type="button"
          class="save"
          ?disabled=${this.busy || !this.changedChoice}
          @click=${this.save}
        >
          ${t("panel.force.save")}
        </button>
      </div>
      ${
        this.error === undefined
          ? nothing
          : html`<p class="refused" role="alert">${actionErrorText(this.error, t)}</p>`
      }`;
  }
}

customElements.define("hm-season-force", HmSeasonForce);

declare global {
  interface HTMLElementTagNameMap {
    "hm-season-force": HmSeasonForce;
  }
}

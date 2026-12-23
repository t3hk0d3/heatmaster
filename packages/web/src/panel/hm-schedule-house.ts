import type { AbsenceMode, ChildLockPolicy, PresetName } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { PRESET_NAMES, isRecord, offeredPresets } from "./config-form.ts";
import type { RawDocument } from "./config-form.ts";
import { emit } from "./panel-events.ts";
import { ABSENCE_MODES } from "./schedule-form.ts";
import type { HouseModeForm, ScheduleForm } from "./schedule-form.ts";
import { base } from "./theme.ts";
import { typedStyles } from "./typed-texts.ts";
import { degreesText } from "./week.ts";

/** The house's own settings that a schedule may follow; undefined: not known or not set. */
export type HouseSettings = Readonly<{
  away: number | PresetName | undefined;
  vacation: number | PresetName | undefined;
  childLock: ChildLockPolicy | undefined;
}>;

// The page may import only types from the core, so its list and limits are repeated here.
const LOCKS: readonly ChildLockPolicy[] = ["off", "always", "when_away"];
const MIN_DEGREES = 4;
const MAX_DEGREES = 35;

/** The target a house mode of the config document sets; undefined when it holds none. */
export function houseTarget(
  config: RawDocument | undefined,
  mode: AbsenceMode,
): number | PresetName | undefined {
  const settings = config?.settings;
  const modes = isRecord(settings) ? settings.house_modes : undefined;
  const own = isRecord(modes) ? modes[mode] : undefined;
  const target = isRecord(own) ? own.target : undefined;
  return typeof target === "number" ? target : PRESET_NAMES.find((name) => name === target);
}

/** A typed temperature as the form holds it: a comma is taken for the decimal point. */
const dotted = (text: string): string => text.trim().replace(",", ".");

/** The degrees of the form's text; undefined when it is no temperature a schedule can hold. */
function degreesValue(text: string): number | undefined {
  if (!/^\d+(\.\d*)?$/.test(text)) return undefined;
  const value = Number(text);
  return value >= MIN_DEGREES && value <= MAX_DEGREES && Number.isInteger(value * 2)
    ? value
    : undefined;
}

/** Why the setting's temperature cannot be saved; undefined when it can, or has none. */
function degreesProblem({ kind, text }: HouseModeForm, t: Translate): string | undefined {
  if (kind !== "celsius" || degreesValue(text) !== undefined) return undefined;
  return text === "" ? t("panel.schedule.house.needed") : t("panel.point.not_degrees");
}

/** The first reason that keeps a form's house modes from being saved, with the mode's name. */
export function houseModesProblem(
  form: ScheduleForm | undefined,
  t: Translate,
): string | undefined {
  if (form === undefined) return undefined;
  for (const mode of ABSENCE_MODES) {
    const reason = degreesProblem(form.houseModes[mode], t);
    if (reason !== undefined) {
      return t("panel.schedule.summary.house_mode", {
        mode: t(`house.mode.${mode}`),
        value: reason,
      });
    }
  }
  return undefined;
}

/**
 * What a schedule does in Away and in Vacation, and its child lock. It reports every change with
 * `hm-edit-schedule`; `typing`: by a temperature that may be half typed. The text in the field is
 * kept here while it says what the form holds, so that a typed comma stays. The slots named after a
 * part (`away`, `vacation`, `child_lock`) show what the page has to say about it.
 */
export class HmScheduleHouse extends LitElement {
  static override properties = {
    houseModes: { attribute: false },
    childLock: { attribute: false },
    house: { attribute: false },
    ignoring: { attribute: false },
    locked: { attribute: false },
    language: { attribute: false },
  };

  static override styles = [
    base,
    typedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-3);
      }
      h3 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0;
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: var(--hm-space-3);
      }
      .cell {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-1);
        min-width: 0;
      }
      label {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-1);
        font-size: var(--hm-font-size-small);
        color: var(--hm-text-secondary);
      }
      .degrees {
        display: flex;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .degrees input {
        width: 5em;
      }
      p {
        margin: 0;
        overflow-wrap: anywhere;
      }
    `,
  ];

  declare houseModes: ScheduleForm["houseModes"] | undefined;
  declare childLock: ScheduleForm["childLock"];
  declare house: HouseSettings;
  /** The names of the schedule's rooms that do not follow the house modes. */
  declare ignoring: readonly string[];
  declare locked: boolean;
  declare language: Language;
  /** The temperatures as typed, since their fields were last left. */
  private readonly typed = new Map<AbsenceMode, string>();

  constructor() {
    super();
    this.houseModes = undefined;
    this.childLock = "house";
    this.house = { away: undefined, vacation: undefined, childLock: undefined };
    this.ignoring = [];
    this.locked = true;
    this.language = "en";
  }

  private setMode(mode: AbsenceMode, setting: HouseModeForm, typing = false): void {
    const { houseModes } = this;
    if (houseModes === undefined) return;
    emit(this, "hm-edit-schedule", {
      fields: { houseModes: { ...houseModes, [mode]: setting } },
      typing,
    });
  }

  private choose(mode: AbsenceMode, value: string): void {
    this.typed.delete(mode);
    const preset = PRESET_NAMES.find((name) => name === value);
    const kind =
      preset !== undefined
        ? "preset"
        : (["follow", "ignore", "celsius"] as const).find((known) => known === value);
    if (kind !== undefined) this.setMode(mode, { kind, preset, text: "" });
  }

  private type(mode: AbsenceMode, text: string): void {
    this.typed.set(mode, text);
    this.setMode(mode, { kind: "celsius", preset: undefined, text: dotted(text) }, true);
  }

  /** The field is left: a temperature is written as the config writes it. */
  private leave(mode: AbsenceMode): void {
    const text = this.typed.get(mode);
    if (text === undefined) return;
    // Discarded or replaced meanwhile: the text is no longer the form's.
    if (dotted(text) !== this.houseModes?.[mode].text) {
      this.typed.delete(mode);
      return;
    }
    const value = degreesValue(dotted(text));
    if (value !== undefined) this.typed.delete(mode);
    this.setMode(mode, {
      kind: "celsius",
      preset: undefined,
      text: value === undefined ? dotted(text) : String(value),
    });
  }

  private shown(mode: AbsenceMode, { text }: HouseModeForm): string {
    const typed = this.typed.get(mode);
    if (typed !== undefined && dotted(typed) === text) return typed;
    const value = degreesValue(text);
    return value === undefined ? text : degreesText(value, this.language);
  }

  private followText(mode: AbsenceMode, t: Translate): string {
    const target = this.house[mode];
    const follow = t("panel.schedule.house.follow");
    if (target === undefined) return follow;
    const value =
      typeof target === "number"
        ? formatTemperature(target, this.language)
        : t(`panel.preset.${target}`);
    return `${follow} (${value})`;
  }

  private option(value: string, label: string, selected: string): TemplateResult {
    // As a property: the attribute no longer counts once a person picked an option.
    return html`<option value=${value} .selected=${value === selected}>${label}</option>`;
  }

  private mode(mode: AbsenceMode, setting: HouseModeForm, t: Translate): TemplateResult {
    const name = t(`house.mode.${mode}`);
    const selected = setting.kind === "preset" ? (setting.preset ?? "") : setting.kind;
    const reason = degreesProblem(setting, t);
    const fixed: readonly (readonly [string, TextKey])[] = [
      ["ignore", "panel.schedule.house.ignore"],
      ["celsius", "panel.schedule.house.celsius"],
    ];
    const [ignore, celsius] = fixed.map(([value, key]) => this.option(value, t(key), selected));
    return html`<div class="cell">
      <label>
        ${t("panel.schedule.house.in", { mode: name })}
        <select
          class=${mode}
          ?disabled=${this.locked}
          @change=${({ target }: Event) => {
            if (target instanceof HTMLSelectElement) this.choose(mode, target.value);
          }}
        >
          ${this.option("follow", this.followText(mode, t), selected)} ${ignore}
          ${offeredPresets(setting.preset).map((preset) =>
            this.option(preset, t(`panel.preset.${preset}`), selected),
          )}
          ${celsius}
        </select>
      </label>
      ${
        setting.kind === "celsius"
          ? html`<span class="degrees">
              <input
                type="text"
                inputmode="decimal"
                autocomplete="off"
                maxlength="8"
                class=${mode}
                aria-label=${t("panel.schedule.house.degrees", { mode: name })}
                aria-invalid=${reason === undefined ? "false" : "true"}
                aria-describedby=${reason === undefined ? nothing : `${mode}-error`}
                .value=${live(this.shown(mode, setting))}
                ?disabled=${this.locked}
                @input=${({ target }: Event) => {
                  if (target instanceof HTMLInputElement) this.type(mode, target.value);
                }}
                @blur=${() => {
                  this.leave(mode);
                }}
              />
              °C
            </span>`
          : nothing
      }
      ${
        reason === undefined
          ? nothing
          : html`<p class="field-error" id="${mode}-error" role="alert">${reason}</p>`
      }
      <slot name=${mode}></slot>
    </div>`;
  }

  private lockField(t: Translate): TemplateResult {
    const { childLock } = this;
    const policy = this.house.childLock;
    const house =
      policy === undefined
        ? t("panel.schedule.house.lock")
        : t("panel.choice.child_lock.default.house", {
            policy: t(`panel.choice.child_lock.${policy}`),
          });
    return html`<div class="cell">
      <label>
        ${t("panel.choice.child_lock")}
        <select
          class="child-lock"
          ?disabled=${this.locked}
          @change=${({ target }: Event) => {
            if (!(target instanceof HTMLSelectElement)) return;
            const chosen = LOCKS.find((lock) => lock === target.value) ?? "house";
            emit(this, "hm-edit-schedule", { fields: { childLock: chosen }, typing: false });
          }}
        >
          ${this.option("house", house, childLock)}
          ${LOCKS.map((lock) => this.option(lock, t(`panel.choice.child_lock.${lock}`), childLock))}
        </select>
      </label>
      <slot name="child_lock"></slot>
    </div>`;
  }

  override render(): TemplateResult | typeof nothing {
    const { houseModes, ignoring } = this;
    if (houseModes === undefined) return nothing;
    const t = translator(this.language);
    return html`<h3>${t("panel.schedule.house.title")}</h3>
      <div class="fields">
        ${ABSENCE_MODES.map((mode) => this.mode(mode, houseModes[mode], t))} ${this.lockField(t)}
      </div>
      ${
        ignoring.length === 0
          ? nothing
          : html`<p class="ignoring muted">
              ${t("panel.schedule.house.ignoring", { rooms: ignoring.join(", ") })}
            </p>`
      }`;
  }
}

customElements.define("hm-schedule-house", HmScheduleHouse);

declare global {
  interface HTMLElementTagNameMap {
    "hm-schedule-house": HmScheduleHouse;
  }
}

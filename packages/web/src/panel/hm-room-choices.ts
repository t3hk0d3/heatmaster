import type { ApiError, RoomView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { actionErrorText } from "../render.ts";
import { childLockHint, houseTracked } from "./child-lock-hint.ts";
import { emit } from "./panel-events.ts";
import {
  appliedChildLock,
  choiceActionKey,
  choiceRequest,
  draftDone,
  houseChildLockPolicy,
  roomChoices,
} from "./room-choices.ts";
import type { ChoiceControl, ChoiceDraft, ChoiceKey } from "./room-choices.ts";
import { routeHash } from "./router.ts";
import type { ActionKey } from "./store.ts";
import { base } from "./theme.ts";

/**
 * A room's everyday choices and the window choices Home Assistant exposes (`roomChoices`), each
 * sent when it changes. The person's choice is a draft until the house shows it, so a state
 * message meanwhile does not move the control; a refusal drops the draft, shows the house's value
 * again and the error beside the control (the store keeps it under the control's key). The schedule
 * choice links to the page of the schedule the room is on, never to one that is only chosen.
 */
export class HmRoomChoices extends LitElement {
  static override properties = {
    room: { attribute: false },
    state: { attribute: false },
    errors: { attribute: false },
    language: { attribute: false },
    drafts: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-4);
      }
      h3 {
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0 0 var(--hm-space-2);
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
        gap: var(--hm-space-3);
      }
      label {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-1);
        font-size: var(--hm-font-size-small);
        color: var(--hm-text-secondary);
      }
      label.switch {
        flex-direction: row;
        align-items: center;
        font-size: var(--hm-font-size);
        color: var(--hm-text-primary);
      }
      .open-schedule {
        display: flex;
        width: fit-content;
        margin-top: var(--hm-space-1);
        overflow-wrap: anywhere;
      }
      .lock-opens {
        margin: var(--hm-space-1) 0 0;
        overflow-wrap: anywhere;
      }
      .choice-error {
        margin: var(--hm-space-1) 0 0;
        font-size: var(--hm-font-size-small);
        color: var(--hm-text-danger);
      }
    `,
  ];

  declare room: RoomView | undefined;
  declare state: StateView | undefined;
  declare errors: ReadonlyMap<ActionKey, ApiError>;
  declare language: Language;
  /** The choices made that the house does not show yet, by control. */
  declare drafts: ReadonlyMap<ChoiceKey, ChoiceDraft>;
  private controls: readonly ChoiceControl[] = [];

  constructor() {
    super();
    this.room = undefined;
    this.state = undefined;
    this.errors = new Map();
    this.language = "en";
    this.drafts = new Map();
  }

  private error(key: ChoiceKey): ApiError | undefined {
    const room = this.room;
    return room === undefined ? undefined : this.errors.get(choiceActionKey(room.roomId, key));
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const { room, state } = this;
    // Another room's page starts without drafts.
    if (changed.has("room") && changed.get("room")?.roomId !== room?.roomId) {
      this.drafts = new Map();
    }
    this.controls =
      room === undefined || state === undefined ? [] : roomChoices(room, state, this.language);
    if (this.drafts.size === 0) return;
    const shown = new Map(this.controls.map((control) => [control.key, control.value]));
    const kept = [...this.drafts].filter(
      ([key, draft]) => shown.has(key) && !draftDone(draft, shown.get(key), this.error(key)),
    );
    if (kept.length !== this.drafts.size) this.drafts = new Map(kept);
  }

  private choose(control: ChoiceControl, value: string): void {
    const room = this.room;
    if (room === undefined) return;
    if (control.key === "house_child_lock") {
      const policy = houseChildLockPolicy(value);
      if (policy === undefined) return;
      this.keepDraft(control.key, value);
      emit(this, "hm-house-child-lock", { policy });
      return;
    }
    const choice = choiceRequest(control.key, value);
    if (choice === undefined) return;
    this.keepDraft(control.key, value);
    emit(this, "hm-room-choice", { roomId: room.roomId, choice });
  }

  private keepDraft(key: ChoiceKey, value: string): void {
    this.drafts = new Map(this.drafts).set(key, { value, errorBefore: this.error(key) });
  }

  /**
   * When the child lock chosen here opens by itself; undefined for any other choice, and for a room
   * that follows the house, as the whole-house choice says it.
   */
  private lockHint(
    control: ChoiceControl,
    shown: string | undefined,
    t: Translate,
  ): string | undefined {
    if (this.room === undefined) return undefined;
    const followed = control.key === "child_lock" && shown === control.value;
    if (followed && this.room.childLockSource === "house") return undefined;
    const policy = appliedChildLock(control.key, shown, this.room);
    return childLockHint(policy, houseTracked(this.state), t);
  }

  /** `describedBy` is the id of the hint under the control, if it has one. */
  private input(
    control: ChoiceControl,
    shown: string | undefined,
    describedBy: string | undefined,
    t: Translate,
  ): TemplateResult {
    if (control.type === "switch") {
      return html`<label class="switch tap">
        <input
          type="checkbox"
          .checked=${live(shown === "on")}
          @change=${(event: Event) => {
            this.choose(control, (event.target as HTMLInputElement).checked ? "on" : "off");
          }}
        />
        ${control.label}
      </label>`;
    }
    return html`<label>
      ${control.label}
      <select
        aria-describedby=${describedBy ?? nothing}
        @change=${(event: Event) => {
          this.choose(control, (event.target as HTMLSelectElement).value);
        }}
      >
        ${
          shown === undefined
            ? html`<option value="" disabled .selected=${live(true)}>
                ${t("panel.choice.unknown")}
              </option>`
            : nothing
        }
        ${control.options.map(
          (option) =>
            html`<option value=${option.value} .selected=${live(option.value === shown)}>
              ${option.label}
            </option>`,
        )}
      </select>
    </label>`;
  }

  /** The way to the schedule the room follows, by its own choice or as the default. */
  private scheduleLink(t: Translate): TemplateResult | typeof nothing {
    const followed = this.state?.schedules.find(({ id }) => id === this.room?.scheduleId);
    if (followed === undefined) return nothing;
    const href = routeHash({ tab: "schedule", scheduleId: followed.id });
    return html`<a class="open-schedule tap" href=${href}
      >${t("panel.choice.schedule.open", { name: followed.name })}</a
    >`;
  }

  private choice(control: ChoiceControl, t: Translate): TemplateResult {
    const shown = this.drafts.get(control.key)?.value ?? control.value;
    const error = this.error(control.key);
    const hint = this.lockHint(control, shown, t);
    const hintId = hint === undefined ? undefined : `${control.key}-hint`;
    return html`<div class="choice" data-key=${control.key}>
      ${this.input(control, shown, hintId, t)}
      ${hintId === undefined ? nothing : html`<p class="lock-opens muted" id=${hintId}>${hint}</p>`}
      ${control.key === "schedule" ? this.scheduleLink(t) : nothing}
      ${
        error === undefined
          ? nothing
          : html`<p class="choice-error" role="alert">${actionErrorText(error, t)}</p>`
      }
    </div>`;
  }

  private group(
    name: ChoiceControl["group"],
    title: string,
    t: Translate,
  ): TemplateResult | typeof nothing {
    const controls = this.controls.filter((control) => control.group === name);
    if (controls.length === 0) return nothing;
    return html`<section class="group ${name}">
      <h3>${title}</h3>
      <div class="fields">${controls.map((control) => this.choice(control, t))}</div>
    </section>`;
  }

  override render(): TemplateResult | typeof nothing {
    if (this.room === undefined) return nothing;
    const t = translator(this.language);
    return html`${this.group("everyday", t("panel.choices.everyday"), t)}
    ${this.group("windows", t("panel.choices.windows"), t)}`;
  }
}

customElements.define("hm-room-choices", HmRoomChoices);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-choices": HmRoomChoices;
  }
}

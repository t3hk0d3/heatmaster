import type { ApiError, EntityView, MeView, RoomView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { EntityFilter } from "../api.ts";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { errorText, formatTemperature } from "../render.ts";
import { ConfigDraft } from "./config-draft.ts";
import {
  PRESET_NAMES,
  changedFields,
  houseValues,
  placeRefusal,
  roomEdit,
  roomForm,
  takeField,
} from "./config-form.ts";
import type { HouseValues, PlacedRefusal, RoomForm, SetupField } from "./config-form.ts";
import "./hm-entity-picker.ts";
import "./hm-room-contacts.ts";
import "./hm-room-sensors.ts";
import { LOCK_ICON } from "./icons.ts";
import { takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import { entityListKey, roomSetupKey } from "./store.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

const HOUR_MS = 3_600_000;

/** The longest-override choices, in whole hours (1–168). */
const LONGEST_HOURS: readonly number[] = [1, 2, 3, 4, 6, 8, 12, 24, 48, 72, 168];

const PICKERS = {
  sensor: { domain: "sensor", deviceClass: ["temperature"] },
  contact: { domain: "binary_sensor", deviceClass: ["window", "door", "opening"] },
} as const satisfies Readonly<Record<string, EntityFilter>>;

type PickerKind = keyof typeof PICKERS;

const FIELD_TITLES: Readonly<Record<SetupField, TextKey>> = {
  sensors: "panel.sensors.title",
  contacts: "panel.contacts.title",
  limits: "panel.setup.limits",
  longest: "panel.setup.longest",
  house_modes: "panel.setup.house_modes",
  heat_network: "panel.setup.heat_network",
  heat_request: "panel.setup.heat_request",
  presets: "panel.setup.presets",
};

function refs(entries: readonly Readonly<{ ref: string }>[] = []): ReadonlySet<string> {
  return new Set(entries.map((entry) => entry.ref));
}

/**
 * A room's setup, which admins change: its sensors (weight, remove, add through the entity
 * picker), contacts (role, remove, add), override limits, longest override, house modes, heat
 * network, heat request and own presets, saved as one edit of the room's config entry. It also
 * holds "Add valve" and "Resync valves". A family member sees the sensors and contacts read-only
 * and the setup values the room view carries, each control disabled with the lock hint.
 *
 * `ConfigDraft` holds the form: the config it was read from, the draft, saving and conflicts.
 * While it holds changes a bar with Save and Discard stays in view, added sensors and contacts are
 * marked, and `hm-app` knows of the draft, so that leaving asks first. While a save is in flight
 * every control is disabled, the sensors and contacts included. A save sends only the changed
 * fields; where someone else changed the same field, their value is shown beside it with "Use
 * theirs" and "Keep mine", and Save waits for the answer. A refusal is the store's
 * `room_setup:<roomId>` error (`error`), shown beside the fields it names.
 */
export class HmRoomSetup extends LitElement {
  static override properties = {
    room: { attribute: false },
    state: { attribute: false },
    me: { attribute: false },
    error: { attribute: false },
    entities: { attribute: false },
    language: { attribute: false },
    nowMs: { attribute: false },
    picker: { state: true },
  };

  static override styles = [
    base,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-4);
      }
      hm-room-sensors,
      hm-room-contacts,
      section {
        padding: var(--hm-space-3) var(--hm-space-4);
        background: var(--hm-surface-2);
        border: 1px solid var(--hm-border);
        border-radius: var(--hm-radius-large);
      }
      h3 {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
        font-size: var(--hm-font-size);
        font-weight: 500;
        margin: 0 0 var(--hm-space-2);
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: var(--hm-space-3);
      }
      label,
      .field {
        display: flex;
        flex-direction: column;
        gap: var(--hm-space-1);
        font-size: var(--hm-font-size-small);
        color: var(--hm-text-secondary);
      }
      .pair,
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--hm-space-2);
      }
      .pair input,
      .presets input {
        width: 4.5em;
      }
      .presets {
        margin-top: var(--hm-space-3);
      }
      .presets label {
        flex-direction: row;
        align-items: center;
      }
      .actions {
        margin-top: var(--hm-space-3);
      }
      .status {
        display: block;
        margin-top: var(--hm-space-2);
      }
      .bar {
        position: fixed;
        z-index: 15;
        left: 0;
        right: 0;
        bottom: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: var(--hm-space-2) var(--hm-space-3);
        padding: var(--hm-space-2) var(--hm-space-4);
        background: var(--hm-surface-2);
        border-top: 1px solid var(--hm-border-control);
        box-shadow: var(--hm-shadow);
      }
      .bar-space {
        height: 48px;
      }
      @media (max-width: 600px) {
        .bar-space {
          height: 88px;
        }
        .bar .unsaved-text {
          flex-basis: 100%;
        }
        .bar button {
          flex: 1;
        }
      }
      .save {
        background: var(--hm-bg-accent);
        color: var(--hm-text-accent);
        border-color: var(--hm-text-accent);
      }
      .field-error,
      .form-error {
        margin: var(--hm-space-1) 0 0;
        color: var(--hm-text-danger);
        font-size: var(--hm-font-size-small);
      }
      .cell {
        display: flex;
        flex-direction: column;
      }
      .changed-elsewhere,
      .conflict {
        margin: var(--hm-space-2) 0 0;
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .conflict .theirs {
        display: block;
        margin-bottom: var(--hm-space-1);
        overflow-wrap: anywhere;
      }
    `,
  ];

  declare room: RoomView | undefined;
  declare state: StateView | undefined;
  declare me: MeView;
  /** The last refusal of this room's save (`room_setup:<roomId>`), until one succeeds. */
  declare error: ApiError | undefined;
  /** The store's entity lists, by `entityListKey`. */
  declare entities: ReadonlyMap<string, Loaded<readonly EntityView[]>>;
  declare language: Language;
  declare nowMs: number;
  /** The open entity picker; undefined: none is. */
  declare picker: PickerKind | undefined;
  private readonly form: ConfigDraft<RoomForm, SetupField>;
  /** Whether the last render had the bar: its buttons lose the focus when it goes. */
  private barShown = false;
  /** The number of questions in the last render: an answered one takes its buttons along. */
  private asked = 0;

  constructor() {
    super();
    this.room = undefined;
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.entities = new Map();
    this.language = "en";
    this.nowMs = 0;
    this.picker = undefined;
    this.form = new ConfigDraft<RoomForm, SetupField>(this, {
      id: () => this.room?.roomId,
      admin: () => this.me.role === "admin",
      state: () => this.state,
      error: () => this.error,
      invalid: () => false,
      key: roomSetupKey,
      // A room without an entry is a normal room with an empty form.
      missing: () => false,
      read: roomForm,
      edit: roomEdit,
      same: (a, b) => changedFields(a, b).length === 0,
      changed: changedFields,
      take: takeField,
    });
    this.addEventListener("hm-edit-sensors", (event) => {
      this.edit({ sensors: event.detail.sensors });
    });
    this.addEventListener("hm-edit-contacts", (event) => {
      this.edit({ contacts: event.detail.contacts });
    });
    this.addEventListener("hm-open-picker", (event) => {
      this.picker = event.detail.kind;
    });
    this.addEventListener("hm-close-picker", () => {
      this.picker = undefined;
    });
    this.addEventListener("hm-pick-entity", (event) => {
      this.pick(event.detail.entityId);
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("room") && changed.get("room")?.roomId !== this.room?.roomId) {
      this.picker = undefined;
    }
  }

  protected override updated(): void {
    const heading = this.renderRoot.querySelector<HTMLElement>(".setup h3");
    const barShown = this.renderRoot.querySelector(".bar") !== null;
    const asked = this.form.conflict.length;
    if (asked !== this.asked) {
      takeLostFocus(
        this.renderRoot.querySelector<HTMLElement>(".conflict button, .bar .save") ?? heading,
      );
    } else if (this.barShown && !barShown) takeLostFocus(heading);
    this.asked = asked;
    this.barShown = barShown;
  }

  /** Changes the form; `typing`: by a text that may be half typed. */
  private edit(fields: Partial<RoomForm>, typing = false): void {
    const form = this.form.form;
    if (form !== undefined) this.form.edit({ ...form, ...fields }, typing);
  }

  private readonly settleDraft = (): void => {
    this.form.settle();
  };

  private pick(entityId: string): void {
    const form = this.form.form;
    const kind = this.picker;
    this.picker = undefined;
    if (form === undefined || kind === undefined) return;
    const ref = `ha:${entityId}`;
    if (kind === "sensor") this.edit({ sensors: [...form.sensors, { ref, weight: 1 }] });
    else this.edit({ contacts: [...form.contacts, { ref, role: "window" }] });
  }

  private readonly onText =
    (field: "minC" | "maxC") =>
    (event: Event): void => {
      if (event.target instanceof HTMLInputElement)
        this.edit({ [field]: event.target.value }, true);
    };

  private readonly onSelect =
    (apply: (value: string) => Partial<RoomForm>) =>
    (event: Event): void => {
      if (event.target instanceof HTMLSelectElement) this.edit(apply(event.target.value));
    };

  private fieldError(placed: PlacedRefusal | undefined, field: SetupField) {
    const lines = placed?.fields.get(field);
    if (lines === undefined) return nothing;
    return html`<div class="field-error" data-field=${field} role="alert">
      ${lines.map((line) => html`<div>${line}</div>`)}
    </div>`;
  }

  /** A field's value as text, for the question which one to keep. */
  private valueText(field: SetupField, form: RoomForm, house: HouseValues, t: Translate): string {
    const celsius = (text: string): string => formatTemperature(Number(text), this.language);
    const list = (parts: readonly string[]): string =>
      parts.length === 0 ? t("panel.conflict.empty") : parts.join(", ");
    const name = (ref: string, known: readonly Readonly<{ ref: string; name: string }>[] = []) =>
      known.find((entry) => entry.ref === ref)?.name ?? ref.replace(/^ha:/, "");
    switch (field) {
      case "sensors":
        return list(
          form.sensors.map(
            ({ ref, weight }) =>
              `${name(ref, this.room?.sensors)} · ${t("panel.sensors.weight", { weight })}`,
          ),
        );
      case "contacts":
        return list(
          form.contacts.map(
            ({ ref, role }) =>
              `${name(ref, this.room?.contacts)} · ${t(`panel.contacts.role.${role}`)}`,
          ),
        );
      case "limits":
        return form.minC === "" && form.maxC === ""
          ? t("panel.setup.no_limit")
          : t("panel.setup.limits_range", { min: celsius(form.minC), max: celsius(form.maxC) });
      case "longest":
        return form.overrideMaxH === ""
          ? this.houseLongest(house, t)
          : this.hours(Number(form.overrideMaxH), t);
      case "house_modes":
        return t(`panel.setup.house_modes.${form.houseModes}`);
      case "heat_network":
        return form.heatNetwork === ""
          ? t("panel.setup.heat_network.default")
          : (house.networks.find((network) => network.id === form.heatNetwork)?.name ??
              form.heatNetwork);
      case "heat_request":
        return t(`panel.setup.heat_request.${form.heatRequest}`);
      case "presets": {
        const own = PRESET_NAMES.filter((preset) => form.presets[preset] !== "");
        return own.length === 0
          ? t("panel.setup.presets_house")
          : own
              .map((preset) => `${t(`panel.preset.${preset}`)} ${celsius(form.presets[preset])}`)
              .join(", ");
      }
    }
  }

  /** Someone else's value of a field both changed, with the two answers. */
  private conflictNote(field: SetupField, house: HouseValues, t: Translate) {
    const asked = this.form.conflict.find((item) => item.field === field);
    if (asked === undefined) return nothing;
    const value = this.valueText(field, asked.theirs, house, t);
    return html`<div
      class="conflict"
      role="group"
      aria-label=${t(FIELD_TITLES[field])}
      data-field=${field}
    >
      <span class="theirs">${t("panel.conflict.theirs", { value })}</span>
      <span class="row">
        <button
          type="button"
          class="use-theirs"
          @click=${() => {
            this.form.useTheirs(field);
          }}
        >
          ${t("panel.conflict.use_theirs")}
        </button>
        <button
          type="button"
          class="keep-mine"
          @click=${() => {
            this.form.keepMine(field);
          }}
        >
          ${t("panel.conflict.keep_mine")}
        </button>
      </span>
    </div>`;
  }

  /** `selected` is set as a property: the attribute no longer counts once a person picked one. */
  private option(value: string, label: string, selected: string): TemplateResult {
    return html`<option value=${value} .selected=${value === selected}>${label}</option>`;
  }

  private hours(n: number, t: Translate): string {
    return t("panel.setup.hours", { n });
  }

  private houseLongest(house: HouseValues, t: Translate): string {
    return house.overrideMaxH === ""
      ? t("panel.setup.no_limit")
      : this.hours(Number(house.overrideMaxH), t);
  }

  /** The values a family member sees: the room view's, each control disabled. */
  private viewFields(room: RoomView, t: Translate): TemplateResult {
    const longest =
      room.overrideMaxMs === undefined
        ? t("panel.setup.no_limit")
        : this.hours(Math.round(room.overrideMaxMs / HOUR_MS), t);
    return html`<div class="fields">
      ${this.limitsField(room.limits?.minC.toString() ?? "", room.limits?.maxC.toString() ?? "", true, undefined, t)}
      <label>
        ${t("panel.setup.longest")}
        <select class="longest" disabled>
          <option selected>${longest}</option>
        </select>
      </label>
      <label>
        ${t("panel.setup.house_modes")}
        <select class="house-modes" disabled>
          <option selected>
            ${room.houseModes === undefined ? "–" : t(`panel.setup.house_modes.${room.houseModes}`)}
          </option>
        </select>
      </label>
    </div>`;
  }

  private limitsField(
    min: string,
    max: string,
    locked: boolean,
    placed: PlacedRefusal | undefined,
    t: Translate,
  ): TemplateResult {
    return html`<div class="field">
      ${t("panel.setup.limits")}
      <span class="pair">
        <input
          type="text"
          inputmode="decimal"
          class="min"
          aria-label=${t("panel.setup.lowest")}
          .value=${live(min)}
          ?disabled=${locked}
          @input=${this.onText("minC")}
          @blur=${this.settleDraft}
        />
        ${t("panel.setup.to")}
        <input
          type="text"
          inputmode="decimal"
          class="max"
          aria-label=${t("panel.setup.highest")}
          .value=${live(max)}
          ?disabled=${locked}
          @input=${this.onText("maxC")}
          @blur=${this.settleDraft}
        />
        °C
      </span>
      ${this.fieldError(placed, "limits")}
    </div>`;
  }

  private formFields(
    form: RoomForm,
    house: HouseValues,
    placed: PlacedRefusal | undefined,
    t: Translate,
  ): TemplateResult {
    const locked = this.form.busy;
    const hours = LONGEST_HOURS.map(String);
    if (form.overrideMaxH !== "" && !hours.includes(form.overrideMaxH)) {
      hours.push(form.overrideMaxH);
    }
    const networks = house.networks.some((network) => network.id === form.heatNetwork)
      ? house.networks
      : form.heatNetwork === ""
        ? house.networks
        : [...house.networks, { id: form.heatNetwork, name: form.heatNetwork }];
    return html`<div class="fields">
        <div class="cell">
          ${this.limitsField(form.minC, form.maxC, locked, placed, t)}
          ${this.conflictNote("limits", house, t)}
        </div>
        <div class="cell">
          <label>
            ${t("panel.setup.longest")}
            <select
              class="longest"
              ?disabled=${locked}
              @change=${this.onSelect((value) => ({ overrideMaxH: value }))}
            >
              ${this.option("", t("panel.setup.longest.house", { value: this.houseLongest(house, t) }), form.overrideMaxH)}
              ${hours.map((n) => this.option(n, this.hours(Number(n), t), form.overrideMaxH))}
            </select>
            ${this.fieldError(placed, "longest")}
          </label>
          ${this.conflictNote("longest", house, t)}
        </div>
        <div class="cell">
          <label>
            ${t("panel.setup.house_modes")}
            <select
              class="house-modes"
              ?disabled=${locked}
              @change=${this.onSelect((value) => ({ houseModes: value === "ignore" ? "ignore" : "follow" }))}
            >
              ${this.option("follow", t("panel.setup.house_modes.follow"), form.houseModes)}
              ${this.option("ignore", t("panel.setup.house_modes.ignore"), form.houseModes)}
            </select>
            ${this.fieldError(placed, "house_modes")}
          </label>
          ${this.conflictNote("house_modes", house, t)}
        </div>
        <div class="cell">
          <label>
            ${t("panel.setup.heat_network")}
            <select
              class="heat-network"
              ?disabled=${locked}
              @change=${this.onSelect((value) => ({ heatNetwork: value }))}
            >
              ${this.option("", t("panel.setup.heat_network.default"), form.heatNetwork)}
              ${networks.map((network) => this.option(network.id, network.name, form.heatNetwork))}
            </select>
            ${this.fieldError(placed, "heat_network")}
          </label>
          ${this.conflictNote("heat_network", house, t)}
        </div>
        <div class="cell">
          <label>
            ${t("panel.setup.heat_request")}
            <select
              class="heat-request"
              ?disabled=${locked}
              @change=${this.onSelect((value) => ({ heatRequest: value === "ignore" ? "ignore" : "count" }))}
            >
              ${this.option("count", t("panel.setup.heat_request.count"), form.heatRequest)}
              ${this.option("ignore", t("panel.setup.heat_request.ignore"), form.heatRequest)}
            </select>
            ${this.fieldError(placed, "heat_request")}
          </label>
          ${this.conflictNote("heat_request", house, t)}
        </div>
      </div>
      <div class="presets">
        <div class="row">
          <span>${t("panel.setup.presets")}</span>
          ${PRESET_NAMES.map(
            (name) =>
              html`<label>
                ${t(`panel.preset.${name}`)}
                <input
                  type="text"
                  inputmode="decimal"
                  class="preset"
                  data-preset=${name}
                  placeholder=${house.presets[name]}
                  .value=${live(form.presets[name])}
                  ?disabled=${locked}
                  @input=${(event: Event) => {
                    if (!(event.target instanceof HTMLInputElement)) return;
                    this.edit({ presets: { ...form.presets, [name]: event.target.value } }, true);
                  }}
                  @blur=${this.settleDraft}
                />
              </label>`,
          )}
        </div>
        <span class="muted">${t("panel.setup.presets_hint")}</span>
        ${this.fieldError(placed, "presets")} ${this.conflictNote("presets", house, t)}
      </div>`;
  }

  private status(t: Translate): TemplateResult | typeof nothing {
    const outcome = this.form.outcome;
    return outcome?.kind === "saved"
      ? html`<span class="status muted">
          ${t("panel.setup.saved", { revision: outcome.revision })}
        </span>`
      : nothing;
  }

  /** How the last save ended, and a refusal that names no field. */
  private saveNotes(placed: PlacedRefusal | undefined, t: Translate) {
    return html`${this.status(t)}
    ${
      this.form.outcome?.kind === "changed_elsewhere"
        ? html`<p class="changed-elsewhere" role="status">${t("panel.setup.changed_elsewhere")}</p>`
        : nothing
    }
    ${
      placed === undefined || placed.general.length === 0
        ? nothing
        : html`<div class="form-error" role="alert">
            ${placed.general.map((line) => html`<div>${line}</div>`)}
          </div>`
    }`;
  }

  /** Save and Discard, always in view while the form holds changes; the page ends above it. */
  private bar(t: Translate): TemplateResult {
    const note =
      this.form.conflict.length > 0
        ? "panel.conflict.choose"
        : this.error === undefined
          ? "panel.setup.unsaved"
          : "panel.setup.refused";
    return html`<div class="bar-space"></div>
      <div class="bar" role="group" aria-label=${t("panel.setup.title")}>
        <span class="unsaved-text" role="status"> ${t(note)} </span>
        <button
          type="button"
          class="discard"
          ?disabled=${this.form.busy}
          @click=${() => {
            this.form.discard();
          }}
        >
          ${t("panel.setup.discard")}
        </button>
        <button
          type="button"
          class="save"
          ?disabled=${!this.form.canSave}
          @click=${() => {
            this.form.save();
          }}
        >
          ${t("panel.setup.save")}
        </button>
      </div>`;
  }

  private valveActions(room: RoomView, t: Translate): TemplateResult {
    return html`<div class="row actions">
      <button
        type="button"
        class="add-valve"
        @click=${() => {
          emit(this, "hm-open-add-valve", { roomId: room.roomId });
        }}
      >
        + ${t("panel.setup.add_valve")}
      </button>
      <button
        type="button"
        class="resync"
        @click=${() => {
          emit(this, "hm-resync-room", { roomId: room.roomId });
        }}
      >
        ${t("panel.setup.resync")}
      </button>
    </div>`;
  }

  private pickerDialog(room: RoomView, form: RoomForm, t: Translate) {
    const kind = this.picker;
    const filter = PICKERS[kind ?? "sensor"];
    const used = [...form.sensors, ...form.contacts].map((entry) => entry.ref.replace(/^ha:/, ""));
    return html`<hm-entity-picker
      .open=${kind !== undefined}
      .heading=${t(
        kind === "contact" ? "panel.picker.contact_title" : "panel.picker.sensor_title",
        {
          name: room.name,
        },
      )}
      .filter=${filter}
      .list=${this.entities.get(entityListKey(filter))}
      .exclude=${new Set(used)}
      .areaId=${room.roomId}
      .language=${this.language}
    ></hm-entity-picker>`;
  }

  override render(): TemplateResult | typeof nothing {
    const room = this.room;
    const state = this.state;
    if (room === undefined || state === undefined) return nothing;
    const t = translator(this.language);
    const admin = this.me.role === "admin";
    const form = admin ? this.form.form : undefined;
    const placed =
      admin && this.error !== undefined ? placeRefusal(room.roomId, this.error, t) : undefined;
    const { base, baseline, loadError } = this.form;
    const house = base === undefined ? undefined : houseValues(base.config);
    const asked = (field: SetupField) =>
      house === undefined ? nothing : this.conflictNote(field, house, t);
    const showSensors = form !== undefined || room.sensors.length > 0;
    const showContacts = form !== undefined || room.contacts.length > 0;
    return html`${
        showSensors
          ? html`<hm-room-sensors
              .sensors=${room.sensors}
              .temperature=${room.currentTemperature}
              .locked=${!admin || this.form.busy}
              .draft=${form?.sensors}
              .saved=${refs(baseline?.sensors)}
              .language=${this.language}
              .nowMs=${this.nowMs}
            ></hm-room-sensors>`
          : nothing
      }
      ${this.fieldError(placed, "sensors")} ${asked("sensors")}
      ${
        showContacts
          ? html`<hm-room-contacts
              .contacts=${room.contacts}
              .problems=${state.problems}
              .locked=${!admin || this.form.busy}
              .draft=${form?.contacts}
              .saved=${refs(baseline?.contacts)}
              .language=${this.language}
            ></hm-room-contacts>`
          : nothing
      }
      ${this.fieldError(placed, "contacts")} ${asked("contacts")}
      <section class="setup">
        <h3 tabindex="-1">
          <span>${t("panel.setup.title")}</span>
          ${
            admin
              ? nothing
              : html`<span class="lock-hint muted">${LOCK_ICON}${t("panel.locked")}</span>`
          }
        </h3>
        ${
          admin && loadError !== undefined
            ? html`<p class="note bad" role="alert">${errorText(loadError, t)}</p>`
            : nothing
        }
        ${
          form === undefined || house === undefined
            ? this.viewFields(room, t)
            : this.formFields(form, house, placed, t)
        }
        ${admin && form !== undefined ? this.saveNotes(placed, t) : nothing}
        ${admin ? this.valveActions(room, t) : nothing}
      </section>
      ${form === undefined ? nothing : this.pickerDialog(room, form, t)}
      ${admin && this.form.unsaved ? this.bar(t) : nothing}`;
  }
}

customElements.define("hm-room-setup", HmRoomSetup);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-setup": HmRoomSetup;
  }
}

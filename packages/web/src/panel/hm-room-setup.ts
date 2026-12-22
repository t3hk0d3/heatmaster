import type { ApiError, EntityView, MeView, RoomView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { EntityFilter } from "../api.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import {
  PRESET_NAMES,
  changedFields,
  houseValues,
  placeRefusal,
  roomEdit,
  roomForm,
} from "./config-form.ts";
import type {
  ConfigBase,
  EditOutcome,
  PlacedRefusal,
  RoomForm,
  SetupField,
} from "./config-form.ts";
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
 * The form's base is the config read when the room's setup is shown; it is read again on a new
 * revision only while the form holds no draft, so a state message never resets a typed value.
 * While it holds changes a bar with Save and Discard stays in view, added sensors and contacts are
 * marked, and `hm-app` knows of the draft (`hm-draft-changed`), so that leaving asks first.
 * While a save is in flight every control is disabled, the sensors and contacts included.
 * A save sends only the changed fields (`saveEdit`): a conflict on other fields reapplies them, a
 * conflict on these shows the new values with "Changed elsewhere". A refusal is the store's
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
    base: { state: true },
    loadError: { state: true },
    draft: { state: true },
    busy: { state: true },
    outcome: { state: true },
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
      .changed-elsewhere {
        margin: var(--hm-space-2) 0 0;
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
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
  /** The config the form edits; undefined until read (never for a family member). */
  declare base: ConfigBase | undefined;
  declare loadError: ApiError | undefined;
  /** The form as edited; undefined while it holds no change and follows the base. */
  declare draft: RoomForm | undefined;
  /** Whether a save is in flight. */
  declare busy: boolean;
  declare outcome: "saved" | "changed_elsewhere" | undefined;
  /** The open entity picker; undefined: none is. */
  declare picker: PickerKind | undefined;
  private draftRoomId: string | undefined = undefined;
  /** Counts the config reads; an answer to a read a newer one replaced is dropped. */
  private reads = 0;
  private reading = false;
  /** The last draft state told to `hm-app`. */
  private reported = false;
  /** Whether the last render had the bar: its buttons lose the focus when it goes. */
  private barShown = false;
  private top: HTMLElement | undefined = undefined;

  constructor() {
    super();
    this.room = undefined;
    this.state = undefined;
    this.me = { role: "family" };
    this.error = undefined;
    this.entities = new Map();
    this.language = "en";
    this.nowMs = 0;
    this.base = undefined;
    this.loadError = undefined;
    this.draft = undefined;
    this.busy = false;
    this.outcome = undefined;
    this.picker = undefined;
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

  override connectedCallback(): void {
    super.connectedCallback();
    // The outermost element around this one (hm-app): once this one is out of the page, its own
    // events reach nobody.
    let root = this.getRootNode();
    let top: HTMLElement = this.ownerDocument.body;
    while (root instanceof ShadowRoot && root.host instanceof HTMLElement) {
      top = root.host;
      root = top.getRootNode();
    }
    this.top = top;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.report(false);
  }

  protected override updated(): void {
    this.report(this.me.role === "admin" && this.dirty());
    const barShown = this.renderRoot.querySelector(".bar") !== null;
    if (this.barShown && !barShown) {
      takeLostFocus(this.renderRoot.querySelector<HTMLElement>(".setup h3"));
    }
    this.barShown = barShown;
  }

  /** Tells `hm-app` when the form gets its first change and when it holds none any more. */
  private report(changed: boolean): void {
    if (changed === this.reported) return;
    this.reported = changed;
    emit(this.isConnected ? this : (this.top ?? this), "hm-draft-changed", { changed });
  }

  private baseline(): RoomForm | undefined {
    const room = this.room;
    return this.base === undefined || room === undefined
      ? undefined
      : roomForm(this.base.config, room.roomId);
  }

  private dirty(): boolean {
    const baseline = this.baseline();
    return (
      this.draft !== undefined &&
      baseline !== undefined &&
      changedFields(baseline, this.draft).length > 0
    );
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const roomId = this.room?.roomId;
    if (roomId !== this.draftRoomId) {
      this.draftRoomId = roomId;
      this.draft = undefined;
      this.outcome = undefined;
      this.picker = undefined;
    }
    if (this.base === undefined && this.loadError === undefined) {
      if (this.me.role === "admin" && !this.reading && !this.busy) this.load();
    } else if (changed.has("state")) {
      this.follow();
    }
  }

  /** Reads the config again when the state names another revision and no draft is in the way. */
  private follow(): void {
    if (this.me.role !== "admin" || this.reading || this.busy) return;
    const revision = this.state?.revision;
    if (this.base === undefined || revision === undefined || this.draft !== undefined) return;
    if (revision !== this.base.revision) this.load();
  }

  /**
   * Lets go of a draft that changes nothing, so that the form follows the configuration again. Not
   * while a text is typed: `24.` equals a saved 24, and the input would be rewritten.
   */
  private readonly settleDraft = (): void => {
    if (this.draft === undefined || this.busy || this.dirty()) return;
    this.draft = undefined;
    this.follow();
  };

  /** A refusal is of the form as it was sent, not as it is now. */
  private dismissRefusal(): void {
    const roomId = this.room?.roomId;
    if (this.error === undefined || roomId === undefined) return;
    emit(this, "hm-dismiss-error", { key: roomSetupKey(roomId) });
  }

  /**
   * Reads the config; the answer becomes the base unless the form holds a draft by then. A draft
   * counts even when its parsed values equal the base (`24.` against 24): reloading would clear it
   * and rewrite the half-typed input.
   */
  private load(): void {
    this.reads += 1;
    const read = this.reads;
    this.reading = true;
    emit(this, "hm-load-config", {
      done: (result) => {
        if (read !== this.reads) return;
        this.reading = false;
        if (!result.ok) {
          if (this.base === undefined) this.loadError = result.error;
          return;
        }
        if (this.base !== undefined && this.draft !== undefined) return;
        this.base = { revision: result.value.revision, config: result.value.config };
        this.loadError = undefined;
        this.draft = undefined;
      },
    });
  }

  /** Changes the form; `typing`: by a text that may be half typed. */
  private edit(fields: Partial<RoomForm>, typing = false): void {
    const form = this.draft ?? this.baseline();
    if (form === undefined) return;
    this.draft = { ...form, ...fields };
    this.outcome = undefined;
    this.dismissRefusal();
    if (!typing) this.settleDraft();
  }

  private pick(entityId: string): void {
    const form = this.draft ?? this.baseline();
    const kind = this.picker;
    this.picker = undefined;
    if (form === undefined || kind === undefined) return;
    const ref = `ha:${entityId}`;
    if (kind === "sensor") this.edit({ sensors: [...form.sensors, { ref, weight: 1 }] });
    else this.edit({ contacts: [...form.contacts, { ref, role: "window" }] });
  }

  private save(): void {
    const room = this.room;
    const base = this.base;
    const baseline = this.baseline();
    const draft = this.draft;
    if (this.busy || room === undefined || base === undefined || baseline === undefined) return;
    if (draft === undefined) return;
    const edit = roomEdit(room.roomId, baseline, draft);
    if (edit.paths.length === 0) return;
    this.busy = true;
    this.outcome = undefined;
    emit(this, "hm-save-config", {
      key: roomSetupKey(room.roomId),
      base,
      edit,
      done: (outcome: EditOutcome) => {
        this.busy = false;
        if (room.roomId !== this.draftRoomId) return;
        if (outcome.kind === "saved") {
          this.base = { revision: outcome.revision, config: outcome.config };
          this.draft = undefined;
          this.outcome = "saved";
        } else if (outcome.kind === "changed_elsewhere") {
          this.base = outcome.current;
          this.draft = undefined;
          this.outcome = "changed_elsewhere";
        }
      },
    });
  }

  private readonly discard = (): void => {
    this.draft = undefined;
    this.outcome = undefined;
    this.dismissRefusal();
    this.follow();
  };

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

  private option(value: string, label: string, selected: string): TemplateResult {
    return html`<option value=${value} ?selected=${value === selected}>${label}</option>`;
  }

  private hours(n: number, t: Translate): string {
    return t("panel.setup.hours", { n });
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
    house: ReturnType<typeof houseValues>,
    placed: PlacedRefusal | undefined,
    t: Translate,
  ): TemplateResult {
    const locked = this.busy;
    const houseLongest =
      house.overrideMaxH === ""
        ? t("panel.setup.no_limit")
        : this.hours(Number(house.overrideMaxH), t);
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
        ${this.limitsField(form.minC, form.maxC, locked, placed, t)}
        <label>
          ${t("panel.setup.longest")}
          <select
            class="longest"
            ?disabled=${locked}
            @change=${this.onSelect((value) => ({ overrideMaxH: value }))}
          >
            ${this.option("", t("panel.setup.longest.house", { value: houseLongest }), form.overrideMaxH)}
            ${hours.map((n) => this.option(n, this.hours(Number(n), t), form.overrideMaxH))}
          </select>
          ${this.fieldError(placed, "longest")}
        </label>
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
        ${this.fieldError(placed, "presets")}
      </div>`;
  }

  private status(t: Translate): TemplateResult | typeof nothing {
    if (this.outcome === "saved" && this.base !== undefined) {
      return html`<span class="status muted">
        ${t("panel.setup.saved", { revision: this.base.revision })}
      </span>`;
    }
    return nothing;
  }

  /** How the last save ended, and a refusal that names no field. */
  private saveNotes(placed: PlacedRefusal | undefined, t: Translate) {
    return html`${this.status(t)}
    ${
      this.outcome === "changed_elsewhere"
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
    const refused = this.error !== undefined;
    return html`<div class="bar-space"></div>
      <div class="bar" role="group" aria-label=${t("panel.setup.title")}>
        <span class="unsaved-text" role="status">
          ${t(refused ? "panel.setup.refused" : "panel.setup.unsaved")}
        </span>
        <button type="button" class="discard" ?disabled=${this.busy} @click=${this.discard}>
          ${t("panel.setup.discard")}
        </button>
        <button
          type="button"
          class="save"
          ?disabled=${this.busy}
          @click=${() => {
            this.save();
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
    const form = admin ? (this.draft ?? this.baseline()) : undefined;
    const placed =
      admin && this.error !== undefined ? placeRefusal(room.roomId, this.error, t) : undefined;
    const showSensors = form !== undefined || room.sensors.length > 0;
    const showContacts = form !== undefined || room.contacts.length > 0;
    return html`${
        showSensors
          ? html`<hm-room-sensors
              .sensors=${room.sensors}
              .temperature=${room.currentTemperature}
              .locked=${!admin || this.busy}
              .draft=${form?.sensors}
              .saved=${refs(this.baseline()?.sensors)}
              .language=${this.language}
              .nowMs=${this.nowMs}
            ></hm-room-sensors>`
          : nothing
      }
      ${this.fieldError(placed, "sensors")}
      ${
        showContacts
          ? html`<hm-room-contacts
              .contacts=${room.contacts}
              .problems=${state.problems}
              .locked=${!admin || this.busy}
              .draft=${form?.contacts}
              .saved=${refs(this.baseline()?.contacts)}
              .language=${this.language}
            ></hm-room-contacts>`
          : nothing
      }
      ${this.fieldError(placed, "contacts")}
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
          admin && this.loadError !== undefined
            ? html`<p class="note bad" role="alert">${errorText(this.loadError, t)}</p>`
            : nothing
        }
        ${
          form === undefined || this.base === undefined
            ? this.viewFields(room, t)
            : this.formFields(form, houseValues(this.base.config), placed, t)
        }
        ${admin && form !== undefined ? this.saveNotes(placed, t) : nothing}
        ${admin ? this.valveActions(room, t) : nothing}
      </section>
      ${form === undefined ? nothing : this.pickerDialog(room, form, t)}
      ${admin && this.dirty() ? this.bar(t) : nothing}`;
  }
}

customElements.define("hm-room-setup", HmRoomSetup);

declare global {
  interface HTMLElementTagNameMap {
    "hm-room-setup": HmRoomSetup;
  }
}

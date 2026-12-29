import type {
  AddRoomRequest,
  ApiError,
  AreaView,
  RoomView,
  UnassignedValveView,
} from "@heatmaster/core";
import { LitElement, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import { dialogError, dialogStyles, doneNote, isOutside, valveChoices } from "./hm-add-valve.ts";
import { Modal, modalStyles, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { Loaded } from "./store.ts";
import { base } from "./theme.ts";

/** The area pick that creates a new area by name. */
const NEW_AREA = "";

/** What a person picked and typed. */
type Picks = Readonly<{ areaId: string; name: string; valveId: string | undefined }>;

/** Whether Home Assistant takes the two for one name of an area: without case and spaces. */
const sameName = (a: string, b: string): boolean => {
  const plain = (name: string): string => name.toLowerCase().replaceAll(" ", "");
  return plain(a) === plain(b);
};

const NO_PICKS: Picks = { areaId: NEW_AREA, name: "", valveId: undefined };

/**
 * Add room: picks a Home Assistant area that holds no room and is not ignored, or a name for a
 * new one (the other areas are listed with the reason why they cannot be picked), and a valve outside any room, which moves into it. Opening it asks the store for the
 * areas (`hm-load-areas`), and so does a call that failed, as it may have made the area. The picks
 * are a draft, reset when the dialog opens. A failure is the store's `add_room` error, shown here;
 * one that names an area this call created switches the pick to that area, so a retry does not
 * create a second one, and so does an area of the typed name that the list shows by then; an area
 * picked or a name typed meanwhile stays. `hm-app` marks the
 * call in flight (`busy`) and closes the dialog on success, unless it `movedOn`.
 */
export class HmAddRoom extends LitElement {
  static override properties = {
    open: { attribute: false },
    areas: { attribute: false },
    rooms: { attribute: false },
    unassigned: { attribute: false },
    error: { attribute: false },
    done: { attribute: false },
    busy: { attribute: false },
    language: { attribute: false },
    areaId: { state: true },
    name: { state: true },
    valveId: { state: true },
  };

  static override styles = [base, modalStyles, dialogStyles];

  declare open: boolean;
  /** The store's Home Assistant areas; undefined until asked for. */
  declare areas: Loaded<readonly AreaView[]> | undefined;
  declare rooms: readonly RoomView[];
  declare unassigned: readonly UnassignedValveView[];
  /** The last refusal of Add room (`add_room` in the store), until it succeeds. */
  declare error: ApiError | undefined;
  /** What a call did while something else was picked here; undefined: nothing to say of it. */
  declare done: string | undefined;
  declare busy: boolean;
  declare language: Language;
  /** The picked area; `NEW_AREA`: a new one named `name`. */
  declare areaId: string;
  declare name: string;
  declare valveId: string | undefined;
  /** The areas read last since the dialog opened: kept while they are read again. */
  private known: readonly AreaView[] | undefined = undefined;
  /** The picks that the last call was made with; those of the opening until there is one. */
  private sent: Picks = NO_PICKS;
  /** The name of a new area that Home Assistant refused with the error shown. */
  private refusedName: string | undefined = undefined;

  constructor() {
    super();
    this.open = false;
    this.areas = undefined;
    this.rooms = [];
    this.unassigned = [];
    this.error = undefined;
    this.done = undefined;
    this.busy = false;
    this.language = "en";
    this.areaId = NEW_AREA;
    this.name = "";
    this.valveId = undefined;
    new Modal(this, {
      busy: () => this.busy,
      changed: () => this.areaId !== NEW_AREA || this.name !== "" || this.valveId !== undefined,
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("open") && this.open) {
      this.areaId = NEW_AREA;
      this.name = "";
      this.valveId = undefined;
      this.known = undefined;
      this.sent = NO_PICKS;
      emit(this, "hm-load-areas", {});
      return;
    }
    if (this.areas?.kind === "loaded") this.known = this.areas.value;
    if (!this.open) return;
    if (changed.has("error")) this.takeError(this.error);
    this.pickMade();
  }

  private takeError(error: ApiError | undefined): void {
    this.refusedName = undefined;
    if (error === undefined) return;
    const { areaId, name } = this.sent;
    const created = error.data.areaId;
    if (typeof created === "string") {
      if (this.areaId === areaId && this.name === name) this.areaId = created;
      this.sent = { ...this.sent, areaId: created };
    } else if (areaId === NEW_AREA && error.data.code === "invalid_info") this.refusedName = name;
    emit(this, "hm-load-areas", {});
  }

  /** Picks the area that a failed call was to make once the list has it: it would be refused again. */
  private pickMade(): void {
    const { sent } = this;
    if (this.busy || this.error === undefined || sent.name.trim() === "") return;
    if (sent.areaId !== NEW_AREA || this.areaId !== NEW_AREA) return;
    if (this.name.trim() !== sent.name.trim()) return;
    const made = this.free(this.known ?? []).find((area) => sameName(area.name, sent.name));
    if (made === undefined) return;
    this.areaId = made.areaId;
    this.sent = { ...sent, areaId: made.areaId };
  }

  private errorText(error: ApiError, t: Translate): string {
    const { refusedName } = this;
    if (refusedName === undefined) return dialogError(error, t);
    const picked = this.known?.find((area) => area.areaId === this.areaId);
    const exists = picked !== undefined && sameName(picked.name, refusedName);
    return t(exists ? "panel.add_room.area_exists" : "panel.add_room.name_refused");
  }

  /**
   * The Add button is disabled while its call runs, and once the picked valve is no longer offered,
   * which takes its row along: the focus then goes to the heading.
   */
  protected override updated(changed: PropertyValues<this>): void {
    const usable = this.valveId === undefined || isOutside(this.unassigned, this.valveId);
    if (usable && !changed.has("busy") && !changed.has("areaId")) return;
    takeLostFocus(this.renderRoot.querySelector("h2"));
  }

  /** The areas that may take a room: not ignored and holding no room yet. */
  private free(areas: readonly AreaView[]): readonly AreaView[] {
    const taken = new Set(this.rooms.map((room) => room.roomId));
    return areas.filter((area) => !area.ignored && !taken.has(area.areaId));
  }

  /** The areas that cannot be picked, by the reason; the one picked is shown with the free ones. */
  private blocked(areas: readonly AreaView[]): Readonly<Record<"rooms" | "ignored", AreaView[]>> {
    const free = new Set(this.free(areas));
    const others = areas.filter((area) => !free.has(area) && area.areaId !== this.areaId);
    return {
      rooms: others.filter((area) => !area.ignored),
      ignored: others.filter((area) => area.ignored),
    };
  }

  /** Areas that are listed so that nobody misses them, but cannot be picked. */
  private group(reason: string, areas: readonly AreaView[]): TemplateResult | typeof nothing {
    if (areas.length === 0) return nothing;
    return html`<optgroup label=${reason}>
      ${areas.map((area) => html`<option value=${area.areaId} disabled>${area.name}</option>`)}
    </optgroup>`;
  }

  /** Whether something else was picked or typed since the last call: its answer must keep it. */
  get movedOn(): boolean {
    const { areaId, name, valveId, sent } = this;
    if (areaId !== sent.areaId || valveId !== sent.valveId) return true;
    return areaId === NEW_AREA && name.trim() !== sent.name.trim();
  }

  private request(): AddRoomRequest | undefined {
    const valveId = this.valveId;
    if (valveId === undefined || !isOutside(this.unassigned, valveId)) return undefined;
    if (this.areaId !== NEW_AREA) return { valveId, areaId: this.areaId };
    const name = this.name.trim();
    return name === "" ? undefined : { valveId, name };
  }

  private readonly add = (): void => {
    const request = this.request();
    if (this.busy || request === undefined) return;
    this.sent = { areaId: this.areaId, name: this.name, valveId: this.valveId };
    emit(this, "hm-add-room", { request });
  };

  /** The Close button and `Modal` ask for it, neither while a call is in flight. */
  private readonly close = (): void => {
    emit(this, "hm-close-dialog", {});
  };

  private readonly onArea = (event: Event): void => {
    if (event.target instanceof HTMLSelectElement) this.areaId = event.target.value;
  };

  private readonly onName = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) this.name = event.target.value;
  };

  private areaField(t: Translate): TemplateResult {
    const { areas, known } = this;
    if (areas?.kind === "failed" && known === undefined) {
      return areas.error.code === "ha_link_missing"
        ? html`<p class="note bad link-down" role="alert">${t("panel.add_room.link_down")}</p>`
        : html`<p class="note bad" role="alert">${errorText(areas.error, t)}</p>`;
    }
    const free = this.free(known ?? []);
    const { rooms, ignored } = this.blocked(known ?? []);
    // An area this dialog created is picked even before the list shows it.
    const options =
      this.areaId === NEW_AREA || free.some((area) => area.areaId === this.areaId)
        ? free
        : [{ areaId: this.areaId, name: this.areaId, ignored: false }, ...free];
    return html`<label class="field">
        ${t("panel.add_room.area")}
        <select class="area" @change=${this.onArea}>
          <option value=${NEW_AREA} ?selected=${this.areaId === NEW_AREA}>
            ${t("panel.add_room.new_area")}
          </option>
          ${options.map(
            (area) =>
              html`<option value=${area.areaId} ?selected=${area.areaId === this.areaId}>
                ${area.name}
              </option>`,
          )}
          ${this.group(t("panel.add_room.are_rooms"), rooms)}
          ${this.group(t("panel.add_room.are_ignored"), ignored)}
        </select>
      </label>
      ${
        ignored.length === 0
          ? nothing
          : html`<p class="muted ignored-note">${t("panel.add_room.ignored_note")}</p>`
      }
      ${
        this.areaId === NEW_AREA
          ? html`<label class="field">
              ${t("panel.add_room.name")}
              <input type="text" class="name" .value=${live(this.name)} @input=${this.onName} />
            </label>`
          : nothing
      }`;
  }

  override render(): TemplateResult | typeof nothing {
    if (!this.open) return nothing;
    const t = translator(this.language);
    const title = t("panel.add_room.title");
    return html`<dialog aria-label=${title}>
      <div class="dialog">
        <div class="row head">
          <h2 tabindex="-1">${title}</h2>
          <button type="button" class="close" ?disabled=${this.busy} @click=${this.close}>
            ${t("panel.add.close")}
          </button>
        </div>
        ${doneNote(this.done)} ${this.areaField(t)}
        <div class="section">${t("panel.add.valve")}</div>
        ${valveChoices(
          this.unassigned,
          this.valveId,
          (valveId) => {
            this.valveId = valveId;
          },
          t,
        )}
        ${
          this.error === undefined
            ? nothing
            : html`<p class="error" role="alert">${this.errorText(this.error, t)}</p>`
        }
        <div class="row actions">
          <span class="muted">
            ${t(this.areaId === NEW_AREA ? "panel.add_room.hint_new" : "panel.add_room.hint_area")}
          </span>
          <button
            type="button"
            class="add"
            ?disabled=${this.busy || this.request() === undefined}
            @click=${this.add}
          >
            ${t("panel.add_room.add")}
          </button>
        </div>
      </div>
    </dialog>`;
  }
}

customElements.define("hm-add-room", HmAddRoom);

declare global {
  interface HTMLElementTagNameMap {
    "hm-add-room": HmAddRoom;
  }
}

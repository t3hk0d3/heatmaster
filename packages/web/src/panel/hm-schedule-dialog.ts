import type { ApiError, ScheduleView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import type { ConfigBase, ConfigEdit, EditOutcome, RawDocument } from "./config-form.ts";
import { listOf } from "./config-form.ts";
import { dialogStyles } from "./hm-add-valve.ts";
import { Modal, modalStyles, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents, ScheduleAction } from "./panel-events.ts";
import {
  assignEdit,
  createEdit,
  defaultEdit,
  deleteEdit,
  duplicateEdit,
  entriesOn,
  placeScheduleRefusal,
  renameEdit,
  roomSchedule,
  scheduleIn,
} from "./schedule-edit.ts";
import { newScheduleId } from "./schedule-form.ts";
import { base } from "./theme.ts";
import { WEEKDAYS } from "./week.ts";
import type { DraftWeek } from "./week.ts";

const TITLES: Readonly<Record<ScheduleAction, TextKey>> = {
  new: "panel.schedules.new",
  rename: "panel.schedule_dialog.title.rename",
  duplicate: "panel.schedule_dialog.title.duplicate",
  assign: "panel.schedule_dialog.title.assign",
  default: "panel.schedule_dialog.title.default",
  delete: "panel.schedule_dialog.title.delete",
};

const CONFIRMS: Readonly<Record<ScheduleAction, TextKey>> = {
  new: "panel.schedule_dialog.create",
  rename: "panel.schedules.action.rename",
  duplicate: "panel.schedules.action.duplicate",
  assign: "panel.setup.save",
  default: "panel.schedules.action.default",
  delete: "panel.schedules.action.delete",
};

// The page may import only types from the core, so its limits are repeated here.
const MAX_SCHEDULES = 64;
const MAX_NAME_LENGTH = 64;

/** What a new schedule starts as; `panel.schedule_dialog.new_week` says it in words. */
const NEW_WEEK: DraftWeek = [
  {
    days: WEEKDAYS,
    points: [
      { minute: 0, preset: "eco", temperature: undefined },
      { minute: 7 * 60, preset: "comfort", temperature: undefined },
      { minute: 22 * 60, preset: "eco", temperature: undefined },
    ],
  },
];

/** What the button would save: the edit and the id of the schedule it is about. */
type Planned = Readonly<{ id: string; edit: ConfigEdit }>;

/** What a dialog shows, and whether it offers its button. */
type Body = Readonly<{ content: TemplateResult; offered: boolean }>;

const nameIn = (config: RawDocument, id: string | undefined): string =>
  id === undefined ? "" : (scheduleIn(config, id)?.name ?? id);

const defaultOf = ({ default_schedule: id }: RawDocument): string | undefined =>
  typeof id === "string" ? id : undefined;

/** The server refuses to delete the default schedule and one that a room entry names. */
const inUse = (config: RawDocument, id: string): boolean =>
  defaultOf(config) === id || entriesOn(config, id).length > 0;

/** The edit, which also asks again when a schedule the dialog named was renamed meanwhile. */
function naming(edit: ConfigEdit, ...ids: readonly (string | undefined)[]): ConfigEdit {
  const names = ids.flatMap((id) => (id === undefined ? [] : [["schedules", id, "name"]]));
  return { ...edit, paths: [...edit.paths, ...names] };
}

/**
 * The one dialog of the schedule list's actions: new, rename, duplicate, assign to rooms, make
 * default and delete. It is open while `asked` holds one, which `hm-app` sets and takes away.
 *
 * It reads the config when it opens and shows and changes only that one: which schedule a room is
 * on never comes from the state, which gives the rooms' names. So no room moves that was not named
 * with where it goes. When something it showed was changed elsewhere, nothing is saved; it then
 * shows the config as it is now and asks again. A refusal is the store's `schedule_action` error;
 * a saved change is reported with `hm-schedule-done`.
 */
export class HmScheduleDialog extends LitElement {
  static override properties = {
    asked: { attribute: false },
    state: { attribute: false },
    error: { attribute: false },
    busy: { attribute: false },
    language: { attribute: false },
    config: { state: true },
    loadError: { state: true },
    name: { state: true },
    told: { state: true },
    picked: { state: true },
    conflicts: { state: true },
  };

  static override styles = [
    base,
    modalStyles,
    dialogStyles,
    css`
      h2,
      p,
      li,
      .room {
        overflow-wrap: anywhere;
        min-width: 0;
      }
      .head {
        flex-wrap: nowrap;
        align-items: flex-start;
      }
      .head .close {
        flex: none;
      }
      ul {
        margin: 0;
        padding-left: var(--hm-space-5);
      }
      .rows {
        display: flex;
        flex-direction: column;
      }
      .room-row {
        display: flex;
        align-items: flex-start;
        gap: var(--hm-space-2);
        padding: var(--hm-space-2) 0;
        border-bottom: 1px solid var(--hm-border);
      }
      .room-row input {
        flex: none;
        width: 18px;
        height: 18px;
        margin: 2px 0 0;
      }
      .room-row .room {
        display: flex;
        flex-direction: column;
      }
      .room-row .moves {
        color: var(--hm-text-warning);
      }
      .field-error {
        color: var(--hm-text-danger);
        font-size: var(--hm-font-size-small);
      }
      .changed-elsewhere {
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .confirm {
        margin-left: auto;
      }
      .confirm.delete {
        background: var(--hm-bg-danger);
        color: var(--hm-text-danger);
        border-color: var(--hm-text-danger);
      }
    `,
  ];

  /** The action and its schedule; a new object for each opening, undefined while closed. */
  declare asked: PanelEvents["hm-schedule-action"] | undefined;
  declare state: StateView | undefined;
  /** The last refusal (`schedule_action` in the store), until a save succeeds. */
  declare error: ApiError | undefined;
  declare busy: boolean;
  declare language: Language;
  /** The config that is shown and changed; undefined until it is read. */
  declare config: ConfigBase | undefined;
  declare loadError: ApiError | undefined;
  /** The name as typed. */
  declare name: string;
  /** Whether what is wrong with the name is said: not while it may be half typed. */
  declare told: boolean;
  /** The rooms' boxes the person changed: on this schedule or not. */
  declare picked: ReadonlyMap<string, boolean>;
  /** How often a save of this opening found the config changed elsewhere. */
  declare conflicts: number;
  /** The id and the document of the last refused save, in which its issues' paths count. */
  private refused: Readonly<{ id: string; config: RawDocument | undefined }> | undefined =
    undefined;

  constructor() {
    super();
    this.asked = undefined;
    this.state = undefined;
    this.error = undefined;
    this.busy = false;
    this.language = "en";
    this.config = undefined;
    this.loadError = undefined;
    this.name = "";
    this.told = false;
    this.picked = new Map();
    this.conflicts = 0;
    new Modal(this, {
      busy: () => this.busy,
      changed: () => this.name !== this.savedName() || this.picked.size > 0,
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("asked")) return;
    this.config = undefined;
    this.loadError = undefined;
    this.name = "";
    this.told = false;
    this.picked = new Map();
    this.conflicts = 0;
    this.refused = undefined;
    const { asked } = this;
    if (asked === undefined) return;
    emit(this, "hm-load-config", {
      done: (result) => {
        if (this.asked !== asked) return;
        if (!result.ok) {
          this.loadError = result.error;
          return;
        }
        this.config = { revision: result.value.revision, config: result.value.config };
        this.name = this.savedName();
      },
    });
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (this.asked === undefined) return;
    // A press of the button repeated on the keyboard must not answer the new question.
    if (changed.has("conflicts") && this.conflicts > 0) {
      this.renderRoot.querySelector<HTMLElement>(".changed-elsewhere")?.focus();
    }
    // The button had the focus and was disabled while the save was in flight.
    if (changed.has("busy") && !this.busy) {
      const button = this.renderRoot.querySelector<HTMLElement>("button.confirm:enabled");
      takeLostFocus(button ?? this.renderRoot.querySelector<HTMLElement>("h2"));
    }
  }

  /** What the name field starts with: only Rename has a name to change. */
  private savedName(): string {
    const { asked, config } = this;
    return asked?.action === "rename" && config !== undefined
      ? nameIn(config.config, asked.scheduleId)
      : "";
  }

  /** The Close button and `Modal` ask for it, neither while a call is in flight. */
  private readonly close = (): void => {
    emit(this, "hm-close-dialog", {});
  };

  /** A refusal is of what was sent, not of what is there now. */
  private edited(): void {
    if (this.error !== undefined) emit(this, "hm-dismiss-error", { key: "schedule_action" });
  }

  /** Why the server would refuse the name; undefined also for an empty one. */
  private nameProblem(config: RawDocument, t: Translate): string | undefined {
    const name = this.name.trim();
    if (Array.from(name).length > MAX_NAME_LENGTH || /\p{Cc}/u.test(name)) {
      return t("panel.schedule_dialog.name_invalid");
    }
    const own = this.asked?.action === "rename" ? this.asked.scheduleId : undefined;
    const other = listOf(config.schedules)
      .filter((schedule) => schedule.id !== own)
      .map((schedule) => String(schedule.name))
      .find((taken) => taken.toLowerCase() === name.toLowerCase());
    return other === undefined ? undefined : t("panel.schedule_dialog.name_taken", { name: other });
  }

  /** The rooms whose boxes stand otherwise than in the config, with where they stand. */
  private changes(config: RawDocument, id: string): Readonly<Record<string, boolean>> {
    // On the default schedule a room is not taken off: another schedule is given to it.
    const locked = defaultOf(config) === id;
    return Object.fromEntries(
      (this.state?.rooms ?? []).flatMap(({ roomId }) => {
        const on = roomSchedule(config, roomId) === id;
        const pick = this.picked.get(roomId) ?? on;
        return pick === on || (on && locked) ? [] : [[roomId, pick]];
      }),
    );
  }

  /** What the button saves on this config; undefined while there is nothing to save. */
  private planned(config: RawDocument): Planned | undefined {
    const { asked } = this;
    if (asked === undefined) return undefined;
    const { action, scheduleId: id } = asked;
    const name = this.name.trim();
    const schedules = listOf(config.schedules);
    if (action === "new" || action === "duplicate") {
      if (name === "") return undefined;
      const added = newScheduleId(
        name,
        schedules.map((schedule) => String(schedule.id)),
      );
      if (action === "new") {
        return { id: added, edit: createEdit(added, name, NEW_WEEK, schedules.length === 0) };
      }
      return id === undefined ? undefined : { id: added, edit: duplicateEdit(id, added, name) };
    }
    if (id === undefined) return undefined;
    switch (action) {
      case "rename":
        return name === "" || name === nameIn(config, id)
          ? undefined
          : { id, edit: renameEdit(id, name) };
      case "assign": {
        const rooms = this.changes(config, id);
        return Object.keys(rooms).length === 0
          ? undefined
          : { id, edit: naming(assignEdit(id, rooms), id, defaultOf(config)) };
      }
      case "default": {
        const rooms = (this.state?.rooms ?? []).map((room) => room.roomId);
        return { id, edit: naming(defaultEdit(id, rooms), id, defaultOf(config)) };
      }
      case "delete": {
        const edit = naming(deleteEdit(id), id);
        // Put to use elsewhere meanwhile: then the dialog says by what, and the server is not asked.
        return {
          id,
          edit: { ...edit, change: (raw) => (inUse(raw, id) ? raw : edit.change(raw)) },
        };
      }
    }
  }

  private readonly confirm = (): void => {
    const { asked, config: from } = this;
    if (asked === undefined || from === undefined || this.busy) return;
    const planned = this.planned(from.config);
    if (planned === undefined) return;
    if (this.nameProblem(from.config, translator(this.language)) !== undefined) {
      this.told = true;
      this.renderRoot.querySelector<HTMLElement>("input.name")?.focus();
      return;
    }
    emit(this, "hm-save-config", {
      key: "schedule_action",
      base: from,
      edit: planned.edit,
      done: (outcome) => {
        this.finish(asked.action, planned.id, from, outcome);
      },
    });
  };

  private finish(action: ScheduleAction, id: string, from: ConfigBase, outcome: EditOutcome): void {
    if (outcome.kind === "refused") {
      this.refused = { id, config: outcome.config };
      this.requestUpdate();
      return;
    }
    if (outcome.kind === "changed_elsewhere") {
      this.config = outcome.current;
      this.conflicts += 1;
      return;
    }
    // A deleted one is only in the config from before.
    const document = scheduleIn(outcome.config, id) ?? scheduleIn(from.config, id);
    if (document === undefined) return;
    const schedule: ScheduleView = { id, name: document.name, document };
    emit(this, "hm-schedule-done", { action, schedule, revision: outcome.revision });
  }

  private readonly onConfirm = (event: MouseEvent): void => {
    // The second click of a double click must not answer what the dialog asks after the first.
    if (event.detail < 2) this.confirm();
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.isComposing || event.repeat) return;
    event.preventDefault();
    this.confirm();
  };

  private readonly onName = (event: Event): void => {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.name = event.target.value;
    this.told = false;
    this.edited();
  };

  private readonly onNameLeft = (): void => {
    this.told = true;
  };

  private pick(roomId: string, on: boolean, saved: boolean): void {
    const picked = new Map(this.picked);
    if (on === saved) picked.delete(roomId);
    else picked.set(roomId, on);
    this.picked = picked;
    this.edited();
  }

  private nameField(config: RawDocument, refusals: readonly string[], t: Translate) {
    const problem = this.told ? this.nameProblem(config, t) : undefined;
    const lines = problem === undefined ? refusals : [problem];
    return html`<label class="field">
        ${t("panel.schedule.part.name")}
        <input
          type="text"
          class="name"
          autocomplete="off"
          .value=${live(this.name)}
          ?disabled=${this.busy}
          aria-invalid=${lines.length > 0 ? "true" : "false"}
          aria-describedby=${lines.length > 0 ? "name-error" : nothing}
          @input=${this.onName}
          @change=${this.onNameLeft}
          @keydown=${this.onKey}
        />
      </label>
      ${
        lines.length === 0
          ? nothing
          : html`<div id="name-error" class="field-error" role="alert">
              ${lines.map((line) => html`<div>${line}</div>`)}
            </div>`
      }`;
  }

  private names(rooms: readonly Readonly<{ name: string }>[]): TemplateResult | typeof nothing {
    if (rooms.length === 0) return nothing;
    return html`<ul class="rooms">
      ${rooms.map((room) => html`<li class="room-name">${room.name}</li>`)}
    </ul>`;
  }

  /** New and Duplicate: the name of the one to add, unless there are too many already. */
  private adding(config: RawDocument, nameField: TemplateResult, t: Translate): Body {
    const count = listOf(config.schedules).length;
    if (count >= MAX_SCHEDULES) {
      return {
        content: html`<p class="full">${t("panel.schedule_dialog.full")}</p>`,
        offered: false,
      };
    }
    if (this.asked?.action === "duplicate") {
      const hint = html`<p class="muted">${t("panel.schedule_dialog.copies")}</p>`;
      return { content: html`${nameField} ${hint}`, offered: true };
    }
    const first = html`<p class="first">${t("panel.schedule_dialog.first")}</p>
      ${this.names(this.state?.rooms ?? [])}`;
    return {
      content: html`${nameField}
        <p class="muted">${t("panel.schedule_dialog.new_week")}</p>
        ${count === 0 ? first : nothing}`,
      offered: true,
    };
  }

  /** A room's box: the schedule it is on, and where it moves when that is not where it stays. */
  private roomRow(
    { roomId, name }: Readonly<{ roomId: string; name: string }>,
    config: RawDocument,
    id: string,
    t: Translate,
  ): TemplateResult {
    const current = roomSchedule(config, roomId);
    const saved = current === id;
    const byDefault = defaultOf(config);
    const locked = saved && byDefault === id;
    const on = locked || (this.picked.get(roomId) ?? saved);
    const from = nameIn(config, current);
    const to = nameIn(config, saved ? byDefault : id);
    const moves = on !== saved;
    const text = moves
      ? t("panel.schedule_dialog.moves", { from, to })
      : saved && !locked
        ? t("panel.schedule_dialog.now_unchecked", { schedule: from, to })
        : t("panel.schedule_dialog.now", { schedule: from });
    return html`<label class="room-row" data-room=${roomId}>
      <input
        type="checkbox"
        .checked=${live(on)}
        ?disabled=${locked || this.busy}
        @change=${(event: Event) => {
          if (event.target instanceof HTMLInputElement) {
            this.pick(roomId, event.target.checked, saved);
          }
        }}
      />
      <span class="room">
        ${name}
        <span class="muted ${moves ? "moves" : ""}">${text}</span>
      </span>
    </label>`;
  }

  private assigning(config: RawDocument, id: string, t: Translate): Body {
    const rooms = this.state?.rooms ?? [];
    if (rooms.length === 0) {
      return { content: html`<p>${t("panel.schedule_dialog.no_rooms")}</p>`, offered: false };
    }
    const locked = defaultOf(config) === id;
    return {
      content: html`${
          locked ? html`<p class="muted">${t("panel.schedule_dialog.locked")}</p>` : nothing
        }
        <div class="rows">${rooms.map((room) => this.roomRow(room, config, id, t))}</div>`,
      offered: true,
    };
  }

  private makingDefault(config: RawDocument, id: string, t: Translate): Body {
    const byDefault = defaultOf(config);
    if (byDefault === id) {
      return { content: html`<p>${t("panel.schedules.is_default")}</p>`, offered: false };
    }
    const after = defaultEdit(id, []).change(config);
    const rooms = this.state?.rooms ?? [];
    const moving = rooms.filter(
      ({ roomId }) => roomSchedule(after, roomId) !== roomSchedule(config, roomId),
    );
    if (moving.length === 0) {
      return { content: html`<p>${t("panel.schedule_dialog.none_move")}</p>`, offered: true };
    }
    const names = { from: nameIn(config, byDefault), to: nameIn(config, id) };
    return {
      content: html`<p>${t("panel.schedule_dialog.move", names)}</p>
        ${this.names(moving)}
        ${
          moving.length < rooms.length
            ? html`<p class="muted">${t("panel.schedule_dialog.others_stay")}</p>`
            : nothing
        }`,
      offered: true,
    };
  }

  private deleting(config: RawDocument, id: string, t: Translate): Body {
    if (!inUse(config, id)) {
      return { content: html`<p>${t("panel.schedule_dialog.delete_sure")}</p>`, offered: true };
    }
    const entries = entriesOn(config, id);
    const rooms = (this.state?.rooms ?? []).filter((room) => entries.includes(room.roomId));
    const unused = entries.filter((entry) => !rooms.some((room) => room.roomId === entry));
    return {
      content: html`${
        defaultOf(config) === id ? html`<p>${t("panel.schedules.is_default")}</p>` : nothing
      }
      ${
        rooms.length === 0
          ? nothing
          : html`<p>${t("panel.schedule_dialog.used_by_rooms")}</p>
              ${this.names(rooms)}`
      }
      ${
        unused.length === 0
          ? nothing
          : html`<p>${t("panel.schedule_dialog.used_by_entries")}</p>
              <ul class="entries">
                ${unused.map((entry) => html`<li>${entry}</li>`)}
              </ul>`
      }`,
      offered: false,
    };
  }

  private body(config: RawDocument, refusals: readonly string[], t: Translate): Body {
    const { action, scheduleId: id } = this.asked ?? { action: "new", scheduleId: undefined };
    const nameField = this.nameField(config, refusals, t);
    if (action === "new" || id === undefined) return this.adding(config, nameField, t);
    if (scheduleIn(config, id) === undefined) {
      const gone = html`<p class="gone" role="alert">${t("panel.schedule.gone")}</p>`;
      return { content: gone, offered: false };
    }
    switch (action) {
      case "duplicate":
        return this.adding(config, nameField, t);
      case "rename":
        return { content: nameField, offered: true };
      case "assign":
        return this.assigning(config, id, t);
      case "default":
        return this.makingDefault(config, id, t);
      case "delete":
        return this.deleting(config, id, t);
    }
  }

  /** The refusal's lines: those about the name, and all the others. */
  private refusal(t: Translate): Readonly<{ name: readonly string[]; other: readonly string[] }> {
    const { error, refused } = this;
    if (error === undefined) return { name: [], other: [] };
    const { fields, general } = placeScheduleRefusal(refused?.id ?? "", refused?.config, error, t);
    const other = [...fields].flatMap(([field, lines]) => (field === "name" ? [] : lines));
    const name = fields.get("name") ?? [];
    // The first general line only introduces the others; beside the name it would lead to nothing.
    const alone = name.length > 0 && general.length === 1 && other.length === 0;
    return { name, other: alone ? [] : [...general, ...other] };
  }

  /** Its name in the config; the state's only until that is read. */
  private heading(asked: PanelEvents["hm-schedule-action"], t: Translate): string {
    const { scheduleId: id } = asked;
    const known = this.state?.schedules.find((schedule) => schedule.id === id)?.name ?? "";
    const inConfig =
      this.config === undefined || id === undefined
        ? undefined
        : scheduleIn(this.config.config, id)?.name;
    return t(TITLES[asked.action], { name: inConfig ?? known });
  }

  override render(): TemplateResult | typeof nothing {
    const { asked, config, loadError } = this;
    if (asked === undefined) return nothing;
    const t = translator(this.language);
    const title = this.heading(asked, t);
    const refusal = this.refusal(t);
    const body = config === undefined ? undefined : this.body(config.config, refusal.name, t);
    const errors = loadError === undefined ? refusal.other : [errorText(loadError, t)];
    return html`<dialog aria-label=${title}>
      <div class="dialog">
        <div class="row head">
          <h2 tabindex="-1">${title}</h2>
          <button type="button" class="close" ?disabled=${this.busy} @click=${this.close}>
            ${t("panel.add.close")}
          </button>
        </div>
        ${
          this.conflicts === 0
            ? nothing
            : html`<p class="changed-elsewhere" role="alert" tabindex="-1">
                ${t("panel.schedule_dialog.changed_elsewhere")}
              </p>`
        }
        ${
          config === undefined && loadError === undefined
            ? html`<p class="muted" role="status">${t("panel.schedule_dialog.reading")}</p>`
            : nothing
        }
        ${body?.content ?? nothing}
        ${
          errors.length === 0
            ? nothing
            : html`<div class="error" role="alert">
                ${errors.map((line) => html`<div>${line}</div>`)}
              </div>`
        }
        ${
          config === undefined || body?.offered !== true
            ? nothing
            : html`<div class="row actions">
                <button
                  type="button"
                  class="confirm ${asked.action === "delete" ? "delete" : "add"}"
                  ?disabled=${this.busy || this.planned(config.config) === undefined}
                  @click=${this.onConfirm}
                >
                  ${t(CONFIRMS[asked.action])}
                </button>
              </div>`
        }
      </div>
    </dialog>`;
  }
}

customElements.define("hm-schedule-dialog", HmScheduleDialog);

declare global {
  interface HTMLElementTagNameMap {
    "hm-schedule-dialog": HmScheduleDialog;
  }
}

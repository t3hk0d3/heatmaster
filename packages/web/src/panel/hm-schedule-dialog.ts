import type { ApiError, RoomView, ScheduleView, StateView } from "@heatmaster/core";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";
import type { ConfigBase, EditOutcome, RawDocument } from "./config-form.ts";
import { dialogStyles } from "./hm-add-valve.ts";
import { Modal, deepActive, modalStyles, takeLostFocus } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { PanelEvents, ScheduleAction } from "./panel-events.ts";
import {
  defaultOf,
  inUse,
  holdsDraft,
  isDone,
  isFirst,
  isFull,
  isInForce,
  movedByDefault,
  movedRooms,
  movesFollowers,
  nameIn,
  nameProblem,
  plannedAction,
  roomBox,
} from "./schedule-action.ts";
import type { ActionDraft, PlannedAction } from "./schedule-action.ts";
import { entriesOn, placeScheduleRefusal, roomSchedule, scheduleIn } from "./schedule-edit.ts";
import { base } from "./theme.ts";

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

/** What the last save found in the config; the texts say it. */
type Found = "already_saved" | "earlier_saved" | "not_there" | "changed_elsewhere";

/** What a dialog shows, and whether it offers its button. */
type Body = Readonly<{ content: TemplateResult; offered: boolean }>;

/**
 * The one dialog of the schedule list's actions: new, rename, duplicate, assign to rooms, make
 * default and delete. It is open while `asked` holds one, which `hm-app` sets and takes away.
 *
 * It reads the config when it opens and shows and changes only that one: which schedule a room is
 * on never comes from the state, which gives the rooms' names. So no room moves that was not named
 * with where it goes. When something it showed was changed elsewhere, nothing is saved; it then
 * shows the config as it is now and asks again. When the config holds exactly what was asked for, it
 * says that it is saved: that may be the dialog's own save, which the browser can send twice. After
 * a save whose answer was lost it says that it may be saved, and the next press is applied to the
 * revision the dialog knows or not at all: whoever changed something since, that is shown first,
 * with what became of the lost save. What each action saves and which rooms move is in
 * `schedule-action.ts`. A refusal is the store's `schedule_action` error; a saved change is reported
 * with `hm-schedule-done`. The name field gets the focus once it is there, and rooms that would move
 * are not dropped by Close or Escape without a question.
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
    conflict: { state: true },
    unanswered: { state: true },
    offline: { type: Boolean },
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
      .offline,
      .changed-elsewhere {
        padding: var(--hm-space-2) var(--hm-space-3);
        border-radius: var(--hm-radius);
        background: var(--hm-bg-warning);
        color: var(--hm-text-warning);
      }
      .confirm {
        margin-left: auto;
      }
      .moving {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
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
  /** The connection was lost and the state may lack a room that joined since. */
  declare offline: boolean;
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
  /**
   * The last save found the config changed; `again`: something is left to confirm; `created`: the
   * name of the schedule that an earlier attempt added.
   */
  declare conflict:
    Readonly<{ found: Found; again: boolean; created: string | undefined }> | undefined;
  /** Why the last save got no answer; undefined once another is sent or something is changed. */
  declare unanswered: ApiError | undefined;
  /**
   * The saves without an answer, all made on `config`. The server takes one at the most, and none
   * once the config has another revision.
   */
  private lost: readonly PlannedAction[] = [];
  /** The id and the document of the last refused save, in which its issues' paths count. */
  private refused: Readonly<{ id: string; config: RawDocument | undefined }> | undefined =
    undefined;
  /** The config is still to come, and with it the name field, which then gets the focus. */
  private opening = false;
  /** The schedule's last known name, for when it is gone. */
  private called = "";

  constructor() {
    super();
    this.asked = undefined;
    this.state = undefined;
    this.error = undefined;
    this.busy = false;
    this.offline = false;
    this.language = "en";
    this.config = undefined;
    this.loadError = undefined;
    this.name = "";
    this.told = false;
    this.picked = new Map();
    this.conflict = undefined;
    this.unanswered = undefined;
    new Modal(this, {
      busy: () => this.busy,
      changed: () => this.name !== this.savedName() || this.picked.size > 0,
      close: this.close,
    });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("asked")) this.start();
    this.called = this.knownName() ?? this.called;
  }

  /** Starts an opening: drops the draft of the one before and reads the config. */
  private start(): void {
    this.called = "";
    this.config = undefined;
    this.loadError = undefined;
    this.name = "";
    this.told = false;
    this.picked = new Map();
    this.conflict = undefined;
    this.refused = undefined;
    this.unanswered = undefined;
    this.lost = [];
    this.opening = true;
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
    if (this.opening && this.config !== undefined) {
      this.opening = false;
      // The heading had it so far; who went on to Close meanwhile stays there.
      if (deepActive(this.ownerDocument)?.matches("h2") !== false) {
        this.renderRoot.querySelector<HTMLElement>("input.name")?.focus();
      }
    }
    // A press of the button repeated on the keyboard must not answer the new question.
    if (changed.has("conflict") && this.conflict !== undefined) {
      this.renderRoot.querySelector<HTMLElement>(".changed-elsewhere")?.focus();
    }
    // The button had the focus and was disabled with the connection lost.
    if (changed.has("offline") && this.offline) {
      takeLostFocus(this.renderRoot.querySelector<HTMLElement>("h2"));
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
    const confirmed = (): void => {
      emit(this, "hm-close-dialog", {});
    };
    // One without an answer may have moved them, also with the boxes put back since.
    const mayMove = this.asked?.action === "assign" && this.lost.length > 0;
    if (this.moving().length === 0 && !mayMove) {
      confirmed();
      return;
    }
    const question =
      this.lost.length > 0
        ? "panel.setup.leave_unanswered"
        : "panel.schedule_dialog.leave_question";
    emit(this, "hm-confirm", { question: translator(this.language)(question), confirmed });
  };

  /** The rooms whose changed boxes would give them another schedule. */
  private moving(): readonly RoomView[] {
    const { asked, config, picked } = this;
    const id = asked?.scheduleId;
    if (asked?.action !== "assign" || id === undefined || config === undefined) return [];
    if (scheduleIn(config.config, id) === undefined) return [];
    return this.rooms().filter(({ roomId }) => {
      const { saved, on } = roomBox(config.config, id, roomId, picked);
      return on !== saved;
    });
  }

  /** A refusal is of what was sent, not of what is there now. */
  private edited(): void {
    this.unanswered = undefined;
    // That was said of what was asked for before.
    if (this.conflict?.found === "already_saved") this.conflict = undefined;
    if (this.error !== undefined) emit(this, "hm-dismiss-error", { key: "schedule_action" });
  }

  private rooms(): readonly RoomView[] {
    return this.state?.rooms ?? [];
  }

  private draft(asked: PanelEvents["hm-schedule-action"]): ActionDraft {
    const { name, picked } = this;
    return { action: asked.action, scheduleId: asked.scheduleId, name, picked };
  }

  /** What the button saves on this config; undefined while there is nothing to save. */
  private planned(
    config: RawDocument,
    takesBack = this.lost.length > 0,
  ): PlannedAction | undefined {
    if (this.asked === undefined) return undefined;
    const roomIds = this.rooms().map((room) => room.roomId);
    return plannedAction(config, this.draft(this.asked), roomIds, takesBack);
  }

  private nameProblem(config: RawDocument, t: Translate): string | undefined {
    return this.asked === undefined ? undefined : nameProblem(config, this.draft(this.asked), t);
  }

  /** Whether a room this page has not heard of would move unnamed: not to be confirmed now. */
  private blind(config: RawDocument): boolean {
    return this.offline && this.asked !== undefined && movesFollowers(config, this.asked.action);
  }

  private readonly confirm = (): void => {
    const { asked, config: from } = this;
    if (asked === undefined || from === undefined || this.busy || this.blind(from.config)) return;
    const planned = this.planned(from.config);
    if (planned === undefined) return;
    if (this.nameProblem(from.config, translator(this.language)) !== undefined) {
      this.told = true;
      this.renderRoot.querySelector<HTMLElement>("input.name")?.focus();
      return;
    }
    // What the edit does to this base it does to a later one too: else it is not applied there.
    const roomIds = this.rooms().map((room) => room.roomId);
    const moved = movedRooms(from.config, planned.edit.change(from.config), roomIds).length > 0;
    // What the attempt before found says nothing of this one.
    this.conflict = undefined;
    this.unanswered = undefined;
    emit(this, "hm-save-config", {
      key: "schedule_action",
      base: from,
      // One without an answer may be in force and set back since: this one must not undo that.
      edit: { ...planned.edit, paths: this.lost.length > 0 ? undefined : planned.edit.paths },
      done: (outcome) => {
        if (outcome.kind !== "saved") {
          this.notSaved(planned, from.config, outcome);
          return;
        }
        // A deleted one is only in the config from before.
        const { id } = planned;
        const document = scheduleIn(outcome.config, id) ?? scheduleIn(from.config, id);
        if (document === undefined) return;
        const schedule: ScheduleView = { id, name: document.name, document };
        const { revision } = outcome;
        emit(this, "hm-schedule-done", { action: asked.action, schedule, revision, moved });
      },
    });
  };

  /** Goes on from the config as it now is, so that the next press is checked against that one. */
  private notSaved(
    planned: PlannedAction,
    before: RawDocument,
    outcome: Exclude<EditOutcome, { kind: "saved" }>,
  ): void {
    this.told = true;
    if (outcome.kind !== "changed_elsewhere") {
      if (outcome.kind === "unanswered") {
        this.unanswered = outcome.error;
        this.lost = [...this.lost, planned];
      }
      this.refused = { id: planned.id, config: outcome.config };
      this.config = outcome.base;
      this.requestUpdate();
      return;
    }
    const { current } = outcome;
    this.config = current;
    const left = this.planned(current.config, false) !== undefined;
    const again = left && this.nameProblem(current.config, translator(this.language)) === undefined;
    const done = this.isSaved(planned, before, current.config);
    const earlier = this.lost.find((sent) => isInForce(before, sent, current.config));
    this.conflict = {
      found: done ? "already_saved" : this.foundOf(earlier),
      again: again && !done,
      created:
        earlier === undefined || scheduleIn(before, earlier.id) !== undefined
          ? undefined
          : nameIn(current.config, earlier.id),
    };
    this.lost = [];
  }

  /** Whether the config has all that is asked for, also what an earlier save changed. */
  private isSaved(planned: PlannedAction, before: RawDocument, now: RawDocument): boolean {
    const { asked } = this;
    if (asked?.action !== "rename" && asked?.action !== "assign") {
      return isDone(before, planned, now);
    }
    const roomIds = this.rooms().map((room) => room.roomId);
    return holdsDraft(now, this.draft(asked), roomIds);
  }

  /** What to say of a config without what was asked for; `earlier`: the lost save that it has. */
  private foundOf(earlier: PlannedAction | undefined): Found {
    if (earlier !== undefined) return "earlier_saved";
    return this.lost.length > 0 ? "not_there" : "changed_elsewhere";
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
    // After a save without an answer the config may hold the other, so this one is asked for.
    if (on === saved && this.lost.length === 0) picked.delete(roomId);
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
    // The one asked for is there: its name would now be called taken.
    if (this.conflict?.found === "already_saved") return { content: html``, offered: false };
    if (isFull(config)) {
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
      ${this.names(this.rooms())}`;
    return {
      content: html`${nameField}
        <p class="muted">${t("panel.schedule_dialog.new_week")}</p>
        ${isFirst(config) ? first : nothing}`,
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
    const { saved, locked, on } = roomBox(config, id, roomId, this.picked);
    const from = nameIn(config, roomSchedule(config, roomId));
    const to = nameIn(config, saved ? defaultOf(config) : id);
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
    const rooms = this.rooms();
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
    const rooms = this.rooms();
    const moved = movedByDefault(
      config,
      id,
      rooms.map((room) => room.roomId),
    );
    const moving = rooms.filter((room) => moved.includes(room.roomId));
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
    const rooms = this.rooms().filter((room) => entries.includes(room.roomId));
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
      // The note above says that it is done; by whom, the config does not show.
      if (action === "delete" && this.conflict?.found === "already_saved") {
        return { content: html``, offered: false };
      }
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
    const { refused } = this;
    const error = this.error ?? this.unanswered;
    if (error === undefined) return { name: [], other: [] };
    const { fields, general } = placeScheduleRefusal(refused?.id ?? "", refused?.config, error, t);
    const other = [...fields].flatMap(([field, lines]) => (field === "name" ? [] : lines));
    const name = fields.get("name") ?? [];
    // The first general line only introduces the others; beside the name it would lead to nothing.
    const alone = name.length > 0 && general.length === 1 && other.length === 0;
    return { name, other: alone ? [] : [...general, ...other] };
  }

  /** That a save without an answer may be in force: also beside a later refusal or another name. */
  private lostNote(t: Translate): readonly string[] {
    return this.lost.length === 0 || this.busy ? [] : [t("panel.schedule_dialog.maybe_saved")];
  }

  /** The schedule's name in the config; the state's only until that is read. */
  private knownName(): string | undefined {
    const id = this.asked?.scheduleId;
    if (id === undefined) return undefined;
    const inConfig = this.config === undefined ? undefined : scheduleIn(this.config.config, id);
    return (inConfig ?? this.state?.schedules.find((schedule) => schedule.id === id))?.name;
  }

  /** What the last save found; it asks to confirm again only while that can be done. */
  private conflictNote(blind: boolean, t: Translate): TemplateResult | typeof nothing {
    const { conflict } = this;
    if (conflict === undefined) return nothing;
    const { found, again, created } = conflict;
    const adds = found === "earlier_saved" && created !== undefined;
    const next = adds ? "create_another" : "check_again";
    return html`<p class="changed-elsewhere" role="alert" tabindex="-1">
      ${
        adds
          ? t("panel.schedule_dialog.earlier_created", { name: created })
          : t(`panel.schedule_dialog.${found}`)
      }
      ${again && !blind ? t(`panel.schedule_dialog.${next}`) : nothing}
    </p>`;
  }

  override render(): TemplateResult | typeof nothing {
    const { asked, config, loadError } = this;
    if (asked === undefined) return nothing;
    const t = translator(this.language);
    const title = t(TITLES[asked.action], { name: this.called });
    const refusal = this.refusal(t);
    const body = config === undefined ? undefined : this.body(config.config, refusal.name, t);
    const blind = config !== undefined && body?.offered === true && this.blind(config.config);
    const moving = this.moving().map((room) => room.name);
    const errors =
      loadError === undefined ? [...refusal.other, ...this.lostNote(t)] : [errorText(loadError, t)];
    return html`<dialog aria-label=${title}>
      <div class="dialog">
        <div class="row head">
          <h2 tabindex="-1">${title}</h2>
          <button type="button" class="close" ?disabled=${this.busy} @click=${this.close}>
            ${t("panel.add.close")}
          </button>
        </div>
        ${this.conflictNote(blind, t)}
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
          blind
            ? html`<p id="offline" class="offline" role="status">
                ${t("panel.schedule_dialog.offline")}
              </p>`
            : nothing
        }
        ${
          config === undefined || body?.offered !== true
            ? nothing
            : html`<div class="row actions">
                ${
                  moving.length === 0
                    ? nothing
                    : html`<span class="moving">
                        ${t("panel.schedule_dialog.moving", { rooms: moving.join(", ") })}
                      </span>`
                }
                <button
                  type="button"
                  class="confirm ${asked.action === "delete" ? "delete" : "add"}"
                  ?disabled=${this.busy || blind || this.planned(config.config) === undefined}
                  aria-describedby=${blind ? "offline" : nothing}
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

import type {
  AddRoomRequest,
  ApplyRequest,
  ChildLockPolicy,
  ConfigView,
  HouseModeRequest,
  OffRequest,
  OverrideRequest,
  PlanView,
  Presets,
  RoomChoiceRequest,
  ScheduleView,
  SeasonChoice,
} from "@heatmaster/core";
import type { EntityFilter, Result } from "../api.ts";
import type { Language } from "../i18n.ts";
import type { EventKey } from "../vacation.ts";
import type {
  ConfigBase,
  SavedEdit,
  EditOutcome,
  SetupContact,
  SetupSensor,
} from "./config-form.ts";
import type { Route } from "./router.ts";
import type { ScheduleForm } from "./schedule-form.ts";
import type { SeasonStarts } from "./season-dates.ts";
import type { SettingsForm } from "./settings-form.ts";
import type { ActionKey, RoomsView } from "./store.ts";
import type { DraftWeek } from "./week.ts";

/** What the Schedules tab asks for: New schedule, or a choice in a row's menu. */
export type ScheduleAction = "new" | "rename" | "duplicate" | "assign" | "default" | "delete";

/**
 * What a week editor (Presets, Advanced) gets from the schedule page. It reports with
 * `hm-edit-week`, `hm-select-point`, `hm-show-advanced`, `hm-typing-text` and `hm-invalid-text`. A
 * change of `resets` clears a typed text: the field shows the draft's value again.
 */
export type WeekEditorProperties = Readonly<{
  week: DraftWeek;
  /** The house's preset temperatures; undefined while they are not known. */
  presets: Presets | undefined;
  /** The selected block and its selected point, by index. */
  block: number;
  point: number;
  /** The person chose that point; false for one selected in place of another. For Advanced (T11e). */
  chosen: boolean;
  locked: boolean;
  language: Language;
  resets: number;
}>;

/** What the schedule page calls on a week editor. */
export type WeekEditorMethods = Readonly<{
  /**
   * The page is about to save: takes what is typed, as leaving its field does, and puts a point that
   * is still dragged back.
   */
  takeText(): void;
}>;

/** Called by `hm-app` with the outcome of the store action an event asked for. */
export type Done<T> = (result: Result<T>) => void;

/**
 * Every intent an element reports, by event name, with its detail. Elements emit them with
 * `emit`; `hm-app` turns each into a store action (the YAML editor's `done` gets the result), but
 * for the few an element handles for its children, as noted.
 */
export interface PanelEvents {
  "hm-language": Readonly<{ language: Language }>;
  "hm-navigate": Readonly<{ route: Route }>;
  "hm-stop-writing": Readonly<Record<string, never>>;
  "hm-release-writes": Readonly<Record<string, never>>;
  /** Asks the person a question before something that loses their work; `confirmed` runs on yes. */
  "hm-confirm": Readonly<{ question: string; confirmed: () => void }>;
  "hm-dismiss-error": Readonly<{ key: ActionKey }>;
  "hm-load-config": Readonly<{ done: Done<ConfigView> }>;
  "hm-preview-config": Readonly<{ request: ApplyRequest; done: Done<PlanView> }>;
  "hm-apply-config": Readonly<{ request: ApplyRequest; done: Done<PlanView> }>;
  /** A room card or tile was tapped: open the room's page. */
  "hm-open-room": Readonly<{ roomId: string }>;
  /** A room's temperature was tapped: open its quick change. */
  "hm-quick-change": Readonly<{ roomId: string }>;
  /** "All rooms" on a room's page was followed: the list opens where it was left. */
  "hm-back-to-rooms": Readonly<Record<string, never>>;
  "hm-set-rooms-view": Readonly<{ view: RoomsView }>;
  /** Set house mode was tapped: open its panel on the Rooms tab. */
  "hm-open-house-panel": Readonly<Record<string, never>>;
  "hm-close-house-panel": Readonly<Record<string, never>>;
  "hm-set-house-mode": HouseModeRequest;
  /** Forces a season, or `auto`. */
  "hm-set-season": Readonly<{ season: SeasonChoice }>;
  /** Plans a vacation; `from` and `until` are ISO instants. */
  "hm-set-vacation": Readonly<{ from: string; until: string }>;
  "hm-clear-vacation": Readonly<Record<string, never>>;
  /** Ignores the event of the calendar that the person saw when they asked. */
  "hm-ignore-event": Readonly<{ event: EventKey }>;
  /** The house mode element: the last call was saved and nothing in it is left to save. */
  "hm-house-mode-done": Readonly<Record<string, never>>;
  /** The quick change saves a target or preset for the room. */
  "hm-override-room": Readonly<{ roomId: string; request: OverrideRequest }>;
  /** The quick change turns the room off. */
  "hm-turn-off-room": Readonly<{ roomId: string; request: OffRequest }>;
  /** The quick change puts the room back on its schedule. */
  "hm-resume-room": Readonly<{ roomId: string }>;
  "hm-close-quick-change": Readonly<Record<string, never>>;
  /** The room page makes one of the room's choices. */
  "hm-room-choice": Readonly<{ roomId: string; choice: RoomChoiceRequest }>;
  /** The room page sets the house's child-lock policy. */
  "hm-house-child-lock": Readonly<{ policy: ChildLockPolicy }>;
  /** The YAML editor asks its menu to close it (handled by `hm-admin-menu`, not `hm-app`). */
  "hm-close-editor": Readonly<Record<string, never>>;
  /**
   * A form saves its edit on the base it opened with; `done` gets the outcome (a refusal is also
   * kept under `key`), and a changed-elsewhere outcome gives the form its new base.
   */
  "hm-save-config": Readonly<{
    key: ActionKey;
    base: ConfigBase;
    edit: SavedEdit;
    done: (outcome: EditOutcome) => void;
  }>;
  /**
   * A form over the config got its first unsaved change, or holds none any more (saved, discarded
   * or gone from the page). `dropped`: a save found that the config no longer has what the form
   * edits, so its changes are lost; it is told again, false, once the config has it back.
   * `unanswered`: a save of the changes has no answer and may have been applied or still arrive, so
   * they may be saved all the same.
   */
  "hm-draft-changed": Readonly<{ changed: boolean; dropped: boolean; unanswered: boolean }>;
  /**
   * How high a form's bar with Save and Discard is, in pixels; undefined once it went. What `hm-app`
   * shows at the bottom stands above it.
   */
  "hm-form-bar": Readonly<{ height: number | undefined }>;
  /** A form over the config was changed, also by an edit after the first. */
  "hm-form-edited": Readonly<Record<string, never>>;
  /** A menu or a dialog opened, which the saved notice must not cover. */
  "hm-overlay-opened": Readonly<Record<string, never>>;
  /** A picker reads the entities that fit its filter into the store. */
  "hm-load-entities": Readonly<{ filter: EntityFilter }>;
  /** Add room reads Home Assistant's areas into the store. */
  "hm-load-areas": Readonly<Record<string, never>>;
  /** House settings reads the services that can take a push into the store. */
  "hm-load-notify-services": Readonly<Record<string, never>>;
  /** Opens the list of all problems. */
  "hm-open-problems": Readonly<Record<string, never>>;
  "hm-open-add-room": Readonly<Record<string, never>>;
  "hm-add-room": Readonly<{ request: AddRoomRequest }>;
  "hm-open-add-valve": Readonly<{ roomId: string }>;
  "hm-add-valve": Readonly<{ roomId: string; valveId: string }>;
  /** Closes the open dialog: the problems, Add room, Add valve or that of a schedule's action. */
  "hm-close-dialog": Readonly<Record<string, never>>;
  "hm-resync-room": Readonly<{ roomId: string }>;
  /** The Schedules tab asks to create, or to act on a schedule; `scheduleId` is none for `new`. */
  "hm-schedule-action": Readonly<{ action: ScheduleAction; scheduleId: string | undefined }>;
  /**
   * The action was saved as `revision`: `hm-app` closes its dialog and opens the page of a new
   * schedule. `schedule` is as it was saved, or as it was before it was deleted; `moved`: a room
   * changed its schedule.
   */
  "hm-schedule-done": Readonly<{
    action: ScheduleAction;
    schedule: ScheduleView;
    revision: number;
    moved: boolean;
  }>;
  /**
   * The house modes or the child lock of the schedule are changed (handled by `hm-schedule-page`);
   * `typing`: by a text that may be half typed.
   */
  "hm-edit-schedule": Readonly<{ fields: Partial<ScheduleForm>; typing: boolean }>;
  /** A week editor changed the week (handled by `hm-schedule-page`, as the next four). */
  "hm-edit-week": Readonly<{ week: DraftWeek }>;
  /** `unasked`: selected with a choice of days or in place of another, not chosen by the person. */
  "hm-select-point": Readonly<{ block: number; point: number; unasked?: true }>;
  /** Presets asks to edit a point's free temperature, which Advanced does. */
  "hm-show-advanced": Readonly<{ block: number; point: number }>;
  /**
   * Whether the week, the season dates or a settings form lack a text typed in a field, from the
   * first key on, or a dragged point.
   */
  "hm-typing-text": Readonly<{ typing: boolean }>;
  /** Why a typed text cannot be taken; undefined once there is none. */
  "hm-invalid-text": Readonly<{ reason: string | undefined }>;
  /**
   * The plot moved a point of the shown block: a drag was released, or an arrow key pressed.
   * `celsius`: its new temperature; undefined when only the time changed. Handled by
   * `hm-week-advanced`, as the next two.
   */
  "hm-move-point": Readonly<{ point: number; minute: number; celsius: number | undefined }>;
  /** Free space on the plot was tapped. */
  "hm-add-point": Readonly<{ minute: number; celsius: number }>;
  /** Delete was pressed on a point of the plot. */
  "hm-delete-point": Readonly<{ point: number }>;
  /**
   * The season start dates are changed; each start that stays keeps its place in the list. Handled by
   * the page with the season strip, which gives them back to it as they are.
   */
  "hm-edit-starts": Readonly<{ starts: SeasonStarts }>;
  /**
   * The rows of a settings page changed these fields of its form, by their id (handled by the page's
   * `SettingsDraft`, as the next one).
   */
  "hm-edit-settings": Readonly<{ values: SettingsForm }>;
  /** Answers the question about a field that someone else changed too. */
  "hm-answer-setting": Readonly<{ id: string; answer: "theirs" | "mine" }>;
  /** The split and copy dialog asks to be closed (handled by `hm-week-presets`). */
  "hm-close-days": Readonly<Record<string, never>>;
  /** The sensors list changes the room setup's sensors (handled by `hm-room-setup`). */
  "hm-edit-sensors": Readonly<{ sensors: readonly SetupSensor[] }>;
  /** The contacts list changes the room setup's contacts (handled by `hm-room-setup`). */
  "hm-edit-contacts": Readonly<{ contacts: readonly SetupContact[] }>;
  /** A list asks for the entity picker (handled by `hm-room-setup`). */
  "hm-open-picker": Readonly<{ kind: "sensor" | "contact" }>;
  /**
   * The entity picker's pick, handled by the element that opened it, as the next one. That element
   * keeps the `name`: until the pick is saved, no state has it.
   */
  "hm-pick-entity": Readonly<{ entityId: string; name: string }>;
  /** The entity picker asks to be closed. */
  "hm-close-picker": Readonly<Record<string, never>>;
}

declare global {
  interface HTMLElementEventMap {
    "hm-language": CustomEvent<PanelEvents["hm-language"]>;
    "hm-navigate": CustomEvent<PanelEvents["hm-navigate"]>;
    "hm-stop-writing": CustomEvent<PanelEvents["hm-stop-writing"]>;
    "hm-release-writes": CustomEvent<PanelEvents["hm-release-writes"]>;
    "hm-confirm": CustomEvent<PanelEvents["hm-confirm"]>;
    "hm-dismiss-error": CustomEvent<PanelEvents["hm-dismiss-error"]>;
    "hm-load-config": CustomEvent<PanelEvents["hm-load-config"]>;
    "hm-preview-config": CustomEvent<PanelEvents["hm-preview-config"]>;
    "hm-apply-config": CustomEvent<PanelEvents["hm-apply-config"]>;
    "hm-open-room": CustomEvent<PanelEvents["hm-open-room"]>;
    "hm-quick-change": CustomEvent<PanelEvents["hm-quick-change"]>;
    "hm-back-to-rooms": CustomEvent<PanelEvents["hm-back-to-rooms"]>;
    "hm-set-rooms-view": CustomEvent<PanelEvents["hm-set-rooms-view"]>;
    "hm-open-house-panel": CustomEvent<PanelEvents["hm-open-house-panel"]>;
    "hm-close-house-panel": CustomEvent<PanelEvents["hm-close-house-panel"]>;
    "hm-set-house-mode": CustomEvent<PanelEvents["hm-set-house-mode"]>;
    "hm-set-season": CustomEvent<PanelEvents["hm-set-season"]>;
    "hm-set-vacation": CustomEvent<PanelEvents["hm-set-vacation"]>;
    "hm-clear-vacation": CustomEvent<PanelEvents["hm-clear-vacation"]>;
    "hm-ignore-event": CustomEvent<PanelEvents["hm-ignore-event"]>;
    "hm-house-mode-done": CustomEvent<PanelEvents["hm-house-mode-done"]>;
    "hm-override-room": CustomEvent<PanelEvents["hm-override-room"]>;
    "hm-turn-off-room": CustomEvent<PanelEvents["hm-turn-off-room"]>;
    "hm-resume-room": CustomEvent<PanelEvents["hm-resume-room"]>;
    "hm-close-quick-change": CustomEvent<PanelEvents["hm-close-quick-change"]>;
    "hm-room-choice": CustomEvent<PanelEvents["hm-room-choice"]>;
    "hm-house-child-lock": CustomEvent<PanelEvents["hm-house-child-lock"]>;
    "hm-close-editor": CustomEvent<PanelEvents["hm-close-editor"]>;
    "hm-save-config": CustomEvent<PanelEvents["hm-save-config"]>;
    "hm-draft-changed": CustomEvent<PanelEvents["hm-draft-changed"]>;
    "hm-form-bar": CustomEvent<PanelEvents["hm-form-bar"]>;
    "hm-form-edited": CustomEvent<PanelEvents["hm-form-edited"]>;
    "hm-overlay-opened": CustomEvent<PanelEvents["hm-overlay-opened"]>;
    "hm-load-entities": CustomEvent<PanelEvents["hm-load-entities"]>;
    "hm-load-areas": CustomEvent<PanelEvents["hm-load-areas"]>;
    "hm-load-notify-services": CustomEvent<PanelEvents["hm-load-notify-services"]>;
    "hm-open-problems": CustomEvent<PanelEvents["hm-open-problems"]>;
    "hm-open-add-room": CustomEvent<PanelEvents["hm-open-add-room"]>;
    "hm-add-room": CustomEvent<PanelEvents["hm-add-room"]>;
    "hm-open-add-valve": CustomEvent<PanelEvents["hm-open-add-valve"]>;
    "hm-add-valve": CustomEvent<PanelEvents["hm-add-valve"]>;
    "hm-close-dialog": CustomEvent<PanelEvents["hm-close-dialog"]>;
    "hm-resync-room": CustomEvent<PanelEvents["hm-resync-room"]>;
    "hm-schedule-action": CustomEvent<PanelEvents["hm-schedule-action"]>;
    "hm-schedule-done": CustomEvent<PanelEvents["hm-schedule-done"]>;
    "hm-edit-schedule": CustomEvent<PanelEvents["hm-edit-schedule"]>;
    "hm-edit-week": CustomEvent<PanelEvents["hm-edit-week"]>;
    "hm-select-point": CustomEvent<PanelEvents["hm-select-point"]>;
    "hm-show-advanced": CustomEvent<PanelEvents["hm-show-advanced"]>;
    "hm-typing-text": CustomEvent<PanelEvents["hm-typing-text"]>;
    "hm-invalid-text": CustomEvent<PanelEvents["hm-invalid-text"]>;
    "hm-move-point": CustomEvent<PanelEvents["hm-move-point"]>;
    "hm-add-point": CustomEvent<PanelEvents["hm-add-point"]>;
    "hm-delete-point": CustomEvent<PanelEvents["hm-delete-point"]>;
    "hm-edit-starts": CustomEvent<PanelEvents["hm-edit-starts"]>;
    "hm-edit-settings": CustomEvent<PanelEvents["hm-edit-settings"]>;
    "hm-answer-setting": CustomEvent<PanelEvents["hm-answer-setting"]>;
    "hm-close-days": CustomEvent<PanelEvents["hm-close-days"]>;
    "hm-edit-sensors": CustomEvent<PanelEvents["hm-edit-sensors"]>;
    "hm-edit-contacts": CustomEvent<PanelEvents["hm-edit-contacts"]>;
    "hm-open-picker": CustomEvent<PanelEvents["hm-open-picker"]>;
    "hm-pick-entity": CustomEvent<PanelEvents["hm-pick-entity"]>;
    "hm-close-picker": CustomEvent<PanelEvents["hm-close-picker"]>;
  }
}

/** Dispatches the event from `from`; it bubbles and crosses shadow roots up to `hm-app`. */
export function emit<K extends keyof PanelEvents>(
  from: HTMLElement,
  name: K,
  detail: PanelEvents[K],
): void {
  from.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
}

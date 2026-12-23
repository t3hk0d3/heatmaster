import type { Translate } from "../i18n.ts";
import { holdsChanges, listOf, sameValue } from "./config-form.ts";
import type { ConfigEdit, RawDocument } from "./config-form.ts";
import type { PanelEvents, ScheduleAction } from "./panel-events.ts";
import {
  assignEdit,
  createEdit,
  defaultEdit,
  deleteEdit,
  duplicateEdit,
  entriesOn,
  renameEdit,
  roomSchedule,
  scheduleIn,
} from "./schedule-edit.ts";
import { newScheduleId } from "./schedule-form.ts";
import { WEEKDAYS } from "./week.ts";
import type { DraftWeek } from "./week.ts";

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

/** What the person asked for and gave so far in the dialog of a schedule's action. */
export type ActionDraft = PanelEvents["hm-schedule-action"] &
  Readonly<{
    /** The name as typed. */
    name: string;
    /** The rooms' boxes the person changed: on this schedule or not. */
    picked: ReadonlyMap<string, boolean>;
  }>;

/** What the dialog's button would save: the edit and the id of the schedule it is about. */
export type PlannedAction = Readonly<{ id: string; edit: ConfigEdit }>;

/** Where a room's box stands for a schedule. */
export type RoomBox = Readonly<{
  /** The room is on the schedule in the config. */
  saved: boolean;
  /** It is on the default schedule: it is not taken off, another schedule is given to it. */
  locked: boolean;
  on: boolean;
}>;

/** The schedule's name; its id where the config has no such schedule. */
export function nameIn(config: RawDocument, id: string | undefined): string {
  return id === undefined ? "" : (scheduleIn(config, id)?.name ?? id);
}

export function defaultOf({ default_schedule: id }: RawDocument): string | undefined {
  return typeof id === "string" ? id : undefined;
}

/** The house's first schedule becomes the default, which every room then follows. */
export function isFirst(config: RawDocument): boolean {
  return listOf(config.schedules).length === 0;
}

export function isFull(config: RawDocument): boolean {
  return listOf(config.schedules).length >= MAX_SCHEDULES;
}

/** The server refuses to delete the default schedule and one that a room entry names. */
export function inUse(config: RawDocument, id: string): boolean {
  return defaultOf(config) === id || entriesOn(config, id).length > 0;
}

/** Why the server would refuse the name; undefined also for an empty one. */
export function nameProblem(
  config: RawDocument,
  draft: ActionDraft,
  t: Translate,
): string | undefined {
  const name = draft.name.trim();
  if (Array.from(name).length > MAX_NAME_LENGTH || /\p{Cc}/u.test(name)) {
    return t("panel.schedule_dialog.name_invalid");
  }
  const own = draft.action === "rename" ? draft.scheduleId : undefined;
  const other = listOf(config.schedules)
    .filter((schedule) => schedule.id !== own)
    .map((schedule) => String(schedule.name))
    .find((taken) => taken.toLowerCase() === name.toLowerCase());
  return other === undefined ? undefined : t("panel.schedule_dialog.name_taken", { name: other });
}

/** The room's box for the schedule; `picked` as in the draft. */
export function roomBox(
  config: RawDocument,
  id: string,
  roomId: string,
  picked: ReadonlyMap<string, boolean>,
): RoomBox {
  const saved = roomSchedule(config, roomId) === id;
  const locked = saved && defaultOf(config) === id;
  return { saved, locked, on: locked || (picked.get(roomId) ?? saved) };
}

/** The rooms that are on another schedule in `after` than in `before`. */
export function movedRooms(
  before: RawDocument,
  after: RawDocument,
  roomIds: readonly string[],
): readonly string[] {
  return roomIds.filter((roomId) => roomSchedule(before, roomId) !== roomSchedule(after, roomId));
}

/** The rooms that move when the schedule is made the default. */
export function movedByDefault(
  config: RawDocument,
  id: string,
  roomIds: readonly string[],
): readonly string[] {
  return movedRooms(config, defaultEdit(id, []).change(config), roomIds);
}

/**
 * Whether the action moves every room that follows the default, also one the page has not heard of:
 * such a room is named only while the page has the house's latest state.
 */
export function movesFollowers(config: RawDocument, action: ScheduleAction): boolean {
  return action === "default" || (action === "new" && isFirst(config));
}

/** The edit, which also asks again when a schedule the dialog named was renamed meanwhile. */
function naming(edit: ConfigEdit, ...ids: readonly (string | undefined)[]): ConfigEdit {
  const names = ids.flatMap((id) => (id === undefined ? [] : [["schedules", id, "name"]]));
  return { ...edit, paths: [...edit.paths, ...names] };
}

/** New and Duplicate: the schedule to add, under an id no other has. */
function planAdded(config: RawDocument, draft: ActionDraft): PlannedAction | undefined {
  const name = draft.name.trim();
  if (name === "" || isFull(config)) return undefined;
  const taken = listOf(config.schedules).map((schedule) => String(schedule.id));
  const id = newScheduleId(name, taken);
  if (draft.action === "new") {
    return { id, edit: createEdit(id, name, NEW_WEEK, isFirst(config)) };
  }
  const { scheduleId: source } = draft;
  if (source === undefined || scheduleIn(config, source) === undefined) return undefined;
  return { id, edit: duplicateEdit(source, id, name) };
}

/** Whether `now` has all that the action was to change on `before`, exactly as it was asked. */
function isDone(before: RawDocument, { edit }: PlannedAction, now: RawDocument): boolean {
  return holdsChanges(before, edit.change(before), now);
}

/**
 * Whether the lost save `sent`, made on `before`, is in force. One that only took another back
 * changes nothing on `before`, so it cannot be told from no save at all.
 */
export function isInForce(before: RawDocument, sent: PlannedAction, now: RawDocument): boolean {
  return !sameValue(sent.edit.change(before), before) && isDone(before, sent, now);
}

/**
 * Whether `now` has all that the draft asks for: what the action was to change on `before`, and,
 * as an earlier save may have changed them, the name and the boxes that were put back.
 */
export function isAsked(
  before: RawDocument,
  planned: PlannedAction,
  { action, name, picked }: ActionDraft,
  now: RawDocument,
  roomIds: readonly string[],
): boolean {
  const { id } = planned;
  if (!isDone(before, planned, now)) return false;
  if (action !== "rename" && action !== "assign") return true;
  if (scheduleIn(now, id) === undefined) return false;
  if (action === "rename") return nameIn(now, id) === name.trim();
  return roomIds.every((roomId) => {
    const { saved, on } = roomBox(before, id, roomId, picked);
    const putBack = picked.has(roomId) && on === saved;
    return !putBack || roomSchedule(now, roomId) === roomSchedule(before, roomId);
  });
}

/**
 * What the dialog saves on this config for the house's rooms; undefined: there is nothing to.
 * `takesBack`: an earlier save may be in force or still come, so the name and the rooms as they are
 * in this config are something to save too.
 */
export function plannedAction(
  config: RawDocument,
  draft: ActionDraft,
  roomIds: readonly string[],
  takesBack = false,
): PlannedAction | undefined {
  const { action, scheduleId: id, picked } = draft;
  if (action === "new" || action === "duplicate") return planAdded(config, draft);
  if (id === undefined || scheduleIn(config, id) === undefined) return undefined;
  switch (action) {
    case "rename": {
      const name = draft.name.trim();
      if (name === "" || (name === nameIn(config, id) && !takesBack)) return undefined;
      return { id, edit: renameEdit(id, name) };
    }
    case "assign": {
      // Only the rooms the person changed: another's change of any other room is no conflict.
      const rooms = roomIds.flatMap((roomId) => {
        const { saved, on } = roomBox(config, id, roomId, picked);
        return on === saved ? [] : [[roomId, on] as const];
      });
      if (rooms.length === 0 && !takesBack) return undefined;
      const edit = assignEdit(id, Object.fromEntries(rooms));
      return { id, edit: naming(edit, id, defaultOf(config)) };
    }
    case "default":
      if (defaultOf(config) === id) return undefined;
      return { id, edit: naming(defaultEdit(id, roomIds), id, defaultOf(config)) };
    case "delete": {
      if (inUse(config, id)) return undefined;
      const edit = naming(deleteEdit(id), id);
      // Put to use elsewhere meanwhile: then the dialog says by what, and the server is not asked.
      return { id, edit: { ...edit, change: (raw) => (inUse(raw, id) ? raw : edit.change(raw)) } };
    }
  }
}

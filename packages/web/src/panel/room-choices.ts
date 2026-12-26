import type {
  ApiError,
  ChildLockPolicy,
  EndRule,
  ManualChange,
  RoomChoiceRequest,
  RoomView,
  SeasonOffAction,
  StateView,
  WindowAction,
  WindowEnd,
} from "@heatmaster/core";
import { translator } from "../i18n.ts";
import type { Language, TextKey, Translate } from "../i18n.ts";
import { formatLimit } from "../render.ts";
import { roomChoiceKey } from "./store.ts";
import type { ActionKey, RoomChoiceKind } from "./store.ts";

/** A control of the room page's choices: one of the room's, or the house's child lock. */
export type ChoiceKey = RoomChoiceKind | "house_child_lock";

export type ChoiceOption = Readonly<{ value: string; label: string }>;

/**
 * One choice as the room page shows it. A `select` offers `options`; a `switch` has the value
 * `on` or `off`. `value` is what the house holds, as an option's value; undefined: not known.
 */
export type ChoiceControl = Readonly<{
  key: ChoiceKey;
  group: "everyday" | "windows";
  type: "select" | "switch";
  label: string;
  value: string | undefined;
  options: readonly ChoiceOption[];
}>;

/**
 * A choice the person made that the house does not show yet. `errorBefore` is the key's error when
 * it was made, so that a new refusal can be told from an old one.
 */
export type ChoiceDraft = Readonly<{ value: string; errorBefore: ApiError | undefined }>;

// The page may import only types from the core, so its option lists are repeated here; each is a
// record over its type, so the compiler refuses a missing member.
const END_RULES: Readonly<Record<EndRule, TextKey>> = {
  next_change: "panel.choice.override_end.next_change",
  timer: "panel.choice.override_end.timer",
  manual: "panel.choice.override_end.manual",
};

const CHILD_LOCKS: Readonly<Record<ChildLockPolicy, TextKey>> = {
  off: "panel.choice.child_lock.off",
  always: "panel.choice.child_lock.always",
  when_away: "panel.choice.child_lock.when_away",
};

const MANUAL_CHANGES: Readonly<Record<ManualChange, TextKey>> = {
  resume_heating: "panel.choice.manual_change.resume_heating",
  ignore: "panel.choice.manual_change.ignore",
};

const ACTIONS: Readonly<Record<WindowAction & SeasonOffAction, TextKey>> = {
  frost_heat: "panel.choice.action.frost_heat",
  off: "panel.choice.action.off",
};

const WINDOW_ENDS: Readonly<Record<WindowEnd, TextKey>> = {
  fixed: "panel.choice.window_end.fixed",
  stopped_falling: "panel.choice.window_end.stopped_falling",
};

/** The core's `WINDOW_LIMIT_CHOICES_MS`: the limits Home Assistant's select offers. */
export const WINDOW_LIMITS_MS: readonly number[] = [30, 60, 120, 240, 480].map((m) => m * 60_000);

const NO_LIMIT = "none";
const ON = "on";
const OFF = "off";
const DEFAULT = "default";

function options<T extends string>(labels: Readonly<Record<T, TextKey>>, t: Translate) {
  return (Object.keys(labels) as T[]).map((value) => ({ value, label: t(labels[value]) }));
}

function isOf<T extends string>(labels: Readonly<Record<T, TextKey>>, value: string): value is T {
  return Object.hasOwn(labels, value);
}

/** The room's own child lock, with Default naming what it falls back to when the room sets none. */
function childLockControl(room: RoomView, t: Translate): ChoiceControl {
  const own = room.childLockSetting;
  const inherited = own === undefined ? room.childLock : undefined;
  const source = room.childLockSource;
  const defaultLabel =
    inherited !== undefined && (source === "schedule" || source === "house")
      ? t(`panel.choice.child_lock.default.${source}`, { policy: t(CHILD_LOCKS[inherited]) })
      : t("panel.choice.child_lock.default");
  return {
    key: "child_lock",
    group: "everyday",
    type: "select",
    label: t("panel.choice.child_lock"),
    value: own ?? (room.childLock === undefined ? undefined : DEFAULT),
    options: [{ value: DEFAULT, label: defaultLabel }, ...options(CHILD_LOCKS, t)],
  };
}

/**
 * The child-lock policy that applies where the control `key` shows `value`, also through Default;
 * undefined for another control, and while what a Default just chosen falls back to is not known.
 */
export function appliedChildLock(
  key: ChoiceKey,
  value: string | undefined,
  room: RoomView,
): ChildLockPolicy | undefined {
  if (value === undefined || (key !== "child_lock" && key !== "house_child_lock")) return undefined;
  if (value !== DEFAULT) return houseChildLockPolicy(value);
  return room.childLockSetting === undefined ? room.childLock : undefined;
}

/** The window limits Home Assistant offers, the room's own when it is off that list, and none. */
function limitOptions(limitMs: number | null, t: Translate): readonly ChoiceOption[] {
  const limits =
    limitMs === null || WINDOW_LIMITS_MS.includes(limitMs)
      ? WINDOW_LIMITS_MS
      : [...WINDOW_LIMITS_MS, limitMs].sort((a, b) => a - b);
  return [
    ...limits.map((ms) => ({ value: String(ms), label: formatLimit(ms, t) })),
    { value: NO_LIMIT, label: t("panel.choice.window_limit.none") },
  ];
}

function windowControls(room: RoomView, t: Translate): readonly ChoiceControl[] {
  const settings = room.windowSettings;
  if (settings === undefined) return [];
  const control = (
    key: ChoiceKey,
    value: string,
    list: readonly ChoiceOption[] | undefined,
  ): ChoiceControl => ({
    key,
    group: "windows",
    type: list === undefined ? "switch" : "select",
    label: t(`panel.choice.${key}`),
    value,
    options: list ?? [],
  });
  return [
    control("window_enabled", settings.enabled ? ON : OFF, undefined),
    control("window_temperature", settings.temperature.enabled ? ON : OFF, undefined),
    control("window_action", settings.action, options(ACTIONS, t)),
    control("window_end", settings.temperature.end, options(WINDOW_ENDS, t)),
    control(
      "window_limit",
      settings.limitMs === null ? NO_LIMIT : String(settings.limitMs),
      limitOptions(settings.limitMs, t),
    ),
    control("window_manual_change", settings.manualChange, options(MANUAL_CHANGES, t)),
  ];
}

/**
 * The room page's choices, in the order shown: the everyday ones (schedule, override end rule,
 * child lock, change while away, season-off action and change, the house's child lock), then the
 * window ones Home Assistant exposes, while the room's window settings are known.
 */
export function roomChoices(
  room: RoomView,
  state: StateView,
  language: Language,
): readonly ChoiceControl[] {
  const t = translator(language);
  const select = (
    key: ChoiceKey,
    value: string | undefined,
    list: readonly ChoiceOption[],
  ): ChoiceControl => ({
    key,
    group: "everyday",
    type: "select",
    label: t(`panel.choice.${key}`),
    value,
    options: list,
  });
  const seasonOff = room.seasonOffSettings;
  return [
    select(
      "schedule",
      room.scheduleId,
      state.schedules.map((schedule) => ({ value: schedule.id, label: schedule.name })),
    ),
    select("override_end", room.overrideEnd, options(END_RULES, t)),
    childLockControl(room, t),
    select("house_manual_change", room.houseModeChange, options(MANUAL_CHANGES, t)),
    select("season_off_action", seasonOff?.action, options(ACTIONS, t)),
    select("season_manual_change", seasonOff?.manualChange, options(MANUAL_CHANGES, t)),
    select("house_child_lock", state.childLock, options(CHILD_LOCKS, t)),
    ...windowControls(room, t),
  ];
}

/** The request for a room choice set to an option's `value`; undefined when it is no option. */
export function choiceRequest(kind: RoomChoiceKind, value: string): RoomChoiceRequest | undefined {
  switch (kind) {
    case "schedule":
      return value === "" ? undefined : { kind, scheduleId: value };
    case "override_end":
      return isOf(END_RULES, value) ? { kind, rule: value } : undefined;
    case "window_enabled":
    case "window_temperature":
      return value === ON || value === OFF ? { kind, on: value === ON } : undefined;
    case "window_action":
      return isOf(ACTIONS, value) ? { kind, action: value } : undefined;
    case "season_off_action":
      return isOf(ACTIONS, value) ? { kind, action: value } : undefined;
    case "window_end":
      return isOf(WINDOW_ENDS, value) ? { kind, end: value } : undefined;
    case "window_limit": {
      if (value === NO_LIMIT) return { kind };
      const limitMs = Number(value);
      return Number.isInteger(limitMs) && limitMs > 0 ? { kind, limitMs } : undefined;
    }
    case "window_manual_change":
    case "season_manual_change":
    case "house_manual_change":
      return isOf(MANUAL_CHANGES, value) ? { kind, manualChange: value } : undefined;
    case "child_lock":
      if (value === DEFAULT) return { kind, policy: DEFAULT };
      return isOf(CHILD_LOCKS, value) ? { kind, policy: value } : undefined;
  }
}

/** The house child lock's policy for an option's `value`; undefined when it is no option. */
export function houseChildLockPolicy(value: string): ChildLockPolicy | undefined {
  return isOf(CHILD_LOCKS, value) ? value : undefined;
}

/** The store's key of a control's action. */
export function choiceActionKey(roomId: string, key: ChoiceKey): ActionKey {
  return key === "house_child_lock" ? key : roomChoiceKey(roomId, key);
}

/**
 * Whether a draft is done with: the house shows its value (the choice was taken), or its key has a
 * refusal other than the one it was made with (the house's value is shown again).
 */
export function draftDone(
  draft: ChoiceDraft,
  shown: string | undefined,
  error: ApiError | undefined,
): boolean {
  return shown === draft.value || (error !== undefined && error !== draft.errorBefore);
}

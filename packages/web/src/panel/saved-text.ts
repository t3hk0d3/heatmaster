import type {
  AddRoomRequest,
  ChildLockPolicy,
  HouseChoice,
  HouseModeRequest,
  OffRequest,
  OverrideRequest,
  RoomChoiceRequest,
  SeasonChoice,
  StateView,
} from "@heatmaster/core";
import { formatRangeIn } from "../house-time.ts";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import type { EventKey } from "../vacation.ts";
import { holdsBack, lastsUntil, savedNote } from "./house-notes.ts";
import type { ScheduleAction } from "./panel-events.ts";
import { roomChoices } from "./room-choices.ts";
import { sendingBlock, transportDown } from "./sending.ts";
import type { PanelSnapshot } from "./store.ts";

/** An action the server accepted, as the saved notice names it. */
export type Saved =
  | Readonly<{ kind: "override"; roomId: string; request: OverrideRequest }>
  | Readonly<{ kind: "off"; roomId: string; request: OffRequest }>
  | Readonly<{ kind: "resume" | "resync" | "room_setup"; roomId: string }>
  | Readonly<{ kind: "room_choice"; roomId: string; choice: RoomChoiceRequest }>
  | Readonly<{ kind: "schedule"; scheduleId: string }>
  | Readonly<{
      kind: "schedule_action";
      action: ScheduleAction;
      name: string;
      /** A room changed its schedule. */
      moved: boolean;
    }>
  | Readonly<{ kind: "house_child_lock"; policy: ChildLockPolicy }>
  | Readonly<{ kind: "season"; season: SeasonChoice }>
  | (Readonly<{ kind: "house_mode" }> & HouseModeRequest)
  | Readonly<{ kind: "vacation"; from: string; until: string }>
  /** `running`: the Vacation that the event planned had begun, so ignoring it ended that. */
  | Readonly<{ kind: "event_ignored"; event: EventKey; running: boolean }>
  | Readonly<{ kind: "add_room"; request: AddRoomRequest }>
  | Readonly<{ kind: "add_valve"; roomId: string; valveId: string }>
  /** The form of Seasons and modes, or that of House settings. */
  | Readonly<{ kind: "modes" | "house_settings" }>
  | Readonly<{ kind: "vacation_cleared" | "stop" | "release" }>;

/** The name of a house mode choice, `auto` included. */
export function houseChoiceText(mode: HouseChoice, t: Translate): string {
  return mode === "auto" ? t("panel.house.auto") : t(`house.mode.${mode}`);
}

function roomName(state: StateView | undefined, roomId: string): string {
  return state?.rooms.find((room) => room.roomId === roomId)?.name ?? roomId;
}

/** The valve may be in its room by now: the state can come before the answer. */
function valveName(state: StateView | undefined, valveId: string): string {
  const valves = [...(state?.unassigned ?? []), ...(state?.valves ?? [])];
  return valves.find((valve) => valve.valveId === valveId)?.name ?? valveId;
}

/** The label the room page gives the choice. */
function choiceLabel(
  state: StateView | undefined,
  roomId: string,
  choice: RoomChoiceRequest,
  language: Language,
): string {
  const room = state?.rooms.find((candidate) => candidate.roomId === roomId);
  const controls =
    state === undefined || room === undefined ? [] : roomChoices(room, state, language);
  const label = controls.find((control) => control.key === choice.kind)?.label;
  return label ?? translator(language)("panel.setup.title");
}

const MINUTE_MS = 60 * 1000;

type SavedNote = ReturnType<typeof savedNote>;

/**
 * The range by hand as the server saved it, which moves a start before now to now, or keeps that of
 * one that runs. Undefined while the state does not show it yet.
 */
export function savedRange(
  sent: Readonly<{ from: string; until: string }>,
  { state, nowMs }: Pick<PanelSnapshot, "state" | "nowMs">,
): Readonly<{ from: number; until: number }> | undefined {
  const planned = state?.houseMode?.planned;
  if (planned?.until !== Date.parse(sent.until)) return undefined;
  const from = Date.parse(sent.from);
  // Its clock and this one may differ a little.
  const begun = from <= nowMs && planned.from <= nowMs + MINUTE_MS;
  return begun || Math.abs(planned.from - from) < MINUTE_MS ? planned : undefined;
}

function what(saved: Saved, snapshot: PanelSnapshot): string {
  const { state, language } = snapshot;
  const t = translator(language);
  const ofRoom = (roomId: string, text: string): string => `${roomName(state, roomId)}: ${text}`;
  switch (saved.kind) {
    case "override": {
      const { target, preset } = saved.request;
      const text =
        target === undefined && preset !== undefined
          ? t(`panel.preset.${preset}`)
          : formatTemperature(target, language);
      return ofRoom(saved.roomId, text);
    }
    case "off":
    case "resume":
    case "resync":
      return ofRoom(saved.roomId, t(`panel.saved.${saved.kind}`));
    case "room_setup":
      return ofRoom(saved.roomId, t("panel.setup.title"));
    case "room_choice":
      return ofRoom(saved.roomId, choiceLabel(state, saved.roomId, saved.choice, language));
    case "schedule": {
      const { scheduleId } = saved;
      const schedule = state?.schedules.find((candidate) => candidate.id === scheduleId);
      return t("panel.saved.schedule", { name: schedule?.name ?? scheduleId });
    }
    case "schedule_action":
      return t(`panel.saved.schedule.${saved.action}`, { name: saved.name });
    case "house_child_lock":
      return t("panel.choice.house_child_lock");
    case "season": {
      const season =
        saved.season === "auto" ? "panel.house.auto" : (`season.${saved.season}` as const);
      return `${t("panel.strip.season")}: ${t(season)}`;
    }
    case "modes":
      return t("panel.saved.modes");
    case "house_settings":
      return t("panel.settings.title");
    case "house_mode": {
      const { mode, until } = saved;
      const name = `${t("panel.strip.house")}: ${houseChoiceText(mode, t)}`;
      if (state === undefined || mode === "auto" || until === undefined) return name;
      const end = lastsUntil({ mode, until }, state, snapshot, t);
      return end === undefined ? name : `${name}. ${end}`;
    }
    case "vacation": {
      const range = savedRange(saved, snapshot);
      if (state === undefined || range === undefined) return t("panel.house.vacation_range");
      const { from, until } = formatRangeIn(range, snapshot.nowMs, state.timeZone, language);
      return `${t("panel.house.vacation_range")}: ${from} – ${until}`;
    }
    case "add_room": {
      const { areaId, name, valveId } = saved.request;
      const areas = snapshot.areas?.kind === "loaded" ? snapshot.areas.value : [];
      const listed = areas.find((area) => area.areaId === areaId)?.name;
      const room = name ?? listed ?? roomName(state, areaId);
      return t("panel.saved.moved", { valve: valveName(state, valveId), room });
    }
    case "add_valve":
      return t("panel.saved.moved", {
        valve: valveName(state, saved.valveId),
        room: roomName(state, saved.roomId),
      });
    case "vacation_cleared":
    case "event_ignored":
    case "stop":
    case "release":
      return t(`panel.saved.${saved.kind}`);
  }
}

/** Whether the saved change has something to send that cannot go out now. */
export function savedUnsent(saved: Saved, state: StateView | undefined): boolean {
  if (state === undefined || saved.kind === "stop") return false;
  // An event that has not started a Vacation changed nothing on the valves.
  if (saved.kind === "event_ignored" && !saved.running) return false;
  // The valves get another schedule only with their room; they hold no schedule's name.
  if (saved.kind === "schedule_action" && !saved.moved) return false;
  // The state still says "held" just after a release; only a broken link keeps it from sending.
  return saved.kind === "release" ? transportDown(state) : sendingBlock(state) !== undefined;
}

/** What the server keeps with the room states; everything else is in the config or elsewhere. */
const IN_ROOM_STATES: readonly Saved["kind"][] = [
  "override",
  "off",
  "resume",
  "season",
  "house_mode",
  "vacation",
  "vacation_cleared",
  "event_ignored",
];

/** Whether the server has the change in its memory only, as the room states cannot be saved. */
export function lostOnRestart(saved: Saved, state: StateView | undefined): boolean {
  return (
    IN_ROOM_STATES.includes(saved.kind) &&
    state?.problems.some(
      ({ kind, data }) => kind === "store_write_failed" && data.store === "state",
    ) === true
  );
}

/** What the notice of saved dates adds while a mode set by hand makes a difference to them. */
function datesNote(saved: Saved, { state, language, nowMs }: PanelSnapshot): SavedNote {
  if (saved.kind !== "vacation" || state?.houseMode === undefined) return undefined;
  const range = { from: Date.parse(saved.from), until: Date.parse(saved.until) };
  return savedNote(range, state.houseMode, nowMs, translator(language));
}

/**
 * Whether the notice warns that a planned Vacation does not begin yet, or that the house is heated
 * over it, which takes longer to read than that something is saved.
 */
export function savedWarns(saved: Saved, snapshot: PanelSnapshot): boolean {
  const house = snapshot.state?.houseMode;
  if (house === undefined) return false;
  if (saved.kind !== "house_mode") return datesNote(saved, snapshot) !== undefined;
  const { mode, until } = saved;
  return (
    mode !== "auto" && until !== undefined && holdsBack({ mode, until }, house, snapshot.nowMs)
  );
}

/** Whether the state shows the saved mode, or the saved dates under a mode set by hand. */
export function showsWarned(saved: Saved, snapshot: PanelSnapshot): boolean {
  const house = snapshot.state?.houseMode;
  if (!house?.forced) return false;
  if (saved.kind === "vacation") return savedRange(saved, snapshot) !== undefined;
  return (
    saved.kind === "house_mode" && house.mode === saved.mode && house.forcedRule === saved.until
  );
}

/**
 * The saved notice: "Saved", what was saved and, while writes are held or the valves cannot be
 * reached, that nothing was sent yet. It never says that a valve has the change. While the server
 * cannot save the room states, it says "Accepted" of a change to them, and that a restart would
 * lose it; planned dates are then not called in force, as they may lie ahead, and of cleared ones it
 * says what their return would do. `choiceOpen`: a
 * season, a mode or dates stand beside the saved settings that have a Save of their own. `unsent`:
 * as it was found before, for a text that is made again later.
 */
export function savedText(
  saved: Saved,
  snapshot: PanelSnapshot,
  choiceOpen = false,
  unsent = savedUnsent(saved, snapshot.state),
): string {
  const t = translator(snapshot.language);
  // A mode set by hand can matter more to saved dates than that they are saved.
  const note = datesNote(saved, snapshot);
  const lost = lostOnRestart(saved, snapshot.state);
  const plain = lost ? "panel.saved.kept" : "panel.saved";
  const blocked = lost ? "panel.saved.kept_blocked" : "panel.saved.blocked";
  const parts = [t(note?.blocked === true ? blocked : plain, { what: what(saved, snapshot) })];
  if (note !== undefined) parts.push(note.text);
  if (choiceOpen && saved.kind === "modes") parts.push(t("panel.saved.choice_open"));
  if (lost) {
    const { kind } = saved;
    const about = kind === "vacation" ? "dates_" : kind === "vacation_cleared" ? "cleared_" : "";
    parts.push(t(`panel.saved.${about}lost_on_restart`));
  }
  if (unsent) parts.push(t("panel.saved.unsent"));
  return parts.reduce((text, part) => `${text}${text.endsWith(".") ? "" : "."} ${part}`);
}

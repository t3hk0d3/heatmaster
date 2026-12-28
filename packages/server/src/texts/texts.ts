import type { Language } from "@heatmaster/core";
import type {
  ChildLockPolicy,
  EndRule,
  HouseChoice,
  ManualChange,
  ProblemKind,
  SeasonChoice,
  SeasonOffAction,
  WindowAction,
  WindowEnd,
} from "@heatmaster/core";
import { en } from "./en.ts";
import { ru } from "./ru.ts";

/** A problem kind's notice texts: a short title and a one-line description, without the subject. */
export type NoticeWords = Readonly<{ title: string; description: string }>;

export type EntityTexts = Readonly<{
  temperature: string;
  problem: string;
  target: string;
  sync: string;
  problemCount: string;
  held: string;
  stopWriting: string;
  roomModel: string;
  thermostat: string;
  schedule: string;
  /** The name of the select that sets how an override ends. */
  overrideEnd: string;
  /** The select's options, one text per end rule. */
  overrideEndOptions: Readonly<Record<EndRule, string>>;
  /** The window entities' names. */
  window: string;
  windowEnabled: string;
  windowTemperature: string;
  windowAction: string;
  windowEnd: string;
  windowLimit: string;
  windowManualChange: string;
  /** The window selects' options: one text per value; the limit's are `WINDOW_LIMIT_CHOICES_MS` and then none. */
  windowActionOptions: Readonly<Record<WindowAction, string>>;
  windowEndOptions: Readonly<Record<WindowEnd, string>>;
  windowLimitOptions: readonly string[];
  windowManualChangeOptions: Readonly<Record<ManualChange, string>>;
  /** The season entities' names (the Heatmaster device's four, then the room's two selects). */
  season: string;
  activeSeason: string;
  heatingAllowed: string;
  outdoorTemperature: string;
  seasonOffAction: string;
  seasonManualChange: string;
  /** The Season select's options; the room's manual-change select reuses `windowManualChangeOptions`. */
  seasonOptions: Readonly<Record<SeasonChoice, string>>;
  seasonOffActionOptions: Readonly<Record<SeasonOffAction, string>>;
  /** The house entities' names (the Heatmaster device's four, then the room's select). */
  houseMode: string;
  houseModeState: string;
  occupied: string;
  vacation: string;
  houseManualChange: string;
  /** The House mode select's options; the room's select reuses `windowManualChangeOptions`. */
  houseModeOptions: Readonly<Record<HouseChoice, string>>;
  /** The heat networks' sensor and the room's. */
  heatDemand: string;
  heatRequest: string;
  /** The name of the house's and the room's child-lock selects. */
  childLock: string;
  /** Their options; only the room's has `default`. */
  childLockOptions: Readonly<Record<ChildLockPolicy | "default", string>>;
}>;

/**
 * Everything the server says to people, in one language. A notice description's `{key}` places
 * take the problem's data of that key.
 */
export type ServerTexts = Readonly<{
  /** The notice texts of every problem kind. */
  notices: Readonly<Record<ProblemKind, NoticeWords>>;
  /** Instead of `notices.zone_missing` for a near-home zone (the problem's data has `zone`). */
  nearZoneMissing: NoticeWords;
  /** Instead of `notices.store_write_failed` for the room states, which are in force in memory. */
  stateSaveFailed: NoticeWords;
  /** The same while they are not in force either (the problem's data has `writes`). */
  stateSaveHeld: NoticeWords;
  /** The names and options of the Home Assistant entities. */
  entities: EntityTexts;
  /** The Away notice (H14). */
  away: Readonly<{ title: string; message: string }>;
  /** A room's window-limit notification, with the limit worded as `2 h` or `45 min`. */
  windowNotice: (
    roomName: string,
    limitMs: number,
    afterLimit: "heat" | "stay",
  ) => Readonly<{ title: string; message: string }>;
  /** The name of the implicit heat network; a configured network keeps its own name. */
  houseNetworkName: string;
}>;

export const TEXTS: Readonly<Record<Language, ServerTexts>> = { en, ru };

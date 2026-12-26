import type {
  ApiError,
  HeatNetworkView,
  HouseView,
  PendingView,
  PlanView,
  ProblemView,
  RoomView,
  SeasonView,
  StateView,
  UnassignedValveView,
  ValveView,
  WriteView,
} from "@heatmaster/core";
import { isUnanswered, mayBeDone } from "./api.ts";
import { canApply } from "./editor.ts";
import type { EditorState } from "./editor.ts";
import type { ConnectionStatus } from "./events.ts";
import { formatDateTimeIn, formatSinceIn, toLocalField } from "./house-time.ts";
import { DICTIONARIES, codeText, isTextKey } from "./i18n.ts";
import type { Language, Translate } from "./i18n.ts";
import { plannedEnd } from "./vacation.ts";

type Child = Node | string;

function el(
  tag: string,
  attributes: Readonly<Record<string, string>>,
  ...children: readonly Child[]
): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  for (const child of children) {
    // Text reaches the page through textContent only, never as markup.
    if (typeof child === "string") {
      const text = document.createElement("span");
      text.textContent = child;
      element.append(text);
    } else {
      element.append(child);
    }
  }
  return element;
}

function textElement(
  tag: string,
  text: string,
  attributes: Record<string, string> = {},
): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.textContent = text;
  return element;
}

function button(
  label: string,
  action: string,
  extra: Readonly<Record<string, string>> = {},
): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.dataset.action = action;
  for (const [name, value] of Object.entries(extra)) element.setAttribute(name, value);
  return element;
}

function labelled(label: string, value: Child): HTMLElement {
  return el("div", { class: "field" }, textElement("dt", label), el("dd", {}, value));
}

export function formatTemperature(value: number | undefined, language: Language): string {
  if (value === undefined) return DICTIONARIES[language].unknown;
  const number = new Intl.NumberFormat(language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);
  return `${number} °C`;
}

export function valveActions(valve: ValveView): readonly ("refresh" | "restore" | "forget")[] {
  const actions: ("refresh" | "restore" | "forget")[] = [];
  if (valve.supported) actions.push("refresh");
  if (valve.membership === "orphan") actions.push("restore");
  if (
    valve.membership === "orphan" ||
    valve.membership === "releasing" ||
    valve.stranded === true
  ) {
    actions.push("forget");
  }
  return actions;
}

function valveButtons(valve: ValveView, t: Translate): HTMLElement {
  const holder = el("div", { class: "actions" });
  for (const action of valveActions(valve)) {
    holder.append(button(t(`valve.${action}`), action, { "data-valve-id": valve.valveId }));
  }
  return holder;
}

function codeOrUnknown(t: Translate, prefix: string, code: string | undefined): string {
  return code === undefined ? t("unknown") : codeText(t, prefix, code);
}

/** A reported value in words: a day is its set points, an unknown value is the "unknown" text. */
function formatValue(value: unknown, t: Translate): string {
  if (value === null || value === undefined) return t("unknown");
  if (Array.isArray(value)) return value.map((item) => formatValue(item, t)).join(", ");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/**
 * The header's season line: the season, whether heating is allowed, and the outdoor value. A warm
 * spell's start shows its date too when it is not on `nowMs`'s day.
 */
function seasonText(season: SeasonView, language: Language, t: Translate, nowMs: number): string {
  const name = t(`season.${season.season}`);
  const head = !season.forced
    ? name
    : season.forcedUntil === undefined
      ? t("header.season.forced_open", { season: name })
      : t("header.season.forced", {
          season: name,
          until: new Intl.DateTimeFormat(language, { day: "numeric", month: "short" }).format(
            new Date(season.forcedUntil),
          ),
        });
  const parts = [head];
  if (season.reason === "warm" && !season.heatingAllowed) {
    parts.push(t("header.season.warm", { since: formatSince(season.since, nowMs, language) }));
  } else {
    parts.push(t(season.heatingAllowed ? "header.season.allowed" : "header.season.off"));
  }
  if (season.reason !== "summer") parts.push(outdoorText(season.outdoor, language, t));
  return parts.join(" · ");
}

function outdoorText(outdoor: SeasonView["outdoor"], language: Language, t: Translate): string {
  if (outdoor.celsius === undefined) {
    return t(outdoor.source === undefined ? "header.season.no_source" : "header.season.no_data");
  }
  const method = t(`header.season.method.${outdoor.method}`, {
    window: formatLimit(outdoor.windowMs, t),
  });
  return t("header.season.outdoor", {
    value: formatTemperature(outdoor.celsius, language),
    method,
  });
}

/**
 * The header's house line: the mode with the people home, since when, or a planned vacation's
 * end; then why the house is in its mode. A `since` of 0 is unknown and is not shown.
 */
function houseText(
  house: HouseView,
  timeZone: string,
  language: Language,
  t: Translate,
  nowMs: number,
): string {
  const why = t(`house.reason.${house.reason}`);
  return t("house.header.why", { line: houseLine(house, timeZone, language, t, nowMs), why });
}

function houseLine(
  house: HouseView,
  timeZone: string,
  language: Language,
  t: Translate,
  nowMs: number,
): string {
  const mode = t(`house.mode.${house.mode}`);
  if (house.forced) return mode;
  const end = plannedEnd(house, nowMs);
  if (end === "arrival") return t("house.header.planned_arrival");
  if (end !== undefined) {
    return t("house.header.planned", { until: formatDateTimeIn(end, nowMs, timeZone, language) });
  }
  if (house.mode === "home" && house.home.length > 0) {
    return t("house.header.home", { n: house.home.length });
  }
  if (house.since === 0) return mode;
  return t("house.header.since", {
    mode,
    since: formatSinceIn(house.since, nowMs, timeZone, language),
  });
}

/** What the vacation fields hold: the draft being typed, else the planned range. */
export type VacationDraft = Readonly<{ from: string; until: string }>;

/** The vacation range: two `datetime-local` fields (house zone), Set and Clear. */
function renderVacationControl(
  house: HouseView,
  timeZone: string,
  draft: VacationDraft | undefined,
  busy: boolean,
  t: Translate,
): HTMLElement {
  const field = (name: "from" | "until", value: string): HTMLElement => {
    const input = document.createElement("input");
    input.type = "datetime-local";
    input.value = value;
    input.dataset.field = `vacation-${name}`;
    return el("label", {}, t(`house.vacation.${name}`), input);
  };
  const planned = house.planned;
  const set = button(t("house.vacation.set"), "vacation-set");
  const clear = button(t("house.vacation.clear"), "vacation-clear");
  set.disabled = busy;
  clear.disabled = busy;
  return el(
    "div",
    { class: "vacation", role: "group", "aria-label": t("house.vacation.title") },
    field(
      "from",
      draft?.from ?? (planned === undefined ? "" : toLocalField(planned.from, timeZone)),
    ),
    field(
      "until",
      draft?.until ?? (planned === undefined ? "" : toLocalField(planned.until, timeZone)),
    ),
    set,
    clear,
  );
}

export function renderHeader(
  state: StateView | undefined,
  status: ConnectionStatus,
  language: Language,
  t: Translate,
  nowMs: number = Date.now(),
  vacationDraft?: VacationDraft,
  busy = false,
): HTMLElement {
  const header = el("header", { class: "top" });
  header.append(textElement("h1", t("app.title")));
  header.append(textElement("p", t(`header.status.${status}`), { class: "connection" }));

  if (state !== undefined) {
    const links = el("ul", { class: "links", "aria-label": t("header.links") });
    for (const [key, up] of Object.entries(state.links)) {
      const fault = state.transportFaults[key];
      const parts = [`${codeText(t, "link", key)}: ${up ? t("header.up") : t("header.down")}`];
      if (fault !== undefined) parts.push(codeText(t, "reason", fault));
      links.append(textElement("li", parts.join(" — ")));
    }
    header.append(links);

    if (state.season !== undefined) {
      header.append(
        textElement("p", seasonText(state.season, language, t, nowMs), { class: "season" }),
      );
    }
    if (state.houseMode !== undefined) {
      header.append(
        textElement("p", houseText(state.houseMode, state.timeZone, language, t, nowMs), {
          class: "house-mode",
        }),
        renderVacationControl(state.houseMode, state.timeZone, vacationDraft, busy, t),
      );
    }
    header.append(
      textElement("p", state.held ? t("header.held") : t("header.not_held"), { class: "held" }),
    );
    header.append(
      state.held ? button(t("header.release"), "release") : button(t("header.stop"), "hold"),
    );
    header.append(
      textElement("p", t("header.revision", { revision: state.revision }), { class: "revision" }),
    );
  }

  const languages = el("div", {
    class: "languages",
    role: "group",
    "aria-label": t("header.language"),
  });
  for (const code of ["en", "ru"] as const) {
    const choice = button(t(`header.language_${code}`), "language", { "data-language": code });
    if (code === language) choice.setAttribute("aria-pressed", "true");
    else choice.setAttribute("aria-pressed", "false");
    languages.append(choice);
  }
  header.append(languages);

  const diagnostics = textElement("a", t("header.diagnostics"), { href: "api/diagnostics" });
  header.append(diagnostics);
  return header;
}

/** `networkName` is given only while the room's valves are split across networks. */
function renderValveRow(valve: ValveView, t: Translate, networkName?: string): HTMLElement {
  const row = el("li", { class: "valve" });
  row.append(textElement("strong", valve.name));
  row.append(textElement("code", valve.valveId, { class: "valve-id" }));
  const facts = el("dl", {});
  facts.append(
    labelled(t("valve.membership"), codeOrUnknown(t, "membership", valve.membership)),
    labelled(t("valve.liveness"), codeOrUnknown(t, "liveness", valve.liveness)),
    labelled(t("valve.sync"), codeOrUnknown(t, "sync", valve.sync)),
  );
  row.append(facts);
  if (valve.syncReason !== undefined) {
    row.append(
      textElement("span", codeText(t, "sync_reason", valve.syncReason), {
        class: "valve-sync-reason",
      }),
    );
  }
  if (valve.battery !== undefined) {
    row.append(textElement("span", t("valve.battery", { percent: valve.battery })));
  }
  if (networkName !== undefined) {
    row.append(
      textElement("span", t("valve.heat_network", { name: networkName }), {
        class: "valve-network",
      }),
    );
  }
  if (valve.childLock !== undefined) {
    row.append(
      textElement("span", t(`valve.child_lock.${valve.childLock}`), { class: "valve-lock" }),
    );
  }
  if (!valve.supported) row.append(textElement("span", t("valve.not_supported")));
  if (valve.stranded === true) row.append(textElement("p", t("valve.stranded")));
  row.append(valveButtons(valve, t));
  return row;
}

/** Why a room is not managed, as far as the page can tell. */
function notManagedHint(
  room: RoomView,
  state: StateView,
):
  | "room.not_managed_hint"
  | "room.not_managed_hint.unlinked"
  | "room.not_managed_hint.no_config"
  | "room.not_managed_hint.no_schedule" {
  if (state.house === "unlinked") return "room.not_managed_hint.unlinked";
  if (state.configState !== "ok") return "room.not_managed_hint.no_config";
  if (room.scheduleId === undefined) return "room.not_managed_hint.no_schedule";
  return "room.not_managed_hint";
}

/** A schedule's name as a room card shows it, else its id. */
function scheduleName(state: StateView, scheduleId: string): string {
  return state.rooms.find((room) => room.scheduleId === scheduleId)?.scheduleName ?? scheduleId;
}

function roomName(state: StateView, roomId: string): string {
  return state.rooms.find((room) => room.roomId === roomId)?.name ?? roomId;
}

/** The banner while rooms are frozen on the saved areas, or without a Home Assistant link. */
export function renderHouse(state: StateView, t: Translate): HTMLElement {
  const box = el("div", { class: "house" });
  if (state.house === "frozen") {
    const key =
      state.frozenReason === "link_down" ? "house.frozen.link_down" : "house.frozen.not_loaded";
    box.append(textElement("p", t(key), { class: "banner", role: "status" }));
  } else if (state.house === "unlinked") {
    box.append(textElement("p", t("house.unlinked"), { class: "banner", role: "status" }));
  }
  return box;
}

/** What a user does about a saved configuration that cannot be read; nothing otherwise. */
export function renderConfigUnreadable(state: StateView, t: Translate): HTMLElement {
  const box = el("div", { class: "config-unreadable" });
  if (state.configState !== "unreadable") return box;
  const notice = el("section", { class: "banner error", role: "alert" });
  notice.append(
    textElement("h2", t("config_unreadable.title")),
    textElement("p", t("config_unreadable.why")),
    textElement("p", t("config_unreadable.recover")),
  );
  box.append(notice);
  return box;
}

/** A time as the page shows it: the viewer's zone, in the page's language. */
function formatInstant(at: number, language: Language): string {
  return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(at),
  );
}

/** A time of day as the page shows it: the viewer's zone, in the page's language. */
function formatClock(at: number, language: Language): string {
  return new Intl.DateTimeFormat(language, { timeStyle: "short" }).format(new Date(at));
}

/** A past time: its time of day on `nowMs`'s day, else its date and time (viewer's zone). */
function formatSince(at: number, nowMs: number, language: Language): string {
  const date = new Date(at);
  if (date.toDateString() === new Date(nowMs).toDateString()) return formatClock(at, language);
  return new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** A limit as "2 h" or "30 min". */
export function formatLimit(ms: number, t: Translate): string {
  const minutes = Math.round(ms / 60_000);
  return minutes % 60 === 0
    ? t("room.window.hours", { n: String(minutes / 60) })
    : t("room.window.minutes", { n: String(minutes) });
}

/** The window line; contacts are named by their entity id, as the state carries no entity names. */
function renderRoomWindow(
  room: RoomView,
  language: Language,
  t: Translate,
): HTMLElement | undefined {
  const window = room.window;
  if (window === undefined) return undefined;
  const since = formatClock(window.since, language);
  let line: string;
  if (window.state === "open") {
    const names = window.openContacts.map((id) => id.replace(/^ha:/, "")).join(", ");
    line = window.triggers.includes("contact")
      ? names === ""
        ? t("room.window.open", { since })
        : t("room.window.open_contacts", { since, contacts: names })
      : t("room.window.open_temperature", { since });
  } else if (window.state === "limit_reached") {
    const settings = room.windowSettings;
    const stay = settings?.afterLimit === "stay";
    const limit = settings?.limitMs;
    line =
      limit === undefined || limit === null
        ? t(stay ? "room.window.stay_bare" : "room.window.heat_bare")
        : t(stay ? "room.window.stay" : "room.window.heat", { limit: formatLimit(limit, t) });
  } else if (window.state === "suspended") {
    line = t("room.window.suspended");
  } else {
    line = t("room.window.dropped");
  }
  const notes = window.notes.map((note) => t(`room.window.note.${note}`));
  return textElement("p", [line, ...notes].join(". "), { class: "room-window" });
}

/**
 * The season hold line: why heating is off in the room, or that it is on by request. Under
 * `ignore`, a room override that the hold holds is a command saved for the hold's end: it waits;
 * any other `ignored` hold is a valve change just dropped.
 */
function renderRoomSeason(
  room: RoomView,
  state: StateView,
  language: Language,
  t: Translate,
): HTMLElement | undefined {
  const hold = room.season;
  if (hold === undefined) return undefined;
  let prefix = t("room.season.warm");
  if (hold.reason === "season_off") prefix = t(`season.${hold.season}`);
  else if (hold.state === "held" && state.season?.outdoor.celsius !== undefined) {
    prefix = `${prefix} (${formatTemperature(state.season.outdoor.celsius, language)})`;
  }
  const waits =
    hold.state === "ignored" && hold.holdsValves && room.thermostat?.kind === "override";
  return textElement(
    "p",
    t(waits ? "room.season.waits" : `room.season.${hold.state}`, { prefix }),
    {
      class: "room-season",
    },
  );
}

/**
 * The house mode line: the room's target in Away or Vacation (a planned vacation names its end),
 * or that it is heating by request, or that a valve change was dropped.
 */
function renderRoomHouse(
  room: RoomView,
  state: StateView,
  language: Language,
  t: Translate,
  nowMs: number,
): HTMLElement | undefined {
  const hold = room.house;
  if (hold === undefined) return undefined;
  const end =
    hold.mode === "vacation" && state.houseMode !== undefined
      ? plannedEnd(state.houseMode, nowMs)
      : undefined;
  let prefix = t(`house.mode.${hold.mode}`);
  if (end === "arrival") prefix = t("room.house.until_arrival");
  else if (end !== undefined) {
    prefix = t("room.house.until", {
      until: formatDateTimeIn(end, nowMs, state.timeZone, language),
    });
  }
  return textElement(
    "p",
    t(`room.house.${hold.state}`, { prefix, celsius: formatTemperature(hold.celsius, language) }),
    { class: "room-house" },
  );
}

/** The child lock line: the effective policy, and where it comes from unless the room sets it. */
function renderRoomChildLock(room: RoomView, t: Translate): HTMLElement | undefined {
  const policy = room.childLock;
  if (policy === undefined) return undefined;
  const source = room.childLockSource;
  let line: string;
  if (policy === "off") {
    line = t("room.child_lock.off");
  } else if (source === "schedule") {
    const name = room.scheduleName ?? room.scheduleId ?? "";
    line = t(`room.child_lock.${policy}`, { from: t("room.child_lock.from.schedule", { name }) });
  } else if (source === "house") {
    line = t(`room.child_lock.${policy}`, { from: t("room.child_lock.from.house") });
  } else {
    line = t(`room.child_lock.${policy}.room`);
  }
  return textElement("p", line, { class: "room-child-lock" });
}

/** The room's call for heat; none for a counted room that does not call. */
function renderRoomHeat(room: RoomView, t: Translate): HTMLElement | undefined {
  const request = room.heatRequest;
  if (request === undefined) return undefined;
  let line: string;
  if (request.calling && request.reason !== undefined) {
    line =
      t(`room.heat.${request.reason}`) + (request.counted ? "" : t("room.heat.not_counted_suffix"));
  } else if (!request.counted) {
    line = t("room.heat.not_counted");
  } else {
    return undefined;
  }
  return textElement("p", line, { class: "room-heat" });
}

function renderRoomState(
  room: RoomView,
  state: StateView,
  language: Language,
  t: Translate,
): HTMLElement | undefined {
  const thermostat = room.thermostat;
  if (thermostat === undefined) return undefined;
  if (thermostat.kind === "schedule") {
    return textElement("p", t("room.state.schedule"), { class: "room-state" });
  }
  const end =
    thermostat.endsAt !== undefined
      ? formatInstant(thermostat.endsAt, language)
      : thermostat.rule === "next_change"
        ? t("room.end.next_change")
        : t("room.end.manual");
  const line =
    thermostat.kind === "off"
      ? t("room.state.off", { end })
      : t("room.state.override", { target: formatTemperature(thermostat.target, language), end });
  const origin = thermostat.origin;
  const source =
    origin === undefined
      ? undefined
      : origin.source === "valve"
        ? (state.valves.find((valve) => valve.valveId === origin.valveId)?.name ??
          origin.valveId ??
          "")
        : t(`room.origin.${origin.source}`);
  return textElement(
    "p",
    source === undefined ? line : `${line}. ${t("room.state.origin", { origin: source })}`,
    { class: "room-state" },
  );
}

function renderRoom(
  room: RoomView,
  state: StateView,
  language: Language,
  t: Translate,
  nowMs: number,
): HTMLElement {
  const article = el("article", { class: "room" });
  article.append(textElement("h3", room.name));
  if (!room.managed) {
    article.append(
      textElement("p", t("room.not_managed"), { class: "mark not-managed" }),
      textElement("p", t(notManagedHint(room, state))),
    );
  }
  const scheduleName = room.scheduleName ?? room.scheduleId;
  article.append(
    textElement(
      "p",
      scheduleName === undefined
        ? t("room.no_schedule")
        : t("room.schedule", { name: scheduleName }),
      { class: "schedule" },
    ),
  );
  const stateLine = renderRoomState(room, state, language, t);
  if (stateLine !== undefined) article.append(stateLine);
  const windowLine = renderRoomWindow(room, language, t);
  if (windowLine !== undefined) article.append(windowLine);
  const seasonLine = renderRoomSeason(room, state, language, t);
  if (seasonLine !== undefined) article.append(seasonLine);
  const houseLine = renderRoomHouse(room, state, language, t, nowMs);
  if (houseLine !== undefined) article.append(houseLine);
  const childLockLine = renderRoomChildLock(room, t);
  if (childLockLine !== undefined) article.append(childLockLine);
  const heatLine = renderRoomHeat(room, t);
  if (heatLine !== undefined) article.append(heatLine);
  if (room.thermostat !== undefined && room.thermostat.kind !== "schedule") {
    article.append(button(t("room.resume"), "resume", { "data-room-id": room.roomId }));
  }
  const facts = el("dl", {});
  facts.append(
    labelled(t("rooms.temperature"), formatTemperature(room.currentTemperature, language)),
    labelled(t("rooms.target"), formatTemperature(room.target, language)),
    labelled(t("rooms.sync"), codeText(t, "sync", room.sync)),
  );
  article.append(facts);
  if (room.degraded) article.append(textElement("p", t("rooms.degraded"), { class: "mark" }));

  article.append(textElement("h4", t("rooms.valves")));
  const byId = new Map(state.valves.map((valve) => [valve.valveId, valve]));
  if (room.valveIds.length === 0) {
    article.append(textElement("p", t("rooms.no_valves")));
  } else {
    const list = el("ul", { class: "valves" });
    const valves = room.valveIds.map(
      (valveId) => byId.get(valveId) ?? { valveId, name: valveId, supported: false },
    );
    const split = new Set(valves.map((valve) => valve.heatNetwork)).size > 1;
    for (const valve of valves) {
      const network = state.heatNetworks?.find((entry) => entry.id === valve.heatNetwork);
      const name =
        !split || valve.heatNetwork === undefined
          ? undefined
          : network === undefined
            ? valve.heatNetwork
            : heatNetworkName(network, t);
      list.append(renderValveRow(valve, t, name));
    }
    article.append(list);
  }
  return article;
}

function heatNetworkName(network: HeatNetworkView, t: Translate): string {
  return network.implicit ? t("heat.house") : network.name;
}

function renderHeatNetwork(
  network: HeatNetworkView,
  state: StateView,
  language: Language,
  t: Translate,
  nowMs: number,
): HTMLElement {
  const block = el("article", { class: "heat-network" });
  block.append(textElement("h3", heatNetworkName(network, t)));
  const demand = [t(network.on ? "heat.on" : "heat.off"), t(`heat.reason.${network.reason}`)];
  if (network.since > 0) {
    demand.push(t("heat.since", { time: formatSince(network.since, nowMs, language) }));
  }
  block.append(textElement("p", demand.join(". "), { class: "heat-demand" }));
  if (network.stale) block.append(textElement("p", t("heat.stale"), { class: "heat-stale" }));
  if (network.rooms.length > 0) {
    block.append(textElement("h4", t("heat.rooms")));
    const list = el("ul", { class: "heat-rooms" });
    for (const entry of network.rooms) {
      list.append(
        textElement("li", `${roomName(state, entry.roomId)}: ${t(`room.heat.${entry.reason}`)}`),
      );
    }
    block.append(list);
  }
  if (network.outputs.length === 0) {
    block.append(textElement("p", t("heat.no_outputs"), { class: "heat-no-outputs" }));
    return block;
  }
  const outputs = el("ul", { class: "heat-outputs" });
  for (const output of network.outputs) {
    outputs.append(
      textElement(
        "li",
        `${t("heat.entity")} ${output.entity}: ${outputStateText(output.entityState, t)}`,
      ),
    );
  }
  block.append(outputs);
  block.append(
    textElement("p", t(network.armed ? "heat.armed" : "heat.not_armed"), { class: "heat-armed" }),
  );
  block.append(
    button(t(network.armed ? "heat.disarm" : "heat.arm"), network.armed ? "disarm" : "arm", {
      "data-network-id": network.id,
    }),
  );
  if (network.armed) block.append(textElement("p", t("heat.disarm_note"), { class: "heat-note" }));
  return block;
}

/** An output's state as text; an unread one shows as `unknown`. */
export function outputStateText(
  entityState: "on" | "off" | "unavailable" | "missing" | undefined,
  t: Translate,
): string {
  return entityState === undefined ? t("unknown") : t(`heat.entity_state.${entityState}`);
}

/** The "Heat sources" section: one block per network; empty without `heatNetworks`. */
export function renderHeatSources(
  state: StateView,
  t: Translate,
  language: Language = "en",
  nowMs: number = Date.now(),
): HTMLElement {
  const section = el("section", { class: "heat-sources" });
  if (state.heatNetworks === undefined) return section;
  section.append(textElement("h2", t("heat.title")));
  for (const network of state.heatNetworks) {
    section.append(renderHeatNetwork(network, state, language, t, nowMs));
  }
  return section;
}

export function renderRooms(
  state: StateView,
  language: Language,
  t: Translate,
  nowMs: number = Date.now(),
): HTMLElement {
  const section = el("section", { class: "rooms" });
  section.append(textElement("h2", t("rooms.title")));
  if (state.rooms.length === 0) {
    section.append(textElement("p", t(state.house === "live" ? "rooms.none" : "rooms.unknown")));
  }
  for (const room of state.rooms) section.append(renderRoom(room, state, language, t, nowMs));
  return section;
}

function renderReported(entry: UnassignedValveView, t: Translate): HTMLElement {
  const holder = el("div", { class: "reported" });
  if (!entry.observed) {
    holder.append(textElement("p", t("others.not_reported")));
    return holder;
  }
  holder.append(
    textElement("p", `${t("valve.liveness")}: ${codeText(t, "liveness", entry.liveness)}`),
  );
  holder.append(textElement("h5", t("others.reported")));
  const list = el("dl", {});
  for (const [setting, value] of Object.entries(entry.values)) {
    list.append(labelled(codeText(t, "setting", setting), formatValue(value, t)));
  }
  holder.append(list);
  return holder;
}

export function renderPending(state: StateView, t: Translate): HTMLElement {
  const section = el("section", { class: "pending" });
  if (state.pending.length === 0) return section;
  section.append(textElement("h2", t("pending.title")), textElement("p", t("pending.hint")));
  const list = el("ul", {});
  for (const pending of state.pending) {
    const item = el(
      "li",
      { class: "pending-valve" },
      textElement(
        "strong",
        t("pending.item", { name: pending.name, room: roomName(state, pending.roomId) }),
      ),
      textElement("p", codeText(t, "pending.reason", pending.reason)),
    );
    if (pending.unreadable.length > 0) {
      const settings = pending.unreadable.map((setting) => codeText(t, "setting", setting));
      item.append(textElement("p", t("pending.unreadable", { settings: settings.join(", ") })));
    }
    if (pending.reason === "originals_unreadable") {
      item.append(
        button(t("pending.accept"), "accept-originals", { "data-valve-id": pending.valveId }),
      );
    }
    list.append(item);
  }
  section.append(list);
  return section;
}

export function renderUnused(state: StateView, t: Translate): HTMLElement {
  const section = el("section", { class: "unused" });
  if (state.unusedEntries.length === 0) return section;
  section.append(textElement("h2", t("unused.title")), textElement("p", t("unused.hint")));
  const list = el("ul", {});
  for (const areaId of state.unusedEntries) list.append(textElement("li", areaId));
  section.append(list);
  return section;
}

/** Newest first: the server sends them oldest first. */
export function renderHaChanges(state: StateView, language: Language, t: Translate): HTMLElement {
  const section = el("section", { class: "ha-changes" });
  if (state.haChanges.length === 0) return section;
  section.append(textElement("h2", t("ha_changes.title")), textElement("p", t("ha_changes.hint")));
  const list = el("ul", {});
  for (const change of [...state.haChanges].reverse()) {
    const time = formatInstant(change.at, language);
    const item = el(
      "li",
      { class: "ha-change" },
      textElement("strong", t("ha_changes.revision", { revision: change.revision, time })),
    );
    const lines = el("ul", {});
    for (const entry of change.items) {
      const area = entry.areaId === undefined ? "" : roomName(state, entry.areaId);
      const key =
        entry.kind === "child_lock_setting" && entry.areaId === undefined
          ? "ha_changes.item.child_lock_setting.house"
          : (`ha_changes.item.${entry.kind}` as const);
      lines.append(
        textElement(
          "li",
          t(key, {
            area,
            entity: entry.entityId ?? "",
            setting: entry.setting ?? "",
            value: entry.value ?? "",
            schedule: entry.scheduleId === undefined ? "" : scheduleName(state, entry.scheduleId),
          }),
        ),
      );
    }
    item.append(lines);
    list.append(item);
  }
  section.append(list);
  return section;
}

export function renderOtherValves(state: StateView, t: Translate): HTMLElement {
  const section = el("section", { class: "others" });
  section.append(textElement("h2", t("others.title")));
  const others = state.valves.filter((valve) => valve.roomId === undefined);
  if (others.length === 0) {
    section.append(textElement("p", t("others.none")));
    return section;
  }
  section.append(
    textElement("p", t(state.house === "live" ? "others.hint" : "others.hint_without_ha")),
  );
  const entries = new Map(state.unassigned.map((entry) => [entry.valveId, entry]));
  const list = el("ul", { class: "valves" });
  for (const valve of others) {
    const row = renderValveRow(valve, t);
    const entry = entries.get(valve.valveId);
    if (entry?.reason !== undefined) {
      row.append(
        textElement("p", codeText(t, "unassigned.reason", entry.reason), { class: "reason" }),
      );
    }
    if (entry !== undefined) row.append(renderReported(entry, t));
    list.append(row);
  }
  section.append(list);
  return section;
}

/** What a code in a problem's data stands for: its text where it has one. */
const PROBLEM_CODE_PARAMS: Readonly<Record<string, string>> = {
  setting: "group",
  reason: "reason",
  transport: "link",
  store: "store",
  op: "label_op",
  error: "label_error",
};

/** The `reason` of these problems has its own texts; any other reason is a link's. */
const PROBLEM_REASON_PREFIX: Readonly<Record<string, string>> = {
  sensor_label_unused: "problem.sensor_label_unused",
  contact_label_unused: "problem.contact_label_unused",
  valve_pending: "pending.reason",
  rooms_frozen: "frozen_reason",
};

/** The text of the problem's kind, or of the case of it that its data names. */
function problemKey({ kind, data }: ProblemView): string {
  if (kind === "zone_missing" && data.zone === "near_home") return "problem.zone_missing.near_home";
  if (kind === "store_write_failed" && data.store === "state") {
    return `problem.store_write_failed.${data.writes === "held" ? "state_held" : "state"}`;
  }
  return `problem.${kind}`;
}

/** A problem in words, its codes and room id put in words too. */
export function problemText(problem: ProblemView, state: StateView, t: Translate): string {
  const key = problemKey(problem);
  const params: Record<string, string> = { name: problem.name };
  if (problem.kind === "link_down") params.name = codeText(t, "link", problem.subject.id);
  for (const [name, value] of Object.entries(problem.data)) {
    const prefix =
      name === "reason"
        ? (PROBLEM_REASON_PREFIX[problem.kind] ?? "reason")
        : PROBLEM_CODE_PARAMS[name];
    params[name] = prefix === undefined ? value : codeText(t, prefix, value);
  }
  if (problem.data.roomId !== undefined) params.room = roomName(state, problem.data.roomId);
  if (problem.data.entities !== undefined)
    params.entities = problem.data.entities.split(",").join(", ");
  if (problem.data.labels !== undefined) params.labels = problem.data.labels.split(",").join(", ");
  return isTextKey(key) ? t(key, params) : problem.kind;
}

export function renderProblems(state: StateView, t: Translate, offerEmpty = false): HTMLElement {
  const section = el("section", { class: "problems" });
  section.append(textElement("h2", t("problems.title")));
  if (state.problems.length === 0) {
    section.append(textElement("p", t("problems.none")));
  } else {
    const list = el("ul", {});
    for (const problem of state.problems) {
      list.append(
        el(
          "li",
          { class: `problem ${problem.severity}` },
          textElement("strong", `${t(`severity.${problem.severity}`)}: `),
          problemText(problem, state, t),
        ),
      );
    }
    section.append(list);
  }
  if (state.problems.some((problem) => problem.kind === "state_unreadable")) {
    section.append(button(t("room.reset"), "reset-thermostats"));
  }
  if (!state.ledgerReadable) {
    const box = el("div", { class: "originals" });
    if (state.configState === "empty") {
      box.append(textElement("p", t("originals.found", { count: state.originalsCopyRecords })));
    }
    box.append(
      textElement("p", t("originals.copy_records", { count: state.originalsCopyRecords })),
    );
    box.append(button(t("originals.import"), "import"));
    if (offerEmpty) {
      box.append(textElement("p", t("originals.no_copy")));
      box.append(button(t("originals.import_empty"), "import-empty"));
    }
    section.append(box);
  }
  return section;
}

function renderWrite(write: WriteView, t: Translate): HTMLElement {
  const item = el("li", {}, textElement("strong", write.name));
  const list = el("ul", {});
  for (const change of write.settings) {
    list.append(
      textElement(
        "li",
        `${codeText(t, "setting", change.setting)}: ${formatValue(change.from, t)} → ${formatValue(change.to, t)}`,
      ),
    );
  }
  item.append(list);
  return item;
}

function renderPlanPending(pending: readonly PendingView[], t: Translate): HTMLElement {
  const list = el("ul", {});
  for (const entry of pending) {
    list.append(
      el(
        "li",
        {},
        textElement("strong", entry.name),
        textElement("span", ` — ${codeText(t, "pending.reason", entry.reason)}`),
      ),
    );
  }
  return list;
}

export function renderPlan(plan: PlanView, t: Translate): HTMLElement {
  const section = el("section", { class: "plan" });
  section.append(textElement("h3", t("plan.title")));
  section.append(textElement("p", t("plan.revision", { revision: plan.revision })));

  if (plan.joining.length > 0) {
    section.append(textElement("h4", t("plan.joining")));
    const list = el("ul", {});
    for (const joining of plan.joining) {
      const item = el("li", {}, textElement("strong", joining.name));
      const lines = el("ul", {});
      for (const original of joining.originals) {
        if (joining.unreadable.includes(original.setting)) continue;
        lines.append(
          textElement(
            "li",
            t("plan.original", {
              setting: codeText(t, "setting", original.setting),
              value: formatValue(original.value, t),
              evidence: codeText(t, "evidence", original.evidence),
            }),
          ),
        );
      }
      for (const setting of joining.unreadable) {
        lines.append(
          textElement("li", t("plan.unreadable", { setting: codeText(t, "setting", setting) })),
        );
      }
      item.append(lines);
      list.append(item);
    }
    section.append(list);
  }

  if (plan.pending.length > 0) {
    section.append(textElement("h4", t("plan.pending")));
    section.append(renderPlanPending(plan.pending, t));
  }

  section.append(textElement("h4", t("plan.writes")));
  if (plan.writes.length === 0) {
    section.append(textElement("p", t("plan.nothing")));
  } else {
    const list = el("ul", {});
    for (const write of plan.writes) list.append(renderWrite(write, t));
    section.append(list);
  }
  section.append(textElement("p", plan.held ? t("plan.held") : t("plan.not_held")));
  return section;
}

/** Text params from an error's data: only texts and numbers, a list as its items. */
function errorParams(
  data: Readonly<Record<string, unknown>>,
  t: Translate,
): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(data)) {
    const prefix = name === "transport" ? "link" : name === "reason" ? "reason" : undefined;
    const part = (item: string): string =>
      prefix === undefined ? item : codeText(t, prefix, item);
    if (typeof value === "string") {
      params[name] =
        name === "settings"
          ? value
              .split(",")
              .map((s) => codeText(t, "setting", s))
              .join(", ")
          : part(value);
    } else if (typeof value === "number") {
      params[name] = value;
    } else if (typeof value === "boolean") {
      params[name] = String(value);
    }
  }
  return params;
}

function issueLines(error: ApiError): readonly string[] {
  const issues = error.data.issues;
  if (!Array.isArray(issues)) return [];
  return issues.map((issue: unknown) => {
    const fields =
      typeof issue === "object" && issue !== null ? (issue as Record<string, unknown>) : {};
    const field = (name: string): string => {
      const value = fields[name];
      return typeof value === "string" ? value : "";
    };
    return `${field("path")}: ${field("code")} — ${field("message")}`;
  });
}

/**
 * An error's text key: `error.<code>.contact` when the error names a contact and has one, or
 * `error.<code>.<data.code>` when the cause that its data names has one.
 */
function errorKey(error: ApiError): string {
  const key = `error.${error.code}`;
  const { contact, code } = error.data;
  const variant = `${key}.${typeof contact === "string" ? "contact" : String(code)}`;
  return isTextKey(variant) ? variant : key;
}

/** An error in words: its `error.<code>` text with its data, as the classic page shows it. */
export function errorText(error: ApiError, t: Translate): string {
  const httpStatus = /^http_(\d+)$/.exec(error.code)?.[1];
  if (httpStatus !== undefined) return t("error.http", { status: Number(httpStatus) });
  const key = errorKey(error);
  if (isTextKey(key)) return t(key, errorParams(error.data, t));
  return error.message === "" ? error.code : error.message;
}

/** Why an action failed, in words: one that got no answer may still arrive. */
export function actionErrorText(error: ApiError, t: Translate): string {
  const text = errorText(error, t);
  return isUnanswered(error) && mayBeDone(error) ? `${text} ${t("error.may_arrive")}` : text;
}

/** The error in a box, with its config issues; `say`: `actionErrorText` for an action's. */
export function renderError(error: ApiError, t: Translate, say = errorText): HTMLElement {
  const box = el("div", { class: "error", role: "alert" });
  box.append(textElement("p", say(error, t)));
  if (error.code === "config_invalid") {
    const list = el("ul", {});
    for (const line of issueLines(error)) list.append(textElement("li", line));
    box.append(list);
  }
  return box;
}

export function renderEditorControls(
  editor: EditorState,
  state: StateView | undefined,
  busy: boolean,
  t: Translate,
): HTMLElement {
  const controls = el("div", { class: "editor-controls" });
  const preview = button(t("editor.preview"), "preview");
  preview.disabled = busy;
  const apply = button(t("editor.apply"), "apply");
  apply.disabled = busy || !canApply(editor);
  const reload = button(t("editor.reload"), "reload");
  controls.append(preview, apply, reload);

  if (state?.configState === "unreadable") {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = editor.overwrite;
    box.dataset.action = "overwrite";
    controls.append(el("label", {}, box, t("editor.overwrite")));
  }
  if (editor.dirty) controls.append(textElement("p", t("editor.dirty"), { class: "notice" }));
  if (editor.serverChanged) {
    controls.append(textElement("p", t("editor.server_changed"), { class: "notice" }));
  }
  if (editor.appliedRevision !== undefined) {
    controls.append(
      textElement("p", t("editor.applied", { revision: editor.appliedRevision }), {
        class: "notice",
      }),
    );
  }
  return controls;
}

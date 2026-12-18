import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BUCKET,
  SCHEDULE,
  SCHEDULE_SKEW_MS,
  TRVZB_SPEC,
  TRV_ZBT_SPEC,
  WEEKDAYS,
  activeForce,
  configToRaw,
  START_TOKENS,
  GROUPS,
  REFILL_MS,
  absenceCelsius,
  clampTarget,
  confirmedWeek,
  effectivePresets,
  encodeDay,
  entityIdOf,
  findProfile,
  fitted,
  groupOf,
  HEAT_OUTPUT_MIN_PULSE_MS,
  houseModeSetting,
  INITIAL_HEAT_OUTPUT,
  networkTiming,
  noticeId,
  problemId,
  reconcile,
  resolveRooms,
  resolveWeek,
  roomLimits,
  roomVacation,
  roomWeek,
  sensorId,
  vacationSpans,
  vacationWeek,
  weekKey,
} from "../../src/index.ts";
import { SELF_REPORTING_KINDS, noticeScope } from "../../src/notices.ts";
import { DEFAULT_NOTIFICATIONS } from "../../src/model.ts";
import { Z2M_DAY_PAYLOAD, Z2M_KEYS } from "../../src/profiles/sonoff-codec.ts";
import {
  HEAT_NETS,
  HOUR_MS,
  MINUTE_MS,
  SIM_START_MS,
  STEP_MS,
  createSimDriver,
  desiredTexts,
  inSyncValve,
  kindsOf,
  recordedLedger,
  resolvedRooms,
} from "./driver.ts";
import {
  ALT_VACATION_CELSIUS,
  BY_HAND,
  MODELS,
  NOT_KEPT,
  ROOM_NAMES,
  SLOTS,
  TRACKER_REFS,
  VALVE_IDS,
  createRig,
  faultPlan,
  modelConfig,
  modelMembership,
  ownFault,
  quiesce,
  sensorOf,
  weekMissedAfterRelease,
  weeksMissedInRow,
} from "./faults.ts";
import { BUILDER_NOW } from "../builders.ts";
import { factoryWeek, reported } from "./valve.ts";
import type {
  Config,
  Effect,
  ForcedSeason,
  HeatOutputState,
  HeatTiming,
  HouseState,
  Ledger,
  Room,
  RoomStatus,
  Season,
  SeasonStart,
  SettingKey,
  SettingValue,
  Thermostat,
  ThermostatState,
  TickResult,
  ValveMemory,
  ValveRecord,
  Week,
  Weekday,
  World,
} from "../../src/index.ts";
import type {
  Fault,
  FaultPlan,
  Placement,
  Rig,
  RoomName,
  Slot,
  StepInfo,
  Subset,
  TurnMade,
  Variant,
} from "./faults.ts";
import type { SimDriver } from "./driver.ts";
import type { DayTexts, SimValve, ValveTruth } from "./valve.ts";

// What one plan produces -----------------------------------------------------------------------

/** The properties, one id per effect of the skeleton. */
const IDS = [
  "convergence.values",
  "convergence.zbtDays",
  "convergence.releasing",
  "convergence.overlaid",
  "convergence.away",
  "budget.perValve",
  "budget.perGroup",
  "budget.refreshBackoff",
  "budget.pushes",
  "originals.cache",
  "originals.truth",
  "originals.noDays",
  "originals.immutable",
  "release.cache",
  "release.truth",
  "release.noDays",
  "intent.unmanaged",
  "intent.hold",
  "intent.unreadable",
  "intent.firstMessage",
  "intent.zbtGroups",
  "mode.managed",
  "own.schedule",
  "one.matches",
  "keep.value",
  "season.slots",
  "season.writes.held",
  "season.writes.dateChange",
  "house.writes.held",
  "house.writes.arrival",
  "notices.dismissed",
  "notices.delay",
  "notices.restart",
  "notices.push",
] as const;
type Id = (typeof IDS)[number];

type Report = ReadonlyMap<Id, readonly string[]>;

/** The properties of plan 3a's room thermostat (Task 6); the crash-safety property leaves them out. */
const THERMOSTAT_IDS: readonly Id[] = ["own.schedule", "one.matches", "keep.value"];

/**
 * The properties of the notices (plan 4b). The crash-safety property leaves them out: the state
 * that holds a retired entry is saved before the notice effects, so a crash between the two loses
 * the dismissal by design.
 */
const NOTICE_IDS: readonly Id[] = [
  "notices.dismissed",
  "notices.delay",
  "notices.restart",
  "notices.push",
];

/** The brief's waits between refreshes of a valve that is not heard: 2 min, 10 min, 1 h, 6 h. */
const REFRESH_BACKOFF_MIN = [2, 10, 60, 360];
const DAY_WINDOW_MS = 24 * HOUR_MS;
const VALVE_EFFECTS = new Set(["publish", "publishSetpoint", "pushTemperature", "refresh"]);

function valveOf(effect: Effect): string | undefined {
  return VALVE_EFFECTS.has(effect.kind) && "valveId" in effect ? effect.valveId : undefined;
}

function slotOf(valveId: string): Slot {
  return valveId === VALVE_IDS[0] ? 0 : 1;
}

function sameValue(
  a: SettingValue | null | undefined,
  b: SettingValue | null | undefined,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function originalsText(record: ValveRecord): string {
  return JSON.stringify({
    profile: record.profile,
    adoptedAt: record.adoptedAt,
    originals: Object.entries(record.originals).sort(([a], [b]) => (a < b ? -1 : 1)),
  });
}

/** Watches a rig and collects the violations of every property that holds at every moment. */
function observe(rig: Rig, hasSwap: boolean, found: (id: Id, text: string) => void): void {
  const { sim } = rig;
  const spent = new Map<string, number[]>();
  const pushes = new Map<string, { at: number; inc: number }[]>();
  const asks = new Map<string, number[]>();
  const newest = new Map<string, string>();
  let messagesSeen = 0;
  const incSeen = new Map<string, number>();
  const epochs = new Map<string, { inc: number; key: string | undefined; run: number }>();
  const publishes = new Map<string, number[]>();
  const firstSeen = new Map<string, string>();
  const factory = JSON.stringify(factoryWeek("trv_zbt"));

  const incarnation = (valveId: string): number =>
    sim.memoryAppearances().filter((a) => a.valveId === valveId).length;

  rig.onStep((info: StepInfo) => {
    const { world, effects, result } = info;
    const now = sim.now();
    // The memberships the control acted on: after the tick's own joins and releases.
    const reconciled = reconcile(world);
    const kinds = kindsOf({ ...world, stored: reconciled.stored, ledger: reconciled.ledger });
    const held = world.stored?.config.settings.holdWrites === true;
    const unreadable =
      world.configState !== "ok" || world.stored === undefined || world.ledger === undefined;
    const interval = world.stored?.config.settings.externalWriteIntervalMs ?? 5 * 60 * 1000;

    // Which valves got a new memory or were heard since the last step.
    const reset = new Set<string>();
    for (const valveId of VALVE_IDS) {
      const inc = incarnation(valveId);
      if (inc !== (incSeen.get(valveId) ?? 0)) {
        incSeen.set(valveId, inc);
        reset.add(valveId);
      }
    }
    // Heard means the valve spoke: a message with a last_seen newer than every one before. A
    // replay or an echo carries an old one. This does not use the core's own idea of heard. Every
    // message handed over since the last step counts, also one handed over between steps (by a
    // change) whose token a link coming back made the state forget before this step's tick.
    const messages = sim.messages();
    for (const { deviceId, lifeToken } of messages.slice(messagesSeen)) {
      const before = newest.get(deviceId);
      if (lifeToken !== undefined && (before === undefined || lifeToken > before)) {
        newest.set(deviceId, lifeToken);
        reset.add(deviceId);
      }
    }
    messagesSeen = messages.length;
    for (const valveId of reset) asks.set(valveId, []);

    // A group's epoch is one stretch of one desired value in one incarnation of the memory.
    for (const valveId of VALVE_IDS) {
      for (const group of GROUPS) {
        const desiredKey = result.memory.valves.get(valveId)?.groups[group]?.desiredKey;
        const id = `${valveId}|${group}`;
        const inc = incarnation(valveId);
        const epoch = epochs.get(id) ?? { inc, key: undefined, run: 0 };
        if (epoch.inc !== inc) {
          epoch.inc = inc;
          epoch.key = undefined;
          epoch.run++;
        }
        if (desiredKey !== undefined && desiredKey !== epoch.key) {
          epoch.key = desiredKey;
          epoch.run++;
        }
        epochs.set(id, epoch);
      }
    }

    for (const { at, effect } of effects) {
      const valveId = valveOf(effect);
      if (valveId === undefined) continue;
      const tag = `${valveId} ${effect.kind} at ${String(Math.round((at - sim.now() + sim.elapsed()) / 1000))}s`;
      const kind = kinds.get(valveId);
      const binding = sim.valve(valveId).model;

      // intent
      const asked = effect.kind === "refresh" && kind === "pending";
      if (kind !== "managed" && kind !== "releasing" && !asked) {
        found("intent.unmanaged", `${tag}: valve is ${kind ?? "unknown"}`);
      }
      if (effect.kind !== "refresh" && held) found("intent.hold", `${tag} while held`);
      if (unreadable) found("intent.unreadable", `${tag} while a store is unreadable`);
      if (effect.kind !== "refresh" && world.devices.get(valveId)?.state?.messageAt === undefined) {
        found("intent.firstMessage", `${tag} before the first message`);
      }

      // mode and setpoint written only to managed or releasing valves: look at the payload the
      // binding would send
      const payload = payloadOf(sim, valveId, effect);
      const thermostatKeys = [Z2M_KEYS.mode, Z2M_KEYS.setpoint].filter(
        (key) => payload !== undefined && Object.hasOwn(payload, key),
      );
      if (thermostatKeys.length > 0 && kind !== "managed" && kind !== "releasing") {
        found("mode.managed", `${tag} wrote ${thermostatKeys.join(", ")} on the ${binding}`);
      }
      // The group is written whole, mode first (R2); a release restores only what was captured,
      // the setpoint only with a captured heat (R17).
      if (thermostatKeys.length > 0 && kind === "managed" && thermostatKeys[0] !== Z2M_KEYS.mode) {
        found("mode.managed", `${tag} wrote a setpoint without the mode`);
      }
      if (thermostatKeys.length > 0 && kind === "releasing") {
        const originals = world.ledger?.records.get(valveId)?.originals ?? {};
        const restores = (key: string): boolean =>
          key === Z2M_KEYS.mode
            ? originals.system_mode !== undefined && originals.system_mode !== null
            : originals.system_mode === "heat";
        for (const key of thermostatKeys.filter((k) => !restores(k))) {
          found("mode.managed", `${tag} wrote ${key} to a releasing valve that did not capture it`);
        }
      }
      if (effect.kind === "publish" && kind === "releasing") {
        if (Object.keys(effect.values).some((key) => groupOf(key as SettingKey) === "schedule")) {
          found("release.noDays", `${tag} published a day while releasing`);
        }
      }

      // budget: pushes
      if (effect.kind === "pushTemperature") {
        const list = pushes.get(valveId) ?? [];
        const inc = incarnation(valveId);
        const last = list.at(-1);
        const gap = Math.min(interval, 30 * 60 * 1000);
        if (last?.inc === inc && at - last.at < gap) {
          found("budget.pushes", `${tag}: ${String((at - last.at) / 1000)}s after the one before`);
        }
        list.push({ at, inc });
        pushes.set(valveId, list);
        continue;
      }

      // budget: per valve in 24 h
      const times = spent.get(valveId) ?? [];
      times.push(at);
      spent.set(valveId, times);
      const inWindow = times.filter((t) => t > at - DAY_WINDOW_MS).length;
      const created = sim
        .memoryAppearances()
        .filter((a) => a.valveId === valveId && a.at > at - DAY_WINDOW_MS && a.at <= at).length;
      const allowed = BUCKET + 48 + START_TOKENS * created;
      if (inWindow > allowed) {
        found("budget.perValve", `${tag}: ${String(inWindow)} in 24 h, at most ${String(allowed)}`);
      }

      // budget: refresh backoff
      if (effect.kind === "refresh") {
        const list = asks.get(valveId) ?? [];
        const last = list.at(-1);
        if (last !== undefined) {
          const wait = (REFRESH_BACKOFF_MIN[Math.min(list.length, 4) - 1] ?? 0) * MINUTE_MS;
          if (at - last < wait) {
            found(
              "budget.refreshBackoff",
              `${tag}: ask ${String(list.length + 1)} came ${String((at - last) / 1000)}s after the one before`,
            );
          }
        }
        list.push(at);
        asks.set(valveId, list);
      }

      // budget: publishes of one group
      if (effect.kind === "publish") {
        const key = Object.keys(effect.values)[0] as SettingKey | undefined;
        if (key === undefined) continue;
        const group = groupOf(key);
        const id = `${valveId}|${group}`;
        const epoch = epochs.get(id) ?? { inc: 0, key: undefined, run: 0 };
        const epochId = `${id}|${String(epoch.inc)}|${String(epoch.run)}`;
        const list = publishes.get(epochId) ?? [];
        list.push(at);
        publishes.set(epochId, list);
        const n = list.filter((t) => t > at - DAY_WINDOW_MS).length;
        if (n > 7) found("budget.perGroup", `${tag}: ${String(n)} ${group} publishes in 24 h`);
      }
    }

    // originals: a release that finished restored what the ledger recorded
    const saved = effects.flatMap(({ effect }) => (effect.kind === "saveLedger" ? [effect] : []));
    const lastSaved = saved.at(-1);
    if (lastSaved !== undefined && world.ledger !== undefined) {
      for (const [valveId, record] of world.ledger.records) {
        if (lastSaved.ledger.records.has(valveId) || kinds.get(valveId) !== "releasing") continue;
        const slot = slotOf(valveId);
        const cache = decodeCache(sim, valveId);
        const truth = decodeTruth(sim, valveId);
        for (const [key, original] of Object.entries(record.originals)) {
          if (original === null) continue;
          // The setpoint is restored only where the captured mode is heat (R17).
          if (key === "setpoint" && record.originals.system_mode !== "heat") continue;
          if (!sameValue(cache[key as SettingKey], original)) {
            found(
              "release.cache",
              `${valveId} (slot ${String(slot)}) released with ${key} ${JSON.stringify(cache[key as SettingKey])}, recorded ${JSON.stringify(original)}`,
            );
          }
          if (!hasSwap && !sameValue(truth[key as SettingKey], original)) {
            found(
              "release.truth",
              `${valveId} released with ${key} ${JSON.stringify(truth[key as SettingKey])} on the valve, recorded ${JSON.stringify(original)}`,
            );
          }
        }
      }
    }

    // originals: what the ledger holds now
    const ledger: Ledger | undefined = sim.ledger();
    const entries: ValveRecord[] = [
      ...(ledger?.records.values() ?? []),
      ...(ledger?.released.map((r) => r.record) ?? []),
    ];
    for (const record of entries) {
      const key = `${record.valveId}|${String(record.adoptedAt)}`;
      if (Object.keys(record.originals).some((k) => groupOf(k as SettingKey) === "schedule")) {
        found("originals.noDays", `${key} holds a day`);
      }
      const text = originalsText(record);
      const first = firstSeen.get(key);
      if (first === undefined) firstSeen.set(key, text);
      else if (first !== text) found("originals.immutable", `${key} changed`);
      const join = rig.joins.find(
        (j) => j.valveId === record.valveId && j.adoptedAt === record.adoptedAt,
      );
      if (join === undefined) {
        found("originals.cache", `${key} is a record that no join made`);
        continue;
      }
      for (const [k, original] of Object.entries(record.originals)) {
        if (!sameValue(join.cache[k as SettingKey], original)) {
          found(
            "originals.cache",
            `${key}: ${k} is ${JSON.stringify(original)}, the cache held ${JSON.stringify(join.cache[k as SettingKey])}`,
          );
        }
        if (!hasSwap && !sameValue(join.truth[k as SettingKey], original)) {
          found(
            "originals.truth",
            `${key}: ${k} is ${JSON.stringify(original)}, the valve held ${JSON.stringify(join.truth[k as SettingKey])}`,
          );
        }
      }
    }

    // no write reaches groups 1 or 2 of the TRV-ZBT
    const zbt = sim.valve(VALVE_IDS[1]).truth();
    for (const group of [1, 2]) {
      const days = zbt.schedules[group];
      if (JSON.stringify(days) !== factory)
        found("intent.zbtGroups", `group ${String(group)} changed at ${String(now)}`);
    }
  });
}

function payloadOf(
  sim: SimDriver,
  valveId: string,
  effect: Effect,
): Readonly<Record<string, unknown>> | undefined {
  const binding = bindingFor(valveId);
  switch (effect.kind) {
    case "publish":
      return binding.encode(effect.values);
    case "publishSetpoint":
      return binding.encodeSetpoint(effect.celsius);
    case "pushTemperature":
      return binding.encodeTemperature(effect.celsius);
    default:
      return undefined;
  }
}

function bindingFor(valveId: string) {
  const found = findProfile(valveId === VALVE_IDS[0] ? "TRVZB" : "TRV-ZBT", "z2m");
  if (found === undefined) throw new Error("no profile");
  return found.binding;
}

function decodeCache(sim: SimDriver, valveId: string) {
  return bindingFor(valveId).decode(sim.bridge.cache(valveId)).values;
}

function decodeTruth(sim: SimDriver, valveId: string) {
  const valve = sim.valve(valveId);
  return bindingFor(valveId).decode(reportedOf(valve)).values;
}

function reportedOf(valve: SimValve): Record<string, unknown> {
  return reported(valve.model, valve.truth());
}

// Convergence ------------------------------------------------------------------------------------

/**
 * The Away °C a room's valves are held at, as the test reads H11 and D1 over the saved state: the
 * house is in Away, the room's schedule does not ignore it, the room is on its schedule (an override
 * runs exempt, a room that is off is not held), and neither its window nor its season hold holds
 * the valves (`status`, the room's status after the tick). Undefined otherwise. The plans'
 * schedules never ignore Vacation, so Vacation never puts a room in Away here.
 */
function awayCelsius(
  config: Config,
  room: Room,
  state: ThermostatState,
  status: RoomStatus | undefined,
): number | undefined {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  if (state.house.mode !== "away" || schedule === undefined) return undefined;
  if ((state.rooms.get(room.id) ?? SCHEDULE).kind !== "schedule") return undefined;
  if (status?.window?.holdsValves === true || status?.season?.holdsValves === true) {
    return undefined;
  }
  return absenceCelsius(config, room, houseModeSetting(schedule, "away"), "away");
}

/** The config while writes are not held and both stores are readable; undefined otherwise. */
function writableConfig(world: World): Config | undefined {
  const config = world.stored?.config;
  return world.configState !== "ok" ||
    world.ledger === undefined ||
    config?.settings.holdWrites === true
    ? undefined
    : config;
}

function converge(rig: Rig, found: (id: Id, text: string) => void): void {
  const { sim } = rig;
  const world = sim.world();
  const config = writableConfig(world);
  if (config === undefined) return;
  const rooms = resolvedRooms(world);
  const kinds = kindsOf(world);
  const nowMs = world.now.epochMilliseconds;
  const forced = activeForce(world.thermostats?.season.forced, nowMs);
  const state = world.thermostats;
  for (const slot of SLOTS) {
    const valveId = VALVE_IDS[slot];
    const model = MODELS[slot];
    const kind = kinds.get(valveId);
    if (kind === "releasing") found("convergence.releasing", `${valveId} is still releasing`);
    if (kind === "pending") found("convergence.values", `${valveId} is in a room but pending`);
    if (kind !== "managed") continue;
    const room = rooms.find((r) => r.valves.some((v) => v.valveId === valveId));
    if (room === undefined) continue;
    const truth = sim.valve(valveId).truth();
    const wanted = desiredTexts(config, rooms, room.id, model, forced, nowMs, state?.house);
    const days = truth.schedules[model === "trvzb" ? 1 : 3];
    const text = JSON.stringify(days);
    if (text !== JSON.stringify(wanted)) {
      const message = `${valveId} in ${room.id}: days ${text}, wanted ${JSON.stringify(wanted)}`;
      found(model === "trvzb" ? "convergence.values" : "convergence.zbtDays", message);
      found("convergence.overlaid", message);
    }
    if (model === "trv_zbt" && truth.activeGroup !== 3) {
      found("convergence.values", `${valveId}: active group ${String(truth.activeGroup)}`);
    }
    // Every room stays on its schedule in these plans, so its valves end in auto, or, in Away, in
    // heat at the Away °C.
    const status = sim.lastResult()?.rooms.get(room.id);
    const away = state === undefined ? undefined : awayCelsius(config, room, state, status);
    if (away !== undefined) {
      if (truth.mode !== "heat" || truth.setpoint !== away) {
        found(
          "convergence.away",
          `${valveId} in ${room.id}: ${truth.mode} ${String(truth.setpoint)} in Away, wanted heat ${String(away)}`,
        );
      }
    } else if (truth.mode !== "auto") {
      found("mode.managed", `${valveId}: mode ${truth.mode} after quiesce`);
    }
    const hasSensor = room.sensors.some((s) => sensorId(s).length > 0);
    // A valve that is off is not fed, so Heatmaster leaves its source alone.
    if (hasSensor && truth.mode === "off") continue;
    const source = hasSensor ? "remote_temperature" : "local_temperature";
    if (truth.select !== source) {
      found(
        "convergence.values",
        `${valveId} in ${room.id}: source ${truth.select}, wanted ${source}`,
      );
    }
  }
}

// Seasons (plan 3c) ------------------------------------------------------------------------------

/** The schedule group whose days a valve runs: the TRVZB's only one, the TRV-ZBT's group 3. */
function slotsOf(sim: SimDriver, valveId: string): DayTexts | undefined {
  const valve = sim.valve(valveId);
  return valve.truth().schedules[valve.model === "trvzb" ? 1 : 3];
}

/** A start's date as one comparable number: 17 November is 1117. */
function startDay(start: SeasonStart): number {
  return Number(start.from.monthCode.slice(1)) * 100 + start.from.day;
}

/**
 * The test's own reading of S4 and the season dates: the force while it still steers the week
 * (until two minutes after its end) on the dates from the one it was made on that begin before its
 * end; otherwise the season of the latest start on or before the date, or the year's last start.
 */
function seasonOfDate(
  config: Config,
  forced: ForcedSeason | undefined,
  date: Temporal.PlainDate,
  zone: string,
  nowMs: number,
): Season {
  if (forced !== undefined && nowMs < forced.until + SCHEDULE_SKEW_MS) {
    const madeOn = Temporal.Instant.fromEpochMilliseconds(forced.at)
      .toZonedDateTimeISO(zone)
      .toPlainDate();
    const begins = date.toZonedDateTime({ timeZone: zone }).startOfDay().epochMilliseconds;
    if (Temporal.PlainDate.compare(madeOn, date) <= 0 && begins < forced.until) {
      return forced.season;
    }
  }
  const starts = [...config.settings.seasons.starts].sort((a, b) => startDay(a) - startDay(b));
  const today = date.month * 100 + date.day;
  const latest = starts.at(-1);
  if (latest === undefined) throw new Error("no season start");
  return (starts.filter((start) => startDay(start) <= today).at(-1) ?? latest).season;
}

/**
 * The days a valve of the room should hold at `nowMs` by S3, computed apart from the core: slot
 * `d` holds the day of the season in force on the first date, from the date of
 * `nowMs − SCHEDULE_SKEW_MS`, whose weekday is `d`; a season run as `default` or `off` gives the
 * default week's day. The room's vacation under the saved house state (`roomVacation`) is laid
 * over it (`vacationWeek`, H9).
 */
function seasonSlots(
  config: Config,
  room: Room,
  valveId: string,
  forced: ForcedSeason | undefined,
  house: HouseState | undefined,
  nowMs: number,
  zone: string,
): DayTexts {
  const schedule = config.schedules.find((s) => s.id === room.scheduleId);
  if (schedule === undefined) throw new Error(`no schedule ${room.scheduleId}`);
  const anchor = Temporal.Instant.fromEpochMilliseconds(nowMs - SCHEDULE_SKEW_MS)
    .toZonedDateTimeISO(zone)
    .toPlainDate();
  const week = { ...schedule.defaultWeek } as Record<Weekday, Week[Weekday]>;
  for (let i = 0; i < WEEKDAYS.length; i++) {
    const date = anchor.add({ days: i });
    const day = WEEKDAYS[date.dayOfWeek - 1] ?? "mon";
    const season = seasonOfDate(config, forced, date, zone, nowMs);
    const setting = schedule.seasons[season] ?? { kind: season === "summer" ? "off" : "default" };
    week[day] = setting.kind === "week" ? setting.week[day] : schedule.defaultWeek[day];
  }
  const spec = slotOf(valveId) === 0 ? TRVZB_SPEC : TRV_ZBT_SPEC;
  const resolved = resolveWeek(week, effectivePresets(config, room));
  const vacation = roomVacation(config, room, house, nowMs);
  const now = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(zone);
  const overlaid =
    vacation === undefined
      ? resolved
      : vacationWeek(resolved, vacation.spans, vacation.celsius, now);
  const days = fitted(overlaid, spec).days;
  const texts = {} as Record<Weekday, string>;
  for (const day of WEEKDAYS) texts[day] = encodeDay(days[day], spec.slotCount);
  return texts;
}

/**
 * season.slots at this moment: with writes not held and both stores readable, each managed valve
 * in a room holds `seasonSlots`.
 */
function checkSlots(sim: SimDriver, found: (id: Id, text: string) => void): void {
  const world = sim.world();
  const config = writableConfig(world);
  if (config === undefined) return;
  const kinds = kindsOf(world);
  const nowMs = world.now.epochMilliseconds;
  for (const room of resolvedRooms(world)) {
    for (const { valveId } of room.valves) {
      if (kinds.get(valveId) !== "managed") continue;
      const wanted = seasonSlots(
        config,
        room,
        valveId,
        world.thermostats?.season.forced,
        world.thermostats?.house,
        nowMs,
        world.now.timeZoneId,
      );
      const held = slotsOf(sim, valveId);
      if (JSON.stringify(held) !== JSON.stringify(wanted)) {
        const at = world.now.toPlainDateTime().toString();
        found(
          "season.slots",
          `${valveId} in ${room.id} at ${at}: days ${JSON.stringify(held)}, wanted ${JSON.stringify(wanted)}`,
        );
      }
    }
  }
}

/** The day texts a publish carries, by weekday, as the valve's binding sends them. */
function daysWritten(valveId: string, effect: Effect): Partial<Record<Weekday, string>> {
  if (effect.kind !== "publish") return {};
  const payload = bindingFor(valveId).encode(effect.values);
  const days: Partial<Record<Weekday, string>> = {};
  for (const day of WEEKDAYS) {
    const text = payload[Z2M_DAY_PAYLOAD[day]];
    if (typeof text === "string") days[day] = text;
  }
  return days;
}

/**
 * season.writes: in a plan without a fate or compete fault, at every tick, for each valve:
 * - held: no unmarked day write carries a day the valve's slot held just before the tick;
 *   reported under each of `heldIds` (`heldIds(plan)`);
 * - dateChange: when the valve held the room's whole week of the tick before, and the week now
 *   differs from it only because time moved (the same config, saved force and vacation spans,
 *   read at both instants), the tick writes at most one slot to it.
 * A write is marked when its record in the tick's memory says so (a start or a 24 h re-assert).
 */
function watchSeasonWrites(
  rig: Rig,
  heldIds: readonly Id[],
  found: (id: Id, text: string) => void,
): void {
  const { sim } = rig;
  let before = new Map<string, DayTexts | undefined>();
  let previousMs: number | undefined;
  sim.beforeTick(() => {
    before = new Map(VALVE_IDS.map((valveId) => [valveId, slotsOf(sim, valveId)]));
  });
  /** The valve held the room's whole week of `lastMs`, which time alone changed by `nowMs`. */
  const dateAlone = (world: World, valveId: string, lastMs: number): boolean => {
    const nowMs = world.now.epochMilliseconds;
    const reconciled = reconcile(world);
    const config = reconciled.stored?.config;
    const kinds = kindsOf({ ...world, stored: reconciled.stored, ledger: reconciled.ledger });
    const rooms = resolvedRooms({ ...world, stored: reconciled.stored });
    const room = rooms.find((r) => r.valves.some((v) => v.valveId === valveId));
    if (config === undefined || room === undefined || kinds.get(valveId) !== "managed") {
      return false;
    }
    const saved = world.thermostats?.season.forced;
    // The house the tick read, and the one it saved: a change of its spans is no date change.
    const house = world.thermostats?.house;
    const after = sim.thermostats().house;
    if (
      house === undefined ||
      JSON.stringify(vacationSpans(house, nowMs)) !== JSON.stringify(vacationSpans(after, nowMs))
    ) {
      return false;
    }
    const model = MODELS[slotOf(valveId)];
    const was = desiredTexts(
      config,
      rooms,
      room.id,
      model,
      activeForce(saved, lastMs),
      lastMs,
      house,
    );
    const now = desiredTexts(
      config,
      rooms,
      room.id,
      model,
      activeForce(saved, nowMs),
      nowMs,
      house,
    );
    const held = JSON.stringify(before.get(valveId));
    return JSON.stringify(was) !== JSON.stringify(now) && held === JSON.stringify(was);
  };
  rig.onStep(({ world, effects, result }) => {
    const lastMs = previousMs;
    previousMs = world.now.epochMilliseconds;
    for (const valveId of VALVE_IDS) {
      const held = before.get(valveId);
      const records = result.memory.valves.get(valveId)?.groups.schedule?.writes ?? [];
      const tag = `${valveId} at ${world.now.toPlainDateTime().toString()}`;
      let slots = 0;
      for (const { at, effect } of effects) {
        if (valveOf(effect) !== valveId || records.some((r) => r.at === at && r.marked)) continue;
        const written = daysWritten(valveId, effect);
        slots += Object.keys(written).length;
        for (const [day, text] of Object.entries(written)) {
          if (held?.[day as Weekday] === text) {
            for (const id of heldIds) found(id, `${tag}: wrote ${day} ${text}, which it held`);
          }
        }
      }
      if (slots > 1 && lastMs !== undefined && dateAlone(world, valveId, lastMs)) {
        found("season.writes.dateChange", `${tag}: ${String(slots)} slots for a date change`);
      }
    }
  });
}

// The room thermostat (plan 3a, Task 6) --------------------------------------------------------

/** The resolved room that holds the valve while it is managed, with its world. */
function managedRoom(
  sim: SimDriver,
  valveId: string,
): Readonly<{ room: Room; world: World }> | undefined {
  const world = sim.world();
  if (kindsOf(world).get(valveId) !== "managed" || world.stored === undefined) return undefined;
  const room = resolvedRooms(world).find((r) => r.valves.some((v) => v.valveId === valveId));
  const nowMs = world.now.epochMilliseconds;
  const forced = activeForce(world.thermostats?.season.forced, nowMs);
  const config = world.stored.config;
  const week =
    room === undefined
      ? undefined
      : roomWeek(
          config,
          room,
          forced,
          roomVacation(config, room, world.thermostats?.house, nowMs),
          world.now,
        );
  if (room === undefined || week === undefined) return undefined;
  return { room, world };
}

/** The room's saved thermostat. */
function thermostatOf(sim: SimDriver, roomId: string): Thermostat {
  return sim.thermostats().rooms.get(roomId) ?? SCHEDULE;
}

/** Equal in kind and target: what a person's change sets (R5). */
function sameState(a: Thermostat, b: Thermostat): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "override" || (b.kind === "override" && a.target === b.target);
}

function describeState(t: Thermostat): string {
  return t.kind === "override" ? `override ${String(t.target)}` : t.kind;
}

/**
 * What the room's thermostat becomes after a turn that left the valve showing `truth`, or
 * undefined where a known limit of the spec leaves it unseen: a TRV-ZBT on its schedule turned to
 * a value of its week, or while its desired week is not confirmed on it, or a valve turned to the
 * Away hold's own `heat` at the Away °C in a room the hold holds (`awayCelsius`). A TRV-ZBT put in `auto`
 * from another mode while the room is not on its schedule takes the room back to it, as
 * `personThermostat` does.
 */
function expectedAfter(sim: SimDriver, turn: TurnMade): Thermostat | undefined {
  const valveId = VALVE_IDS[turn.valve];
  const placed = managedRoom(sim, valveId);
  if (placed === undefined) return undefined;
  const { room, world } = placed;
  const config = world.stored?.config;
  const view = world.devices.get(valveId);
  const nowMs = world.now.epochMilliseconds;
  const forced = activeForce(world.thermostats?.season.forced, nowMs);
  const vacation =
    config === undefined ? undefined : roomVacation(config, room, world.thermostats?.house, nowMs);
  const week =
    config === undefined ? undefined : roomWeek(config, room, forced, vacation, world.now);
  if (week === undefined || view?.spec === undefined) return undefined;
  const specs = room.valves.flatMap(({ valveId: id }) => {
    const spec = kindsOf(world).get(id) === "managed" ? world.devices.get(id)?.spec : undefined;
    return spec === undefined ? [] : [spec];
  });
  const limits = roomLimits(specs);
  if (limits === undefined) return undefined;
  // A valve being taken over (moved, joined, managed again) is not judged (R3).
  const expectation = world.thermostats?.valves.get(valveId);
  if (expectation?.roomId !== room.id || expectation.confirmed === undefined) return undefined;
  const { truth } = turn;
  const origin = { source: "valve", valveId } as const;
  if (truth.mode === "off") {
    return { kind: "off", rule: "manual", endsAt: undefined, origin, since: 0 };
  }
  const current = thermostatOf(sim, room.id);
  const state = world.thermostats;
  const status = sim.lastResult()?.rooms.get(room.id);
  const away =
    config === undefined || state === undefined
      ? undefined
      : awayCelsius(config, room, state, status);
  if (truth.mode === "heat" && truth.setpoint === away) return undefined;
  if (
    truth.mode === "auto" &&
    current.kind !== "schedule" &&
    expectation.confirmed.mode !== "auto"
  ) {
    return SCHEDULE;
  }
  if (truth.mode === "auto" && turn.valve === 1 && current.kind === "schedule") {
    const days = fitted(week, view.spec).days;
    const values = WEEKDAYS.flatMap((day) => days[day].map((p) => p.temperature));
    const vm = world.memory.valves.get(valveId);
    const confirmed = vm === undefined ? undefined : confirmedWeek(view.spec, vm, view.state, days);
    const saved = world.thermostats?.valves.get(valveId);
    const kept = saved?.roomId === room.id && saved.week?.key === weekKey(days);
    const otherGroup =
      view.state?.values.active_group !== undefined && view.state.values.active_group !== 3;
    const known = confirmed !== undefined || (kept && !otherGroup);
    if (values.includes(truth.setpoint) || !known) return undefined;
  }
  return {
    kind: "override",
    target: clampTarget(truth.setpoint, limits),
    preset: undefined,
    rule: "manual",
    endsAt: undefined,
    origin,
    since: 0,
  };
}

/**
 * Watches the plan for P-own and P-keep until `stop`:
 * - P-own: in a plan with nothing done by hand at a valve, no competing writer and no battery
 *   swap, every room stays on its schedule, until a valve moves rooms while a thermostat write to
 *   it is in flight (`writeMovedInFlight`, a late write's known limit). A lost TRV-ZBT week is no
 *   longer left out: its days are read back (plan 3c), so a week that did not land is asked for
 *   and written again, never confirmed from Zigbee2MQTT's echo.
 * - P-keep: in a plan with one turn and, after it, only faults P-own covers and no change of
 *   rooms or stores, the room's thermostat holds what the turn left until it ends, and it is adopted
 *   unless the valve stopped showing it before Heatmaster heard it.
 */
function watchThermostats(
  rig: Rig,
  plan: FaultPlan,
  found: (id: Id, text: string) => void,
): Readonly<{ stop: () => void }> {
  const { sim } = rig;
  const own = plan.steps.every(ownFault);
  const turnAt = plan.steps.findIndex((s) => BY_HAND.has(s.k));
  const keep =
    turnAt >= 0 &&
    plan.steps.filter((s) => BY_HAND.has(s.k)).length === 1 &&
    plan.steps.slice(turnAt + 1).every((s) => ownFault(s) && !NOT_KEPT.has(s.k));
  let watching = true;
  let target: Readonly<{ roomId: string; state: Thermostat }> | undefined;
  let settled: Readonly<{ endsAt: number | undefined }> | undefined;
  const elapsed = (): string => `${String(Math.round(sim.elapsed() / 1000))}s`;
  rig.onStep(() => {
    if (!watching) return;
    // A thermostat write in flight across a room move (`writeMovedInFlight`): the room thermostat's
    // known limit, a Heatmaster write that lands late may be taken for a person's change.
    if (own && !rig.writeMovedInFlight()) {
      for (const [roomId, t] of sim.thermostats().rooms) {
        found("own.schedule", `${roomId} is ${describeState(t)} at ${elapsed()}`);
      }
    }
    const turn = rig.turns[0];
    if (!keep || turn === undefined) return;
    if (target === undefined && settled === undefined) {
      const state = expectedAfter(sim, turn);
      const placed = managedRoom(sim, VALVE_IDS[turn.valve]);
      // A turn the spec's known limits leave unseen, or on a valve in no room, holds nothing.
      if (state === undefined || placed === undefined) {
        settled = { endsAt: 0 };
        return;
      }
      target = { roomId: placed.room.id, state };
    }
    if (target === undefined) return;
    // A move made before the turn can take effect after it, once Home Assistant is back: the
    // room then holds nothing more (a change of rooms, which P-keep leaves out).
    if (managedRoom(sim, VALVE_IDS[turn.valve])?.room.id !== target.roomId) {
      target = undefined;
      return;
    }
    const now = thermostatOf(sim, target.roomId);
    if (sameState(now, target.state)) {
      settled = { endsAt: now.kind === "schedule" ? undefined : now.endsAt };
      return;
    }
    const over = settled?.endsAt !== undefined && sim.now() >= settled.endsAt;
    if (settled !== undefined && !over) {
      found(
        "keep.value",
        `${target.roomId} is ${describeState(now)} at ${elapsed()}, the turn left ${describeState(target.state)}`,
      );
    }
    if (over) target = undefined;
  });
  return {
    stop: () => {
      watching = false;
      // Unseen is a failure only while the valve still shows what the turn left: a TRV-ZBT in
      // `auto` drops a held value at its next point, which may come before Heatmaster hears it.
      const turn = rig.turns[0];
      const truth = turn === undefined ? undefined : sim.valve(VALVE_IDS[turn.valve]).truth();
      const shown =
        turn !== undefined &&
        truth?.mode === turn.truth.mode &&
        truth.setpoint === turn.truth.setpoint;
      if (target !== undefined && settled === undefined && shown) {
        found("keep.value", `${target.roomId} never took ${describeState(target.state)}`);
      }
    },
  };
}

/**
 * P-one: once quiesced and idle long enough for the tokens to refill, a knob is turned; with
 * links up and no fault from then on, 3 min later every live valve of the room shows what the
 * room's thermostat wants of it: `heat` at an override's target, `off`, or `auto` on its schedule,
 * which in Away is `heat` at the Away °C (`awayCelsius`).
 */
function oneTurn(
  rig: Rig,
  slot: Slot,
  clicks: number,
  found: (id: Id, text: string) => void,
  idle: () => void = () => undefined,
): void {
  const { sim } = rig;
  const valveId = VALVE_IDS[slot];
  rig.advance(3 * HOUR_MS, MINUTE_MS);
  idle();
  const placed = managedRoom(sim, valveId);
  // As for convergence: writes must not be held and both stores readable.
  const { configState, stored } = sim.config();
  const writable =
    configState === "ok" &&
    stored?.config.settings.holdWrites === false &&
    sim.ledger() !== undefined;
  if (placed === undefined || !writable || !sim.valve(valveId).isAwake()) return;
  sim.valve(valveId).knob(clicks, sim.now());
  rig.advance(3 * MINUTE_MS, 5 * 1000);
  const t = thermostatOf(sim, placed.room.id);
  const world = sim.world();
  const kinds = kindsOf(world);
  const config = world.stored?.config;
  const status = sim.lastResult()?.rooms.get(placed.room.id);
  const away =
    config === undefined || world.thermostats === undefined
      ? undefined
      : awayCelsius(config, placed.room, world.thermostats, status);
  for (const { valveId: id } of placed.room.valves) {
    if (kinds.get(id) !== "managed" || !sim.valve(id).isAwake()) continue;
    const truth = sim.valve(id).truth();
    const ok =
      t.kind === "override"
        ? truth.mode === "heat" && truth.setpoint === t.target
        : away !== undefined
          ? truth.mode === "heat" && truth.setpoint === away
          : truth.mode === (t.kind === "off" ? "off" : "auto");
    if (!ok) {
      found(
        "one.matches",
        `${id} shows ${truth.mode} ${String(truth.setpoint)} 3 min after ${String(clicks)} clicks on ${valveId}; the room is ${describeState(t)}`,
      );
    }
  }
}

// House modes (plan 3d) ---------------------------------------------------------------------------

/** Kinds of fault that change the house's presence, its forced mode or its planned vacation. */
const HOUSE_FAULTS: ReadonlySet<Fault["k"]> = new Set(["presence", "house", "vacation"]);
/** Faults that leave an arrival's check standing: a wait, a tracker, a room sensor. */
const QUIET_FAULTS: ReadonlySet<Fault["k"]> = new Set(["wait", "presence", "sensor"]);

/** How long until the valve holds `n` tokens (pacing), from its memory at `nowMs`. */
function tokenWait(vm: ValveMemory | undefined, n: number, nowMs: number): number {
  if (vm === undefined) return 0;
  const level = Math.min(
    BUCKET * REFILL_MS,
    Math.round(vm.tokens * REFILL_MS) + Math.max(0, nowMs - vm.tokensAt),
  );
  return Math.max(0, n * REFILL_MS - level);
}

/** A valve the Away hold held when the house's occupants arrived, and when it must show it. */
type ArrivalCheck = Readonly<{ valveId: string; roomId: string; at: number; dueAt: number }>;

/**
 * house.writes.arrival: in a plan without a fate or compete fault, when an arrival ends Away (the
 * house goes from `away` to `home` by presence, on a verdict by trackers), every managed valve the Away hold
 * held the tick before shows what its room's thermostat wants within one tick plus pacing: `heat`
 * at an override's target, `off`, or `auto` at a value of today's desired day. Pacing allows a
 * second tick and the wait for a second token, as a day write of the valve's own may take the
 * arrival's tick (one group per valve per tick, the schedule first). A check is dropped when,
 * before it is due, a fault other than a wait, a tracker or a sensor comes, the `z2m` link is down,
 * the valve sleeps, writes are held, a store is unreadable, the valve leaves the room, or the house
 * leaves Home; and when a window, a season hold or a house hold holds the room when it is due.
 */
function watchArrivals(rig: Rig, found: (id: Id, text: string) => void): void {
  const { sim } = rig;
  let previous: Readonly<{ result: TickResult; world: World }> | undefined;
  let checks: ArrivalCheck[] = [];
  rig.onStep(({ world, result }) => {
    const nowMs = world.now.epochMilliseconds;
    const before = previous;
    previous = { result, world };
    const arrived =
      before?.result.house?.mode === "away" &&
      result.house?.mode === "home" &&
      result.house.reason === "presence" &&
      result.house.verdict.reason === "trackers";
    // Most steps have nothing to check: skip the rooms and memberships they would cost.
    if (!arrived && checks.length === 0) return;
    const config = world.stored?.config;
    if (arrived) {
      for (const room of resolvedRooms(before.world)) {
        if (before.result.rooms.get(room.id)?.house?.holdsValves !== true) continue;
        for (const { valveId } of room.valves) {
          const vm = world.memory.valves.get(valveId);
          const dueAt = nowMs + 2 * STEP_MS + tokenWait(vm, 2, nowMs);
          checks.push({ valveId, roomId: room.id, at: nowMs, dueAt });
        }
      }
    }
    const kinds = kindsOf(world);
    const rooms = resolvedRooms(world);
    const disturbed = (check: ArrivalCheck): boolean =>
      rig.applied.some((a) => a.at >= check.at && !QUIET_FAULTS.has(a.fault.k)) ||
      world.links.z2m === false ||
      !sim.valve(check.valveId).isAwake() ||
      config === undefined ||
      config.settings.holdWrites ||
      world.configState !== "ok" ||
      world.ledger === undefined ||
      result.house?.mode !== "home" ||
      kinds.get(check.valveId) !== "managed" ||
      rooms.find((r) => r.id === check.roomId)?.valves.some((v) => v.valveId === check.valveId) !==
        true;
    checks = checks.filter((check) => !disturbed(check));
    const due = checks.filter((check) => nowMs >= check.dueAt);
    checks = checks.filter((check) => nowMs < check.dueAt);
    for (const check of due) {
      const status = result.rooms.get(check.roomId);
      const room = rooms.find((r) => r.id === check.roomId);
      if (
        config === undefined ||
        room === undefined ||
        status?.window?.holdsValves === true ||
        status?.season?.holdsValves === true ||
        status?.house !== undefined
      ) {
        continue;
      }
      const t = thermostatOf(sim, check.roomId);
      const truth = sim.valve(check.valveId).truth();
      let ok: boolean;
      if (t.kind === "override") ok = truth.mode === "heat" && truth.setpoint === t.target;
      else if (t.kind === "off") ok = truth.mode === "off";
      else {
        const forced = activeForce(world.thermostats?.season.forced, nowMs);
        const vacation = roomVacation(config, room, world.thermostats?.house, nowMs);
        const week = roomWeek(config, room, forced, vacation, world.now);
        const spec = slotOf(check.valveId) === 0 ? TRVZB_SPEC : TRV_ZBT_SPEC;
        const today =
          week === undefined
            ? []
            : fitted(week, spec).days[WEEKDAYS[world.now.dayOfWeek - 1] ?? "mon"].map(
                (p) => p.temperature,
              );
        ok = truth.mode === "auto" && today.includes(truth.setpoint);
      }
      if (!ok) {
        found(
          "house.writes.arrival",
          `${check.valveId} in ${check.roomId}: ${truth.mode} ${String(truth.setpoint)} at ${world.now.toPlainDateTime().toString()}, ${String((nowMs - check.at) / 1000)}s after the arrival; the room is ${describeState(t)}`,
        );
      }
    }
  });
}

// Child lock (plan 3e) ----------------------------------------------------------------------------

/** The lock properties: they check the lock alone, over plans of their own (`lock` subset). */
type LockId =
  | "lock.always"
  | "lock.whenAway"
  | "lock.off.writes"
  | "lock.off.shows"
  | "lock.released"
  | "lock.noPolicy";

/** A valve shows the lock its room wants this soon after the house's mode changed. */
const LOCK_FOLLOWS_MS = 2 * MINUTE_MS;

/** The child locks among the effects: the valve each was published to, and its value. */
function lockWrites(
  effects: StepInfo["effects"],
): readonly Readonly<{ valveId: string; value: SettingValue }>[] {
  return effects.flatMap(({ effect }) =>
    effect.kind === "publish" && effect.values.child_lock !== undefined
      ? [{ valveId: effect.valveId, value: effect.values.child_lock }]
      : [],
  );
}

/**
 * After quiesce, with the rooms' policies of `modelConfig`'s `childLocks`: the valves of `a`
 * (`always`) are locked, and those of `b` (`when_away`) are locked while the house is in Away or
 * Vacation, else unlocked.
 */
function convergeLocks(sim: SimDriver, found: (id: LockId, text: string) => void): void {
  const world = sim.world();
  if (writableConfig(world) === undefined) return;
  const kinds = kindsOf(world);
  const mode = world.thermostats?.house.mode;
  for (const room of resolvedRooms(world)) {
    for (const { valveId } of room.valves) {
      if (kinds.get(valveId) !== "managed") continue;
      const lock = sim.valve(valveId).truth().childLock;
      if (room.id === "a" && lock !== "LOCK") found("lock.always", `${valveId} shows ${lock}`);
      if (room.id !== "b") continue;
      if (lock !== (mode === "home" ? "UNLOCK" : "LOCK")) {
        found("lock.whenAway", `${valveId} shows ${lock} while the house is ${String(mode)}`);
      }
    }
  }
}

/**
 * Takes every room out of management: each managed valve whose record holds a lock original is
 * released and ends with it.
 */
function releaseLocks(rig: Rig, found: (id: LockId, text: string) => void): void {
  const { sim } = rig;
  const world = sim.world();
  if (writableConfig(world) === undefined) return;
  const kinds = kindsOf(world);
  const originals = VALVE_IDS.flatMap((valveId) => {
    const original = world.ledger?.records.get(valveId)?.originals.child_lock;
    if (kinds.get(valveId) !== "managed" || original === undefined) return [];
    return [{ valveId, lock: original === "locked" ? "LOCK" : "UNLOCK" }];
  });
  sim.setMembership({ rooms: new Map(), ignored: ROOM_NAMES });
  rig.advance(3 * HOUR_MS, MINUTE_MS);
  for (const { valveId, lock } of originals) {
    const shown = sim.valve(valveId).truth().childLock;
    if (sim.ledger()?.records.has(valveId) !== false) {
      found("lock.released", `${valveId} is not released`);
    } else if (shown !== lock) {
      found("lock.released", `${valveId} shows ${shown}, its original is ${lock}`);
    }
  }
}

/**
 * While a valve is in room `c`, whose policy is `off`: no `child_lock` is published to it, and it
 * keeps the lock it held when it entered, until an unlock fault unlocks it. A request sent to the
 * valve before it entered (queued in a sleeping valve, or running late) may still change its lock.
 */
function watchOffRoom(rig: Rig, found: (id: LockId, text: string) => void): void {
  const { sim } = rig;
  type Shown = Readonly<{ lock: ValveTruth["childLock"]; inFlight: boolean }>;
  const shownBy = (valveId: string): Shown => {
    const valve = sim.valve(valveId);
    return { lock: valve.truth().childLock, inFlight: valve.queued() > 0 };
  };
  /** Before the tick, so that a write of the tick that a valve enters in counts. */
  const beforeTick = new Map<string, Shown>();
  sim.beforeTick(() => {
    for (const valveId of VALVE_IDS) beforeTick.set(valveId, shownBy(valveId));
  });
  const inside = new Map<string, Shown & Readonly<{ since: number }>>();
  rig.onStep(({ world, effects }) => {
    const off = resolvedRooms(world).find((room) => room.id === "c");
    for (const valveId of VALVE_IDS) {
      if (off?.valves.some((v) => v.valveId === valveId) !== true) {
        inside.delete(valveId);
        continue;
      }
      const at = `${String(sim.elapsed() / 1000)}s`;
      for (const write of lockWrites(effects).filter((w) => w.valveId === valveId)) {
        found("lock.off.writes", `${valveId} was sent ${JSON.stringify(write.value)} at ${at}`);
      }
      const now = shownBy(valveId);
      const { since, lock, inFlight } = inside.get(valveId) ?? {
        ...(beforeTick.get(valveId) ?? now),
        since: sim.now(),
      };
      inside.set(valveId, { since, lock: now.lock, inFlight: inFlight && now.inFlight });
      if (inFlight || now.lock === lock) continue;
      const unlocked = rig.applied.some(
        ({ at: appliedAt, fault }) =>
          fault.k === "unlock" && VALVE_IDS[fault.valve] === valveId && appliedAt >= since,
      );
      if (now.lock !== "UNLOCK" || !unlocked) {
        found("lock.off.shows", `${valveId} went from ${lock} to ${now.lock} at ${at}`);
      }
    }
  });
}

/** Runs a plan over `modelConfig` with the `childLocks` policies, quiesces, then releases. */
function runLocks(plan: FaultPlan): ReadonlyMap<LockId, readonly string[]> {
  const { found, add } = findings<LockId>();
  const rig = createRig(plan.initial, { childLocks: "always" });
  watchOffRoom(rig, add);
  let mode = rig.sim.thermostats().house.mode;
  let modeSince = rig.sim.now();
  rig.onStep(() => {
    const next = rig.sim.thermostats().house.mode;
    if (next !== mode) modeSince = rig.sim.now();
    mode = next;
  });
  rig.run(plan);
  quiesce(rig.sim);
  // A mode that changed right at the end has had no tick to be followed in yet.
  while (rig.sim.now() - modeSince < LOCK_FOLLOWS_MS) rig.step(STEP_MS);
  convergeLocks(rig.sim, add);
  releaseLocks(rig, add);
  return found;
}

/** Runs a plan over `modelConfig`'s default, which sets no policy, then quiesces. */
function runWithoutPolicy(plan: FaultPlan): ReadonlyMap<LockId, readonly string[]> {
  const { found, add } = findings<LockId>();
  const rig = createRig(plan.initial);
  rig.onStep(({ effects }) => {
    for (const { valveId, value } of lockWrites(effects)) {
      const at = `${String(rig.sim.elapsed() / 1000)}s`;
      add("lock.noPolicy", `${valveId} was sent ${JSON.stringify(value)} at ${at}`);
    }
  });
  rig.run(plan);
  quiesce(rig.sim);
  return found;
}

// Heat networks (plan 4a) ---------------------------------------------------------------------------

/** The heat properties: they check the networks and their outputs, over plans of their own (`heat` subset). */
type HeatId =
  | "heat.times.minOn"
  | "heat.times.minOff"
  | "heat.times.maxOn"
  | "heat.commands.armed"
  | "heat.commands.waterSupply"
  | "heat.commands.network"
  | "heat.following"
  | "heat.frost.calls"
  | "heat.frost.want";

/** The entity no test may ever switch (spec, anti-goals). */
const WATER_SUPPLY = "switch.valve_water_supply";

/** Each configured network's timings in a world whose config is readable; undefined otherwise. */
function heatTimings(world: World): ReadonlyMap<string, HeatTiming> | undefined {
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  if (config === undefined) return undefined;
  return new Map(
    config.heatNetworks.map((network) => [
      network.id,
      networkTiming(network, config.settings.heatOutput),
    ]),
  );
}

/**
 * An on span the ticks decided: on since `since`, last seen on at `lastTick`; `watched` while every
 * tick since `since` stepped its network.
 */
interface OnSpan {
  since: number;
  lastTick: number;
  watched: boolean;
}

/**
 * The minimum times, per network. Over the saved states (`thermostats().heatOutputs`, after every
 * step): an on→off that is not a `max_on` pulse comes at least `min_on` after the on, and an off→on
 * at least `min_off` after the off, and at least the pulse after a pulse. Over the states the ticks
 * decide (`TickResult.heat`): an on span that every tick stepped the network through ends within
 * `max_on` plus the step that ended it. A tick that cannot step the network (the config or the
 * state unreadable, the network deleted) cannot end a span, so such a span is not judged. A saved
 * state that disappears (its network deleted) is forgotten.
 */
function watchHeatTimes(rig: Rig, found: (id: HeatId, text: string) => void): void {
  const { sim } = rig;
  const saved = new Map<string, HeatOutputState>();
  /** When each network's last saved pulse began. */
  const pulses = new Map<string, number>();
  const spans = new Map<string, OnSpan>();
  let timings: ReadonlyMap<string, HeatTiming> = new Map();
  rig.onStep(({ world, result }) => {
    timings = heatTimings(world) ?? timings;
    const nowMs = world.now.epochMilliseconds;
    const at = `${String(sim.elapsed() / 1000)}s`;
    const states = sim.thermostats().heatOutputs;
    for (const id of [...saved.keys()]) if (!states.has(id)) saved.delete(id);
    for (const [id, next] of states) {
      const before = saved.get(id);
      saved.set(id, next);
      if (next.pulse && !next.on) pulses.set(id, next.since);
      const timing = timings.get(id);
      if (before === undefined || timing === undefined || before.since === next.since) continue;
      const span = next.since - before.since;
      if (before.on && !next.on && !next.pulse && span < timing.minOnMs) {
        found("heat.times.minOn", `${id} went off at ${at} after ${String(span / 1000)}s on`);
      }
      if (!before.on && next.on) {
        const pulse = pulses.get(id) === before.since;
        const least = pulse ? Math.max(timing.minOffMs, HEAT_OUTPUT_MIN_PULSE_MS) : timing.minOffMs;
        if (span < least) {
          found(
            "heat.times.minOff",
            `${id} went on at ${at} after ${String(span / 1000)}s off${pulse ? " (a pulse)" : ""}`,
          );
        }
      }
    }
    const decided = new Map((result.heat ?? []).map((status) => [status.networkId, status]));
    for (const [id, span] of spans) if (!decided.has(id)) span.watched = false;
    for (const [id, status] of decided) {
      const span = spans.get(id);
      if (status.on && span?.since === status.since) {
        span.lastTick = nowMs;
        continue;
      }
      if (span !== undefined) {
        spans.delete(id);
        const length = nowMs - span.since;
        const maxOnMs = timings.get(id)?.maxOnMs;
        if (span.watched && maxOnMs !== undefined && length > maxOnMs + (nowMs - span.lastTick)) {
          found("heat.times.maxOn", `${id} was on ${String(length / 1000)}s until ${at}`);
        }
      }
      if (status.on) spans.set(id, { since: status.since, lastTick: nowMs, watched: true });
    }
  });
}

/**
 * Every `setHeatOutput` a tick decides: its world has the network, armed, writes not held, the
 * `ha` link up and the state file readable; it never names the water supply; and it names an
 * output of its own network. `stop` also reports one that went out outside a tick.
 */
function watchHeatCommands(
  rig: Rig,
  found: (id: HeatId, text: string) => void,
): Readonly<{ stop: () => void }> {
  const { sim } = rig;
  let seen = 0;
  rig.onStep(({ world, effects }) => {
    const at = `${String(sim.elapsed() / 1000)}s`;
    const config = world.configState === "ok" ? world.stored?.config : undefined;
    for (const { effect } of effects) {
      if (effect.kind !== "setHeatOutput") continue;
      seen += 1;
      const sent = `${effect.entity} ${effect.on ? "on" : "off"} for ${effect.networkId} at ${at}`;
      const network = config?.heatNetworks.find((n) => n.id === effect.networkId);
      const why = [
        network === undefined ? "the network missing" : undefined,
        network?.armed === false ? "not armed" : undefined,
        config?.settings.holdWrites === true ? "writes held" : undefined,
        world.links.ha !== true ? "the ha link down" : undefined,
        world.thermostats === undefined ? "the state file unreadable" : undefined,
      ].filter((reason) => reason !== undefined);
      if (why.length > 0) found("heat.commands.armed", `${sent} with ${why.join(", ")}`);
      if (effect.entity === WATER_SUPPLY) found("heat.commands.waterSupply", sent);
      const own = network?.outputs.some((output) => entityIdOf(output.entity) === effect.entity);
      if (network !== undefined && own !== true) found("heat.commands.network", sent);
    }
  });
  return {
    stop: () => {
      const all = sim.log().filter(({ effect }) => effect.kind === "setHeatOutput").length;
      if (all !== seen) {
        found("heat.commands.armed", `${String(all - seen)} setHeatOutput went out outside a tick`);
      }
    },
  };
}

/**
 * At every tick that steps the networks, for each network past its hold (its reason is not
 * `start_hold`) with fresh inputs: a planned room whose used sensor reads below the frost floor,
 * with a managed valve in that network (among its live or undecided valves, or among all of them
 * when none is, D30), calls that network for `frost_floor`, and the network wants heat.
 */
function watchFrost(rig: Rig, found: (id: HeatId, text: string) => void): void {
  rig.onStep(({ world, result }) => {
    const config = world.configState === "ok" ? world.stored?.config : undefined;
    if (config === undefined || result.heat === undefined) return;
    const floor = config.settings.frostFloorC;
    const at = `${String(rig.sim.elapsed() / 1000)}s`;
    for (const room of result.rooms.values()) {
      const temperature = room.currentTemperature;
      if (temperature === undefined || temperature >= floor) continue;
      const managed = room.valves.filter(
        (valve) => valve.membership === "managed" && valve.heatNetwork !== undefined,
      );
      const decided = managed.filter((valve) => valve.liveness !== "silent");
      const networks = new Set((decided.length > 0 ? decided : managed).map((v) => v.heatNetwork));
      for (const status of result.heat) {
        const id = status.networkId;
        if (status.stale || status.reason === "start_hold" || !networks.has(id)) continue;
        const where = `${room.roomId} at ${String(temperature)} °C for ${id} at ${at}`;
        const reason = room.heatRequest?.networks.get(id);
        if (reason !== "frost_floor") found("heat.frost.calls", `${where}: ${String(reason)}`);
        if (!status.want) found("heat.frost.want", `${where}: ${status.reason}`);
      }
    }
  });
}

/**
 * After quiesce: each armed network, with writes not held, the config and the state readable, the
 * `ha` link up, its output's fault `ok` and no `outputHand` since quiesce began, has its entity
 * showing its saved state (inverted when its output is).
 */
function checkFollowing(
  rig: Rig,
  quiescedAt: number,
  found: (id: HeatId, text: string) => void,
): void {
  const { sim } = rig;
  const world = sim.world();
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  const states = world.thermostats?.heatOutputs;
  if (config === undefined || states === undefined) return;
  if (config.settings.holdWrites || world.links.ha !== true) return;
  for (const network of config.heatNetworks) {
    const net = HEAT_NETS.find((candidate) => candidate === network.id);
    const output = network.outputs[0];
    if (!network.armed || net === undefined || output === undefined) continue;
    const entity = sim.heatOutput(net);
    const hand = rig.applied.some(
      ({ at, fault }) => at >= quiescedAt && fault.k === "outputHand" && fault.net === net,
    );
    if (entity.fault !== "ok" || hand) continue;
    const on = (states.get(network.id) ?? INITIAL_HEAT_OUTPUT).on !== output.invert;
    if (entity.state !== (on ? "on" : "off")) {
      found(
        "heat.following",
        `${net}'s entity shows ${entity.state}, its network wants it ${on ? "on" : "off"}`,
      );
    }
  }
}

/** Runs a plan over `modelConfig` with the plan's heat networks, then quiesces. */
function runHeat(plan: FaultPlan): ReadonlyMap<HeatId, readonly string[]> {
  const { found, add } = findings<HeatId>();
  const heat = plan.initial.heat;
  const rig = createRig(plan.initial, heat === undefined ? {} : { heatNetworks: heat });
  watchHeatTimes(rig, add);
  const commands = watchHeatCommands(rig, add);
  watchFrost(rig, add);
  rig.run(plan);
  const quiescedAt = rig.sim.now();
  quiesce(rig.sim);
  commands.stop();
  checkFollowing(rig, quiescedAt, add);
  return found;
}

// Notices (plan 4b) --------------------------------------------------------------------------------

/** What the notice watch saw over every run of this file, so that the properties cannot pass idle. */
const noticeActivity = { shows: 0, pushes: 0 };

const SEVERITY_RANK = { warning: 0, error: 1, critical: 2 } as const;

/**
 * Watches the notices a run plans, from the tick's problems and effects only:
 * - notices.dismissed: a noticeShow is followed by a noticeDismiss once its problem is absent at a
 *   complete tick, also when the delivery failed (a tried notice is taken back too);
 * - notices.delay: no noticeShow for a problem present less than the delay, counted from its first
 *   appearance or its last rise in severity (a flapping problem never notifies, Review Focus 1);
 * - notices.restart: no noticeShow for a problem whose show was delivered (the outcome reached a
 *   tick) and not dismissed since, a restart in between included (the state file keeps the entry),
 *   unless Home Assistant loaded again after the delivery (F2: its bell is shown again);
 * - notices.push: no noticePush below critical.
 * A tick's scope is `noticeScope`'s (T10-4, F1): a partial tick plans only the problems that report
 * why it is partial, a present one every problem, and only a whole one retires. A show
 * whose outcome a restart lost is not "already shown": Heatmaster never learnt it was delivered.
 */
function watchNotices(rig: Rig, found: (id: Id, text: string) => void): void {
  const { sim } = rig;
  const present = new Map<string, { severity: keyof typeof SEVERITY_RANK; since: number }>();
  const shown = new Set<string>();
  const delivered = new Map<string, number>();

  rig.onStep(({ result, world, effects }) => {
    const nowMs = world.now.epochMilliseconds;
    const delayMs =
      world.stored?.config.settings.notifications.delayMs ?? DEFAULT_NOTIFICATIONS.delayMs;
    const scope = result.problems.some((p) => p.kind === "state_unreadable")
      ? "partial"
      : noticeScope(result.problems, world.house, world.startedAt, nowMs);
    const tag = (id: string): string => `${id} at ${String(Math.round(sim.elapsed() / 1000))}s`;

    // The problems now, by id, the most severe winning.
    const now = new Map<string, keyof typeof SEVERITY_RANK>();
    for (const problem of result.problems) {
      const id = problemId(problem);
      const earlier = now.get(id);
      if (earlier === undefined || SEVERITY_RANK[problem.severity] > SEVERITY_RANK[earlier]) {
        now.set(id, problem.severity);
      }
    }
    // A partial tick plans only the problems that report why it is partial; only a whole one
    // retires.
    const planned = new Map(
      [...now].filter(
        ([id]) =>
          scope !== "partial" ||
          result.problems.some((p) => problemId(p) === id && SELF_REPORTING_KINDS.includes(p.kind)),
      ),
    );
    for (const [id, severity] of planned) {
      const before = present.get(id);
      const risen =
        before === undefined || SEVERITY_RANK[severity] > SEVERITY_RANK[before.severity];
      present.set(id, { severity, since: risen ? nowMs : before.since });
    }
    if (scope === "whole") {
      for (const id of [...present.keys()]) if (!now.has(id)) present.delete(id);
    }

    // Deliveries reported to this tick: a show that was delivered is shown.
    for (const outcome of world.noticeOutcomes) {
      if (outcome.ok && outcome.channel === "show") delivered.set(outcome.id, outcome.at);
    }

    for (const { effect } of effects) {
      switch (effect.kind) {
        case "noticeShow": {
          const key = problemId(effect.problem);
          const entry = present.get(key);
          const deliveredAt = delivered.get(effect.id);
          const reshown =
            deliveredAt !== undefined &&
            world.haReloadedAt !== undefined &&
            deliveredAt < world.haReloadedAt;
          if (!reshown && (entry === undefined || nowMs - entry.since < delayMs)) {
            const age = entry === undefined ? "absent" : `${String((nowMs - entry.since) / 1000)}s`;
            found("notices.delay", `${tag(effect.id)}: shown after ${age}`);
          }
          if (deliveredAt !== undefined && !reshown) {
            found("notices.restart", `${tag(effect.id)}: shown again after its delivery`);
          }
          noticeActivity.shows++;
          shown.add(effect.id);
          break;
        }
        case "noticePush":
          noticeActivity.pushes++;
          if (effect.problem.severity !== "critical") {
            found("notices.push", `${tag(effect.id)}: pushed at ${effect.problem.severity}`);
          }
          break;
        case "noticeDismiss":
          shown.delete(effect.id);
          delivered.delete(effect.id);
          break;
        default:
          break;
      }
    }

    if (scope !== "whole") return;
    for (const id of shown) {
      if (![...now.keys()].some((key) => noticeId(key) === id)) {
        found("notices.dismissed", `${tag(id)}: shown, its problem gone, not dismissed`);
        shown.delete(id);
      }
    }
  });
}

// Running a plan ---------------------------------------------------------------------------------

/** What a run found, by property: at most five texts each. */
function findings<K>(): Readonly<{ found: Map<K, string[]>; add: (id: K, text: string) => void }> {
  const found = new Map<K, string[]>();
  const add = (id: K, text: string): void => {
    const list = found.get(id) ?? [];
    if (list.length < 5) list.push(text);
    found.set(id, list);
  };
  return { found, add };
}

/**
 * The ids a held day write is reported under: always `season.writes.held`, and also
 * `house.writes.held` in a plan with house faults, so neither property skips such plans.
 */
function heldIds(plan: FaultPlan): readonly Id[] {
  return plan.steps.some((s) => HOUSE_FAULTS.has(s.k))
    ? ["season.writes.held", "house.writes.held"]
    : ["season.writes.held"];
}

/** The faults season.writes and house.writes leave out: a request's fate and a competing writer. */
const FATED: ReadonlySet<Fault["k"]> = new Set(["fate", "compete"]);

/**
 * `watch` is given the rig before the plan runs, to look at every step, and the report's `found`.
 */
function execute(
  plan: FaultPlan,
  watch: (rig: Rig, found: (id: Id, text: string) => void) => void = () => undefined,
): Readonly<{ report: Map<Id, string[]>; rig: Rig }> {
  const { found, add } = findings<Id>();
  const rig = createRig(plan.initial);
  observe(
    rig,
    plan.steps.some((s) => s.k === "swap"),
    add,
  );
  const thermostats = watchThermostats(rig, plan, add);
  if (!plan.steps.some((s) => FATED.has(s.k))) {
    watchSeasonWrites(rig, heldIds(plan), add);
    watchArrivals(rig, add);
  }
  watchNotices(rig, add);
  watch(rig, add);
  // season.slots: at quiesce, and at every step of the idle hours before P-one's turn.
  let quiesced = false;
  rig.onStep(() => {
    if (quiesced) checkSlots(rig.sim, add);
  });
  rig.run(plan);
  quiesce(rig.sim);
  converge(rig, add);
  checkSlots(rig.sim, add);
  thermostats.stop();
  quiesced = true;
  const idle = (): void => {
    quiesced = false;
  };
  if (plan.turn !== undefined) oneTurn(rig, plan.turn.valve, plan.turn.clicks, add, idle);
  return { report: found, rig };
}

/** `run`, whose result is kept for each plan: several properties read one run. */
function memoized<T>(run: (plan: FaultPlan) => T): (plan: FaultPlan) => T {
  const memo = new Map<string, T>();
  return (plan) => {
    const key = JSON.stringify(plan);
    const known = memo.get(key);
    if (known !== undefined) return known;
    const result = run(plan);
    memo.set(key, result);
    if (memo.size > 400) memo.clear();
    return result;
  };
}

const reportOf = memoized((plan): Report => execute(plan).report);
const lockReportOf = memoized(runLocks);
const heatReportOf = memoized(runHeat);

const SEED = fc.readConfigureGlobal().seed ?? Math.floor(Math.random() * 2 ** 31);

/** The plans are long (hours of simulated time each), so a dev run takes fewer than the global count. */
const NUM_RUNS = Math.min(fc.readConfigureGlobal().numRuns ?? 100, 100);

function holds<K extends string>(
  arbitrary: fc.Arbitrary<FaultPlan>,
  ids: readonly K[],
  run: (plan: FaultPlan) => ReadonlyMap<K, readonly string[]>,
): void {
  fc.assert(
    fc.property(arbitrary, (plan) => {
      const report = run(plan);
      for (const id of ids) expect(report.get(id) ?? [], id).toEqual([]);
    }),
    { seed: SEED, numRuns: NUM_RUNS },
  );
}

/**
 * Per-test timeouts. The first property over each kind of plan runs the plans; the others read the
 * memo. Measured under `FC_PROFILE=ci` (50 runs): those first properties take up to 89 s (plan 3d),
 * the child lock's 64 s with its policies and 71 s with none (plan 3e), the fixed plans below up to
 * 4 s. The dev profile's 100 capped runs take about twice as long and may exceed the budget on a
 * slow machine.
 */
const SLOW_MS = 240 * 1000;
const PLAN_MS = 20 * 1000;

function propertyTest(
  name: string,
  ids: readonly Id[],
  options: { crashy?: boolean; subset?: Subset } = {},
): void {
  it(
    name,
    () => {
      holds(faultPlan(options), ids, reportOf);
    },
    SLOW_MS,
  );
}

function lockPropertyTest(
  name: string,
  id: LockId,
  run: (plan: FaultPlan) => ReadonlyMap<LockId, readonly string[]>,
  options: { crashy?: boolean } = {},
): void {
  it(
    name,
    () => {
      holds(faultPlan({ ...options, subset: "lock" }), [id], run);
    },
    SLOW_MS,
  );
}

describe("properties (fast-check, each over arbitrary fault plans with one TRVZB and one TRV-ZBT)", () => {
  describe("convergence", () => {
    describe("After quiesce, with writes not held and both stores readable", () => {
      propertyTest(
        "every managed, reachable valve's true days, active group and sensor source equal the desired ones",
        ["convergence.values"],
      );
      propertyTest("a TRV-ZBT's true days in group 3 are the desired ones", [
        "convergence.zbtDays",
      ]);
      propertyTest("no valve is left in releasing unless it is unreachable", [
        "convergence.releasing",
      ]);
      propertyTest("every valve's slots equal the room's overlaid week at quiesce", [
        "convergence.overlaid",
      ]);
      propertyTest(
        "every valve of a room in away (not exempt, not held above) is in heat at the Away °C",
        ["convergence.away"],
      );
    });
  });

  describe("season.slots", () => {
    describe("At every quiesced moment", () => {
      propertyTest("each valve's slot d holds the day of the season of the next date that is a d", [
        "season.slots",
      ]);
    });
  });

  describe("season.writes", () => {
    describe("Without a fate or compete fault", () => {
      propertyTest("no unmarked day write carries a day the valve's slot already holds", [
        "season.writes.held",
      ]);
      propertyTest("no tick writes more than one slot per valve for a date change alone", [
        "season.writes.dateChange",
      ]);
    });
  });

  describe("heldIds", () => {
    const initial = {
      trvzbSelect: "local_temperature",
      zbtSelect: "local_temperature",
      zbtGroup: 1,
      intervalMin: 5,
      offsets: [0, 0],
    } as const;
    describe("With a plan without house faults", () => {
      it("reports held writes under season.writes.held", () => {
        const plan: FaultPlan = { initial, steps: [{ k: "wait", seconds: 60 }] };
        expect(heldIds(plan)).toEqual(["season.writes.held"]);
      });
    });
    describe("With a plan with a house fault", () => {
      it("reports held writes under season.writes.held and house.writes.held", () => {
        const plan: FaultPlan = { initial, steps: [{ k: "house", choice: "away" }] };
        expect(heldIds(plan)).toEqual(["season.writes.held", "house.writes.held"]);
      });
    });
  });

  describe("house.writes", () => {
    describe("Without a fate or compete fault", () => {
      propertyTest(
        "no unmarked day write carries a day the valve's slot already holds",
        ["house.writes.held"],
        { subset: "house" },
      );
      propertyTest(
        "an arrival reaches every valve's mode and setpoint within one tick plus pacing",
        ["house.writes.arrival"],
        { subset: "house" },
      );
    });
  });

  describe("budget", () => {
    describe("At every moment", () => {
      propertyTest(
        "the refreshes, publishes and setpoint writes decided for one valve in any 24 h number at most 54 + 4 per creation of its memory",
        ["budget.perValve"],
      );
      propertyTest(
        "publishes of one group number at most 7 in any 24 h while its desired value stays the same and the memory is not created anew",
        ["budget.perGroup"],
      );
      propertyTest(
        "refreshes to a valve that is not heard in between come no sooner than 2 min, 10 min, 1 h and then 6 h after the one before",
        ["budget.refreshBackoff"],
      );
      propertyTest(
        "temperature pushes to a valve number at most one per min(configured interval, 30 min), plus one per creation of its memory",
        ["budget.pushes"],
      );
    });
  });

  describe("originals", () => {
    describe("At every moment", () => {
      propertyTest(
        "a ledger original equals the value the bridge's cache held when the valve joined",
        ["originals.cache"],
      );
      propertyTest(
        "in a plan with no battery swap it also equals the valve's true value at that moment",
        ["originals.truth"],
      );
      propertyTest("no ledger record holds a day", ["originals.noDays"]);
      propertyTest("a ledger entry never changes once written", ["originals.immutable"]);
    });
    describe("After a release finished", () => {
      propertyTest(
        "the bridge's cache holds the record's originals for the captured settings (unknown originals aside)",
        ["release.cache"],
      );
      propertyTest(
        "in a plan with no battery swap the valve's true captured settings equal them too, the setpoint only where the captured mode is heat",
        ["release.truth"],
      );
      propertyTest("no day was published to the valve while it was releasing", ["release.noDays"]);
    });
  });

  describe("intent", () => {
    describe("At every moment", () => {
      propertyTest(
        "no publish, setpoint write, temperature push or refresh reaches a valve that is not managed or releasing after the tick's reconcile, except a refresh to a pending valve (the driver's own `get` after a valve_not_observed refusal aside)",
        ["intent.unmanaged"],
      );
      propertyTest(
        "no publish, setpoint write or temperature push reaches a valve while holdWrites is true",
        ["intent.hold"],
      );
      propertyTest(
        "none of those four reaches a valve while the config or the ledger is unreadable",
        ["intent.unreadable"],
      );
      propertyTest("nothing but a refresh reaches a valve before its first message after a start", [
        "intent.firstMessage",
      ]);
      propertyTest("no write reaches groups 1 or 2 of a TRV-ZBT", ["intent.zbtGroups"]);
    });
  });

  describe("crash safety", () => {
    describe("With a crash after any effect and with a restart at any step", () => {
      propertyTest(
        "the four properties above still hold",
        IDS.filter(
          (id) => id !== "mode.managed" && !THERMOSTAT_IDS.includes(id) && !NOTICE_IDS.includes(id),
        ),
        { crashy: true },
      );
    });
  });

  describe("mode.managed", () => {
    describe("At every moment", () => {
      propertyTest(
        "holds over the fault plans: system_mode and occupied_heating_setpoint are written only to valves that are managed or releasing, a setpoint only after the mode, to a releasing valve only where its record captured them, and after quiesce every managed valve is in auto",
        ["mode.managed"],
      );
    });
  });

  describe("notices", () => {
    describe("With any run", () => {
      propertyTest(
        "every noticeShow is followed by a noticeDismiss once its problem is absent at a complete tick",
        ["notices.dismissed"],
      );
      propertyTest(
        "no problem present for less than delay ever gets a noticeShow (Review Focus 1)",
        ["notices.delay"],
      );
      propertyTest("a restart mid-run never re-emits noticeShow for a problem already shown", [
        "notices.restart",
      ]);
      propertyTest("no noticePush for a problem below critical", ["notices.push"]);
      it(
        "the runs emitted at least one noticeShow and one noticePush",
        () => {
          // The same plans as the properties above: the memo answers when they ran already.
          holds(faultPlan(), [], reportOf);
          expect(noticeActivity.shows).toBeGreaterThan(0);
          expect(noticeActivity.pushes).toBeGreaterThan(0);
        },
        SLOW_MS,
      );
    });
  });

  describe("P-own", () => {
    propertyTest("holds over its fault subset", ["own.schedule"], { subset: "own" });
  });

  describe("P-one", () => {
    propertyTest("holds over its fault subset", ["one.matches"]);
  });

  describe("P-keep", () => {
    propertyTest(
      "holds over the fault plans without knob or person faults after the turn",
      ["keep.value"],
      { subset: "keep" },
    );
  });

  describe("child lock", () => {
    describe("convergence (modelConfig with childLocks)", () => {
      describe("After quiesce, with writes not held and both stores readable", () => {
        lockPropertyTest("every valve of a room on always shows LOCK", "lock.always", lockReportOf);
        lockPropertyTest(
          "every valve of a room on when_away shows LOCK while the house is away or vacation, else UNLOCK",
          "lock.whenAway",
          lockReportOf,
        );
      });
      describe("With every area ignored after that", () => {
        lockPropertyTest(
          "every released valve ends with its lock original",
          "lock.released",
          lockReportOf,
        );
      });
      describe("While a valve is in a room on off", () => {
        lockPropertyTest(
          "Heatmaster publishes no child_lock to it",
          "lock.off.writes",
          lockReportOf,
        );
        lockPropertyTest(
          "it shows the lock it held when it entered the off room, or the lock the last unlock fault set",
          "lock.off.shows",
          lockReportOf,
        );
      });
    });
    describe("no policy (modelConfig's default)", () => {
      describe("With a config where every level is unset", () => {
        lockPropertyTest(
          "Heatmaster publishes no child_lock in the whole run",
          "lock.noPolicy",
          runWithoutPolicy,
          { crashy: true },
        );
      });
    });
  });

  describe("plans that fast-check does not reach often", () => {
    const initial = {
      trvzbSelect: "local_temperature",
      zbtSelect: "local_temperature",
      zbtGroup: 1,
      intervalMin: 5,
      offsets: [0, 0],
    } as const;
    const nothingBroken = (report: Report): void => {
      for (const id of IDS) expect(report.get(id) ?? [], id).toEqual([]);
    };
    const waits = (hours: number): Fault[] =>
      Array.from({ length: hours / 4 }, (): Fault => ({ k: "wait", seconds: 14400 }));
    /** The most requests (refreshes, publishes, setpoint writes) in any 24 h window. */
    const busiest = (rig: Rig, valveId: string): number => {
      const times = rig.sim
        .log()
        .flatMap(({ at, effect }) =>
          "valveId" in effect &&
          effect.valveId === valveId &&
          ["refresh", "publish", "publishSetpoint"].includes(effect.kind)
            ? [at]
            : [],
        );
      return Math.max(
        0,
        ...times.map((t) => times.filter((u) => u <= t && u > t - DAY_WINDOW_MS).length),
      );
    };

    describe("With a valve removed from its room, a person changing its source, and the link down for an hour", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          ...waits(4),
          { k: "place", valve: 0, room: null },
          { k: "wait", seconds: 120 },
          { k: "person", valve: 0, change: { what: "setpoint", celsius: 5 } },
          { k: "person", valve: 0, change: { what: "select", select: "remote_temperature" } },
          { k: "link", name: "z2m", up: false },
          { k: "wait", seconds: 3600 },
        ],
      };
      it(
        "the release does not finish from stale state, and every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With a TRVZB that answers a refresh between two steps, then the link down until quiesce", () => {
      // Found by seed 1264016427. The answer is handed over by the edit, outside a step, and the
      // link coming back forgets its token before the next step: only the message shows it.
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "rejoin", valve: 0 },
          { k: "wait", seconds: 30 },
          { k: "edit", schedule: "default", variant: 0 },
          { k: "link", name: "z2m", up: false },
        ],
      };
      it(
        "it is asked at 390 s and again at 450 s, heard in between, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const asks = rig.sim.effectsOf(VALVE_IDS[0], "refresh").map((e) => e.at / 1000);
          expect(asks.filter((t) => t >= 390 && t <= 450)).toEqual([390, 450]);
          const startMs = rig.sim.now() - rig.sim.elapsed();
          // Heard: a message whose last_seen is newer than every one before it.
          let newest = "";
          const heard = rig.sim.messages().flatMap(({ at, deviceId, lifeToken }) => {
            if (deviceId !== VALVE_IDS[0] || lifeToken === undefined || lifeToken <= newest) {
              return [];
            }
            newest = lifeToken;
            return [(at - startMs) / 1000];
          });
          expect(heard.filter((t) => t >= 390 && t < 450)).not.toEqual([]);
        },
        PLAN_MS,
      );
    });

    describe("With a TRVZB captured in auto at its week's value in force, 16, set to heat at 22 by a person, then removed from its room", () => {
      const plan: FaultPlan = {
        initial,
        steps: [
          ...waits(4),
          { k: "person", valve: 0, change: { what: "mode", mode: "heat" } },
          { k: "person", valve: 0, change: { what: "setpoint", celsius: 22 } },
          { k: "wait", seconds: 120 },
          { k: "place", valve: 0, room: null },
          { k: "wait", seconds: 3600 },
        ],
      };
      it(
        "a valve captured in auto with setpoint 16 ends in auto, whatever its setpoint",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const released = rig.sim
            .ledger()
            ?.released.find((r) => r.record.valveId === VALVE_IDS[0]);
          expect(released?.record.originals).toMatchObject({ system_mode: "auto", setpoint: 16 });
          expect(rig.sim.valve(VALVE_IDS[0]).truth().mode).toBe("auto");
        },
        PLAN_MS,
      );
    });

    describe("With a crash after the first effect of a join, made by the tick once the valve is placed again", () => {
      const plan: FaultPlan = {
        initial,
        steps: [
          ...waits(4),
          { k: "place", valve: 0, room: null },
          ...waits(4),
          { k: "crash", after: 1 },
          { k: "place", valve: 0, room: "a" },
          { k: "wait", seconds: 600 },
        ],
      };
      it(
        "the valve ends up adopted and in sync, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const world = rig.sim.world();
          expect(kindsOf(world).get(VALVE_IDS[0])).toBe("managed");
          expect(rig.sim.valve(VALVE_IDS[0]).truth().select).toBe("remote_temperature");
        },
        PLAN_MS,
      );
    });

    describe("With a TRV-ZBT that sleeps for two days after both valves were placed", () => {
      const plan: FaultPlan = {
        initial,
        steps: [...waits(4), { k: "sleep", valve: 1 }, { k: "bridgeRestart" }, ...waits(48)],
      };
      it(
        "it is asked 2 min, 10 min and 1 h after the one before, then not any more once it is silent",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          const asks = rig.sim
            .effectsOf(VALVE_IDS[1], "refresh")
            .map((e) => e.at / 1000)
            .filter((t) => t < 20 * 3600);
          const first = asks.findIndex((t) => t >= 4 * 3600);
          const gaps = asks
            .slice(first)
            .flatMap((t, i, all) => (i === 0 ? [] : [t - (all[i - 1] ?? 0)]));
          expect(gaps).toHaveLength(3);
          for (const [i, minutes] of [2, 10, 60].entries()) {
            expect(gaps[i]).toBeGreaterThanOrEqual(minutes * 60);
            expect(gaps[i]).toBeLessThan(minutes * 60 + 61);
          }
        },
        PLAN_MS,
      );
    });

    describe("With every write to the TRV-ZBT lost for a day after its week changed", () => {
      const plan: FaultPlan = {
        initial,
        steps: [
          { k: "fate", valve: 1, on: "write", fate: "lose", delaySeconds: 0, count: 500 },
          { k: "edit", schedule: "alt", variant: 2 },
          ...waits(24),
        ],
      };
      it(
        "the week is sent at least once and at most 7 times in 24 h, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          // The change midnight gives Monday's slot a new desired day at 00:02, whose writes count
          // apart, as budget.perGroup counts each desired value apart.
          const sent = new Map<string, number>();
          for (const e of rig.sim.effectsOf(VALVE_IDS[1], "publish")) {
            if (e.at <= 6 * 60 * 1000 || e.at > 24 * HOUR_MS + 6 * 60 * 1000) continue;
            if (e.effect.kind !== "publish" || !Object.hasOwn(e.effect.values, "day_mon")) continue;
            const monday = JSON.stringify(e.effect.values.day_mon);
            sent.set(monday, (sent.get(monday) ?? 0) + 1);
          }
          expect(sent.size).toBeGreaterThanOrEqual(1);
          for (const count of sent.values()) expect(count).toBeLessThanOrEqual(7);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT holding a knob turn when its room's week changes (seed 1481946975, P-keep)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 0, room: "a" },
          { k: "wait", seconds: 30 },
          { k: "knob", valve: 1, clicks: 1 },
          { k: "wait", seconds: 30 },
          { k: "edit", schedule: "alt", variant: 0 },
          { k: "wait", seconds: 30 },
          { k: "edit", schedule: "default", variant: 0 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "the new week's value it takes is not a person's change, and every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT released, managed again in another room, and its first week write lost (seed 1578396460)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 1, room: null },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 2 },
          { k: "wait", seconds: 30 },
          { k: "place", valve: 1, room: "c" },
          { k: "wait", seconds: 14400 },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "P-own covers it now that the TRV-ZBT's days are read back, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          expect(weekMissedAfterRelease(rig.zbtWeekWrites())).toBe(true);
          expect(weeksMissedInRow(rig.zbtWeekWrites())).toBe(false);
          nothingBroken(report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT moved to another room while its window write is in flight (seed 1481946975)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "edit", schedule: "alt", variant: 0 },
          { k: "wait", seconds: 7200 },
          { k: "edit", schedule: "alt", variant: 1 },
          { k: "sensor", room: "b", delta: -2 },
          { k: "wait", seconds: 60 },
          { k: "place", valve: 1, room: "a" },
          { k: "link", name: "z2m", up: false },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "wait", seconds: 30 },
          { k: "wake", valve: 0 },
        ],
        turn: { valve: 0, clicks: -30 },
      };
      // With the TRV-ZBT's days read back (plan 3c), its requests come in another order and this
      // plan no longer moves it while a write is in flight; it stays as a plan that holds.
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT's window ending while its edited week is unconfirmed, its day writes queued (seed 174623252)", () => {
      // The window's end writes `auto`; the TRV-ZBT passes through `heat` at the value of the
      // week it still runs (M14). That half-applied report is Heatmaster's write landing, not a
      // person's change (final review I1).
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "restart" },
          { k: "wait", seconds: 14400 },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 3 },
          { k: "sensor", room: "b", delta: -2 },
          { k: "rejoin", valve: 1 },
          { k: "fate", valve: 1, on: "any", fate: "queue", delaySeconds: 0, count: 6 },
          { k: "edit", schedule: "alt", variant: 0 },
          { k: "wait", seconds: 7200 },
          { k: "loseStore", config: "keep", ledger: "keep" },
          { k: "place", valve: 0, room: "a" },
        ],
        turn: { valve: 0, clicks: -1 },
      };
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the writes of two weeks in a row to the TRV-ZBT lost after it moved rooms (seed 1838578502, second counterexample)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "edit", schedule: "alt", variant: 2 },
          { k: "wait", seconds: 30 },
          { k: "place", valve: 1, room: "a" },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 5 },
          { k: "crash", after: 3 },
          { k: "place", valve: 0, room: null },
          { k: "wait", seconds: 1200 },
          { k: "link", name: "ha", up: false },
          { k: "edit", schedule: "default", variant: 1 },
          { k: "wait", seconds: 30 },
          { k: "wait", seconds: 30 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      // With the TRV-ZBT's days read back (plan 3c), a lost day write is asked for and written
      // again, and this plan no longer loses two weeks in a row; it stays as a plan that holds.
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the TRV-ZBT's first request lost after it joined, and the schedule edited before its first week was confirmed (seed 1838578502)", () => {
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 1, room: "a" },
          { k: "fate", valve: 1, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "wait", seconds: 30 },
          { k: "link", name: "ha", up: false },
          { k: "edit", schedule: "default", variant: 0 },
          { k: "wait", seconds: 30 },
          { k: "wait", seconds: 30 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "P-own covers it (one missed write) and every property holds",
        () => {
          const { report, rig } = execute(plan);
          expect(weeksMissedInRow(rig.zbtWeekWrites())).toBe(false);
          nothingBroken(report);
        },
        PLAN_MS,
      );
    });

    /** The plan's steps start at 12:06 on Monday 16 November, once the prelude joined the valves. */
    const STEPS_START_MS = SIM_START_MS + 6 * MINUTE_MS;
    const zone = BUILDER_NOW.timeZoneId;
    /** A wall time in the house's zone, `"2026-11-17T00:02"`. */
    const msOf = (text: string): number =>
      Temporal.PlainDateTime.from(text).toZonedDateTime(zone).epochMilliseconds;
    /** A wait from where the steps before it end (`fromMs`) until the wall time `to`. */
    const waitTo = (fromMs: number, to: string): Fault => ({
      k: "wait",
      seconds: (msOf(to) - fromMs) / 1000,
    });
    /** The day texts of the publishes to a valve made from `fromMs` to `toMs`, with their times. */
    const dayWrites = (
      rig: Rig,
      valveId: string,
      fromMs: number,
      toMs: number,
    ): readonly Readonly<{ at: number; days: Partial<Record<Weekday, string>> }>[] =>
      rig.sim
        .log()
        .filter(({ at }) => at >= fromMs && at <= toMs)
        .flatMap(({ at, effect }) => {
          if (valveOf(effect) !== valveId) return [];
          const days = daysWritten(valveId, effect);
          return Object.keys(days).length === 0 ? [] : [{ at, days }];
        });
    /**
     * The texts a valve of the room should hold at `nowMs` under `forced`, in the rig's config,
     * with the vacation of the house state `house` (none when undefined).
     */
    const textsAt = (
      rig: Rig,
      roomId: RoomName,
      slot: Slot,
      forced: ForcedSeason | undefined,
      nowMs: number,
      house?: HouseState,
    ): DayTexts => {
      const config = rig.model();
      const rooms = resolveRooms(config, modelMembership(["a", "b"])).rooms;
      return desiredTexts(config, rooms, roomId, MODELS[slot], forced, nowMs, house);
    };
    const ROOM_OF: Readonly<Record<Slot, RoomName>> = { 0: "a", 1: "b" };
    /**
     * season.slots at every step from `from` to `to`: these plans are quiet there (no fault, both
     * valves joined by about 14:30), so every moment in it is a quiesced moment, the change
     * midnight included.
     */
    const slotsFrom = (
      rig: Rig,
      found: (id: Id, text: string) => void,
      from: string,
      to: string,
    ): void => {
      rig.onStep(() => {
        const nowMs = rig.sim.now();
        if (nowMs >= msOf(from) && nowMs <= msOf(to)) checkSlots(rig.sim, found);
      });
    };
    /** Runs the plan once, on the first test that asks for it. */
    const lazily = <T>(make: () => T): (() => T) => {
      let made: { value: T } | undefined;
      return () => {
        made ??= { value: make() };
        return made.value;
      };
    };

    describe("With a change on Tuesday, a restart at 23:59 and the HA link down until 00:05 (restart across the change midnight)", () => {
      const restartAt = msOf("2026-11-16T23:59");
      const endAt = msOf("2026-11-17T01:05");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T23:59"),
          { k: "link", name: "ha", up: false },
          { k: "restart" },
          waitTo(restartAt, "2026-11-17T00:05"),
          { k: "link", name: "ha", up: true },
          waitTo(msOf("2026-11-17T00:05"), "2026-11-17T01:05"),
        ],
      };
      /** Per valve, the Tuesday each step from 00:00 to 01:05 found it running, when not winter's. */
      const notWinter: string[] = [];
      /** When the TRVZB was sent a marked schedule write after the restart. */
      const marked: number[] = [];
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T15:00", "2026-11-17T01:05");
          watched.onStep(({ world, result }) => {
            const records = result.memory.valves.get(VALVE_IDS[0])?.groups.schedule?.writes ?? [];
            const nowMs = world.now.epochMilliseconds;
            if (
              nowMs > restartAt &&
              nowMs <= endAt &&
              records.some((r) => r.at === nowMs && r.marked)
            ) {
              marked.push(nowMs);
            }
            if (nowMs < msOf("2026-11-17T00:00") || nowMs > endAt) return;
            for (const slot of SLOTS) {
              const valve = watched.sim.valve(VALVE_IDS[slot]);
              const truth = valve.truth();
              const winter = textsAt(
                watched,
                ROOM_OF[slot],
                slot,
                undefined,
                msOf("2026-11-17T12:00"),
              );
              const running = truth.schedules[slot === 0 ? 1 : truth.activeGroup]?.tue;
              if (running !== winter.tue) {
                notWinter.push(
                  `${VALVE_IDS[slot]} at ${world.now.toPlainTime().toString()}: ${String(running)}`,
                );
              }
            }
          });
        }),
      );
      it(
        "the valves run the winter days from 00:00",
        () => {
          nothingBroken(run().report);
          expect(notWinter).toEqual([]);
        },
        PLAN_MS,
      );
      it(
        "no write burst follows the restart",
        () => {
          const { rig } = run();
          const winterMonday = (slot: Slot): string =>
            textsAt(rig, ROOM_OF[slot], slot, undefined, msOf("2026-11-17T12:00")).mon;
          // The TRVZB: only its marked whole week, as at every start; with Home Assistant down it is
          // sent at 00:02, so it already carries the winter Monday. The TRV-ZBT, whose days are read
          // back and were written ahead: Monday's slot at 00:02 alone.
          const winter = textsAt(rig, "a", 0, undefined, msOf("2026-11-17T12:00"));
          expect(dayWrites(rig, VALVE_IDS[0], restartAt, endAt)).toEqual([
            { at: msOf("2026-11-17T00:02"), days: winter },
          ]);
          expect(marked).toEqual([msOf("2026-11-17T00:02")]);
          expect(dayWrites(rig, VALVE_IDS[1], restartAt, endAt)).toEqual([
            { at: msOf("2026-11-17T00:02"), days: { mon: winterMonday(1) } },
          ]);
        },
        PLAN_MS,
      );
    });

    // At 18:00 rather than at 12:00: the rig's factory TRV-ZBT is still joining until about 14:30.
    describe("With summer forced at 18:00, then the next start", () => {
      const forcedAt = msOf("2026-11-16T18:00");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T18:00"),
          { k: "force", season: "summer" },
          waitTo(forcedAt, "2026-11-17T00:10"),
        ],
      };
      const forced: ForcedSeason = {
        season: "summer",
        at: forcedAt,
        until: msOf("2026-11-17T00:00"),
      };
      /** Per step around the start: the saved force and the one the status shows. */
      const seen: { at: number; saved: boolean; shown: boolean }[] = [];
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T18:01", "2026-11-17T00:10");
          watched.onStep(({ result }) => {
            const nowMs = watched.sim.now();
            if (nowMs < msOf("2026-11-16T23:59") || nowMs > msOf("2026-11-17T00:03")) return;
            seen.push({
              at: nowMs,
              saved: watched.sim.thermostats().season.forced !== undefined,
              shown: result.season?.forced !== undefined,
            });
          });
        }),
      );
      it(
        "today's slot is written at once",
        () => {
          const { report, rig } = run();
          nothingBroken(report);
          for (const slot of SLOTS) {
            const summer = textsAt(rig, ROOM_OF[slot], slot, forced, forcedAt).mon;
            const writes = dayWrites(rig, VALVE_IDS[slot], forcedAt, forcedAt + 30 * 1000);
            expect(
              writes.map((w) => w.days.mon),
              VALVE_IDS[slot],
            ).toEqual([summer]);
          }
        },
        PLAN_MS,
      );
      it(
        "the force ends at the start",
        () => {
          const { rig } = run();
          const at = (text: string) => seen.find((s) => s.at === msOf(text));
          expect(at("2026-11-16T23:59:30")).toMatchObject({ saved: true, shown: true });
          expect(at("2026-11-17T00:00")).toMatchObject({ saved: true, shown: false });
          expect(at("2026-11-17T00:01:30")).toMatchObject({ saved: true, shown: false });
          expect(at("2026-11-17T00:02")).toMatchObject({ saved: false, shown: false });
          for (const slot of SLOTS) {
            const winter = textsAt(rig, ROOM_OF[slot], slot, undefined, msOf("2026-11-17T12:00"));
            const after = dayWrites(
              rig,
              VALVE_IDS[slot],
              msOf("2026-11-17T00:00"),
              msOf("2026-11-17T00:10"),
            );
            expect(
              after.map((w) => w.days),
              VALVE_IDS[slot],
            ).toEqual([{ mon: winter.mon }]);
          }
        },
        PLAN_MS,
      );
    });

    describe("With a TRV-ZBT knob hold through a written-ahead day (knob hold through a written-ahead day)", () => {
      const knobAt = msOf("2026-11-17T00:00:30");
      const endAt = msOf("2026-11-17T01:00");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-17T00:00:30"),
          { k: "knob", valve: 1, clicks: 3 },
          waitTo(knobAt, "2026-11-17T01:00"),
        ],
      };
      /** Room b's thermostat at every step from the knob turn to 01:00. */
      const states: Thermostat[] = [];
      /** What the TRV-ZBT shows at 01:00. */
      let shown: Readonly<{ mode: string; setpoint: number }> | undefined;
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T15:00", "2026-11-17T01:00");
          watched.onStep(() => {
            const nowMs = watched.sim.now();
            if (nowMs > knobAt && nowMs <= endAt) states.push(thermostatOf(watched.sim, "b"));
            if (nowMs === endAt) shown = watched.sim.valve(VALVE_IDS[1]).truth();
          });
        }),
      );
      it(
        "the override is kept",
        () => {
          const { report, rig } = run();
          nothingBroken(report);
          // The day written ahead during the hold: Monday's slot at 00:02.
          expect(dayWrites(rig, VALVE_IDS[1], knobAt, endAt).map((w) => w.at)).toEqual([
            msOf("2026-11-17T00:02"),
          ]);
          // Adopted from the knob's 17.5 at the next step, then the same override until 01:00.
          const adopted = states.findIndex((t) => t.kind === "override");
          expect(adopted).toBeGreaterThanOrEqual(0);
          expect(adopted).toBeLessThanOrEqual(1);
          expect(new Set(states.slice(adopted).map(describeState))).toEqual(
            new Set(["override 17.5"]),
          );
          expect(shown).toMatchObject({ mode: "heat", setpoint: 17.5 });
        },
        PLAN_MS,
      );
      it(
        "no thermostat write is sent",
        () => {
          const { rig } = run();
          // From the day write on: before it, the override's own write took the hold to `heat`.
          const dayAt = msOf("2026-11-17T00:02");
          const writes = rig.sim
            .log()
            .filter(
              ({ at, effect }) => at >= dayAt && at <= endAt && valveOf(effect) === VALVE_IDS[1],
            )
            .filter(({ effect }) => {
              const payload = payloadOf(rig.sim, VALVE_IDS[1], effect);
              return (
                effect.kind === "publishSetpoint" ||
                (payload !== undefined &&
                  (Object.hasOwn(payload, Z2M_KEYS.mode) ||
                    Object.hasOwn(payload, Z2M_KEYS.setpoint)))
              );
            });
          expect(writes).toEqual([]);
        },
        PLAN_MS,
      );
    });

    /** Each valve's room's Vacation °C: `a` follows the house's (frost), `b` (`alt`) its own. */
    const vacationCelsius = (rig: Rig, slot: Slot): number =>
      slot === 0 ? rig.model().presets.frost : ALT_VACATION_CELSIUS;
    /** The thermostat writes (a mode or a setpoint) to a valve from `fromMs` to `toMs`. */
    const thermostatWrites = (rig: Rig, valveId: string, fromMs: number, toMs: number) =>
      rig.sim
        .log()
        .filter(({ at, effect }) => at >= fromMs && at <= toMs && valveOf(effect) === valveId)
        .filter(({ effect }) => {
          const payload = payloadOf(rig.sim, valveId, effect);
          return (
            effect.kind === "publishSetpoint" ||
            (payload !== undefined &&
              (Object.hasOwn(payload, Z2M_KEYS.mode) || Object.hasOwn(payload, Z2M_KEYS.setpoint)))
          );
        });
    /** The day a valve runs today: its group's slot for the weekday of `now`. */
    const runningToday = (
      rig: Rig,
      slot: Slot,
      now: Temporal.ZonedDateTime,
    ): string | undefined => {
      const truth = rig.sim.valve(VALVE_IDS[slot]).truth();
      const day = WEEKDAYS[now.dayOfWeek - 1] ?? "mon";
      return truth.schedules[slot === 0 ? 1 : truth.activeGroup]?.[day];
    };

    // Into the next day: a range that ends on its start day composes room a's five-point winter day
    // into seven points, so the day keeps its normal points (H9's six points). Home Assistant is
    // down from 09:58 to 10:35 and Heatmaster restarts inside the range, at 10:30. (A restart just
    // before the start makes the TRVZB's first message after it its own report at the 10:00 point,
    // in the second of the start write, which that message cannot confirm (M14): plan 1 sends the
    // week again.)
    describe("With a planned range across a restart and the link down at its start", () => {
      const setAt = msOf("2026-11-16T18:00");
      const fromAt = msOf("2026-11-17T10:00");
      const untilAt = msOf("2026-11-18T12:00");
      const downAt = msOf("2026-11-17T09:58");
      const restartAt = msOf("2026-11-17T10:30");
      /** The restart's aftermath: two hours, well before the range's next date. */
      const quietUntil = msOf("2026-11-17T12:30");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T18:00"),
          {
            k: "vacation",
            fromMin: (fromAt - setAt) / MINUTE_MS,
            lengthMin: (untilAt - fromAt) / MINUTE_MS,
          },
          waitTo(setAt, "2026-11-17T09:58"),
          { k: "link", name: "ha", up: false },
          waitTo(downAt, "2026-11-17T10:30"),
          { k: "restart" },
          waitTo(restartAt, "2026-11-17T10:35"),
          { k: "link", name: "ha", up: true },
          waitTo(msOf("2026-11-17T10:35"), "2026-11-18T12:30"),
        ],
      };
      /** Per step inside the range, each valve that did not run at its room's Vacation °C. */
      const notFlat: string[] = [];
      /** The house state as saved, the step after the restart. */
      let saved: HouseState | undefined;
      const run = lazily(() =>
        execute(plan, (watched, found) => {
          slotsFrom(watched, found, "2026-11-16T15:00", "2026-11-18T12:30");
          watched.onStep(({ world }) => {
            const nowMs = world.now.epochMilliseconds;
            if (nowMs === restartAt + STEP_MS) saved = watched.sim.thermostats().house;
            if (nowMs < fromAt || nowMs >= untilAt) return;
            for (const slot of SLOTS) {
              const truth = watched.sim.valve(VALVE_IDS[slot]).truth();
              if (truth.mode !== "auto" || truth.setpoint !== vacationCelsius(watched, slot)) {
                notFlat.push(
                  `${VALVE_IDS[slot]} at ${world.now.toPlainTime().toString()}: ${truth.mode} ${String(truth.setpoint)}`,
                );
              }
            }
          });
        }),
      );
      it(
        "the valves run the flat days from the start",
        () => {
          nothingBroken(run().report);
          expect(saved?.planned).toEqual({ from: fromAt, until: untilAt });
          expect(notFlat).toEqual([]);
        },
        PLAN_MS,
      );
      it(
        "no write burst follows the restart",
        () => {
          const { rig } = run();
          // The TRVZB: only its marked whole week, as at every start, which already carries the
          // range's flat Tuesday. The TRV-ZBT, whose days are read back and were written ahead:
          // nothing. Neither gets a mode or a setpoint.
          const trvzb = dayWrites(rig, VALVE_IDS[0], restartAt, quietUntil);
          expect(trvzb).toHaveLength(1);
          const at = trvzb[0]?.at ?? 0;
          expect(trvzb[0]?.days).toEqual(textsAt(rig, "a", 0, undefined, at, saved));
          expect(dayWrites(rig, VALVE_IDS[1], restartAt, quietUntil)).toEqual([]);
          for (const valveId of VALVE_IDS) {
            expect(thermostatWrites(rig, valveId, restartAt, quietUntil), valveId).toEqual([]);
          }
        },
        PLAN_MS,
      );
    });

    describe("With away for 25 h, then an arrival at 23:30", () => {
      const arrivalAt = msOf("2026-11-17T23:30");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T22:00"),
          { k: "presence", tracker: 0, state: "not_home" },
          { k: "presence", tracker: 1, state: "not_home" },
          waitTo(msOf("2026-11-16T22:00"), "2026-11-17T23:30"),
          { k: "presence", tracker: 0, state: "home" },
          waitTo(arrivalAt, "2026-11-18T00:01"),
        ],
      };
      /** The house's mode at every step. */
      const modes: { at: number; mode: string | undefined }[] = [];
      /** Each valve in auto at a day of its own while its room is in Vacation. */
      const unconfirmed: string[] = [];
      /** Each valve's Tuesday and Wednesday slots at 23:59:30. */
      const slotsBefore: Partial<Record<Slot, Readonly<{ tue: string; wed: string }>>> = {};
      const run = lazily(() =>
        execute(plan, (watched) => {
          watched.onStep(({ world, result }) => {
            const nowMs = world.now.epochMilliseconds;
            modes.push({ at: nowMs, mode: result.house?.mode });
            if (nowMs === msOf("2026-11-17T23:59:30")) {
              for (const slot of SLOTS) {
                const truth = watched.sim.valve(VALVE_IDS[slot]).truth();
                const days = truth.schedules[slot === 0 ? 1 : truth.activeGroup];
                if (days !== undefined) slotsBefore[slot] = { tue: days.tue, wed: days.wed };
              }
            }
            const house = watched.sim.thermostats().house;
            for (const slot of SLOTS) {
              const status = result.rooms.get(ROOM_OF[slot]);
              if (status?.house?.mode !== "vacation") continue;
              const truth = watched.sim.valve(VALVE_IDS[slot]).truth();
              const wanted = textsAt(watched, ROOM_OF[slot], slot, undefined, nowMs, house);
              const day = WEEKDAYS[world.now.dayOfWeek - 1] ?? "mon";
              if (
                truth.mode === "auto" &&
                truth.setpoint !== vacationCelsius(watched, slot) &&
                runningToday(watched, slot, world.now) !== wanted[day]
              ) {
                unconfirmed.push(
                  `${VALVE_IDS[slot]} at ${world.now.toPlainTime().toString()}: auto ${String(truth.setpoint)}`,
                );
              }
            }
          });
        }),
      );
      it(
        "today's and tomorrow's slots return to normal",
        () => {
          const { report, rig } = run();
          nothingBroken(report);
          // Empty from the tick at 22:00:30: Away 30 min later, Vacation 24 h after that, home at
          // the tick that sees the arrival.
          const at = (text: string) => modes.find((m) => m.at === msOf(text))?.mode;
          expect(at("2026-11-16T22:30")).toBe("home");
          expect(at("2026-11-16T22:30:30")).toBe("away");
          expect(at("2026-11-17T22:30")).toBe("away");
          expect(at("2026-11-17T22:30:30")).toBe("vacation");
          expect(at("2026-11-17T23:30")).toBe("vacation");
          expect(at("2026-11-17T23:30:30")).toBe("home");
          for (const slot of SLOTS) {
            const normal = textsAt(rig, ROOM_OF[slot], slot, undefined, arrivalAt);
            expect(slotsBefore[slot], VALVE_IDS[slot]).toEqual({
              tue: normal.tue,
              wed: normal.wed,
            });
          }
        },
        PLAN_MS,
      );
      it(
        "no valve sits in auto at a normal-week point while its today's day is unconfirmed in a vacation",
        () => {
          run();
          expect(unconfirmed).toEqual([]);
        },
        PLAN_MS,
      );
    });

    describe("With every tracker unavailable for 15 min", () => {
      const goneAt = msOf("2026-11-16T18:00");
      const plan: FaultPlan = {
        initial,
        steps: [
          waitTo(STEPS_START_MS, "2026-11-16T18:00"),
          { k: "presence", tracker: 0, state: "unavailable" },
          { k: "presence", tracker: 1, state: "unavailable" },
          { k: "wait", seconds: 15 * 60 },
          { k: "presence", tracker: 0, state: "home" },
          { k: "presence", tracker: 1, state: "home" },
          { k: "wait", seconds: 10 * 60 },
        ],
      };
      /** The house's mode and reason at every step from the trackers' loss to their return. */
      const seen: { at: number; mode: string | undefined; reason: string | undefined }[] = [];
      const run = lazily(() =>
        execute(plan, (watched) => {
          watched.onStep(({ world, result }) => {
            const nowMs = world.now.epochMilliseconds;
            if (nowMs <= goneAt || nowMs > goneAt + 15 * MINUTE_MS) return;
            seen.push({ at: nowMs, mode: result.house?.mode, reason: result.house?.reason });
          });
        }),
      );
      it(
        "the house stays home until 10 min, then reports no_report",
        () => {
          nothingBroken(run().report);
          // The first tick without a report is at 18:00:30: held for 10 min from it.
          const firstSeen = goneAt + STEP_MS;
          expect(seen.length).toBe(30);
          for (const s of seen) {
            const reason = s.at < firstSeen + 10 * MINUTE_MS ? "presence" : "no_report";
            expect(s, String((s.at - goneAt) / 1000)).toEqual({ at: s.at, mode: "home", reason });
          }
        },
        PLAN_MS,
      );
    });

    describe("With a TRV-ZBT's button pressed to heat at 17 as Away is forced (seed 20261114, P-keep)", () => {
      // The button's heat at the last manual 17 °C is the Away hold's own heat at the Away °C: the
      // hold starting in that tick cannot tell it from its own value, so the turn is unseen.
      const plan: FaultPlan = {
        initial: { ...initial, intervalMin: 1 },
        steps: [
          { k: "place", valve: 1, room: "a" },
          { k: "fate", valve: 0, on: "any", fate: "lose", delaySeconds: 0, count: 1 },
          { k: "button", valve: 1 },
          { k: "house", choice: "away" },
          { k: "presence", tracker: 0, state: "home" },
          { k: "wake", valve: 0 },
        ],
        turn: { valve: 0, clicks: 1 },
      };
      it(
        "every property holds",
        () => {
          nothingBroken(execute(plan).report);
        },
        PLAN_MS,
      );
    });

    describe("With the schedules edited every 5 min for a day, so that only the tokens can stop the writes", () => {
      const edits: Fault[] = [];
      let dv = 0;
      let av = 1;
      for (let i = 0; i < 288; i++) {
        if (i % 2 === 0) {
          dv = (dv + 1) % 3;
          edits.push({ k: "edit", schedule: "default", variant: dv as 0 | 1 | 2 });
        } else {
          av = (av + 1) % 3;
          edits.push({ k: "edit", schedule: "alt", variant: av as 0 | 1 | 2 });
        }
        edits.push({ k: "wait", seconds: 300 });
      }
      const plan: FaultPlan = { initial, steps: edits };
      it(
        "a valve gets about the bucket and its refills in 24 h, never more, and every property holds",
        () => {
          const { report, rig } = execute(plan);
          nothingBroken(report);
          for (const valveId of VALVE_IDS) {
            const most = busiest(rig, valveId);
            expect(most).toBeGreaterThanOrEqual(BUCKET + 40);
            expect(most).toBeLessThanOrEqual(BUCKET + 48 + START_TOKENS);
          }
        },
        PLAN_MS,
      );
    });
  });

  describe("preview", () => {
    describe("Starting from a settled system, with a valid config change and no faults", () => {
      it(
        "previewHolds: the publishes the valves receive until 30 min pass without one, mode and frost writes included, are exactly the change's planned writes, in order per valve",
        () => {
          fc.assert(fc.property(changeArbitrary, previewHolds), { seed: SEED, numRuns: NUM_RUNS });
        },
        SLOW_MS,
      );
    });
  });
});

describe("simulator", () => {
  /** A property over the `heat` plans; the first one runs them, the others read the memo. */
  function heatPropertyTest(name: string, id: HeatId): void {
    it(
      name,
      () => {
        holds(faultPlan({ subset: "heat" }), [id], heatReportOf);
      },
      SLOW_MS,
    );
  }

  describe("minimum times (heat subset, networks configured)", () => {
    describe("Over every run, per network", () => {
      heatPropertyTest(
        "each saved on→off not ended by max_on follows an on span of at least min_on",
        "heat.times.minOn",
      );
      heatPropertyTest(
        "each saved off→on follows an off span of at least min_off, and at least the pulse after a max_on off",
        "heat.times.minOff",
      );
      heatPropertyTest("no on span lasts longer than max_on plus one step", "heat.times.maxOn");
    });
  });

  describe("no command unless armed (heat subset)", () => {
    describe("Over every run", () => {
      heatPropertyTest(
        "no setHeatOutput at a tick whose world has that network missing, not armed, writes held, the ha link down, or the state file unreadable",
        "heat.commands.armed",
      );
      heatPropertyTest(
        "no setHeatOutput names switch.valve_water_supply",
        "heat.commands.waterSupply",
      );
      heatPropertyTest(
        "no setHeatOutput names an entity of another network than its networkId",
        "heat.commands.network",
      );
    });
  });

  describe("following (heat subset)", () => {
    describe("After quiesce with a network armed, writes not held, config and state readable, the ha link up, its output fault ok, and no outputHand since quiesce began", () => {
      heatPropertyTest(
        "its entity shows the network's saved state (inverted when invert is set)",
        "heat.following",
      );
    });
  });

  describe("frost floor wants heat (heat subset)", () => {
    describe("At every tick with config and state readable, past the network's hold, inputs fresh, and a planned room with a valve in that network whose used sensor reads below the floor", () => {
      heatPropertyTest("the room calls that network for frost_floor", "heat.frost.calls");
      heatPropertyTest("that network's want is true", "heat.frost.want");
    });
  });
});

// Preview ------------------------------------------------------------------------------------------

/**
 * A config change; with `overridden`, room `a` (the TRVZB's) was overridden at 22 until cancelled
 * through the API and its valves settled in `heat`, so that a change that moves a valve in or out
 * of it plans mode writes (a take-over); `frost` is the house frost preset, for frost writes. A
 * person's change at a valve is adopted (Task 6), so it no longer makes Heatmaster plan writes.
 */
type Change = Readonly<{
  placement: Placement;
  schedules: Readonly<{ default: Variant; alt: Variant }>;
  comfort: number;
  frost: number;
  overridden: boolean;
}>;

const changeArbitrary: fc.Arbitrary<Change> = fc.record({
  placement: fc.tuple(
    fc.constantFrom<RoomName | null>("a", "b", "c", null),
    fc.constantFrom<RoomName | null>("a", "b", "c", null),
  ),
  schedules: fc.record({
    default: fc.constantFrom<Variant>(0, 1, 2),
    alt: fc.constantFrom<Variant>(0, 1, 2),
  }),
  comfort: fc.integer({ min: 36, max: 48 }).map((n) => n / 2),
  frost: fc.integer({ min: 8, max: 34 }).map((n) => n / 2),
  overridden: fc.boolean(),
});

/** Steps until no valve is written to for 30 min, or 6 h passed. */
function untilQuiet(sim: SimDriver): void {
  let quiet = 0;
  let logged = sim.log().length;
  const start = sim.elapsed();
  while (quiet < 30 * MINUTE_MS && sim.elapsed() - start < 6 * HOUR_MS) {
    sim.step(30 * 1000);
    const writes = sim
      .log()
      .slice(logged)
      .filter((e) => e.effect.kind === "publish").length;
    logged = sim.log().length;
    quiet = writes > 0 ? 0 : quiet + 30 * 1000;
  }
}

function settledSystem(): SimDriver {
  const config = modelConfig({ default: 0, alt: 1 }, false);
  const membership = modelMembership(["a", "b"]);
  const rooms = resolveRooms(config, membership).rooms;
  const sim = createSimDriver({
    config,
    membership,
    ledger: recordedLedger([
      { valveId: VALVE_IDS[0], model: "trvzb" },
      { valveId: VALVE_IDS[1], model: "trv_zbt" },
    ]),
    valves: [
      { ...inSyncValve(config, rooms, "a", VALVE_IDS[0], "trvzb"), selfReports: true },
      { ...inSyncValve(config, rooms, "b", VALVE_IDS[1], "trv_zbt"), selfReports: true },
    ],
    sensors: ROOM_NAMES.filter((n) => n !== "c").map((n) => ({ ref: sensorOf(n), value: 20 })),
    trackers: new Map(TRACKER_REFS.map((ref) => [ref, "home"])),
  });
  // Until no valve is written to for 30 min.
  let quiet = 0;
  let logged = 0;
  while (quiet < 30 * MINUTE_MS && sim.elapsed() < 6 * HOUR_MS) {
    sim.step(30 * 1000);
    const writes = sim
      .log()
      .slice(logged)
      .filter((e) => e.effect.kind === "publish").length;
    logged = sim.log().length;
    quiet = writes > 0 ? 0 : quiet + 30 * 1000;
  }
  return sim;
}

function previewHolds(change: Change): void {
  const sim = settledSystem();
  const base = modelConfig(change.schedules, false);
  const config = {
    ...base,
    presets: { ...base.presets, comfort: change.comfort, frost: change.frost },
  };
  if (change.overridden) {
    const end = { rule: "manual", durationMs: undefined, until: undefined } as const;
    sim.command("a", { kind: "set_target", celsius: 22, end });
    untilQuiet(sim);
  }
  const before = sim.log().length;
  // The devices move in Home Assistant; the change's preview reconciles over the new house, so
  // it sees the valves the next tick releases.
  sim.setMembership(modelMembership(change.placement));
  const result = sim.planChange(configToRaw(config));
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const planned = new Map<string, unknown[]>();
  for (const write of result.plan.writes) {
    planned.set(write.valveId, [...(planned.get(write.valveId) ?? []), write.values]);
  }
  let quiet = 0;
  const start = sim.elapsed();
  while (quiet < 30 * MINUTE_MS && sim.elapsed() - start < 12 * HOUR_MS) {
    const logged = sim.log().length;
    sim.step(30 * 1000);
    const writes = sim
      .log()
      .slice(logged)
      .filter((e) => e.effect.kind === "publish").length;
    quiet = writes > 0 ? 0 : quiet + 30 * 1000;
  }
  const received = new Map<string, unknown[]>();
  for (const { effect } of sim.log().slice(before)) {
    if (effect.kind !== "publish") continue;
    received.set(effect.valveId, [...(received.get(effect.valveId) ?? []), effect.values]);
  }
  for (const valveId of VALVE_IDS) {
    expect(received.get(valveId) ?? [], valveId).toEqual(planned.get(valveId) ?? []);
  }
}

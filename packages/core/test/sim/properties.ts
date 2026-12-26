import fc from "fast-check";
import { expect, it } from "vitest";
import {
  BUCKET,
  SCHEDULE,
  SCHEDULE_SKEW_MS,
  TRVZB_SPEC,
  TRV_ZBT_SPEC,
  WEEKDAYS,
  activeForce,
  START_TOKENS,
  GROUPS,
  REFILL_MS,
  absenceCelsius,
  clampTarget,
  confirmedWeek,
  effectivePresets,
  encodeDay,
  findProfile,
  fitted,
  groupOf,
  houseModeSetting,
  noticeId,
  problemId,
  reconcile,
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
import { HOUR_MS, MINUTE_MS, STEP_MS, desiredTexts, kindsOf, resolvedRooms } from "./driver.ts";
import {
  BY_HAND,
  MODELS,
  NOT_KEPT,
  ROOM_NAMES,
  SLOTS,
  VALVE_IDS,
  createRig,
  faultPlan,
  ownFault,
  quiesce,
} from "./faults.ts";
import { factoryWeek, reported } from "./valve.ts";
import type {
  Config,
  Effect,
  ForcedSeason,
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
import type { Fault, FaultPlan, Rig, Slot, StepInfo, Subset, TurnMade } from "./faults.ts";
import type { SimDriver } from "./driver.ts";
import type { DayTexts, SimValve, ValveTruth } from "./valve.ts";

// What one plan produces -----------------------------------------------------------------------

/** The properties, one id per effect of the skeleton. */
export const IDS = [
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
export type Id = (typeof IDS)[number];

export type Report = ReadonlyMap<Id, readonly string[]>;

/** The brief's waits between refreshes of a valve that is not heard: 2 min, 10 min, 1 h, 6 h. */
const REFRESH_BACKOFF_MIN = [2, 10, 60, 360];
export const DAY_WINDOW_MS = 24 * HOUR_MS;
const VALVE_EFFECTS = new Set(["publish", "publishSetpoint", "pushTemperature", "refresh"]);

export function valveOf(effect: Effect): string | undefined {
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

export function payloadOf(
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
export function checkSlots(sim: SimDriver, found: (id: Id, text: string) => void): void {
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
export function daysWritten(valveId: string, effect: Effect): Partial<Record<Weekday, string>> {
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
      JSON.stringify(vacationSpans(house, config.settings.houseModes, nowMs)) !==
        JSON.stringify(vacationSpans(after, config.settings.houseModes, nowMs))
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
export function thermostatOf(sim: SimDriver, roomId: string): Thermostat {
  return sim.thermostats().rooms.get(roomId) ?? SCHEDULE;
}

/** Equal in kind and target: what a person's change sets (R5). */
function sameState(a: Thermostat, b: Thermostat): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "override" || (b.kind === "override" && a.target === b.target);
}

export function describeState(t: Thermostat): string {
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

/**
 * Runs a plan and gives what breaks house.cleared (H24): no tick ends or changes a mode that is
 * forced until it is cleared, whatever vacation ends meanwhile, and while the house has a mode it is
 * that one. The plan does not quiesce, as nothing on the valves is checked.
 */
export function runCleared(plan: FaultPlan): ReadonlyMap<"house.cleared", readonly string[]> {
  const { found, add } = findings<"house.cleared">();
  const rig = createRig(plan.initial);
  rig.onStep(({ world, result }) => {
    const forced = world.thermostats?.house.forced;
    if (forced?.rule !== "cleared") return;
    const after = rig.sim.thermostats().house.forced;
    const mode = result.house?.mode ?? forced.mode;
    if (after?.mode === forced.mode && after.rule === "cleared" && mode === forced.mode) return;
    add(
      "house.cleared",
      `${forced.mode} until cleared became ${after?.mode ?? "no force"}, the house ${mode}, at ${world.now.toPlainDateTime().toString()}`,
    );
  });
  rig.run(plan);
  return found;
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
 * Vacation and a tracker reports, else unlocked (the trackers have been as they are for hours).
 */
function convergeLocks(sim: SimDriver, found: (id: LockId, text: string) => void): void {
  const world = sim.world();
  if (writableConfig(world) === undefined) return;
  const kinds = kindsOf(world);
  const mode = world.thermostats?.house.mode;
  const readings = [...(world.presence?.readings.values() ?? [])];
  const seen = readings.some(({ state }) => state !== "unavailable");
  for (const room of resolvedRooms(world)) {
    for (const { valveId } of room.valves) {
      if (kinds.get(valveId) !== "managed") continue;
      const lock = sim.valve(valveId).truth().childLock;
      if (room.id === "a" && lock !== "LOCK") found("lock.always", `${valveId} shows ${lock}`);
      if (room.id !== "b") continue;
      if (lock !== (mode === "home" || !seen ? "UNLOCK" : "LOCK")) {
        const trackers = seen ? "reporting" : "silent";
        const at = `the house is ${String(mode)}, its trackers ${trackers}`;
        found("lock.whenAway", `${valveId} shows ${lock} while ${at}`);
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
export function runWithoutPolicy(plan: FaultPlan): ReadonlyMap<LockId, readonly string[]> {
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

// Notices (plan 4b) --------------------------------------------------------------------------------

/** What the notice watch saw over every run of a test file, so that the properties cannot pass idle. */
export const noticeActivity = { shows: 0, pushes: 0 };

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
export function findings<K>(): Readonly<{
  found: Map<K, string[]>;
  add: (id: K, text: string) => void;
}> {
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
export function heldIds(plan: FaultPlan): readonly Id[] {
  return plan.steps.some((s) => HOUSE_FAULTS.has(s.k))
    ? ["season.writes.held", "house.writes.held"]
    : ["season.writes.held"];
}

/** The faults season.writes and house.writes leave out: a request's fate and a competing writer. */
const FATED: ReadonlySet<Fault["k"]> = new Set(["fate", "compete"]);

/**
 * `watch` is given the rig before the plan runs, to look at every step, and the report's `found`.
 */
export function execute(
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
export function memoized<T>(run: (plan: FaultPlan) => T): (plan: FaultPlan) => T {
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

export const reportOf = memoized((plan): Report => execute(plan).report);
export const lockReportOf = memoized(runLocks);

export const SEED = fc.readConfigureGlobal().seed ?? Math.floor(Math.random() * 2 ** 31);

/**
 * The plans are long (hours of simulated time each), so a dev run takes fewer than the global count.
 */
export const NUM_RUNS = Math.min(fc.readConfigureGlobal().numRuns ?? 100, 100);

export function holds<K extends string>(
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
 * memo. Measured in whole core runs under `FC_PROFILE=ci` (50 runs, 5 workers): those first
 * properties take 80 to 131 s, the child lock's among them. The longest fixed plan
 * (`fixed-plans.test.ts`) takes 8 s with its file run alone, 11 to 12 s in a whole run and 24 s on a
 * busy machine. The dev profile's 100 capped runs take about twice as long as the 50 and may exceed
 * the budget on a slow machine.
 */
export const SLOW_MS = 240 * 1000;
export const PLAN_MS = 60 * 1000;

export function propertyTest(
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

export function lockPropertyTest(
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

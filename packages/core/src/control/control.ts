import type { LockEdit } from "../child-lock.ts";
import { releaseDesired } from "../desired.ts";
import type { Desired } from "../desired.ts";
import { valveHeatNetwork } from "../heat-network.ts";
import { roomOfValves, roomsOf } from "../house.ts";
import { reconcile } from "../join.ts";
import type { Pending } from "../join.ts";
import { memberships, withoutRecord } from "../ledger.ts";
import type { Ledger, Membership, StoredConfig, ValveRecord } from "../ledger.ts";
import { markByAge, newValveMemory } from "../memory.ts";
import type { RoomMemory, ValveMemory } from "../memory.ts";
import { DEFAULT_NOTIFICATIONS } from "../model.ts";
import type { Room } from "../model.ts";
import { noticeScope, planNotices } from "../notices.ts";
import { newState } from "../observation.ts";
import type { DeviceState, Liveness } from "../observation.ts";
import { outdoorProblems } from "../outdoor.ts";
import { charge, chargeAsk, mayAsk, notHolding } from "../pacing.ts";
import { presenceProblems } from "../presence.ts";
import type { SettingKey, SettingValue, SettingValues, Toggle } from "../settings.ts";
import {
  problemId,
  problemReleaseStalled,
  problemSettingNotHolding,
  problemValveNotInHa,
  problemValveOrphan,
  problemValvePending,
  problemValveNoHeatNetwork,
  problemValveUnsupported,
  roomStatus,
  valveSync,
  valveSyncReason,
} from "../status.ts";
import type { Problem, RoomStatus, ValveStatus } from "../status.ts";
import { overrideLimits, roomLimits } from "../thermostat-rules.ts";
import type { ThermostatWanted, ValveExpectation } from "../thermostat.ts";
import { calendarProblems } from "../vacation-calendar.ts";
import { windowStatus } from "../window-room.ts";
import type { Trails } from "../window.ts";
import { orderEffects } from "./effects.ts";
import {
  stepBatteries,
  stepContactBatteries,
  stepSchedule,
  stepWarming,
  systemProblems,
} from "./health.ts";
import { stepHeat } from "./heat.ts";
import {
  committed,
  houseFrozen,
  judgeRooms,
  nextThermostats,
  planRooms,
  roomProblems,
  roomSpecs,
  seasonStatus,
  seasonView,
  stepHouseMode,
  stepRooms,
  withGate,
} from "./rooms.ts";
import type { RoomPlan } from "./rooms.ts";
import {
  RELEASE_STALLED_AFTER_MS,
  awaitDays,
  candidates,
  childLockDesired,
  childLockFor,
  forWrite,
  judgedValve,
  lockOf,
  managedFor,
  noteAll,
  openWindowFor,
  readBack,
  runValve,
  startMemory,
  thermostatPart,
  valveLiveness,
  withoutMark,
} from "./valve.ts";
import type { Context, ScheduleSight } from "./valve.ts";
import {
  hasFault,
  isObservable,
  linkUp,
  presenceSight,
  transportOf,
  transportUsable,
} from "./world.ts";
import type { DeviceView, Effect, PlannedWrite, TickResult, World } from "./world.ts";

export { THERMOSTAT_SETTLE_MS } from "../thermostat-rules.ts";

/** Rounds of `preview` per valve. */
const PREVIEW_ROUNDS = 10;

/** No drop trails: nothing is planned while the config is unreadable. */
const NO_TRAILS: Trails = new Map();

// Tick -------------------------------------------------------------------------------------------

function readingsOf(
  state: DeviceState | undefined,
): Pick<ValveStatus, "mode" | "setpoint" | "running" | "battery" | "childLock"> {
  return {
    mode: state?.readings.mode,
    setpoint: state?.readings.setpoint,
    running: state?.readings.running,
    battery: state?.readings.battery,
    childLock: lockOf(state),
  };
}

/** A change of a record's originals: each key is set, or removed when its value is `undefined`. */
type OriginalsPatch = Readonly<Partial<Record<SettingKey, SettingValue | undefined>>>;

/**
 * The ledger with each valve's originals patched; itself when there is no edit. A valve without a
 * record is skipped.
 */
function withOriginalEdits(ledger: Ledger, edits: ReadonlyMap<string, OriginalsPatch>): Ledger {
  if (edits.size === 0) return ledger;
  const records = new Map(ledger.records);
  for (const [valveId, patch] of edits) {
    const record = records.get(valveId);
    if (record === undefined) continue;
    const patched = Object.entries({ ...record.originals, ...patch });
    const originals: ValveRecord["originals"] = Object.fromEntries(
      patched.filter(([, value]) => value !== undefined),
    );
    records.set(valveId, { ...record, originals });
  }
  return { ...ledger, records };
}

/** The ledger with each valve's `open_window` original recorded (W8); itself when there is none. */
function withOpenWindowOriginals(ledger: Ledger, originals: ReadonlyMap<string, Toggle>): Ledger {
  return withOriginalEdits(
    ledger,
    new Map([...originals].map(([valveId, value]) => [valveId, { open_window: value }])),
  );
}

/** Drops later problems with an id already listed. */
function unique(problems: readonly Problem[]): readonly Problem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const id = problemId(p);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The stored config with every release ordered after `nowMs` (the clock ran fast) ordered at
 * `nowMs`; undefined when there is none.
 */
function clampReleases(stored: StoredConfig | undefined, nowMs: number): StoredConfig | undefined {
  if (stored === undefined) return undefined;
  if (![...stored.releasing.values()].some((orderedAt) => orderedAt > nowMs)) return undefined;
  const releasing = new Map<string, number>();
  for (const [valveId, orderedAt] of stored.releasing) {
    releasing.set(valveId, Math.min(orderedAt, nowMs));
  }
  return { ...stored, releasing };
}

/** The resolved rooms (none when unlinked) and each valve's membership over them. */
export function membershipsOf(
  world: World,
): Readonly<{ rooms: readonly Room[]; kinds: ReadonlyMap<string, Membership> }> {
  const rooms = roomsOf(world.configState, world.stored, world.house);
  const kinds = memberships(world.configState, world.stored, world.ledger, rooms, world.house.kind);
  return { rooms: rooms ?? [], kinds };
}

/**
 * One control step: `reconcile` first (joins, releases, the saved membership), then the control
 * over the world with the reconciliation's stored config and ledger. The effects are the
 * reconciliation's followed by the control's, so a joining valve's record is saved before any
 * write reaches it.
 */
export function tick(given: World): TickResult {
  const nowMs = given.now.epochMilliseconds;
  const clamp = clampReleases(given.stored, nowMs);
  const world: World = clamp === undefined ? given : { ...given, stored: clamp };
  const reconciled = reconcile(world);
  const result = control(
    { ...world, stored: reconciled.stored, ledger: reconciled.ledger },
    clamp !== undefined,
    reconciled.pending,
  );
  return { ...result, effects: [...reconciled.effects, ...result.effects] };
}

/**
 * Asks a valve that waits to join and is not observable to report, paced as for a managed valve.
 * Returns its memory (undefined when it has none and is not asked) and the ask.
 */
function askPending(
  ctx: Context,
  valveId: string,
  view: DeviceView | undefined,
  live: Liveness,
): Readonly<{ vm: ValveMemory | undefined; action: Effect | undefined }> {
  const { world, nowMs } = ctx;
  const old = world.memory.valves.get(valveId);
  const spec = view?.spec;
  if (view === undefined || spec === undefined || isObservable(view)) {
    return { vm: old, action: undefined };
  }
  const vm = old ?? startMemory(world, valveId, spec);
  const canRead = transportUsable(world, view, valveId) && live !== "silent";
  const readable = spec.groups.some((g) => g.readable);
  if (!canRead || !readable || !mayAsk(vm, nowMs)) return { vm: old, action: undefined };
  return { vm: chargeAsk(vm, spec, nowMs), action: { kind: "refresh", valveId, days: false } };
}

/** The control over a reconciled world; `clamped` says a release order was clamped to now. */
function control(world: World, clamped: boolean, pending: readonly Pending[]): TickResult {
  const nowMs = world.now.epochMilliseconds;
  const { rooms: resolved, kinds } = membershipsOf(world);
  const stored = world.stored;
  const held = stored?.config.settings.holdWrites === true;
  const config = world.configState === "ok" ? stored?.config : undefined;
  const unstepped = nextThermostats(world, config, resolved, kinds, nowMs);
  const view = config === undefined ? undefined : seasonView(config, world, unstepped, nowMs);
  const gated = withGate(unstepped, view);
  // The house step runs once, after the season view, while the config and the state are readable.
  const house =
    config === undefined || gated === undefined
      ? undefined
      : stepHouseMode(config, world, gated, nowMs);
  const expired = house?.state ?? gated;
  const occupied = house?.status.verdict.occupied ?? true;
  const { plans: planned, trails } =
    config === undefined || view === undefined
      ? { plans: new Map<string, RoomPlan>(), trails: NO_TRAILS }
      : planRooms(config, resolved, world, nowMs, expired, view, occupied);
  const judging = judgeRooms(world, planned, kinds, expired, nowMs);
  const plans = stepRooms(judging.plans, planned, nowMs);
  const roomOf = roomOfValves(resolved);
  const { unseenSince, seen } = presenceSight(world, config, nowMs);
  const ctx: Context = { world, nowMs, held, config, houseMode: house?.status.mode, seen };
  const expectations = new Map<string, ValveExpectation>();
  const originals = new Map<string, Toggle>();
  const lockEdits = new Map<string, OriginalsPatch>();
  const noteLockEdit = (valveId: string, edit: LockEdit): void => {
    if (edit.kind === "keep") return;
    lockEdits.set(valveId, { child_lock: edit.kind === "capture" ? edit.value : undefined });
  };

  const valves = new Map<string, ValveMemory>();
  const statuses = new Map<string, ValveStatus>();
  const valveEffects: Effect[] = [];
  const valveProblems: Problem[] = [];
  const sights = new Map<string, ScheduleSight>();
  const finished: string[] = [];
  const strays: string[] = [];

  for (const valveId of [...kinds.keys()].sort()) {
    const kind = kinds.get(valveId);
    if (kind === undefined) continue;
    const view = world.devices.get(valveId);
    const transport = transportOf(valveId);
    const status = (fields: Partial<ValveStatus>, budgetIsWaiting = false): void => {
      const built = {
        valveId,
        name: view?.name ?? valveId,
        membership: kind,
        liveness: "unknown" as Liveness,
        ...readingsOf(view?.state),
        target: undefined,
        sync: valveSync(kind, held, false, false, false),
        heatNetwork: undefined,
        heatNetworkSource: undefined,
        ...fields,
      };
      statuses.set(valveId, {
        ...built,
        syncReason: valveSyncReason(built.sync, built.liveness === "silent", budgetIsWaiting),
      });
    };

    if (kind === "stray") {
      strays.push(valveId);
      continue;
    }
    if (kind === "pending") {
      const live = valveLiveness(world, valveId, view?.state, nowMs);
      const asked = askPending(ctx, valveId, view, live);
      if (asked.vm !== undefined) valves.set(valveId, asked.vm);
      if (asked.action !== undefined) valveEffects.push(asked.action);
      status({ liveness: live });
      continue;
    }
    if (kind === "orphan" || kind === "frozen") {
      if (kind === "orphan") valveProblems.push(problemValveOrphan(valveId));
      status({ liveness: valveLiveness(world, valveId, view?.state, nowMs) });
      continue;
    }

    const old = world.memory.valves.get(valveId);
    const spec = view?.spec;
    const plan = kind === "managed" ? plans.get(roomOf.get(valveId) ?? "") : undefined;
    // Each managed valve of a planned room belongs to a heat network, or raises a problem (D29).
    const membership =
      plan === undefined || config === undefined
        ? undefined
        : valveHeatNetwork(valveId, plan.room, config);
    const network: Partial<ValveStatus> = {
      heatNetwork: membership?.networkId,
      heatNetworkSource: membership?.source,
    };
    if (plan !== undefined && membership === undefined) {
      valveProblems.push(problemValveNoHeatNetwork(valveId));
    }
    if (view === undefined || spec === undefined || (kind === "managed" && plan === undefined)) {
      if (old !== undefined) valves.set(valveId, old);
      // `off` drops the original of a valve it cannot see too (C4).
      if (plan !== undefined) {
        const record = world.ledger?.records.get(valveId);
        const lock = childLockFor(plan.room, ctx.houseMode, ctx.seen, undefined, record);
        noteLockEdit(valveId, lock.edit);
      }
      const unsupported = view === undefined || spec === undefined;
      if (
        kind === "managed" &&
        unsupported &&
        linkUp(world, transport) &&
        !hasFault(world, transport)
      ) {
        valveProblems.push(problemValveUnsupported(valveId));
      }
      if (kind === "releasing") {
        const orderedAt = stored?.releasing.get(valveId);
        if (orderedAt !== undefined && nowMs - orderedAt > RELEASE_STALLED_AFTER_MS) {
          valveProblems.push(problemReleaseStalled(valveId));
        }
      }
      status(network);
      continue;
    }

    const run = runValve(ctx, valveId, kind, view, spec, plan, judging.valves.get(valveId));
    valves.set(valveId, run.vm);
    if (run.expectation !== undefined) expectations.set(valveId, run.expectation);
    if (run.openWindowOriginal !== undefined) originals.set(valveId, run.openWindowOriginal);
    noteLockEdit(valveId, run.lockEdit);
    if (run.push !== undefined) valveEffects.push(run.push);
    if (run.action !== undefined) valveEffects.push(run.action);
    if (run.finished) finished.push(valveId);
    if (kind === "managed" && run.schedule !== undefined) sights.set(valveId, run.schedule);
    valveProblems.push(...run.problems);
    const notHoldingGroups = notHolding(run.vm, nowMs);
    for (const group of notHoldingGroups) {
      valveProblems.push(problemSettingNotHolding(valveId, group));
    }
    status(
      {
        liveness: run.live,
        target: kind === "managed" ? run.target : undefined,
        sync: valveSync(kind, held, run.verified, run.pending, notHoldingGroups.length > 0),
        ...network,
      },
      run.budgetRefused,
    );
  }

  const saves: Effect[] = [];
  const edited = originals.size > 0 || lockEdits.size > 0;
  if ((finished.length > 0 || edited) && world.ledger !== undefined) {
    let ledger = withOriginalEdits(withOpenWindowOriginals(world.ledger, originals), lockEdits);
    for (const valveId of finished) ledger = withoutRecord(ledger, valveId, nowMs, false);
    saves.push({ kind: "saveLedger", ledger }, { kind: "writeOriginalsCopy", ledger });
  }
  const dropped = [...finished, ...strays];
  if (stored !== undefined && (dropped.length > 0 || clamped)) {
    const releasing = new Map(stored.releasing);
    for (const valveId of dropped) releasing.delete(valveId);
    saves.push({ kind: "saveConfig", stored: { ...stored, releasing } });
  }

  const season =
    config === undefined || view === undefined
      ? undefined
      : seasonStatus(config, world, view, nowMs);
  const heat = stepHeat(world, config, expired, plans, kinds, statuses, season, held, nowMs);

  const rooms = new Map<string, RoomStatus>();
  const roomMemory = new Map<string, RoomMemory>();
  const roomProblemList: Problem[] = [];
  for (const plan of plans.values()) {
    roomMemory.set(plan.room.id, plan.rm);
    roomProblemList.push(...roomProblems(plan, world));
    const valveStatuses = plan.room.valves.flatMap((ref) => {
      const found = statuses.get(ref.valveId);
      return found === undefined ? [] : [found];
    });
    rooms.set(
      plan.room.id,
      roomStatus(
        plan.room,
        plan.week,
        plan.temperature,
        plan.fresh,
        valveStatuses,
        world.now,
        plan.thermostat,
        overrideLimits(roomLimits(roomSpecs(world, plan.room, kinds)), plan.room.limits),
        windowStatus(
          plan.window.opening,
          plan.window.sense.contacts,
          plan.window.holdsValves,
          plan.window.sense.settings,
          plan.thermostat,
          nowMs,
        ),
        plan.season.status,
        plan.house.status,
        heat.requests.get(plan.room.id),
      ),
    );
  }

  const houseProblems: Problem[] = pending.map(problemValvePending);
  if (world.house.kind === "live") {
    for (const valveId of world.house.notInHa) houseProblems.push(problemValveNotInHa(valveId));
  }
  if (config !== undefined) {
    const outdoor = config.settings.seasons.outdoor;
    houseProblems.push(...outdoorProblems(outdoor, world.outdoor, houseFrozen(world), nowMs));
    const { presence, vacation } = config.settings.houseModes;
    houseProblems.push(...presenceProblems(presence, world.presence, houseFrozen(world)));
    houseProblems.push(...calendarProblems(vacation, world.calendar, houseFrozen(world), nowMs));
  }

  const prune =
    world.house.kind === "live" && config !== undefined
      ? new Set(resolved.map((room) => room.id))
      : undefined;
  const commit =
    expired === undefined
      ? undefined
      : committed(
          expired,
          plans,
          expectations,
          kinds,
          prune,
          heat.heatOutputs ?? expired.heatOutputs,
        );
  const batteryStepped = stepBatteries(world, kinds);
  const contactBatteryStepped = stepContactBatteries(world);
  const warmingStepped = stepWarming(world, plans, kinds, statuses, heat.networks);
  const scheduleStepped = stepSchedule(world, sights);
  const problemList = unique([
    ...systemProblems(world, kinds),
    ...roomProblemList,
    ...houseProblems,
    ...heat.problems,
    ...valveProblems,
    ...batteryStepped.problems,
    ...contactBatteryStepped.problems,
    ...warmingStepped.problems,
    ...scheduleStepped.problems,
  ]);
  // Notices are planned last, from the final problem list and the runtime's own (plan 4b, I2).
  // They need the state file to keep what was tried; how much of the list they may act on is
  // `noticeScope`'s (T10-4, F1).
  const noticeProblems = [...problemList, ...world.runtimeProblems];
  const noticePlan =
    commit === undefined
      ? undefined
      : planNotices(
          noticeProblems,
          noticeScope(noticeProblems, world.house, world.startedAt, nowMs),
          commit.state.notices,
          world.noticeOutcomes,
          config?.settings.notifications ?? DEFAULT_NOTIFICATIONS,
          { services: world.notifyServices, reloadedAt: world.haReloadedAt },
          nowMs,
        );
  const thermostats =
    commit === undefined || noticePlan === undefined || noticePlan.state === commit.state.notices
      ? commit?.state
      : { ...commit.state, notices: noticePlan.state };
  const save: Effect[] =
    thermostats === undefined || thermostats === world.thermostats
      ? []
      : [{ kind: "saveThermostats", state: thermostats }];
  const notices: Effect[] = [];
  for (const plan of plans.values()) {
    const roomId = plan.room.id;
    if (plan.window.limitReached) notices.push({ kind: "notifyWindowOpen", roomId });
    if (plan.window.dismissed) notices.push({ kind: "dismissWindowOpen", roomId });
  }
  for (const roomId of commit?.dismissed ?? []) {
    notices.push({ kind: "dismissWindowOpen", roomId });
  }
  // H14: the Away notice goes out after the save that holds `notifiedAt`.
  if (house?.notice !== undefined) notices.push(house.notice);
  return {
    memory: {
      valves,
      rooms: roomMemory,
      trails,
      heat: heat.memory,
      health: {
        ...world.memory.health,
        battery: batteryStepped.memory,
        contactBattery: contactBatteryStepped.memory,
        schedule: scheduleStepped.memory,
        warming: warmingStepped.memory,
      },
      unseenSince,
    },
    effects: orderEffects({
      saves,
      valve: valveEffects,
      state: save,
      notices,
      heat: heat.effects,
      problemNotices: noticePlan?.effects ?? [],
    }),
    rooms,
    problems: unique([...problemList, ...(noticePlan?.problems ?? [])]),
    pending,
    thermostats,
    season,
    house: house?.status,
    heat: heat.networks,
  };
}

// Preview ----------------------------------------------------------------------------------------

function currentOf(state: DeviceState, values: SettingValues): SettingValues {
  const current: Partial<Record<SettingKey, SettingValue>> = {};
  for (const key of Object.keys(values) as SettingKey[]) {
    const observed = state.values[key];
    if (observed !== undefined) current[key] = observed;
  }
  return current;
}

/**
 * The writes `tick` would make for every managed or releasing valve with a spec, ignoring
 * pacing, hold, links and liveness, with pushes assumed sent and each mark satisfied once; days
 * written to a valve that reads them back still wait for their answer. Room states are the current
 * ones after expiry, with the gate, the house's mode, the window step, the season hold and the
 * house hold applied (nothing is saved); the settle rule holds as in `tick`.
 */
export function preview(world: World): readonly PlannedWrite[] {
  const nowMs = world.now.epochMilliseconds;
  const { rooms: resolved, kinds } = membershipsOf(world);
  const config = world.configState === "ok" ? world.stored?.config : undefined;
  const unstepped = nextThermostats(world, config, resolved, kinds, nowMs);
  const view = config === undefined ? undefined : seasonView(config, world, unstepped, nowMs);
  const gated = withGate(unstepped, view);
  // The house step as in tick, so a preview right after a mode change plans what the tick does.
  const house =
    config === undefined || gated === undefined
      ? undefined
      : stepHouseMode(config, world, gated, nowMs);
  const thermostats = house?.state ?? gated;
  const occupied = house?.status.verdict.occupied ?? true;
  const planned =
    config === undefined || view === undefined
      ? new Map<string, RoomPlan>()
      : planRooms(config, resolved, world, nowMs, thermostats, view, occupied).plans;
  // The window step, the season hold and the house hold as in tick, with no change judged.
  const plans = stepRooms(planned, planned, nowMs);
  const { seen } = presenceSight(world, config, nowMs);
  const roomOf = roomOfValves(resolved);
  const writes: PlannedWrite[] = [];
  for (const valveId of [...kinds.keys()].sort()) {
    const kind = kinds.get(valveId);
    if (kind !== "managed" && kind !== "releasing") continue;
    const view = world.devices.get(valveId);
    const spec = view?.spec;
    if (view === undefined || spec === undefined) continue;
    const plan = kind === "managed" ? plans.get(roomOf.get(valveId) ?? "") : undefined;
    const record = world.ledger?.records.get(valveId);
    if (kind === "managed" ? plan === undefined : record === undefined) continue;
    const lock =
      plan === undefined
        ? undefined
        : childLockFor(plan.room, house?.status.mode, seen, view, record);
    let state = view.state ?? newState(nowMs);
    // Groups asserted too long ago are marked, as in tick.
    let vm = markByAge(
      world.memory.valves.get(valveId) ?? newValveMemory(spec, nowMs),
      spec,
      nowMs,
    );
    for (let round = 0; round < PREVIEW_ROUNDS; round++) {
      let desired: Desired = {};
      let matches: boolean | undefined;
      let correction: ThermostatWanted | undefined;
      if (plan !== undefined) {
        const source = !spec.externalSensor
          ? undefined
          : plan.fresh === "stale" || plan.fresh === "no_sensors"
            ? "internal"
            : "external";
        [desired, vm] = managedFor(spec, plan.week, state, source, vm);
        const expectation = world.thermostats?.valves.get(valveId);
        const judged = judgedValve(valveId, spec, plan, state, vm, expectation, world.now);
        const part = thermostatPart(spec, plan, judged, state, vm, world.now);
        const own = {
          ...part.desired,
          ...openWindowFor(spec, record, plan.room, state),
          ...childLockDesired(lock),
        };
        desired = { ...desired, ...own };
        vm = noteAll(vm, spec, own);
        matches = part.matches;
        correction = part.correction;
      } else if (record !== undefined) {
        desired = releaseDesired(spec, record);
        vm = noteAll(vm, spec, desired);
      }
      const settling = plan?.settling === true;
      const first = candidates(spec, forWrite(desired, correction), state, vm, true, matches).find(
        (s) => !(settling && s.group === "thermostat"),
      );
      if (first === undefined) break;
      writes.push({ valveId, values: first.values, current: currentOf(state, first.values) });
      state = { ...state, values: { ...state.values, ...first.values } };
      // The copy records the write, so a write-only group counts as written. Days read back wait
      // for their answer, as in tick: the week stays unconfirmed (the valve takes its new point
      // by itself, M1).
      const charged = charge(vm, first.group, nowMs, first.marked);
      vm =
        first.group === "schedule" && readBack(spec)
          ? awaitDays(charged, nowMs)
          : withoutMark(charged, first.group);
    }
  }
  return writes;
}

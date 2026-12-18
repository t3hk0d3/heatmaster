import { SCHEDULE_SKEW_MS } from "../desired.ts";
import {
  SCHEDULE_LOOKBACK_MS,
  pointChangeBetween,
  scheduleStep,
  stepBattery,
  warmingStep,
} from "../health.ts";
import type { BatteryLevel, ScheduleCheck, Warming } from "../health.ts";
import { runningValves } from "../heat-demand.ts";
import type { Membership } from "../ledger.ts";
import {
  problemConfigUnreadable,
  problemRoomNotWarming,
  problemValveOffSchedule,
  problemContactBatteryLow,
  problemValveBatteryLow,
  problemHaLinkRequired,
  problemLedgerUnreadable,
  problemLinkDown,
  problemNoSchedule,
  problemRoomsFrozen,
  problemStateUnreadable,
  problemTransportUnusable,
} from "../status.ts";
import type { HeatNetworkStatus, Problem, ValveStatus } from "../status.ts";
import { heatValves } from "./heat.ts";
import type { RoomPlan } from "./rooms.ts";
import type { ScheduleSight } from "./valve.ts";
import { transportOf } from "./world.ts";
import type { World } from "./world.ts";

/**
 * The warming check for every planned room (plan 4b, check 3): each room's window stepped by the
 * `running` readings of its live valves whose own reading is plausible (`runningValves`, F8). A
 * room is judged unless it has a window opening, is off, is held by its season, has no
 * temperature, or a network of its valves has outputs and is decided off. Rooms that are no longer
 * planned lose their window.
 */
export function stepWarming(
  world: World,
  plans: ReadonlyMap<string, RoomPlan>,
  kinds: ReadonlyMap<string, Membership>,
  statuses: ReadonlyMap<string, ValveStatus>,
  networks: readonly HeatNetworkStatus[] | undefined,
): Readonly<{ memory: ReadonlyMap<string, Warming>; problems: readonly Problem[] }> {
  const decidedOff = new Set(
    (networks ?? []).flatMap((n) => (n.outputs.length > 0 && !n.on ? [n.networkId] : [])),
  );
  const memory = new Map<string, Warming>();
  const problems: Problem[] = [];
  for (const [roomId, plan] of plans) {
    const managed = plan.room.valves.filter(({ valveId }) => kinds.get(valveId) === "managed");
    // As the heat request reads them: a silent or implausible valve's running state does not count.
    const running =
      runningValves(plan.temperature.value, heatValves(world, plan, kinds, statuses)).length > 0;
    const offBoiler = managed.some(({ valveId }) => {
      const network = statuses.get(valveId)?.heatNetwork;
      return network !== undefined && decidedOff.has(network);
    });
    const temperature = plan.temperature.value;
    const judged =
      plan.window.opening === undefined &&
      plan.thermostat?.kind !== "off" &&
      !plan.season.holdsValves &&
      temperature !== undefined &&
      !offBoiler;
    const step = warmingStep(
      world.memory.health.warming.get(roomId),
      { judged, running, temperature },
      world.now.epochMilliseconds,
    );
    if (step.warming !== undefined) memory.set(roomId, step.warming);
    if (step.problem && step.warming !== undefined && temperature !== undefined) {
      problems.push(problemRoomNotWarming(roomId, temperature - step.warming.startC));
    }
  }
  return { memory, problems };
}

/**
 * The schedule check for every managed valve of a planned room that is observed (plan 4b, check
 * 2): each valve's check stepped by the point its week changed at since the last tick and what it
 * shows. A valve without a check starts one with no point due and no misses (a restart starts
 * afresh). Valves that are no longer managed or planned lose their check; one that is briefly not
 * observed keeps it. The problem names the newest miss's value and what the valve showed then.
 */
export function stepSchedule(
  world: World,
  sights: ReadonlyMap<string, ScheduleSight>,
): Readonly<{ memory: ReadonlyMap<string, ScheduleCheck>; problems: readonly Problem[] }> {
  const nowMs = world.now.epochMilliseconds;
  const memory = new Map<string, ScheduleCheck>();
  const problems: Problem[] = [];
  for (const [valveId, sight] of sights) {
    const old = world.memory.health.schedule.get(valveId);
    const from = Math.max(old?.checkedAt ?? nowMs, nowMs - SCHEDULE_LOOKBACK_MS);
    const found =
      old === undefined || !sight.judged
        ? undefined
        : pointChangeBetween(
            sight.days,
            Temporal.Instant.fromEpochMilliseconds(from).toZonedDateTimeISO(world.now.timeZoneId),
            world.now,
          );
    // The week the valve was just written carries this point: it may take it late (Review Focus
    // 4). The grace follows the point, not the moment the valve's report arrives.
    const written = sight.scheduleWrittenAt;
    const excused = (point: { at: number } | undefined): boolean =>
      point !== undefined &&
      written !== undefined &&
      point.at >= written &&
      point.at <= written + SCHEDULE_SKEW_MS;
    const change = excused(found) ? undefined : found;
    const judged = sight.judged && !excused(change ?? old?.due);
    const step = scheduleStep(
      old,
      {
        change,
        heardAt: sight.heardAt,
        setpoint: sight.seen.setpoint,
        mode: sight.seen.mode,
        judged,
        deferred: sight.deferred,
        echo: sight.echo,
      },
      nowMs,
    );
    memory.set(valveId, step.check);
    const miss = step.check.lastMiss;
    if (step.problem && miss?.shown !== undefined) {
      problems.push(problemValveOffSchedule(valveId, miss.expected, miss.shown));
    }
  }
  return { memory, problems };
}

export function systemProblems(world: World, kinds: ReadonlyMap<string, Membership>): Problem[] {
  const problems: Problem[] = [];
  const recorded = (world.ledger?.records.size ?? 0) > 0;
  const configUnreadable =
    world.configState === "unreadable" ||
    (world.configState === "ok" && world.stored === undefined) ||
    (world.configState === "empty" && recorded);
  if (configUnreadable) problems.push(problemConfigUnreadable());
  if (world.ledger === undefined) problems.push(problemLedgerUnreadable());
  if (world.thermostats === undefined) problems.push(problemStateUnreadable());
  const house = world.house;
  if (house.kind === "unlinked") problems.push(problemHaLinkRequired());
  if (house.kind === "frozen") problems.push(problemRoomsFrozen(house.reason));
  const hasRoom = house.kind !== "unlinked" && (house.membership?.rooms.size ?? 0) > 0;
  if (world.configState === "ok" && world.stored?.config.schedules.length === 0 && hasRoom) {
    problems.push(problemNoSchedule());
  }
  for (const link of Object.keys(world.links).sort()) {
    if (world.links[link] === false) problems.push(problemLinkDown(link));
  }
  const transports = new Set([...kinds.keys()].map(transportOf));
  for (const transport of Object.keys(world.transportFaults).sort()) {
    const reason = world.transportFaults[transport];
    if (reason !== undefined && transports.has(transport)) {
      problems.push(problemTransportUnusable(transport, reason));
    }
  }
  return problems;
}

/**
 * The battery levels of the managed valves, each stepped by its valve's reading, and a problem for
 * each low level the valve shows a reading for.
 */
export function stepBatteries(
  world: World,
  kinds: ReadonlyMap<string, Membership>,
): Readonly<{ memory: ReadonlyMap<string, BatteryLevel>; problems: readonly Problem[] }> {
  const batteryReadings = new Map<string, number | undefined>();
  for (const [valveId, kind] of kinds) {
    if (kind === "managed") {
      batteryReadings.set(valveId, world.devices.get(valveId)?.state?.readings.battery);
    }
  }
  const battery = stepBattery(world.memory.health.battery, batteryReadings);
  const batteryProblems: Problem[] = [];
  for (const [valveId, level] of battery) {
    const reading = batteryReadings.get(valveId);
    // A level kept while the valve reports no battery has no reading to show.
    if (reading !== undefined)
      batteryProblems.push(problemValveBatteryLow(valveId, level, reading));
  }
  return { memory: battery, problems: batteryProblems };
}

/**
 * The battery levels of the configured contacts, each stepped by its contact's reading, and a
 * problem for each low level the contact shows a reading for. A contact no longer in the map
 * loses its level.
 */
export function stepContactBatteries(
  world: World,
): Readonly<{ memory: ReadonlyMap<string, BatteryLevel>; problems: readonly Problem[] }> {
  const readings = world.contactBatteries;
  const battery = stepBattery(world.memory.health.contactBattery, readings);
  const problems: Problem[] = [];
  for (const [contactId, level] of battery) {
    const reading = readings.get(contactId);
    // A level kept while the contact reports no battery has no reading to show.
    if (reading !== undefined) problems.push(problemContactBatteryLow(contactId, level, reading));
  }
  return { memory: battery, problems };
}

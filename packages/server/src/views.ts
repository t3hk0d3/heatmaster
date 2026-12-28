/** Formatting only: a Snapshot or a ChangePlan becomes the JSON shapes of `wire.ts`. */

import {
  IMPLICIT_HEAT_NETWORK,
  PROBLEM_FIXES,
  contactId,
  describeValue,
  findProfile,
  groupOf,
  problemId,
  sensorId,
} from "@heatmaster/core";
import type {
  ChangePlan,
  ContactView,
  Evidence,
  HaChange,
  HaChangeView,
  HeatNetworkStatus,
  HeatNetworkView,
  HeatRequestView,
  HouseStatus,
  HouseView,
  JoiningView,
  OriginalView,
  Pending,
  PendingView,
  PlanView,
  Problem,
  ProblemView,
  RoomView,
  SeasonStatus,
  SeasonView,
  SensorSource,
  SensorView,
  SettingKey,
  StateView,
  Thermostat,
  ThermostatView,
  UnassignedValveView,
  ValveStatus,
  ValveView,
  WindowSettings,
  WindowSettingsView,
  WriteView,
} from "@heatmaster/core";
import type { DeviceSnapshot, HeatRequestSnapshot, RoomSnapshot, Snapshot } from "./runtime.ts";
import { TEXTS, type NoticeWords, type ServerTexts } from "./texts/texts.ts";

/** An object without the keys whose value is undefined: in the wire shapes a left-out key is unknown. */
function present<T extends object>(fields: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

const HA_PREFIX = "ha:";

/** Home Assistant's name of an entity (an id without `ha:`), when the snapshot holds one. */
function entityName(snapshot: Snapshot, entityId: string): string | undefined {
  return Object.hasOwn(snapshot.entityNames, entityId) ? snapshot.entityNames[entityId] : undefined;
}

/** The name of a sensor or contact ref: Home Assistant's name of its entity, else the ref. */
function refName(snapshot: Snapshot, ref: string): string {
  return (
    (ref.startsWith(HA_PREFIX) ? entityName(snapshot, ref.slice(HA_PREFIX.length)) : undefined) ??
    ref
  );
}

function byId<T>(id: (item: T) => string): (a: T, b: T) => number {
  return (a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0);
}

function thermostatView(thermostat: Thermostat): ThermostatView {
  if (thermostat.kind === "schedule") return { kind: "schedule" };
  const { kind, rule, endsAt, origin, since } = thermostat;
  return present<ThermostatView>({
    kind,
    target: thermostat.kind === "override" ? thermostat.target : undefined,
    preset: thermostat.kind === "override" ? thermostat.preset : undefined,
    rule,
    endsAt,
    origin: present({ source: origin.source, valveId: origin.valveId }),
    since,
  });
}

function windowSettingsView(settings: WindowSettings): WindowSettingsView {
  return { ...settings, limitMs: settings.limitMs ?? null };
}

function seasonView(status: SeasonStatus): SeasonView {
  const { outdoor } = status;
  return present<SeasonView>({
    season: status.season,
    forced: status.forced !== undefined,
    forcedUntil: status.forced?.until,
    nextChange: status.nextChange,
    heatingAllowed: status.heating.allowed,
    reason: status.heating.reason,
    since: status.heating.since,
    gate: status.gate?.state,
    outdoor: present<SeasonView["outdoor"]>({
      source: outdoor.source,
      celsius: outdoor.celsius,
      lowest: outdoor.lowest,
      samples: outdoor.samples,
      method: outdoor.method,
      windowMs: outdoor.windowMs,
      state: outdoor.state,
    }),
  });
}

function houseView(status: HouseStatus): HouseView {
  const { verdict, calendar } = status;
  return present<HouseView>({
    mode: status.mode,
    since: status.since,
    reason: status.reason,
    forced: status.forced !== undefined,
    forcedRule: status.forced?.rule,
    planned:
      status.planned === undefined
        ? undefined
        : { from: status.planned.from, until: status.planned.until },
    occupied: verdict.occupied,
    tracked: verdict.tracked,
    home: verdict.home,
    emptySince: status.emptySince,
    trackers: verdict.trackers.map(({ ref, status: tracker, countsHome }) =>
      present<HouseView["trackers"][number]>({ ref, status: tracker, countsHome }),
    ),
    keepHome: verdict.keepHome.map(({ ref, on }) =>
      present<HouseView["keepHome"][number]>({ ref, on }),
    ),
    awayEndsAt: status.awayEndsAt,
    pausedUntil: status.pausedUntil,
    warmUntil: status.warmUntil,
    vacationEnd: status.vacationEnd,
    // The only place the title leaves the server by (H16).
    calendar:
      calendar === undefined
        ? undefined
        : present<NonNullable<HouseView["calendar"]>>({
            title: calendar.event.title,
            from: calendar.event.from,
            until: calendar.until,
            startedAt: calendar.startedAt,
          }),
    calendarRead: status.calendarRead,
  });
}

function heatNetworkName(
  network: Readonly<{ networkId: string; name: string }>,
  language: Snapshot["language"],
): string {
  return network.networkId === IMPLICIT_HEAT_NETWORK
    ? TEXTS[language].houseNetworkName
    : network.name;
}

function heatRequestView(request: HeatRequestSnapshot): HeatRequestView {
  return present<HeatRequestView>({
    calling: request.calling,
    reason: request.reason,
    counted: request.counted,
    heldOff: request.heldOff,
    undecided: request.undecided,
    networks: request.networks,
    implausible: request.implausible,
  });
}

function heatNetworkView(
  network: HeatNetworkStatus,
  language: Snapshot["language"],
): HeatNetworkView {
  return {
    id: network.networkId,
    name: heatNetworkName(network, language),
    implicit: network.implicit,
    armed: network.armed,
    on: network.on,
    reason: network.reason,
    since: network.since,
    stale: network.stale,
    rooms: network.rooms.map(({ roomId, reason }) => ({ roomId, reason })),
    outputs: network.outputs.map((output) =>
      present<HeatNetworkView["outputs"][number]>({
        entity: output.entity,
        invert: output.invert,
        entityState: output.entityState,
      }),
    ),
  };
}

function sensorViews(room: RoomSnapshot, snapshot: Snapshot): SensorView[] {
  const used = new Set(room.status?.usedSensors ?? []);
  return room.sensors.map((sensor) => {
    const id = sensorId(sensor);
    const known = snapshot.sensors.find((candidate) => candidate.sensorId === id);
    return present<SensorView>({
      ref: sensor.ref,
      name: known?.name ?? refName(snapshot, sensor.ref),
      weight: sensor.weight,
      celsius: known?.celsius,
      seenAt: known?.seenAt,
      leftOut: !used.has(id),
    });
  });
}

function contactViews(room: RoomSnapshot, snapshot: Snapshot): ContactView[] {
  return room.contacts.map((contact) => {
    const id = contactId(contact);
    const known = snapshot.contacts.find((candidate) => candidate.contactId === id);
    return present<ContactView>({
      ref: contact.ref,
      name: refName(snapshot, contact.ref),
      role: contact.role,
      open: known?.open,
      battery: known?.battery,
    });
  });
}

function roomView(room: RoomSnapshot, snapshot: Snapshot): RoomView {
  const status = room.status;
  const concerns = (problem: Snapshot["problems"][number]): boolean => {
    const { kind, id } = problem.subject;
    if (kind === "room") return id === room.roomId;
    if (kind === "valve") return room.valveIds.includes(id);
    if (kind === "sensor") {
      return (
        room.sensors.some((sensor) => sensorId(sensor) === id) ||
        room.contacts.some((contact) => contactId(contact) === id)
      );
    }
    return false;
  };
  return present<RoomView>({
    roomId: room.roomId,
    name: room.name,
    managed: room.managed,
    scheduleId: room.scheduleId,
    scheduleName: room.scheduleName,
    currentTemperature: status?.currentTemperature,
    target: status?.target,
    nextChangeAt: status?.nextChangeAt,
    nextTarget: status?.nextTarget,
    mode: status?.mode,
    heating: status?.heating,
    sync: status?.sync ?? "unverified",
    degraded: status?.degraded ?? false,
    hasProblem: snapshot.problems.some(concerns),
    valveIds: room.valveIds,
    thermostat: status?.thermostat === undefined ? undefined : thermostatView(status.thermostat),
    minTemp: status?.limits?.min,
    maxTemp: status?.limits?.max,
    overrideEnd: status?.overrideEnd,
    overrideDurationMs: status?.overrideDurationMs,
    nextChangeEndAt: room.nextChangeEndAt,
    limits:
      room.limits === undefined ? undefined : { minC: room.limits.minC, maxC: room.limits.maxC },
    overrideMaxMs: room.overrideMaxMs,
    houseModes: room.houseModes,
    sensors: sensorViews(room, snapshot),
    contacts: contactViews(room, snapshot),
    window: status?.window,
    windowSettings: room.window === undefined ? undefined : windowSettingsView(room.window),
    season: status?.season,
    seasonOffSettings: room.seasonOff,
    house: status?.house,
    houseModeChange: room.houseModeChange,
    childLock: status?.childLock,
    childLockSource: status?.childLockSource,
    childLockSetting: room.childLockSetting,
    presets: room.presets,
    presetTargets: room.presetTargets,
    heatRequest:
      status?.heatRequest === undefined ? undefined : heatRequestView(status.heatRequest),
  });
}

function problemName(
  problem: Snapshot["problems"][number],
  snapshot: Snapshot,
  devices: ReadonlyMap<string, DeviceSnapshot>,
): string {
  const { kind, id } = problem.subject;
  switch (kind) {
    case "room":
      return snapshot.rooms.find((room) => room.roomId === id)?.name ?? id;
    case "valve":
      return devices.get(id)?.name ?? id;
    case "sensor":
      return (
        snapshot.sensors.find((sensor) => sensor.sensorId === id)?.name ?? refName(snapshot, id)
      );
    case "area":
      return (
        snapshot.rooms.find((room) => room.roomId === id)?.name ?? snapshot.areaNames[id] ?? id
      );
    case "heat_network": {
      const network = snapshot.heat?.find((candidate) => candidate.networkId === id);
      return network === undefined ? id : heatNetworkName(network, snapshot.language);
    }
    case "entity":
      return entityName(snapshot, id) ?? id;
    case "label":
    case "system":
      return id;
  }
}

/** A text with each `{key}` place that the data holds replaced by its value. */
function fill(text: string, data: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (place, key: string) =>
    Object.hasOwn(data, key) ? (data[key] ?? place) : place,
  );
}

/** The words of the problem's kind, or of the case of it that its data names. */
function noticeWords({ kind, data }: Problem, texts: ServerTexts): NoticeWords {
  if (kind === "zone_missing" && data.zone === "near_home") return texts.nearZoneMissing;
  if (kind === "store_write_failed" && data.store === "state") {
    return data.writes === "held" ? texts.stateSaveHeld : texts.stateSaveFailed;
  }
  return texts.notices[kind];
}

/**
 * A problem's notice (plan 4b): title "Heatmaster: <problem title>", message "<subject name>:
 * <one-line description>" with the problem's values, in the snapshot's language.
 */
export function noticeText(
  problem: Problem,
  snapshot: Snapshot,
): Readonly<{ title: string; message: string }> {
  const devices = new Map(snapshot.devices.map((device) => [device.deviceId, device]));
  const texts = TEXTS[snapshot.language];
  const words = noticeWords(problem, texts);
  const data =
    problem.data.entities === undefined
      ? problem.data
      : { ...problem.data, entities: problem.data.entities.split(",").join(", ") };
  return {
    title: `Heatmaster: ${words.title}`,
    message: `${problemName(problem, snapshot, devices)}: ${fill(words.description, data)}`,
  };
}

function haChangeView(change: HaChange): HaChangeView {
  return {
    revision: change.revision,
    at: change.at,
    items: change.items.map((item) =>
      present<HaChangeView["items"][number]>({
        kind: item.kind,
        areaId: item.areaId,
        entityId: item.entityId,
        scheduleId: item.scheduleId,
        rule: item.rule,
        setting: item.setting,
        value: item.value,
      }),
    ),
  };
}

function pendingView(waiting: Pending, devices: ReadonlyMap<string, DeviceSnapshot>): PendingView {
  return {
    valveId: waiting.valveId,
    name: devices.get(waiting.valveId)?.name ?? waiting.valveId,
    roomId: waiting.roomId,
    reason: waiting.reason,
    unreadable: waiting.unreadable,
  };
}

/** What a valve reads from, as its reported sensor source says. */
const READS: Readonly<Record<SensorSource, "external" | "own">> = {
  external: "external",
  internal: "own",
};

export function stateView(snapshot: Snapshot): StateView {
  const devices = new Map(snapshot.devices.map((device) => [device.deviceId, device]));
  const roomOf = new Map<string, string>();
  const statusOf = new Map<string, ValveStatus>();
  for (const room of snapshot.rooms) {
    for (const valveId of room.valveIds) roomOf.set(valveId, room.roomId);
    for (const valve of room.status?.valves ?? []) statusOf.set(valve.valveId, valve);
  }

  const stranded = new Set(snapshot.stranded);
  const valveIds = new Set<string>(Object.keys(snapshot.memberships));
  for (const device of snapshot.devices) if (device.supported) valveIds.add(device.deviceId);
  const valves = [...valveIds].sort().map((valveId) => {
    const device = devices.get(valveId);
    const status = statusOf.get(valveId);
    return present<ValveView>({
      valveId,
      name: device?.name ?? valveId,
      modelId: device?.modelId,
      supported: device?.supported ?? false,
      roomId: roomOf.get(valveId),
      membership: Object.hasOwn(snapshot.memberships, valveId)
        ? snapshot.memberships[valveId]
        : undefined,
      stranded: stranded.has(valveId) ? true : undefined,
      liveness: status?.liveness,
      mode: status?.mode,
      setpoint: status?.setpoint,
      target: status?.target,
      sync: status?.sync,
      syncReason: status?.syncReason,
      battery: status?.battery,
      childLock: status?.childLock,
      heatNetwork: status?.heatNetwork,
      heatNetworkSource: status?.heatNetworkSource,
      firmware: device?.firmware,
      heardAt: device?.heardAt,
      reads: device?.sensorSource === undefined ? undefined : READS[device.sensorSource],
    });
  });

  const unassigned = snapshot.unassigned.toSorted(byId((v) => v.valveId)).map((valve) =>
    present<UnassignedValveView>({
      valveId: valve.valveId,
      name: valve.name,
      observed: valve.observed,
      liveness: valve.liveness,
      values: valve.values,
      reason: valve.reason,
    }),
  );

  // Ids are unique in the list: two failed label writes of one op on one subject share an id, and
  // the first one stays.
  const problems = snapshot.problems
    .filter(
      (problem, index) =>
        snapshot.problems.findIndex((other) => problemId(other) === problemId(problem)) === index,
    )
    .map((problem): ProblemView => ({
      kind: problem.kind,
      subject: problem.subject,
      severity: problem.severity,
      name: problemName(problem, snapshot, devices),
      data: problem.data,
      id: problemId(problem),
      fix: PROBLEM_FIXES[problem.kind] ?? null,
    }));

  return present<StateView>({
    revision: snapshot.revision,
    configState: snapshot.configState,
    house: snapshot.house,
    frozenReason: snapshot.houseFrozenReason,
    ledgerReadable: snapshot.ledgerReadable,
    originalsCopyRecords: snapshot.originalsCopyRecords,
    held: snapshot.held,
    language: snapshot.language,
    timeZone: snapshot.timeZone,
    links: snapshot.links,
    transportFaults: snapshot.transportFaults,
    rooms: snapshot.rooms.map((room) => roomView(room, snapshot)),
    unusedEntries: snapshot.unusedEntries,
    valves,
    unassigned,
    pending: snapshot.pending.map((waiting) => pendingView(waiting, devices)),
    problems,
    haChanges: snapshot.haChanges.map(haChangeView),
    schedules: snapshot.schedules,
    defaultScheduleId: snapshot.defaultScheduleId,
    presets: snapshot.presets,
    season: snapshot.season === undefined ? undefined : seasonView(snapshot.season),
    houseMode: snapshot.houseMode === undefined ? undefined : houseView(snapshot.houseMode),
    seasonsAndModes: snapshot.seasonsAndModes,
    settingNames: snapshot.settingNames,
    childLock: snapshot.childLock,
    heatNetworks: snapshot.heat?.map((network) => heatNetworkView(network, snapshot.language)),
  });
}

// ---- plans ---------------------------------------------------------------------------------------

function evidenceOf(device: DeviceSnapshot | undefined, setting: SettingKey): Evidence {
  if (device === undefined) return "none";
  const spec = findProfile(device.modelId, device.transport)?.spec;
  const group = groupOf(setting);
  return spec?.groups.find((candidate) => candidate.group === group)?.evidence ?? "none";
}

export function planView(plan: ChangePlan, applied: boolean, snapshot: Snapshot): PlanView {
  const devices = new Map(snapshot.devices.map((device) => [device.deviceId, device]));
  const nameOf = (valveId: string): string => devices.get(valveId)?.name ?? valveId;

  const joining = plan.joining.map((capture): JoiningView => {
    const device = devices.get(capture.valveId);
    const originals = (Object.keys(capture.originals) as SettingKey[]).map(
      (setting): OriginalView => ({
        setting,
        value: describeValue(setting, capture.originals[setting]),
        evidence: evidenceOf(device, setting),
      }),
    );
    return {
      valveId: capture.valveId,
      name: nameOf(capture.valveId),
      originals,
      unreadable: capture.unreadable,
    };
  });

  const writes = plan.writes.map((write): WriteView => {
    const settings = (Object.keys(write.values) as SettingKey[]).flatMap((setting) => {
      const to = write.values[setting];
      if (to === undefined) return [];
      const from = write.current[setting];
      return [
        from === undefined
          ? { setting, to: describeValue(setting, to) }
          : { setting, from: describeValue(setting, from), to: describeValue(setting, to) },
      ];
    });
    return { valveId: write.valveId, name: nameOf(write.valveId), settings };
  });

  return {
    applied,
    revision: plan.stored.revision,
    held: plan.stored.config.settings.holdWrites,
    joining,
    pending: plan.pending.map((waiting) => pendingView(waiting, devices)),
    writes,
  };
}

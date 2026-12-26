import { applyLabelOps } from "@heatmaster/core";
import type {
  CalendarReading,
  ContactInfo,
  ContactReading,
  HaSnapshot,
  HeatOutputReading,
  LabelOp,
  OutdoorReading,
  PresenceInput,
  SensorInfo,
} from "@heatmaster/core";
import type { Clock } from "../src/clock.ts";
import { HeatmasterError } from "../src/errors.ts";
import {
  HA_LABEL_TIMEOUT_MS,
  type HaAreaInfo,
  type HaEntityInfo,
  type HaEvent,
  type HaHouse,
  type HaLink,
  type HaLinkState,
  type HaSensor,
  type LabelWriteResult,
} from "../src/ha-link.ts";

export type StubHaLink = HaLink &
  Readonly<{
    /** Sets the state; `up` and `ready` follow from it unless `setReady` was called. */
    setState(state: HaLinkState): void;
    setReady(ready: boolean): void;
    setHouse(house: HaHouse | undefined): void;
    setSensor(entityId: string, sensor: HaSensor | undefined): void;
    setSensorInfo(entityId: string, info: SensorInfo): void;
    setContactInfo(entityId: string, info: ContactInfo): void;
    setContact(entityId: string, reading: ContactReading | undefined): void;
    /** From now on `notify` and `dismiss` reject with this message; undefined: they succeed. */
    failNotices(message: string | undefined): void;
    /** From now on `push` and `clearPush` reject with this code; undefined: they succeed. */
    failPushes(code: string | undefined): void;
    /** Every `push` and `clearPush` call, in order. */
    pushes(): readonly Readonly<{
      call: "push" | "clear";
      service: string;
      tag: string;
      title?: string;
      message?: string;
    }>[];
    /** What `notifyServices()` answers from now on (undefined at first). */
    setNotifyServices(services: ReadonlySet<string> | undefined): void;
    /** Every `notify` (`create`) and `dismiss` call, in order. */
    notices(): readonly Readonly<{
      service: "create" | "dismiss";
      id: string;
      title?: string;
      message?: string;
    }>[];
    setEntityName(entityId: string, name: string): void;
    setAreaName(areaId: string, name: string): void;
    /** What `snapshot()` answers from now on. */
    setSnapshot(snapshot: HaSnapshot | undefined): void;
    /** How many times `snapshot()` was called. */
    snapshotReads(): number;
    emit(event: HaEvent): void;
    /** Every set given to `watch`, oldest first. */
    watched(): readonly ReadonlySet<string>[];
    /** The entity of every `sensorInfo` call, in order. */
    infoCalls(): readonly string[];
    /** The valve addresses of every `sensorInfo` call, in order. */
    infoAddresses(): readonly ReadonlySet<string>[];
    started(): boolean;
    stopped(): boolean;
    /**
     * From now on an op for which `fail` gives a code fails with it and changes nothing. With
     * `timeout` or `link_down` the op was sent and got no answer (`unanswered`).
     */
    failLabels(fail: ((op: LabelOp) => string | undefined) | undefined): void;
    /**
     * From now on every batch answers only after HA_LABEL_TIMEOUT_MS on `clock`, as a link whose
     * Home Assistant never answers: its first reload times out, so no op is sent, each fails with
     * `timeout`, and nothing changes.
     */
    stallLabels(clock: Clock | undefined): void;
    /**
     * With false, from now on a batch's last reload gets no answer: `settled` is false, and the
     * snapshot and `loads()` stay as they were, whatever the ops did.
     */
    settleLabels(settle: boolean): void;
    /**
     * The next batch is carried out and announced (`registries_changed`) as usual, but its result
     * is held until the returned function is called.
     */
    holdLabels(): () => void;
    /** Runs at the start of every batch, before its first op: Home Assistant changed meanwhile. */
    onLabelBatch(run: (() => void) | undefined): void;
    /** The ops of every `writeLabels` call, oldest first. */
    labelBatches(): readonly (readonly LabelOp[])[];
    /** What `outdoor()` answers while a source is watched and the stub is up. */
    setOutdoor(reading: OutdoorReading): void;
    /** Every `watchOutdoor` call, oldest first. */
    outdoorWatches(): readonly Readonly<{ entityId: string | undefined; windowMs: number }>[];
    /** What `presence()` answers from now on. */
    setPresence(input: PresenceInput | undefined): void;
    /** Every `watchPresence` call, oldest first. */
    presenceWatches(): readonly PresenceWatch[];
    /** What `calendar()` answers from now on. */
    setCalendar(reading: CalendarReading | undefined): void;
    /** Every `watchCalendar` call, oldest first. */
    calendarWatches(): readonly CalendarWatchCall[];
    /** The state Home Assistant shows for an output entity; undefined: none set. */
    setHeatOutput(entityId: string, state: HeatOutputReading["state"] | undefined): void;
    /** Every set given to `watchHeatOutputs`, oldest first. */
    heatOutputWatches(): readonly ReadonlySet<string>[];
    /** Every `switchHeatOutput` call, oldest first. */
    switches(): readonly Readonly<{ entityId: string; on: boolean }>[];
    /** From now on `switchHeatOutput` rejects with this code; undefined: it succeeds. */
    failSwitches(code: string | undefined): void;
    /** Runs at every `switchHeatOutput` call, before it answers. */
    onSwitch(run: ((entityId: string, on: boolean) => void) | undefined): void;
    /** The groups `userGroups` answers for the user; undefined: not listed, so none. */
    setUserGroups(userId: string, groups: readonly string[] | undefined): void;
    /** The entities `entities` filters and sorts from now on. */
    setEntities(entities: readonly HaEntityInfo[]): void;
    /** The areas `areas` lists from now on; `createArea` adds to them. */
    setAreas(areas: readonly HaAreaInfo[]): void;
    /** What `contactBattery` answers for the entity; undefined: none. */
    setContactBattery(entityId: string, level: number | undefined): void;
    /**
     * From now on `assignValveArea` and `createArea` reject with `ha_write_failed` and this code
     * (and change nothing); undefined: they succeed.
     */
    failRegistryWrites(code: string | undefined): void;
    /** Every successful `assignValveArea` call, oldest first. */
    areaAssignments(): readonly Readonly<{ valveId: string; areaId: string }>[];
    /** The name of every successful `createArea` call, oldest first. */
    createdAreas(): readonly string[];
  }>;

export type PresenceWatch = Readonly<{
  trackers: readonly string[];
  keepHome: readonly string[];
  zones: readonly string[];
  nearZones: readonly string[];
}>;

export type CalendarWatchCall = Readonly<{
  entityId: string | undefined;
  timeZone: string;
  readTo: number | undefined;
}>;

const UNKNOWN_CONTACT: ContactInfo = { exists: false, isBinary: false };
const UNKNOWN: SensorInfo = { exists: false, isTemperature: false, onValve: false };
const NO_OUTDOOR: OutdoorReading = {
  samples: [],
  state: "missing",
  since: undefined,
  watchedAt: 0,
};

export const EMPTY_HA_SNAPSHOT: HaSnapshot = {
  areas: new Map(),
  valveAreas: new Map(),
  entities: new Map(),
  labels: new Map(),
};

const EMPTY_RESULT: LabelWriteResult = {
  done: [],
  failed: [],
  created: new Map(),
  unanswered: [],
  settled: false,
};
const UNANSWERED = new Set(["timeout", "link_down"]);

/** The labels an op needs to exist: a create earlier in its batch may not have given them. */
function reliesOn(op: LabelOp): readonly string[] {
  if (op.kind === "renameLabel") return [op.labelId];
  if (op.kind === "labelArea" || op.kind === "labelEntity") return op.add;
  return [];
}

/**
 * A new stub is up and ready, with no house, no sensors, no names and an empty snapshot. Like a
 * link whose full load is done, its `start` sends `link_up` at once while it is up and ready.
 *
 * `writeLabels` carries the ops out on the snapshot as Home Assistant would: a create of an id that
 * is taken gives `<id>_2` (`label_clash`, and the ops relying on it fail the same way), an area or
 * entity it does not have is `not_found`, and while it is not up every op fails with `link_down`.
 * When an op was done it sends `registries_changed`, then answers.
 *
 * `outdoor()` is undefined while no source is watched; else the reading `setOutdoor` gave (by
 * default `missing`, no sample, watched at 0), with its state `unknown` while the stub is not up.
 *
 * `presence()` answers what `setPresence` gave (undefined at first), whatever was watched; so does
 * `calendar()` with `setCalendar`.
 *
 * `heatOutputs()` answers the states `setHeatOutput` gave for the entities last given to
 * `watchHeatOutputs`, and nothing while the stub is not up. A `switchHeatOutput` that succeeds
 * turns an entity shown `on` or `off` to the state it asked for, as Home Assistant would.
 *
 * `notifyServices()` answers what `setNotifyServices` gave (undefined at first); `push` and
 * `clearPush` are recorded and succeed until `failPushes` gives a code.
 */
export function createStubHaLink(): StubHaLink {
  let state: HaLinkState = "up";
  let ready: boolean | undefined;
  let house: HaHouse | undefined;
  let snapshot: HaSnapshot | undefined = EMPTY_HA_SNAPSHOT;
  let snapshotReads = 0;
  let listener: ((event: HaEvent) => void) | undefined;
  const sensors = new Map<string, HaSensor>();
  const infos = new Map<string, SensorInfo>();
  const contactInfos = new Map<string, ContactInfo>();
  const contacts = new Map<string, ContactReading>();
  const noticeCalls: {
    service: "create" | "dismiss";
    id: string;
    title?: string;
    message?: string;
  }[] = [];
  let noticeFailure: string | undefined;
  const pushCalls: {
    call: "push" | "clear";
    service: string;
    tag: string;
    title?: string;
    message?: string;
  }[] = [];
  let pushFailure: string | undefined;
  let notifyServices: ReadonlySet<string> | undefined;
  const names = new Map<string, string>();
  const areas = new Map<string, string>();
  const watched: ReadonlySet<string>[] = [];
  const infoCalls: string[] = [];
  const infoAddresses: ReadonlySet<string>[] = [];
  let started = false;
  let stopped = false;
  let fail: ((op: LabelOp) => string | undefined) | undefined;
  let stall: Clock | undefined;
  let hold: Promise<void> | undefined;
  let beforeBatch: (() => void) | undefined;
  let settle = true;
  let loads = 0;
  const batches: (readonly LabelOp[])[] = [];
  let outdoor: OutdoorReading = NO_OUTDOOR;
  const outdoorWatches: Readonly<{ entityId: string | undefined; windowMs: number }>[] = [];
  let presence: PresenceInput | undefined;
  const presenceWatches: PresenceWatch[] = [];
  let calendar: CalendarReading | undefined;
  const calendarWatches: CalendarWatchCall[] = [];
  const heatOutputs = new Map<string, HeatOutputReading["state"]>();
  const heatOutputWatches: ReadonlySet<string>[] = [];
  const switches: Readonly<{ entityId: string; on: boolean }>[] = [];
  let switchFailure: string | undefined;
  let onSwitch: ((entityId: string, on: boolean) => void) | undefined;
  const userGroups = new Map<string, readonly string[]>();
  let entityList: readonly HaEntityInfo[] = [];
  let areaList: readonly HaAreaInfo[] = [];
  const batteries = new Map<string, number>();
  let registryFailure: string | undefined;
  const assignments: Readonly<{ valveId: string; areaId: string }>[] = [];
  const created: string[] = [];

  /** The link-down and refusal behaviour of the real link's registry writes. */
  function registryWriteError(): HeatmasterError | undefined {
    if (state !== "up") return new HeatmasterError("ha_link_missing");
    return registryFailure === undefined
      ? undefined
      : new HeatmasterError("ha_write_failed", { code: registryFailure });
  }

  function requireUp(): void {
    if (state !== "up") throw new HeatmasterError("ha_link_missing");
  }

  /** Carries the ops out on the snapshot; true when something changed. */
  function carryOut(
    ops: readonly LabelOp[],
  ): Readonly<{ result: LabelWriteResult; changed: boolean }> {
    if (state !== "up" || snapshot === undefined) {
      return {
        result: { ...EMPTY_RESULT, failed: ops.map((op) => ({ op, error: "link_down" })) },
        changed: false,
      };
    }
    let current = snapshot;
    const done: LabelOp[] = [];
    const failed: { op: LabelOp; error: string }[] = [];
    const created = new Map<string, string>();
    const missing = new Map<string, string>();
    const unanswered: LabelOp[] = [];
    for (const op of ops) {
      // Not sent: it relies on a create that did not give its label, or its target is unknown.
      const unsent =
        reliesOn(op)
          .map((label) => missing.get(label))
          .find((code) => code !== undefined) ??
        ((op.kind === "labelArea" && !current.areas.has(op.areaId)) ||
        (op.kind === "labelEntity" && !current.entities.has(op.entityId))
          ? "not_found"
          : undefined);
      const error = unsent ?? fail?.(op);
      if (error !== undefined) {
        failed.push({ op, error });
        if (unsent === undefined && UNANSWERED.has(error)) unanswered.push(op);
        if (op.kind === "createLabel") missing.set(op.name, error);
        continue;
      }
      if (op.kind === "createLabel" && current.labels.has(op.name)) {
        const labelId = `${op.name}_2`;
        created.set(op.name, labelId);
        current = applyLabelOps(current, [op], created);
        failed.push({ op, error: "label_clash" });
        missing.set(op.name, "label_clash");
        continue;
      }
      if (op.kind === "createLabel") created.set(op.name, op.name);
      current = applyLabelOps(current, [op], created);
      done.push(op);
    }
    if (!settle) {
      return { result: { done, failed, created, unanswered, settled: false }, changed: false };
    }
    const changed = current !== snapshot;
    snapshot = current;
    loads += 1;
    return { result: { done, failed, created, unanswered, settled: true }, changed };
  }

  return {
    start(next) {
      started = true;
      listener = next;
      if (state === "up" && (ready ?? true)) next({ kind: "link_up" });
    },
    stop() {
      stopped = true;
      listener = undefined;
      return Promise.resolve();
    },
    state: () => state,
    up: () => state === "up",
    ready: () => ready ?? state === "up",
    house: () => house,
    watch(entityIds) {
      watched.push(new Set(entityIds));
    },
    watchOutdoor(entityId, windowMs) {
      outdoorWatches.push({ entityId, windowMs });
    },
    watchPresence(trackers, keepHome, zones, nearZones) {
      presenceWatches.push({
        trackers: [...trackers],
        keepHome: [...keepHome],
        zones: [...zones],
        nearZones: [...nearZones],
      });
    },
    presence: () => presence,
    watchCalendar(entityId, timeZone, readTo) {
      calendarWatches.push({ entityId, timeZone, readTo });
    },
    calendar: () => calendar,
    watchHeatOutputs(entityIds) {
      heatOutputWatches.push(new Set(entityIds));
    },
    heatOutputs() {
      const readings = new Map<string, HeatOutputReading>();
      if (state !== "up") return readings;
      for (const entityId of heatOutputWatches.at(-1) ?? []) {
        const found = heatOutputs.get(entityId);
        if (found !== undefined) readings.set(entityId, { entityId, state: found });
      }
      return readings;
    },
    switchHeatOutput(entityId, on) {
      switches.push({ entityId, on });
      onSwitch?.(entityId, on);
      if (switchFailure !== undefined) {
        return Promise.reject(new HeatmasterError(switchFailure, { entityId }));
      }
      const shown = heatOutputs.get(entityId);
      if (shown === "on" || shown === "off") heatOutputs.set(entityId, on ? "on" : "off");
      return Promise.resolve();
    },
    outdoor() {
      if (outdoorWatches.at(-1)?.entityId === undefined) return undefined;
      return state === "up" ? outdoor : { ...outdoor, state: "unknown" };
    },
    sensor: (entityId) => sensors.get(entityId),
    sensorInfo(entityId, valveAddresses) {
      infoCalls.push(entityId);
      infoAddresses.push(new Set(valveAddresses));
      return infos.get(entityId) ?? UNKNOWN;
    },
    contactInfo: (entityId) => contactInfos.get(entityId) ?? UNKNOWN_CONTACT,
    contact: (entityId) => contacts.get(entityId),
    notify(id, title, message) {
      noticeCalls.push({ service: "create", id, title, message });
      return noticeFailure === undefined
        ? Promise.resolve()
        : Promise.reject(new Error(noticeFailure));
    },
    dismiss(id) {
      noticeCalls.push({ service: "dismiss", id });
      return noticeFailure === undefined
        ? Promise.resolve()
        : Promise.reject(new Error(noticeFailure));
    },
    push(service, title, message, tag) {
      pushCalls.push({ call: "push", service, tag, title, message });
      return pushFailure === undefined
        ? Promise.resolve()
        : Promise.reject(new HeatmasterError(pushFailure));
    },
    clearPush(service, tag) {
      pushCalls.push({ call: "clear", service, tag });
      return pushFailure === undefined
        ? Promise.resolve()
        : Promise.reject(new HeatmasterError(pushFailure));
    },
    notifyServices: () => notifyServices,
    failPushes(code) {
      pushFailure = code;
    },
    pushes: () => [...pushCalls],
    setNotifyServices(next) {
      notifyServices = next === undefined ? undefined : new Set(next);
    },
    setContact(entityId, reading) {
      if (reading === undefined) contacts.delete(entityId);
      else contacts.set(entityId, reading);
    },
    failNotices(message) {
      noticeFailure = message;
    },
    notices: () => [...noticeCalls],
    entityName: (entityId) => names.get(entityId),
    areaName: (areaId) => areas.get(areaId),
    userGroups: (userId) =>
      Promise.resolve(state === "up" ? (userGroups.get(userId) ?? []) : undefined),
    entities(filter) {
      requireUp();
      return entityList
        .filter(
          (entity) =>
            (filter.domain === undefined || entity.entityId.startsWith(`${filter.domain}.`)) &&
            (filter.deviceClass === undefined ||
              filter.deviceClass.includes(entity.deviceClass ?? "")),
        )
        .sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));
    },
    areas() {
      requireUp();
      return [...areaList].sort((a, b) => a.name.localeCompare(b.name));
    },
    contactBattery: (entityId) => (state === "up" ? batteries.get(entityId) : undefined),
    // The stub knows no valves, so `valve_unknown` is covered only against the real link.
    assignValveArea(valveId, areaId) {
      const error = registryWriteError();
      if (error !== undefined) return Promise.reject(error);
      assignments.push({ valveId, areaId });
      return Promise.resolve();
    },
    createArea(name) {
      const error = registryWriteError();
      if (error !== undefined) return Promise.reject(error);
      created.push(name);
      const base = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      let areaId = base;
      for (let tries = 2; areaList.some((area) => area.areaId === areaId); tries += 1) {
        areaId = `${base}_${String(tries)}`;
      }
      areaList = [...areaList, { areaId, name, ignored: false }];
      return Promise.resolve(areaId);
    },
    snapshot() {
      snapshotReads += 1;
      return snapshot;
    },
    writeLabels(ops) {
      batches.push([...ops]);
      if (ops.length === 0) return Promise.resolve(EMPTY_RESULT);
      const clock = stall;
      if (clock !== undefined) {
        const timedOut = { ...EMPTY_RESULT, failed: ops.map((op) => ({ op, error: "timeout" })) };
        return new Promise((resolve) => {
          clock.after(HA_LABEL_TIMEOUT_MS, () => {
            resolve(timedOut);
          });
        });
      }
      const held = hold;
      hold = undefined;
      return Promise.resolve().then(async () => {
        beforeBatch?.();
        const { result, changed } = carryOut(ops);
        if (changed && state === "up") listener?.({ kind: "registries_changed" });
        await held;
        return result;
      });
    },
    failLabels(next) {
      fail = next;
    },
    stallLabels(next) {
      stall = next;
    },
    settleLabels(next) {
      settle = next;
    },
    holdLabels() {
      let release: () => void = () => undefined;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    onLabelBatch(run) {
      beforeBatch = run;
    },
    labelBatches: () => [...batches],
    setOutdoor(reading) {
      outdoor = reading;
    },
    outdoorWatches: () => [...outdoorWatches],
    setPresence(next) {
      presence = next;
    },
    presenceWatches: () => [...presenceWatches],
    setCalendar(next) {
      calendar = next;
    },
    calendarWatches: () => [...calendarWatches],
    setHeatOutput(entityId, next) {
      if (next === undefined) heatOutputs.delete(entityId);
      else heatOutputs.set(entityId, next);
    },
    heatOutputWatches: () => [...heatOutputWatches],
    switches: () => [...switches],
    failSwitches(code) {
      switchFailure = code;
    },
    onSwitch(run) {
      onSwitch = run;
    },
    setUserGroups(userId, groups) {
      if (groups === undefined) userGroups.delete(userId);
      else userGroups.set(userId, [...groups]);
    },
    setEntities(next) {
      entityList = [...next];
    },
    setAreas(next) {
      areaList = [...next];
    },
    setContactBattery(entityId, level) {
      if (level === undefined) batteries.delete(entityId);
      else batteries.set(entityId, level);
    },
    failRegistryWrites(code) {
      registryFailure = code;
    },
    areaAssignments: () => [...assignments],
    createdAreas: () => [...created],
    setState(next) {
      state = next;
    },
    setReady(next) {
      ready = next;
    },
    setHouse(next) {
      house = next;
    },
    setSensor(entityId, sensor) {
      if (sensor === undefined) sensors.delete(entityId);
      else sensors.set(entityId, sensor);
    },
    setSensorInfo(entityId, info) {
      infos.set(entityId, info);
    },
    setContactInfo(entityId, info) {
      contactInfos.set(entityId, info);
    },
    setEntityName(entityId, name) {
      names.set(entityId, name);
    },
    setAreaName(areaId, name) {
      areas.set(areaId, name);
    },
    setSnapshot(next) {
      snapshot = next;
      loads += 1;
    },
    loads: () => loads,
    snapshotReads: () => snapshotReads,
    emit(event) {
      listener?.(event);
    },
    watched: () => [...watched],
    infoCalls: () => [...infoCalls],
    infoAddresses: () => [...infoAddresses],
    started: () => started,
    stopped: () => stopped,
  };
}

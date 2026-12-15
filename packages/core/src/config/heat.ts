import {
  DEFAULT_HEAT_DEMAND,
  DEFAULT_HEAT_OUTPUT,
  IMPLICIT_HEAT_NETWORK,
  MAX_HEAT_NETWORKS,
  MAX_HEAT_OUTPUTS,
} from "../model.ts";
import type {
  HeatDemandSettings,
  HeatNetwork,
  HeatOutputDefaults,
  HeatOutputRef,
  HeatTimingPatch,
} from "../model.ts";
import {
  asObject,
  at,
  atIndex,
  CONTROL_PATTERN,
  MAX_NAME_LENGTH,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  optionalBoolean,
  optionalTenths,
  optionalWhole,
  parseList,
  parseText,
  parseWholeMinutes,
  read,
  requiredKey,
  typeInvalid,
} from "./read.ts";
import type { Report } from "./read.ts";

export type RawHeatDemand = Readonly<{
  /** 0.1 to 2 in steps of 0.1. */
  threshold_c?: number;
  /** Whole minutes, 0 to 15. */
  running_debounce_min?: number;
}>;

/** The timing keys of `settings.heat_output` and of a network; whole numbers in the units named. */
export type RawHeatTiming = Readonly<{
  /** 1 to 20. */
  min_rooms?: number;
  /** 0 to 600. */
  on_delay_s?: number;
  /** 0 to 60. */
  min_on_min?: number;
  /** 0 to 60. */
  min_off_min?: number;
  /** 30 to 1440, not below min_on_min. */
  max_on_min?: number;
}>;

export type RawHeatOutputDefaults = RawHeatTiming &
  Readonly<{
    /** Whole minutes, 15 to 60. */
    stale_after_min?: number;
  }>;

/** `entity` is `ha:switch.<id>` or `ha:input_boolean.<id>`. */
export type RawHeatOutput = Readonly<{ entity: string; invert?: boolean }>;

export type RawHeatNetwork = RawHeatTiming &
  Readonly<{
    id: string;
    name: string;
    outputs?: readonly RawHeatOutput[];
    armed?: boolean;
  }>;

const HEAT_NETWORK_ID_PATTERN = /^[a-z0-9_]{1,32}$/;
/** The part of an output ref after `ha:`; the object id may not start with `heatmaster_`. */
const HEAT_OUTPUT_PATTERN = /^(?:switch|input_boolean)\.(?!heatmaster_)[a-z0-9_]+$/;

export function parseHeatDemand(report: Report, path: string, value: unknown): HeatDemandSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "threshold_c",
    "running_debounce_min",
  ]);
  return {
    thresholdC:
      optionalTenths(report, at(path, "threshold_c"), read(obj, "threshold_c"), 0.1, 2) ??
      DEFAULT_HEAT_DEMAND.thresholdC,
    runningDebounceMs:
      parseWholeMinutes(
        report,
        at(path, "running_debounce_min"),
        read(obj, "running_debounce_min"),
        0,
        15,
        DEFAULT_HEAT_DEMAND.runningDebounceMs / MS_PER_MINUTE,
      ) * MS_PER_MINUTE,
  };
}

const HEAT_TIMING_KEYS: readonly string[] = [
  "min_rooms",
  "on_delay_s",
  "min_on_min",
  "min_off_min",
  "max_on_min",
];

/** The timing keys of an object, each a whole number in its range or undefined when missing. */
function parseHeatTimingPatch(
  report: Report,
  path: string,
  obj: Readonly<Record<string, unknown>>,
): HeatTimingPatch {
  const ms = (value: number | undefined, unit: number): number | undefined =>
    value === undefined ? undefined : value * unit;
  return {
    minRooms: optionalWhole(report, at(path, "min_rooms"), read(obj, "min_rooms"), 1, 20),
    onDelayMs: ms(
      optionalWhole(report, at(path, "on_delay_s"), read(obj, "on_delay_s"), 0, 600),
      MS_PER_SECOND,
    ),
    minOnMs: ms(
      optionalWhole(report, at(path, "min_on_min"), read(obj, "min_on_min"), 0, 60),
      MS_PER_MINUTE,
    ),
    minOffMs: ms(
      optionalWhole(report, at(path, "min_off_min"), read(obj, "min_off_min"), 0, 60),
      MS_PER_MINUTE,
    ),
    maxOnMs: ms(
      optionalWhole(report, at(path, "max_on_min"), read(obj, "max_on_min"), 30, 1440),
      MS_PER_MINUTE,
    ),
  };
}

export function parseHeatOutputDefaults(
  report: Report,
  path: string,
  value: unknown,
): HeatOutputDefaults {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    ...HEAT_TIMING_KEYS,
    "stale_after_min",
  ]);
  const patch = parseHeatTimingPatch(report, path, obj);
  const defaults = DEFAULT_HEAT_OUTPUT;
  const stale = optionalWhole(
    report,
    at(path, "stale_after_min"),
    read(obj, "stale_after_min"),
    15,
    240,
  );
  const out: HeatOutputDefaults = {
    minRooms: patch.minRooms ?? defaults.minRooms,
    onDelayMs: patch.onDelayMs ?? defaults.onDelayMs,
    minOnMs: patch.minOnMs ?? defaults.minOnMs,
    minOffMs: patch.minOffMs ?? defaults.minOffMs,
    maxOnMs: patch.maxOnMs ?? defaults.maxOnMs,
    staleAfterMs: stale === undefined ? defaults.staleAfterMs : stale * MS_PER_MINUTE,
  };
  if (out.maxOnMs < out.minOnMs) {
    report(
      at(path, "max_on_min"),
      "heat_output_times_invalid",
      "max_on_min may not be below min_on_min",
    );
  }
  return out;
}

/** The configured network ids, and whether every network's id was read without a fault. */
export type NetworkIds = Readonly<{ ids: ReadonlySet<string>; complete: boolean }>;

export function parseNetworkRef(
  report: Report,
  path: string,
  value: unknown,
  networks: NetworkIds,
): string | undefined {
  if (value === undefined) return undefined;
  const id = parseText(report, path, value);
  if (typeof value !== "string") return undefined;
  if (networks.complete && !networks.ids.has(id)) {
    report(path, "heat_network_unknown", `no heat network "${id}"`);
  }
  return id;
}

function parseHeatOutputs(
  report: Report,
  path: string,
  value: unknown,
  seen: Set<string>,
): readonly HeatOutputRef[] {
  const list = parseList(report, path, value, MAX_HEAT_OUTPUTS);
  return list.map((item, index) => {
    const itemPath = atIndex(path, index);
    const obj = asObject(report, itemPath, item, ["entity", "invert"]);
    const entityPath = at(itemPath, "entity");
    const rawEntity = requiredKey(report, itemPath, obj, "entity");
    let entity = "";
    if (typeof rawEntity === "string") {
      entity = rawEntity;
      if (!(rawEntity.startsWith("ha:") && HEAT_OUTPUT_PATTERN.test(rawEntity.slice(3)))) {
        report(
          entityPath,
          "heat_output_entity_invalid",
          "an output is ha:switch.<id> or ha:input_boolean.<id>, not heatmaster_…",
        );
      } else if (seen.has(rawEntity)) {
        report(entityPath, "heat_output_entity_duplicate", `output "${rawEntity}" is listed twice`);
      } else seen.add(rawEntity);
    } else if (rawEntity !== undefined) typeInvalid(report, entityPath, "a text");
    const invert = optionalBoolean(report, at(itemPath, "invert"), read(obj, "invert")) ?? false;
    return { entity, invert };
  });
}

export function parseHeatNetworks(
  report: Report,
  path: string,
  value: unknown,
): Readonly<{ networks: readonly HeatNetwork[]; ids: NetworkIds }> {
  const list = parseList(report, path, value, MAX_HEAT_NETWORKS);
  const ids = new Set<string>();
  const seenOutputs = new Set<string>();
  let complete = true;
  const networks = list.map((item, index): HeatNetwork => {
    const itemPath = atIndex(path, index);
    const obj = asObject(report, itemPath, item, [
      "id",
      "name",
      "outputs",
      "armed",
      ...HEAT_TIMING_KEYS,
    ]);
    const idPath = at(itemPath, "id");
    const rawId = requiredKey(report, itemPath, obj, "id");
    let id = "";
    if (typeof rawId === "string") {
      id = rawId;
      if (rawId === IMPLICIT_HEAT_NETWORK) {
        complete = false;
        report(idPath, "heat_network_id_reserved", `"${IMPLICIT_HEAT_NETWORK}" is reserved`);
      } else if (!HEAT_NETWORK_ID_PATTERN.test(rawId)) {
        complete = false;
        report(idPath, "heat_network_id_invalid", "an id is 1 to 32 of a-z, 0-9 and _");
      } else if (ids.has(rawId)) {
        complete = false;
        report(idPath, "heat_network_id_duplicate", `heat network "${rawId}" is listed twice`);
      } else ids.add(rawId);
    } else {
      complete = false;
      if (rawId !== undefined) typeInvalid(report, idPath, "a text");
    }

    const namePath = at(itemPath, "name");
    const rawName = requiredKey(report, itemPath, obj, "name");
    let name = "";
    if (typeof rawName === "string") {
      name = rawName;
      const length = Array.from(rawName).length;
      if (length < 1 || length > MAX_NAME_LENGTH || CONTROL_PATTERN.test(rawName)) {
        report(
          namePath,
          "heat_network_name_invalid",
          "a name is 1 to 64 characters without control characters",
        );
      }
    } else if (rawName !== undefined) typeInvalid(report, namePath, "a text");

    const outputs = parseHeatOutputs(
      report,
      at(itemPath, "outputs"),
      read(obj, "outputs"),
      seenOutputs,
    );
    const armed = optionalBoolean(report, at(itemPath, "armed"), read(obj, "armed")) ?? false;
    const timing = parseHeatTimingPatch(report, itemPath, obj);
    return { id, name, outputs, armed, timing };
  });
  return { networks, ids: { ids, complete } };
}

/** Reports a network whose resolved `max_on` falls below its resolved `min_on`. */
export function checkNetworkTimes(
  report: Report,
  path: string,
  networks: readonly HeatNetwork[],
  defaults: HeatOutputDefaults,
): void {
  networks.forEach((network, index) => {
    const { minOnMs, maxOnMs } = network.timing;
    if (minOnMs === undefined && maxOnMs === undefined) return;
    if ((maxOnMs ?? defaults.maxOnMs) >= (minOnMs ?? defaults.minOnMs)) return;
    report(
      at(atIndex(path, index), maxOnMs === undefined ? "min_on_min" : "max_on_min"),
      "heat_output_times_invalid",
      "max_on_min may not be below min_on_min",
    );
  });
}

export function heatTimingToRaw(timing: HeatTimingPatch): RawHeatTiming {
  return {
    ...(timing.minRooms === undefined ? {} : { min_rooms: timing.minRooms }),
    ...(timing.onDelayMs === undefined ? {} : { on_delay_s: timing.onDelayMs / MS_PER_SECOND }),
    ...(timing.minOnMs === undefined ? {} : { min_on_min: timing.minOnMs / MS_PER_MINUTE }),
    ...(timing.minOffMs === undefined ? {} : { min_off_min: timing.minOffMs / MS_PER_MINUTE }),
    ...(timing.maxOnMs === undefined ? {} : { max_on_min: timing.maxOnMs / MS_PER_MINUTE }),
  };
}

export function heatNetworkToRaw(network: HeatNetwork): RawHeatNetwork {
  return {
    id: network.id,
    name: network.name,
    ...(network.outputs.length === 0
      ? {}
      : {
          outputs: network.outputs.map((output) => ({
            entity: output.entity,
            ...(output.invert ? { invert: true } : {}),
          })),
        }),
    ...(network.armed ? { armed: true } : {}),
    ...heatTimingToRaw(network.timing),
  };
}

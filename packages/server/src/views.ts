/** Formatting only: a Snapshot or a ChangePlan becomes the JSON shapes of `wire.ts`. */

import { IMPLICIT_HEAT_NETWORK, describeValue, findProfile, groupOf } from "@heatmaster/core";
import type {
  ChangePlan,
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
  ProblemKind,
  ProblemView,
  RoomView,
  SeasonStatus,
  SeasonView,
  SettingKey,
  StateView,
  Thermostat,
  ThermostatView,
  UnassignedValveView,
  UpgradeReport,
  UpgradeView,
  ValveStatus,
  ValveView,
  WindowSettings,
  WindowSettingsView,
  WriteView,
} from "@heatmaster/core";
import type { DeviceSnapshot, HeatRequestSnapshot, RoomSnapshot, Snapshot } from "./runtime.ts";

/** An object without the keys whose value is undefined: in the wire shapes a left-out key is unknown. */
function present<T extends object>(fields: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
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
      samples: outdoor.samples,
      method: outdoor.method,
      windowMs: outdoor.windowMs,
      state: outdoor.state,
    }),
  });
}

function houseView(status: HouseStatus): HouseView {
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
    occupied: status.verdict.occupied,
    tracked: status.verdict.tracked,
    home: status.verdict.home,
    emptySince: status.emptySince,
  });
}

/** The name of the implicit network in each language; a configured network keeps its own name. */
const HOUSE_NETWORK_NAMES = { en: "House", ru: "Дом" } as const;

function heatNetworkName(
  network: Readonly<{ networkId: string; name: string }>,
  language: Snapshot["language"],
): string {
  return network.networkId === IMPLICIT_HEAT_NETWORK ? HOUSE_NETWORK_NAMES[language] : network.name;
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

function roomView(room: RoomSnapshot, snapshot: Snapshot): RoomView {
  const status = room.status;
  const concerns = (problem: Snapshot["problems"][number]): boolean => {
    const { kind, id } = problem.subject;
    if (kind === "room") return id === room.roomId;
    if (kind === "valve") return room.valveIds.includes(id);
    if (kind === "sensor") return room.sensorIds.includes(id);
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
    window: status?.window,
    windowSettings: room.window === undefined ? undefined : windowSettingsView(room.window),
    season: status?.season,
    seasonOffSettings: room.seasonOff,
    house: status?.house,
    houseModeChange: room.houseModeChange,
    childLock: status?.childLock,
    childLockSource: status?.childLockSource,
    childLockSetting: room.childLockSetting,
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
      return snapshot.sensors.find((sensor) => sensor.sensorId === id)?.name ?? id;
    case "area":
      return (
        snapshot.rooms.find((room) => room.roomId === id)?.name ?? snapshot.areaNames[id] ?? id
      );
    case "heat_network": {
      const network = snapshot.heat?.find((candidate) => candidate.networkId === id);
      return network === undefined ? id : heatNetworkName(network, snapshot.language);
    }
    // The snapshot holds no Home Assistant entity names: an entity is named by its id.
    case "label":
    case "system":
    case "entity":
      return id;
  }
}

/** A problem kind's notice texts: a short title and a one-line description, without the subject. */
export type NoticeWords = Readonly<{ title: string; description: string }>;

/**
 * The notice texts of every problem kind (plan 4b), in the entity languages. A description's
 * `{key}` places take the problem's data of that key.
 */
export const NOTICE_TEXTS: Readonly<
  Record<"en" | "ru", Readonly<Record<ProblemKind, NoticeWords>>>
> = {
  en: {
    config_unreadable: {
      title: "Configuration unreadable",
      description: "The configuration cannot be read; valves are left as they are",
    },
    ledger_unreadable: {
      title: "Original settings unreadable",
      description: "The saved original valve settings cannot be read; valves are left as they are",
    },
    pacing_unreadable: {
      title: "Write budget unreadable",
      description: "The saved write budget cannot be read; every valve starts with an empty one",
    },
    link_down: { title: "Connection down", description: "The connection is down" },
    transport_unusable: {
      title: "Connection unusable",
      description: "Heatmaster cannot use it: {reason}",
    },
    ha_link_required: {
      title: "No Home Assistant link",
      description: "No Home Assistant link is set up, so no room is managed",
    },
    rooms_frozen: {
      title: "Rooms frozen",
      description: "Rooms are frozen on the last known Home Assistant areas: {reason}",
    },
    no_schedule: {
      title: "No schedule",
      description: "The configuration has no schedule, so no room is managed",
    },
    valve_pending: {
      title: "Valve waiting to join",
      description: "The valve cannot join room {roomId} yet: {reason}",
    },
    valve_not_in_ha: {
      title: "Valve not in Home Assistant",
      description: "Home Assistant has no device for the valve; it stays in its previous room",
    },
    valve_orphan: {
      title: "Valve in no room",
      description: "The valve is no longer in any room and was not given back",
    },
    valve_unsupported: {
      title: "Valve not supported",
      description: "The valve is not a supported model",
    },
    valve_silent: { title: "Valve not responding", description: "The valve is not responding" },
    setting_not_holding: {
      title: "Valve setting not kept",
      description: "The valve does not keep its {setting} setting",
    },
    release_stalled: {
      title: "Valve release stalled",
      description: "The valve could not be returned to its original settings yet",
    },
    schedule_clamped: {
      title: "Valve range limited",
      description: "The valve only allows {min}–{max} °C",
    },
    room_no_temperature: {
      title: "No room temperature",
      description: "The room has no working temperature sensor",
    },
    sensor_stale: { title: "Sensor silent", description: "The sensor has stopped reporting" },
    sensor_out_of_range: {
      title: "Sensor implausible",
      description: "The sensor reports an implausible temperature",
    },
    sensor_liveness_unobservable: {
      title: "Sensor unobservable",
      description: "Heatmaster cannot tell whether the sensor is still alive",
    },
    feed_lost: {
      title: "Valve on its own sensor",
      description: "The valve is not receiving the room temperature and is using its own sensor",
    },
    state_unreadable: {
      title: "Room states unreadable",
      description:
        "The saved room states cannot be read; no mode or setpoint is written until you start over",
    },
    store_write_failed: {
      title: "Save failed",
      description: "Heatmaster could not save {store}; writes to valves may be stopped",
    },
    tick_failed: {
      title: "Heatmaster failed",
      description: "Heatmaster failed while deciding what to send; valves get no writes",
    },
    sensor_label_unused: {
      title: "Sensor label unused",
      description: "The sensor has the Heatmaster label, but no room uses it: {reason}",
    },
    legacy_label_present: {
      title: "Old sensor label",
      description: "{entities} still carry room_temperature_sensor",
    },
    label_foreign: {
      title: "Foreign label",
      description: "The label looks like a Heatmaster schedule label but is not one",
    },
    entry_unavailable: {
      title: "Area without an entry",
      description:
        "The area cannot have an entry in the configuration; its labels {labels} are not taken",
    },
    ha_label_failed: {
      title: "Label change failed",
      description: "Heatmaster could not change labels in Home Assistant ({op}): {error}",
    },
    sensor_unlabellable: {
      title: "Sensor cannot be labelled",
      description: "Home Assistant has no registry entry for the sensor",
    },
    contact_label_unused: {
      title: "Contact label unused",
      description: "The window contact has the Heatmaster label, but no room uses it: {reason}",
    },
    contact_unavailable: {
      title: "Window contact unavailable",
      description: "The window contact has been unavailable for too long, so it no longer counts",
    },
    window_open_too_long: {
      title: "Window open too long",
      description: "The window has been open longer than its limit",
    },
    outdoor_unavailable: {
      title: "Outdoor temperature unavailable",
      description: "The outdoor temperature source has been unavailable for over an hour",
    },
    outdoor_source_missing: {
      title: "Outdoor source missing",
      description: "The outdoor temperature source does not exist or has no temperature",
    },
    tracker_missing: {
      title: "Presence entity missing",
      description: "The presence entity does not exist in Home Assistant, so it does not count",
    },
    zone_missing: {
      title: "Home zone missing",
      description: "The home zone does not exist in Home Assistant, so it does not count",
    },
    frost_floor: {
      title: "Below the frost floor",
      description: "The room is below the frost floor, so it calls for heat",
    },
    heat_fail_safe: {
      title: "Heat demand on fail-safe",
      description: "The network's inputs are stale, so its demand follows the fail-safe",
    },
    heat_output_max_on: {
      title: "Heat output pausing",
      description: "The outputs were on for the maximum on-time and are off for a pause",
    },
    heat_output_not_armed: {
      title: "Heat network not armed",
      description: "The network has outputs but is not armed, so Heatmaster does not switch them",
    },
    heat_output_missing: {
      title: "Heat output missing",
      description: "The output of heat network {network} is {state} in Home Assistant",
    },
    heat_output_not_following: {
      title: "Heat output not following",
      description: "The output of heat network {network} does not follow Heatmaster's commands",
    },
    valve_no_heat_network: {
      title: "Valve without heat network",
      description:
        "The valve belongs to no heat network, so its calls for heat reach no heat source",
    },
    valve_temperature_implausible: {
      title: "Valve temperature implausible",
      description:
        "The valve reads more than 8 °C below its room's sensor, so its reading is ignored",
    },
    notify_service_missing: {
      title: "Notification service missing",
      description:
        "Home Assistant does not offer this notification service, so nothing is sent to it",
    },
    valve_battery_low: {
      title: "Valve battery low",
      description: "The valve's battery is at {battery} %",
    },
    room_not_warming: {
      title: "Room not warming",
      description: "The room rose only {rise} °C in an hour although its valves are heating",
    },
    valve_off_schedule: {
      title: "Valve off its schedule",
      description: "The valve shows {shown} °C where its week has {expected} °C",
    },
  },
  ru: {
    config_unreadable: {
      title: "Конфигурация не читается",
      description: "Конфигурацию не удаётся прочитать; клапаны оставлены как есть",
    },
    ledger_unreadable: {
      title: "Исходные настройки не читаются",
      description:
        "Сохранённые исходные настройки клапанов не читаются; клапаны оставлены как есть",
    },
    pacing_unreadable: {
      title: "Лимит записей не читается",
      description: "Сохранённый лимит записей не читается; каждый клапан начинает с пустого",
    },
    link_down: { title: "Нет соединения", description: "Соединение потеряно" },
    transport_unusable: {
      title: "Соединение непригодно",
      description: "Heatmaster не может его использовать: {reason}",
    },
    ha_link_required: {
      title: "Нет связи с Home Assistant",
      description: "Связь с Home Assistant не настроена, поэтому ни одна комната не управляется",
    },
    rooms_frozen: {
      title: "Комнаты заморожены",
      description: "Комнаты заморожены на последних известных зонах Home Assistant: {reason}",
    },
    no_schedule: {
      title: "Нет расписания",
      description: "В конфигурации нет расписания, поэтому ни одна комната не управляется",
    },
    valve_pending: {
      title: "Клапан ждёт подключения",
      description: "Клапан пока не может войти в комнату {roomId}: {reason}",
    },
    valve_not_in_ha: {
      title: "Клапана нет в Home Assistant",
      description: "В Home Assistant нет устройства клапана; он остаётся в прежней комнате",
    },
    valve_orphan: {
      title: "Клапан вне комнат",
      description: "Клапан больше не входит ни в одну комнату и не был возвращён",
    },
    valve_unsupported: {
      title: "Клапан не поддерживается",
      description: "Эта модель клапана не поддерживается",
    },
    valve_silent: { title: "Клапан не отвечает", description: "Клапан не отвечает" },
    setting_not_holding: {
      title: "Клапан не сохраняет настройку",
      description: "Клапан не сохраняет настройку {setting}",
    },
    release_stalled: {
      title: "Возврат клапана задерживается",
      description: "Клапану пока не удалось вернуть исходные настройки",
    },
    schedule_clamped: {
      title: "Диапазон клапана ограничен",
      description: "Клапан допускает только {min}–{max} °C",
    },
    room_no_temperature: {
      title: "Нет температуры комнаты",
      description: "У комнаты нет работающего датчика температуры",
    },
    sensor_stale: { title: "Датчик молчит", description: "Датчик перестал присылать данные" },
    sensor_out_of_range: {
      title: "Датчик неправдоподобен",
      description: "Датчик показывает неправдоподобную температуру",
    },
    sensor_liveness_unobservable: {
      title: "Датчик не отслеживается",
      description: "Heatmaster не может понять, работает ли ещё датчик",
    },
    feed_lost: {
      title: "Клапан на своём датчике",
      description: "Клапан не получает температуру комнаты и использует свой датчик",
    },
    state_unreadable: {
      title: "Состояния комнат не читаются",
      description:
        "Сохранённые состояния комнат не читаются; режим и уставка не записываются, пока вы не начнёте заново",
    },
    store_write_failed: {
      title: "Сохранение не удалось",
      description: "Heatmaster не смог сохранить {store}; запись в клапаны может быть остановлена",
    },
    tick_failed: {
      title: "Сбой Heatmaster",
      description: "Heatmaster дал сбой при расчёте команд; клапаны не получают записей",
    },
    sensor_label_unused: {
      title: "Метка датчика не используется",
      description:
        "У датчика есть метка Heatmaster, но ни одна комната его не использует: {reason}",
    },
    legacy_label_present: {
      title: "Старая метка датчика",
      description: "{entities} всё ещё помечены room_temperature_sensor",
    },
    label_foreign: {
      title: "Чужая метка",
      description: "Метка похожа на метку расписания Heatmaster, но ею не является",
    },
    entry_unavailable: {
      title: "Зона без записи",
      description:
        "Для зоны нельзя завести запись в конфигурации; её метки {labels} не учитываются",
    },
    ha_label_failed: {
      title: "Не удалось изменить метки",
      description: "Heatmaster не смог изменить метки в Home Assistant ({op}): {error}",
    },
    sensor_unlabellable: {
      title: "Датчик нельзя пометить",
      description: "В реестре Home Assistant нет записи для датчика",
    },
    contact_label_unused: {
      title: "Метка контакта не используется",
      description:
        "У оконного контакта есть метка Heatmaster, но ни одна комната его не использует: {reason}",
    },
    contact_unavailable: {
      title: "Оконный контакт недоступен",
      description: "Оконный контакт слишком долго недоступен и больше не учитывается",
    },
    window_open_too_long: {
      title: "Окно открыто слишком долго",
      description: "Окно открыто дольше заданного предела",
    },
    outdoor_unavailable: {
      title: "Нет уличной температуры",
      description: "Источник уличной температуры недоступен больше часа",
    },
    outdoor_source_missing: {
      title: "Нет источника уличной температуры",
      description: "Источник уличной температуры не существует или не даёт температуру",
    },
    tracker_missing: {
      title: "Нет объекта присутствия",
      description: "Объекта присутствия нет в Home Assistant, поэтому он не учитывается",
    },
    zone_missing: {
      title: "Нет домашней зоны",
      description: "Домашней зоны нет в Home Assistant, поэтому она не учитывается",
    },
    frost_floor: {
      title: "Ниже порога замерзания",
      description: "Комната ниже порога замерзания, поэтому она запрашивает тепло",
    },
    heat_fail_safe: {
      title: "Запрос тепла в аварийном режиме",
      description: "Входные данные сети устарели, поэтому её запрос следует аварийному режиму",
    },
    heat_output_max_on: {
      title: "Пауза выхода тепла",
      description: "Выходы были включены максимальное время и выключены на паузу",
    },
    heat_output_not_armed: {
      title: "Сеть тепла не взведена",
      description: "У сети есть выходы, но она не взведена, поэтому Heatmaster их не переключает",
    },
    heat_output_missing: {
      title: "Нет выхода тепла",
      description: "Выход сети тепла {network} в Home Assistant: {state}",
    },
    heat_output_not_following: {
      title: "Выход тепла не слушается",
      description: "Выход сети тепла {network} не выполняет команды Heatmaster",
    },
    valve_no_heat_network: {
      title: "Клапан без сети тепла",
      description:
        "Клапан не входит ни в одну сеть тепла, поэтому его запросы не доходят до источника",
    },
    valve_temperature_implausible: {
      title: "Температура клапана неправдоподобна",
      description:
        "Клапан показывает более чем на 8 °C ниже датчика комнаты, поэтому его показания не учитываются",
    },
    notify_service_missing: {
      title: "Нет службы уведомлений",
      description:
        "Home Assistant не предлагает эту службу уведомлений, поэтому ей ничего не отправляется",
    },
    valve_battery_low: {
      title: "Батарея клапана садится",
      description: "Заряд батареи клапана {battery} %",
    },
    room_not_warming: {
      title: "Комната не прогревается",
      description: "Комната за час прогрелась только на {rise} °C, хотя клапаны греют",
    },
    valve_off_schedule: {
      title: "Клапан сбивается с расписания",
      description: "Клапан показывает {shown} °C, а по его неделе должно быть {expected} °C",
    },
  },
};

/** A text with each `{key}` place that the data holds replaced by its value. */
function fill(text: string, data: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (place, key: string) =>
    Object.hasOwn(data, key) ? (data[key] ?? place) : place,
  );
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
  const words = NOTICE_TEXTS[snapshot.language][problem.kind];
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

function upgradeView(report: UpgradeReport): UpgradeView {
  return {
    fromVersion: report.fromVersion,
    droppedRooms: report.droppedRooms.map((room) => ({
      roomId: room.roomId,
      name: room.name,
      valveIds: room.valveIds,
      reason: room.reason,
    })),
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

  const problems = snapshot.problems.map((problem): ProblemView => ({
    kind: problem.kind,
    subject: problem.subject,
    severity: problem.severity,
    name: problemName(problem, snapshot, devices),
    data: problem.data,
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
    upgrade: snapshot.upgrade === undefined ? undefined : upgradeView(snapshot.upgrade),
    schedules: snapshot.schedules,
    season: snapshot.season === undefined ? undefined : seasonView(snapshot.season),
    houseMode: snapshot.houseMode === undefined ? undefined : houseView(snapshot.houseMode),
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

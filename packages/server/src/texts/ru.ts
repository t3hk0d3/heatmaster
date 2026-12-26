import type { ServerTexts } from "./texts.ts";

export const ru: ServerTexts = {
  notices: {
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
      description:
        "Heatmaster не смог сохранить {store}. Ждать могут только клапаны, которым нужно это сохранение; остальных это не задерживает",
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
    vacation_calendar_missing: {
      title: "Нет календаря отпуска",
      description: "Календаря отпуска нет в Home Assistant, поэтому отпуск по нему не планируется",
    },
    vacation_calendar_unread: {
      title: "Календарь отпуска не отвечает",
      description:
        "Календарь отпуска уже больше часа не удаётся прочитать, поэтому новые и изменённые события неизвестны",
    },
    frost_floor: {
      title: "Ниже порога защиты от замерзания",
      description: "Комната ниже порога защиты от замерзания, поэтому она запрашивает тепло",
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
    contact_battery_low: {
      title: "Батарея датчика окна садится",
      description: "Заряд батареи датчика {battery} %",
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
  nearZoneMissing: {
    title: "Нет зоны рядом с домом",
    description:
      "Этой зоны рядом с домом нет в Home Assistant. Пока её не вернут или не удалят из настроек, не работает ни одна зона рядом с домом",
  },
  stateSaveFailed: {
    title: "Сохранение не удалось",
    description:
      "Heatmaster не смог сохранить состояния комнат. Отопление от этого не останавливается. Проверьте диск и освободите место до перезапуска Heatmaster: при перезапуске пропадёт то, что задано с тех пор, например температура комнаты или режим дома",
  },
  stateSaveHeld: {
    title: "Сохранение не удалось",
    description:
      "Heatmaster не может сохранить состояния комнат. Пока это так, изменения комнат и режима дома не действуют, а запись в клапаны может быть остановлена. Проверьте диск",
  },
  entities: {
    temperature: "Температура",
    problem: "Проблема",
    target: "Целевая температура",
    sync: "Синхронизация",
    problemCount: "Проблемы",
    held: "Запись остановлена",
    stopWriting: "Остановить запись",
    roomModel: "Комната",
    thermostat: "Термостат",
    schedule: "Расписание",
    overrideEnd: "Конец ручной настройки",
    overrideEndOptions: {
      next_change: "До смены по расписанию",
      timer: "На заданное время",
      manual: "До отмены",
    },
    window: "Окно",
    windowEnabled: "Режим открытого окна",
    windowTemperature: "Определять по падению температуры",
    windowAction: "Действие при открытом окне",
    windowEnd: "Конец режима окна",
    windowLimit: "Предел времени окна",
    windowManualChange: "Ручное изменение при открытом окне",
    windowActionOptions: { frost_heat: "Защита от мороза", off: "Клапаны выключены" },
    windowEndOptions: { fixed: "Через заданное время", stopped_falling: "Падение прекратилось" },
    windowLimitOptions: ["30 мин", "1 ч", "2 ч", "4 ч", "8 ч", "нет"],
    windowManualChangeOptions: { resume_heating: "Вернуть отопление", ignore: "Игнорировать" },
    season: "Сезон",
    activeSeason: "Активный сезон",
    heatingAllowed: "Отопление разрешено",
    outdoorTemperature: "Уличная температура",
    seasonOffAction: "Действие вне сезона",
    seasonManualChange: "Ручное изменение вне сезона",
    seasonOptions: { auto: "Авто", winter: "Зима", autumn_spring: "Осень/весна", summer: "Лето" },
    seasonOffActionOptions: { frost_heat: "Защита от мороза", off: "Клапаны выключены" },
    houseMode: "Режим дома",
    houseModeState: "Режим дома",
    occupied: "Присутствие",
    vacation: "Отпуск",
    houseManualChange: "Ручное изменение в отсутствие",
    houseModeOptions: { auto: "Авто", home: "Дома", away: "Нет дома", vacation: "Отпуск" },
    heatDemand: "Потребность в тепле",
    heatRequest: "Запрос тепла",
    childLock: "Защита от детей",
    childLockOptions: {
      default: "По умолчанию",
      off: "Выкл.",
      always: "Всегда",
      when_away: "Когда никого нет",
    },
  },
  away: {
    title: "Никого нет дома",
    message:
      "Все ушли. Комнаты переведены на температуру «Нет дома». Чтобы отменить, выберите режим «Дома».",
  },
  windowNotice: (roomName, limitMs, afterLimit) => {
    const minutes = Math.round(limitMs / 60000);
    const hours = minutes % 60 === 0;
    const count = String(hours ? minutes / 60 : minutes);
    const limit = `${count} ${hours ? "ч" : "мин"}`;
    return {
      title: `Окно открыто: ${roomName}`,
      message: `Окно открыто уже ${limit}: ${roomName}; ${
        afterLimit === "stay" ? "защита от замерзания сохранена" : "отопление снова включено"
      }.`,
    };
  },
  houseNetworkName: "Дом",
};

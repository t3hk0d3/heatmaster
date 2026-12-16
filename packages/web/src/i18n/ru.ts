import type { Dictionary } from "../i18n.ts";

export const ru: Dictionary = {
  "app.title": "Heatmaster",
  "app.loading": "Ожидание первого состояния от Heatmaster…",

  // The Lit panel (index.html).
  "panel.header.problems": "Проблем: {n}",
  "panel.header.viewer": "{name} · {role}",
  "panel.header.stop": "Остановить запись",
  "panel.header.stopped": "Запись остановлена",
  "panel.role.admin": "администратор",
  "panel.role.family": "семья",
  "panel.admin.menu": "Меню администратора",
  "panel.admin.editor": "Изменить конфигурацию в YAML",
  "panel.admin.diagnostics": "Скачать диагностику",
  "panel.admin.release": "Разрешить запись",
  "panel.admin.classic": "Классическая страница",
  "panel.editor.close": "Закрыть",
  "panel.editor.revision": "Версия {revision}",
  "panel.strip.title": "Дом в целом",
  "panel.strip.season": "Сезон",
  "panel.strip.auto": "авто",
  "panel.strip.forced": "задан вручную",
  "panel.strip.heating_allowed": "Отопление разрешено",
  "panel.strip.heating_off": "Отопление выключено",
  "panel.strip.house": "Режим дома",
  "panel.strip.forced_rule.change": "Задан вручную до смены присутствия",
  "panel.strip.forced_rule.cleared": "Задан вручную до отмены",
  "panel.strip.demand": "Запрос тепла",
  "panel.strip.networks_on": "Включено: {names}",
  "panel.strip.output": "Источники тепла",
  "panel.strip.outputs": "включено: {on} · выключено: {off}",
  "panel.strip.armed": "активировано: {armed} · без переключения: {dry}",
  "panel.strip.no_networks": "Нет источников тепла",
  "panel.tabs": "Вкладки",
  "panel.tabs.rooms": "Комнаты",
  "panel.room_not_found": "Комнаты «{id}» нет. Показаны все комнаты.",
  "panel.connection.lost": "Связь потеряна. Значения могут быть устаревшими; переподключение…",
  "panel.toast.dismiss": "Закрыть",

  unknown: "—",

  "header.links": "Связи",
  "header.up": "есть",
  "header.down": "нет",
  "header.status.connecting": "Подключение к Heatmaster…",
  "header.status.live": "Связь с Heatmaster есть",
  "header.status.lost": "Связь с Heatmaster потеряна. Пробуем снова…",
  "header.held": "Запись в клапаны остановлена",
  "header.not_held": "Heatmaster записывает настройки в клапаны",
  "header.stop": "Остановить запись",
  "header.release": "Разрешить запись",
  "header.release_question":
    "Разрешить запись? Heatmaster снова начнёт писать в клапаны и сможет менять их настройки.",
  "header.revision": "Версия конфигурации {revision}",
  "header.diagnostics": "Диагностика",
  "header.language": "Язык",
  "header.language_en": "English",
  "header.language_ru": "Русский",

  "link.z2m": "Zigbee2MQTT",
  "link.ha": "Home Assistant",

  "reason.mqtt_unavailable": "брокер MQTT недоступен",
  "reason.mqtt_auth_failed": "брокер MQTT отклонил вход",
  "reason.bridge_unknown": "Zigbee2MQTT не сообщил о себе",
  "reason.version_unsupported": "эта версия Zigbee2MQTT не поддерживается",
  "reason.last_seen_disabled": "в Zigbee2MQTT выключена настройка last_seen",
  "reason.another_instance": "запущен другой Heatmaster",

  "store.config": "конфигурацию",
  "store.ledger": "сохранённые исходные настройки клапанов",
  "store.copy": "читаемую копию сохранённых исходных настроек",
  "store.state": "сохранённые состояния комнат",

  "group.schedule": "расписание",
  "group.active_group": "активная группа расписания",
  "group.sensor_source": "источник температуры",
  "group.frost_protection": "температура защиты от замерзания",
  "group.thermostat": "режим и целевая температура",
  "group.open_window": "обнаружение открытого окна",
  "group.child_lock": "защита от детей",

  "rooms.title": "Комнаты",
  "rooms.none": "Пока ни в одной зоне Home Assistant нет клапана, поэтому комнат нет.",
  "rooms.unknown": "Комнаты берутся из зон Home Assistant, поэтому без него они неизвестны.",
  "room.schedule": "Расписание: {name}",
  "room.state.schedule": "По расписанию",
  "room.state.override": "Установлено {target} до {end}",
  "room.state.off": "Выключено до {end}",
  "room.window.open": "Окно открыто с {since}",
  "room.window.open_contacts": "Окно открыто с {since} ({contacts})",
  "room.window.open_temperature": "Окно: температура падает с {since}",
  "room.window.heat": "Окно открыто, отопление включено снова спустя {limit}",
  "room.window.stay": "Окно открыто, защита от замерзания сохранена спустя {limit}",
  "room.window.heat_bare": "Окно открыто, отопление включено снова по истечении времени",
  "room.window.stay_bare": "Окно открыто, защита от замерзания сохранена по истечении времени",
  "room.window.suspended": "Окно открыто, отопление включено по запросу",
  "room.window.dropped": "Окно открыто: изменение на клапане отменено",
  "room.window.note.knob_does_nothing":
    "Клапаны выключены из-за окна, а ручка TRVZB в выключенном режиме ничего не делает",
  "room.window.note.command_waits":
    "Изменение для комнаты сохранено, но клапаны остаются в режиме открытого окна, пока окно не закроется",
  "season.winter": "Зима",
  "season.autumn_spring": "Осень/весна",
  "season.summer": "Лето",
  "header.season.forced": "{season} (принудительно до {until})",
  "header.season.forced_open": "{season} (принудительно)",
  "header.season.allowed": "отопление разрешено",
  "header.season.off": "отопление выключено",
  "header.season.warm": "на улице тепло: отопление выключено с {since}",
  "header.season.outdoor": "на улице {value} ({method})",
  "header.season.method.average": "среднее за {window}",
  "header.season.method.min": "минимум за {window}",
  "header.season.no_source": "нет датчика на улице",
  "header.season.no_data": "нет данных с улицы",
  "room.season.warm": "На улице тепло",
  "room.season.held": "{prefix}: отопление выключено",
  "room.season.resumed": "{prefix}: отопление включено по запросу",
  "room.season.ignored": "{prefix}: отопление выключено, изменение отменено",
  "house.mode.home": "Дома",
  "house.mode.away": "Нет дома",
  "house.mode.vacation": "Отпуск",
  "house.header.home": "Дома · дома {n}",
  "house.header.since": "{mode} с {since}",
  "house.header.planned": "Отпуск до {until}",
  "house.header.why": "{line} ({why})",
  "house.reason.untracked": "трекеры не заданы",
  "house.reason.presence": "по присутствию",
  "house.reason.keep_home": "включено удержание дома",
  "house.reason.link_lost": "нет связи с Home Assistant",
  "house.reason.no_report": "трекеры не сообщают",
  "house.reason.forced": "принудительно",
  "house.reason.planned": "по плану",
  "house.reason.after_away": "после долгого отсутствия",
  "house.vacation.title": "Отпуск",
  "heat.title": "Источники тепла",
  "heat.house": "Дом",
  "heat.on": "Тепло нужно",
  "heat.off": "Тепло не нужно",
  "heat.since": "с {time}",
  "heat.rooms": "Комнаты, которым нужно тепло",
  "heat.stale": "Нет свежих данных из комнат",
  "heat.reason.demand": "Комнатам нужно тепло",
  "heat.reason.frost_floor": "Комната ниже порога заморозков",
  "heat.reason.fail_safe": "Аварийный режим: нет свежих данных, тепло оставлено включённым",
  "heat.reason.on_delay": "Ждём перед включением",
  "heat.reason.min_on": "Держим включённым минимальное время",
  "heat.reason.min_off": "Держим выключенным минимальное время",
  "heat.reason.max_on": "Включено слишком долго, пауза",
  "heat.reason.idle": "Ни одной комнате тепло не нужно",
  "heat.reason.start_hold": "После запуска держим сохранённое состояние",
  "heat.entity": "Выход",
  "heat.entity_state.on": "включён",
  "heat.entity_state.off": "выключен",
  "heat.entity_state.unavailable": "недоступен",
  "heat.entity_state.missing": "не найден",
  "heat.no_outputs": "Выходов нет: показывается только потребность",
  "heat.armed": "Активирована: Heatmaster переключает выходы",
  "heat.not_armed": "Не активирована: выходы не переключаются",
  "heat.arm": "Активировать",
  "heat.disarm": "Деактивировать",
  "heat.disarm_note": "При деактивации выходы остаются как есть",
  "heat.arm_question":
    "Активировать {name}? Heatmaster начнёт переключать её выходы, а менять выходы нельзя, пока вы не деактивируете сеть.",
  "heat.disarm_question":
    "Деактивировать {name}? Heatmaster перестанет переключать выходы и оставит их как сейчас:\n{outputs}",
  "house.vacation.from": "С",
  "house.vacation.until": "До",
  "house.vacation.set": "Задать",
  "house.vacation.clear": "Сбросить",
  "room.house.until": "Отпуск до {until}",
  "room.house.held": "{prefix}: {celsius}",
  "room.house.resumed": "{prefix}: отопление включено по запросу",
  "room.house.ignored": "{prefix}: отопление остаётся слабым, изменение отменено",
  "room.child_lock.off": "Защита от детей: выкл.",
  "room.child_lock.always": "Защита от детей: всегда{from}",
  "room.child_lock.when_away": "Защита от детей: когда никого нет{from}",
  "room.child_lock.always.room": "Защита от детей: всегда",
  "room.child_lock.when_away.room": "Защита от детей: когда никого нет",
  "room.child_lock.from.schedule": " (из расписания {name})",
  "room.child_lock.from.house": " (по умолчанию для дома)",
  "room.heat.frost_floor": "Нужно тепло: ниже порога заморозков",
  "room.heat.below_target": "Нужно тепло: ниже целевой температуры",
  "room.heat.valve_heating": "Нужно тепло: клапан греет",
  "room.heat.not_counted_suffix": " (не учитывается)",
  "room.heat.not_counted": "Её запросы тепла не учитываются",
  "room.season.waits": "{prefix}: отопление выключено, изменение ждёт включения отопления",
  "room.window.hours": "{n} ч",
  "room.window.minutes": "{n} мин",
  "room.state.origin": "Изменено: {origin}",
  "room.end.next_change": "следующего изменения по расписанию",
  "room.end.manual": "отмены",
  "room.origin.climate": "Home Assistant",
  "room.origin.api": "эта страница",
  "room.resume": "Вернуть расписание",
  "room.reset": "Начать заново",
  "room.reset_confirm":
    "Начать заново? Сохранённые состояния комнат будут сброшены, и каждая комната вернётся к своему расписанию.",
  "room.no_schedule": "Расписания нет",
  "room.not_managed": "Не управляется",
  "room.not_managed_hint":
    "Heatmaster ничего не записывает в клапаны этой комнаты. Он начнёт, когда конфигурация будет сохранена, а связь с Home Assistant — настроена.",
  "room.not_managed_hint.unlinked":
    "Heatmaster ничего не записывает в клапаны этой комнаты. Он начнёт, когда будет настроена связь с Home Assistant (HA_URL и HA_TOKEN).",
  "room.not_managed_hint.no_config":
    "Heatmaster ничего не записывает в клапаны этой комнаты. Он начнёт, когда будет применена конфигурация.",
  "room.not_managed_hint.no_schedule":
    "Heatmaster ничего не записывает в клапаны этой комнаты. Он начнёт, когда в конфигурации появится расписание.",
  "rooms.temperature": "Температура",
  "rooms.target": "Цель",
  "rooms.sync": "Синхронизация",
  "rooms.degraded": "Ограничено: в комнате нет работающего датчика температуры",
  "rooms.valves": "Клапаны",
  "rooms.no_valves": "В комнате нет клапанов.",

  "valve.id": "Идентификатор",
  "valve.membership": "Статус",
  "valve.liveness": "Отклик",
  "valve.sync": "Синхронизация",
  "valve.battery": "Батарея {percent} %",
  "valve.child_lock.locked": "заблокирован",
  "valve.child_lock.unlocked": "разблокирован",
  "valve.refresh": "Запросить данные",
  "valve.restore": "Вернуть исходные настройки",
  "valve.forget": "Забыть",
  "valve.forget_question":
    "Забыть клапан {name}? Его сохранённые исходные настройки будут удалены без возможности восстановления.",
  "valve.heat_network": "Сеть отопления: {name}",
  "valve.not_supported": "Не поддерживается",
  "valve.stranded":
    "Этого клапана больше нет ни в Home Assistant, ни в Zigbee2MQTT. Если его убрали, забудьте его.",

  "others.title": "Другие клапаны",
  "others.none": "Нет клапанов вне комнат.",
  "others.hint":
    "Эти клапаны не входят ни в одну комнату. Чтобы клапан получил комнату, отнесите его устройство к зоне в Home Assistant.",
  "others.hint_without_ha": "Эти клапаны не входят ни в одну комнату.",
  "others.not_reported": "Клапан ещё ничего не сообщил.",
  "others.reported": "Сообщённые значения",

  "house.frozen.not_loaded":
    "Состав комнат зафиксирован по последним сохранённым данным Home Assistant: Home Assistant ещё не загружен. Клапаны продолжают работать по расписаниям, но ни один клапан не добавляется в комнату и не убирается из неё.",
  "house.frozen.link_down":
    "Состав комнат зафиксирован по последним сохранённым данным Home Assistant: нет связи с Home Assistant. Клапаны продолжают работать по расписаниям, но ни один клапан не добавляется в комнату и не убирается из неё.",
  "house.unlinked":
    "Связь с Home Assistant не настроена (HA_URL и HA_TOKEN), поэтому Heatmaster не управляет ни одной комнатой.",
  "frozen_reason.not_loaded": "Home Assistant ещё не загружен",
  "frozen_reason.link_down": "нет связи с Home Assistant",

  "config_unreadable.title": "Сохранённую конфигурацию не удаётся прочитать",
  "config_unreadable.why":
    "Heatmaster не управляет комнатами и оставляет все клапаны как есть. Так бывает, если конфигурация нарушает правило формата: например, два идентификатора расписаний дают одну и ту же метку Home Assistant (label_id_duplicate) или идентификатор расписания заканчивается дефисом или подчёркиванием с цифрами (schedule_id_reserved), или если она имеет вид версий 0.1 или 0.2, которые эта версия больше не преобразует (сначала обновитесь через 0.9.x). Файл config.json в каталоге данных Heatmaster не изменён.",
  "config_unreadable.recover":
    "Чтобы всё исправить, напишите верную конфигурацию в редакторе ниже, отметьте «Перезаписать нечитаемую конфигурацию» и нажмите «Применить». Старый файл останется рядом под именем config.unreadable.<время>.json. Можно и поправить config.json вручную, а затем перезапустить Heatmaster.",

  "pending.title": "Клапаны, ожидающие подключения к комнате",
  "pending.hint":
    "Каждый из этих клапанов относится к комнате, но Heatmaster пока не взял его под управление. Heatmaster повторяет попытку не реже раза в 30 секунд и сразу, как только клапан что-то сообщит. Клапан с нечитаемыми исходными настройками ждёт, пока вы их не примете.",
  "pending.item": "{name} → комната «{room}»",
  "pending.unreadable": "Настройки, которые не удалось прочитать: {settings}",
  "pending.reason.house_frozen": "состав комнат зафиксирован, пока Home Assistant не вернётся",
  "pending.reason.ledger_unreadable":
    "не удаётся прочитать сохранённые исходные настройки клапанов",
  "pending.reason.transport_unusable": "клапан сейчас недоступен",
  "pending.reason.valve_not_observed": "клапан ещё не сообщил свои настройки",
  "pending.reason.originals_unreadable":
    "часть текущих настроек клапана не удаётся прочитать, поэтому их нельзя сохранить как исходные",
  "pending.accept": "Принять неизвестные исходные настройки",
  "pending.accept_question":
    "Принять неизвестные исходные настройки клапана {name}? Heatmaster возьмёт его под управление, не зная часть его исходных настроек, и не сможет вернуть их, когда клапан выйдет из комнаты.",

  "unused.title": "Неиспользуемые записи конфигурации",
  "unused.hint": "Сохранены на случай, если в зоне появится клапан.",

  "ha_changes.title": "Изменено в Home Assistant",
  "ha_changes.hint":
    "Эти версии конфигурации пришли из Home Assistant: изменения меток и импорт датчиков по метке room_temperature_sensor. Сначала самые новые.",
  "ha_changes.revision": "Версия {revision}, {time}",
  "ha_changes.item.schedule": "Расписание зоны «{area}»: {schedule}",
  "ha_changes.item.sensor_added": "Датчик {entity} добавлен в зону «{area}»",
  "ha_changes.item.sensor_removed": "Датчик {entity} убран из зоны «{area}»",
  "ha_changes.item.sensors_imported":
    "Датчики зоны «{area}» импортированы по метке room_temperature_sensor",
  "ha_changes.item.contact_added": "Датчик окна {entity} добавлен в зону «{area}»",
  "ha_changes.item.contact_removed": "Датчик окна {entity} убран из зоны «{area}»",
  "ha_changes.item.override_end": "Конец ручной настройки в {area}",
  "ha_changes.item.window_setting": "Настройка окна {setting} в {area}: {value}",
  "ha_changes.item.season_off_setting": "Настройка вне сезона {setting} в {area}: {value}",
  "ha_changes.item.house_mode_setting": "Настройка отсутствия {setting} в {area}: {value}",
  "ha_changes.item.child_lock_setting": "Защита от детей в {area}: {value}",
  "ha_changes.item.child_lock_setting.house": "Защита от детей для дома: {value}",

  "unassigned.reason.no_area": "у его устройства нет зоны в Home Assistant",
  "unassigned.reason.ignored_area": "у его зоны есть метка heatmaster_ignore",
  "unassigned.reason.not_in_ha": "в Home Assistant для него нет устройства",

  "plan.pending": "Клапаны, которые продолжают ждать",

  "problems.title": "Проблемы",
  "problems.none": "Проблем нет.",

  "originals.found":
    "Найдены сохранённые исходные настройки {count} клапанов от прежней установки. Импортируйте их, прежде чем добавлять клапаны; ненужные можно потом забыть",
  "originals.import": "Импортировать сохранённые исходные настройки",
  "originals.import_empty": "Начать с пустой записи",
  "originals.import_empty_question":
    "Начать с пустой записи исходных настроек? У клапанов, которыми Heatmaster занимался раньше, исходных настроек не будет.",
  "originals.copy_records": "В сохранённой копии записей: {count}.",
  "originals.no_copy": "Нет сохранённой копии для импорта.",

  "editor.title": "Конфигурация (YAML)",
  "editor.preview": "Предпросмотр",
  "editor.apply": "Применить",
  "editor.reload": "Загрузить заново",
  "editor.overwrite": "Перезаписать нечитаемую конфигурацию",
  "editor.dirty": "Есть изменения, которые не применены.",
  "editor.server_changed":
    "Конфигурация на сервере изменилась. Ваш текст сохранён; нажмите «Загрузить заново», чтобы заменить его.",
  "editor.applied": "Применено как версия {revision}.",

  "plan.title": "Планируемое изменение",
  "plan.revision": "Конфигурация станет версией {revision}.",
  "plan.joining": "Клапаны, которые будут подключены к комнате",
  "plan.original": "{setting}: {value} ({evidence})",
  "plan.unreadable": "{setting}: прочитать не удалось",
  "plan.writes": "Запись в клапаны",
  "plan.nothing": "Ничего записано не будет.",
  "plan.held": "После этого изменения запись остаётся остановленной.",
  "plan.not_held": "После этого изменения Heatmaster будет записывать настройки в клапаны.",

  "sync.in_sync": "согласовано",
  "sync.pending": "ждём клапан",
  "sync.not_holding": "клапан не сохраняет настройку",
  "sync.unverified": "ещё не проверено",
  "sync.held": "запись остановлена",
  "sync.frozen": "заморожено",

  "sync_reason.frozen": "комната заморожена",
  "sync_reason.writes_held": "запись в клапаны остановлена",
  "sync_reason.not_heard": "клапан ещё не ответил",
  "sync_reason.not_taken": "клапан не принял настройку",
  "sync_reason.waiting_for_budget": "ждём лимит записей",
  "sync_reason.waiting_for_valve": "отправлено, ждём подтверждения клапана",
  "sync_reason.valve_silent": "клапан не отвечает",

  "membership.managed": "управляется",
  "membership.pending": "ожидает подключения к комнате",
  "membership.releasing": "возвращается",
  "membership.stray": "посторонний",
  "membership.orphan": "без комнаты",
  "membership.frozen": "заморожен",

  "liveness.unknown": "неизвестно",
  "liveness.live": "отвечает",
  "liveness.silent": "молчит",

  "mode.off": "выключен",
  "mode.auto": "авто",
  "mode.heat": "нагрев",

  "severity.warning": "Предупреждение",
  "severity.error": "Ошибка",
  "severity.critical": "Критично",

  "setting.day_mon": "Расписание на понедельник",
  "setting.day_tue": "Расписание на вторник",
  "setting.day_wed": "Расписание на среду",
  "setting.day_thu": "Расписание на четверг",
  "setting.day_fri": "Расписание на пятницу",
  "setting.day_sat": "Расписание на субботу",
  "setting.day_sun": "Расписание на воскресенье",
  "setting.active_group": "Активная группа расписания",
  "setting.sensor_source": "Источник температуры",
  "setting.frost_protection": "Температура защиты от замерзания",
  "setting.system_mode": "Режим",
  "setting.setpoint": "Целевая температура",
  "setting.open_window": "Обнаружение открытого окна",
  "setting.child_lock": "Защита от детей",

  "evidence.acked": "подтверждено клапаном",
  "evidence.echoed": "как сообщил Zigbee2MQTT",
  "evidence.none": "проверить нельзя",

  "problem.config_unreadable":
    "Не удаётся прочитать конфигурацию Heatmaster. Клапаны оставлены как есть. Как всё исправить, написано в сообщении вверху страницы",
  "problem.ledger_unreadable":
    "Не удаётся прочитать сохранённые исходные настройки клапанов. Клапаны оставлены как есть",
  "problem.pacing_unreadable":
    "Не удаётся прочитать сохранённый учёт разрешённых записей в клапаны. Heatmaster начинает с пустым запасом у каждого клапана и пишет по мере его восстановления: одна запись в 30 минут на клапан",
  "problem.transport_unusable": "Heatmaster не может использовать {transport}: {reason}",
  "problem.link_down": "Нет связи с {name}",
  "problem.valve_pending": "Клапан {name} пока не удаётся подключить к комнате «{room}»: {reason}",
  "problem.ha_link_required":
    "Связь с Home Assistant не настроена (HA_URL и HA_TOKEN), поэтому комнаты не управляются",
  "problem.rooms_frozen":
    "Состав комнат зафиксирован по последним сохранённым данным Home Assistant: {reason}",
  "problem.no_schedule":
    "В конфигурации нет расписания, поэтому комнаты не управляются. Добавьте расписание в конфигурацию",
  "problem.valve_not_in_ha":
    "В Home Assistant нет устройства клапана {name}; он остаётся в прежней комнате",
  "problem.valve_orphan": "Клапан {name} больше не входит ни в одну комнату и не был возвращён",
  "problem.valve_unsupported": "Модель клапана {name} не поддерживается",
  "problem.valve_silent": "Клапан {name} не отвечает",
  "problem.setting_not_holding": "Клапан {name} не сохраняет настройку «{setting}»",
  "problem.release_stalled": "Клапан {name} пока не удалось вернуть к исходным настройкам",
  "problem.schedule_clamped": "Клапан {name} допускает только {min}–{max} °C",
  "problem.room_no_temperature": "В комнате «{name}» нет работающего датчика температуры",
  "problem.sensor_stale": "Датчик {name} перестал присылать данные",
  "problem.sensor_out_of_range": "Датчик {name} показывает неправдоподобную температуру",
  "problem.sensor_liveness_unobservable":
    "Heatmaster не может определить, работает ли датчик {name}",
  "problem.feed_lost":
    "Клапан {name} не получает температуру комнаты и использует собственный датчик",
  "problem.state_unreadable":
    "Сохранённые состояния комнат не удаётся прочитать. Heatmaster не записывает режим и уставку ни в один клапан, пока вы не начнёте заново",
  "problem.store_write_failed":
    "Heatmaster не смог сохранить {store}. Проверьте диск: запись в клапаны может быть остановлена, пока сохранение не удастся",
  "problem.tick_failed":
    "Внутренний сбой Heatmaster при выборе того, что отправить: клапаны не получают ни записей, ни температуры комнаты. Смотрите его журнал",
  "problem.sensor_label_unused":
    "У датчика {name} есть метка heatmaster_temp_sensor, но ни одна комната его не использует: {reason}",
  "problem.sensor_label_unused.no_area": "датчик не отнесён ни к одной зоне",
  "problem.sensor_label_unused.area_not_room": "в его зоне нет клапана, поэтому это не комната",
  "problem.sensor_label_unused.entry_unavailable":
    "для его комнаты нельзя завести запись в конфигурации (записей уже 64 или идентификатор зоны не подходит Heatmaster)",
  "problem.sensor_label_unused.sensor_unknown": "Home Assistant не знает такого датчика",
  "problem.sensor_label_unused.sensor_not_temperature": "это не датчик температуры",
  "problem.sensor_label_unused.sensor_on_valve": "он принадлежит клапану",
  "problem.sensor_label_unused.sensor_limit": "в комнате уже максимальное число датчиков",
  "problem.legacy_label_present":
    "У комнаты «{name}» есть датчики Heatmaster, но у {entities} всё ещё стоит метка room_temperature_sensor. Ваша автоматизация продолжает передавать температуру в комнату, пока вы не снимете метку room_temperature_sensor с датчиков комнаты",
  "problem.entry_unavailable":
    "Для зоны {name} нельзя завести запись в конфигурации (записей уже 64 или идентификатор зоны не подходит Heatmaster), поэтому её метки {labels} не учитываются",
  "problem.label_foreign":
    "Метка Home Assistant {name} похожа на метку расписания Heatmaster, но ею не является, поэтому Heatmaster её не трогает",
  "problem.ha_label_failed":
    "Heatmaster не смог изменить метки в Home Assistant ({op}, {name}): {error}",
  "label_error.unauthorized":
    "пользователь токена не администратор Home Assistant, а менять метки может только администратор",
  "label_error.timeout": "Home Assistant не ответил вовремя",
  "label_error.link_down": "связь с Home Assistant прервалась",
  "label_op.createLabel": "создание метки",
  "label_op.renameLabel": "переименование метки",
  "label_op.deleteLabel": "удаление метки",
  "label_op.labelArea": "назначение метки зоне",
  "label_op.labelEntity": "назначение метки датчику",
  "problem.contact_label_unused":
    "У датчика окна {name} есть метка heatmaster_window_sensor, но ни одна комната его не использует: {reason}",
  "problem.contact_label_unused.no_area": "датчик не отнесён ни к одной зоне",
  "problem.contact_label_unused.area_not_room": "в его зоне нет клапана, поэтому это не комната",
  "problem.contact_label_unused.entry_unavailable":
    "для его комнаты нельзя завести запись в конфигурации (записей уже 64 или идентификатор зоны не подходит Heatmaster)",
  "problem.contact_label_unused.contact_unknown": "Home Assistant не знает такого датчика",
  "problem.contact_label_unused.contact_not_binary": "это не бинарный датчик",
  "problem.contact_label_unused.contact_limit": "в комнате уже максимальное число датчиков окон",
  "problem.contact_unavailable":
    "Датчик окна {name} слишком долго недоступен, поэтому его больше не учитывают",
  "problem.window_open_too_long": "Окно в комнате {name} открыто дольше положенного срока",
  "problem.outdoor_unavailable":
    "Источник уличной температуры {name} недоступен больше часа; учитываются уже полученные значения",
  "problem.outdoor_source_missing":
    "Источника уличной температуры {name} нет в Home Assistant, или у него нет температуры",
  "problem.tracker_missing":
    "Объекта присутствия {name} нет в Home Assistant, поэтому он не учитывается",
  "problem.zone_missing": "Зоны дома {name} нет в Home Assistant, поэтому она не учитывается",
  "problem.frost_floor":
    "В комнате {name} температура ниже порога защиты от замерзания, поэтому комната запрашивает тепло",
  "problem.heat_fail_safe":
    "Данные сети отопления {name} устарели, поэтому её запрос тепла задаёт аварийный режим",
  "problem.heat_output_max_on":
    "Выходы сети отопления {name} были включены максимально допустимое время и выключены на паузу",
  "problem.heat_output_not_armed":
    "У сети отопления {name} есть выходы, но она не активирована, поэтому Heatmaster их не переключает",
  "problem.heat_output_missing":
    "Выхода {name} сети отопления {network} нет в Home Assistant, или он недоступен",
  "problem.heat_output_not_following":
    "Выход {name} сети отопления {network} не выполняет команды Heatmaster",
  "problem.valve_no_heat_network":
    "Клапан {name} не входит ни в одну сеть отопления, поэтому запросы тепла его комнаты не доходят до источника тепла",
  "problem.valve_temperature_implausible":
    "Клапан {name} показывает температуру более чем на 8 °C ниже датчика комнаты, поэтому его показания и отчёт о нагреве не учитываются",
  "problem.contact_battery_low": "У датчика окна {name} низкий заряд батареи: {battery} %",
  "problem.valve_battery_low": "У клапана {name} низкий заряд батареи: {battery} %",
  "problem.room_not_warming":
    "В комнате «{name}» не теплеет уже час, хотя клапаны греют: рост {rise} °C",
  "problem.valve_off_schedule":
    "Клапан {name} не выполняет своё расписание: показывает {shown} °C, а по его неделе должно быть {expected} °C",
  "problem.notify_service_missing":
    "Служба уведомлений {name} указана в настройках, но Home Assistant её не предоставляет, поэтому ничего в неё не отправляется",
  "problem.sensor_unlabellable":
    "Датчик {name} есть в конфигурации, но в реестре Home Assistant его нет, поэтому Heatmaster не может его пометить",

  "error.config_unreadable":
    "Конфигурацию не удаётся прочитать, поэтому её нельзя изменить. Смотрите сообщение вверху страницы.",
  "error.revision_conflict":
    "Конфигурацию изменил кто-то другой: вы правили версию {expected}, на сервере версия {current}. Загрузите её заново и внесите правки ещё раз.",
  "error.timezone_missing":
    "Часовой пояс неизвестен. Укажите timezone в настройках конфигурации: связи с Home Assistant нет, и он не сообщит часовой пояс дома.",
  "error.ha_link_missing": "Для датчика {sensor} нужна связь с Home Assistant, а она не настроена.",
  "error.ha_link_missing.contact":
    "Для датчика окна {contact} нужна связь с Home Assistant, а она не настроена.",
  "error.sensor_unknown": "Датчика {sensor} нет в Home Assistant.",
  "error.sensor_not_temperature": "{sensor} не является датчиком температуры.",
  "error.sensor_on_valve": "{sensor} принадлежит клапану и не может быть датчиком комнаты.",
  "error.contact_unknown": "Датчика окна {contact} нет в Home Assistant.",
  "error.contact_not_binary":
    "{contact} не является бинарным датчиком и не может быть датчиком окна.",
  "error.valve_unknown": "Клапан {valveId} неизвестен Heatmaster.",
  "error.valve_unsupported": "Модель клапана {valveId} не поддерживается.",
  "error.ledger_unreadable":
    "Не удаётся прочитать сохранённые исходные настройки клапанов, поэтому добавлять клапаны нельзя.",
  "error.transport_unusable": "Клапан {valveId} сейчас недоступен.",
  "error.valve_not_orphan": "Клапан {valveId} не лишён комнаты.",
  "error.valve_managed":
    "Клапан {valveId} находится в комнате. Сначала уберите его из конфигурации.",
  "error.valve_not_pending":
    "Клапан {valveId} не ожидает принятия неизвестных исходных настроек. Возможно, он уже подключён к своей комнате.",
  "error.schedule_in_use":
    "Пока есть комнаты, в конфигурации нужно хотя бы одно расписание: например, оно нужно комнате {roomId}.",
  "error.not_ready": "Heatmaster ещё запускается. Повторите чуть позже.",
  "error.mqtt_fault": "Проблема с подключением к MQTT: {reason}.",
  "error.body_invalid": "Запрос некорректен.",
  "error.config_or_yaml": "В запросе должен быть либо config, либо yaml: не оба и не ни одного.",
  "error.yaml_invalid": "YAML не удаётся прочитать.",
  "error.config_invalid": "В конфигурации есть ошибки:",
  "error.body_too_large": "Запрос слишком большой.",
  "error.not_found": "По этому адресу ничего нет.",
  "error.internal": "Внутренний сбой Heatmaster. Смотрите его журнал.",
  "error.room_unknown": "Комнаты {roomId} нет.",
  "error.state_unreadable":
    "Сохранённые состояния комнат не удаётся прочитать, поэтому комнаты нельзя изменить. Начните заново, чтобы вернуть все комнаты к их расписаниям.",
  "error.state_readable": "Сохранённые состояния комнат читаются, начинать заново не нужно.",
  "error.schedule_unknown": "Расписания {scheduleId} нет.",
  "error.vacation_range_invalid":
    "Отпуск должен закончиться после начала и позже текущего момента.",
  "error.heat_network_unknown": "Сети отопления {networkId} нет.",
  "error.heat_network_no_outputs":
    "У сети отопления {networkId} нет выходов, поэтому её нельзя активировать.",
  "error.heat_network_armed":
    "Сеть отопления {networkId} активирована: её выходы нельзя менять, а саму сеть — удалять. Сначала деактивируйте её.",
  "error.limits_outside_valves":
    "Пределы комнаты {roomId} выходят за диапазон её клапанов, {min}–{max} °C.",
  "error.override_until_invalid":
    "Окончание {until} должно быть позже текущего момента и не дальше самой долгой ручной настройки комнаты.",
  "error.admin_only": "Это может сделать только администратор Home Assistant.",
  "error.valve_not_unassigned": "Клапан {valveId} уже в комнате.",
  "error.area_unknown": "В Home Assistant нет зоны {areaId}.",
  "error.ha_write_failed": "Home Assistant не внёс изменение ({code}).",
  "error.config_missing": "Конфигурации ещё нет.",
  "error.ask_limited": "Клапан {valveId} только что получил запрос. Повторите через минуту.",
  "error.not_started": "Heatmaster ещё не закончил запуск.",
  "error.store_locked":
    "Файл Heatmaster не удалось прочитать при загрузке, поэтому Heatmaster не будет его перезаписывать. Для исходных настроек клапанов нажмите «Импортировать сохранённые исходные настройки». Для конфигурации напишите верную в редакторе, отметьте «Перезаписать нечитаемую конфигурацию» и примените её; старый файл останется рядом.",
  "error.no_originals_copy": "Нет читаемой копии сохранённых исходных настроек.",
  "error.ledger_readable": "Сохранённые исходные настройки читаются, импортировать нечего.",
  "error.device_unknown": "Устройство {deviceId} неизвестно.",
  "error.mqtt_not_connected": "Heatmaster не подключён к брокеру MQTT.",
  "error.mqtt_timeout": "Брокер MQTT не ответил вовремя.",
  "error.mqtt_refused": "Брокер MQTT отклонил запрос (код причины {reasonCode}).",
  "error.topic_invalid": "Тема MQTT {topic} недопустима.",
  "error.io_failed": "Heatmaster не смог прочитать или записать свои файлы. Проверьте диск.",
  "error.network": "Не удаётся связаться с Heatmaster.",
  "error.http": "Сервер ответил со статусом {status}, а не ответом Heatmaster.",
};

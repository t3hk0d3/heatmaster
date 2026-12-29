import type { Dictionary } from "../i18n.ts";

export const ru: Dictionary = {
  "app.title": "Heatmaster",
  "app.loading": "Ожидание первого состояния от Heatmaster…",

  // The Lit panel (index.html).
  "panel.header.problems": "Проблем: {n}",
  "panel.header.viewer": "{name} · {role}",
  "panel.dry_run.title": "Пробный режим",
  "panel.dry_run.on": "Включить пробный режим",
  "panel.dry_run.on_question":
    "Включить пробный режим для всего дома? Heatmaster перестанет отправлять что-либо в клапаны и переключать источники тепла. Каждый клапан продолжит работать с теми настройками, которые есть в нём сейчас, а изменения будут только сохраняться.",
  "panel.role.admin": "администратор",
  "panel.role.family": "семья",
  "panel.admin.menu": "Меню администратора",
  "panel.admin.editor": "Изменить конфигурацию в YAML",
  "panel.admin.diagnostics": "Скачать диагностику",
  "panel.dry_run.off": "Выключить пробный режим",
  "panel.admin.classic": "Классическая страница",
  "panel.editor.discard_question": "Отменить изменения в тексте? Они не применены.",
  "panel.editor.close": "Закрыть",
  "panel.editor.revision": "Версия {revision}",
  "panel.strip.season": "Сезон",
  "panel.strip.auto": "авто",
  "panel.strip.forced": "задан вручную",
  "panel.strip.heating_allowed": "Отопление разрешено",
  "panel.strip.heating_off": "Отопление выключено",
  "panel.strip.house": "Режим дома",
  "panel.strip.forced_rule.home": "Задан вручную, пока не уйдут все, у кого телефон",
  "panel.strip.forced_rule.home_soon":
    "Задан вручную, как минимум пока не уйдут все, у кого телефон",
  "panel.strip.forced_rule.left": "Задан вручную, как минимум пока не уйдут все, у кого телефон",
  "panel.strip.forced_rule.empty": "Задан вручную, пока не придёт кто-то с телефоном",
  "panel.strip.forced_rule.empty_or":
    "Задан вручную, пока не придёт кто-то с телефоном или не включат: {names}",
  "panel.strip.forced_rule.empty_soon":
    "Задан вручную, как минимум пока не придёт кто-то с телефоном",
  "panel.strip.forced_rule.absence": "Задан вручную, пока все не уйдут и кто-то не вернётся",
  "panel.strip.forced_rule.cleared": "Задан вручную, пока не вернут «Авто»",
  "panel.strip.forced_rule.vacation": "Задан вручную, пока не закончится запланированный отпуск",
  "panel.strip.forced_rule.after": "Задан вручную, как минимум до конца запланированного отпуска",
  "panel.strip.forced_rule.event":
    "Задан вручную, пока не придёт кто-то с телефоном или не закончится запланированный отпуск",
  "panel.strip.near_home": "Кто-то рядом с домом",
  "panel.strip.warm":
    "Отапливается как минимум до {at} к возвращению, потом «{mode}», если никто не вернётся",
  "panel.strip.demand": "Запрос тепла",
  "panel.strip.networks_on": "Включено: {names}",
  "panel.strip.output": "Источники тепла",
  "panel.strip.outputs": "включено: {on} · выключено: {off}",
  "panel.strip.armed": "активировано: {armed} · без переключения: {dry}",
  "panel.strip.no_networks": "Нет источников тепла",
  "panel.tabs": "Вкладки",
  "panel.tabs.rooms": "Комнаты",
  "panel.room_not_found": "Комнаты «{id}» нет. Показаны все комнаты.",
  "panel.tabs.schedules": "Расписания",
  "panel.schedule_not_found": "Такого расписания нет. Показаны все расписания.",
  "panel.schedule_gone": "Расписания «{name}» больше нет. Показаны все расписания.",
  "panel.schedules.title": "Расписания",
  "panel.schedules.count": "Расписаний: {n}",
  "panel.schedules.count_rooms": "Комнат: {n}",
  "panel.schedules.count_default": "по умолчанию: {name}",
  "panel.schedules.new": "Новое расписание",
  "panel.schedules.back": "Все расписания",
  "panel.schedules.empty": "Расписаний пока нет. Пока нет расписания, комнаты не управляются.",
  "panel.schedules.unreadable":
    "Сохранённую конфигурацию не удаётся прочитать, поэтому расписания не показаны.",
  "panel.schedules.col.schedule": "Расписание",
  "panel.schedules.col.week": "Неделя",
  "panel.schedules.col.rooms": "Комнаты",
  "panel.schedules.col.valves": "Клапаны",
  "panel.schedules.default": "по умолчанию",
  "panel.schedules.unused": "Не используется",
  "panel.schedules.no_rooms": "Нет комнат",
  "panel.schedules.no_valves": "Нет управляемых клапанов",
  "panel.schedules.up_to_date": "Клапаны актуальны",
  "panel.schedules.up_to_date_of": "Актуальных клапанов: {m} из {n}",
  "panel.schedules.season_week": "Неделя сезона «{season}»",
  "panel.schedules.menu": "Действия: {name}",
  "panel.schedules.action.edit": "Изменить",
  "panel.schedules.action.rename": "Переименовать",
  "panel.schedules.action.duplicate": "Создать копию",
  "panel.schedules.action.assign": "Назначить комнатам",
  "panel.schedules.action.default": "Сделать по умолчанию",
  "panel.schedules.action.delete": "Удалить",
  "panel.schedules.is_default": "Это расписание по умолчанию",
  "panel.schedules.used_by": "Комнат с этим расписанием: {n}",
  "panel.schedule_dialog.title.rename": "Переименовать «{name}»",
  "panel.schedule_dialog.title.duplicate": "Копия расписания «{name}»",
  "panel.schedule_dialog.title.assign": "Комнаты с расписанием «{name}»",
  "panel.schedule_dialog.title.default": "Сделать «{name}» расписанием по умолчанию",
  "panel.schedule_dialog.title.delete": "Удалить «{name}»",
  "panel.schedule_dialog.create": "Создать",
  "panel.schedule_dialog.reading": "Чтение конфигурации…",
  "panel.schedule_dialog.name_taken": "Другое расписание уже называется «{name}».",
  "panel.schedule_dialog.name_invalid":
    "В названии не больше 64 символов, без управляющих символов.",
  "panel.schedule_dialog.new_week":
    "Сначала каждый день одинаков: с 00:00 «Эко», с 07:00 «Комфорт», с 22:00 «Эко». Затем откроется страница расписания, где это можно изменить.",
  "panel.schedule_dialog.first":
    "Это первое расписание, поэтому оно станет расписанием по умолчанию. По нему будут работать все комнаты.",
  "panel.schedule_dialog.full": "Расписаний: 64. Больше добавить нельзя.",
  "panel.schedule_dialog.copies":
    "Копируются недели, режимы дома и защита от детей. Комнат у копии нет.",
  "panel.schedule_dialog.now": "Сейчас: «{schedule}»",
  "panel.schedule_dialog.now_unchecked": "Сейчас: «{schedule}» · без отметки перейдёт на «{to}»",
  "panel.schedule_dialog.moves": "Перейдёт с «{from}» на «{to}»",
  "panel.schedule_dialog.moving": "Сменят расписание: {rooms}",
  "panel.schedule_dialog.leave_question":
    "Закрыть без сохранения? Комнаты, которые вы здесь изменили, останутся на нынешних расписаниях.",
  "panel.schedule_dialog.locked":
    "Это расписание по умолчанию. Чтобы снять с него комнату, назначьте ей другое расписание.",
  "panel.schedule_dialog.no_rooms": "Комнат пока нет.",
  "panel.schedule_dialog.move":
    "Эти комнаты следуют расписанию по умолчанию и перейдут с «{from}» на «{to}»:",
  "panel.schedule_dialog.others_stay": "Комнаты со своим расписанием останутся на нём.",
  "panel.schedule_dialog.none_move":
    "Ни одна комната не сменит расписание: расписанию по умолчанию не следует ни одна.",
  "panel.schedule_dialog.delete_sure":
    "Комнат с этим расписанием нет. Его недели и настройки пропадут, отменить это нельзя.",
  "panel.schedule_dialog.used_by_rooms":
    "Его нельзя удалить, пока оно назначено этим комнатам. Сначала назначьте им другое расписание:",
  "panel.schedule_dialog.used_by_entries":
    "Его нельзя удалить, пока оно указано в этих записях конфигурации. Их пространства сейчас не комнаты, поэтому сначала измените записи в редакторе YAML:",
  "panel.schedule_dialog.changed_elsewhere":
    "Конфигурацию тем временем изменили в другом месте, поэтому ничего не сохранено. Здесь показано, как всё сейчас.",
  "panel.schedule_dialog.maybe_saved": "Возможно, то, что вы подтвердили, уже сохранено.",
  "panel.schedule_dialog.not_there":
    "На одну из попыток ответ не пришёл, и в конфигурации нет именно того, что вы подтвердили: это не сохранилось или что-то с тех пор изменили. Здесь показано, как всё сейчас.",
  "panel.schedule_dialog.earlier_saved":
    "Ваша прошлая попытка, на которую не пришёл ответ, сохранена. Здесь показано, как всё сейчас.",
  "panel.schedule_dialog.earlier_created":
    "Ваша прошлая попытка, на которую не пришёл ответ, сохранена: появилось новое расписание «{name}».",
  "panel.schedule_dialog.create_another":
    "Подтверждайте ещё раз, только если нужно и второе расписание.",
  "panel.schedule_dialog.already_saved":
    "Это сохранено: в конфигурации уже есть именно то, что вы хотели.",
  "panel.schedule_dialog.check_again": "Проверьте и подтвердите ещё раз.",
  "panel.schedule_dialog.offline":
    "Связь потеряна. Комната, добавленная за это время, тоже сменила бы расписание, но здесь она не названа. Поэтому подтвердить можно, только когда связь восстановится.",
  "panel.changes_dropped": "Ваши изменения не сохранены и потеряны.",
  "panel.changes_unknown":
    "Неизвестно, прошло ли последнее сохранение. Всё, что не сохранилось, потеряно.",
  "panel.connection.lost": "Связь потеряна. Значения могут быть устаревшими; переподключение…",
  "panel.saved": "Сохранено · {what}",
  "panel.saved.blocked": "Сохранено, но пока не начнётся · {what}",
  "panel.saved.kept": "Принято · {what}",
  "panel.saved.kept_blocked": "Принято, но пока не начнётся · {what}",
  "panel.saved.lost_on_restart":
    "Это действует, но записать на диск не удалось: при перезапуске Heatmaster это пропадёт",
  "panel.saved.dates_lost_on_restart":
    "Записать даты на диск не удалось: при перезапуске Heatmaster они пропадут",
  "panel.saved.cleared_lost_on_restart":
    "Это действует, но записать на диск не удалось: после перезапуска Heatmaster отпуск может вернуться, и комнаты остынут",
  "panel.saved.close": "Закрыть сообщение",
  "panel.saved.unsent": "В клапаны пока ничего не отправлено",
  "panel.saved.off": "выключено",
  "panel.saved.resume": "снова по расписанию",
  "panel.saved.resync": "пересинхронизация клапанов",
  "panel.saved.moved": "{valve} → {room}",
  "panel.saved.schedule": "расписание «{name}»",
  "panel.saved.schedule.new": "новое расписание «{name}»",
  "panel.saved.schedule.rename": "новое название расписания: «{name}»",
  "panel.saved.schedule.duplicate": "копия «{name}»",
  "panel.saved.schedule.assign": "комнаты с расписанием «{name}»",
  "panel.saved.schedule.default": "расписание по умолчанию: «{name}»",
  "panel.saved.schedule.delete": "расписание «{name}» удалено",
  "panel.saved.vacation_cleared": "даты отпуска очищены",
  "panel.saved.event_ignored": "событие календаря не учитывается",
  "panel.saved.modes": "настройки страницы «Сезоны и режимы»",
  "panel.saved.choice_open": "Выбранные там сезон, режим или даты отпуска ещё не сохранены.",
  "panel.saved.stop": "Пробный режим включён для всего дома",
  "panel.saved.release": "Пробный режим выключен, Heatmaster снова управляет клапанами",
  "panel.toast.dismiss": "Закрыть",
  "panel.notice.config_unreadable":
    "Сохранённую конфигурацию не удаётся прочитать. Heatmaster не управляет комнатами, оставляет клапаны как есть и не может сохранять изменения, пока администратор её не исправит.",
  "panel.notice.unlinked":
    "Связь с Home Assistant не настроена, поэтому Heatmaster не управляет ни одной комнатой.",
  "panel.notice.held":
    "Для всего дома включён пробный режим. Изменения сохраняются, но не отправляются в клапаны, а источники тепла не переключаются. Выключить его может только администратор.",
  "panel.notice.held.unreadable":
    "Для всего дома включён пробный режим. Выключить его может только администратор.",
  "panel.notice.link_down.fault": "Нет связи с клапанами: Zigbee2MQTT недоступен.",
  "panel.notice.link_fault.fault": "Отправить что-либо в клапаны нельзя: {reason}.",
  "panel.notice.ha_down.fault": "Нет связи с Home Assistant.",
  "panel.notice.frozen.fault": "Комнаты из Home Assistant ещё не загружены.",
  "panel.notice.link_down":
    "Нет связи с клапанами: Zigbee2MQTT недоступен. Изменения сохраняются и будут отправлены, когда связь восстановится.",
  "panel.notice.link_fault":
    "Отправить что-либо в клапаны нельзя: {reason}. Изменения сохраняются и будут отправлены, когда это будет исправлено.",
  "panel.notice.ha_down":
    "Нет связи с Home Assistant. Датчики комнат, окна и присутствие не обновляются, источники тепла не переключаются, клапаны не добавляются в комнаты и не убираются из них. Расписания продолжают работать, изменения сохраняются.",
  "panel.notice.frozen":
    "Комнаты из Home Assistant ещё не загружены. Датчики комнат, окна и присутствие могут быть неактуальны, источники тепла не переключаются, клапаны не добавляются в комнаты и не убираются из них. Расписания продолжают работать, изменения сохраняются.",
  "panel.rooms.title": "Комнаты",
  "panel.rooms.view": "Вид комнат",
  "panel.rooms.cards": "Карточки",
  "panel.rooms.tiles": "Плитки",
  "panel.rooms.add": "Добавить комнату",
  "panel.rooms.add_hint": "Комнаты — это зоны Home Assistant, в которых есть клапан.",
  "panel.admins_only": "Только для администраторов",
  "panel.house.set": "Задать режим дома",
  "panel.house.close": "Закрыть",
  "panel.house.auto": "Авто",
  "panel.house.now": "сейчас",
  "panel.house.save": "Сохранить режим",
  "panel.house.save_now": "Включить «{mode}» сейчас",
  "panel.house.plan_instead": "Лучше указать даты",
  "panel.house.leave_question":
    "Уйти со страницы без сохранения? Всё, что вы здесь выбрали или ввели, пропадёт.",
  "panel.house.close_question":
    "Закрыть без сохранения? Всё, что вы здесь выбрали или ввели, пропадёт.",
  "panel.house.hint": "Выберите режим для всего дома и сохраните его.",
  "panel.house.hint_mode":
    "После сохранения весь дом сразу перейдёт в режим «{mode}». Комната, которая не следует режиму дома, продолжит работать по своему расписанию.",
  "panel.house.hint_now":
    "Кнопка «{button}» сразу действует на весь дом. Комната, которая не следует режиму дома, продолжит работать по своему расписанию.",
  "panel.house.hint_auto":
    "После сохранения весь дом сразу перейдёт в режим «Авто»: его определят присутствие и запланированный отпуск.",
  "panel.house.goes_all": "Во всех комнатах сразу будет задано {celsius}.",
  "panel.house.goes_one":
    "Комнат, в которых сразу будет задано {celsius}: 1 из {total}. Кроме: {names}.",
  "panel.house.goes_some":
    "Комнат, в которых сразу будет задано {celsius}: {n} из {total}. Кроме: {names}.",
  "panel.house.goes_more": "{names} и ещё {n}",
  "panel.house.home_now": "Сейчас дома: {names}.",
  "panel.house.lasts": "Режим длится",
  "panel.house.until.home": "Пока не уйдут все, у кого телефон",
  "panel.house.until.empty": "Пока не придёт кто-то с телефоном",
  "panel.house.until.absence": "Пока все не уйдут и кто-то не вернётся",
  "panel.house.until.vacation": "Пока не закончится запланированный отпуск",
  "panel.house.until.cleared_home": "Пока не вернут «Авто» (кто-то остаётся без телефона)",
  "panel.house.lasts_home": "Режим «Дома» закончится, когда уйдут все, у кого есть телефон.",
  "panel.house.lasts_home_soon":
    "Режим «Дома» закончится, когда уйдут все, у кого есть телефон; но если к тому времени начнётся запланированный отпуск, режим продлится до конца отпуска, и дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_empty": "Режим «{mode}» закончится, когда вернётся кто-то с телефоном.",
  "panel.house.lasts_empty_or":
    "Режим «{mode}» закончится, когда вернётся кто-то с телефоном или когда включат: {names}.",
  "panel.house.lasts_empty_soon":
    "Режим «Дома» закончится, когда вернётся кто-то с телефоном; но если к тому времени начнётся запланированный отпуск, режим продлится до конца отпуска, и дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_absence":
    "Режим «{mode}» закончится, когда уйдут все, у кого есть телефон, а потом кто-то из них вернётся.",
  "panel.house.lasts_left":
    "Режим «{mode}» закончится не раньше, чем уйдут все, у кого есть телефон.",
  "panel.house.lasts_vacation":
    "Режим «Дома» продлится до конца запланированного отпуска, не позже {until}, и всё это время дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_vacation_over":
    "Режим «Дома» продлится, пока кто-то не вернётся домой и отпуск не закончится, и всё это время дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_vacation_home":
    "Режим «Дома» продлится весь запланированный отпуск (не позже {until}), а потом пока не уйдут все, у кого есть телефон; всё это время дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_vacation_home_open":
    "Режим «Дома» продлится весь запланированный отпуск, а потом пока не уйдут все, у кого есть телефон; всё это время дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_event":
    "Режим «Дома» закончится, когда вернётся кто-то с телефоном, но не позже {until}; до этого дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_event_open":
    "Режим «Дома» закончится, когда вернётся кто-то с телефоном; до этого дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.lasts_untracked":
    "Трекеры не заданы, поэтому дом не узнает, кто пришёл или ушёл: режим «{mode}» продлится, пока не вернут «Авто».",
  "panel.house.lasts_cleared_home":
    "Режим «Дома» продлится, пока не вернут «Авто», даже если уйдут все, у кого есть телефон.",
  "panel.house.lasts_cleared":
    "Режим «{mode}» продлится, пока не вернут «Авто», даже если кто-то вернётся домой.",
  "panel.house.lasts_blocks_home":
    "До этого запланированный отпуск не действует, а дом отапливается, даже если в нём никого нет.",
  "panel.house.lasts_blocks": "До этого запланированный отпуск не действует.",
  "panel.house.then_vacation":
    "После этого запланированный отпуск продлится до {until}, даже если дома кто-то есть.",
  "panel.house.then_vacation_from":
    "После этого с {from} до {until} будет запланированный отпуск, даже если дома кто-то есть.",
  "panel.house.lasts_unseen":
    "Данных от трекеров сейчас нет, и пока это так, режим «{mode}» сам не закончится.",
  "panel.house.then_vacation_open":
    "После этого будет действовать запланированный отпуск, как только он начнётся.",
  "panel.house.lasts_kept": "Дом считается занятым, пока включено: {names}.",
  "panel.house.lasts_stays":
    "Если кто-то остаётся без телефона, выберите другой вариант; иначе потом в комнатах станет холоднее.",
  "panel.house.lasts_stays_or":
    "Если кто-то остаётся без телефона, выберите другой вариант или включите: {names}; иначе потом в комнатах станет холоднее.",
  "panel.house.begins":
    "Отпуск, запланированный здесь, начинается точно в указанное время, даже если дома кто-то есть.",
  "panel.house.cools_all":
    "С начала отпуска комнаты остывают до {celsius}, даже если кто-то ещё дома.",
  "panel.house.cools_some":
    "С начала отпуска комнаты, которые следуют режиму дома, остывают до {celsius}, даже если кто-то ещё дома.",
  "panel.house.warming":
    "Дом прогревается несколько часов, поэтому включайте отопление заранее, до возвращения.",
  "panel.house.after_stays":
    "Со второго указанного времени дом отапливается как минимум {warm}, а если за это время никто не вернётся, в комнатах останется {celsius}.",
  "panel.house.after_cools":
    "Со второго указанного времени дом отапливается как минимум {warm}, а если за это время никто не вернётся, комнаты снова остынут до {celsius}.",
  "panel.house.after_goes":
    "Со второго указанного времени дом отапливается как минимум {warm}, а если за это время никто не вернётся, дом перейдёт в режим «{mode}».",
  "panel.house.after_either":
    "Со второго указанного времени дом отапливается как минимум {warm}, а если за это время никто не вернётся, дом перейдёт в режим «Нет дома» или «Отпуск».",
  "panel.house.outlasts":
    "Пока он действует, дом не прогреется к возвращению, даже после окончания этого отпуска. Чтобы после отпуска дом отапливался как минимум {warm}, верните «Авто».",
  "panel.house.clear_note":
    "Сейчас дома никого нет. Если отменить отпуск, дом будет отапливаться только до {at}, а потом перейдёт в режим «{mode}». Чтобы вернуться в тёплый дом, выберите «Дома».",
  "panel.house.vacation_hint":
    "Важнее отпуска, запланированного здесь, только режим, заданный вручную, и то, что удерживает дом в режиме «Дома».",
  "panel.house.vacation_hint_calendar":
    "Поездка из календаря, наоборот, ждёт, пока дом не опустеет.",
  "panel.house.vacation_save": "Сохранить отпуск",
  "panel.house.vacation_clear": "Отменить отпуск",
  "panel.house.vacation_range": "Запланированный отпуск",
  "panel.house.away_ends":
    "Кто-то вернулся домой. Режим «Нет дома» действует до {at}, затем дом перейдёт в режим «Дома».",
  "panel.house.away_ends_vacation":
    "Кто-то вернулся домой. Режим «Нет дома» действует до {at}, затем начнётся запланированный отпуск.",
  "panel.house.near":
    "Кто-то рядом с домом, поэтому до {at} комнаты отапливаются как обычно. Если к этому времени никто не вернётся, отопление снова станет слабее.",
  "panel.house.near_vacation":
    "Кто-то рядом с домом, поэтому до {at} комнаты отапливаются как обычно. Затем начнётся запланированный отпуск.",
  "panel.house.near_open": "Кто-то рядом с домом, поэтому комнаты отапливаются как обычно.",
  "panel.house.warm":
    "Запланированный отпуск закончился. Как минимум до {at} дом отапливается к возвращению. Если к этому времени никто не вернётся, дом перейдёт в режим «{mode}».",
  "panel.house.range_incomplete":
    "Дата указана не полностью. Введите день, месяц, год и время для начала и окончания.",
  "panel.house.range_date":
    "Отпуск, заданный здесь, длится до указанного окончания. Возвращение раньше его не прекращает: тогда отмените отпуск.",
  "panel.house.range_either":
    "Отпуск, заданный здесь, заканчивается, когда кто-то вернётся домой, но не позже указанного окончания. После короткого отсутствия он заканчивается на полчаса позже.",
  "panel.house.range_arrival":
    "Отпуск, заданный здесь, длится, пока кто-то не вернётся домой. Пока дом пуст, он продолжается и после указанного окончания. После короткого отсутствия он заканчивается на полчаса позже.",
  "panel.house.range_untracked":
    "Трекеры не заданы, поэтому дом не узнает о возвращении. Отпуск, заданный здесь, длится до указанного окончания: если вернётесь раньше, отмените его.",
  "panel.house.range_unseen":
    "Сейчас от трекеров нет данных, поэтому дом не узнает о возвращении. Пока это так, отпуск, заданный здесь, длится до указанного окончания: если вернётесь раньше, отмените его.",
  "panel.house.range_home":
    "Сейчас дома: {names}. Отпуск всё равно идёт. Отмените его, если он должен закончиться сейчас.",
  "panel.house.others_unseen": "Пока это так, дом не заметит, что вернулся кто-то ещё.",
  "panel.house.arrival_hidden":
    "Если во время отпуска чей-то телефон останется дома, дом не заметит, что вернулся кто-то ещё. Сейчас дома: {names}.",
  "panel.house.now_starts": "Этот отпуск начнётся сразу, даже если дома кто-то есть.",
  "panel.house.now_forced":
    "Этот отпуск начнётся сразу, но пока режим задан вручную, дом остаётся в нём.",
  "panel.house.now_kept":
    "Этот отпуск начнётся сразу, но дом останется в режиме «Дома», пока включено: {names}.",
  "panel.house.now_date": "Он продлится до {until}.",
  "panel.house.now_either":
    "Он продлится до {until} или закончится раньше, если кто-то вернётся домой.",
  "panel.house.now_arrival":
    "Он продлится, пока кто-то не вернётся домой, а в пустом доме и после {until}.",
  "panel.house.now_question": "Сохранить его?",
  "panel.house.coming": "Отпуск запланирован с {at}.",
  "panel.house.coming_home": "Он начнётся, даже если дома кто-то есть.",
  "panel.house.coming_unless": "Он не начнётся, пока действует режим «{mode}», заданный вручную.",
  "panel.house.coming_kept": "Он не начнётся, пока включено: {names}.",
  "panel.house.rooms_over":
    "Режим «Дома» задан вручную и продлится весь запланированный отпуск, поэтому дом отапливается, даже если в нём никого нет.",
  "panel.house.rooms_over_event":
    "Режим «Дома» задан вручную, поэтому дом отапливается, даже если в нём никого нет, хотя запланированный отпуск уже начался.",
  "panel.house.rooms_held":
    "Сейчас дома: {names}. Режим «{mode}» задан вручную и продлится, пока не вернут «Авто»: нажмите «Задать режим дома», выберите «Авто» и сохраните.",
  "panel.house.rooms_home":
    "Сейчас дома: {names}. Запланированный отпуск всё равно идёт. Чтобы закончить его, нажмите «Задать режим дома», а затем «Отменить отпуск».",
  "panel.house.blocked":
    "Режим «{mode}» задан вручную, поэтому запланированный отпуск не начнётся, пока не вернут «Авто».",
  "panel.house.blocked_held":
    "Режим «{mode}» задан вручную, поэтому запланированный отпуск приостановлен, пока не вернут «Авто».",
  "panel.house.heated": "До этого дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.ask_blocked":
    "Режим «{mode}» задан вручную, поэтому этот отпуск не начнётся, пока не вернут «Авто».",
  "panel.house.ask_anyway": "Всё равно сохранить его?",
  "panel.house.over_if":
    "Если режим «Дома», заданный вручную, ещё будет действовать, когда начнётся этот отпуск, режим продлится до конца отпуска, и дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.over_this":
    "Режим «Дома», заданный вручную, продлится весь этот отпуск, поэтому дом будет отапливаться, даже если в нём никого нет.",
  "panel.house.auto_before": "Чтобы этого не было, верните «Авто» до отъезда.",
  "panel.house.auto_now": "Чтобы этого не было, верните «Авто».",
  "panel.house.range_blocked": "Этот отпуск не начнётся, пока не вернут «Авто».",
  "panel.house.range_over":
    "Указанное окончание отпуска прошло. Отпуск длится, пока кто-то не вернётся домой или пока его не отменят.",
  "panel.house.range_over_unseen":
    "Указанное окончание отпуска прошло, а данных от трекеров сейчас нет. Отпуск скоро закончится, если только трекер не сообщит, что дома никого нет. Чтобы закончить его сейчас, отмените его.",
  "panel.house.hold_forced": "Этот отпуск уже начался, но приостановлен: режим задан вручную.",
  "panel.house.hold_blocked": "Этот отпуск уже начался, но приостановлен, пока не вернут «Авто».",
  "panel.house.stays_forced":
    "Режим «Отпуск» задан вручную, поэтому дом остаётся в нём, пока этот режим не закончится.",
  "panel.house.hold_keep_home":
    "Этот отпуск уже начался, но приостановлен: дом удерживается в режиме «Дома».",
  "panel.house.hold_near": "Этот отпуск уже начался, но приостановлен: кто-то рядом с домом.",
  "panel.house.event": "Из календаря",
  "panel.house.event_dates": "Даты отпуска: {from} – {until}",
  "panel.house.event_starts":
    "Отпуск начнётся, когда событие уже идёт, а дома какое-то время никого нет.",
  "panel.house.event_waits_keep_home":
    "Событие уже началось, но дом удерживается в режиме «Дома», поэтому отпуск ждёт.",
  "panel.house.event_starts_unseen":
    "Сейчас от трекеров нет данных, поэтому дом не знает, есть ли кто-то дома. Отпуск не начнётся, пока трекеры не сообщат, где вы.",
  "panel.house.event_started": "Этот отпуск уже идёт.",
  "panel.house.event_ends":
    "Он закончится, когда кто-то вернётся домой, но не позже указанного выше окончания.",
  "panel.house.event_ends_arrival":
    "Он длится, пока кто-то не вернётся домой, даже после указанного выше окончания.",
  "panel.house.event_unseen":
    "Сейчас от трекеров нет данных, поэтому дом не узнает о возвращении. Пока это так, отпуск длится до указанного выше окончания: если кто-то уже вернулся, нажмите «Не учитывать это событие».",
  "panel.house.event_first_day":
    "Если кто-то вернётся в первый день, отпуск начнётся снова, когда дом опустеет.",
  "panel.house.event_untracked":
    "Трекеры не заданы, поэтому отпуск длится от начала до окончания, указанных выше.",
  "panel.house.event_over": "Даты прошли. Отпуск длится, пока кто-то не вернётся домой.",
  "panel.house.event_over_unseen":
    "Даты прошли, а данных от трекеров сейчас нет. Отпуск скоро закончится, если только трекер не сообщит, что дома никого нет. Чтобы закончить его сейчас, нажмите «Не учитывать это событие».",
  "panel.house.event_only":
    "Кнопка отключает только это событие; по другим событиям календаря отпуск по-прежнему возможен.",
  "panel.house.event_next": "Место этого события заняло другое. Его тоже можно не учитывать.",
  "panel.house.event_replaced":
    "Эти даты пересекаются с отпуском из календаря. После сохранения они навсегда заменят все события, с которыми пересекаются.",
  "panel.house.event_ignore": "Не учитывать это событие",
  "panel.house.event_ignore_question":
    "Не учитывать событие «{title}»? Даты отпуска: {from} – {until}. Отпуск по нему не начнётся, но может начаться по другому событию календаря. Отменить это здесь нельзя.",
  "panel.house.event_ignore_question_started":
    "Не учитывать событие «{title}»? Даты отпуска: {from} – {until}. Отпуск по нему закончится сейчас, но может снова начаться по другому событию календаря. Отменить это здесь нельзя.",
  "panel.house.event_changed":
    "Событие из календаря тем временем изменилось, поэтому запрос не выполнен.",
  "panel.house.event_changed_now": "Сейчас учитывается это событие.",
  "panel.house.event_changed_none": "Сейчас ни одно событие не планирует отпуск.",
  "panel.badge.heating": "Нагрев",
  "panel.badge.override": "Изменено",
  "panel.badge.window": "Окно открыто",
  "panel.badge.problem": "Проблема",
  "panel.badge.at_target": "Достигнута",
  "panel.badge.below_target": "Ниже цели",
  "panel.badge.no_reading": "Нет показаний",
  "panel.badge.off": "Выключено",
  "panel.badge.away": "Нет дома",
  "panel.badge.vacation": "Отпуск",
  "panel.badge.season_off": "Вне сезона",
  "panel.badge.not_managed": "Не управляется",
  "panel.legend": "Обозначения",
  "panel.line.override": "Задано {target}",
  "panel.line.off": "Выключено",
  "panel.line.unknown": "Состояние пока неизвестно",
  "panel.line.not_managed": "Heatmaster не управляет этой комнатой",
  "panel.line.waits": "Температура {target} сохранена и ждёт, пока это закончится",
  "panel.line.saved_until": "сохранённое изменение действует {until}",
  "panel.line.not_on_valve": "Ещё не всё записано в клапан",
  "panel.line.until": "до {end}",
  "panel.line.until_next_change": "до следующего изменения",
  "panel.line.until_cancel": "до отмены",
  "panel.line.next_change": "{target} с {at}",
  "panel.line.next_vacation": "Отпуск: {change}",
  "panel.line.origin.valve": "задано ручкой клапана",
  "panel.line.origin.climate": "задано в Home Assistant",
  "panel.line.origin.api": "задано в панели",
  "panel.card.target": "цель {target}",
  "panel.card.change": "Изменить температуру: {name}",
  "panel.card.valves": "Клапанов: {n}",
  "panel.card.sensors": "Датчиков: {n}",
  "panel.card.windows": "Окон: {n}",
  "panel.tile.target": "цель {target}",
  "panel.quick.title": "Изменить: {name}",
  "panel.quick.now": "сейчас {temperature}",
  "panel.quick.close": "Закрыть",
  "panel.quick.lower": "Понизить цель",
  "panel.quick.raise": "Повысить цель",
  "panel.quick.limits": "пределы {min}–{max}",
  "panel.quick.presets": "Режимы",
  "panel.quick.ends": "Окончание",
  "panel.quick.end.next_change": "До следующего изменения",
  "panel.quick.end.length": "На {length}",
  "panel.quick.end.until": "До времени…",
  "panel.quick.end.cancel": "До отмены",
  "panel.quick.hours": "Длительность",
  "panel.quick.at": "В",
  "panel.quick.at_most": "не дольше {hours} ч",
  "panel.quick.today": "сегодня",
  "panel.quick.tomorrow": "завтра",
  "panel.quick.too_late": "Окончание — не дальше чем через {hours} ч. Выберите время пораньше.",
  "panel.quick.summary": "Сохранить: {what} до {end}",
  "panel.quick.summary_next": "Сохранить: {what} до следующего изменения",
  "panel.quick.summary_open": "Сохранить: {what} до отмены",
  "panel.quick.summary_runs":
    "Уже задано: {what} до {end}. При сохранении это окончание не изменится: чтобы сдвинуть его, выберите окончание.",
  "panel.quick.waits.window": "Сейчас отопление комнаты снижено из-за открытого окна.",
  "panel.quick.waits.season": "{prefix}: сейчас отопление комнаты выключено.",
  "panel.quick.waits.house": "Сейчас режим дома «{mode}» держит в комнате {celsius}.",
  "panel.quick.waits.end": "Сохранённая температура подождёт, пока это закончится.",
  "panel.quick.waits.never": "Если её собственный срок выйдет раньше, она не включится.",
  "panel.quick.waits.earlier": "Сейчас комната отапливается по более раннему изменению: {target}.",
  "panel.quick.waits.replaces":
    "Сохранённая температура заменит прежнее изменение и подождёт, пока {until}, а до этого {meanwhile}.",
  "panel.quick.waits.later":
    "Сохранённая температура подождёт, пока {until}, а до этого {meanwhile}.",
  "panel.quick.waits.until_window": "окно не будет считаться закрытым",
  "panel.quick.waits.until_season": "не закончится сезонная пауза отопления ({prefix})",
  "panel.quick.waits.until_house": "не закончится режим «{mode}»",
  "panel.quick.waits.meanwhile": "в комнате будет держаться {celsius}",
  "panel.quick.waits.meanwhile_low": "отопление комнаты будет снижено",
  "panel.unsent.held":
    "Включён пробный режим: изменение сохранится, но не попадёт в клапаны, пока администратор его не выключит.",
  "panel.unsent.held.fault": "Включён пробный режим, выключить его может только администратор.",
  "panel.unsent.link_down.fault": "Сейчас нет связи с клапанами.",
  "panel.unsent.link_down":
    "Сейчас нет связи с клапанами: изменение сохранится и будет отправлено, когда она появится.",
  "panel.quick.off": "Выключить",
  "panel.quick.resume": "Вернуть расписание",
  "panel.quick.save": "Сохранить",
  "panel.preset.comfort": "Комфорт",
  "panel.preset.eco": "Эко",
  "panel.preset.frost": "Защита от мороза",
  "panel.preset.boost": "Усиленный",
  "panel.room.back": "Все комнаты",
  "panel.room.change": "Изменить…",
  "panel.room.change_house": "Изменить режим дома",
  "panel.room.change_vacation": "Закончить или изменить отпуск",
  "panel.room.change_season": "Изменить сезон",
  "panel.why.house_forced": "Режим дома — «{mode}», задан вручную.",
  "panel.why.house_planned": "Режим дома — «{mode}», по плану.",
  "panel.why.house_after_away": "Режим дома — «{mode}»: дома давно никого нет.",
  "panel.why.house_empty": "Режим дома — «{mode}»: дома никого нет.",
  "panel.why.house": "Режим дома — «{mode}».",
  "panel.why.season_forced": "Сезон — «{season}», задан вручную.",
  "panel.why.season_dates": "Сезон — «{season}», по датам.",
  "panel.why.season_warm": "На улице тепло, поэтому сезон держит отопление выключенным.",
  "panel.percent": "{n} %",
  "panel.age.now": "только что",
  "panel.age.minutes": "{n} мин назад",
  "panel.age.hours": "{n} ч назад",
  "panel.age.days": "{n} дн. назад",
  "panel.locked": "Изменить может только администратор",
  "panel.valves.title": "Клапаны",
  "panel.valves.name": "Клапан",
  "panel.valves.battery": "Батарея",
  "panel.valves.mode": "Режим",
  "panel.valves.reads": "Датчик",
  "panel.valves.reads_hint":
    "Так сообщает сам клапан. Клапан, потерявший температуру комнаты, может по-прежнему сообщать «внешний».",
  "panel.valves.heard": "Связь",
  "panel.valves.sync": "Синхронизация",
  "panel.valves.firmware": "прошивка {version}",
  "panel.valves.reads.external": "внешняя температура",
  "panel.valves.reads.own": "свой датчик",
  "panel.valves.reads.unknown": "не сообщал",
  "panel.sensors.title": "Датчики температуры",
  "panel.sensors.weight": "Вес {weight}",
  "panel.sensors.left_out": "Не входит в среднее",
  "panel.contacts.title": "Окна и двери",
  "panel.contacts.open": "Открыто",
  "panel.contacts.closed": "Закрыто",
  "panel.contacts.role.window": "Окно или наружная дверь · снижает отопление",
  "panel.contacts.role.inner_door": "Внутренняя дверь · только показывается",
  "panel.choices.everyday": "Повседневное",
  "panel.choices.windows": "Окна",
  "panel.choice.unknown": "Неизвестно",
  "panel.choice.schedule": "Расписание",
  "panel.choice.schedule.open": "Открыть «{name}»",
  "panel.choice.override_end": "Изменение заканчивается",
  "panel.choice.override_end.next_change": "При следующем изменении",
  "panel.choice.override_end.timer": "Через заданное время",
  "panel.choice.override_end.manual": "При отмене",
  "panel.choice.child_lock": "Защита от детей",
  "panel.choice.child_lock.default": "По умолчанию",
  "panel.choice.child_lock.default.schedule": "Как в расписании ({policy})",
  "panel.choice.child_lock.default.house": "Как для дома ({policy})",
  "panel.choice.child_lock.off": "Выкл.",
  "panel.choice.child_lock.always": "Всегда",
  "panel.choice.child_lock.when_away": "Когда никого нет",
  "panel.choice.child_lock.opens":
    "Снимается сама, если дом 10 минут не знает, есть ли кто-то дома: нет связи с Home Assistant или не сообщает ни один трекер. Включается снова, когда трекер что-то сообщит, а дома по-прежнему никого нет.",
  "panel.choice.house_child_lock": "Защита от детей, весь дом",
  "panel.choice.house_manual_change": "Изменение в отсутствие",
  "panel.choice.manual_change.resume_heating": "Греет до своего конца",
  "panel.choice.manual_change.ignore": "Отменяется",
  "panel.choice.season_off_action": "Вне сезона",
  "panel.choice.action.frost_heat": "Защита от мороза",
  "panel.choice.action.off": "Клапаны выключены",
  "panel.choice.season_manual_change": "Изменение вне сезона",
  "panel.choice.window_enabled": "Открытое окно снижает отопление",
  "panel.choice.window_temperature": "Определять и по падению температуры",
  "panel.choice.window_action": "Пока открыто",
  "panel.choice.window_end": "Падение температуры заканчивается",
  "panel.choice.window_end.fixed": "Через заданное время",
  "panel.choice.window_end.stopped_falling": "Когда падение прекратилось",
  "panel.choice.window_limit": "Предел",
  "panel.choice.window_limit.none": "Без предела",
  "panel.choice.window_manual_change": "Изменение при открытом окне",
  "panel.setup.title": "Настройка комнаты",
  "panel.setup.limits": "Пределы изменения",
  "panel.setup.longest": "Самое долгое изменение",
  "panel.setup.hours": "{n} ч",
  "panel.setup.no_limit": "Без предела",
  "panel.setup.house_modes": "Следует режиму дома",
  "panel.setup.house_modes.follow": "Как в расписании",
  "panel.setup.house_modes.ignore": "Никогда (держит свою неделю)",
  "panel.sensors.weight_label": "Вес",
  "panel.sensors.weight_of": "Вес, {name}",
  "panel.sensors.remove": "Убрать {name}",
  "panel.sensors.add": "Добавить датчик",
  "panel.sensors.label_hint": "или поставьте на него метку heatmaster_temp_sensor в Home Assistant",
  "panel.contacts.role_of": "Роль, {name}",
  "panel.contacts.remove": "Убрать {name}",
  "panel.contacts.add": "Добавить датчик открытия",
  "panel.setup.lowest": "Нижний",
  "panel.setup.highest": "Верхний",
  "panel.setup.to": "до",
  "panel.setup.longest.house": "Как для дома ({value})",
  "panel.setup.heat_network": "Тепловая сеть",
  "panel.setup.heat_network.default": "Сеть дома по умолчанию",
  "panel.setup.heat_request": "Её запрос тепла",
  "panel.setup.heat_request.count": "Учитывается",
  "panel.setup.heat_request.ignore": "Только показывается",
  "panel.setup.presets": "Свои предустановки",
  "panel.setup.presets_hint": "Пустая предустановка берёт значение дома.",
  "panel.setup.unsaved": "Изменения не сохранены",
  "panel.setup.unsaved_in": "Изменения не сохранены: {parts}",
  "panel.setup.refused": "Не сохранено. Причина указана в настройке комнаты.",
  // After error.admin_only.role_unchecked, in a form.
  "panel.setup.role_unchecked": "Ваши изменения остаются на странице: сохраните их тогда ещё раз.",
  "panel.setup.new": "не сохранено",
  "panel.setup.leave_question":
    "Закрыть настройку комнаты без сохранения? Несохранённые изменения пропадут.",
  "panel.setup.save": "Сохранить",
  "panel.setup.discard": "Сбросить",
  "panel.setup.discard_question": "Сбросить изменения в этой форме? Вернуть их будет нельзя.",
  "panel.setup.discard_unanswered":
    "Сбросить изменения в этой форме? Более раннее сохранение ещё может пройти.",
  "panel.setup.saved": "Сохранено · редакция {revision}",
  "panel.setup.changed_same":
    "Пока вы редактировали, кто-то изменил те же настройки. В форме пока ваши значения: выберите, что оставить.",
  "panel.setup.changes_added":
    "Пока вы редактировали, кто-то изменил другие настройки. Эти изменения добавлены в форму.",
  "panel.setup.others_added": "Остальные чужие изменения добавлены в форму.",
  "panel.followed.week": "Неделя по умолчанию, которой следует ваш выбор, за это время изменилась.",
  "panel.followed.season": "Сезон «{what}» теперь следует неделе по умолчанию.",
  "panel.followed.season_left": "Сезон «{what}» больше не следует неделе по умолчанию.",
  "panel.followed.house":
    "Значение для дома, которому следует ваш выбор, за это время изменилось: {what}. В форме показано новое.",
  "panel.setup.save_again": "Пока нет в конфигурации. Проверьте форму и сохраните снова.",
  "panel.setup.not_yet": "Пока нет в конфигурации",
  "panel.setup.unanswered": "Ответа нет. Последнее сохранение, возможно, уже действует.",
  "panel.setup.maybe_saved":
    "Последнее сохранение, возможно, уже действует: это выяснится, как только Heatmaster ответит.",
  "panel.setup.not_saved": "Пока ваших изменений в конфигурации нет.",
  "panel.setup.not_there":
    "В конфигурации нет ваших изменений: их не удалось сохранить или кто-то уже изменил их.",
  "panel.setup.earlier_saved":
    "Изменения, которые вы сохраняли раньше, есть в конфигурации. Более новые в форме ещё не сохранены.",
  "panel.setup.partly_saved":
    "В конфигурации есть только часть последнего сохранения. Остальное, возможно, изменил кто-то другой.",
  "panel.setup.discarded.unanswered":
    "Изменения, от которых вы отказались, возможно, уже действуют: это выяснится, как только Heatmaster ответит.",
  "panel.setup.discarded.saved":
    "Изменения, от которых вы отказались, уже были сохранены и действуют. Следующее сохранение оставит их, кроме того, что в форме указано иначе.",
  "panel.setup.discarded.partly_saved":
    "В конфигурации есть часть изменений, от которых вы отказались, и эта часть действует. Следующее сохранение оставит её, кроме того, что в форме указано иначе.",
  "panel.setup.discarded.not_saved": "Изменений, от которых вы отказались, в конфигурации нет.",
  "panel.setup.leave_unanswered":
    "Уйти? Более раннее сохранение ещё может пройти. Всё, что не сохранится, пропадёт.",
  "panel.setup.limits_range": "от {min} до {max}",
  "panel.setup.preset_house": "как в доме",
  "panel.conflict.mine": "Это изменил и кто-то другой: {what}. В форме пока ваше значение.",
  "panel.conflict.theirs": "Другое значение: {value}",
  "panel.conflict.empty": "список пуст",
  "panel.conflict.use_theirs": "Принять их значение",
  "panel.conflict.keep_mine": "Оставить моё",
  "panel.conflict.choose":
    "То же самое изменили в другом месте. Выберите, какое значение оставить, затем сохраните.",
  "panel.setup.add_valve": "Добавить клапан",
  "panel.setup.resync": "Пересинхронизировать клапаны",
  "panel.picker.sensor_title": "Добавить датчик температуры: {name}",
  "panel.picker.contact_title": "Добавить окно или дверь: {name}",
  "panel.picker.search": "Поиск",
  "panel.picker.loading": "Загрузка…",
  "panel.picker.empty": "Подходящих объектов нет.",
  "panel.picker.link_down":
    "Связи с Home Assistant нет, поэтому его объекты не показать. Попробуйте снова, когда она восстановится.",
  "panel.picker.close": "Закрыть",
  "panel.add.close": "Закрыть",
  "panel.add.valve": "Клапан · не в комнате",
  "panel.add.no_valves": "Все клапаны уже в комнатах.",
  "panel.add_room.title": "Добавить комнату",
  "panel.add_room.area": "Пространство Home Assistant",
  "panel.add_room.new_area": "Создать новое пространство…",
  "panel.add_room.are_rooms": "Уже комната",
  "panel.add_room.are_ignored": "Метка heatmaster_ignore",
  "panel.add_room.ignored_note":
    "Пространства с меткой heatmaster_ignore Heatmaster не трогает. Снимите метку с пространства в Home Assistant: если в нём есть клапаны, оно само станет комнатой, а если нет, его можно будет выбрать здесь.",
  "panel.add_room.name": "Название",
  "panel.add_room.hint_new": "Создаёт пространство и переносит в него клапан.",
  "panel.add_room.hint_area": "Переносит клапан в это пространство.",
  "panel.add_room.add": "Добавить комнату",
  "panel.add_room.link_down":
    "Связи с Home Assistant нет, поэтому комнату не добавить. Попробуйте снова, когда она восстановится.",
  "panel.add_room.area_exists":
    "В Home Assistant уже есть пространство с таким названием. Оно выбрано выше: нажмите «Добавить комнату» ещё раз, чтобы перенести в него клапан.",
  "panel.add_room.name_refused":
    "Home Assistant не принял это название: возможно, такое пространство уже есть. Выберите его в списке выше, если это возможно, или введите другое название.",
  "panel.add_valve.title": "Добавить клапан: {name}",
  "panel.add_valve.hint": "Переносит клапан в пространство комнаты.",
  "panel.add_valve.add": "Добавить клапан",
  "panel.weekday.mon": "Пн",
  "panel.weekday.tue": "Вт",
  "panel.weekday.wed": "Ср",
  "panel.weekday.thu": "Чт",
  "panel.weekday.fri": "Пт",
  "panel.weekday.sat": "Сб",
  "panel.weekday.sun": "Вс",
  "panel.days.every": "Каждый день",
  "panel.slot.name": "{days}, {from}–{to}, {value}",
  "panel.slot.custom": "Своё значение {value}",
  "panel.slot.selected": "Выбранный интервал: {slot}",
  "panel.slot.previous": "Предыдущий интервал",
  "panel.slot.next": "Следующий интервал",
  "panel.slot.from": "С",
  "panel.slot.to": "до",
  "panel.slot.preset": "Предустановка",
  "panel.slot.edit_advanced": "Изменить в расширенном редакторе",
  "panel.slot.delete": "Удалить интервал",
  "panel.slot.add": "Добавить интервал",
  "panel.slot.add.full": "Точек в дне может быть не больше {n}.",
  "panel.slot.add.short": "Интервал слишком короткий, его нельзя разделить.",
  "panel.slot.not_time": "Введите время, например 06:30.",
  "panel.slot.out_of_order": "Введите время от {min} до {max}, чтобы интервалы шли по порядку.",
  "panel.point.days": "Дни",
  "panel.point.days_hint":
    "Чтобы отделить дни или скопировать день, выберите выше «Предустановки».",
  "panel.point.count": "Точек: {n} из {max}",
  "panel.point.time": "Время",
  "panel.point.degrees": "°C",
  "panel.point.snap": "Привязка",
  "panel.point.snap.free": "Своя",
  "panel.point.field": "{name}, точка {n}",
  "panel.point.delete": "Удалить точку {n}",
  "panel.point.not_degrees": "Введите температуру от 4 до 35 с шагом 0,5, например 20,5.",
  "panel.point.out_of_order": "Введите время от {min} до {max}, чтобы точки шли по порядку.",
  "panel.point.add": "Добавить точку",
  "panel.point.add.short": "После выбранной точки нет места для новой.",
  "panel.plot.point": "Точка {n} из {m}, {days}",
  "panel.plot.place": "{time}, {value}",
  "panel.plot.taken": "На {time} точка уже есть.",
  "panel.plot.unknown": "Температуры предустановок неизвестны, поэтому кривую не построить.",
  "panel.plot.caption":
    "Клапан переключается в каждой точке и держит эту температуру до следующей. Кривая нужна только для наглядности.",
  "panel.plot.hint":
    "Перетащите точку, чтобы изменить её; на сенсорном экране сначала нажмите на неё. Нажмите на свободное место, чтобы добавить новую. У точки 00:00 время не меняется, и удалить её нельзя.",
  "panel.days.split": "Отделить дни…",
  "panel.days.split.title": "Отделить дни ({days})",
  "panel.days.split.do": "Отделить",
  "panel.days.copy": "Скопировать день…",
  "panel.days.copy.title": "Скопировать {days} на другие дни",
  "panel.days.copy.hint": "Выбранные дни получат эти интервалы вместо своих.",
  "panel.days.copy.do": "Скопировать",
  "panel.seasons.strip": "Сезоны в течение года",
  "panel.seasons.today": "Сегодня: {date}",
  "panel.seasons.hint":
    "Перетащите границу, чтобы изменить её дату, или выберите её и нажимайте клавиши со стрелками; на сенсорном экране сначала нажмите на границу. Любую дату можно задать и ниже.",
  "panel.seasons.edge": "Начало сезона «{season}» после сезона «{before}»",
  "panel.seasons.edge.only": "Начало сезона «{season}», он длится весь год",
  "panel.seasons.start": "{season}: начало {date}",
  "panel.seasons.season": "Сезон",
  "panel.seasons.day": "День",
  "panel.seasons.month": "Месяц",
  "panel.seasons.no_day": "Такого дня в этом месяце нет. Введите день от 1 до {last}.",
  "panel.seasons.leap_day":
    "Сезон не может начинаться 29 февраля: этот день есть не каждый год. Введите день от 1 до {last}.",
  "panel.seasons.out_of_order": "Выберите дату от {min} до {max}, чтобы сезоны шли по порядку.",
  "panel.seasons.remove": "Удалить смену сезона {date}",
  "panel.seasons.remove.last": "Единственную дату удалить нельзя.",
  "panel.seasons.add": "Добавить дату смены сезона",
  "panel.seasons.add.full": "Дат смены сезона может быть не больше {n}.",
  "panel.seasons.group.rule": "Правило для осени и весны",
  "panel.seasons.group.presence": "Кто считается дома",
  "panel.seasons.group.zones": "Зоны и молчащие трекеры",
  "panel.seasons.advanced_holds":
    "Здесь указано, что делают комнаты вне сезона, когда отопление не разрешено.",
  "panel.seasons.forced_default":
    "С этого значения начинается выбор выше, когда кто-то задаёт режим. Уже заданный режим эта настройка не меняет.",
  "panel.seasons.unread":
    "Настройки этой страницы сейчас не удаётся прочитать, поэтому они не показаны.",
  "panel.force.now_dates":
    "Сейчас сезон «{season}», он определён по датам. Следующий сезон: «{next}», начало {date}.",
  "panel.force.now_always":
    "Сейчас сезон «{season}», он определён по датам. Дат других сезонов нет.",
  "panel.force.now_forced":
    "Сезон «{season}» задан вручную до {date}. С этого дня сезон снова определяют даты. Чтобы закончить раньше, выберите «Авто».",
  "panel.force.now_forced_open":
    "Сезон «{season}» задан вручную. Чтобы закончить его, выберите «Авто».",
  "panel.force.unknown": "Сезон сейчас неизвестен.",
  "panel.force.date_year": "{date} {year} года",
  "panel.force.hint": "Выберите сезон для всего дома и сохраните его.",
  "panel.force.hint_season":
    "После сохранения во всём доме сразу начнётся сезон «{season}». Он продлится до {date}, с этого дня сезон снова определят даты.",
  "panel.force.hint_season_open":
    "После сохранения во всём доме сразу начнётся сезон «{season}». Он продлится до следующей даты смены сезона, с этого дня сезон снова определят даты.",
  "panel.force.hint_auto": "После сохранения сезон сразу снова определят даты.",
  "panel.force.off_house":
    "В сезон «{season}» отопление будет выключено во всём доме как минимум до {date}.",
  "panel.force.off_house_open":
    "В сезон «{season}» отопление будет выключено во всём доме как минимум до следующей даты смены сезона.",
  "panel.force.off_rooms":
    "В сезон «{season}» комнат без отопления будет {n} из {total}, как минимум до {date}.",
  "panel.force.off_rooms_open":
    "В сезон «{season}» комнат без отопления будет {n} из {total}, как минимум до следующей даты смены сезона.",
  "panel.force.off_warm":
    "На улице тепло, поэтому в сезон «{season}» отопление будет выключено, пока не похолодает.",
  "panel.force.off_changes":
    "Комната, которую сейчас греет её собственное изменение, отапливается, пока оно не закончится.",
  "panel.force.outdoors_average": "Средняя уличная температура за период {window}: {celsius}.",
  "panel.force.outdoors_min": "Самая низкая уличная температура за период {window}: {celsius}.",
  "panel.force.ask": "Всё равно сохранить?",
  "panel.force.save": "Сохранить сезон",
  "panel.outdoor.now": "Сейчас",
  "panel.outdoor.average":
    "Это средняя уличная температура за период {window}. Самая низкая: {lowest}. Измерений: {n}.",
  "panel.outdoor.min": "Это самая низкая уличная температура за период {window}. Измерений: {n}.",
  "panel.outdoor.unknown": "Что сейчас решает правило, неизвестно.",
  "panel.outdoor.season_dates": "Сезон «{season}» идёт с {since}.",
  "panel.outdoor.season_forced": "Сезон «{season}» задан вручную и действует с {since}.",
  "panel.outdoor.season_always": "По датам сезон «{season}» длится весь год.",
  "panel.outdoor.winter":
    "Поэтому отопление разрешено. Уличная температура учитывается только в сезон «Осень/весна».",
  "panel.outdoor.summer":
    "Поэтому отопление выключено, кроме расписаний, которые отапливают летом. Уличная температура учитывается только в сезон «Осень/весна».",
  "panel.outdoor.cold": "По правилу отопление разрешено с {since}: на улице достаточно холодно.",
  "panel.outdoor.warm": "По правилу отопление выключено с {since}: на улице тепло.",
  "panel.outdoor.allowed": "По правилу отопление разрешено с {since}.",
  "panel.outdoor.off": "По правилу отопление выключено с {since}.",
  "panel.outdoor.cold_now":
    "На улице достаточно холодно, поэтому сейчас по правилу отопление разрешено.",
  "panel.outdoor.warm_now": "На улице тепло, поэтому сейчас по правилу отопление выключено.",
  "panel.outdoor.allowed_now": "Сейчас по правилу отопление разрешено.",
  "panel.outdoor.off_now": "Сейчас по правилу отопление выключено.",
  "panel.outdoor.follows": "Отопление разрешено.",
  "panel.outdoor.no_source":
    "Источник уличной температуры не выбран, поэтому отопление зависит только от сезона.",
  "panel.outdoor.untracked":
    "Сохранённое состояние правила не удаётся прочитать, поэтому отопление зависит только от сезона.",
  "panel.outdoor.source": "Источник: {name}.",
  "panel.outdoor.missing": "В Home Assistant нет такого объекта, или у него нет температуры.",
  "panel.outdoor.unavailable": "Сейчас он не сообщает значений.",
  "panel.outdoor.link_down": "Связи с Home Assistant нет, поэтому новых значений нет.",
  "panel.outdoor.nothing": "За период {window} он не сообщил ни одного значения.",
  "panel.outdoor.still_counts": "Уже полученные значения учитываются.",
  "panel.outdoor.rule_wait":
    "Пока источник не пробыл под наблюдением {window}, действует последнее решение.",
  "panel.outdoor.rule_on": "После этого отопление разрешается.",
  "panel.outdoor.rule_off": "После этого отопление выключается.",
  "panel.outdoor.rule_keep": "Пока данных с улицы нет, действует последнее решение.",
  "panel.outdoor.kept_on":
    "Пока данных с улицы нет, отопление остаётся разрешённым: так задано в сохранённой настройке.",
  "panel.outdoor.kept_off":
    "Пока данных с улицы нет, отопление остаётся выключенным: так задано в сохранённой настройке.",
  "panel.outdoor.between": "Между этими температурами отопление остаётся как было.",
  "panel.presence.status.home": "Дома.",
  "panel.presence.status.near": "Рядом с домом.",
  "panel.presence.status.away": "Не дома.",
  "panel.presence.status.not_reporting": "Не сообщает.",
  "panel.presence.status.missing": "Нет в Home Assistant.",
  "panel.presence.counts.home": "Сейчас считается: дома.",
  "panel.presence.counts.away": "Сейчас считается: не дома.",
  "panel.presence.counts.nothing": "Сейчас не учитывается.",
  "panel.presence.unsaved": "Не учитывается, пока вы не сохраните.",
  "panel.presence.no_trackers":
    "Без трекеров дом всегда считается занятым, поэтому режим «Нет дома» не начинается сам.",
  "panel.presence.untracked":
    "Кто остаётся дома без отслеживаемого телефона, считается отсутствующим: когда ни одного отслеживаемого телефона дома нет, начинается режим «Нет дома».",
  "panel.presence.untracked_away": "Температура в режиме «Нет дома»: {away}.",
  "panel.presence.untracked_vacation":
    "Когда «Нет дома» длится {hours}, начинается режим «Отпуск»; температура в нём: {vacation}.",
  "panel.presence.untracked_differ": "У расписания или комнаты может быть своя настройка.",
  "panel.presence.untracked_keep":
    "Чтобы этого не было, включите объект, который удерживает режим «Дома»: пока он включён, «Нет дома» само не начинается.",
  "panel.presence.untracked_choose":
    "Чтобы этого не было, в настройке «Объекты, которые удерживают режим „Дома“» нужно выбрать объект: пока он включён, «Нет дома» само не начинается.",
  "panel.presence.none_counts":
    "Сейчас ни один трекер не учитывается. Ещё 10 минут действует то, что дом знал последним; потом он считается занятым.",
  "panel.presence.link_down":
    "Связи с Home Assistant нет, поэтому трекеры не учитываются. Ещё 10 минут действует то, что дом знал последним; потом он считается занятым.",
  "panel.presence.keep_home":
    "Пока хотя бы один из них включён, дом считается занятым, даже если никого нет дома.",
  "panel.presence.keep_home.on": "Сейчас включён: из-за него дом считается занятым.",
  "panel.presence.keep_home.off": "Сейчас выключен.",
  "panel.presence.keep_home.unknown": "Сейчас неизвестно.",
  "panel.presence.zones_untracked": "Трекеры не заданы, поэтому эти настройки ни на что не влияют.",
  "panel.presence.home_zones":
    "Кто находится в одной из этих зон, считается дома. Основная зона «Дом» из Home Assistant учитывается всегда.",
  "panel.presence.missing": "Нет в Home Assistant, поэтому не учитывается.",
  "panel.presence.near_zone_missing":
    "Нет в Home Assistant. Пока эту зону не вернут или не удалят здесь, не работает ни одна зона рядом с домом.",
  "panel.presence.near_zone_missing.family":
    "Нет в Home Assistant. Пока эту зону не вернут или администратор её не удалит, не работает ни одна зона рядом с домом.",
  "panel.presence.entry":
    "Когда дома никого нет и кто-то приезжает издалека в одну из этих зон, комнаты какое-то время отапливаются как обычно.",
  "panel.presence.entry_date":
    "Это прерывает режим «Нет дома» и отпуск, который начался сам, но не отпуск, запланированный вручную.",
  "panel.presence.entry_any": "Это прерывает режим «Нет дома» и любой отпуск.",
  "panel.presence.entry_forced":
    "Режим, заданный вручную, это прерывает, только если его задали, когда дома никого не было, и он длится до чьего-то возвращения.",
  "panel.presence.silent_ignore": "Он сразу перестаёт учитываться, и решают остальные трекеры.",
  "panel.presence.silent_kept": "Ещё 10 минут учитывается то, что он сообщил последним.",
  "panel.presence.silent_all":
    "Если не сообщает ни один трекер, через 10 минут дом считается занятым.",
  "panel.vacation.no_trackers":
    "Трекеры не заданы, поэтому дом не узнает о возвращении: запланированный отпуск заканчивается в день окончания.",
  "panel.vacation.calendar_arrival":
    "Отпуск из календаря прекращается, когда кто-то возвращается домой, что бы здесь ни было выбрано.",
  "panel.vacation.calendar_missing": "Нет в Home Assistant, поэтому отпуск по нему не планируется.",
  "panel.vacation.calendar_link_down":
    "Связи с Home Assistant нет, поэтому календарь сейчас не прочитать.",
  "panel.vacation.calendar_unread":
    "Свежих данных из календаря нет, поэтому его события неизвестны.",
  "panel.vacation.calendar_unavailable":
    "Календарь сейчас недоступен в Home Assistant, поэтому его события не прочитать.",
  "panel.vacation.calendar_unsaved":
    "Календарь будет прочитан с этими настройками после сохранения.",
  "panel.vacation.calendar_found": "Найдено: «{title}», {from} – {until}.",
  "panel.vacation.calendar_kept":
    "Событие известно из прошлого чтения и по-прежнему учитывается; новых данных из календаря сейчас нет.",
  "panel.vacation.calendar_none":
    "Среди учитываемых событий ближайших 14 дней нет ни одного, в названии которого есть «{match}».",
  "panel.vacation.calendar_reads": "Календарь читается каждые 30 минут.",
  "panel.vacation.event_word": "Отпуск",
  "panel.vacation.opt_out":
    "Каждое расписание определяет, что делают его комнаты в режимах «Нет дома» и «Отпуск»; комнату можно исключить на её странице.",
  "panel.vacation.opt_out.family":
    "Каждое расписание определяет, что делают его комнаты в режимах «Нет дома» и «Отпуск»; администратор может исключить комнату.",
  "panel.decimal_point": ",",
  "panel.setting.season_dates": "Даты сезонов",
  "panel.setting.outdoor.source": "Источник уличной температуры",
  "panel.setting.outdoor.thresholds": "Пороги уличной температуры",
  "panel.setting.outdoor.below": "Разрешать отопление ниже",
  "panel.setting.outdoor.above": "Снова выключать выше",
  "panel.setting.outdoor.window": "Уличная температура берётся за последние",
  "panel.setting.outdoor.method": "Как считать уличную температуру",
  "panel.setting.outdoor.fallback": "Без данных с улицы",
  "panel.setting.season_off.target": "Температура вне сезона",
  "panel.setting.presence.trackers": "Трекеры",
  "panel.setting.presence.home_zones": "Домашние зоны",
  "panel.setting.presence.near_zones": "Зоны рядом с домом",
  "panel.setting.presence.keep_home": "Объекты, которые удерживают режим «Дома»",
  "panel.setting.presence.unreporting": "Трекер, который перестал сообщать",
  "panel.setting.away.delay": "«Нет дома» начинается, когда дом пуст",
  "panel.setting.away.quiet_hours": "Когда «Нет дома» не начинается",
  "panel.setting.away.target": "Температура в режиме «Нет дома»",
  "panel.setting.away.notify": "Уведомлять, когда «Нет дома» начинается само",
  "panel.setting.away.end_delay": "После прихода «Нет дома» длится ещё",
  "panel.setting.vacation.after_away": "Отпуск начинается, когда «Нет дома» длится",
  "panel.setting.vacation.target": "Температура в режиме «Отпуск»",
  "panel.setting.vacation.end": "Запланированный отпуск заканчивается",
  "panel.setting.vacation.calendar": "Календарь отпуска",
  "panel.setting.vacation.calendar_match": "События, в названии которых есть",
  "panel.setting.forced_until": "По умолчанию режим, заданный вручную, длится",
  "panel.setting.override_duration": "Заданное время изменения",
  "panel.setting.window.target": "Температура при открытом окне",
  "panel.setting.window.open_after": "Окно считается открытым через",
  "panel.setting.window.close_after": "Окно считается закрытым через",
  "panel.setting.window.contact_unavailable":
    "Датчик открытия, который перестал сообщать, считается закрытым через",
  "panel.setting.window.drop": "Падение, которое считается открытым окном",
  "panel.setting.window.within": "Падение происходит за",
  "panel.setting.window.fixed": "Заданное время после падения",
  "panel.setting.window.still": "Падение прекратилось, если его нет",
  "panel.setting.window.rejoin": "Новое падение относится к тому же открытию в течение",
  "panel.setting.window.after_limit": "После предела",
  "panel.setting.window.notify": "Уведомлять, когда предел достигнут",
  "panel.setting.window.valve_detection": "Собственное определение окна у клапанов",
  "panel.setting.notifications.enabled": "Уведомлять о проблемах",
  "panel.setting.notifications.delay": "Уведомлять, когда проблема длится",
  "panel.setting.notifications.push": "Куда отправлять критические проблемы",
  "panel.setting.frost_floor": "Порог защиты от замерзания",
  "panel.setting.language": "Язык названий и уведомлений в Home Assistant",
  "panel.setting.timezone": "Часовой пояс",
  "panel.setting.external_write_interval":
    "Температура комнаты отправляется на клапан не чаще раза в",
  "panel.setting.sensor_stale": "Датчик считается молчащим через",
  "panel.setting.heat_demand": "Комната запрашивает тепло, когда она ниже цели на",
  "panel.setting.running_debounce": "Клапан считается греющим через",
  "panel.tabs.seasons": "Сезоны и режимы",
  "panel.settings.title": "Настройки дома",
  "panel.settings.admins_only": "Настройки дома может открыть только администратор.",
  "panel.settings.leave_question":
    "Уйти со страницы без сохранения? Несохранённые изменения настроек пропадут.",
  "panel.settings.refused": "Не сохранено. Причина указана на странице.",
  "panel.settings.refused_in": "Не сохранено. Причина указана рядом с настройками: {settings}.",
  "panel.settings.refused_in_others":
    "Не сохранено. Причина указана рядом с настройками: {settings} и другими.",
  "panel.settings.refused_in_below":
    "Не сохранено. Причина указана рядом с настройками: {settings}. Ещё одна причина указана внизу страницы.",
  "panel.settings.refused_in_others_below":
    "Не сохранено. Причина указана рядом с настройками: {settings} и другими. Ещё одна причина указана внизу страницы.",
  "panel.settings.group.presets": "Предустановки",
  "panel.settings.group.changes": "Ручные изменения",
  "panel.settings.group.windows": "Окна (по умолчанию для дома)",
  "panel.settings.group.notifications": "Уведомления",
  "panel.settings.group.house": "Дом",
  "panel.settings.group.advanced": "Дополнительно",
  "panel.settings.presets_follow":
    "После сохранения расписания и комнаты с изменённой предустановкой перейдут на новую температуру. Комнаты, где для неё задана своя температура, не изменятся.",
  "panel.settings.windows_off":
    "Эти значения используют только комнаты, которые сами следят за своими окнами. Собственное определение окна у клапанов действует в любом случае.",
  "panel.settings.windows_off_advanced":
    "Настройки окон здесь используют только комнаты, которые сами следят за своими окнами.",
  "panel.settings.set_time_rooms":
    "Это время используют комнаты, где изменения заканчиваются через заданное время.",
  "panel.settings.notified":
    "Критическая проблема показывается в Home Assistant и отправляется в выбранные службы. Ошибка показывается только в Home Assistant, предупреждение только в этой панели.",
  "panel.settings.language_names":
    "После сохранения названия в Home Assistant сменят язык. Идентификаторы объектов останутся прежними.",
  "panel.settings.timezone_missing": "Выберите часовой пояс здесь: Home Assistant его не сообщил.",
  "panel.settings.timezone_now": "Сейчас действует часовой пояс {zone}.",
  "panel.settings.timezone_until_saved": "До сохранения действует часовой пояс {zone}.",
  "panel.dry_run.is_on":
    "Включён: Heatmaster ничего не отправляет в клапаны и не переключает источники тепла.",
  "panel.dry_run.is_off":
    "Выключен. Когда он включён, Heatmaster ничего не отправляет в клапаны и не переключает источники тепла.",
  "panel.settings.advanced_holds":
    "Здесь настройки молчащих датчиков, запроса тепла и окон, замеченных по падению температуры.",
  "panel.settings.advanced_waits":
    "Одна из этих настроек не принята или ждёт вашего ответа. Откройте «Дополнительно», чтобы увидеть её.",
  "panel.settings.heat_source": "Настройки источника тепла пока на классической странице.",
  "panel.push.add": "Добавить службу",
  "panel.push.again": "Попробовать снова",
  "panel.push.missing": "Сейчас в Home Assistant нет этой службы.",
  "panel.push.none_left": "В Home Assistant нет других служб, которые можно добавить.",
  "panel.push.link_down": "Связи с Home Assistant нет, поэтому службу не добавить.",
  "panel.push.unavailable":
    "Службы Home Assistant не удаётся получить, поэтому добавить их нельзя.",
  "panel.unit.seconds": "с",
  "panel.unit.minutes": "мин",
  "panel.unit.hours": "ч",
  "panel.unit.celsius": "°C",
  "panel.value.on": "Включено",
  "panel.value.off": "Выключено",
  "panel.value.none": "Нет",
  "panel.value.times": "с {from} до {to}",
  "panel.value.thresholds": "Разрешать отопление ниже {below}, снова выключать выше {above}",
  "panel.rows.choose": "Выбрать…",
  "panel.rows.temperature": "Своя температура…",
  "panel.rows.quiet_hours": "Тихие часы",
  "panel.rows.quiet_hours.from": "Начало тихих часов",
  "panel.rows.quiet_hours.to": "Конец тихих часов",
  "panel.rows.quiet_hours.none": "Тихих часов нет",
  "panel.rows.add.tracker": "Добавить трекер",
  "panel.rows.add.home_zone": "Добавить домашнюю зону",
  "panel.rows.add.near_zone": "Добавить зону рядом с домом",
  "panel.rows.add.keep_home": "Добавить объект",
  "panel.option.outdoor.method.average": "Средняя",
  "panel.option.outdoor.method.min": "Самая низкая",
  "panel.option.outdoor.fallback.on": "Разрешить отопление",
  "panel.option.outdoor.fallback.off": "Не отапливать",
  "panel.option.outdoor.fallback.keep": "Оставить последнее решение",
  "panel.option.outdoor.source.none": "Без источника",
  "panel.option.presence.unreporting.ignore": "Не учитывается",
  "panel.option.presence.unreporting.home": "Считается, что он дома",
  "panel.option.presence.unreporting.away": "Считается, что его нет дома",
  "panel.option.vacation.end.date": "В день окончания",
  "panel.option.vacation.end.arrival": "Когда кто-то вернётся",
  "panel.option.vacation.end.either": "По дате или когда кто-то вернётся",
  "panel.option.vacation.after_away.none": "Не начинается сам",
  "panel.option.vacation.calendar.none": "Без календаря",
  "panel.option.forced_until.change": "До прихода или ухода людей",
  "panel.option.forced_until.cleared": "Пока не вернут «Авто»",
  "panel.option.window.after_limit.heat": "Снова греть",
  "panel.option.window.after_limit.stay": "Не греть, пока открыто",
  "panel.option.window.valve_detection.off_when_watched": "Выключено там, где следит Heatmaster",
  "panel.option.window.valve_detection.always_off": "Всегда выключено",
  "panel.option.window.valve_detection.leave": "Не менять",
  "panel.option.language.en": "Английский",
  "panel.option.language.ru": "Русский",
  "panel.option.timezone.none": "Из Home Assistant",
  "panel.schedule.view.presets": "Предустановки",
  "panel.schedule.view.advanced": "Расширенный",
  "panel.schedule.summary.points": "Точек в день: {n}",
  "panel.schedule.summary.own_week": "своя неделя ({season})",
  "panel.schedule.summary.season_off": "отопление выключено ({season})",
  "panel.schedule.summary.heats_in_summer": "греет летом",
  "panel.schedule.summary.ignores": "не следует режиму «{mode}»",
  "panel.schedule.summary.house_mode": "{mode}: {value}",
  "panel.schedule.summary.child_lock.off": "защита от детей: выкл.",
  "panel.schedule.summary.child_lock.always": "защита от детей: всегда",
  "panel.schedule.summary.child_lock.when_away": "защита от детей: когда никого нет",
  "panel.schedule.view": "Редактор",
  "panel.schedule.week_for": "Неделя для",
  "panel.schedule.week_for.default": "По умолчанию",
  "panel.schedule.week_for.now": "сейчас",
  "panel.schedule.in_season": "Сезон «{season}»",
  "panel.schedule.season.week": "Своя неделя",
  "panel.schedule.season.default": "Неделя по умолчанию",
  "panel.schedule.season.off": "Отопление выключено",
  "panel.schedule.copy_default": "Скопировать неделю по умолчанию",
  "panel.schedule.copy_question":
    "Заменить то, что нарисовано для сезона «{season}», неделей по умолчанию?",
  "panel.schedule.shows_default":
    "Это неделя по умолчанию. Чтобы изменить её для всех сезонов, где она действует, выберите выше «По умолчанию».",
  "panel.schedule.summer_heats":
    "Комнаты с этим расписанием будут отапливаться и летом и будут запрашивать тепло.",
  "panel.schedule.year": "Расписание в течение года",
  "panel.schedule.year.when_cold": "только когда на улице холодно",
  "panel.schedule.own_presets": "Свои предустановки, {room}: {presets}",
  "panel.schedule.now.own_week": "Сейчас по расписанию идёт неделя сезона «{season}»",
  "panel.schedule.now.default_week": "Сейчас по расписанию идёт неделя по умолчанию ({season})",
  "panel.schedule.now.hold": "Неделя сейчас не действует: {hold}",
  "panel.schedule.hold.season_off": "отопление выключено ({season})",
  "panel.schedule.hold.warm": "отопление выключено, на улице тепло",
  "panel.schedule.part.name": "Название",
  "panel.schedule.part.week": "Неделя по умолчанию",
  "panel.schedule.save": "Сохранить и отправить",
  "panel.schedule.refused": "Не сохранено. Причина указана на странице.",
  "panel.schedule.held": "Сохранять нечего.",
  "panel.schedule.held.hidden_week":
    "Нарисованная неделя хранится, пока вы не закроете страницу или не нажмёте «Сбросить».",
  "panel.schedule.held.equal_days": "Одинаковые дни при сохранении снова объединятся.",
  "panel.schedule.house_mode.follow": "как весь дом",
  "panel.schedule.house_mode.ignore": "держать неделю",
  "panel.schedule.child_lock.house": "как для дома",
  "panel.schedule.house.title": "Отсутствие, отпуск и защита от детей",
  "panel.schedule.house.in": "В режиме «{mode}»",
  "panel.schedule.house.follow": "Как весь дом",
  "panel.schedule.house.ignore": "Держать неделю",
  "panel.schedule.house.celsius": "Температура…",
  "panel.schedule.house.degrees": "Температура в режиме «{mode}»",
  "panel.schedule.house.needed": "Нужно указать температуру.",
  "panel.schedule.house.lock": "Как для дома",
  "panel.schedule.house.ignoring":
    "Не следуют режимам дома (настройка на странице комнаты): {rooms}",
  "panel.schedule.leave_question":
    "Закрыть расписание без сохранения? Несохранённые изменения пропадут.",
  "panel.schedule.gone": "Это расписание удалили в другом месте.",

  unknown: "—",

  "header.links": "Связи",
  "header.up": "есть",
  "header.down": "нет",
  "header.status.connecting": "Подключение к Heatmaster…",
  "header.status.live": "Связь с Heatmaster есть",
  "header.status.lost": "Связь с Heatmaster потеряна. Пробуем снова…",
  "header.held": "Включён пробный режим: в клапаны ничего не отправляется",
  "header.not_held": "Heatmaster записывает настройки в клапаны",
  "header.stop": "Включить пробный режим",
  "header.release": "Выключить пробный режим",
  "header.release_question":
    "Выключить пробный режим? Heatmaster снова начнёт писать в клапаны и сможет менять их настройки.",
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
  "header.season.forced": "{season} (задан вручную до {until})",
  "header.season.forced_open": "{season} (задан вручную)",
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
  "house.header.planned_arrival": "Отпуск до возвращения домой",
  "house.header.why": "{line} ({why})",
  "house.reason.untracked": "трекеры не заданы",
  "house.reason.presence": "по присутствию",
  "house.reason.keep_home": "включено удержание дома",
  "house.reason.link_lost": "нет связи с Home Assistant",
  "house.reason.no_report": "от трекеров нет данных",
  "house.reason.forced": "задан вручную",
  "house.reason.planned": "по плану",
  "house.reason.after_away": "после долгого отсутствия",
  "house.reason.near_home": "рядом с домом",
  "house.vacation.title": "Отпуск",
  "heat.title": "Источники тепла",
  "heat.house": "Дом",
  "heat.on": "Тепло нужно",
  "heat.off": "Тепло не нужно",
  "heat.since": "с {time}",
  "heat.rooms": "Комнаты, которым нужно тепло",
  "heat.stale": "Нет свежих данных из комнат",
  "heat.reason.demand": "Комнатам нужно тепло",
  "heat.reason.frost_floor": "Комната ниже порога защиты от замерзания",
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
  "house.vacation.until": "Снова греть с",
  "house.vacation.set": "Задать",
  "house.vacation.clear": "Сбросить",
  "room.house.until": "Отпуск до {until}",
  "room.house.until_arrival": "Отпуск до возвращения домой",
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
  "room.heat.frost_floor": "Нужно тепло: ниже порога защиты от замерзания",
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
  "plan.held": "После этого изменения пробный режим остаётся включённым.",
  "plan.not_held": "После этого изменения Heatmaster будет записывать настройки в клапаны.",

  "sync.in_sync": "согласовано",
  "sync.pending": "ждём клапан",
  "sync.not_holding": "клапан не сохраняет настройку",
  "sync.unverified": "ещё не проверено",
  "sync.held": "пробный режим",
  "sync.frozen": "заморожено",

  "sync_reason.frozen": "комната заморожена",
  "sync_reason.writes_held": "включён пробный режим",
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
    "Heatmaster не смог сохранить {store}. Проверьте диск. Ждать могут только клапаны, которым нужно это сохранение; остальных это не задерживает",
  "problem.store_write_failed.state":
    "Heatmaster не смог сохранить состояния комнат. Отопление от этого не останавливается. Проверьте диск и освободите место до перезапуска Heatmaster: при перезапуске пропадёт то, что задано с тех пор, например температура комнаты или режим дома",
  "problem.store_write_failed.state_held":
    "Heatmaster не может сохранить состояния комнат. Пока это так, изменения комнат и режима дома не действуют, а запись в клапаны может быть остановлена. Проверьте диск",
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
  "problem.zone_missing.near_home":
    "Зоны рядом с домом {name} нет в Home Assistant. Пока её не вернут или не удалят из настроек, не работает ни одна зона рядом с домом",
  "problem.vacation_calendar_missing":
    "Календаря отпуска {name} нет в Home Assistant, поэтому отпуск по нему не планируется",
  "problem.vacation_calendar_unread":
    "Календарь отпуска {name} уже больше часа не удаётся прочитать, поэтому новые и изменённые события неизвестны; событие, найденное раньше, по-прежнему учитывается",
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
  "error.vacation_event_changed":
    "Событие из календаря тем временем изменилось. Запрос не выполнен.",
  "error.heat_network_unknown": "Сети отопления {networkId} нет.",
  "error.heat_network_no_outputs":
    "У сети отопления {networkId} нет выходов, поэтому её нельзя активировать.",
  "error.heat_network_armed":
    "Сеть отопления {networkId} активирована: её выходы нельзя менять, а саму сеть — удалять. Сначала деактивируйте её.",
  "error.limits_outside_valves":
    "Пределы комнаты {roomId} выходят за диапазон её клапанов, {min}–{max} °C.",
  "error.override_until_invalid":
    "Окончание {until} должно быть позже текущего момента и не дальше самого долгого изменения, разрешённого для комнаты.",
  "error.admin_only": "Это может сделать только администратор Home Assistant.",
  "error.admin_only.role_unchecked":
    "Сейчас Heatmaster не может спросить у Home Assistant, администратор ли вы, поэтому ничего не сделано. Повторите, когда Home Assistant снова будет на связи.",
  "error.valve_not_unassigned": "Клапан {valveId} уже в комнате.",
  "error.area_unknown": "В Home Assistant нет зоны {areaId}.",
  "error.ha_write_failed": "Home Assistant не внёс изменение ({code}).",
  "error.ha_write_failed.timeout":
    "Home Assistant не ответил вовремя. Изменение ещё может быть внесено.",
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
  "error.http": "Heatmaster не ответил (статус {status}).",
  // После одного из этих двух, если действие отправлено и могло быть выполнено.
  "error.may_arrive": "Отправленное ещё может дойти.",

  // Why the configuration refuses a value of a settings form.
  "issue.type_invalid": "Такое значение здесь не подходит.",
  "issue.setting_out_of_range": "Введите число от {min} до {max} с шагом {step}.",
  "issue.setting_out_of_range.whole": "Введите целое число от {min} до {max}.",
  "issue.setting_out_of_range.below":
    "«{below}» должно быть числом от {min} до {max} с шагом {step}.",
  "issue.setting_out_of_range.difference":
    "«{above}» должно быть больше, чем «{below}», на {min}–{max} градусов с шагом {step}.",
  "issue.temperature_invalid": "Введите температуру от {min} до {max} с шагом {step}.",
  "issue.window_value_unsupported": "Heatmaster не знает такого варианта.",
  "issue.override_end_unsupported": "Heatmaster не знает такого окончания изменения.",
  "issue.child_lock_unsupported": "Heatmaster не знает такой настройки защиты от детей.",
  "issue.language_unsupported": "Язык может быть английским или русским.",
  "issue.timezone_invalid": "Такого часового пояса нет. Пример: Europe/Amsterdam.",
  "issue.name_invalid": "Введите от 1 до 64 символов, без управляющих.",
  "issue.season_starts_empty": "Нужна хотя бы одна дата сезона.",
  "issue.season_starts_too_many": "Дат смены сезона может быть не больше 24.",
  "issue.season_date_invalid": "Дата сезона — это день года, но не 29 февраля.",
  "issue.season_date_duplicate": "Два сезона начинаются в один день.",
  "issue.season_unknown": "Сезон может быть «Зима», «Осень/весна» или «Лето».",
  "issue.outdoor_source_invalid":
    "Источником уличной температуры может быть объект weather или sensor.",
  "issue.tracker_ref_invalid":
    "Трекером может быть объект person, device_tracker, group, binary_sensor или input_boolean.",
  "issue.zone_ref_invalid": "Здесь может быть только зона Home Assistant.",
  "issue.zone_in_both": "Домашняя зона не может быть ещё и зоной рядом с домом.",
  "issue.keep_home_ref_invalid":
    "Удерживать режим «Дома» может объект input_boolean, binary_sensor или switch.",
  "issue.presence_ref_duplicate": "Один и тот же объект указан дважды.",
  "issue.presence_refs_too_many": "Записей может быть не больше 32.",
  "issue.quiet_hours_invalid": "Введите два разных времени, например 23:00 и 06:00.",
  "issue.calendar_ref_invalid": "Календарём отпуска может быть только объект calendar.",
  "issue.notify_service_duplicate": "Одна и та же служба указана дважды.",
};

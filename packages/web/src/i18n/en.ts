import type {
  ChangeRefusedCode,
  Evidence,
  HaChangeKind,
  HeatOutputReason,
  HeatRequestReason,
  HouseMode,
  HouseReason,
  LabelOp,
  Liveness,
  Membership,
  PendingReason,
  ProblemKind,
  SettingKey,
  Season,
  Severity,
  SyncReason,
  SyncState,
  UnplacedReason,
  ValveMode,
  WindowNote,
} from "@heatmaster/core";

/** Why a contact carries the Heatmaster label but is used by no room (`problemContactLabelUnused`). */
type ContactUnusedReason =
  | "no_area"
  | "area_not_room"
  | "entry_unavailable"
  | "contact_unknown"
  | "contact_not_binary"
  | "contact_limit";

/** Why a sensor carries the Heatmaster label but is used by no room (`problemSensorLabelUnused`). */
type SensorUnusedReason =
  | "no_area"
  | "area_not_room"
  | "entry_unavailable"
  | "sensor_unknown"
  | "sensor_not_temperature"
  | "sensor_on_valve"
  | "sensor_limit";

type HeatEntityState = "on" | "off" | "unavailable" | "missing";

type FrozenReason = "not_loaded" | "link_down";

/** The kinds of label write a `ha_label_failed` problem names. */
type LabelOpKind = LabelOp["kind"];

/** The texts that must exist for every member of a fixed set; the compiler refuses a missing one. */
type CodedKey =
  | `problem.${ProblemKind}`
  | `problem.sensor_label_unused.${SensorUnusedReason}`
  | `problem.contact_label_unused.${ContactUnusedReason}`
  | `pending.reason.${PendingReason}`
  | `unassigned.reason.${UnplacedReason}`
  | `ha_changes.item.${HaChangeKind}`
  | `frozen_reason.${FrozenReason}`
  | `label_op.${LabelOpKind}`
  | `sync.${SyncState}`
  | `sync_reason.${SyncReason}`
  | `membership.${Membership}`
  | `liveness.${Liveness}`
  | `mode.${ValveMode}`
  | `severity.${Severity}`
  | `setting.${SettingKey}`
  | `evidence.${Evidence}`
  | `room.window.note.${WindowNote}`
  | `season.${Season}`
  | `house.mode.${HouseMode}`
  | `house.reason.${HouseReason}`
  | `heat.reason.${HeatOutputReason}`
  | `heat.entity_state.${HeatEntityState}`
  | `room.heat.${HeatRequestReason}`;

type ErrorCode =
  | ChangeRefusedCode
  // Raised by the server's own ask (refresh), not by a config change.
  | "transport_unusable"
  | "not_ready"
  | "mqtt_fault"
  | "body_invalid"
  | "config_or_yaml"
  | "yaml_invalid"
  | "config_invalid"
  | "body_too_large"
  | "not_found"
  | "internal"
  | "room_unknown"
  | "config_missing"
  | "ask_limited"
  | "not_started"
  | "store_locked"
  | "no_originals_copy"
  | "ledger_readable"
  | "state_readable"
  | "device_unknown"
  | "mqtt_not_connected"
  | "mqtt_timeout"
  | "mqtt_refused"
  | "topic_invalid"
  | "io_failed"
  | "network"
  | "http";

type Required = Readonly<Record<CodedKey | `error.${ErrorCode}`, string>>;

export const en = {
  "app.title": "Heatmaster",
  "app.loading": "Waiting for the first state from Heatmaster…",

  // The Lit panel (index.html).
  "panel.header.problems": "Problems: {n}",
  "panel.header.viewer": "{name} · {role}",
  "panel.dry_run.title": "Dry run mode",
  "panel.dry_run.on": "Turn on dry run",
  "panel.dry_run.on_question":
    "Turn on dry run mode for the whole house? Heatmaster then writes nothing to the valves and switches no heat source. Each valve goes on with the settings it has now, and changes are only saved.",
  "panel.role.admin": "admin",
  "panel.role.family": "family",
  "panel.admin.menu": "Admin menu",
  "panel.admin.editor": "Edit config as YAML",
  "panel.admin.diagnostics": "Download diagnostics",
  "panel.dry_run.off": "Turn off dry run",
  "panel.admin.classic": "Classic page",
  "panel.editor.discard_question": "Discard your changes to the text? They have not been applied.",
  "panel.editor.close": "Close",
  "panel.editor.revision": "Revision {revision}",
  "panel.strip.season": "Season",
  "panel.strip.auto": "auto",
  "panel.strip.forced": "set by hand",
  "panel.strip.heating_allowed": "Heating allowed",
  "panel.strip.heating_off": "Heating off",
  "panel.strip.house": "House mode",
  "panel.strip.forced_rule.home": "Set by hand, until everyone with a phone has left",
  "panel.strip.forced_rule.home_soon": "Set by hand, at least until everyone with a phone has left",
  "panel.strip.forced_rule.left": "Set by hand, at least until everyone with a phone has left",
  "panel.strip.forced_rule.empty": "Set by hand, until someone with a phone comes home",
  "panel.strip.forced_rule.empty_or":
    "Set by hand, until someone with a phone comes home or this is switched on: {names}",
  "panel.strip.forced_rule.empty_soon":
    "Set by hand, at least until someone with a phone comes home",
  "panel.strip.forced_rule.absence": "Set by hand, until everyone has left and someone is back",
  "panel.strip.forced_rule.cleared": "Set by hand, until it is set back to Auto",
  "panel.strip.forced_rule.vacation": "Set by hand, until the planned vacation ends",
  "panel.strip.forced_rule.after": "Set by hand, at least until the planned vacation ends",
  "panel.strip.forced_rule.event":
    "Set by hand, until someone with a phone comes home or the planned vacation ends",
  "panel.strip.near_home": "Someone is near home",
  "panel.strip.warm": "Heated at least until {at} for the return, then {mode} if nobody is home",
  "panel.strip.demand": "Heat demand",
  "panel.strip.networks_on": "On: {names}",
  "panel.strip.output": "Heat sources",
  "panel.strip.outputs": "{on} on · {off} off",
  "panel.strip.armed": "{armed} armed · {dry} dry run",
  "panel.strip.no_networks": "No heat sources",
  "panel.tabs": "Tabs",
  "panel.tabs.rooms": "Rooms",
  "panel.room_not_found": "There is no room “{id}”. Showing all rooms.",
  "panel.tabs.schedules": "Schedules",
  "panel.schedule_not_found": "There is no such schedule. Showing all schedules.",
  "panel.schedule_gone": "The schedule “{name}” is no longer there. Showing all schedules.",
  "panel.schedules.title": "Schedules",
  "panel.schedules.count": "Schedules: {n}",
  "panel.schedules.count_rooms": "Rooms: {n}",
  "panel.schedules.count_default": "default: {name}",
  "panel.schedules.new": "New schedule",
  "panel.schedules.back": "All schedules",
  "panel.schedules.empty": "No schedule yet. Rooms are not managed until there is one.",
  "panel.schedules.unreadable":
    "The saved configuration cannot be read, so its schedules cannot be shown.",
  "panel.schedules.col.schedule": "Schedule",
  "panel.schedules.col.week": "Week",
  "panel.schedules.col.rooms": "Used by",
  "panel.schedules.col.valves": "Valves",
  "panel.schedules.default": "default",
  "panel.schedules.unused": "Unused",
  "panel.schedules.no_rooms": "No room",
  "panel.schedules.no_valves": "No managed valves",
  "panel.schedules.up_to_date": "Valves up to date",
  "panel.schedules.up_to_date_of": "Valves up to date: {m} of {n}",
  "panel.schedules.season_week": "The {season} week",
  "panel.schedules.menu": "Options for {name}",
  "panel.schedules.action.edit": "Edit",
  "panel.schedules.action.rename": "Rename",
  "panel.schedules.action.duplicate": "Duplicate",
  "panel.schedules.action.assign": "Assign to rooms",
  "panel.schedules.action.default": "Make default",
  "panel.schedules.action.delete": "Delete",
  "panel.schedules.is_default": "This is the default schedule",
  "panel.schedules.used_by": "Used by rooms: {n}",
  "panel.schedule_dialog.title.rename": "Rename “{name}”",
  "panel.schedule_dialog.title.duplicate": "Copy of “{name}”",
  "panel.schedule_dialog.title.assign": "Rooms on “{name}”",
  "panel.schedule_dialog.title.default": "Make “{name}” the default",
  "panel.schedule_dialog.title.delete": "Delete “{name}”",
  "panel.schedule_dialog.create": "Create",
  "panel.schedule_dialog.reading": "Reading the configuration…",
  "panel.schedule_dialog.name_taken": "Another schedule is named “{name}”.",
  "panel.schedule_dialog.name_invalid":
    "A name has at most 64 characters and no control characters.",
  "panel.schedule_dialog.new_week":
    "It starts with Eco from 00:00, Comfort from 07:00 and Eco from 22:00 on every day. Its page opens next, to change that.",
  "panel.schedule_dialog.first":
    "This is the first schedule, so it becomes the default. Every room will follow it.",
  "panel.schedule_dialog.full": "Schedules: 64. No more can be added.",
  "panel.schedule_dialog.copies":
    "Copies the weeks, house modes and child lock. No room is on the copy.",
  "panel.schedule_dialog.now": "Now on “{schedule}”",
  "panel.schedule_dialog.now_unchecked": "Now on “{schedule}” · moves to “{to}” when unchecked",
  "panel.schedule_dialog.moves": "Moves from “{from}” to “{to}”",
  "panel.schedule_dialog.moving": "Rooms that move: {rooms}",
  "panel.schedule_dialog.leave_question":
    "Close without saving? The rooms you changed here stay on the schedules they have now.",
  "panel.schedule_dialog.locked":
    "This is the default schedule. To take a room off it, assign another schedule to that room.",
  "panel.schedule_dialog.no_rooms": "There are no rooms yet.",
  "panel.schedule_dialog.move":
    "These rooms follow the default schedule and will move from “{from}” to “{to}”:",
  "panel.schedule_dialog.others_stay": "Rooms with a schedule of their own stay on it.",
  "panel.schedule_dialog.none_move": "No room changes its schedule: none follows the default one.",
  "panel.schedule_dialog.delete_sure":
    "No room is on it. Its weeks and settings are lost, and this cannot be undone.",
  "panel.schedule_dialog.used_by_rooms":
    "It cannot be deleted while these rooms are on it. Assign another schedule to them first:",
  "panel.schedule_dialog.used_by_entries":
    "It cannot be deleted while these entries of the configuration name it. Their areas are no rooms now, so change them in the YAML editor first:",
  "panel.schedule_dialog.changed_elsewhere":
    "The configuration was changed elsewhere meanwhile, so nothing was saved. This is how it is now.",
  "panel.schedule_dialog.maybe_saved": "What you confirmed may already be saved.",
  "panel.schedule_dialog.not_there":
    "An earlier attempt got no answer, and the configuration does not have exactly what you confirmed: it was not saved, or something was changed since. This is how it is now.",
  "panel.schedule_dialog.earlier_saved":
    "Your earlier attempt, which got no answer, is saved. This is how the configuration is now.",
  "panel.schedule_dialog.earlier_created":
    "Your earlier attempt, which got no answer, is saved: there is a new schedule “{name}”.",
  "panel.schedule_dialog.create_another": "Confirm again only if you want another one too.",
  "panel.schedule_dialog.already_saved":
    "This is saved: the configuration already has exactly what you asked for.",
  "panel.schedule_dialog.check_again": "Check it and confirm again.",
  "panel.schedule_dialog.offline":
    "The connection is lost. A room added meanwhile would move too and is not named here, so this can be confirmed only once the connection is back.",
  "panel.changes_dropped": "Your changes were not saved and are lost.",
  "panel.changes_unknown":
    "It is not known whether your last save went through. What was not saved is lost.",
  "panel.connection.lost": "Connection lost. Values may be old; reconnecting…",
  "panel.saved": "Saved · {what}",
  "panel.saved.blocked": "Saved, but it will not begin yet · {what}",
  "panel.saved.kept": "Accepted · {what}",
  "panel.saved.kept_blocked": "Accepted, but it will not begin yet · {what}",
  "panel.saved.lost_on_restart":
    "It is in force, but Heatmaster could not write it to the disk: a restart would lose it",
  "panel.saved.dates_lost_on_restart":
    "Heatmaster could not write the dates to the disk: a restart would lose them",
  "panel.saved.cleared_lost_on_restart":
    "It is in force, but Heatmaster could not write it to the disk: after a restart the vacation may come back and the rooms cool down",
  "panel.saved.close": "Close this message",
  "panel.saved.unsent": "Nothing was sent to the valves yet",
  "panel.saved.off": "turned off",
  "panel.saved.resume": "back to the schedule",
  "panel.saved.resync": "resync of its valves",
  "panel.saved.moved": "{valve} moved to {room}",
  "panel.saved.schedule": "schedule “{name}”",
  "panel.saved.schedule.new": "new schedule “{name}”",
  "panel.saved.schedule.rename": "schedule renamed to “{name}”",
  "panel.saved.schedule.duplicate": "copy “{name}”",
  "panel.saved.schedule.assign": "rooms of schedule “{name}”",
  "panel.saved.schedule.default": "“{name}” as the default schedule",
  "panel.saved.schedule.delete": "schedule “{name}” deleted",
  "panel.saved.vacation_cleared": "vacation dates cleared",
  "panel.saved.event_ignored": "calendar event ignored",
  "panel.saved.modes": "settings of Seasons and modes",
  "panel.saved.choice_open":
    "The season, mode or vacation dates you chose there are not saved yet.",
  "panel.saved.stop": "Dry run mode is on for the whole house",
  "panel.saved.release": "Dry run mode is off, Heatmaster controls the valves again",
  "panel.toast.dismiss": "Dismiss",
  "panel.notice.config_unreadable":
    "The saved configuration cannot be read. Heatmaster controls no room, leaves the valves as they are and cannot save changes until an admin repairs it.",
  "panel.notice.unlinked": "No Home Assistant link is set up, so Heatmaster controls no room.",
  "panel.notice.held":
    "Dry run mode is on for the whole house. Changes are saved, but not sent to the valves, and heat sources are not switched. Only an admin can turn it off.",
  "panel.notice.held.unreadable":
    "Dry run mode is on for the whole house. Only an admin can turn it off.",
  "panel.notice.link_down.fault": "The valves cannot be reached: the link to Zigbee2MQTT is down.",
  "panel.notice.link_fault.fault": "Nothing can be sent to the valves: {reason}.",
  "panel.notice.ha_down.fault": "The link to Home Assistant is down.",
  "panel.notice.frozen.fault": "Home Assistant's rooms are not loaded yet.",
  "panel.notice.link_down":
    "The valves cannot be reached: the link to Zigbee2MQTT is down. Changes are saved and sent when it is back.",
  "panel.notice.link_fault":
    "Nothing can be sent to the valves: {reason}. Changes are saved and sent when that is fixed.",
  "panel.notice.ha_down":
    "The link to Home Assistant is down. Room sensors, windows and presence are not updated, heat sources are not switched, and no valve joins or leaves a room. Schedules keep running and changes are saved.",
  "panel.notice.frozen":
    "Home Assistant's rooms are not loaded yet. Room sensors, windows and presence may not be up to date, heat sources are not switched, and no valve joins or leaves a room. Schedules keep running and changes are saved.",
  "panel.rooms.title": "Rooms",
  "panel.rooms.view": "Rooms view",
  "panel.rooms.cards": "Cards",
  "panel.rooms.tiles": "Tiles",
  "panel.rooms.add": "Add room",
  "panel.rooms.add_hint": "Rooms are Home Assistant areas that hold a valve.",
  "panel.admins_only": "Admins only",
  "panel.house.set": "Set house mode",
  "panel.house.close": "Close",
  "panel.house.auto": "Auto",
  "panel.house.now": "now",
  "panel.house.save": "Save mode",
  "panel.house.save_now": "Set {mode} now",
  "panel.house.plan_instead": "Plan dates instead",
  "panel.house.leave_question":
    "Leave this page without saving? What you chose or typed here is lost.",
  "panel.house.close_question": "Close without saving? What you chose or typed here is lost.",
  "panel.house.hint": "Choose a mode for the whole house, then save it.",
  "panel.house.hint_mode":
    "Save sets the whole house to {mode} now. A room that does not follow the house mode keeps its week.",
  "panel.house.hint_now":
    "“{button}” applies to the whole house at once. A room that does not follow the house mode keeps its week.",
  "panel.house.hint_auto":
    "Save sets the whole house to Auto now: presence and the planned vacation decide the mode.",
  "panel.house.goes_all": "All rooms go to {celsius} now.",
  "panel.house.goes_one": "1 of {total} rooms goes to {celsius} now. Not: {names}.",
  "panel.house.goes_some": "{n} of {total} rooms go to {celsius} now. Not: {names}.",
  "panel.house.goes_more": "{names} and {n} more",
  "panel.house.home_now": "Home now: {names}.",
  "panel.house.lasts": "The mode lasts",
  "panel.house.until.home": "Until everyone with a phone has left",
  "panel.house.until.empty": "Until someone with a phone comes home",
  "panel.house.until.absence": "Until everyone has left and someone is back",
  "panel.house.until.vacation": "Until the planned vacation ends",
  "panel.house.until.cleared_home": "Until it is set back to Auto (someone stays without a phone)",
  "panel.house.lasts_home": "Home ends when everyone with a phone has left.",
  "panel.house.lasts_home_soon":
    "Home ends when everyone with a phone has left; if the planned vacation has begun by then, Home lasts until that ends, and the house is heated even when it is empty.",
  "panel.house.lasts_empty": "{mode} ends when someone with a phone comes home.",
  "panel.house.lasts_empty_or":
    "{mode} ends when someone with a phone comes home or when this is switched on: {names}.",
  "panel.house.lasts_empty_soon":
    "Home ends when someone with a phone comes home; if the planned vacation has begun by then, Home lasts until that ends, and the house is heated even when it is empty.",
  "panel.house.lasts_absence":
    "{mode} ends once everyone with a phone has left and then someone comes back.",
  "panel.house.lasts_left": "{mode} lasts at least until everyone with a phone has left.",
  "panel.house.lasts_vacation":
    "Home lasts until the planned vacation ends, {until} at the latest, and the house is heated until then, even when it is empty.",
  "panel.house.lasts_vacation_over":
    "Home lasts until someone comes home and the planned vacation ends with that, and the house is heated until then, even when it is empty.",
  "panel.house.lasts_vacation_home":
    "Home lasts through the planned vacation, which ends {until} at the latest, and after that until everyone with a phone has left; the house is heated all that time, even when it is empty.",
  "panel.house.lasts_vacation_home_open":
    "Home lasts through the planned vacation, and after that until everyone with a phone has left; the house is heated all that time, even when it is empty.",
  "panel.house.lasts_event":
    "Home ends when someone with a phone comes home, {until} at the latest; the house is heated until then, even when it is empty.",
  "panel.house.lasts_event_open":
    "Home ends when someone with a phone comes home; the house is heated until then, even when it is empty.",
  "panel.house.lasts_untracked":
    "No trackers are set, so the house cannot see anyone come or go: {mode} lasts until it is set back to Auto.",
  "panel.house.lasts_cleared_home":
    "Home stays until it is set back to Auto, also when everyone with a phone has left.",
  "panel.house.lasts_cleared":
    "{mode} stays until it is set back to Auto, also when someone comes home.",
  "panel.house.lasts_blocks_home":
    "Until then the planned vacation has no effect, and the house is heated even when it is empty.",
  "panel.house.lasts_blocks": "Until then the planned vacation has no effect.",
  "panel.house.then_vacation":
    "After that the planned vacation goes on until {until}, even with people at home.",
  "panel.house.then_vacation_from":
    "After that the planned vacation applies from {from} to {until}, even with people at home.",
  "panel.house.lasts_unseen":
    "No tracker reports now, and while that lasts, {mode} does not end by itself.",
  "panel.house.then_vacation_open": "After that the planned vacation applies, once it has begun.",
  "panel.house.lasts_kept": "The house counts as occupied while this is on: {names}.",
  "panel.house.lasts_stays":
    "If somebody stays without a phone, make the other choice; otherwise the rooms cool down once Home has ended and nobody with a phone is home.",
  "panel.house.lasts_stays_or":
    "If somebody stays without a phone, make the other choice or switch this on: {names}; otherwise the rooms cool down once Home has ended and nobody with a phone is home.",
  "panel.house.begins": "A vacation planned here begins at its start, even with people at home.",
  "panel.house.cools_all":
    "From the start the rooms cool to {celsius}, even if someone is still home.",
  "panel.house.cools_some":
    "From the start the rooms that follow the house mode cool to {celsius}, even if someone is still home.",
  "panel.house.warming": "Warming up takes hours: let the heating start well before you return.",
  "panel.house.after_stays":
    "From the second time on, the house is heated for at least {warm}; if nobody is back by then, it stays at {celsius}.",
  "panel.house.after_cools":
    "From the second time on, the house is heated for at least {warm}; if nobody is back by then, it cools to {celsius} again.",
  "panel.house.after_goes":
    "From the second time on, the house is heated for at least {warm}; if nobody is back by then, it goes to {mode}.",
  "panel.house.after_either":
    "From the second time on, the house is heated for at least {warm}; if nobody is back by then, it goes to Away or Vacation.",
  "panel.house.outlasts":
    "As long as it lasts, the house does not warm up for the return, also not after the end of this vacation. To have it heated for at least {warm} after that end, set the mode back to Auto.",
  "panel.house.clear_note":
    "Nobody is home now. Once the vacation is cleared, the house is heated only until {at} and then goes to {mode}. To come home to a warm house, set Home.",
  "panel.house.vacation_hint":
    "Only a mode set by hand, or something that keeps the house at Home, comes before a vacation planned here.",
  "panel.house.vacation_hint_calendar": "A trip from the calendar waits until the house is empty.",
  "panel.house.vacation_save": "Save vacation",
  "panel.house.vacation_clear": "Clear vacation",
  "panel.house.vacation_range": "Planned vacation",
  "panel.house.away_ends": "Someone came home. Away lasts until {at}, then the house goes to Home.",
  "panel.house.away_ends_vacation":
    "Someone came home. Away lasts until {at}, then the planned vacation begins.",
  "panel.house.near":
    "Someone is near home, so the rooms are heated as usual until {at}. If nobody has come home by then, the heating goes down again.",
  "panel.house.near_vacation":
    "Someone is near home, so the rooms are heated as usual until {at}. Then the planned vacation begins.",
  "panel.house.near_open": "Someone is near home, so the rooms are heated as usual.",
  "panel.house.warm":
    "The planned vacation is over. The house is heated at least until {at} for the return. If nobody is home by then, it goes to {mode}.",
  "panel.house.range_incomplete":
    "A date is not complete. Enter the day, month, year and time of both.",
  "panel.house.range_date":
    "A vacation set here lasts until its end. Coming home earlier does not end it: clear it then.",
  "panel.house.range_either":
    "A vacation set here ends when someone comes home, at the latest at its end. After a short absence it ends half an hour later.",
  "panel.house.range_arrival":
    "A vacation set here lasts until someone comes home. While the house is empty, it goes on past its end. After a short absence it ends half an hour later.",
  "panel.house.range_untracked":
    "No trackers are set, so the house cannot see anyone come home. A vacation set here lasts until its end: clear it if you are back earlier.",
  "panel.house.range_unseen":
    "No tracker reports now, so the house cannot see anyone come home. While that lasts, a vacation set here goes on until its end: clear it if you are back earlier.",
  "panel.house.range_home":
    "Home now: {names}. The vacation still goes on. Clear it if it should end now.",
  "panel.house.others_unseen":
    "While that is so, the house does not notice anyone else coming back.",
  "panel.house.arrival_hidden":
    "If a phone stays at home during the vacation, the house does not notice anyone else coming back. Home now: {names}.",
  "panel.house.now_starts": "This vacation starts now, even with people at home.",
  "panel.house.now_forced":
    "This vacation starts now, but while a mode is set by hand, the house stays in that mode.",
  "panel.house.now_kept":
    "This vacation starts now, but the house stays at Home while this is on: {names}.",
  "panel.house.now_date": "It lasts until {until}.",
  "panel.house.now_either": "It lasts until {until}, or until someone comes home before that.",
  "panel.house.now_arrival":
    "It lasts until someone comes home, and in an empty house also past {until}.",
  "panel.house.now_question": "Save it?",
  "panel.house.coming": "A vacation is planned from {at}.",
  "panel.house.coming_home": "It begins even with people at home.",
  "panel.house.coming_unless": "It will not begin while {mode}, set by hand, still lasts.",
  "panel.house.coming_kept": "It will not begin while this is on: {names}.",
  "panel.house.rooms_over":
    "Home is set by hand and lasts through the planned vacation, so the house is heated even when it is empty.",
  "panel.house.rooms_over_event":
    "Home is set by hand, so the house is heated even when it is empty, although the planned vacation has begun.",
  "panel.house.rooms_held":
    "Home now: {names}. {mode} is set by hand and lasts until the mode is set back to Auto: press “Set house mode”, choose “Auto” and save.",
  "panel.house.rooms_home":
    "Home now: {names}. The planned vacation still goes on. To end it, clear it under “Set house mode”.",
  "panel.house.blocked":
    "{mode} is set by hand, so the planned vacation will not begin until the mode is set back to Auto.",
  "panel.house.blocked_held":
    "{mode} is set by hand, so the planned vacation is on hold until the mode is set back to Auto.",
  "panel.house.heated": "Until then the house is heated, even when it is empty.",
  "panel.house.ask_blocked":
    "{mode} is set by hand, so this vacation will not begin until the mode is set back to Auto.",
  "panel.house.ask_anyway": "Save it anyway?",
  "panel.house.over_if":
    "If Home, set by hand, is still in force when this vacation begins, it lasts through the vacation, and the house is heated even when it is empty.",
  "panel.house.over_this":
    "Home, set by hand, lasts through this vacation, so the house is heated even when it is empty.",
  "panel.house.auto_before": "To avoid that, set the mode back to Auto before you leave.",
  "panel.house.auto_now": "To avoid that, set the mode back to Auto.",
  "panel.house.range_blocked": "This vacation will not begin until the mode is set back to Auto.",
  "panel.house.range_over":
    "The end of the vacation has passed. It lasts until someone comes home, or until you clear it.",
  "panel.house.range_over_unseen":
    "The end of the vacation has passed, and no tracker reports now. The vacation ends soon, unless a tracker reports that nobody is home. Clear it to end it now.",
  "panel.house.hold_forced": "This vacation has begun, but it is on hold: a mode is set by hand.",
  "panel.house.hold_blocked":
    "This vacation has begun, but it is on hold until the mode is set back to Auto.",
  "panel.house.stays_forced":
    "The house stays in Vacation because it was set by hand, until that ends.",
  "panel.house.hold_keep_home":
    "This vacation has begun, but it is on hold: something keeps the house at Home.",
  "panel.house.hold_near": "This vacation has begun, but it is on hold: someone is near home.",
  "panel.house.event": "From the calendar",
  "panel.house.event_dates": "Vacation dates: {from} – {until}",
  "panel.house.event_starts":
    "This vacation starts once the event has begun and nobody has been home for a while.",
  "panel.house.event_waits_keep_home":
    "The event has begun, but something keeps the house at Home, so its vacation waits.",
  "panel.house.event_starts_unseen":
    "No tracker reports now, so the house cannot see whether anyone is home. This vacation does not start until one does.",
  "panel.house.event_started": "This vacation has begun.",
  "panel.house.event_ends":
    "It ends when someone comes home, at the latest at the end shown above.",
  "panel.house.event_ends_arrival":
    "It lasts until someone comes home, also past the end shown above.",
  "panel.house.event_unseen":
    "No tracker reports now, so the house cannot see anyone come home. While that lasts, this vacation goes on until the end shown above: ignore the event if someone is back.",
  "panel.house.event_first_day":
    "If someone comes home on the first day, it starts again once the house is empty.",
  "panel.house.event_untracked":
    "No trackers are set, so this vacation lasts from the start to the end shown above.",
  "panel.house.event_over": "The dates are over. This vacation lasts until someone comes home.",
  "panel.house.event_over_unseen":
    "The dates are over, and no tracker reports now. This vacation ends soon, unless a tracker reports that nobody is home. Ignore the event to end it now.",
  "panel.house.event_only":
    "This button ignores only this event; other events of the calendar can still start a vacation.",
  "panel.house.event_next":
    "Another event took the place of the one you ignored. You can ignore it too.",
  "panel.house.event_replaced":
    "These dates overlap the vacation from the calendar. Once saved, they replace for good every event they overlap.",
  "panel.house.event_ignore": "Ignore this event",
  "panel.house.event_ignore_question":
    "Ignore the event “{title}”? Vacation dates: {from} – {until}. It will start no vacation, but another event of the calendar may. This cannot be undone here.",
  "panel.house.event_ignore_question_started":
    "Ignore the event “{title}”? Vacation dates: {from} – {until}. Its vacation ends now, but another event of the calendar may start it again. This cannot be undone here.",
  "panel.house.event_changed":
    "The event from the calendar changed in the meantime, so nothing was ignored.",
  "panel.house.event_changed_now": "This is the event that counts now.",
  "panel.house.event_changed_none": "No event plans a vacation now.",
  "panel.badge.heating": "Heating",
  "panel.badge.override": "Changed",
  "panel.badge.window": "Window open",
  "panel.badge.problem": "Problem",
  "panel.badge.at_target": "At target",
  "panel.badge.below_target": "Below target",
  "panel.badge.no_reading": "No reading",
  "panel.badge.off": "Off",
  "panel.badge.away": "Away",
  "panel.badge.vacation": "Vacation",
  "panel.badge.season_off": "Season off",
  "panel.badge.not_managed": "Not managed",
  "panel.legend": "Legend",
  "panel.line.override": "Set to {target}",
  "panel.line.off": "Off",
  "panel.line.unknown": "State not known yet",
  "panel.line.not_managed": "Heatmaster does not control this room",
  "panel.line.waits": "{target} is saved and waits for this to end",
  "panel.line.saved_until": "the saved change lasts {until}",
  "panel.line.not_on_valve": "Not everything is on the valve yet",
  "panel.line.until": "until {end}",
  "panel.line.until_next_change": "until the next change",
  "panel.line.until_cancel": "until you cancel",
  "panel.line.next_change": "{target} from {at}",
  "panel.line.next_vacation": "Vacation: {change}",
  "panel.line.origin.valve": "set on the valve knob",
  "panel.line.origin.climate": "set in Home Assistant",
  "panel.line.origin.api": "set in the panel",
  "panel.card.target": "target {target}",
  "panel.card.change": "Change the temperature of {name}",
  "panel.card.valves": "Valves: {n}",
  "panel.card.sensors": "Sensors: {n}",
  "panel.card.windows": "Windows: {n}",
  "panel.tile.target": "to {target}",
  "panel.quick.title": "Change {name}",
  "panel.quick.now": "now {temperature}",
  "panel.quick.close": "Close",
  "panel.quick.lower": "Lower target",
  "panel.quick.raise": "Raise target",
  "panel.quick.limits": "limits {min}–{max}",
  "panel.quick.presets": "Presets",
  "panel.quick.ends": "Ends",
  "panel.quick.end.next_change": "Until the next change",
  "panel.quick.end.length": "For {length}",
  "panel.quick.end.until": "Until a time…",
  "panel.quick.end.cancel": "Until I cancel",
  "panel.quick.hours": "Length",
  "panel.quick.at": "At",
  "panel.quick.at_most": "at most {hours} h",
  "panel.quick.today": "today",
  "panel.quick.tomorrow": "tomorrow",
  "panel.quick.too_late": "The end can be at most {hours} h from now. Pick an earlier time.",
  "panel.quick.summary": "Save sets {what} until {end}",
  "panel.quick.summary_next": "Save sets {what} until the next change",
  "panel.quick.summary_open": "Save sets {what} until you cancel",
  "panel.quick.summary_runs":
    "{what} is set already, until {end}. Save does not change that end: to move it, choose an end.",
  "panel.quick.waits.window": "An open window holds this room now.",
  "panel.quick.waits.season": "{prefix}: heating is off in this room now.",
  "panel.quick.waits.house": "House mode {mode} holds this room at {celsius} now.",
  "panel.quick.waits.end": "A temperature you save waits for that to end.",
  "panel.quick.waits.never": "If its own end comes first, it never starts.",
  "panel.quick.waits.earlier": "This room heats by an earlier change now: {target}.",
  "panel.quick.waits.replaces":
    "A temperature you save replaces the earlier change and waits until {until}; until then {meanwhile}.",
  "panel.quick.waits.later": "A temperature you save waits until {until}; until then {meanwhile}.",
  "panel.quick.waits.until_window": "the window counts as closed",
  "panel.quick.waits.until_season": "the season's heating pause ends ({prefix})",
  "panel.quick.waits.until_house": "{mode} ends",
  "panel.quick.waits.meanwhile": "the room is held at {celsius}",
  "panel.quick.waits.meanwhile_low": "its heating is turned down",
  "panel.unsent.held":
    "Dry run mode is on: the change is saved, but not sent to the valves until an admin turns it off.",
  "panel.unsent.held.fault": "Dry run mode is on, and only an admin can turn it off.",
  "panel.unsent.link_down.fault": "The valves cannot be reached now.",
  "panel.unsent.link_down":
    "The valves cannot be reached now: the change is saved and sent once they can.",
  "panel.quick.off": "Turn off",
  "panel.quick.resume": "Resume schedule",
  "panel.quick.save": "Save",
  "panel.preset.comfort": "Comfort",
  "panel.preset.eco": "Eco",
  "panel.preset.frost": "Frost",
  "panel.preset.boost": "Boost",
  "panel.room.back": "All rooms",
  "panel.room.change": "Change…",
  "panel.room.change_house": "Change house mode",
  "panel.room.change_vacation": "End or change the vacation",
  "panel.room.change_season": "Change season",
  "panel.why.house_forced": "The house is in {mode}, set by hand.",
  "panel.why.house_planned": "The house is in {mode}, as planned.",
  "panel.why.house_after_away": "The house is in {mode}, as nobody has been home for a long time.",
  "panel.why.house_empty": "The house is in {mode}, as nobody is home.",
  "panel.why.house": "The house is in {mode}.",
  "panel.why.season_forced": "The season is {season}, set by hand.",
  "panel.why.season_dates": "The season is {season}, by its dates.",
  "panel.why.season_warm": "It is warm outside, so the season keeps heating off.",
  "panel.percent": "{n} %",
  "panel.age.now": "just now",
  "panel.age.minutes": "{n} min ago",
  "panel.age.hours": "{n} h ago",
  "panel.age.days": "{n} d ago",
  "panel.locked": "Only an admin can change these",
  "panel.valves.title": "Valves",
  "panel.valves.name": "Valve",
  "panel.valves.battery": "Battery",
  "panel.valves.mode": "Mode",
  "panel.valves.reads": "Reads from",
  "panel.valves.reads_hint":
    "As the valve itself reports it. A valve that lost the room temperature may still say external.",
  "panel.valves.heard": "Heard",
  "panel.valves.sync": "Sync",
  "panel.valves.firmware": "fw {version}",
  "panel.valves.reads.external": "external temperature",
  "panel.valves.reads.own": "its own sensor",
  "panel.valves.reads.unknown": "not reported",
  "panel.sensors.title": "Temperature sensors",
  "panel.sensors.weight": "Weight {weight}",
  "panel.sensors.left_out": "Left out of the average",
  "panel.contacts.title": "Windows and doors",
  "panel.contacts.open": "Open",
  "panel.contacts.closed": "Closed",
  "panel.contacts.role.window": "Window or outside door · turns heating down",
  "panel.contacts.role.inner_door": "Inside door · shown only",
  "panel.choices.everyday": "Everyday",
  "panel.choices.windows": "Windows",
  "panel.choice.unknown": "Not known",
  "panel.choice.schedule": "Schedule",
  "panel.choice.schedule.open": "Open “{name}”",
  "panel.choice.override_end": "A change ends",
  "panel.choice.override_end.next_change": "At the next change",
  "panel.choice.override_end.timer": "After a set time",
  "panel.choice.override_end.manual": "When cancelled",
  "panel.choice.child_lock": "Child lock",
  "panel.choice.child_lock.default": "Default",
  "panel.choice.child_lock.default.schedule": "As the schedule says ({policy})",
  "panel.choice.child_lock.default.house": "As the house says ({policy})",
  "panel.choice.child_lock.off": "Off",
  "panel.choice.child_lock.always": "Always",
  "panel.choice.child_lock.when_away": "When away",
  "panel.choice.child_lock.opens":
    "Opens by itself after 10 minutes in which the house cannot see whether anyone is home, because Home Assistant is gone or no tracker reports. Locks again when a tracker reports and the house is still away.",
  "panel.choice.house_child_lock": "Child lock, whole house",
  "panel.choice.house_manual_change": "Change while away",
  "panel.choice.manual_change.resume_heating": "Heats until its end",
  "panel.choice.manual_change.ignore": "Is put back",
  "panel.choice.season_off_action": "Out of season",
  "panel.choice.action.frost_heat": "Frost heat",
  "panel.choice.action.off": "Valves off",
  "panel.choice.season_manual_change": "Change out of season",
  "panel.choice.window_enabled": "Open windows turn heating down",
  "panel.choice.window_temperature": "Also detect a falling temperature",
  "panel.choice.window_action": "While open",
  "panel.choice.window_end": "A temperature drop ends",
  "panel.choice.window_end.fixed": "After a set time",
  "panel.choice.window_end.stopped_falling": "When it stops falling",
  "panel.choice.window_limit": "Limit",
  "panel.choice.window_limit.none": "No limit",
  "panel.choice.window_manual_change": "Change while open",
  "panel.setup.title": "Room setup",
  "panel.setup.limits": "Limits of a change",
  "panel.setup.longest": "Longest change",
  "panel.setup.hours": "{n} h",
  "panel.setup.no_limit": "No limit",
  "panel.setup.house_modes": "Follows house mode",
  "panel.setup.house_modes.follow": "As the schedule says",
  "panel.setup.house_modes.ignore": "Never (keeps its week)",
  "panel.sensors.weight_label": "Weight",
  "panel.sensors.weight_of": "Weight, {name}",
  "panel.sensors.remove": "Remove {name}",
  "panel.sensors.add": "Add sensor",
  "panel.sensors.label_hint": "or put the label heatmaster_temp_sensor on it in Home Assistant",
  "panel.contacts.role_of": "Role, {name}",
  "panel.contacts.remove": "Remove {name}",
  "panel.contacts.add": "Add contact",
  "panel.setup.lowest": "Lowest",
  "panel.setup.highest": "Highest",
  "panel.setup.to": "to",
  "panel.setup.longest.house": "House value ({value})",
  "panel.setup.heat_network": "Heat network",
  "panel.setup.heat_network.default": "House default",
  "panel.setup.heat_request": "Its call for heat",
  "panel.setup.heat_request.count": "Counts",
  "panel.setup.heat_request.ignore": "Is only shown",
  "panel.setup.presets": "Own presets",
  "panel.setup.presets_hint": "An empty preset takes the house value.",
  "panel.setup.unsaved": "Changes are not saved",
  "panel.setup.unsaved_in": "Changes are not saved: {parts}",
  "panel.setup.refused": "Not saved. The room setup shows why.",
  // After error.admin_only.role_unchecked, in a form.
  "panel.setup.role_unchecked": "Your changes stay on this page: save them again then.",
  "panel.setup.new": "not saved",
  "panel.setup.leave_question":
    "Leave this room without saving? Your changes to its setup are lost.",
  "panel.setup.save": "Save",
  "panel.setup.discard": "Discard",
  "panel.setup.discard_question": "Discard the changes in this form? They cannot be brought back.",
  "panel.setup.discard_unanswered":
    "Discard the changes in this form? An earlier save may still go through.",
  "panel.setup.saved": "Saved · revision {revision}",
  "panel.setup.changed_same":
    "Someone else changed the same settings while you edited. The form still shows yours: choose what to keep.",
  "panel.setup.changes_added":
    "Someone else changed other settings while you edited. Their changes were added to the form.",
  "panel.setup.others_added": "Their other changes were added to the form.",
  "panel.followed.week": "The default week, which your choice follows, has changed meanwhile.",
  "panel.followed.season": "{what} follows the default week now.",
  "panel.followed.season_left": "{what} no longer follows the default week.",
  "panel.followed.house":
    "The house's value that your choice follows has changed meanwhile: {what}. The form shows the new one.",
  "panel.setup.save_again": "Not in the configuration so far. Check the form, then save again.",
  "panel.setup.not_yet": "Not in the configuration so far",
  "panel.setup.unanswered": "No answer. What you saved last may already be in force.",
  "panel.setup.maybe_saved":
    "What you saved last may already be in force: this is checked as soon as Heatmaster answers.",
  "panel.setup.not_saved": "The configuration does not have your changes so far.",
  "panel.setup.not_there":
    "The configuration does not have your changes: they were not saved, or someone else has changed them since.",
  "panel.setup.earlier_saved":
    "The changes you saved before are in the configuration. The newer ones in the form are not saved yet.",
  "panel.setup.partly_saved":
    "The configuration has only a part of what you saved last. Someone else may have changed the rest.",
  "panel.setup.discarded.unanswered":
    "The changes you discarded may already be in force: this is checked as soon as Heatmaster answers.",
  "panel.setup.discarded.saved":
    "The changes you discarded had already been saved, so they apply. Your next save keeps them, except where the form shows something else.",
  "panel.setup.discarded.partly_saved":
    "The configuration has a part of the changes you discarded, so that part applies. Your next save keeps it, except where the form shows something else.",
  "panel.setup.discarded.not_saved": "The configuration does not have the changes you discarded.",
  "panel.setup.leave_unanswered":
    "Leave now? An earlier save may still go through. What is not saved will be lost.",
  "panel.setup.limits_range": "{min} to {max}",
  "panel.setup.preset_house": "as in the house",
  "panel.conflict.mine": "Also changed by someone else: {what}. The form still shows yours.",
  "panel.conflict.theirs": "Theirs: {value}",
  "panel.conflict.empty": "the list is empty",
  "panel.conflict.use_theirs": "Use theirs",
  "panel.conflict.keep_mine": "Keep mine",
  "panel.conflict.choose":
    "Someone else changed the same setting. Choose which value to keep, then save.",
  "panel.setup.add_valve": "Add valve",
  "panel.setup.resync": "Resync valves",
  "panel.picker.sensor_title": "Add a temperature sensor to {name}",
  "panel.picker.contact_title": "Add a window or door to {name}",
  "panel.picker.search": "Search",
  "panel.picker.loading": "Loading…",
  "panel.picker.empty": "No entity fits.",
  "panel.picker.link_down":
    "The Home Assistant link is down, so its entities cannot be listed. Try again when it is back.",
  "panel.picker.close": "Close",
  "panel.add.close": "Close",
  "panel.add.valve": "Valve · not in any room",
  "panel.add.no_valves": "Every valve is in a room.",
  "panel.add_room.title": "Add room",
  "panel.add_room.area": "Home Assistant area",
  "panel.add_room.new_area": "Create a new area…",
  "panel.add_room.are_rooms": "Already a room",
  "panel.add_room.are_ignored": "Label heatmaster_ignore",
  "panel.add_room.ignored_note":
    "Heatmaster leaves areas with the label heatmaster_ignore alone. Remove the label from an area in Home Assistant: if it holds valves, it becomes a room by itself; otherwise you can pick it here.",
  "panel.add_room.name": "Name",
  "panel.add_room.hint_new": "Creates the area and moves the valve into it.",
  "panel.add_room.hint_area": "Moves the valve into the area.",
  "panel.add_room.add": "Add room",
  "panel.add_room.link_down":
    "The Home Assistant link is down, so rooms cannot be added. Try again when it is back.",
  "panel.add_room.area_exists":
    "Home Assistant has an area with this name already. It is picked above now: press Add room again to move the valve into it.",
  "panel.add_room.name_refused":
    "Home Assistant did not take this name: an area may have it already. Pick that area above if you can, or type another name.",
  "panel.add_valve.title": "Add a valve to {name}",
  "panel.add_valve.hint": "Moves the valve into the room's area.",
  "panel.add_valve.add": "Add valve",
  "panel.weekday.mon": "Mon",
  "panel.weekday.tue": "Tue",
  "panel.weekday.wed": "Wed",
  "panel.weekday.thu": "Thu",
  "panel.weekday.fri": "Fri",
  "panel.weekday.sat": "Sat",
  "panel.weekday.sun": "Sun",
  "panel.days.every": "Every day",
  "panel.slot.name": "{days}, {from}–{to}, {value}",
  "panel.slot.custom": "Custom {value}",
  "panel.slot.selected": "Selected slot: {slot}",
  "panel.slot.previous": "Previous slot",
  "panel.slot.next": "Next slot",
  "panel.slot.from": "From",
  "panel.slot.to": "to",
  "panel.slot.preset": "Preset",
  "panel.slot.edit_advanced": "Edit in Advanced",
  "panel.slot.delete": "Delete slot",
  "panel.slot.add": "Add slot",
  "panel.slot.add.full": "Set points in a day: {n} at most.",
  "panel.slot.add.short": "This slot is too short to split.",
  "panel.slot.not_time": "Type a time such as 06:30.",
  "panel.slot.out_of_order": "Type a time from {min} to {max}, so that the slots stay in order.",
  "panel.point.days": "Days",
  "panel.point.days_hint": "To split days or copy a day, choose Presets above.",
  "panel.point.count": "Points: {n} of {max}",
  "panel.point.time": "Time",
  "panel.point.degrees": "°C",
  "panel.point.snap": "Snap",
  "panel.point.snap.free": "Free",
  "panel.point.field": "{name}, point {n}",
  "panel.point.delete": "Delete point {n}",
  "panel.point.not_degrees": "Type a temperature from 4 to 35 in steps of 0.5, such as 20.5.",
  "panel.point.out_of_order": "Type a time from {min} to {max}, so that the points stay in order.",
  "panel.point.add": "Add point",
  "panel.point.add.short": "There is no room for a point after the selected one.",
  "panel.plot.point": "Point {n} of {m}, {days}",
  "panel.plot.place": "{time}, {value}",
  "panel.plot.taken": "There is already a point at {time}.",
  "panel.plot.unknown": "The preset temperatures are not known, so the curve cannot be drawn.",
  "panel.plot.caption":
    "The valve switches at each point and holds that temperature until the next one. The curve is only a drawing.",
  "panel.plot.hint":
    "Drag a point to move it; on a touch screen, tap it first. Tap free space to add one. The 00:00 point keeps its time and cannot be deleted.",
  "panel.days.split": "Split days…",
  "panel.days.split.title": "Split days off {days}",
  "panel.days.split.do": "Split off",
  "panel.days.copy": "Copy a day…",
  "panel.days.copy.title": "Copy {days} to other days",
  "panel.days.copy.hint": "The chosen days take these slots in place of their own.",
  "panel.days.copy.do": "Copy",
  "panel.seasons.strip": "Seasons across the year",
  "panel.seasons.today": "Today: {date}",
  "panel.seasons.hint":
    "Drag an edge to move its date, or use the arrow keys on it; on a touch screen, tap it first. Every date can also be set below.",
  "panel.seasons.edge": "Start of {season}, after {before}",
  "panel.seasons.edge.only": "Start of {season}, which lasts all year",
  "panel.seasons.start": "{season} from {date}",
  "panel.seasons.season": "Season",
  "panel.seasons.day": "Day",
  "panel.seasons.month": "Month",
  "panel.seasons.no_day": "This month has no such day. Type a day from 1 to {last}.",
  "panel.seasons.leap_day":
    "No season can start on 29 February, as most years do not have it. Type a day from 1 to {last}.",
  "panel.seasons.out_of_order":
    "Choose a date from {min} to {max}, so that the seasons stay in order.",
  "panel.seasons.remove": "Remove the change of season on {date}",
  "panel.seasons.remove.last": "The only date cannot be removed.",
  "panel.seasons.add": "Add a change date",
  "panel.seasons.add.full": "Season dates: {n} at most.",
  "panel.seasons.group.rule": "Autumn and spring rule",
  "panel.seasons.group.presence": "Who counts as home",
  "panel.seasons.group.zones": "Zones and silent trackers",
  "panel.seasons.advanced_holds":
    "Here is what rooms do out of season, when no heating is allowed.",
  "panel.seasons.forced_default":
    "The choice above starts with this each time a mode is picked. A mode that is set already keeps its own.",
  "panel.seasons.unread": "The settings of this page cannot be read now, so they are not shown.",
  "panel.force.now_dates": "It is {season} now, by its dates. Next comes {next} on {date}.",
  "panel.force.now_always": "It is {season} now, by its dates. No other season has a date.",
  "panel.force.now_forced":
    "{season} is set by hand until {date}. From that day the dates decide again. Choose Auto to end it sooner.",
  "panel.force.now_forced_open": "{season} is set by hand. Choose Auto to end it.",
  "panel.force.unknown": "The season is not known now.",
  "panel.force.date_year": "{date} {year}",
  "panel.force.hint": "Choose a season for the whole house, then save it.",
  "panel.force.hint_season":
    "Save sets {season} for the whole house now. It lasts until {date}; from that day the dates decide again.",
  "panel.force.hint_season_open":
    "Save sets {season} for the whole house now. It lasts until the next season date; from that day the dates decide again.",
  "panel.force.hint_auto": "Save lets the dates decide the season again now.",
  "panel.force.off_house":
    "In {season} the heating is off in the whole house, at least until {date}.",
  "panel.force.off_house_open":
    "In {season} the heating is off in the whole house, at least until the next season date.",
  "panel.force.off_rooms":
    "In {season} the heating is off in {n} of {total} rooms, at least until {date}.",
  "panel.force.off_rooms_open":
    "In {season} the heating is off in {n} of {total} rooms, at least until the next season date.",
  "panel.force.off_warm":
    "It is warm outside, so in {season} the heating is off until it gets colder.",
  "panel.force.off_changes":
    "A room that its own change heats now stays heated until that change ends.",
  "panel.force.outdoors_average": "Outdoors it was {celsius} on average over the last {window}.",
  "panel.force.outdoors_min": "The lowest outdoors over the last {window} was {celsius}.",
  "panel.force.ask": "Save it anyway?",
  "panel.force.save": "Save season",
  "panel.outdoor.now": "Right now",
  "panel.outdoor.average":
    "This is the average outdoors over the last {window}. The lowest was {lowest}. Samples: {n}.",
  "panel.outdoor.min": "This is the lowest outdoors over the last {window}. Samples: {n}.",
  "panel.outdoor.unknown": "What the rule says now is not known.",
  "panel.outdoor.season_dates": "It has been {season} since {since}.",
  "panel.outdoor.season_forced": "{season} has been set by hand since {since}.",
  "panel.outdoor.season_always": "By the dates it is {season} all year.",
  "panel.outdoor.winter":
    "Heating is therefore allowed. The outdoor temperature counts only in Autumn/Spring.",
  "panel.outdoor.summer":
    "Heating is therefore off, except on schedules that heat in Summer. The outdoor temperature counts only in Autumn/Spring.",
  "panel.outdoor.cold": "The rule has allowed heating since {since}, as it is cold enough outside.",
  "panel.outdoor.warm": "The rule has kept heating off since {since}, as it is warm outside.",
  "panel.outdoor.allowed": "The rule has allowed heating since {since}.",
  "panel.outdoor.off": "The rule has kept heating off since {since}.",
  "panel.outdoor.cold_now": "It is cold enough outside, so the rule allows heating now.",
  "panel.outdoor.warm_now": "It is warm outside, so the rule keeps heating off now.",
  "panel.outdoor.allowed_now": "The rule allows heating now.",
  "panel.outdoor.off_now": "The rule keeps heating off now.",
  "panel.outdoor.follows": "Heating is allowed.",
  "panel.outdoor.no_source": "No outdoor source is chosen, so heating follows the season alone.",
  "panel.outdoor.untracked":
    "The saved state of the rule cannot be read, so heating follows the season alone.",
  "panel.outdoor.source": "Source: {name}.",
  "panel.outdoor.missing": "Home Assistant has no such entity, or it has no temperature.",
  "panel.outdoor.unavailable": "It gives no value now.",
  "panel.outdoor.link_down": "The Home Assistant link is down, so no new value comes.",
  "panel.outdoor.nothing": "It has given no value over the last {window}.",
  "panel.outdoor.still_counts": "The values already received still count.",
  "panel.outdoor.rule_wait":
    "Until the source has been watched for {window}, the last verdict stays.",
  "panel.outdoor.rule_on": "After that, heating is allowed.",
  "panel.outdoor.rule_off": "After that, heating is off.",
  "panel.outdoor.rule_keep": "While there is no outdoor data, the last verdict stays.",
  "panel.outdoor.kept_on":
    "While there is no outdoor data, heating stays allowed, as the saved setting says.",
  "panel.outdoor.kept_off":
    "While there is no outdoor data, heating stays off, as the saved setting says.",
  "panel.outdoor.between": "Between the two temperatures heating stays as it was.",
  "panel.presence.status.home": "At home.",
  "panel.presence.status.near": "Near home.",
  "panel.presence.status.away": "Not home.",
  "panel.presence.status.not_reporting": "Does not report.",
  "panel.presence.status.missing": "Not in Home Assistant.",
  "panel.presence.counts.home": "Counts as home now.",
  "panel.presence.counts.away": "Counts as away now.",
  "panel.presence.counts.nothing": "Does not count now.",
  "panel.presence.unsaved": "Not counted until you save.",
  "panel.presence.no_trackers":
    "Without a tracker the house always counts as occupied, so Away never starts by itself.",
  "panel.presence.untracked":
    "Someone at home without a tracked phone counts as away: once all tracked phones are away, the house goes to Away.",
  "panel.presence.untracked_away": "The temperature in Away is {away}.",
  "panel.presence.untracked_vacation":
    "After {hours} of Away, Vacation starts; the temperature in Vacation is {vacation}.",
  "panel.presence.untracked_differ": "A schedule or a room can have a setting of its own.",
  "panel.presence.untracked_keep":
    "To prevent this, turn on an entity that keeps the house occupied: while it is on, Away does not start by itself.",
  "panel.presence.untracked_choose":
    "To prevent this, an entity has to be chosen under “Entities that keep the house occupied”: while it is on, Away does not start by itself.",
  "panel.presence.none_counts":
    "No tracker counts now. The house keeps what it last knew for 10 minutes; after that it counts as occupied.",
  "panel.presence.link_down":
    "The Home Assistant link is down, so no tracker counts. The house keeps what it last knew for 10 minutes; after that it counts as occupied.",
  "panel.presence.keep_home":
    "While one of these is on, the house counts as occupied, even if nobody is home.",
  "panel.presence.keep_home.on": "On now: it keeps the house occupied.",
  "panel.presence.keep_home.off": "Off now.",
  "panel.presence.keep_home.unknown": "Not known now.",
  "panel.presence.zones_untracked": "No tracker is set, so nothing here has an effect.",
  "panel.presence.home_zones":
    "Being in one of these zones counts as home. Home Assistant's own Home zone always does.",
  "panel.presence.missing": "Not in Home Assistant, so it does not count.",
  "panel.presence.near_zone_missing":
    "Not in Home Assistant. No near-home zone works until it is back or removed here.",
  "panel.presence.near_zone_missing.family":
    "Not in Home Assistant. No near-home zone works until it is back or an admin removes it.",
  "panel.presence.entry":
    "When nobody is home and someone comes into one of these zones from farther away, the rooms are heated as usual for a while.",
  "panel.presence.entry_date":
    "This interrupts Away and a vacation that began by itself, but not a vacation planned by hand.",
  "panel.presence.entry_any": "This interrupts Away and any vacation.",
  "panel.presence.entry_forced":
    "A mode set by hand is interrupted only if it was set in an empty house to last until someone comes.",
  "panel.presence.silent_ignore": "It is left out at once, and the other trackers decide.",
  "panel.presence.silent_kept": "What it last reported counts for 10 more minutes.",
  "panel.presence.silent_all":
    "When no tracker reports at all, the house counts as occupied after 10 minutes.",
  "panel.vacation.no_trackers":
    "No tracker is set, so nobody's arrival can be seen: a planned vacation ends at its date.",
  "panel.vacation.calendar_arrival":
    "A vacation from the calendar stops when someone comes home, whatever is chosen here.",
  "panel.vacation.calendar_missing": "Not in Home Assistant, so it plans no vacation.",
  "panel.vacation.calendar_link_down":
    "The Home Assistant link is down, so the calendar cannot be read now.",
  "panel.vacation.calendar_unread":
    "There is no current reading of the calendar, so its events are not known.",
  "panel.vacation.calendar_unavailable":
    "The calendar is unavailable in Home Assistant now, so its events cannot be read.",
  "panel.vacation.calendar_unsaved": "The calendar is read with these settings once you save.",
  "panel.vacation.calendar_found": "Found: “{title}”, {from} – {until}.",
  "panel.vacation.calendar_kept":
    "This is from an earlier reading and still counts; the calendar gives nothing new now.",
  "panel.vacation.calendar_none":
    "No event of the next 14 days that counts has “{match}” in its title.",
  "panel.vacation.calendar_reads": "The calendar is read every 30 minutes.",
  "panel.vacation.event_word": "Vacation",
  "panel.vacation.opt_out":
    "Each schedule says what its rooms do in Away and Vacation; a room can opt out on its page.",
  "panel.vacation.opt_out.family":
    "Each schedule says what its rooms do in Away and Vacation; an admin can leave a room out.",
  "panel.decimal_point": ".",
  "panel.setting.season_dates": "Season dates",
  "panel.setting.outdoor.source": "Outdoor source",
  "panel.setting.outdoor.thresholds": "Outdoor thresholds",
  "panel.setting.outdoor.below": "Allow heating below",
  "panel.setting.outdoor.above": "Turn off again above",
  "panel.setting.outdoor.window": "Outdoor temperature taken over the last",
  "panel.setting.outdoor.method": "Outdoor temperature measured as",
  "panel.setting.outdoor.fallback": "With no outdoor data",
  "panel.setting.season_off.target": "Temperature out of season",
  "panel.setting.presence.trackers": "Trackers",
  "panel.setting.presence.home_zones": "Home zones",
  "panel.setting.presence.near_zones": "Near-home zones",
  "panel.setting.presence.keep_home": "Entities that keep the house occupied",
  "panel.setting.presence.unreporting": "A tracker that stops reporting",
  "panel.setting.away.delay": "Away starts when the house is empty for",
  "panel.setting.away.quiet_hours": "Away never starts between",
  "panel.setting.away.target": "Temperature in Away",
  "panel.setting.away.notify": "Notify when Away starts by itself",
  "panel.setting.away.end_delay": "After an arrival, Away goes on for",
  "panel.setting.vacation.after_away": "Vacation starts after Away for",
  "panel.setting.vacation.target": "Temperature in Vacation",
  "panel.setting.vacation.end": "A planned vacation ends",
  "panel.setting.vacation.calendar": "Vacation calendar",
  "panel.setting.vacation.calendar_match": "Events whose title has",
  "panel.setting.forced_until": "By default, a mode set by hand lasts",
  "panel.setting.override_duration": "Set time of a change",
  "panel.setting.window.target": "Temperature while a window is open",
  "panel.setting.window.open_after": "A window counts as open after",
  "panel.setting.window.close_after": "A window counts as closed after",
  "panel.setting.window.contact_unavailable":
    "A contact that stops reporting counts as closed after",
  "panel.setting.window.drop": "A drop that counts as an open window",
  "panel.setting.window.within": "The drop happens within",
  "panel.setting.window.fixed": "Set time after a drop",
  "panel.setting.window.still": "It stopped falling after no drop for",
  "panel.setting.window.rejoin": "A new drop counts as the same opening within",
  "panel.setting.window.after_limit": "After the limit",
  "panel.setting.window.notify": "Notify when the limit is reached",
  "panel.setting.window.valve_detection": "The valves' own window detection",
  "panel.setting.notifications.enabled": "Notify about problems",
  "panel.setting.notifications.delay": "Notify after a problem lasts",
  "panel.setting.notifications.push": "Push critical problems to",
  "panel.setting.frost_floor": "Frost floor",
  "panel.setting.language": "Language of names and notices in Home Assistant",
  "panel.setting.timezone": "Time zone",
  "panel.setting.external_write_interval": "The room temperature is sent to a valve at most every",
  "panel.setting.sensor_stale": "A sensor counts as silent after",
  "panel.setting.heat_demand": "A room calls for heat when below its target by",
  "panel.setting.running_debounce": "A valve counts as heating after",
  "panel.tabs.seasons": "Seasons and modes",
  "panel.settings.title": "House settings",
  "panel.settings.admins_only": "Only an admin can open the house settings.",
  "panel.settings.leave_question":
    "Leave this page without saving? Your changes to the settings are lost.",
  "panel.settings.refused": "Not saved. The page shows why.",
  "panel.settings.refused_in": "Not saved. The page shows why beside: {settings}.",
  "panel.settings.refused_in_others":
    "Not saved. The page shows why beside: {settings} and others.",
  "panel.settings.refused_in_below":
    "Not saved. The page shows why beside: {settings}. There is another reason at the bottom of the page.",
  "panel.settings.refused_in_others_below":
    "Not saved. The page shows why beside: {settings} and others. There is another reason at the bottom of the page.",
  "panel.settings.group.presets": "Presets",
  "panel.settings.group.changes": "Changes by hand",
  "panel.settings.group.windows": "Windows (house defaults)",
  "panel.settings.group.notifications": "Notifications",
  "panel.settings.group.house": "House",
  "panel.settings.group.advanced": "Advanced",
  "panel.settings.presets_follow":
    "When you save, the schedules and rooms that use a changed preset follow it. Rooms with their own temperature for it do not.",
  "panel.settings.windows_off":
    "Only rooms that watch their windows themselves use the values here. The valves' own window detection applies in any case.",
  "panel.settings.windows_off_advanced":
    "Only rooms that watch their windows themselves use the window settings here.",
  "panel.settings.set_time_rooms": "Rooms whose changes end after a set time use this.",
  "panel.settings.notified":
    "A critical problem is shown in Home Assistant and pushed. An error is only shown there, a warning only in this panel.",
  "panel.settings.language_names":
    "When you save, names in Home Assistant change to this language. Entity ids stay as they are.",
  "panel.settings.timezone_missing": "Choose a time zone here: Home Assistant has not given one.",
  "panel.settings.timezone_now": "The time zone in force is {zone}.",
  "panel.settings.timezone_until_saved": "Until you save, the time zone in force is {zone}.",
  "panel.dry_run.is_on": "On: Heatmaster writes nothing to the valves and switches no heat source.",
  "panel.dry_run.is_off":
    "Off. When it is on, Heatmaster writes nothing to the valves and switches no heat source.",
  "panel.settings.advanced_holds":
    "This is about silent sensors and contacts, calls for heat, and windows noticed by a falling temperature.",
  "panel.settings.advanced_waits":
    "A setting in here was refused or waits for your answer. Open Advanced to see it.",
  "panel.settings.heat_source": "The heat source's settings are on the Classic page for now.",
  "panel.push.add": "Add service",
  "panel.push.again": "Try again",
  "panel.push.missing": "Home Assistant does not have this service now.",
  "panel.push.none_left": "Home Assistant has no other service to add.",
  "panel.push.link_down": "The Home Assistant link is down, so no service can be added.",
  "panel.push.unavailable": "Home Assistant's services cannot be listed, so none can be added.",
  "panel.unit.seconds": "s",
  "panel.unit.minutes": "min",
  "panel.unit.hours": "h",
  "panel.unit.celsius": "°C",
  "panel.value.on": "On",
  "panel.value.off": "Off",
  "panel.value.none": "None",
  "panel.value.times": "{from} to {to}",
  "panel.value.thresholds": "Allow heating below {below}, turn off again above {above}",
  "panel.rows.choose": "Choose…",
  "panel.rows.temperature": "A temperature…",
  "panel.rows.quiet_hours": "Quiet hours",
  "panel.rows.quiet_hours.from": "Start of the quiet hours",
  "panel.rows.quiet_hours.to": "End of the quiet hours",
  "panel.rows.quiet_hours.none": "No quiet hours",
  "panel.rows.add.tracker": "Add tracker",
  "panel.rows.add.home_zone": "Add home zone",
  "panel.rows.add.near_zone": "Add near-home zone",
  "panel.rows.add.keep_home": "Add entity",
  "panel.option.outdoor.method.average": "Average",
  "panel.option.outdoor.method.min": "Lowest",
  "panel.option.outdoor.fallback.on": "Allow heating",
  "panel.option.outdoor.fallback.off": "No heating",
  "panel.option.outdoor.fallback.keep": "Keep the last verdict",
  "panel.option.outdoor.source.none": "No outdoor source",
  "panel.option.presence.unreporting.ignore": "Is left out",
  "panel.option.presence.unreporting.home": "Counts as home",
  "panel.option.presence.unreporting.away": "Counts as away",
  "panel.option.vacation.end.date": "On its end date",
  "panel.option.vacation.end.arrival": "When someone arrives",
  "panel.option.vacation.end.either": "By date, or when someone arrives",
  "panel.option.vacation.after_away.none": "Never by itself",
  "panel.option.vacation.calendar.none": "No calendar",
  "panel.option.forced_until.change": "Until someone comes or all leave",
  "panel.option.forced_until.cleared": "Until it is set back to Auto",
  "panel.option.window.after_limit.heat": "Heat again",
  "panel.option.window.after_limit.stay": "Stay down until it is closed",
  "panel.option.window.valve_detection.off_when_watched": "Off where Heatmaster watches",
  "panel.option.window.valve_detection.always_off": "Always off",
  "panel.option.window.valve_detection.leave": "Leave as is",
  "panel.option.language.en": "English",
  "panel.option.language.ru": "Russian",
  "panel.option.timezone.none": "From Home Assistant",
  "panel.schedule.view.presets": "Presets",
  "panel.schedule.view.advanced": "Advanced",
  "panel.schedule.summary.points": "Points a day: {n}",
  "panel.schedule.summary.own_week": "own {season} week",
  "panel.schedule.summary.season_off": "off in {season}",
  "panel.schedule.summary.heats_in_summer": "heats in Summer",
  "panel.schedule.summary.ignores": "ignores {mode}",
  "panel.schedule.summary.house_mode": "{mode}: {value}",
  "panel.schedule.summary.child_lock.off": "child lock off",
  "panel.schedule.summary.child_lock.always": "child lock always",
  "panel.schedule.summary.child_lock.when_away": "child lock when away",
  "panel.schedule.view": "Editor",
  "panel.schedule.week_for": "Week for",
  "panel.schedule.week_for.default": "Default",
  "panel.schedule.week_for.now": "now",
  "panel.schedule.in_season": "In {season}",
  "panel.schedule.season.week": "Its own week",
  "panel.schedule.season.default": "The default week",
  "panel.schedule.season.off": "Heating off",
  "panel.schedule.copy_default": "Copy from the default week",
  "panel.schedule.copy_question": "Replace what is drawn for {season} with the default week?",
  "panel.schedule.shows_default":
    "This is the default week. To change it for every season that uses it, choose Default above.",
  "panel.schedule.summer_heats":
    "Rooms on this schedule will also heat in Summer, and call for heat.",
  "panel.schedule.year": "This schedule across the year",
  "panel.schedule.year.when_cold": "only when it is cold outside",
  "panel.schedule.own_presets": "{room} has its own presets: {presets}",
  "panel.schedule.now.own_week": "The {season} week applies now",
  "panel.schedule.now.default_week": "The default week applies now ({season})",
  "panel.schedule.now.hold": "No week applies now: {hold}",
  "panel.schedule.hold.season_off": "heating off in {season}",
  "panel.schedule.hold.warm": "heating off, warm outside",
  "panel.schedule.part.name": "Name",
  "panel.schedule.part.week": "Default week",
  "panel.schedule.save": "Save and sync",
  "panel.schedule.refused": "Not saved. The page shows why.",
  "panel.schedule.held": "Nothing to save.",
  "panel.schedule.held.hidden_week":
    "The week you drew is kept until you leave this page or press Discard.",
  "panel.schedule.held.equal_days": "Days that are equal are joined again when saved.",
  "panel.schedule.house_mode.follow": "follow the house",
  "panel.schedule.house_mode.ignore": "keep the week",
  "panel.schedule.child_lock.house": "the house's value",
  "panel.schedule.house.title": "Away, Vacation and child lock",
  "panel.schedule.house.in": "In {mode}",
  "panel.schedule.house.follow": "Follow the house",
  "panel.schedule.house.ignore": "Keep the week",
  "panel.schedule.house.celsius": "A temperature…",
  "panel.schedule.house.degrees": "Temperature in {mode}",
  "panel.schedule.house.needed": "A temperature is needed.",
  "panel.schedule.house.lock": "As the house says",
  "panel.schedule.house.ignoring":
    "These rooms keep their week in Away and Vacation, as set on their room page: {rooms}",
  "panel.schedule.leave_question":
    "Leave this schedule without saving? Your changes to it are lost.",
  "panel.schedule.gone": "This schedule was deleted elsewhere.",

  unknown: "—",

  "header.links": "Links",
  "header.up": "up",
  "header.down": "down",
  "header.status.connecting": "Connecting to Heatmaster…",
  "header.status.live": "Connected to Heatmaster",
  "header.status.lost": "The connection to Heatmaster is lost. Trying again…",
  "header.held": "Dry run mode is on: nothing is written to the valves",
  "header.not_held": "Heatmaster is writing to valves",
  "header.stop": "Turn on dry run",
  "header.release": "Turn off dry run",
  "header.release_question":
    "Turn off dry run mode? Heatmaster will write to the valves again, and can change their settings.",
  "header.revision": "Configuration revision {revision}",
  "header.diagnostics": "Diagnostics",
  "header.language": "Language",
  "header.language_en": "English",
  "header.language_ru": "Русский",

  "link.z2m": "Zigbee2MQTT",
  "link.ha": "Home Assistant",

  "reason.mqtt_unavailable": "the MQTT broker cannot be reached",
  "reason.mqtt_auth_failed": "the MQTT broker refused the login",
  "reason.bridge_unknown": "Zigbee2MQTT has not announced itself",
  "reason.version_unsupported": "this Zigbee2MQTT version is not supported",
  "reason.last_seen_disabled": "the last_seen option of Zigbee2MQTT is off",
  "reason.another_instance": "another Heatmaster is running",

  "store.config": "the configuration",
  "store.ledger": "the saved original valve settings",
  "store.copy": "the readable copy of the saved original settings",
  "store.state": "the saved room states",

  "group.schedule": "schedule",
  "group.active_group": "active schedule group",
  "group.sensor_source": "temperature sensor source",
  "group.frost_protection": "frost protection temperature",
  "group.thermostat": "mode and target temperature",
  "group.open_window": "open window detection",
  "group.child_lock": "child lock",

  "rooms.title": "Rooms",
  "rooms.none": "No Home Assistant area holds a valve yet, so there are no rooms.",
  "rooms.unknown": "Rooms come from Home Assistant's areas, so they are not known without it.",
  "room.schedule": "Schedule: {name}",
  "room.state.schedule": "Following the schedule",
  "room.state.override": "Set to {target} until {end}",
  "room.state.off": "Off until {end}",
  "room.window.open": "Window open since {since}",
  "room.window.open_contacts": "Window open since {since} ({contacts})",
  "room.window.open_temperature": "Window: temperature falling since {since}",
  "room.window.heat": "Window open, heating resumed after {limit}",
  "room.window.stay": "Window open, freeze protection kept after {limit}",
  "room.window.heat_bare": "Window open, heating resumed after the time limit",
  "room.window.stay_bare": "Window open, freeze protection kept after the time limit",
  "room.window.suspended": "Window open, heating on by request",
  "room.window.dropped": "Window open: the change at the valve was dropped",
  "room.window.note.knob_does_nothing":
    "The valves are off for the window, and a TRVZB's knob does nothing while it is off",
  "room.window.note.command_waits":
    "The room's change is kept, and its valves stay in open-window mode until the window closes",
  "season.winter": "Winter",
  "season.autumn_spring": "Autumn/Spring",
  "season.summer": "Summer",
  "header.season.forced": "{season} (set by hand until {until})",
  "header.season.forced_open": "{season} (set by hand)",
  "header.season.allowed": "heating allowed",
  "header.season.off": "heating off",
  "header.season.warm": "warm outside: heating off since {since}",
  "header.season.outdoor": "outdoor {value} ({method})",
  "header.season.method.average": "{window} average",
  "header.season.method.min": "{window} minimum",
  "header.season.no_source": "no outdoor source",
  "header.season.no_data": "no outdoor data",
  "room.season.warm": "Warm outside",
  "room.season.held": "{prefix}: heating off",
  "room.season.resumed": "{prefix}: heating on by request",
  "room.season.ignored": "{prefix}: heating off, the change was dropped",
  "house.mode.home": "Home",
  "house.mode.away": "Away",
  "house.mode.vacation": "Vacation",
  "house.header.home": "Home · {n} home",
  "house.header.since": "{mode} since {since}",
  "house.header.planned": "Vacation until {until}",
  "house.header.planned_arrival": "Vacation until someone comes home",
  "house.header.why": "{line} ({why})",
  "house.reason.untracked": "no trackers set",
  "house.reason.presence": "by presence",
  "house.reason.keep_home": "kept home",
  "house.reason.link_lost": "Home Assistant link lost",
  "house.reason.no_report": "no tracker reports",
  "house.reason.forced": "set by hand",
  "house.reason.planned": "planned",
  "house.reason.after_away": "after a long absence",
  "house.reason.near_home": "near home",
  "house.vacation.title": "Vacation",
  "heat.title": "Heat sources",
  "heat.house": "House",
  "heat.on": "Heat is wanted",
  "heat.off": "No heat wanted",
  "heat.since": "since {time}",
  "heat.rooms": "Calling rooms",
  "heat.stale": "No fresh readings from its rooms",
  "heat.reason.demand": "Rooms are calling for heat",
  "heat.reason.frost_floor": "A room is below the frost floor",
  "heat.reason.fail_safe": "Fail-safe: no recent data, heat kept on",
  "heat.reason.on_delay": "Waiting before switching on",
  "heat.reason.min_on": "Kept on for the minimum on time",
  "heat.reason.min_off": "Kept off for the minimum off time",
  "heat.reason.max_on": "On for too long, paused",
  "heat.reason.idle": "No room is calling",
  "heat.reason.start_hold": "Keeping the saved state after a start",
  "heat.entity": "Output",
  "heat.entity_state.on": "on",
  "heat.entity_state.off": "off",
  "heat.entity_state.unavailable": "unavailable",
  "heat.entity_state.missing": "missing",
  "heat.no_outputs": "No outputs: the demand is shown only",
  "heat.armed": "Armed: Heatmaster switches the outputs",
  "heat.not_armed": "Not armed: the outputs are not switched",
  "heat.arm": "Arm",
  "heat.disarm": "Disarm",
  "heat.disarm_note": "Disarming leaves the outputs as they are",
  "heat.arm_question":
    "Arm {name}? Heatmaster will switch its outputs from now on, and its outputs cannot be changed until you disarm.",
  "heat.disarm_question":
    "Disarm {name}? Heatmaster stops switching its outputs and leaves them as they are now:\n{outputs}",
  "house.vacation.from": "From",
  "house.vacation.until": "Heat again from",
  "house.vacation.set": "Set",
  "house.vacation.clear": "Clear",
  "room.house.until": "Vacation until {until}",
  "room.house.until_arrival": "Vacation until someone comes home",
  "room.house.held": "{prefix}: {celsius}",
  "room.house.resumed": "{prefix}: heating on by request",
  "room.house.ignored": "{prefix}: heating stays low, the change was dropped",
  "room.child_lock.off": "Child lock: off",
  "room.child_lock.always": "Child lock: always{from}",
  "room.child_lock.when_away": "Child lock: when away{from}",
  "room.child_lock.always.room": "Child lock: always",
  "room.child_lock.when_away.room": "Child lock: when away",
  "room.child_lock.from.schedule": " (from schedule {name})",
  "room.child_lock.from.house": " (house default)",
  "room.heat.frost_floor": "Calls for heat: below the frost floor",
  "room.heat.below_target": "Calls for heat: below the target",
  "room.heat.valve_heating": "Calls for heat: a valve is heating",
  "room.heat.not_counted_suffix": " (not counted)",
  "room.heat.not_counted": "Its heat requests are not counted",
  "room.season.waits": "{prefix}: heating off, the change waits until heating is back",
  "room.window.hours": "{n} h",
  "room.window.minutes": "{n} min",
  "room.state.origin": "Changed on {origin}",
  "room.end.next_change": "the next schedule change",
  "room.end.manual": "you cancel",
  "room.origin.climate": "Home Assistant",
  "room.origin.api": "this page",
  "room.resume": "Resume schedule",
  "room.reset": "Start over",
  "room.reset_confirm":
    "Start over? The saved room states are dropped and every room goes back to its schedule.",
  "room.no_schedule": "No schedule",
  "room.not_managed": "Not managed",
  "room.not_managed_hint":
    "Heatmaster writes nothing to the valves of this room. It starts once the configuration is saved and Home Assistant is linked.",
  "room.not_managed_hint.unlinked":
    "Heatmaster writes nothing to the valves of this room. It starts once Home Assistant is linked (HA_URL and HA_TOKEN).",
  "room.not_managed_hint.no_config":
    "Heatmaster writes nothing to the valves of this room. It starts once a configuration is applied.",
  "room.not_managed_hint.no_schedule":
    "Heatmaster writes nothing to the valves of this room. It starts once the configuration has a schedule.",
  "rooms.temperature": "Temperature",
  "rooms.target": "Target",
  "rooms.sync": "Sync",
  "rooms.degraded": "Degraded: the room has no working temperature sensor",
  "rooms.valves": "Valves",
  "rooms.no_valves": "The room has no valves.",

  "valve.id": "Id",
  "valve.membership": "Membership",
  "valve.liveness": "Liveness",
  "valve.sync": "Sync",
  "valve.battery": "Battery {percent} %",
  "valve.child_lock.locked": "locked",
  "valve.child_lock.unlocked": "unlocked",
  "valve.refresh": "Ask to report",
  "valve.restore": "Restore original settings",
  "valve.forget": "Forget",
  "valve.forget_question":
    "Forget valve {name}? Its saved original settings are deleted and cannot be brought back.",
  "valve.heat_network": "Heat network: {name}",
  "valve.not_supported": "Not supported",
  "valve.stranded":
    "Neither Home Assistant nor Zigbee2MQTT has this valve any more. If it was removed, forget it.",

  "others.title": "Other valves",
  "others.none": "No valves outside rooms.",
  "others.hint":
    "These valves are in no room. Put a valve's device into an area in Home Assistant to give it a room.",
  "others.hint_without_ha": "These valves are in no room.",
  "others.not_reported": "The valve has not reported yet.",
  "others.reported": "Reported values",

  "house.frozen.not_loaded":
    "Rooms are frozen on the last saved areas: Home Assistant has not been loaded yet. Valves keep following their schedules, but no valve joins or leaves a room.",
  "house.frozen.link_down":
    "Rooms are frozen on the last saved areas: the connection to Home Assistant is down. Valves keep following their schedules, but no valve joins or leaves a room.",
  "house.unlinked":
    "No Home Assistant link is set up (HA_URL and HA_TOKEN), so Heatmaster manages no room.",
  "frozen_reason.not_loaded": "Home Assistant has not been loaded yet",
  "frozen_reason.link_down": "the connection to Home Assistant is down",

  "config_unreadable.title": "The saved configuration cannot be read",
  "config_unreadable.why":
    "Heatmaster manages no room and leaves every valve as it is. This happens when the configuration breaks a rule of the format, for example when two schedule ids give the same Home Assistant label (label_id_duplicate), or when a schedule id ends in a dash or underscore and digits (schedule_id_reserved), or when it has the shape of 0.1 or 0.2, which this version no longer converts (upgrade through 0.9.x first). The file config.json in Heatmaster's data directory has not been changed.",
  "config_unreadable.recover":
    "To recover, write a valid configuration in the editor below, tick “Overwrite the unreadable configuration” and press Apply. The old file is kept beside the new one as config.unreadable.<time>.json. Or correct config.json by hand and restart Heatmaster.",

  "pending.title": "Valves waiting to join a room",
  "pending.hint":
    "Each of these valves is in a room, but Heatmaster has not taken it over yet. It tries again at least every 30 seconds, and as soon as the valve reports. A valve whose original settings cannot be read waits until you accept them.",
  "pending.item": "{name} → room {room}",
  "pending.unreadable": "Settings that could not be read: {settings}",
  "pending.reason.house_frozen": "rooms are frozen until Home Assistant is back",
  "pending.reason.ledger_unreadable": "the saved original valve settings cannot be read",
  "pending.reason.transport_unusable": "the valve cannot be reached now",
  "pending.reason.valve_not_observed": "the valve has not reported its settings yet",
  "pending.reason.originals_unreadable":
    "some of the valve's current settings cannot be read, so they cannot be saved as its originals",
  "pending.accept": "Accept unknown originals",
  "pending.accept_question":
    "Accept unknown original settings for valve {name}? Heatmaster will take it over without knowing some of its original settings, and cannot give those back when the valve leaves.",

  "unused.title": "Unused configuration entries",
  "unused.hint": "Kept for when the area gets a valve.",

  "ha_changes.title": "Changed in Home Assistant",
  "ha_changes.hint":
    "These configuration revisions came from Home Assistant: label changes, and the sensor import from room_temperature_sensor. Newest first.",
  "ha_changes.revision": "Revision {revision}, {time}",
  "ha_changes.item.schedule": "Schedule of {area}: {schedule}",
  "ha_changes.item.sensor_added": "Sensor {entity} added to {area}",
  "ha_changes.item.sensor_removed": "Sensor {entity} removed from {area}",
  "ha_changes.item.sensors_imported":
    "Sensors of {area} imported from the room_temperature_sensor label",
  "ha_changes.item.contact_added": "Window contact {entity} added to {area}",
  "ha_changes.item.contact_removed": "Window contact {entity} removed from {area}",
  "ha_changes.item.override_end": "Override end in {area}",
  "ha_changes.item.window_setting": "Window setting {setting} in {area}: {value}",
  "ha_changes.item.season_off_setting": "Season setting {setting} in {area}: {value}",
  "ha_changes.item.house_mode_setting": "House-mode setting {setting} in {area}: {value}",
  "ha_changes.item.child_lock_setting": "Child lock in {area}: {value}",
  "ha_changes.item.child_lock_setting.house": "House child lock: {value}",

  "unassigned.reason.no_area": "its device has no area in Home Assistant",
  "unassigned.reason.ignored_area": "its area carries the label heatmaster_ignore",
  "unassigned.reason.not_in_ha": "Home Assistant has no device for it",

  "plan.pending": "Valves that keep waiting",

  "problems.title": "Problems",
  "problems.none": "No problems.",

  "originals.found":
    "Saved original settings of {count} valves from an earlier installation were found. Import them before you add valves; originals you do not want can be forgotten afterwards",
  "originals.import": "Import saved originals",
  "originals.import_empty": "Start with an empty record",
  "originals.import_empty_question":
    "Start with an empty record of original settings? Valves that were returned to Heatmaster before will have no saved originals.",
  "originals.copy_records": "The saved copy holds {count} records.",
  "originals.no_copy": "There is no saved copy to import.",

  "editor.title": "Configuration (YAML)",
  "editor.preview": "Preview",
  "editor.apply": "Apply",
  "editor.reload": "Reload",
  "editor.overwrite": "Overwrite the unreadable configuration",
  "editor.dirty": "You have changes that are not applied.",
  "editor.server_changed":
    "The configuration changed on the server. Your text is kept; press Reload to replace it.",
  "editor.applied": "Applied as revision {revision}.",

  "plan.title": "Planned change",
  "plan.revision": "The configuration becomes revision {revision}.",
  "plan.joining": "Valves that join a room",
  "plan.original": "{setting}: {value} ({evidence})",
  "plan.unreadable": "{setting}: could not be read",
  "plan.writes": "Writes to valves",
  "plan.nothing": "Nothing will be written.",
  "plan.held": "Dry run mode stays on after this change.",
  "plan.not_held": "After this change Heatmaster will write to the valves.",

  "sync.in_sync": "in sync",
  "sync.pending": "waiting for the valve",
  "sync.not_holding": "the valve does not keep it",
  "sync.unverified": "not checked yet",
  "sync.held": "dry run",
  "sync.frozen": "frozen",

  "sync_reason.frozen": "the room is frozen",
  "sync_reason.writes_held": "dry run mode is on",
  "sync_reason.not_heard": "not heard from the valve yet",
  "sync_reason.not_taken": "the valve did not take the setting",
  "sync_reason.waiting_for_budget": "waiting for the write budget",
  "sync_reason.waiting_for_valve": "sent, waiting for the valve to confirm",
  "sync_reason.valve_silent": "the valve is not responding",

  "membership.managed": "managed",
  "membership.pending": "waiting to join",
  "membership.releasing": "being returned",
  "membership.stray": "stray",
  "membership.orphan": "orphan",
  "membership.frozen": "frozen",

  "liveness.unknown": "unknown",
  "liveness.live": "alive",
  "liveness.silent": "silent",

  "mode.off": "off",
  "mode.auto": "auto",
  "mode.heat": "heat",

  "severity.warning": "Warning",
  "severity.error": "Error",
  "severity.critical": "Critical",

  "setting.day_mon": "Monday schedule",
  "setting.day_tue": "Tuesday schedule",
  "setting.day_wed": "Wednesday schedule",
  "setting.day_thu": "Thursday schedule",
  "setting.day_fri": "Friday schedule",
  "setting.day_sat": "Saturday schedule",
  "setting.day_sun": "Sunday schedule",
  "setting.active_group": "Active schedule group",
  "setting.sensor_source": "Temperature sensor source",
  "setting.frost_protection": "Frost protection temperature",
  "setting.system_mode": "Mode",
  "setting.setpoint": "Target temperature",
  "setting.open_window": "Open window detection",
  "setting.child_lock": "Child lock",

  "evidence.acked": "confirmed by the valve",
  "evidence.echoed": "as Zigbee2MQTT reported it",
  "evidence.none": "cannot be checked",

  "problem.config_unreadable":
    "The Heatmaster configuration cannot be read. Valves are left as they are. The notice at the top of the page tells how to recover",
  "problem.ledger_unreadable":
    "The saved original valve settings cannot be read. Valves are left as they are",
  "problem.pacing_unreadable":
    "The saved record of how many writes each valve may still receive cannot be read. Heatmaster starts every valve with an empty budget and writes as it refills, one write per valve every 30 minutes",
  "problem.transport_unusable": "Heatmaster cannot use {transport}: {reason}",
  "problem.link_down": "The connection to {name} is down",
  "problem.valve_pending": "Valve {name} cannot join room {room} yet: {reason}",
  "problem.ha_link_required":
    "No Home Assistant link is set up (HA_URL and HA_TOKEN), so no room is managed",
  "problem.rooms_frozen": "Rooms are frozen on the last known Home Assistant areas: {reason}",
  "problem.no_schedule":
    "The configuration has no schedule, so no room is managed. Add a schedule to the configuration",
  "problem.valve_not_in_ha":
    "Home Assistant has no device for valve {name}; it stays in its previous room",
  "problem.valve_orphan": "Valve {name} is no longer in any room and was not given back",
  "problem.valve_unsupported": "Valve {name} is not a supported model",
  "problem.valve_silent": "Valve {name} is not responding",
  "problem.setting_not_holding": "Valve {name} does not keep its {setting}",
  "problem.release_stalled": "Valve {name} could not be returned to its original settings yet",
  "problem.schedule_clamped": "Valve {name} only allows {min}–{max} °C",
  "problem.room_no_temperature": "{name} has no working temperature sensor",
  "problem.sensor_stale": "Sensor {name} has stopped reporting",
  "problem.sensor_out_of_range": "Sensor {name} reports an implausible temperature",
  "problem.sensor_liveness_unobservable":
    "Heatmaster cannot tell whether sensor {name} is still alive",
  "problem.feed_lost":
    "Valve {name} is not receiving the room temperature and is using its own sensor",
  "problem.state_unreadable":
    "The saved room states cannot be read. Heatmaster writes no mode or setpoint to any valve until you start over",
  "problem.store_write_failed":
    "Heatmaster could not save {store}. Check the disk. Only valves that need this save may have to wait; it holds up no others",
  "problem.store_write_failed.state":
    "Heatmaster could not save the room states. This does not stop the heating. Check the disk and free some space before you restart Heatmaster: a restart loses what was set since, such as a room's temperature or the house mode",
  "problem.store_write_failed.state_held":
    "Heatmaster cannot save the room states. Until it can, no change to a room or the house mode takes effect, and writes to the valves may be stopped. Check the disk",
  "problem.tick_failed":
    "Heatmaster failed inside while deciding what to send, so valves get no writes and no room temperature. See its log",
  "problem.sensor_label_unused":
    "Sensor {name} has the heatmaster_temp_sensor label, but no room uses it: {reason}",
  "problem.sensor_label_unused.no_area": "the sensor is in no area",
  "problem.sensor_label_unused.area_not_room": "its area holds no valve, so it is no room",
  "problem.sensor_label_unused.entry_unavailable":
    "its room cannot have an entry in the configuration (there are 64 entries already, or its area id is not one Heatmaster accepts)",
  "problem.sensor_label_unused.sensor_unknown": "Home Assistant does not know the sensor",
  "problem.sensor_label_unused.sensor_not_temperature": "it is not a temperature sensor",
  "problem.sensor_label_unused.sensor_on_valve": "it belongs to a valve",
  "problem.sensor_label_unused.sensor_limit": "the room already has the most sensors it can have",
  "problem.legacy_label_present":
    "{name} has Heatmaster sensors, but {entities} still carry room_temperature_sensor. Your own automation still feeds the room until you remove room_temperature_sensor from its sensors",
  "problem.entry_unavailable":
    "Area {name} cannot have an entry in the configuration (there are 64 entries already, or its area id is not one Heatmaster accepts), so Heatmaster does not take its labels {labels}",
  "problem.label_foreign":
    "The Home Assistant label {name} looks like a Heatmaster schedule label but is not one, so Heatmaster leaves it alone",
  "problem.ha_label_failed":
    "Heatmaster could not change labels in Home Assistant ({op}, {name}): {error}",
  "label_error.unauthorized":
    "the token's user is not an administrator of Home Assistant, and only an administrator may change labels",
  "label_error.timeout": "Home Assistant did not answer in time",
  "label_error.link_down": "the connection to Home Assistant dropped",
  "label_op.createLabel": "create a label",
  "label_op.renameLabel": "rename a label",
  "label_op.deleteLabel": "delete a label",
  "label_op.labelArea": "label an area",
  "label_op.labelEntity": "label a sensor",
  "problem.sensor_unlabellable":
    "Sensor {name} is in the configuration, but Home Assistant has no registry entry for it, so Heatmaster cannot label it",
  "problem.contact_label_unused":
    "Window contact {name} has the heatmaster_window_sensor label, but no room uses it: {reason}",
  "problem.contact_label_unused.no_area": "the contact is in no area",
  "problem.contact_label_unused.area_not_room": "its area holds no valve, so it is no room",
  "problem.contact_label_unused.entry_unavailable":
    "its room cannot have an entry in the configuration (there are 64 entries already, or its area id is not one Heatmaster accepts)",
  "problem.contact_label_unused.contact_unknown": "Home Assistant does not know the contact",
  "problem.contact_label_unused.contact_not_binary": "it is not a binary sensor",
  "problem.contact_label_unused.contact_limit":
    "the room already has the most window contacts it can have",
  "problem.contact_unavailable":
    "Window contact {name} has been unavailable for too long, so it no longer counts",
  "problem.window_open_too_long": "The window of {name} has been open longer than its limit",
  "problem.outdoor_unavailable":
    "The outdoor temperature source {name} has been unavailable for over an hour; the values already received still count",
  "problem.outdoor_source_missing":
    "The outdoor temperature source {name} does not exist in Home Assistant or has no temperature",
  "problem.tracker_missing":
    "The presence entity {name} does not exist in Home Assistant, so it does not count",
  "problem.zone_missing":
    "The home zone {name} does not exist in Home Assistant, so it does not count",
  "problem.zone_missing.near_home":
    "The near-home zone {name} does not exist in Home Assistant. No near-home zone works until it is back or removed from the settings",
  "problem.vacation_calendar_missing":
    "The vacation calendar {name} does not exist in Home Assistant, so it plans no vacation",
  "problem.vacation_calendar_unread":
    "The vacation calendar {name} has been unreadable for over an hour, so new and changed events are not known; an event found earlier still counts",
  "problem.frost_floor": "{name} is below the frost floor, so it calls for heat",
  "problem.heat_fail_safe":
    "The inputs of heat network {name} are stale, so its demand follows the fail-safe",
  "problem.heat_output_max_on":
    "The outputs of heat network {name} were on for the maximum on-time and are off for a pause",
  "problem.heat_output_not_armed":
    "Heat network {name} has outputs but is not armed, so Heatmaster does not switch them",
  "problem.heat_output_missing":
    "The output {name} of heat network {network} does not exist in Home Assistant or is unavailable",
  "problem.heat_output_not_following":
    "The output {name} of heat network {network} does not follow Heatmaster's commands",
  "problem.valve_no_heat_network":
    "Valve {name} belongs to no heat network, so its room's calls for heat reach no heat source",
  "problem.valve_temperature_implausible":
    "Valve {name} reads more than 8 °C below its room's sensor, so its reading and its heating report are ignored",
  "problem.contact_battery_low": "Window contact {name} has a low battery: {battery} %",
  "problem.valve_battery_low": "Valve {name} has a low battery: {battery} %",
  "problem.room_not_warming":
    "{name} has not warmed up in an hour although its valves are heating: it rose {rise} °C",
  "problem.valve_off_schedule":
    "Valve {name} keeps missing its own schedule: it shows {shown} °C where its week has {expected} °C",
  "problem.notify_service_missing":
    "The notification service {name} is listed in the settings but Home Assistant does not offer it, so nothing is sent to it",

  "error.config_unreadable":
    "The configuration cannot be read, so it cannot be changed. See the notice at the top of the page.",
  "error.revision_conflict":
    "The configuration was changed by someone else: you edited revision {expected}, the server has revision {current}. Reload and make your changes again.",
  "error.timezone_missing":
    "The time zone is not known. Set timezone in the settings of the configuration: there is no Home Assistant link to give the house's time zone.",
  "error.ha_link_missing": "Sensor {sensor} needs the Home Assistant link, and none is set up.",
  "error.ha_link_missing.contact":
    "Window contact {contact} needs the Home Assistant link, and none is set up.",
  "error.sensor_unknown": "Sensor {sensor} does not exist in Home Assistant.",
  "error.sensor_not_temperature": "{sensor} is not a temperature sensor.",
  "error.sensor_on_valve": "{sensor} belongs to a valve and cannot be a room sensor.",
  "error.contact_unknown": "Window contact {contact} does not exist in Home Assistant.",
  "error.contact_not_binary": "{contact} is not a binary sensor and cannot be a window contact.",
  "error.valve_unknown": "Valve {valveId} is not known to Heatmaster.",
  "error.valve_unsupported": "Valve {valveId} is not a supported model.",
  "error.ledger_unreadable":
    "The saved original valve settings cannot be read, so valves cannot be added.",
  "error.transport_unusable": "Valve {valveId} cannot be reached right now.",
  "error.valve_not_orphan": "Valve {valveId} is not an orphan.",
  "error.valve_managed": "Valve {valveId} is in a room. Take it out of the configuration first.",
  "error.valve_not_pending":
    "Valve {valveId} is not waiting for its unknown original settings to be accepted. It may have joined its room already.",
  "error.schedule_in_use":
    "The configuration needs at least one schedule while rooms exist, for example room {roomId}.",
  "error.not_ready": "Heatmaster is still starting. Try again in a moment.",
  "error.mqtt_fault": "The MQTT connection has a fault: {reason}.",
  "error.body_invalid": "The request is not valid.",
  "error.config_or_yaml": "A request holds either config or yaml, never both and never neither.",
  "error.yaml_invalid": "The YAML cannot be read.",
  "error.config_invalid": "The configuration has errors:",
  "error.body_too_large": "The request is too large.",
  "error.not_found": "There is nothing at that address.",
  "error.internal": "Heatmaster failed inside. See its log.",
  "error.room_unknown": "Room {roomId} does not exist.",
  "error.state_unreadable":
    "The saved room states cannot be read, so rooms cannot be changed. Start over to put every room back on its schedule.",
  "error.state_readable": "The saved room states can be read, so there is nothing to start over.",
  "error.schedule_unknown": "Schedule {scheduleId} does not exist.",
  "error.vacation_range_invalid": "The vacation must end after it starts and after now.",
  "error.vacation_event_changed":
    "The event from the calendar has changed in the meantime. Nothing was ignored.",
  "error.heat_network_unknown": "Heat network {networkId} does not exist.",
  "error.heat_network_no_outputs":
    "Heat network {networkId} has no outputs, so it cannot be armed.",
  "error.heat_network_armed":
    "Heat network {networkId} is armed: its outputs cannot change and it cannot be removed. Disarm it first.",
  "error.limits_outside_valves":
    "The limits of room {roomId} reach past its valves' range, {min}–{max} °C.",
  "error.override_until_invalid":
    "The end {until} must be after now and within the room's longest change.",
  "error.admin_only": "Only a Home Assistant administrator can do this.",
  "error.admin_only.role_unchecked":
    "Heatmaster cannot ask Home Assistant right now whether you are an administrator, so this was not done. Try again when Home Assistant is back.",
  "error.valve_not_unassigned": "Valve {valveId} is already in a room.",
  "error.area_unknown": "Home Assistant has no area {areaId}.",
  "error.ha_write_failed": "Home Assistant did not make the change ({code}).",
  "error.ha_write_failed.timeout":
    "Home Assistant did not answer in time. The change may still be made.",
  "error.config_missing": "There is no configuration yet.",
  "error.ask_limited": "Valve {valveId} was asked a moment ago. Try again in a minute.",
  "error.not_started": "Heatmaster has not finished starting.",
  "error.store_locked":
    "A Heatmaster file could not be read when it was loaded, so Heatmaster will not overwrite it. For the original valve settings, press Import saved originals. For the configuration, write a valid one in the editor, tick Overwrite the unreadable configuration and apply it; the old file is kept beside it.",
  "error.no_originals_copy": "There is no readable copy of the saved original settings.",
  "error.ledger_readable":
    "The saved original settings can be read, so there is nothing to import.",
  "error.device_unknown": "Device {deviceId} is not known.",
  "error.mqtt_not_connected": "Heatmaster is not connected to the MQTT broker.",
  "error.mqtt_timeout": "The MQTT broker did not answer in time.",
  "error.mqtt_refused": "The MQTT broker refused the request (reason code {reasonCode}).",
  "error.topic_invalid": "The MQTT topic {topic} is not valid.",
  "error.io_failed": "Heatmaster could not read or write its files. Check the disk.",
  "error.network": "Heatmaster cannot be reached.",
  "error.http": "Heatmaster did not answer (status {status}).",
  // After one of these two, where an action was sent and may have been done.
  "error.may_arrive": "What you sent may still arrive.",

  // Why the configuration refuses a value of a settings form.
  "issue.type_invalid": "This value cannot be used here.",
  "issue.setting_out_of_range": "Type a number from {min} to {max} in steps of {step}.",
  "issue.setting_out_of_range.whole": "Type a whole number from {min} to {max}.",
  "issue.setting_out_of_range.below":
    "“{below}” must be a number from {min} to {max} in steps of {step}.",
  "issue.setting_out_of_range.difference":
    "“{above}” must be {min} to {max} degrees higher than “{below}”, in steps of {step}.",
  "issue.temperature_invalid": "Type a temperature from {min} to {max} in steps of {step}.",
  "issue.window_value_unsupported": "Heatmaster does not know this choice.",
  "issue.override_end_unsupported": "Heatmaster does not know this way to end a change.",
  "issue.child_lock_unsupported": "Heatmaster does not know this child lock setting.",
  "issue.language_unsupported": "The language can be English or Russian.",
  "issue.timezone_invalid": "There is no such time zone. One looks like Europe/Amsterdam.",
  "issue.name_invalid": "Type 1 to 64 characters, without control characters.",
  "issue.season_starts_empty": "At least one season date is needed.",
  "issue.season_starts_too_many": "Season dates: 24 at most.",
  "issue.season_date_invalid": "A season date is a day of the year, but not 29 February.",
  "issue.season_date_duplicate": "Two seasons start on the same date.",
  "issue.season_unknown": "The season can be Winter, Autumn/Spring or Summer.",
  "issue.outdoor_source_invalid": "The outdoor source must be a weather or sensor entity.",
  "issue.tracker_ref_invalid":
    "A tracker must be a person, device_tracker, group, binary_sensor or input_boolean entity.",
  "issue.zone_ref_invalid": "Only a zone of Home Assistant can be listed here.",
  "issue.zone_in_both": "A home zone cannot be a near-home zone too.",
  "issue.keep_home_ref_invalid":
    "What keeps the house occupied must be an input_boolean, binary_sensor or switch entity.",
  "issue.presence_ref_duplicate": "The same entity is listed twice.",
  "issue.presence_refs_too_many": "Entries: 32 at most.",
  "issue.quiet_hours_invalid": "Type two different times, such as 23:00 and 06:00.",
  "issue.calendar_ref_invalid": "The vacation calendar must be a calendar entity.",
  "issue.notify_service_duplicate": "The same service is listed twice.",
} as const satisfies Required & Readonly<Record<string, string>>;

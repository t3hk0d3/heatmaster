# Changelog

## 0.13.1

This version is about what happens when something fails: a full disk, a dead connection, Home Assistant gone.

**Two things change by themselves:**

- **A full disk no longer stops the heating.** Before, a house in Away stayed cold when you came home, and every
  change was refused, for as long as `state.json` could not be saved. Now Heatmaster goes on with what it has in
  memory, tries to save the room states again every 30 seconds, and sends a notification that says so and what a
  restart costs. Free some space before you restart or update the app. **If it restarts before a save has
  worked, what was set in the meantime is lost:** changes in rooms, the season, the house mode and the vacation.
  A Vacation that you cleared in that time comes back, and the rooms cool down again. A turn of a knob in that
  time may be undone. On a read-only disk, where nothing at all can be written, everything is held as before.
- **The child lock `when_away` opens by itself when the house cannot see anyone** for 10 minutes, because Home
  Assistant is gone or no tracker reports. The family may be back without the house noticing, and must be able
  to turn the heating up at the valve. It locks again when a tracker reports and the house is still Away or
  Vacation. **So a child who is alone at home during an outage can turn a knob.** Choose `always` if that must
  not happen: it stays locked. Without trackers nothing changes.

The config and `state.json` have no new keys.

- **When the config, the valves' records or the copy of the originals cannot be saved,** only the valves that
  need that save wait: one that joins, changes its room or is released. Before, no valve in the house got a
  write. The records and the copy are saved again by themselves. A change of yours to the settings, schedules,
  child locks or a room's setup is refused, and the panel says to check the disk; save it again afterwards.
- **The panel says when a restart would lose a change:** "Accepted" instead of "Saved" while the disk is full.
- **A dead connection to Home Assistant is noticed** after about two minutes, and Heatmaster connects again.
  Before, a connection that was dead but never closed looked fine for hours. With a very slow Home Assistant the
  link can drop and come back because of that.
- **Old values no longer look live in the panel.** It notices a dead connection after about 75 seconds, also
  after a phone has slept, and connects again. The notice about it stays in view while you scroll, until current
  values are back.
- **The panel waits at most 30 seconds for an answer.** Then it says that what you sent may still arrive.
  Before, a request without an answer kept the buttons off. When a change arrives late, that text goes and the
  panel says "Saved". Add room, Add valve and the quick change of a room then close by themselves, unless you
  have picked something else there since.
- **An administrator stays one in an open panel** while Home Assistant restarts. Before, the page could turn
  into the family's and drop what was typed. Saving is refused until the role can be checked again; the panel
  says that this is the reason, and that your changes stay on the page.
- **New problem `vacation_calendar_unread`,** a warning: the vacation calendar has given no reading for an hour.
  An event found earlier still counts.
- **Beside "Trackers" the panel says what happens to someone at home without a tracked phone:** which
  temperatures Away and Vacation bring, and how to prevent it.
- **API:** `GET /api/events` also sends `{"type": "ping"}` every 30 seconds, and `GET /api/me` has
  `roleUnchecked` while Home Assistant cannot be asked for the role. `admin_only` then has
  `"code": "role_unchecked"` in its `data`. A file that cannot be written on a full or read-only disk answers
  `io_failed` instead of `internal`.

- **"Stop writing" is now called dry run mode,** and an administrator turns it on and off under the gear, in House
  settings. The button in the panel's header is gone, so the family can no longer stop Heatmaster there; the button
  in Home Assistant still can, and is now named "Turn on dry run". Entity ids stay as they are. While dry run mode
  is on, the panel still says so above every page.
- **The panel speaks the language of your profile in Home Assistant,** if that is English or Russian. For any other
  language it takes one of the browser's that it knows, else English. The switch in the header is gone, and a
  language chosen with it no longer counts.

Fixes:

- The calendar's line on the Seasons and modes tab no longer says that no event matches when the calendar could
  not be read.
- When Home Assistant does not answer in time, the panel no longer says that the change was not made, but that
  it may still be made.
- Add room lists every Home Assistant area. Those that are rooms already or carry the label `heatmaster_ignore`
  cannot be picked, and the dialog says why and how to change it. Before, they were missing without a word: in a
  house where every other area has the label, only "Create a new area" was left.
- Add room: when Home Assistant has an area with the typed name already, the panel picks that area and says so.
  Before, it showed only "invalid_info".
- Add room and Add valve: the keyboard focus stays in the dialog while it works.
- A typed number that is almost on a step, such as 20.0000001, is refused at once and not only by the save.

## 0.13.0

**Two things change by themselves in a house with trackers that plans vacations by hand:**

- **A vacation with dates now also ends when someone comes home,** and not only on its end date. This holds for one
  that runs during the update too. To keep it as it was, choose the end date alone on the Seasons and modes tab, or
  set `vacation.end: date`.
- **When a planned vacation ends on its date and nobody is home yet, the house is heated for 4 hours** and then goes
  to Away. Before, it went to Away after 30 minutes, or your own Away delay. So you can set the end up to about 4
  hours before you are back.

With `forced_until: cleared`, a Home set by hand before or during a vacation no longer ends with that vacation, but
stays until you set it back to Auto. Else nothing changes in how your house is heated until you set something new.

**Take a backup before you update.** It is the way back to 0.12.0, as Home Assistant does not offer older versions of
an app. The first save of the config writes new keys, 0.12.0 refuses them, and then it freezes every valve. In case
you have no backup, 0.13.0 keeps the older config as `config.before-0.13.0.json` beside `originals.json`; the README
says under "Rollback" how 0.12.0 takes it back.

The config gained six optional keys. The entities and routes work as before, with one difference: the same mode sent
again keeps how long it lasts, where 0.12.0 took `forced_until` anew. The API's state only gained fields. `state.json`
can hold new keys, which 0.12.0 refuses too.

- **A Seasons and modes tab in the panel.** It has the season and its dates, the outdoor rule for autumn and spring
  with what it says right now, the house mode, who counts as home, Away and Vacation. Everyone can set the season or
  the mode by hand and plan a vacation; only administrators change the settings. Before a season that turns the
  heating off in a heated room, it says in how many rooms, and asks.
- **A House settings page,** for administrators, behind the gear: presets, changes by hand, windows, notifications,
  child lock, frost floor, language, time zone and the technical settings. The heat source stays on the Classic page
  for now.
- **A vacation from a calendar.** Choose a Home Assistant calendar (`vacation.calendar`), and an event whose title
  contains "Vacation" (`vacation.calendar_match`; the panel fills in the word in the house's language) puts the house
  in Vacation once everyone has left. Coming home ends it; on the first day it starts again when you leave again.
  Everyone who can open the panel sees the title and dates of the event, and can ignore it. Titles go into
  `state.json`, but not into the log, the diagnostics or Home Assistant's entities.
- **You choose how long a mode set by hand lasts,** the family too: until someone comes or everyone has left, or until
  it is set back to Auto (`until` in `POST /api/house/mode`). Take the second when somebody stays without a phone, and
  set it back afterwards: until then no planned vacation begins.
- **How a planned vacation ends** is your choice (`vacation.end`): when someone arrives or on its date, whichever
  comes first (the default), only on its date, as before, or only when someone arrives.
- **Near-home zones** (`presence.near_zones`). When someone comes into one while the house is empty, the rooms are
  heated as usual for one Away delay, at least 10 minutes.
- **Trackers that stop reporting** (`presence.unreporting`) can count as home or as away after 10 minutes, instead of
  being left out at once.
- **Away can go on for some minutes after an arrival** (`away.end_delay_min`, 0 to 30), for someone who only fetches
  something.
- **"Set house mode" says more:** to which temperature the rooms go in Away and Vacation and who is home now, what
  ends the mode or the vacation, what follows, and whose phone at home hides that others come back. The end of a
  planned vacation is now called "Heat again from". It asks before it saves a vacation that starts now or earlier, or
  one that a mode set by hand keeps from beginning. The Rooms tab says that too, and announces a vacation set by hand
  a day ahead. A message after saving that warns of such a vacation, or of a house that is heated through it, stays
  until you close it or go to another page.
- **Why a room has its target, and what is wrong.** A room's page says when the house mode or the season decides its
  target, and leads to where you change that. "Problems" in the header opens a list of all problems, for everyone.
- **New routes:** `POST /api/house/vacation/event/ignore` for everyone, and `GET /api/ha/notify-services` for
  administrators. New problem: `vacation_calendar_missing`.

Fixes:

- Leaving the Rooms tab or closing "Set house mode" with a mode or vacation dates not saved asks first. A vacation
  date that is typed only in part says so, and one of another year shows its year.
- The quick change no longer says that it replaces a change when saving would change nothing, and it says until when a
  preset is already set.
- The panel no longer promises to send a change later when the saved valve records cannot be read.
- Fields and questions are no longer hidden behind the bar with Save.
- A link opens the new page at its top, not where the page before was scrolled to.
- A year typed as "26" in a vacation date is refused. Before, it counted as 1926, so a vacation with such a start
  began at once.
- One name for one thing in the panel: a mode or season is "set by hand", not "forced", and a room's own temperature
  is a "change", not an "override".
- In room setup a sensor or contact that you just picked shows its name, not its entity id.
- Diagnostics no longer show when the house became empty through the start of a mode or of a room's hold.

## 0.12.0

The config and what is written to the valves are unchanged. The API's state only gained fields: each schedule's
document, the default schedule, the house's presets, and each room's preset temperatures and the targets they save.

- **A Schedules tab in the panel.** Everyone sees every schedule, its week, the rooms that use it and whether their
  valves are up to date. Administrators can create, rename, duplicate and delete schedules, assign them to rooms and
  choose the default. A dialog names every room that it moves, and where to, before you confirm.
- **Two editors for a week:** presets by slots, or a curve with points to drag and a table. Each season can follow the
  default week, have a week of its own or turn the heating off. Away, Vacation and child lock are set per schedule.
- **The page opens on the week that applies now,** and says when a hold is in force instead or when some valves do not
  have the current settings yet.
- **Two administrators at once.** Changes are put together, day by day for a week and preset by preset for a room, and
  the panel asks only about what both changed. Before, another administrator's save dropped a whole room setup draft.
- **A save whose answer is lost** is no longer called a failure: the panel says that it may be saved, and looks it up.
- **Rooms tab:** a room links to its schedule, and each preset in the quick change shows its temperature in that room.
- **Discard asks first,** in room setup too.

## 0.11.1

Fixes to the web panel only; the config, the API and what is written to the valves are unchanged.

- **Rooms say what is in force.** A room held by an open window, Away, Vacation or the season shows that, with
  the hold's own temperature where it is known. A change that waits for a hold to end says so, and before you save
  one the quick change says what the room gets until then. The badges are now
  "Below target", "No reading", "Window open", "Away", "Vacation", "Season off" and "Not managed" beside the
  earlier ones; "Paused" is gone. "At target" needs a reading no more than 0.5 °C under the target.
- **A notice for the whole house** appears while writes are stopped, a link is down, the rooms are frozen or the
  config cannot be read. An administrator can release the writes from it.
- **"Stop writing" in the panel asks first.** "Set house mode" is chosen and then saved, and the planned vacation
  has its own part and buttons.
- **Every saved change shows a short notice.** It says that the change is saved, and that nothing was sent to the
  valves yet when that is so.
- **Dialogs work by keyboard:** the focus stays inside and returns, Escape closes them, and a tap outside closes
  only one with nothing changed in it. The YAML editor asks before it drops your text.
- **Room setup on a phone:** the sensor rows fit, Save and Discard stay in view while there are changes, and
  leaving the room or the page asks first. Controls are at least 44 px high on touch and narrow screens.

## 0.11.0

- **A web panel.** The page is a Lit panel with a Rooms tab: rooms as cards or tiles, a room page (valves
  with their firmware and the sensor each reads, sensors with those left out, contacts, room options, the house
  child lock), a quick change sheet, "Set house mode", and for administrators room setup, Add room (pick or
  create a Home Assistant area), Add valve and an admin menu (YAML editor, release writes, diagnostics, the
  Classic page). The earlier page stays at `classic.html`. The other tabs come in 0.12 to 0.14.
- **Two roles.** The password listener (port 8080) is admin. Through the Home Assistant sidebar a user is admin
  only if Home Assistant's user list puts them in `system-admin` (looked up by user id, kept 10 minutes; the
  `X-Remote-User-Groups` header is never trusted). Anyone else, and any user Home Assistant cannot be asked
  about, is family: they can open the panel, change a room's temperature and its room options, the house mode
  and the vacation range, the season and the child lock, and start "Stop writing"; setup is locked. Roles are fixed for now.
- **Every user can open the app.** The `panel_admin` option is removed from the app. Supervisor 2026.10.4 or newer
  is required.
- **New room keys,** all optional: `limits: { min_c, max_c }` (4 to 35, steps of 0.5; holds overrides from every
  source except presets), `override_max_h` (also in `settings`; whole hours 1 to 168; caps overrides, not off),
  `house_modes: follow | ignore` and `contacts[].role: window | inner_door` (an inner door is shown, never
  opens a window and is never reported unavailable; its battery is still watched). `house_modes` and `role` are always written to the saved config.
- An override can end at a time: the API's `end` takes `until`, an ISO instant, with the rule `timer`.
- New problem `contact_battery_low`, with the valves' bands (20 % and 10 %, clearing at 22 % and 12 %).
- **A downgrade to 0.10.x needs the app's backup restored.** Take a backup before upgrading.

## 0.10.0

- Stored files carry no `version` any more: `config.json`, `state.json`, the ledger, `pacing.json` and the
  originals copies are written without one, each on its first save. A file that has one still loads and the
  key is ignored. **Going back to an older build is not supported**: it refuses the new files, so restore the
  app's backup. Take a backup before upgrading.
- The config document has no `version`. One that has it, from the API, an import or the stored file, is
  accepted and the key ignored; the `version_unsupported` refusal is gone.
- A config of version 1 or 2 (0.1 and 0.2) is no longer converted; it reads as unreadable. Upgrade through
  0.9.x first. With the conversion gone, so are the "Configuration converted" box on the page,
  `POST /api/upgrade/dismiss` (now 404), the `config.v3.json` copy beside `config.json` and the
  `config converted` log line. A stored `upgrade` key is accepted and ignored.
- The saved config writes every default: `settings.notifications`, each network's `armed`, each output's
  `invert` and each room entry's `heat_request`. A key is left out only where absence means "none" or "inherit".
- A malformed notice entry in `state.json`, or a `notices` section that is not an object, is dropped and the
  rest loads (the log shows one warning, `state.json notices dropped`). Before, the whole file was unreadable.
  If the dropped entry's problem had already cleared, its bell notification stays.
- A missing `state.json` section reads as its default instead of making the file unreadable. Any other bad
  section still does.
- New retained MQTT topic `heatmaster/system/problems/all` with every problem as
  `{ "problems": [ { id, kind, severity, subject, name, data, fix } ] }`, in the page's order and without a
  limit. `id` is stable across restarts; `fix` is `resync`, `refresh_valve`, `restore_valve`, `forget_valve`,
  `reset_state`, `pick_entity` or `null`. Consumers ignore fields, kinds and fix codes they do not know. The
  `heatmaster/system/problems` attributes topic is unchanged.
- Internal, no change for users: `control.ts` is split into `packages/core/src/control/`, `validation.ts` into
  `packages/core/src/config/`, there is one `Language` type, the server's texts are in
  `packages/server/src/texts/`, notice sending and pacing saves are out of `runtime.ts`, and no module imports
  another in a cycle (a test enforces it).

## 0.9.0

- Notifications. A problem that lasts `settings.notifications.delay_min` (default 5) is shown as a Home
  Assistant notification when it is an error or critical; critical ones are also pushed to the phones in
  `settings.notifications.push`. When the problem clears the notification is dismissed and the push taken
  back. A failed show or push is retried after 5 minutes. A problem that falls to warning loses its bell;
  a later rise notifies again after the delay. For 10 minutes after a start only the self-reporting
  problems can notify and nothing is dismissed, so a restart does not send notices again. While the Home
  Assistant link is down nothing can be sent; while any link is down nothing is dismissed, and when the
  Home Assistant link comes back its bell notifications are shown again (phones are not pushed again).
  Problems Heatmaster raises about itself (pacing, label writes) notify too; a failed save of the config,
  ledger or state shows on the page only. A push service listed twice is refused.
- New problems: `valve_battery_low` (below 20 % warning, below 10 % error), `valve_off_schedule`,
  `room_not_warming` (60 minutes of heating, under 0.3 C rise) and `notify_service_missing`.
- `feed_lost` is an error after 10 minutes (it was a warning after 60), and Heatmaster pushes the room
  temperature to a valve as soon as it may when its feed is newly lost. `link_down` is critical for every link but the
  Home Assistant link. `heat_output_missing` and `heat_output_not_following` are critical while armed.
- A valve that is not in sync shows why: `frozen`, `writes_held`, `not_heard`, `not_taken`,
  `waiting_for_budget`, `waiting_for_valve` or `valve_silent`.
- `state.json` is version 6. A downgrade to 0.8.x needs the backup, and 0.8.x refuses a config with
  `settings.notifications`.

## 0.8.2

- Fixed: `heat_output.stale_after_min` now defaults to 120 and accepts 15 to 240 (it was 15, range 15 to 60).
  A fed valve in a steady room reports about every 30 minutes and a room sensor that reports only on
  change can be silent for most of an hour, so a network went stale, and raised the critical
  `heat_fail_safe`, while nothing was wrong. A stored `stale_after_min` of 15 stays valid; 60 or more is
  advised.
- Fixed: a TRVZB left in `auto` at a value its week does not have in force showed as in sync. On its
  schedule its setpoint now counts: a value off the week's points near its report is out of sync (a report
  within 10 seconds of a thermostat write, or 2 minutes of a week write, is not judged), and Heatmaster
  writes `heat` at the value in force and then `auto`, which takes the week's value; `auto` alone did not
  move it. Both writes are paced; a valve that never takes them raises `setting_not_holding`.

## 0.8.1

- The room's sensor decides the frost floor. While a room has a fresh sensor, only its temperature counts
  for `frost_floor`; a valve's own temperature counts only in a room with no fresh sensor. In 0.8.0 a
  valve whose own sensor was stuck below the floor made its room call for heat forever.
- A live valve whose own temperature is more than 8 C below its room's fresh temperature raises
  `valve_temperature_implausible` (warning), and its heating report no longer counts for `valve_heating`.
  The API's `heatRequest` on a room lists such valves in `implausible`.

## 0.8.0

- Heat demand. Each managed room calls for heat with one reason: `frost_floor` (its temperature, or a
  valve's own, is below `settings.frost_floor_c`, default 5 C; managed rooms only, and not the Frost preset),
  `below_target` (below the target by more than `settings.heat_demand.threshold_c`, default 0.3) or
  `valve_heating` (a valve has reported heating for `running_debounce_min`, default 2). Held-off rooms (an
  open window, a season hold, the thermostat `off`, no live valve) call only for the frost floor. A room
  with `heat_request: ignore` is shown but counts only for the frost floor.
- Heat networks. `heat_networks` lists the heat sources: an `id`, a `name`, up to 4 outputs
  (`ha:switch.*` or `ha:input_boolean.*`, each with an optional `invert`), `armed` and the timings. A valve
  belongs to the network in its own entry (`valves.<valve id>.heat_network`), else its room's
  (`rooms.<area>.heat_network`), else `settings.heat_network`. A valve in none raises
  `valve_no_heat_network`. A split room calls each network that holds one of its valves. With no network
  configured one implicit network, `house`, holds every valve and shows the demand; the id is reserved.
- A network wants heat when `min_rooms` rooms call (a value above the room count means only the frost
  floor can turn it on), or any room calls for the frost floor. The output follows with `on_delay_s` (30),
  `min_on_min` (5), `min_off_min` (5) and `max_on_min` (360: then it pulses off for `min_off_min`). Each
  key may be set per network; unset ones take `settings.heat_output`.
- Fail-safe: when no room of a network has been heard for `stale_after_min` (15 to 60, default 15), the
  output is on if heating is allowed and a valve is not `off`, else off. `heat_fail_safe` is raised for as
  long as the inputs are stale outside the start hold, whatever reason the network shows, and the page and
  the API show `stale`.
  After a start or a Zigbee2MQTT reconnect a network keeps its saved state until its valves have reported,
  at most `stale_after_min`.
- Commands only go out for an **armed** network with outputs, while writes are not held and the link is
  up; a command is repeated at most once a minute, and an output switched by hand is switched back. Arming
  is on the page and in the API only (`POST /api/heat-networks/<id>/armed`), never by a config apply or
  import, and never from Home Assistant. An armed network's outputs cannot change (disarm first). Disarming
  leaves each output as it is: switch it off in Home Assistant before removing it. A disarm that cannot be
  saved holds the network disarmed only until a restart; retry it. A command that turns heating off goes out
  even behind a failed save (with `invert` too); one that turns heating on does not.
- **Wiring: an output drives the boiler's demand input, never its mains power.**
- Problems: `frost_floor`, `heat_fail_safe`, `heat_output_max_on`, `heat_output_not_armed`,
  `heat_output_missing`, `heat_output_not_following` (after three commands that the entity did not
  follow) and `valve_no_heat_network`.
- Home Assistant: "Heat demand" per network (`binary_sensor.heatmaster_<network id>_heat_demand`;
  `binary_sensor.heatmaster_heat_demand` for the implicit one) and "Heat request" on each room. The page
  has a "Heat sources" section and each room's request.
- **Upgrade:** with no network configured nothing is switched. The config stays at version 3 and the new
  keys are optional. `state.json` moves to version 5 (a version 4 file is migrated, every network off).
  **A downgrade to 0.7.x needs the app's backup restored**: 0.7.x cannot read `state.json` version 5, and
  it refuses the new config keys (written in full the first time 0.8.0 saves the config). Take a backup
  before upgrading.

## 0.7.0

- Child lock. Each room holds its valves' `child_lock` to a policy: `off` (the default; the lock is never
  touched), `always`, or `when_away` (locked while the house is Away or Vacation, unlocked while it is Home).
  A locked valve ignores its knob and buttons; changes through Home Assistant or Zigbee2MQTT still work.
- The policy is set per room (`rooms.<area>.child_lock`), per schedule (`schedules[].child_lock`) or for the
  house (`settings.child_lock`, `off` unless set). A room takes the first one set: room, schedule, house. There
  is no setting per valve; a valve that needs its own policy goes into a room of its own.
- The valve's own lock is saved when a policy first applies, with no write, and put back when the valve
  leaves Heatmaster's management. Under `off` the lock is never written and the saved lock is dropped. A valve
  moved into another managed room follows that room's policy instead of being released. A lock undone in
  Zigbee2MQTT is written again, and again after a rejoin or a Home Assistant restart. "Stop writing" holds the
  writes.
- Lock writes have a write budget of their own, so they never delay a heating write. With many Away/Home changes
  in a short time a valve may stay unlocked while you are away, but it is unlocked promptly when you come home.
- A lock undone three times within 24 hours, by a person too, raises the problem "does not keep its child lock"
  (the same rule as for `open_window`).
- Home Assistant: the select "Child lock" on the Heatmaster device (house) and on each room's device
  (`Default`, `Off`, `Always`, `When away`), both config changes. The page shows each room's policy and where it
  comes from, and each valve's lock.
- **Upgrade:** the config stays at version 3 and the new key is optional; with no policy set nothing is written
  or saved. `state.json` is unchanged. **A downgrade to 0.6.x needs every policy unset and no `child_lock`
  original left in the ledger.** 0.6.0 also refuses the config's `settings.child_lock` key (written at every
  config save from 0.7.0) and a saved `child_lock_setting` change, so restore the app's backup, as for 0.6.0.
  Take a backup before upgrading.

## 0.6.0

- The house has a mode: Home, Away or Vacation. Presence comes from Home Assistant:
  `settings.house_modes.presence` lists `trackers` (person, device_tracker, group, binary_sensor,
  input_boolean), `home_zones` (default `ha:zone.home`, matched by the zone's friendly name) and
  `keep_home` entities. Unavailable, unknown or missing trackers are ignored (a missing one raises
  `tracker_missing`); keep-home wins; when no tracker reports or the link is lost the last verdict holds
  10 minutes and then the house counts as occupied. After a Home Assistant restart arrivals and
  departures are read from Home Assistant's history. With no trackers nothing changes.
- Away starts after the house has been empty for `away.delay_min` (default 30), outside
  `away.quiet_hours`, and ends at once on an arrival. Rooms are held at `away.target` (default `eco`) by
  mode, and `away.notify` sends a notification.
- Vacation: a planned range (`YYYY-MM-DD HH:MM` to `YYYY-MM-DD HH:MM`, house time zone) holds whatever the
  trackers say, and Away that has lasted `vacation.after_away_h` (default 24, or `off`) becomes Vacation.
  It is held by the valves' own days, flat at `vacation.target` (default `frost`), written ahead like a
  season change. A start or end day that would need more than six
  points keeps its normal day (the warm side). An open Vacation writes tomorrow's slot flat from 23:00
  and restores yesterday's at 00:02 (up to two day writes per valve per night).
- Each schedule sets, in `house_modes`, what its rooms do in Away and in Vacation: `follow`, `ignore`, a
  preset or degrees. A person's change follows `house_mode_change` (`resume_heating` or `ignore`), on the
  house and per room.
- A mode can be forced (select, or `POST /api/house/mode`) until the next presence change or until
  cleared (`house_modes.forced_until`). The vacation range is set with `POST` and cleared with `DELETE`
  on `/api/house/vacation`.
- Home Assistant: the select "House mode", the sensor "House mode", "Occupied" (binary sensor) and the
  text "Vacation" on the Heatmaster device; per room the select "Change while away" and the attribute
  `house_mode` on the climate entity. The page header shows the mode and has a vacation range control.
  The problems `tracker_missing` and `zone_missing`.
- **Upgrade:** the config stays at version 3 and every new key is optional. `state.json` moves to
  version 4 by itself. **A downgrade to 0.5.x needs "Start over"** (and the app's backup restored for the
  config's new keys). Take a backup before upgrading.
- Known limits: an open Vacation costs up to two day writes per valve per night (minutes each on a
  TRV-ZBT); zones are matched by friendly name, so a renamed zone stops matching; there is no calendar
  trigger.

## 0.5.0

- The heating follows the season: `winter`, `autumn_spring` and `summer`, by date ranges (1 Dec, 1 Mar,
  1 Jun and 1 Sep by default, `settings.seasons.starts`), changing at 00:00 in the house time zone.
  Each schedule sets, per season, `default` (its week), `off` or a week of its own (`seasons` on the
  schedule). A week of its own opts the schedule in: in Summer such rooms heat to it. Missing: Summer
  is `off`.
- Days are written ahead: each weekday of a valve holds the day of the season in force on that
  weekday's next date, so a season changes in the middle of a week with no write at midnight. Only the
  days that differ from the valve's are written.
- The TRV-ZBT's days are read back from Zigbee2MQTT (schedule edit group 3), and compared day by day.
  A valve that reports another edit group is given group 3 again. A factory-fresh TRV-ZBT now takes
  about 1.5 hours to join.
- A season can be forced until the next date boundary, from Home Assistant (the select "Season") or
  `POST /api/season` with `{"season": "auto"|"winter"|"autumn_spring"|"summer"}`. `auto` clears it.
- In Autumn/Spring an outdoor gate turns heating off when it is warm outside: `settings.seasons.outdoor`
  with a `weather` or `sensor` source, the aggregate (`average` or `min`) over `window_h` hours,
  `threshold_c` and `hysteresis_c` (10 and 2 °C by default) and `fallback` (`on`, `off`, `keep`) for no
  data. The gate is tracked all year and applied only in Autumn/Spring. At each Home Assistant load
  the last window is read from the recorder; if it answers nothing the gate starts from the current
  value. The problems `outdoor_unavailable` and `outdoor_source_missing`.
- A room held off by the season is written by `season_off` (house and room): `action` (`frost_heat`,
  default, or `off`), `target` and `manual_change`. A running override keeps heating until its own end
  rule. `resume_heating` (default) counts a person's change; `ignore` gives the valve the hold again.
  With `action: off` a TRVZB's knob does nothing.
- Home Assistant: "Season" (select), "Active season", "Heating allowed" and "Outdoor temperature" on
  the Heatmaster device; per room the selects "Season off action" and "Change while season off" and the
  attribute `season_hold` on the climate entity. The page shows the season, the gate and each room's
  hold.
- **Upgrade:** every schedule is `off` in Summer, so **rooms are held off from 1 June** unless their
  schedule has a Summer week; there is no outdoor source, so Autumn/Spring acts as Winter. The config
  stays at version 3. `state.json` moves to version 3 by itself. **A downgrade to 0.4.x needs the app's backup
  restored:** 0.4.x cannot read `state.json` version 3, `settings.seasons` or `settings.season_off`
  (written once 0.5.0 saves the config) or a saved `season_off_setting` change. Take a backup before
  upgrading.
- Known limits: the weather entities report the nearest station; forcing a season writes up to seven
  days to each valve; a TRV-ZBT knob heard in the same tick as a day write at 00:02 is put back; a lost
  TRV-ZBT day write whose echo entered Zigbee2MQTT's cache looks written until the 24-hour ask.

## 0.4.0

- A room drops into open-window mode while a window is open: its valves are held in `heat` at the `frost` preset
  (or in `off`, setting `action`). The room's thermostat keeps running underneath; when the window is closed the
  valves get what it says then. Any open contact opens the window, all closed close it, after a debounce
  (30 s to open, 60 s to close).
- Contacts are `binary_sensor` entities listed in a room's `contacts`, or labelled `heatmaster_window_sensor`, kept
  in step with the config both ways like temperature sensors. A contact unavailable for 30 minutes counts as closed
  and shows the problem `contact_unavailable`.
- A fast fall of a room's temperature (0.4 °C within 20 minutes on one sensor, by default) also opens the window.
  It ends after 30 minutes (`fixed`) or when the temperature stopped falling (`stopped_falling`). A new trigger
  within 60 minutes joins the same opening.
- An opening holds a room for at most 2 hours by default (`limit_min`). Then the room heats again (or stays at
  freeze protection, `after_limit`), a Home Assistant notification is created and the problem
  `window_open_too_long` is shown, until the opening ends. A limit reached while Home Assistant is down is announced
  once it is back. A notification Home Assistant rejects is not retried.
- A person's change during an opening (`manual_change`): `resume_heating` (default) counts whatever value it lands
  on, applies it to the thermostat and suspends the opening, which then runs no limit; `ignore` gives the valve
  open-window mode again, and a command from Home Assistant or the page waits until the window closes. With
  `action: off` a TRVZB's knob does nothing.
- The valves' own window detection is switched off in rooms Heatmaster watches (`valve_detection`: `off_when_watched`,
  `always_off`, `leave`). `leave` leaves a valve as it is, including an OFF written earlier.
- Every window behaviour is a setting for the house (`settings.window`) and for a room (`window`), 18 in all.
- Home Assistant: per room a `binary_sensor` "Window" (attributes `triggers`, `open_contacts`, `since`, `suspended`,
  `limit_reached`), two switches and four selects, and the attribute `window` on the climate entity.
  The page shows the window in the room's status.
- **Upgrade:** detection by temperature is on and the valves' own detection is off in every room with a sensor.
  `state.json` moves to version 2 by itself. **A downgrade to 0.3.x needs the app's backup restored:** 0.3.x cannot
  read `state.json` version 2, the saved `open_window` originals or `settings.window`.
- Known limits: a Heatmaster write in flight when a valve moves to another area may be taken for a person's change
  in the new room; window writes have no priority in the write budget (up to 30 minutes with an empty one); the drop
  rule is tuned on one room's sensor; the valves' own detection in rooms Heatmaster does not watch may change a
  valve's mode (not measured). Contacts are named by entity id on the page.

## 0.3.1

- After a start, a valve whose request budget is empty is still asked to report once, without a token, at most once
  every 30 minutes per valve (kept in `pacing.json` as `freeAskAt`). A change made on a valve while Heatmaster was
  stopped is seen at once instead of after up to 30 minutes, and the room leaves `unverified` sooner. Writes keep the
  saved budget. A restart loop can now send a valve up to 6 + 2 × 48 requests a day instead of 6 + 48.

## 0.3.0

- Each room is one thermostat with a state: following its schedule, an override, or off. Heatmaster now sets
  the valves' mode: `auto` on the schedule, `heat` at the target for every override, `off` for a room that is off.
  A valve left in an override stays in `heat` while Heatmaster is down, and an override that ran out in the
  meantime ends at the next start.
- An override ends by a rule: at the next schedule change (the default), after a set time (`timer`, 120 minutes by
  default, 15 minutes to 24 hours) or never (`manual`). Config keys `override_end` and `override_duration_min`
  in `settings` and in a room's entry. A boost is the `boost` preset for 30 minutes.
- A change made on a valve (knob or button), on the room's climate entity or through the API becomes the room's
  state, and the room's other valves follow. A write is confirmed by reading it back; a later difference that no
  expected state explains is a person's change. The rules differ for the TRVZB and the TRV-ZBT. After an
  override or off starts, no mode or setpoint is written to the room for 10 seconds. A repeated command with
  the same target and rule does not move its end. The known limits are in the README, including a lost or late
  TRV-ZBT schedule write that can show up as a phantom override.
- A valve that joins a room, moves to another, or is managed again after its release began is taken over: it is
  written what the room wants, and what it showed before is not adopted. So is every valve at the first start of
  0.3.0 and after Start over.
- Home Assistant gets a `climate.heatmaster_<room id>` entity per room (`auto`, `heat`, `off`; presets `comfort`,
  `eco`, `frost`, `boost`), and two selects: "Override ends" and "Schedule".
- Frost protection is written on every managed valve: the room's `frost` preset, limited to the valve's range.
- The page shows each room's state, where it came from and a "Resume schedule" button.
  API: `POST` and `DELETE /api/rooms/<id>/override`, `POST /api/rooms/<id>/off`, `POST /api/thermostats/reset`.
- Room states and what each valve was seen to confirm are kept in `state.json`. If it cannot be read, no mode or
  setpoint is written to any valve and the page offers Start over.
- Release gives back a valve's mode and frost protection, and its setpoint only when the original mode was
  `heat`. **Valves joined before 0.3.0 keep their mode, setpoint and frost protection on release.**
- The problem `valve_not_auto` is removed.

## 0.2.0

- Rooms come from Home Assistant: every area that holds a supported valve is a room (the label `heatmaster_ignore` opts an
  area out). New rooms join, and changes to managed rooms are written, with no Apply. Config document version 3: a
  `default_schedule` and `rooms` keyed by area id, with no valve lists. A stored version 1 or 2 config is converted
  (the old file is kept as `config.v<old>.json`), and the first start after it holds writes.
- Heatmaster keeps schedule labels (`heatmaster_schedule_<id>`) on areas and `heatmaster_temp_sensor` on sensors in step with
  its config, both ways; edits made in Home Assistant show as "changed in Home Assistant". A plain container's token must
  belong to an administrator.
- A valve that cannot join waits as pending and never holds up other valves; unknown originals are accepted only by
  pressing "Accept unknown originals". While Home Assistant is down, rooms are frozen on the last known areas.
- Each room, once, takes its sensors from `room_temperature_sensor` when it first exists, also a room that joins
  later. A valve that both Home Assistant and Zigbee2MQTT lost can be forgotten from the page.
- Rollback is now: label the areas `heatmaster_ignore`.

## 0.1.1

- A schedule's week is written as blocks of days: `days` is a list of day names or `all`, `weekdays` or `weekend`,
  and `temperature` maps times to temperatures. Config document version 2; a saved version 1 config is converted.
- The write budget is kept across restarts (`pacing.json`), so a restart loop cannot exceed it.
- A release ordered while the clock ran fast starts at once.
- Home Assistant entities have explicit names and stable ids (`sensor.heatmaster_<room>_temperature`, …).
- An "Ask to report" from the page counts toward the 2 s spacing between requests to one valve.

## 0.1.0

- First version: rooms, shared schedules, weighted room temperatures and original sensor settings for Sonoff TRVZB and TRV-ZBT valves through Zigbee2MQTT.

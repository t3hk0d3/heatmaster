# Heatmaster

Manages Sonoff radiator valves (TRVZB, TRV-ZBT) through Zigbee2MQTT: shared schedules, weighted
room temperatures, a thermostat for each room with temporary changes, and every problem shown in its
own web page and in Home Assistant.

## What Heatmaster is

Heatmaster runs the week's schedule on each valve itself (onboard) and feeds each valve a weighted
room temperature taken from the room's sensors in Home Assistant. Since 0.3.0 each room is also one
thermostat, and Heatmaster sets the valves' mode (see [The room thermostat](#the-room-thermostat)).
Since 0.4.0 a room drops to freeze protection while a window is open (see [Open windows](#open-windows)).
Since 0.5.0 the heating follows the season: a schedule can run a week of its own in each season, Summer
is off unless a schedule opts in, and a warm spell in Autumn/Spring turns heating off (see
[Seasons](#seasons)). Since 0.7.0 it can hold each room's child lock (see [Child lock](#child-lock)). Since 0.8.0 it decides
when the house needs heat and can switch one or more heat sources (see
[Heat demand and heat networks](#heat-demand-and-heat-networks)).
Since 0.11.0 the page is a panel for the whole household: everyone can read it and change a room's
temperature, and administrators set the rooms up (see [The web panel](#the-web-panel)). Since 0.13.0 a
calendar in Home Assistant can plan a vacation (see
[A vacation from a calendar](#a-vacation-from-a-calendar)).
Every problem it detects is shown on its page and as Home Assistant entities. It runs as a Home
Assistant app (add-on) or as a plain container.

**Home Assistant decides which rooms exist and which valves are in them.** Heatmaster's config
keeps what Home Assistant has no notion of: the schedules, which schedule a room uses, its sensors
with their weights, and its presets. See [Rooms come from Home Assistant](#rooms-come-from-home-assistant).

It needs Zigbee2MQTT with the **`last_seen` option on**. Without it no valve is managed, and the
page says why.

## Install as an app

1. Home Assistant with Supervisor 2026.10.4 or newer, and the Mosquitto broker app installed and
   started.
2. Add this repository to the app store: `https://github.com/t3hk0d3/heatmaster`.
3. Install Heatmaster and start it.
4. Open "Heatmaster" in the sidebar. Every Home Assistant user can open it; what a user may change
   depends on their role, see [The web panel](#the-web-panel).

The app takes the broker's address and login from the Supervisor, and reaches Home Assistant
through the Supervisor's proxy. Its two options, the Zigbee2MQTT base topic and the MQTT discovery
prefix, are left at their defaults unless you changed them in Zigbee2MQTT or Home Assistant.

## Install as a plain container

Use [packaging/docker-compose.yml](packaging/docker-compose.yml). Its comments carry the notes:

- Make the password hash with `caddy hash-password`, and write every `$` of it as `$$` in the file.
- Never publish ports 8099 or 3000.
- Never run the container with host networking: the API on 127.0.0.1:3000 has no login and would
  be open to every process on the host.
- Never attach the container to a network in which another container can take the address
  172.30.32.2: the ingress listener admits that address without a password.
- Put TLS in front when the page is reached from outside the home network.

The page is on port 8080, behind the login (`UI_USER`, `UI_PASSWORD_HASH`). With neither variable
set the listener is off. The variables are `MQTT_URL` (`mqtt://` or `mqtts://` only, no login
inside it), `MQTT_USERNAME`, `MQTT_PASSWORD`, `HA_URL` and `HA_TOKEN` (both or neither), and the
optional `Z2M_BASE_TOPIC`, `DISCOVERY_PREFIX`, `DATA_DIR` (default `/data`), `PUBLIC_DIR` (default
`/config`) and `HEATMASTER_PORT`. Bad values end the container with exit code 78 and a line for
each fault. Without a Home Assistant link the config must name `timezone`; a config without one
is refused. The link is also required to manage any room: see
[Rooms come from Home Assistant](#rooms-come-from-home-assistant).

**The token must belong to an administrator.** Heatmaster writes labels (see [Labels](#labels)),
and Home Assistant refuses label writes from a token whose user is not an administrator. With any
other token rooms still work, but every label write fails and a problem says so. The app gets an
administrator's rights from the Supervisor; only a plain container needs this care.

## The web panel

Since 0.11.0 the page is a panel. It is the app's sidebar entry in Home Assistant, and port 8080 of a
plain container. The earlier page is kept as the **Classic page** (`classic.html`, from the panel's admin
menu) until the panel has all its tabs: Rooms came in 0.11.0, Schedules in 0.12.0, Seasons and modes and
the House settings in 0.13.0. The heat source, and the buttons that mend a problem, are still on the
Classic page; their tabs are next.

### Who can do what

There are two roles. Every request has one:

- **Admin.** A visitor of the password listener (port 8080, with `UI_USER` and `UI_PASSWORD_HASH`),
  and a Home Assistant user who is an administrator and opens the panel through the sidebar. The
  Supervisor tells the app who the user is, but not reliably which group they are in, so the app asks
  Home Assistant for its user list, finds the user by id, and keeps the answer for 10 minutes. The
  `X-Remote-User-Groups` header is never trusted.
- **Family.** Every other Home Assistant user who opens the sidebar entry. Also an administrator when
  Home Assistant cannot be reached or does not list them: the app fails closed. Since 0.13.1 a panel that
  is already open keeps an administrator's pages while the role cannot be checked, for example while Home
  Assistant restarts, so nothing typed is lost. The app refuses to save until it can check the role again.
  The panel says that this is the reason and that the changes stay, and asks for the role again by itself.

A family member can open the panel and see every room and schedule, and the settings of the Seasons and
modes tab. They can change what a household changes day to day: a room's temperature (set, boost, off,
resume the schedule, its room options), the house mode and the vacation range, ignoring an event of the
vacation calendar, the season and the house child lock. The parts that change the setup are admin-only and shown locked: room setup, the
schedules, the settings of Seasons and modes, adding a room or a valve, the YAML editor and the config,
releasing and forgetting valves, arming a heat network, resync, diagnostics and restoring originals. The
House settings page opens for an admin only. Roles are fixed; making them configurable is planned.

Everyone who can open the panel can also see who is tracked and where they are, as "At home", "Near home"
or "Not home", and the title and dates of the calendar event that plans the vacation.

When there are problems, the header of every page shows their number, such as "Problems: 2". It opens the
list of them all, the worst first, for everyone; one that belongs to a room leads to that room. A link
opens the new page at its top, and Back returns to the place where you were.

**When the connection to Heatmaster is lost,** a notice at the top of every page says that the values may be
old. It stays in view while you scroll, until current values are back. Since 0.13.1 the panel also notices a
connection that went dead without a word, for example while a phone slept: after about 75 seconds without a
sign of life it connects again by itself.

**When an answer does not come,** the panel gives up after 30 seconds and says so. What you sent may still
arrive, so look at the room before you send it again. "Add room" and "Add valve" close by themselves if the
valve turns up in its room after all.

### The Rooms tab

- **Rooms** as cards or tiles, each with its temperature, target, state ("Following the schedule",
  "Set to 21 °C until 18:00") and its problems. A badge says what the room does or what holds it:
  "Heating", "At target" (a reading no more than 0.5 °C under the target), "Below target",
  "Changed", "Window open", "Away", "Vacation", "Season off", "Off", "No reading", "Not managed" or
  "Problem".
- **"Set house mode"** opens a panel with the house mode and the vacation. Choose Auto, Home, Away or
  Vacation and how long it lasts, then press "Save mode"; the panel says before you save what ends the
  mode. Away and Vacation cool the rooms at once. So the panel first says how many rooms go to which
  temperature, which ones do not, and who is home now, and the button then says "Set Away now" or "Set
  Vacation now". "Plan dates instead" leads from there to the dates of a trip.
- **"Planned vacation"** in the same panel has its own dates, "From" and "Heat again from", with "Save
  vacation" and "Clear vacation". It says to which temperature the rooms cool, what ends the vacation, and
  what follows: with trackers, and unless only an arrival ends the vacation, the house is heated for at
  least 4 hours after "Heat again from", and then goes to Away or Vacation if nobody is back (see [When a
  planned vacation ends](#when-a-planned-vacation-ends)). If a mode set by hand leaves no such hours, it
  says that too. While the vacation runs and nobody is home, it says beside "Clear vacation" how long the
  house is heated once you clear it. It asks before it saves a vacation that starts now or earlier, as the
  rooms cool down at once, and one that a mode set by hand would keep from beginning. A Home until
  presence changes may end before the vacation begins, so with trackers the panel does not ask because of
  it. It says that such a Home lasts through the vacation if it is still in force at its start, and how to
  avoid that. "Close" asks when something is not saved. "From the calendar" appears when an event plans a
  vacation: its title, its dates, what starts and ends it, and "Ignore this event". The panel also says
  when Away is about to end after an arrival, and when someone near home interrupts Away or Vacation. See
  [House modes](#house-modes).
- **A notice above the rooms** says when something concerns the whole house: writes are stopped, a
  link is down, the rooms are frozen or the config cannot be read.
- **A note about a vacation** appears here after a planned one has ended with nobody home, and says until
  when at least the house is heated and what follows. It appears a day before one set by hand begins, and
  while a planned one goes on although someone is home. It also says when a Home set by hand heats the
  house during a vacation, and from a day before that it will if it is still in force at the start. For a
  trip from the calendar it says the second only when Home was set in an empty house. Both times it says
  how to avoid that. It says when an Away or Vacation until Auto goes on with people home, and when a mode
  until Auto keeps a planned vacation from beginning, however far ahead that is. Without trackers it says
  at any distance that a Home lasts through a vacation.
- **A room's page**, for everyone: its worst problem, and while the house mode or the season decides its
  target, why, with a link to where that is changed ("Change house mode", "End or change the vacation" or
  "Change season"); its valves, with their firmware and what sensor each one reads; its sensors, with
  those that are "left out"; its contacts; its options, with a link to its schedule; and the house child
  lock.
- **The quick change sheet.** Pick a target or a preset, and when it ends (the next schedule change,
  a time span, a time of day, or until cancelled), or turn the room off or resume the schedule. Each
  preset shows the temperature it has in this room.
- **Room setup** (admin): the limits of a change, the longest change, whether the room follows the house
  modes, its heat network, whether it counts for the heat request, its own presets, and its sensors and
  contacts, picked from Home Assistant's entities.
- **Add room** (admin): pick a Home Assistant area, or create one. Areas that are rooms already and
  areas with the label `heatmaster_ignore` are listed too, but cannot be picked. **Add valve** (admin)
  puts a valve into a room.
- **The admin menu** (the gear, admin): "House settings", "Edit config as YAML", "Download diagnostics",
  "Turn off dry run" while dry run mode is on, and "Classic page".

### The Schedules tab

Everyone can look at the schedules; only an administrator can change them.

- **The list** shows each schedule with its week, the rooms that use it and whether their valves are up to
  date. A schedule with a week of its own for the current season shows that week.
- **A schedule's page** opens on the week that applies now and marks it "now". While Away, Vacation or the
  season holds the rooms, it says so instead. Some valves may not have the current settings yet; then it
  says how many do.
- **Two editors for one week.** "Presets" shows the days as slots of Frost, Eco and Comfort.
  "Advanced" shows a curve with points to drag, and a table for exact times and temperatures. Both change
  the same draft, so you can switch between them. On a touch screen tap a point first, then drag it.
- **Days** can be split off, joined and copied in Presets. Days that still have the same plan are joined
  again when you save.
- **Seasons, Away, Vacation and child lock.** For each season a schedule follows the default week, has a week
  of its own or turns the heating off. Away, Vacation and the child lock follow the house or have a setting
  of their own (see [What each schedule does](#what-each-schedule-does)).
- **New, Rename, Duplicate, Assign to rooms, Make default, Delete.** A dialog that moves rooms to another
  schedule names them, and where they go, before you confirm. The first schedule of a house becomes its
  default. A schedule in use cannot be deleted.

**When two administrators edit at once,** the panel puts both changes together, day by day for a week and
preset by preset for a room, and asks only about what both changed. If a value that your choice follows has
changed meanwhile, such as the default week, the first Save stores nothing and shows the new value.
**When the answer to a save is lost,** the panel says that the change may already be saved, looks it up,
and says which it was. Room setup works the same way.

### The Seasons and modes tab

Since 0.13.0. The season and the house mode in the strip at the top of the page lead here too. Everyone
can set the season or the mode by hand, plan a vacation and ignore a calendar event here. The settings are
read-only for the family, and an administrator changes them.

- **Season.** Which season it is, why, and what comes next. Choose Auto, Winter, Autumn/Spring or Summer
  and press "Save season"; before you save, the page says until which date it will last. If the heating is
  off in that season, it also says in how many rooms and the outdoor temperature, if there is one, and it
  asks first when a room that is heated now would go off. Below are the season dates on a strip of the
  year. Drag an edge, move it with the arrow keys, or set the date below the strip. "Add a change date"
  makes another date.
- **Autumn and spring rule.** The outdoor source, the two temperatures "Allow heating below" and "Turn off
  again above", and how the outdoor temperature is taken. "Right now" shows the value, the number of samples
  and what the rule says. The second temperature is stored as its distance to the first, `hysteresis_c`. See
  [The outdoor gate](#the-outdoor-gate).
- **Out of season,** under Advanced: what a room does while the season keeps the heating off.
- **House mode.** The same controls as under "Set house mode" on the Rooms tab. The setting "By default, a
  mode set by hand lasts" is what the choice beside the mode starts with. It does not change a mode that is
  set already.
- **Who counts as home.** The trackers, each with where it is and what it counts as now, and the entities
  that keep the house occupied. The page also says what happens to someone who is at home without a tracked
  phone. Then the home zones, the near-home zones and what a tracker that stops reporting counts as.
- **Away** and **Vacation.** Their delays and temperatures, the quiet hours, how a planned vacation ends,
  and the vacation calendar with the event it found, or a warning when no event has the text in its title. It
  also says when there is no current reading of the calendar.

### House settings

Since 0.13.0, for administrators: the gear, then "House settings". The settings are the keys under
`settings` and the house's `presets` in the config, in these groups: "Presets", "Changes by hand",
"Windows (house defaults)", "Notifications", "House" and "Advanced". Changing them here or in the YAML
editor is the same.

- **A changed preset** changes every schedule and room that uses it, except rooms with a temperature of
  their own for it.
- **Push critical problems to** lists Home Assistant's notify services, so you need not type their names.
- **Dry run mode** is here too (see [Dry run mode](#dry-run-mode)). Its button asks, acts at once and is not
  part of what you save.
- **The heat source** is not here yet: its networks, outputs and arming are on the Classic page and in the
  config editor.

Both pages keep your changes until you press Save, and ask before you leave with some unsaved. Two
administrators who edit at once are handled as on the Schedules tab.

### Room settings added in 0.11.0

All are optional keys of a room entry in the config; the panel's room setup writes them.

- `limits: { min_c, max_c }`: the lowest and highest target an override may have, each 4 to 35 °C in
  steps of 0.5, with `min_c` at most `max_c` (`limits_invalid` otherwise). A target outside them is held
  to them, whoever asks: the panel, the room's climate entity or the API. The limits must lie inside the
  range of the room's valves (`limits_outside_valves` otherwise). Presets are not held to the limits,
  only to the valves' range, and `heat` in the climate entity uses the limits.
- `override_max_h`: the longest an override may last, in whole hours from 1 to 168. Also a key of
  `settings`; a room without one takes the house value, and with neither there is no cap. It caps an
  override, never `off`, and counts from when the override started.
- `house_modes`: `follow` (the default) or `ignore`. A room that ignores them stays on its own
  schedule while the house is Away or Vacation. It is always written to the config.
- `contacts[].role`: `window` (the default) or `inner_door`. An inner door is shown on the room but
  never opens a window and is never reported unavailable; its battery is still watched. It is always
  written.

```yaml
settings:
  override_max_h: 24
rooms:
  bedroom:
    limits:
      min_c: 16
      max_c: 24
    override_max_h: 8
    house_modes: ignore
    contacts:
      - ref: ha:binary_sensor.bedroom_window_contact
        role: window
      - ref: ha:binary_sensor.bedroom_door_contact
        role: inner_door
```

An override may also end **at a time**: the API takes `"end": {"rule": "timer", "until": "<ISO
instant>"}` (an instant with `Z` or an offset, and no `durationMs`), and the room runs a timer to it. A
time that is not after now, past the room's longest override, or more than 7 days ahead in a room
without a longest override, is refused (`override_until_invalid`).

## Rooms come from Home Assistant

A **room** is a Home Assistant area that holds at least one supported valve. A room's valves are
the supported valves whose Home Assistant device is in that area. Its id is the area's id
(`area_id`), and its name is the area's name. An area with only sensors is not a room.

- **Opt out:** put the label `heatmaster_ignore` on an area. Its valves are given back (released)
  and it is no longer a room. Heatmaster only reads this label and never creates it.
- **No Apply for rooms.** A new room joins, and a change to a managed room (a valve moved in or
  out, a renamed area, a schedule or a sensor changed through a label) is written by itself, a few
  seconds after Home Assistant reports it. Several edits in a burst count as one change.
- **A valve that is not in a room** is listed under "Other valves" with the reason: its
  device has no area, its area carries `heatmaster_ignore`, or Home Assistant has no device for it
  (Zigbee2MQTT's Home Assistant discovery is off, or the device was deleted). A valve that Home
  Assistant has no device for stays in its previous room and shows a problem; it is never
  released for that. When Zigbee2MQTT does not list it either (the valve was removed), the page
  offers **Forget** for it: its record is dropped and it leaves the room.
- **A valve that cannot join yet waits as pending** and is tried again every tick (30 seconds). The page lists
  it with the reason (not yet reported, cannot be reached, the saved originals cannot be read).
  One pending valve never holds up another valve or room.
- **While Home Assistant is down,** or not yet loaded after a start, rooms are frozen on the last
  membership Heatmaster saved: no valve joins or leaves a room, while schedules and temperature
  pushes go on as usual. The page and a problem say so. Since 0.13.1 Heatmaster asks Home Assistant for a
  sign of life every minute, so a connection that is dead but was never closed is noticed after about two
  minutes, and Heatmaster connects again. With a very slow Home Assistant the link can drop and come back
  because of that, and the rooms are frozen for those seconds.
- **The Home Assistant link is required.** Without `HA_URL` and `HA_TOKEN` no room is managed and
  a problem says so; the server still starts.
- **With no schedule in the config nothing is managed:** no joins, no releases, no label writes or
  pulls. The rooms are listed and a problem asks for a schedule.

## The room thermostat

Since 0.3.0 each room behaves as one thermostat, as in the tado app. Heatmaster now **sets the
mode** of every valve it manages (`auto`, `heat` or `off`); earlier versions never did.

### Room states

A room is always in one of three states:

- **Schedule.** The room follows its week. The valves are in `auto` and run the week they hold.
- **Override.** The room is held at one temperature, until an end rule ends it. The valves are in
  `heat` at that temperature.
- **Off.** The valves are in `off`; a valve's own frost protection keeps it above its frost
  temperature. It ends by the same rules as an override.

When an override or off ends, Heatmaster writes `auto` and the valves take the schedule's current
value. **Every override is held in `heat`, whatever its end rule.** If Heatmaster is down when an
override should end, the valves stay at the override's temperature until it is running again; an
override that has already run out is ended at once at the next start.

A new override replaces the current one. A command that repeats the current state (same target and
same end rule) changes nothing, and its end time is not moved. A target is limited to the room's
range: the narrowest setpoint range of its valves (TRVZB 4 to 35 °C, TRV-ZBT 5 to 30 °C).

### End rules

| Rule          | Ends                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next_change` | At the first point of the room's week that is more than 10 minutes away. A change made 2 minutes before a point lasts until the one after it. If that point has the same target, the override still ends there. |
| `timer`       | After a set time.                                                                                                                                                                                               |
| `manual`      | Never; the room stays as set until it is resumed ("until you cancel").                                                                                                                                          |

The house default is `next_change`, and a timed change lasts 120 minutes. Both can be set for the
house and for one room in the config; a duration is whole minutes from 15 to 1440 (24 hours):

```yaml
settings:
  override_end: next_change # next_change, timer or manual; the default
  override_duration_min: 120 # 15 to 1440; the default
rooms:
  bedroom:
    override_end: timer
    override_duration_min: 60
```

A room's entry wins over `settings`. A change may also carry its own rule and duration, through the
API (below). **A boost** is an override at the `boost` preset (23 °C unless you changed it) for 30
minutes, whatever the room's rule. Presets (`comfort` 20, `eco` 17, `frost` 7, `boost` 23) are
those of the config, for the house and per room; an override may name one or give a temperature.

### Where a change can be made

- **A valve.** Turn the knob or press the button: Heatmaster takes it as the room's new state, with
  the room's end rule, and brings the room's other valves to match. See [Changes made on a
  valve](#changes-made-on-a-valve).
- **The room's `climate` entity in Home Assistant** (below).
- **The API.** `POST /api/rooms/<id>/override` with `{"target": 21}` or `{"preset": "eco"}` and an
  optional `"end": {"rule": "timer", "durationMs": 3600000}`; `DELETE /api/rooms/<id>/override`
  returns the room to its schedule; `POST /api/rooms/<id>/off` turns it off (it takes `end` too).
  `durationMs` is whole minutes in milliseconds, 15 minutes to 24 hours.
- **The panel** (see [The web panel](#the-web-panel)). Each room shows its state ("Following the
  schedule", "Set to 21 °C until the next schedule change", "Off until …") and where the change was
  made. The quick change sheet sets a target or a preset with an end, turns the room off, or resumes
  the schedule.

A change made in one place shows in all the others.

### The climate entity and the two selects

Each room's device in Home Assistant gets, with MQTT discovery:

- **`climate.heatmaster_<room id>`** ("Thermostat"). Its `current_temperature` is the room's
  temperature and its `temperature` the current target. `hvac_mode` is `auto` on the schedule,
  `heat` in an override and `off` when off. Setting `auto` resumes the schedule, `off` turns the room
  off, and `heat` starts an override at the schedule's current value (an override already running
  is left as it is). Setting a temperature or a preset (`comfort`, `eco`, `frost`, `boost`; `none`
  when there is none) starts an override with the room's end rule; `boost` lasts 30 minutes. The
  range is the room's, in steps of 0.5 °C. Its attributes are `rule`, `ends_at`, `origin` (a
  valve's name, `climate` or `api`), `next_change_at` and `next_target`.
- **`select.heatmaster_<room id>_override_end`** ("Override ends"): "Next schedule change", "For a
  set time" or "Until cancelled". It sets the room's end rule, which is a change of the config
  (a new revision), so choosing it just before setting a temperature picks the rule for that
  change.
- **`select.heatmaster_<room id>_schedule`** ("Schedule"): the schedule's name. It is a config
  change too, and the area's schedule label follows it (see [Labels](#labels)).

(A room's id has `-` replaced by `_` in entity ids.) The valves' own Home Assistant entities from
Zigbee2MQTT are left alone; a change made on them is taken like a knob.

### Changes made on a valve

Heatmaster writes a valve, then reads its reports until the valve shows what was written. That is
how a write is **confirmed**. After that, a report that neither the confirmed state nor a write
still waiting for its confirmation explains is a person's change, and becomes the room's state:

- mode `off`: the room is off;
- mode `auto` on a valve that was confirmed in another mode: the room returns to its schedule;
- a setpoint: an override at that target;
- mode `heat` with no new setpoint: an override at the room's current target.

If several valves change in one tick, the newest report wins. A write that never matches is a
communication failure, not a person's change: it is retried, and the problem "Valve {name} does not
keep its {setting}" is shown. Heatmaster never undoes a change made on a valve or in Home Assistant, with one
exception: a restart [after a full disk](#when-the-disk-is-full).

The two models behave differently, so the rules differ:

- **TRVZB.** The knob's first click switches the valve to `heat` at its last manual setpoint, and
  more clicks change it; turning below 4 °C switches it to `off`. In `auto` its setpoint is never
  taken for a person's change (the valve moves it itself at schedule points), so a person shows as a
  change of mode.
- **TRV-ZBT.** The knob changes the setpoint and the valve stays in `auto`; the top button toggles
  `auto` and `heat`. On its schedule, a setpoint that is any value of the valve's own week is the
  valve's doing; any other value is a person's. Heatmaster keeps the week a state was confirmed
  under, so a restart does not make the valve's week unknown.
- In `heat`, which is only used by an override, the setpoint must match exactly on both models.

**A TRVZB in `auto` off its week.** On its schedule a TRVZB is in sync only while its setpoint is a
value its week has in force within 2 minutes of its report. A report less than 10 seconds after a mode
or setpoint write, or less than 2 minutes after a week write, is not judged by its setpoint: the valve
may still be taking it. Nor is a message the valve did not send itself, such as Zigbee2MQTT's echo of
a setpoint set in Home Assistant: the valve's own answer decides, so a person's change is adopted as
before. A TRVZB that stays at another value (`auto` alone does not always move it) is
written `heat` at the value in force and then, on a later tick, `auto`, which takes the week's value.
Both writes are paced like any other, and count as one write when the valve takes them; a valve that
never takes them shows "does not keep its mode and target temperature".

**The 10-second settle.** After an override or off starts, from any source, no mode or setpoint is
written to any of the room's valves for 10 seconds, so a knob turned several clicks, or a slider
dragged, costs each valve one write. A return to the schedule is written at once.

A write that fails on one valve does not stop the others. A valve that cannot be reached gets the
room's state when it next reports, and the room shows as not in sync until then.

**Known limits.** These are the cases Heatmaster cannot tell from its own writes. They are rare.
Each either misses a change made on a valve, or takes a Heatmaster write for one, which puts the
room into an override. Resuming the schedule clears it, except for the limit on a TRV-ZBT's
schedule write, which says what ends it.

- A TRV-ZBT on its schedule turned to a value of its own week changes only that valve until its next
  point. Turned while a changed week is not yet confirmed on it, it is set back once the week is
  confirmed.
- A person who sets a valve to exactly the value Heatmaster sent less than a minute earlier is not
  seen.
- A report that shows a write of the last minute in only one of its two parts is judged on the
  valve's next report.
- Pressing `heat` at a valve without changing its setpoint, while a `heat` write to it is waiting
  for its confirmation, is taken for that write.
- A Heatmaster write that lands more than a minute late may be taken for a person's change.
- A TRV-ZBT turned back to the value that was in force before Heatmaster's `heat` write landed is
  not seen.
- A combined write whose setpoint is lost just as the valve passes a schedule point is taken for a
  person's change.
- **A lost, queued or late TRV-ZBT schedule write.** Since 0.5.0 the valve's days are read back from
  Zigbee2MQTT (see [Days are written ahead](#days-are-written-ahead)), so a day that did not arrive is
  seen and written again. Until a day is confirmed, Heatmaster still keeps the week it wrote before,
  and a point of that week is not taken for a person's change. The residual: a lost write whose echo
  entered Zigbee2MQTT's cache looks written; the valve stays on the old day until the 24-hour ask, and
  shows a false override at an old point whose value is not in the new week. Resuming the schedule
  clears it only until the next such point.
- Heatmaster cannot tell a knob from a write sent through Zigbee2MQTT or Home Assistant. Both show
  as a change made on that valve.

### Taking over a valve

A valve that Heatmaster has not seen confirm a state for its room is **taken over**: nothing it
shows is adopted, and it is written what the room wants (`auto` on its schedule). That is what
happens when a valve joins a room, when a valve moves to another room, when a valve is managed
again after its release began, at the first start of 0.3.0, and after Start over. So a room that
joins always starts on its schedule, whatever mode its valves were left in. Since 0.13.1 every valve is also
taken over at a start that finds saved room states older than what the valves were sent, see
[When the disk is full](#when-the-disk-is-full).

### Frost protection

Heatmaster writes each managed valve's `frost_protection_temperature`: the room's `frost` preset
(7 °C unless changed), limited to the valve's range (TRVZB 4 to 35, TRV-ZBT 5 to 15 °C).

### `state.json` and Start over

The room states, and for each valve the state Heatmaster saw it confirm and the writes sent since,
are kept in `state.json` in `/data`. A missing file means every room is on its schedule and every
valve is taken over. Since 0.4.0 the file also holds each room's open window (see
[Open windows](#open-windows)), and since 0.5.0 the forced season, the outdoor gate and each room's
season hold (see [Seasons](#seasons)), and since 0.6.0 the house mode, the forced mode and the
vacation range (see [House modes](#house-modes)). Since 0.13.0 it can also hold the calendar event that
plans a vacation, with its title (see
[What is saved, and who sees it](#what-is-saved-and-who-sees-it)). A change made on a valve is saved
before any valve is written for it. Since 0.13.1 the heating goes on when that save fails, see
[When the disk is full](#when-the-disk-is-full).

If `state.json` cannot be read, Heatmaster writes **no mode or setpoint to any valve** and judges nothing,
and a problem says so. It does not overwrite the file. The page then offers **Start over**
(`POST /api/thermostats/reset`): the unreadable file is set aside, an empty state is saved, every room
goes back to its schedule and every valve is taken over. Start over is refused while the file can be read.

Since 0.13.0 a damaged calendar part does not make the file unreadable. That part alone is dropped, the
rest is kept, and the log shows the warning `state.json calendar dropped` at the start. Home Assistant
gives the events again. What is lost is which events were ignored, or ended because someone came home, so
one that still runs can start a Vacation again once the house is empty. Ignore it again then.

## Open windows

Since 0.4.0 a room drops into **open-window mode** while a window is open, and goes back to what its
thermostat says once the window is closed. Open-window mode holds every valve of the room at freeze
protection: `heat` at the room's `frost` preset (7 °C unless changed), limited to each valve's range.
It does not touch the room's thermostat, which keeps running underneath: when the mode ends, the
valves are given what the thermostat says at that moment. An override that ran out meanwhile is not
revived. A room whose thermostat is `off` gets no window writes; its opening is still tracked.

### What opens a window

- **Contacts.** A room lists window contacts, which are `binary_sensor` entities of Home Assistant:
  `on` is open, `off` is closed, anything else is unknown. Any open contact opens the window; all
  contacts closed closes it. A contact may be listed in more than one room. Names do not tell a window
  from a door, so each listed contact has a `role`: `window` (the default) or `inner_door`. An inner
  door is shown on the room page, never opens a window and is never reported unavailable; its battery
  is still watched. It is for a door you want to see but not act on.
- **A fast fall of the temperature**, for a window opened too little for its contact to notice (or a
  room with no contact). Each of the room's temperature sensors is watched on its own, and any one
  can trigger. On a new reading of a fresh sensor, Heatmaster looks at the highest value that sensor
  had in force at any moment of the last `within_min` minutes (the value in force `within_min` ago
  counts). If the reading is at least `drop_c` below it, the room enters the mode. The defaults,
  0.4 °C in 20 minutes, come from one room's sensor: on the night of a window opened at 08:08 it
  triggered at 08:22, 14 minutes in, while the usual cooling of that room never reaches 0.4 °C in 20
  minutes.

Details:

- **Debounce.** The mode starts when a contact has been open for `open_debounce_s` (30 s) and ends
  when all have been closed for `close_debounce_s` (60 s). The contact that flickers `off`, `on`, `off`
  within 100 ms when a window closes is absorbed by that.
- **An unavailable or unknown contact** keeps its last known state for `contact_unavailable_min` (30
  minutes). After that it counts as closed, and the problem `contact_unavailable` is shown. A contact
  with no known state at all (for instance after a restart, while it is still unavailable) holds an
  opening for that time before it counts as closed.
- A reading is not used as a reference if it is from before the sensor's last unavailable state, or
  from before the window closed: a drop must be new. Sensor histories are not saved, so after a start
  a sensor's first reading only sets its reference.
- While the mode holds the room, or is suspended, drops are not judged.
- **How a temperature-triggered mode ends** (`temperature.end`): `fixed` (default) after
  `fixed_min` (30 minutes), after which the room cools again and re-enters the mode if the window is
  still open; or `stopped_falling`, once no sensor of the room has reported a lower value than its
  previous one for `still_min` (20 minutes).
- If a room has both, the mode lasts while either holds it.

### Openings, the limit and its notification

An **opening** is one episode of a window being open. It starts with the mode and ends when the
contacts are closed and the temperature side has ended. An ended opening is remembered for the
longest of `rejoin_min`, `within_min` and `still_min`. A temperature trigger within `rejoin_min` of
the end of the opening joins it (the limit keeps counting from its start, so a forgotten window in a
room with no contact still reaches the limit); a later one starts a new opening. Readings from
before the window closed never start a new opening.

An opening holds the room for at most `limit_min` (120 minutes by default, 10 minutes to 24 hours, or
`none`). At the limit:

- with `after_limit: heat` the room heats again (the thermostat's state is written); with `stay` it
  keeps freeze protection;
- Heatmaster creates a Home Assistant notification ("A window has been open for 2 h in <room>;
  heating resumed"), unless `notify` is off or the room is `off`, and the room shows the problem
  `window_open_too_long` until the opening ends;
- the notification is dismissed when the opening ends;
- nothing enters the mode again until the opening has ended.

A limit reached while Home Assistant is down is announced once it is back. Heatmaster does not retry
a notification that Home Assistant rejects; the problem stays either way. An opening that was
suspended (below) runs no limit: no notification and no problem.

### A person's change during an opening

`manual_change` decides:

- **`resume_heating`** (default). A change made on a valve, in the room's `climate` entity or through
  the API counts, whatever value it lands on, even the room's current target. The room's thermostat
  takes it as in [Changes made on a valve](#changes-made-on-a-valve), and the opening is
  **suspended** until it ends: the valves get the thermostat's state at once.
- **`ignore`.** A change on a valve is not adopted. After the 10-second settle the valve is given
  open-window mode again, and the room's status says the change was dropped. A command from Home
  Assistant or the page still changes the thermostat, but its valves wait until the window closes;
  the status says so.

With `action: off` a TRVZB's knob does nothing while the window holds the room, so `resume_heating`
works there only from Home Assistant or the page; the status says so. That is why the default action
is `frost_heat`: in `heat` a knob turn is reported and judged as usual.

Heatmaster's own window writes are never taken for a person's change. They are paced like any write
(see [What Heatmaster does to a valve](#what-heatmaster-does-to-a-valve)); a failed one is not
counted as "does not keep its setting".

### The valves' own window detection

Sonoff valves have their own `open_window` function. It ignores the room's contacts and sensors, and
two detectors in one room would fight. `valve_detection` says what Heatmaster does:

- `off_when_watched` (default): in a room Heatmaster watches (it lists a contact, or temperature
  detection is on with at least one sensor), every valve is written `open_window: OFF`;
- `always_off`: written on every managed valve;
- `leave`: never written. A valve is left as it is, including an OFF Heatmaster wrote earlier.

The valve's original `open_window` is saved the first time Heatmaster writes it (valves joined before
0.4.0 have none until then), and put back on release and when the room stops being watched.
In rooms Heatmaster does not watch, the valve's own detection stays on; whether it can change the
valve's mode there is not measured yet, and Heatmaster would take such a change for a person's.

### Settings

Every setting has a house default (`settings.window`) and an optional value per room (the room's
`window`); the room's value wins. The house defaults are edited on the panel's House settings page or in
the config editor. A room's own values are edited in the config editor, the most used ones also on the
room's page in the panel. The ones marked HA are also entities.

| Key                       | Values                                    | Default            | HA     |
| ------------------------- | ----------------------------------------- | ------------------ | ------ |
| `enabled`                 | on, off: window handling in the room      | on                 | switch |
| `action`                  | `frost_heat`, `off`                       | `frost_heat`       | select |
| `target`                  | a preset name, or °C (4 to 35)            | `frost`            |        |
| `open_debounce_s`         | seconds, 0 to 600                         | 30                 |        |
| `close_debounce_s`        | seconds, 0 to 1800                        | 60                 |        |
| `contact_unavailable_min` | minutes, 1 to 1440                        | 30                 |        |
| `temperature.enabled`     | on, off                                   | on                 | switch |
| `temperature.drop_c`      | 0.1 to 3, step 0.1                        | 0.4                |        |
| `temperature.within_min`  | minutes, 5 to 120                         | 20                 |        |
| `temperature.end`         | `fixed`, `stopped_falling`                | `fixed`            | select |
| `temperature.fixed_min`   | minutes, 5 to 240                         | 30                 |        |
| `temperature.still_min`   | minutes, 5 to 120                         | 20                 |        |
| `temperature.rejoin_min`  | minutes, 0 to 240                         | 60                 |        |
| `limit_min`               | minutes, 10 to 1440, or `none`            | 120                | select |
| `after_limit`             | `heat`, `stay`                            | `heat`             |        |
| `notify`                  | on, off                                   | on                 |        |
| `manual_change`           | `resume_heating`, `ignore`                | `resume_heating`   | select |
| `valve_detection`         | `off_when_watched`, `always_off`, `leave` | `off_when_watched` |        |

An out-of-range value, or a preset that does not exist, is a config error like any other setting.

```yaml
settings:
  window:
    limit_min: 90
    manual_change: ignore
rooms:
  bedroom:
    contacts:
      - ref: ha:binary_sensor.bedroom_window_contact
        role: window
    window:
      temperature:
        drop_c: 0.6
```

At most 16 contacts per room. Contacts are set in the config editor, or with the label
`heatmaster_window_sensor` (see [Labels](#labels)); a contact set by the label has the role `window`. The panel names a contact
by its Home Assistant name.

### In Home Assistant and on the page

Each room's device gets, with MQTT discovery:

- **`binary_sensor.heatmaster_<room id>_window`** ("Window", device class `window`): on while
  open-window mode holds the room's valves. Attributes: `triggers` (`contact`, `temperature`),
  `open_contacts`, `since`, `suspended` and `limit_reached`.
- **`switch.heatmaster_<room id>_window_enabled`** and **`..._window_temperature`**: window handling,
  and detection by temperature.
- **`select.heatmaster_<room id>_window_action`**, **`..._window_end`**, **`..._window_limit`**
  (30 min, 1 h, 2 h, 4 h, 8 h, none; a room with another limit shows an unknown state) and
  **`..._window_manual_change`**. Each is a config change, like "Override ends".
- The room's **`climate`** entity has `hvac_action: off` while the mode holds the room, and the
  attribute `window`: `open`, `suspended`, `limit_reached` or none.
- A notification `heatmaster_window_<room id>` at the limit. Heatmaster forwards nothing to phones; an
  automation of yours can forward Home Assistant's.

The page's status line for a room gives the window state: "Window open since 10:02", "Window:
temperature falling since 10:02", "Window open, heating resumed after 2 h", "Window open, heating on
by request", "Window open: the change at the valve was dropped", and the notes above. The room's
`window` and `contacts` keys are listed in the config editor.

### While Home Assistant is down, and at a restart

Contacts and sensors are unknown while the link is down. Openings are then kept as they are: no new
one, none ended by a contact. The limit and the `fixed` end still run on the clock. Contacts are read
before any window write at a start. A saved opening whose contacts are now closed ends through the
debounce; one still open continues with its saved start.

The openings are kept in `state.json`, which has held them since 0.4.0.

Known limits of windows:

- A Heatmaster write still in flight when a valve moves to another area may be taken for a person's
  change in the new room.
- Window writes have no priority in the write budget: with an empty bucket one waits for a token, up
  to 30 minutes.
- The drop rule is tuned on one room's sensor; others may report differently. The values are settings.
- The valves' own window detection in rooms Heatmaster does not watch stays on (see above).

## Seasons

Since 0.5.0 the heating follows the time of year. There are three seasons: `winter`, `autumn_spring`
and `summer`. Each schedule says, for each season, what it does: run the default week, run a week of
its own, or heat nothing. In Autumn/Spring a warm spell also turns heating off (see
[The outdoor gate](#the-outdoor-gate)).

### Date ranges

The seasons come from a list of start dates, each running until the next one, over the year end. The
defaults:

| From  | Season          |
| ----- | --------------- |
| 1 Dec | `winter`        |
| 1 Mar | `autumn_spring` |
| 1 Jun | `summer`        |
| 1 Sep | `autumn_spring` |

A season changes at 00:00 in the house time zone (`settings.timezone`). Change the dates with
`settings.seasons.starts`, a list of `from: "MM-DD"` and `season`. At least one entry and at most 24;
a date cannot start two seasons; `02-29` is refused; a season may appear twice or not at all.

```yaml
settings:
  seasons:
    starts:
      - { from: "11-15", season: winter }
      - { from: "03-20", season: autumn_spring }
      - { from: "06-01", season: summer }
      - { from: "09-15", season: autumn_spring }
```

### What a schedule does in a season

A schedule has an optional `seasons` key. Each season in it is `default` (the schedule's `week`), `off`
(no heating) or a list of blocks, like `week`, with a week of its own (at most 6 points a day, as in
`week`). A season left out is `default` in Winter and Autumn/Spring and `off` in Summer. A season given
a week of its own **opts the schedule in** for that season: in Summer its rooms heat to that week.

```yaml
schedules:
  - id: main
    name: Main
    week:
      - days: all
        temperature:
          "00:00": 16
          "06:30": 20
          "22:00": 16
    seasons:
      summer:
        - days: all
          temperature:
            "00:00": 15
            "07:00": 18
            "21:00": 15
      autumn_spring: default
  - id: away
    name: Away
    week:
      - days: all
        temperature:
          "00:00": 14
```

Here the rooms on `main` heat in Summer to the 15 to 18 °C week; the rooms on `away` are held off in
Summer (see [Heating off](#heating-off-summer-and-the-closed-gate)). The season weeks are edited on the
panel's Schedules tab or in the config editor.

### Days are written ahead

A valve runs its week on its own, so a season that changes in the middle of a week needs the right
day already on the valve at midnight. Heatmaster gives each weekday of a valve the day of the season
in force on that weekday's **next date** (today included). In the six days before a change one
weekday per day takes the new season's day, right after its last use in the old season, and the valve
switches by itself at midnight. Nothing is written at midnight, and a valve runs the right season's
day even while Heatmaster or Home Assistant is down.

Only the days that differ from what the valve holds are written, never the whole week. The room's
status, the climate entity and the end rules (`next_change`) use the same week.

- **TRVZB.** The valve reports its days and they are compared day by day.
- **TRV-ZBT.** Since 0.5.0 Heatmaster reads the days back from Zigbee2MQTT (schedule edit group 3).
  A message counts only when it names edit group 3 and is fresh, and a day write is trusted when the
  answer to a later ask shows it. If the valve reports another edit group (after a Zigbee2MQTT
  restart it answers group 1), Heatmaster writes `schedule_group_to_edit: 3` alone, and trusts the
  days after the next fresh message. **A factory-fresh TRV-ZBT takes about 1.5 hours to join**: its
  days are confirmed by read-back before it counts as in sync. See `docs/device-notes.md` (M24).

Forcing a season (below) can change several days at once: up to seven day writes for each valve, each
spending a token of its budget, and a TRV-ZBT takes minutes to write a week. If today's slot changes,
the valve in `auto` moves to the new point at once.

### Forcing a season

The select "Season" in Home Assistant (`Auto`, `Winter`, `Autumn/Spring`, `Summer`) or
`POST /api/season` with `{"season": "auto"|"winter"|"autumn_spring"|"summer"}` (answers 204) forces a
season. In the panel it is on the Seasons and modes tab: choose a season, then press "Save season". A forced
season lasts until the next start date after the moment of forcing; `auto` clears it.
Forcing the season the dates already give is accepted and does nothing until that boundary. The force
and its end are saved in `state.json`. A running override is handled as when a schedule changes.

### The outdoor gate

In Autumn/Spring, heating is on while the **gate** is open and off while it is closed. The gate follows
the outdoor temperature all year, so its state at 00:00 on 1 March or 1 September is already settled
and a warm night does not flap every room at midnight; it is applied only in Autumn/Spring.

All the keys are in `settings.seasons.outdoor`:

| Key            | Values                                             | Default   |
| -------------- | -------------------------------------------------- | --------- |
| `source`       | `ha:weather.<id>` or `ha:sensor.<id>`              | none      |
| `threshold_c`  | -10 to 25, step 0.1                                | 10        |
| `hysteresis_c` | 0.5 to 10, step 0.1                                | 2         |
| `window_h`     | whole hours, 1 to 72                               | 24        |
| `method`       | `average` (time-weighted), `min`                   | `average` |
| `fallback`     | `on`, `off`, `keep`: what no data does to the gate | `on`      |

- **Source.** A `weather` entity gives its `temperature` attribute (unit from `temperature_unit`), a
  `sensor` its state (unit from `unit_of_measurement`); °F is converted. There is no default: pick
  one. A weather entity reports the nearest station, not your house, so tune the threshold to it.
- **Aggregate.** The `method` over the last `window_h` hours of the source's values (the value in
  force at the window's start counts from there).
- **Rule.** An open gate closes when the aggregate rises above `threshold_c + hysteresis_c` (12 °C by
  default); a closed gate opens when it falls below `threshold_c` (10 °C). It is judged on every new
  value and once a minute, so a day hovering around the threshold does not flap it.
- **History at a start.** At each Home Assistant load, and when the source or `window_h` changes,
  Heatmaster reads the last window from Home Assistant's recorder (websocket
  `history/history_during_period`). If the recorder answers nothing, the gate starts from the
  current value. Samples are not saved.
- **No data.** While the source is unavailable the values still in the window are used. After 60
  minutes the problem `outdoor_unavailable` is shown (`outdoor_source_missing` for an entity that
  does not exist or has no temperature). When the window holds no value at all, the gate is kept as
  it is (saved, or open on a first start) until the source has been watched for a whole window
  (`window_h` since the start or the last change of the source), so a start with Home Assistant down
  does not turn it. Then `fallback` decides until a value arrives: `on` opens the gate (heating on),
  `off` closes it, `keep` leaves it. The reason is then `no_data`.
- **No source.** The gate stays open, so Autumn/Spring acts as Winter, and the page says "no
  outdoor source". With no saved gate state it starts open.

### Heating off: Summer and the closed gate

A room whose thermostat is not `off` is **held off by the season** while either its schedule's
setting for the active season is `off`, or the season is Autumn/Spring and the gate is closed. What
the hold writes and what a person's change does are settings (`season_off`), a house default in
`settings.season_off` and an optional value in the room's entry; the room's wins.

| Key             | Values                                     | Default          | HA     |
| --------------- | ------------------------------------------ | ---------------- | ------ |
| `action`        | `frost_heat` (`heat` at the target), `off` | `frost_heat`     | select |
| `target`        | a preset name, or °C (4 to 35)             | `frost`          |        |
| `manual_change` | `resume_heating`, `ignore`                 | `resume_heating` | select |

```yaml
settings:
  season_off:
    action: off
rooms:
  bedroom:
    season_off:
      manual_change: ignore
```

- **A running override keeps heating** through a hold until its own end rule ends it, "until
  cancelled" included; then the room is held. An override that starts during the hold, under
  `resume_heating`, heats the same way.
- **`resume_heating`.** A person's change on a valve, in the climate entity or through the API is
  taken as in [Changes made on a valve](#changes-made-on-a-valve); the override heats until it ends,
  and the room is held off again.
- **`ignore`.** A change made during the hold does not heat, and there are two cases:
  - **A change on a valve is dropped.** It is not adopted; the valve is given the hold again after the
    10-second settle, and the status says "the change was dropped". A change on a valve during a
    running override is dropped too.
  - **A command from Home Assistant or the page is kept.** The room's thermostat takes it, its valves
    stay held, and it is applied when the hold ends, unless its own end rule ends it first: one
    until cancelled (`manual`) always waits that long. The status says "the change waits until
    heating is back".
- **With `action: off` a TRVZB's knob does nothing**, so `resume_heating` works there only from Home
  Assistant or the page. That is why the default action is `frost_heat`.
- Precedence, highest first: the thermostat's `off`; an open window; the season hold; an override; the
  schedule. When a window closes in a held room it stays held; when the hold ends the valves get what
  the thermostat says then.
- The hold's writes are paced like any write and never taken for a person's change. Every held valve
  gets a mode write when a hold starts or ends (on 1 June or when the gate turns), spread by the
  budget. If Heatmaster is down at the start of Summer, the valves keep heating to their week until it
  is back.

### In Home Assistant and on the page

The "Heatmaster" device gets:

- **`select.heatmaster_season`** ("Season" / "Сезон"): `Auto` unless forced. Choosing a season forces it.
- **`sensor.heatmaster_active_season`** ("Active season" / "Активный сезон"): `winter`, `autumn_spring`
  or `summer`. Attributes: `forced`, `forced_until`, `next_change`, `next_season`.
- **`binary_sensor.heatmaster_heating_allowed`** ("Heating allowed" / "Отопление разрешено"): `on` in
  Winter, `off` in Summer, the gate's state in Autumn/Spring. Rooms on a schedule that opts into Summer
  heat still heat while it is `off`; it does not list them. Attributes: `since`, `reason` (`winter`,
  `summer`, `cold`, `warm`, `no_source`, `no_data`) and `gate` (`open` or `closed`, all year).
- **`sensor.heatmaster_outdoor_temperature`** ("Outdoor temperature" / "Уличная температура"): the
  aggregate, in °C. Attributes: `method`, `window`, `samples`, `source`.

Each room's device gets the selects "Season off action" / "Действие вне сезона" (`Frost heat`,
`Valves off`) and "Change while season off" / "Ручное изменение вне сезона" (`Resume heating`,
`Ignore`), each a config change like "Override ends". The room's `climate` entity has `hvac_action:
off` while it is held and the attribute `season_hold`: the season's name (`summer`, ...) for a hold by
an `off` setting, `warm` for a closed gate, `resumed`, `ignored` or none. There is no `set_season`
service: the select does it, and any Home Assistant user can change it.

The panel shows and edits the season settings on [the Seasons and modes tab](#the-seasons-and-modes-tab).
The Classic page's header shows the season, the gate and the outdoor value; a room's status line gives the
hold: "Summer: heating off", "Warm outside (13.1 °C): heating off", "Summer: heating on by request",
"Summer: heating off, the change was dropped", "Summer: heating off, the change waits until heating is
back".

### Config and state

The config stays at document version 3; the season keys are optional additions and a config without
them behaves as above (Summer off, no outdoor source). `state.json` moves to **version 3**: it also
holds the forced season and its end, the gate's state and each room's hold. See [`state.json` and
Start over](#statejson-and-start-over). 0.13.0 adds no season key: what is new is that the panel edits them.

Known limits of seasons:

- The weather entities report the nearest station, not the house.
- A forced season writes up to seven days to each valve and spends its tokens.
- A TRV-ZBT knob heard in the same tick as a date-change day write (at 00:02) is not adopted and is
  put back, since the desired week is not confirmed until the read-back answers.
- A lost TRV-ZBT day write whose echo entered Zigbee2MQTT's cache looks written, until the 24-hour ask.

## House modes

Since 0.6.0 the house has a mode: **Home**, **Away** or **Vacation**. When everyone has left, rooms drop
to a lower target and come back as soon as someone is home. For a vacation the house drops further. The
trackers come from Home Assistant; what each mode does to a room is set per schedule. Nothing changes
until you list trackers or set a vacation range.

### Presence

`settings.house_modes.presence` says who counts as home. Every entry is an `ha:<entity id>`:

- `trackers`: `person`, `device_tracker`, `group`, `binary_sensor` or `input_boolean` entities. A person,
  tracker or group counts as home when its state is `home` or the name of a home zone; a `binary_sensor`
  or `input_boolean` when it is `on`. With no trackers presence is not followed: only a vacation range or
  the select changes the mode.
- `home_zones`: `ha:zone.<id>`, default `[ha:zone.home]`. Home Assistant gives a person in a zone other
  than Home that zone's **friendly name** as its state, not its entity id, so zones are matched by name.
  Renaming a zone in Home Assistant breaks the match until the new name is the zone's name here too.
- `near_zones`: `ha:zone.<id>`, none by default. Zones around the home that start the heating early, see
  [Near-home zones](#near-home-zones).
- `keep_home`: `input_boolean`, `binary_sensor` or `switch` entities. While any is `on` the house is
  occupied. Keep-home wins: it also stops a planned Vacation from holding (a guest or a sitter), while
  trackers do not.
- `unreporting`: what a tracker that stops reporting counts as, see
  [Trackers that go silent](#trackers-that-go-silent).

The house is **occupied** while any tracker or keep-home entity counts as home, and empty otherwise. A
tracker that Home Assistant does not have is left out, and presence is decided by the others; it raises
the problem `tracker_missing`, and a missing zone `zone_missing`. When no tracker reports and no keep-home
entity is on, or the link to Home Assistant is lost, the last verdict holds for 10 minutes and after that
the house counts as occupied (a cold house is worse than a warm one). After a Home Assistant restart
Heatmaster reads arrivals and departures from Home Assistant's history, so the length of an absence is not
reset.

#### Trackers that go silent

A tracker is silent while Home Assistant shows it as `unavailable` or `unknown`: a phone with an empty
battery, or an integration that is down. `presence.unreporting` says what it counts as:

- `ignore` (the default): it is left out at once, and the trackers that report decide. This is how it was
  before 0.13.0.
- `home` or `away`: what it last reported counts for 10 more minutes. After that it counts as home or as
  away, until it reports again.

A silent tracker that comes to count as home by this setting is not an arrival: it ends no vacation and no
forced mode. When every tracker is silent, the last verdict holds for 10 minutes and then the house counts
as occupied. With `away` that is so too, as an empty house must be reported by someone.

#### Near-home zones

Someone who drives home can start the heating before the front door. List zones of Home Assistant around the
home in `presence.near_zones`. When nobody is home and a tracker comes into one of them from farther away,
the house is Home for a while, with the reason `near_home`, and the rooms go back to their schedule.

- **How long.** One Away delay (`away.delay_min`), but at least 10 minutes. If nobody has come home by then,
  the house goes back to the mode it had, also inside the quiet hours.
- **What it interrupts:** Away, a Vacation after Away, a Vacation from the calendar, a vacation set by
  hand unless `vacation.end` is `date`, and a mode forced while the house was empty that lasts until
  presence changes.
- **What it does not interrupt:** a mode forced until it is set back to `auto`, a mode forced while
  someone was home, and a vacation set by hand while `vacation.end` is `date`.
- **What is no entry:** leaving home through the zone, and moving inside it. Only a `person`,
  `device_tracker` or `group` can enter a zone.
- Someone who only passes through a zone heats the house for that time too, so keep the zones small.
- Zones are matched by their friendly name, as home zones are. While Home Assistant lacks one of the
  near-home zones none of them works, and the problem `zone_missing` says so.

### Away

The house becomes **Away** when it has been empty for `away.delay_min` (0 to 240, default 30). It ends
the moment someone is home, unless `away.end_delay_min` says otherwise.

- `away.end_delay_min` (0 to 30, default 0): how many minutes Away goes on after an arrival. It keeps the
  heating low for someone who only fetches something. If the house is empty again before the time is up,
  Away goes on as if nobody had come. Only an Away that began by itself waits like this, and only for a
  tracker: a keep-home entity, a mode set by hand or someone coming near home ends it at once.

- `away.quiet_hours` (`from` and `to`, `HH:MM`, none by default): Away does not start inside them; if
  the house is still empty when they end, Away starts then (the delay already counted).
- `away.target`: a preset name or degrees, default `eco`. Each room is held at it all day, even where its
  schedule is lower.
- `away.notify` (default `false`): when Away starts by itself, a Home Assistant persistent notification
  says so; it is dismissed when Away ends.

Away is held by mode: each valve of a room in Away is set to `heat` at the target (paced, and never
taken for a person's change), and at the end it gets what the thermostat says then, so the heat comes
back within a minute of the end of Away.

### Vacation

The house is in **Vacation** in three ways:

- **A planned range**, `YYYY-MM-DD HH:MM` to `YYYY-MM-DD HH:MM` in the house time zone. Between the two
  times the house is in Vacation whatever the trackers say (a phone left at home does not matter), and by
  default it ends when someone comes home, or at its end (see [When a planned vacation
  ends](#when-a-planned-vacation-ends)). A start in the past starts now, or keeps the running range's
  start (so moving only the end of a running range leaves today's days alone); the end must be after the
  start and after now. There is one range at a time. A forced Home suspends it (see [Forcing a
  mode](#forcing-a-mode)). When an arrival ends the range, or a running range is cleared or replaced by a
  later one, the mode is what presence says then, with the Away delay counted from that moment. When it
  ends on its date and nobody is home, the house is heated for [four more
  hours](#when-a-planned-vacation-ends).
- **After Away**: Away that has lasted `vacation.after_away_h` hours (1 to 336, default 24, or `off`)
  becomes Vacation. It ends when someone is home.
- **From a calendar** in Home Assistant, see [A vacation from a calendar](#a-vacation-from-a-calendar).

`vacation.target` is a preset name or degrees, default `frost`; it is flat all day.

Vacation is held by the valves' own days. The valves stay in `auto`, and each weekday is written ahead
with the flat target, the way a season change is (see [Days are written ahead](#days-are-written-ahead)),
so a planned Vacation starts and ends on time even if Heatmaster is down. Only the days that differ are
written.

- A planned range is written ahead in the six days before each date. The start day keeps its normal
  points up to the start and then holds the target; the end day holds the target until the end and then
  has its normal points. A range longer than a week holds every slot flat until its last week.
- **The one-hour lead:** an open Vacation (no end date) writes a date's slot flat one hour before that
  date starts, that is from 23:00, so a valve has it before midnight.
- **The six-point rule:** a day holds at most six points. A start or end day that would need more than
  six keeps its normal day, which is the warm side: the cold part moves later or ends earlier.
- A Vacation with no range (after Away, or forced) is written as it goes: today's slot is written flat from
  the start, and from 23:00 tomorrow's slot is written flat and yesterday's is restored at 00:02. That
  is up to two day writes per valve per night, and on a TRV-ZBT each takes minutes. On an arrival today's
  slot is restored first, then any other flat slot. If Heatmaster is down, the next day runs the normal
  week.
- A knob turned on a valve in Vacation is a setpoint change in `auto`; it is adopted as an override
  subject to `house_mode_change`.

#### When a planned vacation ends

`vacation.end` says what ends a range set by hand:

- `either` (the default): its end, or an arrival before it, whichever comes first.
- `date`: its end, and nothing else. If you are back early, clear it. This is how it was before 0.13.0.
- `arrival`: an arrival. While the trackers say that the house is empty, the vacation goes on past its
  end. If someone is home at the end, or the trackers cannot say, it ends there or within 10 minutes of
  it. As its end is not known, it is written to the valves day by day, like a Vacation after Away.

An arrival is a tracker that comes home after nobody was home for at least `away.delay_min`. After a
shorter absence the vacation ends once someone has been home for half an hour. People who are still at
home when the vacation starts end nothing. Without trackers nobody's arrival can be seen, so the vacation
ends at its end whatever the setting.

**Four warm hours after the end.** When a planned vacation, set by hand or from the calendar, ends on its
date and nobody is home yet, the house is Home for 4 hours: the rooms follow their schedules, so that it
is warm for those on their way back. Then it goes to Away. There is no setting for it.

- The hours count from the end of the vacation, also when Heatmaster was stopped at that moment. The quiet
  hours can make them longer, as no Away starts in them. A Vacation after Away waits for the end of the
  four hours too.
- Someone who comes home ends them, and so does the next planned vacation. Away or Vacation set by hand
  ends them for good. After a Home set by hand they go on, if they are not over by then.
- There are none after a range that is cleared, an event that is ignored or deleted, or a vacation that an
  arrival ended, and none with `vacation.end: arrival`.
- There are none for a calendar event whose Vacation had not begun when Heatmaster stopped, if it starts
  again only after the event. The house is then in Away, or in Vacation after Away if it has been empty
  for that long.

### A vacation from a calendar

Since 0.13.0 an event in a Home Assistant calendar can plan the vacation. Set `vacation.calendar` to the
calendar, and give the trip a title that contains `vacation.calendar_match`, "Vacation" unless changed.
When you choose the first calendar in the panel, it fills in that word in the house's language, «Отпуск»
in Russian. Upper and lower case do not matter.

**Which event counts.** An event with that text in its title that is running or starts within the next 14
days. Of several, the one that starts first. Events that overlap or touch are one vacation without a break.
An all-day event runs from 00:00 of its first day to 00:00 after its last day, in the house's time zone.

**When it starts.** The event must have begun, and the house must have been empty for `away.delay_min`. So
the rooms stay warm while you are still packing. Unlike Away it can start inside the quiet hours. It does
not start while a keep-home entity is on, or while no tracker reports. Without any tracker it runs from
the start to the end of the event.

**When it ends.** At the end of the event, or as soon as a tracker reports somebody home, whatever
`vacation.end` is and however short the absence was. With `vacation.end: arrival` it goes on past the end
of the event until someone comes home, as a range by hand does.

**The first day is different.** You may come back for something you forgot. On the day the event begins, and for
at least 12 hours after its start, coming home only pauses the vacation: it starts again once the house has
been empty for `away.delay_min`. After that, coming home ends it for good. The rest of that event then
starts no vacation, nor does another one that had begun by then, unless that one was on its own first day.

**Ignoring an event.** "Ignore this event" in the panel is for a trip that is called off or an event that
was not meant. It starts no vacation, and one that runs ends now. Another matching event can take its
place. The panel cannot undo it, but an event with another title or another start counts as a new one. The
route is `POST /api/house/vacation/event/ignore` (see [Forcing a mode](#forcing-a-mode)).

**Dates by hand win.** A vacation set by hand replaces for good every event that it overlaps, also after
you clear it. Events it does not touch still count. With `vacation.end: date` such a range does not end
when you are back early.

**How it is read.** Heatmaster asks Home Assistant for the events of the next 14 days with the service
`calendar.get_events`, which only reads. It asks when Home Assistant loads, when the calendar comes back
after it was unavailable, when the calendar or the time zone changes in the settings, and every 30
minutes. So a new or changed event may take half an hour to show. A range by hand that ends later than
that is covered too, up to two years ahead. An event that is gone from the calendar is dropped only when
two readings at least 10 minutes apart lack it, as a calendar can answer with an empty list while it
loads. If the calendar cannot be read, the event taken last still counts. After an hour without a reading,
while Home Assistant itself is connected, the problem `vacation_calendar_unread` says so (since 0.13.1). A
calendar that Home Assistant does not have raises the problem `vacation_calendar_missing`.

#### What is saved, and who sees it

Of an event Heatmaster keeps the title, the start and the end, and nothing else: no description, place or
guests.

- **`state.json`** holds the event that plans the vacation, the one that follows it, and those that were
  ignored or replaced, until they are over. So the plan survives a restart, also while Home Assistant is
  down.
- **The panel** shows the title and dates to everyone who can open it, the family included.
- **Home Assistant's entities** get no title. `vacation_from`, `vacation_until` and the "Vacation" text
  hold only the range set by hand.
- **The log and the diagnostics** contain no title. The diagnostics also hide the dates, the text looked for
  and the calendar's entity id.
- **The MQTT problem topics,** and with them the attributes of Home Assistant's problem entity, name the
  calendar while it is missing or cannot be read, but no event. That name can be an e-mail address, as a Google
  calendar can be named after its account.

### What each schedule does

Each schedule says, for Away and for Vacation, what its rooms do, in `house_modes` on the schedule:
`follow` (the default: the house target), `ignore` (the room keeps its week as if the house were Home), a
preset name or degrees. The children's rooms can ignore Away, so they stay warm while the parents are out:

```yaml
settings:
  house_modes:
    presence:
      trackers: [ha:person.igor, ha:person.yulia]
      keep_home: [ha:input_boolean.guest_mode]
    away:
      delay_min: 30
      quiet_hours: { from: "23:00", to: "06:00" }
      target: eco
      notify: true
    vacation:
      after_away_h: 24
      target: frost
      end: either
      calendar: ha:calendar.family
      calendar_match: Vacation
schedules:
  - id: main
    name: Main
    week:
      - days: all
        temperature: { "00:00": 16, "07:00": 20, "22:00": 16 }
  - id: children
    name: Children
    house_modes:
      away: ignore
      vacation: 12
    week:
      - days: all
        temperature: { "00:00": 18, "07:00": 21, "21:00": 18 }
```

A schedule that ignores Vacation takes the Away setting while the house is empty by presence and Home
otherwise; one that ignores Away keeps its week in Away. So in a Vacation with an empty house, a room
that ignores Vacation but follows Away gets the Away hold.

Precedence, highest first: the thermostat's `off`; an open window; the season hold; the house mode; an
override; the schedule. A running override keeps heating through Away and Vacation until its own end
rule. When a window or season hold ends during Away, the room goes to its Away hold; during Vacation, to
`auto` with the Vacation days already on the valve.

### A person's change during Away or Vacation

`settings.house_mode_change` (and `house_mode_change` on a room) is `resume_heating` (the default: the
change heats the room as the thermostat says, until its own end rule ends it, and then the mode holds
again) or `ignore` (the change is put back after the 10 s settle, and the status says it was dropped).
It mirrors `season_off.manual_change`.

A room may also leave the house modes altogether with `house_modes: ignore` on its entry: it then
follows its own schedule whatever the house is (see [The web panel](#the-web-panel)).

### Forcing a mode

The panel, the select "House mode" and `POST /api/house/mode` with
`{"mode": "auto"|"home"|"away"|"vacation"}` force a mode; `auto` clears it. The panel calls such a mode
"set by hand". A forced Vacation has no dates and is written as it goes. The forced mode and how long it
lasts are saved in `state.json`.

**How long it lasts.** Since 0.13.0 whoever sets the mode chooses that, the family too. In the panel the
choice "The mode lasts" is beside the mode; in the API it is `until`, for example
`{"mode": "home", "until": "cleared"}`:

- `change`: the next presence change ends it. Home ends when the last tracker leaves, Away and Vacation
  when someone comes home. The panel names this choice for the mode and for who is home, for example
  "Until everyone with a phone has left" or "Until someone with a phone comes home". In the settings it is
  "Until someone comes or all leave". Without trackers nobody is seen to come or go, so an Away or a
  Vacation lasts until `auto`. A Home ends there with the first planned vacation, or with the next one if
  that has begun by then. So without trackers the panel offers this choice only for a Home, and only when
  a vacation is planned.
- `cleared`, "Until it is set back to Auto": nobody who comes or goes ends it. Only `auto` does, or
  another mode, also when an automation sets it. Beside Home the panel adds "(someone stays without a
  phone)" if there are trackers.

Without `until`, as from Home Assistant's select or an automation, the same mode sent again keeps how long
it lasts, and another mode takes the setting `settings.house_modes.forced_until`: `change` (the default)
or `cleared`. `until` together with `auto` is refused (400 `body_invalid`).

**Home during a vacation.** A forced Home suspends a planned vacation, set by hand or from the calendar,
and the house is heated even when it is empty. With `cleared` it stays after the end of the vacation too.
With `change` it ends together with the vacation, whether it was set during the vacation or before it and
still lasted when the vacation began.

**If you leave late,** set the mode back to Auto before you go. A range set by hand begins at its start,
also while you are home. A Home with `change` that is still in force then lasts through the whole range,
so the house is heated even when it is empty. The panel says so, and how to avoid it. If everyone leaves
before the start, the Home ends then and the vacation begins on time. A trip from the calendar does not
have this: it waits for an empty house, and a Home that was set with somebody home ends when everyone
leaves. But a Home that was set in the empty house, for example from afar, does hold the trip back, until
someone comes home or the trip ends.

A Home with `change` does not end together with the vacation in three cases:

- **On the first day of a calendar event** someone who comes home only pauses the vacation, but ends a
  Home that was set in the empty house. Say a guest without a phone is there and you look in: once you
  have been gone for the Away delay (30 minutes by default), the house is in Vacation with the guest in
  it. On a later day you end the vacation too, and the house goes to Away then. Choose `cleared` for a
  guest.
- **When you clear the range, or ignore or delete the event,** the Home stays until the next presence
  change. If somebody was home when it was set and everyone has left since, it ends at once.
- **With `either` or `arrival`,** if somebody was home when Home was set and an arrival ends the vacation,
  the Home stays until everyone with a phone has left.

**When somebody stays without a phone,** such as a guest or a grandparent, the house sees nobody once the
last phone has left, so a Home with `change` ends and the rooms cool down. There are two ways out:

- Set Home until it is set back to Auto, and set it back once the guest has left. Until then no planned
  vacation and no trip from the calendar begins, and the house is heated even when it is empty. The Rooms
  tab says so, and the panel asks before it saves a vacation that would not begin.
- Switch on a [keep-home entity](#presence), such as a guest mode switch. The house then stays Home, also
  through a vacation and after it, until the entity is off.

The vacation range is set with `POST /api/house/vacation` and `{"from": "<ISO instant>", "until": "<ISO
instant>"}`, cleared with `DELETE /api/house/vacation`.

Since 0.13.0 `POST /api/house/vacation/event/ignore` ignores the calendar event that counts now. The body
names it, as the state gives it in `houseMode.calendar`:
`{"title": "<title>", "from": <epoch milliseconds>}`. The answer is 204, also when the event was ignored
already. When another event counts by now, or none, nothing is ignored and the answer is 409
`vacation_event_changed`. The family role may use it, like the other routes here. For administrators
`GET /api/ha/notify-services` lists Home Assistant's notify services as `{"services": [...]}`; without a
Home Assistant link it answers 409 `ha_link_missing`.

### In Home Assistant and on the page

The "Heatmaster" device gets:

- **`select.heatmaster_house_mode`** ("House mode" / "Режим дома"): `Auto`, `Home`, `Away`, `Vacation`
  (`Авто`, `Дома`, `Нет дома`, `Отпуск`). `Auto` unless forced; choosing a mode forces it.
- **`sensor.heatmaster_house_mode`** ("House mode"): `home`, `away` or `vacation`. Attributes: `since`,
  `reason` (`presence`, `forced`, `planned`, `after_away`, `keep_home`, `near_home`, `link_lost`,
  `no_report`, `untracked`), `forced`, `forced_until`, `vacation_from`, `vacation_until` (the range set by
  hand). A calendar vacation has the reason `planned` too. `since` is empty until the mode first changes
  after an install or an upgrade.
- **`binary_sensor.heatmaster_occupied`** ("Occupied" / "Присутствие"): `on` while the house is occupied.
  Attributes: `home` (the trackers counted home), `empty_since`, `tracked`.
- **`text.heatmaster_vacation`** ("Vacation" / "Отпуск"): the whole range in one entity,
  `YYYY-MM-DD HH:MM – YYYY-MM-DD HH:MM` in the house time zone, with a hyphen, an en dash or an em
  dash between; empty clears it. A bad or inconsistent value is refused and the entity keeps the saved range. Home
  Assistant has no date-range entity over MQTT, so one text keeps a range from being half set.

Each room's device gets the select "Change while away" / "Ручное изменение в отсутствие" (`Resume
heating`, `Ignore`), a config change like "Override ends". The room's `climate` entity has the
attribute `house_mode`: `away` or `vacation` for a hold, `resumed`, `ignored` or none.

The panel sets the mode and the vacation under "Set house mode" on the Rooms tab and on
[the Seasons and modes tab](#the-seasons-and-modes-tab), where the settings are too. The header of the
Classic page shows the house mode, how long, why and who is home, and a vacation range control (date fields,
Set and Clear); it has no mode buttons and cannot ignore a calendar event. A room's status line there gives
the hold: "Away: 17 °C", "Vacation until 20 Dec 18:00: 7 °C", "Vacation until someone comes home: 7 °C",
"Away: heating on by request", "Away: heating stays low, the change was dropped".

### Config and state

The config stays at document version 3; every house-mode key is an optional addition and a missing key
takes its default (no trackers, so behaviour is unchanged until you list some). `state.json` moves to
**version 4**: it also holds the mode and since when, when the house became empty, the forced mode
and its rule, and the planned range; which slots carry Vacation days is not saved, but worked out
again from them. See [`state.json` and Start over](#statejson-and-start-over). Diagnostics redact
the tracker and keep-home refs, presence, the vacation range and the calendar, and the times that tell
when somebody left or came.

New in 0.13.0, all optional, under `settings.house_modes`. With the defaults the house behaves as before,
except that an arrival ends a vacation set by hand (`vacation.end`):

| Key                       | Values                                                 | Default    |
| ------------------------- | ------------------------------------------------------ | ---------- |
| `presence.near_zones`     | a list of `ha:zone.<id>`, at most 32, none a home zone | `[]`       |
| `presence.unreporting`    | `ignore`, `home`, `away`                               | `ignore`   |
| `away.end_delay_min`      | whole minutes, 0 to 30                                 | 0          |
| `vacation.end`            | `date`, `arrival`, `either`                            | `either`   |
| `vacation.calendar`       | `ha:calendar.<id>`                                     | none       |
| `vacation.calendar_match` | 1 to 64 characters                                     | `Vacation` |

The saved config shows them with their defaults, except `vacation.calendar`, which is left out while there
is none. With trackers `state.json` holds a new key while nobody is home: since when that is so. The
others come only when they are needed: until when the house stays warm after a vacation, a return after a
short absence, an arrival that waits, an interrupted mode, the calendar event, which trackers are far from
home, and what each tracker last reported.

Known limits of house modes:

- An open Vacation (after Away, or forced) writes up to two days per valve per night, and a TRV-ZBT takes
  minutes per write.
- Zones are matched by friendly name; a renamed zone stops matching, and `zone_missing` only catches a
  zone whose entity is gone.
- There is no preheating before the end of a range or of a calendar event.
- **A range set by hand begins at its start, even with people at home,** and the rooms cool down. If you
  leave later than planned, move the start. A vacation from a calendar waits until the house is empty.
- **After the end of a vacation the house is heated for 4 hours** when nobody is back by then, and then it
  goes to Away. For a warm house set the end some hours before you expect to be home, but not more than
  about 4.
- **One phone left at home hides every later arrival.** The house counts as occupied, so nobody can
  arrive: with `either` or `arrival` a range set by hand then ends at its end, and a calendar vacation
  does not start.
- **A short outing on the day you leave can end a range by hand,** if the range has begun already: coming
  back is an arrival. With the default this can happen in every house with trackers; only
  `vacation.end: date` rules it out. The house is then Away, not in Vacation, once you have left. Let the
  range start after you leave, or use the calendar.
- **After a stop of more than 10 minutes** a tracker that went silent just before it counts as `unreporting`
  says at once, as its 10 minutes ran out meanwhile.

Known limits of a vacation from a calendar:

- **Enter a trip as one event.** With one event per day every day is a first day, so coming home never
  ends the vacation for good.
- **A trip that is called off:** delete its event or ignore it. Otherwise the vacation starts when everyone
  is out for the Away delay, and starts again every time on the first day.
- **While the calendar cannot be read** only the event taken and the one that follows it without a break are
  known. A later trip is not, until the calendar answers again.
- **A forced Home with `change` ends with the range it suspends,** also when a calendar event starts at
  the very minute the range ends. Between two events that touch it stays, and also when a range begins at
  the minute an event ends. One with `cleared` stays in any case.
- **All-day events when the zones differ.** The house's time zone decides when the day begins, but Home
  Assistant picks the events in its own. Leave `timezone` unset, or set the same one in both.
- **In the hour that is repeated in autumn** a vacation that starts may show the normal temperature on the
  valves for some minutes.

## Child lock

Since 0.7.0 Heatmaster can hold each valve's child lock (`child_lock`) to a policy per room. A locked
valve ignores its knob and buttons. Changes made through Home Assistant or Zigbee2MQTT still work and
are taken as usual, so the room's thermostat and the page keep working with the lock on.

### Policies

| Policy      | What it does                                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`       | Heatmaster never touches the lock. This is the default.                                                                                                             |
| `always`    | The valves are locked.                                                                                                                                              |
| `when_away` | Locked while the house is Away or Vacation, unlocked while it is Home (see [House modes](#house-modes)). It also opens when the house cannot see anyone, see below. |

**When the house cannot see anyone,** `when_away` opens the lock by itself (since 0.13.1). That is so once,
for 10 minutes, Home Assistant has been gone or no tracker has reported. The family may be back without the
house noticing, and must be able to turn the heating up at the valve. The valves are locked again when a
tracker reports and the house is still Away or Vacation.

- **What it costs:** a child who is alone at home during such an outage can turn a knob. If that must not
  happen, choose `always`: it stays locked.
- A restart of Heatmaster during the outage, or a clock that is set back, starts the 10 minutes again. A
  valve that was open already can then be locked for up to 10 minutes. If the saved house mode is older than
  what was in force, as after [a full disk](#when-the-disk-is-full), the rooms can be cooled for that time too.
  Both end by themselves.
- Without trackers nothing changes: the lock follows the house mode alone.

While the house mode is not known (its state file cannot be read), `when_away` leaves the lock as it
is, but opens it too once nobody can be seen for 10 minutes. `always` still holds.

### Where a policy comes from

A room takes the first one that is set, in this order: the room's own `child_lock`, its schedule's
`child_lock`, then `settings.child_lock` for the house. The house level always has a value, `off` unless
you set it. Nothing changes after an upgrade until you set a policy somewhere.

| Level    | Key                       | Values                       | Default            | HA     |
| -------- | ------------------------- | ---------------------------- | ------------------ | ------ |
| Room     | `rooms.<area>.child_lock` | `off`, `always`, `when_away` | none: use schedule | select |
| Schedule | `schedules[].child_lock`  | `off`, `always`, `when_away` | none: use house    |        |
| House    | `settings.child_lock`     | `off`, `always`, `when_away` | `off`              | select |

```yaml
settings:
  child_lock: "off"
schedules:
  - id: kids
    name: Kids
    child_lock: when_away
    week:
      - days: all
        temperature:
          "00:00": 18
          "07:00": 21
          "21:00": 18
  - id: main
    name: Main
    week:
      - days: all
        temperature:
          "00:00": 17
default_schedule: main
rooms:
  nursery:
    schedule: kids
  playroom:
    schedule: kids
    child_lock: "off"
```

Here the nursery follows its schedule and is locked while the house is empty. The playroom uses the
same schedule and overrides it with `off`, so its valves are left alone. Quote `"off"` in YAML: some
parsers read a bare `off` as false. A value that is not `off`, `always` or `when_away` is a config
error (`child_lock_unsupported`). There is no lock setting per valve; a valve that needs a different
policy goes into a room of its own.

### The valve's own lock

- **The original is saved when a policy first applies.** When a room's policy is `always` or
  `when_away`, and the valve has shown its lock, what it shows is saved as its original lock. Nothing
  is written for that. A valve that is already locked under `always` is never written, and its
  original is `locked`. A valve that has not reported its lock yet is not locked until it does.
- **`off` never writes the lock.** When a room's policy turns `off`, the valve keeps whatever lock it
  has and the saved original is dropped. Going `off`, then `always` again, saves the lock the valve
  has at that moment.
- **Release puts the original back.** When a valve leaves Heatmaster's management (its area gets the
  label `heatmaster_ignore`, or it has no area), its saved lock is written back, and the release waits
  until the valve reports it. A valve with no saved lock is released without touching the lock.
- **A move into another managed room is not a release.** The new room's policy applies: under `off`
  the original is dropped and nothing is written, under `always` or `when_away` it is kept.
- **Unlocked by hand.** Someone who unlocks a valve in Zigbee2MQTT sees it locked again when Heatmaster
  next sees it unlocked; the lock is also written again after a rejoin and a Home Assistant restart.
  Dry run mode holds these writes. The original is still saved while writes are held.
- **Lock writes never delay the heating.** They have a write budget of their own (see
  [What Heatmaster does to a valve](#what-heatmaster-does-to-a-valve)), and part of it is kept for
  unlocking. With many Away/Home changes in a short time a valve may stay unlocked while you are away,
  but it is unlocked promptly when you come home.
- **A lock that does not stay.** If the lock is undone three times within 24 hours, the problem
  "Valve ... does not keep its child lock" is raised. A person unlocking it counts, as with the valve's
  `open_window` setting: Heatmaster cannot tell a person from a fault. It goes when the lock holds for
  24 hours, or when the room's policy is `off`.

### In Home Assistant and on the page

- **`select.heatmaster_child_lock`** on the "Heatmaster" device ("Child lock" / "Защита от детей"):
  `Off`, `Always`, `When away` (`Выкл.`, `Всегда`, `Когда никого нет`). It is the house policy,
  `settings.child_lock`, and a config change.
- **`select.heatmaster_<room id>_child_lock`** on each room's device ("Child lock"): `Default`, `Off`,
  `Always`, `When away` (`По умолчанию`, then the same three). It shows the room's own value and
  "Default" when the room has none; choosing "Default" clears the room's value, so the room takes its
  schedule's or the house's. It is a config change too, like "Override ends".
- **The page** shows each room's policy and where it comes from ("Child lock: when away (from schedule
  Kids)", "Child lock: always (house default)", "Child lock: off") and the lock each valve reports
  ("locked", "unlocked"). The API views carry them as `childLock` and `childLockSource` on a room and
  `childLock` on a valve (`locked` or `unlocked`).
- A change to the policy appears in the list of changes made in Home Assistant as "Child lock in
  <room>: ..." or "House child lock: ...".

### Config and state

The config stays at version 3; `child_lock` is an optional key in `settings`, in a schedule and in a
room's entry. The saved original is kept with the valve's other originals (`originals.child_lock` in the
ledger, copied to `originals.json`), and `state.json` is unchanged.

## Heat demand and heat networks

Since 0.8.0 Heatmaster decides, room by room, when the house needs heat, and shows it. With a heat
source configured and armed, it also switches that source. Out of the box it only computes and
shows: nothing is switched until an output entity is configured **and** armed.

**Wiring.** An output drives the boiler's room-thermostat (demand) input, a dry contact that says
"heat wanted". **Never wire an output to the boiler's mains power.** Heatmaster switches an output
often and relies on the boiler's own controls. An automation can read the demand entities instead
(see "In Home Assistant and on the page" below) and do the
switching itself.

### What makes a room call for heat

Each managed room is judged at every tick, and calls for heat with one reason, checked in this
order:

| Reason          | Starts when                                                                               | Ends when                                       |
| --------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `frost_floor`   | the room's temperature (with no fresh sensor, also a live valve's own) is below the floor | all of them are at least 0.5 °C above the floor |
| `below_target`  | the room's temperature is below the target by more than the threshold                     | the room's temperature reaches the target       |
| `valve_heating` | a live valve has reported `running_state: heat` without a break for the debounce          | no valve of the room does                       |

- **The threshold** is `settings.heat_demand.threshold_c` (0.1 to 2, default 0.3 °C). **The
  debounce** is `settings.heat_demand.running_debounce_min` (0 to 15 minutes, default 2).
- **The target** is the room's target in force, so Away and Vacation change it (the Away target while
  Away holds the valves). A room whose thermostat is `off` has no target and does not call for
  `below_target`.
- **A room with no fresh sensor** is judged on the mean `local_temperature` of its live valves. The
  temperature shown for the room does not change.
- **Held-off rooms do not call.** A room is held off while a window is open, during a season hold,
  with its thermostat `off` and with no live valve. The page and the API give the reason
  (`window`, `season`, `off`, `no_live_valve`). The one exception is the frost floor.
- **The frost floor** is `settings.frost_floor_c` (3 to 10, default 5 °C). It is not the Frost
  preset (default 7 °C), which sets a room's target. It covers **planned rooms only**: a room Heatmaster
  does not manage never calls. A room below the floor calls even when it is held off, and even
  when it is set to `ignore`.
- **The room's sensor decides the frost floor.** While the room has a fresh sensor, only its
  temperature counts for the frost floor, and a valve's own `local_temperature` does not. Only in a
  room with no fresh sensor does each live valve's own reading count too: one valve below the floor
  is enough to call for that valve's network.
- **An implausible valve.** A live valve whose own reading is more than 8 °C below the room's fresh
  temperature is implausible (a stuck or faulty sensor): the warning
  `valve_temperature_implausible` names it, and its `running_state` does not count for
  `valve_heating` either. The warning clears when the reading comes back within 8 °C, or when the
  room loses its fresh sensor (the valve's reading then counts for the frost floor again).
- **A valve counts as live** under the usual rule (it reported recently). A valve that has not been
  heard yet after a start or a Zigbee2MQTT reconnect is not counted as off (see
  [The start hold](#the-start-hold)).
- **`heat_request: ignore`** on a room's entry (`rooms.<area>.heat_request`, `count` by default)
  lets the room be judged and shown, but it counts only for the frost floor. Use it for a room
  that should not start the boiler by itself, such as a bathroom with a towel rail.
- The request's latches (calling or not, and since when a valve has been running) are kept in
  memory. After a restart they start again.

The problem `frost_floor` (critical) is raised for a room while it calls for the frost floor, and
`valve_temperature_implausible` (warning) for each implausible valve of a planned room.

### Heat networks

A house can have several heat sources, each heating part of it, for example one boiler per wing.
Each is a **heat network**: an `id`, a `name`, a list of **outputs**, its own arming and its own
timings.

- **Outputs.** Each output is `{ entity, invert }`. `entity` is an `ha:switch.<id>` or
  `ha:input_boolean.<id>` reference, and `invert: true` flips it (on means no heat). All outputs of
  a network are driven together, for example a boiler's demand input and a circulation pump. An
  entity may belong to one network only, and its id may not start with `heatmaster_`. A network
  holds at most 4 outputs, a config at most 8 networks.
- **The implicit network `house`.** With no `heat_networks` in the config, one network `house`
  with no outputs holds every valve, so the demand is still computed and shown. The id `house` is
  reserved: a configured network cannot use it.
- **Membership is per valve.** A valve belongs to the network named in its own entry
  (`valves.<valve id>.heat_network`), else in its room's entry (`rooms.<area>.heat_network`), else
  to `settings.heat_network`. A valve id is `<transport>:<address>`, without spaces. The `valves`
  entries are kept while the valve is away, like room entries. A name that is not a configured
  network is a config error (`heat_network_unknown`).
- **`valve_no_heat_network`.** Once networks are configured and there is no `settings.heat_network`,
  a valve that matches none of the three belongs nowhere, and a warning names it. Set the house
  default to silence it.
- **Split rooms.** A room's valves may be in different networks. A call from the room's temperature
  (`below_target`, and `frost_floor` from the room's own reading) goes to every network that holds
  one of its live or not yet heard valves. A `valve_heating` call, and a `frost_floor` call from
  one valve's own reading (in a room with no fresh sensor), go only to that valve's network. A room
  counts once per network. `ignore` applies to all of the room's networks. The page shows each
  valve's network when a room's valves are split.

### When a network calls for heat

A network **wants heat** when at least `min_rooms` rooms call for it, or any room calls for the
frost floor. The frost floor ignores `min_rooms`. Only a room that calls counts toward `min_rooms`: one whose mode is
`count`, or one that calls for the frost floor (an `ignore` room too). The entity's `rooms`
attribute lists the rooms the network counts. A room's own `counted` flag says whether its calls
would count, calling or not.

**`min_rooms` above the number of rooms** in a network means the network never turns on from
demand; only the frost floor can turn it on. Heatmaster does not warn about this.

The output then follows the want with these timings, per network:

| Key           | Meaning                                                | Range      | Default |
| ------------- | ------------------------------------------------------ | ---------- | ------- |
| `min_rooms`   | rooms that must call                                   | 1 to 20    | 1       |
| `on_delay_s`  | how long want holds before the output turns on         | 0 to 600 s | 30      |
| `min_on_min`  | the shortest time on before it turns off               | 0 to 60    | 5       |
| `min_off_min` | the shortest time off before it turns on again         | 0 to 60    | 5       |
| `max_on_min`  | the longest continuous time on; not below `min_on_min` | 30 to 1440 | 360     |

- A network's own value wins; a key it leaves out takes the house default in
  `settings.heat_output`. A `max_on_min` below `min_on_min` is refused (`heat_output_times_invalid`).
- **The pulse.** After `max_on_min` of continuous on, the output turns off for `min_off_min` (at
  least a minute), then follows the want again. The problem `heat_output_max_on` (error) is raised
  while it lasts. It is saved, so a restart in the middle of a pulse keeps it.
- **The demand reason** shown for the network is `demand`, `frost_floor`, `fail_safe`, `on_delay`,
  `min_on`, `min_off`, `max_on`, `idle` or `start_hold`.

#### The fail-safe

Heatmaster needs fresh readings to judge. A network's inputs are **stale** when none of the rooms
with a valve in it, outside a season hold, has had a fresh sensor reading or valve report for
`settings.heat_output.stale_after_min` (15 to 240, default 120). A fed valve in a steady room
reports only about every 30 minutes, and a room sensor that reports only on change can be silent for
most of an hour, so a short limit makes a healthy network flap; 60 or more is advised. While stale,
the want is replaced: **on** if heating is allowed (see [Seasons](#seasons)) and at least one valve
of the network is known not to be `off`, otherwise off. The minimum times still apply. The problem
`heat_fail_safe` is raised for as long as the inputs are stale outside the start hold, whatever
reason the network shows: the fail-safe may hold it off, or a timing may hold it. It is critical, or
a warning when the network has no outputs. The page says so on the network's block, and the API
carries `stale`.

#### The start hold

After a start of Heatmaster, a Zigbee2MQTT reconnect or a newly followed valve, valves have not
reported yet. A valve not heard yet does not count as off. A network keeps its saved state
(`start_hold`) until its inputs are fresh and every valve is decided, and at most `stale_after_min`
from the start of the hold. A room whose valves are all unheard keeps its last request during the
hold, and after it is judged on its temperature alone (`valve_heating` needs live valves).

Stale readings alone, with no start, do not begin a hold: they go straight to the fail-safe.

The saved state (on or off, since when, and a pulse) is in `state.json` per network. A network with
no saved state is off.

### Driving the outputs

A command goes out only when all of these hold: the network has outputs and is **armed**, "Stop
writing" is not holding writes (it holds the outputs too), the config and `state.json` are
readable, and the Home Assistant link is up.

- For each output the wanted state is the network's decided state, flipped by `invert`. If the
  entity differs, Heatmaster calls `<domain>.turn_on` or `turn_off`, and repeats at most once a
  minute while it still differs. A person switching an armed output by hand is switched back.
- `heat_output_missing` (error) is raised for an output entity that is absent or unavailable,
  armed or not, and `heat_output_not_following` (error) after three commands that the entity did
  not follow.
- `heat_output_not_armed` (warning) is raised for a network that has outputs and is not armed, as
  a reminder that it is only being shown.
- Commands are logged at `debug`, failures at `warn`.
- **When the room states cannot be saved,** commands go out as usual (since 0.13.1). Only when Heatmaster
  cannot even mark the file as old, as on a read-only disk, is a command that turns heating on held
  back (see [When the disk is full](#when-the-disk-is-full)). A command that turns heating off goes out all
  the same, whatever the entity's value after `invert`, so the end of the demand and the `max_on_min` pulse
  still reach the heat source. The next tick decides off again.

### Arming

Arming is per network, **through the page or the API only** (`POST /api/heat-networks/<id>/armed`
with `{"armed": true}`). It is admin-only, like the rest of the page, and has no Home Assistant
entity or service. **A config apply or import never arms**: an existing network keeps its stored
value, a new one starts disarmed, and the `armed` key in a document is ignored (the config
Heatmaster saves does write it). A network with no outputs cannot be armed. The page asks for a
confirmation.

- **An armed network's outputs cannot change.** An apply that adds, removes, re-points or inverts
  an output, deletes the network, or changes its id is refused (`heat_network_armed`); disarm
  first. Changing only its display name is allowed. Reordering outputs is allowed.
- **Disarming leaves each output as it is.** The page shows each output's state and asks for a
  confirmation. **If you remove an output, switch it off in Home Assistant first**: Heatmaster
  will not touch it again.
- If a disarm cannot be saved, an error says so and the network is treated as disarmed until a
  save succeeds: the safe side. Retry the disarm. This lasts only until Heatmaster restarts: the
  forced disarm is kept in memory, so after a restart the network is armed again if the config
  file still says armed.

### In Home Assistant and on the page

- **`binary_sensor.heatmaster_<network id>_heat_demand`** ("Heat demand") on a device per network;
  the implicit network's is `binary_sensor.heatmaster_heat_demand`. It is the decided state, armed or
  not. Attributes: `reason`, `since` (time, or none), `armed` and `rooms`.
- **`binary_sensor.heatmaster_<room id>_heat_request`** ("Heat request") on each room's device. It is
  on while the room calls. Attributes: `reason` (none when it does not call), `counted` (the room
  counts toward `min_rooms`) and `networks`.
- **The page** has a "Heat sources" section with one block per network (demand, reason, the calling
  rooms and why, each output's state, the arm toggle), and a request line on each room. Networks and
  membership are edited in the config editor.
- **The API** carries `heatNetworks` in the state (`id`, `name`, `implicit`, `armed`, `on`,
  `reason`, `since`, `stale`, `rooms` with each room's `roomId` and `reason`, and `outputs` with
  each output's `entity`, `invert` and `entityState`), `heatRequest` on a room (`calling`,
  `reason`, `counted`, `heldOff`, `undecided`, `networks` and `implausible`, the ids of its
  implausible valves), and two fields on a valve:
  `heatNetwork` (the network's id) and `heatNetworkSource` (`valve`, `room` or `house`). `on` is
  the network's decided state before any `invert`.

### Config and state

The config stays at version 3. The new keys are all optional: `settings.heat_demand`,
`settings.frost_floor_c`, `settings.heat_network`, `settings.heat_output`, the top-level
`heat_networks` and `valves`, and `heat_network` and `heat_request` in a room's entry.
`state.json` moves to version 5 (a version 4 file is migrated, every network off).

```yaml
settings:
  heat_network: a
  frost_floor_c: 5
  heat_demand:
    threshold_c: 0.3
    running_debounce_min: 2
  heat_output:
    stale_after_min: 120
    min_rooms: 1
    on_delay_s: 30
    min_on_min: 5
    min_off_min: 5
    max_on_min: 360
heat_networks:
  - id: a
    name: Main house
    outputs:
      - entity: ha:input_boolean.boiler_main
  - id: b
    name: Garage wing
    min_rooms: 2
    outputs:
      - entity: ha:input_boolean.boiler_garage
      - entity: ha:input_boolean.garage_pump
        invert: true
valves:
  "z2m:0x00124b0012345678":
    heat_network: b
rooms:
  garage:
    heat_network: b
  bathroom:
    heat_request: ignore
```

Networks `a` and `b` are not armed, so Heatmaster only shows their demand. Everything not listed
takes its default. Here the valve above goes to `b` although its room may be in `a`; the garage's
other valves go to `b`; every other valve goes to `a`. Armed networks are not stored in an apply,
so arm each one on the page.

## Health checks and notifications

Every problem Heatmaster detects has a severity: `warning`, `error` or `critical`. The page and the
problem entities show all of them. Home Assistant's notifications carry the serious ones.

| Severity   | Notification in Home Assistant (the bell) | Push to phones |
| ---------- | ----------------------------------------- | -------------- |
| `critical` | yes                                       | yes            |
| `error`    | yes                                       | no             |
| `warning`  | no                                        | no             |

### Notifications

- **Delay.** A problem is shown once it has lasted `delay_min` minutes (default 5) without a break.
  One that clears sooner sends nothing. A problem notifies once; it notifies again only after it
  cleared, came back and lasted the delay again. A problem whose severity rises is judged afresh at
  the new severity, and the delay counts from the rise.
- **Severity changes.** A problem that falls to `warning` loses its bell notification at once; a push
  already on the phone stays until the problem clears. If it rises again later, that is a new
  occurrence: the bell, and for a critical one the push, come again after the delay. A critical
  problem that falls only to `error` keeps what was sent, and rising back to critical sends no second
  push.
- **Phones.** `settings.notifications.push` lists `notify.<name>` services (for example
  `notify.mobile_app_my_phone`). A critical problem is pushed to each of them after the delay. With
  none listed, there is only the bell. `enabled: false` sends nothing and takes back what was sent.
  A listed service Home Assistant does not offer is left out and raises the warning
  `notify_service_missing`. A service listed twice is refused (`notify_service_duplicate`).
- **Clearing.** When the problem clears, its notification is dismissed and a push is taken back with
  `clear_notification` on the same tag, so nothing is left on the phone. Clearing a push is built after
  the companion app's documentation and is expected to work; it is verified on a real phone at install.
- **Failures.** A notification or push Home Assistant rejects is tried again after 5 minutes, for as
  long as the problem lasts. Dismissing a notification and taking a push back are tried once: if that
  call fails, the notification or push stays until you clear it by hand. The problem stays on the page
  either way.
- **Which problems.** Every `error` and `critical` problem on the page can notify, including the ones
  Heatmaster raises about itself: `pacing_unreadable`, a pacing file it cannot save and the label write
  problems. Since 0.13.1 a failed save of `config.json`, the ledger, `state.json` or the originals copy
  notifies too. The one exception is a disk on which Heatmaster cannot even mark `state.json` as old, such as
  a read-only one: then no notice at all goes out until a save works, and only the page shows the problem
  (see [When the disk is full](#when-the-disk-is-full)).
- **Long outages.** While any link is down, a transport is unusable or the ledger cannot be read, nothing
  is dismissed. A link that stays down (a second transport left offline, say) keeps every notice up until
  it is back or removed from the config.
- **Text.** Title "Heatmaster: <problem>", in `settings.language`. A notification's id and push tag
  are `heatmaster_problem_<problem key>`; the window and Away notices are separate and unchanged.

#### Restarts and the start grace

What was shown and pushed is kept in `state.json`, so a restart does not send again what you already got
(except [after a full disk](#when-the-disk-is-full)).
For 10 minutes after a start, and until the Home Assistant link has loaded, the problem list is not whole
(readings and reports are still arriving). In that time only the problems that report their own failure
(`config_unreadable`, `state_unreadable`, `tick_failed`) can notify, and nothing is dismissed. So a
problem that is present at the start notifies about the grace plus its delay after the start, and one that
cleared while Heatmaster was down is dismissed up to 10 minutes late.

While `state.json` cannot be read, the three self-reporting problems still notify (from memory, and
dismissed normally once the state can be read again). Other notices wait until it can be read.

#### While the Home Assistant link is down

Heatmaster sends notices through Home Assistant, so while that link is down nothing can be shown or
pushed. A notice that is due is sent within about 5 minutes of the link being back, if its problem still
lasts. The link's own `link_down` is an `error`; `link_down` for every other link (Zigbee2MQTT, the broker)
is `critical`.

While any link is down, a transport is unusable or the ledger cannot be read, Heatmaster cannot see every
problem (a valve's problems, for example, need its link). So it takes nothing back then: a notice whose
problem it no longer sees stays, and is dismissed (and its push taken back) once the links are back and the
problem is really gone. Problems it does see still notify as usual, so a Zigbee2MQTT `link_down` is still
shown and pushed.

When the Home Assistant link comes back after a drop, Home Assistant may have restarted, and it does not
keep its notifications across a restart. So Heatmaster shows each notice whose problem still lasts in the
bell again, under the same id (when Home Assistant kept it, the same notification is just updated). Phones
are not pushed again. A restart of Heatmaster itself shows nothing again.

### The checks

- **`valve_battery_low`.** A managed valve's battery below 20 % is a `warning`, below 10 % an `error`. The
  warning clears at 22 %, an error falls to the warning at 12 %, so a reading near the edge does not flap.
  No reading, no problem.
- **`contact_battery_low`** (0.11.0). The same for the battery of a room's contact, in the same bands
  (below 20 % a `warning`, below 10 % an `error`; clear at 22 % and 12 %).
- **`valve_off_schedule`** (`warning`). A TRVZB on its schedule does not show the point that came in
  force, within 5 minutes, at least twice within a day. It tells you the valve's own week or clock is not
  reliable; Heatmaster's correction (see "A TRVZB in `auto` off its week") already moves the valve. It
  lasts until a day after the last miss.
- **`room_not_warming`** (`warning`). Heating has run in a room for 60 minutes and its temperature rose
  by less than 0.3 C. It is not judged while the room cannot be expected to warm (an open window, off, a
  season hold, no temperature, or a heat network of its valves with outputs that is decided off). As for
  heat demand, only a valve that reports and whose own reading is plausible counts as running.
- **`notify_service_missing`** (`warning`). A phone service in `push` that Home Assistant does not offer.
- **`vacation_calendar_missing`** (`warning`, 0.13.0). The calendar in `vacation.calendar` does not exist in
  Home Assistant, so it plans no vacation.
- **`vacation_calendar_unread`** (`warning`, 0.13.1). The calendar has given no reading for an hour, while Home
  Assistant itself is connected. New and changed events are not known; an event found earlier still counts.
- **`feed_lost`** is now an `error`, after 10 minutes (it was a warning after 60). The valve has gone
  back to its own sensor. As soon as a valve's feed is newly lost, Heatmaster pushes the room
  temperature to it at once, or as soon as the feed's minimum spacing allows.
- **An output Home Assistant restarted under.** The next tick compares each output with the wanted
  state and commands it again if it differs, so a Home Assistant restart while an output was on is
  caught on the first tick.
- `heat_output_missing` and `heat_output_not_following` are `critical` while their network is armed
  (`error` while not).

### Why a valve is not in sync

A valve that is not in sync shows a reason, on the page and in the API as `syncReason`:

| `syncReason`         | Meaning                                |
| -------------------- | -------------------------------------- |
| `frozen`             | the room is frozen                     |
| `writes_held`        | writes to valves are stopped           |
| `not_heard`          | not heard from the valve yet           |
| `not_taken`          | the valve did not take the setting     |
| `waiting_for_budget` | waiting for the write budget           |
| `waiting_for_valve`  | sent, waiting for the valve to confirm |
| `valve_silent`       | the valve is not responding            |

### Config and state

`settings.notifications` is optional: `enabled` (default `true`), `delay_min` (0 to 60, default 5) and
`push` (a list of `notify.<name>`, default none). The config stays at version 3. `state.json` moves to
**version 6**, which adds the notice memory; a version 5 file is migrated with none.

## Example config

```yaml
settings:
  timezone: Europe/Amsterdam
  hold_writes: true
  notifications:
    delay_min: 5
    push:
      - notify.mobile_app_my_phone
schedules:
  - id: main
    name: Main
    week:
      - days: weekdays
        temperature:
          "00:00": 16
          "06:30": 20
          "22:00": 16
      - days: weekend
        temperature:
          "00:00": 16
          "08:00": comfort
          "23:00": 16
  - id: away
    name: Away
    week:
      - days: all
        temperature:
          "00:00": 14
default_schedule: main
rooms:
  living_room:
    sensors:
      - ref: ha:sensor.living_temperature
        weight: 2
      - ref: ha:sensor.shelf_temperature
  bedroom:
    schedule: away
```

The keys of `rooms` are Home Assistant area ids. A room with no entry, or no `schedule`, uses
`default_schedule`; a room with no `sensors` runs its valves on their own sensor, with no push and
no problem. A sensor's `weight` is above 0 and at most 10, and 1 when left out. There is no valve
list anywhere. An entry for an area that is not a room (yet) is kept and shown as unused; an area
may get a valve later. A schedule that a room uses cannot be deleted.

The config has no version number. A `version` key in a document you apply or import, or in the stored file,
is accepted and ignored; the next save leaves it out. A config in the shape of 0.1 is not converted any more,
see [Upgrading from 0.1](#upgrading-from-01).

A schedule's `week` is a list of blocks, applied in order; every weekday must be in at least one block. A
later block replaces the whole day plan of each day it names, so `all` followed by `[fri]` gives
friday its own plan; a block whose days are all overridden later is refused. `days` is a list
of day names (`[mon, wed]`), or one of `all`, `weekdays` (mon to fri) and `weekend` (sat, sun).
`temperature` maps each time, in quotes, to a temperature or a preset name, and holds `"00:00"`.
A document in the 0.1 shape (a `default_week` with a list per day) is refused.

Home Assistant gets, through MQTT discovery, one device per room (temperature, target
temperature, problem and sync entities) and one "Heatmaster" device (problem, problem count,
dry run mode, and the "Turn on dry run" button). The room device also holds the room's thermostat and
two selects, see [The room thermostat](#the-room-thermostat).
Their entity ids are `<platform>.heatmaster_<room id>_<kind>` (for example
`sensor.heatmaster_living_room_temperature`); this needs Home Assistant 2025.10 or newer, which
reads the discovery key `default_entity_id`. Older releases ignore it and name the entities from
their names.

## First run

1. The page shows the rooms Home Assistant gives (and the valves in no room), and whether each
   valve has reported yet.
2. Write the config: the schedules and a `default_schedule`. A new config starts in dry run mode unless it
   says otherwise (`hold_writes`). The first start of a fresh install does so too, so no valve
   is written before you have seen every room. Labels are still mirrored and the one-time sensor
   import still runs while writes are held, because they are not valve writes.
3. Preview: check the valves that join, their captured originals and the planned writes. The
   captured originals are what Zigbee2MQTT's cache held at that moment; a preview asks each
   joining valve to report, so preview once more before applying if a value looks wrong.
4. Apply. No valve is written yet; Heatmaster only asks the valves to report.
5. Check the rooms, the problems and the diagnostics.
6. Press "Turn off dry run".

This is the only confirmation Heatmaster asks for. After it, rooms and their changes follow Home
Assistant with no Apply.

## Labels

Heatmaster keeps these Home Assistant labels in step with its config, in both directions, while it
runs.

| Label                      | On            | Meaning                                                                                                                |
| -------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `heatmaster_ignore`        | area          | The area is no room. Read only; you create and set it.                                                                 |
| `heatmaster_schedule_<id>` | area          | The area's room uses schedule `<id>` (a `-` in the id becomes `_`). Named "Heatmaster: <name>". Heatmaster creates it. |
| `heatmaster_temp_sensor`   | sensor entity | The entity is a temperature sensor of its room.                                                                        |
| `heatmaster_window_sensor` | binary sensor | The entity is a window contact of its room (since 0.4.0). Same rules as `heatmaster_temp_sensor`.                      |
| `room_temperature_sensor`  | sensor entity | Your own automation's label. Read once per room by the sensor import, never written.                                   |

**Config to Home Assistant.** Heatmaster creates one label per schedule (it creates the name
`heatmaster_schedule_<id>`, then renames it to "Heatmaster: <name>"), puts the room's schedule label
on each room's area (a room on the default schedule wears the default's label too, so your
automations see every room's schedule), and puts `heatmaster_temp_sensor` on every sensor any
`rooms` entry lists (unused entries too), and takes it off sensors no entry lists. It adopts an existing label with the right id, and
removes the labels of schedules that no longer exist.

**Home Assistant to config.** A label edit made while Heatmaster runs becomes a config revision,
listed on the page as "changed in Home Assistant", newest first (the last 20 are kept):

- Moving a schedule label onto an area, or changing which one it wears, changes the room's
  schedule. Taking the schedule label off an area, with none left, puts the room back on
  `default_schedule`. With two schedule labels on one area the newest wins and the other is removed.
- Adding `heatmaster_temp_sensor` to a sensor puts it in the room of its own area, else its
  device's area, with weight 1. Removing the label takes the sensor out of every room that lists
  it. If the area is not a room, or the sensor fails the checks (not a temperature sensor, belongs
  to a valve, unknown to Home Assistant, the room has 16 sensors already), the label stays and a
  problem names the sensor; no room changes.

A label edit that would need a config entry the config cannot hold (more than 64 entries, or an
area id that is not 1 to 64 lowercase letters, digits and underscores) changes nothing, and a
problem says so; the sensor import leaves such a room out the same way. The next mirror may put the
labels back as the config has them.

Heatmaster's own label writes never come back as revisions.

**The config wins at start and at every reconnect to Home Assistant.** Labels are set to match it,
so a label edit made while Heatmaster was not connected is undone.

**Heatmaster owns every label whose id starts with `heatmaster_schedule_`,** and touches no other
label except the `heatmaster_temp_sensor` assignments. A label `heatmaster_schedule_<id>_<n>` (for
instance the `_2` Home Assistant adds when a name is taken) is treated as foreign: a problem names
it, and it is never deleted.

A failed label write shows a problem and never blocks valve control; each label command times out
after 10 seconds.

Window contacts follow the same rules with the label `heatmaster_window_sensor` on a `binary_sensor`
(the entity's area, else its device's area); the limit is 16 contacts per room. Problems:
`contact_label_unused` for a labelled contact no room can take, and a listed contact that Home
Assistant does not know is reported like a missing sensor.

Known limits:

- **No compare-and-set.** Home Assistant cannot make a label write conditional. A user edit to an
  area's or sensor's labels that lands between Heatmaster's reload of the registries and its write
  is overwritten.
- **Home Assistant stops answering just after a write.** A user edit to one of that write's
  targets may be reverted until the first settle after Home Assistant answers again.
- **Two Home Assistant stalls within a few seconds.** If Home Assistant stops answering twice in a
  row, once at the end of a label write and once for a reload just after it, a late echo of
  Heatmaster's own write can be read as your edit: a room's schedule assignment may go back to the
  older config. It shows as a "changed in Home Assistant" revision, which you can undo by applying
  the config again.
- **A label edit just before a mirror.** A label edit made in the 5 seconds before Heatmaster
  writes the labels (after an apply, at a reconnect, after a room change, or right after another
  write) is not taken: the labels are set back to the config.
- **A sensor a room already lists.** A `heatmaster_temp_sensor` label on a sensor that a room
  already lists is ignored, so it cannot move the sensor into another room. To move a sensor
  between rooms, edit the config.
- **Schedule ids** may not end in `-<digits>` or `_<digits>` (`schedule_id_reserved`), and two ids
  that differ only by `-` and `_` are refused (`label_id_duplicate`). Numbered
  `heatmaster_schedule_*_<n>` labels are never touched.
- **With no schedule in the config nothing is managed:** no label writes, no pulls.

## Upgrading from 0.1

Since 0.10.0 a config written in the shape of 0.1 or 0.2 (a stored `config.json` of version 1 or 2) is no
longer converted: Heatmaster reads it as unreadable and manages no room. **Upgrade through 0.9.x first**; it
converts the old config, and 0.10.0 then reads the result. The notes below describe what that conversion did.

- Each old room's `area_id` became its key under `rooms`. Room ids became area ids, so a room whose old id
  differed from its area's got new Home Assistant entity ids (`<platform>.heatmaster_<area id>_<kind>`); the old
  ones stay in Home Assistant until deleted there.
- **The first start after a conversion is held** (no valve is written), like a fresh install, because it may
  adopt valves you left out on purpose. Look at the rooms, then press "Turn off dry run" once.

**Sensors, once per room.** The first time a room exists while Home Assistant is loaded (on a
fresh install, after a conversion, or when a room appears later, for example once Zigbee2MQTT lists
its valve), Heatmaster fills it, if it has no sensors, from the entities in its area labelled
`room_temperature_sensor` (the entity's area, else its device's area), with weight 1. The page
lists these as "changed in Home Assistant". Each room gets this once; afterwards only
`heatmaster_temp_sensor` counts for it.

**Handing a room over from your own automation.** If an automation of yours feeds the valves from
`room_temperature_sensor`, it keeps doing so: Heatmaster does not touch that label, and two
writers would fight. A problem ("still carry room_temperature_sensor") names each room where both
exist. Once Heatmaster has pushed a temperature to a room's valves for the first time, remove
`room_temperature_sensor` from that room's sensors, or turn the automation off for the room.
Nothing else needs to change: the sensors keep their `heatmaster_temp_sensor` label.

## Upgrading to 0.3.0

- Heatmaster now writes valve modes. Valves are in `auto` while a room follows its schedule, and
  in `heat` or `off` while it is overridden or off.
- The first start of 0.3.0 has no `state.json`: every room is on its schedule and every valve is
  taken over, so a valve left in `heat` or `off`, or at a held setpoint, is put back to `auto`.
- **Valves joined before 0.3.0 keep their mode, setpoint and frost protection on release.** Their
  records hold no such originals, and they are not changed afterwards. Valves that join from 0.3.0
  on get them given back.
- Heatmaster treats an outside write, such as an automation that sets a valve's setpoint, as a
  person's change: it becomes the room's override. The room's `origin` says which valve it was.
- The problem `valve_not_auto` is gone: Heatmaster sets the mode, so a valve not in `auto` is
  no longer reported.

## Upgrading to 0.4.0

- Window handling is on in every room with the defaults. Temperature-drop detection is on, so every
  room with a sensor can enter open-window mode; no room has contacts yet.
- The valves' own window detection is switched off (`open_window: OFF`) in every room with a sensor
  (`valve_detection: off_when_watched`). Valves in other rooms are left alone. Set `valve_detection:
leave` to keep it as it is.
- `state.json` moves to version 2 by itself.
- **There is no downgrade to 0.3.x without restoring the app's backup.** 0.3.x cannot read a
  version 2 `state.json`, the `open_window` originals in the ledger, or `settings.window` in the
  config; it would show `state.json` as unreadable. Take a backup before upgrading.
- Labels: Heatmaster now also owns `heatmaster_window_sensor`.

## Upgrading to 0.5.0

- Every schedule gets the default season settings: `default` in Winter and Autumn/Spring, `off` in
  **Summer**. **From 1 June every room is held off** (`frost_heat` at the `frost` preset) unless its
  schedule has a Summer week of its own. Add one under `seasons.summer` to keep heating in Summer.
- There is no outdoor source, so the gate stays open and Autumn/Spring acts as Winter. Set
  `settings.seasons.outdoor.source` to turn the gate on.
- The config stays at version 3; an older config needs no change.
- The TRV-ZBT's days are read back from Zigbee2MQTT. A factory-fresh TRV-ZBT takes about 1.5 hours to
  join.
- `state.json` moves to version 3 by itself.
- **There is no downgrade to 0.4.x without restoring the app's backup.** 0.4.x cannot read a
  version 3 `state.json`, `settings.seasons` and `settings.season_off` in the config (0.5.0 writes
  them in full the first time it saves the config), or a `season_off_setting` change in the ledger;
  it would show them as unreadable, and Start over does not help, since it sets aside only
  `state.json`. Take a backup before upgrading.
- New entities: the "Heatmaster" device gets "Season", "Active season", "Heating allowed" and "Outdoor
  temperature"; each room gets "Season off action" and "Change while season off".

## Upgrading to 0.6.0

- With no trackers listed nothing changes: the house stays Home. List `settings.house_modes.presence.trackers`
  to turn Away on; a planned vacation range works without trackers.
- The config stays at version 3; an older config needs no change. A missing house-mode key takes its
  default (30 minutes to Away, `eco`; Vacation after 24 hours, `frost`).
- `state.json` moves to version 4 by itself.
- **There is no downgrade to 0.5.x without "Start over".** 0.5.x cannot read a version 4 `state.json`;
  it shows it as unreadable and Start over sets it aside. The config's `house_modes` and
  `house_mode_change` keys (written in full the first time 0.6.0 saves the config) are refused by 0.5.x
  too, so restore the app's backup instead. Take a backup before upgrading.
- New entities: the "Heatmaster" device gets "House mode" (select and sensor), "Occupied" and "Vacation";
  each room gets "Change while away".

## Upgrading to 0.7.0

- With no `child_lock` set anywhere nothing changes: no lock is written and none is saved.
- The config stays at version 3 and the new key is optional. `state.json` is unchanged.
- **A downgrade to 0.6.x needs every policy unset and no `child_lock` original left in the ledger**
  (a valve's saved original is dropped when its room goes `off`, or put back when it is released).
  0.6.0 also refuses the config's `settings.child_lock` key (written in full the first time 0.7.0
  saves the config) and a saved `child_lock_setting` change, so restore the app's backup instead.
  Take a backup before upgrading.
- New entities: the "Heatmaster" device gets "Child lock"; each room gets "Child lock".

## Upgrading to 0.8.0

- With no network configured nothing changes: the implicit network `house` shows the demand, no
  output is configured, none is switched, and no output problem is raised.
- The config stays at version 3 and the new keys are optional. `state.json` moves to **version 5**
  (a version 4 file is migrated, with every network off).
- **A downgrade to 0.7.x needs the app's backup restored.** 0.7.x cannot read `state.json` version
  5, and it refuses the new config keys (`heat_networks`, `valves`, `settings.heat_demand`,
  `settings.frost_floor_c`, `settings.heat_network`, `settings.heat_output`, a room's `heat_network`
  and `heat_request`), which are written in full the first time 0.8.0 saves the config. Take a
  backup before upgrading.
- New entities: one "Heat demand" per heat network (`binary_sensor.heatmaster_heat_demand` for the
  implicit one), and "Heat request" on each room. New problems: `frost_floor`, `heat_fail_safe`,
  `heat_output_max_on`, `heat_output_not_armed`, `heat_output_missing`,
  `heat_output_not_following` and `valve_no_heat_network`.
- Nothing is switched until you configure an output **and** arm its network on the page.

## Upgrading to 0.9.0

- Notices are on by default: errors and criticals appear as Home Assistant notifications after 5 minutes.
  Add phones under `settings.notifications.push` to get critical problems pushed.
- The config stays at version 3 and `settings.notifications` is optional. `state.json` moves to **version 6**.
- **A downgrade to 0.8.x** is refused by 0.8.x for a config that holds `settings.notifications` (remove the
  section first) and for `state.json` version 6 (restore the app's backup). Take a backup before upgrading.
- New problems: `valve_battery_low`, `valve_off_schedule`, `room_not_warming` and
  `notify_service_missing`. `feed_lost` is an error after 10 minutes. Rooms show why a valve is not in sync.

## Upgrading to 0.10.0

- **Stored files lose their `version` key.** `config.json`, `state.json`, the ledger, `pacing.json` and the
  originals copies are written without one, each on its first save. A file that still has `version` loads, and
  the key is ignored. A newer build reads what an older build wrote and brings it up to date in memory.
- **Going back to an older build is not supported.** An older build refuses the new files. Take a backup
  before upgrading, and restore the app's backup to go back.
- **The upgrade report is gone.** The "Configuration converted" box on the page, `POST /api/upgrade/dismiss`
  (now 404) and the `config.v3.json` copy beside `config.json` are removed. A config of version 1 or 2 is no
  longer converted, see [Upgrading from 0.1](#upgrading-from-01).
- **The saved config shows every default.** `settings.notifications`, each network's `armed`, each output's
  `invert` and each room entry's `heat_request` now appear in it. A key is left out only where leaving it out
  means "none" or "inherit". The meaning of the config does not change.
- **`state.json` is more forgiving.** A section that is missing reads as its default. A malformed notice
  entry, or a `notices` section that is not an object, is dropped and the rest loads; the log shows one
  warning, `state.json notices dropped`, at the start. Any other bad section still makes `state.json`
  unreadable. If a dropped entry's problem had already cleared, its bell notification stays until you dismiss it.
- **New MQTT topic `heatmaster/system/problems/all`** (retained), with every problem, for a companion such as
  the planned Repairs integration:
  `{ "problems": [ { id, kind, severity, subject, name, data, fix } ] }`. The list is in the same order as on
  the page, with no limit. `id` is stable across restarts. `fix` is one of `resync`, `refresh_valve`,
  `restore_valve`, `forget_valve`, `reset_state` or `pick_entity`, or `null` when the problem has no fix.
  The contract is additive: a consumer ignores fields, kinds and fix codes it does not know. The existing
  `heatmaster/system/problems` attributes topic (50 entries and `more`) is unchanged. The MQTT command that
  carries out a fix comes later, with that companion.

## Upgrading to 0.11.0

- **Every Home Assistant user can open the sidebar entry.** Before, only administrators could; the
  `panel_admin` option is gone from the app. What a user may change depends on the role, see
  [The web panel](#the-web-panel). **Supervisor 2026.10.4 or newer** is needed.
- **The page is a panel.** The earlier page stays at `classic.html` (the admin menu has a link) until
  the panel has all its tabs, in 0.12 to 0.14.
- **New room keys,** all optional: `limits`, `override_max_h` (also under `settings`), `house_modes`
  and a `role` on each contact. The saved config writes `house_modes` and each contact's `role` in full,
  so an older build reads the file with unknown keys and refuses it: **a downgrade to 0.10.x needs the
  app's backup restored.** Take a backup before upgrading.
- New problem: `contact_battery_low`.

## Upgrading to 0.13.0

- **A planned vacation set by hand now also ends when someone comes home,** and not only on its date.
  `vacation.end` is `either` in every config that does not have the key, also for a range that runs during
  the update. If everybody was home all the time, the range goes on until the next arrival. Choose
  `vacation.end: date` to keep it as it was.
- **After a planned vacation that ends on its date the house is heated for 4 hours** when nobody is home,
  and then goes to Away. 0.12.0 went to Away after the Away delay. See [When a planned vacation
  ends](#when-a-planned-vacation-ends).
- **With `forced_until: cleared`** a Home that is forced before or during a vacation no longer ends with
  that vacation. It stays until it is set back to `auto`.
- **The same mode sent again keeps how long it lasts,** also from the select or an automation. 0.12.0 took
  `forced_until` as it was at that moment. You notice this only if you change `forced_until` while a mode
  is forced.
- **Else nothing changes in the heating until you set something new.** The other new settings start with
  values that keep the house as it was: no near-home zones, no calendar, silent trackers left out and no
  delay at the end of Away. Without trackers the first two points change nothing either.
- **The panel has two new pages,** [Seasons and modes](#the-seasons-and-modes-tab) and
  [House settings](#house-settings). The Classic page stays for the heat source and for mending problems.
- **Diagnostics hide more:** the calendar, and the times that tell when nobody was home.
- **Take a backup before upgrading.** Restoring it is the way back to 0.12.0. The first save of the config
  writes the new keys, whoever or whatever makes it (the panel, a select in Home Assistant, a label).
  0.12.0 does not know them, so it cannot read the config and freezes every valve. With trackers the same
  happens with a `state.json` that was saved while nobody was home. 0.13.0 also keeps a copy of the older
  config, see [Rollback](#rollback).

## Pending valves

A valve that is in a room but fails a join check is listed under "Valves waiting to join a room"
with its reason, and is tried again every tick (30 seconds). Most reasons clear by themselves.

The exception is unknown originals: some of the valve's current settings cannot be read, so they
cannot be saved and given back later. Heatmaster never accepts that by itself. Press "Accept
unknown originals" on that valve to take it over anyway, knowing that those settings cannot be
restored when it leaves. Without it the valve stays pending, unwritten.

## What Heatmaster does to a valve

It overwrites the valve's schedule, and sends it again at every start, after a rejoin, after a
Zigbee2MQTT restart and once a day. **The valve's old schedule is not saved and not put back.**
The sensor source (and on TRV-ZBT the active group) is saved and put back on release. Since 0.7.0, in a
room with a child-lock policy it also holds the valve's `child_lock`, see [Child lock](#child-lock).
Since 0.3.0 it also sets the valve's mode and setpoint to follow the room's state, and its frost protection.
**The valve's `system_mode`, setpoint and frost protection** are saved when it joins and put back
on release, with one exception: **the setpoint is put back only when the original mode was `heat`**,
because a setpoint written to a TRVZB in `auto` would switch it to `heat`.

Heatmaster limits how often it writes to a valve: a bucket of 6 requests (writes and asks to
report) per valve, one more every 30 minutes. The time the bucket is full again is kept in
`/data/pacing.json`, so a restart, or a restart loop, does not refill it. One exception: after a
start, a valve's first ask to report needs no token when its bucket is empty, at most once every
30 minutes per valve (the time is kept in the same file), so a change made on the valve while
Heatmaster was stopped is seen at once. If that file cannot be read, every valve starts with an
empty bucket and no free ask for 30 minutes, and the page shows a problem.
Child-lock writes take nothing from this bucket. They have a second one of the same size, which starts at
the first one's level after a restart; locking a valve leaves 2 of its requests for unlocking it again.

TRV-ZBT: Heatmaster uses schedule group 3 and does not save what it held. A valve whose active
group is already 3 can join; its group 3 is overwritten. Since 0.5.0 its days are read back from
Zigbee2MQTT and compared day by day; if the valve reports another edit group, group 3 is asserted
alone. A factory-fresh TRV-ZBT takes about 1.5 hours to join, because its days are confirmed by
read-back before it counts as in sync. After a release the active group is back;
Zigbee2MQTT's "group to edit" stays 3.

## Rollback

Going back to an older build is not supported since 0.10.0: the older build refuses the files the newer
one wrote. If you must, restore the app's backup from before the update. Home Assistant does not offer an
older version of an app to install, so the backup is what brings it back.

**0.13.0 can read the files of 0.13.1,** as they have no new keys. After a full disk let one save work first
(the problem `store_write_failed` is then gone): 0.13.0 does not see that the file is old, and a room can
otherwise stay at Heatmaster's own low temperature until its next schedule change.

**The files of the version before.** Since 0.13.0 the first start of a new version copies them before
anything is saved: `config.json` to `config.before-<new version>.json` in `/data` and in the public folder
(`/config`), and `state.json` to `state.before-<new version>.json` in `/data` only, as it can hold
calendar titles and when nobody was home. `/data/version.json` says which version ran last. A copy that
exists is never replaced, and none is deleted. So when you go back and then update to the same version
again, there is no new copy: take a backup before that too. If a copy fails, the start goes on and the log
has one warning.

**If 0.12.0 runs again without its backup,** for example in a plain container, it cannot read the config.
It takes the copy back like this:

1. Open `config.before-0.13.0.json` in the public folder, beside `originals.json`.
2. Copy the object after `"config":` inside `"data"`, from its `{` to the matching `}`. The whole file, or
   all of `data`, is refused.
3. Open the Classic page as an administrator and replace the text under "Configuration (YAML)" with it.
4. Tick "Overwrite the unreadable configuration", press "Preview", then "Apply". The valves are controlled
   again.
5. If the room states cannot be read either, press "Start over" beside that problem. Until then rooms
   cannot be changed and there is no house mode.

Lost are all config changes made on 0.13.0 and, with "Start over", what was set by hand in rooms, a forced
mode and a planned vacation.

The rest of this section is about leaving Heatmaster.

Give the valves back by putting the label `heatmaster_ignore` on each of their areas in Home
Assistant, with writes released. Wait until no valve is listed as releasing, and until the rooms
are gone from the page. Then uninstall. (Applying a config with no rooms no longer does this: rooms
come from Home Assistant, not from the config.)

## What uninstall deletes and keeps

- `/data` (the config, the room states, the saved originals, `pacing.json`, `version.json` and the copies of
  older files) is deleted.
- The public folder (`/config`) stays, with `originals.json`, its four older copies and
  `config.before-<version>.json`.
- The devices in Home Assistant stay until they are deleted there.
- The labels `heatmaster_schedule_*` and `heatmaster_temp_sensor` stay on their areas and sensors
  until you remove them in Home Assistant.
- A valve that was not released keeps Heatmaster's schedule and falls back to its own sensor when
  the temperature stops coming.

## When a file cannot be read

An unreadable config freezes every valve; apply a config with the overwrite switch, and the old file is
kept beside the new one. A config in the shape of 0.1 or 0.2 is unreadable too, see [Upgrading from
0.1](#upgrading-from-01). A `state.json` with a bad notice entry still loads (the entry is dropped), and
since 0.13.0 so does one with a damaged calendar part (see [`state.json` and Start
over](#statejson-and-start-over)). With any other bad section it is unreadable, and "Start over" sets it
aside. A file written by a newer build than the one that reads it is not supported.

**An unreadable ledger:** "Import saved originals" takes the newest readable copy from the public folder.
After a reinstall the same button brings back the originals of valves that were not released; until it is
pressed no valve can join. Originals that are not wanted are forgotten afterwards, valve by valve.

## When the disk is full

Since 0.13.1 a full disk no longer stops the heating. Heatmaster goes on with what it has in memory and tries
to save the room states again at every tick (30 seconds) and once when it stops. The problem
`store_write_failed` stays until a save works, and it notifies like any other error. **Free some space before
you restart Heatmaster or update it,** as a restart is what costs something. A save that failed leaves no
half-written file behind that would take up space.

**The room states** (`state.json`) are the changes in the rooms, a season or house mode set by hand and the
planned vacation. While they cannot be saved, the house still goes from Away to Home when you come back, and
you can change rooms, the season, the mode and the vacation. The panel then says "Accepted" instead of
"Saved", and that a restart would lose the change.

**If Heatmaster restarts before a save has worked,** it starts from the older file:

- **What was set in the meantime is lost.** A room's change is gone. A Vacation that you cleared in that time
  comes back, and the rooms go down to its temperature again. So look at the house mode and the rooms after
  such a restart.
- **A turn of a knob may be undone.** Heatmaster cannot tell its own last write from yours then, and could
  take its own 7 °C of a Vacation for your wish and keep it. So every valve is
  [taken over](#taking-over-a-valve): what it shows does not count as a person's change until it has shown
  what Heatmaster wants. That ends for each valve by itself; a silent one is taken over when it is heard.
- A push to your phone may come a second time. How often a valve may be written to is kept on the same disk,
  so an app that restarts again and again can write more often than usual.

To know after a restart that the file is old, Heatmaster keeps an empty file beside it, `state.saved`, and
renames it to `state.ahead` while saves fail. Leave both alone.

**When that is not possible either,** it is as before 0.13.1. That is so on a read-only disk, and can be so on
one that was full already when 0.13.1 started for the first time. The house then stays in the mode it had, also
in Away when you come home. No mode and no setpoint is written, a heat source is not switched on, changes in
the rooms, of the season, the mode and the vacation are refused, and no notice goes out. Schedules and room
temperatures still go to the valves. The next save that works ends it.

**The config, the valves' records (the ledger) and the copy of the originals.** When one of them cannot be
saved, only the valves that need that save wait: a valve that joins, changes its room or is released gets no
write and no room temperature, and one that has a room temperature already falls back to its own sensor. Only
`store_write_failed` says why. Where just one of a valve's own settings is not saved yet, its child lock or
`open_window`, only that setting waits, and the room gets warm. All other valves go on.

- **The ledger and the copy** are saved again at every tick while a valve needs it, until it works. The copy
  is caught up only while Heatmaster runs: after a restart it is written with the next change of the ledger.
- **A change that you make** to the settings, schedules, child locks or rooms' setup is refused, and so is
  forgetting a valve. The panel says that the files could not be written, and to check the disk. Nothing of it
  is in force and Heatmaster does not try it again by itself, so it is no problem that stays: save again once
  there is space.
- **Dry run mode** is in force at once when it is turned on, also when it could not be saved. Then the problem stays, as a restart
  would lose it.
- **A change of the config that Heatmaster makes itself,** for example from a label in Home Assistant, is not
  tried again at every tick. Its problem ends with the next save of the config that works, or with a restart.

## One instance only

Two Heatmasters on one broker would both write. The one started last wins; the other stops writing
and says so. The instance that stopped stays stopped until it is restarted, also after the other
one is gone; `/api/health` answers 503 and the page says so, and its valves get no temperature. The container stays healthy on purpose: a watchdog restart would let it take the broker session back, write the valves again and fight the other instance. Three broker
restarts within 30 seconds look the same to Heatmaster and stop it too; restart Heatmaster after
such an outage. On an MQTT 3.1.1 broker this count of dropped connections is the only sign of a
second instance, so an MQTT 5 broker, which names a takeover, is recommended.

## The broker is trusted

Anyone who can publish on the MQTT broker can change what Heatmaster believes about the valves and
can stop it. Give the broker a login and keep it off untrusted networks. A wrong MQTT password is
tried again only every 30 seconds, and the page names it.

No MQTT fault makes the container unhealthy (a broker that is down, a refused login, a second
instance): the server keeps trying by itself or stays stopped for good, and a restart would not
help or would do harm. Only a server that does not answer does. The page and `GET /api/health` (503,
code `mqtt_fault`) show it.

## When the app halts

If the server fails five times within 15 minutes the container stops (exit code 1). Under Docker's
restart policy, or with the app's Watchdog switch on, it is started again and halts again at once
until 15 minutes have passed since the first of the five starts. The valves then lose the
temperature feed and fall back to their own sensor. The app's log says why; `DOCS.md` carries the
same line and says where the log is.

## Dry run mode

In dry run mode Heatmaster works everything out as usual and saves every change, but writes nothing to any
valve and switches no heat source: no settings, and no room temperature either. It still asks the valves for
their readings. Each valve goes on with the settings it has. In the config it is the key `hold_writes`.

An administrator turns it on and off on the House settings page, which asks first. While it is on, the panel
says so above every page, for everyone; an administrator can turn it off there and in the admin menu too.

In Home Assistant the button "Turn on dry run" (`button.heatmaster_stop_writing`) turns it on. It cannot turn it
off: that needs the page, because it needs a look at what each valve will get back. Put the button on a dashboard
if the family should be able to stop Heatmaster. Before 0.13.1 all this was called "Stop writing" and "Release
writes", and the panel had a button for it in its header.

## Language

The panel speaks the language of your own profile in Home Assistant, English or Russian. For any other language
it takes the first of the browser's languages that it knows, else English. The names and notices that Heatmaster
makes in Home Assistant have a setting of their own: "Language of names and notices in Home Assistant" on the
House settings page. The Classic page still has its own switch.

## Time zone

Zigbee2MQTT's host must have the right time zone, because the valves take their clock from it.

## Development

A pnpm workspace: `packages/core` (pure decision logic), `packages/server` (the shell) and
`packages/web` (the web page). Conventions are in [STYLEGUIDE.md](STYLEGUIDE.md).

```
pnpm install
pnpm check   # lint, types, tests
pnpm build   # the web page, into packages/web/dist/
```

Requires Node 26 and pnpm (see `packageManager` in `package.json`).

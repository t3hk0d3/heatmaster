# Heatmaster

Heatmaster runs room schedules and weighted room temperatures on Sonoff radiator valves through
Zigbee2MQTT; since 0.3.0 each room is one thermostat. The full documentation is in the README:

- [What it is and what it needs](https://github.com/t3hk0d3/heatmaster#what-heatmaster-is)
- [Rooms come from Home Assistant](https://github.com/t3hk0d3/heatmaster#rooms-come-from-home-assistant)
- [The room thermostat](https://github.com/t3hk0d3/heatmaster#the-room-thermostat): room states, end
  rules, the climate entity and its two selects, changes made on a valve, frost protection,
  `state.json` and Start over
- [Open windows](https://github.com/t3hk0d3/heatmaster#open-windows): contacts, the
  `heatmaster_window_sensor` label, detection by a fall of the temperature, the limit and its
  notification, a person's change during an opening, the valves' own detection and the settings
- [Seasons](https://github.com/t3hk0d3/heatmaster#seasons): date ranges, a schedule's week per
  season, days written ahead and the TRV-ZBT read-back, forcing a season, the outdoor gate, heating
  off in Summer and the settings of that hold, the entities
- [House modes](https://github.com/t3hk0d3/heatmaster#house-modes): presence from trackers and zones,
  near-home zones, silent trackers, Away, Vacation (planned ranges, after Away and from a calendar), what
  each schedule does, a person's change, forcing a mode, the entities
- [A vacation from a calendar](https://github.com/t3hk0d3/heatmaster#a-vacation-from-a-calendar): which
  event counts, when it starts and ends, ignoring one, what is saved and who sees it
- [Child lock](https://github.com/t3hk0d3/heatmaster#child-lock): the three policies, room, schedule and house levels,
  the saved original lock, release, a lock undone by hand, the entities
- [Heat demand and heat networks](https://github.com/t3hk0d3/heatmaster#heat-demand-and-heat-networks): why a
  room calls for heat, the frost floor, heat networks with outputs and membership, the timings, the pulse,
  the fail-safe and the start hold, arming on the page only, the entities, and the wiring note
- [The web panel](https://github.com/t3hk0d3/heatmaster#the-web-panel): the two roles, the Rooms tab, the
  quick change sheet, room setup, adding a room or a valve, the admin menu, the Schedules tab, the Seasons
  and modes tab, House settings, and the room settings added in 0.11.0 (override limits, the longest
  override, ignoring house modes, contact roles)
- [Install as an app](https://github.com/t3hk0d3/heatmaster#install-as-an-app)
- [First run](https://github.com/t3hk0d3/heatmaster#first-run)
- [Labels](https://github.com/t3hk0d3/heatmaster#labels)
- [Upgrading from 0.1](https://github.com/t3hk0d3/heatmaster#upgrading-from-01)
- [Upgrading to 0.3.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-030)
- [Upgrading to 0.4.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-040)
- [Upgrading to 0.5.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-050)
- [Upgrading to 0.6.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-060)
- [Upgrading to 0.7.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-070)
- [Upgrading to 0.8.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-080)
- [Upgrading to 0.9.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-090)
- [Upgrading to 0.10.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-0100)
- [Upgrading to 0.11.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-0110)
- [Upgrading to 0.13.0](https://github.com/t3hk0d3/heatmaster#upgrading-to-0130)
- [Pending valves](https://github.com/t3hk0d3/heatmaster#pending-valves)
- [What Heatmaster does to a valve](https://github.com/t3hk0d3/heatmaster#what-heatmaster-does-to-a-valve)
- [Rollback](https://github.com/t3hk0d3/heatmaster#rollback)
- [What uninstall deletes and keeps](https://github.com/t3hk0d3/heatmaster#what-uninstall-deletes-and-keeps)
- [When a file cannot be read](https://github.com/t3hk0d3/heatmaster#when-a-file-cannot-be-read)
- [When the disk is full](https://github.com/t3hk0d3/heatmaster#when-the-disk-is-full)
- [One instance only](https://github.com/t3hk0d3/heatmaster#one-instance-only)

**Valve modes.** From 0.3.0 Heatmaster sets the mode of every valve it manages. An override is held in
`heat`, so a valve left in an override stays at its temperature while the app is stopped, until the app
runs again. Releasing a valve puts back its mode, its frost protection and, only if its original
mode was `heat`, its setpoint. Valves joined before 0.3.0 keep theirs.

**Windows.** From 0.4.0 a room whose window is open (a listed contact, or a fast fall of its
temperature) is held at freeze protection and goes back to its thermostat when the window is closed.
On upgrade, detection by temperature is on and the valves' own window detection is switched off in
every room with a sensor. `state.json` moves to version 2, so **a downgrade to 0.3.x needs the app's
backup restored**.

**Seasons.** From 0.5.0 each schedule can run a different week in Winter, Autumn/Spring and Summer
(1 Dec, 1 Mar, 1 Jun and 1 Sep by default), and **Summer is off unless a schedule opts in**: from 1
June every room is held off at freeze protection. In Autumn/Spring a warm spell, read from an outdoor
source you choose, turns heating off too. The TRV-ZBT's days are read back, so a factory-fresh one
takes about 1.5 hours to join. `state.json` moves to version 3 and the config gains the season settings, so **a downgrade to
0.4.x needs the app's backup restored**. Take a backup before upgrading.

**House modes.** From 0.6.0 the house is Home, Away or Vacation. List trackers
(`settings.house_modes.presence`) and rooms drop to the `eco` target after the house has been empty for 30
minutes; a planned vacation range or 24 hours of Away drops them to `frost`, written into the valves'
days. Each schedule can follow, ignore or set its own target per mode. Nothing changes until you list
trackers or set a range. `state.json` moves to version 4, so **a downgrade to 0.5.x needs "Start over"**
(or the app's backup restored). From 0.13.0 a Home Assistant calendar can plan the vacation, zones near
home can start the heating early, and you choose how a planned vacation ends and how long a mode set by
hand lasts. Two things change by themselves: a vacation set by hand now also ends when someone comes home
(`vacation.end: date` keeps it as it was), and after one that ends on its date with nobody home the house
is heated for 4 hours before Away. With `forced_until: cleared` a Home set by hand before or during a
vacation now stays after it. Everyone who can open the page sees the title and dates of the calendar
event. **A downgrade to 0.12.0 needs the app's backup restored,** so take one before the update.

**Child lock.** From 0.7.0 each room can hold its valves' child lock: `off` (the default, the lock is never
touched), `always`, or `when_away` (locked while the house is Away or Vacation). Set it per room, per
schedule or for the house (`child_lock` in the config, or the "Child lock" selects); a room takes its
own value, else its schedule's, else the house's. A locked valve ignores its knob and buttons, while
changes through Home Assistant or Zigbee2MQTT still work. From 0.13.1 `when_away` opens by itself once the
house could not see anyone for 10 minutes, because Home Assistant is gone or no tracker reports: the family
may be back and must be able to turn the heating up. So a child who is alone at home during an outage can turn
a knob; `always` stays locked. The valve's own lock is saved when a policy
first applies and put back when the valve leaves Heatmaster. A lock undone three times within 24 hours,
by a person too, raises "does not keep its child lock". With many Away/Home changes in a short time a
valve may stay unlocked while you are away, but it is unlocked promptly when you come home. With no policy
set nothing changes. **A downgrade to 0.6.x needs every policy unset and the app's backup restored.**

**Heat demand.** From 0.8.0 Heatmaster decides, room by room, whether the house needs heat (a room
below its target, a valve heating, or a room below the frost floor), and shows it as "Heat demand" and
"Heat request" entities. It can also switch heat sources: a **heat network** has outputs (`switch` or
`input_boolean` entities) that follow the demand with an on-delay, minimum on and off times and a
maximum on-time, and fall back to a fail-safe when the readings go stale. **An output drives the boiler's
demand input, never its mains power.** Nothing is switched until you configure an output and **arm** its
network on the page (never by a config apply or import). `state.json` moves to version 5 and the config
gains new keys, so **a downgrade to 0.7.x needs the app's backup restored**. Take a backup before
upgrading.

**Who can open the page.** Every Home Assistant user. Administrators set rooms up; everyone else is
"family": they can see everything and change a room's temperature and its room options, the house
mode and the vacation range, the season and the child lock, and ignore an event of the vacation calendar,
while room setup, the house's settings, the YAML editor and other setup parts are locked. An administrator is
told by Home Assistant's own user list, never by a header, and a user that Home Assistant does not list or cannot
be asked about is family. Needs Supervisor 2026.10.4 or newer.

**Web panel.** From 0.11.0 the page is a panel with a Rooms tab (cards or tiles, a room page, a quick
change sheet) and, for administrators, room setup, Add room, Add valve and an admin menu. A room can
have override `limits`, a longest override (`override_max_h`), `house_modes: ignore` and an `inner_door`
role for a contact. Since 0.11.1 a house mode is chosen and then saved. From 0.12.0 it has a Schedules tab:
everyone sees each schedule's week, and administrators edit it (presets or a curve, a week per season, Away,
Vacation and child lock), assign schedules to rooms and choose the default.
From 0.13.0 it has a Seasons and modes tab, and a House settings page behind the gear for administrators.
Since 0.13.1 "Stop writing" is called dry run mode and is on that page: it asks first, and while it is on
nothing is written to any valve; their readings still come in. The panel speaks the language of your profile
in Home Assistant if that is English or Russian, else a language of your browser that it knows, else English.
The earlier page stays at `classic.html`. **A downgrade to 0.10.x needs the app's
backup restored.**

**When the disk is full.** From 0.13.1 the heating goes on from memory, a problem and a notification say that
the room states could not be saved, and Heatmaster tries again every 30 seconds. Free some space before you
restart or update the app. If it restarts before a save has worked, what was set in the meantime is lost, also a
cleared Vacation, which then comes back and cools the rooms, and a turn of a knob in that time may be undone. A
change to the settings, schedules, child locks or a room's setup is refused while there is no space; save it
again afterwards.

**When the app halts.** If the server fails five times within 15 minutes the container stops (exit
code 1). With the app's Watchdog switch on it is started again and halts again at once until 15
minutes have passed since the first of the five starts. The valves then lose the temperature feed
and fall back to their own sensor. The app's log (Settings, Apps, Heatmaster, Log) says why.

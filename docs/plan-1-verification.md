# Plan 1 live verification

Heatmaster 0.1.0 (`ghcr.io/t3hk0d3/heatmaster:0.1.0`) on the user's Home Assistant, installed as an app from
`https://github.com/t3hk0d3/heatmaster#plan1-foundation`. Writes are counted from a recording of `zigbee2mqtt/#`
(the house's own automation also publishes `…/set/external_temperature_input` every 5 minutes; those are not Heatmaster's).

## Step 1: publish and install, nothing configured (2026-11-16)

- Tag `v0.1.0` pushed; the release workflow passed (container test, amd64 + arm64 image). The image is public:
  an anonymous pull works, so the Supervisor needs no registry login.
- Home Assistant has the "Heatmaster" device with four entities: problem (off), problems (0), writes held (off),
  stop writing. No room device.
- Zigbee2MQTT's log: no `/set` from Heatmaster. Seven `/get` (20:35:56–20:36:16 UTC), one per valve, all from the
  user pressing "Ask to report" on the page; none sent by Heatmaster on its own.
- Finding (minor): the problem entity has no explicit name, so Home Assistant names it in its own language
  ("Heatmaster Проблема") while the other three are English. Fix: give it a name like the others.

## Steps 2–3: preview and apply with writes held, room Кабинет (TRVZB `heating/mancave`, battery 92%)

- Preview, then Apply about a second later (20:42 UTC). Applied: HA gained the room device (temperature 21.3,
  target 19, problem, sync `held`); "writes held" on. No `/set` from Heatmaster.
- `/get` for the valve: 20:42:01.065 (the preview's ask) and 20:42:02.169 (the tick's refresh after the apply). The
  apply's own ask was refused by the one-a-minute limit, as planned.
- Finding (minor): direct asks are not known to the core's pacing, so the tick's refresh went 1.1 s after the
  preview's ask, under the 2 s spacing between requests to one valve.
- Finding (minor): room entity ids are doubled (`sensor.kabinet_kabinet_*`), and entities without an explicit
  name take Home Assistant's language ("Температура", "Проблема") beside English ones ("Target temperature", "Sync").
- Problem `valve_not_auto`: the valve is in `heat` (manual, set point 22 by hand). Every valve in the house runs
  manual `heat`; the on-valve weeks are unused. Correct by design (Heatmaster does not change the mode).
  User decision: change the room's week to 22 °C from 07:00 to 23:00 (16 °C at night), then switch the valve to `auto`.

## Plan 2 (0.2.0): rooms from Home Assistant, room Кабинет (2026-11-17/18)

- Before the update every area except Кабинет's (`mancave`) was labelled `heatmaster_ignore`. The update to 0.2.0
  converted the stored version 2 config (log: `config converted`, `fromVersion` 2) and started with writes held.
- Labels mirrored: `heatmaster_schedule_mancave` ("Heatmaster: Mancave") on the area, `heatmaster_temp_sensor` on
  `sensor.sensor_th_cabinet_temperature` (imported from `room_temperature_sensor`). The one problem was
  `legacy_label_present` for Кабинет.
- Handover: `room_temperature_sensor` removed from the sensor; the problem cleared. The user released writes;
  Кабинет went `in_sync`. The valve was switched to `auto` from Home Assistant; `valve_not_auto` cleared, no problems.
- In `auto` the valve holds Heatmaster's target (18 °C at night). Push: the sensor changed to 19.9 at 00:28:43 and the
  valve's external temperature followed at 00:28:45, with the user's automation no longer feeding this room.
- Open: the other areas join one at a time by removing `heatmaster_ignore` (live rollout).

## Plan 3a (0.3.0): room thermostat, room Кабинет (2026-11-25)

Times are local (CET). The `chauffage` integration was uninstalled before the test.

- Install: the Supervisor's clone of the repository followed `plan1-foundation`, the default branch when the
  repository was added, so it never offered 0.3.0. Deleting the merged `plan1-foundation` and
  `plan2-rooms-from-ha` branches made its pull fail. The user then uninstalled the app and added the
  repository again. 0.3.0 installed as `6f549332_heatmaster`, a fresh install (log: "a fresh install: the empty
  config is saved with writes held"). The 0.2.0 data is lost, so the upgrade from 0.2.0 was not verified live.
- Config again: schedule `mancave` (18 °C, 22 °C from 07:00, 18 °C from 23:00), the default, and the room's
  sensor `ha:sensor.sensor_th_cabinet_temperature`. Without the sensor entry the config would have taken the
  `heatmaster_temp_sensor` label off and the valve to its internal sensor. The preview before the apply showed
  `sensor_source → internal` because no sensor had been read yet; after the apply it was gone.
- Originals recorded at join: external sensor, frost 7, `heat`, 22. The valve was in `heat` 22 before the
  release. Applied at 02:55 with writes held; on release the week was written again (the same values)
  and `heat → auto`; Кабинет `in_sync`, target 18, no problems. Home Assistant has
  `climate.heatmaster_mancave` and the selects "Override ends" and "Schedule".
- Climate entity: 21 °C at 03:23:27 became an override (origin `climate`, rule `next_change`, end 07:00); the
  valve showed `heat` 21 at 03:23:57. The 30 s are the 10 s pause after an override starts plus the tick.
  `auto` at 03:24:07 resumed the schedule; the valve was `auto` 18 one second later.
- Knob, valve in `auto`: one click at 03:26:22 switched the valve to `heat` at its last manual setpoint (21);
  the room became an override at 21 with origin the valve. No write followed.
- End rule: "For a set time" made the room's rule `timer` (120 min); the running override kept its 07:00
  end. 20 °C at 03:26:47 ended at 05:26:47; the valve showed 20 at 03:27:29. Resume schedule (the page's
  route) at 03:28:05: `auto` 18 two seconds later. Putting the select back wrote `override_end:
  next_change` into the room's entry instead of removing it (a known item, left for later).
- Restart: an override of 21 from the climate entity, the app stopped at 04:05:58. In `heat` the knob's
  first click only woke the display; two more set 22 (reported 04:07:14). The app started at 04:07:25 and
  wrote nothing to the valve. It did not ask the valve either: the saved request budget was 0.38 of a
  token. The valve's next report (04:18:12, after Heatmaster's push of the room temperature) made the room
  an override at 22 with origin the valve; the knob's value was never overwritten.
- Finding: after a start, a valve is not asked to report while its saved budget is empty, so a change made
  while the app was stopped waits for the valve's own next report, and the room stays `pending` until the
  first ask (a mark on a readable group clears only on an answer to an ask). The first ask went at
  04:26:25, when the budget reached one token; its answer confirmed every readable group. The week, which
  the TRVZB cannot report on request, stays marked until it is written in full, with the next token (about
  04:56); Кабинет shows `pending` until then. Fix in 0.3.1: a valve's first ask after a start needs no
  token, at most once every 30 minutes per valve. Writes keep the saved budget, so restarts cannot
  wear the valve.
- Afterwards: the override ended at 07:00 and Кабинет went back to its schedule. Later that day it was
  `in_sync`, the valve `auto` 22, no problems; since the restart one schedule write (the week sent again)
  and one thermostat write (back to `auto`).
- The window valve (TRV-ZBT) was not part of this test.
- 0.3.1 (2026-11-26): the budget of Кабинет's valve was run down to 0.1 token with four overrides from
  the climate entity. With the app stopped, a Zigbee2MQTT `/set` of setpoint 22 stood in for the knob.
  At the start (15:52:46) the valve was asked at the first tick without a token, and 2 s later the room
  was an override at 22 with origin the valve (11 minutes under 0.3.0). The week, sent again with the
  next token, keeps the room `pending` until then.

## Plan 3b (0.4.0): windows, room Кабинет (2026-11-28/29)

Times are UTC. Both Кабинет contacts were unavailable (dead batteries), so the contact steps used a fake: a
retained `{"state":"online"}` on `zigbee2mqtt/sensor/door/mancave-window/availability`, then
`{"contact":…}` on the device topic. Afterwards the availability went back to a retained `offline`.
A Zigbee2MQTT `/set` stood in for the knob.

- Install (2026-11-28 13:01): the tag's release built `ghcr.io/t3hk0d3/heatmaster:0.4.0`. `main` was
  fast-forwarded, the store reloaded, and the app updated in place from 0.3.1. Кабинет came up `in_sync`
  (valve `auto` 22), no problems, the window settings at their defaults. Home Assistant had the window
  binary sensor (attributes `triggers`, `open_contacts`, `since`, `suspended`, `limit_reached`), the
  switches "Window handling" and "Temperature drop" and the four window selects. The valve's
  `open_window` read back `OFF`. It was off already, so no write was made and the ledger records no
  original for it.
- Temperature, a real drop (2026-11-29): the room sensor reported 22 at 12:36:39 and 21 at 13:08:32.
  Heatmaster opened the window at 13:08:33 (trigger `temperature`). The valve went to `heat` 7, and
  climate `hvac_action` showed `off` with `window: open`. The user confirmed a window had been
  opened then: a true detection, one second after the sensor reported the fall. The opening ended
  after its fixed 30 min: at 13:38:39 the valve was `auto` 22 again, heating.
- Contact by config: the contact was added to the room's `contacts` through the config API (revision 5),
  because it has no area in Home Assistant and a label alone would not place it in a room. Heatmaster
  put `heatmaster_window_sensor` on it. Its reported closed state was then 34 s old, so for the rest
  of the 60 s close debounce it counted as not closed and showed in the opening's `triggers`. It
  dropped out at the end of the debounce and held nothing.
- Contact opens: open at 13:39:39.5. At 13:40:19.7 the valve was `heat` 7 (30 s debounce plus the
  tick). The binary sensor was on with `open_contacts` naming the contact, and the climate showed
  `hvac_action` `off`, `window: open`.
- Person's change: setpoint 21 by `/set` at 13:40:30. The room became an override at 21 (origin the
  valve, ending at the next change, 22:00) and the opening was suspended. The binary sensor went off
  with `suspended: true`, and the climate showed `heat` 21 with `window: suspended`. Over the next 45 s
  the valve stayed at 21: no write back.
- Contact closes at 13:41:27. After the 60 s debounce the room had no opening and kept the override at 21.
  Resuming the schedule (DELETE `/api/rooms/mancave/override`) put the valve back to `auto` 22.
- Label to config: taking `heatmaster_window_sensor` off the contact in Home Assistant became revision 6,
  with the contact gone from the room.
- Not run: the 2 h limit and its notification (optional), and a faked temperature drop (the real
  one above covered the rule). No notification was raised; there were no problems at the end.

## Plan 3c (0.5.0): seasons, room Кабинет (2026-12-01)

Times are UTC. A Zigbee2MQTT `/set` stood in for the knob. A recorder on `zigbee2mqtt/heating/mancave`
and its `/set` topic logged every message.

- Install (19:15): the tag's release built the image; the app updated in place from 0.4.0 (no
  backup). Heatmaster's device had "Season", "Active season", "Heating allowed" and "Outdoor
  temperature", and Кабинет had "Season off action" and "Change while season off". Active season
  `winter` since 1 Dec, next change `autumn_spring` on 1 Mar; gate open, reason `winter`. Кабинет
  stayed `in_sync` (valve `auto` 22), no problems. The saved state loaded without a problem;
  `state.json` itself was not opened.
- Outdoor source (19:21, revision 9): `seasons.outdoor.source: ha:weather.weer_home`. The backfill
  read 149 samples at once: every `temperature` of the last 24 h in Home Assistant's history (150
  states, one `unavailable`). The value was 5.85 against a plain mean of 5.88 (range 4.2–7.8). The
  gate stayed open, reason `winter`.
- Days ahead (19:30, revisions 10 and 11): a winter week for Mancave equal to its default but for
  Thursday 07:00 at 21. One `/set` carried `weekly_schedule_thursday` alone; the valve echoed it
  1.7 s later and stayed `auto` 22, `in_sync`. Removing the winter week wrote Thursday back the same
  way, one message.
- Forced Summer (19:37:48): the season entities changed at once (`summer`, forced until 1 Mar,
  heating allowed off with reason `summer`), and the climate showed `season_hold: summer`,
  `hvac_action: off`. The valve's write waited for its token (the two day writes had left 0.5) and
  went out at 19:45:53 as `heat` 7, echoed in 1 s. No days were written (Summer is `off` for Mancave).
- Person's change in Summer: setpoint 21 by `/set` at 19:47:52. The room became an override at 21
  (origin the valve, ending at the next change, 22:00) with `season_hold: resumed`. Heatmaster
  wrote nothing back.
- Back (19:48): "Auto" first, then resume the schedule, so that one write would do. The room went to
  `auto` 22 at once, `pending` until the token.
- Gate (19:57, revision 12): `threshold_c` 3.5 (the average, 5.83, above 3.5 + 2) and Autumn/Spring
  forced. The gate closed at once, reason `warm`, and the climate showed `season_hold: warm`. The
  pending write took the new target with no extra write: `heat` 7 at 20:15:53, echoed in 0.7 s.
  Revision 13 put the threshold back to 10 (gate open at once, reason `cold`), and "Auto" back to
  winter. The valve went back to `auto` 22 at 20:45:53 (one `/set` of `system_mode`), `in_sync`, no
  problems.
- Seen: every valve write after the first waited for a token (one per 30 min), so a forced season or
  a closed gate reaches a valve up to 30 min late when the valve has just been written. The room's
  entities show the hold at once.

## Plan 3d (0.6.0): house modes, room Кабинет (2026-12-03, local time CET)

Кабинет's valve is `heating/mancave` (TRVZB); every message on its topics was recorded with its
`last_seen`. Mancave's day is `00:00/18 07:00/22 23:00/18`.

- Install (01:34): the app updated from 0.5.0. `state.json` was migrated to v4: the house was
  `home`, reason `untracked`, `since` unknown (the sensor showed no `since`, not 1970). The four
  house entities appeared on the Heatmaster device (`select.heatmaster_house_mode` on "Auto",
  `sensor.heatmaster_house_mode`, `binary_sensor.heatmaster_occupied`, `text.heatmaster_vacation`
  empty) and "Change while away" on Кабинет's device ("Resume heating"). No problems.
- Presence (01:35, revision 16): trackers `ha:person.igor`, `ha:person.yulia`; home zones
  `ha:zone.home`, `ha:zone.near_home`. No valve write. Occupied went `on`, `tracked`, both people in
  `home`; the house reason became `presence`. No `tracker_missing` or `zone_missing`.
- Forced Away (01:35:27): the select to "Away". Heatmaster wrote `{heat, 17}` (eco) at once; the
  valve showed `heat 17` 1 s later (with M14's brief `heat 18`, `heat 7` on the way). The climate's
  `house_mode` was `away`; the house sensor `away`, `forced`, until `change`.
- Person's change in Away: setpoint 21 by `/set` at 01:35:50. The room became an override at 21
  (origin the valve, ending at the next change) with the house hold `resumed`. Heatmaster wrote
  nothing back.
- Back (01:37): schedule resumed, then "Auto" 3 s later. The resume came first, so the still-forced
  Away wrote `{heat, 17}` once (01:37:00); "Auto" then wrote `system_mode: auto` (01:37:03), and the
  valve showed `auto 18` 2 s later. Choosing "Auto" first would have saved that write.
- Planned vacation (01:37:19): the text set to `2026-12-03 01:55 – 2026-12-03 02:15`. One write,
  Thursday alone: `00:00/18 01:55/7 02:15/18 07:00/22 23:00/18` (five points); no other day. The
  valve stayed `auto 18`.
  - At 01:55:01 the house sensor went `vacation`, reason `planned`, with the range; the climate's
    `house_mode` `vacation`, target 7. The valve sent no report of its own; a `get` at 01:56:50
    answered `auto 7`. Heatmaster wrote nothing at the start.
  - At 02:15:31 the valve reported `auto 18` on its own (31 s after the minute, as M25's TRVZB).
  - At 02:17:21 (the end plus 2 min) the range was dropped and Thursday written back once
    (`00:00/18 07:00/22 23:00/18`). The text entity went empty, the house `home` by `presence`.
- End (02:20): "Auto", the text empty, Кабинет `in_sync` on its schedule, no problems. The trackers
  stay configured (the user's choice).
- Seen: the TRVZB moves to a point written ahead without reporting it; only the next report or a
  `get` shows it. Heatmaster judges the valve from its days and mode, so this needs nothing.

## Plan 3e (0.7.0): child lock, room Кабинет (2026-12-08, UTC)

Кабинет holds one valve, `heating/mancave` (TRVZB). The TRV-ZBT `heating/living-room/window` has no
area, so it was only watched. Every message on both valves' topics, and on `heatmaster/+/child_lock`,
was recorded with its `child_lock` and `last_seen`.

- Release: tag `v0.7.0` built and published the image; `main` fast-forwarded to it. App backup
  `f8da0dd6` (0.6.0) taken first.
- Install (01:30:20): the app updated from 0.6.0. `select.heatmaster_child_lock` ("Off") and
  `select.heatmaster_mancave_child_lock` ("Default") appeared; the room showed `off` from `house`.
  The ledger had no `child_lock` original. No problems. No lock write in the first 10 min.
- Found at install: the first refresh (01:30:21) asked six keys, `child_lock` last. Nine answers
  carried Zigbee2MQTT's cached `LOCK`, then the valve's own answer said `UNLOCK` (01:30:38); a `get`
  at 01:31:07 said `UNLOCK` again. The valve had lost its lock at some time after 12-03 22:56 without
  reporting it; Zigbee2MQTT and Home Assistant showed `LOCK` from their cache. Heatmaster wrote no
  lock (none was wanted under `off`). A one-day and a seven-day schedule write of unchanged values
  each left a fresh `LOCK` in place, so the schedule write is not the cause. Locked again by hand
  (01:32:17).
- `always` (01:40): `originals.child_lock: locked` saved, no write; the room showed `always` from
  `room`, the valve `locked`, `in_sync`.
- Unlock in Zigbee2MQTT (01:41:33): Heatmaster wrote `LOCK` at 01:41:35.3, 1.4 s after the valve
  confirmed the unlock. The original stayed `locked`.
- `when_away`, house Home (01:42): `UNLOCK` written at 01:43:27.
  - Forced Away (01:44:51): eco written at once. `LOCK` waited for the lock budget (2.44 tokens, 3
    needed) and went out at 02:00:20.3, as computed.
  - "Auto" (02:00:3x): `system_mode: auto` at 02:00:42, then `UNLOCK` at 02:00:44.9.
  - A second Away/Auto at once: eco at 02:01:00, no lock write (1.01 lock tokens). The return to
    auto waited for a heating token (the startup refresh and week, eco, auto and eco had used them)
    and went out at 02:30:20. The lock budget took none of those tokens.
- "Default" (`off`, 02:02): `originals.child_lock` dropped, no write; the valve stayed `UNLOCK`.
- Release:
  - "Always" (02:03) with the valve `UNLOCK`: `originals.child_lock: unlocked` saved. `LOCK` written
    at 03:00:20.3 when the lock budget allowed; the valve confirmed it after 14 s (slower than M28's
    0.3–2.5 s).
  - The device's area cleared (03:00:45). Heatmaster wrote `{heat, 22}` (03:00:50.7) and `UNLOCK`
    (03:00:53.2); the valve showed both. The release finished after its 15 min hold (03:16:20): the
    record moved to `released` with `child_lock: unlocked`.
  - Back in Кабинет (03:18): with the room's `always` still in the config (the room and its select
    are gone while it has no valve), the valve rejoined: a `get`, `auto`, the week, then `LOCK` at
    03:18:29.8. The new record took `open_window: off` as an original too.
  - "Default" (03:19): the lock original dropped, the valve kept `LOCK`.
- End (03:21): house "Off", Кабинет "Default" (`off` from `house`), house mode "Auto" (Home by
  presence), not held. Mancave `managed`, `in_sync`, `auto`, no problems. A `get` of `child_lock`
  answered `LOCK` on both valves.
- Seen: Zigbee2MQTT's cache can show a lock the valve no longer holds; only a `get` shows it, which
  is why `child_lock` is in the refresh.

## Plan 4a (0.8.0, 0.8.1): heat networks, room Кабинет (2026-12-08/09, UTC)

Кабинет holds one valve, `heating/mancave` (TRVZB). No boiler is wired: the outputs were two test helpers,
`input_boolean.test_boiler_a` and `input_boolean.test_boiler_b`, created for the check and deleted after it.

- Release 0.8.0: tag `v0.8.0` built and published; `main` fast-forwarded. App backup `81f2e26d` (0.7.0)
  taken first.
- Found at install: Кабинет called `frost_floor` at once. The valve's own sensor has read 4 °C since
  2026-12-04 16:52 (a `get` answered 4 too) while the room sensor read 21.2 °C. With a boiler armed, that
  would have heated without end. Fixed in 0.8.1: with a fresh room sensor, only the room temperature
  decides the frost floor, and a live valve more than 8 °C below it is `valve_temperature_implausible`
  and its heating is ignored.
- Release 0.8.1 (00:26): no frost call; the only problem was `valve_temperature_implausible`.
- Two networks, `a` (the default) and `b`, applied unarmed (00:27:22): `binary_sensor.heatmaster_a_heat_demand`
  and `_b_` appeared, the implicit house entity went away, and `heat_output_not_armed` was raised for both.
  - Override 23.5 (00:27:33): `a` wanted heat from 00:28:16 (the 30 s on-delay plus a tick). Neither helper
    changed in 10 min.
  - `a` armed (00:37:43): helper A on at 00:37:43.8.
  - Override cleared (00:38:19): helper A off at 00:38:18.1, its 5 min minimum on long past.
  - Override set again (00:39:13): helper A on at 00:43:46.6, held by the 5 min minimum off after 00:38:18.
  - Override cleared (00:44:52): helper A off at 00:48:46.6, exactly the minimum on after it went on.
- A valve entry (00:50): `z2m:0xc09b9efffeae3e00` → `b`. The valve showed network `b` from `valve`. With `b`
  armed and the override set (00:50:11), helper B went on at 00:50:41.4 and helper A stayed off.
  - An apply that removed `b`'s output was refused with 409 `heat_network_armed`.
  - Helper B switched off by hand (00:51:31.4): back on at 00:51:46.6; no `heat_output_not_following`.
- Stale check, one hour with both networks armed and `b` on (00:53–01:53): **failed**. `b` went stale at
  00:53:46, 01:11:46 and 01:44:16, each time raising the critical `heat_fail_safe` with reason `fail_safe`,
  and was fresh again at 00:56:20 and 01:20:13. Each stale came 15 min after the room's last observation
  (the room sensor changed only once, at 01:29:11, 21.5 → 21.4 °C). The fail-safe kept helper B on, so the
  output did not change. Cause and options: `docs/backlog.md`, "A network goes stale while its room is
  steady". `a`, with no rooms, stayed idle and fresh.
- End (01:54): override deleted, both networks disarmed, the original config applied (revision 28, no
  networks or valve entries), both helpers deleted. The implicit `binary_sensor.heatmaster_heat_demand` was
  back (off), network `house`. The only problem left is `valve_temperature_implausible`.
- Found at the end: the valve went to `auto` but kept 23.5 (a `get` at 01:55:53 and 01:58:14), and
  Heatmaster showed it `in_sync` at target 18. A fresh `auto` (01:59:15) and the same week re-written in
  one message (01:59:56) left it at 23.5. Setting 18 by hand (`heat` 18, 02:01:07) and then `auto`
  (02:01:26) left it at `auto` 18, `in_sync`. See `docs/device-notes.md` item 30 and `docs/backlog.md`.

## 0.8.2: the live fixes (2026-12-09, UTC)

- Release: tag `v0.8.2` built and published; `main` pushed. App backup `3d379b7b` (0.8.1) taken first.
  Installed at about 11:55; `stale_after_min` raised from 15 to 120 by an apply (revision 29).
- The mancave valve answered `auto` 18 at midday with its week at 22 (a `get` at 11:59:09, 12:00:46 and
  12:02:19). The reports before 12:00:51 fell inside the 2 min after the start-up week write and were left
  alone. On the 12:02:19 report Heatmaster wrote `{heat, 22}` (12:02:21); the follow-up `auto` waited for a
  write token (0.21 left after the start-up writes) and went out at 12:26:04. At 12:28 the valve showed
  `auto` 22, `in_sync`, two thermostat writes in 24 h and no `setting_not_holding`. The house network was
  fresh (`demand`); the only problem left is `valve_temperature_implausible`.
- Seen: the valve again failed to take its own schedule point (`auto` 18 at noon), so this TRVZB's schedule
  or clock is suspect; TRVZB firmware 5129 is offered (it runs 5124).

## 0.9.0: health checks and notifications (2026-12-14/15 and 2026-12-20, CET)

- Release: tag `v0.9.0` on `c776e16`, image built and published; installed 2026-12-15 00:48 without a backup (the
  user's call). `config.json` loaded (`ok`), `state.json` read as v6 with an empty `notices` map, both links up.
  Кабинет's valve showed `unverified` with the new sync reason `not_heard`.
- The Кабинет TRVZB had been offline in Zigbee2MQTT since 2026-12-13 19:09. Heatmaster does not read Zigbee2MQTT's
  availability, so `valve_silent` (error) rose 2 h after the start (02:48:57), as designed; nothing notified in the
  10 min start grace.
- The bell for it was due at 02:53:57 but was created only at 07:57:27, after the Home Assistant WebSocket closed and
  reopened twice (07:52:19, 07:52:35). No push (no phone configured). The cause was not found: the app's log and
  the Supervisor's log for that night had rotated out by the time it was looked at, and Home Assistant keeps no
  record of the calls. The code retries a failed show every 5 min and logs the first failure at warn; a connection
  that stays up but stops answering is not detected (no WebSocket ping), which fits but is not proven.
- 2026-12-20 (0.11.0): after a restart at 17:46 the same `valve_silent` rose at 19:46:16 and its bell was created
  at 19:51:16, exactly the 5 min delay. Phone push and its clearing are still unverified (no phone named yet).

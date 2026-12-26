# Backlog

Known follow-ups left after plans 1 and 2 (0.2.0). None blocks daily use. Each line names the place and what to do.

## Behaviour

- ~~**Un-hold after a forced hold.**~~ Done in 0.13.0 as far as the panel goes: "Release writes" clears the in-memory
  forced hold, and House settings never saves `hold_writes`. Left: applying `hold_writes: false` as YAML or through the
  API does not clear it; then "Release writes" or a restart does. The error is on the side of holding.
- **Refused registry retried every 5 s.** A registry list that Home Assistant always refuses (not a timeout) is asked
  for again every `HA_RETRY_MS` with a warning each time; back off instead.
- **Device list through link loss.** After the first `bridge/devices` the Zigbee2MQTT device list is kept through a
  broker outage, so the stranded rule trusts an old list.
- **`+`/`#` valve names.** Core counts a recorded valve that its transport lists but cannot address as stranded, while
  the page does not offer Forget; its snapshot also says `supported: true` next to `valve_unsupported`.
- **YAML export.** Strings like `0o17` are written unquoted and a YAML 1.2 import reads them as numbers (it fails loudly
  as `config_invalid`). Double-quote every string on export.
- **Page names.** Problems about sensor labels, unused entries and `schedule_in_use` may still show raw ids; the server
  should send names.
- **Forget transient.** After a stranded valve is forgotten, one tick still sees it in its room as pending
  (`valve_not_observed`) before the membership drops it.
- **TRVZB timer mode for timed overrides, see M10.** The TRVZB's own timer (`temporary_mode_select: timer`) holds a
  temperature in `auto` and ends by itself; it could carry timed overrides instead of Heatmaster's own end time.
- **TRV-ZBT cache residual (plan 3a, reduced in 3c).** The valve's days are now read back (variant A), and
  the simulator's `zbtResidual` is retired: P-own holds without it. What remains is a day write that was lost
  but whose echo entered Zigbee2MQTT's cache: it looks written, and the valve stays on the old day (with a false
  override at an old-week point) until the 24 h ask.

## Windows (plan 3b)

Known follow-ups left after 0.4.0.

- **Measurements pending (M18–M20).** M18 and M19: a knob turn in `heat` and in `off` on the TRVZB and TRV-ZBT (the
  window writes and `resume_heating` assume the 3a reports). M20: whether a valve's own window detection in a room
  Heatmaster does not watch changes its mode (3a would adopt that as a person's change). Docs change if they differ.
- **P-own exclusion is sticky.** The simulator's P-own leaves out a valve that changed rooms while a write to it was
  unconfirmed, for the rest of the run; a valve removed and re-added to the same room with a write in flight is not
  covered. The behaviour itself is a known limit (README).
- **Window writes have no pacing priority** (up to 30 minutes with an empty bucket). Give freeze protection a token first.
- **Drop rule tuned on one room.** Check other rooms' sensors (0.2 °C steps, only on a change) and adjust defaults.
- **Notices.** A pre-`try` failure in a notice is swallowed silently; no test for a stalled dismiss, the `stay` text,
  the Russian `stay` text, the minutes form or a notify timeout; `notify` recomputes the room's name at execution and
  can warn "room unknown" misleadingly.
- **Behaviour edges.** A limit set under 30 s shows as "0 min"; `rejoin_min` below `within_min` is covered by the
  kept-record rule but not validated; a rejoin keeps the old `startedAt` (the "command waits" note is cosmetic);
  a never-reported new contact settles for 30 minutes without a restart; a contact sharing a device with a sensor may
  still be polled; `knob_does_nothing` names the TRVZB for every model; a repeated `dismissed` on disabling an ended
  past-limit opening; `limitReached` deferred while the thermostat is `off` or `notify` is off (fires on the first
  live step after either changes); trails are not clamped on a clock jump back.
- **Status.** `FROZEN_VERDICT` shows the trigger `contact` for every contact room while frozen or settling; the `ha_link_missing`
  data key says `sensor` for a contact; the English time is 12-hour and the Russian "через 2 ч" reads oddly.
- **Code.** `CONTACT_PREFIX`, `SENSOR_PREFIX` and the `"ha:"` literal are repeated in `change.ts`, `labels.ts` and
  `label-sync.ts`; `committed(prune)` does two jobs; the sensor `with` rebuild in labels finds by ref;
  `entityLabels` has no doc comment; a `const window` shadows the global in the web code; `binary_sensor.*` is always
  treated as a contact in the refresh.
- **Tests.** The simulator's scenes generate no contacts; the config's window settings have no property test; no
  live-restart test with an open contact keeping `startedAt`; no test that a notice is not repeated on the next tick;
  the `ignore` knob-back test does not assert the republish after the settle.

## Seasons (plan 3c)

Known follow-ups left after 0.5.0.

- **Weather station distance.** A `weather` entity reports the nearest station, not the house; the threshold is
  the only correction.
- **Mode writes at hold starts.** When a hold starts or ends (1 June, 1 September, the gate turning) every held
  valve gets a mode write. Pacing spreads them; accepted.
- **Seven-day force writes spend tokens.** Forcing a season can write up to seven days to each valve, and a
  TRV-ZBT takes minutes per week write.
- **S3's seventh-day look-ahead.** `activePoint`'s seventh-day look-ahead may name the old season's point
  (display only). A look back from an older `heardAt` (`temperaturesNear`, `savedPointValues`) can reach a slot
  rewritten since; the previous and written weeks mostly explain such a report.
- **A knob at the date-change write.** A TRV-ZBT knob heard in the same tick as a date-change slot write
  (00:02) is not adopted and is reverted, because the desired week is unconfirmed until the read-back
  answers. With seasons this window opens every day at 00:02 in the six days before a change.
- **Season state after an unreadable config.** HA keeps the last retained season state (Heatmaster publishes
  none then).
- **Second outdoor source's history.** If its history also fails in the same HA load, nothing is logged (one
  warning per load).
- **A TRV-ZBT that never takes edit group 3** is re-asserted forever and no problem is raised.
- **The simulator's dev profile** (100 runs) can exceed the 120 s per-property budget on a slow machine.

## House modes (plan 3d)

Known follow-ups left after 0.6.0.

- **Write cost of an open Vacation.** A Vacation after Away or forced writes tomorrow's slot flat from 23:00 and
  restores yesterday's at 00:02: up to two day writes per valve per night, minutes each on a TRV-ZBT. Fewer writes
  would need the valve to hold a flat week for the whole absence.
- **Renamed zones.** Zones are matched by friendly name; a renamed zone stops matching, and `zone_missing` only
  catches one whose entity is gone. Match by the zone's coordinates or entity id if Home Assistant ever reports it.
- ~~**A calendar trigger for Vacation** (main spec 5.6).~~ Done in 0.13.0: `vacation.calendar`.
- **Arrivals while Heatmaster is down** are not seen: H5's continuity runs only after a Home Assistant link loss.
  Could use the trackers' `last_changed`, or their history since the last save.
- ~~**Diagnostics** still show absence timing through `houseMode.since` (planned) and each room's house-hold `since`.~~
  Done in 0.13.0: both are redacted.
- **`emptySince` survives removing every tracker**: listing them again while the house is empty gives an immediate
  after-Away Vacation.
- **DST:** a planned span under 1 h inside the repeated hour can stay flat until the day's next normal point.
- **Refactors:** split `thermostat.ts` and `discovery.ts` (the `control.ts` split is done, 0.10.0); `roomStatus` and
  `renderHeader` take positional parameters; duplicate weekday lookups, `sameDay`/`daysEqual`,
  `valueInForce`/`activePoint`.
- **Tests to tighten:** a malformed-input table for `parsePresenceHistory`; a tick-level pin for presence → house
  through a lost link (a tracker change during the outage); a tracker first seen through the history gets no `lastAt`.
- **Diagnostics redaction:** ~~the last tick's `tracker_missing` subjects stay unredacted for one tick;~~ done in
  0.13.0, as the last tick's trackers are redacted too. Left: redacted keys can collide.
- **Page:** the Russian "Дома · дома {n}" wording; the draft flashes back after Clear; a draft goes stale after a
  change made elsewhere.

## Release process

- The Supervisor sees a new version in `packaging/app/config.yaml` before its image exists (404). The release workflow
  should publish the image before the version reaches the branch Home Assistant reads.

## Code

- `runtime.ts`: the import-then-mirror sequence is written three times; `carryOut` hides its outcome, so `apply`
  re-implements it. ~~`executeEffects` drops the rest of the list after a failed reconciliation save (documented
  only).~~ Done in 0.13.1: only what rests on the failed save is held.
- Core: `Reconciliation.released` has no production consumer; the sensor-ref check in `failedSensorCheck` duplicates
  validation; a v2 room with `area_id: "__proto__"` vanishes without a report.
- ~~`control.ts` ↔ `join.ts` import cycle (accepted).~~ Done in 0.10.0: no value-import cycles, enforced by a test.
- Plan 1 leftovers: `main.ts` reports startup failures with `console.error` instead of the logger; `start(options,
  logger)` positional flag; move the `restorable` originals check into core `ledgerFromRaw`.

## Tests

- `packages/server/src/main.test.ts` "the seven days are published once…" is load-flaky (asserts ≤ 31 s simulated).
- MQTT takeover tests use four real 150 ms sleeps.
- The simulator's property budget (`SLOW_MS`, 240 s since 0.6.0) does not cover the dev profile's 100 runs for every seed: with
  seed 1481946975 the convergence property takes 155–170 s on its own. There is no way to pass a seed from the command
  line (`FC_PROFILE` sets only the CI seed).
- No test for a failed save of the fresh-install config at start; the label-write merge copy is not updated by an
  earlier delete in the same batch; no runtime test for the N1 stranded rule before `bridge/devices` arrives.

## Child lock (plan 3e)

Known follow-ups left after 0.7.0.

- **Per-valve schedules and overrides are dropped from the roadmap** (user decision). A valve that needs
  its own week or its own child-lock policy goes into a room of its own. The main design's §5.3 and §5.3a no longer
  list them.
- ~~**A ledger save that keeps failing** while a lock edit is pending drops that tick's later effects (same as a
  pending join).~~ Done in 0.13.1: only the write of that lock waits, or the valve that joins.
- **A person unlocking counts toward "does not keep its child lock".** Three re-locks in 24 hours raise the
  problem, as for `open_window`; Heatmaster cannot tell a person from a fault.

## Heat demand (plan 4a)

Known follow-ups left after 0.8.0.

- **Repairs mirror (after 4b, user 2026-12-13).** Problems as HA Repairs issues (severity, auto-clear, fix
  flows such as "resync now"). An app cannot create Repairs issues and MQTT has no such platform, so it needs a
  companion custom integration (Python, HACS, released in step with the app). Plan 4b (0.9.0) ships notifications only.
- **Modulating outputs.** Outputs are on/off entities only.
- **`min_rooms` above the room count** only lets the frost floor turn a network on, with no warning.
- **A network added at runtime with stale inputs** gets a start hold, which a network added at the start
  would not; a network whose inputs flap stale and fresh mid-run gets no hold, only the fail-safe.
- **Output problems are not raised while `state.json` cannot be read**, and nothing is switched then.
- **Page:** heat network problems show the raw entity id; an unjudged room publishes OFF as its request;
  the composed strings have fixed punctuation.
- **A moved valve's room** re-latches its frost floor as soon as it is below the floor; only the 0.5 C
  band is lost.
- **A valve's network in a split room:** another network's valve keeps a network fresh, since the room's
  temperature is shared.
- **Simulator:** `max_on` is not checked on a span still open at the end of a run, and the unreadable
  `state.json` is covered by core tests only.
- **Page texts:** "Heat is wanted"/"No heat wanted" show the decided state, not the want (so "Heat is
  wanted. Kept on for the minimum on time"), and "No room is calling" shows when rooms call but fewer than
  `min_rooms`; say "Heat source on/off" and "Not enough rooms are calling".
- **Page:** the heat sources go blank while `state.json` cannot be read, and a room never shows why it does
  not call (`heatRequest.heldOff`: window, season, off, no live valve).
- **A forced disarm does not survive a restart** (in memory only): write it to a sidecar, or refuse to drive
  a network whose last disarm failed.
- **A dropped "on" command still counts as sent** (`lastCommand`, `unfollowed`), so
  `heat_output_not_following` can be raised on top of a store problem while saves fail. Since 0.13.1 one is dropped
  only where the state can be neither saved nor marked, as on a read-only disk.
- **A downgrade leaves the network devices** (`<prefix>/device/heatmaster/network_*/config`) retained in the
  broker; say in "Upgrading to 0.8.0" how to clear them.
- **Network ids `__proto__` and `constructor`** pass validation; every consumer is safe today, refusing them
  is defence in depth (the rooms/valves writer in `thermostat.ts` still uses plain objects).
- **An output entity is not checked against other roles** (e.g. a presence `keep_home` entity), which could
  feed back into the house mode.
- **Validation:** a non-list `heat_networks` gives extra `heat_network_unknown` errors; the `max_on`/`min_on`
  check is duplicated in `parseHeatOutputDefaults` and `checkNetworkTimes`.
- **README:** `heat_output_max_on` is raised only for a network with outputs; the README does not say so.
- **README/CHANGELOG:** ragged wrap in the heat demand intro and the wiring note; the CHANGELOG omits the
  undecided-room point (a room whose valves are all unheard keeps its request during the hold).
- **A held-off undecided room keeps its `below` latch** through a hold (only the 0.3 C band after it).
- **`heat_output_not_following` on waiting ticks** shows only from the fourth send (by design of the count).
- **Code:** `index.ts` export placement; the implicit network object is shared by reference; `stepHeat` has
  nine positional parameters; the `ha:` prefix is still stripped privately in `presence.ts`, `labels.ts` and
  `change.ts`; `heat-demand.ts` (the `counted` comment) should read "counts toward `min_rooms`, calling or
  not".
- **Tests:** a hand-built `roomOf` helper; no test that a decided room is not replayed, or that the heat
  memories are kept while the config or state is unreadable; the frost oracle reuses the tick's own
  temperature; the not-following plan has no upper bound; the stub HA link leaves an unset output out
  instead of `missing`; D18's "never at `info`" and the ha-absent branch of `switchHeatOutput` are not
  asserted; the failed-disarm and `heat_network_armed` page paths are untested; a shadowed test variable,
  import order, and a broad `eslint-disable` in the discovery tests; `Date.now()` as a render default.

## Health checks and notifications (plan 4b)

Known follow-ups left after 0.9.0.

- **Retiring tombstones.** A retired notice's entry is dropped when its dismiss and clear are emitted, and
  those calls are tried once. Keep the entry as a tombstone until the dismiss and clear outcomes are ok, and
  retry them: this also closes the window where a crash between the save and the calls leaves a bell or a
  push behind, and lets a clear go to the push services that were current when it was pushed.
- **Dev-profile property failure, seed 57452243** ("an arrival reaches every valve's mode and setpoint").
  It fails on `main` (b9da2be) too, so it predates 4b: the counterexample is
  `z2m:0x00124b0000000001 in a: heat 20 at 2026-11-16T15:03:00, 3360s after the arrival`, a sleeping TRVZB
  while the trackers flip. A house-mode or pacing defect; reproduce with that seed under the dev profile.
- **HA restart while Heatmaster is down.** The bell is shown again only when the link comes back after a
  drop that Heatmaster saw; if Home Assistant restarted while Heatmaster was down, its lost bells are not
  shown again until their problem clears and comes back. Listing Home Assistant's persistent notifications
  on load would close this.
- ~~**Store save failures don't notify.** `store_write_failed` for `config.json`, the ledger, `state.json` or
  the originals copy never reaches the bell: notice effects run only after the tick's saves succeed, and the
  failing save is retried every tick.~~ Done in 0.13.1. Left: where the state can be neither saved nor marked, as
  on a read-only disk, still no notice goes out at all.
- ~~**A stalled Home Assistant WebSocket is not detected.** The link has no ping: a socket that stays open but stops
  answering keeps the link `up`, calls time out one by one and state events stop. Fits the 0.9.0 live check's bell
  that came 5 h late and only after a reconnect (`docs/plan-1-verification.md`).~~ Done in 0.13.1: a ping every
  minute, and a new connection after two without an answer. Left: log each notice attempt at debug, so the next case
  can be traced.
- **Zigbee2MQTT availability.** A valve Zigbee2MQTT reports `offline` is only `valve_silent` 2 h after
  Heatmaster's start; reading the availability topic would raise it at once.
- **Settling after a reconnect.** The start grace covers only a start; after a Zigbee2MQTT or HA reconnect a
  problem that needs fresh reports could be missing on the first whole tick, retire, and notify again.

## Pre-panel hardening (plan 5, 0.10.0)

- **Architecture review §5.1** (`docs/reviews/2026-12-14-architecture-review.md`, git-ignored). Ranks 3–7 are done
  in 0.10.0. Ranks 1–2 remain for the panel plan: the web component model, and the wire gaps (typed
  `ConfigView.config` / `ApplyRequest.config`, sensors and contacts in `StateView`, a problem `since`, the
  build version). Rank 7's `carryOut` / `apply` outcome fix was NOT done; the "Code" entry about it stands.
- **P3: a dropped notice entry whose problem has cleared leaves its bell behind.** A malformed notice entry in
  `state.json` is dropped (and logged); if its problem is gone, nothing dismisses the notification. Accepted:
  only a bug in notice state can produce such an entry.
- **The MQTT command that carries out a fix** comes with the Repairs companion. The feed
  (`heatmaster/system/problems/all`) names the fix code; nothing acts on it yet.
- **Envelope-level unknown keys are still accepted** (for example `config.json` `{data, extra}`), as before 0.10.
  Decide later whether "readers stay strict" covers the envelopes.

## Web panel (plan 5a, 0.11.0)

- **Configurable roles.** The two roles are fixed (password listener and Home Assistant administrators are admin,
  everyone else is family). Let the config say who is admin or which routes family may use.
- **Dev-profile property counterexample on `main`:** `house-writes.test.ts` "an arrival reaches every valve's mode
  and setpoint..." fails with seed 1779643787. Predates the panel; propose it as its own fix.
- **Core-sent Boost end and the 7-day until limit.** The page copies `BOOST_MS` and `UNTIL_MAX_MS`; send them in the
  view instead.
- **Family view of own presets, heat network and heat request.** Admins edit them in room setup, but `RoomView`
  does not carry them, so a family member's read-only room setup does not show them.
- **Add room** has no "Schedule" select, which is in the sketch; a new room follows the default schedule.
- **Valve `reads`** shows "external" while the valve reports `remote_source_offline`.

From the UX review of 0.11.0, not fixed in 0.11.1:

- **UX-14, rest:** the list of problems (0.13.0) mends nothing: its buttons are only on the Classic page, and some
  texts name controls that only that page has. They come with the Health tab. A room without a sensor shows "—",
  although its valve reports a temperature (review of 0.13.0).
- ~~**UX-15:** a failed `/api/me` shows an admin as family until a reload, without House settings, and a restart of Home
  Assistant is enough for that; read the role again when the link is back (review of 0.13.0).~~ Done in 0.13.1.
- **UX-16:** nothing shows that a card's temperature can be tapped, and tiles have no quick change.
- **UX-18:** "Turn off" in the quick change acts at once and does not state its end; make it a choice that Save
  applies.
- **UX-19:** the quick change does not show the change in force, and "Resume schedule" is always enabled. In Away it
  does not say that the room goes back to Away's temperature after a change, and "Resume schedule" leads there too,
  not to the schedule (review of 0.13.0).
- **UX-20:** config refusals beside fields are untranslated codes, and an unmanaged room "does not exist".
- **UX-21:** an old refusal stays after leaving the room; one beside a room choice stays until the next save.
- **UX-24:** the house-wide child lock sits among one room's choices, and arrowing through a closed select can
  save several times.
- **UX-25:** Add room and Add valve offer valves that must be refused, and do not say what adding one starts.
- ~~**UX-26:** with the connection lost, old values look live, the notice scrolls away and ages stop.~~ Done in 0.13.1:
  the notice stays in view and says that values may be old. Since when they are old it does not say.
- **UX-27:** valve rows on a phone have no labels, and the valve grid has no table roles. Without a label the valve's
  mode "heat" («нагрев») reads as if it were heating, as the badge has the same word (review of 0.13.0).
- **UX-29:** Russian dates on another day use the wrong case ("27 май").
- **UX-30:** Russian terms differ for one concept (зона / пространство, версия / редакция), and some are not
  idiomatic.
- **UX-31:** the Russian header takes three rows on a phone, and badges cut short the names in tiles.
- **UX-32:** sizes are fixed px, so a larger default text size has no effect.
- **UX-36:** the entity picker shows raw states without a unit, and offers a valve's own sensor.
- **UX-37:** empty house presets in room setup show no built-in value; "Limit" and "After a set time" do not say
  how long.
- **UX-38:** "armed" and "dry run" in the heat sources block are jargon, and an unavailable source is not counted.
- **UX-35, rest:** after Boost the length stays at 30 min when another preset is chosen.
- **Room setup refusals:** the first edit after a refusal drops the reasons of every field, not only the edited one's.
- **Room gone during a call:** when a room leaves the state while its quick change is being saved, a refusal is shown
  nowhere.
- **Untested guards in the panel** (right by reading): a season hold that dropped a change while an earlier override
  heats; a repeated equal saved notice; the notice with only the configuration unreadable; a busy Add dialog on a route
  change; a dialog open when leaving is declined; a busy quick change whose room goes; `settleDraft` during a save.

## Web panel, Schedules (plan 5b, 0.12.0)

- **Small week bars:** the list, "across the year" and the conflict note show weeks without hours or an axis, and every
  free temperature has one colour. Add a 00 to 24 axis, and the times on tap.
- **Technical texts:** the text for an unreadable config names buttons that only the Classic page has (also UX-14).
- **Russian wording:** "Клапаны актуальны", "Привязка" and "Действует своя неделя сезона" are correct but stiff
  (with UX-30).
- **A schedule replaced under the same id.** An administrator edits a schedule; another deletes it and makes a new one
  with the same name, so with the same id, before any state without it arrives. Save then takes the new one for the old
  one where the edited values are the same. It needs an identity of a schedule that a new one does not share.
- **Make default and a room that joins at that moment.** The dialog names the rooms of the last state. A room that joined
  since, with no state in between, moves unnamed; it follows the default like any room that joins later. Naming it needs
  the server to compare the rooms at the save.
- **A lost save, Discard, the same value again.** The steps, with no state arriving in between: a save gets no answer and
  is delayed; Discard; the same value is set again; the delayed save arrives; the other person sets the value back; then
  Save twice. The first press stops with a note, the second writes over theirs without a question. The property test in
  `config-draft.test.ts` can find it with a random seed (`pnpm test`), rarely; the fixed seed of `pnpm check` does not.
- **A lost assign or rename that went through** cannot be taken back in the same dialog; opening it again helps.
- **Browser Back** closes "Assign to rooms" with changed ticks without a question; Escape and Close ask.
- **News about a followed setting** (Away, Vacation, child lock) stands under the week, not beside its control.
- **A room that is gone** is still named by its id in the panel's note (`panel.room_not_found`).
- **Yes or no questions use the browser's `confirm`.** Where a frame or an app blocks it, Discard and leaving do
  nothing; then the panel should draw the question itself.
- ~~**The panel repeats the core's defaults** (`DEFAULTS` in `packages/web/src/panel/settings-form.ts`), as it may
  import only types from the core. A default changed in the core is not noticed there.~~ Done in 0.13.1: the copy stays,
  and `test/contract/settings.test.ts` compares it with the core.

## Web panel, Seasons and modes and House settings (plan 5c, 0.13.0)

The next phase is plan 5d: the tabs for the heat source and for health. Until then the Classic page stays.

Never tried:

- **A real touch device.** The browser runs used mouse events at phone width. The season strip's drag is the part that
  needs it most.
- **Safari and Firefox.** Every browser run was headless Chromium.
- **A screen reader.** Roles, names and live texts are tested only as markup.
- **The calendar against a real Home Assistant:** the shape of the `calendar.get_events` answer, the token's rights,
  and what a calendar answers right after Home Assistant restarts.

Open decisions of the owner, from the browser review:

- **Let any single tracker's arrival end a Vacation.** Now one phone left at home hides every other arrival, as the
  house was never empty. For now the panel names the phone.
- **Let a Home until presence changes end when everyone leaves for a trip.** Still in force when a range set by hand
  begins, it lasts through the range and heats the house even when it is empty. For now the panel says so, and to set
  Auto before leaving.

House modes and the calendar:

- **The first day of an event** (coming home only pauses its Vacation) is one rule, `arrivalOnlyStops`. Keep it or
  drop it after the first real trips. The panel has its own copy, in `packages/web/src/vacation.ts`: drop both. Since
  0.13.1 a contract test fails when only one changes.
- **The absence is measured to the step,** not to the arrival inside a lost link. A Vacation can go on as Away for
  that trip.
- **An absence wholly inside a lost link** is no arrival, so it does not end an `either` or `arrival` range.
- **A longer end read within two minutes after an event's end** loses a forced Home. Accepted, as it is rare.
- **Two quick reloads of the calendar integration** that both answer with an empty list, 10 to 30 minutes apart, drop
  an event for about 20 minutes. Remember since when the entity shows a value, and wait a little before the first
  question.
- **All-day events are picked in Home Assistant's zone** and dated in the house's. Ask for a day more on both sides
  when the zones differ.
- **Only one following event is saved.** With several trips ahead and a calendar that cannot be read, the later ones
  are not known.
- **An event not read during a whole range by hand that overlaps it** is not replaced by that range, and may start
  after it.
- **A renamed zone, or a near-home zone added around a tracker,** counts as one entry. Accepted, as it heats once.
- **One tick of Home or Away between two overlapping events** is left in two cases: dates by hand that replace the
  first are saved while the calendar cannot be read, or `calendar_match` changes so that only the second matches. It
  can cost two needless rounds of day writes.
- **Ignored and replaced events** have no limit in number, and each is saved in `state.json` with a title of up to
  1,024 characters. They go when they are over, and a usual calendar gives a handful. Save a shorter title, or set a
  limit.
- **People without a phone.** With the defaults the last phone that leaves cools a house with a grandparent in it:
  `eco` after 30 minutes, `frost` a day later. ~~Say it beside "Trackers",~~ done in 0.13.1. Left: think about no
  Vacation after Away by default, or a warmer one.
- ~~**A calendar that never answers** raises no problem; only the log and the calendar's own line in the panel say
  it.~~ Done in 0.13.1: `vacation_calendar_unread` after an hour.
- ~~**The child lock while Home Assistant is down.** A planned vacation cannot see the family come back then, and
  `when_away` keeps the knobs locked.~~ Done in 0.13.1: it opens once nobody could be seen for 10 minutes.
- ~~**A failed save of `state.json`** also holds the heating as it is: the house stays in Away when the family comes
  home, and commands are refused.~~ Done in 0.13.1: the new state is in force in memory, and the save is tried again.
- **The house mode as a list of claims.** Who wins is spread over many functions (`house-mode.ts`). One list in a
  fixed order, each claim with its end, would also give the panel its texts. A phase of its own, after the contract
  test.
- **Large files:** `runtime.ts` has grown to 3,041 lines and `house-mode.ts` to 851. Split them when one is changed
  next.
- **One name for two things:** `arrivedAt` is the arrival that the end delay of Away counts from in `HouseState`, and
  the arrival that ended a calendar vacation in `CalendarMemo`. Rename the second when it is touched.

The copies of the older version's files (`older-version.ts`):

- **An empty file can hide a copy.** After a disk that was full at the first start, the empty `config.before-…` or
  `state.before-…` counts as the copy, though it could still be made, and the log says nothing. Warn when a start
  finds one.
- **A copy that succeeds** can use up the last space, and then later saves fail. It needs less free space than about
  twice `state.json`.
- **A public folder that hangs,** and does not fail, would hold up the start: there is no time limit.

The panel:

- ~~**A dead connection looks live.** `/api/events` has no ping, so a socket left half open keeps old values and says
  nothing.~~ Done in 0.13.1: a ping every 30 s, and a new socket after 75 s without a message.
- ~~**No request has a time limit.** One that hangs keeps the quick change open and the Save buttons off.~~ Done in
  0.13.1: 30 s.
- **Leaving through Home Assistant's sidebar** drops unsaved changes without a question, as the browser does not ask
  for a removed frame. Keep the draft in the browser and offer it on return.
- **Seasons and modes for the family.** The page is long and most of it is locked for them. Put the house mode and the
  planned vacation first, and fold the settings.
- **"Stop writing" for the family.** It stands out most in the header, its Russian name reads as "stop recording", and
  only an administrator can undo it. Rename it, and move it away from the top.
- **A trip planned by hand** is shown on the Rooms tab only from a day before. Say its start in the strip.
- **Settings are saved as a whole config,** so the browser has to merge and ask. Let the server take single fields and
  refuse each one by itself.
- **A week with one constant temperature** can get a false "a change waits" note: `sameEnd` in `room-line.ts` takes a
  missing `nextChangeAt` as another end. The core should send which end "until the next change" takes.
- **A shortened longest override** is not seen by the "replaces" note, as the state names the cut end, not the saved
  one.
- **"Vacation until <date>"** in a room's line also stands for an `arrival` range before its end, which may last
  longer, and while no tracker reports.
- **The Classic page** fills its vacation fields with a range past its end, and cannot ignore a calendar event. It
  goes with plan 5d, so this is not worth a fix.
- **A refused setting is named in the bar only on the two new pages.** Schedules and room setup still say only that
  something was refused.
- **A refused entry of a list is not named:** "The same entity is listed twice" does not say which one.
- **The time zone select** is one list of a few hundred zones, with no search.
- **The first setup:** without a schedule a room's card says only that Heatmaster does not manage it, with no way to
  the Schedules tab, which explains it. In a Russian Home Assistant the language still starts as English.
- **The latest end of a Home over a vacation** ("… at the latest") is not so when the range is cleared, or the event
  is ignored or deleted: the Home can then stay until the next presence change, and that text does not say it.
- **Without trackers and with a keep-home entity on** a calendar event does not begin, so a Home set by hand outlasts
  it. The panel names the event's end.
- **A Home set within the Away delay after everyone left,** during a range with `either` or `arrival`: the panel says
  that it can last on after the vacation, but an arrival ends both. The state shows only that the house was still at
  Home.
- **The panel knows one calendar event,** as the state holds one. It does not say that a Home lasts on through a
  second event that begins before a range after the first is over.
- **A Home set in an empty house over a trip that a range set by hand follows,** with `vacation.end: date`: the panel
  says that it ends when someone with a phone comes home, but an arrival during the range does not end it. The latest
  end that it names is right.
- **What follows a vacation is not always said:** not for a calendar's event, not with `vacation.end: arrival` or
  while no tracker reports, and not for dates that replace an event.
- **Said twice on the Rooms tab:** the message with a warning after saving and the note about the vacation say nearly
  the same until the message is closed.
- **Home, End and Page Up on the season strip** scroll the page, as the strip takes only the arrow keys.
- **From the season strip to the bar with Save** it takes 73 presses of Tab.
- **At 320 px width** the third tab is cut off.
- **A season date moved by someone else** takes the focus from its edge, as the strip knows an edge by its date.
- **Repeated code:** `hm-season-strip.ts` keeps typed dates on its own beside `TypedTexts`, and `hm-setting-rows.ts`
  has grown to 800 lines. Split them when one is changed next.
- **Russian wording:** the button says «Не учитывать это событие», the line under it «отключает» (with UX-30).

Tests:

- **No test in a real browser.** Broken layout leaves every test green. Add one run in CI: open both new pages, drag
  an edge by touch, type a date, save.
- **The longest simulator properties** took up to 213 s of their 240 s limit on a busy machine. Watch the CI time, and
  split them before raising the limit again.
- ~~**The panel repeats rules of the core** in `packages/web/src/vacation.ts` and
  `packages/web/src/panel/house-notes.ts`. They agree today, but no test compares them, so a change in the core alone
  makes the panel's texts wrong unnoticed. The four hours after a vacation are a copy too
  (`WARM_AFTER_VACATION_MS`).~~ Done in 0.13.1 for `vacation.ts`, the four hours, the defaults, the limits and the
  rules of schedules, seasons and rooms: the tests in `packages/web/test/contract/` compare them. Left: what
  `house-notes.ts`, `outdoor-notes.ts` and a part of `room-line.ts` say in words about what will happen. A change of
  `forceStep`, `houseStep` or `gateStep` in the core still leaves those texts wrong unnoticed.
- **The vacation form under a Home by hand in an empty house** says above the dates that the rooms cool down, and below
  Save that the house is heated through the vacation. The second is what happens (`rangeEffect` in `house-notes.ts`).
- With an Away delay of 0 the note at "Clear vacation" says "heated only until" the present minute. No test looks at
  quiet hours over midnight from after midnight (`quietEnd`).
- **The simulator's random plans** contain no calendar, near-home zone, end delay or `unreporting`, so only unit tests
  cover the way of these to the valves. Add plans with them.
- **Branches of the panel without a test:** `homeThrough` in `holdsBack` (`house-notes.ts`), clearing the message that
  stays when the panel is removed (`hm-app.ts`), and the "equal choice" half of `isSentMode` (`hm-house-mode.ts`).
- **The message that stays, during a near-home pause:** `followKept` (`hm-app.ts`) leaves it as it is, for a mode by hand
  that the pause hides. The core never pauses such a mode, so the line only keeps an outdated message until the pause
  ends, after a lost link. Remove it with its test, whose state the core cannot produce.
- **The message that stays, overridden at once:** when somebody else changes the mode before any state has shown the
  saved one, and the link holds, the message stays until it is closed.
- **"Is not read out again"** in `hm-app.test.ts` cannot fail: happy-dom hands the changes to the observer's callback,
  which the test ignores. Count them there.
- **A calendar time with a fraction** in a damaged `state.json` (`instant` in `thermostat.ts`) is accepted and then
  breaks every step. The app never writes one. Take whole numbers only, so that the calendar part is dropped.
- **A damaged `house.paused`** still makes the whole state unreadable, though the step finds the right mode without it.
  Drop it alone, as the calendar part.
- **`taken !== undefined`** in `calendarStep` (`vacation-calendar.ts`) has no test. It keeps a newly chosen calendar from
  taking over the Vacation of the old one in the same step: change the calendar while a Vacation runs.

## Failures: a full disk, a dead connection, an outage (plan 5d, 0.13.1)

- **A Vacation cleared on a full disk comes back after a restart,** if no save has worked by then, and the rooms go
  cold again. Every other change of that time is lost too. The file on the disk cannot say more; the panel says it when
  the change is made.
- **An opened child lock can close again during an outage.** A restart of Heatmaster or a clock set back starts the 10
  minutes of `when_away` again, so a valve that was open is locked for up to 10 minutes. After a full disk the rooms are
  cooled for that time too, as the house starts in the older mode: probed in Away with the family back, the valve got
  17 °C and the lock in the first minute, and its schedule and the open lock after 10 to 11. It ends by itself. Leaving
  the lock as it is in that time would need a third value beside seen and not seen, and would leave a real new Away
  unlocked.
- **A disk that turns read-only after `state.ahead` was set:** after a restart `markAhead` opens the file again, fails
  with `EROFS`, and everything is held although the mark is there. From reading, not tried; rare. Take a mark that the
  start has found as set.
- **A link that flaps** (a suspicion, from reading): each reconnect counts as a restart of Home Assistant, so notices are
  made again and `state.json` is saved each time. Watch a week of the log in the real house for how often the ping
  drops the link.
- **The copy of the originals after a restart:** a copy that failed is caught up only while Heatmaster runs. After a
  restart it is written with the next change of the ledger. Compare the two at the start.
- **A save of the config that Heatmaster makes itself** (from a label in Home Assistant, the import of sensors) is not
  tried again. Its problem stays until the next save of the config that works, or a restart.
- **A Home Assistant socket that was given up** stays in "closing" when the other side completes the upgrade and then
  ignores everything, the close too. Each try then leaves one more open. The `ws` package's socket ends such a close
  after 30 s by itself; use it in `logIn` (`ha-link.ts`). It is in the app already.
- **`ha_write_failed` with `link_down`** says that Home Assistant did not make the change, although a write under way
  when the link broke may have been made.
- **The four warm hours start one step late** (`warmUntil`) when somebody comes home at the moment a range by hand ends
  and Heatmaster restarts within 2 minutes. It errs on the warm side. Found by the property test in
  `house-mode.test.ts` with seed 1, after 4,200 runs.
- **A pause near home can end earlier than it says.** *The first change of 0.14.0.* Said to end at 10:01, it ended at
  09:20, as a planned Vacation from 09:10 to 09:20 lay inside it; an event of the calendar does the same. Only the
  sentence in the panel is wrong: the house stays warm, for longer than it said, and no valve gets the Vacation. It
  needs a near-home zone and a Vacation shorter than one pause, so it is very rare in a house. But the property test
  "the pause ends when it says, or sooner when it says nothing" in `house-mode.test.ts` finds it often: 13 of 24 random
  seeds failed, seed -184227446 does. So about every second run of the core's tests without the seed of the CI profile
  is red. The fix, about 15 lines (`pausedUntil`): `plannedUntil` takes the first planned Vacation that runs now or
  starts before the pause ends, an event from when its Vacation can start, and follows it to its end; `pausedUntil`
  asks it for every pause but under a mode set by hand, and gives no time when that end comes first. Tried with six
  seeds of 6,000 runs each. Add two unit tests: a short range and a short event inside a pause. Older than 0.13.1.

The panel during a failure (from the browser review of 0.13.1):

- **With a dialog or sheet open, the notices are dimmed or covered,** and a screen reader gets none, as they stand
  outside the modal dialog: the lost connection above all. Repeat the connection notice inside the open dialog. Add
  room and Add valve already say inside what was made while they stay open.
- **While a call waits, the sheet only greys its buttons,** Close too, for up to 30 s and without a word. After about 3 s
  say that it waits for Heatmaster, and allow Close.
- **An administrator who opens the panel during an outage** sees the family's pages without a reason; they come back by
  themselves. Say why while `roleUnchecked` is set.
- **The note beside "Trackers" is 9 to 14 lines long** on a phone, in one block. Break it into two or three paragraphs,
  with how to prevent it first.

## Docs

- `README.md`: ~~the "While the config cannot be saved" paragraph swallowed the next one;~~ done in 0.13.1. Left: several
  lines are not wrapped.
- The page's Russian text reads oddly; it is to be rewritten with the full web UI, not piecemeal.
- **Implausible valve sensor (0.8.1):** the 8 °C limit has no hysteresis, so the warning can flap at the edge; the
  HA heat-request entity does not list the implausible valves (the problem and the API do); the simulator has no
  property that a degraded room's valve reading still calls frost; two older heat-demand tests (silent valve,
  the 5.5/5.6 latch) no longer test their valve half.
- **Own-entity check is too broad:** an output id starting with `heatmaster_` is refused even for
  `input_boolean`, which Heatmaster never publishes (`input_boolean.heatmaster_test_boiler_a` was refused).
- **A lost TRVZB day write shows as thermostat corrections (0.8.2):** when Zigbee2MQTT's cache shows the new
  days but the valve still runs its old week, its old-week value is off its point, so it gets paced `heat` /
  `auto` corrections (about 7 publishes a day) and `setting_not_holding` on the thermostat, while the real
  fault is the week, which only the daily re-check re-sends. Prefer a week resend when the off-point value is
  in `previousPoints`.
- **Stale at 00:53:46 in the 2026-12-09 live check:** overrides at 00:39 and 00:50 should have written to the
  valve, but nothing was heard from it after about 00:38:46. Likely, not proven: five override changes in
  23 minutes spent the valve's heating-write tokens, so those writes were held.

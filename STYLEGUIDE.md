# Heatmaster styleguide

Every task and every plan follows this file. If a rule here is wrong, change the rule in its own
commit first; do not mix conventions.

## Layout

- A pnpm workspace: `packages/core`, `packages/server`, `packages/web`, and `packaging/` (the
  container and Home Assistant app files).
- Files are kebab-case, one module per file.
- Tests sit beside the code as `<name>.test.ts`. Tests that belong to no single module live under
  the package's `test/` folder: the simulator (`packages/core/test/sim/`), the test builders
  (`packages/core/test/builders.ts`), fixtures, and the platform and import-boundary tests.
- A module that outgrows one file becomes a folder named after it (`control/`, `config/`,
  `profiles/`), one concern per file. Its main function lives in a file of the folder's name. There
  is no folder `index.ts`; only `core/src/index.ts` is a public surface.
- `packages/core/src/index.ts` is the public surface of core. Every task that adds a core module
  exports its public names from it.

## Import boundaries

- Nothing in `core` imports from outside `core`: no Node module, no npm package, no other workspace
  package. Its relative imports stay inside `packages/core/src`.
- `server` may import `core`. `web` may import only types from `core` (`import type`).
  Its page code keeps copies of the core's rules, defaults and limits, and the files in
  `packages/web/test/contract/` compare them with the core: they alone in `web` may import its
  values, by where they are and not because they are tests, and no other file imports a value from
  them.
- Another package is imported by its name (`@heatmaster/core`), never by a relative path, and only
  through its `index.ts`.
- Test files and everything under a `test/` folder may also import `vitest`, `@fast-check/vitest`,
  `fast-check`, `eslint`, `vite`, Node modules, the package's own `src/` and `test/` files, and the
  root `vitest.setup.ts`.
- No cycle of value imports among `core` sources; `import type` does not count
  (`packages/core/test/import-boundary.test.ts`).
- ESLint enforces all of this (`eslint.boundaries.js`). The core also may not use `Date.now()`,
  `Temporal.Now`, `setTimeout`, `setInterval`, `Math.random()`, `process` or `console`.

## Language

- Node 26, TypeScript in strict mode, ES modules.
- Node runs the source files as they are, so: relative imports carry the `.ts` extension; types are
  imported with `import type`; only syntax that can be erased is used (no `enum`, no `namespace`,
  no constructor parameter properties).
- `Temporal` is the built-in one; there is no polyfill.

## Naming

- Functions and fields are `camelCase`, types are `PascalCase`, constants are `UPPER_SNAKE`.
- Storage ids are lowercase slugs.
- Codes (validation issues, refusals, problem kinds, states) are lower-case `snake_case` strings.
- Effect kinds are the one exception: they are camelCase verbs, as in the architecture
  (`saveLedger`, `writeOriginalsCopy`, `saveConfig`, `publish`, `publishSetpoint`,
  `pushTemperature`, `refresh`), and so are the kinds of `LabelOp`, the label operations planned
  for Home Assistant (`createLabel`, `renameLabel`, `deleteLabel`, `labelArea`, `labelEntity`).
  Event kinds are `snake_case`.
- JSON key casing: the stored files, the config document and the MQTT discovery payloads use
  `snake_case` keys; the HTTP API's own shapes (`wire.ts`) and error `data` use `camelCase`.
- An instant is a field named `at` or `<something>At` (`heardAt`, `messageAt`, `at`), never with a
  unit suffix: `sent.at`, not `sent.atMs`. A duration is the opposite: see Time.

## Data

- Plain readonly objects and arrays: `type X = Readonly<{ … }>`. The variants of a discriminated
  union are wrapped in `Readonly<…>` too.
- A mapping keyed by an id (a valve, a device, a room, a sensor) is a `ReadonlyMap`.
- A mapping keyed by a fixed set of names (setting keys, groups, weekdays, transport and link keys)
  is a `Readonly<Record<…>>`, partial where a key may be missing.
- A value that crosses the API holds only JSON types, so there every mapping is a
  `Readonly<Record<…>>`.
- No classes in `core`, except its three error classes: `ConfigError`, `ChangeRefused`,
  `LedgerError`.
- A fixed set of names is a union of string literals, lower-case `snake_case` except effect and
  `LabelOp` kinds:
  `type Membership = "managed" | "not_adopted" | "releasing" | "stray" | "orphan" | "frozen"`.
- A union of shapes (effects, events) is told apart by a `kind` field:
  `{ kind: "publish", valveId, values }`.

## Unknown values

- In a mapping, a missing key means unknown. `null` means "present but could not be read".
- A field that may be absent is always written and typed `| undefined`, never `?:`. Exceptions:
  raw JSON documents, because JSON has no `undefined`; the shapes of `wire.ts`, which are exchanged
  JSON documents too; and the option objects of test helpers and builders, which may use `?:`.

## Stored data

- A newer build reads everything an older build wrote and brings it up to date by itself, in
  memory. The next save writes the current shape.
- There are no version numbers in stored files or the config document. An old shape is recognised
  by its content. The one exception is `version.json`: it names the version that ran last, only so
  that a new version keeps the older one's files before it saves. Never read it to interpret a file.
- A new key or section is optional. Leaving it out means its default (or "none" or "inherit" where
  that is its meaning). Readers stay strict about unknown keys, which now only appear when an older
  build meets a newer file, and that is not supported.
- A rename, a removal or a change of meaning ships with an upgrade step that recognises the old
  shape. The step lives beside the reader of that section and has a test that loads a sample of
  the old shape.
- Defaults are always written. A key is left out only where absence carries its own meaning.
- `state.json` may be behind the state in memory, never without a mark. When its save fails, the
  marker file `state.saved` beside it is renamed to `state.ahead` and the folder is flushed before
  any mode or setpoint goes out on the unsaved state; the state is then in force, and every tick and
  the shutdown try to save it. Where the mark cannot be set, the earlier state stays and what
  follows the save is held. A save that works puts the marker back, after the state is on the disk.
- A failed save of the ledger, its copy or the config holds only the valve writes that rest on it:
  all of a valve whose record is new or whose room or release changed, and otherwise the settings
  whose original waits. Behind a failed ledger neither the copy nor the config is tried in that
  tick. The core compares the saved version with the wanted one (`unsaved.ts`), not the runtime.
- What a tick wants saved is tried again by the ticks, the copy of the saved ledger too. A save that a
  person asked for is refused to them when it fails, and is then no `store_write_failed`: that problem
  is for what is in force, or still wanted, without being on the disk.
- A file is replaced only through `writeAtomic`, which removes its temporary file when it fails; the
  start removes one that a crash left (`removeLeftovers`). The runtime logs a store that keeps failing
  when that begins and when it ends, not at every try.
- A start that finds `state.ahead` takes every valve over (`takenOver`): what a valve shows may be
  Heatmaster's own write, which the file does not hold, so it is no person's change until the valve
  has shown the wanted state. The marker files are empty; never read or write anything in them.
- The same additive rule covers the MQTT problem feed and the HTTP API's JSON. Consumers ignore
  fields they do not know.

## Time

- The core never reads the clock; time and state are arguments.
- `now` is a `Temporal.ZonedDateTime` in the house's zone. Where a number is passed, the current
  time is called `nowMs`.
- Stored instants are epoch milliseconds (`number`).
- Durations and intervals are milliseconds (`number`). A constant that holds a duration ends in
  `_MS` and is written as arithmetic (`VALVE_SILENT_AFTER_MS = 2 * 60 * 60 * 1000`). A field or
  parameter that holds a duration ends in `Ms` (`maxAgeMs`, `staleAfterMs`). A field that holds an
  instant has no such ending.
- A schedule time of day is an `"HH:MM"` text in raw documents and a `Temporal.PlainTime` in the
  model.

## Signatures

Signatures are written in TypeScript, for example
`aggregate(sensors: readonly SensorRef[], readings: ReadonlyMap<string, SensorReading>, nowMs: number, staleAfterMs: number): RoomTemperature`.

## No write memory

No module stores or passes command ids, write results or in-flight records. What a valve shows is
compared with what is wanted, every tick.

Three exceptions:

- The room thermostat's valve expectations (plan 3a, `ValveExpectation.sent`) keep the mode and
  setpoint writes Heatmaster sent, with their instants and what the valve showed then, only to
  tell Heatmaster's own doing from a person's change on the valve.
- Each heat output (plan 4a, `OutputMemory`) keeps its last command (the value and its instant)
  and the count of commands the entity did not follow, in memory only, never on disk: only to
  repeat a command at most once a minute and to raise `heat_output_not_following`. Whether to
  command is still decided by comparing the entity's state with the wanted one, every tick.
- The notice state (plan 4b, `NoticeEntry`, in `state.json`) keeps, per problem, when it began and
  when its notice was shown and pushed (and last tried), and a delivery's result comes back in
  `World.noticeOutcomes`: only so a problem notifies once and a restart does not send it again.
  Whether a problem is notified is still decided from the problems the tick found.

No other module stores write records.

## Decisions live in the core

The server collects inputs, calls a core function and executes the effects it returns, in order. It
never decides whether to write.

## Rounding

Temperatures round half up (19.25 → 19.3 at 0.1; 19.75 → 20.0 at 0.5). A value within
0.000000001 below a half counts as the half, so binary fractions do not turn 19.25 into 19.2.

## Errors

- The core throws `ConfigError` (with `issues`) from validation, `ChangeRefused` (with `code` and
  `data`) from config changes, and `LedgerError` from `ledgerFromRaw`.
- A caller's mistake (a second record for one valve in `withRecord`, a day `encodeDay` cannot
  encode) throws a plain `Error` or `RangeError`. `tick` never throws on bad observations; it
  reports a problem.
- Bindings never throw on a payload they cannot decode; the value is unknown.
- The server maps errors to HTTP responses that carry a `code`.
- Tests assert on codes, paths and data, never on message text.
  Exceptions: checks on process output, and checks that a secret is absent from output, are
  about printed text by nature and are allowed.

## Tests

- vitest. `describe(module) → describe(function) → describe(scenario) → it(effect)` mirrors the
  plan's BDD skeleton one to one, with the skeleton's wording. One test per effect.
- Core tests use nothing from `server`.
- Time is always passed in; no test sleeps. A test waits for an event (a log line, an exit), never
  for a time.
- Property tests use fast-check through `@fast-check/vitest`, with a fixed seed in CI
  (`FC_PROFILE=ci`: 50 runs; otherwise 200 runs, no seed).
- Values that hold Temporal objects are compared with `toEqual`, which `vitest.setup.ts` teaches to
  compare them by value.

## Logging

The server logs through Fastify's logger, one JSON line per event, and nothing at `info` on the
tick path. The core never logs.

## Texts

Every text the web page shows has a key in both of its language files (`en`, `ru`). The API returns
codes and data, not sentences. In Russian a Home Assistant entity is "объект", a zone "зона"
and an area "пространство".

One thing has one name in every text. A house mode or a season that a person chose is "set by hand"
("задан вручную"), never "forced"; a room's own temperature is a "change" ("изменение"), never an
"override". `i18n.test.ts` holds both. A date of a vacation names its year when that is not the
current one, and a range then names it twice (`formatDateTimeIn`, `formatRangeIn`).

## Web panel

The panel (`packages/web/src/panel/`, served as `index.html`) is built with Lit. The classic page
(`classic.html`) keeps its own DOM code until it is removed.

- Custom elements are named `hm-<name>`, one per file `hm-<name>.ts`.
- They use shadow DOM, with no decorators (R8): `static override properties` plus `declare`
  fields, and initial values set in the constructor.
- Elements get data as properties from their parent. They report intents as `CustomEvent`s named
  `hm-<verb>`, with a typed `detail`. Only the store calls the API; elements emit `hm-<verb>`
  events that `hm-app` turns into store actions.
- The events bubble and are composed, so they reach `hm-app` through every shadow root. Their
  names and detail types are listed in one map (`panel-events.ts`).
- An action that changes the house has an `ActionKey`. The store keeps its last error in the
  snapshot under that key until the action next succeeds; the toast shows the latest one. A dialog
  reads its own key's error to stay open on a refusal, and its key is not shown in the toast. A
  control that shows its error beside it (a room page choice, keyed per room and kind) is likewise
  left out of the toast. An action's error is shown with `actionErrorText`, which adds that the
  change may still arrive when nobody answered; that of a read or of a form's save with `errorText`.
  That error goes, and the saved notice comes, once a newer state shows that very change in force
  (`arrived.ts`). A refusal only for want of the role (`isRoleUnchecked`) goes once the role is checked.
- Every action the server accepts shows the saved notice in `hm-app`'s one `role="status"` region,
  for 6 s. Its text is in `saved-text.ts`. It says what was saved, never that a valve has it, and
  adds that nothing was sent yet while writes are held or the valves cannot be reached, and that a
  restart would lose the change while the server cannot save the room states. A refusal
  takes an earlier notice away, and so does a menu or dialog that opens
  (`hm-overlay-opened`, from `Menu` and `Modal`). An edit of a form (`hm-form-edited`,
  `hm-typing-text`) takes a notice of that form away at once, another one after 3 s. An open menu
  lies over the messages.
- A change to the whole house is never one tap: it is chosen and then saved, or it asks first
  through `PanelHost.confirm`.
- A dialog is a native `<dialog>` that its element renders only while it is open, driven by
  `Modal` and framed by `modalStyles` (`modal.ts`): modal, focus on its heading, closed by Escape,
  and by a tap outside only while nothing was changed in it. One that is there to type a name gives
  the focus to that field. Where a tick changes a room, closing asks first. Nothing closes it while
  its call is in
  flight. The focus goes back to its opener, or to the heading marked `data-page-title`; after a
  change that may disable the opener, to what `Modal.next` names. `hm-app`
  closes the quick change, Add room, Add valve and the dialog of a schedule's action when the route
  changes or their room or schedule is gone, so none opens by itself later; one that has to say that
  its save failed stays until it is closed. The YAML editor stays open: it may hold text that is not
  applied.
- A control that goes away or is disabled with the focus on it hands it on with `takeLostFocus`, and
  the page does not scroll. A question that a save brings up takes the focus itself, not one of its
  answers, and is scrolled into view (`askWithFocus`).
- An element that needs a yes before it drops a draft emits `hm-confirm`; `hm-app` asks. Discard
  (`askToDiscard`) and a copy that replaces a different week ask too. Without a yes, also where the
  browser shows no question, nothing happens.
- What is said to be in force, or marked so, is read from the saved schedule and the state, never
  from a draft (`schedule-now.ts`); that a week applies is not that the valves have it, so the page
  counts the valves beside it. A page opens on the week in force and then stays where the person is.
- On a touch screen only what the person chose can be dragged, by a tap, by going to it or with a
  control, and it alone has `touch-action: none`: the browser reads that when the finger lands. A
  swipe from anywhere else scrolls, and a tap selects. What is selected by itself is not chosen: on
  opening, with other days or another week, in place of a deleted point (`unasked`), or after the
  week changed elsewhere.
- A text says only what the state view holds. What the room or house is doing comes from
  `room-line.ts` and `sending.ts`; an unknown value is left out, never guessed.
- `done(result)` in an event's detail is only for a dialog-scoped call whose answer is draft data:
  the config text, a plan, or the form base a conflict check needs. `hm-app` calls it with the
  store's `Result`; it is called even when the call cannot be made.
- Data that more than one element shows (entities, areas, …) lives in the store and its snapshot,
  never in a `done` result.
- Logic that is not rendering lives in plain modules beside the elements (`store.ts`, `router.ts`,
  `end-choice.ts`, `config-form.ts`,
  `draft-outcome.ts`) and is tested without the DOM. A Lit controller (`modal.ts`,
  `config-draft.ts`) is tested on an element that uses it.
- Element tests query through shadow roots with `test/dom.ts` and await `updateComplete`.
- Colours and spacing come from the CSS custom properties in `theme.ts`, with dark values under
  `prefers-color-scheme: dark`.
- Buttons, selects and inputs are styled once, in `base` (`theme.ts`); an element sets only their
  layout. They are at least 44 px high under `(pointer: coarse), (max-width: 600px)`; a link or
  label drawn as a control gets that from the class `tap`. Text reaches 4.5:1 and a control's
  border (`--hm-border-control`) 3:1 in both schemes; `theme.test.ts` computes them.
- A draft (anything a person typed or dragged) lives in the element that edits it. New properties
  never overwrite a draft; it is only reset when its dialog opens or its save succeeds.
- A text that is taken only when its field is left is told to the form's owner from the first key on
  (`hm-typing-text`, `TypedTexts` in `typed-texts.ts`): it counts as unsaved and holds the base, and
  Save takes it first. One that the core would refuse stays in its field with the reason and blocks
  Save. Leaving the window does not leave the field, nor does going between two fields that are
  typed `together`, such as both quiet hours; leaving either for elsewhere takes both. A point
  being dragged is told the same way until it is released, but Save puts it back.
- A form over the config that is not in a dialog holds its base, draft and saving in a
  `ConfigDraft` (`config-draft.ts`); its element only renders and says how the form is read,
  compared, merged and written. A conflict keeps the draft and merges the other changes into it, a
  week day by day and presets one by one; the page says so, and nothing is saved until the next
  Save. Only what both changed to different values is asked about: the question names it, says that
  the form still shows this person's, and offers "Use theirs" and "Keep mine", which change nothing
  else. Save stays disabled until each is answered. A refused edit leaves the draft as it is.
- The house's settings are edited on two pages, each one form over a table of fields
  (`MODES_FIELDS`, `HOUSE_FIELDS`; `settings-form.ts`), held by a `SettingsDraft`. Its fields are
  drawn by `hm-setting-rows`, never by hand: a new setting gets a field in a table, and its unit,
  options or source of entities in `setting-controls.ts`, where a missing one fails the types or a
  test. Its default and limits are compared with the core by `test/contract/settings.test.ts`, where
  only a new table needs a line. What needs more than a row is a control that the page gives to
  `SettingsDraft.rows` by the field's id; it takes `resets` and then drops what is typed in it. What
  the page says about a field or about an entity of a list goes with the rows as `notes` and
  `about`. The page shows `SettingsDraft.bar` and `notes`, so that Save takes what is typed and
  Discard drops it. Its rare settings are an `AdvancedPart`, which a refusal or a question about one
  of them opens.
- What only an admin may change, a family member reads as text on those pages, not in a disabled
  control. While a save runs the controls stay and are `inert`.
- Where a choice in a form follows a value from somewhere else and the form shows that value (the
  default week, the house's presets, its Away, Vacation, child lock and longest override), the edit
  names it beside what it sets (`Followed` in `config-form.ts`), and only it: the default week for a
  season, not every week, and for a changed default week only whether each season follows it. When it
  changed, nothing is saved; the form shows the new value, says so, and the next Save goes on, with
  no question. The form shows such a value from its base, as that is what the save is checked against,
  unless the same form edits that value.
- A save without an answer (`network`, or a status without Heatmaster's error) is neither saved nor
  refused. The config is read, at once and again with the next state while that fails, and compared
  with what was sent (`draft-outcome.ts`); until then the texts say that it may be in force. One
  that is not there may still arrive, so it is looked for on each new revision. The form stays
  open, and a second Save works on the revision it knows and on no later one; the same goes for a
  dialog's button (`hm-schedule-dialog.ts`). A person's own save is never called someone else's.
  Where the config cannot show what happened, the text says so; of one that may still arrive it says
  only that the configuration does not have it so far.
- A draft that is not in a dialog keeps its Save and Discard in view and reports itself with
  `hm-draft-changed`, also when its element leaves the page, with whether a save of it without an
  answer may be applied or still arrive: no text then says that the changes are lost. `hm-app` asks
  before the route changes, puts the old address back when the answer is no, and lets the browser
  warn on unload. A season, house mode or vacation dates chosen and not saved are no form: `hm-app`
  asks their page (`holdsUnsaved`) when it is left, and puts one question for all of it.
- Every element that shows text takes `language` as a property and translates with
  `translator(language)`. Its own texts are keys under `panel.` in both language files; the texts
  of codes (`error.<code>`, `season.<season>`, `house.mode.<mode>`) are shared with the classic
  page.

## Dependencies

- Exact versions in every `package.json` (`.npmrc` sets `save-exact`); the lockfile is committed.
- `core` has no dependencies.
- Shared tooling (TypeScript, ESLint, Prettier, vitest, fast-check, Vite) is installed once at the
  root. A test library that only one package uses is a devDependency of that package, at an exact
  version.

## Tooling

- ESLint with typescript-eslint's strict type-checked rules and the boundary rules above;
  Prettier with a line width of 100; `tsc --noEmit`.
- `pnpm check` runs lint, types and all tests (with `FC_PROFILE=ci`). `pnpm build` builds the web
  page. `pnpm format` writes Prettier's formatting.

## Commits

Conventional Commits, one task per commit unless a task says otherwise. No session links.

## Commands

Run every command as `set -o pipefail; <command> 2>&1 | tee "$LOGDIR/<name>.log"` and re-read the
log instead of rerunning (see the plan header).

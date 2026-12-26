import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const CORE_SRC = path.join(ROOT, "packages/core/src");

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

/** A specifier holds no whitespace, so a "from" string followed by more strings is no import. */
function importsOf(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"'\s]+)["']/g,
  )) {
    found.push(match[1] ?? "");
  }
  return found;
}

/**
 * The relative imports of a file that are not type-only: `import … from "./x.ts"` and
 * `export … from "./x.ts"`, with `import type` and `export type` left out.
 */
function valueImportsOf(text: string): string[] {
  return [...text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gms)].map(
    (match) => match[1] ?? "",
  );
}

/**
 * The cycles of value imports among the non-test files under `root`: each strongly connected
 * component of more than one file (Tarjan), as the files' paths relative to `root`.
 */
function valueImportCycles(root: string): readonly (readonly string[])[] {
  const graph = new Map<string, readonly string[]>();
  for (const file of sourceFiles(root)) {
    graph.set(
      file,
      valueImportsOf(readFileSync(file, "utf8")).map((specifier) =>
        path.resolve(path.dirname(file), specifier),
      ),
    );
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;
  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const component: string[] = [];
    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      onStack.delete(member);
      component.push(path.relative(root, member));
      if (member === node) break;
    }
    if (component.length > 1) cycles.push(component.sort());
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return cycles;
}

/** A temporary folder holding the given files, removed after `use` returns. */
function withFolder<T>(files: Readonly<Record<string, string>>, use: (root: string) => T): T {
  const root = mkdtempSync(path.join(tmpdir(), "core-cycles-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    return use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The runtime export names of `core/src/index.ts`, sorted, as they were before Plan 5 changed them. */
const PUBLIC_VALUES: readonly string[] = [
  "ABSENCE_MODES",
  "AFTER_LIMITS",
  "AREA_ID_PATTERN",
  "BACKOFF_MS",
  "BATTERY_ERROR_BELOW",
  "BATTERY_ERROR_CLEARS_AT",
  "BATTERY_WARNING_BELOW",
  "BATTERY_WARNING_CLEARS_AT",
  "BOOST_DURATION_MS",
  "BUCKET",
  "CALENDAR_AHEAD_MS",
  "CALENDAR_MISS_MS",
  "CALENDAR_UNREAD_AFTER_MS",
  "CHILD_LOCK_POLICIES",
  "CONTACT_ROLES",
  "ChangeRefused",
  "ConfigError",
  "DAY_KEYS",
  "DEFAULT_FROST_FLOOR_C",
  "DEFAULT_HEAT_DEMAND",
  "DEFAULT_HEAT_OUTPUT",
  "DEFAULT_HOUSE_MODES",
  "DEFAULT_NOTIFICATIONS",
  "DEFAULT_OVERRIDE_DURATION_MS",
  "DEFAULT_SEASON_OFF",
  "DEFAULT_SEASON_SETTINGS",
  "DEFAULT_SEASON_STARTS",
  "DEFAULT_WINDOW_SETTINGS",
  "EDIT_GROUP_SETTLE_MS",
  "EMPTY_CONFIG",
  "EMPTY_HEALTH_MEMORY",
  "EMPTY_HEAT_MEMORY",
  "EMPTY_LEDGER",
  "EMPTY_MEMORY",
  "EMPTY_NOTICES",
  "EMPTY_READINGS",
  "EMPTY_ROOM_HEAT",
  "EMPTY_THERMOSTAT_STATE",
  "END_RULES",
  "FEED_LOST_AFTER_MS",
  "FORCED_UNTILS",
  "FRESH_STORED",
  "FROST_FLOOR_HYSTERESIS_C",
  "GROUPS",
  "HA_CHANGES_KEPT",
  "HA_LINK_KEY",
  "HEARTBEAT_MS",
  "HEAT_OUTPUT_MIN_PULSE_MS",
  "HEAT_OUTPUT_NOT_FOLLOWING_AFTER",
  "HEAT_OUTPUT_REASONS",
  "HEAT_OUTPUT_REPEAT_MS",
  "HEAT_REQUEST_MODES",
  "HEAT_REQUEST_REASONS",
  "HOUSE_MODES",
  "HOUSE_REASONS",
  "IGNORE_LABEL",
  "IMPLICIT_HEAT_NETWORK",
  "INITIAL_HEAT_OUTPUT",
  "INITIAL_HOUSE_STATE",
  "LANGUAGES",
  "LEGACY_SENSOR_LABEL",
  "LOCK_RESERVE",
  "LOCK_STATES",
  "LedgerError",
  "MANUAL_CHANGES",
  "MAX_CONTACTS",
  "MAX_DAY_POINTS",
  "MAX_HEAT_NETWORKS",
  "MAX_HEAT_OUTPUTS",
  "MAX_PRESENCE_REFS",
  "MAX_SEASON_STARTS",
  "MAX_VALVE_ENTRIES",
  "NEXT_CHANGE_LEAD_MS",
  "NOTICE_RETRY_MS",
  "NOTICE_START_GRACE_MS",
  "NOT_HOLDING_AFTER",
  "NO_SEASON_OFF_PATCH",
  "NO_WINDOW_PATCH",
  "OUTDOOR_FALLBACKS",
  "OUTDOOR_METHODS",
  "OUTDOOR_UNAVAILABLE_AFTER_MS",
  "OVERRIDE_DURATION_RANGE_MS",
  "OVERRIDE_UNTIL_MAX_MS",
  "PRESENCE_HOLD_MS",
  "PRESET_NAMES",
  "PROBLEM_FIXES",
  "PROFILES",
  "REFILL_MS",
  "RELEASE_HOLD_MS",
  "RELEASE_STALLED_AFTER_MS",
  "RETURN_HOLD_MS",
  "ROOM_HOUSE_MODES",
  "SCHEDULE",
  "SCHEDULE_LABEL_PREFIX",
  "SCHEDULE_SKEW_MS",
  "SEASONS",
  "SEASON_OFF_ACTIONS",
  "SENSOR_LABEL",
  "SENT_KEPT",
  "SENT_RETIRE_MS",
  "SETTING_KEYS",
  "SPACING_MS",
  "START_TOKENS",
  "SYSTEM_ID",
  "THERMOSTAT_SETTLE_MS",
  "THRESHOLD",
  "TRVZB_SPEC",
  "TRVZB_THERMOSTAT",
  "TRV_ZBT_SPEC",
  "TRV_ZBT_THERMOSTAT",
  "UNREPORTINGS",
  "VACATION_ENDS",
  "VACATION_LEAD_MS",
  "VALVE_DETECTIONS",
  "VALVE_IMPLAUSIBLE_BELOW_C",
  "VALVE_SILENT_AFTER_MS",
  "WARM_AFTER_VACATION_MS",
  "WEEKDAYS",
  "WINDOW_ACTIONS",
  "WINDOW_ENDS",
  "WINDOW_LIMIT_CHOICES_MS",
  "WINDOW_MS",
  "WINDOW_SENSOR_LABEL",
  "absenceCelsius",
  "acceptUnknownOriginals",
  "activeForce",
  "activePoint",
  "adopt",
  "aggregate",
  "aggregateOutdoor",
  "applyEvent",
  "applyLabelOps",
  "arrivalOnlyStops",
  "asWanted",
  "batteryStep",
  "calendarProblems",
  "calendarStep",
  "candidates",
  "capture",
  "charge",
  "chargeAsk",
  "chargeUncounted",
  "childLockStep",
  "clampHeatToNow",
  "clampTarget",
  "clampThermostatState",
  "clearMarks",
  "commonMatch",
  "configToRaw",
  "confirmedWeek",
  "contactId",
  "contactVerdict",
  "countsAsHeard",
  "daysEqual",
  "decodeDay",
  "defaultEnd",
  "describeValue",
  "differing",
  "dropDesired",
  "dropDetected",
  "effectiveChildLock",
  "effectivePresets",
  "encodeDay",
  "ended",
  "endsAt",
  "entityIdOf",
  "exportBucket",
  "findProfile",
  "fitWeek",
  "fitted",
  "forcedUntil",
  "forgetValve",
  "freshness",
  "frostDesired",
  "gateStep",
  "groupOf",
  "heatHold",
  "heatNetworksOf",
  "heatOutputCommand",
  "heatOutputStep",
  "heatingVerdict",
  "heldReason",
  "holdDropSettles",
  "holdExempt",
  "houseHoldStep",
  "houseHoldValue",
  "houseModeCommand",
  "houseModeSetting",
  "houseStep",
  "ignoreEventCommand",
  "importBucket",
  "importDue",
  "importFreeAsk",
  "importSensors",
  "inputsStale",
  "isLockState",
  "isObservable",
  "isThermostatWrite",
  "labelEdits",
  "labelProblems",
  "ledgerFromRaw",
  "ledgerToRaw",
  "liveness",
  "managedDesired",
  "mark",
  "markByAge",
  "markedReady",
  "mayAsk",
  "maySpend",
  "mayWrite",
  "members",
  "membershipFrom",
  "memberships",
  "mergeReadings",
  "mergeSeasonOff",
  "mergeWindow",
  "mirrorLabels",
  "needsAsk",
  "networkTiming",
  "newOverrideEndsAt",
  "newState",
  "newValveMemory",
  "nextChangeEndAt",
  "nextSeasonChange",
  "normalizeDay",
  "notHolding",
  "noteDesired",
  "noteHeard",
  "noteTrails",
  "noticeId",
  "noticeScope",
  "onLinkUp",
  "onMessage",
  "openWindowDesired",
  "outdoorProblems",
  "overrideEndsAt",
  "overrideLimits",
  "pausedUntil",
  "personThermostat",
  "planChange",
  "planNotices",
  "presenceProblems",
  "presenceStep",
  "presenceUnseen",
  "preview",
  "problemConfigUnreadable",
  "problemContactBatteryLow",
  "problemContactLabelUnused",
  "problemContactUnavailable",
  "problemEntryUnavailable",
  "problemFeedLost",
  "problemFrostFloor",
  "problemHaLabelFailed",
  "problemHaLinkRequired",
  "problemHeatFailSafe",
  "problemHeatOutputMaxOn",
  "problemHeatOutputMissing",
  "problemHeatOutputNotArmed",
  "problemHeatOutputNotFollowing",
  "problemId",
  "problemLabelForeign",
  "problemLedgerUnreadable",
  "problemLegacyLabelPresent",
  "problemLinkDown",
  "problemNoSchedule",
  "problemNotifyServiceMissing",
  "problemOutdoorSourceMissing",
  "problemOutdoorUnavailable",
  "problemPacingUnreadable",
  "problemReleaseStalled",
  "problemRoomNoTemperature",
  "problemRoomsFrozen",
  "problemScheduleClamped",
  "problemSensorLabelUnused",
  "problemSensorLivenessUnobservable",
  "problemSensorOutOfRange",
  "problemSensorStale",
  "problemSensorUnlabellable",
  "problemSettingNotHolding",
  "problemStateUnreadable",
  "problemStoreWriteFailed",
  "problemTickFailed",
  "problemTrackerMissing",
  "problemTransportUnusable",
  "problemVacationCalendarMissing",
  "problemVacationCalendarUnread",
  "problemValveBatteryLow",
  "problemValveNoHeatNetwork",
  "problemValveNotInHa",
  "problemValveOrphan",
  "problemValvePending",
  "problemValveSilent",
  "problemValveTemperatureImplausible",
  "problemValveUnsupported",
  "problemWindowOpenTooLong",
  "problemZoneMissing",
  "pruneHolds",
  "pruneOpenings",
  "pushDue",
  "pushed",
  "readThermostatState",
  "reconcile",
  "recorded",
  "releaseDesired",
  "resolveRooms",
  "resolveWeek",
  "restoreThermostatGroup",
  "restoreUnsent",
  "restoreValve",
  "restsOnConfig",
  "restsOnLedger",
  "roomHeatRequest",
  "roomLimits",
  "roomMode",
  "roomStatus",
  "roomTarget",
  "roomVacation",
  "roomWeek",
  "roomsOf",
  "roundHalfUp",
  "sameMembership",
  "sameThermostat",
  "sameWanted",
  "savedWeek",
  "scheduleLabelId",
  "scheduleLabelName",
  "scheduleToRaw",
  "scheduledAuto",
  "seasonByDates",
  "seasonCommand",
  "seasonHoldStep",
  "seasonHoldValue",
  "seasonOf",
  "seasonOffCelsius",
  "seasonSetting",
  "seasonSince",
  "seasonWeek",
  "seasonsAndModesToRaw",
  "segmentAt",
  "sensorId",
  "settingsWritten",
  "spend",
  "startMemory",
  "startOfDay",
  "stillFor",
  "stopped",
  "storedFromRaw",
  "storedToRaw",
  "strandedValve",
  "takenOver",
  "thermostatCommand",
  "thermostatContext",
  "thermostatDesired",
  "thermostatStateFromRaw",
  "thermostatStateToRaw",
  "thermostatWanted",
  "tick",
  "trackRoom",
  "trackerHome",
  "trailKeepMs",
  "transportFaulted",
  "transportListed",
  "transportOf",
  "transportUsable",
  "uncountHeld",
  "vacationCommand",
  "vacationSpans",
  "vacationWeek",
  "validateConfig",
  "validateProfile",
  "valueKey",
  "valuesEqual",
  "valveHeatNetwork",
  "valveSync",
  "valveSyncReason",
  "wantedSource",
  "warmEndsAt",
  "weekKey",
  "windowContacts",
  "windowDropSettles",
  "windowHolds",
  "windowProblems",
  "windowSense",
  "windowStatus",
  "windowStep",
  "windowTargetCelsius",
  "windowWanted",
  "windowWatched",
  "withHaEdit",
  "withHeatNetworkArmed",
  "withHold",
  "withHouseChildLock",
  "withRecord",
  "withRoomChoice",
  "withoutRecord",
];

const linter = new ESLint({
  cwd: ROOT,
  overrideConfigFile: path.join(ROOT, "eslint.boundaries.js"),
});

/**
 * Per-test timeout for the lint tests. The first `lintText` loads the config and the parsers: about
 * 1.3 s on an idle machine, and up to 5.0 s measured with eight suites running beside it, which
 * hit vitest's 5 s default. The budget is about 6x the loaded measurement.
 */
const LINT_MS = 30 * 1000;

/** The messages ESLint gives a sample text placed at a file path inside the repository. */
async function lint(file: string, code: string): Promise<string[]> {
  const [result] = await linter.lintText(code, { filePath: path.join(ROOT, file) });
  return (result?.messages ?? []).map((message) => message.ruleId ?? message.message);
}

describe("core package", () => {
  describe("import graph", () => {
    describe("Always", () => {
      it("every import in a non-test file under packages/core/src is a relative path that stays inside packages/core/src", () => {
        for (const file of sourceFiles(CORE_SRC)) {
          for (const specifier of importsOf(readFileSync(file, "utf8"))) {
            expect(specifier.startsWith("."), `${file} imports ${specifier}`).toBe(true);
            const target = path.resolve(path.dirname(file), specifier);
            expect(path.relative(CORE_SRC, target).startsWith(".."), `${file} → ${specifier}`).toBe(
              false,
            );
          }
        }
      });
    });

    describe("With the core sources", () => {
      it("no cycle of value imports exists among non-test files under packages/core/src", () => {
        expect(valueImportCycles(CORE_SRC)).toEqual([]);
      });
    });

    describe("With a cycle planted in a temporary copy (a.ts imports b.ts, b.ts imports a.ts)", () => {
      it("the cycle check reports the cycle with both file names", () => {
        const cycles = withFolder(
          {
            "a.ts": 'import { b } from "./b.ts";\nexport const a = b;\n',
            "b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
          },
          valueImportCycles,
        );
        expect(cycles).toEqual([["a.ts", "b.ts"]]);
      });
    });

    describe("With two files that import each other only with import type", () => {
      it("the cycle check reports nothing", () => {
        const cycles = withFolder(
          {
            "a.ts": 'import type { B } from "./b.ts";\nexport type A = B;\n',
            "b.ts": 'import type { A } from "./a.ts";\nexport type B = A | undefined;\n',
          },
          valueImportCycles,
        );
        expect(cycles).toEqual([]);
      });
    });
  });

  describe("public surface", () => {
    describe("With core/src/index.ts", () => {
      it("exports the same names as before the move (guard)", async () => {
        const surface = await import("../src/index.ts");
        expect(Object.keys(surface).sort()).toEqual(PUBLIC_VALUES);
      });
    });
  });

  describe("lint rules", { timeout: LINT_MS }, () => {
    describe('With a file in packages/core/src that imports "node:fs", "fastify" or "@heatmaster/server"', () => {
      it("ESLint reports an error", async () => {
        for (const specifier of ["node:fs", "fastify", "@heatmaster/server"]) {
          const messages = await lint(
            "packages/core/src/x.ts",
            `import x from "${specifier}";\nexport default x;\n`,
          );
          expect(messages, specifier).toEqual(["heatmaster/boundary"]);
        }
      });
    });

    describe("With a file in packages/core/src that uses Date.now(), Temporal.Now, setTimeout or Math.random()", () => {
      it("ESLint reports an error", async () => {
        const uses: [string, string][] = [
          ["Date.now()", "no-restricted-globals"],
          ["Temporal.Now.instant()", "no-restricted-properties"],
          ["setTimeout(() => undefined, 1)", "no-restricted-globals"],
          ["setInterval(() => undefined, 1)", "no-restricted-globals"],
          ["Math.random()", "no-restricted-properties"],
          ["process.env", "no-restricted-globals"],
          ["console.log(1)", "no-restricted-globals"],
        ];
        for (const [use, rule] of uses) {
          const messages = await lint("packages/core/src/x.ts", `export const x = ${use};\n`);
          expect(messages, use).toContain(rule);
          expect(messages, use).not.toContain("Parsing error");
        }
      });
    });

    describe('With packages/core/src/x.test.ts importing "vitest"', () => {
      it("ESLint reports nothing", async () => {
        expect(
          await lint(
            "packages/core/src/x.test.ts",
            'import { it } from "vitest";\nit("a", () => {});\n',
          ),
        ).toEqual([]);
      });
    });

    describe('With a file in packages/server/src that imports "@heatmaster/core"', () => {
      it("ESLint reports nothing", async () => {
        expect(
          await lint(
            "packages/server/src/x.ts",
            'import { x } from "@heatmaster/core";\nexport { x };\n',
          ),
        ).toEqual([]);
      });
    });

    describe('With a file in packages/server/src that imports "../../core/src/model.ts"', () => {
      it("ESLint reports an error", async () => {
        expect(
          await lint(
            "packages/server/src/x.ts",
            'import { x } from "../../core/src/model.ts";\nexport { x };\n',
          ),
        ).toEqual(["heatmaster/boundary"]);
      });
    });

    describe('With a file in packages/web/src that uses `import type` from "@heatmaster/core"', () => {
      it("ESLint reports nothing", async () => {
        expect(
          await lint(
            "packages/web/src/x.ts",
            'import type { X } from "@heatmaster/core";\nexport type Y = X;\n',
          ),
        ).toEqual([]);
      });
    });

    describe('With a file in packages/web/src that imports a value from "@heatmaster/core", or anything from "@heatmaster/server"', () => {
      it("ESLint reports an error", async () => {
        for (const code of [
          'import { x } from "@heatmaster/core";\nexport { x };\n',
          'import { type X } from "@heatmaster/core";\nexport type Y = X;\n',
          'import type { X } from "@heatmaster/server";\nexport type Y = X;\n',
          'import { x } from "@heatmaster/server";\nexport { x };\n',
        ]) {
          expect(await lint("packages/web/src/x.ts", code), code).toEqual(["heatmaster/boundary"]);
        }
      });
    });

    describe("the import boundary", () => {
      const VALUES = [
        'import { x } from "@heatmaster/core";\nexport { x };\n',
        'export { x } from "@heatmaster/core";\n',
        'export * from "@heatmaster/core";\n',
        'export const x = await import("@heatmaster/core");\n',
      ];
      const TYPE = 'import type { X } from "@heatmaster/core";\nexport type Y = X;\n';

      describe("a file in packages/web/test/contract", () => {
        it.each(["vacation.test.ts", "helper.ts"])(
          "may import values from the core (%s)",
          async (name) => {
            const beside = 'import { x } from "./core-config.ts";\nexport { x };\n';
            for (const code of [...VALUES, TYPE, beside]) {
              expect(await lint(`packages/web/test/contract/${name}`, code), code).toEqual([]);
            }
          },
        );
        it("may import nothing else from outside the package", async () => {
          for (const from of ["@heatmaster/server", "../../../core/src/model.ts"]) {
            expect(
              await lint(
                "packages/web/test/contract/x.test.ts",
                `import { x } from "${from}";\nexport { x };\n`,
              ),
              from,
            ).toEqual(["heatmaster/boundary"]);
          }
        });
      });

      describe("any other file of the web package, tests included", () => {
        it.each([
          "src/x.ts",
          "src/panel/x.ts",
          "src/panel/x.test.ts",
          "src/test/contract/x.test.ts",
          "test/x.ts",
          "test/x.test.ts",
          "test/contract.test.ts",
          "test/contracts/x.test.ts",
          "contract/x.test.ts",
          "vite.config.ts",
        ])("may import only types from it, as `webValue` says today (%s)", async (name) => {
          for (const code of VALUES) {
            expect(await lint(`packages/web/${name}`, code), code).toEqual(["heatmaster/boundary"]);
          }
          expect(await lint(`packages/web/${name}`, TYPE)).toEqual([]);
        });
        it.each([
          ["src/panel/x.ts", "../../test/contract/core-config.ts"],
          ["src/panel/x.test.ts", "../../test/contract/core-config.ts"],
          ["test/x.test.ts", "./contract/core-config.ts"],
        ])("may not take them through a file of that folder either (%s)", async (name, from) => {
          for (const code of [
            `import { x } from "${from}";\nexport { x };\n`,
            `export { x } from "${from}";\n`,
            `export const x = await import("${from}");\n`,
          ]) {
            expect(await lint(`packages/web/${name}`, code), code).toEqual(["heatmaster/boundary"]);
          }
        });
      });
    });
  });
});

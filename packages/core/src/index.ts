export {
  BOOST_DURATION_MS,
  ConfigError,
  AFTER_LIMITS,
  ABSENCE_MODES,
  DEFAULT_FROST_FLOOR_C,
  DEFAULT_HEAT_DEMAND,
  DEFAULT_HEAT_OUTPUT,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_HOUSE_MODES,
  DEFAULT_OVERRIDE_DURATION_MS,
  DEFAULT_SEASON_OFF,
  DEFAULT_SEASON_SETTINGS,
  DEFAULT_SEASON_STARTS,
  DEFAULT_WINDOW_SETTINGS,
  OUTDOOR_FALLBACKS,
  OUTDOOR_METHODS,
  SEASONS,
  SEASON_OFF_ACTIONS,
  seasonOffCelsius,
  absenceCelsius,
  houseModeSetting,
  EMPTY_CONFIG,
  CHILD_LOCK_POLICIES,
  END_RULES,
  FORCED_UNTILS,
  HEAT_REQUEST_MODES,
  ROOM_HOUSE_MODES,
  HOUSE_MODES,
  IMPLICIT_HEAT_NETWORK,
  MANUAL_CHANGES,
  MAX_HEAT_NETWORKS,
  MAX_HEAT_OUTPUTS,
  MAX_VALVE_ENTRIES,
  NEXT_CHANGE_LEAD_MS,
  OVERRIDE_DURATION_RANGE_MS,
  OVERRIDE_UNTIL_MAX_MS,
  PRESET_NAMES,
  VALVE_DETECTIONS,
  WEEKDAYS,
  WINDOW_ACTIONS,
  LANGUAGES,
  WINDOW_ENDS,
  WINDOW_LIMIT_CHOICES_MS,
  CONTACT_ROLES,
  contactId,
  windowContacts,
  effectivePresets,
  sensorId,
  windowTargetCelsius,
} from "./model.ts";
export type {
  Language,
  AbsenceMode,
  AfterLimit,
  AwaySettings,
  ChildLockPolicy,
  ChildLockSource,
  Config,
  ConfigIssue,
  ContactRef,
  ContactRole,
  EndRule,
  ForcedUntil,
  HeatDemandSettings,
  HeatNetwork,
  HeatOutputDefaults,
  NotificationSettings,
  HeatOutputRef,
  HeatRequestMode,
  RoomHouseModes,
  HeatTiming,
  HeatTimingPatch,
  HouseMode,
  HouseModeSetting,
  HouseModeSettings,
  OverrideLimits,
  PresenceSettings,
  PresetName,
  Presets,
  QuietHours,
  Room,
  RoomEntry,
  RoomPresets,
  Schedule,
  SensorRef,
  Settings,
  SetPoint,
  TemperatureDetection,
  TemperaturePatch,
  VacationSettings,
  ValveDetection,
  ValveEntry,
  ValveRef,
  Week,
  Weekday,
  ManualChange,
  OutdoorFallback,
  OutdoorMethod,
  OutdoorSettings,
  Season,
  SeasonOffAction,
  SeasonOffPatch,
  SeasonOffSettings,
  SeasonSetting,
  SeasonSettings,
  SeasonStart,
  WindowAction,
  WindowEnd,
  WindowPatch,
  WindowSettings,
  WindowTarget,
} from "./model.ts";
export { childLockStep, effectiveChildLock } from "./child-lock.ts";
export type { ChildLockStep, LockEdit } from "./child-lock.ts";
export {
  AREA_ID_PATTERN,
  MAX_CONTACTS,
  MAX_PRESENCE_REFS,
  MAX_SEASON_STARTS,
} from "./config/read.ts";
export { configToRaw, validateConfig } from "./config/config.ts";
export type { RawConfig } from "./config/config.ts";
export type {
  RawHeatDemand,
  RawHeatNetwork,
  RawHeatOutput,
  RawHeatOutputDefaults,
  RawHeatTiming,
} from "./config/heat.ts";
export type { RawAway, RawHouseModes, RawPresence, RawVacation } from "./config/house-modes.ts";
export type { RawNotifications } from "./config/notifications.ts";
export type { RawContact, RawLimits, RawRoomEntry, RawSensor } from "./config/rooms.ts";
export type {
  RawDayPlan,
  RawDays,
  RawPresets,
  RawSchedule,
  RawScheduleHouseModes,
  RawScheduleSeasons,
  RawWeekBlock,
} from "./config/schedules.ts";
export type { RawOutdoor, RawSeasonOff, RawSeasons, RawSeasonStart } from "./config/seasons.ts";
export type { RawSettings } from "./config/settings.ts";
export type { RawValveEntry } from "./config/valves.ts";
export type { RawWindow, RawWindowTemperature } from "./config/window.ts";
export { PRESENCE_HOLD_MS, presenceProblems, presenceStep, trackerHome } from "./presence.ts";
export type {
  PresenceInput,
  PresenceMemo,
  PresenceReason,
  PresenceVerdict,
  TrackerReading,
} from "./presence.ts";
export { HOUSE_REASONS, INITIAL_HOUSE_STATE, houseStep, vacationSpans } from "./house-mode.ts";
export type {
  ForcedMode,
  HouseChoice,
  HouseReason,
  HouseState,
  PlannedVacation,
  VacationSpan,
} from "./house-mode.ts";
export {
  activeForce,
  forcedUntil,
  nextSeasonChange,
  seasonByDates,
  seasonOf,
  seasonSetting,
  seasonSince,
  seasonWeek,
} from "./season.ts";
export type { ForcedSeason } from "./season.ts";
export { aggregate, freshness } from "./temperature.ts";
export type { Freshness, RoomTemperature, SensorReading } from "./temperature.ts";
export {
  MAX_DAY_POINTS,
  activePoint,
  daysEqual,
  fitWeek,
  normalizeDay,
  resolveWeek,
  segmentAt,
} from "./schedule.ts";
export { VACATION_LEAD_MS, vacationWeek } from "./vacation.ts";
export type {
  ActivePoint,
  FittedWeek,
  ResolvedDay,
  ResolvedPoint,
  ResolvedWeek,
  Segment,
} from "./schedule.ts";
export { roundHalfUp } from "./rounding.ts";
export {
  DAY_KEYS,
  EMPTY_READINGS,
  GROUPS,
  LOCK_STATES,
  isLockState,
  SETTING_KEYS,
  describeValue,
  groupOf,
  members,
  mergeReadings,
  valueKey,
  valuesEqual,
} from "./settings.ts";
export type {
  Activation,
  Evidence,
  Group,
  GroupSpec,
  LockState,
  Readings,
  SensorSource,
  Toggle,
  SettingKey,
  SettingValue,
  SettingValues,
  ValveMode,
  ValveSpec,
} from "./settings.ts";
export {
  EDIT_GROUP_SETTLE_MS,
  VALVE_SILENT_AFTER_MS,
  countsAsHeard,
  liveness,
  newState,
  onLinkUp,
  onMessage,
} from "./observation.ts";
export type { Decoded, DeviceState, Liveness } from "./observation.ts";
export {
  EMPTY_LEDGER,
  FRESH_STORED,
  HA_CHANGES_KEPT,
  LedgerError,
  ledgerFromRaw,
  ledgerToRaw,
  memberships,
  storedFromRaw,
  storedToRaw,
  withRecord,
  withoutRecord,
} from "./ledger.ts";
export type {
  ConfigState,
  HaChange,
  HaChangeItem,
  HaChangeKind,
  Ledger,
  Membership,
  ReleasedRecord,
  StoredConfig,
  ValveRecord,
} from "./ledger.ts";
export {
  EMPTY_HEAT_MEMORY,
  EMPTY_MEMORY,
  START_TOKENS,
  clampHeatToNow,
  clearMarks,
  mark,
  markByAge,
  markedReady,
  needsAsk,
  newValveMemory,
  noteHeard,
  restoreThermostatGroup,
} from "./memory.ts";
export type {
  GroupMemory,
  HeatMemory,
  Mark,
  Memory,
  RoomMemory,
  ValveMemory,
  WriteRecord,
} from "./memory.ts";
export {
  BACKOFF_MS,
  BUCKET,
  LOCK_RESERVE,
  NOT_HOLDING_AFTER,
  REFILL_MS,
  SPACING_MS,
  WINDOW_MS,
  charge,
  chargeAsk,
  chargeUncounted,
  dropDesired,
  exportBucket,
  importBucket,
  importFreeAsk,
  mayAsk,
  maySpend,
  mayWrite,
  noteDesired,
  notHolding,
  spend,
} from "./pacing.ts";
export {
  FEED_LOST_AFTER_MS,
  HEARTBEAT_MS,
  RETURN_HOLD_MS,
  THRESHOLD,
  pushDue,
  pushed,
  stopped,
  trackRoom,
  wantedSource,
} from "./feed.ts";
export {
  BATTERY_ERROR_BELOW,
  BATTERY_ERROR_CLEARS_AT,
  BATTERY_WARNING_BELOW,
  BATTERY_WARNING_CLEARS_AT,
  EMPTY_HEALTH_MEMORY,
  batteryStep,
} from "./health.ts";
export type { BatteryLevel, HealthMemory, ScheduleCheck, Warming } from "./health.ts";
export {
  SCHEDULE_SKEW_MS,
  differing,
  fitted,
  frostDesired,
  managedDesired,
  openWindowDesired,
  releaseDesired,
  thermostatContext,
  thermostatDesired,
  thermostatWanted,
  weekKey,
  windowWanted,
} from "./desired.ts";
export type { Desired, DesiredValue, Reason } from "./desired.ts";
export {
  HA_LINK_KEY,
  SYSTEM_ID,
  problemConfigUnreadable,
  problemFeedLost,
  problemContactBatteryLow,
  problemValveBatteryLow,
  problemFrostFloor,
  problemHaLinkRequired,
  problemHeatFailSafe,
  problemHeatOutputMaxOn,
  problemHeatOutputMissing,
  problemHeatOutputNotArmed,
  problemHeatOutputNotFollowing,
  PROBLEM_FIXES,
  problemId,
  problemLedgerUnreadable,
  problemLinkDown,
  problemNoSchedule,
  problemNotifyServiceMissing,
  problemReleaseStalled,
  problemRoomsFrozen,
  problemRoomNoTemperature,
  problemScheduleClamped,
  problemSensorLivenessUnobservable,
  problemSensorOutOfRange,
  problemSensorStale,
  problemSettingNotHolding,
  problemStateUnreadable,
  problemPacingUnreadable,
  problemStoreWriteFailed,
  problemTickFailed,
  problemHaLabelFailed,
  problemEntryUnavailable,
  problemLabelForeign,
  problemLegacyLabelPresent,
  problemContactLabelUnused,
  problemContactUnavailable,
  problemSensorLabelUnused,
  problemSensorUnlabellable,
  problemWindowOpenTooLong,
  problemOutdoorSourceMissing,
  problemOutdoorUnavailable,
  problemTrackerMissing,
  problemZoneMissing,
  problemTransportUnusable,
  problemValveNotInHa,
  problemValveOrphan,
  problemValvePending,
  problemValveNoHeatNetwork,
  problemValveSilent,
  problemValveTemperatureImplausible,
  problemValveUnsupported,
  roomStatus,
  roomTarget,
  valveSync,
  valveSyncReason,
} from "./status.ts";
export {
  EMPTY_NOTICES,
  NOTICE_RETRY_MS,
  NOTICE_START_GRACE_MS,
  noticeId,
  noticeScope,
  planNotices,
} from "./notices.ts";
export type {
  NoticeEffect,
  NoticeEntry,
  NoticeLink,
  NoticeOutcome,
  NoticeScope,
  NoticeState,
} from "./notices.ts";
export type {
  FixAction,
  HeatNetworkStatus,
  HouseStatus,
  Problem,
  ProblemKind,
  RoomStatus,
  SeasonStatus,
  Severity,
  Subject,
  SubjectKind,
  SyncReason,
  SyncState,
  ValveStatus,
  WindowNote,
  WindowStatus,
} from "./status.ts";
export {
  IGNORE_LABEL,
  LEGACY_SENSOR_LABEL,
  SCHEDULE_LABEL_PREFIX,
  NO_SEASON_OFF_PATCH,
  NO_WINDOW_PATCH,
  mergeSeasonOff,
  SENSOR_LABEL,
  WINDOW_SENSOR_LABEL,
  mergeWindow,
  membershipFrom,
  resolveRooms,
  roomsOf,
  sameMembership,
  scheduleLabelId,
  scheduleLabelName,
} from "./house.ts";
export type {
  AreaMembership,
  AreaRoom,
  HaArea,
  HaEntity,
  HaSnapshot,
  HouseInput,
  MembershipView,
  ResolvedRooms,
  UnplacedReason,
} from "./house.ts";
export {
  applyLabelOps,
  importDue,
  importSensors,
  labelEdits,
  labelProblems,
  mirrorLabels,
  withHaEdit,
} from "./labels.ts";
export type { HaEdit, LabelOp, LabelPlan } from "./labels.ts";
export { applyEvent } from "./events.ts";
export type { Event, Inbox } from "./events.ts";
export { THERMOSTAT_SETTLE_MS, preview, tick } from "./control/control.ts";
export { roomVacation, roomWeek } from "./control/rooms.ts";
export type { RoomVacation } from "./control/rooms.ts";
export {
  RELEASE_HOLD_MS,
  RELEASE_STALLED_AFTER_MS,
  candidates,
  confirmedWeek,
} from "./control/valve.ts";
export {
  isObservable,
  isThermostatWrite,
  transportFaulted,
  transportOf,
  transportUsable,
} from "./control/world.ts";
export type {
  BucketStart,
  DeviceView,
  Effect,
  PlannedWrite,
  Selection,
  TickResult,
  World,
} from "./control/world.ts";
export {
  EMPTY_THERMOSTAT_STATE,
  SCHEDULE,
  SENT_KEPT,
  SENT_RETIRE_MS,
  clampTarget,
  defaultEnd,
  ended,
  endsAt,
  houseModeCommand,
  overrideEndsAt,
  overrideLimits,
  readThermostatState,
  roomLimits,
  sameThermostat,
  sameWanted,
  seasonCommand,
  thermostatCommand,
  thermostatStateFromRaw,
  thermostatStateToRaw,
  vacationCommand,
  withHouseChildLock,
  withRoomChoice,
} from "./thermostat.ts";
export type {
  EndChoice,
  GateState,
  Origin,
  RoomChoice,
  RoomLimits,
  SavedWeek,
  SeasonChoice,
  SeasonHold,
  SeasonState,
  SentWrite,
  Thermostat,
  ThermostatCommand,
  ThermostatSeen,
  ThermostatState,
  ThermostatStateRead,
  Thermostats,
  ThermostatWanted,
  ValveExpectation,
} from "./thermostat.ts";
export {
  adopt,
  asWanted,
  clampThermostatState,
  personThermostat,
  recorded,
  savedWeek,
  scheduledAuto,
} from "./adopt.ts";
export type { Adoption, AdoptInput, JudgedValve, PersonChange } from "./adopt.ts";
export { ChangeRefused } from "./refusal.ts";
export type { ChangeRefusedCode } from "./refusal.ts";
export {
  forgetValve,
  planChange,
  restoreValve,
  strandedValve,
  transportListed,
  withHeatNetworkArmed,
  withHold,
} from "./change.ts";
export type { ChangeOptions, ChangePlan, ContactInfo, SensorInfo } from "./change.ts";
export { acceptUnknownOriginals, capture, reconcile } from "./join.ts";
export type { Capture, Pending, PendingReason, Reconciliation } from "./join.ts";
export { PROFILES, findProfile, validateProfile } from "./profiles/index.ts";
export type { Binding, Profile } from "./profiles/index.ts";
export { TRVZB_SPEC, TRVZB_THERMOSTAT } from "./profiles/sonoff-trvzb.ts";
export { TRV_ZBT_SPEC, TRV_ZBT_THERMOSTAT } from "./profiles/sonoff-trv-zbt.ts";
export {
  contactVerdict,
  dropDetected,
  noteTrails,
  stillFor,
  windowHolds,
  windowStep,
} from "./window.ts";
export type {
  ContactReading,
  ContactVerdict,
  TrailPoint,
  Trails,
  WindowInput,
  WindowOpening,
  WindowStep,
} from "./window.ts";
export {
  pruneOpenings,
  trailKeepMs,
  windowDropSettles,
  windowProblems,
  windowSense,
  windowStatus,
  windowWatched,
} from "./window-room.ts";
export type { WindowSense } from "./window-room.ts";
export {
  OUTDOOR_UNAVAILABLE_AFTER_MS,
  aggregateOutdoor,
  gateStep,
  heatingVerdict,
  outdoorProblems,
} from "./outdoor.ts";
export type { GateReason, HeatingReason, OutdoorReading, OutdoorSample } from "./outdoor.ts";
export {
  heldReason,
  holdDropSettles,
  holdExempt,
  pruneHolds,
  seasonHoldStep,
  seasonHoldValue,
} from "./season-hold.ts";
export type {
  HoldReason,
  SeasonHoldInput,
  SeasonHoldStatus,
  SeasonHoldStep,
} from "./season-hold.ts";
export { houseHoldStep, houseHoldValue, roomMode } from "./house-hold.ts";
export type { HouseHoldInput, HouseHoldStatus, HouseHoldStep } from "./house-hold.ts";
export { commonMatch } from "./thermostat-adapter.ts";
export type { AdapterContext, ThermostatAdapter, WeekContext } from "./thermostat-adapter.ts";
export { decodeDay, encodeDay } from "./profiles/sonoff-codec.ts";
export type {
  ApiError,
  ApplyRequest,
  ConfigView,
  EndRequest,
  EventMessage,
  HaChangeItemView,
  HaChangeView,
  HeatNetworkView,
  HeatRequestView,
  HouseHoldView,
  HouseView,
  JoiningView,
  MeView,
  OffRequest,
  OriginalView,
  OriginView,
  OverrideRequest,
  PendingView,
  PlanView,
  ProblemView,
  RoomView,
  SeasonHoldView,
  SeasonOffSettingsView,
  SeasonView,
  StateView,
  ThermostatView,
  UnassignedValveView,
  ValveView,
  WindowSettingsView,
  WindowView,
  WriteView,
} from "./wire.ts";
export { heatNetworksOf, networkTiming, valveHeatNetwork } from "./heat-network.ts";
export type { HeatNetworkSource } from "./heat-network.ts";
export {
  EMPTY_ROOM_HEAT,
  FROST_FLOOR_HYSTERESIS_C,
  HEAT_REQUEST_REASONS,
  roomHeatRequest,
  VALVE_IMPLAUSIBLE_BELOW_C,
} from "./heat-demand.ts";
export type {
  HeatHeldOff,
  HeatRequest,
  HeatRequestReason,
  HeatValveInput,
  RoomHeatInput,
  RoomHeatMemory,
} from "./heat-demand.ts";
export {
  HEAT_OUTPUT_MIN_PULSE_MS,
  HEAT_OUTPUT_NOT_FOLLOWING_AFTER,
  HEAT_OUTPUT_REASONS,
  HEAT_OUTPUT_REPEAT_MS,
  INITIAL_HEAT_OUTPUT,
  entityIdOf,
  heatHold,
  heatOutputCommand,
  heatOutputStep,
  inputsStale,
} from "./heat-output.ts";
export type {
  HeatCommandGates,
  HeatNetworkMemory,
  HeatOutputReading,
  HeatOutputReason,
  HeatOutputState,
  HouseHeatInput,
  OutputMemory,
  RoomObservation,
} from "./heat-output.ts";

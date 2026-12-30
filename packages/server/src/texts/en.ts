import type { ServerTexts } from "./texts.ts";

export const en: ServerTexts = {
  notices: {
    config_unreadable: {
      title: "Configuration unreadable",
      description: "The configuration cannot be read; valves are left as they are",
    },
    ledger_unreadable: {
      title: "Original settings unreadable",
      description: "The saved original valve settings cannot be read; valves are left as they are",
    },
    pacing_unreadable: {
      title: "Write budget unreadable",
      description: "The saved write budget cannot be read; every valve starts with an empty one",
    },
    link_down: { title: "Connection down", description: "The connection is down" },
    transport_unusable: {
      title: "Connection unusable",
      description: "Heatmaster cannot use it: {reason}",
    },
    ha_link_required: {
      title: "No Home Assistant link",
      description: "No Home Assistant link is set up, so no room is managed",
    },
    rooms_frozen: {
      title: "Rooms frozen",
      description: "Rooms are frozen on the last known Home Assistant areas: {reason}",
    },
    no_schedule: {
      title: "No schedule",
      description: "The configuration has no schedule, so no room is managed",
    },
    valve_pending: {
      title: "Valve waiting to join",
      description: "The valve cannot join room {roomId} yet: {reason}",
    },
    valve_not_in_ha: {
      title: "Valve not in Home Assistant",
      description: "Home Assistant has no device for the valve; it stays in its previous room",
    },
    valve_orphan: {
      title: "Valve in no room",
      description: "The valve is no longer in any room and was not given back",
    },
    valve_unsupported: {
      title: "Valve not supported",
      description: "The valve is not a supported model",
    },
    valve_silent: { title: "Valve not responding", description: "The valve is not responding" },
    setting_not_holding: {
      title: "Valve setting not kept",
      description: "The valve does not keep its {setting} setting",
    },
    release_stalled: {
      title: "Valve release stalled",
      description: "The valve could not be returned to its original settings yet",
    },
    schedule_clamped: {
      title: "Valve range limited",
      description: "The valve only allows {min}–{max} °C",
    },
    room_no_temperature: {
      title: "No room temperature",
      description: "The room has no working temperature sensor",
    },
    sensor_stale: { title: "Sensor silent", description: "The sensor has stopped reporting" },
    sensor_out_of_range: {
      title: "Sensor implausible",
      description: "The sensor reports an implausible temperature",
    },
    sensor_liveness_unobservable: {
      title: "Sensor unobservable",
      description: "Heatmaster cannot tell whether the sensor is still alive",
    },
    feed_lost: {
      title: "Valve on its own sensor",
      description: "The valve is not receiving the room temperature and is using its own sensor",
    },
    state_unreadable: {
      title: "Room states unreadable",
      description:
        "The saved room states cannot be read; no mode or setpoint is written until you start over",
    },
    store_write_failed: {
      title: "Save failed",
      description:
        "Heatmaster could not save {store}. Only valves that need this save may have to wait; it holds up no others",
    },
    tick_failed: {
      title: "Heatmaster failed",
      description: "Heatmaster failed while deciding what to send; valves get no writes",
    },
    sensor_label_unused: {
      title: "Sensor label unused",
      description: "The sensor has the Heatmaster label, but no room uses it: {reason}",
    },
    legacy_label_present: {
      title: "Old sensor label",
      description: "{entities} still carry room_temperature_sensor",
    },
    label_foreign: {
      title: "Foreign label",
      description: "The label looks like a Heatmaster schedule label but is not one",
    },
    entry_unavailable: {
      title: "Area without an entry",
      description:
        "The area cannot have an entry in the configuration; its labels {labels} are not taken",
    },
    ha_label_failed: {
      title: "Label change failed",
      description: "Heatmaster could not change labels in Home Assistant ({op}): {error}",
    },
    sensor_unlabellable: {
      title: "Sensor cannot be labelled",
      description: "Home Assistant has no registry entry for the sensor",
    },
    contact_label_unused: {
      title: "Contact label unused",
      description: "The window contact has the Heatmaster label, but no room uses it: {reason}",
    },
    contact_unavailable: {
      title: "Window contact unavailable",
      description: "The window contact has been unavailable for too long, so it no longer counts",
    },
    window_open_too_long: {
      title: "Window open too long",
      description: "The window has been open longer than its limit",
    },
    outdoor_unavailable: {
      title: "Outdoor temperature unavailable",
      description: "The outdoor temperature source has been unavailable for over an hour",
    },
    outdoor_source_missing: {
      title: "Outdoor source missing",
      description: "The outdoor temperature source does not exist or has no temperature",
    },
    tracker_missing: {
      title: "Presence entity missing",
      description: "The presence entity does not exist in Home Assistant, so it does not count",
    },
    zone_missing: {
      title: "Home zone missing",
      description: "The home zone does not exist in Home Assistant, so it does not count",
    },
    vacation_calendar_missing: {
      title: "Vacation calendar missing",
      description:
        "The vacation calendar does not exist in Home Assistant, so it plans no vacation",
    },
    vacation_calendar_unread: {
      title: "Vacation calendar not answering",
      description:
        "The vacation calendar has been unreadable for over an hour, so new and changed events are not known",
    },
    frost_floor: {
      title: "Below the frost floor",
      description: "The room is below the frost floor, so it calls for heat",
    },
    heat_fail_safe: {
      title: "Heat demand on fail-safe",
      description: "The network's inputs are stale, so its demand follows the fail-safe",
    },
    heat_output_max_on: {
      title: "Heat output pausing",
      description: "The outputs were on for the maximum on-time and are off for a pause",
    },
    heat_output_not_armed: {
      title: "Heat network not armed",
      description: "The network has outputs but is not armed, so Heatmaster does not switch them",
    },
    heat_output_missing: {
      title: "Heat output missing",
      description: "The output of heat network {network} is {state} in Home Assistant",
    },
    heat_output_not_following: {
      title: "Heat output not following",
      description: "The output of heat network {network} does not follow Heatmaster's commands",
    },
    valve_no_heat_network: {
      title: "Valve without heat network",
      description:
        "The valve belongs to no heat network, so its calls for heat reach no heat source",
    },
    valve_temperature_implausible: {
      title: "Valve temperature implausible",
      description:
        "The valve reads more than 8 °C below its room's sensor, so its reading is ignored",
    },
    notify_service_missing: {
      title: "Notification service missing",
      description:
        "Home Assistant does not offer this notification service, so nothing is sent to it",
    },
    valve_battery_low: {
      title: "Valve battery low",
      description: "The valve's battery is at {battery} %",
    },
    contact_battery_low: {
      title: "Window contact battery low",
      description: "The contact's battery is at {battery} %",
    },
    room_not_warming: {
      title: "Room not warming",
      description: "The room rose only {rise} °C in an hour although its valves are heating",
    },
    valve_off_schedule: {
      title: "Valve off its schedule",
      description: "The valve shows {shown} °C where its week has {expected} °C",
    },
  },
  nearZoneMissing: {
    title: "Near-home zone missing",
    description:
      "The near-home zone does not exist in Home Assistant. No near-home zone works until it is back or removed from the settings",
  },
  stateSaveFailed: {
    title: "Save failed",
    description:
      "Heatmaster could not save the room states. This does not stop the heating. Check the disk and free some space before you restart Heatmaster: a restart loses what was set since, such as a room's temperature or the house mode",
  },
  stateSaveHeld: {
    title: "Save failed",
    description:
      "Heatmaster cannot save the room states. Until it can, no change to a room or the house mode takes effect, and writes to the valves may be stopped. Check the disk",
  },
  entities: {
    temperature: "Temperature",
    problem: "Problem",
    target: "Target temperature",
    sync: "Sync",
    problemCount: "Problems",
    held: "Dry run mode",
    stopWriting: "Turn on dry run",
    roomModel: "Room",
    thermostat: "Thermostat",
    schedule: "Schedule",
    overrideEnd: "Override ends",
    overrideEndOptions: {
      next_change: "Next schedule change",
      timer: "For a set time",
      manual: "Until cancelled",
    },
    window: "Window",
    windowEnabled: "Open-window mode",
    windowTemperature: "Detect by temperature drop",
    windowAction: "Window action",
    windowEnd: "Window end",
    windowLimit: "Window limit",
    windowManualChange: "Manual change during window",
    windowActionOptions: { frost_heat: "Frost heat", off: "Valves off" },
    windowEndOptions: { fixed: "After a set time", stopped_falling: "Stopped falling" },
    windowLimitOptions: ["30 min", "1 h", "2 h", "4 h", "8 h", "none"],
    windowManualChangeOptions: { resume_heating: "Resume heating", ignore: "Ignore" },
    season: "Season",
    activeSeason: "Active season",
    heatingAllowed: "Heating allowed",
    outdoorTemperature: "Outdoor temperature",
    seasonOffAction: "Season off action",
    seasonManualChange: "Change while season off",
    seasonOptions: {
      auto: "Auto",
      winter: "Winter",
      autumn_spring: "Autumn/Spring",
      summer: "Summer",
    },
    seasonOffActionOptions: { frost_heat: "Frost heat", off: "Valves off" },
    houseMode: "House mode",
    houseModeState: "House mode",
    occupied: "Occupied",
    vacation: "Vacation",
    houseManualChange: "Change while away",
    houseModeOptions: { auto: "Auto", home: "Home", away: "Away", vacation: "Vacation" },
    heatDemand: "Heat demand",
    heatRequest: "Heat request",
    childLock: "Child lock",
    childLockOptions: {
      default: "Default",
      off: "Off",
      always: "Always",
      when_away: "When away",
    },
  },
  away: {
    title: "Away",
    message:
      "Everyone has left. Rooms are lowered to the Away target. Set House mode to Home to cancel.",
  },
  windowNotice: (roomName, limitMs, afterLimit) => {
    const minutes = Math.round(limitMs / 60000);
    const hours = minutes % 60 === 0;
    const count = String(hours ? minutes / 60 : minutes);
    const limit = `${count} ${hours ? "h" : "min"}`;
    return {
      title: `Window open in ${roomName}`,
      message: `A window has been open for ${limit} in ${roomName}; ${
        afterLimit === "stay" ? "freeze protection kept" : "heating resumed"
      }.`,
    };
  },
  houseNetworkName: "House",
};

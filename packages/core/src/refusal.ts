export type ChangeRefusedCode =
  | "config_unreadable"
  | "revision_conflict"
  | "timezone_missing"
  | "ha_link_missing"
  | "sensor_unknown"
  | "sensor_not_temperature"
  | "sensor_on_valve"
  | "contact_unknown"
  | "contact_not_binary"
  | "valve_unknown"
  | "valve_unsupported"
  | "ledger_unreadable"
  | "valve_not_orphan"
  | "valve_managed"
  | "valve_not_pending"
  | "schedule_in_use"
  | "room_unknown"
  | "state_unreadable"
  | "schedule_unknown"
  | "vacation_range_invalid"
  | "vacation_event_changed"
  | "heat_network_unknown"
  | "heat_network_no_outputs"
  | "heat_network_armed"
  | "limits_outside_valves"
  | "override_until_invalid";

/** A config change, restore or forget that cannot be done. */
export class ChangeRefused extends Error {
  readonly code: ChangeRefusedCode;
  readonly data: Readonly<Record<string, string>>;

  constructor(code: ChangeRefusedCode, data: Readonly<Record<string, string>> = {}) {
    super(code);
    this.name = "ChangeRefused";
    this.code = code;
    this.data = data;
  }
}

import { DEFAULT_NOTIFICATIONS } from "../model.ts";
import type { NotificationSettings } from "../model.ts";
import {
  asObject,
  at,
  atIndex,
  MS_PER_MINUTE,
  optionalBoolean,
  optionalWhole,
  read,
  typeInvalid,
} from "./read.ts";
import type { Report } from "./read.ts";

export type RawNotifications = Readonly<{
  enabled?: boolean;
  delay_min?: number;
  push?: readonly string[];
}>;

const NOTIFY_SERVICE_PATTERN = /^notify\.[a-z0-9_]+$/;

export function parseNotifications(
  report: Report,
  path: string,
  value: unknown,
): NotificationSettings {
  const obj = asObject(report, path, value === undefined ? {} : value, [
    "enabled",
    "delay_min",
    "push",
  ]);
  const defaults = DEFAULT_NOTIFICATIONS;
  const delay = optionalWhole(report, at(path, "delay_min"), read(obj, "delay_min"), 0, 60);
  const push: string[] = [];
  const rawPush = read(obj, "push");
  if (Array.isArray(rawPush)) {
    rawPush.forEach((item: unknown, index) => {
      const itemPath = atIndex(at(path, "push"), index);
      if (typeof item !== "string") typeInvalid(report, itemPath, "a text");
      else if (!NOTIFY_SERVICE_PATTERN.test(item)) {
        report(
          itemPath,
          "type_invalid",
          "expected a notify service such as notify.mobile_app_phone",
        );
      } else if (push.includes(item)) {
        report(itemPath, "notify_service_duplicate", `"${item}" is listed twice`);
      } else push.push(item);
    });
  } else if (rawPush !== undefined) typeInvalid(report, at(path, "push"), "a list");
  return {
    enabled: optionalBoolean(report, at(path, "enabled"), read(obj, "enabled")) ?? defaults.enabled,
    delayMs: delay === undefined ? defaults.delayMs : delay * MS_PER_MINUTE,
    push,
  };
}

/** Defaults are left out of the raw document, so a config that never set them stays readable by 0.8.x. */
export function notificationsAreDefault(n: NotificationSettings): boolean {
  const d = DEFAULT_NOTIFICATIONS;
  return n.enabled === d.enabled && n.delayMs === d.delayMs && n.push.length === 0;
}

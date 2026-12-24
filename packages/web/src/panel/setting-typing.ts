import { NO_LIMIT, brokenLimits, limitsText, presetOf, textsOf } from "./settings-form.ts";
import type { SettingField, SettingValue, SettingsForm } from "./settings-form.ts";
import type { Taken } from "./typed-texts.ts";
import { timeText, typedMinute } from "./week.ts";

/*
 * The rules of the texts typed in a row of `hm-setting-rows`: which it has, and what the form gets
 * for each.
 */

/** The typed texts of a row: the one it has, or the two of a pair. */
export type Part = "value" | "below" | "above" | "from" | "to";

/** The core's limit on a name (`parseName`), which a title of events has too. */
const MAX_TEXT = 64;
const CONTROL_CHARACTER = /\p{Cc}/u;

/** The other text of a pair, which is taken together with this one. */
export const OTHER = { below: "above", above: "below", from: "to", to: "from" } as const;

/** The texts of a row that are on screen while the field has this value. */
export function partsOf({ kind }: SettingField, value: SettingValue | undefined): readonly Part[] {
  if (value === undefined) return [];
  switch (kind) {
    case "number":
    case "text":
      return ["value"];
    case "target":
      return presetOf(value) === undefined ? ["value"] : [];
    case "limit":
      return value === NO_LIMIT ? [] : ["value"];
    case "thresholds":
      return ["below", "above"];
    case "quiet_hours":
      return textsOf(value).on === "on" ? ["from", "to"] : [];
    default:
      return [];
  }
}

/** The value for a typed text, or why the core would refuse it. */
function takeSingle(field: SettingField, text: string, form: SettingsForm): Taken<SettingValue> {
  if (field.kind === "text") {
    const value = text.trim();
    const { length } = Array.from(value);
    return length === 0 || length > MAX_TEXT || CONTROL_CHARACTER.test(value)
      ? { refused: (t) => t("issue.name_invalid") }
      : { value };
  }
  const broken = brokenLimits(field, text, form);
  return broken === undefined
    ? { value: plainNumber(text) }
    : { refused: (t) => limitsText(broken, t) };
}

/** A number as the form has it: `045` is 45, and `0,4` is 0.4. */
const plainNumber = (text: string): string => String(Number(text.trim().replace(",", ".")));

function takePair(
  field: SettingField,
  texts: Readonly<Record<string, string>>,
  form: SettingsForm,
): Taken<SettingValue> {
  if (field.kind === "thresholds") {
    const broken = brokenLimits(field, texts, form);
    if (broken !== undefined) return { refused: (t) => limitsText(broken, t) };
    const { below = "", above = "" } = texts;
    return { value: { below: plainNumber(below), above: plainNumber(above) } };
  }
  const [from, to] = [typedMinute(texts.from ?? ""), typedMinute(texts.to ?? "")];
  if (from === undefined || to === undefined) {
    return { refused: (t) => t("panel.slot.not_time") };
  }
  if (from === to) return { refused: (t) => t("issue.quiet_hours_invalid") };
  return { value: { ...texts, from: timeText(from), to: timeText(to) } };
}

/**
 * The field's value with a typed text in it, or why the core would refuse it. `other`: the text
 * typed in the other field of a pair, which the form does not have yet.
 */
export function takePart(
  field: SettingField,
  form: SettingsForm,
  part: Part,
  text: string,
  other?: string,
): Taken<SettingValue> {
  if (part === "value") return takeSingle(field, text, form);
  const texts = { ...textsOf(form[field.id] ?? {}), [part]: text };
  // The two may be valid only together, so what the other field holds goes first.
  if (other !== undefined) {
    const both = takePair(field, { ...texts, [OTHER[part]]: other }, form);
    if ("value" in both) return both;
  }
  return takePair(field, texts, form);
}

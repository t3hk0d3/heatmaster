import type { Presets } from "@heatmaster/core";
import { translator } from "../i18n.ts";
import type { Language, Translate } from "../i18n.ts";
import { formatTemperature } from "../render.ts";
import { rawDateText, yearOrder } from "./season-dates.ts";
import type { SeasonStarts } from "./season-dates.ts";
import { choiceOf, noLimitOf, unitOf } from "./setting-controls.ts";
import { NO_LIMIT, presetOf, refsOf, shownNumber, textOf, textsOf } from "./settings-form.ts";
import type { SettingField, SettingValue } from "./settings-form.ts";

/** What the text of a setting's value needs from elsewhere. */
export type SettingContext = Readonly<{
  /** The name of an entity by its ref; the entity id of one that has none. */
  nameOf(ref: string): string;
  /** The house's presets; undefined while they are not known. */
  presets: Presets | undefined;
  language: Language;
}>;

/** A preset with the house's temperature of it: "Eco 18.0 °C". */
export function presetText(
  name: keyof Presets,
  { presets, language }: Pick<SettingContext, "presets" | "language">,
): string {
  const t = translator(language);
  const celsius = presets?.[name];
  const label = t(`panel.preset.${name}`);
  return celsius === undefined ? label : `${label} ${formatTemperature(celsius, language)}`;
}

const withUnit = (value: string, field: SettingField, t: Translate): string =>
  `${shownNumber(value, t)} ${t(unitOf(field))}`;

function choiceText(field: SettingField, value: string, context: SettingContext): string {
  const t = translator(context.language);
  const choice = choiceOf(field);
  if (choice.kind === "options") {
    const option = choice.options.find(([word]) => word === value);
    return option === undefined ? value : t(option[1]);
  }
  if (value === "") return t(choice.none);
  return choice.kind === "entity" ? context.nameOf(value) : value;
}

const startsText = (starts: SeasonStarts, language: Language): string => {
  const t = translator(language);
  return yearOrder(starts)
    .flatMap((index) => starts[index] ?? [])
    .map(({ from, season }) =>
      t("panel.seasons.start", {
        season: t(`season.${season}`),
        date: rawDateText(from, language),
      }),
    )
    .join(", ");
};

/** A setting's value as text: what a family member sees, and what someone else chose. */
export function settingText(
  field: SettingField,
  value: SettingValue,
  context: SettingContext,
): string {
  const t = translator(context.language);
  switch (field.kind) {
    case "number":
      return withUnit(textOf(value), field, t);
    case "text":
      return textOf(value);
    case "choice":
      return choiceText(field, textOf(value), context);
    case "toggle":
      return t(value === true ? "panel.value.on" : "panel.value.off");
    case "target": {
      const preset = presetOf(value);
      return preset === undefined ? withUnit(textOf(value), field, t) : presetText(preset, context);
    }
    case "limit":
      return value === NO_LIMIT ? t(noLimitOf(field).none) : withUnit(textOf(value), field, t);
    case "refs":
      return refsOf(value).map(context.nameOf).join(", ") || t("panel.value.none");
    case "starts":
      return startsText(value as SeasonStarts, context.language);
    case "thresholds": {
      const { below = "", above = "" } = textsOf(value);
      return t("panel.value.thresholds", {
        below: withUnit(below, field, t),
        above: withUnit(above, field, t),
      });
    }
    case "quiet_hours": {
      const { on, from = "", to = "" } = textsOf(value);
      return on === "on" ? t("panel.value.times", { from, to }) : t("panel.rows.quiet_hours.none");
    }
  }
}

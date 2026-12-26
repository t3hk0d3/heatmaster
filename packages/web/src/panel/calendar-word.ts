import { translator } from "../i18n.ts";
import type { Language } from "../i18n.ts";
import type { RawDocument } from "./config-form.ts";
import { valueAt } from "./config-form.ts";
import { CALENDAR, CALENDAR_MATCH } from "./modes-fields.ts";
import type { SettingsForm } from "./settings-form.ts";

/** The word that the core looks for in the titles of events while nobody set another. */
export const DEFAULT_WORD = "Vacation";

/** What the form holds, what it would hold without changes, and the document it is based on. */
type About = Readonly<{ base: RawDocument; form: SettingsForm; saved: SettingsForm }>;

/**
 * An edit of Seasons and modes, with the word for the calendar's events when a first calendar is
 * chosen: the default is English and finds nothing in a calendar kept in another language. The word
 * is that of the house's language, or of the panel (`shown`) while the house has none set. A word
 * that somebody saved or typed stays; taking the calendar out again puts the default back.
 */
export function withCalendarWord(
  values: SettingsForm,
  { base, form, saved }: About,
  shown: Language,
): SettingsForm {
  const calendar = values[CALENDAR];
  if (calendar === undefined || saved[CALENDAR] !== "" || saved[CALENDAR_MATCH] !== DEFAULT_WORD) {
    return values;
  }
  const set = valueAt(base, ["settings", "language"]);
  const word = translator(set === "en" || set === "ru" ? set : shown)("panel.vacation.event_word");
  const [from, to] = calendar === "" ? [word, DEFAULT_WORD] : [DEFAULT_WORD, word];
  if ((form[CALENDAR] === "") === (calendar === "") || form[CALENDAR_MATCH] !== from) return values;
  return { ...values, [CALENDAR_MATCH]: to };
}

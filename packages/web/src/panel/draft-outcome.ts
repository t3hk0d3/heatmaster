import type { ApiError } from "@heatmaster/core";
import { sameValue } from "./config-form.ts";

/**
 * How a form is made of fields that are saved on their own, and a field of parts (a week of days,
 * the presets one by one) that two people can change without getting in each other's way.
 */
export type FormFields<Form, Field, Part> = Readonly<{
  /** The fields a save would write. */
  changed(from: Form, to: Form): readonly Field[];
  /** `form` with one field as `theirs` has it, or only the named parts of the field. */
  take(form: Form, theirs: Form, field: Field, parts?: readonly Part[]): Form;
  /** The parts by which two forms' field is compared; empty: only as a whole. */
  split(field: Field, a: Form, b: Form): readonly Part[];
  /** What the form holds for a part of the field, or for the field as a whole, to be compared. */
  value(form: Form, field: Field, part: Part | undefined): unknown;
}>;

/**
 * What this form and someone else changed to different values: the named parts of the field, or the
 * field as a whole when it has none.
 */
export type FieldConflict<Form, Field, Part> = Readonly<{
  field: Field;
  theirs: Form;
  parts: readonly Part[];
}>;

/**
 * How much of a save without an answer the config holds. `none`: nothing, and it was not applied so
 * far. `unclear`: nothing either, but it may have been applied and changed by someone else since.
 */
export type Extent = "all" | "part" | "none" | "unclear";

/**
 * What became of the last save. A refusal by Heatmaster is no outcome: it is the store's error
 * under the form's key.
 */
export type SaveOutcome =
  /** The config holds the change, as of this revision. */
  | Readonly<{ kind: "saved"; revision: number }>
  /** No answer came, so it may be saved; `discarded`: the draft was let go of since. */
  | Readonly<{ kind: "unanswered"; error: ApiError; discarded: boolean }>
  /**
   * The config was read, and the form holds changes that it does not. `last`: how much it holds of
   * a save that had no answer, and whether that one was discarded since; undefined when there is
   * none to tell of. `added`: changes of others were put into the form.
   */
  | Readonly<{
      kind: "checked";
      last: Readonly<{ extent: Extent; discarded: boolean }> | undefined;
      added: boolean;
    }>;

/**
 * A save whose answer never came: the changes from one form to another, sent on this revision. The
 * server applies it on that very revision or never.
 */
export type SentForm<Form> = Readonly<{
  revision: number;
  from: Form;
  form: Form;
  /** Its changes were discarded since: the person no longer asks for them. */
  discarded: boolean;
}>;

/** What a draft is compared with: the config as it was read now, and what is known of before. */
export type Compared<Form> = Readonly<{
  /** The form as the draft's base has it. */
  base: Form;
  draft: Form;
  /** The form as the config has it now, at `revision`. */
  theirs: Form;
  revision: number;
  sent: readonly SentForm<Form>[];
}>;

/** The draft on the config as it is now. */
export type Rebased<Form, Field, Part> = Readonly<{
  draft: Form;
  conflict: readonly FieldConflict<Form, Field, Part>[];
  outcome: SaveOutcome;
}>;

/** The saves that the server may still apply, once it was seen at `revision`. */
export const stillOnTheirWay = <Form>(
  sent: readonly SentForm<Form>[],
  revision: number,
): readonly SentForm<Form>[] => sent.filter((save) => save.revision >= revision);

function extentOf<Form, Field, Part>(
  fields: FormFields<Form, Field, Part>,
  { from, form, revision }: SentForm<Form>,
  theirs: Form,
  now: number,
): Extent {
  const held = fields.changed(from, form).flatMap((field): readonly boolean[] => {
    if (!fields.changed(form, theirs).includes(field)) return [true];
    if (!fields.changed(from, theirs).includes(field)) return [false];
    const same = (a: Form, b: Form, part: Part): boolean =>
      sameValue(fields.value(a, field, part), fields.value(b, field, part));
    const parts = fields.split(field, form, theirs);
    if (parts.length === 0) return [false];
    const own = parts.filter((part) => !same(from, form, part));
    // A week of its own that was as the default one: that it is there is all that was changed.
    return own.length === 0 ? [true] : own.map((part) => same(form, theirs, part));
  });
  if (held.every((part) => part)) return "all";
  if (held.some((part) => part)) return "part";
  // Only one save makes the very next revision: here someone else's, so this one was not applied.
  return now > revision + 1 ? "unclear" : "none";
}

/**
 * What the config holds of the saves without an answer: of the newest one that is there in full,
 * else of the newest one that is there in part, as at most one of those on one revision is applied.
 */
export function lastSave<Form, Field, Part>(
  fields: FormFields<Form, Field, Part>,
  { theirs, revision, sent }: Omit<Compared<Form>, "base" | "draft">,
): Readonly<{ extent: Extent; discarded: boolean }> | undefined {
  const found = sent
    .map((save) => ({
      extent: extentOf(fields, save, theirs, revision),
      discarded: save.discarded,
    }))
    .toReversed();
  return (
    found.find(({ extent }) => extent === "all") ??
    found.find(({ extent }) => extent === "part") ??
    found[0]
  );
}

/** Whose value of a field or part goes into the form; `own`: a discarded save's that is in force. */
type Taken = "mine" | "theirs" | "own" | "ask";

/**
 * Puts the draft on the config as it is now: what only others changed as they have it, the draft's
 * own changes as they are, and a question for what both changed. What the config holds of this
 * person's saves without an answer is no one else's change.
 */
export function rebase<Form, Field, Part>(
  fields: FormFields<Form, Field, Part>,
  compared: Compared<Form>,
): Rebased<Form, Field, Part> {
  const { base, draft: mine, theirs, revision, sent } = compared;
  const last = lastSave(fields, compared);
  const landed = sent
    .map((save) => ({ ...save, extent: extentOf(fields, save, theirs, revision) }))
    .filter((save) => save.extent === "all" || revision > save.revision + 1);

  const decide = (field: Field, part: Part | undefined): Taken => {
    const same = (a: Form, b: Form): boolean =>
      sameValue(fields.value(a, field, part), fields.value(b, field, part));
    const untouched = same(base, mine);
    const saves = landed.filter((save) => !same(save.from, save.form));
    const applied = saves.filter((save) => same(save.form, theirs));
    if (applied.length > 0) {
      return untouched && applied.every((save) => save.discarded) ? "own" : "mine";
    }
    if (same(base, theirs)) {
      // The rest of that save is there, so someone has likely changed this back.
      const undone = saves.some((save) => save.extent === "part" && !save.discarded);
      return undone ? "ask" : "mine";
    }
    return untouched && saves.every((save) => save.discarded) ? "theirs" : "ask";
  };

  const decided = fields.changed(mine, theirs).map((field) => {
    const split = fields.split(field, mine, theirs);
    const parts = split.filter(
      (part) => !sameValue(fields.value(mine, field, part), fields.value(theirs, field, part)),
    );
    const all: readonly (Part | undefined)[] = split.length === 0 ? [undefined] : parts;
    return { field, parts: all.map((part) => ({ part, by: decide(field, part) })) };
  });
  const has = (by: Taken): boolean =>
    decided.some(({ parts }) => parts.some((item) => item.by === by));
  const added = has("theirs");
  /** The parts of each field that were decided so; none are named for a field as a whole. */
  const partsBy = (...by: readonly Taken[]) =>
    decided.flatMap(({ field, parts }) => {
      const named = parts.filter((item) => by.includes(item.by));
      return named.length === 0
        ? []
        : [{ field, parts: named.flatMap(({ part }) => (part === undefined ? [] : [part])) }];
    });
  const conflict = partsBy("ask").map((asked) => ({ ...asked, theirs }));
  const draft = partsBy("theirs", "own").reduce(
    (form, { field, parts }) => fields.take(form, theirs, field, parts),
    mine,
  );

  const nothingLeft = fields.changed(theirs, draft).length === 0;
  const edited = fields.changed(base, mine).length > 0;
  if (nothingLeft && !has("own") && (edited || last?.extent === "all")) {
    return { draft, conflict, outcome: { kind: "saved", revision } };
  }
  const outcome = (told: typeof last): SaveOutcome => ({ kind: "checked", last: told, added });
  // The draft took back what was sent, so it is no longer asked for.
  if (nothingLeft) {
    return { draft, conflict, outcome: outcome(last && { ...last, discarded: true }) };
  }
  const silent = last === undefined && !added && conflict.length === 0;
  return {
    draft,
    conflict,
    outcome: outcome(silent ? { extent: "none", discarded: false } : last),
  };
}

/** The questions that the draft does not answer by having their value, each without such parts. */
export function openQuestions<Form, Field, Part>(
  fields: FormFields<Form, Field, Part>,
  draft: Form,
  conflict: readonly FieldConflict<Form, Field, Part>[],
): readonly FieldConflict<Form, Field, Part>[] {
  return conflict.flatMap((asked) => {
    const { field, theirs } = asked;
    if (!fields.changed(draft, theirs).includes(field)) return [];
    if (asked.parts.length === 0) return [asked];
    const parts = asked.parts.filter(
      (part) => !sameValue(fields.value(draft, field, part), fields.value(theirs, field, part)),
    );
    return parts.length === 0 ? [] : [{ ...asked, parts }];
  });
}

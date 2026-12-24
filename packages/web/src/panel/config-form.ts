import type { ApiError, ContactRole, PresetName, RoomHouseModes } from "@heatmaster/core";
import type { ApiClient } from "../api.ts";
import type { TextKey, Translate } from "../i18n.ts";
import { errorText } from "../render.ts";

/** A raw config document, as `ConfigView.config` holds it. */
export type RawDocument = Readonly<Record<string, unknown>>;

/** The config a form was opened with: what it changes and the revision it expects. */
export type ConfigBase = Readonly<{ revision: number; config: RawDocument }>;

/**
 * A value that a form shows without setting it, because a choice made in the form follows it: the
 * default week for a season, a value of the house for a room or a schedule.
 */
export type Followed = Readonly<{
  /** What a form over the document shows of it; undefined: nothing, so nothing was relied on. */
  value(raw: RawDocument): unknown;
  /** Says that the form now shows it as `now`. */
  news(now: unknown, t: Translate): string;
}>;

/**
 * A form's change: the paths of the values it sets or showed (each a list of keys from the
 * document's root, where an item of a list goes by its `id`, or a value that a choice in the form
 * follows) and how it makes them in a document.
 * A document in which the change cannot be made, as what it changes is gone, is returned as it is:
 * the same object.
 */
export type ConfigEdit = Readonly<{
  paths: readonly (readonly string[] | Followed)[];
  change(raw: RawDocument): RawDocument;
}>;

/** A change to save; without `paths` it is applied to the revision of its base or not at all. */
export type SavedEdit = Readonly<{ paths: ConfigEdit["paths"] | undefined }> &
  Pick<ConfigEdit, "change">;

/**
 * How a save ended: saved (the revision it made and the document it applied), changed elsewhere
 * (the config as it now is, for the form's new base), refused by Heatmaster, so that nothing was
 * applied, or without an answer from it, so that it may have been applied. `config` is then the
 * document of the last attempt, undefined when none was sent, and `base` the one read last, from
 * which that attempt was made.
 */
export type EditOutcome =
  | Readonly<{ kind: "saved"; revision: number; config: RawDocument }>
  | Readonly<{ kind: "changed_elsewhere"; current: ConfigBase }>
  | Readonly<{
      kind: "refused" | "unanswered";
      error: ApiError;
      config: RawDocument | undefined;
      base: ConfigBase;
    }>;

export type ConfigPort = Pick<ApiClient, "config" | "apply">;

/** The presets a room may set its own value of, in the order the panel shows them. */
export const PRESET_NAMES: readonly PresetName[] = ["comfort", "eco", "frost", "boost"];

/** The presets to choose from: Boost is kept where a point has it, and is no new choice (S4). */
export function offeredPresets(current: PresetName | undefined): readonly PresetName[] {
  return PRESET_NAMES.filter((name) => name !== "boost" || current === "boost");
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at the path; undefined when a key or a list's item is missing. */
export function valueAt(raw: RawDocument, path: readonly string[]): unknown {
  let current: unknown = raw;
  for (const key of path) {
    if (Array.isArray(current)) current = listOf(current).find((item) => item.id === key);
    else if (isRecord(current)) current = current[key];
    else return undefined;
  }
  return current;
}

/** The object with the key set, or without it for undefined. */
export function withKey(object: RawDocument, key: string, value: unknown): RawDocument {
  const rest = Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
  return value === undefined ? rest : { ...rest, [key]: value };
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && sameValue(a[key], b[key]))
    );
  }
  return false;
}

/**
 * A value of the house that a choice follows; `name`: what the form calls it, `unset`: what a form
 * shows while the document does not set it.
 */
export const houseValue = (name: TextKey, path: readonly string[], unset?: unknown): Followed => ({
  value: (raw) => valueAt(raw, path) ?? unset,
  news: (_now, t) => t("panel.followed.house", { what: t(name) }),
});

const isOther = (followed: Followed, before: RawDocument, after: RawDocument): boolean => {
  const shown = followed.value(before);
  return shown !== undefined && !sameValue(shown, followed.value(after));
};

/** What to say of the values that the edit's form follows and shows otherwise in `after`. */
export function followedNews(
  { paths }: ConfigEdit,
  before: RawDocument,
  after: RawDocument,
): readonly ((t: Translate) => string)[] {
  return paths.flatMap((path) =>
    "value" in path && isOther(path, before, after)
      ? [(t: Translate) => path.news(path.value(after), t)]
      : [],
  );
}

/**
 * Whether `now` holds every value that differs between `from` and `to` as `to` has it, however the
 * rest changed. The items of a list go by their `id`.
 */
export function holdsChanges(from: unknown, to: unknown, now: unknown): boolean {
  if (sameValue(from, to) || sameValue(to, now)) return true;
  const [a, b, c] = [from, to, now].map(keyed);
  if (a === undefined || b === undefined || c === undefined) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
    holdsChanges(a[key], b[key], c[key]),
  );
}

/** A record as it is, and a list whose items all have an id as a record by them. */
function keyed(value: unknown): RawDocument | undefined {
  if (isRecord(value)) return value;
  if (!Array.isArray(value)) return undefined;
  const byId: Record<string, unknown> = {};
  for (const item of value as readonly unknown[]) {
    if (!isRecord(item) || typeof item.id !== "string") return undefined;
    byId[item.id] = item;
  }
  return byId;
}

/** No answer, or one that is not Heatmaster's (a proxy's page), says nothing of the save. */
const isUnanswered = ({ code }: ApiError): boolean =>
  code === "network" || code.startsWith("http_");

/**
 * Applies the edit to the form's base with the base's revision. When someone else changed the
 * config since, it reads the config again: if none of the edit's paths changed meanwhile, the edit
 * is applied once more on the fresh document; otherwise nothing is applied and the fresh config is
 * given back as changed elsewhere. A second conflict is changed elsewhere too, and so is an edit
 * that cannot be made in the document: nothing is sent, so nothing is said to be saved.
 */
export async function saveEdit(
  client: ConfigPort,
  base: ConfigBase,
  edit: SavedEdit,
): Promise<EditOutcome> {
  let config: RawDocument | undefined;
  const attempt = async (from: ConfigBase): Promise<EditOutcome | "conflict"> => {
    const changed = edit.change(from.config);
    if (changed === from.config) return { kind: "changed_elsewhere", current: from };
    config = changed;
    const answer = await client.apply({ config, expectedRevision: from.revision });
    if (answer.ok) return { kind: "saved", revision: answer.value.revision, config };
    if (answer.error.code === "revision_conflict") return "conflict";
    const kind = isUnanswered(answer.error) ? "unanswered" : "refused";
    return { kind, error: answer.error, config, base: from };
  };
  const first = await attempt(base);
  if (first !== "conflict") return first;
  const read = await client.config();
  // The save itself was answered: nothing was applied.
  if (!read.ok) return { kind: "refused", error: read.error, config, base };
  const current: ConfigBase = { revision: read.value.revision, config: read.value.config };
  const untouched = edit.paths?.every((path) =>
    "value" in path
      ? !isOther(path, base.config, current.config)
      : sameValue(valueAt(base.config, path), valueAt(current.config, path)),
  );
  if (untouched !== true) return { kind: "changed_elsewhere", current };
  const second = await attempt(current);
  return second === "conflict" ? { kind: "changed_elsewhere", current } : second;
}

// ---- the room setup form ------------------------------------------------------------------------

export type SetupSensor = Readonly<{ ref: string; weight: number }>;
export type SetupContact = Readonly<{ ref: string; role: ContactRole }>;

/**
 * A room entry (`rooms.<roomId>`) as its form edits it. Typed values are text, as typed: an empty
 * limit pair is no limits, an empty longest override the house's, an empty heat network the house
 * default, an empty preset the house's preset.
 */
export type RoomForm = Readonly<{
  sensors: readonly SetupSensor[];
  contacts: readonly SetupContact[];
  minC: string;
  maxC: string;
  /** Whole hours. */
  overrideMaxH: string;
  houseModes: RoomHouseModes;
  heatNetwork: string;
  heatRequest: "count" | "ignore";
  presets: Readonly<Record<PresetName, string>>;
}>;

/** A part of the form that a refusal can name. */
export type SetupField =
  | "sensors"
  | "contacts"
  | "limits"
  | "longest"
  | "house_modes"
  | "heat_network"
  | "heat_request"
  | "presets";

/** Each field's config key in the room entry. */
const FIELD_KEYS: Readonly<Record<SetupField, string>> = {
  sensors: "sensors",
  contacts: "contacts",
  limits: "limits",
  longest: "override_max_h",
  house_modes: "house_modes",
  heat_network: "heat_network",
  heat_request: "heat_request",
  presets: "presets",
};

const FIELDS = Object.keys(FIELD_KEYS) as readonly SetupField[];

function entryOf(config: RawDocument, roomId: string): RawDocument {
  const entry = valueAt(config, ["rooms", roomId]);
  return isRecord(entry) ? entry : {};
}

/** A number or a text of the document as a field shows it; empty for anything else. */
export function text(value: unknown): string {
  return typeof value === "number" || typeof value === "string" ? String(value) : "";
}

export function listOf(value: unknown): readonly RawDocument[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** The form of the room's entry in `config`; a room without an entry has the defaults. */
export function roomForm(config: RawDocument, roomId: string): RoomForm {
  const entry = entryOf(config, roomId);
  const limits = isRecord(entry.limits) ? entry.limits : {};
  const presets = isRecord(entry.presets) ? entry.presets : {};
  return {
    sensors: listOf(entry.sensors).map((sensor) => ({
      ref: text(sensor.ref),
      weight: typeof sensor.weight === "number" ? sensor.weight : 1,
    })),
    contacts: listOf(entry.contacts).map((contact) => ({
      ref: text(contact.ref),
      role: contact.role === "inner_door" ? "inner_door" : "window",
    })),
    minC: text(limits.min_c),
    maxC: text(limits.max_c),
    overrideMaxH: text(entry.override_max_h),
    houseModes: entry.house_modes === "ignore" ? "ignore" : "follow",
    heatNetwork: text(entry.heat_network),
    heatRequest: entry.heat_request === "ignore" ? "ignore" : "count",
    presets: {
      comfort: text(presets.comfort),
      eco: text(presets.eco),
      frost: text(presets.frost),
      boost: text(presets.boost),
    },
  };
}

/** What a room entry inherits or picks from: the house's settings and heat networks. */
export type HouseValues = Readonly<{
  /** The house's longest override in whole hours; empty: none. */
  overrideMaxH: string;
  /** The house presets the config sets; empty: the built-in value. */
  presets: Readonly<Record<PresetName, string>>;
  networks: readonly Readonly<{ id: string; name: string }>[];
}>;

export function houseValues(config: RawDocument): HouseValues {
  const presets = isRecord(config.presets) ? config.presets : {};
  return {
    overrideMaxH: text(valueAt(config, ["settings", "override_max_h"])),
    presets: {
      comfort: text(presets.comfort),
      eco: text(presets.eco),
      frost: text(presets.frost),
      boost: text(presets.boost),
    },
    networks: listOf(config.heat_networks).map((network) => ({
      id: text(network.id),
      name: text(network.name),
    })),
  };
}

/** A typed number, a comma taken for the decimal point; text that is no number stays text. */
export function typed(value: string): number | string {
  const trimmed = value.trim().replace(",", ".");
  const number = Number(trimmed);
  return trimmed !== "" && Number.isFinite(number) ? number : value;
}

/** The field's raw value; undefined: the key is left out. */
function rawField(form: RoomForm, field: SetupField): unknown {
  switch (field) {
    case "sensors":
      return form.sensors.length === 0 ? undefined : form.sensors;
    case "contacts":
      return form.contacts.length === 0 ? undefined : form.contacts;
    case "limits":
      return form.minC.trim() === "" && form.maxC.trim() === ""
        ? undefined
        : { min_c: typed(form.minC), max_c: typed(form.maxC) };
    case "longest":
      return form.overrideMaxH.trim() === "" ? undefined : typed(form.overrideMaxH);
    case "house_modes":
      return form.houseModes;
    case "heat_network":
      return form.heatNetwork === "" ? undefined : form.heatNetwork;
    case "heat_request":
      return form.heatRequest;
    case "presets": {
      const set = PRESET_NAMES.filter((name) => form.presets[name].trim() !== "");
      return set.length === 0
        ? undefined
        : Object.fromEntries(set.map((name) => [name, typed(form.presets[name])]));
    }
  }
}

/** The fields whose values differ between two forms. */
export function changedFields(from: RoomForm, to: RoomForm): readonly SetupField[] {
  return FIELDS.filter((field) => !sameValue(rawField(from, field), rawField(to, field)));
}

/** `form` with one field as `theirs` has it, or only the named presets of it. */
export function takeField(
  form: RoomForm,
  theirs: RoomForm,
  field: SetupField,
  presets: readonly PresetName[] = [],
): RoomForm {
  switch (field) {
    case "sensors":
      return { ...form, sensors: theirs.sensors };
    case "contacts":
      return { ...form, contacts: theirs.contacts };
    case "limits":
      return { ...form, minC: theirs.minC, maxC: theirs.maxC };
    case "longest":
      return { ...form, overrideMaxH: theirs.overrideMaxH };
    case "house_modes":
      return { ...form, houseModes: theirs.houseModes };
    case "heat_network":
      return { ...form, heatNetwork: theirs.heatNetwork };
    case "heat_request":
      return { ...form, heatRequest: theirs.heatRequest };
    case "presets":
      return {
        ...form,
        presets:
          presets.length === 0
            ? theirs.presets
            : presets.reduce(
                (now, name) => ({ ...now, [name]: theirs.presets[name] }),
                form.presets,
              ),
      };
  }
}

/** Own presets are compared one by one, any other field as a whole. */
export const fieldParts = (field: SetupField): readonly PresetName[] =>
  field === "presets" ? PRESET_NAMES : [];

/** What the form holds for one preset (undefined: the house's), or for a field as a whole. */
export const partValue = (
  form: RoomForm,
  field: SetupField,
  preset: PresetName | undefined,
): unknown => {
  if (preset === undefined) return rawField(form, field);
  const text = form.presets[preset];
  return text.trim() === "" ? undefined : typed(text);
};

/** The house's values that the room follows in `to` and did not in `from`. */
function newlyFollowed(from: RoomForm, to: RoomForm): readonly Followed[] {
  const cleared = (before: string, after: string): boolean =>
    before.trim() !== "" && after.trim() === "";
  return [
    ...PRESET_NAMES.filter((name) => cleared(from.presets[name], to.presets[name])).map((name) =>
      houseValue(`panel.preset.${name}`, ["presets", name]),
    ),
    ...(cleared(from.overrideMaxH, to.overrideMaxH)
      ? // Without one the form shows that there is no limit.
        [houseValue("panel.setup.longest", ["settings", "override_max_h"], "shown_as_none")]
      : []),
  ];
}

/**
 * The edit that makes `to` from `from` in the room's entry: it sets only the fields that differ,
 * so a reapply on a fresh document keeps everyone else's values, and names besides them only the
 * house's values that the room comes to follow.
 */
export function roomEdit(roomId: string, from: RoomForm, to: RoomForm): ConfigEdit {
  const fields = changedFields(from, to);
  return {
    paths: [
      ...fields.map((field) => ["rooms", roomId, FIELD_KEYS[field]]),
      ...newlyFollowed(from, to),
    ],
    change(raw) {
      const rooms = isRecord(raw.rooms) ? raw.rooms : {};
      const keys = new Set(fields.map((field) => FIELD_KEYS[field]));
      const kept = Object.entries(entryOf(raw, roomId)).filter(([key]) => !keys.has(key));
      const set = fields.flatMap((field) => {
        const value = rawField(to, field);
        return value === undefined ? [] : [[FIELD_KEYS[field], value] as const];
      });
      return { ...raw, rooms: { ...rooms, [roomId]: Object.fromEntries([...kept, ...set]) } };
    },
  };
}

/** Where a refusal shows: texts beside the fields its issues name, the rest under the form. */
export type PlacedRefusal<Field = SetupField> = Readonly<{
  fields: ReadonlyMap<Field, readonly string[]>;
  general: readonly string[];
}>;

/**
 * Places a refusal's text under the form and each of its config issues where `place` says: beside a
 * field, or under the form after a label. An issue shows as `code — message`, or as `say` has it.
 * The refusal's text introduces what follows it, so it goes when every issue is beside a field.
 */
export function placeIssues<Field>(
  error: ApiError,
  t: Translate,
  place: (path: string) => Readonly<{ field: Field }> | Readonly<{ label: string }>,
  say: (path: string, code: string) => string | undefined = () => undefined,
): PlacedRefusal<Field> {
  const fields = new Map<Field, readonly string[]>();
  const general = [errorText(error, t)];
  for (const issue of listOf(error.data.issues)) {
    const [path, code] = [text(issue.path), text(issue.code)];
    const line = say(path, code) ?? `${code} — ${text(issue.message)}`;
    const placed = place(path);
    if ("field" in placed) fields.set(placed.field, [...(fields.get(placed.field) ?? []), line]);
    else general.push(`${placed.label}: ${line}`);
  }
  return { fields, general: fields.size > 0 && general.length === 1 ? [] : general };
}

/** The field of the room's entry that an issue path names. */
function fieldOfPath(roomId: string, path: string): SetupField | undefined {
  for (const prefix of [`rooms.${roomId}.`, `rooms/${roomId}/`]) {
    if (!path.startsWith(prefix)) continue;
    const key = /^[a-z_]+/.exec(path.slice(prefix.length))?.[0];
    return FIELDS.find((field) => FIELD_KEYS[field] === key);
  }
  return undefined;
}

/**
 * Places a refusal of the room's form: `limits_outside_valves` beside the limits, each config
 * issue in the room's entry beside its field, anything else under the form.
 */
export function placeRefusal(roomId: string, error: ApiError, t: Translate): PlacedRefusal {
  if (error.code === "limits_outside_valves") {
    return { fields: new Map([["limits", [errorText(error, t)]]]), general: [] };
  }
  return placeIssues(error, t, (path) => {
    const field = fieldOfPath(roomId, path);
    return field === undefined ? { label: path } : { field };
  });
}

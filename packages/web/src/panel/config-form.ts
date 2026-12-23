import type { ApiError, ContactRole, PresetName, RoomHouseModes } from "@heatmaster/core";
import type { ApiClient } from "../api.ts";
import type { Translate } from "../i18n.ts";
import { errorText } from "../render.ts";

/** A raw config document, as `ConfigView.config` holds it. */
export type RawDocument = Readonly<Record<string, unknown>>;

/** The config a form was opened with: what it changes and the revision it expects. */
export type ConfigBase = Readonly<{ revision: number; config: RawDocument }>;

/**
 * A form's change: the paths of the values it sets or showed (each a list of keys from the
 * document's root, where an item of a list goes by its `id`) and how it makes them in a document.
 * A document in which the change cannot be made, as what it changes is gone, is returned as it is:
 * the same object.
 */
export type ConfigEdit = Readonly<{
  paths: readonly (readonly string[])[];
  change(raw: RawDocument): RawDocument;
}>;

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

/** What two people made of a field that both changed since the same base. */
export type Merged<Form, Part> = Readonly<{
  /** The first one's form with what only the other changed. */
  form: Form;
  /**
   * The parts both changed to different values, which are the first one's in `form`: the field as a
   * whole when it has no parts (empty), nothing to ask (undefined).
   */
  asked: readonly Part[] | undefined;
}>;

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
function valueAt(raw: RawDocument, path: readonly string[]): unknown {
  let current: unknown = raw;
  for (const key of path) {
    if (Array.isArray(current)) current = listOf(current).find((item) => item.id === key);
    else if (isRecord(current)) current = current[key];
    else return undefined;
  }
  return current;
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
  edit: ConfigEdit,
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
  const untouched = edit.paths.every((path) =>
    sameValue(valueAt(base.config, path), valueAt(current.config, path)),
  );
  if (!untouched) return { kind: "changed_elsewhere", current };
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

function text(value: unknown): string {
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

/** Two people's changes of one field: own presets one by one, any other field as a whole. */
export function mergeField(
  from: RoomForm,
  mine: RoomForm,
  theirs: RoomForm,
  field: SetupField,
): Merged<RoomForm, PresetName> {
  if (field !== "presets") return { form: mine, asked: [] };
  const same = (a: RoomForm, b: RoomForm, name: PresetName): boolean =>
    sameValue(typed(a.presets[name]), typed(b.presets[name]));
  const apart = PRESET_NAMES.filter((name) => !same(mine, theirs, name));
  const taken = apart.filter((name) => same(from, mine, name));
  const asked = apart.filter((name) => !same(from, mine, name) && !same(from, theirs, name));
  return {
    form: taken.length === 0 ? mine : takeField(mine, theirs, field, taken),
    asked: asked.length === 0 ? undefined : asked,
  };
}

/**
 * The edit that makes `to` from `from` in the room's entry: it names and sets only the fields
 * that differ, so a reapply on a fresh document keeps everyone else's values.
 */
export function roomEdit(roomId: string, from: RoomForm, to: RoomForm): ConfigEdit {
  const fields = changedFields(from, to);
  return {
    paths: fields.map((field) => ["rooms", roomId, FIELD_KEYS[field]]),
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
 * Places a refusal's text under the form and each of its config issues (`code — message`) where
 * `place` says: beside a field, or under the form after a label.
 */
export function placeIssues<Field>(
  error: ApiError,
  t: Translate,
  place: (path: string) => Readonly<{ field: Field }> | Readonly<{ label: string }>,
): PlacedRefusal<Field> {
  const fields = new Map<Field, readonly string[]>();
  const general = [errorText(error, t)];
  for (const issue of listOf(error.data.issues)) {
    const line = `${text(issue.code)} — ${text(issue.message)}`;
    const placed = place(text(issue.path));
    if ("field" in placed) fields.set(placed.field, [...(fields.get(placed.field) ?? []), line]);
    else general.push(`${placed.label}: ${line}`);
  }
  return { fields, general };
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

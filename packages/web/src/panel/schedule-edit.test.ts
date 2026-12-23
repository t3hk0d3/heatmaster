import type { ApplyRequest, RawSchedule, RawWeekBlock } from "@heatmaster/core";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import { apiError, configView, fail, fakeClient, ok, planView } from "../../test/builders.ts";
import { saveEdit } from "./config-form.ts";
import type { ConfigEdit, RawDocument } from "./config-form.ts";
import {
  assignEdit,
  createEdit,
  defaultEdit,
  deleteEdit,
  duplicateEdit,
  entriesOn,
  placeScheduleRefusal,
  renameEdit,
  roomSchedule,
  scheduleEdit,
  scheduleFields,
  mergeScheduleField,
} from "./schedule-edit.ts";
import { scheduleForm } from "./schedule-form.ts";
import type { ScheduleForm } from "./schedule-form.ts";
import { weekOf, weekToRaw } from "./week.ts";

const en = DICTIONARIES.en;
const t = translator("en");

const WEEK: readonly RawWeekBlock[] = [
  { days: "all", temperature: { "00:00": "eco", "07:00": "comfort" } },
];
const WARM: readonly RawWeekBlock[] = [{ days: "all", temperature: { "00:00": "comfort" } }];

const schedule = (id: string, over: Partial<RawSchedule> = {}): RawSchedule => ({
  id,
  name: id.toUpperCase(),
  week: WEEK,
  ...over,
});

/** `home` is the default; `work` is the one most tests edit. */
const config = (work: Partial<RawSchedule> = {}, over: RawDocument = {}): RawDocument => ({
  settings: { language: "en" },
  schedules: [schedule("home"), schedule("work", work)],
  default_schedule: "home",
  rooms: { hall: { schedule: "work", heat_request: "count" }, attic: { schedule: "home" } },
  ...over,
});

const list = (raw: RawDocument) => raw.schedules as readonly RawSchedule[];
const rooms = (raw: RawDocument) => raw.rooms;
function byId(raw: RawDocument, id = "work"): RawSchedule {
  const found = list(raw).find((item) => item.id === id);
  if (found === undefined) throw new Error(`no schedule ${id}`);
  return found;
}

/** The edit that a change of the form of `work` in `raw` makes. */
function editOf(raw: RawDocument, change: (form: ScheduleForm) => ScheduleForm): ConfigEdit {
  const from = scheduleForm(byId(raw));
  return scheduleEdit("work", from, change(from));
}

/** Saves `edit`, made on `before`, after someone else saved `after`. */
async function saveOver(before: RawDocument, after: RawDocument, edit: ConfigEdit) {
  const apply = vi.fn<ApiClient["apply"]>((request) =>
    Promise.resolve(
      request.expectedRevision === 4 ? ok(planView({ revision: 5 })) : fail("revision_conflict"),
    ),
  );
  const client = fakeClient({
    apply,
    config: vi.fn(() => Promise.resolve(ok(configView({ revision: 4, config: after })))),
  });
  const outcome = await saveEdit(client, { revision: 3, config: before }, edit);
  const sent = apply.mock.calls.map(([request]: [ApplyRequest]) => request.config);
  return { outcome, sent };
}

const PLAIN_AWAY = { preset: undefined, text: "" } as const;

const winterWeek = (form: ScheduleForm): ScheduleForm => ({
  ...form,
  seasons: { ...form.seasons, winter: { kind: "week", week: weekOf(WARM) } },
});

describe("schedule-edit", () => {
  describe("scheduleEdit", () => {
    describe("With only the Winter week changed", () => {
      it("names and writes seasons.winter only", () => {
        const raw = config({ seasons: { winter: WEEK, summer: "default" }, child_lock: "always" });
        const edit = editOf(raw, winterWeek);
        expect(edit.paths).toEqual([
          ["schedules", "work", "id"],
          ["schedules", "work", "seasons", "winter"],
        ]);
        expect(edit.change(raw)).toEqual(
          config({ seasons: { winter: WARM, summer: "default" }, child_lock: "always" }),
        );
      });
    });
    describe("With the default week changed", () => {
      it("names and writes week only", () => {
        const raw = config();
        const edit = editOf(raw, (form) => ({ ...form, week: weekOf(WARM) }));
        expect(edit.paths).toEqual([
          ["schedules", "work", "id"],
          ["schedules", "work", "week"],
        ]);
        expect(edit.change(raw)).toEqual(config({ week: WARM }));
      });
    });
    describe("With Summer put back to off where the document had no key", () => {
      it("changes nothing", () => {
        const from = scheduleForm(byId(config()));
        const summer = { kind: "off", week: weekOf(WARM) } as const;
        const to = { ...from, seasons: { ...from.seasons, summer } };
        expect(scheduleFields(from, to)).toEqual([]);
        expect(scheduleEdit("work", from, to).change(config())).toEqual(config());
      });
    });
    describe("With the last own season week put back to the default", () => {
      it("removes the seasons key, as the server writes it", () => {
        const raw = config({ seasons: { winter: WARM } });
        const edit = editOf(raw, (form) => ({
          ...form,
          seasons: { ...form.seasons, winter: { ...form.seasons.winter, kind: "default" } },
        }));
        expect(edit.change(raw)).toEqual(config());
      });
    });
    describe("With the child lock set to the house value", () => {
      it("removes the key", () => {
        const raw = config({ child_lock: "always" });
        const edit = editOf(raw, (form) => ({ ...form, childLock: "house" }));
        expect(edit.change(raw)).toEqual(config());
      });
    });
    describe("With Away set to 16.5 where the document had no house modes", () => {
      it("writes house_modes.away only", () => {
        const raw = config();
        const edit = editOf(raw, (form) => ({
          ...form,
          houseModes: {
            ...form.houseModes,
            away: { kind: "celsius", preset: undefined, text: "16,5" },
          },
        }));
        expect(edit.paths.at(-1)).toEqual(["schedules", "work", "house_modes", "away"]);
        expect(edit.change(raw)).toEqual(config({ house_modes: { away: 16.5 } }));
      });
    });
    describe("With Away put back to follow", () => {
      it("removes the key", () => {
        const raw = config({ house_modes: { away: "eco", vacation: "ignore" } });
        const edit = editOf(raw, (form) => ({
          ...form,
          houseModes: { ...form.houseModes, away: { kind: "follow", ...PLAIN_AWAY } },
        }));
        expect(edit.change(raw)).toEqual(config({ house_modes: { vacation: "ignore" } }));
      });
    });
    describe("With a document that no longer holds the schedule", () => {
      it("changes nothing", () => {
        const gone = { schedules: [schedule("home")] };
        expect(editOf(config(), winterWeek).change(gone)).toBe(gone);
      });
    });
  });

  describe("createEdit", () => {
    describe("With no schedule in the document", () => {
      it("adds it and sets default_schedule", () => {
        const edit = createEdit("guests", "Guests", weekOf(WEEK), true);
        expect(edit.paths).toEqual([["schedules", "guests", "id"], ["default_schedule"]]);
        expect(edit.change({ rooms: {} })).toEqual({
          rooms: {},
          schedules: [{ id: "guests", name: "Guests", week: WEEK }],
          default_schedule: "guests",
        });
      });
    });
    describe("With other schedules in the document", () => {
      it("adds it last and leaves default_schedule and the others alone", () => {
        const raw = config();
        const edit = createEdit("guests", "Guests", weekOf(WEEK), false);
        expect(edit.paths).toEqual([["schedules", "guests", "id"]]);
        expect(edit.change(raw)).toEqual({
          ...raw,
          schedules: [...list(raw), { id: "guests", name: "Guests", week: WEEK }],
        });
      });
    });
    describe("With the same id created elsewhere meanwhile", () => {
      it("ends as changed_elsewhere", async () => {
        const after = config({}, { schedules: [...list(config()), schedule("guests")] });
        const edit = createEdit("guests", "Guests", weekOf(WEEK), false);
        const { outcome, sent } = await saveOver(config(), after, edit);
        expect(outcome.kind).toBe("changed_elsewhere");
        expect(sent).toHaveLength(1);
      });
    });
  });

  describe("duplicateEdit", () => {
    describe("With a source that has season weeks, house modes and a child lock", () => {
      it("copies them under the new id and name and changes no room", () => {
        const rest = {
          seasons: { winter: WARM },
          house_modes: { away: "ignore" },
          child_lock: "always",
        } as const;
        const raw = config(rest);
        const edit = duplicateEdit("work", "work-b", "Work 2");
        expect(edit.paths).toEqual([
          ["schedules", "work", "id"],
          ["schedules", "work-b", "id"],
        ]);
        expect(edit.change(raw)).toEqual({
          ...raw,
          schedules: [...list(raw), { id: "work-b", name: "Work 2", week: WEEK, ...rest }],
        });
      });
    });
    describe("With the source deleted elsewhere", () => {
      it("ends as changed_elsewhere", async () => {
        const after = config({}, { schedules: [schedule("home")] });
        const { outcome } = await saveOver(
          config(),
          after,
          duplicateEdit("work", "work-b", "Work 2"),
        );
        expect(outcome.kind).toBe("changed_elsewhere");
      });
    });
  });

  describe("renameEdit", () => {
    it("changes the name only", () => {
      expect(renameEdit("work", "Office").change(config())).toEqual(config({ name: "Office" }));
    });
    describe("With the schedule renamed elsewhere", () => {
      it("ends as changed_elsewhere", async () => {
        const { outcome } = await saveOver(
          config(),
          config({ name: "Study" }),
          renameEdit("work", "Office"),
        );
        expect(outcome.kind).toBe("changed_elsewhere");
      });
    });
  });

  describe("defaultEdit", () => {
    it("sets default_schedule and changes no room's entry", () => {
      const edit = defaultEdit("work", ["hall", "attic", "bath"]);
      expect(edit.paths).toEqual([
        ["schedules", "work", "id"],
        ["default_schedule"],
        ["rooms", "hall", "schedule"],
        ["rooms", "attic", "schedule"],
        ["rooms", "bath", "schedule"],
      ]);
      expect(edit.change(config())).toEqual(config({}, { default_schedule: "work" }));
    });
    describe("With another room put on the default elsewhere", () => {
      it("ends as changed_elsewhere, so no unnamed room moves", async () => {
        const after = config({}, { rooms: { hall: { schedule: "work" }, attic: {} } });
        const { outcome, sent } = await saveOver(
          config(),
          after,
          defaultEdit("work", ["hall", "attic"]),
        );
        expect(outcome.kind).toBe("changed_elsewhere");
        expect(sent).toHaveLength(1);
      });
    });
  });

  describe("assignEdit", () => {
    describe("With a room moved to the default schedule", () => {
      it("removes the room's schedule key and keeps its other keys", () => {
        const edit = assignEdit("home", { hall: true });
        expect(edit.paths).toEqual([
          ["schedules", "home", "id"],
          ["default_schedule"],
          ["rooms", "hall", "schedule"],
        ]);
        expect(rooms(edit.change(config()))).toEqual({
          hall: { heat_request: "count" },
          attic: { schedule: "home" },
        });
      });
    });
    describe("With a room taken off the schedule", () => {
      it("puts it on the default", () => {
        expect(rooms(assignEdit("work", { hall: false }).change(config()))).toEqual({
          hall: { heat_request: "count" },
          attic: { schedule: "home" },
        });
      });
      it("leaves a room that is on another schedule there", () => {
        expect(assignEdit("work", { attic: false }).change(config())).toEqual(config());
      });
    });
    describe("With a room that has no entry", () => {
      it("writes an entry with the schedule only", () => {
        expect(rooms(assignEdit("work", { bath: true }).change(config()))).toMatchObject({
          bath: { schedule: "work" },
        });
      });
      it("writes none for the default schedule", () => {
        expect(assignEdit("home", { bath: true }).change(config())).toEqual(config());
      });
    });
    describe("With the default schedule changed elsewhere", () => {
      it("ends as changed_elsewhere", async () => {
        const { outcome } = await saveOver(
          config(),
          config({}, { default_schedule: "work" }),
          assignEdit("work", { attic: true }),
        );
        expect(outcome.kind).toBe("changed_elsewhere");
      });
    });
  });

  describe("deleteEdit", () => {
    it("removes only that schedule", () => {
      const edit = deleteEdit("work");
      expect(edit.paths).toEqual([["schedules", "work", "id"]]);
      expect(edit.change(config())).toEqual(config({}, { schedules: [schedule("home")] }));
    });
  });

  describe("roomSchedule", () => {
    it("gives the room's own schedule, and the default for a room without one", () => {
      expect(roomSchedule(config(), "hall")).toBe("work");
      expect(roomSchedule(config(), "cellar")).toBe("home");
      expect(roomSchedule({}, "cellar")).toBeUndefined();
    });
  });

  describe("entriesOn", () => {
    it("gives the room entries that name the schedule themselves", () => {
      expect(entriesOn(config(), "home")).toEqual(["attic"]);
      expect(entriesOn(config(), "old")).toEqual([]);
      expect(entriesOn({}, "home")).toEqual([]);
    });
  });

  describe("mergeScheduleField", () => {
    const from = scheduleForm(schedule("work"));
    const eco: RawWeekBlock["temperature"] = { "00:00": "eco" };
    const plain = WEEK[0]?.temperature ?? {};
    const inWinter = (...blocks: readonly RawWeekBlock[]): ScheduleForm => ({
      ...from,
      seasons: { ...from.seasons, winter: { kind: "week", week: weekOf(blocks) } },
    });

    describe("With a week of its own given to a season by both", () => {
      const mine = inWinter(
        { days: "weekdays", temperature: plain },
        { days: "weekend", temperature: eco },
      );
      it("has the days each made differ from the default week, and asks nothing", () => {
        const theirs = inWinter(
          { days: "weekdays", temperature: eco },
          { days: "weekend", temperature: plain },
        );
        const { form, asked } = mergeScheduleField(from, mine, theirs, "winter");
        expect(asked).toBeUndefined();
        expect(weekToRaw(form.seasons.winter.week ?? [])).toEqual([
          { days: "all", temperature: eco },
        ]);
      });
    });

    describe("With the season turned off by one and given a week by the other", () => {
      it("asks about the season as a whole", () => {
        const mine = inWinter({ days: "all", temperature: eco });
        const theirs = {
          ...from,
          seasons: { ...from.seasons, winter: { kind: "off", week: undefined } },
        } as const;
        expect(mergeScheduleField(from, mine, theirs, "winter")).toEqual({ form: mine, asked: [] });
      });
    });
  });

  describe("placeScheduleRefusal", () => {
    const issue = (path: string) => ({ path, code: "bad", message: "is bad" });
    const refusal = (...paths: readonly string[]) =>
      apiError("config_invalid", { issues: paths.map(issue) });
    describe("With an issue at the sent document's index of this schedule", () => {
      it.each([
        ["schedules[1].week[0].temperature.07:00", "week"],
        ["schedules[1].week", "week"],
        ["schedules[1].seasons.autumn_spring[1].days", "autumn_spring"],
        ["schedules[1].seasons.winter", "winter"],
        ["schedules[1].house_modes.away", "away"],
        ["schedules[1].child_lock", "child_lock"],
        ["schedules[1].name", "name"],
      ] as const)("places it beside the week, season or setting it names: %s", (path, field) => {
        const placed = placeScheduleRefusal("work", config(), refusal(path), t);
        expect([...placed.fields]).toEqual([[field, ["bad — is bad"]]]);
        expect(placed.general).toEqual([en["error.config_invalid"]]);
      });
      it("shows one that names no field in general", () => {
        const placed = placeScheduleRefusal("work", config(), refusal("schedules[1].id"), t);
        expect(placed.fields.size).toBe(0);
        expect(placed.general.at(-1)).toBe("WORK: id: bad — is bad");
      });
    });
    describe("With an issue at another schedule", () => {
      it("shows it in general, with the other schedule's name", () => {
        const error = refusal("schedules[0].week[0].days");
        const placed = placeScheduleRefusal("work", config(), error, t);
        expect(placed.fields.size).toBe(0);
        expect(placed.general).toEqual([
          en["error.config_invalid"],
          "HOME: week[0].days: bad — is bad",
        ]);
      });
    });
    describe("With an issue elsewhere, or no document that was sent", () => {
      it("shows its path in general", () => {
        const error = refusal("default_schedule", "schedules[1].week");
        const placed = placeScheduleRefusal("work", undefined, error, t);
        expect(placed.fields.size).toBe(0);
        expect(placed.general.slice(1)).toEqual([
          "default_schedule: bad — is bad",
          "schedules[1].week: bad — is bad",
        ]);
      });
    });
  });
});

import { fc, test as fcTest } from "@fast-check/vitest";
import type { PresetName, RawWeekBlock, StateView, Weekday } from "@heatmaster/core";
import { LitElement } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import {
  apiError,
  configView,
  fail,
  fakeClient,
  ok,
  planView,
  stateView,
} from "../../test/builders.ts";
import { settled } from "../../test/dom.ts";
import { translator } from "../i18n.ts";
import type { Translate } from "../i18n.ts";
import { ConfigDraft } from "./config-draft.ts";
import type { DraftOwner } from "./config-draft.ts";
import {
  changedFields,
  fieldParts,
  partValue,
  roomEdit,
  roomForm,
  saveEdit,
  takeField,
} from "./config-form.ts";
import type { RawDocument, RoomForm, SetupField } from "./config-form.ts";
import type { Extent, SaveOutcome } from "./draft-outcome.ts";
import type { PanelEvents } from "./panel-events.ts";
import {
  scheduleEdit,
  scheduleFields,
  scheduleIn,
  schedulePartValue,
  scheduleParts,
  takeScheduleField,
} from "./schedule-edit.ts";
import type { ScheduleField } from "./schedule-edit.ts";
import { sameForm, scheduleForm } from "./schedule-form.ts";
import type { ScheduleForm, SeasonForm } from "./schedule-form.ts";
import { roomSetupKey } from "./store.ts";
import { splitDays, weekOf, weekToRaw } from "./week.ts";

/** An element that only holds a form, as `hm-room-setup` and the schedule page do. */
class DraftHost extends LitElement {
  static override properties = {
    state: { attribute: false },
    invalid: { attribute: false },
    typing: { attribute: false },
  };
  declare state: StateView | undefined;
  declare invalid: boolean;
  declare typing: boolean;

  constructor() {
    super();
    this.state = undefined;
    this.invalid = false;
    this.typing = false;
  }
}
customElements.define("test-draft-host", DraftHost);

/** Ends what the last mounted form's reports are listened to with. */
let listening = new AbortController();
function unmount(): void {
  listening.abort();
  listening = new AbortController();
  document.body.replaceChildren();
}
afterEach(unmount);

/** A server that holds one configuration and refuses a save made on an older revision. */
function configServer(config: RawDocument) {
  const held: {
    revision: number;
    config: RawDocument;
    refusal: string | undefined;
    /** The answers to saves are lost: after they were applied, or with the saves themselves. */
    lost: "answer" | "save" | undefined;
    /** The config cannot be read. */
    unread: boolean;
  } = { revision: 3, config, refusal: undefined, lost: undefined, unread: false };
  const client = fakeClient({
    config: vi.fn(() =>
      Promise.resolve(
        held.unread
          ? fail("network")
          : ok(configView({ revision: held.revision, config: held.config })),
      ),
    ),
    apply: vi.fn<ApiClient["apply"]>((request) => {
      if (held.lost === "save") return Promise.resolve(fail("network"));
      if (held.refusal !== undefined) return Promise.resolve(fail(held.refusal));
      if (request.expectedRevision !== held.revision) {
        return Promise.resolve(fail("revision_conflict"));
      }
      held.config = request.config ?? {};
      held.revision += 1;
      return Promise.resolve(
        held.lost === "answer" ? fail("http_502") : ok(planView({ revision: held.revision })),
      );
    }),
  });
  return {
    held,
    client,
    /** Another admin saves `next`. */
    elsewhere(next: RawDocument): void {
      held.config = next;
      held.revision += 1;
    },
  };
}

type Parts<Form, Field, Part> = Pick<
  DraftOwner<Form, Field, Part>,
  "missing" | "read" | "edit" | "same" | "changed" | "take" | "split" | "value"
>;

/** Mounts a form for the thing `id` and waits until it has read the configuration. */
async function mount<Form, Field, Part>(
  id: string,
  config: RawDocument,
  parts: Parts<Form, Field, Part>,
  server = configServer(config),
) {
  const host = document.createElement("test-draft-host") as DraftHost;
  const thing = { id };
  const form = new ConfigDraft<Form, Field, Part>(host, {
    ...parts,
    id: () => thing.id,
    admin: () => true,
    state: () => host.state,
    error: () => undefined,
    invalid: () => host.invalid,
    typing: () => host.typing,
    key: roomSetupKey,
  });
  const reports: PanelEvents["hm-draft-changed"][] = [];
  document.body.addEventListener(
    "hm-draft-changed",
    (event) => {
      reports.push(event.detail);
    },
    { signal: listening.signal },
  );
  host.addEventListener("hm-load-config", (event) => {
    void server.client.config().then(event.detail.done);
  });
  host.addEventListener("hm-save-config", (event) => {
    const { base, edit, done } = event.detail;
    void saveEdit(server.client, base, edit).then(done);
  });
  host.state = stateView({ revision: 3 });
  document.body.append(host);
  await settled(host);
  return {
    server,
    host,
    form,
    reports,
    thing,
    push: async (revision: number) => {
      host.state = stateView({ revision });
      await settled(host);
    },
    edit: async (change: (now: Form) => Form, typing = false) => {
      if (form.form === undefined) throw new Error("the form is not read yet");
      form.edit(change(form.form), typing);
      await settled(host);
    },
    save: async () => {
      form.save();
      await settled(host);
    },
  };
}

const CONFIG = {
  rooms: {
    living: {
      sensors: [{ ref: "ha:sensor.sofa", weight: 1 }],
      limits: { min_c: 16, max_c: 22 },
      house_modes: "follow",
    },
  },
};

/** CONFIG with other values in the room's entry. */
const living = (over: Readonly<Record<string, unknown>>): RawDocument => ({
  rooms: { living: { ...CONFIG.rooms.living, ...over } },
});

const ROOM: Parts<RoomForm, SetupField, PresetName> = {
  missing: (config) => config.rooms === undefined,
  read: roomForm,
  edit: roomEdit,
  same: (a, b) => changedFields(a, b).length === 0,
  changed: changedFields,
  take: takeField,
  split: fieldParts,
  value: partValue,
};

const mountRoom = () => mount("living", CONFIG, ROOM);

const WORK = {
  id: "work",
  name: "Work",
  week: [{ days: "all", temperature: { "00:00": "eco", "07:00": "comfort" } }],
};
const schedules = (...items: readonly RawDocument[]): RawDocument => ({ schedules: items });

const SCHEDULE: Parts<ScheduleForm, ScheduleField, Weekday> = {
  missing: (config, id) => scheduleIn(config, id) === undefined,
  read: (config, id) => {
    const document = scheduleIn(config, id);
    if (document === undefined) throw new Error(`no schedule ${id}`);
    return scheduleForm(document);
  },
  edit: scheduleEdit,
  same: sameForm,
  changed: scheduleFields,
  take: takeScheduleField,
  split: scheduleParts,
  value: schedulePartValue,
};

const mountSchedule = () => mount("work", schedules(WORK), SCHEDULE);

const winter =
  (season: SeasonForm) =>
  (form: ScheduleForm): ScheduleForm => ({
    ...form,
    seasons: { ...form.seasons, winter: season },
  });

const maxC = (value: string) => (form: RoomForm) => ({ ...form, maxC: value });
const ignoreHouse = (form: RoomForm): RoomForm => ({ ...form, houseModes: "ignore" });

/** WORK with other plans on some days: one plan for the weekdays, one for each weekend day. */
const PLANS = { early: "05:00", usual: "07:00", late: "09:00" } as const;
type Plan = keyof typeof PLANS;
const plan = (name: Plan) => ({ "00:00": "eco", [PLANS[name]]: "comfort" });
const weekWith = (weekdays: Plan, sat: Plan, sun: Plan) =>
  weekToRaw(
    weekOf([
      { days: "weekdays", temperature: plan(weekdays) },
      { days: ["sat"], temperature: plan(sat) },
      { days: ["sun"], temperature: plan(sun) },
    ] as readonly RawWeekBlock[]),
  );
const work = (weekdays: Plan, sat: Plan, sun: Plan, more: RawDocument = {}): RawDocument =>
  schedules({ ...WORK, ...more, week: weekWith(weekdays, sat, sun) });
const drawn =
  (weekdays: Plan, sat: Plan, sun: Plan) =>
  (form: ScheduleForm): ScheduleForm => ({ ...form, week: weekOf(weekWith(weekdays, sat, sun)) });
/** The config was read after a save, which is not simply saved. */
const checked = (
  extent: Extent | undefined,
  { discarded = false, added = false } = {},
): SaveOutcome => ({
  kind: "checked",
  last: extent === undefined ? undefined : { extent, discarded },
  added,
});
const weekIn = (form: ScheduleForm | undefined) =>
  form === undefined ? undefined : weekToRaw(form.week);

describe("config-draft", () => {
  describe("follow", () => {
    describe("With a new revision and no draft", () => {
      it("reads the config again", async () => {
        const { server, form, push } = await mountRoom();
        server.elsewhere(living({ limits: { min_c: 16, max_c: 21 } }));
        await push(4);
        expect(form.base?.revision).toBe(4);
        expect(form.form?.maxC).toBe("21");
      });
    });
    describe("With a draft", () => {
      it("keeps the draft and the base", async () => {
        const { server, form, push, edit } = await mountRoom();
        await edit(maxC("24"));
        server.elsewhere(living({ limits: { min_c: 16, max_c: 21 } }));
        await push(4);
        expect(form.form?.maxC).toBe("24");
        expect(form.base?.revision).toBe(3);
      });
    });
    describe("With a new revision while the element is out of the page", () => {
      it("reads nothing then, and follows once it is put back", async () => {
        const { server, host, form, push } = await mountRoom();
        server.client.config.mockClear();
        host.remove();
        server.elsewhere(living({ limits: { min_c: 16, max_c: 21 } }));
        await push(4);
        expect(server.client.config).not.toHaveBeenCalled();
        document.body.append(host);
        await settled(host);
        expect(form.form?.maxC).toBe("21");
      });
    });
    describe("With an invalid text and no draft", () => {
      it("keeps the base until the text is cleared", async () => {
        const { server, host, form, push } = await mountRoom();
        host.invalid = true;
        await settled(host);
        server.elsewhere(living({ limits: { min_c: 16, max_c: 21 } }));
        await push(4);
        expect(form.base?.revision).toBe(3);
        host.invalid = false;
        await settled(host);
        expect(form.base?.revision).toBe(4);
      });
    });
    describe("With a text being typed and no draft", () => {
      it("keeps the base until the text is taken or cleared", async () => {
        const { server, host, form, push } = await mountRoom();
        host.typing = true;
        await settled(host);
        server.elsewhere(living({ limits: { min_c: 16, max_c: 21 } }));
        await push(4);
        expect(form.base?.revision).toBe(3);
        host.typing = false;
        await settled(host);
        expect(form.base?.revision).toBe(4);
      });
    });
    describe("With a read still on its way when a save is made", () => {
      it("drops the older answer", async () => {
        const { server, form, host, edit } = await mountRoom();
        let answer: () => void = () => undefined;
        const old = ok(configView({ revision: 3, config: server.held.config }));
        server.client.config.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = () => {
                resolve(old);
              };
            }),
        );
        host.state = stateView({ revision: 9 });
        await settled(host);
        await edit(maxC("24"));
        form.save();
        await settled(host);
        answer();
        await settled(host);
        expect(form.form?.maxC).toBe("24");
      });
    });
  });

  describe("edit", () => {
    describe("With a form changed back to the base form", () => {
      it("lets go of the draft", async () => {
        const { form, edit } = await mountRoom();
        await edit(maxC("24"));
        expect(form.draft).toBeDefined();
        await edit(maxC("22"));
        expect(form.draft).toBeUndefined();
      });
    });
    describe("With a text that may be half typed", () => {
      it("keeps the draft until it settles", async () => {
        const { form, edit } = await mountRoom();
        await edit(maxC("22."), true);
        expect(form.form?.maxC).toBe("22.");
        expect(form.unsaved).toBe(false);
        form.settle();
        expect(form.draft).toBeUndefined();
      });
    });
    describe("With an invalid text and no other change", () => {
      it("counts as unsaved, and Save does nothing", async () => {
        const { server, host, form, reports, save } = await mountRoom();
        host.invalid = true;
        await settled(host);
        expect(reports).toEqual([{ changed: true, dropped: false, unanswered: false }]);
        expect(form.canSave).toBe(false);
        await save();
        expect(server.client.apply).not.toHaveBeenCalled();
      });
    });
    describe("With a text being typed and no other change", () => {
      it("counts as unsaved with Save enabled, and saves nothing that is not in the form", async () => {
        const { server, host, form, reports, save } = await mountRoom();
        host.typing = true;
        await settled(host);
        expect(reports).toEqual([{ changed: true, dropped: false, unanswered: false }]);
        expect(form.canSave).toBe(true);
        await save();
        expect(server.client.apply).not.toHaveBeenCalled();
      });
    });
    describe("With another thing to edit", () => {
      it("drops the draft of the one before", async () => {
        const { host, form, thing, edit } = await mountRoom();
        await edit(maxC("24"));
        thing.id = "hall";
        host.requestUpdate();
        await settled(host);
        expect(form.draft).toBeUndefined();
        expect(form.form?.maxC).toBe("");
      });
    });
  });

  describe("edit (a schedule)", () => {
    describe("With a split whose days are still equal", () => {
      it("keeps the split, and has nothing to save", async () => {
        const { form, reports, edit } = await mountSchedule();
        await edit((now) => ({ ...now, week: splitDays(now.week, 0, ["sat", "sun"]) }));
        expect(form.form?.week).toHaveLength(2);
        expect(form.draft).toBeDefined();
        expect(form.canSave).toBe(false);
        expect(reports).toEqual([]);
      });
    });
    describe("With its own week drawn, then default, then its own week", () => {
      it("still has the drawn week", async () => {
        const { form, edit } = await mountSchedule();
        const drawn = weekOf([{ days: "all", temperature: { "00:00": "comfort" } }]);
        await edit(winter({ kind: "week", week: drawn }));
        await edit((now) => winter({ ...now.seasons.winter, kind: "default" })(now));
        expect(form.canSave).toBe(false);
        await edit((now) => winter({ ...now.seasons.winter, kind: "week" })(now));
        expect(form.form?.seasons.winter.week).toEqual(drawn);
        expect(form.canSave).toBe(true);
      });
    });
  });

  describe("conflict (a schedule)", () => {
    describe("With a week changed here and Away elsewhere, and Winter by both", () => {
      it("keeps the week, takes Away and asks for Winter only", async () => {
        const { server, form, edit, save } = await mountSchedule();
        const warm = weekOf([{ days: "all", temperature: { "00:00": "comfort" } }]);
        await edit((now) => winter({ kind: "off", week: undefined })({ ...now, week: warm }));
        const theirs = [{ days: "all", temperature: { "00:00": "frost" } }];
        server.elsewhere(
          schedules({ ...WORK, seasons: { winter: theirs }, house_modes: { away: "ignore" } }),
        );
        await save();
        expect(form.conflict.map((item) => item.field)).toEqual(["winter"]);
        expect(form.form?.week).toEqual(warm);
        expect(form.form?.houseModes.away.kind).toBe("ignore");
        form.useTheirs("winter");
        expect(form.form?.seasons.winter.kind).toBe("week");
        await save();
        expect(server.held.config).toEqual(
          schedules({
            ...WORK,
            week: [{ days: "all", temperature: { "00:00": "comfort" } }],
            seasons: { winter: theirs },
            house_modes: { away: "ignore" },
          }),
        );
      });
    });
    describe("With a split, nothing to save, and the schedule deleted elsewhere", () => {
      it("keeps the split until Discard, then is gone with nothing dropped", async () => {
        const { server, host, form, reports, push, edit } = await mountSchedule();
        await edit((now) => ({ ...now, week: splitDays(now.week, 0, ["sat", "sun"]) }));
        server.elsewhere({ schedules: [] });
        await push(4);
        expect(form.gone).toBe(false);
        expect(form.form?.week).toHaveLength(2);
        form.discard();
        await settled(host);
        expect(form.gone).toBe(true);
        expect(form.form).toBeUndefined();
        expect(reports).toEqual([]);
      });
    });
    describe("With the schedule missing from the fresh config", () => {
      it("does not bring it back, and reports it gone, as dropped", async () => {
        const { server, form, reports, edit, save } = await mountSchedule();
        await edit(winter({ kind: "off", week: undefined }));
        server.elsewhere({ schedules: [] });
        await save();
        expect(server.held.config).toEqual({ schedules: [] });
        expect(form.gone).toBe(true);
        expect(reports.at(-1)).toEqual({ changed: false, dropped: true, unanswered: false });
      });
    });
  });

  describe("save", () => {
    describe("With success", () => {
      it("takes the saved document as the base and drops the draft", async () => {
        const { server, form, edit, save } = await mountRoom();
        await edit(maxC("24"));
        await save();
        expect(form.base).toEqual({ revision: 4, config: server.held.config });
        expect(form.draft).toBeUndefined();
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
        expect(form.form?.maxC).toBe("24");
      });
    });
    describe("With a refusal", () => {
      it("keeps the draft", async () => {
        const { server, form, edit, save } = await mountRoom();
        await edit(maxC("24"));
        server.held.refusal = "store_locked";
        await save();
        expect(form.form?.maxC).toBe("24");
        expect(form.unsaved).toBe(true);
        expect(form.outcome).toBeUndefined();
      });
      it("keeps the document that was sent, to place the refusal", async () => {
        const { server, form, edit, save } = await mountRoom();
        await edit(maxC("24"));
        server.held.refusal = "store_locked";
        await save();
        expect(form.refusedConfig).toEqual(living({ limits: { min_c: 16, max_c: 24 } }));
      });
    });
    describe("With a second save after a refusal", () => {
      it("keeps the refused document until the new outcome", async () => {
        const { server, host, form, edit, save } = await mountRoom();
        await edit(maxC("24"));
        server.held.refusal = "store_locked";
        await save();
        const refused = form.refusedConfig;
        server.held.refusal = undefined;
        form.save();
        expect(form.busy).toBe(true);
        expect(form.refusedConfig).toBe(refused);
        await settled(host);
        expect(form.refusedConfig).toBeUndefined();
      });
    });
    describe("With a state of the old revision that came while editing", () => {
      it("does not read the config again", async () => {
        const { server, form, push, edit, save } = await mountRoom();
        await edit(maxC("24"));
        await push(3);
        server.client.config.mockClear();
        await save();
        expect(server.client.config).not.toHaveBeenCalled();
        expect(form.base?.revision).toBe(4);
      });
    });
    describe("With a state of a revision newer than the saved one that came meanwhile", () => {
      it("reads that config", async () => {
        const { server, host, form, edit } = await mountRoom();
        await edit(maxC("24"));
        form.save();
        server.elsewhere(living({ limits: { min_c: 16, max_c: 21 } }));
        host.state = stateView({ revision: 5 });
        await settled(host);
        expect(form.base?.revision).toBe(5);
        expect(form.form?.maxC).toBe("21");
      });
    });
    describe("With an edit and a Discard while it is in flight", () => {
      it("ignores both", async () => {
        const { form, host, edit } = await mountRoom();
        await edit(maxC("24"));
        const sent = form.draft;
        form.save();
        form.edit(maxC("25")(roomForm(CONFIG, "living")));
        expect(form.draft).toBe(sent);
        form.discard();
        expect(form.draft).toBe(sent);
        await settled(host);
        expect(form.form?.maxC).toBe("24");
      });
    });
    describe("With an answer after another thing is edited", () => {
      it.each([undefined, "store_locked"])("leaves that form alone (%s)", async (refusal) => {
        const { server, host, form, thing, edit } = await mountRoom();
        await edit(maxC("24"));
        server.held.refusal = refusal;
        form.save();
        thing.id = "hall";
        host.requestUpdate();
        await settled(host);
        expect(form.busy).toBe(false);
        expect(form.draft).toBeUndefined();
        expect(form.outcome).toBeUndefined();
        expect(form.refusedConfig).toBeUndefined();
        expect(form.form?.maxC).toBe("");
      });
    });
    describe("With a refusal after the element left the page", () => {
      it("does not report a draft again", async () => {
        const { server, host, form, reports, edit } = await mountRoom();
        await edit(maxC("24"));
        server.held.refusal = "store_locked";
        form.save();
        host.remove();
        await settled(host);
        expect(form.busy).toBe(false);
        expect(reports).toEqual([
          { changed: true, dropped: false, unanswered: false },
          { changed: false, dropped: false, unanswered: false },
        ]);
      });
    });
    describe("With the element put back in the page", () => {
      it("reports its draft again", async () => {
        const { host, reports, edit } = await mountRoom();
        await edit(maxC("24"));
        host.remove();
        document.body.append(host);
        await settled(host);
        expect(reports.map((report) => report.changed)).toEqual([true, false, true]);
      });
    });
  });

  describe("conflict", () => {
    /** Another admin saves `theirs` while this form holds `mine`, which is then saved. */
    const conflicting = async (
      theirs: RawDocument,
      mine: (form: RoomForm) => RoomForm = maxC("24"),
    ) => {
      const panel = await mountRoom();
      await panel.edit(mine);
      panel.server.elsewhere(theirs);
      await panel.save();
      return panel;
    };
    const BOTH = living({ limits: { min_c: 18, max_c: 21 }, house_modes: "ignore" });

    describe("With a field only the other person changed", () => {
      it("shows their value and keeps this draft", async () => {
        const { form } = await conflicting(BOTH);
        expect(form.form?.houseModes).toBe("ignore");
        expect(form.form?.maxC).toBe("24");
        expect(form.base?.revision).toBe(4);
      });
    });
    describe("With a field both changed", () => {
      it("keeps the draft and gives the field with their value", async () => {
        const { form } = await conflicting(BOTH);
        expect(form.form?.maxC).toBe("24");
        expect(form.conflict.map((item) => item.field)).toEqual(["limits"]);
        expect(form.conflict[0]?.theirs.maxC).toBe("21");
      });
      it("does not save again until it is answered", async () => {
        const { server, form, save } = await conflicting(BOTH);
        server.client.apply.mockClear();
        await save();
        expect(server.client.apply).not.toHaveBeenCalled();
        expect(form.canSave).toBe(false);
      });
    });
    describe("With a second conflict while the edit is applied once more", () => {
      it("asks nothing, keeps the draft, and the next Save applies it", async () => {
        const { server, form, edit, save } = await mountRoom();
        await edit(maxC("24"));
        server.elsewhere(living({ house_modes: "ignore" }));
        server.client.apply
          .mockResolvedValueOnce(fail("revision_conflict"))
          .mockResolvedValueOnce(fail("revision_conflict"));
        await save();
        expect(form.outcome).toEqual(checked(undefined, { added: true }));
        expect(form.conflict).toEqual([]);
        expect(form.form).toMatchObject({ maxC: "24", houseModes: "ignore" });
        expect(form.canSave).toBe(true);
        await save();
        expect(server.held.config).toEqual(
          living({ limits: { min_c: 16, max_c: 24 }, house_modes: "ignore" }),
        );
      });
    });
    describe("With a field both changed to the same value", () => {
      it("is no conflict", async () => {
        const { form } = await conflicting(living({ limits: { min_c: 16, max_c: 24 } }));
        expect(form.conflict).toEqual([]);
        expect(form.draft).toBeUndefined();
      });
      it("ends as saved, as it may be this person's own save, sent twice by the browser", async () => {
        const { form } = await conflicting(living({ limits: { min_c: 16, max_c: 24 } }));
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
      });
    });
    describe("After useTheirs", () => {
      it("takes their value for that field and keeps the others", async () => {
        const { form } = await conflicting(living({ limits: { min_c: 18, max_c: 21 } }), (now) =>
          ignoreHouse(maxC("24")(now)),
        );
        form.useTheirs("limits");
        expect(form.conflict).toEqual([]);
        expect(form.form).toMatchObject({ minC: "18", maxC: "21", houseModes: "ignore" });
      });
      it("lets go of a draft that then changes nothing", async () => {
        const { form } = await conflicting(BOTH);
        form.useTheirs("limits");
        expect(form.draft).toBeUndefined();
      });
    });
    describe("After keepMine and Save", () => {
      it("applies this value on the new revision", async () => {
        const { server, form, save } = await conflicting(BOTH);
        form.keepMine("limits");
        await save();
        expect(server.client.apply.mock.calls.at(-1)?.[0].expectedRevision).toBe(4);
        expect(server.held.config).toEqual(
          living({ limits: { min_c: 16, max_c: 24 }, house_modes: "ignore" }),
        );
        expect(form.outcome).toEqual({ kind: "saved", revision: 5 });
      });
      it("asks again when they changed it once more", async () => {
        const { server, form, save } = await conflicting(BOTH);
        form.keepMine("limits");
        server.elsewhere(living({ limits: { min_c: 18, max_c: 20 } }));
        await save();
        expect(form.conflict[0]?.theirs.maxC).toBe("20");
        expect(form.form?.maxC).toBe("24");
      });
    });
    describe("With Discard", () => {
      it("drops the questions with the draft and shows their values", async () => {
        const { form } = await conflicting(BOTH);
        form.discard();
        expect(form.conflict).toEqual([]);
        expect(form.form?.maxC).toBe("21");
      });
    });
    describe("With the field set to their value by hand", () => {
      it("no longer asks", async () => {
        const { form, edit } = await conflicting(living({ house_modes: "ignore", limits: {} }));
        expect(form.conflict.map((item) => item.field)).toEqual(["limits"]);
        await edit((now) => ({ ...now, minC: "", maxC: "" }));
        expect(form.conflict).toEqual([]);
      });
    });
    describe("With the thing missing from the fresh config", () => {
      it("drops the draft and reports it gone, as dropped", async () => {
        const { form, reports } = await conflicting({});
        expect(form.draft).toBeUndefined();
        expect(form.gone).toBe(true);
        expect(reports.at(-1)).toEqual({ changed: false, dropped: true, unanswered: false });
      });
    });
  });

  describe("a week changed by two", () => {
    /** Each test starts from the usual plan on every day. */
    const both = async (mine: Parameters<typeof drawn>, theirs: Parameters<typeof drawn>) => {
      const panel = await mountSchedule();
      await panel.edit(drawn(...mine));
      panel.server.elsewhere(work(...theirs));
      await panel.save();
      return panel;
    };

    describe("a save that finds the week changed elsewhere on other days", () => {
      it("keeps both changes and asks nothing", async () => {
        const { form } = await both(["usual", "late", "late"], ["early", "usual", "usual"]);
        expect(form.conflict).toEqual([]);
        expect(form.outcome).toEqual(checked(undefined, { added: true }));
        expect(weekIn(form.form)).toEqual(weekWith("early", "late", "late"));
      });
      it("is saved by the next press with both", async () => {
        const { server, save } = await both(["usual", "late", "late"], ["early", "usual", "usual"]);
        await save();
        expect(server.held.config).toEqual(
          schedules({
            ...WORK,
            week: [
              { days: "weekdays", temperature: plan("early") },
              { days: "weekend", temperature: plan("late") },
            ],
          }),
        );
      });
    });

    describe("keepMine, on a day both changed", () => {
      it("leaves the other person's other days in the draft", async () => {
        const { form } = await both(["usual", "late", "usual"], ["early", "early", "usual"]);
        expect(form.conflict.map(({ field, parts }) => [field, parts])).toEqual([
          ["week", ["sat"]],
        ]);
        form.keepMine("week");
        expect(weekIn(form.form)).toEqual(weekWith("early", "late", "usual"));
      });
    });

    describe("useTheirs, on a day both changed", () => {
      it("leaves this person's other days in the draft", async () => {
        const { form } = await both(["usual", "late", "late"], ["usual", "early", "usual"]);
        form.useTheirs("week");
        expect(form.conflict).toEqual([]);
        expect(weekIn(form.form)).toEqual(weekWith("usual", "early", "late"));
      });
      it("leaves what this person changed since the question", async () => {
        const { form, edit } = await both(["usual", "late", "usual"], ["usual", "early", "usual"]);
        await edit(drawn("early", "late", "usual"));
        form.useTheirs("week");
        expect(weekIn(form.form)).toEqual(weekWith("early", "early", "usual"));
      });
    });

    describe("With that day set to their plan by hand", () => {
      it("no longer asks, and keeps this person's other days", async () => {
        const { form, edit } = await both(["usual", "late", "late"], ["usual", "early", "usual"]);
        await edit(drawn("usual", "early", "late"));
        expect(form.conflict).toEqual([]);
        expect(form.canSave).toBe(true);
      });
    });

    describe("With one of two such days set to their plan by hand", () => {
      it("asks only about the other one", async () => {
        const { form, edit } = await both(["usual", "late", "late"], ["usual", "early", "early"]);
        await edit(drawn("usual", "early", "late"));
        expect(form.conflict.map(({ parts }) => parts)).toEqual([["sun"]]);
      });
    });

    describe("With a season given its own week by both", () => {
      it("asks only for the days both made differ from the default week", async () => {
        const { server, form, edit, save } = await mountSchedule();
        await edit(winter({ kind: "week", week: weekOf(weekWith("usual", "late", "late")) }));
        const theirs = { winter: weekWith("early", "early", "usual") };
        server.elsewhere(schedules({ ...WORK, seasons: theirs }));
        await save();
        expect(form.conflict.map(({ field, parts }) => [field, parts])).toEqual([
          ["winter", ["sat"]],
        ]);
        expect(weekToRaw(form.form?.seasons.winter.week ?? [])).toEqual(
          weekWith("early", "late", "late"),
        );
      });
    });
  });

  describe("a value that the draft follows", () => {
    const followed = winter({ kind: "default", week: undefined });
    const WEEK_NEWS = [translator("en")("panel.followed.week")];
    const news = ({ news: told }: Readonly<{ news: readonly ((t: Translate) => string)[] }>) =>
      told.map((text) => text(translator("en")));
    const off = { seasons: { winter: "off" } };
    const open = () => mount("work", work("usual", "usual", "usual", off), SCHEDULE);

    describe("With only that changed elsewhere", () => {
      it("saves nothing, tells of it without a question, and saves at the next press", async () => {
        const { form, server, edit, save } = await open();
        await edit(followed);
        server.elsewhere(work("late", "usual", "usual", off));
        await save();
        expect(server.held.config).toEqual(work("late", "usual", "usual", off));
        expect(news(form)).toEqual(WEEK_NEWS);
        expect(form.conflict).toEqual([]);
        await save();
        expect(server.held.config).toEqual(work("late", "usual", "usual"));
        expect(form.outcome?.kind).toBe("saved");
        expect(news(form)).toEqual([]);
      });
      it("no longer tells of it after the next edit", async () => {
        const { form, server, edit, save } = await open();
        await edit(followed);
        server.elsewhere(work("late", "usual", "usual", off));
        await save();
        await edit((now) => ({ ...now, childLock: "always" }));
        expect(news(form)).toEqual([]);
      });
    });
    describe("With the same choice made elsewhere, and that value changed", () => {
      it("ends as saved, and still tells of it", async () => {
        const { form, server, edit, save } = await open();
        await edit(followed);
        server.elsewhere(work("late", "usual", "usual"));
        await save();
        expect(form.outcome?.kind).toBe("saved");
        expect(form.draft).toBeUndefined();
        expect(news(form)).toEqual(WEEK_NEWS);
      });
    });
    describe("With the choice in a save without an answer, and that value changed after it", () => {
      it("says that it is saved, and tells of the value", async () => {
        const { form, server, edit, save, push } = await open();
        await edit(followed);
        server.held.lost = "answer";
        server.held.unread = true;
        await save();
        server.elsewhere(work("late", "usual", "usual"));
        server.held.unread = false;
        await push(5);
        expect(form.outcome?.kind).toBe("saved");
        expect(news(form)).toEqual(WEEK_NEWS);
      });
    });
    describe("With this person's own week in force that had no answer", () => {
      it("does not tell of it while the form shows another one", async () => {
        const { form, server, edit, save } = await open();
        await edit(drawn("early", "usual", "usual"));
        server.held.lost = "answer";
        server.held.unread = true;
        await save();
        await edit(drawn("usual", "usual", "usual"));
        await edit(followed);
        server.held.lost = undefined;
        server.held.unread = false;
        await save();
        expect(form.outcome?.kind).toBe("checked");
        expect(news(form)).toEqual([]);
        await save();
        expect(server.held.config).toEqual(work("usual", "usual", "usual"));
      });
    });
  });

  describe("a save without an answer", () => {
    /** Saves a later end of the limits; no answer comes. */
    const lose = async (how: "answer" | "save", unread = false) => {
      const panel = await mountRoom();
      await panel.edit(maxC("24"));
      panel.server.held.lost = how;
      panel.server.held.unread = unread;
      panel.server.client.config.mockClear();
      await panel.save();
      panel.server.held.lost = undefined;
      return panel;
    };
    const reads = ({ server }: Awaited<ReturnType<typeof lose>>) =>
      server.client.config.mock.calls.length;

    it("is neither saved nor refused, and the draft stays", async () => {
      const { form } = await lose("answer", true);
      expect(form.outcome).toEqual({
        kind: "unanswered",
        error: apiError("http_502"),
        discarded: false,
      });
      expect(form.refusedConfig).toBeUndefined();
      expect(form.form?.maxC).toBe("24");
      expect(form.unsaved).toBe(true);
      expect(form.busy).toBe(false);
    });

    it("reads the config again, at once and again with the next state while that fails", async () => {
      const panel = await lose("answer", true);
      const { server, host, form, push } = panel;
      expect(reads(panel)).toBe(1);
      host.requestUpdate();
      await settled(host);
      expect(reads(panel)).toBe(1);
      await push(3);
      expect(reads(panel)).toBe(2);
      expect(form.outcome?.kind).toBe("unanswered");
      server.held.unread = false;
      await push(4);
      expect(reads(panel)).toBe(3);
      expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
      await push(4);
      expect(reads(panel)).toBe(3);
    });

    it("tells hm-app so also after a read without the save, until it is discarded", async () => {
      const { host, form, reports } = await lose("save");
      expect(form.outcome).toEqual(checked("none"));
      expect(reports.at(-1)).toEqual({ changed: true, dropped: false, unanswered: true });
      form.discard();
      await settled(host);
      expect(reports.at(-1)).toEqual({ changed: false, dropped: false, unanswered: false });
    });

    it("tells hm-app that the changes may be saved, until that is known", async () => {
      const { server, reports, push } = await lose("answer", true);
      expect(reports.at(-1)).toEqual({ changed: true, dropped: false, unanswered: true });
      server.held.unread = false;
      await push(4);
      expect(reports.at(-1)).toEqual({ changed: false, dropped: false, unanswered: false });
    });

    describe("With the change in the config read", () => {
      it("ends as saved", async () => {
        const { form } = await lose("answer");
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
        expect(form.draft).toBeUndefined();
        expect(form.form?.maxC).toBe("24");
      });
    });

    describe("With the change not in it and nothing else changed", () => {
      it("says that it was not saved, and offers Save", async () => {
        const panel = await lose("save");
        const { server, form, save } = panel;
        expect(form.outcome).toEqual(checked("none"));
        expect(form.canSave).toBe(true);
        expect(reads(panel)).toBe(1);
        await save();
        expect(server.held.config).toEqual(living({ limits: { min_c: 16, max_c: 24 } }));
      });
      it("says that it is saved when it arrives there after all", async () => {
        const { server, form, push } = await lose("save");
        server.elsewhere(living({ limits: { min_c: 16, max_c: 24 } }));
        await push(4);
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
        expect(form.draft).toBeUndefined();
      });
    });

    describe("With other changes in it too", () => {
      it("merges them, and does not call this person's own change someone else's", async () => {
        const { server, form, push } = await lose("answer", true);
        server.elsewhere(living({ limits: { min_c: 16, max_c: 24 }, house_modes: "ignore" }));
        server.held.unread = false;
        await push(5);
        expect(form.outcome).toEqual({ kind: "saved", revision: 5 });
        expect(form.conflict).toEqual([]);
        expect(form.form).toMatchObject({ maxC: "24", houseModes: "ignore" });
      });
      it("the same for another day of the same week", async () => {
        const { server, form, edit, save, push } = await mountSchedule();
        await edit(drawn("early", "usual", "usual"));
        server.held.lost = "answer";
        server.held.unread = true;
        await save();
        server.elsewhere(work("early", "late", "usual"));
        server.held.unread = false;
        await push(5);
        expect(form.outcome).toEqual({ kind: "saved", revision: 5 });
        expect(weekIn(form.form)).toEqual(weekWith("early", "late", "usual"));
      });
      it("keeps the change as not saved when it is not there", async () => {
        const { server, form, push } = await lose("save", true);
        server.elsewhere(living({ house_modes: "ignore" }));
        server.held.unread = false;
        await push(4);
        expect(form.outcome).toEqual(checked("none", { added: true }));
        expect(form.form).toMatchObject({ maxC: "24", houseModes: "ignore" });
        expect(form.canSave).toBe(true);
      });
      it("asks when someone changed the same since", async () => {
        const { server, form, push } = await lose("answer", true);
        server.elsewhere(living({ limits: { min_c: 16, max_c: 20 } }));
        server.held.unread = false;
        await push(5);
        expect(form.conflict.map(({ field }) => field)).toEqual(["limits"]);
        expect(form.form?.maxC).toBe("24");
      });
    });

    describe("With the form changed before it is known", () => {
      it("keeps the newer change, and says that the earlier ones are saved", async () => {
        const { server, form, edit, push } = await lose("answer", true);
        await edit(ignoreHouse);
        expect(form.outcome?.kind).toBe("unanswered");
        server.held.unread = false;
        await push(4);
        expect(form.outcome).toEqual(checked("all"));
        expect(form.form).toMatchObject({ maxC: "24", houseModes: "ignore" });
        expect(form.unsaved).toBe(true);
      });
      it("keeps a change taken back by hand as one to save", async () => {
        const { server, form, edit, push, save } = await lose("answer", true);
        await edit(maxC("22"));
        expect(form.draft).toBeDefined();
        expect(form.unsaved).toBe(true);
        server.held.unread = false;
        await push(4);
        expect(form.form?.maxC).toBe("22");
        expect(form.canSave).toBe(true);
        await save();
        expect(server.held.config).toEqual(CONFIG);
      });
      it("does not rewrite a half-typed text, and looks once it is typed", async () => {
        const { server, host, form, edit, push } = await lose("answer", true);
        await edit(maxC("24."), true);
        server.held.unread = false;
        await push(4);
        expect(form.form?.maxC).toBe("24.");
        expect(form.outcome?.kind).toBe("unanswered");
        form.settle();
        await settled(host);
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
      });
    });

    describe("With Save pressed again before it is known", () => {
      it("sends it on the revision it knows, and finds its own change there", async () => {
        const { server, form, save } = await lose("answer", true);
        server.held.unread = false;
        await save();
        expect(server.client.apply.mock.calls.map(([sent]) => sent.expectedRevision)).toEqual([
          3, 3,
        ]);
        expect(server.held.revision).toBe(4);
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
      });
      it("does not save over a change that was taken back by hand meanwhile", async () => {
        const { server, form, edit, save } = await lose("answer", true);
        await edit((now) => ignoreHouse(maxC("22")(now)));
        server.held.unread = false;
        await save();
        expect(server.held.revision).toBe(4);
        expect(form.form).toMatchObject({ maxC: "22", houseModes: "ignore" });
        expect(form.outcome).toEqual(checked("all"));
        expect(form.canSave).toBe(true);
      });
      it("saves it when the first one did not arrive", async () => {
        const { server, form, save } = await lose("save", true);
        await save();
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
        expect(server.held.config).toEqual(living({ limits: { min_c: 16, max_c: 24 } }));
      });
      it("still finds the first one there when the second is refused", async () => {
        const { server, form, save } = await lose("answer", true);
        server.held.refusal = "store_locked";
        server.held.unread = false;
        await save();
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
      });
    });

    describe("With the element out of the page before it is known", () => {
      it("reads nothing then, and finds out once it is put back", async () => {
        const panel = await lose("answer", true);
        const { server, host, form, push, reports } = panel;
        host.remove();
        expect(reports.at(-1)).toEqual({ changed: false, dropped: false, unanswered: false });
        server.held.unread = false;
        await push(4);
        expect(reads(panel)).toBe(1);
        document.body.append(host);
        await settled(host);
        expect(form.outcome).toEqual({ kind: "saved", revision: 4 });
      });
    });

    describe("With another thing edited before it is known", () => {
      it("says nothing of it there", async () => {
        const { server, host, form, thing, push } = await lose("answer", true);
        thing.id = "hall";
        server.held.unread = false;
        host.requestUpdate();
        await push(4);
        expect(form.outcome).toBeUndefined();
        expect(form.draft).toBeUndefined();
      });
    });

    describe("With the thing gone from the config read", () => {
      it("drops the draft and reports it gone", async () => {
        const { server, form, reports, push } = await lose("answer", true);
        server.elsewhere({});
        server.held.unread = false;
        await push(5);
        expect(form.gone).toBe(true);
        expect(form.outcome).toBeUndefined();
        expect(reports.at(-1)).toEqual({ changed: false, dropped: true, unanswered: true });
      });
    });

    describe("With a question open when the save arrives after all", () => {
      /** The save went out on revision 4, which has the other person's comfort. */
      const asked = async () => {
        const panel = await mountRoom();
        const { server, edit, save, push } = panel;
        const { held, client } = server;
        await edit(maxC("24"));
        server.elsewhere(living({ presets: { comfort: 19 } }));
        client.apply.mockResolvedValueOnce(fail("revision_conflict"));
        client.config
          .mockResolvedValueOnce(ok(configView({ revision: 4, config: held.config })))
          .mockResolvedValueOnce(fail("network"));
        held.lost = "save";
        await save();
        held.lost = undefined;
        await edit((form) => ({ ...form, presets: { ...form.presets, comfort: "23" } }));
        await push(4);
        expect(panel.form.conflict.map(({ field }) => field)).toEqual(["presets"]);
        server.elsewhere(living({ presets: { comfort: 19 }, limits: { min_c: 16, max_c: 24 } }));
        await push(5);
        return panel;
      };
      it("keeps the question, and saves nothing before its answer", async () => {
        const { form } = await asked();
        expect(form.conflict.map(({ field }) => field)).toEqual(["presets"]);
        expect(form.canSave).toBe(false);
      });
      it("says that the save arrived once it is answered", async () => {
        const { host, form } = await asked();
        form.keepMine("presets");
        await settled(host);
        expect(form.outcome).toEqual(checked("all"));
        expect(form.form).toMatchObject({ maxC: "24", presets: { comfort: "23" } });
      });
    });

    describe("discard after a save without an answer, before it is known", () => {
      it("shows what the config holds once read, and says whether the change is in force", async () => {
        const { server, host, form, push } = await lose("answer", true);
        form.discard();
        await settled(host);
        expect(form.draft).toBeUndefined();
        expect(form.unsaved).toBe(false);
        expect(form.outcome).toMatchObject({ kind: "unanswered", discarded: true });
        server.held.unread = false;
        await push(4);
        expect(form.form?.maxC).toBe("24");
        expect(form.outcome).toEqual(checked("all", { discarded: true }));
      });
      it("says that it was not saved", async () => {
        const { server, form, push } = await lose("save", true);
        form.discard();
        server.held.unread = false;
        await push(3);
        expect(form.form?.maxC).toBe("22");
        expect(form.outcome).toEqual(checked("none", { discarded: true }));
      });
      it("does not claim to know when someone changed the same since", async () => {
        const { server, form, push } = await lose("answer", true);
        form.discard();
        server.elsewhere(living({ limits: { min_c: 16, max_c: 20 } }));
        server.held.unread = false;
        await push(5);
        expect(form.form?.maxC).toBe("20");
        expect(form.outcome).toEqual(checked("unclear", { discarded: true }));
      });
    });
  });

  describe("any order of edits, saves and reads by two people (property)", () => {
    /** The settings of the schedule the two change, each with its values. */
    const VALUES = {
      weekdays: ["early", "usual", "late"],
      sat: ["early", "usual", "late"],
      winter: ["default", "week", "off"],
      childLock: ["house", "off", "always"],
    } as const;
    type Setting = keyof typeof VALUES;
    type Values = Readonly<Record<Setting, string>>;
    const SETTINGS = Object.keys(VALUES) as readonly Setting[];
    const START: Values = {
      weekdays: "usual",
      sat: "usual",
      winter: "default",
      childLock: "house",
    };
    /** The settings each field of the form is made of; those of one are asked about by `parts`. */
    const settingsOf = (field: ScheduleField, parts: readonly Weekday[]): readonly Setting[] =>
      field === "week"
        ? [
            ...(parts.includes("mon") ? (["weekdays"] as const) : []),
            ...(parts.includes("sat") ? (["sat"] as const) : []),
          ]
        : [field === "child_lock" ? "childLock" : "winter"];

    const documentOf = ({ weekdays, sat, winter: season, childLock }: Values): RawDocument =>
      work(weekdays as Plan, sat as Plan, "usual", {
        ...(season === "default"
          ? {}
          : {
              seasons: {
                winter: season === "off" ? "off" : [{ days: "all", temperature: COMFORT }],
              },
            }),
        ...(childLock === "house" ? {} : { child_lock: childLock }),
      });
    const COMFORT = { "00:00": "comfort" };
    const formOf = (values: Values): ScheduleForm => SCHEDULE.read(documentOf(values), "work");
    const valuesOf = (form: ScheduleForm): Values => {
      const planOn = (day: Weekday): string => {
        const minute = form.week.find(({ days }) => days.includes(day))?.points[1]?.minute;
        return { 300: "early", 420: "usual", 540: "late" }[minute ?? 0] ?? "none";
      };
      return {
        weekdays: planOn("mon"),
        sat: planOn("sat"),
        winter: form.seasons.winter.kind,
        childLock: form.childLock,
      };
    };
    const lockOf = (config: RawDocument | undefined): unknown =>
      (config?.settings as RawDocument | undefined)?.child_lock;
    const inConfig = (config: RawDocument): Values => valuesOf(SCHEDULE.read(config, "work"));
    const apart = (a: Values, b: Values): readonly Setting[] =>
      SETTINGS.filter((setting) => a[setting] !== b[setting]);

    const change = fc.constantFrom(...SETTINGS).chain((setting) =>
      fc.record({
        setting: fc.constant(setting),
        value: fc.constantFrom<string>(...VALUES[setting]),
      }),
    );
    /** What becomes of a save that the server gets on its own revision. */
    const FATES = ["answered", "refused", "answer lost", "late", "never"] as const;
    type Fate = (typeof FATES)[number];
    const step = fc.oneof(
      { weight: 4, arbitrary: fc.record({ act: fc.constant("edit" as const), change }) },
      { weight: 4, arbitrary: fc.record({ act: fc.constant("other" as const), change }) },
      {
        weight: 5,
        arbitrary: fc.record({
          act: fc.constant("save" as const),
          fate: fc.constantFrom(...FATES),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          act: fc.constant("back" as const),
          which: fc.integer({ min: 0, max: SETTINGS.length - 1 }),
        }),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          act: fc.constant("house lock" as const),
          lock: fc.constantFrom("off", "always"),
        }),
      },
      { weight: 4, arbitrary: fc.constant({ act: "state" as const }) },
      { weight: 2, arbitrary: fc.constant({ act: "land" as const }) },
      { weight: 1, arbitrary: fc.constant({ act: "discard" as const }) },
      { weight: 1, arbitrary: fc.constant({ act: "theirs" as const }) },
      { weight: 1, arbitrary: fc.constant({ act: "mine" as const }) },
      {
        weight: 3,
        arbitrary: fc.record({ act: fc.constant("unread" as const), unread: fc.boolean() }),
      },
    );
    type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;
    /** A save goes through without an answer, the other person sets it back, and Save again. */
    const setBack = fc
      .record({ change, which: fc.integer({ min: 0, max: SETTINGS.length - 1 }) })
      .map(({ change: edited, which }): readonly Step[] => [
        { act: "edit", change: edited },
        { act: "unread", unread: true },
        { act: "save", fate: "answer lost" },
        { act: "back", which },
        { act: "unread", unread: false },
        { act: "save", fate: "answered" },
      ]);
    const story = fc
      .array(
        fc.oneof(
          { weight: 12, arbitrary: step.map((one): readonly Step[] => [one]) },
          { weight: 1, arbitrary: setBack },
        ),
        { minLength: 4, maxLength: 24 },
      )
      .map((parts) => parts.flat());

    /** Plays the steps against a server that knows who made each change, and checks every text. */
    const play = async (steps: readonly Step[]): Promise<void> => {
      unmount();
      const server = configServer({ ...documentOf(START), settings: { child_lock: "off" } });
      const { held, client } = server;
      const { form, push, edit, save, host } = await mount("work", held.config, SCHEDULE, server);

      /** Who set each setting last, and on which revision. */
      const writers = new Map<Setting, Readonly<{ me: boolean; revision: number }>>();
      /** The revisions on which this person set it, and the values they ever sent for it. */
      const mineAt = new Map<Setting, number[]>();
      const everSent = new Map<Setting, Set<string>>();
      /** What this person last knew of a setting when they decided on their own value. */
      const decided = new Map<Setting, Readonly<{ seen: string; revision: number }>>();
      /** The saves without an answer that the form has not found out about. */
      let unknown: readonly Readonly<{
        revision: number;
        to: Values;
        own: readonly Setting[];
        discarded: boolean;
      }>[] = [];
      /** What of the other person's this one's saves undid without having seen it. */
      const undone: Setting[] = [];
      let sentBefore = 0;
      let arriving: Readonly<{ revision: number; config: RawDocument }> | undefined = undefined;
      let fate: Fate = "answered";

      /** What this person's last applied save changed, as it was before. */
      let replaced: readonly (readonly [Setting, string])[] = [];
      const accept = (config: RawDocument, me: boolean): void => {
        const before = inConfig(held.config);
        const after = inConfig(config);
        for (const setting of apart(before, after)) {
          const writer = writers.get(setting);
          if (me && writer?.me === false) {
            const known = decided.get(setting);
            const later = (mineAt.get(setting) ?? []).some((at) => at > (known?.revision ?? 0));
            const agreed =
              known !== undefined &&
              (known.revision >= writer.revision ||
                (known.seen === before[setting] && !later) ||
                // Nobody can tell the same value set by the other person from this one's own.
                everSent.get(setting)?.has(before[setting]) === true);
            if (!agreed) undone.push(setting);
          }
          writers.set(setting, { me, revision: held.revision + 1 });
          if (me) mineAt.set(setting, [...(mineAt.get(setting) ?? []), held.revision + 1]);
        }
        if (me) replaced = apart(before, after).map((setting) => [setting, before[setting]]);
        held.config = config;
        held.revision += 1;
      };
      /** The other person saves one value. */
      const other = (setting: Setting, value: string): void => {
        const config = inConfig(held.config);
        if (config[setting] === value) return;
        const { settings } = held.config;
        accept({ ...documentOf({ ...config, [setting]: value }), settings }, false);
      };
      /** The choices sent while a value that they follow was not the one that the form showed. */
      const unseen: Setting[] = [];
      const checkFollowed = (config: RawDocument): void => {
        if (form.base === undefined || form.draft === undefined) throw new Error("nothing to save");
        const shown = valuesOf(form.draft);
        const to = inConfig(config);
        const mine = apart(inConfig(form.base.config), shown);
        const week = mine.filter((setting) => setting === "weekdays" || setting === "sat");
        const otherWeek = apart(shown, to).some((s) => s === "weekdays" || s === "sat");
        const otherFollows = (shown.winter === "default") !== (to.winter === "default");
        if (mine.includes("winter") && shown.winter === "default" && otherWeek) {
          unseen.push("winter");
        }
        if (otherFollows) unseen.push(...week);
        if (mine.includes("childLock") && shown.childLock === "house") {
          if (lockOf(config) !== lockOf(form.base.config)) unseen.push("childLock");
        }
      };
      client.apply.mockImplementation(({ expectedRevision, config = {} }) => {
        if (expectedRevision !== held.revision) return Promise.resolve(fail("revision_conflict"));
        if (fate === "refused") return Promise.resolve(fail("store_locked"));
        checkFollowed(config);
        const to = inConfig(config);
        const own = apart(inConfig(held.config), to);
        for (const setting of own) {
          everSent.set(setting, (everSent.get(setting) ?? new Set()).add(to[setting]));
        }
        if (fate !== "answered")
          unknown = [...unknown, { revision: held.revision, to, own, discarded: false }];
        if (fate === "late") arriving = { revision: held.revision, config };
        if (fate === "answered" || fate === "answer lost") accept(config, true);
        return Promise.resolve(
          fate === "answered" ? ok(planView({ revision: held.revision })) : fail("http_502"),
        );
      });

      const known = () => {
        if (form.base === undefined || form.form === undefined) throw new Error("not read");
        const { revision, config } = form.base;
        const drafted = form.draft !== undefined;
        const lock = lockOf(config);
        return { revision, config: inConfig(config), form: valuesOf(form.form), drafted, lock };
      };
      const decide = (settings: readonly Setting[]): void => {
        const { revision, config } = known();
        for (const setting of settings) decided.set(setting, { seen: config[setting], revision });
      };

      const check = (
        before: ReturnType<typeof known>,
        last: SaveOutcome | undefined,
        act: string,
      ) => {
        const now = known();
        const { outcome } = form;
        const wanted = apart(before.config, before.form);
        expect(undone, "undone unasked").toEqual([]);
        expect(unseen, "saved with a followed value that was not shown").toEqual([]);
        const found = unknown.map(({ to, own }) =>
          own.filter((setting) => to[setting] === now.config[setting]),
        );
        const whole = unknown.some(({ own }, i) => found[i]?.length === own.length);
        const some = found.some((settings) => settings.length > 0);
        if (outcome !== last && outcome?.kind === "saved") {
          expect(
            wanted.filter((s) => now.config[s] !== before.form[s]),
            "saved",
          ).toEqual([]);
          expect(form.draft).toBeUndefined();
        }
        if (outcome !== last && outcome?.kind === "checked" && outcome.last !== undefined) {
          const { extent } = outcome.last;
          if (extent === "all") expect(whole, "is there").toBe(true);
          if (extent === "part") expect(some, "a part is there").toBe(true);
          if (extent === "none" || extent === "unclear") expect(some, "is not there").toBe(false);
          const extents = unknown.map((sent, i) => ({
            discarded: sent.discarded,
            extent: found[i]?.length === sent.own.length ? 2 : Math.min(found[i]?.length ?? 0, 1),
          }));
          const most = Math.max(...extents.map((sent) => sent.extent));
          const told = extents.findLast((sent) => sent.extent === most);
          // Without a draft the person no longer asks for any of them.
          expect(outcome.last.discarded, "was discarded").toBe(
            told?.discarded === true || form.draft === undefined,
          );
          // The page says that someone may have changed it back.
          if (extent === "unclear") decide(apart(now.config, now.form));
        }
        if (held.unread && unknown.length > sentBefore) {
          expect(outcome?.kind, "nobody can tell yet").toBe("unanswered");
        }
        if (outcome !== last && outcome?.kind === "checked" && outcome.added) {
          const others = apart(before.form, now.form).filter((s) => writers.get(s)?.me === false);
          expect(others, "others' changes").not.toEqual([]);
        }
        if (act !== "edit" && act !== "discard" && act !== "theirs" && form.draft !== undefined) {
          // Nobody can tell a value that this person sent too from their own.
          const others = apart(before.form, now.form).filter(
            (s) => writers.get(s)?.me === false && everSent.get(s)?.has(now.form[s]) !== true,
          );
          const said = outcome?.kind === "checked" && outcome.added;
          expect(others.length === 0 || said, "others' changes are told of").toBe(true);
        }
        if (act === "save" || act === "state") {
          // What the form shows for a choice made in it did not change without a word.
          const chosen = (setting: Setting, value: string): boolean =>
            before.drafted && wanted.includes(setting) && now.form[setting] === value;
          const other =
            (chosen("winter", "default") &&
              apart(before.form, now.form).some((s) => s === "weekdays" || s === "sat")) ||
            (chosen("childLock", "house") && before.lock !== now.lock);
          if (other) expect(form.news, "a followed value is told of").not.toEqual([]);
        }
        const resolved = unknown.filter(({ revision }) => revision < now.revision);
        if (resolved.length > 0 && whole) {
          const said =
            outcome?.kind === "saved" ||
            (outcome?.kind === "checked" && outcome.last?.extent === "all");
          expect(said, "a save that went through is told of").toBe(true);
        }
        if (act !== "edit" && act !== "discard" && act !== "theirs") {
          // A value taken back after a save that went through is a change too.
          const sentBack = unknown.flatMap(({ revision, own, discarded }) =>
            discarded ? [] : own.filter((s) => mineAt.get(s)?.includes(revision + 1)),
          );
          const kept = before.drafted ? [...wanted, ...sentBack] : wanted;
          expect(
            kept.filter((s) => now.form[s] !== before.form[s]),
            "edits kept",
          ).toEqual([]);
        }
        unknown =
          outcome?.kind === "saved" ? [] : unknown.filter((sent) => !resolved.includes(sent));
        if (form.draft === undefined) {
          unknown = unknown.map((sent) => ({ ...sent, discarded: true }));
        }
        sentBefore = unknown.length;
      };

      const run = async (next: Step): Promise<void> => {
        const before = known();
        const { outcome } = form;
        const [question] = form.conflict;
        switch (next.act) {
          case "edit": {
            const { setting, value } = next.change;
            await edit((now) => formOf({ ...valuesOf(now), [setting]: value }));
            decide([setting]);
            break;
          }
          case "other":
            other(next.change.setting, next.change.value);
            break;
          case "house lock":
            if (lockOf(held.config) === next.lock) break;
            held.config = { ...held.config, settings: { child_lock: next.lock } };
            held.revision += 1;
            break;
          case "back": {
            const back = replaced[next.which % Math.max(replaced.length, 1)];
            if (back !== undefined) other(...back);
            break;
          }
          case "save":
            fate = next.fate;
            await save();
            break;
          case "state":
            await push(held.revision);
            break;
          case "land":
            if (arriving?.revision === held.revision) accept(arriving.config, true);
            arriving = undefined;
            break;
          case "discard":
            form.discard();
            break;
          case "theirs":
            if (question !== undefined) form.useTheirs(question.field);
            break;
          case "mine":
            if (question === undefined) break;
            form.keepMine(question.field);
            decide(settingsOf(question.field, question.parts));
            break;
          case "unread":
            held.unread = next.unread;
        }
        await settled(host);
        check(before, outcome, next.act);
      };

      for (const next of steps) await run(next);
      // Whatever was open: the save on its way arrives, and the panel hears of all there is.
      held.unread = false;
      await run({ act: "land" });
      while (form.conflict.length > 0) await run({ act: "mine" });
      await run({ act: "state" });
      if (form.conflict.length > 0) return;
      expect(form.outcome?.kind).not.toBe("unanswered");
      expect(unknown.filter(({ revision }) => revision < held.revision)).toEqual([]);
      if (form.draft === undefined) expect(known().config).toEqual(inConfig(held.config));
      // Nobody else changes anything now: a stop is told of once, and the next press saves. What
      // becomes of a save without an answer is looked at above.
      if (steps.some((next) => next.act === "save" && !["answered", "refused"].includes(next.fate)))
        return;
      for (let press = 0; press < 2 && form.canSave; press += 1) {
        await run({ act: "save", fate: "answered" });
        if (form.conflict.length > 0) return;
      }
      expect(form.canSave, "saved by the second press").toBe(false);
    };

    fcTest.prop([story], { numRuns: 2000 })(
      "says no false word of a save, and undoes no change of the other person unasked",
      play,
      60_000,
    );
  });

  describe("the first read fails", () => {
    it("is repeated with the next state, and the form unlocks", async () => {
      const server = configServer(CONFIG);
      server.held.unread = true;
      const { host, form, push } = await mount("living", CONFIG, ROOM, server);
      expect(form.loadError).toEqual(apiError("network"));
      host.requestUpdate();
      await settled(host);
      expect(server.client.config).toHaveBeenCalledOnce();
      server.held.unread = false;
      await push(3);
      expect(form.loadError).toBeUndefined();
      expect(form.form?.maxC).toBe("22");
    });
  });

  describe("a failed first read", () => {
    it("keeps its error", async () => {
      const host = document.createElement("test-draft-host") as DraftHost;
      const form = new ConfigDraft<RoomForm, SetupField, PresetName>(host, {
        ...ROOM,
        id: () => "living",
        admin: () => true,
        state: () => host.state,
        error: () => undefined,
        invalid: () => false,
        typing: () => false,
        key: roomSetupKey,
      });
      host.addEventListener("hm-load-config", (event) => {
        event.detail.done(fail("network"));
      });
      document.body.append(host);
      await settled(host);
      expect(form.loadError).toEqual(apiError("network"));
      expect(form.form).toBeUndefined();
    });
  });
});

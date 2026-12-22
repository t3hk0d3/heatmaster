import type { StateView } from "@heatmaster/core";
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
import { ConfigDraft } from "./config-draft.ts";
import type { DraftOwner } from "./config-draft.ts";
import { changedFields, roomEdit, roomForm, saveEdit, takeField } from "./config-form.ts";
import type { RawDocument, RoomForm, SetupField } from "./config-form.ts";
import type { PanelEvents } from "./panel-events.ts";
import { scheduleEdit, scheduleFields, scheduleIn, takeScheduleField } from "./schedule-edit.ts";
import type { ScheduleField } from "./schedule-edit.ts";
import { sameForm, scheduleForm } from "./schedule-form.ts";
import type { ScheduleForm, SeasonForm } from "./schedule-form.ts";
import { roomSetupKey } from "./store.ts";
import { splitDays, weekOf } from "./week.ts";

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

afterEach(() => {
  document.body.replaceChildren();
});

/** A server that holds one configuration and refuses a save made on an older revision. */
function configServer(config: RawDocument) {
  const held: { revision: number; config: RawDocument; refusal: string | undefined } = {
    revision: 3,
    config,
    refusal: undefined,
  };
  const client = fakeClient({
    config: vi.fn(() =>
      Promise.resolve(ok(configView({ revision: held.revision, config: held.config }))),
    ),
    apply: vi.fn<ApiClient["apply"]>((request) => {
      if (held.refusal !== undefined) return Promise.resolve(fail(held.refusal));
      if (request.expectedRevision !== held.revision) {
        return Promise.resolve(fail("revision_conflict"));
      }
      held.config = request.config ?? {};
      held.revision += 1;
      return Promise.resolve(ok(planView({ revision: held.revision })));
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

type Parts<Form, Field> = Pick<
  DraftOwner<Form, Field>,
  "missing" | "read" | "edit" | "same" | "changed" | "take"
>;

/** Mounts a form for the thing `id` and waits until it has read the configuration. */
async function mount<Form, Field>(id: string, config: RawDocument, parts: Parts<Form, Field>) {
  const server = configServer(config);
  const host = document.createElement("test-draft-host") as DraftHost;
  const thing = { id };
  const form = new ConfigDraft<Form, Field>(host, {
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
  document.body.addEventListener("hm-draft-changed", (event) => {
    reports.push(event.detail);
  });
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

const ROOM: Parts<RoomForm, SetupField> = {
  missing: (config) => config.rooms === undefined,
  read: roomForm,
  edit: roomEdit,
  same: (a, b) => changedFields(a, b).length === 0,
  changed: changedFields,
  take: takeField,
};

const mountRoom = () => mount("living", CONFIG, ROOM);

const WORK = {
  id: "work",
  name: "Work",
  week: [{ days: "all", temperature: { "00:00": "eco", "07:00": "comfort" } }],
};
const schedules = (...items: readonly RawDocument[]): RawDocument => ({ schedules: items });

const SCHEDULE: Parts<ScheduleForm, ScheduleField> = {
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
        expect(reports).toEqual([{ changed: true, dropped: false }]);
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
        expect(reports).toEqual([{ changed: true, dropped: false }]);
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
        expect(reports.at(-1)).toEqual({ changed: false, dropped: true });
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
          { changed: true, dropped: false },
          { changed: false, dropped: false },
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
        expect(form.outcome).toEqual({ kind: "changed_elsewhere" });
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
        expect(form.outcome).toEqual({ kind: "changed_elsewhere" });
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
        expect(reports.at(-1)).toEqual({ changed: false, dropped: true });
      });
    });
  });

  describe("a failed first read", () => {
    it("keeps its error", async () => {
      const host = document.createElement("test-draft-host") as DraftHost;
      const form = new ConfigDraft<RoomForm, SetupField>(host, {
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

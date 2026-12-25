import type { ApplyRequest, ConfigView, RawSchedule } from "@heatmaster/core";
import { describe, expect, it, vi } from "vitest";
import type { Result } from "../api.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import { apiError, configView, fail, fakeClient, ok, planView } from "../../test/builders.ts";
import {
  changedFields,
  placeRefusal,
  roomEdit,
  roomForm,
  saveEdit,
  takeField,
  holdsChanges,
} from "./config-form.ts";
import type { ConfigEdit, RawDocument, RoomForm, SetupField } from "./config-form.ts";
import { scheduleEdit } from "./schedule-edit.ts";
import { scheduleForm } from "./schedule-form.ts";
import { weekOf } from "./week.ts";

const en = DICTIONARIES.en;
const t = translator("en");

const CONFLICT = fail("revision_conflict", { expected: "7", actual: "8" });

/** The room `living` with limits and house modes, at revision 7. */
const BASE: ConfigView = configView({
  revision: 7,
  config: {
    rooms: { living: { limits: { min_c: 16, max_c: 24 }, house_modes: "follow" } },
  },
});

/** An edit of `rooms.living.limits` only. */
const LIMITS_EDIT: ConfigEdit = roomEdit("living", roomForm(BASE.config, "living"), {
  ...roomForm(BASE.config, "living"),
  minC: "17",
  maxC: "24",
});

function living(config: RawDocument): Readonly<Record<string, unknown>> {
  const rooms = config.rooms as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  return rooms.living ?? {};
}

function sentConfig(apply: ReturnType<typeof vi.fn>, call: number): RawDocument {
  const request = apply.mock.calls[call]?.[0] as ApplyRequest;
  return request.config ?? {};
}

function client(applies: readonly Result<ReturnType<typeof planView>>[], fresh: ConfigView) {
  const apply = vi.fn();
  for (const answer of applies) apply.mockResolvedValueOnce(answer);
  return fakeClient({ apply, config: vi.fn(() => Promise.resolve(ok(fresh))) });
}

describe("config-form", () => {
  describe("saveEdit", () => {
    describe("With no conflict", () => {
      it("applies the changed document with the read revision", async () => {
        const api = client([ok(planView({ revision: 8 }))], BASE);
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(api.apply).toHaveBeenCalledTimes(1);
        const request = api.apply.mock.calls[0]?.[0];
        expect(request?.expectedRevision).toBe(7);
        expect(living(request?.config ?? {}).limits).toEqual({ min_c: 17, max_c: 24 });
        expect(outcome).toEqual({
          kind: "saved",
          revision: 8,
          config: request?.config,
        });
      });

      it("does not read the config again: the base is the one the form opened with", async () => {
        const api = client([ok(planView({ revision: 8 }))], BASE);
        await saveEdit(api, BASE, LIMITS_EDIT);
        expect(api.config).not.toHaveBeenCalled();
      });
    });

    describe("With a conflict on an untouched path (Review Focus 3)", () => {
      it("reapplies once on the fresh document and keeps the other edit", async () => {
        // Another admin set house modes to ignore; this form changed only the limits.
        const fresh = configView({
          revision: 8,
          config: {
            rooms: { living: { limits: { min_c: 16, max_c: 24 }, house_modes: "ignore" } },
          },
        });
        const api = client([CONFLICT, ok(planView({ revision: 9 }))], fresh);
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(api.apply).toHaveBeenCalledTimes(2);
        expect(api.apply.mock.calls[1]?.[0].expectedRevision).toBe(8);
        expect(living(sentConfig(api.apply, 1))).toEqual({
          limits: { min_c: 17, max_c: 24 },
          house_modes: "ignore",
        });
        expect(outcome.kind).toBe("saved");
      });
    });

    describe("With a conflict on a touched path", () => {
      it("gives changed_elsewhere with the fresh document and applies nothing more", async () => {
        const fresh = configView({
          revision: 8,
          config: {
            rooms: { living: { limits: { min_c: 18, max_c: 22 }, house_modes: "follow" } },
          },
        });
        const api = client([CONFLICT], fresh);
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(outcome).toEqual({
          kind: "changed_elsewhere",
          current: { revision: 8, config: fresh.config },
        });
        expect(api.apply).toHaveBeenCalledTimes(1);
      });
    });

    describe("With two conflicts in a row", () => {
      it("gives changed_elsewhere", async () => {
        const fresh = configView({ revision: 8, config: BASE.config });
        const api = client([CONFLICT, CONFLICT], fresh);
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(outcome).toEqual({
          kind: "changed_elsewhere",
          current: { revision: 8, config: fresh.config },
        });
        expect(api.apply).toHaveBeenCalledTimes(2);
      });
    });

    describe("With a ConfigError", () => {
      it("gives refused with its issues", async () => {
        const issues = [
          { path: "rooms.living.limits", code: "limits_invalid", message: "min_c ≤ max_c" },
        ];
        const api = client(
          [{ ok: false, status: 400, error: apiError("config_invalid", { issues }) }],
          BASE,
        );
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(outcome).toEqual({
          kind: "refused",
          error: apiError("config_invalid", { issues }),
          config: LIMITS_EDIT.change(BASE.config),
          base: BASE,
        });
      });
    });

    describe.each(["network", "http_502", "http_413", "http_200"])(
      "With no answer of Heatmaster's (%s)",
      (code) => {
        it("gives unanswered with the document that was sent", async () => {
          const outcome = await saveEdit(client([fail(code)], BASE), BASE, LIMITS_EDIT);
          expect(outcome).toEqual({
            kind: "unanswered",
            error: apiError(code),
            config: LIMITS_EDIT.change(BASE.config),
            base: BASE,
          });
        });
      },
    );

    describe("With a conflict and an edit for that revision alone", () => {
      it("applies nothing again, also when the config is as it was", async () => {
        const later = { ...BASE, revision: 9 };
        const port = client([CONFLICT], later);
        const outcome = await saveEdit(port, BASE, { ...LIMITS_EDIT, paths: undefined });
        expect(port.apply).toHaveBeenCalledOnce();
        expect(outcome).toMatchObject({ kind: "changed_elsewhere", current: { revision: 9 } });
      });
    });

    describe("With a conflict and the fresh read failing", () => {
      it("gives refused, as nothing was applied, with the read's error", async () => {
        const api = fakeClient({
          apply: vi.fn(() => Promise.resolve(CONFLICT)),
          config: vi.fn(() => Promise.resolve(fail("network"))),
        });
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(outcome).toEqual({
          kind: "refused",
          error: apiError("network"),
          config: LIMITS_EDIT.change(BASE.config),
          base: BASE,
        });
      });
    });

    describe("With a refusal after a reapply", () => {
      it("carries the document that was sent last and the config it was made from", async () => {
        const fresh = configView({
          revision: 8,
          config: { rooms: { hall: {}, ...(BASE.config.rooms as object) } },
        });
        const api = client([CONFLICT, fail("store_locked")], fresh);
        const outcome = await saveEdit(api, BASE, LIMITS_EDIT);
        expect(outcome).toEqual({
          kind: "refused",
          error: apiError("store_locked"),
          config: LIMITS_EDIT.change(fresh.config),
          base: { revision: 8, config: fresh.config },
        });
      });
    });
  });

  describe("saveEdit (list items)", () => {
    const week = (preset: string) => [{ days: "all", temperature: { "00:00": preset } }];
    const work = { id: "work", name: "Work", week: week("eco") };
    const home = { id: "home", name: "Home", week: week("eco") };
    const base = { revision: 7, config: { schedules: [work, home] } };
    const from = scheduleForm(work as RawSchedule);
    const warm = weekOf([{ days: "all", temperature: { "00:00": "comfort" } }]);
    const weekEdit = scheduleEdit("work", from, { ...from, week: warm });
    /** Saves the edit after someone else saved `schedules`. */
    const saveOver = async (schedules: readonly unknown[], edit: ConfigEdit) => {
      const fresh = configView({ revision: 8, config: { schedules } });
      const api = client([CONFLICT, ok(planView({ revision: 9 }))], fresh);
      return { api, outcome: await saveEdit(api, base, edit) };
    };

    describe("With a path to a schedule by id and the list reordered elsewhere", () => {
      it("finds the same schedule and applies once more", async () => {
        const { api, outcome } = await saveOver([home, work], weekEdit);
        expect(outcome.kind).toBe("saved");
        expect(sentConfig(api.apply, 1)).toEqual({
          schedules: [home, { ...work, week: week("comfort") }],
        });
      });
    });
    describe("With another field of that schedule changed elsewhere", () => {
      it("keeps the other's change and applies this one", async () => {
        const locked = { ...work, child_lock: "always" };
        const { api, outcome } = await saveOver([locked, home], weekEdit);
        expect(outcome.kind).toBe("saved");
        expect(sentConfig(api.apply, 1)).toEqual({
          schedules: [{ ...locked, week: week("comfort") }, home],
        });
      });
    });
    describe("With the schedule deleted elsewhere", () => {
      it("answers changed_elsewhere and applies nothing", async () => {
        const { api, outcome } = await saveOver([home], weekEdit);
        expect(outcome.kind).toBe("changed_elsewhere");
        expect(api.apply).toHaveBeenCalledTimes(1);
      });
    });
    describe("With only Winter set for the first time and the schedule deleted elsewhere", () => {
      it("answers changed_elsewhere and applies nothing", async () => {
        const winter = scheduleEdit("work", from, {
          ...from,
          seasons: { ...from.seasons, winter: { kind: "week", week: warm } },
        });
        const { api, outcome } = await saveOver([home], winter);
        expect(outcome.kind).toBe("changed_elsewhere");
        expect(api.apply).toHaveBeenCalledTimes(1);
      });
    });
    describe("With the schedule missing from the base already", () => {
      it("answers changed_elsewhere and applies nothing", async () => {
        const without = { revision: 7, config: { schedules: [home] } };
        const api = client([ok(planView({ revision: 8 }))], configView());
        const outcome = await saveEdit(api, without, weekEdit);
        expect(outcome).toEqual({ kind: "changed_elsewhere", current: without });
        expect(api.apply).not.toHaveBeenCalled();
      });
    });
  });

  describe("roomForm", () => {
    describe("With a room the config has no entry for", () => {
      it("gives the defaults", () => {
        expect(roomForm({}, "attic")).toEqual({
          sensors: [],
          contacts: [],
          minC: "",
          maxC: "",
          overrideMaxH: "",
          houseModes: "follow",
          heatNetwork: "",
          heatRequest: "count",
          presets: { comfort: "", eco: "", frost: "", boost: "" },
        });
      });
    });

    describe("With a sensor without a weight", () => {
      it("gives it weight 1", () => {
        const form = roomForm(
          { rooms: { living: { sensors: [{ ref: "ha:sensor.a" }] } } },
          "living",
        );
        expect(form.sensors).toEqual([{ ref: "ha:sensor.a", weight: 1 }]);
      });
    });
  });

  describe("roomEdit", () => {
    describe("With only the limits changed", () => {
      it("names only the limits path", () => {
        expect(LIMITS_EDIT.paths).toEqual([["rooms", "living", "limits"]]);
      });

      it("leaves the rest of the document as it is", () => {
        const raw = { settings: { language: "en" }, rooms: { living: { house_modes: "ignore" } } };
        const changed = LIMITS_EDIT.change(raw);
        expect(changed.settings).toBe(raw.settings);
        expect(living(changed)).toEqual({
          house_modes: "ignore",
          limits: { min_c: 17, max_c: 24 },
        });
      });
    });

    describe("With both limits emptied", () => {
      it("removes the limits key", () => {
        const from = roomForm(BASE.config, "living");
        const edit = roomEdit("living", from, { ...from, minC: "", maxC: " " });
        expect(living(edit.change(BASE.config))).toEqual({ house_modes: "follow" });
      });
    });

    describe("With a limit typed with a comma", () => {
      it("saves it as a number", () => {
        const from = roomForm(BASE.config, "living");
        const edit = roomEdit("living", from, { ...from, minC: "17,5" });
        expect(living(edit.change(BASE.config)).limits).toEqual({ min_c: 17.5, max_c: 24 });
      });
    });

    describe("With a limit that is not a number", () => {
      it("sends the text, for the server to refuse beside the field", () => {
        const from = roomForm(BASE.config, "living");
        const edit = roomEdit("living", from, { ...from, maxC: "warm" });
        expect(living(edit.change(BASE.config)).limits).toEqual({ min_c: 16, max_c: "warm" });
      });
    });

    describe("With the longest override set back to the house value", () => {
      it("removes override_max_h", () => {
        const config = { rooms: { living: { override_max_h: 4 } } };
        const from = roomForm(config, "living");
        const edit = roomEdit("living", from, { ...from, overrideMaxH: "" });
        expect(edit.paths).toContainEqual(["rooms", "living", "override_max_h"]);
        expect(living(edit.change(config))).toEqual({});
      });
    });

    describe("a value of the house that the room then follows", () => {
      const own = { override_max_h: 4, presets: { comfort: 21, eco: 16 } };
      const HOUSE = {
        presets: { comfort: 20, eco: 17 },
        settings: { override_max_h: 12, child_lock: "off" },
      };
      /** Saves `change` of the room's form after someone else changed the house to `after`. */
      const saveOver = async (
        change: Partial<RoomForm>,
        after: RawDocument,
        before: RawDocument = HOUSE,
      ) => {
        const config = { ...before, rooms: { living: own } };
        const from = roomForm(config, "living");
        const fresh = configView({ revision: 8, config: { ...config, ...after } });
        const api = client([CONFLICT, ok(planView({ revision: 9 }))], fresh);
        const edit = roomEdit("living", from, { ...from, ...change });
        const outcome = await saveEdit(api, { revision: 7, config }, edit);
        return { kind: outcome.kind, applies: api.apply.mock.calls.length };
      };
      const presets = { comfort: "21", eco: "16", frost: "", boost: "" };
      const STOPPED = { kind: "changed_elsewhere", applies: 1 };
      const SAVED = { kind: "saved", applies: 2 };

      describe("With a preset cleared", () => {
        const cleared = { presets: { ...presets, comfort: "" } };
        it("names the house's preset", async () => {
          expect(await saveOver(cleared, { presets: { comfort: 26, eco: 17 } })).toEqual(STOPPED);
        });
        it("is not stopped by another preset, or by any where none is cleared", async () => {
          expect(await saveOver(cleared, { presets: { comfort: 20, eco: 9 } })).toEqual(SAVED);
          const raised = { presets: { ...presets, comfort: "22" } };
          expect(await saveOver(raised, { presets: { comfort: 26, eco: 9 } })).toEqual(SAVED);
        });
        it("is not stopped where the form showed no value of the house", async () => {
          expect(await saveOver(cleared, { presets: { comfort: 26 } }, {})).toEqual(SAVED);
        });
      });

      describe("With the longest change cleared", () => {
        const cleared = { overrideMaxH: "" };
        it("names the house's setting", async () => {
          expect(await saveOver(cleared, { settings: { override_max_h: 48 } })).toEqual(STOPPED);
          expect(await saveOver(cleared, { settings: {} })).toEqual(STOPPED);
        });
        it("the same where the house had no limit, which the form says", async () => {
          const before = { settings: {} };
          const after = { settings: { override_max_h: 2 } };
          expect(await saveOver(cleared, after, before)).toEqual(STOPPED);
        });
        it("is not stopped by another setting of the house", async () => {
          const after = { settings: { ...HOUSE.settings, child_lock: "always" } };
          expect(await saveOver(cleared, after)).toEqual(SAVED);
        });
      });
    });
  });

  describe("takeField", () => {
    describe.each<SetupField>([
      "sensors",
      "contacts",
      "limits",
      "longest",
      "house_modes",
      "heat_network",
      "heat_request",
      "presets",
    ])("With %s", (field) => {
      it("takes that field from the other form and nothing else", () => {
        const from = roomForm({}, "living");
        const other: RoomForm = {
          sensors: [{ ref: "ha:sensor.a", weight: 2 }],
          contacts: [{ ref: "ha:binary_sensor.a", role: "window" }],
          minC: "17",
          maxC: "23",
          overrideMaxH: "4",
          houseModes: "ignore",
          heatNetwork: "a",
          heatRequest: "ignore",
          presets: { comfort: "21", eco: "", frost: "", boost: "" },
        };
        const taken = takeField(from, other, field);
        expect(changedFields(from, taken)).toEqual([field]);
        expect(changedFields(other, taken)).not.toContain(field);
      });
    });
  });

  describe("holdsChanges", () => {
    const list = (...items: readonly RawDocument[]) => ({ schedules: items });
    const before = list({ id: "a", name: "A" }, { id: "b", name: "B" });

    describe("With every changed value there, and others changed too", () => {
      it.each([
        ["a value", list({ id: "a", name: "X" }, { id: "b", name: "Z" })],
        ["an item in another place", list({ id: "c" }, { id: "b" }, { id: "a", name: "X" })],
      ] as const)("is true (%s)", (_what, now) => {
        const asked = list({ id: "a", name: "X" }, { id: "b", name: "B" });
        expect(holdsChanges(before, asked, now)).toBe(true);
      });
      it("is true for an item that was to go", () => {
        const now = list({ id: "a", name: "Z" });
        expect(holdsChanges(before, list({ id: "a", name: "A" }), now)).toBe(true);
      });
    });

    describe("With a changed value missing or another one", () => {
      it.each([
        ["as before", before],
        ["another", list({ id: "a", name: "Y" })],
        ["gone", list()],
      ] as const)("is false (%s)", (_what, now) => {
        expect(holdsChanges(before, list({ id: "a", name: "X" }, { id: "b" }), now)).toBe(false);
      });
    });
  });

  describe("placeRefusal", () => {
    describe("With limits_outside_valves", () => {
      it("places its text beside the limits", () => {
        const error = apiError("limits_outside_valves", { roomId: "living", min: "5", max: "30" });
        const placed = placeRefusal("living", error, t);
        expect(placed.fields.get("limits")).toEqual([
          en["error.limits_outside_valves"]
            .replace("{roomId}", "living")
            .replace("{min}", "5")
            .replace("{max}", "30"),
        ]);
        expect(placed.general).toEqual([]);
      });
    });

    describe("With issues inside the room only", () => {
      it("leaves no line under the form that would introduce nothing", () => {
        const error = apiError("config_invalid", {
          issues: [
            { path: "rooms.living.contacts[0].role", code: "role_invalid", message: "bad role" },
          ],
        });
        const placed = placeRefusal("living", error, t);
        expect(placed.fields.get("contacts")).toEqual(["role_invalid — bad role"]);
        expect(placed.general).toEqual([]);
      });
    });

    describe("With issues inside and outside the room", () => {
      it("places each beside its field and the rest under the form", () => {
        const error = apiError("config_invalid", {
          issues: [
            { path: "rooms.living.contacts[0].role", code: "role_invalid", message: "bad role" },
            { path: "rooms.living.sensors.1.weight", code: "weight_invalid", message: "too big" },
            { path: "schedules[0].id", code: "id_invalid", message: "bad id" },
          ],
        });
        const placed = placeRefusal("living", error, t);
        expect(placed.fields.get("contacts")).toEqual(["role_invalid — bad role"]);
        expect(placed.fields.get("sensors")).toEqual(["weight_invalid — too big"]);
        expect(placed.general).toEqual([
          en["error.config_invalid"],
          "schedules[0].id: id_invalid — bad id",
        ]);
      });
    });
  });
});

import type { ApiError, MeView, StateView } from "@heatmaster/core";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import type { AppDeps } from "../app.ts";
import type { ConnectionStatus } from "../events.ts";
import type { ClientMocks } from "../../test/builders.ts";
import {
  apiError,
  areaView,
  configView,
  entityView,
  fail,
  fakeClient,
  ok,
  stateView,
} from "../../test/builders.ts";
import {
  createStore,
  entityListKey,
  lastError,
  roomChoiceKey,
  roomSetupKey,
  savedScheduleId,
  scheduleKey,
} from "./store.ts";
import type { ActionKey } from "./store.ts";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function setup(client: ClientMocks = fakeClient(), stored: string | null = null) {
  let handlers: Parameters<AppDeps["connect"]>[0] | undefined;
  const connect = vi.fn<AppDeps["connect"]>((given) => {
    handlers = given;
    return { close: vi.fn() };
  });
  let nowMs = 1_000;
  const store = createStore({
    client,
    connect,
    storage: { getItem: () => stored, setItem: vi.fn() },
    browserLanguages: ["en-US"],
    nowMs: () => nowMs,
  });
  return {
    store,
    client,
    connect,
    emit: (state: StateView) => {
      handlers?.onState(state);
    },
    status: (status: ConnectionStatus) => {
      handlers?.onStatus(status);
    },
    pass: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("store", () => {
  describe("start", () => {
    it("asks state and me, and subscribes to events", () => {
      const { store, client, connect } = setup();
      store.start();
      expect(client.state).toHaveBeenCalledTimes(1);
      expect(client.me).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(1);
    });

    describe("With me failing", () => {
      it("treats the viewer as family", async () => {
        const { store } = setup(fakeClient({ me: vi.fn(() => Promise.resolve(fail("internal"))) }));
        store.start();
        await settle();
        expect(store.snapshot.me.role).toBe("family");
      });
    });

    describe("With an event arriving before the state answer", () => {
      it("keeps the event's state", async () => {
        let answer: (value: ReturnType<typeof ok<StateView>>) => void = () => undefined;
        const client = fakeClient({
          state: vi.fn(
            () =>
              new Promise((resolve) => {
                answer = resolve;
              }),
          ),
        });
        const { store, emit } = setup(client);
        store.start();
        emit(stateView({ revision: 9 }));
        answer(ok(stateView({ revision: 8 })));
        await settle();
        expect(store.snapshot.state?.revision).toBe(9);
      });
    });

    describe("With an event arriving before a failed state answer", () => {
      it("shows no start error", async () => {
        const client = fakeClient({ state: vi.fn(() => Promise.resolve(fail("network"))) });
        const { store, emit } = setup(client);
        store.start();
        emit(stateView({ revision: 9 }));
        await settle();
        expect(store.snapshot.startError).toBeUndefined();
      });
    });
  });

  describe("the role", () => {
    const ADMIN: MeView = { role: "admin", name: "Parent" };
    const FAMILY: MeView = { role: "family", name: "Parent" };
    const UNCHECKED: MeView = { ...FAMILY, roleUnchecked: true };
    const RETRY_MS = 30_000;
    const linked = (ha: boolean): StateView => stateView({ links: { z2m: true, ha } });

    /** A started store whose questions for the role get these answers, the last one from then on. */
    const asked = async (...answers: readonly (MeView | "failed")[]) => {
      let next = 0;
      const me = vi.fn<ApiClient["me"]>(() => {
        const answer = answers[Math.min(next, answers.length - 1)];
        next += 1;
        return Promise.resolve(
          answer === undefined || answer === "failed" ? fail("network") : ok(answer),
        );
      });
      const panel = setup(fakeClient({ me }));
      panel.store.start();
      panel.status("live");
      await settle();
      return {
        ...panel,
        me,
        role: () => panel.store.snapshot.me.role,
        emit: async (state: StateView) => {
          panel.emit(state);
          await settle();
        },
        status: async (status: ConnectionStatus) => {
          panel.status(status);
          await settle();
        },
      };
    };

    /** A started store whose questions stay open until the test answers them, oldest first. */
    const slow = () => {
      const open: ((answer: Result<MeView>) => void)[] = [];
      const me = vi.fn<ApiClient["me"]>(
        () =>
          new Promise((resolve) => {
            open.push(resolve);
          }),
      );
      const panel = setup(fakeClient({ me }));
      panel.store.start();
      panel.status("live");
      return {
        ...panel,
        me,
        answer: async (answer: Result<MeView>) => {
          open.shift()?.(answer);
          await settle();
        },
      };
    };

    describe("With the first question failed", () => {
      it("asks again with the next state", async () => {
        const { me, role, emit } = await asked("failed", ADMIN);
        expect(me).toHaveBeenCalledTimes(1);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(2);
        expect(role()).toBe("admin");
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(2);
      });
    });

    describe("When the connection comes back", () => {
      it("asks again", async () => {
        const { me, role, status } = await asked(FAMILY, ADMIN);
        await status("lost");
        expect(me).toHaveBeenCalledTimes(1);
        await status("live");
        expect(me).toHaveBeenCalledTimes(2);
        expect(role()).toBe("admin");
      });
      it("keeps a known admin while that question fails, and asks with the next state", async () => {
        const { me, role, status, emit } = await asked(ADMIN, "failed", ADMIN);
        await status("lost");
        await status("live");
        expect(role()).toBe("admin");
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(3);
      });
    });

    describe("When the Home Assistant link comes back", () => {
      it("asks again, and shows an admin the admin's controls", async () => {
        const { me, role, emit } = await asked(UNCHECKED, ADMIN);
        await emit(linked(false));
        expect(me).toHaveBeenCalledTimes(1);
        await emit(linked(true));
        expect(me).toHaveBeenCalledTimes(2);
        expect(role()).toBe("admin");
        await emit(linked(true));
        expect(me).toHaveBeenCalledTimes(2);
      });
    });

    describe("With a role that could not be checked, to a known admin", () => {
      const unchecked = async (...later: readonly MeView[]) => {
        const panel = await asked(ADMIN, UNCHECKED, ...later);
        await panel.status("lost");
        await panel.status("live");
        expect(panel.me).toHaveBeenCalledTimes(2);
        return panel;
      };
      it("stays admin", async () => {
        const { store } = await unchecked();
        expect(store.snapshot.me).toEqual(ADMIN);
      });
      it("asks again with a state at least 30 seconds later, until it is checked", async () => {
        const { me, role, emit, pass } = await unchecked(UNCHECKED, ADMIN);
        pass(RETRY_MS - 1);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(2);
        pass(1);
        await settle();
        expect(me).toHaveBeenCalledTimes(2);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(3);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(3);
        pass(RETRY_MS);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(4);
        pass(RETRY_MS);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(4);
        expect(role()).toBe("admin");
      });
    });

    describe("With an action refused as the role could not be checked", () => {
      const refusal = fail("admin_only", { code: "role_unchecked" });
      const refused = async (...later: readonly MeView[]) => {
        const panel = await asked(ADMIN, ...later);
        panel.client.hold.mockResolvedValue(refusal);
        panel.client.apply.mockResolvedValue(refusal);
        await panel.store.releaseWrites();
        await panel.store.saveConfig(
          "house_form",
          { revision: 1, config: {} },
          { change: () => ({ changed: true }), paths: undefined },
        );
        return { ...panel, errors: () => [...panel.store.snapshot.errors.keys()] };
      };
      it("keeps the refusals and asks for the role within 30 seconds", async () => {
        const { me, errors, emit, pass } = await refused(UNCHECKED);
        expect(errors()).toEqual(["release_writes", "house_form"]);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(1);
        pass(RETRY_MS);
        await emit(stateView());
        expect(me).toHaveBeenCalledTimes(2);
        expect(errors()).toEqual(["release_writes", "house_form"]);
      });
      it("drops them once the role is checked, and no other error", async () => {
        const { store, client, errors, emit, pass } = await refused(ADMIN);
        client.season.mockResolvedValue(fail("mqtt_fault"));
        await store.season("winter");
        pass(RETRY_MS);
        await emit(stateView());
        expect(errors()).toEqual(["season"]);
      });
      it("keeps the refusal of a checked role", async () => {
        const { store, client, errors, emit, pass } = await refused(FAMILY);
        client.hold.mockResolvedValue(fail("admin_only"));
        await store.releaseWrites();
        pass(RETRY_MS);
        await emit(stateView());
        expect(errors()).toEqual(["release_writes"]);
      });
    });

    describe("With a role that could not be checked, at the first question", () => {
      it("shows the family's page, and the admin's once it is checked", async () => {
        const { role, emit, pass } = await asked(UNCHECKED, ADMIN);
        expect(role()).toBe("family");
        pass(RETRY_MS);
        await emit(stateView());
        expect(role()).toBe("admin");
      });
    });

    describe("With family checked, to a known admin", () => {
      it("becomes family", async () => {
        const { store, status } = await asked(ADMIN, FAMILY);
        await status("lost");
        await status("live");
        expect(store.snapshot.me).toEqual(FAMILY);
      });
    });

    describe("While a question is open", () => {
      it("asks no second one", async () => {
        const { me, emit, status, pass } = slow();
        for (let i = 0; i < 3; i += 1) {
          pass(RETRY_MS);
          status("lost");
          status("live");
          emit(linked(false));
          emit(linked(true));
        }
        await settle();
        expect(me).toHaveBeenCalledTimes(1);
      });
      it("asks once more when the link came back meanwhile and the role was not checked", async () => {
        const { store, me, emit, answer } = slow();
        emit(linked(false));
        emit(linked(true));
        await answer(ok(UNCHECKED));
        expect(me).toHaveBeenCalledTimes(2);
        await answer(ok(ADMIN));
        expect(store.snapshot.me.role).toBe("admin");
        expect(me).toHaveBeenCalledTimes(2);
      });
      it("asks no more when the answer was checked", async () => {
        const { me, emit, answer } = slow();
        emit(linked(false));
        emit(linked(true));
        await answer(ok(ADMIN));
        expect(me).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("an action", () => {
    describe("With a failed Result", () => {
      it("keeps the error under its actionKey and notifies", async () => {
        const { store } = setup(
          fakeClient({ stopWriting: vi.fn(() => Promise.resolve(fail("mqtt_fault"))) }),
        );
        store.start();
        await settle();
        const listener = vi.fn();
        store.subscribe(listener);
        await store.stopWriting();
        expect(store.snapshot.errors.get("stop_writing")).toEqual(apiError("mqtt_fault"));
        expect(listener).toHaveBeenCalled();
      });
    });

    describe("With success", () => {
      it("clears that key's error", async () => {
        const stopWriting = vi
          .fn<ApiClient["stopWriting"]>()
          .mockResolvedValueOnce(fail("mqtt_fault"))
          .mockResolvedValueOnce(ok(undefined));
        const { store } = setup(fakeClient({ stopWriting }));
        store.start();
        await store.stopWriting();
        await store.stopWriting();
        expect(store.snapshot.errors.has("stop_writing")).toBe(false);
      });
    });
  });

  describe("applyConfig", () => {
    describe("With a refusal", () => {
      it("keeps the error under config_apply", async () => {
        const { store } = setup(
          fakeClient({ apply: vi.fn(() => Promise.resolve(fail("revision_conflict"))) }),
        );
        await store.applyConfig({ yaml: "", expectedRevision: 3, overwriteUnreadable: false });
        expect(store.snapshot.errors.get("config_apply")).toEqual(apiError("revision_conflict"));
      });
    });
  });

  describe("houseMode", () => {
    describe("With a refusal", () => {
      it("keeps the error under house_mode", async () => {
        const { store } = setup(
          fakeClient({ houseMode: vi.fn(() => Promise.resolve(fail("store_locked"))) }),
        );
        await store.houseMode({ mode: "away" });
        expect(store.snapshot.errors.get("house_mode")).toEqual(apiError("store_locked"));
      });
    });
  });

  describe("setVacation", () => {
    describe("With a refusal", () => {
      it("keeps the error under vacation", async () => {
        const { store } = setup(
          fakeClient({ setVacation: vi.fn(() => Promise.resolve(fail("vacation_range_invalid"))) }),
        );
        await store.setVacation("2026-12-20T09:00:00.000Z", "2026-12-27T15:00:00.000Z");
        expect(store.snapshot.errors.get("vacation")).toEqual(apiError("vacation_range_invalid"));
      });
    });
  });

  describe("ignoreEvent", () => {
    describe("With a refusal", () => {
      it("keeps the error under vacation_event, and does not ask again", async () => {
        const ignoreEvent = vi.fn(() => Promise.resolve(fail("vacation_event_changed")));
        const { store } = setup(fakeClient({ ignoreEvent }));
        await store.ignoreEvent({ title: "Vacation in Rome", from: 1798153200000 });
        expect(store.snapshot.errors.get("vacation_event")).toEqual(
          apiError("vacation_event_changed"),
        );
        expect(ignoreEvent).toHaveBeenCalledOnce();
      });
    });
  });

  describe("clearVacation", () => {
    describe("With a refusal", () => {
      it("keeps the error under vacation", async () => {
        const { store } = setup(
          fakeClient({ clearVacation: vi.fn(() => Promise.resolve(fail("store_locked"))) }),
        );
        await store.clearVacation();
        expect(store.snapshot.errors.get("vacation")).toEqual(apiError("store_locked"));
      });
    });
  });

  describe("override", () => {
    describe("With a refusal", () => {
      it("keeps the error under quick_change", async () => {
        const { store, client } = setup(
          fakeClient({ override: vi.fn(() => Promise.resolve(fail("room_unknown"))) }),
        );
        await store.override("living", { target: 21 });
        expect(client.override).toHaveBeenCalledWith("living", { target: 21 });
        expect(store.snapshot.errors.get("quick_change")).toEqual(apiError("room_unknown"));
      });
    });
  });

  describe("off", () => {
    describe("With a refusal", () => {
      it("keeps the error under quick_change", async () => {
        const { store, client } = setup(
          fakeClient({ off: vi.fn(() => Promise.resolve(fail("room_unknown"))) }),
        );
        await store.off("living", {});
        expect(client.off).toHaveBeenCalledWith("living", {});
        expect(store.snapshot.errors.get("quick_change")).toEqual(apiError("room_unknown"));
      });
    });
  });

  describe("resume", () => {
    describe("With a refusal", () => {
      it("keeps the error under quick_change", async () => {
        const { store, client } = setup(
          fakeClient({ resume: vi.fn(() => Promise.resolve(fail("room_unknown"))) }),
        );
        await store.resume("living");
        expect(client.resume).toHaveBeenCalledWith("living");
        expect(store.snapshot.errors.get("quick_change")).toEqual(apiError("room_unknown"));
      });
    });
  });

  describe("roomChoice", () => {
    describe("With a refusal", () => {
      it("keeps the error under the room's key for that choice", async () => {
        const { store, client } = setup(
          fakeClient({ roomChoice: vi.fn(() => Promise.resolve(fail("schedule_unknown"))) }),
        );
        await store.roomChoice("living", { kind: "schedule", scheduleId: "work" });
        expect(client.roomChoice).toHaveBeenCalledWith("living", {
          kind: "schedule",
          scheduleId: "work",
        });
        expect(store.snapshot.errors.get(roomChoiceKey("living", "schedule"))).toEqual(
          apiError("schedule_unknown"),
        );
      });
    });
  });

  describe("houseChildLock", () => {
    describe("With a refusal", () => {
      it("keeps the error under house_child_lock", async () => {
        const { store, client } = setup(
          fakeClient({ houseChildLock: vi.fn(() => Promise.resolve(fail("store_locked"))) }),
        );
        await store.houseChildLock("always");
        expect(client.houseChildLock).toHaveBeenCalledWith("always");
        expect(store.snapshot.errors.get("house_child_lock")).toEqual(apiError("store_locked"));
      });
    });
  });

  describe("loadEntities", () => {
    describe("With an answer", () => {
      it("keeps the list in the snapshot under its filter", async () => {
        const entities = [entityView()];
        const { store, client } = setup(
          fakeClient({ entities: vi.fn(() => Promise.resolve(ok({ entities }))) }),
        );
        const filter = { domain: "sensor", deviceClass: ["temperature"] };
        store.loadEntities(filter);
        expect(store.snapshot.entities.get(entityListKey(filter))).toEqual({ kind: "loading" });
        await settle();
        expect(client.entities).toHaveBeenCalledWith(filter);
        expect(store.snapshot.entities.get(entityListKey(filter))).toEqual({
          kind: "loaded",
          value: entities,
        });
      });
    });

    describe("With the HA link down", () => {
      it("keeps the failure in the snapshot", async () => {
        const { store } = setup(
          fakeClient({ entities: vi.fn(() => Promise.resolve(fail("ha_link_missing"))) }),
        );
        store.loadEntities({ domain: "sensor" });
        await settle();
        expect(store.snapshot.entities.get(entityListKey({ domain: "sensor" }))).toEqual({
          kind: "failed",
          error: apiError("ha_link_missing"),
        });
      });
    });
  });

  describe("loadAreas", () => {
    describe("With an answer", () => {
      it("keeps the areas in the snapshot", async () => {
        const areas = [areaView()];
        const { store } = setup(fakeClient({ areas: vi.fn(() => Promise.resolve(ok({ areas }))) }));
        store.loadAreas();
        await settle();
        expect(store.snapshot.areas).toEqual({ kind: "loaded", value: areas });
      });
    });
  });

  describe("season", () => {
    describe("With a refusal", () => {
      it("keeps the error under season until it succeeds", async () => {
        const season = vi
          .fn<ApiClient["season"]>()
          .mockResolvedValueOnce(fail("ha_link_missing"))
          .mockResolvedValue(ok(undefined));
        const { store } = setup(fakeClient({ season }));
        await store.season("winter");
        expect(season).toHaveBeenCalledWith("winter");
        expect(store.snapshot.errors.get("season")).toEqual(apiError("ha_link_missing"));
        await store.season("auto");
        expect(store.snapshot.errors.get("season")).toBeUndefined();
      });
    });
  });

  describe("loadNotifyServices", () => {
    describe("With an answer", () => {
      it("keeps the services in the snapshot", async () => {
        const services = ["notify.phone_one"];
        const { store } = setup(
          fakeClient({ notifyServices: vi.fn(() => Promise.resolve(ok({ services }))) }),
        );
        store.loadNotifyServices();
        expect(store.snapshot.notifyServices).toEqual({ kind: "loading" });
        await settle();
        expect(store.snapshot.notifyServices).toEqual({ kind: "loaded", value: services });
      });
    });
    describe("With the HA link down", () => {
      it("keeps the failure in the snapshot", async () => {
        const { store } = setup(
          fakeClient({ notifyServices: vi.fn(() => Promise.resolve(fail("ha_link_missing"))) }),
        );
        store.loadNotifyServices();
        await settle();
        expect(store.snapshot.notifyServices).toEqual({
          kind: "failed",
          error: apiError("ha_link_missing"),
        });
      });
    });
  });

  describe("saveConfig", () => {
    describe("With a refusal", () => {
      it("keeps the error under its key, out of the toast", async () => {
        const { store } = setup(
          fakeClient({ apply: vi.fn(() => Promise.resolve(fail("store_locked"))) }),
        );
        const key = roomSetupKey("living");
        const base = configView();
        const outcome = await store.saveConfig(key, base, {
          paths: [["rooms"]],
          change: (raw) => ({ ...raw, rooms: {} }),
        });
        expect(outcome).toEqual({
          kind: "refused",
          error: apiError("store_locked"),
          config: { ...base.config, rooms: {} },
          base,
        });
        expect(store.snapshot.errors.get(key)).toEqual(apiError("store_locked"));
        expect(lastError(store.snapshot.errors)).toBeUndefined();
      });
    });
  });

  describe("scheduleKey", () => {
    describe("With a schedule's error", () => {
      it("is left out of the toast, and names the schedule", () => {
        const key = scheduleKey("work");
        expect(lastError(new Map([[key, apiError("config_invalid")]]))).toBeUndefined();
        expect(savedScheduleId(key)).toBe("work");
        expect(savedScheduleId(roomSetupKey("living"))).toBeUndefined();
      });
    });
  });

  describe("schedule_action", () => {
    describe("With a refusal", () => {
      it("is left out of the toast, as the dialog shows it", () => {
        const errors = new Map([["schedule_action", apiError("config_invalid")]] as const);
        expect(lastError(errors)).toBeUndefined();
      });
    });
  });

  describe("addRoom", () => {
    describe("With a refusal", () => {
      it("keeps the error under add_room, out of the toast", async () => {
        const { store, client } = setup(
          fakeClient({ addRoom: vi.fn(() => Promise.resolve(fail("valve_not_unassigned"))) }),
        );
        await store.addRoom({ valveId: "z2m:0x01", name: "Workshop" });
        expect(client.addRoom).toHaveBeenCalledWith({ valveId: "z2m:0x01", name: "Workshop" });
        expect(store.snapshot.errors.get("add_room")).toEqual(apiError("valve_not_unassigned"));
        expect(lastError(store.snapshot.errors)).toBeUndefined();
      });
    });
  });

  describe("resync", () => {
    describe("With a refusal", () => {
      it("keeps the error under resync for the toast", async () => {
        const { store, client } = setup(
          fakeClient({ resync: vi.fn(() => Promise.resolve(fail("ha_link_missing"))) }),
        );
        await store.resync("living");
        expect(client.resync).toHaveBeenCalledWith("living");
        expect(lastError(store.snapshot.errors)).toEqual({
          key: "resync",
          error: apiError("ha_link_missing"),
        });
      });
    });
  });

  describe("roomsView", () => {
    describe("With tiles stored", () => {
      it("starts with tiles", () => {
        const { store } = setup(fakeClient(), "tiles");
        expect(store.snapshot.roomsView).toBe("tiles");
      });
    });

    describe("With something else stored", () => {
      it("starts with cards", () => {
        const { store } = setup(fakeClient(), "grid");
        expect(store.snapshot.roomsView).toBe("cards");
      });
    });
  });

  describe("lastError", () => {
    describe("With a settings form's error set after a toast's", () => {
      it("gives the toast's, as the page shows its own", () => {
        const errors = new Map([
          ["resync", apiError("network")],
          ["modes_form", apiError("config_invalid")],
          ["house_form", apiError("config_invalid")],
        ] as const);
        expect(lastError(errors)?.key).toBe("resync");
      });
    });
    describe("With a dialog's error set after a toast's", () => {
      it("gives the toast's error", () => {
        const errors = new Map<ActionKey, ApiError>([
          ["stop_writing", apiError("network")],
          ["config_apply", apiError("revision_conflict")],
        ]);
        expect(lastError(errors)).toEqual({ key: "stop_writing", error: apiError("network") });
      });
    });

    describe("With a room choice's and the house child lock's errors set after a toast's", () => {
      it("gives the toast's error", () => {
        const errors = new Map<ActionKey, ApiError>([
          ["stop_writing", apiError("network")],
          [roomChoiceKey("living", "schedule"), apiError("schedule_unknown")],
          ["house_child_lock", apiError("store_locked")],
        ]);
        expect(lastError(errors)).toEqual({ key: "stop_writing", error: apiError("network") });
      });
    });
  });
});

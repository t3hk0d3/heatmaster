import type { ApiError, StateView } from "@heatmaster/core";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api.ts";
import type { AppDeps } from "../app.ts";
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
  const store = createStore({
    client,
    connect,
    storage: { getItem: () => stored, setItem: vi.fn() },
    browserLanguages: ["en-US"],
    nowMs: () => 1_000,
  });
  return {
    store,
    client,
    connect,
    emit: (state: StateView) => {
      handlers?.onState(state);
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

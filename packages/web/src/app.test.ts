import type { StateView } from "@heatmaster/core";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "./api.ts";
import { mount } from "./app.ts";
import type { AppDeps } from "./app.ts";
import type { ConnectionStatus } from "./events.ts";
import { DICTIONARIES, LANGUAGE_KEY } from "./i18n.ts";
import {
  configView,
  fail,
  heatNetworkView,
  ok,
  planView,
  problemView,
  roomView,
  stateView,
  valveView,
} from "../test/builders.ts";

const en = DICTIONARIES.en;
const ru = DICTIONARIES.ru;
const ID = "z2m:0x00124b0012345678";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

type Overrides = Partial<{
  [K in keyof ApiClient]: ReturnType<typeof vi.fn<ApiClient[K]>>;
}>;

function setup(
  options: Readonly<{
    client?: Overrides;
    confirm?: boolean;
    browser?: readonly string[];
    storage?: AppDeps["storage"];
    state?: StateView;
  }> = {},
) {
  const client = {
    state: vi.fn<ApiClient["state"]>(() => Promise.resolve(ok(options.state ?? stateView()))),
    config: vi.fn<ApiClient["config"]>(() => Promise.resolve(ok(configView()))),
    preview: vi.fn<ApiClient["preview"]>(() => Promise.resolve(ok(planView()))),
    apply: vi.fn<ApiClient["apply"]>(() => Promise.resolve(ok(planView({ revision: 4 })))),
    hold: vi.fn<ApiClient["hold"]>(() => Promise.resolve(ok(undefined))),
    refresh: vi.fn<ApiClient["refresh"]>(() => Promise.resolve(ok(undefined))),
    restore: vi.fn<ApiClient["restore"]>(() => Promise.resolve(ok(undefined))),
    forget: vi.fn<ApiClient["forget"]>(() => Promise.resolve(ok(undefined))),
    importOriginals: vi.fn<ApiClient["importOriginals"]>(() => Promise.resolve(ok(undefined))),
    acceptOriginals: vi.fn<ApiClient["acceptOriginals"]>(() => Promise.resolve(ok(undefined))),
    resume: vi.fn<ApiClient["resume"]>(() => Promise.resolve(ok(undefined))),
    setVacation: vi.fn<ApiClient["setVacation"]>(() => Promise.resolve(ok(undefined))),
    clearVacation: vi.fn<ApiClient["clearVacation"]>(() => Promise.resolve(ok(undefined))),
    ignoreEvent: vi.fn<ApiClient["ignoreEvent"]>(() => Promise.resolve(ok(undefined))),
    resetThermostats: vi.fn<ApiClient["resetThermostats"]>(() => Promise.resolve(ok(undefined))),
    heatNetworkArmed: vi.fn<ApiClient["heatNetworkArmed"]>(() => Promise.resolve(ok(undefined))),
    me: vi.fn<ApiClient["me"]>(() => Promise.resolve(ok({ role: "admin" }))),
    override: vi.fn<ApiClient["override"]>(() => Promise.resolve(ok(undefined))),
    off: vi.fn<ApiClient["off"]>(() => Promise.resolve(ok(undefined))),
    heat: vi.fn<ApiClient["heat"]>(() => Promise.resolve(ok(undefined))),
    roomChoice: vi.fn<ApiClient["roomChoice"]>(() => Promise.resolve(ok(undefined))),
    season: vi.fn<ApiClient["season"]>(() => Promise.resolve(ok(undefined))),
    houseMode: vi.fn<ApiClient["houseMode"]>(() => Promise.resolve(ok(undefined))),
    houseChildLock: vi.fn<ApiClient["houseChildLock"]>(() => Promise.resolve(ok(undefined))),
    stopWriting: vi.fn<ApiClient["stopWriting"]>(() => Promise.resolve(ok(undefined))),
    entities: vi.fn<ApiClient["entities"]>(() => Promise.resolve(ok({ entities: [] }))),
    areas: vi.fn<ApiClient["areas"]>(() => Promise.resolve(ok({ areas: [] }))),
    notifyServices: vi.fn<ApiClient["notifyServices"]>(() => Promise.resolve(ok({ services: [] }))),
    addRoom: vi.fn<ApiClient["addRoom"]>(() => Promise.resolve(ok(undefined))),
    addValve: vi.fn<ApiClient["addValve"]>(() => Promise.resolve(ok(undefined))),
    resync: vi.fn<ApiClient["resync"]>(() => Promise.resolve(ok(undefined))),
    ...options.client,
  } satisfies ApiClient;
  const closed = vi.fn();
  let handlers: Parameters<AppDeps["connect"]>[0] | undefined;
  const store = new Map<string, string>();
  const confirm = vi.fn(() => options.confirm ?? true);
  const root = document.createElement("div");
  const app = mount(root, {
    client,
    connect: (given) => {
      handlers = given;
      return { close: closed };
    },
    storage: options.storage ?? {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
    },
    browserLanguages: options.browser ?? ["en-US"],
    confirm,
  });
  return {
    client,
    root,
    app,
    store,
    confirm,
    closed,
    emit: (state: StateView) => {
      handlers?.onState(state);
    },
    status: (status: ConnectionStatus) => {
      handlers?.onStatus(status);
    },
    networkButton: (action: string, networkId: string): HTMLButtonElement => {
      const found = root.querySelector<HTMLButtonElement>(
        `button[data-action="${action}"][data-network-id="${networkId}"]`,
      );
      if (found === null) throw new Error(`no button ${action} of ${networkId}`);
      return found;
    },
    button: (action: string, valveId?: string): HTMLButtonElement => {
      const selector =
        valveId === undefined
          ? `button[data-action="${action}"]`
          : `button[data-action="${action}"][data-valve-id="${valveId}"]`;
      const found = root.querySelector<HTMLButtonElement>(selector);
      if (found === null) throw new Error(`no button ${selector}`);
      return found;
    },
    textarea: (): HTMLTextAreaElement => {
      const found = root.querySelector("textarea");
      if (found === null) throw new Error("no textarea");
      return found;
    },
    text: () => root.textContent,
  };
}

const roomState = (over: Partial<StateView> = {}): StateView =>
  stateView({
    rooms: [roomView({ name: "Living", valveIds: [ID] })],
    valves: [
      valveView({ valveId: ID, name: "Hall valve", roomId: "living", membership: "managed" }),
    ],
    ...over,
  });

describe("app", () => {
  describe("mount", () => {
    describe("At once", () => {
      it("reads the state and the config and shows them", async () => {
        const page = setup({ state: roomState() });
        await settle();
        expect(page.client.state).toHaveBeenCalledOnce();
        expect(page.client.config).toHaveBeenCalledOnce();
        expect(page.text()).toContain("Living");
        expect(page.textarea().value).toBe("version: 1\n");
      });
      it("opens the event stream", () => {
        const page = setup();
        page.emit(roomState());
        expect(page.text()).toContain("Living");
      });
    });

    describe("With a state message", () => {
      it("the rooms, the problems and the header show the new state", async () => {
        const page = setup();
        await settle();
        page.emit(
          roomState({
            held: true,
            revision: 3,
            problems: [
              {
                kind: "valve_silent",
                subject: { kind: "valve", id: ID },
                severity: "error",
                name: "Hall valve",
                data: {},
                id: `valve_silent:valve:${ID}`,
                fix: "refresh_valve",
              },
            ],
          }),
        );
        expect(page.text()).toContain("Living");
        expect(page.text()).toContain("Valve Hall valve is not responding");
        expect(page.text()).toContain(en["header.held"]);
      });
      it("the editor's text area is the same element with the same text", async () => {
        const page = setup();
        await settle();
        const area = page.textarea();
        area.value = "typed by the user";
        area.dispatchEvent(new Event("input", { bubbles: true }));
        page.emit(roomState());
        expect(page.textarea()).toBe(area);
        expect(area.value).toBe("typed by the user");
      });
    });

    describe("With the config refused as config_unreadable", () => {
      it("the editor is empty and the error is shown", async () => {
        const page = setup({
          client: { config: vi.fn(() => Promise.resolve(fail("config_unreadable"))) },
        });
        await settle();
        expect(page.textarea().value).toBe("");
        expect(page.text()).toContain(en["error.config_unreadable"]);
      });
    });
  });

  describe("stop writing", () => {
    describe("When pressed", () => {
      it("hold(true) is called without a question", async () => {
        const page = setup();
        await settle();
        page.emit(stateView({ held: false }));
        page.button("hold").click();
        expect(page.client.hold).toHaveBeenCalledWith(true);
        expect(page.confirm).not.toHaveBeenCalled();
      });
    });
  });

  describe("release writes", () => {
    describe("When pressed and confirmed", () => {
      it("hold(false) is called", async () => {
        const page = setup({ confirm: true });
        await settle();
        page.emit(stateView({ held: true }));
        page.button("release").click();
        expect(page.confirm).toHaveBeenCalledOnce();
        expect(page.client.hold).toHaveBeenCalledWith(false);
      });
    });
    describe("When pressed and not confirmed", () => {
      it("nothing is called", async () => {
        const page = setup({ confirm: false });
        await settle();
        page.emit(stateView({ held: true }));
        page.button("release").click();
        await settle();
        expect(page.client.hold).not.toHaveBeenCalled();
      });
    });
  });

  describe("after a hold call", () => {
    describe("With a clean editor", () => {
      it("the config is read again", async () => {
        const page = setup();
        await settle();
        page.emit(stateView());
        page.button("hold").click();
        await settle();
        expect(page.client.config).toHaveBeenCalledTimes(2);
      });
    });
    describe("With a dirty editor", () => {
      it('the text is kept and the "changed on the server" notice is shown', async () => {
        const page = setup();
        await settle();
        page.emit(stateView());
        page.textarea().value = "mine";
        page.textarea().dispatchEvent(new Event("input", { bubbles: true }));
        page.button("hold").click();
        await settle();
        expect(page.client.config).toHaveBeenCalledOnce();
        expect(page.textarea().value).toBe("mine");
        expect(page.text()).toContain(en["editor.server_changed"]);
      });
    });
  });

  describe("a config read that lands after the user typed", () => {
    describe("With the editor edited while the read was in flight", () => {
      it('the text is kept and the "changed on the server" notice is shown', async () => {
        let land: ((result: Result<ReturnType<typeof configView>>) => void) | undefined;
        const pending = new Promise<Result<ReturnType<typeof configView>>>((resolve) => {
          land = resolve;
        });
        const page = setup({ client: { config: vi.fn(() => pending) } });
        await settle();
        page.textarea().value = "mine";
        page.textarea().dispatchEvent(new Event("input", { bubbles: true }));
        land?.(ok(configView({ yaml: "theirs: 1\n" })));
        await settle();
        expect(page.textarea().value).toBe("mine");
        expect(page.text()).toContain(en["editor.server_changed"]);
      });
    });
  });

  describe("preview and apply", () => {
    async function typed() {
      const page = setup();
      await settle();
      page.emit(stateView());
      page.textarea().value = "version: 1\nrooms: []\n";
      page.textarea().dispatchEvent(new Event("input", { bubbles: true }));
      return page;
    }

    describe("When Preview is pressed", () => {
      it("preview is called with request(editor) and the plan is shown", async () => {
        const page = await typed();
        page.button("preview").click();
        await settle();
        expect(page.client.preview).toHaveBeenCalledWith({
          yaml: "version: 1\nrooms: []\n",
          expectedRevision: 3,
          overwriteUnreadable: false,
        });
        expect(page.text()).toContain(en["plan.title"]);
      });
    });

    describe("When Apply is pressed after it", () => {
      it("apply is called with an equal request", async () => {
        const page = await typed();
        page.button("preview").click();
        await settle();
        page.button("apply").click();
        await settle();
        expect(page.client.apply).toHaveBeenCalledWith(page.client.preview.mock.calls[0]?.[0]);
      });
      it("the request sent has no acceptUnknownOriginals field", async () => {
        const page = await typed();
        page.button("preview").click();
        await settle();
        page.button("apply").click();
        await settle();
        const sent = page.client.apply.mock.calls[0]?.[0] ?? {};
        expect(Object.keys(sent)).not.toContain("acceptUnknownOriginals");
      });
      it("the page says which revision was applied", async () => {
        const page = await typed();
        page.button("preview").click();
        await settle();
        page.button("apply").click();
        await settle();
        expect(page.text()).toContain("Applied as revision 4.");
      });
    });

    /** A call whose answer lands only when `land` is called. */
    function deferred<T>(): Readonly<{ call: () => Promise<T>; land: (value: T) => void }> {
      let resolve: ((value: T) => void) | undefined;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { call: () => promise, land: (value) => resolve?.(value) };
    }
    function type(page: ReturnType<typeof setup>, text: string): void {
      page.textarea().value = text;
      page.textarea().dispatchEvent(new Event("input", { bubbles: true }));
    }

    describe("With the text edited while Preview runs", () => {
      it("Apply stays disabled, and the text that was never previewed is never applied", async () => {
        const answer = deferred<Result<ReturnType<typeof planView>>>();
        const page = setup({ client: { preview: vi.fn(answer.call) } });
        await settle();
        page.emit(stateView());
        type(page, "hold_writes: true\n");
        page.button("preview").click();
        await settle();
        type(page, "hold_writes: false\n");
        answer.land(ok(planView()));
        await settle();
        expect(page.button("apply").disabled).toBe(true);
        page.button("apply").click();
        await settle();
        expect(page.client.apply).not.toHaveBeenCalled();
        expect(page.textarea().value).toBe("hold_writes: false\n");
      });
    });

    describe("With the text edited while Apply runs", () => {
      it("the newer text stays dirty: a state message with the applied revision does not replace it", async () => {
        const answer = deferred<Result<ReturnType<typeof planView>>>();
        const page = setup({ client: { apply: vi.fn(answer.call) } });
        await settle();
        page.emit(stateView());
        type(page, "a: 1\n");
        page.button("preview").click();
        await settle();
        page.button("apply").click();
        await settle();
        type(page, "a: 2\n");
        answer.land(ok(planView({ revision: 4 })));
        await settle();
        page.emit(stateView({ revision: 4 }));
        page.emit(stateView({ revision: 5 }));
        await settle();
        expect(page.client.config).toHaveBeenCalledTimes(1);
        expect(page.textarea().value).toBe("a: 2\n");
        expect(page.text()).toContain(en["editor.server_changed"]);
      });
    });

    describe("With apply refused as revision_conflict", () => {
      it("the error is shown and the text is kept", async () => {
        const page = await typed();
        page.client.apply.mockResolvedValueOnce(
          fail("revision_conflict", { expected: "3", current: "5" }),
        );
        page.button("preview").click();
        await settle();
        page.button("apply").click();
        await settle();
        expect(page.text()).toContain("the server has revision 5");
        expect(page.textarea().value).toBe("version: 1\nrooms: []\n");
      });
    });

    describe("With no answer", () => {
      it("says of Apply that it may still arrive, and not of Preview", async () => {
        const page = await typed();
        page.client.preview.mockResolvedValueOnce(fail("network"));
        page.button("preview").click();
        await settle();
        expect(page.text()).toContain(en["error.network"]);
        expect(page.text()).not.toContain(en["error.may_arrive"]);
        page.client.apply.mockResolvedValueOnce(fail("network"));
        page.button("preview").click();
        await settle();
        page.button("apply").click();
        await settle();
        expect(page.text()).toContain(en["error.may_arrive"]);
        page.client.preview.mockResolvedValueOnce(fail("network"));
        page.button("preview").click();
        await settle();
        expect(page.text()).not.toContain(en["error.may_arrive"]);
      });
    });

    describe("With preview refused as schedule_in_use", () => {
      it("the text that asks for at least one schedule is shown", async () => {
        const page = await typed();
        page.client.preview.mockResolvedValueOnce(fail("schedule_in_use", { roomId: "hall" }));
        page.button("preview").click();
        await settle();
        expect(page.text()).toContain("at least one schedule");
      });
    });

    describe("With preview refused as timezone_missing", () => {
      it("the text that tells the user to set the time zone is shown", async () => {
        const page = await typed();
        page.client.preview.mockResolvedValueOnce(fail("timezone_missing"));
        page.button("preview").click();
        await settle();
        expect(page.text()).toContain("Set timezone in the settings");
      });
    });
  });

  describe("accept originals", () => {
    const pendingState = (): StateView =>
      stateView({
        rooms: [roomView({ roomId: "hall", name: "Hall" })],
        pending: [
          {
            valveId: ID,
            name: "Hall valve",
            roomId: "hall",
            reason: "originals_unreadable",
            unreadable: ["sensor_source"],
          },
        ],
      });
    describe("When the Accept button is pressed", () => {
      it("accept-originals is called with the valve id, after a question", async () => {
        const page = setup();
        await settle();
        page.emit(pendingState());
        page.button("accept-originals", ID).click();
        await settle();
        expect(page.confirm).toHaveBeenCalledOnce();
        expect(page.client.acceptOriginals).toHaveBeenCalledWith(ID);
      });
    });
    describe("When the question is declined", () => {
      it("nothing is called", async () => {
        const page = setup({ confirm: false });
        await settle();
        page.emit(pendingState());
        page.button("accept-originals", ID).click();
        await settle();
        expect(page.client.acceptOriginals).not.toHaveBeenCalled();
      });
    });
    describe("When it answers 409 valve_not_pending", () => {
      it("the valve_not_pending text is shown", async () => {
        const page = setup({
          client: {
            acceptOriginals: vi.fn(() =>
              Promise.resolve(fail("valve_not_pending", { valveId: ID })),
            ),
          },
        });
        await settle();
        page.emit(pendingState());
        page.button("accept-originals", ID).click();
        await settle();
        expect(page.text()).toContain(en["error.valve_not_pending"].replace("{valveId}", ID));
      });
    });
  });

  describe("page render", () => {
    describe("With any state", () => {
      it("shows no upgrade report box", async () => {
        const page = setup();
        await settle();
        // A state as a 0.9.0 server sent it after an upgrade, report included.
        const old: StateView = Object.assign(stateView({ haChanges: [] }), {
          upgrade: { fromVersion: 2, droppedRooms: [] },
        });
        page.emit(old);
        expect(page.root.querySelector(".upgrade, .upgrade-box")).toBeNull();
        expect(page.root.querySelector('[data-action="dismiss-upgrade"]')).toBeNull();
      });
    });
  });

  describe("sections of the new state", () => {
    describe("With a state that holds every new section", () => {
      it("the page shows the banner, the pending valve, the unused entry and the HA change", async () => {
        const page = setup();
        await settle();
        page.emit(
          stateView({
            house: "frozen",
            frozenReason: "link_down",
            unusedEntries: ["attic"],
            haChanges: [
              { revision: 4, at: 0, items: [{ kind: "sensors_imported", areaId: "hall" }] },
            ],
            pending: [
              {
                valveId: ID,
                name: "Hall valve",
                roomId: "hall",
                reason: "valve_not_observed",
                unreadable: [],
              },
            ],
          }),
        );
        const out = page.text();
        for (const part of [
          en["house.frozen.link_down"],
          en["pending.title"],
          en["unused.title"],
          "attic",
          en["ha_changes.title"],
        ]) {
          expect(out).toContain(part);
        }
      });
    });
    describe('With configState "unreadable"', () => {
      it("the recovery notice is shown at the top", async () => {
        const page = setup();
        await settle();
        page.emit(stateView({ configState: "unreadable" }));
        expect(page.text()).toContain(en["config_unreadable.title"]);
      });
    });
  });

  describe("valve actions", () => {
    describe("When refresh is pressed for a valve", () => {
      it("refresh is called with its id", async () => {
        const page = setup();
        await settle();
        page.emit(roomState());
        page.button("refresh", ID).click();
        expect(page.client.refresh).toHaveBeenCalledWith(ID);
      });
    });
    describe("The vacation control", () => {
      const withHouse = (): StateView =>
        stateView({
          houseMode: {
            mode: "home",
            since: 0,
            reason: "presence",
            forced: false,
            occupied: true,
            tracked: true,
            home: [],
            trackers: [],
            keepHome: [],
            vacationEnd: "date",
          },
        });
      const field = (page: ReturnType<typeof setup>, name: string): HTMLInputElement => {
        const found = page.root.querySelector<HTMLInputElement>(`input[data-field="${name}"]`);
        if (found === null) throw new Error(`no field ${name}`);
        return found;
      };
      describe("When Set is pressed with a range", () => {
        it("calls client.setVacation with the range read in the house zone", async () => {
          const page = setup({ state: withHouse() });
          await settle();
          field(page, "vacation-from").value = "2026-12-20T10:00";
          field(page, "vacation-until").value = "2026-12-27T18:00";
          page.button("vacation-set").click();
          await settle();
          expect(page.client.setVacation).toHaveBeenCalledWith(
            "2026-12-20T09:00:00.000Z",
            "2026-12-27T17:00:00.000Z",
          );
        });
      });
      describe("When Set is pressed with empty fields", () => {
        it("shows the range refusal and calls nothing", async () => {
          const page = setup({ state: withHouse() });
          await settle();
          page.button("vacation-set").click();
          await settle();
          expect(page.client.setVacation).not.toHaveBeenCalled();
          expect(page.text()).toContain(en["error.vacation_range_invalid"]);
        });
      });
      describe("When the server refuses the range", () => {
        it("shows the refusal as other refusals", async () => {
          const page = setup({
            state: withHouse(),
            client: {
              setVacation: vi.fn<ApiClient["setVacation"]>(() =>
                Promise.resolve(fail("vacation_range_invalid")),
              ),
            },
          });
          await settle();
          field(page, "vacation-from").value = "2026-12-20T10:00";
          field(page, "vacation-until").value = "2026-12-19T10:00";
          page.button("vacation-set").click();
          await settle();
          expect(page.text()).toContain(en["error.vacation_range_invalid"]);
        });
      });
      describe("When Clear is pressed", () => {
        it("calls client.clearVacation", async () => {
          const page = setup({ state: withHouse() });
          await settle();
          page.button("vacation-clear").click();
          await settle();
          expect(page.client.clearVacation).toHaveBeenCalledOnce();
        });
      });
      describe("When a state message arrives while a field is edited", () => {
        it("keeps what was typed", async () => {
          const page = setup({ state: withHouse() });
          await settle();
          const input = field(page, "vacation-from");
          input.value = "2026-12-20T10:00";
          input.dispatchEvent(new Event("change", { bubbles: true }));
          page.emit(withHouse());
          expect(field(page, "vacation-from").value).toBe("2026-12-20T10:00");
        });
      });
      describe("When a state message arrives while a focused field is typed into (input, no change)", () => {
        /** A page in the document (so a field can hold focus), typed into without a change event. */
        const typed = async (): Promise<
          Readonly<{ page: ReturnType<typeof setup>; input: HTMLInputElement }>
        > => {
          const page = setup({ state: withHouse() });
          document.body.append(page.root);
          await settle();
          const input = field(page, "vacation-from");
          input.focus();
          input.value = "2026-12-20T10:00";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          page.emit(withHouse());
          return { page, input };
        };
        it("keeps the typed value", async () => {
          const { page } = await typed();
          expect(field(page, "vacation-from").value).toBe("2026-12-20T10:00");
          page.root.remove();
        });
        it("keeps the focused element", async () => {
          const { page, input } = await typed();
          expect(field(page, "vacation-from")).toBe(input);
          expect(document.activeElement).toBe(input);
          page.root.remove();
        });
        it("still updates the rest of the header", async () => {
          const { page } = await typed();
          page.status("live");
          expect(page.text()).toContain(en["header.status.live"]);
          page.root.remove();
        });
      });
      describe("When a state message arrives after a field was typed into and left (input, no change)", () => {
        it("keeps the typed value", async () => {
          const page = setup({ state: withHouse() });
          await settle();
          const input = field(page, "vacation-until");
          input.value = "2026-12-27T18:00";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          page.emit(withHouse());
          expect(field(page, "vacation-until").value).toBe("2026-12-27T18:00");
        });
      });
    });

    describe("When resume is pressed", () => {
      it("calls client.resume with the room id", async () => {
        const page = setup();
        await settle();
        page.emit(
          stateView({
            rooms: [roomView({ roomId: "den", thermostat: { kind: "off", rule: "manual" } })],
          }),
        );
        page.root.querySelector<HTMLButtonElement>('button[data-action="resume"]')?.click();
        await settle();
        expect(page.client.resume).toHaveBeenCalledWith("den");
      });
    });
    describe("When reset-thermostats is pressed", () => {
      const unreadable = stateView({
        problems: [
          problemView({ kind: "state_unreadable", subject: { kind: "system", id: "system" } }),
        ],
      });
      describe("With confirm accepted", () => {
        it("calls client.resetThermostats", async () => {
          const page = setup({ confirm: true });
          await settle();
          page.emit(unreadable);
          page.button("reset-thermostats").click();
          await settle();
          expect(page.client.resetThermostats).toHaveBeenCalledOnce();
        });
      });
      describe("With confirm declined", () => {
        it("calls nothing", async () => {
          const page = setup({ confirm: false });
          await settle();
          page.emit(unreadable);
          page.button("reset-thermostats").click();
          await settle();
          expect(page.confirm).toHaveBeenCalledOnce();
          expect(page.client.resetThermostats).not.toHaveBeenCalled();
        });
      });
    });
    describe("When forget is pressed and not confirmed", () => {
      it("nothing is called", async () => {
        const page = setup({ confirm: false });
        await settle();
        page.emit(stateView({ valves: [valveView({ valveId: ID, membership: "orphan" })] }));
        page.button("forget", ID).click();
        await settle();
        expect(page.confirm).toHaveBeenCalledOnce();
        expect(page.client.forget).not.toHaveBeenCalled();
      });
    });
    describe("With an action refused", () => {
      it("the error is shown", async () => {
        const page = setup({
          client: { restore: vi.fn(() => Promise.resolve(fail("valve_managed", { valveId: ID }))) },
        });
        await settle();
        page.emit(stateView({ valves: [valveView({ valveId: ID, membership: "orphan" })] }));
        page.button("restore", ID).click();
        await settle();
        expect(page.text()).toContain("is in a room");
      });
    });
    describe("With an action that gets no answer", () => {
      it("says that it may still arrive", async () => {
        const page = setup({ client: { restore: vi.fn(() => Promise.resolve(fail("network"))) } });
        await settle();
        page.emit(stateView({ valves: [valveView({ valveId: ID, membership: "orphan" })] }));
        page.button("restore", ID).click();
        await settle();
        expect(page.text()).toContain(`${en["error.network"]} ${en["error.may_arrive"]}`);
      });
    });
    describe("With refresh refused as ask_limited", () => {
      it('the "asked a moment ago" text is shown', async () => {
        const page = setup({
          client: { refresh: vi.fn(() => Promise.resolve(fail("ask_limited", { valveId: ID }))) },
        });
        await settle();
        page.emit(roomState());
        page.button("refresh", ID).click();
        await settle();
        expect(page.text()).toContain("was asked a moment ago");
      });
    });
    describe("While a request is running", () => {
      it("the action buttons are disabled", async () => {
        let finish: (result: Result<void>) => void = () => undefined;
        const page = setup({
          client: {
            refresh: vi.fn(
              () =>
                new Promise<Result<void>>((resolve) => {
                  finish = resolve;
                }),
            ),
          },
        });
        await settle();
        page.emit(roomState());
        page.button("refresh", ID).click();
        const actions = [...page.root.querySelectorAll<HTMLButtonElement>("button")].filter(
          (b) => b.dataset.action !== "language",
        );
        expect(actions.length).toBeGreaterThan(0);
        expect(actions.every((b) => b.disabled)).toBe(true);
        finish(ok(undefined));
        await settle();
        expect(page.button("refresh", ID).disabled).toBe(false);
      });
    });
  });

  describe("import of originals", () => {
    const broken = () => stateView({ ledgerReadable: false, originalsCopyRecords: 2 });
    describe("When pressed", () => {
      it("importOriginals(false) is called", async () => {
        const page = setup();
        await settle();
        page.emit(broken());
        page.button("import").click();
        expect(page.client.importOriginals).toHaveBeenCalledWith(false);
      });
    });
    describe("With that refused as no_originals_copy", () => {
      it("a button to start with an empty record appears", async () => {
        const page = setup({
          client: { importOriginals: vi.fn(() => Promise.resolve(fail("no_originals_copy"))) },
        });
        await settle();
        page.emit(broken());
        page.button("import").click();
        await settle();
        expect(page.button("import-empty")).toBeTruthy();
      });
    });
    describe("When that button is pressed and confirmed", () => {
      it("importOriginals(true) is called", async () => {
        const importOriginals = vi
          .fn<ApiClient["importOriginals"]>()
          .mockResolvedValueOnce(fail("no_originals_copy"))
          .mockResolvedValue(ok(undefined));
        const page = setup({ client: { importOriginals }, confirm: true });
        await settle();
        page.emit(broken());
        page.button("import").click();
        await settle();
        page.button("import-empty").click();
        expect(page.confirm).toHaveBeenCalledOnce();
        expect(importOriginals).toHaveBeenLastCalledWith(true);
      });
    });
  });

  describe("language", () => {
    describe("With nothing stored and a Russian browser", () => {
      it("the page is in Russian", async () => {
        const page = setup({ browser: ["ru-RU"] });
        await settle();
        expect(page.text()).toContain(ru["editor.title"]);
        expect(page.root.ownerDocument.documentElement.lang).toBe("ru");
      });
    });
    describe("When switched to English", () => {
      it('the page is redrawn in English, the choice is stored and the page\'s lang is "en"', async () => {
        const page = setup({ browser: ["ru"] });
        await settle();
        page.root.querySelector<HTMLButtonElement>('button[data-language="en"]')?.click();
        expect(page.text()).toContain(en["editor.title"]);
        expect(page.store.get(LANGUAGE_KEY)).toBe("en");
        expect(page.root.ownerDocument.documentElement.lang).toBe("en");
      });
    });
    describe("With a storage that throws", () => {
      it("the page still switches", async () => {
        const page = setup({
          browser: ["ru"],
          storage: {
            getItem: () => {
              throw new Error("blocked");
            },
            setItem: () => {
              throw new Error("blocked");
            },
          },
        });
        await settle();
        page.root.querySelector<HTMLButtonElement>('button[data-language="en"]')?.click();
        expect(page.text()).toContain(en["editor.title"]);
      });
    });
  });

  describe("start-up errors", () => {
    describe("With the first state read refused and then a state message", () => {
      it("the error is no longer shown", async () => {
        const page = setup({
          client: { state: vi.fn(() => Promise.resolve(fail("not_ready"))) },
        });
        await settle();
        expect(page.text()).toContain(en["error.not_ready"]);
        page.emit(stateView());
        expect(page.text()).not.toContain(en["error.not_ready"]);
      });
    });
    describe("With a refused user action and then a state message", () => {
      it("the action's error stays", async () => {
        const page = setup({
          client: { refresh: vi.fn(() => Promise.resolve(fail("ask_limited", { valveId: ID }))) },
        });
        await settle();
        page.emit(roomState());
        page.button("refresh", ID).click();
        await settle();
        page.emit(roomState());
        expect(page.text()).toContain("was asked a moment ago");
      });
    });
    describe("With the first config read refused as not_ready and then a state message", () => {
      it("the config is read again", async () => {
        const config = vi
          .fn<ApiClient["config"]>()
          .mockResolvedValueOnce(fail("not_ready"))
          .mockResolvedValue(ok(configView({ yaml: "later: 1\n" })));
        const page = setup({ client: { config } });
        await settle();
        page.emit(stateView());
        await settle();
        expect(page.textarea().value).toBe("later: 1\n");
      });
    });
  });

  describe("confirmed paths", () => {
    describe("When forget is pressed and confirmed", () => {
      it("forget is called with the id", async () => {
        const page = setup({ confirm: true });
        await settle();
        page.emit(stateView({ valves: [valveView({ valveId: ID, membership: "orphan" })] }));
        page.button("forget", ID).click();
        expect(page.client.forget).toHaveBeenCalledWith(ID);
      });
    });
    describe("When release is pressed and not confirmed", () => {
      it("the config is not read again", async () => {
        const page = setup({ confirm: false });
        await settle();
        page.emit(stateView({ held: true }));
        page.button("release").click();
        await settle();
        expect(page.client.config).toHaveBeenCalledOnce();
      });
    });
  });

  describe("stop", () => {
    describe("Always", () => {
      it("the event stream is closed", () => {
        const page = setup();
        page.app.stop();
        expect(page.closed).toHaveBeenCalledOnce();
      });
    });
  });

  describe("arm", () => {
    const withNetwork = stateView({
      heatNetworks: [
        heatNetworkView({
          id: "a",
          name: "Wing A",
          outputs: [{ entity: "input_boolean.x", invert: false }],
        }),
      ],
    });
    describe("With the user confirming on network a", () => {
      it("calls heatNetworkArmed(a, true)", async () => {
        const page = setup({ confirm: true });
        await settle();
        page.emit(withNetwork);
        page.networkButton("arm", "a").click();
        await settle();
        expect(page.confirm).toHaveBeenCalledWith(
          en["heat.arm_question"].replace("{name}", "Wing A"),
        );
        expect(page.client.heatNetworkArmed).toHaveBeenCalledWith("a", true);
      });
    });
    describe("With the user declining", () => {
      it("calls nothing", async () => {
        const page = setup({ confirm: false });
        await settle();
        page.emit(withNetwork);
        page.networkButton("arm", "a").click();
        await settle();
        expect(page.confirm).toHaveBeenCalledOnce();
        expect(page.client.heatNetworkArmed).not.toHaveBeenCalled();
      });
    });
    describe("With the call refused (heat_network_no_outputs)", () => {
      it("shows the error", async () => {
        const page = setup({
          client: {
            heatNetworkArmed: vi.fn<ApiClient["heatNetworkArmed"]>(() =>
              Promise.resolve(fail("heat_network_no_outputs", { networkId: "a" })),
            ),
          },
        });
        await settle();
        page.emit(withNetwork);
        page.networkButton("arm", "a").click();
        await settle();
        expect(page.text()).toContain(
          en["error.heat_network_no_outputs"].replace("{networkId}", "a"),
        );
      });
    });
  });

  describe("disarm", () => {
    const armed = stateView({
      heatNetworks: [
        heatNetworkView({
          id: "b",
          name: "Wing B",
          armed: true,
          outputs: [{ entity: "input_boolean.y", invert: false, entityState: "on" }],
        }),
      ],
    });
    describe("With network b whose output input_boolean.y is on", () => {
      it("asks with heat.disarm_question naming input_boolean.y and its state on", async () => {
        const page = setup({ confirm: true });
        await settle();
        page.emit(armed);
        page.networkButton("disarm", "b").click();
        await settle();
        const asked = (page.confirm.mock.calls as unknown as string[][])[0]?.[0] ?? "";
        expect(asked).toContain("Wing B");
        expect(asked).toContain(`input_boolean.y: ${en["heat.entity_state.on"]}`);
      });
    });
    describe("With the user confirming", () => {
      it("calls heatNetworkArmed(b, false)", async () => {
        const page = setup({ confirm: true });
        await settle();
        page.emit(armed);
        page.networkButton("disarm", "b").click();
        await settle();
        expect(page.client.heatNetworkArmed).toHaveBeenCalledWith("b", false);
      });
    });
    describe("With the user declining", () => {
      it("calls nothing", async () => {
        const page = setup({ confirm: false });
        await settle();
        page.emit(armed);
        page.networkButton("disarm", "b").click();
        await settle();
        expect(page.client.heatNetworkArmed).not.toHaveBeenCalled();
      });
    });
  });
});
